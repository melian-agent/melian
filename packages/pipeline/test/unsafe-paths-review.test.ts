import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { defaultConfig, Lens, loadConfig, MemoryRecordStore, reviewPayloads } from "@melian-agent/core";
import { changesetWithUnsafePaths } from "@melian-agent/core/testing";
import {
	backgroundContext as context,
	createMemoryStorage,
	createReviewRegistry,
	type Harness,
	openHarness,
	openReviewHarness,
	reviewChangeset,
} from "@melian-agent/pipeline";
import { createFakeModels } from "@melian-agent/pipeline/testing";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { VerdictDocument } from "../src/adjudication.ts";
import * as checks from "../src/checks.ts";
import { ChecksDocument } from "../src/checks.ts";
import { CoverageDocument } from "../src/file-coverage.ts";
import { FindingsDocument } from "../src/findings.ts";
import { ReviewIndex } from "../src/review-index.ts";
import { baseAndHead, isolatedGitEnv, lines } from "./fixtures/repo.ts";

let repo: string;
let harness: Harness;
const fake = createFakeModels({ models: [{ id: "orchestrator" }, { id: "heavy" }] });

beforeEach(async () => {
	for (const [key, value] of Object.entries(isolatedGitEnv)) vi.stubEnv(key, value);
	repo = baseAndHead(
		{ "src/a.ts": lines("export const a = 1;") },
		{ "src/a.ts": lines("export const a = 2;"), "src/a\u0007.ts": lines("export const b = 1;") },
	);
	harness = await openHarness(createMemoryStorage(), {
		models: fake.models,
		registry: createReviewRegistry(),
		settings: { retry: { enabled: false } },
	});
	await harness.root(context, { agent: { model: fake.ref("orchestrator") } });
});

afterEach(async () => {
	await harness.close(context);
	vi.unstubAllEnvs();
	rmSync(repo, { recursive: true, force: true });
});

it("refuses a library caller's changeset with an unsafe path before it stores a task, check, finding, coverage entry or record", async () => {
	const heavy = fake.ref("heavy");
	const records = new MemoryRecordStore({ payloads: reviewPayloads });
	const add = vi.spyOn(records, "add");
	const calls = fake.provider.state.callCount;

	await expect(
		reviewChangeset({
			harness,
			changeset: await changesetWithUnsafePaths(repo, "main", "feature"),
			config: { ...defaultConfig, models: { heavy: { model: `${heavy.provider}/${heavy.modelId}` } } },
			lenses: (await Lens.builtins()).filter(({ name }) => name === "correctness"),
			standards: [],
			models: fake.review,
			checks: [{ name: "guardrails", status: "ran" }],
			records,
		}),
	).rejects.toMatchObject({ code: "unsafePath", paths: ['"src/a\\a.ts"'] });

	const root = (await harness.root(context)).id;
	expect(await harness.snapshot(ReviewIndex, root, context)).toBeUndefined();
	expect(await harness.snapshot(VerdictDocument, root, context)).toBeUndefined();
	expect(await harness.snapshot(ChecksDocument, root, context)).toBeUndefined();
	expect(await harness.snapshot(CoverageDocument, root, context)).toBeUndefined();
	expect(await harness.snapshot(FindingsDocument, root, context)).toBeUndefined();
	expect((await harness.inspect(context)).tasks).toEqual([]);
	expect(add).not.toHaveBeenCalled();
	expect(fake.provider.state.callCount).toBe(calls);
});

it("refuses an unsafe path before a checkout harness runs automatic checks or stores a check", async () => {
	const base = execFileSync("git", ["rev-parse", "main"], { cwd: repo, encoding: "utf8" }).trim();
	const policy = { kind: "revision", commit: base } as const;
	const { config } = await loadConfig(repo, policy, ".");
	const review = await openReviewHarness(createMemoryStorage(), fake.review, { retry: false, checkout: repo });
	const automatic = vi.spyOn(checks, "runChecks");
	try {
		await expect(
			reviewChangeset({
				harness: review,
				changeset: await changesetWithUnsafePaths(repo, "main", "feature"),
				policy,
				config,
				lenses: [],
				standards: [],
				models: fake.review,
			}),
		).rejects.toMatchObject({ code: "unsafePath", paths: ['"src/a\\a.ts"'] });

		expect(automatic).not.toHaveBeenCalled();
		const root = (await review.harness.root(context)).id;
		expect(await review.harness.snapshot(ChecksDocument, root, context)).toBeUndefined();
		expect((await review.harness.inspect(context)).tasks).toEqual([]);
	} finally {
		automatic.mockRestore();
		await review.close();
	}
});
