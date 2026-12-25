import { canonicalHash, FindingKey } from "@melian-agent/core";
import { describe, expect, it } from "vitest";

const record = "a".repeat(64);
const finding = { properties: { id: "lens.tests/untested-behaviour/abc" }, message: { text: "one" } };

describe("FindingKey", () => {
	it("names a report by its lens record and the hash of the finding as that record holds it", () => {
		const key = FindingKey.of(record, finding);
		expect({ record: key.record, finding: key.finding }).toEqual({ record, finding: canonicalHash(finding) });
		expect(key.text).toBe(JSON.stringify([record, canonicalHash(finding)]));
	});

	it("states the plain pair a record holds, which core stores as JSON", () => {
		const pair = FindingKey.of(record, finding).pair();
		expect(pair).toStrictEqual({ record, finding: canonicalHash(finding) });
	});

	it("matches the same report and no other", () => {
		const key = FindingKey.of(record, finding);
		expect(key.equals(FindingKey.of(record, structuredClone(finding)))).toBe(true);
		expect(key.equals(FindingKey.of("b".repeat(64), finding))).toBe(false);
		expect(key.equals(FindingKey.of(record, { ...finding, message: { text: "two" } }))).toBe(false);
	});

	it("matches a stored pair only when both halves agree", () => {
		const key = FindingKey.of(record, finding);
		expect(key.names({ record, finding: canonicalHash(finding) })).toBe(true);
		expect(key.names({ record: "b".repeat(64), finding: canonicalHash(finding) })).toBe(false);
		expect(key.names({ record, finding: "0".repeat(64) })).toBe(false);
	});

	it("keeps two reports apart that share a finding ID", () => {
		const other = { ...finding, message: { text: "a different failure" } };
		expect(FindingKey.of(record, finding).text).not.toBe(FindingKey.of(record, other).text);
	});
});

describe("FindingKey.from", () => {
	it("reads back the key a record stored as a pair", () => {
		const key = FindingKey.of(record, finding);
		expect(FindingKey.from({ record: key.record, finding: key.finding }).equals(key)).toBe(true);
		expect(FindingKey.from({ record: key.record, finding: "0".repeat(64) }).equals(key)).toBe(false);
	});
});
