import {
	Comparison,
	ComparisonError,
	canonicalJson,
	ExternalFinding,
	type ExternalReviewer,
	Revision,
	type StoredComparisonAdjudication,
	type StoredExternalFinding,
	type Verdict,
} from "@melian-agent/core";
import { type CompareHarness, ComparisonDocument } from "./compare.ts";
import { backgroundContext, type Context, defineDoc, ROOT_CONVERSATION_ID, type Storage } from "./harness.ts";

/**
 * One act a person took on the comparison of a round read from shared records: what an importer read, or a judgement.
 * It is written once and never changed; a later act of the same kind replaces it when the comparison is folded.
 */
export type RecordComparisonAct =
	| {
			kind: "import";
			at: string;
			source: string;
			findings: StoredExternalFinding[];
			skippedBodies: number;
			reviewers?: ExternalReviewer[];
			/** The head the source reported, such as a pull request's, where it reports one. */
			head?: string;
			target?: string;
	  }
	| { kind: "adjudicate"; at: string; finding: string; judgement: StoredComparisonAdjudication; target?: string };

/** The round a comparison read from records compares against: its record's ID and the revision it reviewed. */
export type RecordedRoundSides = { id: string; base: string; head: string };

type RecordComparisonState = { rounds: Record<string, { base: string; head: string; acts: RecordComparisonAct[] }> };

// Records, local to the clone: every act is appended once and never edited or removed, and the comparison is folded
// from the acts and the round's verdict each time it is read, so nothing derived is stored. It sits beside
// `melian.comparisons` and never in it, since every reader of that document takes each of its keys for a local round.
/** Why a comparison against a round read from shared records could not be read or recorded. */
export type RecordComparisonErrorCode = "otherComparison" | "unreadable";

/**
 * A comparison against a round read from shared records could not be recorded, since the storage already compares its
 * revision against another round, or read, since a newer Melian wrote it.
 */
export class RecordComparisonError extends Error {
	readonly code: RecordComparisonErrorCode;

	constructor(code: RecordComparisonErrorCode, message: string) {
		super(message);
		this.name = "RecordComparisonError";
		this.code = code;
	}
}

export const RecordComparisonsDocument = defineDoc<RecordComparisonState>({
	kind: "melian.record-comparisons",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "current",
	initial: () => ({ rounds: {} }),
});

/** The comparison of a round read from shared records, folded from a person's acts and the verdict the records decide. */
export class RecordedComparison {
	readonly comparison: Comparison;
	readonly #verdict: Verdict;
	readonly #setAside: RecordComparisonAct[] = [];
	readonly #heads: string[] = [];

	private constructor(comparison: Comparison, verdict: Verdict) {
		this.comparison = comparison;
		this.#verdict = verdict;
	}

	/**
	 * Folds `acts` in the order they say, by time and then by their canonical bytes, never by where they sit, so the same
	 * acts in any arrival order give one comparison. An act the comparison refuses is set aside.
	 */
	static fold(round: RecordedRoundSides, acts: readonly RecordComparisonAct[], verdict: Verdict): RecordedComparison {
		const comparison = Comparison.of(round);
		comparison.compare(verdict);
		const folded = new RecordedComparison(comparison, verdict);
		const ordered = acts
			.map((act) => ({ act, bytes: canonicalJson(act) }))
			.sort(
				(left, right) =>
					Date.parse(left.act.at) - Date.parse(right.act.at) ||
					(left.bytes < right.bytes ? -1 : left.bytes > right.bytes ? 1 : 0),
			);
		for (const { act } of ordered) {
			try {
				folded.take(act);
			} catch (error) {
				if (!(error instanceof ComparisonError)) throw error;
				folded.#setAside.push(act);
			}
		}
		return folded;
	}

