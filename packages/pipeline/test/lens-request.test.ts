import { readFileSync } from "node:fs";
import {
	type LensProbingWording,
	type LensToolName,
	lensProbingWording,
	maxFindingTextBytes,
	type Severity,
	type TreeConfiguration,
} from "@melian-agent/core";
import { keyCoverage } from "@melian-agent/core/testing";
import { describe, expect, it, vi } from "vitest";
import { melianInstall } from "../src/code-version.ts";
import { handoverWording, lensRequest, type MutantLister } from "../src/lens-request.ts";
import {
	injectionPolicySection,
	lensListedTools,
	readDiff,
	readStandards,
	recordPlan,
	reportFinding,
	runProbe,
	skipAttack,
	unreadWording,
} from "../src/lens-tools.ts";
import { probingWording, probingWordingOf } from "../src/probing.ts";
import { identityNonce, injectionPolicy } from "../src/untrusted.ts";
import { withMovedPackage } from "./fixtures/moved-package.ts";

const sample = {
	run: {
		key: "correctness@1@careful",
		name: "correctness",
		version: "1",
		level: "careful",
		band: "quick-thorough",
		route: [
			{ provider: "anthropic", modelId: "claude-a" },
			{ provider: "openai-codex", modelId: "gpt-c", thinking: "medium" },
		],
		thinking: "high",
		verify: true,
		instructions: "Find defects.",
		standards: ["docs/guidelines/pipeline.md"],
		standardsOmitted: true,
		tools: ["read_file", "search"] as LensToolName[],
		severities: ["P1", "P2"],
		rules: [{ id: "logic-error", description: "A wrong result." }],
		budget: { findings: 8, tokens: 600_000, tools: 90 },
		coverage: { scope: "files", paths: ["src/**"], nearer: ["src/a/**"], moved: ["old/a.ts"] },
		prompt: "+const total = price * count;",
		unread: "git could not read the head",
		probe: {
			route: [{ provider: "openai-codex", modelId: "gpt-b" }],
			thinking: "low",
			instructions: "Run the plan.",
			environment: {
				writer: { trusted: true, by: "reviewer" },
				trustWriters: true,
				timeout: 30,
				read: ["/usr/lib"],
				host: { platform: "linux", sandbox: "bubblewrap", sandboxVersion: "0.0.81", arch: "x64", node: "24.1.0" },
			},
			onLevelTier: true,
		},
	},
	nonce: "a".repeat(24),
	base: "b".repeat(40),
	head: "c".repeat(40),
	tree: "sanitised" as TreeConfiguration,
	escalateAt: "P1" as Severity,
	escalation: { next: "d".repeat(64) },
	callers: "## Callers\nsrc/b.ts calls total()",
	standards: {
		sections: [{ path: "AGENTS.md", content: "Keep functions small." }],
		source: { kind: "revision", commit: "b".repeat(40) },
		trusted: "revision",
	},
};

type Sample = typeof sample;

// The run as the review builds it: whatever is quoted, inside boundaries of the nonce it is rendered under, with the
// caller section when asked for it.
function build(input: Sample & { readonly mutants?: MutantLister; readonly owed?: string }, request = lensRequest) {
	const { escalation, callers, ...rest } = input;
	return request({
		...rest,
		...(escalation === undefined ? {} : { escalation }),
		run: (nonce, withCallers) => ({
			...input.run,
			instructions: `<untrusted-${nonce}>${input.run.instructions}</untrusted-${nonce}>${withCallers ? callers : ""}`,
			prompt: `<untrusted-${nonce}>${input.run.prompt}</untrusted-${nonce}>`,
		}),
	});
}

