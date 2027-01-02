import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	Changeset,
	everyRecordCounts,
	type KeptProbe,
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
	createMemoryStorage,
	openReviewHarness,
	type ProbeToolSource,
	type ReviewHarness,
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
import type { CarriedInput } from "../src/carried.ts";
import { ChangeLenses } from "../src/change-lenses.ts";
import { type CoverageAnswer, CoverageReader, PresentChange } from "../src/coverage-reader.ts";
import { proofResult, rerunReports } from "../src/kept-probes.ts";
import { FilePolicies } from "../src/policy-digest.ts";
import type * as Probing from "../src/probing.ts";
import { type ProbeRun, renderProof, rerunEvidenceBudget } from "../src/probing.ts";
import { verifierMarker } from "../src/verification-instructions.ts";
import { baseAndHead, commit, gitIn, isolatedGitEnv, writeFiles } from "./fixtures/repo.ts";

// Stands in for evidence that passes the budget.
const change = vi.hoisted(() => ({ budget: undefined as number | undefined }));
vi.mock("../src/probing.ts", async (importOriginal) => {
	const actual = await importOriginal<typeof Probing>();
	return {
		...actual,
		get probeEvidenceBudget() {
			return change.budget ?? actual.probeEvidenceBudget;
		},
	};
});

const planner = "Your role at this level: the attack planner";
const prober = "You are the prober for the trust-boundary lens";
const load = (body: string) => `export function load(path) {\n\t${body}\n}\n`;
const open = 'return "read " + path;';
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
	change.budget = undefined;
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
const proving = (paths: readonly string[], apart = false): ScriptedReply[] => [
	...paths.flatMap((path, index): ScriptedReply[] => [
		call("run_probe", { attack: index + 1, script: probe(path) }),
		(messages) => {
			const { evidence, ...told } = finding(/probe (p[0-9]+)/.exec(messages.map(textOf).at(-1)!)![1]!);
			const line = apart ? index + 1 : told.line;
			return call("report_finding", { ...told, line, evidence: evidence.map((each) => ({ ...each, line })) });
		},
	]),
	fauxAssistantMessage("Done."),
];

