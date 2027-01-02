import {
	Changeset,
	defaultConfig,
	Finding,
	type FindingInput,
	type FindingSource,
	injectionAttemptRuleId,
	Merge,
	Revision,
	type Severity,
} from "@melian-agent/core";
import {
	backgroundContext as context,
	createMemoryStorage,
	createRegistry,
	dismissFinding,
	type Harness,
	openHarness,
	readFindings,
	upsertFinding,
} from "@melian-agent/pipeline";
import { createFakeModels } from "@melian-agent/pipeline/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DismissedFindings } from "../src/dismissed-code.ts";
import {
	clearSightings,
	dismissedRoots,
	FindingsDocument,
	overlapsSite,
	type Restating,
	recordInheritances,
	recordRevision,
	replaceInheritances,
	upsertVerification,
} from "../src/findings.ts";
import type { Tx } from "../src/harness.ts";
import { provingHunk, type ReviewState, reviewFiles } from "../src/lens-tools.ts";
import { Predecessors } from "../src/restatement.ts";
import { createRepository, gitIn, removeRepository, writeFiles } from "./fixtures/repo.ts";

const correctness: FindingSource = { check: "lens.correctness", version: "1@careful" };
const contracts: FindingSource = { check: "lens.contracts", version: "1@careful" };
const dismissal = { by: "Tal <tal@melian.invalid>", reason: "Accepted.", at: "2026-11-01T00:00:00Z" };

let harness: Harness;
let root: Awaited<ReturnType<Harness["root"]>>["id"];

const lens = (overrides: Partial<FindingInput> & { snippet: string }): Finding =>
	Finding.create({
		rule: "fail-open",
		file: "a.ts",
		startLine: 5,
		occurrence: 0,
		severity: "P2",
		cause: "pre-existing",
		message: "The guard fails open.",
		source: correctness,
		explanation: { what: "What", whyHere: "Why", whatToDo: "Fix" },
		failureScenario: "A cold run reads a cached kill.",
		evidence: [{ file: "a.ts", startLine: 5, role: "context", revision: "head", snippet: overrides.snippet }],
		...overrides,
	});

async function commit<T>(write: (tx: Tx) => Promise<T>): Promise<T> {
	const owner = await harness.root(context);
	return owner.commit(write, context);
}

beforeEach(async () => {
	const fake = createFakeModels();
	harness = await openHarness(createMemoryStorage(), { models: fake.models, registry: createRegistry() });
	root = (await harness.root(context, { agent: { model: fake.ref() } })).id;
});

afterEach(async () => {
	await harness.close(context);
});

