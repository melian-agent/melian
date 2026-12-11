import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	Changeset,
	defaultConfig,
	Lens,
	type MelianConfig,
	MemoryRecordStore,
	type PullRequest,
	type RecordEnvelope,
	type RecordJson,
	type ReviewProvider,
	type ReviewStatus,
	Revision,
	reviewPayloads,
	SharedRecord,
} from "@melian-agent/core";
import {
	CompareHarness,
	type Context,
	backgroundContext as context,
	createMemoryStorage,
	createReviewRegistry,
	DismissHarness,
	type Harness,
	openHarness,
	openPublishHarness,
	openSqliteStorage,
	publishReview,
	type Review,
	readVerdict,
	recordDismissal,
	recordWithdrawal,
	reviewChangeset,
	type Storage,
	type TaskId,
} from "@melian-agent/pipeline";
import {
	createFakeModels,
	type FakeModels,
	fauxAssistantMessage,
	fauxToolCall,
	scriptConversations,
} from "@melian-agent/pipeline/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AdjudicationTask, type AdjudicationTaskInput } from "../src/adjudication.ts";
import * as codeVersionModule from "../src/code-version.ts";
import { ComparisonDocument } from "../src/compare.ts";
import { configsFor } from "../src/configurations.ts";
import { FindingsDocument, type FindingsState } from "../src/findings.ts";
import { defineTask } from "../src/harness.ts";
import { ReviewIndex } from "../src/review-index.ts";
import { baseAndHead, gitIn, isolatedGitEnv, lines, writeFiles } from "./fixtures/repo.ts";
import { twoLensTiers } from "./fixtures/review-scenario.ts";

const correctness = "You are the correctness reviewer";
const contracts = "You are the contracts reviewer";

// Lines 7 and 8 change together, so they are one hunk: the finding sits on line 8, and its trigger holds both lines.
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

const unsafe = "\treturn user.manager.name + label;";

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

const deterministicRan = [
	{ name: "guardrails", status: "ran" },
	{ name: "static.biome", status: "ran" },
	{ name: "static.tsc", status: "ran" },
] as const;

const dismissal = {
	by: "Tal <tal@melian.invalid>",
	reason: "Every user here has a manager.",
	at: "2026-10-04T01:00:00Z",
};

let repo: string;
let dir: string;
let fake: FakeModels;
let config: MelianConfig;
let lenses: Lens[];
const opened: { close(ctx: typeof context): Promise<void> }[] = [];

beforeEach(async () => {
	for (const [key, value] of Object.entries(isolatedGitEnv)) vi.stubEnv(key, value);
	repo = baseAndHead(
		{ "src/user.ts": user("manager", '\treturn user.manager?.name ?? "none";') },
		{ "src/user.ts": user("boss", unsafe) },
	);
	dir = mkdtempSync(join(tmpdir(), "melian-dismiss-"));
	fake = createFakeModels({ models: [{ id: "orchestrator" }, { id: "heavy" }] });
	const heavy = fake.ref("heavy");
	config = {
		...defaultConfig,
		tiers: twoLensTiers,
		models: { heavy: { model: `${heavy.provider}/${heavy.modelId}` } },
	};
	lenses = await Lens.load(repo, { kind: "revision", commit: gitIn(repo, "rev-parse", "main") }, ["src/user.ts"]);
});

afterEach(async () => {
	for (const each of opened.splice(0)) await each.close(context);
	vi.unstubAllEnvs();
	rmSync(repo, { recursive: true, force: true });
	rmSync(dir, { recursive: true, force: true });
});

async function reviewHarness(storage: Storage): Promise<Harness> {
	const harness = await openHarness(storage, {
		models: fake.models,
		registry: createReviewRegistry(),
		settings: { retry: { enabled: false } },
	});
	opened.push(harness);
	await harness.root(context, { agent: { model: fake.ref("orchestrator") } });
	return harness;
}

const report = (args: Parameters<typeof fauxToolCall>[1]) =>
	fauxAssistantMessage(fauxToolCall("report_finding", args), { stopReason: "toolUse" });

// The lenses' replies for one review: correctness reports the null dereference, and contracts nothing or, with
// `merged`, the same line under a rule of its own, which adjudication merges into the dereference as one defect.
function scriptFinding(merged = false): void {
	const changedReturn = { ...nullDeref, rule: "changed-return", severity: "P2" };
	scriptConversations(fake, [
		{ match: correctness, replies: [report(nullDeref), fauxAssistantMessage("Done.")] },
		{ match: contracts, replies: [...(merged ? [report(changedReturn)] : []), fauxAssistantMessage("Done.")] },
	]);
}

// Reviews main...feature, as a range, or as pull request #7 under its base's policy, which only can be published.
async function reviewed(harness: Harness, asPullRequest = false): Promise<Review> {
	const changeset = await Changeset.resolve(repo, "main...feature");
	const { base, head } = changeset.revision;
	const pullRequest = {
		origin: {
			kind: "pull-request" as const,
			repository: { owner: "melian-agent", name: "example" },
			pullRequest: 7,
			base,
			head,
		},
		policy: { kind: "revision" as const, commit: base },
	};
	return reviewChangeset({
		harness,
		changeset,
		config,
		lenses,
		standards: [],
		models: fake.review,
		checks: [...deterministicRan],
		...(asPullRequest ? pullRequest : {}),
	});
}

async function adjudicationTask(harness: Harness): Promise<number | undefined> {
	const root = (await harness.root(context)).id;
	return (await harness.snapshot(ReviewIndex, root, context))?.reviews[Revision.key(await revision())]?.adjudication
		?.task;
}

async function revision() {
	return (await Changeset.resolve(repo, "main...feature")).revision;
}

async function dismiss(harness: Harness, id: string, with_ = dismissal) {
	return recordDismissal({ harness, revision: await revision(), id, dismissal: with_, repoRoot: repo });
}

// Pushes a commit onto `feature` that rewrites src/user.ts.
function push(label: string, body: string, extra: Record<string, string> = {}): void {
	writeFiles(repo, { "src/user.ts": user(label, body), ...extra });
	gitIn(repo, "add", "--all");
	gitIn(repo, "commit", "--quiet", "-m", "push");
}

// Publishes main...feature as pull request #7 from the storage at `path`, through a provider that records statuses.
async function publisher(path: string) {
	const { base, head } = await revision();
	const pullRequest: PullRequest = {
		repository: { owner: "melian-agent", name: "example" },
		number: 7,
		title: "t",
		url: "https://github.com/melian-agent/example/pull/7",
		state: "open",
		base: { ref: "main", sha: base },
		head: { ref: "feature", sha: head },
		fetch: { url: "https://github.com/melian-agent/example.git", headRef: "refs/pull/7/head" },
	};
	const statuses: ReviewStatus[] = [];
	const provider: ReviewProvider = {
		login: async () => undefined,
		permission: async () => undefined,
		name: "fake",
		findLedger: async () => undefined,
		writeLedger: async () => ({
			id: "ledger",
			url: "https://example.test/ledger",
			stamp: {
				version: 1,
				base,
				head,
				round: 1,
				verdict: "0".repeat(16),
				counts: { open: 0, blocking: 0, dismissed: 0 },
				lenses: [],
				plan: null,
				projection: "0".repeat(16),
			},
		}),
		pullRequest: async () => pullRequest,
		postReview: async () => ({ id: "201", threads: {} }),
		replyResolved: async () => undefined,
		isThreadOpen: async () => true,
		resolveThread: async () => false,
		setStatus: async (_, status) => {
			statuses.push(status);
		},
		getStatus: async () => undefined,
		findPublished: async () => ({ threads: {}, replies: {} }),
	};
	const changeset = await Changeset.resolve(repo, "main...feature");
	const publish = async () => {
		const publishing = await openPublishHarness(await openSqliteStorage(path), fake.review, provider);
		try {
			return await publishReview({
				trustedWriters: true,
				harness: publishing.harness,
				provider,
				changeset,
				pullRequest,
				base,
			});
		} finally {
			await publishing.close(context);
		}
	};
	return { publish, statuses };
}

