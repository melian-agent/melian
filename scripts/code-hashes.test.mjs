import { spawnSync } from "node:child_process";
import {
	chmodSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { moduleHashes, producerModules } from "../packages/pipeline/src/code-hashes.ts";
import { producers as committed, computeRecord, differences, reachedModules, render, scripts } from "./code-hashes.mjs";

// The entries a scratch repository stubs, beside the two its tests write themselves.
const stubbed = Object.entries(committed)
	.filter(([name]) => name !== "adjudication" && name !== "checks")
	.flatMap(([, entry]) => [entry].flat());

const root = fileURLToPath(new URL("..", import.meta.url));

describe("the recorded code hashes", () => {
	it("match what each producer reaches now", { timeout: 60_000 }, () => {
		const found = differences({ moduleHashes, producerModules }, computeRecord());
		expect(found, `run \`npm run code-hashes\` to record:\n${found.join("\n")}`).toEqual([]);
	});

	it("keeps a miss's evidence and the telemetry it reads out of the adjudication's reach", { timeout: 60_000 }, () => {
		const reached = reachedModules(committed.adjudication);
		for (const module of ["evidence.ts", "telemetry.ts"])
			expect(reached).not.toContain(`packages/pipeline/src/${module}`);
	});

	it("keeps the dependency adapter the CLI injects in the lens's and the verifier's reach", {
		timeout: 60_000,
	}, () => {
		// A dependency read's answer is the adapter's, so a change to it must ask both again.
		for (const producer of ["lens", "verifier"])
			expect(reachedModules(committed[producer])).toContain("packages/pipeline/src/npm-source.ts");
	});

	it("keeps each workspace adapter the host injects in the kept prepare result's reach", { timeout: 60_000 }, () => {
		// The adapter shapes each prepare machine and its network, so a change to it must prepare again.
		for (const adapter of ["container-workspace.ts", "sandbox-workspace.ts", "docker-workspace.ts"])
			expect(reachedModules(committed.workspace)).toContain(`packages/pipeline/src/${adapter}`);
	});

	it("holds each script the pipeline starts by its path, for every producer that reaches its starter", () => {
		const started = readdirSync(join(root, "packages/pipeline/bin")).map((name) => `packages/pipeline/bin/${name}`);
		expect(Object.values(scripts).flat().sort()).toEqual(started.sort());
		for (const [starter, files] of Object.entries(scripts)) {
			const reaching = Object.values(producerModules).filter((paths) => paths.includes(starter));
			expect(reaching).toContain(producerModules.lens);
			for (const paths of reaching) expect(paths).toEqual(expect.arrayContaining(files));
		}
	});
});

describe("the check over a scratch repository", () => {
	let repo;
	const write = (path, text) => {
		mkdirSync(join(repo, path, ".."), { recursive: true });
		writeFileSync(join(repo, path), text);
	};
	const producers = { lens: "src/entry.ts" };

	beforeEach(() => {
		repo = mkdtempSync(join(tmpdir(), "melian-code-hashes-test-"));
		copyFileSync(join(root, "tsconfig.base.json"), join(repo, "tsconfig.base.json"));
		symlinkSync(join(root, "node_modules"), join(repo, "node_modules"));
		write("src/entry.ts", 'import { a } from "./a.ts";\nexport const entry = a;\n');
		write("src/a.ts", "export const a = 1;\n");
		write("src/b.ts", "export const b = 2;\n");
	});
	afterEach(() => {
		vi.unstubAllEnvs();
		rmSync(repo, { recursive: true, force: true });
	});
	const failure = (run) => {
		try {
			run();
		} catch (error) {
			return error.message;
		}
		throw new Error("expected a failure");
	};

	it("lists the modules TypeScript reaches, and no others, by name", { timeout: 60_000 }, () => {
		write("src/entry.ts", 'import { z } from "./z.ts";\nimport { a } from "./a.ts";\nexport const entry = z + a;\n');
		write("src/z.ts", "export const z = 1;\n");
		expect(computeRecord(repo, producers).producerModules).toEqual({
			lens: ["src/a.ts", "src/entry.ts", "src/z.ts"],
		});
	});

	it("lists what every entry of a producer with two reaches, once each", { timeout: 60_000 }, () => {
		write("src/b.ts", 'import { a } from "./a.ts";\nexport const b = a;\n');
		expect(computeRecord(repo, { triage: ["src/entry.ts", "src/b.ts"] }).producerModules).toEqual({
			triage: ["src/a.ts", "src/b.ts", "src/entry.ts"],
		});
	});

	it("refuses a listing that leaves out one of a producer's entries", { timeout: 60_000 }, () => {
		write("packages/pipeline/src/code-hashes.ts", "export const moduleHashes = {};\n");
		expect(failure(() => reachedModules(["src/entry.ts", "packages/pipeline/src/code-hashes.ts"], repo))).toBe(
			"TypeScript did not list packages/pipeline/src/code-hashes.ts itself; the listing is not trustworthy",
		);
	});

	it("orders producers and hashed modules by name, whatever order it reaches them in", { timeout: 60_000 }, () => {
		write("src/entry.ts", 'import { z } from "./z.ts";\nimport { a } from "./a.ts";\nexport const entry = z + a;\n');
		write("src/z.ts", "export const z = 1;\n");
		const record = computeRecord(repo, { beta: "src/entry.ts", alpha: "src/z.ts" });
		expect(Object.keys(record.producerModules)).toEqual(["alpha", "beta"]);
		expect(Object.keys(record.moduleHashes)).toEqual(["src/a.ts", "src/entry.ts", "src/z.ts"]);
	});

	it("refuses an entry TypeScript cannot list, quoting only its errors", { timeout: 60_000 }, () => {
		expect(failure(() => reachedModules("src/missing.ts", repo))).toBe(
			`TypeScript could not list what src/missing.ts reaches: error TS6053: File '${join(repo, "src/missing.ts")}' not found.`,
		);
	});

	it("refuses a module outside the repository", { timeout: 60_000 }, () => {
		const outside = mkdtempSync(join(tmpdir(), "melian-code-hashes-outside-"));
		try {
			writeFileSync(join(outside, "o.ts"), "export const o = 1;\n");
			write(
				"src/entry.ts",
				`import { o } from ${JSON.stringify(join(outside, "o.ts"))};\nexport const entry = o;\n`,
			);
			expect(failure(() => reachedModules("src/entry.ts", repo))).toBe(
				`src/entry.ts reaches ${join(outside, "o.ts")}, outside the repository`,
			);
		} finally {
			rmSync(outside, { recursive: true, force: true });
		}
	});

	it("refuses a listing that leaves out the entry itself", { timeout: 60_000 }, () => {
		write("packages/pipeline/src/code-hashes.ts", "export const moduleHashes = {};\n");
		expect(failure(() => reachedModules("packages/pipeline/src/code-hashes.ts", repo))).toBe(
			"TypeScript did not list packages/pipeline/src/code-hashes.ts itself; the listing is not trustworthy",
		);
	});

	it("records the same hashes from a checkout that converts line endings", { timeout: 60_000 }, () => {
		copyFileSync(join(root, ".gitattributes"), join(repo, ".gitattributes"));
		const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_COUNT: "0" };
		const git = (...args) => {
			const run = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
				cwd: repo,
				env,
				encoding: "utf8",
			});
			expect(run.status, run.stderr).toBe(0);
		};
		write("packages/pipeline/bin/start", "echo one\n");
		const started = { "src/a.ts": ["packages/pipeline/bin/start"] };
		git("init", "-q");
		git("add", ".gitattributes", "src", "packages");
		git("commit", "-q", "-m", "lf");
		const recorded = computeRecord(repo, producers, started);
		git("config", "core.autocrlf", "true");
		for (const folder of ["src", "packages"]) rmSync(join(repo, folder), { recursive: true });
		git("checkout", "--", "src", "packages");
		expect(computeRecord(repo, producers, started)).toEqual(recorded);
	});

	it("leaves no scratch directory behind", { timeout: 60_000 }, () => {
		const temporary = mkdtempSync(join(tmpdir(), "melian-code-hashes-tmpdir-"));
		try {
			vi.stubEnv("TMPDIR", temporary);
			expect(reachedModules("src/entry.ts", repo)).toEqual(["src/a.ts", "src/entry.ts"]);
			expect(readdirSync(temporary)).toEqual([]);
		} finally {
			rmSync(temporary, { recursive: true, force: true });
		}
	});

	it("names the producer and the module whose text changed without its line", { timeout: 60_000 }, () => {
		const recorded = computeRecord(repo, producers);
		write("src/a.ts", "export const a = 3;\n");
		expect(differences(recorded, computeRecord(repo, producers))).toEqual([
			"lens: src/a.ts changed since its hash was recorded",
		]);
	});

	it("names a script that changed alone, which a module it reaches starts by its path", { timeout: 60_000 }, () => {
		write("bin/start", "echo one\n");
		const started = { "src/a.ts": ["bin/start"], "src/b.ts": ["bin/unreached"] };
		const recorded = computeRecord(repo, producers, started);
		expect(recorded.producerModules).toEqual({ lens: ["bin/start", "src/a.ts", "src/entry.ts"] });
		write("bin/start", "echo two\n");
		expect(differences(recorded, computeRecord(repo, producers, started))).toEqual([
			"lens: bin/start changed since its hash was recorded",
		]);
	});

	it("names a module the producer now reaches that its list lacks", { timeout: 60_000 }, () => {
		const recorded = computeRecord(repo, producers);
		write("src/entry.ts", 'import { a } from "./a.ts";\nimport { b } from "./b.ts";\nexport const entry = a + b;\n');
		expect(differences(recorded, computeRecord(repo, producers))).toEqual([
			"lens: now reaches src/b.ts, which its list lacks",
			"lens: src/entry.ts changed since its hash was recorded",
		]);
	});

	it("names a module the producer no longer reaches that its list names", { timeout: 60_000 }, () => {
		const recorded = computeRecord(repo, producers);
		write("src/entry.ts", "export const entry = 1;\n");
		expect(differences(recorded, computeRecord(repo, producers))).toEqual([
			"lens: no longer reaches src/a.ts, which its list names",
			"lens: src/entry.ts changed since its hash was recorded",
			"src/a.ts: hashed, but no producer reaches it",
		]);
	});
});

