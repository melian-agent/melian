import {
	type ChangedLines,
	type Changeset,
	ChangesetError,
	type CitedRegion,
	canonicalJson,
	type DismissalPayload,
	type FileEntries,
	Finding,
	FindingKey,
	type FindingPair,
	type Lens,
	type LensPayload,
	lensFindings,
	movedPaths,
	type ProvingHunk,
	type RecordSet,
	Revision,
	recordsNamed,
	type ScrutinyLevel,
	type SharedRecord,
	type StoredFinding,
	scrutinyLevels,
	stricter,
	type VerificationPayload,
	type VerificationPayloadV6,
} from "@melian-agent/core";
import { comparing, editedInPlace, lacksCommit, lostSince } from "./changes-since.ts";
import { DismissedCode, RegionMaps, type SharedDismissalRecord, sharedDismissal, sightedBy } from "./dismissed-code.ts";
import { coverageVersion, FindingCitation, TreePairs } from "./file-coverage.ts";
import { sharedDismissalHolds, type VerificationClaim } from "./findings.ts";
import { diffRowsDigest, hunksOf, reviewFiles } from "./lens-tools.ts";
import type { FilePolicies } from "./policy-digest.ts";
import { verifierVersion } from "./verification-instructions.ts";

/** Why a lens still owes a changed file a read, by the records alone. */
export type ReadReason =
	| "noRecord"
	| "unfinished"
	| "injection"
	| "missingRecord"
	| "partial"
	| "fileChanged"
	| "level"
	| "digest"
	| "version"
	| "model"
	| "mergeBases"
	| "changedFinding";

/** One changed file and one lens that covers it: covered, or owed with each reason and the records that gave it. */
export interface ReadRow {
	readonly key: string;
	readonly lens: string;
	/** The lens variant's version: a file moved between folders is covered by two variants of one name. */
	readonly version: string;
	/** The level the lens owes the file at, the floor of its band; `null` where the review stamps no policy. */
	readonly level: ScrutinyLevel | null;
	readonly owed: boolean;
	readonly reasons: readonly ReadReason[];
	readonly records: Readonly<Partial<Record<ReadReason, readonly string[]>>>;
	readonly coveredBy: readonly string[];
}

/** A finding a counted record sighted: whether it stands now, and which judgements apply to it, by record ID. */
export interface ReadFinding {
	readonly id: string;
	readonly standing: boolean;
	/** Its standing sightings, sorted by record and then hash. */
	readonly sightings: readonly FindingPair[];
	readonly verified: readonly string[];
	readonly refuted: readonly string[];
	readonly dismissed: readonly string[];
	readonly candidate: boolean;
	/**
	 * The finding's sightings that nothing closes, sorted by record and then hash. While any is open the finding is not
	 * decided, and `verified`, `refuted` and `dismissed` are empty.
	 */
	readonly open: readonly FindingPair[];
	/** What it waits for while any is open, `null` while none is. */
	readonly awaits: Awaited | null;
	/** The changed files its lens still owes a second read for it. */
	readonly owes: readonly string[];
	/**
	 * Its standing sightings that no judgement names, from a run at a level no verifier follows, as `quick` is by default.
	 * They are advice: no verifier is asked about them, and they leave the finding decided, though a floor still applies
	 * to it. While it has any, `refuted` and `dismissed` are empty.
	 */
	readonly advice: readonly FindingPair[];
}

/**
 * What an open finding waits for: a verifier's answer at this revision; its lens to read the file again now that a
 * verifier said the problem is gone; its code to change, while its lens reports what a verifier refuted; a person's
 * dismissal; or, where no dismissal reaches it yet, its change to be undone.
 */
export type Awaited = "verifier" | "read" | "planted" | "change" | "person" | "undo";

// What an open finding waits for, and the command that ends it.
export const waysOut: Readonly<Record<Awaited, (finding: string) => string>> = {
	verifier: () =>
		"no verifier has answered it at this revision; melian review '<range or #N>' --owed-from <store> asks one",
	read: () =>
		"a verifier said it is gone, and its lens has not read the file again since; melian review '<range or #N>' --owed-from <store> has it read",
	planted: () =>
		"a verifier said it is gone, which counts for nothing while a report of planted text is unanswered; answering that report frees it",
	change: () =>
		"a verifier refuted it, and its lens still reports it in the code as it is; it ends once that code changes, by a fix or by undoing the change",
	person: (finding) =>
		`only a person can answer it now; melian dismiss '<range or #N>' ${finding} --kind <kind> --reason <text> --records dir:<path> ends it, while the latest review holds it`,
	undo: () =>
		"its code changed since it was reported, and no command can dismiss it then yet (https://github.com/melian-agent/melian/issues/889); undoing the change to its files ends it",
};

/** What the records say of one sighting alone, whatever they say of another report of its finding. */
export type SightingState = "dismissed" | "refuted" | "verified" | "advice" | "open";

/** A sighting the answer counts, settled alone, by the dismissals that cover it or the claim that judges it. */
export interface SettledSighting extends FindingPair {
	readonly state: SightingState;
	/** The finding as its lens record holds it. */
	readonly sighting: StoredFinding;
	/** The claims that judge a verified or refuted one: each that does not refute it, or with none each that does. */
	readonly claims: readonly VerificationClaim[];
	/** The dismissals that cover a dismissed one, in record ID order. */
	readonly dismissals: readonly SharedDismissalRecord[];
}

/** A finding the verifier would be asked about: each open standing sighting it can judge, as its lens record holds it. */
export interface ReadCandidate {
	readonly id: string;
	readonly sightings: readonly {
		readonly record: string;
		readonly finding: unknown;
		readonly cited: readonly FileEntries[];
	}[];
	/** Each verification record that answered one of the reports and did not refute it, which a refutation must name. */
	readonly answers: readonly string[];
}

/**
 * A report whose code changed and whose finding is closed: a verifier says the problem is gone, and each lens that owed
 * the file has read it again since and did not report it, by the maintainer's ruling "Checker plus reread" of 2026-12-25,
 * in the coordinator's session.
 */
export interface ReadCheck {
	readonly finding: string;
	readonly sighting: FindingPair;
	readonly rereads: readonly string[];
	readonly verification: string;
}

/** A record the changeset does not hold, and the record that names it. */
export interface MissingRecord {
	readonly namedBy: string;
	readonly record: string;
}

/** What a plan was computed from, beside the answer: see {@link CoverageAnswer.plan}. */
export interface PlanInputs {
	readonly changeset: string;
	readonly base: string;
	readonly head: string;
	readonly mergeBases: readonly string[];
	/** The commit the policy was read from, the tier the pull-request stage names, and the triage floor. */
	readonly policy: { readonly commit: string; readonly tier: string; readonly floor: string };
	/** The store as `--records` named it, `null` for none; the `melian/state` commit a `git:` store was read at; and every record ID read. */
	readonly records: {
		readonly store: string | null;
		readonly commit: string | null;
		readonly read: readonly string[];
	};
}

/** A plan as {@link CoverageAnswer.plan} writes it. */
export type CoveragePlan = Omit<PlanInputs, "records"> & {
	readonly v: 4;
	readonly revision: string;
	readonly records: PlanInputs["records"];
	readonly rows: readonly ReadRow[];
	readonly findings: readonly Omit<ReadFinding, "standing" | "sightings" | "awaits" | "owes">[];
	readonly candidates: readonly ReadCandidate[];
};

/**
 * The merge bases of a change now: `one`, the revision's base; `several`, or one that is not the revision's base, so
 * every file is owed; or `none`, a head that shares no history with its base, which nothing covers or owes.
 */
export type MergeBases = "one" | "several" | "none";

/** What the records say of a changeset now: what each lens owes, which findings stand, and what judges them. */
export class CoverageAnswer {
	readonly revision: string;
	readonly mergeBases: MergeBases;
	readonly rows: readonly ReadRow[];
	readonly findings: readonly ReadFinding[];
	readonly candidates: readonly ReadCandidate[];
	/** Covered reads whose run its budget ended, which count by the maintainer's ruling of 2026-12-12. */
	readonly stoppedShort: number;
	/** Version 1 dismissals of the changeset, which apply nowhere. */
	readonly legacyDismissals: number;
	/** Each confirmed fix check that closes a standing sighting or ends a variant's debt. The text shows it, no plan does. */
	readonly checks: readonly ReadCheck[];
	/**
	 * Each record another record of the changeset names and the store does not hold. It may be a finding or a doubt nobody
	 * can now see, so while there is one, no run of the changeset counts and every file is owed.
	 */
	readonly missing: readonly MissingRecord[];
	/**
	 * Each report of planted text no person has answered. While there is one, no run of the changeset counts, so every
	 * file is owed. The text shows them, no plan does: a plan's rows give the reason `injection` and the records.
	 */
	readonly planted: readonly PlantedReport[];
	/**
	 * The IDs, sorted, of the records the answer rested on, as a round that acts on it lists them in `relied`: the reads
	 * covering each row not owed, the lens record of each standing sighting, the judgements and dismissals that apply, the
	 * lens record and verification of each fix check, and each round that makes one of those count, with its account. A record that only leaves a file owed is not among them.
	 */
	readonly relied: readonly string[];
	/**
	 * Each standing sighting settled alone, each fallen one still owed a check as open, and, while a file is owed for an
	 * injection attempt, each attempt that voids a read, so that a verdict shows what must be dismissed.
	 */
	readonly settled: readonly SettledSighting[];
	/** The dismissals that cover a report made at the present revision, such as a static check's, in record ID order. */
	readonly covering: (finding: Finding) => readonly SharedDismissalRecord[];

