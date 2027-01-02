import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	Changeset,
	type CheckRecord,
	defaultConfig,
	everyRecordCounts,
	Lens,
	type LensPayload,
	type MelianConfig,
	MemoryRecordStore,
	RecordSet,
	Revision,
	reviewPayloads,
	Standards,
} from "@melian-agent/core";
import {
	ChangeLenses,
	CoverageReader,
	backgroundContext as context,
	createMemoryStorage,
	FilePolicies,
	type Harness,
	type OwedRow,
	PresentChange,
	ReviewHarness,
	reviewChangeset,
	type TaskId,
	TelemetryReader,
} from "@melian-agent/pipeline";
import {
	createFakeModels,
	type FakeModels,
	fauxAssistantMessage,
	fauxToolCall,
	scriptConversations,
	scriptVerifier,
} from "@melian-agent/pipeline/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AdjudicationTaskInput } from "../src/adjudication.ts";
import type { ReviewError } from "../src/errors.ts";
import type { Storage } from "../src/harness.ts";
import { ReviewIndex } from "../src/review-index.ts";
import { verifierMarker } from "../src/verification-instructions.ts";
import { gitIn, isolatedGitEnv, writeFiles } from "./fixtures/repo.ts";

const reported = fauxAssistantMessage(
	fauxToolCall("report_finding", {
		file: "src/a.ts",
		line: 1,
		rule: "null-dereference",
		severity: "P1",
		explanation: { what: "a is wrong.", why: "The change set it to 2.", fix: "Set it back." },
		failureScenario: "Reading a gives 2 where callers expect 1.",
		evidence: [{ file: "src/a.ts", line: 1, role: "cause" }],
	}),
	{ stopReason: "toolUse" },
);

const refusal = (errorMessage: string) => fauxAssistantMessage("", { stopReason: "error", errorMessage });

// A review handed an owed answer runs each lens on the files the answer owes it, and skips a lens owed nothing as
// covered, which the tier lets pass.

const correctness = "You are the correctness reviewer";
const ran: CheckRecord[] = [
	{ name: "guardrails", status: "ran" },
	{ name: "static.biome", status: "ran" },
	{ name: "static.tsc", status: "ran" },
];

let repo: string;
let fake: FakeModels;
let reviewHarness: ReviewHarness | undefined;
let harness: Harness;
let storage: Storage;
let records: MemoryRecordStore;

beforeEach(() => {
	for (const [key, value] of Object.entries(isolatedGitEnv)) vi.stubEnv(key, value);
	repo = realpathSync(mkdtempSync(join(tmpdir(), "melian-owed-")));
	fake = createFakeModels({ models: [{ id: "orchestrator" }, { id: "light" }, { id: "medium" }, { id: "heavy" }] });
	records = new MemoryRecordStore({ payloads: reviewPayloads });
	gitIn(repo, "init", "--quiet", "--initial-branch=main");
	writeFiles(repo, { "src/a.ts": "export const a = 1;\n", "src/b.ts": "export const b = 1;\n" });
	gitIn(repo, "add", "--all");
	gitIn(repo, "commit", "--quiet", "-m", "base");
	gitIn(repo, "checkout", "--quiet", "-b", "feature");
	writeFiles(repo, { "src/a.ts": "export const a = 2;\n", "src/b.ts": "export const b = 2;\n" });
	gitIn(repo, "commit", "--quiet", "-am", "head");
});

afterEach(async () => {
	await reviewHarness?.close(context);
	reviewHarness = undefined;
	vi.unstubAllEnvs();
	rmSync(repo, { recursive: true, force: true });
});