describe("the command", () => {
	let repo;
	const write = (path, text) => {
		mkdirSync(join(repo, path, ".."), { recursive: true });
		writeFileSync(join(repo, path), text);
	};
	// A copy of the script in a scratch repository, whose root it takes from its own place, so it never writes this one.
	const run = (...args) =>
		spawnSync(process.execPath, [join(repo, "scripts/code-hashes.mjs"), ...args], { cwd: repo, encoding: "utf8" });

	beforeEach(() => {
		repo = mkdtempSync(join(tmpdir(), "melian-code-hashes-command-"));
		copyFileSync(join(root, "tsconfig.base.json"), join(repo, "tsconfig.base.json"));
		symlinkSync(join(root, "node_modules"), join(repo, "node_modules"));
		write("scripts/code-hashes.mjs", readFileSync(join(root, "scripts/code-hashes.mjs"), "utf8"));
		write("packages/pipeline/src/adjudication.ts", 'import { a } from "./a.ts";\nexport const n = a;\n');
		write("packages/pipeline/src/checks.ts", "export const checks = 1;\n");
		for (const path of stubbed) write(path, "export {};\n");
		write("packages/pipeline/src/a.ts", "export const a = 1;\n");
	});
	afterEach(() => rmSync(repo, { recursive: true, force: true }));

	it("writes a record that it then reads as matching", { timeout: 60_000 }, () => {
		expect(run("--write").status).toBe(0);
		expect(existsSync(join(repo, "packages/pipeline/src/code-hashes.ts"))).toBe(true);
		expect(run()).toMatchObject({ status: 0, stdout: "" });
	});

	it("checks nothing when another module imports it", { timeout: 60_000 }, () => {
		expect(run("--write").status).toBe(0);
		write("packages/pipeline/src/a.ts", "export const a = 2;\n");
		const script = pathToFileURL(join(repo, "scripts/code-hashes.mjs")).href;
		const imported = spawnSync(
			process.execPath,
			["--input-type=module", "-e", `await import(${JSON.stringify(script)});`],
			{
				cwd: repo,
				encoding: "utf8",
			},
		);
		expect(imported).toMatchObject({ status: 0, stdout: "" });
	});

	it("prints each difference and the command, and fails, once a module changes", { timeout: 60_000 }, () => {
		expect(run("--write").status).toBe(0);
		write("packages/pipeline/src/a.ts", "export const a = 2;\n");
		expect(run()).toMatchObject({
			status: 1,
			stdout:
				"adjudication: packages/pipeline/src/a.ts changed since its hash was recorded\nRun `npm run code-hashes` to record them.\n",
		});
	});
});

