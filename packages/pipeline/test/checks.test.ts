import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import * as core from "@melian-agent/core";
import {
	Changeset,
	CheckError,
	defaultConfig,
	type EnolaSnapshot,
	type Finding,
	loadConfig,
	normaliseEnolaSarif,
	type RepositorySource,
	Revision,
	ToolManifest,
} from "@melian-agent/core";
import {
	checksExtension,
	backgroundContext as context,
	createMemoryStorage,
	createNodeExecutionEnv,
	createReviewRegistry,
	type Harness,
	openHarness,
	readCheckRecords,
	readFindings,
	readVerdict,
	reviewChangeset,
	runChecks,
} from "@melian-agent/pipeline";
import { createFakeModels } from "@melian-agent/pipeline/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as builtByModule from "../src/built-by.ts";
import { builtBy } from "../src/built-by.ts";
import { CheckSources, ChecksDocument } from "../src/checks.ts";
import * as codeVersion from "../src/code-version.ts";
import { findingsVersion } from "../src/findings.ts";
import { createRegistry, defineExtension, defineTask, type TaskId } from "../src/harness.ts";
import * as staticRunner from "../src/static.ts";
import { ToolProvisioning } from "../src/tool-provisioning.ts";
import { fakeMutationProcesses } from "./fixtures/mutation-process.ts";
import { commit, createRepository, fakeTool, lines, removeRepository } from "./fixtures/repo.ts";

let repo: string;
let opened: Harness[];

beforeEach(() => {
	fakeMutationProcesses();
	repo = createRepository();
	opened = [];
});

afterEach(async () => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	await Promise.all(opened.map((harness) => harness.close(context)));
	removeRepository(repo);
});

async function open(options: { env?: boolean } = {}) {
	const fake = createFakeModels();
	// The review registry too, so a test can review a changeset with the records its checks left.
	const registry = createReviewRegistry();
	registry.install(checksExtension);
	const harness = await openHarness(createMemoryStorage(), {
		models: fake.models,
		registry,
		env: options.env === false ? undefined : () => createNodeExecutionEnv(repo),
	});
	opened.push(harness);
	return { harness, fake, registry, root: await harness.root(context, { agent: { model: fake.ref() } }) };
}

async function checks(base: string, head: string, tier?: string, options: { env?: boolean } = {}) {
	const { harness, fake, root } = await open(options);
	const changeset = await Changeset.resolve(repo, `${base}..${head}`);
	const source: RepositorySource = { kind: "revision", commit: base };
	const { config } = await loadConfig(repo, source, "");
	const input = { rootConversationId: root.id, changeset, config, source, tier };
	const run = await runChecks(harness, input, context);
	return { harness, fake, root, input, run, records: run.records };
}

function summary(findings: readonly Finding[]) {
	return findings
		.map((finding) => ({
			rule: finding.ruleId,
			file: finding.properties.path,
			line: finding.locations[0]!.physicalLocation.region.startLine,
			cause: finding.properties.cause,
			severity: finding.properties.severity,
		}))
		.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.rule.localeCompare(b.rule));
}

const tsconfig = JSON.stringify({
	compilerOptions: { strict: true, noEmit: true, target: "ES2022", module: "NodeNext" },
});
const fast = lines("tiers:", "  fast: [guardrails, static.biome, static.tsc]");

