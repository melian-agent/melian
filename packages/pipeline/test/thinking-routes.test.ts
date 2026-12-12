import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	Changeset,
	type Decider,
	defaultConfig,
	Lens,
	type MelianConfig,
	ReviewPlan,
	Revision,
} from "@melian-agent/core";
import { FallbackDecider } from "@melian-agent/decisions";
import { expect, it } from "vitest";
import { decisionExtension } from "../src/decisions.ts";
import { type ConversationId, backgroundContext as context, createMemoryStorage, openHarness } from "../src/harness.ts";
import { planInputs, RouteTextModel } from "../src/models.ts";
import { createReviewRegistry, openReviewHarness, reviewChangeset } from "../src/review.ts";
import { ReviewIndex } from "../src/review-index.ts";
import { RoundsDocument } from "../src/rounds.ts";
import { summarizeReview } from "../src/summarize.ts";
import { TelemetryReader } from "../src/telemetry.ts";
import {
	createFakeModels,
	fauxAssistantMessage,
	fauxToolCall,
	scriptVerifier,
	systemPromptOf,
} from "../src/testing.ts";
import { TokenUsage } from "../src/token-usage.ts";
import { crashFinding, crashRepository } from "./fixtures/review-scenario.ts";

const fixture = new URL("./fixtures/thinking-main/", import.meta.url);

it.each([false, true])("sends every path's tier thinking to the provider (configured=%s)", async (configured) => {
	const repo = crashRepository();
	const directory = realpathSync(mkdtempSync(join(tmpdir(), "melian-thinking-")));
	const fake = createFakeModels({
		models: ["finder", "unavailable", "judge-unavailable", "judge", "summary", "triage"].map((id) => ({ id })),
	});
	let compactions = 0;
	const received: { model: string; body: object }[] = [];
	fake.provider.setResponses(
		Array.from({ length: 40 }, () => async (request, options, _state, model) => {
			const body = options?.reasoning === undefined ? {} : { reasoning: { effort: options.reasoning } };
			received.push({ model: model.id, body });
			await options?.onPayload?.(body, model);
			const prompt = systemPromptOf(request.messages);
			if (options?.cacheRetention === "none") {
				compactions++;
				return fauxAssistantMessage("Compacted review.");
			}
			if (model.id === "triage") {
				expect(prompt).toContain("You answer typed questions");
				return fauxAssistantMessage(
					fauxToolCall("answer", {
						answers: [{ question: "correctness", probabilities: [{ option: "careful", probability: 1 }] }],
					}),
					{ stopReason: "toolUse" },
				);
			}
			if (model.id.endsWith("unavailable"))
				return fauxAssistantMessage("", { stopReason: "error", errorMessage: "Rate limit exceeded" });
			if (model.id === "finder") {
				expect(prompt).toContain("correctness reviewer");
				return request.messages.some((message) => message.role === "toolResult")
					? fauxAssistantMessage("Done.")
					: fauxAssistantMessage(fauxToolCall("report_finding", crashFinding), { stopReason: "toolUse" });
			}
			if (model.id === "judge") return scriptVerifier(request.messages);
			expect(model.id).toBe("summary");
			expect(prompt).toContain("You write Melian's walkthrough");
			return fauxAssistantMessage(
				fauxToolCall("record_walkthrough", {
					summary: "Changes manager lookup.",
					files: [{ path: "src/user.ts", summary: "Removes the optional chain." }],
				}),
				{ stopReason: "toolUse" },
			);
		}),
	);
	const thinking = configured ? ("medium" as const) : undefined;
	const text = (await RouteTextModel.create(fake.review, [fake.ref("triage")], thinking))!;
	const decider = new FallbackDecider(text);
	const storage = createMemoryStorage();
	const opened = await openReviewHarness(storage, fake.review, { decider, retry: false });
	try {
		const changeset = await Changeset.resolve(repo, "main...feature");
		const config: MelianConfig = {
			...defaultConfig,
			tiers: { full: ["lens.correctness"] },
			models: {
				heavy: {
					model: "faux/unavailable",
					fallbacks: ["faux/finder"],
					...(configured ? { thinking: "high" as const } : {}),
				},
				verifier: {
					model: "faux/judge-unavailable",
					fallbacks: ["faux/judge"],
					...(configured ? { thinking: "low" as const } : {}),
				},
				light: { model: "faux/summary", ...(configured ? { thinking: "minimal" as const } : {}) },
			},
		};
		const options = {
			harness: opened,
			changeset,
			config,
			lenses: await Lens.builtins(),
			standards: [],
			models: fake.review,
			checks: [],
			decider,
			origin: {
				kind: "pull-request" as const,
				repository: { owner: "melian-agent", name: "example" },
				pullRequest: 7,
				base: changeset.revision.base,
				head: changeset.revision.head,
			},
		};
		await reviewChangeset(options);
		await summarizeReview({ ...options, harness: opened.harness });
		const beforeCompaction = [...received];
		const telemetry = await TelemetryReader.open(storage).read(Revision.key(changeset.revision));
		const conversation = telemetry.stages.find((stage) => stage.name === "melian.lens")!.conversation!;
		const child = (await opened.harness.conversation(conversation as ConversationId, context))!;
		await (
			await child.submit(
				{ type: "input", content: `Additional context ${"x".repeat(100_000)}`, requestId: "compaction-test" },
				context,
			)
		).wait(context);
		await opened.harness.waitForTask(await child.compact(undefined, context), context);
		expect(compactions).toBe(1);
		expect(received.at(-1)).toEqual({ model: "finder", body: configured ? { reasoning: { effort: "high" } } : {} });
		expect(new Set(beforeCompaction.map(({ model }) => model))).toEqual(
			new Set(["triage", "unavailable", "finder", "judge-unavailable", "judge", "summary"]),
		);
		if (!configured)
			expect(beforeCompaction).toEqual(JSON.parse(readFileSync(new URL("bodies.json", fixture), "utf8")));
		else {
			const levels: Record<string, string> = {
				triage: "medium",
				unavailable: "high",
				finder: "high",
				"judge-unavailable": "low",
				judge: "low",
				summary: "minimal",
			};
			expect(beforeCompaction).toEqual(
				beforeCompaction.map(({ model }) => ({ model, body: { reasoning: { effort: levels[model] } } })),
			);
			for (const stage of telemetry.stages)
				for (const request of stage.usage?.requests ?? [])
					expect(request.reasoning.requested).toBe(levels[request.model.split("/")[1]!]);
		}
		const count = received.length;
		await reviewChangeset(options);
		expect(received).toHaveLength(count);
	} finally {
		await opened.close();
		rmSync(repo, { recursive: true, force: true });
		rmSync(directory, { recursive: true, force: true });
	}
});

