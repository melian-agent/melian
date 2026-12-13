import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Changeset, defaultConfig, Lens, type MelianConfig } from "@melian-agent/core";
import { RecordedDecider } from "@melian-agent/decisions";
import {
	type Context,
	backgroundContext as context,
	createRegistry,
	defineDoc,
	type Harness,
	type JsonObject,
	openHarness,
	openSqliteStorage,
	ReviewHarness,
	reviewChangeset,
} from "@melian-agent/pipeline";
import { createFakeModels } from "@melian-agent/pipeline/testing";
import { afterEach, expect, it, vi } from "vitest";
import { baseAndHead, isolatedGitEnv } from "./fixtures/repo.ts";

const recorded = JSON.parse(
	readFileSync(new URL("./fixtures/coverage-v1/state.json", import.meta.url), "utf8"),
) as JsonObject;

const opened: { close(context: Context): Promise<void> }[] = [];
const directories: string[] = [];
afterEach(async () => {
	for (const each of opened.splice(0)) await each.close(context);
	for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
	vi.unstubAllEnvs();
});

it("reviews a store that holds a version-1 coverage document no build defines, and leaves the document as it was", async () => {
	for (const [key, value] of Object.entries(isolatedGitEnv)) vi.stubEnv(key, value);
	const repo = baseAndHead(
		{ "melian.yaml": "lenses:\n  correctness:\n    level: { floor: skip }\n", "a.ts": "a\n" },
		{ "a.ts": "a2\n" },
	);
	directories.push(repo);
	const directory = realpathSync(mkdtempSync(join(tmpdir(), "melian-coverage-v1-reopen-")));
	directories.push(directory);
	const path = join(directory, "state.sqlite");
	const changeset = await Changeset.resolve(repo, "main...feature");
	// The changeset ID names the temporary repository, so it is the one field rebound to this run.
	const stored = { ...recorded, changeset: changeset.id };
	const fake = createFakeModels({
		models: [{ id: "orchestrator" }, { id: "light" }, { id: "medium" }, { id: "heavy" }],
	});
	const coverage = defineDoc<JsonObject>({
		kind: "melian.coverage",
		version: 1,
		scope: "conversation",
		history: "latest",
		fork: "current",
		initial: () => ({ changeset: null, sequence: 0, pending: {}, epochs: {}, records: {}, findings: {} }),
	});
	const first: Harness = await openHarness(await openSqliteStorage(path), {
		models: fake.models,
		registry: createRegistry(),
	});
	opened.push(first);
	const root = await first.root(context, { agent: { model: fake.ref("orchestrator") } });
	await root.commit(async (tx) => {
		Object.assign(await tx.doc(coverage, root.id), stored);
	}, context);
	await first.close(context);
	opened.splice(0);

	const route = (id: string) => ({ model: `${fake.ref(id).provider}/${id}` });
	const config: MelianConfig = {
		...defaultConfig,
		tiers: { ...defaultConfig.tiers, full: ["lens.correctness"] },
		models: { light: route("light"), medium: route("medium"), heavy: route("heavy") },
	};
	const decider = new RecordedDecider(
		{ triage: { version: "1", answers: { correctness: { distribution: { skip: 1 } } } } },
		{ name: "recorded", calibrated: true },
	);
	const storage = await openSqliteStorage(path);
	const review = await ReviewHarness.open(storage, fake.review, { retry: false, decider });
	opened.push(review);
	const source = { kind: "revision", commit: changeset.revision.base } as const;
	const result = await reviewChangeset({
		harness: review.harness,
		changeset,
		config,
		lenses: await Lens.load(repo, source, changeset.revision.paths()),
		standards: [],
		models: fake.review,
		checks: [],
		decider,
		policy: source,
	});

	expect(result.verdict.status).toBe("passed");
	expect((await review.harness.root(context)).id).toBe(root.id);
	const found = await storage.findDocument(
		{ kind: "melian.coverage", scope: { kind: "conversation", conversationId: root.id } },
		"current",
		context,
	);
	const document = await storage.document(found!.id, "current", context);
	expect({ version: document!.version, value: document!.value }).toEqual({ version: 1, value: stored });
});
