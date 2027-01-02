import { mkdirSync, mkdtempSync, rmdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	Changeset,
	defaultConfig,
	type Finding,
	guardrailLimits,
	openSource,
	type Revision,
	staticFindings,
	type ToolLog,
} from "@melian-agent/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { backgroundContext as context, createNodeExecutionEnv } from "../src/harness.ts";
import { installDigests } from "../src/mutation-static.ts";
import { runStaticTool } from "../src/static.ts";
import { commit, createRepository, lines, removeRepository, writeFiles } from "./fixtures/repo.ts";

let repo: string;
beforeEach(() => {
	repo = createRepository();
});
afterEach(() => {
	vi.restoreAllMocks();
	removeRepository(repo);
});

const tsconfig = JSON.stringify({
	compilerOptions: { strict: true, noEmit: true, module: "ESNext", moduleResolution: "Bundler", types: [] },
	include: ["**/*.ts"],
});
const lockfile = (...places: string[]) =>
	JSON.stringify({
		lockfileVersion: 3,
		packages: Object.fromEntries(["", ...places].map((place) => [place, { version: "1.0.0" }])),
	});
const start = { ".gitignore": "node_modules\n", "tsconfig.json": tsconfig, "a.ts": "export {};\n" };

// The checkout's install, which is never the head's here.
function install(...names: string[]): void {
	mkdirSync(join(repo, "node_modules"), { recursive: true });
	for (const name of names)
		writeFiles(repo, {
			[`node_modules/${name}/package.json`]: JSON.stringify({ name, version: "1.0.0", types: "./index.d.ts" }),
			[`node_modules/${name}/index.d.ts`]: "export const old: number;\n",
		});
}

async function logs(base: string, head: string): Promise<{ base: ToolLog; head: ToolLog; revision: Revision }> {
	const { revision } = await Changeset.resolve(repo, `${base}..${head}`);
	const run = async (at: string) => {
		const ran = await runStaticTool(
			{
				env: createNodeExecutionEnv(repo),
				repoRoot: repo,
				commit: at,
				tool: "tsc",
				settings: defaultConfig.static.tsc,
				revision,
			},
			context,
		);
		if (ran.status !== "ran") throw new Error(ran.reason);
		return ran.log;
	};
	return { base: await run(base), head: await run(head), revision };
}

async function rules(before: Record<string, string>, after: Record<string, string>): Promise<string[]> {
	const base = commit(repo, { ...start, ...before });
	const { head } = await logs(base, commit(repo, after));
	return head.runs[0].results.map((result) => {
		const { artifactLocation, region } = result.locations[0]!.physicalLocation;
		return `${artifactLocation.uri}:${region.startLine} ${result.ruleId}`;
	});
}

const uninstalled = "package-not-installed";

it("leaves an install unidentified while a folder above the temporary one has a node_modules", () => {
	const above = mkdtempSync(join(tmpdir(), "melian-above-"));
	try {
		mkdirSync(join(above, "b/c"), { recursive: true });
		symlinkSync("b/c", join(above, "link"));
		for (const folder of ["b/c", "link"]) {
			vi.stubEnv("TMPDIR", join(above, folder));
			expect(installDigests(repo).identified).toBe(true);
			for (const place of ["node_modules", "b/node_modules", "b/c/node_modules"]) {
				mkdirSync(join(above, place));
				expect(installDigests(repo).identified, `${folder} ${place}`).toBe(false);
				rmdirSync(join(above, place));
			}
		}
		vi.stubEnv("TMPDIR", join(above, "absent"));
		expect(installDigests(repo).identified).toBe(false);
	} finally {
		vi.unstubAllEnvs();
		rmSync(above, { recursive: true, force: true });
	}
});

