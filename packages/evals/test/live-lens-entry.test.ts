import { createFakeModels, fauxAssistantMessage, systemPromptOf } from "@melian-agent/pipeline/testing";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { liveModels } from "../src/credentials.ts";

vi.mock("../src/credentials.ts", () => ({ liveModels: vi.fn() }));

const stopped = new Error("stopped at process.exit");

beforeEach(() => {
	vi.clearAllMocks();
	vi.stubEnv("MELIAN_EVAL_LIVE", "1");
	vi.stubEnv("MELIAN_EVAL_VERIFIER", undefined);
	vi.stubEnv("MELIAN_EVAL_VERIFIER_MODEL", undefined);
	vi.stubEnv("MELIAN_EVAL_TRIAGE", undefined);
	vi.stubEnv("MELIAN_EVAL_TRIAGE_OUT", undefined);
	vi.stubEnv("MELIAN_EVAL_TRIAGE_BASELINE", undefined);
	vi.stubEnv("MELIAN_EVAL_MODEL", "faux/faux-1");
	vi.spyOn(process, "exit").mockImplementation(() => {
		throw stopped;
	});
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
});

it("forwards environment thinking through the live lens entry to the fake request body", async () => {
	vi.stubEnv("MELIAN_EVAL_GOLDEN", "correctness-deleted-rethrow");
	vi.stubEnv("MELIAN_EVAL_THINKING", "heavy=medium");
	const fake = createFakeModels();
	vi.mocked(liveModels).mockResolvedValue(fake.review);
	const received: object[] = [];
	fake.provider.setResponses([
		async (request, options, _state, model) => {
			expect(systemPromptOf(request.messages)).toContain("correctness reviewer");
			const body = { reasoning: { effort: options?.reasoning } };
			received.push(body);
			await options?.onPayload?.(body, model);
			return fauxAssistantMessage("Done.");
		},
	]);
	await expect(import("../src/live.ts")).rejects.toBe(stopped);
	expect(process.exit).toHaveBeenCalledExactlyOnceWith(0);
	expect(liveModels).toHaveBeenCalledOnce();
	expect(received).toEqual([{ reasoning: { effort: "medium" } }]);
}, 60_000);

it.each([
	[
		"at the level its entry names",
		"@high",
		"light=low,medium=low,heavy=low",
		[...Array(4).fill("faux-1 low"), "spare high"],
	],
	[
		"at the route's level when it is bare, with no MELIAN_EVAL_THINKING",
		"",
		undefined,
		[...Array(4).fill("faux-1 "), "spare "],
	],
])(
	"runs the live lens entry's MELIAN_EVAL_FALLBACK %s",
	async (_how, level, thinking, expected) => {
		// live.ts runs at load, so each case loads it afresh, with the fake and the mock from that same load.
		vi.resetModules();
		const testing = await import("@melian-agent/pipeline/testing");
		const credentials = await import("../src/credentials.ts");
		const fake = testing.createFakeModels({ models: [{ id: "faux-1" }, { id: "spare" }] });
		const name = (id: string) => `${fake.ref(id).provider}/${fake.ref(id).modelId}`;
		vi.stubEnv("MELIAN_EVAL_GOLDEN", "correctness-deleted-rethrow");
		vi.stubEnv("MELIAN_EVAL_MODEL", name("faux-1"));
		vi.stubEnv("MELIAN_EVAL_FALLBACK", `${name("spare")}${level}`);
		vi.stubEnv("MELIAN_EVAL_THINKING", thinking);
		vi.mocked(credentials.liveModels).mockResolvedValue(fake.review);
		const asked: string[] = [];
		fake.provider.setResponses(
			Array.from({ length: 6 }, () => (_request, options, _state, model) => {
				asked.push(`${model.id} ${options?.reasoning ?? ""}`);
				return model.id === "faux-1"
					? testing.fauxAssistantMessage("", { stopReason: "error", errorMessage: "Rate limit exceeded" })
					: testing.fauxAssistantMessage("Done.");
			}),
		);
		await expect(import("../src/live.ts")).rejects.toBe(stopped);
		expect(process.exit).toHaveBeenCalledExactlyOnceWith(0);
		expect(asked).toEqual(expected);
	},
	60_000,
);