const specOf = ({
	name,
	description,
	parameters,
	outputLimits,
	argumentBytes,
	textBytes,
}: {
	name: string;
	description: string;
	parameters: unknown;
	outputLimits?: unknown;
	argumentBytes?: number;
	textBytes?: number;
}) => ({
	name,
	description,
	parameters,
	...(outputLimits === undefined ? {} : { outputLimits }),
	...(argumentBytes === undefined ? {} : { argumentBytes }),
	...(textBytes === undefined ? {} : { textBytes }),
});

describe("lensRequest", () => {
	it("keys every input but the nonce", () => {
		const tools = ["read_file", "search", "list_files", "graph_definitions"];
		// A run that probes names a lens with probing wording of its own.
		const vary = (name: string, value: unknown) =>
			name.startsWith("run.tools.")
				? tools.find((tool) => tool !== value)
				: name === "run.name"
					? "tests"
					: undefined;
		expect(keyCoverage(build, sample, { excluded: ["nonce", "callers"], vary })).toEqual([]);
	});

	it("shows the lens its run under the review's nonce with its callers, and keys it under the fixed one without", () => {
		const asked = build(sample);
		expect(asked.producer).toBe("lens");
		expect(asked.unkeyed.nonce).toBe("a".repeat(24));
		expect(asked.unkeyed.bestEffort).toEqual({
			...sample.run,
			instructions: `<untrusted-${"a".repeat(24)}>Find defects.</untrusted-${"a".repeat(24)}>${sample.callers}`,
			prompt: `<untrusted-${"a".repeat(24)}>+const total = price * count;</untrusted-${"a".repeat(24)}>`,
		});
		expect(asked.request.run).toEqual({
			...sample.run,
			instructions: `<untrusted-${identityNonce}>Find defects.</untrusted-${identityNonce}>`,
			prompt: `<untrusted-${identityNonce}>+const total = price * count;</untrusted-${identityNonce}>`,
		});
		expect(JSON.stringify(asked.request)).not.toContain("a".repeat(24));
	});

	it("keys the system prompt's policy and every tool the run's conversations are offered, by its whole definition", () => {
		const { request } = build(sample);
		expect(request.policy).toEqual({ section: "injection_policy", text: injectionPolicy(identityNonce) });
		expect(request.handover).toEqual({ continue: handoverWording.continue, fresh: handoverWording.fresh });
		expect(request.unread).toEqual(unreadWording);
		expect(build({ ...sample, run: { ...sample.run, tools: [] } }).request.unread).toBeUndefined();
		expect(request.tools).toEqual(
			[lensListedTools.read_file, lensListedTools.search, readDiff, reportFinding, recordPlan].map(specOf),
		);
		expect(request.probing).toEqual({
			tools: [lensListedTools.read_file, lensListedTools.search, reportFinding, runProbe, skipAttack].map(specOf),
		});
	});

	it("keys Melian's whole install, which holds Pi Durable and pi-ai, which render the conversation and send it", () => {
		expect(build(sample).request.packages).toBe(melianInstall().digest);
	});

	it("asks again when any package in Melian's install moves, one Pi never imports included", {
		tags: ["needs-own-packages"],
	}, async () => {
		const before = build(sample).key;
		const rebuilt = async () => {
			vi.resetModules();
			return build(sample, (await import("../src/lens-request.ts")).lensRequest).key;
		};
		expect(await withMovedPackage("long", "0.0.1", rebuilt)).not.toBe(before);
		expect(await withMovedPackage("yaml", "0.0.1", rebuilt)).not.toBe(before);
		vi.resetModules();
		expect(await rebuilt()).toBe(before);
	});

	it("asks again when the policy's section name changes", () => {
		const before = build(sample).key;
		const policy = injectionPolicySection as { key: string };
		const original = policy.key;
		try {
			policy.key = "policy";
			expect(build(sample).key).not.toBe(before);
		} finally {
			policy.key = original;
		}
		expect(build(sample).key).toBe(before);
	});

	it("keys each offered tool's output limits and argument bound, and the bounds every tool cuts what it shows to", () => {
		const { request } = build(sample);
		expect(request.limits).toEqual({ shownBytes: 48 * 1024, readLines: 2000 });
		const read = request.tools.find(({ name }) => name === "read_file") as Record<string, unknown>;
		expect(read.outputLimits).toEqual(lensListedTools.read_file.outputLimits);
		expect(read.argumentBytes).toBe(8192);
		const plan = request.tools.find(({ name }) => name === "record_plan") as Record<string, unknown>;
		expect(plan.argumentBytes).toBe(recordPlan.argumentBytes);
		const before = build(sample).key;
		const tool = lensListedTools.read_file as { outputLimits?: { maxBytes?: number; maxLines?: number } };
		const original = tool.outputLimits;
		try {
			tool.outputLimits = { ...original, maxBytes: 1024 };
			expect(build(sample).key).not.toBe(before);
		} finally {
			tool.outputLimits = original;
		}
		expect(build(sample).key).toBe(before);
	});

	it("keys the bound on a finding's text, so a lens is asked again under a new one", () => {
		const before = build(sample);
		const report = before.request.tools.find(({ name }) => name === "report_finding") as Record<string, unknown>;
		expect(report.textBytes).toBe(maxFindingTextBytes);
		const tool = reportFinding as { textBytes: number };
		try {
			tool.textBytes = maxFindingTextBytes + 1;
			expect(build(sample).key).not.toBe(before.key);
		} finally {
			tool.textBytes = maxFindingTextBytes;
		}
		expect(build(sample).key).toBe(before.key);
	});

	it("keys list_mutants by a description that carries its cap, so a new cap asks again", async () => {
		const asking = {
			...sample,
			run: { ...sample.run, tools: ["list_mutants"] as LensToolName[] },
			mutants: "unavailable" as MutantLister,
		};
		const before = build(asking);
		expect(before.request.tools).toContainEqual(specOf(lensListedTools.list_mutants));
		vi.resetModules();
		vi.doMock("../src/mutant-listing.ts", async (original) => ({
			...(await original<object>()),
			maxListedMutants: 100,
		}));
		try {
			const reloaded = await import("../src/lens-request.ts");
			const tools = await import("../src/lens-tools.ts");
			expect(tools.lensListedTools.list_mutants.description).toContain("At most 100 a call");
			expect(build(asking, reloaded.lensRequest).key).not.toBe(before.key);
		} finally {
			vi.doUnmock("../src/mutant-listing.ts");
			vi.resetModules();
		}
	});

	describe("the instrumenter that answers list_mutants", () => {
		const lister = { version: "10.0.0", source: "checkout" as const, packages: "e".repeat(64), identified: true };
		const asking = {
			...sample,
			run: { ...sample.run, tools: ["read_file", "list_mutants"] as LensToolName[] },
			mutants: lister as MutantLister,
		};
		const tools = ["read_file", "search", "list_files", "list_mutants"];

		it("keys its version, source and packages, and every other input, for a run offered list_mutants", () => {
			const vary = (name: string, value: unknown) =>
				name.startsWith("run.tools.")
					? tools.find((tool) => tool !== value && !asking.run.tools.includes(tool as LensToolName))
					: name === "mutants.source"
						? "melian"
						: name === "run.name"
							? "tests"
							: undefined;
			expect(keyCoverage(build, asking, { excluded: ["nonce", "callers"], vary })).toEqual([]);
		});

		it("keys an instrumenter that cannot be found apart from every one that can", () => {
			const keys = (
				["unavailable", lister, { ...lister, source: "melian" }, { ...lister, version: "unavailable" }] as const
			).map((mutants) => build({ ...asking, mutants: mutants as MutantLister }).key);
			expect(new Set(keys).size).toBe(4);
		});

		it("leaves a run not offered list_mutants keyed as before, byte for byte", () => {
			const without = build(sample);
			const given = build({ ...sample, mutants: lister });
			expect(given.key).toBe(without.key);
			expect(given.request).not.toHaveProperty("mutants");
		});

		it("refuses to key a run offered list_mutants without the instrumenter", () => {
			const { mutants: _, ...missing } = asking;
			expect(() => build(missing)).toThrow("list_mutants");
		});
	});

	it("offers read_standards to a run that looks standards up, and keys each by name and text", () => {
		const { probe: _, ...run } = sample.run;
		const { callers: _c, ...rest } = sample;
		const named = (digest: string, name = "docs/a.md") => ({
			source: { kind: "revision", commit: "b".repeat(40) },
			trusted: true,
			files: [{ name, path: name, title: "A", digest }],
		});
		const of = (given?: object) =>
			lensRequest({ ...rest, run: () => ({ ...run, ...(given === undefined ? {} : { named: given }) }) });
		expect(of(named("1")).request.tools).toEqual(
			[lensListedTools.read_file, lensListedTools.search, readDiff, readStandards, reportFinding].map(specOf),
		);
		expect(
			new Set([of(), of(named("1")), of(named("2")), of(named("1", "docs/b.md"))].map(({ key }) => key)).size,
		).toBe(4);
	});

	it("offers a run that does not probe no planner tool, and keys no probing text", () => {
		const { probe: _, ...run } = sample.run;
		const { callers: _c, ...rest } = sample;
		const { request } = lensRequest({ ...rest, run: () => run });
		expect(request.tools).toEqual(
			[lensListedTools.read_file, lensListedTools.search, readDiff, reportFinding].map(specOf),
		);
		expect(request).not.toHaveProperty("probing");
	});

	it("offers a lens that lists no tool no read_diff, since its prompt quotes the diff", () => {
		const { probe: _, ...run } = sample.run;
		const { callers: _c, ...rest } = sample;
		const { request } = lensRequest({ ...rest, run: () => ({ ...run, tools: [] }) });
		expect(request.tools).toEqual([reportFinding].map(specOf));
	});

	it("keys a run under one configuration mode apart from the same run under the other, either way round", () => {
		const sanitised = build(sample).key;
		const asWritten = build({ ...sample, tree: "asWritten" }).key;
		expect(asWritten).not.toBe(sanitised);
		expect(build({ ...sample, tree: "sanitised" }).key).toBe(sanitised);
		expect(build({ ...sample, tree: "asWritten" }).key).toBe(asWritten);
	});

	it("keys a run under one owed answer apart from another, and keys no answer as before", () => {
		const none = build(sample);
		const one = build({ ...sample, owed: "e".repeat(64) });
		expect(none.request).not.toHaveProperty("owed");
		expect(one.request.owed).toBe("e".repeat(64));
		expect(one.key).not.toBe(none.key);
		expect(build({ ...sample, owed: "f".repeat(64) }).key).not.toBe(one.key);
		expect(build({ ...sample, owed: "e".repeat(64) }).key).toBe(one.key);
	});

	it("keys a capped escalation apart from one that moves on, and both apart from none", () => {
		const moves = build(sample).key;
		const capped = build({ ...sample, escalation: { cap: "at its ceiling" } as unknown as Sample["escalation"] }).key;
		const none = build({ ...sample, escalation: undefined as unknown as Sample["escalation"] }).key;
		expect(new Set([moves, capped, none]).size).toBe(3);
	});

	it("keys its own lens's probing wording for a run that probes, the shared lines for one that carries its findings on, and none otherwise", () => {
		const { probe: _, ...plain } = sample.run;
		const capped = { cap: "at its ceiling" } as unknown as Sample["escalation"];
		const none = undefined as unknown as Sample["escalation"];
		expect(build(sample).request.wording).toEqual(probingWordingOf("correctness"));
		expect(build({ ...sample, escalation: none }).request.wording).toEqual(probingWordingOf("correctness"));
		expect(build({ ...sample, run: plain as Sample["run"] }).request.wording).toEqual(probingWording);
		expect(build({ ...sample, run: plain as Sample["run"], escalation: capped }).request).not.toHaveProperty(
			"wording",
		);
		expect(build({ ...sample, run: plain as Sample["run"], escalation: none }).request).not.toHaveProperty("wording");
	});

	// The golden was written by main's code at 512c8ae2, from the one table every lens then shared, and rewritten from
	// code for issue #511, whose wording names where the checkout is, the stand-in rule and the cause file.
	// Issue #493 changed its probesAnswer, unansweredOne and unansweredMany on purpose: an exit of 125 shows nothing.
	// Issue #660 replaced unansweredOne and unansweredMany on purpose, with a line for each failed probe left open.
	// Issue #497 changed plannerRole on purpose: the planner reports what it reads and records its plan before reading deeply.
	// Issue #690 added probesSandbox on purpose: what the sandbox lets a probe write and run, for every repository.
	// Issue #728 added repositoryHeading on purpose: the heading over the section the lens files give the prober.
	// Issue #725 added proberTools on purpose: the line naming the pinned tools the base policy puts on a probe's PATH.
	it("keys the trust-boundary lens's probing wording as the recorded table", () => {
		const golden = JSON.parse(
			readFileSync(new URL("./golden/trust-boundary-probing-wording.json", import.meta.url), "utf8"),
		);
		const run = { ...sample.run, name: "trust-boundary" };
		expect(build({ ...sample, run }).request.wording).toEqual(golden);
	});

	it("keys a probing run's planner wording, which asks for what it finds by reading, and a reading run's no wording", () => {
		const { probe: _, ...plain } = sample.run;
		const none = undefined as unknown as Sample["escalation"];
		const probing = build(sample).request.wording as Record<string, string>;
		expect(probing.plannerRole).toContain(
			"Report each defect you find by reading with report_finding, with no probe",
		);
		expect(probing.plannerRole).not.toContain("you report no finding but an injection attempt");
		expect(build({ ...sample, run: plain as Sample["run"], escalation: none }).request).not.toHaveProperty("wording");
	});

	it("changes a probing run's key when its own lens's wording changes, and no other lens's key", () => {
		const words = lensProbingWording as Map<string, LensProbingWording>;
		const { probe: _, ...plain } = sample.run;
		const runs = {
			probing: sample,
			other: { ...sample, run: { ...sample.run, name: "trust-boundary" } },
			escalating: { ...sample, run: plain as Sample["run"] },
		};
		const before = Object.fromEntries(Object.entries(runs).map(([name, each]) => [name, build(each).key]));
		const own = words.get("correctness")!;
		words.set("correctness", { ...own, plannerPlan: `${own.plannerPlan} Plan again.` });
		try {
			expect(build(runs.probing).key).not.toBe(before.probing);
			expect(build(runs.other).key).toBe(before.other);
			expect(build(runs.escalating).key).toBe(before.escalating);
		} finally {
			words.set("correctness", own);
		}
		expect(build(runs.probing).key).toBe(before.probing);
	});

	it("refuses to key a run that probes in a lens with no probing wording of its own", () => {
		expect(() => build({ ...sample, run: { ...sample.run, name: "security" } })).toThrow(
			"the security lens has no probing wording of its own, so it cannot probe",
		);
	});

	it("writes neither escalation field for a run with no escalation severity and no next run", () => {
		const { escalateAt: _e, ...rest } = sample;
		const { request } = build({ ...rest, escalation: undefined } as unknown as Sample);
		expect(request).not.toHaveProperty("escalateAt");
		expect(request).not.toHaveProperty("escalation");
	});

	it("keys a review whose callers are unavailable as one with them, since they are best effort", () => {
		expect(build({ ...sample, callers: "" }).key).toBe(build(sample).key);
		expect(JSON.stringify(build(sample).request)).not.toContain("calls total()");
	});
});
