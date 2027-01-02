import { createHash } from "node:crypto";
import {
	type Cause,
	type DismissalKind,
	dismissalReason,
	type FileEntries,
	Finding,
	type FindingDismissal,
	FindingError,
	type FindingProperties,
	type FindingSource,
	type FindingStatus,
	type FindingTrigger,
	injectionAttemptRuleId,
	type PastDismissal,
	type ProvingHunk,
	type Severity,
	type StoredFinding,
	snippetHash,
	stricter,
	trustFloorChecks,
	trustFloorProtects,
	type Verification,
	VerificationRecord,
} from "@melian-agent/core";
import { CarriedVerdicts } from "./carried.ts";
import { DismissedFindings } from "./dismissed-code.ts";
import { type Context, type ConversationId, type DocumentReader, defineDoc, type Harness, type Tx } from "./harness.ts";

// Type aliases, not interfaces: a document's value must satisfy Pi's JsonObject, which an interface never does.

// A dismissal that no longer stands, kept so the reason is not lost: a later revision reopened it, or a later
// dismissal replaced it. An entry from before re-dismissal kept history names only the revision that
// reopened it.
type StoredPastDismissal = {
	dismissedBy: string;
	dismissedReason: string;
	dismissedAt: string;
	dismissedKind?: DismissalKind;
	dismissedMitigatedBy?: string[];
	reopenedRevision?: string;
	replacedAt?: string;
};

// A hunk that proves an affected finding's cause, as core's `ProvingHunk`.
type StoredProvingHunk = { file: string; hash: string };

// `proof` is the union of the hunks every affected sighting since the lifecycle last reopened has proved, less any
// changed since; absent from a record stored before Melian kept it, and from one never sighted as affected.
type FindingLifecycle = {
	status: FindingStatus;
	dismissedBy?: string;
	dismissedReason?: string;
	dismissedAt?: string;
	dismissedTrigger?: { hash: string; proof: StoredProvingHunk[] };
	// The severity the verdict showed when the dismissal was made; absent from one made before Melian kept it, which
	// therefore never carries to a restatement.
	dismissedSeverity?: Severity;
	// The finding as the dismissed revision showed it, kept beside the severity. Inheritance reads the root's claim and
	// region from it alone, so neither a later sighting nor a rerun that replaces this one moves what was dismissed.
	// `run` is the request key the check run that wrote the sighting stamped on its check, when one stood then.
	dismissedSighting?: { revision: string; sighting: ProducerFinding; run?: string };
	// Why the finding was dismissed, and the files that mitigate it when other code handles it; absent from a dismissal
	// made before Melian asked, which therefore writes a version 1 record.
	dismissedKind?: DismissalKind;
	dismissedMitigatedBy?: string[];
	// The tree entries, at the dismissed revision's base and head, of the files its sighting cites and of those that
	// mitigate it, which a reader compares with a later revision's to tell whether the dismissal still holds.
	dismissedCited?: FileEntries[];
	dismissedMitigating?: FileEntries[];
	firstSeenRevision: string;
	lastSeenRevision: string;
	history: StoredPastDismissal[];
	proof?: StoredProvingHunk[];
};

/** Who dismissed a finding, why, and when, as an ISO 8601 timestamp the caller supplies so a replay writes the same. */
export type Dismissal = FindingDismissal;

// Status and dismissals are Melian's lifecycle, never a producer's, so a sighting stores none of them.
export type StoredSighting = ProducerFinding;
type ProducerFinding = Omit<StoredFinding, "properties"> & {
	properties: Omit<FindingProperties, "status" | "reportedBy" | "dismissal" | "pastDismissals">;
};

// Sightings are keyed by revision, `Revision.key` of a base and head, then by producer, a lens's check and version. Only
// the same producer at the same revision ever rewrites a sighting, so two lenses or two pushes never race for one record.
type FindingRecord = {
	lifecycle: FindingLifecycle;
	sightings: Record<string, Record<string, ProducerFinding>>;
	verifications?: Record<string, Record<string, Record<string, Verification>>>;
};

// `revisions` lists the revisions reviewed, oldest first, so a resumed review of an old one cannot move a lifecycle back.
// `versions` counts, per revision, the writes that could change what a read of it returns: a sighting there, or a
// lifecycle change of a finding sighted there. Adjudication's input carries it, so a dismissal decides afresh.
// A restatement's link to a root: a finding at one revision inherits the root's dismissal, or names it as a likely
// match. It holds while the root's dismissal is the one `dismissal` identifies, by `identityOf`.
type StoredInheritance = { from: string; kind: "inherited" | "proposed"; dismissal: string };

// `inherited` holds, per revision, each restatement's link, which every review round replaces whole.
// `checkRuns` holds, per revision and check, the stamp of the check task whose terminal commit wrote every sighting the
// check has there. Any write that changes those sightings deletes it in the same commit, and only that commit writes it,
// so a stamp never outlives the sightings it vouches for.
/** The check task whose terminal commit wrote a check's sightings, and the full key of the request its run answered. */
export type CheckStamp = { request: string; task: number };

export type FindingsState = {
	revisions: string[];
	items: Record<string, FindingRecord>;
	versions: Record<string, number>;
	inherited?: Record<string, Record<string, StoredInheritance>>;
	checkRuns?: Record<string, Record<string, CheckStamp>>;
};

// Version 15 lets a dismissal hold why it was made, the files that mitigate it, and the tree entries of the files it
// rests on. A version 14 document holds none and reads unchanged; an older Melian refuses version 15, so it never
// replaces such a dismissal with one that drops them.
// Version 14 lets a probing run's planner sight a finding under its own source, `<version>@<level>@planner`. A version 13
// document holds no such sighting and reads unchanged; an older Melian refuses version 14, since it reads only the run's
// own source and would leave a finding only the planner reported out of its verdict.
// Version 13 lets a verification record hold the choice of severity its report stated. A version 12 record holds none,
// reads unchanged, and counts as one that stated no choice; an older Melian refuses version 13, so it never reads a
// record whose choice it would ignore.
// Version 12 lets a revision hold, per check, the check task that wrote its sightings and its request key, and a dismissal
// hold the key that stood for its sighting. A version 11 document holds neither and reads unchanged; an older Melian
// refuses version 12, so it never writes a sighting under a stamp it would leave standing.
// Version 11 lets a dismissal record the severity and sighting it was made at. It lets a revision hold its
// restatements' links, each inheriting a dismissal or naming one as a likely match. A version 10 document holds
// neither and reads unchanged.
// Version 10 permits each merged claim to retain its reported severity. Version 9 ties dismissals to their accepted
// trigger and proof; version 8 dismissals keep their former reopen rules.
// Version 8 lets a guardrail sighting name the configured rules it matched, or its notice class, outside its ID; a
// version 7 sighting names neither, reads unchanged, and resolves under its whole guardrail.
// Version 7 lets a verification record hold the verifier's answers, the evidence read back, and a lowered severity; a
// version 6 record has none and reads unchanged. Version 6 added the optional per-sighting verification
// records. Version 5 made evidence a list of locations; a sighting stored before reads with its one location as a cause.
export const FindingsDocument = defineDoc<FindingsState>({
	kind: "melian.findings",
	version: 15,
	scope: "conversation",
	history: "rewindable",
	fork: "asOf",
	initial: () => ({ revisions: [], items: {}, versions: {} }),
	migrate: (value, from) => {
		if (from >= 8) return value as FindingsState;
		if (from < 4)
			throw new Error(`the findings document needs migrating from version ${from}, which Melian cannot do`);
		const state = value as FindingsState;
		const items = Object.fromEntries(
			Object.entries(state.items).map(([id, record]) => {
				const sightings = Object.fromEntries(
					Object.entries(record.sightings).map(([revision, byProducer]) => [
						revision,
						Object.fromEntries(
							Object.entries(byProducer).map(([producer, sighting]) => [producer, Finding.upgrade(sighting)]),
						),
					]),
				);
				return [id, { ...record, sightings }];
			}),
		);
		return { ...state, items };
	},
});

export function producerKey(source: FindingSource): string {
	return `${source.check}@${source.version ?? ""}`;
}

