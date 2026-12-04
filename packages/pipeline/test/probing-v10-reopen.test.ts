import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	backgroundContext as context,
	openReviewHarness,
	openSqliteStorage,
	type ReviewHarness,
} from "@melian-agent/pipeline";
import { createFakeModels } from "@melian-agent/pipeline/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { TaskId } from "../src/harness.ts";
import { probingNote } from "../src/review.ts";

// A store main wrote at version 10 of the lens task, before a probing outcome could count findings no probe backs.
const fixture = join(import.meta.dirname, "fixtures", "probing-v10");
const recorded = JSON.parse(readFileSync(join(fixture, "recorded.json"), "utf8")) as {
	lensTask: { id: number; version: number };
	record: { status: string; reason: string };
};

let directory: string;
let harness: ReviewHarness | undefined;

beforeEach(() => {
	directory = mkdtempSync(join(tmpdir(), "melian-probing-v10-"));
	copyFileSync(join(fixture, "state.sqlite"), join(directory, "state.sqlite"));
});

afterEach(async () => {
	await harness?.close();
	harness = undefined;
	rmSync(directory, { recursive: true, force: true });
});

describe("a probing outcome main wrote at version 10 of the lens task", () => {
	it("reads as a plan recorded with every finding on a probe, and gives the note main wrote", async () => {
		const storage = await openSqliteStorage(join(directory, "state.sqlite"));
		harness = await openReviewHarness(storage, createFakeModels().review, { retry: false });
		const task = (await harness.harness.getTask(recorded.lensTask.id as TaskId, context))!;
		expect([recorded.lensTask.version, task.version]).toEqual([10, 10]);
		const state = task.state as {
			outcome: { result: Record<string, { probing: Parameters<typeof probingNote>[0] }> };
		};
		const [probing] = Object.values(state.outcome.result).map((each) => each.probing);
		expect(probing).not.toHaveProperty("unprobed");
		expect(probing).not.toHaveProperty("unplanned");
		expect(recorded.record.status).toBe("ran");
		expect(probingNote(probing!)).toBe(recorded.record.reason);
	});
});
