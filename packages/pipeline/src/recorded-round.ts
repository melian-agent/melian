import {
	type AccountPayload,
	type AccountPayloadV2,
	type AccountPayloadV4,
	Adjudication,
	type ChangedFile,
	type CheckPayload,
	type CheckRecord,
	ConfigError,
	type ConfigFor,
	canonicalHash,
	type DismissalPayload,
	Finding,
	type FindingSource,
	Lens,
	LensError,
	type LensPayload,
	type LensPayloadV3,
	lensFindings,
	loadConfig,
	type MelianConfig,
	type ProvingHunk,
	type RecordEnvelope,
	RecordError,
	RecordSet,
	type RepositorySource,
	Revision,
	type RoundFacts,
	resolutionOrder,
	reviewPayloads,
	SharedRecord,
	StandardsError,
	type StoredFinding,
	scrutinyLevels,
	type TierAccount,
	type Verdict,
	type VerificationPayload,
	type VerificationPayloadV4,
	VerificationState,
} from "@melian-agent/core";
import { configsFor } from "./configurations.ts";
import type { CoverageAnswer, ReadFinding, SightingName } from "./coverage-reader.ts";
import { DismissedCode, DismissedFindings } from "./dismissed-code.ts";
import {
	mergeSightings,
	type Producer,
	type SharedDismissal,
	selected,
	severityRank,
	sharedDismissalHolds,
	type VerificationClaim,
} from "./findings.ts";
import { lensSources, provingHunk, reviewFiles } from "./lens-tools.ts";
import { roundFacts } from "./record-relay.ts";
import { accountKey, inManifestOrder } from "./review-records.ts";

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
};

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
	/** The coverage answer `records` give under the policy at commit `policy`. */
	answer(policy: string, records: readonly RecordEnvelope[]): Promise<CoverageAnswer>;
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
	/** Every dismissal a round at another revision ended, of a finding no other dismissal holds, in record ID order. */
	readonly ended: readonly EndedDismissal[];
};

/** A dismissal record of a round's changeset, as a reader hands it over. */
export type SharedDismissalRecord = SharedDismissal & {
	/** The dismissal record's ID. */
	readonly record: string;
	/** The ID of the finding it dismisses. */
	readonly finding: string;
	/** The revision the dismissed sighting was seen at. */
	readonly revision: string;
	/** The IDs of the dismissal records this one names as superseded. */
	readonly supersedes: readonly string[];
};

/** What a round's records hold, for a caller that decides each sighting itself. */
export type RecordedRoundContents = {
	/** The revision the round reviewed, as its round record names it. */
	readonly revision: string;
	/** Every sighting the round's records hold, as each producer stored it. */
	readonly sightings: readonly StoredFinding[];
	/** The proving hunks of the revision, which a dismissal's trigger is met against. */
	readonly hunks: readonly ProvingHunk[];
	/**
	 * Every dismissal record of the round's changeset that counts, that no other supersedes, and that still holds, in
	 * record ID order.
	 */
	readonly dismissals: readonly SharedDismissalRecord[];
	/** Every such dismissal a round at another revision than the one it was made at ended, in record ID order, of a finding no other dismissal holds at this revision. */
	readonly ended: readonly EndedDismissal[];
};

/** A shared dismissal that a round at another revision ended, as a push does, until someone dismisses again. */
export type EndedDismissal = {
	/** The ID of the finding it dismissed. */
	readonly finding: string;
	/** The dismissal record's ID. */
	readonly record: string;
	/** The revision it was made at, the only one it holds for. */
	readonly madeAt: string;
	/** The round that reviewed another revision. */
	readonly round: string;
	/** The revision that round reviewed. */
	readonly at: string;
};

// The decided pieces a round's records hold, or why they cannot stand for the round.
type Pieces =
	| {
			readonly revision: string | undefined;
			readonly account: AccountPayloadV4 | AccountPayload | AccountPayloadV2;
			readonly facts: RoundFacts;
			readonly checks: CheckRecord[];
			readonly sightings: StoredFinding[];
			readonly claims: VerificationClaim[];
			// The report IDs the round sent its verifier, or, from a version 4 record, each candidate's speaker alone.
			readonly asked: ReadonlySet<string>;
			readonly dismissals: readonly PendingDismissal[];
			// The round itself when its account names a basis.
			readonly basis: BasisRound | undefined;
	  }
	| { readonly refused: string };