// Deletes the stamp `check` holds at `revision`, in the commit of any write that changes its sightings there.
function unstamp(state: FindingsState, revision: string, check: string): void {
	const stamps = state.checkRuns?.[revision];
	if (stamps?.[check] === undefined) return;
	delete stamps[check];
	if (Object.keys(stamps).length === 0) delete state.checkRuns![revision];
}

/** The stamp of the check task whose terminal commit wrote every sighting `check` has at `revision`, if one stands. */
export function stampOf(state: FindingsState | undefined, revision: string, check: string): CheckStamp | undefined {
	return state?.checkRuns?.[revision]?.[check];
}

// Whether `source` has sighted finding `id` at `revision`.
export function hasSighting(state: FindingsState, id: string, revision: string, source: FindingSource): boolean {
	return state.items[id]?.sightings[revision]?.[producerKey(source)] !== undefined;
}

// A finding as one producer sighted it, as much as escalation reads.
export type SightedFinding = {
	readonly id: string;
	readonly ruleId: string;
	readonly severity: Severity;
	readonly path: string;
	readonly line: number;
	readonly endLine: number;
	readonly message: string;
};

// Each finding any of `sources` has sighted at `revision`, once, in ID order, as the strictest of them reported it, so a
// probing run's planner and prober read as one run.
export function sightedBy(state: FindingsState, revision: string, sources: readonly FindingSource[]): SightedFinding[] {
	const keys = sources.map(producerKey);
	return Object.keys(state.items)
		.sort()
		.flatMap((id) => {
			const sighting = keys
				.map((key) => state.items[id]!.sightings[revision]?.[key])
				.filter((each) => each !== undefined)
				.reduce<ProducerFinding | undefined>(
					(strictest, each) =>
						strictest === undefined ||
						stricter(each.properties.severity, strictest.properties.severity) !== strictest.properties.severity
							? each
							: strictest,
					undefined,
				);
			if (sighting === undefined) return [];
			const { severity, path } = sighting.properties;
			const region = sighting.locations[0]?.physicalLocation.region;
			const line = region?.startLine ?? 1;
			const endLine = region?.endLine ?? line;
			return [{ id, ruleId: sighting.ruleId, severity, path, line, endLine, message: sighting.message.text }];
		});
}

// Each finding `source` reported at `revision`, in ID order, as it reported it: the lifecycle's status stays out, so a dismissal never changes a shared record's bytes.
export function producerSightings(state: FindingsState, revision: string, source: FindingSource): StoredFinding[] {
	const key = producerKey(source);
	return sightingsWhere(state, revision, (producer) => producer === key);
}

// As `producerSightings`, of every version of `check`.
export function checkSightings(state: FindingsState, revision: string, check: string): StoredFinding[] {
	return sightingsWhere(state, revision, (_, sighting) => sighting.properties.source.check === check);
}

function sightingsWhere(
	state: FindingsState,
	revision: string,
	wanted: (key: string, sighting: ProducerFinding) => boolean,
): StoredFinding[] {
	return Object.keys(state.items)
		.sort()
		.flatMap((id) =>
			Object.entries(state.items[id]!.sightings[revision] ?? {}).flatMap(([key, sighting]) => {
				if (!wanted(key, sighting)) return [];
				const copy = JSON.parse(JSON.stringify(sighting)) as ProducerFinding;
				return [{ ...copy, properties: { ...copy.properties, status: "new" as const } }];
			}),
		);
}

// Every sighting of finding `id` at `revision` that `counts` takes, each as `producerSightings` reads one.
export function sightingsOf(
	state: FindingsState | undefined,
	revision: string,
	id: string,
	counts: ReturnType<typeof selected>,
): StoredFinding[] {
	return Object.entries(state?.items[id]?.sightings[revision] ?? {})
		.filter(([key, sighting]) => counts(key, sighting))
		.map(([, sighting]) => {
			const { properties, ...rest } = JSON.parse(JSON.stringify(sighting)) as ProducerFinding;
			return { ...rest, properties: { ...properties, status: "new" } };
		});
}

// How many findings any of `sources` has sighted at `revision`, each once, so a probing run's planner and prober share
// one budget.
export function sightingCount(state: FindingsState, revision: string, sources: readonly FindingSource[]): number {
	const keys = sources.map(producerKey);
	return Object.values(state.items).filter((record) =>
		keys.some((key) => record.sightings[revision]?.[key] !== undefined),
	).length;
}

export const severityRank: Readonly<Record<Severity, number>> = { P0: 0, P1: 1, P2: 2, P3: 3, nit: 4 };

function compareText(a: string, b: string): number {
	return a < b ? -1 : a > b ? 1 : 0;
}

function compareSources(a: FindingSource, b: FindingSource): number {
	return compareText(a.check, b.check) || compareText(a.version ?? "", b.version ?? "");
}

// The highest severity wins, after any lowering a verifier's record applied, and a tie goes to the producer whose name
// sorts first, so every reader merges alike. A probing run's own source, `<version>@<level>`, sorts before its
// planner's, `<version>@<level>@planner`, so at a tie the prober speaks, by the maintainer's ruling of 2026-12-05 on
// issue #713. The winner names the highest severity any producer reported as its original when that differs. The
// winner keeps its own claim and takes the strongest cause any sighting gave, with the cause locations that prove it,
// and every other sighting's claim, so a P1 whose cause location overlaps the change, beside a P0 whose evidence proves
// nothing, reads as an affected P0 that still carries the P1's scenario and evidence.
function adjudicate(sightings: Readonly<Record<string, ProducerFinding>>, judged = false) {
	// A sighting stores no lifecycle status, and merging claims reads none.
	const refuted = (each: ProducerFinding) =>
		judged && Finding.from({ ...each, properties: { ...each.properties, status: "new" } }).refuted();
	// Judged, a refuted sighting never wins while another stands, so it lends the finding neither its severity nor its
	// prose. As reported, no verdict picks the winner, so a repeat review's candidates are the ones verified.
	const ranked = Object.values(sightings).sort(
		(a, b) =>
			Number(refuted(a)) - Number(refuted(b)) ||
			severityRank[a.properties.severity] - severityRank[b.properties.severity] ||
			compareSources(a.properties.source, b.properties.source),
	);
	const reportedBy = ranked.map((each) => ({ ...each.properties.source })).sort(compareSources);
	const { evidence: _, failureScenario: __, otherClaims: ___, ...properties } = ranked[0]!.properties;
	const members = ranked.map((each) => Finding.from({ ...each, properties: { ...each.properties, status: "new" } }));
	const claims = members[0]!.mergeClaims(members);
	// Every sighting counts, refuted or not: the merge orders by it, and a verdict must not regroup.
	const original = members.map((member) => member.original()).reduce(stricter);
	// The winner is the highest after lowering, so its own original, when it has one, is never above this one.
	const lowered = original === properties.severity ? {} : { originalSeverity: original };
	// The finding sits where the sighting the lenses ranked first put it, so no verdict moves its lines and regroups it.
	const [located] = [...members].sort(
		(a, b) =>
			severityRank[a.original()] - severityRank[b.original()] ||
			compareSources(a.properties.source, b.properties.source),
	);
	const { locations } = located!.toJSON();
	const asked = members.filter((_, index) => !settled(ranked[index]!));
	const answered = (asked.length > 0 ? asked : members).map((member) => member.original()).reduce(stricter);
	const winner = { ...ranked[0]!, locations, properties: { ...properties, ...lowered, ...claims } };
	return { winner, answered, reportedBy };
}

// Whether the verifier refuted a sighting, which holds one claim, and the trust floor does not still put it to a person.
function settled(sighting: ProducerFinding): boolean {
	const report = DismissedFindings.reported(sighting);
	return report.refuted() && !trustFloorProtects(report.properties.source.check, report.ruleId);
}

// Whether a review that selected `producers` counts a sighting, stored under `key`; every sighting when absent.
export function selected(producers: readonly Producer[] | undefined) {
	const wanted =
		producers === undefined
			? undefined
			: new Map(producers.map((source) => [producerKey(source), source.ids] as const));
	return (key: string, sighting: ProducerFinding) => {
		if (wanted === undefined) return true;
		return [key, producerKey({ check: sighting.properties.source.check })].some((producer) => {
			if (!wanted.has(producer)) return false;
			const ids = wanted.get(producer);
			return ids === undefined || ids.includes(sighting.properties.id);
		});
	};
}

