import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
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
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

let directory;
let root;
let env;

const put = (path, content) => {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, typeof content === "string" ? content : JSON.stringify(content));
};
const release = () => join(directory, "releases/one");
const command = (...more) => [process.execPath, [join(root, "scripts/pack.mjs"), "releases/one", ...more]];
const options = (more = {}) => ({
	// Neither the root nor the folder npm says it was called from, so that the script must name each.
	cwd: join(directory, "elsewhere"),
	encoding: "utf8",
	env: { ...env, INIT_CWD: directory, ...more },
});
const packed = (version) => [
	...["core", "pipeline"].map((name) => `melian-agent-${name}-${version}.tgz`),
	"release.json",
];
const asked = () => JSON.parse(readFileSync(join(release(), "release.json"), "utf8"));
const workspace = (name, version) =>
	put(join(root, "packages", name, "package.json"), {
		name: `@melian-agent/${name}`,
		version,
		scripts: { prepack: "node ../../ran.mjs", postpack: "node ../../ran.mjs", prepare: "node ../../ran.mjs" },
	});

// The script with npm's own packing. What makes one package of the tarballs has tests of its own, so a stand-in takes its
// place, which copies them beside what it was asked for, and can hold a pack before its directory gets its name.
beforeEach(() => {
	directory = mkdtempSync(join(tmpdir(), "melian-pack-test-"));
	root = join(directory, "root");
	mkdirSync(join(directory, "elsewhere"));
	// npm hands its own settings to what it starts, so a gate run through it could turn scripts off for the script.
	env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^npm_/i.test(name)));
	put(join(root, "scripts/pack.mjs"), readFileSync(new URL("pack.mjs", import.meta.url), "utf8"));
	put(
		join(root, "scripts/one-package.mjs"),
		`import { cpSync, existsSync, writeFileSync } from "node:fs";
export function onePackage({ packed, directory, release }) {
	cpSync(packed, directory, { recursive: true });
	writeFileSync(directory + "/release.json", JSON.stringify(release ?? null));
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
		scripts: { build: "node build.mjs" },
	});
	put(join(root, "build.mjs"), "");
	mkdirSync(join(root, "node_modules"));
	symlinkSync(fileURLToPath(new URL("../node_modules/semver", import.meta.url)), join(root, "node_modules/semver"));
	put(join(root, "tools.yaml"), "");
	put(join(root, ".npmrc"), "");
	workspace("pipeline", "1.2.3");
	workspace("core", "1.2.3");
});
afterEach(() => rmSync(directory, { recursive: true, force: true }));

describe("pack.mjs", { timeout: 60_000 }, () => {
	it("runs no lifecycle script of a package it packs", () => {
		expect(spawnSync(...command(), options()).status).toBe(0);
		expect(readdirSync(release()).sort()).toEqual(packed("1.2.3"));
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
		expect(readdirSync(release()).sort()).toEqual(packed("1.2.4"));
		expect(stderr).toContain("ENOTEMPTY");
	});

	describe("a release", () => {
		const git = (...args) =>
			execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], {
				cwd: root,
				encoding: "utf8",
				env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
			}).trim();
		const version = "0.1.0-next.20270103.1";
		const pack = () => spawnSync(...command("--version", version), options());
		const refused = "a release is packed from a commit, and this checkout has changes that are not in one";
		beforeEach(() => {
			put(join(root, ".gitignore"), "node_modules\ntools.yaml\nrelease-policy.npmrc\n");
			git("init", "-q");
			git("add", "-A");
			git("add", "-f", "tools.yaml");
			git("commit", "-q", "-m", "one");
		});

		it("gets its version, and the commit it was packed from", () => {
			expect(pack()).toMatchObject({ status: 0 });
			expect(asked()).toEqual({ version, commit: git("rev-parse", "HEAD") });
		});

		it.each([
			["a changed file", () => put(join(root, ".npmrc"), "audit=false\n")],
			["a file git does not know", () => put(join(root, "packages/core/new/x.js"), "")],
			["a file its own build changes", () => git("commit", "-q", "--allow-empty", "-m", "two")],
		])("is refused with %s", (name, change) => {
			if (name.startsWith("a file its own")) {
				put(
					join(root, "build.mjs"),
					`import { writeFileSync } from "node:fs";\nwriteFileSync(".npmrc", "audit=false");\n`,
				);
				git("add", "-A");
			}
			change();
			const { status, stderr } = pack();
			expect(status).toBe(1);
			expect(stderr).toContain(refused);
			expect(readdirSync(join(directory, "releases"))).toEqual([]);
		});

		it("is not what a pack with no version makes, so a changed checkout packs", () => {
			put(join(root, ".npmrc"), "audit=false\n");
			expect(spawnSync(...command(), options()).status).toBe(0);
			expect(asked()).toBeNull();
		});
	});

	it.each([
		["a version that is not one", ["--version", "next"]],
		["a version npm would write another way", ["--version", "v0.1.0"]],
		["a second directory", ["releases/two"]],
	])("refuses %s, and writes nothing", (_, more) => {
		const { status, stderr } = spawnSync(...command(...more), options());
		expect(status).toBe(64);
		expect(stderr).toBe("Usage: npm run pack -- <directory> [--version <version>]\n");
		expect(existsSync(join(directory, "releases"))).toBe(false);
	});
});