it("changes the lens attachment when only thinking changes", async () => {
	const repo = crashRepository();
	const fake = createFakeModels();
	const levels: unknown[] = [];
	fake.provider.setResponses(
		Array.from({ length: 4 }, () => (_request, options) => {
			levels.push(options?.reasoning);
			return fauxAssistantMessage("Done.");
		}),
	);
	const opened = await openReviewHarness(createMemoryStorage(), fake.review, { retry: false });
	try {
		const changeset = await Changeset.resolve(repo, "main...feature");
		const common = {
			harness: opened,
			changeset,
			lenses: await Lens.builtins(),
			standards: [],
			models: fake.review,
			checks: [],
		};
		const run = (thinking: "high" | "low" | "off" | undefined) =>
			reviewChangeset({
				...common,
				config: {
					...defaultConfig,
					tiers: { full: ["lens.correctness"] },
					models: { heavy: { model: "faux/faux-1", ...(thinking === undefined ? {} : { thinking }) } },
				},
			});
		const root = await opened.harness.root(context);
		const task = async () =>
			(await opened.harness.snapshot(ReviewIndex, root.id, context))!.reviews[Revision.key(changeset.revision)]!
				.task;
		await run(undefined);
		const unset = await task();
		await run("high");
		const high = await task();
		expect(high).not.toBe(unset);
		await run("high");
		expect(await task()).toBe(high);
		await run("low");
		expect(await task()).not.toBe(high);
		await run("off");
		expect(await task()).not.toBe(high);
		expect(levels).toEqual([undefined, "high", "low", undefined]);
	} finally {
		await opened.close();
		rmSync(repo, { recursive: true, force: true });
	}
});

