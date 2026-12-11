import {
	type Changeset,
	canonicalJson,
	type Finding,
	injectionAttemptRuleId,
	type ScrutinyLevel,
	scrutinyLevels,
	TreeEntries,
	type TreeEntry,
} from "@melian-agent/core";
import {
	type Context,
	type ConversationId,
	defineDoc,
	ROOT_CONVERSATION_ID,
	type Storage,
	type Tx,
} from "./harness.ts";
import type { FilePolicies } from "./policy-digest.ts";
import { RoundsDocument } from "./rounds.ts";

/**
 * The version of what a coverage record means: the rename settings of core's `diffFlags` and the rule for what a lens
 * read. A record of another version never covers, so a change to either moves this constant.
 */
export const coverageVersion = 1;

/** A changed file's tree entry at the merge base and at the head; `null` on a side that holds no such path. */
export type Pair = { base: TreeEntry | null; head: TreeEntry | null };
type Staged = { level: ScrutinyLevel; digest: string; model: string };
type StoredRecord = Staged & { pair: Pair; coverageVersion: number; round: string; seq: number };
type Pending = {
	changeset: string;
	mergeBases: string[];
	pairs: Record<string, Pair>;
	lenses: Record<string, Record<string, Staged>>;
};
type CoverageState = {
	// The changeset whose rounds wrote the records; a promotion for another starts the document over.
	changeset: string | null;
	// Counts promotions, so an epoch and a record compare by order whatever their rounds' keys look like.
	sequence: number;
	pending: Record<string, Pending>;
	epochs: Record<string, { pair: Pair; since: number; round: string }>;
	records: Record<string, Record<string, StoredRecord>>;
	findings: Record<string, { round: string; cites: Record<string, Pair> }>;
};

/**
 * What each lens has read of each changed file, by its tree entries, kept in a changeset's root conversation. A round
 * writes its files' pairs when it is minted, lenses stage what they read, and the commit that records the round's
 * verdict promotes them. Nothing else reads `pending`, so a round that dies before its verdict changes no coverage.
 */
export const CoverageDocument = defineDoc<CoverageState>({
	kind: "melian.coverage",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "current",
	initial: () => ({ changeset: null, sequence: 0, pending: {}, epochs: {}, records: {}, findings: {} }),
});

// A changed file's path is the head's to choose, so a lookup by one never reads what `Object.prototype` holds.
const own = <T>(record: Record<string, T> | undefined, key: string): T | undefined =>
	record !== undefined && Object.hasOwn(record, key) ? record[key] : undefined;

const samePair = (left: Pair | undefined, right: Pair | undefined) =>
	left !== undefined && right !== undefined && canonicalJson(left) === canonicalJson(right);

/** The tree entries of some paths at a merge base and a head, keyed by the path a reader names each pair by. */
export class TreePairs {
	readonly #pairs: ReadonlyMap<string, Pair>;

	private constructor(pairs: ReadonlyMap<string, Pair>) {
		this.#pairs = pairs;
	}

	/**
	 * Each changed file's pair, keyed by its head path, or its base path when it was deleted, from the old path at the
	 * merge base and the path at the head. A file whose path is not UTF-8 has no pair, since git names it by bytes.
	 */
	static async ofChange(changeset: Changeset): Promise<TreePairs> {
		const files = changeset.revision.files.filter((file) => file.percentEncoded !== true);
		const { repoRoot, revision } = changeset;
		const [base, head] = await Promise.all([
			TreeEntries.at(
				repoRoot,
				revision.base,
				files.map((file) => file.oldPath ?? file.path),
			),
			TreeEntries.at(
				repoRoot,
				revision.head,
				files.map((file) => file.path),
			),
		]);
		return new TreePairs(
			new Map(
				files.map((file) => [file.path, { base: base.get(file.oldPath ?? file.path), head: head.get(file.path) }]),
			),
		);
	}

