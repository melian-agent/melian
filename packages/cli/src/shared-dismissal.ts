import {
	type AlsoReportedAs,
	type DismissalPayloadV3,
	type Finding,
	type RecordEnvelope,
	visibleText,
} from "@melian-agent/core";
import { type AnsweringDismissal, DismissError, type ReasonedDismissal, StoreFindings } from "@melian-agent/pipeline";
import { gitAuthor, type Io, ReviewSource, type StoredReview } from "./commands.ts";
import { LocalRecords } from "./local-records.ts";
import { OwedAnswer } from "./owed-answer.ts";
import { RecordSource } from "./record-source.ts";
import { CliError } from "./repository.ts";
import { parseTarget } from "./target.ts";

// Why a finding cannot be dismissed, and what to do where the text a person called removed is still there.
function refusal({ code, message }: DismissError): string {
	if (code !== "stillThere") return message;
	return `${visibleText(message)}, so it is not removed. Push a commit that removes it first. If this change is what deletes the text from the base, its diff goes on showing it to every reviewer, and the pull request waits: no answer ends that yet, https://github.com/melian-agent/melian/issues/954`;
}

// This machine's own store refused a write meant for it and a named one.
export class LocalStoreFailure extends Error {
	constructor(cause: unknown) {
		super(cause instanceof Error ? cause.message : String(cause));
		this.name = "LocalStoreFailure";
	}
}

// What the records of a store make of one finding's dismissal.
export class SharedDismissal {
	readonly finding: Finding;
	// Each finding it answers, the one named first unless a verifier refuted it.
	readonly answers: readonly string[];
	readonly also: readonly AlsoReportedAs[];
	// The other reports of its defect that no finding of the same command answers.
	readonly live: readonly AlsoReportedAs[];
	// What each standing dismissal it replaces or takes back said, and whose it was.
	readonly replaced: readonly (Pick<DismissalPayloadV3, "by" | "kind" | "reason"> & { readonly finding: string })[];
	// Whether the store holds it already, in the same words.
	readonly repeated: boolean;

	constructor(made: AnsweringDismissal, answered: ReadonlySet<string>) {
		const reports = [made.defect.speaker.report(), ...made.defect.members];
		const [own] = made.findings;
		this.finding = made.finding;
		this.answers = made.findings;
		this.also = reports.filter(({ id }) => id !== own && made.findings.includes(id));
		this.live = reports.filter(({ id }) => made.live.includes(id) && !answered.has(id));
		this.replaced = made.replaced.map(({ record, payload: { by, kind, reason } }) => ({
			finding: record.key,
			by,
			kind,
			reason,
		}));
		this.repeated = made.records.length === 0;
	}
}

// One command's dismissals as a record store's own records make them: which reports each answers, and their records.
export class SharedDismissals {
	readonly by: string;
	// By the ID each was named by. This machine's own store leaves out a finding it does not report.
	readonly each: ReadonlyMap<string, SharedDismissal>;
	// Why the store refuses each finding it cannot dismiss. With any, nothing may be written.
	readonly refusals: ReadonlyMap<string, string>;
	readonly #owed: OwedAnswer;
	// The command that lists the reports of planted text that still wait.
	readonly #lists: string;
	readonly #records: readonly RecordEnvelope[];
	// Adds the records the store lacks to it, in one call, and none when it lacks none.
	readonly write: () => Promise<void>;

	private constructor(fields: {
		by: string;
		each: ReadonlyMap<string, SharedDismissal>;
		refusals: ReadonlyMap<string, string>;
		owed: OwedAnswer;
		records: readonly RecordEnvelope[];
		write: () => Promise<void>;
		lists: string;
	}) {
		this.by = fields.by;
		this.each = fields.each;
		this.refusals = fields.refusals;
		this.#owed = fields.owed;
		this.#records = fields.records;
		this.write = fields.write;
		this.#lists = fields.lists;
	}

	// The dismissals of findings `ids` in the store `text` names, for the change `stored` names. It copies what it read
	// here, and writes nothing to that store yet.
	static async of(
		io: Io,
		stored: StoredReview,
		text: string,
		ids: readonly string[],
		dismissal: Omit<ReasonedDismissal, "by">,
		only: boolean,
	): Promise<SharedDismissals> {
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
		const unknown = async (id: string) =>
			(await store.archived(argument, changeset, io.env)) ??
			`the records in ${visibleText(text)} report no finding ${id} that still counts; if only this machine's review found it, share that review first, with melian review --records or melian records relay`;
		return SharedDismissals.in(store, reviewed, io.env, ids, { ...dismissal, by }, only, unknown, copy);
	}

