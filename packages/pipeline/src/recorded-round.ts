import {
	type AccountPayloadV4,
	type AccountPayloadV5,
	Adjudication,
	type CheckPayload,
	type CheckRecord,
	ConfigError,
	type ConfigFor,
	type Finding,
	type FindingSource,
	Lens,
	LensError,
	type LensPayload,
	type LensPayloadV3,
	lensFindings,
	loadConfig,
	type MelianConfig,
	type RecordEnvelope,
	RecordError,
	RecordSet,
	type RepositorySource,
	Revision,
	type RoundFacts,
	reviewPayloads,
	SharedRecord,
	StandardsError,
	type StoredFinding,
	scrutinyLevels,
	type TierAccount,
	trustFloorProtects,
	type Verdict,
	type VerificationPayload,
	type VerificationPayloadV4,
} from "@melian-agent/core";
import { AnsweredReports, names, type UnansweredDismissal } from "./answered-reports.ts";
import { configsFor } from "./configurations.ts";
import type { CoverageAnswer, ReadRow } from "./coverage-reader.ts";
import type { SharedDismissalRecord } from "./dismissed-code.ts";
import { mergeSightings, selected, type VerificationClaim } from "./findings.ts";
import { lensSources } from "./lens-tools.ts";
import { roundFacts } from "./record-relay.ts";
import { inManifestOrder } from "./review-records.ts";
import { countedBy, ownAccount, producersOf, type RoundAccount } from "./round-account.ts";
import {
	asNew,
	type CountedSighting,
	countedSightings,
	dismissedAs,
	fingerprinted,
	judged,
	latest,
	owing,
	settle,
	unsettledBy,
} from "./settled-round.ts";

/** What a recorded round's verdict is decided under, which its records do not hold. */
export type RecordedRoundContext = {
	/** The revision the round reviewed, whose hunks let lens reports that one hunk caused merge. */
	readonly revision: Revision;
	/** The configuration a refusal is decided under. A round is decided only under the policy source its account names. */
	readonly config: Pick<MelianConfig, "resolution" | "ruleAliases">;
	/**
	 * The checkout and the source per-path configuration is read from, as the review that wrote the round read it.
	 * Without both, the round reads as not reviewed.
	 */
	readonly repoRoot?: string;
	readonly policy?: RepositorySource;
	/**
	 * The account of the tier the policy source names, which decides the skips a round may allow. A round whose account
	 * differs from it, or from its own records, reads as not reviewed.
	 */
	readonly tier: TierAccount;
	/** The IDs of findings an earlier revision sighted. Without them every finding reads as new. */
	readonly seenBefore?: readonly string[];
	/**
	 * The `melian/state` the round's records were read from. Without it a round whose account names a basis reads as not
	 * reviewed, since only that branch's history holds what the basis names.
	 */
	readonly state?: StoredState;
	/**
	 * Decide the round on every record its changeset holds at the tip, whichever round wrote it, so a finding, a judgement
	 * or a read of any other round counts as its own would. It needs `state`. Without it a round is decided on its own
	 * records and those at its basis.
	 */
	readonly pooled?: boolean;
	/**
	 * The dismissals in `store`, every record read, that close a report made at `revision` by naming one like it, as the
	 * coverage reader decides it. Without it no such dismissal closes a report of a round whose account names no basis.
	 */
	naming?(store: readonly RecordEnvelope[]): Promise<Closing>;
};

/** The dismissals that close a report made at the present revision. */
export type Closing = (report: Finding) => readonly SharedDismissalRecord[];

/** The `melian/state` a reader read a round's changeset from: the commit it read at, and what it reads at a basis. */
export interface StoredState {
	/** The `melian/state` commit the round's records, and the dismissals of its changeset, were read at. */
	readonly tip: string;
	/** The base a basis's policy commit must have been: a pull request's base branch tip, or a range's base. */
	readonly base: string;
	/**
	 * Whether `commit` is `base` or a commit its branch itself was once at, never one a merge brought in; `false` for a
	 * commit the checkout cannot place.
	 */
	onBase(commit: string): Promise<boolean>;
	/** The changeset's records at `commit`, or `undefined` when `commit` is not the tip or an ancestor of it. */
	at(commit: string): Promise<readonly RecordEnvelope[] | undefined>;
	/** The tier account a round must account for under the policy at commit `policy`. */
	tier(policy: string): Promise<TierAccount>;
	/**
	 * The coverage answer `records` give under the policy at commit `policy`. A dismissal among them names reports that
	 * `store`, every record read at the tip, may alone hold.
	 */
	answer(
		policy: string,
		records: readonly RecordEnvelope[],
		store: readonly RecordEnvelope[],
	): Promise<CoverageAnswer>;
}

