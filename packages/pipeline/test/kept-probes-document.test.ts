import { expect, it, vi } from "vitest";

// Loaded inside the test, so what the module defines at load is under it.
it("keeps the runs of kept probes in a document of its own, which starts with none", async () => {
	vi.resetModules();
	const { KeptProbeRuns } = await import("../src/kept-probes.ts");
	const { kind, version, scope, history, fork, initial } = KeptProbeRuns.definition;
	expect({ kind, version, scope, history, fork, initial: initial() }).toEqual({
		kind: "melian.kept-probe-runs",
		version: 1,
		scope: "conversation",
		history: "latest",
		fork: "current",
		initial: { runs: {} },
	});
});