/**
 * Where the finding `id` sits at `revision` as grouping reads it, among the sightings of `producers`, the review's
 * selection: the site of the sighting the lenses ranked first, or `undefined` when none sighted it there or it has no
 * snippet.
 */
export function siteAt(
	state: FindingsState,
	id: string,
	revision: string,
	producers?: readonly Producer[],
): string | undefined {
	const counts = selected(producers);
	const sightings = Object.fromEntries(
		Object.entries(state.items[id]?.sightings[revision] ?? {}).filter(([key, sighting]) => counts(key, sighting)),
	);
	if (Object.keys(sightings).length === 0) return undefined;
	const { winner } = adjudicate(sightings);
	return Finding.from({ ...winner, properties: { ...winner.properties, status: "new" } }).site();
}

/**
 * Marks `revision` as the newest the changeset has been reviewed at, moving it last if it was reviewed before. Call it
 * in a commit at the start of a review, before its lenses run, and never when it ends, so a review that started earlier
 * counts as older however late it finishes.
 * `revision` is a {@link Revision.key}, as every revision this module takes is.
 */
export async function recordRevision(tx: Tx, rootConversationId: ConversationId, revision: string): Promise<void> {
	const state = await tx.doc(FindingsDocument, rootConversationId);
	state.revisions = [...state.revisions.filter((each) => each !== revision), revision];
}

// A trigger stored before snippets were cut has no hash, but its snippet is the whole code.
function triggerCode(trigger: FindingTrigger | undefined): string {
	return trigger?.hash ?? snippetHash(trigger?.snippet ?? "");
}

// The hunks an affected sighting proved. One stored before triggers kept a proof names a single hunk by its hash.
function proofOf(cause: Cause, trigger: FindingTrigger | undefined): StoredProvingHunk[] {
	if (cause !== "affected" || trigger === undefined) return [];
	return trigger.proof?.map((hunk) => ({ ...hunk })) ?? [{ file: trigger.file, hash: triggerCode(trigger) }];
}

// The hunks in `proof`, each once, by file then hash, so a union stores the same whatever order it was built in.
function unionOf(proof: readonly StoredProvingHunk[]): StoredProvingHunk[] {
	const byKey = new Map(proof.map((hunk) => [`${hunk.file}\0${hunk.hash}`, hunk]));
	return [...byKey.keys()].sort(compareText).map((key) => ({ ...byKey.get(key)! }));
}

function reopenedAt(lifecycle: FindingLifecycle, revision: string): FindingLifecycle {
	const {
		dismissedBy,
		dismissedReason,
		dismissedAt,
		dismissedTrigger: _,
		dismissedSeverity: __,
		dismissedSighting: ___,
		dismissedKind,
		dismissedMitigatedBy,
		dismissedCited: ____,
		dismissedMitigating: _____,
		...kept
	} = lifecycle;
	return {
		...kept,
		status: "new",
		history: [
			...kept.history,
			{
				dismissedBy: dismissedBy ?? "",
				dismissedReason: dismissedReason ?? "",
				dismissedAt: dismissedAt ?? "",
				...pastKind(dismissedKind, dismissedMitigatedBy),
				reopenedRevision: revision,
			},
		],
	};
}

function dismissalChanged(
	lifecycle: FindingLifecycle,
	properties: ProducerFinding["properties"],
	hunks: readonly ProvingHunk[] | undefined,
): boolean {
	const accepted = lifecycle.dismissedTrigger!;
	const proof = unionOf([...accepted.proof, ...(lifecycle.proof ?? [])]);
	return reopens(accepted.hash, proof, properties.cause, triggerCode(properties.trigger), hunks);
}

// The reopen rule: a sighting of `cause` whose trigger hashes to `trigger`, at a revision of `hunks`, no longer meets
// the trigger `hash` and `proof` a dismissal accepted. It reads the proof, if any, unless the sighting cites a trigger
// of its own, so a sighting that cites fewer locations, or no cause, changes nothing.
export function reopens(
	hash: string,
	proof: readonly ProvingHunk[],
	cause: Cause,
	trigger: string,
	hunks: readonly ProvingHunk[] | undefined,
): boolean {
	return proof.length > 0 && cause !== "introduced"
		? hunks !== undefined &&
				proof.some((each) => !hunks.some((hunk) => hunk.file === each.file && hunk.hash === each.hash))
		: hash !== trigger;
}

// Reopens each dismissal a sighting at `revision`, of the producers `producers` selects, no longer meets: by the trigger
// the dismissal accepted; as `dismissed` read it before this commit, by the code it cites, by the decision that a
// dismissal holds only while the code it cites is untouched; or since it is worse than the finding dismissed. Returns the
// IDs of the dismissed findings `dismissed` did not read, which this commit leaves as they are. When a review of another
// revision started after this one, it reopens nothing and returns that revision as `newer`, since this review's code is
// older than the dismissals that review may have let through.
export async function reopenDismissals(
	tx: Tx,
	root: ConversationId,
	revision: string,
	hunks: readonly ProvingHunk[],
	dismissed: DismissedFindings,
	producers?: readonly Producer[],
): Promise<{ unread: string[]; newer?: string }> {
	const state = await tx.doc(FindingsDocument, root);
	const newest = state.revisions.at(-1);
	if (newest !== undefined && newest !== revision) return { unread: [], newer: newest };
	const wanted = selected(producers);
	const unread: string[] = [];
	for (const [id, record] of Object.entries(state.items)) {
		if (record.lifecycle.status !== "dismissed") continue;
		const judgements = judgedAt(record, revision, wanted);
		for (const [key, sighting] of Object.entries(record.sightings[revision] ?? {})) {
			// Any producer's trigger reopens, as upsertFinding does; only the counted producers' cited regions are tested.
			const { lifecycle } = record;
			const report = DismissedFindings.reported(sighting);
			// A dismissal that holds has the sighting it froze.
			const holds = wanted(key, sighting)
				? dismissed.holds(id, lifecycle, report.regions()) &&
					(settled(judgements[key]!) ||
						!report.worseThan(DismissedFindings.reported(lifecycle.dismissedSighting!.sighting)))
				: dismissed.saw(id, lifecycle) || undefined;
			if (holds === undefined) {
				unread.push(id);
				break;
			}
			const accepted = record.lifecycle.dismissedTrigger !== undefined;
			if (!holds || (accepted && dismissalChanged(record.lifecycle, sighting.properties, hunks))) {
				record.lifecycle = {
					...reopenedAt(record.lifecycle, revision),
					proof: unionOf(proofOf(sighting.properties.cause, sighting.properties.trigger)),
				};
				bump(state, affectedBy(state, id, record));
				break;
			}
		}
	}
	return { unread };
}

/**
 * Records a sighting: the finding as its producer, named by `properties.source`, reported it at `revision`. Keeps
 * Melian's lifecycle record for its ID.
 *
 * Findings belong to the changeset's root conversation, never a lens's child conversation, so a fork of the root at any
 * revision carries them. Pass the root's ID, even from a tool running in a lens.
 *
 * A sighting replaces only the same producer's sighting of the same ID at the same revision, so a replay or a
 * correction rewrites its own report and never another producer's or another revision's. The lifecycle starts as `new`
 * when the ID is first seen, and `lastSeenRevision` moves to `revision` unless {@link recordRevision} marked a newer
 * revision. New dismissals compare every sighting with the trigger they accepted, regardless of revision order.
 * Different content becomes `new` and moves the dismissal to `history`. Legacy dismissals retain their last-seen
 * comparison and ignore older revisions. Hashes compare whole content, falling back to normalised snippets.
 *
 * An `affected` finding is tied instead to the hunks that proved its cause: the union of every `trigger.proof` its
 * sightings gave since it last reopened, so a lens citing one more cause adds to the proof rather than replacing it.
 * Sighted again as anything but `introduced`, a dismissed finding with such a proof reopens only when a hunk in it has
 * no hunk of equal content in the same file among `hunks`, the hunks of `revision`, never because the lens cited more
 * or fewer of them. A hunk that changed leaves the proof. `hunks` is required with a sighting that has a proof.
 *
 * Reporting the same finding twice stores the same state, so a tool that calls this is safe to replay. Throws core's
 * `FindingError` for an invalid finding, which aborts the transaction.
 */