	constructor(fields: Omit<CoverageAnswer, "render" | "plan" | "covered" | "stopped">) {
		this.revision = fields.revision;
		this.mergeBases = fields.mergeBases;
		this.rows = fields.rows;
		this.findings = fields.findings;
		this.candidates = fields.candidates;
		this.stoppedShort = fields.stoppedShort;
		this.legacyDismissals = fields.legacyDismissals;
		this.checks = fields.checks;
		this.missing = fields.missing;
		this.planted = fields.planted;
		this.relied = fields.relied;
		this.settled = fields.settled;
		this.covering = fields.covering;
	}

	/**
	 * The plan a round of this change acts on, by [the plan decision](../../../docs/decisions/2026-12-13-a-plan-names-what-it-was-computed-from.md):
	 * what it was computed from, each row, each finding that stands or is open with the judgements that apply and its open
	 * sightings and its advice, and the candidates. Version 2 added the open findings and sightings, version 3 the advice, and version 4 the answers a candidate has had.
	 * Every list is in a fixed order, so the same inputs give the same canonical JSON.
	 */
	plan(inputs: PlanInputs): CoveragePlan {
		return {
			v: 4,
			changeset: inputs.changeset,
			revision: this.revision,
			base: inputs.base,
			head: inputs.head,
			mergeBases: [...inputs.mergeBases].sort(),
			policy: inputs.policy,
			records: { ...inputs.records, read: sorted(inputs.records.read) },
			rows: this.rows,
			findings: this.findings
				.filter(({ standing, open }) => standing || open.length > 0)
				.map(({ id, verified, refuted, dismissed, open, advice, candidate }) => ({
					id,
					verified,
					refuted,
					dismissed,
					open,
					advice,
					candidate,
				})),
			candidates: this.candidates,
		};
	}

	/**
	 * Why no review of the changeset counts, or `undefined`: a head with no merge base, a record the store lacks, or a
	 * report of planted text nobody has answered. The rows alone do not say so where no lens owes a file a read.
	 */
	stopped(): string | undefined {
		const [lost] = this.missing;
		const [report] = this.planted;
		if (this.mergeBases === "none") return "shares no merge base with its base";
		if (lost !== undefined) return `lacks record ${lost.record}, which record ${lost.namedBy} names`;
		return (
			report && `holds an unanswered report of planted text, finding ${report.finding} in record ${report.record}`
		);
	}

	/** Which of `lenses` have no owed row, the meaning `covered` has everywhere; none while no review counts. */
	covered(lenses: readonly string[]): string[] {
		if (this.stopped() !== undefined) return [];
		const owed = new Set(this.rows.filter((row) => row.owed).map((row) => row.lens));
		return lenses.filter((lens) => !owed.has(lens));
	}

	/** The answer as text, one line per row and finding, each line as `visible` renders it for a terminal. */
	render(visible: (text: string) => string): string {
		const lines = this.rows.map((row) =>
			visible(`${row.key}  ${row.lens} ${row.version}  ${row.owed ? `owed: ${row.reasons.join(", ")}` : "covered"}`),
		);
		for (const finding of this.findings) {
			const open = sorted(finding.open.map(({ record }) => record)).join(", ");
			const state = !finding.standing
				? finding.open.length > 0
					? `no sighting stands; not reviewed while ${open} stays open: ${waysOut[finding.awaits!](finding.id)}`
					: "no sighting stands"
				: !finding.candidate && finding.open.length > 0
					? `not reviewed while ${open} stays open: ${waysOut[finding.awaits!](finding.id)}`
					: finding.dismissed.length > 0
						? `dismissed by ${finding.dismissed.join(", ")}`
						: finding.verified.length > 0
							? `verified by ${finding.verified.join(", ")}`
							: finding.refuted.length > 0
								? `refuted by ${finding.refuted.join(", ")}`
								: finding.candidate
									? "a candidate for the verifier"
									: "advice from a level no verifier follows";
			lines.push(visible(`finding ${finding.id}: ${state}`));
		}
		for (const check of this.checks)
			lines.push(
				visible(
					`finding ${check.finding}: report ${check.sighting.finding} of ${check.sighting.record} is gone, by ${check.verification}, and ${check.rereads.join(", ")} read its file again and did not report it`,
				),
			);
		if (this.missing.length > 0) {
			lines.push("No review counts while the store lacks a record another record names, so every row is owed.");
			for (const { namedBy, record } of this.missing) lines.push(`missing record ${record}, named by ${namedBy}`);
			lines.push(
				"Restore each from a store that holds it. If one is gone for good, run a full review, without --owed-from, which does not read this answer.",
			);
		}
		if (this.planted.length > 0) {
			lines.push("No review counts until a person answers each report of planted text, so every row is owed.");
			for (const { record, finding } of this.planted)
				lines.push(visible(`planted text: finding ${finding}, reported in ${record}`));
			lines.push(
				"If a report is a false alarm, melian dismiss <range|#pr> <finding> --kind false-positive --reason <text> --records dir:<path> ends it, while the latest review holds that report.",
				"No command answers an older report yet, or one in a git: store: https://github.com/melian-agent/melian/issues/925",
			);
		}
		if (this.mergeBases === "several")
			lines.push("Every file is owed: the change has several merge bases, or one that is not the revision's base.");
		if (this.mergeBases === "none")
			lines.push("No merge base: the head shares no history with its base. Fetch the history or fix the base.");
		lines.push(`${this.stoppedShort} covered reads came from runs their budget ended.`);
		if (this.legacyDismissals > 0) lines.push(`${this.legacyDismissals} version 1 dismissals apply nowhere.`);
		return `${lines.join("\n")}\n`;
	}
}

/** A report of planted text no person has answered: the lens record that holds it, and its finding's ID. */
export type PlantedReport = { readonly record: string; readonly finding: string };

type Shown = NonNullable<LensPayload["delivery"]>["shown"][number];
type Lenses = Pick<FilePolicies, "lenses" | "digest" | "unchanged" | "removed" | "verifierAccepts">;
type CountedClaim = VerificationPayload["claims"][number] &
	Partial<Pick<VerificationPayloadV6["claims"][number], "from" | "probed" | "checks" | "doubts">>;
type Variant = { readonly name: string; readonly version: string; readonly digest: string | undefined };

const same = (left: FileEntries, right: FileEntries | undefined) =>
	right !== undefined &&
	canonicalJson({ path: left.path, base: left.base, head: left.head }) ===
		canonicalJson({ path: right.path, base: right.base, head: right.head });
const rank = (level: string) => scrutinyLevels.indexOf(level as (typeof scrutinyLevels)[number]);
const unsettled = (sighting: Sighting): SettledSighting => ({
	...sighting.key.pair(),
	state: "open",
	sighting: sighting.stored as StoredFinding,
	claims: [],
	dismissals: [],
});
const sorted = (values: Iterable<string>) => [...new Set(values)].sort();
const namesOf = (sightings: readonly Sighting[]): FindingPair[] => {
	const keys = new Map(sightings.map(({ key }) => [key.text, key]));
	return sorted(keys.keys()).map((text) => keys.get(text)!.pair());
};
// Claims state the entries they cite from version 4 on. The CLI reads its record set under reviewPayloads, which
// refuses a version past the newest, so each later version, version 5 with its members included, reads here as 4 did.
const citingClaims = (payload: { v?: unknown }): VerificationPayload["claims"] =>
	(payload.v as number) >= 4 ? (payload as VerificationPayload).claims : [];

// Regions seen at a revision, a {@link Revision.key}, mapped to the present one.
type CodeNow = (revision: string, regions: readonly CitedRegion[]) => DismissedCode | undefined;

// The entries of `paths` at a revision, or `undefined` when git holds no such revision, as after a force push. A git that
// cannot start answers nothing, so it fails the read.
async function entriesAt(repoRoot: string, base: string, head: string, paths: readonly string[]) {
	try {
		return await TreePairs.ofPaths(repoRoot, base, head, paths);
	} catch (error) {
		if (error instanceof ChangesetError && error.code !== "gitUnavailable") return undefined;
		throw error;
	}
}

/**
 * A change as it stands now: its revision, its merge bases, each changed file's entries and diff-rows hash, its proving
 * hunks, the entries of every path a record cites, and where the code each dismissal rests on is.
 */
