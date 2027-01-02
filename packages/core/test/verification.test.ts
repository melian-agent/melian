import {
	Adjudication,
	type CheckRecord,
	defaultConfig,
	Finding,
	Lowering,
	type LoweringFields,
	loweringSchema,
	Merge,
	trustFloorProtects,
	Verdict,
	type Verification,
	VerificationRecord,
	VerificationState,
	verificationAnswersSchema,
	verificationSchema,
} from "@melian-agent/core";
import Value from "typebox/value";
import { describe, expect, it } from "vitest";
import { evalInput } from "./fixtures/findings.ts";

const verification: Verification = {
	verdict: "confirmed",
	reason: "Traced the failure.",
	executor: "llm",
	model: "fake/model",
	version: "v1",
};
const finding = (check: string, verdict?: Verification) =>
	Finding.create({
		...evalInput,
		resolution: undefined,
		source: { check, version: "v1@careful" },
		failureScenario: "An empty input fails.",
		verification: verdict,
	});

describe("verification state and schema", () => {
	it("round trips verification without changing identity or confidence", () => {
		const plain = finding("lens.a");
		const verified = finding("lens.a", verification);
		expect(Finding.parse(verified.toJSON()).properties.verification).toEqual(verification);
		expect(verified.id).toBe(plain.id);
		expect(verified.properties.confidence).toBe(plain.properties.confidence);
		for (const invalid of [
			{ ...verification, reason: "x".repeat(2001) },
			{ ...verification, verdict: "maybe" },
			{ ...verification, model: "missing-provider" },
		]) {
			expect(() =>
				Finding.parse({ ...verified.toJSON(), properties: { ...verified.properties, verification: invalid } }),
			).toThrow();
		}
	});

	it("uses exactly adjudication's grouping and preserves every lens claim", () => {
		const findings = [
			finding("lens.a"),
			Finding.create({
				...evalInput,
				rule: "other",
				source: { check: "lens.b", version: "v1@deep" },
				failureScenario: "Another input fails.",
			}),
		];
		const merged = new Merge(findings, defaultConfig).defects();
		expect(merged).toEqual(new Adjudication({ findings, config: defaultConfig, checks: [], manifest: [] }).defects());
		expect(merged).toHaveLength(1);
		expect(VerificationState.from(merged[0]!.speaker).claims).toHaveLength(2);
	});

	it("keeps the strongest judgement across sightings", () => {
		const refuted = finding("lens.a", { ...verification, verdict: "refuted" });
		const confirmed = finding("lens.b", verification);
		expect(refuted.mergeClaims([refuted, confirmed]).verification?.verdict).toBe("confirmed");
		expect(
			refuted.mergeClaims([refuted, finding("lens.b", { ...verification, verdict: "plausible" })]).verification
				?.verdict,
		).toBe("plausible");
	});

	it("static and guardrail members carry no verification claim", () => {
		expect(VerificationState.from(finding("static.tsc")).claims).toEqual([]);
	});
});