	/** Each of `paths`, at `base` and at `head`, keyed by the path. */
	static async ofPaths(repoRoot: string, base: string, head: string, paths: readonly string[]): Promise<TreePairs> {
		const [atBase, atHead] = await Promise.all([
			TreeEntries.at(repoRoot, base, paths),
			TreeEntries.at(repoRoot, head, paths),
		]);
		return new TreePairs(new Map(paths.map((path) => [path, { base: atBase.get(path), head: atHead.get(path) }])));
	}

	get(key: string): Pair | undefined {
		return this.#pairs.get(key);
	}

	toJSON(): Record<string, Pair> {
		return Object.fromEntries(this.#pairs);
	}
}

/** What coverage reads of a finding: its file, the files it cites, the lenses that reported it, and whether it is an injection attempt. */
export class FindingCitation {
	readonly id: string;
	readonly path: string;
	readonly cited: readonly string[];
	readonly lenses: readonly string[];
	readonly injection: boolean;

	private constructor(fields: Omit<FindingCitation, never>) {
		this.id = fields.id;
		this.path = fields.path;
		this.cited = fields.cited;
		this.lenses = fields.lenses;
		this.injection = fields.injection;
	}

	static from(finding: Finding): FindingCitation {
		const { properties } = finding;
		const others = properties.otherClaims ?? [];
		const evidence = [properties.evidence ?? [], ...others.map((claim) => claim.evidence ?? [])].flat();
		const checks = [properties.source, ...(properties.reportedBy ?? []), ...others.map((claim) => claim.source)].map(
			(source) => source.check,
		);
		return new FindingCitation({
			id: finding.id,
			path: properties.path,
			cited: [...new Set([properties.path, ...evidence.map((location) => location.file)])].sort(),
			lenses: [
				...new Set(checks.filter((check) => check.startsWith("lens.")).map((check) => check.slice(5))),
			].sort(),
			injection: [finding.ruleId, ...others.map((claim) => claim.ruleId)].includes(injectionAttemptRuleId),
		});
	}
}

/** Writes {@link CoverageDocument} inside a commit of the changeset's root conversation. */
export class CoverageWriter {
	readonly tx: Tx;
	readonly root: ConversationId;

	constructor(tx: Tx, root: ConversationId) {
		this.tx = tx;
		this.root = root;
	}

	/** Records the pairs of the files `round` reviews, and every merge base its range had, before any lens stages. */
	async begin(
		round: string,
		pending: { changeset: string; mergeBases: readonly string[]; pairs: TreePairs },
	): Promise<void> {
		const state = await this.#prune();
		state.pending[round] = {
			changeset: pending.changeset,
			mergeBases: [...pending.mergeBases],
			pairs: structuredClone(pending.pairs.toJSON()),
			lenses: {},
		};
	}

	/**
	 * Stages that `lens` read the file keyed `key` in `round`, at `level` under `digest`, on `model`. Nothing is staged
	 * for a round that was never begun or a file it does not review.
	 */
	async stage(round: string, lens: string, key: string, staged: Staged): Promise<void> {
		const pending = (await this.tx.doc(CoverageDocument, this.root)).pending[round];
		if (pending === undefined || !Object.hasOwn(pending.pairs, key)) return;
		pending.lenses[lens] = { ...pending.lenses[lens], [key]: { ...staged } };
	}

