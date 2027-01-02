import { rmSync } from "node:fs";
import {
	type AccountPayload,
	Changeset,
	type CheckRecord,
	defaultConfig,
	Lens,
	type LensSettings,
	type MelianConfig,
	MemoryRecordStore,
	type ModelRoute,
	ReviewPlan,
	Revision,
	reviewPayloads,
} from "@melian-agent/core";
import {
	backgroundContext as context,
	createMemoryStorage,
	type Harness,
	type Message,
	openReviewHarness,
	planInputs,
	readFindings,
	readProvenance,
	recordDismissal,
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
	systemPromptOf,
} from "@melian-agent/pipeline/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VerdictDocument } from "../src/adjudication.ts";
import { LensDocument } from "../src/lens-tools.ts";
import { ReviewIndex } from "../src/review-index.ts";
import { ModelUsageDocument } from "../src/token-usage.ts";
import { readExported } from "./fixtures/read-exported.ts";
import { baseAndHead, gitIn, isolatedGitEnv, lines } from "./fixtures/repo.ts";
import { twoLensTiers, withBudget } from "./fixtures/review-scenario.ts";

const correctness = "You are the correctness reviewer";

// The one finding a reporting model's correctness lens reports, on the line the change rewrites.
const wrongResult = {
	file: "src/a.ts",
	line: 1,
	rule: "wrong-result",
	severity: "P2",
	explanation: { what: "a is 2 now.", why: "This change rewrote it.", fix: "Restore 1." },
	failureScenario: "Reading a returns 2 where every caller expects 1.",
	evidence: [{ file: "src/a.ts", line: 1, role: "cause" }],
};
const contracts = "You are the contracts reviewer";

let repo: string;
let fake: FakeModels;
let harness: Harness;
let storage: ReturnType<typeof createMemoryStorage>;
let lenses: Lens[];
let heavy: string;
let backup: string;

beforeEach(async () => {
	for (const [key, value] of Object.entries(isolatedGitEnv)) vi.stubEnv(key, value);
	repo = baseAndHead({ "src/a.ts": lines("export const a = 1;") }, { "src/a.ts": lines("export const a = 2;") });
	fake = createFakeModels({ models: [{ id: "orchestrator" }, { id: "heavy" }, { id: "backup" }] });
	heavy = `${fake.ref("heavy").provider}/heavy`;
	backup = `${fake.ref("backup").provider}/backup`;
	storage = createMemoryStorage();
	harness = (await openReviewHarness(storage, fake.review, { retry: false })).harness;
	await harness.root(context, { agent: { model: fake.ref("orchestrator") } });
	lenses = await Lens.load(repo, { kind: "revision", commit: gitIn(repo, "rev-parse", "main") }, ["src/a.ts"]);
});

afterEach(async () => {
	await harness.close(context);
	vi.unstubAllEnvs();
	rmSync(repo, { recursive: true, force: true });
});

// A review whose committed melian.yaml routes heavy as `committed`, with melian.local.yaml routing it to `local`, or,
// with `light`, moving both lenses to a light tier it routes to that model.
async function planned(
	committed: ModelRoute,
	local?: string,
	options: {
		light?: string;
		lightFallbacks?: string[];
		fails?: string;
		afterBudget?: boolean;
		secondFailure?: string;
		noLogin?: boolean;
		reports?: string;
		rerun?: boolean;
		contractsPaths?: string[];
	} = {},
) {
	const { light } = options;
	const moved: Record<string, LensSettings> =
		light === undefined ? {} : { correctness: { tier: "light" }, contracts: { tier: "light" } };
	const config: MelianConfig = {
		...defaultConfig,
		tiers: twoLensTiers,
		lenses: {
			...moved,
			...(options.contractsPaths === undefined
				? {}
				: { contracts: { ...moved.contracts, paths: options.contractsPaths } }),
		},
		models: {
			heavy: local === undefined ? committed : { ...committed, model: local },
			...(light === undefined ? {} : { light: { model: light, fallbacks: options.lightFallbacks ?? [] } }),
		},
	};
	const { catalog, credentials } = await planInputs(fake.review);
	const plan = ReviewPlan.resolve({
		config,
		routes: {
			committed: { heavy: committed },
			overridden: {
				...(local === undefined ? {} : { heavy: "melian.local.yaml" }),
				...(light === undefined ? {} : { light: "melian.local.yaml" }),
			},
			lensTiers: {},
			retiered: Object.fromEntries(Object.keys(moved).map((name) => [name, "melian.local.yaml"])),
		},
		catalog: options.noLogin ? [...catalog, { ...catalog[0]!, provider: "other", id: "first" }] : catalog,
		credentials,
		lenses,
		checks: ["lens.correctness", "lens.contracts"],
	});
	const changeset = await Changeset.resolve(repo, "main...feature");
	const answered: string[] = [];
	let read = false;
	const answer = (messages: readonly Message[], modelId: string) => {
		answered.push(modelId);
		if (options.afterBudget && systemPromptOf(messages).includes(correctness)) {
			if (!read) {
				read = true;
				return fauxAssistantMessage(
					[fauxToolCall("read_file", { path: "src/a.ts" }), fauxToolCall("read_file", { path: "src/a.ts" })],
					{ stopReason: "toolUse" },
				);
			}
			return fauxAssistantMessage("", { stopReason: "error", errorMessage: "503 overloaded_error" });
		}
		if (modelId === options.secondFailure)
			return fauxAssistantMessage("", { stopReason: "error", errorMessage: "401 unauthorized" });
		if (modelId === options.fails)
			return fauxAssistantMessage("", { stopReason: "error", errorMessage: "503 overloaded_error" });
		const reporting = modelId === options.reports && systemPromptOf(messages).includes(correctness);
		if (reporting && !messages.some((message) => message.role === "toolResult")) {
			return fauxAssistantMessage(fauxToolCall("report_finding", wrongResult), { stopReason: "toolUse" });
		}
		return fauxAssistantMessage("No findings.");
	};
	scriptConversations(fake, [
		{ match: correctness, replies: [answer, answer, answer] },
		{ match: contracts, replies: [answer, answer, answer] },
	]);
	const review = await reviewChangeset({
		harness,
		changeset,
		config,
		lenses,
		standards: [],
		models: fake.review,
		plan,
		rerun: options.rerun === true,
		checks: [
			{ name: "guardrails", status: "ran" },
			{ name: "static.biome", status: "ran" },
			{ name: "static.tsc", status: "ran" },
			{ name: "decisions.fast", status: "skipped", reason: "no decision provider is configured" },
			// The host's record of a lens gives way to the lens step's, as without a plan.
			{ name: "lens.correctness", status: "skipped", reason: "lenses run in the review" },
		],
	});
	const root = (await harness.root(context)).id;
	const provenance = await readProvenance(harness, root, Revision.key(changeset.revision), context);
	return { plan, review, answered, provenance };
}

