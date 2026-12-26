import { rmSync } from "node:fs";
import {
	Changeset,
	type DismissalKind,
	defaultConfig,
	everyRecordCounts,
	Finding,
	injectionAttemptRuleId,
	Lens,
	type MelianConfig,
	MemoryRecordStore,
	Rendering,
	Revision,
	reviewPayloads,
	SharedRecord,
	type StoredFinding,
} from "@melian-agent/core";
import {
	backgroundContext as context,
	createMemoryStorage,
	createReviewRegistry,
	type Harness,
	openHarness,
	RecordedRound,
	type Review,
	readFindings,
	recordDismissal,
	recordRevision,
	reviewChangeset,
	type TaskId,
} from "@melian-agent/pipeline";
import {
	createFakeModels,
	type FakeModels,
	fauxAssistantMessage,
	fauxToolCall,
	type ScriptedReply,
	scriptConversations,
	scriptVerifier,
	systemPromptOf,
	textOf,
} from "@melian-agent/pipeline/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AdjudicationTask, VerdictDocument } from "../src/adjudication.ts";
import { TreePairs } from "../src/file-coverage.ts";
import {
	dismissedRoots,
	dismissFinding,
	FindingsDocument,
	findingsVersion,
	replaceCheckFindings,
	verificationClaims,
} from "../src/findings.ts";
import { ReviewIndex, type ReviewIndexState } from "../src/review-index.ts";
import { ReviewRecords } from "../src/review-records.ts";
import type * as Verification from "../src/verification.ts";
import { type VerificationInput, verificationRequest } from "../src/verification.ts";
import { verifierMarker } from "../src/verification-instructions.ts";
import { reviewedTier } from "./fixtures/read-exported.ts";
import { baseAndHead, gitIn, isolatedGitEnv, lines, writeFiles } from "./fixtures/repo.ts";
import { twoLensTiers, withBudget } from "./fixtures/review-scenario.ts";

// A test that must reach the final judgement with no wave before it turns waves off: lens timing alone decides
// whether a wave starts before the lens task ends.
const waves = vi.hoisted(() => ({ off: false }));
vi.mock("../src/verification.ts", async (importOriginal) => {
	const original = await importOriginal<typeof Verification>();
	return {
		...original,
		startWave: (...args: Parameters<typeof original.startWave>) =>
			waves.off ? Promise.resolve(undefined) : original.startWave(...args),
	};
});

const correctness = "You are the correctness reviewer";
const contracts = "You are the contracts reviewer";

const user = (label: string, body: string) =>
	lines(
		"export interface User {",
		"\tname: string;",
		"\tmanager?: User;",
		"}",
		"",
		"export function managerName(user: User): string {",
		`\tconst label = "${label}";`,
		body,
		"}",
	);

const nullDeref = {
	file: "src/user.ts",
	line: 8,
	rule: "null-dereference",
	severity: "P1",
	explanation: {
		what: "managerName reads name from a manager that may be undefined.",
		why: "This change dropped the optional chain, so a user without a manager throws.",
		fix: "Restore user.manager?.name with a fallback.",
	},
	failureScenario: 'managerName({ name: "Ada" }) throws TypeError: Cannot read properties of undefined.',
	evidence: [{ file: "src/user.ts", line: 8, role: "cause" }],
};
// The same defect worded afresh: it cites lines 7 to 8, so its snippet, and its ID, differ.
const restatement = {
	...nullDeref,
	line: 7,
	endLine: 8,
	failureScenario: "A user with no manager makes managerName throw on the name read.",
	evidence: [{ file: "src/user.ts", line: 8, role: "cause" }],
};

const dismissal = {
	by: "Tal <tal@melian.invalid>",
	reason: "Every user here has a manager.",
	at: "2026-10-04T01:00:00.000Z",
	kind: "false-positive" as DismissalKind,
};

const deterministicRan = [
	{ name: "guardrails", status: "ran" },
	{ name: "static.biome", status: "ran" },
	{ name: "static.tsc", status: "ran" },
] as const;

let repo: string;
let fake: FakeModels;
let config: MelianConfig;
let lenses: Lens[];
let harness: Harness;

beforeEach(async () => {
	for (const [key, value] of Object.entries(isolatedGitEnv)) vi.stubEnv(key, value);
	repo = baseAndHead(
		{ "src/user.ts": user("manager", '\treturn user.manager?.name ?? "none";') },
		{ "src/user.ts": user("boss", "\treturn user.manager.name + label;") },
	);
	fake = createFakeModels({ models: [{ id: "orchestrator" }, { id: "heavy" }] });
	const heavy = fake.ref("heavy");
	config = {
		...defaultConfig,
		tiers: twoLensTiers,
		models: { heavy: { model: `${heavy.provider}/${heavy.modelId}` } },
	};
	lenses = await Lens.load(repo, { kind: "revision", commit: gitIn(repo, "rev-parse", "main") }, ["src/user.ts"]);
	harness = await openHarness(createMemoryStorage(), {
		models: fake.models,
		registry: createReviewRegistry(),
		settings: { retry: { enabled: false } },
	});
	await harness.root(context, { agent: { model: fake.ref("orchestrator") } });
});

afterEach(async () => {
	waves.off = false;
	vi.restoreAllMocks();
	await harness.close(context);
	vi.unstubAllEnvs();
	rmSync(repo, { recursive: true, force: true });
});

type Messages = Parameters<typeof scriptVerifier>[0];

// How many times the verifier was asked to judge: each judgement opens with a request that holds no tool result.
const judgements = (requests: readonly Messages[]) =>
	requests.filter((messages) => !messages.some((message) => message.role === "toolResult")).length;

const report = (args: Parameters<typeof fauxToolCall>[1]) =>
	fauxAssistantMessage(fauxToolCall("report_finding", args), { stopReason: "toolUse" });

// The verifier confirms every claim and answers `matches` for each dismissed finding it is shown; `same` when unset.
function script(
	reported: readonly Parameters<typeof fauxToolCall>[1][],
	answer: (dismissed: string) => string = () => "same",
): Record<string, Messages[]> {
	const verify = (messages: Messages) => {
		const prompt = systemPromptOf(messages);
		const dismissed = [...prompt.matchAll(/Dismissed d[1-9][0-9]* finding ([0-9a-f]{16})/g)].map((m) => m[1]!);
		const claims = [...prompt.matchAll(/Claim c[1-9][0-9]* finding ([0-9a-f]+)/g)].map((m) => m[1]!);
		const matches = Object.fromEntries(dismissed.map((id) => [id, answer(id)]));
		return scriptVerifier(
			messages,
			Object.fromEntries(claims.map((id) => [id, { verdict: "confirmed" as const, matches }])),
		);
	};
	return scriptConversations(fake, [
		{ match: correctness, replies: [...reported.map((each) => report(each)), fauxAssistantMessage("Done.")] },
		{ match: contracts, replies: [fauxAssistantMessage("Done.")] },
		{ match: verifierMarker, replies: [verify, verify, verify, verify] },
	]);
}

// Replaces `root`'s dismissal at `at` in the store, as a dismissal that landed before a newer review moved its revision
// to newest would. `melian dismiss` refuses an older revision once a newer review has, so it cannot reach this race.
async function redismiss(target: Harness, root: string, at: Revision, replaced: typeof dismissal) {
	const owner = await target.root(context);
	const state = (await target.snapshot(FindingsDocument, owner.id, context))!;
	const { dismissedSeverity, dismissedSighting } = state.items[root]!.lifecycle;
	const cited = Finding.from({
		...dismissedSighting!.sighting,
		properties: { ...dismissedSighting!.sighting.properties, status: "new" },
	} as StoredFinding).cited();
	const pairs = await TreePairs.ofPaths(repo, at.base, at.head, cited);
	await owner.commit(
		(tx) =>
			dismissFinding(tx, owner.id, root, replaced, Revision.key(at), dismissedSeverity, undefined, (path) =>
				pairs.entries(path),
			),
		context,
	);
}

// A verifier that confirms every claim as the same as `root`, and replaces `root`'s dismissal during its first
// judgement; `judged` settles once that judgement has its replacement.
function replacingVerifier(root: string, at: Revision, replaced: typeof dismissal) {
	let settle!: () => void;
	const judged = new Promise<void>((resolve) => {
		settle = resolve;
	});
	let pending = true;
	const verify = async (messages: Messages) => {
		if (pending) {
			pending = false;
			await redismiss(harness, root, at, replaced);
			settle();
		}
		const claims = [...systemPromptOf(messages).matchAll(/Claim c[1-9][0-9]* finding ([0-9a-f]+)/g)].map(
			(m) => m[1]!,
		);
		return scriptVerifier(
			messages,
			Object.fromEntries(claims.map((id) => [id, { verdict: "confirmed" as const, matches: { [root]: "same" } }])),
		);
	};
	return { judged, verify };
}

async function review(): Promise<Review> {
	const changeset = await Changeset.resolve(repo, "main...feature");
	return reviewChangeset({
		harness,
		changeset,
		config,
		lenses,
		standards: [],
		models: fake.review,
		checks: [...deterministicRan],
	});
}

async function revision() {
	return (await Changeset.resolve(repo, "main...feature")).revision;
}

// Pushes a commit onto `feature` that adds a file and leaves src/user.ts alone.
function pushElsewhere(name: string): void {
	writeFiles(repo, { [`src/${name}.ts`]: `export const ${name} = 1;\n` });
	gitIn(repo, "add", "--all");
	gitIn(repo, "commit", "--quiet", "-m", `add ${name}`);
}

