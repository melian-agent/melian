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
import { afterEach, beforeEach, expect, it } from "vitest";
import { DiffReads, type StoredDiffRead } from "../src/diff-reads.ts";
import type { ConversationId } from "../src/harness.ts";
import { LensDocument } from "../src/lens-tools.ts";

const fixture = join(import.meta.dirname, "fixtures", "lens-v3");
const recorded = JSON.parse(readFileSync(join(fixture, "recorded.json"), "utf8")) as {
	conversation: number;
	diffRead: StoredDiffRead[];
	told: object;
};

let directory: string;
let harness: ReviewHarness | undefined;

beforeEach(() => {
	directory = mkdtempSync(join(tmpdir(), "melian-lens-v3-"));
	copyFileSync(join(fixture, "state.sqlite"), join(directory, "state.sqlite"));
});

afterEach(async () => {
	await harness?.close();
	harness = undefined;
	rmSync(directory, { recursive: true, force: true });
});

it("reads a lens document main wrote at version 3 as one that read whole diffs", async () => {
	const storage = await openSqliteStorage(join(directory, "state.sqlite"));
	harness = await openReviewHarness(storage, createFakeModels().review, { retry: false });

	const document = await harness.harness.snapshot(LensDocument, recorded.conversation as ConversationId, context);

	expect(document?.diffRead).toEqual(recorded.diffRead);
	expect(document?.told).toEqual(recorded.told);
	expect(document?.lens).not.toHaveProperty("news");
	const reads = DiffReads.of(structuredClone(document!.diffRead!));
	expect(reads.whole()).toEqual([{ path: "src/a.ts" }]);
	expect(reads.news()).toEqual([]);
});

it("writes its own at version 4, which an older Melian refuses rather than read new lines as a whole diff", () => {
	expect(LensDocument.definition.version).toBe(4);
});