describe("reviewChangeset with a plan", () => {
	it.each([
		[true, "no login"],
		[false, "not in the catalogue"],
	] as const)("explains why the first model was skipped (%s)", async (noLogin, cause) => {
		const { review, plan } = await planned({ model: "other/first", fallbacks: [backup] }, undefined, { noLogin });
		expect(review.verdict.status).toBe("passed");
		expect(plan.warnings()).toContain(
			`heavy runs ${backup}, which the committed route accepts, since other/first ${noLogin ? "has no credentials" : "is not in the catalogue"}`,
		);
		const revision = Revision.key((await Changeset.resolve(repo, "main...feature")).revision);
		const telemetry = await TelemetryReader.open(storage).read(revision);
		expect(telemetry.modelLines()).toEqual([
			`Fallback for contracts, correctness. other/first (${cause}), finished on ${backup}.`,
		]);
	});

	it("never reports a finish when both models failed after the tools budget ended", async () => {
		lenses = lenses.map((lens) => (lens.name === "correctness" ? withBudget(lens, { tools: 1 }) : lens));
		await expect(
			planned({ model: heavy, fallbacks: [backup] }, undefined, { afterBudget: true }),
		).rejects.toMatchObject({ code: "allModelsFailed" });
		const revision = Revision.key((await Changeset.resolve(repo, "main...feature")).revision);
		const telemetry = await TelemetryReader.open(storage).read(revision);
		const run = telemetry.stages.find((s) => s.subject.startsWith("correctness@"))!;
		expect(run.outcome).toBe("ended");
		expect(run.usage?.requests?.at(-1)?.model).toBe(backup);
		expect(telemetry.modelLines()).toEqual([]);
	});

	it.each([
		["no_model", "401 unauthorized", "login refused"],
		["model_error", undefined, "unknown"],
		["model_error", { code: "private" }, "unknown"],
	] as const)("reads an unanswered %s with detail %j before the fallback answered", async (reason, detail, cause) => {
		await planned({ model: heavy, fallbacks: [backup] }, undefined, { fails: "heavy" });
		const revision = Revision.key((await Changeset.resolve(repo, "main...feature")).revision);
		const scan = storage.scanSubmissions.bind(storage);
		vi.spyOn(storage, "scanSubmissions").mockImplementation(async (...args) => {
			const page = await scan(...args);
			return {
				...page,
				items: page.items.map((item) =>
					item.type === "input" && item.status === "unanswered" ? { ...item, reason, detail } : item,
				),
			};
		});
		const telemetry = await TelemetryReader.open(storage).read(revision);
		expect(telemetry.modelLines()).toEqual([
			`Fallback for contracts, correctness. ${heavy} (${cause}), finished on ${backup}.`,
		]);
	});

	it.each([true, false])("ignores an aborted submission before a fallback (model failure: %s)", async (failed) => {
		await planned({ model: heavy, fallbacks: [backup] }, undefined, { fails: "heavy" });
		const revision = Revision.key((await Changeset.resolve(repo, "main...feature")).revision);
		const scan = storage.scanSubmissions.bind(storage);
		vi.spyOn(storage, "scanSubmissions").mockImplementation(async (...args) => {
			const page = await scan(...args);
			const items: (typeof page.items)[number][] = [];
			for (const item of page.items) {
				if (item.type !== "input" || item.status !== "unanswered") {
					items.push(item);
					continue;
				}
				items.push({ ...item, reason: "aborted", detail: "503 overloaded_error" });
				if (failed) items.push({ ...item, reason: "model_error", detail: "401 unauthorized" });
			}
			return { ...page, items };
		});
		const telemetry = await TelemetryReader.open(storage).read(revision);
		expect(telemetry.modelLines()).toEqual(
			failed ? [`Fallback for contracts, correctness. ${heavy} (login refused), finished on ${backup}.`] : [],
		);
	});

	it("reads the model that answered even when compaction on the first model finishes last", async () => {
		await planned({ model: heavy, fallbacks: [backup] }, undefined, { fails: "heavy" });
		const revision = Revision.key((await Changeset.resolve(repo, "main...feature")).revision);
		const reader = TelemetryReader.open(storage);
		const rows = (await reader.read(revision)).stages.filter((stage) => stage.name === "melian.lens");
		expect(rows).toHaveLength(2);
		await harness.commit(async (tx) => {
			for (const { conversation, usage } of rows) {
				const doc = await tx.doc(
					ModelUsageDocument,
					conversation as Parameters<Harness["conversation"]>[0],
					`conversation:${conversation}`,
					null,
				);
				doc.requests!.push(structuredClone(usage!.requests![0]!));
				await tx.appendEntry(conversation as Parameters<Harness["conversation"]>[0], {
					kind: "pi.compaction",
					model: [{ role: "user", content: "Late summary", timestamp: Date.now() }],
				});
			}
		}, context);
		const telemetry = await reader.read(revision);
		expect(
			telemetry.stages
				.filter((stage) => stage.name === "melian.lens")
				.map((stage) => stage.usage?.requests?.at(-1)?.model),
		).toEqual([heavy, heavy]);
		expect(telemetry.modelLines()).toEqual([
			`Fallback for contracts, correctness. ${heavy} (temporary), finished on ${backup}.`,
		]);
	});

	it("does not infer a finish from usage when the answer is missing or is no assistant reply", async () => {
		await planned({ model: heavy, fallbacks: [backup] }, undefined, { fails: "heavy" });
		const revision = Revision.key((await Changeset.resolve(repo, "main...feature")).revision);
		const reader = TelemetryReader.open(storage);
		expect((await reader.read(revision)).modelLines()).toHaveLength(1);
		const scan = storage.scanEntries.bind(storage);
		const entries = vi.spyOn(storage, "scanEntries");
		for (const missing of [true, false]) {
			entries.mockImplementation(async (...args) => {
				const page = await scan(...args);
				return {
					...page,
					items: missing
						? []
						: page.items.map((item) => ({
								...item,
								model: [{ role: "user" as const, content: "not an answer", timestamp: 1 }],
							})),
				};
			});
			expect((await reader.read(revision)).modelLines()).toEqual([]);
		}
	});

	it("retains the skipped preference when only a sibling lens changes", async () => {
		const route = { model: "other/first", fallbacks: [backup] };
		await planned(route, undefined, { noLogin: true });
		lenses = lenses.map((lens) =>
			lens.name === "correctness"
				? Lens.from({ ...lens.toJSON(), instructions: `${lens.instructions} Look again.` })
				: lens,
		);
		const { answered } = await planned(route, undefined, { noLogin: true });
		expect(answered).toEqual(["backup"]);
		const revision = Revision.key((await Changeset.resolve(repo, "main...feature")).revision);
		const telemetry = await TelemetryReader.open(storage).read(revision);
		expect(telemetry.stages.find((s) => s.subject.startsWith("contracts@"))).toMatchObject({
			reused: true,
			fallback: {
				check: "lens.contracts",
				role: "lens",
				wanted: "other/first",
				finished: backup,
				cause: "no login",
			},
		});
		expect(telemetry.modelLines()).toEqual([
			`Fallback for contracts, correctness. other/first (no login), finished on ${backup}.`,
		]);
	});

	it("counts both lenses when the accepted fallback answers and names both in the report", async () => {
		const { review } = await planned(
			{ model: heavy, fallbacks: [`${fake.ref("orchestrator").provider}/orchestrator`, backup] },
			undefined,
			{ fails: "heavy", secondFailure: "orchestrator" },
		);
		expect(review.verdict.status).toBe("passed");
		const revision = Revision.key((await Changeset.resolve(repo, "main...feature")).revision);
		const telemetry = await TelemetryReader.open(storage).read(revision);
		expect(telemetry.report().stages.flatMap((stage) => stage.fallback ?? [])).toEqual(
			["contracts", "correctness"].map((name) => ({
				check: `lens.${name}`,
				role: "lens",
				wanted: heavy,
				finished: backup,
				cause: "temporary",
			})),
		);
		expect(telemetry.modelLines()).toEqual([
			`Fallback for contracts, correctness. ${heavy} (temporary), finished on ${backup}.`,
		]);
	});

	it("stores each lens's accepted model lineage in publication details", async () => {
		const { review, answered } = await planned({ model: heavy, accept: [heavy, backup] }, backup);
		expect(answered).toEqual(["backup", "backup"]);
		expect(review.verdict.status).toBe("passed");
		const root = await harness.root(context);
		const revision = Revision.key((await Changeset.resolve(repo, "main...feature")).revision);
		const stored = await harness.snapshot(VerdictDocument, root.id, context);
		const lineage = `on ${backup}, set by melian.local.yaml, where policy wants ${heavy} and accepts ${backup}`;
		expect(stored?.details?.[revision]?.lenses.map(({ name, lineage }) => ({ name, lineage }))).toEqual([
			{ name: "contracts", lineage },
			{ name: "correctness", lineage },
		]);
	});

	it("runs each lens on the plan's route, records the lineage of one a preference file moved, and keeps the plan", async () => {
		const { plan, review, answered, provenance } = await planned({ model: heavy, accept: [heavy] }, backup);

		expect(answered).toEqual(["backup", "backup"]);
		const lineage = { model: backup, wanted: heavy, by: "melian.local.yaml", outside: true };
		expect(review.verdict.status).toBe("passed");
		expect(review.verdict.ran).toEqual(
			expect.arrayContaining([
				{
					name: "lens.contracts",
					version: lenses.find(({ name }) => name === "contracts")!.version,
					status: "ran",
					level: "careful",
					lineage,
				},
				{
					name: "lens.correctness",
					version: lenses.find(({ name }) => name === "correctness")!.version,
					status: "ran",
					level: "careful",
					lineage,
				},
			]),
		);
		expect(review.verdict.render()).toContain("2 checks left the committed routes:");
		expect(provenance?.plan).toEqual(plan.toJSON());
		expect(ReviewPlan.from(provenance!.plan!).summary()).toContain(`heavy runs ${backup}, set by melian.local.yaml`);
	});

	it("fails every lens on a tier policy refuses without asking a model, so the verdict is not reviewed", async () => {
		const { review, answered } = await planned({ model: heavy, accept: [heavy], acceptOverridden: false }, backup);

		expect(answered).toEqual([]);
		expect(review.verdict.status).toBe("not-reviewed");
		const reason = `models.heavy.acceptOverridden is false, and melian.local.yaml puts it on ${backup}, which models.heavy.accept does not list`;
		const lineage = { model: backup, wanted: heavy, by: "melian.local.yaml", outside: true };
		expect(review.verdict.notRun.filter((check) => check.name.startsWith("lens."))).toEqual([
			{
				name: "lens.correctness",
				version: lenses.find(({ name }) => name === "correctness")!.version,
				status: "failed",
				level: "careful",
				reason,
				lineage,
			},
			{
				name: "lens.contracts",
				version: lenses.find(({ name }) => name === "contracts")!.version,
				status: "failed",
				level: "careful",
				reason,
				lineage,
			},
		]);
		const changeset = await Changeset.resolve(repo, "main...feature");
		expect(
			(await TelemetryReader.open(storage).read(Revision.key(changeset.revision)))
				.runDetails()
				.stages.filter(({ name }) => name.startsWith("lens "))
				.map(({ name, outcome }) => ({ name, outcome }))
				.sort((a, b) => a.name.localeCompare(b.name)),
		).toEqual([
			{ name: "lens contracts", outcome: "failed" },
			{ name: "lens correctness", outcome: "failed" },
		]);
	});

	it("fails every lens on a tier whose accepted models have no credentials under unavailable: fail, asking no model", async () => {
		const { review, answered } = await planned({
			model: "nowhere/opus",
			accept: ["nowhere/opus"],
			unavailable: "fail",
		});

		expect(answered).toEqual([]);
		expect(review.verdict.status).toBe("not-reviewed");
		const reason =
			"none of nowhere/opus, which models.heavy accepts, has credentials, and models.heavy.unavailable is fail";
		expect(review.verdict.notRun.filter((check) => check.name.startsWith("lens."))).toEqual([
			{
				name: "lens.correctness",
				version: lenses.find(({ name }) => name === "correctness")!.version,
				status: "failed",
				level: "careful",
				reason,
			},
			{
				name: "lens.contracts",
				version: lenses.find(({ name }) => name === "contracts")!.version,
				status: "failed",
				level: "careful",
				reason,
			},
		]);
	});

	it("keeps a lens a preference file moved to another tier under its committed tier's policy", async () => {
		const { review, answered } = await planned(
			{ model: heavy, accept: [heavy], acceptOverridden: false },
			undefined,
			{
				light: backup,
			},
		);

		expect(answered).toEqual([]);
		expect(review.verdict.status).toBe("not-reviewed");
		const reason = `lenses.correctness.tier moves it from heavy to light, and models.heavy.acceptOverridden is false; light runs ${backup}, which models.heavy.accept does not list`;
		expect(review.verdict.notRun.find((check) => check.name === "lens.correctness")).toEqual({
			name: "lens.correctness",
			version: lenses.find(({ name }) => name === "correctness")!.configured({ tier: "light" }).version,
			status: "failed",
			level: "careful",
			reason,
			lineage: {
				model: backup,
				wanted: heavy,
				by: "melian.local.yaml",
				moved: { by: "melian.local.yaml", from: "heavy", to: "light" },
				outside: true,
			},
		});
	});

	it("runs the lenses again under another plan, and records only the lineage of the route that ran", async () => {
		const first = await planned({ model: heavy, accept: [heavy] }, backup);
		const second = await planned({ model: heavy, accept: [heavy] });

		expect(first.answered).toEqual(["backup", "backup"]);
		expect(second.answered).toEqual(["heavy", "heavy"]);
		const lenses = second.review.verdict.ran?.filter((check) => check.name.startsWith("lens.")) ?? [];
		expect(lenses).toHaveLength(2);
		expect(lenses.every((check) => check.lineage === undefined)).toBe(true);
	});

	it("records the fallback a lens finished on, outside accept, when its accepted model failed", async () => {
		const { review, answered } = await planned({ model: heavy, fallbacks: [backup], accept: [heavy] }, undefined, {
			fails: "heavy",
		});

		expect([...answered].sort()).toEqual(["backup", "backup", "heavy", "heavy"]);
		const lineage = { model: backup, wanted: heavy, by: "melian.yaml", outside: true };
		expect(review.verdict.ran).toEqual(
			expect.arrayContaining([
				{
					name: "lens.contracts",
					version: lenses.find(({ name }) => name === "contracts")!.version,
					status: "ran",
					level: "careful",
					lineage,
				},
				{
					name: "lens.correctness",
					version: lenses.find(({ name }) => name === "correctness")!.version,
					status: "ran",
					level: "careful",
					lineage,
				},
			]),
		);
	});

	it("records a lens on a refused tier whose paths the change does not touch as skipped, not failed", async () => {
		const { review, answered } = await planned({ model: heavy, accept: [heavy], acceptOverridden: false }, backup, {
			contractsPaths: ["docs/**"],
		});

		expect(answered).toEqual([]);
		const record = (name: string) =>
			[...review.verdict.notRun, ...(review.verdict.ran ?? [])].find((check) => check.name === name);
		expect(record("lens.correctness")).toMatchObject({ status: "failed" });
		expect(record("lens.contracts")).toEqual({ name: "lens.contracts", status: "skipped", reason: "no paths" });
	});

	it("runs again under --rerun a lens the plan failed for finishing on a refused fallback", async () => {
		// Each lens moves to light, whose route starts inside heavy's accept and falls back outside it.
		const committed = { model: heavy, accept: [heavy], acceptOverridden: false };
		const options = { light: heavy, lightFallbacks: [backup], fails: "heavy" };
		const first = await planned(committed, undefined, options);
		const again = await planned(committed, undefined, { ...options, rerun: true });

		expect([...first.answered].sort()).toEqual(["backup", "backup", "heavy", "heavy"]);
		expect(first.review.verdict.notRun.find((check) => check.name === "lens.correctness")).toMatchObject({
			status: "failed",
			reason: expect.stringContaining(`light runs ${backup}, which models.heavy.accept does not list`),
		});
		// The stored outcome says done, but the plan refuses the model it finished on, so --rerun does not reuse it.
		expect([...again.answered].sort()).toEqual(["backup", "backup", "heavy", "heavy"]);
		const changeset = await Changeset.resolve(repo, "main...feature");
		expect(
			(await TelemetryReader.open(storage).read(Revision.key(changeset.revision)))
				.runDetails()
				.stages.filter(({ name }) => name.startsWith("lens "))
				.map(({ name, outcome }) => ({ name, outcome }))
				.sort((a, b) => a.name.localeCompare(b.name)),
		).toEqual([
			{ name: "lens contracts", outcome: "failed" },
			{ name: "lens correctness", outcome: "failed" },
		]);
	});

	it("matches legacy check records to conversations by name when their versions are absent", async () => {
		await planned({ model: heavy });
		const { revision } = await Changeset.resolve(repo, "main...feature");
		const root = await harness.root(context);
		const id = (await harness.snapshot(ReviewIndex, root.id, context))!.reviews[Revision.key(revision)]!.adjudication!
			.task;
		const task = storage.task.bind(storage);
		vi.spyOn(storage, "task").mockImplementation(async (wanted, readContext) => {
			const record = await task(wanted, readContext);
			if (wanted !== id || record === undefined) return record;
			return {
				...record,
				input: {
					checks: [
						{ name: "lens.contracts", status: "failed" },
						{ name: "lens.correctness", status: "ran" },
					],
				},
			};
		});
		const run = (await TelemetryReader.open(storage).read(Revision.key(revision))).runDetails();
		expect(
			run.stages.filter(({ name }) => name.startsWith("lens ")).map(({ name, outcome }) => ({ name, outcome })),
		).toEqual([
			{ name: "lens contracts", outcome: "failed" },
			{ name: "lens correctness", outcome: "ran" },
		]);
	});

	it("reads only the sightings of the run on the route the review ran, not an earlier run's", async () => {
		const first = await planned({ model: heavy, accept: [heavy] }, backup, { reports: "backup" });
		const second = await planned({ model: heavy, accept: [heavy] });

		expect(first.review.verdict.attention().map((finding) => finding.ruleId)).toEqual(["wrong-result"]);
		expect(second.answered).toEqual(["heavy", "heavy"]);
		expect(second.review.findings).toEqual([]);
		expect(second.review.verdict.attention()).toEqual([]);
		expect(second.review.verdict.status).toBe("passed");
	});

	it("keeps a dismissal when a replacement run reports the finding again", async () => {
		const first = await planned({ model: heavy, accept: [heavy] }, backup, { reports: "backup" });
		const [finding] = first.review.verdict.attention();
		const revision = (await Changeset.resolve(repo, "main...feature")).revision;
		const dismissal = {
			by: "Maintainer <m@melian.invalid>",
			reason: "a is meant to be 2",
			at: "2026-10-05T00:00:00.000Z",
			kind: "false-positive" as const,
		};
		await recordDismissal({ harness, revision, id: finding!.properties.id, dismissal, repoRoot: repo });

		// Another route replaces the run, dropping its sightings, and reports the same finding afresh.
		const again = await planned({ model: heavy, accept: [heavy] }, undefined, { reports: "heavy" });

		expect(again.answered).toContain("heavy");
		expect(again.review.findings.map((each) => each.properties.id)).toEqual([finding!.properties.id]);
		expect(again.review.verdict.attention()).toEqual([]);
		expect(again.review.verdict.dismissed.map((each) => each.properties.dismissal?.reason)).toEqual([
			"a is meant to be 2",
		]);
	});

	it("drops an earlier run's sightings even when a review that selected no lens left the index naming no run", async () => {
		await planned({ model: heavy, accept: [heavy] }, backup, { reports: "backup" });
		// A review of the fast tier selects no lens, and rewrites the revision's entry without a lens task.
		const changeset = await Changeset.resolve(repo, "main...feature");
		const config: MelianConfig = { ...defaultConfig, tiers: twoLensTiers, models: { heavy: { model: heavy } } };
		await reviewChangeset({
			harness,
			changeset,
			config,
			lenses,
			standards: [],
			models: fake.review,
			tier: "fast",
			checks: [
				{ name: "guardrails", status: "ran" },
				{ name: "static.biome", status: "ran" },
				{ name: "static.tsc", status: "ran" },
				{ name: "decisions.fast", status: "skipped", reason: "no decision provider is configured" },
			],
		});
		const root = await harness.root(context);
		const revision = Revision.key(changeset.revision);
		expect((await harness.snapshot(ReviewIndex, root.id, context))?.reviews[revision]?.task).toBeUndefined();

		const again = await planned({ model: heavy, accept: [heavy] });

		expect(again.answered).toEqual(["heavy", "heavy"]);
		expect(again.review.verdict.attention()).toEqual([]);
	});

	it("treats an index entry from before routes joined its key as stale, and copies the runs its task answered", async () => {
		const first = await planned({ model: heavy, accept: [heavy] }, undefined, { reports: "heavy" });
		// The entry as review index version 2 stored it: each lens by name and version, with no route or request.
		const root = await harness.root(context);
		const revision = Revision.key((await Changeset.resolve(repo, "main...feature")).revision);
		const before = (await harness.snapshot(ReviewIndex, root.id, context))!.reviews[revision]!.task;
		await root.commit(async (tx) => {
			const index = await tx.doc(ReviewIndex, root.id);
			const entry = index.reviews[revision]!;
			index.reviews[revision] = { ...entry, lenses: entry.lenses.map((lens) => lens.split(" request ")[0]!) };
		}, context);

		const again = await planned({ model: heavy, accept: [heavy] });

		const after = (await harness.snapshot(ReviewIndex, root.id, context))!.reviews[revision]!.task;
		expect(after).not.toBe(before);
		expect(again.answered).toEqual([]);
		expect(again.review.verdict.attention().map(({ id }) => id)).toEqual(
			first.review.verdict.attention().map(({ id }) => id),
		);
		expect(first.review.verdict.attention()).toHaveLength(1);
	});

	it("runs the committed route with no lineage when the preference file stays on it", async () => {
		const { review, answered } = await planned({ model: heavy, fallbacks: [backup] });

		expect(answered).toEqual(["heavy", "heavy"]);
		expect(review.verdict.ran?.every((check) => check.lineage === undefined)).toBe(true);
	});
});

