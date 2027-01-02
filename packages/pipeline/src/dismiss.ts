import { existsSync } from "node:fs";
import {
	type AlsoReportedAs,
	type FileEntries,
	Finding,
	FindingError,
	Revision,
	type StoredFinding,
	TreeEntries,
	type TreeEntry,
	Verdict,
} from "@melian-agent/core";
import {
	type AdjudicationResult,
	AdjudicationTask,
	type AdjudicationTaskInput,
	adjudicationKey,
	readVerdict,
	VerdictDocument,
} from "./adjudication.ts";
import { withLegacyCaveats } from "./caveats.ts";
import { codeVersion, melianInstall } from "./code-version.ts";
import { DismissError } from "./errors.ts";
import { bump, type Dismissal, dismissFinding, FindingsDocument, selected, sightingsOf, siteAt } from "./findings.ts";
import {
	backgroundContext,
	type Context,
	type ConversationId,
	createRegistry,
	defineExtension,
	type Harness,
	openHarness,
	type Storage,
	type TaskId,
} from "./harness.ts";
import { modelsOf, type ReviewModels } from "./models.ts";
import { attachable, ReviewIndex, undecided } from "./review-index.ts";
import { RoundWriter } from "./rounds.ts";
import { StaticProof } from "./static-proof.ts";

// The adjudication task alone, so a dismissal decides the verdict again without resuming a review a crash interrupted.
const adjudicationExtension = defineExtension({ name: "melian.adjudication", tasks: [AdjudicationTask] });

/**
 * A durable harness that records dismissals over one changeset's storage. It holds only the adjudication task, so a
 * review or publication a crash interrupted does not resume in it. Pass its `harness` to {@link recordDismissal}, and
 * close it when done, which closes the storage.
 */
export class DismissHarness {
	/** Pi's harness, which {@link recordDismissal} takes. */
	readonly harness: Harness;

	private constructor(harness: Harness) {
		this.harness = harness;
	}

	/** Opens one over `storage`. Adjudication asks no model, so `models` may hold no credentials. A failed open closes `storage`. */
	static async open(
		storage: Storage,
		models: ReviewModels,
		context: Context = backgroundContext,
	): Promise<DismissHarness> {
		const registry = createRegistry();
		registry.install(adjudicationExtension);
		const harness = await openHarness(storage, { models: modelsOf(models), registry }, context).catch(
			async (error: unknown) => {
				// Pi closes the storage only once it has built a harness; an open refused before that leaves it to us.
				await storage.close(backgroundContext).catch(() => undefined);
				throw error;
			},
		);
		return new DismissHarness(harness);
	}

	/** Closes the harness and its storage. Idempotent. */
	close(context: Context = backgroundContext): Promise<void> {
		return this.harness.close(context);
	}
}

/** What {@link recordDismissals} dismisses: each finding for one reason, all or none. */
export interface DismissalsOptions extends Omit<DismissalOptions, "id" | "records"> {
	/** The findings, each named once. */
	readonly findings: readonly {
		readonly id: string;
		/**
		 * The findings a store's own merge answers with it, by {@link StoreFindings.dismiss}, in place of the verdict's. That
		 * store can answer a member held here even when its speaker is absent from this verdict.
		 */
		readonly answers?: readonly string[];
	}[];
	/** Adds the dismissals' records to their store, called once. Without it, no record is written. */
	readonly write?: () => Promise<void>;
}

/** What {@link recordDismissal} dismisses. */
export interface DismissalOptions {
	/** A harness over the changeset's storage that defines the adjudication task, such as a {@link DismissHarness}'s. */
	readonly harness: Harness;
	/** The base and head of the stored review the finding belongs to. */
	readonly revision: { readonly base: string; readonly head: string };
	/** The finding's ID, as the stored verdict names it. */
	readonly id: string;
	readonly dismissal: Dismissal;
	/**
	 * Dismiss the report `id` names alone, leaving every other report adjudication merged with it live. By default the
	 * ID of the finding that speaks dismisses it with every report merged into it by snippet, a report that joined it
	 * only through a hunk stays live, and the ID of a report merged into it dismisses that report alone. A report
	 * of planted text is always answered alone.
	 */
	readonly only?: boolean;
	/**
	 * The checkout the verdict's per-path policy is read from, in place of the one the review ran in, which may have
	 * been a worktree since removed.
	 */
	readonly repoRoot: string;
	/**
	 * What the store's own records make of the dismissal, by {@link StoreFindings.dismiss}: the findings it answers, in
	 * place of those the verdict merges, and `write`, which adds their records to the store. Without it, no record is
	 * written.
	 */
	readonly records?: {
		readonly findings: readonly string[];
		readonly write: () => Promise<void>;
	};
	readonly context?: Context;
}

