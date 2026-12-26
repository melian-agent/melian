import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	Changeset,
	defaultConfig,
	Lens,
	ReviewPlan,
	Revision,
	requestJson,
	type Verdict,
	type Verification,
} from "@melian-agent/core";
import {
	backgroundContext as context,
	createMemoryStorage,
	createReviewRegistry,
	type Harness,
	openHarness,
	planInputs,
	type Review,
	ReviewError,
	readFindings,
	reviewChangeset,
	TelemetryReader,
} from "@melian-agent/pipeline";
import {
	createFakeModels,
	type FakeModels,
	fauxAssistantMessage,
	fauxToolCall,
	type ScriptedReply,
	scriptConversations,
	scriptVerifier,
	systemPromptOf,
} from "@melian-agent/pipeline/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defineTask, openSqliteStorage, type TaskId } from "../src/harness.ts";
import type * as LensTools from "../src/lens-tools.ts";
import { reviewFiles } from "../src/lens-tools.ts";
import { ProbeReruns } from "../src/probing.ts";
import { ReviewIndex } from "../src/review-index.ts";
import {
	candidateKey,
	startVerification,
	startWave,
	type VerificationInput,
	verificationRequest,
	waveIdentity,
	waveVersion,
} from "../src/verification.ts";
import { verifierMarker, verifierVersion } from "../src/verification-instructions.ts";
import { claimKey, VerificationWavesDocument } from "../src/verification-waves.ts";
import { gitIn } from "./fixtures/repo.ts";
import { crashFinding, crashRepository } from "./fixtures/review-scenario.ts";

// The verifier's injection policy, which a test changes to stand for a release that changes the verifier's text alone.
const policy = vi.hoisted(() => ({ override: undefined as string | undefined }));
vi.mock("../src/lens-tools.ts", async (importOriginal) => {
	const original = await importOriginal<typeof LensTools>();
	return {
		...original,
		verifierInjectionPolicy: (nonce: string) => policy.override ?? original.verifierInjectionPolicy(nonce),
	};
});

let repo: string;
let harness: Harness;
let storage: ReturnType<typeof createMemoryStorage>;
let fake: FakeModels;
let lenses: Lens[];
let changeset: Changeset;
let registry: ReturnType<typeof createReviewRegistry>;

beforeEach(async () => {
	repo = crashRepository();
	fake = createFakeModels({ models: [{ id: "finder" }, { id: "judge" }, { id: "backup" }] });
	storage = createMemoryStorage();
	registry = createReviewRegistry();
	harness = await openHarness(storage, {
		models: fake.models,
		registry,
		settings: { retry: { enabled: false }, toolExecution: "parallel" },
	});
	await harness.root(context, { agent: { model: fake.ref("finder") } });
	changeset = await Changeset.resolve(repo, "main...feature");
	lenses = (
		await Lens.load(repo, { kind: "revision", commit: gitIn(repo, "rev-parse", "main") }, ["src/user.ts"])
	).filter((lens) => lens.name === "correctness" || lens.name === "contracts");
});
afterEach(async () => {
	policy.override = undefined;
	await harness.close(context);
	rmSync(repo, { recursive: true, force: true });
});

// The verdict a review reached, whether it returned or failed with one.
function verdictOf(reviewing: Promise<Review>): Promise<Verdict> {
	return reviewing.then(
		(review) => review.verdict,
		(error: unknown) => {
			if (error instanceof ReviewError && error.verdict !== undefined) return error.verdict;
			throw error;
		},
	);
}

function review(): Promise<Review> {
	return reviewChangeset(reviewOptions());
}

function reviewOptions(): Parameters<typeof reviewChangeset>[0] {
	const finder = fake.ref("finder");
	const judge = fake.ref("judge");
	return {
		harness,
		checks: [],
		changeset,
		lenses,
		standards: [],
		models: fake.review,
		config: {
			...defaultConfig,
			tiers: { full: lenses.map((lens) => `lens.${lens.name}`) },
			stages: { "pull-request": "full" },
			models: {
				heavy: { model: `${finder.provider}/${finder.modelId}` },
				verifier: { model: `${judge.provider}/${judge.modelId}` },
			},
		},
	};
}

const lens = (name: string) => lenses.find((each) => each.name === name)!;
// A defect of contracts' own on another line, so it never merges with correctness's report.
const caller = {
	...crashFinding,
	line: 3,
	rule: "broken-caller",
	explanation: {
		what: "User.manager is optional, and managerName now reads it unguarded.",
		why: "Every caller passing a user without a manager now throws.",
		fix: "Guard the manager in managerName.",
	},
};
const report = (rule: string) =>
	fauxAssistantMessage(fauxToolCall("report_finding", { ...crashFinding, rule }), { stopReason: "toolUse" });
const claimsIn = (messages: Parameters<typeof systemPromptOf>[0]) =>
	[...systemPromptOf(messages).matchAll(/Claim c[0-9]+ finding ([0-9a-f]+)/g)].map((match) => match[1]!);

// A verifier that judges every claim it is shown with `verdict(claims)`, recording the claims of each conversation's
// first request in `asked`, and resolving `judged` once a conversation's report has committed.
function verifier(
	asked: string[][],
	judged: () => void,
	verdict: (claims: readonly string[]) => Verification["verdict"],
) {
	const reply: ScriptedReply = (messages) => {
		const claims = claimsIn(messages);
		const reported = messages.some((message) => message.role === "toolResult");
		if (reported) judged();
		else asked.push(claims);
		return scriptVerifier(
			messages,
			Object.fromEntries(claims.map((id) => [id, { verdict: verdict(claims), reason: "Traced the code." }])),
		);
	};
	return { match: verifierMarker, replies: Array.from({ length: 20 }, () => reply) };
}

