import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Changeset, type Decider, Revision } from "@melian-agent/core";
import { createGitHubProvider } from "@melian-agent/github";
import {
	checksExtension,
	backgroundContext as context,
	createRegistry,
	createReviewRegistry,
	defineTask,
	type JsonObject,
	openHarness,
	openSqliteStorage,
	publishExtension,
	readVerdict,
	TelemetryReader,
} from "@melian-agent/pipeline";
import { createFakeModels } from "@melian-agent/pipeline/testing";
import { afterEach, expect, it, vi } from "vitest";
import { fakeGitHub } from "../../github/test/fixtures/fake-github.ts";
import { pullRequestState } from "../../github/test/fixtures/scenario.ts";
import type { AdjudicationTaskInput } from "../src/adjudication.ts";
import { DecisionDocument, decisionExtension } from "../src/decisions.ts";
import { FindingsDocument } from "../src/findings.ts";
import { PublisherDocument } from "../src/publish.ts";
import { ReviewIndex } from "../src/review-index.ts";
import * as staticRunner from "../src/static.ts";
import { TimingDocument } from "../src/task-timing.ts";
import { crashRepository } from "./fixtures/review-scenario.ts";

const recorded = JSON.parse(
	readFileSync(new URL("./fixtures/stage-telemetry-previous/tasks.json", import.meta.url), "utf8"),
) as {
	recordedBy: string;
	tasks: Record<
		string,
		{ kind: string; version: number; input: JsonObject; state: { checkpoint: { phase: string } & JsonObject } }
	>;
};
const directories: string[] = [];
const closes: (() => Promise<void>)[] = [];
afterEach(async () => {
	for (const close of closes.splice(0)) await close();
	for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
	vi.restoreAllMocks();
});

it.each(["melian.check", "melian.decision", "melian.adjudication", "melian.publish"])(
	"reopens the previous %s without inventing a start",
	async (kind) => {
		const repo = crashRepository();
		directories.push(repo);
		const directory = realpathSync(mkdtempSync(join(tmpdir(), "melian-stage-reopen-")));
		directories.push(directory);
		const path = join(directory, "state.sqlite");
		const previous = recorded.tasks[kind]!;
		const changeset = await Changeset.resolve(repo, "main...feature");
		const sample = recorded.tasks["melian.check"]!.input.changeset as {
			repoRoot: string;
			revision: { base: string; head: string };
		};
		const remapped = JSON.stringify(previous.input)
			.replaceAll(sample.repoRoot, repo)
			.replaceAll(sample.revision.base, changeset.revision.base)
			.replaceAll(sample.revision.head, changeset.revision.head);
		const input = JSON.parse(remapped) as JsonObject;
		const fake = createFakeModels();
		const first = await openHarness(await openSqliteStorage(path), {
			models: fake.models,
			registry: createRegistry(),
		});
		closes.push(() => first.close(context));
		const root = await first.root(context);
		const token = defineTask<JsonObject, { phase: string } & JsonObject, null>({
			name: kind,
			version: previous.version,
			initial: () => previous.state.checkpoint,
			phases: {
				[previous.state.checkpoint.phase]: async () => {
					throw new Error("old definition should never execute");
				},
			},
			abort: async (_task, runtime, abortContext) => {
				await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), abortContext);
			},
		});
		const id = await root.commit(async (tx) => {
			const id = await tx.createTask(token, input, { ownership: { kind: "conversation" } });
			(await tx.doc(ReviewIndex, root.id)).reviews[`${changeset.revision.base}..${changeset.revision.head}`] = {
				lenses: [],
				adjudication: { task: id, input: remapped },
			};
			const decision = input as { revision?: string; key?: string };
			if (kind === "melian.decision")
				(await tx.doc(DecisionDocument, root.id)).decisions[decision.revision!] = {
					triage: { task: id, key: decision.key! },
				};
			return id;
		}, context);
		await first.close(context);
		const registry = createReviewRegistry();
		registry.install(checksExtension);
		const decider: Decider = {
			name: "telemetry-test",
			calibrated: true,
			decide: async (request) => {
				expect(request.questions.map(({ id }) => id)).toEqual(["correctness"]);
				return { answers: [{ question: "correctness", distribution: { quick: 1 } }] };
			},
		};
		registry.install(decisionExtension(decider));
		const state = pullRequestState();
		registry.install(
			publishExtension(
				createGitHubProvider({
					owner: state.owner,
					repo: state.repo,
					token: "test-token",
					fetch: fakeGitHub(state),
				}),
			),
		);
		vi.spyOn(staticRunner, "runStaticTool").mockImplementation(async (request) => {
			expect(request.tool).toBe("mutation");
			return {
				status: "ran",
				log: { version: "2.1.0", runs: [{ tool: { driver: { name: "mutation", version: "test" } }, results: [] }] },
				notes: [],
			};
		});
		const storage = await openSqliteStorage(path);
		const second = await openHarness(storage, { models: fake.models, registry, env: undefined });
		closes.push(() => second.close(context));
		const settled = await second.waitForTask(id, context);
		// An older task names no build, so an adjudication fails and a check or decision ends aborted.
		expect(settled.state.outcome.status).toBe(
			{
				"melian.check": "aborted",
				"melian.decision": "aborted",
				"melian.adjudication": "failed",
				"melian.publish": "completed",
			}[kind],
		);
		const record = await storage.task(id, context);
		expect(record!.version).toBe(
			{ "melian.check": 6, "melian.decision": 3, "melian.adjudication": 10, "melian.publish": 7 }[kind],
		);
		const timing = await storage.findDocument(
			{
				kind: TimingDocument.definition.kind,
				scope: { kind: "conversation", conversationId: root.id },
				key: String(id),
			},
			"current",
			context,
		);
		expect(timing, "terminal timing must survive the task, without a fabricated start").toBeDefined();
		const value = (await storage.document(timing!.id, "current", context))!.value;
		expect(value.startedAt).toBeUndefined();
		expect(value.endedAt).toEqual(expect.any(Number));
		expect(fake.provider.state.callCount).toBe(0);
	},
);

