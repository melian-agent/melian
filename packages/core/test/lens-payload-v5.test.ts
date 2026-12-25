import { canonicalHash, Finding, lensFindings, type RecordJson, reviewPayloads } from "@melian-agent/core";
import { describe, expect, it } from "vitest";

const lensVersion = "0123456789ab";
const source = `${lensVersion}@careful`;
const hash = (digit: string) => digit.repeat(64);

function finding(check: string, version: string, message = "Unsafe input", file = "src/run.ts"): RecordJson {
	return Finding.create({
		rule: "unsafe",
		message,
		file,
		startLine: 7,
		snippet: "run(input)",
		occurrence: 0,
		severity: "P1",
		cause: "introduced",
		source: { check, version },
		explanation: { what: message, whyHere: "New input", whatToDo: "Validate it" },
	}).toJSON() as unknown as RecordJson;
}

const blob = { mode: "100644", oid: "d".repeat(40) };
const cited = [{ path: "src/run.ts", base: blob, head: blob }];
const earlier = finding("lens.security", source, "Earlier report");
const entry = { record: hash("1"), finding: canonicalHash(earlier) };
const other = { record: hash("2"), finding: hash("3") };

function v5(fields: Record<string, RecordJson> = {}): RecordJson {
	return {
		v: 5,
		name: "security",
		version: lensVersion,
		level: "careful",
		probe: false,
		outcome: { status: "unanswered", reason: "withheld" },
		sightings: [{ finding: finding("lens.security", source), cited }],
		delivery: {
			coverageVersion: 1,
			mergeBases: 1,
			shown: [{ ...cited[0], rows: hash("7"), whole: true, policy: hash("8") }],
			handed: [
				{ ...entry, id: "lens.security/unsafe/abc", list: 1, claims: "version", cut: false },
				{ ...other, id: "lens.security/unsafe/def", list: 2, claims: "digest", cut: true },
			],
			given: [
				{ path: "src/other.ts", oid: "e".repeat(40) },
				{ path: "src/run.ts", oid: "d".repeat(40) },
			],
		},
		checked: [{ entry, finding: finding("lens.security", source, "Fixed now"), cited, probe: null }],
		held: [other],
		corrected: [],
		check: null,
		...fields,
	} as RecordJson;
}

const check = (payload: RecordJson) => reviewPayloads.lens!(payload);
const delivery = (payload: RecordJson) => (payload as { delivery: Record<string, RecordJson> }).delivery;