/**
 * A round's verdict as a reader decided it, with what it read beyond the round's own records: the `melian/state`
 * commit, the round's basis, and the dismissal records the verdict applied. It is derived, and never stored.
 */
export type RecordedRead = {
	readonly verdict: Verdict;
	/** The `melian/state` commit the records were read at; `null` for a store with no history. */
	readonly at: string | null;
	/** The `melian/state` commit the round's account names as its basis; `null` for a round that names none. */
	readonly basis: string | null;
	/** The IDs of the dismissal records whose dismissal a finding of the verdict carries, in ID order. */
	readonly dismissals: readonly string[];
	/** The dismissals of the changeset that name the reports they answer, and none that was found, in record ID order. */
	readonly unanswered: readonly UnansweredDismissal[];
	/** How many dismissal records of the changeset an earlier Melian wrote, which copied their finding and close nothing. */
	readonly legacyDismissals: number;
	/**
	 * The files a lens still owes a read where that alone keeps a review from counting, in the answer's order; none for
	 * another cause, nor for a file that only an answer in `waits` settles.
	 */
	readonly owed: readonly string[];
	/** The open findings that keep a file owed whatever is read, until a person answers each or its code changes. */
	readonly waits?: readonly string[] | undefined;
	/** What keeps every review of the changeset from counting, a further one included. */
	readonly impasse?: "lostRecord" | "mergeBases" | undefined;
};

/** What a round's records hold, for a caller that decides each sighting itself. */
export type RecordedRoundContents = {
	/** The revision the round reviewed, as its round record names it. */
	readonly revision: string;
	/** Every sighting the round's records hold, as each producer stored it. */
	readonly sightings: readonly StoredFinding[];
};

// The decided pieces a round's records hold, or why they cannot stand for the round.
type Pieces =
	| {
			readonly revision: string | undefined;
			readonly account: RoundAccount;
			readonly facts: RoundFacts;
			readonly checks: CheckRecord[];
			readonly sightings: StoredFinding[];
			readonly claims: VerificationClaim[];
			// The report IDs the round sent its verifier, or, from a version 4 record, each candidate's speaker alone.
			readonly asked: ReadonlySet<string>;
			// The round itself when its account names a basis.
			readonly basis: BasisRound | undefined;
			readonly store: readonly RecordEnvelope[];
			// The records the round names.
			readonly named: readonly RecordEnvelope[];
	  }
	// `lost` where a record it names is not there.
	| { readonly refused: string; readonly lost?: true };

type Decided = Exclude<Pieces, { readonly refused: string }>;

// A round that names a basis: its own account, `undefined` when it names no account of its own, and the round record
// with every record it names, as the store held them.
type BasisRound = {
	readonly id: string;
	readonly account: AccountPayloadV5 | AccountPayloadV4 | undefined;
	readonly named: readonly RecordEnvelope[];
	// Whether the round's account counts a sighting.
	readonly counts: (sighting: StoredFinding) => boolean;
	// Every record of the changeset the set holds.
	readonly store: readonly RecordEnvelope[];
};

// What a round reads at its basis, or why it cannot be read there.
type BasisRead =
	| { readonly refused: string }
	| {
			readonly tier: TierAccount;
			readonly policy: Extract<RepositorySource, { readonly kind: "revision" }>;
			readonly covered: readonly string[];
			readonly counted: readonly CountedSighting[];
			// The findings it counted when it ran, before any record made since.
			readonly decidedOn: readonly Finding[];
			// The merge base or file its answer still owes, `undefined` when it owes none.
			readonly owing: string | undefined;
			readonly owed: readonly string[];
			readonly waits?: RecordedRead["waits"];
			readonly impasse?: RecordedRead["impasse"];
	  };

/**
 * One round of a changeset as its shared records hold it, read without the store of the review that wrote them. Its
 * verdict is decided from the records the round names by ID and nothing else, so it never passes a round the review
 * that wrote it would not. A round whose records are missing, refused, or do not account for every check reads as
 * not reviewed. A finding reads as dismissed when a dismissal of the changeset names a report like each one the round
 * counts, by the coverage reader's rule, and as new otherwise. A finding the host holds dismissed by inheritance from
 * another finding's dismissal reads as new here, so it blocks where the host's verdict would not.
 */
