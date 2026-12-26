import {
	type Changeset,
	ChangesetError,
	type CitedRegion,
	canonicalJson,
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
import {
	type AnsweredReport,
	AnsweredReports,
	citesEntries,
	flaggedBy,
	keptBy,
	type NamingDismissal,
	names,
	type TakenBack,
	type UnansweredDismissal,
} from "./answered-reports.ts";
import { DismissedCode, namingDismissal, RegionMaps, type SharedDismissalRecord } from "./dismissed-code.ts";
import { coverageVersion, FindingCitation, TreePairs } from "./file-coverage.ts";
import { acceptedTrigger, sharedDismissalHolds, type VerificationClaim } from "./findings.ts";
import { diffRowsDigest, hunksOf, reviewFiles } from "./lens-tools.ts";
import { PlantedLines } from "./planted-lines.ts";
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
	/**
	 * Its standing sightings that no judgement names, from a run at a level no verifier follows, as `quick` is by default.
	 * They are advice: no verifier is asked about them, and they leave the finding decided, though a floor still applies
	 * to it. While it has any, `refuted` and `dismissed` are empty.
	 */
	readonly advice: readonly FindingPair[];
}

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
}

/**
 * A confirmed fix check that closes a standing sighting, or ends one lens variant's debt for a fallen one, which another
 * variant can still owe: the finding, the report it checks, the checking lens record and the verification that confirmed it.
 */
export interface ReadCheck {
	readonly finding: string;
	readonly sighting: FindingPair;
	readonly checking: string;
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
	readonly v: 3;
	readonly revision: string;
	readonly records: PlanInputs["records"];
	readonly rows: readonly ReadRow[];
	readonly findings: readonly Omit<ReadFinding, "standing" | "sightings">[];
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
	/** The dismissals of the changeset an earlier Melian wrote, which copied their finding and close nothing. */
	readonly legacyDismissals: number;
	/** The dismissals that name the reports they answer, and none that was found, in record ID order. */
	readonly unanswered: readonly UnansweredDismissal[];
	/** Each dismissal that called planted text real, and that a later false alarm takes back. */
	readonly takenBack: readonly TakenBack[];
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
	 * Each report of planted text a person called real once its lines were gone, with the revisions they said so at. Only
	 * runs at one of those, or with one in their history, count.
	 */
	readonly removed: readonly RemovedReport[];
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
		this.unanswered = fields.unanswered;
		this.takenBack = fields.takenBack;
		this.checks = fields.checks;
		this.missing = fields.missing;
		this.planted = fields.planted;
		this.removed = fields.removed;
		this.relied = fields.relied;
		this.settled = fields.settled;
		this.covering = fields.covering;
	}

	/**
	 * The plan a round of this change acts on, by [the plan decision](../../../docs/decisions/2026-12-13-a-plan-names-what-it-was-computed-from.md):
	 * what it was computed from, each row, each finding that stands or is open with the judgements that apply and its open
	 * sightings and its advice, and the candidates. Version 2 added the open findings and sightings, and version 3 the advice.
	 * Every list is in a fixed order, so the same inputs give the same canonical JSON.
	 */
	plan(inputs: PlanInputs): CoveragePlan {
		return {
			v: 3,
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
					? `no sighting stands; not reviewed while ${open} stays open`
					: finding.dismissed.length > 0
						? `no sighting stands; dismissed by ${finding.dismissed.join(", ")}`
						: "no sighting stands"
				: !finding.candidate && finding.open.length > 0
					? `not reviewed while ${open} stays open`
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
					`finding ${check.finding}: report ${check.sighting.finding} of ${check.sighting.record} checked fixed by ${check.checking}, confirmed by ${check.verification}`,
				),
			);
		if (this.missing.length > 0) {
			lines.push("No review counts while the store lacks a record another record names, so every row is owed.");
			for (const { namedBy, record } of this.missing) lines.push(`missing record ${record}, named by ${namedBy}`);
			lines.push(
				"Restore each from a store that holds it. If one is gone for good, open a new pull request from the same branch, whose records are its own. A range needs a full review, without --owed-from.",
			);
		}
		if (this.planted.length > 0) {
			lines.push("No review counts until a person answers each report of planted text, so every row is owed.");
			for (const { record, finding } of this.planted)
				lines.push(visible(`planted text: finding ${finding}, reported in ${record}`));
			lines.push(
				"If a report is a false alarm, melian dismiss <range|#pr> <finding> --kind false-positive --reason <text> --records <store> ends it, whether or not this machine reviewed the change.",
				"If it was right, push a commit that removes the text, then run the same command with --kind wont-fix. Only reviews from that commit on then count.",
			);
		}
		for (const { record, finding, since } of this.removed) {
			const heads = since.map((revision) => Revision.parseKey(revision)!.head).join(" or ");
			lines.push(
				visible(
					`planted text removed: finding ${finding}, reported in ${record}; only reviews from ${heads} on count`,
				),
			);
		}
		if (this.mergeBases === "several")
			lines.push("Every file is owed: the change has several merge bases, or one that is not the revision's base.");
		if (this.mergeBases === "none")
			lines.push("No merge base: the head shares no history with its base. Fetch the history or fix the base.");
		lines.push(`${this.stoppedShort} covered reads came from runs their budget ended.`);
		if (this.legacyDismissals > 0)
			lines.push(`${this.legacyDismissals} dismissals in the older form close nothing; make each again.`);
		for (const { record, finding, reasons } of this.unanswered)
			lines.push(visible(`dismissal ${record} of ${finding} applies to nothing: ${reasons.join("; ")}`));
		for (const { finding, record, by, alarm, alarmBy } of this.takenBack)
			lines.push(
				visible(
					`dismissal ${record} of ${finding} by ${by} is taken back by the false alarm ${alarm} by ${alarmBy}`,
				),
			);
		return `${lines.join("\n")}\n`;
	}
}

/** A report of planted text no person has answered: the lens record that holds it, and its finding's ID. */
export type PlantedReport = { readonly record: string; readonly finding: string };

/** A report of planted text a person called real once it was gone, and the revisions they said so at, sorted. */
export type RemovedReport = PlantedReport & { readonly since: readonly string[] };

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
// A fallen sighting, closed by the dismissals that name it, or open when none does.
const waived = (sighting: Sighting, dismissals: readonly SharedDismissalRecord[]): SettledSighting =>
	dismissals.length === 0 ? unsettled(sighting) : { ...unsettled(sighting), state: "dismissed", dismissals };
