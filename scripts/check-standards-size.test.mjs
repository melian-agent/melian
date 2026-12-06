import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { standardsLimits } from "../packages/core/src/standards.ts";
import { chainBound, fileBound, readChains, sizeProblems } from "./check-standards-size.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const chain = (...bytes) => [
	{ directory: "packages/x", sections: bytes.map((size, i) => ({ path: `f${i}.md`, bytes: size })) },
];

describe("check-standards-size", () => {
	it("allows 7/8 of Melian's limits, taken from standardsLimits", () => {
		expect(fileBound).toBe(229_376);
		expect(fileBound).toBe((standardsLimits.fileBytes * 7) / 8);
		expect(chainBound).toBe((standardsLimits.totalBytes * 7) / 8);
	});

	it("passes a file at the bound and fails one a byte past it, naming the file, its size and the bound", () => {
		expect(sizeProblems(chain(fileBound))).toEqual([]);
		expect(sizeProblems(chain(fileBound + 1))).toEqual([
			`f0.md is ${fileBound + 1} bytes; the gate allows ${fileBound}, 7/8 of the ${standardsLimits.fileBytes} past which Melian stops reading a standards file. Split it along its sections.`,
		]);
	});

	it("passes a chain at the bound and fails one a byte past it", () => {
		const full = [fileBound, fileBound, fileBound, fileBound];
		expect(full.reduce((sum, bytes) => sum + bytes)).toBe(chainBound);
		expect(sizeProblems(chain(...full))).toEqual([]);
		expect(sizeProblems(chain(...full, 1))).toEqual([
			`the standards for packages/x total ${chainBound + 1} bytes; the gate allows ${chainBound}, 7/8 of the ${standardsLimits.totalBytes} past which Melian stops reading them.`,
		]);
	});

	it("names a file once though several chains read it", () => {
		const big = { path: "big.md", bytes: fileBound + 1 };
		expect(
			sizeProblems([
				{ directory: "a", sections: [big] },
				{ directory: "b", sections: [big] },
			]),
		).toHaveLength(1);
	});

	it("reads every part of the pipeline guideline as a standard of the pipeline package", async () => {
		const chains = await readChains(root);
		const pipeline = chains.find(({ directory }) => directory === "packages/pipeline");
		expect(pipeline?.sections.map(({ path }) => path)).toEqual(
			expect.arrayContaining([
				"docs/guidelines/pipeline.md",
				"docs/guidelines/pipeline-verdicts.md",
				"docs/guidelines/pipeline-records.md",
			]),
		);
		expect(sizeProblems(chains)).toEqual([]);
	});
});
