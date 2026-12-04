import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Verification } from "@melian-agent/core";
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
import { FindingsDocument, upsertVerification } from "../src/findings.ts";
import { verifierVersion } from "../src/verification-instructions.ts";
import recorded from "./fixtures/findings-v12-previous/findings.json" with { type: "json" };

const id = "c0dc5445aa6ee891";
const source = { check: "lens.security", version: "1" };
const old = recorded.verifierVersion;
const stored = (recorded.findings.items[id].verifications.rev1["lens.security@1"] as Record<string, unknown>)[
	old
] as Verification;
const lowering: Pick<Verification, "evidence" | "lowered" | "choice"> = {
	evidence: [{ file: "src/run.ts", startLine: 10, role: "context", revision: "head", snippet: "if (trusted) {" }],
	lowered: { from: "P1", to: "P2", reason: "Only a trusted caller reaches it." },
	choice: "lowered",
};

let directory: string;
let opened: Harness[];

beforeEach(() => {
	directory = realpathSync(mkdtempSync(join(tmpdir(), "melian-findings-v12-")));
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

async function reopened() {
	const first = await open();
	const token = defineDoc<JsonObject>({
		kind: "melian.findings",
		version: 12,
		scope: "conversation",
		history: "rewindable",
		fork: "asOf",
		initial: () => ({}),
	});
	await first.root.commit(async (tx) => {
		Object.assign(await tx.doc(token, first.root.id), recorded.findings);
	}, context);
	const rootId = first.root.id;
	await first.harness.close(context);
	opened = [];
	return { ...(await open()), rootId };
}

it("reopens a version 12 document unchanged, its report counting as stating no choice", async () => {
	const { harness, rootId } = await reopened();
	expect(await harness.snapshot(FindingsDocument, rootId, context)).toEqual(recorded.findings);
	const [finding] = await readFindings(harness, rootId, "rev1", context);
	expect(finding!.properties.severity).toBe("P1");
	expect(finding!.properties.verification).toEqual(stored);
	expect(finding!.properties.verification).not.toHaveProperty("choice");
});

it("never takes a version 12 report as the stored report of a claim verified at the new verifier version", async () => {
	expect(verifierVersion).not.toBe(old);
	const { harness, root, rootId } = await reopened();
	const report: Verification = { ...stored, reason: "Traced it again.", ...lowering, version: verifierVersion };
	await expect(root.commit((tx) => upsertVerification(tx, rootId, "rev1", id, source, report), context)).resolves.toBe(
		"whole",
	);
	const verifications = (await harness.snapshot(FindingsDocument, rootId, context))!.items[id]!.verifications!.rev1![
		"lens.security@1"
	]!;
	expect(verifications).toEqual({ [old]: stored, [verifierVersion]: report });
});

it("takes one stated choice after a version 12 report, stores its replay once, and keeps it through a reopen", async () => {
	const { harness, root, rootId } = await reopened();
	const report: Verification = { ...stored, reason: "Duplicate placeholder.", ...lowering };
	const judge = () => root.commit((tx) => upsertVerification(tx, rootId, "rev1", id, source, report), context);
	await expect(judge()).resolves.toBe("choice");
	const chosen = { ...stored, ...lowering };
	const after = await harness.snapshot(FindingsDocument, rootId, context);
	expect(after!.items[id]!.verifications!.rev1!["lens.security@1"]![old]).toEqual(chosen);
	await expect(judge()).resolves.toBe("choice");
	expect(await harness.snapshot(FindingsDocument, rootId, context)).toEqual(after);
	await expect(
		root.commit(
			(tx) =>
				upsertVerification(tx, rootId, "rev1", id, source, {
					...report,
					lowered: { ...lowering.lowered!, to: "P3" },
				}),
			context,
		),
	).rejects.toThrow("this claim is already judged confirmed, lowered P1 to P2");
	await harness.close(context);
	opened = [];
	const again = await open();
	const [finding] = await readFindings(again.harness, rootId, "rev1", context);
	expect(finding!.properties).toMatchObject({ severity: "P2", originalSeverity: "P1" });
	expect(finding!.properties.verification).toEqual(chosen);
});