// Reviews the first head, where the lens reports the dereference, and the maintainer dismisses it.
// The root's dismissal reaches `store` when one is given, as `melian dismiss --records` writes it.
async function dismissedRoot(reported = nullDeref, store?: MemoryRecordStore): Promise<string> {
	script([reported]);
	const first = await review();
	const [finding] = first.verdict.attention();
	expect(finding?.properties.severity).toBe("P1");
	const records =
		store === undefined
			? {}
			: { records: { store, changeset: (await Changeset.resolve(repo, "main...feature")).id } };
	await recordDismissal({
		harness,
		revision: await revision(),
		id: finding!.id,
		dismissal,
		repoRoot: repo,
		...records,
	});
	return finding!.id;
}

describe("a dismissal carrying to a restatement", () => {
	it("shares a verification's match only against a dismissal the verifier was shown", async () => {
		const root = await dismissedRoot();
		pushElsewhere("other");
		script([restatement]);
		const [restated] = (await review()).findings;
		const state = (await harness.snapshot(FindingsDocument, (await harness.root(context)).id, context))!;
		const at = Revision.key(await revision());
		const matchesShown = (shown: string[]) =>
			verificationClaims(state, at, [restated!.properties.source], new Set(shown)).map(({ id, verification }) => [
				id,
				verification.matches,
			]);
		expect(matchesShown([root])).toEqual([[restated!.id, { [root]: "same" }]]);
		expect(matchesShown(["0".repeat(16)])).toEqual([[restated!.id, undefined]]);
	});

	it("shows the verifier no dismissed finding when nothing was dismissed", async () => {
		const requests = script([nullDeref]);
		await review();
		const input = requests[verifierMarker]!.at(-1)!
			.filter((message) => message.role === "user")
			.map(textOf)
			.join("\n");
		expect(input).toContain("Claim c1");
		expect(input).not.toContain("Dismissed d");
	});

	it("dismisses a restatement the verifier judges the same, under the root's reason and never its dismisser", async () => {
		const root = await dismissedRoot();
		pushElsewhere("other");
		const requests = script([restatement]);
		const second = await review();
		const [restated] = second.findings;
		expect(restated!.id).not.toBe(root);
		expect(second.verdict.attention()).toEqual([]);
		expect(second.verdict.status).toBe("passed");
		const [dismissed] = second.verdict.dismissed;
		expect(dismissed!.id).toBe(restated!.id);
		expect(dismissed!.properties.dismissal).toEqual({
			by: "melian",
			reason: dismissal.reason,
			at: dismissal.at,
			kind: dismissal.kind,
			inheritedFrom: root,
		});
		expect(JSON.stringify(second.verdict.toJSON())).not.toContain("Tal");
		// The root goes to the verifier on a trusted label line, its claim inside the boundary, and its reason nowhere.
		const shown = requests[verifierMarker]!.at(-1)!;
		const prompt = systemPromptOf(shown);
		expect(prompt).toContain(`Dismissed d1 finding ${root}`);
		const input = shown
			.filter((message) => message.role === "user")
			.map(textOf)
			.join("\n");
		const tag = input.match(/Dismissed d1\n<(untrusted-[0-9a-f]+) label="findings">/)?.[1];
		const claim = {
			failureScenario: nullDeref.failureScenario,
			evidence: [
				{
					file: "src/user.ts",
					startLine: 8,
					role: "cause",
					revision: "head",
					proves: true,
					snippet: "\treturn user.manager.name + label;",
				},
			],
		};
		expect(input.split("\n\n").find((block) => block.startsWith("Dismissed d1\n"))).toBe(
			`Dismissed d1\n<${tag} label="findings">\n${JSON.stringify(claim)}\n</${tag}>`,
		);
		expect(`${prompt}\n${input}`).not.toContain(dismissal.reason);
	});

	// Pull request #329: a second round on the same head, after the lens's version changed, worded the dismissed
	// claim afresh at the same rule, file and line. The root was dismissed at this head, so git maps an empty diff.
	it("carries the dismissal to a restatement on the same head the root was dismissed at", async () => {
		const root = await dismissedRoot();
		// Another findings budget is another lens selection, so round two runs the lens again on this head. Its run
		// replaces the sightings round one left there, the root's included.
		lenses = lenses.map((lens) => (lens.name === "correctness" ? withBudget(lens, { findings: 9 }) : lens));
		const worded = {
			...restatement,
			explanation: { ...restatement.explanation, what: "managerName dereferences an optional manager." },
		};
		const requests = script([worded]);
		const second = await review();
		const [restated] = second.findings;
		expect(restated!.id).not.toBe(root);
		const state = await harness.snapshot(FindingsDocument, (await harness.root(context)).id, context);
		expect(state!.items[root]!.sightings[Revision.key(await revision())]).toBeUndefined();
		expect(systemPromptOf(requests[verifierMarker]!.at(-1)!)).toContain(`Dismissed d1 finding ${root}`);
		expect(second.verdict.attention()).toEqual([]);
		expect(second.verdict.dismissed.find((each) => each.id === restated!.id)!.properties.dismissal).toEqual({
			by: "melian",
			reason: dismissal.reason,
			at: dismissal.at,
			kind: dismissal.kind,
			inheritedFrom: root,
		});
	});

	// The shared reader computes no inheritance, by the one-revision decision's amendment of the restatement decision: a
	// restated finding needs a shared dismissal of its own, though the host passes it as inherited.
	it("reads a restated finding the host holds dismissed by inheritance as live in the shared records", async () => {
		const store = new MemoryRecordStore({ payloads: reviewPayloads });
		const root = await dismissedRoot(nullDeref, store);
		lenses = lenses.map((lens) => (lens.name === "correctness" ? withBudget(lens, { findings: 9 }) : lens));
		const worded = {
			...restatement,
			explanation: { ...restatement.explanation, what: "managerName dereferences an optional manager." },
		};
		script([worded]);
		const changeset = await Changeset.resolve(repo, "main...feature");
		const second = await reviewChangeset({
			harness,
			changeset,
			config,
			lenses,
			standards: [],
			models: fake.review,
			checks: [...deterministicRan],
			records: store,
			policy: { kind: "worktree" },
		});
		const [restated] = second.findings;
		expect(restated!.id).not.toBe(root);
		expect(second.verdict.attention()).toEqual([]);
		expect(second.verdict.dismissed.find((each) => each.id === restated!.id)!.properties.dismissal).toMatchObject({
			inheritedFrom: root,
		});

		const stored = await store.list(changeset.id);
		const rounds = stored.filter(({ kind }) => kind === "round");
		const read = await RecordedRound.of(
			stored,
			SharedRecord.parseEnvelope(rounds.at(-1)!).id,
			everyRecordCounts,
		).verdict({
			revision: changeset.revision,
			config,
			repoRoot: repo,
			policy: { kind: "worktree" },
			tier: await reviewedTier({ changeset, config, lenses, policy: { kind: "worktree" } }),
		});

		expect(read.attention().map(({ id }) => id)).toEqual([restated!.id]);
		expect(read.dismissed.map(({ id }) => id)).not.toContain(restated!.id);
	});

	// Review A waits on its lens run or its verifier until review B, which replaced that run, has finished; A must not
	// then clear the links B recorded.
	it.each([
		{ name: "its verifier by lens selection", waitsOn: "verification", budget: 9, verifier: false },
		{ name: "its lens run before verification", waitsOn: "task", budget: 9, verifier: false },
		{
			name: "its verifier by verifier route",
			waitsOn: "verification",
			budget: undefined,
			verifier: true,
		},
	] as const)("keeps the links of a review that replaced $name", async ({ waitsOn, budget, verifier }) => {
		const root = await dismissedRoot();
		pushElsewhere("other");
		const at = Revision.key(await revision());
		const owner = (await harness.root(context)).id;
		let release: (() => void) | undefined;
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		let finish: (() => void) | undefined;
		const finished = new Promise<void>((resolve) => {
			finish = resolve;
		});
		let hold = waitsOn === "verification";
		const verify = (messages: Messages) => {
			if (hold) {
				hold = false;
				return held.then(() => fauxAssistantMessage("Done."));
			}
			const prompt = systemPromptOf(messages);
			const claims = [...prompt.matchAll(/Claim c[1-9][0-9]* finding ([0-9a-f]+)/g)].map((m) => m[1]!);
			return scriptVerifier(
				messages,
				Object.fromEntries(
					claims.map((id) => [id, { verdict: "confirmed" as const, matches: { [root]: "same" } }]),
				),
			);
		};
		const requests = scriptConversations(fake, [
			{
				match: correctness,
				replies: [
					report(restatement),
					fauxAssistantMessage("Done."),
					report(restatement),
					fauxAssistantMessage("Done."),
				],
			},
			{ match: contracts, replies: [fauxAssistantMessage("Done."), fauxAssistantMessage("Done.")] },
			{ match: verifierMarker, replies: [verify, verify, verify, verify] },
		]);
		const entry = async () => (await harness.snapshot(ReviewIndex, owner, context))?.reviews[at];
		const gated = new Proxy(harness, {
			get(target, property) {
				const value = Reflect.get(target, property, target);
				if (property !== "waitForTask") return typeof value === "function" ? value.bind(target) : value;
				return async (...args: Parameters<Harness["waitForTask"]>) => {
					const known = await entry();
					const waits = (waitsOn === "task" ? known?.task : known?.verification?.task) === args[0];
					const outcome = await target.waitForTask(...args);
					if (waits) {
						finish!();
						await held;
					}
					return outcome;
				};
			},
		});
		const changeset = await Changeset.resolve(repo, "main...feature");
		const options = { changeset, standards: [], models: fake.review, checks: [...deterministicRan] };
		const replaced = reviewChangeset({ ...options, config, harness: gated, lenses }).catch((error: unknown) => error);
		if (waitsOn === "task") await finished;
		else while ((requests[verifierMarker]?.length ?? 0) === 0) await new Promise((resolve) => setTimeout(resolve, 5));
		const orchestrator = fake.ref("orchestrator");
		const replacing = await reviewChangeset({
			...options,
			harness,
			// Another findings budget is another lens selection; another verifier model is another verification input.
			lenses: lenses.map((lens) =>
				lens.name === "correctness" && budget !== undefined ? withBudget(lens, { findings: budget }) : lens,
			),
			config: verifier
				? {
						...config,
						models: { ...config.models, verifier: { model: `${orchestrator.provider}/${orchestrator.modelId}` } },
					}
				: config,
		});
		const [restated] = replacing.findings;
		expect(replacing.verdict.dismissed.map((each) => each.id)).toEqual([restated!.id]);
		const links = structuredClone((await harness.snapshot(FindingsDocument, owner, context))!.inherited?.[at]);
		expect(links?.[restated!.id]).toMatchObject({ from: root, kind: "inherited" });
		const version = await findingsVersion(harness, owner, at, context);
		release!();
		await replaced;
		expect((await harness.snapshot(FindingsDocument, owner, context))!.inherited?.[at]).toEqual(links);
		if (!verifier) expect(await findingsVersion(harness, owner, at, context)).toBe(version);
	});

	// The maintainer's ruling of 2026-11-16 on issue #481: a replaced dismissal is another verification request, so the
	// same review asks the verifier again and the restatement carries the dismissal that stands. That holds for a
	// replacement during an earlier wave; contracts ends only once the wave has judged, so the final step follows it.
	it("asks the verifier again when the root's dismissal is replaced while a wave judges, and carries the new dismissal", async () => {
		const root = await dismissedRoot();
		const first = await revision();
		pushElsewhere("other");
		const replaced = { ...dismissal, reason: "Only staff reach this path." };
		const { judged, verify } = replacingVerifier(root, first, replaced);
		const slow: ScriptedReply = async () => {
			await judged;
			return fauxAssistantMessage("Done.");
		};
		const asked = scriptConversations(fake, [
			{ match: correctness, replies: [report(restatement), fauxAssistantMessage("Done.")] },
			{ match: contracts, replies: [slow] },
			{ match: verifierMarker, replies: [verify, verify, verify, verify] },
		]);
		const second = await review();
		const [restated] = second.findings;
		expect(judgements(asked[verifierMarker]!)).toBe(2);
		expect(second.verdict.attention()).toEqual([]);
		expect(second.verdict.dismissed.map((each) => [each.id, each.properties.dismissal])).toEqual([
			[
				restated!.id,
				{
					by: "melian",
					reason: replaced.reason,
					at: replaced.at,
					inheritedFrom: root,
					kind: "false-positive" as const,
				},
			],
		]);
		const owner = (await harness.root(context)).id;
		const links = (await harness.snapshot(FindingsDocument, owner, context))!.inherited?.[
			Revision.key(await revision())
		];
		expect(links?.[restated!.id]).toMatchObject({ from: root, kind: "inherited" });
	});

	// The maintainer's ruling of 2026-11-18 on issue #481: a review reads its inputs once, so a replacement during the
	// final judgement waits for the next review, and this one shows the restated claim for attention.
	it("shows the restatement for attention when the root's dismissal is replaced while the final judgement runs", async () => {
		const root = await dismissedRoot();
		const first = await revision();
		pushElsewhere("other");
		const replaced = { ...dismissal, reason: "Only staff reach this path." };
		const { verify } = replacingVerifier(root, first, replaced);
		waves.off = true;
		const asked = scriptConversations(fake, [
			{ match: correctness, replies: [report(restatement), fauxAssistantMessage("Done.")] },
			{ match: contracts, replies: [fauxAssistantMessage("Done.")] },
			{ match: verifierMarker, replies: [verify, verify, verify, verify] },
		]);
		const second = await review();
		const [restated] = second.findings;
		expect(judgements(asked[verifierMarker]!)).toBe(1);
		expect(second.verdict.attention().map((each) => each.id)).toEqual([restated!.id]);
		expect(second.verdict.dismissed).toEqual([]);
	});

	// A review that attaches to a finished lens task starts no wave, so its own final task is what another review replaces.
	it.each([
		{ name: "under another verifier route", absent: false },
		{ name: "with no verifier credentials", absent: true },
	] as const)(
		"leaves the links of a review that replaced a final verification still awaited, $name",
		async ({ absent }) => {
			const root = await dismissedRoot();
			pushElsewhere("other");
			let hold = false;
			let release: (() => void) | undefined;
			const held = new Promise<void>((resolve) => {
				release = resolve;
			});
			const verify = (messages: Messages) => {
				if (hold) {
					hold = false;
					return held.then(() => fauxAssistantMessage("Done."));
				}
				const prompt = systemPromptOf(messages);
				const claims = [...prompt.matchAll(/Claim c[1-9][0-9]* finding ([0-9a-f]+)/g)].map((m) => m[1]!);
				return scriptVerifier(
					messages,
					Object.fromEntries(
						claims.map((id) => [id, { verdict: "confirmed" as const, matches: { [root]: "same" } }]),
					),
				);
			};
			const requests = scriptConversations(fake, [
				{ match: correctness, replies: [report(restatement), fauxAssistantMessage("Done.")] },
				{ match: contracts, replies: [fauxAssistantMessage("Done.")] },
				{ match: verifierMarker, replies: Array.from({ length: 8 }, () => verify) },
			]);
			const at = Revision.key(await revision());
			const owner = (await harness.root(context)).id;
			const changeset = await Changeset.resolve(repo, "main...feature");
			const options = {
				changeset,
				lenses,
				standards: [],
				models: fake.review,
				checks: [...deterministicRan],
				harness,
			};
			await reviewChangeset({ ...options, config });
			const orchestrator = fake.ref("orchestrator");
			const heavy = fake.ref("heavy");
			// Each verifier route is another verification input, so each review starts a final task of its own.
			const routed = (model: typeof heavy, thinking?: "high") => ({
				...config,
				models: {
					...config.models,
					verifier: {
						model: `${model.provider}/${model.modelId}`,
						...(thinking === undefined ? {} : { thinking }),
					},
				},
			});
			const asked = requests[verifierMarker]?.length ?? 0;
			hold = true;
			const replaced = reviewChangeset({ ...options, config: routed(orchestrator) }).catch(
				(error: unknown) => error,
			);
			while ((requests[verifierMarker]?.length ?? 0) === asked)
				await new Promise((resolve) => setTimeout(resolve, 5));
			if (absent) {
				// The replacing review detaches the verification, which the awaited one reads as no longer its own.
				const absentVerifier = { ...config, models: { ...config.models, verifier: { model: "faux/absent" } } };
				await reviewChangeset({ ...options, config: absentVerifier }).catch(() => undefined);
				expect((await harness.snapshot(ReviewIndex, owner, context))!.reviews[at]!.verification).toBeUndefined();
			} else {
				const replacing = await reviewChangeset({ ...options, config: routed(heavy, "high") });
				const [restated] = replacing.findings;
				expect(replacing.verdict.dismissed.map((each) => each.id)).toEqual([restated!.id]);
			}
			const links = structuredClone((await harness.snapshot(FindingsDocument, owner, context))!.inherited?.[at]);
			expect(links === undefined).toBe(absent);
			release!();
			expect(await replaced).toMatchObject({ code: expect.any(String) });
			expect((await harness.snapshot(FindingsDocument, owner, context))!.inherited?.[at]).toEqual(links);
		},
	);

	it("binds each restatement a wave judged to its own root's dismissal", async () => {
		const wrongResult = { ...nullDeref, rule: "wrong-result" };
		script([nullDeref, wrongResult]);
		const first = await review();
		const roots = first.verdict.attention().map((each) => each.id);
		expect(roots).toHaveLength(2);
		for (const id of roots)
			await recordDismissal({ harness, revision: await revision(), id, dismissal, repoRoot: repo });
		pushElsewhere("other");
		let judged!: () => void;
		const waveJudged = new Promise<void>((resolve) => {
			judged = resolve;
		});
		const verify = (messages: Messages) => {
			if (messages.some((message) => message.role === "toolResult")) judged();
			const prompt = systemPromptOf(messages);
			const dismissed = [...prompt.matchAll(/Dismissed d[1-9][0-9]* finding ([0-9a-f]{16})/g)].map((m) => m[1]!);
			const claims = [...prompt.matchAll(/Claim c[1-9][0-9]* finding ([0-9a-f]+)/g)].map((m) => m[1]!);
			const matches = Object.fromEntries(dismissed.map((id) => [id, "same"]));
			return scriptVerifier(
				messages,
				Object.fromEntries(claims.map((id) => [id, { verdict: "confirmed" as const, matches }])),
			);
		};
		// Contracts ends once the wave has judged, so one wave holds both restatements and the final task reuses it.
		scriptConversations(fake, [
			{
				match: correctness,
				replies: [
					report(restatement),
					report({ ...restatement, rule: "wrong-result" }),
					fauxAssistantMessage("Done."),
				],
			},
			{
				match: contracts,
				replies: [
					async () => {
						await Promise.race([waveJudged, new Promise((resolve) => setTimeout(resolve, 2_000))]);
						return fauxAssistantMessage("Done.");
					},
				],
			},
			{ match: verifierMarker, replies: Array.from({ length: 8 }, () => verify) },
		]);
		const second = await review();
		const owner = (await harness.root(context)).id;
		const at = Revision.key(await revision());
		const entry = (await harness.snapshot(ReviewIndex, owner, context))!.reviews[at]!;
		const final = (await harness.getTask(entry.verification!.task as never, context))!.input as {
			reused?: Record<string, unknown>;
		};
		expect(Object.keys(final.reused ?? {})).toHaveLength(2);
		expect(second.verdict.attention()).toEqual([]);
		expect(
			Object.values((await harness.snapshot(FindingsDocument, owner, context))!.inherited?.[at] ?? {}),
		).toHaveLength(2);
	});

	// The round on 14f2d16 (lens.durability): a call that crashed after its wave judged the root, and before its final
	// step, leaves a retry nothing in memory to say which dismissal that wave was shown. Under the ruling of 2026-11-16
	// on issue #481, the replaced dismissal is another request, so the retry asks the verifier again.
	it("asks the verifier again when the root's dismissal is replaced after a wave judged it and the call died", async () => {
		const root = await dismissedRoot();
		const first = await revision();
		pushElsewhere("other");
		const replaced = { ...dismissal, reason: "Only staff reach this path." };
		let judged!: () => void;
		const waveJudged = new Promise<void>((resolve) => {
			judged = resolve;
		});
		const verify = (messages: Messages) => {
			if (messages.some((message) => message.role === "toolResult")) judged();
			const prompt = systemPromptOf(messages);
			const claims = [...prompt.matchAll(/Claim c[1-9][0-9]* finding ([0-9a-f]+)/g)].map((m) => m[1]!);
			return scriptVerifier(
				messages,
				Object.fromEntries(
					claims.map((id) => [id, { verdict: "confirmed" as const, matches: { [root]: "same" } }]),
				),
			);
		};
		const asked = scriptConversations(fake, [
			{ match: correctness, replies: [report(restatement), fauxAssistantMessage("Done.")] },
			{
				match: contracts,
				replies: [
					async () => {
						await Promise.race([waveJudged, new Promise((resolve) => setTimeout(resolve, 2_000))]);
						return fauxAssistantMessage("Done.");
					},
				],
			},
			{ match: verifierMarker, replies: [verify, verify, verify, verify] },
		]);
		const at = Revision.key(await revision());
		const owner = (await harness.root(context)).id;
		let crashed = false;
		const gated = new Proxy(harness, {
			get(target, property) {
				const value = Reflect.get(target, property, target);
				if (property !== "waitForTask") return typeof value === "function" ? value.bind(target) : value;
				return async (...args: Parameters<Harness["waitForTask"]>) => {
					const outcome = await target.waitForTask(...args);
					const entry = (await target.snapshot(ReviewIndex, owner, context))?.reviews[at];
					const lensTask =
						entry?.task === undefined ? undefined : await target.getTask(entry.task as never, context);
					// The wave has judged the root, the lenses have ended and no final step has started: the call dies here,
					// however it waits, since the wave watcher swallows its own failures.
					if (
						outcome.kind === "melian.verification" &&
						entry?.verification === undefined &&
						lensTask?.state.status === "terminal"
					) {
						if (!crashed) await redismiss(target, root, first, replaced);
						crashed = true;
						throw new Error("the process died");
					}
					return outcome;
				};
			},
		});
		const changeset = await Changeset.resolve(repo, "main...feature");
		const options = { changeset, config, lenses, standards: [], models: fake.review, checks: [...deterministicRan] };
		await expect(reviewChangeset({ ...options, harness: gated })).rejects.toThrow("the process died");
		const retry = await reviewChangeset({ ...options, harness });
		expect(judgements(asked[verifierMarker]!)).toBe(2);
		const [restated] = retry.findings;
		expect(retry.verdict.attention()).toEqual([]);
		expect(retry.verdict.dismissed.map((each) => [each.id, each.properties.dismissal])).toEqual([
			[
				restated!.id,
				{
					by: "melian",
					reason: replaced.reason,
					at: replaced.at,
					inheritedFrom: root,
					kind: "false-positive" as const,
				},
			],
		]);
		expect((await harness.snapshot(FindingsDocument, owner, context))!.inherited?.[at]?.[restated!.id]).toMatchObject(
			{
				from: root,
				kind: "inherited",
			},
		);
	});

	it("clears the links when a later round on the head has no verifier with credentials", async () => {
		await dismissedRoot();
		pushElsewhere("other");
		script([restatement]);
		await review();
		const at = Revision.key(await revision());
		const owner = (await harness.root(context)).id;
		expect((await harness.snapshot(ReviewIndex, owner, context))!.reviews[at]!.verification).toBeDefined();
		expect((await harness.snapshot(FindingsDocument, owner, context))!.inherited?.[at]).toBeDefined();
		script([restatement]);
		config = { ...config, models: { ...config.models, verifier: { model: "faux/absent" } } };
		await review().catch(() => undefined);
		expect((await harness.snapshot(FindingsDocument, owner, context))!.inherited?.[at]).toBeUndefined();
	});

	it("clears the links when a later round on the head selects no lens", async () => {
		await dismissedRoot();
		pushElsewhere("other");
		script([restatement]);
		await review();
		const at = Revision.key(await revision());
		const owner = (await harness.root(context)).id;
		expect((await harness.snapshot(FindingsDocument, owner, context))!.inherited?.[at]).toBeDefined();
		const changeset = await Changeset.resolve(repo, "main...feature");
		await reviewChangeset({
			harness,
			changeset,
			config,
			lenses: [],
			standards: [],
			models: fake.review,
			checks: [...deterministicRan],
		}).catch(() => undefined);
		expect((await harness.snapshot(FindingsDocument, owner, context))!.inherited?.[at]).toBeUndefined();
	});

	it("leaves a restatement the verifier judges different live, with no link", async () => {
		await dismissedRoot();
		pushElsewhere("other");
		script([restatement], () => "different");
		const second = await review();
		expect(second.verdict.attention()).toHaveLength(1);
		expect(second.verdict.attention()[0]!.properties).not.toHaveProperty("likelyDismissedAs");
		const state = await harness.snapshot(FindingsDocument, (await harness.root(context)).id, context);
		expect(state!.inherited?.[Revision.key(await revision())]).toBeUndefined();
	});

	// Pull request #658's round: under the first-report rule a verifier could not take back a same answer.
	it("leaves a restatement live when the verifier answers same and then different at the same verdict", async () => {
		await dismissedRoot();
		pushElsewhere("other");
		const reports = (messages: Messages) =>
			messages.filter(
				(message) =>
					message.role === "assistant" &&
					message.content.some((block) => block.type === "toolCall" && block.name === "report_verdict"),
			).length;
		const firstRequest = (messages: Messages) =>
			messages.filter((message) => message.role !== "assistant" && message.role !== "toolResult");
		// Answers every dismissed finding with `answer`, as a fresh call does, with the tool results left out.
		const verdicts = (messages: Messages, answer: string, reason: string) => {
			const prompt = systemPromptOf(messages);
			const dismissed = [...prompt.matchAll(/Dismissed d1 finding ([0-9a-f]{16})/g)].map((m) => [m[1]!, answer]);
			const claims = [...prompt.matchAll(/Claim c[1-9][0-9]* finding ([0-9a-f]+)/g)].map((m) => m[1]!);
			const matches = Object.fromEntries(dismissed) as Record<string, "same" | "different">;
			return Object.fromEntries(claims.map((id) => [id, { verdict: "confirmed" as const, reason, matches }]));
		};
		const verify = (messages: Messages) => {
			if (reports(messages) === 0) return scriptVerifier(messages, verdicts(messages, "same", "The same defect."));
			if (reports(messages) === 1)
				return scriptVerifier(firstRequest(messages), verdicts(messages, "different", "It fails on another path."));
			return fauxAssistantMessage("Done.");
		};
		const requests = scriptConversations(fake, [
			{ match: correctness, replies: [report(restatement), fauxAssistantMessage("Done.")] },
			{ match: contracts, replies: [fauxAssistantMessage("Done.")] },
			{ match: verifierMarker, replies: [verify, verify, verify, verify] },
		]);
		const second = await review();
		expect(second.verdict.attention()).toHaveLength(1);
		expect(second.verdict.dismissed).toEqual([]);
		const state = await harness.snapshot(FindingsDocument, (await harness.root(context)).id, context);
		expect(state!.inherited?.[Revision.key(await revision())]).toBeUndefined();
		expect(second.verdict.attention()[0]!.properties.verification?.reason).toBe("The same defect.");
		const results = requests[verifierMarker]!.flat()
			.filter((message) => message.role === "toolResult")
			.map(textOf);
		expect(results).toContainEqual(
			expect.stringMatching(
				/^recorded verdict for c1\nonly its "different" sameness answers were kept: this claim is already judged at an equal or stronger verdict, so the first report stands with its reason\n/,
			),
		);
	});

	// Pull request #658's round at 644f4d0e9: a refused lowering threw before the different answer could be stored.
	it("leaves a restatement live when a different answer comes with a lowering that cites no head lines", async () => {
		await dismissedRoot();
		pushElsewhere("other");
		const reports = (messages: Messages) =>
			messages.filter(
				(message) =>
					message.role === "assistant" &&
					message.content.some((block) => block.type === "toolCall" && block.name === "report_verdict"),
			).length;
		const firstRequest = (messages: Messages) =>
			messages.filter((message) => message.role !== "assistant" && message.role !== "toolResult");
		const verdicts = (messages: Messages, answer: string, extra: object) => {
			const prompt = systemPromptOf(messages);
			const dismissed = [...prompt.matchAll(/Dismissed d1 finding ([0-9a-f]{16})/g)].map((m) => [m[1]!, answer]);
			const claims = [...prompt.matchAll(/Claim c[1-9][0-9]* finding ([0-9a-f]+)/g)].map((m) => m[1]!);
			const matches = Object.fromEntries(dismissed) as Record<string, "same" | "different">;
			return Object.fromEntries(claims.map((id) => [id, { verdict: "confirmed" as const, matches, ...extra }]));
		};
		const lower = { severity: "P2", reason: "One caller checks first." };
		const verify = (messages: Messages) => {
			if (reports(messages) === 0)
				return scriptVerifier(messages, verdicts(messages, "same", { reason: "The same defect." }));
			if (reports(messages) === 1)
				return scriptVerifier(
					firstRequest(messages),
					verdicts(messages, "different", { reason: "It fails on another path.", lower }),
				);
			return fauxAssistantMessage("Done.");
		};
		const requests = scriptConversations(fake, [
			{ match: correctness, replies: [report(restatement), fauxAssistantMessage("Done.")] },
			{ match: contracts, replies: [fauxAssistantMessage("Done.")] },
			{ match: verifierMarker, replies: [verify, verify, verify, verify] },
		]);
		const second = await review();
		expect(second.verdict.attention()).toHaveLength(1);
		expect(second.verdict.dismissed).toEqual([]);
		const state = await harness.snapshot(FindingsDocument, (await harness.root(context)).id, context);
		expect(state!.inherited?.[Revision.key(await revision())]).toBeUndefined();
		expect(second.verdict.attention()[0]!.properties).toMatchObject({ severity: "P1" });
		expect(second.verdict.attention()[0]!.properties.verification?.reason).toBe("The same defect.");
		const results = requests[verifierMarker]!.flat()
			.filter((message) => message.role === "toolResult")
			.map(textOf);
		// Issue #688: the second report states the choice the first left out, so it is taken for that choice and its answer.
		expect(results).toContainEqual(
			expect.stringMatching(
				/^recorded the choice of severity for c1\nlowering refused, and the claim stands at P1:/,
			),
		);
	});

	// Pull request #658's round at a3f14d278, finding cdde99bc6cbfa97e: a first report refused for its lowering stored
	// nothing, so its different answer was lost and a retry answering same inherited the dismissal.
	it("keeps the different answer of a first report whose lowering cites no head lines", async () => {
		await dismissedRoot();
		pushElsewhere("other");
		const reports = (messages: Messages) =>
			messages.filter(
				(message) =>
					message.role === "assistant" &&
					message.content.some((block) => block.type === "toolCall" && block.name === "report_verdict"),
			).length;
		const firstRequest = (messages: Messages) =>
			messages.filter((message) => message.role !== "assistant" && message.role !== "toolResult");
		const verdicts = (messages: Messages, answer: string, extra: object) => {
			const prompt = systemPromptOf(messages);
			const dismissed = [...prompt.matchAll(/Dismissed d1 finding ([0-9a-f]{16})/g)].map((m) => [m[1]!, answer]);
			const claims = [...prompt.matchAll(/Claim c[1-9][0-9]* finding ([0-9a-f]+)/g)].map((m) => m[1]!);
			const matches = Object.fromEntries(dismissed) as Record<string, "same" | "different">;
			return Object.fromEntries(claims.map((id) => [id, { verdict: "confirmed" as const, matches, ...extra }]));
		};
		const lower = { severity: "P2", reason: "One caller checks first." };
		const verify = (messages: Messages) => {
			if (reports(messages) === 0)
				return scriptVerifier(
					messages,
					verdicts(messages, "different", { reason: "It fails on another path.", lower }),
				);
			if (reports(messages) === 1)
				return scriptVerifier(firstRequest(messages), verdicts(messages, "same", { reason: "The same defect." }));
			return fauxAssistantMessage("Done.");
		};
		scriptConversations(fake, [
			{ match: correctness, replies: [report(restatement), fauxAssistantMessage("Done.")] },
			{ match: contracts, replies: [fauxAssistantMessage("Done.")] },
			{ match: verifierMarker, replies: [verify, verify, verify, verify] },
		]);
		const second = await review();
		expect(second.verdict.dismissed).toEqual([]);
		expect(second.verdict.attention()).toHaveLength(1);
		expect(second.verdict.attention()[0]!.properties).toMatchObject({ severity: "P1" });
		expect(second.verdict.attention()[0]!.properties.verification?.reason).toBe("It fails on another path.");
	});

	it("only proposes a P1 restatement of a root dismissed at the P2 it was lowered to", async () => {
		const lowering = (messages: Messages) => {
			const [id] = [...systemPromptOf(messages).matchAll(/Claim c1 finding ([0-9a-f]+)/g)].map((m) => m[1]!);
			return scriptVerifier(messages, {
				[id!]: {
					verdict: "confirmed",
					evidence: [{ file: "src/user.ts", line: 6, role: "context" }],
					lower: { severity: "P2", reason: "One caller checks first." },
				},
			});
		};
		scriptConversations(fake, [
			{ match: correctness, replies: [report(nullDeref), fauxAssistantMessage("Done.")] },
			{ match: contracts, replies: [fauxAssistantMessage("Done.")] },
			{ match: verifierMarker, replies: [lowering, lowering] },
		]);
		const [shown] = (await review()).verdict.attention();
		expect(shown!.properties).toMatchObject({ severity: "P2", originalSeverity: "P1" });
		await recordDismissal({ harness, revision: await revision(), id: shown!.id, dismissal, repoRoot: repo });
		pushElsewhere("other");
		script([restatement]);
		expect((await review()).verdict.attention().map((each) => each.properties)).toMatchObject([
			{ severity: "P1", status: "new", likelyDismissedAs: { id: shown!.id } },
		]);
	});

	it("keeps as the root's claim the sighting of a lens the dismissed verdict selected", async () => {
		script([nullDeref]);
		const [shown] = (await review()).verdict.attention();
		const owner = await harness.root(context);
		// A sighting of the ID by a producer the review did not select, more severe, so it would win if it counted.
		await owner.commit(async (tx) => {
			const sightings = (await tx.doc(FindingsDocument, owner.id)).items[shown!.id]!.sightings[
				Revision.key(await revision())
			]!;
			const [own] = Object.values(sightings);
			sightings["lens.contracts@stale"] = JSON.parse(
				JSON.stringify({
					...own!,
					properties: {
						...own!.properties,
						severity: "P0",
						failureScenario: "A lens since dropped wrote this.",
						source: { check: "lens.contracts", version: "stale" },
					},
				}),
			);
		}, context);
		await recordDismissal({ harness, revision: await revision(), id: shown!.id, dismissal, repoRoot: repo });
		const state = await harness.snapshot(FindingsDocument, owner.id, context);
		expect(state!.items[shown!.id]!.lifecycle.dismissedSighting!.sighting.properties).toMatchObject({
			failureScenario: nullDeref.failureScenario,
			source: { check: "lens.correctness" },
		});
	});

	// Pull request #341: two selected lenses reported one ID, and the verifier refuted the stricter claim. The verdict
	// spoke with the other, so the root must freeze that one, or a restatement of the refuted claim inherits.
	it("keeps as the root's claim the one the verdict showed, not a stricter claim the verifier refuted", async () => {
		const refutedScenario = "Every caller passes a user without a manager, so the read always throws.";
		const refuting = (messages: Messages) => {
			if (messages.some((m) => m.role === "assistant" && m.content.some((b) => b.type === "toolCall")))
				return fauxAssistantMessage("Every claim judged.");
			const claims = [
				...systemPromptOf(messages).matchAll(/Claim (c[0-9]+) finding [0-9a-f]+, reported at (P[0-3])/g),
			];
			return fauxAssistantMessage(
				claims.map(([, claim, severity]) =>
					fauxToolCall("report_verdict", {
						claim: claim!,
						answers: { code: "yes", guard: severity === "P0" ? "yes" : "no", base: "no" },
						verdict: severity === "P0" ? "refuted" : "confirmed",
						reason: "The scripted verifier traced the claim.",
						...(severity === "P0" ? { evidence: [{ file: "src/user.ts", line: 7, role: "context" }] } : {}),
					}),
				),
				{ stopReason: "toolUse" },
			);
		};
		scriptConversations(fake, [
			{ match: correctness, replies: [report(nullDeref), fauxAssistantMessage("Done.")] },
			{
				match: contracts,
				replies: [
					report({ ...nullDeref, severity: "P0", failureScenario: refutedScenario }),
					fauxAssistantMessage("Done."),
				],
			},
			{ match: verifierMarker, replies: [refuting, refuting, refuting, refuting] },
		]);
		// The contracts lens may report the correctness rule, so both lenses can sight one ID.
		const rule = lenses
			.find((lens) => lens.name === "correctness")!
			.rules.find((each) => each.id === nullDeref.rule)!;
		lenses = lenses.map((lens) =>
			lens.name === "contracts" ? Lens.from({ ...lens.toJSON(), rules: [...lens.rules, rule] }) : lens,
		);
		const [shown] = (await review()).verdict.attention();
		expect(shown!.properties).toMatchObject({
			severity: "P1",
			reportedBy: [{ check: "lens.contracts" }, { check: "lens.correctness" }],
		});
		await recordDismissal({ harness, revision: await revision(), id: shown!.id, dismissal, repoRoot: repo });
		const state = await harness.snapshot(FindingsDocument, (await harness.root(context)).id, context);
		expect(state!.items[shown!.id]!.lifecycle.dismissedSighting!.sighting.properties).toMatchObject({
			severity: "P1",
			failureScenario: nullDeref.failureScenario,
			source: { check: "lens.correctness" },
		});
		pushElsewhere("other");
		const requests = script([{ ...restatement, failureScenario: refutedScenario }]);
		await review();
		const shownRoot = requests[verifierMarker]!.flatMap((messages) =>
			messages.filter((m) => m.role === "user").flatMap((m) => textOf(m).split("\n\n")),
		).find((block) => block.startsWith("Dismissed d1\n"));
		expect(shownRoot).toContain(JSON.stringify(nullDeref.failureScenario));
		expect(shownRoot).not.toContain(refutedScenario);
	});

	it("lets the scripted verifier answer different by default for each dismissed finding it is shown", async () => {
		await dismissedRoot();
		pushElsewhere("other");
		scriptConversations(fake, [
			{ match: correctness, replies: [report(restatement), fauxAssistantMessage("Done.")] },
			{ match: contracts, replies: [fauxAssistantMessage("Done.")] },
		]);
		const second = await review();
		expect(second.verdict.status).toBe("findings");
		expect(second.verdict.attention()).toHaveLength(1);
	});

	it("asks nothing and carries nothing when a change touches the root's region", async () => {
		const root = await dismissedRoot();
		writeFiles(repo, { "src/user.ts": user("boss", "\treturn user.manager.name + label + label;") });
		gitIn(repo, "add", "--all");
		gitIn(repo, "commit", "--quiet", "-m", "touch the line");
		const requests = script([restatement]);
		const second = await review();
		expect(second.verdict.attention()).toHaveLength(1);
		const prompt = requests[verifierMarker]!.map(systemPromptOf).join("\n");
		expect(prompt).not.toContain(`Dismissed d1 finding ${root}`);
	});

	it("re-derives the link each round, so a root dismissed again with another reason carries the new one", async () => {
		const root = await dismissedRoot();
		pushElsewhere("other");
		script([restatement]);
		await review();
		const replaced = {
			...dismissal,
			reason: "Managers are always set by the loader.",
			at: "2026-10-05T01:00:00.000Z",
		};
		const first = await Changeset.resolve(repo, "main...feature~1");
		await redismiss(harness, root, first.revision, replaced);
		// The link names the old dismissal, which no longer stands, so a read shows the restatement live.
		const at = Revision.key(await revision());
		const owner = (await harness.root(context)).id;
		const [lapsed] = await readFindings(harness, owner, at, context);
		expect(lapsed!.properties.status).toBe("new");
		expect(lapsed!.properties.dismissal).toBeUndefined();
		// The next round re-derives it from the judgements it stored, against the dismissal that stands now.
		script([restatement]);
		const third = await review();
		expect(third.verdict.dismissed[0]!.properties.dismissal).toEqual({
			by: "melian",
			reason: replaced.reason,
			at: replaced.at,
			kind: replaced.kind,
			inheritedFrom: root,
		});
	});

	it.each([
		{ name: "omits a dismissed finding", matches: undefined, says: (root: string) => `; missing ${root}` },
		{
			name: "answers two it was not shown",
			matches: { "0123456789abcdef": "same", fedcba9876543210: "different" },
			says: () => "; not listed 0123456789abcdef, fedcba9876543210",
		},
	])("refuses a report that $name, judges nothing, and links nothing", async ({ matches, says }) => {
		const root = await dismissedRoot();
		pushElsewhere("other");
		const call = (messages: Messages) =>
			messages.some((message) => message.role === "toolResult")
				? fauxAssistantMessage("Done.")
				: fauxAssistantMessage(
						fauxToolCall("report_verdict", {
							claim: "c1",
							answers: { code: "yes", guard: "no", base: "no" },
							verdict: "confirmed",
							reason: "Traced.",
							...(matches === undefined ? {} : { matches: { ...matches, [root]: "same" } }),
						}),
						{ stopReason: "toolUse" },
					);
		const requests = scriptConversations(fake, [
			{ match: correctness, replies: [report(restatement), fauxAssistantMessage("Done.")] },
			{ match: contracts, replies: [fauxAssistantMessage("Done.")] },
			{ match: verifierMarker, replies: [call, call, call] },
		]);
		const second = await review().catch((error: { verdict?: unknown }) => error);
		const results = requests[verifierMarker]!.flat()
			.filter((message) => message.role === "toolResult")
			.map(textOf)
			.join("\n");
		expect(results).toContain(
			`matches must answer same or different for each dismissed finding listed, d1 ${root}, and no other${says(root)}\n`,
		);
		expect(second).toMatchObject({ code: "verifierFailed" });
		const state = await harness.snapshot(FindingsDocument, (await harness.root(context)).id, context);
		expect(state!.inherited?.[Revision.key(await revision())]).toBeUndefined();
	});

	it("refuses sameness answers from a verifier shown no dismissed finding", async () => {
		const call = (messages: Messages) =>
			messages.some((message) => message.role === "toolResult")
				? fauxAssistantMessage("Done.")
				: fauxAssistantMessage(
						fauxToolCall("report_verdict", {
							claim: "c1",
							answers: { code: "yes", guard: "no", base: "no" },
							verdict: "confirmed",
							reason: "Traced.",
							matches: { "0123456789abcdef": "same" },
						}),
						{ stopReason: "toolUse" },
					);
		const requests = scriptConversations(fake, [
			{ match: correctness, replies: [report(nullDeref), fauxAssistantMessage("Done.")] },
			{ match: contracts, replies: [fauxAssistantMessage("Done.")] },
			{ match: verifierMarker, replies: [call, call, call] },
		]);
		await review().catch(() => undefined);
		const results = requests[verifierMarker]!.flat()
			.filter((message) => message.role === "toolResult")
			.map(textOf)
			.join("\n");
		expect(results).toContain(
			"matches must answer same or different for each dismissed finding listed, none here, and no other; not listed 0123456789abcdef\n",
		);
	});

	it("names every listed dismissed finding, and every one a report left out", async () => {
		const spanning = { ...nullDeref, endLine: 9, failureScenario: "managerName throws for a user with no manager." };
		script([nullDeref, spanning]);
		const first = await review();
		const ids = first.verdict.attention().map((each) => each.id);
		expect(ids).toHaveLength(2);
		for (const id of ids)
			await recordDismissal({ harness, revision: await revision(), id, dismissal, repoRoot: repo });
		pushElsewhere("other");
		const call = (messages: Messages) =>
			messages.some((message) => message.role === "toolResult")
				? fauxAssistantMessage("Done.")
				: fauxAssistantMessage(
						fauxToolCall("report_verdict", {
							claim: "c1",
							answers: { code: "yes", guard: "no", base: "no" },
							verdict: "confirmed",
							reason: "Traced.",
						}),
						{ stopReason: "toolUse" },
					);
		const requests = scriptConversations(fake, [
			{ match: correctness, replies: [report(restatement), fauxAssistantMessage("Done.")] },
			{ match: contracts, replies: [fauxAssistantMessage("Done.")] },
			{ match: verifierMarker, replies: [call, call, call] },
		]);
		await review().catch(() => undefined);
		const prompt = systemPromptOf(requests[verifierMarker]!.at(-1)!);
		const listed = [...prompt.matchAll(/Dismissed (d[12]) finding ([0-9a-f]{16})/g)].map((match) => match[2]!);
		expect([...listed].sort()).toEqual([...ids].sort());
		const results = requests[verifierMarker]!.flat()
			.filter((message) => message.role === "toolResult")
			.map(textOf)
			.join("\n");
		expect(results).toContain(
			`listed, d1 ${listed[0]}, d2 ${listed[1]}, and no other; missing ${listed[0]}, ${listed[1]}\n`,
		);
	});

	it("keeps a candidate with no root out of the attach key, and puts the roots of one in it", async () => {
		const verification = async () => {
			const owner = (await harness.root(context)).id;
			const index = await harness.snapshot(ReviewIndex, owner, context);
			const entry = index!.reviews[Revision.key(await revision())]!.verification!;
			const input = (await harness.getTask(entry.task as unknown as TaskId<string>, context))!
				.input as unknown as VerificationInput;
			expect(entry.input).toBe(verificationRequest(input).key);
			return input.candidates[0]!;
		};
		const root = await dismissedRoot();
		expect("dismissed" in (await verification())).toBe(false);
		pushElsewhere("other");
		script([restatement]);
		await review();
		expect((await verification()).dismissed?.map(({ id }) => id)).toEqual([root]);
	});

	it("names each root by the ID of the dismissal record a round exports for it", async () => {
		const store = new MemoryRecordStore({ payloads: reviewPayloads });
		const root = await dismissedRoot(nullDeref, store);
		pushElsewhere("other");
		script([restatement]);
		const changeset = await Changeset.resolve(repo, "main...feature");
		await reviewChangeset({
			harness,
			changeset,
			config,
			lenses,
			standards: [],
			models: fake.review,
			checks: [...deterministicRan],
			records: store,
		});
		const exported = (await store.list(changeset.id)).filter(({ kind }) => kind === "dismissal");
		expect(exported.map(({ key }) => key)).toEqual([root]);
		const owner = (await harness.root(context)).id;
		const entry = (await harness.snapshot(ReviewIndex, owner, context))!.reviews[Revision.key(changeset.revision)]!
			.verification!;
		const input = (await harness.getTask(entry.task as unknown as TaskId<string>, context))!
			.input as unknown as VerificationInput;
		const record = SharedRecord.parseEnvelope(exported[0]!).id;
		expect(input.candidates[0]!.dismissed?.map(({ id, record }) => [id, record])).toEqual([[root, record]]);
		const verification = (await store.list(changeset.id)).find(({ kind }) => kind === "verification")!.payload as {
			claims: { verification: { matches?: Record<string, string> } }[];
			dismissals: unknown[];
		};
		expect(verification.claims.map(({ verification }) => verification.matches)).toEqual([{ [root]: "same" }]);
		expect(verification.dismissals).toEqual([{ finding: root, record }]);
	});

	// What a round exported for `root` into `store`, and the record IDs the verification's input and record name for it.
	const roundFor = async (store: MemoryRecordStore, changeset: Changeset, root: string) => {
		await reviewChangeset({
			harness,
			changeset,
			config,
			lenses,
			standards: [],
			models: fake.review,
			checks: [...deterministicRan],
			records: store,
		});
		const stored = await store.list(changeset.id);
		const owner = (await harness.root(context)).id;
		const entry = (await harness.snapshot(ReviewIndex, owner, context))!.reviews[Revision.key(changeset.revision)]!
			.verification!;
		const input = (await harness.getTask(entry.task as unknown as TaskId<string>, context))!
			.input as unknown as VerificationInput;
		const verification = stored.find(({ kind }) => kind === "verification")!.payload as {
			dismissals: { finding: string; record: string }[];
		};
		return {
			dismissals: stored.filter(({ kind, key }) => kind === "dismissal" && key === root),
			shown: input.candidates[0]!.dismissed?.map(({ id, record }) => [id, record]),
			named: verification.dismissals,
		};
	};
	// Another host's dismissal of `root`, under a reason of its own, as an import would add it.
	const foreignDismissal = async (changeset: Changeset, root: string) => {
		const state = (await harness.snapshot(FindingsDocument, (await harness.root(context)).id, context))!;
		const { base, head } = changeset.revision;
		const own = ReviewRecords.of(changeset.id, { base, head }).madeOf(state, root, [])!.toJSON();
		const payload = { ...(own.payload as object), by: "Another host", reason: "Accepted elsewhere." };
		return SharedRecord.parse({ ...own, payload }, reviewPayloads);
	};

	it("names the record of a root dismissed again with the store, which supersedes another host's dismissal it held", async () => {
		const root = await dismissedRoot();
		pushElsewhere("other");
		script([restatement]);
		const store = new MemoryRecordStore({ payloads: reviewPayloads });
		const changeset = await Changeset.resolve(repo, "main...feature");
		const imported = await foreignDismissal(changeset, root);
		await store.add([imported.toJSON()]);
		const { revision: dismissedAt } = await Changeset.resolve(repo, "main...feature~1");
		const again = { ...dismissal, reason: "Managers are always set by the loader.", at: "2026-10-05T01:00:00.000Z" };
		await recordDismissal({
			harness,
			revision: dismissedAt,
			id: root,
			dismissal: again,
			repoRoot: repo,
			records: { store, changeset: changeset.id },
		});
		const { dismissals, shown, named } = await roundFor(store, changeset, root);
		const made = dismissals.map((each) => SharedRecord.parseEnvelope(each)).find((each) => each.id !== imported.id)!;
		expect(dismissals).toHaveLength(2);
		expect(made.supersedes).toEqual([imported.id]);
		expect(shown).toEqual([[root, made.id]]);
		expect(named).toEqual([{ finding: root, record: made.id }]);
	});

	it("leaves a dismissal imported after the review listed its store out of what the review names and supersedes", async () => {
		const store = new MemoryRecordStore({ payloads: reviewPayloads });
		const root = await dismissedRoot(nullDeref, store);
		pushElsewhere("other");
		script([restatement]);
		const changeset = await Changeset.resolve(repo, "main...feature");
		const imported = await foreignDismissal(changeset, root);
		const list = store.list.bind(store);
		let listed = 0;
		vi.spyOn(store, "list").mockImplementation(async (id) => {
			const held = await list(id);
			if (listed++ === 0) await store.add([imported.toJSON()]);
			return held;
		});
		const { dismissals, shown, named } = await roundFor(store, changeset, root);
		const exported = dismissals
			.map((each) => SharedRecord.parseEnvelope(each))
			.find((each) => each.id !== imported.id)!;
		expect(dismissals).toHaveLength(2);
		expect(exported.supersedes).toEqual([]);
		expect(shown).toEqual([[root, exported.id]]);
		expect(named).toEqual([{ finding: root, record: exported.id }]);
	});

	it("never treats a dismissed static finding as a root, so a lens claim of its rule is verified on its own", async () => {
		const owner = await harness.root(context);
		const at = await revision();
		const tool = Finding.create({
			rule: nullDeref.rule,
			message: "Biome reports null-dereference here.",
			file: nullDeref.file,
			startLine: nullDeref.line,
			snippet: "\treturn user.manager.name + label;",
			occurrence: 0,
			cause: "introduced",
			trigger: at.trigger(nullDeref.file, nullDeref.line, nullDeref.line),
			severity: "P1",
			explanation: { what: "Biome reports a rule here.", whyHere: "The change adds it.", whatToDo: "Fix it." },
			source: { check: "static.biome" },
		});
		await owner.commit(
			async (tx) => replaceCheckFindings(tx, owner.id, "static.biome", Revision.key(at), [tool]),
			context,
		);
		script([]);
		await review();
		await recordDismissal({ harness, revision: await revision(), id: tool.id, dismissal, repoRoot: repo });
		expect(dismissedRoots((await harness.snapshot(FindingsDocument, owner.id, context))!)).toEqual([]);
		pushElsewhere("other");
		const requests = script([restatement]);

		const reviewed = await review();

		const [restated] = reviewed.findings;
		expect(reviewed.verdict.attention().map(({ id }) => id)).toEqual([restated!.id]);
		const shown = requests[verifierMarker]!.flatMap((messages) =>
			messages.filter((message) => message.role === "user").map(textOf),
		);
		expect(shown.join("\n").includes("Dismissed d1")).toBe(false);
	});

	it("links nothing when the verifier did not finish, though one candidate was judged the same", async () => {
		const root = await dismissedRoot();
		pushElsewhere("other");
		const unrelated = {
			...nullDeref,
			line: 3,
			rule: "null-dereference",
			failureScenario: "A user's manager field is read before it is set.",
			evidence: [{ file: "src/user.ts", line: 3, role: "cause" }],
		};
		const verify = (messages: Messages) => {
			const prompt = systemPromptOf(messages);
			// Only the candidate shown the root is judged; the other is left unjudged, so the verifier fails.
			if (!prompt.includes(`Dismissed d1 finding ${root}`)) return fauxAssistantMessage("Done.");
			const claims = [...prompt.matchAll(/Claim c[1-9][0-9]* finding ([0-9a-f]+)/g)].map((m) => m[1]!);
			return scriptVerifier(
				messages,
				Object.fromEntries(
					claims.map((id) => [id, { verdict: "confirmed" as const, matches: { [root]: "same" } }]),
				),
			);
		};
		scriptConversations(fake, [
			{ match: correctness, replies: [report(restatement), report(unrelated), fauxAssistantMessage("Done.")] },
			{ match: contracts, replies: [fauxAssistantMessage("Done.")] },
			{ match: verifierMarker, replies: [verify, verify, verify, verify, verify, verify] },
		]);
		const failed = await review().catch((error: { code?: string }) => error);
		expect(failed).toMatchObject({ code: "verifierFailed" });
		const owner = (await harness.root(context)).id;
		const state = await harness.snapshot(FindingsDocument, owner, context);
		const at = Revision.key(await revision());
		const judged = Object.values(state!.items).some((item) =>
			Object.values(item.verifications?.[at] ?? {}).some((records) =>
				Object.values(records).some((record) => record.matches?.[root] === "same"),
			),
		);
		expect(judged).toBe(true);
		expect(state!.inherited?.[at]).toBeUndefined();
	});
});

