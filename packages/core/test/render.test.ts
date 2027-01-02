import { readFileSync } from "node:fs";
import {
	Adjudication,
	type DismissalKind,
	defaultConfig,
	describeDecision,
	describeLineage,
	Finding,
	FindingsLog,
	findingsLogSchema,
	Rendering,
	Verdict,
} from "@melian-agent/core";
import Value from "typebox/value";
import { describe, expect, it } from "vitest";
import { evalInput, minimalInput } from "./fixtures/findings.ts";

// Out of order on purpose: the renderer sorts files by path, then findings by severity and line.
const log = FindingsLog.of([
	Finding.create({
		...evalInput,
		rule: "unchecked-result",
		message: "The write's result is ignored",
		startLine: 30,
		endLine: 32,
		startColumn: undefined,
		endColumn: undefined,
		snippet: "fs.write(fd, data)",
		cause: "affected",
		failureScenario: "run() passes a 1 MiB chunk, fs.write writes 64 KiB of it, and the file ends short.",
		evidence: [
			{
				file: "src/run.ts",
				startLine: 12,
				role: "cause",
				revision: "head",
				snippet: "\tconst chunk = Buffer.alloc(1 << 20);",
			},
			{
				file: "src/run.ts",
				startLine: 14,
				endLine: 15,
				role: "context",
				revision: "base",
				snippet: "\tconst chunk = Buffer.alloc(1 << 10);\n\tfs.write(fd, chunk);",
			},
		],
		trigger: undefined,
		severity: "P3",
		resolution: "advisory",
		explanation: {
			what: "fs.write can write fewer bytes than asked.",
			whyHere: "The new caller passes larger buffers than before.",
			whatToDo: "Loop until every byte is written, or use fs.writeFile.",
		},
	}),
	Finding.create(minimalInput),
	Finding.create({
		...evalInput,
		rule: "sql-injection",
		message: "The query interpolates the user's name",
		startLine: 40,
		endLine: 40,
		snippet: `db.query("SELECT * FROM users WHERE name = '" + name + "'")`,
		severity: "P0",
		// Not yet adjudicated, so the renderer says it is unresolved.
		resolution: undefined,
		explanation: {
			what: "The query splices the name into SQL text.",
			whyHere: "This change passes the name straight from the request.",
			whatToDo: "Pass the name as a bound parameter.",
		},
	}),
	Finding.create({
		...evalInput,
		rule: "no-eval",
		message: "eval runs a stored template",
		startLine: 50,
		endLine: 50,
		snippet: "eval(template)",
		explanation: {
			what: "The renderer evaluates a template from the database.",
			whyHere: "This change lets users edit that template.",
			whatToDo: "Render the template with a sandboxed engine.",
		},
	}),
	Finding.create(evalInput),
]);

describe("FindingsLog.renderJson", () => {
	it("renders the SARIF log", async () => {
		const json = log.renderJson();
		expect(Value.Check(findingsLogSchema, JSON.parse(json))).toBe(true);
		await expect(json).toMatchFileSnapshot("./golden/findings.sarif");
	});
});

