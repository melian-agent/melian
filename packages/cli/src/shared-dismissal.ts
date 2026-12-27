import { type AlsoReportedAs, type DismissalPayloadV3, type Finding, visibleText } from "@melian-agent/core";
import {
	type AnsweringDismissal,
	type DismissalOptions,
	DismissError,
	type ReasonedDismissal,
	StoreFindings,
} from "@melian-agent/pipeline";
import { gitAuthor, type Io, ReviewSource, type StoredReview } from "./commands.ts";
import { OwedAnswer } from "./owed-answer.ts";
import { RecordSource } from "./record-source.ts";
import { CliError } from "./repository.ts";
import { parseTarget } from "./target.ts";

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
	readonly #made: AnsweringDismissal;
	// Adds the records the store lacks to it, and nothing when it lacks none.
	readonly write: () => Promise<void>;

	private constructor(by: string, owed: OwedAnswer, made: AnsweringDismissal, write: () => Promise<void>) {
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
		this.#made = made;
		this.write = write;
	}

	// The dismissal of finding `id` in the store `text` names, for the change `stored` names. It writes nothing yet.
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
		return SharedDismissal.in(store, reviewed, io.env, id, { ...dismissal, by }, only).catch((error: unknown) => {
			if (error instanceof DismissError && error.code === "unknownFinding")
				throw new CliError(
					`the records in ${visibleText(text)} report no finding ${id} that still counts; if only this machine's review found it, share that review first, with melian review --records or melian records relay`,
				);
			throw error;
		});
	}

	// The dismissal of finding `id` that `store`'s records give under `reviewed`'s policy. It writes nothing yet.
	static async in(
		store: RecordSource,
		{ changeset, source }: ReviewSource,
		env: Io["env"],
		id: string,
		dismissal: ReasonedDismissal,
		only: boolean,
	): Promise<SharedDismissal> {
		const owed = await OwedAnswer.read({ changeset, source, store, env });
		const { records, answer, policy } = owed;
		const made = await (await StoreFindings.read({ changeset, records, answer, policy })).dismiss(
			id,
			dismissal,
			only,
		);
		const envelopes = made.records.map((record) => record.toJSON());
		return new SharedDismissal(dismissal.by, owed, made, async () => {
			if (envelopes.length > 0) await store.add(envelopes, changeset.repoRoot, env);
		});
	}

	// Whether the store holds the dismissal already, in the same words.
	get repeated(): boolean {
		return this.#made.records.length === 0;
	}

	// What a dismissal of planted text as anything but a false alarm did, for the person who made it: whether the text is
	// gone, so that reviews count again from this head on. `undefined` for any other dismissal.
	async removal(kind: ReasonedDismissal["kind"]): Promise<string | undefined> {
		const { finding } = this.told;
		if (kind === "false-positive" || !finding.injectionAttempt()) return undefined;
		const { planted } = await this.#owed.once(this.#made.records.map((record) => record.toJSON()));
		if (planted.length > 0 && !planted.some((each) => each.finding === finding.id))
			return "This report is closed, and no review counts yet: other reports of planted text still wait for an answer. melian coverage lists them.\n";
		return planted.length > 0
			? "No review counts yet: a file this change touches still holds a line of the reported text, or its diff shows it, or git could not say, or a review cut off before it finished reported it too. Push a commit that removes every line reported, then run this again. If this change is what deletes the text, its diff goes on showing it to every reviewer, and the pull request waits: no answer ends that yet, https://github.com/melian-agent/melian/issues/954\n"
			: "Only reviews from this head on count now. Melian checked that no file the change touches holds a line of the report, word for word. It did not check for the same thing said in other words.\n";
	}

	// What this machine records of it beside its own review.
	get here(): NonNullable<DismissalOptions["records"]> {
		return { findings: this.#made.findings, write: this.write };
	}
}
