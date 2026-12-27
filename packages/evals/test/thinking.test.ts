import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { defaultConfig } from "@melian-agent/core";
import * as pipelineTesting from "@melian-agent/pipeline/testing";
import {
	createFakeModels,
	fauxAssistantMessage,
	fauxToolCall,
	scriptVerifier,
	systemPromptOf,
} from "@melian-agent/pipeline/testing";
import { expect, it, vi } from "vitest";
import { loadGoldens, runGolden } from "../src/goldens.ts";
import { reportTriageGoldens } from "../src/live-output.ts";
import { EvalThinking, parseEvalFallbacks } from "../src/thinking.ts";
import { loadTriageGoldens, runTriageGolden } from "../src/triage.ts";
import { loadVerifierGoldens, runVerifierGolden } from "../src/verifier.ts";

it("applies a per-run level over routes without losing their models or fallbacks", () => {
	const config = {
		...defaultConfig,
		models: { heavy: { model: "faux/finder", fallbacks: ["faux/fallback"], thinking: "low" as const } },
	};
	const override = EvalThinking.parse("heavy=medium, verifier=high,light=off");
	expect(override.apply(config).models).toEqual({
		heavy: { model: "faux/finder", fallbacks: ["faux/fallback"], thinking: "medium" },
		verifier: { thinking: "high" },
		light: { thinking: "off" },
	});
	expect(config.models.heavy.thinking).toBe("low");
	expect(override.level("heavy")).toBe("medium");
	expect(override.level("decision")).toBeUndefined();
});

it.each([undefined, ""])("leaves routes unchanged for %s", (value) => {
	expect(EvalThinking.parse(value).apply(defaultConfig)).toEqual(defaultConfig);
});

it.each(["bad=high", "heavy=none", "heavy", "heavy=high=low", "heavy=low,heavy=high", ",", "heavy="])(
	"refuses an invalid override %s",
	(value) => {
		expect(() => EvalThinking.parse(value)).toThrow("MELIAN_EVAL_THINKING");
	},
);

it.each([
	[0x202e, "\\u202e"],
	[0x2028, "\\u2028"],
	[0x0085, "\\u0085"],
] as const)("escapes rejected thinking text containing U+%s", (code, escaped) => {
	const entry = `heavy=${String.fromCharCode(code)}fake`;
	expect(() => EvalThinking.parse(entry)).toThrow(
		`MELIAN_EVAL_THINKING needs distinct tier=level entries; invalid entry "heavy=${escaped}fake"`,
	);
});

it("parses live fallbacks with and without their own level", () => {
	expect(parseEvalFallbacks(undefined)).toEqual([]);
	expect(parseEvalFallbacks("")).toEqual([]);
	expect(parseEvalFallbacks("anthropic/claude-sonnet-5-5@medium, openai/gpt-5.5")).toEqual([
		{ model: "anthropic/claude-sonnet-5-5", thinking: "medium" },
		"openai/gpt-5.5",
	]);
});

// The review of record on pull request #536, R2: a model ID may hold "@", as pi-ai's Cloudflare models do, so only a
// known level after the last one is a level.
it("keeps an @ in a live fallback's model ID", () => {
	expect(
		parseEvalFallbacks(
			"cloudflare-workers-ai/@cf/meta/llama-3.3-70b-instruct-fp8-fast, cloudflare-workers-ai/@cf/meta/llama@high",
		),
	).toEqual([
		"cloudflare-workers-ai/@cf/meta/llama-3.3-70b-instruct-fp8-fast",
		{ model: "cloudflare-workers-ai/@cf/meta/llama", thinking: "high" },
	]);
	expect(parseEvalFallbacks("anthropic/claude@none")).toEqual(["anthropic/claude@none"]);
});

// Round on pull request #536, ad35ff3b: the space around an entry, its "@" and its level is the list's, not the name's.
it("trims the space around a live fallback's level", () => {
	expect(parseEvalFallbacks(" anthropic/claude @ high , openai/gpt-5.5 ")).toEqual([
		{ model: "anthropic/claude", thinking: "high" },
		"openai/gpt-5.5",
	]);
});

it.each(["anthropic", "/model", "anthropic/claude@", "anthropic/claude@ ", "@high", ","])(
	"refuses an invalid fallback %s",
	(value) => {
		expect(() => parseEvalFallbacks(value)).toThrow("MELIAN_EVAL_FALLBACK");
	},
);