describe("the command's formatting", () => {
	let repo;
	// A fake Biome that records where and how it ran, and exits with BIOME_EXIT.
	beforeEach(() => {
		repo = mkdtempSync(join(tmpdir(), "melian-code-hashes-format-"));
		copyFileSync(join(root, "tsconfig.base.json"), join(repo, "tsconfig.base.json"));
		mkdirSync(join(repo, "node_modules/.bin"), { recursive: true });
		for (const name of readdirSync(join(root, "node_modules")))
			if (name !== ".bin") symlinkSync(join(root, "node_modules", name), join(repo, "node_modules", name));
		symlinkSync(join(root, "node_modules/.bin/tsc"), join(repo, "node_modules/.bin/tsc"));
		writeFileSync(
			join(repo, "node_modules/.bin/biome"),
			'#!/bin/sh\nprintf "%s\\n" "$PWD" "$@" > "$0.args"\nexit "$BIOME_EXIT"\n',
		);
		chmodSync(join(repo, "node_modules/.bin/biome"), 0o755);
		mkdirSync(join(repo, "scripts"));
		writeFileSync(join(repo, "scripts/code-hashes.mjs"), readFileSync(join(root, "scripts/code-hashes.mjs"), "utf8"));
		mkdirSync(join(repo, "packages/pipeline/src"), { recursive: true });
		writeFileSync(join(repo, "packages/pipeline/src/adjudication.ts"), "export const n = 1;\n");
		writeFileSync(join(repo, "packages/pipeline/src/checks.ts"), "export const checks = 1;\n");
		for (const path of stubbed) {
			mkdirSync(join(repo, path, ".."), { recursive: true });
			writeFileSync(join(repo, path), "export {};\n");
		}
	});
	afterEach(() => rmSync(repo, { recursive: true, force: true }));
	const write = (exit) =>
		spawnSync(process.execPath, [join(repo, "scripts/code-hashes.mjs"), "--write"], {
			cwd: tmpdir(),
			encoding: "utf8",
			env: { ...process.env, BIOME_EXIT: String(exit) },
		});

	it("formats the record it wrote, from the repository's root", { timeout: 60_000 }, () => {
		expect(write(0).status).toBe(0);
		expect(readFileSync(join(repo, "node_modules/.bin/biome.args"), "utf8")).toBe(
			`${repo}\nformat\n--write\npackages/pipeline/src/code-hashes.ts\n`,
		);
	});

	it("fails with Biome's own status when Biome fails", { timeout: 60_000 }, () => {
		expect(write(3).status).toBe(3);
	});
});