export async function upsertFinding(
	tx: Tx,
	rootConversationId: ConversationId,
	finding: Finding,
	revision: string,
	hunks?: readonly ProvingHunk[],
): Promise<void> {
	const valid = Finding.parse(finding).toJSON();
	// A lowering is the verifier's to record and adjudication's to hold, so a producer's own claim of either is dropped.
	const {
		status: _,
		reportedBy: __,
		dismissal: ___,
		pastDismissals: ____,
		originalSeverity: _____,
		resolvedAtOriginal: ______,
		likelyDismissedAs: _______,
		...properties
	} = valid.properties;
	const producer: ProducerFinding = { ...valid, properties };
	const proved = proofOf(properties.cause, properties.trigger);
	if (proved.length > 0 && hunks === undefined) {
		throw new Error(`recording affected finding ${properties.id} needs the hunks of revision ${revision}`);
	}
	const state = await tx.doc(FindingsDocument, rootConversationId);
	if (!state.revisions.includes(revision)) state.revisions.push(revision);
	bump(state, [revision]);
	unstamp(state, revision, properties.source.check);
	const key = producerKey(properties.source);
	const previous = state.items[properties.id];
	if (previous === undefined) {
		const lifecycle: FindingLifecycle = {
			status: "new",
			firstSeenRevision: revision,
			lastSeenRevision: revision,
			history: [],
			...(proved.length === 0 ? {} : { proof: unionOf(proved) }),
		};
		state.items[properties.id] = { lifecycle, sightings: { [revision]: { [key]: producer } } };
		return;
	}
	const sightings = { ...previous.sightings, [revision]: { ...previous.sightings[revision], [key]: producer } };
	const verifications =
		previous.verifications === undefined
			? undefined
			: { ...previous.verifications, [revision]: { ...previous.verifications[revision] } };
	if (verifications?.[revision] !== undefined) delete verifications[revision]![key];
	const verified = verifications === undefined ? {} : { verifications };
	const last = previous.lifecycle.lastSeenRevision;
	const older = state.revisions.indexOf(revision) < state.revisions.indexOf(last);
	if (older && previous.lifecycle.dismissedTrigger === undefined) {
		state.items[properties.id] = { lifecycle: previous.lifecycle, sightings, ...verified };
		return;
	}
	const { dismissedTrigger, ...kept } = previous.lifecycle;
	const lastSeen = previous.sightings[last];
	const stored =
		kept.proof ??
		unionOf(Object.values(lastSeen ?? {}).flatMap((each) => proofOf(each.properties.cause, each.properties.trigger)));
	const standing =
		hunks === undefined
			? stored
			: stored.filter((each) => hunks.some((hunk) => hunk.file === each.file && hunk.hash === each.hash));
	// A lens that cites no proving cause this time makes the finding pre-existing, which is no change to the code.
	const proven = stored.length > 0 && properties.cause !== "introduced";
	const reopened =
		kept.status === "dismissed" &&
		(dismissedTrigger !== undefined
			? dismissalChanged(previous.lifecycle, properties, hunks)
			: lastSeen !== undefined &&
				(proven
					? standing.length < stored.length
					: triggerCode(adjudicate(lastSeen).winner.properties.trigger) !== triggerCode(properties.trigger)));
	if (reopened) bump(state, affectedBy(state, properties.id, { sightings }));
	const lastSeenRevision = older ? last : revision;
	const proof = unionOf([...(reopened ? [] : standing), ...proved]);
	const tied = proof.length > 0 || kept.proof !== undefined ? { proof } : {};
	const lifecycle: FindingLifecycle = {
		...(reopened ? reopenedAt(previous.lifecycle, revision) : previous.lifecycle),
		lastSeenRevision,
		...tied,
	};
	state.items[properties.id] = { lifecycle, sightings, ...verified };
}

/**
 * Makes `findings` the whole of what `check` sights at `revision`, a {@link Revision.key}: removes the check's earlier sightings there, of any
 * version, then upserts each. A finding left with no sighting at any revision is removed too, unless it was dismissed,
 * so its dismissal survives if it returns. Call it in the commit that records the check's outcome, with no findings for
 * a check that failed, so a failed rerun leaves nothing of an earlier run behind. `stamp`, the check task and its run's
 * request key, stamps the check at `revision` last; without it the check's stamp there is deleted.
 */
export async function replaceCheckFindings(
	tx: Tx,
	rootConversationId: ConversationId,
	check: string,
	revision: string,
	findings: readonly Finding[],
	stamp?: CheckStamp,
): Promise<void> {
	const state = await tx.doc(FindingsDocument, rootConversationId);
	unstamp(state, revision, check);
	const reported = new Set(findings.map((finding) => `${finding.id}\0${producerKey(finding.properties.source)}`));
	for (const finding of findings) await upsertFinding(tx, rootConversationId, finding, revision);
	const { items } = state;
	let removed = false;
	for (const [id, record] of Object.entries(items)) {
		const atRevision = record.sightings[revision];
		if (atRevision === undefined) continue;
		const left = Object.fromEntries(
			Object.entries(atRevision).filter(
				([key, sighting]) => sighting.properties.source.check !== check || reported.has(`${id}\0${key}`),
			),
		);
		if (Object.keys(left).length === Object.keys(atRevision).length) continue;
		removed = true;
		const sightings = { ...record.sightings, [revision]: left };
		if (Object.keys(left).length === 0) delete sightings[revision];
		if (Object.keys(sightings).length === 0 && record.lifecycle.status !== "dismissed") delete items[id];
		else items[id] = { ...record, sightings };
	}
	if (removed) bump(state, [revision]);
	if (stamp !== undefined) {
		state.checkRuns ??= {};
		state.checkRuns[revision] = {
			...state.checkRuns[revision],
			[check]: { request: stamp.request, task: stamp.task },
		};
	}
}

/**
 * Marks a finding dismissed, and returns the dismissal it replaced, if it was dismissed already. A replaced dismissal
 * moves to the finding's history, so its reason is not lost; the same dismisser giving the same reason again changes
 * nothing when the accepted content also matches. The reason is stored without surrounding whitespace.
 * `revision` selects the accepted trigger, defaulting to the last sighting for direct callers, from the sightings of
 * `producers`, the dismissed verdict's selection, or of every producer when absent.
 * A dismissal with a `kind` that keeps its sighting, given `severity`, also keeps the tree entries `entries` gives for
 * each file the sighting cites and each file in `mitigatedBy`.
 * Throws core's `FindingError`: `unknownFinding` if no finding has the ID, and `invalidDismissal` for a blank `by` or
 * `at`, a reason core's `dismissalReason` refuses, `mitigatedBy` given unless the kind is `mitigated-elsewhere` or
 * missing when it is, or a kind given with a sighting and no `entries`.
 */
