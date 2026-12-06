import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Finding } from "@melian-agent/core";
import {
	backgroundContext as context,
	createRegistry,
	defineDoc,
	type Harness,
	type JsonObject,
	openHarness,
	openSqliteStorage,
	readFindings,
	upsertFinding,
} from "@melian-agent/pipeline";
import { createFakeModels } from "@melian-agent/pipeline/testing";
import { afterEach, beforeEach, expect, it } from "vitest";
import { FindingsDocument } from "../src/findings.ts";
import recorded from "./fixtures/findings-v13-previous/findings.json" with { type: "json" };

let directory: string;
let opened: Harness[];

beforeEach(() => {
	directory = realpathSync(mkdtempSync(join(tmpdir(), "melian-findings-v13-")));
	opened = [];
});

afterEach(async () => {
	await Promise.all(opened.map((harness) => harness.close(context)));
	rmSync(directory, { recursive: true, force: true });
});

async function open() {
	const fake = createFakeModels();
	const harness = await openHarness(await openSqliteStorage(join(directory, "state.sqlite")), {
		models: fake.models,
		registry: createRegistry(),
	});
	opened.push(harness);
	return { harness, root: await harness.root(context, { agent: { model: fake.ref() } }) };
}

// The findings document as a version 13 Melian defines it, which reads only a probing run's own source.
const previous = defineDoc<JsonObject>({
	kind: "melian.findings",
	version: 13,
	scope: "conversation",
	history: "rewindable",
	fork: "asOf",
	initial: () => ({}),
});

it("reopens a version 13 document unchanged", async () => {
	const first = await open();
	await first.root.commit(async (tx) => {
		Object.assign(await tx.doc(previous, first.root.id), recorded);
	}, context);
	const rootId = first.root.id;
	await first.harness.close(context);
	opened = [];
	const { harness } = await open();
	expect(await harness.snapshot(FindingsDocument, rootId, context)).toEqual(recorded);
	const [finding] = await readFindings(harness, rootId, "rev1", context);
	expect(finding!.properties).toMatchObject({ id: "edf68f9185d238db", severity: "P1" });
});

it("is refused by a version 13 Melian once it may hold a planner's sighting", async () => {
	const first = await open();
	const planner = Finding.create({
		rule: "melian/path-traversal",
		message: "A head-controlled path leaves the checkout.",
		file: "src/a.ts",
		startLine: 3,
		snippet: "readFileSync(join(root, name));",
		occurrence: 0,
		cause: "introduced",
		severity: "P1",
		explanation: {
			what: "A path leaves the checkout.",
			whyHere: "The change joins a head-controlled name.",
			whatToDo: "Resolve and check it.",
		},
		source: { check: "lens.trust-boundary", version: "1a2b3c4d5e6f@deep@planner" },
	});
	await first.root.commit((tx) => upsertFinding(tx, first.root.id, planner, "rev1"), context);
	const rootId = first.root.id;
	await first.harness.close(context);
	opened = [];
	const { harness } = await open();
	await expect(harness.snapshot(previous, rootId, context)).rejects.toThrow(/newer version 14 than 13/);
});