export class RecordedRound {
	readonly id: string;
	readonly #pieces: Pieces;
	readonly #unapplied: Pick<RecordedRead, "legacyDismissals" | "unanswered">;

	private constructor(
		id: string,
		pieces: Pieces,
		unapplied: Pick<RecordedRead, "legacyDismissals" | "unanswered"> = { legacyDismissals: 0, unanswered: [] },
	) {
		this.id = id;
		this.#pieces = pieces;
		this.#unapplied = unapplied;
	}

	/**
	 * The round `id` among `records`, each checked by its kind's payload check. `counts` says whose records count, as
	 * `RecordSet.of` requires. A set that fails its checks reads as not reviewed rather than throwing.
	 */
	static of(records: Iterable<RecordEnvelope>, id: string, counts: (record: SharedRecord) => boolean): RecordedRound {
		let set: RecordSet;
		try {
			set = RecordSet.of(records, { counts, payloads: reviewPayloads });
		} catch (error) {
			if (!(error instanceof RecordError)) throw error;
			return new RecordedRound(id, { refused: `its records fail their checks: ${error.message}` });
		}
		const changeset = set.records().find((record) => record.id === id)?.changeset;
		const legacyDismissals = set
			.records()
			.filter((record) => record.changeset === changeset && record.kind === "dismissal" && !names(record)).length;
		const { unanswered } = AnsweredReports.of(set, changeset ?? "");
		return new RecordedRound(id, piecesOf(set, id), { legacyDismissals, unanswered });
	}

	/** Why the records cannot stand for the round, or `undefined` when they can. */
	refusal(): string | undefined {
		return "refused" in this.#pieces ? this.#pieces.refused : undefined;
	}

	/**
	 * What the round's records hold at `revision`, or why they cannot stand for the round there: a round is read only at
	 * the revision it reviewed.
	 */
	contents(revision: Revision): RecordedRoundContents | { readonly refused: string } {
		const pieces = this.#pieces;
		if ("refused" in pieces) return pieces;
		const asked = Revision.key(revision);
		if (asked !== pieces.revision) return { refused: `reviewed ${pieces.revision}, not ${asked}` };
		return { revision: asked, sightings: pieces.sightings };
	}

	/** The verdict the round's records decide under `context`, as the review's adjudication would decide it. */
	async verdict(context: RecordedRoundContext): Promise<Verdict> {
		return (await this.read(context)).verdict;
	}