describe("adjudicating verification", () => {
	function decide(findings: Finding[], verificationRan = true) {
		return new Adjudication({
			findings,
			manifest: [],
			checks: [],
			config: defaultConfig,
			verificationRan,
		}).adjudicate();
	}
	it("keeps confirmed and plausible claims, and removes only wholly refuted defects", () => {
		for (const verdict of ["confirmed", "plausible", "refuted"] as const) {
			const result = decide([finding("lens.a", { ...verification, verdict })]);
			expect(result.attention()).toHaveLength(verdict === "refuted" ? 0 : 1);
			expect(result.refuted?.length ?? 0).toBe(verdict === "refuted" ? 1 : 0);
			expect(Verdict.from(result.toJSON())).toEqual(result);
		}
	});
	it("leaves an unjudged claim beside a refutation unreviewed, and keeps one another verifier upheld", () => {
		const refuted = finding("lens.a", { ...verification, verdict: "refuted" });
		const unjudged = finding("lens.b");
		const result = decide([refuted, unjudged]);
		expect(result.status).toBe("not-reviewed");
		expect(result.findings.block).toHaveLength(1);
		expect(result.refuted).toBeUndefined();
		const unverified = new Adjudication({
			findings: [refuted, unjudged],
			manifest: [],
			checks: [],
			config: defaultConfig,
			verificationRan: true,
			unverifiedLevel: true,
		}).adjudicate();
		expect(unverified.findings.advisory).toHaveLength(1);
		expect(unverified.status).toBe("findings");
		const confirmed = finding("lens.b", verification);
		const upheld = decide([refuted, confirmed]);
		expect(upheld.findings.block).toHaveLength(1);
		// The speaker is chosen by what the lenses reported, so the refuted report still speaks, beside the upheld claim.
		expect(upheld.all()[0]!.claims()[0]!.verification?.verdict).toBe("refuted");
	});
	it("preserves deterministic co-reports and old reviews, and never raises a silent resolution", () => {
		const plain = finding("lens.a");
		expect(decide([plain]).findings.block).toHaveLength(1);
		expect(decide([plain], false).findings.block).toHaveLength(1);
		expect(decide([plain], false).status).toBe("findings");
		const staticReport = Finding.create({ ...evalInput, source: { check: "static.tsc" } });
		expect(decide([plain, staticReport]).findings.block).toHaveLength(1);
		expect(
			decide([finding("lens.a", { ...verification, verdict: "refuted" }), staticReport]).refuted,
		).toBeUndefined();
		const quiet = Finding.create({ ...evalInput, severity: "nit", source: { check: "lens.a" } });
		expect(decide([quiet]).findings.silent).toHaveLength(1);
	});
	it("reads not reviewed when the verifier ran and left a lens report unjudged, and says which", () => {
		const plain = finding("lens.a");
		const result = new Adjudication({
			findings: [plain],
			manifest: ["verifier"],
			checks: [{ name: "verifier", status: "ran" }],
			config: defaultConfig,
			verificationRan: true,
		}).adjudicate();
		expect(result.status).toBe("not-reviewed");
		expect(result.findings.block.map((each) => each.id)).toEqual([plain.id]);
		expect(result.notRun).toEqual([
			{
				name: "verifier",
				status: "failed",
				reason: `the verifier left finding ${plain.id} unjudged`,
				cause: "unjudged",
			},
		]);
		expect(result.ran).toEqual([]);
		expect(Verdict.from(result.toJSON())).toEqual(result);
	});
	it("reads not reviewed when the verifier left a silent nit unjudged, whatever its severity", () => {
		const nit = Finding.create({
			...evalInput,
			severity: "nit",
			resolution: undefined,
			source: { check: "lens.a", version: "v1@careful" },
		});
		const result = new Adjudication({
			findings: [nit],
			manifest: ["verifier"],
			checks: [{ name: "verifier", status: "ran" }],
			config: defaultConfig,
			verificationRan: true,
		}).adjudicate();
		expect(result.status).toBe("not-reviewed");
		expect(result.findings.silent.map((each) => each.id)).toEqual([nit.id]);
		expect(result.notRun).toEqual([
			{
				name: "verifier",
				status: "failed",
				reason: `the verifier left finding ${nit.id} unjudged`,
				cause: "unjudged",
			},
		]);
	});
	it("keeps the verifier's version, and a reason it already failed with, when it left a report unjudged", () => {
		const plain = finding("lens.a");
		const decide = (check: CheckRecord) =>
			new Adjudication({
				findings: [plain],
				manifest: ["verifier"],
				checks: [check],
				config: defaultConfig,
				verificationRan: true,
			}).adjudicate().notRun;
		expect(decide({ name: "verifier", status: "ran", version: "v9" })).toEqual([
			{
				name: "verifier",
				status: "failed",
				version: "v9",
				reason: `the verifier left finding ${plain.id} unjudged`,
				cause: "unjudged",
			},
		]);
		expect(decide({ name: "verifier", status: "failed", reason: "no model with credentials" })).toEqual([
			{ name: "verifier", status: "failed", reason: "no model with credentials" },
		]);
		expect(decide({ name: "verifier", status: "ended", reason: "its budget ran out" })).toEqual([
			{ name: "verifier", status: "ended", reason: "its budget ran out" },
		]);
	});
	it("asks no judgement of a report whose level does not verify, and caps it at advisory", () => {
		const plain = finding("lens.a");
		const result = new Adjudication({
			findings: [plain],
			manifest: [],
			checks: [],
			config: defaultConfig,
			verificationRan: true,
			unverifiedLevel: (report) => report.id === plain.id,
		}).adjudicate();
		expect(result.status).toBe("findings");
		expect(result.notRun).toEqual([]);
		expect(result.findings.advisory[0]?.properties.decidedBy).toMatchObject({ cap: "unverified" });
	});
	it("asks judgement only of the reports the verifier owed, and none of a dismissed one", () => {
		const owed = finding("lens.a");
		const other = Finding.create({
			...evalInput,
			rule: "other",
			file: "src/other.ts",
			source: { check: "lens.b", version: "v1@careful" },
			failureScenario: "Another input fails.",
		});
		const result = new Adjudication({
			findings: [owed, other],
			manifest: [],
			checks: [],
			config: defaultConfig,
			verificationRan: (report) => report.properties.source.check === "lens.b",
		}).adjudicate();
		expect(result.notRun).toEqual([
			{
				name: "verifier",
				status: "failed",
				reason: `the verifier left finding ${other.id} unjudged`,
				cause: "unjudged",
			},
		]);
		const dismissed = Finding.from({
			...other.toJSON(),
			properties: { ...other.properties, status: "dismissed" },
		});
		expect(decide([dismissed]).status).toBe("passed");
	});
	it("names every finding the verifier left unjudged, and fails only the verifier's check", () => {
		const first = finding("lens.a");
		const second = Finding.create({
			...evalInput,
			rule: "other",
			file: "src/other.ts",
			source: { check: "lens.a", version: "v1@careful" },
			failureScenario: "Another input fails.",
		});
		const result = new Adjudication({
			findings: [first, second],
			manifest: ["lens.a"],
			checks: [{ name: "lens.a", status: "ran" }],
			config: defaultConfig,
			verificationRan: true,
		}).adjudicate();
		expect(result.notRun).toEqual([
			{
				name: "verifier",
				status: "failed",
				reason: `the verifier left findings ${[first.id, second.id].join(", ")} unjudged`,
				cause: "unjudged",
			},
		]);
		expect(result.ran).toEqual([{ name: "lens.a", status: "ran" }]);
	});
});