export class PresentChange {
	readonly revision: string;
	readonly keys: readonly string[];
	readonly mergeBases: MergeBases;
	/** Every merge base of the base side and the head, sorted, as git answered. */
	readonly bases: readonly string[];
	readonly #changed: TreePairs;
	readonly #rows: ReadonlyMap<string, string>;
	readonly #cited: TreePairs;
	readonly #moved: ReadonlyMap<string, ReadonlyMap<string, string> | undefined>;
	/** The change's hunks, as a lens cites one as proof, which a dismissal's trigger is met against. */
	readonly hunks: readonly ProvingHunk[];
	/** Where regions seen at a revision are now: those a dismissal, an injection attempt or a report a verifier judged cites, `undefined` for any other. */
	readonly code: CodeNow;
	/** Whether one of `regions` holds a line that is new since `revision`: those a refutation names, since each answer it outweighs. */
	readonly newSince: (revision: string, regions: readonly CitedRegion[]) => boolean;
	/** Whether a line a report made at `reported` cites was there at the revision `answered` and is gone now, not moved. */
	readonly lostSince: (answered: string, reported: string, regions: readonly CitedRegion[]) => boolean;
	/** Whether the clone lacks the head of an earlier answer's revision, so nothing can be compared with it. */
	readonly lacks: (revision: string) => boolean;
	/** The entries of `path` at a revision a lens run read, `undefined` where git holds no such revision. */
	readonly at: (revision: string, path: string) => FileEntries | undefined;

	private constructor(fields: {
		revision: string;
		keys: readonly string[];
		mergeBases: MergeBases;
		bases: readonly string[];
		changed: TreePairs;
		rows: ReadonlyMap<string, string>;
		cited: TreePairs;
		moved: ReadonlyMap<string, ReadonlyMap<string, string> | undefined>;
		hunks: readonly ProvingHunk[];
		code: CodeNow;
		newSince: PresentChange["newSince"];
		lostSince: PresentChange["lostSince"];
		lacks: PresentChange["lacks"];
		at: PresentChange["at"];
	}) {
		this.revision = fields.revision;
		this.keys = fields.keys;
		this.mergeBases = fields.mergeBases;
		this.bases = fields.bases;
		this.#changed = fields.changed;
		this.#rows = fields.rows;
		this.#cited = fields.cited;
		this.#moved = fields.moved;
		this.hunks = fields.hunks;
		this.code = fields.code;
		this.newSince = fields.newSince;
		this.lostSince = fields.lostSince;
		this.lacks = fields.lacks;
		this.at = fields.at;
	}

	/**
	 * Reads `changeset` now from its clone, with the entries of every path a record of it in `records` cites, and the
	 * lines each of its dismissals and injection attempts cites, mapped to now. The lookup of where each run's files moved shares one deadline, `deadlineMs` by `clock`; a head past it is looked up nowhere.
	 */
	static async read(
		changeset: Changeset,
		records: RecordSet,
		lookup: { readonly deadlineMs?: number; readonly clock?: () => number } = {},
	): Promise<PresentChange> {
		const { repoRoot, revision } = changeset;
		const paths = new Set<string>();
		const heads = new Set<string>();
		const readAt = new Set<string>();
		const seen = new Map<string, readonly [string, readonly CitedRegion[]]>();
		const locate = (at: string, finding: Finding) => {
			const regions = finding.regions();
			seen.set(canonicalJson([at, regions]), [at, regions]);
		};
		// Each earlier answer's revision, with the reports a refutation that names it judges.
		const answeredAt = new Map<string, (readonly [string, readonly CitedRegion[]])[]>();
		const byId = new Map(records.records().map((record) => [record.id, record]));
		for (const record of records.records()) {
			if (record.changeset !== changeset.id) continue;
			const payload = record.payload as { v?: unknown };
			// Every record of a round shares its revision, so any of them names the head its lens records read.
			if (record.revision !== undefined) heads.add(Revision.parseKey(record.revision)!.head);
			const add = (entries: readonly FileEntries[]) => {
				for (const { path } of entries) paths.add(path);
			};
			if (record.kind === "lens" && record.revision !== undefined) readAt.add(record.revision);
			if (record.kind === "lens" && citesEntries(payload)) {
				const lens = payload as LensPayload;
				for (const { cited } of lens.sightings) add(cited);
				// A dismissal answers a report of planted text past the change that moved its lines, so they are followed too. A
				// record with no revision names no head to follow them from, and its report stays unanswered.
				if (record.revision !== undefined)
					for (const { finding } of [...lens.sightings, ...(lens.v === 5 ? lens.checked : [])]) {
						const sighted = Finding.parse(finding);
						if (sighted.injectionAttempt()) locate(record.revision, sighted);
					}
			}
			if (record.kind === "dismissal" && payload.v === 2) {
				const { cited, mitigating, sighting } = payload as DismissalPayload;
				add(cited);
				add(mitigating);
				locate(sighting.revision, Finding.parse(sighting.finding));
			}
			if (record.kind !== "verification") continue;
			for (const claim of citingClaims(payload) as readonly CountedClaim[]) {
				add(claim.cited);
				const judged: (readonly [string, readonly CitedRegion[]])[] = [];
				for (const pair of claim.from ?? []) {
					const held = byId.get(pair.record);
					const lens =
						held?.kind === "lens" && citesEntries(held.payload as { v?: unknown }) ? held.payload : undefined;
					const stored = (lens as LensPayload | undefined)?.sightings.find(({ finding }) =>
						FindingKey.of(pair.record, finding).names(pair),
					);
					const made = held?.revision;
					if (stored === undefined || made === undefined) continue;
					const report = Finding.parse(stored.finding);
					judged.push([made, report.regions()]);
					if (made !== record.revision) locate(made, report);
				}
				if (claim.verification.verdict !== "refuted") continue;
				for (const doubt of claim.doubts ?? []) {
					const at = byId.get(doubt)?.revision;
					if (at !== undefined) answeredAt.set(at, [...(answeredAt.get(at) ?? []), ...judged]);
				}
			}
		}
		const [bases, changed, cited] = await Promise.all([
			changeset.mergeBases(),
			TreePairs.ofChange(changeset),
			TreePairs.ofPaths(repoRoot, revision.base, revision.head, [...paths]),
		]);
		// In turn, as the lookups below are, so a changeset of many rounds starts no flood of git processes.
		const then = new Map<string, TreePairs | undefined>();
		for (const made of readAt) {
			const { base, head } = Revision.parseKey(made)!;
			then.set(made, await entriesAt(repoRoot, base, head, [...paths]));
		}
		// One diff per distinct head, in turn, so a changeset of many rounds starts no flood of git processes. The most
		// heads a changeset on melian/state had on 2026-12-20 was 17, so 60 seconds for all of them is ample.
		const { deadlineMs = 60_000, clock = () => performance.now() } = lookup;
		const started = clock();
		const moved = new Map<string, ReadonlyMap<string, string> | undefined>();
		for (const head of heads) {
			const left = deadlineMs - (clock() - started);
			moved.set(head, left > 0 ? await movedPaths(repoRoot, revision.base, head, revision.head, left) : undefined);
		}
		const code = new Map<string, DismissedCode>();
		const maps = new RegionMaps(repoRoot, revision);
		// No map starts once the renames and the maps before it have spent the deadline, and its lines then read as touched.
		for (const [key, [at, regions]] of seen) {
			const left = deadlineMs - (clock() - started);
			code.set(key, left > 0 ? await DismissedCode.read(maps, at, regions) : DismissedCode.atRevision([]));
		}
		const since = new Map<string, ChangedLines>();
		const lost = new Set<string>();
		const lacking = new Set<string>();
		// Past the deadline no line is known to be new or deleted, so a refutation that needs one counts for nothing.
		const left = () => deadlineMs - (clock() - started);
		const compared = comparing(repoRoot, revision.base);
		const compare = async (from: string, to: string) => {
			const remaining = left();
			return remaining > 0 ? await compared(from, to, remaining) : undefined;
		};
		for (const [at, reports] of answeredAt) {
			const { head } = Revision.parseKey(at)!;
			if (left() > 0 && (await lacksCommit(repoRoot, head))) lacking.add(at);
			if (lacking.has(at)) continue;
			const lines = await compare(head, revision.head);
			if (lines !== undefined) since.set(at, lines);
			for (const [made, regions] of reports) {
				const sides = { reported: Revision.parseKey(made)!.head, answered: head, now: revision.head };
				if (await lostSince(compare, sides, regions)) lost.add(canonicalJson([at, made, regions]));
			}
		}
		return new PresentChange({
			revision: Revision.key(revision),
			keys: revision.files.map(({ path }) => path),
			mergeBases: bases.length === 0 ? "none" : bases.length === 1 && bases[0] === revision.base ? "one" : "several",
			bases,
			changed,
			rows: new Map(reviewFiles(revision.files).map((file) => [file.path, diffRowsDigest(file)])),
			cited,
			moved,
			hunks: hunksOf(revision.files),
			code: (at, regions) => code.get(canonicalJson([at, regions])),
			newSince: (at, regions) => regions.some(({ path, ...span }) => since.get(at)?.gained(path, span).length),
			lostSince: (answered, made, regions) => lost.has(canonicalJson([answered, made, regions])),
			lacks: (at) => lacking.has(at),
			at: (made, path) => then.get(made)?.entries(path),
		});
	}

