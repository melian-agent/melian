import {
	canonicalHash,
	canonicalJson,
	Finding,
	type KeptProbe,
	reviewPayloads,
	type Severity,
	SharedRecord,
	type StoredFinding,
	type Verification,
} from "@melian-agent/core";
import { describe, expect, it } from "vitest";
import { CarriedFindings, type CarriedInput, CarriedVerdicts } from "../src/carried.ts";
import { readFindings, sharedVerdict } from "../src/findings.ts";
import { probeClaimKey } from "../src/probing.ts";
import { ReviewRecords } from "../src/review-records.ts";

const at = { base: "b".repeat(40), head: "c".repeat(40) };
const changeset = "e".repeat(64);
const source = (level = "careful") => ({ check: "lens.correctness", version: `1a2b3c4d5e6f@${level}` });

function finding(
	file: string,
	{
		severity = "P2",
		why = "Here",
		level,
		cites = [],
	}: {
		severity?: Severity;
		why?: string;
		level?: string;
		cites?: readonly string[];
	} = {},
): StoredFinding {
	return Finding.create({
		rule: "wrong-result",
		message: "Wrong result",
		file,
		startLine: 1,
		snippet: "x",
		occurrence: 0,
		severity,
		cause: "introduced",
		source: source(level),
		explanation: { what: "Wrong", whyHere: why, whatToDo: "Fix it" },
		failureScenario: why,
		...(cites.length === 0
			? {}
			: {
					evidence: cites.map((path) => ({
						file: path,
						startLine: 1,
						role: "context" as const,
						revision: "head" as const,
						snippet: "y",
					})),
				}),
	}).toJSON();
}

let requests = 0;
const none = (path: string) => ({ path, base: null, head: null });
function lens(
	sightings: readonly StoredFinding[],
	{
		model = "fake/one",
		ended = false,
		probe = false,
		level = "careful" as "careful" | "deep",
		probes,
	}: {
		model?: string;
		ended?: boolean;
		probe?: boolean;
		level?: "careful" | "deep";
		probes?: readonly KeptProbe[];
	} = {},
): SharedRecord {
	return ReviewRecords.of(changeset, at).lens(
		{
			name: "correctness",
			version: "1a2b3c4d5e6f",
			level,
			request: (++requests).toString(16).padStart(64, "0"),
			probe,
		},
		ended ? { status: "exhausted", tried: ["fake/one", "fake/two"], reason: "gone" } : { status: "done", model },
		sightings.map((each) => ({ finding: each, cited: Finding.from(each).cited().map(none), probes })),
		undefined,
	);
}

const input = (records: readonly SharedRecord[], held: readonly SharedRecord[] = records): CarriedInput => ({
	relied: [],
	records: held.map((record) => record.toJSON()),
	candidates: records.flatMap((record) =>
		(record.payload as unknown as { sightings: { finding: StoredFinding }[] }).sightings.map(({ finding: each }) => ({
			id: each.properties.id,
			sightings: [{ record: record.id, finding: each, cited: [] }],
			answers: [],
		})),
	),
});
const claimOf = (stored: StoredFinding) => {
	const { severity: _, verification: __, ...claim } = Finding.from(stored).claimAs();
	return claim;
};
const name = (record: SharedRecord, stored: StoredFinding) => ({ record: record.id, finding: canonicalHash(stored) });

