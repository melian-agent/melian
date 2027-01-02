import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { visibleText } from "../packages/core/src/render.ts";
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

	it("reads every part of the pipeline guideline as a standard of the pipeline package", {
		tags: ["needs-git-checkout"],
	}, async () => {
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

	it("shows a file name's control characters as visible text", () => {
		const path = "docs/\u001b[2J.md";
		const [problem] = sizeProblems([{ directory: ".", sections: [{ path, bytes: fileBound + 1 }] }]);
		expect(problem).not.toContain("\u001b");
		expect(problem).toContain(visibleText(path));
	});

	describe("in a repository of its own", () => {
		const repository = (files) => {
			const dir = mkdtempSync(join(tmpdir(), "melian-standards-size-"));
			for (const [path, content] of Object.entries(files)) {
				mkdirSync(dirname(join(dir, path)), { recursive: true });
				writeFileSync(join(dir, path), content);
			}
			const env = {
				...process.env,
				GIT_CONFIG_COUNT: "0",
				GIT_CONFIG_GLOBAL: "/dev/null",
				GIT_CONFIG_SYSTEM: "/dev/null",
			};
			execFileSync("git", ["init", "-q"], { cwd: dir, env });
			execFileSync("git", ["add", "-A"], { cwd: dir, env });
			execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "x"], {
				cwd: dir,
				env,
			});
			return dir;
		};

		it("counts a carrier that holds nothing but imports, which the loader does not return", async () => {
			const padding = " ".repeat(fileBound + 1 - "\n@README.md\n".length);
			const dir = repository({ "AGENTS.md": `${padding}\n@README.md\n`, "README.md": "hello\n" });
			try {
				expect(sizeProblems(await readChains(dir))).toEqual([
					`AGENTS.md is ${fileBound + 1} bytes; the gate allows ${fileBound}, 7/8 of the ${standardsLimits.fileBytes} past which Melian stops reading a standards file. Split it along its sections.`,
				]);
			} finally {
				rmSync(dir, { recursive: true, force: true });
			}
		});

		it("counts an import-only carrier for its own directory and those below it alone", async () => {
			const dir = repository({
				".melian/standards/shared.md": "@../../README.md\n",
				"README.md": "hello\n",
				"a/AGENTS.md": "@../README.md\n",
				"a/.melian/standards/x.md": "@../../../README.md\n",
				"a/sub/AGENTS.md": "Rules for a/sub.\n",
				"ab/AGENTS.md": "Rules for ab.\n",
			});
			try {
				const chains = Object.fromEntries(
					(await readChains(dir)).map(({ directory, sections }) => [
						directory,
						sections.map(({ path }) => path).sort(),
					]),
				);
				const shared = [".melian/standards/shared.md", "README.md"];
				const own = ["a/.melian/standards/x.md", "a/AGENTS.md"];
				expect({ a: chains.a, "a/sub": chains["a/sub"], ab: chains.ab }).toEqual({
					a: [...shared, ...own],
					"a/sub": [...shared, ...own, "a/sub/AGENTS.md"],
					ab: [...shared, "ab/AGENTS.md"],
				});
			} finally {
				rmSync(dir, { recursive: true, force: true });
			}
		});

		it("reads every directory's standards, not only one package's", async () => {
			const dir = repository({
				"a/AGENTS.md": "Rules for a.\n",
				"b/AGENTS.md": "Rules for b.\n@../docs/big.md\n",
				"docs/big.md": "x".repeat(fileBound + 1),
			});
			try {
				const chains = await readChains(dir);
				expect(chains.map(({ directory }) => directory)).toEqual(["a", "b"]);
				expect(sizeProblems(chains)).toEqual([
					`docs/big.md is ${fileBound + 1} bytes; the gate allows ${fileBound}, 7/8 of the ${standardsLimits.fileBytes} past which Melian stops reading a standards file. Split it along its sections.`,
				]);
			} finally {
				rmSync(dir, { recursive: true, force: true });
			}
		});
	});
});