describe("runChecks", () => {
	it("preserves guardrail notes about binary files it cannot scan", async () => {
		const base = commit(repo, {
			"melian.yaml": lines(
				"tiers:",
				"  fast: [guardrails]",
				"guardrails:",
				"  forbidden-patterns:",
				"    rules:",
				"      todo:",
				"        pattern: TODO",
				"        message: finish it",
			),
		});
		writeFileSync(join(repo, "binary.ts"), Buffer.from([0xff, 0x00, 0x0a]));
		const head = commit(repo, {});
		const { records, fake } = await checks(base, head, "fast");
		expect(records).toEqual([
			{
				name: "guardrails",
				status: "ran",
				findings: 0,
				notes: ["forbidden-patterns did not scan binary.ts, which git treats as binary and is not UTF-8 text."],
			},
		]);
		expect(fake.provider.state.callCount).toBe(0);
	});

	it("records only the head's notes when the base had no project for the tool to run", {
		timeout: 60_000,
	}, async () => {
		const base = commit(repo, {
			"melian.yaml": lines("tiers:", "  fast: [static.tsc]"),
			"a.ts": "export const a = 0;\n",
		});
		const head = commit(repo, { "tsconfig.json": tsconfig, "a.ts": "export const a: number = 1;\n" });
		const { records } = await checks(base, head, "fast");
		expect(records).toEqual([
			{ name: "static.tsc", status: "ran", version: expect.any(String), findings: 0, notes: [] },
		]);
	});

	it("records the base's notes beside the head's when the base ran", { timeout: 60_000 }, async () => {
		const base = commit(repo, {
			"melian.yaml": lines("tiers:", "  fast: [static.tsc]"),
			"tsconfig.json": tsconfig,
			"a.ts": "export const a = 0;\n",
			"node_modules/left/index.js": "module.exports = 1;\n",
		});
		const head = commit(repo, { "a.ts": "export const a: number = 1;\n" }, ["node_modules/left/index.js"]);
		const { records } = await checks(base, head, "fast");
		expect(records).toMatchObject([
			{ name: "static.tsc", status: "ran", notes: [`tsc ignored node_modules, which ${base.slice(0, 12)} tracks.`] },
		]);
	});

	it("does not claim mutation authority for an unknown tier", async () => {
		const base = commit(repo, { "a.ts": "export const a = 0;\n" });
		const head = commit(repo, { "a.ts": "export const a = 1;\n" });
		const { harness, root } = await open();
		await expect(
			runChecks(
				harness,
				{
					rootConversationId: root.id,
					changeset: await Changeset.resolve(repo, `${base}..${head}`),
					config: {
						...defaultConfig,
						static: { ...defaultConfig.static, mutation: { ...defaultConfig.static.mutation, enabled: true } },
					},
					source: { kind: "revision", commit: base },
					tier: "missing",
				},
				context,
			),
		).rejects.toMatchObject({ code: "unknownTier" });
		const document = await harness.snapshot(ChecksDocument, root.id, context);
		expect(document).toMatchObject({ tasks: expect.any(Object) });
		expect(document).not.toHaveProperty("owners");
	});

	it("propagates an unexpected tier error before starting any task", async () => {
		const base = commit(repo, { "a.ts": "export const a = 0;\n" });
		const head = commit(repo, { "a.ts": "export const a = 1;\n" });
		const { harness, root } = await open();
		const error = new Error("tier reader broke");
		vi.spyOn(core, "checksOfTier").mockImplementationOnce(() => {
			throw error;
		});
		await expect(
			runChecks(
				harness,
				{
					rootConversationId: root.id,
					changeset: await Changeset.resolve(repo, `${base}..${head}`),
					config: defaultConfig,
					source: { kind: "revision", commit: base },
				},
				context,
			),
		).rejects.toBe(error);
		expect(await harness.snapshot(ChecksDocument, root.id, context)).toBeUndefined();
	});

	it("runs a stored check whose checks document is absent", async () => {
		const base = commit(repo, { "a.ts": "export const a = 0;\n" });
		const head = commit(repo, { "a.ts": "export const a = 1;\n" });
		const { harness, root, registry } = await open();
		const check = registry.snapshot().task("melian.check") as ReturnType<
			typeof defineTask<unknown, { phase: "run" }, unknown>
		>;
		const changeset = await Changeset.resolve(repo, `${base}..${head}`);
		const task = await root.commit(
			(tx) =>
				tx.createTask(
					check,
					{
						...builtBy("checks"),
						check: "guardrails",
						run: "direct",
						authority: "direct",
						changeset: changeset.toJSON(),
						config: defaultConfig,
						source: { kind: "revision", commit: base },
					},
					{ ownership: { kind: "conversation" } },
				),
			context,
		);
		expect(await harness.snapshot(ChecksDocument, root.id, context)).toBeUndefined();
		expect((await harness.waitForTask(task, context)).state.outcome).toMatchObject({
			status: "completed",
			result: { name: "guardrails", status: "ran" },
		});
	});

	it("ends aborted, recording nothing, a check task another build's check code created", async () => {
		const base = commit(repo, { "a.ts": "export const a = 0;\n" });
		const head = commit(repo, { "a.ts": "export const a = 1;\n" });
		const { harness, root, registry } = await open();
		const check = registry.snapshot().task("melian.check") as ReturnType<
			typeof defineTask<unknown, { phase: "run" }, unknown>
		>;
		const changeset = await Changeset.resolve(repo, `${base}..${head}`);
		const task = await root.commit(
			(tx) =>
				tx.createTask(
					check,
					{
						...builtBy("checks"),
						code: "another build",
						check: "guardrails",
						run: "direct",
						authority: "direct",
						changeset: changeset.toJSON(),
						config: defaultConfig,
						source: { kind: "revision", commit: base },
					},
					{ ownership: { kind: "conversation" } },
				),
			context,
		);
		expect((await harness.waitForTask(task, context)).state.outcome).toEqual({ status: "aborted" });
		expect(await harness.snapshot(ChecksDocument, root.id, context)).toBeUndefined();
	});

	it("ends aborted at its start, writing no run, a checks task another build created", async () => {
		const base = commit(repo, { "melian.yaml": lines("tiers:", "  fast: [guardrails]") });
		const head = commit(repo, { "a.ts": "export const a = 1;\n" });
		const { harness, root } = await checks(base, head, "fast");
		const before = (await harness.snapshot(ChecksDocument, root.id, context))!;
		const stored = (await harness.getTask(Object.values(before.tasks)[0] as TaskId, context))!;
		const checksTask = checksExtension.tasks!.find((task) => task.definition.name === "melian.checks")!;
		const task = await root.commit(
			(tx) =>
				tx.createTask(checksTask as never, { ...(stored.input as object), code: "another build" } as never, {
					ownership: { kind: "conversation" },
				}),
			context,
		);
		expect((await harness.waitForTask(task, context)).state.outcome).toEqual({ status: "aborted" });
		expect((await harness.snapshot(ChecksDocument, root.id, context))!.runs).toEqual(before.runs);
	});

	it("runs again under its own key once another build ended the key's task aborted", async () => {
		const base = commit(repo, { "melian.yaml": lines("tiers:", "  fast: [guardrails]") });
		const head = commit(repo, { "a.ts": "export const a = 1;\n" });
		const { harness, root } = await open();
		const changeset = await Changeset.resolve(repo, `${base}..${head}`);
		const source: RepositorySource = { kind: "revision", commit: base };
		const { config } = await loadConfig(repo, source, "");
		const input = { rootConversationId: root.id, changeset, config, source, tier: "fast" };
		vi.spyOn(builtByModule, "builtHere").mockReturnValueOnce(false);
		await expect(runChecks(harness, input, context)).rejects.toThrow("the fast checks ended aborted");
		const aborted = Object.values((await harness.snapshot(ChecksDocument, root.id, context))!.tasks)[0];
		const run = await runChecks(harness, input, context);
		expect(run.identity.task).not.toBe(aborted);
		expect(run.records).toMatchObject([{ name: "guardrails", status: "ran" }]);
	});

	it("ends aborted at its collect, recording no failed check, a checks task whose build changed while it waited", async () => {
		const base = commit(repo, { "melian.yaml": lines("tiers:", "  fast: [guardrails]") });
		const head = commit(repo, { "a.ts": "export const a = 1;\n" });
		const first = await checks(base, head, "fast");
		const before = (await first.harness.snapshot(ChecksDocument, first.root.id, context))!;
		const stored = (await first.harness.getTask(Object.values(before.tasks)[0] as TaskId, context))!;
		const install = codeVersion.melianInstall();
		let digest = install.digest;
		vi.spyOn(codeVersion, "melianInstall").mockImplementation(
			() => ({ ...install, digest }) as unknown as ReturnType<typeof codeVersion.melianInstall>,
		);
		const checksTask = checksExtension.tasks!.find((task) => task.definition.name === "melian.checks")!;
		// A check that completes after the build moves, so only the parent's collect can see another build.
		const moving = defineTask<unknown, { phase: "run" }, unknown>({
			name: "melian.check",
			version: 6,
			initial: () => ({ phase: "run" }),
			phases: {
				run: async (_task, runtime, ctx) => {
					digest = "next install";
					await runtime.commit(
						() => ({
							status: "terminal",
							outcome: { status: "completed", result: { name: "guardrails", status: "ran" } },
						}),
						ctx,
					);
				},
			},
			abort: async (_task, runtime, ctx) => {
				await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx);
			},
		});
		const registry = createRegistry();
		registry.install(defineExtension({ name: "melian.checks", tasks: [checksTask, moving] }));
		const harness = await openHarness(createMemoryStorage(), {
			models: first.fake.models,
			registry,
			env: () => createNodeExecutionEnv(repo),
		});
		opened.push(harness);
		const root = await harness.root(context, { agent: { model: first.fake.ref() } });
		const task = await root.commit(
			(tx) => tx.createTask(checksTask as never, stored.input as never, { ownership: { kind: "conversation" } }),
			context,
		);
		expect((await harness.waitForTask(task, context)).state.outcome).toEqual({ status: "aborted" });
	});

	it("reports exactly what the head introduced, marks what the base had as pre-existing, and drops what it resolved", {
		timeout: 120_000,
	}, async () => {
		const base = commit(repo, {
			"melian.yaml": fast,
			"tsconfig.json": tsconfig,
			"src/old.ts": lines("export const old: number = 'old';", "debugger;"),
			"src/fixed.ts": lines("export const fixed: number = 'fixed';", "debugger;"),
		});
		const head = commit(repo, {
			// Two lines above the old errors move them down; they stay pre-existing.
			"src/old.ts": lines(
				"export const added: string = 1;",
				"export const loose = (x: number) => x == 1;",
				"export const old: number = 'old';",
				"debugger;",
			),
			"src/fixed.ts": lines("export const fixed: number = 1;"),
		});
		const { harness, root, run, records } = await checks(base, head);
		const findings = await readFindings(harness, root.id, Revision.key({ base, head }), context);
		// Each static record names the tool version its findings name, so a review counts only that version's sightings.
		const versionOf = (prefix: string) =>
			findings.find((finding) => finding.ruleId.startsWith(prefix))!.properties.source.version;
		expect(records).toEqual([
			{ name: "guardrails", status: "ran", findings: 0, notes: [] },
			{ name: "static.biome", status: "ran", version: "2.5.15", findings: 2, notes: [] },
			{ name: "static.tsc", status: "ran", version: versionOf("tsc/"), findings: 2, notes: [] },
		]);
		expect(summary(findings)).toEqual([
			{ rule: "tsc/TS2322", file: "src/old.ts", line: 1, cause: "introduced", severity: "P1" },
			{ rule: "biome/suspicious/noDoubleEquals", file: "src/old.ts", line: 2, cause: "introduced", severity: "P2" },
			{ rule: "tsc/TS2322", file: "src/old.ts", line: 3, cause: "pre-existing", severity: "P1" },
			{ rule: "biome/suspicious/noDebugger", file: "src/old.ts", line: 4, cause: "pre-existing", severity: "P2" },
		]);
		const biome = findings.find((finding) => finding.ruleId.startsWith("biome/"))!;
		expect(biome.properties.source).toEqual({ check: "static.biome", version: "2.5.15" });
		expect(await readCheckRecords(harness, root.id, run.identity, context)).toEqual(
			Object.fromEntries(records.map((record) => [record.name, record])),
		);
	});

	it("records a failed tool as a failed check, with no findings, while the other checks run", {
		timeout: 120_000,
	}, async () => {
		const base = commit(repo, {
			".gitignore": lines("node_modules"),
			"melian.yaml": lines(
				fast,
				"static:",
				"  biome:",
				"    timeout: 1",
				"guardrails:",
				"  forbidden-paths:",
				"    rules:",
				"      out:",
				"        paths: [dist/**]",
				"        message: built output",
			),
			"tsconfig.json": tsconfig,
		});
		const head = commit(repo, { "dist/a.js": lines("built") });
		fakeTool(
			repo,
			"tsc",
			'if [ "$1" = "--version" ]; then echo "Version 0.0.1"; exit 0; fi\necho "segfault"\nexit 139',
		);
		fakeTool(repo, "biome", 'if [ "$1" = "--version" ]; then echo "Version: 0.0.1"; exit 0; fi\nsleep 30');
		const { harness, root, input, records } = await checks(base, head);
		expect(
			records.map((record) => [record.name, record.status, record.status === "failed" ? record.reason : ""]),
		).toEqual([
			["guardrails", "ran", ""],
			["static.biome", "failed", "timeout"],
			["static.tsc", "failed", "toolFailed"],
		]);
		const findings = await readFindings(harness, root.id, Revision.key({ base, head }), context);
		expect(findings.map((finding) => finding.ruleId)).toEqual(["guardrail/forbidden-paths"]);
		// Asking again finds the run already done instead of running the tools a second time.
		expect((await runChecks(harness, input, context)).records).toEqual(records);
		// Asking for a rerun repeats only the failed checks; with the broken tools gone, Melian's own run.
		rmSync(join(repo, "node_modules"), { recursive: true, force: true });
		const { records: rerun } = await runChecks(harness, { ...input, rerunFailed: true }, context);
		expect(rerun.map((record) => [record.name, record.status])).toEqual([
			["guardrails", "ran"],
			["static.biome", "ran"],
			["static.tsc", "ran"],
		]);
		expect(rerun[0]).toEqual(records[0]);
	});

	it("runs again when the policy source differs, rather than returning the earlier run", {
		timeout: 60_000,
	}, async () => {
		const base = commit(repo, { "melian.yaml": lines("tiers:", "  fast: [guardrails]") });
		const head = commit(repo, { "dist/a.js": lines("built") });
		const policy = commit(repo, {
			"melian.yaml": lines(
				"tiers:",
				"  fast: [guardrails]",
				"guardrails:",
				"  forbidden-paths:",
				"    rules:",
				"      out:",
				"        paths: [dist/**]",
				"        message: built output",
			),
		});
		const { harness, input } = await checks(base, head);
		const stricter = { ...input, source: { kind: "revision" as const, commit: policy } };
		expect((await runChecks(harness, stricter, context)).records).toEqual([
			{ name: "guardrails", status: "ran", findings: 1, notes: [] },
		]);
	});

	it.each([
		["output.emoji", { output: { emoji: "on" as const } }],
		["publish.emoji", { publish: { ...defaultConfig.publish, emoji: "off" as const } }],
	])("reuses the run when only the display setting %s changes", { timeout: 60_000 }, async (_, display) => {
		const base = commit(repo, { "melian.yaml": lines("tiers:", "  fast: [guardrails]") });
		const head = commit(repo, { "src/a.ts": lines("a") });
		const { harness, input, run: first } = await checks(base, head);
		const second = await runChecks(harness, { ...input, config: { ...input.config, ...display } }, context);
		expect(second.identity).toEqual(first.identity);
		const walkthrough = {
			...input.config.publish,
			walkthrough: { ...input.config.publish.walkthrough, enabled: false },
		};
		const other = await runChecks(harness, { ...input, config: { ...input.config, publish: walkthrough } }, context);
		expect(other.identity.policy).not.toBe(first.identity.policy);
	});

	it("runs again when Melian's tool pins differ, rather than returning the earlier run", {
		timeout: 60_000,
	}, async () => {
		const base = commit(repo, { "melian.yaml": lines("tiers:", "  fast: [guardrails]") });
		const head = commit(repo, { "src/a.ts": lines("a") });
		const { harness, input } = await checks(base, head);
		const first = await runChecks(harness, input, context);
		const text = readFileSync(new URL("../../../tools.yaml", import.meta.url), "utf8");
		const changed = text.replace(/^(\s+version: )\S+$/m, "$10.0.1");
		expect(changed).not.toBe(text);
		const newer = ToolManifest.parse(changed);
		vi.spyOn(ToolProvisioning, "manifest").mockResolvedValue(newer);
		const second = await runChecks(harness, input, context);
		expect(second.identity.policy).not.toBe(first.identity.policy);
		expect(second.identity.task).not.toBe(first.identity.task);
	});

	it("attaches to a run whose tools and host agree, and runs again when an analyser's version or the host differs", {
		timeout: 60_000,
	}, async () => {
		const base = commit(repo, { "melian.yaml": lines("tiers:", "  fast: [guardrails]") });
		const head = commit(repo, { "src/a.ts": lines("a") });
		const { harness, input, run: first } = await checks(base, head);
		const again = await runChecks(harness, input, context);
		expect(again.identity).toEqual(first.identity);

		const version = vi.spyOn(staticRunner, "staticToolVersion").mockReturnValue("0.0.1");
		const bumped = await runChecks(harness, input, context);
		expect(bumped.identity.policy).not.toBe(first.identity.policy);
		expect(bumped.identity.task).not.toBe(first.identity.task);
		version.mockRestore();

		const host = core.hostFacts();
		vi.spyOn(core, "hostFacts").mockReturnValue({ ...host, caseFolds: !host.caseFolds });
		const moved = await runChecks(harness, input, context);
		expect(moved.identity.policy).not.toBe(first.identity.policy);
		expect(moved.identity.task).not.toBe(first.identity.task);
	});

	it("runs again when Melian's install moves, and attaches to no run on an install it cannot identify", {
		timeout: 60_000,
	}, async () => {
		const base = commit(repo, { "melian.yaml": lines("tiers:", "  fast: [guardrails]") });
		const head = commit(repo, { "src/a.ts": lines("a") });
		const { harness, input, run: first } = await checks(base, head);
		const installed = (digest: string, identified: boolean) =>
			vi
				.spyOn(codeVersion, "melianInstall")
				.mockReturnValue({ digest, identified } as unknown as ReturnType<typeof codeVersion.melianInstall>);

		installed("f".repeat(64), true);
		const moved = await runChecks(harness, input, context);
		expect(moved.identity.policy).not.toBe(first.identity.policy);
		expect(moved.identity.task).not.toBe(first.identity.task);
		expect((await runChecks(harness, input, context)).identity).toEqual(moved.identity);

		installed("f".repeat(64), false);
		const unidentified = await runChecks(harness, input, context);
		const again = await runChecks(harness, input, context);
		expect(again.identity.policy).toBe(unidentified.identity.policy);
		expect(again.identity.task).not.toBe(unidentified.identity.task);
	});

	it("attaches to a mutation run only under the LANG it ran with, and to any other run under any LANG", {
		timeout: 60_000,
	}, async () => {
		const base = commit(repo, { "melian.yaml": lines("tiers:", "  fast: [guardrails]") });
		const head = commit(repo, { "src/a.ts": lines("a") });
		vi.stubEnv("LANG", "en_AU.UTF-8");
		const { harness, input, run: plain } = await checks(base, head);
		vi.stubEnv("LANG", "C.UTF-8");
		expect((await runChecks(harness, input, context)).identity).toEqual(plain.identity);

		// A mutation run takes the revision's authority and retires the plain one, so it is compared with itself alone.
		vi.stubEnv("LANG", "en_AU.UTF-8");
		const mutation = { ...input.config.static.mutation, enabled: true };
		const mutating = { ...input, config: { ...input.config, static: { ...input.config.static, mutation } } };
		const first = await runChecks(harness, mutating, context);
		expect(first.identity.policy).not.toBe(plain.identity.policy);
		expect((await runChecks(harness, mutating, context)).identity).toEqual(first.identity);
		vi.stubEnv("LANG", "C.UTF-8");
		const other = await runChecks(harness, mutating, context);
		expect(other.identity.policy).not.toBe(first.identity.policy);
		expect(other.identity.task).not.toBe(first.identity.task);
		vi.stubEnv("LANG", undefined);
		const none = await runChecks(harness, mutating, context);
		expect(new Set([first.identity.policy, other.identity.policy, none.identity.policy]).size).toBe(3);
		expect(new Set([first.identity.task, other.identity.task, none.identity.task]).size).toBe(3);
	});

	// Issue #281: a run from before Biome and tsc text was withheld stored that text in its findings, so a build that
	// withholds it must not reuse that run. 8921ccb4, the last such build, computed the policy below for this input; it was
	// recorded by running this input through that build's runChecks, never written by hand.
	it("runs again rather than reuse a run from a build that stored Biome and tsc text", async () => {
		const { harness, root } = await open();
		const base = commit(repo, { "a.ts": lines("a") });
		const head = commit(repo, { "a.ts": lines("b") });
		const changeset = await Changeset.resolve(repo, `${base}..${head}`);
		const config = { ...defaultConfig, tiers: { ...defaultConfig.tiers, fast: ["guardrails"] } };
		const run = await runChecks(
			harness,
			{ rootConversationId: root.id, changeset, config, source: { kind: "worktree" }, tier: "fast" },
			context,
		);
		expect(run.identity.policy).toMatch(/^[0-9a-f]{16}$/);
		expect(run.identity.policy).not.toBe("26a1a9e710a3ee76");
	});

	// Issue #312: a run from before Melian asked tsc --showConfig chose tsc's projects by hand, and could read a solution
	// that checks nothing as clean, so a build that asks tsc must not reuse it. aad1d27b, the last such build, computed the
	// policy below for this input; it was recorded by running this input through that build's runChecks.
	it("runs again rather than reuse a run from a build that chose tsc's projects by hand", async () => {
		const { harness, root } = await open();
		const base = commit(repo, { "a.ts": lines("a") });
		const head = commit(repo, { "a.ts": lines("b") });
		const changeset = await Changeset.resolve(repo, `${base}..${head}`);
		const config = { ...defaultConfig, tiers: { ...defaultConfig.tiers, fast: ["guardrails"] } };
		const run = await runChecks(
			harness,
			{ rootConversationId: root.id, changeset, config, source: { kind: "worktree" }, tier: "fast" },
			context,
		);
		expect(run.identity.policy).toMatch(/^[0-9a-f]{16}$/);
		expect(run.identity.policy).not.toBe("f0eb2ebd9fb9b2f2");
	});

	// Codex's review of pull request #436: a working tree's nested policy decides what guardrails find, so a change to it
	// at the same base and head must start a run of its own rather than attach to one made under the old rule.
	it("runs again when a nested melian.yaml in the working tree changes", { timeout: 60_000 }, async () => {
		const base = commit(repo, { "melian.yaml": lines("tiers:", "  fast: [guardrails]") });
		const head = commit(repo, { "pay/dist/a.js": lines("built") });
		const { harness, root } = await open();
		const changeset = await Changeset.resolve(repo, `${base}..${head}`);
		const source: RepositorySource = { kind: "worktree" };
		const run = async () => {
			const { config } = await loadConfig(repo, source, "");
			return runChecks(harness, { rootConversationId: root.id, changeset, config, source, tier: "fast" }, context);
		};
		const before = await run();
		expect(before.records).toEqual([{ name: "guardrails", status: "ran", findings: 0, notes: [] }]);

		writeFileSync(
			join(repo, "pay", "melian.yaml"),
			lines(
				"guardrails:",
				"  forbidden-paths:",
				"    rules:",
				"      out:",
				"        paths: [dist/**]",
				"        message: built",
			),
		);
		const after = await run();
		expect(after.identity.task).not.toBe(before.identity.task);
		expect(after.records).toEqual([{ name: "guardrails", status: "ran", findings: 1, notes: [] }]);
	});

	// A nested melian.yaml at the size limit is keyed by its text, so a repeat attaches; one byte past it cannot be read
	// whole, so no run of it is reused and each repeat runs, and fails, again.
	it("reuses a run under a nested melian.yaml at the size limit and never one past it", {
		timeout: 60_000,
	}, async () => {
		const base = commit(repo, { "melian.yaml": lines("tiers:", "  fast: [guardrails]") });
		const head = commit(repo, { "pay/a.ts": lines("a") });
		const { harness, root } = await open();
		const changeset = await Changeset.resolve(repo, `${base}..${head}`);
		const source: RepositorySource = { kind: "worktree" };
		const config = { ...defaultConfig, tiers: { ...defaultConfig.tiers, fast: ["guardrails"] } };
		const run = () =>
			runChecks(harness, { rootConversationId: root.id, changeset, config, source, tier: "fast" }, context);
		const atLimit = `#${"x".repeat(core.maxConfigBytes - 2)}\n`;

		writeFileSync(join(repo, "pay", "melian.yaml"), atLimit);
		const first = await run();
		expect(first.records).toEqual([{ name: "guardrails", status: "ran", findings: 0, notes: [] }]);
		expect((await run()).identity.task).toBe(first.identity.task);

		writeFileSync(join(repo, "pay", "melian.yaml"), `${atLimit}#`);
		const past = await run();
		expect(past.records).toMatchObject([{ name: "guardrails", status: "failed", reason: "tooLarge" }]);
		expect((await run()).identity.task).not.toBe(past.identity.task);
	});

	// tsc resolves types from the checkout's install, which can drift from the lockfile, as an `npm install` of one
	// package does. Each package manager's record of what it installed keys the run, so a changed record runs it again
	// and the same record reuses it. Each path came from a real install by that manager.
	describe("the checkout's install", () => {
		const fixture = async () => {
			const base = commit(repo, { "melian.yaml": lines("tiers:", "  fast: [guardrails]") });
			const head = commit(repo, { "a.ts": lines("a") });
			const { harness, root } = await open();
			const changeset = await Changeset.resolve(repo, `${base}..${head}`);
			const source: RepositorySource = { kind: "revision", commit: base };
			const config = { ...defaultConfig, tiers: { ...defaultConfig.tiers, fast: ["guardrails"] } };
			return async () =>
				(
					await runChecks(
						harness,
						{ rootConversationId: root.id, changeset, config, source, tier: "fast" },
						context,
					)
				).identity.task;
		};
		const write = (path: string, text: string) => {
			mkdirSync(dirname(join(repo, path)), { recursive: true });
			writeFileSync(join(repo, path), text);
		};

		it.each([
			["npm", "package-lock.json", "node_modules/.package-lock.json"],
			["pnpm", "pnpm-lock.yaml", "node_modules/.pnpm/lock.yaml"],
			["Yarn 1", "yarn.lock", "node_modules/.yarn-integrity"],
			["Yarn 4 with node_modules", "yarn.lock", "node_modules/.yarn-state.yml"],
			["Yarn 4", "yarn.lock", ".yarn/install-state.gz"],
			["Yarn 4 with Plug'n'Play", "yarn.lock", ".pnp.cjs"],
		])(
			"runs again when %s's record of the install changes under the same lockfile",
			{
				timeout: 60_000,
			},
			async (_, lockfile, record) => {
				const run = await fixture();
				write(lockfile, "lock");
				write(record, "@types/node 1");
				const installed = await run();
				expect(await run()).toBe(installed);
				write(record, "@types/node 2");
				expect(await run()).not.toBe(installed);
			},
		);

		// A missing record would read as an unchanged install, so a lockfile whose manager left no record never reuses.
		it.each([["package-lock.json"], ["pnpm-lock.yaml"], ["yarn.lock"]])(
			"never reuses a run beside %s with none of its manager's records",
			{ timeout: 60_000 },
			async (lockfile) => {
				const run = await fixture();
				write(lockfile, "lock");
				const first = await run();
				expect(await run()).not.toBe(first);
			},
		);

		// npm's install is fully recorded, so only the unreadable file, a directory where Yarn's record would be, decides.
		it("never reuses a run whose install record cannot be read", { timeout: 60_000 }, async () => {
			const run = await fixture();
			write("package-lock.json", "lock");
			write("node_modules/.package-lock.json", "@types/node 1");
			mkdirSync(join(repo, "node_modules", ".yarn-integrity"), { recursive: true });
			const first = await run();
			expect(await run()).not.toBe(first);
		});

		// An install no manager recorded cannot be told from another, so it is not the same install twice.
		it("never reuses a run beside a node_modules that no manager recorded", { timeout: 60_000 }, async () => {
			const run = await fixture();
			write("node_modules/@types/node/index.d.ts", "export {};");
			const first = await run();
			expect(await run()).not.toBe(first);
		});

		// Removing the unrecorded node_modules leaves every digest as it was, so the run made beside it must not answer.
		it("never reuses a run made beside an unrecorded node_modules once it is removed", {
			timeout: 60_000,
		}, async () => {
			const run = await fixture();
			write("node_modules/@types/node/index.d.ts", "export {};");
			const unrecorded = await run();
			rmSync(join(repo, "node_modules"), { recursive: true });
			expect(await run()).not.toBe(unrecorded);
		});

		// npm writes its record even when told to write no lockfile, and the record alone identifies the install.
		it("reuses a run beside a node_modules npm recorded without a lockfile", { timeout: 60_000 }, async () => {
			const run = await fixture();
			write("node_modules/.package-lock.json", "@types/node 1");
			const first = await run();
			expect(await run()).toBe(first);
		});

		// Bun writes no record of its install, so its lockfile alone is keyed, and its node_modules reuses as before.
		it("reuses a run beside Bun's lockfile and its node_modules, which have no record to read", {
			timeout: 60_000,
		}, async () => {
			const run = await fixture();
			write("bun.lock", "lock");
			write("node_modules/@types/node/index.d.ts", "export {};");
			const first = await run();
			expect(await run()).toBe(first);
		});
	});

	// A revision's policy is fixed by its commit, so its run is keyed as it was before working-tree policy was: a nested
	// melian.yaml past the size limit at the commit leaves the run reusable.
	it("reuses a revision source's run under a nested melian.yaml past the size limit", {
		timeout: 60_000,
	}, async () => {
		const base = commit(repo, {
			"melian.yaml": lines("tiers:", "  fast: [guardrails]"),
			"pay/melian.yaml": `#${"x".repeat(core.maxConfigBytes)}\n`,
		});
		const head = commit(repo, { "pay/a.ts": lines("a") });
		const { harness, root } = await open();
		const changeset = await Changeset.resolve(repo, `${base}..${head}`);
		const source: RepositorySource = { kind: "revision", commit: base };
		const config = { ...defaultConfig, tiers: { ...defaultConfig.tiers, fast: ["guardrails"] } };
		const run = () =>
			runChecks(harness, { rootConversationId: root.id, changeset, config, source, tier: "fast" }, context);
		const first = await run();
		expect(first.records).toMatchObject([{ name: "guardrails", status: "failed", reason: "tooLarge" }]);
		expect((await run()).identity.task).toBe(first.identity.task);
	});

	// Only a policy file Melian cannot read whole keys a random value; any other failure is a fault, and the run stops.
	it("stops on a failure to read the working tree's policy that is not a configuration error", async () => {
		const base = commit(repo, { "melian.yaml": lines("tiers:", "  fast: [guardrails]") });
		const head = commit(repo, { "pay/a.ts": lines("a") });
		const { harness, root } = await open();
		const changeset = await Changeset.resolve(repo, `${base}..${head}`);
		const config = { ...defaultConfig, tiers: { ...defaultConfig.tiers, fast: ["guardrails"] } };
		const actual = core.configLookup;
		const fault = new TypeError("not a configuration error");
		vi.spyOn(core, "configLookup").mockImplementation((repoRoot, source) =>
			Object.assign(actual(repoRoot, source), { policyText: () => Promise.reject(fault) }),
		);
		await expect(
			runChecks(
				harness,
				{ rootConversationId: root.id, changeset, config, source: { kind: "worktree" }, tier: "fast" },
				context,
			),
		).rejects.toBe(fault);
	});

	it("records a fast and a full run of one head apart", { timeout: 120_000 }, async () => {
		const base = commit(repo, {
			"melian.yaml": lines("tiers:", "  fast: [guardrails]", "  full: [fast, static.biome]"),
		});
		const head = commit(repo, { "src/a.ts": lines("debugger;") });
		const { harness, root, input, run: fast } = await checks(base, head);
		const full = await runChecks(harness, { ...input, tier: "full" }, context);
		expect(Object.keys(await readCheckRecords(harness, root.id, fast.identity, context))).toEqual(["guardrails"]);
		expect(Object.keys(await readCheckRecords(harness, root.id, full.identity, context))).toEqual([
			"guardrails",
			"static.biome",
		]);
		expect(fast.identity).toMatchObject({ head, tier: "fast" });
		expect(full.identity).toMatchObject({ head, tier: "full", policy: fast.identity.policy });
	});

	it("drops a check's earlier findings at the revision when a later run of it fails", {
		timeout: 60_000,
	}, async () => {
		const rule = lines(
			"tiers:",
			"  fast: [guardrails]",
			"guardrails:",
			"  forbidden-paths:",
			"    rules:",
			"      out:",
			"        paths: [dist/**]",
			"        message: built output",
		);
		const base = commit(repo, { "melian.yaml": rule });
		const head = commit(repo, { "dist/a.js": lines("built") });
		const broken = commit(repo, { "melian.yaml": lines(rule, "unknown: key") });
		const { harness, root, input } = await checks(base, head);
		const revision = Revision.key({ base, head });
		expect((await readFindings(harness, root.id, revision, context)).map((finding) => finding.ruleId)).toEqual([
			"guardrail/forbidden-paths",
		]);
		const before = await findingsVersion(harness, root.id, revision, context);
		const failed = await runChecks(harness, { ...input, source: { kind: "revision", commit: broken } }, context);
		expect(failed.records.map((record) => record.status)).toEqual(["failed"]);
		expect(await readFindings(harness, root.id, revision, context)).toEqual([]);
		// A review after the rerun must not attach to an adjudication that read the dropped finding.
		expect(await findingsVersion(harness, root.id, revision, context)).toBeGreaterThan(before);
	});

	it("records checks it does not run, and fails a name that is no check", { timeout: 60_000 }, async () => {
		const base = commit(repo, {
			"melian.yaml": lines("tiers:", "  mine: [guardrails, lens.security, decisions.fast, statik]"),
		});
		const head = commit(repo, { "a.ts": lines("a") });
		const { records } = await checks(base, head, "mine");
		expect(records).toEqual([
			{ name: "guardrails", status: "ran", findings: 0, notes: [] },
			{ name: "lens.security", status: "skipped", reason: "lenses run in the lens step, not as a check task" },
			{ name: "decisions.fast", status: "skipped", reason: "decision-model questions are not built yet" },
			{ name: "statik", status: "failed", reason: "unknownCheck", error: "no check is named statik" },
		]);
	});

	it("fails a static check when the harness has no execution environment", { timeout: 60_000 }, async () => {
		const base = commit(repo, { "melian.yaml": fast });
		const head = commit(repo, { "a.ts": lines("a") });
		const { records } = await checks(base, head, "fast", { env: false });
		expect(
			records.map((record) => [record.name, record.status === "failed" ? record.reason : record.status]),
		).toEqual([
			["guardrails", "ran"],
			["static.biome", "noEnvironment"],
			["static.tsc", "noEnvironment"],
		]);
	});

	it("rejects a tier that does not exist or includes itself", { timeout: 60_000 }, async () => {
		const base = commit(repo, { "melian.yaml": lines("tiers:", "  loop: [again]", "  again: [loop]") });
		const head = commit(repo, { "a.ts": lines("a") });
		for (const [tier, code] of [
			["nope", "unknownTier"],
			["loop", "tierCycle"],
		]) {
			const error = await checks(base, head, tier).then(
				() => undefined,
				(caught: unknown) => caught,
			);
			expect(error).toBeInstanceOf(CheckError);
			expect((error as CheckError).code).toBe(code);
		}
	});
});

