import { describe, expect, it } from "vitest";
import { type FindingsState, type StoredSighting, sightingCount } from "../src/findings.ts";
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
		const item = (items[id] ??= { lifecycle: { status: "new" } as never, sightings: {} });
		for (const key of by) (item.sightings[revision] ??= {})[key] = {} as StoredSighting;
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
