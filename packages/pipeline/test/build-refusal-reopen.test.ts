import { copyFileSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DecisionRequest } from "@melian-agent/core";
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
} from "@melian-agent/pipeline";
import { createFakeModels } from "@melian-agent/pipeline/testing";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { TaskId } from "../src/harness.ts";

const fixture = (name: string) => new URL(`./fixtures/build-refusal-main/${name}`, import.meta.url);
const recorded = JSON.parse(readFileSync(fixture("recorded.json"), "utf8")) as {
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

it("ends aborted each task main left pending, of every kind that records its build", async () => {
	expect(Object.fromEntries(Object.entries(recorded.pending).map(([name, { version }]) => [name, version]))).toEqual({
		"melian.checks": 4,
		"melian.check": 5,
		"melian.decision": 2,
		"melian.lenses": 7,
		"melian.verification": 5,
		"melian.summarize": 2,
	});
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

it("unlocks no provider for a model task main left pending", async () => {
	const reopened = await ReviewHarness.open(await openSqliteStorage(join(scratch, "pending.sqlite")), fake.review, {
		retry: false,
		decider,
	});
	harness = reopened.harness;
	expect(await reopened.resumedProviders(context)).toEqual([]);
	expect(await reopened.resumesModels(context)).toBe(false);
});
