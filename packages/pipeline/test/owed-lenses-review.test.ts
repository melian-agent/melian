import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	Changeset,
	type CheckRecord,
	defaultConfig,
	Lens,
	type LensPayload,
	type MelianConfig,
	MemoryRecordStore,
	Revision,
	reviewPayloads,
	Standards,
} from "@melian-agent/core";
import {
	backgroundContext as context,
	createMemoryStorage,
	type Harness,
	type OwedRow,
	ReviewHarness,
	reviewChangeset,
	type TaskId,
} from "@melian-agent/pipeline";
import {
	createFakeModels,
	type FakeModels,
	fauxAssistantMessage,
	fauxToolCall,
	scriptConversations,
	scriptVerifier,
} from "@melian-agent/pipeline/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AdjudicationTaskInput } from "../src/adjudication.ts";
import { ReviewIndex } from "../src/review-index.ts";
import { verifierMarker } from "../src/verification-instructions.ts";
import { gitIn, isolatedGitEnv, writeFiles } from "./fixtures/repo.ts";

// A review handed an owed answer runs each lens on the files the answer owes it, and skips a lens owed nothing as
// covered, which the tier lets pass.

const correctness = "You are the correctness reviewer";
const ran: CheckRecord[] = [
	{ name: "guardrails", status: "ran" },
	{ name: "static.biome", status: "ran" },
	{ name: "static.tsc", status: "ran" },
];

let repo: string;
let fake: FakeModels;
let reviewHarness: ReviewHarness | undefined;
let harness: Harness;
let records: MemoryRecordStore;

beforeEach(() => {
	for (const [key, value] of Object.entries(isolatedGitEnv)) vi.stubEnv(key, value);
	repo = realpathSync(mkdtempSync(join(tmpdir(), "melian-owed-")));
	fake = createFakeModels({ models: [{ id: "orchestrator" }, { id: "light" }, { id: "medium" }, { id: "heavy" }] });
	records = new MemoryRecordStore({ payloads: reviewPayloads });
	gitIn(repo, "init", "--quiet", "--initial-branch=main");
	writeFiles(repo, { "src/a.ts": "export const a = 1;\n", "src/b.ts": "export const b = 1;\n" });
	gitIn(repo, "add", "--all");
	gitIn(repo, "commit", "--quiet", "-m", "base");
	gitIn(repo, "checkout", "--quiet", "-b", "feature");
	writeFiles(repo, { "src/a.ts": "export const a = 2;\n", "src/b.ts": "export const b = 2;\n" });
	gitIn(repo, "commit", "--quiet", "-am", "head");
});

afterEach(async () => {
	await reviewHarness?.close(context);
	reviewHarness = undefined;
	vi.unstubAllEnvs();
	rmSync(repo, { recursive: true, force: true });
});

async function review(
	owed: (version: string) => OwedRow[] | undefined,
	replies: Parameters<typeof scriptConversations>[1][number]["replies"] = [fauxAssistantMessage("Done.")],
	hash = "e".repeat(64),
	again = false,
	lensesStarted?: () => unknown,
) {
	const route = (id: string) => ({ model: `${fake.ref(id).provider}/${id}` });
	const config: MelianConfig = {
		...defaultConfig,
		tiers: { ...defaultConfig.tiers, full: ["guardrails", "static", "lens.correctness"] },
		models: { light: route("light"), medium: route("medium"), heavy: route("heavy") },
	};
	if (!again) {
		reviewHarness = await ReviewHarness.open(createMemoryStorage(), fake.review, { retry: false });
		harness = reviewHarness.harness;
		await harness.root(context, { agent: { model: fake.ref("orchestrator") } });
	}
	const requests = scriptConversations(fake, [
		{ match: correctness, replies },
		{
			match: verifierMarker,
			replies: Array.from(
				{ length: 4 },
				() => (messages: Parameters<typeof scriptVerifier>[0]) => scriptVerifier(messages),
			),
		},
	]);
	const changeset = await Changeset.resolve(repo, "main...feature");
	const policy = { kind: "revision", commit: changeset.revision.base } as const;
	const lenses = await Lens.load(repo, policy, changeset.revision.paths());
	const version = Lens.select(lenses, config, changeset.revision.paths()).find(
		({ lens }) => lens.name === "correctness",
	)!.lens.version;
	const rows = owed(version);
	const result = await reviewChangeset({
		harness,
		changeset,
		config,
		lenses,
		standards: await Standards.load(repo, policy, changeset.revision.paths()),
		models: fake.review,
		checks: ran,
		policy,
		records,
		...(lensesStarted === undefined ? {} : { lensesStarted }),
		...(rows === undefined ? {} : { owed: { rows, hash, basis: null } }),
	});
	return { result, requests: requests[correctness]!, verifier: requests[verifierMarker]!, changeset };
}

async function account() {
	const root = await harness.root(context);
	const index = await harness.snapshot(ReviewIndex, root.id, context);
	const revision = Revision.key({
		base: gitIn(repo, "merge-base", "main", "feature"),
		head: gitIn(repo, "rev-parse", "feature"),
	});
	const input = JSON.parse(index!.reviews[revision]!.adjudication!.input) as AdjudicationTaskInput;
	return { checks: input.checks.map(({ name, status }) => ({ name, status })), allowSkip: input.allowSkip };
}

const listed = (messages: readonly { role: string; content: unknown }[]) =>
	JSON.stringify(messages.filter(({ role }) => role === "user").map(({ content }) => content));

