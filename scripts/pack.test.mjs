import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

let directory;
let root;
let env;

const put = (path, content) => {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, typeof content === "string" ? content : JSON.stringify(content));
};
const release = () => join(directory, "releases/one");
const command = () => [process.execPath, [join(root, "scripts/pack.mjs"), "releases/one"]];
const options = (more = {}) => ({ cwd: root, encoding: "utf8", env: { ...env, INIT_CWD: directory, ...more } });
const workspace = (name, version) =>
	put(join(root, "packages", name, "package.json"), {
		name: `@melian-agent/${name}`,
		version,
		scripts: { prepack: "node ../../ran.mjs", postpack: "node ../../ran.mjs", prepare: "node ../../ran.mjs" },
	});

// The script with npm's own packing. What puts sandbox-runtime in has tests of its own, so a stand-in takes its place,
// which can hold a pack once its tarballs are written and before they are published.
beforeEach(() => {
	directory = mkdtempSync(join(tmpdir(), "melian-pack-test-"));
	root = join(directory, "root");
	// npm hands its own settings to what it starts, so a gate run through it could turn scripts off for the script.
	env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^npm_/i.test(name)));
	put(join(root, "scripts/pack.mjs"), readFileSync(new URL("pack.mjs", import.meta.url), "utf8"));
	put(
		join(root, "scripts/carry-sandbox-runtime.mjs"),
		`import { existsSync, writeFileSync } from "node:fs";
export function carrySandboxRuntime() {
	const { HOLD } = process.env;
	if (HOLD === undefined) return;
	writeFileSync(HOLD + "-held", "");
	const until = Date.now() + 40_000;
	while (!existsSync(HOLD + "-go") && Date.now() < until)
		Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
}
`,
	);
	put(
		join(root, "ran.mjs"),
		`import { writeFileSync } from "node:fs";\nwriteFileSync(new URL("ran", import.meta.url), "");\n`,
	);
	put(join(root, "package.json"), {
		name: "root",
		version: "1.0.0",
		type: "module",
		workspaces: ["packages/*"],
		scripts: { build: "node --version" },
	});
	put(join(root, "tools.yaml"), "");
	put(join(root, ".npmrc"), "");
	workspace("pipeline", "1.2.3");
	workspace("core", "1.2.3");
});
afterEach(() => rmSync(directory, { recursive: true, force: true }));

describe("pack.mjs", { timeout: 60_000 }, () => {
	it("runs no lifecycle script of a package it packs", () => {
		expect(spawnSync(...command(), options()).status).toBe(0);
		expect(readdirSync(release()).sort()).toEqual(["melian-agent-core-1.2.3.tgz", "melian-agent-pipeline-1.2.3.tgz"]);
		expect(existsSync(join(root, "ran"))).toBe(false);
	});

	it("publishes one whole release when two are packed at once into one folder", async () => {
		const hold = join(directory, "first");
		const first = spawn(...command(), { ...options({ HOLD: hold }), stdio: ["ignore", "ignore", "pipe"] });
		let stderr = "";
		first.stderr.setEncoding("utf8").on("data", (text) => {
			stderr += text;
		});
		const ended = new Promise((resolve) => first.on("close", resolve));
		try {
			await expect.poll(() => existsSync(`${hold}-held`), { timeout: 30_000 }).toBe(true);
			for (const name of ["pipeline", "core"]) workspace(name, "1.2.4");
			expect(spawnSync(...command(), options()).status).toBe(0);
		} finally {
			put(`${hold}-go`, "");
		}
		expect(await ended).toBe(1);
		expect(readdirSync(join(directory, "releases"))).toEqual(["one"]);
		expect(readdirSync(release()).sort()).toEqual(["melian-agent-core-1.2.4.tgz", "melian-agent-pipeline-1.2.4.tgz"]);
		expect(stderr).toContain("ENOTEMPTY");
	});
});