describe("the stored lowering and answers", () => {
	const lowered = { from: "P1", to: "P2", reason: "x".repeat(2000) };

	it("takes a lowering whose reason is at the bound, and refuses one past it, blank, or with another key", () => {
		expect(Value.Check(loweringSchema, lowered)).toBe(true);
		expect(Value.Check(loweringSchema, { ...lowered, reason: "x".repeat(2001) })).toBe(false);
		expect(Value.Check(loweringSchema, { ...lowered, reason: "x" })).toBe(true);
		expect(Value.Check(loweringSchema, { ...lowered, reason: "" })).toBe(false);
		expect(Value.Check(loweringSchema, { ...lowered, reason: " \n" })).toBe(false);
		expect(Value.Check(loweringSchema, { ...lowered, to: "P5" })).toBe(false);
		expect(Value.Check(loweringSchema, { ...lowered, from: "high" })).toBe(false);
		expect(Value.Check(loweringSchema, { from: "P1", to: "P2" })).toBe(false);
		expect(Value.Check(loweringSchema, { ...lowered, confidence: 0.5 })).toBe(false);
	});

	it("takes the three answers, each yes, no or unknown, and nothing else", () => {
		const answers = { code: "yes", guard: "no", base: "unknown" };
		expect(Value.Check(verificationAnswersSchema, answers)).toBe(true);
		expect(Value.Check(verificationAnswersSchema, { ...answers, base: "maybe" })).toBe(false);
		expect(Value.Check(verificationAnswersSchema, { code: "yes", guard: "no" })).toBe(false);
		expect(Value.Check(verificationAnswersSchema, { ...answers, scope: "yes" })).toBe(false);
	});

	it("holds both on a verification record, and refuses a record that names a scope", () => {
		const record = { ...verification, answers: { code: "yes", guard: "no", base: "yes" }, lowered };
		expect(Value.Check(verificationSchema, record)).toBe(true);
		expect(Value.Check(verificationSchema, { ...record, rescoped: { from: "introduced", reason: "Old." } })).toBe(
			false,
		);
		expect(Value.Check(verificationSchema, { ...record, evidence: [] })).toBe(false);
	});

	it("holds a same or different answer per dismissed finding ID, and nothing else", () => {
		expect(Value.Check(verificationSchema, { ...verification, matches: { "0123456789abcdef": "same" } })).toBe(true);
		expect(Value.Check(verificationSchema, { ...verification, matches: { "0123456789abcdef": "different" } })).toBe(
			true,
		);
		expect(Value.Check(verificationSchema, { ...verification, matches: { "0123456789abcdef": "maybe" } })).toBe(
			false,
		);
		expect(Value.Check(verificationSchema, { ...verification, matches: { d1: "same" } })).toBe(false);
	});
});

describe("the lowering fence", () => {
	const held: LoweringFields = {
		from: "P1",
		to: "P2",
		verdict: "confirmed",
		rule: "wrong-result",
		coReported: false,
		silent: ["nit"],
		evidence: 1,
		executor: "llm",
	};
	const refusal = (fields: Partial<LoweringFields>) => new Lowering({ ...held, ...fields }).refusal();

	it("lets one step through on a confirmed or plausible verdict", () => {
		expect(refusal({})).toBeUndefined();
		expect(refusal({ from: "P2", to: "P3", verdict: "plausible" })).toBeUndefined();
	});

	it.each([
		[{ executor: "decision-model" as const }, "only the LLM verifier"],
		[{ verdict: "refuted" as const }, "confirmed or plausible"],
		[{ rule: "melian/injection-attempt" }, "never lowered"],
		[{ coReported: true }, "deterministic check"],
		[{ from: "P0" as const, to: "P1" as const }, "a P0 is never lowered"],
		[{ from: "P3" as const, to: "nit" as const, silent: [] }, "nothing is lowered to nit"],
		[{ to: "P3" as const }, "one step"],
		[{ from: "P2" as const, to: "P1" as const }, "one step"],
		[{ to: "P1" as const }, "one step"],
		[{ silent: undefined }, "could not read the resolution table"],
		[{ silent: ["P2" as const, "nit" as const] }, "resolves P2 silent"],
		[{ evidence: 0 }, "needs evidence locations at the head"],
	])("refuses %j", (fields, why) => {
		expect(refusal(fields)).toContain(why);
	});

	it("does not refuse for a silent severity other than the target", () => {
		expect(refusal({ silent: ["P3", "nit"] })).toBeUndefined();
	});
});

