import { rmSync } from "node:fs";
import {
	Changeset,
	defaultConfig,
	Lens,
	type LensPayloadV5,
	type MelianConfig,
	MemoryRecordStore,
	reviewPayloads,
	SharedRecord,
	Standards,
} from "@melian-agent/core";
import { RecordedDecider } from "@melian-agent/decisions";
import {
	CallerContext,
	createMemoryStorage,
	openReviewHarness,
	type ReviewHarness,
	reviewChangeset,
	type Storage,
} from "@melian-agent/pipeline";
import {
	createFakeModels,
	type FakeModels,
	fauxAssistantMessage,
	fauxToolCall,
	type ScriptedReply,
	scriptConversations,
	systemPromptOf,
	textOf,
	unconfinedSandbox,
} from "@melian-agent/pipeline/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { baseAndHead, commit, gitIn, isolatedGitEnv, lines } from "./fixtures/repo.ts";

// Every file's text names the file and its side, so any of it in a request says which content reached the lens.
const marker = (path: string, side: "base" | "head") => `MARK_${path.replace(/\W/g, "_")}_${side}`;
const source = (path: string, side: "base" | "head") =>
	lines(`export function ${marker(path, side)}(value: number) {`, `\treturn value; // ${marker(path, side)}`, "}");
const standard = "AGENTS.md";
const decision = "docs/decisions/2026-01-01-one.md";
const design = "docs/design.md";
const changed = "src/a.ts";
const caller = "src/caller.ts";
const markdown = (path: string, side: "base" | "head") => lines(`# ${marker(path, side)}`, "", "Status: accepted.");

let repo: string;
let fake: FakeModels;
let storage: Storage;
let harness: ReviewHarness;

beforeEach(async () => {
	for (const [key, value] of Object.entries(isolatedGitEnv)) vi.stubEnv(key, value);
	const files = (side: "base" | "head") => ({
		[standard]: markdown(standard, side),
		[decision]: markdown(decision, side),
		[design]: markdown(design, side),
		[changed]: source(changed, side),
	});
	repo = baseAndHead({ ...files("base"), [caller]: source(caller, "head") }, files("head"));
	fake = createFakeModels();
	storage = createMemoryStorage();
	harness = await openReviewHarness(storage, fake.review, {
		retry: false,
		probeSandbox: unconfinedSandbox((command) => command),
	});
});
afterEach(async () => {
	await harness.close();
	vi.unstubAllEnvs();
	rmSync(repo, { recursive: true, force: true });
});

const done = fauxAssistantMessage("Done.");
const calling = (name: string, args: object) =>
	fauxAssistantMessage([fauxToolCall(name, args as Parameters<typeof fauxToolCall>[1])], { stopReason: "toolUse" });

type Options = {
	readonly lens: string;
	readonly level?: "careful" | "deep";
	readonly prepare?: (lens: Lens) => Lens;
	readonly standards?: Parameters<typeof reviewChangeset>[0]["standards"];
	readonly callers?: boolean;
	readonly replies?: Record<string, ScriptedReply[]>;
};

