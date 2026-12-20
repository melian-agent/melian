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
} from "@melian-agent/pipeline";
import {
	createFakeModels,
	type FakeModels,
	fauxAssistantMessage,
	fauxToolCall,
	scriptConversations,
} from "@melian-agent/pipeline/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AdjudicationTaskInput } from "../src/adjudication.ts";
import { ReviewIndex } from "../src/review-index.ts";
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

async function review(owed: (version: string) => OwedRow[] | undefined, replies = [fauxAssistantMessage("Done.")]) {
	const route = (id: string) => ({ model: `${fake.ref(id).provider}/${id}` });
	const config: MelianConfig = {
		...defaultConfig,
		tiers: { ...defaultConfig.tiers, full: ["guardrails", "static", "lens.correctness"] },
		models: { light: route("light"), medium: route("medium"), heavy: route("heavy") },
	};
	reviewHarness = await ReviewHarness.open(createMemoryStorage(), fake.review, { retry: false });
	harness = reviewHarness.harness;
	await harness.root(context, { agent: { model: fake.ref("orchestrator") } });
	const requests = scriptConversations(fake, [{ match: correctness, replies }]);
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
		...(rows === undefined ? {} : { owed: { rows } }),
	});
	return { result, requests: requests[correctness]!, changeset };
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

describe("a review with an owed answer", () => {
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
			.map(({ payload }) => (payload as LensPayload).delivery?.shown.map(({ path, policy }) => [path, policy]));
		// The read is stamped with the file's digest under the full selection, as a review with no answer stamps it.
		expect(shown).toContainEqual([["src/b.ts", expect.stringMatching(/^[0-9a-f]{64}$/)]]);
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

	it("runs every lens over every file without an answer", async () => {
		const { requests } = await review(() => undefined);

		expect(listed(requests[0]!)).toContain("src/a.ts");
		expect(listed(requests[0]!)).toContain("src/b.ts");
	});
});