describe("the reports earlier rounds left for this review's verifier", () => {
	it("holds nothing for a review that acts on no answer", () => {
		const carried = CarriedFindings.from(undefined, changeset);
		expect(carried).toBe(CarriedFindings.none);
		expect(carried.records).toEqual([]);
		expect(carried.speaking()).toEqual([]);
		expect(carried.under(claimOf(finding("a.ts")), undefined)).toBeUndefined();
		expect(carried.finder({ id: "0".repeat(16), source: source() })).toBeUndefined();
	});

	it("asks about a report a probe proved only after its probes ran again, with what they did, and not one that waits", () => {
		const attack = { target: "a", reason: "b", passing: "c", failing: "d" };
		const proof = (script: string) => ({ attack, script, files: [], exit: 1 });
		const proving = (why: string, script: string) => {
			const stored = finding("a.ts", { severity: "P1", why });
			return { stored, record: lens([stored], { probe: true, probes: [proof(script)] }) };
		};
		const read = finding("a.ts", { severity: "P3", why: "Read" });
		const reading = lens([read]);
		const [one, two] = [proving("One", "1"), proving("Two", "2")];
		const carried = CarriedFindings.from(input([one.record, two.record, reading]), changeset);
		const proved = carried.proved();
		const reportOf = ({ record, stored }: typeof one) => name(record, stored);
		expect(new Set(proved.map(({ report }) => report))).toEqual(new Set([reportOf(one), reportOf(two)]));
		expect(proved[0]).toMatchObject({ finding: read.properties.id, head: at.head });
		const at1 = proved[0]!.report.record === one.record.id ? one : two;
		expect(proved[0]!.probes).toEqual([proof(at1 === one ? "1" : "2")]);

		const result = { exitCode: 0, signal: null, output: "", truncated: false, timedOut: false };
		const ran = {
			report: proved[1]!.report,
			head: at.head,
			probes: [{ ...proved[1]!.probes[0]!, found: { ...result, exitCode: 1 }, here: result }],
		};
		const asked = carried.after([{ why: "it still fails" }, ran]).under(claimOf(read), undefined)!;
		expect(asked.sightings).toEqual([proved[1]!.report, name(reading, read)]);
		const regions = [{ path: "a.ts", side: "head", startLine: 1, endLine: 1 }];
		expect(asked.reran).toMatchObject([
			{ ...ran, regions: [expect.objectContaining({ path: "a.ts", side: "head" })] },
		]);
		void regions;
		// With only reports that wait, the claim has nothing to ask.
		const waits = CarriedFindings.from(input([one.record]), changeset).after([{ why: "it still fails" }]);
		expect(waits.under(claimOf(one.stored), undefined)).toBeUndefined();
		expect(waits.speaking()).toEqual([]);
		// A report no probe proved is asked about as before.
		const plain = CarriedFindings.from(input([reading]), changeset);
		expect(plain.proved()).toEqual([]);
		expect(plain.after([]).under(claimOf(read), undefined)).not.toHaveProperty("reran");
	});

	it("gives a claim every earlier report of it from the strictest down, whatever order they came in", () => {
		const [mild, severe, middle] = [
			finding("a.ts", { severity: "P3", why: "Mild" }),
			finding("a.ts", { severity: "P1", why: "Severe" }),
			finding("a.ts", { severity: "P2", why: "Middle" }),
		];
		// Several sets of records, so no set's IDs can happen to sort as the severities do.
		for (const order of Array.from({ length: 6 }, (_, turn) => turn)) {
			const [low, high, between] = [lens([mild]), lens([severe], { model: "fake/two" }), lens([middle])];
			const records = [low, high, between];
			const expected = {
				alone: true,
				ruleId: "wrong-result",
				severity: "P1",
				sightings: [name(high, severe), name(between, middle), name(low, mild)],
				texts: [claimOf(middle), claimOf(mild)],
				answers: [],
			};
			const carried = CarriedFindings.from(input(order % 2 === 0 ? records : records.reverse()), changeset);
			expect(carried.under(claimOf(severe), undefined)).toEqual(expected);
			expect(carried.speaking()).toEqual([severe]);
			expect(carried.finder(severe.properties)).toBe("fake/two");
		}
	});

	it("orders reports of one severity by their record and then their hash", () => {
		const [one, two] = [finding("a.ts", { why: "One" }), finding("a.ts", { why: "Two" })];
		const both = lens([one, two]);
		const other = lens([one]);
		const names = [name(both, one), name(both, two), name(other, one)].sort((left, right) =>
			`${left.record} ${left.finding}` < `${right.record} ${right.finding}` ? -1 : 1,
		);
		for (const order of [
			[both, other],
			[other, both],
		]) {
			const { sightings, texts } = CarriedFindings.from(input(order), changeset).under(claimOf(one), undefined)!;
			expect(sightings).toEqual(names);
			// Two records hold the first text, and the verifier is shown it once, as the claim's own.
			expect(texts).toEqual([claimOf(two)]);
		}
	});

	it("counts this round's own severity, and says the claim is not an earlier round's alone", () => {
		const stored = finding("a.ts", { severity: "P2" });
		const carried = CarriedFindings.from(input([lens([stored])]), changeset);
		expect(carried.under(claimOf(stored), "P1")).toMatchObject({ alone: false, severity: "P1", texts: [] });
		expect(carried.under(claimOf(stored), "P3")).toMatchObject({ alone: false, severity: "P2" });
	});

	it("keeps each finding, and each source of one, apart", () => {
		const [first, deeper, second] = [
			finding("a.ts", { cites: ["x.ts"] }),
			finding("a.ts", { level: "deep", cites: ["y.ts"] }),
			finding("b.ts"),
		];
		const carried = CarriedFindings.from(
			input([lens([first, second]), lens([deeper], { level: "deep" })]),
			changeset,
		);
		const texts = (stored: readonly StoredFinding[]) => stored.map((each) => canonicalJson(each)).sort();
		expect(texts(carried.speaking())).toEqual(texts([first, second, deeper]));
		expect(carried.under(claimOf(first), undefined)!.sightings).toHaveLength(1);
		expect(carried.under({ ...claimOf(first), source: source("quick") }, undefined)).toBeUndefined();
		expect(new Set(carried.cited(first.properties.id))).toEqual(new Set(["a.ts", "x.ts", "y.ts"]));
		expect(carried.cited(second.properties.id)).toEqual(["b.ts"]);
		expect(carried.cited("0".repeat(16))).toEqual([]);
	});

	it("takes the first model tried as the finder of a report whose run no model finished", () => {
		const stored = finding("a.ts");
		expect(CarriedFindings.from(input([lens([stored], { ended: true })]), changeset).finder(stored.properties)).toBe(
			"fake/one",
		);
	});

	it("refuses a record of another changeset", () => {
		const record = lens([finding("a.ts")]);
		const elsewhere = SharedRecord.parseEnvelope({ ...record.toJSON(), changeset: "d".repeat(64) });
		expect(() => CarriedFindings.from(input([record]), "d".repeat(64))).toThrow(
			`the answer carries record ${record.id} of another changeset`,
		);
		expect(CarriedFindings.from(input([elsewhere]), "d".repeat(64)).records).toHaveLength(1);
	});

	it("refuses a report whose record is not given, or does not hold it", () => {
		const stored = finding("a.ts");
		const record = lens([stored]);
		const refusal = `the answer carries a report of lens record ${record.id} that no record given holds`;
		expect(() => CarriedFindings.from(input([record], []), changeset)).toThrow(refusal);
		const reworded = { ...input([record]) };
		const other = finding("a.ts", { why: "Reworded" });
		expect(() =>
			CarriedFindings.from(
				{
					...reworded,
					candidates: [
						{
							id: other.properties.id,
							sightings: [{ record: record.id, finding: other, cited: [] }],
							answers: [],
						},
					],
				},
				changeset,
			),
		).toThrow(refusal);
	});
});

