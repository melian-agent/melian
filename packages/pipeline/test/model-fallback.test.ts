import type { PlannedTier, StoredPlan } from "@melian-agent/core";
import { expect, it } from "vitest";
import { fallback } from "../src/model-fallback.ts";
import type { Stage } from "../src/telemetry.ts";
import { TokenUsage } from "../src/token-usage.ts";

const wanted = "openai-codex/gpt-5.6-terra";
const finished = "anthropic/claude-sonnet-5-5";
const route: PlannedTier = {
	tier: "medium",
	wanted,
	status: "routed",
	models: [{ model: finished, credential: "secret" }],
};
const plan: StoredPlan = { tiers: [route], lenses: [{ name: "tests", levels: [{ level: "quick", tier: "medium" }] }] };
function stage(...models: string[]): Stage {
	const usage = new TokenUsage();
	for (const model of models)
		usage.add(model, new TokenUsage().toJSON().total, {
			requested: "off",
			source: "observed",
			sent: [],
			providerReported: "secret",
		});
	return {
		name: "melian.lens",
		id: "lens",
		subject: "tests@1@quick",
		task: 1,
		timing: "unavailable",
		reused: false,
		resumed: false,
		outcome: "completed",
		usage: usage.toJSON(),
	};
}

it("tells a missing login from a missing model, an override and an older record", () => {
	const expected = { check: "lens.tests", role: "lens", wanted, finished, cause: "no login" };
	expect(fallback(stage(finished), plan)).toEqual(expected);
	expect(
		fallback(stage(finished), { ...plan, tiers: [{ ...route, unknown: [{ model: wanted, by: "melian.yaml" }] }] }),
	).toEqual({ ...expected, cause: "not in the catalogue" });
	expect(fallback(stage(finished), { ...plan, tiers: [{ ...route, by: "--model" }] })).toBeUndefined();
	expect(fallback(stage(finished), undefined)).toBeUndefined();
	expect(fallback(stage(), plan)).toBeUndefined();
	expect(fallback(stage(wanted, finished), plan)).toBeUndefined();
});

it("only names a model the review finished on, including after a handover and budget end", () => {
	const failure = "The 'gpt-5.6-terra' model is not supported when using Codex with a ChatGPT account.";
	const run = stage(wanted, wanted, finished);
	expect(fallback({ ...run, outcome: "ended" }, plan, { failure })).toEqual({
		check: "lens.tests",
		role: "lens",
		wanted,
		finished,
		cause: "withdrawn",
	});
	for (const outcome of ["running", "failed", "faulted", "aborted"])
		expect(fallback({ ...run, outcome }, plan, { failure })).toBeUndefined();
	expect(fallback(run, plan, { failure: "private" })).toMatchObject({ cause: "unknown" });
});

it("ignores the verifier's deliberate reordering and counts only failed requests", () => {
	const verify = { name: "melian.verification.candidate" };
	const verifier = { ...plan, tiers: [{ ...route, tier: "verifier" as const }] };
	expect(fallback({ ...stage(finished), ...verify }, verifier)).toBeUndefined();
	expect(fallback({ ...stage(finished, wanted), ...verify }, verifier, { failure: "401 unauthorized" })).toEqual({
		check: "verifier",
		role: "verifier",
		wanted: finished,
		finished: wanted,
		cause: "login refused",
	});
});

it("uses triage's first refusal and drops provider text and reasoning settings", () => {
	expect(
		fallback({ ...stage(), name: "melian.triage" }, plan, {
			decision: {
				decider: "test",
				questionSet: { name: "triage", version: "1" },
				calibrated: false,
				answers: [],
				model: `${finished} thinking=high`,
				refused: [{ model: `${wanted} thinking=low`, reason: "usage limit reached, secret" }],
			},
		}),
	).toEqual({ check: "triage", role: "triage", wanted, finished, cause: "limit reached" });
});

it("does not infer an independent role's skipped model from the planner", () => {
	const run = { ...stage(finished), role: "prober" as const };
	expect(fallback(run, plan)).toBeUndefined();
	expect(fallback({ ...stage(wanted, finished), role: "prober" }, plan, { failure: "503 overloaded_error" })).toEqual({
		check: "lens.tests",
		role: "prober",
		wanted,
		finished,
		cause: "temporary",
	});
});
