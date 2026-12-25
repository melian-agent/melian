import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	backgroundContext as context,
	createReviewRegistry,
	defineDoc,
	type Harness,
	OwedRead,
	openHarness,
	openSqliteStorage,
} from "@melian-agent/pipeline";
import { createFakeModels } from "@melian-agent/pipeline/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// The store commit a review with --owed-from read first is working state: kept until the review decides, read back by a
// resume through storage alone, before any harness is open.

const fake = createFakeModels();
let directory: string;
let path: string;

beforeEach(() => {
	directory = mkdtempSync(join(tmpdir(), "melian-owed-read-"));
	path = join(directory, "store.sqlite");
});

afterEach(() => {
	rmSync(directory, { recursive: true, force: true });
});

// Runs `work` with a harness over the store, then closes it, as one `melian review` process does.
async function withHarness(work: (harness: Harness) => Promise<void>) {
	const harness = await openHarness(await openSqliteStorage(path), {
		models: fake.models,
		registry: createReviewRegistry(),
	});
	try {
		await harness.root(context, { agent: { model: fake.ref() } });
		await work(harness);
	} finally {
		await harness.close(context);
	}
}

async function kept(revision: string) {
	const storage = await openSqliteStorage(path);
	try {
		return await OwedRead.kept(storage, revision);
	} finally {
		await storage.close(context);
	}
}

describe("OwedRead", () => {
	it("reads back after a reopen the commit each revision's review kept, and nothing for another", async () => {
		await withHarness(async (harness) => {
			await OwedRead.of(harness, "b..h").record("c".repeat(40));
			await OwedRead.of(harness, "b..other").record("d".repeat(40));
		});

		expect(await kept("b..h")).toBe("c".repeat(40));
		expect(await kept("b..other")).toBe("d".repeat(40));
		expect(await kept("b..none")).toBeUndefined();
	});

	it("reads nothing from a store no review kept a commit in", async () => {
		await withHarness(async () => {});

		expect(await kept("b..h")).toBeUndefined();
	});

	it("drops one revision's commit once its review decided, and keeps another's", async () => {
		await withHarness(async (harness) => {
			await OwedRead.of(harness, "b..h").record("c".repeat(40));
			await OwedRead.of(harness, "b..other").record("d".repeat(40));
			await OwedRead.of(harness, "b..h").clear();
		});

		expect(await kept("b..h")).toBeUndefined();
		expect(await kept("b..other")).toBe("d".repeat(40));
	});

	it("refuses a document a later Melian wrote, rather than misread it", async () => {
		const later = defineDoc<{ reads: Record<string, string> }>({
			kind: "melian.owed-read",
			version: 2,
			scope: "conversation",
			history: "latest",
			fork: "current",
			initial: () => ({ reads: {} }),
		});
		await withHarness(async (harness) => {
			const root = await harness.root(context);
			await root.commit(async (tx) => {
				(await tx.doc(later, root.id)).reads = { "b..h": "c".repeat(40) };
			}, context);
		});

		await expect(kept("b..h")).rejects.toThrow("melian.owed-read has version 2, which this Melian cannot read");
	});

	it("clears a revision on a store no review kept a commit in", async () => {
		await withHarness(async (harness) => {
			await OwedRead.of(harness, "b..h").clear();
		});

		expect(await kept("b..h")).toBeUndefined();
	});

	it("reads nothing when storage finds the document but no longer holds its value", async () => {
		const storage = {
			findDocument: async () => ({ id: "document" }),
			document: async () => undefined,
		} as unknown as Parameters<typeof OwedRead.kept>[0];

		expect(await OwedRead.kept(storage, "b..h")).toBeUndefined();
	});
});