export async function dismissFinding(
	tx: Tx,
	rootConversationId: ConversationId,
	id: string,
	{ by, reason, at, kind, mitigatedBy }: Dismissal,
	revision?: string,
	severity?: Severity,
	producers?: readonly Producer[],
	entries?: (path: string) => FileEntries,
): Promise<Dismissal | undefined> {
	const why = dismissalReason(reason);
	if ((kind === "mitigated-elsewhere") !== (mitigatedBy !== undefined && mitigatedBy.length > 0)) {
		throw new FindingError(
			"invalidDismissal",
			"a dismissal names the files that mitigate its finding if and only if it was dismissed as mitigated elsewhere",
			{ path: "/properties/dismissal/mitigatedBy" },
		);
	}
	if (kind !== undefined && severity !== undefined && entries === undefined) {
		throw new FindingError("invalidDismissal", "a dismissal with a kind needs the entries of the files it rests on", {
			path: "/properties/dismissal/kind",
		});
	}
	for (const [field, value] of [
		["by", by],
		["at", at],
	] as const) {
		if (value.trim() === "") {
			throw new FindingError("invalidDismissal", `a dismissal needs ${field === "by" ? "a dismisser" : "a time"}`, {
				path: `/properties/dismissal/${field}`,
			});
		}
	}
	const state = await tx.doc(FindingsDocument, rootConversationId);
	const { items } = state;
	const record = items[id];
	if (record === undefined) {
		throw new FindingError("unknownFinding", `no finding has ID ${id}`, { path: "/properties/id" });
	}
	const { status, dismissedBy, dismissedReason, dismissedAt, history } = record.lifecycle;
	const accepting = revision ?? record.lifecycle.lastSeenRevision;
	// Only the sightings of the producers the dismissed verdict selected, judged as it read them, so the root is the claim
	// it showed: a dropped lens's sighting, or a refuted claim beside one that stands, was never shown.
	const atRevision = judgedAt(record, accepting, selected(producers));
	const { winner, answered } = adjudicate(atRevision, true);
	const trigger = winner.properties.trigger;
	// Only a static check's dismissal is shared by its stamp, so no other check's run is part of the dismissal.
	const { check } = winner.properties.source;
	const run = check.startsWith("static.") ? stampOf(state, accepting, check)?.request : undefined;
	const shown =
		severity === undefined
			? {}
			: {
					dismissedSeverity: severity,
					dismissedSighting: {
						revision: accepting,
						// A commit's document view refuses structuredClone, so the copy goes through JSON.
						// A report the verifier settled was never put to the person, so it does not raise what they answered.
						sighting: JSON.parse(
							JSON.stringify({ ...winner, properties: { ...winner.properties, originalSeverity: answered } }),
						) as ProducerFinding,
						...(run === undefined ? {} : { run }),
					},
				};
	const proof = unionOf([
		...(record.lifecycle.proof ?? []),
		...Object.values(atRevision).flatMap((each) => proofOf(each.properties.cause, each.properties.trigger)),
	]);
	const dismissedTrigger = { hash: triggerCode(trigger), proof };
	const mitigating = [...new Set(mitigatedBy)].sort();
	const kinded =
		kind === undefined
			? {}
			: {
					dismissedKind: kind,
					...(mitigating.length === 0 ? {} : { dismissedMitigatedBy: mitigating }),
					...(severity === undefined || entries === undefined
						? {}
						: {
								dismissedCited: Finding.from({
									...winner,
									properties: { ...winner.properties, status: "new" },
								} as StoredFinding)
									.cited()
									.map(entries),
								dismissedMitigating: mitigating.map(entries),
							}),
				};
	// Repeating the same dismissal of the same content at the same revision under the same run changes nothing, so the
	// severity it was made at stands. A new run is taken, since the run is what proves a static sighting, and so is a new
	// revision, since a shared dismissal holds only at the revision its sighting names.
	if (
		status === "dismissed" &&
		dismissedBy === by &&
		dismissedReason === why &&
		JSON.stringify(record.lifecycle.dismissedTrigger) === JSON.stringify(dismissedTrigger) &&
		JSON.stringify(kindOf(record.lifecycle)) === JSON.stringify(kinded) &&
		(severity === undefined ||
			(record.lifecycle.dismissedSighting?.run === run &&
				(record.lifecycle.dismissedSighting?.revision ?? accepting) === accepting))
	)
		return undefined;
	const replaced =
		status === "dismissed"
			? { by: dismissedBy ?? "", reason: dismissedReason ?? "", at: dismissedAt ?? "" }
			: undefined;
	const {
		dismissedSeverity: _,
		dismissedSighting: __,
		dismissedKind: ___,
		dismissedMitigatedBy: ____,
		dismissedCited: _____,
		dismissedMitigating: ______,
		...previous
	} = record.lifecycle;
	const lifecycle: FindingLifecycle = {
		...previous,
		dismissedTrigger,
		...shown,
		...kinded,
		proof,
		status: "dismissed",
		dismissedBy: by,
		dismissedReason: why,
		dismissedAt: at,
		history:
			replaced === undefined
				? history
				: [
						...history,
						{
							dismissedBy: replaced.by,
							dismissedReason: replaced.reason,
							dismissedAt: replaced.at,
							...pastKind(record.lifecycle.dismissedKind, record.lifecycle.dismissedMitigatedBy),
							replacedAt: at,
						},
					],
	};
	items[id] = { ...record, lifecycle };
	bump(state, affectedBy(state, id, record));
	return replaced;
}

// The kind and mitigating files a dismissal that no longer stands keeps in its history.
function pastKind(kind: DismissalKind | undefined, mitigatedBy: string[] | undefined): Partial<StoredPastDismissal> {
	return {
		...(kind === undefined ? {} : { dismissedKind: kind }),
		...(mitigatedBy === undefined ? {} : { dismissedMitigatedBy: [...mitigatedBy] }),
	};
}

// The fields a dismissal's kind adds to its lifecycle, in the order `dismissFinding` writes them.
function kindOf({
	dismissedKind,
	dismissedMitigatedBy,
	dismissedCited,
	dismissedMitigating,
}: FindingLifecycle): Partial<FindingLifecycle> {
	return {
		...(dismissedKind === undefined ? {} : { dismissedKind }),
		...(dismissedMitigatedBy === undefined ? {} : { dismissedMitigatedBy }),
		...(dismissedCited === undefined ? {} : { dismissedCited, dismissedMitigating }),
	};
}

// Drops every sighting `sources` made at `revision`, in the commit that starts their replacement run, so a verdict reads
// only the run the review index names. Lifecycle records stay, so a dismissal survives the rerun of a finding.
export async function clearSightings(
	tx: Tx,
	rootConversationId: ConversationId,
	revision: string,
	sources: readonly FindingSource[],
): Promise<void> {
	const state = await tx.doc(FindingsDocument, rootConversationId);
	for (const { check } of sources) unstamp(state, revision, check);
	const keys = new Set(sources.map(producerKey));
	let cleared = false;
	for (const [id, record] of Object.entries(state.items)) {
		const atRevision = record.sightings[revision];
		if (atRevision === undefined || !Object.keys(atRevision).some((key) => keys.has(key))) continue;
		const kept = Object.fromEntries(Object.entries(atRevision).filter(([key]) => !keys.has(key)));
		const sightings = { ...record.sightings, [revision]: kept };
		if (Object.keys(kept).length === 0) delete sightings[revision];
		const verifications = {
			...record.verifications,
			[revision]: Object.fromEntries(
				Object.entries(record.verifications?.[revision] ?? {}).filter(([key]) => !keys.has(key)),
			),
		};
		state.items[id] = { ...record, sightings, ...(record.verifications === undefined ? {} : { verifications }) };
		cleared = true;
	}
	if (cleared) bump(state, [revision]);
}

// The revisions a lifecycle change of finding `id` changes a read of: those that sighted it, and those whose
// restatements it is the root of, which lapse or return with it.
function affectedBy(state: FindingsState, id: string, record: Pick<FindingRecord, "sightings">): string[] {
	const inheritors = Object.entries(state.inherited ?? {})
		.filter(([, links]) => Object.values(links).some((link) => link.from === id))
		.map(([revision]) => revision);
	return [...new Set([...Object.keys(record.sightings), ...inheritors])];
}

// Says that what a read of each of `revisions` gives has changed, so a verdict decided before is out of date.
export function bump(state: FindingsState, revisions: readonly string[]): void {
	state.versions = {
		...state.versions,
		...Object.fromEntries(revisions.map((revision) => [revision, (state.versions[revision] ?? 0) + 1])),
	};
}

// How many writes have changed what a read of `revision` returns, so a repeat review can tell a finished adjudication
// that read the same findings from one that read older ones.
export async function findingsVersion(
	reader: Pick<Harness, "snapshot">,
	rootConversationId: ConversationId,
	revision: string,
	context: Context,
): Promise<number> {
	return (await reader.snapshot(FindingsDocument, rootConversationId, context))?.versions[revision] ?? 0;
}

