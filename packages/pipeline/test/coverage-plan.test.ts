import { canonicalJson, Finding } from "@melian-agent/core";
import { describe, expect, it, vi } from "vitest";
import { PlanBytes, PlanError } from "../src/coverage-plan.ts";
import { CoverageAnswer, type CoveragePlan } from "../src/coverage-reader.ts";

const sha = (digit: string) => digit.repeat(40);
const record = (digit: string) => digit.repeat(64);

const finding = Finding.create({
	rule: "wrong-result",
	message: "Wrong result",
	file: "a.ts",
	startLine: 1,
	snippet: "x",
	occurrence: 0,
	severity: "P1",
	cause: "introduced",
	source: { check: "lens.correctness", version: "v@careful" },
	explanation: { what: "Wrong", whyHere: "Here", whatToDo: "Fix it" },
}).toJSON();
const id = finding.properties.id;

// A plan as `melian coverage --plan` writes one, with a row, a standing finding and its candidate.
const plan = (): CoveragePlan =>
	new CoverageAnswer({
		revision: `${sha("a")}..${sha("b")}`,
		mergeBases: "one",
		rows: [
			{
				key: "a.ts",
				lens: "correctness",
				version: "0123456789abcdef",
				level: "careful",
				owed: true,
				reasons: ["noRecord"],
				records: { digest: [record("1")] },
				coveredBy: [],
			},
		],
		findings: [
			{
				id,
				standing: true,
				awaits: "verifier",
				owes: [],
				sightings: [],
				verified: [],
				refuted: [],
				dismissed: [],
				open: [{ record: record("2"), finding: record("3") }],
				advice: [{ record: record("4"), finding: record("5") }],
				candidate: true,
			},
		],
		candidates: [
			{
				id,
				sightings: [{ record: record("2"), finding, cited: [{ path: "a.ts", base: null, head: null }] }],
				answers: [],
			},
		],
		stoppedShort: 0,
		legacyDismissals: 0,
		unanswered: [],
		takenBack: [],
		checks: [],
		missing: [],
		planted: [],
		removed: [],
		relied: [],
		settled: [],
		covering: () => [],
	}).plan({
		changeset: "range-0123456789abcdef",
		base: sha("a"),
		head: sha("b"),
		mergeBases: [sha("a")],
		policy: { commit: sha("a"), tier: "full", floor: "careful" },
		records: { store: null, commit: null, read: [record("1"), record("2")] },
	});

type Plan = {
	records: Record<string, unknown>;
	rows: Record<string, unknown>[];
	findings: Record<string, unknown>[];
	candidates: { sightings: Record<string, unknown>[] }[];
};

const bytes = (text: string) => new TextEncoder().encode(text);
const refusal = (text: string | Uint8Array) => {
	try {
		PlanBytes.parse(typeof text === "string" ? bytes(text) : text);
	} catch (error) {
		if (error instanceof PlanError) return error.code;
		throw error;
	}
	return "accepted";
};
// The canonical bytes of the plan with `change` applied to a copy of it.
const edited = (change: (value: Record<string, unknown>) => void) => {
	const value = JSON.parse(canonicalJson(plan())) as Record<string, unknown>;
	change(value);
	return canonicalJson(value);
};

