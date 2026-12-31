import { createHash } from "node:crypto";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
	Changeset,
	everyRecordCounts,
	Lens,
	type LensPayload,
	loadConfig,
	MemoryRecordStore,
	type RecordEnvelope,
	RecordSet,
	reviewPayloads,
	SharedRecord,
	Standards,
	type VerificationPayloadV6,
} from "@melian-agent/core";
import {
	backgroundContext as context,
	createMemoryStorage,
	openReviewHarness,
	type ProbeToolSource,
	type ReviewHarness,
	ROOT_CONVERSATION_ID,
	reviewChangeset,
} from "@melian-agent/pipeline";
import {
	createFakeModels,
	fauxAssistantMessage,
	fauxToolCall,
	type ScriptedReply,
	scriptConversations,
	systemPromptOf,
	textOf,
	unconfinedSandbox,
	type VerifierScript,
} from "@melian-agent/pipeline/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CarriedFindings, type CarriedInput } from "../src/carried.ts";
import { ChangeLenses } from "../src/change-lenses.ts";
import { type CoverageAnswer, CoverageReader, PresentChange } from "../src/coverage-reader.ts";
import { KeptProbeRuns, rerunReports } from "../src/kept-probes.ts";
import { FilePolicies } from "../src/policy-digest.ts";
import type { ProbeRun } from "../src/probing.ts";
import { verifierMarker } from "../src/verification-instructions.ts";
import { baseAndHead, commit, gitIn, isolatedGitEnv, writeFiles } from "./fixtures/repo.ts";

const planner = "Your role at this level: the attack planner";
const prober = "You are the prober for the trust-boundary lens";
const load = (body: string) => `export function load(path) {\n\t${body}\n}\n`;
const open = "return `read ${path}`;";
const attack = (target: string) => ({
	target,
	reason: "an author's path is read as it is",
	passing: "load refuses the path and the probe prints held",
	failing: "load reads the path and the probe prints ESCAPED",
});
// Fails while load() reads `path`. It says what it met, as a prober is told to.
let prelude = "";
const probe = (path: string) =>
	`${prelude}import { join } from "node:path";
const { load } = await import(join(process.cwd(), "src/load.mjs"));
let said;
try { said = load(${JSON.stringify(path)}); } catch (error) { console.log("held", error.message); process.exit(0); }
console.log("ESCAPED", said);
process.exit(1);
`;
const finding = (id: string) => ({
	file: "src/load.mjs",
	line: 2,
	rule: "path-traversal",
	severity: "P1",
	explanation: { what: "load reads any path", why: "the path is the author's", fix: "confine it" },
	failureScenario: 'load("../secret") returns what a caller never meant to expose',
	evidence: [{ file: "src/load.mjs", line: 2, role: "cause" }],
	probe: id,
});

let repo: string;
const opened: ReviewHarness[] = [];
// The repository, its base holding the policy under which a file's second read counts: the lens at a level that probes, on
// the fake model, and `more` of the policy.
function prepare(more = "") {
	const policy = `tiers:
  full: [lens.trust-boundary]
lenses:
  trust-boundary:
    level: { floor: deep, ceiling: deep }
models:
  heavy: { model: faux/faux-1 }
${more}`;
	if (repo !== undefined) rmSync(repo, { recursive: true, force: true });
	repo = baseAndHead(
		{ "melian.yaml": policy, "src/load.mjs": load('return "nothing";') },
		{ "src/load.mjs": load(open) },
	);
}
beforeEach(() => {
	for (const [key, value] of Object.entries(isolatedGitEnv)) vi.stubEnv(key, value);
	prelude = "";
	prepare();
});
afterEach(async () => {
	for (const each of opened.splice(0)) await each.close();
	vi.unstubAllEnvs();
	rmSync(repo, { recursive: true, force: true });
});

const call = (name: string, args: Record<string, unknown>) =>
	fauxAssistantMessage(fauxToolCall(name, args as Parameters<typeof fauxToolCall>[1]), { stopReason: "toolUse" });

// The prober's turns: for each path, a probe of its own attack and a report of the one finding on it.
const proving = (paths: readonly string[]): ScriptedReply[] => [
	...paths.flatMap((path, index): ScriptedReply[] => [
		call("run_probe", { attack: index + 1, script: probe(path) }),
		(messages) => call("report_finding", finding(/probe (p[0-9]+)/.exec(messages.map(textOf).at(-1)!)![1]!)),
	]),
	fauxAssistantMessage("Done."),
];