	/** The acts that name a finding, or make a judgement, the comparison cannot take under this verdict, in fold order. */
	setAside(): readonly RecordComparisonAct[] {
		return [...this.#setAside];
	}

	/** The heads the imports reported, each once, in fold order. */
	reportedHeads(): readonly string[] {
		return [...new Set(this.#heads)];
	}

	/**
	 * Applies one more act, as the comparison's own methods do for a local round, matching again after it. Throws core's
	 * `ComparisonError` for an act the comparison cannot take, which a writer refuses before it appends.
	 */
	take(act: RecordComparisonAct): void {
		const { comparison } = this;
		if (act.kind === "import") {
			comparison.record(act.at, act.target);
			comparison.import(
				act.source,
				{
					findings: act.findings.map((each) => ExternalFinding.from(each)),
					skippedBodies: act.skippedBodies,
					...(act.reviewers === undefined ? {} : { reviewers: act.reviewers }),
				},
				act.at,
			);
			if (act.head !== undefined) this.#heads.push(act.head);
		} else {
			comparison.adjudicate(act.finding, act.judgement);
			comparison.record(act.at, act.target);
		}
		comparison.compare(this.#verdict);
	}
}

/** The acts a changeset's storage holds for rounds read from shared records, by round record ID. */
export type RecordedRounds = Readonly<Record<string, RecordedRoundSides & { acts: RecordComparisonAct[] }>>;

/** Appends and reads the acts of comparisons against rounds read from shared records, in one changeset's storage. */
export class RecordComparisons {
	private readonly compare: CompareHarness;

	private constructor(compare: CompareHarness) {
		this.compare = compare;
	}

	/** Writes through `compare`'s harness, which the caller keeps and closes. */
	static of(compare: CompareHarness): RecordComparisons {
		return new RecordComparisons(compare);
	}

	/**
	 * Reads every round's acts through storage's detached read API, without opening a harness or committing. The caller
	 * owns `storage`.
	 */
	static async read(storage: Storage, context: Context = backgroundContext): Promise<RecordedRounds> {
		const scope = { kind: "conversation", conversationId: ROOT_CONVERSATION_ID } as const;
		const found = await storage.findDocument(
			{ kind: RecordComparisonsDocument.definition.kind, scope },
			"current",
			context,
		);
		const stored = found === undefined ? undefined : await storage.document(found.id, "current", context);
		if (stored === undefined) return {};
		if (stored.version > RecordComparisonsDocument.definition.version)
			throw new RecordComparisonError(
				"unreadable",
				`record comparison document has newer version ${stored.version}`,
			);
		const { rounds } = stored.value as RecordComparisonState;
		return Object.fromEntries(Object.entries(rounds).map(([id, each]) => [id, { id, ...each }]));
	}

	/** The acts appended to the comparison of round `id`, in the order they were appended. */
	async acts(id: string, context: Context = backgroundContext): Promise<RecordComparisonAct[]> {
		const { harness } = this.compare;
		const state = await harness.snapshot(RecordComparisonsDocument, (await harness.root(context)).id, context);
		return JSON.parse(JSON.stringify(state?.rounds[id]?.acts ?? [])) as RecordComparisonAct[];
	}

	/** The round whose comparison this storage holds at `revision`, a `<base>..<head>` key, or undefined for none. */
	async holds(revision: string, context: Context = backgroundContext): Promise<string | undefined> {
		const { harness } = this.compare;
		const state = await harness.snapshot(RecordComparisonsDocument, (await harness.root(context)).id, context);
		return Object.entries(state?.rounds ?? {}).find(([, each]) => Revision.key(each) === revision)?.[0];
	}

	/**
	 * Appends `acts` to the comparison of `round`, whose records decide `verdict`, in one commit, and returns the
	 * comparison they fold to. Throws core's `ComparisonError` for an act the comparison cannot take, and
	 * {@link RecordComparisonError} `otherComparison` when this storage already compares the round's revision against another
	 * round, local or read from records, so one round never weighs twice.
	 */
	async append(
		round: RecordedRoundSides,
		acts: readonly RecordComparisonAct[],
		verdict: Verdict,
		context: Context = backgroundContext,
	): Promise<RecordedComparison> {
		const { harness } = this.compare;
		const root = await harness.root(context);
		return root.commit(async (tx) => {
			const revision = Revision.key(round);
			const local = await tx.doc(ComparisonDocument, root.id);
			if (
				Object.hasOwn(local.unattributed, revision) ||
				Object.values(local.comparisons).some((each) => Revision.key(each) === revision)
			)
				throw new RecordComparisonError(
					"otherComparison",
					`this clone already compares revision ${revision} against a round it reviewed itself; adjudicate there with melian compare --round`,
				);
			const document = await tx.doc(RecordComparisonsDocument, root.id);
			// Pi's commit view cannot be structured-cloned or retained after the commit settles.
			const rounds = JSON.parse(JSON.stringify(document.rounds)) as RecordComparisonState["rounds"];
			const other = Object.entries(rounds).find(([id, each]) => id !== round.id && Revision.key(each) === revision);
			if (other !== undefined)
				throw new RecordComparisonError(
					"otherComparison",
					`this clone already compares revision ${revision} against round ${other[0]}; name that round with --round`,
				);
			const held = rounds[round.id]?.acts ?? [];
			const folded = RecordedComparison.fold(round, held, verdict);
			for (const act of acts) folded.take(act);
			document.rounds = { ...rounds, [round.id]: { base: round.base, head: round.head, acts: [...held, ...acts] } };
			return folded;
		}, context);
	}
}