type Decided = Exclude<Pieces, { readonly refused: string }>;

// A dismissal record with every sighting of its finding in the rounds since it, all at the revision it was made at, or
// the round since it that reviewed another revision and so ended it.
type PendingDismissal =
	| {
			readonly dismissal: SharedDismissalRecord;
			readonly sightings: readonly StoredFinding[];
			// The code the dismissal rests on.
			readonly code: DismissedCode;
			// The round read, and each since, that names a basis: it also counts sightings its own records do not hold.
			readonly based: readonly BasisRound[];
	  }
	| { readonly ended: EndedDismissal };

// A round that names a basis: its own account, `undefined` when it names no account of its own, and the round record
// with every record it names, as the store held them.
type BasisRound = {
	readonly id: string;
	readonly account: AccountPayloadV4 | undefined;
	readonly named: readonly RecordEnvelope[];
};

// What a round reads at its basis, or why it cannot be read there.
type BasisRead =
	| { readonly refused: string }
	| {
			readonly tier: TierAccount;
			readonly policy: RepositorySource;
			readonly covered: readonly string[];
			readonly carried: readonly Judged[];
			// The findings that earlier rounds' sightings leave open, each with those alone.
			readonly open: readonly ReadFinding[];
	  };

/**
 * One round of a changeset as its shared records hold it, read without the store of the review that wrote them. Its
 * verdict is decided from the records the round names by ID and nothing else, so it never passes a round the review
 * that wrote it would not. A round whose records are missing, refused, or do not account for every check reads as
 * not reviewed. A finding reads as dismissed when a dismissal record of the changeset that counts, and that no other
 * record of its finding supersedes, was made at the revision the round reviewed, no round since it reviewed another,
 * and every sighting since meets it by the host's reopen rule; it reads as new otherwise. A finding the host holds dismissed by
 * inheritance from another finding's dismissal reads as new here, so it blocks where the host's verdict would not.
 */
export class RecordedRound {
	readonly id: string;
	readonly #pieces: Pieces;

	private constructor(id: string, pieces: Pieces) {
		this.id = id;
		this.#pieces = pieces;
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
		return new RecordedRound(id, piecesOf(set, id));
	}

	/** Why the records cannot stand for the round, or `undefined` when they can. */
	refusal(): string | undefined {
		return "refused" in this.#pieces ? this.#pieces.refused : undefined;
	}

	/**
	 * What the round's records hold at `revision`, or why they cannot stand for the round there: a round is read only at
	 * the revision it reviewed, since a dismissal's trigger is met against that revision's hunks. A dismissal holds only
	 * for a round at the revision it was made at, and only while every round since it reviewed that revision and sighted
	 * its finding as the host's reopen rule keeps it, so a reader reads no other revision and needs no history.
	 */
	contents(revision: Revision): RecordedRoundContents | { readonly refused: string } {
		const pieces = this.#pieces;
		if ("refused" in pieces) return pieces;
		const asked = Revision.key(revision);
		if (asked !== pieces.revision) return { refused: `reviewed ${pieces.revision}, not ${asked}` };
		const hunks = hunksOf(revision.files);
		// No `melian/state` is given here, so nothing reads what a round that names a basis carried, and no dismissal holds
		// past one.
		const dismissals = pieces.dismissals.flatMap((pending) =>
			!("ended" in pending) &&
			pending.based.length === 0 &&
			sharedDismissalHolds(pending.dismissal, pending.sightings, hunks)
				? [pending.dismissal]
				: [],
		);
		return {
			revision: asked,
			sightings: pieces.sightings,
			hunks,
			dismissals,
			ended: liveEnded(pieces, dismissals),
		};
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
		const contents = this.contents(context.revision);
		const refuse = (reason: string, basis: string | null, ended: readonly EndedDismissal[]): RecordedRead => ({
			verdict: notReviewed(this.id, reason, context),
			at: context.state?.tip ?? null,
			basis,
			dismissals: [],
			ended,
		});
		if ("refused" in contents) return refuse(contents.refused, null, []);
		// `contents` refuses whatever the pieces refuse.
		const pieces = this.#pieces as Decided;
		const named = pieces.basis?.account?.basis;
		const commit = named && "git" in named.store ? named.store.git : null;
		try {
			return await this.#readAt(commit, pieces, contents, context, refuse);
		} catch (error) {
			// Deciding a round loads more of its basis's policy than reading its coverage does: every lens of the repository,
			// and the melian.yaml nearest each finding.
			const reason = named ? unloadable(named.policy, error) : undefined;
			if (reason === undefined) throw error;
			return refuse(reason, commit, contents.ended);
		}
	}