describe("a lens run a later review replaced", () => {
	// Holds the correctness lens in its first model request, replaces its run in the review index, as a later review's
	// commit does before it aborts the run, then lets the request answer with a report. With `stripTask`, the lens
	// conversations' policies lose their task, as one an older Melian spawned never had it.
	async function reportAfterReplacement(stripTask: boolean, named: number | undefined) {
		let release = () => {};
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		let reached = () => {};
		const asked = new Promise<void>((resolve) => {
			reached = resolve;
		});
		const requests = scriptConversations(fake, [
			{
				match: correctness,
				replies: [
					async () => {
						reached();
						await held;
						return fauxAssistantMessage(fauxToolCall("report_finding", wrongResult), { stopReason: "toolUse" });
					},
					fauxAssistantMessage("Done."),
				],
			},
			{ match: contracts, replies: [fauxAssistantMessage("No findings.")] },
		]);
		const changeset = await Changeset.resolve(repo, "main...feature");
		const config: MelianConfig = { ...defaultConfig, tiers: twoLensTiers, models: { heavy: { model: heavy } } };
		const running = reviewChangeset({
			harness,
			changeset,
			config,
			lenses,
			standards: [],
			models: fake.review,
			checks: [],
		}).catch((error: unknown) => error);
		await asked;
		const root = await harness.root(context);
		const revision = Revision.key(changeset.revision);
		await root.commit(async (tx) => {
			const index = await tx.doc(ReviewIndex, root.id);
			const entry = index.reviews[revision]!;
			const record = await tx.task(entry.task as TaskId);
			const children = (record?.state as { checkpoint?: { children?: Record<string, number> } } | undefined)
				?.checkpoint?.children;
			// A review that selected no lens leaves an entry that names no run.
			index.reviews[revision] = named === undefined ? { lenses: [] } : { ...entry, task: named };
			if (!stripTask) return;
			for (const child of Object.values(children ?? {})) {
				const document = await tx.doc(LensDocument, child as never);
				const { task: _, ...policy } = document.lens!;
				document.lens = policy;
			}
		}, context);
		release();
		await running;
		return { requests, findings: await readFindings(harness, root.id, revision, context) };
	}

	it("records no verdict and leaves the newer run in the index when a review's lens run was replaced", async () => {
		let release = () => {};
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		let reached = () => {};
		const asked = new Promise<void>((resolve) => {
			reached = resolve;
		});
		let replacing = () => {};
		const replaced = new Promise<void>((resolve) => {
			replacing = resolve;
		});
		const answer = async (_: readonly Message[], model: string) => {
			if (model === "backup") {
				reached();
				await held;
			} else replacing();
			return fauxAssistantMessage("No findings.");
		};
		scriptConversations(fake, [
			{ match: correctness, replies: [answer, answer, answer] },
			{ match: contracts, replies: [answer, answer, answer] },
		]);
		const changeset = await Changeset.resolve(repo, "main...feature");
		const checks: CheckRecord[] = [
			{ name: "guardrails", status: "ran" },
			{ name: "static.biome", status: "ran" },
			{ name: "static.tsc", status: "ran" },
			{ name: "decisions.fast", status: "skipped", reason: "no decision provider is configured" },
		];
		const on = (model: string): MelianConfig => ({
			...defaultConfig,
			tiers: twoLensTiers,
			models: { heavy: { model } },
		});
		const review = (model: string) =>
			reviewChangeset({ harness, changeset, config: on(model), lenses, standards: [], models: fake.review, checks });
		// Route A holds its lenses mid-run; route B replaces the run and asks its model; then A's held request answers.
		const first = review(backup).catch((error: unknown) => error);
		await asked;
		const second = review(heavy);
		await replaced;
		release();
		const [outcome, current] = [await first, await second];

		expect(outcome).toMatchObject({ code: "superseded" });
		expect(current.verdict.status).toBe("passed");
		const root = await harness.root(context);
		const entry = (await harness.snapshot(ReviewIndex, root.id, context))?.reviews[Revision.key(changeset.revision)];
		expect(entry?.task).toBeDefined();
		const named = await harness.getTask(entry!.task as TaskId, context);
		const runs = (named!.input as { lenses: { route: { provider: string; modelId: string }[] }[] }).lenses;
		expect(runs.map(({ route }) => route.map(({ provider, modelId }) => `${provider}/${modelId}`))).toEqual(
			runs.map(() => [heavy]),
		);
		expect(named?.state).toMatchObject({ status: "terminal", outcome: { status: "completed" } });
		const details = (await harness.snapshot(VerdictDocument, root.id, context))?.details?.[
			Revision.key(changeset.revision)
		];
		expect(JSON.stringify(details)).toContain("heavy");
		expect(JSON.stringify(details)).not.toContain("backup");
	});

	it.each([
		["another run", 999_999],
		["no run, as a review that selected no lens leaves it", undefined],
	])("asks no model on its next attempt once the index names %s", async (_, named) => {
		let release = () => {};
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		let reached = () => {};
		const asked = new Promise<void>((resolve) => {
			reached = resolve;
		});
		const askedBy: string[] = [];
		const answer = async (_: readonly Message[], model: string) => {
			askedBy.push(model);
			if (model === "backup") return fauxAssistantMessage("No findings.");
			reached();
			await held;
			return fauxAssistantMessage("", { stopReason: "error", errorMessage: "503 overloaded_error" });
		};
		scriptConversations(fake, [
			{ match: correctness, replies: [answer, answer] },
			{ match: contracts, replies: [fauxAssistantMessage("No findings.")] },
		]);
		const changeset = await Changeset.resolve(repo, "main...feature");
		const config: MelianConfig = {
			...defaultConfig,
			tiers: twoLensTiers,
			models: { heavy: { model: heavy, fallbacks: [backup] } },
		};
		const running = reviewChangeset({
			harness,
			changeset,
			config,
			lenses,
			standards: [],
			models: fake.review,
			checks: [],
		}).catch((error: unknown) => error);
		await asked;
		const root = await harness.root(context);
		const revision = Revision.key(changeset.revision);
		await root.commit(async (tx) => {
			const index = await tx.doc(ReviewIndex, root.id);
			index.reviews[revision] = named === undefined ? { lenses: [] } : { ...index.reviews[revision]!, task: named };
		}, context);
		release();
		await running;

		// The heavy model failed over, and the next attempt, on backup, never reached the model.
		expect(askedBy).toEqual(["heavy"]);
	});

	it.each([
		["another run", false, 999_999],
		["another run, even in a conversation whose policy names no task, as an older Melian's", true, 999_999],
		["no run, as a review that selected no lens leaves it", false, undefined],
	])("has its report refused once the index names %s", async (_, stripTask, named) => {
		const { requests, findings } = await reportAfterReplacement(stripTask, named);

		const results = requests[correctness]![1]!.filter((message) => message.role === "toolResult");
		expect(results.map((message) => JSON.stringify(message.content))).toEqual([
			expect.stringContaining("superseded: a later review of this revision replaced this run"),
		]);
		expect(findings).toEqual([]);
	});
});

