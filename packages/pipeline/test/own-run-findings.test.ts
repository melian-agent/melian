import { Changeset, Finding, loadConfig, type RepositorySource, Revision } from "@melian-agent/core";
import {
	type CheckRun,
	checksExtension,
	backgroundContext as context,
	createMemoryStorage,
	createNodeExecutionEnv,
	createReviewRegistry,
	type Harness,
	openHarness,
	recordDismissal,
	reviewChangeset,
	runChecks,
} from "@melian-agent/pipeline";
import { createFakeModels } from "@melian-agent/pipeline/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AdjudicationTask, type AdjudicationTaskInput, readVerdict, replacedReason } from "../src/adjudication.ts";
import { FindingsDocument, replaceCheckFindings } from "../src/findings.ts";
import { ReviewIndex } from "../src/review-index.ts";
import { commit, createRepository, lines, removeRepository } from "./fixtures/repo.ts";

let repo: string;
let harness: Harness;
let fake: ReturnType<typeof createFakeModels>;
// Holds every command a check runs until it settles, so a test can catch a run part way.
let hold: Promise<void> | undefined;

beforeEach(async () => {
	hold = undefined;
	repo = createRepository();
	fake = createFakeModels();
	const registry = createReviewRegistry();
	registry.install(checksExtension);
	harness = await openHarness(createMemoryStorage(), {
		models: fake.models,
		registry,
		settings: { retry: { enabled: false } },
		env: () => {
			const env = createNodeExecutionEnv(repo);
			const exec = env.exec.bind(env);
			env.exec = async (...args: Parameters<typeof exec>) => {
				await hold;
				return exec(...args);
			};
			return env;
		},
	});
});

afterEach(async () => {
	await harness.close(context);
	removeRepository(repo);
});

async function setup(policy: string[]) {
	commit(repo, {
		"melian.yaml": lines(...policy),
		"tsconfig.json": JSON.stringify({
			compilerOptions: { strict: true, noEmit: true, target: "ES2022", module: "NodeNext" },
		}),
		"src/a.ts": lines("export const a: number = 1;"),
	});
	commit(repo, { "src/a.ts": lines("export const a: number = 'one';", "export const b: number = 'two';") });
	const changeset = await Changeset.resolve(repo, "HEAD~1..HEAD");
	const revision = Revision.key(changeset.revision);
	const source: RepositorySource = { kind: "revision", commit: changeset.revision.base };
	const { config } = await loadConfig(repo, source, "");
	const root = await harness.root(context);
	const check = () =>
		runChecks(harness, { rootConversationId: root.id, changeset, config, source, tier: "fast" }, context);
	const review = async (checkRun: CheckRun) =>
		(
			await reviewChangeset({
				harness,
				changeset,
				config,
				lenses: [],
				standards: [],
				models: fake.review,
				policy: source,
				tier: "fast",
				checkRun,
			})
		).verdict;
	// Another run's terminal commit, or, given a run, one that carries that run's own stamp.
	const write = (name: string, findings: Finding[], stamp = { request: "d".repeat(64), task: 9_999 }) =>
		root.commit((tx) => replaceCheckFindings(tx, root.id, name, revision, findings, stamp), context);
	const stampOfRun = async (name: string) =>
		(await harness.snapshot(FindingsDocument, root.id, context))!.checkRuns![revision]![name]! as {
			request: string;
			task: number;
		};
	const dismiss = (id: string) =>
		recordDismissal({
			harness,
			revision: changeset.revision,
			id,
			dismissal: { by: "Maintainer", reason: "It is meant.", at: "2026-12-25T00:00:00Z", kind: "false-positive" },
			repoRoot: repo,
		});
	return { root, revision, check, review, write, stampOfRun, dismiss };
}

const reported = (check: string) =>
	Finding.create({
		rule: `${check}/wrong-type`,
		message: "The type is wrong.",
		file: "src/a.ts",
		startLine: 1,
		snippet: "export const a: number = 'one';",
		occurrence: 1,
		cause: "introduced",
		severity: "P1",
		explanation: { what: "It is wrong.", whyHere: "The change adds it.", whatToDo: "Fix it." },
		source: { check, version: "1" },
	});

