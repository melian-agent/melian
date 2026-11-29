import { rmSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	Adjudication,
	Changeset,
	canonicalJson,
	DirectoryRecordStore,
	defaultConfig,
	Finding,
	Lens,
	type MelianConfig,
	MemoryRecordStore,
	pullRequestChangesetId,
	type RecordStore,
	Revision,
	recordLimit,
	reviewPayloads,
	SharedRecord,
	sharedCopyTrimmed,
	snippetHash,
	TierAccount,
} from "@melian-agent/core";
import {
	ChangeLenses,
	backgroundContext as context,
	createMemoryStorage,
	createReviewRegistry,
	type Harness,
	type Message,
	openHarness,
	reviewChangeset,
} from "@melian-agent/pipeline";
import {
	createFakeModels,
	fauxAssistantMessage,
	fauxToolCall,
	scriptConversations,
} from "@melian-agent/pipeline/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { adjudicationInput, VerdictDocument } from "../src/adjudication.ts";
import type { CheckRunRecord } from "../src/checks.ts";
import { FindingsDocument, type FindingsState, upsertFinding, upsertVerification } from "../src/findings.ts";
import { defineDoc, type JsonObject, openJsonlStorage, openSqliteStorage } from "../src/harness.ts";
import { RelayBatch, RelayRefusal, relayLimits } from "../src/record-relay.ts";
import { startAdjudication } from "../src/review.ts";
import { ReviewIndex } from "../src/review-index.ts";
import { ReviewRecords, recordTooLarge } from "../src/review-records.ts";
import { baseAndHead, isolatedGitEnv, lines } from "./fixtures/repo.ts";
import { twoLensTiers } from "./fixtures/review-scenario.ts";

const base = "a".repeat(40);
const head = "b".repeat(40);
const changeset = pullRequestChangesetId("github", { owner: "octo", name: "repo" }, 7);
const request = "d".repeat(64);
const records = () => ReviewRecords.of(changeset, { base, head });
const bytes = (record: SharedRecord) => Buffer.byteLength(record.bytes);

// A record past the store's limit, which `check` no longer builds: `record` with its first sighting's What `by` bytes longer.
function grown(record: SharedRecord, by: number): SharedRecord {
	const payload = record.payload as { sightings: { properties: { explanation: { what: string } } }[] };
	const [first, ...rest] = payload.sightings;
	const explanation = {
		...first!.properties.explanation,
		what: `${first!.properties.explanation.what}${"x".repeat(by)}`,
	};
	return SharedRecord.parseEnvelope({
		...record.toJSON(),
		payload: { ...payload, sightings: [{ ...first, properties: { ...first!.properties, explanation } }, ...rest] },
	});
}
const arrayBytes = (findings: readonly Finding[]) => Buffer.byteLength(canonicalJson(findings.map((f) => f.toJSON())));

// A Biome finding as the static runner stores it locally: the tool's short text, which the shared projection replaces
// with fixed, longer sentences.
function biome(index: number, text = "This is an unexpected 'debugger' statement.", fix = "Remove it."): Finding {
	const path = `src/f${Math.floor(index / 200)}.ts`;
	return Finding.create({
		rule: "lint/suspicious/noDebugger",
		message: text,
		file: path,
		startLine: (index % 200) + 1,
		discriminator: "biome",
		cause: "introduced",
		trigger: { file: path, index: 0, hash: snippetHash(`blob:${index}`) },
		severity: "P2",
		explanation: { what: text, whyHere: text, whatToDo: fix },
		source: { check: "static.biome", version: "2.5.0" },
	});
}

function guardrail(index: number, pad: string): Finding {
	const path = `packages/p${index}/package.json`;
	return Finding.create({
		rule: "guardrail/policy-change-review",
		message: `Review the change to ${path}.`,
		file: path,
		startLine: 1,
		discriminator: "analyser",
		cause: "introduced",
		trigger: { file: path, index: 0, hash: snippetHash(`blob:${index}`) },
		severity: "P1",
		explanation: { what: `Changes ${path}. ${pad}`, whyHere: "Policy.", whatToDo: "Read it." },
		source: { check: "guardrails" },
		guardrail: { notice: "analyser" },
	});
}

