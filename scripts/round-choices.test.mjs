import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { parse } from "yaml";
import { publicVerdict, RoundComment } from "./round.mjs";

const verdict = { status: "passed", blocking: false, findings: { block: [], acknowledge: [] }, notRun: [] };
const read = (value) => publicVerdict(JSON.stringify(value));
const choice = {
	check: "lens.tests",
	role: "lens",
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
	);
	expect(value.fallbacks).toStrictEqual([choice, second]);
	expect(value).not.toHaveProperty("triageFailed");
	expect(JSON.stringify(value)).not.toContain("secret");
	expect(read(value)).toStrictEqual(value);
	const text = body(read(value));
	expect(text).toContain(
		"Verdict: passed\nFallback for contracts, tests. openai-codex/gpt-5.6-terra (no login), finished on anthropic/claude-sonnet-5-5.\n",
	);
	expect(text).not.toContain("walkthrough");
	expect(text).not.toContain("Triage failed");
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
it("groups roles only when the models and cause match", () => {
	const values = [
		{ ...choice, role: "planner", cause: "withdrawn" },
		{ ...choice, role: "planner", cause: "withdrawn" },
		{ ...choice, role: "prober", cause: "withdrawn" },
		{ ...choice, check: "triage", role: "triage", cause: "login refused" },
		{ ...choice, check: "verifier", role: "verifier", cause: "limit reached" },
	];
	const report = review(...values.map(stage));
	expect(report.fallbacks).toStrictEqual(values);
	expect(read(report)).toStrictEqual(report);
	expect(
		body(report)
			.split("\n")
			.filter((line) => line.includes("Fallback for")),
	).toEqual([
		"Fallback for tests planner, tests prober. openai-codex/gpt-5.6-terra (withdrawn), finished on anthropic/claude-sonnet-5-5.",
		"Fallback for triage. openai-codex/gpt-5.6-terra (login refused), finished on anthropic/claude-sonnet-5-5.",
		"Fallback for verifier. openai-codex/gpt-5.6-terra (limit reached), finished on anthropic/claude-sonnet-5-5.",
	]);
});

it("recognises every model the committed routes ask and no fields supplied by a provider", () => {
	const policy = parse(readFileSync(new URL("../melian.yaml", import.meta.url), "utf8"));
	const routes = [
		...Object.values(policy.models),
		...Object.values(policy.lenses).flatMap((lens) => lens.route ?? []),
	];
	for (const route of routes) {
		for (const entry of [route.model, ...(route.fallbacks ?? []), ...(route.accept ?? [])].filter(Boolean)) {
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
// TelemetryReader decides whether a stage finished. The public copy checks only the supplied labels.
it("prints no fallback for malformed rows or a missing choice", () => {
	for (const row of [null, { name: "melian.triage", outcome: "completed" }]) {
		expect(review(row)).toStrictEqual(read(verdict));
	}
	expect(read({ ...verdict, telemetry: { stages: {} } })).toStrictEqual(read(verdict));
	expect(read({ ...verdict, triageFailed: true })).toStrictEqual(read(verdict));
	expect(body(read(verdict))).not.toContain("Fallback for");
});

it("keeps different first and finished models apart even for the same cause", () => {
	const text = body(
		review(
			stage(choice),
			stage({ ...choice, check: "lens.contracts", wanted: "openai-codex/gpt-6.1-sol" }),
			stage({ ...choice, check: "lens.design", finished: "anthropic/claude-opus-5-5" }),
		),
	);
	expect(text.split("\n").filter((line) => line.startsWith("Fallback for"))).toEqual([
		"Fallback for tests. openai-codex/gpt-5.6-terra (no login), finished on anthropic/claude-sonnet-5-5.",
		"Fallback for contracts. openai-codex/gpt-6.1-sol (no login), finished on anthropic/claude-sonnet-5-5.",
		"Fallback for design. openai-codex/gpt-5.6-terra (no login), finished on anthropic/claude-opus-5-5.",
	]);
});

it("keeps every closed cause, discards a mismatched role and ignores extra fields on the second read", () => {
	const choices = [
		"no login",
		"not in the catalogue",
		"withdrawn",
		"limit reached",
		"login refused",
		"content refused",
		"temporary",
		"unknown",
	].map((cause) => ({ ...choice, cause }));
	const raw = choices.map((value) => ({ ...value, reason: "secret", detail: "secret", responseModel: "secret" }));
	const mixed = [null, { ...choice, role: "verifier" }, ...raw, { ...choice, check: "verifier", role: "triage" }];
	expect(review(...mixed.map(stage)).fallbacks).toStrictEqual(choices);
	expect(read({ ...verdict, fallbacks: mixed }).fallbacks).toStrictEqual(choices);
	expect(read({ ...verdict, telemetry: { stages: [] }, fallbacks: raw })).toStrictEqual(read(verdict));
	expect(
		body(review(...raw.map(stage)))
			.split("\n")
			.filter((line) => line.startsWith("Fallback for")),
	).toHaveLength(choices.length);
});
