import { scrutinyLevels } from "@melian-agent/core";
import { describe, expect, it } from "vitest";
import { lensSource, lensSources } from "../src/lens-tools.ts";

const version = "0123456789ab";

describe("lensSources", () => {
	it.each(scrutinyLevels)("names a probing run's own source and its planner's at %s", (level) => {
		expect(lensSources("contracts", version, level)).toEqual([
			lensSource("contracts", version, level),
			{ check: "lens.contracts", version: `${version}@${level}@planner` },
		]);
	});

	it("names one source for a version 1 lens task, which names no level", () => {
		expect(lensSources("contracts", version, undefined)).toEqual([{ check: "lens.contracts", version }]);
	});
});
