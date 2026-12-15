import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	Adjudication,
	ComparisonError,
	defaultConfig,
	ExternalFinding,
	Finding,
	Revision,
	type Verdict,
} from "@melian-agent/core";
import {
	CompareHarness,
	ComparisonReader,
	backgroundContext as context,
	createMemoryStorage,
	MembershipReader,
	openSqliteStorage,
	type RecordComparisonAct,
	RecordComparisonError,
	RecordComparisons,
	RecordComparisonsDocument,
	RecordedComparison,
	RoundReader,
	type Storage,
} from "@melian-agent/pipeline";
import { createFakeModels } from "@melian-agent/pipeline/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ComparisonDocument } from "../src/compare.ts";

const round = { id: "c".repeat(64), base: "a".repeat(40), head: "b".repeat(40) };

const evalAt = (startLine: number, snippet: string) =>
	Finding.create({
		rule: "no-eval",
		message: "eval runs request input",
		file: "src/run.ts",
		startLine,
		snippet,
		occurrence: 0,
		cause: "introduced",
		severity: "P1",
		explanation: { what: "eval", whyHere: "here", whatToDo: "parse" },
		source: { check: "lens.correctness", version: "1" },
	});

const verdictOf = (...findings: Finding[]): Verdict =>
	new Adjudication({ findings, manifest: [], checks: [], config: defaultConfig }).adjudicate();

const atTwelve = evalAt(12, "eval(input)");
const atForty = evalAt(40, "eval(other)");

function codex(line: number, position: number): ExternalFinding {
	return ExternalFinding.create({
		reviewer: { name: "codex" },
		file: "src/run.ts",
		line,
		title: `finding at ${line}`,
		body: "body",
		source: { kind: "file", path: "codex.json", position },
	});
}

const importing = (at: string, ...findings: ExternalFinding[]): Extract<RecordComparisonAct, { kind: "import" }> => ({
	kind: "import",
	at,
	source: "file:codex.json",
	findings: findings.map((each) => each.toJSON()),
	skippedBodies: 0,
});

const judging = (at: string, finding: string, verdict: "valid" | "noise" = "noise"): RecordComparisonAct => ({
	kind: "adjudicate",
	at,
	finding,
	judgement: { verdict, by: "Maintainer <m@example.com>", at, ...(verdict === "valid" ? { reason: "no-owner" } : {}) },
});

let directory: string;
const open: CompareHarness[] = [];

beforeEach(() => {
	directory = realpathSync(mkdtempSync(join(tmpdir(), "melian-record-comparisons-")));
});

afterEach(async () => {
	for (const harness of open.splice(0)) await harness.close(context);
	rmSync(directory, { recursive: true, force: true });
});

async function harnessOver(storage: Storage = createMemoryStorage()): Promise<CompareHarness> {
	const harness = await CompareHarness.open(storage, createFakeModels().review, "change");
	open.push(harness);
	return harness;
}