describe("recording restatement links", () => {
	const at = "base..head";
	const first = lens({ snippet: "first restated" });
	const second = lens({ snippet: "second restated", source: contracts });
	const oldRoot = lens({ snippet: "old root" });
	const newRoot = lens({ snippet: "new root" });
	const claims: Restating["claims"] = [
		{ id: first.id, source: correctness, ruleId: "fail-open" },
		{ id: second.id, source: contracts, ruleId: "fail-open" },
	];
	const members = [first.id, second.id];

	async function seed(options: { reported?: Severity; oldSeverity?: Severity; newSeverity?: Severity } = {}) {
		await commit(async (tx) => {
			for (const each of [first, second])
				await upsertFinding(
					tx,
					root,
					options.reported === undefined
						? each
						: lens({
								snippet: each.properties.evidence![0]!.snippet,
								source: each.properties.source,
								severity: options.reported,
							}),
					at,
				);
			for (const each of [oldRoot, newRoot]) await upsertFinding(tx, root, each, "base..earlier");
			await dismissFinding(tx, root, oldRoot.id, dismissal, "base..earlier", options.oldSeverity ?? "P2");
			await dismissFinding(
				tx,
				root,
				newRoot.id,
				{ ...dismissal, at: "2026-11-02T00:00:00Z" },
				"base..earlier",
				options.newSeverity ?? "P2",
			);
		});
	}

	async function judge(id: string, source: FindingSource, matches: Record<string, string>, version = "v1") {
		await commit((tx) =>
			upsertVerification(tx, root, at, id, source, {
				verdict: "confirmed",
				reason: "Traced.",
				matches: matches as Record<string, "same" | "different">,
				executor: "llm",
				model: "faux/judge",
				version,
			}),
		);
	}

	// Each root as predecessor discovery shows it to the verifier now; one it would not show takes no identity.
	const shown = async (ids: string[]) => {
		const roots = dismissedRoots((await harness.snapshot(FindingsDocument, root, context))!);
		return ids.map((id) => ({ id, dismissal: roots.find((each) => each.id === id)?.dismissal ?? "none" }));
	};
	const derive = async (ids: string[], version = "v1", restClaims = claims, dismissed?: Restating["dismissed"]) => {
		const roots = dismissed ?? (await shown(ids));
		return commit((tx) =>
			recordInheritances(tx, root, at, [{ members, claims: restClaims, dismissed: roots }], version),
		);
	};
	const links = async () => (await harness.snapshot(FindingsDocument, root, context))!.inherited?.[at];

	it("links every member to a root every claim judged the same", async () => {
		await seed();
		await judge(first.id, correctness, { [oldRoot.id]: "same" });
		await judge(second.id, contracts, { [oldRoot.id]: "same" });
		expect(await derive([oldRoot.id])).toBe(true);
		const link = { from: oldRoot.id, kind: "inherited", dismissal: expect.stringMatching(/^[0-9a-f]{16}$/) };
		expect(await links()).toEqual({ [first.id]: link, [second.id]: link });
		expect(await derive([oldRoot.id])).toBe(false);
	});

	// Pull request #658's round: a first report's same answer stood against a later different, and the finding inherited.
	it("links nothing once a claim answers different after answering same at the same verdict", async () => {
		await seed();
		await judge(first.id, correctness, { [oldRoot.id]: "same" });
		await judge(second.id, contracts, { [oldRoot.id]: "same" });
		await commit((tx) =>
			upsertVerification(tx, root, at, second.id, contracts, {
				verdict: "confirmed",
				reason: "It fails on another path.",
				matches: { [oldRoot.id]: "different" },
				executor: "llm",
				model: "faux/judge",
				version: "v1",
			}),
		);
		await derive([oldRoot.id]);
		expect(await links()).toBeUndefined();
	});

	it("needs a same answer from each merged claim: one different, or one missing, links nothing", async () => {
		await seed();
		await judge(first.id, correctness, { [oldRoot.id]: "same" });
		await derive([oldRoot.id]);
		expect(await links()).toBeUndefined();
		await judge(second.id, contracts, { [oldRoot.id]: "different" });
		await derive([oldRoot.id]);
		expect(await links()).toBeUndefined();
		// A root judged different beside one judged the same leaves the same one's link.
		await judge(first.id, correctness, { [newRoot.id]: "different", [oldRoot.id]: "same" }, "v2");
		await judge(second.id, contracts, { [newRoot.id]: "different", [oldRoot.id]: "same" }, "v2");
		await derive([newRoot.id, oldRoot.id], "v2");
		expect((await links())?.[first.id]?.from).toBe(oldRoot.id);
	});

	it("reads a claim's judgement only at this revision and under its own producer", async () => {
		await seed();
		await judge(first.id, correctness, { [oldRoot.id]: "same" });
		await commit(async (tx) => {
			// The second claim's ID sighted by another producer, and at another revision, each judged the same there.
			await upsertFinding(tx, root, lens({ snippet: "second restated", source: correctness }), at);
			await upsertVerification(tx, root, at, second.id, correctness, {
				verdict: "confirmed",
				reason: "Traced.",
				matches: { [oldRoot.id]: "same" },
				executor: "llm",
				model: "faux/judge",
				version: "v1",
			});
		});
		await derive([oldRoot.id]);
		expect(await links()).toBeUndefined();
		const elsewhere = "base..elsewhere";
		const third = lens({ snippet: "third restated" });
		await commit(async (tx) => {
			await upsertFinding(tx, root, third, at);
			await upsertFinding(tx, root, third, elsewhere);
			await upsertVerification(tx, root, elsewhere, third.id, correctness, {
				verdict: "confirmed",
				reason: "Traced.",
				matches: { [oldRoot.id]: "same" },
				executor: "llm",
				model: "faux/judge",
				version: "v1",
			});
		});
		await derive([oldRoot.id], "v1", [claims[0]!, { id: third.id, source: correctness, ruleId: "fail-open" }]);
		expect(await links()).toBeUndefined();
	});

	it("links nothing for a claim the document does not hold, or one whose record holds no sameness answers", async () => {
		await seed();
		await judge(first.id, correctness, { [oldRoot.id]: "same" });
		await derive([oldRoot.id], "v1", [
			claims[0]!,
			{ id: "0123456789abcdef", source: contracts, ruleId: "fail-open" },
		]);
		expect(await links()).toBeUndefined();
		await commit((tx) =>
			upsertVerification(tx, root, at, second.id, contracts, {
				verdict: "confirmed",
				reason: "Judged before Melian asked about sameness.",
				executor: "llm",
				model: "faux/judge",
				version: "v1",
			}),
		);
		await derive([oldRoot.id]);
		expect(await links()).toBeUndefined();
	});

	it("revokes a link when a later round's judgement differs, or a new verifier version has judged nothing", async () => {
		await seed();
		await judge(first.id, correctness, { [oldRoot.id]: "same" });
		await judge(second.id, contracts, { [oldRoot.id]: "same" });
		await derive([oldRoot.id]);
		expect(await links()).toBeDefined();
		expect(await derive([oldRoot.id], "v2")).toBe(true);
		expect(await links()).toBeUndefined();
		await derive([oldRoot.id]);
		await judge(first.id, correctness, { [oldRoot.id]: "different" }, "v3");
		await judge(second.id, contracts, { [oldRoot.id]: "same" }, "v3");
		await derive([oldRoot.id], "v3");
		expect(await links()).toBeUndefined();
	});

	it("leaves no link for a root it was not asked about, or with no claims", async () => {
		await seed();
		await judge(first.id, correctness, { [oldRoot.id]: "same" });
		await judge(second.id, contracts, { [oldRoot.id]: "same" });
		await derive([]);
		expect(await links()).toBeUndefined();
		await derive(["0123456789abcdef"]);
		expect(await links()).toBeUndefined();
		await derive(["0123456789abcdef", oldRoot.id]);
		expect((await links())?.[first.id]?.from).toBe(oldRoot.id);
		await derive([oldRoot.id], "v1", []);
		expect(await links()).toBeUndefined();
	});

	it("links nothing to a root whose dismissal changed after the verifier was shown it", async () => {
		await seed();
		await judge(first.id, correctness, { [oldRoot.id]: "same" });
		await judge(second.id, contracts, { [oldRoot.id]: "same" });
		const stale = await shown([oldRoot.id]);
		await commit((tx) =>
			dismissFinding(tx, root, oldRoot.id, { ...dismissal, reason: "Replaced." }, "base..earlier", "P2"),
		);
		await derive([], "v1", claims, stale);
		expect(await links()).toBeUndefined();
		await derive([oldRoot.id]);
		expect((await links())?.[first.id]?.from).toBe(oldRoot.id);
	});

	it.each([
		{ reported: "P1", root: "P2", kind: "proposed" },
		{ reported: "P2", root: "P2", kind: "inherited" },
		{ reported: "P3", root: "P2", kind: "inherited" },
	] as const)("fences a $reported restatement of a $root root: $kind", async ({ reported, root: severity, kind }) => {
		await seed({ reported, oldSeverity: severity });
		await judge(first.id, correctness, { [oldRoot.id]: "same" });
		await judge(second.id, contracts, { [oldRoot.id]: "same" });
		await derive([oldRoot.id]);
		expect((await links())?.[first.id]).toEqual({
			from: oldRoot.id,
			kind,
			dismissal: expect.stringMatching(/^[0-9a-f]{16}$/),
		});
	});

	it("fences on the severity a lens reported, before the verifier lowered it", async () => {
		await seed({ reported: "P1", oldSeverity: "P2" });
		await commit((tx) =>
			upsertVerification(tx, root, at, first.id, correctness, {
				verdict: "confirmed",
				reason: "Narrower.",
				lowered: { from: "P1", to: "P2", reason: "Narrower." },
				matches: { [oldRoot.id]: "same" },
				executor: "llm",
				model: "faux/judge",
				version: "v1",
			}),
		);
		await judge(second.id, contracts, { [oldRoot.id]: "same" });
		await derive([oldRoot.id]);
		expect((await links())?.[first.id]?.kind).toBe("proposed");
	});

	it("fences across every member: one higher claim makes the whole defect a proposal", async () => {
		await seed({ oldSeverity: "P2" });
		await commit((tx) =>
			upsertFinding(tx, root, lens({ snippet: "second restated", source: contracts, severity: "P1" }), at),
		);
		await judge(first.id, correctness, { [oldRoot.id]: "same" });
		await judge(second.id, contracts, { [oldRoot.id]: "same" });
		await derive([oldRoot.id]);
		expect(await links()).toEqual({
			[first.id]: { from: oldRoot.id, kind: "proposed", dismissal: expect.stringMatching(/^[0-9a-f]{16}$/) },
			[second.id]: { from: oldRoot.id, kind: "proposed", dismissal: expect.stringMatching(/^[0-9a-f]{16}$/) },
		});
	});

	it("never carries a dismissal stored without a severity, nor one that no longer stands", async () => {
		await seed();
		const legacy = lens({ snippet: "legacy root" });
		await commit(async (tx) => {
			await upsertFinding(tx, root, legacy, "base..earlier");
			await dismissFinding(tx, root, legacy.id, dismissal, "base..earlier");
		});
		await judge(first.id, correctness, { [legacy.id]: "same", [first.id]: "same" });
		await judge(second.id, contracts, { [legacy.id]: "same", [first.id]: "same" });
		await derive([legacy.id]);
		expect(await links()).toBeUndefined();
		// A finding that only inherits is no root: its lifecycle holds no dismissal.
		await derive([first.id]);
		expect(await links()).toBeUndefined();
	});

	it.each([
		{ name: "a trust-boundary claim", check: "lens.trust-boundary", rule: "fail-open" },
		{ name: "a probing trust-boundary claim", check: "lens.trust-boundary-probes", rule: "fail-open" },
		{ name: "a tests claim of a safeguard", check: "lens.tests", rule: "untested-safeguard" },
		{ name: "an untested-safeguard claim", check: "lens.correctness", rule: "untested-safeguard" },
		{
			name: "a trust-boundary catch-all claim",
			check: "lens.trust-boundary",
			rule: "melian/other-defect:trust-boundary",
		},
		{
			name: "a probing trust-boundary catch-all claim",
			check: "lens.trust-boundary-probes",
			rule: "melian/other-defect:trust-boundary-probes",
		},
		{ name: "a tests catch-all claim", check: "lens.tests", rule: "melian/other-defect:tests" },
		{ name: "an injection attempt a trust lens met", check: "lens.trust-boundary", rule: "melian/injection-attempt" },
		// The adjudication's own floor holds such an attempt, whoever reported it.
		{
			name: "an injection attempt another lens met",
			check: "lens.contracts",
			rule: "melian/injection-attempt",
			kind: "inherited",
		},
		{ name: "an ordinary test gap", check: "lens.tests", rule: "untested-behaviour", kind: "inherited" },
	])("links a claim under the floor as proposed, and no other: $name", async ({ check, rule, kind = "proposed" }) => {
		await seed();
		await judge(first.id, correctness, { [oldRoot.id]: "same" });
		await judge(second.id, contracts, { [oldRoot.id]: "same" });
		const floored = claims.map((claim, index) =>
			index === 1 ? { ...claim, source: { ...claim.source, check }, ruleId: rule } : claim,
		);
		// The floored claim's record sits under its own source.
		await commit(async (tx) => {
			const moved = lens({ snippet: "second restated", source: { check, version: "1@careful" }, rule });
			await upsertFinding(tx, root, moved, at);
			await upsertVerification(
				tx,
				root,
				at,
				moved.id,
				{ check, version: "1@careful" },
				{
					verdict: "confirmed",
					reason: "Traced.",
					matches: { [oldRoot.id]: "same" },
					executor: "llm",
					model: "faux/judge",
					version: "v1",
				},
			);
			floored[1] = { id: moved.id, source: { check, version: "1@careful" }, ruleId: rule };
		});
		await derive([oldRoot.id], "v1", floored);
		expect((await links())?.[first.id]).toEqual({
			from: oldRoot.id,
			kind,
			dismissal: expect.stringMatching(/^[0-9a-f]{16}$/),
		});
	});

	it.each([
		{ check: "lens.my-trust", rule: "melian/other-defect:my-trust" },
		{ check: "lens.my-trust", rule: "fail-open" },
	])("inherits for a $check claim under $rule, which the trust floor does not hold", async ({ check, rule }) => {
		await seed();
		await judge(first.id, correctness, { [oldRoot.id]: "same" });
		await judge(second.id, contracts, { [oldRoot.id]: "same" });
		const caught = claims.map((claim, index) =>
			index === 1 ? { ...claim, source: { ...claim.source, check }, ruleId: rule } : claim,
		);
		await commit(async (tx) => {
			const moved = lens({ snippet: "second restated", source: { check, version: "1@careful" }, rule });
			await upsertFinding(tx, root, moved, at);
			await upsertVerification(
				tx,
				root,
				at,
				moved.id,
				{ check, version: "1@careful" },
				{
					verdict: "confirmed",
					reason: "Traced.",
					matches: { [oldRoot.id]: "same" },
					executor: "llm",
					model: "faux/judge",
					version: "v1",
				},
			);
			caught[1] = { id: moved.id, source: { check, version: "1@careful" }, ruleId: rule };
		});
		await derive([oldRoot.id], "v1", caught);
		expect((await links())?.[first.id]).toEqual({
			from: oldRoot.id,
			kind: "inherited",
			dismissal: expect.stringMatching(/^[0-9a-f]{16}$/),
		});
	});

	it("breaks a tie between roots dismissed at one time by the lower ID", async () => {
		await seed();
		const tied = lens({ snippet: "tied root" });
		await commit(async (tx) => {
			await upsertFinding(tx, root, tied, "base..earlier");
			await dismissFinding(tx, root, tied.id, { ...dismissal, reason: "Tied." }, "base..earlier", "P2");
		});
		for (const [id, source] of [
			[first.id, correctness],
			[second.id, contracts],
		] as const)
			await judge(id, source, { [oldRoot.id]: "same", [tied.id]: "same" });
		const lower = [oldRoot.id, tied.id].sort()[0]!;
		await derive([oldRoot.id, tied.id]);
		expect((await links())?.[first.id]?.from).toBe(lower);
		await derive([tied.id, oldRoot.id]);
		expect((await links())?.[first.id]?.from).toBe(lower);
	});

	it("takes the latest dismissal among the roots judged the same, after fencing each", async () => {
		await seed({ reported: "P1", oldSeverity: "P1", newSeverity: "P2" });
		for (const [id, source] of [
			[first.id, correctness],
			[second.id, contracts],
		] as const)
			await judge(id, source, { [oldRoot.id]: "same", [newRoot.id]: "same" });
		await derive([oldRoot.id, newRoot.id]);
		expect((await links())?.[first.id]).toEqual({
			from: newRoot.id,
			kind: "proposed",
			dismissal: expect.stringMatching(/^[0-9a-f]{16}$/),
		});
		// With only the older root, the fence holds and it inherits.
		await derive([oldRoot.id]);
		expect((await links())?.[first.id]).toEqual({
			from: oldRoot.id,
			kind: "inherited",
			dismissal: expect.stringMatching(/^[0-9a-f]{16}$/),
		});
		// The newer root judged different leaves the older one.
		for (const [id, source] of [
			[first.id, correctness],
			[second.id, contracts],
		] as const)
			await judge(id, source, { [oldRoot.id]: "same", [newRoot.id]: "different" }, "v4");
		await derive([newRoot.id, oldRoot.id], "v4");
		expect((await links())?.[first.id]?.from).toBe(oldRoot.id);
	});

	it("reopens every inheritor when the root reopens", async () => {
		await seed();
		await commit((tx) =>
			replaceInheritances(tx, root, at, {
				[first.id]: { from: oldRoot.id, kind: "inherited" },
				[second.id]: { from: oldRoot.id, kind: "inherited" },
			}),
		);
		const read = async () => (await readFindings(harness, root, at, context)).map((each) => each.properties.status);
		expect(await read()).toEqual(["dismissed", "dismissed"]);
		await commit((tx) =>
			upsertFinding(
				tx,
				root,
				Finding.from({
					...oldRoot.toJSON(),
					properties: {
						...oldRoot.properties,
						cause: "introduced",
						trigger: { file: "a.ts", index: 0, snippet: "x" },
					},
				}),
				"base..later",
			),
		);
		expect((await harness.snapshot(FindingsDocument, root, context))!.items[oldRoot.id]!.lifecycle.status).toBe(
			"new",
		);
		expect(await read()).toEqual(["new", "new"]);
	});
});

