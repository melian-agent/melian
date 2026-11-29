import { copyFileSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Changeset, type DecisionRequest, defaultConfig, Lens } from "@melian-agent/core";
import {
	checksExtension,
	backgroundContext as context,
	createNodeExecutionEnv,
	createReviewRegistry,
	decisionExtension,
	type Harness,
	openHarness,
	openSqliteStorage,
	ReviewHarness,
	reviewChangeset,
	runChecks,
} from "@melian-agent/pipeline";
import {
	createFakeModels,
	fauxAssistantMessage,
	fauxToolCall,
	scriptConversations,
	scriptVerifier,
	type systemPromptOf,
} from "@melian-agent/pipeline/testing";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { TaskId } from "../src/harness.ts";
import { verifierMarker } from "../src/verification-instructions.ts";
import { gitIn } from "./fixtures/repo.ts";
import { crashFinding } from "./fixtures/review-scenario.ts";

const fixture = (name: string) => new URL(`./fixtures/build-refusal-main/${name}`, import.meta.url);
const recorded = JSON.parse(readFileSync(fixture("recorded.json"), "utf8")) as {
	changeset: string;
	completed: Record<string, { task: number; version: number }>;
	pending: Record<string, { task: number; version: number }>;
};

// The capture's decider, so a decision task ends on its build alone and not on another decider's name.
const decider = {
	name: "capture",
	calibrated: false,
	decide: async (request: DecisionRequest) => ({
		answers: request.questions.map((question) => ({ question: question.id, distribution: { careful: 1 } })),
	}),
};

let scratch: string;
let harness: Harness | undefined;
const fake = createFakeModels({ models: [{ id: "finder" }, { id: "judge" }] });

beforeEach(() => {
	scratch = realpathSync(mkdtempSync(join(tmpdir(), "melian-build-refusal-")));
	copyFileSync(fixture("pending.sqlite"), join(scratch, "pending.sqlite"));
});

afterEach(async () => {
	await harness?.close(context);
	harness = undefined;
	rmSync(scratch, { recursive: true, force: true });
});

const mainVersions = {
	"melian.checks": 4,
	"melian.check": 5,
	"melian.decision": 2,
	"melian.lenses": 8,
	"melian.verification": 5,
	"melian.summarize": 2,
};

it("reads each task at the version main's own code stored it", async () => {
	const storage = await openSqliteStorage(join(scratch, "pending.sqlite"));
	try {
		for (const tasks of [recorded.completed, recorded.pending]) {
			const stored: Record<string, number | undefined> = {};
			for (const [name, { task }] of Object.entries(tasks)) {
				const record = await storage.task(task as TaskId, context);
				expect(record?.kind).toBe(name);
				stored[name] = record?.version;
			}
			expect(stored).toEqual(mainVersions);
		}
	} finally {
		await storage.close(context);
	}
});

it("ends aborted each task main left pending, of every kind that records its build", async () => {
	const registry = createReviewRegistry();
	registry.install(checksExtension);
	registry.install(decisionExtension(decider));
	harness = await openHarness(await openSqliteStorage(join(scratch, "pending.sqlite")), {
		models: fake.models,
		registry,
		env: () => createNodeExecutionEnv(scratch),
		settings: { retry: { enabled: false } },
	});
	const calls = fake.provider.state.callCount;
	harness.resume();
	for (const [name, { task }] of Object.entries(recorded.pending)) {
		const settled = await harness.waitForTask(task as TaskId, context);
		expect({ name, outcome: settled.state.outcome }).toEqual({ name, outcome: { status: "aborted" } });
	}
	expect(fake.provider.state.callCount).toBe(calls);
});

// Pi migrates a task only when it runs, and a completed task never runs again, so its record stays at main's version.
it("asks the lens again on a repeat review of the head main reviewed, reusing nothing from main's completed lens task", async () => {
	const repo = join(scratch, "repo");
	gitIn(scratch, "clone", "--quiet", fileURLToPath(fixture("repo.bundle")), repo);
	gitIn(repo, "branch", "--quiet", "main", "origin/main");
	const changeset = await Changeset.resolve(repo, "main...feature");
	expect(changeset.id).toBe(recorded.changeset);
	const registry = createReviewRegistry();
	registry.install(checksExtension);
	registry.install(decisionExtension(decider));
	harness = await openHarness(await openSqliteStorage(join(scratch, "pending.sqlite")), {
		models: fake.models,
		registry,
		env: () => createNodeExecutionEnv(repo),
		settings: { retry: { enabled: false } },
	});
	const lensTask = recorded.completed["melian.lenses"]!.task as TaskId;
	expect((await harness.getTask(lensTask, context))!.version).toBe(8);
	const root = await harness.root(context, { agent: { model: fake.ref("finder") } });
	const lenses = (
		await Lens.load(repo, { kind: "revision", commit: gitIn(repo, "rev-parse", "main") }, ["src/user.ts"])
	).filter((lens) => lens.name === "correctness");
	const finder = fake.ref("finder");
	const judge = fake.ref("judge");
	const route = { model: `${finder.provider}/${finder.modelId}` };
	const config = {
		...defaultConfig,
		tiers: { ...defaultConfig.tiers, fast: ["guardrails", "decisions.fast"], full: ["fast", "lens.correctness"] },
		stages: { "pull-request": "full" },
		models: { light: route, medium: route, heavy: route, verifier: { model: `${judge.provider}/${judge.modelId}` } },
	};
	const checks = await runChecks(
		harness,
		{
			rootConversationId: root.id,
			changeset,
			config,
			source: { kind: "revision", commit: changeset.revision.base },
			tier: "fast",
		},
		context,
	);
	const requests = scriptConversations(fake, [
		{
			match: lenses[0]!.instructions,
			replies: [
				fauxAssistantMessage(fauxToolCall("report_finding", { ...crashFinding, rule: lenses[0]!.rules[0]!.id }), {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage("Done."),
			],
		},
		{
			match: verifierMarker,
			replies: Array.from(
				{ length: 6 },
				() => (messages: Parameters<typeof systemPromptOf>[0]) => scriptVerifier(messages),
			),
		},
	]);
	const reviewed = await reviewChangeset({
		harness,
		checks: checks.records,
		changeset,
		lenses,
		standards: [],
		models: fake.review,
		config,
		decider,
	});
	expect(requests[lenses[0]!.instructions]).toHaveLength(2);
	expect(reviewed.findings).toHaveLength(1);
	expect((await harness.getTask(lensTask, context))!.state).toMatchObject({
		status: "terminal",
		outcome: { status: "completed" },
	});
});

it("unlocks no provider for a model task main left pending", async () => {
	const reopened = await ReviewHarness.open(await openSqliteStorage(join(scratch, "pending.sqlite")), fake.review, {
		retry: false,
		decider,
	});
	harness = reopened.harness;
	expect(await reopened.resumedProviders(context)).toEqual([]);
	expect(await reopened.resumesModels(context)).toBe(false);
});