	/**
	 * The verdict the round's records decide under `context`, with what the reader read beyond them. A round whose account
	 * names a basis is read at it, under the policy it names, by the owed-only round decision: its coverage and the
	 * findings that stand there come from the changeset's records at the basis plus the round's own, and its dismissals
	 * from the records `context.state` was read at.
	 */
	async read(context: RecordedRoundContext): Promise<RecordedRead> {
		const at = context.state?.tip ?? null;
		const contents = this.contents(context.revision);
		const refuse = (reason: string, basis: string | null): RecordedRead => ({
			verdict: notReviewed(this.id, reason, context),
			at,
			basis,
			dismissals: [],
			owed: [],
			impasse: "refused" in this.#pieces && this.#pieces.lost ? "lostRecord" : undefined,
			...this.#unapplied,
		});
		if ("refused" in contents) return refuse(contents.refused, null);
		// `contents` refuses whatever the pieces refuse.
		const pieces = this.#pieces as Decided;
		const { basis } = pieces;
		const named = basis?.account?.basis?.store;
		const commit = named !== undefined && "git" in named ? named.git : null;
		if (basis !== undefined) {
			// A status follows the policy of the branch the change merges into as it is now, and one round its basis's own.
			const now = context.policy?.kind === "revision" ? context.policy.commit : undefined;
			if (context.pooled === true && now === undefined)
				return refuse("is read with no committed policy to pool its records under", commit);
			const read = await readAtBasis(basis, context.state, context.pooled === true ? now : undefined);
			if ("refused" in read) return refuse(read.refused, commit);
			try {
				return await this.#atBasis(pieces, read, context, commit!);
			} catch (error) {
				// Deciding a round loads more of its basis's policy than reading its coverage does: the melian.yaml nearest
				// each finding.
				const reason = unloadable(read.policy.commit, error);
				if (reason === undefined) throw error;
				return refuse(reason, commit);
			}
		}
		const counts = selected(producersOf(pieces.account));
		const reports = contents.sightings.filter((sighting) => counts(producerOf(sighting.properties.source), sighting));
		const merged = mergeSightings(reports, pieces.claims, producersOf(pieces.account));
		const closing = await context.naming?.(pieces.store);
		const byName: SharedDismissalRecord[] = [];
		const findings = merged.map((finding) => {
			const by = closing && closedByName(finding.id, reports, pieces.claims, closing);
			if (by === undefined) return finding;
			byName.push(by);
			return dismissedAs(by, finding);
		});
		const { repoRoot, policy } = context;
		if (context.pooled === true) {
			if (context.state === undefined || policy?.kind !== "revision")
				return refuse("is read with no store's history and committed policy to pool its records under", null);
			const read = await readPooled(pieces, context.state, policy, context.tier, findings);
			return this.#atBasis(pieces, read, context, null);
		}
		const verifies = repoRoot === undefined || policy === undefined ? undefined : await verifyingAt(repoRoot, policy);
		const verdict = await this.#decide(pieces, findings, context, {
			covered: [],
			// A finding the host asked its verifier about owes a judgement whatever its level, and the round is not reviewed
			// without one. Any other report is capped at advisory only when its lens ran only at levels that do not verify,
			// so a live finding the host's dismissal kept from the verifier blocks here as it would on the host.
			verificationRan: (_, defect) => defect.reportIds().some((id) => pieces.asked.has(id)),
			unverifiedLevel: (report, defect) =>
				verifies !== undefined &&
				!defect.reportIds().some((id) => pieces.asked.has(id)) &&
				unverifiedAt(verifies, report),
		});
		return {
			verdict,
			at,
			basis: null,
			dismissals: byName.map(({ record }) => record).sort(),
			owed: [],
			...this.#unapplied,
		};
	}

	// The verdict of a round that names a basis: the coverage reader's answer over the records there, the round's own and
	// the dismissals the tip holds, under the policy the basis names.
	async #atBasis(
		pieces: Decided,
		{
			tier,
			policy,
			covered,
			counted,
			decidedOn,
			owing,
			owed,
			waits,
			impasse,
		}: Exclude<BasisRead, { readonly refused: string }>,
		context: RecordedRoundContext,
		commit: string | null,
	): Promise<RecordedRead> {
		const { repoRoot } = context;
		const undecided = owing ?? unsettledBy(counted);
		const settled =
			repoRoot === undefined
				? { findings: [], advice: new Set<string>(), dismissals: [] }
				: settle(counted, await configsFor(repoRoot, policy, counted.map(judged)));
		const verdict = await this.#decide(
			undecided === undefined
				? pieces
				: {
						...pieces,
						refusal: {
							name: "records",
							status: "failed",
							reason: `round ${this.id}${commit === null ? "" : ` at its basis ${commit}`} ${undecided}`,
						},
					},
			settled.findings,
			{ ...context, tier, policy },
			{
				covered,
				decidedOn,
				verificationRan: false,
				unverifiedLevel: (report) => settled.advice.has(report.id),
			},
		);
		return {
			verdict,
			at: context.state!.tip,
			basis: commit,
			dismissals: settled.dismissals,
			owed,
			waits,
			impasse,
			...this.#unapplied,
		};
	}

	async #decide(
		pieces: Decided & { readonly refusal?: CheckRecord },
		findings: Finding[],
		context: RecordedRoundContext,
		{
			covered,
			decidedOn = findings,
			...verifying
		}: {
			readonly covered: readonly string[];
			// The findings the round's fingerprint covers, when a dismissal made since could change which ones speak.
			readonly decidedOn?: readonly Finding[];
		} & Pick<ConstructorParameters<typeof Adjudication>[0], "verificationRan" | "unverifiedLevel">,
	): Promise<Verdict> {
		const { repoRoot, policy } = context;
		// A null fingerprint stands for no policy, never for any policy, so it matches nothing on either side.
		const decidedUnder = pieces.account.resolutionPolicy;
		if (decidedUnder === null)
			return notReviewed(this.id, "was decided under no resolution policy, so no reader can decide it", context);
		if (repoRoot === undefined || policy === undefined)
			return notReviewed(this.id, "is read with no resolution policy to decide under", context);
		const policies = await configsFor(repoRoot, policy, findings);
		const { fingerprint } = decidedOn === findings ? policies : await configsFor(repoRoot, policy, decidedOn);
		// A status resolves every finding again by the present table, so the one the round ran under says nothing of it.
		if (context.pooled !== true && decidedUnder !== fingerprint)
			return notReviewed(
				this.id,
				`was decided under resolution policy ${decidedUnder}, and this checkout's reads ${fingerprint}`,
				context,
			);
		// The account says which skips its tier allows, and only the reader's own tier account may decide that.
		const differs = context.tier.refusal(pieces.account, pieces.facts, covered);
		// A basis that owes a file backs no skip of its lens either, and the file is what to act on.
		let { refusal } = pieces;
		if (differs !== undefined && refusal === undefined) {
			const under = policy.kind === "revision" ? `the policy at ${policy.commit}` : "this checkout's policy";
			const reason = `has an account that differs from what the tier of ${under} and the round's own records give (${differs})`;
			if (context.pooled !== true) return notReviewed(this.id, reason, context);
			// Only its own round reports a finding of a check that is not a lens, so a status still counts what it found.
			refusal = { name: "records", status: "failed", reason: `round ${this.id} ${reason}` };
		}
		return new Adjudication({
			findings,
			manifest: pieces.account.checks,
			checks: refusal === undefined ? pieces.checks : [...pieces.checks, refusal],
			config: policies,
			allowSkip: context.tier.allowSkip(pieces.facts, covered),
			...verifying,
			...(context.seenBefore === undefined ? {} : { seenBefore: context.seenBefore }),
			revision: context.revision,
		}).adjudicate();
	}
}

