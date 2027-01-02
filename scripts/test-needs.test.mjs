import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { needTags, renderUnable, testNeeds } from "../test-needs.ts";

const checkout = fileURLToPath(new URL("../", import.meta.url));
let root;

// A project with none of this checkout's .git, whose node_modules is a link, as a probe's is.
beforeAll(() => {
	root = realpathSync(mkdtempSync(join(tmpdir(), "melian-test-needs-")));
	mkdirSync(join(root, "test"));
	symlinkSync(join(checkout, "node_modules"), join(root, "node_modules"), "dir");
	const module = JSON.stringify(join(checkout, "test-needs.ts"));
	const runner = JSON.stringify(join(checkout, "test-needs-runner.ts"));
	writeFileSync(
		join(root, "vitest.config.ts"),
		`import { needTags } from ${module};
export default { test: { include: ["test/*.test.ts"], globalSetup: [${module}], runner: ${runner}, tags: await needTags(import.meta.dirname, process.env) } };`,
	);
	writeFileSync(
		join(root, "test/a.test.ts"),
		`import { existsSync } from "node:fs";
import { expect, it } from "vitest";
it("plain", () => expect(1).toBe(process.env.BREAK ? 2 : 1));
it("reads git", { tags: ["needs-git-checkout"] }, () => expect(existsSync(".git")).toBe(true));`,
	);
	// A group whose own setup would fail without what it needs, and a file that checks a need for itself.
	writeFileSync(
		join(root, "test/b.test.ts"),
		`import { beforeAll, describe, it } from "vitest";
import { unmet } from ${module};
beforeAll(() => { throw new Error("the file's setup ran"); });
describe("a group", { tags: ["needs-sandbox"], meta: unmet("needs-sandbox", true) }, () => {
	beforeAll(() => { throw new Error("the group's setup ran"); });
	it("starts one", () => {});
	describe("within", () => { it("starts two", () => {}); });
});`,
	);
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

function run(args, more = {}) {
	const { CI: _, FORCE_COLOR: _force, ...env } = process.env;
	const vitest = join(checkout, "node_modules/vitest/vitest.mjs");
	const { status, stdout, stderr } = spawnSync(
		process.execPath,
		[vitest, ...(args[0] === "related" ? [] : ["run"]), ...args, "--run", "--configLoader=runner", "--root", root],
		{ cwd: root, encoding: "utf8", env: { ...env, GIT_CEILING_DIRECTORIES: tmpdir(), NO_COLOR: "1", ...more } },
	);
	return { status, output: stdout + stderr };
}

const skipped = "- needs-git-checkout, the repository's own .git, which a copy of its files does not have: reads git\n";

describe("a run that skips a test for what it needs", { timeout: 60_000 }, () => {
	it.each([
		["its file is named", ["a.test.ts"]],
		["its file is named, whatever the reporter", ["a.test.ts", "--reporter=json"]],
		["it is named", ["-t", "^reads git$"]],
		["its tag is asked for", ["a.test.ts", "--tags-filter=needs-git-checkout"]],
		["its tag alone is asked for", ["--tags-filter=needs-git-checkout"]],
		["another tag is left out", ["a.test.ts", "--tags-filter=!needs-sandbox"]],
		["its line is named", ["test/a.test.ts:4"]],
		["a file it imports is named", ["related", "test/a.test.ts"]],
	])("exits 125 and says why when %s", (_, args) => {
		const { status, output } = run(args);
		expect(status, output).toBe(125);
		expect(output).toContain(skipped);
		expect(output).toContain("So this run exits 125");
	});

	it("says why and keeps the exit code of the rest when the whole suite runs", () => {
		const { status, output } = run([]);
		expect(status, output).toBe(0);
		expect(output).toContain(skipped);
		expect(output).toContain("The run was of the whole suite");
	});

	it.each([
		["names another test", ["a.test.ts", "-t", "^plain$"]],
		["leaves it out by its tag", ["a.test.ts", "--tags-filter=!needs-git-checkout"]],
		["names another line", ["test/a.test.ts:3"]],
	])("says nothing and exits 0 when the run %s", (_, args) => {
		const { status, output } = run(args);
		expect(status, output).toBe(0);
		expect(output).not.toContain("needs-git-checkout,");
	});

	it("runs no setup of a file or group whose every test is skipped, and lists each test", () => {
		const { status, output } = run(["b.test.ts"]);
		expect(status, output).toBe(125);
		expect(output).toContain("which cannot start here: a group > starts one; a group > within > starts two\n");
		expect(output).toMatch(/Tests {2}2 skipped \(2\)/);
	});

	it("exits 1 when another test fails", () => {
		const { status, output } = run(["a.test.ts"], { BREAK: "1" });
		expect(status, output).toBe(1);
		expect(output).toContain(`${skipped}The run failed for another reason, above, and exits with that.`);
		expect(output).not.toContain("125");
	});

	it("never happens in CI, where the test runs and fails", () => {
		const { status, output } = run(["a.test.ts"], { CI: "true" });
		expect(status, output).toBe(1);
		expect(output).toContain("1 failed | 1 passed (2)");
	});
});

describe("needTags", () => {
	const unmet = async (at, env, needs) =>
		(await needTags(at, env, needs)).flatMap(({ meta }) => (meta.unmetNeed === undefined ? [] : [meta.unmetNeed]));

	it("marks what the place lacks, and nothing in CI", async () => {
		expect(await unmet(root, {})).toEqual(expect.arrayContaining(["needs-git-checkout", "needs-own-packages"]));
		expect(await unmet(root, { CI: "" })).toContain("needs-git-checkout");
		expect(await unmet(root, { CI: "true" })).toEqual([]);
	});

	it("defines every need with what it is, and marks none that only a test's own file can check", async () => {
		const tags = await needTags(join(root, "absent"), {});
		expect(tags.map(({ name, description }) => [name, description])).toEqual(
			testNeeds.map(({ name, what }) => [name, what]),
		);
		expect(tags.find(({ name }) => name === "needs-sandbox").meta).toEqual({});
	});

	it("marks a need whose check answers false or fails, and no other", async () => {
		const need = (name, present) => ({ name, what: name, present });
		const failing = () => {
			throw new Error("refused");
		};
		const needs = [
			need("yes", () => true),
			need("nothing said", () => undefined),
			need("no", () => false),
			need("throws", failing),
			need("rejects", async () => failing()),
		];
		expect(await unmet(root, {}, needs)).toEqual(["no", "throws", "rejects"]);
	});
});

describe("each need's own check", () => {
	const present = async (name, at) => {
		const need = testNeeds.filter((each) => each.name === name);
		const [{ meta }] = await needTags(at, {}, need);
		return meta.unmetNeed === undefined;
	};
	let place;
	beforeEach(() => {
		place = realpathSync(mkdtempSync(join(tmpdir(), "melian-need-")));
	});
	afterEach(() => {
		vi.unstubAllEnvs();
		rmSync(place, { recursive: true, force: true });
	});

	it("finds a repository at its own root alone", async () => {
		vi.stubEnv("GIT_CEILING_DIRECTORIES", tmpdir());
		expect(await present("needs-git-checkout", place)).toBe(false);
		mkdirSync(join(place, "within"));
		spawnSync("git", ["init", "--quiet", place]);
		expect(await present("needs-git-checkout", place)).toBe(true);
		expect(await present("needs-git-checkout", join(place, "within"))).toBe(false);
	});

	it("finds packages installed here, not linked from elsewhere", async () => {
		expect(await present("needs-own-packages", place)).toBe(false);
		expect(await present("needs-own-packages", root)).toBe(false);
		mkdirSync(join(place, "node_modules/vitest"), { recursive: true });
		expect(await present("needs-own-packages", place)).toBe(true);
	});

	// Root may write anywhere, so only a folder that is not there is refused to every user.
	it("finds a node_modules it may write in", async () => {
		expect(await present("needs-writable-checkout", place)).toBe(false);
		mkdirSync(join(place, "node_modules"));
		expect(await present("needs-writable-checkout", place)).toBe(true);
	});

	it("finds socket files where one can be listened on, and leaves nothing behind", {
		tags: ["needs-local-sockets"],
	}, async () => {
		vi.stubEnv("TMPDIR", place);
		expect(await present("needs-local-sockets", place)).toBe(true);
		expect(readdirSync(place)).toEqual([]);
		// Longer than any socket's path may be, so listening fails.
		const deep = join(place, "d".repeat(120));
		mkdirSync(deep);
		vi.stubEnv("TMPDIR", deep);
		expect(await present("needs-local-sockets", place)).toBe(false);
		expect(readdirSync(deep)).toEqual([]);
	});

	it("finds npm on the PATH", { tags: ["needs-host-programs"] }, async () => {
		vi.stubEnv("PATH", `${place}:/usr/bin:/bin`);
		writeFileSync(join(place, "npm"), "#!/bin/sh\n", { mode: 0o755 });
		expect(await present("needs-host-programs", place)).toBe(true);
		vi.stubEnv("PATH", place);
		expect(await present("needs-host-programs", place)).toBe(false);
	});
});

it("names three tests of a need, as plain text, and counts the rest", () => {
	const render = (...names) =>
		renderUnable(
			names.map((name) => ({ name, need: "needs-sandbox" })),
			true,
		).split("\n")[1];
	expect(render("a", "b", "c")).toBe("- needs-sandbox, a sandbox of its own, which cannot start here: a; b; c");
	expect(render("a", "b", "c", "d")).toBe(
		"- needs-sandbox, a sandbox of its own, which cannot start here: a; b; c; and 1 more",
	);
	expect(render("a\n\u001b[2Jb\u202e é")).toContain(": a\\u{a}\\u{1b}[2Jb\\u{202e} é");
});
