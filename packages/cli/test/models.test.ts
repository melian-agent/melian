import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import {
	Changeset,
	type Decider,
	defaultConfig,
	Lens,
	type LoadedConfig,
	loadConfig,
	type MelianConfig,
	type NamedCredential,
	ReviewPlan,
	Revision,
	userFiles,
} from "@melian-agent/core";
import { buildGoldenRepository, loadGoldens } from "@melian-agent/evals";
import * as pipeline from "@melian-agent/pipeline";
import {
	createFakeModels,
	type FakeModels,
	fauxAssistantMessage,
	fauxToolCall,
	scriptConversations,
	scriptVerifier,
	systemPromptOf,
} from "@melian-agent/pipeline/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { count, crashFinding, crashRepository, readEvents } from "../../pipeline/test/fixtures/review-scenario.ts";
import { main } from "../src/main.ts";
import { decisionProviderRefusal, fallbackDecider, reviewModels, Triage } from "../src/models.ts";
import * as repository from "../src/repository.ts";

const models: MelianConfig["models"] = {
	light: { model: "anthropic/claude-sonnet-5-5" },
	heavy: { model: "anthropic/claude-opus-5-5", fallbacks: ["openai/gpt"] },
	verifier: { model: "openai/gpt-5.5" },
};
const routed: LoadedConfig = {
	config: { ...defaultConfig, models },
	sources: ["melian.yaml"],
	resolutionLayers: [],
	preferences: [],
	routes: { committed: models, overridden: {}, lensTiers: {}, retiered: {} },
};
const setup = { checks: ["lens.correctness"], credentials: [] };

it("uses the chosen fallback tier's thinking for triage", async () => {
	const fake = createFakeModels();
	const received: unknown[] = [];
	fake.provider.setResponses([
		(_request, options) => {
			received.push(options?.reasoning);
			return fauxAssistantMessage(
				fauxToolCall("answer", {
					answers: [{ question: "correctness", probabilities: [{ option: "careful", probability: 1 }] }],
				}),
				{ stopReason: "toolUse" },
			);
		},
	]);
	const chosen = await fallbackDecider(
		{ ...defaultConfig, models: { heavy: { model: "faux/faux-1", thinking: "high" } } },
		fake.review,
	);
	expect("decider" in chosen).toBe(true);
	if (!("decider" in chosen)) throw new Error(chosen.skipped);
	await chosen.decider.decide({
		questionSet: { name: "triage", version: "1" },
		state: "Change",
		questions: [{ id: "correctness", text: "How closely?", options: ["careful", "deep"] }],
	});
	expect(received).toEqual(["high"]);
});

it("sends effort high in the lens and triage requests of the committed routes", async () => {
	const root = fileURLToPath(new URL("../../..", import.meta.url));
	const committed = (await loadConfig(root, { kind: "worktree" }, ".")).config.models;
	expect(committed.heavy?.thinking).toBe("high");
	expect(committed.light?.thinking).toBe("high");
	// The design lens has its own route, on Codex's model and effort, so medium repeats light's Terra route at high.
	expect(committed.medium).toMatchObject({ model: "openai-codex/gpt-5.6-terra", thinking: "high" });
	expect(committed.light).toMatchObject({ model: "openai-codex/gpt-5.6-terra" });
	const config = {
		...defaultConfig,
		tiers: { full: ["lens.correctness"] },
		models: {
			light: { ...committed.light, model: "faux/faux-1", fallbacks: [], accept: undefined },
			medium: { model: "faux/faux-1" },
			heavy: { ...committed.heavy, model: "faux/faux-1", fallbacks: [], accept: undefined },
			verifier: { model: "faux/faux-1" },
		},
	};
	const fake = createFakeModels();
	fake.hearsUnread = () => true;
	fake.provider.setResponses(
		Array.from({ length: 12 }, () => async (request, options, _state, model) => {
			const prompt = systemPromptOf(request.messages);
			const role = prompt.includes("You answer typed questions")
				? "triage"
				: prompt.includes("correctness reviewer")
					? "lens"
					: "verifier";
			await options?.onPayload?.({ reasoning: { effort: options.reasoning ?? "none", role } }, model);
			if (role === "triage")
				return fauxAssistantMessage(
					fauxToolCall("answer", {
						answers: [{ question: "correctness", probabilities: [{ option: "careful", probability: 1 }] }],
					}),
					{ stopReason: "toolUse" },
				);
			if (role === "lens")
				return request.messages.some((message) => message.role === "toolResult")
					? fauxAssistantMessage("Done.")
					: fauxAssistantMessage(fauxToolCall("report_finding", crashFinding), { stopReason: "toolUse" });
			return scriptVerifier(request.messages);
		}),
	);
	const chosen = await fallbackDecider(config, fake.review);
	if (!("decider" in chosen)) throw new Error(chosen.skipped);
	const repo = crashRepository();
	const storage = pipeline.createMemoryStorage();
	const opened = await pipeline.openReviewHarness(storage, fake.review, { decider: chosen.decider, retry: false });
	try {
		const changeset = await Changeset.resolve(repo, "main...feature");
		await pipeline.reviewChangeset({
			harness: opened,
			changeset,
			config,
			lenses: await Lens.builtins(),
			standards: [],
			models: fake.review,
			checks: [],
			decider: chosen.decider,
			policy: { kind: "revision", commit: changeset.revision.base },
		});
		const telemetry = await pipeline.TelemetryReader.open(storage).read(Revision.key(changeset.revision));
		const efforts = (stage: string) =>
			telemetry.stages
				.find((row) => row.name === stage)!
				.usage!.requests!.map((request) => [request.reasoning.requested, request.reasoning.sent[0]]);
		expect(efforts("melian.triage")).toEqual([["high", { reasoning: { effort: "high", role: "triage" } }]]);
		expect(efforts("melian.lens").map(([requested]) => requested)).toEqual(["high", "high", "high"]);
		expect(efforts("melian.lens").map(([, sent]) => sent)).toEqual([
			{ reasoning: { effort: "high", role: "lens" } },
			{ reasoning: { effort: "high", role: "lens" } },
			{ reasoning: { effort: "high", role: "lens" } },
		]);
		const verifier = efforts("melian.verification.candidate");
		expect(verifier.length).toBeGreaterThan(0);
		expect(verifier.every(([requested]) => requested === "off")).toBe(true);
	} finally {
		await opened.close();
		rmSync(repo, { recursive: true, force: true });
	}
});