const ran = (name: string, findings: number, version?: string): CheckRunRecord => ({
	name,
	status: "ran",
	...(version === undefined ? {} : { version }),
	findings,
	notes: [],
});

describe("case 3: a projection larger than the local findings", () => {
	it("never lets local findings that pass the budget export a record past the store's limit", () => {
		const bare = bytes(records().check(request, ran("static.biome", 0, "2.5.0"), []));
		const projectedOne = bytes(records().check(request, ran("static.biome", 1, "2.5.0"), [biome(0).toJSON()])) - bare;
		const localOne = arrayBytes([biome(0)]) - 2;
		expect(projectedOne).toBeGreaterThan(localOne);
		// Findings whose projection is a little past the store's limit, while they fit it locally.
		const findings = Array.from({ length: Math.floor((recordLimit - bare) / (projectedOne + 1)) + 50 }, (_, index) =>
			biome(index),
		);
		expect(arrayBytes(findings)).toBeLessThan(recordLimit);
		expect(bytes(records().check(request, ran("static.biome", 0, "2.5.0"), []))).toBe(bare);
		// The design's promise: the trim measures the record the store keeps. A projected Biome finding holds fixed
		// sentences that leaving out detail cannot shorten, so the record fails closed rather than pass the limit.
		expect(() =>
			records().fittedCheck(
				request,
				ran("static.biome", findings.length, "2.5.0"),
				findings.map((f) => f.toJSON()),
			),
		).toThrow(expect.objectContaining({ code: "recordTooLarge" }));
	});
});

describe("case 2: a projection smaller than the local findings", () => {
	it("does not fail a static check whose projected record fits", () => {
		const fix = "f".repeat(2048);
		const findings = Array.from({ length: 3000 }, (_, index) => biome(index, "x", fix));
		expect(arrayBytes(findings)).toBeGreaterThan(6 * 1024 * 1024);
		const { record, trimmed } = records().fittedCheck(
			request,
			ran("static.biome", findings.length, "2.5.0"),
			findings.map((f) => f.toJSON()),
		);
		expect(bytes(record)).toBeLessThan(recordLimit);
		expect(trimmed).toBe(false);
	});
});

describe("the room measured from a record with no sightings", () => {
	const findings = Array.from({ length: 1234 }, (_, index) => guardrail(index, "pad"));

	it("is exact when the record carries the count it will hold", () => {
		const bare = bytes(records().check(request, ran("guardrails", findings.length), []));
		const full = bytes(
			records().check(
				request,
				ran("guardrails", findings.length),
				findings.map((f) => f.toJSON()),
			),
		);
		expect(full).toBe(bare - 2 + arrayBytes([...findings].sort((a, b) => (a.id < b.id ? -1 : 1))));
	});

	// A host record that leaves out the count has it filled from the sightings, `{ findings: sightings.length, ...given }`,
	// before its record is built, so the room is measured from the count the record holds.
	it.each([
		["with the count it holds", (count: number) => ran("guardrails", count)],
		[
			"with the count filled from the sightings",
			(count: number) => ({ findings: count, notes: [], name: "guardrails", status: "ran" }) as CheckRunRecord,
		],
	])("keeps a record of exactly the limit whole, %s, and trims one a byte past to fit", (_, result) => {
		const bare = bytes(records().check(request, result(findings.length), []));
		const exact = recordLimit - bare + 2;
		const short = arrayBytes(findings);
		const padded = [...findings.slice(0, -1), guardrail(findings.length - 1, `pad${"y".repeat(exact - short)}`)];
		expect(arrayBytes(padded)).toBe(exact);
		const at = records().fittedCheck(
			request,
			result(padded.length),
			padded.map((f) => f.toJSON()),
		);
		expect(at.trimmed).toBe(false);
		expect(bytes(at.record)).toBe(recordLimit);
		const over = [...findings.slice(0, -1), guardrail(findings.length - 1, `pad${"y".repeat(exact - short + 1)}`)];
		const past = records().fittedCheck(
			request,
			result(over.length),
			over.map((f) => f.toJSON()),
		);
		expect(past.trimmed).toBe(true);
		expect(bytes(past.record)).toBeLessThanOrEqual(recordLimit);
	});
});