// The lifecycle's dismissal, while it stands, and the dismissals before it, as a finding carries them.
function dismissalsOf(lifecycle: FindingLifecycle): Pick<FindingProperties, "dismissal" | "pastDismissals"> {
	const { status, dismissedBy, dismissedReason, dismissedAt, dismissedKind, dismissedMitigatedBy, history } =
		lifecycle;
	const past = history.map(
		({
			dismissedBy: by,
			dismissedReason: reason,
			dismissedAt: at,
			dismissedKind: kind,
			dismissedMitigatedBy: mitigatedBy,
			reopenedRevision,
			replacedAt,
		}): PastDismissal => ({
			by,
			reason,
			at,
			...(kind === undefined ? {} : { kind }),
			...(mitigatedBy === undefined ? {} : { mitigatedBy: [...mitigatedBy] }),
			...(reopenedRevision === undefined ? {} : { reopenedRevision }),
			...(replacedAt === undefined ? {} : { replacedAt }),
		}),
	);
	return {
		...(status === "dismissed"
			? {
					dismissal: {
						by: dismissedBy ?? "",
						reason: dismissedReason ?? "",
						at: dismissedAt ?? "",
						...(dismissedKind === undefined ? {} : { kind: dismissedKind }),
						...(dismissedMitigatedBy === undefined ? {} : { mitigatedBy: [...dismissedMitigatedBy] }),
					},
				}
			: {}),
		...(past.length === 0 ? {} : { pastDismissals: past }),
	};
}

/** A producer whose sightings a read counts: all of them, or only the findings `ids` names. */
export type Producer = FindingSource & { readonly ids?: readonly string[] };

/** Which sightings {@link readFindings} merges. */
export interface ReadFindingsOptions {
	/**
	 * Only these producers' sightings, such as the lenses and versions selected for the review being read. A lens that
	 * configuration has since disabled or retiered then leaves nothing behind. A producer without a version stands for
	 * every version of its check, and one with `ids` counts only those findings, as a quick run whose escalated run
	 * neither restated nor refuted them. Every producer when absent.
	 */
	readonly producers?: readonly Producer[];
	/**
	 * Read each sighting at the severity its lens reported, with its verification attached and not applied.
	 * Verification picks its candidates from this read, so a lowering it stored never changes what it judges next.
	 */
	readonly asReported?: boolean;
	/**
	 * Earlier rounds' reports to read as if `revision` held them, one for each producer that reported none of its own, so
	 * a finding this revision and an earlier round both hold reads as one.
	 */
	readonly beside?: readonly StoredFinding[];
}

/**
 * The findings sighted at `revision`, a {@link Revision.key}, one per ID in ID order, each with its lifecycle status. Where several producers
 * sighted one ID, the highest severity wins and a tie goes to the producer whose check sorts first, and
 * `properties.reportedBy` lists every producer that sighted it. Empty when nothing was reported at `revision`. Each is a
 * copy: the harness caches the committed document, so changing a returned finding must not reach it.
 */
export async function readFindings(
	reader: Pick<Harness, "snapshot">,
	rootConversationId: ConversationId,
	revision: string,
	context: Context,
	options: ReadFindingsOptions = {},
): Promise<readonly Finding[]> {
	const state = await reader.snapshot(FindingsDocument, rootConversationId, context);
	const items = state?.items ?? {};
	const inherited = state?.inherited?.[revision] ?? {};
	const counts = selected(options.producers);
	const earlier = Map.groupBy(options.beside ?? [], ({ properties }) => properties.id);
	return [...new Set([...Object.keys(items), ...earlier.keys()])].sort().flatMap((id) => {
		const { lifecycle, sightings, verifications } = items[id] ?? {
			lifecycle: { status: "new", firstSeenRevision: revision, lastSeenRevision: revision, history: [] },
			sightings: {},
		};
		const link = options.asReported === true ? undefined : standing(items, inherited[id], lifecycle);
		const atHead = {
			...Object.fromEntries(
				(earlier.get(id) ?? []).map(({ properties: { status: _, ...properties }, ...rest }) => [
					producerKey(properties.source),
					{ ...rest, properties },
				]),
			),
			...judgedAt({ sightings, verifications }, revision, counts, options.asReported === true),
		};
		if (Object.keys(atHead).length === 0) return [];
		const { winner, reportedBy } = adjudicate(atHead, options.asReported !== true);
		const properties = {
			...winner.properties,
			status: link?.kind === "inherited" ? ("dismissed" as const) : lifecycle.status,
			...dismissalsOf(lifecycle),
			...linked(link, items),
			reportedBy,
		};
		return [Finding.from(structuredClone({ ...winner, properties }))];
	});
}

/** One producer's latest verification of finding `id` at a revision. */
export type VerificationClaim = { id: string; source: FindingSource; verification: Verification };

/**
 * The latest verification of each sighting `producers` select at `revision`, in ID then producer order, keeping only
 * the matches against a dismissal in `shown`: a shared record carries no dismissal it does not name.
 */
export function verificationClaims(
	state: FindingsState,
	revision: string,
	producers: readonly Producer[],
	shown: ReadonlySet<string>,
): VerificationClaim[] {
	const counts = selected(producers);
	return Object.keys(state.items)
		.sort()
		.flatMap((id) => {
			const { sightings, verifications } = state.items[id]!;
			return Object.entries(sightings[revision] ?? {})
				.filter(([key, sighting]) => counts(key, sighting))
				.sort(([a], [b]) => compareText(a, b))
				.flatMap(([key, sighting]) => {
					const latest = Object.values(verifications?.[revision]?.[key] ?? {}).at(-1);
					if (latest === undefined) return [];
					return [{ id, source: { ...sighting.properties.source }, verification: sharedVerdict(latest, shown) }];
				});
		});
}

/** `verification` as a shared record holds it, keeping only the matches against a dismissal in `shown`. */
export function sharedVerdict(stored: Verification, shown: ReadonlySet<string>): Verification {
	const { matches, ...verification } = JSON.parse(JSON.stringify(stored)) as Verification;
	const named = Object.entries(matches ?? {}).filter(([root]) => shown.has(root));
	return named.length === 0 ? verification : { ...verification, matches: Object.fromEntries(named) };
}

// The trigger a dismissal of a finding sighted with `properties` accepts, as `dismissFinding` keeps one.
export const acceptedTrigger = ({ cause, trigger }: Pick<StoredFinding["properties"], "cause" | "trigger">) => ({
	hash: triggerCode(trigger),
	proof: unionOf(proofOf(cause, trigger)),
});

/** A dismissal shared as a record: who made it, why, when, of what kind, and the trigger it accepted. */
export type SharedDismissal = Readonly<Pick<FindingDismissal, "by" | "reason" | "at" | "kind" | "mitigatedBy">> & {
	readonly trigger: { readonly hash: string; readonly proof: readonly ProvingHunk[] };
};

/**
 * Whether `shared` still holds for a finding sighted as `sightings` at the revision it was made at, of `hunks`, by the
 * rule that reopens a dismissal on the host, tested against the trigger it accepted alone. A host also remembers each
 * sighting's hunks and tests later sightings against them, so a sighting citing a hunk the revision lacks reopens it
 * here at once; any other hunk it remembers is the revision's own, which reopens nothing.
 */
export function sharedDismissalHolds(
	shared: Pick<SharedDismissal, "trigger">,
	sightings: Iterable<{ readonly properties: Pick<StoredFinding["properties"], "cause" | "trigger"> }>,
	hunks: readonly ProvingHunk[],
): boolean {
	return [...sightings].every(
		({ properties: { cause, trigger } }) =>
			!reopens(shared.trigger.hash, shared.trigger.proof, cause, triggerCode(trigger), hunks) &&
			proofOf(cause, trigger).every((each) =>
				hunks.some((hunk) => hunk.file === each.file && hunk.hash === each.hash),
			),
	);
}

/**
 * The findings `sightings` make once `claims` judge them, merged as {@link readFindings} merges one revision's, among
 * the sightings `producers` select. Each reads `new`: the sightings carry no lifecycle of their own.
 */
