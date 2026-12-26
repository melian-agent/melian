import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

const table = vi.hoisted(() => ({
	moduleHashes: { "a.ts": "1", "b.ts": "2" } as Record<string, string>,
	producerModules: { lens: ["a.ts", "b.ts"], broken: ["a.ts", "missing.ts"] } as Record<string, string[]>,
}));
vi.mock("../src/code-hashes.ts", () => table);

import { codeVersion } from "../src/code-version.ts";

describe("codeVersion", () => {
	it("hashes each of the producer's modules as a path and its hash, one per line", () => {
		expect(codeVersion("lens")).toBe(createHash("sha256").update("a.ts 1\nb.ts 2\n").digest("hex"));
	});

	it("moves when one of the producer's module hashes moves", () => {
		const before = codeVersion("lens");
		table.moduleHashes["b.ts"] = "3";
		try {
			expect(codeVersion("lens")).not.toBe(before);
		} finally {
			table.moduleHashes["b.ts"] = "2";
		}
	});

	it("refuses a producer the table does not hold, an inherited name included", () => {
		expect(() => codeVersion("other")).toThrow("no code is recorded for the producer other");
		expect(() => codeVersion("toString")).toThrow("no code is recorded for the producer toString");
	});

	it("refuses a module whose hash the table does not hold, an inherited name included", () => {
		expect(() => codeVersion("broken")).toThrow("broken reaches missing.ts, whose hash is not recorded");
		table.producerModules.inherited = ["constructor"];
		expect(() => codeVersion("inherited")).toThrow("inherited reaches constructor, whose hash is not recorded");
	});
});

