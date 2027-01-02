import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Changeset, type Finding, loadConfig, lockfileNames, type MelianConfig } from "@melian-agent/core";
import {
	checksExtension,
	backgroundContext as context,
	createMemoryStorage,
	createNodeExecutionEnv,
	createReviewRegistry,
	openHarness,
	readFindings,
	runChecks,
} from "@melian-agent/pipeline";
import { createFakeModels } from "@melian-agent/pipeline/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installDigests } from "../src/mutation-static.ts";
import { commit, createRepository, lines, removeRepository, writeFiles } from "./fixtures/repo.ts";

let repo: string;
beforeEach(() => {
	repo = createRepository();
});
afterEach(() => removeRepository(repo));

const start = {
	".gitignore": "node_modules\n",
	"tsconfig.json": JSON.stringify({ compilerOptions: { strict: true, noEmit: true, module: "NodeNext", types: [] } }),
	"melian.yaml": lines("tiers:", "  fast: [static.tsc]"),
	"package-lock.json": "{}\n",
	"a.ts": "export {};\n",
};
const wrong = {
	"a.ts": lines('import { list } from "tar";', "list((entry) => entry);", "export const n: number = 'x';"),
};

// What a review of `base..head` says of the type check, with `installed` at each path of the checkout's own files.
async function found(
	base: string,
	head: string,
	installed: Record<string, string | undefined> = {},
	{ bare = false, check = "static.tsc" } = {},
) {
	if (!bare) writeFiles(repo, { "node_modules/.package-lock.json": "{}" });
	for (const [path, text] of Object.entries(installed))
		if (text === undefined) rmSync(join(repo, path));
		else writeFileSync(join(repo, path), text);
	const fake = createFakeModels();
	const registry = createReviewRegistry();
	registry.install(checksExtension);
	const harness = await openHarness(createMemoryStorage(), {
		models: fake.models,
		registry,
		env: () => createNodeExecutionEnv(repo),
	});
	try {
		const { id } = await harness.root(context, { agent: { model: fake.ref() } });
		const changeset = await Changeset.resolve(repo, `${base}..${head}`);
		const source = { kind: "revision", commit: base } as const;
		const { config }: { config: MelianConfig } = await loadConfig(repo, source, "");
		const { records } = await runChecks(
			harness,
			{ rootConversationId: id, changeset, config, source, tier: "fast" },
			context,
		);
		expect(records).toMatchObject([{ name: check, status: "ran" }]);
		const findings = await readFindings(
			harness,
			id,
			`${changeset.revision.base}..${changeset.revision.head}`,
			context,
		);
		return findings
			.map(
				(finding: Finding) =>
					`${finding.properties.severity} ${finding.ruleId} ${finding.properties.path}:${finding.lines()[0]}`,
			)
			.sort();
	} finally {
		await harness.close(context);
	}
}

const blocking = ["P1 tsc/TS2307 a.ts:1", "P1 tsc/TS2322 a.ts:3", "P1 tsc/TS7006 a.ts:2"];
const shown = (lockfile: string) =>
	[...blocking.map((each) => each.replace("P1", "P3")), `P3 tsc/other-packages ${lockfile}:1`].sort();

describe("a type check on other packages than the change asks for", { timeout: 60_000 }, () => {
	it.each(lockfileNames)("does not block where the change alters %s and the checkout has another", async (name) => {
		const base = commit(repo, { ...start, [name]: "old\n" });
		const head = commit(repo, { ...wrong, [name]: "new\n" });
		expect(await found(base, head, { [name]: "old\n" })).toEqual(shown(name));
	});

	it("says so even where it finds no type error, since one can be missing", async () => {
		const base = commit(repo, start);
		const head = commit(repo, { "package-lock.json": "new\n" });
		expect(await found(base, head, { "package-lock.json": "{}\n" })).toEqual([
			"P3 tsc/other-packages package-lock.json:1",
		]);
	});

	it("blocks where the checkout has the lockfile the change asks for", async () => {
		const base = commit(repo, start);
		const head = commit(repo, { ...wrong, "package-lock.json": "new\n" });
		expect(await found(base, head)).toEqual(blocking);
	});

	it("does not block where the checkout has that lockfile and nothing installed", async () => {
		const base = commit(repo, start);
		const head = commit(repo, { ...wrong, "package-lock.json": "new\n" });
		expect(await found(base, head, {}, { bare: true })).toEqual(shown("package-lock.json"));
	});

	it("blocks where the checkout has another lockfile and the change alters none", async () => {
		const base = commit(repo, start);
		expect(await found(base, commit(repo, wrong), { "package-lock.json": "other\n" })).toEqual(blocking);
	});

	it("blocks where only a folder's own lockfile changed, which decides nothing installed at the root", async () => {
		const base = commit(repo, start);
		const head = commit(repo, { ...wrong, "fixtures/package-lock.json": "new\n" });
		expect(await found(base, head, { "fixtures/package-lock.json": "old\n" })).toEqual(blocking);
	});

	it("takes a lockfile the change deletes as altered, and blocks where the checkout lacks it too", async () => {
		const base = commit(repo, { ...start, "yarn.lock": "old\n" });
		rmSync(join(repo, "yarn.lock"));
		const head = commit(repo, wrong);
		expect(await found(base, head)).toEqual(blocking);
		expect(await found(base, head, { "yarn.lock": "old\n" })).toEqual(shown("yarn.lock"));
	});

	it("blocks where the checkout's lockfile cannot be read, since nothing says what is installed", async () => {
		const base = commit(repo, start);
		const head = commit(repo, { ...wrong, "package-lock.json": "new\n" });
		rmSync(join(repo, "package-lock.json"));
		mkdirSync(join(repo, "package-lock.json"));
		expect(await found(base, head)).toEqual(blocking);
	});

	it("leaves Biome's findings as they are, since it reads no package for them", async () => {
		const base = commit(repo, { ...start, "melian.yaml": lines("tiers:", "  fast: [static.biome]") });
		const head = commit(repo, { "a.ts": lines("debugger;"), "package-lock.json": "new\n" });
		expect(await found(base, head, { "package-lock.json": "{}\n" }, { check: "static.biome" })).toEqual([
			"P2 biome/suspicious/noDebugger a.ts:1",
		]);
	});

	it("shows an error the base has too the same way", async () => {
		const base = commit(repo, { ...start, ...wrong });
		const head = commit(repo, { "package-lock.json": "new\n" });
		const both = await found(base, head, { "package-lock.json": "{}\n" });
		expect(both).toEqual(shown("package-lock.json"));
	});
});

it("keys a check run on each lockfile its type check is compared by", () => {
	for (const name of lockfileNames) {
		writeFileSync(join(repo, name), "one");
		const { digests } = installDigests(repo);
		writeFileSync(join(repo, name), "two");
		expect(installDigests(repo).digests[name], name).not.toBe(digests[name]);
	}
});