describe("runChecks feeding reviewChangeset", () => {
	it("preserves Enola snapshot lineage and coverage IDs through durable checks and verdicts", {
		timeout: 60_000,
	}, async () => {
		const base = commit(repo, {
			"melian.yaml": lines("tiers:", "  fast: [static.enola]", "static:", "  enola:", "    enabled: true"),
			"src/a.ts": "export const a = 1;\n",
		});
		const head = commit(repo, { "src/a.ts": "export const a = 2;\n" });
		const snapshots: EnolaSnapshot[] = [base, head].map((commit, index) => ({
			commit,
			snapshotId: `sha256:${String(index + 1).repeat(64)}`,
			receipt: JSON.stringify({ format_version: 1, snapshot_id: `sha256:${String(index + 1).repeat(64)}` }),
			cacheKey: String(index + 3).repeat(64),
			coverage: { graph: String(index + 5).repeat(64), test: String(index + 7).repeat(64) },
		}));
		const log = normaliseEnolaSarif(
			'{"version":"2.1.0","runs":[{"results":[]}]}',
			{ root: repo, version: "0.0.1" },
			new Set(),
		);
		const runner = vi.spyOn(staticRunner, "runStaticTool").mockResolvedValue({
			status: "ran",
			log,
			baseLog: log,
			notes: [],
			snapshots: structuredClone(snapshots),
		});
		try {
			const { harness, fake, root, input, run } = await checks(base, head);
			const record = { name: "static.enola", status: "ran", version: "0.0.1", findings: 0, notes: [], snapshots };
			expect(runner).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({ tool: "enola", base, commit: head }),
				expect.anything(),
			);
			expect(run.records).toEqual([record]);
			expect(await readCheckRecords(harness, root.id, run.identity, context)).toEqual({ "static.enola": record });
			const { verdict } = await reviewChangeset({
				harness,
				changeset: input.changeset,
				config: input.config,
				policy: input.source,
				lenses: [],
				standards: [],
				models: fake.review,
				tier: "fast",
				checks: run.records,
			});
			expect(verdict.status).toBe("passed");
			expect(verdict.ran).toEqual([record]);
			const stored = await readVerdict(harness, root.id, Revision.key({ base, head }), context);
			expect(stored?.toJSON().ran).toEqual([record]);
		} finally {
			runner.mockRestore();
		}
	});

	it("stores a policy notice for a Packwerk file Enola read that the head changes, beside the guardrails check's own", {
		timeout: 60_000,
	}, async () => {
		const base = commit(repo, {
			"melian.yaml": lines(
				"tiers:",
				"  fast: [guardrails, static.enola]",
				"static:",
				"  enola:",
				"    enabled: true",
			),
			"packwerk.yml": lines('package_paths: ["packs/*"]'),
			"packs/a/package.yml": lines("enforce_dependencies: true"),
			"packs/b/package.yml": lines("enforce_dependencies: true"),
		});
		const head = commit(repo, {
			"packs/a/package.yml": lines("enforce_dependencies: false"),
			"packs/c/package.yml": lines("enforce_dependencies: false"),
		});
		const log = normaliseEnolaSarif(
			'{"version":"2.1.0","runs":[{"results":[]}]}',
			{ root: repo, version: "0.0.1" },
			new Set(),
		);
		vi.spyOn(staticRunner, "runStaticTool").mockResolvedValue({
			status: "ran",
			log,
			baseLog: log,
			notes: [],
			packwerk: ["packs/a/package.yml", "packs/b/package.yml", "packwerk.yml"],
		});
		const { harness, root, run } = await checks(base, head);
		expect(
			run.records.map((record) => [record.name, "findings" in record ? record.findings : record.status]),
		).toEqual([
			["guardrails", 0],
			["static.enola", 1],
		]);
		const findings = await readFindings(harness, root.id, Revision.key({ base, head }), context);
		expect(
			findings.map((finding) => [
				finding.ruleId,
				finding.properties.path,
				finding.properties.severity,
				finding.properties.source,
				finding.message.text,
			]),
		).toEqual([
			[
				"guardrail/policy-change-review",
				"packs/a/package.yml",
				"P2",
				{ check: "static.enola", version: "0.0.1" },
				"Review the change to packs/a/package.yml, which configures Enola's Packwerk check.",
			],
		]);
	});

	it("passes a clean change under the default fast tier and counts a static finding once the head adds one", {
		timeout: 120_000,
	}, async () => {
		const base = commit(repo, { "tsconfig.json": tsconfig, "src/a.ts": lines("export const a: number = 1;") });
		const clean = commit(repo, { "src/b.ts": lines("export const b: number = 2;") });
		const dirty = commit(repo, { "src/c.ts": lines("export const c = (x: number) => x == 1;") });
		const review = async (head: string) => {
			const { harness, fake, input, run } = await checks(base, head);
			expect(input.config.tiers).toEqual(defaultConfig.tiers);
			return reviewChangeset({
				harness,
				changeset: input.changeset,
				config: input.config,
				policy: input.source,
				lenses: [],
				standards: [],
				models: fake.review,
				tier: "fast",
				checks: run.records,
			});
		};

		// The default fast tier names decisions.fast, an allowed skip while no decision provider is configured. The review
		// records it, as it records lenses, in place of the check runner's record.
		const decisions = {
			name: "decisions.fast",
			status: "skipped",
			reason: "no decision provider is configured",
		};
		expect((await review(clean)).verdict).toMatchObject({ status: "passed", blocking: false, notRun: [decisions] });

		const { verdict } = await review(dirty);
		expect(verdict).toMatchObject({ status: "findings", notRun: [decisions] });
		expect(verdict.findings.acknowledge.map((finding) => finding.ruleId)).toEqual([
			"biome/suspicious/noDoubleEquals",
		]);
	});

	it("resolves a change to a nested melian.yaml under the configuration that judged it, not the file's own", {
		timeout: 60_000,
	}, async () => {
		const base = commit(repo, {
			"melian.yaml": lines("tiers:", "  fast: [guardrails]", "resolution:", "  P2: block"),
			"docs/melian.yaml": lines("resolution:", "  P2: silent"),
		});
		const head = commit(repo, { "docs/melian.yaml": lines("resolution:", "  P2: advisory") });
		const { harness, fake, input, run } = await checks(base, head, "fast");

		const { verdict } = await reviewChangeset({
			harness,
			changeset: input.changeset,
			config: input.config,
			policy: input.source,
			lenses: [],
			standards: [],
			models: fake.review,
			tier: "fast",
			checks: run.records,
		});

		expect(verdict).toMatchObject({ status: "findings", blocking: true });
		expect(verdict.findings.block.map((finding) => [finding.ruleId, finding.properties.path])).toEqual([
			["guardrail/policy-change-review", "docs/melian.yaml"],
		]);
	});
});