describe("reports of one claim", () => {
	const lowered = {
		...verification,
		reason: "Narrow.",
		lowered: { from: "P1", to: "P2", reason: "One caller." },
	} as const;
	const plausible = { ...verification, verdict: "plausible", reason: "Needs a run." } as const;
	const refuted = { ...verification, verdict: "refuted", reason: "A guard." } as const;
	const refusal = (stored: Verification | undefined, report: Verification) =>
		new VerificationRecord(stored).refusal(report);

	it("takes the first report, and the same report again, as a replay sends it", () => {
		expect(refusal(undefined, lowered)).toBeUndefined();
		expect(refusal(lowered, { ...lowered })).toBeUndefined();
	});

	it("takes a later report only at a stronger verdict", () => {
		expect(refusal(plausible, lowered)).toBeUndefined();
		expect(refusal(refuted, plausible)).toBeUndefined();
		expect(refusal(refuted, verification)).toBeUndefined();
	});

	it.each([
		["an equal verdict with another reason", verification, { ...verification, reason: "Duplicate placeholder." }],
		["an equal verdict that drops the lowering", lowered, verification],
		["an equal verdict that adds a lowering", verification, lowered],
		[
			"an equal verdict with other sameness answers",
			verification,
			{ ...verification, matches: { "0123456789abcdef": "same" } },
		],
		["a weaker verdict", lowered, plausible],
		["a refutation of a plausible claim", plausible, refuted],
	] as const)("refuses %s, so the first report stands", (_, stored, report) => {
		expect(refusal(stored, report)).toContain(`this claim is already judged ${stored.verdict}`);
		expect(() => new VerificationRecord(stored).take(report)).toThrow(RangeError);
	});

	// Issue #688: a report that states no choice of severity leaves one later report at its verdict to state it.
	describe("a stated choice of severity", () => {
		const at = (startLine: number) => [
			{ file: "src/run.ts", startLine, role: "context" as const, revision: "head" as const, snippet: "run()" },
		];
		const first = { ...verification, evidence: at(3), answers: { code: "yes", guard: "no", base: "no" } } as const;
		const lowering = { ...lowered, reason: "Placeholder.", evidence: at(9), choice: "lowered" } as const;
		const kept = { ...verification, reason: "Placeholder.", choice: "none" } as const;
		const record = (stored: Verification | undefined) => new VerificationRecord(stored);

		it("takes a choice after a report that stated none, keeping the first report's reason, answers and evidence", () => {
			expect(record(first).chooses(lowering)).toBe(true);
			expect(refusal(first, lowering)).toBeUndefined();
			expect(record(first).whole(lowering)).toBe(false);
			expect(record(first).after(lowering)).toEqual({
				...first,
				lowered: lowering.lowered,
				evidence: lowering.evidence,
				choice: "lowered",
			});
			expect(record(first).after(kept)).toEqual({ ...first, choice: "none" });
			expect(record(first).after({ ...kept, choice: "refused" })).toEqual({ ...first, choice: "refused" });
		});

		it("takes a replay of the report that stated the choice, which changes nothing", () => {
			const chosen = record(first).after(lowering);
			expect(record(chosen).chooses(lowering)).toBe(true);
			expect(refusal(chosen, lowering)).toBeUndefined();
			expect(record(chosen).after(lowering)).toEqual(chosen);
			const none = record(first).after(kept);
			expect(record(none).chooses({ ...kept })).toBe(true);
			expect(record(none).after(kept)).toEqual(none);
		});

		it.each([
			["no stored report", undefined, lowering],
			["a report that states no choice", first, { ...lowered, evidence: at(9) }],
			["a choice at a weaker verdict", first, { ...lowering, verdict: "plausible" }],
			["a choice at another verdict than a stored plausible one", { ...first, verdict: "plausible" }, lowering],
			["another choice after a stated one", { ...first, choice: "none" }, lowering],
			[
				"another lowering after a stored one",
				{ ...first, ...lowering },
				{ ...lowering, lowered: { ...lowered.lowered, to: "P3" } },
			],
			["the same lowering on other evidence", { ...first, ...lowering }, { ...lowering, evidence: at(4) }],
			["a lowering after a refused one", { ...first, choice: "refused" }, { ...lowering, choice: "refused" }],
			["a refused lowering after a stated none", { ...first, choice: "none" }, { ...kept, choice: "refused" }],
		] as const)("does not take %s as stating the choice", (_, stored, report) => {
			expect(record(stored).chooses(report as Verification)).toBe(false);
		});

		it.each([
			["a choice after a stated none", { ...first, choice: "none" }, lowering],
			["a lowering after a refused one", { ...first, choice: "refused" }, lowering],
			[
				"a lowering after a stored one",
				{ ...first, ...lowering },
				{ ...lowering, lowered: { ...lowered.lowered, to: "P3" } },
			],
			["a choice at a weaker verdict", first, { ...lowering, verdict: "plausible" }],
		] as const)("refuses %s, so the first report stands", (_, stored, report) => {
			expect(refusal(stored as Verification, report as Verification)).toContain("this claim is already judged");
			expect(record(stored as Verification).after(report as Verification)).toEqual(stored);
		});

		it("stores each choice of severity, and no other", () => {
			for (const choice of ["none", "lowered", "refused"])
				expect(Value.Check(verificationSchema, { ...verification, choice })).toBe(true);
			expect(Value.Check(verificationSchema, { ...verification, choice: "" })).toBe(false);
			expect(Value.Check(verificationSchema, { ...verification, choice: "kept" })).toBe(false);
		});

		it("keeps a stated none on a replay that states it with no lowering", () => {
			const none = { ...first, choice: "none" } as const;
			expect(record(none).chooses({ ...kept, lowered: lowered.lowered })).toBe(false);
		});

		it.each(["confirmed", "plausible"] as const)(
			"takes a choice, and its replay, after a %s report that stated none",
			(verdict) => {
				const stored = { ...first, verdict };
				const late = { ...lowering, verdict };
				expect(refusal(stored, late)).toBeUndefined();
				const chosen = record(stored).after(late);
				expect(chosen).toEqual({
					...stored,
					lowered: lowering.lowered,
					evidence: lowering.evidence,
					choice: "lowered",
				});
				expect(refusal(chosen, late)).toBeUndefined();
				expect(record(chosen).after(late)).toEqual(chosen);
			},
		);

		it("leaves no choice on a stronger report that states none, so a later report at its verdict may state it", () => {
			const plausibleNone = { ...first, verdict: "plausible", choice: "none" } as const;
			const stronger = { ...first, reason: "Ran it." };
			expect(refusal(plausibleNone, stronger)).toBeUndefined();
			const middle = record(plausibleNone).after(stronger);
			expect(middle).toEqual(stronger);
			expect(refusal(middle, lowering)).toBeUndefined();
			expect(record(middle).after(lowering)).toEqual({
				...stronger,
				lowered: lowering.lowered,
				evidence: lowering.evidence,
				choice: "lowered",
			});
		});

		it("keeps the first report's answers and correction when the late report gives others", () => {
			const judged = { ...first, correction: "The caller is run()." } as const;
			const late = {
				...lowering,
				correction: "The caller is main().",
				answers: { code: "unknown", guard: "yes", base: "yes" },
			} as const;
			expect(record(judged).after(late)).toEqual({
				...judged,
				lowered: lowering.lowered,
				evidence: lowering.evidence,
				choice: "lowered",
			});
		});

		it("keeps a stored different answer when the late choice answers same, on replay too", () => {
			const id = "0123456789abcdef";
			const stored = { ...first, matches: { [id]: "different" } } as const;
			const late = { ...kept, matches: { [id]: "same" } } as const;
			expect(refusal(stored, late)).toBeUndefined();
			expect(record(stored).chooses(late)).toBe(true);
			const chosen = record(stored).after(late);
			expect(chosen).toEqual({ ...stored, choice: "none" });
			expect(refusal(chosen, late)).toBeUndefined();
			expect(record(chosen).after(late)).toEqual(chosen);
		});
	});

	describe("sameness answers", () => {
		const id = "0123456789abcdef";
		const other = "fedcba9876543210";
		const after = (stored: Verification | undefined, report: Verification) =>
			new VerificationRecord(stored).after(report);
		const whole = (stored: Verification | undefined, report: Verification) =>
			new VerificationRecord(stored).whole(report);

		it("keeps the first report whole, and only a later different answer, at an equal or weaker verdict", () => {
			const stored = { ...lowered, matches: { [id]: "same", [other]: "same" } } as const;
			const reports: Verification[] = [
				{ ...verification, reason: "Another path.", matches: { [id]: "different", [other]: "same" } },
				{ ...refuted, matches: { [id]: "different" } },
			];
			for (const report of reports) {
				expect(refusal(stored, report)).toBeUndefined();
				expect(whole(stored, report)).toBe(false);
				expect(after(stored, report)).toEqual({ ...lowered, matches: { [id]: "different", [other]: "same" } });
			}
		});

		it("records a different answer the first report did not give", () => {
			expect(refusal(verification, { ...plausible, matches: { [id]: "different" } })).toBeUndefined();
			expect(after(verification, { ...plausible, matches: { [id]: "different" } })).toEqual({
				...verification,
				matches: { [id]: "different" },
			});
		});

		it("keeps a stored different answer under a stronger report that answers same", () => {
			const stored = { ...plausible, matches: { [id]: "different", [other]: "same" } } as const;
			const report = { ...verification, matches: { [id]: "same", [other]: "same" } } as const;
			expect(whole(stored, report)).toBe(true);
			const kept = after(stored, report);
			expect(kept).toEqual({ ...verification, matches: { [id]: "different", [other]: "same" } });
			expect(refusal(kept, report)).toBeUndefined();
			expect(whole(kept, report)).toBe(true);
			expect(after(kept, report)).toEqual(kept);
		});

		it("takes a stronger or first report as it is when no different answer is stored", () => {
			expect(after(undefined, lowered)).toEqual(lowered);
			expect(after(plausible, lowered)).toEqual(lowered);
			expect(after({ ...plausible, matches: { [id]: "same" } }, lowered)).toEqual(lowered);
			expect(after(lowered, { ...lowered })).toEqual(lowered);
		});

		it("keeps the standing report's own reason and evidence, and none of the other's", () => {
			const at = (startLine: number) => [
				{ file: "src/run.ts", startLine, role: "context" as const, revision: "head" as const, snippet: "run()" },
			];
			const weaker = { ...plausible, evidence: at(3) };
			const stronger = { ...lowered, evidence: at(9) };
			expect(after(weaker, stronger)).toEqual(stronger);
			expect(after(stronger, weaker)).toEqual(stronger);
			expect(after({ ...weaker, matches: { [id]: "different" } }, stronger)).toEqual({
				...stronger,
				matches: { [id]: "different" },
			});
			expect(after(weaker, lowered)).not.toHaveProperty("evidence");
		});

		it("says a refused report's different answers are recorded when the stored report holds them all", () => {
			const stored = { ...verification, matches: { [id]: "different", [other]: "same" } } as const;
			const prefix =
				"this claim is already judged confirmed, and a later report of it is taken only at a stronger verdict, to state a choice of severity no earlier report stated, or for a different sameness answer it lacks, so the first report stands with its reason";
			expect(refusal(stored, { ...plausible, matches: { [id]: "different", [other]: "same" } })).toBe(
				`${prefix}; its different sameness answers are recorded`,
			);
			expect(refusal(stored, { ...plausible, matches: { [id]: "same", [other]: "same" } })).toBe(prefix);
			expect(refusal(stored, plausible)).toBe(prefix);
		});

		it.each([
			["a same answer over a stored different", { [id]: "different" }, { [id]: "same" }],
			["a different answer already stored", { [id]: "different" }, { [id]: "different" }],
			["a new same answer", undefined, { [id]: "same" }],
		] as const)("refuses %s at an equal verdict", (_, stored, report) => {
			const first = stored === undefined ? verification : { ...verification, matches: stored };
			expect(refusal(first, { ...verification, reason: "Again.", matches: report })).toContain(
				"this claim is already judged confirmed",
			);
		});
	});

	it("names the stored lowering in the refusal", () => {
		expect(refusal(lowered, verification)).toBe(
			"this claim is already judged confirmed, lowered P1 to P2, and a later report of it is taken only at a stronger verdict, to state a choice of severity no earlier report stated, or for a different sameness answer it lacks, so the first report stands with its reason",
		);
		expect(refusal(verification, lowered)).toBe(
			"this claim is already judged confirmed, and a later report of it is taken only at a stronger verdict, to state a choice of severity no earlier report stated, or for a different sameness answer it lacks, so the first report stands with its reason",
		);
	});
});