/** What {@link recordDismissals} recorded, and the verdict decided again once with all of it. */
export interface RecordedDismissals extends Pick<RecordedDismissal, "verdict" | "decided"> {
	/** Each finding this review holds, by the ID it was named by. */
	readonly dismissed: ReadonlyMap<string, Omit<RecordedDismissal, "verdict" | "decided">>;
}

/** What {@link recordDismissal} recorded, and the verdict decided again with it. */
export interface RecordedDismissal {
	/** The dismissed finding as the new verdict holds it, or the dismissed finding that speaks for it after a merge. */
	readonly finding: Finding;
	/** The reports adjudication had merged into the finding, dismissed with it: none with `only`, or for a member's ID. */
	readonly also: readonly AlsoReportedAs[];
	/**
	 * The reports of the defect the dismissal left live: the speaker, for a member's ID or with `only`, and the members
	 * that joined it only through a hunk.
	 */
	readonly live: readonly AlsoReportedAs[];
	/** The dismissal this one replaced, when the finding was dismissed already with another reason or dismisser. */
	readonly replaced?: Dismissal;
	readonly verdict: Verdict;
	/**
	 * Whether the verdict was decided again with the dismissal. It never is for a review with a basis, whose `finding` and
	 * `verdict` are then the stored ones, out of date until the review runs again.
	 */
	readonly decided: boolean;
}

// The entries of every file a sighting at the revision cites, and of each mitigating file, read before the commit since
// git cannot run inside one: the commit picks which sighting stands for each report it dismisses. None for a dismissal
// with no kind, which keeps no entries.
async function restingOn(
	harness: Harness,
	root: ConversationId,
	{ dismissal, revision, repoRoot }: Pick<DismissalOptions, "dismissal" | "revision" | "repoRoot">,
	context: Context,
): Promise<ReadonlyMap<string, FileEntries> | undefined> {
	if (dismissal.kind === undefined) return undefined;
	const state = await harness.snapshot(FindingsDocument, root, context);
	const key = Revision.key(revision);
	const sightings = Object.values(state?.items ?? {}).flatMap((record) => Object.values(record.sightings[key] ?? {}));
	const cited = sightings.flatMap((each) =>
		Finding.from({ ...each, properties: { ...each.properties, status: "new" } } as StoredFinding).cited(),
	);
	const mitigatedBy = dismissal.mitigatedBy ?? [];
	const paths = [...new Set([...cited, ...mitigatedBy])];
	const [base, head] = await Promise.all([
		TreeEntries.at(repoRoot, revision.base, paths),
		TreeEntries.at(repoRoot, revision.head, paths),
	]);
	const entry = (each: TreeEntry | null) => (each === null ? null : { mode: each.mode, oid: each.oid });
	for (const path of mitigatedBy) {
		const held = head.get(path);
		if (held === null || held.mode === "040000") {
			throw new FindingError("invalidDismissal", `the head holds no file at ${path}, which the dismissal names`, {
				path: "/properties/dismissal/mitigatedBy",
			});
		}
	}
	return new Map(paths.map((path) => [path, { path, base: entry(base.get(path)), head: entry(head.get(path)) }]));
}

/**
 * Dismisses a finding of a stored review and decides the review's verdict again. The dismissal is lifecycle status on
 * the changeset's findings document, so it holds across reruns and new heads while it has a kind, its trigger is
 * unchanged, the code it cites is untouched and every later sighting cites lines inside it and is no more severe than
 * the finding dismissed. Adjudication, which alone
 * writes resolution, then reads it: the commit that records the dismissal also creates an adjudication task over the review's own input, with the findings version the dismissal moved to, and
 * names it in the review index, so a later review of the revision attaches to it rather than deciding a third time.
 *
 * A round with a basis was decided from the shared records, so its verdict is left as it was, with `decided` false: the
 * review counts the dismissal once it is shared and runs again.
 *
 * A dismissal with a `kind` keeps the tree entries, at the revision's base and head, of the files the finding's sighting
 * cites and of each file in `mitigatedBy`, read from the checkout at `repoRoot` before the commit.
 *
 * Throws core's `FindingError` `invalidDismissal` for a dismissal it refuses, a file in `mitigatedBy` the head holds
 * none at included, and {@link DismissError}: `notReviewed` when no verdict is stored for the revision,
 * `unknownFinding` when the verdict holds no finding with the ID, `refutedFinding` when it lists the finding as refuted
 * and no store is named, `notOwn` when a round with a basis shows it from the
 * shared records alone, `notNewest` when the revision is not the newest the
 * changeset was reviewed at, or the store records no order for it, `reviewChanged` when a review changed the finding's
 * sightings while the dismissal read their files, `notInstalled` when the harness does not define the adjudication
 * task, and `adjudicationFailed` when the dismissal was recorded but the verdict could not be decided again.
 */