describe("a check the measure fails keeps its local findings", () => {
	it("reads not reviewed locally, as the shared record, which holds none of them, does", () => {
		const findings = Array.from({ length: 3 }, (_, index) => guardrail(index, "pad"));
		const checks = [{ name: "guardrails", status: "failed", reason: "recordTooLarge" }] as const;
		const local = new Adjudication({
			findings,
			manifest: ["guardrails"],
			checks: [...checks],
			config: defaultConfig,
		});
		const shared = new Adjudication({
			findings: [],
			manifest: ["guardrails"],
			checks: [...checks],
			config: defaultConfig,
		});
		expect([local.adjudicate().status, shared.adjudicate().status]).toEqual(["not-reviewed", "not-reviewed"]);
	});
});

describe("the adjudication commit's measure", () => {
	const revision = `${base}..${head}`;
	let harness: Harness;
	beforeEach(async () => {
		harness = await openHarness(createMemoryStorage(), {
			models: createFakeModels().models,
			registry: createReviewRegistry(),
		});
	});
	afterEach(async () => {
		await harness.close(context);
	});

	// A guardrails finding with the verifier's confirmation, and the input a review builds from the version it read.
	async function verified() {
		const root = await harness.root(context);
		const finding = guardrail(0, "pad");
		await root.commit(async (tx) => {
			await upsertFinding(tx, root.id, finding, revision);
			await upsertVerification(tx, root.id, revision, finding.id, finding.properties.source, {
				verdict: "confirmed",
				reason: "Seen.",
				executor: "llm",
				model: "fake/light",
				version: "1",
			} as never);
		}, context);
		const read = (await harness.snapshot(FindingsDocument, root.id, context))!;
		const input = adjudicationInput({
			root: root.id,
			repoRoot: "/nonexistent",
			base,
			head,
			policy: undefined,
			config: defaultConfig,
			manifest: ["guardrails"],
			checks: [{ name: "guardrails", status: "ran" }],
			findingsVersion: read.versions[revision] ?? 0,
			allowSkip: [],
			producers: [{ check: "guardrails" }],
			origin: { kind: "range" },
			lenses: [],
		});
		const confirmed = (state: FindingsState) => Object.keys(state.items[finding.id]?.verifications ?? {}).length > 0;
		return { root, input, read, confirmed };
	}

	it("measures, when the verifier was refused, the findings version adjudication then decides from", async () => {
		const { input, read, confirmed } = await verified();
		const seen: { version: number; confirmed: boolean }[] = [];
		const started = await startAdjudication(
			harness,
			input,
			[],
			undefined,
			undefined,
			true,
			undefined,
			context,
			(state) => {
				seen.push({ version: state.versions[revision] ?? 0, confirmed: confirmed(state) });
				return { built: state.versions[revision] ?? 0 };
			},
		);
		const task = await harness.getTask(started!.task, context);
		const decided = (task!.input as unknown as { findingsVersion: number }).findingsVersion;
		expect(seen).toEqual([{ version: decided, confirmed: false }]);
		expect(started!.built).toBe(decided);
		expect(decided).not.toBe(read.versions[revision] ?? 0);
	});

	it("builds nothing from findings other than the version adjudication decides from", async () => {
		const { input, read } = await verified();
		const measure = () => ({ built: "measured" });
		const stale = await startAdjudication(
			harness,
			{ ...input, findingsVersion: (read.versions[revision] ?? 0) - 1 },
			[],
			undefined,
			undefined,
			false,
			undefined,
			context,
			measure,
		);
		expect(stale!.built).toBeUndefined();
		const current = await startAdjudication(
			harness,
			input,
			[],
			undefined,
			undefined,
			false,
			undefined,
			context,
			measure,
		);
		expect(current!.built).toBe("measured");
	});

	it("notes each check that ran whose shared copy was trimmed, after any reason it gives, and no other", async () => {
		const { input } = await verified();
		const checks: typeof input.checks = [
			{ name: "guardrails", status: "ran" },
			{ name: "static.biome", status: "ran", reason: "Biome read 2 files." },
			{ name: "static.tsc", status: "failed", reason: "tsc failed." },
			{ name: "decisions.supersession", status: "ran" },
		];
		const started = await startAdjudication(
			harness,
			{ ...input, checks },
			[],
			undefined,
			undefined,
			false,
			undefined,
			context,
			() => ({ built: "measured", trimmed: ["guardrails", "static.biome", "static.tsc"] }),
		);
		const task = await harness.getTask(started!.task, context);
		expect((task!.input as unknown as typeof input).checks).toEqual([
			{ name: "guardrails", status: "ran", reason: sharedCopyTrimmed },
			{ name: "static.biome", status: "ran", reason: `Biome read 2 files.; ${sharedCopyTrimmed}` },
			{ name: "static.tsc", status: "failed", reason: "tsc failed." },
			{ name: "decisions.supersession", status: "ran" },
		]);
	});

	it("notes a provisional check whose shared copy was trimmed, which the verdict prints under Provisional", async () => {
		const { input } = await verified();
		const checks: typeof input.checks = [
			{ name: "guardrails", status: "ran" },
			{ name: "static.mutation", status: "provisional", reason: "Reused an earlier head's results." },
		];
		const started = await startAdjudication(
			harness,
			{ ...input, checks },
			[],
			undefined,
			undefined,
			false,
			undefined,
			context,
			() => ({ built: "measured", trimmed: ["static.mutation"] }),
		);
		const task = await harness.getTask(started!.task, context);
		expect((task!.input as unknown as typeof input).checks).toEqual([
			{ name: "guardrails", status: "ran" },
			{
				name: "static.mutation",
				status: "provisional",
				reason: `Reused an earlier head's results.; ${sharedCopyTrimmed}`,
			},
		]);
	});

	it("adjudicates the checks it is given when it measures nothing", async () => {
		const { input } = await verified();
		const started = await startAdjudication(harness, input, [], undefined, undefined, false, undefined, context);
		const task = await harness.getTask(started!.task, context);
		expect((task!.input as unknown as typeof input).checks).toEqual([{ name: "guardrails", status: "ran" }]);
		expect(started!.built).toBeUndefined();
	});

	it("leaves the commit unmade when the measure throws, the cleared verifications and the index with it", async () => {
		const { root, input, confirmed } = await verified();
		await expect(
			startAdjudication(harness, input, [], undefined, undefined, true, undefined, context, () => {
				throw new Error("measure failed");
			}),
		).rejects.toThrow("measure failed");
		expect(confirmed((await harness.snapshot(FindingsDocument, root.id, context))!)).toBe(true);
		expect((await harness.snapshot(ReviewIndex, root.id, context))?.reviews[revision]).toBeUndefined();
	});

	it("adds the round's failure to the checks adjudication decides from, and attaches no task the measure has not seen", async () => {
		const { input } = await verified();
		const failure = { name: "records", status: "failed", reason: "too large" } as const;
		const started = await startAdjudication(
			harness,
			input,
			[],
			undefined,
			undefined,
			false,
			undefined,
			context,
			() => ({
				built: undefined,
				failure,
			}),
		);
		const task = await harness.getTask(started!.task, context);
		expect((task!.input as unknown as { checks: unknown[] }).checks).toEqual([
			{ name: "guardrails", status: "ran" },
			failure,
		]);
		const again = await startAdjudication(
			harness,
			input,
			[],
			undefined,
			undefined,
			false,
			undefined,
			context,
			() => ({
				built: undefined,
			}),
		);
		expect(again!.task).not.toBe(started!.task);
	});
});