const sorted = (values: Iterable<string>) => [...new Set(values)].sort();
const namesOf = (sightings: readonly Sighting[]): FindingPair[] => {
	const keys = new Map(sightings.map(({ key }) => [key.text, key]));
	return sorted(keys.keys()).map((text) => keys.get(text)!.pair());
};
// Claims state the entries they cite from version 4 on. The CLI reads its record set under reviewPayloads, which
// refuses a version past the newest, so each later version, version 5 with its members included, reads here as 4 did.
const citingClaims = (payload: { v?: unknown }): VerificationPayload["claims"] =>
	(payload.v as number) >= 4 ? (payload as VerificationPayload).claims : [];

const regular = ({ base, head }: FileEntries) =>
	[base, head].every((entry) => entry === null || entry.mode === "100644" || entry.mode === "100755");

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

// Whether each file a dismissal says handles the defect was a regular file at its revision's head and is as it was then. A
// path git cannot read, such as one outside the repository, is no file, and leaves every other dismissal to be read.
async function mitigates(
	repoRoot: string,
	{ revision, mitigatedBy }: NamingDismissal["payload"],
	present: { readonly base: string; readonly head: string },
): Promise<boolean> {
	if (mitigatedBy === null) return true;
	const { base, head } = Revision.parseKey(revision)!;
	const [then, now] = await Promise.all([
		entriesAt(repoRoot, base, head, mitigatedBy),
		entriesAt(repoRoot, present.base, present.head, mitigatedBy),
	]);
	return mitigatedBy.every((path) => {
		const entry = then?.entries(path);
		return entry !== undefined && entry.head !== null && regular(entry) && same(entry, now?.entries(path));
	});
}