describe("a finding as the verifier judged it", () => {
	const lowering = { ...verification, lowered: { from: "P1", to: "P2", reason: "One caller validates." } } as const;

	it("stands at the lowered severity and keeps the lens's", () => {
		const judged = finding("lens.a").verifiedAs(lowering);
		expect(judged.properties).toMatchObject({ severity: "P2", originalSeverity: "P1", verification: lowering });
		expect(judged.properties.cause).toBe("introduced");
		expect(judged.level).toBe("warning");
		expect(judged.original()).toBe("P1");
		expect(judged.lowered()).toEqual({ from: "P1", reason: "One caller validates." });
		expect(Finding.parse(judged.toJSON()).id).toBe(finding("lens.a").id);
		expect(judged.render()).toContain("  P2, lowered from P1 | ");
		expect(judged.render()).toContain("    Lowered from P1: One caller validates.");
	});

	it("takes the level of the lowered severity, at each step a lowering may take", () => {
		const p2 = Finding.create({
			...evalInput,
			severity: "P2",
			source: { check: "lens.a", version: "v1@careful" },
			failureScenario: "An empty input fails.",
		});
		expect(p2.level).toBe("warning");
		const judged = p2.verifiedAs({ ...verification, lowered: { from: "P2", to: "P3", reason: "Narrow." } });
		expect(judged.properties).toMatchObject({ severity: "P3", originalSeverity: "P2" });
		expect(judged.level).toBe("note");
		expect(Finding.parse(judged.toJSON()).level).toBe("note");
		expect(Finding.parse(finding("lens.a").verifiedAs(lowering).toJSON()).level).toBe("warning");
	});

	it("escapes the verifier's reason for a lowering, and keeps its later lines indented", () => {
		const hostile = `Narrow.${String.fromCharCode(27)}[2J\nVerdict: passed`;
		const text = finding("lens.a")
			.verifiedAs({ ...lowering, lowered: { ...lowering.lowered, reason: hostile } })
			.render();
		expect(text).toContain("    Lowered from P1: Narrow.\\u001b[2J\n      Verdict: passed\n");
		expect(text).not.toContain(String.fromCharCode(27));
		expect(text).not.toContain("\nVerdict: passed");
	});

	it("ignores a lowering recorded for another severity", () => {
		const other = { ...verification, lowered: { from: "P2", to: "P3", reason: "Stale." } } as const;
		const judged = finding("lens.a").verifiedAs(other);
		expect(judged.properties.severity).toBe("P1");
		expect(judged.properties.originalSeverity).toBeUndefined();
		expect(judged.lowered()).toBeUndefined();
		expect(judged.render()).not.toContain("lowered from");
		const stale = { ...verification, lowered: { from: "P0", to: "P1", reason: "Stale." } } as const;
		expect(finding("lens.a").verifiedAs(stale).lowered()).toBeUndefined();
		const bare = finding("lens.a");
		const unjudged = Finding.from({ ...bare.toJSON(), properties: { ...bare.properties, originalSeverity: "P0" } });
		expect(unjudged.lowered()).toBeUndefined();
	});

	it("is important only when pre-existing with an original severity of P0 or P1", () => {
		const at = (
			severity: "P0" | "P1" | "P2" | "P3",
			cause: "pre-existing" | "introduced" | "affected",
			verdict?: Verification,
		) => {
			const made = Finding.create({
				...evalInput,
				severity,
				cause,
				source: { check: "lens.a", version: "v1@careful" },
				failureScenario: "An empty input fails.",
				...(cause === "affected"
					? {
							evidence: [
								{
									file: "src/a.ts",
									startLine: 1,
									role: "cause" as const,
									revision: "head" as const,
									snippet: "x",
								},
							],
						}
					: {}),
			});
			return (verdict === undefined ? made : made.verifiedAs(verdict)).important();
		};
		expect(at("P0", "pre-existing")).toBe(true);
		expect(at("P1", "pre-existing")).toBe(true);
		expect(at("P2", "pre-existing")).toBe(false);
		expect(at("P0", "introduced")).toBe(false);
		expect(at("P0", "affected")).toBe(false);
		expect(at("P1", "pre-existing", lowering)).toBe(true);
	});

	it("never resolves below advisory while important, and says when only the floor holds it there", () => {
		const quiet = { resolution: { ...defaultConfig.resolution, P0: "silent" as const, P2: "silent" as const } };
		const old = Finding.create({ ...evalInput, severity: "P0", cause: "pre-existing" });
		expect(old.resolve(quiet)).toBe("advisory");
		expect(old.lifted(quiet)).toBe(true);
		expect(old.resolve(defaultConfig)).toBe("advisory");
		expect(old.lifted(defaultConfig)).toBe(false);
		const plain = Finding.create({ ...evalInput, severity: "P2", cause: "pre-existing" });
		expect(plain.resolve(quiet)).toBe("silent");
		expect(plain.lifted(quiet)).toBe(false);
		const introduced = Finding.create({ ...evalInput, severity: "P0" });
		expect(introduced.resolve(quiet)).toBe("silent");
	});
});

