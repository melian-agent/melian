import { expect, it } from "vitest";
import { defineDoc, defineDocFamily } from "../src/harness.ts";

// Every other test reaches these through documents defined as a module loads, where a fault stops the load itself.
it("keeps a document's own definition, and never stores a whole copy of one", () => {
	const policy = { deltasSinceBase: 1_000 };
	const latest = defineDoc<{ n: number }>({
		kind: "test.latest",
		version: 1,
		scope: "conversation",
		history: "latest",
		fork: "current",
		initial: () => ({ n: 1 }),
	});
	const family = defineDocFamily<{ n: number }, number>({
		kind: "test.family",
		version: 1,
		scope: "conversation",
		history: "latest",
		fork: "current",
		family: true,
		initial: (n) => ({ n }),
	});
	expect({ kind: latest.definition.kind, first: latest.definition.initial() }).toEqual({
		kind: "test.latest",
		first: { n: 1 },
	});
	expect({ kind: family.definition.kind, first: family.definition.initial(2) }).toEqual({
		kind: "test.family",
		first: { n: 2 },
	});
	expect(latest.definition.checkpointWhen({ n: 1 }, [], policy)).toBe(false);
	expect(family.definition.checkpointWhen({ n: 1 }, [], policy)).toBe(false);
});