describe("a review with an owed answer", { timeout: 60_000 }, () => {
	it("runs a lens on the file the answer owes it alone, and records a read of another", async () => {
		const { result, requests, changeset } = await review(
			(version) => [
				{ key: "src/a.ts", lens: "correctness", version, owed: true },
				{ key: "src/b.ts", lens: "correctness", version, owed: false },
			],
			[
				fauxAssistantMessage(fauxToolCall("read_diff", { paths: ["src/b.ts"] }), { stopReason: "toolUse" }),
				fauxAssistantMessage("Done."),
			],
		);

		expect(listed(requests[0]!)).toContain("src/a.ts");
		expect(listed(requests[0]!)).not.toContain("src/b.ts");
		expect(result.verdict.status).toBe("passed");
		const shown = (await records.list(changeset.id))
			.filter(({ kind }) => kind === "lens")
			.flatMap(({ payload }) => (payload as LensPayload).delivery!.shown.map(({ path, policy }) => [path, policy]));
		// The read is stamped with the file's digest under the full selection, as a review with no answer stamps it.
		expect(shown).toContainEqual(["src/b.ts", expect.stringMatching(/^[0-9a-f]{64}$/)]);
	});

	it("skips a lens the answer owes nothing as covered, and passes", async () => {
		const { result, requests } = await review((version) => [
			{ key: "src/a.ts", lens: "correctness", version, owed: false },
			{ key: "src/b.ts", lens: "correctness", version, owed: false },
		]);

		expect(requests).toEqual([]);
		expect(await account()).toEqual({
			checks: [
				...ran.map(({ name, status }) => ({ name, status })),
				{ name: "lens.correctness", status: "skipped" },
			],
			allowSkip: ["lens.correctness"],
		});
		expect(result.verdict.notRun).toContainEqual({
			name: "lens.correctness",
			status: "skipped",
			reason: "the owed answer owes it no file",
			cause: "covered",
		});
		expect(result.verdict.status).toBe("passed");
	});

	it("ends an earlier attempt's live lens run once the answer owes no lens a file, before it decides", async () => {
		const rows = (owed: boolean) => (version: string) =>
			["src/a.ts", "src/b.ts"].map((key) => ({ key, lens: "correctness", version, owed }));
		let asked = () => {};
		let release = () => {};
		const waiting = new Promise<void>((resolve) => {
			asked = resolve;
		});
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		// The first attempt's lens is still waiting on its model when the second attempt starts.
		const first = review(rows(true), [
			async () => {
				asked();
				await held;
				return fauxAssistantMessage("Done.");
			},
		]).catch((error: unknown) => error);
		try {
			await waiting;
			const root = await harness.root(context);
			const revision = Revision.key((await Changeset.resolve(repo, "main...feature")).revision);
			const entry = async () => (await harness.snapshot(ReviewIndex, root.id, context))!.reviews[revision]!;
			const live = (await entry()).task as TaskId;
			const { result } = await review(rows(false), [], "f".repeat(64), true);

			expect(result.verdict.status).toBe("passed");
			// The abort refuses whatever the run commits next, though its model answers.
			release();
			expect((await harness.waitForTask(live, context)).state.outcome.status).toBe("aborted");
			expect((await entry()).task).toBeUndefined();
		} finally {
			release();
			await first;
		}
	});

	it("keeps an earlier attempt's finished lens run named until a review that runs no lens decides", async () => {
		const rows = (owed: boolean) => (version: string) =>
			["src/a.ts", "src/b.ts"].map((key) => ({ key, lens: "correctness", version, owed }));
		await review(rows(true));
		const root = await harness.root(context);
		const revision = Revision.key((await Changeset.resolve(repo, "main...feature")).revision);
		const task = async () => (await harness.snapshot(ReviewIndex, root.id, context))!.reviews[revision]!.task;
		const finished = await task();
		const named: unknown[] = [];
		await review(rows(false), [], "f".repeat(64), true, async () => named.push(await task()));

		expect(finished).toBeDefined();
		expect(named).toEqual([finished]);
	});

	it("asks a lens again under another answer's hash, and attaches under the same", async () => {
		const rows = (version: string) => [{ key: "src/a.ts", lens: "correctness", version, owed: true }];
		const first = await review(rows, undefined, "e".repeat(64));
		const same = await review(rows, undefined, "e".repeat(64), true);
		const other = await review(rows, undefined, "f".repeat(64), true);
		const none = await review(() => undefined, undefined, undefined, true);

		expect([first, same, other, none].map(({ requests }) => requests.length)).toEqual([1, 0, 1, 1]);
	});

	it("asks the verifier again under another answer's hash", async () => {
		const rows = (version: string) => [{ key: "src/a.ts", lens: "correctness", version, owed: true }];
		const finding = fauxAssistantMessage(
			fauxToolCall("report_finding", {
				file: "src/a.ts",
				line: 1,
				rule: "null-dereference",
				severity: "P1",
				explanation: { what: "a is wrong.", why: "The change set it to 2.", fix: "Set it back." },
				failureScenario: "Reading a gives 2 where callers expect 1.",
				evidence: [{ file: "src/a.ts", line: 1, role: "cause" }],
			}),
			{ stopReason: "toolUse" },
		);
		const replies = () => [finding, fauxAssistantMessage("Done.")];
		const first = await review(rows, replies(), "e".repeat(64));
		const other = await review(rows, replies(), "f".repeat(64), true);

		expect(first.result.findings.map(({ ruleId }) => ruleId)).toEqual(["null-dereference"]);
		expect([first, other].map(({ verifier }) => verifier.length > 0)).toEqual([true, true]);
	});

	it("runs every lens over every file without an answer", async () => {
		const { requests } = await review(() => undefined);

		expect(listed(requests[0]!)).toContain("src/a.ts");
		expect(listed(requests[0]!)).toContain("src/b.ts");
	});
});