// The lenses the policy defines for the revision's paths, as the host's review loaded them; none when they fail to load,
// so no finding is capped.
// Whether each declared level of every lens the policy defines verifies, keyed by each source a run at that level
// reports under, its planner's included, as the lens loads and as the root's settings tune it, which `configsFor` lists the same way.
async function verifyingAt(repoRoot: string, policy: RepositorySource): Promise<ReadonlyMap<string, boolean>> {
	let lenses: Lens[];
	try {
		lenses = await Lens.everywhere(repoRoot, policy);
	} catch (error) {
		if (error instanceof LensError) return new Map();
		throw error;
	}
	const tuning = (await loadConfig(repoRoot, policy, ".")).config.lenses;
	const verifies = new Map<string, boolean>();
	for (const loaded of lenses) {
		const settings = Object.hasOwn(tuning, loaded.name) ? tuning[loaded.name] : undefined;
		for (const lens of [loaded, loaded.configured(settings)])
			for (const level of scrutinyLevels) {
				const declared = lens.levels[level];
				if (declared === undefined) continue;
				for (const { check, version } of lensSources(lens.name, lens.version, level))
					verifies.set(`${check}@${version}`, declared.verify);
			}
	}
	return verifies;
}

// A report no verifier judged is capped only when every source it was reported by is a level that does not verify. A
// source no lens of the policy matches by name, version and declared level leaves it uncapped.
function unverifiedAt(verifies: ReadonlyMap<string, boolean>, report: Finding): boolean {
	const { source, reportedBy = [source] } = report.properties;
	return reportedBy.every(({ check, version }) => verifies.get(`${check}@${version}`) === false);
}

// A verdict of not reviewed that says why the round's records cannot stand for it.
function notReviewed(id: string, reason: string, context: RecordedRoundContext): Verdict {
	return new Adjudication({
		findings: [],
		manifest: ["records"],
		checks: [{ name: "records", status: "failed", reason: `round ${id} ${reason}` }],
		config: () => context.config as ReturnType<ConfigFor>,
	}).adjudicate();
}

