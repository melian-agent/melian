import { expect, it } from "vitest";
import { publicVerdict } from "./round.mjs";

const verdict = { status: "passed", blocking: false, findings: { block: [], acknowledge: [] }, notRun: [] };
const read = (value) => publicVerdict(JSON.stringify(value));
const report = (...stages) => read({ ...verdict, telemetry: { run: { stages } } });
const row = { name: "lens tests", level: "deep", tokens: 12, cost: 0.25 };

it("sums every paid stage once and discloses only known names and levels on both reads", () => {
	const value = report(
		{ name: "triage", tokens: 10, cost: 1 },
		{ ...row, name: "lens tests planner", outcome: "failed" },
		{ ...row, name: "lens tests prober", level: "quick" },
		{ ...row, outcome: "skipped" },
		{ ...row, name: "lens contracts", level: "careful", tokens: 0, cost: 0 },
		{ ...row, name: "lens design", level: "unknown" },
		{ ...row, name: "lens tests secret", level: "secret" },
		{ name: "lens design", level: "quick", outcome: "skipped" },
		{ name: "lens tests", level: "careful", outcome: "reused" },
		{ name: "preparation", durationMs: 10 },
	);
	expect(value.reviewers).toStrictEqual([
		{ name: "lens tests", levels: ["quick", "deep"], tokens: 36, cost: 0.75 },
		{ name: "lens contracts", levels: ["careful"], tokens: 0, cost: 0 },
		{ name: "lens design", levels: [], tokens: 12, cost: 0.25 },
		{ name: "Other work", levels: [], tokens: 22, cost: 1.25 },
	]);
	expect(read(value)).toStrictEqual(value);
});

it("rejects a malformed part even when the total looks valid", () => {
	for (const [stages, expected] of [
		[[null, row], { tokens: 12, cost: 0.25 }],
		[[row, { ...row, cost: undefined }], { tokens: 24 }],
		[
			[
				{ ...row, tokens: 0.5 },
				{ ...row, tokens: 0.5 },
			],
			{ cost: 0.5 },
		],
		[[row, { ...row, tokens: -1 }], { cost: 0.5 }],
		[[row, { ...row, cost: -0.1 }], { tokens: 24 }],
		[[row, { ...row, usageIncomplete: true }], {}],
		[[{ ...row, tokens: "1", cost: "1" }], {}],
		[
			[
				{ ...row, tokens: Number.MAX_SAFE_INTEGER, cost: Number.MAX_VALUE },
				{ ...row, cost: Number.MAX_VALUE },
			],
			{},
		],
		[[{ name: "lens tests", level: "deep", outcome: "ran" }], {}],
	]) {
		const value = report(...stages);
		expect(value.reviewers).toStrictEqual([{ name: "lens tests", levels: ["deep"], ...expected }]);
		expect(read(value).reviewers).toStrictEqual(value.reviewers);
	}
});

it("keeps incomplete other work on the second read and ignores work with no spend", () => {
	const value = report(row, { name: "triage", usageIncomplete: true });
	expect(value.reviewers.at(-1)).toStrictEqual({ name: "Other work", levels: [] });
	expect(read(value).reviewers).toStrictEqual(value.reviewers);
	expect(report({ name: "lens tests", outcome: "reused" }).reviewers).toBeUndefined();
	for (const telemetry of [undefined, {}, { run: { stages: "secret" } }])
		expect(read({ ...verdict, telemetry }).reviewers).toBeUndefined();
});

it("keeps other work even when it reports only one figure", () => {
	for (const part of [{ tokens: 1 }, { cost: 0.5 }]) {
		const value = report(row, { name: "triage", ...part });
		expect(value.reviewers.at(-1)).toStrictEqual({ name: "Other work", levels: [], ...part });
		expect(read(value)).toStrictEqual(value);
	}
});
