import { copyFileSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { VerdictDocument } from "../src/adjudication.ts";
import {
	type ConversationId,
	backgroundContext as context,
	createRegistry,
	defineDoc,
	type Harness,
	type JsonObject,
	openHarness,
	openSqliteStorage,
} from "../src/harness.ts";
import { PublishedDocument } from "../src/publish.ts";
import { RoundsDocument } from "../src/rounds.ts";
import { createFakeModels } from "../src/testing.ts";

// Each document embeds findings, whose dismissal can now hold a kind and mitigating files. Main's strict finding schema
// refuses both, so a build of main must refuse the document by its version before it reads a finding.
const fixture = new URL("./fixtures/stored-main-v17/", import.meta.url);
const recorded = JSON.parse(readFileSync(new URL("recorded.json", fixture), "utf8")) as {
	root: string;
	documents: Record<"verdicts" | "rounds" | "published", { version: number; value: JsonObject }>;
};

const documents = [
	{ name: "verdicts", document: VerdictDocument, history: "rewindable", fork: "asOf" },
	{ name: "rounds", document: RoundsDocument, history: "latest", fork: "current" },
	{ name: "published", document: PublishedDocument, history: "latest", fork: "current" },
] as const;

let directory: string | undefined;
afterEach(() => {
	if (directory !== undefined) rmSync(directory, { recursive: true, force: true });
	directory = undefined;
});

it.each(documents)(
	"reopens main's $name document unchanged, and main's version of it refuses what this build writes",
	async ({ name, document, history, fork }) => {
		const { version, value } = recorded.documents[name];
		const older = defineDoc<JsonObject>({
			kind: document.definition.kind,
			version,
			scope: "conversation",
			history,
			fork,
			initial: () => ({}),
		});
		directory = realpathSync(mkdtempSync(join(tmpdir(), `melian-${name}-v17-`)));
		const file = join(directory, "state.sqlite");
		copyFileSync(new URL("state.sqlite", fixture), file);
		const fake = createFakeModels();
		const root = recorded.root as ConversationId;
		const open = async () =>
			openHarness(await openSqliteStorage(file), { models: fake.models, registry: createRegistry() }, context);
		const harnesses: Harness[] = [];
		try {
			const current = await open();
			harnesses.push(current);
			expect(await current.snapshot(document, root, context)).toEqual(value);
			await (await current.root(context)).commit(async (tx) => {
				await tx.doc(document, root);
			}, context);
			await expect(current.snapshot(older, root, context)).rejects.toThrow(
				`newer version ${version + 1} than ${version}`,
			);
			await current.close(context);
			harnesses.pop();
			const again = await open();
			harnesses.push(again);
			expect(await again.snapshot(document, root, context)).toEqual(value);
		} finally {
			for (const harness of harnesses) await harness.close(context);
		}
	},
);
