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
import { verifierMarker } from "../src/verification-instructions.ts";
import { gitIn, isolatedGitEnv, writeFiles } from "./fixtures/repo.ts";

const correctness = "You are the correctness reviewer";

let repo: string;
let fake: FakeModels;
let reviewHarness: ReviewHarness | undefined;
let fetched: FetchedDependency;
let packageCommit: string;

beforeEach(() => {
	for (const [key, value] of Object.entries(isolatedGitEnv)) vi.stubEnv(key, value);
	repo = realpathSync(mkdtempSync(join(tmpdir(), "melian-dependency-")));
	gitIn(repo, "init", "--quiet", "--initial-branch=package");
	writeFiles(repo, { "index.js": "module.exports = 'pad';\n" });
	gitIn(repo, "add", "--all");
	gitIn(repo, "commit", "--quiet", "-m", "package");
	packageCommit = gitIn(repo, "rev-parse", "HEAD");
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
};

const ran: CheckRecord[] = [
	{ name: "guardrails", status: "ran" },
	{ name: "static.biome", status: "ran" },
	{ name: "static.tsc", status: "ran" },
];

const readPad = () =>
	fauxAssistantMessage(fauxToolCall("read_file", { path: "index.js", dependency: { name: "left-pad" } }), {
		stopReason: "toolUse",
	});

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
async function review(verifying = false) {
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
				: [readPad(), fauxAssistantMessage("Done.")],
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
	return { ...reviewed, verifierAsked: requests[verifierMarker]?.length ?? 0 };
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
		fetched = { repoRoot: repo, commit: packageCommit, vouched: true };
		await review();
		const calls = fake.provider.state.callCount;
		await review();
		expect(fake.provider.state.callCount).toBe(calls);
	});

	it("completes, and is asked again by the next review, when the registry could not be reached", async () => {
		fetched = { unavailable: "unreachable" };
		const first = await review();
		expect(first.verdict.status).not.toBe("not-reviewed");
		const calls = fake.provider.state.callCount;
		fetched = { repoRoot: repo, commit: packageCommit, vouched: true };
		await review();
		expect(fake.provider.state.callCount).toBeGreaterThan(calls);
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
		fetched = { repoRoot: repo, commit: packageCommit, vouched: true };
		expect((await review(true)).verifierAsked).toBeGreaterThan(0);
		expect((await review(true)).verifierAsked).toBe(0);
	});

	it("is asked again by the next review when the registry could not be reached", async () => {
		fetched = { unavailable: "unreachable" };
		const first = await review(true);
		expect(first.verifierAsked).toBeGreaterThan(0);
		expect(first.verdict.status).not.toBe("not-reviewed");
		fetched = { repoRoot: repo, commit: packageCommit, vouched: true };
		expect((await review(true)).verifierAsked).toBeGreaterThan(0);
	});
});