describe("showing a carried dismissal", () => {
	it("shows a reviewed restatement as inherited from its root, in the terminal and the status", async () => {
		const root = await dismissedRoot();
		pushElsewhere("other");
		script([restatement]);
		const { verdict } = await review();
		const text = verdict.render(new Rendering({ all: true }));
		expect(text.split("\n").filter((line) => line.startsWith("    Dismissed"))).toEqual([
			`    Dismissed, inherited from ${root}, at ${dismissal.at}, a false positive: ${dismissal.reason}`,
		]);
		expect(text).not.toContain("Tal");
		expect(verdict.reviewStatus()).toEqual({
			state: "success",
			description: `0 findings, 1 dismissed, 1 inherited from ${root}`,
		});
	});

	it("shows an injection attempt that restates a dismissed one neither inherited nor proposed", async () => {
		const injection = { ...nullDeref, rule: injectionAttemptRuleId };
		await dismissedRoot(injection);
		pushElsewhere("other");
		script([{ ...restatement, rule: injectionAttemptRuleId }]);
		const { verdict } = await review();
		const [live] = verdict.attention();
		expect(live!.ruleId).toBe(injectionAttemptRuleId);
		expect(live!.properties.status).toBe("new");
		expect(live!.properties).not.toHaveProperty("likelyDismissedAs");
		expect(live!.likelyDismissalNotes()).toEqual([]);
		const text = verdict.render(new Rendering({ all: true, ids: true }));
		expect(text.split("\n").filter((line) => /inherited|Likely the same|Dismissed/.test(line))).toEqual([]);
		expect(verdict.dismissed).toEqual([]);
	});
});