	/**
	 * A change given whole, for a reader with no clone. `moved` gives, for each head a record names, where each of its
	 * files that moved is now, or `null` where the caller cannot say; a head it leaves out counts as `null`. `code` maps
	 * the regions a dismissal or an injection attempt cited at a revision.
	 */
	static of(fields: {
		readonly revision: string;
		readonly keys: readonly string[];
		readonly mergeBases: MergeBases;
		readonly bases: readonly string[];
		readonly changed: TreePairs;
		readonly rows: Readonly<Record<string, string>>;
		readonly cited: TreePairs;
		readonly moved: Readonly<Record<string, Readonly<Record<string, string>> | null>>;
		readonly hunks: readonly ProvingHunk[];
		readonly code: CodeNow;
		readonly newSince?: PresentChange["newSince"];
		readonly lostSince?: PresentChange["lostSince"];
		readonly lacks?: PresentChange["lacks"];
		readonly at?: PresentChange["at"];
	}): PresentChange {
		const moved = Object.entries(fields.moved).map(
			([head, paths]) => [head, paths === null ? undefined : new Map(Object.entries(paths))] as const,
		);
		return new PresentChange({
			...fields,
			rows: new Map(Object.entries(fields.rows)),
			moved: new Map(moved),
			newSince: fields.newSince ?? (() => false),
			lostSince: fields.lostSince ?? (() => false),
			lacks: fields.lacks ?? (() => false),
			at: fields.at ?? (() => undefined),
		});
	}

	/** The entries of the changed file keyed `key` now, `undefined` for one with no pair. */
	changed(key: string): FileEntries | undefined {
		return this.#changed.get(key) === undefined ? undefined : this.#changed.entries(key);
	}

	rows(key: string): string | undefined {
		return this.#rows.get(key);
	}

	/**
	 * Whether a debt on `path`, as the head `from` held it, falls on the key `key` now: `path` itself, and where git says
	 * the file went. The old path keeps it, since the lenses that apply where the file went may not include the one that
	 * owes it. Where git could not say, or `from` was looked up nowhere, every key, since a rewrite can move content into a
	 * file modified at its own path.
	 */
	reaches(from: string, path: string, key: string): boolean {
		const moved = this.#moved.get(from);
		return key === path || moved === undefined || key === moved.get(path);
	}

	/** Where git says `path`, as the head `from` held it, is now, or `undefined` where git could not say. */
	now(from: string, path: string): string | undefined {
		const moved = this.#moved.get(from);
		return moved === undefined ? undefined : (moved.get(path) ?? path);
	}

	/** Whether every entry `cited` names was at `revision` what it is now. */
	readAsNow(revision: string, cited: readonly FileEntries[]): boolean {
		return cited.every(({ path }) => {
			const entry = this.at(revision, path);
			return entry !== undefined && same(entry, this.cited(path));
		});
	}

	/** The entries of `path` now, as a record that cites it states them. */
	cited(path: string): FileEntries | undefined {
		return this.#cited.get(path) === undefined ? undefined : this.#cited.entries(path);
	}
}

/** A lens record a round of its own revision names: its reads, and whether they may cover (rules 1 and 2). */
class CountedRead {
	readonly id: string;
	readonly revision: string;
	// The head the run read: a round names the record, and a round names its revision.
	readonly head: string;
	readonly payload: LensPayload;
	readonly shown: readonly Shown[];

	constructor(record: SharedRecord, payload: LensPayload, shown: readonly Shown[]) {
		this.id = record.id;
		this.revision = record.revision!;
		this.head = Revision.parseKey(record.revision!)!.head;
		this.payload = payload;
		this.shown = shown;
	}

	/**
	 * Rule 2: only a finished run whose check ran covers; a null check bars its reads and not its sightings. A run its
	 * findings budget capped has not finished: M5 counts a run its budget ended, and names no cap.
	 */
	finished(): boolean {
		const { outcome, check } = this.payload;
		return outcome.status === "done" && outcome.capped === null && check?.status === "ran";
	}

	/**
	 * Whether the record is `lens`'s, among the `variants` of its name: the variant its version names, else the one whose
	 * digest it was shown `path` under. A record that names none is every variant's.
	 */
	speaksFor(lens: Variant, path: string, variants: readonly Variant[]): boolean {
		if (this.payload.name !== lens.name) return false;
		const policy = this.shown.find((shown) => shown.path === path)?.policy;
		const owner =
			variants.find(({ version }) => version === this.payload.version) ??
			variants.find(({ digest }) => digest !== undefined && digest === policy);
		return owner === undefined || owner.version === lens.version;
	}
}

// Whether a lens record's payload is of a version whose sightings state their cited entries: 4, or 5, which keeps every
// field of 4. A test for 4 alone would skip a version 5 record's sightings and injection flags.
const citesEntries = (payload: { v?: unknown }) => payload.v === 4 || payload.v === 5;

// A finding a counted record sighted, with the entries it states of each file it cites.
class Sighting {
	readonly record: CountedRead;
	readonly finding: Finding;
	/** The finding as the record holds it. */
	readonly stored: unknown;
	readonly citation: FindingCitation;
	readonly cited: readonly FileEntries[];
	// The report as its record holds it, by which a claim's `from` names it.
	readonly key: FindingKey;

	constructor(record: CountedRead, stored: unknown, cited: readonly FileEntries[]) {
		this.record = record;
		this.stored = stored;
		const finding = Finding.parse(stored);
		this.finding = finding;
		this.citation = FindingCitation.from(finding);
		this.cited = cited;
		this.key = FindingKey.of(record.id, stored);
	}

	// Whether only a judgement shown this sighting's own probes can close it: a probing run's, not its planner's.
	probing(): boolean {
		return this.record.payload.probe && !(this.finding.properties.source.version ?? "").endsWith("@planner");
	}

	// Whether it is advice, by the maintainer's ruling "901 quick stays advice": no verifier follows the level its run was
	// at. The setting the lens has now decides, over every changed file and the sighting's own, where `covering` gives the
	// lenses of each; where the lens or its level no longer covers the sighting's own file, every level but `quick` has a
	// verifier, or a push could make a finding advice by moving its file. One judges what a run that moved on to a deeper
	// run reported, and none what a run its ceiling stopped did.
	advises(present: PresentChange, covering: (path: string) => readonly Lens[]): boolean {
		const { name, level, outcome } = this.record.payload;
		if (outcome.status === "done" && outcome.escalation !== null && outcome.escalation.to !== null) return false;
		const settings = (paths: readonly string[]) =>
			paths.flatMap(covering).flatMap((lens) => (lens.name === name ? (lens.levels[level] ?? []) : []));
		const own = settings(this.paths(present));
		if (own.length === 0 && level !== "quick") return false;
		return ![...own, ...settings(present.keys)].some(({ verify }) => verify);
	}

	/** Rule 4: each file it cites is at its entries now; the record's validation holds that it cites every file its finding does (1d). */
	stands(present: PresentChange): boolean {
		return this.cited.every((entry) => same(entry, present.cited(entry.path)));
	}

	// Whether the change it was reported on is undone, which ends it with no one asked: its file held a change, and no file
	// it cites holds one now. A file that moved leaves its old path as the base has it too, so git must say it did not.
	undone(present: PresentChange): boolean {
		const held = ({ base, head }: FileEntries) => canonicalJson(base) !== canonicalJson(head);
		return (
			this.cited.some((entry) => entry.path === this.citation.path && held(entry)) &&
			this.cited.every(({ path }) => {
				const now = present.cited(path);
				return now !== undefined && !held(now) && present.now(this.record.head, path) === path;
			})
		);
	}

	// The lines it cites as they are now, or `undefined` once one is touched: a standing sighting's are where it cites
	// them, since each file is at its entries.
	regions(present: PresentChange): CitedRegion[] | undefined {
		const cited = this.finding.regions();
		return this.stands(present) ? cited : present.code(this.record.revision, cited)?.now();
	}

	// The paths whose policy says whether its lens still applies: a standing sighting's file is where it cites it, and a
	// fallen one's is followed through renames. Where git cannot say, it is every changed file and none outside the change.
	paths(present: PresentChange): string[] {
		const { path } = this.citation;
		if (this.stands(present)) return [path];
		const now = present.now(this.record.head, path);
		const keys = present.keys.filter((key) => present.reaches(this.record.head, path, key));
		return now === undefined ? keys : [...keys, now];
	}

	// Whether the sighting has fallen and its file, followed through renames from the run's head, is `key` now.
	fallenAt(present: PresentChange, key: string): boolean {
		return present.reaches(this.record.head, this.citation.path, key) && !this.stands(present);
	}
}

// A claim of a verification record, the revision it judged at, and the records the rounds that name it name beside it.
type Judged = {
	readonly id: string;
	readonly revision: string | undefined;
	readonly claim: CountedClaim;
	readonly named: ReadonlySet<string>;
};