export async function recordDismissal({ id, records, ...options }: DismissalOptions): Promise<RecordedDismissal> {
	const findings = [{ id, ...(records === undefined ? {} : { answers: records.findings }) }];
	const { dismissed, verdict, decided } = await recordBatch(
		{
			...options,
			findings,
			...(records === undefined ? {} : { write: records.write }),
		},
		true,
	).catch((error: unknown) => {
		throw error instanceof DismissError && error.code === "noneDismissed" ? error.refusals[0] : error;
	});
	return { ...dismissed.get(id)!, verdict, decided };
}

/**
 * Dismisses several findings of a stored review for one reason, as {@link recordDismissal} does one, in one commit, and
 * decides the verdict again once. It throws what that throws, except that a finding which cannot be dismissed throws
 * `noneDismissed`, whose `refusals` name every such finding, and then none is dismissed.
 */
export async function recordDismissals(options: DismissalsOptions): Promise<RecordedDismissals> {
	return recordBatch(options, false);
}

// The single-finding API must return the named finding. A batch can answer a local member without its speaker.
async function recordBatch(options: DismissalsOptions, requireNamed: boolean): Promise<RecordedDismissals> {
	const { harness, findings: named, dismissal, repoRoot, write } = options;
	const context = options.context ?? backgroundContext;
	const revision = Revision.key(options.revision);
	const where = { revision, finding: named[0]!.id };
	const root = await harness.root(context);
	const again = "run melian review again";
	// With a store, all or nothing: the record reaches the store inside the dismissal's commit, so a store that fails
	// leaves no dismissal on the host. A commit that fails after the write leaves the record saying dismissed while the
	// host still blocks, so a reader of the record passes what the host blocks until the same dismissal again commits
	// it; that run writes the same record.
	// A write the store reports failed may have landed, as its port allows, so its refusal says to run dismiss again.
	const entries = await restingOn(harness, root.id, options, context);
	const lookup =
		entries &&
		((path: string): FileEntries => {
			const found = entries.get(path);
			if (found !== undefined) return found;
			throw new DismissError(
				"reviewChanged",
				`a review of ${revision} changed the finding while the dismissal read the files it cites; run melian dismiss again`,
				where,
			);
		});
	const {
		recorded,
		dismissed,
		task,
		verdict: standing,
	} = await root.commit(async (tx) => {
		// Read in the commit, so a review that recorded another verdict a moment before decides what the ID names.
		const stored = (await tx.doc(VerdictDocument, root.id)).verdicts[revision];
		if (stored === undefined) throw new DismissError("notReviewed", `Melian has no review of ${revision}`, where);
		const verdict = Verdict.from(stored);
		const held = named.flatMap((each) => {
			const defect = verdict.defect(each.id);
			return defect === undefined ? [] : [{ ...each, defect }];
		});
		const unknown = named
			.filter((each) => verdict.defect(each.id) === undefined && each.answers === undefined)
			.map(({ id }) => {
				const why = `the review of ${revision} has no finding ${id}`;
				return new DismissError("unknownFinding", why, { revision, finding: id });
			});
		const refuse = (refusals: readonly DismissError[]) => {
			if (refusals.length === 0) return;
			throw new DismissError("noneDismissed", refusals.map(({ message }) => message).join("; "), {
				...where,
				refusals,
			});
		};
		const elsewhere = named.flatMap(({ id, answers }) => (verdict.defect(id) === undefined ? (answers ?? []) : []));
		if (held.length === 0 && (requireNamed || !elsewhere.some((id) => verdict.defect(id)))) {
			refuse(unknown);
			throw new DismissError("unknownFinding", `the review of ${revision} has none of the findings`, where);
		}
		const index = await tx.doc(ReviewIndex, root.id);
		const entry = index.reviews[revision];
		const known = entry?.adjudication;
		if (known === undefined) {
			throw new DismissError("notReviewed", `Melian has no adjudication of ${revision} to repeat; ${again}`, where);
		}
		const previous = JSON.parse(known.input) as AdjudicationTaskInput;
		const findings = await tx.doc(FindingsDocument, root.id);
		// A dismissal at an older revision could land after a newer review's reopen commit and escape its rule. A Melian
		// before this one listed a revision only once a review created a lens task, so a store it wrote can list none,
		// which leaves no other review to be newer, or list others but not this one, which leaves no order to read.
		const newest = findings.revisions.at(-1);
		if (newest !== undefined && !findings.revisions.includes(revision)) {
			throw new DismissError(
				"notNewest",
				`Melian recorded no order for the review of ${revision} beside the review of ${newest}, so it cannot tell which is newer; run melian review again, then dismiss the finding in the verdict of the newest revision`,
				where,
			);
		}
		if (newest !== undefined && newest !== revision) {
			throw new DismissError(
				"notNewest",
				`Melian has reviewed ${newest} since ${revision}; dismiss the finding in the verdict of ${newest}`,
				where,
			);
		}
		const counts = selected(previous.producers);
		const settled = previous.settled !== undefined;
		// A report's site at this revision, as the snippet pass groups by, among the producers the review selected. A
		// member at another site joined the speaker only through a hunk, so its text was never the speaker's, and
		// dismissing the speaker leaves it live.
		const siteOf = (report: string) => siteAt(findings, report, revision, previous.producers);
		const ours = (report: string) => sightingsOf(findings, revision, report, counts).length > 0;
		// Planted text merged into another finding is answered by its own ID alone, as in a store.
		const planted = (report: string) =>
			sightingsOf(findings, revision, report, counts).some((each) => Finding.from(each).injectionAttempt());
		const answered = held.map(({ id, defect, answers }) => {
			const site = siteOf(defect.speaker.id);
			// Only a static or guardrail report lacks a site, and one never has members: it merges by neither pass.
			const apart = new Set(
				defect.members.map((other) => other.id).filter((other) => siteOf(other) !== site || planted(other)),
			);
			// The finding as the verdict shows it: its own report and every report the snippet pass merged into it, so
			// dismissing one defect never leaves another check's report of the same code live, unless the caller asked for
			// the one report alone.
			return { id, defect, answers, reports: answers ?? defect.dismiss(id, options.only || planted(id), apart) };
		});
		refuse([
			...unknown,
			...answered.flatMap(({ id, defect, answers }) => {
				if (answers !== undefined) return [];
				const at = { revision, finding: id };
				// The store's own answer says which findings it lists as refuted, and refuses those before this commit.
				if (verdict.refuted?.some((each) => each.id === defect.speaker.id))
					return [
						new DismissError("refutedFinding", `a verifier refuted ${id}, so there is nothing to dismiss`, at),
					];
				if (!settled || ours(id)) return [];
				return [
					new DismissError(
						"notOwn",
						`${id} comes from the shared records and not from this host's latest review of ${revision}; name the store with --records to dismiss it there`,
						at,
					),
				];
			}),
		]);
		// A round with a basis also shows findings only the store's records hold, and none of those is this host's yet.
		// The store can also answer a local report through a speaker this verdict never held.
		const all = new Set([...answered.flatMap(({ reports }) => reports), ...elsewhere]);
		const dismissed = [...all].filter(ours);
		// The severity the verdict showed each report at, which bounds the restatements its dismissal may carry to. The
		// store's merge can add one the verdict shows as a defect of its own.
		const shown = new Map(
			[...held.map(({ defect }) => defect), ...dismissed.flatMap((report) => verdict.defect(report) ?? [])].flatMap(
				({ speaker, members }) => [
					[speaker.id, speaker.properties.severity] as const,
					...members.map((member) => [member.id, member.severity] as const),
				],
			),
		);
		const before = new Map<string, Dismissal | undefined>();
		for (const report of dismissed) {
			before.set(
				report,
				await dismissFinding(
					tx,
					root.id,
					report,
					dismissal,
					revision,
					shown.get(report),
					previous.producers,
					lookup,
				),
			);
		}
		await write?.().catch((cause: unknown) => {
			const why = cause instanceof Error ? cause.message : String(cause);
			throw new DismissError(
				"storeFailed",
				`the dismissal is not recorded, because the record store failed: ${why}; the store may hold its record, so run the command again`,
				{ ...where, cause },
			);
		});
		// Copies: the stored verdict is the commit's own view, unusable once the commit settles.
		const recorded = answered.map(({ id, defect, reports: [own, ...rest] }) => {
			const replaced = before.get(own!);
			return {
				id,
				also: defect.members
					.filter((other) => rest.includes(other.id) && dismissed.includes(other.id))
					.map((other) => ({ ...other })),
				live: [defect.speaker.report(), ...defect.members]
					.filter((other) => !all.has(other.id))
					.map((other) => ({ ...other })),
				...(replaced === undefined ? {} : { replaced }),
			};
		});
		// A round with a basis takes its verdict from the store it read, by the coverage reader's rule alone. Only that
		// reader can say what a dismissal closes, so the verdict stands, out of date, until the review runs again.
		if (settled) {
			// What the store now says can differ though nothing changed here, as for a finding only it holds.
			if (named.some(({ answers }) => answers !== undefined)) bump(findings, [revision]);
			return { recorded, dismissed, verdict: Verdict.from(JSON.parse(JSON.stringify(stored))) };
		}
		// The review's own input with the findings version the dismissal moved to, so a later review that computes the same
		// input attaches to this task. The review's checkout stays while it exists, since
		// another worktree may hold another melian.yaml.
		const findingsVersion = (await tx.doc(FindingsDocument, root.id)).versions[revision] ?? 0;
		const checkout = existsSync(previous.repoRoot) ? previous.repoRoot : repoRoot;
		const input: AdjudicationTaskInput = {
			...previous,
			// An earlier build's input names no run. Its static and guardrail findings are then unproven, so it stays without
			// one, and the task records no verdict; with none to prove, its records stand as they are.
			...(previous.run === undefined && !previous.checks.some(({ name }) => StaticProof.covers(name))
				? { run: null }
				: {}),
			checks: previous.checks.map(withLegacyCaveats),
			repoRoot: checkout,
			findingsVersion,
			code: codeVersion("adjudication"),
			packages: melianInstall().digest,
			identified: melianInstall().identified,
		};
		const key = adjudicationKey(input);
		// The same dismissal again, as after a dismiss a crash cut short, waits for the adjudication it started, unless
		// that ended without deciding, failed included, as a review would rerun it.
		if (
			melianInstall().identified &&
			known.input === key &&
			(await attachable(tx, known.task, [...undecided, "failed"]))
		) {
			return { recorded, dismissed, task: known.task as TaskId<AdjudicationResult> };
		}
		const task = await tx.createTask(AdjudicationTask, input, { ownership: { kind: "conversation" } });
		await new RoundWriter(tx, root.id).keep(revision, task);
		index.reviews = { ...index.reviews, [revision]: { ...entry, adjudication: { task, input: key } } };
		return { recorded, dismissed, task };
	}, context);
	const answers = (verdict: Verdict, decided: boolean): RecordedDismissals => ({
		dismissed: new Map(recorded.map(({ id, ...each }) => [id, { ...each, finding: verdict.defect(id)!.speaker }])),
		verdict,
		decided,
	});
	if (task === undefined) return answers(standing, false);
	harness.resume();
	const blocked = (await harness.inspect(context)).tasks.some(
		(each) => each.record.id === (task as TaskId) && each.state.kind === "blocked",
	);
	if (blocked) {
		await harness.abortTask(task, context);
		throw new DismissError(
			"notInstalled",
			`the dismissal is recorded, but the harness cannot adjudicate; open it with DismissHarness, then ${again}`,
			where,
		);
	}
	let { outcome } = (await harness.waitForTask(task, context)).state;
	// A review of the revision that started after the dismissal's commit replaced its adjudication with one of its own,
	// which reads the dismissal; its verdict is the one to report.
	if (outcome.status === "completed" && outcome.result === "superseded") {
		const newer = (await harness.snapshot(ReviewIndex, root.id, context))?.reviews[revision]?.adjudication?.task;
		if (newer !== undefined && newer !== (task as number)) {
			({ outcome } = (await harness.waitForTask(newer as TaskId<AdjudicationResult>, context)).state);
		}
	}
	const verdict = await readVerdict(harness, root.id, revision, context);
	// The store can dismiss others with it, or in its place, that this machine never reported.
	const own = named.filter(({ answers }) => answers === undefined);
	if (
		outcome.status !== "completed" ||
		outcome.result !== "recorded" ||
		verdict === undefined ||
		!recorded.every(({ id }) => verdict.defect(id) !== undefined) ||
		![...own.map(({ id }) => id), ...dismissed].every(
			(report) => verdict.defect(report)?.speaker.properties.status === "dismissed",
		)
	) {
		const why = outcome.status === "failed" ? `: ${outcome.error.message}` : "";
		throw new DismissError(
			"adjudicationFailed",
			`the dismissal is recorded, but the verdict was not decided again${why}; ${again}`,
			where,
		);
	}
	return answers(verdict, true);
}