describe("the findings a revision reads as with earlier reports beside its own", () => {
	const reader = (state: unknown) => ({ snapshot: async () => state }) as never;

	it("reads an earlier report of a finding the revision does not hold, and its own over one it does", async () => {
		const [own, earlier, alone] = [
			finding("a.ts", { why: "Now" }),
			finding("a.ts", { why: "Then", severity: "P1" }),
			finding("b.ts"),
		];
		const { status: _, ...properties } = own.properties;
		const state = {
			items: {
				[own.properties.id]: {
					lifecycle: { status: "new", firstSeenRevision: "r", lastSeenRevision: "r", history: [] },
					sightings: {
						r: { [`${own.properties.source.check}@${own.properties.source.version}`]: { ...own, properties } },
					},
				},
			},
			versions: {},
			revisions: ["r"],
		};
		const read = (beside?: readonly StoredFinding[]) =>
			readFindings(reader(state), 1 as never, "r", undefined as never, {
				asReported: true,
				...(beside === undefined ? {} : { beside }),
			});
		expect((await read()).map((each) => each.properties.failureScenario)).toEqual(["Now"]);
		const both = await read([earlier, alone]);
		expect(both.map((each) => [each.id, each.properties.failureScenario, each.properties.severity]).sort()).toEqual(
			[
				[own.properties.id, "Now", "P2"],
				[alone.properties.id, "Here", "P2"],
			].sort(),
		);
		expect(both.every((each) => each.properties.status === "new")).toBe(true);
		expect(
			await readFindings(reader(undefined), 1 as never, "r", undefined as never, { beside: [alone] }),
		).toHaveLength(1);
	});
});

