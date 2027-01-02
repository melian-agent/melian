import { isUtf8 } from "node:buffer";
import {
	type ChangedLines,
	type Changeset,
	ChangesetError,
	type CitedRegion,
	canonicalJson,
	type FileEntries,
	Finding,
	FindingKey,
	type FindingPair,
	git,
	injectionAttemptRuleId,
	type Lens,
	type LensPayload,
	lensFindings,
	movedPaths,
	normaliseSnippet,
	type ProofResult,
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
	withoutAttributes,
} from "@melian-agent/core";
import {
	type AnsweredReport,
	AnsweredReports,
	citesEntries,
	keptBy,
	type NamingDismissal,
	names,
	type TakenBack,
	type UnansweredDismissal,
} from "./answered-reports.ts";
import { comparing, editedInPlace, lacksCommit, lostSince, needsNoNewLine, refutationNames } from "./changes-since.ts";
import { DismissedCode, namingDismissal, RegionMaps, type SharedDismissalRecord } from "./dismissed-code.ts";
import { coverageVersion, FindingCitation, TreePairs } from "./file-coverage.ts";
import { acceptedTrigger, sharedDismissalHolds, type VerificationClaim } from "./findings.ts";
import { diffRowsDigest, hunksOf, reviewFiles } from "./lens-tools.ts";
import type { FilePolicies } from "./policy-digest.ts";
import { countedVersions } from "./verification-instructions.ts";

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
 * dismissal; or its change to be undone, or dismissed.
 */
export type Awaited = "verifier" | "read" | "planted" | "change" | "person" | "undo";

// What an open finding waits for, and the command that ends it.
export const waysOut: Readonly<Record<Awaited, string>> = {
	verifier: "no verifier has answered it at this revision; melian review '<range or #N>' --owed-from <store> asks one",
	read: "a verifier said it is gone, and its lens has not read the file again since; melian review '<range or #N>' --owed-from <store> has it read",
	planted:
		"a verifier said it is gone, which counts for nothing while a report of planted text is unanswered; answering that report frees it",
	change:
		"a verifier refuted it, and its lens still reports it in the code as it is; it ends once that code changes, by a fix or by undoing the change",
	person:
		"only a person can answer it now, with melian dismiss '<range or #N>' <finding> --kind <kind> --reason <text> --records <store>",
	undo: "its code changed since it was reported; undoing the change to its files ends it, and so does melian dismiss '<range or #N>' <finding> --kind <kind> --reason <text> --records <store>",
};

// What a person reads of the probes behind a finding that closed.
const proofNotes: Readonly<Record<ProofResult, string>> = {
	passed: "; its probe passes now",
	failed: "; closed though its probe did not pass there, for the reason that verification gives",
	unrun: "; closed though its probe could not be run again, or shows nothing where it ran",
	none: "; closed with no probe kept to run again",
};

/** What the records say of one sighting alone, whatever they say of another report of its finding. */
export type SightingState = "dismissed" | "refuted" | "verified" | "advice" | "open";

/** A sighting the answer counts, settled alone, by the dismissals that cover it or the claim that judges it. */
export interface SettledSighting extends FindingPair {
	readonly state: SightingState;
	/** The finding as its lens record holds it. */
	readonly sighting: StoredFinding;
	/** The claims that judge a verified or refuted one: each that does not refute it, or with none each that does. */
	readonly claims: readonly (VerificationClaim & Pick<CountedClaim, "proofs">)[];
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
	// For a finding a probe proved, what its probes did when the verifier was asked.
	readonly probes?: ProofResult;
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
	 * Each report of planted text a person said was real and is removed, with the revisions they said so at. Only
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