describe("PlanBytes", () => {
	it("parses the bytes a plan writer writes, and matches the plan it was written from", () => {
		const text = canonicalJson(plan());
		const parsed = PlanBytes.parse(bytes(text));
		expect(parsed.plan).toEqual(plan());
		expect(parsed.text).toBe(text);
		expect(parsed.matches(plan())).toBe(true);
	});

	it("does not match a plan one field away", () => {
		const parsed = PlanBytes.parse(bytes(canonicalJson(plan())));
		const other = plan();
		expect(parsed.matches({ ...other, rows: [{ ...other.rows[0]!, owed: false, reasons: [] }] })).toBe(false);
	});

	it("hashes bytes as SHA-256 in lowercase hex", () => {
		expect(PlanBytes.hash("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
	});

	it("refuses bytes that are not canonical: indented, reordered, not JSON, or not UTF-8", () => {
		expect(refusal(JSON.stringify(plan(), null, 2))).toBe("notCanonical");
		expect(refusal(`${canonicalJson(plan())}\n`)).toBe("notCanonical");
		expect(refusal(JSON.stringify({ v: 1, ...(({ v: _, ...rest }) => rest)(plan()) }))).toBe("notCanonical");
		expect(refusal("{")).toBe("notCanonical");
		expect(refusal(new Uint8Array([0x22, 0xff, 0x22]))).toBe("notCanonical");
	});

	it("refuses an unknown field, at the top and in a row", () => {
		expect(refusal(edited((value) => Object.assign(value, { extra: 1 })))).toBe("invalidPlan");
		expect(
			refusal(edited((value) => Object.assign((value.rows as Record<string, unknown>[])[0]!, { extra: 1 }))),
		).toBe("invalidPlan");
	});

	it.each([1, 2, 3, 4, 6])("refuses version %i, whatever its fields", (v) => {
		expect(refusal(edited((value) => Object.assign(value, { v })))).toBe("invalidPlan");
	});

	it("takes the versions of an owed file its lens has read, and refuses an empty list of them", () => {
		const version = { commit: "a".repeat(40), head: { mode: "100644", oid: "b".repeat(40) } };
		const reading = (read: unknown) =>
			refusal(edited((value) => Object.assign((value.rows as object[])[0]!, { read })));
		expect(reading([version])).toBe("accepted");
		for (const read of [
			[],
			[{ ...version, head: null }],
			[{ ...version, commit: "main" }],
			[{ ...version, more: 1 }],
		])
			expect(reading(read)).toBe("invalidPlan");
	});

	it.each(["open", "advice"])("refuses a finding that does not say which of its sightings are %s", (field) => {
		expect(refusal(edited((value) => delete (value as unknown as Plan).findings[0]![field]))).toBe("invalidPlan");
	});

	it.each([
		["names no record", { finding: record("3") }],
		["names no finding", { record: record("2") }],
		["names a record that is no hash", { record: "2", finding: record("3") }],
		["names a finding that is no hash", { record: record("2"), finding: "3" }],
		["holds an unknown field", { record: record("2"), finding: record("3"), extra: 1 }],
	])("refuses a sighting that %s, whether open or advice", (_, sighting) => {
		for (const field of ["open", "advice"])
			expect(
				refusal(edited((value) => Object.assign((value as unknown as Plan).findings[0]!, { [field]: [sighting] }))),
			).toBe("invalidPlan");
	});

	it("refuses a row reason the reader never gives", () => {
		expect(
			refusal(
				edited((value) => Object.assign((value.rows as Record<string, unknown>[])[0]!, { reasons: ["other"] })),
			),
		).toBe("invalidPlan");
	});

	it("refuses a candidate whose finding core refuses", () => {
		const broken = edited((value) => {
			const [candidate] = value.candidates as { sightings: { finding: Record<string, unknown> }[] }[];
			candidate!.sightings[0]!.finding = { ...candidate!.sightings[0]!.finding, ruleId: "" };
		});
		expect(refusal(broken)).toBe("invalidFinding");
	});

	it.each([
		["an empty changeset", (value: Plan) => Object.assign(value, { changeset: "" })],
		["a base that is no object ID", (value: Plan) => Object.assign(value, { base: "x" })],
		["a record ID read that is no hash", (value: Plan) => Object.assign(value.records, { read: ["x"] })],
		["a level the reader never gives", (value: Plan) => Object.assign(value.rows[0]!, { level: "bogus" })],
		["a finding ID of the wrong shape", (value: Plan) => Object.assign(value.findings[0]!, { id: "x" })],
		["a candidate ID of the wrong shape", (value: Plan) => Object.assign(value.candidates[0]!, { id: "x" })],
		[
			"a sighting record that is no hash",
			(value: Plan) => Object.assign(value.candidates[0]!.sightings[0]!, { record: "x" }),
		],
	])("refuses %s", (_, change) => {
		expect(refusal(edited((value) => change(value as unknown as Plan)))).toBe("invalidPlan");
	});

	it("names where the plan leaves its schema, the root as /", () => {
		const message = (text: string) => {
			try {
				PlanBytes.parse(bytes(text));
			} catch (error) {
				return (error as Error).message;
			}
			return "accepted";
		};
		expect(message("[]")).toBe("the plan does not fit version 5 of its schema at /");
		expect(message(edited((value) => Object.assign(value, { v: 1 })))).toBe(
			"the plan does not fit version 5 of its schema at /v",
		);
	});

	it("refuses bytes that start with a byte order mark", () => {
		expect(refusal(new Uint8Array([0xef, 0xbb, 0xbf, ...bytes(canonicalJson(plan()))]))).toBe("notCanonical");
	});

	it("lets an error that is not core's refusal of a finding through", () => {
		const parse = vi.spyOn(Finding, "parse").mockImplementation(() => {
			throw new TypeError("not a refusal");
		});
		try {
			expect(() => PlanBytes.parse(bytes(canonicalJson(plan())))).toThrow(TypeError);
		} finally {
			parse.mockRestore();
		}
	});
});