// One lens's review of the branch as it stands: every content whose text a request to the model held, and its record.
async function review(options: Options) {
	const { lens: name, level = "careful", prepare = (lens) => lens } = options;
	const changeset = await Changeset.resolve(repo, "main...feature");
	const { base, head } = changeset.revision;
	const policy = { kind: "revision", commit: base } as const;
	const paths = changeset.revision.paths();
	const ref = fake.ref();
	const config: MelianConfig = {
		...defaultConfig,
		tiers: { full: [`lens.${name}`] },
		stages: { "pull-request": "full" },
		lenses: { [name]: { level: { floor: level, ceiling: level } } },
		models: { heavy: { model: `${ref.provider}/${ref.modelId}` } },
	};
	const scripts = options.replies ?? { [`You are the ${name} reviewer`]: [done] };
	const requests = scriptConversations(
		fake,
		Object.entries(scripts).map(([match, replies]) => ({ match, replies })),
	);
	const store = new MemoryRecordStore({ payloads: reviewPayloads });
	await reviewChangeset({
		harness,
		changeset,
		config,
		lenses: (await Lens.load(repo, policy, paths)).filter((lens) => lens.name === name).map(prepare),
		standards: options.standards ?? (await Standards.load(repo, policy, paths)),
		models: fake.review,
		writer: { trusted: true, by: "reviewer" },
		checks: [],
		records: store,
		...(options.callers !== true
			? {}
			: {
					callers: CallerContext.from({
						groups: [
							{
								file: changed,
								symbol: marker(changed, "head"),
								callers: [{ name: marker(caller, "head"), file: caller, line: 1 }] as never,
								truncated: false,
							},
						],
						issues: [],
						notes: [],
						paths: [changed],
					}),
				}),
	});
	// The copy written as the lens ends, which no round names, and the copy the round names.
	const lists = (await store.list(changeset.id))
		.map((each) => SharedRecord.parseEnvelope(each))
		.filter(({ kind }) => kind === "lens")
		.map(({ payload }) => (payload as LensPayloadV5).delivery!.given);
	expect(lists).toHaveLength(2);
	expect(lists[0]).toEqual(lists[1]);
	const text = Object.values(requests)
		.flat()
		.flatMap((messages) => [systemPromptOf(messages), ...messages.map(textOf)])
		.join("\n");
	const sides = { base, head };
	const every = [standard, decision, design, changed, caller];
	const shown = every.flatMap((path) =>
		(["base", "head"] as const).filter((side) => text.includes(marker(path, side))).map((side) => ({ path, side })),
	);
	const oid = (path: string, side: "base" | "head") => gitIn(repo, "rev-parse", `${sides[side]}:${path}`);
	const contents = (...named: (readonly [string, "base" | "head"])[]) =>
		named
			.map(([path, side]) => ({ path, oid: oid(path, side) }))
			.sort((a, b) => (`${a.path} ${a.oid}` < `${b.path} ${b.oid}` ? -1 : 1));
	const given = lists[0]!;
	return {
		given,
		contents,
		shown,
		// The contents a request showed that the record leaves out.
		unlisted: shown.filter(
			({ path, side }) => !given?.some((each) => each.path === path && each.oid === oid(path, side)),
		),
		requests,
	};
}

