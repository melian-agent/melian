import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const check = parse(readFileSync(fileURLToPath(new URL("../.github/workflows/check.yml", import.meta.url)), "utf8"));

describe("the check workflow", () => {
	it("bounds every job, so a test that never ends cannot hold a runner for GitHub's six hours", () => {
		expect(Object.entries(check.jobs).map(([job, { "timeout-minutes": minutes }]) => [job, minutes])).toEqual([
			["check", 30],
			["test-macos", 30],
			["check-macos", 5],
		]);
	});
});