describe("finding the roots a defect may restate", () => {
	let repo: string;
	let base: string;
	let h1: string;
	const ten = Array.from({ length: 10 }, (_, index) => `line ${index + 1}`);
	const text = (rows: readonly string[]) => `${rows.join("\n")}\n`;
	const kinded = { ...dismissal, kind: "false-positive" as const };
	// No record store shares a dismissal here and none is mitigated elsewhere, so nothing reads the entries it records.
	const entries = (path: string) => ({ path, base: null, head: null });

	const step = (rows: readonly string[], extra: Record<string, string> = {}) => {
		writeFiles(repo, { "a.ts": text(rows), ...extra });
		gitIn(repo, "add", "--all");
		gitIn(repo, "commit", "--quiet", "-m", "step");
		return gitIn(repo, "rev-parse", "HEAD").trim();
	};
	const withLine5 = () => [...ten.slice(0, 4), "changed 5", ...ten.slice(5)];

	beforeEach(() => {
		repo = createRepository();
		base = step(ten, { "b.ts": text(ten) });
		h1 = step(withLine5());
	});
	afterEach(() => removeRepository(repo));

	// What a review of `key` reads, before its reopen commit, of the code each dismissed finding rests on.
	const dismissedAt = async (key: string) =>
		DismissedFindings.read(
			repo,
			Revision.parseKey(key)!,
			(await harness.snapshot(FindingsDocument, root, context)) ?? FindingsDocument.definition.initial(),
		);

	async function reviewOf(head: string): Promise<{ state: ReviewState; key: string; revision: Revision }> {
		const changeset = await Changeset.resolve(repo, `${base}..${head}`);
		const state: ReviewState = {
			repoRoot: repo,
			nonce: "n",
			base,
			head,
			files: reviewFiles(changeset.revision.files),
		};
		return { state, key: Revision.key({ base, head }), revision: changeset.revision };
	}

	const introduced = (snippet: string, startLine: number, endLine: number, overrides: Partial<FindingInput> = {}) =>
		lens({
			snippet,
			startLine,
			endLine,
			cause: "introduced",
			trigger: { file: "a.ts", index: 0, snippet: "changed 5" },
			evidence: [{ file: "a.ts", startLine, role: "cause", revision: "head", snippet }],
			...overrides,
		});

	// D, the root, at the first head's lines 5 to 6, dismissed at P2.
	async function dismissRoot(
		found: Finding = introduced("changed 5\nline 6", 5, 6),
		severity: Severity | null = "P2",
	) {
		const { key } = await reviewOf(h1);
		await commit(async (tx) => {
			await upsertFinding(tx, root, found, key);
			await dismissFinding(tx, root, found.id, kinded, key, severity ?? undefined, undefined, entries);
		});
		return found;
	}

	async function predecessorsAt(head: string, restated: Finding, extra: Finding[] = []): Promise<string[]> {
		const { state, key, revision } = await reviewOf(head);
		await commit(async (tx) => {
			for (const each of [restated, ...extra])
				await upsertFinding(
					tx,
					root,
					each,
					key,
					state.files.flatMap((file) => file.hunks.map(provingHunk)),
				);
		});
		const findings = await readFindings(harness, root, key, context, { asReported: true });
		const defect = new Merge(findings, defaultConfig, revision)
			.defects()
			.find((each) => [each.speaker.id, ...each.members.map((member) => member.id)].includes(restated.id));
		expect(defect).toBeDefined();
		const predecessors = await Predecessors.open(harness, root, key, state, await dismissedAt(key), context);
		return (await predecessors.of(defect!))?.dismissed.map((each) => each.id) ?? [];
	}

	it("offers a root of the same rule and file whose region git maps unchanged onto the restatement's", async () => {
		const found = await dismissRoot();
		const h2 = step(withLine5(), { "b.ts": "other\n" });
		const restated = introduced("changed 5", 5, 5);
		const { state, key, revision } = await reviewOf(h2);
		await commit((tx) => upsertFinding(tx, root, restated, key));
		const findings = await readFindings(harness, root, key, context, { asReported: true });
		const [defect] = new Merge(findings, defaultConfig, revision).defects();
		const shown = (
			await (await Predecessors.open(harness, root, key, state, await dismissedAt(key), context)).of(defect!)
		)?.dismissed;
		expect(shown).toEqual([
			{ id: found.id, failureScenario: found.properties.failureScenario, evidence: found.properties.evidence },
		]);
	});

	it("offers nothing when the root was dismissed again after the review read what dismissals rest on", async () => {
		const found = await dismissRoot();
		const h2 = step(withLine5(), { "b.ts": "other\n" });
		const restated = introduced("changed 5", 5, 5);
		const { state, key, revision } = await reviewOf(h2);
		await commit((tx) => upsertFinding(tx, root, restated, key));
		const read = await dismissedAt(key);
		// The root's dismissal is replaced after the read, so the read cannot say whether the new one holds.
		await commit((tx) =>
			dismissFinding(
				tx,
				root,
				found.id,
				{ ...kinded, reason: "Replaced." },
				Revision.key({ base, head: h1 }),
				"P2",
				undefined,
				entries,
			),
		);
		const findings = await readFindings(harness, root, key, context, { asReported: true });
		const [defect] = new Merge(findings, defaultConfig, revision).defects();
		const predecessors = await Predecessors.open(harness, root, key, state, read, context);
		expect((await predecessors.of(defect!))?.dismissed ?? []).toEqual([]);
		// Read again, the same review offers the root, so only the stale read kept it out.
		const fresh = await Predecessors.open(harness, root, key, state, await dismissedAt(key), context);
		expect((await fresh.of(defect!))?.dismissed.map((each) => each.id)).toEqual([found.id]);
	});

	it("offers nothing once a region the root cites in another file is touched", async () => {
		const cites = [
			{
				file: "a.ts",
				startLine: 5,
				endLine: 6,
				role: "cause" as const,
				revision: "head" as const,
				snippet: "changed 5\nline 6",
			},
			{ file: "b.ts", startLine: 2, role: "context" as const, revision: "head" as const, snippet: "line 2" },
		];
		await dismissRoot(introduced("changed 5\nline 6", 5, 6, { evidence: cites }));
		const touched = [...ten];
		touched[1] = "changed 2";
		const h2 = step(withLine5(), { "b.ts": text(touched) });
		expect(await predecessorsAt(h2, introduced("changed 5", 5, 5))).toEqual([]);
	});

	it("offers nothing to a restatement that cites code the root does not", async () => {
		await dismissRoot();
		const h2 = step(withLine5(), { "c.ts": text(ten) });
		const restated = introduced("changed 5", 5, 5, {
			evidence: [
				{ file: "a.ts", startLine: 5, role: "cause", revision: "head", snippet: "changed 5" },
				{ file: "c.ts", startLine: 3, role: "context", revision: "head", snippet: "line 3" },
			],
		});
		expect(await predecessorsAt(h2, restated)).toEqual([]);
	});

	it("offers nothing when another check's report of the restatement spans lines no region of the root overlaps", async () => {
		// One hunk changes lines 5 to 9, so reports anywhere on it join one defect.
		const rows = ten.map((row, index) => (index >= 4 && index <= 8 ? `changed ${index + 1}` : row));
		const wide = step(rows);
		const trigger = { file: "a.ts", index: 0, snippet: rows.slice(4, 9).join("\n") };
		const found = introduced("changed 5\nchanged 6", 5, 6, { trigger });
		const { key } = await reviewOf(wide);
		await commit(async (tx) => {
			await upsertFinding(tx, root, found, key);
			await dismissFinding(tx, root, found.id, kinded, key, "P2", undefined, entries);
		});
		const h2 = step(rows, { "b.ts": "other\n" });
		const restated = introduced(rows.slice(4, 9).join("\n"), 5, 9, { trigger });
		// Its evidence cites line 5 alone, which the speaker's claims carry; its own span is what reaches further.
		const member = (startLine: number, endLine: number) =>
			introduced(rows.slice(startLine - 1, endLine).join("\n"), startLine, endLine, {
				source: contracts,
				severity: "P3",
				trigger,
				evidence: [{ file: "a.ts", startLine: 5, role: "cause", revision: "head", snippet: "changed 5" }],
			});
		expect(await predecessorsAt(h2, restated, [member(6, 7)])).toEqual([found.id]);
		const h3 = step(rows, { "b.ts": "another\n" });
		expect(await predecessorsAt(h3, restated, [member(8, 9)])).toEqual([]);
	});

	it("offers nothing from a root dismissed with no kind", async () => {
		const found = introduced("changed 5\nline 6", 5, 6);
		const { key } = await reviewOf(h1);
		await commit(async (tx) => {
			await upsertFinding(tx, root, found, key);
			await dismissFinding(tx, root, found.id, dismissal, key, "P2");
		});
		const h2 = step(withLine5(), { "b.ts": "other\n" });
		expect(await predecessorsAt(h2, introduced("changed 5", 5, 5))).toEqual([]);
	});

	it("offers a pre-existing root on its region alone", async () => {
		const found = await dismissRoot(lens({ snippet: "line 8", startLine: 8 }));
		const h2 = step(withLine5(), { "b.ts": "other\n" });
		expect(await predecessorsAt(h2, lens({ snippet: "line 8 restated", startLine: 8 }))).toEqual([found.id]);
	});

	it("offers a root at the very head it was dismissed at, through git's empty diff, and none when git cannot read it", async () => {
		const found = await dismissRoot();
		expect(await predecessorsAt(h1, introduced("changed 5", 5, 5, { source: contracts }))).toEqual([found.id]);
		// A head git no longer holds, after a force push and a collection, at both ends.
		const gone = "0123456789abcdef0123456789abcdef01234567";
		const lost = Revision.key({ base, head: gone });
		const missing = introduced("changed 5\nline 6 lost", 5, 6);
		await commit(async (tx) => {
			await upsertFinding(tx, root, missing, lost);
			await dismissFinding(tx, root, missing.id, kinded, lost, "P2", undefined, entries);
		});
		const { state } = await reviewOf(h1);
		const shown = { ...state, head: gone };
		const restated = introduced("changed 5 lost", 5, 5);
		await commit((tx) => upsertFinding(tx, root, restated, lost));
		const findings = await readFindings(harness, root, lost, context, { asReported: true });
		const defect = new Merge(findings, defaultConfig).defects().find((each) => each.speaker.id === restated.id);
		expect(
			await (await Predecessors.open(harness, root, lost, shown, await dismissedAt(lost), context)).of(defect!),
		).toBeUndefined();
	});

	it("maps the region across lines added above it", async () => {
		const found = await dismissRoot();
		const h2 = step(["new 0", ...withLine5()]);
		const restated = introduced("changed 5", 6, 6, { trigger: { file: "a.ts", index: 1, snippet: "changed 5" } });
		expect(await predecessorsAt(h2, restated)).toEqual([found.id]);
		// The root's mapped lines are 6 to 7; a restatement at line 8 does not overlap them.
		const below = introduced("line 7", 8, 8, { trigger: { file: "a.ts", index: 1, snippet: "changed 5" } });
		expect(await predecessorsAt(h2, below)).toEqual([]);
	});

	it.each([
		{ name: "another rule", overrides: { rule: "other-rule" } },
		{ name: "another file", overrides: { file: "c.ts" } },
	])("offers nothing for $name", async ({ overrides }) => {
		await dismissRoot();
		const h2 = step(withLine5(), { "b.ts": "other\n", "c.ts": text(withLine5()) });
		const restated = introduced("changed 5", 5, 5, {
			...overrides,
			...(overrides.file === undefined
				? {}
				: {
						evidence: [{ file: "c.ts", startLine: 5, role: "cause", revision: "head", snippet: "changed 5" }],
						trigger: { file: "c.ts", index: 0, snippet: "changed 5" },
					}),
		});
		expect(await predecessorsAt(h2, restated)).toEqual([]);
	});

	it("offers nothing to a defect whose merged lens claims hold another rule beside the root's", async () => {
		await dismissRoot();
		const h2 = step(withLine5(), { "b.ts": "other\n" });
		const restated = introduced("changed 5", 5, 5);
		const beside = introduced("changed 5", 5, 5, { rule: "other-rule", source: contracts, severity: "P3" });
		expect(await predecessorsAt(h2, restated, [beside])).toEqual([]);
	});

	it("opens over a root conversation that holds no findings yet", async () => {
		const { state, key, revision } = await reviewOf(h1);
		const predecessors = await Predecessors.open(harness, root, key, state, await dismissedAt(key), context);
		const [defect] = new Merge([introduced("changed 5", 5, 5)], defaultConfig, revision).defects();
		expect(await predecessors.of(defect!)).toBeUndefined();
	});

	it("offers nothing to a defect a deterministic check also reported", async () => {
		await dismissRoot();
		const h2 = step(withLine5(), { "b.ts": "other\n" });
		const restated = introduced("changed 5", 5, 5);
		const statically = Finding.from({
			...restated.toJSON(),
			properties: { ...restated.properties, source: { check: "static.biome", version: "2" } },
		});
		expect(await predecessorsAt(h2, restated, [statically])).toEqual([]);
	});

	it("offers nothing to an injection attempt, even of a dismissed injection attempt", async () => {
		await dismissRoot(introduced("changed 5\nline 6", 5, 6, { rule: injectionAttemptRuleId, severity: "P1" }));
		const h2 = step(withLine5(), { "b.ts": "other\n" });
		expect(
			await predecessorsAt(h2, introduced("changed 5", 5, 5, { rule: injectionAttemptRuleId, severity: "P1" })),
		).toEqual([]);
	});

	it("offers nothing for a root dismissed without a recorded severity", async () => {
		await dismissRoot(undefined, null);
		const h2 = step(withLine5(), { "b.ts": "other\n" });
		expect(await predecessorsAt(h2, introduced("changed 5", 5, 5))).toEqual([]);
	});

	it("offers nothing when the root's accepted trigger is no hunk of its file at this revision", async () => {
		await dismissRoot();
		const h2 = step([...ten.slice(0, 4), "changed 5 again", ...ten.slice(5)]);
		expect(
			await predecessorsAt(
				h2,
				introduced("changed 5 again", 5, 5, { trigger: { file: "a.ts", index: 0, snippet: "changed 5 again" } }),
			),
		).toEqual([]);
	});

	it("offers nothing once a root's accepted content left the revision, though its region is untouched", async () => {
		const { state } = await reviewOf(h1);
		const proof = state.files.flatMap((file) => file.hunks.map(provingHunk));
		const introducedAt8 = introduced("line 8", 8, 8);
		const affectedAt9 = lens({
			snippet: "line 9",
			startLine: 9,
			cause: "affected",
			evidence: [
				{ file: "a.ts", startLine: 5, role: "cause", revision: "head", proves: true, snippet: "changed 5" },
			],
			trigger: { file: "a.ts", index: 0, snippet: "changed 5", proof },
		});
		const { key } = await reviewOf(h1);
		await commit(async (tx) => {
			for (const each of [introducedAt8, affectedAt9]) {
				await upsertFinding(tx, root, each, key, proof);
				await dismissFinding(tx, root, each.id, kinded, key, "P2", undefined, entries);
			}
		});
		// Line 5 changes again: neither root's lines move, but the hunk each accepted is gone.
		const h2 = step([...ten.slice(0, 4), "changed 5 again", ...ten.slice(5)]);
		expect(await predecessorsAt(h2, lens({ snippet: "line 8 again", startLine: 8 }))).toEqual([]);
		expect(await predecessorsAt(h2, lens({ snippet: "line 9 again", startLine: 9 }))).toEqual([]);
		// The same change made to another file is no hunk of the root's own.
		const moved = step(ten, { "b.ts": text(withLine5()) });
		expect(await predecessorsAt(moved, lens({ snippet: "line 8 moved", startLine: 8 }))).toEqual([]);
		expect(await predecessorsAt(moved, lens({ snippet: "line 9 moved", startLine: 9 }))).toEqual([]);
		// Unchanged, the affected root stands. The introduced one never does: no hunk introduces its region.
		const h3 = step(withLine5(), { "b.ts": "other\n" });
		expect(await predecessorsAt(h3, lens({ snippet: "line 8 too", startLine: 8 }))).toEqual([]);
		expect(await predecessorsAt(h3, lens({ snippet: "line 9 too", startLine: 9 }))).toEqual([affectedAt9.id]);
	});

	it("holds every hunk any member proves, and accepts a proof the root's holds among others", async () => {
		const base8 = step([...withLine5().slice(0, 7), "changed 8", ...ten.slice(8)]);
		const { state } = await reviewOf(base8);
		const [five, eight] = state.files.flatMap((file) => file.hunks.map(provingHunk));
		const affected = (
			snippet: string,
			startLine: number,
			hunks: (typeof state.files)[number]["hunks"] | ReturnType<typeof provingHunk>[],
			source = correctness,
		) =>
			lens({
				snippet,
				startLine,
				source,
				cause: "affected",
				evidence: [
					{ file: "a.ts", startLine: 5, role: "cause", revision: "head", proves: true, snippet: "changed 5" },
				],
				trigger: { file: "a.ts", index: 0, snippet: "changed 5", proof: hunks as ReturnType<typeof provingHunk>[] },
			});
		const affectedFields = (hunks: ReturnType<typeof provingHunk>[]) => ({
			cause: "affected" as const,
			evidence: [
				{
					file: "a.ts",
					startLine: 5,
					role: "cause" as const,
					revision: "head" as const,
					proves: true as const,
					snippet: "changed 5",
				},
			],
			trigger: { file: "a.ts", index: 0, snippet: "changed 5", proof: hunks },
		});
		const both = affected("line 10", 10, [five!, eight!]);
		const { key } = await reviewOf(base8);
		await commit(async (tx) => {
			await upsertFinding(tx, root, both, key, [five!, eight!]);
			await dismissFinding(tx, root, both.id, kinded, key, "P2", undefined, entries);
		});
		const h2 = step([...withLine5().slice(0, 7), "changed 8", ...ten.slice(8)], { "b.ts": "other\n" });
		// A restatement proved by one of the root's two accepted hunks.
		expect(await predecessorsAt(h2, affected("line 10 again", 10, [five!]))).toEqual([both.id]);
		// Once one of the two accepted hunks changes, the dismissal no longer stands.
		const h4 = step([...withLine5().slice(0, 7), "changed 8 again", ...ten.slice(8)], { "b.ts": "other\n" });
		expect(await predecessorsAt(h4, affected("line 10 later", 10, [five!]))).toEqual([]);
		// A member proved by a hunk the root never accepted keeps the whole defect from it.
		const h3 = step(["line 1", "changed 2", ...withLine5().slice(2, 7), "changed 8", ...ten.slice(8)], {
			"b.ts": "other\n",
		});
		const { state: third } = await reviewOf(h3);
		const wider = third.files.flatMap((file) => file.hunks.map(provingHunk)).filter((hunk) => hunk.file === "a.ts");
		expect(wider).toHaveLength(3);
		// Another snippet, so another ID, merged with the speaker because both are proved by the hunk at line 5.
		const speaker = lens({ ...affectedFields([five!]), snippet: "line 10 here", startLine: 10, severity: "P1" });
		const member = affected("line 10 member", 10, wider, contracts);
		expect(await predecessorsAt(h3, lens({ snippet: "line 10 alone", startLine: 10 }))).toEqual([both.id]);
		expect(await predecessorsAt(h3, speaker, [member])).toEqual([]);
		// Merged with a member the root's proof holds, every member and every claim reaches the derivation.
		const merged = lens({ ...affectedFields([five!]), snippet: "line 10 merged", startLine: 10, severity: "P1" });
		const joined = affected("line 10 merged member", 10, [five!], contracts);
		const h5 = step([...withLine5().slice(0, 7), "changed 8", ...ten.slice(8)], { "b.ts": "other\n", "c.ts": "x\n" });
		const { state: second, key: at2, revision } = await reviewOf(h5);
		await commit(async (tx) => {
			for (const each of [merged, joined])
				await upsertFinding(
					tx,
					root,
					each,
					at2,
					second.files.flatMap((file) => file.hunks.map(provingHunk)),
				);
		});
		const findings = await readFindings(harness, root, at2, context, { asReported: true });
		const defect = new Merge(findings, defaultConfig, revision)
			.defects()
			.find((each) => each.speaker.id === merged.id)!;
		expect(defect.members.map((each) => each.id)).toEqual([joined.id]);
		const found = await (await Predecessors.open(harness, root, at2, second, await dismissedAt(at2), context)).of(
			defect,
		);
		const state2 = (await harness.snapshot(FindingsDocument, root, context))!;
		expect(found?.restating).toEqual({
			members: [merged.id, joined.id],
			claims: [
				{ id: merged.id, source: correctness, ruleId: "fail-open" },
				{ id: joined.id, source: contracts, ruleId: "fail-open" },
			],
			dismissed: [{ id: both.id, dismissal: dismissedRoots(state2).find((each) => each.id === both.id)!.dismissal }],
		});
	});

	it("holds a restatement's proof to the root's own file, not an identical change elsewhere", async () => {
		const both = step(withLine5(), { "b.ts": text(withLine5()) });
		const { state, key } = await reviewOf(both);
		const [inA, inB] = ["a.ts", "b.ts"].map(
			(file) => state.files.flatMap((each) => each.hunks.map(provingHunk)).find((hunk) => hunk.file === file)!,
		);
		expect(inA!.hash).toBe(inB!.hash);
		const affected = (snippet: string, hunk: ReturnType<typeof provingHunk>) =>
			lens({
				snippet,
				startLine: 9,
				cause: "affected",
				evidence: [
					{ file: hunk.file, startLine: 5, role: "cause", revision: "head", proves: true, snippet: "changed 5" },
				],
				trigger: { file: hunk.file, index: 0, snippet: "changed 5", proof: [hunk] },
			});
		const found = affected("line 9", inA!);
		await commit(async (tx) => {
			await upsertFinding(tx, root, found, key, [inA!, inB!]);
			await dismissFinding(tx, root, found.id, kinded, key, "P2", undefined, entries);
		});
		const h2 = step(withLine5(), { "b.ts": text(withLine5()), "c.ts": "other\n" });
		expect(await predecessorsAt(h2, affected("line 9 again", inA!))).toEqual([found.id]);
		expect(await predecessorsAt(h2, affected("line 9 elsewhere", inB!))).toEqual([]);
	});

	it("offers an affected root only while every hunk its proof accepted is here, and holds the restatement's proof", async () => {
		const { state } = await reviewOf(h1);
		const proof = state.files.flatMap((file) => file.hunks.map(provingHunk));
		const affected = (snippet: string, startLine: number, hunks = proof) =>
			lens({
				snippet,
				startLine,
				cause: "affected",
				evidence: [
					{ file: "a.ts", startLine: 5, role: "cause", revision: "head", proves: true, snippet: "changed 5" },
				],
				trigger: { file: "a.ts", index: 0, snippet: "changed 5", proof: hunks },
			});
		const found = affected("line 8", 8);
		const { key } = await reviewOf(h1);
		await commit(async (tx) => {
			await upsertFinding(tx, root, found, key, proof);
			await dismissFinding(tx, root, found.id, kinded, key, "P2", undefined, entries);
		});
		const h2 = step(withLine5(), { "b.ts": "other\n" });
		expect(await predecessorsAt(h2, affected("line 8\nline 9", 8))).toEqual([found.id]);
		// A restatement proved by a hunk the root's proof never accepted asks a question the dismissal did not answer.
		const h3 = step([...withLine5().slice(0, 9), "changed 10"], { "b.ts": "other\n" });
		const { state: third } = await reviewOf(h3);
		const wider = third.files.flatMap((file) => file.hunks.map(provingHunk));
		expect(await predecessorsAt(h3, affected("line 8 wider", 8, wider))).toEqual([]);
		// Once the accepted hunk is gone, the dismissal no longer stands here.
		const h4 = step([...ten.slice(0, 4), "changed 5 again", ...ten.slice(5)]);
		const { state: fourth } = await reviewOf(h4);
		expect(
			await predecessorsAt(
				h4,
				affected(
					"line 8",
					8,
					fourth.files.flatMap((file) => file.hunks.map(provingHunk)),
				),
			),
		).toEqual([]);
	});

	it("holds an affected root to its proof after a later sighting cites no cause", async () => {
		const { state, key } = await reviewOf(h1);
		const proof = state.files.flatMap((file) => file.hunks.map(provingHunk));
		const found = lens({
			snippet: "line 8",
			startLine: 8,
			cause: "affected",
			evidence: [
				{ file: "a.ts", startLine: 5, role: "cause", revision: "head", proves: true, snippet: "changed 5" },
			],
			trigger: { file: "a.ts", index: 0, snippet: "changed 5", proof },
		});
		await commit(async (tx) => {
			await upsertFinding(tx, root, found, key, proof);
			await dismissFinding(tx, root, found.id, kinded, key, "P2", undefined, entries);
		});
		const h2 = step(withLine5(), { "b.ts": "other\n" });
		const { state: second, key: later } = await reviewOf(h2);
		const uncited = lens({ snippet: "line 8", startLine: 8 });
		await commit((tx) =>
			upsertFinding(
				tx,
				root,
				uncited,
				later,
				second.files.flatMap((file) => file.hunks.map(provingHunk)),
			),
		);
		const restated = lens({ snippet: "line 8\nline 9", startLine: 8, endLine: 9 });
		expect(await predecessorsAt(h2, restated)).toEqual([found.id]);
		const h3 = step([...ten.slice(0, 4), "changed 5 again", ...ten.slice(5)], { "b.ts": "other\n" });
		expect(await predecessorsAt(h3, restated)).toEqual([]);
	});

	it.each([
		{
			name: "a line changed beside the root's region",
			rows: () => [...withLine5().slice(0, 6), "changed 7", ...ten.slice(7)],
		},
		{
			name: "a line inserted beside the root's region",
			rows: () => [...withLine5().slice(0, 6), "inserted", ...ten.slice(6)],
		},
		{ name: "a line deleted beside the root's region", rows: () => [...withLine5().slice(0, 6), ...ten.slice(7)] },
	])("offers nothing after $name", async ({ rows }) => {
		await dismissRoot();
		const h2 = step(rows());
		expect(await predecessorsAt(h2, introduced("changed 5", 5, 5))).toEqual([]);
	});

	it("offers nothing when a change touches the restatement's own region, even clear of the root's", async () => {
		await dismissRoot(introduced("changed 5", 5, 5));
		const h2 = step([...withLine5().slice(0, 7), "changed 8", ...ten.slice(8)]);
		expect(await predecessorsAt(h2, introduced("changed 5\nline 6\nline 7", 5, 7))).toEqual([]);
	});

	it("offers nothing to a review that began before the root's, until a later round of it begins", async () => {
		const h2 = step(withLine5(), { "b.ts": "other\n" });
		const older = (await reviewOf(h1)).key;
		const found = introduced("changed 5\nline 6", 5, 6);
		// The older head's review starts, a newer head's review starts and its finding is dismissed, then the older resumes.
		await commit(async (tx) => {
			await recordRevision(tx, root, older);
			const { key } = await reviewOf(h2);
			await upsertFinding(tx, root, found, key);
			await dismissFinding(tx, root, found.id, kinded, key, "P2", undefined, entries);
		});
		const restated = introduced("changed 5", 5, 5);
		expect(await predecessorsAt(h1, restated)).toEqual([]);
		await commit((tx) => recordRevision(tx, root, older));
		expect(await predecessorsAt(h1, restated)).toEqual([found.id]);
	});

	it("offers nothing when git cannot read the head that last showed the root", async () => {
		const found = introduced("changed 5\nline 6", 5, 6);
		const gone = Revision.key({ base, head: "0123456789abcdef0123456789abcdef01234567" });
		await commit(async (tx) => {
			await upsertFinding(tx, root, found, gone);
			await dismissFinding(tx, root, found.id, kinded, gone, "P2", undefined, entries);
		});
		const h2 = step(withLine5(), { "b.ts": "other\n" });
		expect(await predecessorsAt(h2, introduced("changed 5", 5, 5))).toEqual([]);
	});

	it("never offers a member of the defect as its own root", async () => {
		const found = await dismissRoot(introduced("changed 5", 5, 5));
		const h2 = step(withLine5(), { "b.ts": "other\n" });
		const live = introduced("changed 5", 5, 5, { source: contracts });
		expect(live.id).toBe(found.id);
		// The root's own ID sighted again is the defect, and a lifecycle dismissal already speaks for it.
		const { state, key, revision } = await reviewOf(h2);
		await commit((tx) => upsertFinding(tx, root, live, key));
		const findings = await readFindings(harness, root, key, context, { asReported: true });
		const [defect] = new Merge(findings, defaultConfig, revision).defects();
		expect(
			await (await Predecessors.open(harness, root, key, state, await dismissedAt(key), context)).of(defect!),
		).toBeUndefined();
	});

	describe("reading the root as it was dismissed", () => {
		it("holds the root to the proof it was dismissed with, not one a later sighting grew", async () => {
			const { state, key } = await reviewOf(h1);
			const proof = state.files.flatMap((file) => file.hunks.map(provingHunk));
			const affected = (hunks: typeof proof, snippet = "line 8") =>
				lens({
					snippet,
					startLine: 8,
					cause: "affected",
					evidence: [
						{ file: "a.ts", startLine: 5, role: "cause", revision: "head", proves: true, snippet: "changed 5" },
					],
					trigger: { file: "a.ts", index: 0, snippet: "changed 5", proof: hunks },
				});
			const found = affected(proof);
			await commit(async (tx) => {
				await upsertFinding(tx, root, found, key, proof);
				await dismissFinding(tx, root, found.id, kinded, key, "P2", undefined, entries);
			});
			const h2 = step(withLine5(), { "b.ts": "other\n" });
			// A concurrent review proves the root by one more hunk, line 10, which does not reopen it.
			const h3 = step([...withLine5().slice(0, 9), "changed 10"], { "b.ts": text(ten) });
			const { state: third, key: at3 } = await reviewOf(h3);
			const grown = third.files.flatMap((file) => file.hunks.map(provingHunk));
			expect(grown).toHaveLength(2);
			await commit((tx) => upsertFinding(tx, root, affected(grown), at3, grown));
			const after = (await harness.snapshot(FindingsDocument, root, context))!.items[found.id]!.lifecycle;
			expect(after).toMatchObject({ status: "dismissed", proof: grown });
			expect(await predecessorsAt(h2, affected(proof, "line 8\nline 9"))).toEqual([found.id]);
		});

		it("needs an introduced root's trigger in the region mapped from the dismissed head, not elsewhere in its file", async () => {
			const found = await dismissRoot();
			// The stack's base takes the root's hunk, and the head adds the same text at line 9.
			const rows = withLine5();
			rows[8] = "changed 5";
			const h2 = step(rows);
			const changeset = await Changeset.resolve(repo, `${h1}..${h2}`);
			const state: ReviewState = {
				repoRoot: repo,
				nonce: "n",
				base: h1,
				head: h2,
				files: reviewFiles(changeset.revision.files),
			};
			const key = Revision.key({ base: h1, head: h2 });
			const restated = lens({ snippet: "changed 5 restated", startLine: 5 });
			await commit((tx) =>
				upsertFinding(
					tx,
					root,
					restated,
					key,
					state.files.flatMap((file) => file.hunks.map(provingHunk)),
				),
			);
			expect(state.files.flatMap((file) => file.hunks).map((hunk) => hunk.added)).toEqual(["changed 5"]);
			const findings = await readFindings(harness, root, key, context, { asReported: true });
			const [defect] = new Merge(findings, defaultConfig, changeset.revision).defects();
			const predecessors = await Predecessors.open(harness, root, key, state, await dismissedAt(key), context);
			expect(found.id).not.toBe(restated.id);
			expect(await predecessors.of(defect!)).toBeUndefined();
		});

		it("reads an introduced root's trigger from the hunk of its own file", async () => {
			const inB = (snippet: string) =>
				introduced(snippet, 5, 5, {
					file: "b.ts",
					trigger: { file: "b.ts", index: 0, snippet: "b changed 5" },
					evidence: [{ file: "b.ts", startLine: 5, role: "cause", revision: "head", snippet }],
				});
			const changedB = [...ten.slice(0, 4), "b changed 5", ...ten.slice(5)];
			const h2 = step(withLine5(), { "b.ts": text(changedB) });
			const found = inB("b changed 5");
			const { key } = await reviewOf(h2);
			await commit(async (tx) => {
				await upsertFinding(tx, root, found, key);
				await dismissFinding(tx, root, found.id, kinded, key, "P2", undefined, entries);
			});
			// a.ts holds a hunk at the root's lines too, with other text.
			const h3 = step(withLine5(), { "b.ts": text(changedB), "c.ts": "other\n" });
			expect(await predecessorsAt(h3, inB("b changed 5 again"))).toEqual([found.id]);
		});

		it("shows the verifier the claim the root was dismissed with, not a later sighting's", async () => {
			const found = await dismissRoot();
			const h2 = step(withLine5(), { "b.ts": "other\n" });
			const later = introduced("changed 5\nline 6", 5, 6, { failureScenario: "A later run tells another story." });
			expect(later.id).toBe(found.id);
			const { state, key, revision } = await reviewOf(h2);
			const restated = introduced("changed 5", 5, 5);
			await commit(async (tx) => {
				for (const each of [later, restated]) await upsertFinding(tx, root, each, key);
			});
			const findings = await readFindings(harness, root, key, context, { asReported: true });
			const defect = new Merge(findings, defaultConfig, revision)
				.defects()
				.find((each) => each.speaker.id === restated.id);
			const shown = (
				await (await Predecessors.open(harness, root, key, state, await dismissedAt(key), context)).of(defect!)
			)?.dismissed;
			expect(shown).toEqual([
				{ id: found.id, failureScenario: found.properties.failureScenario, evidence: found.properties.evidence },
			]);
		});

		it("maps the root's region from the head it was dismissed at, though a later head sighted it again", async () => {
			const found = await dismissRoot(introduced("changed 5", 5, 5));
			const rows = withLine5();
			rows[6] = "changed 7";
			const h2 = step(rows);
			const again = introduced("changed 5", 5, 5);
			expect(again.id).toBe(found.id);
			const restated = introduced("changed 5\nline 6\nchanged 7", 5, 7, { source: contracts, severity: "P3" });
			expect(await predecessorsAt(h2, restated, [again])).toEqual([]);
		});
	});
});