type Round = {
	readonly proves?: readonly string[];
	// What the verifier answers, or `false` for one whose model fails.
	readonly verifier?: VerifierScript | false;
	// Where probes read the pinned tools the policy names.
	readonly tools?: ProbeToolSource;
	readonly carried?: CarriedInput;
	readonly trusted?: false;
	readonly on?: ReviewHarness;
	// What a report's own probe runs as, given where it runs: where it was found or here; itself for nothing.
	readonly running?: (at: string) => string | undefined;
};

async function lensesOf() {
	return (await Lens.builtins())
		.filter(({ name }) => name === "trust-boundary")
		.map((lens) =>
			Lens.from({ ...lens.toJSON(), levels: { ...lens.levels, deep: { ...lens.level("deep"), probe: {} } } }),
		);
}

// The policy both rounds and their answer are read under: the base's own.
async function policyOf(changeset: Changeset) {
	const policy = { kind: "revision", commit: changeset.revision.base } as const;
	const paths = changeset.revision.paths();
	const { config } = await loadConfig(repo, policy, ".");
	return { policy, config, lenses: await lensesOf(), standards: await Standards.load(repo, policy, paths) };
}

async function answerOf(stored: readonly RecordEnvelope[]): Promise<CoverageAnswer> {
	const changeset = await Changeset.resolve(repo, "main...feature");
	const records = RecordSet.of([...stored], { counts: everyRecordCounts, payloads: reviewPayloads });
	const { policy, config, lenses, standards } = await policyOf(changeset);
	const floor = "careful";
	return CoverageReader.of(records, changeset.id).read(
		await PresentChange.read(changeset, records),
		await FilePolicies.read({
			changeset,
			policy,
			config,
			standards,
			floor,
			lenses: await ChangeLenses.read({ changeset, lenses, config, tier: "full", policy, floor }),
		}),
	);
}

async function carry(stored: readonly RecordEnvelope[]): Promise<CarriedInput> {
	const { candidates, relied } = await answerOf(stored);
	const named = new Set(
		candidates.flatMap(({ sightings, answers }) => [...sightings.map(({ record }) => record), ...answers]),
	);
	return { candidates, records: stored.filter((each) => named.has(SharedRecord.parseEnvelope(each).id)), relied };
}

// One round of the trust-boundary lens at a level that probes. With `carried`, it decides from the store as an
// owed-only round does, and its lens reads the change again and reports nothing.
async function round(
	store: MemoryRecordStore,
	{ proves = [], verifier = {}, carried, trusted, on, running, tools }: Round,
) {
	const fake = createFakeModels();
	const ran: string[] = [];
	const harness =
		on ??
		(await openReviewHarness(createMemoryStorage(), fake.review, {
			retry: false,
			...(tools === undefined ? {} : { probeTools: tools }),
			probeSandbox: unconfinedSandbox((command) => {
				// Melian also starts an empty probe to see that the sandbox works; only a report's own counts here.
				const [, tree] = /^cd '([^']+\/tree)'/.exec(command) ?? [];
				const script = tree === undefined ? "" : join(tree, "../probe/probe.mjs");
				if (!existsSync(script) || !readFileSync(script, "utf8").includes("ESCAPED")) return command;
				const at = readFileSync(join(tree!, "src/load.mjs"), "utf8") === load(open) ? "found" : "here";
				ran.push(at);
				const replacing = running?.(at);
				return replacing === undefined ? command : `printf '${replacing}' > '${script}' && ${command}`;
			}),
		}));
	if (on === undefined) opened.push(harness);
	const attacks = (proves.length === 0 ? ["a look"] : proves).map(attack);
	const requests = scriptConversations(
		fake,
		[
			{
				match: planner,
				replies: [
					call("read_diff", { paths: ["src/load.mjs"] }),
					call("record_plan", { attacks }),
					fauxAssistantMessage("Planned."),
				],
			},
			...(verifier === false ? [{ match: verifierMarker, replies: [] }] : []),
			// The lens itself, where no probe may run.
			{ match: "You are the trust-boundary reviewer", replies: [fauxAssistantMessage("No findings.")] },
			{
				match: prober,
				replies:
					proves.length > 0
						? proving(proves)
						: [call("skip_attack", { attack: 1, reason: "nothing to try" }), fauxAssistantMessage("Done.")],
			},
		],
		verifier === false ? {} : verifier,
	);
	const changeset = await Changeset.resolve(repo, "main...feature");
	const held = await store.list(changeset.id);
	const outcome = await reviewChangeset({
		harness,
		changeset,
		...(await policyOf(changeset)),
		models: fake.review,
		checks: [],
		records: store,
		writer: trusted === false ? { trusted: false, detail: "nobody vouched" } : { trusted: true, by: "reviewer" },
		...(carried === undefined
			? {}
			: {
					owed: {
						rows: [],
						hash: "a".repeat(64),
						basis: { policy: "f".repeat(40), store: { dir: [] } },
						carried,
						reader: {
							answer: await answerOf(held),
							with: (own) =>
								answerOf([...new Map([...held, ...own].map((each) => [JSON.stringify(each), each])).values()]),
						},
					},
				}),
	}).then(
		({ verdict }) => [verdict.status, ...verdict.notRun.map(({ reason }) => reason)].join(" "),
		(error: Error) => error.message,
	);
	const stored = await store.list(changeset.id);
	const before = new Set(held.map((each) => SharedRecord.parseEnvelope(each).id));
	const added = stored.filter((each) => !before.has(SharedRecord.parseEnvelope(each).id));
	const asked = (requests[verifierMarker] ?? []).filter((messages) =>
		messages.every(({ role }) => role !== "assistant"),
	);
	return {
		harness,
		stored,
		ran,
		outcome,
		head: changeset.revision.head,
		claims: (added.find(({ kind }) => kind === "verification")?.payload as VerificationPayloadV6 | undefined)?.claims,
		shown: asked.map((messages) => messages.map(textOf).join("\n")),
		prompts: asked.map((messages) => systemPromptOf(messages)),
	};
}