	async #readAt(
		commit: string | null,
		pieces: Decided,
		contents: RecordedRoundContents,
		context: RecordedRoundContext,
		refuse: (reason: string, basis: string | null, ended: readonly EndedDismissal[]) => RecordedRead,
	): Promise<RecordedRead> {
		const { basis } = pieces;
		const readBasis = (round: BasisRound) => readOnce(round, context.state);
		const { repoRoot } = context;
		let { tier, policy } = context;
		let covered: readonly string[] = [];
		let carried: readonly Judged[] = [];
		let open: readonly ReadFinding[] = [];
		if (basis !== undefined) {
			const read = await readBasis(basis);
			if ("refused" in read) return refuse(read.refused, commit, contents.ended);
			({ tier, policy, covered, carried, open } = read);
		}
		const dismissals: SharedDismissalRecord[] = [];
		for (const pending of pieces.dismissals)
			if (!("ended" in pending) && (await holdsPastBases(pending, contents, readBasis)))
				dismissals.push(pending.dismissal);
		// The account's producers select the round's own sightings alone: what its basis carries stands whatever this round
		// ran.
		const counts = selected(producersOf(pieces.account));
		const own = contents.sightings
			.filter((sighting) => counts(producerOf(sighting.properties.source), sighting))
			.map((sighting): Judged => {
				const { id, source } = sighting.properties;
				return {
					sighting,
					advice: false,
					claim: pieces.claims.find((claim) => claim.id === id && producerOf(claim.source) === producerOf(source)),
				};
			});
		const judged = await strictest([...carried, ...own], repoRoot, policy);
		const findings = mergeSightings(
			judged.map(({ sighting }) => sighting),
			judged.flatMap(({ claim }) => claim ?? []),
			judged.map(({ sighting }) => sighting.properties.source),
			byFinding(dismissals),
			contents.hunks,
		);
		const undecided = open.find((each) => !closedByDismissal(each, findings));
		if (undecided !== undefined) {
			const records = [...new Set(undecided.open.map(({ record }) => record))].join(", ");
			return refuse(
				`at its basis ${commit} leaves finding ${undecided.id} undecided while ${records} stays open`,
				commit,
				liveEnded(pieces, dismissals),
			);
		}
		const verdict = await this.#decide(
			pieces,
			findings,
			{ ...context, tier, ...(policy === undefined ? {} : { policy }) },
			covered,
			new Set(
				judged
					.filter(({ advice }) => advice)
					.map(({ sighting: { properties } }) => `${properties.id} ${producerOf(properties.source)}`),
			),
		);
		const applied = dismissals
			.filter(({ finding, by, at: made }) =>
				findings.some(
					({ properties }) =>
						properties.id === finding &&
						properties.status === "dismissed" &&
						properties.dismissal?.by === by &&
						properties.dismissal.at === made,
				),
			)
			.map(({ record }) => record);
		return {
			verdict,
			at: context.state?.tip ?? null,
			basis: commit,
			dismissals: applied,
			ended: liveEnded(pieces, dismissals),
		};
	}

	async #decide(
		pieces: Decided,
		findings: Finding[],
		context: RecordedRoundContext,
		covered: readonly string[],
		advice: ReadonlySet<string>,
	): Promise<Verdict> {
		const { repoRoot, policy } = context;
		// A null fingerprint stands for no policy, never for any policy, so it matches nothing on either side.
		const decidedUnder = pieces.account.resolutionPolicy;
		if (decidedUnder === null)
			return notReviewed(this.id, "was decided under no resolution policy, so no reader can decide it", context);
		if (repoRoot === undefined || policy === undefined)
			return notReviewed(this.id, "is read with no resolution policy to decide under", context);
		const policies = await configsFor(repoRoot, policy, findings);
		if (decidedUnder !== policies.fingerprint)
			return notReviewed(
				this.id,
				`was decided under resolution policy ${decidedUnder}, and this checkout's reads ${policies.fingerprint}`,
				context,
			);
		// The account says which skips its tier allows, and only the reader's own tier account may decide that.
		const differs = context.tier.refusal(pieces.account, pieces.facts, covered);
		if (differs !== undefined) {
			const under = policy.kind === "revision" ? `the policy at ${policy.commit}` : "this checkout's policy";
			return notReviewed(
				this.id,
				`has an account that differs from what the tier of ${under} and the round's own records give (${differs})`,
				context,
			);
		}
		const verifies = await verifyingAt(repoRoot, policy);
		// One finding can hold advice beside a report that owes a judgement, so all it holds unjudged must be advice.
		const advises = (report: Finding) => {
			const { id, source, reportedBy = [source] } = report.properties;
			const { claims } = VerificationState.from(report);
			const unjudged =
				claims.length === 0
					? reportedBy.map((each) => ({ id, source: each }))
					: claims.filter(({ verification }) => verification === undefined);
			return unjudged.length > 0 && unjudged.every((each) => advice.has(`${each.id} ${producerOf(each.source)}`));
		};
		return new Adjudication({
			findings,
			manifest: pieces.account.checks,
			checks: pieces.checks,
			config: policies,
			allowSkip: context.tier.allowSkip(pieces.facts, covered),
			// A finding the host asked its verifier about owes a judgement whatever its level, and the round is not reviewed
			// without one. Any other report is capped at advisory only when its lens ran only at levels that do not verify,
			// so a live finding the host's dismissal kept from the verifier blocks here as it would on the host.
			// What an earlier round's advice says stays advice, whatever this round's verifier was asked beside it.
			verificationRan: (_, defect) => defect.reportIds().some((id) => pieces.asked.has(id)),
			unverifiedLevel: (report, defect) =>
				advises(report) ||
				(!defect.reportIds().some((id) => pieces.asked.has(id)) && unverifiedAt(verifies, report)),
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
	// Slots and supersession go by a dismissal's key and reopening reads its sighting, so a record whose two name other
	// findings could dismiss one finding with another's evidence.
	for (const record of set.records()) {
		if (record.kind !== "dismissal") continue;
		const sighted = ((record.payload as DismissalPayload).sighting.finding as unknown as StoredFinding).properties.id;
		if (record.key !== sighted)
			return { refused: `holds a dismissal record keyed ${record.key} whose sighting is of finding ${sighted}` };
	}
	const missing = set.missing(round);
	if (missing.length > 0)
		return { refused: `names records the set does not hold: ${missing.map((each) => each.id).join(", ")}` };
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
		dismissals: dismissalsOf(set, round),
		basis: basisRound(set, round),
	};
}

// A sighting a round's verdict counts, with the claim that judges it, `undefined` for none, and whether the answer at its
// basis calls it advice, which needs no judgement and stays capped at advisory.
type Judged = {
	readonly sighting: StoredFinding;
	readonly claim: VerificationClaim | undefined;
	readonly advice: boolean;
};

const producerOf = (source: FindingSource) => `${source.check}@${source.version ?? ""}`;

// One sighting of each finding from each producer, which is all `mergeSightings` holds. Where a producer sighted a
// finding more than once, the one whose own judgement asks for most under `policy` stands, so no order of the records
// decides which. Of two that ask alike, one no verifier refuted stands first, and then the more severe.
async function strictest(
	judged: readonly Judged[],
	repoRoot: string | undefined,
	policy: RepositorySource | undefined,
): Promise<Judged[]> {
	// A round read with no checkout or policy is refused later, so nothing need stand here.
	if (repoRoot === undefined || policy === undefined) return [];
	const groups = Map.groupBy(
		judged,
		({ sighting }) => `${sighting.properties.id} ${producerOf(sighting.properties.source)}`,
	);
	const as = ({ sighting, claim }: Judged) => {
		const finding = Finding.from({ ...sighting, properties: { ...sighting.properties, status: "new" } });
		return claim === undefined ? finding : finding.verifiedAs(claim.verification);
	};
	const policies = await configsFor(repoRoot, policy, judged.map(as));
	const rank = (each: Judged) => {
		const finding = as(each);
		const { resolution, decidedBy } = finding.decision(policies(finding.properties.path, finding.ruleId), {
			unverified: each.advice,
		});
		// Adjudication leaves a refuted finding out, unless a trust floor asks for a person's read of it, which the
		// resolution then already says.
		const asks = finding.refuted() && decidedBy.trustFloor === undefined ? "silent" : resolution;
		return [resolutionOrder.indexOf(asks), finding.refuted() ? 1 : 0, severityRank[finding.properties.severity]];
	};
	return [...groups.values()].map(
		(group) =>
			group
				.map((each) => ({ each, rank: rank(each) }))
				.sort((a, b) => a.rank.reduce((order, value, index) => order || value - b.rank[index]!, 0))[0]!.each,
	);
}

// Each round's read at its basis, once for every round read from one state: a dismissal is tested past every later
// round, so without this a changeset's rounds would each read all the others again.
const basisReads = new WeakMap<StoredState, Map<string, Promise<BasisRead>>>();
function readOnce(round: BasisRound, state: StoredState | undefined): Promise<BasisRead> {
	if (state === undefined) return readAtBasis(round, state);
	const reads = basisReads.get(state) ?? new Map<string, Promise<BasisRead>>();
	basisReads.set(state, reads);
	const read = reads.get(round.id) ?? readAtBasis(round, state);
	reads.set(round.id, read);
	return read;
}

// What `round` reads at its basis in `state`, by the owed-only round decision, or why it cannot be read there.
async function readAtBasis({ account, named }: BasisRound, state: StoredState | undefined): Promise<BasisRead> {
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
		return await readUnder(state, basis.policy, commit, held, account, named);
	} catch (error) {
		const refused = unloadable(basis.policy, error);
		if (refused === undefined) throw error;
		return { refused };
	}
}