describe("lens record payload version 5", () => {
	it("holds what a run was handed, each fixed answer and each restated entry", () => {
		expect(check(v5())).toBeUndefined();
	});

	it("refuses a record that leaves out a field version 5 adds", () => {
		const { checked: _, ...noChecked } = v5() as Record<string, RecordJson>;
		const { held: __, ...noHeld } = v5() as Record<string, RecordJson>;
		const { handed: ___, ...noHanded } = delivery(v5());
		expect(check(noChecked)).toBeDefined();
		expect(check(noHeld)).toBeDefined();
		expect(check(v5({ delivery: noHanded }))).toBeDefined();
		const { corrected: ____, ...noCorrected } = v5() as Record<string, RecordJson>;
		const { given: _____, ...noGiven } = delivery(v5());
		expect(check(noCorrected)).toBeDefined();
		expect(check(v5({ delivery: noGiven }))).toBeDefined();
	});

	it("refuses a later version it does not know", () => {
		expect(check({ ...(v5() as Record<string, RecordJson>), v: 6 })).toBeDefined();
	});

	it("reads its findings as version 4 does", () => {
		const payload = v5() as Parameters<typeof lensFindings>[0];
		expect(lensFindings(payload)).toEqual([finding("lens.security", source)]);
	});

	it("raises no finding for a fixed report, but shows one that flags an injection attempt", () => {
		const flagBy = (version: string, whyHere = "In the diff") =>
			Finding.create({
				rule: "melian/injection-attempt",
				message: "Planted text",
				file: "src/run.ts",
				startLine: 7,
				snippet: "run(input)",
				occurrence: 0,
				severity: "P1",
				cause: "introduced",
				source: { check: "lens.security", version },
				explanation: { what: "Planted text", whyHere, whatToDo: "Remove it" },
			}).toJSON() as unknown as RecordJson;
		const flag = flagBy(source);
		const answers = [
			{ entry, finding: flag, cited, probe: null },
			{ entry: other, finding: finding("lens.security", source, "Fixed now"), cited, probe: null },
		];
		const uncut = {
			...delivery(v5()),
			handed: (delivery(v5()).handed as object[]).map((each) => ({ ...each, cut: false })),
		};
		const payload = (fields: Record<string, RecordJson>) =>
			v5({ delivery: uncut as RecordJson, held: [], ...fields }) as Parameters<typeof lensFindings>[0];
		expect(check(payload({ checked: answers }) as RecordJson)).toBeUndefined();
		expect(lensFindings(payload({ checked: answers }))).toEqual([finding("lens.security", source), flag]);
		// One flag in two answers, or in a sighting too, is one finding of the run, which a stored round takes once.
		const twice = [answers[0]!, { ...answers[0]!, entry: other }];
		expect(check(payload({ checked: twice }) as RecordJson)).toBeUndefined();
		expect(lensFindings(payload({ checked: twice }))).toEqual([finding("lens.security", source), flag]);
		const sighted = payload({ checked: twice, sightings: [{ finding: flag, cited }] });
		expect(lensFindings(sighted)).toEqual([flag]);
		expect(lensFindings(payload({ checked: answers, sightings: [] }))).toEqual([flag]);
		// Another producer's sighting of the same finding, here the run's planner's, is another finding.
		const planned = flagBy(`${source}@planner`);
		const both = payload({ probe: true, checked: twice, sightings: [{ finding: planned, cited }] });
		expect(check(both as RecordJson)).toBeUndefined();
		expect(lensFindings(both)).toEqual([planned, flag]);
		// A copy that says anything else stays, so a stored round with two of one ID is refused, and no flag is lost.
		const reworded = payload({ checked: twice, sightings: [{ finding: flagBy(source, "Elsewhere"), cited }] });
		expect(lensFindings(reworded)).toEqual([flagBy(source, "Elsewhere"), flag]);
	});

	it("refuses a fixed answer or a restatement of an entry it was not handed", () => {
		expect(check(v5({ held: [{ record: hash("4"), finding: hash("5") }] }))).toMatch(/held/);
		const stray = { entry: { record: hash("4"), finding: hash("5") }, finding: earlier, cited, probe: null };
		expect(check(v5({ checked: [stray] }))).toMatch(/checked/);
	});

	it("refuses a fixed answer or restatement with no delivery to have been handed it", () => {
		expect(check(v5({ delivery: null, held: [] }))).toMatch(/checked/);
		expect(check(v5({ delivery: null, checked: [] }))).toMatch(/held/);
		expect(check(v5({ delivery: null, checked: [], held: [] }))).toBeUndefined();
	});

	it("refuses two fixed answers for one entry", () => {
		const answer = (v5() as { checked: RecordJson[] }).checked[0]!;
		expect(check(v5({ checked: [answer, answer] }))).toMatch(/checked/);
	});

	it("refuses a handed list out of order or with an entry twice", () => {
		const [first, second] = delivery(v5()).handed as RecordJson[];
		expect(check(v5({ delivery: { ...delivery(v5()), handed: [second!, first!] } }))).toMatch(/handed/);
		expect(check(v5({ delivery: { ...delivery(v5()), handed: [first!, first!] }, held: [] }))).toMatch(/handed/);
	});

	it("refuses a fixed answer another lens wrote", () => {
		const answer = { entry, finding: finding("lens.tests", source), cited, probe: null };
		expect(check(v5({ checked: [answer] }))).toMatch(/checked/);
	});

	it("refuses a fixed answer whose entries leave out a file its report cites", () => {
		const answer = { entry, finding: finding("lens.security", source), cited: [], probe: null };
		expect(check(v5({ checked: [answer] }))).toMatch(/checked/);
		const elsewhere = [{ path: "src/price.ts", base: blob, head: blob }];
		expect(check(v5({ checked: [{ ...answer, cited: elsewhere }] }))).toMatch(/checked/);
	});

	it("takes a fixed answer whose entries also state files only the fallen sighting cites", () => {
		// F cites src/price.ts; the guard the report cites is in src/checkout.ts, so `cited` holds both.
		const guard = finding("lens.security", source, "Guarded now", "src/checkout.ts");
		const both = [
			{ path: "src/checkout.ts", base: blob, head: blob },
			{ path: "src/price.ts", base: blob, head: blob },
		];
		expect(check(v5({ checked: [{ entry, finding: guard, cited: both, probe: null }] }))).toBeUndefined();
		expect(check(v5({ checked: [{ entry, finding: guard, cited: [...both].reverse(), probe: null }] }))).toMatch(
			/checked/,
		);
		expect(
			check(v5({ checked: [{ entry, finding: guard, cited: [both[0]!, both[0]!, both[1]!], probe: null }] })),
		).toMatch(/checked/);
	});

	it("names a probe of its own run by the ID run_probe returned, and nothing else", () => {
		const answer = (probe: RecordJson) => ({ entry, finding: finding("lens.security", source), cited, probe });
		expect(check(v5({ probe: true, checked: [answer("p3")] }))).toBeUndefined();
		expect(check(v5({ probe: true, checked: [answer(hash("9"))] }))).toMatch(/schema at \/checked\/0\/probe/);
		expect(check(v5({ probe: true, checked: [answer("p")] }))).toMatch(/schema at \/checked\/0\/probe/);
	});

	it("refuses a fixed answer that names a probe of a run that did not probe", () => {
		const answer = { entry, finding: finding("lens.security", source), cited, probe: "p3" };
		expect(check(v5({ checked: [answer] }))).toBe("names a probe at /checked/0/probe, though its run did not probe");
		expect(check(v5({ checked: [{ ...answer, probe: null }] }))).toBeUndefined();
	});

	it("refuses a fixed answer to an entry whose diff was cut", () => {
		const [first, second] = delivery(v5()).handed as Record<string, RecordJson>[];
		const answers = [entry, other].map((each) => ({
			entry: each,
			finding: finding("lens.security", source, "Fixed now"),
			cited,
			probe: null,
		}));
		const handed = (cut: boolean) => ({ ...delivery(v5()), handed: [first!, { ...second!, cut }] });
		expect(check(v5({ delivery: handed(true), checked: answers, held: [] }))).toBe(
			"answers at /checked/1/entry a report whose diff was cut",
		);
		expect(check(v5({ delivery: handed(false), checked: answers, held: [] }))).toBeUndefined();
	});

	it("refuses a fixed answer a probing run's planner wrote, and takes its prober's", () => {
		const by = (version: string) => ({
			entry,
			finding: finding("lens.security", version, "Fixed now"),
			cited,
			probe: "p3",
		});
		expect(check(v5({ probe: true, checked: [by(`${source}@planner`)] }))).toBe(
			"holds a sighting at /checked/0 from another producer than the record's",
		);
		expect(check(v5({ probe: true, checked: [by(source)] }))).toBeUndefined();
		// The planner still sights findings of its own.
		const planned = [{ finding: finding("lens.security", `${source}@planner`), cited }];
		expect(check(v5({ probe: true, sightings: planned }))).toBeUndefined();
	});

	it("takes a handed entry that holds its record only by the fallback", () => {
		const [first, second] = delivery(v5()).handed as Record<string, RecordJson>[];
		expect(
			check(v5({ delivery: { ...delivery(v5()), handed: [{ ...first!, claims: "fallback" }, second!] } })),
		).toBeUndefined();
	});

	it("orders entries of one record by their finding", () => {
		const [first, second] = delivery(v5()).handed as Record<string, RecordJson>[];
		const same = { ...second!, record: entry.record, finding: "f".repeat(64) };
		expect(check(v5({ delivery: { ...delivery(v5()), handed: [first!, same] }, held: [] }))).toBeUndefined();
		expect(check(v5({ delivery: { ...delivery(v5()), handed: [same, first!] }, held: [] }))).toBe(
			"lists the reports it was handed at /delivery/handed out of order, or one twice",
		);
	});

	it("refuses a restated list out of order or with an entry twice", () => {
		expect(check(v5({ checked: [], held: [other, other] }))).toBe(
			"lists the reports it restated at /held out of order, or one twice",
		);
		expect(check(v5({ checked: [], held: [entry, other] }))).toBeUndefined();
		expect(check(v5({ checked: [], held: [other, entry] }))).toBe(
			"lists the reports it restated at /held out of order, or one twice",
		);
	});

	it("names the field of a fixed answer whose report is no finding", () => {
		const answer = { entry, finding: { rule: "unsafe" }, cited, probe: null };
		expect(check(v5({ checked: [answer] }))).toMatch(
			/^holds a sighting at \/checked\/0\/finding that is not a finding: /,
		);
	});

	it("refuses a fixed answer that states one of the two files its report cites", () => {
		const two = Finding.create({
			rule: "unsafe",
			message: "Fixed now",
			file: "src/run.ts",
			startLine: 7,
			snippet: "run(input)",
			occurrence: 0,
			severity: "P1",
			cause: "introduced",
			source: { check: "lens.security", version: source },
			explanation: { what: "Fixed now", whyHere: "New input", whatToDo: "Validate it" },
			evidence: [{ file: "src/price.ts", startLine: 1, role: "context", revision: "head", snippet: "x" }],
		} as Parameters<typeof Finding.create>[0]).toJSON() as unknown as RecordJson;
		expect(Finding.parse(two).cited()).toEqual(["src/price.ts", "src/run.ts"]);
		expect(check(v5({ checked: [{ entry, finding: two, cited, probe: null }] }))).toMatch(/\/checked\/0\/cited/);
	});

	it("reads a version 4 record's findings from its sightings, and a version 3 record's as they are", () => {
		const sighted = finding("lens.security", source);
		const { delivery: whole, checked: _, held: __, corrected: ____, ...rest } = v5() as Record<string, RecordJson>;
		const { handed: ___, given: _____, ...four } = whole as Record<string, RecordJson>;
		const v4 = { ...rest, v: 4, delivery: four } as Parameters<typeof lensFindings>[0];
		expect(check(v4 as RecordJson)).toBeUndefined();
		expect(lensFindings(v4)).toEqual([sighted]);
		const v3 = { v: 3, sightings: [sighted] } as unknown as Parameters<typeof lensFindings>[0];
		expect(lensFindings(v3)).toEqual([sighted]);
	});

	it("takes a run whose list of contents is known to be short, or empty", () => {
		expect(check(v5({ delivery: { ...delivery(v5()), given: null } }))).toBeUndefined();
		expect(check(v5({ delivery: { ...delivery(v5()), given: [] } }))).toBeUndefined();
	});

	it("refuses a list of contents out of order, or with one twice, and takes two contents of one path", () => {
		const given = (...contents: [string, string][]) =>
			check(
				v5({
					delivery: {
						...delivery(v5()),
						given: contents.map(([path, digit]) => ({ path, oid: digit.repeat(40) })),
					},
				}),
			);
		const refused = "lists the contents it was given at /delivery/given out of order, or one twice";
		expect(given(["a.ts", "1"], ["a.ts", "2"], ["b.ts", "1"])).toBeUndefined();
		expect(given(["b.ts", "1"], ["a.ts", "2"])).toBe(refused);
		expect(given(["a.ts", "2"], ["a.ts", "1"])).toBe(refused);
		expect(given(["a.ts", "1"], ["a.ts", "1"])).toBe(refused);
	});

	it("names each finding its run corrected down, once, and only one it reports", () => {
		const second = finding("lens.security", source, "Another", "src/zeta.ts");
		const ids = [finding("lens.security", source), second].map((each) => Finding.parse(each).id).sort();
		const sightings = [
			{ finding: finding("lens.security", source), cited },
			{ finding: second, cited: [{ ...cited[0]!, path: "src/zeta.ts" }] },
		].sort((a, b) => (Finding.parse(a.finding).id < Finding.parse(b.finding).id ? -1 : 1));
		const corrected = (...named: string[]) =>
			check(v5({ sightings, corrected: named.map((id) => ({ finding: id, from: "P1" })) }));
		const refused = "lists the findings it corrected at /corrected out of order, or one twice";
		expect(corrected(...ids)).toBeUndefined();
		expect(corrected(ids[1]!, ids[0]!)).toBe(refused);
		expect(corrected(ids[0]!, ids[0]!)).toBe(refused);
		expect(corrected(ids[0]!, "f".repeat(16))).toBe("corrects at /corrected/1 a finding it does not report");
		expect(check(v5({ corrected: [{ finding: ids[0]!, from: "P9" }] }))).toBeDefined();
	});

	it("refuses a handed entry whose list or claim is not one Melian writes", () => {
		const [first, second] = delivery(v5()).handed as Record<string, RecordJson>[];
		expect(check(v5({ delivery: { ...delivery(v5()), handed: [{ ...first!, list: 3 }, second!] } }))).toBeDefined();
		expect(
			check(v5({ delivery: { ...delivery(v5()), handed: [{ ...first!, claims: "name" }, second!] } })),
		).toBeDefined();
	});
});
