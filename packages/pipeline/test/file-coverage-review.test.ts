import { Changeset, ChangesetError, defaultConfig, Lens, type MelianConfig } from "@melian-agent/core";
import {
	CoverageDocument,
	backgroundContext as context,
	createMemoryStorage,
	createReviewRegistry,
	type Harness,
	openHarness,
	reviewChangeset,
	TreePairs,
} from "@melian-agent/pipeline";
import {
	createFakeModels,
	type FakeModels,
	fauxAssistantMessage,
	fauxToolCall,
	scriptConversations,
} from "@melian-agent/pipeline/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { baseAndHead, gitIn, isolatedGitEnv, lines, removeRepository } from "./fixtures/repo.ts";
import { twoLensTiers } from "./fixtures/review-scenario.ts";

const correctness = "You are the correctness reviewer";
const contracts = "You are the contracts reviewer";

const user = (body: string) =>
	lines(
		"export interface User {",
		"\tmanager?: User;",
		"\tname: string;",
		"}",
		"",
		"export function managerName(user: User): string {",
		body,
		"}",
	);

// The finding cites src/other.ts, which the change leaves alone, so its pair is read at the adjudication commit.
const nullDeref = {
	file: "src/user.ts",
	line: 7,
	rule: "null-dereference",
	severity: "P1",
	explanation: {
		what: "managerName reads name from a manager that may be undefined.",
		why: "This change dropped the optional chain, so a user without a manager throws.",
		fix: "Restore user.manager?.name with a fallback.",
	},
	failureScenario: 'managerName({ name: "Ada" }) throws TypeError: Cannot read properties of undefined.',
	evidence: [
		{ file: "src/user.ts", line: 7, role: "cause" },
		{ file: "src/other.ts", line: 1, role: "context" },
	],
};

let repo: string;
let fake: FakeModels;
let config: MelianConfig;
let harness: Harness;

beforeEach(async () => {
	for (const [key, value] of Object.entries(isolatedGitEnv)) vi.stubEnv(key, value);
	repo = baseAndHead(
		{
			"src/user.ts": user('\treturn user.manager?.name ?? "none";'),
			"src/other.ts": "export const other = managerName;\n",
		},
		{ "src/user.ts": user("\treturn user.manager.name;") },
	);
	fake = createFakeModels({ models: [{ id: "orchestrator" }, { id: "heavy" }] });
	const heavy = fake.ref("heavy");
	config = {
		...defaultConfig,
		tiers: twoLensTiers,
		models: { heavy: { model: `${heavy.provider}/${heavy.modelId}` } },
	};
	harness = await openHarness(createMemoryStorage(), {
		models: fake.models,
		registry: createReviewRegistry(),
		settings: { retry: { enabled: false } },
	});
	await harness.root(context, { agent: { model: fake.ref("orchestrator") } });
	scriptConversations(fake, [
		{
			match: correctness,
			replies: [
				fauxAssistantMessage(fauxToolCall("report_finding", nullDeref), { stopReason: "toolUse" }),
				fauxAssistantMessage("Done."),
			],
		},
		{ match: contracts, replies: [fauxAssistantMessage("Done.")] },
	]);
});

afterEach(async () => {
	await harness.close(context);
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	removeRepository(repo);
});

async function review(changeset: Changeset) {
	return reviewChangeset({
		harness,
		changeset,
		config,
		lenses: await Lens.load(repo, { kind: "revision", commit: gitIn(repo, "rev-parse", "main") }, ["src/user.ts"]),
		standards: [],
		models: fake.review,
		checks: [
			{ name: "guardrails", status: "ran" },
			{ name: "static.biome", status: "ran" },
			{ name: "static.tsc", status: "ran" },
		],
	});
}

const stored = async () => harness.snapshot(CoverageDocument, (await harness.root(context)).id, context);