it.each([
	{ file: "adjudication-v1", version: 1 },
	{ file: "adjudication-v2", version: 2 },
])(
	"reopens version $version adjudication, fails it for naming no code version, and records unavailable timing",
	async ({ file, version }) => {
		const previous = JSON.parse(
			readFileSync(new URL(`./fixtures/stage-telemetry-previous/${file}.json`, import.meta.url), "utf8"),
		) as {
			task: {
				kind: string;
				version: number;
				input: AdjudicationTaskInput;
				state: { checkpoint: { phase: "adjudicate" } };
			};
			findings: JsonObject;
		};
		expect(previous.task.version).toBe(version);
		expect(Object.hasOwn(previous.task.input, "files")).toBe(version === 2);
		const directory = realpathSync(mkdtempSync(join(tmpdir(), "melian-adjudication-reopen-")));
		directories.push(directory);
		const path = join(directory, "state.sqlite");
		const fake = createFakeModels();
		const first = await openHarness(await openSqliteStorage(path), {
			models: fake.models,
			registry: createRegistry(),
		});
		closes.push(() => first.close(context));
		const root = await first.root(context);
		expect(root.id).toBe(previous.task.input.root);
		const token = defineTask<AdjudicationTaskInput, { phase: "adjudicate" }, string>({
			name: previous.task.kind,
			version: previous.task.version,
			initial: () => previous.task.state.checkpoint,
			phases: {
				adjudicate: async () => {
					throw new Error("old task must not execute");
				},
			},
			abort: async () => {
				throw new Error("old task must not abort");
			},
		});
		const revision = Revision.key(previous.task.input);
		const id = await root.commit(async (tx) => {
			Object.assign(await tx.doc(FindingsDocument, root.id), previous.findings);
			const id = await tx.createTask(token, previous.task.input, { ownership: { kind: "conversation" } });
			(await tx.doc(ReviewIndex, root.id)).reviews[revision] = {
				lenses: [],
				adjudication: { task: id, input: JSON.stringify(previous.task.input) },
			};
			return id;
		}, context);
		await first.close(context);
		const storage = await openSqliteStorage(path);
		const second = await openHarness(storage, { models: fake.models, registry: createReviewRegistry() });
		closes.push(() => second.close(context));
		expect((await second.waitForTask(id, context)).state.outcome).toEqual({
			status: "failed",
			error: {
				message:
					"another build's adjudication code, or another install's packages, created this task, so this build decides nothing; run melian review again to decide it here",
			},
		});
		const task = (await storage.task(id, context))!;
		expect(task.version).toBe(10);
		expect(await readVerdict(second, root.id, revision, context)).toBeUndefined();
		expect(task.input).toEqual(previous.task.input);
		const telemetry = await TelemetryReader.open(storage).read(revision);
		expect(telemetry.stages).toHaveLength(1);
		expect(telemetry.stages[0]).toMatchObject({
			task: id,
			name: "melian.adjudication",
			outcome: "failed",
			timing: "unavailable",
			endedAt: expect.any(Number),
		});
		expect(telemetry.stages[0]).not.toHaveProperty("startedAt");
		expect(telemetry.stages[0]).not.toHaveProperty("durationMs");
		expect(fake.provider.state.callCount).toBe(0);
	},
);

