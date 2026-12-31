import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import {
	Changeset,
	type Decider,
	defaultConfig,
	Lens,
	type ReviewProvider,
	Revision,
	verificationBudget,
} from "@melian-agent/core";
import { RecordedDecider } from "@melian-agent/decisions";
import {
	type ConversationId,
	backgroundContext as context,
	createMemoryStorage,
	createReviewRegistry,
	type Harness,
	type Message,
	openHarness,
	openPublishHarness,
	openSqliteStorage,
	publishReview,
	ReviewHarness,
	readFindings,
	readVerdict,
	reviewChangeset,
	summarizeReview,
	type TaskId,
	unlockCredentials,
} from "@melian-agent/pipeline";
import {
	createFakeModels,
	fauxAssistantMessage,
	fauxToolCall,
	scriptConversations,
	scriptVerifier,
	systemPromptOf,
	textOf,
} from "@melian-agent/pipeline/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VerdictDocument } from "../src/adjudication.ts";
import { builtBy } from "../src/built-by.ts";
import { CallerContext } from "../src/callers.ts";
import { DecisionDocument, decisionExtension, decisionTask } from "../src/decisions.ts";
import { EnclosingFunctions } from "../src/enclosing-functions.ts";
import { findingsVersion } from "../src/findings.ts";
import { defineTask } from "../src/harness.ts";
import { LensDocument } from "../src/lens-tools.ts";
import { lensExtension } from "../src/review.ts";
import { ReviewIndex } from "../src/review-index.ts";
import { SummaryIndex, SummaryTask } from "../src/summarize.ts";
import { type VerificationResult, VerificationTask } from "../src/verification.ts";
import { gitIn } from "./fixtures/repo.ts";
import {
	budgetLenses,
	count,
	crashFinding,
	crashLenses,
	crashRepository,
	endingBudgets,
	readEvents,
	twoLensTiers,
} from "./fixtures/review-scenario.ts";

const crashScript = fileURLToPath(new URL("./fixtures/review-crash.ts", import.meta.url));

// Pi charges an in-flight provider request lost to SIGKILL as the first failed attempt.
// Allow exactly its replacement and keep failures on that second attempt visible.
const resumeAttempt = { enabled: true, maxRetries: 1, baseDelayMs: 1 };
let dir: string;
let repo: string;
let harness: Harness | undefined;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "melian-review-crash-"));
	repo = crashRepository();
});

afterEach(async () => {
	await harness?.close(context);
	harness = undefined;
	rmSync(dir, { recursive: true, force: true });
	rmSync(repo, { recursive: true, force: true });
});

async function killWhen(
	scenario:
		| "finding"
		| "legacy"
		| "request"
		| "callers"
		| "functions"
		| "adjudication"
		| "read"
		| "spent"
		| "tokens"
		| "escalation"
		| "verifier"
		| "verdict"
		| "conflicting-verdict"
		| "lowered-verdict"
		| "decision"
		| "replacement"
		| "lens-failover"
		| "verifier-failover"
		| "wave"
		| "again-verdict"
		| "reports"
		| "refused-report",
	reached: (events: ReturnType<typeof readEvents>) => boolean,
	database: string,
	log: string,
): Promise<void> {
	// The condition resolves workspace packages to their sources, as Vitest does, rather than to a stale or absent build.
	const child = spawn(
		process.execPath,
		["--conditions=@melian-agent/source", crashScript, scenario, repo, database, log],
		{
			stdio: ["ignore", "ignore", "pipe"],
		},
	);
	let stderr = "";
	child.stderr.on("data", (chunk) => {
		stderr += chunk;
	});
	const exited = new Promise<string | number | null>((resolve) =>
		child.on("exit", (code, signal) => resolve(signal ?? code)),
	);
	const deadline = Date.now() + 15_000;
	try {
		while (!reached(readEvents(log))) {
			if (child.exitCode !== null || child.signalCode !== null)
				throw new Error(`crash script exited before the kill point:\n${stderr}`);
			if (Date.now() > deadline) throw new Error(`crash script never reached the kill point:\n${stderr}`);
			await sleep(20);
		}
	} finally {
		child.kill("SIGKILL");
	}
	expect(await exited).toBe("SIGKILL");
}

// The revision `main...feature` reviews, as the findings and verdict documents key it.
function reviewedRevision(): string {
	return Revision.key({
		base: gitIn(repo, "merge-base", "main", "feature"),
		head: gitIn(repo, "rev-parse", "feature"),
	});
}

function toolResults(messages: readonly Message[]): string[] {
	return messages.filter((message) => message.role === "toolResult").map(textOf);
}