	// The dismissals of findings `ids` in the records this machine keeps, which are its own whatever the base says of a
	// store's writers, or `undefined` when it keeps none. It leaves out a finding they do not report, as a static check's.
	static async here(
		io: Io,
		stored: StoredReview,
		ids: readonly string[],
		dismissal: Omit<ReasonedDismissal, "by">,
		only: boolean,
	): Promise<SharedDismissals | undefined> {
		const { repoRoot } = stored.changeset;
		const local = await LocalRecords.of(repoRoot, io.env);
		if (!local.kept()) return undefined;
		const by = await gitAuthor(repoRoot);
		const reviewed = await ReviewSource.ofStored(stored, io.env);
		const store = await local.source(repoRoot);
		return SharedDismissals.in(store, reviewed, io.env, ids, { ...dismissal, by }, only, async () => undefined);
	}

	// The dismissals of findings `ids` that `store`'s records give under `reviewed`'s policy, from one reading of them. It
	// copies what it read to `copy`, since a dismissal names those records, and writes no dismissal yet. With no `copy`,
	// `store` is this machine's own. `unknown` says why one the store does not report is refused, or leaves it out.
	static async in(
		store: RecordSource,
		{ changeset, source }: ReviewSource,
		env: Io["env"],
		ids: readonly string[],
		dismissal: ReasonedDismissal,
		only: boolean,
		unknown: (id: string) => Promise<string | undefined>,
		copy?: RecordSource,
	): Promise<SharedDismissals> {
		const owed = await OwedAnswer.read({ changeset, source, store, env });
		const keep = (kept: readonly RecordEnvelope[]) =>
			copy?.add([...kept], changeset.repoRoot, env).catch((cause: unknown) => {
				throw new LocalStoreFailure(cause);
			});
		await keep(owed.read.records);
		const { records, answer, policy } = owed;
		const findings = await StoreFindings.read({ changeset, records, answer, policy });
		const made = new Map<string, AnsweringDismissal>();
		const refusals = new Map<string, string>();
		for (const id of ids) {
			const refused = async (error: unknown) => {
				if (!(error instanceof DismissError)) throw error;
				const why = error.code === "unknownFinding" ? await unknown(id) : refusal(error);
				if (why !== undefined) refusals.set(id, why);
			};
			await findings.dismiss(id, dismissal, only).then((each) => made.set(id, each), refused);
		}
		const all = [...made.values()];
		const answered = new Set(all.flatMap(({ findings }) => findings));
		// Two findings can answer one report, in one record.
		const envelopes = [
			...new Map(all.flatMap(({ records }) => records).map((record) => [record.id, record.toJSON()])).values(),
		];
		return new SharedDismissals({
			by: dismissal.by,
			each: new Map([...made].map(([id, each]) => [id, new SharedDismissal(each, answered)])),
			refusals,
			owed,
			records: envelopes,
			write: async () => {
				// Here first, as a review writes: a store that fails must not cost this machine what it must wait for.
				await keep(envelopes);
				if (envelopes.length > 0) await store.add(envelopes, changeset.repoRoot, env);
			},
			lists: copy === undefined ? "melian findings" : "melian coverage",
		});
	}

	// What a dismissal of planted text as anything but a false alarm did, for the person who made it: whether reviews
	// count again from this head on. `removed` gives the command that says the text of some findings is gone at it. Empty
	// for any other dismissal.
	async removal(
		kind: ReasonedDismissal["kind"],
		removed: (ids: readonly string[]) => string,
	): Promise<readonly string[]> {
		const reports = [...this.each.values()].map(({ finding }) => finding).filter((each) => each.injectionAttempt());
		if (kind === "false-positive" || reports.length === 0) return [];
		const { planted } = await this.#owed.once(this.#records);
		const waiting = new Set(planted.map(({ finding }) => finding));
		const [open, closed] = [true, false].map((waits) =>
			reports.map(({ id }) => id).filter((id) => waiting.has(id) === waits),
		) as [string[], string[]];
		if (kind === "removed" && planted.length === 0)
			return [
				"Only reviews from this head on count now, on your word that the text is gone. Melian looked for it only as it was reported.\n",
			];
		const shut =
			kind === "removed"
				? `Closed: ${closed.join(", ")}. No review counts yet: other reports of planted text still wait for an answer. ${this.#lists} lists them.\n`
				: `Still closed: ${closed.join(", ")}. A person said the text was removed, and that stands. ${this.#lists} says which reviews count.\n`;
		const waits =
			kind === "removed"
				? "No review counts yet. Either a record an older Melian wrote reports the text too, which no answer reaches, or git could not say which reviews came after this commit. Fetch the pull request's history and run this command again.\n"
				: `No review counts yet, since the text was real. Push a commit that removes it, and read that commit. If the text is gone at this one, say so with this command, by which you vouch for this commit:\n  ${removed(open)}\n`;
		return [
			...(closed.length === 0 ? [] : [shut]),
			...(open.length === 0 ? [] : [`Not closed: ${open.join(", ")}. ${waits}`]),
		];
	}
}