export function mergeSightings(
	sightings: readonly StoredFinding[],
	claims: readonly VerificationClaim[],
	producers: readonly Producer[],
): Finding[] {
	const at = "revision";
	const items: Record<string, Pick<FindingRecord, "sightings" | "verifications">> = {};
	for (const sighting of sightings) {
		const { status: _, reportedBy: __, dismissal: ___, pastDismissals: ____, ...properties } = sighting.properties;
		const item = items[properties.id] ?? { sightings: { [at]: {} } };
		items[properties.id] = item;
		item.sightings[at]![producerKey(properties.source)] = JSON.parse(JSON.stringify({ ...sighting, properties }));
	}
	for (const [index, { id, source, verification }] of claims.entries()) {
		const item = items[id];
		if (item === undefined) continue;
		const verified = item.verifications ?? { [at]: {} };
		item.verifications = verified;
		verified[at]![producerKey(source)] = { [String(index)]: JSON.parse(JSON.stringify(verification)) };
	}
	const counts = selected(producers);
	return Object.keys(items)
		.sort()
		.flatMap((id) => {
			const atHead = judgedAt(items[id]!, at, counts);
			if (Object.keys(atHead).length === 0) return [];
			const { winner, reportedBy } = adjudicate(atHead, true);
			return [Finding.from({ ...winner, properties: { ...winner.properties, status: "new", reportedBy } })];
		});
}

// The link of a finding to its root while it holds: the root's own dismissal still stands as it was made, and the
// finding has no dismissal of its own, which always speaks first.
function standing(
	items: Readonly<Record<string, FindingRecord>>,
	link: StoredInheritance | undefined,
	lifecycle: FindingLifecycle,
): StoredInheritance | undefined {
	if (link === undefined || lifecycle.status === "dismissed") return undefined;
	const root = items[link.from]?.lifecycle;
	return root !== undefined && identityOf(root) === link.dismissal ? link : undefined;
}

// The identity of a lifecycle's dismissal: a reopen or any replacement changes it, and an identical repeat, which
// writes nothing, keeps it.
function identityOf({
	status,
	dismissedBy,
	dismissedReason,
	dismissedAt,
	dismissedSeverity,
	dismissedSighting,
	dismissedTrigger,
	...rest
}: FindingLifecycle): string | undefined {
	if (status !== "dismissed") return undefined;
	const fields: unknown[] = [
		dismissedBy,
		dismissedReason,
		dismissedAt,
		dismissedSeverity,
		dismissedSighting,
		dismissedTrigger,
	];
	// Only a dismissal with a kind adds it, so every identity a version 14 document named stands.
	const kind = kindOf({ status, ...rest } as FindingLifecycle);
	if (Object.keys(kind).length > 0) fields.push(kind);
	return createHash("sha256").update(JSON.stringify(fields)).digest("hex").slice(0, 16);
}

// An inherited dismissal carries the root's reason, time and kind, and never its dismisser; a proposal names the root.
function linked(
	link: StoredInheritance | undefined,
	items: Readonly<Record<string, FindingRecord>>,
): Pick<FindingProperties, "dismissal" | "likelyDismissedAs"> {
	if (link === undefined) return {};
	if (link.kind === "proposed") return { likelyDismissedAs: { id: link.from } };
	const root = items[link.from]!.lifecycle;
	return {
		dismissal: {
			by: inheritedDismisser,
			reason: root.dismissedReason!,
			at: root.dismissedAt!,
			...(root.dismissedKind === undefined ? {} : { kind: root.dismissedKind }),
			...(root.dismissedMitigatedBy === undefined ? {} : { mitigatedBy: [...root.dismissedMitigatedBy] }),
			inheritedFrom: link.from,
		},
	};
}

/** Who an inherited dismissal names as its dismisser: Melian, never the person who dismissed the root. */
export const inheritedDismisser = "melian";

/** A restatement's link to its root, as {@link replaceInheritances} takes it. */
export type Inheritance = Omit<StoredInheritance, "dismissal">;

/**
 * Makes `links` the whole of `revision`'s restatement links, by finding ID, and bumps the revision's findings version
 * when they changed. Returns whether they did. Each link binds to the root's dismissal as it stands in this commit, and
 * a link to a root with none is dropped.
 */
export async function replaceInheritances(
	tx: Tx,
	root: ConversationId,
	revision: string,
	links: Readonly<Record<string, Inheritance>>,
): Promise<boolean> {
	const state = await tx.doc(FindingsDocument, root);
	const before = state.inherited?.[revision] ?? {};
	const sorted = Object.fromEntries(
		Object.keys(links)
			.sort()
			.flatMap((id) => {
				const { from, kind } = links[id]!;
				const lifecycle = state.items[from]?.lifecycle;
				const dismissal = lifecycle === undefined ? undefined : identityOf(lifecycle);
				return dismissal === undefined ? [] : [[id, { from, kind, dismissal }]];
			}),
	);
	if (JSON.stringify(before) === JSON.stringify(sorted)) return false;
	const { [revision]: _, ...rest } = state.inherited ?? {};
	state.inherited = Object.keys(sorted).length === 0 ? rest : { ...rest, [revision]: sorted };
	bump(state, [revision]);
	return true;
}

// The sightings at `revision` that `counts` selects, each with its latest verification applied, or only attached when
// `asReported`.
function judgedAt(
	{ sightings, verifications }: Pick<FindingRecord, "sightings" | "verifications">,
	revision: string,
	counts: ReturnType<typeof selected>,
	asReported = false,
): Record<string, ProducerFinding> {
	return Object.fromEntries(
		Object.entries(sightings[revision] ?? {})
			.filter(([key, sighting]) => counts(key, sighting))
			.map(([key, sighting]) => {
				const verification = Object.values(verifications?.[revision]?.[key] ?? {}).at(-1);
				if (verification === undefined) return [key, sighting];
				if (asReported) return [key, { ...sighting, properties: { ...sighting.properties, verification } }];
				return [key, judged(sighting, verification)];
			}),
	);
}

// A sighting as its verifier judged it: at the lowered severity its record holds, by core's `verifiedAs`. The stored
// sighting keeps the lens's own.
function judged(sighting: ProducerFinding, verification: Verification): ProducerFinding {
	const finding = Finding.from({ ...sighting, properties: { ...sighting.properties, status: "new" } });
	const { properties, ...rest } = finding.verifiedAs(verification).toJSON();
	const { status: _, ...kept } = properties;
	return { ...rest, properties: kept };
}

// The sighting `source` stored for finding `id` at `revision`, as the lens reported it.
export function sightingIn(
	state: FindingsState,
	revision: string,
	id: string,
	source: FindingSource,
): StoredSighting | undefined {
	return state.items[id]?.sightings[revision]?.[producerKey(source)];
}

// The IDs of the findings first sighted at a revision other than `revision`: a later revision carries them.
export async function seenBefore(
	reader: Pick<Harness, "snapshot">,
	root: ConversationId,
	revision: string,
	context: Context,
): Promise<string[]> {
	const items = (await reader.snapshot(FindingsDocument, root, context))?.items ?? {};
	return Object.keys(items)
		.sort()
		.filter((id) => items[id]!.lifecycle.firstSeenRevision !== revision);
}

// Clears the verdicts at `revision`, those on earlier rounds' reports included, of every claim `clears` names by `<id> <check>@<version>`, or of every claim.
export async function clearVerifications(
	tx: Tx,
	root: ConversationId,
	revision: string,
	clears: (claim: string) => boolean = () => true,
): Promise<void> {
	let cleared = (await CarriedVerdicts.in(tx, root, revision)).clear(clears);
	const state = await tx.doc(FindingsDocument, root);
	for (const [id, record] of Object.entries(state.items)) {
		const verdicts = record.verifications?.[revision];
		if (verdicts === undefined) continue;
		for (const producer of Object.keys(verdicts)) {
			if (!clears(`${id} ${producer}`)) continue;
			delete verdicts[producer];
			cleared = true;
		}
		if (Object.keys(verdicts).length === 0) delete record.verifications![revision];
	}
	if (cleared) bump(state, [revision]);
}

