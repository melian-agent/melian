import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const root = dirname(import.meta.dirname);
const biome = join(root, "node_modules/@biomejs/biome/bin/biome");
const { plugins } = JSON.parse(readFileSync(join(root, "biome.json"), "utf8"));
const pluginNamed = (name) => plugins.find((each) => each.path.endsWith(`${name}.grit`));

let dir;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "melian-grit-"));
});

afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

// The lines `plugin` reports in `source`, written at `path` under the globs biome.json gives it, or under `includes`.
function lint(plugin, path, source, includes = plugin.includes) {
	mkdirSync(dirname(join(dir, path)), { recursive: true });
	// A case writes a template placeholder as `#{`, so its source is no template inside a string.
	writeFileSync(join(dir, path), source.replaceAll("#{", "$" + "{"));
	const config = { plugins: [{ path: join(root, plugin.path), includes }], linter: { rules: { preset: "none" } } };
	writeFileSync(join(dir, "biome.json"), JSON.stringify(config));
	const result = spawnSync(process.execPath, [biome, "lint", "--reporter=github", path], {
		cwd: dir,
		encoding: "utf8",
	});
	if (result.error) throw result.error;
	return [...result.stdout.matchAll(/^::error title=plugin,file=[^,]+,line=(\d+)/gm)].map((match) => Number(match[1]));
}

const file = "packages/core/src/scratch.ts";

describe("biome/attributes-read.grit", { timeout: 60_000 }, () => {
	const plugin = pluginNamed("attributes-read");

	it.each([
		["a diff", 'function f(a) {\n\treturn git(".", ["diff", a]);\n}\n'],
		["a blame", 'function f(a) {\n\treturn git(".", ["blame", a]);\n}\n'],
		["an archive", 'function f(a) {\n\treturn git(".", ["archive", a]);\n}\n'],
		["a tree's diff", 'function f(a) {\n\treturn git(".", ["diff-tree", "-p", a]);\n}\n'],
		["a checkout named in an array", 'function f(a) {\n\treturn git(".", ["worktree", "add", a]);\n}\n'],
		["a checkout behind other options", "function f(a) {\n\treturn run(`-c x=y worktree add #{a}`);\n}\n"],
		["a search", 'const f = (a) =>\n\tgit(".", ["-c", "x=y", "grep", a]);\n'],
		["a tool's checkout", "function f(a) {\n\treturn run(`worktree add --detach #{a}`);\n}\n"],
	])("reports %s that reads attributes", (_, source) => {
		expect(lint(plugin, file, source)).toEqual([2]);
	});

	it.each([
		["a diff that reads none", 'function f(a) {\n\treturn git(".", [withoutAttributes(a), "diff", a]);\n}\n'],
		[
			"a checkout that reads none",
			"function f(a) {\n\treturn run(`#{withoutAttributes(a)} worktree add #{a}`);\n}\n",
		],
		["the word in a call or a message", 'function f(a) {\n\treturn quote("diff", `git diff failed: #{a}`);\n}\n'],
		["a worktree listed", 'function f() {\n\treturn git(".", ["worktree", "list"]);\n}\n'],
		["another command", 'function f(a) {\n\treturn git(".", ["cat-file", "blob", a]);\n}\n'],
	])("passes %s", (_, source) => {
		expect(lint(plugin, file, source)).toEqual([]);
	});
});

describe("biome/policy-at-merge-base.grit", { timeout: 60_000 }, () => {
	const plugin = pluginNamed("policy-at-merge-base");
	const read = (commit) => `export const read = (x) =>\n\tload({ kind: "revision", commit: ${commit} });\n`;

	it.each(["x.revision.base", "revision.base", "x.review.base", "this.#revision.base"])(
		"reports a source read at %s",
		(commit) => {
			expect(lint(plugin, file, read(commit))).toEqual([2]);
		},
	);

	it.each(["x.policy.commit", "x.revision.head", "x.pullRequest.base.sha", "x.expect.base"])(
		"passes a source read at %s",
		(commit) => {
			expect(lint(plugin, file, read(commit))).toEqual([]);
		},
	);

	// A file leaves biome.json's list once it no longer reads a source at the merge base.
	it("reports every file biome.json excuses, once its exclusion is lifted", () => {
		const excused = plugin.includes
			.filter((glob) => glob.startsWith("!") && glob.endsWith(".ts"))
			.map((glob) => glob.replace(/^!\*\*\//, ""));
		expect(excused).toHaveLength(4);
		for (const path of excused)
			expect(lint(plugin, path, readFileSync(join(root, path), "utf8"), ["**/packages/*/src/**"]), path).not.toEqual(
				[],
			);
	});
});
