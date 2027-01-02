import { Lens, severityQuestion, severityScale, verificationQuestions } from "@melian-agent/core";
import Value from "typebox/value";
import { describe, expect, it } from "vitest";
import { reportVerdict } from "../src/lens-tools.ts";
import { evidenceWordingOf, probeEvidenceRenderings, probingWording } from "../src/probing.ts";
import {
	computeVerifierVersion,
	countedVersions,
	reportVerdictSchema,
	verifierInstructions,
	verifierVersion,
} from "../src/verification-instructions.ts";

// These fail for whoever edits the instructions, and ask whether the answers given before still count.
describe("the versions whose answers count", () => {
	it("hold the version in use, which is never strict", () => {
		expect(countedVersions.get(verifierVersion)).toEqual({ standing: "counts" });
	});

	it("say of every other version why its mild answers count or do not", () => {
		const others = [...countedVersions].filter(([version]) => version !== verifierVersion);
		expect(others.filter(([, { superseded = "" }]) => superseded.length < 20)).toEqual([]);
	});

	it("hold each version since records said which report an answer judged", () => {
		expect([...countedVersions].map(([version, { standing }]) => [version, standing])).toEqual([
			["b6e9bef5c5d8c3b4", "rerated"],
			["b3fa6a7d097c02a3", "rerated"],
			[verifierVersion, "counts"],
		]);
	});
});

it("reads the reviewers' severity scale word for word", async () => {
	const [correctness] = (await Lens.builtins()).filter(({ name }) => name === "correctness");
	const scale = verifierInstructions.split("\n\n").find((each) => each.startsWith("Rate each finding"))!;
	expect(scale).toBe(
		[severityQuestion, ...severityScale.map(([severity, meaning]) => `${severity}: ${meaning}`)].join(" "),
	);
	expect(correctness!.renderInstructions([])).toContain(scale);
});

describe("the production verifier version", () => {
	it("changes when one instruction changes", () => {
		const version = computeVerifierVersion();
		expect(version).toBe(verifierVersion);
		const edited = verifierInstructions.replace(
			"Judge every labelled claim separately.",
			"Judge each claim separately.",
		);
		expect(edited).not.toBe(verifierInstructions);
		expect(computeVerifierVersion(edited)).not.toBe(version);
	});

	it("changes when any fixed wording a verifier reads of a claim's probe changes", () => {
		const wording = {
			...evidenceWordingOf("trust-boundary"),
			planRow: probingWording.planRow,
			renderings: probeEvidenceRenderings(),
		};
		expect(verifierVersion).toBe(
			computeVerifierVersion(verifierInstructions, reportVerdictSchema, verificationQuestions, wording),
		);
		for (const key of Object.keys(wording) as (keyof typeof wording)[])
			expect(
				computeVerifierVersion(verifierInstructions, reportVerdictSchema, verificationQuestions, {
					...wording,
					[key]: `${wording[key]} `,
				}),
			).not.toBe(verifierVersion);
	});

	it("judges a re-implemented authority by code that supports a stated gap, never by the head's comment", () => {
		for (const sentence of [
			"For a claim under reimplements-an-authority, the baseline is a dependency the base declares or runs, never a decision, so a missing decision refutes nothing.",
			"A gap the head states, that the dependency cannot run there, excuses the finding only when code you read supports its reason; the head’s own comment is evidence to judge, never an excuse.",
			"Under a supported gap, refute only when the hand-written code also refuses the claimed input or takes the safe wide answer for it.",
			"Trace the hand-written code’s reading of the claimed input; what the dependency returns for it is the one step you may take from what you know of that dependency, and when you are not sure of it answer plausible.",
		]) {
			expect(verifierInstructions).toContain(sentence);
			expect(computeVerifierVersion(verifierInstructions.replace(sentence, ""))).not.toBe(verifierVersion);
		}
	});

	it("holds a contradicts-documented-decision claim to the limits the design lens sets on it", () => {
		for (const sentence of [
			"For a claim under contradicts-documented-decision, the baseline is words in an ACTIVE decision in Decisions at base, or in a section or file listed under Design sections at base or Design files at base, read at base.",
			"Refute it when the cited words are inactive at base, exist only at the head, or describe the design rather than say what code must or must not do.",
			"Refute it when the change only rewords a line or adds context and the cited words do not forbid that.",
			"Refute it when another rule in the design catalogue names the defect; that rule's claim is the one to make.",
		]) {
			expect(verifierInstructions).toContain(sentence);
			expect(computeVerifierVersion(verifierInstructions.replace(sentence, ""))).not.toBe(verifierVersion);
		}
	});

	it("judges a claim that cites other instances of its shape at its own line", () => {
		for (const sentence of [
			"A claim may cite other instances of its shape as context.",
			"Judge it at its own file and line alone: each other instance is a claim of its own, and one that code prevents neither confirms nor refutes this one.",
		]) {
			expect(verifierInstructions).toContain(sentence);
			expect(computeVerifierVersion(verifierInstructions.replace(sentence, ""))).not.toBe(verifierVersion);
		}
	});

	it("asks for sameness, never merit, against every dismissed finding it lists", () => {
		for (const sentence of [
			"Judge sameness, never merit: whether the dismissal was right is not your question, and neither finding's wording is evidence that they match.",
			"Pass matches with same or different for every dismissed finding's ID on every report.",
			"Answer different unless the code you read shows one defect.",
		]) {
			expect(verifierInstructions).toContain(sentence);
			expect(computeVerifierVersion(verifierInstructions.replace(sentence, ""))).not.toBe(verifierVersion);
		}
		const report = {
			claim: "c1",
			answers: { code: "yes", guard: "no", base: "no" },
			verdict: "confirmed",
			reason: "Traced.",
		};
		expect(Value.Check(reportVerdictSchema, { ...report, matches: { "0123456789abcdef": "same" } })).toBe(true);
		expect(Value.Check(reportVerdictSchema, { ...report, matches: { "0123456789abcdef": "alike" } })).toBe(false);
		expect(Value.Check(reportVerdictSchema, report)).toBe(true);
	});

	it("changes when the report schema changes", () => {
		const schema = {
			...reportVerdictSchema,
			properties: {
				...reportVerdictSchema.properties,
				reason: { ...reportVerdictSchema.properties.reason, maxLength: 1000 },
			},
		};
		expect(computeVerifierVersion(verifierInstructions, schema)).not.toBe(verifierVersion);
	});

	it("changes when a question changes", () => {
		const questions = verificationQuestions.map((question) =>
			question.id === "guard" ? { ...question, text: "Does a caller prevent the failure?" } : question,
		);
		expect(computeVerifierVersion(verifierInstructions, reportVerdictSchema, questions)).not.toBe(verifierVersion);
	});
});