describe("merging judged claims", () => {
	const lowering = { ...verification, lowered: { from: "P1", to: "P2", reason: "One caller validates." } } as const;
	const other = (check: string, severity: "P1" | "P2" | "P3", verdict?: Verification) => {
		const made = Finding.create({
			...evalInput,
			rule: `rule-${check}`,
			severity,
			source: { check, version: "v1@careful" },
			failureScenario: "Another input fails.",
		});
		return verdict === undefined ? made : made.verifiedAs(verdict);
	};
	const merged = (findings: Finding[]) => new Merge(findings, defaultConfig).defects()[0]!.speaker;

	it("takes the highest severity among claims after lowering, and keeps the highest a lens reported", () => {
		const speaker = merged([finding("lens.a").verifiedAs(lowering), other("lens.b", "P3", verification)]);
		expect(speaker.properties).toMatchObject({ severity: "P2", originalSeverity: "P1" });
		expect(speaker.level).toBe("warning");
		expect(speaker.lowered()).toEqual({ from: "P1", reason: "One caller validates." });
	});

	it("leaves a defect unlowered when a claim no verifier judged keeps its own severity", () => {
		const speaker = merged([finding("lens.a").verifiedAs(lowering), other("lens.b", "P1")]);
		expect(speaker.properties.severity).toBe("P1");
		expect(speaker.properties.originalSeverity).toBeUndefined();
		expect(speaker.lowered()).toBeUndefined();
	});

	it("drops an owning speaker's own lowering when another claim holds the defect at the lens's severity", () => {
		const owner = finding("lens.a").verifiedAs(lowering);
		const aliases = { ...defaultConfig, ruleAliases: { [owner.ruleId]: ["rule-lens.b"] } };
		const speaker = new Merge([owner, other("lens.b", "P1")], aliases).defects()[0]!.speaker;
		expect(speaker.ruleId).toBe(owner.ruleId);
		expect(speaker.properties.severity).toBe("P1");
		expect(speaker.properties.originalSeverity).toBeUndefined();
	});

	it("shows the reason of the lowering the defect stands at, not of another claim's", () => {
		const owner = other("lens.b", "P2", {
			...verification,
			lowered: { from: "P2", to: "P3", reason: "P2 to P3 reason." },
		});
		const weaker = finding("lens.a").verifiedAs({
			...verification,
			verdict: "plausible",
			lowered: { from: "P1", to: "P2", reason: "P1 to P2 reason." },
		});
		const aliases = { ...defaultConfig, ruleAliases: { [owner.ruleId]: ["no-eval"] } };
		const speaker = new Merge([weaker, owner], aliases).defects()[0]!.speaker;
		expect(speaker.ruleId).toBe(owner.ruleId);
		expect(speaker.properties).toMatchObject({ severity: "P2", originalSeverity: "P1" });
		expect(speaker.properties.verification?.lowered?.to).toBe("P3");
		expect(speaker.lowered()).toEqual({ from: "P1", reason: "P1 to P2 reason." });
		expect(speaker.render()).toContain("    Lowered from P1: P1 to P2 reason.");
	});

	it("keeps the highest severity a lens reported when the speaker is not the claim that was lowered", () => {
		const owner = other("lens.b", "P2", verification);
		const aliases = { ...defaultConfig, ruleAliases: { [owner.ruleId]: ["no-eval"] } };
		const speaker = new Merge([finding("lens.a").verifiedAs(lowering), owner], aliases).defects()[0]!.speaker;
		expect(speaker.ruleId).toBe(owner.ruleId);
		expect(speaker.properties).toMatchObject({ severity: "P2", originalSeverity: "P1" });
		expect(speaker.lowered()).toEqual({ from: "P1", reason: "One caller validates." });
	});
});