/** The records of one changeset that count: each read a round of its own revision names, and its judgements. */
class CountedRecords {
	readonly reads: readonly CountedRead[];
	/** The sightings the review counts: an escalated run's settled the ones its quick run reported. */
	readonly sightings: readonly Sighting[];
	// The same, with those of each lens record no round names: a review cut off before its round was written still
	// reported what it did, which no silent rerun takes back.
	readonly reported: readonly Sighting[];
	// Every report of planted text in a lens record of the changeset, whether or not a round names the record, an
	// escalation settled the report or it answers a fix check: a run that met such text met it whatever followed.
	readonly planted: readonly Sighting[];
	// The ones no dismissal can match: a record before version 4 states no entries, and one with no revision no head.
	readonly unanswerable: readonly PlantedReport[];
	// Whether the changeset holds a lens record, named or not, of a payload version before 4, which cannot say what its lens
	// met, so no fix check ends a debt, by the maintainer's ruling "847 injection changeset" of 2026-12-19.
	readonly barsChecks: boolean;
	// Each record a record of the changeset names that it does not hold, by the record that names it and then by its own ID.
	readonly missing: readonly MissingRecord[];
	readonly claims: readonly Judged[];
	// Each claim that does not refute its report, in any verification record of the changeset, named by a round or not.
	readonly doubts: readonly Omit<Judged, "named">[];
	readonly dismissals: readonly { record: SharedRecord; payload: DismissalPayload }[];
	readonly legacyDismissals: number;
	/** Each lens and verification record that counts, by ID, with the rounds that make it count and their accounts. */
	readonly vouchers: ReadonlyMap<string, ReadonlySet<string>>;

	private constructor(fields: Omit<CountedRecords, "silentOn" | "reportedOn">) {
		this.reads = fields.reads;
		this.sightings = fields.sightings;
		this.reported = fields.reported;
		this.planted = fields.planted;
		this.unanswerable = fields.unanswerable;
		this.barsChecks = fields.barsChecks;
		this.missing = fields.missing;
		this.claims = fields.claims;
		this.doubts = fields.doubts;
		this.dismissals = fields.dismissals;
		this.legacyDismissals = fields.legacyDismissals;
		this.vouchers = fields.vouchers;
	}

	// Whether a lens has read `sighting`'s code again and said nothing: one of `covering`, its runs that cover the
	// finding's file, read it with every edit in place, and none of its runs reported the finding on that same code. So a
	// silent rerun clears nothing the lens reported there. `speaks` says which runs are the lens's, finished or not and named
	// by a round or not, since a run that stopped early still reported what it did. Only a run a complete round names covers.
	// A quick run whose deeper run settled its report made none.
	silentOn(
		sighting: Sighting,
		present: PresentChange,
		covering: readonly CountedRead[],
		speaks: (run: CountedRead) => boolean,
	): boolean {
		// Its own file alone would not say so: a read made before another cited file changed still covers it.
		return (
			covering.some((run) => present.readAsNow(run.revision, sighting.cited)) &&
			!this.reportedOn(sighting, present, speaks)
		);
	}

	// Whether one of the runs `speaks` picks reported `sighting`'s finding on the code it cites as that code is now. It did
	// unless git, or the report's own entries where git holds no such commit, show other code.
	reportedOn(sighting: Sighting, present: PresentChange, speaks: (run: CountedRead) => boolean): boolean {
		const elsewhere = ({ record, cited }: Sighting) =>
			sighting.cited.some(({ path }) => {
				const entry = present.at(record.revision, path) ?? cited.find((each) => each.path === path);
				return entry !== undefined && !same(entry, present.cited(path));
			});
		return this.reported.some(
			(each) => each.finding.id === sighting.finding.id && speaks(each.record) && !elsewhere(each),
		);
	}

	static of(records: RecordSet, changeset: string): CountedRecords {
		const own = records.records().filter((record) => record.changeset === changeset);
		// Only a round has a manifest, and the set is asked only of lens and verification records, whose IDs no other record shares.
		// A round missing any record it names is not reviewed, so it names nothing. Each record a round of its own revision
		// names is held with every record such rounds name beside it, since a claim's probes must be its own round's.
		const held = new Set(own.map(({ id }) => id));
		const missing: MissingRecord[] = [];
		const beside = new Map<string, Set<string>>();
		const rounds = new Map<string, Set<string>>();
		for (const record of own) {
			const manifest = record.manifest();
			const unread = records.missing(record).map(({ id }) => id);
			const unheld = recordsNamed(record).filter((id) => !held.has(id));
			for (const id of sorted([...unread, ...unheld])) missing.push({ namedBy: record.id, record: id });
			if (manifest === undefined) continue;
			const read = unread.length > 0 ? [] : manifest.read;
			const accounts = read.filter(({ kind }) => kind === "account").map(({ id }) => id);
			for (const { key, id } of read) {
				const naming = canonicalJson([record.revision ?? null, key, id]);
				beside.set(naming, new Set([...(beside.get(naming) ?? []), ...read.map((each) => each.id)]));
				rounds.set(naming, new Set([...(rounds.get(naming) ?? []), record.id, ...accounts]));
			}
		}
		const vouchers = new Map<string, ReadonlySet<string>>();
		// Each lens run a round names, by its record's ID, as an escalation names the run it moved to.
		const runs = new Map(
			own.flatMap((record): [string, string][] => {
				const { name, version, level } = record.payload as LensPayload;
				return record.kind === "lens" ? [[record.id, `${name}@${version}@${level}`]] : [];
			}),
		);
		const reads: CountedRead[] = [];
		const sightings: Sighting[] = [];
		const reported: Sighting[] = [];
		const planted: Sighting[] = [];
		const unanswerable: PlantedReport[] = [];
		let barsChecks = false;
		const claims: Judged[] = [];
		const doubts: Omit<Judged, "named">[] = [];
		const dismissals: { record: SharedRecord; payload: DismissalPayload }[] = [];
		let legacyDismissals = 0;
		for (const record of own) {
			const payload = record.payload as { v?: unknown };
			const naming = canonicalJson([record.revision ?? null, record.key, record.id]);
			const named = beside.get(naming);
			if (named !== undefined) vouchers.set(record.id, rounds.get(naming)!);
			if (record.kind === "lens") {
				const reports = lensFindings(payload as LensPayload)
					.map((each) => Finding.parse(each))
					.filter((report) => report.injectionAttempt());
				const cites = citesEntries(payload);
				if (!cites || record.revision === undefined)
					unanswerable.push(...reports.map(({ id }) => ({ record: record.id, finding: id })));
				// A lens record of an earlier payload version has no delivery, and its sightings cite nothing.
				if (!cites) barsChecks = true;
				if (!cites || record.revision === undefined) continue;
				const lens = payload as LensPayload;
				// An answer also states the files of the report it answers. A flag keeps its own alone, as a dismissal of it states.
				const flagged = (lens.v === 5 ? lens.checked : []).map(({ finding, cited }) => {
					const own = Finding.parse(finding).cited();
					return { finding, cited: cited.filter(({ path }) => own.includes(path)) };
				});
				// A v4 record with no delivery has no read to cover from, and its sightings still stand.
				const read = new CountedRead(record, lens, lens.delivery?.shown ?? []);
				const each = lens.sightings.map(({ finding, cited }) => new Sighting(read, finding, cited));
				const answers = flagged.map(({ finding, cited }) => new Sighting(read, finding, cited));
				planted.push(...[...each, ...answers].filter(({ citation }) => citation.injection));
				// An escalated run restated, refuted or left standing each finding its quick run carried, and only those it left
				// count, as the host's verdict counts them. Without the escalated run's record nothing shows that, so all count.
				const escalation = lens.outcome.status === "done" ? lens.outcome.escalation : null;
				const settled = escalation !== null && [...(named ?? [])].some((id) => runs.get(id) === escalation.to);
				const kept = each.filter(({ finding }) => !settled || escalation.kept.includes(finding.id));
				reported.push(...kept);
				if (named === undefined) continue;
				if (lens.delivery !== null) reads.push(read);
				sightings.push(...kept);
			} else if (record.kind === "verification")
				for (const claim of citingClaims(payload) as readonly CountedClaim[]) {
					const { id, revision } = record;
					if (named !== undefined) claims.push({ id, revision, claim, named });
					if (claim.verification.verdict !== "refuted") doubts.push({ id, revision, claim });
				}
			else if (record.kind === "dismissal") {
				if (payload.v !== 2) legacyDismissals++;
				else if (sightedBy(payload as DismissalPayload) === record.key)
					dismissals.push({ record, payload: payload as DismissalPayload });
			}
		}
		return new CountedRecords({
			reads,
			sightings,
			reported,
			planted,
			unanswerable,
			barsChecks,
			missing,
			claims,
			doubts,
			dismissals,
			legacyDismissals,
			vouchers,
		});
	}
}

// A claim that judges a sighting now, the ID of its verification record and the revision it judged at.
type Closing = { readonly record: string; readonly revision: string | undefined; readonly claim: CountedClaim };

