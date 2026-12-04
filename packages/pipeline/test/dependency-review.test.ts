import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	Changeset,
	type CheckRecord,
	type DependencySource,
	defaultConfig,
	type FetchedDependency,
	Lens,
	type MelianConfig,
} from "@melian-agent/core";
import {
	backgroundContext as context,
	createMemoryStorage,
	type Message,
	openSqliteStorage,
	ReviewHarness,
	reviewChangeset,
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
import type { ReviewState } from "../src/lens-tools.ts";
import { ReviewIndex } from "../src/review-index.ts";
import { verifierMarker } from "../src/verification-instructions.ts";
import { gitIn, isolatedGitEnv, writeFiles } from "./fixtures/repo.ts";

const correctness = "You are the correctness reviewer";

let repo: string;
let fake: FakeModels;
let reviewHarness: ReviewHarness | undefined;
let fetched: FetchedDependency;
let packageCommit: string;
let origins: readonly string[] | undefined;

beforeEach(() => {
	for (const [key, value] of Object.entries(isolatedGitEnv)) vi.stubEnv(key, value);
	repo = realpathSync(mkdtempSync(join(tmpdir(), "melian-dependency-")));
	gitIn(repo, "init", "--quiet", "--initial-branch=package");
	writeFiles(repo, { "index.js": "module.exports = 'pad';\n" });
	gitIn(repo, "add", "--all");
	gitIn(repo, "commit", "--quiet", "-m", "package");
	packageCommit = gitIn(repo, "rev-parse", "HEAD");
	origins = ["default https://registry.example"];
	gitIn(repo, "checkout", "--quiet", "--orphan", "main");
	gitIn(repo, "rm", "-rqf", ".");
	writeFiles(repo, {
		"src/app.ts": "export const app = 1;\n",
		"package-lock.json": JSON.stringify({
			lockfileVersion: 3,
			packages: { "node_modules/left-pad": { version: "1.0.0", integrity: "sha512-x" } },
		}),
	});
	gitIn(repo, "add", "--all");
	gitIn(repo, "commit", "--quiet", "-m", "base");
	gitIn(repo, "checkout", "--quiet", "-b", "feature");
	writeFiles(repo, { "src/app.ts": "export const app = 2;\n" });
	gitIn(repo, "commit", "--quiet", "-am", "head");
	fake = createFakeModels({ models: [{ id: "orchestrator" }, { id: "heavy" }, { id: "judge" }] });
});

afterEach(async () => {
	await reviewHarness?.close(context);
	reviewHarness = undefined;
	vi.unstubAllEnvs();
	rmSync(repo, { recursive: true, force: true });
});

const npm: DependencySource = {
	ecosystem: "npm",
	pins: async () => ({ pins: [{ ecosystem: "npm", name: "left-pad", version: "1.0.0", hash: "sha512-x" }] }),
	fetch: async () => fetched,
	registries: async () => origins,
};

const ran: CheckRecord[] = [
	{ name: "guardrails", status: "ran" },
	{ name: "static.biome", status: "ran" },
	{ name: "static.tsc", status: "ran" },
];

const read = (name: string) =>
	fauxAssistantMessage(fauxToolCall("read_file", { path: "index.js", dependency: { name } }), {
		stopReason: "toolUse",
	});
const readPad = () => read("left-pad");

const finding = {
	file: "src/app.ts",
	line: 1,
	rule: "null-dereference",
	severity: "P1",
	explanation: { what: "app is 2.", why: "This change set it.", fix: "Set it back." },
	failureScenario: "Importing app reads 2 where its callers expect 1.",
	evidence: [{ file: "src/app.ts", line: 1, role: "cause" }],
};

// With `verifying`, the lens reports a finding and the verifier, not the lens, reads the dependency.
async function review(verifying = false, lensReplies = [readPad(), fauxAssistantMessage("Done.")]) {
	const heavy = fake.ref("heavy");
	const judge = fake.ref("judge");
	const config: MelianConfig = {
		...defaultConfig,
		tiers: { ...defaultConfig.tiers, full: ["guardrails", "static", "lens.correctness"] },
		models: {
			heavy: { model: `${heavy.provider}/${heavy.modelId}` },
			verifier: { model: `${judge.provider}/${judge.modelId}`, fallbacks: [] },
		},
	};
	const requests = scriptConversations(fake, [
		{
			match: correctness,
			replies: verifying
				? [
						fauxAssistantMessage(fauxToolCall("report_finding", finding), { stopReason: "toolUse" }),
						fauxAssistantMessage("Done."),
					]
				: lensReplies,
		},
		{
			match: verifierMarker,
			// Each verifier conversation reads the dependency once, then judges.
			replies: Array.from(
				{ length: 12 },
				() => (messages: readonly Message[]) =>
					messages.some(
						(message) =>
							message.role === "assistant" &&
							message.content.some((block) => block.type === "toolCall" && block.name === "read_file"),
					)
						? scriptVerifier(messages)
						: readPad(),
			),
		},
	]);
	const changeset = await Changeset.resolve(repo, "main...feature");
	const policy = { kind: "revision", commit: changeset.revision.base } as const;
	const reviewed = await reviewChangeset({
		harness: reviewHarness!,
		changeset,
		config,
		lenses: await Lens.load(repo, policy, changeset.revision.paths()),
		standards: [],
		models: fake.review,
		checks: ran,
		policy,
	});
	return { ...reviewed, verifierAsked: requests[verifierMarker]?.length ?? 0, lensAsked: requests[correctness] ?? [] };
}

// The lens task of the first review the harness indexed.
async function lensTask() {
	const harness = reviewHarness!.harness;
	const root = (await harness.root(context)).id;
	const entry = Object.values((await harness.snapshot(ReviewIndex, root, context))!.reviews)[0]!;
	const task = await harness.getTask(entry.task as Parameters<typeof harness.getTask>[0], context);
	return task as unknown as { input: { revision: ReviewState }; state: { outcome: unknown } };
}

// The outcome the one lens of the last review stored.
async function lensOutcome(): Promise<Record<string, unknown>> {
	const task = await lensTask();
	return Object.values((task.state.outcome as { result: Record<string, Record<string, unknown>> }).result)[0]!;
}

describe("a lens run that read a dependency", () => {
	beforeEach(async () => {
		reviewHarness = await ReviewHarness.open(createMemoryStorage(), fake.review, {
			retry: false,
			dependencySources: [npm],
		});
		await reviewHarness.harness.root(context, { agent: { model: fake.ref("orchestrator") } });
	});

	it("is reused by the next review when the dependency was read", async () => {
		fetched = {
			repoRoot: repo,
			commit: packageCommit,
			registry: "https://registry.example",
			headConfigured: false,
			hashAlgorithm: "sha512",
		};
		await review();
		expect(await lensOutcome()).not.toHaveProperty("unread");
		const calls = fake.provider.state.callCount;
		await review();
		expect(fake.provider.state.callCount).toBe(calls);
	});

	it("completes, and is asked again by the next review, when the registry could not be reached", async () => {
		fetched = { unavailable: "unreachable" };
		const first = await review();
		expect(first.verdict.status).not.toBe("not-reviewed");
		const calls = fake.provider.state.callCount;
		fetched = {
			repoRoot: repo,
			commit: packageCommit,
			registry: "https://registry.example",
			headConfigured: false,
			hashAlgorithm: "sha512",
		};
		await review();
		expect(fake.provider.state.callCount).toBeGreaterThan(calls);
	});
});

describe("a lens run that could not read two dependencies", () => {
	beforeEach(async () => {
		const two: DependencySource = {
			...npm,
			pins: async () => ({
				pins: [
					{ ecosystem: "npm", name: "left-pad", version: "1.0.0", hash: "sha512-x" },
					{ ecosystem: "npm", name: "a-pad", version: "2.0.0", hash: "sha512-x" },
				],
			}),
		};
		reviewHarness = await ReviewHarness.open(createMemoryStorage(), fake.review, {
			retry: false,
			dependencySources: [two],
		});
		await reviewHarness.harness.root(context, { agent: { model: fake.ref("orchestrator") } });
	});

	it("records both as unread, in order of their keys, whichever it asked for first", async () => {
		fetched = { unavailable: "unreachable" };
		await review(false, [read("left-pad"), read("a-pad"), fauxAssistantMessage("Done.")]);
		expect((await lensOutcome()).unread).toEqual(["npm a-pad 2.0.0", "npm left-pad 1.0.0"]);
	});
});

describe("a lens in a harness given no dependency sources", () => {
	beforeEach(async () => {
		reviewHarness = await ReviewHarness.open(createMemoryStorage(), fake.review, { retry: false });
		await reviewHarness.harness.root(context, { agent: { model: fake.ref("orchestrator") } });
	});

	it("answers that no source reads the head's lockfile", async () => {
		const listing = fauxAssistantMessage(fauxToolCall("list_files", { dependencies: true }), {
			stopReason: "toolUse",
		});
		const { lensAsked } = await review(false, [listing, fauxAssistantMessage("Done.")]);
		const answered = JSON.stringify(lensAsked.at(-1));
		expect(answered).toContain(
			"[dependencies cannot be read here: the head holds no lockfile Melian reads dependencies from]",
		);
	});
});

describe("a verification whose verifier read a dependency", () => {
	beforeEach(async () => {
		reviewHarness = await ReviewHarness.open(createMemoryStorage(), fake.review, {
			retry: false,
			dependencySources: [npm],
		});
		await reviewHarness.harness.root(context, { agent: { model: fake.ref("orchestrator") } });
	});

	it("is reused by the next review when the dependency was read", async () => {
		fetched = {
			repoRoot: repo,
			commit: packageCommit,
			registry: "https://registry.example",
			headConfigured: false,
			hashAlgorithm: "sha512",
		};
		expect((await review(true)).verifierAsked).toBeGreaterThan(0);
		expect((await review(true)).verifierAsked).toBe(0);
	});

	it("asks the verifier again in the same review when an early wave could not read the dependency", async () => {
		fetched = {
			repoRoot: repo,
			commit: packageCommit,
			registry: "https://registry.example",
			headConfigured: false,
			hashAlgorithm: "sha512",
		};
		const read = (await review(true)).verifierAsked;
		await reviewHarness!.close(context);
		reviewHarness = await ReviewHarness.open(createMemoryStorage(), fake.review, {
			retry: false,
			dependencySources: [npm],
		});
		await reviewHarness.harness.root(context, { agent: { model: fake.ref("orchestrator") } });
		fetched = { unavailable: "unreachable" };
		expect((await review(true)).verifierAsked).toBe(2 * read);
	});

	it("is asked again by the next review when the registry could not be reached", async () => {
		fetched = { unavailable: "unreachable" };
		const first = await review(true);
		expect(first.verifierAsked).toBeGreaterThan(0);
		expect(first.verdict.status).not.toBe("not-reviewed");
		fetched = {
			repoRoot: repo,
			commit: packageCommit,
			registry: "https://registry.example",
			headConfigured: false,
			hashAlgorithm: "sha512",
		};
		expect((await review(true)).verifierAsked).toBeGreaterThan(0);
	});
});

// By the coordinator's answer on round six of pull request #678, a review's keys hold the registries its sources read.
describe("a review whose dependency sources read from another registry", () => {
	const store = () => join(repo, ".git", "melian.sqlite");
	const open = async (dependencySources?: readonly DependencySource[]) => {
		await reviewHarness?.close(context);
		reviewHarness = await ReviewHarness.open(await openSqliteStorage(store()), fake.review, {
			retry: false,
			...(dependencySources === undefined ? {} : { dependencySources }),
		});
		await reviewHarness.harness.root(context, { agent: { model: fake.ref("orchestrator") } });
	};

	beforeEach(() => {
		fetched = {
			repoRoot: repo,
			commit: packageCommit,
			registry: "https://registry.example",
			headConfigured: false,
			hashAlgorithm: "sha512",
		};
	});

	it("asks the lens and the verifier again, and again once its configuration cannot be read", async () => {
		await open([npm]);
		const first = await review(true);
		expect([first.lensAsked.length > 0, first.verifierAsked > 0]).toEqual([true, true]);
		// The revision the verifier's key reads is the one the lens task stores.
		expect((await lensTask()).input.revision.registries).toEqual([
			{ ecosystem: "npm", origins: ["default https://registry.example"] },
		]);
		const again = await review(true);
		expect([again.lensAsked.length, again.verifierAsked]).toEqual([0, 0]);
		origins = ["default https://other.example"];
		const other = await review(true);
		expect([other.lensAsked.length > 0, other.verifierAsked > 0]).toEqual([true, true]);
		origins = undefined;
		const unread = await review(true);
		expect([unread.lensAsked.length > 0, unread.verifierAsked > 0]).toEqual([true, true]);
	});

	it("asks the lens again once a source exists, after a review with none", async () => {
		await open();
		expect((await review(false, [fauxAssistantMessage("Done.")])).lensAsked.length).toBeGreaterThan(0);
		expect((await review(false, [fauxAssistantMessage("Done.")])).lensAsked.length).toBe(0);
		await open([npm]);
		expect((await review(false, [fauxAssistantMessage("Done.")])).lensAsked.length).toBeGreaterThan(0);
	});
});