// A round lists the records it names in ID order.
const sortedRecords = (envelope: RecordEnvelope): RecordEnvelope => {
	const payload = envelope.payload as Record<string, unknown>;
	const sort = (value: unknown) =>
		Array.isArray(value) && value.every((each) => typeof each === "string") ? [...value].sort() : value;
	return {
		...envelope,
		payload: Object.fromEntries(Object.entries(payload).map(([key, value]) => [key, sort(value)])) as never,
	};
};

const confined = 'if (path.includes("..")) throw new Error("outside");\n\treturn `read ${path}`;';

describe("the runs a review may spend on earlier reports' probes", () => {
	// `count` reports of one finding, each proved by a probe of its own, as records an answer carries.
	async function carrying(count: number, script = (index: number) => `process.exit(${index} + 1);\n`) {
		const store = new MemoryRecordStore({ payloads: reviewPayloads });
		const first = await round(store, { proves: ["../secret"] });
		commit(repo, { "src/load.mjs": load(confined) });
		const { candidates, records, relied } = await carry(first.stored);
		const [lens] = records.filter(({ kind }) => kind === "lens");
		const { sightings } = lens!.payload as LensPayload;
		const made = Array.from({ length: count }, (_, index) =>
			SharedRecord.parse(
				{
					...lens!,
					key: index.toString(16).padStart(64, "0"),
					payload: {
						...(lens!.payload as LensPayload),
						sightings: [{ ...sightings[0]!, probes: [{ ...sightings[0]!.probes![0]!, script: script(index) }] }],
					} as never,
				},
				reviewPayloads,
			),
		);
		const finding = candidates[0]!.sightings[0]!;
		const input: CarriedInput = {
			candidates: [{ ...candidates[0]!, sightings: made.map(({ id }) => ({ ...finding, record: id })) }],
			records: made.map((record) => record.toJSON()),
			relied,
		};
		const { harness } = first.harness;
		const at = (await Changeset.resolve(repo, "main...feature")).revision;
		const carried = CarriedFindings.from(input, (await Changeset.resolve(repo, "main...feature")).id);
		const calls: string[] = [];
		const of = (run: (head: string) => ProbeRun) =>
			rerunReports(
				harness,
				ROOT_CONVERSATION_ID,
				at,
				carried.proved(),
				async () => async (_, head) => {
					calls.push(head === at.head ? "here" : "found");
					return run(head);
				},
				context,
			);
		const ended = (exitCode: number): ProbeRun => ({
			result: { exitCode, signal: null, output: "", truncated: false, timedOut: false },
			milliseconds: 1,
		});
		return { of, at, calls, ended };
	}

	it("are 48, four to a probe, and the reports past them wait", { timeout: 60_000 }, async () => {
		const { of, at, calls, ended } = await carrying(13);
		const outcomes = await of((head) => ended(head === at.head ? 0 : 1));
		expect(calls).toHaveLength(48);
		expect(outcomes.map((each) => "why" in each)).toEqual([...Array(12).fill(false), true]);
		expect(outcomes.at(-1)).toEqual({ why: "this review already ran the 48 probes it may" });
	});

	it("are none again for a script two reports share", { timeout: 60_000 }, async () => {
		const { of, at, calls, ended } = await carrying(2, () => "process.exit(1);\n");
		const outcomes = await of((head) => ended(head === at.head ? 0 : 1));
		expect([outcomes.filter((each) => "probes" in each).length, calls.length]).toEqual([2, 4]);
	});

	it("give no answer when one is refused, which a repeat then tries again", { timeout: 60_000 }, async () => {
		const { of, at, calls, ended } = await carrying(1);
		expect(await of(() => ({ refused: "/home/someone/secret" }))).toEqual([
			{ why: "its probe could not run at this commit" },
		]);
		expect(await of((head) => (head === at.head ? ended(0) : { refused: "no such commit" }))).toEqual([
			{ why: expect.stringMatching(/^its probe could not run at [0-9a-f]{12}, where it was found$/) },
		]);
		expect(calls).toEqual(["here", "here", "here", "here", "found"]);
		expect(await of(() => ended(1))).toMatchObject([
			{ head: expect.any(String), probes: [{ here: { exitCode: 0 } }] },
		]);
	});
});