it.each([false, true])(
	"copies only recorded check sources on rerun, and repeats a run missing one (missing=%s)",
	async (missing) => {
		const base = commit(repo, {
			"melian.yaml": "tiers:\n  fast: [guardrails, static.biome, lens.correctness]\n",
			"a.ts": "export const a = 1;\n",
		});
		const head = commit(repo, { "a.ts": "export const a = 2;\n" });
		let fail = true;
		vi.spyOn(staticRunner, "runStaticTool").mockImplementation(async (request) => {
			expect(request.tool).toBe("biome");
			expect(request.repoRoot).toBe(repo);
			expect(request.commit).toBe(head);
			if (fail) throw new Error("tool failed");
			const log = {
				version: "2.1.0" as const,
				runs: [{ tool: { driver: { name: "biome", version: "test" } }, results: [] }],
			};
			return { status: "ran", log, baseLog: log, notes: [] };
		});
		const { harness, root, input, run } = await checks(base, head);
		expect(run.records.map(({ status }) => status)).toEqual(["ran", "failed", "skipped"]);
		expect(await harness.snapshot(CheckSources, root.id, "undefined", context)).toBeUndefined();
		const before = (await harness.snapshot(CheckSources, root.id, String(run.identity.task), context))!;
		expect(before.tasks.guardrails).toEqual(expect.any(Number));
		if (missing)
			await root.commit(async (tx) => {
				delete (await tx.doc(CheckSources, root.id, String(run.identity.task), null)).tasks.guardrails;
			}, context);
		fail = false;
		const rerun = await runChecks(harness, { ...input, rerunFailed: true }, context);
		expect(rerun.records.map(({ status }) => status)).toEqual(["ran", "ran", "skipped"]);
		const after = (await harness.snapshot(CheckSources, root.id, String(rerun.identity.task), context))!;
		expect(after.tasks.guardrails).toEqual(expect.any(Number));
		expect(after.tasks.guardrails === before.tasks.guardrails).toBe(!missing);
		expect(Object.keys(after.tasks)).toEqual(["guardrails", "static.biome"]);
	},
);
