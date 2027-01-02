import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { Changeset, Revision } from "@melian-agent/core";
import { backgroundContext as context, type ReviewError, TelemetryReader } from "@melian-agent/pipeline";
import { fauxAssistantMessage, fauxToolCall, type ScriptedReply, textOf } from "@melian-agent/pipeline/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readFindings } from "../src/findings.ts";
import { type ConversationId, openSqliteStorage, type TaskId } from "../src/harness.ts";
import { ProbingDocument } from "../src/probing.ts";
import { ReviewIndex } from "../src/review-index.ts";
import { proberMatch, probingReview } from "./fixtures/probing-scenario.ts";
import { crashFinding, crashRepository, plannerFinding } from "./fixtures/review-scenario.ts";
import { count, readEvents } from "./fixtures/spike.ts";

const crashScript = fileURLToPath(new URL("./fixtures/probing-crash.ts", import.meta.url));
const reportCrashScript = fileURLToPath(new URL("./fixtures/probing-report-crash.ts", import.meta.url));
const reminderCrashScript = fileURLToPath(new URL("./fixtures/probing-reminder-crash.ts", import.meta.url));
const planReminderCrashScript = fileURLToPath(new URL("./fixtures/probing-plan-reminder-crash.ts", import.meta.url));
const reminderFailoverCrashScript = fileURLToPath(
	new URL("./fixtures/probing-reminder-failover-crash.ts", import.meta.url),
);

let dir: string;
let repo: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "melian-probing-crash-"));
	repo = crashRepository();
});
afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
	rmSync(repo, { recursive: true, force: true });
});