describe("a skipped check, which can hold findings of its own", { timeout: 120_000 }, () => {
	const skipping = ["tiers:", "  fast: [static.tsc]", "static:", "  tsc: { enabled: false }", "checks:"];
	const policy = [...skipping, "  allowSkip: [static.tsc]"];

	it("passes with leave to skip while the run's own result stands", async () => {
		const { check, review } = await setup(policy);
		const run = await check();
		expect(run.records).toMatchObject([{ name: "static.tsc", status: "skipped" }]);

		expect((await review(run)).status).toBe("passed");
		expect((await check()).identity.task).toBe(run.identity.task);
	});

	it("does not pass once another run clears a finding the skip raised, and runs again when asked", async () => {
		const { check, review, write, stampOfRun } = await setup(policy);
		const run = await check();
		await write("static.tsc", [reported("static.tsc")], await stampOfRun("static.tsc"));
		expect((await review(run)).status).toBe("findings");

		await write("static.tsc", []);

		const verdict = await review(run);
		expect(verdict.status).toBe("not-reviewed");
		expect(verdict.notRun).toEqual([{ name: "static.tsc", status: "failed", reason: replacedReason }]);
		expect((await check()).identity.task).not.toBe(run.identity.task);
	});

	it("counts no finding another run wrote", async () => {
		const { check, review, write } = await setup(policy);
		const run = await check();
		await write("static.tsc", [reported("static.tsc")]);

		const verdict = await review(run);

		expect(verdict.status).toBe("not-reviewed");
		expect(Object.values(verdict.findings).flat()).toEqual([]);
	});
});

it("counts no finding another run wrote for a check that failed, and keeps the check's own reason", {
	timeout: 120_000,
}, async () => {
	const { check, review, write } = await setup(["tiers:", "  fast: [static.biome]"]);
	hold = Promise.reject(new Error("the tool did not start"));
	hold.catch(() => undefined);
	const run = await check();
	const [failed] = run.records;
	expect(failed!.status).toBe("failed");
	await write("static.biome", [reported("static.biome")]);

	const verdict = await review(run);

	expect(Object.values(verdict.findings).flat()).toEqual([]);
	expect(verdict.notRun).toHaveLength(1);
	expect(verdict.notRun[0]!.reason).not.toBe(replacedReason);
	expect((await check()).identity.task).toBe(run.identity.task);
});

it("attaches to a run still going though another run replaced a check it finished", { timeout: 120_000 }, async () => {
	const { root, revision, check, write } = await setup(["tiers:", "  fast: [static.tsc, guardrails]"]);
	let release = () => {};
	hold = new Promise((resolve) => {
		release = resolve;
	});
	const first = check();
	try {
		await expect
			.poll(
				async () => (await harness.snapshot(FindingsDocument, root.id, context))?.checkRuns?.[revision]?.guardrails,
			)
			.toBeDefined();
		await write("guardrails", []);
		const second = check();
		// The second call has started its own run, or attached, once its commit has landed.
		await new Promise((resolve) => setTimeout(resolve, 500));
		release();

		expect((await second).identity.task).toBe((await first).identity.task);
		// Finished, the run is not reused: a repeat review runs the replaced check again.
		expect((await check()).identity.task).not.toBe((await first).identity.task);
	} finally {
		release();
	}
});

