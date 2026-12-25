import { KeyedRequest } from "@melian-agent/core";
import {
	backgroundContext as context,
	createMemoryStorage,
	createRegistry,
	type Harness,
	openHarness,
} from "@melian-agent/pipeline";
import { createFakeModels } from "@melian-agent/pipeline/testing";
import { afterEach, describe, expect, it } from "vitest";
import { CheckSources, ChecksDocument, identityKey } from "../src/checks.ts";
import { FindingsDocument, replaceCheckFindings } from "../src/findings.ts";
import { StaticProof } from "../src/static-proof.ts";

const current = { guardrails: 1, "static.biome": 3, "static.tsc": 4, "static.enola": 5, "static.mutation": 3 };
const asked = KeyedRequest.of("check", { checks: current });

let harness: Harness | undefined;

afterEach(async () => {
	await harness?.close(context);
	harness = undefined;
});

async function root() {
	const fake = createFakeModels();
	harness = await openHarness(createMemoryStorage(), { models: fake.models, registry: createRegistry() });
	return harness.root(context, { agent: { model: fake.ref() } });
}

describe("the proof the checks document's requests give", () => {
	it("proves nothing for a root whose checks document was never written", async () => {
		const { id } = await root();
		const proof = await StaticProof.read(harness!, id, context);

		expect(proof.asks("static.biome", asked.key)).toBe(false);
	});

	it("proves a request stored under its key, and nothing for one canonical JSON refuses", async () => {
		const made = await root();
		await made.commit(async (tx) => {
			(await tx.doc(ChecksDocument, made.id)).requests = {
				[asked.key]: asked.request,
				["e".repeat(64)]: { checks: current, ratio: 1.5 },
			};
		}, context);
		const proof = await StaticProof.read(harness!, made.id, context);

		expect(proof.asks("static.biome", asked.key)).toBe(true);
		expect(proof.asks("static.biome", "e".repeat(64))).toBe(false);
	});

	// A request that could not key what its run read starts a run each time it is asked, so its stamp names no one run.
	it("keys a run fully only for a request whose install is identified and whose policy was read", async () => {
		const made = await root();
		const identified = { digests: { "package-lock.json": "a".repeat(64) }, identified: true };
		const packages = { digest: "e".repeat(64), identified: true };
		const requests = {
			keyed: { checks: current, install: identified, packages, policy: [] },
			revision: { checks: current, install: identified, packages },
			unidentified: { checks: current, install: { ...identified, identified: false }, packages, policy: [] },
			unread: { checks: current, install: identified, packages, policy: "unread" },
			"no install": { checks: current, packages, policy: [] },
			"a truthy install flag": { checks: current, install: { ...identified, identified: "yes" }, packages },
			"Melian's install unidentified": {
				checks: current,
				install: identified,
				packages: { ...packages, identified: false },
				policy: [],
			},
			"packages as a digest alone": { checks: current, install: identified, packages: "e".repeat(64), policy: [] },
			"no packages": { checks: current, install: identified, policy: [] },
			"a truthy packages flag": {
				checks: current,
				install: identified,
				packages: { ...packages, identified: "yes" },
				policy: [],
			},
			"not an object": "keyed",
		};
		await made.commit(async (tx) => {
			(await tx.doc(ChecksDocument, made.id)).requests = requests;
		}, context);
		const proof = await StaticProof.read(harness!, made.id, context);

		expect(Object.fromEntries(Object.keys(requests).map((name) => [name, proof.keyedFully(name)]))).toEqual({
			keyed: true,
			revision: true,
			unidentified: false,
			unread: false,
			"Melian's install unidentified": false,
			"packages as a digest alone": false,
			"no packages": false,
			"a truthy packages flag": false,
			"no install": false,
			"a truthy install flag": false,
			"not an object": false,
		});
		expect(proof.keyedFully("never stored")).toBe(false);
	});

	// Two executions of one request stamp the same key, so the stamp's task must be the one the run's own task recorded.
	it("proves a check only when its stamp names the request and the check task the run's task recorded", async () => {
		const made = await root();
		const revision = "a".repeat(40);
		await made.commit(async (tx) => {
			(await tx.doc(ChecksDocument, made.id)).requests = { [asked.key]: asked.request };
			(await tx.doc(CheckSources, made.id, "1", null)).tasks = { "static.biome": 2, "static.tsc": 3, guardrails: 8 };
			(await tx.doc(CheckSources, made.id, "4", null)).tasks = { "static.biome": 5, guardrails: 9 };
			await replaceCheckFindings(tx, made.id, "static.biome", revision, [], { request: asked.key, task: 2 });
			await replaceCheckFindings(tx, made.id, "static.tsc", revision, [], { request: asked.key, task: 6 });
			await replaceCheckFindings(tx, made.id, "static.enola", revision, [], { request: asked.key, task: 7 });
			await replaceCheckFindings(tx, made.id, "guardrails", revision, [], { request: asked.key, task: 8 });
		}, context);
		const state = await harness!.snapshot(FindingsDocument, made.id, context);
		const proves = async (run: number | undefined, check: string, request = asked.key) =>
			(
				await StaticProof.read(
					harness!,
					made.id,
					context,
					run === undefined ? undefined : { base: "b", head: "h", tier: "full", policy: "p", task: run },
				)
			).proves(state, revision, check, request);

		expect({
			"the task its run recorded": await proves(1, "static.biome"),
			"another task under the same request": await proves(1, "static.tsc"),
			"a check its run recorded no task for": await proves(1, "static.enola"),
			"the same check task from another run": await proves(4, "static.biome"),
			"a run whose task recorded nothing": await proves(9, "static.biome"),
			"no run": await proves(undefined, "static.biome"),
			"another request": await proves(1, "static.biome", "f".repeat(64)),
			"the guardrails task its run recorded": await proves(1, "guardrails"),
			"another run's guardrails task": await proves(4, "guardrails"),
			"guardrails under another request": await proves(1, "guardrails", "f".repeat(64)),
		}).toEqual({
			"the task its run recorded": true,
			"another task under the same request": false,
			"a check its run recorded no task for": false,
			"the same check task from another run": false,
			"a run whose task recorded nothing": false,
			"no run": false,
			"another request": false,
			"the guardrails task its run recorded": true,
			"another run's guardrails task": false,
			"guardrails under another request": false,
		});
	});

	it("names each covered check that counts as run and that another run wrote", async () => {
		const made = await root();
		const revision = "a".repeat(40);
		await made.commit(async (tx) => {
			(await tx.doc(ChecksDocument, made.id)).requests = { [asked.key]: asked.request };
			(await tx.doc(CheckSources, made.id, "1", null)).tasks = { "static.biome": 2 };
			await replaceCheckFindings(tx, made.id, "static.biome", revision, [], { request: asked.key, task: 2 });
		}, context);
		const state = await harness!.snapshot(FindingsDocument, made.id, context);
		const run = { base: "b", head: "h", tier: "full", policy: "p", task: 1 };
		const proof = await StaticProof.read(harness!, made.id, context, run);

		expect(
			proof.replaced(
				state,
				revision,
				[
					{ name: "static.biome", status: "ran" },
					{ name: "guardrails", status: "ran" },
					{ name: "static.tsc", status: "provisional" },
					{ name: "static.enola", status: "skipped" },
					{ name: "static.mutation", status: "failed" },
					{ name: "lens.correctness", status: "ran" },
				],
				asked.key,
			),
		).toEqual(["guardrails", "static.tsc"]);
	});

	it("reads in a commit the same requests, check tasks and records as outside one", async () => {
		const made = await root();
		const revision = "a".repeat(40);
		const run = { base: "b", head: "h", tier: "full", policy: "p", task: 1 };
		const record = { name: "static.biome", status: "ran" as const, findings: 0, notes: [] };
		await made.commit(async (tx) => {
			const checks = await tx.doc(ChecksDocument, made.id);
			checks.requests = { [asked.key]: asked.request };
			checks.runs[identityKey(run)] = { "static.biome": record };
			(await tx.doc(CheckSources, made.id, "1", null)).tasks = { "static.biome": 2 };
			await replaceCheckFindings(tx, made.id, "static.biome", revision, [], { request: asked.key, task: 2 });
		}, context);

		const { proof, state } = await made.commit((tx) => StaticProof.inCommit(tx, made.id, run), context);

		expect(proof.proves(state, revision, "static.biome", asked.key)).toBe(true);
		expect(proof.recorded("static.biome")).toEqual(record);
		expect(state).toEqual(await harness!.snapshot(FindingsDocument, made.id, context));
	});
});