// Judges this revision's own report of the claim or, where it counts none, an earlier round's. The findings version
// counts both, so a review reads from it whether a later one judged its claims again. Throws, writing nothing, when
// `verification` cannot follow the claim's stored report. Says what was kept of it: the
// whole report, its choice of severity alone, nothing new but a choice the stored report already holds, or its
// `different` sameness answers alone.
export async function upsertVerification(
	tx: Tx,
	root: ConversationId,
	revision: string,
	id: string,
	source: FindingSource,
	verification: Verification,
): Promise<ReturnType<VerificationRecord["take"]>["taken"]> {
	const state = await tx.doc(FindingsDocument, root);
	const carried = await CarriedVerdicts.in(tx, root, revision);
	if (carried.report({ id, source })?.alone) {
		const held = JSON.stringify(carried.verdict({ id, source }, verification.version));
		const taken = carried.record({ id, source }, verification);
		if (held !== JSON.stringify(carried.verdict({ id, source }, verification.version))) bump(state, [revision]);
		return taken;
	}
	const record = state.items[id];
	const producer = producerKey(source);
	if (record?.sightings[revision]?.[producer] === undefined) throw new Error("the claim no longer has a sighting");
	const before = record.verifications?.[revision]?.[producer] ?? {};
	const previous = before[verification.version];
	// Runs in the report's commit, so a refused report writes nothing, and a replay finds its own report stored.
	const { kept, taken } = new VerificationRecord(previous).take(verification);
	if (JSON.stringify(previous) === JSON.stringify(kept)) return taken;
	const { [verification.version]: _, ...rest } = before;
	record.verifications = {
		...record.verifications,
		[revision]: {
			...record.verifications?.[revision],
			[producer]: { ...rest, [verification.version]: kept },
		},
	};
	bump(state, [revision]);
	return taken;
}

// The verdict `upsertVerification` stored on the claim.
export async function sightingVerification(
	reader: DocumentReader,
	root: ConversationId,
	revision: string,
	id: string,
	source: FindingSource,
	version: string,
	context: Context,
): Promise<Verification | undefined> {
	const carried = await CarriedVerdicts.read(reader, root, revision, context);
	if (carried.report({ id, source })?.alone) return carried.verdict({ id, source }, version);
	return (await reader.snapshot(FindingsDocument, root, context))?.items[id]?.verifications?.[revision]?.[
		producerKey(source)
	]?.[version];
}

// Whether two sightings of one rule in one file overlap, as a restatement of a defect worded afresh does: a run that
// cites other lines of it hashes another snippet, and so another ID.
export function overlapsSite(
	a: Pick<SightedFinding, "path" | "ruleId" | "line" | "endLine">,
	b: Pick<SightedFinding, "path" | "ruleId" | "line" | "endLine">,
): boolean {
	return a.path === b.path && a.ruleId === b.ruleId && a.line <= b.endLine && b.line <= a.endLine;
}

/**
 * A dismissal a restatement may inherit: a maintainer's, which recorded the severity it was made at and the content it
 * accepted, with the finding as the dismissed revision showed it. Later sightings never change it.
 */
export type DismissedRoot = {
	readonly id: string;
	readonly ruleId: string;
	readonly path: string;
	readonly cause: Cause;
	readonly line: number;
	readonly endLine: number;
	// The revision the dismissal was made at, whose head its region is read at.
	readonly revision: string;
	readonly dismissedAt: string;
	// The dismissal's identity, which the link the verifier's answer records must still match.
	readonly dismissal: string;
	readonly severity: Severity;
	// The trigger's hash and proof the dismissal accepted, which its reopen rule reads.
	readonly hash: string;
	readonly proof: readonly ProvingHunk[];
	// What the verifier is shown of it: its claim, never its dismissal.
	readonly claim: { id: string; failureScenario?: string; evidence?: FindingProperties["evidence"] };
};

// Every finding a maintainer dismissed with a recorded severity and accepted content, in ID order. An inherited
// dismissal lives only in a revision's links, never in a lifecycle, so none of these is one. A static check's finding is
// never one, since a verifier judges no restatement of it.
export function dismissedRoots(state: FindingsState): DismissedRoot[] {
	return Object.keys(state.items)
		.sort()
		.flatMap((id) => {
			const { lifecycle } = state.items[id]!;
			const { dismissedSeverity, dismissedSighting, dismissedTrigger, dismissedAt } = lifecycle;
			// `dismissFinding` records the sighting beside the severity, the time and the accepted trigger, and every reopen
			// drops it.
			if (dismissedSighting === undefined) return [];
			const { revision, sighting } = dismissedSighting;
			const finding = Finding.from({ ...sighting, properties: { ...sighting.properties, status: "new" } });
			if (finding.properties.source.check.startsWith("static.")) return [];
			const [line, endLine] = finding.lines();
			const { failureScenario, evidence } = finding.properties;
			return [
				{
					id,
					ruleId: finding.ruleId,
					path: finding.properties.path,
					cause: finding.properties.cause,
					line,
					endLine,
					revision,
					dismissedAt: dismissedAt!,
					dismissal: identityOf(lifecycle)!,
					severity: dismissedSeverity!,
					hash: dismissedTrigger!.hash,
					proof: dismissedTrigger!.proof,
					claim: {
						id,
						...(failureScenario === undefined ? {} : { failureScenario }),
						...(evidence === undefined ? {} : { evidence: structuredClone(evidence) }),
					},
				},
			];
		});
}

// The hunks the sightings of `ids` at `revision` proved, each once.
export function proofAt(state: FindingsState, ids: readonly string[], revision: string): ProvingHunk[] {
	return unionOf(
		ids.flatMap((id) =>
			Object.values(state.items[id]?.sightings[revision] ?? {}).flatMap((each) =>
				proofOf(each.properties.cause, each.properties.trigger),
			),
		),
	);
}

/** One candidate's restatement, as {@link recordInheritances} reads it. */
export type Restating = {
	// Every finding ID merged into the defect, each of which takes the link.
	readonly members: readonly string[];
	// The lens claims merged into it, each of which must be judged the same.
	readonly claims: readonly { readonly id: string; readonly source: FindingSource; readonly ruleId: string }[];
	// The roots the verifier was asked about, each with the identity of the dismissal it was shown.
	readonly dismissed: readonly { readonly id: string; readonly dismissal: string }[];
};

// Claims the trust floor protects: the verifier alone must not silence them, so a match only proposes.
function floored(claim: Restating["claims"][number]): boolean {
	return (
		trustFloorProtects(claim.source.check, claim.ruleId) &&
		(claim.ruleId !== injectionAttemptRuleId || trustFloorChecks.has(claim.source.check))
	);
}

/**
 * Replaces `revision`'s whole set of restatement links from the judgements `version` of the verifier stored there. A
 * root is a match only when every claim's record answers `same` for it. A match whose highest reported severity, before
 * any lowering, exceeds the root's recorded severity, or that holds a trust-floor claim, proposes rather than inherits.
 * Among matches the latest dismissal wins, and every member of the defect takes its link. Returns whether the links
 * changed, which bumps the revision's findings version.
 */
export async function recordInheritances(
	tx: Tx,
	root: ConversationId,
	revision: string,
	restating: readonly Restating[],
	version: string,
): Promise<boolean> {
	const state = await tx.doc(FindingsDocument, root);
	const links: Record<string, Inheritance> = {};
	for (const { members, claims, dismissed } of restating) {
		if (claims.length === 0) continue;
		const matches = dismissed.flatMap(({ id: from, dismissal }) => {
			const lifecycle = state.items[from]?.lifecycle;
			// A dismissal replaced since the verifier was shown it is not the one it judged.
			if (lifecycle === undefined || identityOf(lifecycle) !== dismissal) return [];
			const same = claims.every(
				(claim) =>
					state.items[claim.id]?.verifications?.[revision]?.[producerKey(claim.source)]?.[version]?.matches?.[
						from
					] === "same",
			);
			if (!same) return [];
			// The highest any lens reported, before a verifier lowered it: a stored sighting keeps the lens's own.
			const reported = claims
				// Every claim judged the same has a record, and so a sighting.
				.map((claim) => sightingIn(state, revision, claim.id, claim.source)!.properties.severity)
				.reduce<Severity>(stricter, "nit");
			// Only a dismissal with a recorded severity is a root.
			const fenced = severityRank[reported] < severityRank[lifecycle.dismissedSeverity!];
			const kind: Inheritance["kind"] = fenced || claims.some(floored) ? "proposed" : "inherited";
			// A dismissal records its time beside its severity.
			return [{ from, kind, at: lifecycle.dismissedAt! }];
		});
		const [latest] = matches.sort((a, b) => compareText(b.at, a.at) || compareText(a.from, b.from));
		if (latest === undefined) continue;
		for (const member of members) links[member] = { from: latest.from, kind: latest.kind };
	}
	return replaceInheritances(tx, root, revision, links);
}
