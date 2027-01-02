import { execFileSync, spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
	type AccountPayload,
	blindCallers,
	type Decider,
	type DecisionRequest,
	DirectoryRecordStore,
	findingId,
	KeyedRequest,
	Rendering,
	reviewPayloads,
	SharedRecord,
	type StoredVerdict,
	standardsLimits,
	Verdict,
} from "@melian-agent/core";
import { recordKey } from "@melian-agent/core/testing";
import { buildGoldenRepository, type Golden, loadGoldens } from "@melian-agent/evals";
import {
	type PrepareRecord,
	ReviewHarness,
	type Stage,
	StageTelemetry,
	TelemetryReader,
	type Untimed,
	withheld,
} from "@melian-agent/pipeline";
import * as pipelineTesting from "@melian-agent/pipeline/testing";
import { afterAll, afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { fakeGitHub } from "../../github/test/fixtures/fake-github.ts";
import { pullRequestState } from "../../github/test/fixtures/scenario.ts";
import { accountKey } from "../../pipeline/src/review-records.ts";
import { dismiss as dismissIn, review as reviewIn } from "../src/commands.ts";
import { doctor as doctorIn } from "../src/doctor.ts";
import { main } from "../src/main.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const bin = join(root, "packages/cli/bin/melian.js");
const goldens = Object.fromEntries(loadGoldens().map((golden) => [golden.name, golden]));

const gitEnv = {
	GIT_CONFIG_GLOBAL: "/dev/null",
	GIT_CONFIG_NOSYSTEM: "1",
	GIT_CONFIG_COUNT: "0",
	GIT_AUTHOR_NAME: "Melian Test",
	GIT_AUTHOR_EMAIL: "test@melian.invalid",
	GIT_COMMITTER_NAME: "Melian Test",
	GIT_COMMITTER_EMAIL: "test@melian.invalid",
};

let scratch: string;
const repos: string[] = [];

// An empty configuration directory, so no test reads the developer's own ~/.config/melian.
const noUserFiles = mkdtempSync(join(tmpdir(), "melian-xdg-"));

afterEach(() => {
	vi.restoreAllMocks();
	for (const repo of repos.splice(0)) rmSync(repo, { recursive: true, force: true });
	if (scratch !== undefined) rmSync(scratch, { recursive: true, force: true });
});

afterAll(() => rmSync(noUserFiles, { recursive: true, force: true }));

function melian(cwd: string, args: string[], env: Record<string, string> = {}) {
	const result = spawnSync(process.execPath, [bin, ...args], {
		cwd,
		encoding: "utf8",
		env: { ...process.env, ...gitEnv, NO_COLOR: "1", XDG_CONFIG_HOME: noUserFiles, ...env },
		timeout: 60_000,
	});
	return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

// The goldens have no tsconfig.json, so tsc cannot check them, and Biome's defaults would add findings of their own.
// Their tests keep the deterministic checks to guardrails; the static tools have a repository of their own below.
const guardrailsOnly = "tiers:\n  fast: [guardrails]\n";
const trustingPolicy = `${guardrailsOnly}trust:\n  writers: true\n`;

// Every lens the default full tier runs, so a script can answer each.
const builtinLenses = ["correctness", "contracts", "trust-boundary", "removed-behaviour", "tests", "conventions"];

function scriptFile(script: unknown): Record<string, string> {
	scratch = mkdtempSync(join(tmpdir(), "melian-cli-"));
	const scriptPath = join(scratch, "script.json");
	writeFileSync(scriptPath, JSON.stringify(script));
	return { MELIAN_TEST_SCRIPT: scriptPath };
}

// A golden's repository, checked out on its feature branch, and a script the CLI's scripted mode answers lenses from.
// Its uncommitted melian.yaml, unless policy is null, applies to a range on the checked-out commit.
function goldenCheckout(golden: Golden, script: unknown = golden.script, policy: string | null = guardrailsOnly) {
	const { repo } = buildGoldenRepository(golden);
	repos.push(repo);
	if (policy !== null) writeFileSync(join(repo, "melian.yaml"), policy);
	return { repo, env: scriptFile(script) };
}

// A configuration directory holding the user's own secrets file, `secrets`, readable by its owner alone.
function userDirectory(secrets: string): { XDG_CONFIG_HOME: string } {
	const directory = mkdtempSync(join(tmpdir(), "melian-xdg-"));
	repos.push(directory);
	mkdirSync(join(directory, "melian"));
	writeFileSync(join(directory, "melian/secrets.yaml"), secrets, { mode: 0o600 });
	return { XDG_CONFIG_HOME: directory };
}

function git(repo: string, ...args: string[]): string {
	return execFileSync("git", args, { cwd: repo, env: { ...process.env, ...gitEnv }, encoding: "utf8" }).trim();
}

// Commits `policy` as melian.yaml on a new branch, `name`, from main, and merges it into the checked-out branch, so a
// review of `name` reads its policy from that commit.
function policyBase(repo: string, name: string, policy: string): void {
	const feature = git(repo, "rev-parse", "--abbrev-ref", "HEAD");
	git(repo, "checkout", "--quiet", "-b", name, "main");
	writeFileSync(join(repo, "melian.yaml"), policy);
	git(repo, "add", "melian.yaml");
	git(repo, "commit", "--quiet", "-m", `${name} policy`);
	git(repo, "checkout", "--quiet", feature);
	git(repo, "merge", "--quiet", "--no-edit", name);
}

const tsconfig = JSON.stringify({
	compilerOptions: { strict: true, noEmit: true, target: "ES2022", module: "NodeNext" },
});

// A TypeScript repository under the default tiers, whose feature branch adds `added`, checked out on that branch.
function staticCheckout(added: string, original = "export const a: number = 1;\n") {
	const repo = mkdtempSync(join(tmpdir(), "melian-cli-static-"));
	repos.push(repo);
	git(repo, "init", "--quiet", "--initial-branch=main");
	writeFileSync(join(repo, "tsconfig.json"), tsconfig);
	mkdirSync(join(repo, "src"));
	writeFileSync(join(repo, "src/a.ts"), original);
	git(repo, "add", "--all");
	git(repo, "commit", "--quiet", "-m", "base");
	git(repo, "checkout", "--quiet", "-b", "feature");
	writeFileSync(join(repo, "src/b.ts"), added);
	git(repo, "add", "--all");
	git(repo, "commit", "--quiet", "-m", "head");
	const quiet = [{ text: "Reported 0 findings." }];
	return { repo, env: scriptFile(Object.fromEntries(builtinLenses.map((name) => [name, quiet]))) };
}

function planWarnings(stderr: string): string {
	return stderr.replace(/^melian: (?:Slowest stages:.*|Stage timings unavailable\..*)\n/gm, "");
}

const verifierWarnings =
	"melian: Plan: lenses verify, but the verifier tier routes no model of its own; verification falls back to lens tiers, heavy then medium then light\nmelian: Plan: every verification candidate would be judged by its finder's own model\n";

describe("melian review and findings", { timeout: 60_000 }, () => {
	it("renders a recorded review failure as visible terminal text", async () => {
		const { repo, env } = goldenCheckout(goldens["clean-rename"]!);
		vi.spyOn(pipelineTesting, "scriptLenses").mockImplementation((fake, lenses) =>
			pipelineTesting.scriptConversations(
				fake,
				lenses.map((lens) => ({
					match: lens.instructions,
					replies: [
						pipelineTesting.fauxAssistantMessage("", {
							stopReason: "error",
							errorMessage: "no api key head\u001b[2J",
						}),
					],
				})),
			),
		);
		let stderr = "";
		const result = await reviewIn(
			{
				cwd: repo,
				env: { ...process.env, ...gitEnv, XDG_CONFIG_HOME: noUserFiles, ...env },
				color: false,
				stdout: () => {},
				stderr: (text) => {
					stderr += text;
				},
			},
			"main",
			{ rerun: false },
		);
		expect(result).toBe(2);
		expect(stderr).toContain("head\\u001b[2J");
		expect(stderr).not.toContain("\u001b");
	});

	it.each([new Error("review\u001b[2J"), "review\u001b[2J"])(
		"prints one partial review JSON object after storage opens: %s",
		async (error) => {
			const { repo, env } = goldenCheckout(goldens["clean-rename"]!);
			vi.spyOn(ReviewHarness.prototype, "resumedProviders").mockRejectedValue(error);
			let stdout = "";
			let stderr = "";
			const result = await main(["review", "main", "--json"], {
				cwd: repo,
				env: { ...process.env, ...gitEnv, XDG_CONFIG_HOME: noUserFiles, ...env },
				color: false,
				stdout: (text) => {
					stdout += text;
				},
				stderr: (text) => {
					stderr += text;
				},
			});
			expect(result).toBe(2);
			expect(JSON.parse(stdout)).toMatchObject({
				error: { message: "review\u001b[2J" },
				telemetry: { revision: expect.stringContaining(".."), stages: [] },
			});
			expect(stderr).not.toContain("\u001b");
		},
	);

	it.each([new Error("timing\u001b[2J"), "timing\u001b[2J"])(
		"keeps the verdict when telemetry cannot be read: %s",
		async (error) => {
			const { repo, env } = goldenCheckout(goldens["clean-rename"]!);
			vi.spyOn(TelemetryReader.prototype, "read").mockRejectedValue(error);
			let stdout = "";
			let stderr = "";
			const result = await reviewIn(
				{
					cwd: repo,
					env: { ...process.env, ...gitEnv, XDG_CONFIG_HOME: noUserFiles, ...env },
					color: false,
					stdout: (text) => {
						stdout += text;
					},
					stderr: (text) => {
						stderr += text;
					},
				},
				"main",
				{ rerun: false, json: true },
			);
			expect(result).toBe(0);
			expect(JSON.parse(stdout)).toMatchObject({ status: "passed", telemetry: { stages: [] } });
			expect(stderr).toContain("timing\\u001b[2J");
			expect(stderr).not.toContain("\u001b");
		},
	);

	it("keeps the fallback above file headings and prints findings even without telemetry", async () => {
		const { repo, env } = goldenCheckout(goldens["correctness-null-deref"]!);
		const stage = {
			id: "one",
			subject: "tests",
			task: 1,
			timing: "unavailable",
			reused: false,
			resumed: false,
		} as const;
		const fallback = {
			check: "lens.tests",
			role: "lens",
			wanted: "faux/one",
			finished: "faux/two",
			cause: "limit reached",
		} as const;
		const read = vi.spyOn(TelemetryReader.prototype, "read").mockResolvedValue(
			new StageTelemetry("main", [
				{ ...stage, name: "melian.lens", outcome: "completed", fallback },
				{ ...stage, name: "melian.triage", outcome: "failed", error: "private" },
				{ ...stage, name: "melian.walkthrough", outcome: "failed", error: "private" },
			]),
		);
		const line = "Fallback for tests. faux/one (limit reached), finished on faux/two.\n";
		const run = async (...args: string[]) => {
			let stdout = "";
			let stderr = "";
			const result = await main(args, {
				cwd: repo,
				env: { ...process.env, ...gitEnv, XDG_CONFIG_HOME: noUserFiles, ...env },
				color: false,
				stdout: (text) => {
					stdout += text;
				},
				stderr: (text) => {
					stderr += text;
				},
			});
			return { result, stdout, stderr };
		};
		for (const command of ["review", "findings"]) {
			const { result, stdout } = await run(command, "main");
			expect(result).toBe(command === "review" ? 1 : 0);
			expect(stdout.startsWith(`Verdict: findings, blocking\n${line}`)).toBe(true);
			expect(stdout).not.toContain("private");
		}
		const open = await run("findings", "main", "--open");
		expect(open.stdout.startsWith(line)).toBe(true);
		expect(open.stdout).toContain("null-dereference");
		read.mockRejectedValue(new Error("broken\u001b[2J"));
		const saved = await run("findings", "main");
		expect(saved.result).toBe(0);
		expect(saved.stdout).toContain("null-dereference");
		expect(saved.stderr).toContain("broken\\u001b[2J");
	});

	it("reports missing stage telemetry and rejects invalid telemetry arguments", () => {
		const { repo, env } = goldenCheckout(goldens["clean-rename"]!);
		expect(melian(repo, ["telemetry", "main"], env)).toMatchObject({
			status: 1,
			stderr: expect.stringContaining("No stage telemetry"),
		});
		expect(melian(repo, ["telemetry"], env)).toMatchObject({ status: 64 });
		expect(melian(repo, ["telemetry", "main", "feature"], env)).toMatchObject({ status: 64 });
	});

	it("prints review JSON with no fabricated telemetry when failure precedes storage", () => {
		const { repo, env } = goldenCheckout(goldens["clean-rename"]!);
		writeFileSync(join(repo, "melian.yaml"), "tiers: [broken\n");
		const result = melian(repo, ["review", "main", "--json"], env);
		expect(result.status).toBe(2);
		expect(result.stdout).toContain('"telemetry":null');
		expect(JSON.parse(result.stdout)).toMatchObject({ error: { message: expect.any(String) }, telemetry: null });
	});

	it("includes durable stage telemetry in review JSON", () => {
		const { repo, env } = goldenCheckout(goldens["clean-rename"]!);
		const result = melian(repo, ["review", "main", "--json"], env);
		expect(result.status).toBe(0);
		expect(result.stdout, "review --json must carry the stored telemetry record").toContain('"telemetry":');
		const output = JSON.parse(result.stdout) as {
			status: string;
			telemetry: { revision: string; stages: unknown[] };
		};
		expect(output.status).toBe("passed");
		expect(output.telemetry).toMatchObject({
			total: { models: expect.any(Object), total: { totalTokens: expect.any(Number), cost: { total: 0 } } },
			usageUnavailable: [],
		});
		expect(result.stderr).toMatch(/Total: [0-9]+ tokens, \$0/);
		expect(output.telemetry).toMatchObject({
			revision: `${git(repo, "merge-base", "main", "HEAD")}..${git(repo, "rev-parse", "HEAD")}`,
			stages: expect.arrayContaining([
				expect.objectContaining({
					name: "melian.check",
					subject: "guardrails",
				}),
				expect.objectContaining({ name: "melian.adjudication" }),
			]),
		});
		expect(result.stderr).toMatch(/^melian: Slowest stages: .+/m);
		const stored = melian(repo, ["telemetry", "main", "--json"], env);
		expect(stored.status).toBe(0);
		expect(JSON.parse(stored.stdout)).toEqual(output.telemetry);
		const shown = melian(repo, ["telemetry", "main"], env);
		expect(shown.status).toBe(0);
		expect(shown.stdout).toContain("melian.check guardrails completed");
		const attached = melian(repo, ["review", "main", "--json"], env);
		expect(attached.status).toBe(0);
		const again = JSON.parse(attached.stdout) as {
			telemetry: {
				stages: { id: string; reused: boolean }[];
				total?: { total: { totalTokens: number } };
				run: { stages: { outcome: string; tokens?: number; cost?: number }[] };
			};
		};
		expect(again.telemetry.stages.map(({ id }) => id)).toEqual(
			(output.telemetry.stages as { id: string }[]).map(({ id }) => id),
		);
		expect(again.telemetry.stages.every(({ reused }) => reused)).toBe(true);
		// The ledger's run counts nothing for a reused stage, though the revision's whole total still holds its usage.
		expect(again.telemetry.total?.total.totalTokens).toBeGreaterThan(0);
		expect(again.telemetry.run.stages.length).toBeGreaterThan(0);
		expect(again.telemetry.run.stages.filter((row) => row.tokens !== undefined || row.cost !== undefined)).toEqual(
			[],
		);
		expect(again.telemetry.run.stages.some((row) => row.outcome === "reused")).toBe(true);
		expect(attached.stderr).toContain("(reused)");
	});

	it("times a review from its process start to its verdict, with no untimed gap over a second", () => {
		const { repo, env } = goldenCheckout(goldens["clean-rename"]!);
		const spawned = Date.now();
		const result = melian(repo, ["review", "main", "--json"], env);
		expect(result.status, result.stderr).toBe(0);
		const { telemetry } = JSON.parse(result.stdout) as {
			telemetry: { prepare: PrepareRecord; untimed: Untimed[]; stages: Stage[] };
		};
		const { prepare } = telemetry;
		expect(telemetry.untimed).toEqual([]);
		expect(prepare.spans.filter((span) => span.parent === undefined).map(({ name }) => name)).toEqual([
			"startup",
			"resolve",
			"lenses.load",
			"standards.load",
			"config",
			"secrets",
			"models",
			"triage.create",
			"storage.open",
			"resume",
			"callers",
			"standards.trust",
			"abort.replaced",
			"bands",
			"routes",
			"lenses.prepare",
			"unlock",
			"callers.coverage",
			"verification.prepare",
			"adjudication.prepare",
			"verdict.read",
			"output",
		]);
		expect(
			prepare.spans.filter((span) => span.parent !== undefined).map(({ name, parent }) => [name, parent]),
		).toEqual([["unlock", "resume"]]);
		const [startup] = prepare.spans;
		expect(startup!.startedAt).toBe(prepare.startedAt);
		expect(prepare.startedAt).toBeGreaterThanOrEqual(spawned);
		// Node and the module graph load before the command starts, which a start taken in the command would miss.
		expect(startup!.durationMs).toBeGreaterThan(10);
		// A range has no walkthrough; its stages are the checks, the lenses and adjudication.
		expect(new Set(telemetry.stages.map(({ name }) => name))).toEqual(
			new Set(["melian.check", "melian.lens", "melian.adjudication"]),
		);
		for (const stage of telemetry.stages) {
			expect(stage.startedAt!).toBeGreaterThanOrEqual(prepare.startedAt);
			for (const span of prepare.spans)
				expect(
					span.endedAt <= stage.startedAt! || span.startedAt >= stage.endedAt!,
					`${span.name} overlaps ${stage.name} ${stage.subject}`,
				).toBe(true);
		}
		expect(prepare.endedAt).toBe(Math.max(...prepare.spans.map(({ endedAt }) => endedAt)));
		const shown = melian(repo, ["telemetry", "main"], env);
		expect(shown.status).toBe(0);
		expect(shown.stdout).toMatch(/^span startup start=[0-9]+ end=[0-9]+ duration=[0-9]+ms$/m);
		expect(shown.stdout).toMatch(/^span output start=[0-9]+ end=[0-9]+ duration=[0-9]+ms$/m);
	});

	it("triages through the decider the host hands it, and records the decision the lenses ran under", async () => {
		const { repo, env } = goldenCheckout(goldens["clean-rename"]!);
		const requests: DecisionRequest[] = [];
		const decider: Decider = {
			name: "test-decider",
			calibrated: false,
			decide: async (request) => {
				requests.push(request);
				return {
					answers: request.questions.map(({ id }) => ({ question: id, distribution: { quick: 1 } })),
				};
			},
		};
		const out: string[] = [];
		const io = {
			cwd: repo,
			env: { ...process.env, ...gitEnv, NO_COLOR: "1", XDG_CONFIG_HOME: noUserFiles, ...env },
			stdout: (text: string) => void out.push(text),
			stderr: () => undefined,
			color: false,
			decide: async () => ({ decider, model: "test-model" }),
		};

		await reviewIn(io, "main", { rerun: false });

		expect(requests).toHaveLength(1);
		expect(requests[0]!.questionSet.name).toBe("triage");
		expect(requests[0]!.questions.map(({ id }) => id).sort()).toEqual([...builtinLenses].sort());
		const stored = melian(repo, ["findings", "main", "--json"], env);
		expect(stored.stdout.match(/"level": "quick"/g)).toHaveLength(builtinLenses.length);
	});

	it("reads committed nested standards despite uncommitted checkout-only imports", async () => {
		const { repo, env } = staticCheckout("export const b = 2;\n");
		writeFileSync(join(repo, "src/AGENTS.md"), "COMMITTED_HEAD_STANDARD\n");
		git(repo, "add", "src/AGENTS.md");
		git(repo, "commit", "--quiet", "-m", "head standards");
		writeFileSync(join(repo, "src/AGENTS.md"), "UNCOMMITTED_STANDARD\n@checkout-only.md\n");
		writeFileSync(join(repo, "src/checkout-only.md"), "CHECKOUT_ONLY_IMPORT\n");
		writeFileSync(join(repo, "melian.yaml"), "tiers:\n  full: [lens.correctness]\n");
		const capture = vi.spyOn(pipelineTesting, "scriptLenses");
		const code = await reviewIn(
			{
				cwd: repo,
				env: { ...process.env, ...gitEnv, XDG_CONFIG_HOME: noUserFiles, ...env },
				stdout: () => undefined,
				stderr: () => undefined,
				color: false,
			},
			"main",
			{ rerun: false },
		);
		expect(code).toBe(0);
		const requests = capture.mock.results[0]!.value as ReturnType<typeof pipelineTesting.scriptLenses>;
		const prompts = Object.values(requests).flat().map(pipelineTesting.systemPromptOf);
		expect(prompts).toHaveLength(1);
		expect(prompts[0]).toContain("COMMITTED_HEAD_STANDARD");
		expect(prompts[0]).not.toContain("UNCOMMITTED_STANDARD");
		expect(prompts[0]).not.toContain("CHECKOUT_ONLY_IMPORT");
	});

	it("reads base nested standards and imports when the range head is not checked out", async () => {
		const { repo, env } = staticCheckout("export const b = 2;\n");
		git(repo, "checkout", "--quiet", "main");
		writeFileSync(join(repo, "melian.yaml"), "tiers:\n  full: [lens.correctness]\n");
		writeFileSync(join(repo, "src/AGENTS.md"), "BASE_STANDARD\n@rules.md\n");
		writeFileSync(join(repo, "src/rules.md"), "BASE_IMPORT\n");
		git(repo, "add", "--all");
		git(repo, "commit", "--quiet", "-m", "base standards");
		git(repo, "checkout", "--quiet", "-b", "standards-head");
		writeFileSync(join(repo, "src/AGENTS.md"), "HEAD_STANDARD\n@rules.md\n");
		writeFileSync(join(repo, "src/rules.md"), "HEAD_IMPORT\n");
		writeFileSync(join(repo, "src/b.ts"), "export const b = 2;\n");
		git(repo, "add", "--all");
		git(repo, "commit", "--quiet", "-m", "head standards");
		git(repo, "checkout", "--quiet", "main");
		writeFileSync(join(repo, "src/AGENTS.md"), "CHECKOUT_STANDARD\n@rules.md\n");
		writeFileSync(join(repo, "src/rules.md"), "CHECKOUT_IMPORT\n");
		const capture = vi.spyOn(pipelineTesting, "scriptLenses");
		const code = await reviewIn(
			{
				cwd: repo,
				env: { ...process.env, ...gitEnv, XDG_CONFIG_HOME: noUserFiles, ...env },
				stdout: () => undefined,
				stderr: () => undefined,
				color: false,
			},
			"main...standards-head",
			{ rerun: false },
		);
		expect(code).toBe(0);
		const requests = capture.mock.results[0]!.value as ReturnType<typeof pipelineTesting.scriptLenses>;
		const prompts = Object.values(requests).flat().map(pipelineTesting.systemPromptOf);
		expect(prompts).toHaveLength(1);
		expect(prompts[0]).toContain("BASE_STANDARD");
		expect(prompts[0]).toContain("BASE_IMPORT");
		for (const excluded of ["HEAD_STANDARD", "HEAD_IMPORT", "CHECKOUT_STANDARD", "CHECKOUT_IMPORT"])
			expect(prompts[0]).not.toContain(excluded);
	});

	it.each([
		["\u0007", "unsafe\\a"],
		["\u001b[2J", "unsafe\\033[2J"],
	])(
		"refuses a change with a path containing %j, naming it as git quotes it, and stores no review",
		(control, quoted) => {
			const { repo, env: script } = staticCheckout("export const b = 2;\n");
			const state = join(scratch, "refused-state");
			const env = { ...script, MELIAN_STATE_DIR: state };
			mkdirSync(join(repo, `unsafe${control}`));
			writeFileSync(join(repo, `unsafe${control}`, "a.ts"), "export const a = 1;\n");
			git(repo, "add", "--all");
			git(repo, "commit", "--quiet", "-m", "a path with a control character");

			const result = melian(repo, ["review", "main"], env);

			expect(result.status).toBe(2);
			expect(result.stdout).toBe("");
			expect(result.stderr).toContain(`rename "${quoted}/a.ts"`);
			expect(result.stderr).not.toContain(control);
			expect(existsSync(state) ? readdirSync(state, { recursive: true }) : []).toEqual([]);
		},
	);

	it("keeps lens notes opt-in in review, findings and frozen rounds, and preserves them in JSON", () => {
		const { repo, env: script } = goldenCheckout(
			goldens["clean-rename"]!,
			undefined,
			`${guardrailsOnly}static:\n  enola: { enabled: true }\n`,
		);
		const env = { ...script, MELIAN_STATE_DIR: join(scratch, "state") };
		const review = melian(repo, ["review", "main"], env);
		expect(review.status).toBe(0);
		const saved = melian(repo, ["findings", "main", "--json"], env);
		expect(saved.status).toBe(0);
		const recorded = JSON.parse(saved.stdout) as StoredVerdict;
		const reasons = recorded.ran!.filter((check) => check.name.startsWith("lens.")).map((check) => check.reason);
		const note = "Callers unavailable: Enola executable not-fetched";
		expect(reasons).toEqual(builtinLenses.map(() => note));
		expect(review.stdout).not.toContain(note);
		const rounds = melian(repo, ["findings", "main", "--rounds", "--json"], env);
		expect(rounds.status).toBe(0);
		const [{ id }] = JSON.parse(rounds.stdout) as { id: string }[];
		for (const args of [
			["review", "main"],
			["findings", "main"],
			["findings", "--round", id!],
		]) {
			const plain = melian(repo, args, env);
			expect(plain.status).toBe(0);
			expect(plain.stdout).not.toContain(note);
			const noted = melian(repo, [...args, "--notes"], env);
			expect(noted.status).toBe(0);
			expect(noted.stdout.split(note)).toHaveLength(2);
			const json = melian(repo, [...args, "--json"], env);
			expect(json.status).toBe(0);
			const stored = JSON.parse(json.stdout) as StoredVerdict;
			expect(stored.ran!.filter((check) => check.name.startsWith("lens.")).length).toBeGreaterThan(1);
			for (const check of stored.ran!.filter((check) => check.name.startsWith("lens.")))
				expect(check.reason).toContain(note);
		}
	});

	it("exits 0 for a review that passed, and prints the terminal rendering of its verdict", () => {
		const { repo, env } = goldenCheckout(goldens["clean-rename"]!);

		const review = melian(repo, ["review", "main"], env);

		expect({ ...review, stderr: planWarnings(review.stderr) }).toMatchObject({ status: 0, stderr: verifierWarnings });
		const stored = melian(repo, ["findings", "main", "--json"], env);
		expect(stored.status).toBe(0);
		const verdict = Verdict.from(JSON.parse(stored.stdout) as StoredVerdict);
		expect(verdict.status).toBe("passed");
		expect(review.stdout).toBe(verdict.render(new Rendering({ ids: true })));
		expect(review.stdout).toMatch(/^Verdict: passed\n/);
	});

	it("exports the review's records to a directory store when the base sets trust.writers: true", async () => {
		const { repo, env } = goldenCheckout(goldens["clean-rename"]!, undefined, null);
		policyBase(repo, "trusting", trustingPolicy);
		const store = join(scratch, "records");

		const review = melian(repo, ["review", "trusting", "--records", `dir:${store}`], env);

		expect(review.status).toBe(0);
		expect(review.stderr).not.toContain("records not exported");
		const changesets = readdirSync(join(store, "changesets"));
		expect(changesets).toHaveLength(1);
		const records = await DirectoryRecordStore.open(store, reviewPayloads);
		const listed = await records.list(changesets[0]!);
		await records.close();
		expect(new Set(listed.map(({ kind }) => kind))).toEqual(new Set(["account", "check", "lens", "round"]));
		// Each check record is keyed on the request the review's checks ran under, never on none.
		const checks = listed.filter(({ kind }) => kind === "check");
		expect(checks.length).toBeGreaterThan(0);
		for (const { key, revision, payload } of checks) {
			const [base, head] = revision!.split("..");
			const name = (payload as { result: { name: string } }).result.name;
			expect(key).not.toBe(KeyedRequest.of("check.record", { request: null, base, head, name }).key);
		}
	});

	// Issue #762's rebuild: the answer comes from the records and git alone, so losing the Pi store, or a fresh clone of
	// the same target, changes nothing, and with no records every file is owed.
	it("answers coverage from a review's records alone, byte for byte after the store is gone and in a fresh clone", () => {
		const { repo, env: script } = goldenCheckout(goldens["correctness-null-deref"]!, undefined, null);
		const state = join(scratch, "state");
		const env = { ...script, MELIAN_STATE_DIR: state };
		policyBase(repo, "trusting", trustingPolicy);
		const branch = git(repo, "rev-parse", "--abbrev-ref", "HEAD");
		// With the head elsewhere, the review reads policy from the base commit, so it stamps each file's digest.
		git(repo, "checkout", "--quiet", "--detach", "main");
		const target = `trusting...${branch}`;
		const store = join(scratch, "records");
		expect(melian(repo, ["review", target, "--records", `dir:${store}`], env).status).toBe(1);
		const answer = melian(repo, ["coverage", target, "--records", `dir:${store}`, "--json"], env);
		type Row = { key: string; lens: string; version: string; owed: boolean; reasons: string[] };
		const rows = (JSON.parse(answer.stdout) as { rows: Row[] }).rows;
		expect(answer.status).toBe(0);
		// Scripted mode routes every tier as --model would, and the base commits no route, so none accepts its model.
		expect(rows.find(({ lens }) => lens === "correctness")?.reasons).toEqual(["model"]);

		rmSync(state, { recursive: true, force: true });
		const clone = mkdtempSync(join(tmpdir(), "melian-cli-clone-"));
		repos.push(clone);
		execFileSync("git", ["clone", "--quiet", "--no-local", repo, clone], { env: { ...process.env, ...gitEnv } });
		git(clone, "branch", "--quiet", "--force", branch, `origin/${branch}`);
		git(clone, "branch", "--quiet", "--force", "trusting", "origin/trusting");
		git(clone, "checkout", "--quiet", "--detach", git(repo, "rev-parse", "main"));
		const fresh = { ...script, MELIAN_STATE_DIR: join(scratch, "fresh-state") };

		const again = melian(clone, ["coverage", target, "--records", `dir:${store}`, "--json"], fresh);
		const none = melian(clone, ["coverage", target, "--json"], fresh);

		expect(again).toEqual(answer);
		expect(none.status).toBe(0);
		expect((JSON.parse(none.stdout) as { rows: Row[] }).rows).toEqual(
			rows.map(({ key, lens, version }) => ({
				key,
				lens,
				version,
				level: "careful",
				owed: true,
				reasons: ["noRecord"],
				records: { noRecord: [] },
				coveredBy: [],
			})),
		);
	});

	it("reviews under a base that trusts writers without --records, and exports nothing", () => {
		const { repo, env } = goldenCheckout(goldens["clean-rename"]!, undefined, null);
		policyBase(repo, "trusting", trustingPolicy);
		const before = readdirSync(repo).sort();

		const review = melian(repo, ["review", "trusting"], env);

		expect({ status: review.status, stdout: review.stdout.split("\n")[0] }).toEqual({
			status: 0,
			stdout: "Verdict: passed",
		});
		expect(review.stderr).not.toContain("records");
		expect(readdirSync(repo).sort()).toEqual(before);
	});

	it("decides a round from the records a review exported, as the review decided it", () => {
		const { repo, env } = goldenCheckout(goldens["clean-rename"]!, undefined, null);
		policyBase(repo, "trusting", trustingPolicy);
		const store = join(scratch, "records");
		expect(melian(repo, ["findings", "trusting", "--records", `dir:${store}`], env)).toMatchObject({
			status: 1,
			stderr: `melian: no record store at ${store}\n`,
		});
		expect(melian(repo, ["review", "trusting", "--records", `dir:${store}`], env).status).toBe(0);
		const host = JSON.parse(melian(repo, ["findings", "trusting", "--json"], env).stdout) as StoredVerdict;

		const json = melian(repo, ["findings", "trusting", "--records", `dir:${store}`, "--json"], env);
		const text = melian(repo, ["findings", "trusting", "--records", `dir:${store}`], env);

		expect(json.status).toBe(0);
		const rounds = JSON.parse(json.stdout) as { round: string; verdict: StoredVerdict }[];
		expect(rounds.map(({ verdict }) => verdict)).toEqual([host]);
		expect(rounds[0]!.round).toMatch(/^[0-9a-f]{64}$/);
		expect(text.status).toBe(0);
		expect(text.stdout).toBe(
			`Round ${rounds[0]!.round}\n${Verdict.from(host).render(new Rendering({ ids: true, decided: true, target: "trusting" }))}`,
		);
	});

	// Issue #810: the reader checks a round's account against the tier of the policy it reads, as the relay does.
	it("reads a round whose account allows a skip its tier does not give as not reviewed", async () => {
		const { repo, env } = goldenCheckout(goldens["clean-rename"]!, undefined, null);
		policyBase(repo, "trusting", trustingPolicy);
		const store = join(scratch, "records");
		expect(melian(repo, ["review", "trusting", "--records", `dir:${store}`], env).status).toBe(0);
		const [changeset] = readdirSync(join(store, "changesets"));
		const records = await DirectoryRecordStore.open(store, reviewPayloads);
		const exported = await records.list(changeset!);
		const account = exported.find(({ kind }) => kind === "account")!;
		const round = exported.find(({ kind }) => kind === "round")!;
		const named = (envelope: typeof account) => {
			const { kind, key, id } = SharedRecord.parseEnvelope(envelope);
			return { kind, key, id };
		};
		const oldId = named(account).id;
		// The forged round counts what the honest one does, and its account also allows the guardrails check to skip.
		const payload = account.payload as AccountPayload;
		const forgedPayload = { ...payload, allowSkip: [...payload.allowSkip, "guardrails"].sort() };
		const forgedAccount = {
			...account,
			key: accountKey(round.revision ?? null, forgedPayload),
			payload: forgedPayload,
		};
		const manifest = round.payload as { read: { id: string }[] };
		const forgedRound = {
			...round,
			key: recordKey(`${round.key}-forged`),
			payload: {
				...manifest,
				read: [...manifest.read.filter(({ id }) => id !== oldId), named(forgedAccount)].sort((a, b) =>
					a.id < b.id ? -1 : 1,
				),
			},
		};
		await records.add([forgedAccount, forgedRound]);
		await records.close();
		const forgedId = named(forgedRound).id;

		const json = melian(repo, ["findings", "trusting", "--records", `dir:${store}`, "--json"], env);

		expect(json.status).toBe(0);
		const rounds = JSON.parse(json.stdout) as { round: string; verdict: StoredVerdict }[];
		const statuses = Object.fromEntries(rounds.map(({ round, verdict }) => [round, verdict.status]));
		expect(statuses).toEqual({ [named(round).id]: "passed", [forgedId]: "not-reviewed" });
		const forged = rounds.find(({ round }) => round === forgedId)!.verdict;
		expect(forged.notRun.find(({ name }) => name === "records")?.reason).toBe(
			`round ${forgedId} has an account that differs from what the tier of this checkout's policy and the round's own records give (otherSkips)`,
		);
	});

	// Issue #810: the reader rebuilds each path's floor from the melian.yaml nearest it, so a skip a nested file allows
	// still passes, though the root's floor would refuse it.
	it("reads a round that triage skipped under a nested melian.yaml's skip floor as passed", async () => {
		const repo = mkdtempSync(join(tmpdir(), "melian-cli-nested-"));
		repos.push(repo);
		git(repo, "init", "--quiet", "--initial-branch=main");
		mkdirSync(join(repo, "services"));
		writeFileSync(join(repo, "services/a.ts"), "export const a = 1;\n");
		git(repo, "add", "--all");
		git(repo, "commit", "--quiet", "-m", "base");
		git(repo, "checkout", "--quiet", "-b", "feature");
		writeFileSync(join(repo, "services/a.ts"), "export const a = 2;\n");
		git(repo, "commit", "--quiet", "-am", "head");
		const root = `tiers:\n  full: [guardrails, lens.correctness]\ntrust:\n  writers: true\nlenses:\n  correctness:\n    level: { floor: careful }\n`;
		git(repo, "checkout", "--quiet", "-b", "trusting", "main");
		writeFileSync(join(repo, "melian.yaml"), root);
		writeFileSync(join(repo, "services/melian.yaml"), "lenses:\n  correctness:\n    level: { floor: skip }\n");
		git(repo, "add", "--all");
		git(repo, "commit", "--quiet", "-m", "trusting policy");
		git(repo, "checkout", "--quiet", "feature");
		git(repo, "merge", "--quiet", "--no-edit", "trusting");
		const env = scriptFile({ correctness: [{ text: "Reported 0 findings." }] });
		const store = join(scratch, "records");
		const decider: Decider = {
			name: "test-decider",
			calibrated: false,
			decide: async (request) => ({
				answers: request.questions.map(({ id }) => ({ question: id, distribution: { skip: 1 } })),
			}),
		};
		const code = await reviewIn(
			{
				cwd: repo,
				env: { ...process.env, ...gitEnv, NO_COLOR: "1", XDG_CONFIG_HOME: noUserFiles, ...env },
				stdout: () => undefined,
				stderr: () => undefined,
				color: false,
				decide: async () => ({ decider, model: "test-model" }),
			},
			"trusting",
			{ rerun: false, records: `dir:${store}` },
		);
		expect(code).toBe(0);
		const host = JSON.parse(melian(repo, ["findings", "trusting", "--json"], env).stdout) as StoredVerdict;
		expect(host.notRun).toEqual([
			{
				name: "lens.correctness",
				status: "skipped",
				reason: "triage skipped it, as its floor allows",
				cause: "triage",
			},
		]);

		const json = melian(repo, ["findings", "trusting", "--records", `dir:${store}`, "--json"], env);

		expect(json.status).toBe(0);
		const rounds = JSON.parse(json.stdout) as { round: string; verdict: StoredVerdict }[];
		expect(
			rounds.map(({ verdict }) => [verdict.status, verdict.notRun.find(({ name }) => name === "records")]),
		).toEqual([["passed", undefined]]);
	});

	it("shows every round of the revision in ID order, and no round of another revision", async () => {
		const { repo, env } = goldenCheckout(goldens["clean-rename"]!, undefined, null);
		policyBase(repo, "trusting", trustingPolicy);
		const store = join(scratch, "records");
		expect(melian(repo, ["review", "trusting", "--records", `dir:${store}`], env).status).toBe(0);
		const host = JSON.parse(melian(repo, ["findings", "trusting", "--json"], env).stdout) as StoredVerdict;
		const [changeset] = readdirSync(join(store, "changesets"));
		const records = await DirectoryRecordStore.open(store, reviewPayloads);
		const exported = await records.list(changeset!);
		const round = exported.find(({ kind }) => kind === "round")!;
		await records.add([
			{ ...round, key: recordKey(`${round.key}-elsewhere`), revision: `${"0".repeat(40)}..${"1".repeat(40)}` },
		]);
		// The store lists in no order, so add rounds until it lists them in neither ID order nor its reverse, which a
		// sort that ignores the IDs could produce.
		const listed = async () =>
			(await records.list(changeset!))
				.filter(({ kind, revision }) => kind === "round" && revision === round.revision)
				.map((each) => SharedRecord.parse(each, reviewPayloads).id);
		let ids: string[] = [];
		let mixed = false;
		for (let n = 0; n < 20 && !mixed; n++) {
			await records.add([{ ...round, key: recordKey(`${round.key}-again-${n}`) }]);
			const order = await listed();
			ids = [...order].sort();
			mixed = order.join() !== ids.join() && order.join() !== [...ids].reverse().join();
		}
		await records.close();
		expect(mixed).toBe(true);

		const json = melian(repo, ["findings", "trusting", "--records", `dir:${store}`, "--json"], env);
		const text = melian(repo, ["findings", "trusting", "--records", `dir:${store}`, "--all", "--notes"], env);

		expect(json.status).toBe(0);
		expect(JSON.parse(json.stdout)).toEqual(ids.map((id) => ({ round: id, verdict: host })));
		expect(text.status).toBe(0);
		const rendered = Verdict.from(host).render(
			new Rendering({ ids: true, decided: true, all: true, notes: true, target: "trusting" }),
		);
		expect(text.stdout).toBe(ids.map((id) => `Round ${id}\n${rendered}`).join("\n"));
	});

	it("renders a recorded round's silent findings under --all, and its notes under --notes", () => {
		const { repo, env: script } = goldenCheckout(goldens["correctness-null-deref"]!, undefined, null);
		const env = { ...script, MELIAN_STATE_DIR: join(scratch, "state") };
		// A silent finding shows only under --all, and Enola's absence leaves a note on every lens for --notes.
		policyBase(repo, "trusting", `${trustingPolicy}resolution:\n  P1: silent\nstatic:\n  enola: { enabled: true }\n`);
		const store = join(scratch, "records");
		expect(melian(repo, ["review", "trusting", "--records", `dir:${store}`], env).status).toBe(0);
		const host = Verdict.from(
			JSON.parse(melian(repo, ["findings", "trusting", "--json"], env).stdout) as StoredVerdict,
		);
		const [round] = JSON.parse(
			melian(repo, ["findings", "trusting", "--records", `dir:${store}`, "--json"], env).stdout,
		) as { round: string }[];
		// A record keeps a caveat's fixed sentence, never the detail the host kept after it.
		const caveat = `${blindCallers}: Enola executable not-fetched`;
		const shown = (options: { all?: boolean; notes?: boolean }) =>
			`Round ${round!.round}\n${host.render(new Rendering({ ids: true, decided: true, target: "trusting", ...options })).replace(caveat, blindCallers)}`;

		const plain = melian(repo, ["findings", "trusting", "--records", `dir:${store}`], env);
		const all = melian(repo, ["findings", "trusting", "--records", `dir:${store}`, "--all"], env);
		const notes = melian(repo, ["findings", "trusting", "--records", `dir:${store}`, "--notes"], env);

		expect([plain.status, all.status, notes.status]).toEqual([0, 0, 0]);
		expect(plain.stdout).toBe(shown({}));
		expect(all.stdout).toBe(shown({ all: true }));
		// A record holds a fixed sentence in place of the note the host kept, and the reader shows it.
		const note = "Callers unavailable: Enola executable not-fetched";
		expect(shown({ notes: true })).toContain(note);
		expect(host.render(new Rendering())).toContain(`Reach: ${caveat}.`);
		expect(notes.stdout).toBe(shown({ notes: true }).replace(note, withheld));
		expect(all.stdout).not.toBe(plain.stdout);
		expect(notes.stdout).not.toBe(plain.stdout);
	});

	// The base's committed policy shows the P1; the uncommitted melian.yaml silences it, and counts only on the head.
	const silencing = `${guardrailsOnly}resolution:\n  P1: silent\n`;

	it("reads a range's policy from the working tree when its head is checked out", () => {
		const { repo, env } = goldenCheckout(goldens["correctness-null-deref"]!, undefined, null);
		policyBase(repo, "plain", guardrailsOnly);
		writeFileSync(join(repo, "melian.yaml"), silencing);

		const review = melian(repo, ["review", "plain...feature"], env);

		expect({ status: review.status, verdict: review.stdout.split("\n")[0] }).toEqual({
			status: 0,
			verdict: "Verdict: passed",
		});
	});

	it("reads a range's policy from its base when its head is not checked out", () => {
		const { repo, env } = goldenCheckout(goldens["correctness-null-deref"]!, undefined, null);
		policyBase(repo, "plain", guardrailsOnly);
		git(repo, "checkout", "--quiet", "plain");
		writeFileSync(join(repo, "melian.yaml"), silencing);

		const review = melian(repo, ["review", "plain...feature"], env);

		expect({ status: review.status, verdict: review.stdout.split("\n")[0] }).toEqual({
			status: 1,
			verdict: "Verdict: findings, blocking",
		});
	});

	it("refuses a store that holds no round of the revision, though it holds one of another", async () => {
		const { repo, env } = goldenCheckout(goldens["clean-rename"]!, undefined, null);
		policyBase(repo, "trusting", trustingPolicy);
		const exported = join(scratch, "exported");
		const store = join(scratch, "records");
		expect(melian(repo, ["review", "trusting", "--records", `dir:${exported}`], env).status).toBe(0);
		const [changeset] = readdirSync(join(exported, "changesets"));
		const source = await DirectoryRecordStore.open(exported, reviewPayloads);
		const records = (await source.list(changeset!)).map((each) =>
			each.kind === "round" ? { ...each, revision: `${"0".repeat(40)}..${"1".repeat(40)}` } : each,
		);
		await source.close();
		const target = await DirectoryRecordStore.open(store, reviewPayloads);
		await target.add(records);
		await target.close();
		const head = git(repo, "rev-parse", "HEAD").slice(0, 12);

		expect(melian(repo, ["findings", "trusting", "--records", `dir:${store}`], env)).toMatchObject({
			status: 1,
			stdout: "",
			stderr: `melian: the record store holds no round of ${head}\n`,
		});
	});

	it.each([
		["sets trust.writers: false", "trust:\n  writers: false\n"],
		["leaves trust.writers at its default", ""],
	])("reads no record, and says why, when the base %s", (_, trust) => {
		const { repo, env } = goldenCheckout(goldens["clean-rename"]!, undefined, null);
		const store = join(scratch, "records");
		policyBase(repo, "untrusting", `${guardrailsOnly}${trust}`);
		mkdirSync(store);

		expect(melian(repo, ["findings", "untrusting", "--records", `dir:${store}`], env)).toMatchObject({
			status: 1,
			stderr: "melian: the base's melian.yaml does not set trust.writers: true, so no record in the store counts\n",
		});
		expect(readdirSync(store)).toEqual([]);
	});

	it.each([
		["sets trust.writers: false", "trust:\n  writers: false\n"],
		["leaves trust.writers at its default", ""],
	])("exports nothing, and says why in one line, when the base %s", (_, trust) => {
		const { repo, env } = goldenCheckout(goldens["clean-rename"]!, undefined, null);
		policyBase(repo, "untrusting", `${guardrailsOnly}${trust}`);
		const store = join(scratch, "records");

		const review = melian(repo, ["review", "untrusting", "--records", `dir:${store}`], env);

		expect(review.status).toBe(0);
		expect(review.stderr.split("\n").filter((line) => line.includes("records not exported"))).toEqual([
			"melian: records not exported: the base's melian.yaml does not set trust.writers: true, so no reader would count them",
		]);
		expect(existsSync(store)).toBe(false);
	});

	it("refuses --records outside review, and a store that is not a directory", () => {
		expect(melian(root, ["telemetry", "main", "--records", "dir:x"])).toMatchObject({
			status: 64,
			stderr: expect.stringContaining(
				"--records is only available for review, findings, dismiss, coverage and status review",
			),
		});
		for (const extra of [["--open"], ["--rounds"]])
			expect(melian(root, ["findings", "main", "--records", "dir:x", ...extra])).toMatchObject({
				status: 64,
				stderr: expect.stringContaining("findings --records takes no --open, --round or --rounds"),
			});
		expect(melian(root, ["findings", "--round", "range-0000000000000000.r1", "--records", "dir:x"])).toMatchObject({
			status: 64,
		});
		expect(melian(root, ["findings", "main", "--records", "x"])).toMatchObject({
			status: 64,
			stderr: expect.stringContaining('--records takes a store such as "dir:<path>"'),
		});
		expect(melian(root, ["review", "main", "--records", "x"])).toMatchObject({
			status: 64,
			stderr: expect.stringContaining('--records takes a store such as "dir:<path>"'),
		});
		expect(melian(root, ["review", "main", "--records", "dir:"])).toMatchObject({ status: 64 });
	});

	it("refuses a decision provider it has no adapter for, saying how to triage without one (issue #24)", () => {
		const { repo, env } = goldenCheckout(
			goldens["clean-rename"]!,
			undefined,
			`${guardrailsOnly}decisions:\n  provider: clef\n`,
		);

		const review = melian(repo, ["review", "main"], env);

		expect(review.status).toBe(2);
		expect(planWarnings(review.stderr)).toBe(
			"melian: melian.yaml sets decisions.provider to clef, and Melian has no adapter for a decision provider until milestone 4; remove the key, and triage runs on the LLM fallback\n",
		);
		expect(review.stdout).toBe("");
		expect(existsSync(join(repo, ".git/melian"))).toBe(false);
	});

	it("refuses a --model name with stray whitespace as a plain error, and stores no review", () => {
		// Without the script variable, since a scripted review runs the fake model whatever --model names.
		const { repo } = goldenCheckout(goldens["clean-rename"]!);

		const review = melian(repo, ["review", "main", "--model", " faux/a"], {
			PI_CODING_AGENT_DIR: join(repo, "no-pi-login"),
		});

		expect(review.status).toBe(2);
		expect(review.stderr).toContain('melian: models.light: " faux/a" is not provider/model-id\n');
		expect(review.stdout).toBe("");
		expect(existsSync(join(repo, ".git/melian"))).toBe(false);
	});

	it("records each lens the scripted model ran off the committed route, and says so before the verdict", () => {
		const opus = "    model: anthropic/claude-opus-5-5\n";
		const { repo, env } = goldenCheckout(
			goldens["clean-rename"]!,
			undefined,
			`${guardrailsOnly}models:\n  heavy:\n${opus}`,
		);

		const review = melian(repo, ["review", "main"], env);

		expect(review.status).toBe(0);
		expect(planWarnings(review.stderr)).toBe(
			"melian: Plan: heavy runs faux/scripted, set by --model; the committed route wants anthropic/claude-opus-5-5, and does not accept faux/scripted\n" +
				verifierWarnings,
		);
		expect(review.stdout).toContain("left the committed routes:\n  lens.");
		const stored = Verdict.from(
			JSON.parse(melian(repo, ["findings", "main", "--json"], env).stdout) as StoredVerdict,
		);
		expect(stored.ran?.find((check) => check.name === "lens.correctness")?.lineage).toEqual({
			model: "faux/scripted",
			wanted: "anthropic/claude-opus-5-5",
			by: "--model",
			outside: true,
		});
	});

	const unreviewedLenses = builtinLenses.map((name) => `  ${name}: { paths: ["nothing/**"] }`).join("\n");
	const namedPolicy = `${guardrailsOnly}lenses:\n${unreviewedLenses}\nmodels:\n  heavy:\n    model: openai/gpt-5.5\n`;

	it("does not run a named credential's command when no lens covers the change", () => {
		const { repo } = goldenCheckout(goldens["clean-rename"]!, {}, namedPolicy);
		const runs = join(repo, ".git", "runs");
		const xdg = userDirectory(
			[
				"credentials:",
				`  vault: { provider: openai, command: "echo run >> ${runs}; echo sk-COMMAND-SENTINEL" }`,
				"  pinned: { provider: anthropic, key: sk-LITERAL-SENTINEL }",
				"",
			].join("\n"),
		);

		const review = melian(repo, ["review", "main"], xdg);

		expect(review.status).toBe(0);
		expect(existsSync(runs)).toBe(false);
		for (const output of [review.stdout, review.stderr]) expect(output).not.toMatch(/SENTINEL/);
	});

	it("ignores an unused failing credential command and prints none of its output", () => {
		const { repo } = goldenCheckout(goldens["clean-rename"]!, {}, namedPolicy);
		const xdg = userDirectory(
			'credentials:\n  vault: { provider: openai, command: "echo sk-COMMAND-SENTINEL; exit 3" }\n',
		);

		const review = melian(repo, ["review", "main"], xdg);

		expect(review.status).toBe(0);
		expect(planWarnings(review.stderr)).toBe(verifierWarnings);
		expect(review.stdout).not.toContain("SENTINEL");
	});

	it("layers the user's own config.yaml over melian.yaml for a range on the checked-out commit", () => {
		const golden = goldens["correctness-null-deref"]!;
		const { repo, env } = goldenCheckout(golden);
		const xdg = userDirectory("credentials: {}\n");
		const plain = melian(repo, ["review", "main"], { ...env, ...xdg });
		// A preference that lowers what the review's one P1 finding requires turns a blocking verdict into one that is not.
		writeFileSync(join(xdg.XDG_CONFIG_HOME, "melian/config.yaml"), "resolution:\n  P1: advisory\n");
		const preferred = melian(repo, ["review", "main", "--rerun"], { ...env, ...xdg });

		expect(plain.status).toBe(1);
		expect(preferred.status).toBe(3);
	});

	it("findings prints the plan the review stored, not one resolved now", () => {
		const opus = "    model: anthropic/claude-opus-5-5\n";
		const { repo, env } = goldenCheckout(
			goldens["clean-rename"]!,
			undefined,
			`${guardrailsOnly}models:\n  heavy:\n${opus}`,
		);
		const review = melian(repo, ["review", "main"], env);
		// The routes change after the review; findings still tells what the review ran under.
		writeFileSync(join(repo, "melian.yaml"), guardrailsOnly);

		const findings = melian(repo, ["findings", "main"], env);

		expect(findings.status).toBe(0);
		expect(findings.stderr).toBe(planWarnings(review.stderr));
		expect(findings.stderr).toContain("melian: Plan: heavy runs faux/scripted, set by --model");
		expect(melian(repo, ["findings", "main", "--json"], env).stderr).toBe("");
	});

	it("fails every lens closed, exiting 2, where policy refuses a route outside accept", () => {
		const route = "  heavy:\n    model: anthropic/claude-opus-5-5\n    acceptOverridden: false\n";
		const { repo, env } = goldenCheckout(goldens["clean-rename"]!, undefined, `${guardrailsOnly}models:\n${route}`);

		const review = melian(repo, ["review", "main"], env);

		expect(review.status).toBe(2);
		expect(review.stdout).toMatch(/^Verdict: not reviewed\n/);
		expect(review.stdout).toContain(
			"lens.correctness  failed at careful: models.heavy.acceptOverridden is false, and --model puts it on faux/scripted, which models.heavy.accept does not list",
		);
		expect(review.stderr).toContain("melian: Plan: heavy, for ");
	});

	it("exits 1 for a blocking finding, and findings adds its agent prompt", () => {
		const { repo, env } = goldenCheckout(goldens["correctness-null-deref"]!);

		const review = melian(repo, ["review", "main"], env);

		expect(review.status).toBe(1);
		expect(review.stdout).toMatch(/^Verdict: findings, blocking\n/);
		expect(review.stdout).toContain("null-dereference");
		const storedVerdict = Verdict.from(
			JSON.parse(melian(repo, ["findings", "main", "--json"], env).stdout) as StoredVerdict,
		);
		const nonce = (text: string) => text.replace(/quoted-[0-9a-f]{24}/g, "quoted-NONCE");
		const found = melian(repo, ["findings", "main"], env);
		expect(found.status).toBe(0);
		expect(nonce(found.stdout)).toBe(nonce(review.stdout + storedVerdict.agentPrompt("main")));
		const openText = melian(repo, ["findings", "main", "--open"], env);
		expect(openText.status).toBe(0);
		// No melian.yaml speaks in the golden, so each rendering names the built-in table as what decided.
		for (const { stdout } of [review, found, openText]) {
			expect(stdout).toContain("\n    Decided by: the built-in table\n");
		}
		expect(openText.stdout).toContain("null-dereference");
		expect(nonce(openText.stdout).endsWith(nonce(storedVerdict.agentPrompt("main")))).toBe(true);
		const open = melian(repo, ["findings", "main", "--open", "--json"], env);
		const log = JSON.parse(open.stdout) as { runs: { results: { ruleId: string }[] }[] };
		expect(log.runs[0]!.results.map((result) => result.ruleId)).toEqual(["null-dereference"]);
	});

	it("exits 3 for findings with nothing blocking", () => {
		const golden = goldens["correctness-null-deref"]!;
		const script = JSON.parse(JSON.stringify(golden.script).replace('"severity":"P1"', '"severity":"P2"'));
		const { repo, env } = goldenCheckout(golden, script);

		const review = melian(repo, ["review", "main"], env);

		expect(review.status).toBe(3);
		expect(review.stdout).toMatch(/^Verdict: findings\n/);
	});

	it("lets a lens list the dependencies the head's npm lockfile pins", async () => {
		const golden = goldens["correctness-null-deref"]!;
		const steps = golden.script.correctness as readonly pipelineTesting.LensScriptStep[];
		const listing = { name: "list_files", arguments: { dependencies: true }, expectToolResult: "npm left-pad 1.0.0" };
		const { repo, env } = goldenCheckout(golden, { ...golden.script, correctness: [{ calls: [listing] }, ...steps] });
		writeFileSync(
			join(repo, "package-lock.json"),
			JSON.stringify({
				lockfileVersion: 3,
				packages: {
					"": { name: "app" },
					"node_modules/left-pad": {
						version: "1.0.0",
						resolved: "https://registry.npmjs.org/left-pad/-/left-pad-1.0.0.tgz",
						integrity: "sha512-abc",
					},
				},
			}),
		);
		git(repo, "add", "package-lock.json");
		git(repo, "commit", "--quiet", "-m", "pin left-pad");
		const mismatches: string[] = [];
		const real = pipelineTesting.scriptLenses;
		vi.spyOn(pipelineTesting, "scriptLenses").mockImplementation((fake, lenses, script) =>
			real(fake, lenses, script, mismatches),
		);

		const result = await reviewIn(
			{
				cwd: repo,
				env: { ...process.env, ...gitEnv, XDG_CONFIG_HOME: noUserFiles, ...env },
				color: false,
				stdout: () => {},
				stderr: () => {},
			},
			"main",
			{ rerun: false },
		);

		expect(result).toBe(1);
		expect(mismatches).toEqual([]);
	});

	it("exits 2 when a lens does not finish, naming it", () => {
		const golden = goldens["correctness-null-deref"]!;
		const { repo, env } = goldenCheckout(golden, { correctness: golden.script.correctness });

		const review = melian(repo, ["review", "main"], env);

		expect(review.status).toBe(2);
		expect(review.stdout).toMatch(/^Verdict: not reviewed, blocking\n/);
		expect(review.stdout).toContain("lens.contracts  failed");
		expect(review.stderr).toContain("lenses did not finish: contracts");
	});

	it("runs a failed lens again with --rerun, and reports the stored failure without it", () => {
		const golden = goldens["correctness-null-deref"]!;
		const { repo, env } = goldenCheckout(golden, { correctness: golden.script.correctness });
		expect(melian(repo, ["review", "main"], env).status).toBe(2);
		writeFileSync(env.MELIAN_TEST_SCRIPT, JSON.stringify(golden.script));

		expect(melian(repo, ["review", "main"], env).status).toBe(2);
		const rerun = melian(repo, ["review", "main", "--rerun"], env);

		expect(rerun.status).toBe(1);
		expect(rerun.stdout).toMatch(/^Verdict: findings, blocking\n/);
	});

	it("loads a folder's lens for a file the change moves out of that folder, and runs it", () => {
		const repo = mkdtempSync(join(tmpdir(), "melian-cli-rename-"));
		repos.push(repo);
		git(repo, "init", "--quiet", "--initial-branch=main");
		mkdirSync(join(repo, "services/pay/.melian/lenses/pay"), { recursive: true });
		writeFileSync(
			join(repo, "services/pay/.melian/lenses/pay/LENS.md"),
			[
				"---",
				"name: pay",
				"description: The payment service's own checks.",
				"tier: medium",
				"rules:",
				"  - id: lost-charge",
				"    description: A charge is lost.",
				"---",
				"You are the payments reviewer.",
				"",
			].join("\n"),
		);
		writeFileSync(
			join(repo, "services/pay/charge.ts"),
			"// Charges a card.\nexport const charge = (cents: number) => cents;\n",
		);
		git(repo, "add", "--all");
		git(repo, "commit", "--quiet", "-m", "base");
		git(repo, "checkout", "--quiet", "-b", "feature");
		mkdirSync(join(repo, "lib"));
		git(repo, "mv", "services/pay/charge.ts", "lib/charge.ts");
		git(repo, "commit", "--quiet", "-m", "move the charge out of the service");
		writeFileSync(join(repo, "melian.yaml"), `${guardrailsOnly}  full: [fast, lens.pay]\n`);

		const review = melian(repo, ["review", "main"], scriptFile({ pay: [{ text: "Reported 0 findings." }] }));

		expect({ ...review, stderr: planWarnings(review.stderr) }).toMatchObject({ status: 0, stderr: verifierWarnings });
		expect(review.stdout).toContain("lens.pay  careful");
	});

	it("runs guardrails, Biome, and tsc before the lenses, and passes a clean change", { timeout: 120_000 }, () => {
		const { repo, env } = staticCheckout("export const b: number = 2;\n");

		const review = melian(repo, ["review", "main"], env);

		expect({ ...review, stderr: planWarnings(review.stderr) }).toMatchObject({ status: 0, stderr: verifierWarnings });
		const verdict = JSON.parse(melian(repo, ["findings", "main", "--json"], env).stdout) as StoredVerdict;
		expect(verdict.notRun.map((check) => check.name)).toEqual(["decisions.fast"]);
	});

	it("runs a failed deterministic check again with --rerun, and reports the stored failure without it", {
		timeout: 120_000,
	}, () => {
		const { repo, env } = staticCheckout("export const b: number = 2;\n");
		// The tool, its source and its version stay the same, so the request does too, and only --rerun runs it again.
		const fails = join(repo, ".git", "tsc-fails");
		writeFileSync(fails, "");
		const tsc = join(repo, "node_modules/.bin/tsc");
		mkdirSync(dirname(tsc), { recursive: true });
		// npm's record of the install, as a real install writes, so the stored run can be reused.
		writeFileSync(join(repo, "node_modules/.package-lock.json"), "{}");
		writeFileSync(
			tsc,
			`#!/bin/sh\nif [ -f '${fails}' ] && [ "$1" != "--version" ]; then echo segfault; exit 139; fi\nexec node '${join(root, "node_modules/typescript/bin/tsc")}' "$@"\n`,
			{ mode: 0o755 },
		);
		const first = melian(repo, ["review", "main"], env);
		expect(first.stdout).toContain("static.tsc  failed");
		rmSync(fails);

		const stored = melian(repo, ["review", "main"], env);
		const rerun = melian(repo, ["review", "main", "--rerun"], env);

		expect(stored.status).toBe(first.status);
		expect(stored.stdout).toContain("static.tsc  failed");
		expect(rerun.stdout).not.toContain("static.tsc  failed");
		expect(rerun.status).toBe(0);
	});

	it("reports what Biome finds in the head", { timeout: 120_000 }, () => {
		const { repo, env } = staticCheckout("export const b = (x: number) => x == 1;\n");

		const review = melian(repo, ["review", "main"], env);

		expect(review.status).toBe(3);
		expect(review.stdout).toMatch(/^Verdict: findings\n/);
		expect(review.stdout).toContain("biome/suspicious/noDoubleEquals");
	});

	it("exports what Biome finds, from the run this review's checks made", { timeout: 120_000 }, async () => {
		const { repo, env } = staticCheckout("export const b = (x: number) => x == 1;\n");
		policyBase(repo, "trusting", "trust:\n  writers: true\n");
		const store = join(scratch, "records");

		const review = melian(repo, ["review", "trusting", "--records", `dir:${store}`], env);

		expect(review.status).toBe(3);
		const [changeset] = readdirSync(join(store, "changesets"));
		const records = await DirectoryRecordStore.open(store, reviewPayloads);
		const listed = await records.list(changeset!);
		await records.close();
		const biome = listed.find(
			({ kind, payload }) =>
				kind === "check" && (payload as { result: { name: string } }).result.name === "static.biome",
		)!.payload as { result: { status: string }; sightings: { ruleId: string }[] };
		expect(biome.result.status).toBe("ran");
		expect(biome.sightings.map(({ ruleId }) => ruleId)).toEqual(["biome/suspicious/noDoubleEquals"]);
	});

	// Issue #281: Biome and tsc quote files a head's configuration or sources lead them to, outside the checkout too.
	const token = "ghp_FAKEoutsideTOKEN281";
	const routes: [string, (repo: string, outside: string) => void, string | undefined][] = [
		[
			"a biome.json that extends an outside file",
			(repo, outside) =>
				writeFileSync(join(repo, "biome.json"), JSON.stringify({ extends: [join(outside, "environ.json")] })),
			undefined,
		],
		[
			"a tsconfig.json that extends an outside file",
			(repo, outside) =>
				writeFileSync(join(repo, "tsconfig.json"), JSON.stringify({ extends: join(outside, "environ.json") })),
			undefined,
		],
		[
			"a committed symlink to an outside declaration file",
			(repo, outside) => {
				symlinkSync(join(outside, "leak.d.ts"), join(repo, "src/leak.d.ts"));
				writeFileSync(join(repo, "src/b.ts"), "export const n: number = leaked;\n");
			},
			// The link is one of the project's effective files, so Melian refuses the project before tsc runs.
			"tsconfig.json resolves a file outside the checkout, so Melian ran no tsc on it",
		],
		[
			"a committed tsconfig.json symlink to an outside project file",
			(repo, outside) => {
				writeFileSync(join(outside, "tsconfig.json"), JSON.stringify({ files: [], references: [{ path: token }] }));
				rmSync(join(repo, "tsconfig.json"));
				symlinkSync(join(outside, "tsconfig.json"), join(repo, "tsconfig.json"));
			},
			undefined,
		],
		[
			"a /// <reference> to an outside declaration file",
			(repo, outside) =>
				writeFileSync(
					join(repo, "src/b.ts"),
					`/// <reference path="${join(outside, "leak.d.ts")}" />\nexport const n: number = leaked;\n`,
				),
			"tsc/TS2322",
		],
	];
	it.each(routes)(
		"stores and prints nothing of an outside file reached through %s",
		{
			timeout: 120_000,
		},
		(_route, plant, rule) => {
			const { repo, env: script } = staticCheckout("export const b: number = 2;\n");
			const env = { ...script, MELIAN_STATE_DIR: join(scratch, "state") };
			const outside = mkdtempSync(join(tmpdir(), "melian-outside-"));
			repos.push(outside);
			writeFileSync(join(outside, "environ.json"), `{"${token}": 1}\n`);
			writeFileSync(join(outside, "leak.d.ts"), `declare const leaked: { ${token}: 1 };\n`);
			plant(repo, outside);
			git(repo, "add", "--all");
			git(repo, "commit", "--quiet", "-m", "reach a file outside the checkout");

			const review = melian(repo, ["review", "main"], env);
			const json = melian(repo, ["findings", "main", "--json"], env);

			for (const text of [review.stdout, review.stderr, json.stdout]) expect(text).not.toContain(token);
			if (rule !== undefined) expect(review.stdout).toContain(rule);
			const stored = (directory: string): string[] =>
				readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
					entry.isDirectory()
						? stored(join(directory, entry.name))
						: [readFileSync(join(directory, entry.name), "latin1")],
				);
			const documents = stored(env.MELIAN_STATE_DIR);
			expect(documents.length).toBeGreaterThan(0);
			for (const bytes of documents) expect(bytes).not.toContain(token);
		},
	);

	it("tells the author to review first when nothing is stored", () => {
		const { repo, env } = goldenCheckout(goldens["clean-rename"]!);

		expect(melian(repo, ["findings", "main"], env)).toMatchObject({
			status: 1,
			stderr: expect.stringContaining("run melian review main"),
		});
		// Every command a message suggests can be pasted into a shell as it stands.
		expect(melian(repo, ["findings", "main~0"], env)).toMatchObject({
			status: 1,
			stderr: expect.stringContaining('run melian review "main~0"'),
		});
		expect(melian(repo, ["findings", "#5"], env)).toMatchObject({
			status: 1,
			stderr: expect.stringContaining('run melian review "#5" first'),
		});
	});
});

describe("melian dismiss", { timeout: 60_000 }, () => {
	const reason = "The manager is always set for users in this report.";
	const unshared =
		"The dismissal is not shared, so it counts on this machine alone. Dismiss it again with --records to share it.";

	// A reviewed golden whose one blocking finding is the null dereference, and that finding's ID. The range names its
	// branch, so another worktree, where HEAD names something else, names the same changeset.
	const range = "main...feature";
	function reviewedNullDeref() {
		const { repo, env } = goldenCheckout(goldens["correctness-null-deref"]!);
		expect(melian(repo, ["review", range], env).status).toBe(1);
		const stored = JSON.parse(melian(repo, ["findings", range, "--json"], env).stdout) as StoredVerdict;
		const id = stored.findings.block[0]!.properties.id;
		return { repo, env, id };
	}

	// A reviewed change whose review shared its records with a directory store, and its one blocking finding.
	function sharedNullDeref() {
		const { repo, env } = goldenCheckout(goldens["correctness-null-deref"]!, undefined, null);
		policyBase(repo, "trusting", trustingPolicy);
		const directory = join(scratch, "records");
		const store = `dir:${directory}`;
		melian(repo, ["review", "trusting", "--records", store], env);
		const stored = JSON.parse(melian(repo, ["findings", "trusting", "--json"], env).stdout) as StoredVerdict;
		const id = stored.findings.block[0]!.properties.id;
		const dismiss = (...rest: string[]) =>
			melian(
				repo,
				["dismiss", "trusting", id, "--kind", "false-positive", "--reason", reason, "--records", store, ...rest],
				env,
			);
		return { repo, env, id, store, directory, dismiss };
	}

	async function dismissalsIn(directory: string) {
		const [changeset] = readdirSync(join(directory, "changesets"));
		const records = await DirectoryRecordStore.open(directory, reviewPayloads);
		const written = (await records.list(changeset!)).filter(({ kind }) => kind === "dismissal");
		await records.close();
		return written;
	}

	it("writes the dismissal to the store at once, and every reader of it then counts the finding out", async () => {
		const { repo, env, id, store, directory, dismiss } = sharedNullDeref();

		const dismissed = dismiss();

		expect(dismissed).toMatchObject({ status: 0, stderr: "" });
		expect(dismissed.stdout).toBe(
			`Dismissed null-dereference in src/user.ts line 7 (${id}) as Melian Test <test@melian.invalid>.\nVerdict now: passed.\n`,
		);
		expect((await dismissalsIn(directory)).map(({ key, payload }) => [key, payload])).toMatchObject([
			[id, { v: 3, reason, sightings: [{}] }],
		]);
		const read = melian(repo, ["findings", "trusting", "--records", store], env);
		expect(read).toMatchObject({ status: 0, stderr: "" });
		expect(read.stdout).toContain("Verdict: passed");
	});

	it("dismisses the finding on a machine that never reviewed the change, and decides its verdict from the records", async () => {
		const { repo, env, id, store, directory, dismiss } = sharedNullDeref();
		env.MELIAN_STATE_DIR = join(scratch, "another-machine");

		const dismissed = dismiss();

		expect(dismissed).toMatchObject({ status: 0, stderr: "" });
		expect(dismissed.stdout).toMatch(
			new RegExp(
				`^Dismissed null-dereference in src/user.ts line 7 \\(${id}\\) as Melian Test <test@melian.invalid>\\.\\n` +
					"This machine holds no verdict of [0-9a-f]+[^\\n]*The next review that reads the store counts the dismissal\\.\\n$",
			),
		);
		expect(await dismissalsIn(directory)).toHaveLength(1);
		expect(melian(repo, ["findings", "trusting", "--records", store], env).stdout).toContain("Verdict: passed");
	});

	it("writes nothing the second time, says so, and decides this machine's verdict with it", async () => {
		const { env, directory, dismiss } = sharedNullDeref();
		const own = env.MELIAN_STATE_DIR;
		env.MELIAN_STATE_DIR = join(scratch, "another-machine");
		dismiss();
		const written = await dismissalsIn(directory);
		if (own === undefined) delete env.MELIAN_STATE_DIR;
		else env.MELIAN_STATE_DIR = own;

		const again = dismiss();

		expect(again).toMatchObject({ status: 0, stderr: "" });
		expect(again.stdout).toContain("The record store already holds this dismissal in the same words");
		expect(again.stdout).toContain("Verdict now: passed.\n");
		expect(await dismissalsIn(directory)).toEqual(written);
	});

	it("refuses a finding the store's records do not report, and dismisses nothing", async () => {
		const { repo, env, directory, id } = sharedNullDeref();
		const other = "0123456789abcdef";

		const refused = melian(
			repo,
			["dismiss", "trusting", other, "--kind", "wont-fix", "--reason", reason, "--records", `dir:${directory}`],
			env,
		);

		expect(refused).toMatchObject({
			status: 1,
			stdout: "",
			stderr: `melian: the records in dir:${directory} report no finding ${other} that still counts; if only this machine's review found it, share that review first, with melian review --records or melian records relay\n`,
		});
		expect(await dismissalsIn(directory)).toEqual([]);
		expect(melian(repo, ["findings", "trusting"], env).stdout).toContain(id);
	});

	it("refuses a git store for a range", () => {
		const { repo, env, id } = sharedNullDeref();

		expect(
			melian(
				repo,
				["dismiss", "trusting", id, "--kind", "wont-fix", "--reason", reason, "--records", "git:origin"],
				env,
			),
		).toMatchObject({
			status: 1,
			stderr: "melian: a range's dismissal goes to a dir: store alone; a git store holds a pull request's records\n",
		});
	});

	it("reads a round whose records cannot stand as not reviewed, and names no dismissal ended", () => {
		const { repo, env } = goldenCheckout(goldens["clean-rename"]!, undefined, null);
		policyBase(repo, "trusting", trustingPolicy);
		const store = join(scratch, "records");
		melian(repo, ["review", "trusting", "--records", `dir:${store}`], env);
		const [changeset] = readdirSync(join(store, "changesets"));
		rmSync(join(store, "changesets", changeset!, "lens"), { recursive: true });

		const read = melian(repo, ["findings", "trusting", "--records", `dir:${store}`], env);

		expect(read.stdout).toContain("Verdict: not reviewed");
		expect(read.stderr).not.toMatch(/live again|TypeError/);
	});

	it.each([
		["sets trust.writers: false", "trust:\n  writers: false\n"],
		["leaves trust.writers at its default", ""],
	])("refuses --records, and dismisses nothing, when the base %s", (_, trust) => {
		const { repo, env } = goldenCheckout(goldens["correctness-null-deref"]!, undefined, null);
		policyBase(repo, "untrusting", `${guardrailsOnly}${trust}`);
		const store = join(scratch, "records");
		melian(repo, ["review", "untrusting"], env);
		const stored = JSON.parse(melian(repo, ["findings", "untrusting", "--json"], env).stdout) as StoredVerdict;
		const id = stored.findings.block[0]!.properties.id;

		expect(
			melian(
				repo,
				["dismiss", "untrusting", id, "--kind", "false-positive", "--reason", reason, "--records", `dir:${store}`],
				env,
			),
		).toMatchObject({
			status: 1,
			stderr:
				"melian: the base's melian.yaml does not set trust.writers: true, so no reader would count the dismissal's record\n",
		});
		expect(existsSync(store)).toBe(false);
		const after = JSON.parse(melian(repo, ["findings", "untrusting", "--json"], env).stdout) as StoredVerdict;
		expect(after.dismissed).toEqual([]);
	});

	it("records a dismissal from any worktree of the clone, and the verdict, findings, and a rerun count it out", () => {
		const { repo, env, id } = reviewedNullDeref();
		// The storage sits in the git common directory, so a second worktree of the clone shares it.
		const worktree = mkdtempSync(join(tmpdir(), "melian-cli-worktree-"));
		rmSync(worktree, { recursive: true });
		repos.push(worktree);
		git(repo, "worktree", "add", "--quiet", "--detach", worktree, "HEAD");

		const dismissed = melian(worktree, ["dismiss", range, id, "--kind", "false-positive", "--reason", reason], env);

		expect(dismissed).toMatchObject({ status: 0, stderr: "" });
		expect(dismissed.stdout).toBe(
			`Dismissed null-dereference in src/user.ts line 7 (${id}) as Melian Test <test@melian.invalid>.\nVerdict now: passed.\n${unshared}\n`,
		);
		const findings = melian(repo, ["findings", range], env);
		expect(findings.stdout).toMatch(/^Verdict: passed\n/);
		expect(findings.stdout).toContain("1 dismissed finding not shown.");
		expect(findings.stdout).not.toContain(reason);
		const all = melian(repo, ["findings", range, "--all"], env);
		expect(all.stdout).toContain("Dismissed: 1 finding");
		expect(all.stdout).toMatch(
			new RegExp(
				`P1 \\| Blocks merge \\| Correctness \\| Verifier confirmed \\| New in this change\\n    Decided by: the built-in table\\n    Verified:[^\\n]+\\n    Dismissed by Melian Test <test@melian\\.invalid> at \\d{4}-[^:]+:\\d\\d:[^:]+: ${reason}\\n[^]*?\\| Finding ${id} \\| Status dismissed\\n`,
			),
		);
		const verdict = JSON.parse(melian(repo, ["findings", range, "--json"], env).stdout) as StoredVerdict;
		expect(verdict.dismissed[0]!.properties.dismissal).toMatchObject({
			by: "Melian Test <test@melian.invalid>",
			reason,
		});
		const rerun = melian(repo, ["review", range], env);
		expect(rerun.status).toBe(0);
		expect(rerun.stdout).not.toContain("verifier  ran");
		expect(melian(repo, ["findings", range], env).stdout).toBe(
			rerun.stdout + Verdict.from(verdict).agentPrompt(range),
		);
		expect(JSON.parse(melian(repo, ["findings", range, "--json"], env).stdout)).toEqual({
			...verdict,
			ran: verdict.ran?.filter((check) => check.name !== "verifier"),
		});
	});

	it("updates the reason of a finding dismissed again and keeps the first", () => {
		const { repo, env, id } = reviewedNullDeref();
		melian(repo, ["dismiss", range, id, "--kind", "false-positive", "--reason", reason], env);

		const again = melian(
			repo,
			["dismiss", range, id, "--kind", "false-positive", "--reason", "Covered by the caller's check."],
			env,
		);

		expect(again.status).toBe(0);
		expect(again.stdout).toContain(`Updated the dismissal of null-dereference in src/user.ts line 7 (${id})`);
		expect(again.stdout).toContain(
			`It replaces what Melian Test <test@melian.invalid> said of ${id}, false-positive: ${reason}\n`,
		);
		const all = melian(repo, ["findings", range, "--all"], env).stdout;
		expect(all).toContain(": Covered by the caller's check.\n");
		expect(all).toMatch(
			new RegExp(
				`Earlier dismissal, replaced at [^,]+, by Melian Test <test@melian\\.invalid> at [^ ]+, a false positive: ${reason}`,
			),
		);
	});

	// The null dereference golden, with the contracts lens reporting the same lines under a rule of its own, so
	// adjudication merges the two reports as one defect that correctness speaks for.
	function mergedScript() {
		const golden = goldens["correctness-null-deref"]!;
		const script = golden.script as { correctness: { calls?: { name: string; arguments: object }[] }[] };
		const call = script.correctness
			.flatMap((step) => step.calls ?? [])
			.find((each) => each.name === "report_finding")!;
		const changedReturn = { ...call, arguments: { ...call.arguments, rule: "changed-return", severity: "P2" } };
		const contracts = [{ calls: [changedReturn] }, { text: "Reported 1 finding." }];
		return { ...script, contracts };
	}

	it("dismisses a store speaker where only its member was found on this machine", async () => {
		const script = mergedScript();
		const { repo, env } = goldenCheckout(goldens["correctness-null-deref"]!, script, null);
		policyBase(repo, "trusting", trustingPolicy);
		const directory = join(scratch, "records");
		const store = `dir:${directory}`;
		const read = () => JSON.parse(melian(repo, ["findings", "trusting", "--json"], env).stdout) as StoredVerdict;
		expect(melian(repo, ["review", "trusting", "--records", store], env).status).toBe(1);
		const { id, alsoReportedAs } = read().findings.block[0]!.properties;
		const member = alsoReportedAs![0]!.id;
		env.MELIAN_STATE_DIR = join(scratch, "here");
		writeFileSync(env.MELIAN_TEST_SCRIPT!, JSON.stringify({ ...script, correctness: [{ text: "Done." }] }));
		const review = melian(repo, ["review", "trusting"], env);
		expect(review.status, review.stderr).toBe(3);
		expect(read().findings.acknowledge.map((each) => each.properties.id)).toEqual([member]);
		const result = melian(
			repo,
			["dismiss", "trusting", id, "--kind", "false-positive", "--reason", reason, "--records", store],
			env,
		);
		expect(result.status, result.stderr).toBe(0);
		expect((await dismissalsIn(directory)).map((each) => each.key).sort()).toEqual([id, member].sort());
		expect(read().findings.acknowledge, result.stdout).toEqual([]);
		expect(result.stdout).toContain(`This machine's review does not hold ${id}.`);
		expect(result.stdout).toContain("Verdict now: passed.");
	});

	function reviewedMerged() {
		const { repo, env } = goldenCheckout(goldens["correctness-null-deref"]!, mergedScript());
		const review = melian(repo, ["review", range], env);
		expect(review.status).toBe(1);
		const stored = JSON.parse(melian(repo, ["findings", range, "--json"], env).stdout) as StoredVerdict;
		const [speaker] = stored.findings.block;
		const [member] = speaker!.properties.alsoReportedAs!;
		return { repo, env, review, id: speaker!.properties.id, member: member!.id };
	}

	it("prints a finding's merged reports, and names each one dismissing the finding dismisses with it", () => {
		const { repo, env, review, id, member } = reviewedMerged();
		expect(review.stdout).toContain(
			`New in this change\n    Merged report: P2 changed-return from lens.contracts  ${member}\n`,
		);
		expect(review.stdout).toContain(`    Rule null-dereference | Lines 7-8 | Finding ${id} | Status new\n`);

		const dismissed = melian(repo, ["dismiss", range, id, "--kind", "false-positive", "--reason", reason], env);

		expect(dismissed).toMatchObject({ status: 0, stderr: "" });
		expect(dismissed.stdout).toBe(
			[
				`Dismissed null-dereference in src/user.ts line 7 (${id}) as Melian Test <test@melian.invalid>.`,
				"Also dismissed, as reports adjudication merged into it:",
				`  changed-return from lens.contracts (${member})`,
				"To dismiss one report alone, run melian dismiss with --only.",
				"Verdict now: passed.",
				unshared,
				"",
			].join("\n"),
		);
	});

	it("dismisses as mitigated elsewhere, and shows the kind and the files", () => {
		const { repo, env, id } = reviewedMerged();
		const dismissed = melian(
			repo,
			[
				"dismiss",
				range,
				id,
				"--kind",
				"mitigated-elsewhere",
				"--mitigated-by",
				"src/user.ts",
				"--mitigated-by",
				"src/org-chart.ts",
				"--mitigated-by",
				"src/user.ts",
				"--reason",
				reason,
			],
			env,
		);
		expect(dismissed).toMatchObject({ status: 0, stderr: "" });
		const read = melian(repo, ["findings", range, "--all"], env);
		expect(read.stdout).toContain(", mitigated elsewhere in src/org-chart.ts and src/user.ts:");
		const stored = JSON.parse(melian(repo, ["findings", range, "--json"], env).stdout) as StoredVerdict;
		expect(stored.dismissed.find((each) => each.properties.id === id)!.properties.dismissal!.mitigatedBy).toEqual([
			"src/org-chart.ts",
			"src/user.ts",
		]);
		const refused = melian(
			repo,
			[
				"dismiss",
				range,
				id,
				"--kind",
				"mitigated-elsewhere",
				"--mitigated-by",
				"src/nowhere.ts",
				"--reason",
				reason,
			],
			env,
		);
		expect(refused).toMatchObject({
			status: 1,
			stderr: "melian: the head holds no regular file at src/nowhere.ts, which the dismissal names\n",
		});
	});

	it("dismisses the one report --only names, and leaves the report merged with it live", () => {
		const { repo, env, id, member } = reviewedMerged();

		const dismissed = melian(
			repo,
			["dismiss", range, id, "--only", "--kind", "false-positive", "--reason", reason],
			env,
		);

		expect(dismissed).toMatchObject({ status: 0, stderr: "" });
		expect(dismissed.stdout).not.toContain("Also dismissed");
		expect(dismissed.stdout).toContain("Verdict now: findings.\n");
		const verdict = JSON.parse(melian(repo, ["findings", range, "--json"], env).stdout) as StoredVerdict;
		expect(verdict.dismissed.map((each) => each.properties.id)).toEqual([id]);
		const live = Object.values(verdict.findings).flat();
		expect(live.map((each) => each.properties.id)).toEqual([member]);
		expect(melian(repo, ["findings", range], env).stdout).toContain(
			`New in this change\n    Also reported, dismissed: P1 null-dereference from lens.correctness  ${id}\n`,
		);
	});

	it("dismisses a merged report alone when its own ID names it, and leaves the finding it merged into live", () => {
		const { repo, env, id, member } = reviewedMerged();

		const dismissed = melian(repo, ["dismiss", range, member, "--kind", "false-positive", "--reason", reason], env);
		const live = JSON.parse(melian(repo, ["findings", range, "--json"], env).stdout) as StoredVerdict;
		expect(live.findings.block.map((each) => each.properties.id)).toEqual([id]);

		expect(dismissed).toMatchObject({ status: 0, stderr: "" });
		expect(dismissed.stdout).toBe(
			[
				`Dismissed changed-return in src/user.ts line 7 (${member}) as Melian Test <test@melian.invalid>.`,
				"Still live, merged with it before:",
				`  null-dereference from lens.correctness (${id})`,
				"Verdict now: findings, blocking.",
				unshared,
				"",
			].join("\n"),
		);
	});

	// In process, so a mutation of the output reaches the code this test runs.
	it("lists what stays live in process, and nothing when the dismissal took every report", async () => {
		const { repo, env, id, member } = reviewedMerged();
		// git reads the author from this process's environment, as it does in the spawned CLI's.
		for (const [key, value] of Object.entries(gitEnv)) vi.stubEnv(key, value);
		onTestFinished(() => {
			vi.unstubAllEnvs();
		});
		const run = async (target: string, only = false) => {
			let out = "";
			const io = {
				cwd: repo,
				env: { ...process.env, ...gitEnv, NO_COLOR: "1", XDG_CONFIG_HOME: noUserFiles, ...env },
				stdout: (text: string) => {
					out += text;
				},
				stderr: () => undefined,
				color: false,
			};
			expect(await dismissIn(io, range, [target], reason, { kind: "false-positive", only })).toBe(0);
			return out;
		};
		expect(await run(member)).toContain(
			`Still live, merged with it before:\n  null-dereference from lens.correctness (${id})\nVerdict now:`,
		);
		expect(await run(id)).not.toContain("Still live");
	});

	it("says in one line that git has no author to record as the dismisser", () => {
		const { repo, env, id } = reviewedNullDeref();
		const {
			GIT_AUTHOR_NAME: _,
			GIT_AUTHOR_EMAIL: __,
			...rest
		} = { ...process.env, ...gitEnv, NO_COLOR: "1", ...env };
		// Only an identity set in configuration counts, so git cannot guess one from the host.
		const strict = { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "user.useConfigOnly", GIT_CONFIG_VALUE_0: "true" };

		const result = spawnSync(
			process.execPath,
			[bin, "dismiss", range, id, "--kind", "false-positive", "--reason", reason],
			{
				cwd: repo,
				encoding: "utf8",
				env: { ...rest, ...strict },
				timeout: 60_000,
			},
		);

		expect(result.status).toBe(1);
		expect(result.stderr).toBe(
			"melian: Melian records who dismissed a finding as the git author, and git has none: git var failed: Author identity unknown; set user.name and user.email\n",
		);
	});

	it("exits 1 when the review or the finding is not found", () => {
		const { repo, env } = goldenCheckout(goldens["correctness-null-deref"]!);
		expect(
			melian(repo, ["dismiss", "main", "0123456789abcdef", "--kind", "false-positive", "--reason", reason], env),
		).toMatchObject({
			status: 1,
			stderr: expect.stringContaining("run melian review main"),
		});
		expect(melian(repo, ["review", "main"], env).status).toBe(1);
		expect(
			melian(repo, ["dismiss", "main", "0123456789abcdef", "--kind", "false-positive", "--reason", reason], env),
		).toMatchObject({
			status: 1,
			stderr: expect.stringContaining("has no finding 0123456789abcdef; melian findings main --all lists them"),
		});
	});

	it.each([
		["no reason", ["dismiss", "main", "0123456789abcdef"], "dismiss needs --reason <text>"],
		[
			"a blank reason",
			["dismiss", "main", "0123456789abcdef", "--kind", "false-positive", "--reason", "  "],
			"a dismissal needs a reason",
		],
		[
			"an overlong reason",
			["dismiss", "main", "0123456789abcdef", "--kind", "false-positive", "--reason", "x".repeat(1001)],
			"the most is 1000",
		],
		[
			"a malformed ID",
			["dismiss", "main", "null-dereference", "--kind", "false-positive", "--reason", reason],
			"is not a finding ID",
		],
		[
			"an ID too long",
			["dismiss", "main", "0123456789abcdef0", "--kind", "false-positive", "--reason", reason],
			"0123456789abcdef0 is not a finding ID",
		],
		[
			"a malformed ID after a good one",
			["dismiss", "main", "0123456789abcdef", "null-dereference", "--kind", "false-positive", "--reason", reason],
			"null-dereference is not a finding ID",
		],
		[
			"no ID",
			["dismiss", "main", "--kind", "false-positive", "--reason", reason],
			"dismiss takes a range or pull request and one finding ID or more",
		],
		["findings with --open and --all", ["findings", "main", "--open", "--all"], "--open or --all, not both"],
		["no kind", ["dismiss", "main", "0123456789abcdef", "--reason", reason], "dismiss needs --kind, one of"],
		[
			"an unknown kind",
			["dismiss", "main", "0123456789abcdef", "--kind", "noise", "--reason", reason],
			"noise is not a kind of dismissal; --kind takes false-positive, wont-fix, mitigated-elsewhere",
		],
		[
			"mitigated elsewhere with no file",
			["dismiss", "main", "0123456789abcdef", "--kind", "mitigated-elsewhere", "--reason", reason],
			"dismiss takes --mitigated-by <path> with --kind mitigated-elsewhere, and only then",
		],
		[
			"a mitigating file with another kind",
			["dismiss", "main", "0123456789abcdef", "--kind", "wont-fix", "--mitigated-by", "a.ts", "--reason", reason],
			"dismiss takes --mitigated-by <path> with --kind mitigated-elsewhere, and only then",
		],
		["--kind on another command", ["findings", "main", "--kind", "wont-fix"], "--kind and --mitigated-by are only"],
		[
			"--mitigated-by on another command",
			["findings", "main", "--mitigated-by", "a.ts"],
			"--kind and --mitigated-by are only",
		],
	])("exits 64 for %s", (_, args, message) => {
		expect(melian(root, args)).toMatchObject({ status: 64, stderr: expect.stringContaining(message) });
	});
});

describe("melian doctor", { timeout: 60_000 }, () => {
	it.each([
		["2.40.1", "fail"],
		["2.41.0", "ok"],
	])("reads git %s as %s", async (version, state) => {
		scratch = mkdtempSync(join(tmpdir(), "melian-doctor-"));
		const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
		writeFileSync(
			join(scratch, "git"),
			`#!/bin/sh\nif [ "$1" = "--version" ]; then echo "git version ${version}"; exit 0; fi\nexec '${real}' "$@"\n`,
			{ mode: 0o755 },
		);

		const { stdout } = melian(root, ["doctor"], {
			PATH: `${scratch}:${process.env.PATH}`,
			PI_CODING_AGENT_DIR: scratch,
			MELIAN_STATE_DIR: join(scratch, "state"),
		});

		const line = stdout.split("\n").find((each) => / git {2}/.test(each));
		expect(line).toMatch(new RegExp(`^${state} +git +${version.replaceAll(".", "\\.")}, --attr-source supported`));
		expect(line?.endsWith("; Melian needs 2.41 or later")).toBe(state === "fail");
	});

	it("checks the tools and names where credentials come from, never their values", async () => {
		const token = "test-token-never-printed";
		const home = mkdtempSync(join(tmpdir(), "melian-doctor-"));
		scratch = home;

		const state = pullRequestState();
		state.owner = "melian-agent";
		state.repo = "melian";
		let stdout = "";
		const status = await doctorIn(
			{
				cwd: root,
				env: {
					...process.env,
					...gitEnv,
					XDG_CONFIG_HOME: noUserFiles,
					GITHUB_TOKEN: token,
					PI_CODING_AGENT_DIR: home,
					MELIAN_STATE_DIR: join(home, "state"),
				},
				stdout: (text) => {
					stdout += text;
				},
				stderr: () => {},
				color: false,
				executable: bin,
			},
			{ fetch: fakeGitHub(state) },
		);
		const doctor = { status, stdout };

		expect(doctor.status, doctor.stdout).toBe(0);
		expect(doctor.stdout).toMatch(/^ok {4}node {12}\d+\.\d+\.\d+; Melian needs Node >=26\.13\.0$/m);
		expect(doctor.stdout).toMatch(/^ok {4}git {13}\d+\.\d+(\.\d+)?, --attr-source supported$/m);
		expect(doctor.stdout).toContain(`${join(home, "auth.json")} not found`);
		expect(doctor.stdout).toMatch(/^ok {4}github {10}token from GITHUB_TOKEN$/m);
		// This checkout has its own install, so the static checks use its Biome and tsc.
		expect(doctor.stdout).toMatch(/^ok {4}static {10}biome from the checkout, tsc from the checkout$/m);
		expect(doctor.stdout).toMatch(/^ok {4}levels {10}each lens's levels cost more from quick to deep$/m);
		// This checkout has decisions, so doctor names the index; it may pass 64 KiB one day, which warns rather than fails.
		expect(doctor.stdout).toMatch(/^(?:ok {4}|warn {2})decision index {2}\S/m);
		expect(doctor.stdout).not.toContain(token);
		expect(readFileSync(bin, "utf8")).toMatch(/^#!\/usr\/bin\/env node\n/);
		// The test runs this checkout's own binary, so the code under review would be its reviewer.
		expect(doctor.stdout).toContain(
			`warn  melian          ${bin}, inside this checkout, so the change can alter its reviewer`,
		);
	});

	it("lists nested standards carriers and their total bytes", () => {
		const { repo } = goldenCheckout(goldens["clean-rename"]!, {}, null);
		const files = {
			"AGENTS.md": "root\n",
			"src/CLAUDE.md": "@AGENTS.md\n",
			"src/.melian/standards/style.md": "style\n",
		};
		for (const [path, text] of Object.entries(files)) {
			mkdirSync(join(repo, path, ".."), { recursive: true });
			writeFileSync(join(repo, path), text);
		}
		const doctor = melian(repo, ["doctor"]);
		expect(doctor.stdout).toContain(
			"ok    standards   3 files, 22 bytes; AGENTS.md, src/.melian/standards/style.md, src/CLAUDE.md",
		);
	});

	it("warns for oversized nested standards and skipped symlinks", () => {
		const { repo } = goldenCheckout(goldens["clean-rename"]!, {}, null);
		writeFileSync(join(repo, "src/AGENTS.md"), "x".repeat(standardsLimits.fileBytes + 1));
		symlinkSync("AGENTS.md", join(repo, "src/CLAUDE.md"));
		const doctor = melian(repo, ["doctor"]);
		expect(doctor.status).toBe(0);
		expect(doctor.stdout).toContain(
			`warn  standards   1 file, ${standardsLimits.fileBytes + 1} bytes; src/AGENTS.md (over 256 KiB), src/CLAUDE.md (symlink skipped); 1 over 256 KiB; 1 symlink skipped`,
		);
	});

	it("counts omitted regular standards separately from skipped symlinks", () => {
		const { repo } = goldenCheckout(goldens["clean-rename"]!, {}, null);
		for (let index = 0; index < 12; index++) {
			const directory = join(repo, `p${String(index).padStart(2, "0")}`);
			mkdirSync(directory);
			writeFileSync(join(directory, "AGENTS.md"), "x");
		}
		symlinkSync("AGENTS.md", join(repo, "p10/CLAUDE.md"));
		const doctor = melian(repo, ["doctor"]);
		const line = doctor.stdout.split("\n").find((line) => line.startsWith("warn  standards"))!;
		expect(line).toContain("12 files, 12 bytes");
		expect(line).toMatch(/, and 2 more files, 1 more skipped symlink; 1 symlink skipped$/);
		expect(line).not.toContain("and 3 more");
	});

	it("limits the standards path list to ten entries", () => {
		const { repo } = goldenCheckout(goldens["clean-rename"]!, {}, null);
		for (let index = 0; index < 12; index++) {
			mkdirSync(join(repo, `p${String(index).padStart(2, "0")}`));
			writeFileSync(join(repo, `p${String(index).padStart(2, "0")}/AGENTS.md`), "x");
		}
		const doctor = melian(repo, ["doctor"]);
		const line = doctor.stdout.split("\n").find((line) => line.startsWith("ok    standards"))!;
		expect(line).toContain("12 files, 12 bytes");
		expect(line).toContain("p09/AGENTS.md, and 2 more");
		expect(line).not.toContain("p10/AGENTS.md");
	});

	it("warns when an extending lens's top-level tier or budget leaves a level cheaper than the one below it", () => {
		const { repo } = goldenCheckout(goldens["clean-rename"]!, {}, null);
		mkdirSync(join(repo, ".melian/lenses/correctness"), { recursive: true });
		writeFileSync(
			join(repo, ".melian/lenses/correctness/LENS.md"),
			"---\nname: correctness\nextends: correctness\ntier: light\nbudget: { tokens: 500k }\n---\n",
		);

		const doctor = melian(repo, ["doctor"]);

		const inverted =
			"warn  levels      correctness: careful runs on light, below quick's medium; deep allows 400,000 tokens, fewer than careful's 500,000; set the level's own tier or budget";
		expect(doctor.stdout).toContain(inverted);
		// A lens melian.yaml configures without a route still compares its tiers.
		writeFileSync(join(repo, "melian.yaml"), 'lenses:\n  correctness:\n    paths: ["**"]\n');
		expect(melian(repo, ["doctor"]).stdout).toContain(inverted);
	});

	it("compares only budgets between the levels of a lens that names its own route", () => {
		const { repo } = goldenCheckout(goldens["clean-rename"]!, {}, null);
		mkdirSync(join(repo, ".melian/lenses/correctness"), { recursive: true });
		writeFileSync(
			join(repo, ".melian/lenses/correctness/LENS.md"),
			"---\nname: correctness\nextends: correctness\ntier: light\nbudget: { tokens: 500k }\n---\n",
		);
		writeFileSync(
			join(repo, "melian.yaml"),
			"lenses:\n  correctness:\n    route: { model: anthropic/claude-haiku-4-5 }\n",
		);

		const doctor = melian(repo, ["doctor"]);

		expect(doctor.stdout).toContain(
			"warn  levels      correctness: deep allows 400,000 tokens, fewer than careful's 500,000; set the level's own tier or budget",
		);
	});

	it("reports a decision provider as its own failing line and still prints the plan", () => {
		const { repo } = goldenCheckout(goldens["clean-rename"]!, {}, null);
		writeFileSync(
			join(repo, "melian.yaml"),
			"decisions:\n  provider: clef\nmodels:\n  light:\n    model: anthropic/claude-haiku-4-5\n",
		);

		// A literal key in the user's own secrets file, so the light tier resolves whatever credentials this machine holds.
		const xdg = userDirectory(
			"credentials:\n  test-anthropic: { provider: anthropic, key: sk-ant-test-never-printed }\n",
		);

		const doctor = melian(repo, ["doctor"], xdg);

		expect(doctor.status).toBe(1);
		expect(doctor.stdout).toMatch(
			/^fail {2}decisions {3}melian\.yaml sets decisions\.provider to clef, and Melian has no adapter/m,
		);
		expect(doctor.stdout).toMatch(/^(ok|warn) {2,4}plan {8}light: /m);
	});

	it("prints the plan: each routed tier with its credential and file, each lens's levels, and every warning", () => {
		const { repo } = goldenCheckout(goldens["clean-rename"]!, {}, null);
		// A literal key in the user's own secrets file, so the plan does not depend on this machine's credentials.
		const xdg = userDirectory(
			"credentials:\n  test-anthropic: { provider: anthropic, key: sk-ant-test-never-printed }\n",
		);
		const secrets = join(xdg.XDG_CONFIG_HOME, "melian/secrets.yaml");
		const preferences = join(xdg.XDG_CONFIG_HOME, "melian/config.yaml");
		const credential = `with test-anthropic in ${secrets}`;

		const unrouted = melian(repo, ["doctor"], xdg);
		// The built-in lenses all run on heavy, so a route for light alone still leaves every review unable to run them.
		writeFileSync(join(repo, "melian.yaml"), "models:\n  light:\n    model: anthropic/claude-haiku-4-5\n");
		const partly = melian(repo, ["doctor"], xdg);
		writeFileSync(join(repo, "melian.yaml"), "models:\n  heavy:\n    model: anthropic/claude-opus-5-5\n");
		const routed = melian(repo, ["doctor"], xdg);
		writeFileSync(preferences, "models:\n  heavy:\n    model: anthropic/claude-sonnet-5-5\n");
		const user = melian(repo, ["doctor"], xdg);
		writeFileSync(join(repo, "melian.local.yaml"), "models:\n  heavy:\n    model: nowhere/opus\n");
		const local = melian(repo, ["doctor"], xdg);

		const heavy = [...builtinLenses].sort();
		const lenses = `${heavy.slice(0, -1).join(", ")}, and ${heavy.at(-1)}`;
		const needHeavy = `no model for heavy, for ${lenses}; set models.heavy.model in melian.local.yaml, or pass --model to review`;
		expect(unrouted.stdout).toMatch(new RegExp(`^warn {2}plan {8}${needHeavy}$`, "m"));
		expect(unrouted.stdout).toMatch(new RegExp(`^ok {4}secrets {5}test-anthropic for anthropic in ${secrets}$`, "m"));
		expect(partly.stdout).toContain(
			`ok    plan        light: anthropic/claude-haiku-4-5 ${credential}; routed by melian.yaml\n`,
		);
		expect(partly.stdout).toMatch(new RegExp(`^warn {2}plan {8}${needHeavy}$`, "m"));
		expect(routed.stdout).toContain(
			`ok    plan        heavy: anthropic/claude-opus-5-5 ${credential}; routed by melian.yaml\n`,
		);
		expect(routed.stdout).toContain(
			`ok    plan        ${lenses}: quick on medium (no model), careful on heavy (anthropic/claude-opus-5-5), deep on heavy (anthropic/claude-opus-5-5)\n`,
		);
		expect(routed.stdout).toContain("verifier: anthropic/claude-opus-5-5; fallback from lens tiers");
		expect(user.stdout).toContain(
			`ok    plan        heavy: anthropic/claude-sonnet-5-5 ${credential}; routed by ${preferences}\n`,
		);
		expect(user.stdout).toContain(
			`warn  plan        heavy runs anthropic/claude-sonnet-5-5, set by ${preferences}; the committed route wants anthropic/claude-opus-5-5, and does not accept anthropic/claude-sonnet-5-5\n`,
		);
		// The per-clone file wins over the user's, and a route the maintainer chose is never swapped for another.
		expect(local.stdout).toMatch(
			/^warn {2}plan {8}heavy, for .*: none of nowhere\/opus has credentials; log in with pi, set the provider's API key, or add a credential to melian\.secrets\.yaml$/m,
		);
		for (const run of [unrouted, partly, routed, user, local]) expect(run.stdout).not.toContain("sk-ant-test");
		expect(routed.stdout).toMatch(/^ok {4}static {6}biome from Melian's own copy, tsc from Melian's own copy$/m);
		expect(routed.stdout).toMatch(/^ok {4}melian {6}.*, outside this checkout$/m);
	});

	it("leaves a disabled lens out of the plan", () => {
		const { repo } = goldenCheckout(goldens["clean-rename"]!, {}, null);
		writeFileSync(join(repo, "melian.yaml"), "models:\n  heavy:\n    model: anthropic/claude-opus-5-5\n");
		const before = melian(repo, ["doctor"]);
		writeFileSync(
			join(repo, "melian.yaml"),
			"models:\n  heavy:\n    model: anthropic/claude-opus-5-5\nlenses:\n  correctness: { enabled: false }\n",
		);
		const after = melian(repo, ["doctor"]);

		expect(before.stdout).toMatch(/^ok {4}plan {8}.*\bcorrectness\b.*: quick on/m);
		expect(after.stdout).toMatch(/^ok {4}plan {8}.*: quick on/m);
		expect(after.stdout).not.toMatch(/^.{0,16}plan.*\bcorrectness\b/m);
	});

	it("names one or two lenses on an unrouted tier without a series comma", () => {
		const { repo } = goldenCheckout(goldens["clean-rename"]!, {}, null);

		writeFileSync(join(repo, "melian.yaml"), "tiers:\n  full: [standard, lens.contracts]\n");
		const two = melian(repo, ["doctor"]);
		writeFileSync(join(repo, "melian.yaml"), "tiers:\n  full: [standard]\n");
		const one = melian(repo, ["doctor"]);

		expect(two.stdout).toMatch(/^warn {2}plan {8}no model for heavy, for contracts and correctness; /m);
		expect(one.stdout).toMatch(/^warn {2}plan {8}no model for heavy, for correctness; /m);
	});

	it("fails when git tracks a file only a maintainer may hold, and refuses to read credentials from it", () => {
		const { repo } = goldenCheckout(goldens["clean-rename"]!, {}, null);
		writeFileSync(
			join(repo, "melian.secrets.yaml"),
			"credentials:\n  a: { provider: openai, env: OPENAI_API_KEY }\n",
		);
		writeFileSync(join(repo, "melian.local.yaml"), "resolution:\n  P0: block\n");
		git(repo, "add", "--force", "melian.secrets.yaml", "melian.local.yaml");

		const doctor = melian(repo, ["doctor"]);

		expect(doctor.status).toBe(1);
		expect(doctor.stdout).toContain(
			"fail  secrets     git tracks melian.local.yaml, which is yours alone; run git rm --cached melian.local.yaml\n",
		);
		expect(doctor.stdout).toContain("fail  secrets     git tracks melian.secrets.yaml, which is yours alone");
		expect(doctor.stdout).toMatch(
			/^fail {2}secrets {5}.*git tracks melian\.secrets\.yaml, so it is the repository's/m,
		);
	});

	it("never prints a malformed secrets file's lines, in review or in doctor", () => {
		const { repo, env } = goldenCheckout(goldens["clean-rename"]!);
		const xdg = userDirectory("credentials:\n  a: { provider: openai, key: sk-SENTINEL-never-printed\n");

		const review = melian(repo, ["review", "main"], { ...env, ...xdg });
		const doctor = melian(repo, ["doctor"], xdg);

		expect(review.status).toBe(2);
		expect(review.stderr).toMatch(/secrets\.yaml: YAML error [A-Z_]+ at line \d+, column \d+\n/);
		expect(doctor.stdout).toMatch(
			/^fail {2}secrets {5}.*secrets\.yaml: YAML error [A-Z_]+ at line \d+, column \d+$/m,
		);
		for (const output of [review.stdout, review.stderr, doctor.stdout, doctor.stderr]) {
			expect(output).not.toContain("SENTINEL");
		}
	});

	it("prints no path git tracks beneath a directory named like a maintainer's file, escaped or not", () => {
		const { repo } = goldenCheckout(goldens["clean-rename"]!, {}, null);
		writeFileSync(join(repo, "blob"), "x\n");
		const blob = git(repo, "hash-object", "-w", "blob");
		const forged = "melian.secrets.yaml/\u001b]0;pwned\u0007\nok    plan        heavy: routed by melian.yaml";
		git(repo, "update-index", "--add", "--cacheinfo", `100644,${blob},${forged}`);

		const doctor = melian(repo, ["doctor"]);

		expect(doctor.stdout).not.toContain("\u001b");
		expect(doctor.stdout).not.toContain("pwned");
		expect(doctor.stdout).not.toMatch(/^ok {4}plan {8}heavy: routed by melian\.yaml$/m);
	});

	it("warns, in doctor and in review, of a secrets file others can read", () => {
		const { repo, env } = goldenCheckout(goldens["clean-rename"]!);
		const xdg = userDirectory("credentials:\n  pinned: { provider: openai, key: sk-test }\n");
		const secrets = join(xdg.XDG_CONFIG_HOME, "melian/secrets.yaml");
		chmodSync(secrets, 0o644);
		const warning = `${secrets} is readable by others (mode 644); chmod 600 ${secrets}`;

		const doctor = melian(repo, ["doctor"], xdg);
		const review = melian(repo, ["review", "main"], { ...env, ...xdg });

		expect(doctor.stdout).toContain(`warn  secrets     ${warning}\n`);
		expect(review.status).toBe(0);
		expect(review.stderr).toContain(`melian: ${warning}\n`);
	});

	it("plans a lens on the tier melian.yaml gives it", () => {
		// Were the committed tier lost, heavy's guard would refuse correctness on light, a model it does not accept.
		const heavy = "  heavy:\n    model: anthropic/claude-opus-5-5\n    acceptOverridden: false\n";
		const light = "  light:\n    model: anthropic/claude-haiku-4-5\n";
		const policy = `models:\n${heavy}${light}lenses:\n  correctness: { tier: light }\n`;
		const { repo } = goldenCheckout(goldens["clean-rename"]!, {}, policy);
		const xdg = userDirectory("credentials:\n  pinned: { provider: anthropic, key: sk-ant-test }\n");

		const doctor = melian(repo, ["doctor"], xdg);

		expect(doctor.stdout).toContain(
			"ok    plan        correctness: quick on light (anthropic/claude-haiku-4-5), careful on light (anthropic/claude-haiku-4-5), deep on light (anthropic/claude-haiku-4-5)\n",
		);
		expect(doctor.stdout).not.toMatch(/^warn {2}plan {8}correctness/m);
	});

	it("names a command credential in the plan without running its command", () => {
		const { repo } = goldenCheckout(goldens["clean-rename"]!, {}, "models:\n  heavy:\n    model: openai/gpt-5.5\n");
		const marker = join(repo, ".git", "ran");
		const xdg = userDirectory(
			`credentials:\n  vault: { provider: openai, command: "touch ${marker}; echo sk-key" }\n`,
		);
		const secrets = join(xdg.XDG_CONFIG_HOME, "melian/secrets.yaml");

		const doctor = melian(repo, ["doctor"], xdg);

		expect(doctor.stdout).toContain(
			`ok    plan        heavy: openai/gpt-5.5 with vault in ${secrets}; routed by melian.yaml\n`,
		);
		expect(existsSync(marker)).toBe(false);
	});

	it("prints an expired command bearer's source in doctor without running its command", () => {
		const { repo } = goldenCheckout(
			goldens["clean-rename"]!,
			{},
			"models:\n  heavy:\n    model: openai-codex/gpt-6.1-sol\n",
		);
		const marker = join(repo, ".git", "bearer-ran");
		const token = `e30.${Buffer.from(JSON.stringify({ exp: 1 })).toString("base64url")}.signature`;
		const xdg = userDirectory(
			`credentials:\n  codex-login: { provider: openai-codex, command: "touch ${marker}; printf '${token}'" }\n`,
		);
		const secrets = join(xdg.XDG_CONFIG_HOME, "melian/secrets.yaml");
		const doctor = melian(repo, ["doctor"], { ...xdg, PI_CODING_AGENT_DIR: repo });
		expect(doctor.status).toBe(0);
		expect(doctor.stdout).toContain(`codex-login for openai-codex in ${secrets}`);
		expect(doctor.stdout).toContain(
			`warn  Codex login  codex-login in ${secrets} expiry unknown (doctor does not run login commands)`,
		);
		expect(doctor.stdout).toContain(
			`ok    plan         heavy: openai-codex/gpt-6.1-sol with codex-login in ${secrets}; routed by melian.yaml\n`,
		);
		expect(existsSync(marker)).toBe(false);
		expect(doctor.stdout).not.toContain(token);
	});

	it("fails, naming the credential, for a secrets file whose provider the catalogue does not know", () => {
		const { repo } = goldenCheckout(goldens["clean-rename"]!, {}, null);
		const xdg = userDirectory("credentials:\n  typo: { provider: antropic, env: ANTHROPIC_API_KEY }\n");
		const secrets = join(xdg.XDG_CONFIG_HOME, "melian/secrets.yaml");

		const doctor = melian(repo, ["doctor"], xdg);

		expect(doctor.status).toBe(1);
		expect(doctor.stdout).toContain(
			`fail  models      credential typo in ${secrets} names the provider antropic, which Melian's model catalogue does not know\n`,
		);
	});

	it("fails when git tracks a maintainer's file under another case of its name", () => {
		const { repo } = goldenCheckout(goldens["clean-rename"]!, {}, null);
		writeFileSync(join(repo, "melian.secrets.yaml"), "credentials: {}\n");
		// A head's MELIAN.SECRETS.YAML, which a case-insensitive filesystem opens under the lower-case name.
		const blob = git(repo, "hash-object", "-w", "melian.secrets.yaml");
		git(repo, "update-index", "--add", "--cacheinfo", `100644,${blob},MELIAN.SECRETS.YAML`);

		const doctor = melian(repo, ["doctor"]);

		expect(doctor.status).toBe(1);
		expect(doctor.stdout).toContain("fail  secrets     git tracks MELIAN.SECRETS.YAML, which is yours alone");
	});
});

describe("Melian's state directory", { timeout: 60_000 }, () => {
	const sqliteFiles = (directory: string): string[] =>
		readdirSync(directory, { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".sqlite"));

	it("keeps storage under MELIAN_STATE_DIR, in a directory per clone, when it is set", () => {
		const { repo, env } = goldenCheckout(goldens["clean-rename"]!);
		const state = mkdtempSync(join(tmpdir(), "melian-state-"));
		repos.push(state);

		const review = melian(repo, ["review", "main"], { ...env, MELIAN_STATE_DIR: state });

		expect(review.status).toBe(0);
		expect(sqliteFiles(state)).toEqual([expect.stringMatching(/^[0-9a-f]{16}\/scripted\/[^/]+\.sqlite$/)]);
		expect(sqliteFiles(join(repo, ".git"))).toEqual([]);
		expect(melian(repo, ["findings", "main"], { ...env, MELIAN_STATE_DIR: state })).toMatchObject({
			status: 0,
			stdout:
				review.stdout +
				Verdict.from(
					JSON.parse(
						melian(repo, ["findings", "main", "--json"], { ...env, MELIAN_STATE_DIR: state }).stdout,
					) as StoredVerdict,
				).agentPrompt("main"),
		});
	});

	// A sandbox that keeps .git read-only looks like this to Melian. Root writes anywhere, so the test means nothing there.
	it.skipIf(process.getuid?.() === 0)(
		"names the directory and MELIAN_STATE_DIR when it cannot write, and doctor warns",
		() => {
			const { repo, env } = goldenCheckout(goldens["clean-rename"]!);
			const state = mkdtempSync(join(tmpdir(), "melian-state-"));
			repos.push(state);
			chmodSync(state, 0o500);
			try {
				const review = melian(repo, ["review", "main"], { ...env, MELIAN_STATE_DIR: state });
				const doctor = melian(repo, ["doctor"], { MELIAN_STATE_DIR: state });

				expect(review.status).toBe(2);
				expect(review.stderr).toMatch(/Melian cannot write its storage at .*MELIAN_STATE_DIR/);
				expect(doctor.stdout).toMatch(/^warn {2}state {7}.* is not writable \(EACCES\); .*MELIAN_STATE_DIR/m);
			} finally {
				chmodSync(state, 0o700);
			}
		},
	);

	it.skipIf(process.getuid?.() === 0)("turns SQLite's refusal in a read-only .git/melian into the same advice", () => {
		const { repo, env } = goldenCheckout(goldens["clean-rename"]!);
		const scripted = join(repo, ".git/melian/scripted");
		mkdirSync(scripted, { recursive: true });
		chmodSync(scripted, 0o500);
		try {
			const review = melian(repo, ["review", "main"], env);

			expect(review.status).toBe(2);
			expect(review.stderr).toMatch(
				/Melian cannot write its storage at .*unable to open database file.*MELIAN_STATE_DIR/,
			);
		} finally {
			chmodSync(scripted, 0o700);
		}
	});

	it("reports the state directory as writable by default", () => {
		const { repo } = goldenCheckout(goldens["clean-rename"]!);
		expect(melian(repo, ["doctor"]).stdout).toMatch(/^ok {4}state {7}.*\.git\/melian, writable$/m);
	});
});

describe("melian's command line", { timeout: 60_000 }, () => {
	it("refuses to publish a range", () => {
		const result = melian(root, ["publish", "main"]);
		expect(result.status).toBe(1);
		expect(result.stderr).toContain("Melian never posts a review of a range");
	});

	it("prints usage to stderr and exits 64 without a command, and to stdout with --help", () => {
		expect(melian(root, [])).toMatchObject({
			status: 64,
			stdout: "",
			stderr: expect.stringMatching(/^Usage: melian/),
		});
		expect(melian(root, ["--help"])).toMatchObject({ status: 0, stdout: expect.stringMatching(/^Usage: melian/) });
	});

	it("exits 64 for a command it does not know", () => {
		expect(melian(root, ["reveiw", "main"])).toMatchObject({
			status: 64,
			stderr: expect.stringContaining("unknown command reveiw"),
		});
	});
});

describe("scripted verification", { timeout: 60_000 }, () => {
	it("exits 2 when the verifier tier cannot run", () => {
		const { repo, env } = goldenCheckout(
			goldens["correctness-null-deref"]!,
			undefined,
			`${guardrailsOnly}models:\n  verifier:\n    model: faux/missing\n    unavailable: fail\n`,
		);
		const reviewed = melian(repo, ["review", "main"], env);
		expect(reviewed.status).toBe(2);
		expect(reviewed.stdout).toMatch(/^Verdict: not reviewed/);
		expect(reviewed.stdout).toContain("verifier  failed");
		expect(reviewed.stderr).toContain("the verifier did not judge every claim");
	});

	it("shows verification in JSON and corrections in text, with refutations behind all", () => {
		const golden = goldens["correctness-null-deref"]!;
		const id = findingId({
			file: "src/user.ts",
			rule: "null-dereference",
			snippet: "const manager = user.manager as User;\nreturn manager.name.trim();",
			occurrence: 0,
		});
		const { repo, env } = goldenCheckout(golden, {
			...golden.script,
			verifier: {
				[id]: {
					verdict: "refuted",
					reason: "The scripted guard prevents the failure.",
					correction: "Keep the guarded value.",
					evidence: [{ file: "src/user.ts", line: 7, role: "context" }],
				},
			},
		});
		const reviewed = melian(repo, ["review", "main"], env);
		expect(reviewed.status).toBe(0);
		expect(reviewed.stdout).toContain("1 refuted finding not shown.");
		const stored = JSON.parse(melian(repo, ["findings", "main", "--json"], env).stdout) as StoredVerdict;
		expect(stored.refuted?.[0]?.properties.verification?.verdict).toBe("refuted");
		expect(stored.ran?.some((check) => check.name === "verifier")).toBe(true);
		const all = melian(repo, ["findings", "main", "--all"], env);
		expect(all.stdout).toContain("Refuted: 1 finding");
		expect(all.stdout).toContain("Correction: Keep the guarded value.");
	});
});

it.each([
	["clean-rename", 0],
	["correctness-null-deref", 1],
] as const)(
	"closes the model session after reviewing %s and keeps the verdict",
	(name, status) => {
		const { repo, env } = goldenCheckout(goldens[name]!);
		const preload = new URL("./fixtures/session.ts", import.meta.url).href;
		const result = melian(repo, ["review", "main"], {
			...env,
			NODE_OPTIONS: `--conditions=@melian-agent/source --import=${preload}`,
		});
		expect(result.stderr).toContain("session closed");
		expect(result.stderr).toContain("melian: could not close every model session.");
		expect(result.stderr).not.toContain("provider cleanup failed");
		expect(result.stderr).not.toContain("session expired");
		expect(result.status).toBe(status);
		expect(result.stdout).toContain("Verdict:");
	},
	60000,
);

it("lists old Biome notes through findings after a short review", { timeout: 120_000 }, () => {
	const { repo, env } = staticCheckout("export const b = 2;\n", "export const a = (x: number) => x == 1;\n");
	const review = melian(repo, ["review", "main"], env);
	expect(review.status).toBe(3);
	expect(review.stdout).toContain("1 static.biome");
	expect(review.stdout).toContain("melian findings 'main'");
	expect(review.stdout).not.toContain("noDoubleEquals");
	const full = melian(repo, ["findings", "main"], env);
	expect(full.stdout).toContain("noDoubleEquals");
	expect(full.stdout).toContain("Predates this change");
});