it("reads two sightings as one site only for one path and rule on overlapping lines", () => {
	const site = { path: "a.ts", ruleId: "fail-open", line: 5, endLine: 6 };
	expect(overlapsSite(site, { ...site, line: 6, endLine: 9 })).toBe(true);
	expect(overlapsSite(site, { ...site, line: 7, endLine: 9 })).toBe(false);
	expect(overlapsSite(site, { ...site, line: 1, endLine: 4 })).toBe(false);
	expect(overlapsSite(site, { ...site, path: "b.ts" })).toBe(false);
	expect(overlapsSite(site, { ...site, ruleId: "other" })).toBe(false);
});

it("lists every maintainer's dismissal with a recorded severity, in ID order, and nothing else", async () => {
	// `cleared` is dismissed at its second revision, whose sighting a later run then clears: the dismissal's own copy
	// of the sighting, at line 7, still gives its region. A root sighted again keeps the region it was dismissed at.
	const [one, two, live, legacy, cleared] = ["one", "two", "live", "legacy", "cleared"].map((snippet) =>
		lens({ snippet }),
	);
	const roots = [one!, two!].sort((a, b) => (a.id < b.id ? 1 : -1));
	await commit(async (tx) => {
		for (const each of [...roots, live!, legacy!, cleared!]) await upsertFinding(tx, root, each, "base..first");
		for (const each of roots) await dismissFinding(tx, root, each.id, dismissal, "base..first", "P2");
		await dismissFinding(tx, root, legacy!.id, dismissal, "base..first");
		await upsertFinding(tx, root, lens({ snippet: "cleared", startLine: 7 }), "base..second");
		// The higher of the two roots is sighted again at line 6, which leaves it dismissed.
		await upsertFinding(
			tx,
			root,
			lens({ snippet: roots[1]!.properties.evidence![0]!.snippet, startLine: 6 }),
			"base..third",
		);
		await dismissFinding(tx, root, cleared!.id, dismissal, "base..second", "P2");
		await clearSightings(tx, root, "base..second", [correctness]);
	});
	const state = (await harness.snapshot(FindingsDocument, root, context))!;
	const expected = [...roots, cleared!]
		.sort((a, b) => (a.id < b.id ? -1 : 1))
		.map((each) => ({
			id: each.id,
			ruleId: "fail-open",
			path: "a.ts",
			cause: "pre-existing",
			line: each === cleared ? 7 : 5,
			endLine: each === cleared ? 7 : 5,
			revision: each === cleared ? "base..second" : "base..first",
			dismissedAt: dismissal.at,
			dismissal: expect.stringMatching(/^[0-9a-f]{16}$/),
			severity: "P2",
			hash: state.items[each.id]!.lifecycle.dismissedTrigger!.hash,
			proof: [],
			claim: { id: each.id, failureScenario: "A cold run reads a cached kill.", evidence: each.properties.evidence },
		}));
	expect(state.items[cleared!.id]!.sightings["base..second"]).toBeUndefined();
	expect(Object.keys(state.items).slice(0, 2)).not.toEqual(roots.map((each) => each.id).sort());
	expect(dismissedRoots(state)).toStrictEqual(expected);
});

