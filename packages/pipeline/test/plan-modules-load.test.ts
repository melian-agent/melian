import { describe, expect, it, vi } from "vitest";

// The plan's schema and the owed-read document are built as their modules load. A test file that imports either
// statically fails to load whole when that build throws, which no single test reports, so these import inside a test.
describe("modules built at load", () => {
	it("loads the plan's schema", async () => {
		vi.resetModules();
		const { PlanBytes, PlanError } = await import("../src/coverage-plan.ts");
		expect(() => PlanBytes.parse(new TextEncoder().encode("{"))).toThrow(PlanError);
	});

	it("loads the owed-read document", async () => {
		vi.resetModules();
		const { OwedRead } = await import("../src/owed-read.ts");
		const storage = { findDocument: async () => undefined } as unknown as Parameters<typeof OwedRead.kept>[0];
		expect(await OwedRead.kept(storage, "b..h")).toBeUndefined();
	});
});