describe("a module tsc cannot find", { timeout: 60_000 }, () => {
	it("is named for the package, and does not block, when the change adds it and the install lacks it", async () => {
		install("old");
		const base = commit(repo, { ...start, "package-lock.json": lockfile("node_modules/old") });
		const head = commit(repo, {
			"package-lock.json": lockfile("node_modules/old", "node_modules/tar"),
			"a.ts": lines('import { list } from "tar";', "export const a = list;"),
		});
		const { revision, ...both } = await logs(base, head);
		const report = await staticFindings({
			repoRoot: repo,
			revision,
			tool: "tsc",
			settings: defaultConfig.static.tsc,
			...both,
		});
		const told = (finding: Finding) => [finding.ruleId, finding.properties.severity, finding.lines()[0]];
		expect(report.findings.map(told)).toEqual([["tsc/package-not-installed", "P3", 1]]);
		const [finding] = report.findings;
		expect(finding!.properties.explanation).toEqual(finding!.publishable().properties.explanation);
	});

	it("blocks still when the change adds no such package", async () => {
		const places = { "package-lock.json": lockfile("node_modules/old") };
		expect(await rules(places, { "a.ts": 'export * from "tra";\n' })).toEqual(["a.ts:1 TS2307"]);
	});

	it("blocks still when the base's lockfile holds the package and the install lacks it", async () => {
		const places = { "package-lock.json": lockfile("node_modules/tar") };
		expect(await rules(places, { "a.ts": 'export * from "tar";\n' })).toEqual(["a.ts:1 TS2307"]);
	});

	it("blocks still when the install has the package, so what is missing is a path inside it", async () => {
		install("tar");
		expect(
			await rules(
				{ "package-lock.json": lockfile() },
				{ "package-lock.json": lockfile("node_modules/tar"), "a.ts": 'export * from "tar/absent";\n' },
			),
		).toEqual(["a.ts:1 TS2307"]);
	});

	const absentPath = {
		"package-lock.json": lockfile("node_modules/tar"),
		"packages/a/a.ts": 'export * from "tar/absent";\n',
	};

	it("blocks still when the install has the package in a folder further up", async () => {
		install("tar");
		expect(await rules({ "package-lock.json": lockfile() }, absentPath)).toEqual(["packages/a/a.ts:1 TS2307"]);
	});

	it("blocks still when a folder above the one tsc runs in has the package", async () => {
		const above = mkdtempSync(join(tmpdir(), "melian-above-"));
		try {
			writeFiles(above, { "node_modules/tar/index.d.ts": "export const old: number;\n" });
			vi.stubEnv("TMPDIR", above);
			expect(await rules({ "package-lock.json": lockfile() }, absentPath)).toEqual(["packages/a/a.ts:1 TS2307"]);
		} finally {
			vi.unstubAllEnvs();
			rmSync(above, { recursive: true, force: true });
		}
	});

	it("blocks still when it cannot look for the package in the install", async () => {
		const env = createNodeExecutionEnv(repo);
		vi.spyOn(env, "exists").mockImplementation(async (path, context) =>
			path.endsWith("/node_modules/tar")
				? { ok: false, error: Object.assign(new Error("refused"), { code: "permission_denied" as const }) }
				: createNodeExecutionEnv(repo).exists(path, context),
		);
		const base = commit(repo, { ...start, "package-lock.json": lockfile() });
		const head = commit(repo, {
			"package-lock.json": lockfile("node_modules/tar"),
			"a.ts": 'export * from "tar";\n',
		});
		const { revision } = await Changeset.resolve(repo, `${base}..${head}`);
		const input = {
			env,
			repoRoot: repo,
			commit: head,
			tool: "tsc" as const,
			settings: defaultConfig.static.tsc,
			revision,
		};
		const ran = await runStaticTool(input, context);
		expect(ran.status === "ran" && ran.log.runs[0].results.map(({ ruleId }) => ruleId)).toEqual(["TS2307"]);
	});

	// tsc prints the second file's own error after that file's name, which reads as an error in the first.
	it("blocks still when a file's name can pass its error off as a missing package", async () => {
		const found = await rules(
			{ "package-lock.json": lockfile() },
			{
				"package-lock.json": lockfile("node_modules/tar"),
				"decoy.ts": `${"\n".repeat(9)}const marker = "tar";\nexport { marker };\n`,
				"decoy.ts(10,16): error TS2307: x.ts": "export const n: number = 'x';\n",
			},
		);
		expect(found).toHaveLength(1);
		expect(found[0]).toMatch(/ TS\d+$/);
	});

	it.each(["npm-shrinkwrap.json", "NPM-Shrinkwrap.JSON", "yarn.lock", "pnpm-lock.yaml", "bun.lock", "bun.lockb"])(
		"blocks still when the install may come from %s",
		async (name) => {
			const added = { "package-lock.json": lockfile("node_modules/tar"), "a.ts": 'export * from "tar";\n' };
			expect(await rules({ "package-lock.json": lockfile() }, { ...added, [name]: lockfile() })).toEqual([
				"a.ts:1 TS2307",
			]);
		},
	);

	it("blocks still for a path that climbs, and for a name the project gives its own files", async () => {
		const added = { "package-lock.json": lockfile("node_modules/tar", "node_modules/dot.js") };
		const climbs = ["tar/../other", "tar/./x", "tar//x", "tar/x/..", "tar/.."].map((path) => `import "${path}";`);
		const before = { "package-lock.json": lockfile() };
		expect(await rules(before, { ...added, "a.ts": lines(...climbs, 'import "dot.js/.x/..y";') })).toEqual([
			...[1, 2, 3, 4, 5].map((line) => `a.ts:${line} TS2882`),
			`a.ts:6 ${uninstalled}`,
		]);
		const aliased = (paths: object) => ({
			"base.json": JSON.stringify({ compilerOptions: { paths } }),
			"tsconfig.json": JSON.stringify({ ...JSON.parse(tsconfig), extends: "./base.json" }),
			"a.ts": 'import "tar/x";\n',
		});
		const found = async (paths: object) => rules(before, { ...added, ...aliased(paths) });
		expect(await found({ "tar/*": ["./src/*"] })).toEqual(["a.ts:1 TS2882"]);
		expect(await found({ "tar/x": ["./src/x"] })).toEqual(["a.ts:1 TS2882"]);
		expect(await found({ "*": ["./src/*"] })).toEqual(["a.ts:1 TS2882"]);
		expect(await found({ "@/*": ["./src/*"], "tart/*": ["./src/*"] })).toEqual([`a.ts:1 ${uninstalled}`]);
	});

	it("finds a package that only brings types under the name its types are for", async () => {
		const types = lockfile("node_modules/@types/aws-lambda", "node_modules/@types/scope__p");
		const a = ['import type { A } from "aws-lambda";', 'export type * from "@scope/p";', "export type B = A;"];
		const both = { "package-lock.json": types, "a.ts": lines(...a) };
		expect(await rules({ "package-lock.json": lockfile() }, both)).toEqual([
			`a.ts:1 ${uninstalled}`,
			`a.ts:2 ${uninstalled}`,
		]);
		const before = {
			"package-lock.json": lockfile("node_modules/@types/aws-lambda", "node_modules/@types/scope__p"),
		};
		expect(await rules(before, { ...both, "package-lock.json": `${types}\n` })).toEqual([
			"a.ts:1 TS2307",
			"a.ts:2 TS2307",
		]);
		install("@types/aws-lambda");
		const path = { ...both, "a.ts": 'export type * from "aws-lambda/absent";\n' };
		expect(await rules({ "package-lock.json": lockfile() }, path)).toEqual(["a.ts:1 TS2307"]);
	});

	// tsc decodes UTF-16 by its byte order mark, so its lines are not those of the same bytes read as UTF-8.
	it("blocks still in a file whose bytes are not all UTF-8", async () => {
		const planted = Buffer.from('\nimport "tar";');
		const utf16 = Buffer.concat([
			Buffer.from([0xff, 0xfe]),
			Buffer.from("//", "utf16le"),
			planted,
			Buffer.from('\nimport "typo";\n', "utf16le"),
		]);
		const base = commit(repo, { ...start, "package-lock.json": lockfile() });
		writeFiles(repo, { "package-lock.json": lockfile("node_modules/tar") });
		writeFileSync(join(repo, "a.ts"), utf16);
		const latin = Buffer.concat([Buffer.from("/* "), Buffer.from([0xe9]), Buffer.from(' */ import "tar";\n')]);
		writeFileSync(join(repo, "b.ts"), latin);
		const { head } = await logs(base, commit(repo, {}));
		expect(head.runs[0].results.map(({ ruleId }) => ruleId)).toEqual(["TS2882", "TS2882"]);
	});

	it("reads a name in `paths` as tsc does, whole or around one star", async () => {
		const added = { "package-lock.json": lockfile("node_modules/tar-stream"), "a.ts": 'import "tar-stream/x";\n' };
		const found = async (...names: string[]) => {
			const paths = Object.fromEntries(
				names.map((name) => [name, [name.includes("*") ? "./absent/*" : "./absent"]]),
			);
			const config = {
				...JSON.parse(tsconfig),
				compilerOptions: { ...JSON.parse(tsconfig).compilerOptions, paths },
			};
			return rules({ "package-lock.json": lockfile() }, { ...added, "tsconfig.json": JSON.stringify(config) });
		};
		expect(await found("tar", "tar-stream", "tar-*/y", "x/*", "*/stream/x")).toEqual([`a.ts:1 ${uninstalled}`]);
		for (const name of ["tar-stream/x", "tar-*", "*/x", "tar-*/x"])
			expect(await found(name), name).toEqual(["a.ts:1 TS2882"]);
	});

	it("holds a name in `paths` against the project that gives it alone", async () => {
		const project = (paths?: object) =>
			JSON.stringify({ compilerOptions: { ...JSON.parse(tsconfig).compilerOptions, paths } });
		const found = await rules(
			{ "package-lock.json": lockfile() },
			{
				"package-lock.json": lockfile("node_modules/tar"),
				"tsconfig.json": JSON.stringify({ files: [], references: [{ path: "a" }, { path: "b" }] }),
				"a/tsconfig.json": project({ "*": ["./absent/*"] }),
				"a/a.ts": 'import "tar";\n',
				"b/tsconfig.json": project(),
				"b/b.ts": 'import "tar";\n',
			},
		);
		expect(found).toEqual(["a/a.ts:1 TS2882", `b/b.ts:1 ${uninstalled}`]);
	});

	it.each(["\n", "\r"])(
		"blocks still when a file the change leaves alone has the line break %j in its name",
		async (end) => {
			const before = { "package-lock.json": lockfile(), [`notes${end}old.txt`]: "" };
			const after = { "package-lock.json": lockfile("node_modules/tar"), "a.ts": 'import "tar";\n' };
			expect(await rules(before, after)).toEqual(["a.ts:1 TS2882"]);
		},
	);

	it("blocks still when the base's install may come from another lockfile, which the change removes", async () => {
		const base = commit(repo, { ...start, "package-lock.json": lockfile(), "yarn.lock": "" });
		rmSync(join(repo, "yarn.lock"));
		const head = commit(repo, { "package-lock.json": lockfile("node_modules/tar"), "a.ts": 'import "tar";\n' });
		expect((await logs(base, head)).head.runs[0].results.map(({ ruleId }) => ruleId)).toEqual(["TS2882"]);
	});

	it("counts a lockfile's name in a folder below, or in a longer name, as no lockfile", async () => {
		const added = { "package-lock.json": lockfile("node_modules/tar"), "a.ts": 'export * from "tar";\n' };
		expect(
			await rules(
				{ "package-lock.json": lockfile() },
				{ ...added, "x/npm-shrinkwrap.json": lockfile(), "yarn.lock.md": "" },
			),
		).toEqual([`a.ts:1 ${uninstalled}`]);
	});

	it("blocks still when the head's entry describes no package, or the base's has any entry", async () => {
		const entry = JSON.stringify({ lockfileVersion: 3, packages: { "node_modules/tar": null } });
		const a = { "a.ts": 'export * from "tar";\n' };
		expect(await rules({ "package-lock.json": lockfile() }, { "package-lock.json": entry, ...a })).toEqual([
			"a.ts:1 TS2307",
		]);
		const both = { "package-lock.json": lockfile("node_modules/tar") };
		expect(await rules({ "package-lock.json": entry, "a.ts": "export {};\n" }, { ...both, ...a })).toEqual([
			"a.ts:1 TS2307",
		]);
	});

	it("reads the head's own source, once for each file, and none past its size bound", async () => {
		const at = `import "tar";\nimport "tar";\n//${"x".repeat(guardrailLimits.fileBytes - 30)}`;
		expect(at).toHaveLength(guardrailLimits.fileBytes);
		const base = commit(repo, { ...start, "package-lock.json": lockfile() });
		const head = commit(repo, {
			"package-lock.json": lockfile("node_modules/tar"),
			"a b.ts": at,
			"c.ts": `${at}x`,
		});
		writeFiles(repo, { "a b.ts": "", "c.ts": "" });
		const reads = vi.spyOn(
			Object.getPrototypeOf(await openSource(repo, { kind: "revision", commit: head })),
			"readText",
		);
		const { head: log } = await logs(base, head);
		expect(log.runs[0].results.map(({ ruleId }) => ruleId)).toEqual([uninstalled, uninstalled, "TS2882", "TS2882"]);
		expect(reads).toHaveBeenCalledTimes(2);
	});

	it("blocks still when the package is added where the importing file cannot reach it", async () => {
		const added = lockfile("node_modules/old/node_modules/tar", "packages/b/node_modules/tar", "node_modules/b/tar");
		expect(
			await rules(
				{ "package-lock.json": lockfile("node_modules/old") },
				{
					"package-lock.json": added,
					"packages/a/a.ts": 'export * from "tar";\n',
					"packages/b/src/b.ts": 'export * from "tar";\n',
				},
			),
		).toEqual(["packages/a/a.ts:1 TS2307", `packages/b/src/b.ts:1 ${uninstalled}`]);
	});

	it("blocks still when the base had the package in another folder the file can reach", async () => {
		expect(
			await rules(
				{ "package-lock.json": lockfile("node_modules/tar") },
				{
					"package-lock.json": lockfile("node_modules/tar", "packages/b/node_modules/tar"),
					"packages/b/b.ts": 'export * from "tar";\n',
				},
			),
		).toEqual(["packages/b/b.ts:1 TS2307"]);
	});

	it("blocks still in a file Melian does not read, such as a link", async () => {
		const base = commit(repo, { ...start, "package-lock.json": lockfile() });
		writeFiles(repo, { "package-lock.json": lockfile("node_modules/tar"), "real.txt": 'export * from "tar";\n' });
		symlinkSync("real.txt", join(repo, "b.ts"));
		const { head } = await logs(base, commit(repo, {}));
		expect(head.runs[0].results.map(({ ruleId }) => ruleId)).toEqual(["TS2307"]);
	});

	it("blocks still for a file of the repository, and for a name the lockfile only starts or ends with", async () => {
		const added = lockfile("node_modules/tar", "node_modules/@s/tar", "node_modules/./tar");
		expect(
			await rules(
				{ "package-lock.json": lockfile() },
				{
					"package-lock.json": added,
					"a.ts": lines(
						'import "./tar";',
						'import "@s";',
						'import "@t/tar";',
						'import "tar-x";',
						'import "#tar";',
					),
				},
			),
		).toEqual(["a.ts:1 TS2882", "a.ts:2 TS2882", "a.ts:3 TS2882", "a.ts:4 TS2882", "a.ts:5 TS2882"]);
	});

	it("reads each way to name a module, a scoped name and a path inside the package", async () => {
		const a = [
			"import 'tar';",
			'export * from "@scope/p/sub/x";',
			"export const c = import(`tar`);",
			'declare module "tar" {}',
			'/* \u{1F600} */ export type T = import("tar/sub").T;',
			"export const d = [import(\"t\\x61r\"), 'tar'];",
		];
		expect(
			await rules(
				{ "package-lock.json": lockfile() },
				{
					"package-lock.json": lockfile("node_modules/tar", "node_modules/@scope/p", "node_modules/undefined"),
					"a.ts": lines(...a),
				},
			),
		).toEqual([...[1, 2, 3, 4, 5].map((line) => `a.ts:${line} ${uninstalled}`), "a.ts:6 TS2307"]);
	});

	// A line counted another way would read a name the head planted in place of the one tsc could not find.
	it("counts lines and columns as tsc does", async () => {
		const after = (end: string) => `const a = 1;${end}import "typo";\nimport "tar";\nexport { a };\n`;
		const files = Object.fromEntries(
			["\n", "\r\n", "\r", String.fromCharCode(0x2028), String.fromCharCode(0x2029)].map((end, at) => [
				`f${at}.ts`,
				after(end),
			]),
		);
		const found = await rules(
			{ "package-lock.json": lockfile() },
			{
				"package-lock.json": lockfile("node_modules/tar"),
				...files,
				"g.ts": `${String.fromCharCode(0xfeff)}import "tar";\n`,
				"h.ts": `/* ${String.fromCharCode(0xfeff)} */ import "tar";\n`,
			},
		);
		expect(found).toEqual([
			...[0, 1, 2, 3, 4].flatMap((at) => [`f${at}.ts:2 TS2882`, `f${at}.ts:3 ${uninstalled}`]),
			`g.ts:1 ${uninstalled}`,
			`h.ts:1 ${uninstalled}`,
		]);
	});

	it("leaves every other error as it is, one the missing package causes included", async () => {
		const a = ['import { list } from "tar";', "list((entry) => entry);", 'Math.abs("tar");'];
		expect(
			await rules(
				{ "package-lock.json": lockfile() },
				{ "package-lock.json": lockfile("node_modules/tar"), "a.ts": lines(...a) },
			),
		).toEqual([`a.ts:1 ${uninstalled}`, "a.ts:2 TS7006", "a.ts:3 TS2345"]);
	});

	// Melian reads no node_modules git tracks, so the package is in the checkout's folder and in no install.
	it("counts a package the head commits in node_modules as not installed", async () => {
		expect(
			await rules(
				{ "package-lock.json": lockfile(), ".gitignore": "" },
				{
					"package-lock.json": lockfile("node_modules/tar"),
					"node_modules/tar/index.d.ts": "export const a: number;\n",
					"a.ts": 'export * from "tar";\n',
				},
			),
		).toEqual([`a.ts:1 ${uninstalled}`]);
	});

	it("names a workspace package the change adds", async () => {
		expect(
			await rules(
				{ "package-lock.json": lockfile() },
				{
					"package-lock.json": JSON.stringify({
						lockfileVersion: 3,
						packages: { "node_modules/@s/new": { resolved: "packages/new", link: true }, "packages/new": {} },
					}),
					"packages/new/index.ts": "export const n = 1;\n",
					"a.ts": 'export * from "@s/new";\n',
				},
			),
		).toEqual([`a.ts:1 ${uninstalled}`]);
	});

	it.each([
		["the base has no lockfile", undefined, lockfile("node_modules/tar")],
		["the base's lockfile cannot be read", "{", lockfile("node_modules/tar")],
		["the head's lockfile cannot be read", lockfile(), "{"],
		["the head's lockfile lists no packages", lockfile(), JSON.stringify({ lockfileVersion: 3 })],
	])("blocks still when %s", async (_, before, after) => {
		expect(
			await rules(before === undefined ? {} : { "package-lock.json": before }, {
				"package-lock.json": after,
				"a.ts": 'export * from "tar";\n',
			}),
		).toEqual(["a.ts:1 TS2307"]);
	});

	it("blocks still when the head's lockfile is a link", async () => {
		const base = commit(repo, { ...start, "package-lock.json": lockfile() });
		commit(repo, { "other.json": lockfile("node_modules/tar"), "a.ts": 'export * from "tar";\n' });
		rmSync(join(repo, "package-lock.json"));
		symlinkSync("other.json", join(repo, "package-lock.json"));
		const { head } = await logs(base, commit(repo, {}));
		expect(head.runs[0].results.map(({ ruleId }) => ruleId)).toEqual(["TS2307"]);
	});

	it("is left as tsc wrote it at the base", async () => {
		const base = commit(repo, { ...start, "package-lock.json": lockfile(), "a.ts": 'export * from "tar";\n' });
		const both = await logs(base, commit(repo, { "package-lock.json": lockfile("node_modules/tar") }));
		expect(both.base.runs[0].results.map(({ ruleId }) => ruleId)).toEqual(["TS2307"]);
		expect(both.head.runs[0].results.map(({ ruleId }) => ruleId)).toEqual([uninstalled]);
	});
});
