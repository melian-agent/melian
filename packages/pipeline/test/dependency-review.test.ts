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
	fake = createFakeModels({ models: [{ id: "orchestrator" }, { id: "heavy" }] });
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

async function review() {
	const heavy = fake.ref("heavy");
	const config: MelianConfig = {
		...defaultConfig,
		tiers: { ...defaultConfig.tiers, full: ["guardrails", "static", "lens.correctness"] },
		models: { heavy: { model: `${heavy.provider}/${heavy.modelId}` } },
	};
	scriptConversations(fake, [
		{
			match: correctness,
			replies: [
				fauxAssistantMessage(fauxToolCall("read_file", { path: "index.js", dependency: { name: "left-pad" } }), {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage("Done."),
			],
		},
	]);
	const changeset = await Changeset.resolve(repo, "main...feature");
	const policy = { kind: "revision", commit: changeset.revision.base } as const;
	return reviewChangeset({
		harness: reviewHarness!,
		changeset,
		config,
		lenses: await Lens.load(repo, policy, changeset.revision.paths()),
		standards: [],
		models: fake.review,
		checks: ran,
		policy,
	});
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
