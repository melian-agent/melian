import {
	type AlsoReportedAs,
	type DismissalPayloadV3,
	type Finding,
	type RecordEnvelope,
	visibleText,
} from "@melian-agent/core";
import {
	type AnsweringDismissal,
	type DismissalOptions,
	DismissError,
	type ReasonedDismissal,
	StoreFindings,
} from "@melian-agent/pipeline";
import { gitAuthor, type Io, ReviewSource, type StoredReview } from "./commands.ts";
import { LocalRecords } from "./local-records.ts";
import { OwedAnswer } from "./owed-answer.ts";
import { RecordSource } from "./record-source.ts";
import { CliError } from "./repository.ts";
import { parseTarget } from "./target.ts";

// `error`, or what to do where the text a person called removed is still there.
function stillThere(error: unknown): unknown {
	if (!(error instanceof DismissError && error.code === "stillThere")) return error;
	return new CliError(
		`${visibleText(error.message)}, so it is not removed. Push a commit that removes it first. If this change is what deletes the text from the base, its diff goes on showing it to every reviewer, and the pull request waits: no answer ends that yet, https://github.com/melian-agent/melian/issues/954`,
	);
}

// This machine's own store refused a write meant for it and a named one.
export class LocalStoreFailure extends Error {
	constructor(cause: unknown) {
		super(cause instanceof Error ? cause.message : String(cause));
		this.name = "LocalStoreFailure";
	}
}

// A dismissal as a record store's own records make it: which reports it answers, and the records that say so.
export class SharedDismissal {
	readonly by: string;
	// What the command prints of it, for a machine that holds no verdict of the finding.
	readonly told: {
		readonly finding: Finding;
		readonly also: readonly AlsoReportedAs[];
		readonly live: readonly AlsoReportedAs[];
		// What each standing dismissal it replaces or takes back said, and whose it was.
		readonly replaced: readonly (Pick<DismissalPayloadV3, "by" | "kind" | "reason"> & { readonly finding: string })[];
	};
	readonly #owed: OwedAnswer;
	// The command that lists the reports of planted text that still wait.
	readonly #lists: string;
	readonly #made: AnsweringDismissal;
	// Adds the records the store lacks to it, and nothing when it lacks none.
	readonly write: () => Promise<void>;

	private constructor(
		by: string,
		owed: OwedAnswer,
		made: AnsweringDismissal,
		write: () => Promise<void>,
		lists: string,
	) {
		const reports = [made.defect.speaker.report(), ...made.defect.members];
		const [own] = made.findings;
		this.by = by;
		this.told = {
			finding: made.finding,
			also: reports.filter(({ id }) => id !== own && made.findings.includes(id)),
			live: reports.filter(({ id }) => made.live.includes(id)),
			replaced: made.replaced.map(({ record, payload: { by, kind, reason } }) => ({
				finding: record.key,
				by,
				kind,
				reason,
			})),
		};
		this.#owed = owed;
		this.#lists = lists;
		this.#made = made;
		this.write = write;
	}

	// The dismissal of finding `id` in the store `text` names, for the change `stored` names. It copies what it read here,
	// and writes nothing to that store yet.
	static async of(
		io: Io,
		stored: StoredReview,
		text: string,
		id: string,
		dismissal: Omit<ReasonedDismissal, "by">,
		only: boolean,
	): Promise<SharedDismissal> {
		const { changeset, argument } = stored;
		const { repoRoot } = changeset;
		if (text.startsWith("git:") && parseTarget(argument).kind !== "pullRequest")
			throw new CliError(
				"a range's dismissal goes to a dir: store alone; a git store holds a pull request's records",
			);
		const reviewed = await ReviewSource.ofStored(stored, io.env);
		// A record counts only from a writer the base trusts, so a dismissal is written only under that policy.
		if (!(await reviewed.trustsWriters()))
			throw new CliError(
				"the base's melian.yaml does not set trust.writers: true, so no reader would count the dismissal's record",
			);
		const by = await gitAuthor(repoRoot);
		const { store } = await RecordSource.ofTarget(text, argument, io, repoRoot);
		const copy = await (await LocalRecords.of(repoRoot, io.env)).source(repoRoot);
		return SharedDismissal.in(store, reviewed, io.env, id, { ...dismissal, by }, only, copy).catch(
			async (error: unknown) => {
				if (error instanceof DismissError && error.code === "unknownFinding")
					throw new CliError(
						(await store.archived(argument, changeset, io.env)) ??
							`the records in ${visibleText(text)} report no finding ${id} that still counts; if only this machine's review found it, share that review first, with melian review --records or melian records relay`,
					);
				throw stillThere(error);
			},
		);
	}