// Why a round cannot be read when `error` says that its basis's policy, at commit `policy`, does not load. One round's
// policy decides that round alone, so the others are still read.
function unloadable(policy: string, error: unknown): string | undefined {
	return error instanceof ConfigError || error instanceof LensError || error instanceof StandardsError
		? `names policy commit ${policy} for its basis, whose policy does not load (${error.code})`
		: undefined;
}

// What a round reads at `commit`, whose records are `held`, under the policy at commit `policy`.
async function readUnder(
	state: StoredState,
	policy: string,
	commit: string,
	held: readonly RecordEnvelope[],
	account: AccountPayloadV4,
	named: readonly RecordEnvelope[],
): Promise<BasisRead> {
	// The policy the basis names decides the round, and the one that applies as it is read does not, by the maintainer's
	// ruling "805 basis policy decides".
	const tier = await state.tier(policy);
	const lenses = tier.checks.filter((name) => name.startsWith("lens.")).map((name) => name.slice("lens.".length));
	const covered = (await state.answer(policy, held)).covered(lenses);
	const skipped = new Set(
		account.filled.filter((each) => "cause" in each && each.cause === "covered").map(({ name }) => name),
	);
	const ran = named.find((each) => each.kind === "lens" && skipped.has(`lens.${(each.payload as LensPayload).name}`));
	if (ran !== undefined)
		return {
			refused: `holds a record of lens.${(ran.payload as LensPayload).name}, which it skips as covered`,
		};
	const records = [...held, ...named];
	const answer = await state.answer(policy, records);
	const own = new Set(named.map((record) => SharedRecord.parseEnvelope(record).id));
	const gap = answerGap(answer);
	if (gap !== undefined) return { refused: `at its basis ${commit} ${gap}` };
	// The round's own sightings are judged by its own adjudication, as a round with no basis is, so only whose record an
	// open sighting sits in matters here.
	const open = answer.findings
		.map((finding) => ({ ...finding, open: finding.open.filter(({ record }) => !own.has(record)) }))
		.filter((finding) => finding.open.length > 0);
	return {
		tier,
		policy: { kind: "revision", commit: policy },
		covered,
		carried: carriedFrom(answer, records, own),
		open,
	};
}