const refutes = ({ claim }: Pick<Closing, "claim">) => claim.verification.verdict === "refuted";

// The lines of the head a claim's evidence names, as the verifier read them.
const namedLines = ({ verification }: CountedClaim): CitedRegion[] =>
	(verification.evidence ?? [])
		.filter(({ revision, role }) => revision === "head" && role === "cause")
		.map(({ file, startLine, endLine = startLine }) => ({ path: file, side: "head", startLine, endLine }));

/** Which verifications, refutations and dismissals apply to each standing finding now (rule 5). */
class Judgements {
	readonly #records: CountedRecords;
	readonly #present: PresentChange;
	readonly #verifier: (model: string) => boolean;

	constructor(records: CountedRecords, present: PresentChange, verifier: (model: string) => boolean) {
		this.#records = records;
		this.#present = present;
		this.#verifier = verifier;
	}

	// The host's rule for one sighting: the code the dismissal rests on is untouched now, the sighting cites only lines
	// inside it, and its trigger is the one the dismissal accepted.
	#covers(
		{ sighting, trigger, mitigating }: DismissalPayload,
		{ finding, cited }: { readonly finding: Finding; readonly cited: readonly CitedRegion[] | undefined },
	): boolean {
		const code = this.#present.code(sighting.revision, Finding.parse(sighting.finding).regions());
		return (
			code?.untouched() === true &&
			cited !== undefined &&
			code.covers(cited) &&
			mitigating.every((entry) => same(entry, this.#present.cited(entry.path))) &&
			sharedDismissalHolds({ trigger }, [finding], this.#present.hunks)
		);
	}

	// What closes each of the finding's open sightings: a claim `closing` gives for it, or a dismissal `dismissing` does.
	// The finding is decided only once every open sighting is closed.
	of(
		sightings: readonly Sighting[],
		closing: (sighting: Sighting) => readonly Closing[],
		dismissing: (sighting: Sighting) => readonly string[],
	): Omit<ReadFinding, "id" | "standing" | "sightings" | "candidate" | "advice" | "awaits" | "owes"> {
		const verified: string[] = [];
		const refuted: string[] = [];
		const dismissed: string[] = [];
		const open: Sighting[] = [];
		let byDismissal = 0;
		for (const sighting of sightings) {
			const claims = closing(sighting);
			const dismissals = dismissing(sighting);
			if (claims.length === 0 && dismissals.length === 0) open.push(sighting);
			if (dismissals.length > 0) byDismissal++;
			dismissed.push(...dismissals);
			for (const { record, claim } of claims)
				(claim.verification.verdict === "refuted" ? refuted : verified).push(record);
		}
		if (open.length > 0) return { verified: [], refuted: [], dismissed: [], open: namesOf(open) };
		return {
			verified: sorted(verified),
			refuted: verified.length > 0 ? [] : sorted(refuted),
			// It reads dismissed only when dismissals close every sighting; a dismissal of one never hides another's judgement.
			dismissed: byDismissal === sightings.length ? sorted(dismissed) : [],
			open: [],
		};
	}

	// The claims that judge `sighting` now: the refutations that outweigh every other answer it had, or else those answers.
	closing(sighting: Sighting): readonly Closing[] {
		const doubts = this.doubts(sighting);
		const claims = this.#records.claims.filter((each) => this.#applies(each, sighting));
		const refuting = claims.filter(
			(each) => refutes(each) && doubts.every((doubt) => this.#settles(each.claim, doubt, sighting)),
		);
		return (refuting.length > 0 ? refuting : claims.filter((each) => !refutes(each))).map(
			({ id, revision, claim }) => ({ record: id, revision, claim }),
		);
	}

	// Whether a verifier ever judged `sighting`, though its claim may no longer apply. A claim on a fix check names the
	// sighting too: one that refutes it says only that it is fixed, and any other says it still stands.
	everJudged(sighting: Sighting): boolean {
		return this.#records.claims.some(
			({ claim }) =>
				(claim.checks === undefined || claim.verification.verdict !== "refuted") &&
				(claim.from ?? []).some((pair) => sighting.key.names(pair)),
		);
	}

	// Every answer `sighting` had that did not refute it, whatever became of the files it rests on.
	doubts(sighting: Sighting): readonly Omit<Judged, "named">[] {
		return this.#records.doubts.filter(({ claim }) => (claim.from ?? []).some((pair) => sighting.key.names(pair)));
	}

	// Whether a refutation of `sighting` outweighs `doubt`: it names the doubt's record and cites every file the doubt does,
	// and it names a line new since, or a line the sighting cites was deleted since. Without that, asking again about the
	// same code until a verifier errs would close a finding nobody fixed. Against a commit the clone lacks no line can be
	// compared, so a file the sighting cites must be edited in place.
	#settles(claim: CountedClaim, doubt: Omit<Judged, "named">, sighting: Sighting): boolean {
		return (
			(claim.doubts ?? []).includes(doubt.id) &&
			doubt.claim.cited.every(({ path }) => claim.cited.some((each) => each.path === path)) &&
			(doubt.revision === undefined || this.#present.lacks(doubt.revision)
				? doubt.claim.cited.some(
						(entry) =>
							sighting.cited.some(({ path }) => path === entry.path) &&
							editedInPlace(entry, this.#present.cited(entry.path)),
					)
				: this.#present.newSince(doubt.revision, namedLines(claim)) ||
					this.#present.lostSince(doubt.revision, sighting.record.revision, sighting.finding.regions()))
		);
	}

	// A claim judges a sighting its `from` names, by record and hash, under the sighting's own source, when it cites every
	// path the sighting does and every entry it cites is the present one. A probing sighting also needs its record in
	// `probed`, and in `named`, the records named beside the claim's by the rounds that count it. One the committed
	// verifier route would not run, or an earlier verifier wrote, judges nothing, and neither does one on a lens's own fix
	// check, in `checks`, which nothing writes.
	#applies({ claim, named }: Judged, sighting: Sighting): boolean {
		const { source } = sighting.finding.properties;
		return (
			claim.id === sighting.finding.id &&
			claim.checks === undefined &&
			(claim.from ?? []).some((pair) => sighting.key.names(pair)) &&
			(!sighting.probing() ||
				((claim.probed ?? []).includes(sighting.record.id) && named.has(sighting.record.id))) &&
			claim.source.check === source.check &&
			(claim.source.version ?? null) === (source.version ?? null) &&
			sighting.cited.every(({ path }) => claim.cited.some((each) => each.path === path)) &&
			claim.cited.every((entry) => same(entry, this.#present.cited(entry.path))) &&
			typeof claim.verification.model === "string" &&
			this.#verifier(claim.verification.model) &&
			claim.verification.version === verifierVersion
		);
	}

	// The IDs of the dismissals that apply to `sighting`.
	dismissed(sighting: Sighting): string[] {
		return this.covering(sighting.finding, sighting.regions(this.#present)).map(({ record }) => record);
	}

	// The dismissals of the finding that cover a report of it citing `cited` now, in record ID order.
	covering(finding: Finding, cited: readonly CitedRegion[] | undefined): SharedDismissalRecord[] {
		return this.#said(finding.id)
			.filter(({ payload }) => this.#covers(payload, { finding, cited }))
			.map(({ record, payload }) => sharedDismissal(record, payload));
	}

	// What closes `sighting` alone: a dismissal first, whatever judged it, then a confirming claim before a refuting one.
	settle(sighting: Sighting, advice: boolean, closing: readonly Closing[]): SettledSighting {
		const dismissals = this.covering(sighting.finding, sighting.regions(this.#present));
		const claims = closing.map(({ claim }) => claim);
		// Two verifiers can differ on one report, so each keeps its say, and the round takes the strictest.
		const holding = claims.filter(({ verification }) => verification.verdict !== "refuted");
		const judged = holding.length === 0 ? "refuted" : "verified";
		const state = dismissals.length > 0 ? "dismissed" : claims.length > 0 ? judged : advice ? "advice" : "open";
		const judging = state === "dismissed" ? [] : holding.length === 0 ? claims : holding;
		return {
			...sighting.key.pair(),
			state,
			sighting: sighting.stored as StoredFinding,
			claims: judging as unknown as VerificationClaim[],
			dismissals,
		};
	}

	// Two people can disagree, and any other kind says the report is right. That stays said wherever its lines or its
	// mitigating file went, or the change's author could edit them and leave the false alarm alone.
	falseAlarms(sighting: Sighting): string[] {
		const { id } = sighting.finding;
		const opposed = this.#said(id).some(({ payload }) => payload.kind !== "false-positive");
		return opposed ? [] : this.dismissed(sighting);
	}

	// The dismissals of `id` nothing replaced. One replaces an earlier one it names at equal cited entries where either
	// answered every line the other did. Otherwise a sighting on other lines still rests on the earlier.
	#said(id: string) {
		const slot = this.#records.dismissals.filter(({ record }) => record.key === id);
		const answered = (each: DismissalPayload) => Finding.parse(each.sighting.finding).regions();
		const holds = (one: DismissalPayload, two: DismissalPayload) =>
			DismissedCode.atRevision(answered(one)).covers(answered(two));
		return slot.filter(({ record, payload }) => {
			const citing = canonicalJson(payload.cited);
			return !slot.some(
				(other) =>
					other.record.supersedes.includes(record.id) &&
					canonicalJson(other.payload.cited) === citing &&
					(holds(other.payload, payload) || holds(payload, other.payload)),
			);
		});
	}
}

// Rule 7, by the maintainer's ruling "791 simple rule" of 2026-12-26: while a report of planted text is unanswered, no
// run of the changeset counts, whichever files it opened. Only a dismissal of the report as a false alarm answers it,
// so neither deleting the text nor a verifier's refutation does.
class PlantedText {
	readonly open: readonly PlantedReport[];
	// The sightings of `open`, but for the ones no dismissal can match.
	readonly sightings: readonly Sighting[];
	readonly answers: readonly string[];

	constructor(records: CountedRecords, judgements: Judgements) {
		const reports = records.planted.map((sighting) => ({ sighting, by: judgements.falseAlarms(sighting) }));
		this.sightings = reports.filter(({ by }) => by.length === 0).map(({ sighting }) => sighting);
		const open = [
			...records.unanswerable,
			...this.sightings.map(({ record, finding }) => ({ record: record.id, finding: finding.id })),
		];
		this.open = [...new Map(open.map((each) => [canonicalJson(each), each]))]
			.sort(([a], [b]) => (a < b ? -1 : 1))
			.map(([, each]) => each);
		this.answers = reports.flatMap(({ by }) => by);
	}
}

/** Rule 8, by the maintainer's ruling of 2026-12-12 ("count it"): a run its budget ended covers, and is counted. */
function stoppedShort(read: CountedRead): boolean {
	const { outcome, check } = read.payload;
	return (outcome.status === "done" && outcome.budgetEnded !== null) || (check?.budgetEnded ?? null) !== null;
}

/**
 * Computes from a changeset's shared records alone what each lens of the review's selection owes each changed file now,
 * which findings stand, and which judgements apply to them. It decides nothing: no round or status reads it yet.
 */
export class CoverageReader {
	readonly #counted: CountedRecords;

	private constructor(counted: CountedRecords) {
		this.#counted = counted;
	}

	/** The reader of `changeset`'s records in `records`; a record of another changeset never counts. */
	static of(records: RecordSet, changeset: string): CoverageReader {
		return new CoverageReader(CountedRecords.of(records, changeset));
	}

	/** The files outside the change that sightings sit in now, whose lenses {@link CoverageReader.read} asks the policy for. */
	unchangedFiles(present: PresentChange): string[] {
		const changed = new Set(present.keys);
		return sorted(new Set(this.#counted.sightings.flatMap((sighting) => sighting.paths(present)))).filter(
			(path) => !changed.has(path),
		);
	}

	/**
	 * The answer against `present`, the change as its clone holds it now, and `lenses`, the review's own lens selection
	 * with the policy digest of each file and lens. No answer depends on the order the records arrived in.
	 */
	read(present: PresentChange, lenses: Lenses): CoverageAnswer {
		const counted = this.#counted;
		const judgements = new Judgements(counted, present, (model) => lenses.verifierAccepts(model));
		const planted = new PlantedText(counted, judgements);
		// A lens has left the policy for a sighting when no present variant of its name applies to the file it cites now.
		const changed = new Set(present.keys);
		const covering = (path: string) => (changed.has(path) ? lenses.lenses(path) : lenses.unchanged(path));
		const left = (sighting: Sighting) =>
			!sighting
				.paths(present)
				.some((path) => covering(path).some(({ name }) => name === sighting.record.payload.name));
		// A removed lens's report advises too, by the maintainer's ruling "Removed lens advises", unless it is an injection
		// attempt, which waits for a person. A lens that only left the file never makes advice of a report a verifier judged,
		// whatever has changed since, or a push that moved the file would drop it. Where the lens still covers the file, the
		// settings `advises` reads decide, judged or not: a claim made beside a deeper report lapses with each verifier version.
		const advises = new Set(
			counted.sightings.filter(
				(sighting) =>
					(!sighting.citation.injection && lenses.removed(sighting.record.payload.name)) ||
					(sighting.advises(present, covering) && !(left(sighting) && judgements.everJudged(sighting))),
			),
		);
		// Advice never needed a judgement, so once a file it cites changes it leaves nothing to check, and it ends no judged
		// report's debt. An injection attempt does leave a debt, since a floor holds one at acknowledge though nobody judged
		// it, and advice like it ends that.
		const judged = counted.sightings.filter((sighting) => !advises.has(sighting) || sighting.citation.injection);
		// A fallen sighting's debt ends once a sighting of its finding by the variant stands again at its severity or higher,
		// unless a claim that applies to the re-sighting refutes it, by the maintainer's answer "855 refuted resight keeps debt".
		const resighted = (variant: { name: string; version: string }, fallen: Sighting) =>
			judged.some(
				(each) =>
					each.finding.id === fallen.finding.id &&
					(!advises.has(each) || advises.has(fallen)) &&
					each.record.payload.name === variant.name &&
					each.record.payload.version === variant.version &&
					each.stands(present) &&
					stricter(each.finding.original(), fallen.finding.original()) === each.finding.original() &&
					!judgements.closing(each).some(refutes),
			);
		// The maintainer's ruling "847 injection changeset": no fix check ends anything while a lens record before version 4
		// is held, or a report of planted text is unanswered.
		const barsChecks = counted.barsChecks || planted.open.length > 0;
		const owing = new Map<Sighting, "read" | "owed">();
		const confirmed = new Map<string, ReadCheck>();
		// Whether nothing is left for `variant` to read of a fallen report: it reported the finding again, the verifier says
		// the problem is still there, so the finding counts, or the verifier says it is gone and `silent` says the lens read
		// the same code again and did not report it.
		const ended = (
			variant: { name: string; version: string },
			fallen: Sighting,
			covering: readonly CountedRead[],
			speaks: (run: CountedRead) => boolean,
		) => {
			const claims = judgements.closing(fallen);
			if (resighted(variant, fallen) || claims.some((each) => !refutes(each))) return true;
			const [first] = claims;
			const whole = covering.filter((run) => !stoppedShort(run));
			if (first === undefined || barsChecks || !counted.silentOn(fallen, present, whole, speaks)) return false;
			const looks = whole.filter((run) => present.readAsNow(run.revision, fallen.cited)).map(({ id }) => id);
			const known = confirmed.get(fallen.key.text)?.rereads ?? [];
			confirmed.set(fallen.key.text, {
				finding: fallen.finding.id,
				sighting: fallen.key.pair(),
				rereads: sorted([...known, ...looks]),
				verification: first.record,
			});
			return true;
		};
		const { rows, stopped } = this.#rows(present, lenses, planted.open, judged, ended, owing);
		for (const [fallen, state] of owing) if (state === "owed") confirmed.delete(fallen.key.text);
		const ids = sorted(counted.sightings.map(({ finding }) => finding.id));
		const candidates: ReadCandidate[] = [];
		const settled: SettledSighting[] = [];
		// Nothing else said of an unanswered report of planted text closes it, and one a deeper run settled is shown too, so
		// there is always a finding to dismiss.
		const unanswered = new Map(planted.sightings.map((each) => [each.key.text, each]));
		const rested = [...rows.filter(({ owed }) => !owed).flatMap(({ coveredBy }) => coveredBy), ...planted.answers];
		const findings = ids.map((id): ReadFinding => {
			const standing = counted.sightings.filter((each) => each.finding.id === id && each.stands(present));
			// A fallen report no row can owe is in a file no lens reads, so the verifier's word alone settles it.
			const fallen = judged.filter((each) => {
				if (each.finding.id !== id || each.stands(present) || (!owing.has(each) && each.undone(present)))
					return false;
				if (owing.get(each) === "owed" || left(each)) return true;
				const claims = judgements.closing(each);
				return owing.has(each)
					? claims.some((claim) => !refutes(claim))
					: !resighted({ name: each.record.payload.name, version: each.record.payload.version }, each);
			});
			const owed = (sighting: Sighting) => owing.get(sighting) === "owed" && !sighting.stands(present);
			const removed = (sighting: Sighting) => lenses.removed(sighting.record.payload.name);
			// While every fix check is stopped, no refutation closes a report whose code changed.
			const barred = (sighting: Sighting) => barsChecks && !sighting.stands(present);
			const claimed = (sighting: Sighting) =>
				removed(sighting) || owed(sighting)
					? []
					: judgements.closing(sighting).filter((each) => !barred(sighting) || !refutes(each));
			// Whether a dismissal outlives a change to the file its lens owes a read of is issue #889's to say.
			const dismissing = (sighting: Sighting) => (owed(sighting) ? [] : judgements.dismissed(sighting));
			rested.push(
				...[...standing, ...fallen.filter((each) => claimed(each).length > 0)].flatMap((sighting) => [
					sighting.record.id,
					...claimed(sighting).map(({ record }) => record),
					...judgements.dismissed(sighting),
				]),
			);
			// A verifier may judge an open sighting, but no reader can show it a probing sighting's probes, which only its own
			// round holds, nor a removed lens's evidence; either keeps the finding undecided. A lens that only no longer covers
			// the finding's file will never look there again, so the verifier's word alone settles that one.
			// An answer that the problem is still there is asked for again at each new revision, since the fix can be in a file
			// the finding does not cite. A report of planted text whose lines changed is a person's to answer.
			const asked = [...standing, ...fallen].filter((sighting) => {
				const claims = judgements.closing(sighting);
				return (
					!sighting.probing() &&
					!removed(sighting) &&
					(sighting.stands(present) || !sighting.citation.injection) &&
					!claims.some((each) => refutes(each) || each.revision === present.revision) &&
					judgements.dismissed(sighting).length === 0
				);
			});
			const candidate = asked.some((sighting) => !advises.has(sighting));
			// A verifier asked about a deeper report is shown the advice beside it, as the review's own verifier is.
			const advice = standing.filter(
				(sighting) =>
					advises.has(sighting) &&
					!(candidate && asked.includes(sighting)) &&
					claimed(sighting).length === 0 &&
					judgements.dismissed(sighting).length === 0,
			);
			const state = judgements.of(
				[...standing, ...fallen].filter((sighting) => !advice.includes(sighting)),
				claimed,
				dismissing,
			);
			if (candidate)
				candidates.push({
					id,
					sightings: asked.map(({ record, stored, cited }) => ({ record: record.id, finding: stored, cited })),
					answers: sorted(asked.flatMap((sighting) => judgements.doubts(sighting).map((doubt) => doubt.id))),
				});
			const alone = new Map<string, SettledSighting>(
				[...standing, ...fallen].map((sighting) => [
					sighting.key.text,
					unanswered.has(sighting.key.text) || owed(sighting)
						? {
								...unsettled(sighting),
								state: advises.has(sighting) && !fallen.includes(sighting) ? "advice" : "open",
							}
						: judgements.settle(sighting, advises.has(sighting), claimed(sighting)),
				]),
			);
			settled.push(...alone.values());
			const open = [...standing, ...fallen].filter((each) => state.open.some((pair) => each.key.names(pair)));
			const gone = open.filter((each) => owed(each) && judgements.closing(each).some(refutes));
			const awaited = (): Awaited => {
				if (candidate) return "verifier";
				// Barred by planted text alone, one its lens no longer reads included, which owes no read.
				const held = open.some((each) => barred(each) && judgements.closing(each).some(refutes));
				if (held && !counted.barsChecks) return "planted";
				if (gone.length > 0 && !barsChecks) {
					const again =
						({ record: { payload } }: Sighting) =>
						(run: CountedRead) =>
							run.payload.name === payload.name;
					return gone.some((each) => counted.reportedOn(each, present, again(each))) ? "change" : "read";
				}
				return open.some((each) => each.stands(present) || each.citation.injection) ? "person" : "undo";
			};
			return {
				id,
				standing: standing.length > 0,
				awaits: open.length === 0 ? null : awaited(),
				owes: rows.flatMap(({ key, records }) =>
					fallen.some(
						(each) =>
							owed(each) && records.changedFinding?.includes(each.record.id) && each.fallenAt(present, key),
					)
						? [key]
						: [],
				),
				sightings: namesOf(standing),
				...state,
				// What closes another report of the finding says nothing of this text.
				...(advice.length === 0 ? {} : { refuted: [], dismissed: [] }),
				advice: namesOf(advice),
				candidate,
			};
		});
		const names = new Set(settled.map((each) => FindingKey.from(each).text));
		for (const [name, attempt] of unanswered) if (!names.has(name)) settled.push(unsettled(attempt));
		const checked = [...confirmed.values()];
		rested.push(...checked.flatMap(({ rereads, verification }) => [...rereads, verification]));
		return new CoverageAnswer({
			settled,
			covering: (finding) => judgements.covering(finding, finding.regions()),
			revision: present.revision,
			mergeBases: present.mergeBases,
			rows,
			findings,
			candidates,
			stoppedShort: stopped,
			legacyDismissals: counted.legacyDismissals,
			missing: counted.missing,
			checks: [...confirmed.keys()].sort().map((key) => confirmed.get(key)!),
			planted: planted.open,
			relied: sorted(rested.flatMap((record) => [record, ...(counted.vouchers.get(record) ?? [])])),
		});
	}

	// Each changed file's row for each lens that applies to it; `owing` gathers the fallen sightings a row owes a check for.
	#rows(
		present: PresentChange,
		lenses: Lenses,
		planted: readonly PlantedReport[],
		sightings: readonly Sighting[],
		ended: (
			variant: { name: string; version: string },
			fallen: Sighting,
			covering: readonly CountedRead[],
			speaks: (run: CountedRead) => boolean,
		) => boolean,
		owing: Map<Sighting, "read" | "owed">,
	): { rows: ReadRow[]; stopped: number } {
		const counted = this.#counted;
		let stopped = 0;
		const rows = (present.mergeBases === "none" ? [] : present.keys).flatMap((key) => {
			const applying = lenses.lenses(key).map((lens) => ({
				name: lens.name,
				version: lens.version,
				digest: lenses.digest(key, lens),
			}));
			const variants = applying.map(({ name, version, digest }) => ({ name, version, digest: digest?.value }));
			return applying.flatMap(({ digest, ...lens }): ReadRow[] => {
				const variant = { ...lens, digest: digest?.value };
				const named = variants.filter(({ name }) => name === lens.name);
				// A lens whose band's floor is `skip` owes the file nothing, so the owed set never turns on triage.
				const required = digest?.required;
				if (required === "skip") return [];
				const given = new Map<ReadReason, Set<string>>();
				const give = (reason: ReadReason, id?: string) => {
					const ids = given.get(reason) ?? new Set<string>();
					if (id !== undefined) ids.add(id);
					given.set(reason, ids);
				};
				const covering: CountedRead[] = [];
				for (const read of counted.reads) {
					if (!read.speaksFor(variant, key, named)) continue;
					const shown = read.shown.find(({ path }) => path === key);
					if (shown === undefined) continue;
					const reasons = reasonsFor(read, shown, present, digest, required);
					for (const reason of reasons) give(reason, read.id);
					if (reasons.length === 0) covering.push(read);
				}
				if (given.size === 0 && covering.length === 0) give("noRecord");
				for (const sighting of sightings)
					if (
						sighting.fallenAt(present, key) &&
						// The run was shown the finding's file under its own path, which a rename since may have changed.
						sighting.record.speaksFor(variant, sighting.citation.path, named)
					) {
						const over = ended(lens, sighting, covering, (run) => run.speaksFor(variant, key, named));
						if (!over || !owing.has(sighting)) owing.set(sighting, over ? "read" : "owed");
						if (!over) give("changedFinding", sighting.record.id);
					}
				for (const { record } of planted) give("injection", record);
				for (const { namedBy } of counted.missing) give("missingRecord", namedBy);
				if (present.mergeBases === "several") give("mergeBases");
				const owed =
					covering.length === 0 ||
					given.has("changedFinding") ||
					planted.length > 0 ||
					counted.missing.length > 0 ||
					present.mergeBases === "several";
				if (!owed) stopped += covering.filter(stoppedShort).length;
				const reasons = owed ? ([...given.keys()].sort() as ReadReason[]) : [];
				return [
					{
						key,
						lens: lens.name,
						version: lens.version,
						level: required ?? null,
						owed,
						reasons,
						records: Object.fromEntries(reasons.map((reason) => [reason, sorted(given.get(reason)!)])),
						coveredBy: sorted(covering.map(({ id }) => id)),
					},
				];
			});
		});
		return { rows, stopped };
	}
}

// Rule 3: why `read` does not cover the file it was shown as `shown`, none when it does.
function reasonsFor(
	read: CountedRead,
	shown: Shown,
	present: PresentChange,
	digest: ReturnType<Lenses["digest"]>,
	required: ScrutinyLevel | undefined,
): ReadReason[] {
	const { payload } = read;
	const delivery = payload.delivery!;
	const reasons: ReadReason[] = [];
	if (!read.finished()) reasons.push("unfinished");
	if (!shown.whole) reasons.push("partial");
	if (!same(shown, present.changed(shown.path)) || shown.rows !== present.rows(shown.path))
		reasons.push("fileChanged");
	if (delivery.coverageVersion !== coverageVersion) reasons.push("version");
	if (delivery.mergeBases !== 1) reasons.push("mergeBases");
	if (digest === undefined || shown.policy !== digest.value) reasons.push("digest");
	if (required === undefined || rank(payload.level) < rank(required)) reasons.push("level");
	// A run on its committed route records no lineage; its outcome names the model that answered.
	const model =
		payload.check?.lineage?.model ?? (payload.outcome.status === "done" ? payload.outcome.model : null) ?? undefined;
	if (digest === undefined || model === undefined || !digest.accepts(payload.level, model)) reasons.push("model");
	return reasons;
}