describe("the verdicts on earlier reports", () => {
	const claim = { id: "f".repeat(16), source: source() };
	const key = `${claim.id} lens.correctness@${claim.source.version}`;
	const verdict = (fields: Partial<Verification> = {}): Verification => ({
		verdict: "plausible",
		reason: "Read it.",
		executor: "llm",
		model: "fake/judge",
		version: "v1",
		...fields,
	});
	const opened = async (revisions: Record<string, unknown> = {}) => {
		const state = { revisions };
		return { state, verdicts: await CarriedVerdicts.in({ doc: async () => state } as never, 1 as never, "r") };
	};

	it("keeps a verdict under its revision, claim and verifier version", async () => {
		const { state, verdicts } = await opened();
		expect(verdicts.report(claim)).toBeUndefined();
		expect(verdicts.verdict(claim, "v1")).toBeUndefined();
		verdicts.expect(claim, { alone: true, severity: "P1", ruleId: "wrong-result" });
		expect(verdicts.report(claim)).toEqual({ alone: true, severity: "P1", ruleId: "wrong-result" });
		expect(verdicts.verdict(claim, "v1")).toBeUndefined();
		expect(verdicts.record(claim, verdict())).toBe("whole");
		expect(verdicts.record(claim, verdict({ version: "v2", reason: "Again." }))).toBe("whole");
		expect(state).toEqual({
			revisions: {
				r: {
					[key]: {
						alone: true,
						severity: "P1",
						ruleId: "wrong-result",
						verdicts: { v1: verdict(), v2: verdict({ version: "v2", reason: "Again." }) },
					},
				},
			},
		});
		const reader = { snapshot: async () => state } as never;
		const read = (revision: string) => CarriedVerdicts.read(reader, 1 as never, revision, undefined as never);
		expect((await read("r")).verdict(claim, "v1")).toEqual(verdict());
		expect((await read("other")).verdict(claim, "v1")).toBeUndefined();
		const empty = await CarriedVerdicts.read(
			{ snapshot: async () => undefined } as never,
			1 as never,
			"r",
			undefined as never,
		);
		expect(empty.report(claim)).toBeUndefined();
	});

	it("takes a later verdict by the rule for a finding's own report", async () => {
		const { verdicts } = await opened();
		verdicts.expect(claim, { alone: true, severity: "P1", ruleId: "wrong-result" });
		verdicts.record(claim, verdict());
		expect(() => verdicts.record(claim, verdict({ verdict: "refuted" }))).toThrow(
			"this claim is already judged plausible",
		);
		expect(verdicts.record(claim, verdict({ choice: "none" }))).toBe("choice");
		expect(verdicts.record(claim, verdict({ choice: "none" }))).toBe("whole");
		expect(verdicts.record(claim, verdict({ reason: "Other words.", choice: "none" }))).toBe("chosen");
		expect(verdicts.record(claim, verdict({ reason: "Other.", matches: { d: "different" } }))).toBe("answers");
		expect(verdicts.record(claim, verdict({ verdict: "confirmed" }))).toBe("whole");
		expect(verdicts.verdict(claim, "v1")!.verdict).toBe("confirmed");
	});

	it("refuses a verdict on a claim nothing earlier reported", async () => {
		const { verdicts } = await opened();
		expect(() => verdicts.record(claim, verdict())).toThrow("the claim no longer has a sighting");
	});

	it("keeps a verdict when its claim is expected again, beside every other claim", async () => {
		const { state, verdicts } = await opened();
		const other = { id: "e".repeat(16), source: source() };
		verdicts.expect(claim, { alone: true, severity: "P1", ruleId: "wrong-result" });
		verdicts.record(claim, verdict());
		verdicts.expect(other, { alone: true, severity: "P3", ruleId: "wrong-result" });
		verdicts.expect(claim, { alone: true, severity: "P2", ruleId: "wrong-result" });
		expect(verdicts.verdict(claim, "v1")).toEqual(verdict());
		expect(verdicts.report(claim)!.severity).toBe("P2");
		expect(Object.keys(state.revisions.r as object)).toHaveLength(2);
	});

	it("drops the claims it is told to, and the revision once it holds none", async () => {
		const kept = { other: { x: {} } };
		const { state, verdicts } = await opened({ ...kept });
		expect(verdicts.clear(() => true)).toBe(false);
		expect(state.revisions).toEqual(kept);
		const other = { id: "e".repeat(16), source: source() };
		verdicts.expect(claim, { alone: true, severity: "P1", ruleId: "wrong-result" });
		verdicts.expect(other, { alone: true, severity: "P1", ruleId: "wrong-result" });
		expect(verdicts.clear(() => false)).toBe(false);
		expect(verdicts.clear((each) => each === key)).toBe(true);
		expect(verdicts.report(claim)).toBeUndefined();
		expect(verdicts.report(other)).toBeDefined();
		expect(verdicts.clear(() => true)).toBe(true);
		expect(state.revisions).toEqual(kept);
	});

	it("shares a verdict with the matches of the dismissals its record names alone", () => {
		const stored = verdict({ matches: { a: "same", b: "different" } });
		expect(sharedVerdict(stored, new Set(["a"]))).toEqual(verdict({ matches: { a: "same" } }));
		expect(sharedVerdict(stored, new Set())).toEqual(verdict());
		expect(sharedVerdict(verdict(), new Set(["a"]))).toEqual(verdict());
	});
});