describe("the relay's sum and the record bytes", { timeout: 60_000 }, () => {
	const names = ["guardrails", "static.biome", "static.tsc"];
	const tier = TierAccount.of({ ...defaultConfig, tiers: { relay: names } }, "relay", { loaded: [], selected: [] });
	const writer = { changeset, revision: `${base}..${head}`, fork: false, tier, handedOver: [] };
	const directories: string[] = [];
	afterEach(async () => {
		for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true });
	});

	const guardrailsOf = (pad: number) =>
		records().check(request, ran("guardrails", 1), [guardrail(0, "x".repeat(pad)).toJSON()]);
	const staticOf = (name: string, count: number) => {
		const findings = Array.from({ length: count }, (_, index) =>
			Finding.parse({
				...biome(index).toJSON(),
				properties: { ...biome(index).properties, source: { check: name, version: "2.5.0" } },
			} as never),
		);
		return records().check(
			request,
			ran(name, count, "2.5.0"),
			findings.map((f) => f.toJSON()),
		);
	};
	const batchOf = (checks: SharedRecord[]) => {
		const made = records().account({
			checks: names,
			records: checks,
			filled: [],
			allowSkip: [],
			producers: names.map((check) => ({ check })),
			resolutionPolicy: null,
		});
		return [...checks, made, records().round([...checks, made], undefined, [], [])];
	};
	const sum = (all: readonly SharedRecord[]) => all.reduce((total, record) => total + bytes(record), 0);
	async function written(all: readonly SharedRecord[]) {
		const directory = await mkdtemp(join(tmpdir(), "melian-export-budget-"));
		directories.push(directory);
		const store = await DirectoryRecordStore.open(directory, reviewPayloads);
		await store.add(all.map((record) => record.toJSON()));
		await store.close();
		return directory;
	}

	it("joins the walkthrough to a round that still fits with it, and leaves it out of one that does not", () => {
		const told = records().walkthrough("f".repeat(64), "fake/light", {
			summary: "Changes a.",
			files: [{ path: "src/a.ts", summary: "Sets a to 2." }],
		});
		const before = ["e".repeat(64)];
		const small = [guardrailsOf(1)];
		expect(records().batch(small, told, before, [])).toEqual([
			...small,
			told,
			records().round(small, told, [], before),
		]);
		expect(records().batch(small, undefined, before, [])).toEqual([
			...small,
			records().round(small, undefined, [], before),
		]);
		const statics = [staticOf("static.biome", 3000), staticOf("static.tsc", 3000)];
		const unfilled = [guardrailsOf(1), ...statics];
		const pad = 1 + relayLimits.bytes - sum(records().batch(unfilled, undefined, before, []));
		const filled = [guardrailsOf(pad), ...statics];
		const batch = records().batch(filled, told, before, []);
		expect(batch).toEqual([...filled, records().round(filled, undefined, [], before)]);
		expect(sum(batch)).toBe(relayLimits.bytes);
	});

	it("sums what the relay sums, takes a batch of exactly 8 MiB and refuses one a byte past", async () => {
		const statics = [staticOf("static.biome", 3000), staticOf("static.tsc", 3000)];
		const small = batchOf([guardrailsOf(1), ...statics]);
		// The account and round name records by ID, so their bytes do not move when a check grows.
		const grown = batchOf([guardrailsOf(1000), ...statics]);
		expect(bytes(grown.at(-1)!) + bytes(grown.at(-2)!)).toBe(bytes(small.at(-1)!) + bytes(small.at(-2)!));
		const pad = 1 + relayLimits.bytes - sum(small);
		const at = batchOf([guardrailsOf(pad), ...statics]);
		expect(sum(at)).toBe(relayLimits.bytes);
		expect(Math.max(...at.map(bytes))).toBeLessThanOrEqual(recordLimit);
		const batch = await RelayBatch.read(await written(at), writer);
		expect(batch.records).toHaveLength(5);
		const past = batchOf([guardrailsOf(pad + 1), ...statics]);
		expect(sum(past)).toBe(relayLimits.bytes + 1);
		await expect(RelayBatch.read(await written(past), writer)).rejects.toSatisfy(
			(error: unknown) => error instanceof RelayRefusal && error.code === "batchTooLarge",
		);
		expect(records().unrecordable(at)).toBeUndefined();
		expect(records().unrecordable(past)).toBe(
			`The round's records come to ${relayLimits.bytes + 1} bytes, past the relay's 8 MiB batch of ${relayLimits.bytes} bytes, so Melian records no round.`,
		);
	}, 60_000);

	// A dismissal record holds its reason and sighting whole: nothing fits it.
	const dismissalOf = (pad: number) => {
		const finding = guardrail(0, "pad");
		return records().made(
			{
				finding: finding.id,
				by: "maintainer",
				reason: `Meant. ${"r".repeat(pad)}`,
				at: "2026-11-16T00:00:00.000Z",
				severity: "P1",
				sighting: { revision: `${base}..${head}`, finding: finding.toJSON() },
				rounds: [],
				trigger: { hash: snippetHash("blob:0"), proof: [] },
			},
			[],
		);
	};

	it("exports a round's dismissal records after its round and counts them toward the batch and each record's limit", () => {
		const before = ["e".repeat(64)];
		const small = [guardrailsOf(1)];
		const dismissal = dismissalOf(1);
		expect(records().batch(small, undefined, before, [dismissal])).toEqual([
			...small,
			records().round(small, undefined, [], before),
			dismissal,
		]);
		const statics = [staticOf("static.biome", 3000), staticOf("static.tsc", 3000)];
		const read = [guardrailsOf(1), ...statics];
		const room = relayLimits.bytes - sum(records().batch(read, undefined, before, []));
		const step = bytes(dismissalOf(2)) - bytes(dismissalOf(1));
		const fits = dismissalOf(1 + (room - bytes(dismissalOf(1))) / step);
		expect(sum(records().batch(read, undefined, before, [fits]))).toBe(relayLimits.bytes);
		expect(records().unrecordable(records().batch(read, undefined, before, [fits]))).toBeUndefined();
		const past = dismissalOf(2 + (room - bytes(dismissalOf(1))) / step);
		expect(records().unrecordable(records().batch(read, undefined, before, []))).toBeUndefined();
		expect(records().unrecordable(records().batch(read, undefined, before, [past]))).toBe(
			`The round's records come to ${relayLimits.bytes + 1} bytes, past the relay's 8 MiB batch of ${relayLimits.bytes} bytes, so Melian records no round.`,
		);
		const large = dismissalOf(recordLimit);
		expect(bytes(large)).toBeGreaterThan(recordLimit);
		expect(records().unrecordable(records().batch(small, undefined, before, []))).toBeUndefined();
		expect(records().unrecordable(records().batch(small, undefined, before, [large]))).toBe(recordTooLarge);
	});

	it("records a record of exactly the store's limit and refuses one a byte past", () => {
		const step = bytes(guardrailsOf(2)) - bytes(guardrailsOf(1));
		const pad = 1 + (recordLimit - bytes(guardrailsOf(1))) / step;
		expect(bytes(guardrailsOf(pad))).toBe(recordLimit);
		expect(records().unrecordable([guardrailsOf(pad)])).toBeUndefined();
		// The record builder trims a check past the limit to fit, so a record a byte past comes only from elsewhere.
		expect(bytes(guardrailsOf(pad + 1))).toBeLessThanOrEqual(recordLimit);
		const past = grown(guardrailsOf(pad), 1);
		expect(bytes(past)).toBe(recordLimit + 1);
		expect(records().unrecordable([past])).toBe(recordTooLarge);
	});
});