// Whether a dismissal holds at the round read. A round that names a basis counts sightings its records do not hold, so
// each one the dismissal must hold past is read at its own basis, and the dismissal ends where one cannot be. A carried
// sighting stands, so the files it cites are what they were at the dismissal's revision, and so are its lines.
async function holdsPastBases(
	{ dismissal, sightings, code, based }: Exclude<PendingDismissal, { readonly ended: EndedDismissal }>,
	contents: Pick<RecordedRoundContents, "sightings" | "hunks">,
	readBasis: (round: BasisRound) => Promise<BasisRead>,
): Promise<boolean> {
	const ofFinding = ({ properties }: StoredFinding) => properties.id === dismissal.finding;
	const carried: StoredFinding[] = [];
	for (const round of based) {
		const read = await readBasis(round);
		if ("refused" in read) return false;
		carried.push(...read.carried.map(({ sighting }) => sighting).filter(ofFinding));
	}
	return (
		carried.every((each) => code.covers(DismissedFindings.regionsOf(each))) &&
		sharedDismissalHolds(
			dismissal,
			[...sightings, ...carried, ...contents.sightings.filter(ofFinding)],
			contents.hunks,
		)
	);
}

// The dismissals a round at another revision ended. A finding one of `held` holds is not live, so none of it reads as
// ended.
function liveEnded(pieces: Decided, held: readonly SharedDismissalRecord[]): EndedDismissal[] {
	const findings = new Set(held.map(({ finding }) => finding));
	return pieces.dismissals.flatMap((pending) =>
		"ended" in pending && !findings.has(pending.ended.finding) ? [pending.ended] : [],
	);
}

