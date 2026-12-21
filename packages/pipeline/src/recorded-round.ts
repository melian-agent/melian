import {
	type AccountPayload,
	type AccountPayloadV2,
	type AccountPayloadV4,
	Adjudication,
	type ChangedFile,
	type CheckPayload,
	type CheckRecord,
	type ConfigFor,
	type DismissalPayload,
	type Finding,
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
	reviewPayloads,
	SharedRecord,
	type StoredFinding,
	scrutinyLevels,
	type TierAccount,
	type Verdict,
	type VerificationPayload,
	type VerificationPayloadV4,
} from "@melian-agent/core";
import { configsFor } from "./configurations.ts";
import type { CoverageAnswer } from "./coverage-reader.ts";
import {
	mergeSightings,
	type Producer,
	type SharedDismissal,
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
			// The round record, its account and every record it names, as the store held them.
			readonly named: readonly RecordEnvelope[];
	  }
	| { readonly refused: string };

type Decided = Exclude<Pieces, { readonly refused: string }>;

// A dismissal record with every sighting of its finding in the rounds since it, all at the revision it was made at, or
// the round since it that reviewed another revision and so ended it.
type PendingDismissal =
	| { readonly dismissal: SharedDismissalRecord; readonly sightings: readonly StoredFinding[] }
	| { readonly ended: EndedDismissal };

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
		const dismissals: SharedDismissalRecord[] = [];
		const ended: EndedDismissal[] = [];
		for (const pending of pieces.dismissals)
			if ("ended" in pending) ended.push(pending.ended);
			else if (sharedDismissalHolds(pending.dismissal, pending.sightings, hunks)) dismissals.push(pending.dismissal);
		// A finding another dismissal holds at this revision is not live, so no dismissal of it reads as ended.
		const held = new Set(dismissals.map(({ finding }) => finding));
		const live = ended.filter(({ finding }) => !held.has(finding));
		return { revision: asked, sightings: pieces.sightings, hunks, dismissals, ended: live };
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
		const refuse = (reason: string, basis: string | null = null): RecordedRead => ({
			verdict: notReviewed(this.id, reason, context),
			at,
			basis,
			dismissals: [],
		});
		if ("refused" in contents) return refuse(contents.refused);
		// `contents` refuses whatever the pieces refuse.
		const pieces = this.#pieces as Decided;
		const basis = "basis" in pieces.account ? pieces.account.basis : null;
		let { tier, policy } = context;
		let covered: readonly string[] = [];
		let carried: Carried = { sightings: [], claims: [], producers: [] };
		let read: string | null = null;
		if (basis !== null) {
			// A list of a directory store's records is the writer's word alone, which backs nothing after its review.
			if (!("git" in basis.store))
				return refuse("names a basis that lists a directory store's records, which no later reader trusts");
			const commit = basis.store.git;
			read = commit;
			const { state } = context;
			if (state === undefined)
				return refuse(`names melian/state ${commit} as its basis, and was read from no melian/state`, commit);
			const held = await state.at(commit);
			if (held === undefined)
				return refuse(
					`names melian/state ${commit} as its basis, which is not the tip ${state.tip} or an ancestor of it`,
					commit,
				);
			// The policy the basis names decides the round, and the one that applies as it is read does not, by the
			// maintainer's ruling "805 basis policy decides". Whether that commit must be on the policy source's history waits
			// on his answer, so nothing here tests it yet.
			policy = { kind: "revision", commit: basis.policy };
			tier = await state.tier(basis.policy);
			const lenses = tier.checks
				.filter((name) => name.startsWith("lens."))
				.map((name) => name.slice("lens.".length));
			covered = (await state.answer(basis.policy, held)).covered(lenses);
			const skipped = new Set(
				pieces.account.filled.filter((each) => "cause" in each && each.cause === "covered").map(({ name }) => name),
			);
			const ran = pieces.named.find(
				(each) => each.kind === "lens" && skipped.has(`lens.${(each.payload as LensPayload).name}`),
			);
			if (ran !== undefined)
				return refuse(
					`holds a record of lens.${(ran.payload as LensPayload).name}, which it skips as covered`,
					commit,
				);
			const answer = await state.answer(basis.policy, [...held, ...pieces.named]);
			const own = new Set(pieces.named.map((record) => SharedRecord.parseEnvelope(record).id));
			const unread = answerGap(answer, own);
			if (unread !== undefined) return refuse(`at its basis ${commit} ${unread}`, commit);
			carried = carriedFrom(answer, [...held, ...pieces.named], pieces, own);
		}
		const own: Producer[] = pieces.account.producers.map(({ check, version, ids }) => ({
			check,
			...(version === null ? {} : { version }),
			...(ids === null ? {} : { ids }),
		}));
		const findings = mergeSightings(
			[...contents.sightings, ...carried.sightings],
			[...pieces.claims, ...carried.claims],
			[...own, ...carried.producers],
			byFinding(contents.dismissals),
			contents.hunks,
		);
		const verdict = await this.#decide(
			pieces,
			findings,
			{ ...context, tier, ...(policy === undefined ? {} : { policy }) },
			covered,
		);
		const applied = contents.dismissals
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
		return { verdict, at, basis: read, dismissals: applied };
	}

	async #decide(
		pieces: Decided,
		findings: Finding[],
		context: RecordedRoundContext,
		covered: readonly string[],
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
		return new Adjudication({
			findings,
			manifest: pieces.account.checks,
			checks: pieces.checks,
			config: policies,
			allowSkip: context.tier.allowSkip(pieces.facts, covered),
			// A finding the host asked its verifier about owes a judgement whatever its level, and the round is not reviewed
			// without one. Any other report is capped at advisory only when its lens ran only at levels that do not verify,
			// so a live finding the host's dismissal kept from the verifier blocks here as it would on the host.
			verificationRan: (_, defect) => defect.reportIds().some((id) => pieces.asked.has(id)),
			unverifiedLevel: (report, defect) =>
				!defect.reportIds().some((id) => pieces.asked.has(id)) && unverifiedAt(verifies, report),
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
	const account = accountRecord.payload as AccountPayloadV4 | AccountPayload | AccountPayloadV2;
	const named = round.manifest()!.read.filter((entry) => entry.kind !== "account");
	const ids = named.map((entry) => entry.id).sort();
	if (accountRecord.key !== accountKey(round.revision ?? null, account) || account.records.join() !== ids.join())
		return { refused: "names an account of other records than its own" };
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
		named: [round, accountRecord, ...named.map((entry) => byId.get(entry.id)!)].map((record) => record.toJSON()),
	};
}

