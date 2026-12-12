import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	backgroundContext as context,
	createRegistry,
	defineDoc,
	type Harness,
	type JsonObject,
	openHarness,
	openSqliteStorage,
	readFindings,
} from "@melian-agent/pipeline";
import { createFakeModels } from "@melian-agent/pipeline/testing";
import { afterEach, beforeEach, expect, it } from "vitest";
import { dismissFinding, FindingsDocument } from "../src/findings.ts";
import linked from "./fixtures/findings-v14-links/findings.json" with { type: "json" };
import recorded from "./fixtures/findings-v14-previous/findings.json" with { type: "json" };

let directory: string;
let opened: Harness[];

beforeEach(() => {
	directory = realpathSync(mkdtempSync(join(tmpdir(), "melian-findings-v14-")));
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

// The findings document as a version 14 Melian defines it, which keeps no dismissal's kind or entries.
const previous = defineDoc<JsonObject>({
	kind: "melian.findings",
	version: 14,
	scope: "conversation",
	history: "rewindable",
	fork: "asOf",
	initial: () => ({}),
});

const entries = (path: string) => ({ path, base: null, head: { mode: "100644", oid: "a".repeat(40) } });

it("reopens a version 14 document unchanged, its dismissal with no kind", async () => {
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
	expect(finding!.properties.dismissal).toEqual({
		by: "ana",
		reason: "The name is checked upstream.",
		at: "2026-12-01T00:00:00.000Z",
	});
});

it("keeps the inherited and proposed links a version 14 document stored", async () => {
	const first = await open();
	await first.root.commit(async (tx) => {
		Object.assign(await tx.doc(previous, first.root.id), linked);
	}, context);
	const rootId = first.root.id;
	await first.harness.close(context);
	opened = [];
	const { harness } = await open();
	const findings = Object.fromEntries(
		(await readFindings(harness, rootId, "rev1", context)).map((each) => [each.id, each]),
	);
	expect(findings["17fbc475fd2c36c8"]!.properties.dismissal).toEqual({
		by: "melian",
		reason: "Cold runs never read it.",
		at: "2026-12-01T00:00:00.000Z",
		inheritedFrom: "130980e114783a07",
	});
	expect(findings["18165d0e50dba13d"]!.properties.likelyDismissedAs).toEqual({ id: "130980e114783a07" });
});

it("is refused by a version 14 Melian once it may hold a dismissal's kind", async () => {
	const first = await open();
	await first.root.commit(async (tx) => {
		Object.assign(await tx.doc(previous, first.root.id), recorded);
	}, context);
	const [id] = Object.keys(recorded.items);
	await first.root.commit(async (tx) => {
		await dismissFinding(
			tx,
			first.root.id,
			id!,
			{ by: "ana", reason: "A false positive.", at: "2026-12-02T00:00:00.000Z", kind: "false-positive" },
			"rev1",
			"P1",
			undefined,
			entries,
		);
	}, context);
	const rootId = first.root.id;
	await first.harness.close(context);
	opened = [];
	const { harness } = await open();
	await expect(harness.snapshot(previous, rootId, context)).rejects.toThrow(/newer version 15 than 14/);
});