describe("FindingsLog.render", () => {
	it("groups by file and orders by severity, then line", async () => {
		await expect(log.render()).toMatchFileSnapshot("./golden/findings.txt");
	});

	it("uses no escape codes unless asked", () => {
		expect(log.render()).not.toContain("\u001b");
		expect(log.render(new Rendering({ color: false }))).toBe(log.render());
	});

	it("colours severities and file names when asked", async () => {
		await expect(log.render(new Rendering({ color: true }))).toMatchFileSnapshot("./golden/findings.ansi.txt");
	});

	const invisible =
		/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;

	it("escapes control characters in finding text visibly and indents its continuation lines", () => {
		const hostile = Finding.create({
			...evalInput,
			message: "eval runs request input\u001b]0;pwned\u0007\u001b[2J",
			explanation: { ...evalInput.explanation, what: "The handler passes the body to eval.\nThat runs any code." },
		});
		const text = FindingsLog.of([hostile]).render();
		expect(text).not.toMatch(invisible);
		expect(text).toContain("  eval runs request input\\u001b]0;pwned\\u0007\\u001b[2J\n");
		expect(text).toContain("    What: The handler passes the body to eval.\n      That runs any code.\n");
	});

	it("indents the later lines of every part, and of the verifier's reason and correction, inside the finding", () => {
		const finding = Finding.create({
			...evalInput,
			explanation: { ...evalInput.explanation, whyHere: "First.\nSecond.", whatToDo: "Do.\nThen." },
			verification: {
				verdict: "confirmed",
				reason: "Traced.\nAgain.",
				correction: "Use it.\nThen this.",
				executor: "llm",
				model: "fake/judge",
				version: "v1",
			},
		});
		const text = finding.render();
		expect(text).toContain("    Why here: First.\n      Second.\n");
		expect(text).toContain("    Verified: fake/judge: Traced.\n      Again.\n");
		expect(text).toContain("    Correction: Use it.\n      Then this.\n");
		expect(text).toContain("    What to do: Do.\n      Then.\n");
	});

	it.each([false, true])("escapes ESC, BEL, newline, tab, and bidi overrides in a path, colour %s", (color) => {
		const file = "src/\u001b[2Jrun\u0007\nfake.ts\tx\u202egnp.ts";
		const hostile = Finding.create({ ...evalInput, file, trigger: undefined });
		const text = FindingsLog.of([hostile]).render(new Rendering({ color }));
		const header = "src/\\u001b[2Jrun\\u0007\\u000afake.ts\\u0009x\\u202egnp.ts";
		expect(text.split("\n")[0]).toBe(color ? `\u001b[1m${header}\u001b[0m` : header);
		expect(text.replaceAll(/\u001b\[[0-9;]*m/g, "")).not.toMatch(invisible);
	});

	it("escapes control characters in a failure scenario and in evidence, and indents the snippet's lines", () => {
		const hostile = Finding.create({
			...evalInput,
			failureScenario: "A body of \u001b[2J clears the screen\nand then\u202e reverses",
			evidence: [
				{
					file: "src/\u001b[2Jrun.ts",
					startLine: 12,
					role: "cause",
					revision: "head",
					snippet: "eval(input)\n  P0  line 1  forged\u0007",
				},
			],
		});
		const text = FindingsLog.of([hostile]).render();
		expect(text).toContain(
			"    Failure scenario: A body of \\u001b[2J clears the screen\n      and then\\u202e reverses\n",
		);
		expect(text).toContain(
			"      cause: src/\\u001b[2Jrun.ts:12\n        eval(input)\n          P0  line 1  forged\\u0007\n",
		);
		expect(text).not.toMatch(invisible);
	});

	it("escapes a newline in a rule ID, so it cannot forge another finding's header", () => {
		const hostile = Finding.create({ ...evalInput, rule: "no-eval\n  P3  line 1  harmless" });
		expect(FindingsLog.of([hostile]).render()).toContain("no-eval\\u000a  P3  line 1  harmless");
	});

	it("sets a message's later lines deeper than any header, so one cannot forge a finding in a verdict group", () => {
		const forged = "P0  line 1  no-eval  (introduced, new, block)";
		const hostile = Finding.create({ ...evalInput, message: `eval runs request input\n${forged}` });
		const verdict = new Adjudication({
			findings: [hostile],
			manifest: [],
			checks: [{ name: "lens.security", status: "ran" }],
			config: defaultConfig,
		}).adjudicate();
		const text = verdict.render();
		expect(text).toContain(`  eval runs request input\n    | ${forged}\n`);
		expect(text.split("\n").filter((line) => line.startsWith("  P0") || line.startsWith("  P1"))).toHaveLength(1);
	});

	it("says so when there are no findings", () => {
		expect(FindingsLog.of([]).render()).toBe("No findings.\n");
	});
});

const verdict = new Adjudication({
	manifest: [],
	findings: [
		...log.findings(),
		Finding.create({
			...evalInput,
			rule: "missing-test",
			message: "No test covers the new branch",
			file: "src/total.ts",
			startLine: 9,
			endLine: 9,
			snippet: "if (total > limit) return limit;",
			severity: "P2",
			explanation: {
				what: "The new limit branch has no test.",
				whyHere: "This change adds the branch.",
				whatToDo: "Add a test with a total above the limit.",
			},
		}),
		Finding.create({
			...evalInput,
			rule: "magic-number",
			startLine: 20,
			endLine: 20,
			snippet: "retry(3)",
			status: "dismissed",
		}),
	],
	checks: [
		{ name: "lens.correctness", status: "ran", level: "careful" },
		{
			name: "lens.contracts",
			status: "ran",
			level: "quick",
			budgetEnded: { budget: "tools", limit: 10, tokens: 48_120, tools: 10 },
		},
		{
			name: "lens.security",
			status: "failed",
			level: "deep",
			reason: "the lens did not finish",
			error: "provider returned 529",
		},
		{
			name: "lens.tests",
			status: "ended",
			level: "quick",
			budgetEnded: { budget: "tokens", limit: 50_000, tokens: 51_200, tools: 4 },
		},
		{ name: "static.tsc", status: "skipped", reason: "no tsconfig.json at the base revision" },
		{ name: "static.biome", status: "ran", version: "2.5.15" },
	],
	config: defaultConfig,
}).adjudicate();

describe("Verdict.renderJson", () => {
	it("renders the verdict with its findings as SARIF results", async () => {
		const json = verdict.renderJson();
		expect(JSON.parse(json)).toEqual(verdict);
		await expect(json).toMatchFileSnapshot("./golden/verdict.json");
	});
});

describe("Verdict.fingerprint", () => {
	// The value Melian computed for this verdict before verdicts were classes, so a published head keeps its review.
	it("hashes the golden verdict to the value an older Melian published it under", () => {
		const stored = JSON.parse(readFileSync(new URL("./golden/verdict.json", import.meta.url), "utf8"));
		expect(Verdict.from(stored).fingerprint()).toBe("9bd5cfd9b352dee8");
		expect(verdict.fingerprint()).toBe("9bd5cfd9b352dee8");
	});
});

describe("Verdict.render", () => {
	it("leads with the verdict, the checks that did not run, a lens its budget ended, and each lens's level, then groups findings by resolution", async () => {
		await expect(verdict.render()).toMatchFileSnapshot("./golden/verdict.txt");
	});

	it("colours the status when asked", async () => {
		await expect(verdict.render(new Rendering({ color: true }))).toMatchFileSnapshot("./golden/verdict.ansi.txt");
	});

	it("says on a lens's line that it stopped short when it reached its findings budget, beside any budget's end", () => {
		const capped = (extra: Record<string, unknown>) =>
			new Adjudication({
				manifest: [],
				findings: [],
				checks: [{ name: "lens.correctness", status: "ran", level: "careful", capped: 50, ...extra }],
				config: defaultConfig,
			})
				.adjudicate()
				.render();
		expect(capped({})).toContain(
			"  lens.correctness  careful, stopped short: its findings budget of 50 ran out, so any defect past it is unreported\n",
		);
		expect(capped({ budgetEnded: { budget: "tokens", limit: 1_000, tokens: 1_200, tools: 3 } })).toContain(
			"  lens.correctness  careful, stopped short: its token budget of 1,000 ran out after 3 tool calls and 1,200 tokens; its findings budget of 50 ran out, so any defect past it is unreported\n",
		);
	});

	it("names on a stopped lens's line each attack its prober never reached", () => {
		const stopped = (unreached: number[]) =>
			new Adjudication({
				manifest: [],
				findings: [],
				checks: [
					{
						name: "lens.trust-boundary",
						status: "ran",
						level: "deep",
						budgetEnded: { budget: "tools", limit: 1, tokens: 900, tools: 1 },
						unreached,
					},
				],
				config: defaultConfig,
			})
				.adjudicate()
				.render();
		expect(stopped([2])).toContain(
			"  lens.trust-boundary  deep, stopped short: its tool call budget of 1 ran out after 1 tool call and 900 tokens; its prober left attack 2 with no probe that showed anything, nor a skip\n",
		);
		expect(stopped([1, 2])).toContain(
			"  lens.trust-boundary  deep, stopped short: its tool call budget of 1 ran out after 1 tool call and 900 tokens; its prober left attacks 1, 2 with no probe that showed anything, nor a skip\n",
		);
		expect(stopped([])).toContain(
			"  lens.trust-boundary  deep, stopped short: its tool call budget of 1 ran out after 1 tool call and 900 tokens\n",
		);
	});

	it("says a review passed when it did", () => {
		const passed = new Adjudication({
			findings: [],
			manifest: [],
			checks: [{ name: "lens.correctness", status: "ran" }],
			config: defaultConfig,
		}).adjudicate();
		expect(passed.render()).toBe("Verdict: passed\n\nmelian/review: success (Passed).\n\nNo findings.\n");
	});

	it("names both what moved a lens to another tier and what routed that tier", () => {
		const moved = { by: "melian.local.yaml", from: "heavy", to: "light" };
		expect(
			describeLineage({ model: "openai/gpt-5.5", wanted: "anthropic/opus", by: "--model", moved, outside: true }),
		).toBe(
			"on openai/gpt-5.5, moved from heavy to light by melian.local.yaml, whose route is set by --model, where policy wants anthropic/opus and does not accept openai/gpt-5.5",
		);
	});

	it("names each check that left the committed routes, what put it there, and what policy wanted", () => {
		const lineage = { model: "openai/gpt-5.5", wanted: "anthropic/claude-opus-5-5", by: "melian.local.yaml" };
		const routed = new Adjudication({
			findings: [],
			manifest: [],
			checks: [
				{ name: "lens.correctness", status: "ran", level: "careful", lineage: { ...lineage, outside: false } },
				{
					name: "lens.tests",
					status: "failed",
					level: "careful",
					reason: "models.heavy.acceptOverridden is false",
					lineage: { model: "openai/gpt-5.4-mini", by: "derived", outside: true },
				},
			],
			config: defaultConfig,
		}).adjudicate();
		expect(routed.render()).toContain(
			[
				"2 checks left the committed routes:",
				"  lens.correctness  on openai/gpt-5.5, set by melian.local.yaml, where policy wants anthropic/claude-opus-5-5 and accepts openai/gpt-5.5",
				"  lens.tests  on openai/gpt-5.4-mini, derived, since no model of its route has credentials, where policy does not accept openai/gpt-5.4-mini",
			].join("\n"),
		);
	});

	describe("with every finding and its ID", () => {
		const dismissal = {
			by: "Tal <tal@melian.invalid>",
			reason: "Retries are fixed.\nSee the runbook.",
			at: "2026-10-04T00:00:00Z",
		};
		const dismissed = Finding.create({
			...evalInput,
			rule: "magic-number",
			snippet: "retry(3)",
			status: "dismissed",
		});
		const reopened = Finding.create({ ...evalInput, snippet: "eval(body)", severity: "P2" });
		const shown = new Adjudication({
			manifest: [],
			checks: [],
			config: defaultConfig,
			findings: [
				Finding.from({ ...dismissed.toJSON(), properties: { ...dismissed.properties, dismissal } }),
				Finding.from({
					...reopened.toJSON(),
					properties: {
						...reopened.properties,
						pastDismissals: [{ ...dismissal, reason: "Constant\u001b[2J.", reopenedRevision: "a..b" }],
					},
				}),
				Finding.create({ ...evalInput, snippet: "eval(note)", severity: "nit" }),
			],
		}).adjudicate();

		it("prints silent and dismissed findings, each dismissal with who, when, and why", () => {
			const text = shown.render(new Rendering({ all: true, ids: true }));
			expect(text).toContain("Silent: 1 finding");
			expect(text).toContain("Dismissed: 1 finding");
			expect(text).not.toContain("not shown");
			expect(text).toContain(
				"  P1 | Blocks merge | security | Not verified | New in this change\n    Dismissed by Tal <tal@melian.invalid> at 2026-10-04T00:00:00Z: Retries are fixed.\n      See the runbook.\n",
			);
			expect(text).toContain(
				`    Rule magic-number | Line 12 | Finding ${dismissed.properties.id} | Status dismissed\n`,
			);
			expect(text).toContain(
				"    Earlier dismissal, reopened at a..b, by Tal <tal@melian.invalid> at 2026-10-04T00:00:00Z: Constant\\u001b[2J.\n",
			);
		});

		it.each([
			[{ kind: "false-positive" }, ", a false positive"],
			[{ kind: "wont-fix" }, ", won't fix"],
			[{ kind: "removed" }, ", removed since"],
			[{ kind: "vouched" }, ", still shown, and vouched for at one version"],
			[{ kind: "mitigated-elsewhere", mitigatedBy: ["src/guard.ts"] }, ", mitigated elsewhere in src/guard.ts"],
			[
				{ kind: "mitigated-elsewhere", mitigatedBy: ["b.ts", "lib/c.ts"] },
				", mitigated elsewhere in b.ts and lib/c.ts",
			],
			[
				{ kind: "mitigated-elsewhere", mitigatedBy: ["a.ts", "b\u001b[2J.ts", "c.ts"] },
				", mitigated elsewhere in a.ts, b\\u001b[2J.ts and c.ts",
			],
			[{}, ""],
		] as [{ kind?: DismissalKind; mitigatedBy?: string[] }, string][])(
			"says why it was dismissed, for %j",
			(kind, said) => {
				const finding = Finding.from({
					...dismissed.toJSON(),
					properties: { ...dismissed.properties, dismissal: { ...dismissal, ...kind } },
				});
				expect(finding.render(new Rendering({ emoji: false }))).toContain(
					`    Dismissed by Tal <tal@melian.invalid> at 2026-10-04T00:00:00Z${said}: Retries are fixed.\n`,
				);
			},
		);

		it("says why an inherited dismissal was made", () => {
			const inherited = { ...dismissal, kind: "wont-fix", inheritedFrom: "root-a" } as const;
			const finding = Finding.from({
				...dismissed.toJSON(),
				properties: { ...dismissed.properties, dismissal: inherited },
			});
			expect(finding.render(new Rendering({ emoji: false }))).toContain(
				", inherited from root-a, at 2026-10-04T00:00:00Z, won't fix: Retries are fixed.\n",
			);
		});

		it("says why an earlier dismissal was made, once replaced or reopened", () => {
			const mitigated = { kind: "mitigated-elsewhere" as const, mitigatedBy: ["lib/guard.ts"] };
			const finding = Finding.from({
				...reopened.toJSON(),
				properties: {
					...reopened.properties,
					pastDismissals: [
						{ ...dismissal, ...mitigated, replacedAt: "2026-10-05T00:00:00Z" },
						{ ...dismissal, kind: "wont-fix" as const, reopenedRevision: "a..b" },
					],
				},
			});
			const text = finding.render(new Rendering({ emoji: false }));
			expect(text).toContain(
				"    Earlier dismissal, replaced at 2026-10-05T00:00:00Z, by Tal <tal@melian.invalid> at 2026-10-04T00:00:00Z, mitigated elsewhere in lib/guard.ts: Retries are fixed.\n",
			);
			expect(text).toContain(
				"    Earlier dismissal, reopened at a..b, by Tal <tal@melian.invalid> at 2026-10-04T00:00:00Z, won't fix: Retries are fixed.\n",
			);
		});

		it("counts them and leaves out IDs by default", () => {
			const text = shown.render();
			expect(text).toContain("1 silent finding and 1 dismissed finding not shown.");
			expect(text).not.toContain(dismissed.properties.id);
			expect(text).toContain("Earlier dismissal, reopened at a..b");
		});
	});

	it("prints each finding's merged reports, and the dismissed reports beside it, with severity, rule, check, and ID", () => {
		const speaker = Finding.create(evalInput);
		const merged = Finding.create({
			...evalInput,
			rule: "code-injection",
			severity: "P2",
			source: { check: "lens.contracts" },
		});
		const answered = Finding.create({
			...evalInput,
			rule: "unsafe-call",
			severity: "P3",
			source: { check: "static.biome" },
			status: "dismissed",
		});
		const verdict = new Adjudication({
			manifest: [],
			checks: [],
			config: defaultConfig,
			findings: [speaker, merged, answered],
		}).adjudicate();

		const text = verdict.render(new Rendering({ ids: true }));

		expect(text).toContain(
			[
				"  P1 | Blocks merge | security | Not verified | New in this change",
				`    Merged report: P2 code-injection from lens.contracts  ${merged.properties.id}`,
				`    Also reported, dismissed: P3 unsafe-call from static.biome  ${answered.properties.id}`,
				"  eval runs request input",
			].join("\n"),
		);
		expect(verdict.render()).toContain("    Merged report: P2 code-injection from lens.contracts\n");
		expect(text).toContain(`    Rule no-eval | Line 12 | Finding ${speaker.properties.id} | Status new\n`);
	});

	it("names the root of an inherited dismissed report beside a live one", () => {
		const live = Finding.create(evalInput);
		const inherited = Finding.create({
			...evalInput,
			rule: "unsafe-call",
			severity: "P3",
			source: { check: "static.biome" },
			status: "dismissed",
		});
		const dismissal = { by: "melian", reason: "Same defect.", at: "2026-11-08T00:00:00Z", inheritedFrom: "root-a" };
		const verdict = new Adjudication({
			manifest: [],
			checks: [],
			config: defaultConfig,
			findings: [live, Finding.from({ ...inherited.toJSON(), properties: { ...inherited.properties, dismissal } })],
		}).adjudicate();

		expect(verdict.render(new Rendering({ emoji: false }))).toBe(
			[
				"Verdict: findings, blocking",
				"",
				"melian/review: failure (1 finding, 1 blocking, 0 unresolved acknowledgements).",
				"",
				"Block: 1 finding",
				"",
				"src/run.ts",
				"",
				"  P1 | Blocks merge | security | Not verified | New in this change",
				"    Also reported, dismissed, inherited from root-a: P3 unsafe-call from static.biome",
				"  eval runs request input",
				"    What: The handler passes the request body to eval.",
				"    Why here: This change routes the body into run() without parsing it.",
				"    What to do: Parse the body with JSON.parse and validate it.",
				"    Rule no-eval | Line 12 | Status new",
				"",
				"1 dismissed finding not shown.",
				"",
				"1 finding in 1 file.",
				"",
			].join("\n"),
		);
	});

	it("escapes control characters in a check's name, reason, and error", () => {
		const hostile = new Adjudication({
			findings: [],
			manifest: [],
			checks: [{ name: "lens.x\u001b[2J", status: "failed", reason: "bad\nline", error: "\u202egnp.ts" }],
			config: defaultConfig,
		}).adjudicate();
		const text = hostile.render();
		expect(text).toContain("  lens.x\\u001b[2J  failed: bad\n    line\n    Error: \\u202egnp.ts\n");
	});
});

describe("verification rendering", () => {
	it("escapes verification text, shows corrections, and reveals refutations only with all", async () => {
		const finding = Finding.create({
			...evalInput,
			failureScenario: "The input fails.",
			verification: {
				verdict: "refuted",
				reason: "A guard prevents it.\u001b[2J\nMore proof.",
				correction: "Use the guarded value.",
				executor: "llm",
				model: "fake/judge",
				version: "v1",
			},
		});
		const verdict = new Adjudication({
			findings: [finding],
			manifest: ["verifier"],
			checks: [{ name: "verifier", status: "ran" }],
			config: defaultConfig,
			verificationRan: true,
			unverifiedLevel: true,
		}).adjudicate();
		expect(verdict.render()).toContain("1 refuted finding not shown.");
		expect(verdict.render()).not.toContain("Verified:");
		const rendered = verdict.render(new Rendering({ all: true }));
		expect(rendered).toContain("Refuted: 1 finding");
		expect(rendered).toContain(" | Refuted | ");
		expect(rendered).toContain("Verified: fake/judge: A guard prevents it.\\u001b[2J");
		expect(rendered).toContain("Correction: Use the guarded value.");
		expect(verdict.verificationCounts()).toEqual({ confirmed: 0, plausible: 0, refuted: 1, unverified: 0 });
		await expect(rendered).toMatchFileSnapshot("./golden/verification.txt");
	});
});

describe("what decided a finding", () => {
	const own = { check: "lens.cleanup", rule: "reuse" };
	const table = {
		check: "lens.cleanup",
		rule: "reuse",
		requirement: { entry: "table", key: "resolution.P1" },
	} as const;

	it("names the file, the key, and the entry the requirement came from", () => {
		expect(describeDecision({ ...table, file: "services/payments/melian.yaml" }, own)).toBe(
			"services/payments/melian.yaml: resolution.P1, the table",
		);
		const rule = { entry: "rule", key: "resolution.checks.lens.cleanup.rules.reuse.P2" } as const;
		expect(describeDecision({ ...table, file: "melian.yaml", requirement: rule }, own)).toBe(
			"melian.yaml: resolution.checks.lens.cleanup.rules.reuse.P2, the rule entry",
		);
		expect(
			describeDecision({ ...table, requirement: { entry: "check", key: "resolution.checks.lens.cleanup.P2" } }, own),
		).toBe("resolution.checks.lens.cleanup.P2, the check entry");
		expect(describeDecision({ ...table, requirement: { entry: "built-in" } }, own)).toBe("the built-in table");
	});

	it("names a ceiling in force, and a lens whose default applied", () => {
		const ceiling = { entry: "check", key: "resolution.checks.lens.cleanup.ceiling" } as const;
		expect(
			describeDecision({ ...table, file: "a/melian.yaml", requirement: { entry: "built-in" }, ceiling }, own),
		).toBe("a/melian.yaml: the built-in table, under the ceiling resolution.checks.lens.cleanup.ceiling");
		const declared = { entry: "lens-default", key: "resolution.ceiling" } as const;
		const mapped = { entry: "lens-default", key: "resolution.P3" } as const;
		expect(describeDecision({ ...table, lens: "cleanup", requirement: mapped, ceiling: declared }, own)).toBe(
			"lens cleanup's default: resolution.P3, the lens's default, under the ceiling resolution.ceiling",
		);
	});

	it("names the report it decided for only when that is another check or rule", () => {
		expect(describeDecision({ ...table, check: "static.biome", rule: "biome/a" }, own)).toBe(
			"resolution.P1, the table; as static.biome reported it under biome/a",
		);
		expect(describeDecision({ ...table, rule: "altitude" }, own)).toBe(
			"resolution.P1, the table; as lens.cleanup reported it under altitude",
		);
		const guardrails = { check: "guardrails", rule: "guardrail/forbidden-patterns" };
		const focused = { ...table, check: "guardrails", rule: "guardrail/forbidden-patterns/focused-test" };
		expect(describeDecision(focused, guardrails)).toBe("resolution.P1, the table");
		expect(describeDecision({ ...focused, rule: "guardrail/forbidden-patterns-extra" }, guardrails)).toContain(
			"as guardrails reported it under guardrail/forbidden-patterns-extra",
		);
		const { rule: _, ...unruled } = table;
		expect(describeDecision({ ...unruled, check: "guardrails" }, { check: "guardrails", rule: "guardrail/x" })).toBe(
			"resolution.P1, the table",
		);
		expect(describeDecision(unruled, { check: "guardrails", rule: "guardrail/x" })).toBe(
			"resolution.P1, the table; as lens.cleanup reported it",
		);
	});

	it("names the cap or the floor that moved the result", () => {
		expect(describeDecision({ ...table, cap: "pre-existing" }, own)).toBe(
			"resolution.P1, the table; capped as pre-existing",
		);
		const capBy = { file: "melian.yaml", key: "resolution.preExisting.P0" };
		expect(describeDecision({ ...table, cap: "pre-existing", capBy }, own)).toBe(
			"resolution.P1, the table; capped as pre-existing by melian.yaml's resolution.preExisting.P0",
		);
		expect(describeDecision({ ...table, cap: "unproven-cause" }, own)).toContain("no cause location proves");
		expect(describeDecision({ ...table, cap: "unverified" }, own)).toContain(
			"no verifier judgement counted toward it",
		);
		expect(describeDecision({ ...table, floor: "policy-change" }, own)).toContain(
			"held at acknowledge as a change to policy",
		);
		expect(describeDecision({ ...table, floor: "injection-attempt" }, own)).toContain("as an injection attempt");
		expect(describeDecision({ ...table, cap: "pre-existing", floor: "pre-existing-important" }, own)).toBe(
			"resolution.P1, the table; capped as pre-existing; held at advisory as pre-existing and important",
		);
	});

	it("prints the line under a finding only when asked, and only once adjudication decided it", () => {
		const produced = Finding.create({ ...evalInput, resolution: undefined, file: "src/\u001b[31m.ts" });
		const source = {
			resolution: {},
			layers: [{ file: "src/\u001b[31m/melian.yaml", resolution: { P1: "block" } as const }],
		};
		const resolved = produced.resolved(source);
		expect(resolved.render(new Rendering({ decided: true })).split("\n")[1]).toBe(
			"    Decided by: src/\\u001b[31m/melian.yaml: resolution.P1, the table",
		);
		expect(resolved.render()).not.toContain("Decided by");
		expect(produced.render(new Rendering({ decided: true }))).not.toContain("Decided by");
	});
});

// A verdict main stored before the verify phase recorded what it sent capped every unjudged lens report, asked or not.
describe("the unverified cap's reason", () => {
	const line = (verdict: Verdict) =>
		verdict
			.render(new Rendering({ decided: true }))
			.split("\n")
			.find((text) => text.includes("Decided by"));
	const reason =
		"    Decided by: resolution.P1, the table; capped at advisory, since no verifier judgement counted toward it";

	it("reads true of a verdict main stored before this rule and of one decided now", () => {
		const stored = Verdict.from(
			JSON.parse(readFileSync(new URL("./fixtures/unverified-cap-main/verdict.json", import.meta.url), "utf8")),
		);
		const report = Finding.create({
			...evalInput,
			resolution: undefined,
			source: { check: "lens.a", version: "v1@careful" },
			failureScenario: "An empty input fails.",
		});
		const now = new Adjudication({
			findings: [report],
			manifest: [],
			checks: [],
			config: defaultConfig,
			verificationRan: true,
			unverifiedLevel: true,
		}).adjudicate();
		expect(line(stored)).toBe(reason);
		expect(line(now)).toBe(reason);
	});
});