describe("--model", () => {
	it("routes every lens tier to the model named, over the routes melian.yaml sets and their fallbacks", async () => {
		const { plan } = await reviewModels({}, routed, [], { ...setup, model: "amazon-bedrock/claude-opus" });
		expect(plan.routes()).toMatchObject({
			light: { model: "amazon-bedrock/claude-opus", fallbacks: [] },
			medium: { model: "amazon-bedrock/claude-opus", fallbacks: [] },
			heavy: { model: "amazon-bedrock/claude-opus", fallbacks: [] },
		});
		expect(plan.tier("heavy").by).toBe("--model");
		expect(plan.tier("verifier").by).not.toBe("--model");
	});

	// Which credentials this machine holds decides where heavy lands, so the test asks only what the flag decides.
	it("leaves the routes to the plan when absent", async () => {
		const { plan } = await reviewModels({}, routed, [], setup);
		expect(plan.tier("heavy").wanted).toBe("anthropic/claude-opus-5-5");
		expect(plan.tier("heavy").by).not.toBe("--model");
	});
});

describe("a scripted review", () => {
	it("does not call the routes unknown because its stand-in catalogue holds only the fake model", async () => {
		const directory = mkdtempSync(join(tmpdir(), "melian-scripted-"));
		try {
			const script = join(directory, "script.json");
			writeFileSync(script, "{}");
			const { plan } = await reviewModels({ MELIAN_TEST_SCRIPT: script }, routed, [], setup);
			expect(plan.tier("heavy").unknown).toBeUndefined();
			expect(plan.warnings().filter((line) => line.includes("catalogue"))).toEqual([]);
		} finally {
			rmSync(directory, { recursive: true, force: true });
		}
	});
});

describe("userFiles", () => {
	it("keeps the user's own files in XDG_CONFIG_HOME/melian, or ~/.config/melian", () => {
		expect(userFiles({ XDG_CONFIG_HOME: "/xdg" })).toEqual({
			config: "/xdg/melian/config.yaml",
			secrets: "/xdg/melian/secrets.yaml",
		});
		expect(userFiles({}).config).toBe(join(homedir(), ".config", "melian", "config.yaml"));
	});
});

// A configuration as the loader returns it, every route committed.
function loadedOf(models: MelianConfig["models"]): LoadedConfig {
	return {
		config: { ...defaultConfig, models },
		sources: ["melian.yaml"],
		routes: { committed: models, overridden: {}, lensTiers: {}, retiered: {} },
		resolutionLayers: [],
		preferences: [],
	};
}

describe("reviewModels triage", () => {
	afterEach(() => vi.unstubAllEnvs());

	it("triages on the plan's routes, which --model rewrites", async () => {
		vi.stubEnv("PI_CODING_AGENT_DIR", "/nonexistent-melian-test");
		vi.stubEnv("ANTHROPIC_API_KEY", "test-key");

		const { models: collection, plan } = await reviewModels({}, loadedOf({}), [], {
			...setup,
			model: "anthropic/claude-sonnet-4-5",
		});
		const triage = await fallbackDecider({ ...defaultConfig, models: plan.routes() }, collection);

		expect(triage).toMatchObject({ model: "anthropic/claude-sonnet-4-5" });
	});
});