it.each(["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const)(
	"sets direct triage thinking=%s and gives it a distinct identity",
	async (thinking) => {
		const fake = createFakeModels();
		const bodies: unknown[] = [];
		fake.provider.setResponses([
			(_request, options) => {
				const body = options?.reasoning === undefined ? {} : { reasoning: { effort: options.reasoning } };
				bodies.push(body);
				return fauxAssistantMessage(fauxToolCall("answer", { ok: true }), { stopReason: "toolUse" });
			},
		]);
		const model = (await RouteTextModel.create(fake.review, [fake.ref()], thinking))!;
		const unset = (await RouteTextModel.create(fake.review, [fake.ref()]))!;
		expect(model.name).not.toBe(unset.name);
		const observe = new TokenUsage();
		await model.answer(
			{
				system: "Triage",
				prompt: "Choose",
				tool: { name: "answer", description: "Answer", parameters: { type: "object" } },
			},
			undefined,
			(name, usage, reasoning) => observe.add(name, usage, reasoning),
		);
		expect(bodies).toEqual([thinking === "off" ? {} : { reasoning: { effort: thinking } }]);
		expect(observe.toJSON().requests![0]!.reasoning.requested).toBe(thinking);
	},
);

it("changes verifier identity without rerunning its cached finder", async () => {
	const repo = crashRepository();
	const fake = createFakeModels({ models: [{ id: "finder" }, { id: "judge" }] });
	const received: { model: string; thinking: unknown }[] = [];
	fake.provider.setResponses(
		Array.from({ length: 12 }, () => (request, options, _state, model) => {
			received.push({ model: model.id, thinking: options?.reasoning });
			if (model.id === "judge") return scriptVerifier(request.messages);
			expect(model.id).toBe("finder");
			return request.messages.some((message) => message.role === "toolResult")
				? fauxAssistantMessage("Done.")
				: fauxAssistantMessage(fauxToolCall("report_finding", crashFinding), { stopReason: "toolUse" });
		}),
	);
	const opened = await openReviewHarness(createMemoryStorage(), fake.review, { retry: false });
	try {
		const changeset = await Changeset.resolve(repo, "main...feature");
		const common = {
			harness: opened,
			changeset,
			lenses: await Lens.builtins(),
			standards: [],
			models: fake.review,
			checks: [],
		};
		const run = (thinking: "high" | "low") =>
			reviewChangeset({
				...common,
				config: {
					...defaultConfig,
					tiers: { full: ["lens.correctness"] },
					models: { heavy: { model: "faux/finder" }, verifier: { model: "faux/judge", thinking } },
				},
			});
		const root = await opened.harness.root(context);
		const task = async () =>
			(await opened.harness.snapshot(ReviewIndex, root.id, context))!.reviews[Revision.key(changeset.revision)]!
				.verification!.task;
		await run("high");
		const high = await task();
		const firstRound = structuredClone((await opened.harness.snapshot(RoundsDocument, root.id, context))!);
		expect(firstRound.sequence).toBe(1);
		await run("high");
		expect(await task()).toBe(high);
		expect(await opened.harness.snapshot(RoundsDocument, root.id, context)).toEqual(firstRound);
		await run("low");
		expect(await task()).not.toBe(high);
		const nextRound = (await opened.harness.snapshot(RoundsDocument, root.id, context))!;
		expect(nextRound.sequence).toBe(2);
		expect(nextRound.current[Revision.key(changeset.revision)]).toBe("r2");
		expect(nextRound.items.r1).toEqual(firstRound.items.r1);
		expect(received.filter(({ model }) => model === "finder")).toHaveLength(2);
		expect(received.filter(({ model }) => model === "judge").map(({ thinking }) => thinking)).toEqual([
			"high",
			"high",
			"low",
			"low",
		]);
	} finally {
		await opened.close();
		rmSync(repo, { recursive: true, force: true });
	}
});

it("does not attach a triage decision made at another thinking level", async () => {
	const repo = crashRepository();
	const fake = createFakeModels();
	const triage: unknown[] = [];
	fake.provider.setResponses(
		Array.from({ length: 5 }, () => (request, options) => {
			if (!systemPromptOf(request.messages).includes("You answer typed questions"))
				return fauxAssistantMessage("Done.");
			triage.push(options?.reasoning);
			return fauxAssistantMessage(
				fauxToolCall("answer", {
					answers: [{ question: "correctness", probabilities: [{ option: "careful", probability: 1 }] }],
				}),
				{ stopReason: "toolUse" },
			);
		}),
	);
	const registry = createReviewRegistry();
	const harness = await openHarness(createMemoryStorage(), {
		models: fake.models,
		registry,
		settings: { retry: { enabled: false } },
	});
	try {
		const changeset = await Changeset.resolve(repo, "main...feature");
		const root = await harness.root(context);
		const roundTasks: number[][] = [];
		for (const thinking of ["high", "high", "low", "low"] as const) {
			const decider = new FallbackDecider((await RouteTextModel.create(fake.review, [fake.ref()], thinking))!);
			registry.install(decisionExtension(decider));
			await reviewChangeset({
				harness,
				changeset,
				decider,
				lenses: await Lens.builtins(),
				standards: [],
				models: fake.review,
				checks: [],
				config: {
					...defaultConfig,
					tiers: { full: ["lens.correctness"] },
					models: { heavy: { model: "faux/faux-1" } },
				},
			});
			const state = (await harness.snapshot(RoundsDocument, root.id, context))!;
			expect(state.sequence).toBe(thinking === "high" ? 1 : 2);
			expect(state.current[Revision.key(changeset.revision)]).toBe(thinking === "high" ? "r1" : "r2");
			roundTasks.push([...state.items[state.current[Revision.key(changeset.revision)]!]!.tasks]);
		}
		expect(roundTasks[0]).toHaveLength(1);
		expect(roundTasks[1]).toEqual(roundTasks[0]);
		expect(roundTasks[2]).toHaveLength(1);
		expect(roundTasks[2]).not.toEqual(roundTasks[0]);
		expect(roundTasks[3]).toEqual(roundTasks[2]);
		expect(triage).toEqual(["high", "low"]);
	} finally {
		await harness.close(context);
		rmSync(repo, { recursive: true, force: true });
	}
});

it.each(["fallback", "accept"])(
	"runs a verifier %s at verifier thinking rather than finder thinking",
	async (route) => {
		const repo = crashRepository();
		const fake = createFakeModels({ models: [{ id: "faux-1" }, { id: "judge" }] });
		const models: string[] = [];
		const levels: unknown[] = [];
		fake.provider.setResponses(
			Array.from({ length: 6 }, () => (request, options, _state, model) => {
				models.push(model.id);
				levels.push(options?.reasoning);
				if (systemPromptOf(request.messages).includes("Melian adversarial verifier"))
					return scriptVerifier(request.messages);
				return request.messages.some((message) => message.role === "toolResult")
					? fauxAssistantMessage("Done.")
					: fauxAssistantMessage(fauxToolCall("report_finding", crashFinding), { stopReason: "toolUse" });
			}),
		);
		const opened = await openReviewHarness(createMemoryStorage(), fake.review, { retry: false });
		try {
			await reviewChangeset({
				harness: opened,
				changeset: await Changeset.resolve(repo, "main...feature"),
				lenses: await Lens.builtins(),
				standards: [],
				models: fake.review,
				checks: [],
				config: {
					...defaultConfig,
					tiers: { full: ["lens.correctness"] },
					models: {
						heavy: { model: "faux/faux-1", thinking: "high" },
						verifier: { thinking: "low", ...(route === "accept" ? { accept: ["faux/judge"] } : {}) },
					},
				},
			});
			expect(levels).toEqual(["high", "high", "low", "low"]);
			expect(models).toEqual([
				"faux-1",
				"faux-1",
				...(route === "accept" ? ["judge", "judge"] : ["faux-1", "faux-1"]),
			]);
		} finally {
			await opened.close();
			rmSync(repo, { recursive: true, force: true });
		}
	},
);

it("includes the escalation tier's thinking in lens attachment", async () => {
	const repo = crashRepository();
	const fake = createFakeModels({ models: [{ id: "quick" }, { id: "careful" }] });
	const received: unknown[] = [];
	fake.provider.setResponses(
		Array.from({ length: 10 }, () => (request, options, _state, model) => {
			received.push(options?.reasoning);
			if (systemPromptOf(request.messages).includes("Melian adversarial verifier"))
				return scriptVerifier(request.messages);
			return model.id === "quick" && !request.messages.some((message) => message.role === "toolResult")
				? fauxAssistantMessage(fauxToolCall("report_finding", crashFinding), { stopReason: "toolUse" })
				: fauxAssistantMessage("Done.");
		}),
	);
	const decider: Decider = {
		name: "quick",
		calibrated: true,
		decide: async () => ({ answers: [{ question: "correctness", distribution: { quick: 1 } }] }),
	};
	const opened = await openReviewHarness(createMemoryStorage(), fake.review, { retry: false, decider });
	try {
		const template = (await Lens.builtins()).find((lens) => lens.name === "correctness")!;
		const lens = Lens.from({
			...template.toJSON(),
			levels: {
				quick: { ...template.levels.careful, tier: "medium", verify: false },
				careful: { ...template.levels.careful, verify: false },
			},
		});
		const changeset = await Changeset.resolve(repo, "main...feature");
		const run = (thinking: "high" | "low") =>
			reviewChangeset({
				harness: opened,
				changeset,
				decider,
				lenses: [lens],
				standards: [],
				models: fake.review,
				checks: [],
				config: {
					...defaultConfig,
					tiers: { full: ["lens.correctness"] },
					models: {
						verifier: { model: "faux/careful", thinking: "medium" },
						medium: { model: "faux/quick", thinking: "minimal" },
						heavy: { model: "faux/careful", thinking },
					},
				},
			});
		const root = await opened.harness.root(context);
		await run("high");
		const high = (await opened.harness.snapshot(ReviewIndex, root.id, context))!.reviews[
			Revision.key(changeset.revision)
		]!.task;
		await run("low");
		expect(
			(await opened.harness.snapshot(ReviewIndex, root.id, context))!.reviews[Revision.key(changeset.revision)]!
				.task,
		).not.toBe(high);
		expect(received).toEqual([
			"minimal",
			"minimal",
			"high",
			"medium",
			"medium",
			"minimal",
			"minimal",
			"low",
			"medium",
			"medium",
		]);
	} finally {
		await opened.close();
		rmSync(repo, { recursive: true, force: true });
	}
});

it("escalates a routed lens from quick to careful on its own route and thinking, not its tiers'", async () => {
	const repo = crashRepository();
	const fake = createFakeModels({ models: [{ id: "quick" }, { id: "careful" }, { id: "routed" }] });
	const lensRequests: { model: string; reasoning: unknown; level: string }[] = [];
	fake.provider.setResponses(
		Array.from({ length: 10 }, () => (request, options, _state, model) => {
			const prompt = systemPromptOf(request.messages);
			if (prompt.includes("Melian adversarial verifier")) return scriptVerifier(request.messages);
			// Only the escalated run's first input carries the quick run's finding.
			const level = JSON.stringify(request.messages.find((message) => message.role === "user")).includes(
				"null-dereference",
			)
				? "careful"
				: "quick";
			lensRequests.push({ model: model.id, reasoning: options?.reasoning, level });
			return lensRequests.length === 1
				? fauxAssistantMessage(fauxToolCall("report_finding", crashFinding), { stopReason: "toolUse" })
				: fauxAssistantMessage("Done.");
		}),
	);
	const decider: Decider = {
		name: "quick",
		calibrated: true,
		decide: async () => ({ answers: [{ question: "correctness", distribution: { quick: 1 } }] }),
	};
	const opened = await openReviewHarness(createMemoryStorage(), fake.review, { retry: false, decider });
	try {
		const template = (await Lens.builtins()).find((lens) => lens.name === "correctness")!;
		const lens = Lens.from({
			...template.toJSON(),
			levels: {
				quick: { ...template.levels.careful, tier: "medium", verify: false },
				careful: { ...template.levels.careful, verify: false },
			},
		});
		const route = { model: "faux/routed", thinking: "high" as const };
		const config: MelianConfig = {
			...defaultConfig,
			tiers: { full: ["lens.correctness"] },
			lenses: { correctness: { route } },
			models: {
				verifier: { model: "faux/careful" },
				medium: { model: "faux/quick", thinking: "minimal" },
				heavy: { model: "faux/careful", thinking: "low" },
			},
		};
		const { catalog, credentials } = await planInputs(fake.review);
		const plan = ReviewPlan.resolve({
			config,
			routes: {
				committed: config.models,
				overridden: {},
				lensTiers: {},
				retiered: {},
				lensRoutes: { correctness: route },
				lensRouteThinking: { correctness: "melian.yaml" },
			},
			catalog,
			credentials,
			lenses: [lens],
			checks: ["lens.correctness"],
		});
		const review = await reviewChangeset({
			harness: opened,
			changeset: await Changeset.resolve(repo, "main...feature"),
			decider,
			lenses: [lens],
			standards: [],
			models: fake.review,
			checks: [],
			config,
			plan,
		});
		expect(review.verdict.ran?.find(({ name }) => name === "lens.correctness")?.level).toBe("careful");
		expect(lensRequests).toEqual([
			{ model: "routed", reasoning: "high", level: "quick" },
			{ model: "routed", reasoning: "high", level: "quick" },
			{ model: "routed", reasoning: "high", level: "careful" },
		]);
	} finally {
		await opened.close();
		rmSync(repo, { recursive: true, force: true });
	}
});

it("keeps an empty legacy verifier route invalid when thinking is unset", async () => {
	const repo = crashRepository();
	const fake = createFakeModels();
	fake.provider.setResponses([
		fauxAssistantMessage(fauxToolCall("report_finding", crashFinding), { stopReason: "toolUse" }),
		fauxAssistantMessage("Done."),
	]);
	const opened = await openReviewHarness(createMemoryStorage(), fake.review, { retry: false });
	try {
		await expect(
			reviewChangeset({
				harness: opened,
				changeset: await Changeset.resolve(repo, "main...feature"),
				lenses: await Lens.builtins(),
				standards: [],
				models: fake.review,
				checks: [],
				config: {
					...defaultConfig,
					tiers: { full: ["lens.correctness"] },
					models: { heavy: { model: "faux/faux-1" }, verifier: {} },
				},
			}),
		).rejects.toMatchObject({ code: "noModelForTier" });
		expect(fake.provider.state.callCount).toBe(2);
	} finally {
		await opened.close();
		rmSync(repo, { recursive: true, force: true });
	}
});

it("asks a planned lens route's and verifier route's fallbacks at the levels their own entries name", async () => {
	const repo = crashRepository();
	const fake = createFakeModels({
		models: [{ id: "routed" }, { id: "spare" }, { id: "judge-unavailable" }, { id: "judge" }],
	});
	const asked = new Set<string>();
	let reported = false;
	fake.provider.setResponses(
		Array.from({ length: 12 }, () => (request, options, _state, model) => {
			asked.add(`${model.id} ${options?.reasoning}`);
			if (model.id === "routed" || model.id === "judge-unavailable")
				return fauxAssistantMessage("", { stopReason: "error", errorMessage: "Rate limit exceeded" });
			if (model.id === "judge") return scriptVerifier(request.messages);
			if (reported) return fauxAssistantMessage("Done.");
			reported = true;
			return fauxAssistantMessage(fauxToolCall("report_finding", crashFinding), { stopReason: "toolUse" });
		}),
	);
	const opened = await openReviewHarness(createMemoryStorage(), fake.review, { retry: false });
	try {
		const lens = (await Lens.builtins()).find((each) => each.name === "correctness")!;
		const route = {
			model: "faux/routed",
			thinking: "low" as const,
			fallbacks: [{ model: "faux/spare", thinking: "high" as const }],
		};
		const config: MelianConfig = {
			...defaultConfig,
			tiers: { full: ["lens.correctness"] },
			lenses: { correctness: { route } },
			models: {
				verifier: {
					model: "faux/judge-unavailable",
					thinking: "low",
					fallbacks: [{ model: "faux/judge", thinking: "medium" }],
				},
			},
		};
		const { catalog, credentials } = await planInputs(fake.review);
		const plan = ReviewPlan.resolve({
			config,
			routes: {
				committed: config.models,
				overridden: {},
				lensTiers: {},
				retiered: {},
				lensRoutes: { correctness: route },
				lensRouteThinking: { correctness: "melian.yaml" },
			},
			catalog,
			credentials,
			lenses: [lens],
			checks: ["lens.correctness"],
		});
		await reviewChangeset({
			harness: opened,
			changeset: await Changeset.resolve(repo, "main...feature"),
			lenses: [lens],
			standards: [],
			models: fake.review,
			checks: [],
			config,
			plan,
		});
		expect([...asked].sort()).toEqual(["judge medium", "judge-unavailable low", "routed low", "spare high"]);
	} finally {
		await opened.close();
		rmSync(repo, { recursive: true, force: true });
	}
});

it("asks a verifier that borrows a lens route with no plan at the verifier's level, never a lens fallback's own", async () => {
	const repo = crashRepository();
	const fake = createFakeModels({ models: [{ id: "routed" }, { id: "spare" }] });
	const asked = new Set<string>();
	let reported = false;
	fake.provider.setResponses(
		Array.from({ length: 12 }, () => (request, options, _state, model) => {
			const verifying = systemPromptOf(request.messages).includes("Melian adversarial verifier");
			asked.add(`${verifying ? "verifier" : "lens"} ${model.id} ${options?.reasoning}`);
			if (model.id === "routed")
				return fauxAssistantMessage("", { stopReason: "error", errorMessage: "Rate limit exceeded" });
			if (verifying) return scriptVerifier(request.messages);
			if (reported) return fauxAssistantMessage("Done.");
			reported = true;
			return fauxAssistantMessage(fauxToolCall("report_finding", crashFinding), { stopReason: "toolUse" });
		}),
	);
	const opened = await openReviewHarness(createMemoryStorage(), fake.review, { retry: false });
	try {
		await reviewChangeset({
			harness: opened,
			changeset: await Changeset.resolve(repo, "main...feature"),
			lenses: await Lens.builtins(),
			standards: [],
			models: fake.review,
			checks: [],
			config: {
				...defaultConfig,
				tiers: { full: ["lens.correctness"] },
				models: {
					heavy: { model: "faux/routed", thinking: "low", fallbacks: [{ model: "faux/spare", thinking: "high" }] },
					verifier: { thinking: "medium" },
				},
			},
		});
		expect([...asked].sort()).toEqual([
			"lens routed low",
			"lens spare high",
			"verifier routed medium",
			"verifier spare medium",
		]);
	} finally {
		await opened.close();
		rmSync(repo, { recursive: true, force: true });
	}
});

it("asks a fallback promoted past a first model no credential reaches at its own level, and a later bare one at the route's", async () => {
	const repo = crashRepository();
	const fake = createFakeModels({
		models: [{ id: "spare" }, { id: "third" }, { id: "judge-spare" }, { id: "judge" }],
	});
	const asked = new Set<string>();
	let reported = false;
	fake.provider.setResponses(
		Array.from({ length: 12 }, () => (request, options, _state, model) => {
			asked.add(`${model.id} ${options?.reasoning}`);
			if (model.id === "spare" || model.id === "judge-spare")
				return fauxAssistantMessage("", { stopReason: "error", errorMessage: "Rate limit exceeded" });
			if (model.id === "judge") return scriptVerifier(request.messages);
			if (reported) return fauxAssistantMessage("Done.");
			reported = true;
			return fauxAssistantMessage(fauxToolCall("report_finding", crashFinding), { stopReason: "toolUse" });
		}),
	);
	const opened = await openReviewHarness(createMemoryStorage(), fake.review, { retry: false });
	try {
		const lens = (await Lens.builtins()).find((each) => each.name === "correctness")!;
		const route = {
			model: "nowhere/first",
			thinking: "low" as const,
			fallbacks: [{ model: "faux/spare", thinking: "high" as const }, "faux/third"],
		};
		const config: MelianConfig = {
			...defaultConfig,
			tiers: { full: ["lens.correctness"] },
			lenses: { correctness: { route } },
			models: {
				verifier: {
					model: "nowhere/judge-first",
					thinking: "low",
					fallbacks: [{ model: "faux/judge-spare", thinking: "medium" }, "faux/judge"],
				},
			},
		};
		const { catalog, credentials } = await planInputs(fake.review);
		const plan = ReviewPlan.resolve({
			config,
			routes: {
				committed: config.models,
				overridden: {},
				lensTiers: {},
				retiered: {},
				lensRoutes: { correctness: route },
				lensRouteThinking: { correctness: "melian.yaml" },
			},
			catalog,
			credentials,
			lenses: [lens],
			checks: ["lens.correctness"],
		});
		await reviewChangeset({
			harness: opened,
			changeset: await Changeset.resolve(repo, "main...feature"),
			lenses: [lens],
			standards: [],
			models: fake.review,
			checks: [],
			config,
			plan,
		});
		expect([...asked].sort()).toEqual(["judge low", "judge-spare medium", "spare high", "third low"]);
	} finally {
		await opened.close();
		rmSync(repo, { recursive: true, force: true });
	}
});

it("asks a later bare fallback at the route's level, never a promoted fallback's, with no plan", async () => {
	const repo = crashRepository();
	const fake = createFakeModels({
		models: [{ id: "spare" }, { id: "third" }, { id: "judge-spare" }, { id: "judge" }],
	});
	const asked = new Set<string>();
	let reported = false;
	fake.provider.setResponses(
		Array.from({ length: 12 }, () => (request, options, _state, model) => {
			asked.add(`${model.id} ${options?.reasoning}`);
			if (model.id === "spare" || model.id === "judge-spare")
				return fauxAssistantMessage("", { stopReason: "error", errorMessage: "Rate limit exceeded" });
			if (model.id === "judge") return scriptVerifier(request.messages);
			if (reported) return fauxAssistantMessage("Done.");
			reported = true;
			return fauxAssistantMessage(fauxToolCall("report_finding", crashFinding), { stopReason: "toolUse" });
		}),
	);
	const opened = await openReviewHarness(createMemoryStorage(), fake.review, { retry: false });
	try {
		const lens = (await Lens.builtins()).find((each) => each.name === "correctness")!;
		await reviewChangeset({
			harness: opened,
			changeset: await Changeset.resolve(repo, "main...feature"),
			lenses: [lens],
			standards: [],
			models: fake.review,
			checks: [],
			config: {
				...defaultConfig,
				tiers: { full: ["lens.correctness"] },
				lenses: {
					correctness: {
						route: {
							model: "nowhere/first",
							thinking: "minimal",
							fallbacks: [{ model: "faux/spare", thinking: "high" }, "faux/third"],
						},
					},
				},
				models: {
					verifier: {
						model: "nowhere/judge-first",
						thinking: "low",
						fallbacks: [{ model: "faux/judge-spare", thinking: "medium" }, "faux/judge"],
					},
				},
			},
		});
		expect([...asked].sort()).toEqual(["judge low", "judge-spare medium", "spare high", "third minimal"]);
	} finally {
		await opened.close();
		rmSync(repo, { recursive: true, force: true });
	}
});

it("asks a planned verifier's bare model at the route's level when the finder's own model moves a promoted fallback behind it", async () => {
	const repo = crashRepository();
	const fake = createFakeModels({ models: [{ id: "finder" }, { id: "judge" }] });
	const asked: string[] = [];
	let reported = false;
	fake.provider.setResponses(
		Array.from({ length: 12 }, () => (request, options, _state, model) => {
			asked.push(`${model.id} ${options?.reasoning}`);
			if (model.id === "judge") return scriptVerifier(request.messages);
			if (reported) return fauxAssistantMessage("Done.");
			reported = true;
			return fauxAssistantMessage(fauxToolCall("report_finding", crashFinding), { stopReason: "toolUse" });
		}),
	);
	const opened = await openReviewHarness(createMemoryStorage(), fake.review, { retry: false });
	try {
		const lens = (await Lens.builtins()).find((each) => each.name === "correctness")!;
		const route = { model: "faux/finder" };
		const config: MelianConfig = {
			...defaultConfig,
			tiers: { full: ["lens.correctness"] },
			lenses: { correctness: { route } },
			models: {
				verifier: {
					model: "nowhere/judge-first",
					thinking: "low",
					fallbacks: [{ model: "faux/finder", thinking: "medium" }, "faux/judge"],
				},
			},
		};
		const { catalog, credentials } = await planInputs(fake.review);
		const plan = ReviewPlan.resolve({
			config,
			routes: {
				committed: config.models,
				overridden: {},
				lensTiers: {},
				retiered: {},
				lensRoutes: { correctness: route },
				lensRouteThinking: {},
			},
			catalog,
			credentials,
			lenses: [lens],
			checks: ["lens.correctness"],
		});
		expect(plan.verifierRoute("faux/finder").map(({ model }) => model)).toEqual(["faux/judge", "faux/finder"]);
		await reviewChangeset({
			harness: opened,
			changeset: await Changeset.resolve(repo, "main...feature"),
			lenses: [lens],
			standards: [],
			models: fake.review,
			checks: [],
			config,
			plan,
		});
		expect(asked.filter((each) => each.startsWith("judge"))).not.toEqual([]);
		expect(new Set(asked.filter((each) => each.startsWith("judge")))).toEqual(new Set(["judge low"]));
	} finally {
		await opened.close();
		rmSync(repo, { recursive: true, force: true });
	}
});

it("refuses a review whose planned lens route names a level and no model, saying what to set", async () => {
	const repo = crashRepository();
	const fake = createFakeModels();
	const opened = await openReviewHarness(createMemoryStorage(), fake.review, { retry: false });
	try {
		const lens = (await Lens.builtins()).find((each) => each.name === "correctness")!;
		const route = { thinking: "high" as const };
		const config: MelianConfig = {
			...defaultConfig,
			tiers: { full: ["lens.correctness"] },
			lenses: { correctness: { route } },
		};
		const { catalog, credentials } = await planInputs(fake.review);
		const plan = ReviewPlan.resolve({
			config,
			routes: {
				committed: config.models,
				overridden: {},
				lensTiers: {},
				retiered: {},
				lensRoutes: { correctness: route },
				lensRouteThinking: { correctness: "melian.yaml" },
			},
			catalog,
			credentials,
			lenses: [lens],
			checks: ["lens.correctness"],
		});
		await expect(
			reviewChangeset({
				harness: opened,
				changeset: await Changeset.resolve(repo, "main...feature"),
				lenses: [lens],
				standards: [],
				models: fake.review,
				checks: [],
				config,
				plan,
			}),
		).rejects.toThrow(
			"careful runs on heavy, and no model is configured for lenses.correctness.route; set lenses.correctness.route.model in melian.yaml",
		);
		expect(fake.provider.state.callCount).toBe(0);
	} finally {
		await opened.close();
		rmSync(repo, { recursive: true, force: true });
	}
});

it.each([true, false])(
	"asks an accept-only route's fallback at its own level, with a plan and without (planned=%s)",
	async (withPlan) => {
		const repo = crashRepository();
		const fake = createFakeModels({ models: [{ id: "first" }, { id: "spare" }, { id: "judge" }] });
		const asked = new Set<string>();
		let reported = false;
		fake.provider.setResponses(
			Array.from({ length: 12 }, () => (request, options, _state, model) => {
				asked.add(`${model.id} ${options?.reasoning}`);
				if (model.id === "first")
					return fauxAssistantMessage("", { stopReason: "error", errorMessage: "Rate limit exceeded" });
				if (model.id === "judge") return scriptVerifier(request.messages);
				if (reported) return fauxAssistantMessage("Done.");
				reported = true;
				return fauxAssistantMessage(fauxToolCall("report_finding", crashFinding), { stopReason: "toolUse" });
			}),
		);
		const opened = await openReviewHarness(createMemoryStorage(), fake.review, { retry: false });
		try {
			const lens = (await Lens.builtins()).find((each) => each.name === "correctness")!;
			const route = {
				thinking: "low" as const,
				accept: ["faux/first", "faux/spare"],
				fallbacks: [{ model: "faux/spare", thinking: "high" as const }],
			};
			const config: MelianConfig = {
				...defaultConfig,
				tiers: { full: ["lens.correctness"] },
				models: { heavy: route, medium: route, light: route, verifier: { model: "faux/judge", thinking: "low" } },
			};
			const { catalog, credentials } = await planInputs(fake.review);
			const plan = ReviewPlan.resolve({
				config,
				routes: { committed: config.models, overridden: {}, lensTiers: {}, retiered: {} },
				catalog,
				credentials,
				lenses: [lens],
				checks: ["lens.correctness"],
			});
			await reviewChangeset({
				harness: opened,
				changeset: await Changeset.resolve(repo, "main...feature"),
				lenses: [lens],
				standards: [],
				models: fake.review,
				checks: [],
				config,
				...(withPlan ? { plan } : {}),
			});
			expect([...asked].sort()).toEqual(["first low", "judge low", "spare high"]);
		} finally {
			await opened.close();
			rmSync(repo, { recursive: true, force: true });
		}
	},
);
