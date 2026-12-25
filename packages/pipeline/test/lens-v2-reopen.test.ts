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
import type { ConversationId } from "../src/harness.ts";
import { LensDocument } from "../src/lens-tools.ts";

// A store main wrote at version 2 of the lens document, before it marked which reports answered an attack.
const fixture = join(import.meta.dirname, "fixtures", "lens-v2");
const recorded = JSON.parse(readFileSync(join(fixture, "recorded.json"), "utf8")) as {
	prober: number;
	spend: { calls: number[]; reports: Record<string, number[]> };
};

let directory: string;
let harness: ReviewHarness | undefined;

beforeEach(() => {
	directory = mkdtempSync(join(tmpdir(), "melian-lens-v2-"));
	copyFileSync(join(fixture, "state.sqlite"), join(directory, "state.sqlite"));
});

afterEach(async () => {
	await harness?.close();
	harness = undefined;
	rmSync(directory, { recursive: true, force: true });
});

describe("a lens document main wrote at version 2", () => {
	it("reads as main wrote it, its five answering reports unmarked", async () => {
		const storage = await openSqliteStorage(join(directory, "state.sqlite"));
		harness = await openReviewHarness(storage, createFakeModels().review, { retry: false });

		const document = await harness.harness.snapshot(LensDocument, recorded.prober as ConversationId, context);

		expect(document?.lens?.role).toBe("prober");
		expect(Object.values(recorded.spend.reports).map((tasks) => tasks.length)).toEqual([5]);
		expect(document?.spend).toEqual(recorded.spend);
	});
});
