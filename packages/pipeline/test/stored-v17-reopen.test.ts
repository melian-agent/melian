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
type Recorded = { root: number; version: number; value: JsonObject };
const fixture = (name: string) => new URL(`./fixtures/${name}/`, import.meta.url);
const read = (name: string) => JSON.parse(readFileSync(new URL("recorded.json", fixture(name)), "utf8"));
const stored = read("stored-main-v17") as {
	root: number;
	documents: Record<"verdicts" | "rounds" | "published", { version: number; value: JsonObject }>;
};
const of = (name: "verdicts" | "rounds" | "published"): Recorded => ({ root: stored.root, ...stored.documents[name] });

// How a case reads its document with this build, rewrites it, and reads it with main's version.
type Access = {
	read: (harness: Harness, root: ConversationId) => Promise<unknown>;
	write: (harness: Harness, root: ConversationId) => Promise<void>;
	older: (harness: Harness, root: ConversationId, version: number) => Promise<unknown>;
};
const initial = () => ({});
const verdicts: Access = {
	read: (harness, root) => harness.snapshot(VerdictDocument, root, context),
	write: async (harness, root) =>
		(await harness.root(context)).commit(async (tx) => {
			await tx.doc(VerdictDocument, root);
		}, context),
	older: (harness, root, version) =>
		harness.snapshot(
			defineDoc<JsonObject>({
				kind: VerdictDocument.definition.kind,
				version,
				scope: "conversation",
				history: "rewindable",
				fork: "asOf",
				initial,
			}),
			root,
			context,
		),
};
const latest = (document: typeof RoundsDocument | typeof PublishedDocument): Access => ({
	read: (harness, root) =>
		document === RoundsDocument
			? harness.snapshot(RoundsDocument, root, context)
			: harness.snapshot(PublishedDocument, root, context),
	write: async (harness, root) =>
		(await harness.root(context)).commit(async (tx) => {
			if (document === RoundsDocument) await tx.doc(RoundsDocument, root);
			else await tx.doc(PublishedDocument, root);
		}, context),
	older: (harness, root, version) =>
		harness.snapshot(
			defineDoc<JsonObject>({
				kind: document.definition.kind,
				version,
				scope: "conversation",
				history: "latest",
				fork: "current",
				initial,
			}),
			root,
			context,
		),
});

const documents = [
	{ name: "verdicts", fixture: "stored-main-v17", recorded: of("verdicts"), access: verdicts },
	{ name: "rounds", fixture: "stored-main-v17", recorded: of("rounds"), access: latest(RoundsDocument) },
	{ name: "published", fixture: "stored-main-v17", recorded: of("published"), access: latest(PublishedDocument) },
	{
		name: "verdicts, with a walkthrough,",
		fixture: "stored-main-v17-walkthrough",
		recorded: read("stored-main-v17-walkthrough") as Recorded,
		access: verdicts,
	},
];

let directory: string | undefined;
afterEach(() => {
	if (directory !== undefined) rmSync(directory, { recursive: true, force: true });
	directory = undefined;
});

it.each(documents)(
	"reopens main's $name document unchanged, and main's version of it refuses what this build writes",
	async ({ fixture: from, recorded, access }) => {
		const { version, value } = recorded;
		directory = realpathSync(mkdtempSync(join(tmpdir(), "melian-v17-")));
		const file = join(directory, "state.sqlite");
		copyFileSync(new URL("state.sqlite", fixture(from)), file);
		const fake = createFakeModels();
		const root = recorded.root as ConversationId;
		const open = async () =>
			openHarness(await openSqliteStorage(file), { models: fake.models, registry: createRegistry() }, context);
		const harnesses: Harness[] = [];
		try {
			const current = await open();
			harnesses.push(current);
			expect(await access.read(current, root)).toEqual(value);
			await access.write(current, root);
			await expect(access.older(current, root, version)).rejects.toThrow(
				`newer version ${version + 1} than ${version}`,
			);
			await current.close(context);
			harnesses.pop();
			const again = await open();
			harnesses.push(again);
			expect(await access.read(again, root)).toEqual(value);
		} finally {
			for (const harness of harnesses) await harness.close(context);
		}
	},
);
