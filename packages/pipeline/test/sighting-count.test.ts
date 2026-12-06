import { describe, expect, it } from "vitest";
import { type FindingsState, type StoredSighting, sightedBy, sightingCount } from "../src/findings.ts";
import { lensSources } from "../src/lens-tools.ts";

const version = "0123456789ab";
const [run, planner] = lensSources("contracts", version, "deep") as [
	{ check: string; version: string },
	{ check: string; version: string },
];

// A findings document whose finding `id` was sighted at `revision` under each source in `by`. The count reads only the
// keys, so each sighting is a stand-in.
function sighted(entries: readonly (readonly [id: string, revision: string, by: readonly string[]])[]): FindingsState {
	const items: FindingsState["items"] = {};
	for (const [id, revision, by] of entries) {
		const item = items[id] ?? { lifecycle: { status: "new" } as never, sightings: {} };
		items[id] = item;
		const at = item.sightings[revision] ?? {};
		item.sightings[revision] = at;
		for (const key of by) at[key] = {} as StoredSighting;
	}
	return { revisions: [], items, versions: {} };
}

const key = (source: { check: string; version: string }) => `${source.check}@${source.version}`;

describe("sightingCount", () => {
	it("counts a finding a probing run's planner and prober both sighted once", () => {
		const state = sighted([["a", "r", [key(run), key(planner)]]]);
		expect(sightingCount(state, "r", [run, planner])).toBe(1);
	});

	it("counts a finding either of a run's sources sighted alone", () => {
		const state = sighted([
			["a", "r", [key(planner)]],
			["b", "r", [key(run)]],
		]);
		expect(sightingCount(state, "r", [run, planner])).toBe(2);
	});

	it("counts no finding sighted at another revision or by another lens", () => {
		const state = sighted([
			["a", "other", [key(planner)]],
			["b", "r", ["lens.tests@0123456789ab@deep@planner"]],
			["c", "r", [key(run)]],
		]);
		expect(sightingCount(state, "r", [run, planner])).toBe(1);
	});
});

// A sighting as `sightedBy` reads it: a rule, a severity, a path, a message, and no location.
const report = (ruleId: string, severity: "P1" | "P2") =>
	({
		ruleId,
		properties: { severity, path: "src/a.ts" },
		message: { text: ruleId },
		locations: [],
	}) as never as StoredSighting;

describe("sightedBy", () => {
	it.each([
		["the run's own", "P1", "P2"],
		["the planner's", "P2", "P1"],
	] as const)("reads one finding as %s stricter report when both of a run's sources sighted it", (_, own, planned) => {
		const state = sighted([["a", "r", []]]);
		state.items.a!.sightings.r = { [key(run)]: report("own", own), [key(planner)]: report("planned", planned) };
		expect(sightedBy(state, "r", [run, planner])).toEqual([
			{
				id: "a",
				ruleId: own === "P1" ? "own" : "planned",
				severity: "P1",
				path: "src/a.ts",
				line: 1,
				endLine: 1,
				message: own === "P1" ? "own" : "planned",
			},
		]);
	});
});