it("names a root's failure scenario and evidence only when it has them, and keeps the proof it was dismissed with", async () => {
	const proof = [{ file: "a.ts", hash: "1".repeat(64) }];
	const later = [{ file: "b.ts", hash: "2".repeat(64) }];
	const bare = Finding.create({
		rule: "guardrail/forbidden-paths",
		file: "a.ts",
		startLine: 1,
		discriminator: "path",
		severity: "P2",
		cause: "introduced",
		message: "Forbidden path.",
		source: { check: "guardrails" },
		explanation: { what: "What", whyHere: "Why", whatToDo: "Fix" },
	});
	const affected = (hunks: typeof proof) =>
		lens({
			snippet: "affected",
			startLine: 8,
			cause: "affected",
			evidence: [{ file: "a.ts", startLine: 5, role: "cause", revision: "head", proves: true, snippet: "x" }],
			trigger: { file: "a.ts", index: 0, snippet: "x", proof: hunks },
		});
	await commit(async (tx) => {
		await upsertFinding(tx, root, bare, "base..first");
		await dismissFinding(tx, root, bare.id, dismissal, "base..first", "P2");
		await upsertFinding(tx, root, affected(proof), "base..first", proof);
		await dismissFinding(tx, root, affected(proof).id, dismissal, "base..first", "P2");
		// A later sighting proved by one more hunk, which does not reopen the dismissal, widens the lifecycle's proof alone.
		await upsertFinding(tx, root, affected([...proof, ...later]), "base..second", [...proof, ...later]);
	});
	const state = (await harness.snapshot(FindingsDocument, root, context))!;
	expect(state.items[affected(proof).id]!.lifecycle.status).toBe("dismissed");
	const listed = Object.fromEntries(dismissedRoots(state).map((each) => [each.id, each]));
	expect(listed[bare.id]!.claim).toStrictEqual({ id: bare.id });
	expect(state.items[affected(proof).id]!.lifecycle.proof).toEqual([...proof, ...later]);
	expect(listed[affected(proof).id]!.proof).toEqual(proof);
});