describe("a finding a probe proved, once its code changes", { timeout: 60_000 }, () => {
	// A round that proves the finding with a probe of each path, and the push that may fix it.
	async function proved(paths: readonly string[], fix: string) {
		const store = new MemoryRecordStore({ payloads: reviewPayloads });
		const first = await round(store, { proves: paths });
		const id = first.claims![0]!.id;
		commit(repo, { "src/load.mjs": load(fix) });
		return { store, first, id, carried: await carry(first.stored) };
	}
	const gone = (id: string, line = 2): VerifierScript => ({
		[id]: { verdict: "refuted", evidence: [{ file: "src/load.mjs", line, role: "cause" }] },
	});
	const openIn = async (stored: readonly RecordEnvelope[]) => (await answerOf(stored)).findings[0]!.open.length;

	it("closes after a real fix, which its own probe, a verifier and its lens's second read all agree on", async () => {
		const { store, first, id, carried } = await proved(["../secret"], confined);
		expect(await openIn(first.stored)).toBe(1);
		const second = await round(store, { carried, verifier: gone(id) });

		const [report] = first.claims![0]!.from;
		expect(second.claims).toMatchObject([
			{ id, from: [report], reran: [report], probed: [], verification: { verdict: "refuted" } },
		]);
		expect(await openIn(second.stored)).toBe(0);
		expect(second.outcome).toBe("passed");
	});

	it("shows the verifier the script, and what it printed where it was found and here", async () => {
		const { store, first, id, carried } = await proved(["../secret"], confined);
		const [shown] = (await round(store, { carried, verifier: gone(id) })).shown;
		expect(shown).toContain(`Claim c1, its probes run again. The lens proved this claim at ${first.head} with`);
		expect(shown).toContain('said = load("../secret");');
		expect(shown).toContain(`at ${first.head} it failed, exiting 1 and printed:\nESCAPED read ../secret`);
		expect(shown).toContain("at the present head it passed, exiting 0 and printed:\nheld outside");
		expect(shown).toContain("load refuses the path and the probe prints held");
		expect(shown).toContain("A pass is no proof of a fix.");
	});

	it("runs under the policy of now: its conditions, its pinned tools and the install", async () => {
		prepare("probe:\n  conditions: [dev]\n  tools: [fake-tool]\n");
		writeFiles(repo, {
			"node_modules/held/package.json":
				'{ "type": "module", "exports": { "dev": "./dev.js", "default": "./other.js" } }',
			"node_modules/held/dev.js": 'export const way = "the dev way";\n',
			"node_modules/held/other.js": 'export const way = "another way";\n',
			".git/info/exclude": "node_modules\n",
		});
		prelude =
			'import { execFileSync } from "node:child_process";\nimport { way } from "held";\nconsole.log(way, execFileSync("fake-tool", { encoding: "utf8" }).trim());\n';
		const bytes = Buffer.from("#!/bin/sh\necho pinned\n");
		const digest = createHash("sha256").update(bytes).digest("hex");
		const tools = { has: (name: string) => name === "fake-tool", member: async () => ({ bytes, digest }) };
		const store = new MemoryRecordStore({ payloads: reviewPayloads });
		const first = await round(store, { proves: ["../secret"], tools });
		commit(repo, { "src/load.mjs": load(confined) });
		const carried = await carry(first.stored);
		const [shown] = (await round(store, { carried, verifier: gone(first.claims![0]!.id), tools })).shown;
		expect(shown!.split("printed:\nthe dev way pinned\n")).toHaveLength(3);
	});

	it("asks no verifier while its probe still fails, and says so", async () => {
		const { store, id, carried } = await proved(["../secret"], "return `read: ${path}`;");
		const second = await round(store, { carried, verifier: gone(id) });
		expect(second.shown).toEqual([]);
		expect(second.outcome).toContain(`Finding ${id}: its probe still fails at this commit`);
		expect(await openIn(second.stored)).toBe(1);
	});

	it("stays open while any of the probes that proved it still fails", async () => {
		const { store, first, id, carried } = await proved(["../secret", "link/secret"], confined);
		const [kept] = (
			SharedRecord.parseEnvelope(first.stored.filter(({ kind }) => kind === "lens").at(-1)!).payload as LensPayload
		).sightings;
		expect(kept!.probes).toHaveLength(2);
		const second = await round(store, { carried, verifier: gone(id) });
		expect([second.shown, await openIn(second.stored)]).toEqual([[], 1]);
	});

	it("stays open on a pass the verifier says shows nothing", async () => {
		// The probe takes the unrelated error for a refusal.
		const { store, id, carried } = await proved(["../secret"], "return missing(path);");
		const second = await round(store, { carried, verifier: { [id]: "plausible" } });
		expect(second.shown[0]).toContain("held missing is not defined");
		expect(second.claims).toMatchObject([{ id, verification: { verdict: "plausible" } }]);
		expect((await answerOf(second.stored)).findings[0]).toMatchObject({
			refuted: [],
			verified: [expect.any(String)],
		});
	});

	// No verifier answered at the first commit, so only the report itself says what a new line is new since.
	async function unanswered(fix: string) {
		const store = new MemoryRecordStore({ payloads: reviewPayloads });
		const first = await round(store, { proves: ["../secret"], verifier: false });
		commit(repo, { "src/load.mjs": load(fix) });
		const { findings } = await answerOf(first.stored);
		return { store, first, id: findings[0]!.id, carried: await carry(first.stored) };
	}

	it("closes on a new line when no verifier had answered before, and not on an old one", async () => {
		const { store, first, id, carried } = await unanswered(confined);
		const second = await round(store, { carried, verifier: gone(id) });
		expect([await openIn(second.stored), second.outcome]).toEqual([0, "passed"]);

		// The same answer naming the function's first line, which the fix left alone, as a record another Melian wrote.
		const claimed = second.stored.filter(({ kind }) => kind === "verification").at(-1)!;
		const [claim] = (claimed.payload as unknown as VerificationPayloadV6).claims;
		const naming = (startLine: number) => {
			const evidence = claim!.verification.evidence!.map((each) => ({ ...each, startLine }));
			const claims = [{ ...claim!, verification: { ...claim!.verification, evidence } }];
			const record = SharedRecord.parse(
				{ ...claimed, payload: { ...(claimed.payload as object), claims } as never },
				reviewPayloads,
			);
			const round = second.stored.filter(({ kind }) => kind === "round").at(-1)!;
			const old = SharedRecord.parseEnvelope(claimed).id;
			const renamed = JSON.parse(JSON.stringify(round).replaceAll(old, record.id)) as RecordEnvelope;
			const rounds = SharedRecord.parse(sortedRecords(renamed), reviewPayloads).toJSON();
			return second.stored.map((each) => (each === claimed ? record.toJSON() : each === round ? rounds : each));
		};
		expect(await openIn(naming(2))).toBe(0);
		expect(await openIn(naming(1))).toBe(1);
		// Nor does a claim about a report the store lost say anything, or stop the reading.
		const lens = claim!.from[0]!.record;
		const without = first.stored.filter((each) => SharedRecord.parseEnvelope(each).id !== lens);
		expect((await answerOf([...without, claimed])).findings).toEqual([]);
	});

	it("refuses a verifier's old line when no verifier had answered before", async () => {
		const { store, id, carried } = await unanswered(`if (path.includes("..")) throw 0;\n\t${open}`);
		const second = await round(store, { carried, verifier: gone(id, 1) });
		expect(second.claims?.some(({ verification }) => verification.verdict === "refuted") ?? false).toBe(false);
		expect(await openIn(second.stored)).toBe(1);
	});

	it("takes no word that it is gone which names no line new since it was found", async () => {
		const { store, id, carried } = await proved(["../secret"], `if (path.includes("..")) throw 0;\n\t${open}`);
		const second = await round(store, { carried, verifier: gone(id, 1) });
		expect(second.claims?.some(({ verification }) => verification.verdict === "refuted") ?? false).toBe(false);
		expect(await openIn(second.stored)).toBe(1);
	});

	it("runs nothing where probes may not run, and says so", async () => {
		const { store, id, carried } = await proved(["../secret"], confined);
		const second = await round(store, { carried, verifier: gone(id), trusted: false });
		expect([second.ran, second.shown]).toEqual([[], []]);
		expect(second.outcome).toContain(`Finding ${id}: its probes cannot run here: untrusted-writer`);
		expect(await openIn(second.stored)).toBe(1);
	});

	it.each([
		["passes", " "],
		["fails in another way", "process.exit(3)"],
		["cannot test its attack", "process.exit(125)"],
	])(
		"asks no verifier when the probe now %s where it was found, since its pass here shows nothing",
		async (_, script) => {
			const { store, first, id, carried } = await proved(["../secret"], confined);
			const second = await round(store, {
				carried,
				verifier: gone(id),
				running: (at) => (at === "found" ? script : undefined),
			});
			expect([second.ran, second.shown]).toEqual([["here", "here", "here", "found"], []]);
			expect(second.outcome).toContain(
				`Finding ${id}: its probe did not fail at ${first.head.slice(0, 12)} as it did when it was found`,
			);
		},
	);

	it("asks no verifier when one of its three runs here fails, as a race it won by luck would", async () => {
		const { store, id, carried } = await proved(["../secret"], confined);
		let runs = 0;
		const running = (at: string) => (at === "here" && ++runs === 3 ? "process.exit(1)" : undefined);
		const second = await round(store, { carried, verifier: gone(id), running });
		expect([second.ran, second.shown]).toEqual([["here", "here", "here"], []]);
		expect(second.outcome).toContain(`Finding ${id}: its probe still fails at this commit`);
	});

	it("asks no verifier when its probe ends without an answer here", async () => {
		const { store, id, carried } = await proved(["../secret"], confined);
		const second = await round(store, { carried, verifier: gone(id), running: () => "process.exit(125)" });
		expect([second.ran, second.shown]).toEqual([["here"], []]);
		expect(second.outcome).toContain(`Finding ${id}: its probe did not run to an end at this commit`);
	});

	it("reads the runs it stored when the review repeats, and runs none again", async () => {
		const { store, id, carried } = await proved(["../secret"], confined);
		const second = await round(store, { carried, verifier: gone(id) });
		const runs = Object.values(
			(await second.harness.harness.snapshot(KeptProbeRuns, ROOT_CONVERSATION_ID, context))!.runs,
		);
		expect(runs).toHaveLength(1);
		expect(Object.keys(runs[0]!)).toHaveLength(4);
		expect(second.ran).toHaveLength(4);
		await round(store, { carried, verifier: gone(id), on: second.harness });
		expect(second.ran).toHaveLength(4);
	});

	it("waits for a person once its commit has left the change's history", async () => {
		const { store, first, id } = await proved(["../secret"], confined);
		gitIn(repo, "reset", "--quiet", "--soft", "main");
		gitIn(repo, "commit", "--quiet", "-m", "squashed");
		expect((await answerOf(first.stored)).findings).toMatchObject([{ id, candidate: false, awaits: "undo" }]);
		void store;
	});
});
