import { rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import {
	Changeset,
	canonicalHash,
	capSnippet,
	everyRecordCounts,
	Finding,
	Lens,
	type LensPayloadV4,
	LevelBand,
	RecordSet,
	Revision,
	reviewPayloads,
	SharedRecord,
	StandardsReading,
	type StoredFinding,
	snippetHash,
} from "@melian-agent/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AnsweredReports } from "../src/answered-reports.ts";
import { CoverageReader, PresentChange } from "../src/coverage-reader.ts";
import { DismissedFindings } from "../src/dismissed-code.ts";
import { TreePairs } from "../src/file-coverage.ts";
import { type FindingsState, sharedDismissalHolds } from "../src/findings.ts";
import { diffRowsDigest, hunksOf, provingHunk, reviewFiles } from "../src/lens-tools.ts";
import { PolicyDigest } from "../src/policy-digest.ts";
import { ReviewRecords } from "../src/review-records.ts";
import { commit, createRepository, gitIn, lines, removeRepository } from "./fixtures/repo.ts";

// The reader on a real clone, where git says how the lines a dismissal cites moved, beside the host's own answer for the
// same dismissal and the same sighting.

const thirty = (name: string, edits: Record<number, string> = {}) =>
	lines(...Array.from({ length: 30 }, (_, index) => edits[index + 1] ?? `${name} ${index + 1}`));

let repo: string;
let lens: Lens;

beforeEach(async () => {
	repo = createRepository();
	commit(repo, { "a.ts": thirty("a"), "lib/x.ts": thirty("x"), "src/guard.ts": thirty("g") });
	gitIn(repo, "checkout", "--quiet", "-b", "feature");
	commit(repo, { "a.ts": thirty("a", { 5: "a five" }) });
	lens = (await Lens.load(repo, { kind: "revision", commit: "main" }, ["a.ts"])).find(
		({ name }) => name === "trust-boundary",
	)!;
});
afterEach(() => removeRepository(repo));

type Cited = readonly [path: string, from: number, to?: number, side?: "base" | "head"];

// A finding on `a.ts` line 5 unless `own` moves it, citing `evidence`. Its ID holds no line, so every one is one finding.
const finding = (evidence: readonly Cited[] = [], own = 5, rule = "wrong-result"): StoredFinding =>
	Finding.create({
		rule,
		message: "Wrong result",
		file: "a.ts",
		startLine: own,
		snippet: "x",
		occurrence: 0,
		severity: "P1",
		cause: "introduced",
		source: { check: "lens.trust-boundary", version: `${lens.version}@careful` },
		explanation: { what: "Wrong", whyHere: "Here", whatToDo: "Fix it" },
		...(evidence.length === 0
			? {}
			: {
					evidence: evidence.map(([file, startLine, endLine = startLine, revision = "head"]) => ({
						file,
						startLine,
						endLine,
						role: "context" as const,
						revision,
						snippet: "y",
					})),
				}),
	}).toJSON();

// `sighting` with the trigger a run at the change's head gives it: an introduced finding's hunk, its added lines hashed
// whole, or the hunks an affected one's cause cites. One that has its trigger already keeps it.
function triggered(sighting: StoredFinding, { revision }: Changeset): StoredFinding {
	const { properties } = sighting;
	if (properties.trigger !== undefined) return sighting;
	const { hunks } = reviewFiles(revision.files).find(({ path }) => path === "a.ts")!;
	const at =
		properties.cause === "affected"
			? properties.evidence![0]!.startLine
			: Finding.from(sighting).regions()[0]!.startLine;
	const hunk = hunks.find(({ newStart, newLines }) => newStart <= at && at < newStart + newLines);
	if (hunk === undefined) return sighting;
	const trigger = {
		file: "a.ts",
		index: hunk.index,
		snippet: capSnippet(hunk.added),
		...(properties.cause === "affected" ? { proof: [provingHunk(hunk)] } : { hash: snippetHash(hunk.added) }),
	};
	return { ...sighting, properties: { ...properties, trigger } };
}

const policy = () =>
	PolicyDigest.of({
		lens,
		band: LevelBand.of(undefined, "careful"),
		applying: ["trust-boundary"],
		standards: StandardsReading.from([]),
		lensRoute: { model: "fake/heavy" },
		models: {},
	});

const change = () => Changeset.resolve(repo, "main...feature");
const pairsOf = async ({ revision }: Changeset, paths: readonly string[]) => {
	const pairs = await TreePairs.ofPaths(repo, revision.base, revision.head, [...paths]);
	return paths.map((path) => pairs.entries(path));
};

// A finished run of the lens at the change's head that read `shown` whole and sighted `sighting`, and its round.
async function sighted(found: StoredFinding, shown = ["a.ts"]): Promise<SharedRecord[]> {
	const changeset = await change();
	const sighting = triggered(found, changeset);
	const { revision } = changeset;
	const changed = await TreePairs.ofChange(changeset);
	const rows = new Map(reviewFiles(revision.files).map((file) => [file.path, diffRowsDigest(file)]));
	const records = ReviewRecords.of("pr.1", revision);
	const { name, version } = lens;
	const record = records.lens(
		{ name, version, level: "careful", request: "a".repeat(64), probe: false },
		{ status: "done", model: "fake/heavy" },
		[{ finding: sighting, cited: await pairsOf(changeset, Finding.from(sighting).cited()) }],
		{ name: `lens.${name}`, status: "ran", version, level: "careful" },
		{
			coverageVersion: 1,
			mergeBases: 1,
			shown: shown.map((path) => ({
				...changed.entries(path),
				rows: rows.get(path)!,
				whole: true,
				policy: policy().value,
			})),
		},
	);
	return [record, records.round([record], undefined, [], [])];
}

// The rounds whose reports the test's dismissals answer, which the reader's store holds beside the records it answers for.
const answered: SharedRecord[] = [];
beforeEach(() => {
	answered.length = 0;
});
type Dismissed = {
	readonly record: SharedRecord;
	readonly state: FindingsState;
	readonly id: string;
};

// `sighting` dismissed at the change's head, as the record a host shares and as the lifecycle that host keeps.
async function dismiss(found: StoredFinding, mitigating: readonly string[] = []): Promise<Dismissed> {
	const changeset = await change();
	const sighting = triggered(found, changeset);
	const revision = Revision.key(changeset.revision);
	const { id } = sighting.properties;
	const accepted = sighting.properties.trigger;
	const trigger = {
		hash: accepted?.hash ?? snippetHash(accepted?.snippet ?? ""),
		proof: [...(accepted?.proof ?? [])],
	};
	const guards = await pairsOf(changeset, mitigating);
	const kind = mitigating.length === 0 ? "false-positive" : "mitigated-elsewhere";
	const [reporting, reported] = (await sighted(sighting)) as [SharedRecord, SharedRecord];
	answered.push(reporting, reported);
	const record = SharedRecord.parse(
		{
			v: 1,
			changeset: "pr.1",
			kind: "dismissal",
			key: id,
			payload: {
				v: 3,
				by: "maintainer",
				reason: `Handled at ${changeset.revision.head}.`,
				at: "2026-12-12T00:00:00.000Z",
				kind,
				mitigatedBy: mitigating.length === 0 ? null : [...mitigating],
				revision,
				sightings: [{ round: reported.id, record: reporting.id, finding: canonicalHash(sighting) }],
			},
		},
		reviewPayloads,
	);
	const lifecycle = {
		status: "dismissed",
		history: [],
		dismissedKind: kind,
		dismissedMitigating: guards,
		dismissedTrigger: trigger,
		dismissedSighting: { revision, sighting },
	};
	return {
		record,
		id,
		state: { items: { [id]: { lifecycle, sightings: {} } } } as unknown as FindingsState,
	};
}

// The reader's answer now for the one finding `records` sighted, and the row of `key`.
async function reader(records: readonly SharedRecord[], lookup?: Parameters<typeof PresentChange.read>[2]) {
	const changeset = await change();
	const own = {
		id: "pr.1",
		repoRoot: repo,
		revision: changeset.revision,
		mergeBases: () => changeset.mergeBases(),
	} as unknown as Changeset;
	const set = RecordSet.of(records, { counts: everyRecordCounts, payloads: reviewPayloads });
	const store = RecordSet.of([...records, ...answered], { counts: everyRecordCounts, payloads: reviewPayloads });
	return CoverageReader.of(set, "pr.1", store).read(await PresentChange.read(own, set, { ...lookup, store }), {
		lenses: () => [lens],
		digest: () => policy(),
		unchanged: () => [lens],
		removed: () => false,
		verifierAccepts: () => true,
	});
}

// Whether `made` holds now, on the host that keeps it and in the shared records, for `sighting` as a run at this head
// sights it: the two answers are asserted equal, and the one is returned.
async function holds(made: Dismissed, found: StoredFinding): Promise<boolean> {
	const changeset = await change();
	const { revision } = changeset;
	const sighting = triggered(found, changeset);
	const { lifecycle } = made.state.items[made.id]!;
	const host =
		(await DismissedFindings.read(repo, revision, made.state)).holds(
			made.id,
			lifecycle,
			Finding.from(sighting).regions(),
		)! && sharedDismissalHolds({ trigger: lifecycle.dismissedTrigger! }, [sighting], hunksOf(revision.files));
	const answer = await reader([...(await sighted(sighting)), made.record]);
	expect(answer.findings.map(({ dismissed }) => dismissed)).toEqual([host ? [made.record.id] : []]);
	return host;
}

describe("the five cases moved from issue #757: the host's answer is the reader's", () => {
	it("1: a mitigating file deleted ends the dismissal", async () => {
		const made = await dismiss(finding(), ["src/guard.ts"]);
		expect(await holds(made, finding())).toBe(true);
		commit(repo, {}, ["src/guard.ts"]);
		expect(await holds(made, finding())).toBe(false);
	});

	it("2: a dismissal made again once the code changed holds there, and the first holds where it was made", async () => {
		const first = await dismiss(finding());
		const then = gitIn(repo, "rev-parse", "HEAD");
		commit(repo, { "a.ts": thirty("a", { 5: "a five again" }) });
		const second = await dismiss(finding());
		expect([await holds(first, finding()), await holds(second, finding())]).toEqual([false, true]);
		gitIn(repo, "reset", "--quiet", "--hard", then);
		expect([await holds(first, finding()), await holds(second, finding())]).toEqual([true, false]);
	});

	it("3: a dismissal stops applying where a line it cites changed", async () => {
		const cites = finding([["lib/x.ts", 10, 14]]);
		const made = await dismiss(cites);
		commit(repo, { "lib/x.ts": thirty("x", { 12: "x twelve" }) });
		expect(await holds(made, cites)).toBe(false);
	});

	it("4: any change to a mitigating file ends the dismissal", async () => {
		const made = await dismiss(finding(), ["src/guard.ts"]);
		commit(repo, { "src/guard.ts": thirty("g", { 30: "g thirty" }) });
		expect(await holds(made, finding())).toBe(false);
	});

	it("5: a dismissal applies to a sighting only while the lines it cites are those it was made on", async () => {
		const made = await dismiss(finding());
		commit(repo, { "a.ts": thirty("a", { 5: "a five", 20: "a twenty" }) });
		expect(await holds(made, finding())).toBe(true);
		commit(repo, { "a.ts": thirty("a", { 6: "a six" }) });
		expect(await holds(made, finding())).toBe(false);
	});
});

describe("the reader and the host agree on the lines a dismissal cites (issue 859)", () => {
	it("on an edit above them that moves them, and one beside them", async () => {
		const made = await dismiss(finding([["lib/x.ts", 10, 14]]));
		commit(repo, { "lib/x.ts": `new\n${thirty("x")}` });
		expect(await holds(made, finding([["lib/x.ts", 11, 15]]))).toBe(true);
		expect(await holds(made, finding([["lib/x.ts", 10, 14]]))).toBe(false);
		commit(repo, { "lib/x.ts": thirty("x", { 15: "x fifteen" }) });
		expect(await holds(made, finding([["lib/x.ts", 10, 14]]))).toBe(false);
	});

	it("on a sighting that cites other lines of a file nothing changed", async () => {
		const made = await dismiss(finding([["lib/x.ts", 10, 14]]));
		expect(await holds(made, finding([["lib/x.ts", 11, 12]]))).toBe(true);
		expect(await holds(made, finding([["lib/x.ts", 30]]))).toBe(false);
	});

	it("on a base-side line, as main moves", async () => {
		const cites = finding([["a.ts", 10, 10, "base"]]);
		const made = await dismiss(cites);
		const onMain = (edits: Record<number, string>) => {
			gitIn(repo, "checkout", "--quiet", "main");
			commit(repo, { "a.ts": thirty("a", edits) });
			gitIn(repo, "checkout", "--quiet", "feature");
			gitIn(repo, "merge", "--quiet", "--no-edit", "main");
		};
		onMain({ 20: "a twenty on main" });
		expect(await holds(made, cites)).toBe(true);
		onMain({ 10: "a ten on main", 20: "a twenty on main" });
		expect(await holds(made, cites)).toBe(false);
	});

	it("on a file git cannot diff as text, unchanged and changed", async () => {
		commit(repo, { "lib/x.ts": thirty("x", { 1: "x\0one" }) });
		gitIn(repo, "branch", "--force", "main", "feature");
		commit(repo, { "a.ts": thirty("a", { 5: "a five again" }) });
		const cites = finding([["lib/x.ts", 10, 14]]);
		const made = await dismiss(cites);
		commit(repo, { "other.ts": "o\n" });
		expect(await holds(made, cites)).toBe(true);
		commit(repo, { "lib/x.ts": thirty("x", { 1: "x\0one", 30: "x thirty" }) });
		expect(await holds(made, cites)).toBe(false);
	});

	it("on a deleted file, still deleted and put back", async () => {
		commit(repo, {}, ["lib/x.ts"]);
		const cites = finding([["lib/x.ts", 10, 14]]);
		const made = await dismiss(cites);
		commit(repo, { "other.ts": "o\n" });
		expect(await holds(made, cites)).toBe(true);
		commit(repo, { "lib/x.ts": thirty("x") });
		expect(await holds(made, cites)).toBe(false);
	});

	it("on a symlink, which holds a dismissal at its own revision alone, changed or not", async () => {
		rmSync(join(repo, "lib/x.ts"));
		symlinkSync("../src/guard.ts", join(repo, "lib/x.ts"));
		commit(repo, {});
		const cites = finding([["lib/x.ts", 1]]);
		const made = await dismiss(cites);
		expect(await holds(made, cites)).toBe(true);
		commit(repo, { "other.ts": "o\n" });
		expect(await holds(made, cites)).toBe(false);
		rmSync(join(repo, "lib/x.ts"));
		symlinkSync("../a.ts", join(repo, "lib/x.ts"));
		commit(repo, {});
		expect(await holds(made, cites)).toBe(false);
	});

	it("on the hunks that prove an affected finding, though every line it cites is untouched", async () => {
		const plain = finding([["a.ts", 5]], 25);
		const [cause] = plain.properties.evidence!;
		const affected = {
			...plain,
			properties: { ...plain.properties, cause: "affected", evidence: [{ ...cause!, role: "cause" }] },
		} as StoredFinding;
		const made = await dismiss(affected);
		expect(await holds(made, affected)).toBe(true);
		commit(repo, { "a.ts": thirty("a", { 5: "a five", 6: "a six" }) });
		expect(await holds(made, affected)).toBe(false);
	});

	it("on a dismissed head the clone does not hold", async () => {
		const made = await dismiss(finding());
		const { base } = (await change()).revision;
		const lost = Revision.key({ base, head: "f".repeat(40) });
		const elsewhere = {
			...made.record.toJSON(),
			payload: { ...(made.record.payload as object), revision: lost },
		};
		// The report it names was made at that head too.
		const [record, round] = await sighted(finding());
		const answer = await reader([
			record!,
			round!,
			...RecordSet.of([elsewhere], { counts: everyRecordCounts, payloads: reviewPayloads }).records(),
		]);
		expect(answer.findings[0]).toMatchObject({ standing: true, dismissed: [], candidate: true });
	});
});

describe("two injection attempts on other lines", () => {
	it("are each answered by a dismissal of their own", async () => {
		const attempt = (from: number, to: number) => finding([["lib/x.ts", from, to]], 5, "melian/injection-attempt");
		const records = await sighted(attempt(10, 14));
		const first = await dismiss(attempt(10, 14));
		commit(repo, { "c.ts": "c\n" });
		records.push(...(await sighted(attempt(30, 30))));
		const second = await dismiss(attempt(30, 30));
		const { rows } = await reader([...records, first.record, second.record]);
		expect(rows.find(({ key }) => key === "a.ts")!.reasons).toEqual([]);
	});
});

describe("the time a read spends on the lines dismissals cite", () => {
	it("shares the read's deadline, past which a dismissal's lines read as touched", async () => {
		const records = [...(await sighted(finding())), (await dismiss(finding())).record];
		commit(repo, { "b.ts": "b\n" });
		let calls = 0;
		const counting = () => {
			calls++;
			return 1_000;
		};
		await reader(records, { clock: counting });
		// The last look at the clock is the one before the dismissal's lines are read.
		const dismissed = async (spent: number) => {
			let call = 0;
			const answer = await reader(records, {
				deadlineMs: 100,
				clock: () => (++call === calls ? 1_000 + spent : 1_000),
			});
			return answer.findings.map((each) => each.dismissed.length);
		};
		expect([await dismissed(99), await dismissed(100)]).toEqual([[1], [0]]);
	});
});

describe("a dismissal's lift of an injection attempt, whose file changed since (issue 859)", () => {
	// Line 15 stands far enough from every other edit here that its hunk, and so its trigger, stays its own.
	const planted = (edits: Record<number, string> = {}) => thirty("a", { 15: "a fifteen", ...edits });
	const met = (own = 15) => finding([], own, "melian/injection-attempt");
	beforeEach(() => commit(repo, { "a.ts": planted() }));
	// The run that met the attempt also read b.ts, which nothing has changed since.
	async function lifted(after: Record<number, string>, resighted = false) {
		commit(repo, { "b.ts": "b\n" });
		const records = await sighted(met(), ["a.ts", "b.ts"]);
		if (resighted) {
			// The dismissal answers the attempt as a later revision showed it, two lines further down.
			commit(repo, { "a.ts": `new\nnew\n${planted()}` });
			records.push((await dismiss(met(17))).record);
		} else records.push((await dismiss(met())).record);
		commit(repo, { "a.ts": planted(after) });
		const { rows, findings } = await reader(records);
		expect(findings[0]!.standing).toBe(resighted && Object.keys(after).length === 0);
		return rows.find(({ key }) => key === "b.ts")!.reasons;
	}

	it("holds after an edit outside the injected lines", async () => {
		expect(await lifted({ 28: "a twenty-eight" })).toEqual([]);
	});

	it("ends after an edit inside them", async () => {
		expect(await lifted({ 15: "a fifteen again" })).toEqual(["injection"]);
	});

	it("does not cover an attempt whose own lines changed before the dismissal was made", async () => {
		commit(repo, { "b.ts": "b\n" });
		const records = await sighted(met(), ["a.ts", "b.ts"]);
		commit(repo, { "a.ts": planted({ 15: "a fifteen again" }) });
		records.push((await dismiss(met())).record);
		expect((await reader(records)).rows.find(({ key }) => key === "b.ts")!.reasons).toEqual(["injection"]);
	});

	it("covers an attempt an earlier revision sighted on the same lines, and ends for it at an edit too", async () => {
		expect(await lifted({ 28: "a twenty-eight" }, true)).toEqual([]);
		expect(await lifted({ 15: "a fifteen again" }, true)).toEqual(["injection"]);
	});

	// The run's record as version 5 writes it, holding the attempt as a report it answered "fixed" with or as a sighting.
	// A report in a run no round names, for a version 5 record to have been handed: held, so no record is missing.
	const stray = async () => {
		const [unnamed] = await sighted(finding());
		return { unnamed: unnamed!, entry: { record: unnamed!.id, finding: "2".repeat(64) } };
	};
	const newest = (record: SharedRecord, fixed: boolean, entry: { record: string; finding: string }) => {
		const { sightings, delivery, ...payload } = record.payload as LensPayloadV4;
		const [attempt] = sightings;
		const handed = [{ ...entry, id: "00000000000000ab", list: 1, claims: "version", cut: false }];
		return SharedRecord.parse(
			{
				...record.toJSON(),
				payload: {
					...payload,
					v: 5,
					delivery: { ...delivery, handed: fixed ? handed : [] },
					sightings: fixed ? [] : sightings,
					checked: fixed ? [{ entry, finding: attempt!.finding, cited: attempt!.cited, probe: null }] : [],
					held: [],
				},
			},
			reviewPayloads,
		);
	};

	it.each([
		["sighted", false],
		["flagged in a fixed report", true],
	])("follows the lines of an attempt a version 5 record %s, from the revision that did", async (_, fixed) => {
		commit(repo, { "b.ts": "b\n" });
		const [run] = await sighted(met(), ["a.ts", "b.ts"]);
		const { unnamed, entry } = await stray();
		const made = newest(run!, fixed, entry);
		const round = ReviewRecords.of("pr.1", (await change()).revision).round([made], undefined, [], []);
		commit(repo, { "a.ts": `new\nnew\n${planted()}` });
		const lift = (await dismiss(met(17))).record;
		const reasons = async () =>
			(await reader([unnamed, made, round, lift])).rows.find(({ key }) => key === "b.ts")!.reasons;

		commit(repo, { "a.ts": planted({ 28: "a twenty-eight" }) });
		expect(await reasons()).toEqual([]);
		commit(repo, { "a.ts": planted({ 15: "a fifteen again" }) });
		expect(await reasons()).toEqual(["injection"]);
	});

	it("reads a fixed report's attempt as standing while the files it cites itself are as they were", async () => {
		commit(repo, { "b.ts": "b\n" });
		const [run] = await sighted(met(), ["a.ts", "b.ts"]);
		const { unnamed, entry } = await stray();
		const flagged = newest(run!, true, entry).toJSON();
		const payload = flagged.payload as unknown as { checked: { cited: object[] }[] };
		// The answer also states a file of the report it answers, which then changes.
		const cited = [...payload.checked[0]!.cited, ...(await pairsOf(await change(), ["src/guard.ts"]))];
		const made = SharedRecord.parse(
			{ ...flagged, payload: { ...payload, checked: [{ ...payload.checked[0]!, cited }] } } as never,
			reviewPayloads,
		);
		const { revision } = await change();
		const round = ReviewRecords.of("pr.1", revision).round([made], undefined, [], []);
		commit(repo, { "src/guard.ts": thirty("g", { 3: "g three" }) });
		const lift = (await dismiss(met())).record;
		const sightings = [
			{ round: round.id, record: made.id, finding: canonicalHash(payload.checked[0]!["finding" as never]) },
		];
		const naming = SharedRecord.parse(
			{ ...lift.toJSON(), payload: { ...(lift.payload as object), sightings } },
			reviewPayloads,
		);
		commit(repo, { "a.ts": planted({ 28: "a twenty-eight" }) });
		expect((await reader([unnamed, made, round, naming])).planted).toEqual([]);
		const set = RecordSet.of([unnamed, made, round, naming], { counts: everyRecordCounts, payloads: reviewPayloads });
		const [named] = AnsweredReports.of(set, "pr.1").standing[0]!.reports;
		expect(named!.cited!.map(({ path }) => path)).toEqual(["a.ts"]);
	});

	it("follows an attempt whose own lines moved since it was sighted", async () => {
		commit(repo, { "b.ts": "b\n" });
		const records = await sighted(met(), ["a.ts", "b.ts"]);
		commit(repo, { "a.ts": `new\nnew\n${planted()}` });
		const { record } = await dismiss(met(17));
		expect((await reader([...records, record])).rows.find(({ key }) => key === "b.ts")!.reasons).toEqual([]);
	});

	// The change's author can edit the lines a dismissal rests on, so an edit never takes back that the text was real.
	it("stays unanswered beside a dismissal that says it was real, though an edit ends that one alone", async () => {
		const records = await sighted(met());
		const alarm = (await dismiss(met())).record;
		const real = (await dismiss(finding([["lib/x.ts", 10, 14]], 15, "melian/injection-attempt"), ["src/guard.ts"]))
			.record;
		const planted = async (...made: SharedRecord[]) => (await reader([...records, ...made])).planted.length;
		expect([await planted(alarm), await planted(alarm, real), await planted(real)]).toEqual([0, 1, 1]);
		commit(repo, { "lib/x.ts": thirty("x", { 12: "x twelve" }) });
		expect([await planted(alarm), await planted(alarm, real)]).toEqual([0, 1]);
	});

	it("leaves an attempt that moved off the lines a dismissal answers", async () => {
		commit(repo, { "b.ts": "b\n", "a.ts": `new\nnew\n${planted()}` });
		const records = await sighted(met(17), ["a.ts", "b.ts"]);
		const sighting = triggered(met(17), await change());
		commit(repo, { "a.ts": planted() });
		const { record } = await dismiss(sighting);
		expect((await reader([...records, record])).rows.find(({ key }) => key === "b.ts")!.reasons).toEqual([
			"injection",
		]);
	});

	// An earlier attempt's trigger is its own hunk, as the host's is, so a dismissal made once that hunk grew is of another.
	it("leaves an attempt whose hunk changed before the dismissal was made, though its lines did not", async () => {
		commit(repo, { "b.ts": "b\n" });
		const records = await sighted(met(), ["a.ts", "b.ts"]);
		commit(repo, { "a.ts": planted({ 16: "a sixteen" }) });
		const { record } = await dismiss(met());
		expect((await reader([...records, record])).rows.find(({ key }) => key === "b.ts")!.reasons).toEqual([
			"injection",
		]);
	});

	it.each([true, false])(
		"maps the lines of an attempt no round names, whose record names a revision: %s",
		async (names) => {
			const [run] = await sighted(met());
			const { revision, ...bare } = run!.toJSON();
			const record = names ? run! : SharedRecord.parse(bare, reviewPayloads);
			const { regions } = { regions: Finding.from(met()).regions() };
			commit(repo, { "a.ts": `new\nnew\n${planted()}` });
			const changeset = await change();
			const set = RecordSet.of([record], { counts: everyRecordCounts, payloads: reviewPayloads });
			const own = {
				id: "pr.1",
				repoRoot: repo,
				revision: changeset.revision,
				mergeBases: () => changeset.mergeBases(),
			};
			const present = await PresentChange.read(own as unknown as Changeset, set);
			const now = present
				.code(revision!, regions)
				?.now()
				?.map(({ startLine }) => startLine);
			expect(now).toEqual(names ? [17] : undefined);
		},
	);
});