function piecesOf(set: RecordSet, id: string): Pieces {
	const round = set.records().find((record) => record.id === id && record.kind === "round");
	if (round === undefined) return { refused: "is not among the records, or does not count" };
	const missing = set.missing(round);
	if (missing.length > 0)
		return {
			refused: `names records the set does not hold: ${missing.map((each) => each.id).join(", ")}`,
			lost: true,
		};
	const accountRecord = set.account(round);
	if (accountRecord === undefined) return { refused: "names no account, or more than one" };
	if ((accountRecord.payload as { v: number }).v === 1)
		return { refused: "names an account written before accounts named their resolution policy" };
	const account = ownAccount(set, round);
	if (account === undefined) return { refused: "names an account of other records than its own" };
	const named = round.manifest()!.read.filter((entry) => entry.kind !== "account");
	const byId = new Map(set.records().map((record) => [record.id, record]));
	const facts = roundFacts(
		account.records.map((id) => byId.get(id)!),
		account,
	);
	if (facts === undefined) return { refused: "counts two triage decisions, and a review decides triage once a round" };
	// A run that stands for its lens counts every finding; an escalated run's kept quick run counts only those it names.
	const producers = new Set(
		account.producers.filter(({ ids }) => ids === null).map(({ check, version }) => `${check}@${version ?? ""}`),
	);
	const checks: CheckRecord[] = [];
	let verifier: CheckRecord | undefined;
	const sightings: StoredFinding[] = [];
	const claims: VerificationClaim[] = [];
	const asked = new Set<string>();
	for (const entry of named) {
		const record = byId.get(entry.id)!;
		if (record.kind === "check") {
			const { result, sightings: seen } = record.payload as CheckPayload;
			checks.push(present(result) as unknown as CheckRecord);
			sightings.push(...(seen as unknown as StoredFinding[]));
		} else if (record.kind === "lens") {
			const payload = record.payload as LensPayload | LensPayloadV3;
			const { name, version, level, outcome, check } = payload;
			// A run that stands for its lens is a producer, and its record holds what adjudication decided of it.
			if (check === null && producers.has(`lens.${name}@${version}@${level}`))
				return { refused: `names the record of lens.${name} at ${level} without the check its run decided` };
			// The run's outcome holds the findings budget it reached, which a review puts on the record of a run that ran,
			// and keeps when the plan then fails that record for the model it finished on.
			const capped =
				(check?.status === "ran" || check?.status === "failed") && outcome.status === "done"
					? outcome.capped
					: null;
			if (check !== null)
				checks.push(present({ ...check, ...(capped === null ? {} : { capped }) }) as unknown as CheckRecord);
			sightings.push(...(lensFindings(payload) as StoredFinding[]));
		} else if (record.kind === "verification") {
			const { check, claims: judged, outcomes } = record.payload as VerificationPayload | VerificationPayloadV4;
			if (check === null) return { refused: "names a verification without the verifier's check" };
			// A verifier that left a claim unjudged is shared as that code alone, which stands for its cause too.
			verifier = present({
				...check,
				...(check.reason === "unjudged" ? { cause: "unjudged" } : {}),
			}) as unknown as CheckRecord;
			claims.push(...(judged as unknown as VerificationClaim[]));
			// A version 4 record names each candidate alone, which the host then counted as all it asked.
			for (const outcome of outcomes)
				for (const id of "members" in outcome ? outcome.members : [outcome.candidate]) asked.add(id);
		}
	}
	// The host keeps one sighting, and one latest verdict, of a finding for each producer, so a round with two of either
	// stands for no review, and merging would let whichever came last decide.
	if (!once(sightings.map(({ properties }) => properties)))
		return { refused: "names one finding twice from one producer" };
	if (!once(claims)) return { refused: "judges one finding twice for one producer" };
	checks.push(...account.filled.map((each) => present(each) as unknown as CheckRecord));
	// A review verifies once a round, so neither of two results decides, and a change that lets one verify twice must say
	// here which does. The round keeps its findings, since a status reads a static check's from its own round alone.
	if (named.filter(({ kind }) => kind === "verification").length > 1)
		checks.push({
			name: "records",
			status: "failed",
			reason: `round ${id} names two verifier results, and a review verifies once a round`,
		});
	// The verifier's record follows every other check's, as the review appends it after the lenses.
	const ordered = [...inManifestOrder(account.checks, checks), ...(verifier === undefined ? [] : [verifier])];
	return {
		revision: round.revision,
		account,
		facts,
		checks: ordered,
		sightings,
		claims,
		asked,
		basis: basisRound(set, round),
		store: storeOf(set, round),
		named: named.map(({ id }) => byId.get(id)!.toJSON()),
	};
}

const producerOf = (source: FindingSource) => `${source.check}@${source.version ?? ""}`;