describe("the local store's limits", () => {
	const big = defineDoc<JsonObject>({
		kind: "attack.big",
		version: 1,
		scope: "conversation",
		history: "rewindable",
		fork: "asOf",
		initial: () => ({}),
	});
	const value = (n: number) => ({ items: Array.from({ length: n }, (_, i) => `${i}-${"z".repeat(500)}`) });

	it.each(["memory", "sqlite", "jsonl"] as const)(
		"holds a 6 MB document through %s storage and a reopen",
		async (kind) => {
			const directory = await mkdtemp(join(tmpdir(), "melian-export-budget-store-"));
			try {
				const open = async () =>
					kind === "memory"
						? createMemoryStorage()
						: kind === "sqlite"
							? await openSqliteStorage(join(directory, "state.sqlite"))
							: await openJsonlStorage(join(directory, "jsonl"));
				const memory = kind === "memory" ? createMemoryStorage() : undefined;
				const fake = createFakeModels();
				const first = await openHarness(memory ?? (await open()), {
					models: fake.models,
					registry: createReviewRegistry(),
				});
				const root = await first.root(context);
				for (const n of [12_000, 12_001]) {
					await first.commit(async (tx) => {
						Object.assign(await tx.doc(big, root.id), value(n));
					}, context);
				}
				expect(Buffer.byteLength(JSON.stringify(await first.snapshot(big, root.id, context)))).toBeGreaterThan(
					6_000_000,
				);
				await first.close(context);
				if (memory !== undefined) return;
				const second = await openHarness(await open(), { models: fake.models, registry: createReviewRegistry() });
				try {
					const again = (await second.snapshot(big, root.id, context)) as { items: string[] };
					expect(again.items).toHaveLength(12_001);
				} finally {
					await second.close(context);
				}
			} finally {
				await rm(directory, { recursive: true, force: true });
			}
		},
	);
});

