import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { needTags, renderUnable, testNeeds, unable } from "../test-needs.ts";

const checkout = fileURLToPath(new URL("../", import.meta.url));
let root;

// A project with none of this checkout's .git, whose node_modules is a link, as a probe's is.
beforeAll(() => {
	root = realpathSync(mkdtempSync(join(tmpdir(), "melian-test-needs-")));
	mkdirSync(join(root, "test"));
	symlinkSync(join(checkout, "node_modules"), join(root, "node_modules"), "dir");
	const module = JSON.stringify(join(checkout, "test-needs.ts"));
	writeFileSync(
		join(root, "vitest.config.ts"),
		`import { needTags } from ${module};
export default { test: { include: ["test/*.test.ts"], globalSetup: [${module}], tags: await needTags(import.meta.dirname, process.env) } };`,
	);
	writeFileSync(
		join(root, "test/a.test.ts"),
		`import { existsSync } from "node:fs";
import { expect, it } from "vitest";
it("plain", () => expect(1).toBe(process.env.BREAK ? 2 : 1));
it("reads git", { tags: ["needs-git-checkout"] }, () => expect(existsSync(".git")).toBe(true));`,
	);
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

function run(args, more = {}) {
	const { CI: _, FORCE_COLOR: _force, ...env } = process.env;
	const vitest = join(checkout, "node_modules/vitest/vitest.mjs");
	const { status, stdout, stderr } = spawnSync(
		process.execPath,
		[vitest, "run", "--configLoader=runner", "--root", root, ...args],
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
	])("exits 125 and says why when %s", (_, args) => {
		const { status, output } = run(args);
		expect(status, output).toBe(125);
		expect(output).toContain(skipped);
		expect(output).toContain("This run exits 125");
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
	])("says nothing and exits 0 when the run %s", (_, args) => {
		const { status, output } = run(args);
		expect(status, output).toBe(0);
		expect(output).not.toContain("needs-git-checkout,");
	});

	it("exits 1 when another test fails", () => {
		const { status, output } = run(["a.test.ts"], { BREAK: "1" });
		expect(status, output).toBe(1);
		expect(output).toContain(skipped);
	});

	it("never happens in CI, where the test runs and fails", () => {
		const { status, output } = run(["a.test.ts"], { CI: "true" });
		expect(status, output).toBe(1);
		expect(output).toContain("1 failed | 1 passed (2)");
	});
});

describe("needTags", () => {
	const skips = async (env) => (await needTags(root, env)).filter(({ skip }) => skip).map(({ name }) => name);

	it("skips for what the place lacks, and for nothing in CI", async () => {
		expect(await skips({})).toEqual(expect.arrayContaining(["needs-git-checkout", "needs-own-packages"]));
		expect(await skips({ CI: "" })).toContain("needs-git-checkout");
		expect(await skips({ CI: "true" })).toEqual([]);
	});

	it("defines every need with what it is, and skips by none that only a test's own file can check", async () => {
		const tags = await needTags(join(root, "absent"), {});
		expect(tags.map(({ name, description }) => [name, description])).toEqual(
			testNeeds.map(({ name, what }) => [name, what]),
		);
		expect(tags.find(({ name }) => name === "needs-sandbox")).not.toHaveProperty("skip");
	});
});

describe("unable", () => {
	const test = (fullName, tags, state = "skipped") => ({ fullName, tags, state });

	it("lists a test under the need the place lacks, and only one that was skipped and names a need", () => {
		const both = ["needs-sandbox", "needs-local-sockets"];
		const tests = [
			test("a", both),
			test("b", ["macos"]),
			test("c", both, "passed"),
			test("d", ["macos", "needs-sandbox"]),
		];
		expect([...unable(tests, { missing: new Set(["needs-local-sockets"]) })]).toEqual([
			["needs-local-sockets", ["a"]],
			["needs-sandbox", ["d"]],
		]);
		expect([...unable(tests, {})]).toEqual([["needs-sandbox", ["a", "d"]]]);
	});
});

it("names three tests of a need and counts the rest", () => {
	const render = (...names) => renderUnable(new Map([["needs-sandbox", names]]), true).split("\n")[1];
	expect(render("a", "b", "c")).toBe("- needs-sandbox, a sandbox of its own, which cannot start here: a; b; c");
	expect(render("a", "b", "c", "d")).toBe(
		"- needs-sandbox, a sandbox of its own, which cannot start here: a; b; c; and 1 more",
	);
});
