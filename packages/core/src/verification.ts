import { createHash } from "node:crypto";
import Type, { type Static } from "typebox";
import { type Severity, severitySchema } from "./config.ts";
import type { ChoiceQuestion, QuestionSet } from "./decider.ts";
import { evidenceLocationSchema } from "./evidence.ts";
import type { Finding, MemberClaim, StoredFinding } from "./findings.ts";

const strict = { additionalProperties: false } as const;
const answer = Type.Union([Type.Literal("yes"), Type.Literal("no"), Type.Literal("unknown")]);
const reason = Type.String({ minLength: 1, maxLength: 2000, pattern: "\\S" });

/** The most bytes a verdict's reason, correction and lowering may take together as Melian stores them. */
export const maxVerdictTextBytes = 16_384;

/**
 * Why a verdict's text is past {@link maxVerdictTextBytes}, or `undefined` when it is not. It names fields and sizes and
 * quotes none of the text.
 */
export function verdictTextRefusal(verdict: {
	readonly reason: string;
	readonly correction?: string | undefined;
	readonly lower?: { readonly reason: string } | "none" | undefined;
}): string | undefined {
	const { reason, correction, lower } = verdict;
	const fields = [
		{ name: "reason", text: reason },
		{ name: "correction", text: correction },
		{ name: "lower.reason", text: typeof lower === "object" ? lower.reason : undefined },
	].flatMap(({ name, text }) =>
		text === undefined ? [] : [{ name, bytes: Buffer.byteLength(JSON.stringify(text)) }],
	);
	const total = fields.reduce((sum, { bytes }) => sum + bytes, 0);
	if (total <= maxVerdictTextBytes) return undefined;
	const sizes = fields.map(({ name, bytes }) => `${name} ${bytes} bytes`).join(", ");
	return `report_verdict was not recorded: its reason, correction and lowering take ${total} bytes as Melian stores them, and a verdict may take ${maxVerdictTextBytes}: ${sizes}. Shorten them and report the verdict again.`;
}

/** The JSON Schema of the verifier's `code`, `guard`, and `base` answers. */
export const verificationAnswersSchema = Type.Object({ code: answer, guard: answer, base: answer }, strict);

/**
 * The JSON Schema of the verifier's sameness answers: for each dismissed finding it was shown, by ID, whether the claim
 * is the same defect.
 */
export const verificationMatchesSchema = Type.Record(
	Type.String({ pattern: "^[0-9a-f]{16}$" }),
	Type.Union([Type.Literal("same"), Type.Literal("different")]),
	strict,
);

/** The JSON Schema of a {@link StoredLowering}: the lens's severity, the one the verifier lowered it to, and why. */
export const loweringSchema = Type.Object({ from: severitySchema, to: severitySchema, reason }, strict);

/**
 * The verifier's judgement, distinct from calibrated confidence. `answers` and `evidence`, the locations Melian read
 * back, are absent from a record written before Melian kept them. `lowered` is present only when the verifier proposed
 * a lowering and Melian accepted it. `choice` is present only when a report stated a choice of severity: `none` to keep
 * the lens's, `lowered` when Melian took the lowering, and `refused` when it refused it.
 */
export const verificationSchema = Type.Object(
	{
		verdict: Type.Union([Type.Literal("confirmed"), Type.Literal("plausible"), Type.Literal("refuted")]),
		reason,
		correction: Type.Optional(reason),
		answers: Type.Optional(verificationAnswersSchema),
		evidence: Type.Optional(Type.Array(evidenceLocationSchema, { minItems: 1 })),
		lowered: Type.Optional(loweringSchema),
		choice: Type.Optional(Type.Union([Type.Literal("none"), Type.Literal("lowered"), Type.Literal("refused")])),
		matches: Type.Optional(verificationMatchesSchema),
		executor: Type.Literal("llm"),
		model: Type.String({ pattern: "^[^/\\s]+/[^\\s]+$" }),
		version: Type.String({ minLength: 1 }),
	},
	strict,
);

/** A sighting's stored verification outcome. */
export type Verification = Static<typeof verificationSchema>;

/** A lowering as a verification record stores it. */
export type StoredLowering = Static<typeof loweringSchema>;

const verdictStrength: Readonly<Record<Verification["verdict"], number>> = { confirmed: 2, plausible: 1, refuted: 0 };
const severities: readonly Severity[] = ["P0", "P1", "P2", "P3", "nit"];

/** What a {@link Lowering} is checked against. */
export interface LoweringFields {
	/** The severity the claim's lens reported. */
	readonly from: Severity;
	/** The severity the verifier proposes. */
	readonly to: Severity;
	readonly verdict: Verification["verdict"];
	/** The claim's rule. */
	readonly rule: string;
	/** Whether a static, guardrail, or mutation check reported the defect too. */
	readonly coReported: boolean;
	/** The severities the table in force at the finding's path resolves `silent`; `undefined` when Melian could not read it. */
	readonly silent: readonly Severity[] | undefined;
	/** How many evidence locations at the head Melian read back. Lines only the base holds show nothing the head has. */
	readonly evidence: number;
	readonly executor: "llm" | "decision-model";
}