describe("reviewChangeset with a plan, for a lens two folders define", () => {
	const variant = "Variant of services/pay/.";

	// A root correctness lens and a variant for services/pay/, each with a change to review. `committed` and `effective` are the
	// routes the committed files and the preference file give; `moved` has the preference file move both to light.
	async function reviewVariants(options: {
		tier?: "light";
		committed: Record<string, ModelRoute>;
		effective: Record<string, ModelRoute>;
		moved?: boolean;
		rerun?: boolean;
		records?: MemoryRecordStore;
		handed?: CheckRecord[];
		rootFails?: boolean;
	}) {
		// A rerun reviews the commits the review before it made: a commit's hash holds the second it was made, so a rebuilt
		// repository is another revision.
		if (options.rerun !== true) {
			rmSync(repo, { recursive: true, force: true });
			const own = [
				"name: correctness",
				"extends: correctness",
				...(options.tier === undefined ? [] : ["tier: light"]),
			];
			repo = baseAndHead(
				{
					"src/a.ts": lines("export const a = 1;"),
					"services/pay/b.ts": lines("export const b = 1;"),
					"services/pay/.melian/lenses/correctness/LENS.md": lines("---", ...own, "---", variant),
				},
				{ "src/a.ts": lines("export const a = 2;"), "services/pay/b.ts": lines("export const b = 2;") },
			);
		}
		lenses = await Lens.load(repo, { kind: "revision", commit: gitIn(repo, "rev-parse", "main") }, [
			"src/a.ts",
			"services/pay/b.ts",
		]);
		const config: MelianConfig = {
			...defaultConfig,
			tiers: { full: ["lens.correctness"] },
			lenses: options.moved === true ? { correctness: { tier: "light" } } : {},
			models: options.effective,
		};
		const { catalog, credentials } = await planInputs(fake.review);
		const plan = ReviewPlan.resolve({
			config,
			routes: {
				committed: options.committed,
				overridden:
					options.committed === options.effective
						? {}
						: {
								light: "melian.local.yaml",
								...(options.committed.heavy?.model === options.effective.heavy?.model
									? {}
									: { heavy: "melian.local.yaml" }),
							},
				lensTiers: options.moved === true ? { correctness: "heavy" } : {},
				retiered: options.moved === true ? { correctness: "melian.local.yaml" } : {},
			},
			catalog,
			credentials,
			lenses,
			checks: ["lens.correctness"],
		});
		const answered: string[] = [];
		const reply = (messages: readonly Message[], modelId: string) => {
			answered.push(modelId);
			if (options.rootFails === true && !systemPromptOf(messages).includes(variant)) {
				return fauxAssistantMessage("", { stopReason: "error", errorMessage: "503 overloaded_error" });
			}
			if (systemPromptOf(messages).includes(variant) && modelId === "heavy") {
				return fauxAssistantMessage("", { stopReason: "error", errorMessage: "503 overloaded_error" });
			}
			return fauxAssistantMessage("No findings.");
		};
		const requests = scriptConversations(fake, [
			{ match: variant, replies: [reply, reply] },
			{ match: correctness, replies: [reply, reply] },
		]);
		const review = await reviewChangeset({
			harness,
			changeset: await Changeset.resolve(repo, "main...feature"),
			config,
			lenses,
			standards: [],
			models: fake.review,
			plan,
			rerun: options.rerun === true,
			checks: options.handed ?? [{ name: "guardrails", status: "ran" }],
			...(options.records === undefined ? {} : { records: options.records }),
		});
		const { revision } = await Changeset.resolve(repo, "main...feature");
		const run = (await TelemetryReader.open(storage).read(Revision.key(revision))).runDetails();
		return { review, answered, requests, run, config };
	}

	it("drops the variant a plan refuses before any model is asked, and runs the root's lens", async () => {
		const routes = {
			heavy: { model: heavy },
			light: { model: "nowhere/m", accept: ["nowhere/m"], unavailable: "fail" as const },
		};
		const { review, answered, requests } = await reviewVariants({
			tier: "light",
			committed: routes,
			effective: routes,
		});

		expect(requests[variant]).toEqual([]);
		expect(answered).toEqual(["heavy"]);
		expect(review.verdict.status).toBe("not-reviewed");
		const { revision } = await Changeset.resolve(repo, "main...feature");
		const run = await TelemetryReader.open(storage).read(Revision.key(revision));
		expect(
			run
				.runDetails()
				.stages.filter(({ name }) => name === "lens correctness")
				.map(({ outcome }) => outcome),
		).toEqual(["ran", "failed"]);
		expect(review.verdict.notRun.find((check) => check.name === "lens.correctness")).toMatchObject({
			status: "failed",
			reason: "none of nowhere/m, which models.light accepts, has credentials, and models.light.unavailable is fail",
		});
	});

	it("exports a round whose plan refused one variant and ran the other, which each reader takes", async () => {
		const routes = {
			heavy: { model: heavy },
			light: { model: "nowhere/m", accept: ["nowhere/m"], unavailable: "fail" as const },
		};
		const store = new MemoryRecordStore({ payloads: reviewPayloads });
		// The review is handed no check, so its tier names the lens alone, as the relay reads it.
		const { config } = await reviewVariants({
			tier: "light",
			committed: routes,
			effective: routes,
			records: store,
			handed: [],
		});

		const changeset = await Changeset.resolve(repo, "main...feature");
		const stored = await store.list(changeset.id);
		const account = stored.find(({ kind }) => kind === "account")!.payload as AccountPayload;
		// Exactly the refused variant, so the variant that ran stands on its own record.
		expect(account.filled).toEqual([
			{
				name: "lens.correctness",
				status: "failed",
				version: lenses.find(({ name, scope }) => name === "correctness" && scope !== "")!.version,
				level: "careful",
				reason: "Melian shares none of this text, which the reviewing host's store and terminal hold",
				error: null,
				budgetEnded: null,
				caveats: null,
				coverage: null,
				lineage: null,
			},
		]);
		expect(await readExported(stored, { changeset, config, lenses })).toEqual({
			recorded: undefined,
			relayed: undefined,
		});
	});

	it("fills the variant a plan refused beside the record of another variant that failed too", async () => {
		const routes = {
			heavy: { model: heavy },
			light: { model: "nowhere/m", accept: ["nowhere/m"], unavailable: "fail" as const },
		};
		const store = new MemoryRecordStore({ payloads: reviewPayloads });
		// The root variant exhausts its tier, so the review fails after it writes its records.
		await expect(
			reviewVariants({
				tier: "light",
				committed: routes,
				effective: routes,
				records: store,
				handed: [],
				rootFails: true,
			}),
		).rejects.toThrow("every model of a lens's tier failed");

		const changeset = await Changeset.resolve(repo, "main...feature");
		const stored = await store.list(changeset.id);
		const ran = stored
			.filter(({ kind }) => kind === "lens")
			.map(({ payload }) => (payload as { check: CheckRecord | null }).check)
			.filter((check) => check !== null);
		const account = stored.find(({ kind }) => kind === "account")!.payload as AccountPayload;
		const refused = lenses.find(({ name, scope }) => name === "correctness" && scope !== "")!.version;
		const root = lenses.find(({ name, scope }) => name === "correctness" && scope === "")!.version;
		// Both variants failed, so only the version and level tell the recorded one from the one the account fills.
		expect(ran.map(({ status, version }) => ({ status, version }))).toEqual([{ status: "failed", version: root }]);
		expect(account.filled.map(({ name, status, version }) => ({ name, status, version }))).toEqual([
			{ name: "lens.correctness", status: "failed", version: refused },
		]);
	});

	it("keeps separate refusal lineage for two variants on different overridden tiers", async () => {
		const { review, answered } = await reviewVariants({
			tier: "light",
			committed: {
				heavy: { model: heavy, accept: [heavy], acceptOverridden: false },
				light: { model: backup, accept: [backup], acceptOverridden: false },
			},
			effective: {
				heavy: { model: backup, accept: [heavy], acceptOverridden: false },
				light: { model: heavy, accept: [backup], acceptOverridden: false },
			},
		});
		expect(answered).toEqual([]);
		expect(
			review.verdict.notRun
				.filter(({ name }) => name === "lens.correctness")
				.map(({ version, lineage }) => ({
					version,
					model: lineage?.model,
				})),
		).toEqual(
			lenses
				.filter(({ name }) => name === "correctness")
				.map((lens) => ({
					version: lens.version,
					model: lens.scope === "" ? backup : heavy,
				})),
		);
	});

	it("runs again under --rerun a variant that finished on a refused fallback", async () => {
		const committed = { heavy: { model: heavy, accept: [heavy], acceptOverridden: false as const } };
		const effective = { ...committed, light: { model: heavy, fallbacks: [backup] } };
		const options = { committed, effective, moved: true };
		const first = await reviewVariants(options);
		const again = await reviewVariants({ ...options, rerun: true });

		// The root's lens runs on heavy; the variant fails over from heavy to backup, which heavy's policy refuses. The
		// rerun copies the root's finished run and asks only the variant again.
		expect([...first.answered].sort()).toEqual(["backup", "heavy", "heavy"]);
		expect(first.run.stages.filter(({ name }) => name === "lens correctness").map(({ outcome }) => outcome)).toEqual([
			"ran",
			"failed",
		]);
		expect(first.review.verdict.status).toBe("not-reviewed");
		expect(first.review.verdict.notRun.find((check) => check.name === "lens.correctness")).toMatchObject({
			status: "failed",
			reason: expect.stringContaining("which models.heavy.accept does not list"),
		});
		expect([...again.answered].sort()).toEqual(["backup", "heavy"]);
	});
});

