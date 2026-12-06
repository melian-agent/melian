import { lensVersionParts, scrutinyLevels } from "@melian-agent/core";
import { describe, expect, it } from "vitest";
import { lensSources } from "../src/lens-tools.ts";

const version = "0123456789ab";

describe("lensSources", () => {
	it.each(scrutinyLevels)("names a probing run's own source and its planner's at %s", (level) => {
		expect(lensSources("contracts", version, level)).toEqual([
			{ check: "lens.contracts", version: `${version}@${level}` },
			{ check: "lens.contracts", version: `${version}@${level}@planner` },
		]);
	});

	it("names one source for a version 1 lens task, which names no level", () => {
		expect(lensSources("contracts", version, undefined)).toEqual([{ check: "lens.contracts", version }]);
	});

	// Core reads a record's lens source apart from the pipeline, so the two must agree on every shape a run writes.
	it.each([...scrutinyLevels, undefined])("writes only sources core's record check reads back at %s", (level) => {
		expect(lensSources("contracts", version, level).map((source) => lensVersionParts(source.version ?? ""))).toEqual(
			level === undefined
				? [{ hash: version, planner: false }]
				: [
						{ hash: version, level, planner: false },
						{ hash: version, level, planner: true },
					],
		);
	});
});
