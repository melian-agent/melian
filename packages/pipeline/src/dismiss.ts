import { existsSync } from "node:fs";
import {
	type AlsoReportedAs,
	type FileEntries,
	Finding,
	FindingError,
	type RecordEnvelope,
	type RecordStore,
	Revision,
	SharedRecord,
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
import {
	type Dismissal,
	dismissFinding,
	FindingsDocument,
	siteAt,
	type Withdrawal,
	withdrawFinding,
} from "./findings.ts";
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
	type Tx,
} from "./harness.ts";
import { modelsOf, type ReviewModels } from "./models.ts";
import type { UnsharedDismissal } from "./review.ts";
import { attachable, ReviewIndex, type ReviewIndexState, undecided } from "./review-index.ts";
import { ReviewRecords } from "./review-records.ts";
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

const again = "run melian review again";

// The adjudication input the stored review of `revision` last decided with.
function previousInput(
	index: ReviewIndexState,
	revision: string,
	where: { revision: string; finding: string },
): AdjudicationTaskInput {
	const known = index.reviews[revision]?.adjudication;
	if (known === undefined) {
		throw new DismissError("notReviewed", `Melian has no adjudication of ${revision} to repeat; ${again}`, where);
	}
	return JSON.parse(known.input) as AdjudicationTaskInput;
}

// Inside the commit that changed a finding's lifecycle: the adjudication task that decides the verdict again, over the
// review's own input with the findings version the change moved to, named in the review index, so a later review that
// computes the same input attaches to it. The review's checkout stays while it exists, since another worktree may hold
// another melian.yaml.
async function adjudicateAgain(
	tx: Tx,
	root: ConversationId,
	revision: string,
	index: ReviewIndexState,
	repoRoot: string,
): Promise<TaskId<AdjudicationResult>> {
	const entry = index.reviews[revision]!;
	const known = entry.adjudication!;
	const previous = JSON.parse(known.input) as AdjudicationTaskInput;
	const findingsVersion = (await tx.doc(FindingsDocument, root)).versions[revision] ?? 0;
	const checkout = existsSync(previous.repoRoot) ? previous.repoRoot : repoRoot;
	const input: AdjudicationTaskInput = {
		...previous,
		checks: previous.checks.map(withLegacyCaveats),
		repoRoot: checkout,
		findingsVersion,
		code: codeVersion("adjudication"),
		packages: melianInstall().digest,
		identified: melianInstall().identified,
	};
	const key = adjudicationKey(input);
	// The same change again, as after a command a crash cut short, waits for the adjudication it started, unless that
	// ended without deciding, failed included, as a review would rerun it.
	if (
		melianInstall().identified &&
		known.input === key &&
		(await attachable(tx, known.task, [...undecided, "failed"]))
	) {
		return known.task as TaskId<AdjudicationResult>;
	}
	const task = await tx.createTask(AdjudicationTask, input, { ownership: { kind: "conversation" } });
	await new RoundWriter(tx, root).keep(revision, task);
	index.reviews = { ...index.reviews, [revision]: { ...entry, adjudication: { task, input: key } } };
	return task;
}