describe("differences", () => {
	const record = { moduleHashes: { "a.ts": "1", "b.ts": "2" }, producerModules: { lens: ["a.ts", "b.ts"] } };

	it("finds nothing in a matching record", () => {
		expect(differences(record, structuredClone(record))).toEqual([]);
	});

	it("names a producer that has gone, and one that is new", () => {
		const computed = { moduleHashes: record.moduleHashes, producerModules: { other: ["a.ts", "b.ts"] } };
		expect(differences(record, computed)).toEqual([
			"lens: recorded, but no longer a producer",
			"lens: no longer reaches a.ts, which its list names",
			"lens: no longer reaches b.ts, which its list names",
			"other: a producer with no recorded modules",
			"other: now reaches a.ts, which its list lacks",
			"other: now reaches b.ts, which its list lacks",
		]);
	});

	it("orders its lines by producer name", () => {
		const recorded = { moduleHashes: { "a.ts": "1" }, producerModules: { zed: ["a.ts"] } };
		const computed = { moduleHashes: { "a.ts": "1" }, producerModules: { alpha: ["a.ts"] } };
		expect(differences(recorded, computed)).toEqual([
			"alpha: a producer with no recorded modules",
			"alpha: now reaches a.ts, which its list lacks",
			"zed: recorded, but no longer a producer",
			"zed: no longer reaches a.ts, which its list names",
		]);
	});
});

describe("the recorded layout", () => {
	let scratch;
	beforeEach(() => {
		scratch = mkdtempSync(join(tmpdir(), "melian-code-hashes-merge-"));
	});
	afterEach(() => rmSync(scratch, { recursive: true, force: true }));

	const merge = (base, ours, theirs) => {
		for (const [name, record] of Object.entries({ base, ours, theirs }))
			writeFileSync(join(scratch, name), render(record));
		const run = spawnSync(
			"git",
			["merge-file", "-p", join(scratch, "ours"), join(scratch, "base"), join(scratch, "theirs")],
			{
				encoding: "utf8",
			},
		);
		return { conflicts: run.status, text: run.stdout };
	};
	const record = (hashes) => ({ moduleHashes: hashes, producerModules: { lens: Object.keys(hashes) } });

	it("lets two pull requests that change neighbouring modules merge without a conflict", () => {
		const base = record({ "a.ts": "1", "b.ts": "2", "c.ts": "3" });
		const ours = record({ "a.ts": "1", "b.ts": "20", "c.ts": "3" });
		const theirs = record({ "a.ts": "1", "b.ts": "2", "c.ts": "30" });
		const merged = merge(base, ours, theirs);
		expect(merged.conflicts).toBe(0);
		expect(merged.text).toBe(render(record({ "a.ts": "1", "b.ts": "20", "c.ts": "30" })));
	});

	it("conflicts when two pull requests add different modules in the same gap, which git cannot order", () => {
		const base = record({ "a.ts": "1", "d.ts": "4" });
		const ours = record({ "a.ts": "1", "b.ts": "2", "d.ts": "4" });
		const theirs = record({ "a.ts": "1", "c.ts": "3", "d.ts": "4" });
		expect(merge(base, ours, theirs).conflicts).toBeGreaterThan(0);
	});
});