describe("report_finding across a crash", { timeout: 30_000 }, () => {
	it("replays and accepts a correction at exactly the lens's full budget", async () => {
		const database = join(dir, "review.sqlite");
		const log = join(dir, "review.jsonl");
		await killWhen("finding", (events) => count(events, "finding-committed") === 1, database, log);

		const fake = createFakeModels({ models: [{ id: "orchestrator" }, { id: "heavy" }] });
		const corrected = { ...crashFinding, explanation: { ...crashFinding.explanation, what: "Corrected." } };
		const requests = scriptConversations(fake, [
			{
				match: "You are the correctness reviewer",
				replies: [
					fauxAssistantMessage(fauxToolCall("report_finding", corrected), { stopReason: "toolUse" }),
					fauxAssistantMessage("Done."),
				],
			},
			{ match: "You are the contracts reviewer", replies: [fauxAssistantMessage("Done.")] },
		]);
		harness = await openHarness(await openSqliteStorage(database), {
			models: fake.models,
			registry: createReviewRegistry(),
			settings: { retry: { enabled: false } },
		});
		harness.resume();
		const lensTask = (await harness.inspect(context)).tasks.find((task) => task.record.kind === "melian.lenses");
		expect(lensTask).toBeDefined();
		const settled = await harness.waitForTask(lensTask!.record.id, context);

		expect(settled.state.outcome.status).toBe("completed");
		const [replayed, correction] = requests["You are the correctness reviewer"]!;
		const [first] = toolResults(replayed!);
		expect(first).toMatch(/^recorded finding [0-9a-f]{16} as introduced\n/);
		const id = /^recorded finding ([0-9a-f]{16})/.exec(first!)![1];
		expect(toolResults(correction!).at(-1)).toBe(
			`${first}\nThis replaced your earlier finding ${id}. If that was a different defect, report it again at different lines or with a different snippet.`,
		);
		const root = await harness.root(context);
		const findings = await readFindings(harness, root.id, reviewedRevision(), context);
		expect(findings.map((finding) => finding.message.text)).toEqual(["Corrected."]);
	});

	// Issue #676's crash: the older of two reports lost only its result, and its replay wrote over the newer one.
	// The replay answers as the first run did, whatever the newer report has made of the finding since.
	it.each([
		["recorded, and the newer raised", "reports", "P1", /^recorded finding [0-9a-f]{16} as introduced\n/],
		[
			"refused, and the newer corrected",
			"refused-report",
			"P2",
			/^\[not recorded: you already reported finding [0-9a-f]{16} at P0, and this report is at P2\./,
		],
	] as const)(
		"leaves the newer of two reports standing when a crash replays the older one, which was %s",
		async (_, scenario, severity, answer) => {
			const database = join(dir, "reports.sqlite");
			const log = join(dir, "reports.jsonl");
			await killWhen(scenario, (events) => count(events, "newer-settled") === 1, database, log);

			const fake = createFakeModels({ models: [{ id: "orchestrator" }, { id: "heavy" }] });
			const requests = scriptConversations(fake, [
				{ match: "You are the correctness reviewer", replies: [fauxAssistantMessage("Done.")] },
				{ match: "You are the contracts reviewer", replies: [fauxAssistantMessage("Done.")] },
			]);
			harness = await openHarness(await openSqliteStorage(database), {
				models: fake.models,
				registry: createReviewRegistry(),
				settings: { retry: { enabled: false } },
			});
			harness.resume();
			const lensTask = (await harness.inspect(context)).tasks.find((task) => task.record.kind === "melian.lenses");
			await harness.waitForTask(lensTask!.record.id, context);

			const results = toolResults(requests["You are the correctness reviewer"]![0]!);
			expect(results).toHaveLength(scenario === "reports" ? 2 : 3);
			const [replayed, newer] = results.slice(-2) as [string, string];
			expect(replayed).toMatch(answer);
			// A refusal quotes what the finding said when it was refused, not what the newer report made it say.
			if (scenario === "refused-report")
				expect(replayed).toMatch(/\nWhat you reported:\n<untrusted-[^>]+>\nFirst\.\n/);
			expect(newer).toMatch(/^recorded finding [0-9a-f]{16} as introduced\n/);
			// The newer one did replace the older; the older's replay replaced nothing.
			expect([replayed, newer].map((result) => result.includes("This replaced your earlier finding"))).toEqual([
				false,
				true,
			]);
			const root = await harness.root(context);
			const findings = await readFindings(harness, root.id, reviewedRevision(), context);
			expect(findings.map((finding) => [finding.message.text, finding.properties.severity])).toEqual([
				["Newer.", severity],
			]);
			// Each report counts once, the older in its place, so its replay spends no correction.
			const stored = [];
			for (let id = 1; id < 60; id++) {
				const lens = await harness.snapshot(LensDocument, id as ConversationId, context);
				if (lens?.lens?.name === "correctness") stored.push(Object.values(lens.spend!.reports!)[0]);
			}
			expect(stored).toHaveLength(1);
			expect(stored[0]).toHaveLength(scenario === "reports" ? 2 : 3);
			expect(stored[0]).toEqual([...new Set(stored[0])].sort((a, b) => a - b));
		},
	);

	it("refuses an older Melian's call replayed after a crash, saying what evidence must be, and takes the lens's retry", async () => {
		const database = join(dir, "legacy.sqlite");
		const log = join(dir, "legacy.jsonl");
		await killWhen("legacy", (events) => count(events, "legacy-call-accepted") === 1, database, log);

		const fake = createFakeModels({ models: [{ id: "orchestrator" }, { id: "heavy" }] });
		const requests = scriptConversations(fake, [
			{
				match: "You are the correctness reviewer",
				replies: [
					fauxAssistantMessage(fauxToolCall("report_finding", crashFinding), { stopReason: "toolUse" }),
					fauxAssistantMessage("Done."),
				],
			},
			{ match: "You are the contracts reviewer", replies: [fauxAssistantMessage("Done.")] },
		]);
		harness = await openHarness(await openSqliteStorage(database), {
			models: fake.models,
			registry: createReviewRegistry(),
			settings: { retry: { enabled: false } },
		});
		harness.resume();
		const lensTask = (await harness.inspect(context)).tasks.find((task) => task.record.kind === "melian.lenses");
		expect(lensTask).toBeDefined();
		const settled = await harness.waitForTask(lensTask!.record.id, context);

		expect(settled.state.outcome.status).toBe("completed");
		const [replayed, retried] = requests["You are the correctness reviewer"]!;
		expect(toolResults(replayed!)).toEqual([
			expect.stringContaining(
				"evidence must be a list of one or more locations, each { file, line, endLine, role }",
			),
		]);
		expect(toolResults(retried!).at(-1)).toMatch(/^recorded finding [0-9a-f]{16} as introduced\n/);
		const root = await harness.root(context);
		const findings = await readFindings(harness, root.id, reviewedRevision(), context);
		expect(findings.map((finding) => finding.properties.failureScenario)).toEqual([crashFinding.failureScenario]);
	});

	it.each([true, false])(
		"attaches a repeat call to the crashed review and counts the interrupted attempt (retry=%s)",
		async (retry) => {
			const database = join(dir, "repeat.sqlite");
			const log = join(dir, "repeat.jsonl");
			await killWhen("request", (events) => count(events, "model-request") === 2, database, log);

			const fake = createFakeModels({ models: [{ id: "orchestrator" }, { id: "heavy" }] });
			const requests = scriptConversations(fake, [
				{ match: "You are the correctness reviewer", replies: [fauxAssistantMessage("Done.")] },
				{ match: "You are the contracts reviewer", replies: [fauxAssistantMessage("Done.")] },
			]);
			harness = await openHarness(await openSqliteStorage(database), {
				models: fake.models,
				registry: createReviewRegistry(),
				settings: { retry: retry ? resumeAttempt : { enabled: false } },
			});
			const heavy = fake.ref("heavy");
			const review = reviewChangeset({
				harness,
				changeset: await Changeset.resolve(repo, "main...feature"),
				config: {
					...defaultConfig,
					tiers: twoLensTiers,
					models: { heavy: { model: `${heavy.provider}/${heavy.modelId}` } },
				},
				lenses: crashLenses(await Lens.load(repo, { kind: "worktree" }, ["src/user.ts"])),
				standards: [],
				checks: [],
				models: fake.review,
			});

			if (!retry) {
				await expect(review).rejects.toMatchObject({
					code: "lensFailed",
					verdict: {
						notRun: expect.arrayContaining([
							expect.objectContaining({
								name: "lens.correctness",
								error: expect.stringContaining("The host stopped while the model was answering"),
							}),
							expect.objectContaining({
								name: "lens.contracts",
								error: expect.stringContaining("The host stopped while the model was answering"),
							}),
						]),
					},
				});
				expect(fake.provider.state.callCount).toBe(0);
				return;
			}
			await review;
			expect(requests["You are the correctness reviewer"]).toHaveLength(1);
			expect(requests["You are the contracts reviewer"]).toHaveLength(1);
			expect(fake.provider.state.callCount).toBe(2);
			const lensTasks = (await harness.inspect(context)).tasks.filter(
				(task) => task.record.kind === "melian.lenses",
			);
			expect(lensTasks).toEqual([]);
		},
	);

	it("says a crashed lens task resumes a model, before anything resumes it, and a finished review none", async () => {
		const database = join(dir, "resumes.sqlite");
		const log = join(dir, "resumes.jsonl");
		await killWhen("request", (events) => count(events, "model-request") === 2, database, log);

		const fake = createFakeModels({ models: [{ id: "orchestrator" }, { id: "heavy" }] });
		scriptConversations(fake, [
			{ match: "You are the correctness reviewer", replies: [fauxAssistantMessage("Done.")] },
			{ match: "You are the contracts reviewer", replies: [fauxAssistantMessage("Done.")] },
		]);
		const reopened = await ReviewHarness.open(await openSqliteStorage(database), fake.review);
		harness = reopened.harness;

		expect(await reopened.resumesModels(context)).toBe(true);
		expect(await reopened.resumedProviders(context)).toEqual(["faux"]);
		expect(fake.provider.state.callCount).toBe(0);

		const heavy = fake.ref("heavy");
		await reviewChangeset({
			harness,
			changeset: await Changeset.resolve(repo, "main...feature"),
			config: {
				...defaultConfig,
				tiers: twoLensTiers,
				models: { heavy: { model: `${heavy.provider}/${heavy.modelId}` } },
			},
			lenses: crashLenses(await Lens.load(repo, { kind: "worktree" }, ["src/user.ts"])),
			standards: [],
			checks: [],
			models: fake.review,
		});

		expect(await reopened.resumesModels(context)).toBe(false);
		expect(await reopened.resumedProviders(context)).toEqual([]);
	});

	it.each(["lens-failover", "verifier-failover"] as const)(
		"keeps the abandoned provider locked while a live %s task attaches after a real kill",
		async (scenario) => {
			const database = join(dir, `${scenario}.sqlite`);
			await killWhen(
				scenario,
				(events) => count(events, "model-request") === 1,
				database,
				join(dir, `${scenario}.jsonl`),
			);
			const providers = ["faux", "fallback-provider"];
			const markers = providers.map((provider) => join(dir, provider));
			const credentials = providers.map((provider, index) => ({
				name: provider,
				provider,
				type: "api_key" as const,
				file: "f",
				value: { kind: "command" as const, command: `echo run >> ${markers[index]}; echo test-key` },
			}));
			const fake = createFakeModels({
				models: [{ id: "orchestrator" }, { id: "heavy" }, { id: "medium" }],
				credentials,
				authPath: join(dir, "absent"),
			});
			const fallback = createFakeModels(
				{ provider: "fallback-provider", models: [{ id: "heavy" }], credentials },
				fake.review,
			);
			const entered = Promise.withResolvers<void>();
			const release = Promise.withResolvers<void>();
			const match =
				scenario === "lens-failover" ? "You are the correctness reviewer" : "Melian adversarial verifier";
			const requests = scriptConversations(fallback, [
				{
					match,
					replies: [
						async (messages) => {
							entered.resolve();
							await release.promise;
							return scenario === "lens-failover" ? fauxAssistantMessage("Done.") : scriptVerifier(messages);
						},
						fauxAssistantMessage("Done."),
					],
				},
			]);
			const reopened = await ReviewHarness.open(await openSqliteStorage(database), fake.review);
			harness = reopened.harness;
			const kind = scenario === "lens-failover" ? "melian.lenses" : "melian.verification";
			const task = (await harness.inspect(context)).tasks.find((task) => task.record.kind === kind)!;
			const wait = vi.spyOn(harness, "waitForTask");
			const unlock = vi.fn(async (providers: readonly string[]) => unlockCredentials(fake.review, providers));
			expect(await reopened.resumedProviders(context)).toEqual(["fallback-provider"]);
			await unlock(await reopened.resumedProviders(context));
			const heavy = fake.ref("heavy");
			const medium = fake.ref("medium");
			const pending = reviewChangeset({
				harness,
				changeset: await Changeset.resolve(repo, "main...feature"),
				config: {
					...defaultConfig,
					tiers: scenario === "lens-failover" ? { full: ["lens.correctness"] } : twoLensTiers,
					models: {
						medium: { model: `${medium.provider}/${medium.modelId}` },
						heavy: {
							model: `${heavy.provider}/${heavy.modelId}`,
							...(scenario === "lens-failover" ? { fallbacks: ["fallback-provider/heavy"] } : {}),
						},
						...(scenario === "verifier-failover"
							? {
									verifier: {
										model: `${medium.provider}/${medium.modelId}`,
										fallbacks: ["fallback-provider/heavy"],
									},
								}
							: {}),
					},
				},
				lenses: crashLenses(await Lens.load(repo, { kind: "worktree" }, ["src/user.ts"])),
				standards: [],
				checks: [],
				models: fake.review,
				unlockModels: unlock,
			});
			try {
				// A hard restart waits for Pi's retry backoff before entering the fallback.
				await Promise.race([entered.promise, pending]);
				expect(requests[match]).toHaveLength(1);
				await vi.waitFor(() => expect(wait).toHaveBeenCalledWith(task.record.id, context));
				expect((await harness.getTask(task.record.id, context))!.state.status).not.toBe("terminal");
				expect(unlock.mock.calls).toEqual([[["fallback-provider"]]]);
				expect(existsSync(markers[0]!)).toBe(false);
				expect(readFileSync(markers[1]!, "utf8")).toBe("run\n");
			} finally {
				release.resolve();
				await pending.catch(() => undefined);
			}
			await pending;
			expect(fake.provider.state.callCount).toBe(0);
			expect(requests[match]).toHaveLength(scenario === "lens-failover" ? 1 : 2);
			expect(existsSync(markers[0]!)).toBe(false);
		},
	);

	it.each([
		[
			"a triage decision",
			"decision",
			(events: ReturnType<typeof readEvents>) => count(events, "decision-asked") === 1,
		],
		[
			"a verification",
			"verifier",
			(events: ReturnType<typeof readEvents>) =>
				events.some((event) => event.event === "model-request" && event.lens === "verifier"),
		],
	] as const)("says a crashed %s resumes a model", async (_, scenario, reached) => {
		const database = join(dir, `${scenario}-resumes.sqlite`);
		await killWhen(scenario, reached, database, join(dir, `${scenario}-resumes.jsonl`));

		const fake = createFakeModels({ models: [{ id: "orchestrator" }, { id: "heavy" }] });
		const decider: Decider = { name: "parked", calibrated: false, decide: async () => ({ answers: [] }) };
		const reopened = await ReviewHarness.open(await openSqliteStorage(database), fake.review, {
			retry: false,
			...(scenario === "decision" ? { decider } : {}),
		});
		harness = reopened.harness;
		const kinds = (await harness.inspect(context)).tasks.map((task) => task.record.kind);

		expect(kinds).toContain(scenario === "decision" ? "melian.decision" : "melian.verification");
		expect(await reopened.resumedProviders(context)).toEqual(scenario === "decision" ? [] : ["faux"]);
		expect(await reopened.resumesModels(context)).toBe(true);
	});

	it("reads a live fallback decider's provider from its stored key", async () => {
		const fake = createFakeModels();
		const decider: Decider = {
			name: "llm-fallback:triage-provider/model",
			calibrated: false,
			decide: async () => ({ answers: [] }),
		};
		const reopened = await ReviewHarness.open(createMemoryStorage(), fake.review, { retry: false, decider });
		harness = reopened.harness;
		const root = await harness.root(context);
		await root.commit(async (tx) => {
			await tx.createTask(
				decisionTask(decider),
				{
					root: root.id,
					revision: "r",
					key: JSON.stringify({ decider: decider.name }),
					request: { questionSet: { name: "triage", version: "1" }, state: "", questions: [] },
					...builtBy("triage"),
				},
				{ ownership: { kind: "conversation" } },
			);
		}, context);
		expect(await reopened.resumedProviders(context)).toEqual(["triage-provider"]);
	});

	it("reads a live fallback decider's provider from the decider its task names", async () => {
		const fake = createFakeModels();
		const decider: Decider = {
			name: "llm-fallback:triage-provider/model",
			calibrated: false,
			decide: async () => ({ answers: [] }),
		};
		const reopened = await ReviewHarness.open(createMemoryStorage(), fake.review, { retry: false, decider });
		harness = reopened.harness;
		const root = await harness.root(context);
		await root.commit(async (tx) => {
			await tx.createTask(
				decisionTask(decider),
				{
					root: root.id,
					revision: "r",
					key: "0".repeat(64),
					decider: { name: decider.name },
					request: { questionSet: { name: "triage", version: "1" }, state: "", questions: [] },
					...builtBy("triage"),
				},
				{ ownership: { kind: "conversation" } },
			);
		}, context);
		expect(await reopened.resumedProviders(context)).toEqual(["triage-provider"]);
	});

	it.each([
		["the decider this harness runs", "llm-fallback:triage-provider/model", ["triage-provider", "triage-fallback"]],
		["another decider", "llm-fallback:other-provider/model", ["other-provider"]],
	])("names every provider of the route for a live decision task %s will run", async (_label, named, expected) => {
		const fake = createFakeModels();
		const decider: Decider = {
			name: "llm-fallback:triage-provider/model",
			calibrated: false,
			decide: async () => ({ answers: [] }),
		};
		const reopened = await ReviewHarness.open(createMemoryStorage(), fake.review, {
			retry: false,
			decider,
			deciderProviders: ["triage-provider", "triage-fallback"],
		});
		harness = reopened.harness;
		const root = await harness.root(context);
		await root.commit(async (tx) => {
			await tx.createTask(
				decisionTask(decider),
				{
					root: root.id,
					revision: "r",
					key: "0".repeat(64),
					decider: { name: named },
					request: { questionSet: { name: "triage", version: "1" }, state: "", questions: [] },
					...builtBy("triage"),
				},
				{ ownership: { kind: "conversation" } },
			);
		}, context);
		expect(await reopened.resumedProviders(context)).toEqual(expected);
	});

	it("names a decision task's provider from its name when the harness has providers but no decider", async () => {
		const fake = createFakeModels();
		const reopened = await ReviewHarness.open(createMemoryStorage(), fake.review, {
			retry: false,
			deciderProviders: ["unused-provider"],
		});
		harness = reopened.harness;
		const decider: Decider = {
			name: "llm-fallback:triage-provider/model",
			calibrated: false,
			decide: async () => ({ answers: [] }),
		};
		const root = await harness.root(context);
		await root.commit(async (tx) => {
			await tx.createTask(
				decisionTask(decider),
				{
					root: root.id,
					revision: "r",
					key: "0".repeat(64),
					decider: { name: decider.name },
					request: { questionSet: { name: "triage", version: "1" }, state: "", questions: [] },
					...builtBy("triage"),
				},
				{ ownership: { kind: "conversation" } },
			);
		}, context);
		expect(await reopened.resumedProviders(context)).toEqual(["triage-provider"]);
	});

	it("unlocks no provider for a live fallback decider's task another build created", async () => {
		const decider: Decider = {
			name: "llm-fallback:triage-provider/model",
			calibrated: false,
			decide: async () => ({ answers: [] }),
		};
		const reopened = await ReviewHarness.open(createMemoryStorage(), createFakeModels().review, {
			retry: false,
			decider,
		});
		harness = reopened.harness;
		const root = await harness.root(context);
		await root.commit(async (tx) => {
			await tx.createTask(
				decisionTask(decider),
				{
					root: root.id,
					revision: "r",
					key: "0".repeat(64),
					decider: { name: decider.name },
					request: { questionSet: { name: "triage", version: "1" }, state: "", questions: [] },
					...builtBy("triage"),
					code: "another build",
				},
				{ ownership: { kind: "conversation" } },
			);
		}, context);
		expect(await reopened.resumedProviders(context)).toEqual([]);
		expect(await reopened.resumesModels(context)).toBe(false);
	});

	it("unlocks no provider for a decider whose name only contains the fallback's prefix", async () => {
		const decider: Decider = {
			name: "x-llm-fallback:triage-provider/model",
			calibrated: false,
			decide: async () => ({ answers: [] }),
		};
		const reopened = await ReviewHarness.open(createMemoryStorage(), createFakeModels().review, {
			retry: false,
			decider,
		});
		harness = reopened.harness;
		const root = await harness.root(context);
		await root.commit(async (tx) => {
			await tx.createTask(
				decisionTask(decider),
				{
					root: root.id,
					revision: "r",
					key: "0".repeat(64),
					decider: { name: decider.name },
					request: { questionSet: { name: "triage", version: "1" }, state: "", questions: [] },
					...builtBy("triage"),
				},
				{ ownership: { kind: "conversation" } },
			);
		}, context);
		expect(await reopened.resumedProviders(context)).toEqual([]);
	});

	it("asks a versioned decider for a legacy decision task that names it only in its key", async () => {
		const decide = vi.fn(async () => ({ answers: [] }));
		const decider: Decider = { name: "recorded", version: "v1", calibrated: false, decide };
		const reopened = await ReviewHarness.open(createMemoryStorage(), createFakeModels().review, {
			retry: false,
			decider,
		});
		harness = reopened.harness;
		const root = await harness.root(context);
		const id = await root.commit(
			(tx) =>
				tx.createTask(
					decisionTask(decider),
					{
						root: root.id,
						revision: "r",
						key: JSON.stringify({ decider: decider.name }),
						request: { questionSet: { name: "triage", version: "1" }, state: "", questions: [] },
						...builtBy("triage"),
					},
					{ ownership: { kind: "conversation" } },
				),
			context,
		);
		harness.resume();
		const settled = await harness.waitForTask(id, context);
		expect(decide).toHaveBeenCalledTimes(1);
		expect(settled.state.outcome?.status).not.toBe("aborted");
	});

	describe("resumed providers of a stored route", () => {
		const model = (provider: string) => ({ provider, modelId: "m" });
		type Run = { key: string; route: { provider: string; modelId: string }[]; escalation?: { next: Run } };
		const run = (key: string, route: string[], next?: Run): Run => ({
			key,
			route: route.map(model),
			...(next === undefined ? {} : { escalation: { next } }),
		});

		// Stores a task whose checkpoint is what the given crash left, and returns what a repeat run would unlock.
		async function providersOf(
			kind: "melian.lenses" | "melian.verification",
			input: Record<string, unknown>,
			checkpoint: Record<string, unknown>,
		): Promise<string[]> {
			const fake = createFakeModels();
			const reopened = await ReviewHarness.open(createMemoryStorage(), fake.review, { retry: false });
			harness = reopened.harness;
			const root = await harness.root(context);
			const found = [...(lensExtension.tasks ?? []), VerificationTask].find(
				(task) => (task as unknown as { definition: { name: string } }).definition.name === kind,
			) as unknown as { definition: Parameters<typeof defineTask>[0] };
			const stored = defineTask({
				...found.definition,
				initial: () => checkpoint,
			} as never) as unknown as typeof SummaryTask;
			await root.commit(async (tx) => {
				const built = builtBy(kind === "melian.lenses" ? "lens" : "verifier");
				await tx.createTask(stored, { root: root.id, ...built, ...input } as never, {
					ownership: { kind: "conversation" },
				});
			}, context);
			expect(fake.provider.state.callCount).toBe(0);
			return (await reopened.resumedProviders(context)).sort();
		}

		const lens = (escalateAt?: string) => ({
			lenses: [run("q", ["a", "b"], run("c", ["c", "d"]))],
			...(escalateAt === undefined ? {} : { escalateAt }),
		});
		const reviewing = (attempts: Record<string, number>, escalations?: Record<string, unknown>) => ({
			phase: "review",
			children: {},
			attempts,
			...(escalations === undefined ? {} : { escalations }),
		});

		it("drops a lens provider the task already failed over from, and keeps the ones it can still reach", async () => {
			expect(await providersOf("melian.lenses", lens(), reviewing({ q: 1 }))).toEqual(["b"]);
			expect(await providersOf("melian.lenses", lens(), { phase: "spawn" })).toEqual(["a", "b"]);
		});

		it("counts a quick lens's escalation route only when the task can escalate", async () => {
			expect(await providersOf("melian.lenses", lens("P1"), reviewing({ q: 0 }))).toEqual(["a", "b", "c", "d"]);
			expect(await providersOf("melian.lenses", lens(), reviewing({ q: 0 }))).toEqual(["a", "b"]);
		});

		it("counts a lens run that escalated only through its escalation run's current attempt", async () => {
			const decided = { q: { trigger: {}, carried: [] } };
			expect(await providersOf("melian.lenses", lens("P1"), reviewing({ q: 1, c: 1 }, decided))).toEqual(["d"]);
		});

		it("counts no provider for a lens the task copies, and every provider of the lens it asks", async () => {
			const input = { lenses: [run("q", ["a", "b"]), run("r", ["e"])], reused: { r: { task: "t", outcomes: {} } } };
			expect(await providersOf("melian.lenses", input, { phase: "spawn" })).toEqual(["a", "b"]);
		});

		it("drops a verifier provider the candidate already failed over from", async () => {
			const input = { candidates: [{ key: "k", route: ["a", "b", "c"].map(model) }] };
			expect(
				await providersOf("melian.verification", input, { phase: "verify", children: {}, attempts: { k: 1 } }),
			).toEqual(["b", "c"]);
			expect(await providersOf("melian.verification", input, { phase: "spawn" })).toEqual(["a", "b", "c"]);
		});
	});

	it("aborts at open a walkthrough task an earlier process left, so it resumes no model", async () => {
		const database = join(dir, "walkthrough.sqlite");
		const fake = createFakeModels({ models: [{ id: "orchestrator" }, { id: "light" }] });
		const earlier = await openHarness(await openSqliteStorage(database), {
			models: fake.models,
			registry: createReviewRegistry(),
		});
		const root = await earlier.root(context, { agent: { model: fake.ref("orchestrator") } });
		const task = await root.commit(
			(tx) =>
				tx.createTask(
					SummaryTask,
					{
						root: root.id,
						revision: "r",
						prompt: "p",
						model: fake.ref("light"),
						paths: [],
						...builtBy("walkthrough"),
					},
					{ ownership: { kind: "conversation" } },
				),
			context,
		);
		await earlier.close(context);

		const reopened = await ReviewHarness.open(await openSqliteStorage(database), fake.review, { retry: false });
		harness = reopened.harness;
		// A task left live would ask the light model this reply.
		scriptConversations(fake, [
			{ match: "You write Melian's walkthrough", replies: [fauxAssistantMessage("A walkthrough.")] },
		]);
		expect(await reopened.resumesModels(context)).toBe(false);
		expect(await reopened.resumedProviders(context)).toEqual([]);
		harness.resume();
		const { state } = await harness.waitForTask(task, context);
		expect(state.outcome.status).toBe("aborted");
		expect(fake.provider.state.callCount).toBe(0);
	});

	it("replaces, rather than attaches to, a same-route walkthrough the harness marked aborted as it opened", async () => {
		const database = join(dir, "walkthrough-marked.sqlite");
		const fake = createFakeModels({ models: [{ id: "orchestrator" }, { id: "light" }] });
		const changeset = await Changeset.resolve(repo, "main...feature");
		const revision = Revision.key(changeset.revision);
		const light = fake.ref("light");
		const earlier = await openHarness(await openSqliteStorage(database), {
			models: fake.models,
			registry: createReviewRegistry(),
		});
		const root = await earlier.root(context, { agent: { model: fake.ref("orchestrator") } });
		await root.commit(async (tx) => {
			const task = await tx.createTask(
				SummaryTask,
				{ root: root.id, revision, prompt: "Summarise the change.", model: light, paths: [] },
				{ ownership: { kind: "conversation" } },
			);
			(await tx.doc(SummaryIndex, root.id)).tasks[revision] = task;
		}, context);
		await earlier.close(context);

		const reopened = await ReviewHarness.open(await openSqliteStorage(database), fake.review, { retry: false });
		harness = reopened.harness;
		scriptConversations(fake, [
			{
				match: "You write Melian's walkthrough",
				replies: [
					fauxAssistantMessage(
						[fauxToolCall("record_walkthrough", { summary: "Written after the crash.", files: [] })],
						{ stopReason: "toolUse" },
					),
				],
			},
		]);
		await summarizeReview({
			harness,
			changeset,
			config: { ...defaultConfig, models: { light: { model: `${light.provider}/${light.modelId}` } } },
			models: fake.review,
			origin: {
				kind: "pull-request",
				repository: { owner: "melian-agent", name: "example" },
				pullRequest: 7,
				base: changeset.revision.base,
				head: changeset.revision.head,
			},
		});
		const document = await harness.snapshot(VerdictDocument, (await harness.root(context)).id, context);
		expect(document?.walkthroughNotes?.[revision]).toBeUndefined();
		expect(
			Object.values(document?.routedWalkthroughs?.[revision] ?? {}).map(({ walkthrough }) => walkthrough.summary),
		).toEqual(["Written after the crash."]);
	});

	it("unlocks nothing for a same-route walkthrough marked aborted once the attempts are spent", async () => {
		const database = join(dir, "walkthrough-marked-cap.sqlite");
		const fake = createFakeModels({ models: [{ id: "orchestrator" }, { id: "light" }] });
		const changeset = await Changeset.resolve(repo, "main...feature");
		const revision = Revision.key(changeset.revision);
		const light = fake.ref("light");
		const earlier = await openHarness(await openSqliteStorage(database), {
			models: fake.models,
			registry: createReviewRegistry(),
		});
		const root = await earlier.root(context, { agent: { model: fake.ref("orchestrator") } });
		await root.commit(async (tx) => {
			(await tx.doc(VerdictDocument, root.id)).walkthroughAttempts = { [revision]: 2 };
			const task = await tx.createTask(
				SummaryTask,
				{ root: root.id, revision, prompt: "Summarise the change.", model: light, paths: [] },
				{ ownership: { kind: "conversation" } },
			);
			(await tx.doc(SummaryIndex, root.id)).tasks[revision] = task;
		}, context);
		await earlier.close(context);

		const reopened = await ReviewHarness.open(await openSqliteStorage(database), fake.review, { retry: false });
		harness = reopened.harness;
		const unlockModels = vi.fn(async () => {});
		await summarizeReview({
			harness,
			changeset,
			config: { ...defaultConfig, models: { light: { model: `${light.provider}/${light.modelId}` } } },
			models: fake.review,
			origin: {
				kind: "pull-request",
				repository: { owner: "melian-agent", name: "example" },
				pullRequest: 7,
				base: changeset.revision.base,
				head: changeset.revision.head,
			},
			unlockModels,
		});
		expect(unlockModels).not.toHaveBeenCalled();
		expect(fake.provider.state.callCount).toBe(0);
	});

	it("attaches a repeat call whose caller context is unavailable, and keeps the first call's caller section", async () => {
		const database = join(dir, "callers.sqlite");
		const log = join(dir, "callers.jsonl");
		await killWhen("callers", (events) => count(events, "model-request") === 2, database, log);

		const fake = createFakeModels({ models: [{ id: "orchestrator" }, { id: "heavy" }] });
		const requests = scriptConversations(fake, [
			{ match: "You are the correctness reviewer", replies: [fauxAssistantMessage("Done.")] },
			{ match: "You are the contracts reviewer", replies: [fauxAssistantMessage("Done.")] },
		]);
		harness = await openHarness(await openSqliteStorage(database), {
			models: fake.models,
			registry: createReviewRegistry(),
			settings: { retry: resumeAttempt },
		});
		const heavy = fake.ref("heavy");
		await reviewChangeset({
			harness,
			changeset: await Changeset.resolve(repo, "main...feature"),
			config: {
				...defaultConfig,
				tiers: twoLensTiers,
				models: { heavy: { model: `${heavy.provider}/${heavy.modelId}` } },
			},
			lenses: crashLenses(await Lens.load(repo, { kind: "worktree" }, ["src/user.ts"])),
			standards: [],
			checks: [],
			models: fake.review,
			callers: CallerContext.unavailable("graph missing on the rerun"),
		});

		expect(requests["You are the correctness reviewer"]).toHaveLength(1);
		expect(requests["You are the contracts reviewer"]).toHaveLength(1);
		expect(fake.provider.state.callCount).toBe(2);
		for (const [match, [request]] of Object.entries(requests)) {
			expect(systemPromptOf(request!), match).toContain("First");
		}
	});

	// Enclosing functions join the lens run's request, by the maintainer's ruling of 2026-11-14, so a repeat call that
	// reads none asks again in a task of its own, and the crashed run is aborted rather than resumed.
	it("runs again, rather than attach, a repeat call that cannot read the functions the first call read", async () => {
		const database = join(dir, "functions.sqlite");
		const log = join(dir, "functions.jsonl");
		await killWhen("functions", (events) => count(events, "model-request") === 2, database, log);

		const fake = createFakeModels({ models: [{ id: "orchestrator" }, { id: "medium" }, { id: "heavy" }] });
		const requests = scriptConversations(fake, [
			{ match: "You are the correctness reviewer", replies: [fauxAssistantMessage("Done.")] },
			{ match: "You are the contracts reviewer", replies: [fauxAssistantMessage("Done.")] },
		]);
		harness = await openHarness(await openSqliteStorage(database), {
			models: fake.models,
			registry: createReviewRegistry(),
			settings: { retry: { enabled: false } },
		});
		vi.spyOn(EnclosingFunctions, "read").mockImplementation(async () =>
			Object.assign(EnclosingFunctions.none(), { unavailable: "no compiler on the repeat" }),
		);
		const heavy = fake.ref("heavy");
		const medium = fake.ref("medium");
		const { verdict } = await reviewChangeset({
			harness,
			changeset: await Changeset.resolve(repo, "main...feature"),
			config: {
				...defaultConfig,
				tiers: twoLensTiers,
				models: {
					medium: { model: `${medium.provider}/${medium.modelId}` },
					heavy: { model: `${heavy.provider}/${heavy.modelId}` },
				},
				lenses: { correctness: { level: { floor: "deep", ceiling: "deep" } } },
			},
			lenses: crashLenses(await Lens.load(repo, { kind: "worktree" }, ["src/user.ts"])),
			standards: [],
			checks: [],
			models: fake.review,
		});

		expect(requests["You are the correctness reviewer"]).toHaveLength(1);
		expect(requests["You are the contracts reviewer"]).toHaveLength(1);
		expect(fake.provider.state.callCount).toBe(2);
		const [resumed] = requests["You are the correctness reviewer"]!;
		const prompt = resumed!
			.filter((message) => message.role === "user")
			.map(textOf)
			.join("\n");
		expect(prompt).not.toContain('label="function"');
		expect(verdict.ran?.find((check) => check.name === "lens.correctness")?.reason ?? "").toContain(
			"no compiler on the repeat",
		);
	});

	it("records the caller notes and coverage of the call that rendered the section a repeat call finished", async () => {
		const database = join(dir, "callers-record.sqlite");
		const log = join(dir, "callers-record.jsonl");
		await killWhen("callers", (events) => count(events, "model-request") === 2, database, log);

		const fake = createFakeModels({ models: [{ id: "orchestrator" }, { id: "heavy" }] });
		scriptConversations(fake, [
			{ match: "You are the correctness reviewer", replies: [fauxAssistantMessage("Done.")] },
			{ match: "You are the contracts reviewer", replies: [fauxAssistantMessage("Done.")] },
		]);
		harness = await openHarness(await openSqliteStorage(database), {
			models: fake.models,
			registry: createReviewRegistry(),
			settings: { retry: resumeAttempt },
		});
		const heavy = fake.ref("heavy");
		vi.spyOn(CallerContext.prototype, "recordCoverage").mockImplementation(async function (this: CallerContext) {
			return { review: `paths:${this.coverageSource()?.paths.join(",") ?? "none"}` };
		});
		const repeat = async (callers: CallerContext) =>
			reviewChangeset({
				harness: harness!,
				changeset: await Changeset.resolve(repo, "main...feature"),
				config: {
					...defaultConfig,
					static: { ...defaultConfig.static, enola: { ...defaultConfig.static.enola, enabled: true } },
					tiers: twoLensTiers,
					models: { heavy: { model: `${heavy.provider}/${heavy.modelId}` } },
				},
				lenses: crashLenses(await Lens.load(repo, { kind: "worktree" }, ["src/user.ts"])),
				standards: [],
				checks: [],
				models: fake.review,
				callers,
			});
		const lensRecords = (result: Awaited<ReturnType<typeof repeat>>) =>
			result.verdict.ran!.filter((record) => record.name.startsWith("lens."));

		const second = await repeat(CallerContext.unavailable("graph missing on the rerun"));
		const third = await repeat(CallerContext.unavailable("graph missing on the third call"));

		for (const result of [second, third])
			for (const record of lensRecords(result)) {
				expect(record.coverage).toEqual({ review: "paths:caller.ts" });
				expect(record.reason ?? "").toContain("Call one's note");
				expect(record.reason ?? "").not.toContain("Callers unavailable");
			}
		expect(third.verdict.fingerprint()).toBe(second.verdict.fingerprint());
	});

	it("falls back to the finishing call's notes for a lens task that stored no caller context", async () => {
		const database = join(dir, "callers-old.sqlite");
		const log = join(dir, "callers-old.jsonl");
		await killWhen("request", (events) => count(events, "model-request") === 2, database, log);

		const fake = createFakeModels({ models: [{ id: "orchestrator" }, { id: "heavy" }] });
		scriptConversations(fake, [
			{ match: "You are the correctness reviewer", replies: [fauxAssistantMessage("Done.")] },
			{ match: "You are the contracts reviewer", replies: [fauxAssistantMessage("Done.")] },
		]);
		harness = await openHarness(await openSqliteStorage(database), {
			models: fake.models,
			registry: createReviewRegistry(),
			settings: { retry: resumeAttempt },
		});
		const heavy = fake.ref("heavy");
		const result = await reviewChangeset({
			harness,
			changeset: await Changeset.resolve(repo, "main...feature"),
			config: {
				...defaultConfig,
				static: { ...defaultConfig.static, enola: { ...defaultConfig.static.enola, enabled: true } },
				tiers: twoLensTiers,
				models: { heavy: { model: `${heavy.provider}/${heavy.modelId}` } },
			},
			lenses: crashLenses(await Lens.load(repo, { kind: "worktree" }, ["src/user.ts"])),
			standards: [],
			checks: [],
			models: fake.review,
			callers: CallerContext.unavailable("graph missing on the rerun"),
		});

		for (const record of result.verdict.ran!.filter((each) => each.name.startsWith("lens.")))
			expect(record.reason).toContain("Callers unavailable: graph missing on the rerun");
	});

	it("does not resume a crashed run on one route once a review on another starts, and reads only the new run", async () => {
		const database = join(dir, "rerouted.sqlite");
		const log = join(dir, "rerouted.jsonl");
		await killWhen("request", (events) => count(events, "model-request") === 2, database, log);

		const fake = createFakeModels({ models: [{ id: "orchestrator" }, { id: "heavy" }, { id: "backup" }] });
		const askedBy: string[] = [];
		const answer = (_: readonly Message[], model: string) => {
			askedBy.push(model);
			return fauxAssistantMessage("Done.");
		};
		scriptConversations(fake, [
			{ match: "You are the correctness reviewer", replies: [answer, answer] },
			{ match: "You are the contracts reviewer", replies: [answer, answer] },
		]);
		harness = await openHarness(await openSqliteStorage(database), {
			models: fake.models,
			registry: createReviewRegistry(),
			settings: { retry: { enabled: false } },
		});
		const crashed = (await harness.inspect(context)).tasks.find((task) => task.record.kind === "melian.lenses");
		expect(crashed).toBeDefined();
		const backup = fake.ref("backup");
		const { verdict } = await reviewChangeset({
			harness,
			changeset: await Changeset.resolve(repo, "main...feature"),
			config: {
				...defaultConfig,
				tiers: twoLensTiers,
				models: { heavy: { model: `${backup.provider}/${backup.modelId}` } },
			},
			lenses: crashLenses(await Lens.load(repo, { kind: "worktree" }, ["src/user.ts"])),
			standards: [],
			checks: [],
			models: fake.review,
		});

		// The crashed run on heavy is aborted before anything resumes it, so only the new run's model is asked.
		expect(askedBy).toEqual(["backup", "backup"]);
		const old = await harness.getTask(crashed!.record.id, context);
		expect(old?.state).toMatchObject({ status: "terminal", outcome: { status: "aborted" } });
		expect(verdict.ran?.filter((check) => check.name.startsWith("lens."))).toHaveLength(2);
	});

	it.each([
		["replaced", 999_999],
		["rewrote without a lens task, as one that selected no lens does", undefined],
	])("aborts, on opening, a crashed lens run a later review %s, so it asks no model", async (_, named) => {
		const database = join(dir, "replaced.sqlite");
		const log = join(dir, "replaced.jsonl");
		await killWhen("request", (events) => count(events, "model-request") === 2, database, log);

		const fake = createFakeModels({ models: [{ id: "orchestrator" }, { id: "heavy" }] });
		const requests = scriptConversations(fake, [
			{ match: "You are the correctness reviewer", replies: [fauxAssistantMessage("Done.")] },
			{ match: "You are the contracts reviewer", replies: [fauxAssistantMessage("Done.")] },
		]);
		// What a later review's commit leaves when the process dies before it aborts the run it replaced.
		const replace = await openHarness(await openSqliteStorage(database), {
			models: fake.models,
			registry: createReviewRegistry(),
			settings: { retry: { enabled: false } },
		});
		const crashed = (await replace.inspect(context)).tasks.find((task) => task.record.kind === "melian.lenses");
		expect(crashed).toBeDefined();
		const root = await replace.root(context);
		await root.commit(async (tx) => {
			const index = await tx.doc(ReviewIndex, root.id);
			const entry = index.reviews[reviewedRevision()]!;
			index.reviews[reviewedRevision()] = named === undefined ? { lenses: [] } : { ...entry, task: named };
		}, context);
		await replace.close(context);

		const reopened = await ReviewHarness.open(await openSqliteStorage(database), fake.review, { retry: false });
		harness = reopened.harness;
		const settled = await harness.waitForTask(crashed!.record.id, context);

		expect(settled.state.outcome.status).toBe("aborted");
		expect(requests["You are the correctness reviewer"]).toEqual([]);
		expect(requests["You are the contracts reviewer"]).toEqual([]);
	});

	it("aborts, on opening, a crashed lens run an older Melian indexed, which no review can attach to", async () => {
		const database = join(dir, "v2.sqlite");
		const log = join(dir, "v2.jsonl");
		await killWhen("request", (events) => count(events, "model-request") === 2, database, log);

		const fake = createFakeModels({ models: [{ id: "orchestrator" }, { id: "heavy" }] });
		const requests = scriptConversations(fake, [
			{ match: "You are the correctness reviewer", replies: [fauxAssistantMessage("Done.")] },
			{ match: "You are the contracts reviewer", replies: [fauxAssistantMessage("Done.")] },
		]);
		// The entry as version 2 of the review index stored it: each lens by name and version, with no route or request.
		const older = await openHarness(await openSqliteStorage(database), {
			models: fake.models,
			registry: createReviewRegistry(),
			settings: { retry: { enabled: false } },
		});
		const crashed = (await older.inspect(context)).tasks.find((task) => task.record.kind === "melian.lenses");
		expect(crashed).toBeDefined();
		const root = await older.root(context);
		await root.commit(async (tx) => {
			const index = await tx.doc(ReviewIndex, root.id);
			const entry = index.reviews[reviewedRevision()]!;
			index.reviews[reviewedRevision()] = {
				...entry,
				lenses: entry.lenses.map((lens) => lens.split(" request ")[0]!),
			};
		}, context);
		await older.close(context);

		const reopened = await ReviewHarness.open(await openSqliteStorage(database), fake.review, { retry: false });
		harness = reopened.harness;
		const settled = await harness.waitForTask(crashed!.record.id, context);

		expect(settled.state.outcome.status).toBe("aborted");
		expect(requests["You are the correctness reviewer"]).toEqual([]);
		expect(requests["You are the contracts reviewer"]).toEqual([]);
	});

	it("aborts, on opening, a crashed lens run a Melian before the level key indexed, which no review can attach to", async () => {
		const database = join(dir, "v3.sqlite");
		const log = join(dir, "v3.jsonl");
		await killWhen("request", (events) => count(events, "model-request") === 2, database, log);

		const fake = createFakeModels({ models: [{ id: "orchestrator" }, { id: "heavy" }] });
		const requests = scriptConversations(fake, [
			{ match: "You are the correctness reviewer", replies: [fauxAssistantMessage("Done.")] },
			{ match: "You are the contracts reviewer", replies: [fauxAssistantMessage("Done.")] },
		]);
		// The entry as before the level key: each lens by name and version, with its route and no level.
		const older = await openHarness(await openSqliteStorage(database), {
			models: fake.models,
			registry: createReviewRegistry(),
			settings: { retry: { enabled: false } },
		});
		const crashed = (await older.inspect(context)).tasks.find((task) => task.record.kind === "melian.lenses");
		expect(crashed).toBeDefined();
		const root = await older.root(context);
		await root.commit(async (tx) => {
			const index = await tx.doc(ReviewIndex, root.id);
			const entry = index.reviews[reviewedRevision()]!;
			index.reviews[reviewedRevision()] = {
				...entry,
				lenses: entry.lenses.map((lens) => lens.replace(/^([^@\s]+@[^@\s]+)@\S+/, "$1")),
			};
		}, context);
		await older.close(context);

		const reopened = await ReviewHarness.open(await openSqliteStorage(database), fake.review, { retry: false });
		harness = reopened.harness;
		const settled = await harness.waitForTask(crashed!.record.id, context);

		expect(settled.state.outcome.status).toBe("aborted");
		expect(requests["You are the correctness reviewer"]).toEqual([]);
		expect(requests["You are the contracts reviewer"]).toEqual([]);
	});

	it("records no verdict from a crashed adjudication once a new lens selection reviews the head", async () => {
		const database = join(dir, "superseded.sqlite");
		const log = join(dir, "superseded.jsonl");
		await killWhen("adjudication", (events) => count(events, "adjudication-started") === 1, database, log);

		const fake = createFakeModels({ models: [{ id: "orchestrator" }, { id: "heavy" }] });
		let release = () => {};
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		scriptConversations(fake, [
			{
				match: "You are the correctness reviewer",
				replies: [async () => held.then(() => fauxAssistantMessage("Done."))],
			},
		]);
		harness = await openHarness(await openSqliteStorage(database), {
			models: fake.models,
			registry: createReviewRegistry(),
			settings: { retry: { enabled: false } },
		});
		const tasks = async (kind: string) =>
			(await harness!.inspect(context)).tasks.filter((task) => task.record.kind === kind);
		const [stale] = await tasks("melian.adjudication");
		expect(stale).toBeDefined();
		const heavy = fake.ref("heavy");
		const reviewing = reviewChangeset({
			harness,
			changeset: await Changeset.resolve(repo, "main...feature"),
			config: {
				...defaultConfig,
				tiers: twoLensTiers,
				models: { heavy: { model: `${heavy.provider}/${heavy.modelId}` } },
				lenses: { contracts: { enabled: false } },
			},
			lenses: crashLenses(await Lens.load(repo, { kind: "worktree" }, ["src/user.ts"])),
			standards: [],
			checks: [],
			models: fake.review,
		});
		const root = (await harness.root(context)).id;
		const head = reviewedRevision();
		try {
			// Waiting starts the scheduler, so wait only once the new selection has replaced the head's index entry.
			while ((await tasks("melian.lenses")).length === 0) await sleep(10);
			const settled = await harness.waitForTask(stale!.record.id, context);

			expect(settled.state.outcome).toEqual({ status: "completed", result: "superseded" });
			expect(await readVerdict(harness, root, head, context)).toBeUndefined();
		} finally {
			release();
		}
		const { verdict } = await reviewing;
		expect(await readVerdict(harness, root, head, context)).toEqual(verdict);
	});

	it("counts a read-only tool call replayed after a crash once against the tools budget", async () => {
		const database = join(dir, "read.sqlite");
		const log = join(dir, "read.jsonl");
		await killWhen("read", (events) => count(events, "read-counted") === 1, database, log);

		const fake = createFakeModels({ models: [{ id: "orchestrator" }, { id: "heavy" }] });
		const requests = scriptConversations(fake, [
			{
				match: "You are the correctness reviewer",
				replies: [
					fauxAssistantMessage(fauxToolCall("read_file", { path: "src/user.ts", startLine: 7, maxLines: 1 }), {
						stopReason: "toolUse",
					}),
					fauxAssistantMessage("Done."),
				],
			},
			{ match: "You are the contracts reviewer", replies: [fauxAssistantMessage("Done.")] },
		]);
		harness = await openHarness(await openSqliteStorage(database), {
			models: fake.models,
			registry: createReviewRegistry(),
			settings: { retry: { enabled: false } },
		});
		const heavy = fake.ref("heavy");
		const lenses = budgetLenses(await Lens.load(repo, { kind: "worktree" }, ["src/user.ts"]));
		const { verdict } = await reviewChangeset({
			harness,
			changeset: await Changeset.resolve(repo, "main...feature"),
			config: {
				...defaultConfig,
				tiers: twoLensTiers,
				models: { heavy: { model: `${heavy.provider}/${heavy.modelId}` } },
			},
			lenses,
			standards: [],
			checks: [],
			models: fake.review,
		});

		// The replayed call is the lens's first and its next is its second, so the budget of two lets both run and the
		// lens finishes on its own. Counted twice, the second would have been refused and ended the lens.
		expect(requests["You are the correctness reviewer"]).toHaveLength(2);
		const [replayed, next] = requests["You are the correctness reviewer"]!;
		expect(toolResults(replayed!)).toEqual([expect.stringContaining("export interface User")]);
		expect(toolResults(next!).at(-1)).toContain("return user.manager.name;");
		expect(toolResults(next!).at(-1)).not.toContain("not run");
		expect(verdict.ran?.find((check) => check.name === "lens.correctness")).toEqual({
			name: "lens.correctness",
			version: lenses.find(({ name }) => name === "correctness")!.version,
			status: "ran",
			level: "careful",
		});
	});

	// The killed process committed the spent budget in the call that ends the lens, then died before Pi stored its
	// result. The replay decides from durable state alone, so it ends the lens too, and the model is never asked again.
	for (const scenario of ["spent", "tokens"] as const) {
		it(`ends a lens on replay when the call that ended it at its ${scenario === "spent" ? "tools" : "token"} budget crashed`, async () => {
			const database = join(dir, `${scenario}.sqlite`);
			const log = join(dir, `${scenario}.jsonl`);
			await killWhen(scenario, (events) => count(events, "read-counted") === 1, database, log);

			const fake = createFakeModels({ models: [{ id: "orchestrator" }, { id: "heavy" }] });
			const requests = scriptConversations(fake, [
				{ match: "You are the correctness reviewer", replies: [fauxAssistantMessage("Never asked.")] },
				{ match: "You are the contracts reviewer", replies: [fauxAssistantMessage("Done.")] },
			]);
			harness = await openHarness(await openSqliteStorage(database), {
				models: fake.models,
				registry: createReviewRegistry(),
				settings: { retry: { enabled: false } },
			});
			const heavy = fake.ref("heavy");
			const { verdict } = await reviewChangeset({
				harness,
				changeset: await Changeset.resolve(repo, "main...feature"),
				config: {
					...defaultConfig,
					tiers: twoLensTiers,
					models: { heavy: { model: `${heavy.provider}/${heavy.modelId}` } },
				},
				lenses: budgetLenses(await Lens.load(repo, { kind: "worktree" }, ["src/user.ts"]), endingBudgets[scenario]),
				standards: [],
				checks: [],
				models: fake.review,
			});

			expect(requests["You are the correctness reviewer"]).toHaveLength(0);
			const ended = verdict.ran?.find((check) => check.name === "lens.correctness");
			expect(ended).toMatchObject(
				scenario === "spent"
					? { status: "ran", budgetEnded: { budget: "tools", limit: 1, tools: 1 } }
					: { status: "ran", budgetEnded: { budget: "tokens", limit: 1, tools: 0 } },
			);
			// The tokens are the killed process's: its one response, recorded before the crash, spent the budget.
			expect(ended?.budgetEnded?.tokens).toBeGreaterThan(1);
		});
	}
});

describe("an escalation across a crash", { timeout: 30_000 }, () => {
	it("continues the escalated run on its own conversation, without asking triage again or escalating twice", async () => {
		const database = join(dir, "review.sqlite");
		const log = join(dir, "review.jsonl");
		await killWhen("escalation", (events) => count(events, "model-request") === 1, database, log);

		const fake = createFakeModels({ models: [{ id: "orchestrator" }, { id: "medium" }, { id: "heavy" }] });
		const requests = scriptConversations(fake, [
			{ match: "You are the correctness reviewer", replies: [fauxAssistantMessage("Done.")] },
		]);
		const decider = new RecordedDecider({
			triage: { version: "1", answers: { correctness: { distribution: { quick: 1 } } } },
		});
		const registry = createReviewRegistry();
		registry.install(decisionExtension(decider));
		harness = await openHarness(await openSqliteStorage(database), {
			models: fake.models,
			registry,
			settings: { retry: resumeAttempt },
		});
		const medium = fake.ref("medium");
		const heavy = fake.ref("heavy");
		const { verdict } = await reviewChangeset({
			harness,
			changeset: await Changeset.resolve(repo, "main...feature"),
			config: {
				...defaultConfig,
				tiers: { ...defaultConfig.tiers, full: ["standard"] },
				models: {
					medium: { model: `${medium.provider}/${medium.modelId}` },
					heavy: { model: `${heavy.provider}/${heavy.modelId}` },
				},
			},
			lenses: await Lens.load(repo, { kind: "worktree" }, ["src/user.ts"]),
			standards: [],
			models: fake.review,
			decider,
			checks: [
				{ name: "guardrails", status: "ran" },
				{ name: "static.biome", status: "ran" },
				{ name: "static.tsc", status: "ran" },
			],
		});

		// The stored decision answered; the decider was never asked again.
		expect(decider.requests).toEqual([]);
		// Only the careful run's interrupted request was answered: the quick run did not run again.
		expect(requests["You are the correctness reviewer"]).toHaveLength(1);
		// The record follows the escalation the stored task made before the crash.
		expect(verdict.ran?.find((check) => check.name === "lens.correctness")).toMatchObject({
			level: "careful",
			reason: expect.stringMatching(/^escalated from quick to careful: at quick it reported a P1 finding/),
		});
		const levels: string[] = [];
		for (let id = 1; id < 60; id++) {
			const lens = (await harness.snapshot(LensDocument, id as ConversationId, context))?.lens;
			if (lens !== undefined && lens.role !== "verifier") levels.push(lens.level ?? "none");
		}
		// One conversation per level: the escalation's was created once, before the crash.
		expect(levels.sort()).toEqual(["careful", "quick"]);
		expect(verdict.ran?.find((check) => check.name === "verifier")?.status).toBe("ran");
		expect(verdict.attention()[0]!.properties.verification?.verdict).toBe("confirmed");
		expect(verdict.attention()[0]!.properties.source.version).toMatch(/@quick$/);
	});
});

describe("verification across a crash", { timeout: 30_000 }, () => {
	it("does not downgrade a confirmed claim when the second conflicting call replays after a real kill", async () => {
		const database = join(dir, "conflicting-verdict.sqlite");
		const log = join(dir, "conflicting-verdict.jsonl");
		await killWhen("conflicting-verdict", (events) => count(events, "verdict-committed") === 1, database, log);
		const fake = createFakeModels({ models: [{ id: "orchestrator" }, { id: "heavy" }, { id: "medium" }] });
		const requests = scriptConversations(fake, [
			{
				match: "Melian adversarial verifier",
				replies: [fauxAssistantMessage("Done.")],
			},
		]);
		harness = await openHarness(await openSqliteStorage(database), {
			models: fake.models,
			registry: createReviewRegistry(),
			settings: { retry: { enabled: false }, toolExecution: "parallel" },
		});
		const root = await harness.root(context);
		const before = await readFindings(harness, root.id, reviewedRevision(), context);
		expect(before[0]!.properties.verification?.verdict).toBe("confirmed");
		const version = await findingsVersion(harness, root.id, reviewedRevision(), context);
		harness.resume();
		const task = (await harness.inspect(context)).tasks.find((task) => task.record.kind === "melian.verification")!;
		expect((await harness.waitForTask(task.record.id, context)).state.outcome.status).toBe("completed");
		const after = await readFindings(harness, root.id, reviewedRevision(), context);
		expect(after[0]!.properties.verification).toEqual(before[0]!.properties.verification);
		expect(await findingsVersion(harness, root.id, reviewedRevision(), context)).toBe(version);
		expect(requests["Melian adversarial verifier"]).toHaveLength(1);
	});
	it("holds a lowering once when the report that made it replays after a real kill, before adjudication", async () => {
		const database = join(dir, "lowered-verdict.sqlite");
		const log = join(dir, "lowered-verdict.jsonl");
		await killWhen("lowered-verdict", (events) => count(events, "verdict-committed") === 1, database, log);
		const fake = createFakeModels({ models: [{ id: "orchestrator" }, { id: "heavy" }, { id: "medium" }] });
		const requests = scriptConversations(fake, [
			{ match: "Melian adversarial verifier", replies: [fauxAssistantMessage("Done.")] },
		]);
		harness = await openHarness(await openSqliteStorage(database), {
			models: fake.models,
			registry: createReviewRegistry(),
			settings: { retry: { enabled: false } },
		});
		const root = await harness.root(context);
		const lowered = { from: "P1", to: "P2", reason: "The only caller checks for a manager first." };
		const before = await readFindings(harness, root.id, reviewedRevision(), context);
		expect(before).toHaveLength(1);
		expect(before[0]!.properties).toMatchObject({ severity: "P2", originalSeverity: "P1" });
		expect(before[0]!.properties.verification?.lowered).toEqual(lowered);
		expect(await readVerdict(harness, root.id, reviewedRevision(), context)).toBeUndefined();
		const version = await findingsVersion(harness, root.id, reviewedRevision(), context);
		harness.resume();
		const task = (await harness.inspect(context)).tasks.find((task) => task.record.kind === "melian.verification")!;
		expect((await harness.waitForTask(task.record.id, context)).state.outcome.status).toBe("completed");
		const after = await readFindings(harness, root.id, reviewedRevision(), context);
		expect(after).toHaveLength(1);
		expect(after[0]!.properties).toMatchObject({ severity: "P2", originalSeverity: "P1" });
		expect(after[0]!.properties.verification).toEqual(before[0]!.properties.verification);
		expect(await findingsVersion(harness, root.id, reviewedRevision(), context)).toBe(version);
		// The replayed call's result reaches the verifier, which then finishes: one request, and no second lowering.
		expect(requests["Melian adversarial verifier"]).toHaveLength(1);
		expect(toolResults(requests["Melian adversarial verifier"]![0]!).join("\n")).toContain("lowered P1 to P2");
	});
	it("waits for the second ask after a real kill, so the budget it ends with is recorded", async () => {
		const database = join(dir, "again-verdict.sqlite");
		const log = join(dir, "again-verdict.jsonl");
		await killWhen("again-verdict", (events) => count(events, "verdict-committed") === 1, database, log);
		const fake = createFakeModels({ models: [{ id: "orchestrator" }, { id: "heavy" }, { id: "medium" }] });
		const read = fauxToolCall("read_file", { path: "src/user.ts" });
		// The reply after the replayed verdict spends the verifier's token budget, so its next read ends the conversation.
		scriptConversations(fake, [
			{
				match: "Melian adversarial verifier",
				replies: [
					fauxAssistantMessage([{ type: "text", text: "x".repeat(4 * verificationBudget.tokens) }, read], {
						stopReason: "toolUse",
					}),
					fauxAssistantMessage(read, { stopReason: "toolUse" }),
					fauxAssistantMessage("Done."),
				],
			},
		]);
		harness = await openHarness(await openSqliteStorage(database), {
			models: fake.models,
			registry: createReviewRegistry(),
			settings: { retry: { enabled: false } },
		});
		harness.resume();
		const task = (await harness.inspect(context)).tasks.find((task) => task.record.kind === "melian.verification")!;
		const { outcome } = (await harness.waitForTask(task.record.id as TaskId<VerificationResult>, context)).state;
		expect(outcome.status).toBe("completed");
		expect(Object.values(outcome.status === "completed" ? outcome.result : {})).toEqual([
			{
				status: "ended",
				budgetEnded: expect.objectContaining({ budget: "tokens", limit: verificationBudget.tokens }),
				members: [expect.stringMatching(/^[0-9a-f]{16}$/)],
			},
		]);
	});
	it.each(["verifier", "verdict"] as const)("resumes %s after a real kill", async (scenario) => {
		const database = join(dir, "verifier.sqlite");
		const log = join(dir, "verifier.jsonl");
		await killWhen(
			scenario,
			(events) =>
				scenario === "verifier"
					? events.some((event) => event.event === "model-request" && event.lens === "verifier")
					: count(events, "verdict-committed") === 1,
			database,
			log,
		);
		const fake = createFakeModels({ models: [{ id: "orchestrator" }, { id: "heavy" }, { id: "medium" }] });
		const requests = scriptConversations(fake, [
			{
				match: "Melian adversarial verifier",
				replies: [(messages) => scriptVerifier(messages), (messages) => scriptVerifier(messages)],
			},
		]);
		harness = await openHarness(await openSqliteStorage(database), {
			models: fake.models,
			registry: createReviewRegistry(),
			settings: { retry: resumeAttempt },
		});
		const root = await harness.root(context);
		const before = await readFindings(harness, root.id, reviewedRevision(), context);
		expect(before[0]?.properties.verification !== undefined).toBe(scenario === "verdict");
		harness.resume();
		const task = (await harness.inspect(context)).tasks.find((task) => task.record.kind === "melian.verification")!;
		expect((await harness.waitForTask(task.record.id, context)).state.outcome.status).toBe("completed");
		const after = await readFindings(harness, root.id, reviewedRevision(), context);
		expect(after[0]!.properties.verification?.verdict).toBe("confirmed");
		expect(requests["Melian adversarial verifier"]).toHaveLength(scenario === "verdict" ? 1 : 2);
	});
});

describe("a wave of verification across a real kill", { timeout: 60_000 }, () => {
	it("resumes after a wave's verdict commits and before the slower lens ends, without verifying the claim again", async () => {
		const database = join(dir, "wave.sqlite");
		const log = join(dir, "wave.jsonl");
		await killWhen(
			"wave",
			(events) =>
				count(events, "verdict-committed") === 1 &&
				events.some((event) => event.event === "model-request" && event.lens === "contracts"),
			database,
			log,
		);
		const fake = createFakeModels({ models: [{ id: "orchestrator" }, { id: "heavy" }, { id: "medium" }] });
		const requests = scriptConversations(fake, [
			{ match: "You are the contracts reviewer", replies: [fauxAssistantMessage("Done.")] },
			{
				match: "Melian adversarial verifier",
				replies: Array.from(
					{ length: 4 },
					() => (messages: Parameters<typeof scriptVerifier>[0]) => scriptVerifier(messages),
				),
			},
		]);
		harness = await openHarness(await openSqliteStorage(database), {
			models: fake.models,
			registry: createReviewRegistry(),
			settings: { retry: resumeAttempt },
		});
		const heavy = fake.ref("heavy");
		const medium = fake.ref("medium");
		const { verdict, findings } = await reviewChangeset({
			harness,
			changeset: await Changeset.resolve(repo, "main...feature"),
			config: {
				...defaultConfig,
				tiers: twoLensTiers,
				models: {
					medium: { model: `${medium.provider}/${medium.modelId}` },
					heavy: { model: `${heavy.provider}/${heavy.modelId}` },
				},
			},
			lenses: crashLenses(await Lens.load(repo, { kind: "worktree" }, ["src/user.ts"])),
			standards: [],
			checks: [],
			models: fake.review,
		});
		expect(requests["You are the contracts reviewer"]).toHaveLength(1);
		// The wave's replayed report reaches its verifier, which finishes. No conversation is asked to judge the claim
		// afresh: the final step reuses the wave's outcome.
		const verifier = requests["Melian adversarial verifier"]!;
		expect(verifier).toHaveLength(1);
		expect(toolResults(verifier[0]!).join("\n")).toContain("recorded verdict for c1");
		expect(findings[0]!.properties.verification?.verdict).toBe("confirmed");
		expect(verdict.ran?.find((check) => check.name === "verifier")?.status).toBe("ran");
	});
});

describe("a lens task from an earlier selection during triage", { timeout: 60_000 }, () => {
	it("clears the old verdict when a replacement decision commits, even across a crash", async () => {
		const changeset = await Changeset.resolve(repo, "main...feature");
		const directory = join(repo, ".git", "melian");
		mkdirSync(directory, { recursive: true });
		const database = join(directory, `${changeset.id}.sqlite`);
		const log = join(dir, "replacement.jsonl");
		await killWhen("replacement", (events) => count(events, "decision-asked") === 1, database, log);
		expect(count(readEvents(log), "verdict-recorded")).toBe(1);
		const fake = createFakeModels({ models: [{ id: "orchestrator" }, { id: "medium" }, { id: "heavy" }] });
		const pullRequest = {
			repository: { owner: "test", name: "repo" },
			number: 62,
			title: "Test",
			url: "https://example.invalid/pull/62",
			state: "open" as const,
			base: { ref: "main", sha: changeset.revision.base },
			head: { ref: "feature", sha: changeset.revision.head },
			fetch: { url: repo, headRef: "feature" },
		};
		const provider: ReviewProvider = {
			login: async () => undefined,
			permission: async () => undefined,
			name: "fake",
			isThreadOpen: async () => true,
			resolveThread: vi.fn(async () => false),
			findLedger: vi.fn(async () => undefined),
			writeLedger: vi.fn(async () => ({
				id: "ledger",
				url: "https://example.invalid/ledger",
				stamp: {
					version: 1 as const,
					base: changeset.revision.base,
					head: changeset.revision.head,
					round: 1,
					verdict: "0".repeat(16),
					counts: { open: 0, blocking: 0, dismissed: 0 },
					lenses: [],
					plan: null,
					projection: "0".repeat(16),
				},
			})),
			getStatus: vi.fn(async () => undefined),
			pullRequest: vi.fn(async () => pullRequest),
			postReview: vi.fn(async () => ({ id: "review", threads: {} })),
			replyResolved: vi.fn(async () => undefined),
			setStatus: vi.fn(async () => {}),
			findPublished: vi.fn(async () => ({ threads: {}, replies: {} })),
		};
		const publisher = await openPublishHarness(await openSqliteStorage(database), fake.review, provider);
		harness = publisher.harness;
		const root = (await harness.root(context)).id;
		const revision = Revision.key(changeset.revision);
		expect((await harness.snapshot(ReviewIndex, root, context))!.reviews[revision]!.adjudication).toBeUndefined();
		expect(await readVerdict(harness, root, revision, context)).toBeUndefined();
		await expect(
			publishReview({
				trustedWriters: true,
				harness,
				changeset,
				provider,
				pullRequest,
				base: changeset.revision.base,
			}),
		).rejects.toMatchObject({ code: "notReviewed" });
		expect(provider.postReview).not.toHaveBeenCalled();
		expect(provider.writeLedger).not.toHaveBeenCalled();
		expect(provider.setStatus).not.toHaveBeenCalled();
		await publisher.close(context);
		harness = undefined;
		const findings = () =>
			spawnSync(
				process.execPath,
				[
					fileURLToPath(new URL("../../cli/bin/melian.js", import.meta.url)),
					"findings",
					"main...feature",
					"--json",
				],
				{
					cwd: repo,
					encoding: "utf8",
					timeout: 60_000,
					env: {
						...process.env,
						MELIAN_STATE_DIR: "",
						MELIAN_TEST_SCRIPT: "",
						PI_CODING_AGENT_DIR: dir,
						XDG_CONFIG_HOME: dir,
					},
				},
			);
		const absent = findings();
		expect(absent).toMatchObject({ status: 1, stderr: expect.stringContaining("Melian has no review"), stdout: "" });
		const decider = new RecordedDecider({
			triage: {
				version: "1",
				answers: { correctness: { distribution: { careful: 1 } }, contracts: { distribution: { careful: 1 } } },
			},
		});
		const resumedDecider: Decider = {
			name: "parked",
			calibrated: false,
			decide: (request) => decider.decide(request),
		};
		const reopened = await ReviewHarness.open(await openSqliteStorage(database), fake.review, {
			retry: false,
			decider: resumedDecider,
		});
		harness = reopened.harness;
		const medium = fake.ref("medium");
		const heavy = fake.ref("heavy");
		const { verdict } = await reviewChangeset({
			harness,
			changeset,
			config: {
				...defaultConfig,
				tiers: twoLensTiers,
				models: {
					medium: { model: `${medium.provider}/${medium.modelId}` },
					heavy: { model: `${heavy.provider}/${heavy.modelId}` },
				},
			},
			lenses: crashLenses(await Lens.load(repo, { kind: "worktree" }, ["src/user.ts"])),
			standards: [],
			checks: [],
			models: fake.review,
			decider: resumedDecider,
			policy: { kind: "revision", commit: changeset.revision.base },
			origin: {
				kind: "pull-request",
				repository: { owner: "test", name: "repo" },
				pullRequest: 62,
				base: changeset.revision.base,
				head: changeset.revision.head,
			},
		});
		expect(await readVerdict(harness, root, revision, context)).toEqual(verdict);
		expect(fake.provider.state.callCount).toBe(0);
		await reopened.close(context);
		harness = undefined;
		expect(findings().status).toBe(0);
		const completed = await openPublishHarness(await openSqliteStorage(database), fake.review, provider);
		harness = completed.harness;
		await expect(
			publishReview({
				trustedWriters: true,
				harness,
				changeset,
				provider,
				pullRequest,
				base: changeset.revision.base,
			}),
		).resolves.toBeDefined();
		expect(provider.postReview).toHaveBeenCalledOnce();
	});

	it("aborts its pending adjudication while a fresh decision chooses another selection", async () => {
		const database = join(dir, "triage-adjudication.sqlite");
		const log = join(dir, "triage-adjudication.jsonl");
		await killWhen("adjudication", (events) => count(events, "adjudication-started") === 1, database, log);
		let release = () => {};
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const decide = vi.fn(async (request: Parameters<Decider["decide"]>[0]) => {
			await gate;
			return {
				answers: request.questions.map((question) => ({ question: question.id, distribution: { quick: 1 } })),
			};
		});
		const decider: Decider = { name: "holding", calibrated: false, decide };
		const fake = createFakeModels({ models: [{ id: "orchestrator" }, { id: "medium" }, { id: "heavy" }] });
		const requests = scriptConversations(fake, [
			{ match: "You are the correctness reviewer", replies: [fauxAssistantMessage("Done.")] },
		]);
		const reopened = await ReviewHarness.open(await openSqliteStorage(database), fake.review, {
			retry: false,
			decider,
		});
		harness = reopened.harness;
		const { tasks } = await harness.inspect(context);
		const previous = tasks.find((task) => task.record.kind === "melian.adjudication")!;
		expect(previous.record.state.status).not.toBe("terminal");
		const conversation = await harness.root(context);
		const root = conversation.id;
		const revision = reviewedRevision();
		const entry = (await harness.snapshot(ReviewIndex, root, context))!.reviews[revision]!;
		const lenses = await conversation.commit((tx) => tx.task(entry.task as TaskId), context);
		expect(lenses!.state).toMatchObject({ status: "terminal", outcome: { status: "completed" } });
		expect(entry.adjudication!.task).toBe(previous.record.id);
		const medium = fake.ref("medium");
		const heavy = fake.ref("heavy");
		const loaded = await Lens.load(repo, { kind: "worktree" }, ["src/user.ts"]);
		const pending = reviewChangeset({
			harness,
			changeset: await Changeset.resolve(repo, "main...feature"),
			config: {
				...defaultConfig,
				tiers: { ...defaultConfig.tiers, full: ["standard"] },
				models: {
					medium: { model: `${medium.provider}/${medium.modelId}` },
					heavy: { model: `${heavy.provider}/${heavy.modelId}` },
				},
			},
			lenses: loaded,
			standards: [],
			models: fake.review,
			decider,
			checks: [
				{ name: "guardrails", status: "ran" },
				{ name: "static.biome", status: "ran" },
				{ name: "static.tsc", status: "ran" },
			],
		});
		try {
			await vi.waitFor(() => expect(decide).toHaveBeenCalledOnce());
			const old = await harness.waitForTask(previous.record.id, context);
			expect(old.state.outcome.status).toBe("aborted");
			expect(await readVerdict(harness, root, revision, context)).toBeUndefined();
			expect(fake.provider.state.callCount).toBe(0);
		} finally {
			release();
			await pending.catch(() => undefined);
		}
		const { verdict } = await pending;
		expect(verdict).toMatchObject({
			status: "passed",
			ran: expect.arrayContaining([
				{
					name: "lens.correctness",
					version: loaded.find(({ name }) => name === "correctness")!.version,
					status: "ran",
					level: "quick",
					reason: expect.any(String),
					caveats: [expect.stringContaining("triage chose quick for every lens")],
				},
			]),
		});
		expect(await readVerdict(harness, root, revision, context)).toEqual(verdict);
		harness.resume();
		expect(await readVerdict(harness, root, revision, context)).toEqual(verdict);
		expect(requests["You are the correctness reviewer"]).toHaveLength(1);
	});

	it("cannot resume while a fresh decision is pending", async () => {
		const database = join(dir, "triage.sqlite");
		const log = join(dir, "triage.jsonl");
		await killWhen("request", (events) => count(events, "model-request") === 2, database, log);
		let release = () => {};
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const decide = vi.fn(async (request: Parameters<Decider["decide"]>[0]) => {
			await gate;
			return {
				answers: request.questions.map((question) => ({ question: question.id, distribution: { quick: 1 } })),
			};
		});
		const decider: Decider = { name: "holding", calibrated: false, decide };
		const fake = createFakeModels({ models: [{ id: "orchestrator" }, { id: "medium" }, { id: "heavy" }] });
		const requests = scriptConversations(fake, [
			{ match: "You are the correctness reviewer", replies: [fauxAssistantMessage("Done.")] },
			{ match: "You are the contracts reviewer", replies: [fauxAssistantMessage("Done.")] },
		]);
		const reopened = await ReviewHarness.open(await openSqliteStorage(database), fake.review, {
			retry: false,
			decider,
		});
		harness = reopened.harness;
		const previous = (await harness.inspect(context)).tasks.find((task) => task.record.kind === "melian.lenses")!;
		const medium = fake.ref("medium");
		const heavy = fake.ref("heavy");
		const pending = reviewChangeset({
			harness,
			changeset: await Changeset.resolve(repo, "main...feature"),
			config: {
				...defaultConfig,
				tiers: { ...defaultConfig.tiers, full: ["standard"] },
				models: {
					medium: { model: `${medium.provider}/${medium.modelId}` },
					heavy: { model: `${heavy.provider}/${heavy.modelId}` },
				},
			},
			lenses: await Lens.load(repo, { kind: "worktree" }, ["src/user.ts"]),
			standards: [],
			models: fake.review,
			decider,
			checks: [
				{ name: "guardrails", status: "ran" },
				{ name: "static.biome", status: "ran" },
				{ name: "static.tsc", status: "ran" },
			],
		});
		try {
			await vi.waitFor(() => expect(decide).toHaveBeenCalledOnce());
			expect(fake.provider.state.callCount).toBe(0);
			const old = await harness.waitForTask(previous.record.id, context);
			expect(old.state.outcome.status).toBe("aborted");
		} finally {
			release();
			await pending.catch(() => undefined);
		}
		const reviewed = await pending;
		expect(reviewed.verdict.ran?.find((check) => check.name === "lens.correctness")).toMatchObject({
			status: "ran",
			level: "quick",
		});
		expect(requests["You are the correctness reviewer"]).toHaveLength(1);
		expect(requests["You are the contracts reviewer"]).toHaveLength(0);
	});
});

describe("a decision task a later review replaced", { timeout: 30_000 }, () => {
	it("is aborted on opening, after a crash between the repoint and the abort, so it asks no decider", async () => {
		const database = join(dir, "decision.sqlite");
		const log = join(dir, "decision.jsonl");
		await killWhen("decision", (events) => count(events, "decision-asked") === 1, database, log);

		const asked: string[] = [];
		const decider: Decider = {
			name: "parked",
			calibrated: false,
			decide: async () => {
				asked.push("asked");
				return { answers: [] };
			},
		};
		const fake = createFakeModels({ models: [{ id: "orchestrator" }, { id: "heavy" }] });
		// What a later review's commit leaves when the process dies before it aborts the task it replaced.
		const registry = createReviewRegistry();
		registry.install(decisionExtension(decider));
		const replace = await openHarness(await openSqliteStorage(database), {
			models: fake.models,
			registry,
			settings: { retry: { enabled: false } },
		});
		const crashed = (await replace.inspect(context)).tasks.find((task) => task.record.kind === "melian.decision");
		expect(crashed).toBeDefined();
		const input = crashed!.record.input as unknown as { decider: { name: string } };
		expect(input.decider.name).toBe(decider.name);
		const root = await replace.root(context);
		await root.commit(async (tx) => {
			const document = await tx.doc(DecisionDocument, root.id);
			const revision = reviewedRevision();
			const entry = document.decisions[revision]!.triage!;
			document.decisions = { ...document.decisions, [revision]: { triage: { ...entry, task: 999_999 } } };
		}, context);
		await replace.close(context);

		const reopened = await ReviewHarness.open(await openSqliteStorage(database), fake.review, {
			retry: false,
			decider,
		});
		harness = reopened.harness;
		const settled = await harness.waitForTask(crashed!.record.id, context);

		expect(settled.state.outcome.status).toBe("aborted");
		expect(asked).toEqual([]);
		const recorded = await harness.snapshot(DecisionDocument, root.id, context);
		expect(recorded!.decisions[reviewedRevision()]!.triage).toMatchObject({ task: 999_999 });
		expect(recorded!.decisions[reviewedRevision()]!.triage!.decision).toBeUndefined();
		expect(recorded!.decisions[reviewedRevision()]!.triage!.failure).toBeUndefined();
	});
});