// After the commit: waits for `task`, or for the adjudication a review that started since replaced it with, and returns
// the verdict it decided. Throws `notInstalled` when the harness cannot adjudicate, and `adjudicationFailed` unless the
// adjudication recorded a verdict that `shows` the change.
async function decided(
	harness: Harness,
	root: ConversationId,
	revision: string,
	task: TaskId<AdjudicationResult>,
	change: { readonly act: string; readonly shows: (verdict: Verdict) => boolean },
	where: { revision: string; finding: string },
	context: Context,
): Promise<Verdict> {
	harness.resume();
	const blocked = (await harness.inspect(context)).tasks.some(
		(each) => each.record.id === (task as TaskId) && each.state.kind === "blocked",
	);
	if (blocked) {
		await harness.abortTask(task, context);
		throw new DismissError(
			"notInstalled",
			`the ${change.act} is recorded, but the harness cannot adjudicate; open it with DismissHarness, then ${again}`,
			where,
		);
	}
	let { outcome } = (await harness.waitForTask(task, context)).state;
	// A review of the revision that started after the commit replaced its adjudication with one of its own, which reads
	// the change; its verdict is the one to report.
	if (outcome.status === "completed" && outcome.result === "superseded") {
		const newer = (await harness.snapshot(ReviewIndex, root, context))?.reviews[revision]?.adjudication?.task;
		if (newer !== undefined && newer !== (task as number)) {
			({ outcome } = (await harness.waitForTask(newer as TaskId<AdjudicationResult>, context)).state);
		}
	}
	const verdict = await readVerdict(harness, root, revision, context);
	if (
		outcome.status !== "completed" ||
		outcome.result !== "recorded" ||
		verdict === undefined ||
		!change.shows(verdict)
	) {
		const why = outcome.status === "failed" ? `: ${outcome.error.message}` : "";
		throw new DismissError(
			"adjudicationFailed",
			`the ${change.act} is recorded, but the verdict was not decided again${why}; ${again}`,
			where,
		);
	}
	return verdict;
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
	 * only through a hunk stays live, and the ID of a report merged into it dismisses that report alone.
	 */
	readonly only?: boolean;
	/**
	 * The checkout the verdict's per-path policy is read from, in place of the one the review ran in, which may have
	 * been a worktree since removed.
	 */
	readonly repoRoot: string;
	/**
	 * The record store to write each dismissal's record to, once, as it is made, and the changeset's ID there. Its record
	 * supersedes the dismissals of the finding that stand in the store. Without it, no record is written, and a later
	 * export leaves the dismissal unshared, as `madeWithoutStore`: only the writer, as it dismissed, can name the rounds
	 * it held.
	 */
	readonly records?: { readonly store: RecordStore; readonly changeset: string };
	readonly context?: Context;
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
	/** The dismissals given `records` could not share, each left for no review to export either. */
	readonly unshared: readonly UnsharedDismissal[];
}