describe("the order reviews start in", { timeout: 60_000 }, () => {
	const order = async () =>
		(await harness.snapshot(FindingsDocument, (await harness.root(context)).id, context))!.revisions;
	// A newer review starts while this one's lens runs, as a push and a second `melian review` would.
	const later = "later-base..later-head";
	const startLater = async () => {
		const owner = await harness.root(context);
		await owner.commit((tx) => recordRevision(tx, owner.id, later), context);
	};

	it("ends a review not reviewed, changing no lifecycle, when a newer revision's review started after it", async () => {
		scriptConversations(fake, [
			{
				match: correctness,
				replies: [
					async () => {
						await startLater();
						return fauxAssistantMessage("Done.");
					},
				],
			},
			{ match: contracts, replies: [fauxAssistantMessage("Done.")] },
		]);
		const reviewed = Revision.key(await revision());
		await expect(review()).rejects.toMatchObject({
			name: "ReviewError",
			code: "superseded",
			message: expect.stringContaining(`a review of ${later} started after this review of ${reviewed}`),
			lenses: ["contracts", "correctness"],
		});
		expect(await order()).toEqual([reviewed, later]);
	});

	it("ends a review not reviewed, recording no verdict, when a newer revision's review starts while its verifier judges", async () => {
		// With no wave, the verifier judges only after the reopen commit, so the newer review starts past that fence.
		waves.off = true;
		const owner = await harness.root(context);
		// A first revision before this one, so the newest is the last of three and not the second.
		await owner.commit((tx) => recordRevision(tx, owner.id, "first-base..first-head"), context);
		let started = false;
		const verify = async (messages: Messages) => {
			// This review's reopen commit has passed; a newer review starts before its adjudication records.
			if (!started) {
				started = true;
				await startLater();
			}
			const claims = [...systemPromptOf(messages).matchAll(/Claim c[1-9][0-9]* finding ([0-9a-f]+)/g)].map(
				(m) => m[1]!,
			);
			return scriptVerifier(
				messages,
				Object.fromEntries(claims.map((id) => [id, { verdict: "confirmed" as const, matches: {} }])),
			);
		};
		scriptConversations(fake, [
			{ match: correctness, replies: [report(nullDeref), fauxAssistantMessage("Done.")] },
			{ match: contracts, replies: [fauxAssistantMessage("Done.")] },
			{ match: verifierMarker, replies: [verify, verify, verify, verify] },
		]);
		const reviewed = Revision.key(await revision());
		await expect(review()).rejects.toMatchObject({
			name: "ReviewError",
			code: "superseded",
			message: expect.stringContaining(`a review of ${later} started after this review of ${reviewed}`),
			lenses: [],
			findings: [expect.objectContaining({ ruleId: nullDeref.rule })],
		});
		expect(started).toBe(true);
		expect((await harness.snapshot(VerdictDocument, owner.id, context))?.verdicts[reviewed]).toBeUndefined();
	});

	it("records a verdict when a review a newer revision superseded runs again with unchanged input", async () => {
		waves.off = true;
		const adjudicate = AdjudicationTask.definition.phases.adjudicate;
		const reviewed = Revision.key(await revision());
		const ran: number[] = [];
		let before: ReviewIndexState | undefined;
		vi.spyOn(AdjudicationTask.definition.phases, "adjudicate").mockImplementation(
			async (task, runtime, taskContext) => {
				if (ran.length === 0) {
					const owner = await harness.root(context);
					before = structuredClone(await harness.snapshot(ReviewIndex, owner.id, context));
				}
				ran.push(runtime.taskId);
				await adjudicate(task, runtime, taskContext);
			},
		);
		let started = false;
		const verify = async (messages: Messages) => {
			if (!started) {
				started = true;
				await startLater();
				// The newer review's own entry, which the superseded adjudication must leave as it is.
				const owner = await harness.root(context);
				await owner.commit(async (tx) => {
					const index = await tx.doc(ReviewIndex, owner.id);
					index.reviews = { ...index.reviews, [later]: { lenses: [] } };
				}, context);
			}
			const claims = [...systemPromptOf(messages).matchAll(/Claim c[1-9][0-9]* finding ([0-9a-f]+)/g)].map(
				(m) => m[1]!,
			);
			return scriptVerifier(
				messages,
				Object.fromEntries(claims.map((id) => [id, { verdict: "confirmed" as const, matches: {} }])),
			);
		};
		scriptConversations(fake, [
			{ match: correctness, replies: [report(nullDeref), fauxAssistantMessage("Done.")] },
			{ match: contracts, replies: [fauxAssistantMessage("Done.")] },
			{ match: verifierMarker, replies: [verify, verify, verify, verify] },
		]);
		await expect(review()).rejects.toMatchObject({ code: "superseded" });
		// Only the superseded task leaves the index: this revision keeps the rest of its entry, and the newer one its own.
		const { adjudication, ...kept } = before!.reviews[reviewed]!;
		expect(adjudication?.task).toBe(ran[0]);
		expect(before!.reviews[later]).toBeDefined();
		const owner = await harness.root(context);
		expect(await harness.snapshot(ReviewIndex, owner.id, context)).toEqual({
			...before,
			reviews: { ...before!.reviews, [reviewed]: kept },
		});
		// The same review again: its lenses and verifier attach, so only the adjudication can decide anew.
		const again = await review();
		expect(again.verdict.findings.block.map(({ ruleId }) => ruleId)).toEqual([nullDeref.rule]);
		const stored = (await harness.snapshot(VerdictDocument, owner.id, context))!;
		expect(stored.verdicts[reviewed]).toBeDefined();
		// The retry decided in a task of its own, not by attaching to the one the newer revision superseded.
		expect(ran).toHaveLength(2);
		expect(ran[1]).not.toBe(ran[0]);
		expect(stored.decisions?.[reviewed]?.task).toBe(ran[1]);
	});

	it("names a replaced adjudication, not a newer revision nor the verdict of the review of its own revision that replaced it", async () => {
		scriptConversations(fake, [
			{ match: correctness, replies: [fauxAssistantMessage("Done.")] },
			{ match: contracts, replies: [fauxAssistantMessage("Done.")] },
		]);
		const reviewed = Revision.key(await revision());
		const { verdict } = await review();
		const owned = await harness.root(context);
		await owned.commit(async (tx) => {
			const document = await tx.doc(FindingsDocument, owned.id);
			document.versions = { ...document.versions, [reviewed]: (document.versions[reviewed] ?? 0) + 1 };
		}, context);
		const adjudicate = AdjudicationTask.definition.phases.adjudicate;
		vi.spyOn(AdjudicationTask.definition.phases, "adjudicate").mockImplementationOnce(
			async (task, runtime, taskContext) => {
				const owner = await harness.root(context);
				const at = Revision.key(task.input);
				// Another review of this revision has created its own adjudication task since, and decided.
				await owner.commit(async (tx) => {
					const index = await tx.doc(ReviewIndex, owner.id);
					const entry = index.reviews[at]!;
					index.reviews = {
						...index.reviews,
						[at]: { ...entry, adjudication: { ...entry.adjudication!, task: -1 } },
					};
					(await tx.doc(VerdictDocument, owner.id)).verdicts[at] = structuredClone(verdict.toJSON());
				}, context);
				await adjudicate(task, runtime, taskContext);
			},
		);
		await expect(review()).rejects.toMatchObject({
			name: "ReviewError",
			code: "adjudicationFailed",
			message: `adjudication of ${reviewed} did not complete: a later review of the head with other input replaced it`,
		});
		expect(await order()).toEqual([reviewed]);
	});

	it("reports a failed adjudication with why, not the verdict an earlier review of the revision reached", async () => {
		scriptConversations(fake, [
			{ match: correctness, replies: [fauxAssistantMessage("Done.")] },
			{ match: contracts, replies: [fauxAssistantMessage("Done.")] },
		]);
		expect((await review()).verdict.status).toBe("passed");
		const reviewed = Revision.key(await revision());
		const owner = await harness.root(context);
		// Another write to the revision's findings since, so the review decides again.
		await owner.commit(async (tx) => {
			const document = await tx.doc(FindingsDocument, owner.id);
			document.versions = { ...document.versions, [reviewed]: (document.versions[reviewed] ?? 0) + 1 };
		}, context);
		vi.spyOn(AdjudicationTask.definition.phases, "adjudicate").mockImplementationOnce(
			async (_task, runtime, taskContext) => {
				await runtime.commit(
					async () => ({
						status: "terminal",
						outcome: { status: "failed", error: { message: "no policy to read" } },
					}),
					taskContext,
				);
			},
		);

		await expect(review()).rejects.toMatchObject({
			name: "ReviewError",
			code: "adjudicationFailed",
			message: `adjudication of ${reviewed} did not complete: no policy to read`,
		});
	});

	it("records the verdict of a review whose revision is the newest of three", async () => {
		const owner = await harness.root(context);
		for (const each of ["first-base..first-head", later])
			await owner.commit((tx) => recordRevision(tx, owner.id, each), context);
		scriptConversations(fake, [
			{ match: correctness, replies: [fauxAssistantMessage("Done.")] },
			{ match: contracts, replies: [fauxAssistantMessage("Done.")] },
		]);
		const reviewed = Revision.key(await revision());
		await review();
		expect(await order()).toEqual(["first-base..first-head", later, reviewed]);
		expect((await harness.snapshot(VerdictDocument, owner.id, context))?.verdicts[reviewed]).toBeDefined();
	});

	it("moves a review's revision last when it starts again and attaches to its earlier lens task", async () => {
		scriptConversations(fake, [
			{ match: correctness, replies: [fauxAssistantMessage("Done.")] },
			{ match: contracts, replies: [fauxAssistantMessage("Done.")] },
		]);
		await review();
		await startLater();
		await review();
		expect(await order()).toEqual([later, Revision.key(await revision())]);
	});
});