it("asks a live fallback at its own level and a bare one at the route's", async () => {
	for (const [entry, expected] of [
		["@high", "high"],
		["", "low"],
	] as const) {
		const fake = createFakeModels({ models: ["unavailable", "finder"].map((id) => ({ id })) });
		const asked: [string, unknown][] = [];
		fake.provider.setResponses(
			Array.from({ length: 30 }, () => async (request, options, _state, model) => {
				asked.push([model.id, options?.reasoning]);
				if (model.id === "unavailable")
					return fauxAssistantMessage("", { stopReason: "error", errorMessage: "Rate limit exceeded" });
				if (systemPromptOf(request.messages).includes("Melian adversarial verifier"))
					return scriptVerifier(request.messages);
				return fauxAssistantMessage("Done.");
			}),
		);
		const name = (id: string) => `${fake.ref(id).provider}/${fake.ref(id).modelId}`;
		await runGolden(loadGoldens().find((golden) => golden.name === "correctness-deleted-guard")!, {
			kind: "live",
			models: fake.review,
			model: name("unavailable"),
			fallbacks: parseEvalFallbacks(`${name("finder")}${entry}`),
			thinking: EvalThinking.parse("light=low,medium=low,heavy=low"),
		});
		expect(asked.filter(([id]) => id === "unavailable").length).toBeGreaterThan(0);
		const finder = asked.filter(([id]) => id === "finder");
		expect(finder.length).toBeGreaterThan(0);
		expect(finder).toEqual(finder.map(() => ["finder", expected]));
	}
}, 60_000);