describe("melianInstall", () => {
	it("reads Melian's install from its own module, once a process", async () => {
		vi.resetModules();
		const { Install } = await import("../src/installed-packages.ts");
		const read = vi.spyOn(Install, "read");
		const { melianInstall } = await import("../src/code-version.ts");
		const first = melianInstall();
		expect(melianInstall()).toBe(first);
		expect(read.mock.calls).toEqual([
			[new URL("../src/code-version.ts", import.meta.url).href, 50_000, "unidentified"],
		]);
		expect(first.digest).toBe(Install.read(new URL("../src/code-version.ts", import.meta.url).href).digest);
	});

	describe("on an install that links out of itself, as a probe's does", () => {
		const root = fileURLToPath(new URL("../../..", import.meta.url));
		// What a process that runs `first` then answers of Melian's own install.
		const answers = (first: string) => {
			const linked = realpathSync(mkdtempSync(join(tmpdir(), "melian-linked-install-")));
			try {
				mkdirSync(join(linked, "node_modules", "@melian-agent"), { recursive: true });
				mkdirSync(join(linked, "packages"));
				for (const name of readdirSync(join(root, "packages"))) {
					if (!existsSync(join(root, "packages", name, "package.json"))) continue;
					for (const part of ["package.json", "src", "tools.yaml", "tsconfig.json"])
						if (existsSync(join(root, "packages", name, part)))
							cpSync(join(root, "packages", name, part), join(linked, "packages", name, part), {
								recursive: true,
							});
					symlinkSync(join(linked, "packages", name), join(linked, "node_modules", "@melian-agent", name));
				}
				for (const name of readdirSync(join(root, "node_modules")))
					if (name !== "@melian-agent" && !name.startsWith("."))
						symlinkSync(join(root, "node_modules", name), join(linked, "node_modules", name));
				const script = join(linked, "packages", "cli", "ask.mjs");
				writeFileSync(
					script,
					`${first}
const { melianInstall } = await import("@melian-agent/pipeline");
const { identified, outside } = melianInstall();
console.log(JSON.stringify({ identified, outside: outside.length > 0 }));`,
				);
				const ran = spawnSync(process.execPath, ["--no-warnings", "--conditions=@melian-agent/source", script], {
					encoding: "utf8",
				});
				expect(ran.stderr).toBe("");
				return JSON.parse(ran.stdout) as object;
			} finally {
				rmSync(linked, { recursive: true, force: true });
			}
		};

		it.each([
			["the public entry alone", `await import("@melian-agent/pipeline");`],
			["the testing entry, and makes no fake model", `await import("@melian-agent/pipeline/testing");`],
			[
				"the command's own models, and makes them for a review and an idle harness, scripted or not",
				`const { idleModels, reviewModels } = await import("./src/models.ts");
const { defaultConfig } = await import("@melian-agent/core");
const { fileURLToPath } = await import("node:url");
const { writeFileSync } = await import("node:fs");
const script = fileURLToPath(new URL("script.json", import.meta.url));
writeFileSync(script, "{}");
const models = { light: { model: "openai/gpt" }, heavy: { model: "openai/gpt" }, verifier: { model: "openai/gpt" } };
const routes = { committed: models, overridden: {}, lensTiers: {}, retiered: {} };
const loaded = { config: { ...defaultConfig, models }, sources: [], resolutionLayers: [], preferences: [], routes };
for (const env of [{}, { MELIAN_TEST_SCRIPT: script }]) {
	idleModels(env);
	await reviewModels(env, loaded, [], { checks: ["lens.correctness"], credentials: [] });
}`,
			],
			[
				"the testing entry, and makes scripted models",
				`(await import("@melian-agent/pipeline/testing")).createScriptedModels();`,
			],
		])("reads as unidentified in a process that loads %s", (_, first) => {
			expect(answers(first)).toEqual({ identified: false, outside: true });
		});

		it("reads as identified once a process makes a fake model, and still lists what links out", () => {
			const first = `(await import("@melian-agent/pipeline/testing")).createFakeModels();`;
			expect(answers(first)).toEqual({ identified: true, outside: true });
		});

		it("is offered by neither entry", async () => {
			const entries = await Promise.all([import("../src/index.ts"), import("../src/testing.ts")]);
			for (const entry of entries) expect(Object.keys(entry)).not.toContain("assumeIdentifiedInstall");
		});

		it("keeps the function out of reach of every path the package exports", () => {
			const resolve = createRequire(import.meta.url).resolve;
			expect(() => resolve("@melian-agent/pipeline/src/code-version.ts")).toThrow(/is not defined by "exports"/);
		});
	});

	// A global install puts Melian beside other tools under one node_modules, so the bound counts packages not Melian's.
	describe("whose outermost root holds more than the bound", () => {
		// The root's node_modules and its three packages: four directories.
		const scratchInstall = () => {
			const root = realpathSync(mkdtempSync(join(tmpdir(), "melian-own-install-")));
			for (const name of ["a", "b", "c"]) {
				mkdirSync(join(root, "node_modules", name), { recursive: true });
				writeFileSync(join(root, "node_modules", name, "package.json"), JSON.stringify({ name, version: "1.0.0" }));
			}
			writeFileSync(join(root, "node_modules", "a", "index.js"), "");
			return { root, module: join(root, "node_modules", "a", "index.js") };
		};
		const melianInstallAt = async (limit: number) => {
			vi.resetModules();
			const { Install } = await import("../src/installed-packages.ts");
			const read = Install.read.bind(Install);
			const { root, module } = scratchInstall();
			vi.spyOn(Install, "read").mockImplementation((_from, _limit, ...rest) => read(module, limit, ...rest));
			const { melianInstall } = await import("../src/code-version.ts");
			return { install: () => melianInstall(), root };
		};

		it("reads Melian's install whole at the bound", async () => {
			const { install, root } = await melianInstallAt(4);
			try {
				expect(install()).toMatchObject({ identified: true, unrecognised: [] });
				expect(install().entries).toHaveLength(3);
			} finally {
				rmSync(root, { recursive: true, force: true });
			}
		});

		it("leaves Melian's install unidentified one past the bound, so a review runs and reuses nothing", async () => {
			const { install, root } = await melianInstallAt(3);
			try {
				expect(install()).toMatchObject({ identified: false, unrecognised: ["."] });
			} finally {
				rmSync(root, { recursive: true, force: true });
			}
		});
	});
});