/** The rule every lens reports an instruction found in reviewed content under. */
export const injectionAttemptRuleId = "melian/injection-attempt";

/** The rule every lens reports a real defect under when none of its own rules fits it. */
export const otherDefectRuleId = "melian/other-defect";

/**
 * The rule a finding under {@link otherDefectRuleId} is stored under: the catch-all with the reporting lens's name, so
 * two lenses' catch-all findings on one line are two findings, and nothing the model wrote enters the finding's ID.
 */
export function otherDefectRuleOf(lens: string): string {
	return `${otherDefectRuleId}:${lens}`;
}

/**
 * The checks whose every claim the trust floor protects: a verifier that lowers or refutes one leaves it held at
 * acknowledgement. `lens.trust-boundary-probes` is Melian's own probing lens, until a level that probes also reads.
 */
export const trustFloorChecks: ReadonlySet<string> = new Set(["lens.trust-boundary", "lens.trust-boundary-probes"]);

/** The rule for a missing or weak test of code that guards trust or stored data, the only test gap the trust floor protects. */
export const untestedSafeguardRuleId = "untested-safeguard";

/** Whether the trust floor protects a claim that `check` makes under `ruleId`, so one a verifier refuted may still need a person. */
export const trustFloorProtects = (check: string, ruleId: string): boolean =>
	trustFloorChecks.has(check) ||
	// What the tests lens finds beside test gaps, which the maintainer ruled stays protected.
	[untestedSafeguardRuleId, otherDefectRuleOf("tests"), injectionAttemptRuleId].includes(ruleId);

/** A verifier's proposal to lower one claim's severity, held against the fence. */
export class Lowering {
	readonly fields: LoweringFields;

	constructor(fields: LoweringFields) {
		this.fields = fields;
	}

	/** Why the fence refuses the lowering, or `undefined` when it holds. A refused lowering leaves the lens's severity. */
	refusal(): string | undefined {
		const { from, to, verdict, rule, coReported, silent, evidence, executor } = this.fields;
		if (executor !== "llm") return "only the LLM verifier may lower a severity";
		if (verdict === "refuted") return "a lowering rides only on a confirmed or plausible verdict";
		if (rule === injectionAttemptRuleId) return `a ${injectionAttemptRuleId} finding is never lowered`;
		if (coReported) return "a deterministic check reported this defect too, so its severity stands";
		if (from === "P0") return "a P0 is never lowered";
		if (to === "nit") return "nothing is lowered to nit";
		if (severities.indexOf(to) !== severities.indexOf(from) + 1)
			return `a lowering is one step, P1 to P2 or P2 to P3; ${from} to ${to} is not`;
		if (silent === undefined) return "Melian could not read the resolution table at the finding's path";
		if (silent.includes(to)) return `the table in force at the finding's path resolves ${to} silent`;
		if (evidence === 0)
			return "a lowering needs evidence locations at the head naming the code that narrows the failure";
		return undefined;
	}
}

/** One claim's stored verification record, as later reports of the same claim meet it. */
export class VerificationRecord {
	readonly stored: Verification | undefined;

	constructor(stored: Verification | undefined) {
		this.stored = stored;
	}

	/**
	 * Whether `report` replaces the stored report: none is stored, `report` is it again, as a replay sends it, or its
	 * verdict is stronger.
	 */
	whole(report: Verification): boolean {
		const { stored } = this;
		return (
			stored === undefined ||
			JSON.stringify(stored) === JSON.stringify(withDifferent(report, stored)) ||
			verdictStrength[report.verdict] > verdictStrength[stored.verdict]
		);
	}

	/**
	 * Whether `report` states the choice of severity its claim's stored report left unstated, at the same verdict, or
	 * restates the choice, lowering and evidence the stored report holds. Such a replay changes nothing: its reason and
	 * answers are not taken, and the first report's stand.
	 */
	chooses(report: Verification): boolean {
		const { stored } = this;
		if (stored === undefined || report.choice === undefined || report.verdict !== stored.verdict) return false;
		if (stored.choice === undefined) return true;
		return (
			stored.choice === report.choice &&
			JSON.stringify(stored.lowered) === JSON.stringify(report.lowered) &&
			(report.lowered === undefined || JSON.stringify(stored.evidence) === JSON.stringify(report.evidence))
		);
	}