	/**
	 * Promotes what `round` staged, in the commit that records its verdict: moves each changed file's epoch, drops the
	 * epoch and records of every file the round's diff no longer holds, spends every file a `melian/injection-attempt`
	 * finding names, by its path or, for a renamed file, its old one, keeps the staged records of the rest, writes the pairs each
	 * finding cites from `cited` in place of every earlier round's, and drops the round's pending entry. A round with
	 * several merge bases moves epochs and drops files alike but keeps no record; it and a round with no pending entry
	 * delete the records of every file an injection attempt names. Without `cited` no finding keeps its cited pairs, so
	 * each reads as changed, and a round with no pending entry keeps only those its own earlier promotion wrote. A round
	 * that is not the changeset's latest minted one promotes nothing.
	 */
	async promote(
		round: string | undefined,
		findings: readonly FindingCitation[],
		cited: TreePairs | undefined,
	): Promise<void> {
		const state = await this.#prune(round);
		// Only the latest record covers: an older round's adjudication that finishes late would overwrite a newer head's.
		if (round !== `r${(await this.tx.doc(RoundsDocument, this.root)).sequence}`) {
			if (round !== undefined) delete state.pending[round];
			return;
		}
		const pending = state.pending[round];
		if (pending !== undefined && state.changeset !== pending.changeset) {
			Object.assign(state, {
				...CoverageDocument.definition.initial(),
				pending: state.pending,
				changeset: pending.changeset,
			});
		}
		const covering = pending !== undefined && pending.mergeBases.length === 1;
		const named = new Set(findings.filter(({ injection }) => injection).flatMap(({ cited }) => cited));
		// A renamed file is keyed by its head path, and a finding may cite it by its old path at the base.
		const pairs = [
			...Object.entries(state.epochs).map(([key, { pair }]) => [key, pair] as const),
			...Object.entries(pending?.pairs ?? {}),
		];
		const injected = new Set([
			...named,
			...pairs.filter(([, pair]) => pair.base !== null && named.has(pair.base.path)).map(([key]) => key),
		]);
		if (pending !== undefined) {
			const seq = ++state.sequence;
			// A file the diff no longer holds went back to its base, so its records never cover a later return of the change.
			for (const key of Object.keys(state.epochs)) {
				if (Object.hasOwn(pending.pairs, key)) continue;
				delete state.epochs[key];
				for (const records of Object.values(state.records)) delete records[key];
			}
			for (const [key, pair] of Object.entries(pending.pairs)) {
				if (!samePair(own(state.epochs, key)?.pair, pair)) state.epochs[key] = { pair, since: seq, round };
			}
			for (const key of injected) {
				if (Object.hasOwn(pending.pairs, key)) state.epochs[key] = { pair: pending.pairs[key]!, since: seq, round };
			}
			for (const [lens, staged] of covering ? Object.entries(pending.lenses) : []) {
				for (const [key, record] of Object.entries(staged)) {
					if (injected.has(key)) continue;
					state.records[lens] = {
						...state.records[lens],
						[key]: { ...record, pair: pending.pairs[key]!, coverageVersion, round, seq },
					};
				}
			}
		}
		// A round that records no record spends an injection attempt's files outright.
		if (!covering)
			for (const records of Object.values(state.records)) for (const key of injected) delete records[key];
		state.findings =
			covering && cited !== undefined
				? Object.fromEntries(
						findings.map((finding) => [
							finding.id,
							{
								round,
								cites: Object.fromEntries(finding.cited.map((path) => [path, cited.get(path)!])),
							},
						]),
					)
				: pending === undefined
					? // A round adjudicated again, as after a dismissal, was promoted already and keeps what it cited then.
						Object.fromEntries(Object.entries(state.findings).filter(([, entry]) => entry.round === round))
					: {};
		delete state.pending[round];
	}

	// A round that is no longer its revision's current one will never be promoted: a later review of the revision minted
	// another. Its pending entry goes, so a round that ends without a verdict leaves at most one per revision.
	async #prune(promoting?: string): Promise<CoverageState> {
		const state = await this.tx.doc(CoverageDocument, this.root);
		const current = new Set(Object.values((await this.tx.doc(RoundsDocument, this.root)).current));
		for (const round of Object.keys(state.pending)) {
			if (round !== promoting && !current.has(round)) delete state.pending[round];
		}
		return state;
	}
}

/** Why a lens still owes a changed file a read. */
export type OwedReason =
	| "noRecord"
	| "pairChanged"
	| "spent"
	| "level"
	| "digest"
	| "version"
	| "model"
	| "changedFinding"
	| "mergeBases"
	| "unreadablePath";

/** One changed file and one lens that applies to it: covered, or owed and why. */
export interface CoverageRow {
	readonly key: string;
	readonly lens: string;
	readonly owed: boolean;
	readonly reasons: readonly OwedReason[];
}

const rank = (level: ScrutinyLevel) => scrutinyLevels.indexOf(level);