// What `round` reads at its basis in `state`, by the owed-only round decision, or why it cannot be read there.
async function readAtBasis(
	{ account, named, counts, store }: BasisRound,
	state: StoredState | undefined,
	// The policy commit to decide on every record under; without it the round is decided on its own and by its basis's.
	pooled: string | undefined,
): Promise<BasisRead> {
	if (!account?.basis) return { refused: "names a basis in an account that is not its own" };
	const { basis } = account;
	// A list of a directory store's records is the writer's word alone, which backs nothing after its review.
	if (!("git" in basis.store))
		return { refused: "names a basis that lists a directory store's records, which no later reader trusts" };
	const commit = basis.store.git;
	if (state === undefined)
		return { refused: `names melian/state ${commit} as its basis, and was read from no melian/state` };
	const held = await state.at(commit);
	if (held === undefined)
		return {
			refused: `names melian/state ${commit} as its basis, which is not the tip ${state.tip} or an ancestor of it`,
		};
	// A branch commit could weaken the policy that decides its own round, so the maintainer ruled "877 basis policy on
	// base history".
	if (!(await state.onBase(basis.policy)))
		return {
			refused: `names policy commit ${basis.policy} for its basis, which is no commit that the base ${state.base} was ever at in this clone's history`,
		};
	try {
		return await readUnder(state, pooled ?? basis.policy, held, account, {
			...{ named, counts, store },
			pooled: pooled !== undefined,
		});
	} catch (error) {
		const refused = unloadable(pooled ?? basis.policy, error);
		if (refused === undefined) throw error;
		return { refused };
	}
}

// Why a round cannot be read when `error` says that the policy at commit `policy` does not load. One round's
// policy decides that round alone, so the others are still read.
function unloadable(policy: string, error: unknown): string | undefined {
	return error instanceof ConfigError || error instanceof LensError || error instanceof StandardsError
		? `is read under policy commit ${policy}, which does not load (${error.code})`
		: undefined;
}

// What a round reads at a basis whose records are `held`, under the policy at commit `policy`.
async function readUnder(
	state: StoredState,
	policy: string,
	held: readonly RecordEnvelope[],
	account: AccountPayloadV5 | AccountPayloadV4,
	{ named, counts, store, pooled }: Pick<BasisRound, "named" | "counts" | "store"> & { readonly pooled: boolean },
): Promise<BasisRead> {
	// Read alone, a round is decided by the policy its basis names, and not by the one that applies as it is read, by the
	// maintainer's ruling "805 basis policy decides".
	const tier = await state.tier(policy);
	const lenses = tier.checks.filter((name) => name.startsWith("lens.")).map((name) => name.slice("lens.".length));
	const atBasis = (await state.answer(policy, held, store)).covered(lenses);
	const skipped = new Set(
		account.filled.filter((each) => "cause" in each && each.cause === "covered").map(({ name }) => name),
	);
	const both = named.find((each) => each.kind === "lens" && skipped.has(`lens.${(each.payload as LensPayload).name}`));
	if (both !== undefined)
		return {
			refused: `holds a record of lens.${(both.payload as LensPayload).name}, which it skips as covered`,
		};
	const ran = new Map([...held, ...named].map((record) => [SharedRecord.parseEnvelope(record).id, record]));
	const since = store.filter(
		(record) => (pooled || record.kind === "dismissal") && !ran.has(SharedRecord.parseEnvelope(record).id),
	);
	const before = await state.answer(policy, [...ran.values()], store);
	const answer = since.length === 0 ? before : await state.answer(policy, [...ran.values(), ...since], store);
	const counting = reportedBy(named).filter(counts);
	const counted = countedSightings(answer, counting);
	return {
		tier,
		policy: { kind: "revision", commit: policy },
		// Pooled, a lens the round skipped owes nothing once any review has read what it owes under this policy.
		covered: pooled ? answer.covered(lenses) : atBasis,
		counted,
		decidedOn: fingerprinted(countedSightings(before, counting)),
		owing: owing(answer),
		...owedBy(answer),
	};
}

// What a round that names no basis reads when every record of its changeset counts, `decidedOn` being the findings it
// counts alone.
async function readPooled(
	{ store, account, named }: Pick<Decided, "store" | "account"> & { readonly named: readonly RecordEnvelope[] },
	state: StoredState,
	policy: Extract<RepositorySource, { readonly kind: "revision" }>,
	tier: TierAccount,
	decidedOn: readonly Finding[],
): Promise<Exclude<BasisRead, { readonly refused: string }>> {
	const answer = await state.answer(policy.commit, store, store);
	const counts = selected(producersOf(account));
	const counted = countedSightings(
		answer,
		reportedBy(named).filter((sighting) => counts(producerOf(sighting.properties.source), sighting)),
	);
	return {
		tier,
		policy,
		covered: [],
		counted,
		decidedOn,
		owing: owing(answer),
		...owedBy(answer),
	};
}