// Starts the crash script and kills it, by its own handle, once it records `event`, where it parks.
async function crashInProber(
	database: string,
	log: string,
	script = crashScript,
	event = "prober-asked",
	args: readonly string[] = [],
): Promise<void> {
	const child = spawn(process.execPath, ["--conditions=@melian-agent/source", script, repo, database, log, ...args], {
		stdio: ["ignore", "ignore", "pipe"],
	});
	let stderr = "";
	child.stderr.on("data", (chunk) => {
		stderr += chunk;
	});
	const exited = new Promise<string | number | null>((resolve) =>
		child.on("exit", (code, signal) => resolve(signal ?? code)),
	);
	const deadline = Date.now() + 30_000;
	try {
		while (count(readEvents(log), event) === 0) {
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

describe("a level that probes across a crash", { timeout: 60_000 }, () => {
	// A replay must decide as the first run did, so a crash never lowers the planner's stricter report.
	it("lets the planner's stricter report speak when the prober's first report of its ID is replayed after a crash", async () => {
		const database = join(dir, "state.sqlite");
		const log = join(dir, "events.jsonl");
		await crashInProber(database, log, reportCrashScript, "prober-report-committed");
		const { harness, requests } = await probingReview(repo, database, {
			resume: true,
			first: { planner: [], prober: [fauxAssistantMessage("Reported 1 finding.")] },
			second: { planner: [], prober: [] },
		});
		try {
			harness.harness.resume();
			const lenses = (await harness.harness.inspect(context)).tasks.find(
				(task) => task.record.kind === "melian.lenses",
			);
			await harness.harness.waitForTask(lenses!.record.id as TaskId, context);
			const replayed = requests[proberMatch]!.at(-1)!
				.filter((message) => message.role === "toolResult")
				.map(textOf);
			const { revision } = await Changeset.resolve(repo, "main...feature");
			const root = await harness.harness.root(context);
			const findings = await readFindings(harness.harness, root.id, Revision.key(revision), context);
			expect(findings.map((each) => [each.properties.severity, each.properties.failureScenario])).toEqual([
				["P1", plannerFinding.failureScenario],
			]);
			expect(replayed.at(-1)).toContain("recorded finding");
			expect(replayed.at(-1)).not.toContain("the planner");
		} finally {
			await harness.close(context);
		}
	});

	it("resumes the planner and the prober on the models they failed over to, and creates no second prober", async () => {
		const database = join(dir, "state.sqlite");
		const log = join(dir, "events.jsonl");
		await crashInProber(database, log);
		const asked: string[] = [];
		const on =
			(name: string, reply: ScriptedReply): ScriptedReply =>
			(messages, model) => {
				asked.push(`${name} ${model}`);
				return typeof reply === "function" ? reply(messages, model) : reply;
			};
		const refused = fauxAssistantMessage("", { stopReason: "error", errorMessage: "usage_limit_reached" });
		const { harness, review } = await probingReview(repo, database, {
			resume: true,
			first: { planner: [on("planner", refused)], prober: [on("prober", refused)] },
			second: {
				planner: [on("planner", fauxAssistantMessage("Planned 1 attack."))],
				prober: [
					on(
						"prober",
						fauxAssistantMessage([fauxToolCall("skip_attack", { attack: 1, reason: "r" })], {
							stopReason: "toolUse",
						}),
					),
					on("prober", fauxAssistantMessage("Done.")),
				],
			},
		});
		try {
			// Each role resumes from the attempt its checkpoint reached, so the provider each already left stays locked.
			expect(await harness.resumedProviders(context)).toEqual(["second"]);
			const { verdict } = await review();
			const record = [...(verdict.ran ?? []), ...verdict.notRun].find(({ name }) => name === "lens.trust-boundary")!;
			expect(record).toMatchObject({ status: "ran", level: "deep" });
			expect(record.reason).toContain("it planned 1 attack and ran 0 probes in 0.0 s, and skipped attack 1");
			expect(asked).toEqual(["prober b", "prober b"]);
		} finally {
			await harness.close(context);
		}
	});

	it("unlocks only the provider a prober's reminder failed over to, after a crash inside the reminder", async () => {
		const database = join(dir, "state.sqlite");
		const log = join(dir, "events.jsonl");
		await crashInProber(database, log, reminderFailoverCrashScript, "prober-reminded");
		const { harness } = await probingReview(repo, database, {
			resume: true,
			first: { planner: [], prober: [] },
			second: { planner: [], prober: [] },
		});
		try {
			// The planner and the prober's reminder both left `first`, so its credential is not asked for.
			expect(await harness.resumedProviders(context)).toEqual(["second"]);
		} finally {
			await harness.close(context);
		}
	});

	it("waits on a reminder the prober was answering when the process died, though its probe already answers the attack", async () => {
		const database = join(dir, "state.sqlite");
		const log = join(dir, "events.jsonl");
		await crashInProber(database, log, reminderCrashScript);
		const asked: string[] = [];
		let reportedAt = 0;
		const { harness, review } = await probingReview(repo, database, {
			resume: true,
			first: {
				planner: [],
				prober: [
					async (messages) => {
						// Slow enough that a review that read its findings before the reminder answered would miss this one. Pi Durable
						// holds the lens task's outcome as completing while its prober's resumed request is live.
						await sleep(1_500);
						reportedAt = Date.now();
						asked.push("report");
						const probe = /probe (p[0-9]+) failed/.exec(JSON.stringify(messages))?.[1] ?? "p0";
						return fauxAssistantMessage(
							[fauxToolCall("report_finding", { ...crashFinding, rule: "head-controls-judge", probe })],
							{ stopReason: "toolUse" },
						);
					},
					() => {
						asked.push("done");
						return fauxAssistantMessage("Reported 1 finding.");
					},
				],
			},
			second: { planner: [], prober: [] },
		});
		try {
			const verdict = await review().then(
				(done) => done.verdict,
				(error: unknown) => (error as ReviewError).verdict,
			);
			// The reminder's request resumes and the prober reports what its probe showed, before the lens ends.
			expect(asked).toEqual(["report", "done"]);
			expect(verdict?.counted().map((finding) => finding.ruleId)).toEqual(["head-controls-judge"]);
		} finally {
			await harness.close(context);
		}
		// The prober's stage ends only once the reminder has answered.
		const storage = await openSqliteStorage(database);
		try {
			const { revision } = await Changeset.resolve(repo, "main...feature");
			const { stages } = await TelemetryReader.open(storage).read(Revision.key(revision));
			const prober = stages.filter((stage) => stage.role === "prober");
			expect(prober.length).toBeGreaterThan(0);
			expect(Math.max(...prober.map((stage) => stage.endedAt ?? 0))).toBeGreaterThanOrEqual(reportedAt);
		} finally {
			await storage.close(context);
		}
	});

	it.each([
		["the prober's", reminderCrashScript, "prober-asked", "prober"],
		["the planner's", planReminderCrashScript, "planner-reminded", "planner"],
	] as const)(
		"leaves the review not reviewed when %s reminder, resumed after a crash, does not finish",
		async (which, script, event, role) => {
			const database = join(dir, "state.sqlite");
			const log = join(dir, "events.jsonl");
			await crashInProber(database, log, script, event);
			const failed = fauxAssistantMessage("", { stopReason: "error", errorMessage: "the connection reset" });
			const { harness, review } = await probingReview(repo, database, {
				resume: true,
				first: {
					planner: role === "planner" ? [failed] : [],
					prober:
						role === "prober"
							? [failed]
							: [
									fauxAssistantMessage([fauxToolCall("skip_attack", { attack: 1, reason: "r" })], {
										stopReason: "toolUse",
									}),
									fauxAssistantMessage("Done."),
								],
				},
				second: { planner: [], prober: [] },
			});
			try {
				const verdict = await review().then(
					(done) => done.verdict,
					(error: unknown) => (error as ReviewError).verdict!,
				);
				// What the reminder recorded before the crash, a plan or a probe that answers the attack, does not stand as done.
				expect(verdict.status).toBe("not-reviewed");
				const record = verdict.notRun.find(({ name }) => name === "lens.trust-boundary")!;
				expect(record.error).toContain(`${which} reminder did not finish`);
				expect(record.error).toContain("the connection reset");
			} finally {
				await harness.close(context);
			}
		},
	);

	it("gives the prober and the verifier the plan the planner ends with, after a crash inside the planner's reminder", async () => {
		const database = join(dir, "state.sqlite");
		const log = join(dir, "events.jsonl");
		await crashInProber(database, log, planReminderCrashScript, "planner-reminded");
		const attack = { target: "src/user.ts", reason: "r", passing: "p", failing: "f" };
		const { harness, review } = await probingReview(repo, database, {
			resume: true,
			first: {
				planner: [
					async () => {
						// Slow enough that the resumed review reads the plan the reminder recorded before the crash first.
						await sleep(1_500);
						return fauxAssistantMessage(
							[fauxToolCall("record_plan", { attacks: [attack, { ...attack, target: "src/other.ts" }] })],
							{ stopReason: "toolUse" },
						);
					},
					fauxAssistantMessage("Planned 2 attacks."),
				],
				prober: [
					fauxAssistantMessage(
						[1, 2].map((each) => fauxToolCall("skip_attack", { attack: each, reason: "needs the network" })),
						{ stopReason: "toolUse" },
					),
					fauxAssistantMessage("Skipped every attack."),
				],
			},
			second: { planner: [], prober: [] },
		});
		try {
			await review().catch(() => undefined);
			const { revision } = await Changeset.resolve(repo, "main...feature");
			const root = await harness.harness.root(context);
			const index = (await harness.harness.snapshot(ReviewIndex, root.id, context))!.reviews[
				Revision.key(revision)
			]!;
			const task = await harness.harness.waitForTask(index.task as TaskId, context);
			const outcome = Object.values(
				(task.state as { outcome: { result: Record<string, { conversation?: number; prober?: number }> } }).outcome
					.result,
			)[0]!;
			const plans = await Promise.all(
				[outcome.conversation!, outcome.prober!].map(
					async (conversation) =>
						(await harness.harness.snapshot(ProbingDocument, conversation as ConversationId, context))?.plan
							?.length,
				),
			);
			// The planner's plan, which the verifier reads, and the prober's copy are one plan.
			expect(plans[0]).toBeDefined();
			expect(plans[1]).toBe(plans[0]);
		} finally {
			await harness.close(context);
		}
	});

	it("counts the attacks of the plan the planner ends with, after a crash inside a reminder that recorded none", async () => {
		const database = join(dir, "state.sqlite");
		const log = join(dir, "events.jsonl");
		await crashInProber(database, log, planReminderCrashScript, "planner-reminded", ["empty"]);
		const attack = { target: "src/user.ts", reason: "r", passing: "p", failing: "f" };
		const { harness, review } = await probingReview(repo, database, {
			resume: true,
			first: {
				planner: [
					async () => {
						// Slow enough that the resumed review reads the empty plan the reminder recorded before the crash first.
						await sleep(1_500);
						return fauxAssistantMessage(
							[fauxToolCall("record_plan", { attacks: [attack, { ...attack, target: "src/other.ts" }] })],
							{ stopReason: "toolUse" },
						);
					},
					fauxAssistantMessage("Planned 2 attacks."),
				],
				prober: [
					fauxAssistantMessage(
						[1, 2].map((each) => fauxToolCall("skip_attack", { attack: each, reason: "needs the network" })),
						{ stopReason: "toolUse" },
					),
					fauxAssistantMessage("Skipped every attack."),
				],
			},
			second: { planner: [], prober: [] },
		});
		try {
			await review().catch(() => undefined);
			const { revision } = await Changeset.resolve(repo, "main...feature");
			const root = await harness.harness.root(context);
			const index = (await harness.harness.snapshot(ReviewIndex, root.id, context))!.reviews[
				Revision.key(revision)
			]!;
			const task = await harness.harness.waitForTask(index.task as TaskId, context);
			const outcome = Object.values(
				(
					task.state as {
						outcome: { result: Record<string, { conversation?: number; probing?: { attacks: number } }> };
					}
				).outcome.result,
			)[0]!;
			const plan = await harness.harness.snapshot(ProbingDocument, outcome.conversation as ConversationId, context);
			// The attacks the review counts are the plan the planner ends with, which the verifier reads.
			expect(outcome.probing?.attacks).toBe(plan?.plan?.length);
		} finally {
			await harness.close(context);
		}
	});
});
