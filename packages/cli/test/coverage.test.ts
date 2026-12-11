import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { Adjudication, Changeset, defaultConfig, Finding, Lens, Revision, Standards } from "@melian-agent/core";
import {
	CoverageWriter,
	backgroundContext as context,
	FilePolicies,
	FindingCitation,
	openReviewHarness,
	openSqliteStorage,
	TreePairs,
} from "@melian-agent/pipeline";
import { createFakeModels } from "@melian-agent/pipeline/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { builtBy } from "../../pipeline/src/built-by.ts";
import { RoundsDocument, RoundWriter } from "../../pipeline/src/rounds.ts";
import { SummaryTask } from "../../pipeline/src/summarize.ts";
import { commit, createRepository, gitIn, removeRepository } from "../../pipeline/test/fixtures/repo.ts";
import type { Io } from "../src/commands.ts";
import { main } from "../src/main.ts";
import * as repository from "../src/repository.ts";

let repo: string;
let path: string;
let io: Io & { stdout: ReturnType<typeof vi.fn<(text: string) => void>> };

beforeEach(() => {
	repo = createRepository();
	commit(repo, {
		"melian.yaml":
			"tiers:\n  full: [lens.correctness]\nmodels:\n  medium: { model: fake/medium }\n  heavy: { model: fake/heavy }\n",
		"a.ts": "a\n",
		"b.ts": "b\n",
	});
	gitIn(repo, "checkout", "--quiet", "-b", "feature");
	commit(repo, { "a.ts": "a2\n", "b.ts": "b2\n" });
	path = join(repo, "state.sqlite");
	io = {
		cwd: repo,
		env: { XDG_CONFIG_HOME: join(repo, "config"), PI_CODING_AGENT_DIR: join(repo, "pi") },
		color: false,
		stdout: vi.fn<(text: string) => void>(),
		stderr: vi.fn<(text: string) => void>(),
	};
	vi.spyOn(repository, "storagePath").mockResolvedValue(path);
});

afterEach(() => {
	vi.restoreAllMocks();
	removeRepository(repo);
});

const printed = () => io.stdout.mock.calls.map(([text]) => text).join("");

// One round with a verdict that records `key` read at careful, under the digest a band of `floor` gives it.
async function stage(floor: "quick" | "careful", key = "a.ts") {
	const changeset = await Changeset.resolve(repo, "main...feature");
	const policy = { kind: "revision", commit: changeset.revision.base } as const;
	const policies = await FilePolicies.read({
		changeset,
		policy,
		lenses: await Lens.load(repo, policy, changeset.revision.paths()),
		tier: "full",
		standards: await Standards.load(repo, policy, changeset.revision.paths()),
		floor,
	});
	const fake = createFakeModels();
	const review = await openReviewHarness(await openSqliteStorage(path), fake.review);
	const root = await review.harness.root(context, { agent: { model: fake.ref() } });
	await root.commit(async (tx) => {
		const revision = Revision.key(changeset.revision);
		await new RoundWriter(tx, root.id).mint(revision, 1, new Date(0).toISOString());
		const round = (await tx.doc(RoundsDocument, root.id)).current[revision]!;
		const writer = new CoverageWriter(tx, root.id);
		await writer.begin(round, {
			changeset: changeset.id,
			mergeBases: await changeset.mergeBases(),
			pairs: await TreePairs.ofChange(changeset),
		});
		await writer.stage(round, "correctness", key, {
			level: "careful",
			digest: policies.digest(key, "correctness")!.value,
			model: "fake/heavy",
		});
		await writer.promote(round, [], undefined);
	}, context);
	await review.close(context);
}