/** Which lenses owe which changed files of a changeset a read, by its stored coverage and its committed policy. */
export class Coverage {
	readonly rows: readonly CoverageRow[];

	private constructor(rows: readonly CoverageRow[]) {
		this.rows = rows;
	}

	/**
	 * Every changed file of `changeset` and every lens `policies` applies to it, owed unless a record covers it. A record
	 * covers when its pair is the file's pair now and its epoch's, no round with a verdict spent it since, its level is at
	 * least the band's floor, its digest and coverage version are this build's, and the committed route at its level
	 * accepts its model. A file is owed to the lens that reported a finding on it whose cited pairs changed. With other
	 * than one merge base, or one that is not the changeset's, every file is owed.
	 */
	static async owed(options: {
		/**
		 * The changeset's store, read detached, as no harness is opened on it; `undefined` where nothing was stored, so no
		 * record covers.
		 */
		readonly store: Storage | undefined;
		readonly context: Context;
		readonly changeset: Changeset;
		readonly policies: FilePolicies;
		readonly findings: readonly Finding[];
	}): Promise<Coverage> {
		const { changeset, policies } = options;
		const { store, context } = options;
		const scope = { kind: "conversation", conversationId: ROOT_CONVERSATION_ID } as const;
		const found = await store?.findDocument({ kind: CoverageDocument.definition.kind, scope }, "current", context);
		const document = found === undefined ? undefined : await store!.document(found.id, "current", context);
		// A document of another version is not this build's to read, so it covers nothing.
		const stored =
			document?.version === CoverageDocument.definition.version ? (document.value as CoverageState) : undefined;
		const state = stored?.changeset === changeset.id ? stored : CoverageDocument.definition.initial();
		const { repoRoot, revision } = changeset;
		const bases = await changeset.mergeBases();
		const oneBase = bases.length === 1 && bases[0] === revision.base;
		const pairs = await TreePairs.ofChange(changeset);
		const citations = options.findings.map((finding) => FindingCitation.from(finding));
		const citedPaths = [
			...new Set(citations.flatMap(({ id }) => Object.keys(state.findings[id]?.cites ?? {}))),
		].sort();
		const cited = await TreePairs.ofPaths(repoRoot, revision.base, revision.head, citedPaths);
		const changedFinding = (key: string, lens: string) =>
			citations.some(({ id, path, lenses }) => {
				if (path !== key || !lenses.includes(lens)) return false;
				const entry = state.findings[id];
				return (
					entry === undefined ||
					Object.entries(entry.cites).some(([citedPath, pair]) => !samePair(cited.get(citedPath), pair))
				);
			});
		const rows: CoverageRow[] = [];
		for (const file of revision.files) {
			const key = file.path;
			// Git named this path in bytes that are not UTF-8, and its percent-encoding can spell another file's name, so it
			// takes no pair or record by that name.
			const readable = file.percentEncoded !== true;
			const pair = readable ? pairs.get(key) : undefined;
			for (const lens of policies.lenses(key)) {
				const reasons: OwedReason[] = [];
				if (!oneBase) reasons.push("mergeBases");
				if (pair === undefined) reasons.push("unreadablePath");
				const record = readable ? own(own(state.records, lens.name), key) : undefined;
				const digest = policies.digest(key, lens.name)!;
				if (record === undefined) reasons.push("noRecord");
				else {
					const epoch = own(state.epochs, key);
					if (!samePair(record.pair, pair)) reasons.push("pairChanged");
					else if (!samePair(epoch?.pair, pair) || record.seq < epoch!.since) reasons.push("spent");
					if (rank(record.level) < rank(digest.required)) reasons.push("level");
					if (record.digest !== digest.value) reasons.push("digest");
					if (record.coverageVersion !== coverageVersion) reasons.push("version");
					if (!digest.accepts(record.level, record.model)) reasons.push("model");
				}
				if (changedFinding(key, lens.name)) reasons.push("changedFinding");
				rows.push({ key, lens: lens.name, owed: reasons.length > 0, reasons });
			}
		}
		return new Coverage(rows);
	}
}