describe("a verification record of earlier reports", () => {
	const facts = (
		shown: readonly SharedRecord[],
		stored: StoredFinding,
		rest: Partial<Parameters<ReviewRecords["verification"]>[1]> = {},
	) => ({
		claims: [
			{
				id: stored.properties.id,
				source: stored.properties.source,
				verification: {
					verdict: "confirmed" as const,
					reason: "Read it.",
					executor: "llm" as const,
					model: "fake/judge",
					version: "0123456789abcdef",
				},
				cited: [none(stored.properties.path)],
			},
		],
		dismissals: [],
		outcomes: [],
		shown,
		...rest,
	});
	const claimsOf = (record: SharedRecord) =>
		(record.payload as unknown as { claims: { from: unknown; probed: string[] }[] }).claims;
	const write = (given: Parameters<ReviewRecords["verification"]>[1]) =>
		ReviewRecords.of(changeset, at).verification((++requests).toString(16).padStart(64, "0"), given);

	it("gives a claim each answer it had once, with the lines of every report that answer was about", () => {
		const [one, two] = [finding("a.ts", { why: "One" }), finding("a.ts", { why: "Two", cites: ["x.ts"] })];
		const earlier = lens([one, two]);
		const carried = { records: [earlier], sightings: [name(earlier, one), name(earlier, two)] };
		const answer = write(facts([], one, { carried }));
		const given = input([earlier]);
		// Another run's record holds one of the reports word for word, and the answer was not about that one.
		const twin = lens([one]);
		const claims = CarriedFindings.from(
			{
				...given,
				records: [earlier, twin, answer].map((record) => record.toJSON()),
				candidates: [...given.candidates, ...input([twin]).candidates].map((each) => ({
					...each,
					answers: [answer.id],
				})),
			},
			changeset,
		);
		const { answers } = claims.under(claimOf(one), undefined)!;
		expect(answers).toMatchObject([{ record: answer.id, head: at.head }]);
		const about = [one, two].map((each) => ({ head: at.head, regions: Finding.from(each).regions() }));
		expect(answers![0]!.about).toHaveLength(2);
		expect(answers![0]!.about).toEqual(expect.arrayContaining(about));
		expect(claims.records.map(({ id }) => id)).toEqual([earlier.id, twin.id]);
	});

	it("gives a claim only the answers to its own reports, in one order, and says when a record names no commit", () => {
		const [mine, other] = [finding("a.ts"), finding("b.ts")];
		const earlier = lens([mine, other]);
		const carried = { records: [earlier], sightings: [name(earlier, mine), name(earlier, other)] };
		const [first] = facts([], mine).claims;
		const [second] = facts([], other).claims;
		const refuted = {
			...first!,
			verification: {
				...first!.verification,
				verdict: "refuted" as const,
				evidence: [{ file: "a.ts", startLine: 1, role: "cause" as const, revision: "head" as const, snippet: "x" }],
			},
		};
		const answers = [
			write(facts([], mine, { carried, claims: [first!, second!] })),
			write(facts([], mine, { carried })),
			write(facts([], mine, { carried, claims: [refuted, second!] })),
		];
		const { revision: _, ...unnamed } = answers[1]!.toJSON();
		const bare = SharedRecord.parse(unnamed, reviewPayloads);
		const given = input([earlier]);
		for (const records of [answers, answers.toReversed()]) {
			const all = [...records, bare];
			const claims = CarriedFindings.from(
				{
					...given,
					records: [earlier, ...all].map((record) => record.toJSON()),
					candidates: given.candidates.map((each) => ({ ...each, answers: all.map(({ id }) => id) })),
				},
				changeset,
			);
			const said = claims.under(claimOf(mine), undefined)!.answers;
			const expected = [
				[answers[0]!.id, at.head],
				[answers[1]!.id, at.head],
				[bare.id, undefined],
			].sort(([a], [b]) => (a! < b! ? -1 : 1));
			expect(said.map(({ record, head }) => [record, head])).toEqual(expected);
			expect(said.find(({ record }) => record === bare.id)).not.toHaveProperty("head");
		}
	});

	it("refuses a report said to be in a record that is no lens's", () => {
		const earlier = lens([finding("a.ts")]);
		const answer = write(facts([earlier], finding("a.ts")));
		const given = input([earlier]);
		const sightings = given.candidates[0]!.sightings.map((each) => ({ ...each, record: answer.id }));
		expect(() =>
			CarriedFindings.from(
				{ ...given, records: [answer.toJSON()], candidates: [{ ...given.candidates[0]!, sightings }] },
				changeset,
			),
		).toThrow("that no record given holds");
	});

	it("names the earlier reports shown beside this round's, and no other in their records", () => {
		const [now, then, unseen] = [
			finding("a.ts", { why: "Now" }),
			finding("a.ts", { why: "Then" }),
			finding("a.ts", { why: "Unseen" }),
		];
		const [fresh, earlier] = [lens([now]), lens([then, unseen])];
		const names = [name(fresh, now), name(earlier, then)].sort((left, right) =>
			left.record < right.record ? -1 : 1,
		);
		const carried = { records: [earlier], sightings: [name(earlier, then)] };
		expect(claimsOf(write(facts([fresh], now, { carried })))[0]!.from).toEqual(names);
		expect(claimsOf(write(facts([], now, { carried })))[0]!.from).toEqual([name(earlier, then)]);
		expect(claimsOf(write(facts([fresh], now)))[0]!.from).toEqual([name(fresh, now)]);
	});

	it("names no text of this round for a claim judged on earlier reports alone", () => {
		const [now, then] = [finding("a.ts", { why: "Now" }), finding("a.ts", { why: "Then" })];
		const [fresh, earlier] = [lens([now]), lens([then])];
		const given = facts([fresh], now, { carried: { records: [earlier], sightings: [name(earlier, then)] } });
		const claims = given.claims.map((claim) => ({ ...claim, earlier: true }));
		expect(claimsOf(write({ ...given, claims }))[0]!.from).toEqual([name(earlier, then)]);
	});

	it("never says a verifier was shown an earlier record's probe", () => {
		const stored = finding("a.ts");
		const [fresh, earlier] = [lens([stored], { probe: true }), lens([stored], { probe: true })];
		const probed = new Set([probeClaimKey(stored.properties)]);
		const carried = { records: [earlier], sightings: [name(earlier, stored)] };
		const [claim] = claimsOf(write(facts([fresh], stored, { probed, carried })));
		expect(claim!.from).toHaveLength(2);
		expect(claim!.probed).toEqual([fresh.id]);
	});
});