type Round = {
	readonly proves?: readonly string[];
	// Whether each of those is a finding of its own, one a line, rather than one more proof of the same.
	readonly apart?: boolean;
	// What the verifier answers, or `false` for one whose model fails.
	readonly verifier?: VerifierScript | false;
	// Where probes read the pinned tools the policy names.
	readonly tools?: ProbeToolSource;
	readonly carried?: CarriedInput;
	readonly trusted?: false;
	readonly on?: ReviewHarness;
	readonly unlockModels?: (providers: readonly string[]) => Promise<void>;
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
	{ proves = [], apart, verifier = {}, carried, trusted, on, running, tools, unlockModels }: Round,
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
						? proving(proves, apart)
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
		...(unlockModels === undefined ? {} : { unlockModels }),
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

// A round lists the records it names in ID order: those it read by kind, key and ID, and the others by ID alone.
const sortedRecords = (envelope: RecordEnvelope): RecordEnvelope => {
	const id = (each: unknown) => (typeof each === "string" ? each : (each as { id?: string }).id);
	const sort = (value: unknown) =>
		Array.isArray(value) && value.every((each) => typeof id(each) === "string")
			? [...value].sort((a, b) => (id(a)! < id(b)! ? -1 : 1))
			: value;
	const payload = Object.entries(envelope.payload as object).map(([key, value]) => [key, sort(value)]);
	return { ...envelope, payload: Object.fromEntries(payload) as never };
};

const confined = 'if (path.includes("..")) throw new Error("outside");\n\treturn "read " + path;';

describe("the runs a review may spend on earlier reports' probes", () => {
	const attacked = attack("load");
	const ended = (exitCode: number): ProbeRun => ({
		result: { exitCode, signal: null, output: `exited ${exitCode}`, truncated: false, timedOut: false },
		milliseconds: 1,
	});
	// What `rerunReports` makes of reports made at `head`, each keeping one probe of its own script, and where it ran each.
	async function rerunning(
		reports: readonly { readonly head: string | undefined; readonly scripts?: readonly string[] }[],
		run: (at: "here" | "found", script: string) => ProbeRun,
	) {
		const { head } = (await Changeset.resolve(repo, "main...feature")).revision;
		const calls: string[] = [];
		const outcomes = await rerunReports(
			{ repoRoot: repo, head },
			reports.map(({ head: at, scripts }) => ({
				head: at,
				probes: scripts?.map((script) => ({ attack: attacked, script, files: [], exit: 1 })),
			})),
			async () =>
				async ({ script }, commit) => {
					const at = commit === head ? "here" : "found";
					calls.push(at);
					return run(at, script);
				},
		);
		return { outcomes, calls };
	}
	const parent = () => gitIn(repo, "rev-parse", "main");
	const fixed = (at: "here" | "found") => ended(at === "here" ? 0 : 1);

	it("are 48, four to a probe, and the reports past them are left", { timeout: 60_000 }, async () => {
		const reports = Array.from({ length: 13 }, (_, index) => ({ head: parent(), scripts: [`run(${index})`] }));
		const { outcomes, calls } = await rerunning(reports, fixed);
		expect(calls).toHaveLength(48);
		expect(outcomes.map((each) => "none" in each)).toEqual([...Array(12).fill(false), true]);
		expect(outcomes.at(-1)).toEqual({ none: "left" });
	});

	it("are counted for each probe of a report, and not for each report", { timeout: 60_000 }, async () => {
		const of = (count: number) => ({
			head: parent(),
			scripts: Array.from({ length: count }, (_, index) => `run(${count}, ${index})`),
		});
		const { outcomes, calls } = await rerunning([of(5), of(7), of(1)], fixed);
		expect([outcomes.map((each) => "none" in each), calls.length]).toEqual([[false, false, true], 48]);
		// One that asks for too many runs none, and takes nothing from the next.
		const many = await rerunning([of(13), of(1)], fixed);
		expect([many.outcomes.map((each) => "none" in each), many.calls.length]).toEqual([[true, false], 4]);
	});

	it("show a verifier no more than their share of its evidence, and the reports past it are left", async () => {
		const of = (script: string) => ({ head: parent(), scripts: [script] });
		const size = async (script: string) => {
			const { outcomes } = await rerunning([of(script)], fixed);
			return Buffer.byteLength(renderProof("c1", { head: parent(), rerun: outcomes[0]! }, "n".repeat(24)));
		};
		const room = rerunEvidenceBudget - (await size(""));
		// Of the letter a test's boundary is named by, which would render shorter under that name and pass for less.
		expect((await rerunning([of("n".repeat(room))], fixed)).outcomes).toMatchObject([{ probes: [{ passes: 2 }] }]);
		expect((await rerunning([of("n".repeat(room + 1))], fixed)).outcomes).toEqual([{ none: "left" }]);
		// One that fills it leaves none for the next.
		expect((await rerunning([of("x".repeat(room)), of("y")], fixed)).outcomes[1]).toEqual({ none: "left" });
		// One too long is left, and takes nothing from the next.
		const both = await rerunning([of("x".repeat(room + 1)), of("y")], fixed);
		expect(both.outcomes).toMatchObject([{ none: "left" }, { probes: [{ script: "y" }] }]);
	});

	it("show nothing where the probe passes at the commit it was found at too, as on a host that cannot show the problem", async () => {
		const reports = [{ head: parent(), scripts: ["one()", "two()"] }];
		const reading = async (run: (at: "here" | "found", script: string) => number) =>
			proofResult((await rerunning(reports, (at, script) => ended(run(at, script)))).outcomes[0]!);
		expect(await reading(() => 0)).toBe("unrun");
		expect(await reading((at, script) => (at === "here" || script === "two()" ? 0 : 1))).toBe("unrun");
		// One that still fails here says more than one that shows nothing.
		expect(await reading((at, script) => (at === "here" && script === "two()" ? 1 : 0))).toBe("failed");
		// A run cut short there says nothing either way.
		expect(await reading((at) => (at === "here" ? 0 : 125))).toBe("passed");
	});

	it("stop at the first that does not pass, and go no further than the present head", async () => {
		let runs = 0;
		const { outcomes, calls } = await rerunning([{ head: parent(), scripts: ["race()"] }], () =>
			ended(++runs === 3 ? 1 : 0),
		);
		expect(calls).toEqual(["here", "here", "here"]);
		expect(outcomes).toMatchObject([{ probes: [{ passes: 2, here: { exitCode: 1 } }] }]);
		expect(proofResult(outcomes[0]!)).toBe("failed");
		const untestable = await rerunning([{ head: parent(), scripts: ["cannot()"] }], () => ended(125));
		expect([untestable.calls, proofResult(untestable.outcomes[0]!)]).toEqual([["here"], "failed"]);
	});

	it.each([
		["cut", { truncated: true }],
		["out of time", { timedOut: true }],
	])("take no pass from a run that was %s", async (_, how) => {
		const reports = [{ head: parent(), scripts: ["run()"] }];
		const cut = ended(0) as Extract<ProbeRun, { result: unknown }>;
		const first = await rerunning(reports, () => ({ ...cut, result: { ...cut.result, ...how } }));
		expect([first.calls, first.outcomes.map(proofResult)]).toEqual([["here"], ["failed"]]);
	});

	// A stored run would outlive what it ran in: the policy, the host, the install and Melian itself.
	it("are made afresh by every review, each with the files it was kept with", async () => {
		const { head } = (await Changeset.resolve(repo, "main...feature")).revision;
		const seen: string[] = [];
		const proved = ["one", "two"].map((text) => ({
			head: undefined,
			probes: [{ attack: attacked, script: "read()", files: [{ path: "note.txt", text }], exit: 1 }],
		}));
		const run =
			async () =>
			async ({ files }: Pick<KeptProbe, "files">) => {
				seen.push(files.map(({ text }) => text).join());
				return ended(1);
			};
		for (const _ of [1, 2]) await rerunReports({ repoRoot: repo, head }, proved, run);
		expect(seen).toEqual(["one", "two", "one", "two"]);
	});

	it("say nothing where one is refused", async () => {
		const reports = [{ head: parent(), scripts: ["run()"] }];
		const refused = await rerunning(reports, () => ({ refused: "/home/someone/secret" }));
		expect(refused.outcomes).toEqual([
			{ probes: [{ attack: attacked, script: "run()", files: [], exit: 1, passes: 0 }] },
		]);
		expect(proofResult(refused.outcomes[0]!)).toBe("failed");
		const lost = await rerunning(reports, (at) => (at === "here" ? ended(0) : { refused: "gone" }));
		expect(lost.outcomes).toMatchObject([{ probes: [{ passes: 2, here: { exitCode: 0 } }] }]);
		expect(lost.outcomes[0]).not.toHaveProperty("probes.0.found");
		expect(proofResult(lost.outcomes[0]!)).toBe("passed");
	});

	it("reach no commit outside the change's history, or one no record names", async () => {
		gitIn(repo, "checkout", "--quiet", "--orphan", "elsewhere");
		const elsewhere = commit(repo, { "src/load.mjs": load("return 1;") });
		gitIn(repo, "checkout", "--quiet", "feature");
		// A graft in the clone can call any commit a parent of the head, and nobody reviewed it.
		mkdirSync(join(repo, ".git", "info"), { recursive: true });
		writeFileSync(join(repo, ".git", "info", "grafts"), `${gitIn(repo, "rev-parse", "HEAD")} ${elsewhere}\n`);
		expect(gitIn(repo, "rev-list", "HEAD").split("\n")).toContain(elsewhere);
		for (const head of [elsewhere, "0".repeat(40), undefined]) {
			const { outcomes, calls } = await rerunning([{ head, scripts: ["run()"] }], fixed);
			expect(calls).toEqual(["here", "here", "here"]);
			expect(outcomes[0]).not.toHaveProperty("probes.0.found");
		}
	});

	it("are not prepared for when no report keeps a probe", async () => {
		const { head } = (await Changeset.resolve(repo, "main...feature")).revision;
		const proved = [{ head, probes: undefined }];
		const prepare = async () => {
			throw new Error("prepared");
		};
		expect(await rerunReports({ repoRoot: repo, head }, proved, prepare)).toEqual([{ none: "kept" }]);
	});

	it("are none for a report whose record keeps no probe, and are said to pass only when every one did", async () => {
		const { outcomes, calls } = await rerunning(
			[{ head: parent() }, { head: parent(), scripts: ["one()", "two()"] }],
			(at, script) => (at === "here" && script === "two()" ? ended(1) : fixed(at)),
		);
		expect(outcomes[0]).toEqual({ none: "kept" });
		expect(calls).toEqual(["here", "here", "here", "found", "here"]);
		expect(outcomes.map(proofResult)).toEqual(["none", "failed"]);
		expect((["allowed", "refused", "left"] as const).map((none) => proofResult({ none }))).toEqual([
			"unrun",
			"failed",
			"failed",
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
	// `stored` with its last verifier's answer naming line `startLine` instead, as a record another Melian wrote.
	const naming = (stored: readonly RecordEnvelope[], startLine: number) => {
		const claimed = stored.filter(({ kind }) => kind === "verification").at(-1)!;
		const [claim] = (claimed.payload as unknown as VerificationPayloadV6).claims;
		const evidence = claim!.verification.evidence!.map((each) => ({ ...each, startLine }));
		const claims = [{ ...claim!, verification: { ...claim!.verification, evidence } }];
		const record = SharedRecord.parse(
			{ ...claimed, payload: { ...(claimed.payload as object), claims } as never },
			reviewPayloads,
		);
		const last = stored.filter(({ kind }) => kind === "round").at(-1)!;
		const old = SharedRecord.parseEnvelope(claimed).id;
		const renamed = JSON.parse(JSON.stringify(last).replaceAll(old, record.id)) as RecordEnvelope;
		const rounds = SharedRecord.parse(sortedRecords(renamed), reviewPayloads).toJSON();
		return stored.map((each) => (each === claimed ? record.toJSON() : each === last ? rounds : each));
	};
	const openIn = async (stored: readonly RecordEnvelope[]) => (await answerOf(stored)).findings[0]!.open.length;

	it("closes after a real fix, which its own probe, a verifier and its lens's second read all agree on", async () => {
		const { store, first, id, carried } = await proved(["../secret"], confined);
		expect(await openIn(first.stored)).toBe(1);
		const second = await round(store, { carried, verifier: gone(id) });

		const [report] = first.claims![0]!.from;
		expect(second.claims).toMatchObject([
			{
				id,
				from: [report],
				proofs: [{ ...report, probes: "passed" }],
				probed: [],
				verification: { verdict: "refuted" },
			},
		]);
		expect(await openIn(second.stored)).toBe(0);
		expect(second.outcome).toBe("passed");
	});

	it("shows the verifier the script, and what it printed where it was found and here", async () => {
		const { store, first, id, carried } = await proved(["../secret"], confined);
		const [shown] = (await round(store, { carried, verifier: gone(id) })).shown;
		expect(shown).toContain(`Claim c1, how it was proved. At ${first.head} the lens showed this problem`);
		expect(shown).toContain('said = load("../secret");');
		expect(shown).toContain(
			"at the present head it passed, exiting 0, after 2 earlier passes, and printed:\nheld outside",
		);
		expect(shown).toContain(
			`at ${first.head}, where it was found, it failed, exiting 1 and printed:\nESCAPED read ../secret`,
		);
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

	it("closes though its probe still fails, once a verifier says why that shows nothing, and says so", async () => {
		// The fix confines another way, and the old probe takes its polite answer for an escape.
		const { store, id, carried } = await proved(
			["../secret"],
			'return path.includes("..") ? "refused" : "read " + path;',
		);
		const second = await round(store, { carried, verifier: gone(id) });
		expect(second.ran).toEqual(["here"]);
		expect(second.shown[0]).toContain(
			"at the present head it failed, exiting 1, after 0 earlier passes, and printed:\nESCAPED refused",
		);
		expect(second.claims).toMatchObject([{ proofs: [{ probes: "failed" }] }]);
		expect(await openIn(second.stored)).toBe(0);
		expect((await answerOf(second.stored)).render((text) => text)).toContain(
			"closed though its probe did not pass there",
		);
	});

	it("stays open while a verifier says it is still there, and counts then", async () => {
		const { store, id, carried } = await proved(["../secret"], "return 'read: ' + path;");
		const second = await round(store, { carried, verifier: { [id]: "confirmed" } });
		expect(second.claims).toMatchObject([{ proofs: [{ probes: "failed" }], verification: { verdict: "confirmed" } }]);
		expect((await answerOf(second.stored)).findings[0]).toMatchObject({ verified: [expect.any(String)] });
	});

	// Fails once `keptProbes` gives a finding another's probes.
	it("is asked about with its own probes, beside another finding of the same run", async () => {
		const store = new MemoryRecordStore({ payloads: reviewPayloads });
		const paths = ["../secret", "/etc/hosts"];
		const first = await round(store, { proves: paths, apart: true });
		// A lens's record is written early too, before its probes are read, and no round names that copy.
		const kept = first.stored
			.filter(({ kind }) => kind === "lens")
			.flatMap(({ payload }) => (payload as unknown as LensPayload).sightings.flatMap(({ probes }) => probes ?? []));
		const scripts = kept.map(({ script }) => script);
		expect(scripts.map((script) => paths.filter((path) => script.includes(JSON.stringify(path)))).sort()).toEqual([
			["../secret"],
			["/etc/hosts"],
		]);
		// The fix stops the first path alone.
		commit(repo, { "src/load.mjs": load(confined) });
		const { claims } = await round(store, { carried: await carry(first.stored) });
		expect(claims!.map(({ proofs }) => proofs!.map(({ probes }) => probes)).sort()).toEqual([["failed"], ["passed"]]);
	});

	it("closes on the verifier's word where its probe passes at the commit it was found at too", async () => {
		const { store, id, carried } = await proved(["../secret"], confined);
		const second = await round(store, {
			carried,
			verifier: gone(id),
			running: (at) => (at === "found" ? "process.exit(0);" : undefined),
		});
		expect(second.ran).toEqual(["here", "here", "here", "found"]);
		expect(second.shown[0]).toContain("where it was found, it passed, exiting 0");
		expect(second.shown[0]).toContain("One that also passes where it was found shows nothing by passing.");
		expect(second.claims).toMatchObject([{ proofs: [{ probes: "unrun" }] }]);
		expect([await openIn(second.stored), second.outcome]).toEqual([0, "passed"]);
	});

	// Fails once the verifier's prompt is given the whole budget, whatever its request's key holds.
	it("is shown to its verifier within one budget, with what this round's own probe printed", async () => {
		const { store, id, carried } = await proved(["../secret"], `${open}\n\t// later`);
		change.budget = 10 * 1024;
		prelude = `// ${"x".repeat(8 * 1024)}\n`;
		const { shown, prompts } = await round(store, {
			proves: ["../secret"],
			carried,
			verifier: { [id]: "confirmed" },
		});
		const earlier = shown[0]!.slice(shown[0]!.indexOf("how it was proved"));
		const [, room] = /to fit the ([0-9]+) bytes of probe evidence/.exec(prompts[0]!)!;
		expect(Number(room)).toBeLessThan(change.budget - 1500);
		expect(Number(room) + Buffer.byteLength(earlier)).toBeGreaterThan(change.budget - 200);
		const own = prompts[0]!.slice(
			prompts[0]!.indexOf("## Claim c1's probe"),
			prompts[0]!.lastIndexOf("\n</instructions>"),
		);
		expect(Buffer.byteLength(own)).toBeLessThanOrEqual(Number(room));
	});

	// Fails once the routes to unlock are chosen by the whole budget.
	it("asks no verifier, and unlocks none, where its earlier reports alone pass the budget", async () => {
		const { store, id, carried } = await proved(["../secret"], confined);
		const unlocked: (readonly string[])[] = [];
		const unlockModels = async (providers: readonly string[]) => void unlocked.push(providers);
		const run = async () => round(store, { carried, verifier: gone(id), unlockModels });
		change.budget = 1;
		const refused = await run();
		expect([refused.shown, refused.claims ?? [], unlocked.at(-1)]).toEqual([[], [], []]);
		change.budget = undefined;
		expect((await run()).shown).toHaveLength(1);
		expect(unlocked.at(-1)).not.toEqual([]);
	});

	it("says one of two probes that proved it still fails", async () => {
		const { store, first, id, carried } = await proved(["../secret", "link/secret"], confined);
		const [kept] = (
			SharedRecord.parseEnvelope(first.stored.filter(({ kind }) => kind === "lens").at(-1)!).payload as LensPayload
		).sightings;
		expect(kept!.probes).toHaveLength(2);
		const second = await round(store, { carried, verifier: { [id]: "confirmed" } });
		expect(second.shown[0]!.match(/at the present head it (?:passed|failed)/g)).toEqual([
			"at the present head it passed",
			"at the present head it failed",
		]);
		expect(second.claims).toMatchObject([{ proofs: [{ probes: "failed" }] }]);
	});

	it("closes when no probe was kept, once a verifier who was told so names the fix", async () => {
		// Text shaped like a token keeps a probe out of its record. Built here, so no literal in this repository has the shape.
		prelude = `// ghp_${"a".repeat(36)}\n`;
		const { store, id, carried } = await proved(["../secret"], confined);
		const second = await round(store, { carried, verifier: gone(id) });
		expect(second.ran).toEqual([]);
		expect(second.shown[0]).toContain("The probe that failed then was not kept, so judge the fix by reading.");
		expect(second.claims).toMatchObject([{ proofs: [{ probes: "none" }] }]);
		expect(await openIn(second.stored)).toBe(0);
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

	it("asks for no refutation after a rebase that left its file alone, which none could be taken for", async () => {
		const { store, first, id } = await proved(["../secret"], open);
		commit(repo, { "src/other.mjs": "export const guard = 1;\n" });
		gitIn(repo, "reset", "--quiet", "--soft", "main");
		gitIn(repo, "commit", "--quiet", "-m", "squashed");
		gitIn(repo, "reflog", "expire", "--expire=now", "--all");
		gitIn(repo, "gc", "--quiet", "--prune=now");
		const second = await round(store, { carried: await carry(first.stored), verifier: gone(id) });
		expect(second.shown[0]).toContain("so nothing shows what changed: answer confirmed or plausible.");
		expect((second.claims ?? []).some(({ verification }) => verification.verdict === "refuted")).toBe(false);
		expect((await answerOf(second.stored)).findings[0]!.refuted).toEqual([]);
	});

	// Whether a refutation must name a line new since the report is worked out once, in `refutationNames`. Each case fails
	// for one of the three if that one stops asking it.
	it.each([
		["at the report's own commit", undefined, true, "no line can be new since"],
		["once a line it cites was deleted", confined.replace(open, "return path;"), true, "you need name no new one"],
		[
			"once only other lines changed",
			`${open}\n\t// later`,
			false,
			"name with the role cause a line at the head that is new",
		],
	])(
		"takes a verifier's old line %s or not, in the tool, in its words and in the reader alike",
		async (_, fix, free, words) => {
			const store = new MemoryRecordStore({ payloads: reviewPayloads });
			const first = await round(store, { proves: ["../secret"], verifier: false });
			const { id } = (await answerOf(first.stored)).findings[0]!;
			if (fix !== undefined) commit(repo, { "src/load.mjs": load(fix) });
			const carried = await carry(first.stored);
			const old = await round(store, { carried, verifier: gone(id, 1) });
			expect(old.shown[0]).toContain(words);
			const refuted = (old.claims ?? []).some(({ verification }) => verification.verdict === "refuted");
			expect(refuted).toBe(free);
			// Where the tool refuses it, a record that says so all the same, as another Melian's could.
			const stored = free ? old.stored : naming((await round(store, { carried, verifier: gone(id, 3) })).stored, 1);
			expect(await openIn(stored)).toBe(free ? 0 : 1);
		},
	);

	it("closes on a new line when no verifier had answered before, and not on an old one", async () => {
		const { store, first, id, carried } = await unanswered(confined);
		const second = await round(store, { carried, verifier: gone(id) });
		expect([await openIn(second.stored), second.outcome]).toEqual([0, "passed"]);

		// The same answer naming the function's first line, which the fix left alone, as a record another Melian wrote.
		const claimed = second.stored.filter(({ kind }) => kind === "verification").at(-1)!;
		const [claim] = (claimed.payload as unknown as VerificationPayloadV6).claims;
		expect(await openIn(naming(second.stored, 2))).toBe(0);
		expect(await openIn(naming(second.stored, 1))).toBe(1);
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

	it("runs nothing where probes may not run, tells the verifier so, and closes on its word", async () => {
		const { store, id, carried } = await proved(["../secret"], confined);
		const second = await round(store, { carried, verifier: gone(id), trusted: false });
		expect(second.ran).toEqual([]);
		expect(second.shown[0]).toContain("Melian may not run its probes here, so judge the fix by reading.");
		expect(second.claims).toMatchObject([{ proofs: [{ probes: "unrun" }] }]);
	});

	it("runs none in a review that reads no earlier record, though its own store keeps the probe", async () => {
		const { store, first } = await proved(["../secret"], confined);
		expect(first.ran).not.toEqual([]);
		const second = await round(store, {});
		expect([second.ran, second.shown, second.claims]).toEqual([[], [], undefined]);
	});

	it("counts a change that keeps every probe from running on it as one whose probe did not pass", async () => {
		const { store, id, first } = await proved(["../secret"], confined);
		symlinkSync(tmpdir(), join(repo, "outside"));
		commit(repo, {});
		const second = await round(store, { carried: await carry(first.stored), verifier: gone(id) });
		expect(second.shown[0]).toContain("The change holds something that keeps every probe from running on it");
		expect(second.claims).toMatchObject([{ proofs: [{ probes: "failed" }] }]);
	});

	it("closes after a rebase, on an edit of the file it cites, though its first commit is not run", async () => {
		const { store, first, id } = await proved(["../secret"], confined);
		gitIn(repo, "reset", "--quiet", "--soft", "main");
		gitIn(repo, "commit", "--quiet", "-m", "squashed");
		gitIn(repo, "reflog", "expire", "--expire=now", "--all");
		gitIn(repo, "gc", "--quiet", "--prune=now");
		expect(() => gitIn(repo, "cat-file", "-e", first.head)).toThrow();
		const second = await round(store, { carried: await carry(first.stored), verifier: gone(id) });
		expect(second.ran).toEqual(["here", "here", "here"]);
		expect(second.shown[0]).toContain(`it was not run again at ${first.head}, where it was found`);
		expect(second.shown[0]).toContain(
			"This clone cannot compare that commit with the head, but a file the report cites",
		);
		expect(await openIn(second.stored)).toBe(0);
	});
});
