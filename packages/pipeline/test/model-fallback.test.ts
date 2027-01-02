import { modelLines, type PlannedTier, type StoredPlan } from "@melian-agent/core";
import { expect, it } from "vitest";
import { fallback as readFallback } from "../src/model-fallback.ts";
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
// In these examples the answer is the last reply. The reader test puts a compaction after it.
function fallback(run: Stage, stored: StoredPlan | undefined, options?: Parameters<typeof readFallback>[2]) {
	const answered = run.usage?.requests?.at(-1)?.model;
	return readFallback(run, stored, { ...(answered === undefined ? {} : { answered }), ...options });
}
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
	const other = { model: "other/typo", by: "melian.yaml" };
	expect(fallback(stage(finished), { ...plan, tiers: [{ ...route, unknown: [other] }] })).toEqual(expected);
	expect(
		fallback(stage(finished), { ...plan, tiers: [{ ...route, acceptOverridden: false, accept: [finished] }] }),
	).toBeUndefined();
	expect(
		fallback(stage(finished), {
			...plan,
			tiers: [{ ...route, acceptOverridden: false, accept: [wanted, finished] }],
		}),
	).toEqual(expected);
	expect(
		fallback(stage(finished), {
			...plan,
			tiers: [{ ...route, unknown: [other, { model: wanted, by: "melian.yaml" }] }],
		}),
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
				refused: [
					{ model: `${wanted} thinking=low`, reason: "usage limit reached, secret" },
					{ model: "other/second", reason: "401 unauthorized" },
				],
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

it("uses the first routed triage tier even when another tier lists the same model", () => {
	const run = { ...stage(finished), name: "melian.triage" };
	const routes: StoredPlan = {
		...plan,
		tiers: [
			{ ...route, tier: "heavy", wanted: "other/model" },
			route,
			{ ...route, tier: "light", status: "uncredentialed", wanted: "other/light" },
		],
	};
	expect(fallback(run, routes)).toEqual({ check: "triage", role: "triage", wanted, finished, cause: "no login" });
});

it("takes a folder's own lens route ahead of the tier and root lens of the same name", () => {
	const run = { ...stage(finished), coverage: { scope: "src", paths: ["src/a.ts"], nearer: [] } };
	const routes: StoredPlan = {
		tiers: [{ ...route, wanted: "other/tier" }],
		lenses: [
			...plan.lenses,
			{ name: "tests", scope: "src", levels: [{ level: "quick", route: true, tier: "medium" }] },
		],
		lensRoutes: [
			{ ...route, lens: "tests", scope: "", wanted: "other/root" },
			{ ...route, lens: "another", scope: "src", wanted: "other/lens" },
			{ ...route, lens: "tests", scope: "src" },
		],
	};
	expect(fallback(run, routes)).toEqual({ check: "lens.tests", role: "lens", wanted, finished, cause: "no login" });
});

it("keeps a successful retry on one model and a walkthrough out of the list", () => {
	for (const name of ["melian.verification.candidate", "melian.lens"])
		expect(fallback({ ...stage(wanted, wanted), name }, plan, { failure: "503 overloaded_error" })).toBeUndefined();
	expect(
		fallback({ ...stage(wanted, finished), name: "melian.walkthrough" }, plan, { failure: "503 overloaded_error" }),
	).toBeUndefined();
});

it("escapes control characters in every label on the terminal", () => {
	expect(
		modelLines([
			{ check: "lens.tests\n", role: "lens", wanted: "one/\u001b", finished: "two/\u202e", cause: "unknown" },
		]),
	).toEqual(["Fallback for tests\\u000a. one/\\u001b (unknown), finished on two/\\u202e."]);
});

it("requires the chosen route to explain the actual first request", () => {
	const run = stage(finished);
	const { wanted: _, ...unnamed } = route;
	const other = { model: "other/first", credential: "secret" };
	for (const tier of [
		unnamed,
		{ ...route, status: "uncredentialed" as const },
		{ ...route, models: [] },
		{ ...route, models: [other, ...route.models] },
		{ ...route, models: [...route.models, { ...other, model: wanted }] },
		{ ...route, acceptOverridden: false as const },
	])
		expect(fallback(run, { ...plan, tiers: [tier] })).toBeUndefined();
	expect(fallback(stage(finished, wanted), plan)).toBeUndefined();
	expect(fallback(run, { ...plan, tiers: [{ ...route, accept: [finished] }] })).toMatchObject({ cause: "no login" });
	expect(fallback(stage(wanted, finished), undefined, { failure: "503 overloaded_error" })).toMatchObject({
		wanted,
		finished,
		cause: "temporary",
	});
});

it("requires evidence for both ends of the change", () => {
	const decision = { decider: "test", questionSet: { name: "triage", version: "1" }, calibrated: false, answers: [] };
	const empty = { ...stage(), name: "melian.triage" };
	const refused = [{ model: wanted, reason: "401 unauthorized" }];
	expect(fallback(empty, plan, { decision: { ...decision, model: finished } })).toBeUndefined();
	expect(fallback(empty, plan, { decision: { ...decision, refused } })).toBeUndefined();
	expect(
		fallback({ ...stage("other/one", "other/two"), name: "melian.triage" }, undefined, {
			decision: { ...decision, refused, model: finished },
			failure: "503 overloaded_error",
		}),
	).toEqual({ check: "triage", role: "triage", wanted, finished, cause: "login refused" });
});

it("skips empty triage routes and takes light before medium and medium before heavy", () => {
	const run = { ...stage(finished), name: "melian.triage" };
	const light = { ...route, tier: "light" as const, wanted: "other/light" };
	const heavy = { ...route, tier: "heavy" as const, wanted: "other/heavy" };
	expect(fallback(run, { ...plan, tiers: [heavy, route, light] })?.wanted).toBe(light.wanted);
	expect(fallback(run, { ...plan, tiers: [heavy, route, { ...light, models: [] }] })?.wanted).toBe(wanted);
	expect(fallback(run, { ...plan, tiers: [heavy] })?.wanted).toBe(heavy.wanted);
	expect(fallback(run, undefined)).toBeUndefined();
});

it("selects the planner by name, scope, level and tier, and never invents a missing lens route", () => {
	const run = { ...stage(finished), role: "planner" as const };
	const routes: StoredPlan = {
		tiers: [{ ...route, tier: "light", wanted: "other/light" }, route],
		lenses: [
			{ name: "other", levels: [{ level: "quick", tier: "light" }] },
			{ name: "tests", scope: "src", levels: [{ level: "quick", tier: "light" }] },
			{
				name: "tests",
				levels: [
					{ level: "careful", tier: "light" },
					{ level: "quick", tier: "medium" },
				],
			},
		],
	};
	expect(fallback(run, routes)).toEqual({ check: "lens.tests", role: "planner", wanted, finished, cause: "no login" });
	expect(fallback({ ...run, subject: "tests@1@deep" }, routes)).toBeUndefined();
	expect(
		fallback(run, {
			...plan,
			lenses: [{ name: "tests", levels: [{ level: "quick", tier: "medium", route: true }] }],
		}),
	).toBeUndefined();
});