it.each([
	[{ MELIAN_EVAL_FALLBACK: "anthropic/claude@" }, 'invalid entry "anthropic/claude@"'],
	[{ MELIAN_EVAL_FALLBACK: "anthropic/claude@medium" }, "MELIAN_EVAL_FALLBACK needs MELIAN_EVAL_MODEL"],
	// Codex's adversarial review of pull request #489: a route whose fallback names a level must name its own, and the
	// tiers MELIAN_EVAL_MODEL fills take their level from MELIAN_EVAL_THINKING alone.
	[
		{ MELIAN_EVAL_MODEL: "anthropic/claude", MELIAN_EVAL_FALLBACK: "anthropic/claude@medium" },
		"MELIAN_EVAL_FALLBACK names a thinking level, so MELIAN_EVAL_THINKING must name light, medium and heavy",
	],
	[
		{
			MELIAN_EVAL_MODEL: "anthropic/claude",
			MELIAN_EVAL_FALLBACK: "anthropic/other,anthropic/claude@medium",
			MELIAN_EVAL_THINKING: "light=low,medium=low,verifier=high",
		},
		"MELIAN_EVAL_FALLBACK names a thinking level, so MELIAN_EVAL_THINKING must name light, medium and heavy",
	],
])("rejects a live fallback before opening live credentials", (variables, message) => {
	const directory = realpathSync(mkdtempSync(join(tmpdir(), "melian-fallback-env-")));
	try {
		const result = spawnSync(
			process.execPath,
			["--conditions=@melian-agent/source", fileURLToPath(new URL("../src/live.ts", import.meta.url))],
			{
				cwd: directory,
				encoding: "utf8",
				env: {
					PATH: process.env.PATH,
					XDG_CONFIG_HOME: directory,
					PI_CODING_AGENT_DIR: directory,
					MELIAN_EVAL_LIVE: "1",
					...variables,
				},
			},
		);
		expect(result.status).toBe(2);
		expect(result.stderr).toContain(message);
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});

it("rejects an invalid environment override before opening live credentials", () => {
	const directory = realpathSync(mkdtempSync(join(tmpdir(), "melian-thinking-env-")));
	try {
		const result = spawnSync(
			process.execPath,
			["--conditions=@melian-agent/source", fileURLToPath(new URL("../src/live.ts", import.meta.url))],
			{
				cwd: directory,
				encoding: "utf8",
				env: {
					PATH: process.env.PATH,
					XDG_CONFIG_HOME: directory,
					PI_CODING_AGENT_DIR: directory,
					MELIAN_EVAL_LIVE: "1",
					MELIAN_EVAL_THINKING: "heavy=invalid",
				},
			},
		);
		expect(result.status).toBe(2);
		expect(result.stderr.trim()).toBe(
			'MELIAN_EVAL_THINKING needs distinct tier=level entries; invalid entry "heavy=invalid"',
		);
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});

it("applies live lens, verifier and triage overrides to fake provider bodies and spend", async () => {
	const fake = createFakeModels();
	const received: unknown[] = [];
	fake.provider.setResponses(
		Array.from({ length: 20 }, () => async (request, options, _state, model) => {
			const body = { reasoning: { effort: options?.reasoning } };
			received.push(body);
			await options?.onPayload?.(body, model);
			if (systemPromptOf(request.messages).includes("Melian adversarial verifier"))
				return scriptVerifier(request.messages);
			if (systemPromptOf(request.messages).includes("You answer typed questions")) {
				const prompt = request.messages
					.filter((message) => message.role === "user")
					.map((message) => message.content)
					.join("\n");
				const questions = [...prompt.matchAll(/^### (.+)$/gm)].map((match) => match[1]!);
				return fauxAssistantMessage(
					fauxToolCall("answer", {
						answers: questions.map((question) => ({
							question,
							probabilities: [{ option: "careful", probability: 1 }],
						})),
					}),
					{ stopReason: "toolUse" },
				);
			}
			return fauxAssistantMessage("Done.");
		}),
	);
	const mode = {
		kind: "live" as const,
		models: fake.review,
		model: "faux/faux-1",
		thinking: EvalThinking.parse("heavy=medium,light=minimal,verifier=high"),
	};
	const lens = await runGolden(loadGoldens().find((golden) => golden.name === "correctness-deleted-guard")!, mode);
	expect(received.length).toBeGreaterThan(0);
	expect(received).toEqual(received.map(() => ({ reasoning: { effort: "medium" } })));
	expect(lens.telemetry.spend()).toContain("requested=medium");
	received.length = 0;
	const verifier = await runVerifierGolden(loadVerifierGoldens()[0]!, mode);
	expect(received.length).toBeGreaterThan(0);
	expect(received).toEqual(received.map(() => ({ reasoning: { effort: "high" } })));
	expect(verifier.telemetry.spend()).toContain("requested=high");
	expect(verifier.verification?.verdict).toBe("confirmed");
	received.length = 0;
	const triage = createFakeModels();
	const direct = vi.spyOn(triage.models, "completeSimple").mockImplementation(async (_model, request, options) => {
		received.push({ reasoning: { effort: options?.reasoning } });
		const prompt = request.messages
			.filter((message) => message.role === "user")
			.map((message) => message.content)
			.join("\n");
		const questions = [...prompt.matchAll(/^### (.+)$/gm)].map((match) => match[1]!);
		return fauxAssistantMessage(
			fauxToolCall("answer", {
				answers: questions.map((question) => ({
					question,
					probabilities: [{ option: "careful", probability: 1 }],
				})),
			}),
			{ stopReason: "toolUse" },
		);
	});
	try {
		await runTriageGolden(loadTriageGoldens()[0]!, { ...mode, models: triage.review, model: "faux/faux-1" });
		const printed: string[] = [];
		const measurement = await reportTriageGoldens(
			[loadTriageGoldens()[0]!],
			triage.review,
			"faux/faux-1",
			1,
			"0".repeat(64),
			(line) => {
				printed.push(line);
			},
			() => {},
			undefined,
			mode.thinking,
		);
		expect(measurement.toJSON()).toMatchObject({ thinking: "minimal" });
		expect(printed.join("\n")).toContain("thinking minimal");
		expect(printed.join("\n")).toContain("requested=minimal");
		const raw = vi.spyOn(triage.models, "complete").mockImplementation(async (model, request, options) => {
			expect(options).not.toHaveProperty("reasoning");
			return direct.getMockImplementation()!(model, request);
		});
		try {
			await runTriageGolden(loadTriageGoldens()[0]!, { kind: "live", models: triage.review, model: "faux/faux-1" });
			expect(raw).toHaveBeenCalledOnce();
		} finally {
			raw.mockRestore();
		}
	} finally {
		direct.mockRestore();
	}

	expect(received).toEqual([
		{ reasoning: { effort: "minimal" } },
		{ reasoning: { effort: "minimal" } },
		{ reasoning: { effort: undefined } },
	]);
}, 60_000);

it.each([
	[undefined, true],
	["faux/judge", true],
	[undefined, false],
] as const)(
	"keeps configured verifier thinking when replacing its model with %s (configured=%s)",
	async (verifierModel, configured) => {
		const original = loadGoldens().find((golden) => golden.name === "correctness-null-deref")!;
		const directory = realpathSync(mkdtempSync(join(tmpdir(), "melian-verifier-thinking-")));
		cpSync(original.directory, directory, { recursive: true });
		writeFileSync(
			join(directory, "melian.golden.yaml"),
			"tiers:\n  full: [lens.correctness]\nmodels:\n  heavy:\n    model: faux/finder\n" +
				(configured ? "  verifier:\n    model: faux/configured\n    thinking: low\n" : ""),
		);
		const golden = { ...original, directory };
		const finding = original.script
			.correctness!.flatMap((reply) => ("calls" in reply ? reply.calls : []))
			.find((call) => call.name === "report_finding")!.arguments;
		const fake = createFakeModels({ models: [{ id: "finder" }, { id: "judge" }] });
		const received: { role: string; model: string; body: object }[] = [];
		fake.provider.setResponses(
			Array.from({ length: 10 }, () => async (request, options, _state, model) => {
				const prompt = systemPromptOf(request.messages);
				const verifier = prompt.includes("Melian adversarial verifier");
				const body = options?.reasoning === undefined ? {} : { reasoning: { effort: options.reasoning } };
				received.push({ role: verifier ? "verifier" : "finder", model: model.id, body });
				await options?.onPayload?.(body, model);
				if (verifier) return scriptVerifier(request.messages);
				expect(prompt).toContain("correctness reviewer");
				return request.messages.some((message) => message.role === "toolResult")
					? fauxAssistantMessage("Done.")
					: fauxAssistantMessage(fauxToolCall("report_finding", finding as Parameters<typeof fauxToolCall>[1]), {
							stopReason: "toolUse",
						});
			}),
		);
		try {
			const run = await runGolden(golden, {
				kind: "live",
				models: fake.review,
				model: "faux/finder",
				...(verifierModel === undefined ? {} : { verifierModel }),
				thinking: EvalThinking.parse("heavy=medium"),
			});
			const finder = received.filter((request) => request.role === "finder");
			const verifier = received.filter((request) => request.role === "verifier");
			expect(finder.length).toBeGreaterThan(0);
			expect(verifier.length).toBeGreaterThan(0);
			expect(finder).toEqual(
				finder.map(() => ({ role: "finder", model: "finder", body: { reasoning: { effort: "medium" } } })),
			);
			expect(verifier).toEqual(
				verifier.map(() => ({
					role: "verifier",
					model: verifierModel === undefined ? "finder" : "judge",
					body: configured ? { reasoning: { effort: "low" } } : {},
				})),
			);
			expect(run.findings).toHaveLength(1);
		} finally {
			rmSync(directory, { recursive: true, force: true });
		}
	},
	60000,
);

it.each([
	["    thinking: high\n", "finder"],
	["    model: faux/configured\n    thinking: high\n", "configured"],
	["    accept: [faux/configured]\n    thinking: high\n", "configured"],
] as const)(
	"fills an unrouted live tier while keeping configured routing: %s",
	async (route, expectedModel) => {
		const original = loadGoldens().find((golden) => golden.name === "correctness-null-deref")!;
		const directory = realpathSync(mkdtempSync(join(tmpdir(), "melian-golden-tier-thinking-")));
		cpSync(original.directory, directory, { recursive: true });
		writeFileSync(
			join(directory, "melian.golden.yaml"),
			`tiers:\n  full: [lens.correctness]\nmodels:\n  heavy:\n${route}`,
		);
		const fake = createFakeModels({ models: [{ id: "finder" }, { id: "configured" }] });
		const received: { model: string; body: object }[] = [];
		fake.provider.setResponses([
			async (request, options, _state, model) => {
				expect(systemPromptOf(request.messages)).toContain("correctness reviewer");
				const body = { reasoning: { effort: options?.reasoning } };
				received.push({ model: model.id, body });
				await options?.onPayload?.(body, model);
				return fauxAssistantMessage("Done.");
			},
		]);
		try {
			await runGolden({ ...original, directory }, { kind: "live", models: fake.review, model: "faux/finder" });
			expect(received).toEqual([{ model: expectedModel, body: { reasoning: { effort: "high" } } }]);
		} finally {
			rmSync(directory, { recursive: true, force: true });
		}
	},
	60_000,
);

it("replaces a configured tier with the scripted model and leaves live thinking out", async () => {
	const original = loadGoldens().find((golden) => golden.name === "correctness-null-deref")!;
	const directory = realpathSync(mkdtempSync(join(tmpdir(), "melian-golden-scripted-route-")));
	cpSync(original.directory, directory, { recursive: true });
	writeFileSync(
		join(directory, "melian.golden.yaml"),
		"tiers:\n  full: [lens.correctness]\nmodels:\n  heavy:\n    model: faux/configured\n    thinking: high\n",
	);
	const fake = createFakeModels({ models: [{ id: "scripted" }] });
	const received: unknown[] = [];
	const setResponses = fake.provider.setResponses;
	vi.spyOn(fake.provider, "setResponses").mockImplementation((steps) => {
		setResponses(
			steps.map((step) => (request, options, state, model) => {
				received.push(options?.reasoning);
				return typeof step === "function" ? step(request, options, state, model) : step;
			}),
		);
	});
	const models = vi.spyOn(pipelineTesting, "createScriptedModels").mockReturnValue(fake);
	try {
		const result = await runGolden({ ...original, directory }, { kind: "scripted" });
		expect(result.findings).toHaveLength(1);
		expect(result.toolMismatches).toEqual([]);
		expect(received.length).toBeGreaterThan(0);
		expect(received).toEqual(received.map(() => undefined));
	} finally {
		models.mockRestore();
		rmSync(directory, { recursive: true, force: true });
	}
}, 60_000);
