import { mkdirSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { Changeset, DirectoryRecordStore, loadConfig, Revision, reviewPayloads } from "@melian-agent/core";
import {
	checksExtensionFor,
	backgroundContext as context,
	createMemoryStorage,
	createNodeExecutionEnv,
	createReviewRegistry,
	openHarness,
	openReviewHarness,
	runChecks,
} from "@melian-agent/pipeline";
import { createFakeModels } from "@melian-agent/pipeline/testing";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { builtBy } from "../src/built-by.ts";
import * as checks from "../src/checks.ts";
import { checkSightings, FindingsDocument } from "../src/findings.ts";
import { relayLimits } from "../src/record-relay.ts";
import { ReviewRecords, withheld } from "../src/review-records.ts";
import { StaticProof } from "../src/static-proof.ts";
import { exportStatic, StaticInput, transferred } from "../src/static-transfer.ts";
import { commit, createRepository, removeRepository } from "./fixtures/repo.ts";

let repo: string;
beforeEach(() => {
	repo = createRepository();
	commit(repo, { "melian.yaml": "tiers: { fast: [static.tsc, guardrails] }\n", "tsconfig.json": "{}" });
	commit(repo, { "src/file.ts": "export const answer = 42;\n" });
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	removeRepository(repo);
});

async function setup() {
	const changeset = await Changeset.resolve(repo, "HEAD~1..HEAD");
	const source = { kind: "revision", commit: changeset.revision.base } as const;
	const { config } = await loadConfig(repo, source, "");
	const dir = join(repo, "out");
	const store = await DirectoryRecordStore.open(join(dir, "records"), reviewPayloads);
	const records = ReviewRecords.of(changeset.id, changeset.revision);
	const run = async (incoming?: string, send: boolean | "substitute" = false) => {
		const registry = createReviewRegistry();
		registry.install(checksExtensionFor({}, incoming ? new StaticInput(dir, "fast") : undefined));
		const env = createNodeExecutionEnv(repo);
		const exec = vi.spyOn(env, "exec");
		const harness = await openHarness(createMemoryStorage(), {
			models: createFakeModels().models,
			registry,
			env: () => env,
		});
		try {
			const root = (await harness.root(context)).id;
			const result = await runChecks(
				harness,
				{ rootConversationId: root, changeset, config, source, tier: "fast" },
				context,
			);
			if (send) {
				const supplied =
					send === "substitute"
						? { ...result, records: [{ name: "static.tsc", status: "ran" as const, findings: 0, notes: [] }] }
						: result;
				await exportStatic(dir, harness, root, changeset.id, supplied, context);
			}
			const state = await harness.snapshot(FindingsDocument, root, context);
			const proof = await StaticProof.read(harness, root, context, result.identity);
			const revision = Revision.key(changeset.revision);
			const sightings = state ? checkSightings(state, revision, "static.tsc") : [];
			return {
				executed: exec.mock.calls.map(([cmd]) => cmd),
				environments: exec.mock.calls.map(([, options]) => options),
				result,
				sightings,
				proven: proof.proves(state, revision, "static.tsc", result.request),
			};
		} finally {
			await harness.close(context);
		}
	};
	return { run, records, store, dir, changeset: changeset.toJSON(), config };
}

it("a missing transfer fails tsc without running it and still runs guardrails", { timeout: 30000 }, async () => {
	const { run, dir } = await setup();
	const { result, executed } = await run(dir);
	expect(result.records.map((r) => [r.name, r.status])).toEqual([
		["static.tsc", "failed"],
		["guardrails", "ran"],
	]);
	expect(executed).toEqual([]);
});

it.each(["present", "wrong request", "duplicate", "wrong count"])(
	"takes a static result only once under the same request: %s",
	async (mode) => {
		const { run, records, store, dir } = await setup();
		const {
			result: { request },
		} = await run();
		const clean = {
			name: "static.tsc",
			status: "ran" as const,
			version: "1.2.3",
			findings: mode === "wrong count" ? 1 : 0,
			notes: [],
		};
		await store.add([records.check(mode === "wrong request" ? "a".repeat(64) : request, clean, []).toJSON()]);
		if (mode === "duplicate") await store.add([records.check(request, { ...clean, version: "2.0.0" }, []).toJSON()]);
		const { result, proven, executed } = await run(dir);
		expect(executed).toEqual([]);
		if (mode === "present") {
			expect(result.records[0]).toEqual(clean);
			expect(proven).toBe(true);
		} else expect(result.records[0]?.status).toBe("failed");
	},
	30000,
);

it("carries a real tsc finding from one harness into the next with its own stamp", { timeout: 30000 }, async () => {
	commit(repo, { "src/file.ts": "export const answer: string = 42;\n" });
	const { run, dir } = await setup();
	for (const name of ["GH_TOKEN", "GITHUB_TOKEN", "CODEX_AUTH_B64", "CLAUDE_CODE_OAUTH_TOKEN"])
		vi.stubEnv(name, "test-canary");
	const first = await run(undefined, true);
	expect(first.environments.length).toBeGreaterThan(0);
	for (const settings of first.environments) {
		expect(settings?.inheritEnv).toBe(false);
		expect(JSON.stringify(settings?.env)).not.toContain("test-canary");
	}
	expect(first.sightings).toHaveLength(1);
	const second = await run(dir);
	expect(second.executed).toEqual([]);
	expect(second.sightings[0]?.message.text).toContain("Run tsc");
	expect(JSON.stringify(second.sightings)).not.toContain("reviewing host's store");
	expect(second.proven).toBe(true);
	expect(second.sightings.map((f) => f.properties.id)).toEqual(first.sightings.map((f) => f.properties.id));
	expect(second.result.records[0]).toMatchObject({ status: "ran", findings: 1 });
});

it("refuses export without a fully keyed installation", { timeout: 30000 }, async () => {
	const { run } = await setup();
	vi.spyOn(StaticProof.prototype, "keyedFully").mockReturnValue(false);
	await expect(run(undefined, true)).rejects.toThrow("identified installation");
});

it("selects only the matching tool from a mixed batch and requires its request", async () => {
	const { records, store, dir, changeset, config } = await setup();
	const request = "b".repeat(64);
	const source = new StaticInput(dir, "fast");
	const input = {
		changeset,
		check: "static.tsc",
		config: { ...config, tiers: { ...config.tiers, fast: ["static.tsc", "static.biome", "guardrails"] } },
	};
	const skipped = { name: "static.tsc", status: "skipped" as const, reason: "no project" };
	const other = { name: "static.biome", status: "ran" as const, findings: 0, notes: [] };
	await store.add([records.check(request, other, []).toJSON()]);
	await expect(transferred(source, { ...input, request })).rejects.toThrow("Expected one static record");
	await store.add([records.check(request, skipped, []).toJSON()]);
	await expect(transferred(source, input)).rejects.toThrow("Expected one static record");
	expect((await transferred(source, { ...input, request })).record).toMatchObject({
		name: "static.tsc",
		status: "skipped",
	});
	await store.add([records.check(request, { ...other, name: "guardrails" }, []).toJSON()]);
	await expect(transferred(source, { ...input, request })).rejects.toMatchObject({ code: "notHeadCode" });
});

it("refuses a stale stamp during export", { timeout: 30000 }, async () => {
	const { run } = await setup();
	vi.spyOn(StaticProof.prototype, "proves").mockReturnValue(false);
	await expect(run(undefined, true)).rejects.toThrow("Static task did not record its result");
});

it("installs both check tasks only for a checkout and preserves the download environment", async () => {
	const factory = vi.spyOn(checks, "checksExtensionFor");
	const models = createFakeModels().review;
	const staticInput = new StaticInput(join(repo, "input"), "fast");
	await (await openReviewHarness(createMemoryStorage(), models, { staticInput })).close();
	expect(factory).not.toHaveBeenCalled();
	const environment = { GITHUB_TOKEN: "dummy-read-token" };
	await (await openReviewHarness(createMemoryStorage(), models, { checkout: repo, staticInput, environment })).close();
	expect(factory).toHaveBeenCalledExactlyOnceWith(environment, staticInput);
	const extension = factory.mock.results[0]?.value;
	expect(extension.name).toBe("melian.checks");
	expect(extension.tasks.map((task: { definition: { name: string } }) => task.definition.name)).toEqual([
		"melian.checks",
		"melian.check",
	]);
});

// Observe the transition itself. Waiting for a task that omitted its terminal result would only time out.
it("settles a disabled check without stamping an absent request", async () => {
	const { changeset, config } = await setup();
	const definition = checksExtensionFor({}).tasks?.find((task) => task.definition.name === "melian.check")?.definition;
	const state = FindingsDocument.definition.initial();
	const commits: unknown[] = [];
	const checksState = checks.ChecksDocument.definition.initial();
	const tx = {
		doc: async (document: { definition: { initial(): unknown } }) =>
			document === FindingsDocument
				? state
				: document === checks.ChecksDocument
					? checksState
					: document.definition.initial(),
	};
	const runtime = {
		taskId: 1,
		conversationId: 1,
		now: () => 1,
		memo: async () => 1,
		env: async () => undefined,
		snapshot: async () => undefined,
		commit: async (change: (transaction: typeof tx) => Promise<unknown>) => {
			commits.push(await change(tx));
		},
	};
	const input = {
		...builtBy("checks"),
		changeset,
		run: "standalone",
		check: "static.enola",
		config: { ...config, static: { ...config.static, enola: { ...config.static.enola, enabled: false } } },
	};
	const phase = definition?.phases.run;
	if (typeof phase !== "function") throw new Error("Missing check phase");
	const execute = (check: string) =>
		phase({ input: { ...input, check }, state: { checkpoint: { phase: "run" } } }, runtime, context);
	await execute("static.enola");
	expect(commits.at(-1)).toEqual({
		status: "terminal",
		outcome: {
			status: "completed",
			result: { name: "static.enola", status: "skipped", reason: "static.enola.enabled is false" },
		},
	});
	expect(state.checkRuns).toBeUndefined();
	// A replacement acquired the revision between the snapshot and the commit.
	checksState.owners = { [Revision.key(changeset.revision)]: "newer" };
	await execute("static.mutation");
	expect(commits.at(-1)).toEqual({ status: "terminal", outcome: { status: "aborted" } });
});

it("excludes a mutation record even if the tier lists it", async () => {
	const { records, store, dir, changeset, config } = await setup();
	const request = "b".repeat(64);
	const clean = { name: "static.mutation", status: "ran" as const, findings: 0, notes: [] };
	await store.add([records.check(request, clean, []).toJSON()]);
	await expect(
		transferred(new StaticInput(dir, "fast"), {
			check: clean.name,
			request,
			changeset,
			config: { ...config, tiers: { fast: [clean.name] } },
		}),
	).rejects.toMatchObject({ code: "notHeadCode" });
});

it("refuses an absent check result before constructing a shared record", async () => {
	const { run } = await setup();
	vi.spyOn(StaticProof.prototype, "recorded").mockReturnValue(undefined);
	await expect(run(undefined, true)).rejects.toThrow("Static task did not record its result");
}, 30000);

it("preserves a matching failed producer record without running the tool", async () => {
	const { run, records, store, dir } = await setup();
	const {
		result: { request },
	} = await run();
	const failed = { name: "static.tsc", status: "failed" as const, reason: "unexpected", error: "private details" };
	await store.add([records.check(request, failed, []).toJSON()]);
	const { result, executed } = await run(dir);
	expect(executed).toEqual([]);
	expect(result.records[0]).toMatchObject({
		name: "static.tsc",
		status: "failed",
		reason: "unexpected",
		error: withheld,
	});
	expect(JSON.stringify(result.records)).not.toContain("private details");
}, 30000);

it("reports a missing static transfer before building a record path", async () => {
	const { changeset, config } = await setup();
	await expect(
		transferred(new StaticInput(join(repo, "missing"), "fast"), { changeset, config, check: "static.tsc" }),
	).rejects.toThrow("Missing static transfer");
});

it("rejects a linked records directory at the pipeline boundary", async () => {
	const { store, records, dir, config, changeset } = await setup();
	const request = "b".repeat(64);
	await store.add([
		records.check(request, { name: "static.tsc", status: "ran", findings: 0, notes: [] }, []).toJSON(),
	]);
	const folder = join(dir, "records");
	const outside = join(repo, "elsewhere");
	renameSync(folder, outside);
	symlinkSync(outside, folder, "dir");
	await expect(
		transferred(new StaticInput(dir, "fast"), { changeset, config, request, check: "static.tsc" }),
	).rejects.toThrow("Missing static transfer");
});
it("exports the stored failure even when the summary claims a clean run", async () => {
	const { run, dir } = await setup();
	const first = await run(dir, "substitute");
	expect(first.result.records[0]?.status).toBe("failed");
	const received = await run(dir);
	expect(received.result.records[0]).toMatchObject({ name: "static.tsc", status: "failed", error: withheld });
}, 30000);

it("shares one absolute directory with the readers of a complete transfer", async () => {
	const dir = join(repo, "complete");
	const inner = join(dir, "records", "checks");
	mkdirSync(inner, { recursive: true });
	writeFileSync(join(inner, "record"), "ok");
	const source = new StaticInput(relative(process.cwd(), dir), "fast");
	expect(source.tier).toBe("fast");
	expect(await Promise.all([source.directory(), source.directory()])).toEqual([dir, dir]);
});
it("rejects a nested link even outside the selected check", async () => {
	const dir = join(repo, "complete");
	const inner = join(dir, "records", "checks");
	mkdirSync(inner, { recursive: true });
	symlinkSync(repo, join(inner, "unused"), "dir");
	await expect(new StaticInput(dir, "fast").directory()).rejects.toThrow("Missing static transfer");
});

it("bounds all entries across the complete transfer including directories", async () => {
	const dir = join(repo, "received");
	const inner = join(dir, "graphs");
	mkdirSync(inner, { recursive: true });
	for (let i = 1; i < relayLimits.entries; i++) writeFileSync(join(inner, String(i)), "");
	await expect(new StaticInput(dir, "fast").directory()).resolves.toBe(dir);
	mkdirSync(join(dir, "extra"));
	await expect(new StaticInput(dir, "fast").directory()).rejects.toThrow("Missing static transfer");
}, 30000);