describe("RecordedComparison.fold", () => {
	it("matches an imported finding by site against the verdict, and takes a judgement", () => {
		const verdict = verdictOf(atTwelve, atForty);
		const near = codex(13, 0);
		const folded = RecordedComparison.fold(
			round,
			[importing("2026-12-16T01:00:00.000Z", near), judging("2026-12-16T02:00:00.000Z", near.id)],
			verdict,
		);

		expect(folded.comparison.effectiveMatches()).toEqual([
			{ external: near.id, melian: atTwelve.properties.id, kind: "site" },
		]);
		expect(folded.comparison.melianFindings()).toEqual([atTwelve.properties.id, atForty.properties.id]);
		expect(folded.comparison.adjudication(near.id)?.current.verdict).toBe("noise");
		expect(folded.setAside()).toEqual([]);
	});

	it("gives one comparison for the same acts in any arrival order", () => {
		const verdict = verdictOf(atTwelve, atForty);
		const first = codex(13, 0);
		const second = codex(80, 1);
		const acts = [
			importing("2026-12-16T01:00:00.000Z", first),
			importing("2026-12-16T03:00:00.000Z", first, second),
			judging("2026-12-16T02:00:00.000Z", first.id, "noise"),
			judging("2026-12-16T04:00:00.000Z", first.id, "valid"),
			// Two acts at one instant are told apart by their bytes, never by where they sit.
			judging("2026-12-16T05:00:00.000Z", second.id, "noise"),
			judging("2026-12-16T05:00:00.000Z", second.id, "valid"),
		];

		const forward = RecordedComparison.fold(round, acts, verdict);
		const backward = RecordedComparison.fold(round, [...acts].reverse(), verdict);

		expect(backward.comparison.toJSON()).toEqual(forward.comparison.toJSON());
		expect(forward.comparison.adjudication(first.id)?.current.verdict).toBe("valid");
		expect(forward.comparison.adjudication(first.id)?.history.map((each) => each.verdict)).toEqual(["noise"]);
	});

	it("sets aside a judgement of a finding the verdict no longer shows, and keeps the rest", () => {
		const kept = judging("2026-12-16T01:00:00.000Z", atTwelve.properties.id);
		const gone = judging("2026-12-16T02:00:00.000Z", atForty.properties.id);

		const folded = RecordedComparison.fold(round, [kept, gone], verdictOf(atTwelve));

		expect(folded.setAside()).toEqual([gone]);
		expect(Object.keys(folded.comparison.adjudications())).toEqual([atTwelve.properties.id]);
	});

	it("names each head an import reported once, and none for an import that reported none", () => {
		const acts: RecordComparisonAct[] = [
			{ ...importing("2026-12-16T01:00:00.000Z", codex(13, 0)), head: round.head },
			{
				...importing("2026-12-16T02:00:00.000Z", codex(13, 0)),
				head: round.head,
				source: "github:coderabbitai[bot]",
			},
			importing("2026-12-16T03:00:00.000Z", codex(80, 1)),
		];

		expect(RecordedComparison.fold(round, acts, verdictOf(atTwelve)).reportedHeads()).toEqual([round.head]);
		expect(RecordedComparison.fold(round, [acts[2]!], verdictOf(atTwelve)).reportedHeads()).toEqual([]);
	});
});