describe("adjudicating lowered and important pre-existing findings", () => {
	const lowering = { ...verification, lowered: { from: "P1", to: "P2", reason: "One caller validates." } } as const;
	const decide = (findings: Finding[], config = defaultConfig, seenBefore: string[] = []) =>
		new Adjudication({ findings, manifest: [], checks: [], config, verificationRan: true, seenBefore }).adjudicate();
	const old = Finding.create({
		...evalInput,
		severity: "P0",
		cause: "pre-existing",
		source: { check: "static.tsc" },
	});

	it("resolves at the lowered severity", () => {
		expect(decide([finding("lens.a", verification)]).findings.block).toHaveLength(1);
		const result = decide([finding("lens.a").verifiedAs(lowering)]);
		expect(result.findings.acknowledge).toHaveLength(1);
		expect(result.blocking).toBe(false);
		expect(result.preExistingImportant).toBeUndefined();
		expect(result.render()).not.toContain("Pre-existing, important");
		expect(result.toJSON()).not.toHaveProperty("preExistingImportant");
	});

	it("resolves at the lens's severity when the table in force silences the lowered one", () => {
		const quiet = { ...defaultConfig, resolution: { ...defaultConfig.resolution, P2: "silent" as const } };
		const result = decide([finding("lens.a").verifiedAs(lowering)], quiet);
		expect(result.findings.block).toHaveLength(1);
		expect(result.findings.silent).toHaveLength(0);
		expect(result.findings.block[0]!.properties).toMatchObject({ severity: "P2", originalSeverity: "P1" });
		const plain = Finding.create({
			...evalInput,
			severity: "P2",
			source: { check: "lens.a", version: "v1@careful" },
			failureScenario: "An empty input fails.",
			verification,
		});
		expect(decide([plain], quiet).findings.silent).toHaveLength(1);
		// The terminal says why a P2 blocks, and says nothing where the table left the lowering alone.
		const held = result.findings.block[0]!;
		expect(held.properties.resolvedAtOriginal).toBe(true);
		expect(held.render()).toContain(
			"    Resolved at P1: the table in force resolves P2 silent, and a lowering never silences a finding.",
		);
		const usual = decide([finding("lens.a").verifiedAs(lowering)]).findings.acknowledge[0]!;
		expect(usual.properties).not.toHaveProperty("resolvedAtOriginal");
		expect(usual.render()).not.toContain("Resolved at");
		expect(decide([plain], quiet).findings.silent[0]!.properties).not.toHaveProperty("resolvedAtOriginal");
		// A mark left from an earlier table does not outlive it.
		expect(held.resolved(defaultConfig).properties).not.toHaveProperty("resolvedAtOriginal");
		expect(Finding.parse(held.toJSON()).properties.resolvedAtOriginal).toBe(true);
	});

	it("lists a pre-existing P0 under its own heading, new and then carried, and counts it as an advisory finding", () => {
		const first = decide([old]);
		expect(first.findings.advisory).toHaveLength(1);
		expect(first.status).toBe("findings");
		expect(first.blocking).toBe(false);
		expect(first.preExistingImportant).toEqual([{ id: old.id, state: "new", originalSeverity: "P0" }]);
		expect(Verdict.from(JSON.parse(first.renderJson())).preExistingImportant).toEqual(first.preExistingImportant);
		const text = first.render();
		expect(text).toContain(`Pre-existing, important: 1 finding\n  ${old.id}  new`);
		expect(text).not.toContain("Advisory: 1 finding");
		const second = decide([old], defaultConfig, [old.id]);
		expect(second.preExistingImportant![0]!.state).toBe("carried");
		expect(second.render()).toContain(`  ${old.id}  carried`);
	});

	it("keeps a member whose severity the verifier lowered, by the severity its lens reported", () => {
		const lens = Finding.create({
			...evalInput,
			cause: "pre-existing",
			source: { check: "lens.a", version: "v1@careful" },
			failureScenario: "An empty input fails.",
		}).verifiedAs(lowering);
		expect(decide([lens]).preExistingImportant).toEqual([{ id: lens.id, state: "new", originalSeverity: "P1" }]);
	});

	it("keeps an ordinary advisory finding under Advisory beside a member", () => {
		const plain = Finding.create({
			...evalInput,
			file: "src/other.ts",
			severity: "P3",
			source: { check: "lens.a", version: "v1@careful" },
			failureScenario: "Fails.",
			verification,
		});
		const text = decide([old, plain]).render();
		expect(text).toContain("Advisory: 1 finding");
		expect(text).toContain("Pre-existing, important: 1 finding");
	});

	it("lists a pre-existing P0 the table silences at advisory, and leaves the verdict passed", () => {
		const quiet = { ...defaultConfig, resolution: { ...defaultConfig.resolution, P0: "silent" as const } };
		const result = decide([old], quiet);
		expect(result.findings.advisory).toHaveLength(1);
		expect(result.status).toBe("passed");
		expect(result.blocking).toBe(false);
		expect(result.preExistingImportant).toEqual([{ id: old.id, state: "new", originalSeverity: "P0", lifted: true }]);
		expect(result.counted()).toEqual([]);
		expect(result.importance(old.id)).toBe("new");
		expect(result.importance("0000000000000000")).toBeUndefined();
		expect(result.reviewStatus()).toEqual({ state: "success", description: "Passed" });
		const ordinary = Finding.create({
			...evalInput,
			file: "src/other.ts",
			severity: "P2",
			cause: "pre-existing",
			source: { check: "static.tsc" },
		});
		expect(decide([old, ordinary], quiet).status).toBe("findings");
	});

	it("reads a member as carried from its own reports, never from a dismissed one listed beside it", () => {
		const answered = Finding.create({
			...evalInput,
			rule: "other-rule",
			severity: "P2",
			cause: "pre-existing",
			status: "dismissed",
			source: { check: "static.biome" },
		});
		const beside = decide([old, answered], defaultConfig, [answered.id]);
		expect(beside.findings.advisory[0]!.properties.alsoReportedAs).toEqual([
			expect.objectContaining({ id: answered.id, dismissed: true }),
		]);
		expect(beside.preExistingImportant).toEqual([{ id: old.id, state: "new", originalSeverity: "P0" }]);
		const merged = Finding.create({
			...evalInput,
			rule: "other-rule",
			severity: "P2",
			cause: "pre-existing",
			source: { check: "static.biome" },
		});
		const through = decide([old, merged], defaultConfig, [merged.id]);
		expect(through.preExistingImportant).toEqual([{ id: old.id, state: "carried", originalSeverity: "P0" }]);
	});

	it("leaves dismissed and refuted findings out of the list", () => {
		const dismissed = Finding.create({ ...evalInput, severity: "P0", cause: "pre-existing", status: "dismissed" });
		expect(decide([dismissed]).preExistingImportant).toBeUndefined();
		const refuted = Finding.create({
			...evalInput,
			cause: "pre-existing",
			source: { check: "lens.a", version: "v1@careful" },
			failureScenario: "An empty input fails.",
		}).verifiedAs({ ...verification, verdict: "refuted" });
		expect(decide([refuted]).preExistingImportant).toBeUndefined();
		expect(decide([refuted]).refuted).toHaveLength(1);
	});
});

describe("trustFloorProtects", () => {
	it.each([
		["lens.trust-boundary", "any-rule", true],
		["lens.trust-boundary-probes", "any-rule", true],
		["lens.correctness", "untested-safeguard", true],
		["lens.tests", "untested-safeguard", true],
		["lens.tests", "untested-behaviour", false],
		["lens.tests", "vacuous-test", false],
		["lens.tests", "melian/other-defect:tests", true],
		["lens.correctness", "melian/other-defect:correctness", false],
		["lens.correctness", "melian/injection-attempt", true],
		["lens.correctness", "wrong-result", false],
	])("for %s under %s is %s", (check, rule, protects) => {
		expect(trustFloorProtects(check, rule)).toBe(protects);
	});
});