// The sightings a round's verdict counts beyond its own: those that stand at its basis, with the claims that judge them.
type Carried = {
	readonly sightings: readonly StoredFinding[];
	readonly claims: readonly VerificationClaim[];
	readonly producers: readonly Producer[];
};

// Why an answer at a round's basis leaves the round undecided, or `undefined`: a row still owed, a head with no merge
// base, or a finding with an earlier round's sighting nothing closes, by the owed-only round decision's host verdict.
// The round's own sightings are judged by its own adjudication, as a round with no basis is.
function answerGap(answer: CoverageAnswer, own: ReadonlySet<string>): string | undefined {
	if (answer.mergeBases === "none") return "shares no merge base with its base";
	const owed = answer.rows.find((row) => row.owed);
	if (owed !== undefined) return `still owes ${owed.key} to lens.${owed.lens} (${owed.reasons.join(", ")})`;
	for (const finding of answer.findings) {
		const earlier = finding.open.filter((record) => !own.has(record));
		if (earlier.length > 0) return `leaves finding ${finding.id} undecided while ${earlier.join(", ")} stays open`;
	}
	return undefined;
}

// Each sighting the answer holds standing that the round did not make, as its lens record holds it, and the claims of
// the verification records that judge it. A finding the round sighted itself by the same producer keeps the round's
// sighting; of two earlier sightings by one producer the lower record ID stands, whatever order the records arrived in.
function carriedFrom(
	answer: CoverageAnswer,
	records: readonly RecordEnvelope[],
	pieces: Decided,
	own: ReadonlySet<string>,
): Carried {
	const byId = new Map(records.map((record) => [SharedRecord.parseEnvelope(record).id, record]));
	const key = (id: string, source: FindingSource) => `${id} ${source.check}@${source.version ?? ""}`;
	const taken = new Set(pieces.sightings.map(({ properties }) => key(properties.id, properties.source)));
	const sightings: StoredFinding[] = [];
	const claims: VerificationClaim[] = [];
	const producers = new Map<string, Producer>();
	for (const finding of answer.findings) {
		if (!finding.standing) continue;
		for (const id of [...finding.sightings].sort()) {
			const record = byId.get(id);
			if (record === undefined || own.has(id) || record.kind !== "lens") continue;
			for (const sighting of lensFindings(record.payload as LensPayload | LensPayloadV3) as StoredFinding[]) {
				const { properties } = sighting;
				if (properties.id !== finding.id || taken.has(key(properties.id, properties.source))) continue;
				taken.add(key(properties.id, properties.source));
				sightings.push(sighting);
				const { check, version } = properties.source;
				producers.set(`${check}@${version ?? ""}`, { check, ...(version === undefined ? {} : { version }) });
			}
		}
		for (const id of [...finding.verified, ...finding.refuted].sort()) {
			const record = byId.get(id);
			if (record === undefined || own.has(id) || record.kind !== "verification") continue;
			const judged = (record.payload as VerificationPayload | VerificationPayloadV4)
				.claims as unknown as VerificationClaim[];
			claims.push(
				...judged.filter(
					(claim) =>
						claim.id === finding.id &&
						sightings.some(
							({ properties }) => key(properties.id, properties.source) === key(claim.id, claim.source),
						) &&
						!claims.some((each) => key(each.id, each.source) === key(claim.id, claim.source)),
				),
			);
		}
	}
	return { sightings, claims, producers: [...producers.values()] };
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
			if (frontier === undefined) return [];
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
				...("kind" in judged ? { kind: judged.kind } : {}),
				// A version 2 payload writes `null` for no mitigating files, and version 1 has no field.
				...(judged.mitigatedBy ? { mitigatedBy: judged.mitigatedBy } : {}),
				trigger,
			};
			const sightings = since
				.flatMap((each) => sightingsOf(set, each))
				.filter(({ properties }) => properties.id === key);
			return [{ dismissal, sightings }];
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