	/**
	 * Why `report` cannot follow the stored report of its claim, or `undefined` when it may: it replaces the stored
	 * report, it states the choice of severity the stored report did not, or it answers `different` for a dismissed
	 * finding the stored report did not. Otherwise the first report stands, so a second call cannot overwrite its reason
	 * or undo its lowering.
	 */
	refusal(report: Verification): string | undefined {
		const { stored } = this;
		if (stored === undefined || this.whole(report) || this.chooses(report)) return undefined;
		if (
			Object.entries(report.matches ?? {}).some(
				([id, answer]) => answer === "different" && stored.matches?.[id] !== "different",
			)
		)
			return undefined;
		const lowered = stored.lowered === undefined ? "" : `, lowered ${stored.lowered.from} to ${stored.lowered.to}`;
		// A replay of a report kept for its different answers alone finds them stored, so it says they were recorded.
		const recorded = Object.values(report.matches ?? {}).includes("different")
			? "; its different sameness answers are recorded"
			: "";
		return `this claim is already judged ${stored.verdict}${lowered}, and a later report of it is taken only at a stronger verdict, to state a choice of severity no earlier report stated, or for a different sameness answer it lacks, so the first report stands with its reason${recorded}`;
	}

	/**
	 * Takes `report` after the stored one: the record that stands, and what of the report was kept, `whole`, its `choice`
	 * of severity, nothing new for a choice already `chosen`, or its `different` sameness `answers` alone. Throws `RangeError` with the
	 * {@link refusal} of a report that may not follow.
	 */
	take(report: Verification): { kept: Verification; taken: "whole" | "choice" | "chosen" | "answers" } {
		const refusal = this.refusal(report);
		if (refusal !== undefined) throw new RangeError(refusal);
		const taken = this.whole(report)
			? "whole"
			: this.chooses(report)
				? this.stored?.choice === undefined
					? "choice"
					: "chosen"
				: "answers";
		return { kept: this.after(report), taken };
	}

	/**
	 * The record that stands once `refusal` takes `report`: `report` when it replaces the stored report; the stored
	 * report with `report`'s choice, and the lowering and evidence that choice carries, when it states the choice; and
	 * the stored report otherwise. A `different` sameness answer from either wins, so no report takes one back.
	 */
	after(report: Verification): Verification {
		const { stored } = this;
		if (stored === undefined) return report;
		if (this.whole(report)) return withDifferent(report, stored);
		if (!this.chooses(report)) return withDifferent(stored, report);
		const { lowered, evidence, choice } = report;
		return withDifferent(
			{ ...stored, choice: choice!, ...(lowered === undefined ? {} : { lowered, evidence: evidence! }) },
			report,
		);
	}
}

const withDifferent = (kept: Verification, other: Verification): Verification => {
	const different = Object.entries(other.matches ?? {}).filter(([, answer]) => answer === "different");
	return different.length === 0 ? kept : { ...kept, matches: { ...kept.matches, ...Object.fromEntries(different) } };
};

/** The questions both verification executors answer for each claim. */
export const verificationQuestions: readonly ChoiceQuestion[] = [
	{ id: "code", text: "Does the code at the location do what the claim says?", options: ["yes", "no", "unknown"] },
	{ id: "guard", text: "Does a guard prevent the failure?", options: ["yes", "no", "unknown"] },
	{ id: "base", text: "Was the failure there before the change?", options: ["yes", "no", "unknown"] },
	{ id: "verdict", text: "What is the verdict?", options: ["confirmed", "plausible", "refuted"] },
];

/** The versioned question set, also usable by the decision-model executor. */
export const verificationQuestionSet: QuestionSet = {
	name: "verification",
	version: createHash("sha256").update(JSON.stringify(verificationQuestions)).digest("hex").slice(0, 16),
};

/** Fixed per-candidate limits until configurable verifier budgets arrive. */
export const verificationBudget = { tokens: 300_000, tools: 60 } as const;

/** One merged defect and the lens sightings the verifier judges separately. */
export type StoredVerificationState = { speaker: StoredFinding; claims: MemberClaim[] };

/** A candidate's speaker and claims, without static or guardrail reports. */
export class VerificationState {
	readonly speaker: StoredFinding;
	readonly claims: readonly MemberClaim[];

	private constructor(stored: StoredVerificationState) {
		this.speaker = stored.speaker;
		this.claims = stored.claims;
	}

	/** Builds a candidate from its speaker, retaining one claim per lens sighting. */
	static from(speaker: Finding): VerificationState {
		const seen = new Set<string>();
		const claims = [...speaker.claims(), ...(speaker.properties.otherClaims ?? [])].filter((claim) => {
			const key = JSON.stringify([claim.id, claim.source.check, claim.source.version]);
			if (!claim.source.check.startsWith("lens.") || seen.has(key)) return false;
			seen.add(key);
			return true;
		});
		return new VerificationState({ speaker: speaker.toJSON(), claims });
	}

	/** The candidate as JSON for a durable task. */
	toJSON(): StoredVerificationState {
		// Severity belongs on the verifier's trusted labels, outside the quoted claim data.
		return {
			speaker: structuredClone(this.speaker),
			claims: structuredClone(this.claims.map(({ severity: _, ...claim }) => claim)),
		};
	}
}