describe("decisionProviderRefusal", () => {
	it("prints the provider's control characters as visible text", () => {
		const config = {
			...defaultConfig,
			decisions: { ...defaultConfig.decisions, provider: "evil\u001b[31m\nforged" },
		};

		const refusal = decisionProviderRefusal(config);

		expect(refusal).toContain("decisions.provider to evil\\u001b[31m\\u000aforged,");
		expect(refusal).not.toMatch(/[\u001b\n]/);
	});
});

describe("the triage model", () => {
	const fake = createFakeModels({ models: [{ id: "light" }, { id: "medium" }, { id: "heavy" }] });
	const route = (id: string) => ({ model: `${fake.ref(id).provider}/${id}` });
	const choose = (models: MelianConfig["models"]) => fallbackDecider({ ...defaultConfig, models }, fake.review);

	it("triages on the cheapest routed tier with credentials, passing over unrouted and uncredentialed ones", async () => {
		const model = (id: string) => `${fake.ref(id).provider}/${id}`;
		const all = { light: route("light"), medium: route("medium"), heavy: route("heavy") };
		expect(await choose(all)).toMatchObject({ model: model("light") });
		expect(await choose({ medium: route("medium"), heavy: route("heavy") })).toMatchObject({
			model: model("medium"),
		});
		// A model the collection does not know is passed over, as one it knows without credentials is.
		expect(await choose({ light: { model: "nowhere/light" }, heavy: route("heavy") })).toMatchObject({
			model: model("heavy"),
		});
		const locked = fake.withoutCredentials("locked-light");
		expect(
			await choose({ light: { model: `${locked.provider}/${locked.modelId}` }, heavy: route("heavy") }),
		).toMatchObject({
			model: model("heavy"),
		});
	});

	it("passes over a tier whose route cannot be read, rather than stop the review", async () => {
		const chosen = await choose({ light: { model: "claude-haiku" }, medium: route("medium") });
		expect(chosen).toMatchObject({ model: `${fake.ref("medium").provider}/medium` });
	});

	it("passes over a tier whose provider has no named credential when Pi's store is corrupt, for one that has", async () => {
		const dir = mkdtempSync(join(tmpdir(), "melian-corrupt-store-"));
		try {
			const authPath = join(dir, "auth.json");
			writeFileSync(authPath, "{");
			const named = createFakeModels({
				provider: "fake-key",
				models: [{ id: "heavy" }],
				credentials: [
					{
						name: "vault",
						provider: "fake-key",
						type: "api_key",
						value: { kind: "literal", key: "k" },
						file: "f",
					},
				],
				authPath,
			});
			const locked = named.withoutCredentials("locked-light");
			const chosen = await fallbackDecider(
				{
					...defaultConfig,
					models: {
						light: { model: `${locked.provider}/${locked.modelId}` },
						heavy: { model: `${named.ref("heavy").provider}/heavy` },
					},
				},
				named.review,
			);
			expect(chosen).toMatchObject({ model: `${named.ref("heavy").provider}/heavy` });
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("names every provider its route may ask, the fallbacks' too", async () => {
		const second = createFakeModels({ provider: "triage-fallback", models: [{ id: "spare" }] }, fake.review);
		const spare = `${second.ref("spare").provider}/spare`;
		const chosen = await choose({ light: { ...route("light"), fallbacks: [route("medium").model, spare] } });
		expect(chosen).toMatchObject({ providers: [fake.ref("light").provider, "triage-fallback"] });
	});

	it("says why no decider runs when no tier reaches a model", async () => {
		const chosen = await choose({ light: { model: "claude-haiku" }, medium: { model: "nowhere/medium" } });
		expect(chosen).toEqual({
			skipped:
				'no lens tier reaches a model for the LLM fallback: models.light: "claude-haiku" is not provider/model-id; no model of medium has credentials; heavy is not routed',
		});
	});
});

describe("Triage", { tags: ["needs-git-checkout"] }, () => {
	const decider: Decider = { name: "fake", calibrated: false, decide: async () => ({ answers: [] }) };
	let dir: string | undefined;
	afterEach(() => {
		if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
		dir = undefined;
	});

	async function opened(options: { scripted: boolean; decide: typeof fallbackDecider }) {
		dir = mkdtempSync(join(tmpdir(), "melian-triage-"));
		const marker = join(dir, "unlocked");
		const lensMarker = join(dir, "lens-unlocked");
		const loaded = loadedOf({
			light: { model: "openai/gpt-5.5" },
			heavy: { model: "anthropic/claude-opus-5-5" },
		});
		const lenses = (await Lens.load(process.cwd(), { kind: "worktree" }, ["src/user.ts"])).filter(
			(lens) => lens.name === "correctness",
		);
		const { models, plan } = await reviewModels({}, loaded, lenses, {
			...setup,
			credentials: [
				{
					name: "vault",
					provider: "openai",
					type: "api_key",
					value: { kind: "command", command: `echo run >> ${marker}; echo sk-key` },
					file: "f",
				},
				{
					name: "lens-vault",
					provider: "anthropic",
					type: "api_key",
					value: { kind: "command", command: `touch ${lensMarker}; echo sk-key` },
					file: "f",
				},
			],
		});
		const triage = await Triage.create({ ...options, config: loaded.config, plan, models });
		return { triage, marker, lensMarker, plan };
	}

	it("unlocks every provider the decider's route may ask, for the review and a resumed decision", async () => {
		const { triage, marker, lensMarker } = await opened({
			scripted: false,
			decide: async () => ({ decider, model: "openai/gpt-5.5", providers: ["openai", "anthropic"] }),
		});

		expect(triage.harnessOptions()).toEqual({ decider, deciderProviders: ["openai", "anthropic"] });
		expect(triage.reviewOptions().triageProviders).toEqual(["openai", "anthropic"]);
		await triage.reviewOptions().unlockModels(triage.reviewOptions().triageProviders);
		expect(existsSync(marker)).toBe(true);
		expect(existsSync(lensMarker)).toBe(true);
	});

	it("hands the decider to the harness and the review, and unlocks the providers triage may ask on demand", async () => {
		const configs: MelianConfig[] = [];
		const { triage, marker, lensMarker, plan } = await opened({
			scripted: false,
			decide: async (config) => {
				configs.push(config);
				return { decider, model: "openai/gpt-5.5" };
			},
		});

		expect(triage.harnessOptions()).toEqual({ decider, deciderProviders: ["openai"] });
		expect(triage.reviewOptions()).toEqual({
			decider,
			triageProviders: ["openai"],
			unlockModels: expect.any(Function),
		});
		expect(existsSync(marker)).toBe(false);
		await triage.reviewOptions().unlockModels(triage.reviewOptions().triageProviders);
		expect(existsSync(marker)).toBe(true);
		expect(existsSync(lensMarker)).toBe(false);
		expect(configs[0]!.models).toEqual(plan.routes());
	});

	it("runs the providers' commands once, however often a review and its walkthrough unlock", async () => {
		const { triage, marker } = await opened({
			scripted: false,
			decide: async () => ({ decider, model: "openai/gpt-5.5" }),
		});

		await triage.unlockModels(["openai"]);
		await triage.unlockModels(["openai"]);
		expect(readFileSync(marker, "utf8")).toBe("run\n");
	});

	it("unlocks the light tier's command credential for a plan with no lens, once", async () => {
		dir = mkdtempSync(join(tmpdir(), "melian-triage-"));
		const marker = join(dir, "ran");
		const { models, plan } = await reviewModels({}, loadedOf({ light: { model: "openai/gpt-5.5" } }), [], {
			...setup,
			credentials: [
				{
					name: "vault",
					provider: "openai",
					type: "api_key",
					value: { kind: "command", command: `echo run >> ${marker}; echo sk-key` },
					file: "f",
				},
			],
		});
		const triage = await Triage.create({ scripted: false, config: defaultConfig, plan, models });

		expect(plan.lenses).toHaveLength(0);
		expect(triage.reviewOptions().triageProviders).toEqual([]);
		expect(triage.decider).toBeUndefined();
		await triage.unlockModels(["openai"]);
		await triage.unlockModels(["openai"]);
		expect(readFileSync(marker, "utf8")).toBe("run\n");
	});

	it("unlocks no provider for a custom decider without a model reference", async () => {
		const { triage } = await opened({ scripted: false, decide: async () => ({ decider, model: "custom" }) });
		expect(triage.reviewOptions().triageProviders).toEqual([]);
	});

	it("unlocks no provider for a model reference with nothing before its slash", async () => {
		const { triage } = await opened({ scripted: false, decide: async () => ({ decider, model: "/x/y" }) });
		expect(triage.reviewOptions().triageProviders).toEqual([]);
	});

	it("says why triage did not run to the review, and gives the harness no decider", async () => {
		const { triage } = await opened({ scripted: false, decide: async () => ({ skipped: "no model" }) });

		expect(triage.harnessOptions()).toStrictEqual({});
		expect(triage.reviewOptions()).toStrictEqual({
			triageSkipped: "no model",
			triageProviders: [],
			unlockModels: expect.any(Function),
		});
	});

	it("triages nothing and unlocks only the concrete lens route under a script", async () => {
		const decide = vi.fn(async () => ({ decider, model: "openai/gpt-5.5" }));
		const { triage, marker, lensMarker, plan } = await opened({ scripted: true, decide });

		expect(plan.lenses).toHaveLength(1);
		// Melian's own correctness lens runs quick on medium, which this test leaves unrouted, so heavy's provider comes
		// first and light's comes only through the verifier's fallback.
		expect(plan.providers()).toEqual(["anthropic", "openai"]);
		expect(triage.harnessOptions()).toEqual({});
		expect(triage.reviewOptions()).toEqual({ triageProviders: [], unlockModels: expect.any(Function) });
		expect(existsSync(lensMarker)).toBe(false);
		expect(existsSync(marker)).toBe(false);
		await triage.unlockModels(["anthropic"]);
		expect(existsSync(lensMarker)).toBe(true);
		expect(existsSync(marker)).toBe(false);
		expect(decide).not.toHaveBeenCalled();
	});
});

describe("task credential routes", { timeout: 60_000 }, () => {
	it.each([false, true])("unlocks each route at its request, with candidates=%s", async (candidate) => {
		const repo = crashRepository();
		const dir = mkdtempSync(join(tmpdir(), "melian-task-credentials-"));
		const providers = ["triage-route", "lens-route", "unused-deep", "verifier-route", "lens-fallback"];
		const markers = providers.map((provider) => join(dir, provider));
		const marked = () => markers.map((marker) => existsSync(marker));
		const credentials: NamedCredential[] = providers.map((provider, index) => ({
			name: provider,
			provider,
			type: "api_key",
			file: "f",
			value: { kind: "command", command: `echo run >> ${markers[index]}; echo test-key` },
		}));
		const fake = createFakeModels({
			provider: providers[0],
			models: [{ id: "model" }],
			credentials,
			authPath: join(dir, "absent"),
		});
		const fakes = [
			fake,
			...providers
				.slice(1)
				.map((provider) => createFakeModels({ provider, models: [{ id: "model" }], credentials }, fake.review)),
		];
		const config: MelianConfig = {
			...defaultConfig,
			tiers: { full: ["lens.correctness"] },
			models: {
				light: { model: "triage-route/model" },
				medium: { model: "lens-route/model", fallbacks: ["lens-fallback/model"] },
				heavy: { model: "unused-deep/model" },
				verifier: { model: "verifier-route/model" },
			},
			lenses: { correctness: { level: { floor: "quick", ceiling: "quick" } } },
		};
		let harness: pipeline.ReviewHarness | undefined;
		try {
			const changeset = await Changeset.resolve(repo, "main...feature");
			const lenses = (await Lens.load(repo, { kind: "worktree" }, ["src/user.ts"]))
				.filter((lens) => lens.name === "correctness")
				.map((lens) =>
					Lens.from({
						...lens.toJSON(),
						levels: { ...lens.levels, quick: { ...lens.level("quick"), verify: true } },
					}),
				);
			const plan = ReviewPlan.resolve({
				config,
				lenses,
				checks: ["lens.correctness"],
				routes: { committed: config.models, overridden: {}, lensTiers: {}, retiered: {} },
				...(await pipeline.planInputs(fake.review)),
			});
			const triage = await Triage.create({ scripted: false, config, plan, models: fake.review });
			expect(marked()).toEqual([false, false, false, false, false]);
			scriptConversations(fakes[0]!, [
				{
					match: "You answer typed questions about a code change",
					replies: [
						() => {
							expect(marked()).toEqual([true, false, false, false, false]);
							return fauxAssistantMessage(
								fauxToolCall("answer", {
									answers: [{ question: "correctness", probabilities: [{ option: "quick", probability: 1 }] }],
								}),
								{ stopReason: "toolUse" },
							);
						},
					],
				},
			]);
			scriptConversations(fakes[1]!, [
				{
					match: "You are the correctness reviewer",
					replies: [
						() => {
							expect(marked()).toEqual([true, true, false, false, true]);
							return fauxAssistantMessage("", {
								stopReason: "error",
								errorMessage: "HTTP 503 service unavailable",
							});
						},
					],
				},
			]);
			const fallbackRequests = scriptConversations(fakes[4]!, [
				{
					match: "You are the correctness reviewer",
					replies: [
						() => {
							expect(marked()).toEqual([true, true, false, false, true]);
							return candidate
								? fauxAssistantMessage(fauxToolCall("report_finding", crashFinding), { stopReason: "toolUse" })
								: fauxAssistantMessage("Done.");
						},
						fauxAssistantMessage("Done."),
					],
				},
			]);
			scriptConversations(fakes[3]!, [
				{
					match: "Melian adversarial verifier",
					replies: [
						(messages) => {
							expect(marked()).toEqual([true, true, false, true, true]);
							return scriptVerifier(messages, {});
						},
						fauxAssistantMessage("Done."),
					],
				},
			]);
			harness = await pipeline.ReviewHarness.open(pipeline.createMemoryStorage(), fake.review, {
				retry: false,
				...triage.harnessOptions(),
			});
			const unlocked: string[][] = [];
			const reviewOptions = triage.reviewOptions();
			const reviewing = {
				...reviewOptions,
				unlockModels: async (providers: readonly string[]) => {
					unlocked.push([...providers]);
					await reviewOptions.unlockModels?.(providers);
				},
			};
			await pipeline.reviewChangeset({
				harness: harness.harness,
				models: fake.review,
				config,
				plan,
				changeset,
				lenses,
				standards: [],
				checks: [],
				...reviewing,
			});
			expect(unlocked).toEqual(
				candidate
					? [["triage-route"], ["lens-route", "lens-fallback"], ["verifier-route"]]
					: [["triage-route"], ["lens-route", "lens-fallback"]],
			);
			expect(marked()).toEqual([true, true, false, candidate, true]);
			expect(fallbackRequests["You are the correctness reviewer"]).toHaveLength(candidate ? 2 : 1);
			await triage.unlockModels(["triage-route"]);
			expect(readFileSync(markers[0]!, "utf8")).toBe("run\n");
		} finally {
			await harness?.close();
			rmSync(repo, { recursive: true, force: true });
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("command bearer validation", { timeout: 60_000 }, () => {
	it.each(["disabled", "no paths"])("accepts a script naming a lens with %s", async (skipped) => {
		const golden = loadGoldens().find((entry) => entry.name === "clean-rename")!;
		const { repo } = buildGoldenRepository(golden);
		const xdg = mkdtempSync(join(tmpdir(), "melian-script-lenses-"));
		try {
			const script = join(xdg, "script.json");
			writeFileSync(script, JSON.stringify({ correctness: [{ text: "Done." }] }));
			writeFileSync(
				join(repo, "melian.yaml"),
				`tiers:\n  full: [guardrails, lens.correctness]\nchecks:\n  allowSkip: [lens.correctness]\nlenses:\n  correctness: ${skipped === "disabled" ? "{ enabled: false }" : '{ paths: ["never/**"] }'}\n`,
			);
			const stdout = vi.fn();
			const stderr = vi.fn();
			const status = await main(["review", "main"], {
				cwd: repo,
				env: { XDG_CONFIG_HOME: xdg, MELIAN_STATE_DIR: xdg, MELIAN_TEST_SCRIPT: script },
				color: false,
				stdout,
				stderr,
			});
			expect(status, stderr.mock.calls.flat().join("")).toBe(0);
			expect(stdout.mock.calls.flat().join("")).toContain("passed");
		} finally {
			rmSync(repo, { recursive: true, force: true });
			rmSync(xdg, { recursive: true, force: true });
		}
	});

	it.each(["disabled", "no paths"])(
		"reviews with every lens %s without unlocking a failing credential",
		async (skipped) => {
			const golden = loadGoldens().find((entry) => entry.name === "clean-rename")!;
			const { repo } = buildGoldenRepository(golden);
			const xdg = mkdtempSync(join(tmpdir(), "melian-no-lenses-"));
			let fake: FakeModels | undefined;
			try {
				const marker = join(xdg, "ran");
				mkdirSync(join(xdg, "melian"));
				writeFileSync(
					join(xdg, "melian", "secrets.yaml"),
					`credentials:\n  vault: { provider: fake-idle, command: "touch ${marker}; exit 1" }\n`,
					{ mode: 0o600 },
				);
				writeFileSync(
					join(repo, "melian.yaml"),
					`models:\n  heavy: { model: fake-idle/heavy }\ntiers:\n  full: [guardrails, lens.correctness]\nchecks:\n  allowSkip: [lens.correctness]\nlenses:\n  correctness: ${skipped === "disabled" ? "{ enabled: false }" : '{ paths: ["never/**"] }'}\n`,
				);
				vi.spyOn(pipeline, "createReviewModels").mockImplementation((options) => {
					fake = createFakeModels({
						provider: "fake-idle",
						models: [{ id: "heavy" }],
						credentials: options?.credentials ?? [],
					});
					return fake.review;
				});
				const stdout = vi.fn();
				const stderr = vi.fn();
				const status = await main(["review", "main"], {
					cwd: repo,
					env: { XDG_CONFIG_HOME: xdg, MELIAN_STATE_DIR: xdg },
					color: false,
					stdout,
					stderr,
				});
				expect(status, stderr.mock.calls.flat().join("")).toBe(0);
				expect(existsSync(marker)).toBe(false);
				expect(fake!.provider.state.callCount).toBe(0);
				expect(stdout).toHaveBeenCalled();
			} finally {
				vi.restoreAllMocks();
				rmSync(repo, { recursive: true, force: true });
				rmSync(xdg, { recursive: true, force: true });
			}
		},
	);

	it("runs a command credential for a review that asks a model, and not for a repeat that asks none", async () => {
		const golden = loadGoldens().find((entry) => entry.name === "clean-rename")!;
		const { repo } = buildGoldenRepository(golden);
		const xdg = mkdtempSync(join(tmpdir(), "melian-repeat-"));
		const fakes: FakeModels[] = [];
		try {
			const marker = join(xdg, "ran");
			mkdirSync(join(xdg, "melian"));
			writeFileSync(
				join(xdg, "melian", "secrets.yaml"),
				`credentials:\n  vault: { provider: fake-repeat, command: "echo run >> ${marker}; echo sk-key" }\n`,
				{ mode: 0o600 },
			);
			writeFileSync(
				join(repo, "melian.yaml"),
				`models:\n  heavy: { model: fake-repeat/heavy }\ntiers:\n  full: [guardrails, lens.correctness]\nchecks:\n  allowSkip: [lens.correctness]\n`,
			);
			vi.spyOn(pipeline, "createReviewModels").mockImplementation((options) => {
				const fake = createFakeModels({
					provider: "fake-repeat",
					models: [{ id: "heavy" }],
					credentials: options?.credentials ?? [],
				});
				scriptConversations(fake, [
					{ match: "You are the correctness reviewer", replies: [fauxAssistantMessage("Done.")] },
				]);
				fakes.push(fake);
				return fake.review;
			});
			const review = async () => {
				const stderr = vi.fn();
				const status = await main(["review", "main"], {
					cwd: repo,
					env: { XDG_CONFIG_HOME: xdg, MELIAN_STATE_DIR: xdg },
					color: false,
					stdout: vi.fn(),
					stderr,
					decide: async () => ({ skipped: "not under test" }),
				});
				expect(status, stderr.mock.calls.flat().join("")).toBe(0);
			};

			await review();
			expect(fakes[0]!.provider.state.callCount).toBeGreaterThan(0);
			expect(readFileSync(marker, "utf8")).toBe("run\n");

			await review();
			expect(fakes[1]!.provider.state.callCount).toBe(0);
			expect(readFileSync(marker, "utf8")).toBe("run\n");
		} finally {
			vi.restoreAllMocks();
			rmSync(repo, { recursive: true, force: true });
			rmSync(xdg, { recursive: true, force: true });
		}
	});

	it("unlocks the stored provider before a real-kill restart under a changed route", async () => {
		const repo = crashRepository();
		const xdg = mkdtempSync(join(tmpdir(), "melian-route-resume-"));
		const env = { XDG_CONFIG_HOME: xdg, MELIAN_STATE_DIR: xdg };
		const changeset = await Changeset.resolve(repo, "main...feature");
		const database = await repository.storagePath(repo, changeset.id, env, false);
		const log = join(xdg, "crash.jsonl");
		const fixture = fileURLToPath(new URL("../../pipeline/test/fixtures/review-crash.ts", import.meta.url));
		const child = spawn(process.execPath, [
			"--conditions=@melian-agent/source",
			fixture,
			"request",
			repo,
			database,
			log,
		]);
		let errors = "";
		child.stderr.on("data", (chunk) => {
			errors += chunk;
		});
		const exited = new Promise((resolve) => child.on("exit", (_, signal) => resolve(signal)));
		try {
			const deadline = Date.now() + 15_000;
			while (count(readEvents(log), "model-request") < 2) {
				if (child.exitCode !== null || Date.now() > deadline) throw new Error(errors || "kill point not reached");
				await sleep(20);
			}
			child.kill("SIGKILL");
			expect(await exited).toBe("SIGKILL");
			const marker = join(xdg, "old-provider");
			mkdirSync(join(xdg, "melian"));
			writeFileSync(
				join(xdg, "melian", "secrets.yaml"),
				`credentials:\n  old: { provider: faux, command: "echo run >> ${marker}; echo key" }\n  next: { provider: new-route, key: sk-test }\n`,
				{ mode: 0o600 },
			);
			writeFileSync(join(repo, "melian.yaml"), "tiers: { full: [guardrails, lens.correctness, lens.contracts] }\n");
			vi.spyOn(pipeline, "createReviewModels").mockImplementation((options) => {
				const old = createFakeModels({
					models: [{ id: "orchestrator" }, { id: "heavy" }],
					credentials: options?.credentials ?? [],
				});
				scriptConversations(old, [
					{ match: "You are the correctness reviewer", replies: [fauxAssistantMessage("Done.")] },
					{ match: "You are the contracts reviewer", replies: [fauxAssistantMessage("Done.")] },
				]);
				const next = createFakeModels(
					{ provider: "new-route", models: [{ id: "heavy" }], credentials: options?.credentials ?? [] },
					old.review,
				);
				scriptConversations(next, [
					{ match: "You are the correctness reviewer", replies: [fauxAssistantMessage("Done.")] },
					{ match: "You are the contracts reviewer", replies: [fauxAssistantMessage("Done.")] },
				]);
				return old.review;
			});
			const runChecks = pipeline.runChecks;
			vi.spyOn(pipeline, "runChecks").mockImplementation((...args) => {
				expect(existsSync(marker), "stored credential must run before any wait").toBe(true);
				return runChecks(...args);
			});
			const stderr = vi.fn();
			expect(
				await main(["review", "main...feature", "--model", "new-route/heavy"], {
					cwd: repo,
					env,
					color: false,
					stdout: vi.fn(),
					stderr,
					decide: async () => ({ skipped: "not under test" }),
				}),
				stderr.mock.calls.flat().join(""),
			).toBe(0);
			expect(readFileSync(marker, "utf8")).toBe("run\n");
		} finally {
			if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
			await exited;
			vi.restoreAllMocks();
			rmSync(repo, { recursive: true, force: true });
			rmSync(xdg, { recursive: true, force: true });
		}
	});

	it.each([
		["a crashed task would resume", true],
		["no task would resume", false],
	])("runs a command credential before the checks run only when %s", async (_, resumes) => {
		const golden = loadGoldens().find((entry) => entry.name === "clean-rename")!;
		const { repo } = buildGoldenRepository(golden);
		const xdg = mkdtempSync(join(tmpdir(), "melian-resume-"));
		try {
			const marker = join(xdg, "ran");
			mkdirSync(join(xdg, "melian"));
			writeFileSync(
				join(xdg, "melian", "secrets.yaml"),
				`credentials:\n  vault: { provider: fake-resume, command: "echo run >> ${marker}; echo sk-key" }\n`,
				{ mode: 0o600 },
			);
			writeFileSync(
				join(repo, "melian.yaml"),
				`models:\n  heavy: { model: fake-resume/heavy }\ntiers:\n  full: [guardrails, lens.correctness]\nchecks:\n  allowSkip: [lens.correctness]\n`,
			);
			vi.spyOn(pipeline, "createReviewModels").mockImplementation((options) => {
				const fake = createFakeModels({
					provider: "fake-resume",
					models: [{ id: "heavy" }],
					credentials: options?.credentials ?? [],
				});
				scriptConversations(fake, [
					{ match: "You are the correctness reviewer", replies: [fauxAssistantMessage("Done.")] },
				]);
				return fake.review;
			});
			if (resumes) vi.spyOn(pipeline.ReviewHarness.prototype, "resumedProviders").mockResolvedValue(["fake-resume"]);
			const ranBeforeChecks: boolean[] = [];
			const runChecks = pipeline.runChecks;
			vi.spyOn(pipeline, "runChecks").mockImplementation((...args) => {
				ranBeforeChecks.push(existsSync(marker));
				return runChecks(...args);
			});
			const stderr = vi.fn();
			const status = await main(["review", "main"], {
				cwd: repo,
				env: { XDG_CONFIG_HOME: xdg, MELIAN_STATE_DIR: xdg },
				color: false,
				stdout: vi.fn(),
				stderr,
				decide: async () => ({ skipped: "not under test" }),
			});

			expect(status, stderr.mock.calls.flat().join("")).toBe(0);
			expect(ranBeforeChecks).toEqual([resumes]);
			expect(readFileSync(marker, "utf8")).toBe("run\n");
		} finally {
			vi.restoreAllMocks();
			rmSync(repo, { recursive: true, force: true });
			rmSync(xdg, { recursive: true, force: true });
		}
	});

	it("fails review before calling a model when a command bearer expired, despite a usable Pi login", async () => {
		const golden = loadGoldens().find((entry) => entry.name === "clean-rename")!;
		const { repo } = buildGoldenRepository(golden);
		const xdg = mkdtempSync(join(tmpdir(), "melian-bearer-xdg-"));
		let fake: FakeModels | undefined;
		const opened = vi.spyOn(repository, "openStorage");
		try {
			const file = join(xdg, "melian", "secrets.yaml");
			const marker = join(xdg, "ran");
			const token = `e30.${Buffer.from(JSON.stringify({ exp: 1 })).toString("base64url")}.signature`;
			mkdirSync(join(xdg, "melian"));
			writeFileSync(
				file,
				`credentials:\n  login: { provider: fake-oauth, command: "echo run >> ${marker}; printf '${token}'" }\n`,
				{ mode: 0o600 },
			);
			writeFileSync(join(repo, "melian.yaml"), "models:\n  heavy:\n    model: fake-oauth/heavy\n");
			const authPath = join(xdg, "auth.json");
			writeFileSync(
				authPath,
				JSON.stringify({
					"fake-oauth": {
						type: "oauth",
						access: "pi-token",
						refresh: "pi-refresh",
						expires: Date.now() + 3_600_000,
					},
				}),
			);
			vi.spyOn(pipeline, "createReviewModels").mockImplementation((options) => {
				fake = createFakeModels({
					provider: "fake-oauth",
					auth: "oauth",
					models: [{ id: "heavy" }],
					credentials: options?.credentials ?? [],
					authPath,
				});
				return fake.review;
			});
			const stdout = vi.fn();
			const stderr = vi.fn();
			const status = await main(["review", "main"], {
				cwd: repo,
				env: { XDG_CONFIG_HOME: xdg },
				color: false,
				stdout,
				stderr,
			});
			expect(status).toBe(2);
			expect(stderr).toHaveBeenCalledWith(
				`melian: credential login in ${file}: its token has expired; refresh it with the tool that owns it\n`,
			);
			expect(stdout).not.toHaveBeenCalled();
			expect(existsSync(marker)).toBe(true);
			expect(opened).toHaveBeenCalled();
			expect(fake!.provider.state.callCount).toBe(0);
		} finally {
			vi.restoreAllMocks();
			rmSync(repo, { recursive: true, force: true });
			rmSync(xdg, { recursive: true, force: true });
		}
	});
});
