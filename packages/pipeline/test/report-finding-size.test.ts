import { maxFindingTextBytes } from "@melian-agent/core";
import { backgroundContext as context } from "@melian-agent/pipeline";
import { expect, it } from "vitest";
import type { ToolExecutionApi } from "../src/harness.ts";
import { LensDocument, reportFinding } from "../src/lens-tools.ts";

const report = {
	file: "src/a.ts",
	line: 1,
	rule: "null-dereference",
	severity: "P1" as const,
	explanation: { what: "w", why: "x".repeat(maxFindingTextBytes), fix: "f" },
	failureScenario: "s",
	evidence: [{ file: "src/a.ts", line: 1, role: "cause" as const }],
};

// A lens conversation with no token or tool budget, whose document holds no spend until a tool writes one.
function lens() {
	const document: { lens: object; spend?: object } = {
		lens: {
			name: "correctness",
			version: "1",
			review: 1,
			tools: ["read_file"],
			severities: ["P1"],
			rules: [{ id: "null-dereference", description: "d" }],
			budget: 8,
			coverage: { scope: "", paths: ["**"], nearer: [] },
			revision: {
				repoRoot: "/nowhere",
				nonce: "0123456789abcdef01234567",
				base: "a".repeat(40),
				head: "b".repeat(40),
				files: [],
			},
		},
	};
	const call = async (taskId: number) => {
		const api = {
			conversationId: 1,
			taskId,
			snapshot: async (kind: unknown) => (kind === LensDocument ? structuredClone(document) : undefined),
			commit: async (write: (tx: unknown) => Promise<unknown>) => write({ doc: async () => document }),
		} as unknown as ToolExecutionApi;
		const result = await reportFinding.execute(report, api, context);
		return JSON.stringify(result);
	};
	return { document, call };
}

it("counts a report too large to store once, however often a crash replays it", async () => {
	const { document, call } = lens();
	expect(await call(7)).toContain("report_finding was not recorded");
	expect(document.spend).toEqual({ calls: [], oversized: [7] });
	expect(await call(7)).toContain("report_finding was not recorded");
	expect(document.spend).toEqual({ calls: [], oversized: [7] });
	await call(8);
	expect(document.spend).toEqual({ calls: [], oversized: [7, 8] });
});
