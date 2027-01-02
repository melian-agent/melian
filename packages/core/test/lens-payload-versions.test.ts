import { Finding, lensFindings, type RecordJson, reviewPayloads } from "@melian-agent/core";
import { describe, expect, it } from "vitest";

const lensVersion = "0123456789ab";
const hash = (digit: string) => digit.repeat(64);
const sighted = Finding.create({
	rule: "unsafe",
	message: "Unsafe input",
	file: "src/run.ts",
	startLine: 7,
	snippet: "run(input)",
	occurrence: 0,
	severity: "P1",
	cause: "introduced",
	source: { check: "lens.security", version: `${lensVersion}@careful` },
	explanation: { what: "Unsafe input", whyHere: "New input", whatToDo: "Validate it" },
}).toJSON() as unknown as RecordJson;
const blob = { mode: "100644", oid: "d".repeat(40) };
const cited = [{ path: "src/run.ts", base: blob, head: blob }];
const delivery = {
	coverageVersion: 1,
	mergeBases: 1,
	shown: [{ ...cited[0], rows: hash("7"), whole: true, policy: hash("8") }],
};
const v4 = {
	v: 4,
	name: "security",
	version: lensVersion,
	level: "careful",
	probe: false,
	outcome: { status: "unanswered", reason: "withheld" },
	sightings: [{ finding: sighted, cited }],
	delivery,
	check: null,
};
const bare = { ...v4, sightings: [sighted], delivery: null };
const check = (payload: object) => reviewPayloads.lens!(payload as RecordJson);

describe("a lens record's payload", () => {
	it.each([
		["4", v4],
		["3", { ...bare, v: 3 }],
		["2", { ...bare, v: 2 }],
		["1", { ...bare, v: 1 }],
	])("is taken at version %s, and gives the findings its sightings hold", (_, payload) => {
		expect(check(payload)).toBeUndefined();
		expect(lensFindings(payload as unknown as Parameters<typeof lensFindings>[0])).toEqual([sighted]);
	});

	// Version 5 belonged to the first fix-check design. Nothing wrote it, by issue #961.
	it("is refused at version 5 with that design's fields", () => {
		const fields = { delivery: { ...delivery, handed: [] }, checked: [], held: [] };
		expect(check({ ...v4, ...fields, v: 5 })).toMatch(/^does not match its schema/);
	});

	describe("at version 5, of a run shown only a file's new lines", () => {
		const earlier = { mode: "100644", oid: "e".repeat(40) };
		const shown = (fields: object) => ({ ...delivery, shown: [{ ...delivery.shown[0], ...fields }] });
		const v5 = { ...v4, v: 5, delivery: shown({ since: earlier }) };

		// The same file, with a second one whose record holds `fields`.
		const beside = (fields: object) => ({
			...v5.delivery,
			shown: [v5.delivery.shown[0], { ...v5.delivery.shown[0], path: "src/z.ts", ...fields }],
		});

		it("is taken, and gives the findings its sightings hold", () => {
			expect(check(v5)).toBeUndefined();
			expect(lensFindings(v5 as unknown as Parameters<typeof lensFindings>[0])).toEqual([sighted]);
		});

		// An older Melian would read such a version 4 record as one shown the whole diff.
		it("is refused at version 4", () => {
			expect(check({ ...v5, v: 4 })).toMatch(/^does not match its schema/);
		});

		it.each([
			["with no such file", { delivery }, /only the new lines of/],
			["with no delivery", { delivery: null }, /schema at \/delivery/],
			["when nothing is new", { delivery: shown({ since: blob }) }, /holds none/],
			["when the file is gone", { delivery: shown({ since: earlier, head: null }) }, /holds none/],
			["when its mode changed", { delivery: shown({ since: { ...earlier, mode: "100755" } }) }, /mode changed/],
			["when nothing is new in one of two files", { delivery: beside({ since: blob }) }, /holds none/],
			[
				"when one of two files changed mode",
				{ delivery: beside({ since: { ...earlier, mode: "100755" } }) },
				/mode changed/,
			],
			[
				"out of path order",
				{ delivery: { ...v5.delivery, shown: [v5.delivery.shown[0], v5.delivery.shown[0]] } },
				/path order/,
			],
		])("is refused %s", (_, fields, why) => {
			expect(check({ ...v5, ...fields })).toMatch(why);
		});
	});

	it.each([
		["checked", { checked: [] }],
		["held", { held: [] }],
		["handed", { delivery: { ...delivery, handed: [] } }],
	])("is refused at version 4 with version 5's %s", (_, field) => {
		expect(check({ ...v4, ...field })).toMatch(/^does not match its schema/);
	});
});