	// The dismissal of finding `id` in the records this machine keeps, which are its own whatever the base says of a
	// store's writers, or `undefined` when they report no such finding, as for a static check's.
	static async here(
		io: Io,
		stored: StoredReview,
		id: string,
		dismissal: Omit<ReasonedDismissal, "by">,
		only: boolean,
	): Promise<SharedDismissal | undefined> {
		const { repoRoot } = stored.changeset;
		const local = await LocalRecords.of(repoRoot, io.env);
		if (!local.kept()) return undefined;
		const by = await gitAuthor(repoRoot);
		const reviewed = await ReviewSource.ofStored(stored, io.env);
		const store = await local.source(repoRoot);
		const said = { ...dismissal, by };
		return SharedDismissal.in(store, reviewed, io.env, id, said, only).catch((error: unknown) => {
			if (error instanceof DismissError && error.code === "unknownFinding") return undefined;
			throw stillThere(error);
		});
	}

	// The dismissal of finding `id` that `store`'s records give under `reviewed`'s policy. It copies what it read to `copy`,
	// since the dismissal names those records, and writes no dismissal yet. With no `copy`, `store` is this machine's own.
	static async in(
		store: RecordSource,
		{ changeset, source }: ReviewSource,
		env: Io["env"],
		id: string,
		dismissal: ReasonedDismissal,
		only: boolean,
		copy?: RecordSource,
	): Promise<SharedDismissal> {
		const owed = await OwedAnswer.read({ changeset, source, store, env });
		const keep = (kept: readonly RecordEnvelope[]) =>
			copy?.add([...kept], changeset.repoRoot, env).catch((cause: unknown) => {
				throw new LocalStoreFailure(cause);
			});
		await keep(owed.read.records);
		const { records, answer, policy } = owed;
		const made = await (await StoreFindings.read({ changeset, records, answer, policy })).dismiss(
			id,
			dismissal,
			only,
		);
		const envelopes = made.records.map((record) => record.toJSON());
		return new SharedDismissal(
			dismissal.by,
			owed,
			made,
			async () => {
				// Here first, as a review writes: a store that fails must not cost this machine what it must wait for.
				await keep(envelopes);
				if (envelopes.length > 0) await store.add(envelopes, changeset.repoRoot, env);
			},
			copy === undefined ? "melian findings" : "melian coverage",
		);
	}

	// Whether the store holds the dismissal already, in the same words.
	get repeated(): boolean {
		return this.#made.records.length === 0;
	}

	// What a dismissal of planted text as anything but a false alarm did, for the person who made it: whether reviews
	// count again from this head on. `removed` is the command that says the text is gone at it. `undefined` for any other
	// dismissal.
	async removal(kind: ReasonedDismissal["kind"], removed: string): Promise<string | undefined> {
		const { finding } = this.told;
		if (kind === "false-positive" || !finding.injectionAttempt()) return undefined;
		const { planted } = await this.#owed.once(this.#made.records.map((record) => record.toJSON()));
		const open = planted.some((each) => each.finding === finding.id);
		if (kind !== "removed" && !open)
			return `This report stays closed: a person said the text was removed, and that still stands. ${this.#lists} says which reviews count.\n`;
		if (planted.length === 0)
			return "Only reviews from this head on count now, on your word that the text is gone. Melian looked for it only as it was reported.\n";
		if (!open)
			return `This report is closed, and no review counts yet: other reports of planted text still wait for an answer. ${this.#lists} lists them.\n`;
		return kind === "removed"
			? "No review counts yet. Either a record an older Melian wrote reports the text too, which no answer reaches, or git could not say which reviews came after this commit. Fetch the pull request's history and run this command again.\n"
			: `No review counts yet, since the text was real. Push a commit that removes it, and read that commit. If the text is gone at this one, say so with this command, by which you vouch for this commit:\n  ${removed}\n`;
	}

	// What this machine records of it beside its own review.
	get here(): NonNullable<DismissalOptions["records"]> {
		return { findings: this.#made.findings, write: this.write };
	}
}