// Why an answer at a round's basis decides no round, or `undefined`: a head with no merge base, or a row still owed.
function answerGap(answer: CoverageAnswer): string | undefined {
	if (answer.mergeBases === "none") return "shares no merge base with its base";
	const owed = answer.rows.find((row) => row.owed);
	return owed && `still owes ${owed.key} to lens.${owed.lens} (${owed.reasons.join(", ")})`;
}

// Whether a dismissal closes every open sighting of `open`. One that holds for the finding met each sighting of it that
// stands, so it closes those. A fallen sighting stays open until issue #889 lets a dismissal name one.
function closedByDismissal({ id, sightings, open }: ReadFinding, findings: readonly Finding[]): boolean {
	const standing = new Set(sightings.map(({ record, finding }) => `${record} ${finding}`));
	return (
		open.every(({ record, finding }) => standing.has(`${record} ${finding}`)) &&
		findings.some(({ properties }) => properties.id === id && properties.status === "dismissed")
	);
}

// Each sighting the answer holds standing that the round did not make, as its lens record holds it, with the claim that
// judges it.
function carriedFrom(answer: CoverageAnswer, records: readonly RecordEnvelope[], own: ReadonlySet<string>): Judged[] {
	const set = records.map((record) => SharedRecord.parseEnvelope(record));
	const byId = new Map(set.map((record) => [record.id, record]));
	return answer.findings.flatMap((finding) => {
		// The answer leaves out a finding's refutations while a claim confirms it, or while it holds advice. Each of its
		// other sightings is closed, since the finding is decided, so one that no listed claim judges was closed by a
		// refutation or a dismissal. It reads as refuted only where no dismissal of the finding could have closed it.
		const hidden =
			finding.verified.length + finding.advice.length > 0 &&
			!set.some((record) => record.kind === "dismissal" && record.key === finding.id);
		const listed = new Set([...finding.verified, ...finding.refuted]);
		// A claim names each text it judged by its lens record and hash, so its finding needs no check beside them.
		const claims = set
			.filter((record) => record.kind === "verification")
			.flatMap((record) =>
				(record.payload as unknown as { claims: (VerificationClaim & { from?: SightingName[] })[] }).claims.map(
					(claim) => ({
						claim,
						listed: listed.has(record.id),
						refutes: claim.verification.verdict === "refuted",
					}),
				),
			);
		return finding.sightings
			.filter(({ record }) => !own.has(record))
			.flatMap((name) => {
				// The coverage reader counts sightings in lens records alone.
				const found = lensFindings(
					byId.get(name.record)!.payload as LensPayload | LensPayloadV3,
				) as StoredFinding[];
				const judging = claims.filter(({ claim }) =>
					(claim.from ?? []).some((each) => each.record === name.record && each.finding === name.finding),
				);
				const advice = finding.advice.some((each) => each.record === name.record && each.finding === name.finding);
				const judged =
					judging.find((each) => each.listed && !each.refutes) ??
					judging.find((each) => each.refutes && (each.listed || (hidden && !advice)));
				return found
					.filter((each) => canonicalHash(each) === name.finding)
					.map((sighting): Judged => ({ sighting, claim: judged?.claim, advice }));
			});
	});
}