describe("verification as each lens ends", () => {
	it("verifies a fast lens's claim before a slow lens finishes, and only once while its defect is unchanged", async () => {
		const events: string[] = [];
		let judged!: () => void;
		const firstJudged = new Promise<void>((resolve) => {
			judged = resolve;
		});
		const asked: string[][] = [];
		// Contracts holds its answer until the verifier has judged correctness's claim, or two seconds pass, so a
		// verification that waits for every lens finds contracts still running and the test sees the order.
		const slow: ScriptedReply = async () => {
			await Promise.race([firstJudged, new Promise((resolve) => setTimeout(resolve, 2_000))]);
			events.push("contracts ended");
			return fauxAssistantMessage("Done.");
		};
		scriptConversations(fake, [
			{
				match: lens("correctness").instructions,
				replies: [report("null-dereference"), fauxAssistantMessage("Done.")],
			},
			{ match: lens("contracts").instructions, replies: [slow] },
			verifier(
				asked,
				() => {
					events.push("verified");
					judged();
				},
				() => "confirmed",
			),
		]);
		const result = await review();
		expect(events).toEqual(["verified", "contracts ended"]);
		expect(asked).toHaveLength(1);
		expect(result.verdict.status).toBe("findings");
		expect((result.verdict.ran ?? []).map((check) => check.name)).toContain("verifier");
		// The round's telemetry shows the verifier at work before the last lens ended.
		const { stages } = await TelemetryReader.open(storage).read(Revision.key(changeset.revision));
		const judging = stages.find((stage) => stage.name === "melian.verification.candidate")!;
		const contracts = stages.find((stage) => stage.name === "melian.lens" && stage.subject.startsWith("contracts@"))!;
		expect(judging.startedAt).toBeLessThan(contracts.endedAt!);
	});

	it("verifies a defect again with every sighting when a later lens joins it, and the last verification decides", async () => {
		let judged!: () => void;
		const firstJudged = new Promise<void>((resolve) => {
			judged = resolve;
		});
		const asked: string[][] = [];
		const slow: ScriptedReply = async () => {
			await Promise.race([firstJudged, new Promise((resolve) => setTimeout(resolve, 2_000))]);
			return report("broken-caller");
		};
		scriptConversations(fake, [
			{
				match: lens("correctness").instructions,
				replies: [report("null-dereference"), fauxAssistantMessage("Done.")],
			},
			{ match: lens("contracts").instructions, replies: [slow, fauxAssistantMessage("Done.")] },
			// Confirmed alone, plausible with both sightings: a stored confirmation that outlived the second verification
			// would outrank its plausible verdict.
			verifier(
				asked,
				() => judged(),
				(claims) => (claims.length === 1 ? "confirmed" : "plausible"),
			),
		]);
		await review();
		expect(asked.map((claims) => claims.length)).toEqual([1, 2]);
		const findings = await readFindings(
			harness,
			(await harness.root(context)).id,
			Revision.key(changeset.revision),
			context,
		);
		expect(findings.map((finding) => finding.properties.verification?.verdict)).toEqual(["plausible", "plausible"]);
	});
	it("records no lens's end once the index names another lens task", async () => {
		const correctness = lens("correctness");
		lenses = [correctness];
		const key = Revision.key(changeset.revision);
		scriptConversations(fake, [
			{
				match: correctness.instructions,
				replies: [
					async () => {
						const root = await harness.root(context);
						await root.commit(async (tx) => {
							(await tx.doc(ReviewIndex, root.id)).reviews[key]!.task = 999_999;
						}, context);
						return fauxAssistantMessage("Done.");
					},
				],
			},
		]);
		await expect(review()).rejects.toMatchObject({ code: "superseded" });
		const root = await harness.root(context);
		const entry = (await harness.snapshot(VerificationWavesDocument, root.id, context))?.reviews[key];
		expect(entry?.ended).toEqual({});
	});

	it("keeps another lens task's waves when the index names it before a review starts watching its lenses", async () => {
		lenses = [lens("correctness")];
		const key = Revision.key(changeset.revision);
		scriptConversations(fake, [
			{ match: lens("correctness").instructions, replies: [fauxAssistantMessage("Done.")] },
		]);
		const other = { lensTask: 999_999, ended: {}, waves: [] };
		let moved = false;
		const getTask = harness.getTask.bind(harness);
		harness.getTask = (async (...args: Parameters<typeof getTask>) => {
			// The watcher reads the lens task just before it opens the waves; another review has replaced it by then.
			if (!moved && new Error().stack?.includes("verifyAsLensesEnd")) {
				moved = true;
				const root = await harness.root(context);
				await root.commit(async (tx) => {
					(await tx.doc(ReviewIndex, root.id)).reviews[key]!.task = other.lensTask;
					(await tx.doc(VerificationWavesDocument, root.id)).reviews[key] = structuredClone(other);
				}, context);
			}
			return getTask(...args);
		}) as typeof harness.getTask;
		await expect(review()).rejects.toMatchObject({ code: "superseded" });
		expect(moved).toBe(true);
		const root = await harness.root(context);
		expect((await harness.snapshot(VerificationWavesDocument, root.id, context))?.reviews[key]).toEqual(other);
	});

	it("starts no wave for a revision the index holds nothing for", async () => {
		const root = await harness.root(context);
		const created = await startWave(
			harness,
			{
				root: root.id,
				version: verifierVersion,
				revision: {
					repoRoot: repo,
					nonce: "a".repeat(24),
					base: changeset.revision.base,
					head: changeset.revision.head,
					files: reviewFiles(changeset.revision.files),
				},
				candidates: [],
			},
			424_242,
			context,
		);
		expect(created).toBeUndefined();
		expect(
			(await harness.snapshot(VerificationWavesDocument, root.id, context))?.reviews[
				Revision.key(changeset.revision)
			],
		).toBeUndefined();
	});

	// The round on 7ba4d66 (lens.tests): with no candidates the test passed without the lens task's check.
	it("starts no wave for a lens task the index does not name", async () => {
		const asked: string[][] = [];
		fastThenSlow(asked);
		await review();
		const root = await harness.root(context);
		const revision = Revision.key(changeset.revision);
		const entry = (await harness.snapshot(ReviewIndex, root.id, context))!.reviews[revision]!;
		const final = (await harness.getTask(entry.verification!.task as TaskId, context))!
			.input as unknown as VerificationInput;
		// With no final verification named, the lens task is all that refuses: no wave of another lens task holds these.
		await root.commit(async (tx) => {
			delete (await tx.doc(ReviewIndex, root.id)).reviews[revision]!.verification;
		}, context);
		const before = await waveTasks();
		expect(final.candidates).toHaveLength(1);
		expect(await startWave(harness, { ...final, reused: undefined }, 424_242, context)).toBeUndefined();
		expect(await waveTasks()).toEqual(before);
	});

	// Correctness reports and ends at once; contracts waits for the first verification, so a wave verifies
	// correctness's claim, and the final step finds it standing.
	function fastThenSlow(asked: string[][]) {
		let judged!: () => void;
		const firstJudged = new Promise<void>((resolve) => {
			judged = resolve;
		});
		const slow: ScriptedReply = async () => {
			await Promise.race([firstJudged, new Promise((resolve) => setTimeout(resolve, 2_000))]);
			return fauxAssistantMessage("Done.");
		};
		return scriptConversations(fake, [
			{
				match: lens("correctness").instructions,
				replies: [report("null-dereference"), fauxAssistantMessage("Done.")],
			},
			{ match: lens("contracts").instructions, replies: [slow] },
			verifier(
				asked,
				() => judged(),
				() => "confirmed",
			),
		]);
	}
	// A revision whose entry a verifier refusal deleted has no waves.
	const waveTasks = async () =>
		(
			(await harness.snapshot(VerificationWavesDocument, (await harness.root(context)).id, context))?.reviews[
				Revision.key(changeset.revision)
			]?.waves ?? []
		).map((wave) => wave.task);

	it("verifies again under a route it ran before, once another route's verification has replaced that wave's", async () => {
		const asked: string[][] = [];
		fastThenSlow(asked);
		await review();
		expect(asked).toHaveLength(1);
		const routed = (id: string) => {
			const options = reviewOptions();
			const model = fake.ref(id);
			return {
				...options,
				config: {
					...options.config,
					models: { ...options.config.models, verifier: { model: `${model.provider}/${model.modelId}` } },
				},
			};
		};
		scriptConversations(fake, [
			verifier(
				asked,
				() => undefined,
				() => "plausible",
			),
		]);
		await reviewChangeset(routed("backup"));
		expect(asked).toHaveLength(2);
		scriptConversations(fake, [
			verifier(
				asked,
				() => undefined,
				() => "confirmed",
			),
		]);
		const result = await reviewChangeset(routed("judge"));
		expect(asked).toHaveLength(3);
		const judge = fake.ref("judge");
		expect(result.findings[0]!.properties.verification).toMatchObject({
			verdict: "confirmed",
			model: `${judge.provider}/${judge.modelId}`,
		});
	});

	it("starts no wave over a lens task that had already finished when the review began", async () => {
		const asked: string[][] = [];
		fastThenSlow(asked);
		await review();
		const root = await harness.root(context);
		const revision = Revision.key(changeset.revision);
		// The lenses' ends stay recorded, but no wave stands for their claims and no final verification owns them.
		await root.commit(async (tx) => {
			delete (await tx.doc(ReviewIndex, root.id)).reviews[revision]!.verification;
			for (const wave of (await tx.doc(VerificationWavesDocument, root.id)).reviews[revision]!.waves)
				wave.candidates = [];
		}, context);
		const waves = await waveTasks();
		await review();
		expect(await waveTasks()).toEqual(waves);
		expect(asked).toHaveLength(2);
	});

	it("reuses a wave's outcome on rerun once the index has lost the final verification", async () => {
		const asked: string[][] = [];
		fastThenSlow(asked);
		await review();
		expect(await waveTasks()).toHaveLength(1);
		const root = await harness.root(context);
		await root.commit(async (tx) => {
			delete (await tx.doc(ReviewIndex, root.id)).reviews[Revision.key(changeset.revision)]!.verification;
		}, context);
		const result = await reviewChangeset({ ...reviewOptions(), rerun: true });
		expect(asked).toHaveLength(1);
		expect(result.verdict.ran?.find((check) => check.name === "verifier")?.status).toBe("ran");
	});

	// A wave an older Melian completed names no members, and the review then counts its candidate alone as asked.
	it("counts as asked the candidate of a reused wave outcome that names no members", async () => {
		const asked: string[][] = [];
		fastThenSlow(asked);
		await review();
		const [wave] = await waveTasks();
		const completed = (await harness.waitForTask(wave as TaskId, context)).state.outcome as {
			result: Record<string, { members?: string[] }>;
		};
		const older = Object.fromEntries(
			Object.entries(completed.result).map(([key, { members: _, ...outcome }]) => [key, outcome]),
		);
		const [key] = Object.keys(older);
		const { input: waveInput } = (await harness.getTask(wave as TaskId, context))!;
		const stored = defineTask<typeof waveInput, { phase: "end" }, unknown>({
			abort: async (_task, runtime, context) => {
				await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context);
			},
			name: "test.wave-before-members",
			version: 1,
			initial: () => ({ phase: "end" }),
			phases: {
				end: async (_task, runtime, context) => {
					await runtime.commit(
						() => ({ status: "terminal", outcome: { status: "completed", result: older } }),
						context,
					);
				},
			},
		});
		registry.install({ name: "wave-before-members", tasks: [stored] });
		const root = await harness.root(context);
		const revision = Revision.key(changeset.revision);
		const parked = await root.commit(async (tx) => {
			// The wave's own input, so the review reads the dismissals its candidates were shown.
			const id = await tx.createTask(stored, waveInput, { ownership: { kind: "conversation" } });
			const entry = (await tx.doc(VerificationWavesDocument, root.id)).reviews[revision]!;
			entry.waves = entry.waves.map((each) => ({ ...each, task: id }));
			delete (await tx.doc(ReviewIndex, root.id)).reviews[revision]!.verification;
			return id;
		}, context);
		expect((await harness.waitForTask(parked as TaskId, context)).state.outcome.status).toBe("completed");
		await reviewChangeset({ ...reviewOptions(), rerun: true });
		expect(asked).toHaveLength(1);
		const input = JSON.parse(
			(await harness.snapshot(ReviewIndex, root.id, context))!.reviews[revision]!.adjudication!.input,
		);
		expect(input.asked).toEqual([key]);
	});

	// A verification an older Melian completed names its candidate alone, and the merged member it left unjudged stays owed.
	it("owes a judgement for the merged member an older verification outcome naming no members left unjudged", async () => {
		// Refutes the speaker's claim, c1, and leaves the member's unjudged.
		const speakerAlone: ScriptedReply = (messages) =>
			messages.some((message) => message.role === "toolResult")
				? fauxAssistantMessage("Done.")
				: fauxAssistantMessage(
						fauxToolCall("report_verdict", {
							claim: "c1",
							answers: { code: "yes", guard: "yes", base: "no" },
							verdict: "refuted",
							reason: "Traced the code.",
							evidence: [{ file: "src/user.ts", line: 7, role: "context" }],
						}),
						{ stopReason: "toolUse" },
					);
		scriptConversations(fake, [
			{
				match: lens("correctness").instructions,
				replies: [report("null-dereference"), fauxAssistantMessage("Done.")],
			},
			{ match: lens("contracts").instructions, replies: [report("broken-caller"), fauxAssistantMessage("Done.")] },
			{ match: verifierMarker, replies: Array.from({ length: 20 }, () => speakerAlone) },
		]);
		const first = await verdictOf(review());
		expect(first.notRun).toContainEqual(expect.objectContaining({ name: "verifier", cause: "unjudged" }));
		const root = await harness.root(context);
		const revision = Revision.key(changeset.revision);
		const final = (await harness.snapshot(ReviewIndex, root.id, context))!.reviews[revision]!.verification!.task;
		const completed = (await harness.waitForTask(final as TaskId, context)).state.outcome as {
			result: Record<string, { members?: string[] }>;
		};
		const [[key, { members, ...outcome }]] = Object.entries(completed.result) as [[string, { members: string[] }]];
		expect(members).toHaveLength(2);
		const older = { [key]: outcome };
		const { input: finalInput } = (await harness.getTask(final as TaskId, context))!;
		const stored = defineTask<typeof finalInput, { phase: "end" }, unknown>({
			abort: async (_task, runtime, context) => {
				await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context);
			},
			name: "test.verification-before-members",
			version: 1,
			initial: () => ({ phase: "end" }),
			phases: {
				end: async (_task, runtime, context) => {
					await runtime.commit(
						() => ({ status: "terminal", outcome: { status: "completed", result: older } }),
						context,
					);
				},
			},
		});
		registry.install({ name: "verification-before-members", tasks: [stored] });
		const parked = await root.commit(async (tx) => {
			const id = await tx.createTask(stored, finalInput, { ownership: { kind: "conversation" } });
			(await tx.doc(ReviewIndex, root.id)).reviews[revision]!.verification!.task = id;
			return id;
		}, context);
		expect((await harness.waitForTask(parked as TaskId, context)).state.outcome.status).toBe("completed");
		const verdict = await verdictOf(review());
		const input = JSON.parse(
			(await harness.snapshot(ReviewIndex, root.id, context))!.reviews[revision]!.adjudication!.input,
		);
		expect(input.asked).toEqual([key]);
		// The speaker is refuted, so the member decides: owed and unjudged, it blocks at its own severity, never capped.
		expect(verdict.status).toBe("not-reviewed");
		expect(verdict.findings.advisory).toEqual([]);
		expect(verdict.findings.block.map(({ properties }) => [properties.id, properties.decidedBy?.check])).toEqual([
			[key, "lens.contracts"],
		]);
	});

	it("passes over a standing wave whose task ended without completing", async () => {
		const asked: string[][] = [];
		fastThenSlow(asked);
		await review();
		const failed = defineTask<Record<string, never>, { phase: "end" }, unknown>({
			abort: async (_task, runtime, context) => {
				await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context);
			},
			name: "test.failed-wave",
			version: 1,
			initial: () => ({ phase: "end" }),
			phases: {
				end: async (_task, runtime, context) => {
					await runtime.commit(
						() => ({ status: "terminal", outcome: { status: "failed", error: { message: "wave failed" } } }),
						context,
					);
				},
			},
		});
		registry.install({ name: "failed-wave", tasks: [failed] });
		const root = await harness.root(context);
		const parked = await root.commit(async (tx) => {
			const id = await tx.createTask(failed, {}, { ownership: { kind: "conversation" } });
			const entry = (await tx.doc(VerificationWavesDocument, root.id)).reviews[Revision.key(changeset.revision)]!;
			entry.waves = entry.waves.map((wave) => ({ ...wave, task: id }));
			// Without the final verification, only the failed wave could supply the outcome, so the review must ask again.
			delete (await tx.doc(ReviewIndex, root.id)).reviews[Revision.key(changeset.revision)]!.verification;
			return id;
		}, context);
		expect((await harness.waitForTask(parked as TaskId, context)).state.outcome.status).toBe("failed");
		const result = await review();
		expect(asked).toHaveLength(2);
		expect(result.verdict.ran?.find((check) => check.name === "verifier")?.status).toBe("ran");
	});

	it("reads no wave for a candidate no wave verified, in SQLite storage", async () => {
		const directory = mkdtempSync(join(tmpdir(), "melian-waves-"));
		try {
			await harness.close(context);
			harness = await openHarness(await openSqliteStorage(join(directory, "state.sqlite")), {
				models: fake.models,
				registry: createReviewRegistry(),
				settings: { retry: { enabled: false }, toolExecution: "parallel" },
			});
			await harness.root(context, { agent: { model: fake.ref("finder") } });
			const asked: string[][] = [];
			fastThenSlow(asked);
			await review();
			const root = await harness.root(context);
			// With neither a wave nor the final verification left, only a fresh verification can judge the claim.
			await root.commit(async (tx) => {
				delete (await tx.doc(VerificationWavesDocument, root.id)).reviews[Revision.key(changeset.revision)];
				delete (await tx.doc(ReviewIndex, root.id)).reviews[Revision.key(changeset.revision)]!.verification;
			}, context);
			const result = await review();
			expect(asked).toHaveLength(2);
			expect(result.findings.map((finding) => finding.properties.verification?.verdict)).toEqual(["confirmed"]);
			expect(result.verdict.ran?.find((check) => check.name === "verifier")?.status).toBe("ran");
		} finally {
			await harness.close(context);
			rmSync(directory, { recursive: true, force: true });
		}
	});

	it("starts no wave while the plan refuses the verifier", async () => {
		const asked: string[][] = [];
		fastThenSlow(asked);
		const options = reviewOptions();
		const judge = `${fake.ref("judge").provider}/judge`;
		const config = {
			...options.config,
			models: { ...options.config.models, verifier: { model: `${fake.ref("backup").provider}/backup` } },
		};
		const { catalog, credentials } = await planInputs(fake.review);
		const plan = ReviewPlan.resolve({
			config,
			catalog,
			credentials,
			lenses,
			checks: lenses.map((each) => `lens.${each.name}`),
			routes: {
				committed: { heavy: config.models.heavy, verifier: { model: judge, acceptOverridden: false } },
				overridden: { verifier: "melian.local.yaml" },
				lensTiers: {},
				retiered: {},
			},
		});
		expect(plan.refusal("verifier")).toBeDefined();
		await expect(
			reviewChangeset({ ...options, plan, config: { ...config, models: plan.routes() } }),
		).rejects.toMatchObject({ code: "verifierFailed" });
		expect(asked).toEqual([]);
		expect(await waveTasks()).toEqual([]);
	});

	it("starts no wave while a candidate has no verifier model with credentials", async () => {
		const asked: string[][] = [];
		fastThenSlow(asked);
		const options = reviewOptions();
		const locked = fake.withoutCredentials("judge");
		await expect(
			reviewChangeset({
				...options,
				config: {
					...options.config,
					models: { ...options.config.models, verifier: { model: `${locked.provider}/${locked.modelId}` } },
				},
			}),
		).rejects.toMatchObject({ code: "verifierFailed" });
		expect(asked).toEqual([]);
		expect(await waveTasks()).toEqual([]);
	});

	it("leaves a lens that has reported but not ended out of a wave", async () => {
		let judged!: () => void;
		const firstJudged = new Promise<void>((resolve) => {
			judged = resolve;
		});
		const asked: string[][] = [];
		let reported!: () => void;
		const contractsReported = new Promise<void>((resolve) => {
			reported = resolve;
		});
		// Contracts reports at once, then holds its end until correctness's claim is judged alone. Its second request
		// comes after its report has committed, and correctness ends only then, so the wave could see the report.
		const hold: ScriptedReply = async () => {
			reported();
			await Promise.race([firstJudged, new Promise((resolve) => setTimeout(resolve, 2_000))]);
			return fauxAssistantMessage("Done.");
		};
		scriptConversations(fake, [
			{
				match: lens("correctness").instructions,
				replies: [
					report("null-dereference"),
					async () => {
						await contractsReported;
						return fauxAssistantMessage("Done.");
					},
				],
			},
			{ match: lens("contracts").instructions, replies: [report("broken-caller"), hold] },
			verifier(
				asked,
				() => judged(),
				() => "confirmed",
			),
		]);
		await review();
		expect(asked.map((claims) => claims.length)).toEqual([1, 2]);
	});

	it("gives each candidate the verifier's fixed budget", async () => {
		const asked: string[][] = [];
		fastThenSlow(asked);
		await review();
		const root = await harness.root(context);
		const entry = (await harness.snapshot(ReviewIndex, root.id, context))!.reviews[Revision.key(changeset.revision)]!;
		const tasks = [...(await waveTasks()), entry.verification!.task];
		for (const task of tasks) {
			const input = (await harness.getTask(task as TaskId, context))!.input as unknown as VerificationInput;
			expect(input.candidates.map((candidate) => candidate.budget)).toEqual(
				input.candidates.map(() => ({ tokens: 300_000, tools: 60 })),
			);
			expect(input.candidates.length).toBeGreaterThan(0);
		}
	});

	it("starts no wave while an earlier wave still runs", async () => {
		let firstAsked!: () => void;
		const waveAsked = new Promise<void>((resolve) => {
			firstAsked = resolve;
		});
		let release!: () => void;
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		let contractsDone!: () => void;
		const contractsEnded = new Promise<void>((resolve) => {
			contractsDone = resolve;
		});
		const asked: string[][] = [];
		// Wave 1 verifies correctness's claim and holds its answer; contracts reports a defect of its own on another line
		// and ends meanwhile, so a second wave started now would run beside the first.
		const judge: ScriptedReply = async (messages) => {
			const claims = claimsIn(messages);
			if (!messages.some((message) => message.role === "toolResult")) {
				asked.push(claims);
				if (asked.length === 1) {
					firstAsked();
					await held;
				}
			}
			return scriptVerifier(
				messages,
				Object.fromEntries(claims.map((id) => [id, { verdict: "confirmed" as const, reason: "Traced the code." }])),
			);
		};
		scriptConversations(fake, [
			{
				match: lens("correctness").instructions,
				replies: [report("null-dereference"), fauxAssistantMessage("Done.")],
			},
			{
				match: lens("contracts").instructions,
				replies: [
					async () => {
						await Promise.race([waveAsked, new Promise((resolve) => setTimeout(resolve, 2_000))]);
						return fauxAssistantMessage(fauxToolCall("report_finding", caller), { stopReason: "toolUse" });
					},
					async () => {
						contractsDone();
						return fauxAssistantMessage("Done.");
					},
				],
			},
			{ match: verifierMarker, replies: Array.from({ length: 20 }, () => judge) },
		]);
		const running = review();
		let during: number | undefined;
		try {
			await contractsEnded;
			await new Promise((resolve) => setTimeout(resolve, 1_000));
			during = asked.length;
		} finally {
			release();
			await running;
		}
		expect(during).toBe(1);
		expect(asked.map((claims) => claims.length)).toEqual([1, 1]);
	});

	it("starts the next wave once the running one settles, while a slower lens still runs", async () => {
		lenses = [
			...lenses,
			(await Lens.load(repo, { kind: "revision", commit: gitIn(repo, "rev-parse", "main") }, ["src/user.ts"])).find(
				(each) => each.name === "tests",
			)!,
		];
		const settled = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
		const events: string[] = [];
		let judged = 0;
		const judge: ScriptedReply = (messages) => {
			const claims = claimsIn(messages);
			if (messages.some((message) => message.role === "toolResult")) {
				if (judged === 1) events.push("contracts verified");
				settled[judged++]?.resolve();
			}
			return scriptVerifier(
				messages,
				Object.fromEntries(claims.map((id) => [id, { verdict: "confirmed" as const, reason: "Traced the code." }])),
			);
		};
		const within = (promise: Promise<void>, ms: number) =>
			Promise.race([promise, new Promise((resolve) => setTimeout(resolve, ms))]);
		scriptConversations(fake, [
			{
				match: lens("correctness").instructions,
				replies: [report("null-dereference"), fauxAssistantMessage("Done.")],
			},
			{
				match: lens("contracts").instructions,
				replies: [
					async () => {
						await within(settled[0]!.promise, 2_000);
						return fauxAssistantMessage(fauxToolCall("report_finding", caller), { stopReason: "toolUse" });
					},
					fauxAssistantMessage("Done."),
				],
			},
			{
				match: lens("tests").instructions,
				replies: [
					async () => {
						await within(settled[1]!.promise, 3_000);
						events.push("tests ended");
						return fauxAssistantMessage("Done.");
					},
				],
			},
			{ match: verifierMarker, replies: Array.from({ length: 20 }, () => judge) },
		]);
		await review();
		expect(events).toEqual(["contracts verified", "tests ended"]);
	});

	it("waits on a wave still running when the next lens ends, then starts the next wave before a slower lens ends", async () => {
		lenses = [
			...lenses,
			(await Lens.load(repo, { kind: "revision", commit: gitIn(repo, "rev-parse", "main") }, ["src/user.ts"])).find(
				(each) => each.name === "tests",
			)!,
		];
		const contractsEnded = Promise.withResolvers<void>();
		const second = Promise.withResolvers<void>();
		const events: string[] = [];
		let asked = 0;
		const within = (promise: Promise<void>, ms: number) =>
			Promise.race([promise, new Promise((resolve) => setTimeout(resolve, ms))]);
		const judge: ScriptedReply = async (messages) => {
			const claims = claimsIn(messages);
			if (messages.some((message) => message.role === "toolResult")) {
				if (asked === 2) {
					events.push("contracts verified");
					second.resolve();
				}
			} else if (++asked === 1) {
				// The first wave is still judging when contracts ends.
				await within(contractsEnded.promise, 2_000);
				await new Promise((resolve) => setTimeout(resolve, 300));
			}
			return scriptVerifier(
				messages,
				Object.fromEntries(claims.map((id) => [id, { verdict: "confirmed" as const, reason: "Traced the code." }])),
			);
		};
		scriptConversations(fake, [
			{
				match: lens("correctness").instructions,
				replies: [report("null-dereference"), fauxAssistantMessage("Done.")],
			},
			{
				match: lens("contracts").instructions,
				replies: [
					fauxAssistantMessage(fauxToolCall("report_finding", caller), { stopReason: "toolUse" }),
					() => {
						contractsEnded.resolve();
						return fauxAssistantMessage("Done.");
					},
				],
			},
			{
				match: lens("tests").instructions,
				replies: [
					async () => {
						await within(second.promise, 4_000);
						events.push("tests ended");
						return fauxAssistantMessage("Done.");
					},
				],
			},
			{ match: verifierMarker, replies: Array.from({ length: 20 }, () => judge) },
		]);
		await review();
		expect(events).toEqual(["contracts verified", "tests ended"]);
	});

	it("verifies again a claim whose wave outcome a verifier refusal cleared", async () => {
		const asked: string[][] = [];
		fastThenSlow(asked);
		await review();
		expect(await waveTasks()).toHaveLength(1);
		const options = reviewOptions();
		const locked = fake.withoutCredentials("judge");
		await expect(
			reviewChangeset({
				...options,
				config: {
					...options.config,
					models: { ...options.config.models, verifier: { model: `${locked.provider}/${locked.modelId}` } },
				},
			}),
		).rejects.toMatchObject({ code: "verifierFailed" });
		const before = asked.length;
		const result = await review();
		expect(asked.length).toBeGreaterThan(before);
		// The lens task had finished, so the final step verifies again and no wave starts.
		expect(await waveTasks()).toEqual([]);
		expect(result.findings.map((finding) => finding.properties.verification?.verdict)).toEqual(["confirmed"]);
	});

	it("starts one wave for a lens's claim when two reviews watch the same lens task", async () => {
		const asked: string[][] = [];
		fastThenSlow(asked);
		await Promise.all([review(), review()]);
		expect(await waveTasks()).toHaveLength(1);
		expect(asked).toHaveLength(1);
	});

	it("starts no wave when another wave verified its candidates between its read and its commit", async () => {
		const asked: string[][] = [];
		fastThenSlow(asked);
		await review();
		const root = await harness.root(context);
		const revision = Revision.key(changeset.revision);
		const entry = (await harness.snapshot(ReviewIndex, root.id, context))!.reviews[revision]!;
		const final = (await harness.getTask(entry.verification!.task as TaskId, context))!
			.input as unknown as VerificationInput;
		// No final verification, and no wave standing for the candidate, so both calls read it fresh.
		await root.commit(async (tx) => {
			delete (await tx.doc(ReviewIndex, root.id)).reviews[revision]!.verification;
			(await tx.doc(VerificationWavesDocument, root.id)).reviews[revision]!.waves = [];
		}, context);
		const input = { ...final, reused: undefined };
		let inner: TaskId<unknown> | undefined;
		// The unlock runs between the read and the commit: another call starts its wave there, and it finishes.
		const outer = await startWave(harness, input, entry.task!, context, async () => {
			if (inner !== undefined) return;
			inner = await startWave(harness, input, entry.task!, context);
			await harness.waitForTask(inner!, context);
		});
		expect(inner).toBeDefined();
		expect(outer).toBeUndefined();
		expect(await waveTasks()).toEqual([inner]);
	});

	it("leaves out of its wave a candidate it read as standing, though that wave retired before its commit", async () => {
		const asked: string[][] = [];
		scriptConversations(fake, [
			{
				match: lens("correctness").instructions,
				replies: [report("null-dereference"), fauxAssistantMessage("Done.")],
			},
			{
				match: lens("contracts").instructions,
				replies: [
					fauxAssistantMessage(fauxToolCall("report_finding", caller), { stopReason: "toolUse" }),
					fauxAssistantMessage("Done."),
				],
			},
			verifier(
				asked,
				() => undefined,
				() => "confirmed",
			),
		]);
		await review();
		const root = await harness.root(context);
		const revision = Revision.key(changeset.revision);
		const entry = (await harness.snapshot(ReviewIndex, root.id, context))!.reviews[revision]!;
		const final = (await harness.getTask(entry.verification!.task as TaskId, context))!
			.input as unknown as VerificationInput;
		expect(final.candidates).toHaveLength(2);
		const [fresh, held] = final.candidates;
		const heldKey = candidateKey(held!);
		// Only a wave of the held candidate stands, so the read finds the other fresh and unlocks its route alone. The
		// final task stands in for that wave's task: it has finished, as a standing wave has.
		await root.commit(async (tx) => {
			delete (await tx.doc(ReviewIndex, root.id)).reviews[revision]!.verification;
			(await tx.doc(VerificationWavesDocument, root.id)).reviews[revision]!.waves = [
				{
					task: entry.verification!.task,
					version: waveVersion(final.version),
					candidates: [{ key: heldKey, claims: held!.state.claims.map(claimKey) }],
				},
			];
		}, context);
		// Between the read and the commit, the held candidate's wave retires, so the commit reads both as fresh.
		const outer = await startWave(harness, { ...final, reused: undefined }, entry.task!, context, async () => {
			await root.commit(async (tx) => {
				(await tx.doc(VerificationWavesDocument, root.id)).reviews[revision]!.waves = [];
			}, context);
		});
		expect(outer).toBeDefined();
		const wave = (await harness.getTask(outer!, context))!.input as unknown as VerificationInput;
		expect(wave.candidates.map((candidate) => candidate.key)).toEqual([fresh!.key]);
	});

	// Codex's adversarial review at e023f60: an earlier wave a later wave of the same review re-verified no longer stands,
	// and that alone does not make the review superseded.
	it("attaches to another review's final verification once a later wave of its own has re-verified its first", async () => {
		let judged!: () => void;
		const firstJudged = new Promise<void>((resolve) => {
			judged = resolve;
		});
		const asked: string[][] = [];
		const slow: ScriptedReply = async () => {
			await Promise.race([firstJudged, new Promise((resolve) => setTimeout(resolve, 2_000))]);
			return report("broken-caller");
		};
		scriptConversations(fake, [
			{
				match: lens("correctness").instructions,
				replies: [report("null-dereference"), fauxAssistantMessage("Done.")],
			},
			{ match: lens("contracts").instructions, replies: [slow, fauxAssistantMessage("Done.")] },
			verifier(
				asked,
				() => judged(),
				() => "confirmed",
			),
		]);
		const raw = harness;
		const revision = Revision.key(changeset.revision);
		let other: Promise<Review> | undefined;
		const gated = new Proxy(raw, {
			get(target, property) {
				const value = Reflect.get(target, property, target);
				if (property !== "waitForTask") return typeof value === "function" ? value.bind(target) : value;
				return async (...args: Parameters<Harness["waitForTask"]>) => {
					const outcome = await target.waitForTask(...args);
					const waves = await waveTasks();
					const entry = (await target.snapshot(ReviewIndex, (await target.root(context)).id, context))?.reviews[
						revision
					];
					const lensTask =
						entry?.task === undefined ? undefined : await target.getTask(entry.task as TaskId, context);
					// Once this review's second wave and its lenses have settled, another review starts its final step first.
					if (
						other === undefined &&
						waves.length === 2 &&
						args[0] === waves[1] &&
						lensTask?.state.status === "terminal"
					) {
						other = reviewChangeset({ ...reviewOptions(), harness: raw, checkRun: undefined, checks: [] });
						await other;
					}
					return outcome;
				};
			},
		});
		const result = await reviewChangeset({ ...reviewOptions(), harness: gated, checkRun: undefined, checks: [] });
		expect(other).toBeDefined();
		const first = await other!;
		expect(asked.map((claims) => claims.length)).toEqual([1, 2]);
		expect(first.verdict.ran?.find((check) => check.name === "verifier")?.status).toBe("ran");
		expect(result.verdict.ran?.find((check) => check.name === "verifier")?.status).toBe("ran");
	});

	it("starts no final verification that reuses a wave another review's final verification retired", async () => {
		const asked: string[][] = [];
		fastThenSlow(asked);
		await review();
		const root = await harness.root(context);
		const revision = Revision.key(changeset.revision);
		const entry = (await harness.snapshot(ReviewIndex, root.id, context))!.reviews[revision]!;
		const final = (await harness.getTask(entry.verification!.task as TaskId, context))!
			.input as unknown as VerificationInput;
		expect(Object.keys(final.reused ?? {})).toHaveLength(1);
		await root.commit(async (tx) => {
			delete (await tx.doc(ReviewIndex, root.id)).reviews[revision]!.verification;
		}, context);
		// Another review formed the same claim's candidate differently, so its final task clears the claim and retires the wave.
		const other = {
			...final,
			reused: undefined,
			candidates: final.candidates.map((candidate) => ({
				...candidate,
				budget: { ...candidate.budget, tools: candidate.budget.tools + 1 },
			})),
		};
		expect(await startVerification(harness, other, entry.lenses, false, context)).toBeDefined();
		expect(await startVerification(harness, final, entry.lenses, false, context)).toBeUndefined();
	});

	it("replaces the entry a review with no lens to run read, and stands down once another review has added to it", async () => {
		fastThenSlow([]);
		await review();
		const root = await harness.root(context);
		const revision = Revision.key(changeset.revision);
		const entry = (await harness.snapshot(ReviewIndex, root.id, context))!.reviews[revision]!;
		const { reused: _, ...input } = (await harness.getTask(entry.verification!.task as TaskId, context))!
			.input as unknown as VerificationInput;
		const started = (read: typeof entry) =>
			startVerification(harness, input, [], false, context, undefined, undefined, new Set(), undefined, read);
		const { verification: __, ...before } = entry;

		expect(await started(before)).toBeUndefined();
		expect((await harness.snapshot(ReviewIndex, root.id, context))!.reviews[revision]).toEqual(entry);
		expect(await started(entry)).toBeDefined();
		await root.commit(async (tx) => {
			delete (await tx.doc(ReviewIndex, root.id)).reviews[revision];
		}, context);
		expect(await started(entry)).toBeDefined();
	});

	it("records no verdict for a review whose reused wave another review's final verification retired", async () => {
		const asked: string[][] = [];
		fastThenSlow(asked);
		const root = await harness.root(context);
		const revision = Revision.key(changeset.revision);
		let other: number | undefined;
		const snapshot = harness.snapshot.bind(harness);
		harness.snapshot = (async (...args: Parameters<typeof snapshot>) => {
			// The reruns read opens this review's final verification, after it chose to reuse the wave.
			if (
				other === undefined &&
				Object.is(args[0], ProbeReruns) &&
				new Error().stack?.includes("startVerification")
			) {
				other = -1;
				const entry = (await snapshot(ReviewIndex, root.id, context))!.reviews[revision]!;
				const [wave] = (await snapshot(VerificationWavesDocument, root.id, context))!.reviews[revision]!.waves;
				const input = (await harness.getTask(wave!.task as TaskId, context))!.input as unknown as VerificationInput;
				// Another review sharing the lens task forms the claim's candidate differently, and its final task retires the wave.
				other = await startVerification(
					harness,
					{
						...input,
						candidates: input.candidates.map((candidate) => ({
							...candidate,
							budget: { ...candidate.budget, tools: candidate.budget.tools + 1 },
						})),
					},
					entry.lenses,
					false,
					context,
				);
			}
			return snapshot(...args);
		}) as typeof harness.snapshot;
		const outcome = await review().then(
			() => undefined,
			(error: unknown) => error,
		);
		expect(other).toBeGreaterThan(0);
		const entry = (await snapshot(ReviewIndex, root.id, context))!.reviews[revision]!;
		expect(entry.verification?.task).toBe(other);
		expect(entry.adjudication).toBeUndefined();
		expect(outcome).toMatchObject({ code: "superseded" });
	});

	it("leaves a wave still pending when the final verification starts no authority to verify", async () => {
		const asked: string[][] = [];
		fastThenSlow(asked);
		await review();
		const root = await harness.root(context);
		const revision = Revision.key(changeset.revision);
		const entry = (await harness.snapshot(ReviewIndex, root.id, context))!.reviews[revision]!;
		const final = (await harness.getTask(entry.verification!.task as TaskId, context))!
			.input as unknown as VerificationInput;
		await root.commit(async (tx) => {
			delete (await tx.doc(ReviewIndex, root.id)).reviews[revision]!.verification;
		}, context);
		// Another review's watcher started this wave just before the final verification; it has not run yet.
		const late = await startWave(harness, { ...final, version: "late" }, entry.task!, context);
		expect(late).toBeDefined();
		await startVerification(harness, { ...final, reused: undefined }, entry.lenses, false, context);
		expect((await harness.waitForTask(late!, context)).state.outcome).toEqual({ status: "completed", result: {} });
	});

	it("unlocks no provider for a wave it does not start", async () => {
		const asked: string[][] = [];
		fastThenSlow(asked);
		await review();
		const root = await harness.root(context);
		const revision = Revision.key(changeset.revision);
		const entry = (await harness.snapshot(ReviewIndex, root.id, context))!.reviews[revision]!;
		const final = (await harness.getTask(entry.verification!.task as TaskId, context))!
			.input as unknown as VerificationInput;
		const unlocked: (readonly string[])[] = [];
		const unlock = async (providers: readonly string[]) => {
			unlocked.push(providers);
		};
		// The final verification owns the revision.
		expect(await startWave(harness, { ...final, reused: undefined }, entry.task!, context, unlock)).toBeUndefined();
		await root.commit(async (tx) => {
			delete (await tx.doc(ReviewIndex, root.id)).reviews[revision]!.verification;
		}, context);
		// A wave already stands for the only candidate.
		expect(await startWave(harness, { ...final, reused: undefined }, entry.task!, context, unlock)).toBeUndefined();
		expect(unlocked).toEqual([]);
		// A fresh candidate starts a wave, and only then is its route unlocked.
		expect(
			await startWave(harness, { ...final, reused: undefined, version: "fresh" }, entry.task!, context, unlock),
		).toBeDefined();
		expect(unlocked).toEqual([
			final.candidates.flatMap((candidate) => candidate.route.map(({ provider }) => provider)),
		]);
	});

	it("starts no wave beside a running one, even for a candidate no wave holds", async () => {
		const asked: string[][] = [];
		fastThenSlow(asked);
		await review();
		const root = await harness.root(context);
		const entry = (await harness.snapshot(ReviewIndex, root.id, context))!.reviews[Revision.key(changeset.revision)]!;
		const final = (await harness.getTask(entry.verification!.task as TaskId, context))!
			.input as unknown as VerificationInput;
		const candidate = final.candidates[0]!;
		// No wave starts once a final verification owns the revision.
		expect(
			await startWave(harness, { ...final, version: "late", candidates: [candidate] }, entry.task!, context),
		).toBeUndefined();
		await root.commit(async (tx) => {
			delete (await tx.doc(ReviewIndex, root.id)).reviews[Revision.key(changeset.revision)]!.verification;
		}, context);
		// A finished wave before the unfinished one, so only the latest wave decides.
		const earlier = await startWave(
			harness,
			{ ...final, version: "earlier", candidates: [candidate] },
			entry.task!,
			context,
		);
		await harness.waitForTask(earlier!, context);
		// A task created in a commit stays pending until the scheduler resumes, so the first wave is still unfinished.
		const first = await startWave(
			harness,
			{ ...final, version: "held", candidates: [candidate] },
			entry.task!,
			context,
		);
		expect(first).toBeDefined();
		// Another claim, so no wave holds the candidate, and only the unfinished wave can refuse it.
		const other = {
			...candidate,
			key: "other",
			state: {
				...candidate.state,
				claims: candidate.state.claims.map((claim) => ({ ...claim, id: "f".repeat(16) })),
			},
		};
		expect(
			await startWave(harness, { ...final, version: "held", candidates: [other] }, entry.task!, context),
		).toBeUndefined();
		await harness.waitForTask(first!, context);
		expect(
			await startWave(harness, { ...final, version: "held", candidates: [other] }, entry.task!, context),
		).toBeDefined();
	});

	// Codex's adversarial review at 6a84c118: a wave stood under the verifier's version alone, so a release that changed the
	// verifier's text, its injection policy here, reused a wave judged under the old text.
	describe("a wave's version", () => {
		const dropFinal = async () => {
			const root = await harness.root(context);
			await root.commit(async (tx) => {
				delete (await tx.doc(ReviewIndex, root.id)).reviews[Revision.key(changeset.revision)]!.verification;
			}, context);
		};

		it("stands while the verifier's text is unchanged", async () => {
			const asked: string[][] = [];
			fastThenSlow(asked);
			await review();
			await dropFinal();
			await review();
			expect(asked).toHaveLength(1);
		});

		it("stands no longer once the verifier's text changes under the same version", async () => {
			const asked: string[][] = [];
			fastThenSlow(asked);
			await review();
			await dropFinal();
			policy.override = "A changed injection policy.";
			await review();
			expect(asked).toHaveLength(2);
		});

		it("stands no longer for a wave an older Melian recorded under the verifier's version alone", async () => {
			const asked: string[][] = [];
			fastThenSlow(asked);
			await review();
			const root = await harness.root(context);
			const revision = Revision.key(changeset.revision);
			await root.commit(async (tx) => {
				delete (await tx.doc(ReviewIndex, root.id)).reviews[revision]!.verification;
				for (const wave of (await tx.doc(VerificationWavesDocument, root.id)).reviews[revision]!.waves)
					wave.version = verifierVersion;
			}, context);
			await review();
			expect(asked).toHaveLength(2);
		});

		it("hashes every input of the final verification key that no candidate's key or the revision covers", async () => {
			const asked: string[][] = [];
			fastThenSlow(asked);
			await review();
			const root = await harness.root(context);
			const entry = (await harness.snapshot(ReviewIndex, root.id, context))!.reviews[
				Revision.key(changeset.revision)
			]!;
			const final = (await harness.getTask(entry.verification!.task as TaskId, context))!
				.input as unknown as VerificationInput;
			const { candidates: _, revision: __, ...rest } = verificationRequest(final).request as Record<string, unknown>;
			expect(waveIdentity(final.version)).toEqual(requestJson(rest));
		});
	});
});
