import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { parse } from "yaml";
import { publicVerdict, RoundComment } from "./round.mjs";

const verdict = { status: "passed", blocking: false, findings: { block: [], acknowledge: [] }, notRun: [] };
const read = (value) => publicVerdict(JSON.stringify(value));
const choice = {
	check: "lens.tests",
	role: "lens",
	tier: "medium",
	wanted: "openai-codex/gpt-5.6-terra",
	finished: "anthropic/claude-sonnet-5-5",
	cause: "no login",
};
const stage = (fallback) => ({ name: "melian.lens", outcome: "completed", fallback });
const review = (...stages) => read({ ...verdict, telemetry: { stages } });
const body = (value) =>
	new RoundComment({
		verdict: value,
		exitCode: "0",
		current: { base: "a", head: "b" },
		base: "a",
		head: "b",
		mergeBase: "a",
		reviewed: { base: "a", head: "b" },
	}).body();
it("prints a missing login near the verdict, naming only the reviewers that moved", () => {
	const second = { ...choice, check: "lens.contracts" };
	const value = review(
		stage({ ...choice, error: "secret", responseModel: "secret", detail: "secret", refused: [{ reason: "secret" }] }),
		stage(second),
		stage(undefined),
		{ name: "melian.triage", outcome: "failed", error: "secret" },
		{ name: "melian.walkthrough", outcome: "failed" },
	);
	expect(value.fallbacks).toStrictEqual([choice, second]);
	expect(value.triageFailed).toBe(true);
	expect(JSON.stringify(value)).not.toContain("secret");
	expect(read(value)).toStrictEqual(value);
	const text = body(read(value));
	expect(text).toContain(
		"Verdict: passed\nMedium fallback for contracts, tests. openai-codex/gpt-5.6-terra (no login), finished on anthropic/claude-sonnet-5-5.\nTriage failed. The review used the default levels.\n",
	);
	expect(text).not.toContain("walkthrough");
});
it("rejects every unknown field value on either read and drops walkthroughs", () => {
	expect(review(stage({ ...choice, check: "triage", role: "verifier" }))).toStrictEqual(read(verdict));
	for (const key of Object.keys(choice)) {
		for (const value of ["secret", null, [choice[key]], { secret: true }]) {
			const bad = { ...choice, [key]: value };
			expect(review(stage(bad))).toStrictEqual(read(verdict));
			expect(read({ ...verdict, fallbacks: [bad] })).toStrictEqual(read(verdict));
		}
	}
	for (const fallbacks of [[null], {}, "secret", [{ ...choice, role: "walkthrough", check: "walkthrough" }]]) {
		expect(read({ ...verdict, fallbacks, triageFailed: "secret" })).toStrictEqual(read(verdict));
	}
});
it("keeps each route, role and cause separate", () => {
	const values = [
		{ ...choice, role: "planner", cause: "withdrawn" },
		{ ...choice, role: "prober", cause: "withdrawn" },
		{ ...choice, check: "triage", role: "triage", tier: "light", cause: "login refused" },
		{ ...choice, check: "verifier", role: "verifier", tier: "verifier", cause: "limit reached" },
	];
	const report = review(...values.map(stage));
	expect(report.fallbacks).toStrictEqual(values);
	expect(read(report)).toStrictEqual(report);
	expect(
		body(report)
			.split("\n")
			.filter((line) => line.includes("fallback for")),
	).toEqual([
		"Medium fallback for tests planner. openai-codex/gpt-5.6-terra (withdrawn), finished on anthropic/claude-sonnet-5-5.",
		"Medium fallback for tests prober. openai-codex/gpt-5.6-terra (withdrawn), finished on anthropic/claude-sonnet-5-5.",
		"Light fallback for triage. openai-codex/gpt-5.6-terra (login refused), finished on anthropic/claude-sonnet-5-5.",
		"Verifier fallback for verifier. openai-codex/gpt-5.6-terra (limit reached), finished on anthropic/claude-sonnet-5-5.",
	]);
});

it("recognises every model the committed routes ask and no fields supplied by a provider", () => {
	const policy = parse(readFileSync(new URL("../melian.yaml", import.meta.url), "utf8"));
	const routes = [
		...Object.values(policy.models),
		...Object.values(policy.lenses).flatMap((lens) => lens.route ?? []),
	];
	for (const route of routes) {
		for (const entry of [route.model, ...route.fallbacks]) {
			const model = entry.model ?? entry;
			const value = {
				...choice,
				wanted: model,
				finished: model === choice.finished ? choice.wanted : choice.finished,
			};
			expect(review(stage(value)).fallbacks).toEqual([value]);
		}
	}
});
it("reports only failed triage, even with a malformed or missing row", () => {
	for (const row of [
		null,
		{ name: "melian.triage", outcome: "completed" },
		{ name: "melian.walkthrough", outcome: "failed" },
	]) {
		expect(review(row)).toStrictEqual(read(verdict));
	}
	expect(read({ ...verdict, telemetry: { stages: {} } })).toStrictEqual(read(verdict));
	expect(read({ ...verdict, triageFailed: true })).toStrictEqual({ ...read(verdict), triageFailed: true });
	expect(body(read(verdict))).not.toContain("fallback");
});