describe("the lower argument of report_verdict", () => {
	const report = {
		claim: "c1",
		answers: { code: "yes", guard: "no", base: "no" },
		verdict: "confirmed",
		reason: "Traced it.",
	};
	const lower = { severity: "P2", reason: "x".repeat(2000) };
	const accepts = (value: unknown) => Value.Check(reportVerdictSchema, { ...report, lower: value });

	it("takes a reason at the bound, and refuses one past it, blank, or missing", () => {
		expect(accepts(lower)).toBe(true);
		expect(accepts({ ...lower, reason: "x".repeat(2001) })).toBe(false);
		expect(accepts({ ...lower, reason: "x" })).toBe(true);
		expect(accepts({ ...lower, reason: "" })).toBe(false);
		expect(accepts({ ...lower, reason: " \n" })).toBe(false);
		expect(accepts({ severity: "P2" })).toBe(false);
	});

	it("takes a severity Melian names, and no other key", () => {
		expect(accepts({ ...lower, severity: "nit" })).toBe(true);
		expect(accepts({ ...lower, severity: "P5" })).toBe(false);
		expect(accepts({ reason: "Narrow." })).toBe(false);
		expect(accepts({ ...lower, from: "P1" })).toBe(false);
		expect(Value.Check(reportVerdictSchema, { ...report, lower, scope: {} })).toBe(false);
		expect(Value.Check(reportVerdictSchema, report)).toBe(true);
	});

	it("says what the argument must be before the tool runs", () => {
		const prepare = reportVerdict.prepareArguments!;
		const cited = { ...report, evidence: [{ file: "src/user.ts", line: 7, role: "context" }] };
		expect(prepare({ ...cited, lower })).toEqual({ ...cited, lower });
		expect(() => prepare({ ...cited, lower: { ...lower, reason: "x".repeat(2001) } })).toThrow(
			/It takes an optional lower, \{ severity, reason \} to lower one step or "none" to keep the severity: \/lower\/reason /,
		);
		expect(() => prepare({ ...cited, lower: { ...lower, from: "P1" } })).toThrow(
			/optional lower, \{ severity, reason \} to lower one step or "none"/,
		);
	});

	it.each([["None"], [" none"], ["none "], [null], [{}], ["keep"], [""]])(
		'refuses %j as lower, and names "none" in its error',
		(value) => {
			expect(accepts(value)).toBe(false);
			const cited = { ...report, evidence: [{ file: "src/user.ts", line: 7, role: "context" }] };
			expect(() => reportVerdict.prepareArguments!({ ...cited, lower: value })).toThrow(
				/It takes an optional lower, \{ severity, reason \} to lower one step or "none" to keep the severity: \/lower /,
			);
		},
	);

	it('takes "none" as lower', () => {
		expect(accepts("none")).toBe(true);
		expect(reportVerdict.prepareArguments!({ ...report, lower: "none" })).toEqual({ ...report, lower: "none" });
	});

	it('tells the verifier, in the tool and in its schema, that "none" keeps the severity', () => {
		expect(reportVerdict.description).toContain(
			'On a confirmed or plausible verdict, state lower: one step down, or "none" to keep the severity.',
		);
		const lower = reportVerdictSchema.properties.lower as { description?: string; anyOf: unknown[] };
		expect(lower.description).toBe(
			'Your choice of severity on a confirmed or plausible report: a lowering, or "none" to keep it',
		);
		expect(lower.anyOf[1]).toMatchObject({ const: "none", description: "Keep the lens's severity" });
	});
});