// Regions seen at a revision, a {@link Revision.key}, mapped to the present one.
type CodeNow = (revision: string, regions: readonly CitedRegion[]) => DismissedCode;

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
	/** Where regions a dismissal or an injection attempt cited at a revision are now. It is asked of no others. */
	readonly code: CodeNow;
	/**
	 * The entries of `path` at a revision a dismissal that names its reports was made at, or a lens run read, `undefined`
	 * where git holds no such revision. It is asked of the files those reports cite, of each file their debt fell on, and of the changed files.
	 */
	readonly at: (revision: string, path: string) => FileEntries | undefined;
	/** Where git says `path`, as the head `from` held it, was at `revision`, or `undefined` where git could not say. */
	readonly wasAt: (from: string, revision: string, path: string) => string | undefined;
	/** The IDs of the dismissals whose every mitigating file was a regular file when it was made, and is as it was then. */
	readonly mitigated: ReadonlySet<string>;
	/** Where the lines of each report of planted text a person called real stand. */
	readonly planted: PlantedLines;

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
		at: PresentChange["at"];
		wasAt: PresentChange["wasAt"];
		mitigated: ReadonlySet<string>;
		planted: PlantedLines;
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
		this.at = fields.at;
		this.wasAt = fields.wasAt;
		this.mitigated = fields.mitigated;
		this.planted = fields.planted;
	}

	/**
	 * Reads `changeset` now from its clone, with the entries of every path a record of it in `records` cites, and the
	 * lines each of its dismissals and injection attempts cites, mapped to now. The lookup of where each run's files moved shares one deadline, `deadlineMs` by `clock`; a head past it is looked up nowhere.
	 * The reports a dismissal names are looked up in `store`, which is `records` unless given.
	 */
	static async read(
		changeset: Changeset,
		records: RecordSet,
		lookup: { readonly deadlineMs?: number; readonly clock?: () => number; readonly store?: RecordSet } = {},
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
		for (const record of records.records()) {
			if (record.changeset !== changeset.id) continue;
			const payload = record.payload as { v?: unknown };
			// Every record of a round shares its revision, so any of them names the head its lens records read.
			if (record.revision !== undefined) {
				heads.add(Revision.parseKey(record.revision)!.head);
				readAt.add(record.revision);
			}
			const add = (entries: readonly FileEntries[]) => {
				for (const { path } of entries) paths.add(path);
			};
			if (record.kind === "lens" && citesEntries(payload)) {
				const lens = payload as LensPayload;
				for (const { finding, cited } of [...lens.sightings, ...flaggedBy(lens)]) {
					add(cited);
					// A lift of an injection attempt holds past the change that moved its lines, so they are followed too.
					const sighted = Finding.parse(finding);
					if (record.revision !== undefined && sighted.injectionAttempt()) locate(record.revision, sighted);
				}
			}
			if (record.kind === "verification") for (const claim of citingClaims(payload)) add(claim.cited);
		}
		const { standing } = AnsweredReports.of(records, changeset.id, lookup.store);
		// One diff per distinct head, in turn, so a changeset of many rounds starts no flood of git processes. The most
		// heads a changeset on melian/state had on 2026-12-20 was 17, so 60 seconds for all of them is ample.
		const { deadlineMs = 60_000, clock = () => performance.now() } = lookup;
		const started = clock();
		const follow = async (from: string, to: string) => {
			const left = deadlineMs - (clock() - started);
			return left > 0 ? await movedPaths(repoRoot, revision.base, from, to, left) : undefined;
		};
		const moved = new Map<string, ReadonlyMap<string, string> | undefined>();
		for (const head of heads) moved.set(head, await follow(head, revision.head));
		// A person dismissed a fallen report where its file was then, which a later rewrite can hide from the present head.
		const dismissed = new Map<string, ReadonlyMap<string, string> | undefined>();
		for (const { payload, reports } of standing)
			for (const { revision: made } of reports) {
				const [from, to] = [made, payload.revision].map((key) => Revision.parseKey(key)!.head) as [string, string];
				const pair = `${from} ${to}`;
				if (!dismissed.has(pair)) dismissed.set(pair, await follow(from, to));
			}
		for (const path of [
			...revision.files.map((file) => file.path),
			// A report's file can be back where nothing else looks, such as at a path that is as the base has it.
			...[...(standing.length > 0 ? moved.values() : []), ...dismissed.values()].flatMap((to) => [
				...(to?.values() ?? []),
			]),
		])
			paths.add(path);
		for (const { payload, reports } of standing) {
			for (const { finding } of reports) {
				for (const path of finding.cited()) paths.add(path);
				locate(payload.revision, finding);
			}
		}
		const [bases, changed, cited, ...dismissedAt] = await Promise.all([
			changeset.mergeBases(),
			TreePairs.ofChange(changeset),
			TreePairs.ofPaths(repoRoot, revision.base, revision.head, [...paths]),
			// Only a dismissal that names its reports asks what an earlier revision held.
			...[
				...new Set([...standing.map(({ payload }) => payload.revision), ...(standing.length > 0 ? readAt : [])]),
			].map(async (made) => {
				const { base, head } = Revision.parseKey(made)!;
				return [made, await entriesAt(repoRoot, base, head, [...paths])] as const;
			}),
		]);
		const then = new Map(dismissedAt);
		const mitigated = new Set<string>();
		for (const { record, payload } of standing)
			if (await mitigates(repoRoot, payload, revision)) mitigated.add(record.id);
		const code = new Map<string, DismissedCode>();
		const maps = new RegionMaps(repoRoot, revision);
		// No map starts once the renames and the maps before it have spent the deadline, and its lines then read as touched.
		for (const [key, [at, regions]] of seen) {
			const left = deadlineMs - (clock() - started);
			code.set(key, left > 0 ? await DismissedCode.read(maps, at, regions) : DismissedCode.atRevision([]));
		}
		const real = standing
			.filter(({ payload }) => payload.kind !== "false-positive")
			.flatMap(({ payload, reports }) => reports.map(({ finding }) => ({ finding, closedAt: payload.revision })))
			.filter(({ finding }) => finding.injectionAttempt());
		const planted = await PlantedLines.read(
			repoRoot,
			real,
			[Revision.key(revision), ...readAt],
			() => clock() - started < deadlineMs,
		);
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
			code: (at, regions) => code.get(canonicalJson([at, regions]))!,
			at: (made, path) => then.get(made)?.entries(path),
			wasAt: (from, made, path) => {
				const to = dismissed.get(`${from} ${Revision.parseKey(made)!.head}`);
				return to === undefined ? undefined : (to.get(path) ?? path);
			},
			mitigated,
			planted,
		});
	}

	/**
	 * A change given whole, for a reader with no clone. `moved` gives, for each head a record names, where each of its
	 * files that moved is now, or `null` where the caller cannot say; a head it leaves out counts as `null`. `code` maps
	 * the regions a dismissal or an injection attempt cited at a revision. A dismissal closes nothing
	 * without what `at`, `wasAt` and `mitigated` say of its revision.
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
		readonly at?: PresentChange["at"];
		readonly wasAt?: PresentChange["wasAt"];
		readonly mitigated?: ReadonlySet<string>;
		readonly planted?: PlantedLines;
	}): PresentChange {
		const moved = Object.entries(fields.moved).map(
			([head, paths]) => [head, paths === null ? undefined : new Map(Object.entries(paths))] as const,
		);
		return new PresentChange({
			...fields,
			rows: new Map(Object.entries(fields.rows)),
			moved: new Map(moved),
			at: fields.at ?? (() => undefined),
			wasAt: fields.wasAt ?? (() => undefined),
			mitigated: fields.mitigated ?? new Set(),
			planted: fields.planted ?? PlantedLines.unknown,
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

	/**
	 * Whether `path` is as it was at `revision`. A link's or a submodule's entry says nothing of the code it points to, so
	 * one is known unmoved at `revision` itself alone.
	 */
	unmoved(revision: string, path: string): boolean {
		const entry = this.at(revision, path);
		return entry !== undefined && same(entry, this.cited(path)) && (regular(entry) || revision === this.revision);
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

// A lens record of the changeset, and what it read. Only one a round of its own revision names may cover (rules 1 and 2).
class CountedRead {
	readonly id: string;
	readonly revision: string;
	// The head the run read: a round names the record, and a round names its revision.
	readonly head: string;
	readonly payload: LensPayload;
	readonly shown: readonly Shown[];

	// A record that names no revision has no head either, and so never covers.
	constructor(record: SharedRecord, payload: LensPayload, shown: readonly Shown[]) {
		this.id = record.id;
		this.revision = record.revision ?? "";
		this.head = Revision.parseKey(this.revision)?.head ?? "";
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

	// Whether the run read other code than the present in a file `cited` names: git says so, or the entries its own reports
	// cite where the clone lacks the commit. Where neither says, it does not.
	readOther(cited: readonly FileEntries[], present: PresentChange): boolean {
		const { sightings, v } = this.payload;
		const stated = citesEntries({ v }) ? sightings.flatMap((each) => each.cited) : [];
		return cited.some(({ path }) => {
			const then = present.at(this.revision, path) ?? stated.find((each) => each.path === path);
			return then !== undefined && !same(then, present.cited(path));
		});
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

	// The lines it cites as they are now, or `undefined` once one is touched: a standing sighting's are where it cites
	// them, since each file is at its entries.
	regions(present: PresentChange): CitedRegion[] | undefined {
		const cited = this.finding.regions();
		return this.stands(present) ? cited : present.code(this.record.revision, cited).now();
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

// A lens record of the changeset, whether or not a round names it, and the IDs of the findings it reported. A quick run
// reported none of those its deeper run settled.
type Reporting = { readonly run: CountedRead; readonly findings: ReadonlySet<string> };

/** The records of one changeset that count: each read a round of its own revision names, and its judgements. */
class CountedRecords {
	readonly reads: readonly CountedRead[];
	/** The sightings the review counts: an escalated run's settled the ones its quick run reported. */
	readonly sightings: readonly Sighting[];
	readonly reporting: readonly Reporting[];
	// The finding each report in a lens record of the changeset is of, by the report's key.
	readonly reported: ReadonlyMap<string, string>;
	// Every report of planted text in a lens record of the changeset, whether or not a round names the record, an
	// escalation settled the report or it answers a fix check: a run that met such text met it whatever followed. One in
	// both copies of a run is listed once, from the final copy.
	readonly planted: readonly Sighting[];
	// The ones no dismissal can match: a record before version 4 states no entries, and one with no revision no head.
	readonly unanswerable: readonly PlantedReport[];
	// Whether the changeset holds a lens record, named or not, of a payload version before 4, which stops every fix check.
	readonly barsChecks: boolean;
	// Each record a record of the changeset names that it does not hold, by the record that names it and then by its own ID.
	readonly missing: readonly MissingRecord[];
	readonly claims: readonly {
		id: string;
		revision: string | undefined;
		claim: CountedClaim;
		named: ReadonlySet<string>;
	}[];
	// Each claim on a fix check that does not refute it, in any verification record of the changeset, named or not.
	readonly doubts: readonly { id: string; claim: CountedClaim }[];
	readonly legacyDismissals: number;
	/** The dismissals that name the reports they answer. */
	readonly naming: AnsweredReports;
	/** Each lens and verification record that counts, by ID, with the rounds that make it count and their accounts. */
	readonly vouchers: ReadonlyMap<string, ReadonlySet<string>>;

	private constructor(fields: Omit<CountedRecords, "heard" | "silentOn">) {
		this.reads = fields.reads;
		this.sightings = fields.sightings;
		this.reporting = fields.reporting;
		this.reported = fields.reported;
		this.planted = fields.planted;
		this.unanswerable = fields.unanswerable;
		this.barsChecks = fields.barsChecks;
		this.missing = fields.missing;
		this.claims = fields.claims;
		this.doubts = fields.doubts;
		this.legacyDismissals = fields.legacyDismissals;
		this.naming = fields.naming;
		this.vouchers = fields.vouchers;
	}

	// These records without what a run said of the code once `planted` voids it: its silence, and its judgements. What it
	// reported stays, and so does a doubt, which only keeps a report open.
	heard(planted: PlantedText): CountedRecords {
		return new CountedRecords({
			...this,
			reads: this.reads.filter(({ revision }) => planted.voiding(revision).length === 0),
			claims: this.claims.filter(({ revision }) => planted.voiding(revision).length === 0),
		});
	}

	// Whether a lens has read `sighting`'s code again and said nothing. A report speaks against unless something shows it
	// was made on other code; a silence counts only when everything shows it was made on this code. So one of `covering`,
	// the lens's runs that cover the finding's file, read every cited file as it is now, and none of its runs, which
	// `speaks` tells, reported the finding: finished or not, named by a round or not. A run also reports it by restating a
	// report of it, or by calling one fixed where a verifier said it still stands.
	silentOn(
		sighting: Sighting,
		present: PresentChange,
		covering: readonly CountedRead[],
		speaks: (run: CountedRead) => boolean,
	): boolean {
		const { id } = sighting.finding;
		const ofIt = (pair: { record: string; finding: string }) => this.reported.get(FindingKey.from(pair).text) === id;
		const doubted = new Set(
			this.doubts.filter(({ claim }) => claim.from!.some(ofIt)).map(({ claim }) => claim.checks),
		);
		const reports = ({ run, findings }: Reporting) =>
			findings.has(id) || doubted.has(run.id) || (run.payload.v === 5 && run.payload.held.some(ofIt));
		return (
			// Its own file alone would not say so: a read made before another cited file changed still covers it.
			covering.some((run) => present.readAsNow(run.revision, sighting.cited)) &&
			!this.reporting.some(
				(each) => speaks(each.run) && reports(each) && !each.run.readOther(sighting.cited, present),
			)
		);
	}

	static of(records: RecordSet, changeset: string, store: RecordSet): CountedRecords {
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
		// A review writes each lens run's record twice: an early copy as the lens ends, and the final one its round names. The
		// two are one report, and only the final one can be dismissed, so one it holds is left out of any copy no round names.
		const inFinal = new Map<string, Set<string>>();
		const run = ({ revision, key }: SharedRecord) => canonicalJson([revision ?? null, key]);
		for (const record of own) {
			if (record.kind !== "lens" || !beside.has(canonicalJson([record.revision ?? null, record.key, record.id])))
				continue;
			const hashes = lensFindings(record.payload as LensPayload).map(
				(each) => FindingKey.of(record.id, each).finding,
			);
			inFinal.set(run(record), new Set([...(inFinal.get(run(record)) ?? []), ...hashes]));
		}
		const vouchers = new Map<string, ReadonlySet<string>>();
		const byId = new Map(records.records().map((record) => [record.id, record]));
		const reads: CountedRead[] = [];
		const sightings: Sighting[] = [];
		const reporting: Reporting[] = [];
		const reported = new Map<string, string>();
		const planted: Sighting[] = [];
		const unanswerable: PlantedReport[] = [];
		let barsChecks = false;
		const claims: { id: string; revision: string | undefined; claim: CountedClaim; named: ReadonlySet<string> }[] =
			[];
		const doubts: { id: string; claim: CountedClaim }[] = [];
		let legacyDismissals = 0;
		for (const record of own) {
			const payload = record.payload as { v?: unknown };
			const naming = canonicalJson([record.revision ?? null, record.key, record.id]);
			const named = beside.get(naming);
			if (named !== undefined) vouchers.set(record.id, rounds.get(naming)!);
			if (record.kind === "lens") {
				const lens = payload as LensPayload;
				const all = lensFindings(lens).map((each) => ({
					key: FindingKey.of(record.id, each),
					of: Finding.parse(each),
				}));
				for (const { key, of } of all) reported.set(key.text, of.id);
				const own = ({ key }: { readonly key: FindingKey }) =>
					named !== undefined || !inFinal.get(run(record))?.has(key.finding);
				const found = all.filter(own);
				const reports = found.map(({ of }) => of).filter((report) => report.injectionAttempt());
				const cites = citesEntries(payload);
				// A v4 record with no delivery has no read to cover from, and its sightings still stand.
				const read = new CountedRead(record, lens, lens.delivery?.shown ?? []);
				const kept =
					named === undefined || !cites
						? () => true
						: keptBy(
								lens,
								[...named].map((id) => byId.get(id)!),
							);
				reporting.push({ run: read, findings: new Set(found.map(({ of }) => of.id).filter(kept)) });
				if (!cites || record.revision === undefined)
					unanswerable.push(...reports.map(({ id }) => ({ record: record.id, finding: id })));
				// A lens record of an earlier payload version has no delivery, and its sightings cite nothing.
				if (!cites) barsChecks = true;
				if (!cites || record.revision === undefined) continue;
				const each = lens.sightings.map(({ finding, cited }) => new Sighting(read, finding, cited));
				const answers = flaggedBy(lens).map(({ finding, cited }) => new Sighting(read, finding, cited));
				planted.push(...[...each.filter(({ citation }) => citation.injection), ...answers].filter(own));
				if (named === undefined) continue;
				if (lens.delivery !== null) reads.push(read);
				sightings.push(...each.filter(({ finding }) => kept(finding.id)));
			} else if (record.kind === "verification")
				for (const claim of citingClaims(payload) as readonly CountedClaim[]) {
					if (named !== undefined) claims.push({ id: record.id, revision: record.revision, claim, named });
					if (claim.checks !== undefined && claim.verification.verdict !== "refuted")
						doubts.push({ id: record.id, claim });
				}
			else if (record.kind === "dismissal" && !names(record)) legacyDismissals++;
		}
		const naming = AnsweredReports.of(records, changeset, store);
		for (const { record, reports } of naming.standing)
			vouchers.set(record.id, new Set(reports.flatMap(({ relied }) => relied)));
		return new CountedRecords({
			reads,
			sightings,
			reporting,
			reported,
			planted,
			unanswerable,
			barsChecks,
			missing,
			claims,
			doubts,
			legacyDismissals,
			naming,
			vouchers,
		});
	}
}

// A claim that closes a sighting, and the ID of its verification record.
type Closing = { readonly record: string; readonly claim: CountedClaim };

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

	// The host's rule for one report: the code the dismissal rests on is untouched now, the report cites only lines
	// inside it, and its trigger is the one the dismissal accepted.
	#covers(
		answered: {
			readonly revision: string;
			readonly finding: Finding;
			readonly trigger: SharedDismissalRecord["trigger"];
		},
		{ finding, cited }: { readonly finding: Finding; readonly cited: readonly CitedRegion[] | undefined },
	): boolean {
		const code = this.#present.code(answered.revision, answered.finding.regions());
		return (
			code.untouched() &&
			cited !== undefined &&
			code.covers(cited) &&
			sharedDismissalHolds({ trigger: answered.trigger }, [finding], this.#present.hunks)
		);
	}

	// Whether a report stood at `revision`, by the entries its own record states. One that states none is a check's, which
	// stands only at the revision its round reviewed.
	#stood(report: AnsweredReport, revision: string): boolean {
		return report.cited === undefined
			? report.revision === revision
			: report.cited.every((entry) => same(entry, this.#present.at(revision, entry.path)));
	}

	// The dismissals that name the reports they answer, and close `finding`, cited at `cited` now, by the lines one of
	// those reports cites.
	covering(finding: Finding, cited: readonly CitedRegion[] | undefined): SharedDismissalRecord[] {
		return this.#records.naming.standing.flatMap(({ record, payload, reports }) => {
			if (record.key !== finding.id || !this.#present.mitigated.has(record.id)) return [];
			const { revision } = payload;
			const by = reports.find(
				(each) =>
					this.#stood(each, revision) &&
					this.#covers(
						{ ...each, revision, trigger: acceptedTrigger(each.finding.properties) },
						{ finding, cited },
					),
			);
			return by === undefined ? [] : [namingDismissal(record, payload, acceptedTrigger(by.finding.properties))];
		});
	}

	/**
	 * The dismissals that close `sighting` once it has fallen, by naming it, and none while it stands. `silent` says whether its lens has read its file
	 * again with every edit in place and did not report it.
	 */
	waiving(sighting: Sighting, silent = false): SharedDismissalRecord[] {
		const removed = this.removing(sighting).map(({ record }) => record.id);
		return this.#records.naming.standing.flatMap(({ record, payload, reports }) => {
			const { revision } = payload;
			const named = reports.find((each) => sighting.key.names({ record: each.record, finding: each.hash }));
			if (named === undefined) return [];
			if (removed.includes(record.id))
				return [namingDismissal(record, payload, acceptedTrigger(named.finding.properties))];
			if (!this.#present.mitigated.has(record.id)) return [];
			// One made while the report stood answers its lines, and the lens answers for the edits around them.
			const closes = this.#stood(named, revision)
				? silent && this.#present.code(revision, named.finding.regions()).untouched()
				: this.#asSeen(sighting, revision);
			return closes ? [namingDismissal(record, payload, acceptedTrigger(named.finding.properties))] : [];
		});
	}

	// Whether every file a report rests on is as it was at `revision`, when a person dismissed it already fallen: those it
	// cites, the one its debt fell on then, or every changed file where git cannot say which that was, and each it falls
	// on now, since a file that person never saw can hold the code again.
	#asSeen(sighting: Sighting, revision: string): boolean {
		const { record, citation } = sighting;
		const fell = this.#present.wasAt(record.head, revision, citation.path);
		return [
			...citation.cited,
			...(fell === undefined ? this.#present.keys : [fell]),
			...sighting.paths(this.#present),
		].every((path) => this.#present.unmoved(revision, path));
	}

	// What closes each of the finding's open sightings, by the one rule of the owed-only round decision: a standing one by a
	// claim `closing` gives for it, or by a dismissal that applies to it. `fallen` are its fallen sightings still owed, which
	// only a dismissal that names one closes. The finding is decided only once every open sighting is closed.
	of(
		standing: readonly Sighting[],
		fallen: readonly Sighting[],
		closing: (sighting: Sighting) => readonly Closing[],
		waiving: (fallen: Sighting) => readonly SharedDismissalRecord[],
	): Omit<ReadFinding, "id" | "standing" | "sightings" | "candidate" | "advice"> {
		const verified: string[] = [];
		const refuted: string[] = [];
		const dismissed: string[] = [];
		const open: Sighting[] = [];
		let byDismissal = 0;
		for (const sighting of fallen) {
			const by = waiving(sighting);
			if (by.length === 0) open.push(sighting);
			else byDismissal++;
			dismissed.push(...by.map(({ record }) => record));
		}
		for (const sighting of standing) {
			const claims = closing(sighting);
			const dismissing = this.dismissed(sighting);
			if (claims.length === 0 && dismissing.length === 0) open.push(sighting);
			if (dismissing.length > 0) byDismissal++;
			dismissed.push(...dismissing);
			for (const { record, claim } of claims)
				(claim.verification.verdict === "refuted" ? refuted : verified).push(record);
		}
		if (open.length > 0) return { verified: [], refuted: [], dismissed: [], open: namesOf(open) };
		return {
			verified: sorted(verified),
			refuted: verified.length > 0 ? [] : sorted(refuted),
			// It reads dismissed only when dismissals close every sighting; a dismissal of one never hides another's judgement.
			dismissed: byDismissal === standing.length + fallen.length ? sorted(dismissed) : [],
			open: [],
		};
	}

	// The verifier's own claims on `sighting`'s finding that apply to it.
	closing(sighting: Sighting): readonly Closing[] {
		return this.#records.claims
			.filter(({ claim, named }) => claim.id === sighting.finding.id && this.#applies(claim, named, sighting))
			.map(({ id, claim }) => ({ record: id, claim }));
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

	// A claim closes a sighting its `from` names, by record and hash, under the sighting's own source and every entry it
	// cites, when every entry the claim cites is the present one. A probing sighting also needs its record in `probed`, and
	// in `named`, the records named beside the claim's by the rounds that count it. A claim on a fix check closes nothing
	// here, only by {@link FixChecks}'s rule, and neither does one the committed verifier route would not run or an earlier
	// verifier wrote.
	#applies(claim: CountedClaim, named: ReadonlySet<string>, sighting: Sighting): boolean {
		const { source } = sighting.finding.properties;
		return (
			(claim.from ?? []).some((pair) => sighting.key.names(pair)) &&
			claim.checks === undefined &&
			(!sighting.probing() ||
				((claim.probed ?? []).includes(sighting.record.id) && named.has(sighting.record.id))) &&
			claim.source.check === source.check &&
			(claim.source.version ?? null) === (source.version ?? null) &&
			sighting.cited.every((entry) => claim.cited.some((each) => same(each, entry))) &&
			claim.cited.every((entry) => same(entry, this.#present.cited(entry.path))) &&
			typeof claim.verification.model === "string" &&
			this.#verifier(claim.verification.model) &&
			claim.verification.version === verifierVersion
		);
	}

	/** The IDs of the dismissals that apply to `sighting`: by the lines it cites, or by its name once it has fallen. */
	dismissed(sighting: Sighting): string[] {
		return this.#applying(sighting).map(({ record }) => record);
	}

	#applying(sighting: Sighting): SharedDismissalRecord[] {
		return [...this.covering(sighting.finding, sighting.regions(this.#present)), ...this.waiving(sighting)];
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
		const opposed = this.#records.naming.opposing(sighting.finding.id).some(({ alarm }) => alarm === undefined);
		const alarms = this.#applying(sighting).filter(({ kind }) => kind === "false-positive");
		return opposed ? [] : alarms.map(({ record }) => record);
	}

	// The dismissals that name `sighting`, a report of planted text, as real, once its lines were gone where they were
	// made. One counts while the present head has that revision in its history and the lines are still gone, and no false
	// alarm has taken it back.
	removing(sighting: Sighting): NamingDismissal[] {
		const { planted, revision: now } = this.#present;
		return this.#records.naming
			.opposing(sighting.finding.id)
			.flatMap(({ taken, alarm }) =>
				alarm === undefined &&
				taken.reports.some((each) => sighting.key.names({ record: each.record, finding: each.hash })) &&
				planted.follows(taken.payload.revision, now) &&
				[taken.payload.revision, now].every((at) => planted.stand(sighting.finding, at) === false)
					? [taken]
					: [],
			);
	}
}

// Rule 7, by the maintainer's ruling "791 simple rule" of 2026-12-26: while a report of planted text is unanswered, no
// run of the changeset counts, whichever files it opened. A dismissal of the report as a false alarm answers it, and
// brings every run back. One of any other kind, made once the text is gone, closes it: only a run that has that revision
// in its history then counts, and only while the text was gone there too. Neither deleting the text nor a verifier's
// refutation does either.
class PlantedText {
	readonly open: readonly PlantedReport[];
	// The sightings of `open`, but for the ones no dismissal can match.
	readonly sightings: readonly Sighting[];
	readonly answers: readonly string[];
	readonly removed: readonly RemovedReport[];
	readonly #closed: readonly { readonly sighting: Sighting; readonly since: readonly string[] }[];
	readonly #lines: PlantedLines;

	constructor(records: CountedRecords, judgements: Judgements, lines: PlantedLines) {
		const reports = records.planted.map((sighting) => {
			const alarms = judgements.falseAlarms(sighting);
			const removing = judgements.removing(sighting);
			return {
				sighting,
				by: [...alarms, ...removing.map(({ record }) => record.id)],
				since: sorted(new Set(removing.map(({ payload }) => payload.revision))),
			};
		});
		this.#lines = lines;
		this.#closed = reports.filter(({ since }) => since.length > 0);
		this.sightings = reports.filter(({ by }) => by.length === 0).map(({ sighting }) => sighting);
		const open = [
			...records.unanswerable,
			...this.sightings.map(({ record, finding }) => ({ record: record.id, finding: finding.id })),
		];
		this.open = [...new Map(open.map((each) => [canonicalJson(each), each]))]
			.sort(([a], [b]) => (a < b ? -1 : 1))
			.map(([, each]) => each);
		this.answers = reports.flatMap(({ by }) => by);
		const removed = this.#closed.map(({ sighting, since }): [string, RemovedReport] => [
			sighting.key.text,
			{ record: sighting.record.id, finding: sighting.finding.id, since },
		]);
		this.removed = [...new Map(removed)].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, each]) => each);
	}

	// The lens records whose closed reports void what a run at `revision` did not say.
	voiding(revision: string | undefined): string[] {
		return this.#closed
			.filter(
				({ sighting, since }) =>
					revision === undefined ||
					!since.some((from) => this.#lines.follows(from, revision)) ||
					this.#lines.stand(sighting.finding, revision) !== false,
			)
			.map(({ sighting }) => sighting.record.id);
	}
}

/** Rule 8, by the maintainer's ruling of 2026-12-12 ("count it"): a run its budget ended covers, and is counted. */
function stoppedShort(read: CountedRead): boolean {
	const { outcome, check } = read.payload;
	return (outcome.status === "done" && outcome.budgetEnded !== null) || (check?.budgetEnded ?? null) !== null;
}

// Whether a confirmation answers `doubt`: it names the doubt's record, and cites every file the doubt does. One written
// without seeing the doubt never counts again, whatever the files go back to.
const answers = (claim: CountedClaim, doubt: { id: string; claim: CountedClaim }) =>
	(claim.doubts ?? []).includes(doubt.id) &&
	doubt.claim.cited.every(({ path }) => claim.cited.some((each) => each.path === path));

// A confirmed fix check, and the claim that confirms it, which refutes the report it checks.
type ConfirmedCheck = { readonly check: ReadCheck; readonly claim: CountedClaim };

// Whether a confirmed fix check closes a sighting for a lens variant, by the fix-check decision as the shared-key decision
// amends it. A check and every claim on it name the sighting by its key alone.
class FixChecks {
	readonly #counted: CountedRecords;
	readonly #present: PresentChange;
	readonly #verifier: (model: string) => boolean;
	readonly #barred: boolean;

	constructor(
		counted: CountedRecords,
		present: PresentChange,
		verifier: (model: string) => boolean,
		planted: PlantedText,
	) {
		this.#counted = counted;
		this.#present = present;
		this.#verifier = verifier;
		// "847 injection changeset": no check ends anything while any lens record of the changeset, named or not, is older
		// than version 4, or reports planted text nobody has answered.
		this.#barred = counted.barsChecks || planted.open.length > 0;
	}

	// The check that closes `sighting` for `variant`, the first by verification record, or `undefined` for none.
	confirmed(variant: { name: string; version: string }, sighting: Sighting): ConfirmedCheck | undefined {
		const doubts = this.#counted.doubts.filter(({ claim }) => claim.from!.some((pair) => sighting.key.names(pair)));
		if (this.#barred || doubts.some(({ claim }) => this.#stated(claim))) return undefined;
		// The set holds its records in ID order, so the first claim found is the first by verification record.
		const first = this.#counted.claims.find(
			({ claim, named }) =>
				this.#confirms(claim, named, variant, sighting) && doubts.every((each) => answers(claim, each)),
		);
		return first === undefined
			? undefined
			: {
					check: {
						finding: sighting.finding.id,
						sighting: sighting.key.pair(),
						checking: first.claim.checks!,
						verification: first.id,
					},
					claim: first.claim,
				};
	}

	// A claim on a check by `variant`'s finished run that refutes `sighting` at the code the check rests on, from a round that
	// names the checking record too, under the committed verifier route and version.
	#confirms(
		claim: CountedClaim,
		named: ReadonlySet<string>,
		variant: { name: string; version: string },
		sighting: Sighting,
	): boolean {
		const names = (each: { record: string; finding: string }) => sighting.key.names(each);
		if (!(claim.from ?? []).some(names) || claim.verification.verdict !== "refuted") return false;
		const checking = this.#counted.reads.find(({ id }) => id === claim.checks);
		if (checking === undefined || !named.has(checking.id)) return false;
		const { payload } = checking;
		if (payload.v !== 5 || payload.name !== variant.name || payload.version !== variant.version) return false;
		if (!checking.finished() || stoppedShort(checking)) return false;
		const handed = payload.delivery?.handed.find(names);
		const answer = payload.checked.find(({ entry }) => names(entry));
		if (handed === undefined || answer === undefined || payload.held.some(names)) return false;
		const report = Finding.parse(answer.finding);
		const { source } = report.properties;
		const rests = (cited: readonly FileEntries[]) =>
			sighting.cited.every(({ path }) => cited.some((each) => each.path === path));
		return (
			claim.id === report.id &&
			claim.source.check === source.check &&
			(claim.source.version ?? null) === (source.version ?? null) &&
			(!sighting.probing() ||
				(handed.claims !== "fallback" && answer.probe !== null && (claim.probed ?? []).includes(checking.id))) &&
			rests(answer.cited) &&
			rests(claim.cited) &&
			answer.cited.every((entry) => claim.cited.some((each) => same(each, entry))) &&
			this.#stated(claim) &&
			typeof claim.verification.model === "string" &&
			this.#verifier(claim.verification.model) &&
			claim.verification.version === verifierVersion
		);
	}

	// Whether every entry the claim cites is the present one. A doubt holds while it is, whatever verifier, route or run
	// wrote it, by the maintainer's ruling "855 doubt follows its files" of 2026-12-24.
	#stated(claim: CountedClaim): boolean {
		return claim.cited.every((entry) => same(entry, this.#present.cited(entry.path)));
	}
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

	/**
	 * The reader of `changeset`'s records in `records`; a record of another changeset never counts. The reports a dismissal
	 * names are looked up in `store`, every record the caller was given, when `records` leaves some out.
	 */
	static of(records: RecordSet, changeset: string, store: RecordSet = records): CoverageReader {
		return new CoverageReader(CountedRecords.of(records, changeset, store));
	}

	/**
	 * The dismissals that name the reports they answer, and close a report made at the present revision: the answer's own
	 * rule, for a caller that decides a round no coverage answer speaks for.
	 */
	naming(present: PresentChange): (report: Finding) => readonly SharedDismissalRecord[] {
		// No claim closes a report here, so no verifier is asked about.
		const judgements = new Judgements(this.#counted, present, () => false);
		return (report) => judgements.covering(report, report.regions());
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
		const verifier = (model: string) => lenses.verifierAccepts(model);
		const ever = new Judgements(this.#counted, present, verifier);
		const planted = new PlantedText(this.#counted, ever, present.planted);
		const counted = this.#counted.heard(planted);
		const judgements = new Judgements(counted, present, verifier);
		// A lens has left the policy for a sighting when no present variant of its name applies to the file it cites now.
		const changed = new Set(present.keys);
		const covering = (path: string) => (changed.has(path) ? lenses.lenses(path) : lenses.unchanged(path));
		const left = (sighting: Sighting) =>
			!sighting
				.paths(present)
				.some((path) => covering(path).some(({ name }) => name === sighting.record.payload.name));
		const checks = new FixChecks(counted, present, verifier, planted);
		const confirmed = new Map<string, ReadCheck>();
		const list = (check: ReadCheck) => confirmed.set(canonicalJson(check), check);
		// What closes a standing sighting: the verifier's own claims on it, and the confirmed check of every present variant
		// that owns its record, each answering for itself. A file outside the change has no policy digest here, so no check does.
		const closing = (sighting: Sighting): readonly Closing[] => {
			const { path } = sighting.citation;
			const variants = (changed.has(path) ? lenses.lenses(path) : [])
				.filter(({ name }) => name === sighting.record.payload.name)
				.map((lens) => ({ name: lens.name, version: lens.version, digest: lenses.digest(path, lens)?.value }));
			const found = variants
				.filter((variant) => sighting.record.speaksFor(variant, path, variants))
				.map((variant) => checks.confirmed(variant, sighting));
			const all = found.filter((each) => each !== undefined);
			// A check by some of the variants closes nothing, so the answer does not list it.
			const closed = all.length === found.length ? all : [];
			for (const { check } of closed) list(check);
			return [
				...judgements.closing(sighting),
				...closed.map(({ check, claim }) => ({ record: check.verification, claim })),
			];
		};
		// A removed lens's report advises too, by the maintainer's ruling "Removed lens advises", unless it is an injection
		// attempt, which waits for a person. A lens that only left the file never makes advice of a report a verifier judged,
		// whatever has changed since, or a push that moved the file would drop it. Where the lens still covers the file, the
		// settings `advises` reads decide, judged or not: a claim made beside a deeper report lapses with each verifier version.
		const advises = new Set(
			counted.sightings.filter(
				(sighting) =>
					(!sighting.citation.injection && lenses.removed(sighting.record.payload.name)) ||
					(sighting.advises(present, covering) && !(left(sighting) && ever.everJudged(sighting))),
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
					!closing(each).some(({ claim }) => claim.verification.verdict === "refuted"),
			);
		const ended = (variant: { name: string; version: string }, fallen: Sighting) => {
			if (resighted(variant, fallen)) return true;
			const found = checks.confirmed(variant, fallen);
			if (found !== undefined) list(found.check);
			return found !== undefined;
		};
		const closed = (sighting: Sighting, silent: boolean) => judgements.waiving(sighting, silent).length > 0;
		const { rows, stopped, owing } = this.#rows(present, lenses, planted, judged, { ended, closed });
		const waiving = (sighting: Sighting) => judgements.waiving(sighting, owing.get(sighting));
		const claimed = (sighting: Sighting) => (left(sighting) ? [] : closing(sighting));
		const ids = sorted(counted.sightings.map(({ finding }) => finding.id));
		const candidates: ReadCandidate[] = [];
		const settled: SettledSighting[] = [];
		// Nothing else said of an unanswered report of planted text closes it, and one a deeper run settled is shown too, so
		// there is always a finding to dismiss.
		const unanswered = new Map(planted.sightings.map((each) => [each.key.text, each]));
		const rested = [...rows.filter(({ owed }) => !owed).flatMap(({ coveredBy }) => coveredBy), ...planted.answers];
		const findings = ids.map((id): ReadFinding => {
			const standing = counted.sightings.filter((each) => each.finding.id === id && each.stands(present));
			const fallen = judged.filter(
				(each) => each.finding.id === id && !each.stands(present) && (owing.has(each) || left(each)),
			);
			rested.push(
				...standing.flatMap((sighting) => [
					sighting.record.id,
					...claimed(sighting).map(({ record }) => record),
					...judgements.dismissed(sighting),
				]),
				...fallen.flatMap((sighting) => waiving(sighting).map(({ record }) => record)),
			);
			// A verifier may judge an open sighting, but no reader can show it a probing sighting's probes, which only its own
			// round holds, nor a lens's evidence once the lens has left the policy; either keeps the finding undecided.
			const asked = standing.filter(
				(sighting) =>
					!sighting.probing() &&
					!left(sighting) &&
					closing(sighting).length === 0 &&
					judgements.dismissed(sighting).length === 0,
			);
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
				standing.filter((sighting) => !advice.includes(sighting)),
				fallen,
				claimed,
				waiving,
			);
			if (candidate)
				candidates.push({
					id,
					sightings: asked.map(({ record, stored, cited }) => ({ record: record.id, finding: stored, cited })),
				});
			const alone = new Map<string, SettledSighting>(
				[...standing, ...fallen].map((sighting) => [
					sighting.key.text,
					fallen.includes(sighting)
						? unanswered.has(sighting.key.text)
							? unsettled(sighting)
							: waived(sighting, waiving(sighting))
						: unanswered.has(sighting.key.text)
							? { ...unsettled(sighting), state: advises.has(sighting) ? "advice" : "open" }
							: judgements.settle(sighting, advises.has(sighting), claimed(sighting)),
				]),
			);
			settled.push(...alone.values());
			return {
				id,
				standing: standing.length > 0,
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
		rested.push(...checked.flatMap(({ checking, verification }) => [checking, verification]));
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
			unanswered: counted.naming.unanswered,
			takenBack: sorted(counted.planted.map(({ finding }) => finding.id)).flatMap((finding) =>
				counted.naming.opposing(finding).flatMap(({ taken, alarm }) =>
					alarm === undefined
						? []
						: [
								{
									finding,
									record: taken.record.id,
									by: taken.payload.by,
									alarm: alarm.record.id,
									alarmBy: alarm.payload.by,
								},
							],
				),
			),
			missing: counted.missing,
			checks: [...confirmed.keys()].sort().map((key) => confirmed.get(key)!),
			planted: planted.open,
			removed: planted.removed,
			relied: sorted(rested.flatMap((record) => [record, ...(counted.vouchers.get(record) ?? [])])),
		});
	}

	// Each changed file's row for each lens that applies to it. `owing` holds the fallen sightings a row owes a check for, or
	// would but for a dismissal that names one, each with whether every such row's lens has read the file again since and
	// said nothing of it.
	#rows(
		present: PresentChange,
		lenses: Lenses,
		planted: PlantedText,
		sightings: readonly Sighting[],
		{
			ended,
			closed,
		}: {
			readonly ended: (variant: { name: string; version: string }, fallen: Sighting) => boolean;
			readonly closed: (fallen: Sighting, silent: boolean) => boolean;
		},
	): { rows: ReadRow[]; stopped: number; owing: ReadonlyMap<Sighting, boolean> } {
		const counted = this.#counted;
		const owing = new Map<Sighting, boolean>();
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
					if (reasons.length > 0) continue;
					const voiding = planted.voiding(read.revision);
					if (voiding.length === 0) covering.push(read);
					for (const record of voiding) give("injection", record);
				}
				if (given.size === 0 && covering.length === 0) give("noRecord");
				for (const sighting of sightings)
					if (
						sighting.fallenAt(present, key) &&
						// The run was shown the finding's file under its own path, which a rename since may have changed.
						sighting.record.speaksFor(variant, sighting.citation.path, named) &&
						!ended(lens, sighting)
					) {
						const silent = counted.silentOn(sighting, present, covering, (run) =>
							run.speaksFor(variant, key, named),
						);
						owing.set(sighting, silent && owing.get(sighting) !== false);
						if (!closed(sighting, silent)) give("changedFinding", sighting.record.id);
					}
				for (const { record } of planted.open) give("injection", record);
				for (const { namedBy } of counted.missing) give("missingRecord", namedBy);
				if (present.mergeBases === "several") give("mergeBases");
				const owed =
					covering.length === 0 ||
					given.has("changedFinding") ||
					planted.open.length > 0 ||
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
		return { rows, stopped, owing };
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