describe("the contents a lens record says its run was given", { timeout: 60_000 }, () => {
	it("names the standards, the callers' files and the functions in its instructions and prompt", async () => {
		const { given, contents, unlisted, shown } = await review({ lens: "correctness", level: "deep", callers: true });
		expect(unlisted).toEqual([]);
		expect(shown).toEqual([
			{ path: standard, side: "base" },
			{ path: changed, side: "head" },
			{ path: caller, side: "head" },
		]);
		expect(given).toEqual(contents([standard, "base"], [changed, "head"], [caller, "head"]));
	});

	it("names both sides of each diff its prompt quotes to a lens with no tools", async () => {
		const { given, contents, unlisted } = await review({
			lens: "correctness",
			prepare: (lens) => Lens.from({ ...lens.toJSON(), tools: [] }),
		});
		expect(unlisted).toEqual([]);
		const diffs = [standard, decision, design, changed].flatMap(
			(path) =>
				[
					[path, "base"],
					[path, "head"],
				] as const,
		);
		expect(given).toEqual(contents(...diffs));
	});

	it("names the decisions and design files the design lens is given, with the changed functions", async () => {
		const { given, contents, unlisted } = await review({ lens: "design" });
		expect(unlisted).toEqual([]);
		expect(given).toEqual(contents([standard, "base"], [decision, "base"], [design, "base"], [changed, "head"]));
	});

	it("names what a planner is given, earlier findings' files included, and what its prober reads", async () => {
		const planner = "Your role at this level: the attack planner";
		const prober = "You are the prober for the trust-boundary lens";
		const report = {
			file: changed,
			line: 2,
			rule: "melian/other-defect",
			severity: "P2",
			explanation: { what: "Wrong", why: "Here", fix: "Fix it" },
			failureScenario: "Given one, it answers wrongly.",
			evidence: [{ file: changed, line: 2, role: "cause" }],
		};
		const attack = { target: "t", reason: "r", passing: "p", failing: "f" };
		const probing = (lens: Lens) =>
			Lens.from({
				...lens.toJSON(),
				levels: { ...lens.levels, deep: { ...lens.level("deep"), probe: {} } },
			});
		const run = (replies: Record<string, ScriptedReply[]>) =>
			review({ lens: "trust-boundary", level: "deep", prepare: probing, replies });
		const first = await run({
			[planner]: [calling("report_finding", report), calling("record_plan", { attacks: [] }), done],
			[prober]: [done],
		});
		expect(first.unlisted).toEqual([]);
		expect(first.given).toEqual(first.contents([standard, "base"], [decision, "base"], [changed, "head"]));
		const then = first.contents([changed, "head"])[0]!;
		commit(repo, { [changed]: lines("export const now = 1;") });
		const second = await run({
			[planner]: [calling("record_plan", { attacks: [attack] }), done],
			[prober]: [
				calling("read_file", { path: caller }),
				calling("run_probe", { attack: 1, script: 'console.log("held");' }),
				done,
			],
		});
		expect(second.unlisted.filter(({ path }) => path !== changed)).toEqual([]);
		// The earlier revision's own content of the file the earlier finding cites, not only this one's.
		expect(second.given).toContainEqual(then);
		expect(second.given!.map(({ path }) => path)).toContain(caller);
	});

	it.each([["the host's own standards text", [{ path: "GUIDE.md", content: "Be kind." }]]])(
		"calls the list short when the prompt holds %s, which no commit does",
		async (_, standards) => {
			const { given } = await review({ lens: "correctness", standards: standards as never });
			expect(given).toBeNull();
		},
	);

	it("calls the list short for standards read from the working tree", async () => {
		const changeset = await Changeset.resolve(repo, "main...feature");
		const standards = await Standards.load(repo, { kind: "worktree" } as never, changeset.revision.paths());
		const { given } = await review({ lens: "correctness", standards });
		expect(given).toBeNull();
	});

	it("names for an escalated run what its quick run was given, and not the reverse", async () => {
		const decider = new RecordedDecider({
			triage: { version: "1", answers: { correctness: { distribution: { quick: 1 } } } },
		});
		await harness.close();
		harness = await openReviewHarness(createMemoryStorage(), fake.review, { retry: false, decider });
		const report = {
			file: changed,
			line: 2,
			rule: "null-dereference",
			severity: "P1",
			explanation: { what: "Wrong", why: "Here", fix: "Fix it" },
			failureScenario: "Given one, it answers wrongly.",
			evidence: [{ file: changed, line: 2, role: "cause" }],
		};
		const changeset = await Changeset.resolve(repo, "main...feature");
		const ref = fake.ref();
		const model = { model: `${ref.provider}/${ref.modelId}` };
		const reviewer = "You are the correctness reviewer";
		const requests = scriptConversations(fake, [
			{
				match: reviewer,
				replies: [
					calling("read_file", { path: caller }),
					calling("report_finding", report),
					done,
					calling("read_file", { path: decision }),
					done,
				],
			},
		]);
		const store = new MemoryRecordStore({ payloads: reviewPayloads });
		await reviewChangeset({
			harness,
			changeset,
			config: {
				...defaultConfig,
				tiers: { full: ["lens.correctness"] },
				stages: { "pull-request": "full" },
				triage: { escalateAt: "P1" },
				models: { heavy: model, medium: model },
			},
			lenses: (await Lens.builtins()).filter(({ name }) => name === "correctness"),
			standards: [],
			models: fake.review,
			checks: [],
			records: store,
			decider,
		});
		expect(requests[reviewer]).toHaveLength(5);
		const lists = (await store.list(changeset.id))
			.map((each) => SharedRecord.parseEnvelope(each))
			.filter(({ kind }) => kind === "lens")
			.map(({ payload }) => payload as LensPayloadV5)
			.map(({ level, delivery }) => [level, ...delivery!.given!.map(({ path }) => path)].join(" "));
		expect(new Set(lists)).toEqual(
			new Set([`quick ${changed} ${caller}`, `careful ${decision} ${changed} ${caller}`]),
		);
	});
});