async function review(
	owed: (version: string, contracts: string) => OwedRow[] | undefined,
	replies: Parameters<typeof scriptConversations>[1][number]["replies"] = [fauxAssistantMessage("Done.")],
	hash = "e".repeat(64),
	again = false,
	lensesStarted?: () => unknown,
	// The correctness lens with `tools`, held to `level`, beside `contracts` with the same replies, under a verifier that
	// `refuses` its requests.
	lens: {
		readonly tools?: readonly [];
		readonly level?: "deep";
		readonly contracts?: true;
		readonly verifier?: "refuses";
	} = {},
) {
	const route = (id: string) => ({ model: `${fake.ref(id).provider}/${id}` });
	const config: MelianConfig = {
		...defaultConfig,
		tiers: {
			...defaultConfig.tiers,
			full: ["guardrails", "static", "lens.correctness", ...(lens.contracts ? ["lens.contracts"] : [])],
		},
		models: { light: route("light"), medium: route("medium"), heavy: route("heavy") },
		...(lens.level === undefined ? {} : { lenses: { correctness: { level: { floor: lens.level } } } }),
	};
	if (!again) {
		storage = createMemoryStorage();
		reviewHarness = await ReviewHarness.open(storage, fake.review, { retry: false });
		harness = reviewHarness.harness;
		await harness.root(context, { agent: { model: fake.ref("orchestrator") } });
	}
	const requests = scriptConversations(fake, [
		{ match: correctness, replies },
		...(lens.contracts ? [{ match: "You are the contracts reviewer", replies }] : []),
		{
			match: verifierMarker,
			replies: Array.from(
				{ length: 4 },
				() => (messages: Parameters<typeof scriptVerifier>[0]) =>
					lens.verifier === undefined ? scriptVerifier(messages) : refusal("the request was malformed"),
			),
		},
	]);
	const changeset = await Changeset.resolve(repo, "main...feature");
	const policy = { kind: "revision", commit: changeset.revision.base } as const;
	const lenses = (await Lens.load(repo, policy, changeset.revision.paths())).map((each) =>
		lens.tools === undefined ? each : Lens.from({ ...each.toJSON(), tools: lens.tools }),
	);
	const versionOf = (name: string) =>
		Lens.select(lenses, config, changeset.revision.paths()).find(({ lens }) => lens.name === name)?.lens.version;
	const rows = owed(versionOf("correctness")!, versionOf("contracts") ?? "");
	const result = await reviewChangeset({
		harness,
		changeset,
		config,
		lenses,
		standards: await Standards.load(repo, policy, changeset.revision.paths()),
		models: fake.review,
		checks: ran,
		// With a policy, a band is read from the base's own files, which name none here.
		...(lens.level === undefined ? { policy } : {}),
		records,
		...(lensesStarted === undefined ? {} : { lensesStarted }),
		...(rows === undefined ? {} : { owed: { rows, hash, basis: null } }),
	});
	return { result, requests: requests[correctness]!, verifier: requests[verifierMarker]!, changeset };
}

async function account() {
	const root = await harness.root(context);
	const index = await harness.snapshot(ReviewIndex, root.id, context);
	const revision = Revision.key({
		base: gitIn(repo, "merge-base", "main", "feature"),
		head: gitIn(repo, "rev-parse", "feature"),
	});
	const input = JSON.parse(index!.reviews[revision]!.adjudication!.input) as AdjudicationTaskInput;
	return { checks: input.checks.map(({ name, status }) => ({ name, status })), allowSkip: input.allowSkip };
}

const listed = (messages: readonly { role: string; content: unknown }[]) =>
	JSON.stringify(messages.filter(({ role }) => role === "user").map(({ content }) => content));