// The files `answer` owes a read. A lost record and several merge bases owe every file for good, whatever is read, and so
// does a report of planted text until a person answers it, so then no file is named. A file is owed for good as well
// while a finding that no reader can close keeps it so.
function owedBy(answer: CoverageAnswer): Pick<RecordedRead, "owed" | "waits" | "impasse"> {
	if (answer.missing.length > 0) return { owed: [], impasse: "lostRecord" };
	if (answer.mergeBases === "several") return { owed: [], impasse: "mergeBases" };
	if (answer.stopped() !== undefined) return { owed: [] };
	const waiting = answer.findings.filter(
		({ awaits }) => awaits === "person" || awaits === "undo" || awaits === "change",
	);
	const holding = ({ key, records }: ReadRow) =>
		waiting.filter(
			({ owes, open }) =>
				owes.includes(key) && open.some(({ record }) => records.changedFinding?.includes(record) === true),
		);
	const rows = answer.rows.filter(({ owed }) => owed);
	const waits = [...new Set(rows.flatMap(holding).map(({ id }) => id))];
	return {
		owed: [...new Set(rows.filter((row) => holding(row).length === 0).map(({ key }) => key))],
		...(waits.length === 0 ? {} : { waits }),
	};
}

// The reports of the checks that are not lenses among a round's `named` records.
const reportedBy = (named: readonly RecordEnvelope[]) =>
	named
		.filter((record) => record.kind === "check")
		.flatMap((record) => (record.payload as CheckPayload).sightings as unknown as StoredFinding[]);

const storeOf = (set: RecordSet, round: SharedRecord) =>
	set
		.records()
		.filter((record) => record.changeset === round.changeset)
		.map((record) => record.toJSON());

// The dismissal that closes the finding `id` in a round with no basis by naming a report like each of its own: the coverage
// reader's rule, asked of each report alone. One the round's verifier refuted needs no closing unless a trust floor
// protects it, since a person may still have to read it.
function closedByName(
	id: string,
	reports: readonly StoredFinding[],
	claims: readonly VerificationClaim[],
	closing: Closing,
): SharedDismissalRecord | undefined {
	const refuted = (report: Finding) =>
		claims.some(
			({ source, verification, ...claim }) =>
				claim.id === id &&
				producerOf(source) === producerOf(report.properties.source) &&
				verification.verdict === "refuted",
		) && !trustFloorProtects(report.properties.source.check, report.ruleId);
	const live = reports.filter(({ properties }) => properties.id === id).map(asNew);
	const by = live.filter((report) => !refuted(report)).map(closing);
	return by.length > 0 && by.every((each) => each.length > 0) ? latest(by.flat()) : undefined;
}

// `round` as one that names a basis, or `undefined` when it names none. Every account it names is read, so a round that
// names two, one with a basis, cannot pass as naming none.
function basisRound(set: RecordSet, round: SharedRecord): BasisRound | undefined {
	const { read, walkthrough } = round.manifest()!;
	const ids = new Set([...read, ...(walkthrough === null ? [] : [walkthrough])].map((entry) => entry.id));
	const named = set.records().filter((record) => ids.has(record.id));
	if (!named.some(({ payload }) => (payload as Partial<AccountPayloadV4>).basis)) return undefined;
	const account = ownAccount(set, round) as AccountPayloadV5 | AccountPayloadV4 | undefined;
	return {
		id: round.id,
		account,
		named: [round, ...named].map((record) => record.toJSON()),
		counts: countedBy(account),
		store: storeOf(set, round),
	};
}

function once(values: readonly { readonly id: string; readonly source: FindingSource }[]): boolean {
	return (
		new Set(values.map(({ id, source }) => `${id} ${source.check}@${source.version ?? ""}`)).size === values.length
	);
}

// A stored value with each `null` field left out, as the check record it was written from left it out.
function present(value: object): Record<string, unknown> {
	return Object.fromEntries(
		Object.entries(value)
			.filter(([, field]) => field !== null)
			.map(([name, field]) => [
				name,
				typeof field === "object" && !Array.isArray(field) ? present(field as object) : field,
			]),
	);
}
