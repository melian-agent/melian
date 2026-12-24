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
		},
		checked: [{ entry, finding: finding("lens.security", source, "Fixed now"), cited, probe: null }],
		held: [other],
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
	});

	it("refuses a later version it does not know", () => {
		expect(check({ ...(v5() as Record<string, RecordJson>), v: 6 })).toBeDefined();
	});

	it("reads its findings as version 4 does", () => {
		const payload = v5() as Parameters<typeof lensFindings>[0];
		expect(lensFindings(payload)).toEqual([finding("lens.security", source)]);
	});

	it("raises no finding for a fixed report, but shows one that flags an injection attempt", () => {
		const flag = Finding.create({
			rule: "melian/injection-attempt",
			message: "Planted text",
			file: "src/run.ts",
			startLine: 7,
			snippet: "run(input)",
			occurrence: 0,
			severity: "P1",
			cause: "introduced",
			source: { check: "lens.security", version: source },
			explanation: { what: "Planted text", whyHere: "In the diff", whatToDo: "Remove it" },
		}).toJSON() as unknown as RecordJson;
		const answers = [
			{ entry, finding: flag, cited, probe: null },
			{ entry: other, finding: finding("lens.security", source, "Fixed now"), cited, probe: null },
		];
		const payload = v5({ checked: answers, held: [] }) as Parameters<typeof lensFindings>[0];
		expect(check(payload as RecordJson)).toBeUndefined();
		expect(lensFindings(payload)).toEqual([finding("lens.security", source), flag]);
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
		expect(check(v5({ checked: [answer("p3")] }))).toBeUndefined();
		expect(check(v5({ checked: [answer(hash("9"))] }))).toBeDefined();
		expect(check(v5({ checked: [answer("p")] }))).toBeDefined();
	});

	it("refuses a handed entry whose list or claim is not one Melian writes", () => {
		const [first, second] = delivery(v5()).handed as Record<string, RecordJson>[];
		expect(check(v5({ delivery: { ...delivery(v5()), handed: [{ ...first!, list: 3 }, second!] } }))).toBeDefined();
		expect(
			check(v5({ delivery: { ...delivery(v5()), handed: [{ ...first!, claims: "name" }, second!] } })),
		).toBeDefined();
	});
});
