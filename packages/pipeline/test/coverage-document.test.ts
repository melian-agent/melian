import { describe, expect, it, vi } from "vitest";

// The module is imported inside the test, so a definition that fails at load fails this test rather than the file.
describe("the coverage document", () => {
	it("is stored as melian.coverage version 1 in the changeset's root conversation, empty at first", async () => {
		vi.resetModules();
		const { CoverageDocument } = await import("../src/file-coverage.ts");

		expect(CoverageDocument.definition).toMatchObject({
			kind: "melian.coverage",
			version: 1,
			scope: "conversation",
			history: "latest",
			fork: "current",
		});
		expect(CoverageDocument.definition.initial()).toEqual({
			changeset: null,
			sequence: 0,
			pending: {},
			epochs: {},
			records: {},
			findings: {},
		});
	});
});