// The entries of every file a sighting at the revision cites, and of each mitigating file, read before the commit since
// git cannot run inside one: the commit picks which sighting stands for each report it dismisses. None for a dismissal
// with no kind, which keeps no entries.
async function restingOn(
	harness: Harness,
	root: ConversationId,
	{ dismissal, revision, repoRoot }: DismissalOptions,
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
 * the changeset's findings document, so it holds across reruns and new heads until the finding's trigger changes
 * materially. Adjudication, which alone writes resolution, then reads it: the commit that records the dismissal also
 * creates an adjudication task over the review's own input, with the findings version the dismissal moved to, and
 * names it in the review index, so a later review of the revision attaches to it rather than deciding a third time.
 *
 * A dismissal with a `kind` keeps the tree entries, at the revision's base and head, of the files the finding's sighting
 * cites and of each file in `mitigatedBy`, read from the checkout at `repoRoot` before the commit.
 *
 * Throws core's `FindingError` `invalidDismissal` for a dismissal it refuses, a file in `mitigatedBy` the head holds
 * none at included, and {@link DismissError}: `notReviewed` when no verdict is stored for the revision,
 * `unknownFinding` when the verdict holds no finding with the ID, `reviewChanged` when a review changed the finding's
 * sightings while the dismissal read their files, `notInstalled` when the harness does not define the adjudication
 * task, and `adjudicationFailed` when the dismissal was recorded but the verdict could not be decided again.
 */
export async function recordDismissal(options: DismissalOptions): Promise<RecordedDismissal> {
	const { harness, id, dismissal, repoRoot } = options;
	const context = options.context ?? backgroundContext;
	const revision = Revision.key(options.revision);
	const where = { revision, finding: id };
	const root = await harness.root(context);
	// With a store, all or nothing: the record reaches the store inside the dismissal's commit, so a store that fails
	// leaves no dismissal on the host. A commit that fails after the write leaves the record saying dismissed while the
	// host still blocks, so a reader of the record passes what the host blocks until the same dismissal again commits
	// it; that run writes the same record.
	// A write the store reports failed may have landed, as its port allows, so its refusal says to run dismiss again.
	const refusing = <T>(step: () => Promise<T>, wrote = false) =>
		step().catch((error: unknown) => {
			const why = error instanceof Error ? error.message : String(error);
			const again = wrote ? "; the store may hold its record, so run the command again" : "";
			throw new DismissError(
				"storeFailed",
				`the dismissal is not recorded, because the record store failed: ${why}${again}`,
				{
					...where,
					cause: error,
				},
			);
		});
	const { records: target } = options;
	const listing = target && (await refusing(() => target.store.list(target.changeset)));
	// Read before the commit: a static finding's dismissal is shared only when a stored request proves its run.
	const proof = target && (await StaticProof.read(harness, root.id, context));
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
	const unshared: UnsharedDismissal[] = [];
	const { replaced, also, live, task } = await root.commit(async (tx) => {
		// Read in the commit, so a review that recorded another verdict a moment before decides what the ID names.
		const stored = (await tx.doc(VerdictDocument, root.id)).verdicts[revision];
		if (stored === undefined) throw new DismissError("notReviewed", `Melian has no review of ${revision}`, where);
		const found = Verdict.from(stored).defect(id);
		if (found === undefined) {
			throw new DismissError("unknownFinding", `the review of ${revision} has no finding ${id}`, where);
		}
		const index = await tx.doc(ReviewIndex, root.id);
		const previous = previousInput(index, revision, where);
		const findings = await tx.doc(FindingsDocument, root.id);
		const recorded = findings.items;
		// A report's site at this revision, as the snippet pass groups by, among the producers the review selected. A
		// member at another site joined the speaker only through a hunk, so its text was never the speaker's, and
		// dismissing the speaker leaves it live.
		const siteOf = (report: string) => siteAt(findings, report, revision, previous.producers);
		const site = siteOf(found.speaker.id);
		// Only a static or guardrail report lacks a site, and one never has members: it merges by neither pass.
		const apart = new Set(found.members.filter((other) => siteOf(other.id) !== site).map((other) => other.id));
		// The finding as the verdict shows it: its own report and every report the snippet pass merged into it, so
		// dismissing one defect never leaves another check's report of the same code live, unless the caller asked for
		// the one report alone.
		const reports = found.dismiss(id, options.only, apart);
		const [own] = reports;
		const dismissed = [...new Set(reports)].filter((report) => Object.hasOwn(recorded, report));
		// The severity the verdict showed each report at, which bounds the restatements its dismissal may carry to.
		const shown = new Map([
			[found.speaker.id, found.speaker.properties.severity],
			...found.members.map((member) => [member.id, member.severity] as const),
		]);
		let replaced: Dismissal | undefined;
		for (const report of dismissed) {
			const before = await dismissFinding(
				tx,
				root.id,
				report,
				dismissal,
				revision,
				shown.get(report),
				previous.producers,
				lookup,
			);
			if (report === own) replaced = before;
		}
		if (target !== undefined) {
			const state = await tx.doc(FindingsDocument, root.id);
			const records = ReviewRecords.of(target.changeset, options.revision);
			const made: RecordEnvelope[] = [];
			for (const report of dismissed) {
				try {
					const record = records.madeOf(state, report, listing!, proof);
					if (record !== undefined) made.push(record.toJSON());
				} catch (error) {
					if (!(error instanceof DismissError) || error.code !== "unprovenRun") throw error;
					unshared.push({ finding: report, code: error.code });
				}
			}
			await refusing(() => target.store.add(made), true);
		}
		// Copies: the stored verdict is the commit's own view, unusable once the commit settles.
		const also = found.members
			.filter((other) => other.id !== own && dismissed.includes(other.id))
			.map((other) => ({ ...other }));
		const live = [found.speaker.report(), ...found.members]
			.filter((other) => !reports.includes(other.id))
			.map((other) => ({ ...other }));
		const task = await adjudicateAgain(tx, root.id, revision, index, repoRoot);
		return { replaced, also, live, task };
	}, context);
	const dismissedIn = (verdict: Verdict) => verdict.defect(id)?.speaker.properties.status === "dismissed";
	const verdict = await decided(
		harness,
		root.id,
		revision,
		task,
		{ act: "dismissal", shows: dismissedIn },
		where,
		context,
	);
	const finding = verdict.defect(id)!.speaker;
	return { finding, also, live, ...(replaced === undefined ? {} : { replaced }), verdict, unshared };
}

/** What {@link recordWithdrawal} withdraws. */
export interface WithdrawalOptions {
	/** A harness over the changeset's storage that defines the adjudication task, such as a {@link DismissHarness}'s. */
	readonly harness: Harness;
	/** The base and head of the stored review the finding belongs to. */
	readonly revision: { readonly base: string; readonly head: string };
	/** The finding's ID, as the stored verdict names it. */
	readonly id: string;
	readonly withdrawal: Withdrawal;
	/** Withdraw the dismissal of the report `id` names alone, as `only` dismisses it alone. */
	readonly only?: boolean;
	/** The checkout to read the verdict's per-path policy from, as for {@link recordDismissal}. */
	readonly repoRoot: string;
	/**
	 * The record store to write a withdrawal record to, for each withdrawn dismissal whose record it holds, keyed by that
	 * record's ID, and the changeset's ID there.
	 */
	readonly records?: { readonly store: RecordStore; readonly changeset: string };
	readonly context?: Context;
}

/** What {@link recordWithdrawal} withdrew, and the verdict decided again without it. */
export interface RecordedWithdrawal {
	/** The finding as the new verdict holds it. */
	readonly finding: Finding;
	/** The dismissal of the report `id` names that was withdrawn. */
	readonly withdrawn: Dismissal;
	/** The other reports whose dismissals were withdrawn with it. */
	readonly also: readonly AlsoReportedAs[];
	readonly verdict: Verdict;
	/** The withdrawn dismissals the store holds no record of, so no withdrawal record was written for them. */
	readonly unshared: readonly UnsharedDismissal[];
}

/**
 * Withdraws the dismissal that applies now to a finding of a stored review, and decides the review's verdict again: the
 * dismissal of every report a dismissal of `id` would record, as {@link recordDismissal} picks them, that stands
 * dismissed. Each moves to its finding's history with the withdrawal. Given `records`, it writes, in the same commit, a
 * withdrawal record for each withdrawn dismissal whose record the store holds.
 *
 * Throws core's `FindingError` `invalidDismissal` for a blank withdrawer or time or a reason core refuses, and
 * {@link DismissError}: `notDismissed` when no such report stands dismissed, `inherited` when the finding only inherits
 * another finding's dismissal, and the codes {@link recordDismissal} throws for a missing review, finding, store or
 * adjudication.
 */
export async function recordWithdrawal(options: WithdrawalOptions): Promise<RecordedWithdrawal> {
	const { harness, id, withdrawal, repoRoot } = options;
	const context = options.context ?? backgroundContext;
	const revision = Revision.key(options.revision);
	const where = { revision, finding: id };
	const root = await harness.root(context);
	const { records: target } = options;
	const refusing = <T>(step: () => Promise<T>, wrote = false) =>
		step().catch((error: unknown) => {
			const why = error instanceof Error ? error.message : String(error);
			const again = wrote ? "; the store may hold its record, so run the command again" : "";
			throw new DismissError(
				"storeFailed",
				`the withdrawal is not recorded, because the record store failed: ${why}${again}`,
				{ ...where, cause: error },
			);
		});
	const listing = target && (await refusing(() => target.store.list(target.changeset)));
	const proof = target && (await StaticProof.read(harness, root.id, context));
	const unshared: UnsharedDismissal[] = [];
	const { withdrawn, also, task } = await root.commit(async (tx) => {
		const stored = (await tx.doc(VerdictDocument, root.id)).verdicts[revision];
		if (stored === undefined) throw new DismissError("notReviewed", `Melian has no review of ${revision}`, where);
		const found = Verdict.from(stored).defect(id);
		if (found === undefined) {
			throw new DismissError("unknownFinding", `the review of ${revision} has no finding ${id}`, where);
		}
		const index = await tx.doc(ReviewIndex, root.id);
		const previous = previousInput(index, revision, where);
		const findings = await tx.doc(FindingsDocument, root.id);
		const siteOf = (report: string) => siteAt(findings, report, revision, previous.producers);
		const site = siteOf(found.speaker.id);
		const apart = new Set(found.members.filter((other) => siteOf(other.id) !== site).map((other) => other.id));
		const reports = found.dismiss(id, options.only, apart);
		const [own] = reports;
		const standing = [...new Set(reports)].filter(
			(report) => findings.items[report]?.lifecycle.status === "dismissed",
		);
		// A report's dismissal as its history keeps it once withdrawn, while none has replaced it.
		const ended = (report: string) => {
			const lifecycle = findings.items[report]?.lifecycle;
			const last = lifecycle?.history.at(-1);
			return lifecycle?.status !== "dismissed" && last?.withdrawn !== undefined ? last : undefined;
		};
		const again = standing.includes(own!) ? undefined : ended(own!);
		// A withdrawal repeated writes the records it wrote, wherever they are missing, and decides the verdict again.
		if (again !== undefined) {
			const same = (report: string) => JSON.stringify(ended(report)?.withdrawn) === JSON.stringify(again.withdrawn);
			const repeated = [...new Set(reports)].filter(same);
			if (target !== undefined) {
				const records = ReviewRecords.of(target.changeset, options.revision);
				const withdrawals = new Set(listing!.filter((each) => each.kind === "withdrawal").map(({ key }) => key));
				const made = repeated.flatMap((report) => {
					const { dismissedBy: by, dismissedReason: reason, dismissedAt: at, withdrawn } = ended(report)!;
					const held = listing!
						.filter((each) => each.kind === "dismissal" && each.key === report)
						.filter(({ payload }) => {
							const made = payload as { by?: unknown; reason?: unknown; at?: unknown };
							return made.by === by && made.reason === reason && made.at === at;
						});
					if (new Set(held.map((each) => ReviewRecords.sameDismissal(each))).size > 1)
						throw new DismissError(
							"ambiguousRecord",
							`the store holds two dismissals of ${report} made by ${by} at ${at} for one reason, so the withdrawal cannot tell which it ended; nothing was written`,
							where,
						);
					if (held.length === 0) unshared.push({ finding: report, code: "madeWithoutStore" });
					return held
						.map((each) => SharedRecord.parseEnvelope(each).id)
						.filter((made) => !withdrawals.has(made))
						.map((made) => records.withdrawal(made, withdrawn!).toJSON());
				});
				await refusing(() => target.store.add(made), true);
			}
			const {
				dismissedBy: by,
				dismissedReason: reason,
				dismissedAt: at,
				dismissedKind: kind,
				dismissedMitigatedBy,
			} = again;
			const withdrawn: Dismissal = {
				by,
				reason,
				at,
				...(kind === undefined ? {} : { kind }),
				...(dismissedMitigatedBy === undefined ? {} : { mitigatedBy: [...dismissedMitigatedBy] }),
			};
			const also = found.members
				.filter((other) => other.id !== own && repeated.includes(other.id))
				.map((other) => ({ ...other }));
			return { withdrawn, also, task: await adjudicateAgain(tx, root.id, revision, index, repoRoot) };
		}
		if (!standing.includes(own!)) {
			const from = own === found.speaker.id ? found.speaker.properties.dismissal?.inheritedFrom : undefined;
			if (from !== undefined)
				throw new DismissError(
					"inherited",
					`the finding ${id} inherits the dismissal of ${from}, and an inherited dismissal cannot be withdrawn yet: https://github.com/melian-agent/melian/issues/759. Withdrawing ${from} ends it for every finding that inherits it`,
					where,
				);
			throw new DismissError(
				"notDismissed",
				`the review of ${revision} has no dismissal of ${id} to withdraw`,
				where,
			);
		}
		// The records of the dismissals being withdrawn, read before the withdrawal ends them.
		const made: RecordEnvelope[] = [];
		if (target !== undefined) {
			const records = ReviewRecords.of(target.changeset, options.revision);
			for (const report of standing) {
				try {
					const held = records.dismissalOf(findings, report, listing!, proof);
					if (held !== undefined) made.push(records.withdrawal(held.id, withdrawal).toJSON());
				} catch (error) {
					if (
						!(error instanceof DismissError) ||
						(error.code !== "unprovenRun" && error.code !== "madeWithoutStore")
					)
						throw error;
					unshared.push({ finding: report, code: error.code });
				}
			}
		}
		let withdrawn: Dismissal | undefined;
		for (const report of standing) {
			const before = await withdrawFinding(tx, root.id, report, withdrawal);
			if (report === own) withdrawn = before;
		}
		if (target !== undefined) await refusing(() => target.store.add(made), true);
		const also = found.members
			.filter((other) => other.id !== own && standing.includes(other.id))
			.map((other) => ({ ...other }));
		const task = await adjudicateAgain(tx, root.id, revision, index, repoRoot);
		return { withdrawn: withdrawn!, also, task };
	}, context);
	const live = (verdict: Verdict) => {
		const defect = verdict.defect(id);
		if (defect === undefined) return false;
		if (defect.speaker.id !== id) return defect.members.find((each) => each.id === id)?.dismissed !== true;
		const { status, dismissal } = defect.speaker.properties;
		return status !== "dismissed" || dismissal?.inheritedFrom !== undefined;
	};
	const verdict = await decided(harness, root.id, revision, task, { act: "withdrawal", shows: live }, where, context);
	return { finding: verdict.defect(id)!.speaker, withdrawn, also, verdict, unshared };
}