describe("RecordComparisons", () => {
	it("appends acts and reads them back, folding to what append returned", async () => {
		const harness = await harnessOver();
		const verdict = verdictOf(atTwelve);
		const near = codex(13, 0);

		const appended = await RecordComparisons.of(harness).append(
			round,
			[importing("2026-12-16T01:00:00.000Z", near)],
			verdict,
		);
		await RecordComparisons.of(harness).append(round, [judging("2026-12-16T02:00:00.000Z", near.id)], verdict);

		const stored = (
			await harness.harness.snapshot(RecordComparisonsDocument, (await harness.harness.root(context)).id, context)
		)?.rounds[round.id];
		expect(stored?.acts.map((act) => act.kind)).toEqual(["import", "adjudicate"]);
		expect(stored).toMatchObject({ base: round.base, head: round.head });
		expect(appended.comparison.effectiveMatches()).toHaveLength(1);
	});

	it("refuses an act the comparison cannot take, and stores nothing", async () => {
		const harness = await harnessOver();

		await expect(
			RecordComparisons.of(harness).append(
				round,
				[judging("2026-12-16T01:00:00.000Z", "f".repeat(16))],
				verdictOf(atTwelve),
			),
		).rejects.toBeInstanceOf(ComparisonError);

		expect(
			await harness.harness.snapshot(RecordComparisonsDocument, (await harness.harness.root(context)).id, context),
		).toEqual(undefined);
	});

	it("refuses a revision this storage compares against a round it reviewed itself", async () => {
		const harness = await harnessOver();
		const root = await harness.harness.root(context);
		await root.commit(async (tx) => {
			const document = await tx.doc(ComparisonDocument, root.id);
			document.comparisons = {
				"change.r1": { ...round, external: {}, melian: [], matches: [], unmatches: [], imports: {} },
			};
		}, context);

		const refused = RecordComparisons.of(harness).append(
			round,
			[importing("2026-12-16T01:00:00.000Z", codex(13, 0))],
			verdictOf(atTwelve),
		);

		await expect(refused).rejects.toBeInstanceOf(RecordComparisonError);
		await expect(refused).rejects.toMatchObject({ code: "otherComparison" });
	});

	it("refuses a revision this storage compares unattributed", async () => {
		const harness = await harnessOver();
		const root = await harness.harness.root(context);
		await root.commit(async (tx) => {
			const document = await tx.doc(ComparisonDocument, root.id);
			document.unattributed = {
				[Revision.key(round)]: { ...round, external: {}, melian: [], matches: [], unmatches: [], imports: {} },
			};
		}, context);

		await expect(RecordComparisons.of(harness).append(round, [], verdictOf(atTwelve))).rejects.toMatchObject({
			code: "otherComparison",
		});
	});

	it("refuses a second round at one revision, and takes another revision", async () => {
		const harness = await harnessOver();
		const records = RecordComparisons.of(harness);
		await records.append(round, [importing("2026-12-16T01:00:00.000Z", codex(13, 0))], verdictOf(atTwelve));

		await expect(records.append({ ...round, id: "d".repeat(64) }, [], verdictOf(atTwelve))).rejects.toMatchObject({
			code: "otherComparison",
			message: expect.stringContaining(round.id),
		});
		await records.append({ ...round, id: "d".repeat(64), head: "e".repeat(40) }, [], verdictOf(atTwelve));
		expect(await records.holds(Revision.key({ base: round.base, head: "e".repeat(40) }))).toBe("d".repeat(64));
		expect(await records.holds(Revision.key({ base: round.base, head: "f".repeat(40) }))).toBeUndefined();
	});

	it("reads its acts back after the storage is reopened", async () => {
		const path = join(directory, "change.sqlite");
		const harness = await harnessOver(await openSqliteStorage(path));
		const near = codex(13, 0);
		const acts = [importing("2026-12-16T01:00:00.000Z", near), judging("2026-12-16T02:00:00.000Z", near.id)];
		const written = await RecordComparisons.of(harness).append(round, acts, verdictOf(atTwelve));
		await harness.close(context);
		open.splice(0);

		const storage = await openSqliteStorage(path);
		try {
			const read = await RecordComparisons.read(storage);
			expect(read).toEqual({ [round.id]: { ...round, acts } });
			expect(RecordedComparison.fold(round, read[round.id]!.acts, verdictOf(atTwelve)).comparison.toJSON()).toEqual(
				written.comparison.toJSON(),
			);
		} finally {
			await storage.close(context);
		}
	});

	it("adds no round, comparison or membership candidate for the readers of the local documents", async () => {
		const path = join(directory, "change.sqlite");
		const harness = await harnessOver(await openSqliteStorage(path));
		await RecordComparisons.of(harness).append(
			round,
			[importing("2026-12-16T01:00:00.000Z", codex(13, 0))],
			verdictOf(atTwelve),
		);
		await harness.close(context);
		open.splice(0);

		const storage = await openSqliteStorage(path);
		try {
			expect(await new RoundReader(storage).read("change")).toEqual([]);
			expect(await ComparisonReader.open(storage).read("change")).toEqual([]);
			expect(await MembershipReader.open(storage).candidates("change")).toEqual([]);
		} finally {
			await storage.close(context);
		}
	});

	it("refuses a document a newer Melian wrote", async () => {
		const storage = createMemoryStorage();
		const harness = await harnessOver(storage);
		await RecordComparisons.of(harness).append(round, [], verdictOf(atTwelve));
		const read = storage.document.bind(storage);
		vi.spyOn(storage, "document").mockImplementation(async (...args) => {
			const document = await read(...args);
			return document === undefined ? undefined : { ...document, version: 2 };
		});

		await expect(RecordComparisons.read(storage)).rejects.toMatchObject({ code: "unreadable" });
	});
});