// The set's dismissal records of `round`'s changeset that no other supersedes, in ID order. A dismissal record names
// no round to apply to, so every round of the changeset reads it. Superseding only removes a dismissal, so it can only
// make a round stricter. A dismissal holds only for the revision it was made at: `round`, or any round since it, at
// another revision ends it, as a push does, whatever that round sighted, so no host's memory of another revision is
// needed. A dismissal whose rounds since cannot be known counts for nothing, which leaves its finding live, and so does
// one whose record names no frontier: no record written before the field held one, and no shared store holds such a
// record yet.
function dismissalsOf(set: RecordSet, round: SharedRecord): PendingDismissal[] {
	return set
		.unsuperseded()
		.filter((record) => record.kind === "dismissal" && record.changeset === round.changeset)
		.flatMap((record): PendingDismissal[] => {
			const { by, reason, at, trigger, sighting, frontier, ...judged } = record.payload as DismissalPayload;
			// A version 1 record names no kind, so nothing says what its dismissal rested on.
			if (frontier === undefined || !("kind" in judged)) return [];
			const since = roundsSince(set, round, frontier);
			if (since === undefined) return [];
			const { id, key, supersedes } = record;
			// A round always names its revision, as the record's own check requires.
			const moved = [round, ...since].find((each) => each.revision !== sighting.revision);
			if (moved !== undefined)
				return [
					{
						ended: { finding: key, record: id, madeAt: sighting.revision, round: moved.id, at: moved.revision! },
					},
				];
			const dismissal = {
				record: id,
				finding: key,
				revision: sighting.revision,
				supersedes,
				by,
				reason,
				at,
				kind: judged.kind,
				// A version 2 payload writes `null` for no mitigating files, and version 1 has no field.
				...(judged.mitigatedBy ? { mitigatedBy: judged.mitigatedBy } : {}),
				trigger,
			};
			// The host reopens on any producer's trigger, and on regions only for the runs the account counts.
			const sightings = since.flatMap((each) =>
				sightingsOf(set, each).filter(({ properties }) => properties.id === key),
			);
			// Every round since reviewed the dismissal's own revision, so its regions need no git to map. The round read is
			// tested too, though its writer held it: the dismissal answered only the lines its own sighting cited.
			// The record's own check parsed its sighting as a finding.
			const dismissed = DismissedCode.atRevision(DismissedFindings.regionsOf(sighting.finding as StoredFinding));
			const cited = [round, ...since].flatMap((each) => countedOf(set, each, key));
			if (!cited.every((each) => dismissed.covers(DismissedFindings.regionsOf(each)))) return [];
			const based = [round, ...since].flatMap((each) => basisRound(set, each) ?? []);
			return [{ dismissal, sightings, code: dismissed, based }];
		});
}

// The rounds of `round`'s changeset whose sightings test a dismissal whose writer held `frontier`, `round` among them
// unless the writer held it: every round of the changeset in the set outside `frontier`, in the set's ID order and
// whatever its place, so a round another host wrote, which the writer never met, ends or reopens it on time.
// `undefined` when a tested round, or `round`, names a record the set does not hold, or follows a round that neither the
// set nor the writer held, since what that round cited is unknown. That is the one thing `before` still decides.
function roundsSince(set: RecordSet, round: SharedRecord, frontier: readonly string[]): SharedRecord[] | undefined {
	const rounds = new Map(
		set
			.records()
			.filter((record) => record.kind === "round" && record.changeset === round.changeset)
			.map((record) => [record.id, record]),
	);
	const held = new Set(frontier);
	const tested = [...rounds.values()].filter((each) => !held.has(each.id));
	const known = [round, ...tested].every(
		(each) => set.missing(each).length === 0 && each.manifest()!.before.every((id) => held.has(id) || rounds.has(id)),
	);
	return known ? tested : undefined;
}