// A lens can report findings of any length: report_finding bounds no explanation field, and a lens whose LENS.md sets
// no token budget is unbounded.
describe("lens records no trim can shrink", { timeout: 120_000 }, () => {
	let repo: string;
	let harness: Harness | undefined;
	beforeEach(() => {
		for (const [key, value] of Object.entries(isolatedGitEnv)) vi.stubEnv(key, value);
		repo = baseAndHead(
			{ "src/a.ts": lines("export const a = 1;", "export const b = 1;", "export const c = 1;") },
			{ "src/a.ts": lines("export const a = 2;", "export const b = 2;", "export const c = 2;") },
		);
	});
	afterEach(async () => {
		await harness?.close(context);
		harness = undefined;
		vi.unstubAllEnvs();
		rmSync(repo, { recursive: true, force: true });
	});

	// Each named lens reports `count` findings, one a turn, each with `size` bytes of text.
	async function review(
		store: RecordStore,
		size: number,
		count: number,
		named: readonly string[],
		reporters: readonly string[] = ["contracts"],
	) {
		const fake = createFakeModels({ models: [{ id: "orchestrator" }, { id: "heavy" }, { id: "light" }] });
		const heavy = fake.ref("heavy");
		const light = fake.ref("light");
		const config: MelianConfig = {
			...defaultConfig,
			tiers: twoLensTiers,
			checks: { allowSkip: ["static.tsc", "decisions.fast"] },
			models: {
				heavy: { model: `${heavy.provider}/${heavy.modelId}` },
				light: { model: `${light.provider}/${light.modelId}` },
			},
		} as MelianConfig;
		harness = await openHarness(createMemoryStorage(), {
			models: fake.models,
			registry: createReviewRegistry(),
			settings: { retry: { enabled: false } },
		});
		const report = (line: number, rule: string) => ({
			file: "src/a.ts",
			line,
			rule,
			severity: "P2",
			explanation: { what: `It is 2 now. ${"w".repeat(size)}`, why: "This change rewrote it.", fix: "Restore 1." },
			failureScenario: "A caller that reads it expects 1 and gets 2.",
			evidence: [{ file: "src/a.ts", line, role: "cause" }],
		});
		const answer = (rule: string) => (messages: readonly Message[]) => {
			const done = messages.filter((message) => message.role === "toolResult").length;
			return done < count
				? fauxAssistantMessage(fauxToolCall("report_finding", report(done + 1, rule)), { stopReason: "toolUse" })
				: fauxAssistantMessage("No findings.");
		};
		const rules: Record<string, string> = { correctness: "wrong-result", contracts: "changed-return" };
		scriptConversations(
			fake,
			Object.entries(rules).map(([lens, rule]) => ({
				match: `You are the ${lens} reviewer`,
				replies: reporters.includes(lens)
					? Array.from({ length: count + 3 }, () => answer(rule))
					: [() => fauxAssistantMessage("No findings.")],
			})),
		);
		const resolved = await Changeset.resolve(repo, "main...feature");
		let thrown: unknown;
		let verdict: { status: string; notRun?: readonly { name: string; reason?: string }[] } | undefined;
		try {
			verdict = (
				await reviewChangeset({
					harness,
					changeset: resolved,
					config,
					lenses: (
						await Lens.builtins()
					)
						.filter(({ name }) => named.includes(name))
						.map((lens) =>
							Object.assign(Object.create(Object.getPrototypeOf(lens)), lens, {
								levels: { ...lens.levels, careful: { ...lens.levels.careful, budget: { findings: 8 } } },
							}),
						),
					standards: [],
					models: fake.review,
					checks: [
						{ name: "guardrails", status: "ran" },
						{ name: "static.biome", status: "ran", version: "2.5.0" },
						{ name: "static.tsc", status: "skipped", reason: "no TypeScript project" },
						{ name: "decisions.fast", status: "skipped", reason: "no decision provider is configured" },
					],
					records: store,
				})
			).verdict as never;
		} catch (error) {
			thrown = error;
		}
		const root = await harness.root(context);
		const listed = await store.list(resolved.id);
		const sizes = listed.map((each) => Buffer.byteLength(canonicalJson(each)));
		const stored = Object.values((await harness.snapshot(VerdictDocument, root.id, context))?.verdicts ?? {});
		return { thrown, verdict, stored, listed, sizes };
	}

	it("past 4 MiB in one lens fails the round before the verdict commits, with no store error", async () => {
		const store = new MemoryRecordStore({ payloads: reviewPayloads });
		const { thrown, verdict, stored, listed } = await review(store, 1_100_000, 2, ["correctness", "contracts"]);
		expect((thrown as { code?: string } | undefined)?.code).toBeUndefined();
		expect(verdict?.status).toBe("not-reviewed");
		expect(verdict?.notRun?.map(({ name }) => name)).toContain("records");
		expect(stored.map(({ status }) => status)).toEqual(["not-reviewed"]);
		expect(listed.filter(({ kind }) => kind === "round")).toEqual([]);
	});

	async function relayed(size: number) {
		const directory = await mkdtemp(join(tmpdir(), "melian-export-budget-lens-"));
		try {
			const store = await DirectoryRecordStore.open(directory, reviewPayloads);
			const result = await review(store, size, 2, ["correctness", "contracts"]);
			await store.close();
			const changeset = await Changeset.resolve(repo, "main...feature");
			const config = {
				...defaultConfig,
				tiers: twoLensTiers,
				checks: { allowSkip: ["static.tsc", "decisions.fast"] },
			} as MelianConfig;
			const lenses = (await Lens.builtins()).filter(({ name }) => ["correctness", "contracts"].includes(name));
			const selection = await ChangeLenses.read({ changeset, lenses, config, tier: "full", floor: "quick" });
			const relay = await RelayBatch.read(directory, {
				changeset: changeset.id,
				revision: Revision.key(changeset.revision),
				fork: false,
				tier: TierAccount.of(config, "full", selection.tierLenses()),
				handedOver: [],
			}).then(
				() => "taken",
				(error: unknown) => (error instanceof RelayRefusal ? error.code : String(error)),
			);
			return { ...result, relay };
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	}

	it("whose batch is under 8 MiB reviews and exports, with each record under 4 MiB", async () => {
		const { thrown, verdict, sizes } = await relayed(1_000_000);
		expect(thrown).toBeUndefined();
		expect(Math.max(...sizes)).toBeLessThanOrEqual(recordLimit);
		expect(sizes.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(relayLimits.bytes);
		expect(verdict?.notRun?.map(({ name }) => name) ?? []).not.toContain("records");
	});

	it("whose early lens copies would have taken the batch past 8 MiB exports a batch the relay takes", async () => {
		const { thrown, verdict, sizes, listed, relay } = await relayed(1_047_600);
		expect(thrown).toBeUndefined();
		expect(verdict?.notRun?.map(({ name }) => name) ?? []).not.toContain("records");
		expect(
			listed.filter(({ kind, payload }) => kind === "lens" && (payload as { check: unknown }).check === null),
		).toEqual([]);
		expect(sizes.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(relayLimits.bytes);
		expect(relay).toBe("taken");
	}, 60_000);

	it("whose batch passes 8 MiB, each record under 4 MiB, fails the round naming the bound and the batch's size", async () => {
		const store = new MemoryRecordStore({ payloads: reviewPayloads });
		const both = ["correctness", "contracts"];
		const { thrown, verdict, stored, listed } = await review(store, 698_300, 4, both, both);
		expect(thrown).toBeUndefined();
		expect(verdict?.status).toBe("not-reviewed");
		expect(stored.map(({ status }) => status)).toEqual(["not-reviewed"]);
		const reason = verdict?.notRun?.find(({ name }) => name === "records")?.reason ?? "";
		expect(reason).toContain(`past the relay's 8 MiB batch of ${relayLimits.bytes} bytes`);
		const total = Number(/come to (\d+) bytes/.exec(reason)?.[1]);
		expect(total).toBeGreaterThan(relayLimits.bytes);
		// Every record fit the store, so it is the batch alone that fails the round.
		expect(total).toBeLessThanOrEqual(2 * recordLimit + 64 * 1024);
		expect(listed).toEqual([]);
	});
});
