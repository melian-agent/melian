import { scrutinyLevels } from "@melian-agent/core";
import { describe, expect, it } from "vitest";
import { lensRunOf, lensSource, lensSources } from "../src/lens-tools.ts";

const version = "0123456789ab";

describe("lensRunOf", () => {
	it.each(scrutinyLevels)("maps a planner's source and a prober's source at %s to one run", (level) => {
		const run = lensSource("contracts", version, level);
		const sources = lensSources("contracts", version, level);
		expect(sources).toEqual([run, { check: "lens.contracts", version: `${version}@${level}@planner` }]);
		expect(sources.map(lensRunOf)).toEqual([run, run]);
	});

	it("maps a version 1 lens task's source, which names no level, to itself", () => {
		const run = lensSource("contracts", version, undefined);
		expect(lensSources("contracts", version, undefined)).toEqual([run]);
		expect(lensRunOf(run)).toEqual({ check: "lens.contracts", version });
	});

	it.each([
		["a check that is not a lens", { check: "static.biome", version: `${version}@deep` }],
		["a lens source with no version", { check: "lens.contracts" }],
		["a version no shared record accepts", { check: "lens.contracts", version: `${version}@deep@prober` }],
	])("names no run for %s", (_, source) => {
		expect(lensRunOf(source)).toBeUndefined();
	});
});