// The proving hunks of a revision that changes `files`, as a lens cites them.
function hunksOf(files: readonly ChangedFile[]): ProvingHunk[] {
	return reviewFiles(files).flatMap((file) => file.hunks.map(provingHunk));
}

// The sightings of the lens and check records `round` names. A dismissal record's own sighting adds none: its trigger's
// proof already holds every hunk that sighting cites.
function sightingsOf(set: RecordSet, round: SharedRecord): StoredFinding[] {
	const named = new Set(round.manifest()!.read.map(({ id }) => id));
	return set
		.records()
		.filter((record) => named.has(record.id) && (record.kind === "lens" || record.kind === "check"))
		.flatMap(
			(record) =>
				(record.kind === "lens"
					? lensFindings(record.payload as LensPayload | LensPayloadV3)
					: (record.payload as CheckPayload).sightings) as StoredFinding[],
		);
}

// `round`'s sightings of the finding `key` that its account counts, as the verdict and the host's `selected` count
// them. A run the account leaves out, such as an escalated lens's quick run, cites no region. Every sighting counts
// when `round` names no account of its own, which tests the dismissal against more and never lets it hold where the
// host's would not.
function countedOf(set: RecordSet, round: SharedRecord, key: string): StoredFinding[] {
	const account = ownAccount(set, round);
	const counts = selected(account === undefined ? undefined : producersOf(account));
	return sightingsOf(set, round).filter(
		(sighting) =>
			sighting.properties.id === key &&
			counts(`${sighting.properties.source.check}@${sighting.properties.source.version ?? ""}`, sighting),
	);
}

// `round`'s account when it names its resolution policy and counts exactly the other records `round` reads, under the
// key those decide.
function ownAccount(
	set: RecordSet,
	round: SharedRecord,
): AccountPayloadV4 | AccountPayload | AccountPayloadV2 | undefined {
	const record = set.account(round);
	if (record === undefined || (record.payload as { v: number }).v === 1) return undefined;
	const account = record.payload as AccountPayloadV4 | AccountPayload | AccountPayloadV2;
	const ids = round
		.manifest()!
		.read.filter((entry) => entry.kind !== "account")
		.map((entry) => entry.id)
		.sort();
	return record.key === accountKey(round.revision ?? null, account) && account.records.join() === ids.join()
		? account
		: undefined;
}

// `round` as one that names a basis, or `undefined` when it names none. Every account it names is read, so a round that
// names two, one with a basis, cannot pass as naming none.
function basisRound(set: RecordSet, round: SharedRecord): BasisRound | undefined {
	const ids = new Set(round.manifest()!.read.map((entry) => entry.id));
	const named = set.records().filter((record) => ids.has(record.id));
	if (!named.some(({ payload }) => (payload as Partial<AccountPayloadV4>).basis)) return undefined;
	return {
		id: round.id,
		account: ownAccount(set, round) as AccountPayloadV4 | undefined,
		named: [round, ...named].map((record) => record.toJSON()),
	};
}

function producersOf(account: AccountPayloadV4 | AccountPayload | AccountPayloadV2): Producer[] {
	return account.producers.map(({ check, version, ids }) => ({
		check,
		...(version === null ? {} : { version }),
		...(ids === null ? {} : { ids }),
	}));
}

// The standing dismissals of each finding, in ID order, so of two made at one time the greater ID stands.
function byFinding(dismissals: readonly SharedDismissalRecord[]): Map<string, SharedDismissal[]> {
	const standing = new Map<string, SharedDismissal[]>();
	for (const { finding, record: _, revision: __, supersedes: ___, ...shared } of dismissals)
		standing.set(finding, [...(standing.get(finding) ?? []), shared]);
	return standing;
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
