import { copyFileSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Walkthrough } from "@melian-agent/core";
import { afterEach, expect, it } from "vitest";
import { type StoredVerdictState, VerdictDocument } from "../src/adjudication.ts";
import {
	type ConversationId,
	backgroundContext as context,
	createRegistry,
	defineDoc,
	openHarness,
	openSqliteStorage,
} from "../src/harness.ts";
import { createReviewRegistry } from "../src/review.ts";
import { publishedWalkthrough } from "../src/summarize.ts";
import { createFakeModels } from "../src/testing.ts";

// Each stored its walkthrough by the light route that wrote it; its README says how it was recorded.
const fixtures = [
	{ version: 15, directory: "verdicts-v15-main" },
	// Pull request #536's branch until it merges; then one recorded from main replaces it.
	{ version: 16, directory: "verdicts-v16-pr-536" },
];

let directory: string | undefined;
afterEach(() => {
	if (directory !== undefined) rmSync(directory, { recursive: true, force: true });
	directory = undefined;
});

it.each(fixtures)(
	"moves a version-$version document's walkthroughs aside, still publishes its walkthrough, and a version-$version reader refuses it once this build writes it",
	async ({ version, directory: name }) => {
		const fixture = new URL(`./fixtures/${name}/`, import.meta.url);
		const recorded = JSON.parse(readFileSync(new URL("recorded.json", fixture), "utf8")) as {
			revision: string;
			root: number;
			document: StoredVerdictState & { routedWalkthroughs: Record<string, Record<string, Walkthrough>> };
		};
		const older = defineDoc<StoredVerdictState>({
			kind: "melian.verdicts",
			version,
			scope: "conversation",
			history: "rewindable",
			fork: "asOf",
			initial: () => ({ verdicts: {} }),
		});
		directory = realpathSync(mkdtempSync(join(tmpdir(), "melian-verdicts-v17-")));
		const file = join(directory, "state.sqlite");
		copyFileSync(new URL("previous.sqlite", fixture), file);
		const fake = createFakeModels({ models: [{ id: "scripted" }] });
		const root = recorded.root as ConversationId;
		const { routedWalkthroughs, ...rest } = recorded.document;

		const current = await openHarness(await openSqliteStorage(file), {
			models: fake.models,
			registry: createReviewRegistry(),
		});
		try {
			const reopened = await current.snapshot(VerdictDocument, root, context);
			expect(reopened).toEqual({ ...rest, slotWalkthroughs: routedWalkthroughs });
			expect(publishedWalkthrough(reopened, recorded.revision)?.summary).toBe(`Written by version ${version}.`);
			await (await current.root(context)).commit(async (tx) => {
				(await tx.doc(VerdictDocument, root)).routedWalkthroughs = {
					[recorded.revision]: {
						key: { walkthrough: { summary: "Written by this build.", files: [] }, by: "faux/scripted@" },
					},
				};
			}, context);
		} finally {
			await current.close(context);
		}

		const reader = await openHarness(await openSqliteStorage(file), {
			models: fake.models,
			registry: createRegistry(),
		});
		try {
			await expect(reader.snapshot(older, root, context)).rejects.toThrow(/newer version/);
		} finally {
			await reader.close(context);
		}
	},
);