	// What the probes that proved a refuted finding did, where the code it cites stands and so no check of a fix says it.
	#proofsOf({ sightings }: ReadFinding): string {
		const results = this.settled
			.flatMap(({ claims }) => claims.flatMap(({ proofs }) => proofs ?? []))
			.filter((proof) => sightings.some((each) => FindingKey.from(proof).names(each)));
		return [...new Set(results.map(({ probes }) => proofNotes[probes]))].sort().join("");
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
					? `no sighting stands; not reviewed while ${open} stays open: ${waysOut[finding.awaits!]}`
					: finding.dismissed.length > 0
						? `no sighting stands; dismissed by ${finding.dismissed.join(", ")}`
						: "no sighting stands"
				: !finding.candidate && finding.open.length > 0
					? `not reviewed while ${open} stays open: ${waysOut[finding.awaits!]}`
					: finding.dismissed.length > 0
						? `dismissed by ${finding.dismissed.join(", ")}`
						: finding.verified.length > 0
							? `verified by ${finding.verified.join(", ")}`
							: finding.refuted.length > 0
								? `refuted by ${finding.refuted.join(", ")}${this.#proofsOf(finding)}`
								: finding.candidate
									? "a candidate for the verifier"
									: "advice from a level no verifier follows";
			lines.push(visible(`finding ${finding.id}: ${state}`));
		}
		for (const check of this.checks)
			lines.push(
				visible(
					`finding ${check.finding}: report ${check.sighting.finding} of ${check.sighting.record} is gone, by ${check.verification}, and ${check.rereads.join(", ")} read its file again and did not report it${check.probes === undefined ? "" : proofNotes[check.probes]}`,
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
				"If it was right, push a commit that removes the text, and read that commit. Only reviews from the one you vouch for on then count.",
				`If the text is gone at this one, this says so, and you vouch for this commit: melian dismiss <range|#pr> <finding> --kind removed --head ${Revision.parseKey(this.revision)!.head} --reason <text> --records <store>`,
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

/** One of those, and where it was reported when its record says so. */
export type WaitingReport = PlantedReport & { readonly at?: { readonly path: string; readonly line: number } };

/** A report of planted text a person said was real and is removed, and the revisions they said so at, sorted. */
export type RemovedReport = PlantedReport & { readonly since: readonly string[] };

type Shown = NonNullable<LensPayload["delivery"]>["shown"][number];
type Lenses = Pick<FilePolicies, "lenses" | "digest" | "unchanged" | "removed" | "verifierAccepts">;
type CountedClaim = VerificationPayload["claims"][number] &
	Partial<Pick<VerificationPayloadV6["claims"][number], "from" | "doubts" | "proofs">>;
type Variant = {
	readonly name: string;
	readonly version: string;
	readonly digest: ReturnType<Lenses["digest"]>;
};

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

const submoduleMode = "160000";

// Whether the change holds the path these entries are of: its two sides differ.
const held = ({ base, head }: FileEntries): boolean => canonicalJson(base) !== canonicalJson(head);

const regular = ({ base, head }: FileEntries) =>
	[base, head].every((entry) => entry === null || entry.mode === "100644" || entry.mode === "100755");

// The entries of `paths` at a revision, or `undefined` when git holds no such revision, as after a force push,
// or could not say within `deadlineMs`. A git that
// cannot start answers nothing, so it fails the read.
async function entriesAt(repoRoot: string, base: string, head: string, paths: readonly string[], deadlineMs?: number) {
	try {
		return await TreePairs.ofPaths(repoRoot, base, head, paths, deadlineMs);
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

// The files a change touched at `revision`, or `undefined` where git could not say in time.
async function touchedAt(repoRoot: string, revision: string, deadlineMs: number): Promise<string[] | undefined> {
	if (deadlineMs <= 0) return undefined;
	const { base, head } = Revision.parseKey(revision)!;
	const args = [withoutAttributes(head), "diff-tree", "-r", "-z", "--no-renames", "--name-only", base, head];
	const { code, stdout, timedOut } = await git(repoRoot, args, { deadlineMs });
	return code === 0 && timedOut !== true ? stdout.split("\0").slice(0, -1) : undefined;
}

// Code as it is compared across a move: white space and characters that show nothing change nothing.
const plain = (text: string): string => normaliseSnippet(text.replace(/(?!\s)\p{Default_Ignorable_Code_Point}/gu, ""));

// How many parts `line` cuts `text` into, which is more the more often it stands there.
const partsOf = (text: string, line: string): number => text.split(line).length;

// A changed file's code as the base and the head have it, each as {@link plain} gives it, and empty where there is none.
// `head` is absent for a submodule, and a file whose bytes are not text or hold a NUL, which could hide code from a search.
type Sides = { readonly path: string; readonly base: string; readonly head: string | undefined };

// The code of each of `paths`, by its entries in `changed`, or `undefined` where git could not say in time. Files are read
// whole: a diff would leave out the unchanged half of a split line.
async function sidesOf(
	repoRoot: string,
	changed: TreePairs,
	paths: readonly string[],
	{ deadlineMs, maxBytes }: { readonly deadlineMs: number; readonly maxBytes: number },
): Promise<Sides[] | undefined> {
	const entries = paths.flatMap((path) => [changed.get(path)?.base, changed.get(path)?.head]);
	const oids = [
		...new Set(entries.flatMap((entry) => (entry == null || entry.mode === submoduleMode ? [] : entry.oid))),
	];
	const input = oids.map((oid) => `${oid}\n`).join("");
	if (deadlineMs <= 0) return undefined;
	const { stdoutBytes } = await git(repoRoot, ["cat-file", "--batch"], { input, maxBytes, deadlineMs });
	const texts = new Map<string | undefined, string | undefined>([[undefined, ""]]);
	let at = 0;
	for (const oid of oids) {
		// Git prints "<id> blob <size>", the file and a line end.
		const start = stdoutBytes.indexOf("\n", at) + 1;
		const [, , size] = stdoutBytes.toString("latin1", at, start).split(" ");
		at = start + Number(size);
		const bytes = stdoutBytes.subarray(start, at);
		if (isUtf8(bytes) && !bytes.includes(0)) texts.set(oid, plain(bytes.toString("utf8")));
		at++;
	}
	// A git that was stopped printed less than it said it would, and "<id> missing" of a file the clone lacks says no size.
	if (at !== stdoutBytes.length) return undefined;
	return paths.map((path) => ({
		path,
		base: texts.get(changed.get(path)?.base?.oid) ?? "",
		head: texts.get(changed.get(path)?.head?.oid),
	}));
}

// For {@link PresentChange.holds}. `sides` is absent where the files were not read, and `unchanged` says whether a path is as
// it was at a revision, which alone clears a file with no text to search.
function holdsCode(
	sides: readonly Sides[] | undefined,
	unchanged: (revision: string, path: string) => boolean,
): PresentChange["holds"] {
	const known = new WeakMap<Finding, boolean>();
	const find = (finding: Finding, revision: string) => {
		if (sides === undefined) return true;
		if (sides.every(({ head }) => head === "")) return false;
		const { parts, whole } = finding.blamedText();
		if (!whole) return true;
		const code = parts
			.map((part) =>
				part
					.split("\n")
					.map(plain)
					.filter((line) => /[\p{L}\p{N}]/u.test(line)),
			)
			.filter((lines) => lines.length > 0);
		return (
			code.length === 0 ||
			sides.some(({ path, head }) => head === undefined && !unchanged(revision, path)) ||
			// Each file counts by itself, so a line taken out of one hides none put into another.
			code.flat().some((line) => sides.some(({ base, head = "" }) => partsOf(head, line) > partsOf(base, line))) ||
			// Code that takes the place of other code with the same line leaves the count as it was.
			code.some((lines) => lines.every((line) => sides.some(({ head = "" }) => head.includes(line))))
		);
	};
	return (finding, revision) => {
		const found = known.get(finding) ?? find(finding, revision);
		known.set(finding, found);
		return found;
	};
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
	/**
	 * Whether the change may still hold code that `finding`, made at `revision`, blames, beyond what the base has of it. It
	 * says nothing of where, since a change can plant the same line in a file of its choice.
	 */
	readonly holds: (finding: Finding, revision: string) => boolean;
	/** The files the change touched at the revision a dismissal was made at, or `undefined` where git could not say. */
	readonly touchedAt: (revision: string) => readonly string[] | undefined;
	/** Where regions seen at a revision are now, asked only of those an injection attempt or a standing dismissal's reports cite. */
	readonly code: CodeNow;
	/** Whether one of `regions` holds a line that is new since `revision`: those a refutation names, since each answer it outweighs. */
	readonly newSince: (revision: string | undefined, regions: readonly CitedRegion[]) => boolean;
	/** Whether a line a report made at `reported` cites was there at the revision `answered` and is gone now, not moved. */
	readonly lostSince: (answered: string, reported: string, regions: readonly CitedRegion[]) => boolean;
	/** Whether the clone lacks the head of an earlier answer's revision, so nothing can be compared with it. */
	readonly lacks: (revision: string) => boolean;
	/**
	 * The entries of `path` at a revision a dismissal that names its reports was made at, or a lens run or a verifier read, `undefined`
	 * where git holds no such revision or could not say within the deadline. It is asked of the files those reports cite, of each file their debt fell on, and of the changed files.
	 */
	readonly at: (revision: string, path: string) => FileEntries | undefined;
	/** Where git says `path`, as the head `from` held it, was at `revision`, or `undefined` where git could not say. */
	readonly wasAt: (from: string, revision: string, path: string) => string | undefined;
	/** The IDs of the dismissals whose every mitigating file was a regular file when it was made, and is as it was then. */
	readonly mitigated: ReadonlySet<string>;
	/**
	 * Whether the head of the revision `to` is that of `from` or has it in its history, as far as git says within the
	 * deadline. It is asked from each revision a person said planted text was removed at.
	 */
	readonly follows: (from: string, to: string) => boolean;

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
		holds: PresentChange["holds"];
		touchedAt: PresentChange["touchedAt"];
		code: CodeNow;
		newSince: PresentChange["newSince"];
		lostSince: PresentChange["lostSince"];
		lacks: PresentChange["lacks"];
		at: PresentChange["at"];
		wasAt: PresentChange["wasAt"];
		mitigated: ReadonlySet<string>;
		follows: PresentChange["follows"];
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
		this.holds = fields.holds;
		this.touchedAt = fields.touchedAt;
		this.code = fields.code;
		this.newSince = fields.newSince;
		this.lostSince = fields.lostSince;
		this.lacks = fields.lacks;
		this.at = fields.at;
		this.wasAt = fields.wasAt;
		this.mitigated = fields.mitigated;
		this.follows = fields.follows;
	}

	/**
	 * Reads `changeset` now from its clone, with the entries of every path a record of it in `records` cites, and the
	 * lines each of its dismissals and injection attempts cites, mapped to now. One deadline, `deadlineMs` by `clock`, bounds its lookups of moves, of the trees earlier runs read and of the lines new or deleted since an earlier answer. No map of cited lines starts past it, and its other lookups have none.
	 * The changed files are read whole, `maxBytes` of them at most, where a report's own files are all as the base has them.
	 * The reports a dismissal names are looked up in `store`, which is `records` unless given.
	 */
	static async read(
		changeset: Changeset,
		records: RecordSet,
		lookup: {
			readonly deadlineMs?: number;
			readonly maxBytes?: number;
			readonly clock?: () => number;
			readonly store?: RecordSet;
		} = {},
	): Promise<PresentChange> {
		const { repoRoot, revision } = changeset;
		const paths = new Set<string>();
		const heads = new Set<string>();
		const readAt = new Set<string>();
		// The files each lens report cites.
		const reported: (readonly FileEntries[])[] = [];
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
			if (record.revision !== undefined) {
				heads.add(Revision.parseKey(record.revision)!.head);
				readAt.add(record.revision);
			}
			const add = (entries: readonly FileEntries[]) => {
				for (const { path } of entries) paths.add(path);
			};
			if (record.kind === "lens" && citesEntries(payload)) {
				const lens = payload as LensPayload;
				for (const { finding, cited } of lens.sightings) {
					add(cited);
					reported.push(cited);
					// A lift of an injection attempt holds past the change that moved its lines, so they are followed too.
					const sighted = Finding.parse(finding);
					if (record.revision !== undefined && sighted.injectionAttempt()) locate(record.revision, sighted);
				}
			}
			if (record.kind !== "verification") continue;
			for (const claim of citingClaims(payload) as readonly CountedClaim[]) {
				add(claim.cited);
				for (const { file } of claim.verification.evidence ?? []) paths.add(file);
				const judged: (readonly [string, readonly CitedRegion[]])[] = [];
				// The lens records whose probes proved a report it judges, which it must outweigh as it does an answer.
				const proofs = new Set<string>();
				for (const pair of claim.from ?? []) {
					const held = byId.get(pair.record);
					// A record that names no revision has no commit its lines can be compared from.
					if (
						held?.kind !== "lens" ||
						held.revision === undefined ||
						!citesEntries(held.payload as { v?: unknown })
					)
						continue;
					const stored = (held.payload as unknown as LensPayload).sightings.find(({ finding }) =>
						FindingKey.of(held.id, finding).names(pair),
					);
					if (stored === undefined) continue;
					judged.push([held.revision, Finding.parse(stored.finding).regions()]);
					if ((held.payload as unknown as LensPayload).probe) proofs.add(held.id);
				}
				if (claim.verification.verdict !== "refuted") continue;
				for (const answer of [...proofs, ...(claim.doubts ?? [])]) {
					const at = byId.get(answer)?.revision;
					if (at !== undefined) answeredAt.set(at, [...(answeredAt.get(at) ?? []), ...judged]);
				}
			}
		}
		// Which reports count again is known only once the reader asks, so what each dismissal could rest on is read.
		const { standing } = AnsweredReports.of(records, changeset.id, lookup.store, () => true);
		// One diff per distinct head, in turn, so a changeset of many rounds starts no flood of git processes. The most
		// heads a changeset on melian/state had on 2026-12-20 was 17, so 60 seconds for all of them is ample.
		const { deadlineMs = 60_000, maxBytes = 64 * 1024 * 1024, clock = () => performance.now() } = lookup;
		const started = clock();
		const left = () => deadlineMs - (clock() - started);
		const follow = async (from: string, to: string) => {
			const remaining = left();
			return remaining > 0 ? await movedPaths(repoRoot, from, to, remaining) : undefined;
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
		// The files the change touched where each dismissal was made, some of which it may touch no more.
		const touched = new Map<string, readonly string[] | undefined>();
		for (const made of new Set(standing.map(({ payload }) => payload.revision))) {
			const files = await touchedAt(repoRoot, made, left());
			touched.set(made, files);
			for (const path of files ?? []) paths.add(path);
		}
		for (const { payload, reports } of standing) {
			for (const { finding } of reports) {
				for (const path of finding.cited()) paths.add(path);
				locate(payload.revision, finding);
			}
		}
		const [bases, changed, cited] = await Promise.all([
			changeset.mergeBases(),
			TreePairs.ofChange(changeset),
			TreePairs.ofPaths(repoRoot, revision.base, revision.head, [...paths]),
		]);
		// In turn, as the lookups above are, so a changeset of many rounds starts no flood of git processes.
		const then = new Map<string, TreePairs | undefined>();
		for (const made of new Set([...standing.map(({ payload }) => payload.revision), ...readAt])) {
			const { base, head } = Revision.parseKey(made)!;
			const remaining = left();
			then.set(made, remaining > 0 ? await entriesAt(repoRoot, base, head, [...paths], remaining) : undefined);
		}
		const mitigated = new Set<string>();
		for (const { record, payload } of standing)
			if (await mitigates(repoRoot, payload, revision)) mitigated.add(record.id);
		const code = new Map<string, DismissedCode>();
		const maps = new RegionMaps(repoRoot, revision);
		// No map starts once the renames and the maps before it have spent the deadline, and its lines then read as touched.
		for (const [key, [at, regions]] of seen) {
			code.set(key, left() > 0 ? await DismissedCode.read(maps, at, regions) : DismissedCode.atRevision([]));
		}
		const since = new Map<string | undefined, ChangedLines | undefined>();
		const lost = new Set<string>();
		const lacking = new Set<string>();
		// Past the deadline no line is known to be new or deleted, so a refutation that needs one counts for nothing.
		const compared = comparing(repoRoot);
		const compare = async (from: string, to: string) => {
			const remaining = left();
			return remaining > 0 ? await compared(from, to, remaining) : undefined;
		};
		for (const [at, reports] of answeredAt) {
			const { head } = Revision.parseKey(at)!;
			const remaining = left();
			if (remaining > 0 && (await lacksCommit(repoRoot, head, remaining))) lacking.add(at);
			if (lacking.has(at)) continue;
			since.set(at, await compare(head, revision.head));
			for (const [made, regions] of reports) {
				const sides = { reported: Revision.parseKey(made)!.head, answered: head, now: revision.head };
				if (await lostSince(compare, sides, regions)) lost.add(canonicalJson([at, made, regions]));
			}
		}
		const following = new Set<string>();
		const removedAt = new Set(
			standing.filter(({ payload }) => payload.kind === "removed").map(({ payload }) => payload.revision),
		);
		for (const from of removedAt)
			for (const to of new Set([Revision.key(revision), ...readAt])) {
				const [older, newer] = [from, to].map((key) => Revision.parseKey(key)!.head) as [string, string];
				const deadlineMs = left();
				if (deadlineMs <= 0) continue;
				const args = ["merge-base", "--is-ancestor", older, newer];
				const said = await git(repoRoot, args, { deadlineMs, env: { GIT_GRAFT_FILE: "/dev/null/none" } });
				if (said.code === 0) following.add(`${from} ${to}`);
			}
		// Only a report whose every file is as the base has it again asks where its code went.
		const restored = reported.some((files) => files.every(({ path }) => !held(cited.entries(path))));
		const sides = restored
			? await sidesOf(repoRoot, changed, revision.paths(), { deadlineMs: left(), maxBytes })
			: undefined;
		const unchanged = (made: string, path: string) =>
			then.get(made)?.entries(path).head?.oid === changed.get(path)?.head?.oid;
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
			holds: holdsCode(sides, unchanged),
			touchedAt: (made) => touched.get(made),
			newSince: (at, regions) => regions.some(({ path, ...span }) => since.get(at)?.gained(path, span).length),
			lostSince: (answered, made, regions) => lost.has(canonicalJson([answered, made, regions])),
			lacks: (at) => lacking.has(at),
			code: (at, regions) => code.get(canonicalJson([at, regions]))!,
			at: (made, path) => then.get(made)?.entries(path),
			wasAt: (from, made, path) => {
				const to = dismissed.get(`${from} ${Revision.parseKey(made)!.head}`);
				return to === undefined ? undefined : (to.get(path) ?? path);
			},
			mitigated,
			follows: (from, to) => following.has(`${from} ${to}`),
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
		readonly holds: PresentChange["holds"];
		readonly touchedAt?: PresentChange["touchedAt"];
		readonly code: CodeNow;
		readonly newSince: PresentChange["newSince"];
		readonly lostSince: PresentChange["lostSince"];
		readonly lacks: PresentChange["lacks"];
		readonly at?: PresentChange["at"];
		readonly wasAt?: PresentChange["wasAt"];
		readonly mitigated?: ReadonlySet<string>;
		readonly follows?: PresentChange["follows"];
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
			follows: fields.follows ?? (() => false),
			touchedAt: fields.touchedAt ?? (() => undefined),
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
	readonly key: string;
	readonly revision: string;
	// The head the run read: a round names the record, and a round names its revision.
	readonly head: string;
	readonly payload: LensPayload;
	readonly shown: readonly Shown[];

	// A record that names no revision has no head either, and so never covers.
	constructor(record: SharedRecord, payload: LensPayload, shown: readonly Shown[]) {
		this.id = record.id;
		this.key = record.key;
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
			variants.find(({ digest }) => digest !== undefined && digest.under(this.payload.level) === policy);
		return owner === undefined || owner.version === lens.version;
	}
}

// Whether a probe proved `finding`, as the record `payload` holds it: the run's prober reported it, not its planner.
export function provedByProbe(payload: Pick<LensPayload, "probe">, finding: Finding): boolean {
	return payload.probe && !(finding.properties.source.version ?? "").endsWith("@planner");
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

	// What `claim`'s verifier was told of the probes that proved it, if it was told that a probe did.
	proofIn(claim: CountedClaim): ProofResult | undefined {
		return claim.proofs?.find((proof) => this.key.names(proof))?.probes;
	}

	// Whether `named` is this report, in this copy of its run or the other one, since a person can answer the early copy
	// before the final one lands.
	isNamed({ run, revision, hash }: AnsweredReport): boolean {
		return run === this.record.key && revision === this.record.revision && hash === this.key.finding;
	}

	// Whether a probe proved it: a probing run's prober reported it, and not its planner.
	proved(): boolean {
		return provedByProbe(this.record.payload, this.finding);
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

	// Whether every file it cites is as the base has it again, its own once having held a change. A file that moved leaves
	// its old path so too, so git must say that none did.
	#restored(present: PresentChange): boolean {
		return (
			this.cited.some((entry) => entry.path === this.citation.path && held(entry)) &&
			this.cited.every(({ path }) => {
				const now = present.cited(path);
				return now !== undefined && !held(now) && present.now(this.record.head, path) === path;
			})
		);
	}

	// Whether the change it was reported on is undone, which ends it with no one asked: each file it cites is restored, and
	// the change holds its code no more.
	undone(present: PresentChange): boolean {
		return this.#restored(present) && !this.astray(present);
	}

	// Whether its code is in the change still, at a place git does not give: every changed file is then in doubt.
	astray(present: PresentChange): boolean {
		return this.#restored(present) && present.holds(this.finding, this.record.revision);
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
		const now = this.astray(present) ? undefined : present.now(this.record.head, path);
		const keys = present.keys.filter((key) => this.fallenAt(present, key));
		return now === undefined ? keys : [...keys, now];
	}

	// Whether the sighting has fallen and its file, followed through renames from the run's head, is `key` now.
	fallenAt(present: PresentChange, key: string): boolean {
		if (this.stands(present)) return false;
		return present.reaches(this.record.head, this.citation.path, key) || this.astray(present);
	}
}

// A claim of a verification record, and the revision it judged at.
type Judged = {
	readonly id: string;
	readonly revision: string | undefined;
	readonly claim: CountedClaim;
};
// A lens record of the changeset, whether or not a round names it, and the IDs of the findings it reported. A quick run
// reported none of those its deeper run settled.
type Reporting = { readonly run: CountedRead; readonly findings: ReadonlySet<string> };

// What the rows of a fallen sighting's lens say of it: whether one still owes a read or a check of it, unless a dismissal
// closes it, and whether every such lens read the file again since and said nothing. The second is absent where the
// lens's own later report took its place.
type Owing = { readonly owed: boolean; readonly silent?: boolean };

/** The records of one changeset that count: each read a round of its own revision names, and its judgements. */
class CountedRecords {
	readonly reads: readonly CountedRead[];
	/** The sightings the review counts: an escalated run's settled the ones its quick run reported. */
	readonly sightings: readonly Sighting[];
	// The reports a quick run made that its deeper run settled. An injection attempt is held in `planted` whatever followed.
	readonly displaced: readonly Sighting[];
	readonly reporting: readonly Reporting[];
	// Every report of planted text in a lens record of the changeset, whether or not a round names the record, or an
	// escalation settled the report: a run that met such text met it whatever followed. One in
	// both copies of a run is listed once, from the final copy.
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
	readonly doubts: readonly Judged[];
	readonly legacyDismissals: number;
	/** The dismissals that name the reports they answer. */
	readonly naming: AnsweredReports;
	// The same dismissals, once the given reports of `displaced` count again.
	readonly renaming: (again: readonly Sighting[]) => AnsweredReports;
	/**
	 * Each lens and verification record that counts, by ID, with the rounds that make it count and their accounts, and each
	 * dismissal, once `heard`, with what the reports it answers rest on.
	 */
	readonly vouchers: ReadonlyMap<string, ReadonlySet<string>>;

	private constructor(fields: Omit<CountedRecords, "heard" | "silentOn" | "reportedOn">) {
		this.reads = fields.reads;
		this.sightings = fields.sightings;
		this.displaced = fields.displaced;
		this.reporting = fields.reporting;
		this.planted = fields.planted;
		this.unanswerable = fields.unanswerable;
		this.barsChecks = fields.barsChecks;
		this.missing = fields.missing;
		this.claims = fields.claims;
		this.doubts = fields.doubts;
		this.legacyDismissals = fields.legacyDismissals;
		this.naming = fields.naming;
		this.renaming = fields.renaming;
		this.vouchers = fields.vouchers;
	}

	// These records without the judgements `planted` voids: a verifier's, and a deeper run's of what its quick run reported.
	// The rows leave out the runs it voids, by their silence. What a run reported stays, and so does a doubt, which only
	// keeps a report open.
	heard(planted: PlantedText): CountedRecords {
		const again = this.displaced.filter(({ record }) => planted.voiding(record.revision).length > 0);
		const naming = this.renaming(again);
		return new CountedRecords({
			...this,
			naming,
			vouchers: new Map([
				...this.vouchers,
				...naming.standing.map(
					({ record, reports }) => [record.id, new Set(reports.flatMap(({ relied }) => relied))] as const,
				),
			]),
			claims: this.claims.filter(({ revision }) => planted.voiding(revision).length === 0),
			sightings: [...this.sightings, ...again],
			// A lens whose report came back did not stay silent.
			reporting: this.reporting.map(({ run, findings }) => ({
				run,
				findings: new Set([
					...findings,
					...again.filter(({ record }) => record.id === run.id).map(({ finding }) => finding.id),
				]),
			})),
		});
	}

	// Whether a lens has read `sighting`'s code again and said nothing. A report speaks against unless something shows it
	// was made on other code; a silence counts only when everything shows it was made on this code. So one of `covering`,
	// the lens's runs that cover the finding's file, read every cited file as it is now, and none of its runs, which
	// `speaks` tells, reported the finding.
	silentOn(
		sighting: Sighting,
		present: PresentChange,
		covering: readonly CountedRead[],
		speaks: (run: CountedRead) => boolean,
	): boolean {
		return (
			// Its own file alone would not say so: a read made before another cited file changed still covers it.
			covering.some((run) => present.readAsNow(run.revision, sighting.cited)) &&
			!this.reportedOn(sighting, present, speaks)
		);
	}

	// Whether one of the runs `speaks` tells reported `sighting`'s finding, unless something shows it read other code:
	// finished or not, named by a round or not.
	reportedOn(sighting: Sighting, present: PresentChange, speaks: (run: CountedRead) => boolean): boolean {
		return this.reporting.some(
			({ run, findings }) =>
				speaks(run) && findings.has(sighting.finding.id) && !run.readOther(sighting.cited, present),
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
		const displaced: Sighting[] = [];
		const reporting: Reporting[] = [];
		const planted: Sighting[] = [];
		const unanswerable: PlantedReport[] = [];
		let barsChecks = false;
		const claims: Judged[] = [];
		const doubts: Judged[] = [];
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
				planted.push(...each.filter(({ citation }) => citation.injection).filter(own));
				if (named === undefined) continue;
				if (lens.delivery !== null) reads.push(read);
				sightings.push(...each.filter(({ finding }) => kept(finding.id)));
				displaced.push(...each.filter(({ finding, citation }) => !citation.injection && !kept(finding.id)));
			} else if (record.kind === "verification")
				for (const claim of citingClaims(payload) as readonly CountedClaim[]) {
					const { id, revision } = record;
					if (named !== undefined) claims.push({ id, revision, claim });
					if (claim.verification.verdict !== "refuted" && claim.from !== undefined)
						doubts.push({ id, revision, claim });
				}
			else if (record.kind === "dismissal" && !names(record)) legacyDismissals++;
		}
		const renaming = (again: readonly Sighting[]) =>
			AnsweredReports.of(records, changeset, store, (report) => again.some(({ key }) => key.names(report)));
		const naming = renaming([]);
		return new CountedRecords({
			reads,
			sightings,
			displaced,
			reporting,
			planted,
			unanswerable,
			barsChecks,
			missing,
			claims,
			doubts,
			legacyDismissals,
			naming,
			renaming,
			vouchers,
		});
	}
}

// A claim that judges a sighting now, the ID of its verification record and the revision it judged at.
type Closing = { readonly record: string; readonly revision: string | undefined; readonly claim: CountedClaim };

const refutes = ({ claim }: Pick<Closing, "claim">) => claim.verification.verdict === "refuted";

// A mild answer also rests on each file its evidence names, such as the one that holds a guard. A claim on a report no
// earlier answer judged does not cite those, so they are compared with the revision it was made at.
const mild = ({ verification: { verdict, lowered } }: CountedClaim) => verdict === "refuted" || lowered !== undefined;

const answerCounts = (claim: CountedClaim): boolean => {
	const standing = countedVersions.get(claim.verification.version)?.standing;
	return standing === "counts" || (standing === "strict" && !mild(claim));
};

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
			// Planted text waits for a false alarm already, and no severity says how planted it is. A claim of another rule has one.
			const claims = [finding, ...(finding.properties.otherClaims ?? [])];
			const planted = claims.every(({ ruleId }) => ruleId === injectionAttemptRuleId);
			const by = reports.find(
				(each) =>
					this.#stood(each, revision) &&
					(planted || !finding.worseThan(each.finding)) &&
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
			const named = reports.find((each) => sighting.isNamed(each));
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
		// Where nothing says where the code is, an edit of any file the change touched then or touches now can be to it, or
		// to what made it safe.
		if (sighting.astray(this.#present)) {
			const then = this.#present.touchedAt(revision);
			return (
				then !== undefined &&
				[...then, ...this.#present.keys].every((path) => this.#present.unmoved(revision, path))
			);
		}
		const { record, citation } = sighting;
		const fell = this.#present.wasAt(record.head, revision, citation.path);
		return [
			...citation.cited,
			...(fell === undefined ? this.#present.keys : [fell]),
			...sighting.paths(this.#present),
		].every((path) => this.#present.unmoved(revision, path));
	}

	// What closes each of the finding's open sightings: a claim `closing` gives for it, or a dismissal `dismissing` gives.
	// The finding is decided only once every open sighting is closed.
	of(
		sightings: readonly Sighting[],
		closing: (sighting: Sighting) => readonly Closing[],
		dismissing: (sighting: Sighting) => readonly SharedDismissalRecord[],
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
			dismissed.push(...dismissals.map(({ record }) => record));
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
			(each) =>
				refutes(each) &&
				doubts.every((doubt) => this.#settles(each.claim, doubt, sighting)) &&
				this.#outweighs(each, sighting),
		);
		return (refuting.length > 0 ? refuting : claims.filter((each) => !refutes(each))).map(
			({ id, revision, claim }) => ({ record: id, revision, claim }),
		);
	}

	// Whether a verifier ever judged `sighting`, though its claim may no longer apply.
	everJudged(sighting: Sighting): boolean {
		return this.#records.claims.some(({ claim }) => (claim.from ?? []).some((pair) => sighting.key.names(pair)));
	}

	// Every answer `sighting` had that did not refute it, whatever became of the files it rests on.
	doubts(sighting: Sighting): readonly Judged[] {
		return this.#records.doubts.filter(({ claim }) => (claim.from ?? []).some((pair) => sighting.key.names(pair)));
	}

	// Whether a refutation of `sighting` outweighs `doubt`: it names the doubt's record and cites every file the doubt does,
	// and it names a line new since, or a line the sighting cites was deleted since. Without that, asking again about the
	// same code until a verifier errs would close a finding nobody fixed. Against a commit the clone lacks no line can be
	// compared, so a file the sighting cites must be edited in place.
	#settles(claim: CountedClaim, doubt: Judged, sighting: Sighting): boolean {
		return (
			(claim.doubts ?? []).includes(doubt.id) &&
			doubt.claim.cited.every(({ path }) => claim.cited.some((each) => each.path === path)) &&
			this.#since(doubt.revision, doubt.claim.cited, claim, sighting)
		);
	}

	// Whether a refutation of `sighting` outweighs the probe that proved it, if one did: like an answer that the problem was
	// there, the proof holds until something changed since. A verifier at the report's own revision was shown that probe.
	#outweighs({ revision, claim }: Judged, sighting: Sighting): boolean {
		if (!sighting.proved()) return true;
		const { revision: reported } = sighting.record;
		const naming = refutationNames(reported, revision ?? "", {
			lost: this.#lost(reported, sighting.cited, sighting),
		});
		return (
			naming === "nothing" ||
			(sighting.proofIn(claim) !== undefined &&
				!this.#contradicts(claim, sighting) &&
				(needsNoNewLine(naming) || this.#present.newSince(reported, namedLines(claim))))
		);
	}

	// Whether the probe that proved `sighting` contradicts a refutation of it: it did not pass, and the code the report
	// cites is as it was, so no lens reads that code again to notice a verifier's error. A person answers then.
	#contradicts(claim: CountedClaim, sighting: Sighting): boolean {
		return sighting.stands(this.#present) && sighting.proofIn(claim) === "failed";
	}

	// Whether a verifier refuted `sighting` at this revision against the probe that proved it, so asking again adds nothing.
	contradicted(sighting: Sighting): boolean {
		return this.#records.claims.some(
			(each) =>
				each.revision === this.#present.revision &&
				refutes(each) &&
				this.#applies(each, sighting) &&
				this.#contradicts(each.claim, sighting),
		);
	}

	// Whether `claim` names a line new since `at`, or a line `sighting` cites was deleted since. Against a commit the clone
	// lacks no line can be compared, so a file the sighting cites, among those `rested` states, must be edited in place.
	#since(at: string | undefined, rested: readonly FileEntries[], claim: CountedClaim, sighting: Sighting): boolean {
		return this.#lost(at, rested, sighting) || this.#present.newSince(at, namedLines(claim));
	}

	#lost(at: string | undefined, rested: readonly FileEntries[], sighting: Sighting): boolean {
		return at === undefined || this.#present.lacks(at)
			? rested.some(
					(entry) =>
						sighting.cited.some(({ path }) => path === entry.path) &&
						editedInPlace(entry, this.#present.cited(entry.path)),
				)
			: this.#present.lostSince(at, sighting.record.revision, sighting.finding.regions());
	}

	// A claim judges a sighting its `from` names, by record and hash, under the sighting's own source, when it cites every
	// path the sighting does and every entry it cites is the present one. One the committed
	// verifier route would not run, or whose version does not count, judges nothing.
	#applies({ revision, claim }: Judged, sighting: Sighting): boolean {
		const { source } = sighting.finding.properties;
		return (
			claim.id === sighting.finding.id &&
			(claim.from ?? []).some((pair) => sighting.key.names(pair)) &&
			claim.source.check === source.check &&
			(claim.source.version ?? null) === (source.version ?? null) &&
			sighting.cited.every(({ path }) => claim.cited.some((each) => each.path === path)) &&
			claim.cited.every((entry) => same(entry, this.#present.cited(entry.path))) &&
			typeof claim.verification.model === "string" &&
			this.#verifier(claim.verification.model) &&
			answerCounts(claim) &&
			(!mild(claim) ||
				(claim.verification.evidence ?? []).every(
					({ file }) =>
						claim.cited.some(({ path }) => path === file) ||
						(revision !== undefined && this.#present.unmoved(revision, file)),
				))
		);
	}

	/** The dismissals that apply to `sighting`: by the lines it cites, or by its name once it has fallen. */
	dismissed(sighting: Sighting): SharedDismissalRecord[] {
		return [...this.covering(sighting.finding, sighting.regions(this.#present)), ...this.waiving(sighting)];
	}

	// What closes `sighting` alone: a dismissal first, whatever judged it, then a confirming claim before a refuting one.
	settle(
		sighting: Sighting,
		advice: boolean,
		closing: readonly Closing[],
		dismissals: readonly SharedDismissalRecord[],
	): SettledSighting {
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
		const alarms = this.dismissed(sighting).filter(({ kind }) => kind === "false-positive");
		return opposed ? [] : alarms.map(({ record }) => record);
	}

	// The dismissals that name `sighting`, a report of planted text, as real and removed. One counts while the present head
	// has its commit in its history, and no false alarm has taken it back.
	removing(sighting: Sighting): NamingDismissal[] {
		if (!sighting.citation.injection) return [];
		return this.#records.naming
			.opposing(sighting.finding.id)
			.flatMap(({ taken, alarm }) =>
				alarm === undefined &&
				taken.payload.kind === "removed" &&
				taken.reports.some((each) => sighting.isNamed(each)) &&
				this.#present.follows(taken.payload.revision, this.#present.revision)
					? [taken]
					: [],
			);
	}
}

// Rule 7, by the maintainer's ruling "791 simple rule" of 2026-12-26: while a report of planted text is unanswered, no
// run of the changeset counts, whichever files it opened. A dismissal of the report as a false alarm answers it, and
// brings every run back. One that says the text was real and is removed closes it: only a run whose commit is that one, or
// has it in its history, then counts. That is the person's word, since no comparison finds text written another way.
// Neither calling it real alone, nor deleting it, nor a verifier's refutation does either.
class PlantedText {
	readonly open: readonly PlantedReport[];
	// The sightings of `open`, but for the ones no dismissal can match.
	readonly sightings: readonly Sighting[];
	readonly answers: readonly string[];
	readonly removed: readonly RemovedReport[];
	readonly closed: readonly { readonly sighting: Sighting; readonly since: readonly string[] }[];
	readonly #follows: PresentChange["follows"];

	constructor(records: CountedRecords, judgements: Judgements, follows: PresentChange["follows"]) {
		const reports = records.planted.map((sighting) => {
			const alarms = judgements.falseAlarms(sighting);
			const removing = judgements.removing(sighting);
			return {
				sighting,
				by: [...alarms, ...removing.map(({ record }) => record.id)],
				since: sorted(new Set(removing.map(({ payload }) => payload.revision))),
			};
		});
		this.#follows = follows;
		this.closed = reports.filter(({ since }) => since.length > 0);
		this.sightings = reports.filter(({ by }) => by.length === 0).map(({ sighting }) => sighting);
		const open = [
			...records.unanswerable,
			...this.sightings.map(({ record, finding }) => ({ record: record.id, finding: finding.id })),
		];
		this.open = [...new Map(open.map((each) => [canonicalJson(each), each]))]
			.sort(([a], [b]) => (a < b ? -1 : 1))
			.map(([, each]) => each);
		this.answers = reports.flatMap(({ by }) => by);
		const removed = this.closed.map(({ sighting, since }): [string, RemovedReport] => [
			sighting.key.text,
			{ record: sighting.record.id, finding: sighting.finding.id, since },
		]);
		this.removed = [...new Map(removed)].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, each]) => each);
	}

	// The lens records whose closed reports void what a run at `revision` did not say.
	voiding(revision: string | undefined): string[] {
		return this.closed
			.filter(({ since }) => revision === undefined || !since.some((from) => this.#follows(from, revision)))
			.map(({ sighting }) => sighting.record.id);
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

	/**
	 * The reports of planted text no person has answered, by the answer's own rule, for a caller that decides a review no
	 * coverage answer speaks for. A dismissal alone answers one, so no policy is asked.
	 */
	waiting(present: PresentChange): WaitingReport[] {
		const planted = new PlantedText(
			this.#counted,
			new Judgements(this.#counted, present, () => false),
			present.follows,
		);
		return [
			...this.#counted.unanswerable,
			...planted.sightings.map(({ record, finding }) => ({
				record: record.id,
				finding: finding.id,
				at: { path: finding.properties.path, line: finding.locations[0]!.physicalLocation.region.startLine },
			})),
		];
	}

	/** The reports of planted text in a record no round names, as a review cut off leaves them, answered or not. */
	unfinished(): { readonly record: string; readonly sighting: StoredFinding }[] {
		return this.#counted.planted
			.filter(({ record }) => !this.#counted.vouchers.has(record.id))
			.map(({ record, stored }) => ({ record: record.id, sighting: stored as StoredFinding }));
	}

	/** The files outside the change that sightings sit in now, whose lenses {@link CoverageReader.read} asks the policy for. */
	unchangedFiles(present: PresentChange): string[] {
		const changed = new Set(present.keys);
		const { sightings, displaced } = this.#counted;
		return sorted(new Set([...sightings, ...displaced].flatMap((sighting) => sighting.paths(present)))).filter(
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
		const planted = new PlantedText(this.#counted, ever, present.follows);
		const counted = this.#counted.heard(planted);
		const judgements = new Judgements(counted, present, verifier);
		// A lens has left the policy for a sighting when no present variant of its name applies to the file it cites now.
		const changed = new Set(present.keys);
		const covering = (path: string) => (changed.has(path) ? lenses.lenses(path) : lenses.unchanged(path));
		// Where its code is in doubt, the lens must read every file it can be in, or nobody of that lens would read it again.
		const left = (sighting: Sighting) => {
			const reads = (path: string) => covering(path).some(({ name }) => name === sighting.record.payload.name);
			const paths = sighting.paths(present);
			return !(sighting.astray(present) ? paths.every(reads) : paths.some(reads));
		};
		// A removed lens's report advises too, by the maintainer's ruling "Removed lens advises", unless it is an injection
		// attempt, which waits for a person. A lens that only left the file never makes advice of a report a verifier judged,
		// whatever has changed since, or a push that moved the file would drop it. Where the lens still covers the file, the
		// settings `advises` reads decide, judged or not: a claim made beside a deeper report lapses once a file it rests on
		// changes.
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
					!judgements.closing(each).some(refutes),
			);
		// The maintainer's ruling "847 injection changeset": no fix check ends anything while a lens record before version 4
		// is held, or a report of planted text is unanswered.
		const barsChecks = counted.barsChecks || planted.open.length > 0;
		const confirmed = new Map<string, ReadCheck>();
		// Whether a verifier's word on a fallen report leaves its lens nothing to read: the problem is still there, so the
		// finding counts, or it is gone and the lens, whose runs `speaks` tells, read the same code again and did not report
		// it. A dismissal that waits for the lens's silence still needs that read first, or the word would end it unread.
		const decided = (fallen: Sighting, covering: readonly CountedRead[], speaks: (run: CountedRead) => boolean) => {
			const looks = (runs: readonly CountedRead[]) =>
				runs.filter((run) => present.readAsNow(run.revision, fallen.cited)).map(({ id }) => id);
			const claims = judgements.closing(fallen);
			if (claims.some((each) => !refutes(each)))
				return looks(covering).length > 0 || judgements.waiving(fallen, true).length === 0;
			const [first] = claims;
			const whole = covering.filter((run) => !stoppedShort(run));
			if (first === undefined || barsChecks || !counted.silentOn(fallen, present, whole, speaks)) return false;
			const known = confirmed.get(fallen.key.text)?.rereads ?? [];
			const probes = fallen.proofIn(first.claim);
			confirmed.set(fallen.key.text, {
				finding: fallen.finding.id,
				sighting: fallen.key.pair(),
				rereads: sorted([...known, ...looks(whole)]),
				verification: first.record,
				...(probes === undefined ? {} : { probes }),
			});
			return true;
		};
		const closed = (sighting: Sighting, silent: boolean) => judgements.waiving(sighting, silent).length > 0;
		const { rows, stopped, owing } = this.#rows(counted, present, lenses, planted, judged, {
			resighted,
			decided,
			closed,
		});
		for (const [fallen, { owed }] of owing) if (owed) confirmed.delete(fallen.key.text);
		// A person's dismissal comes before a verifier's word. A fallen report is closed only by one that names it.
		const dismissing = (sighting: Sighting) =>
			sighting.stands(present)
				? judgements.dismissed(sighting)
				: judgements.waiving(sighting, owing.get(sighting)?.silent);
		const ids = sorted(counted.sightings.map(({ finding }) => finding.id));
		const candidates: ReadCandidate[] = [];
		const settled: SettledSighting[] = [];
		// Nothing else said of an unanswered report of planted text closes it, and one a deeper run settled is shown too, so
		// there is always a finding to dismiss.
		const unanswered = new Map(planted.sightings.map((each) => [each.key.text, each]));
		const rested = [...rows.filter(({ owed }) => !owed).flatMap(({ coveredBy }) => coveredBy), ...planted.answers];
		const findings = ids.map((id): ReadFinding => {
			const standing = counted.sightings.filter((each) => each.finding.id === id && each.stands(present));
			// A fallen report no row can owe is in a file no lens reads, so nothing but undoing the change ends it unasked.
			const fallen = judged.filter((each) => {
				if (each.finding.id !== id || each.stands(present) || (!owing.has(each) && each.undone(present)))
					return false;
				if (owing.get(each)?.owed || left(each)) return true;
				// No lens will read the file again, and a person already answered this report of planted text.
				if (!owing.has(each) && each.citation.injection && !unanswered.has(each.key.text)) return false;
				const claims = judgements.closing(each);
				return owing.has(each)
					? claims.some((claim) => !refutes(claim))
					: !resighted({ name: each.record.payload.name, version: each.record.payload.version }, each);
			});
			const owed = (sighting: Sighting) => owing.get(sighting)?.owed === true && !sighting.stands(present);
			// While every fix check is stopped, no refutation closes a report whose code changed.
			const barred = (sighting: Sighting) => barsChecks && !sighting.stands(present);
			const claimed = (sighting: Sighting) =>
				left(sighting) || owed(sighting)
					? []
					: judgements.closing(sighting).filter((each) => !barred(sighting) || !refutes(each));
			rested.push(
				...[...standing, ...fallen.filter((each) => claimed(each).length > 0)].flatMap((sighting) => [
					sighting.record.id,
					...claimed(sighting).map(({ record }) => record),
				]),
				...[...standing, ...fallen].flatMap((sighting) => dismissing(sighting).map(({ record }) => record)),
			);
			// A verifier may judge an open sighting, but no reader can show it the evidence of a lens that no longer covers the finding's file, removed or not. That lens will
			// never look there again to notice a verifier's error, so a person answers, and either keeps the finding undecided.
			// An answer that the problem is still there is asked for again at each new revision, since the fix can be in a file
			// the finding does not cite. A report of planted text whose lines changed is a person's to answer.
			const asked = [...standing, ...fallen].filter((sighting) => {
				const claims = judgements.closing(sighting);
				return (
					!left(sighting) &&
					(sighting.stands(present) || !sighting.citation.injection) &&
					!claims.some((each) => refutes(each) || each.revision === present.revision) &&
					!judgements.contradicted(sighting) &&
					dismissing(sighting).length === 0
				);
			});
			const candidate = asked.some((sighting) => !advises.has(sighting));
			// A verifier asked about a deeper report is shown the advice beside it, as the review's own verifier is.
			const advice = standing.filter(
				(sighting) =>
					advises.has(sighting) &&
					!(candidate && asked.includes(sighting)) &&
					claimed(sighting).length === 0 &&
					dismissing(sighting).length === 0,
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
					// Nothing said of an unanswered report of planted text settles it.
					judgements.settle(
						sighting,
						advises.has(sighting) && !fallen.includes(sighting),
						unanswered.has(sighting.key.text) ? [] : claimed(sighting),
						unanswered.has(sighting.key.text) ? [] : dismissing(sighting),
					),
				]),
			);
			settled.push(...alone.values());
			const open = [...standing, ...fallen].filter((each) => state.open.some((pair) => each.key.names(pair)));
			const gone = open.filter((each) => owed(each) && judgements.closing(each).some(refutes));
			const awaited = (): Awaited => {
				if (candidate) return "verifier";
				// Barred by planted text alone: answering that lets the refutation count.
				const held = open.every((each) => barred(each) && !left(each) && judgements.closing(each).some(refutes));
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
		// One a person closed is shown too, so they can change their answer.
		const closedReports = new Map(planted.closed.map(({ sighting }) => [sighting.key.text, sighting]));
		for (const [name, attempt] of closedReports)
			if (!names.has(name)) settled.push(judgements.settle(attempt, false, [], judgements.waiving(attempt)));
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

	// Each changed file's row for each lens that applies to it, and what the rows say of each fallen sighting.
	#rows(
		counted: CountedRecords,
		present: PresentChange,
		lenses: Lenses,
		planted: PlantedText,
		sightings: readonly Sighting[],
		{
			resighted,
			decided,
			closed,
		}: {
			readonly resighted: (variant: { name: string; version: string }, fallen: Sighting) => boolean;
			readonly decided: (
				fallen: Sighting,
				covering: readonly CountedRead[],
				speaks: (run: CountedRead) => boolean,
			) => boolean;
			readonly closed: (fallen: Sighting, silent: boolean) => boolean;
		},
	): { rows: ReadRow[]; stopped: number; owing: ReadonlyMap<Sighting, Owing> } {
		const owing = new Map<Sighting, Owing>();
		let stopped = 0;
		const rows = (present.mergeBases === "none" ? [] : present.keys).flatMap((key) => {
			const applying = lenses.lenses(key).map((lens) => ({
				name: lens.name,
				version: lens.version,
				digest: lenses.digest(key, lens),
			}));
			return applying.flatMap((lens): ReadRow[] => {
				const { digest } = lens;
				const named = applying.filter(({ name }) => name === lens.name);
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
					if (!read.speaksFor(lens, key, named)) continue;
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
						sighting.record.speaksFor(lens, sighting.citation.path, named)
					) {
						const prior = owing.get(sighting) ?? { owed: false };
						if (resighted(lens, sighting)) {
							owing.set(sighting, prior);
							continue;
						}
						const speaks = (run: CountedRead) => run.speaksFor(lens, key, named);
						const silent = counted.silentOn(sighting, present, covering, speaks);
						const over = decided(sighting, covering, speaks);
						owing.set(sighting, { owed: prior.owed || !over, silent: silent && prior.silent !== false });
						if (!over && !closed(sighting, silent)) give("changedFinding", sighting.record.id);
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
	if (digest === undefined || shown.policy !== digest.under(payload.level)) reasons.push("digest");
	if (required === undefined || rank(payload.level) < rank(required)) reasons.push("level");
	// A run on its committed route records no lineage; its outcome names the model that answered.
	const model =
		payload.check?.lineage?.model ?? (payload.outcome.status === "done" ? payload.outcome.model : null) ?? undefined;
	if (digest === undefined || model === undefined || !digest.accepts(payload.level, model)) reasons.push("model");
	return reasons;
}