// The real recordDismissal, killed after its commit: its context is cancelled where it would start the adjudication,
// which never runs in this process, as when the process dies there. Pi's waitForTask enables scheduling before it
// honours a cancelled context, so the wait rejects here without asking Pi, or the adjudication could finish before the
// harness closes.
async function dismissCutShort(harness: Harness, id: string, with_ = dismissal): Promise<void> {
	const controller = new AbortController();
	const killed: Context = {
		abortSignal: controller.signal,
		value: (key) => context.value(key),
		toString: () => "a dismiss killed after its commit",
	};
	const dying = new Proxy(harness, {
		get(target, name) {
			if (name === "resume") return () => controller.abort(new Error("killed"));
			if (name === "waitForTask") return () => Promise.reject(controller.signal.reason);
			const value = Reflect.get(target, name, target);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
	const recording = recordDismissal({
		harness: dying,
		revision: await revision(),
		id,
		dismissal: with_,
		repoRoot: repo,
		context: killed,
	});
	await expect(recording).rejects.toThrow();
}

describe("recording a dismissal", () => {
	describe("with a kind", () => {
		const entryAt = (commit: string, path: string) => {
			const [mode, , oid] = gitIn(repo, "ls-tree", commit, "--", path).split("\t")[0]!.split(" ");
			return { mode: mode!, oid: oid! };
		};

		async function shared(with_: typeof dismissal & { kind?: string; mitigatedBy?: string[] }) {
			const harness = await reviewHarness(createMemoryStorage());
			scriptFinding();
			const first = await reviewed(harness);
			const id = first.findings[0]!.properties.id;
			const store = new MemoryRecordStore({ payloads: reviewPayloads });
			const changeset = await Changeset.resolve(repo, "main...feature");
			const recorded = recordDismissal({
				harness,
				revision: changeset.revision,
				id,
				// A shared record holds a time as Melian stamps one, with milliseconds.
				dismissal: { ...with_, at: "2026-10-04T01:00:00.000Z" } as typeof dismissal,
				repoRoot: repo,
				records: { store, changeset: changeset.id },
			});
			return { recorded, store, changeset, harness, id };
		}

		it("shares a version 2 record holding the entries of the files its finding cites and those mitigating it", async () => {
			push("boss", unsafe, { "src/guard.ts": "export const guard = 1;\n" });
			const { recorded, store, changeset } = await shared({
				...dismissal,
				kind: "mitigated-elsewhere",
				mitigatedBy: ["src/guard.ts"],
			});
			await recorded;
			const { base, head } = changeset.revision;
			const [record] = await store.list(changeset.id);
			expect(record!.payload).toMatchObject({
				v: 2,
				kind: "mitigated-elsewhere",
				mitigatedBy: ["src/guard.ts"],
				cited: [{ path: "src/user.ts", base: entryAt(base, "src/user.ts"), head: entryAt(head, "src/user.ts") }],
				mitigating: [{ path: "src/guard.ts", base: null, head: entryAt(head, "src/guard.ts") }],
			});
		});

		it("shares a version 1 record for a dismissal with no kind", async () => {
			const { recorded, store, changeset } = await shared(dismissal);
			await recorded;
			const [record] = await store.list(changeset.id);
			expect((record!.payload as { v: number }).v).toBe(1);
		});

		it("refuses a mitigating file the head does not hold, or a directory, and records nothing", async () => {
			for (const path of ["src/missing.ts", "src"]) {
				const { recorded, store, changeset, harness, id } = await shared({
					...dismissal,
					kind: "mitigated-elsewhere",
					mitigatedBy: [path],
				});
				await expect(recorded).rejects.toMatchObject({
					code: "invalidDismissal",
					message: `the head holds no file at ${path}, which the dismissal names`,
				});
				expect(await store.list(changeset.id)).toEqual([]);
				const root = (await harness.root(context)).id;
				const state = await harness.snapshot(FindingsDocument, root, context);
				expect(state!.items[id]!.lifecycle.status).not.toBe("dismissed");
			}
		});
	});

	it("keeps a code finding verified when returning to an earlier dismissed revision", async () => {
		const harness = await reviewHarness(createMemoryStorage());
		scriptFinding();
		const first = await reviewed(harness);
		const a = gitIn(repo, "rev-parse", "HEAD");
		expect(first.verdict.reviewStatus().state).toBe("failure");
		expect(first.findings[0]!.properties.verification?.verdict).toBe("confirmed");
		push("other-content", unsafe);
		scriptFinding();
		const second = await reviewed(harness);
		const id = second.findings[0]!.id;
		expect(id).toBe(first.findings[0]!.id);
		expect((await dismiss(harness, id)).verdict.reviewStatus().state).toBe("success");
		const calls = fake.provider.state.callCount;
		gitIn(repo, "update-ref", "refs/heads/feature", a);
		const again = await reviewed(harness);
		expect(again.verdict.reviewStatus().state).toBe("failure");
		expect(again.findings[0]!.properties.verification?.verdict).toBe("confirmed");
		expect(fake.provider.state.callCount).toBe(calls);
	});

	it("counts a dismissed finding out of later reviews without more model calls", async () => {
		const harness = await reviewHarness(createMemoryStorage());
		scriptFinding();
		const first = await reviewed(harness);
		expect(first.verdict).toMatchObject({ status: "findings", blocking: true });
		const [finding] = first.findings;

		const recorded = await dismiss(harness, finding!.properties.id);

		expect(recorded.verdict).toMatchObject({ status: "passed", blocking: false });
		expect(recorded.verdict.findings.block).toEqual([]);
		expect(recorded.replaced).toBeUndefined();
		expect(recorded.finding.properties).toMatchObject({ id: finding!.properties.id, status: "dismissed", dismissal });
		const root = (await harness.root(context)).id;
		const key = Revision.key(await revision());
		expect(await readVerdict(harness, root, key, context)).toEqual(recorded.verdict);
		const task = (await harness.snapshot(ReviewIndex, root, context))?.reviews[key]?.adjudication?.task;
		const calls = fake.provider.state.callCount;

		const again = await reviewed(harness);

		expect(again.verdict.toJSON()).toEqual({
			...recorded.verdict.toJSON(),
			ran: recorded.verdict.ran?.filter((check) => check.name !== "verifier"),
		});
		expect(fake.provider.state.callCount).toBe(calls);
		const updated = (await harness.snapshot(ReviewIndex, root, context))?.reviews[key]?.adjudication?.task;
		expect(updated).not.toBe(task);
		expect((await reviewed(harness)).verdict).toEqual(again.verdict);
		expect((await harness.snapshot(ReviewIndex, root, context))?.reviews[key]?.adjudication?.task).toBe(updated);
		expect(fake.provider.state.callCount).toBe(calls);
	});

	it("replaces the reason of a finding dismissed again, keeping the first in its history", async () => {
		const harness = await reviewHarness(createMemoryStorage());
		scriptFinding();
		const id = (await reviewed(harness)).findings[0]!.properties.id;
		await dismiss(harness, id);
		const later = {
			by: "Ana <ana@melian.invalid>",
			reason: "The caller checks it first.",
			at: "2026-10-04T02:00:00Z",
		};

		const recorded = await dismiss(harness, id, later);

		expect(recorded.replaced).toEqual(dismissal);
		expect(recorded.finding.properties.dismissal).toEqual(later);
		expect(recorded.finding.properties.pastDismissals).toEqual([{ ...dismissal, replacedAt: later.at }]);
		expect(recorded.verdict.status).toBe("passed");
	});

	it("keeps a dismissal across a new head whose trigger is unchanged", async () => {
		const harness = await reviewHarness(createMemoryStorage());
		scriptFinding();
		await dismiss(harness, (await reviewed(harness)).findings[0]!.properties.id);
		push("boss", unsafe, { "src/other.ts": "export const other = 1;\n" });
		scriptFinding();

		const { verdict } = await reviewed(harness);

		expect(verdict).toMatchObject({ status: "passed", blocking: false });
		expect(verdict.dismissed.map((each) => each.properties.dismissal)).toEqual([dismissal]);
	});

	it("reopens a finding whose trigger changed materially, keeping the dismissal in its history", async () => {
		const harness = await reviewHarness(createMemoryStorage());
		scriptFinding();
		const id = (await reviewed(harness)).findings[0]!.properties.id;
		await dismiss(harness, id);
		push("chief", unsafe);
		scriptFinding();
		const head = (await revision()).head;

		const { verdict } = await reviewed(harness);

		expect(verdict).toMatchObject({ status: "findings", blocking: true, dismissed: [] });
		const [reopened] = verdict.findings.block;
		expect(reopened!.properties).toMatchObject({ id, status: "new" });
		expect(reopened!.properties.dismissal).toBeUndefined();
		expect(reopened!.properties.pastDismissals).toEqual([
			{ ...dismissal, reopenedRevision: Revision.key({ base: (await revision()).base, head }) },
		]);
	});

	it("reopens a finding outside the diff when the hunk that caused it changes past its stored snippet", async () => {
		rmSync(repo, { recursive: true, force: true });
		const org = lines(
			'import { managerName, type User } from "./user";',
			"",
			'export const describe = (user: User) => user.name + " reports to " + managerName(user);',
		);
		// Forty lines of 80 characters after the dereference keep the hunk's added code past the 2 KiB snippet cap.
		const padding = (last: string) => [
			...Array.from({ length: 39 }, (_, at) => `\t// ${String(at).padStart(2, "0")} ${"x".repeat(72)}`),
			`\t// ${last}`,
		];
		repo = baseAndHead(
			{ "src/user.ts": user("manager", '\treturn user.manager?.name ?? "none";'), "src/org.ts": org },
			{ "src/user.ts": user("boss", [unsafe, ...padding("first")].join("\n")) },
		);
		lenses = await Lens.load(repo, { kind: "revision", commit: gitIn(repo, "rev-parse", "main") }, ["src/user.ts"]);
		const caller = {
			...nullDeref,
			file: "src/org.ts",
			line: 3,
			failureScenario: 'describe({ name: "Ada" }) throws, since managerName now reads name of an absent manager.',
			evidence: [
				{ file: "src/user.ts", line: 8, role: "cause" },
				{ file: "src/org.ts", line: 3, role: "context" },
			],
		};
		const script = () =>
			scriptConversations(fake, [
				{ match: correctness, replies: [report(caller), fauxAssistantMessage("Done.")] },
				{ match: contracts, replies: [fauxAssistantMessage("Done.")] },
			]);
		const harness = await reviewHarness(createMemoryStorage());
		script();
		const [first] = (await reviewed(harness)).findings;
		expect(first!.properties).toMatchObject({ path: "src/org.ts", cause: "affected" });
		expect(first!.properties.trigger).toMatchObject({ file: "src/user.ts", index: 0 });
		await dismiss(harness, first!.properties.id);
		push("boss", [unsafe, ...padding("second")].join("\n"));
		script();

		const { verdict } = await reviewed(harness);

		const [reopened] = verdict.findings.block;
		expect(reopened!.properties).toMatchObject({ id: first!.properties.id, status: "new", cause: "affected" });
		expect(reopened!.properties.trigger!.snippet).toBe(first!.properties.trigger!.snippet);
		expect(reopened!.properties.trigger!.proof).not.toEqual(first!.properties.trigger!.proof);
		expect(reopened!.properties.pastDismissals).toEqual([
			{ ...dismissal, reopenedRevision: Revision.key(await revision()) },
		]);
	});

	describe("an affected finding whose evidence proves two hunks", () => {
		const team = (size: string) => lines(`export const teamSize = ${size};`, "");
		const causes = {
			user: { file: "src/user.ts", line: 8, role: "cause" },
			team: { file: "src/team.ts", line: 1, role: "cause" },
		};
		// Scripts the correctness lens to report the caller in src/org.ts, citing `cited` as its causes in that order.
		const cite = (...cited: (keyof typeof causes)[]) => {
			const caller = {
				...nullDeref,
				file: "src/org.ts",
				line: 3,
				failureScenario: 'describe({ name: "Ada" }) throws, since managerName now reads name of an absent manager.',
				evidence: [...cited.map((each) => causes[each]), { file: "src/org.ts", line: 3, role: "context" }],
			};
			scriptConversations(fake, [
				{ match: correctness, replies: [report(caller), fauxAssistantMessage("Done.")] },
				{ match: contracts, replies: [fauxAssistantMessage("Done.")] },
			]);
		};
		const twoCauses = (order: "user first" | "team first") =>
			order === "user first" ? cite("user", "team") : cite("team", "user");
		const storedProof = async (harness: Harness, id: string) => {
			const root = (await harness.root(context)).id;
			return (await harness.snapshot(FindingsDocument, root, context))?.items[id]?.lifecycle.proof;
		};
		// Reviews the caller citing src/user.ts alone, dismisses it, then pushes an unrelated file and reviews it citing
		// both causes. Returns the finding as first reviewed.
		const dismissThenCiteBoth = async (harness: Harness) => {
			cite("user");
			const [first] = (await reviewed(harness)).findings;
			await dismiss(harness, first!.properties.id);
			push("boss", unsafe, { "src/other.ts": "export const other = 1;\n" });
			cite("user", "team");
			return { first: first!, widened: await reviewed(harness) };
		};

		beforeEach(async () => {
			rmSync(repo, { recursive: true, force: true });
			repo = baseAndHead(
				{
					"src/user.ts": user("manager", '\treturn user.manager?.name ?? "none";'),
					"src/team.ts": team("4"),
					"src/org.ts": lines(
						'import { managerName, type User } from "./user";',
						"",
						'export const describe = (user: User) => user.name + " reports to " + managerName(user);',
					),
				},
				{ "src/user.ts": user("boss", unsafe), "src/team.ts": team("5") },
			);
			lenses = await Lens.load(repo, { kind: "revision", commit: gitIn(repo, "rev-parse", "main") }, [
				"src/user.ts",
			]);
		});

		it("keeps its dismissal when the lens lists the same causes in the other order", async () => {
			const harness = await reviewHarness(createMemoryStorage());
			twoCauses("user first");
			const [first] = (await reviewed(harness)).findings;
			expect(first!.properties).toMatchObject({ path: "src/org.ts", cause: "affected" });
			await dismiss(harness, first!.properties.id);
			push("boss", unsafe, { "src/other.ts": "export const other = 1;\n" });
			twoCauses("team first");

			const { verdict } = await reviewed(harness);

			expect(verdict).toMatchObject({ status: "passed", blocking: false });
			const [kept] = verdict.dismissed;
			expect(kept!.properties).toMatchObject({ id: first!.properties.id, dismissal });
			expect(kept!.properties.trigger).toEqual(first!.properties.trigger);
			expect(kept!.properties.trigger).toMatchObject({ file: "src/team.ts", index: 0 });
		});

		it("keeps its dismissal when a later review cites a second cause on unchanged hunks, adding it to the proof", async () => {
			const harness = await reviewHarness(createMemoryStorage());

			const { first, widened } = await dismissThenCiteBoth(harness);

			expect(widened.verdict).toMatchObject({ status: "passed", blocking: false });
			const [kept] = widened.verdict.dismissed;
			expect(kept!.properties).toMatchObject({ id: first.properties.id, dismissal });
			expect(first.properties).toMatchObject({ path: "src/org.ts", cause: "affected" });
			expect(first.properties.trigger!.proof).toEqual([{ file: "src/user.ts", hash: expect.any(String) }]);
			expect(await storedProof(harness, first.properties.id)).toEqual([
				{ file: "src/team.ts", hash: expect.any(String) },
				first.properties.trigger!.proof![0],
			]);
		});

		it.each([
			{ changed: "src/user.ts", cited: "team" as const, change: () => push("chief", unsafe) },
			{
				changed: "src/team.ts",
				cited: "user" as const,
				change: () => push("boss", unsafe, { "src/team.ts": team("6") }),
			},
		])(
			"reopens when $changed, a hunk of its widened proof, changes, though the lens cites only the other",
			async ({ cited, change }) => {
				const harness = await reviewHarness(createMemoryStorage());
				const { first } = await dismissThenCiteBoth(harness);
				change();
				cite(cited);

				const { verdict } = await reviewed(harness);

				const [reopened] = verdict.findings.block;
				expect(reopened!.properties).toMatchObject({ id: first.properties.id, status: "new", cause: "affected" });
				expect(reopened!.properties.pastDismissals).toEqual([
					{ ...dismissal, reopenedRevision: Revision.key(await revision()) },
				]);
				expect(await storedProof(harness, first.properties.id)).toEqual(reopened!.properties.trigger!.proof);
			},
		);

		it("reopens when the hunk it lists second changes", async () => {
			const harness = await reviewHarness(createMemoryStorage());
			twoCauses("user first");
			const [first] = (await reviewed(harness)).findings;
			await dismiss(harness, first!.properties.id);
			push("boss", unsafe, { "src/team.ts": team("6") });
			twoCauses("user first");

			const { verdict } = await reviewed(harness);

			const [reopened] = verdict.findings.block;
			expect(reopened!.properties).toMatchObject({ id: first!.properties.id, status: "new", cause: "affected" });
			expect(reopened!.properties.trigger!.proof).not.toEqual(first!.properties.trigger!.proof);
			expect(reopened!.properties.pastDismissals).toEqual([
				{ ...dismissal, reopenedRevision: Revision.key(await revision()) },
			]);
		});
	});

	it("dismisses every report adjudication merged into the finding, so the defect leaves the verdict whole", async () => {
		const harness = await reviewHarness(createMemoryStorage());
		scriptFinding(true);
		const { verdict: before } = await reviewed(harness);
		const [shown] = before.findings.block;
		const others = shown!.properties.alsoReportedAs!.map((other) => other.id);
		expect(others).toHaveLength(1);

		const recorded = await dismiss(harness, shown!.properties.id);

		expect(recorded.also).toEqual([
			expect.objectContaining({ id: others[0], ruleId: "changed-return", check: "lens.contracts" }),
		]);
		expect(recorded.verdict).toMatchObject({ status: "passed", blocking: false });
		expect(recorded.verdict.dismissed.map((each) => each.properties.id)).toEqual([shown!.properties.id]);
		expect(recorded.verdict.dismissed[0]!.properties.alsoReportedAs!.map((other) => other.id)).toEqual(others);
	});

	it("dismisses only the report the ID names when asked, leaving the report merged with it live", async () => {
		const harness = await reviewHarness(createMemoryStorage());
		scriptFinding(true);
		const [shown] = (await reviewed(harness)).verdict.findings.block;
		const member = shown!.properties.alsoReportedAs![0]!.id;

		const recorded = await recordDismissal({
			harness,
			revision: await revision(),
			id: shown!.properties.id,
			dismissal,
			only: true,
			repoRoot: repo,
		});

		expect(recorded.also).toEqual([]);
		expect(recorded.finding.properties).toMatchObject({ id: shown!.properties.id, status: "dismissed" });
		const live = Object.values(recorded.verdict.findings).flat();
		expect(live.map((each) => each.properties.id)).toEqual([member]);
		expect(live[0]!.properties.alsoReportedAs).toEqual([
			expect.objectContaining({ id: shown!.properties.id, dismissed: true }),
		]);
	});

	// The dismissal reads the files a sighting cites before its commit; a review that sights the finding in that gap
	// cites files it never read, as a snapshot taken before any sighting stands for here.
	it("records nothing when a review sights the finding after the dismissal read the files it cites", async () => {
		const harness = await reviewHarness(createMemoryStorage());
		scriptFinding();
		const [shown] = (await reviewed(harness)).verdict.findings.block;
		const id = shown!.properties.id;
		const typed = { ...dismissal, kind: "false-positive" as const };
		const early = new Proxy(harness, {
			get(target, property) {
				if (property === "snapshot")
					return async (token: unknown, ...rest: unknown[]) => {
						const state = await (target.snapshot as (...args: unknown[]) => Promise<unknown>)(token, ...rest);
						if (token !== FindingsDocument) return state;
						const { items } = state as FindingsState;
						const unsighted = Object.entries(items).map(([each, record]) => [each, { ...record, sightings: {} }]);
						return { ...(state as FindingsState), items: Object.fromEntries(unsighted) };
					};
				const value = Reflect.get(target, property);
				return typeof value === "function" ? value.bind(target) : value;
			},
		});

		await expect(
			recordDismissal({ harness: early, revision: await revision(), id, dismissal: typed, repoRoot: repo }),
		).rejects.toMatchObject({ code: "reviewChanged" });
		const root = (await harness.root(context)).id;
		expect((await harness.snapshot(FindingsDocument, root, context))!.items[id]!.lifecycle.status).toBe("new");

		const recorded = await recordDismissal({
			harness,
			revision: await revision(),
			id,
			dismissal: typed,
			repoRoot: repo,
		});
		expect(recorded.finding.properties.status).toBe("dismissed");
	});

	it.each([
		{ name: "the defect whole, by the speaker's ID", only: false },
		{ name: "a member alone", only: true },
	])("records the severity the verdict showed for each report, dismissing $name", async ({ only }) => {
		const harness = await reviewHarness(createMemoryStorage());
		scriptFinding(true);
		const [shown] = (await reviewed(harness)).verdict.findings.block;
		const member = shown!.properties.alsoReportedAs![0]!;
		expect([shown!.properties.severity, member.severity]).toEqual(["P1", "P2"]);
		const id = only ? member.id : shown!.properties.id;

		await recordDismissal({ harness, revision: await revision(), id, dismissal, only, repoRoot: repo });

		const root = (await harness.root(context)).id;
		const severities = Object.entries((await harness.snapshot(FindingsDocument, root, context))!.items)
			.filter(([, record]) => record.lifecycle.status === "dismissed")
			.map(([each, record]) => [each, record.lifecycle.dismissedSeverity]);
		expect(Object.fromEntries(severities)).toEqual({
			[member.id]: "P2",
			...(only ? {} : { [shown!.properties.id]: "P1" }),
		});
	});

	// Step 27: a member's thread can stay open after a later push merges it, so its ID must not reach the speaker.
	it("dismisses a merged report alone when its own ID names it, leaving the finding it merged into live", async () => {
		const harness = await reviewHarness(createMemoryStorage());
		scriptFinding(true);
		const [shown] = (await reviewed(harness)).verdict.findings.block;
		const member = shown!.properties.alsoReportedAs![0]!.id;

		const recorded = await dismiss(harness, member);

		expect(recorded.also).toEqual([]);
		expect(recorded.finding.properties).toMatchObject({ id: member, status: "dismissed" });
		const live = Object.values(recorded.verdict.findings).flat();
		expect(live.map((each) => each.properties.id)).toEqual([shown!.properties.id]);
	});

	// The round's abb7ee15: dismissal must read a report's site where grouping read it, through the lenses' winner.
	it("dismisses a snippet member of a cut snippet with its speaker, though another sighting cites wider lines", async () => {
		const long = `export const table = [${Array.from({ length: 300 }, (_, index) => `"cell${index}"`).join(", ")}];`;
		push("boss", unsafe, { "src/long.ts": lines("// a", "// b", "// c", "// d", "", long, "", "// h") });
		lenses = await Lens.load(repo, { kind: "revision", commit: gitIn(repo, "rev-parse", "main") }, ["src/long.ts"]);
		config = { ...config, tiers: { ...config.tiers, full: [...config.tiers.full!, "lens.trust-boundary"] } };
		const at = (line: number, endLine: number, rule: string, severity: string) => ({
			...nullDeref,
			file: "src/long.ts",
			line,
			endLine,
			rule,
			severity,
			evidence: [{ file: "src/long.ts", line, endLine, role: "cause" }],
		});
		scriptConversations(fake, [
			{
				match: correctness,
				replies: [report(at(5, 7, "melian/injection-attempt", "P2")), fauxAssistantMessage("Done.")],
			},
			{
				match: contracts,
				replies: [report(at(6, 6, "melian/injection-attempt", "P1")), fauxAssistantMessage("Done.")],
			},
			{
				match: "You are the trust-boundary reviewer",
				replies: [report(at(6, 6, "head-controls-judge", "P2")), fauxAssistantMessage("Done.")],
			},
		]);
		const harness = await reviewHarness(createMemoryStorage());
		const { verdict } = await reviewed(harness);
		const [shown, ...rest] = verdict.attention();
		expect(rest).toEqual([]);
		const [member] = shown!.properties.alsoReportedAs!;
		expect(member).toMatchObject({ ruleId: "head-controls-judge" });

		const recorded = await dismiss(harness, shown!.properties.id);

		expect(recorded.also.map((other) => other.id)).toEqual([member!.id]);
		expect(recorded.live).toEqual([]);
		expect(recorded.verdict.attention()).toEqual([]);
	});

	// The round's c8574ff9: a sighting outside the review's producers, such as a quick run its escalation restated, must
	// not decide which members a dismissal reaches.
	it("reads sites from the review's producers only, so a member joined through the hunk stays live", async () => {
		const long = `export const table = [${Array.from({ length: 300 }, (_, index) => `"cell${index}"`).join(", ")}];`;
		push("boss", unsafe, { "src/long.ts": lines("// a", "// b", "// c", "// d", "", long, "", "// h") });
		lenses = await Lens.load(repo, { kind: "revision", commit: gitIn(repo, "rev-parse", "main") }, ["src/long.ts"]);
		config = { ...config, ruleAliases: { "changed-return": ["null-dereference"] } };
		const at = (line: number, endLine: number, rule: string) => ({
			...nullDeref,
			file: "src/long.ts",
			line,
			endLine,
			rule,
			evidence: [{ file: "src/long.ts", line, endLine, role: "cause" }],
		});
		// The cut snippets are alike, so their sites differ by lines alone, and only the hunk pass merges them.
		scriptConversations(fake, [
			{ match: correctness, replies: [report(at(6, 7, "null-dereference")), fauxAssistantMessage("Done.")] },
			{ match: contracts, replies: [report(at(6, 6, "changed-return")), fauxAssistantMessage("Done.")] },
		]);
		const harness = await reviewHarness(createMemoryStorage());
		const [shown] = (await reviewed(harness)).verdict.findings.block;
		expect(shown).toMatchObject({ ruleId: "changed-return" });
		const [member] = shown!.properties.alsoReportedAs!;
		// A sighting of the speaker's ID by a producer the review did not select, on the member's lines.
		const key = Revision.key(await revision());
		const root = await harness.root(context);
		await root.commit(async (tx) => {
			const { items } = await tx.doc(FindingsDocument, root.id);
			const sightings = items[shown!.properties.id]!.sightings[key]!;
			const [own] = Object.values(sightings);
			const memberSighting = Object.values(items[member!.id]!.sightings[key]!)[0]!;
			sightings["lens.contracts@stale"] = {
				...own!,
				locations: JSON.parse(JSON.stringify(memberSighting.locations)),
				// More severe than the selected sighting, so it would win the ID if it counted.
				properties: { ...own!.properties, severity: "P0", source: { check: "lens.contracts", version: "stale" } },
			};
		}, context);

		const recorded = await dismiss(harness, shown!.properties.id);

		expect(recorded.live.map((other) => other.id)).toEqual([member!.id]);
		expect(recorded.verdict).toMatchObject({ blocking: true });
	});

	describe("two lens reports one hunk caused, with different snippets", () => {
		// Correctness reports line 8; contracts reports lines 7-8, the whole hunk, so the two share no snippet.
		function scriptHunkPair(severity = "P2"): void {
			const changedReturn = { ...nullDeref, line: 7, endLine: 8, rule: "changed-return", severity };
			scriptConversations(fake, [
				{ match: correctness, replies: [report(nullDeref), fauxAssistantMessage("Done.")] },
				{ match: contracts, replies: [report(changedReturn), fauxAssistantMessage("Done.")] },
			]);
		}

		// Rewrites the review's indexed adjudication input as a build before step 27 stored it: with no `files`.
		async function asIndexedBeforeTheStep(harness: Harness): Promise<AdjudicationTaskInput> {
			const root = await harness.root(context);
			return await root.commit(async (tx) => {
				const known = (await tx.doc(ReviewIndex, root.id)).reviews[Revision.key(await revision())]!.adjudication!;
				const { files, ...older } = JSON.parse(known.input) as AdjudicationTaskInput;
				expect(files).toEqual([expect.objectContaining({ path: "src/user.ts" })]);
				known.input = JSON.stringify(older);
				return older;
			}, context);
		}

		// The version 1 definition as it stores a task: its name, its version, and its first checkpoint. Indexes a pending
		// task of it over `older`, as a build before the step left a review it had not decided yet.
		async function storedByVersionOne(harness: Harness, older: AdjudicationTaskInput) {
			const versionOne = defineTask<AdjudicationTaskInput, { phase: "adjudicate" }, string>({
				name: AdjudicationTask.definition.name,
				version: 1,
				initial: () => ({ phase: "adjudicate" }),
				phases: { adjudicate: async () => {} },
				abort: async () => {},
			});
			const root = await harness.root(context);
			return await root.commit(async (tx) => {
				const created = await tx.createTask(versionOne, older, { ownership: { kind: "conversation" } });
				const index = await tx.doc(ReviewIndex, root.id);
				const key = Revision.key(await revision());
				index.reviews[key] = {
					...index.reviews[key]!,
					adjudication: { task: created, input: JSON.stringify(older) },
				};
				return created;
			}, context);
		}

		// The review of record's F1: the speaker's ID dismisses its snippet group, and a hunk member stays live.
		it("keeps the status failed when dismissing a speaker leaves a P2 hunk member live", async () => {
			const harness = await reviewHarness(createMemoryStorage());
			scriptHunkPair("P2");
			const before = (await reviewed(harness)).verdict.findings.block[0]!;
			const member = before.properties.alsoReportedAs![0]!;
			const recorded = await dismiss(harness, before.id);
			expect(recorded.verdict.blocking).toBe(false);
			expect(recorded.verdict.findings.acknowledge.map((finding) => finding.id)).toEqual([member.id]);
			expect(recorded.verdict.reviewStatus()).toEqual({
				state: "failure",
				description: "1 finding, 0 blocking, 1 unresolved acknowledgement",
			});
		});

		it("leaves a report merged only through the hunk live when the speaker is dismissed, so the verdict still blocks", async () => {
			const harness = await reviewHarness(createMemoryStorage());
			scriptHunkPair("P1");
			const { verdict: before } = await reviewed(harness);
			const [shown] = before.findings.block;
			const [member] = shown!.properties.alsoReportedAs!;

			const recorded = await dismiss(harness, shown!.properties.id);

			expect(recorded.also).toEqual([]);
			expect(recorded.live).toEqual([expect.objectContaining({ id: member!.id })]);
			expect(recorded.verdict).toMatchObject({ status: "findings", blocking: true });
			expect(recorded.verdict.findings.block.map((each) => each.properties.id)).toEqual([member!.id]);
		});

		it.each(["deleted", "emptied"] as const)(
			"leaves live a member whose record the findings document %s, and names no dismissal it replaced",
			async (gone) => {
				const harness = await reviewHarness(createMemoryStorage());
				scriptHunkPair("P1");
				const [shown] = (await reviewed(harness)).verdict.findings.block;
				const [member] = shown!.properties.alsoReportedAs!;
				// As after a rerun that cleared the member's sightings before the verdict was decided again.
				const key = Revision.key(await revision());
				const root = await harness.root(context);
				await root.commit(async (tx) => {
					const { items } = await tx.doc(FindingsDocument, root.id);
					if (gone === "deleted") delete items[member!.id];
					else items[member!.id]!.sightings[key] = {};
				}, context);

				const recorded = await dismiss(harness, shown!.properties.id);

				expect(recorded.live.map((other) => other.id)).toEqual([member!.id]);
				expect(Object.hasOwn(recorded, "replaced")).toBe(false);
			},
		);

		it("merges them into one defect", async () => {
			const harness = await reviewHarness(createMemoryStorage());
			scriptHunkPair();
			const { verdict } = await reviewed(harness);
			expect(verdict.findings.block).toHaveLength(1);
			expect(verdict.findings.block[0]!.properties.alsoReportedAs).toEqual([
				expect.objectContaining({ ruleId: "changed-return" }),
			]);
		});

		it("asks the models as often as for a pair that shares a snippet, so the verifier judges one candidate", async () => {
			const calls = async (script: () => void) => {
				const harness = await reviewHarness(createMemoryStorage());
				script();
				const before = fake.provider.state.callCount;
				await reviewed(harness);
				return fake.provider.state.callCount - before;
			};
			expect(await calls(scriptHunkPair)).toBe(await calls(() => scriptFinding(true)));
		});

		// The review of record's F6: a verdict and an input as version 1 wrote them, side by side.
		it("decides a dismissal by snippet when the revision was decided before the step", async () => {
			const harness = await reviewHarness(createMemoryStorage());
			scriptHunkPair();
			await reviewed(harness);
			const task = await storedByVersionOne(harness, await asIndexedBeforeTheStep(harness));
			harness.resume();
			await harness.waitForTask(task as unknown as TaskId<string>, context);
			const decided = await readVerdict(
				harness,
				(await harness.root(context)).id,
				Revision.key(await revision()),
				context,
			);
			const [shown] = decided!.findings.block;
			expect(shown!.properties.alsoReportedAs).toBeUndefined();
			expect(decided!.findings.acknowledge).toHaveLength(1);

			const recorded = await dismiss(harness, shown!.properties.id);

			expect(recorded.verdict.dismissed.map((each) => each.properties.id)).toEqual([shown!.properties.id]);
			expect(recorded.verdict.findings.acknowledge).toHaveLength(1);
			expect(recorded.verdict.findings.acknowledge[0]!.properties.alsoReportedAs).toBeUndefined();
		});

		it("runs a version 1 adjudication task stored before the upgrade, deciding by snippet", async () => {
			const path = join(dir, "changeset.sqlite");
			const first = await reviewHarness(await openSqliteStorage(path));
			scriptHunkPair();
			await reviewed(first);
			const task = await storedByVersionOne(first, await asIndexedBeforeTheStep(first));
			await first.close(context);

			const reopened = await reviewHarness(await openSqliteStorage(path));
			reopened.resume();
			const { outcome } = (await reopened.waitForTask(task as unknown as TaskId<string>, context)).state;

			expect(outcome).toEqual({ status: "completed", result: "recorded" });
			const verdict = await readVerdict(
				reopened,
				(await reopened.root(context)).id,
				Revision.key(await revision()),
				context,
			);
			expect(verdict!.findings.block).toHaveLength(1);
			expect(verdict!.findings.acknowledge).toHaveLength(1);
		});
	});

	it("dismisses again only the report an ID names, never a live finding that lists it as dismissed context", async () => {
		const harness = await reviewHarness(createMemoryStorage());
		const changedReturn = { ...nullDeref, rule: "changed-return", severity: "P2" };
		scriptConversations(fake, [
			{ match: correctness, replies: [fauxAssistantMessage("Done.")] },
			{ match: contracts, replies: [report(changedReturn), fauxAssistantMessage("Done.")] },
		]);
		const old = (await reviewed(harness)).findings[0]!.properties.id;
		await dismiss(harness, old);
		push("boss", unsafe, { "src/other.ts": "export const other = 1;\n" });
		scriptFinding(true);
		const { verdict: before } = await reviewed(harness);
		const [live] = before.findings.block;
		expect(live).toMatchObject({ ruleId: "null-dereference", properties: { severity: "P1", status: "new" } });
		expect(live!.properties.alsoReportedAs!.map((other) => other.id)).toEqual([old]);
		const later = { ...dismissal, reason: "Contracts never promised a manager.", at: "2026-10-04T02:00:00Z" };

		const recorded = await dismiss(harness, old, later);

		expect(recorded.finding.properties).toMatchObject({ id: old, dismissal: later });
		expect(recorded.also).toEqual([]);
		expect(recorded.verdict).toMatchObject({ status: "findings", blocking: true });
		expect(recorded.verdict.findings.block.map((each) => each.properties.id)).toEqual([live!.properties.id]);
		expect(recorded.verdict.dismissed.map((each) => each.properties.id)).toEqual([old]);
	});

	it("waits for its own adjudication when the same dismissal is recorded again, adding no history", async () => {
		const harness = await reviewHarness(createMemoryStorage());
		scriptFinding();
		const id = (await reviewed(harness)).findings[0]!.properties.id;
		const first = await dismiss(harness, id);
		const task = await adjudicationTask(harness);

		const again = await dismiss(harness, id);

		expect(again.replaced).toBeUndefined();
		expect(again.finding.properties.pastDismissals).toBeUndefined();
		expect(again.verdict).toEqual(first.verdict);
		expect(await adjudicationTask(harness)).toBe(task);
	});

	it("adjudicates the same dismissal again when its earlier adjudication was aborted", async () => {
		const path = join(dir, "changeset.sqlite");
		const first = await reviewHarness(await openSqliteStorage(path));
		scriptFinding();
		const id = (await reviewed(first)).findings[0]!.properties.id;
		await dismissCutShort(first, id);
		await first.close(context);
		// Nothing resumes the reopened harness's scheduler before the abort, so the pending adjudication never runs.
		const harness = await reviewHarness(await openSqliteStorage(path));
		const aborted = (await adjudicationTask(harness))!;
		await harness.abortTask(aborted as TaskId, context);
		expect((await harness.waitForTask(aborted as TaskId, context)).state.outcome.status).toBe("aborted");
		await dismiss(harness, id);
		expect(await adjudicationTask(harness)).not.toBe(aborted);
	});

	it("adjudicates the same dismissal again on an install Melian cannot identify, though its key is the same", async () => {
		const harness = await reviewHarness(createMemoryStorage());
		scriptFinding();
		const id = (await reviewed(harness)).findings[0]!.properties.id;
		await dismiss(harness, id);
		const task = await adjudicationTask(harness);
		const { digest } = codeVersionModule.melianInstall();
		const unidentified = vi.spyOn(codeVersionModule, "melianInstall").mockReturnValue({
			digest,
			identified: false,
			outside: ["node_modules/yaml"],
			entries: [],
		} as never);
		try {
			await dismiss(harness, id);
			expect(await adjudicationTask(harness)).not.toBe(task);
		} finally {
			unidentified.mockRestore();
		}
	});

	it("adjudicates the same dismissal again on an install Melian identifies, after one on an install it cannot", async () => {
		const harness = await reviewHarness(createMemoryStorage());
		scriptFinding();
		const id = (await reviewed(harness)).findings[0]!.properties.id;
		const { digest } = codeVersionModule.melianInstall();
		const install = (identified: boolean) =>
			vi.spyOn(codeVersionModule, "melianInstall").mockReturnValue({
				digest,
				identified,
				outside: identified ? [] : ["node_modules/yaml"],
				entries: [],
			} as never);
		try {
			install(false);
			await dismiss(harness, id);
			const task = await adjudicationTask(harness);
			install(true);
			await dismiss(harness, id);
			expect(await adjudicationTask(harness)).not.toBe(task);
		} finally {
			vi.restoreAllMocks();
		}
	});

	it("refuses comparison writes after a cut-short dismissal until its adjudication records", async () => {
		const path = join(dir, "changeset.sqlite");
		const first = await reviewHarness(await openSqliteStorage(path));
		scriptFinding();
		const id = (await reviewed(first)).findings[0]!.properties.id;
		await first.close(context);
		const killed = await DismissHarness.open(await openSqliteStorage(path), fake.review);
		opened.push(killed);
		await dismissCutShort(killed.harness, id);
		const pending = await adjudicationTask(killed.harness);
		await killed.close(context);
		const calls = fake.provider.state.callCount;
		const compared = await CompareHarness.open(await openSqliteStorage(path), fake.review, "change");
		opened.push(compared);
		const rev = await revision();
		const key = Revision.key(rev);
		const root = (await compared.harness.root(context)).id;
		expect((await compared.harness.snapshot(FindingsDocument, root, context))?.items[id]?.lifecycle.status).toBe(
			"dismissed",
		);
		expect((await readVerdict(compared.harness, root, key, context))?.dismissed).toEqual([]);
		const before = await compared.harness.snapshot(ComparisonDocument, root, context);

		await expect(compared.importFindings(rev, [], "t")).rejects.toMatchObject({ code: "notReviewed" });
		await expect(compared.match(rev, { external: "missing", melian: id }, dismissal)).rejects.toMatchObject({
			code: "notReviewed",
		});
		await expect(compared.unmatch(rev, { external: "missing", melian: id }, dismissal)).rejects.toMatchObject({
			code: "notReviewed",
		});
		expect(await compared.reviewed(rev)).toBe(false);
		expect(await compared.harness.snapshot(ComparisonDocument, root, context)).toEqual(before);
		expect((await compared.harness.getTask(pending as TaskId, context))?.state.status).not.toBe("terminal");
		expect(fake.provider.state.callCount).toBe(calls);
		await compared.close(context);

		const dismissing = await DismissHarness.open(await openSqliteStorage(path), fake.review);
		opened.push(dismissing);
		const recorded = await dismiss(dismissing.harness, id);
		expect(await adjudicationTask(dismissing.harness)).toBe(pending);
		await dismissing.close(context);
		const repaired = await CompareHarness.open(await openSqliteStorage(path), fake.review, "change");
		opened.push(repaired);
		expect(await repaired.reviewed(rev)).toBe(true);
		const comparison = await repaired.importFindings(rev, [], "t");
		expect(comparison.render(recorded.verdict)).toContain("(dismissed)");
		expect(fake.provider.state.callCount).toBe(calls);
	});

	it("refuses to publish a verdict a cut-short dismissal left undecided, and finishes it when dismissed again", async () => {
		const path = join(dir, "changeset.sqlite");
		const first = await reviewHarness(await openSqliteStorage(path));
		scriptFinding();
		const id = (await reviewed(first, true)).findings[0]!.properties.id;
		await first.close(context);
		const killed = await DismissHarness.open(await openSqliteStorage(path), fake.review);
		opened.push(killed);
		await dismissCutShort(killed.harness, id);
		await killed.close(context);
		const { publish, statuses } = await publisher(path);

		await expect(publish()).rejects.toMatchObject({ code: "notReviewed" });
		expect(statuses).toEqual([]);

		const dismissing = await DismissHarness.open(await openSqliteStorage(path), fake.review);
		opened.push(dismissing);
		const task = await adjudicationTask(dismissing.harness);
		const recorded = await dismiss(dismissing.harness, id);
		expect(recorded.verdict.status).toBe("passed");
		expect(await adjudicationTask(dismissing.harness)).toBe(task);
		await dismissing.close(context);
		await publish();
		expect(statuses).toEqual([
			{ state: "success", description: "0 findings, 1 dismissed" },
			{ state: "success", description: "0 findings, 1 dismissed" },
		]);
	});

	it("finishes a cut-short dismissal and drops the verifier check on a later review", async () => {
		const path = join(dir, "changeset.sqlite");
		const first = await reviewHarness(await openSqliteStorage(path));
		scriptFinding();
		const id = (await reviewed(first)).findings[0]!.properties.id;
		await first.close(context);
		const killed = await DismissHarness.open(await openSqliteStorage(path), fake.review);
		opened.push(killed);
		await dismissCutShort(killed.harness, id);
		const pending = await adjudicationTask(killed.harness);
		await killed.close(context);
		const calls = fake.provider.state.callCount;

		const reopened = await reviewHarness(await openSqliteStorage(path));
		const { verdict } = await reviewed(reopened);

		expect(verdict).toMatchObject({ status: "passed", blocking: false });
		expect(verdict.dismissed.map((each) => each.properties.dismissal)).toEqual([dismissal]);
		expect(fake.provider.state.callCount).toBe(calls);
		expect(await adjudicationTask(reopened)).not.toBe(pending);
		expect(verdict.ran?.some((check) => check.name === "verifier")).toBe(false);
		const task = await reopened.getTask(pending as TaskId, context);
		expect(task?.state).toMatchObject({ status: "terminal", outcome: { status: "completed", result: "recorded" } });
	});

	it("supersedes a cut-short dismissal's adjudication when the finding is dismissed again with another reason", async () => {
		const path = join(dir, "changeset.sqlite");
		const first = await reviewHarness(await openSqliteStorage(path));
		scriptFinding();
		const id = (await reviewed(first)).findings[0]!.properties.id;
		await first.close(context);
		const killed = await DismissHarness.open(await openSqliteStorage(path), fake.review);
		opened.push(killed);
		await dismissCutShort(killed.harness, id);
		const pending = await adjudicationTask(killed.harness);
		await killed.close(context);
		const dismissing = await DismissHarness.open(await openSqliteStorage(path), fake.review);
		opened.push(dismissing);
		const later = { ...dismissal, reason: "The caller checks it first.", at: "2026-10-04T02:00:00Z" };

		const recorded = await dismiss(dismissing.harness, id, later);

		expect(recorded.replaced).toEqual(dismissal);
		expect(recorded.finding.properties).toMatchObject({ dismissal: later });
		expect(recorded.finding.properties.pastDismissals).toEqual([{ ...dismissal, replacedAt: later.at }]);
		expect(await adjudicationTask(dismissing.harness)).not.toBe(pending);
		const old = await dismissing.harness.waitForTask(pending as TaskId, context);
		expect(old.state.outcome).toEqual({ status: "completed", result: "superseded" });
	});

	it("refuses to decide a dismissal under a working-tree policy that changed since the review read it", async () => {
		const harness = await reviewHarness(createMemoryStorage());
		scriptFinding();
		const changeset = await Changeset.resolve(repo, "main...feature");
		const worktree = () =>
			reviewChangeset({
				harness,
				changeset,
				config,
				lenses,
				standards: [],
				models: fake.review,
				checks: [...deterministicRan],
				policy: { kind: "worktree" },
			});
		const { findings } = await worktree();
		const id = findings[0]!.properties.id;
		writeFiles(repo, { "src/melian.yaml": "resolution:\n  checks:\n    lens.correctness: { ceiling: advisory }\n" });

		await expect(dismiss(harness, id)).rejects.toMatchObject({
			code: "adjudicationFailed",
			message: expect.stringContaining("the resolution policy changed since the review read it"),
		});
		// A review reads the policy afresh, so it decides under the new one, with the dismissal counted.
		const { verdict } = await worktree();
		expect(verdict.dismissed.map((each) => each.id)).toEqual([id]);
	});

	describe("a working-tree policy that changed since the review read it", () => {
		const lensOverride = (...extra: string[]) =>
			lines("---", "name: correctness", "extends: correctness", ...extra, "---", "");
		const budget = ["budget: { findings: 8, tokens: 600000, tools: 90 }"];

		// Runs a review under `files`, replaces them with `after`, and dismisses the finding it reported.
		async function dismissAfter(
			files: Record<string, string>,
			after: Record<string, string | null>,
			options: { reviewWithFiles?: boolean; from?: string } = {},
		) {
			const harness = await reviewHarness(createMemoryStorage());
			scriptFinding();
			const changeset = await Changeset.resolve(repo, "main...feature");
			writeFiles(repo, files);
			// The lenses as the working tree defines them at the root, so findings carry the override's version.
			// A nested lens of the same name would keep the root lens off its folder, so clear that, as if the finding's
			// file had moved there after the root lens reviewed it.
			const ran = options.reviewWithFiles
				? await Lens.load(repo, { kind: "worktree" }, [options.from ?? "."])
				: lenses;
			for (const lens of ran) {
				Object.defineProperty(lens, "nearer", { value: undefined });
				Object.defineProperty(lens, "scope", { value: "" });
			}
			const { findings } = await reviewChangeset({
				harness,
				changeset,
				config,
				lenses: ran,
				standards: [],
				models: fake.review,
				checks: [...deterministicRan],
				policy: { kind: "worktree" },
			});
			for (const [file, text] of Object.entries(after)) {
				if (text === null) rmSync(join(repo, file));
				else writeFiles(repo, { [file]: text });
			}
			return dismiss(harness, findings[0]!.properties.id);
		}

		it("decides a dismissal again after a preference file that names models only, and a budget-only lens override, are removed", async () => {
			const recorded = await dismissAfter(
				{
					"melian.local.yaml": 'models:\n  heavy: { model: "other/model" }\n',
					".melian/lenses/correctness/LENS.md": lensOverride(...budget),
				},
				{ "melian.local.yaml": null, ".melian/lenses/correctness/LENS.md": null },
			);

			expect(recorded.finding.properties.status).toBe("dismissed");
			expect(recorded.verdict.dismissed.map((each) => each.id)).toEqual([recorded.finding.properties.id]);
		});

		it("decides a dismissal again after only the preference file is removed", async () => {
			const recorded = await dismissAfter(
				{ "melian.local.yaml": 'models:\n  heavy: { model: "other/model" }\n' },
				{ "melian.local.yaml": null },
			);

			expect(recorded.finding.properties.status).toBe("dismissed");
		});

		it("decides a dismissal again after only the budget-only lens override is removed", async () => {
			const recorded = await dismissAfter(
				{ ".melian/lenses/correctness/LENS.md": lensOverride(...budget) },
				{ ".melian/lenses/correctness/LENS.md": null },
			);

			expect(recorded.finding.properties.status).toBe("dismissed");
		});

		it("refuses when a removed preference file wrote a resolution", async () => {
			await expect(
				dismissAfter({ "melian.local.yaml": "resolution:\n  P1: advisory\n" }, { "melian.local.yaml": null }),
			).rejects.toMatchObject({ code: "adjudicationFailed" });
		});

		it("refuses when a removed lens override changed the lens's declared resolution", async () => {
			await expect(
				dismissAfter(
					{ ".melian/lenses/correctness/LENS.md": lensOverride("resolution: { ceiling: advisory }") },
					{ ".melian/lenses/correctness/LENS.md": null },
				),
			).rejects.toMatchObject({ code: "adjudicationFailed" });
		});

		it("decides a dismissal again after a lens variant in a folder the finding is not under is removed", async () => {
			const recorded = await dismissAfter(
				{ "other/.melian/lenses/correctness/LENS.md": lensOverride("resolution: { ceiling: advisory }") },
				{ "other/.melian/lenses/correctness/LENS.md": null },
			);

			expect(recorded.finding.properties.status).toBe("dismissed");
		});

		it("decides a dismissal again after a budget-only override its findings carry the version of is removed", async () => {
			const recorded = await dismissAfter(
				{ ".melian/lenses/correctness/LENS.md": lensOverride(...budget) },
				{ ".melian/lenses/correctness/LENS.md": null },
				{ reviewWithFiles: true },
			);

			expect(recorded.finding.properties.status).toBe("dismissed");
		});

		it("refuses when removing a budget-only override moves its findings to a nearer lens that declares a resolution", async () => {
			await expect(
				dismissAfter(
					{
						".melian/lenses/correctness/LENS.md": lensOverride(...budget),
						"src/.melian/lenses/correctness/LENS.md": lensOverride("resolution: { ceiling: advisory }"),
					},
					{ ".melian/lenses/correctness/LENS.md": null },
					{ reviewWithFiles: true },
				),
			).rejects.toMatchObject({ code: "adjudicationFailed" });
		});

		it("refuses when removing the variant a moved report carries drops the resolution it declared", async () => {
			const declared = lensOverride(...budget, "resolution: { ceiling: advisory }");
			await expect(
				dismissAfter(
					{ "docs/.melian/lenses/correctness/LENS.md": declared },
					{ "docs/.melian/lenses/correctness/LENS.md": null },
					{ reviewWithFiles: true, from: "docs" },
				),
			).rejects.toMatchObject({ code: "adjudicationFailed" });
		});

		it("refuses when a removed preference file wrote a rule alias", async () => {
			await expect(
				dismissAfter(
					{ "melian.local.yaml": "ruleAliases:\n  null-dereference: [other-rule]\n" },
					{ "melian.local.yaml": null },
				),
			).rejects.toMatchObject({ code: "adjudicationFailed" });
		});

		it("names the cause once in the refusal", async () => {
			await expect(dismissAfter({}, { "src/melian.yaml": "resolution:\n  P1: advisory\n" })).rejects.toMatchObject({
				message:
					"the dismissal is recorded, but the verdict was not decided again: the resolution policy changed since the review read it, so its verdict would be decided under another; run melian review again",
			});
		});
	});

	it("decides a dismissal for a task an older Melian created, whose input names no resolution policy", async () => {
		const harness = await reviewHarness(createMemoryStorage());
		scriptFinding();
		const changeset = await Changeset.resolve(repo, "main...feature");
		const { findings } = await reviewChangeset({
			harness,
			changeset,
			config,
			lenses,
			standards: [],
			models: fake.review,
			checks: [...deterministicRan],
			policy: { kind: "worktree" },
		});
		const root = await harness.root(context);
		const key = Revision.key(changeset.revision);
		await root.commit(async (tx) => {
			const index = await tx.doc(ReviewIndex, root.id);
			const known = index.reviews[key]!.adjudication!;
			const { resolutionPolicy, ...older } = JSON.parse(known.input) as AdjudicationTaskInput;
			expect(resolutionPolicy).toMatch(/^3:[0-9a-f]{16}$/);
			known.input = JSON.stringify(older);
		}, context);

		const { verdict } = await dismiss(harness, findings[0]!.properties.id);
		expect(verdict.dismissed).toHaveLength(1);
	});

	it("refuses a dismissal on a review stored with a fingerprint of the retired recipe, under an unchanged policy", async () => {
		const harness = await reviewHarness(createMemoryStorage());
		scriptFinding();
		const changeset = await Changeset.resolve(repo, "main...feature");
		const { findings } = await reviewChangeset({
			harness,
			changeset,
			config,
			lenses,
			standards: [],
			models: fake.review,
			checks: [...deterministicRan],
			policy: { kind: "worktree" },
		});
		// The retired first recipe, kept here only to build the fixture: each finding path's whole policy, lens variants
		// keyed by version included. Computed at this head, since it changes with every built-in lens edit.
		const policies = await configsFor(repo, { kind: "worktree" }, findings);
		const paths = [...new Set(findings.map((finding) => finding.properties.path))].sort();
		const retired = createHash("sha256")
			.update(JSON.stringify(paths.map((path) => [path, policies(path, "any-rule")])))
			.digest("hex")
			.slice(0, 16);
		const root = await harness.root(context);
		await root.commit(async (tx) => {
			const known = (await tx.doc(ReviewIndex, root.id)).reviews[Revision.key(changeset.revision)]!.adjudication!;
			const input = JSON.parse(known.input) as AdjudicationTaskInput;
			known.input = JSON.stringify({ ...input, resolutionPolicy: retired });
		}, context);

		await expect(dismiss(harness, findings[0]!.properties.id)).rejects.toMatchObject({
			code: "adjudicationFailed",
			message: expect.stringContaining("the resolution policy changed since the review read it"),
		});
	});

	describe("a review stored with a fingerprint of an older computation", () => {
		// Fingerprints main's build at c0b8b02e stored for this scenario, each from a review under the policy it names:
		// the base's own, a commit beside the base whose src/melian.yaml makes P1 advisory, and the base's under a
		// built-in correctness lens that declared P1 advisory. Version 2 hashes no commit, so they hold across runs.
		const mainWrote = {
			unchanged: "2:f4f8f5489b2e7060",
			looser: "2:5686b07a135de9de",
			builtinDefault: "2:e6fc3b05f285c97b",
		};

		// A commit beside the base whose policy makes P1 advisory, leaving the checkout where it was.
		function looserCommit(): string {
			const head = gitIn(repo, "rev-parse", "HEAD");
			gitIn(repo, "checkout", "-q", "--detach", "main");
			writeFiles(repo, { "src/melian.yaml": "resolution:\n  P1: advisory\n" });
			gitIn(repo, "add", ".");
			gitIn(repo, "commit", "-q", "-m", "loose");
			const commit = gitIn(repo, "rev-parse", "HEAD");
			gitIn(repo, "checkout", "-q", head);
			return commit;
		}

		async function dismissStoredWith(
			fingerprint: string,
			source: "revision" | "worktree" | ((base: string) => string),
		) {
			const harness = await reviewHarness(createMemoryStorage());
			scriptFinding();
			const changeset = await Changeset.resolve(repo, "main...feature");
			const policy =
				source === "worktree"
					? { kind: "worktree" as const }
					: {
							kind: "revision" as const,
							commit: source === "revision" ? changeset.revision.base : source(changeset.revision.base),
						};
			const { findings } = await reviewChangeset({
				harness,
				changeset,
				config,
				lenses,
				standards: [],
				models: fake.review,
				checks: [...deterministicRan],
				policy,
			});
			const root = await harness.root(context);
			await root.commit(async (tx) => {
				const known = (await tx.doc(ReviewIndex, root.id)).reviews[Revision.key(changeset.revision)]!.adjudication!;
				const input = JSON.parse(known.input) as AdjudicationTaskInput;
				expect(input.resolutionPolicy).toMatch(/^3:[0-9a-f]{16}$/);
				known.input = JSON.stringify({ ...input, resolutionPolicy: fingerprint });
			}, context);
			const id = findings[0]!.properties.id;
			return { id, recorded: dismiss(harness, id) };
		}

		it("decides the dismissal under the version-2 fingerprint main's build wrote for the same policy", async () => {
			const { id, recorded } = await dismissStoredWith(mainWrote.unchanged, "revision");

			expect((await recorded).verdict.dismissed.map((each) => each.id)).toEqual([id]);
		});

		it("refuses a version-2 fingerprint that main's build would not have written for this policy", async () => {
			const { recorded } = await dismissStoredWith("2:0000000000000000", "revision");

			await expect(recorded).rejects.toMatchObject({
				code: "adjudicationFailed",
				message: expect.stringContaining("the resolution policy changed since the review read it"),
			});
		});

		it("refuses a version-2 fingerprint of the policy a branch named before it moved to this commit", async () => {
			gitIn(repo, "branch", "policy", looserCommit());
			gitIn(repo, "branch", "-f", "policy", "main");
			const { recorded } = await dismissStoredWith(mainWrote.looser, () => gitIn(repo, "rev-parse", "policy"));

			await expect(recorded).rejects.toMatchObject({
				code: "adjudicationFailed",
				message: expect.stringContaining("the resolution policy changed since the review read it"),
			});
		});

		it("refuses a version-2 fingerprint read through a replacement object, and reads the commit itself", async () => {
			const base = gitIn(repo, "rev-parse", "main");
			gitIn(repo, "replace", base, looserCommit());
			try {
				const { recorded: replaced } = await dismissStoredWith(mainWrote.looser, "revision");
				await expect(replaced).rejects.toMatchObject({
					code: "adjudicationFailed",
					message: expect.stringContaining("the resolution policy changed since the review read it"),
				});

				const { id, recorded } = await dismissStoredWith(mainWrote.unchanged, "revision");
				expect((await recorded).verdict.dismissed.map((each) => each.id)).toEqual([id]);
			} finally {
				gitIn(repo, "replace", "-d", base);
			}
		});

		it("refuses a version-2 fingerprint a build with another built-in lens default wrote", async () => {
			const { recorded } = await dismissStoredWith(mainWrote.builtinDefault, "revision");

			await expect(recorded).rejects.toMatchObject({
				code: "adjudicationFailed",
				message: expect.stringContaining("the resolution policy changed since the review read it"),
			});
		});

		it("refuses when the policy is the working tree, which may have changed since", async () => {
			const { recorded } = await dismissStoredWith(mainWrote.unchanged, "worktree");

			await expect(recorded).rejects.toMatchObject({
				code: "adjudicationFailed",
				message: expect.stringContaining("the resolution policy changed since the review read it"),
			});
		});

		it("refuses when the policy names a branch, which can move to another commit since the review", async () => {
			const { recorded } = await dismissStoredWith(mainWrote.unchanged, () => "main");

			await expect(recorded).rejects.toMatchObject({
				code: "adjudicationFailed",
				message: expect.stringContaining("the resolution policy changed since the review read it"),
			});
		});

		it("refuses when the policy names an abbreviated commit, which a later object can make ambiguous", async () => {
			const { recorded } = await dismissStoredWith(mainWrote.unchanged, (base) => base.slice(0, 12));

			await expect(recorded).rejects.toMatchObject({
				code: "adjudicationFailed",
				message: expect.stringContaining("the resolution policy changed since the review read it"),
			});
		});

		it("refuses when the policy names a branch that a full object ID's pattern would only part match", async () => {
			const base = gitIn(repo, "rev-parse", "main");
			const names = [`pin-${base}`, `${base}-pin`, "a", "z".repeat(64)];
			for (const name of names) gitIn(repo, "branch", name, base);
			try {
				for (const name of names) {
					const { recorded } = await dismissStoredWith(mainWrote.unchanged, () => name);

					await expect(recorded, name).rejects.toMatchObject({
						code: "adjudicationFailed",
						message: expect.stringContaining("the resolution policy changed since the review read it"),
					});
				}
			} finally {
				gitIn(repo, "branch", "-D", ...names);
			}
		});

		it("refuses when the policy names a branch spelt as a full object ID of another object format", async () => {
			const name = "a".repeat(64);
			gitIn(repo, "branch", name, "main");
			try {
				const { recorded } = await dismissStoredWith(mainWrote.unchanged, () => name);

				await expect(recorded).rejects.toMatchObject({
					code: "adjudicationFailed",
					message: expect.stringContaining("the resolution policy changed since the review read it"),
				});
			} finally {
				gitIn(repo, "branch", "-D", name);
			}
		});

		it("refuses a fingerprint of the retired recipe, which names no version, though the policy came from a commit", async () => {
			const { recorded } = await dismissStoredWith("0000000000000000", "revision");

			await expect(recorded).rejects.toMatchObject({
				code: "adjudicationFailed",
				message: expect.stringContaining("the resolution policy changed since the review read it"),
			});
		});

		it("refuses a fingerprint of a later computation than this build's, though the policy came from a commit", async () => {
			const { recorded } = await dismissStoredWith("4:0000000000000000", "revision");

			await expect(recorded).rejects.toMatchObject({
				code: "adjudicationFailed",
				message: expect.stringContaining("the resolution policy changed since the review read it"),
			});
		});

		it("refuses a fingerprint of the current computation that differs, though the policy came from a commit", async () => {
			const { recorded } = await dismissStoredWith("3:0000000000000000", "revision");

			await expect(recorded).rejects.toMatchObject({
				code: "adjudicationFailed",
				message: expect.stringContaining("the resolution policy changed since the review read it"),
			});
		});
	});

	it("decides a dismissal when the input names a fingerprint but no policy source to compare it with", async () => {
		const harness = await reviewHarness(createMemoryStorage());
		scriptFinding();
		const changeset = await Changeset.resolve(repo, "main...feature");
		const { findings } = await reviewChangeset({
			harness,
			changeset,
			config,
			lenses,
			standards: [],
			models: fake.review,
			checks: [...deterministicRan],
			policy: { kind: "worktree" },
		});
		const root = await harness.root(context);
		await root.commit(async (tx) => {
			const known = (await tx.doc(ReviewIndex, root.id)).reviews[Revision.key(changeset.revision)]!.adjudication!;
			const { policy: _, ...input } = JSON.parse(known.input) as AdjudicationTaskInput;
			expect(input.resolutionPolicy).toMatch(/^3:[0-9a-f]{16}$/);
			known.input = JSON.stringify(input);
		}, context);
		writeFiles(repo, { "src/melian.yaml": "resolution:\n  P1: advisory\n" });

		const id = findings[0]!.properties.id;
		const { verdict } = await dismiss(harness, id);

		expect(verdict.dismissed.map((each) => each.id)).toEqual([id]);
	});

	it("ends the adjudication, naming the lens file, when a lens the policy declares can no longer be read", async () => {
		const harness = await reviewHarness(createMemoryStorage());
		scriptFinding();
		const changeset = await Changeset.resolve(repo, "main...feature");
		const { findings } = await reviewChangeset({
			harness,
			changeset,
			config,
			lenses,
			standards: [],
			models: fake.review,
			checks: [...deterministicRan],
			policy: { kind: "worktree" },
		});
		writeFiles(repo, { ".melian/lenses/broken/LENS.md": "No front matter here.\n" });

		await expect(dismiss(harness, findings[0]!.properties.id)).rejects.toMatchObject({
			code: "adjudicationFailed",
			message: expect.stringContaining("LENS.md must start with a --- front matter block"),
		});
	});

	it("refuses to publish a verdict whose adjudication ended without deciding, naming why", async () => {
		const path = join(dir, "changeset.sqlite");
		const first = await reviewHarness(await openSqliteStorage(path));
		scriptFinding();
		const id = (await reviewed(first, true)).findings[0]!.properties.id;
		await first.close(context);
		const { publish, statuses } = await publisher(path);
		// A harness that cannot adjudicate records the dismissal, then aborts the task it cannot run, which Pi settles
		// as orphaned. Pi's inspection lists live tasks only, so the orphan is absent from it.
		const publishing = await openPublishHarness(await openSqliteStorage(path), fake.review, {
			name: "idle",
		} as ReviewProvider);
		opened.push(publishing);
		await expect(dismiss(publishing.harness, id)).rejects.toMatchObject({ code: "notInstalled" });
		await publishing.close(context);

		await expect(publish()).rejects.toMatchObject({
			code: "notReviewed",
			message: expect.stringContaining("its adjudication ended orphaned"),
		});
		expect(statuses).toEqual([]);
	});

	it("reports the verdict of a review that replaced its adjudication before that adjudication recorded", async () => {
		const harness = await reviewHarness(createMemoryStorage());
		scriptFinding();
		const id = (await reviewed(harness)).findings[0]!.properties.id;
		const key = Revision.key(await revision());
		// A review that starts between the dismissal's commit and its adjudication, after static analysis failed, records
		// an adjudication task of its own in the index, as reviewChangeset does for input that differs.
		const review = async () => {
			const root = await harness.root(context);
			await root.commit(async (tx) => {
				const index = await tx.doc(ReviewIndex, root.id);
				const entry = index.reviews[key]!;
				const input = JSON.parse(entry.adjudication!.input) as AdjudicationTaskInput;
				const failed = { name: "static.biome", status: "failed" as const, reason: "biome crashed" };
				const checks = input.checks.map((check) => (check.name === failed.name ? failed : check));
				const newer = { ...input, checks };
				const task = await tx.createTask(AdjudicationTask, newer, { ownership: { kind: "conversation" } });
				index.reviews = {
					...index.reviews,
					[key]: { ...entry, adjudication: { task, input: JSON.stringify(newer) } },
				};
				return undefined;
			}, context);
		};
		const racing = new Proxy(harness, {
			get(target, name) {
				if (name === "resume") return () => undefined;
				if (name === "inspect") {
					return async (ctx: typeof context) => {
						await review();
						target.resume();
						return target.inspect(ctx);
					};
				}
				const value = Reflect.get(target, name, target);
				return typeof value === "function" ? value.bind(target) : value;
			},
		});

		const recorded = await recordDismissal({
			harness: racing,
			revision: await revision(),
			id,
			dismissal,
			repoRoot: repo,
		});

		expect(recorded.verdict).toMatchObject({ status: "not-reviewed", blocking: false });
		expect(recorded.finding.properties).toMatchObject({ id, status: "dismissed", dismissal });
	});

	it.each(["entry", "adjudication"] as const)(
		"refuses a verdict whose review index holds no %s to repeat, and dismisses nothing",
		async (missing) => {
			const harness = await reviewHarness(createMemoryStorage());
			scriptFinding();
			const id = (await reviewed(harness)).findings[0]!.properties.id;
			const key = Revision.key(await revision());
			const root = await harness.root(context);
			await root.commit(async (tx) => {
				const index = await tx.doc(ReviewIndex, root.id);
				if (missing === "entry") delete index.reviews[key];
				else delete index.reviews[key]!.adjudication;
			}, context);

			await expect(dismiss(harness, id)).rejects.toMatchObject({
				code: "notReviewed",
				message: expect.stringContaining("no adjudication of"),
			});
			const state = await harness.snapshot(FindingsDocument, root.id, context);
			expect(state!.items[id]!.lifecycle.status).not.toBe("dismissed");
		},
	);

	it("refuses a revision with no stored review, and an ID its verdict does not hold", async () => {
		const harness = await reviewHarness(createMemoryStorage());
		await expect(dismiss(harness, "0123456789abcdef")).rejects.toMatchObject({
			name: "DismissError",
			code: "notReviewed",
		});
		scriptFinding();
		await reviewed(harness);
		await expect(dismiss(harness, "0123456789abcdef")).rejects.toMatchObject({
			name: "DismissError",
			code: "unknownFinding",
		});
	});

	it("refuses a blank reason and records nothing", async () => {
		const harness = await reviewHarness(createMemoryStorage());
		scriptFinding();
		const first = await reviewed(harness);

		await expect(
			dismiss(harness, first.findings[0]!.properties.id, { ...dismissal, reason: "  " }),
		).rejects.toMatchObject({
			name: "FindingError",
			code: "invalidDismissal",
		});

		const root = (await harness.root(context)).id;
		expect(await readVerdict(harness, root, Revision.key(await revision()), context)).toEqual(first.verdict);
	});

	it("survives a reopen of the storage and a rerun of the review", async () => {
		const path = join(dir, "changeset.sqlite");
		const first = await reviewHarness(await openSqliteStorage(path));
		scriptFinding();
		const id = (await reviewed(first)).findings[0]!.properties.id;
		await first.close(context);
		const dismissing = await DismissHarness.open(await openSqliteStorage(path), fake.review);
		opened.push(dismissing);
		const recorded = await dismiss(dismissing.harness, id);
		expect(recorded.verdict.status).toBe("passed");
		const task = await adjudicationTask(dismissing.harness);
		await dismissing.close(context);
		const calls = fake.provider.state.callCount;

		const reopened = await reviewHarness(await openSqliteStorage(path));
		const { verdict } = await reviewed(reopened);

		expect(verdict.toJSON()).toEqual({
			...recorded.verdict.toJSON(),
			ran: recorded.verdict.ran?.filter((check) => check.name !== "verifier"),
		});
		expect(fake.provider.state.callCount).toBe(calls);
		const updated = await adjudicationTask(reopened);
		expect(updated).not.toBe(task);
		expect((await reviewed(reopened)).verdict).toEqual(verdict);
		expect(await adjudicationTask(reopened)).toBe(updated);
		expect(fake.provider.state.callCount).toBe(calls);
	});
});

describe("withdrawing a dismissal", () => {
	const withdrawal = {
		by: "Ana <ana@melian.invalid>",
		reason: "The manager can be absent after all.",
		at: "2026-10-05T01:00:00.000Z",
	};

	async function withdraw(harness: Harness, id: string, extra: { only?: boolean } = {}) {
		return recordWithdrawal({ harness, revision: await revision(), id, withdrawal, repoRoot: repo, ...extra });
	}

	it("makes the finding live again, keeping the dismissal and the withdrawal in its history", async () => {
		const harness = await reviewHarness(createMemoryStorage());
		scriptFinding();
		const id = (await reviewed(harness)).findings[0]!.properties.id;
		await dismiss(harness, id);

		const recorded = await withdraw(harness, id);

		expect(recorded.withdrawn).toEqual(dismissal);
		expect(recorded.also).toEqual([]);
		expect(recorded.verdict).toMatchObject({ status: "findings", blocking: true, dismissed: [] });
		expect(recorded.finding.properties).toMatchObject({ id, status: "new" });
		expect(recorded.finding.properties.dismissal).toBeUndefined();
		expect(recorded.finding.properties.pastDismissals).toEqual([{ ...dismissal, withdrawn: withdrawal }]);
		const root = (await harness.root(context)).id;
		expect(await readVerdict(harness, root, Revision.key(await revision()), context)).toEqual(recorded.verdict);
	});

	it("finishes a withdrawal a stop cut short after its commit when it is repeated, adding no history", async () => {
		const harness = await reviewHarness(createMemoryStorage());
		scriptFinding();
		const id = (await reviewed(harness)).findings[0]!.properties.id;
		await dismiss(harness, id);
		const controller = new AbortController();
		const dying = new Proxy(harness, {
			get(target, name) {
				if (name === "resume") return () => controller.abort(new Error("killed"));
				if (name === "waitForTask") return () => Promise.reject(controller.signal.reason);
				const value = Reflect.get(target, name, target);
				return typeof value === "function" ? value.bind(target) : value;
			},
		});
		await expect(withdraw(dying, id)).rejects.toThrow();
		const pending = await adjudicationTask(harness);

		const recorded = await recordWithdrawal({
			harness,
			revision: await revision(),
			id,
			withdrawal: { ...withdrawal, at: "2026-10-06T00:00:00.000Z" },
			repoRoot: repo,
		});

		expect(recorded.withdrawn).toEqual(dismissal);
		expect(recorded.verdict).toMatchObject({ status: "findings", blocking: true, dismissed: [] });
		expect(recorded.finding.properties.pastDismissals).toEqual([{ ...dismissal, withdrawn: withdrawal }]);
		expect(await adjudicationTask(harness)).toBe(pending);
	});

	it("keeps a past dismissal's kind and mitigating files, once withdrawn or replaced", async () => {
		const harness = await reviewHarness(createMemoryStorage());
		scriptFinding();
		const id = (await reviewed(harness)).findings[0]!.properties.id;
		const mitigated = { ...dismissal, kind: "mitigated-elsewhere", mitigatedBy: ["src/user.ts"] } as typeof dismissal;
		await dismiss(harness, id, mitigated);
		const wontFix = { ...dismissal, at: "2026-10-04T02:00:00.000Z", kind: "wont-fix" } as typeof dismissal;
		await dismiss(harness, id, wontFix);

		const recorded = await withdraw(harness, id);

		expect(recorded.finding.properties.pastDismissals).toEqual([
			{ ...mitigated, replacedAt: wontFix.at },
			{ ...wontFix, withdrawn: withdrawal },
		]);
	});

	it("refuses a finding no dismissal stands for, and changes nothing", async () => {
		const harness = await reviewHarness(createMemoryStorage());
		scriptFinding();
		const id = (await reviewed(harness)).findings[0]!.properties.id;
		const task = await adjudicationTask(harness);
		const key = Revision.key(await revision());

		await expect(withdraw(harness, id)).rejects.toMatchObject({
			name: "DismissError",
			code: "notDismissed",
			message: `the review of ${key} has no dismissal of ${id} to withdraw`,
		});
		expect(await adjudicationTask(harness)).toBe(task);
	});

	it("refuses a withdrawal with no reason, and keeps the dismissal", async () => {
		const harness = await reviewHarness(createMemoryStorage());
		scriptFinding();
		const id = (await reviewed(harness)).findings[0]!.properties.id;
		await dismiss(harness, id);

		await expect(
			recordWithdrawal({
				harness,
				revision: await revision(),
				id,
				withdrawal: { ...withdrawal, reason: " " },
				repoRoot: repo,
			}),
		).rejects.toMatchObject({ code: "invalidDismissal" });
		const root = (await harness.root(context)).id;
		const state = await harness.snapshot(FindingsDocument, root, context);
		expect(state!.items[id]!.lifecycle.status).toBe("dismissed");
	});

	it("withdraws the dismissal of every report merged into the finding with it", async () => {
		const harness = await reviewHarness(createMemoryStorage());
		scriptFinding(true);
		const [shown] = (await reviewed(harness)).verdict.findings.block;
		const member = shown!.properties.alsoReportedAs![0]!.id;
		await dismiss(harness, shown!.properties.id);

		const recorded = await withdraw(harness, shown!.properties.id);

		expect(recorded.also.map((each) => each.id)).toEqual([member]);
		expect(recorded.verdict).toMatchObject({ status: "findings", blocking: true, dismissed: [] });
		expect(recorded.finding.properties.alsoReportedAs).toEqual([expect.not.objectContaining({ dismissed: true })]);
	});

	it("withdraws a merged report's own dismissal alone, leaving the finding it merged into dismissed", async () => {
		const harness = await reviewHarness(createMemoryStorage());
		scriptFinding(true);
		const [shown] = (await reviewed(harness)).verdict.findings.block;
		const member = shown!.properties.alsoReportedAs![0]!.id;
		await dismiss(harness, shown!.properties.id);

		const recorded = await withdraw(harness, member);

		expect(recorded.also).toEqual([]);
		const root = (await harness.root(context)).id;
		const { items } = (await harness.snapshot(FindingsDocument, root, context))!;
		expect(items[member]!.lifecycle.status).toBe("new");
		expect(items[shown!.properties.id]!.lifecycle.status).toBe("dismissed");
	});

	it("keeps the withdrawal in the history once the finding is dismissed again", async () => {
		const harness = await reviewHarness(createMemoryStorage());
		scriptFinding();
		const id = (await reviewed(harness)).findings[0]!.properties.id;
		await dismiss(harness, id);
		await withdraw(harness, id);
		const later = { ...dismissal, reason: "The caller checks it first.", at: "2026-10-06T01:00:00Z" };

		const recorded = await dismiss(harness, id, later);

		expect(recorded.replaced).toBeUndefined();
		expect(recorded.finding.properties.dismissal).toEqual(later);
		expect(recorded.finding.properties.pastDismissals).toEqual([{ ...dismissal, withdrawn: withdrawal }]);
	});

	describe("with a record store", () => {
		async function stored() {
			const harness = await reviewHarness(createMemoryStorage());
			scriptFinding();
			const id = (await reviewed(harness)).findings[0]!.properties.id;
			const store = new MemoryRecordStore({ payloads: reviewPayloads });
			const changeset = await Changeset.resolve(repo, "main...feature");
			const records = { store, changeset: changeset.id };
			return { harness, id, store, changeset, records };
		}

		it("writes a withdrawal record keyed by the ID of the dismissal's record", async () => {
			const { harness, id, store, changeset, records } = await stored();
			await recordDismissal({
				harness,
				revision: changeset.revision,
				id,
				dismissal: { ...dismissal, at: "2026-10-04T01:00:00.000Z", kind: "false-positive" },
				repoRoot: repo,
				records,
			});
			const [held] = await store.list(changeset.id);

			const recorded = await recordWithdrawal({
				harness,
				revision: changeset.revision,
				id,
				withdrawal,
				repoRoot: repo,
				records,
			});

			expect(recorded.unshared).toEqual([]);
			const withdrawals = (await store.list(changeset.id)).filter((each) => each.kind === "withdrawal");
			expect(withdrawals).toEqual([
				{
					v: 1,
					changeset: changeset.id,
					kind: "withdrawal",
					key: SharedRecord.parseEnvelope(held!).id,
					payload: { v: 1, ...withdrawal },
				},
			]);
		});

		it("shares a withdrawal made without the store when it is repeated with it, and writes it once", async () => {
			const { harness, id, store, changeset, records } = await stored();
			await recordDismissal({
				harness,
				revision: changeset.revision,
				id,
				dismissal: { ...dismissal, at: "2026-10-04T01:00:00.000Z" },
				repoRoot: repo,
				records,
			});
			const [held] = await store.list(changeset.id);
			await recordWithdrawal({ harness, revision: changeset.revision, id, withdrawal, repoRoot: repo });
			expect(await store.list(changeset.id)).toEqual([held]);

			const later = { ...withdrawal, at: "2026-10-06T00:00:00.000Z" };
			const shared = async () =>
				recordWithdrawal({ harness, revision: changeset.revision, id, withdrawal: later, repoRoot: repo, records });
			const recorded = await shared();
			await shared();

			expect(recorded.unshared).toEqual([]);
			expect(recorded.finding.properties.status).toBe("new");
			expect((await store.list(changeset.id)).filter((each) => each.kind === "withdrawal")).toEqual([
				{
					v: 1,
					changeset: changeset.id,
					kind: "withdrawal",
					key: SharedRecord.parseEnvelope(held!).id,
					payload: { v: 1, ...withdrawal },
				},
			]);
		});

		// A repeated withdrawal finds its dismissal record by who made it, why and when, since the history keeps no more.
		describe("repeated over another dismissal of the finding in the store", () => {
			const at = "2026-10-04T01:00:00.000Z";
			async function withAnother(other: Record<string, RecordJson>) {
				const { harness, id, store, changeset, records } = await stored();
				await recordDismissal({
					harness,
					revision: changeset.revision,
					id,
					dismissal: { ...dismissal, at },
					repoRoot: repo,
					records,
				});
				const [held] = await store.list(changeset.id);
				const another = {
					...held!,
					payload: { ...(held!.payload as Record<string, RecordJson>), ...other },
				} as RecordEnvelope;
				await store.add([another]);
				await recordWithdrawal({ harness, revision: changeset.revision, id, withdrawal, repoRoot: repo });
				const repeat = () =>
					recordWithdrawal({ harness, revision: changeset.revision, id, withdrawal, repoRoot: repo, records });
				const withdrawals = async () =>
					(await store.list(changeset.id)).filter((each) => each.kind === "withdrawal").map(({ key }) => key);
				return { held: SharedRecord.parseEnvelope(held!).id, repeat, withdrawals };
			}

			it("withdraws only the one made at the time the history names", async () => {
				const { held, repeat, withdrawals } = await withAnother({ at: "2026-10-04T02:00:00.000Z" });
				await repeat();
				expect(await withdrawals()).toEqual([held]);
			});

			it("refuses, and writes nothing, when two made by one person for one reason at one time differ", async () => {
				const { repeat, withdrawals } = await withAnother({ severity: "P3" });
				await expect(repeat()).rejects.toMatchObject({ code: "ambiguousRecord" });
				expect(await withdrawals()).toEqual([]);
			});
		});

		it.each([
			["list", "disk unreadable"],
			["add", "disk full; the store may hold its record, so run the command again"],
		] as const)("withdraws nothing when the store fails to %s, and withdraws on a retry", async (method, why) => {
			const { harness, id, store, changeset, records } = await stored();
			await recordDismissal({
				harness,
				revision: changeset.revision,
				id,
				dismissal: { ...dismissal, at: "2026-10-04T01:00:00.000Z" },
				repoRoot: repo,
				records,
			});
			const failing = new Proxy(store, {
				get(target, property) {
					if (property === method)
						return async () => {
							throw new Error(method === "list" ? "disk unreadable" : "disk full");
						};
					const value = Reflect.get(target, property);
					return typeof value === "function" ? value.bind(target) : value;
				},
			});
			const withdraw = (into: typeof store) =>
				recordWithdrawal({
					harness,
					revision: changeset.revision,
					id,
					withdrawal,
					repoRoot: repo,
					records: { ...records, store: into },
				});

			await expect(withdraw(failing)).rejects.toMatchObject({
				code: "storeFailed",
				message: `the withdrawal is not recorded, because the record store failed: ${why}`,
			});
			const state = await harness.snapshot(FindingsDocument, (await harness.root(context)).id, context);
			expect(state!.items[id]!.lifecycle.status).toBe("dismissed");
			expect((await store.list(changeset.id)).filter((each) => each.kind === "withdrawal")).toEqual([]);

			expect((await withdraw(store)).finding.properties.status).toBe("new");
			expect((await store.list(changeset.id)).filter((each) => each.kind === "withdrawal")).toHaveLength(1);
		});

		it("writes no withdrawal record for a dismissal the store holds none of, and says so", async () => {
			const { harness, id, store, changeset, records } = await stored();
			await dismiss(harness, id);

			const recorded = await recordWithdrawal({
				harness,
				revision: changeset.revision,
				id,
				withdrawal,
				repoRoot: repo,
				records,
			});

			expect(recorded.unshared).toEqual([{ finding: id, code: "madeWithoutStore" }]);
			expect(await store.list(changeset.id)).toEqual([]);
			expect(recorded.finding.properties.status).toBe("new");
		});
	});
});