describe("dismissing a finding of a review that ran a covered check", { timeout: 120_000 }, () => {
	const policy = ["tiers:", "  fast: [static.tsc, guardrails]"];

	it("still counts the checks the review's own run ran", async () => {
		const { check, review, dismiss, root, revision } = await setup(policy);
		const run = await check();
		const [first, second] = (await review(run)).findings.block;

		const { verdict } = await dismiss(first!.properties.id);

		expect(verdict.status).toBe("findings");
		expect(verdict.notRun).toEqual([]);
		expect(verdict.findings.block.map((finding) => finding.properties.id)).toEqual([second!.properties.id]);
		const stored = (await harness.snapshot(ReviewIndex, root.id, context))!.reviews[revision]!.adjudication!;
		expect((JSON.parse(stored.input) as AdjudicationTaskInput).run).toEqual({
			identity: run.identity,
			request: run.request,
		});
	});

	// What an earlier build stored names no run, so nothing shows which run wrote its findings.
	const forget = (root: Awaited<ReturnType<typeof setup>>["root"], revision: string, checks?: []) =>
		root.commit(async (tx) => {
			const adjudication = (await tx.doc(ReviewIndex, root.id)).reviews[revision]!.adjudication!;
			const { run: _, ...input } = JSON.parse(adjudication.input) as AdjudicationTaskInput;
			adjudication.input = JSON.stringify({ ...input, ...(checks === undefined ? {} : { checks, manifest: [] }) });
		}, context);

	it("keeps the dismissal and the old verdict when an earlier build's review names no run, and the next review counts it", async () => {
		const { check, review, dismiss, root, revision } = await setup(policy);
		const id = (await review(await check())).findings.block[0]!.properties.id;
		await forget(root, revision);
		const before = await readVerdict(harness, root.id, revision, context);

		const refused = await dismiss(id).then(
			() => undefined,
			(error) => error,
		);

		expect(refused).toMatchObject({
			code: "adjudicationFailed",
			message: expect.stringContaining(
				"the dismissal is recorded, but the verdict was not decided again: an earlier build of Melian made this review and did not record which check run its findings came from; run melian review again",
			),
		});
		expect(await readVerdict(harness, root.id, revision, context)).toEqual(before);
		const again = await review(await check());
		expect(again.findings.block.map((finding) => finding.properties.id)).not.toContain(id);
		expect(again.findings.block).toHaveLength(1);
		expect(again.defect(id)?.speaker.properties.status).toBe("dismissed");
	});

	it("gives way to a newer review that has taken the revision and not yet begun deciding", async () => {
		const { check, review, root, revision } = await setup(policy);
		await review(await check());
		await forget(root, revision);
		const task = await root.commit(async (tx) => {
			const index = await tx.doc(ReviewIndex, root.id);
			const input = JSON.parse(index.reviews[revision]!.adjudication!.input) as AdjudicationTaskInput;
			const { adjudication: _, ...started } = index.reviews[revision]!;
			index.reviews = { ...index.reviews, [revision]: started };
			return tx.createTask(AdjudicationTask, input, { ownership: { kind: "conversation" } });
		}, context);

		const { outcome } = (await harness.waitForTask(task, context)).state;

		expect(outcome).toEqual({ status: "completed", result: "superseded" });
	});

	it("decides again when an earlier build's review ran no covered check", async () => {
		const { check, review, dismiss, root, revision } = await setup(policy);
		const id = (await review(await check())).findings.block[0]!.properties.id;
		await forget(root, revision, []);

		expect((await dismiss(id)).verdict.notRun).toEqual([]);
	});

	it("keeps the review's own run in the input when it ran no covered check", async () => {
		const { check, review, dismiss, root, revision } = await setup(policy);
		const run = await check();
		const id = (await review(run)).findings.block[0]!.properties.id;
		const stored = async () =>
			JSON.parse(
				(await harness.snapshot(ReviewIndex, root.id, context))!.reviews[revision]!.adjudication!.input,
			) as AdjudicationTaskInput;
		await root.commit(async (tx) => {
			const adjudication = (await tx.doc(ReviewIndex, root.id)).reviews[revision]!.adjudication!;
			adjudication.input = JSON.stringify({ ...JSON.parse(adjudication.input), checks: [], manifest: [] });
		}, context);

		await dismiss(id);

		expect((await stored()).run).toEqual({ identity: run.identity, request: run.request });
	});
});
