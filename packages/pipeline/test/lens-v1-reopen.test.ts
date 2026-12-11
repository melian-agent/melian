import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	backgroundContext as context,
	openReviewHarness,
	openSqliteStorage,
	type ReviewHarness,
	reachedWhole,
	TelemetryReader,
} from "@melian-agent/pipeline";
import { createFakeModels } from "@melian-agent/pipeline/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ConversationId } from "../src/harness.ts";
import { LensDocument } from "../src/lens-tools.ts";

// A store main wrote at version 1 of the lens document, before read_diff, when a lens's prompt quoted the diff.
const fixture = join(import.meta.dirname, "fixtures", "lens-v1");
const recorded = JSON.parse(readFileSync(join(fixture, "recorded.json"), "utf8")) as {
	revision: string;
	conversation: number;
	document: Record<string, unknown>;
	stage: { shown: string[] };
};

let directory: string;
let harness: ReviewHarness | undefined;

beforeEach(() => {
	directory = mkdtempSync(join(tmpdir(), "melian-lens-v1-"));
	copyFileSync(join(fixture, "state.sqlite"), join(directory, "state.sqlite"));
});

afterEach(async () => {
	await harness?.close();
	harness = undefined;
	rmSync(directory, { recursive: true, force: true });
});

describe("a lens document main wrote at version 1", () => {
	it("reads as main wrote it, with no record of a diff read", async () => {
		const storage = await openSqliteStorage(join(directory, "state.sqlite"));
		harness = await openReviewHarness(storage, createFakeModels().review, { retry: false });

		const document = await harness.harness.snapshot(LensDocument, recorded.conversation as ConversationId, context);

		expect(document).toEqual(recorded.document);
		expect(document).not.toHaveProperty("diffRead");
	});

	it("counts the files main's prompt carried whole as reached, and records no read_diff", async () => {
		const storage = await openSqliteStorage(join(directory, "state.sqlite"));

		const stage = (await TelemetryReader.open(storage).read(recorded.revision)).stages.find(
			(each) => each.conversation === recorded.conversation,
		)!;
		await storage.close(context);

		expect(recorded.stage.shown).toEqual(["src/b.ts", "src/d.ts"]);
		expect(stage).toMatchObject({ name: "melian.lens", shown: recorded.stage.shown });
		expect(stage).not.toHaveProperty("diffRead");
		expect(stage).not.toHaveProperty("diffReads");
		expect(reachedWhole(stage, "src/b.ts")).toBe(true);
		expect(reachedWhole(stage, "src/d.ts")).toBe(true);
		expect(reachedWhole(stage, "src/seed.ts")).toBe(false);
	});
});