describe("a review with an owed answer", { timeout: 60_000 }, () => {
	it("runs a lens on the file the answer owes it alone, and records a read of another", async () => {
		const { result, requests, changeset } = await review(
			(version) => [
				{ key: "src/a.ts", lens: "correctness", version, owed: true },
				{ key: "src/b.ts", lens: "correctness", version, owed: false },
			],
			[
				fauxAssistantMessage(fauxToolCall("read_diff", { paths: ["src/b.ts"] }), { stopReason: "toolUse" }),
				fauxAssistantMessage("Done."),
			],
		);

		expect(listed(requests[0]!)).toContain("src/a.ts");
		expect(listed(requests[0]!)).not.toContain("src/b.ts");
		expect(result.verdict.status).toBe("passed");
		const shown = (await records.list(changeset.id))
			.filter(({ kind }) => kind === "lens")
			.map(({ payload }) => (payload as LensPayload).delivery?.shown.map(({ path, policy }) => [path, policy]));
		// The read is stamped with the file's digest under the full selection, as a review with no answer stamps it.
		expect(shown).toContainEqual([["src/b.ts", expect.stringMatching(/^[0-9a-f]{64}$/)]]);
	});

	it("skips a lens the answer owes nothing as covered, and passes", async () => {
		const { result, requests } = await review((version) => [
			{ key: "src/a.ts", lens: "correctness", version, owed: false },
			{ key: "src/b.ts", lens: "correctness", version, owed: false },
		]);

		expect(requests).toEqual([]);
		expect(await account()).toEqual({
			checks: [
				...ran.map(({ name, status }) => ({ name, status })),
				{ name: "lens.correctness", status: "skipped" },
			],
			allowSkip: ["lens.correctness"],
		});
		expect(result.verdict.notRun).toContainEqual({
			name: "lens.correctness",
			status: "skipped",
			reason: "the owed answer owes it no file",
			cause: "covered",
		});
		expect(result.verdict.status).toBe("passed");
	});

	it("ends an earlier attempt's live lens run once the answer owes no lens a file, before it decides", async () => {
		const rows = (owed: boolean) => (version: string) =>
			["src/a.ts", "src/b.ts"].map((key) => ({ key, lens: "correctness", version, owed }));
		let asked = () => {};
		let release = () => {};
		const waiting = new Promise<void>((resolve) => {
			asked = resolve;
		});
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		// The first attempt's lens is still waiting on its model when the second attempt starts.
		const first = review(rows(true), [
			async () => {
				asked();
				await held;
				return fauxAssistantMessage("Done.");
			},
		]).catch((error: unknown) => error);
		try {
			await waiting;
			const root = await harness.root(context);
			const revision = Revision.key((await Changeset.resolve(repo, "main...feature")).revision);
			const entry = async () => (await harness.snapshot(ReviewIndex, root.id, context))!.reviews[revision]!;
			const live = (await entry()).task as TaskId;
			const { result } = await review(rows(false), [], "f".repeat(64), true);

			expect(result.verdict.status).toBe("passed");
			// The abort refuses whatever the run commits next, though its model answers.
			release();
			expect((await harness.waitForTask(live, context)).state.outcome.status).toBe("aborted");
			expect((await entry()).task).toBeUndefined();
		} finally {
			release();
			await first;
		}
	});

	it("keeps an earlier attempt's finished lens run named until a review that runs no lens decides", async () => {
		const rows = (owed: boolean) => (version: string) =>
			["src/a.ts", "src/b.ts"].map((key) => ({ key, lens: "correctness", version, owed }));
		await review(rows(true));
		const root = await harness.root(context);
		const revision = Revision.key((await Changeset.resolve(repo, "main...feature")).revision);
		const task = async () => (await harness.snapshot(ReviewIndex, root.id, context))!.reviews[revision]!.task;
		const finished = await task();
		const named: unknown[] = [];
		await review(rows(false), [], "f".repeat(64), true, async () => named.push(await task()));

		expect(finished).toBeDefined();
		expect(named).toEqual([finished]);
	});

	it("asks a lens again under another answer's hash, and attaches under the same", async () => {
		const rows = (version: string) => [{ key: "src/a.ts", lens: "correctness", version, owed: true }];
		const first = await review(rows, undefined, "e".repeat(64));
		const same = await review(rows, undefined, "e".repeat(64), true);
		const other = await review(rows, undefined, "f".repeat(64), true);
		const none = await review(() => undefined, undefined, undefined, true);

		expect([first, same, other, none].map(({ requests }) => requests.length)).toEqual([1, 0, 1, 1]);
	});

	it("asks the verifier again under another answer's hash", async () => {
		const rows = (version: string) => [{ key: "src/a.ts", lens: "correctness", version, owed: true }];
		const replies = () => [reported, fauxAssistantMessage("Done.")];
		const first = await review(rows, replies(), "e".repeat(64));
		const other = await review(rows, replies(), "f".repeat(64), true);

		expect(first.result.findings.map(({ ruleId }) => ruleId)).toEqual(["null-dereference"]);
		expect([first, other].map(({ verifier }) => verifier.length > 0)).toEqual([true, true]);
	});

	// The reader says what will do, the review shows it, and the reader must then count what the review recorded.
	describe("for a file the lens has read before", () => {
		const long = (edit: Record<number, string> = {}) =>
			`${Array.from({ length: 30 }, (_, index) => edit[index + 1] ?? `export const a${index + 1} = 2;`).join("\n")}\n`;
		const read = (paths: string[], more: object = {}) =>
			fauxAssistantMessage(fauxToolCall("read_diff", { paths, ...more }), { stopReason: "toolUse" });
		const done = fauxAssistantMessage("Done.");
		const commit = (files: Record<string, string>) => {
			writeFiles(repo, files);
			gitIn(repo, "add", "--all");
			gitIn(repo, "commit", "--quiet", "-m", "more");
			return gitIn(repo, "rev-parse", "feature");
		};

		// What the store's records owe now, as `melian review --owed-from` computes it.
		async function owing() {
			const changeset = await Changeset.resolve(repo, "main...feature");
			const policy = { kind: "revision", commit: changeset.revision.base } as const;
			const route = (id: string) => ({ model: `${fake.ref(id).provider}/${id}` });
			const config: MelianConfig = {
				...defaultConfig,
				tiers: { ...defaultConfig.tiers, full: ["guardrails", "static", "lens.correctness"] },
				models: { light: route("light"), medium: route("medium"), heavy: route("heavy") },
			};
			const paths = changeset.revision.paths();
			const floor = "careful" as const;
			const lenses = await ChangeLenses.read({
				changeset,
				lenses: await Lens.load(repo, policy, paths),
				config,
				tier: "full",
				policy,
				floor,
			});
			const set = RecordSet.of(await records.list(changeset.id), {
				counts: everyRecordCounts,
				payloads: reviewPayloads,
			});
			const policies = await FilePolicies.read({
				changeset,
				policy,
				lenses,
				config,
				standards: await Standards.load(repo, policy, paths),
				floor,
				named: new Set(["correctness"]),
				unchanged: new Map(),
			});
			return CoverageReader.of(set, changeset.id).read(await PresentChange.read(changeset, set), policies);
		}
		const shownAt = async (head: string) =>
			(await records.list((await Changeset.resolve(repo, "main...feature")).id))
				.filter(({ kind, revision }) => kind === "lens" && revision!.endsWith(head))
				.map(({ payload }) => payload as LensPayload)
				.at(-1)!;

		it("shows its new lines alone, and the reader then counts it read", async () => {
			commit({ "src/a.ts": long(), "src/b.ts": long() });
			await review(() => undefined, [read(["src/a.ts", "src/b.ts"]), done]);
			expect((await owing()).rows.map(({ owed }) => owed)).toEqual([false, false]);
			const head = commit({ "src/a.ts": long({ 20: "export const a20 = 3;" }) });
			const { rows } = await owing();
			expect(rows.map(({ key, owed, read }) => [key, owed, read?.length])).toEqual([
				["src/a.ts", true, 1],
				["src/b.ts", false, undefined],
			]);

			const { requests, result } = await review(() => [...rows], [read(["src/a.ts"]), done], "f".repeat(64), true);

			expect(listed(requests[0]!)).toContain("modified src/a.ts +30 -1, and since you last read it +1 -1");
			expect(listed(requests[0]!)).toContain("read_diff returns only the lines changed since");
			const tool = JSON.stringify(requests[1]!.filter(({ role }) => role === "toolResult"));
			expect(tool).toContain("only the lines changed since you last read it");
			expect(tool).toContain("+export const a20 = 3;");
			expect(tool).not.toContain("a19 = 2");
			expect(result.newLines).toBe(1);
			const { v, delivery } = await shownAt(head);
			expect(v).toBe(5);
			expect(delivery!.shown).toMatchObject([{ path: "src/a.ts", whole: true, since: rows[0]!.read![0]!.head }]);
			expect((await owing()).rows.map(({ owed }) => owed)).toEqual([false, false]);
			// A miss on such a line was seen and not reported, never one the lens was not shown.
			const changeset = await Changeset.resolve(repo, "main...feature");
			const { stages } = await TelemetryReader.open(storage).read(Revision.key(changeset.revision));
			const [stage] = stages.filter(({ name }) => name === "melian.lens");
			expect(stage!.read).toEqual([{ path: "src/a.ts", ranges: [[20, 20]] }]);
			expect(stage).not.toHaveProperty("diffRead");
		});

		it("adds every new line it was shown to the lines it read of the file", async () => {
			commit({ "src/a.ts": long() });
			await review(() => undefined, [read(["src/a.ts", "src/b.ts"]), done]);
			commit({ "src/a.ts": long({ 10: "a10;", 11: "a11;", 20: "a20;" }) });
			const { rows } = await owing();
			const file = fauxToolCall("read_file", { path: "src/a.ts", startLine: 14, maxLines: 2 });
			const more = fauxAssistantMessage(file, { stopReason: "toolUse" });
			await review(() => [...rows], [read(["src/a.ts"]), more, done], "f".repeat(64), true);
			const changeset = await Changeset.resolve(repo, "main...feature");
			const { stages } = await TelemetryReader.open(storage).read(Revision.key(changeset.revision));
			expect(stages.find(({ name }) => name === "melian.lens")!.read).toEqual([
				{
					path: "src/a.ts",
					ranges: [
						[10, 11],
						[14, 15],
						[20, 20],
					],
				},
			]);
		});

		it("says what was read of new lines read in part, and leaves the file owed", async () => {
			commit({ "src/a.ts": long(), "src/b.ts": long() });
			await review(() => undefined, [read(["src/a.ts", "src/b.ts"]), done]);
			const edits = { 10: "export const a10 = 3;", 20: "export const a20 = 3;" };
			const head = commit({ "src/a.ts": long(edits) });
			const { rows } = await owing();
			const { result } = await review(
				() => [...rows],
				[read(["src/a.ts"], { startLine: 3 }), done, done],
				"f".repeat(64),
				true,
			);
			const { delivery } = await shownAt(head);
			expect(delivery!.shown).toMatchObject([{ path: "src/a.ts", whole: false, since: rows[0]!.read![0]!.head }]);
			expect(result.newLines).toBe(1);
			const [owed] = (await owing()).rows;
			expect([owed!.owed, owed!.reasons]).toEqual([true, ["fileChanged", "partial"]]);
			const changeset = await Changeset.resolve(repo, "main...feature");
			const { stages } = await TelemetryReader.open(storage).read(Revision.key(changeset.revision));
			expect(stages.find(({ name }) => name === "melian.lens")).not.toHaveProperty("read");
		});

		it.each([
			["the lens then fails", "lensFailed", [refusal("the request was malformed")], {}],
			[
				"every model then reaches its limit",
				"allModelsFailed",
				Array.from({ length: 4 }, () =>
					refusal('429 {"error":{"type":"subscription_sharing_usage_limit_exceeded"}}'),
				),
				{},
			],
			["its verifier then fails", "verifierFailed", [reported, done], { verifier: "refuses" }],
		] as const)("counts the files shown so when %s", async (_, code, replies, lens) => {
			commit({ "src/a.ts": long() });
			await review(() => undefined, [read(["src/a.ts", "src/b.ts"]), done]);
			commit({ "src/a.ts": long({ 20: "export const a20 = 3;" }) });
			const { rows } = await owing();
			const error = await review(
				() => [...rows],
				[read(["src/a.ts"]), ...replies],
				"f".repeat(64),
				true,
				undefined,
				lens,
			).catch((thrown: ReviewError) => thrown);
			expect(error).toMatchObject({ code, newLines: 1 });
		});

		it("counts a file once, however many lenses were shown its new lines alone", async () => {
			const before = commit({ "src/a.ts": long(), "src/b.ts": long() });
			commit({ "src/a.ts": long({ 20: "export const a20 = 3;" }), "src/b.ts": long({ 9: "export const a9 = 3;" }) });
			const row = (lens: string, version: string, key: string): OwedRow => ({
				...{ key, lens, version, owed: true },
				read: [{ commit: before, head: { mode: "100644", oid: gitIn(repo, "rev-parse", `${before}:${key}`) } }],
			});
			const { result } = await review(
				(correctness, contracts) => [
					row("correctness", correctness, "src/a.ts"),
					row("correctness", correctness, "src/b.ts"),
					row("contracts", contracts, "src/a.ts"),
				],
				[read(["src/a.ts"]), read(["src/b.ts"]), done],
				undefined,
				false,
				undefined,
				{ contracts: true },
			);
			expect(result.newLines).toBe(2);
		});

		// Two files, each read at the commit before the last, whatever the store holds.
		async function step(lens: Parameters<typeof review>[5]) {
			const body = (value: string) =>
				`export function one() {\n\treturn 1;\n}\n\nexport function two() {\n\treturn ${value};\n}\n${long().replaceAll("export", "// export")}`;
			const before = commit({ "src/a.ts": body("2"), "src/b.ts": body("2") });
			commit({ "src/a.ts": body("3"), "src/b.ts": body("3") });
			const rows = (version: string): OwedRow[] =>
				["src/a.ts", "src/b.ts"].map((key) => ({
					key,
					lens: "correctness",
					version,
					owed: true,
					read: [{ commit: before, head: { mode: "100644", oid: gitIn(repo, "rev-parse", `${before}:${key}`) } }],
				}));
			return review(rows, [read(["src/a.ts", "src/b.ts"]), done], undefined, false, undefined, lens);
		}

		it("quotes the functions around the new lines alone, at a level that reads functions, and counts each file", async () => {
			const deep = await step({ level: "deep" });
			const prompt = listed(deep.requests[0]!);
			expect(prompt).toMatch(/src\/a\.ts:\d+-\d+ two/);
			expect(prompt).toMatch(/src\/b\.ts:\d+-\d+ two/);
			expect(prompt).not.toMatch(/\d one/);
			expect(deep.result.newLines).toBe(2);
		});

		it("quotes no function at a level that reads hunks", async () => {
			expect(listed((await step({})).requests[0]!)).not.toMatch(/ two/);
		});

		it("shows a lens with no tools every diff whole, since it cannot ask for the rest", async () => {
			const { requests, result } = await step({ tools: [] });
			expect(listed(requests[0]!)).toContain("+export function one()");
			expect(result.newLines).toBe(0);
		});

		it("records the whole diff once the lens asked for it, and nothing it started from", async () => {
			commit({ "src/a.ts": long() });
			await review(() => undefined, [read(["src/a.ts", "src/b.ts"]), done]);
			const head = commit({ "src/a.ts": long({ 20: "export const a20 = 3;" }) });
			const { rows } = await owing();
			const { requests, result } = await review(
				() => [...rows],
				[read(["src/a.ts"]), read(["src/a.ts"], { whole: true }), done],
				"f".repeat(64),
				true,
			);
			expect(JSON.stringify(requests[2]!)).toContain("a19 = 2");
			const { v, delivery } = await shownAt(head);
			expect(v).toBe(4);
			expect(delivery!.shown[0]).toMatchObject({ path: "src/a.ts", whole: true });
			expect(delivery!.shown[0]).not.toHaveProperty("since");
			expect(result.newLines).toBe(0);
		});

		it("leaves the file owed when the lens read none of its new lines", async () => {
			commit({ "src/a.ts": long(), "src/b.ts": long() });
			await review(() => undefined, [read(["src/a.ts", "src/b.ts"]), done]);
			commit({ "src/a.ts": long({ 20: "export const a20 = 3;" }) });
			const { rows } = await owing();
			await review(() => [...rows], [done, done], "f".repeat(64), true);
			expect((await owing()).rows.map(({ owed, read }) => [owed, read?.length])).toEqual([
				[true, 1],
				[false, undefined],
			]);
		});

		it("shows every diff whole to a review that acts on no answer", async () => {
			commit({ "src/a.ts": long() });
			await review(() => undefined, [read(["src/a.ts", "src/b.ts"]), done]);
			commit({ "src/a.ts": long({ 20: "export const a20 = 3;" }) });
			const { requests, result } = await review(() => undefined, [done, done], undefined, true);
			expect(listed(requests[0]!)).not.toContain("since you last read it");
			expect(result.newLines).toBe(0);
		});
	});

	it("runs every lens over every file without an answer", async () => {
		const { requests } = await review(() => undefined);

		expect(listed(requests[0]!)).toContain("src/a.ts");
		expect(listed(requests[0]!)).toContain("src/b.ts");
	});
});