it.each([
	["trustedWriters", true, "writer trust policy changed"],
	["login", "other-user", "publisher login changed"],
	["permission", "admin", "publisher permission changed"],
	["authorPermission", "write", "publisher authorPermission changed"],
])("supersedes a reopened version-2 publication when %s changes", async (field, value, reason) => {
	const previous = JSON.parse(
		readFileSync(new URL("./fixtures/stage-telemetry-previous/untrusted-publication.json", import.meta.url), "utf8"),
	) as {
		version: number;
		input: JsonObject & { publishedBy: JsonObject; target: JsonObject };
		state: { checkpoint: { phase: string } & JsonObject };
	};
	const directory = realpathSync(mkdtempSync(join(tmpdir(), "melian-publisher-reopen-")));
	directories.push(directory);
	const path = join(directory, "state.sqlite");
	const fake = createFakeModels();
	const first = await openHarness(await openSqliteStorage(path), { models: fake.models, registry: createRegistry() });
	closes.push(() => first.close(context));
	const root = await first.root(context);
	const token = defineTask<JsonObject, { phase: string } & JsonObject, null>({
		name: "melian.publish",
		version: previous.version,
		initial: () => previous.state.checkpoint,
		phases: {
			publish: async () => {
				throw new Error("old task must not execute");
			},
		},
		abort: async () => {
			throw new Error("old task must not abort");
		},
	});
	const id = await root.commit(async (tx) => {
		const id = await tx.createTask(token, previous.input, { ownership: { kind: "conversation" } });
		Object.assign(await tx.doc(PublisherDocument, root.id), {
			target: previous.input.target,
			publishedBy: { ...previous.input.publishedBy, [field]: value },
		});
		return id;
	}, context);
	await first.close(context);
	const state = pullRequestState();
	const fetch = vi.fn(fakeGitHub(state));
	const registry = createRegistry();
	registry.install(
		publishExtension(createGitHubProvider({ owner: state.owner, repo: state.repo, token: "test-token", fetch })),
	);
	const storage = await openSqliteStorage(path);
	const second = await openHarness(storage, { models: fake.models, registry });
	closes.push(() => second.close(context));
	const settled = await second.waitForTask(id, context);
	expect(settled.state.outcome).toEqual({ status: "completed", result: { kind: "superseded", reason } });
	expect((await storage.task(id, context))!.input).toEqual(previous.input);
	expect(fetch).not.toHaveBeenCalled();
	expect(fake.provider.state.callCount).toBe(0);
});
