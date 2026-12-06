import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	type ConversationId,
	backgroundContext as context,
	createRegistry,
	defineDoc,
	defineTask,
	type JsonObject,
	openHarness,
	openSqliteStorage,
	type TaskId,
} from "../src/harness.ts";
import { LensDocument } from "../src/lens-tools.ts";
import { createReviewRegistry } from "../src/review.ts";
import { createFakeModels } from "../src/testing.ts";

// A store main wrote before a probing environment could name pinned tools: lens task version 10, lens document version
// 1 and probe-rerun task version 1, each holding an environment with no `tools`.
const fixture = join(import.meta.dirname, "fixtures", "probe-tools-previous");
const recorded = JSON.parse(readFileSync(join(fixture, "recorded.json"), "utf8")) as {
	lensTask: { id: number; version: number; environments: JsonObject[]; result: Record<string, { prober: number }> };
	reruns: { id: number; version: number; environments: JsonObject[] };
};

let directory: string;

beforeEach(() => {
	directory = mkdtempSync(join(tmpdir(), "melian-probe-tools-reopen-"));
	copyFileSync(join(fixture, "state.sqlite"), join(directory, "state.sqlite"));
});

afterEach(() => {
	rmSync(directory, { recursive: true, force: true });
});

const older = (name: string, version: number) =>
	defineTask<JsonObject, { phase: string } & JsonObject, null>({
		name,
		version,
		initial: () => ({ phase: name === "melian.lenses" ? "spawn" : "run" }),
		abort: async () => {
			throw new Error("an older build must not abort this task");
		},
		phases: {
			spawn: async () => {
				throw new Error("an older build must not run this task");
			},
			run: async () => {
				throw new Error("an older build must not run this task");
			},
		},
	});

const reviewHarness = async () =>
	openHarness(await openSqliteStorage(join(directory, "state.sqlite")), {
		models: createFakeModels().models,
		registry: createReviewRegistry(),
		settings: { retry: { enabled: false } },
	});

describe("a store main wrote before probes could run pinned tools", () => {
	// A later version may add an optional field; the version-1 to 2 migration must carry fields it does not know.
	it("reads a version-1 lens document whole, fields this build does not know included", async () => {
		const version1 = defineDoc<JsonObject>({
			kind: LensDocument.definition.kind,
			version: 1,
			scope: "conversation",
			history: "latest",
			fork: "current",
			initial: () => ({}),
		});
		const written = {
			lens: { role: "prober", probing: recorded.lensTask.environments[0]!, unknownLater: ["kept"] },
			spend: { unknownLater: { kept: true } },
			unknownLater: "kept",
		};
		const path = join(directory, "version-1.sqlite");
		const stored = await openHarness(await openSqliteStorage(path), {
			models: createFakeModels().models,
			registry: createRegistry(),
		});
		const root = await stored.root(context);
		await root.commit(
			async (tx) => Object.assign(await tx.doc(version1, root.id), structuredClone(written)),
			context,
		);
		await stored.close(context);
		const harness = await openHarness(await openSqliteStorage(path), {
			models: createFakeModels().models,
			registry: createReviewRegistry(),
		});
		try {
			expect(await harness.snapshot(LensDocument, (await harness.root(context)).id, context)).toEqual(written);
		} finally {
			await harness.close(context);
		}
	});

	it("reads each environment main wrote, naming no tools, through the current definitions", async () => {
		expect([recorded.lensTask.version, recorded.reruns.version]).toEqual([10, 1]);
		for (const environment of [...recorded.lensTask.environments, ...recorded.reruns.environments])
			expect(environment).not.toHaveProperty("tools");
		const harness = await reviewHarness();
		try {
			const lensTask = (await harness.getTask(recorded.lensTask.id as TaskId, context))!;
			const lenses = (lensTask.input as { lenses: { probe?: { environment: JsonObject } }[] }).lenses;
			expect(lenses.map((lens) => lens.probe?.environment)).toEqual(recorded.lensTask.environments);
			const [run] = Object.values(recorded.lensTask.result);
			const prober = await harness.snapshot(LensDocument, run!.prober as ConversationId, context);
			expect(prober?.lens).toMatchObject({ role: "prober", probing: recorded.lensTask.environments[0] });
			const reruns = (await harness.getTask(recorded.reruns.id as TaskId, context))!;
			const probes = (reruns.input as { probes: { environment: JsonObject }[] }).probes;
			expect(probes.map((probe) => probe.environment)).toEqual(recorded.reruns.environments);
		} finally {
			await harness.close(context);
		}
	});

	// The lens task ends aborted, since another build created it; the reruns task stops, since the stored reruns name
	// main's task as the revision's owner.
	it.each([
		["melian.lenses", 10, 11, "lensTask", { status: "aborted" }],
		["melian.probe-reruns", 1, 2, "reruns", { status: "completed", result: {} }],
	] as const)(
		"migrates a live %s task main created from version %i to %i with its input intact",
		async (name, from, to, key, outcome) => {
			const stored = await openHarness(await openSqliteStorage(join(directory, "state.sqlite")), {
				models: createFakeModels().models,
				registry: createRegistry(),
			});
			let id: TaskId;
			let input: JsonObject;
			try {
				input = (await stored.getTask(recorded[key].id as TaskId, context))!.input as JsonObject;
				const root = await stored.root(context);
				id = await root.commit(
					(tx) => tx.createTask(older(name, from), input, { ownership: { kind: "conversation" } }),
					context,
				);
			} finally {
				await stored.close(context);
			}
			const harness = await reviewHarness();
			try {
				harness.resume();
				await harness.waitForTask(id, context);
				const task = (await harness.getTask(id, context))!;
				expect(task).toMatchObject({ version: to, input, state: { status: "terminal", outcome } });
			} finally {
				await harness.close(context);
			}
		},
	);
});