type StoredRun = {
	name: string;
	thinking?: string;
	route: { provider: string; modelId: string }[];
};

describe("reviewChangeset with a lens route", () => {
	// A review whose committed melian.yaml routes no tier and gives each lens in `routes` its own route; `preferred` is a
	// route melian.local.yaml gives a lens, over the committed `models`.
	async function routed(
		routes: Record<string, ModelRoute>,
		options: {
			models?: MelianConfig["models"];
			preferred?: Record<string, ModelRoute>;
			plan?: false;
			planChecks?: string[];
		} = {},
	) {
		const preferred = options.preferred ?? {};
		const names = [...new Set([...Object.keys(routes), ...Object.keys(preferred)])];
		const config: MelianConfig = {
			...defaultConfig,
			tiers: twoLensTiers,
			lenses: Object.fromEntries(names.map((name) => [name, { route: { ...routes[name], ...preferred[name] } }])),
			models: options.models ?? {},
		};
		const { catalog, credentials } = await planInputs(fake.review);
		const plan = ReviewPlan.resolve({
			config,
			routes: {
				committed: options.models ?? {},
				overridden: {},
				lensTiers: {},
				retiered: {},
				...(Object.keys(routes).length === 0 ? {} : { lensRoutes: routes }),
				...(Object.keys(preferred).length === 0
					? {}
					: {
							lensRouteBy: Object.fromEntries(Object.keys(preferred).map((name) => [name, "melian.local.yaml"])),
						}),
			},
			catalog,
			credentials,
			lenses,
			checks: options.planChecks ?? ["lens.correctness", "lens.contracts"],
		});
		const changeset = await Changeset.resolve(repo, "main...feature");
		const answered: { lens: string; model: string }[] = [];
		const answer = (lens: string) => (_messages: readonly Message[], modelId: string) => {
			answered.push({ lens, model: modelId });
			return fauxAssistantMessage("No findings.");
		};
		scriptConversations(fake, [
			{ match: correctness, replies: [answer("correctness"), answer("correctness")] },
			{ match: contracts, replies: [answer("contracts"), answer("contracts")] },
		]);
		const review = await reviewChangeset({
			harness,
			changeset,
			config,
			lenses,
			standards: [],
			models: fake.review,
			...(options.plan === false ? {} : { plan }),
			checks: [
				{ name: "guardrails", status: "ran" },
				{ name: "static.biome", status: "ran" },
				{ name: "static.tsc", status: "ran" },
				{ name: "decisions.fast", status: "skipped", reason: "no decision provider is configured" },
			],
		});
		const root = (await harness.root(context)).id;
		const index = await harness.snapshot(ReviewIndex, root, context);
		const task = index?.reviews[Revision.key(changeset.revision)]?.task;
		const stored = task === undefined ? undefined : await harness.getTask(task as TaskId, context);
		const runs = ((stored?.input as { lenses?: StoredRun[] } | undefined)?.lenses ?? []).map((run) => ({
			name: run.name,
			thinking: run.thinking,
			route: run.route.map(({ provider, modelId }) => `${provider}/${modelId}`).join(", "),
		}));
		return { plan, review, answered, runs };
	}

	it("runs each lens on its own route though its tiers route nothing, and warns of no tier", async () => {
		const { plan, review, answered, runs } = await routed({
			correctness: { model: backup, thinking: "high" },
			contracts: { model: heavy },
		});
		expect(answered.map(({ lens, model }) => `${lens} ${model}`).sort()).toEqual([
			"contracts heavy",
			"correctness backup",
		]);
		expect(review.verdict.status).toBe("passed");
		expect(review.verdict.ran?.filter(({ name }) => name.startsWith("lens.")).map(({ lineage }) => lineage)).toEqual([
			undefined,
			undefined,
		]);
		expect(plan.warnings().filter((text) => text.startsWith("no model for"))).toEqual([]);
		expect(runs.find(({ name }) => name === "correctness")).toMatchObject({ thinking: "high", route: backup });
		expect(runs.find(({ name }) => name === "contracts")?.thinking).toBeUndefined();
	});

	it("keeps each lens route's fallbacks in its run's route", async () => {
		const { runs } = await routed({
			correctness: { model: backup, fallbacks: [heavy] },
			contracts: { model: heavy },
		});
		expect(runs.find(({ name }) => name === "correctness")?.route).toBe(`${backup}, ${heavy}`);
	});

	it("runs a lens the plan did not plan on its tier, not on the route the plan never resolved", async () => {
		const { answered } = await routed(
			{ correctness: { model: backup }, contracts: { model: heavy } },
			{ models: { heavy: { model: heavy } }, planChecks: ["lens.contracts"] },
		);
		expect(answered.map(({ lens, model }) => `${lens} ${model}`).sort()).toEqual([
			"contracts heavy",
			"correctness heavy",
		]);
	});

	it("fails the review without a plan when a lens's configured route reaches no model", async () => {
		await expect(
			routed({ correctness: { model: "nowhere/opus" }, contracts: { model: heavy } }, { plan: false }),
		).rejects.toThrow("none of nowhere/opus is known with credentials");
	});

	it("runs each lens on its configured route without a plan", async () => {
		const { answered } = await routed(
			{ correctness: { model: backup }, contracts: { model: heavy } },
			{ plan: false },
		);
		expect(answered.map(({ lens, model }) => `${lens} ${model}`).sort()).toEqual([
			"contracts heavy",
			"correctness backup",
		]);
	});

	it("fails a lens a preference route moves off a guarded committed tier, asking it no model", async () => {
		const { review, answered } = await routed(
			{ contracts: { model: heavy } },
			{
				models: { heavy: { model: heavy, accept: [heavy], acceptOverridden: false } },
				preferred: { correctness: { model: backup } },
			},
		);
		expect(answered.map(({ lens }) => lens)).toEqual(["contracts"]);
		expect(review.verdict.notRun.find(({ name }) => name === "lens.correctness")).toMatchObject({
			status: "failed",
			reason: `lenses.correctness.route moves it from heavy to its own route, and models.heavy.acceptOverridden is false; the route runs ${backup}, which models.heavy.accept does not list`,
			lineage: { moved: { by: "melian.local.yaml", from: "heavy", to: "lens route" } },
		});
	});

	it("fails the review before any lens runs when a lens route reaches no model with credentials", async () => {
		await expect(routed({ correctness: { model: "nowhere/opus" }, contracts: { model: heavy } })).rejects.toThrow(
			"lens correctness may run from quick to deep, and no level there can run: quick runs on medium, and none of nowhere/opus is known with credentials",
		);
		expect(fake.provider.state.callCount).toBe(0);
	});
});
