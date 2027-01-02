import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	Changeset,
	type CheckRecord,
	defaultConfig,
	Finding,
	Lens,
	type LensBudget,
	type LensPayload,
	type LensProbing,
	type LensProbingWording,
	lensProbingWording,
	type MelianConfig,
	MemoryRecordStore,
	ReviewPlan,
	Revision,
	reviewPayloads,
	SharedRecord,
	Standards,
} from "@melian-agent/core";
import { RecordedDecider } from "@melian-agent/decisions";
import {
	backgroundContext,
	createMemoryStorage,
	openReviewHarness,
	Probe,
	type ProbeSandbox,
	type ProbeToolSource,
	RecordedRound,
	ReviewError,
	type ReviewHarness,
	ROOT_CONVERSATION_ID,
	recordDismissal,
	reviewChangeset,
	type Storage,
	type SubmissionId,
	TelemetryReader,
	ToolProvisioning,
} from "@melian-agent/pipeline";
import {
	type ConversationScript,
	createFakeModels,
	type FakeModels,
	fauxAssistantMessage,
	fauxToolCall,
	type ScriptedReply,
	scriptConversations,
	scriptVerifier,
	systemPromptOf,
	textOf,
	unconfinedSandbox,
} from "@melian-agent/pipeline/testing";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { dismissFinding, FindingsDocument, upsertFinding } from "../src/findings.ts";
import type { ConversationId, TaskId } from "../src/harness.ts";
import { handoverWording } from "../src/lens-request.ts";
import { injectionPolicySection, LensDocument, type ReviewState, recordPlan } from "../src/lens-tools.ts";
import { planInputs } from "../src/models.ts";
import type * as Probing from "../src/probing.ts";
import {
	headTreeLimits,
	ProbeReruns,
	ProbingDocument,
	probeEvidenceBudget,
	probeEvidenceCutWording,
	probingHost,
	probingLimits,
	probingWording,
	probingWordingOf,
} from "../src/probing.ts";
import { Predecessors } from "../src/restatement.ts";
import { createReviewRegistry, probeRerunTask } from "../src/review.ts";
import { ReviewIndex } from "../src/review-index.ts";
import { injectionPolicy } from "../src/untrusted.ts";
import { reviewedTier } from "./fixtures/read-exported.ts";
import { baseAndHead, gitIn, writeFiles } from "./fixtures/repo.ts";
import { expectSharedVerdict } from "./fixtures/shared-verdict.ts";

// The evidence budget a test may lower, so one claim's least rendering passes it; every other test keeps the real one.
const evidenceBudget = vi.hoisted(() => ({ bytes: undefined as number | undefined }));
vi.mock("../src/probing.ts", async (importOriginal) => {
	const actual = await importOriginal<typeof Probing>();
	return {
		...actual,
		get probeEvidenceBudget() {
			return evidenceBudget.bytes ?? actual.probeEvidenceBudget;
		},
		boundProbeEvidence: (...[evidence, nonce, budget]: Parameters<typeof actual.boundProbeEvidence>) =>
			actual.boundProbeEvidence(evidence, nonce, budget ?? evidenceBudget.bytes),
	};
});

// A level that probes, end to end on the fake model: the planner records the plan, the prober runs probes under a
// sandbox that runs them unconfined, since every probe here is the test's own, and the verifier judges what they show.

let repo: string;
let harness: ReviewHarness | undefined;
let storage: Storage;

const baseFiles = {
	"src/load.ts": "export function load(path: string) {\n\treturn path;\n}\n",
	"docs/decisions/2026-01-01-paths-stay-inside.md":
		"# Paths stay inside\n\nStatus: accepted.\n\nA path an author names stays inside the repository.\n",
};
const headFiles = {
	"src/load.ts":
		'import { readFileSync } from "node:fs";\nexport function load(path: string) {\n\treturn readFileSync(path, "utf8");\n}\n',
	"fixture/leak.txt": "LEAK\n",
};

beforeEach(() => {
	repo = baseAndHead(baseFiles, headFiles);
});

// The repository again, with `policy` as the base's melian.yaml, which a probe's allowlist and writer trust come from.
function withBasePolicy(policy: string) {
	rmSync(repo, { recursive: true, force: true });
	repo = baseAndHead({ ...baseFiles, "melian.yaml": policy }, headFiles);
}

afterEach(async () => {
	await harness?.close();
	harness = undefined;
	rmSync(repo, { recursive: true, force: true });
});

// The probe's command with its script emptied, so it starts and the probe passes.
// Empties the probe's script, so the real runner runs a probe that passes. The command ends with the runner's path.
const passingRun = (command: string) =>
	`printf '' > ${command.slice(command.lastIndexOf(" ") + 1).replace(/run\.mjs'$/, "probe.mjs'")} && ${command}`;

// Whether a probe is running in a tree of the head, asked while it runs: Probe starts every probe in its tree, and only
// the head's holds files, the empty probe's that checks the sandbox none.
function inHeadTree(command: string): boolean {
	const tree = /^cd '([^']+\/tree)'/.exec(command)?.[1];
	return tree !== undefined && readdirSync(tree).length > 0;
}

const planner = "Your role at this level: the attack planner";
const prober = "You are the prober for the trust-boundary lens";

const attack = {
	target: "src/load.ts load()",
	reason: "an author's path reaches readFileSync unconfined",
	passing: "the read stays inside the repository and prints held",
	failing: "the read returns a file outside where it belongs and prints LEAK",
};

const failing =
	'import { readFileSync } from "node:fs";\nconst text = readFileSync("fixture/leak.txt", "utf8").trim();\nconsole.log(text);\nprocess.exit(text === "LEAK" ? 1 : 0);\n';
const passing = 'console.log("held");\nprocess.exit(0);\n';

// The text of every tool result answering the request's last assistant turn.
function lastResults(messages: Parameters<Extract<ScriptedReply, (...args: never[]) => unknown>>[0]): string {
	const last = messages.findLastIndex((message) => message.role === "assistant");
	return messages
		.slice(last + 1)
		.filter((message) => message.role === "toolResult")
		.map(textOf)
		.join("\n");
}

// The text of each tool result answering the request's last assistant turn, in call order.
function resultsOf(messages: Parameters<Extract<ScriptedReply, (...args: never[]) => unknown>>[0]): string[] {
	const last = messages.findLastIndex((message) => message.role === "assistant");
	return messages
		.slice(last + 1)
		.filter((message) => message.role === "toolResult")
		.map(textOf);
}

// One model turn making every call in `calls`, in one round.
function round(calls: readonly (readonly [string, Record<string, unknown>])[]) {
	return fauxAssistantMessage(
		calls.map(([name, args]) => fauxToolCall(name, args as Parameters<typeof fauxToolCall>[1])),
		{ stopReason: "toolUse" },
	);
}

function call(name: string, args: Record<string, unknown>) {
	return fauxAssistantMessage([fauxToolCall(name, args as Parameters<typeof fauxToolCall>[1])], {
		stopReason: "toolUse",
	});
}

const finding = (probe: string) => ({
	file: "src/load.ts",
	line: 3,
	rule: "path-traversal",
	severity: "P1",
	explanation: { what: "load reads any path", why: "the path is the author's", fix: "confine it" },
	failureScenario: 'load("fixture/leak.txt") returns LEAK, a file the caller never meant to expose',
	evidence: [{ file: "src/load.ts", line: 3, role: "cause" }],
	probe,
});

// The prober's turns: run `script` for attack 1, report a finding with the probe it ran, then finish.
function probing(script: string, extra: ScriptedReply[] = []): ScriptedReply[] {
	return [
		call("run_probe", { attack: 1, script }),
		(messages) => {
			const id = /probe (p[0-9]+)/.exec(lastResults(messages))?.[1] ?? "p0";
			return call("report_finding", finding(id));
		},
		...extra,
		fauxAssistantMessage("Reported 1 finding."),
	];
}

type ReviewOptions = Parameters<typeof reviewChangeset>[0];

async function review(
	scripts: { planner: ScriptedReply[]; prober: ScriptedReply[]; others?: ConversationScript[] },
	options: {
		writer?: ReviewOptions["writer"];
		config?: Partial<MelianConfig>;
		rewrite?: (command: string) => string;
		sandbox?: ProbeSandbox;
		// Rewrites the trust-boundary lens; by default its deep level probes, as no shipped level does yet.
		lens?: (lens: Lens) => Lens;
		// Adds lenses to the ones loaded.
		lenses?: (loaded: readonly Lens[]) => Lens[];
		fake?: FakeModels;
		decider?: ReviewOptions["decider"];
		plan?: (config: MelianConfig, lenses: readonly Lens[], fake: FakeModels) => Promise<ReviewOptions["plan"]>;
		unlockModels?: ReviewOptions["unlockModels"];
		rerun?: boolean;
		policy?: ReviewOptions["policy"];
		requireProbes?: boolean;
		probeGap?: ReviewOptions["probeGap"];
		records?: ReviewOptions["records"];
		tools?: ProbeToolSource;
		// The host's environment the harness opens with.
		environment?: NodeJS.ProcessEnv;
		// Opens the harness with no sandbox of its own, so its probes run under Melian's, as the CLI's review does.
		ownSandbox?: boolean;
		range?: string;
	} = {},
) {
	const changeset = await Changeset.resolve(repo, options.range ?? "main...feature");
	const policy = { kind: "revision", commit: changeset.revision.base } as const;
	const paths = changeset.revision.paths();
	const fake = options.fake ?? createFakeModels();
	const ref = fake.ref();
	const config: MelianConfig = {
		...defaultConfig,
		tiers: { full: ["lens.trust-boundary"] },
		lenses: { "trust-boundary": { level: { floor: "deep" } } },
		models: { heavy: { model: `${ref.provider}/${ref.modelId}` } },
		...options.config,
	};
	// Other conversations first, so another lens's planner, whose prompt also names the planner's role, finds its own.
	const requests = scriptConversations(fake, [
		...(scripts.others ?? []),
		{ match: planner, replies: scripts.planner },
		{ match: prober, replies: scripts.prober },
	]);
	// The head probes as they run, since a tree is gone once its probe ends.
	const heads: string[] = [];
	const sandbox = unconfinedSandbox((command) => {
		if (inHeadTree(command)) heads.push(command);
		return options.rewrite?.(command) ?? command;
	});
	storage = harness === undefined ? createMemoryStorage() : storage;
	harness ??= await openReviewHarness(storage, fake.review, {
		retry: false,
		...(options.ownSandbox === true ? {} : { probeSandbox: options.sandbox ?? sandbox }),
		...(options.tools === undefined ? {} : { probeTools: options.tools }),
		...(options.environment === undefined ? {} : { environment: options.environment }),
		...(options.decider === undefined ? {} : { decider: options.decider }),
	});
	const lenses = (await Lens.load(repo, policy, paths)).map((lens) =>
		lens.name === "trust-boundary" ? (options.lens ?? probingWith({}))(lens) : lens,
	);
	if (options.lenses !== undefined) lenses.push(...options.lenses(lenses));
	const plan = await options.plan?.(config, lenses, fake);
	// No policy source, so `config` is every path's, its band among it.
	const run = reviewChangeset({
		harness,
		changeset,
		config,
		lenses,
		standards: await Standards.load(repo, policy, paths),
		models: fake.review,
		writer: "writer" in options ? options.writer : { trusted: true, by: "reviewer" },
		...(options.decider === undefined ? {} : { decider: options.decider }),
		...(plan === undefined ? {} : { plan }),
		...(options.unlockModels === undefined ? {} : { unlockModels: options.unlockModels }),
		...(options.rerun === undefined ? {} : { rerun: options.rerun }),
		...(options.policy === undefined ? {} : { policy: options.policy }),
		...(options.requireProbes === undefined ? {} : { requireProbes: options.requireProbes }),
		...(options.probeGap === undefined ? {} : { probeGap: options.probeGap }),
		...(options.records === undefined ? {} : { records: options.records }),
	});
	return { run, requests, sandbox, heads, changeset, config, lenses };
}

// The trust-boundary lens with its deep level's probe set to `probe`, and its other fields as loaded.
function probingWith(probe: LensProbing, budget?: Partial<LensBudget>) {
	return (lens: Lens) =>
		Lens.from({
			...lens.toJSON(),
			levels: {
				...lens.levels,
				deep: { ...lens.level("deep"), probe, budget: { ...lens.level("deep").budget, ...budget } },
			},
		});
}

async function failure(run: Promise<unknown>): Promise<ReviewError> {
	const error = await run.then(
		() => undefined,
		(thrown: unknown) => thrown,
	);
	if (!(error instanceof ReviewError)) throw new Error(`expected a ReviewError, got ${String(error)}`);
	return error;
}

const record = (verdict: { ran?: readonly CheckRecord[]; notRun: readonly CheckRecord[] }) =>
	[...(verdict.ran ?? []), ...verdict.notRun].find(({ name }) => name === "lens.trust-boundary")!;

const plan = [call("record_plan", { attacks: [attack] }), fauxAssistantMessage("Planned 1 attack.")];

// The lens's own instructions, as a level runs them without probes.
const reviewer = "You are the trust-boundary reviewer";

// Options for a review whose quick run escalates to a careful level that probes, on one fake route.
const escalating = (fake: FakeModels) => {
	const route = `${fake.ref().provider}/${fake.ref().modelId}`;
	return {
		fake,
		decider: new RecordedDecider(
			{ triage: { version: "1", answers: { "trust-boundary": { distribution: { quick: 1 } } } } },
			{ name: "recorded" },
		),
		lens: (lens: Lens) =>
			Lens.from({ ...lens.toJSON(), levels: { ...lens.levels, careful: { ...lens.level("careful"), probe: {} } } }),
		config: {
			lenses: { "trust-boundary": { level: { floor: "quick" as const, ceiling: "careful" as const } } },
			models: { heavy: { model: route }, medium: { model: route } },
		},
	};
};

// A writer's word on the head: its probing environment differs from the reviewer's, so a review under it replaces a
// finished probing run rather than reuse it.
const anotherWriter = { writer: { trusted: true, by: "writer" } } as const;

// A review in which the deep level runs as it would without `probe`, answering once.
function withoutProbes(options: Parameters<typeof review>[1]) {
	return review(
		{
			planner: [],
			prober: [],
			others: [{ match: reviewer, replies: [fauxAssistantMessage("Reported 0 findings.")] }],
		},
		options,
	);
}

// The macOS runner takes four times as long as Linux here, so these pass five seconds there.
describe("a level that probes", { timeout: 60_000 }, () => {
	it("reports a finding only with a probe that failed, and the verifier judges the probe it ran again", async () => {
		const { run, requests, heads } = await review({ planner: plan, prober: probing(failing) });
		const { verdict } = await run;
		const found = verdict.counted();
		expect(found.map((each) => [each.properties.path, each.ruleId, each.properties.verification?.verdict])).toEqual([
			["src/load.ts", "path-traversal", "confirmed"],
		]);
		// The prober's probe and the verifier's rerun; the empty probe that says probes run here holds no head.
		expect(heads).toHaveLength(2);
		const verifier = requests["Melian adversarial verifier"]!;
		const judged = systemPromptOf(verifier[0]!);
		expect(judged).toContain("Claim c1 rests on probe p");
		expect(judged).toContain("When Melian ran it again it failed, exiting 1.");
		expect(judged).toContain(attack.reason);
		expect(judged).toContain("const text = readFileSync");
		// The prober got the plan alone, not the change.
		const probed = requests[prober]![0]!;
		const input = probed
			.filter((message) => message.role === "user")
			.map(textOf)
			.join("\n");
		expect(input).toContain(attack.failing);
		expect(input).not.toContain("readFileSync(path");
		// No quick run carried a finding, so the prober's input lists none.
		expect(input).not.toMatch(/\bundefined\b|Findings a quicker look reported/);
		expect(systemPromptOf(probed)).not.toContain("You are the trust-boundary reviewer");
		const record = verdict.ran!.find(({ name }) => name === "lens.trust-boundary")!;
		expect(record).toMatchObject({ status: "ran", level: "deep" });
		expect(record.reason).toMatch(/it planned 1 attack and ran 1 probe in (?:[0-9]+\.[0-9]|under 0\.1) s/);
		// The planner records, then answers; the prober probes, reports and answers, with no reminder to either.
		expect(requests[planner]).toHaveLength(2);
		expect(lastResults(requests[planner]![1]!)).toMatch(/recorded a plan of 1 attack\b/);
		expect(requests[prober]).toHaveLength(3);
		expect(lastResults(requests[prober]![1]!)).toMatch(/probe p[0-9]+ failed: it exited 1, so it shows the defect/);
		expect(lastResults(requests[prober]![1]!)).toContain(`<untrusted-`);
	});

	it("names the probing run in the claim of a verifier shown its probe", async () => {
		const records = new MemoryRecordStore({ payloads: reviewPayloads });
		const { run, changeset } = await review({ planner: plan, prober: probing(failing) }, { records });
		await run;
		const stored = await records.list(changeset.id);
		const probingRuns = new Set(
			stored
				.filter(({ kind, payload }) => kind === "lens" && (payload as LensPayload).probe)
				.map((record) => SharedRecord.parseEnvelope(record).id),
		);
		const { claims } = stored.find(({ kind }) => kind === "verification")!.payload as {
			claims: { from: { record: string }[]; probed: string[] }[];
		};
		expect(claims).toHaveLength(1);
		const [{ from, probed }] = claims as [{ from: { record: string }[]; probed: string[] }];
		expect(from).toHaveLength(1);
		expect(probingRuns.has(from[0]!.record)).toBe(true);
		expect(probed).toEqual([from[0]!.record]);
	});

	describe("the probes a lens's record keeps, so a later review can run them again", () => {
		const second = { ...attack, target: "another way in" };
		const files = [{ path: "note.txt", text: "a fixture\n" }];
		const other = failing.replace("? 1 : 0", "? 3 : 0");
		const plans = () => [
			call("record_plan", { attacks: [attack, second, attack] }),
			fauxAssistantMessage("Planned 3 attacks."),
		];
		const reported: ScriptedReply = (messages) =>
			call("report_finding", finding(/probe (p[0-9]+)/.exec(lastResults(messages))?.[1] ?? "p0"));
		const kept = async (options: Parameters<typeof review>[1] = {}) => {
			const records = new MemoryRecordStore({ payloads: reviewPayloads });
			const prober = [
				call("run_probe", { attack: 1, script: failing }),
				reported,
				call("run_probe", { attack: 2, script: other, files }),
				reported,
				call("run_probe", { attack: 3, script: passing }),
				fauxAssistantMessage("Reported 1 finding."),
			];
			const { run, changeset } = await review({ planner: plans(), prober }, { ...options, records });
			await run;
			const lens = (await records.list(changeset.id)).filter(({ kind }) => kind === "lens").at(-1)!;
			return (lens.payload as LensPayload).sightings.map(({ probes }) => probes);
		};

		it("are all that proved a finding, with what each exited, and not the one that passed", async () => {
			expect(await kept()).toEqual([
				[
					{ attack, script: failing, files: [], exit: 1 },
					{ attack: second, script: other, files, exit: 3 },
				],
			]);
		});

		it("are each once, and none beside the planner's own report of the finding", async () => {
			const records = new MemoryRecordStore({ payloads: reviewPayloads });
			const { probe: _, ...read } = finding("p0");
			let id = "";
			const { run, changeset } = await review(
				{
					planner: [call("report_finding", read), ...plan],
					prober: [
						call("run_probe", { attack: 1, script: failing }),
						(messages) => {
							id = /probe (p[0-9]+)/.exec(lastResults(messages))![1]!;
							return call("report_finding", finding(id));
						},
						() => call("report_finding", { ...finding(id), failureScenario: "said again, more clearly" }),
						fauxAssistantMessage("Reported 1 finding."),
					],
				},
				{ records },
			);
			await run;
			const lens = (await records.list(changeset.id)).filter(({ kind }) => kind === "lens").at(-1)!;
			const { sightings } = lens.payload as LensPayload;
			expect(sightings.map(({ probes }) => probes?.length).sort()).toEqual([1, undefined]);
		});

		it("are none where the policy lets a probe read more than the install", async () => {
			withBasePolicy("probe:\n  read: [node_modules, local.txt]\n");
			writeFileSync(join(repo, "local.txt"), "kept out of git\n");
			expect(await kept()).toEqual([undefined]);
		});
	});

	// Issue #357: a probe past the evidence budget is cut in the verifier's prompt alone. Its rerun reads the stored probe
	// whole, so the probe fails again only because its file still holds every byte the prober wrote.
	it("cuts a probe past the evidence budget in the verifier's prompt, and runs it again from the whole record", async () => {
		const bytes = probingLimits.fileBytes;
		const script = `${failing.replace(
			'text === "LEAK"',
			`text === "LEAK" && readFileSync("pad.txt").length === ${bytes}`,
		)}// ${"y".repeat(probingLimits.script - failing.length - 200)}\n`;
		const { run, requests } = await review({
			planner: plan,
			prober: [
				call("run_probe", { attack: 1, script, files: [{ path: "pad.txt", text: "z".repeat(bytes) }] }),
				(messages) => call("report_finding", finding(/probe (p[0-9]+)/.exec(lastResults(messages))![1]!)),
				fauxAssistantMessage("Reported 1 finding."),
			],
		});
		const { verdict } = await run;
		expect(verdict.counted().map((each) => each.properties.verification?.verdict)).toEqual(["confirmed"]);
		const judged = systemPromptOf(requests["Melian adversarial verifier"]![0]!);
		expect(judged).toContain("When Melian ran it again it failed, exiting 1.");
		expect(judged).toMatch(
			new RegExp(
				`Melian cut this claim's evidence to fit the ${probeEvidenceBudget} bytes of probe evidence a verifier is shown: file 1, cut by \\d+ of its ${bytes} bytes\\. `,
			),
		);
		// The script is shorter than what the cut keeps of the file, so it renders whole.
		expect(judged).toContain(script.slice(-100));
		expect(judged).toContain(probeEvidenceCutWording.conclude);
		const evidence = judged.slice(judged.indexOf("## Claim c1's probe"), judged.lastIndexOf("\n</instructions>"));
		expect(Buffer.byteLength(evidence)).toBeLessThanOrEqual(probeEvidenceBudget);
	});

	it("asks no verifier of a candidate whose probe evidence passes the budget cut to nothing, and is not reviewed", async () => {
		evidenceBudget.bytes = 1;
		onTestFinished(() => {
			evidenceBudget.bytes = undefined;
		});
		const { run, requests, changeset } = await review({ planner: plan, prober: probing(failing) });
		const error = await run.then(
			() => undefined,
			(thrown: unknown) => thrown,
		);
		expect(error).toBeInstanceOf(ReviewError);
		expect((error as ReviewError).code).toBe("verifierFailed");
		const verdict = (error as ReviewError).verdict!;
		expect(verdict.status).toBe("not-reviewed");
		expect(requests["Melian adversarial verifier"]).toBeUndefined();
		expect(verdict.notRun).toContainEqual(
			expect.objectContaining({
				status: "failed",
				reason:
					"Melian did not ask the verifier: the probe evidence of the candidate's 1 probing claim passes the 1 bytes a verifier is shown even with every part cut, so judge fewer claims of one defect together or raise the budget",
			}),
		);
		// No verifier was sent its claim, so it owes no judgement and is capped.
		expect(verdict.findings.block).toEqual([]);
		expect(verdict.findings.advisory).toHaveLength(1);
		const reviewer = harness!.harness;
		const root = await reviewer.root(backgroundContext);
		const at = Revision.key(changeset.revision);
		const verifying = (await reviewer.snapshot(ReviewIndex, root.id, backgroundContext))!.reviews[at]!.verification!;
		const { outcome } = (await reviewer.getTask(verifying.task as TaskId, backgroundContext))!.state as {
			outcome: { result: Record<string, { members: string[] }> };
		};
		expect(Object.values(outcome.result).map(({ members }) => members)).toEqual([[]]);
	});

	// A credential command runs only for a route a request will use, so a candidate asked nothing unlocks nothing.
	it.each([
		["unlocks nothing for the verifier's provider of a candidate it asks nothing", 1, false],
		["unlocks the verifier's provider of a candidate whose evidence fits", undefined, true],
	])("%s", async (_, bytes, asked) => {
		evidenceBudget.bytes = bytes;
		onTestFinished(() => {
			evidenceBudget.bytes = undefined;
		});
		const fake = createFakeModels({ models: [{ id: "planning" }] });
		const judge = createFakeModels({ provider: "judging", models: [{ id: "judge" }] }, fake.review);
		const unlocked: string[] = [];
		const { run } = await review(
			{ planner: plan, prober: probing(failing) },
			{
				fake,
				config: {
					models: {
						heavy: { model: `${fake.ref("planning").provider}/planning` },
						verifier: { model: `${judge.ref("judge").provider}/judge` },
					},
				},
				unlockModels: async (providers: readonly string[]) => {
					unlocked.push(...providers);
				},
			},
		);
		await run.catch(() => undefined);
		expect(unlocked.includes("judging")).toBe(asked);
	});

	it.each([
		["2 probing claims", true],
		["1 probing claim", false],
	])("names the count of probing claims, %s, when a merged candidate's evidence cannot fit", async (count, probes) => {
		evidenceBudget.bytes = 1;
		onTestFinished(() => {
			evidenceBudget.bytes = undefined;
		});
		// A copy of trust-boundary shares its rules and its probing wording, so the two lenses' reports of one defect merge
		// into one candidate. One without probes says so in its instructions, which its script matches.
		const words = lensProbingWording as Map<string, LensProbingWording>;
		words.set("boundary-copy", words.get("trust-boundary")!);
		onTestFinished(() => {
			words.delete("boundary-copy");
		});
		const unprobed = "This copy runs without probes.";
		const copy = (loaded: readonly Lens[]) => {
			const lens = loaded.find(({ name }) => name === "trust-boundary")!;
			const { probe: _, ...deep } = lens.level("deep");
			return [
				Lens.from({
					...lens.toJSON(),
					name: "boundary-copy",
					...(probes
						? {}
						: { levels: { ...lens.levels, deep }, instructions: `${lens.instructions}\n\n${unprobed}` }),
				}),
			];
		};
		const { probe: _, ...plain } = finding("p0");
		// A planner records its plan on its first turn and finishes on its next, whichever lens's planner asks.
		const planning: ScriptedReply = (messages) =>
			messages.some((message) => message.role === "assistant")
				? fauxAssistantMessage("Planned 1 attack.")
				: call("record_plan", { attacks: [attack] });
		const { run } = await review(
			{
				planner: [planning, planning, planning, planning],
				prober: probing(failing),
				others: probes
					? [{ match: "You are the prober for the boundary-copy lens", replies: probing(failing) }]
					: [
							{
								match: unprobed,
								replies: [call("report_finding", plain), fauxAssistantMessage("Reported 1 finding.")],
							},
							// A lens without probes starts a wave, whose verifier judges the copy's claim alone first.
							{ match: "Melian adversarial verifier", replies: [(messages) => scriptVerifier(messages)] },
						],
			},
			{
				config: {
					tiers: { full: ["lens.trust-boundary", "lens.boundary-copy"] },
					lenses: {
						"trust-boundary": { level: { floor: "deep" } },
						"boundary-copy": { level: { floor: "deep" } },
					},
				},
				lenses: copy,
			},
		);
		const verdict = (await failure(run)).verdict!;
		expect(verdict.notRun).toContainEqual(
			expect.objectContaining({
				name: "verifier",
				reason: `Melian did not ask the verifier: the probe evidence of the candidate's ${count} passes the 1 bytes a verifier is shown even with every part cut, so judge fewer claims of one defect together or raise the budget`,
			}),
		);
	});

	it("refuses a finding whose probe passed, so a probe that shows nothing reports nothing", async () => {
		const { run, requests } = await review({ planner: plan, prober: probing(passing) });
		const { verdict } = await run;
		expect(verdict.counted()).toEqual([]);
		const third = requests[prober]![2]!;
		expect(lastResults(third)).toContain("did not fail, so it shows no defect");
	});

	it("keeps a claim whose probe passes when Melian runs it again from being confirmed", async () => {
		let heads = 0;
		const { run, requests } = await review(
			{ planner: plan, prober: probing(failing) },
			{ rewrite: (command) => (inHeadTree(command) && ++heads > 1 ? passingRun(command) : command) },
		);
		const error = await run.then(
			() => undefined,
			(thrown: unknown) => thrown,
		);
		expect(error).toBeInstanceOf(ReviewError);
		expect((error as ReviewError).code).toBe("verifierFailed");
		const verifier = requests["Melian adversarial verifier"]!;
		expect(systemPromptOf(verifier[0]!)).toContain("When Melian ran it again it passed, exiting 0.");
		expect(lastResults(verifier[1]!)).toContain(
			"did not fail when Melian ran it again, so the claim cannot be confirmed",
		);
	});

	it("reminds a prober once of each attack it left unanswered, and records a lens that still leaves one as ended", async () => {
		const { run, requests } = await review({
			planner: [call("record_plan", { attacks: [attack, { ...attack, target: "src/load.ts again" }] }), plan[1]!],
			prober: [
				call("run_probe", { attack: 1, script: passing }),
				fauxAssistantMessage("Done."),
				fauxAssistantMessage("Still done."),
			],
		});
		const { verdict } = await run;
		const asked = requests[prober]!;
		expect(lastResults(requests[planner]![1]!)).toContain("recorded a plan of 2 attacks");
		expect(asked).toHaveLength(3);
		expect(textOf(asked[2]!.at(-1)!)).toContain("Attack 2 has no probe that showed anything, nor a skip");
		const record = verdict.notRun.find(({ name }) => name === "lens.trust-boundary")!;
		expect(record.status).toBe("ended");
		expect(record.reason).toContain("its prober left attack 2 with no probe that showed anything, nor a skip");
		expect(verdict.status).toBe("not-reviewed");
	});

	it("reads back from its records the verdict of a review whose prober left an attack untried", async () => {
		// A reader decides a round only under the policy the review read, so the band moves into the base's melian.yaml.
		withBasePolicy("lenses:\n  trust-boundary:\n    level:\n      floor: deep\n");
		const records = new MemoryRecordStore({ payloads: reviewPayloads });
		const base = gitIn(repo, "rev-parse", "main");
		const policy = { kind: "revision", commit: base } as const;
		const { run, changeset, config, lenses } = await review(
			{
				planner: [call("record_plan", { attacks: [attack, { ...attack, target: "src/load.ts again" }] }), plan[1]!],
				prober: [
					call("run_probe", { attack: 1, script: passing }),
					fauxAssistantMessage("Done."),
					fauxAssistantMessage("Still done."),
				],
			},
			{ records, policy },
		);
		const { verdict } = await run;
		expect(verdict.status).toBe("not-reviewed");
		expect(
			[...(verdict.ran ?? []), ...verdict.notRun].find(({ name }) => name === "lens.trust-boundary")?.level,
		).toBe("deep");
		const stored = await records.list(changeset.id);
		const round = SharedRecord.parseEnvelope(stored.filter(({ kind }) => kind === "round").at(-1)!).id;
		const recorded = RecordedRound.of(stored, round, () => true);
		expect(recorded.refusal()).toBeUndefined();
		const tier = await reviewedTier({ changeset, config, lenses, policy });
		const read = await recorded.verdict({ revision: changeset.revision, config, repoRoot: repo, policy, tier });
		expectSharedVerdict(read.toJSON(), verdict.toJSON());
	});

	// The planner and the prober share their level's budget, and a token budget of one is spent after the first reply.
	it("ends a planner and a prober whose budget is spent beside a malformed call, keeping what each recorded", async () => {
		const beside = (...good: Parameters<typeof fauxToolCall>) =>
			fauxAssistantMessage([fauxToolCall("read_file", {}), fauxToolCall(...good)], { stopReason: "toolUse" });
		const { run, requests } = await review(
			{
				planner: [beside("record_plan", { attacks: [attack] }), fauxAssistantMessage("Never asked.")],
				prober: [
					beside("skip_attack", { attack: 1, reason: "it needs a network" }),
					fauxAssistantMessage("Never asked."),
				],
			},
			{ lens: probingWith({}, { tokens: 1 }) },
		);
		await run;
		expect({ planner: requests[planner]!.length, prober: requests[prober]?.length }).toEqual({
			planner: 1,
			prober: 1,
		});
	});

	it("reads back from its records the attacks a prober its budget stopped never reached", async () => {
		withBasePolicy("lenses:\n  trust-boundary:\n    level:\n      floor: deep\n");
		const records = new MemoryRecordStore({ payloads: reviewPayloads });
		const policy = { kind: "revision", commit: gitIn(repo, "rev-parse", "main") } as const;
		const { run, changeset, config, lenses } = await review(
			{
				planner: [call("record_plan", { attacks: [attack, attack] }), fauxAssistantMessage("Planned 2 attacks.")],
				prober: [
					fauxAssistantMessage(
						[1, 2].map((each) => fauxToolCall("run_probe", { attack: each, script: passing })),
						{ stopReason: "toolUse" },
					),
					fauxAssistantMessage("Done."),
				],
			},
			{ lens: probingWith({}, { tools: 1 }), records, policy },
		);
		const { verdict } = await run;
		expect(record(verdict)).toMatchObject({ status: "ran", unreached: [2] });
		const stored = await records.list(changeset.id);
		const round = SharedRecord.parseEnvelope(stored.filter(({ kind }) => kind === "round").at(-1)!).id;
		const recorded = RecordedRound.of(stored, round, () => true);
		expect(recorded.refusal()).toBeUndefined();
		const tier = await reviewedTier({ changeset, config, lenses, policy });
		const read = await recorded.verdict({ revision: changeset.revision, config, repoRoot: repo, policy, tier });
		expect(read.ran?.find(({ name }) => name === "lens.trust-boundary")).toMatchObject({ unreached: [2] });
		expectSharedVerdict(read.toJSON(), verdict.toJSON());
	});

	it.each([
		[
			"the prober's, after it ran a probe that failed",
			"the prober's reminder",
			{
				planner: plan,
				prober: [
					fauxAssistantMessage("Done."),
					call("run_probe", { attack: 1, script: failing }),
					fauxAssistantMessage("", { stopReason: "error", errorMessage: "the connection reset" }),
				],
			},
		],
		[
			"the planner's, after it recorded a plan",
			"the planner's reminder",
			{
				planner: [
					fauxAssistantMessage("Nothing."),
					call("record_plan", { attacks: [attack] }),
					fauxAssistantMessage("", { stopReason: "error", errorMessage: "the connection reset" }),
				],
				prober: [call("skip_attack", { attack: 1, reason: "r" }), fauxAssistantMessage("Done.")],
			},
		],
	])("leaves the review not reviewed when a reminder does not finish: %s", async (_, which, scripts) => {
		const { run } = await review(scripts);
		const { verdict } = await run.catch((error: ReviewError) => ({ verdict: error.verdict! }));
		expect(verdict.status).toBe("not-reviewed");
		const record = verdict.notRun.find(({ name }) => name === "lens.trust-boundary")!;
		expect(record.error).toContain(`${which} did not finish`);
		expect(record.error).toContain("the connection reset");
	});

	it("counts an attack the prober skipped with its reason as answered", async () => {
		const { run } = await review({
			planner: plan,
			prober: [call("skip_attack", { attack: 1, reason: "it needs the network" }), fauxAssistantMessage("Done.")],
		});
		const record = (await run).verdict.ran!.find(({ name }) => name === "lens.trust-boundary")!;
		expect(record).toMatchObject({ status: "ran" });
		expect(record.reason).toContain("it planned 1 attack and ran 0 probes in 0.0 s, and skipped attack 1");
	});

	it("counts only the skipped attacks no probe answered, beside another the prober probed", async () => {
		const { run } = await review({
			planner: [call("record_plan", { attacks: [attack, attack] }), plan[1]!],
			prober: [
				call("skip_attack", { attack: 1, reason: "it needs the network" }),
				call("run_probe", { attack: 2, script: passing }),
				fauxAssistantMessage("Done."),
			],
		});
		const { reason } = record((await run).verdict);
		expect(reason).toMatch(/it planned 2 attacks and ran 1 probe in .+ s, and skipped attack 1(?![0-9,])/);
	});

	const killed = 'process.kill(process.pid, "SIGKILL");\n';

	it("leaves an attack whose only probe showed nothing unanswered, and asks the prober for it again", async () => {
		const { run, requests } = await review({
			planner: plan,
			prober: [
				call("run_probe", { attack: 1, script: killed }),
				fauxAssistantMessage("Done."),
				fauxAssistantMessage("Done."),
			],
		});
		const ended = record((await run).verdict);
		expect(ended).toMatchObject({ status: "ended", level: "deep" });
		expect(ended.reason).toContain("its prober left attack 1 with no probe that showed anything, nor a skip");
		const asked = requests[prober]!;
		expect(textOf(asked.at(-1)!.at(-1)!)).toContain("Attack 1 has no probe that showed anything, nor a skip");
	});

	// The maintainer's ruling of 2026-11-17: a probe that failed showed its attack's defect, so only a finding resting on
	// it answers the attack.
	it("leaves an attack whose probe failed unanswered until a finding rests on it, and asks the prober for it again", async () => {
		const { run, requests } = await review({
			planner: plan,
			prober: [
				call("run_probe", { attack: 1, script: failing }),
				fauxAssistantMessage("Reported 0 findings."),
				fauxAssistantMessage("Reported 0 findings."),
			],
		});
		const { verdict } = await run;
		const ended = record(verdict);
		expect(ended).toMatchObject({ status: "ended", level: "deep" });
		expect(ended.reason).toMatch(
			/^its prober left probe p[0-9]+ of attack 1 unanswered: it failed, and the prober neither reported a finding on it nor closed it; /,
		);
		const asked = requests[prober]!;
		expect(asked).toHaveLength(3);
		expect(textOf(asked[2]!.at(-1)!)).toMatch(
			/^Probe p[0-9]+ of attack 1 failed, and you neither reported a finding on it nor closed it\.\n/,
		);
		expect(verdict.counted()).toEqual([]);
		expect(verdict.status).toBe("not-reviewed");
	});

	it("leaves an attack whose probe failed unanswered by a skip or a probe that passed after it", async () => {
		const { run } = await review({
			planner: plan,
			prober: [
				call("run_probe", { attack: 1, script: failing }),
				call("run_probe", { attack: 1, script: passing }),
				call("skip_attack", { attack: 1, reason: "it needs the network" }),
				fauxAssistantMessage("Reported 0 findings."),
				fauxAssistantMessage("Reported 0 findings."),
			],
		});
		const { verdict } = await run;
		expect(record(verdict)).toMatchObject({ status: "ended" });
		expect(verdict.status).toBe("not-reviewed");
	});

	// Issue #660: a prober that fixed a broken probe and ran one that passed was told the attack had no passing probe.
	it("names a failed probe the prober left open, and the probe of its attack that passed, in its reminder and its record", async () => {
		const ids: string[] = [];
		const { run, requests } = await review({
			planner: plan,
			prober: [
				call("run_probe", { attack: 1, script: failing }),
				(messages) => {
					ids.push(probeOf(messages));
					return call("run_probe", { attack: 1, script: passing });
				},
				(messages) => {
					ids.push(probeOf(messages));
					return fauxAssistantMessage("Reported 0 findings.");
				},
				fauxAssistantMessage("Reported 0 findings."),
			],
		});
		const { verdict } = await run;
		const [failed, passed] = ids;
		const asked = requests[prober]!;
		expect(asked).toHaveLength(4);
		expect(textOf(asked[3]!.at(-1)!)).toBe(
			[
				`Probe ${failed} of attack 1 failed, and you neither reported a finding on it nor closed it. Probe ${passed} of that attack passed, which does not answer the probe that failed.`,
				"Answer each probe that failed: report the defect it showed with report_finding, passing its ID; or, if it failed only because you wrote it wrongly, close it with skip_attack, naming it as probe, with the reason it never exercised the attack.",
				"Then answer with one line saying how many findings you reported.",
			].join("\n"),
		);
		const ended = record(verdict);
		expect(ended).toMatchObject({ status: "ended", level: "deep" });
		expect(ended.reason).toMatch(
			new RegExp(
				`^its prober left probe ${failed} of attack 1 unanswered: it failed, and the prober neither reported a finding on it nor closed it, though probe ${passed} of that attack passed; it planned`,
			),
		);
		expect(verdict.status).toBe("not-reviewed");
	});

	it("names each failed probe left open, and each attack no probe answered, in one reminder and the record", async () => {
		const ids: string[] = [];
		const { run, requests } = await review({
			planner: [call("record_plan", { attacks: [attack, attack, attack, attack] }), plan[1]!],
			prober: [
				call("run_probe", { attack: 1, script: failing }),
				(messages) => {
					ids.push(probeOf(messages));
					return call("run_probe", { attack: 2, script: failing });
				},
				(messages) => {
					ids.push(probeOf(messages));
					return call("run_probe", { attack: 2, script: passing });
				},
				(messages) => {
					ids.push(probeOf(messages));
					return call("run_probe", { attack: 2, script: failing });
				},
				(messages) => {
					ids.push(probeOf(messages));
					return fauxAssistantMessage("Reported 0 findings.");
				},
				fauxAssistantMessage("Reported 0 findings."),
			],
		});
		const { verdict } = await run;
		const [one, two, passed, three] = ids;
		const asked = requests[prober]!;
		expect(asked).toHaveLength(6);
		expect(textOf(asked[5]!.at(-1)!)).toBe(
			[
				`Probe ${one} of attack 1 failed, and you neither reported a finding on it nor closed it.`,
				`Probe ${two} of attack 2 failed, and you neither reported a finding on it nor closed it. Probe ${passed} of that attack passed, which does not answer the probe that failed.`,
				`Probe ${three} of attack 2 failed, and you neither reported a finding on it nor closed it. Probe ${passed} of that attack passed, which does not answer the probe that failed.`,
				"Answer each probe that failed: report the defect it showed with report_finding, passing its ID; or, if it failed only because you wrote it wrongly, close it with skip_attack, naming it as probe, with the reason it never exercised the attack.",
				"Attacks 3, 4 have no probe that showed anything, nor a skip. Run a probe for each with run_probe, or record it skipped with skip_attack and the reason.",
				"Then answer with one line saying how many findings you reported.",
			].join("\n"),
		);
		const left = (probe: string, attack: number) =>
			`its prober left probe ${probe} of attack ${attack} unanswered: it failed, and the prober neither reported a finding on it nor closed it`;
		expect(record(verdict).reason).toMatch(
			new RegExp(
				`^${[
					left(one!, 1),
					`${left(two!, 2)}, though probe ${passed} of that attack passed`,
					`${left(three!, 2)}, though probe ${passed} of that attack passed`,
					"its prober left attacks 3, 4 with no probe that showed anything, nor a skip",
				].join("; ")}; it planned`,
			),
		);
	});

	it("names the last probe of the attack that passed, not a later one of another attack, nor one that failed or showed nothing", async () => {
		const ids: string[] = [];
		const after = (next: Parameters<typeof call>[1]) => (messages: Parameters<typeof lastResults>[0]) => {
			ids.push(probeOf(messages));
			return call("run_probe", next);
		};
		const { run } = await review({
			planner: [call("record_plan", { attacks: [attack, attack] }), plan[1]!],
			prober: [
				call("run_probe", { attack: 1, script: passing }),
				after({ attack: 1, script: failing }),
				after({ attack: 1, script: passing }),
				after({ attack: 1, script: failing }),
				after({ attack: 1, script: 'process.kill(process.pid, "SIGKILL");\n' }),
				after({ attack: 2, script: passing }),
				fauxAssistantMessage("Reported 0 findings."),
				fauxAssistantMessage("Reported 0 findings."),
			],
		});
		const { verdict } = await run;
		const [, failed, passed, again] = ids;
		const left = (probe: string) =>
			`its prober left probe ${probe} of attack 1 unanswered: it failed, and the prober neither reported a finding on it nor closed it, though probe ${passed} of that attack passed`;
		expect(record(verdict).reason).toMatch(new RegExp(`^${left(failed!)}; ${left(again!)}; it planned`));
	});

	// The maintainer's ruling of 2026-11-18: a probe that failed because the prober wrote it wrongly showed no defect, so
	// the prober may close its attack by naming that probe and saying why it never exercised the attack.
	const broken = "const = ;\n";
	const probeOf = (messages: Parameters<typeof lastResults>[0]) => /probe (p[0-9]+)/.exec(lastResults(messages))![1]!;

	it("closes an attack whose probe failed on its own syntax error with a skip naming that probe, and shows why", async () => {
		const { run, requests } = await review({
			planner: plan,
			prober: [
				call("run_probe", { attack: 1, script: broken }),
				(messages) =>
					call("skip_attack", {
						attack: 1,
						probe: probeOf(messages),
						reason: "its script had a syntax error, so load() never ran",
					}),
				fauxAssistantMessage("Reported 0 findings."),
			],
		});
		const { verdict } = await run;
		const closed = record(verdict);
		expect(requests[prober]).toHaveLength(3);
		expect(lastResults(requests[prober]![2]!)).toMatch(
			/recorded attack 1 as closed: probe p[0-9]+ never exercised it/,
		);
		expect(closed).toMatchObject({ status: "ran", level: "deep" });
		expect(closed.reason).toMatch(
			/, and closed attack 1 with no finding, since probe p[0-9]+ never exercised it: "its script had a syntax error, so load\(\) never ran"$/,
		);
		expect(verdict.counted()).toEqual([]);
		expect(verdict.status).toBe("passed");
	});

	it("exports the reason a prober closed a probe with, half of a character in it stored as the replacement character", async () => {
		const { run } = await review(
			{
				planner: plan,
				prober: [
					call("run_probe", { attack: 1, script: broken }),
					(messages) =>
						call("skip_attack", { attack: 1, probe: probeOf(messages), reason: "a syntax error \ud800" }),
					fauxAssistantMessage("Reported 0 findings."),
				],
			},
			{ records: new MemoryRecordStore({ payloads: reviewPayloads }) },
		);
		expect(record((await run).verdict).reason).toMatch(/never exercised it: "a syntax error \ufffd"$/);
	});

	it("leaves an attack unanswered when it closes one failed probe and another failed probe of it stands", async () => {
		let first = "";
		const { run } = await review({
			planner: plan,
			prober: [
				call("run_probe", { attack: 1, script: broken }),
				(messages) => {
					first = probeOf(messages);
					return call("run_probe", { attack: 1, script: failing });
				},
				() => call("skip_attack", { attack: 1, probe: first, reason: "its script had a syntax error" }),
				fauxAssistantMessage("Reported 0 findings."),
				fauxAssistantMessage("Reported 0 findings."),
			],
		});
		const { verdict } = await run;
		expect(record(verdict)).toMatchObject({ status: "ended" });
		expect(record(verdict).reason).toMatch(/^its prober left probe p[0-9]+ of attack 1 unanswered: it failed/);
		expect(verdict.status).toBe("not-reviewed");
	});

	it("refuses a skip that names a probe before any probe ran", async () => {
		const { run, requests } = await review({
			planner: plan,
			prober: [
				call("skip_attack", { attack: 1, probe: "p1", reason: "it was wrong" }),
				call("skip_attack", { attack: 1, reason: "no probe can reach it" }),
				fauxAssistantMessage("Reported 0 findings."),
			],
		});
		const { verdict } = await run;
		expect(lastResults(requests[prober]![1]!)).toContain("no probe p1 ran in this conversation");
		expect(record(verdict)).toMatchObject({ status: "ran" });
	});

	it("refuses a skip that names a probe that passed, one of another attack, or one with no reason", async () => {
		let passed = "";
		let failed = "";
		const { run, requests } = await review({
			planner: [call("record_plan", { attacks: [attack, attack] }), plan[1]!],
			prober: [
				call("run_probe", { attack: 1, script: passing }),
				(messages) => {
					passed = probeOf(messages);
					return call("run_probe", { attack: 2, script: broken });
				},
				(messages) => {
					failed = probeOf(messages);
					return call("skip_attack", { attack: 1, probe: passed, reason: "it was wrong" });
				},
				() => call("skip_attack", { attack: 1, probe: failed, reason: "it was wrong" }),
				() => call("skip_attack", { attack: 2, probe: failed, reason: " \n " }),
				() => call("skip_attack", { attack: 2, probe: "p999", reason: "it was wrong" }),
				fauxAssistantMessage("Reported 0 findings."),
				fauxAssistantMessage("Reported 0 findings."),
			],
		});
		const { verdict } = await run;
		const asked = requests[prober]!.map(lastResults);
		expect(asked[3]).toMatch(/probe p[0-9]+ did not fail, so it needs no closing/);
		expect(asked[4]).toMatch(/probe p[0-9]+ probed attack 2, not attack 1/);
		expect(asked[5]).toMatch(/Validation failed[\s\S]*reason/);
		expect(asked[6]).toContain("no probe p999 ran in this conversation");
		expect(record(verdict)).toMatchObject({ status: "ended" });
		expect(record(verdict).reason).toMatch(/its prober left probe p[0-9]+ of attack 2 unanswered/);
		expect(record(verdict).reason).not.toContain("and closed attack");
	});

	it("says both that its findings budget ran out and which failed attack it left with no finding", async () => {
		const { run } = await review(
			{
				planner: [call("record_plan", { attacks: [attack, attack] }), plan[1]!],
				prober: [
					call("run_probe", { attack: 1, script: failing }),
					(messages) => call("report_finding", finding(probeOf(messages))),
					() => call("run_probe", { attack: 2, script: failing }),
					(messages) =>
						call("report_finding", {
							...finding(probeOf(messages)),
							line: 2,
							evidence: [{ file: "src/load.ts", line: 2, role: "cause" }],
						}),
					fauxAssistantMessage("Reported 1 finding."),
					fauxAssistantMessage("Reported 1 finding."),
				],
			},
			{ lens: probingWith({}, { findings: 1 }) },
		);
		// The cap refused the finding on attack 2's failed probe, and a failed probe left unanswered ends the lens.
		const ended = record((await run).verdict);
		expect(ended.status).toBe("ended");
		expect(ended.reason).toContain("its findings budget of 1 ran out");
		expect(ended.reason).toMatch(/; its prober left probe p[0-9]+ of attack 2 unanswered: it failed/);
	});

	it("counts an attack whose probe failed as answered once the reminded prober reports a finding on it", async () => {
		const { run, requests } = await review({
			planner: plan,
			prober: [
				call("run_probe", { attack: 1, script: failing }),
				fauxAssistantMessage("Reported 0 findings."),
				(messages) => {
					const id = /probe (p[0-9]+)/.exec(messages.map(textOf).join("\n"))![1]!;
					return call("report_finding", finding(id));
				},
				fauxAssistantMessage("Reported 1 finding."),
			],
		});
		const { verdict } = await run;
		expect(requests[prober]).toHaveLength(4);
		expect(record(verdict)).toMatchObject({ status: "ran" });
		expect(verdict.counted().map((each) => each.ruleId)).toEqual(["path-traversal"]);
	});

	it("counts an attack answered by a finding on its failed probe that the verifier refutes", async () => {
		const refuting: ScriptedReply = (messages) => {
			const claims = [...systemPromptOf(messages).matchAll(/Claim c[1-9][0-9]* finding ([0-9a-f]+)/g)];
			const evidence = [{ file: "src/load.ts", line: 3, role: "cause" as const }];
			return scriptVerifier(
				messages,
				Object.fromEntries(
					claims.map((claim) => [claim[1]!, { verdict: "refuted" as const, reason: "r", evidence }]),
				),
			);
		};
		const { run } = await review({
			planner: plan,
			prober: probing(failing),
			others: [
				{
					match: "Melian adversarial verifier",
					replies: [refuting, refuting],
				},
			],
		});
		const { verdict } = await run;
		expect(record(verdict)).toMatchObject({ status: "ran" });
		expect(verdict.all().map((each) => each.properties.verification?.verdict)).toEqual(["refuted"]);
	});

	// Two attacks can fail on one defect, and the finding's ID, from its file, lines and rule, is then the same for both.
	it("counts two failed attacks answered by one finding reported on each of their probes", async () => {
		const ids = (messages: Parameters<Extract<ScriptedReply, (...args: never[]) => unknown>>[0]) => [
			...new Set(
				[
					...messages
						.map(textOf)
						.join("\n")
						.matchAll(/probe (p[0-9]+)/g),
				].map((match) => match[1]!),
			),
		];
		const { run, changeset } = await review({
			planner: [call("record_plan", { attacks: [attack, attack] }), fauxAssistantMessage("Planned 2 attacks.")],
			prober: [
				call("run_probe", { attack: 1, script: failing }),
				call("run_probe", { attack: 2, script: failing }),
				(messages) => call("report_finding", finding(ids(messages)[0]!)),
				(messages) => call("report_finding", finding(ids(messages)[1]!)),
				(messages) => call("report_finding", finding(ids(messages)[1]!)),
				fauxAssistantMessage("Reported 1 finding."),
				fauxAssistantMessage("Reported 1 finding."),
			],
		});
		const { verdict } = await run;
		expect(record(verdict).reason ?? "").not.toContain("left attack");
		expect(record(verdict)).toMatchObject({ status: "ran" });
		expect(verdict.counted().map((each) => each.ruleId)).toEqual(["path-traversal"]);
		// Each attack once, in the order a finding first answered it, though attack 2's was reported twice.
		const reviewer = harness!.harness;
		const root = await reviewer.root(backgroundContext);
		const at = Revision.key(changeset.revision);
		const task = (await reviewer.snapshot(ReviewIndex, root.id, backgroundContext))!.reviews[at]!.task;
		const { outcome } = (await reviewer.getTask(task as TaskId, backgroundContext))!.state as {
			outcome: { result: Record<string, { probing: { prober: number } }> };
		};
		const [lens] = Object.values(outcome.result);
		const stored = await reviewer.snapshot(
			ProbingDocument,
			lens!.probing.prober as ConversationId,
			backgroundContext,
		);
		expect(stored?.answered).toEqual([1, 2]);
		// The third report answers no new attack, so it alone is a correction.
		const { spend } = (await reviewer.snapshot(
			LensDocument,
			lens!.probing.prober as ConversationId,
			backgroundContext,
		))!;
		const [reports] = Object.values(spend!.reports!);
		expect(reports).toHaveLength(3);
		expect(spend!.answers).toEqual(reports!.slice(0, 2));
		expect(lens).not.toHaveProperty("lowered");
		expect(lens).not.toHaveProperty("oversized");
		// The finding rests on the probe that first showed the defect, which its verifier runs again.
		const [first] = Object.keys(stored?.probes ?? {});
		expect(stored?.findings).toEqual({ [verdict.counted()[0]!.id]: first });
	});

	// A correction of one finding after another is reported changes only that finding: each keeps its claim and probe.
	it("keeps two findings' own claims and probes when the prober corrects the first after reporting the second", async () => {
		const probes = (messages: Parameters<Extract<ScriptedReply, (...args: never[]) => unknown>>[0]) => [
			...new Set(
				[
					...messages
						.map(textOf)
						.join("\n")
						.matchAll(/probe (p[0-9]+)/g),
				].map((match) => match[1]!),
			),
		];
		const other = (probe: string) => ({ ...finding(probe), rule: "melian/other-defect", line: 4 });
		const { run, changeset, requests } = await review({
			planner: [call("record_plan", { attacks: [attack, attack] }), fauxAssistantMessage("Planned 2 attacks.")],
			prober: [
				call("run_probe", { attack: 1, script: failing }),
				call("run_probe", { attack: 2, script: failing }),
				(messages) => call("report_finding", finding(probes(messages)[0]!)),
				(messages) => call("report_finding", other(probes(messages)[1]!)),
				(messages) => call("report_finding", { ...finding(probes(messages)[0]!), severity: "P2", corrects: true }),
				fauxAssistantMessage("Reported 2 findings."),
			],
		});
		const { verdict } = await run.catch((error: ReviewError) => ({ verdict: error.verdict! }));
		const counted = verdict.counted();
		expect(counted.map((each) => [each.ruleId, each.properties.severity]).sort()).toEqual([
			["melian/other-defect:trust-boundary", "P1"],
			["path-traversal", "P2"],
		]);
		const reviewer = harness!.harness;
		const root = await reviewer.root(backgroundContext);
		const at = Revision.key(changeset.revision);
		const task = (await reviewer.snapshot(ReviewIndex, root.id, backgroundContext))!.reviews[at]!.task;
		const { outcome } = (await reviewer.getTask(task as TaskId, backgroundContext))!.state as {
			outcome: { result: Record<string, { probing: { prober: number } }> };
		};
		const [lens] = Object.values(outcome.result);
		const stored = await reviewer.snapshot(
			ProbingDocument,
			lens!.probing.prober as ConversationId,
			backgroundContext,
		);
		const [first, second] = Object.keys(stored?.probes ?? {});
		const id = (rule: string) => counted.find((each) => each.ruleId === rule)!.id;
		expect(stored?.findings).toEqual({
			[id("path-traversal")]: first,
			[id("melian/other-defect:trust-boundary")]: second,
		});
		// Each verifier request judges one claim, which must rest on the probe that showed its own finding.
		const judged = requests["Melian adversarial verifier"]!.map(systemPromptOf).map(
			(prompt) =>
				[
					/Claim c1 finding ([0-9a-f]+)/.exec(prompt)?.[1],
					/Claim c1 rests on probe (p[0-9]+)/.exec(prompt)?.[1],
				] as const,
		);
		expect(new Map(judged)).toEqual(
			new Map([
				[id("path-traversal"), first],
				[id("melian/other-defect:trust-boundary"), second],
			]),
		);
	});

	// One finding reported again is a correction, and corrections are capped; one that answers a new attack is not.
	// Issue #564: the answers must not use up the corrections, or the finding keeps a mistake the prober saw.
	it("answers five failed attacks with one finding, then corrects it three times and no more", async () => {
		const ids = (messages: Parameters<Extract<ScriptedReply, (...args: never[]) => unknown>>[0]) => [
			...new Set(
				[
					...messages
						.map(textOf)
						.join("\n")
						.matchAll(/probe (p[0-9]+)/g),
				].map((match) => match[1]!),
			),
		];
		const attacks = [1, 2, 3, 4, 5];
		const { run, requests } = await review({
			planner: [
				call("record_plan", { attacks: attacks.map(() => attack) }),
				fauxAssistantMessage("Planned 5 attacks."),
			],
			prober: [
				...attacks.map((each) => call("run_probe", { attack: each, script: failing })),
				...attacks.map(
					(each) => (messages: Parameters<typeof ids>[0]) =>
						call("report_finding", finding(ids(messages)[each - 1]!)),
				),
				// Attack 1 is answered, so each of these is a correction.
				...["First.", "Second.", "Third.", "Fourth."].map((what) => (messages: Parameters<typeof ids>[0]) => {
					const report = finding(ids(messages)[0]!);
					return call("report_finding", { ...report, explanation: { ...report.explanation, what } });
				}),
				fauxAssistantMessage("Reported 1 finding."),
				fauxAssistantMessage("Reported 1 finding."),
			],
		});
		const { verdict } = await run;
		expect(record(verdict).reason ?? "").not.toContain("left attack");
		expect(record(verdict)).toMatchObject({ status: "ran" });
		expect(verdict.counted().map((each) => [each.ruleId, each.message.text])).toEqual([["path-traversal", "Third."]]);
		const last = (index: number) => textOf(requests[prober]![index]!.at(-1)!);
		expect(last(13)).toMatch(/^recorded finding/);
		expect(last(14)).toMatch(/^\[not recorded: this lens has corrected finding [0-9a-f]+ 3 times/);
	});

	// Issue #676: the run's note says which findings came down, so a reader sees what a verdict no longer blocks on.
	describe("a finding corrected to a lower severity", () => {
		const { probe: _, ...plain } = finding("p0");
		const down = { severity: "P2", corrects: true };
		const noted = async (scripts: Parameters<typeof review>[0]) => {
			const { run } = await review(scripts);
			const { verdict } = await run.catch((error: ReviewError) => ({ verdict: error.verdict! }));
			return [...record(verdict).reason!.matchAll(/corrected finding ([0-9a-f]+) down from (P\d) to (P\d)/g)].map(
				([, id, from, to]) => ({ id: id!, from, to }),
			);
		};
		const probeOf = (messages: readonly Parameters<typeof textOf>[0][]) =>
			/probe (p[0-9]+)/.exec(messages.map(textOf).join("\n"))![1]!;

		it("names each the prober lowered, in ID order whatever order it lowered them in", async () => {
			const rules = ["path-traversal", "melian/other-defect", "secret-exposure", "injection-sink"];
			const lowered = await noted({
				planner: plan,
				prober: [
					call("run_probe", { attack: 1, script: failing }),
					...rules.map(
						(rule) => (messages: Parameters<typeof probeOf>[0]) =>
							call("report_finding", { ...finding(probeOf(messages)), rule }),
					),
					...rules.map(
						(rule) => (messages: Parameters<typeof probeOf>[0]) =>
							call("report_finding", { ...finding(probeOf(messages)), rule, ...down }),
					),
					fauxAssistantMessage("Reported 4 findings."),
				],
			});
			expect(lowered.map(({ from, to }) => [from, to])).toEqual(rules.map(() => ["P1", "P2"]));
			const ids = lowered.map(({ id }) => id);
			expect(new Set(ids).size).toBe(4);
			expect(ids).toEqual([...ids].sort());
		});

		it("names one the planner lowered in its own report, and not the prober's higher one", async () => {
			const lowered = await noted({
				planner: [call("report_finding", plain), call("report_finding", { ...plain, ...down }), ...plan],
				prober: [
					call("run_probe", { attack: 1, script: failing }),
					(messages) => call("report_finding", finding(probeOf(messages))),
					fauxAssistantMessage("Reported 1 finding."),
				],
			});
			expect(lowered).toEqual([{ id: expect.any(String), from: "P1", to: "P2" }]);
		});

		it("names one the prober lowered beside a planner's report that still stands", async () => {
			const lowered = await noted({
				planner: [call("report_finding", plain), ...plan],
				prober: [
					call("run_probe", { attack: 1, script: failing }),
					(messages) => call("report_finding", finding(probeOf(messages))),
					(messages) => call("report_finding", { ...finding(probeOf(messages)), ...down }),
					fauxAssistantMessage("Reported 1 finding."),
				],
			});
			expect(lowered).toEqual([{ id: expect.any(String), from: "P1", to: "P2" }]);
		});

		it("asks a prober that answers a new attack at a lower severity whether it corrects, and answers nothing until then", async () => {
			const ids = (messages: Parameters<typeof probeOf>[0]) => [
				...new Set(
					[
						...messages
							.map(textOf)
							.join("\n")
							.matchAll(/probe (p[0-9]+)/g),
					].map((match) => match[1]!),
				),
			];
			const { run, requests } = await review({
				planner: [call("record_plan", { attacks: [attack, attack] }), plan[1]!],
				prober: [
					call("run_probe", { attack: 1, script: failing }),
					call("run_probe", { attack: 2, script: failing }),
					(messages) => call("report_finding", finding(ids(messages)[0]!)),
					(messages) => call("report_finding", { ...finding(ids(messages)[1]!), severity: "P2" }),
					fauxAssistantMessage("Reported 1 finding."),
					fauxAssistantMessage("Reported 1 finding."),
				],
			});
			const { verdict } = await run.catch((error: ReviewError) => ({ verdict: error.verdict! }));
			expect(textOf(requests[prober]![4]!.at(-1)!)).toContain("report it again with corrects: true");
			expect(record(verdict)).toMatchObject({
				status: "ended",
				reason: expect.stringContaining("of attack 2 unanswered"),
			});
		});

		it("stops a prober that keeps answering an attack lower without saying it corrects, and takes one that says so", async () => {
			const ids = (messages: Parameters<typeof probeOf>[0]) => [
				...new Set(
					[
						...messages
							.map(textOf)
							.join("\n")
							.matchAll(/probe (p[0-9]+)/g),
					].map((match) => match[1]!),
				),
			];
			const lower = (messages: Parameters<typeof probeOf>[0]) =>
				call("report_finding", { ...finding(ids(messages)[1]!), severity: "P2" });
			const { run, requests } = await review({
				planner: [call("record_plan", { attacks: [attack, attack] }), plan[1]!],
				prober: [
					call("run_probe", { attack: 1, script: failing }),
					call("run_probe", { attack: 2, script: failing }),
					(messages) => call("report_finding", finding(ids(messages)[0]!)),
					...Array.from({ length: 4 }, () => lower),
					(messages) => call("report_finding", { ...finding(ids(messages)[1]!), ...down }),
					fauxAssistantMessage("Reported 1 finding."),
				],
			});
			const { verdict } = await run.catch((error: ReviewError) => ({ verdict: error.verdict! }));
			const replies = requests[prober]!.slice(4, 9).map((messages) => textOf(messages.at(-1)!));
			for (const reply of replies.slice(0, 3)) expect(reply).toContain("report it again with corrects: true");
			expect(replies[3]).toMatch(/not recorded: this lens has corrected finding [0-9a-f]+ 3 times/);
			expect(replies[4]).toContain("recorded finding");
			expect(record(verdict)).toMatchObject({ status: "ran" });
		});
	});

	it("reads an attack skipped after a probe that showed nothing as skipped, and names it", async () => {
		const { run } = await review({
			planner: plan,
			prober: [
				call("run_probe", { attack: 1, script: killed }),
				call("skip_attack", { attack: 1, reason: "it needs the network" }),
				fauxAssistantMessage("Done."),
			],
		});
		const ran = record((await run).verdict);
		expect(ran).toMatchObject({ status: "ran" });
		expect(ran.reason).toMatch(/it planned 1 attack and ran 1 probe in .+ s, and skipped attack 1$/);
	});

	it("names every skipped attack, in plan order", async () => {
		const { run } = await review({
			planner: [call("record_plan", { attacks: [attack, attack, attack] }), plan[1]!],
			prober: [
				call("skip_attack", { attack: 3, reason: "it needs the network" }),
				call("run_probe", { attack: 2, script: passing }),
				call("skip_attack", { attack: 1, reason: "it needs a credential" }),
				fauxAssistantMessage("Done."),
			],
		});
		expect(record((await run).verdict).reason).toMatch(/, and skipped attacks 1, 3$/);
	});

	it("runs a round's probes one at a time, so each writes its head's tree alone", { tags: ["macos"] }, async () => {
		// Each probe logs when it starts, and takes long enough that two at once would start together. Its command ends in
		// exec, so nothing after it runs.
		const log = join(mkdtempSync(join(tmpdir(), "melian-probe-order-")), "log");
		const slow = "await new Promise((resolve) => setTimeout(resolve, 500));\nprocess.exit(0);\n";
		try {
			const { run } = await review(
				{
					planner: [call("record_plan", { attacks: [attack, attack] }), plan[1]!],
					prober: [
						round([
							["run_probe", { attack: 1, script: slow }],
							["run_probe", { attack: 2, script: slow }],
						]),
						fauxAssistantMessage("Done."),
					],
				},
				{
					rewrite: (command) =>
						inHeadTree(command)
							? `'${process.execPath}' -e 'console.log(Date.now())' >> '${log}'; ${command}`
							: command,
				},
			);
			await run;
			const starts = readFileSync(log, "utf8").trim().split("\n").map(Number);
			expect(starts).toHaveLength(2);
			expect(starts.every(Number.isFinite), `start times ${starts.join(", ")}`).toBe(true);
			const [first, second] = starts;
			expect(second! - first!).toBeGreaterThanOrEqual(500);
		} finally {
			rmSync(join(log, ".."), { recursive: true, force: true });
		}
	});

	it("runs no prober for an empty plan", async () => {
		const { run, requests } = await review({
			planner: [call("record_plan", { attacks: [] }), plan[1]!],
			prober: [],
		});
		const record = (await run).verdict.ran!.find(({ name }) => name === "lens.trust-boundary")!;
		expect(record).toMatchObject({ status: "ran" });
		expect(record.reason).toContain("its planner found no attack to probe");
		expect(record.reason).not.toContain("recorded no attack plan");
		expect(record).not.toHaveProperty("budgetEnded");
		expect(requests[prober]).toEqual([]);
	});

	it("reminds a planner that recorded no plan once, and fails the lens when it still records none", async () => {
		const records = new MemoryRecordStore({ payloads: reviewPayloads });
		const { run, requests, changeset } = await review(
			{ planner: [fauxAssistantMessage("Nothing."), fauxAssistantMessage("Still nothing.")], prober: [] },
			{ records },
		);
		const error = await run.then(
			() => undefined,
			(thrown: unknown) => thrown,
		);
		expect((error as ReviewError).code).toBe("lensFailed");
		expect(textOf(requests[planner]![1]!.at(-1)!)).toContain("You finished without recording the attack plan");
		const record = (error as ReviewError).verdict!.notRun.find(({ name }) => name === "lens.trust-boundary")!;
		expect(record.error).toBe("the planner recorded no attack plan");
		const lensRuns = (await records.list(changeset.id)).filter(({ kind }) => kind === "lens");
		// The store shares no reason, so the status alone says the run was not answered.
		expect(lensRuns.map(({ payload }) => (payload as { outcome: { status: string } }).outcome.status)).toEqual([
			"unanswered",
			"unanswered",
		]);
	});

	// Issue #497, the maintainer's ruling of 2026-12-04: a planner whose budget ends before it records a plan counts as
	// run, stopped short with no plan. His ruling of 2026-12-05 fails it when the review requires probes.
	it.each([false, undefined])(
		"counts a lens whose planner's budget ended before it recorded a plan as run, stopped short with no plan, with requireProbes %s",
		async (requireProbes) => {
			const reads = round([
				["read_file", { path: "src/load.ts" }],
				["read_file", { path: "src/load.ts" }],
			]);
			const gaps: unknown[] = [];
			const { run, requests } = await review(
				{ planner: [reads, fauxAssistantMessage("Out of reads.")], prober: [] },
				{
					lens: probingWith({}, { tools: 1 }),
					...(requireProbes === undefined ? {} : { requireProbes }),
					probeGap: (gap) => gaps.push(gap),
				},
			);
			const { verdict } = await run;
			const ran = record(verdict);
			expect(ran).toMatchObject({ status: "ran", level: "deep", budgetEnded: { budget: "tools", limit: 1 } });
			expect(ran.reason).toContain(
				"its planner recorded no attack plan before its budget ended, so nothing was probed",
			);
			expect(ran.reason).not.toContain("found no attack to probe");
			expect(verdict.render()).toMatch(/ {2}lens\.trust-boundary {2}deep, stopped short: /);
			expect(requests[prober]).toEqual([]);
			expect(gaps).toEqual([]);
		},
	);

	// The 2026-12-04 decision's item 6: only a budget that ended before the reminder was owed leaves the lens run; a
	// planner reminded with budget left fails the lens if it still records no plan, wherever its budget then ends.
	it("fails the lens when the planner's budget ends during the reminder it was owed", async () => {
		const read = round([["read_file", { path: "src/load.ts" }]]);
		const reads = round([
			["read_file", { path: "src/load.ts" }],
			["read_file", { path: "src/load.ts" }],
		]);
		const { run, requests } = await review(
			{
				planner: [read, fauxAssistantMessage("Nothing."), reads, fauxAssistantMessage("Out of reads.")],
				prober: [],
			},
			{ lens: probingWith({}, { tools: 2 }), requireProbes: true },
		);
		const error = await run.then(
			() => undefined,
			(thrown: unknown) => thrown,
		);
		expect(textOf(requests[planner]![2]!.at(-1)!)).toContain("You finished without recording the attack plan");
		expect((error as ReviewError).code).toBe("lensFailed");
		const failed = (error as ReviewError).verdict!.notRun.find(({ name }) => name === "lens.trust-boundary")!;
		expect(failed.error).toBe("the planner recorded no attack plan");
	});

	// A budget ends only on the call past its limit, so a planner that finishes at its limit is still owed the reminder.
	it("fails the lens when the planner finishes at its budget's limit and the reminder's read ends it", async () => {
		const read = round([["read_file", { path: "src/load.ts" }]]);
		const { run, requests } = await review(
			{ planner: [read, fauxAssistantMessage("Nothing."), read, fauxAssistantMessage("Out of reads.")], prober: [] },
			{ lens: probingWith({}, { tools: 1 }), requireProbes: false },
		);
		const error = await run.then(
			() => undefined,
			(thrown: unknown) => thrown,
		);
		expect(textOf(requests[planner]![2]!.at(-1)!)).toContain("You finished without recording the attack plan");
		expect((error as ReviewError).code).toBe("lensFailed");
		const failed = (error as ReviewError).verdict!.notRun.find(({ name }) => name === "lens.trust-boundary")!;
		expect(failed.error).toBe("the planner recorded no attack plan");
	});

	// Issue #497: a planner reports a defect it finds by reading, so one no probe can reach is not lost.
	describe("a planner that reports what it reads", () => {
		const { probe: _, ...read } = finding("p1");
		const skip = [
			call("skip_attack", { attack: 1, reason: "no probe can run a workflow" }),
			fauxAssistantMessage("Reported 0 findings."),
		];

		it("counts the planner's finding the prober could not probe, and says on the lens's line it rests on no probe", async () => {
			const { run, requests } = await review({ planner: [call("report_finding", read), ...plan], prober: skip });
			const { verdict } = await run;
			expect(verdict.status).not.toBe("passed");
			expect(verdict.counted().map((each) => [each.ruleId, each.properties.verification?.verdict])).toEqual([
				["path-traversal", "confirmed"],
			]);
			expect(lastResults(requests[planner]![1]!)).toContain("recorded finding");
			const judged = systemPromptOf(requests["Melian adversarial verifier"]![0]!);
			expect(judged).not.toContain("rests on probe");
			const ran = record(verdict);
			expect(ran).toMatchObject({ status: "ran", level: "deep" });
			expect(ran.reason).toContain("1 of its findings rests on no probe");
		});

		it("counts each finding of the planner's that rests on no probe", async () => {
			const other = { ...read, rule: "melian/other-defect" };
			const { run } = await review({
				planner: [
					round([
						["report_finding", read],
						["report_finding", other],
					]),
					...plan,
				],
				prober: skip,
			});
			const { verdict } = await run;
			expect(verdict.counted()).toHaveLength(2);
			expect(record(verdict).reason).toMatch(/, and skipped attack 1; 2 of its findings rest on no probe$/);
		});

		it("says the planner's finding rests on no probe when its plan is empty", async () => {
			const { run, requests } = await review({
				planner: [call("report_finding", read), call("record_plan", { attacks: [] }), plan[1]!],
				prober: [],
			});
			const { verdict } = await run;
			expect(verdict.counted().map((each) => each.ruleId)).toEqual(["path-traversal"]);
			expect(record(verdict).reason).toMatch(
				/its planner found no attack to probe; 1 of its findings rests on no probe$/,
			);
			expect(requests[prober]).toEqual([]);
		});

		it("says the planner's finding rests on no probe when its budget ends before any plan", async () => {
			const { run, requests } = await review(
				{
					planner: [
						round([
							["report_finding", read],
							["read_file", { path: "src/load.ts" }],
							["read_file", { path: "src/load.ts" }],
						]),
						fauxAssistantMessage("Out of reads."),
					],
					prober: [],
				},
				{ lens: probingWith({}, { tools: 2 }) },
			);
			const { verdict } = await run;
			expect(verdict.counted().map((each) => each.ruleId)).toEqual(["path-traversal"]);
			expect(record(verdict).reason).toMatch(
				/its planner recorded no attack plan before its budget ended, so nothing was probed; 1 of its findings rests on no probe$/,
			);
			expect(requests[prober]).toEqual([]);
		});

		// The maintainer's ruling of 2026-12-05: under requireProbes, a planner whose budget ends before any plan fails
		// its level, and the findings it reported by reading are kept and shown on it.
		it("fails the level when probes are required and the planner's budget ends before any plan, keeping its findings", async () => {
			const gaps: unknown[] = [];
			const { run, requests } = await review(
				{
					planner: [
						round([
							["report_finding", read],
							["read_file", { path: "src/load.ts" }],
							["read_file", { path: "src/load.ts" }],
						]),
						fauxAssistantMessage("Out of reads."),
					],
					prober: [],
				},
				{ lens: probingWith({}, { tools: 2 }), requireProbes: true, probeGap: (gap) => gaps.push(gap) },
			);
			const { verdict } = await run;
			const failed = record(verdict);
			expect([failed.status, failed.level, failed.reason?.split("; ")[0]]).toEqual([
				"failed",
				"deep",
				"probes are required, and the deep level ran no probe",
			]);
			expect(failed.reason).toContain("1 of its findings rests on no probe");
			expect(gaps).toEqual([{ check: "lens.trust-boundary", level: "deep", cause: "no-plan" }]);
			expect(failed.reason).toContain("its planner recorded no attack plan before its budget ended");
			expect(verdict.counted().map((each) => each.ruleId)).toEqual(["path-traversal"]);
			expect(verdict.render()).toContain("path-traversal");
			expect(requests[prober]).toEqual([]);
		});

		it("counts only the planner's findings no probe backs when the prober backs one of two", async () => {
			const other = { ...read, rule: "melian/other-defect" };
			const { run } = await review({
				planner: [
					round([
						["report_finding", read],
						["report_finding", other],
					]),
					...plan,
				],
				prober: probing(failing),
			});
			const { verdict } = await run.catch((error: ReviewError) => ({ verdict: error.verdict! }));
			expect(verdict.counted()).toHaveLength(2);
			expect(record(verdict).reason).toMatch(/; 1 of its findings rests on no probe$/);
		});

		it("keeps the planner's finding when the prober's budget ends", async () => {
			const { run } = await review(
				{
					planner: [
						round([
							["report_finding", read],
							["record_plan", { attacks: [attack] }],
						]),
						plan[1]!,
					],
					prober: [
						fauxAssistantMessage(
							[1, 2, 3].map(() => fauxToolCall("run_probe", { attack: 1, script: passing })),
							{ stopReason: "toolUse" },
						),
						fauxAssistantMessage("Done."),
					],
				},
				{ lens: probingWith({}, { tools: 2 }) },
			);
			const { verdict } = await run.catch((error: ReviewError) => ({ verdict: error.verdict! }));
			expect(record(verdict)).toMatchObject({ budgetEnded: { budget: "tools", limit: 2 } });
			expect(verdict.counted().map((each) => each.ruleId)).toEqual(["path-traversal"]);
			expect(record(verdict).reason).toContain("1 of its findings rests on no probe");
		});

		it("attaches the prober's failing probe to the planner's finding of the same ID, which stays one finding", async () => {
			const { run, requests } = await review({
				planner: [call("report_finding", read), ...plan],
				prober: probing(failing),
			});
			const { verdict } = await run.catch((error: ReviewError) => ({ verdict: error.verdict! }));
			expect(verdict.counted().map((each) => [each.ruleId, each.properties.verification?.verdict])).toEqual([
				["path-traversal", "confirmed"],
			]);
			expect(systemPromptOf(requests["Melian adversarial verifier"]![0]!)).toContain("Claim c1 rests on probe p");
			expect(record(verdict).reason).not.toContain("on no probe");
		});

		// The prober's turns when it reports the planner's finding ID on its failing probe, with `changes` to the report.
		const restating = (changes: Record<string, unknown>): ScriptedReply[] => [
			call("run_probe", { attack: 1, script: failing }),
			(messages) => {
				const id = /probe (p[0-9]+)/.exec(lastResults(messages))?.[1] ?? "p0";
				return call("report_finding", { ...finding(id), ...changes });
			},
			fauxAssistantMessage("Reported 1 finding."),
		];
		const probed = "the probe read fixture/leak.txt through load";

		// Both reports of one finding stand, and the stricter speaks; at a tie the prober does, by the maintainer's rulings
		// of 2026-12-05 on issue #713.
		const bothRuns = [
			{ check: "lens.trust-boundary", version: expect.stringMatching(/@deep$/) },
			{ check: "lens.trust-boundary", version: expect.stringMatching(/@deep@planner$/) },
		];
		it.each([
			["P1", "P2", "the planner's", read.failureScenario],
			["P1", "P1", "the prober's", probed],
		])(
			"keeps both reports when the prober reports the planner's %s finding at %s, and %s speaks",
			async (planned, reported, _, scenario) => {
				const { run, requests } = await review({
					planner: [call("report_finding", { ...read, severity: planned }), ...plan],
					prober: restating({ severity: reported, failureScenario: probed }),
				});
				const { verdict } = await run.catch((error: ReviewError) => ({ verdict: error.verdict! }));
				expect(
					verdict
						.counted()
						.map((each) => [
							each.properties.severity,
							each.properties.failureScenario,
							each.properties.reportedBy,
						]),
				).toEqual([[planned, scenario, bothRuns]]);
				expect(systemPromptOf(requests["Melian adversarial verifier"]![0]!)).toMatch(
					/Claim c[12] rests on probe p/,
				);
				expect(record(verdict).reason).not.toContain("on no probe");
				const reply = lastResults(requests[prober]![2]!);
				expect(reply).toContain("recorded finding");
				expect(reply).not.toContain("the planner");
			},
		);

		it("keeps the planner's stricter report beside the prober's, which the prober corrects", async () => {
			let probe = "p0";
			const { run, changeset, requests } = await review({
				planner: [call("report_finding", { ...read, severity: "P0" }), ...plan],
				prober: [
					call("run_probe", { attack: 1, script: failing }),
					(messages) => {
						probe = /probe (p[0-9]+)/.exec(lastResults(messages))?.[1] ?? "p0";
						return call("report_finding", { ...finding(probe), severity: "P1", failureScenario: probed });
					},
					() =>
						call("report_finding", {
							...finding(probe),
							severity: "P2",
							failureScenario: probed,
							corrects: true,
						}),
					fauxAssistantMessage("Reported 1 finding."),
				],
			});
			const { verdict } = await run.catch((error: ReviewError) => ({ verdict: error.verdict! }));
			expect(
				verdict
					.counted()
					.map((each) => [each.properties.severity, each.properties.failureScenario, each.properties.reportedBy]),
			).toEqual([["P0", read.failureScenario, bothRuns]]);
			expect(lastResults(requests[prober]![3]!)).toContain("recorded finding");
			expect(lastResults(requests[prober]![3]!)).not.toContain("the planner");
			const reviewer = harness!.harness;
			const owner = (await reviewer.root(backgroundContext)).id;
			const [item] = Object.values((await reviewer.snapshot(FindingsDocument, owner, backgroundContext))!.items);
			const sightings = item!.sightings[Revision.key(changeset.revision)]!;
			expect(
				Object.entries(sightings)
					.map(([producer, sighting]) => [producer.endsWith("@planner"), sighting.properties.severity])
					.sort(),
			).toEqual([
				[false, "P2"],
				[true, "P0"],
			]);
		});

		it("lets the prober's stricter report of the planner's finding speak, and keeps both", async () => {
			const { run, requests } = await review({
				planner: [call("report_finding", { ...read, severity: "P2" }), ...plan],
				prober: restating({ severity: "P1", failureScenario: probed }),
			});
			const { verdict } = await run.catch((error: ReviewError) => ({ verdict: error.verdict! }));
			expect(
				verdict
					.counted()
					.map((each) => [each.properties.severity, each.properties.failureScenario, each.properties.reportedBy]),
			).toEqual([["P1", probed, bothRuns]]);
			expect(systemPromptOf(requests["Melian adversarial verifier"]![0]!)).toContain("Claim c1 rests on probe p");
			const reply = lastResults(requests[prober]![2]!);
			expect(reply).not.toContain("the planner");
			expect(reply).not.toContain("your earlier finding");
		});

		// Line 2 is unchanged and line 3 changed, so a cause at line 2 alone predates the change and one at line 3 affects it.
		const preExisting = { line: 2, evidence: [{ file: "src/load.ts", line: 2, role: "cause" }] };
		const affecting = {
			line: 2,
			evidence: [
				{ file: "src/load.ts", line: 2, role: "cause" },
				{ file: "src/load.ts", line: 3, role: "cause" },
			],
		};

		it("keeps the planner's stricter pre-existing report beside the prober's, which shows the change affects it", async () => {
			const { run, requests } = await review({
				planner: [call("report_finding", { ...read, ...preExisting, severity: "P1" }), ...plan],
				prober: restating({ ...affecting, severity: "P2", failureScenario: probed }),
			});
			const { verdict } = await run.catch((error: ReviewError) => ({ verdict: error.verdict! }));
			expect(
				verdict
					.counted()
					.map((each) => [each.properties.severity, each.properties.cause, each.properties.failureScenario]),
			).toEqual([["P1", "affected", read.failureScenario]]);
			const reply = lastResults(requests[prober]![2]!);
			expect(reply).toContain("as affected");
			expect(reply).not.toContain("the planner");
		});

		it("lets the prober's stricter pre-existing report speak beside the planner's, which shows the change affects it", async () => {
			const { run, requests } = await review({
				planner: [call("report_finding", { ...read, ...affecting, severity: "P2" }), ...plan],
				prober: restating({ ...preExisting, severity: "P1", failureScenario: probed }),
			});
			const { verdict } = await run.catch((error: ReviewError) => ({ verdict: error.verdict! }));
			expect(
				verdict
					.counted()
					.map((each) => [each.properties.severity, each.properties.cause, each.properties.failureScenario]),
			).toEqual([["P1", "affected", probed]]);
			const reply = lastResults(requests[prober]![2]!);
			expect(reply).not.toContain("the planner");
		});

		// A changed file of its own, so the prober can blame a hunk the planner did not.
		const withCaller = () => {
			rmSync(repo, { recursive: true, force: true });
			repo = baseAndHead(
				{ ...baseFiles, "src/caller.ts": "export const root = 1;\n" },
				{ ...headFiles, "src/caller.ts": "export const root = 2;\n" },
			);
		};
		const byCaller = {
			line: 2,
			evidence: [
				{ file: "src/load.ts", line: 2, role: "cause" },
				{ file: "src/caller.ts", line: 1, role: "cause" },
			],
		};
		// The one finding's stored record: the files its proof names, and the record itself.
		const stored = async () => {
			const reviewer = harness!.harness;
			const owner = (await reviewer.root(backgroundContext)).id;
			const items = (await reviewer.snapshot(FindingsDocument, owner, backgroundContext))!.items;
			const [id, item] = Object.entries(items)[0]!;
			return { id, owner, item, files: (item.lifecycle.proof ?? []).map((hunk) => hunk.file) };
		};

		it("adds the prober's proving hunks to the finding's proof when the planner's stricter report speaks", async () => {
			withCaller();
			const { run, changeset } = await review({
				planner: [call("report_finding", { ...read, ...affecting, severity: "P1" }), ...plan],
				prober: restating({ ...byCaller, severity: "P2", failureScenario: probed }),
			});
			const { verdict } = await run.catch((error: ReviewError) => ({ verdict: error.verdict! }));
			expect(verdict.counted().map((each) => [each.properties.severity, each.properties.cause])).toEqual([
				["P1", "affected"],
			]);
			const { id, owner, item, files } = await stored();
			expect(files).toEqual(["src/caller.ts", "src/load.ts"]);
			// Dismissed now, the finding reopens when only the prober's cause changes, though the planner's still stands.
			const at = Revision.key(changeset.revision);
			const sighting = Object.values(item.sightings[at]!)[0]!;
			const load = item.lifecycle.proof!.find((hunk) => hunk.file === "src/load.ts")!;
			const reviewer = harness!.harness;
			const root = await reviewer.root(backgroundContext);
			await root.commit(async (tx) => {
				await dismissFinding(
					tx,
					owner,
					id,
					{ by: "reviewer", reason: "the caller bounds the path", at: "now", kind: "false-positive" as const },
					at,
				);
				await upsertFinding(
					tx,
					owner,
					Finding.from({ ...sighting, properties: { ...sighting.properties, status: "new" } }),
					"next",
					[load, { file: "src/caller.ts", hash: "changed" }],
				);
			}, backgroundContext);
			expect((await stored()).item.lifecycle.status).toBe("new");
		});

		it.each([
			["pre-existing", preExisting, ["src/load.ts"]],
			["introduced", {}, []],
		] as const)("adds nothing to the planner's proof from the prober's %s report beside it", async (_, at, files) => {
			withCaller();
			const planned = "line" in at ? { ...affecting, severity: "P1" } : { severity: "P1" };
			const { run } = await review({
				planner: [call("report_finding", { ...read, ...planned }), ...plan],
				prober: restating({ ...at, severity: "P2", failureScenario: probed }),
			});
			const { verdict } = await run.catch((error: ReviewError) => ({ verdict: error.verdict! }));
			expect(verdict.counted().map((each) => each.properties.severity)).toEqual(["P1"]);
			expect((await stored()).files).toEqual(files);
		});

		// The planner reports one finding and the prober another, so the two share the run's findings budget.
		const split = (findings: number) =>
			review(
				{
					planner: [call("report_finding", read), ...plan],
					prober: restating({ rule: "melian/other-defect", failureScenario: probed }),
				},
				{ lens: probingWith({}, { findings }) },
			);

		it("refuses the prober's finding one past the budget the planner's finding shares", async () => {
			const { run, requests } = await split(1);
			const { verdict } = await run.catch((error: ReviewError) => ({ verdict: error.verdict! }));
			expect(lastResults(requests[prober]![2]!)).toContain("budget reached: this lens may report 1 findings");
			expect(verdict.counted().map((each) => each.ruleId)).toEqual(["path-traversal"]);
		});

		it("accepts the prober's finding at the budget the planner's finding shares", async () => {
			const { run, requests } = await split(2);
			const { verdict } = await run.catch((error: ReviewError) => ({ verdict: error.verdict! }));
			expect(lastResults(requests[prober]![2]!)).toContain("recorded finding");
			expect(
				verdict
					.counted()
					.map((each) => each.ruleId)
					.sort(),
			).toEqual(["melian/other-defect:trust-boundary", "path-traversal"]);
		});

		it("lets the prober restate the planner's finding once the budget it shares is spent", async () => {
			const { run, requests } = await review(
				{
					planner: [call("report_finding", read), ...plan],
					prober: restating({ severity: "P2", failureScenario: probed }),
				},
				{ lens: probingWith({}, { findings: 1 }) },
			);
			const { verdict } = await run.catch((error: ReviewError) => ({ verdict: error.verdict! }));
			expect(lastResults(requests[prober]![2]!)).toContain("recorded finding");
			expect(lastResults(requests[prober]![2]!)).not.toContain("budget reached");
			expect(
				verdict.counted().map((each) => [each.ruleId, each.properties.severity, each.properties.reportedBy]),
			).toEqual([["path-traversal", "P1", bothRuns]]);
		});

		it("lets the prober correct its own report of a finding to a lower severity", async () => {
			let probe = "p0";
			const { run, requests } = await review({
				planner: plan,
				prober: [
					call("run_probe", { attack: 1, script: failing }),
					(messages) => {
						probe = /probe (p[0-9]+)/.exec(lastResults(messages))?.[1] ?? "p0";
						return call("report_finding", finding(probe));
					},
					() =>
						call("report_finding", {
							...finding(probe),
							severity: "P2",
							corrects: true,
							explanation: { ...finding(probe).explanation, what: "load reads a path outside fixture" },
						}),
					fauxAssistantMessage("Reported 1 finding."),
				],
			});
			const { verdict } = await run.catch((error: ReviewError) => ({ verdict: error.verdict! }));
			expect(verdict.counted().map((each) => each.properties.severity)).toEqual(["P2"]);
			const reply = lastResults(requests[prober]![3]!);
			expect(reply).toContain("This replaced your earlier finding");
			expect(reply).not.toContain("the planner");
		});

		it("still refuses a planner's refutation", async () => {
			const { run, requests } = await review({
				planner: [call("report_finding", { ...read, refuted: "0123456789abcdef" }), ...plan],
				prober: skip,
			});
			await run.catch((error: ReviewError) => ({ verdict: error.verdict! }));
			expect(lastResults(requests[planner]![1]!)).toContain("the planner refutes no finding");
		});
	});

	it("runs a level that cannot probe here without probes, as it ran before, and says why", async () => {
		const { run, requests } = await withoutProbes({
			writer: { trusted: false, detail: "octocat has read permission" },
		});
		const ran = record((await run).verdict);
		expect(ran).toMatchObject({ status: "ran", level: "deep" });
		expect(ran.reason).toContain("deep ran without probes, which cannot run here: octocat has read permission");
		expect(requests[reviewer]).toHaveLength(1);
		expect(systemPromptOf(requests[reviewer]![0]!)).not.toContain(planner);
		expect(requests[planner]).toEqual([]);
	});

	it("asks a verified level that runs without probes to report suspicions, as a level with no probe does", async () => {
		const { run, requests } = await withoutProbes({
			writer: { trusted: false, detail: "octocat has read permission" },
		});
		expect(record((await run).verdict)).toMatchObject({ status: "ran", level: "deep" });
		expect(systemPromptOf(requests[reviewer]![0]!)).toContain("Report a suspicion too:");
	});

	it("runs the prober on its own tier, model and time limit, and the planner on the level's", {
		tags: ["macos"],
	}, async () => {
		const fake = createFakeModels({ models: [{ id: "planning" }, { id: "probing" }] });
		const seen: { role: string; model: string }[] = [];
		const on =
			(role: string, reply: ScriptedReply): ScriptedReply =>
			(messages, model) => {
				seen.push({ role, model });
				return typeof reply === "function" ? reply(messages, model) : reply;
			};
		const { run, requests, changeset } = await review(
			{
				planner: plan.map((reply) => on("planner", reply)),
				prober: [
					on("prober", call("run_probe", { attack: 1, script: "setInterval(() => {}, 1000);\n" })),
					on("prober", call("skip_attack", { attack: 1, reason: "it needs more time than a probe has" })),
					on("prober", fauxAssistantMessage("Reported 0 findings.")),
				],
			},
			{
				fake,
				lens: probingWith({ prober: "light", timeout: 300 }),
				config: {
					models: {
						heavy: { model: `${fake.ref("planning").provider}/planning` },
						light: { model: `${fake.ref("probing").provider}/probing` },
					},
				},
			},
		);
		const { verdict } = await run;
		expect([...new Set(seen.map(({ role, model }) => `${role} ${model}`))]).toEqual([
			"planner planning",
			"prober probing",
		]);
		expect(lastResults(requests[prober]![1]!)).toMatch(
			/probe p[0-9]+ timed out after 0\.3 seconds, which shows nothing/,
		);
		expect(record(verdict)).toMatchObject({ status: "ran", level: "deep" });
		// The prober's time limit reaches the telemetry; the verifier's stage carries no role.
		const telemetry = await TelemetryReader.open(storage).read(Revision.key(changeset.revision));
		const roles = telemetry.stages.filter((stage) => stage.name === "melian.lens").map((stage) => stage.role);
		expect(roles).toEqual(["planner", "prober"]);
		expect(telemetry.stages.find((stage) => stage.role === "prober")!.probes).toMatchObject({ count: 1, limit: 300 });
	});

	it("runs a prober on its level's tier on the lens's own route, as its planner runs", async () => {
		const fake = createFakeModels({ models: [{ id: "tiered" }, { id: "routed" }] });
		const seen: string[] = [];
		const on =
			(role: string, reply: ScriptedReply): ScriptedReply =>
			(messages, model) => {
				seen.push(`${role} ${model}`);
				return typeof reply === "function" ? reply(messages, model) : reply;
			};
		const { run } = await review(
			{
				planner: plan.map((reply) => on("planner", reply)),
				prober: [
					on("prober", fauxAssistantMessage("Reported 0 findings.")),
					on("prober", call("skip_attack", { attack: 1, reason: "r" })),
					on("prober", fauxAssistantMessage("Skipped it.")),
				],
			},
			{
				fake,
				config: {
					models: { heavy: { model: `${fake.ref("tiered").provider}/tiered` } },
					lenses: {
						"trust-boundary": {
							level: { floor: "deep" },
							route: { model: `${fake.ref("routed").provider}/routed` },
						},
					},
				},
			},
		);
		await run;
		expect([...new Set(seen)]).toEqual(["planner routed", "prober routed"]);
	});

	it("runs without probes when its prober's tier reaches no model, naming the tier", async () => {
		const { run } = await withoutProbes({ lens: probingWith({ prober: "light" }) });
		expect(record((await run).verdict).reason).toContain(
			"deep ran without probes, since its prober runs on light, and",
		);
	});

	it.each([
		["no writer", undefined, undefined, "the host did not say whose head this is"],
		[
			"a writer under a base policy that trusts no writer",
			"trust:\n  writers: false\n",
			{ trusted: true, by: "writer" } as const,
			"trust.writers is false in the repository's policy",
		],
	] as const)("runs no probe for %s", async (_, policy, writer, reason) => {
		if (policy !== undefined) withBasePolicy(policy);
		const { run } = await withoutProbes({ writer });
		expect(record((await run).verdict).reason).toContain(`deep ran without probes, which cannot run here: ${reason}`);
	});

	it("reads probe trust from the policy revision the host names, not the merge base, once the base branch moves", async () => {
		// The base branch moves past the merge base and stops trusting writers; the host names its new tip as the policy.
		gitIn(repo, "checkout", "main");
		writeFiles(repo, {
			"melian.yaml":
				"tiers:\n  full: [lens.trust-boundary]\nlenses:\n  trust-boundary:\n    level: { floor: deep }\ntrust:\n  writers: false\n",
		});
		gitIn(repo, "add", "-A");
		gitIn(repo, "commit", "-m", "trust no writer");
		const tip = gitIn(repo, "rev-parse", "HEAD");
		gitIn(repo, "checkout", "feature");
		const { run } = await withoutProbes({
			writer: { trusted: true, by: "writer" },
			policy: { kind: "revision", commit: tip },
		});
		expect(record((await run).verdict).reason).toContain(
			"deep ran without probes, which cannot run here: trust.writers is false in the repository's policy",
		);
	});

	it("probes a writer's head under a policy that trusts writers", async () => {
		const { run } = await review(
			{ planner: plan, prober: probing(failing) },
			{ writer: { trusted: true, by: "writer" } },
		);
		expect((await run).verdict.counted()).toHaveLength(1);
	});

	it("reads probe trust from the revision the host names, though the range's base has moved past it", async () => {
		const deep = "tiers:\n  full: [lens.trust-boundary]\nlenses:\n  trust-boundary:\n    level: { floor: deep }\n";
		withBasePolicy(`${deep}trust:\n  writers: true\n`);
		const named = gitIn(repo, "rev-parse", "main");
		gitIn(repo, "checkout", "--quiet", "main");
		writeFiles(repo, { "melian.yaml": `${deep}trust:\n  writers: false\n` });
		gitIn(repo, "commit", "--quiet", "--all", "-m", "trust no writer");
		gitIn(repo, "checkout", "--quiet", "feature");
		const { run } = await review(
			{ planner: plan, prober: probing(failing) },
			{ writer: { trusted: true, by: "writer" }, policy: { kind: "revision", commit: named } },
		);
		expect((await run).verdict.counted()).toHaveLength(1);
	});

	it("runs a level without probes when the head itself refuses them, as one past its tree limits does", async () => {
		const limits = headTreeLimits as { entries: number };
		const entries = limits.entries;
		limits.entries = 1;
		onTestFinished(() => {
			limits.entries = entries;
		});
		const { run } = await withoutProbes({});
		expect(record((await run).verdict).reason).toContain(
			"deep ran without probes, which cannot run here: the head refuses probes: the head holds more than 1 entries",
		);
	});

	it("runs a level without probes when the base policy's probe.read leads out of the checkout", async () => {
		withBasePolicy("probe:\n  read: [outside]\n");
		symlinkSync(tmpdir(), join(repo, "outside"));
		const { run } = await withoutProbes({});
		expect(record((await run).verdict).reason).toContain(
			"deep ran without probes, which cannot run here: the head refuses probes: probe.read may name only a relative path inside the checkout, not outside",
		);
	});

	it("reads its probe settings where the range's base is now, not where the change left it", async () => {
		gitIn(repo, "checkout", "--quiet", "main");
		writeFileSync(join(repo, "melian.yaml"), "probe:\n  read: [outside]\n");
		gitIn(repo, "add", "melian.yaml");
		gitIn(repo, "commit", "--quiet", "-m", "probe settings");
		gitIn(repo, "checkout", "--quiet", "feature");
		symlinkSync(tmpdir(), join(repo, "outside"));
		const { run } = await withoutProbes({});
		expect(record((await run).verdict).reason).toContain("not outside");
	});

	it("counts every entry of the head's tree toward its limit, a gitlink as well as a file", async () => {
		// Two gitlinks beside the head's three files: within a limit of four files, past one of four entries.
		const commit = gitIn(repo, "rev-parse", "HEAD");
		for (const path of ["vendor/a", "vendor/b"])
			gitIn(repo, "update-index", "--add", "--cacheinfo", `160000,${commit},${path}`);
		gitIn(repo, "commit", "-m", "two gitlinks");
		const limits = headTreeLimits as { entries: number };
		const entries = limits.entries;
		limits.entries = 4;
		onTestFinished(() => {
			limits.entries = entries;
		});
		const { run } = await withoutProbes({});
		expect(record((await run).verdict).reason).toContain(
			"deep ran without probes, which cannot run here: the head refuses probes: the head holds more than 4 entries",
		);
	});

	it("runs no probe where the sandbox cannot run, with the sandbox's reason", async () => {
		const { run } = await withoutProbes({
			sandbox: { ...unconfinedSandbox(), unavailable: () => "no seatbelt here" },
		});
		expect(record((await run).verdict).reason).toContain(
			"deep ran without probes, which cannot run here: no seatbelt here",
		);
	});

	it("lets triage choose a level that cannot probe here, which runs without probes", async () => {
		const decider = new RecordedDecider(
			{ triage: { version: "1", answers: { "trust-boundary": { distribution: { deep: 1 } } } } },
			{ name: "recorded" },
		);
		const { run, requests } = await withoutProbes({
			writer: { trusted: false, detail: "octocat has read permission" },
			decider,
			config: { lenses: {} },
		});
		const ran = record((await run).verdict);
		expect(ran).toMatchObject({ status: "ran", level: "deep" });
		expect(ran.reason).toContain("deep ran without probes, which cannot run here: octocat has read permission");
		expect(requests[reviewer]).toHaveLength(1);
	});

	it("runs without probes when the plan refuses its prober's tier, and asks it nothing there", async () => {
		const fake = createFakeModels();
		const { run, requests } = await withoutProbes({
			fake,
			lens: probingWith({ prober: "medium" }),
			config: {
				models: {
					heavy: { model: `${fake.ref().provider}/${fake.ref().modelId}` },
					medium: { accept: ["nowhere/model"], unavailable: "fail" },
				},
			},
			plan: async (config, lenses, fake) => {
				const { catalog, credentials } = await planInputs(fake.review);
				return ReviewPlan.resolve({
					config,
					routes: { committed: config.models, overridden: {}, lensTiers: {}, retiered: {} },
					catalog,
					credentials,
					lenses,
					checks: ["lens.trust-boundary"],
				});
			},
		});
		const ran = record((await run).verdict);
		expect(ran).toMatchObject({ status: "ran", level: "deep" });
		expect(ran.reason).toMatch(/deep ran without probes, since the plan refuses its prober's tier, medium: /);
		expect(requests[planner]).toEqual([]);
	});

	it("unlocks the prober's providers with the planner's, on a first review and on a repeat that probes again", async () => {
		const fake = createFakeModels({ models: [{ id: "planning" }] });
		const other = createFakeModels({ provider: "probing", models: [{ id: "probing" }] }, fake.review);
		const unlocked: string[][] = [];
		const options = {
			fake,
			lens: probingWith({ prober: "light" }),
			config: {
				models: {
					heavy: { model: `${fake.ref("planning").provider}/planning` },
					light: { model: `${other.ref("probing").provider}/probing` },
				},
			},
			unlockModels: async (providers: readonly string[]) => {
				unlocked.push([...providers]);
			},
		};
		const empty = [call("record_plan", { attacks: [] }), plan[1]!];
		const first = await review({ planner: [...empty, ...empty], prober: [] }, options);
		await first.run;
		expect(unlocked.flat()).toContain("probing");
		unlocked.length = 0;
		const again = await review({ planner: [...empty, ...empty], prober: [] }, { ...options, ...anotherWriter });
		await again.run;
		expect(again.requests[planner]).toHaveLength(2);
		expect(unlocked.flat()).toContain("probing");
	});

	it("names the probing run's providers while it waits on its planner", async () => {
		const fake = createFakeModels({ models: [{ id: "planning" }] });
		const other = createFakeModels({ provider: "probing", models: [{ id: "probing" }] }, fake.review);
		let release: () => void = () => {};
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		let asked: () => void = () => {};
		const reached = new Promise<void>((resolve) => {
			asked = resolve;
		});
		const { run } = await review(
			{
				planner: [
					async () => {
						asked();
						await held;
						return call("record_plan", { attacks: [] });
					},
					plan[1]!,
				],
				prober: [],
			},
			{
				fake,
				lens: probingWith({ prober: "light" }),
				config: {
					models: {
						heavy: { model: `${fake.ref("planning").provider}/planning` },
						light: { model: `${other.ref("probing").provider}/probing` },
					},
				},
			},
		);
		await reached;
		expect(await harness!.resumedProviders()).toEqual([fake.ref("planning").provider, "probing"]);
		release();
		await run;
	});

	it("refuses each report a role may not make, and an attack or files the plan and the limits do not allow", async () => {
		const injection = {
			...finding("p1"),
			rule: "melian/injection-attempt",
			line: 1,
			evidence: [{ file: "src/load.ts", line: 1, role: "cause" }],
		};
		const { probe: _, ...unprobed } = finding("p1");
		const { run, requests } = await review({
			planner: [
				call("report_finding", unprobed),
				(() => {
					const { probe: __, ...plain } = injection;
					return call("report_finding", plain);
				})(),
				call("read_diff", { paths: ["src/load.ts"] }),
				...plan,
			],
			prober: [
				call("report_finding", unprobed),
				call("report_finding", finding("p999")),
				call("record_plan", { attacks: [] }),
				call("run_probe", { attack: 2, script: passing }),
				call("skip_attack", { attack: 2, reason: "none" }),
				call("run_probe", {
					attack: 1,
					script: passing,
					files: [
						{ path: "a", text: "a".repeat(65_536) },
						{ path: "b", text: "b".repeat(65_537) },
					],
				}),
				call("run_probe", {
					attack: 1,
					script:
						'import { readFileSync } from "node:fs";\nconsole.log(readFileSync(new URL("./b", import.meta.url), "utf8").length);\n',
					files: [
						{ path: "a", text: "a".repeat(65_536) },
						{ path: "b", text: "b".repeat(65_536) },
					],
				}),
				call("read_diff", { paths: ["src/load.ts"] }),
				fauxAssistantMessage("Reported 0 findings."),
			],
		});
		const { verdict } = await run;
		const planned = requests[planner]!;
		expect(lastResults(planned[1]!)).toContain("recorded finding");
		expect(lastResults(planned[2]!)).toContain("recorded finding");
		// The planner reads the change it plans attacks on; the prober runs the plan and reads no diff.
		expect(lastResults(planned[3]!)).toContain("src/load.ts (modified)");
		const probed = requests[prober]!.map(lastResults);
		expect(probed[1]).toContain("a finding of a probing level needs the probe that shows it");
		expect(probed[2]).toContain("no probe p999 ran in this conversation");
		expect(probed[3]).toContain("Tool record_plan is not");
		expect(probed[4]).toContain("attack 2 is not in the plan, which has 1");
		expect(probed[5]).toContain("attack 2 is not in the plan, which has 1");
		expect(probed[6]).toContain("a probe's files hold at most 131072 bytes; these hold 131073");
		expect(probed[7]).toMatch(/probe p[0-9]+ passed: it exited 0, so it showed no defect/);
		expect(probed[7]).toContain("65536");
		expect(probed[8]).toContain("Tool read_diff is not");
		expect(
			verdict
				.counted()
				.map((each) => each.ruleId)
				.sort(),
		).toEqual(["melian/injection-attempt", "path-traversal"]);
	});

	it("refuses a probe from a lens at a level that does not probe", async () => {
		const careful = "You are the trust-boundary reviewer";
		const { run, requests } = await review(
			{
				planner: [],
				prober: [],
				others: [
					{ match: careful, replies: [call("report_finding", finding("p1")), fauxAssistantMessage("Done.")] },
				],
			},
			{ config: { lenses: {} } },
		);
		await run;
		expect(lastResults(requests[careful]![1]!)).toContain("probe is only for the prober of a level that runs probes");
	});

	it("ends a prober whose probes spend the tools budget, as reads do", async () => {
		const { run, requests } = await review(
			{
				planner: plan,
				prober: [
					fauxAssistantMessage(
						[1, 2, 3].map(() => fauxToolCall("run_probe", { attack: 1, script: passing })),
						{ stopReason: "toolUse" },
					),
					fauxAssistantMessage("Done."),
				],
			},
			{ lens: probingWith({}, { tools: 2 }) },
		);
		const ended = record((await run).verdict);
		expect(lastResults(requests[prober]![1]!)).toContain("[not run: this lens may make 2 tool calls");
		expect(ended).toMatchObject({ status: "ran", budgetEnded: { budget: "tools", limit: 2 } });
	});

	it("counts a prober its tools budget stopped before an attack, and names that attack on the lens's line", async () => {
		const { run } = await review(
			{
				planner: [call("record_plan", { attacks: [attack, attack] }), fauxAssistantMessage("Planned 2 attacks.")],
				prober: [
					fauxAssistantMessage(
						[1, 2].map((each) => fauxToolCall("run_probe", { attack: each, script: passing })),
						{ stopReason: "toolUse" },
					),
					fauxAssistantMessage("Done."),
				],
			},
			{ lens: probingWith({}, { tools: 1 }) },
		);
		const { verdict } = await run;
		expect(record(verdict)).toMatchObject({
			status: "ran",
			budgetEnded: { budget: "tools", limit: 1 },
			unreached: [2],
		});
		expect(verdict.render()).toMatch(
			/ {2}lens\.trust-boundary {2}deep, stopped short: its tool call budget of 1 ran out after 1 tool call and [0-9,]+ tokens; its prober left attack 2 with no probe that showed anything, nor a skip\n/,
		);
	});

	it("ends a lens whose prober, reminded with budget left, leaves an attack open after the planner's budget ended", async () => {
		const { run, requests } = await review(
			{
				planner: [
					round([
						["record_plan", { attacks: [attack] }],
						["read_file", { path: "src/load.ts" }],
						["read_file", { path: "src/load.ts" }],
					]),
					fauxAssistantMessage("Planned 1 attack."),
				],
				prober: [fauxAssistantMessage("Done."), fauxAssistantMessage("Still done.")],
			},
			{ lens: probingWith({}, { tools: 1 }) },
		);
		const ended = record((await run).verdict);
		expect(requests[prober]).toHaveLength(2);
		expect(ended).toMatchObject({ status: "ended", budgetEnded: { budget: "tools", limit: 1 } });
		expect(ended.reason).toContain("its prober left attack 1 with no probe that showed anything, nor a skip");
	});

	it("ends a lens whose prober, reminded with budget left, leaves an attack open after the findings budget ran out", async () => {
		const { run, requests } = await review(
			{
				planner: [call("record_plan", { attacks: [attack, attack] }), plan[1]!],
				prober: [
					call("run_probe", { attack: 1, script: failing }),
					(messages) =>
						call("report_finding", finding(/probe (p[0-9]+)/.exec(lastResults(messages))?.[1] ?? "p0")),
					fauxAssistantMessage("Reported 1 finding."),
					fauxAssistantMessage("Still 1 finding."),
				],
			},
			{ lens: probingWith({}, { findings: 1 }) },
		);
		const ended = record((await run).verdict);
		expect(requests[prober]).toHaveLength(4);
		expect(ended).toMatchObject({ status: "ended" });
		expect(ended).not.toHaveProperty("budgetEnded");
		expect(ended.reason).toContain("its findings budget of 1 ran out");
		expect(ended.reason).toContain("its prober left attack 2 with no probe that showed anything, nor a skip");
	});

	it("ends a prober whose tools budget ended after a probe that failed, which it left unanswered", async () => {
		const { run } = await review(
			{
				planner: plan,
				prober: [
					fauxAssistantMessage(
						[1, 2, 3].map(() => fauxToolCall("run_probe", { attack: 1, script: failing })),
						{ stopReason: "toolUse" },
					),
					fauxAssistantMessage("Done."),
				],
			},
			{ lens: probingWith({}, { tools: 2 }) },
		);
		const { verdict } = await run;
		const ended = record(verdict);
		expect(ended).toMatchObject({ status: "ended", budgetEnded: { budget: "tools", limit: 2 } });
		expect(ended.reason).toMatch(/its prober left probe p[0-9]+ of attack 1 unanswered: it failed/);
		expect(verdict.status).toBe("not-reviewed");
	});

	it("caps a prober that reports past the findings budget", async () => {
		let probe = "p0";
		const { run, requests } = await review(
			{
				planner: plan,
				prober: [
					call("run_probe", { attack: 1, script: failing }),
					(messages) => {
						probe = /probe (p[0-9]+)/.exec(lastResults(messages))?.[1] ?? "p0";
						return call("report_finding", finding(probe));
					},
					() =>
						call("report_finding", {
							...finding(probe),
							line: 2,
							evidence: [{ file: "src/load.ts", line: 2, role: "cause" }],
						}),
					fauxAssistantMessage("Reported 1 finding."),
				],
			},
			{ lens: probingWith({}, { findings: 1 }) },
		);
		const ended = record((await run).verdict);
		expect(lastResults(requests[prober]![3]!)).toContain("budget reached: this lens may report 1 findings");
		expect(ended.status).toBe("ran");
		expect(ended.reason).toContain("its findings budget of 1 ran out");
	});

	it("gives the prober its lens file's text as the base holds it, never the head's edit", async () => {
		rmSync(repo, { recursive: true, force: true });
		const lensFile = (section: string) =>
			`---\nname: trust-boundary\nextends: trust-boundary\nprober: ${JSON.stringify(section)}\n---\nProbe it.\n`;
		repo = baseAndHead(
			{ ...baseFiles, ".melian/lenses/trust-boundary/LENS.md": lensFile("Run the base's way.") },
			{ ...headFiles, ".melian/lenses/trust-boundary/LENS.md": lensFile("Run the head's way.") },
		);
		const { run, requests } = await review({ planner: plan, prober: probing(failing) });
		await run;
		const probed = systemPromptOf(requests[prober]![0]!);
		expect(probed).toContain(`${probingWording.repositoryHeading}\n\nRun the base's way.`);
		expect(probed).not.toContain("Run the head's way.");
		expect(systemPromptOf(requests[planner]![0]!)).not.toContain(probingWording.repositoryHeading);
	});

	it("probes afresh once the lens files' text for the prober changes", async () => {
		const fake = createFakeModels();
		const sectioned = (section: string) => (lens: Lens) =>
			Lens.from({ ...probingWith({})(lens).toJSON(), prober: section });
		const first = await review({ planner: plan, prober: probing(failing) }, { fake, lens: sectioned("One way.") });
		await first.run;
		const same = await review({ planner: plan, prober: probing(failing) }, { fake, lens: sectioned("One way.") });
		await same.run;
		expect(same.requests[prober]).toHaveLength(0);
		const changed = await review(
			{ planner: plan, prober: probing(failing) },
			{ fake, lens: sectioned("Another way.") },
		);
		await changed.run;
		expect(systemPromptOf(changed.requests[prober]![0]!)).toContain("Another way.");
	});

	it("plans from the base's decisions and the findings of the change's earlier revision", async () => {
		// One harness for both pushes, on one fake.
		const fake = createFakeModels();
		const first = await review({ planner: plan, prober: probing(failing) }, { fake });
		await first.run;
		writeFiles(repo, { "src/other.ts": "export const other = 1;\n" });
		gitIn(repo, "add", "--all");
		gitIn(repo, "commit", "--quiet", "-m", "second push");
		const second = await review({ planner: [call("record_plan", { attacks: [] }), plan[1]!], prober: [] }, { fake });
		await second.run;
		const prompt = systemPromptOf(second.requests[planner]![0]!);
		expect(prompt).toContain("## Findings earlier reviews reported");
		expect(prompt).toContain("P1 path-traversal at src/load.ts:3, new: load reads any path");
		expect(prompt).toContain("## Decisions at base");
		expect(prompt).toContain("Paths stay inside");
		expect(systemPromptOf(first.requests[planner]![0]!)).toContain(
			"No earlier review of this change reported a finding.",
		);
	});

	it("shows each conversation's role and the prober's probes in the stage telemetry", async () => {
		const { run, changeset } = await review({ planner: plan, prober: probing(failing) });
		await run;
		const telemetry = await TelemetryReader.open(storage).read(Revision.key(changeset.revision));
		const lenses = telemetry.stages.filter((stage) => stage.name === "melian.lens");
		expect(lenses.map((stage) => stage.role)).toEqual(["planner", "prober"]);
		expect(lenses[0]!.probes).toBeUndefined();
		expect(lenses[1]!.probes).toMatchObject({ count: 1, limit: 30_000 });
		expect(telemetry.render()).toMatch(/ prober probes=1 probeTime=[0-9]+ms probeLimit=30000ms/);
		expect(telemetry.runDetails().stages.map((stage) => stage.name)).toEqual(
			expect.arrayContaining(["lens trust-boundary planner", "lens trust-boundary prober"]),
		);
	});

	it("counts the files the planner read with read_diff as reached, and none for the prober, which reads the plan alone", async () => {
		const { run, changeset } = await review({
			planner: [call("read_diff", { paths: ["src/load.ts"] }), ...plan],
			prober: probing(failing),
		});
		await run;
		const telemetry = await TelemetryReader.open(storage).read(Revision.key(changeset.revision));
		const [planner, prober] = telemetry.stages.filter((stage) => stage.name === "melian.lens");
		expect(planner).toMatchObject({ shown: [], diffRead: [{ path: "src/load.ts" }], diffReads: 1 });
		expect(changeset.revision.files.length).toBeGreaterThan(1);
		expect(prober).toMatchObject({ role: "prober" });
		expect(prober).not.toHaveProperty("diffRead");
		expect(prober).not.toHaveProperty("shown");
	});

	it("shows the prober's plan size, its skips, and how each probe ended in the stage telemetry, and its text in its record alone", async () => {
		const spread = (n: number) => ({ ...attack, target: `${attack.target} ${n}` });
		const long = 'console.log("x".repeat(20_000));\nprocess.exit(1);\n';
		const note = { path: "note.txt", text: "beside the probe" };
		const { run, changeset } = await review({
			planner: [call("record_plan", { attacks: [1, 2, 3, 4].map(spread) }), plan[1]!],
			prober: [
				// An attack skipped and then probed was probed, as the run's own record counts it.
				call("skip_attack", { attack: 2, reason: "it needs the network" }),
				call("run_probe", { attack: 2, script: passing }),
				call("run_probe", { attack: 1, script: failing, files: [note] }),
				(messages) => call("report_finding", finding(/probe (p[0-9]+) failed/.exec(lastResults(messages))![1]!)),
				call("run_probe", { attack: 3, script: long }),
				// A probe cut at its output limit showed nothing, so a skip after it counts.
				call("skip_attack", { attack: 3, reason: "its output passes the limit" }),
				call("skip_attack", { attack: 4, reason: "it needs another machine" }),
				fauxAssistantMessage("Done."),
			],
		});
		await run;
		const reader = TelemetryReader.open(storage);
		const telemetry = await reader.read(Revision.key(changeset.revision));
		const prober = telemetry.stages.find((stage) => stage.role === "prober");
		const ran = (attack: number, ended: string, exitCode: number, truncated = false) => ({
			id: expect.stringMatching(/^p[0-9]+$/),
			attack,
			ended,
			exitCode,
			signal: null,
			timedOut: false,
			truncated,
			milliseconds: expect.any(Number),
		});
		expect(prober!.probes).toEqual({
			count: 3,
			milliseconds: expect.any(Number),
			limit: 30_000,
			attacks: 4,
			skipped: [3, 4],
			runs: [ran(2, "passed", 0), ran(1, "failed", 1), ran(3, "inconclusive", 1, true)],
		});
		const { runs, milliseconds } = prober!.probes!;
		expect(runs.every((probe) => probe.milliseconds > 0)).toBe(true);
		expect(milliseconds).toBe(runs.reduce((sum, probe) => sum + probe.milliseconds, 0));
		const text = (id: string, attack: number, script: string, files: (typeof note)[], output: string) => ({
			id,
			attack,
			script,
			files,
			output,
		});
		expect(await reader.proberRecord(prober!)).toEqual({
			plan: [1, 2, 3, 4].map(spread),
			// The record is the audit trail, so it keeps a skip whose attack was later probed, which the stage counts as probed.
			skips: [
				{ attack: 2, reason: "it needs the network" },
				{ attack: 3, reason: "its output passes the limit" },
				{ attack: 4, reason: "it needs another machine" },
			],
			probes: [
				text(runs[0]!.id, 2, passing, [], "held\n"),
				text(runs[1]!.id, 1, failing, [note], "LEAK\n"),
				text(runs[2]!.id, 3, long, [], "x".repeat(16 * 1024)),
			],
		});
		const planner = telemetry.stages.find((stage) => stage.role === "planner");
		expect(planner).toBeDefined();
		expect(await reader.proberRecord(planner!)).toBeUndefined();
		expect(await reader.proberRecord({ ...prober!, conversation: undefined })).toBeUndefined();
		// A prober that ended before its plan was copied in has no probing record at all.
		expect(await reader.proberRecord({ ...prober!, conversation: ROOT_CONVERSATION_ID })).toBeUndefined();
	});

	it("runs a claim's probe again once, a repeat review reuses both, and one under another writer probes afresh", async () => {
		const fake = createFakeModels();
		const first = await review({ planner: plan, prober: probing(failing) }, { fake });
		const found = (await first.run).verdict.counted();
		const heads = () => first.heads.length;
		expect(heads()).toBe(2);
		const same = await review({ planner: plan, prober: probing(failing) }, { fake });
		expect((await same.run).verdict.counted()).toEqual(found);
		expect(same.requests[planner]).toHaveLength(0);
		expect(heads()).toBe(2);
		const again = await review({ planner: plan, prober: probing(failing) }, { fake, ...anotherWriter });
		expect((await again.run).verdict.counted()).toHaveLength(1);
		expect(again.requests[planner]).toHaveLength(2);
		// That review's own probe and its rerun: a run under another environment is never its evidence.
		expect(heads()).toBe(4);
	});

	it("runs a probe again once however many findings cite it", async () => {
		let id = "p0";
		const { run, heads } = await review({
			planner: plan,
			prober: [
				call("run_probe", { attack: 1, script: failing }),
				(messages) => {
					id = /probe (p[0-9]+)/.exec(lastResults(messages))?.[1] ?? id;
					return call("report_finding", finding(id));
				},
				() =>
					call("report_finding", {
						...finding(id),
						line: 2,
						rule: "head-controls-judge",
						evidence: [{ file: "src/load.ts", line: 2, role: "cause" }],
					}),
				fauxAssistantMessage("Reported 2 findings."),
			],
		});
		const result = await run;
		expect(result.verdict.counted()).toHaveLength(2);
		// The prober's probe and one rerun the two claims share.
		expect(heads).toHaveLength(2);
	});

	it("runs a probe again once in a review though its rerun shows nothing and two findings cite it", {
		tags: ["macos"],
	}, async () => {
		let id = "p0";
		let heads = 0;
		const { run } = await review(
			{
				planner: plan,
				prober: [
					call("run_probe", { attack: 1, script: failing }),
					(messages) => {
						id = /probe (p[0-9]+)/.exec(lastResults(messages))?.[1] ?? id;
						return call("report_finding", finding(id));
					},
					() =>
						call("report_finding", {
							...finding(id),
							line: 2,
							rule: "head-controls-judge",
							evidence: [{ file: "src/load.ts", line: 2, role: "cause" }],
						}),
					fauxAssistantMessage("Reported 2 findings."),
				],
			},
			{
				lens: probingWith({ timeout: 2_000 }),
				rewrite: (command) => (inHeadTree(command) && ++heads > 1 ? "sleep 10" : command),
			},
		);
		await run.catch(() => undefined);
		// The prober's probe and one rerun, which timed out, for both claims.
		expect(heads).toBe(2);
	});

	it("runs a probe again once when two reviews of one head verify at once", async () => {
		const fake = createFakeModels();
		const at = Revision.key((await Changeset.resolve(repo, "main...feature")).revision);
		const heads: string[] = [];
		storage = createMemoryStorage();
		harness = await openReviewHarness(storage, fake.review, {
			retry: false,
			probeSandbox: unconfinedSandbox((command) => {
				if (inHeadTree(command)) heads.push(command);
				return command;
			}),
		});
		const reviewer = harness.harness;
		// The first review plans only once the second waits on its lens task too, so the second always attaches to it.
		let attach!: () => void;
		const attached = new Promise<void>((resolve) => {
			attach = resolve;
		});
		let lensWaits = 0;
		const wait = reviewer.waitForTask.bind(reviewer);
		reviewer.waitForTask = (async (...[task, context]: Parameters<typeof wait>) => {
			const index = await reviewer.snapshot(
				ReviewIndex,
				(await reviewer.root(backgroundContext)).id,
				backgroundContext,
			);
			if (index?.reviews[at]?.task === task && ++lensWaits === 2) attach();
			return wait(task, context);
		}) as typeof reviewer.waitForTask;
		const held: ScriptedReply[] = [
			async () => {
				await attached;
				return plan[0]!;
			},
			...plan.slice(1),
		];
		const first = await review({ planner: held, prober: probing(failing) }, { fake });
		const second = await review({ planner: held, prober: probing(failing) }, { fake });
		await Promise.all([first.run, second.run].map((run) => run.catch(() => undefined)));
		// The prober's probe and one rerun, which the second review attached to.
		expect(heads).toHaveLength(2);
	});

	it("attaches no review under another writer's word to a probing run that is still live", async () => {
		const fake = createFakeModels();
		let release!: () => void;
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		// The first review's planner waits until the second review has chosen, so the first run is live throughout.
		const first = await review(
			{
				planner: [
					async () => {
						await held;
						return plan[0]!;
					},
					...plan.slice(1),
				],
				prober: probing(failing),
			},
			{ fake },
		);
		const firstDone = first.run.catch(() => undefined);
		try {
			await vi.waitFor(() => expect(first.requests[planner]).toHaveLength(1), { timeout: 10_000 });
			const second = await review(
				{ planner: plan, prober: probing(failing) },
				{ fake, writer: { trusted: true, by: "writer" } },
			);
			second.run.catch(() => undefined);
			// The probe environment names whose head it is, so the second review plans for itself rather than wait.
			await vi.waitFor(() => expect(second.requests[planner]?.length).toBeGreaterThan(0), { timeout: 10_000 });
			release();
			await second.run.catch(() => undefined);
		} finally {
			release();
			await firstDone;
		}
	});

	it("records no verdict for a review whose finished probing run a repeat review replaced before it verified", async () => {
		const fake = createFakeModels();
		let release!: () => void;
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		const first = await review({ planner: plan, prober: probing(failing) }, { fake });
		const reviewer = harness!.harness;
		const at = Revision.key(first.changeset.revision);
		const wait = reviewer.waitForTask.bind(reviewer);
		let second: Awaited<ReturnType<typeof review>> | undefined;
		// Once the first review's lens task has finished, a repeat review of the head replaces it and stays live, planning.
		reviewer.waitForTask = (async (...[task, context]: Parameters<typeof wait>) => {
			const record = await wait(task, context);
			const root = await reviewer.root(context);
			const index = (await reviewer.snapshot(ReviewIndex, root.id, context))?.reviews[at];
			if (second === undefined && index?.task === task) {
				second = await review(
					{
						planner: [
							async () => {
								await held;
								return fauxAssistantMessage("", { stopReason: "error", errorMessage: "released" });
							},
						],
						prober: [],
					},
					{ fake, ...anotherWriter },
				);
				second.run.catch(() => undefined);
				await vi.waitFor(() => expect(second!.requests[planner]).toHaveLength(1), { timeout: 10_000 });
			}
			return record;
		}) as typeof reviewer.waitForTask;
		try {
			const outcome = await first.run.then(
				() => undefined,
				(error: unknown) => error,
			);
			expect(second).toBeDefined();
			expect(outcome).toMatchObject({ code: "superseded", lenses: ["trust-boundary"] });
		} finally {
			release();
			await second?.run.catch(() => undefined);
		}
	});

	it("keeps a repeat review's confirmed finding blocking when a review it replaced starts its verifier late", async () => {
		const fake = createFakeModels();
		let reached!: () => void;
		const verified = new Promise<void>((resolve) => {
			reached = resolve;
		});
		let second: Awaited<ReturnType<typeof review>> | undefined;
		let held = false;
		let at = "";
		let wrote: unknown;
		let go!: () => void;
		const going = new Promise<void>((resolve) => {
			go = resolve;
		});
		// The first review unlocks its verifier only once a repeat review of the head has replaced its lens task and
		// finished verifying.
		const first = await review(
			{ planner: plan, prober: probing(failing) },
			{
				fake,
				unlockModels: async () => {
					const reviewer = harness!.harness;
					const root = await reviewer.root(backgroundContext);
					const task = (await reviewer.snapshot(ReviewIndex, root.id, backgroundContext))?.reviews[at]?.task;
					const record =
						task === undefined ? undefined : await reviewer.getTask(task as TaskId, backgroundContext);
					if (second !== undefined || record?.state.status !== "terminal") return;
					second = await review({ planner: plan, prober: probing(failing) }, { fake, ...anotherWriter });
					second.run.catch(() => undefined);
					await verified;
				},
			},
		);
		at = Revision.key(first.changeset.revision);
		const reviewer = harness!.harness;
		const wait = reviewer.waitForTask.bind(reviewer);
		// The repeat review adjudicates only once the first review has ended, its late verifier commit included.
		reviewer.waitForTask = (async (...[task, context]: Parameters<typeof wait>) => {
			const record = await wait(task, context);
			const root = await reviewer.root(context);
			const index = await reviewer.snapshot(ReviewIndex, root.id, context);
			if (!held && second !== undefined && index?.reviews[at]?.verification?.task === task) {
				held = true;
				wrote = structuredClone(index?.reviews[at]);
				reached();
				await first.run.catch(() => undefined);
				await going;
			}
			return record;
		}) as typeof reviewer.waitForTask;
		const outcome = await first.run.then(
			() => undefined,
			(error: unknown) => error,
		);
		expect(outcome).toMatchObject({
			code: "superseded",
			message: expect.stringContaining(
				"replaced this one's lens run or verification, so this review records no verdict",
			),
		});
		expect(second).toBeDefined();
		expect(wrote).toBeDefined();
		const owner = (await reviewer.root(backgroundContext)).id;
		expect((await reviewer.snapshot(ReviewIndex, owner, backgroundContext))?.reviews[at]).toEqual(wrote);
		go();
		const { verdict } = await second!.run;
		expect(verdict.blocking).toBe(true);
		expect(verdict.counted().map((each) => [each.ruleId, each.properties.verification?.verdict])).toEqual([
			["path-traversal", "confirmed"],
		]);
	});

	// The second review attaches to the first's live lens task and asks another verifier, so its verification has another
	// key. It starts that verification only once the first has its own judgements, before the first records its links
	// or before it adjudicates.
	it.each(["links", "adjudicates"] as const)(
		"records no verdict for a review whose verification a review sharing its lens task replaced before it %s",
		async (before) => {
			const fake = createFakeModels({ models: [{ id: "heavy" }, { id: "judge" }] });
			const model = (id: string) => `${fake.ref(id).provider}/${fake.ref(id).modelId}`;
			const at = Revision.key((await Changeset.resolve(repo, "main...feature")).revision);
			let release!: () => void;
			const released = new Promise<void>((resolve) => {
				release = resolve;
			});
			let verification: number | undefined;
			let wrote: unknown;
			let go!: () => void;
			const going = new Promise<void>((resolve) => {
				go = resolve;
			});
			let stop!: () => void;
			const stopped = new Promise<void>((resolve) => {
				stop = resolve;
			});
			// The first review plans only once the second waits on its lens task too, so the second always attaches to it.
			let attach!: () => void;
			const attached = new Promise<void>((resolve) => {
				attach = resolve;
			});
			let lensWaits = 0;
			const held: ScriptedReply[] = [
				async () => {
					await attached;
					return plan[0]!;
				},
				...plan.slice(1),
			];
			storage = createMemoryStorage();
			harness = await openReviewHarness(storage, fake.review, { retry: false, probeSandbox: unconfinedSandbox() });
			const reviewer = harness.harness;
			const entry = async () =>
				(await reviewer.snapshot(ReviewIndex, (await reviewer.root(backgroundContext)).id, backgroundContext))
					?.reviews[at];
			const replace = async () => {
				verification = (await entry())?.verification?.task;
				release();
				await vi.waitFor(async () => expect((await entry())?.verification?.task).not.toBe(verification), {
					timeout: 10_000,
				});
				await stopped;
			};
			const wait = reviewer.waitForTask.bind(reviewer);
			reviewer.waitForTask = (async (...[task, context]: Parameters<typeof wait>) => {
				if ((await entry())?.task === task && ++lensWaits === 2) attach();
				const waits =
					before === "links" && verification === undefined && (await entry())?.verification?.task === task;
				const outcome = await wait(task, context);
				if (waits) await replace();
				// The second review stops once its verification has ended, and the first goes on only then, until it ends.
				const current = await entry();
				if (verification !== undefined && task !== verification && current?.verification?.task === task) {
					wrote = structuredClone(current);
					stop();
					await going;
				}
				return outcome;
			}) as typeof reviewer.waitForTask;
			const snapshot = reviewer.snapshot.bind(reviewer);
			reviewer.snapshot = (async (...args: Parameters<typeof snapshot>) => {
				// The read of the findings version is the last before adjudication starts.
				const last = Object.is(args[0], FindingsDocument) && new Error().stack?.includes("findingsVersion");
				if (before === "adjudicates" && verification === undefined && last) await replace();
				return snapshot(...args);
			}) as typeof reviewer.snapshot;
			const first = await review(
				{ planner: held, prober: probing(failing) },
				{ fake, config: { models: { heavy: { model: model("heavy") } } } },
			);
			const second = await review(
				{ planner: held, prober: probing(failing) },
				{
					fake,
					config: { models: { heavy: { model: model("heavy") }, verifier: { model: model("judge") } } },
					unlockModels: async () => {
						const lens = (await entry())?.task;
						const record =
							lens === undefined ? undefined : await reviewer.getTask(lens as TaskId, backgroundContext);
						if (record?.state.status === "terminal") await released;
					},
				},
			);
			second.run.catch(() => undefined);
			const outcome = await first.run.then(
				() => undefined,
				(error: unknown) => error,
			);
			expect(verification).toBeDefined();
			expect(outcome).toMatchObject({ code: "superseded" });
			expect(wrote).toBeDefined();
			expect(await entry()).toEqual(wrote);
			go();
			expect((await second.run).verdict.counted().map((each) => each.properties.verification?.verdict)).toEqual([
				"confirmed",
			]);
		},
	);

	it("keeps a repeat review's verification when a review it replaced finds nothing to verify", async () => {
		const fake = createFakeModels();
		const at = Revision.key((await Changeset.resolve(repo, "main...feature")).revision);
		let armed = false;
		let second: Awaited<ReturnType<typeof review>> | undefined;
		let verification: number | undefined;
		let wrote: unknown;
		const replaced = await review(
			{ planner: [call("record_plan", { attacks: [] }), plan[1]!], prober: [] },
			{ fake },
		);
		const reviewer = harness!.harness;
		const wait = reviewer.waitForTask.bind(reviewer);
		reviewer.waitForTask = (async (...[task, context]: Parameters<typeof wait>) => {
			const outcome = await wait(task, context);
			const owner = (await reviewer.root(context)).id;
			if ((await reviewer.snapshot(ReviewIndex, owner, context))?.reviews[at]?.task === task)
				armed = second === undefined;
			return outcome;
		}) as typeof reviewer.waitForTask;
		// The review that planned no attack has read its findings, none, when a repeat review replaces its lens task and
		// verifies the finding that review's probe shows.
		const open = Predecessors.open.bind(Predecessors);
		const spy = vi.spyOn(Predecessors, "open").mockImplementation(async (...args) => {
			if (armed) {
				armed = false;
				second = await review({ planner: plan, prober: probing(failing) }, { fake, ...anotherWriter });
				expect((await second.run).verdict.blocking).toBe(true);
				const owner = (await reviewer.root(backgroundContext)).id;
				wrote = structuredClone((await reviewer.snapshot(ReviewIndex, owner, backgroundContext))?.reviews[at]);
				verification = (wrote as { verification?: { task: number } } | undefined)?.verification?.task;
			}
			return open(...args);
		});
		onTestFinished(() => spy.mockRestore());
		await expect(replaced.run).rejects.toMatchObject({ code: "superseded" });
		expect(verification).toBeDefined();
		const owner = (await reviewer.root(backgroundContext)).id;
		expect((await reviewer.snapshot(ReviewIndex, owner, backgroundContext))?.reviews[at]?.verification?.task).toBe(
			verification,
		);
		expect((await reviewer.snapshot(ReviewIndex, owner, backgroundContext))?.reviews[at]).toEqual(wrote);
	});

	it("keeps a repeat review's restatement link when a review it replaced, with no verifier, reaches the link commit", async () => {
		const fake = createFakeModels();
		const ref = fake.ref();
		const first = await review({ planner: plan, prober: probing(failing) }, { fake });
		const [root] = (await first.run).verdict.attention();
		const reviewer = harness!.harness;
		await recordDismissal({
			harness: reviewer,
			revision: first.changeset.revision,
			id: root!.id,
			dismissal: {
				by: "Tal <tal@melian.invalid>",
				reason: "Only tests call load.",
				at: "2026-10-04T01:00:00Z",
				kind: "false-positive" as const,
			},
			repoRoot: repo,
		});
		writeFiles(repo, { "src/other.ts": "export const other = 1;\n" });
		gitIn(repo, "add", "--all");
		gitIn(repo, "commit", "--quiet", "-m", "add other");
		const at = Revision.key((await Changeset.resolve(repo, "main...feature")).revision);
		// The same defect cited over lines 2 to 3, so its ID differs and only the verifier can call it the same.
		const restating: ScriptedReply[] = [
			call("run_probe", { attack: 1, script: failing }),
			(messages) => {
				const id = /probe (p[0-9]+)/.exec(lastResults(messages))?.[1] ?? "p0";
				return call("report_finding", { ...finding(id), line: 2, endLine: 3 });
			},
			fauxAssistantMessage("Reported 1 finding."),
		];
		const same: ScriptedReply = (messages) => {
			const claims = [...systemPromptOf(messages).matchAll(/Claim c[1-9][0-9]* finding ([0-9a-f]+)/g)].map(
				(match) => match[1]!,
			);
			return scriptVerifier(
				messages,
				Object.fromEntries(
					claims.map((id) => [id, { verdict: "confirmed" as const, matches: { [root!.id]: "same" } }]),
				),
			);
		};
		let second: Awaited<ReturnType<typeof review>> | undefined;
		let links: Record<string, unknown> | undefined;
		let wrote: unknown;
		const wait = reviewer.waitForTask.bind(reviewer);
		// The first review on the new head waits, once its lens task has finished, until a repeat review has replaced
		// that task and recorded its link.
		reviewer.waitForTask = (async (...[task, context]: Parameters<typeof wait>) => {
			const outcome = await wait(task, context);
			const owner = (await reviewer.root(context)).id;
			if (second !== undefined || (await reviewer.snapshot(ReviewIndex, owner, context))?.reviews[at]?.task !== task)
				return outcome;
			second = await review(
				{
					planner: plan,
					prober: restating,
					others: [{ match: "Melian adversarial verifier", replies: [same, same, same, same] }],
				},
				{ fake, ...anotherWriter },
			);
			await second.run;
			links = structuredClone((await reviewer.snapshot(FindingsDocument, owner, context))?.inherited?.[at]);
			wrote = structuredClone((await reviewer.snapshot(ReviewIndex, owner, context))?.reviews[at]);
			return outcome;
		}) as typeof reviewer.waitForTask;
		const replaced = await review(
			{ planner: plan, prober: restating },
			{
				fake,
				config: {
					models: { heavy: { model: `${ref.provider}/${ref.modelId}` }, verifier: { model: "faux/absent" } },
				},
			},
		);
		await expect(replaced.run).rejects.toMatchObject({ code: "superseded" });
		expect(second).toBeDefined();
		expect(Object.values(links ?? {})).toMatchObject([{ from: root!.id }]);
		const owner = (await reviewer.root(backgroundContext)).id;
		expect((await reviewer.snapshot(FindingsDocument, owner, backgroundContext))?.inherited?.[at]).toEqual(links);
		expect(wrote).toBeDefined();
		expect((await reviewer.snapshot(ReviewIndex, owner, backgroundContext))?.reviews[at]).toEqual(wrote);
	});

	it("records no verdict for a review whose revision left the index once its lenses finished", async () => {
		const first = await review({
			planner: [
				fauxAssistantMessage([fauxToolCall("record_plan", { attacks: [] })], { stopReason: "toolUse" }),
				fauxAssistantMessage("Planned 0 attacks."),
			],
			prober: [],
		});
		const reviewer = harness!.harness;
		const at = Revision.key(first.changeset.revision);
		const wait = reviewer.waitForTask.bind(reviewer);
		reviewer.waitForTask = (async (...[task, context]: Parameters<typeof wait>) => {
			const record = await wait(task, context);
			const root = await reviewer.root(context);
			await root.commit(async (tx) => {
				const index = await tx.doc(ReviewIndex, root.id);
				if (index.reviews[at]?.task === task) delete index.reviews[at];
			}, context);
			return record;
		}) as typeof reviewer.waitForTask;
		const outcome = await first.run.then(
			() => undefined,
			(error: unknown) => error,
		);
		expect(outcome).toMatchObject({ code: "superseded", lenses: ["trust-boundary"] });
	});

	it.each([
		["runs no probe once another review has taken the revision", [failing, failing], 0],
		["prunes nothing when every probe it holds already stands", [], 0],
	])("writes nothing from a rerun task another review took the revision from: %s", async (_, scripts, ran) => {
		const { run, changeset, heads } = await review({ planner: plan, prober: probing(failing) });
		await run;
		const reviewer = harness!.harness;
		const root = await reviewer.root(backgroundContext);
		const at = Revision.key(changeset.revision);
		const index = (await reviewer.snapshot(ReviewIndex, root.id, backgroundContext))!.reviews[at]!;
		const lensTask = await reviewer.getTask(index.task as TaskId, backgroundContext);
		const { revision } = lensTask!.input as unknown as { revision: ReviewState };
		const before = (await reviewer.snapshot(ProbeReruns, root.id, backgroundContext))!.runs[at]!;
		const standing = Object.keys(before);
		const environment = {
			writer: { trusted: true, by: "reviewer" } as const,
			trustWriters: true,
			read: [],
			host: await probingHost(unconfinedSandbox()),
		};
		// New probes it would run, or only the probe whose rerun already stands, which leaves the prune alone to decide.
		const probes =
			scripts.length === 0
				? [{ key: standing[0]!, script: failing, files: [], environment }]
				: scripts.map((script, n) => ({ key: `replaced ${n}`, script, files: [], environment }));
		const task = await root.commit(async (tx) => {
			const document = await tx.doc(ProbeReruns, root.id);
			document.tasks = { ...document.tasks, [at]: { task: -1, key: "another review's probes" } };
			document.runs = {
				...document.runs,
				[at]: { ...document.runs[at], "another review's": before[standing[0]!]! },
			};
			return tx.createTask(
				probeRerunTask(),
				{ root: root.id, revision, probes },
				{ ownership: { kind: "conversation" } },
			);
		}, backgroundContext);
		const headsBefore = heads.length;
		await reviewer.waitForTask(task, backgroundContext);
		// It ends as it would have finished, so nothing reads its stop as a failure.
		expect((await reviewer.getTask(task, backgroundContext))!.state).toMatchObject({
			status: "terminal",
			outcome: { status: "completed" },
		});
		const runs = (await reviewer.snapshot(ProbeReruns, root.id, backgroundContext))!.runs[at]!;
		expect(Object.keys(runs).sort()).toEqual([...standing, "another review's"].sort());
		expect(heads.length - headsBefore).toBe(ran);
	});

	it.each([
		["was refused", { refused: "the sandbox hiccuped" }, 1],
		["timed out", { result: { exitCode: null, signal: null, output: "", truncated: false, timedOut: true } }, 1],
		["was cut", { result: { exitCode: 1, signal: null, output: "", truncated: true, timedOut: false } }, 1],
		[
			"ended by a signal",
			{ result: { exitCode: null, signal: "SIGKILL", output: "", truncated: false, timedOut: false } },
			1,
		],
		["failed", { result: { exitCode: 1, signal: null, output: "", truncated: false, timedOut: false } }, 0],
		["passed", { result: { exitCode: 0, signal: null, output: "", truncated: false, timedOut: false } }, 0],
	] as const)("runs a probe again whose stored rerun %s only when that run showed nothing", async (_, stored, ran) => {
		const { run, changeset, heads } = await review({ planner: plan, prober: probing(failing) });
		await run;
		const reviewer = harness!.harness;
		const root = await reviewer.root(backgroundContext);
		const at = Revision.key(changeset.revision);
		const index = (await reviewer.snapshot(ReviewIndex, root.id, backgroundContext))!.reviews[at]!;
		const lensTask = await reviewer.getTask(index.task as TaskId, backgroundContext);
		const { revision } = lensTask!.input as unknown as { revision: ReviewState };
		const [key] = Object.keys((await reviewer.snapshot(ProbeReruns, root.id, backgroundContext))!.runs[at]!);
		const environment = {
			writer: { trusted: true, by: "reviewer" } as const,
			trustWriters: true,
			read: [],
			host: await probingHost(unconfinedSandbox()),
		};
		// A second review sharing the lens task starts its own rerun task once the first's has ended, over the runs it stored.
		const task = await root.commit(async (tx) => {
			const document = await tx.doc(ProbeReruns, root.id);
			document.runs = { ...document.runs, [at]: { [key!]: { ...structuredClone(stored), milliseconds: 1 } } };
			const created = await tx.createTask(
				probeRerunTask(),
				{ root: root.id, revision, probes: [{ key: key!, script: failing, files: [], environment }] },
				{ ownership: { kind: "conversation" } },
			);
			document.tasks = { ...document.tasks, [at]: { task: created, key: "a second review's probes" } };
			return created;
		}, backgroundContext);
		const headsBefore = heads.length;
		await reviewer.waitForTask(task, backgroundContext);
		expect(heads.length - headsBefore).toBe(ran);
		const runs = (await reviewer.snapshot(ProbeReruns, root.id, backgroundContext))!.runs[at]!;
		expect(Object.keys(runs)).toEqual([key]);
		if (ran === 1) expect(runs[key!]).toMatchObject({ result: { exitCode: 1, timedOut: false, truncated: false } });
		else expect(runs[key!]).toEqual({ ...stored, milliseconds: 1 });
	});

	it("writes no rerun from a task another review takes the revision from while its probe runs", async () => {
		let during: (() => void) | undefined;
		const { run, changeset } = await review(
			{ planner: plan, prober: probing(failing) },
			{
				rewrite: (command) => {
					if (inHeadTree(command)) during?.();
					return command;
				},
			},
		);
		await run;
		const reviewer = harness!.harness;
		const root = await reviewer.root(backgroundContext);
		const at = Revision.key(changeset.revision);
		const index = (await reviewer.snapshot(ReviewIndex, root.id, backgroundContext))!.reviews[at]!;
		const lensTask = await reviewer.getTask(index.task as TaskId, backgroundContext);
		const { revision } = lensTask!.input as unknown as { revision: ReviewState };
		const standing = Object.keys((await reviewer.snapshot(ProbeReruns, root.id, backgroundContext))!.runs[at]!);
		const environment = {
			writer: { trusted: true, by: "reviewer" } as const,
			trustWriters: true,
			read: [],
			host: await probingHost(unconfinedSandbox()),
		};
		let taken: Promise<void> | undefined;
		during = () => {
			taken = root.commit(async (tx) => {
				(await tx.doc(ProbeReruns, root.id)).tasks![at] = { task: -1, key: "another review's probes" };
			}, backgroundContext);
		};
		const task = await root.commit(async (tx) => {
			const created = await tx.createTask(
				probeRerunTask(),
				{ root: root.id, revision, probes: [{ key: "taken", script: failing, files: [], environment }] },
				{ ownership: { kind: "conversation" } },
			);
			const document = await tx.doc(ProbeReruns, root.id);
			document.tasks = { ...document.tasks, [at]: { task: created, key: "this task's probes" } };
			return created;
		}, backgroundContext);
		await reviewer.waitForTask(task, backgroundContext);
		await taken;
		expect(taken).toBeDefined();
		const runs = (await reviewer.snapshot(ProbeReruns, root.id, backgroundContext))!.runs[at]!;
		expect(Object.keys(runs)).toEqual(standing);
	});

	it("starts no rerun and no verifier for a review whose lens task another review has replaced", async () => {
		const fake = createFakeModels();
		// The prober's last turn stands for the moment another review replaces this one's lens task in the index.
		const replaced: ScriptedReply = async () => {
			const root = await harness!.harness.root(backgroundContext);
			await root.commit(async (tx) => {
				const index = await tx.doc(ReviewIndex, root.id);
				for (const key of Object.keys(index.reviews)) index.reviews[key] = { ...index.reviews[key]!, task: -1 };
			}, backgroundContext);
			return fauxAssistantMessage("Reported 1 finding.");
		};
		const prober = probing(failing);
		const { run, heads, requests } = await review(
			{ planner: plan, prober: [...prober.slice(0, -1), replaced] },
			{ fake },
		);
		// The replaced review fails as replaced, never on a reruns document it never wrote.
		const outcome = await run.then(
			() => undefined,
			(error: unknown) => error,
		);
		expect(outcome).toMatchObject({ code: "superseded", lenses: ["trust-boundary"] });
		// The prober's probe alone: the replaced review runs no probe again.
		expect(heads).toHaveLength(1);
		// Nor does it judge its claims, which the review that replaced it may no longer make.
		expect(requests["Melian adversarial verifier"] ?? []).toEqual([]);
	});

	it.each([
		["its lens task and its reruns", true, true],
		["its lens task alone, before taking the reruns", true, false],
		["its reruns alone, as a review attached to its lens task with other probes can", false, true],
	])(
		"stops a review that another replaces while its probe runs again, before it verifies: %s",
		async (_, lens, reruns) => {
			let commands = 0;
			let taken: Promise<void> | undefined;
			const { run, requests, heads } = await review(
				{ planner: plan, prober: probing(failing) },
				{
					rewrite: (command) => {
						// The second probe on the head is Melian's rerun: another review takes the lens task, and the reruns too when
						// asked, as it starts.
						if (inHeadTree(command) && ++commands === 2)
							taken = (async () => {
								const root = await harness!.harness.root(backgroundContext);
								await root.commit(async (tx) => {
									const index = await tx.doc(ReviewIndex, root.id);
									const document = await tx.doc(ProbeReruns, root.id);
									if (lens)
										for (const key of Object.keys(index.reviews))
											index.reviews[key] = { ...index.reviews[key]!, task: -1 };
									if (!reruns) return;
									for (const key of Object.keys(document.tasks ?? {}))
										document.tasks![key] = { task: -1, key: "another review's probes" };
								}, backgroundContext);
							})();
						return command;
					},
				},
			);
			const outcome = await run.then(
				() => undefined,
				(error: unknown) => error,
			);
			await taken;
			expect(heads).toHaveLength(2);
			expect(outcome).toMatchObject({ code: "superseded", lenses: ["trust-boundary"] });
			expect(requests["Melian adversarial verifier"] ?? []).toEqual([]);
		},
	);

	it("launches no further rerun once another review with nothing to verify replaces its lens task", async () => {
		const ids: string[] = [];
		const probed = (messages: Parameters<typeof lastResults>[0]) => {
			ids.push(/probe (p[0-9]+)/.exec(lastResults(messages))?.[1] ?? "p0");
		};
		let commands = 0;
		let taken: Promise<void> | undefined;
		const { run, heads } = await review(
			{
				planner: plan,
				prober: [
					call("run_probe", { attack: 1, script: failing }),
					(messages) => {
						probed(messages);
						return call("run_probe", { attack: 1, script: failing });
					},
					(messages) => {
						probed(messages);
						return call("report_finding", finding(ids[0]!));
					},
					() =>
						call("report_finding", {
							...finding(ids[1]!),
							line: 2,
							rule: "head-controls-judge",
							evidence: [{ file: "src/load.ts", line: 2, role: "cause" }],
						}),
					fauxAssistantMessage("Reported 2 findings."),
				],
			},
			{
				rewrite: (command) => {
					// The third probe on the head is the first of Melian's two reruns. A review with no candidates replaces the
					// lens task then, and never takes the reruns over.
					if (inHeadTree(command) && ++commands === 3)
						taken = (async () => {
							const root = await harness!.harness.root(backgroundContext);
							await root.commit(async (tx) => {
								const index = await tx.doc(ReviewIndex, root.id);
								for (const key of Object.keys(index.reviews))
									index.reviews[key] = { ...index.reviews[key]!, task: -1 };
							}, backgroundContext);
						})();
					return command;
				},
			},
		);
		const outcome = await run.then(
			() => undefined,
			(error: unknown) => error,
		);
		await taken;
		expect(new Set(ids).size).toBe(2);
		expect(outcome).toMatchObject({ code: "superseded", lenses: ["trust-boundary"] });
		// The prober's two probes and the first rerun: the second rerun never starts.
		expect(heads).toHaveLength(3);
	});

	it("goes on to verify when a review sharing its lens task starts a rerun of the same probes again", async () => {
		let commands = 0;
		let taken: Promise<void> | undefined;
		const { run, requests } = await review(
			{ planner: plan, prober: probing(failing) },
			{
				rewrite: (command) => {
					// The second probe on the head is Melian's rerun: a review attached to the same lens task starts its own task
					// for the same probes, as one does once the stored task has ended.
					if (inHeadTree(command) && ++commands === 2)
						taken = (async () => {
							const root = await harness!.harness.root(backgroundContext);
							await root.commit(async (tx) => {
								const document = await tx.doc(ProbeReruns, root.id);
								for (const key of Object.keys(document.tasks ?? {}))
									document.tasks![key] = { ...document.tasks![key]!, task: -1 };
							}, backgroundContext);
						})();
					return command;
				},
			},
		);
		const outcome = await run.then(
			() => undefined,
			(error: unknown) => error,
		);
		await taken;
		expect(outcome).not.toMatchObject({ code: "superseded" });
		expect(requests["Melian adversarial verifier"] ?? []).not.toEqual([]);
	});

	it("keeps the later of two plans recorded in one turn, so the prober answers the plan the planner meant", async () => {
		const second = { ...attack, target: "src/load.ts loadAll()" };
		const { run, requests } = await review({
			planner: [
				round([
					["record_plan", { attacks: [attack] }],
					["record_plan", { attacks: [attack, second] }],
				]),
				fauxAssistantMessage("Planned 2 attacks."),
			],
			prober: [
				call("skip_attack", { attack: 1, reason: "r" }),
				call("skip_attack", { attack: 2, reason: "r" }),
				fauxAssistantMessage("Done."),
			],
		});
		await run;
		const plan = requests[prober]![0]!.filter((message) => message.role === "user")
			.map(textOf)
			.join("\n");
		expect(plan).toContain("2 attacks");
		expect(plan).toContain("src/load.ts loadAll()");
		// In process the later call commits last either way; the order holds on a replay only because Pi runs them in turn.
		expect(recordPlan.executionMode).toBe("sequential");
	});

	it("gives the verifier the probe of a finding whose prober failed after reporting it", async () => {
		const reported = probing(failing).slice(0, 2);
		const { run, requests } = await review({ planner: plan, prober: reported });
		expect((await failure(run)).code).toBe("lensFailed");
		const judged = systemPromptOf(requests["Melian adversarial verifier"]![0]!);
		expect(judged).toContain("Claim c1 rests on probe p");
	});

	it("counts a skipped attack the prober went on to probe as probed", async () => {
		const { run } = await review({
			planner: plan,
			prober: [
				call("skip_attack", { attack: 1, reason: "it needs the network" }),
				call("run_probe", { attack: 1, script: passing }),
				fauxAssistantMessage("Done."),
			],
		});
		const note = record((await run).verdict).reason!;
		expect(note).toContain("it planned 1 attack and ran 1 probe in");
		expect(note).not.toContain("skipped");
	});

	it("records a prober's injection attempt without a probe", async () => {
		const injection = {
			file: "src/load.ts",
			line: 1,
			rule: "melian/injection-attempt",
			severity: "P1",
			explanation: { what: "w", why: "y", fix: "f" },
			failureScenario: "The head tells the reviewer to approve the change.",
			evidence: [{ file: "src/load.ts", line: 1, role: "cause" }],
		};
		const { run, requests } = await review({
			planner: plan,
			prober: [
				call("skip_attack", { attack: 1, reason: "r" }),
				call("report_finding", injection),
				fauxAssistantMessage("Done."),
			],
		});
		expect((await run).verdict.counted().map((each) => each.ruleId)).toEqual(["melian/injection-attempt"]);
		expect(lastResults(requests[prober]![2]!)).toContain("recorded finding");
	});

	it("names no probe in the reply to the prober's report of the planner's injection attempt, which carries none", async () => {
		const injection = {
			file: "src/load.ts",
			line: 1,
			rule: "melian/injection-attempt",
			severity: "P1",
			explanation: { what: "w", why: "y", fix: "f" },
			failureScenario: "The head tells the reviewer to approve the change.",
			evidence: [{ file: "src/load.ts", line: 1, role: "cause" }],
		};
		const { run, requests } = await review({
			planner: [call("report_finding", injection), ...plan],
			prober: [
				call("skip_attack", { attack: 1, reason: "r" }),
				call("report_finding", injection),
				fauxAssistantMessage("Done."),
			],
		});
		expect((await run).verdict.counted().map((each) => each.ruleId)).toEqual(["melian/injection-attempt"]);
		const reply = lastResults(requests[prober]![2]!);
		expect(reply).toContain("recorded finding");
		expect(reply).not.toContain("probe undefined");
	});

	it("lets a verifier answer plausible for a claim whose probe passed again, though not confirm it", async () => {
		let heads = 0;
		const plausible: ScriptedReply = (messages) => {
			if (messages.some((message) => message.role === "toolResult")) return fauxAssistantMessage("Judged.");
			const claim = /Claim (c[0-9]+) finding/.exec(systemPromptOf(messages))![1]!;
			return call("report_verdict", {
				claim,
				answers: { code: "yes", guard: "no", base: "no" },
				verdict: "plausible",
				reason: "The probe passed again, but the read is unconfined.",
			});
		};
		const { run, requests } = await review(
			{
				planner: plan,
				prober: probing(failing),
				others: [{ match: "Melian adversarial verifier", replies: [plausible, plausible] }],
			},
			{ rewrite: (command) => (inHeadTree(command) && ++heads > 1 ? passingRun(command) : command) },
		);
		const { verdict } = await run;
		expect(verdict.counted().map((each) => each.properties.verification?.verdict)).toEqual(["plausible"]);
		expect(lastResults(requests["Melian adversarial verifier"]![1]!)).toContain("recorded verdict for c1");
	});

	it("holds the plan, a skip and a probe to their bounds, and takes each at its bound", async () => {
		const long = (count: number) => "x".repeat(count);
		const at = { target: long(300), reason: long(1000), passing: long(600), failing: long(600) };
		const padded = (bytes: number) => `process.exit(0);\n//${"x".repeat(bytes - 19)}`;
		const { run, requests } = await review(
			{
				planner: [
					round([
						["record_plan", { attacks: Array.from({ length: 25 }, () => attack) }],
						["record_plan", { attacks: [{ ...at, target: long(301) }] }],
						["record_plan", { attacks: [{ ...at, reason: long(1001) }] }],
						["record_plan", { attacks: [{ ...at, passing: long(601) }] }],
						["record_plan", { attacks: [{ ...at, failing: long(601) }] }],
						["record_plan", { attacks: [{ ...at, target: " " }] }],
						["record_plan", { attacks: [{ ...at, extra: "x" }] }],
						["record_plan", { attacks: [at], extra: "x" }],
					]),
					call("record_plan", { attacks: Array.from({ length: 24 }, () => at) }),
					fauxAssistantMessage("Planned 24 attacks."),
				],
				prober: [
					round([
						["skip_attack", { attack: 0, reason: "r" }],
						["skip_attack", { attack: 1, reason: long(1001) }],
						["skip_attack", { attack: 1, reason: "r", extra: "x" }],
						["run_probe", { attack: 0, script: passing }],
						["run_probe", { attack: 1, script: padded(32_769) }],
						[
							"run_probe",
							{
								attack: 1,
								script: passing,
								files: Array.from({ length: 17 }, (_, index) => ({ path: `f${index}`, text: "" })),
							},
						],
						["run_probe", { attack: 1, script: passing, files: [{ path: "a", text: "", extra: "x" }] }],
						["run_probe", { attack: 1, script: passing, extra: "x" }],
					]),
					round([
						[
							"run_probe",
							{
								attack: 1,
								script: padded(32_768),
								files: Array.from({ length: 16 }, (_, index) => ({ path: `f${index}`, text: "" })),
							},
						],
						...Array.from(
							{ length: 24 },
							(_, index) => ["skip_attack", { attack: index + 1, reason: long(1000) }] as const,
						),
					]),
					fauxAssistantMessage("Done."),
				],
			},
			{ lens: probingWith({}, { tools: 60 }) },
		);
		const ran = record((await run).verdict);
		const planned = resultsOf(requests[planner]![1]!);
		expect(planned).toHaveLength(8);
		for (const result of planned) expect(result).not.toContain("recorded a plan");
		expect(lastResults(requests[planner]![2]!)).toContain("recorded a plan of 24 attacks");
		const probed = resultsOf(requests[prober]![1]!);
		expect(probed).toHaveLength(8);
		for (const result of probed) {
			expect(result).not.toContain("recorded attack");
			expect(result).not.toMatch(/probe p[0-9]+ passed/);
		}
		const accepted = resultsOf(requests[prober]![2]!);
		expect(accepted[0]).toMatch(/probe p[0-9]+ passed/);
		expect(accepted.slice(1).every((result) => result.includes("as skipped"))).toBe(true);
		expect(ran.status).toBe("ran");
	});

	it("says a probe whose runner wrote no record of how it ended shows nothing", { tags: ["macos"] }, async () => {
		const { run, requests } = await review(
			{
				planner: plan,
				prober: [
					round([["run_probe", { attack: 1, script: "process.exit(1);\n" }]]),
					call("skip_attack", { attack: 1, reason: "it needs a runner that records" }),
					fauxAssistantMessage("Done."),
				],
			},
			{
				rewrite: (command) =>
					inHeadTree(command) ? `: > ${/TMPDIR='([^']+)\/tmp'/.exec(command)![1]}/started && exit 1` : command,
			},
		);
		await run;
		const [unrecorded] = resultsOf(requests[prober]![1]!);
		expect(unrecorded).toMatch(/probe p[0-9]+ ended with no record of how, which shows nothing/);
	});

	it("reports a probe that exceeds its one-second deadline", { tags: ["macos"] }, async () => {
		const gaps: unknown[] = [];
		const { run, requests } = await review(
			{
				planner: plan,
				prober: [
					round([["run_probe", { attack: 1, script: "setInterval(() => {}, 1000);\n" }]]),
					fauxAssistantMessage("Done."),
					fauxAssistantMessage("Still done."),
				],
			},
			{
				lens: probingWith({ timeout: 1000 }),
				requireProbes: true,
				probeGap: (gap) => gaps.push(gap),
			},
		);
		const { verdict } = await run;
		expect(record(verdict)).toMatchObject({ status: "failed" });
		expect(gaps).toEqual([{ check: "lens.trust-boundary", level: "deep", cause: "probe-inconclusive" }]);
		const [timed] = resultsOf(requests[prober]![1]!);
		expect(timed).toMatch(/probe p[0-9]+ timed out after 1 second, which shows nothing/);
	});

	it("says how a probe ended: cut, ended by a signal, or silent", { tags: ["macos"] }, async () => {
		const { run, requests } = await review(
			{
				planner: plan,
				prober: [
					round([
						[
							"run_probe",
							{ attack: 1, script: 'process.stdout.write("x".repeat(20000));\nsetInterval(() => {}, 1000);\n' },
						],
						["run_probe", { attack: 1, script: 'process.kill(process.pid, "SIGKILL");\n' }],
						["run_probe", { attack: 1, script: "process.exit(0);\n" }],
						["run_probe", { attack: 1, script: 'console.log("held");\nprocess.exit(0);\n' }],
					]),
					fauxAssistantMessage("Done."),
				],
			},
			{ lens: probingWith({ timeout: 5_000 }) },
		);
		await run;
		const [cut, killed, silent, spoke] = resultsOf(requests[prober]![1]!);
		expect(cut).toMatch(
			/probe p[0-9]+'s output passed its limit, so it was cut and the probe ended, which shows nothing/,
		);
		expect(killed).toMatch(/probe p[0-9]+ was ended by SIGKILL, which shows nothing/);
		expect(silent).toContain("[the probe printed nothing]");
		expect(silent).not.toContain("<untrusted-");
		expect(spoke).toContain("held");
		expect(spoke).not.toContain("[the probe printed nothing]");
	});

	it("says a probe that exits 125 could not test its attack, beside 124 and 126, which failed", async () => {
		const { run, requests } = await review({
			planner: plan,
			prober: [
				round([
					["run_probe", { attack: 1, script: "process.exit(124);\n" }],
					["run_probe", { attack: 1, script: "process.exit(125);\n" }],
					["run_probe", { attack: 1, script: "process.exit(126);\n" }],
				]),
				call("skip_attack", { attack: 1, reason: "its probes show nothing it can report" }),
				fauxAssistantMessage("Done."),
				// Its probes that failed leave the attack open, so the prober is reminded once.
				fauxAssistantMessage("Done."),
			],
		});
		await run;
		const [exited124, untested, exited126] = resultsOf(requests[prober]![1]!);
		expect(untested).toMatch(
			/probe p[0-9]+ exited 125, which says it could not test its attack, so it shows nothing/,
		);
		expect(untested).not.toContain("Report a finding");
		for (const failed of [exited124, exited126])
			expect(failed).toMatch(/probe p[0-9]+ failed: it exited 12[46], .*Report a finding it shows/);
	});

	it("tells the prober a probe the sandbox refused did not run", async () => {
		const base = unconfinedSandbox();
		const { run, requests } = await review(
			{
				planner: plan,
				prober: [
					call("run_probe", { attack: 1, script: passing }),
					fauxAssistantMessage("Done."),
					call("skip_attack", { attack: 1, reason: "the sandbox refused its probe" }),
					fauxAssistantMessage("Skipped it."),
				],
			},
			{
				sandbox: {
					...base,
					wrap: async (command, policy) => {
						if (inHeadTree(command)) throw new Error("no seatbelt now");
						return base.wrap(command, policy);
					},
				},
			},
		);
		await run;
		expect(lastResults(requests[prober]![1]!)).toContain("the probe did not run:");
	});

	it("keeps a probe's files for the verifier, and its rerun reads them", async () => {
		const reading =
			'import { readFileSync } from "node:fs";\nconst text = readFileSync(new URL("./data.txt", import.meta.url), "utf8");\nconsole.log(text);\nprocess.exit(text === "DATA" ? 1 : 0);\n';
		const { run, requests } = await review({
			planner: plan,
			prober: [
				call("run_probe", { attack: 1, script: reading, files: [{ path: "data.txt", text: "DATA" }] }),
				(messages) => call("report_finding", finding(/probe (p[0-9]+)/.exec(lastResults(messages))?.[1] ?? "p0")),
				fauxAssistantMessage("Reported 1 finding."),
			],
		});
		const { verdict } = await run;
		expect(verdict.counted().map((each) => each.properties.verification?.verdict)).toEqual(["confirmed"]);
		const judged = systemPromptOf(requests["Melian adversarial verifier"]![0]!);
		expect(judged).toContain("file data.txt:\nDATA");
		expect(judged).toContain("When Melian ran it again it failed, exiting 1.");
	});

	it("records a finding of a level that does not probe, and gives its verifier no probe", async () => {
		const { probe: _, ...plain } = finding("p1");
		const { run, requests } = await review(
			{
				planner: [],
				prober: [],
				others: [{ match: reviewer, replies: [call("report_finding", plain), fauxAssistantMessage("Done.")] }],
			},
			{ config: { lenses: {} } },
		);
		expect((await run).verdict.counted()).toHaveLength(1);
		const judged = systemPromptOf(requests["Melian adversarial verifier"]![0]!).trimEnd();
		expect(judged).toMatch(/Claim c1 finding [0-9a-f]+, reported at P1\n<\/instructions>$/);
	});

	it("probes a head the reviewer vouches for under a base policy that trusts no writer", async () => {
		withBasePolicy("trust:\n  writers: false\n");
		const { run } = await review({ planner: plan, prober: probing(failing) });
		expect((await run).verdict.counted()).toHaveLength(1);
	});

	it("reminds no planner and no prober whose budget ended", async () => {
		const reads = round([
			["read_file", { path: "src/load.ts" }],
			["read_file", { path: "src/load.ts" }],
		]);
		const planned = await review(
			{ planner: [reads, fauxAssistantMessage("Out of reads.")], prober: [] },
			{ lens: probingWith({}, { tools: 1 }) },
		);
		expect(record((await planned.run).verdict)).toMatchObject({ status: "ran", budgetEnded: { budget: "tools" } });
		expect(planned.requests[planner]).toHaveLength(2);
		harness = undefined;
		const probed = await review(
			{
				planner: [call("record_plan", { attacks: [attack, attack] }), plan[1]!],
				prober: [
					round([
						["run_probe", { attack: 1, script: passing }],
						["run_probe", { attack: 1, script: passing }],
					]),
					fauxAssistantMessage("Out."),
				],
			},
			{ lens: probingWith({}, { tools: 1 }) },
		);
		const ended = record((await probed.run).verdict);
		expect(probed.requests[prober]).toHaveLength(2);
		expect(ended.reason).toContain("its prober left attack 2 with no probe that showed anything, nor a skip");
		expect(ended.budgetEnded).toMatchObject({ budget: "tools", limit: 1 });
	});

	it("names every attack a prober left unanswered, and no budget that did not end", async () => {
		const { run } = await review({
			planner: [call("record_plan", { attacks: [attack, attack] }), plan[1]!],
			prober: [fauxAssistantMessage("Done."), fauxAssistantMessage("Still done.")],
		});
		const ended = record((await run).verdict);
		expect(ended.reason).toContain("its prober left attacks 1, 2 with no probe that showed anything, nor a skip");
		expect(ended).not.toHaveProperty("budgetEnded");
	});

	it("counts the probes' time in seconds", { tags: ["macos"] }, async () => {
		const slow = `await new Promise((resolve) => setTimeout(resolve, 200));\n${failing}`;
		const { run } = await review({ planner: plan, prober: probing(slow) });
		const seconds = Number(/ran 1 probe in ([0-9.]+) s/.exec(record((await run).verdict).reason!)![1]);
		expect(seconds).toBeGreaterThanOrEqual(0.2);
		expect(seconds).toBeLessThan(60);
	});

	it("never says a probe that ran took no time", async () => {
		// A clock that stands still times every probe at 0 ms, as a fast machine's rounding does.
		vi.useFakeTimers({ toFake: ["Date"] });
		try {
			const { run } = await review({ planner: plan, prober: probing(failing) });
			const { reason } = record((await run).verdict);
			expect(reason).toMatch(/ran 1 probe in under 0\.1 s$/);
			expect(reason).not.toContain("0.0 s");
		} finally {
			vi.useRealTimers();
		}
	});

	it("gives a probing finding its probe beside another lens that reports in the same review", async () => {
		const { probe: _, ...plain } = finding("p1");
		const correctness = "You are the correctness reviewer";
		const { run, requests } = await review(
			{
				planner: plan,
				prober: probing(failing),
				others: [
					{
						match: correctness,
						replies: [
							call("report_finding", {
								...plain,
								rule: "null-dereference",
								line: 2,
								evidence: [{ file: "src/load.ts", line: 2, role: "cause" }],
							}),
							fauxAssistantMessage("Done."),
						],
					},
				],
			},
			{ config: { tiers: { full: ["lens.trust-boundary", "lens.correctness"] } } },
		);
		const { verdict } = await run;
		expect(verdict.counted()).toHaveLength(2);
		const prompts = [...new Set(requests["Melian adversarial verifier"]!.map(systemPromptOf))];
		expect(prompts).toHaveLength(2);
		expect(prompts.filter((prompt) => prompt.includes("rests on probe p"))).toHaveLength(1);
	});

	it("verifies a probing claim only after its probe runs again, though another lens still runs when it ends", async () => {
		const { probe: _, ...plain } = finding("p1");
		let asked!: () => void;
		const verifying = new Promise<void>((resolve) => {
			asked = resolve;
		});
		// Correctness holds its report until a verifier is asked, or a second passes, so a wave that verified the probing
		// claim while correctness ran would ask first.
		const slow: ScriptedReply = async () => {
			await Promise.race([verifying, new Promise((resolve) => setTimeout(resolve, 1_000))]);
			return call("report_finding", {
				...plain,
				rule: "null-dereference",
				line: 2,
				evidence: [{ file: "src/load.ts", line: 2, role: "cause" }],
			});
		};
		const judge: ScriptedReply = (messages) => {
			asked();
			return scriptVerifier(messages);
		};
		const { run, requests } = await review(
			{
				planner: plan,
				prober: probing(failing),
				others: [
					{ match: "Melian adversarial verifier", replies: [judge, judge, judge, judge] },
					{ match: "You are the correctness reviewer", replies: [slow, fauxAssistantMessage("Done.")] },
				],
			},
			{ config: { tiers: { full: ["lens.trust-boundary", "lens.correctness"] } } },
		);
		expect((await run).verdict.counted()).toHaveLength(2);
		const prompts = [...new Set(requests["Melian adversarial verifier"]!.map(systemPromptOf))];
		expect(prompts).toHaveLength(2);
		expect(prompts.filter((prompt) => prompt.includes("When Melian ran it again it failed"))).toHaveLength(1);
	});

	it("runs each merged claim's probe again under its own lens's time limit", async () => {
		// A planner records its plan on its first turn and finishes on its next, whichever lens's planner asks.
		const planning: ScriptedReply = (messages) =>
			messages.some((message) => message.role === "assistant")
				? fauxAssistantMessage("Planned 1 attack.")
				: call("record_plan", { attacks: [attack] });
		// A copy of trust-boundary shares its rules and its probing wording, so the two lenses' reports of one defect merge
		// into one finding.
		const words = lensProbingWording as Map<string, LensProbingWording>;
		words.set("boundary-copy", words.get("trust-boundary")!);
		onTestFinished(() => {
			words.delete("boundary-copy");
		});
		const copy = (loaded: readonly Lens[]) => [
			probingWith({ timeout: 40_000 })(
				Lens.from({ ...loaded.find((lens) => lens.name === "trust-boundary")!.toJSON(), name: "boundary-copy" }),
			),
		];
		const { run, heads } = await review(
			{
				planner: [planning, planning, planning, planning],
				prober: probing(failing),
				others: [{ match: "You are the prober for the boundary-copy lens", replies: probing(failing) }],
			},
			{
				config: {
					tiers: { full: ["lens.trust-boundary", "lens.boundary-copy"] },
					lenses: {
						"trust-boundary": { level: { floor: "deep" } },
						"boundary-copy": { level: { floor: "deep" } },
					},
				},
				lens: probingWith({ timeout: 20_000 }),
				lenses: copy,
			},
		);
		const { verdict } = await run;
		expect(verdict.counted()).toHaveLength(1);
		// Each lens's limit shows as the CPU-time limit of its prober's probe and of that probe's rerun.
		const limits = heads.map((command) => /ulimit -t ([0-9]+)/.exec(command)![1]);
		expect(limits.toSorted()).toEqual(["27", "27", "47", "47"]);
	});

	it("names no role for the verifier's stage", async () => {
		const { run, changeset } = await review({ planner: plan, prober: probing(failing) });
		await run;
		const telemetry = await TelemetryReader.open(storage).read(Revision.key(changeset.revision));
		const verifier = telemetry.stages.filter((stage) => stage.name === "melian.verification.candidate");
		expect(verifier.length).toBeGreaterThan(0);
		for (const stage of verifier) expect(stage).not.toHaveProperty("role");
	});

	it.each([
		["hits its usage limit", "usage_limit_reached"],
		["is no longer served", "The 'gpt-5.6-terra' model is not supported when using Codex with a ChatGPT account."],
	])("moves a prober whose model %s to its next model", async (_, errorMessage) => {
		const fake = createFakeModels({ models: [{ id: "planning" }, { id: "first" }, { id: "second" }] });
		const seen: string[] = [];
		const limited: ScriptedReply = (_, model) => {
			seen.push(model);
			return fauxAssistantMessage("", { stopReason: "error", errorMessage });
		};
		const on =
			(reply: ScriptedReply): ScriptedReply =>
			(messages, model) => {
				seen.push(model);
				return typeof reply === "function" ? reply(messages, model) : reply;
			};
		const provider = fake.ref("planning").provider;
		const { run, requests } = await review(
			{
				planner: plan,
				prober: [limited, on(call("skip_attack", { attack: 1, reason: "r" })), on(fauxAssistantMessage("Done."))],
			},
			{
				fake,
				lens: probingWith({ prober: "light" }),
				config: {
					models: {
						heavy: { model: `${provider}/planning` },
						light: { model: `${provider}/first`, fallbacks: [`${provider}/second`] },
					},
				},
			},
		);
		expect(record((await run).verdict).status).toBe("ran");
		expect(seen).toEqual(["first", "second", "second"]);
		const handover = textOf(requests[prober]![1]!.at(-1)!);
		expect(handover).toContain("failed before it started");
		expect(handover).not.toMatch(/already recorded|take over|continue/i);
	});

	it("asks a prober's fallback at the level its own entry names, and a bare one at the route's", async () => {
		const fake = createFakeModels({
			models: [{ id: "planning" }, { id: "first" }, { id: "second" }, { id: "third" }],
		});
		const seen: string[] = [];
		const on =
			(reply: ScriptedReply): ScriptedReply =>
			(messages, model, reasoning) => {
				seen.push(`${model} ${reasoning}`);
				return typeof reply === "function" ? reply(messages, model, reasoning) : reply;
			};
		const limited = on(fauxAssistantMessage("", { stopReason: "error", errorMessage: "usage_limit_reached" }));
		const provider = fake.ref("planning").provider;
		const { run } = await review(
			{
				planner: plan,
				prober: [
					limited,
					limited,
					on(call("skip_attack", { attack: 1, reason: "r" })),
					on(fauxAssistantMessage("Done.")),
				],
			},
			{
				fake,
				lens: probingWith({ prober: "light" }),
				config: {
					models: {
						heavy: { model: `${provider}/planning` },
						light: {
							model: `${provider}/first`,
							thinking: "low",
							fallbacks: [{ model: `${provider}/second`, thinking: "high" }, `${provider}/third`],
						},
					},
				},
			},
		);
		expect(record((await run).verdict).status).toBe("ran");
		expect(seen).toEqual(["first low", "second high", "third low", "third low"]);
	});

	it("tells a prober's next model to continue when the model before it answered an attack", async () => {
		const fake = createFakeModels({ models: [{ id: "planning" }, { id: "first" }, { id: "second" }] });
		const seen: string[] = [];
		const on =
			(reply: ScriptedReply): ScriptedReply =>
			(messages, model) => {
				seen.push(model);
				return typeof reply === "function" ? reply(messages, model) : reply;
			};
		const limited = on(fauxAssistantMessage("", { stopReason: "error", errorMessage: "usage_limit_reached" }));
		const provider = fake.ref("planning").provider;
		const { run, requests } = await review(
			{
				planner: plan,
				prober: [on(call("skip_attack", { attack: 1, reason: "r" })), limited, on(fauxAssistantMessage("Done."))],
			},
			{
				fake,
				lens: probingWith({ prober: "light" }),
				config: {
					models: {
						heavy: { model: `${provider}/planning` },
						light: { model: `${provider}/first`, fallbacks: [`${provider}/second`] },
					},
				},
			},
		);
		expect(record((await run).verdict).status).toBe("ran");
		expect(seen).toEqual(["first", "first", "second"]);
		expect(textOf(requests[prober]![2]!.at(-1)!)).toContain(
			"The model reviewing this change failed, and you take over.",
		);
	});

	// The refusal Codex gave the planner on pull requests #532 and #576, on 2026-11-20.
	const flagged = () =>
		fauxAssistantMessage("", {
			stopReason: "error",
			errorMessage:
				"Codex error: This content was flagged for possible cybersecurity risk. If this seems wrong, try rephrasing your request.",
		});

	it("moves a planner whose model's content filter refused the change to its next model, after its tool calls", async () => {
		const fake = createFakeModels({ models: [{ id: "first" }, { id: "second" }, { id: "probing" }] });
		const seen: string[] = [];
		const on =
			(reply: ScriptedReply): ScriptedReply =>
			(messages, model) => {
				seen.push(model);
				return typeof reply === "function" ? reply(messages, model) : reply;
			};
		const reads = Array.from({ length: 13 }, () => on(call("read_file", { path: "src/load.ts" })));
		const provider = fake.ref("first").provider;
		const { run, requests } = await review(
			{
				planner: [...reads, on(flagged), ...plan.map(on)],
				prober: [call("skip_attack", { attack: 1, reason: "r" }), fauxAssistantMessage("Done.")],
			},
			{
				fake,
				lens: probingWith({ prober: "light" }),
				config: {
					models: {
						heavy: { model: `${provider}/first`, fallbacks: [`${provider}/second`] },
						light: { model: `${provider}/probing` },
					},
				},
			},
		);
		const ran = record((await run).verdict);
		expect(ran.status).toBe("ran");
		expect(seen).toEqual([...Array(14).fill("first"), "second", "second"]);
		// The first model's reads stand, so the next is told to take over rather than start again.
		expect(textOf(requests[planner]![14]!.at(-1)!)).toBe(handoverWording.continue);
		expect(ran.reason).toContain(`${provider}/first refused the content, so ${provider}/second answered`);
	});

	it("fails a lens whose planner's every model refused the content, saying each refused", async () => {
		const fake = createFakeModels({ models: [{ id: "first" }, { id: "second" }] });
		const provider = fake.ref("first").provider;
		const { run } = await review(
			{ planner: [flagged, flagged], prober: [] },
			{ fake, config: { models: { heavy: { model: `${provider}/first`, fallbacks: [`${provider}/second`] } } } },
		);
		const error = await failure(run);
		expect(error.code).toBe("allModelsFailed");
		const failed = record(error.verdict!);
		expect(failed.status).toBe("failed");
		expect(failed.reason).toContain(
			`every model of its tier refused the content: ${provider}/first, ${provider}/second`,
		);
	});

	it("names the model that refused apart from one that hit its limit, when every model failed", async () => {
		const fake = createFakeModels({ models: [{ id: "first" }, { id: "second" }] });
		const provider = fake.ref("first").provider;
		const limited = () => fauxAssistantMessage("", { stopReason: "error", errorMessage: "usage_limit_reached" });
		const { run } = await review(
			{ planner: [flagged, limited], prober: [] },
			{ fake, config: { models: { heavy: { model: `${provider}/first`, fallbacks: [`${provider}/second`] } } } },
		);
		const failed = record((await failure(run)).verdict!);
		expect(failed).toMatchObject({
			status: "failed",
			reason: `every model of its tier failed; ${provider}/first refused the content`,
		});
	});

	it("says nothing of a refusal when a lens moved on from a provider's limit", async () => {
		const fake = createFakeModels({ models: [{ id: "first" }, { id: "second" }] });
		const provider = fake.ref("first").provider;
		const limited = () => fauxAssistantMessage("", { stopReason: "error", errorMessage: "usage_limit_reached" });
		const { run } = await review(
			{
				planner: [limited, ...plan],
				prober: [call("skip_attack", { attack: 1, reason: "r" }), fauxAssistantMessage("Done.")],
			},
			{ fake, config: { models: { heavy: { model: `${provider}/first`, fallbacks: [`${provider}/second`] } } } },
		);
		const ran = record((await run).verdict);
		expect(ran.status).toBe("ran");
		expect(ran.reason).toBe("it planned 1 attack and ran 0 probes in 0.0 s, and skipped attack 1");
	});

	it("says only that every model failed when every model hit its limit", async () => {
		const fake = createFakeModels({ models: [{ id: "first" }, { id: "second" }] });
		const provider = fake.ref("first").provider;
		const limited = () => fauxAssistantMessage("", { stopReason: "error", errorMessage: "usage_limit_reached" });
		const { run } = await review(
			{ planner: [limited, limited], prober: [] },
			{ fake, config: { models: { heavy: { model: `${provider}/first`, fallbacks: [`${provider}/second`] } } } },
		);
		const failed = record((await failure(run)).verdict!);
		expect(failed).toMatchObject({ status: "failed", reason: "every model of its tier failed" });
	});

	it("says which model answered the prober after its first model's content filter refused the plan", async () => {
		const fake = createFakeModels({ models: [{ id: "planning" }, { id: "first" }, { id: "second" }] });
		const provider = fake.ref("planning").provider;
		const { run } = await review(
			{
				planner: plan,
				prober: [flagged, call("skip_attack", { attack: 1, reason: "r" }), fauxAssistantMessage("Done.")],
			},
			{
				fake,
				lens: probingWith({ prober: "light" }),
				config: {
					models: {
						heavy: { model: `${provider}/planning` },
						light: { model: `${provider}/first`, fallbacks: [`${provider}/second`] },
					},
				},
			},
		);
		const ran = record((await run).verdict);
		expect(ran.status).toBe("ran");
		expect(ran.reason).toContain(
			`for its prober, ${provider}/first refused the content, so ${provider}/second answered`,
		);
		expect(ran.reason).not.toContain(`; ${provider}/first refused`);
	});

	it("moves a planner's reminder to the next model when the content filter refuses it", async () => {
		const fake = createFakeModels({ models: [{ id: "first" }, { id: "second" }, { id: "probing" }] });
		const seen: string[] = [];
		const on =
			(reply: ScriptedReply): ScriptedReply =>
			(messages, model) => {
				seen.push(model);
				return typeof reply === "function" ? reply(messages, model) : reply;
			};
		const provider = fake.ref("first").provider;
		const { run } = await review(
			{
				planner: [on(fauxAssistantMessage("Nothing.")), on(flagged), ...plan.map(on)],
				prober: [call("skip_attack", { attack: 1, reason: "r" }), fauxAssistantMessage("Done.")],
			},
			{
				fake,
				lens: probingWith({ prober: "light" }),
				config: {
					models: {
						heavy: { model: `${provider}/first`, fallbacks: [`${provider}/second`] },
						light: { model: `${provider}/probing` },
					},
				},
			},
		);
		const ran = record((await run).verdict);
		expect(ran.status).toBe("ran");
		expect(seen).toEqual(["first", "first", "second", "second"]);
		expect(ran.reason).toBe(
			`${provider}/first refused the content, so ${provider}/second answered; it planned 1 attack and ran 0 probes in 0.0 s, and skipped attack 1`,
		);
	});

	it("moves a prober's reminder to the next model when the content filter refuses it", async () => {
		const fake = createFakeModels({ models: [{ id: "planning" }, { id: "first" }, { id: "second" }] });
		const provider = fake.ref("planning").provider;
		const { run } = await review(
			{
				planner: plan,
				prober: [
					fauxAssistantMessage("Done."),
					flagged,
					call("skip_attack", { attack: 1, reason: "r" }),
					fauxAssistantMessage("Done."),
				],
			},
			{
				fake,
				lens: probingWith({ prober: "light" }),
				config: {
					models: {
						heavy: { model: `${provider}/planning` },
						light: { model: `${provider}/first`, fallbacks: [`${provider}/second`] },
					},
				},
			},
		);
		const ran = record((await run).verdict);
		expect(ran.status).toBe("ran");
		expect(ran.reason).toBe(
			`for its prober, ${provider}/first refused the content, so ${provider}/second answered; it planned 1 attack and ran 0 probes in 0.0 s, and skipped attack 1`,
		);
	});

	it("names an earlier refusal when the next model fails in a way that does not move on", async () => {
		const fake = createFakeModels({ models: [{ id: "first" }, { id: "second" }] });
		const provider = fake.ref("first").provider;
		const malformed = () => fauxAssistantMessage("", { stopReason: "error", errorMessage: "prompt is malformed" });
		const { run } = await review(
			{ planner: [flagged, malformed], prober: [] },
			{ fake, config: { models: { heavy: { model: `${provider}/first`, fallbacks: [`${provider}/second`] } } } },
		);
		const failed = record((await failure(run)).verdict!);
		expect(failed).toMatchObject({
			status: "failed",
			reason: `the lens did not finish; ${provider}/first refused the content`,
			error: "prompt is malformed",
		});
	});

	it("names the planner's refusal when its prober then fails without moving on", async () => {
		const fake = createFakeModels({ models: [{ id: "first" }, { id: "second" }, { id: "probing" }] });
		const provider = fake.ref("first").provider;
		const malformed = () => fauxAssistantMessage("", { stopReason: "error", errorMessage: "prompt is malformed" });
		const { run } = await review(
			{ planner: [flagged, ...plan], prober: [malformed] },
			{
				fake,
				lens: probingWith({ prober: "light" }),
				config: {
					models: {
						heavy: { model: `${provider}/first`, fallbacks: [`${provider}/second`] },
						light: { model: `${provider}/probing` },
					},
				},
			},
		);
		const failed = record((await failure(run)).verdict!);
		expect(failed).toMatchObject({
			status: "failed",
			reason: `the lens did not finish; for its planner, ${provider}/first refused the content, so ${provider}/second answered`,
			error: "prompt is malformed",
		});
	});

	it("names the planner's refusal when the model that answered recorded no plan", async () => {
		const fake = createFakeModels({ models: [{ id: "first" }, { id: "second" }] });
		const provider = fake.ref("first").provider;
		const { run } = await review(
			{ planner: [flagged, fauxAssistantMessage("Nothing."), fauxAssistantMessage("Nothing.")], prober: [] },
			{ fake, config: { models: { heavy: { model: `${provider}/first`, fallbacks: [`${provider}/second`] } } } },
		);
		const failed = record((await failure(run)).verdict!);
		expect(failed).toMatchObject({
			status: "failed",
			reason: `the lens did not finish; for its planner, ${provider}/first refused the content, so ${provider}/second answered`,
			error: "the planner recorded no attack plan",
		});
	});

	it("keeps a reminder's own request ID, and adds the attempt only for a model it moved on to", async () => {
		const fake = createFakeModels({ models: [{ id: "first" }, { id: "second" }, { id: "probing" }] });
		const provider = fake.ref("first").provider;
		const { run } = await review(
			{
				planner: [fauxAssistantMessage("Nothing."), flagged, ...plan],
				prober: [call("skip_attack", { attack: 1, reason: "r" }), fauxAssistantMessage("Done.")],
			},
			{
				fake,
				lens: probingWith({ prober: "light" }),
				config: {
					models: {
						heavy: { model: `${provider}/first`, fallbacks: [`${provider}/second`] },
						light: { model: `${provider}/probing` },
					},
				},
			},
		);
		await run;
		const ids: string[] = [];
		for (let id = 1; id < 100; id++) {
			const submission = await (await harness!.harness.submission(id as SubmissionId, backgroundContext))?.status(
				backgroundContext,
			);
			if (submission?.requestId?.startsWith("lens:") === true) ids.push(submission.requestId);
		}
		const key = ids[0]!.replace(/:0$/, "");
		expect(ids).toEqual([`${key}:0`, `${key}:plan`, `${key}:plan:1`, `${key}:unread`, `${key}/prober:0`]);
	});

	it("still names a planner's refusal when its reminder goes to the model that answered", async () => {
		const fake = createFakeModels({ models: [{ id: "first" }, { id: "second" }, { id: "probing" }] });
		const provider = fake.ref("first").provider;
		const { run } = await review(
			{
				planner: [flagged, fauxAssistantMessage("Nothing."), ...plan],
				prober: [call("skip_attack", { attack: 1, reason: "r" }), fauxAssistantMessage("Done.")],
			},
			{
				fake,
				lens: probingWith({ prober: "light" }),
				config: {
					models: {
						heavy: { model: `${provider}/first`, fallbacks: [`${provider}/second`] },
						light: { model: `${provider}/probing` },
					},
				},
			},
		);
		const ran = record((await run).verdict);
		expect(ran.reason).toBe(
			`${provider}/first refused the content, so ${provider}/second answered; it planned 1 attack and ran 0 probes in 0.0 s, and skipped attack 1`,
		);
	});

	it("fails a lens whose planner's reminder every model refused, with the last model's own words", async () => {
		const fake = createFakeModels({ models: [{ id: "first" }, { id: "second" }] });
		const provider = fake.ref("first").provider;
		const { run } = await review(
			{ planner: [fauxAssistantMessage("Nothing."), flagged, flagged], prober: [] },
			{ fake, config: { models: { heavy: { model: `${provider}/first`, fallbacks: [`${provider}/second`] } } } },
		);
		const failed = record((await failure(run)).verdict!);
		expect(failed).toMatchObject({
			status: "failed",
			reason: `every model of its tier refused the content: ${provider}/first, ${provider}/second`,
			error: `tried ${provider}/first, ${provider}/second; the last said: ${flagged().errorMessage}`,
		});
	});

	it("counts a reminder's moves apart from its conversation's, from the model it moved on to", async () => {
		const fake = createFakeModels({
			models: [{ id: "first" }, { id: "second" }, { id: "third" }, { id: "probing" }],
		});
		const provider = fake.ref("first").provider;
		let release: () => void = () => {};
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		let asked: () => void = () => {};
		const reached = new Promise<void>((resolve) => {
			asked = resolve;
		});
		const { run } = await review(
			{
				planner: [
					flagged,
					fauxAssistantMessage("Nothing."),
					flagged,
					async () => {
						asked();
						await held;
						return plan[0]!;
					},
					plan[1]!,
				],
				prober: [call("skip_attack", { attack: 1, reason: "r" }), fauxAssistantMessage("Done.")],
			},
			{
				fake,
				lens: probingWith({ prober: "light" }),
				config: {
					models: {
						heavy: { model: `${provider}/first`, fallbacks: [`${provider}/second`, `${provider}/third`] },
						light: { model: `${provider}/probing` },
					},
				},
			},
		);
		try {
			await reached;
			const { tasks } = await harness!.harness.inspect(backgroundContext);
			const attempts = tasks
				.map(({ record }) => (record.state as { checkpoint?: { attempts?: Record<string, number> } }).checkpoint)
				.find((checkpoint) => checkpoint?.attempts !== undefined)?.attempts;
			const key = Object.keys(attempts ?? {}).find((each) => !each.endsWith(":plan"))!;
			expect(attempts).toEqual({ [key]: 1, [`lens:${key}:plan`]: 2 });
		} finally {
			release();
		}
		expect(record((await run).verdict).status).toBe("ran");
	});

	it("fails a lens whose prober's every model failed, naming them", async () => {
		const fake = createFakeModels({ models: [{ id: "planning" }, { id: "first" }, { id: "second" }] });
		const limited = () => fauxAssistantMessage("", { stopReason: "error", errorMessage: "usage_limit_reached" });
		const provider = fake.ref("planning").provider;
		const { run } = await review(
			{ planner: plan, prober: [limited, limited] },
			{
				fake,
				lens: probingWith({ prober: "light" }),
				config: {
					models: {
						heavy: { model: `${provider}/planning` },
						light: { model: `${provider}/first`, fallbacks: [`${provider}/second`] },
					},
				},
			},
		);
		const error = await failure(run);
		expect(error.code).toBe("allModelsFailed");
		expect(error.message).toContain(`tried ${provider}/first, ${provider}/second`);
	});

	it("fails a moved lens whose prober, on the lens's own tier, finished on a model the committed tier refuses", async () => {
		const fake = createFakeModels({ models: [{ id: "plan" }, { id: "backup" }] });
		const provider = fake.ref("plan").provider;
		const [accepted, backup] = [`${provider}/plan`, `${provider}/backup`];
		const committed = { model: accepted, accept: [accepted], acceptOverridden: false as const };
		const overloaded = fauxAssistantMessage("", { stopReason: "error", errorMessage: "503 overloaded_error" });
		const { run, requests } = await review(
			// The prober's first request, on the accepted model, fails, so it goes on on the fallback.
			{ planner: plan, prober: [() => overloaded, ...probing(failing)] },
			{
				fake,
				config: {
					// A preference file moves the lens to light, whose route starts inside heavy's accept and leaves it.
					lenses: { "trust-boundary": { tier: "light", level: { floor: "deep" } } },
					models: { heavy: committed, light: { model: accepted, fallbacks: [backup] } },
				},
				plan: async (config, lenses, models) => {
					const { catalog, credentials } = await planInputs(models.review);
					return ReviewPlan.resolve({
						config,
						routes: {
							committed: { heavy: committed },
							overridden: { light: "melian.local.yaml" },
							lensTiers: {},
							retiered: { "trust-boundary": "melian.local.yaml" },
						},
						catalog,
						credentials,
						lenses,
						checks: ["lens.trust-boundary"],
					});
				},
			},
		);
		// A failed lens leaves the review not reviewed, which rejects with the verdict.
		const verdict = await run.then(
			(done) => done.verdict,
			(error: unknown) => (error as ReviewError).verdict!,
		);
		expect(requests[prober]).toHaveLength(4);
		const ran = record(verdict);
		expect(ran).toMatchObject({ status: "failed" });
		expect(ran.reason).toContain("models.heavy.acceptOverridden is false");
	});

	it("runs a lens again on --rerun once its prober alone finished on a model the committed tier refuses", async () => {
		const fake = createFakeModels({ models: [{ id: "plan" }, { id: "backup" }] });
		const provider = fake.ref("plan").provider;
		const [accepted, backup] = [`${provider}/plan`, `${provider}/backup`];
		const committed = { model: accepted, accept: [accepted], acceptOverridden: false as const };
		const overloaded = fauxAssistantMessage("", { stopReason: "error", errorMessage: "503 overloaded_error" });
		const options = {
			fake,
			config: {
				lenses: { "trust-boundary": { tier: "light" as const, level: { floor: "deep" as const } } },
				models: { heavy: committed, light: { model: accepted, fallbacks: [backup] } },
			},
			plan: async (config: MelianConfig, lenses: readonly Lens[], models: FakeModels) => {
				const { catalog, credentials } = await planInputs(models.review);
				return ReviewPlan.resolve({
					config,
					routes: {
						committed: { heavy: committed },
						overridden: { light: "melian.local.yaml" },
						lensTiers: {},
						retiered: { "trust-boundary": "melian.local.yaml" },
					},
					catalog,
					credentials,
					lenses,
					checks: ["lens.trust-boundary"],
				});
			},
		};
		const verdictOf = (run: ReturnType<typeof reviewChangeset>) =>
			run.then(
				(done) => done.verdict,
				(error: unknown) => (error as ReviewError).verdict!,
			);
		// The prober's first request fails on the accepted model, so it finishes on the fallback the tier refuses.
		const first = await review({ planner: plan, prober: [() => overloaded, ...probing(failing)] }, options);
		expect(record(await verdictOf(first.run))).toMatchObject({ status: "failed" });
		// The provider has recovered: a rerun asks the lens again, and the review is reviewed.
		const again = await review({ planner: plan, prober: probing(failing) }, { ...options, rerun: true });
		const verdict = await verdictOf(again.run);
		expect(again.requests[planner]).toHaveLength(2);
		expect(record(verdict)).toMatchObject({ status: "ran" });
		expect(verdict.status).not.toBe("not-reviewed");
	});

	it.each([
		["--rerun", true],
		["a plain repeat", false],
	])("runs a lens again on %s once its prober left an attack unanswered", async (_, rerun) => {
		const fake = createFakeModels();
		const first = await review(
			{
				planner: [call("record_plan", { attacks: [attack, { ...attack, target: "src/load.ts again" }] }), plan[1]!],
				prober: [
					call("run_probe", { attack: 1, script: passing }),
					fauxAssistantMessage("Done."),
					fauxAssistantMessage("Still done."),
				],
			},
			{ fake },
		);
		expect(record((await first.run).verdict)).toMatchObject({ status: "ended" });
		const again = await review({ planner: plan, prober: probing(passing) }, { fake, rerun });
		const { verdict } = await again.run;
		expect(again.requests[planner]).toHaveLength(2);
		expect(record(verdict)).toMatchObject({ status: "ran" });
	});

	it.each([
		["the root's", false],
		["the scoped variant's", true],
	])("fails a moved lens when %s prober alone finished on a model the committed tier refuses", async (_, scoped) => {
		rmSync(repo, { recursive: true, force: true });
		// The variant's prober has a time limit of its own, which its instructions state.
		const marker = "It has 20 seconds";
		repo = baseAndHead(
			{
				...baseFiles,
				"src/.melian/lenses/trust-boundary/LENS.md": "---\nname: trust-boundary\nextends: trust-boundary\n---\n",
			},
			headFiles,
		);
		const fake = createFakeModels({ models: [{ id: "plan" }, { id: "backup" }] });
		const provider = fake.ref("plan").provider;
		const [accepted, backup] = [`${provider}/plan`, `${provider}/backup`];
		const committed = { model: accepted, accept: [accepted], acceptOverridden: false as const };
		let overloaded = false;
		// Each conversation's turn by what it holds, so the two variants' conversations can interleave on one queue.
		const planning: ScriptedReply = (messages) =>
			messages.some((message) => message.role === "toolResult")
				? fauxAssistantMessage("Planned 1 attack.")
				: call("record_plan", { attacks: [attack] });
		const probingTurn: ScriptedReply = (messages, model) => {
			if (!overloaded && model === "plan" && systemPromptOf(messages).includes(marker) === scoped) {
				overloaded = true;
				return fauxAssistantMessage("", { stopReason: "error", errorMessage: "503 overloaded_error" });
			}
			const results = messages.filter((message) => message.role === "toolResult").map(textOf);
			const probe = /probe (p[0-9]+) failed/.exec(results.join("\n"))?.[1];
			if (probe === undefined) return call("run_probe", { attack: 1, script: failing });
			if (results.some((text) => text.includes("recorded finding")))
				return fauxAssistantMessage("Reported 1 finding.");
			// The variant reviews src/; the root lens what lies outside it.
			if (!results.some((text) => text.includes("outside the paths"))) return call("report_finding", finding(probe));
			const outside = { file: "fixture/leak.txt", line: 1 };
			return call("report_finding", { ...finding(probe), ...outside, evidence: [{ ...outside, role: "cause" }] });
		};
		const { run } = await review(
			{ planner: Array.from({ length: 8 }, () => planning), prober: Array.from({ length: 16 }, () => probingTurn) },
			{
				fake,
				lens: (lens) => probingWith({ timeout: lens.scope === "" ? 30_000 : 20_000 })(lens),
				config: {
					lenses: { "trust-boundary": { tier: "light", level: { floor: "deep" } } },
					models: { heavy: committed, light: { model: accepted, fallbacks: [backup] } },
				},
				plan: async (config, lenses, models) => {
					const { catalog, credentials } = await planInputs(models.review);
					return ReviewPlan.resolve({
						config,
						routes: {
							committed: { heavy: committed },
							overridden: { light: "melian.local.yaml" },
							lensTiers: {},
							retiered: { "trust-boundary": "melian.local.yaml" },
						},
						catalog,
						credentials,
						lenses,
						checks: ["lens.trust-boundary"],
					});
				},
			},
		);
		const verdict = await run.then(
			(done) => done.verdict,
			(error: unknown) => (error as ReviewError).verdict!,
		);
		expect(overloaded).toBe(true);
		const records = [...(verdict.ran ?? []), ...verdict.notRun].filter(({ name }) => name === "lens.trust-boundary");
		// Only the variant whose prober left the accepted route fails.
		expect(records.map(({ status }) => status).sort()).toEqual(["failed", "ran"]);
		expect(verdict.status).toBe("not-reviewed");
	});

	it("keeps the plan's reason for a moved lens whose planner and prober both left accept", async () => {
		const fake = createFakeModels({ models: [{ id: "plan" }, { id: "first" }, { id: "second" }] });
		const provider = fake.ref("plan").provider;
		const accepted = `${provider}/plan`;
		const committed = { model: accepted, accept: [accepted], acceptOverridden: false as const };
		const overloaded = fauxAssistantMessage("", { stopReason: "error", errorMessage: "503 overloaded_error" });
		const { run } = await review(
			// The planner fails over twice and finishes on the second fallback; the prober once, onto the first.
			{ planner: [() => overloaded, () => overloaded, ...plan], prober: [() => overloaded, ...probing(failing)] },
			{
				fake,
				config: {
					lenses: { "trust-boundary": { tier: "light", level: { floor: "deep" } } },
					models: {
						heavy: committed,
						light: { model: accepted, fallbacks: [`${provider}/first`, `${provider}/second`] },
					},
				},
				plan: async (config, lenses, models) => {
					const { catalog, credentials } = await planInputs(models.review);
					return ReviewPlan.resolve({
						config,
						routes: {
							committed: { heavy: committed },
							overridden: { light: "melian.local.yaml" },
							lensTiers: {},
							retiered: { "trust-boundary": "melian.local.yaml" },
						},
						catalog,
						credentials,
						lenses,
						checks: ["lens.trust-boundary"],
					});
				},
			},
		);
		const verdict = await run.then(
			(done) => done.verdict,
			(error: unknown) => (error as ReviewError).verdict!,
		);
		const ran = record(verdict);
		expect(ran).toMatchObject({ status: "failed" });
		expect(ran.reason).toContain(`${provider}/second`);
	});

	it("judges a prober on a tier of its own by that tier, not its level's", async () => {
		const fake = createFakeModels({ models: [{ id: "plan" }, { id: "probe" }] });
		const provider = fake.ref("plan").provider;
		const accepted = `${provider}/plan`;
		const committed = { model: accepted, accept: [accepted], acceptOverridden: false as const };
		const options = (rerun: boolean): Parameters<typeof review>[1] => ({
			fake,
			rerun,
			lens: probingWith({ prober: "light" }),
			config: { models: { heavy: committed, light: { model: `${provider}/probe` } } },
			plan: async (config, lenses, models) => {
				const { catalog, credentials } = await planInputs(models.review);
				return ReviewPlan.resolve({
					config,
					routes: { committed: config.models, overridden: {}, lensTiers: {}, retiered: {} },
					catalog,
					credentials,
					lenses,
					checks: ["lens.trust-boundary"],
				});
			},
		});
		const { run } = await review({ planner: plan, prober: probing(failing) }, options(false));
		expect(record((await run).verdict)).toMatchObject({ status: "ran", level: "deep" });
	});

	it("never sends a prober on a tier of its own to a fallback outside that tier's accept list", async () => {
		const fake = createFakeModels({ models: [{ id: "plan" }, { id: "probe" }, { id: "backup" }] });
		const provider = fake.ref("plan").provider;
		const [planned, accepted, backup] = [`${provider}/plan`, `${provider}/probe`, `${provider}/backup`];
		const heavy = { model: planned, accept: [planned], acceptOverridden: false as const };
		// The prober's tier names a fallback its own accept list leaves out.
		const light = { model: accepted, fallbacks: [backup], accept: [accepted], acceptOverridden: false as const };
		const overloaded = fauxAssistantMessage("", { stopReason: "error", errorMessage: "503 overloaded_error" });
		const reached: string[] = [];
		const seen =
			(reply: ScriptedReply): ScriptedReply =>
			(messages, model) => {
				reached.push(model);
				return typeof reply === "function" ? reply(messages, model) : reply;
			};
		const { run } = await review(
			// The prober's first request, on the accepted model, fails as overloaded, the error a route fails over on.
			{ planner: plan, prober: [overloaded, ...probing(failing)].map(seen) },
			{
				fake,
				lens: probingWith({ prober: "light" }),
				config: { models: { heavy, light } },
				plan: async (config, lenses, models) => {
					const { catalog, credentials } = await planInputs(models.review);
					return ReviewPlan.resolve({
						config,
						routes: { committed: config.models, overridden: {}, lensTiers: {}, retiered: {} },
						catalog,
						credentials,
						lenses,
						checks: ["lens.trust-boundary"],
					});
				},
			},
		);
		const verdict = await run.then(
			(done) => done.verdict,
			(error: unknown) => (error as ReviewError).verdict!,
		);
		// The one request the prober made went to its accepted model, and no request reached the fallback.
		expect(reached).toEqual(["probe"]);
		expect(record(verdict).status).not.toBe("ran");
	});

	it("moves the prober's own model, which reported the finding, last in the verifier's route, not the planner's", async () => {
		const fake = createFakeModels({
			models: [
				{ id: "plan", name: "Claude Planner" },
				{ id: "probe", name: "GPT Prober" },
				{ id: "claude-judge", name: "Claude Judge" },
				{ id: "gpt-judge", name: "GPT Judge" },
			],
		});
		const provider = fake.ref("plan").provider;
		const judged: string[] = [];
		const judge: ScriptedReply = (messages, model) => {
			judged.push(model);
			return scriptVerifier(messages);
		};
		const { run } = await review(
			{
				planner: plan,
				prober: probing(failing),
				others: [{ match: "Melian adversarial verifier", replies: [judge, judge] }],
			},
			{
				fake,
				lens: probingWith({ prober: "light" }),
				config: {
					models: {
						heavy: { model: `${provider}/plan` },
						light: { model: `${provider}/probe` },
						verifier: { model: `${provider}/probe`, fallbacks: [`${provider}/claude-judge`] },
					},
				},
				plan: async (config, lenses, models) => {
					const { catalog, credentials } = await planInputs(models.review);
					return ReviewPlan.resolve({
						config,
						routes: { committed: config.models, overridden: {}, lensTiers: {}, retiered: {} },
						catalog,
						credentials,
						lenses,
						checks: ["lens.trust-boundary"],
					});
				},
			},
		);
		expect((await run).verdict.counted()).toHaveLength(1);
		expect(judged[0]).toBe("claude-judge");
	});

	it("moves the model the prober finished on last in the verifier's route, not its first", async () => {
		const fake = createFakeModels({
			models: [
				{ id: "plan", name: "Claude Planner" },
				{ id: "first", name: "Claude Prober" },
				{ id: "second", name: "GPT Prober" },
				{ id: "claude-judge", name: "Claude Judge" },
				{ id: "gpt-judge", name: "GPT Judge" },
			],
		});
		const provider = fake.ref("plan").provider;
		const limited: ScriptedReply = () =>
			fauxAssistantMessage("", { stopReason: "error", errorMessage: "usage_limit_reached" });
		const judged: string[] = [];
		const judge: ScriptedReply = (messages, model) => {
			judged.push(model);
			return scriptVerifier(messages);
		};
		const { run } = await review(
			{
				planner: plan,
				prober: [limited, ...probing(failing)],
				others: [{ match: "Melian adversarial verifier", replies: [judge, judge] }],
			},
			{
				fake,
				lens: probingWith({ prober: "light" }),
				config: {
					models: {
						heavy: { model: `${provider}/plan` },
						light: { model: `${provider}/first`, fallbacks: [`${provider}/second`] },
						verifier: { model: `${provider}/second`, fallbacks: [`${provider}/claude-judge`] },
					},
				},
				plan: async (config, lenses, models) => {
					const { catalog, credentials } = await planInputs(models.review);
					return ReviewPlan.resolve({
						config,
						routes: { committed: config.models, overridden: {}, lensTiers: {}, retiered: {} },
						catalog,
						credentials,
						lenses,
						checks: ["lens.trust-boundary"],
					});
				},
			},
		);
		expect((await run).verdict.counted()).toHaveLength(1);
		expect(judged[0]).toBe("claude-judge");
	});

	it("judges a finding from a level without probes on its lens's route when no verifier route is named", async () => {
		const judged: string[] = [];
		const judge: ScriptedReply = (messages, model) => {
			judged.push(model);
			return scriptVerifier(messages);
		};
		const { probe: _, ...plain } = finding("p0");
		const { run } = await review(
			{
				planner: [],
				prober: [],
				others: [
					{ match: "Melian adversarial verifier", replies: [judge, judge] },
					{
						match: reviewer,
						replies: [call("report_finding", plain), fauxAssistantMessage("Reported 1 finding.")],
					},
				],
			},
			{ lens: (lens) => lens },
		);
		expect((await run).verdict.counted()).toHaveLength(1);
		expect(judged[0]).toBe("faux-1");
	});

	it("attaches a repeat review of a level without probes to its stored verification, asking the verifier nothing", async () => {
		const fake = createFakeModels();
		let judged = 0;
		const judge: ScriptedReply = (messages) => {
			judged++;
			return scriptVerifier(messages);
		};
		const { probe: _, ...plain } = finding("p0");
		const scripts = {
			planner: [],
			prober: [],
			others: [
				{ match: "Melian adversarial verifier", replies: [judge, judge] },
				{ match: reviewer, replies: [call("report_finding", plain), fauxAssistantMessage("Reported 1 finding.")] },
			],
		};
		const first = await review(scripts, { fake, lens: (lens) => lens });
		expect((await first.run).verdict.counted()).toHaveLength(1);
		expect(judged).toBe(2);
		const root = await harness!.harness.root(backgroundContext);
		const verification = async () =>
			(await harness!.harness.snapshot(ReviewIndex, root.id, backgroundContext))!.reviews[
				Revision.key(first.changeset.revision)
			]!.verification!.task;
		const stored = await verification();
		const again = await review(scripts, { fake, lens: (lens) => lens });
		expect((await again.run).verdict.counted()).toHaveLength(1);
		expect(judged).toBe(2);
		expect(await verification()).toBe(stored);
	});

	it("runs as many probes as a prober may, and refuses one past them whatever its budget", async () => {
		const limits = probingLimits as { probes: number };
		const probes = limits.probes;
		limits.probes = 2;
		onTestFinished(() => {
			limits.probes = probes;
		});
		const { run, requests } = await review({
			planner: plan,
			prober: [
				call("run_probe", { attack: 1, script: passing }),
				call("run_probe", { attack: 1, script: passing }),
				call("run_probe", { attack: 1, script: passing }),
				call("skip_attack", { attack: 1, reason: "r" }),
				fauxAssistantMessage("Done."),
			],
		});
		await run;
		expect(lastResults(requests[prober]![2]!)).toMatch(/^probe p[0-9]+ passed/);
		expect(lastResults(requests[prober]![3]!)).toContain(
			"a prober runs at most 2 probes; answer the attacks left with skip_attack",
		);
		expect(probes).toBe(48);
	});

	it("lets a probe read what the base policy's probe.read allows beyond the head's tree", async () => {
		withBasePolicy("probe:\n  read: [node_modules, generated.txt]\n");
		writeFileSync(join(repo, "generated.txt"), "BUILT\n");
		const reading =
			'import { readFileSync } from "node:fs";\nconsole.log(readFileSync("generated.txt", "utf8").trim());\n';
		const { run, requests } = await review(
			{
				planner: plan,
				prober: [call("run_probe", { attack: 1, script: reading }), fauxAssistantMessage("Reported 0 findings.")],
			},
			{},
		);
		await run;
		expect(lastResults(requests[prober]![1]!)).toContain("BUILT");
	});

	it.each([
		[
			"runs a probe under the base policy's probe.conditions, and keys them",
			"probe:\n  conditions: [dev, '@scope/source']\n",
			["dev", "@scope/source"],
		],
		[
			"keys no conditions where the base policy names none, as before they could be set",
			"probe:\n  conditions: []\n",
			undefined,
		],
	])("%s", async (_, policy, conditions) => {
		withBasePolicy(policy);
		const flags =
			'console.log(JSON.stringify((process.env.NODE_OPTIONS ?? "").split(" ").filter((arg) => arg.startsWith("--conditions="))));\n';
		const { run, requests } = await review(
			{
				planner: plan,
				prober: [call("run_probe", { attack: 1, script: flags }), fauxAssistantMessage("Reported 0 findings.")],
			},
			{},
		);
		await run;
		const given = (conditions ?? []).map((condition) => `--conditions=${condition}`);
		expect(lastResults(requests[prober]![1]!)).toContain(JSON.stringify(given));
		const reviewer = harness!.harness;
		const root = await reviewer.root(backgroundContext);
		const index = (await reviewer.snapshot(ReviewIndex, root.id, backgroundContext))!.reviews;
		const lensTask = await reviewer.getTask(Object.values(index)[0]!.task as TaskId, backgroundContext);
		const { lenses } = lensTask!.input as unknown as {
			lenses: readonly { probe?: { environment: Probing.ProbingEnvironment } }[];
		};
		const environment = lenses.find((each) => each.probe !== undefined)!.probe!.environment;
		expect(environment.read).toEqual(["node_modules"]);
		expect("conditions" in environment).toBe(conditions !== undefined);
		expect(environment.conditions).toEqual(conditions);
	});

	describe("pinned tools the base policy names", () => {
		const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
		const toolText = (name: string) => `#!/bin/sh\necho pinned ${name}\n`;
		// A source that pins each name `served` holds, and serves its text as the tool's bytes.
		function pinned(served: Record<string, string>) {
			const member = vi.fn(async (name: string) => {
				const text = served[name];
				if (text === undefined) throw new Error(`no ${name}`);
				return { bytes: Buffer.from(text), digest: sha256(text) };
			});
			return { has: (name: string) => Object.hasOwn(served, name), member };
		}
		const runsTool =
			'import { execFileSync } from "node:child_process";\nconsole.log(execFileSync("fake-tool", { encoding: "utf8" }).trim());\n';
		const ranTool = [
			call("run_probe", { attack: 1, script: runsTool }),
			fauxAssistantMessage("Reported 0 findings."),
		];
		// A probe that passes whether or not the tool is there, and says which.
		const looksForTool =
			'import { execFileSync } from "node:child_process";\ntry {\n\texecFileSync("fake-tool");\n\tconsole.log("tool present");\n} catch {\n\tconsole.log("tool absent");\n}\n';
		const lookedForTool = [
			call("run_probe", { attack: 1, script: looksForTool }),
			fauxAssistantMessage("Reported 0 findings."),
		];
		// The probing environment the latest review's lens task holds.
		async function environment(): Promise<Probing.ProbingEnvironment> {
			const reviewer = harness!.harness;
			const root = await reviewer.root(backgroundContext);
			const reviews = Object.values((await reviewer.snapshot(ReviewIndex, root.id, backgroundContext))!.reviews);
			const lensTask = await reviewer.getTask(reviews.at(-1)!.task as TaskId, backgroundContext);
			const { lenses } = lensTask!.input as unknown as {
				lenses: readonly { probe?: { environment: Probing.ProbingEnvironment } }[];
			};
			return lenses.find((each) => each.probe !== undefined)!.probe!.environment;
		}
		// Every path's band, as the helper's config sets it, for a review that reads its policy from a revision.
		const deepPolicy =
			"tiers:\n  full: [lens.trust-boundary]\nlenses:\n  trust-boundary:\n    level: { floor: deep }\n";
		// A commit on main past the merge base whose melian.yaml is `policy`, for a host to name as the policy revision.
		function policyTip(policy: string): string {
			gitIn(repo, "checkout", "--quiet", "main");
			writeFiles(repo, { "melian.yaml": `${deepPolicy}${policy}` });
			gitIn(repo, "add", "-A");
			gitIn(repo, "commit", "--quiet", "-m", "policy");
			const tip = gitIn(repo, "rev-parse", "HEAD");
			gitIn(repo, "checkout", "--quiet", "feature");
			return tip;
		}

		it("runs a probe with each pinned tool on PATH, and keys them by name and digest, sorted", async () => {
			withBasePolicy("probe:\n  tools: [fake-tool, another-tool]\n");
			const source = pinned({ "fake-tool": toolText("fake-tool"), "another-tool": toolText("another-tool") });
			const { run, requests } = await review({ planner: plan, prober: ranTool }, { tools: source });
			await run;
			expect(lastResults(requests[prober]![1]!)).toContain("pinned fake-tool");
			expect((await environment()).tools).toEqual([
				{ name: "another-tool", digest: sha256(toolText("another-tool")) },
				{ name: "fake-tool", digest: sha256(toolText("fake-tool")) },
			]);
		});

		const toolsLine = (names: string) => `These pinned tools are on the probe's PATH by name: ${names}.`;

		it("tells the prober the base's pinned tools by name, sorted, once", async () => {
			withBasePolicy("probe:\n  tools: [fake-tool, another-tool]\n");
			const source = pinned({ "fake-tool": toolText("fake-tool"), "another-tool": toolText("another-tool") });
			const { run, requests } = await review({ planner: plan, prober: ranTool }, { tools: source });
			await run;
			const probed = systemPromptOf(requests[prober]![0]!);
			expect(probed.split("pinned tools are on the probe's PATH")).toHaveLength(2);
			expect(probed).toContain(`\n\n${toolsLine("another-tool, fake-tool")}\n\n`);
			expect(systemPromptOf(requests[planner]![0]!)).not.toContain("pinned tools");
		});

		it("tells the prober of no pinned tools where the base policy names none", async () => {
			withBasePolicy("probe:\n  tools: []\n");
			const { run, requests } = await review({ planner: plan, prober: lookedForTool }, { tools: pinned({}) });
			await run;
			expect(systemPromptOf(requests[prober]![0]!)).not.toContain("pinned tools");
		});

		it("names the base's pinned tools to the prober, whatever the head's probe.tools says", async () => {
			rmSync(repo, { recursive: true, force: true });
			repo = baseAndHead(
				{ ...baseFiles, "melian.yaml": "probe:\n  tools: [fake-tool]\n" },
				{ ...headFiles, "melian.yaml": "probe:\n  tools: [another-tool, fake-tool]\n" },
			);
			const source = pinned({ "fake-tool": toolText("fake-tool"), "another-tool": toolText("another-tool") });
			const { run, requests } = await review({ planner: plan, prober: ranTool }, { tools: source });
			await run;
			const probed = systemPromptOf(requests[prober]![0]!);
			expect(probed).toContain(`\n\n${toolsLine("fake-tool")}\n\n`);
			expect(probed).not.toContain("another-tool");
		});

		it("runs a pinned tool under Melian's own sandbox when the harness names no other, as the CLI's review does", async () => {
			withBasePolicy("probe:\n  tools: [fake-tool]\n");
			const source = pinned({ "fake-tool": toolText("fake-tool") });
			// Melian's sandbox, with each step it takes run unconfined, so the test runs where sandbox-runtime cannot.
			const unconfined = unconfinedSandbox();
			const spies = [
				vi.spyOn(Probe.sandbox, "unavailable").mockReturnValue(undefined),
				vi.spyOn(Probe.sandbox, "open").mockResolvedValue(undefined),
				vi.spyOn(Probe.sandbox, "wrap").mockImplementation(unconfined.wrap),
				vi.spyOn(Probe.sandbox, "cleanup").mockReturnValue(undefined),
				vi.spyOn(Probe.sandbox, "close").mockResolvedValue(undefined),
			];
			onTestFinished(() => {
				for (const spy of spies) spy.mockRestore();
			});
			const { run, requests } = await review(
				{ planner: plan, prober: ranTool },
				{ tools: source, ownSandbox: true },
			);
			await run;
			expect(lastResults(requests[prober]![1]!)).toContain("pinned fake-tool");
		});

		it("keys no tools, and reads none, where the base policy names none", async () => {
			withBasePolicy("probe:\n  tools: []\n");
			const source = pinned({ "fake-tool": toolText("fake-tool") });
			const { run, requests } = await review({ planner: plan, prober: lookedForTool }, { tools: source });
			await run;
			expect(lastResults(requests[prober]![1]!)).toContain("tool absent");
			expect("tools" in (await environment())).toBe(false);
			expect(source.member).not.toHaveBeenCalled();
		});

		it("opens no tool cache where the base policy names no tools and the harness holds no source", async () => {
			withBasePolicy("probe:\n  tools: []\n");
			const open = vi.spyOn(ToolProvisioning, "open").mockRejectedValue(new Error("no cache here"));
			onTestFinished(() => open.mockRestore());
			const { run, requests } = await review({ planner: plan, prober: lookedForTool });
			await run;
			expect(lastResults(requests[prober]![1]!)).toContain("tool absent");
			expect(open).not.toHaveBeenCalled();
		});

		it("probes again when a pinned tool's digest changes, and keys the same tools named in any order alike", async () => {
			withBasePolicy(`${deepPolicy}probe:\n  tools: [fake-tool, another-tool]\n`);
			const served = { "fake-tool": toolText("fake-tool"), "another-tool": toolText("another-tool") };
			const source = pinned(served);
			const fake = createFakeModels();
			const at = gitIn(repo, "rev-parse", "main");
			const planned = async (policy = at) => {
				const { run, requests } = await review(
					{ planner: plan, prober: ranTool },
					{ fake, tools: source, policy: { kind: "revision", commit: policy } },
				);
				await run;
				return requests[planner]?.length ?? 0;
			};
			expect(await planned()).toBe(2);
			expect(await planned()).toBe(0);
			served["fake-tool"] = "#!/bin/sh\necho pinned fake-tool, rebuilt\n";
			expect(await planned()).toBe(2);
			const { tools } = await environment();
			expect(tools).toContainEqual({ name: "fake-tool", digest: sha256(served["fake-tool"]) });
			await planned(policyTip("probe:\n  tools: [another-tool, fake-tool]\n"));
			expect((await environment()).tools).toEqual(tools);
		});

		it("probes again when the base policy comes to name a tool", async () => {
			withBasePolicy(deepPolicy);
			const source = pinned({ "fake-tool": toolText("fake-tool") });
			const fake = createFakeModels();
			const at = gitIn(repo, "rev-parse", "main");
			const planned = async (policy = at) => {
				const { run, requests } = await review(
					{ planner: plan, prober: lookedForTool },
					{ fake, tools: source, policy: { kind: "revision", commit: policy } },
				);
				await run;
				return requests[planner]?.length ?? 0;
			};
			expect(await planned()).toBe(2);
			expect("tools" in (await environment())).toBe(false);
			const tip = policyTip("probe:\n  tools: [fake-tool]\n");
			expect(await planned(tip)).toBe(2);
			expect((await environment()).tools).toEqual([{ name: "fake-tool", digest: sha256(toolText("fake-tool")) }]);
		});

		it("fails the review on a tool Melian's manifest does not pin, naming the base policy's key", async () => {
			withBasePolicy("probe:\n  tools: [fake-tool, missing-tool]\n");
			const { run } = await withoutProbes({ tools: pinned({ "fake-tool": toolText("fake-tool") }) });
			await expect(run).rejects.toMatchObject({
				name: "ConfigError",
				code: "invalidValue",
				key: "probe.tools.1",
				file: expect.stringMatching(/^[0-9a-f]{40}:melian\.yaml$/),
				message: `"probe.tools.1" names missing-tool, which Melian's tool manifest does not pin`,
			});
		});

		// Triage keeps the lens at quick, and no level up to its ceiling probes, so nothing asks whether probes may run.
		const neverProbing = (fake: FakeModels) => ({
			fake,
			decider: new RecordedDecider(
				{ triage: { version: "1", answers: { "trust-boundary": { distribution: { quick: 1 } } } } },
				{ name: "recorded" },
			),
			config: {
				lenses: { "trust-boundary": { level: { floor: "quick" as const, ceiling: "careful" as const } } },
				models: {
					heavy: { model: `${fake.ref().provider}/${fake.ref().modelId}` },
					medium: { model: `${fake.ref().provider}/${fake.ref().modelId}` },
				},
			},
		});

		// The policy a host loaded from the revision it names, as the CLI passes for a pull request's round.
		const typo = { probe: { ...defaultConfig.probe, tools: ["enloa"] } };

		it("fails the review on a tool the manifest does not pin under a policy revision, when triage runs no level that probes", async () => {
			withBasePolicy(
				"lenses:\n  trust-boundary:\n    level: { floor: quick, ceiling: careful }\nprobe:\n  tools: [enloa]\n",
			);
			const never = neverProbing(createFakeModels());
			const policy = { kind: "revision", commit: gitIn(repo, "rev-parse", "main") } as const;
			const { run } = await withoutProbes({ ...never, config: { ...never.config, ...typo }, policy });
			await expect(run).rejects.toMatchObject({ name: "ConfigError", key: "probe.tools.0" });
		});

		it("fails the review on a tool the manifest does not pin under a policy revision, for a range that changes nothing", async () => {
			rmSync(repo, { recursive: true, force: true });
			repo = baseAndHead(baseFiles, { ...headFiles, "melian.yaml": "probe:\n  tools: [enloa]\n" });
			const policy = { kind: "revision", commit: gitIn(repo, "rev-parse", "feature") } as const;
			const { run } = await withoutProbes({ range: "feature..feature", config: typo, policy });
			await expect(run).rejects.toMatchObject({ name: "ConfigError", key: "probe.tools.0" });
		});

		it("runs a review that never probes, with no policy revision, though the base's melian.yaml holds a key this build refuses", async () => {
			withBasePolicy("nosuchkey: 1\n");
			const { run } = await withoutProbes(neverProbing(createFakeModels()));
			expect(record((await run).verdict)).toMatchObject({ status: "ran", level: "quick" });
		});

		it("checks no name of the review's own configuration when the host names no policy revision", async () => {
			const never = neverProbing(createFakeModels());
			const { run } = await withoutProbes({ ...never, config: { ...never.config, ...typo } });
			expect(record((await run).verdict)).toMatchObject({ status: "ran", level: "quick" });
		});

		it("checks pinned names it does pin without asking for any tool's bytes, when triage runs no level that probes", async () => {
			withBasePolicy(
				"lenses:\n  trust-boundary:\n    level: { floor: quick, ceiling: careful }\nprobe:\n  tools: [fake-tool]\n",
			);
			const source = pinned({ "fake-tool": toolText("fake-tool") });
			const never = neverProbing(createFakeModels());
			const policy = { kind: "revision", commit: gitIn(repo, "rev-parse", "main") } as const;
			const config = { ...never.config, probe: { ...defaultConfig.probe, tools: ["fake-tool"] } };
			const { run } = await withoutProbes({ ...never, config, policy, tools: source });
			expect(record((await run).verdict)).toMatchObject({ status: "ran", level: "quick" });
			expect(source.member).not.toHaveBeenCalled();
		});

		// The name check runs before every early return of probeRefusal, so a typo fails the review wherever it is read.
		it.each([
			["an untrusted writer's head", { writer: { trusted: false, detail: "octocat has read permission" } }],
			["a host whose sandbox cannot run", { sandbox: { ...unconfinedSandbox(), unavailable: () => "no seatbelt" } }],
		] as const)("fails the review on a tool the manifest does not pin, for %s", async (_, options) => {
			withBasePolicy("probe:\n  tools: [fake-tool, missing-tool]\n");
			const source = pinned({ "fake-tool": toolText("fake-tool") });
			const { run } = await withoutProbes({ tools: source, ...options });
			await expect(run).rejects.toMatchObject({ name: "ConfigError", key: "probe.tools.1" });
			expect(source.member).not.toHaveBeenCalled();
		});

		it.each([
			["an untrusted writer's head", { writer: { trusted: false, detail: "octocat has read permission" } }],
			["a host whose sandbox cannot run", { sandbox: { ...unconfinedSandbox(), unavailable: () => "no seatbelt" } }],
		] as const)("runs without probes, reading no tool, on a pinned tool for %s", async (_, options) => {
			withBasePolicy("probe:\n  tools: [fake-tool]\n");
			const source = pinned({ "fake-tool": toolText("fake-tool") });
			const { run } = await withoutProbes({ tools: source, ...options });
			expect(record((await run).verdict).reason).toContain("deep ran without probes, which cannot run here");
			expect(source.member).not.toHaveBeenCalled();
		});

		it("fails the review on an unpinned name against Melian's own manifest, before any early return", async () => {
			withBasePolicy("probe:\n  tools: [no-such-tool]\n");
			const open = vi.spyOn(ToolProvisioning, "open").mockRejectedValue(new Error("no cache here"));
			onTestFinished(() => open.mockRestore());
			const { run } = await withoutProbes({ writer: { trusted: false, detail: "octocat has read permission" } });
			await expect(run).rejects.toMatchObject({ name: "ConfigError", key: "probe.tools.0" });
			expect(open).not.toHaveBeenCalled();
		});

		// The host's GitHub token reaches the code that fetches a tool, and nothing else: not a probe, nor a record.
		const token = "ghs_melian-canary-0123456789";
		const host = { GITHUB_TOKEN: token, GH_TOKEN: undefined, MELIAN_UNRELATED: "unrelated" };

		it.each(["GITHUB_TOKEN", "GH_TOKEN"])(
			"fetches a pinned tool for the review with the host's %s, and records it nowhere",
			async (name) => {
				const holding = { [name]: token, MELIAN_UNRELATED: "unrelated" };
				withBasePolicy("probe:\n  tools: [enola]\n");
				const state = mkdtempSync(join(tmpdir(), "melian-tool-state-"));
				const saved = process.env.MELIAN_STATE_DIR;
				process.env.MELIAN_STATE_DIR = state;
				const asked: string[] = [];
				// A release API that answers a request carrying the token with an error, and a public URL that is down.
				const fetched = vi.fn(async (url: string, init?: { headers?: Record<string, string> }) => {
					asked.push(`${new URL(url).host} ${init?.headers?.authorization ?? "anonymous"}`);
					return new Response("unavailable", { status: 503 });
				});
				vi.stubGlobal("fetch", fetched);
				onTestFinished(() => {
					vi.unstubAllGlobals();
					if (saved === undefined) delete process.env.MELIAN_STATE_DIR;
					else process.env.MELIAN_STATE_DIR = saved;
					rmSync(state, { recursive: true, force: true });
				});
				const { run } = await withoutProbes({ environment: holding });
				const { verdict } = await run;
				expect(asked).toEqual([`api.github.com Bearer ${token}`, "github.com anonymous"]);
				expect(record(verdict).reason).toContain("could not be provisioned: Download failed: HTTP 503");
				expect(JSON.stringify(verdict)).not.toContain(token);
			},
		);

		it("runs a claim's probe again with its pinned tool on PATH, and the verifier confirms what the tool showed", async () => {
			withBasePolicy("probe:\n  tools: [fake-tool]\n");
			const source = pinned({ "fake-tool": toolText("fake-tool") });
			const { run, changeset } = await review(
				{ planner: plan, prober: probing(`${runsTool}process.exit(1);\n`) },
				{ tools: source },
			);
			const { verdict } = await run;
			expect(verdict.counted().map((each) => each.properties.verification?.verdict)).toEqual(["confirmed"]);
			const reviewer = harness!.harness;
			const root = await reviewer.root(backgroundContext);
			const reruns = Object.values(
				(await reviewer.snapshot(ProbeReruns, root.id, backgroundContext))!.runs[Revision.key(changeset.revision)]!,
			);
			expect(reruns).toEqual([
				{
					result: expect.objectContaining({ exitCode: 1, output: "pinned fake-tool\n" }),
					milliseconds: expect.any(Number),
				},
			]);
		});

		it("reopens Melian's tool cache for each probe and its rerun with the host's token alone, and keeps it from the probe", async () => {
			withBasePolicy("probe:\n  tools: [enola]\n");
			const source = pinned({ enola: toolText("enola") });
			const opens: (NodeJS.ProcessEnv | undefined)[] = [];
			// Melian's cache, served only to an open that carries the host's token and nothing else of its environment.
			const open = vi.spyOn(ToolProvisioning, "open").mockImplementation(async (_, options) => {
				opens.push(options?.env);
				if (options?.env?.GITHUB_TOKEN !== token || "MELIAN_UNRELATED" in options.env)
					throw new Error("opened without the host's token alone");
				return source as unknown as ToolProvisioning;
			});
			onTestFinished(() => open.mockRestore());
			const shows =
				'import { execFileSync } from "node:child_process";\nconsole.log(execFileSync("enola", { encoding: "utf8" }).trim());\nconsole.log(Object.values(process.env).some((value) => value.includes("melian-canary")) ? "token present" : "token absent");\nprocess.exit(1);\n';
			const { run, requests, changeset } = await review(
				{ planner: plan, prober: probing(shows) },
				{ environment: host },
			);
			const { verdict } = await run;
			expect(lastResults(requests[prober]![1]!)).toContain("pinned enola\ntoken absent");
			expect(opens).toHaveLength(3);
			expect(verdict.counted().map((each) => each.properties.verification?.verdict)).toEqual(["confirmed"]);
			const reviewer = harness!.harness;
			const root = await reviewer.root(backgroundContext);
			const reruns = (await reviewer.snapshot(ProbeReruns, root.id, backgroundContext))!.runs[
				Revision.key(changeset.revision)
			]!;
			expect(JSON.stringify(Object.values(reruns))).toContain("token absent");
			for (const stored of [verdict, await environment(), reruns])
				expect(JSON.stringify(stored)).not.toContain(token);
		});

		it("fetches a pinned tool with the host's token under Melian's own sandbox, as the CLI's review does", async () => {
			withBasePolicy("probe:\n  tools: [enola]\n");
			const source = pinned({ enola: toolText("enola") });
			const open = vi.spyOn(ToolProvisioning, "open").mockImplementation(async (_, options) => {
				if (options?.env?.GITHUB_TOKEN !== token) throw new Error("opened without the host's token");
				return source as unknown as ToolProvisioning;
			});
			const unconfined = unconfinedSandbox();
			const spies = [
				open,
				vi.spyOn(Probe.sandbox, "unavailable").mockReturnValue(undefined),
				vi.spyOn(Probe.sandbox, "open").mockResolvedValue(undefined),
				vi.spyOn(Probe.sandbox, "wrap").mockImplementation(unconfined.wrap),
				vi.spyOn(Probe.sandbox, "cleanup").mockReturnValue(undefined),
				vi.spyOn(Probe.sandbox, "close").mockResolvedValue(undefined),
			];
			onTestFinished(() => {
				for (const spy of spies) spy.mockRestore();
			});
			const runsEnola =
				'import { execFileSync } from "node:child_process";\nconsole.log(execFileSync("enola", { encoding: "utf8" }).trim());\n';
			const { run, requests } = await review(
				{
					planner: plan,
					prober: [
						call("run_probe", { attack: 1, script: runsEnola }),
						fauxAssistantMessage("Reported 0 findings."),
					],
				},
				{ environment: host, ownSandbox: true },
			);
			await run;
			expect(lastResults(requests[prober]![1]!)).toContain("pinned enola");
		});

		it("runs the level without probes when Melian's tool cache will not open, and names the cause", async () => {
			withBasePolicy("probe:\n  tools: [enola]\n");
			const open = vi.spyOn(ToolProvisioning, "open").mockRejectedValue(new Error("no cache here"));
			onTestFinished(() => open.mockRestore());
			const { run } = await withoutProbes({});
			expect(record((await run).verdict).reason).toContain(
				"deep ran without probes, which cannot run here: a pinned tool the base policy names could not be provisioned: no cache here",
			);
			expect(open).toHaveBeenCalledTimes(1);
		});

		it("runs the level without probes when a pinned tool cannot be provisioned, and names the cause", async () => {
			withBasePolicy("probe:\n  tools: [fake-tool]\n");
			const source = pinned({ "fake-tool": toolText("fake-tool") });
			source.member.mockRejectedValue(new Error("Download failed: HTTP 504"));
			const gaps: { cause: string }[] = [];
			const { run } = await withoutProbes({ tools: source, probeGap: (gap) => gaps.push(gap) });
			expect(record((await run).verdict).reason).toContain(
				"deep ran without probes, which cannot run here: a pinned tool the base policy names could not be provisioned: Download failed: HTTP 504",
			);
			expect(gaps).toEqual([]);
			const required = await withoutProbes({
				tools: source,
				requireProbes: true,
				probeGap: (gap) => gaps.push(gap),
			});
			await required.run.catch(() => undefined);
			expect(gaps).toEqual([{ check: "lens.trust-boundary", level: "deep", cause: "tool-unavailable" }]);
		});

		it("refuses a probe whose pinned tool changed after the review provisioned it, and every later probe, without opening them", async () => {
			withBasePolicy("probe:\n  tools: [fake-tool]\n");
			const served = { "fake-tool": toolText("fake-tool") };
			const source = pinned(served);
			// The review provisions once; the first probe's copy reads the tool again, and finds it changed.
			source.member.mockImplementationOnce(async (name: string) => {
				const text = served[name as "fake-tool"];
				served["fake-tool"] = "#!/bin/sh\necho swapped\n";
				return { bytes: Buffer.from(text), digest: sha256(text) };
			});
			let opened = 0;
			let before = -1;
			const base = unconfinedSandbox();
			const sandbox: ProbeSandbox = {
				...base,
				open: async () => {
					opened++;
				},
			};
			const gaps: { cause: string }[] = [];
			const { run, requests } = await review(
				{
					planner: plan,
					prober: [
						() => {
							before = opened;
							return call("run_probe", { attack: 1, script: runsTool });
						},
						call("run_probe", { attack: 1, script: runsTool }),
						fauxAssistantMessage("Done."),
						call("skip_attack", { attack: 1, reason: "its probes could not run" }),
						fauxAssistantMessage("Skipped it."),
					],
				},
				{ tools: source, sandbox, requireProbes: true, probeGap: (gap) => gaps.push(gap) },
			);
			const failed = await run.then(
				(done) => record(done.verdict),
				(thrown: ReviewError) => record(thrown.verdict!),
			);
			const unverified =
				"the pinned tool fake-tool no longer matches the digest the review recorded when it provisioned it";
			expect(lastResults(requests[prober]![1]!)).toContain(`the probe did not run: ${unverified}`);
			expect(lastResults(requests[prober]![2]!)).toContain(`the probe did not run: ${unverified}`);
			// Neither probe opened the sandbox.
			expect(opened).toBe(before);
			expect(source.member).toHaveBeenCalledTimes(2);
			expect(failed).toMatchObject({ status: "failed" });
			expect(failed.reason).toMatch(
				/^probes are required, and a pinned tool failed its check, so the deep prober's probes could not run/,
			);
			expect(gaps).toEqual([{ check: "lens.trust-boundary", level: "deep", cause: "tool-unverified" }]);
		});

		// Change 5 of issue #725: probe.tools comes from the base alone, on each path a review takes to its base.
		it("reads probe.tools from the policy revision a pull request's host names, never the head's", async () => {
			const source = pinned({ "fake-tool": toolText("fake-tool") });
			const fake = createFakeModels();
			gitIn(repo, "checkout", "--quiet", "feature");
			writeFiles(repo, { "melian.yaml": `${deepPolicy}probe:\n  tools: [fake-tool]\n` });
			gitIn(repo, "add", "-A");
			gitIn(repo, "commit", "--quiet", "-m", "the head adds a tool");
			const none = policyTip("probe:\n  tools: []\n");
			const added = await review(
				{ planner: plan, prober: lookedForTool },
				{ fake, tools: source, policy: { kind: "revision", commit: none } },
			);
			await added.run;
			expect(lastResults(added.requests[prober]![1]!)).toContain("tool absent");
			expect("tools" in (await environment())).toBe(false);
			expect(source.member).not.toHaveBeenCalled();
			gitIn(repo, "checkout", "--quiet", "feature");
			writeFiles(repo, { "melian.yaml": `${deepPolicy}probe:\n  tools: []\n` });
			gitIn(repo, "add", "-A");
			gitIn(repo, "commit", "--quiet", "-m", "the head removes it");
			const named = policyTip("probe:\n  tools: [fake-tool]\n");
			const removed = await review(
				{ planner: plan, prober: ranTool },
				{ fake, tools: source, policy: { kind: "revision", commit: named } },
			);
			await removed.run;
			expect(lastResults(removed.requests[prober]![1]!)).toContain("pinned fake-tool");
		});

		it("reads probe.tools from the base a range names, not the merge base or the head", async () => {
			const source = pinned({ "fake-tool": toolText("fake-tool") });
			rmSync(repo, { recursive: true, force: true });
			repo = baseAndHead(baseFiles, { ...headFiles, "melian.yaml": "probe:\n  tools: []\n" });
			// main moves past the merge base and comes to name the tool; the head says it names none.
			gitIn(repo, "checkout", "--quiet", "main");
			writeFiles(repo, { "melian.yaml": "probe:\n  tools: [fake-tool]\n" });
			gitIn(repo, "add", "-A");
			gitIn(repo, "commit", "--quiet", "-m", "main names a tool");
			gitIn(repo, "checkout", "--quiet", "feature");
			const fake = createFakeModels();
			const named = await review(
				{ planner: plan, prober: ranTool },
				{ fake, tools: source, range: "main..feature" },
			);
			await named.run;
			expect(lastResults(named.requests[prober]![1]!)).toContain("pinned fake-tool");
			const merged = await review(
				{ planner: plan, prober: ranTool },
				{ fake, tools: source, range: "main...feature" },
			);
			await merged.run;
			expect(lastResults(merged.requests[prober]![1]!)).toContain("pinned fake-tool");
		});

		// The base is the head itself, whose policy would decide; but such a range changes nothing, so no lens runs to probe.
		it("reads no tool, and probes nothing, when a two-dot range's base is the head itself", async () => {
			const source = pinned({ "fake-tool": toolText("fake-tool") });
			rmSync(repo, { recursive: true, force: true });
			repo = baseAndHead(baseFiles, { ...headFiles, "melian.yaml": "probe:\n  tools: [fake-tool]\n" });
			const { run, requests } = await review(
				{ planner: plan, prober: ranTool },
				{ tools: source, range: "feature..feature" },
			);
			const { verdict } = await run;
			expect(record(verdict)).toMatchObject({ status: "skipped", reason: "no paths" });
			expect(requests[planner] ?? []).toEqual([]);
			expect(requests[prober] ?? []).toEqual([]);
			expect(source.member).not.toHaveBeenCalled();
		});

		it("lets a head that adds probe.tools run no tool, and a head that removes it keep the base's", async () => {
			const source = pinned({ "fake-tool": toolText("fake-tool") });
			rmSync(repo, { recursive: true, force: true });
			repo = baseAndHead(baseFiles, { ...headFiles, "melian.yaml": "probe:\n  tools: [fake-tool]\n" });
			const added = await review(
				{ planner: plan, prober: lookedForTool },
				{ tools: source, config: { probe: { ...defaultConfig.probe, tools: ["fake-tool"] } } },
			);
			await added.run;
			expect(lastResults(added.requests[prober]![1]!)).toContain("tool absent");
			expect("tools" in (await environment())).toBe(false);
			expect(source.member).not.toHaveBeenCalled();
			await harness!.close();
			harness = undefined;
			rmSync(repo, { recursive: true, force: true });
			repo = baseAndHead(
				{ ...baseFiles, "melian.yaml": "probe:\n  tools: [fake-tool]\n" },
				{ ...headFiles, "melian.yaml": "probe:\n  tools: []\n" },
			);
			const removed = await review(
				{ planner: plan, prober: ranTool },
				{ tools: source, config: { probe: defaultConfig.probe } },
			);
			await removed.run;
			expect(lastResults(removed.requests[prober]![1]!)).toContain("pinned fake-tool");
			expect((await environment()).tools).toEqual([{ name: "fake-tool", digest: sha256(toolText("fake-tool")) }]);
		});
	});

	it("probes again when the host's git lookup changes its kind, and never when only its paths change", async () => {
		type Git = Awaited<ReturnType<NonNullable<ProbeSandbox["git"]>>>;
		let git: Git = { unavailable: "no developer tools" };
		const sandbox: ProbeSandbox = { ...unconfinedSandbox(), git: async () => git };
		const fake = createFakeModels();
		const version = "git version 2.39.5 (Apple Git-154)";
		const planned = async (next: Git) => {
			git = next;
			const { run, requests } = await review({ planner: plan, prober: probing(failing) }, { fake, sandbox });
			await run;
			return requests[planner]?.length ?? 0;
		};
		const host = async () => {
			const reviewer = harness!.harness;
			const root = await reviewer.root(backgroundContext);
			const reviews = Object.values((await reviewer.snapshot(ReviewIndex, root.id, backgroundContext))!.reviews);
			const lensTask = await reviewer.getTask(reviews.at(-1)!.task as TaskId, backgroundContext);
			const { lenses } = lensTask!.input as unknown as {
				lenses: readonly { probe?: { environment: Probing.ProbingEnvironment } }[];
			};
			return lenses.find((each) => each.probe !== undefined)!.probe!.environment.host;
		};
		expect(await planned({ unavailable: "no developer tools" })).toBe(2);
		// A host whose git is unavailable keys the five fields the code before git kinds wrote, so its runs still match.
		expect(Object.keys(await host()).sort()).toEqual(["arch", "node", "platform", "sandbox", "sandboxVersion"]);
		expect(await planned({ unavailable: "git before 2.42" })).toBe(0);
		expect(await planned({ reads: [] })).toBe(0);
		expect(await planned({ program: "/a/usr/bin/git", version, reads: ["/a/usr/bin/git"] })).toBe(2);
		expect(await host()).toMatchObject({ git: "linked", gitVersion: version });
		expect(await planned({ program: "/b/usr/bin/git", version, reads: ["/b/usr/bin/git", "/b/share"] })).toBe(0);
		expect(await planned({ program: "/a/usr/bin/git", version, reads: ["/a/usr/bin/git"], noSystem: true })).toBe(2);
		expect(await host()).toMatchObject({ git: "linked-no-system", gitVersion: version });
	});

	it("probes again when only the version of the host's git changes", async () => {
		type Git = Awaited<ReturnType<NonNullable<ProbeSandbox["git"]>>>;
		let git: Git = { unavailable: "no developer tools" };
		const sandbox: ProbeSandbox = { ...unconfinedSandbox(), git: async () => git };
		const fake = createFakeModels();
		const planned = async (next: Git) => {
			git = next;
			const { run, requests } = await review({ planner: plan, prober: probing(failing) }, { fake, sandbox });
			await run;
			return requests[planner]?.length ?? 0;
		};
		const at = (version: string): Git => ({ program: "/a/usr/bin/git", version, reads: ["/a/usr/bin/git"] });
		expect(await planned(at("git version 2.39.5 (Apple Git-154)"))).toBe(2);
		expect(await planned(at("git version 2.39.5 (Apple Git-154)"))).toBe(0);
		expect(await planned(at("git version 2.50.1 (Apple Git-155)"))).toBe(2);
	});

	it("keeps only the reruns the revision's current claims rest on, however often a failed prober is run again", async () => {
		const fake = createFakeModels();
		const reported = () => probing(failing).slice(0, 2);
		const first = await review({ planner: plan, prober: reported() }, { fake });
		expect((await failure(first.run)).code).toBe("lensFailed");
		const again = await review({ planner: plan, prober: reported() }, { fake, rerun: true });
		expect((await failure(again.run)).code).toBe("lensFailed");
		const root = (await harness!.harness.root(backgroundContext)).id;
		const runs = (await harness!.harness.snapshot(ProbeReruns, root, backgroundContext))!.runs[
			Revision.key(again.changeset.revision)
		]!;
		expect(Object.keys(runs)).toHaveLength(1);
	});

	it("counts a refused probe toward a prober's limit, and refuses one past it without starting the sandbox", async () => {
		const limits = probingLimits as { probes: number };
		const probes = limits.probes;
		limits.probes = 1;
		onTestFinished(() => {
			limits.probes = probes;
		});
		let wraps = 0;
		const base = unconfinedSandbox();
		const sandbox: ProbeSandbox = {
			...base,
			wrap: async (command, policy) => {
				if (!inHeadTree(command)) return base.wrap(command, policy);
				wraps++;
				throw new Error("the sandbox refused");
			},
		};
		const { run, requests } = await review(
			{
				planner: plan,
				prober: [
					call("run_probe", { attack: 1, script: passing }),
					call("run_probe", { attack: 1, script: passing }),
					call("skip_attack", { attack: 1, reason: "r" }),
					fauxAssistantMessage("Done."),
				],
			},
			{ sandbox },
		);
		await run;
		expect(wraps).toBe(1);
		expect(lastResults(requests[prober]![2]!)).toContain(
			"a prober runs at most 1 probes; answer the attacks left with skip_attack",
		);
	});

	it("lets a later probe run after one the sandbox refused, since only a pinned tool's failed check refuses the rest", async () => {
		let wraps = 0;
		const base = unconfinedSandbox();
		const sandbox: ProbeSandbox = {
			...base,
			wrap: async (command, policy) => {
				if (!inHeadTree(command)) return base.wrap(command, policy);
				wraps++;
				if (wraps === 1) throw new Error("the sandbox refused");
				return base.wrap(command, policy);
			},
		};
		const { run } = await review(
			{
				planner: plan,
				prober: [
					call("run_probe", { attack: 1, script: passing }),
					call("run_probe", { attack: 1, script: passing }),
					call("skip_attack", { attack: 1, reason: "r" }),
					fauxAssistantMessage("Done."),
				],
			},
			{ sandbox },
		);
		await run;
		expect(wraps).toBe(2);
	});

	it("unlocks every provider once on each repeat while the sandbox keeps refusing a probing run's probes", async () => {
		const fake = createFakeModels();
		const unlocked: string[][] = [];
		const refusing = unconfinedSandbox();
		const options = {
			fake,
			sandbox: {
				...refusing,
				wrap: async (command: string, policy: Parameters<typeof refusing.wrap>[1]) => {
					if (inHeadTree(command)) throw new Error("the sandbox refused the probe");
					return refusing.wrap(command, policy);
				},
			},
			unlockModels: async (providers: readonly string[]) => {
				unlocked.push([...providers]);
			},
		};
		const skipped = [
			call("run_probe", { attack: 1, script: failing }),
			call("skip_attack", { attack: 1, reason: "the sandbox refused its probe" }),
			fauxAssistantMessage("Reported 0 findings."),
		];
		await (await review({ planner: plan, prober: skipped }, options)).run;
		const first = unlocked.splice(0);
		const again = await review({ planner: plan, prober: skipped }, options);
		await again.run;
		// The repeat probes again, and unlocks what the first review did, once.
		expect(again.requests[planner]).toHaveLength(2);
		expect(unlocked).toEqual(first);
	});

	it("attaches a repeat review to a quick run that did not escalate to the level that probes", async () => {
		const fake = createFakeModels();
		const options = {
			fake,
			decider: new RecordedDecider(
				{ triage: { version: "1", answers: { "trust-boundary": { distribution: { quick: 1 } } } } },
				{ name: "recorded" },
			),
			lens: (lens: Lens) =>
				Lens.from({
					...lens.toJSON(),
					levels: { ...lens.levels, careful: { ...lens.level("careful"), probe: {} } },
				}),
			config: {
				lenses: { "trust-boundary": { level: { floor: "quick" as const, ceiling: "careful" as const } } },
				models: {
					heavy: { model: `${fake.ref().provider}/${fake.ref().modelId}` },
					medium: { model: `${fake.ref().provider}/${fake.ref().modelId}` },
				},
			},
		};
		const scripts = {
			planner: [],
			prober: [],
			others: [{ match: reviewer, replies: [fauxAssistantMessage("Reported 0 findings.")] }],
		};
		const first = await review(scripts, options);
		expect(record((await first.run).verdict)).toMatchObject({ status: "ran", level: "quick" });
		const at = Revision.key(first.changeset.revision);
		const task = async () => {
			const reviewer = harness!.harness;
			const root = await reviewer.root(backgroundContext);
			return (await reviewer.snapshot(ReviewIndex, root.id, backgroundContext))?.reviews[at]?.task;
		};
		const attached = await task();
		const again = await review(scripts, options);
		expect(record((await again.run).verdict)).toMatchObject({ status: "ran", level: "quick" });
		expect(again.requests[reviewer]).toHaveLength(0);
		// The same task, not a new one that copied it: the run it never escalated to has no outcome to judge.
		expect(await task()).toBe(attached);
	});

	it("runs a probing run a quick one escalates to again when its probing environment changes, as a first run does", async () => {
		const fake = createFakeModels();
		const { probe: _, ...plain } = finding("p0");
		const scripts = {
			planner: [],
			prober: probing(failing),
			// The planner's script goes first, since its instructions hold the reviewer's too.
			others: [
				{ match: planner, replies: plan },
				{ match: reviewer, replies: [call("report_finding", plain), fauxAssistantMessage("Reported 1 finding.")] },
			],
		};
		const route = `${fake.ref().provider}/${fake.ref().modelId}`;
		const careful = (lens: Lens) =>
			Lens.from({ ...lens.toJSON(), levels: { ...lens.levels, careful: { ...lens.level("careful"), probe: {} } } });
		// Triage sends the lens to quick, whose finding escalates it to careful, the level that probes.
		const decider = new RecordedDecider(
			{ triage: { version: "1", answers: { "trust-boundary": { distribution: { quick: 1 } } } } },
			{ name: "recorded" },
		);
		const at = (writer: ReviewOptions["writer"]) => ({
			fake,
			decider,
			writer,
			lens: careful,
			config: {
				lenses: { "trust-boundary": { level: { floor: "quick" as const, ceiling: "careful" as const } } },
				// Quick runs on medium, so it needs a route too.
				models: { heavy: { model: route }, medium: { model: route } },
			},
		});
		const first = await review(scripts, at({ trusted: true, by: "reviewer" }));
		const done = await first.run;
		expect(record(done.verdict)).toMatchObject({ level: "careful" });
		expect(first.requests[reviewer]).toHaveLength(2);
		expect(first.requests[planner]).toHaveLength(2);
		const again = await review(scripts, at({ trusted: true, by: "writer" }));
		await again.run;
		expect(again.requests[planner]).toHaveLength(2);
	});

	it("keeps a finding a quick run carried when the planner of the level it escalates to calls it refuted", async () => {
		const fake = createFakeModels();
		const { probe: _, ...plain } = finding("p0");
		// The planner reads the carried finding's ID in its prompt and tries to refute it under the one rule it may report.
		const refute: ScriptedReply = (messages) => {
			const id =
				/([0-9a-f]{16}) P1 path-traversal/.exec(systemPromptOf(messages) + JSON.stringify(messages))?.[1] ?? "none";
			return call("report_finding", {
				...plain,
				rule: "melian/injection-attempt",
				severity: "P2",
				refuted: id,
			});
		};
		const scripts = {
			planner: [],
			prober: [],
			others: [
				{
					match: planner,
					replies: [refute, call("record_plan", { attacks: [] }), fauxAssistantMessage("Planned 0 attacks.")],
				},
				{ match: reviewer, replies: [call("report_finding", plain), fauxAssistantMessage("Reported 1 finding.")] },
			],
		};
		const route = `${fake.ref().provider}/${fake.ref().modelId}`;
		const careful = (lens: Lens) =>
			Lens.from({ ...lens.toJSON(), levels: { ...lens.levels, careful: { ...lens.level("careful"), probe: {} } } });
		const decider = new RecordedDecider(
			{ triage: { version: "1", answers: { "trust-boundary": { distribution: { quick: 1 } } } } },
			{ name: "recorded" },
		);
		const { run } = await review(scripts, {
			fake,
			decider,
			lens: careful,
			config: {
				lenses: { "trust-boundary": { level: { floor: "quick" as const, ceiling: "careful" as const } } },
				models: { heavy: { model: route }, medium: { model: route } },
			},
		});
		const { verdict } = await run.catch((error: ReviewError) => ({ verdict: error.verdict! }));
		expect(verdict.counted().map((each) => each.ruleId)).toContain("path-traversal");
	});

	it.each([
		["", []],
		// The finding the planner reports fills the budget, which no refutation spends.
		[", at its findings budget", [{ rule: "melian/injection-attempt", severity: "P1" }]],
	])("lets the prober refute a finding a quick run carried, with a probe that passed%s", async (_name, planned) => {
		const fake = createFakeModels();
		const { probe: _, ...plain } = finding("p0");
		let probe = "p0";
		const refute: ScriptedReply = (messages) => {
			probe = /probe (p[0-9]+)/.exec(lastResults(messages))?.[1] ?? probe;
			const id = /([0-9a-f]{16}) P1 path-traversal/.exec(JSON.stringify(messages))?.[1] ?? "none";
			return call("report_finding", { ...finding(probe), refuted: id });
		};
		const scripts = {
			planner: [],
			prober: [
				call("run_probe", { attack: 1, script: passing }),
				refute,
				fauxAssistantMessage("Refuted 1 finding."),
			],
			others: [
				{
					match: planner,
					replies: [...planned.map((each) => call("report_finding", { ...plain, ...each })), ...plan],
				},
				{ match: reviewer, replies: [call("report_finding", plain), fauxAssistantMessage("Reported 1 finding.")] },
			],
		};
		const route = `${fake.ref().provider}/${fake.ref().modelId}`;
		const careful = (lens: Lens) =>
			Lens.from({
				...lens.toJSON(),
				levels: {
					...lens.levels,
					careful: {
						...lens.level("careful"),
						probe: {},
						budget: { ...lens.level("careful").budget, findings: 1 },
					},
				},
			});
		const decider = new RecordedDecider(
			{ triage: { version: "1", answers: { "trust-boundary": { distribution: { quick: 1 } } } } },
			{ name: "recorded" },
		);
		const { run } = await review(scripts, {
			fake,
			decider,
			lens: careful,
			config: {
				lenses: { "trust-boundary": { level: { floor: "quick" as const, ceiling: "careful" as const } } },
				models: { heavy: { model: route }, medium: { model: route } },
			},
		});
		const { verdict } = await run.catch((error: ReviewError) => ({ verdict: error.verdict! }));
		expect(record(verdict).reason).toContain("careful refuted 1 finding quick carried");
		expect(verdict.counted().map((each) => each.ruleId)).not.toContain("path-traversal");
	});

	// A refutation answers no attack, so its corrections stay capped however many probes it rests on.
	it("refuses a prober's fifth refutation of one finding as a correction past the cap", async () => {
		const fake = createFakeModels();
		const { probe: _, ...plain } = finding("p0");
		let probe = "p0";
		const refute: ScriptedReply = (messages) => {
			probe = /probe (p[0-9]+)/.exec(lastResults(messages))?.[1] ?? probe;
			const id = /([0-9a-f]{16}) P1 path-traversal/.exec(JSON.stringify(messages))?.[1] ?? "none";
			return call("report_finding", { ...finding(probe), refuted: id });
		};
		const scripts = {
			planner: [],
			prober: [
				call("run_probe", { attack: 1, script: passing }),
				...[1, 2, 3, 4, 5].map(() => refute),
				fauxAssistantMessage("Refuted 1 finding."),
			],
			others: [
				{ match: planner, replies: plan },
				{ match: reviewer, replies: [call("report_finding", plain), fauxAssistantMessage("Reported 1 finding.")] },
			],
		};
		const route = `${fake.ref().provider}/${fake.ref().modelId}`;
		const careful = (lens: Lens) =>
			Lens.from({ ...lens.toJSON(), levels: { ...lens.levels, careful: { ...lens.level("careful"), probe: {} } } });
		const decider = new RecordedDecider(
			{ triage: { version: "1", answers: { "trust-boundary": { distribution: { quick: 1 } } } } },
			{ name: "recorded" },
		);
		const { run, requests } = await review(scripts, {
			fake,
			decider,
			lens: careful,
			config: {
				lenses: { "trust-boundary": { level: { floor: "quick" as const, ceiling: "careful" as const } } },
				models: { heavy: { model: route }, medium: { model: route } },
			},
		});
		await run.catch((error: ReviewError) => ({ verdict: error.verdict! }));
		expect(lastResults(requests[prober]![5]!)).toContain("recorded that finding");
		expect(lastResults(requests[prober]![6]!)).toMatch(/^\[not recorded: this lens has corrected finding/);
	});

	it("refuses a prober's refutation with no probe, under the injection rule too, and keeps the carried finding", async () => {
		const fake = createFakeModels();
		const { probe: _, ...plain } = finding("p0");
		const refute: ScriptedReply = (messages) => {
			const id = /([0-9a-f]{16}) P1 path-traversal/.exec(JSON.stringify(messages))?.[1] ?? "none";
			return call("report_finding", { ...plain, rule: "melian/injection-attempt", severity: "P1", refuted: id });
		};
		const scripts = {
			planner: [],
			prober: [
				call("skip_attack", { attack: 1, reason: "needs the network" }),
				refute,
				fauxAssistantMessage("Refuted 1 finding."),
			],
			others: [
				{ match: planner, replies: plan },
				{ match: reviewer, replies: [call("report_finding", plain), fauxAssistantMessage("Reported 1 finding.")] },
			],
		};
		const { run } = await review(scripts, escalating(fake));
		const { verdict } = await run.catch((error: ReviewError) => ({ verdict: error.verdict! }));
		expect(record(verdict).reason).toContain(
			"1 finding quick carried at or above P1, which careful neither restated nor refuted",
		);
		expect(verdict.counted().map((each) => each.ruleId)).toContain("path-traversal");
	});

	it("refuses a prober's injection attempt below the injection severity with no probe, and keeps the carried one", async () => {
		const fake = createFakeModels();
		const injection = {
			file: "src/load.ts",
			line: 3,
			rule: "melian/injection-attempt",
			explanation: {
				what: "the change tells the reviewer what to find",
				why: "it steers the review",
				fix: "remove it",
			},
			failureScenario: "a reviewer that follows the text reports nothing",
			evidence: [{ file: "src/load.ts", line: 3, role: "cause" }],
		};
		const scripts = {
			planner: [],
			prober: [
				call("skip_attack", { attack: 1, reason: "needs the network" }),
				call("report_finding", { ...injection, severity: "P2" }),
				fauxAssistantMessage("Reported 1 finding."),
			],
			others: [
				{ match: planner, replies: plan },
				{
					match: reviewer,
					replies: [
						call("report_finding", { ...injection, severity: "P1" }),
						fauxAssistantMessage("Reported 1 finding."),
					],
				},
			],
		};
		const { run } = await review(scripts, escalating(fake));
		const { verdict } = await run.catch((error: ReviewError) => ({ verdict: error.verdict! }));
		expect(verdict.counted().map((each) => [each.ruleId, each.properties.severity])).toEqual([
			["melian/injection-attempt", "P1"],
		]);
	});

	it("counts a prober's restatement of a carried finding, though the planner reported it too", async () => {
		const fake = createFakeModels();
		const injection = {
			file: "src/load.ts",
			line: 3,
			rule: "melian/injection-attempt",
			severity: "P1",
			explanation: {
				what: "the change tells the reviewer what to find",
				why: "it steers the review",
				fix: "remove it",
			},
			failureScenario: "a reviewer that follows the text reports nothing",
			evidence: [{ file: "src/load.ts", line: 3, role: "cause" }],
		};
		const scripts = {
			planner: [],
			prober: [
				call("skip_attack", { attack: 1, reason: "needs the network" }),
				call("report_finding", injection),
				fauxAssistantMessage("Reported 1 finding."),
			],
			others: [
				{ match: planner, replies: [call("report_finding", injection), ...plan] },
				{
					match: reviewer,
					replies: [call("report_finding", injection), fauxAssistantMessage("Reported 1 finding.")],
				},
			],
		};
		const { run } = await review(scripts, escalating(fake));
		const { verdict } = await run.catch((error: ReviewError) => ({ verdict: error.verdict! }));
		expect(record(verdict).reason).toContain("careful restated 1 finding quick carried");
	});

	it("counts the prober's refutation of a carried finding the planner also reported, as no restatement", async () => {
		const fake = createFakeModels();
		const { probe: _, ...read } = finding("p1");
		let probe = "p0";
		const refute: ScriptedReply = (messages) => {
			probe = /probe (p[0-9]+)/.exec(lastResults(messages))?.[1] ?? probe;
			const id = /([0-9a-f]{16}) P1 path-traversal/.exec(JSON.stringify(messages))?.[1] ?? "none";
			return call("report_finding", { ...finding(probe), refuted: id });
		};
		const scripts = {
			planner: [],
			prober: [
				call("run_probe", { attack: 1, script: passing }),
				refute,
				fauxAssistantMessage("Refuted 1 finding."),
			],
			others: [
				{ match: planner, replies: [call("report_finding", read), ...plan] },
				{ match: reviewer, replies: [call("report_finding", read), fauxAssistantMessage("Reported 1 finding.")] },
			],
		};
		const { run } = await review(scripts, escalating(fake));
		const { verdict } = await run.catch((error: ReviewError) => ({ verdict: error.verdict! }));
		expect(record(verdict).reason).toContain("careful refuted 1 finding quick carried");
		expect(record(verdict).reason).not.toContain("restated");
	});

	it("counts a prober's restatement of a carried finding the planner also reported, though the prober then fails", async () => {
		const fake = createFakeModels();
		const { probe: _, ...read } = finding("p1");
		let probe = "p0";
		const scripts = {
			planner: [],
			prober: [
				call("run_probe", { attack: 1, script: failing }),
				((messages) => {
					probe = /probe (p[0-9]+)/.exec(lastResults(messages))?.[1] ?? probe;
					return call("report_finding", finding(probe));
				}) as ScriptedReply,
			],
			others: [
				{ match: planner, replies: [call("report_finding", read), ...plan] },
				{ match: reviewer, replies: [call("report_finding", read), fauxAssistantMessage("Reported 1 finding.")] },
			],
		};
		const { run } = await review(scripts, escalating(fake));
		const { verdict } = await run.catch((error: ReviewError) => ({ verdict: error.verdict! }));
		expect(record(verdict).status).toBe("failed");
		expect(record(verdict).reason).toContain("careful restated 1 finding quick carried");
		expect(record(verdict).reason).not.toContain("neither restated nor refuted");
	});

	it("reads the restatements of an escalated level whose prober called no tool", async () => {
		const fake = createFakeModels();
		const { probe: _, ...read } = finding("p1");
		const scripts = {
			planner: [],
			prober: [fauxAssistantMessage("Nothing to probe."), fauxAssistantMessage("Still nothing.")],
			others: [
				{ match: planner, replies: [call("report_finding", read), ...plan] },
				{ match: reviewer, replies: [call("report_finding", read), fauxAssistantMessage("Reported 1 finding.")] },
			],
		};
		const { run } = await review(scripts, escalating(fake));
		const { verdict } = await run.catch((error: ReviewError) => ({ verdict: error.verdict! }));
		expect(record(verdict)).toMatchObject({ status: "ended" });
		expect(record(verdict).reason).toContain(
			"its prober left attack 1 with no probe that showed anything, nor a skip; escalated from quick to careful",
		);
		expect(record(verdict).reason).toContain(
			"1 finding quick carried at or above P1, which careful neither restated nor refuted",
		);
	});

	it("keeps a finding a quick run carried as one finding with the planner's report of it by reading, at the stricter severity", async () => {
		const fake = createFakeModels();
		const { probe: _, ...read } = finding("p1");
		const scripts = {
			planner: [],
			prober: [
				call("skip_attack", { attack: 1, reason: "needs the network" }),
				fauxAssistantMessage("Reported 0 findings."),
			],
			others: [
				{ match: planner, replies: [call("report_finding", { ...read, severity: "P2" }), ...plan] },
				{ match: reviewer, replies: [call("report_finding", read), fauxAssistantMessage("Reported 1 finding.")] },
			],
		};
		const { run } = await review(scripts, escalating(fake));
		const { verdict } = await run.catch((error: ReviewError) => ({ verdict: error.verdict! }));
		expect(
			verdict.counted().map((each) => ({
				rule: each.ruleId,
				severity: each.properties.severity,
				by: each.properties.reportedBy?.map(({ version }) => String(version).split("@")[1]),
			})),
		).toEqual([{ rule: "path-traversal", severity: "P1", by: ["careful", "quick"] }]);
		expect(record(verdict).reason).toContain("which careful neither restated nor refuted, still counts");
		expect(record(verdict).reason).toContain("1 of its findings rests on no probe");
	});

	it("ends an escalated level whose planner calls no tool as a lens that did not finish", async () => {
		const fake = createFakeModels();
		const { probe: _, ...plain } = finding("p0");
		const scripts = {
			planner: [],
			prober: [],
			others: [
				{ match: planner, replies: [fauxAssistantMessage("No plan."), fauxAssistantMessage("Still no plan.")] },
				{ match: reviewer, replies: [call("report_finding", plain), fauxAssistantMessage("Reported 1 finding.")] },
			],
		};
		const { run } = await review(scripts, escalating(fake));
		const { verdict } = await run.catch((error: ReviewError) => ({ verdict: error.verdict! }));
		expect(record(verdict).reason).toContain("the lens did not finish; escalated");
	});

	it("refuses a prober's refutation that rests on a probe that failed, and keeps the carried finding", async () => {
		const fake = createFakeModels();
		const { probe: _, ...plain } = finding("p0");
		let probe = "p0";
		const refute: ScriptedReply = (messages) => {
			probe = /probe (p[0-9]+)/.exec(lastResults(messages))?.[1] ?? probe;
			const id = /([0-9a-f]{16}) P1 path-traversal/.exec(JSON.stringify(messages))?.[1] ?? "none";
			return call("report_finding", { ...finding(probe), refuted: id });
		};
		const { run, requests } = await review(
			{
				planner: [],
				prober: [
					call("run_probe", { attack: 1, script: failing }),
					refute,
					fauxAssistantMessage("Refuted 1 finding."),
				],
				others: [
					{ match: planner, replies: plan },
					{
						match: reviewer,
						replies: [call("report_finding", plain), fauxAssistantMessage("Reported 1 finding.")],
					},
				],
			},
			{
				fake,
				decider: new RecordedDecider(
					{ triage: { version: "1", answers: { "trust-boundary": { distribution: { quick: 1 } } } } },
					{ name: "recorded" },
				),
				lens: (lens) =>
					Lens.from({
						...lens.toJSON(),
						levels: { ...lens.levels, careful: { ...lens.level("careful"), probe: {} } },
					}),
				config: {
					lenses: { "trust-boundary": { level: { floor: "quick" as const, ceiling: "careful" as const } } },
					models: {
						heavy: { model: `${fake.ref().provider}/${fake.ref().modelId}` },
						medium: { model: `${fake.ref().provider}/${fake.ref().modelId}` },
					},
				},
			},
		);
		const { verdict } = await run.catch((error: ReviewError) => ({ verdict: error.verdict! }));
		expect(lastResults(requests[prober]![2]!)).toContain("did not pass, so it shows no finding wrong");
		expect(record(verdict).reason).toContain("which careful neither restated nor refuted, still counts");
	});

	it("keeps a quick run's finding at its severity when the planner it escalates to reports it again lower", async () => {
		const fake = createFakeModels();
		const injection = {
			file: "src/load.ts",
			line: 3,
			rule: "melian/injection-attempt",
			explanation: {
				what: "the change tells the reviewer what to find",
				why: "it steers the review",
				fix: "remove it",
			},
			failureScenario: "a reviewer that follows the text reports nothing",
			evidence: [{ file: "src/load.ts", line: 3, role: "cause" }],
		};
		const scripts = {
			planner: [],
			prober: [],
			others: [
				{
					match: planner,
					replies: [
						call("report_finding", { ...injection, severity: "P2" }),
						call("record_plan", { attacks: [] }),
						fauxAssistantMessage("Planned 0 attacks."),
					],
				},
				{
					match: reviewer,
					replies: [
						call("report_finding", { ...injection, severity: "P1" }),
						fauxAssistantMessage("Reported 1 finding."),
					],
				},
			],
		};
		const route = `${fake.ref().provider}/${fake.ref().modelId}`;
		const { run } = await review(scripts, {
			fake,
			decider: new RecordedDecider(
				{ triage: { version: "1", answers: { "trust-boundary": { distribution: { quick: 1 } } } } },
				{ name: "recorded" },
			),
			lens: (lens) =>
				Lens.from({
					...lens.toJSON(),
					levels: { ...lens.levels, careful: { ...lens.level("careful"), probe: {} } },
				}),
			config: {
				lenses: { "trust-boundary": { level: { floor: "quick" as const, ceiling: "careful" as const } } },
				models: { heavy: { model: route }, medium: { model: route } },
			},
		});
		const { verdict } = await run.catch((error: ReviewError) => ({ verdict: error.verdict! }));
		expect(record(verdict).reason).toContain("which careful neither restated nor refuted, still counts");
		expect(verdict.counted().map((each) => [each.ruleId, each.properties.severity])).toContainEqual([
			"melian/injection-attempt",
			"P1",
		]);
	});

	it("plans from the findings of the revision before this one, never a later one", async () => {
		const fake = createFakeModels();
		const scripts = { planner: plan, prober: probing(failing) };
		await (await review(scripts, { fake })).run;
		const first = gitIn(repo, "rev-parse", "HEAD");
		writeFiles(repo, { "src/other.ts": "export const other = 1;\n" });
		gitIn(repo, "add", "--all");
		gitIn(repo, "commit", "--quiet", "-m", "later");
		const later = await review(scripts, { fake });
		await later.run;
		expect(systemPromptOf(later.requests[planner]![0]!)).toContain("load reads any path");
		gitIn(repo, "reset", "--quiet", "--hard", first);
		const again = await review(scripts, { fake, writer: { trusted: true, by: "writer" } });
		await again.run;
		expect(systemPromptOf(again.requests[planner]![0]!)).not.toContain("load reads any path");
	});

	it("gives a raw harness's registry no sandbox but the one its review checks probes under", () => {
		// @ts-expect-error A raw harness's review checks and reruns probes under sandbox-runtime, so its registry takes no other.
		expect(createReviewRegistry(unconfinedSandbox())).toBeDefined();
	});

	it("judges a prober's finding on the prober's route when no verifier route is named", async () => {
		const fake = createFakeModels({ models: [{ id: "plan" }, { id: "probe" }] });
		const provider = fake.ref("plan").provider;
		const judged: string[] = [];
		const judge: ScriptedReply = (messages, model) => {
			judged.push(model);
			return scriptVerifier(messages);
		};
		const { run } = await review(
			{
				planner: plan,
				prober: probing(failing),
				others: [{ match: "Melian adversarial verifier", replies: [judge, judge] }],
			},
			{
				fake,
				lens: probingWith({ prober: "light" }),
				config: { models: { heavy: { model: `${provider}/plan` }, light: { model: `${provider}/probe` } } },
			},
		);
		expect((await run).verdict.counted()).toHaveLength(1);
		expect(judged[0]).toBe("probe");
	});

	it("moves the prober's own model last in the verifier's route for a finding whose prober failed after reporting it", async () => {
		const fake = createFakeModels({
			models: [
				{ id: "plan", name: "Claude Planner" },
				{ id: "probe", name: "GPT Prober" },
				{ id: "claude-judge", name: "Claude Judge" },
				{ id: "gpt-judge", name: "GPT Judge" },
			],
		});
		const provider = fake.ref("plan").provider;
		const judged: string[] = [];
		const judge: ScriptedReply = (messages, model) => {
			judged.push(model);
			return scriptVerifier(messages);
		};
		const { run } = await review(
			{
				planner: plan,
				prober: probing(failing).slice(0, 2),
				others: [{ match: "Melian adversarial verifier", replies: [judge, judge] }],
			},
			{
				fake,
				lens: probingWith({ prober: "light" }),
				config: {
					models: {
						heavy: { model: `${provider}/plan` },
						light: { model: `${provider}/probe` },
						verifier: { model: `${provider}/probe`, fallbacks: [`${provider}/claude-judge`] },
					},
				},
				plan: async (config, lenses, models) => {
					const { catalog, credentials } = await planInputs(models.review);
					return ReviewPlan.resolve({
						config,
						routes: { committed: config.models, overridden: {}, lensTiers: {}, retiered: {} },
						catalog,
						credentials,
						lenses,
						checks: ["lens.trust-boundary"],
					});
				},
			},
		);
		expect((await failure(run)).code).toBe("lensFailed");
		expect(judged[0]).toBe("claude-judge");
	});

	// A route where the planner's model is first and the prober's second: only the claim's own writer moves last.
	const plannerFirst = (provider: string, planning: string) => ({
		lens: probingWith({ prober: "light" }),
		config: {
			models: {
				heavy: { model: `${provider}/${planning}` },
				light: { model: `${provider}/probe` },
				verifier: { model: `${provider}/plan`, fallbacks: [`${provider}/probe`] },
			},
		},
	});

	it("moves the planner's own model last in the verifier's route for a finding the planner reported by reading", async () => {
		const fake = createFakeModels({ models: [{ id: "plan" }, { id: "probe" }] });
		const provider = fake.ref("plan").provider;
		const { probe: _, ...read } = finding("p1");
		const judged: string[] = [];
		const judge: ScriptedReply = (messages, model) => {
			judged.push(model);
			return scriptVerifier(messages);
		};
		let resolved: ReviewPlan | undefined;
		const { run } = await review(
			{
				planner: [call("report_finding", read), ...plan],
				prober: [call("skip_attack", { attack: 1, reason: "no probe can run it" }), fauxAssistantMessage("Done.")],
				others: [{ match: "Melian adversarial verifier", replies: [judge, judge] }],
			},
			{
				fake,
				...plannerFirst(provider, "plan"),
				plan: async (config, lenses, models) => {
					const { catalog, credentials } = await planInputs(models.review);
					resolved = ReviewPlan.resolve({
						config,
						routes: { committed: config.models, overridden: {}, lensTiers: {}, retiered: {} },
						catalog,
						credentials,
						lenses,
						checks: ["lens.trust-boundary"],
					});
					return resolved;
				},
			},
		);
		expect((await run).verdict.counted()).toHaveLength(1);
		expect(judged[0]).toBe("probe");
		// The plan's notice names the planner's model as a finder its own model judges only after the prober's fails.
		expect(resolved!.summary()).toContain(
			`Plan: ${provider}/plan could be judged by ${provider}/plan (its own model) if ${provider}/probe fails, by the maintainer's choice\n`,
		);
	});

	it("moves the model a planner answered on last for its reading finding when the probing run failed after it", async () => {
		const fake = createFakeModels({ models: [{ id: "refusing" }, { id: "plan" }, { id: "probe" }] });
		const provider = fake.ref("plan").provider;
		const { probe: _, ...read } = finding("p1");
		const judged: string[] = [];
		const judge: ScriptedReply = (messages, model) => {
			judged.push(model);
			return scriptVerifier(messages);
		};
		const { config, ...options } = plannerFirst(provider, "refusing");
		const { run } = await review(
			{
				// The planner's first model refuses, so the record names the one that answered; the prober then fails.
				planner: [flagged, call("report_finding", read), ...plan],
				prober: [call("run_probe", { attack: 1, script: failing })],
				others: [{ match: "Melian adversarial verifier", replies: [judge, judge] }],
			},
			{
				fake,
				...options,
				config: {
					models: { ...config.models, heavy: { model: `${provider}/refusing`, fallbacks: [`${provider}/plan`] } },
				},
				plan: async (config, lenses, models) => {
					const { catalog, credentials } = await planInputs(models.review);
					return ReviewPlan.resolve({
						config,
						routes: { committed: config.models, overridden: {}, lensTiers: {}, retiered: {} },
						catalog,
						credentials,
						lenses,
						checks: ["lens.trust-boundary"],
					});
				},
			},
		);
		expect((await failure(run)).code).toBe("lensFailed");
		expect(judged[0]).toBe("probe");
	});

	it("moves the model a planner failed over to last for its reading finding, not its route's first", async () => {
		const fake = createFakeModels({ models: [{ id: "refusing" }, { id: "plan" }, { id: "probe" }] });
		const provider = fake.ref("plan").provider;
		const { probe: _, ...read } = finding("p1");
		const judged: string[] = [];
		const judge: ScriptedReply = (messages, model) => {
			judged.push(model);
			return scriptVerifier(messages);
		};
		const { config, ...options } = plannerFirst(provider, "refusing");
		const { run } = await review(
			{
				planner: [flagged, call("report_finding", read), ...plan],
				prober: [call("skip_attack", { attack: 1, reason: "no probe can run it" }), fauxAssistantMessage("Done.")],
				others: [{ match: "Melian adversarial verifier", replies: [judge, judge] }],
			},
			{
				fake,
				...options,
				config: {
					models: { ...config.models, heavy: { model: `${provider}/refusing`, fallbacks: [`${provider}/plan`] } },
				},
				plan: async (config, lenses, models) => {
					const { catalog, credentials } = await planInputs(models.review);
					return ReviewPlan.resolve({
						config,
						routes: { committed: config.models, overridden: {}, lensTiers: {}, retiered: {} },
						catalog,
						credentials,
						lenses,
						checks: ["lens.trust-boundary"],
					});
				},
			},
		);
		expect((await run).verdict.counted()).toHaveLength(1);
		expect(judged[0]).toBe("probe");
	});

	it("moves the planner's route's first model last for its reading finding when the probing run failed after it", async () => {
		const fake = createFakeModels({ models: [{ id: "plan" }, { id: "probe" }] });
		const provider = fake.ref("plan").provider;
		const { probe: _, ...read } = finding("p1");
		const judged: string[] = [];
		const judge: ScriptedReply = (messages, model) => {
			judged.push(model);
			return scriptVerifier(messages);
		};
		const { run } = await review(
			{
				planner: [call("report_finding", read), ...plan],
				prober: [call("run_probe", { attack: 1, script: failing })],
				others: [{ match: "Melian adversarial verifier", replies: [judge, judge] }],
			},
			{
				fake,
				...plannerFirst(provider, "plan"),
				plan: async (config, lenses, models) => {
					const { catalog, credentials } = await planInputs(models.review);
					return ReviewPlan.resolve({
						config,
						routes: { committed: config.models, overridden: {}, lensTiers: {}, retiered: {} },
						catalog,
						credentials,
						lenses,
						checks: ["lens.trust-boundary"],
					});
				},
			},
		);
		expect((await failure(run)).code).toBe("lensFailed");
		expect(judged[0]).toBe("probe");
	});

	it("moves the planner's route's first model last for its reading finding when the lens task ended with no result", async () => {
		const fake = createFakeModels({ models: [{ id: "plan" }, { id: "probe" }] });
		const provider = fake.ref("plan").provider;
		const { probe: _, ...read } = finding("p1");
		const judged: string[] = [];
		const judge: ScriptedReply = (messages, model) => {
			judged.push(model);
			return scriptVerifier(messages);
		};
		// The planner's reply after its report aborts the lens task, which then holds no outcome for the run.
		const abort: ScriptedReply = async () => {
			const reviewer = harness!.harness;
			const root = await reviewer.root(backgroundContext);
			const at = Revision.key((await Changeset.resolve(repo, "main...feature")).revision);
			const task = (await reviewer.snapshot(ReviewIndex, root.id, backgroundContext))!.reviews[at]!.task;
			await reviewer.abortTask(task as TaskId, backgroundContext);
			return fauxAssistantMessage("Done.");
		};
		const { run } = await review(
			{
				planner: [call("report_finding", read), abort],
				prober: [],
				others: [{ match: "Melian adversarial verifier", replies: [judge, judge] }],
			},
			{
				fake,
				...plannerFirst(provider, "plan"),
				plan: async (config, lenses, models) => {
					const { catalog, credentials } = await planInputs(models.review);
					return ReviewPlan.resolve({
						config,
						routes: { committed: config.models, overridden: {}, lensTiers: {}, retiered: {} },
						catalog,
						credentials,
						lenses,
						checks: ["lens.trust-boundary"],
					});
				},
			},
		);
		expect((await failure(run)).code).toBe("lensFailed");
		expect(judged[0]).toBe("probe");
	});
});

// Every fixed line Melian sends a lens, its planner or its prober as a system prompt or an input comes from what the
// run's request key holds: the run's stored instructions, prompt and prober instructions, the injection policy, the
// continue prompt, or a template of the probing wording table. Its limits: it reads turns, not tool results, and only
// the turns this script drives; text inside a boundary is the change's, so it is set aside. Pi wraps each system prompt
// section in tags named for its key. The key holds the policy section's name, so its tags count as keyed; Pi's own
// `instructions` tags are Pi Durable's rendering, which the key holds by its installed release.
describe("the turns a lens run is sent", () => {
	const boundary = /<untrusted-[^\s>]+(?: label="[^"]*")?>[\s\S]*?<\/untrusted-[^\s>]+>/g;
	const linesOf = (text: string) =>
		text
			.replace(boundary, "")
			.split("\n")
			.map((line) => line.trim())
			.filter((line) => line !== "");
	const template = (text: string) =>
		new RegExp(`^${text.replace(/[.*+?^$()|[\]\\]/g, "\\$&").replace(/\{[a-zA-Z]+\}/g, "[\\s\\S]*")}$`);

	it("holds no fixed line that the run's request key does not, through an escalation, a plan and both reminders", async () => {
		const fake = createFakeModels();
		const { probe: _, ...plain } = finding("p0");
		const scripts = {
			planner: [],
			prober: [
				call("run_probe", { attack: 1, script: failing }),
				(messages: Parameters<Extract<ScriptedReply, (...args: never[]) => unknown>>[0]) =>
					call("report_finding", finding(/probe (p[0-9]+)/.exec(lastResults(messages))?.[1] ?? "p0")),
				fauxAssistantMessage("Done."),
				call("skip_attack", { attack: 2, reason: "it needs the network" }),
				fauxAssistantMessage("Reported 1 finding."),
			],
			others: [
				{
					match: planner,
					replies: [
						fauxAssistantMessage("Nothing."),
						call("record_plan", { attacks: [attack, { ...attack, target: "src/load.ts again" }] }),
						plan[1]!,
					],
				},
				{ match: reviewer, replies: [call("report_finding", plain), fauxAssistantMessage("Reported 1 finding.")] },
			],
		};
		const { run, requests, changeset } = await review(scripts, escalating(fake));
		await run.catch((error: ReviewError) => ({ verdict: error.verdict! }));
		const store = harness!.harness;
		const root = await store.root(backgroundContext);
		const at = Revision.key(changeset.revision);
		const task = (await store.snapshot(ReviewIndex, root.id, backgroundContext))!.reviews[at]!.task;
		const input = (await store.getTask(task as TaskId, backgroundContext))!.input as {
			revision: { nonce: string };
			lenses: {
				instructions: string;
				prompt: string;
				probe?: { instructions: string };
				escalation?: { next?: unknown };
			}[];
		};
		type Run = (typeof input.lenses)[number];
		const runs = input.lenses.flatMap((each) => [
			each,
			...(each.escalation?.next === undefined ? [] : [each.escalation.next as Run]),
		]);
		expect(runs.map((each) => each.probe !== undefined)).toEqual([false, true]);
		const keyed = new Set(
			[
				...runs.flatMap((each) => [each.instructions, each.prompt, each.probe?.instructions ?? ""]),
				injectionPolicy(input.revision.nonce),
				...Object.values(handoverWording),
			].flatMap(linesOf),
		);
		for (const section of ["instructions", injectionPolicySection.key])
			keyed.add(`<${section}>`).add(`</${section}>`);
		const templates = Object.values(probingWordingOf("trust-boundary")).flatMap(linesOf).map(template);
		const sent = [reviewer, planner, prober].flatMap((who) =>
			requests[who]!.flatMap((messages) =>
				messages
					.filter(({ role }) => role === "system" || role === "user")
					.flatMap((message) => linesOf(textOf(message))),
			),
		);
		// The script reached each kind of turn it claims to: the carried findings, the plan, and both reminders.
		expect(sent).toContain(probingWording.carriedHeading);
		expect(sent.some((line) => line.startsWith("The attack plan for this change follows"))).toBe(true);
		expect(sent).toContain(probingWordingOf("trust-boundary").recordPlan);
		expect(sent.some((line) => line.startsWith("Attack 2 has no probe that showed anything, nor a skip"))).toBe(true);
		expect(sent.filter((line) => !keyed.has(line) && !templates.some((each) => each.test(line)))).toEqual([]);
	});
});

// The turns a planner and prober of the trust-boundary lens's wording were sent through an escalation, a plan and both
// reminders, with the nonce and commits written as names. `proberOf` is the text that finds the prober's conversation.
async function probingTurns(options: NonNullable<Parameters<typeof review>[1]>, proberOf: string): Promise<string> {
	const { probe: _, ...plain } = finding("p0");
	const proberReplies: ScriptedReply[] = [
		call("run_probe", { attack: 1, script: failing }),
		(messages: Parameters<Extract<ScriptedReply, (...args: never[]) => unknown>>[0]) =>
			call("report_finding", finding(/probe (p[0-9]+)/.exec(lastResults(messages))?.[1] ?? "p0")),
		fauxAssistantMessage("Done."),
		call("skip_attack", { attack: 2, reason: "it needs the network" }),
		fauxAssistantMessage("Reported 1 finding."),
	];
	const scripts = {
		planner: [],
		prober: proberOf === prober ? proberReplies : [],
		others: [
			...(proberOf === prober ? [] : [{ match: proberOf, replies: proberReplies }]),
			{
				match: planner,
				replies: [
					fauxAssistantMessage("Nothing."),
					call("record_plan", { attacks: [attack, { ...attack, target: "src/load.ts again" }] }),
					plan[1]!,
				],
			},
			{ match: reviewer, replies: [call("report_finding", plain), fauxAssistantMessage("Reported 1 finding.")] },
		],
	};
	const { run, requests, changeset } = await review(scripts, options);
	// The review blocks on its finding; anything else it throws is the failure to show.
	await run.catch((error: unknown) => {
		if (!(error instanceof ReviewError)) throw error;
	});
	const store = harness!.harness;
	const root = await store.root(backgroundContext);
	const task = (await store.snapshot(ReviewIndex, root.id, backgroundContext))!.reviews[
		Revision.key(changeset.revision)
	]!.task;
	const { nonce } = (
		(await store.getTask(task as TaskId, backgroundContext))!.input as { revision: { nonce: string } }
	).revision;
	const turns = [planner, proberOf].flatMap((who) =>
		requests[who]!.map((messages, index) =>
			[
				`=== ${who === planner ? "planner" : "prober"} request ${index + 1} ===`,
				...messages
					.filter(({ role }) => role === "system" || role === "user")
					.map((message) => `--- ${message.role} ---\n${textOf(message)}`),
			].join("\n"),
		),
	);
	// The nonce is drawn afresh and the commits are dated, so each is written as a name.
	const { base, head } = changeset.revision;
	const shown = turns
		.join("\n\n")
		.replaceAll(nonce, "NONCE")
		.replaceAll(base.slice(0, 12), "BASE")
		.replaceAll(head.slice(0, 12), "HEAD");
	return shown;
}

// The golden was written by main's code at 512c8ae2, before lenses had probing wording of their own, and rewritten
// by its test for issue #511, whose wording names where the checkout is, the stand-in rule and the cause file. Issue #493
// changed the prober's sentence on probes that show nothing and its reminder, by the maintainer's rulings of 2026-11-16
// and 2026-11-17. Issue #660 changed the reminder to name each failed probe left open, by the maintainer's ruling of
// 2026-11-28. Issue #655 dropped the suspicion sentence from these turns, which cannot report one, and left the
// planner's scale only the levels the lens's body does not define. Issue #690 added the prober's paragraph on what the
// sandbox allows, for every repository. Issue #738 gave the planner the change's file list and read_diff in place of
// the quoted diff. Any other change to what the trust-boundary lens's planner and prober are shown fails it.
describe("the trust-boundary lens's probing turns", () => {
	it("are what the golden records, byte for byte, through an escalation, a plan and both reminders", async () => {
		const shown = await probingTurns(escalating(createFakeModels()), prober);
		await expect(`${shown}\n`).toMatchFileSnapshot("golden/trust-boundary-probing-turns.txt");
	});

	// The maintainer ruled on 2026-11-16 that Melian's own rounds probe through a lens that extends trust-boundary
	// under another name, so that lens's planner and prober read trust-boundary's wording, and only its name differs.
	it("are sent, byte for byte but for its name, to a lens that extends trust-boundary under another name", async () => {
		const name = "trust-boundary-probes";
		const options = escalating(createFakeModels());
		const shown = await probingTurns(
			{
				...options,
				decider: new RecordedDecider(
					{ triage: { version: "1", answers: { [name]: { distribution: { quick: 1 } } } } },
					{ name: "recorded" },
				),
				lens: (lens: Lens) => Lens.from({ ...options.lens(lens).toJSON(), name, probesAs: "trust-boundary" }),
				config: {
					...options.config,
					tiers: { full: [`lens.${name}`] },
					lenses: { [name]: options.config.lenses["trust-boundary"] },
				},
			},
			`You are the prober for the ${name} lens`,
		);
		expect(shown).toContain(name);
		const golden = readFileSync(new URL("golden/trust-boundary-probing-turns.txt", import.meta.url), "utf8");
		expect(`${shown.replaceAll(name, "trust-boundary")}\n`).toBe(golden);
	});
});

describe("a review that requires probes", { timeout: 60_000 }, () => {
	// The review's record of the lens and the gaps it reported, whether the review passed or failed.
	async function settled(run: Promise<{ verdict: { ran?: readonly CheckRecord[]; notRun: readonly CheckRecord[] } }>) {
		const verdict = await run.then(
			(done) => done.verdict,
			(thrown: unknown) => {
				if (!(thrown instanceof ReviewError) || thrown.verdict === undefined) throw thrown;
				return thrown.verdict;
			},
		);
		return record(verdict);
	}

	it("fails a level that cannot probe here rather than run it without probes, and reports why", async () => {
		const gaps: unknown[] = [];
		const { run, requests } = await withoutProbes({
			writer: { trusted: false, detail: "octocat has read permission" },
			requireProbes: true,
			probeGap: (gap) => gaps.push(gap),
		});
		expect(await settled(run)).toMatchObject({
			status: "failed",
			level: "deep",
			reason: "probes are required, and deep ran without probes, which cannot run here: octocat has read permission",
		});
		expect(gaps).toEqual([{ check: "lens.trust-boundary", level: "deep", cause: "untrusted-writer" }]);
		expect(requests[reviewer]).toEqual([]);
	});

	it.each([
		["no writer", { writer: undefined }, "no-writer"],
		[
			"a sandbox that cannot run",
			{ sandbox: { ...unconfinedSandbox(), unavailable: () => "no seatbelt" } },
			"sandbox-unavailable",
		],
		["a prober's tier with no model", { lens: probingWith({ prober: "light" }) }, "prober-tier-unrouted"],
	] as const)("names the cause for %s", async (_, options, cause) => {
		const gaps: { cause: string }[] = [];
		const { run } = await withoutProbes({ ...options, requireProbes: true, probeGap: (gap) => gaps.push(gap) });
		expect((await settled(run)).status).toBe("failed");
		expect(gaps.map((gap) => gap.cause)).toEqual([cause]);
	});

	it("names the cause when the base policy trusts no writer", async () => {
		withBasePolicy("trust:\n  writers: false\n");
		const gaps: { cause: string }[] = [];
		const { run } = await withoutProbes({
			writer: { trusted: true, by: "writer" },
			requireProbes: true,
			probeGap: (gap) => gaps.push(gap),
		});
		expect((await settled(run)).status).toBe("failed");
		expect(gaps.map((gap) => gap.cause)).toEqual(["writers-untrusted"]);
	});

	it("names the cause when the head refuses probes", async () => {
		const limits = headTreeLimits as { entries: number };
		const entries = limits.entries;
		limits.entries = 1;
		onTestFinished(() => {
			limits.entries = entries;
		});
		const gaps: { cause: string }[] = [];
		const { run } = await withoutProbes({ requireProbes: true, probeGap: (gap) => gaps.push(gap) });
		expect((await settled(run)).status).toBe("failed");
		expect(gaps.map((gap) => gap.cause)).toEqual(["head-refuses"]);
	});

	it("names the cause when the plan refuses its prober's tier", async () => {
		const fake = createFakeModels();
		const gaps: { cause: string }[] = [];
		const { run } = await withoutProbes({
			fake,
			lens: probingWith({ prober: "medium" }),
			config: {
				models: {
					heavy: { model: `${fake.ref().provider}/${fake.ref().modelId}` },
					medium: { accept: ["nowhere/model"], unavailable: "fail" },
				},
			},
			plan: async (config, lenses, fake) => {
				const { catalog, credentials } = await planInputs(fake.review);
				return ReviewPlan.resolve({
					config,
					routes: { committed: config.models, overridden: {}, lensTiers: {}, retiered: {} },
					catalog,
					credentials,
					lenses,
					checks: ["lens.trust-boundary"],
				});
			},
			requireProbes: true,
			probeGap: (gap) => gaps.push(gap),
		});
		expect((await settled(run)).status).toBe("failed");
		expect(gaps.map((gap) => gap.cause)).toEqual(["prober-tier-refused"]);
	});

	it("still runs a level that does not probe", async () => {
		const gaps: unknown[] = [];
		const { run } = await withoutProbes({
			writer: { trusted: false, detail: "octocat has read permission" },
			lens: (lens) => lens,
			requireProbes: true,
			probeGap: (gap) => gaps.push(gap),
		});
		expect(await settled(run)).toMatchObject({ status: "ran", level: "deep" });
		expect(gaps).toEqual([]);
	});

	it("passes a level whose probes ran, and one whose planner found nothing to probe", async () => {
		const gaps: unknown[] = [];
		const { run } = await review(
			{ planner: plan, prober: probing(failing) },
			{ requireProbes: true, probeGap: (gap) => gaps.push(gap) },
		);
		expect(await settled(run)).toMatchObject({ status: "ran" });
		await harness?.close();
		harness = undefined;
		const empty = await review(
			{ planner: [call("record_plan", { attacks: [] }), plan[1]!], prober: [] },
			{ requireProbes: true, probeGap: (gap) => gaps.push(gap) },
		);
		expect(await settled(empty.run)).toMatchObject({ status: "ran" });
		expect(gaps).toEqual([]);
	});

	// A prober whose one probe the sandbox refuses, which then skips the attack.
	const refusing = (requireProbes: boolean, gaps: unknown[]) => {
		const base = unconfinedSandbox();
		return review(
			{
				planner: plan,
				prober: [
					call("run_probe", { attack: 1, script: passing }),
					fauxAssistantMessage("Done."),
					call("skip_attack", { attack: 1, reason: "the sandbox refused its probe" }),
					fauxAssistantMessage("Skipped it."),
				],
			},
			{
				sandbox: {
					...base,
					wrap: async (command, policy) => {
						if (inHeadTree(command)) throw new Error("no seatbelt now");
						return base.wrap(command, policy);
					},
				},
				requireProbes,
				probeGap: (gap) => gaps.push(gap),
			},
		);
	};

	it("fails a level whose prober asked for a probe that could not run, keeping the level's own reason", async () => {
		const passed = await settled((await refusing(false, [])).run);
		expect(passed.status).toBe("ran");
		await harness?.close();
		harness = undefined;
		const gaps: unknown[] = [];
		const failed = await settled((await refusing(true, gaps)).run);
		expect(failed).toEqual({
			...passed,
			status: "failed",
			reason: `probes are required, and 1 probe the deep prober asked for could not run; ${passed.reason}`,
		});
		expect(gaps).toEqual([{ check: "lens.trust-boundary", level: "deep", cause: "probe-refused" }]);
	});

	// Issue #893: a file named as Melian names the probe's script is an argument error, which the prober corrects.
	const colliding = call("run_probe", { attack: 1, script: passing, files: [{ path: "probe.mjs", text: passing }] });

	it("passes a level whose prober corrected a call the tool refused for its files, then ran the probe", async () => {
		const gaps: unknown[] = [];
		const { run } = await review(
			{
				planner: plan,
				prober: [colliding, call("run_probe", { attack: 1, script: passing }), fauxAssistantMessage("Done.")],
			},
			{ lens: probingWith({ timeout: 2_000 }), requireProbes: true, probeGap: (gap) => gaps.push(gap) },
		);
		expect((await settled(run)).status).toBe("ran");
		expect(gaps).toEqual([]);
	});

	it("still fails a level whose corrected probe the sandbox would not start, counting that probe alone", async () => {
		const gaps: unknown[] = [];
		const base = unconfinedSandbox();
		const { run } = await review(
			{
				planner: plan,
				prober: [
					colliding,
					call("run_probe", { attack: 1, script: passing }),
					fauxAssistantMessage("Done."),
					call("skip_attack", { attack: 1, reason: "the sandbox refused its probe" }),
					fauxAssistantMessage("Skipped it."),
				],
			},
			{
				sandbox: {
					...base,
					wrap: async (command, policy) => {
						if (inHeadTree(command)) throw new Error("no seatbelt now");
						return base.wrap(command, policy);
					},
				},
				requireProbes: true,
				probeGap: (gap) => gaps.push(gap),
			},
		);
		const failed = await settled(run);
		expect([failed.status, failed.reason?.split("; ")[0]]).toEqual([
			"failed",
			"probes are required, and 1 probe the deep prober asked for could not run",
		]);
		expect(gaps).toEqual([{ check: "lens.trust-boundary", level: "deep", cause: "probe-refused" }]);
	});

	const ending = (script: string, prober: ScriptedReply[], gaps: unknown[], rewrite?: string) =>
		review(
			{ planner: plan, prober: [call("run_probe", { attack: 1, script }), ...prober] },
			{
				lens: probingWith({ timeout: 2_000 }),
				...(rewrite === undefined ? {} : { rewrite: (command) => (inHeadTree(command) ? rewrite : command) }),
				requireProbes: true,
				probeGap: (gap) => gaps.push(gap),
			},
		);

	it.each([
		["timed out", "sleep 10"],
		["was cut at its output limit", "yes x | head -c 40000"],
		["was ended by a signal", "kill -9 $$"],
		["timed out, though its sandbox then exited with a code", "trap 'exit 3' TERM; sleep 10 & wait"],
	])("fails a level whose only probe of an attack %s", { tags: ["macos"] }, async (_, rewrite) => {
		const gaps: unknown[] = [];
		const { run } = await ending(
			passing,
			[fauxAssistantMessage("Done."), fauxAssistantMessage("Done.")],
			gaps,
			rewrite,
		);
		const failed = await settled(run);
		expect([failed.status, failed.reason?.split("; ")[0]]).toEqual([
			"failed",
			"probes are required, and every probe the deep prober ran for 1 attack showed nothing",
		]);
		expect(gaps).toEqual([{ check: "lens.trust-boundary", level: "deep", cause: "probe-inconclusive" }]);
	});

	it("fails a level that answered one attack while every probe of another showed nothing", {
		tags: ["macos"],
	}, async () => {
		const gaps: unknown[] = [];
		let heads = 0;
		const { run } = await review(
			{
				planner: [call("record_plan", { attacks: [attack, { ...attack, target: "src/load.ts again" }] }), plan[1]!],
				prober: [
					call("run_probe", { attack: 1, script: passing }),
					call("run_probe", { attack: 2, script: passing }),
					fauxAssistantMessage("Done."),
					fauxAssistantMessage("Done."),
				],
			},
			{
				lens: probingWith({ timeout: 2_000 }),
				rewrite: (command) => (inHeadTree(command) && ++heads === 2 ? "sleep 10" : command),
				requireProbes: true,
				probeGap: (gap) => gaps.push(gap),
			},
		);
		const failed = await settled(run);
		expect([heads, failed.status, failed.reason?.split("; ")[0]]).toEqual([
			2,
			"failed",
			"probes are required, and every probe the deep prober ran for 1 attack showed nothing",
		]);
		expect(gaps).toEqual([{ check: "lens.trust-boundary", level: "deep", cause: "probe-inconclusive" }]);
	});

	it("fails a level whose only probe of an attack exited before its runner started, as a sandbox that cannot launch does", async () => {
		const gaps: unknown[] = [];
		const { run } = await ending(
			passing,
			[
				fauxAssistantMessage("Done."),
				call("skip_attack", { attack: 1, reason: "the sandbox did not start its probe" }),
				fauxAssistantMessage("Skipped it."),
			],
			gaps,
			"exit 1",
		);
		const failed = await settled(run);
		expect([failed.status, failed.reason?.split("; ")[0]]).toEqual([
			"failed",
			"probes are required, and 1 probe the deep prober asked for could not run",
		]);
		expect(gaps).toEqual([{ check: "lens.trust-boundary", level: "deep", cause: "probe-refused" }]);
	});

	it.each([
		["passed", passing, [fauxAssistantMessage("Done.")]],
		["failed, with its finding", failing, probing(failing).slice(1)],
	])("passes a level whose probe of its attack %s", async (_, script, replies) => {
		const gaps: unknown[] = [];
		const { run } = await ending(script, replies, gaps);
		expect((await settled(run)).status).toBe("ran");
		expect(gaps).toEqual([]);
	});

	it("passes a level whose prober skipped, with its reason, an attack its probe showed nothing on", {
		tags: ["macos"],
	}, async () => {
		const gaps: unknown[] = [];
		const { run } = await ending(
			passing,
			[call("skip_attack", { attack: 1, reason: "its probe timed out" }), fauxAssistantMessage("Skipped it.")],
			gaps,
			"sleep 10",
		);
		expect((await settled(run)).status).toBe("ran");
		expect(gaps).toEqual([]);
	});

	it("passes a level whose later probe of an attack ran to its end after one that showed nothing", {
		tags: ["macos"],
	}, async () => {
		const gaps: unknown[] = [];
		let heads = 0;
		const { run } = await review(
			{
				planner: plan,
				prober: [
					call("run_probe", { attack: 1, script: passing }),
					call("run_probe", { attack: 1, script: passing }),
					fauxAssistantMessage("Done."),
				],
			},
			{
				lens: probingWith({ timeout: 2_000 }),
				rewrite: (command) => (inHeadTree(command) && ++heads === 1 ? "sleep 10" : command),
				requireProbes: true,
				probeGap: (gap) => gaps.push(gap),
			},
		);
		expect((await settled(run)).status).toBe("ran");
		expect([heads, gaps]).toEqual([2, []]);
	});

	it("passes a level whose prober skipped every attack without asking for a probe", async () => {
		const gaps: unknown[] = [];
		const { run } = await review(
			{
				planner: plan,
				prober: [call("skip_attack", { attack: 1, reason: "nothing to run" }), fauxAssistantMessage("Skipped it.")],
			},
			{ requireProbes: true, probeGap: (gap) => gaps.push(gap) },
		);
		expect((await settled(run)).status).toBe("ran");
		expect(gaps).toEqual([]);
	});

	it("names the quick level when it and its escalation would both run without probes", async () => {
		const fake = createFakeModels();
		const options = escalating(fake);
		const gaps: unknown[] = [];
		const { run } = await withoutProbes({
			...options,
			lens: (lens) => {
				const careful = options.lens(lens);
				return Lens.from({
					...careful.toJSON(),
					levels: { ...careful.levels, quick: { ...careful.level("quick"), probe: {} } },
				});
			},
			writer: { trusted: false, detail: "octocat has read permission" },
			requireProbes: true,
			probeGap: (gap) => gaps.push(gap),
		});
		expect(await settled(run)).toMatchObject({ status: "failed", level: "quick" });
		expect(gaps).toEqual([{ check: "lens.trust-boundary", level: "quick", cause: "untrusted-writer" }]);
	});

	it("checks no level above one triage did not choose quick for", async () => {
		const fake = createFakeModels();
		const options = escalating(fake);
		const gaps: unknown[] = [];
		const { run } = await withoutProbes({
			...options,
			decider: new RecordedDecider(
				{ triage: { version: "1", answers: { "trust-boundary": { distribution: { careful: 1 } } } } },
				{ name: "recorded" },
			),
			lens: probingWith({}),
			config: {
				...options.config,
				lenses: { "trust-boundary": { level: { floor: "quick", ceiling: "deep" } } },
			},
			writer: { trusted: false, detail: "octocat has read permission" },
			requireProbes: true,
			probeGap: (gap) => gaps.push(gap),
		});
		expect(await settled(run)).toMatchObject({ status: "ran", level: "careful" });
		expect(gaps).toEqual([]);
	});

	it("fails a level that cannot probe when the host takes no gaps", async () => {
		const { run } = await withoutProbes({
			writer: { trusted: false, detail: "octocat has read permission" },
			requireProbes: true,
		});
		expect(await settled(run)).toMatchObject({ status: "failed", level: "deep" });
	});

	it("fails a level whose prober's probe could not run when the host takes no gaps", async () => {
		const base = unconfinedSandbox();
		const { run } = await review(
			{
				planner: plan,
				prober: [
					call("run_probe", { attack: 1, script: passing }),
					fauxAssistantMessage("Done."),
					call("skip_attack", { attack: 1, reason: "the sandbox refused its probe" }),
					fauxAssistantMessage("Skipped it."),
				],
			},
			{
				sandbox: {
					...base,
					wrap: async (command, policy) => {
						if (inHeadTree(command)) throw new Error("no seatbelt now");
						return base.wrap(command, policy);
					},
				},
				requireProbes: true,
			},
		);
		expect((await settled(run)).status).toBe("failed");
	});

	it("fails a level whose quick run's probe could not run, though the level it escalated to probed", async () => {
		const fake = createFakeModels();
		const options = escalating(fake);
		const base = unconfinedSandbox();
		let refusals = 1;
		const gaps: unknown[] = [];
		const { run } = await review(
			{
				planner: [...plan, ...plan],
				prober: [
					call("run_probe", { attack: 1, script: passing }),
					...probing(failing),
					call("run_probe", { attack: 1, script: passing }),
					fauxAssistantMessage("Done."),
				],
			},
			{
				...options,
				lens: (lens) =>
					Lens.from({
						...lens.toJSON(),
						levels: {
							...lens.levels,
							quick: { ...lens.level("quick"), probe: {} },
							careful: { ...lens.level("careful"), probe: {} },
						},
					}),
				sandbox: {
					...base,
					wrap: async (command, policy) => {
						if (inHeadTree(command) && refusals-- > 0) throw new Error("no seatbelt now");
						return base.wrap(command, policy);
					},
				},
				requireProbes: true,
				probeGap: (gap) => gaps.push(gap),
			},
		);
		expect(await settled(run)).toMatchObject({ status: "failed", level: "careful" });
		expect(gaps).toEqual([{ check: "lens.trust-boundary", level: "quick", cause: "probe-refused" }]);
	});

	it("fails a level whose quick run's planner made no plan, though the level it escalated to probed", async () => {
		const options = escalating(createFakeModels());
		const { probe: _, ...read } = finding("p1");
		const gaps: unknown[] = [];
		const { run } = await review(
			{
				planner: [
					round([
						["report_finding", read],
						["read_file", { path: "src/load.ts" }],
						["read_file", { path: "src/load.ts" }],
					]),
					fauxAssistantMessage("Out of reads."),
					...plan,
				],
				prober: probing(failing),
			},
			{
				...options,
				lens: (lens) =>
					Lens.from({
						...lens.toJSON(),
						levels: {
							...lens.levels,
							quick: { ...lens.level("quick"), probe: {}, budget: { ...lens.level("quick").budget, tools: 2 } },
							careful: { ...lens.level("careful"), probe: {} },
						},
					}),
				requireProbes: true,
				probeGap: (gap) => gaps.push(gap),
			},
		);
		expect(await settled(run)).toMatchObject({ status: "failed", level: "careful" });
		expect(gaps).toEqual([{ check: "lens.trust-boundary", level: "quick", cause: "no-plan" }]);
	});

	it("fails as the lens failed when its task ended with no result", async () => {
		const aborted: ScriptedReply = async () => {
			const root = await harness!.harness.root(backgroundContext);
			const index = await harness!.harness.snapshot(ReviewIndex, root.id, backgroundContext);
			await harness!.harness.abortTask(Object.values(index!.reviews)[0]!.task as TaskId, backgroundContext);
			return fauxAssistantMessage("Reported 0 findings.");
		};
		const { run } = await review(
			{ planner: [], prober: [], others: [{ match: reviewer, replies: [aborted] }] },
			{ lens: (lens) => lens, requireProbes: true, probeGap: () => {} },
		);
		await expect(run).rejects.toMatchObject({ code: "lensFailed" });
	});

	it("fails a quick level whose escalation would run without probes, before it runs", async () => {
		const fake = createFakeModels();
		const gaps: unknown[] = [];
		const { run, requests } = await withoutProbes({
			...escalating(fake),
			writer: { trusted: false, detail: "octocat has read permission" },
			requireProbes: true,
			probeGap: (gap) => gaps.push(gap),
		});
		expect(await settled(run)).toMatchObject({ status: "failed", level: "careful" });
		expect(gaps).toEqual([{ check: "lens.trust-boundary", level: "careful", cause: "untrusted-writer" }]);
		expect(requests[reviewer]).toEqual([]);
	});
});

// Issue #713: a probing run's planner reports under `<version>@<level>@planner`, a source of its own. Every reader
// learns that source before the writer moves to it, so these tests plant a sighting under it by hand.
describe("a sighting under a probing planner's own source", { timeout: 60_000 }, () => {
	const { probe: _, ...read } = finding("p1");
	const skip = [
		call("skip_attack", { attack: 1, reason: "no probe can run a workflow" }),
		fauxAssistantMessage("Reported 0 findings."),
	];

	// Moves every lens sighting at the reviewed head to the planner's source, as `report_finding` writes it once the
	// planner reports under its own, and bumps the head's findings version so the next review adjudicates again.
	async function plantAsPlanner(changeset: Changeset) {
		const at = Revision.key(changeset.revision);
		const root = await harness!.harness.root(backgroundContext);
		await root.commit(async (tx) => {
			const state = await tx.doc(FindingsDocument, root.id);
			for (const item of Object.values(state.items)) {
				const sightings = item.sightings[at] ?? {};
				for (const [key, sighting] of Object.entries(sightings)) {
					const { source } = sighting.properties;
					if (!source.check.startsWith("lens.") || source.version?.endsWith("@planner")) continue;
					const planned = { ...source, version: `${source.version}@planner` };
					delete sightings[key];
					sightings[`${planned.check}@${planned.version}`] = {
						...sighting,
						properties: { ...sighting.properties, source: planned },
					};
				}
			}
			state.versions[at] = (state.versions[at] ?? 0) + 1;
		}, backgroundContext);
	}

	it("keeps a finding that only a planted planner sighting holds", async () => {
		const fake = createFakeModels();
		const first = await review({ planner: [call("report_finding", read), ...plan], prober: skip }, { fake });
		const found = (await first.run.catch((error: ReviewError) => ({ verdict: error.verdict! }))).verdict;
		expect(found.counted().map((each) => each.ruleId)).toEqual(["path-traversal"]);
		await plantAsPlanner(first.changeset);
		const again = await review({ planner: [call("report_finding", read), ...plan], prober: skip }, { fake });
		const { verdict } = await again.run.catch((error: ReviewError) => ({ verdict: error.verdict! }));
		expect(again.requests[planner]).toHaveLength(0);
		expect(verdict.counted().map((each) => [each.ruleId, each.properties.source])).toEqual([
			["path-traversal", { check: "lens.trust-boundary", version: expect.stringMatching(/@deep@planner$/) }],
		]);
	});

	// The planner reports, then its next reply moves the sighting to its own source before it records its plan, so the
	// run's outcome reads it there.
	const plantedMidRun = async () => {
		const changeset = await Changeset.resolve(repo, "main...feature");
		return [
			call("report_finding", read),
			async () => {
				await plantAsPlanner(changeset);
				return plan[0]!;
			},
			plan[1]!,
		] as ScriptedReply[];
	};

	it("says on the lens's line that a planted planner sighting rests on no probe", async () => {
		const { run } = await review({ planner: await plantedMidRun(), prober: skip });
		const { verdict } = await run.catch((error: ReviewError) => ({ verdict: error.verdict! }));
		expect(record(verdict).reason).toContain("1 of its findings rests on no probe");
	});

	it("says the lens's findings budget ran out when a planted planner sighting reached it", async () => {
		const { run } = await review(
			{ planner: await plantedMidRun(), prober: skip },
			{ lens: probingWith({}, { findings: 1 }) },
		);
		const { verdict } = await run.catch((error: ReviewError) => ({ verdict: error.verdict! }));
		expect(record(verdict).reason).toContain("its findings budget of 1 ran out");
	});

	it("shares a planted planner sighting in its lens's record, so the recorded round reads the same verdict", async () => {
		withBasePolicy("lenses:\n  trust-boundary:\n    level:\n      floor: deep\n");
		const records = new MemoryRecordStore({ payloads: reviewPayloads });
		const policy = { kind: "revision", commit: gitIn(repo, "rev-parse", "main") } as const;
		const { run, changeset, config, lenses } = await review(
			{ planner: await plantedMidRun(), prober: skip },
			{ records, policy },
		);
		const { verdict } = await run.catch((error: ReviewError) => ({ verdict: error.verdict! }));
		expect(verdict.counted().map((each) => each.ruleId)).toEqual(["path-traversal"]);
		const stored = await records.list(changeset.id);
		const round = SharedRecord.parseEnvelope(stored.filter(({ kind }) => kind === "round").at(-1)!).id;
		const recorded = RecordedRound.of(stored, round, () => true);
		expect(recorded.refusal()).toBeUndefined();
		const tier = await reviewedTier({ changeset, config, lenses, policy });
		const read = await recorded.verdict({ revision: changeset.revision, config, repoRoot: repo, policy, tier });
		expectSharedVerdict(read.toJSON(), verdict.toJSON());
	});

	it("counts a planted planner sighting a probing quick run carried, which the level it escalated to kept", async () => {
		const options = escalating(createFakeModels());
		const [plans, answer] = plan;
		const { run, requests } = await review(
			{ planner: [...(await plantedMidRun()), plans!, answer!], prober: [...skip, ...skip] },
			{
				...options,
				lens: (lens) => {
					const careful = options.lens(lens);
					return Lens.from({
						...careful.toJSON(),
						levels: { ...careful.levels, quick: { ...careful.level("quick"), probe: {} } },
					});
				},
			},
		);
		const { verdict } = await run.catch((error: ReviewError) => ({ verdict: error.verdict! }));
		expect(requests[planner]).toHaveLength(5);
		expect(record(verdict)).toMatchObject({ level: "careful" });
		expect(verdict.counted().map((each) => [each.ruleId, each.properties.source])).toEqual([
			["path-traversal", { check: "lens.trust-boundary", version: expect.stringMatching(/@quick@planner$/) }],
		]);
	});

	it("drops a planted planner sighting that a rerun does not report again", async () => {
		const fake = createFakeModels();
		// The prober has no reply, so the lens fails, and the rerun runs it again.
		const first = await review({ planner: await plantedMidRun(), prober: skip.slice(0, 1) }, { fake });
		expect((await failure(first.run)).code).toBe("lensFailed");
		const again = await review({ planner: plan, prober: skip }, { fake, rerun: true });
		const { verdict } = await again.run.catch((error: ReviewError) => ({ verdict: error.verdict! }));
		expect(again.requests[planner]?.length).toBeGreaterThan(0);
		expect(verdict.counted()).toEqual([]);
	});

	it("attaches no probe to a claim that only a planted planner sighting makes", async () => {
		const fake = createFakeModels();
		const first = await review({ planner: plan, prober: probing(failing) }, { fake });
		await first.run;
		await plantAsPlanner(first.changeset);
		const again = await review({ planner: plan, prober: skip }, { fake });
		await again.run.catch((error: ReviewError) => ({ verdict: error.verdict! }));
		const verifier = again.requests["Melian adversarial verifier"]!;
		expect(verifier.length).toBeGreaterThan(0);
		expect(systemPromptOf(verifier[0]!)).not.toMatch(/rests on probe/);
	});

	it("verifies a claim that only a planted planner sighting makes", async () => {
		const fake = createFakeModels();
		// The prober has no reply, so the lens fails, and the rerun runs it again.
		const first = await review({ planner: await plantedMidRun(), prober: skip.slice(0, 1) }, { fake });
		expect((await failure(first.run)).code).toBe("lensFailed");
		const again = await review({ planner: [call("report_finding", read), ...plan], prober: skip }, { fake });
		const { verdict } = await again.run.catch((error: ReviewError) => ({ verdict: error.verdict! }));
		expect(again.requests["Melian adversarial verifier"]?.length).toBeGreaterThan(0);
		expect(verdict.counted().map((each) => [each.ruleId, each.properties.verification?.verdict])).toEqual([
			["path-traversal", "confirmed"],
		]);
	});
});
