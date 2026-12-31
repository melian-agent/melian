import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { Changeset, defaultConfig, staticFindings } from "@melian-agent/core";
import {
	backgroundContext as context,
	createNodeExecutionEnv,
	runStaticTool,
	ToolProvisioning,
} from "@melian-agent/pipeline";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { commit, createRepository, removeRepository } from "./fixtures/repo.ts";

// Actions downloads the pinned tool. A local archive keeps offline test runs independent of GitHub.
const archive = process.env.MELIAN_ENOLA_ARCHIVE;
const offline = !archive && process.env.GITHUB_ACTIONS !== "true";
const policy = "enola/constraints/readers.yaml";
const rules = readFileSync(new URL(`../../../${policy}`, import.meta.url), "utf8");
const source = "packages/pipeline/src/";
const execution = "enola/readers-no-execution";
const entrypoint = "enola/readers-no-entrypoint";
const stub = "export const value = 1;\n";

const readers = ["recorded-round", "settled-round", "coverage-reader"];
it("protects the existing reader files when offline too", () => {
	for (const reader of readers) {
		const path = `${source}${reader}.ts`;
		expect(rules).toContain(path);
		expect(statSync(new URL(`../../../${path}`, import.meta.url)).isFile()).toBe(true);
	}
});

const sources = Object.fromEntries(
	[...readers, "review", "publish", "task-timing"].map((name) => [`${source}${name}.ts`, stub]),
);
describe("direct imports from stored evidence readers", { timeout: 60_000 }, () => {
	let repo: string;
	let base: string;
	let tools: ToolProvisioning;
	beforeAll(async () => {
		repo = createRepository();
		if (offline) return;
		tools = await ToolProvisioning.open(repo, {
			root: join(repo, ".git", "tools"),
			...(archive
				? {
						async fetch(url: string) {
							expect(url).toBe(tools.manifest.artifact("enola", tools.platform).url);
							return new Response(readFileSync(archive));
						},
					}
				: { env: process.env }),
		});
		base = commit(repo, {
			[policy]: rules,
			...sources,
			[`${source}index.ts`]: 'export * from "./publish.ts";\nexport * from "./review.ts";\n',
			"packages/cli/src/main.ts": stub,
			"packages/github/src/provider.ts": stub,
		});
	});
	afterAll(() => removeRepository(repo));

	it.for([
		["recorded-round", "./publish.ts", execution],
		["settled-round", "./review.ts", execution],
		["settled-round", "../../github/src/provider.ts", entrypoint],
		["coverage-reader", "../../cli/src/main.ts", entrypoint],
		["coverage-reader", "@melian-agent/github", entrypoint],
		["recorded-round", "@melian-agent/cli", entrypoint],
		["settled-round", "@melian-agent/github/testing", entrypoint],
		["coverage-reader", "@melian-agent/cli/main", entrypoint],
		["recorded-round", "./index.ts", execution],
		["recorded-round", "./publish.js", entrypoint],
		["settled-round", "./review.js", entrypoint],
		["coverage-reader", "./index.js", entrypoint],
		["coverage-reader", "../../cli/src/main.js", entrypoint],
		["settled-round", "../../github/src/provider.js", entrypoint],
		["settled-round", "@melian-agent/pipeline", entrypoint],
		["recorded-round", "@melian-agent/pipeline/coverage", null],
		["recorded-round", "@melian-agent/core", null],
		["recorded-round", "./task-timing.ts", null],
		["review", "./publish.ts", null],
		["recorded-round", null, null],
	] as const)("%s importing %s", async ([reader, target, rule], test) => {
		if (offline) {
			const reason = "set MELIAN_ENOLA_ARCHIVE to the pinned Enola archive outside GitHub Actions";
			process.stderr.write(`skipped: ${reason}\n`);
			test.skip(reason);
		}
		const file = `${source}${reader}.ts`;
		// Restore all readers between cases. The head cannot waive the base policy.
		const head = commit(repo, {
			...sources,
			[file]: target ? `import "${target}";\n${stub}` : stub,
			[policy]: target === "./publish.ts" ? "rules: []\n" : rules,
		});
		const settings = defaultConfig.static.enola;
		const result = await runStaticTool(
			{ env: createNodeExecutionEnv(repo), repoRoot: repo, base, commit: head, tool: "enola", settings, tools },
			context,
		);
		if (result.status !== "ran" || !result.baseLog) throw new Error("Enola did not run");
		const { revision } = await Changeset.resolve(repo, `${base}..${head}`);
		const { findings } = await staticFindings({
			repoRoot: repo,
			revision,
			tool: "enola",
			settings,
			base: result.baseLog,
			head: result.log,
		});

		// The path rule sometimes cannot resolve a name, even for an allowed package.
		for (const note of findings.filter((f) => f.properties.path === "enola-intent.yaml")) {
			expect(note).toMatchObject({ ruleId: execution, properties: { cause: "introduced", severity: "P3" } });
			expect(note.message.text).toContain("reached no verdict");
		}
		// Only a finding on the changed source line proves the import was caught.
		expect(findings.filter((f) => f.properties.path !== "enola-intent.yaml")).toMatchObject(
			rule
				? [
						{
							ruleId: rule,
							properties: { cause: "introduced", severity: "P2" },
							locations: [{ physicalLocation: { artifactLocation: { uri: file }, region: { startLine: 1 } } }],
						},
					]
				: [],
		);
	});
});