describe("a review's round with a finding", () => {
	it("stores the pairs the finding cites, inside and outside the change", async () => {
		const changeset = await Changeset.resolve(repo, "main...feature");
		const { base, head } = changeset.revision;

		await review(changeset);

		const cited = await TreePairs.ofPaths(repo, base, head, ["src/other.ts", "src/user.ts"]);
		const findings = (await stored())!.findings;
		expect(Object.values(findings)).toEqual([
			{
				round: expect.stringMatching(/^r\d+$/),
				cites: { "src/other.ts": cited.get("src/other.ts"), "src/user.ts": cited.get("src/user.ts") },
			},
		]);
		expect(cited.get("src/other.ts")?.base).toEqual(cited.get("src/other.ts")?.head);
		expect(cited.get("src/user.ts")?.base).not.toEqual(cited.get("src/user.ts")?.head);
	});

	it("keeps the round's epochs but no cited pairs when git cannot read them", async () => {
		const changeset = await Changeset.resolve(repo, "main...feature");
		vi.spyOn(TreePairs, "ofPaths").mockRejectedValue(new ChangesetError("gitFailed", "git failed"));

		await review(changeset);

		const state = (await stored())!;
		expect(state.findings).toEqual({});
		expect(Object.keys(state.epochs)).toEqual(["src/user.ts"]);
		expect(state.pending).toEqual({});
	});

	it("fails the adjudication, not coverage alone, on an error that is not git's", async () => {
		const changeset = await Changeset.resolve(repo, "main...feature");
		vi.spyOn(TreePairs, "ofPaths").mockRejectedValue(new Error("not git"));

		await review(changeset).catch(() => undefined);

		const state = await stored();
		expect(state?.epochs ?? {}).toEqual({});
		expect(Object.keys(state?.pending ?? {})).toHaveLength(1);
	});
});

describe("a review's round whose findings merge", () => {
	it("stores every merged report's cited pairs under the verdict's finding", async () => {
		const own = { ...nullDeref, evidence: [{ file: "src/user.ts", line: 7, role: "cause" }] };
		const contract = { ...nullDeref, rule: "changed-return", severity: "P2" };
		scriptConversations(fake, [
			{
				match: correctness,
				replies: [
					fauxAssistantMessage(fauxToolCall("report_finding", own), { stopReason: "toolUse" }),
					fauxAssistantMessage("Done."),
				],
			},
			{
				match: contracts,
				replies: [
					fauxAssistantMessage(fauxToolCall("report_finding", contract), { stopReason: "toolUse" }),
					fauxAssistantMessage("Done."),
				],
			},
		]);
		const changeset = await Changeset.resolve(repo, "main...feature");
		const { base, head } = changeset.revision;

		const { verdict } = await review(changeset);

		const decided = Object.values(verdict.findings).flat();
		expect(decided.map((finding) => finding.properties.source.check)).toEqual(["lens.correctness"]);
		expect(decided[0]!.properties.otherClaims?.map((claim) => claim.source.check)).toContain("lens.contracts");
		const cited = await TreePairs.ofPaths(repo, base, head, ["src/other.ts", "src/user.ts"]);
		expect((await stored())!.findings[decided[0]!.id]?.cites).toEqual({
			"src/other.ts": cited.get("src/other.ts"),
			"src/user.ts": cited.get("src/user.ts"),
		});
	});
});

describe("a review whose round's pairs cannot be read", () => {
	it("finishes the review and records no coverage when git fails", async () => {
		const changeset = await Changeset.resolve(repo, "main...feature");
		vi.spyOn(TreePairs, "ofChange").mockRejectedValue(new ChangesetError("gitFailed", "git failed"));

		await review(changeset);

		expect(await stored()).toEqual({
			changeset: null,
			sequence: 0,
			pending: {},
			epochs: {},
			records: {},
			findings: {},
		});
	});

	it("fails the review on an error that is not git's", async () => {
		const changeset = await Changeset.resolve(repo, "main...feature");
		vi.spyOn(TreePairs, "ofChange").mockRejectedValue(new Error("not git"));

		await expect(review(changeset)).rejects.toThrow("not git");
	});
});