describe("melian coverage", { timeout: 60_000 }, () => {
	it("owes every file to every lens when nothing is stored", async () => {
		expect(await main(["coverage", "main...feature"], io)).toBe(0);

		expect(printed()).toBe("a.ts  correctness  owed: noRecord\nb.ts  correctness  owed: noRecord\n");
	});

	it("reads the rounds a store holds, and prints rows as JSON", async () => {
		await stage("quick");

		expect(await main(["coverage", "main...feature", "--json"], io)).toBe(0);

		expect(JSON.parse(printed())).toEqual([
			{ key: "a.ts", lens: "correctness", owed: false, reasons: [] },
			{ key: "b.ts", lens: "correctness", owed: true, reasons: ["noRecord"] },
		]);
	});

	// A review of a range whose head is checked out trusts the head and holds bands to quick; with the head elsewhere it
	// reads policy from the base and holds them to careful. The floor is hashed, so coverage must read the review's.
	it.each([
		{ head: "checked out", floor: "quick", other: "careful" },
		{ head: "not checked out", floor: "careful", other: "quick" },
	] as const)(
		"reads a file covered under the floor a review takes with the head $head",
		async ({ head, floor, other }) => {
			if (head === "not checked out") gitIn(repo, "checkout", "--quiet", "main");
			await stage(floor, "a.ts");
			await stage(other, "b.ts");

			expect(await main(["coverage", "main...feature", "--json"], io)).toBe(0);

			expect(JSON.parse(printed())).toEqual([
				{ key: "a.ts", lens: "correctness", owed: false, reasons: [] },
				{ key: "b.ts", lens: "correctness", owed: true, reasons: ["digest"] },
			]);
		},
	);

	const mergeMain = (files: Record<string, string>) => {
		gitIn(repo, "checkout", "--quiet", "main");
		commit(repo, files);
		gitIn(repo, "checkout", "--quiet", "feature");
		gitIn(repo, "merge", "--quiet", "--no-edit", "main");
	};

	// A finding the correctness lens reported on `file`, citing `lib/x.ts` beside it.
	const reported = (file: string) =>
		Finding.create({
			rule: "wrong-result",
			message: "wrong",
			file,
			startLine: 1,
			snippet: "a2",
			occurrence: 0,
			cause: "introduced",
			failureScenario: "it fails",
			evidence: [
				{ file, startLine: 1, role: "cause", revision: "head", snippet: "a2" },
				{ file: "lib/x.ts", startLine: 1, role: "context", revision: "head", snippet: "x" },
			],
			severity: "P2",
			explanation: { what: "wrong", whyHere: "here", whatToDo: "fix" },
			source: { check: "lens.correctness", version: "1" },
		});

	// The stored verdict of an adjudication of `findings`, with them moved to `bucket`.
	const verdictOf = (findings: Finding[], bucket: "findings" | "dismissed" | "refuted" = "findings") => {
		const stored = JSON.parse(
			JSON.stringify(
				new Adjudication({ findings, manifest: [], checks: [], config: defaultConfig }).adjudicate().toJSON(),
			),
		);
		if (bucket === "findings") return stored;
		const moved = Object.values(stored.findings).flat();
		return {
			...stored,
			findings: Object.fromEntries(Object.keys(stored.findings).map((key) => [key, []])),
			[bucket]: moved,
		};
	};

	it.each(["findings", "dismissed", "refuted"] as const)(
		"owes a file to the lens whose finding on it, in the verdict's %s, cites a file a merge of main then changed",
		async (bucket) => {
			mergeMain({ "lib/x.ts": "x\n" });
			const changeset = await Changeset.resolve(repo, "main...feature");
			const finding = reported("a.ts");
			const fake = createFakeModels();
			const review = await openReviewHarness(await openSqliteStorage(path), fake.review);
			const root = await review.harness.root(context, { agent: { model: fake.ref() } });
			await root.commit(async (tx) => {
				const revision = Revision.key(changeset.revision);
				await new RoundWriter(tx, root.id).mint(revision, 1, new Date(0).toISOString());
				const round = (await tx.doc(RoundsDocument, root.id)).current[revision]!;
				(await tx.doc(RoundsDocument, root.id)).items[round]!.verdict = verdictOf([finding], bucket);
				const writer = new CoverageWriter(tx, root.id);
				await writer.begin(round, {
					changeset: changeset.id,
					mergeBases: await changeset.mergeBases(),
					pairs: await TreePairs.ofChange(changeset),
				});
				const { base, head } = changeset.revision;
				const cited = await TreePairs.ofPaths(repo, base, head, ["a.ts", "lib/x.ts"]);
				await writer.promote(round, [FindingCitation.from(finding)], cited);
			}, context);
			await review.close(context);
			mergeMain({ "lib/x.ts": "x2\n" });

			expect(await main(["coverage", "main...feature", "--json"], io)).toBe(0);

			expect(JSON.parse(printed())).toEqual([
				{ key: "a.ts", lens: "correctness", owed: true, reasons: ["noRecord", "changedFinding"] },
				{ key: "b.ts", lens: "correctness", owed: true, reasons: ["noRecord"] },
			]);
		},
	);

	it("reads the findings of the latest decided minted round alone", async () => {
		const fake = createFakeModels();
		const review = await openReviewHarness(await openSqliteStorage(path), fake.review);
		const root = await review.harness.root(context, { agent: { model: fake.ref() } });
		// No promotion stores a citation, so every finding the command reads sends its file back to its lens. The round
		// minted first is dated last, an undecided round is newer still, and a legacy round has no date.
		await root.commit(async (tx) => {
			const writer = new RoundWriter(tx, root.id);
			const rounds = await tx.doc(RoundsDocument, root.id);
			const mint = async (revision: string, at: string, verdict?: unknown) => {
				await writer.mint(revision, 1, at);
				if (verdict !== undefined) rounds.items[rounds.current[revision]!]!.verdict = verdict as never;
			};
			await mint("base..one", "2026-01-02T00:00:00.000Z", verdictOf([reported("a.ts")]));
			await mint("base..two", "2026-01-01T00:00:00.000Z", verdictOf([reported("b.ts")]));
			await mint("base..three", "2026-01-03T00:00:00.000Z");
			rounds.items.klegacy = {
				base: "base",
				head: "legacy",
				tasks: [],
				verdict: verdictOf([reported("b.ts")]),
			};
		}, context);
		await review.close(context);

		expect(await main(["coverage", "main...feature", "--json"], io)).toBe(0);

		expect(JSON.parse(printed())).toEqual([
			{ key: "a.ts", lens: "correctness", owed: true, reasons: ["noRecord", "changedFinding"] },
			{ key: "b.ts", lens: "correctness", owed: true, reasons: ["noRecord"] },
		]);
	});

	it("reads committed policy, not the working tree's, for a range whose head is checked out", async () => {
		await stage("quick");
		writeFileSync(
			join(repo, "melian.yaml"),
			"tiers:\n  full: [lens.correctness]\nmodels:\n  medium: { model: fake/medium }\n  heavy: { model: fake/other }\n",
		);

		expect(await main(["coverage", "main...feature", "--json"], io)).toBe(0);

		expect(JSON.parse(printed())).toEqual([
			{ key: "a.ts", lens: "correctness", owed: false, reasons: [] },
			{ key: "b.ts", lens: "correctness", owed: true, reasons: ["noRecord"] },
		]);
	});

	it("prints a file name's control and separator characters as escapes, in text and JSON", async () => {
		const names = ["\u001b", "\u202e", "\u0085", "\u2028"].map((char) => `x${char}.ts`);
		commit(repo, Object.fromEntries(names.map((name) => [name, "x\n"])));
		const raw = /[\u001b\u202e\u0085\u2028]/;

		expect(await main(["coverage", "main...feature"], io)).toBe(0);
		const text = printed();
		io.stdout.mockClear();
		expect(await main(["coverage", "main...feature", "--json"], io)).toBe(0);
		const json = printed();

		expect(raw.test(text)).toBe(false);
		expect(text).toContain("x\\u001b.ts  correctness  owed: noRecord\n");
		expect(text).toContain("x\\u2028.ts  correctness  owed: noRecord\n");
		expect(raw.test(json)).toBe(false);
		expect((JSON.parse(json) as { key: string }[]).map(({ key }) => key)).toEqual(expect.arrayContaining(names));
	});

	it("leaves a stored walkthrough task live, since it reads the store without opening a review", async () => {
		await stage("quick");
		const changeset = await Changeset.resolve(repo, "main...feature");
		const fake = createFakeModels();
		const review = await openReviewHarness(await openSqliteStorage(path), fake.review);
		const root = await review.harness.root(context, { agent: { model: fake.ref() } });
		const task = await root.commit(
			(tx) =>
				tx.createTask(
					SummaryTask,
					{
						...builtBy("walkthrough"),
						root: root.id,
						revision: Revision.key(changeset.revision),
						prompt: "Summarise the change.",
						model: fake.ref(),
						paths: ["a.ts"],
					},
					{ ownership: { kind: "conversation" } },
				),
			context,
		);
		await review.close(context);

		expect(await main(["coverage", "main...feature", "--json"], io)).toBe(0);

		expect(JSON.parse(printed())).toEqual([
			{ key: "a.ts", lens: "correctness", owed: false, reasons: [] },
			{ key: "b.ts", lens: "correctness", owed: true, reasons: ["noRecord"] },
		]);
		const storage = await openSqliteStorage(path);
		const record = await storage.task(task, context);
		await storage.close(context);
		expect(record).toMatchObject({ abortRequested: false, state: { status: "pending" } });
	});

	it("takes one range or pull request", async () => {
		expect(await main(["coverage"], io)).toBe(64);
		expect(await main(["coverage", "main", "feature"], io)).toBe(64);
	});
});
