import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Changeset, defaultConfig, type MelianConfig, ReviewPlan, Revision } from "@melian-agent/core";
import {
	backgroundContext as context,
	createMemoryStorage,
	createRegistry,
	createReviewRegistry,
	defineDoc,
	defineExtension,
	defineTask,
	type Harness,
	openHarness,
	openSqliteStorage,
	summarizeReview,
} from "@melian-agent/pipeline";
import {
	createFakeModels,
	fauxAssistantMessage,
	fauxToolCall,
	scriptConversations,
	textOf,
} from "@melian-agent/pipeline/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VerdictDocument } from "../src/adjudication.ts";
import { builtBy } from "../src/built-by.ts";
import type { ConversationId, TaskId } from "../src/harness.ts";
import {
	exportedWalkthrough,
	publishedWalkthrough,
	publishedWalkthroughNote,
	SummaryIndex,
	SummaryResult,
	SummaryTask,
	summarizeExtension,
	WalkthroughPrompt,
	walkthroughRequest,
} from "../src/summarize.ts";
import { baseAndHead, isolatedGitEnv } from "./fixtures/repo.ts";

// The walkthrough code's version and whether the install is identified, which a test moves to stand for another build.
const build = vi.hoisted(() => ({ walkthrough: "recorded", identified: true }));
vi.mock("../src/code-version.ts", async (importOriginal) => ({
	...(await importOriginal<object>()),
	codeVersion: (producer: string) => (producer === "walkthrough" ? build.walkthrough : "recorded"),
	melianInstall: () => ({ digest: "installed", identified: build.identified, outside: [], entries: [] }),
}));

let repo: string;
let harness: Harness;
const fake = () => createFakeModels({ models: [{ id: "scripted" }, { id: "other" }] });
let models: ReturnType<typeof fake>;
let changeset: Changeset;
let config: MelianConfig;
beforeEach(async () => {
	for (const [key, value] of Object.entries(isolatedGitEnv)) vi.stubEnv(key, value);
	repo = baseAndHead({ "src/a.ts": "export const a = 1;\n" }, { "src/a.ts": "export const a = 2;\n" });
	changeset = await Changeset.resolve(repo, "main...feature");
	models = fake();
	harness = await openHarness(createMemoryStorage(), {
		models: models.models,
		registry: createReviewRegistry(),
		settings: { retry: { enabled: false } },
	});
	const root = await harness.root(context);
	await root.commit(async (tx) => {
		(await tx.doc(VerdictDocument, root.id)).provenance = {
			[Revision.key(changeset.revision)]: {
				kind: "pull-request",
				policy: `revision:${changeset.revision.base}`,
				manifest: [],
				lenses: [],
			},
		};
	}, context);
	const ref = models.ref("scripted");
	config = { ...defaultConfig, models: { light: { model: `${ref.provider}/${ref.modelId}` } } };
});
afterEach(async () => {
	await harness?.close(context);
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	rmSync(repo, { recursive: true, force: true });
	build.walkthrough = "recorded";
	build.identified = true;
});
async function stored() {
	return harness.snapshot(VerdictDocument, (await harness.root(context)).id, context);
}
async function summarize(overrides: Partial<Parameters<typeof summarizeReview>[0]> = {}) {
	await summarizeReview({ harness, changeset, config, models: models.review, ...overrides });
	return stored();
}
// The walkthrough an older Melian stored for the revision, or the only one a request wrote there.
function written(doc: Awaited<ReturnType<typeof stored>>, revision: string) {
	const routed = Object.values(doc?.routedWalkthroughs?.[revision] ?? {});
	return doc?.walkthroughs?.[revision] ?? (routed.length === 1 ? routed[0]?.walkthrough : undefined);
}
// The route of the model that wrote the only walkthrough a request wrote for the revision.
function writtenRoute(doc: Awaited<ReturnType<typeof stored>>, revision: string) {
	const routed = Object.values(doc?.routedWalkthroughs?.[revision] ?? {});
	return routed.length === 1 ? routed[0]?.by : undefined;
}
// The key of the walkthrough request for the revision on the light route `ids`, in order, as a summary computes it.
async function keyOf(ids: readonly string[] = ["scripted"], thinking?: "low" | "high") {
	const [model, ...fallbacks] = ids.map((id) => models.ref(id));
	const read = await WalkthroughPrompt.read(changeset);
	return walkthroughRequest({
		revision: Revision.key(changeset.revision),
		prompt: (nonce) => read.render(nonce),
		model: model!,
		fallbacks,
		...(thinking === undefined ? {} : { thinking }),
		paths: ["src/a.ts"],
		nonce: "x".repeat(24),
	}).key;
}
function success(summary = "Changes a value.") {
	return fauxAssistantMessage(
		[fauxToolCall("record_walkthrough", { summary, files: [{ path: "src/a.ts", summary: "Changes a." }] })],
		{ stopReason: "toolUse" },
	);
}
describe("walkthrough summaries", () => {
	it("writes nothing from a walkthrough task the index no longer names", async () => {
		const revision = Revision.key(changeset.revision);
		const root = await harness.root(context);
		const replaced = await root.commit(async (tx) => {
			const task = await tx.createTask(
				SummaryTask,
				{
					...builtBy("walkthrough"),
					root: root.id,
					revision,
					prompt: "Summarise the change.",
					model: models.ref("scripted"),
					paths: ["src/a.ts"],
					key: await keyOf(),
				},
				{ ownership: { kind: "conversation" } },
			);
			(await tx.doc(SummaryIndex, root.id)).tasks[revision] = task + 1000;
			return task;
		}, context);
		scriptConversations(models, [
			{ match: "You write Melian's walkthrough", replies: [success("Written by a replaced task.")] },
		]);
		harness.resume();
		expect((await harness.waitForTask(replaced, context)).state.outcome).toEqual({
			status: "completed",
			result: "superseded",
		});
		const doc = await stored();
		expect(written(doc, revision)).toBeUndefined();
		expect(writtenRoute(doc, revision)).toBeUndefined();
		expect(doc?.walkthroughNotes?.[revision]).toBeUndefined();
		expect(doc?.walkthroughAttempts?.[revision]).toBeUndefined();
	});
	it.each([
		["no light model is configured", { config: { ...defaultConfig, models: {} } }],
		[
			"the light model's credential fails to unlock",
			{
				unlockModels: async () => {
					throw new Error("credential failed");
				},
			},
		],
	])(
		"keeps a stored walkthrough and its route, writing only the note, when a rerun ends in a note because %s",
		async (_name, overrides) => {
			const revision = Revision.key(changeset.revision);
			scriptConversations(models, [{ match: "You write Melian's walkthrough", replies: [success()] }]);
			const route = writtenRoute(await summarize(), revision);
			expect(route).toBeDefined();
			const doc = await summarize({ rerun: true, ...overrides });
			expect(doc?.walkthroughNotes?.[revision]).toBeDefined();
			expect(written(doc, revision)?.summary).toBe("Changes a value.");
			expect(writtenRoute(doc, revision)).toBe(route);
		},
	);
	it("keeps a walkthrough a concurrent call stored while this call's credential unlock failed", async () => {
		const revision = Revision.key(changeset.revision);
		const key = await keyOf();
		const root = await harness.root(context);
		const doc = await summarize({
			unlockModels: async () => {
				await root.commit(async (tx) => {
					const document = await tx.doc(VerdictDocument, root.id);
					document.routedWalkthroughs = {
						[revision]: {
							[key]: {
								walkthrough: { summary: "Written by a concurrent call.", files: [] },
								by: "faux/scripted@",
							},
						},
					};
				}, context);
				throw new Error("credential failed");
			},
		});
		expect(written(doc, revision)?.summary).toBe("Written by a concurrent call.");
		expect(writtenRoute(doc, revision)).toBe("faux/scripted@");
	});
	it("writes its own walkthrough when another request's lands between its reads and its commit", async () => {
		const revision = Revision.key(changeset.revision);
		const other = await keyOf(["other"]);
		const root = await harness.root(context);
		const asked: string[] = [];
		scriptConversations(models, [
			{
				match: "You write Melian's walkthrough",
				replies: [
					(_messages: unknown, model: string) => {
						asked.push(model);
						return success("Written on the wanted route.");
					},
				],
			},
		]);
		const doc = await summarize({
			unlockModels: async () => {
				await root.commit(async (tx) => {
					const document = await tx.doc(VerdictDocument, root.id);
					document.routedWalkthroughs = {
						[revision]: {
							[other]: { walkthrough: { summary: "Written on another route.", files: [] }, by: "faux/other@" },
						},
					};
				}, context);
			},
		});
		expect(asked).toEqual(["scripted"]);
		expect(doc?.routedWalkthroughs?.[revision]).toEqual({
			[other]: { walkthrough: { summary: "Written on another route.", files: [] }, by: "faux/other@" },
			[await keyOf()]: {
				walkthrough: expect.objectContaining({ summary: "Written on the wanted route." }),
				by: "faux/scripted@",
			},
		});
	});
	it("keeps a walkthrough stored without a route between its reads and its commit, and asks no model", async () => {
		const revision = Revision.key(changeset.revision);
		const root = await harness.root(context);
		const before = models.provider.state.callCount;
		const doc = await summarize({
			unlockModels: async () => {
				await root.commit(async (tx) => {
					(await tx.doc(VerdictDocument, root.id)).walkthroughs = {
						[revision]: { summary: "Stored before routes.", files: [] },
					};
				}, context);
			},
		});
		expect(models.provider.state.callCount).toBe(before);
		expect(written(doc, revision)?.summary).toBe("Stored before routes.");
		expect(doc?.walkthroughNotes?.[revision]).toBeUndefined();
	});
	it("creates its own task when another call indexes a task on another route between its reads and its commit", async () => {
		const revision = Revision.key(changeset.revision);
		const root = await harness.root(context);
		const asked: string[] = [];
		const reply = (summary: string) => (_messages: unknown, model: string) => {
			asked.push(model);
			return success(summary);
		};
		scriptConversations(models, [
			{
				match: "You write Melian's walkthrough",
				replies: [reply("Written on the first."), reply("Written on the second.")],
			},
		]);
		const other = models.ref("other");
		const doc = await summarize({
			config: { ...config, models: { light: { model: `${other.provider}/${other.modelId}` } } },
			unlockModels: async () => {
				await root.commit(async (tx) => {
					const task = await tx.createTask(
						SummaryTask,
						{
							...builtBy("walkthrough"),
							root: root.id,
							revision,
							prompt: "Summarise the change.",
							model: models.ref("scripted"),
							paths: ["src/a.ts"],
						},
						{ ownership: { kind: "conversation" } },
					);
					(await tx.doc(SummaryIndex, root.id)).tasks[revision] = task;
				}, context);
			},
		});
		expect(asked).toContain("other");
		expect(writtenRoute(doc, revision)).toBe(`${other.provider}/${other.modelId}@`);
	});
	it("removes a walkthrough's route with the walkthrough when a rerun fails", async () => {
		const revision = Revision.key(changeset.revision);
		scriptConversations(models, [
			{ match: "You write Melian's walkthrough", replies: [success(), fauxAssistantMessage("No tool used.")] },
		]);
		expect(writtenRoute(await summarize(), revision)).toBeDefined();
		const doc = await summarize({ rerun: true });
		expect(doc?.routedWalkthroughs).toEqual({});
	});
	it("writes its own walkthrough beside another revision's", async () => {
		const revision = Revision.key(changeset.revision);
		const root = await harness.root(context);
		await root.commit(async (tx) => {
			(await tx.doc(VerdictDocument, root.id)).routedWalkthroughs = {
				"other..revision": {
					[await keyOf()]: { walkthrough: { summary: "Another revision's.", files: [] }, by: "faux/scripted@" },
				},
			};
		}, context);
		scriptConversations(models, [{ match: "You write Melian's walkthrough", replies: [success()] }]);
		const doc = await summarize();
		expect(written(doc, revision)?.summary).toBe("Changes a value.");
		expect(written(doc, "other..revision")?.summary).toBe("Another revision's.");
	});
	it("applies thinking to a light route supplied through accept alone", async () => {
		scriptConversations(models, [{ match: "You write Melian's walkthrough", replies: [success()] }]);
		const doc = await summarize({
			config: { ...config, models: { light: { accept: ["faux/scripted"], thinking: "high" } } },
		});
		expect(written(doc, Revision.key(changeset.revision))?.summary).toBe("Changes a value.");
	});
	it("distinguishes a thinking-only light route from an empty legacy route", async () => {
		const revision = Revision.key(changeset.revision);
		expect(
			(await summarize({ config: { ...config, models: { light: { thinking: "high" } } } }))?.walkthroughNotes?.[
				revision
			],
		).toContain("No light model is configured.");
		expect((await summarize({ config: { ...config, models: { light: {} } } }))?.walkthroughNotes?.[revision]).toBe(
			"No walkthrough available. The summariser failed.",
		);
	});
	it("notes no light model for a pull request whose verdict document does not exist yet", async () => {
		const empty = await openHarness(createMemoryStorage(), {
			models: models.models,
			registry: createReviewRegistry(),
			settings: { retry: { enabled: false } },
		});
		try {
			await summarizeReview({
				harness: empty,
				changeset,
				config: { ...config, models: {} },
				models: models.review,
				origin: {
					kind: "pull-request",
					repository: { owner: "melian-agent", name: "example" },
					pullRequest: 7,
					base: changeset.revision.base,
					head: changeset.revision.head,
				},
			});
			const doc = await empty.snapshot(VerdictDocument, (await empty.root(context)).id, context);
			expect(doc?.walkthroughNotes?.[Revision.key(changeset.revision)]).toBe(
				"No walkthrough available. No light model is configured.",
			);
		} finally {
			await empty.close(context);
		}
	});
	it("tells the host it asked no request when the walkthrough is disabled", async () => {
		const asked = vi.fn();
		await summarize({
			config: {
				...config,
				publish: { ...config.publish, walkthrough: { ...config.publish.walkthrough, enabled: false } },
			},
			asked,
		});
		expect(asked.mock.calls).toEqual([[undefined]]);
	});
	it("skips disabled walkthroughs and range reviews", async () => {
		const auth = vi.spyOn(models.models, "checkAuth");
		await summarize({
			config: {
				...config,
				publish: { ...config.publish, walkthrough: { ...config.publish.walkthrough, enabled: false } },
			},
		});
		const root = await harness.root(context);
		await root.commit(async (tx) => {
			(await tx.doc(VerdictDocument, root.id)).provenance![Revision.key(changeset.revision)]!.kind = "range";
		}, context);
		await summarize();
		expect(auth).not.toHaveBeenCalled();
		expect((await stored())?.routedWalkthroughs).toBeUndefined();
		expect((await stored())?.walkthroughNotes).toBeUndefined();
	});
	it("distinguishes no route from no credentials and retries after credentials arrive", async () => {
		const revision = Revision.key(changeset.revision);
		expect((await summarize({ config: { ...config, models: {} } }))?.walkthroughNotes?.[revision]).toContain(
			"No light model is configured.",
		);
		const auth = vi.spyOn(models.models, "checkAuth").mockResolvedValue(undefined);
		expect((await summarize())?.walkthroughNotes?.[revision]).toContain("No light model has credentials.");
		auth.mockRestore();
		scriptConversations(models, [{ match: "You write Melian's walkthrough", replies: [success()] }]);
		const doc = await summarize();
		expect(written(doc, revision)?.summary).toBe("Changes a value.");
		expect(doc?.walkthroughNotes?.[revision]).toBeUndefined();
	});
	it("resolves the light model through the review's stored plan, not the configuration", async () => {
		const revision = Revision.key(changeset.revision);
		const ref = models.ref("scripted");
		const withPlan = async (light: {
			status: "routed" | "unrouted";
			models: { model: string; credential: string }[];
		}) => {
			const root = await harness.root(context);
			await root.commit(async (tx) => {
				const stored = (await tx.doc(VerdictDocument, root.id)).provenance![revision]!;
				stored.plan = { tiers: [{ tier: "light", ...light }], lenses: [] };
			}, context);
		};
		await withPlan({ status: "unrouted", models: [] });
		expect((await summarize())?.walkthroughNotes?.[revision]).toContain("No light model is configured.");
		await withPlan({ status: "routed", models: [{ model: `${ref.provider}/${ref.modelId}`, credential: "test" }] });
		scriptConversations(models, [{ match: "You write Melian's walkthrough", replies: [success()] }]);
		expect(written(await summarize({ config: { ...config, models: {} } }), revision)?.summary).toBe(
			"Changes a value.",
		);
	});
	it("writes the walkthrough on the head when a fallback's credential check throws", async () => {
		const unreadable = createFakeModels({ provider: "unreadable", models: [{ id: "fallback-light" }] });
		const fallback = unreadable.ref();
		const head = models.ref("scripted");
		const headAuth = await models.models.checkAuth(head.provider);
		vi.spyOn(models.models, "getModel").mockImplementation((provider, id) =>
			provider === fallback.provider ? unreadable.models.getModel(provider, id) : models.provider.getModel(id),
		);
		vi.spyOn(models.models, "checkAuth").mockImplementation((provider) =>
			provider === fallback.provider ? Promise.reject(new Error("store unreadable")) : Promise.resolve(headAuth),
		);
		scriptConversations(models, [{ match: "You write Melian's walkthrough", replies: [success()] }]);
		const revision = Revision.key(changeset.revision);
		const unlock = vi.fn(async () => {});
		const result = await summarize({
			config: {
				...config,
				models: {
					light: {
						model: `${head.provider}/${head.modelId}`,
						fallbacks: [`${fallback.provider}/${fallback.modelId}`],
					},
				},
			},
			unlockModels: unlock,
		});

		expect(written(result, revision)?.summary).toBe("Changes a value.");
		expect(unlock.mock.calls).toEqual([[[head.provider]]]);
	});
	it("unlocks every provider of its light route, a fallback's on another provider included", async () => {
		const other = createFakeModels({ provider: "walk-fallback", models: [{ id: "fallback-light" }] });
		const fallback = other.ref();
		const head = models.ref("scripted");
		const headAuth = await models.models.checkAuth(head.provider);
		vi.spyOn(models.models, "getModel").mockImplementation((provider, id) =>
			provider === fallback.provider ? other.models.getModel(provider, id) : models.provider.getModel(id),
		);
		vi.spyOn(models.models, "checkAuth").mockResolvedValue(headAuth);
		scriptConversations(models, [{ match: "You write Melian's walkthrough", replies: [success()] }]);
		const unlock = vi.fn(async () => {});
		const result = await summarize({
			config: {
				...config,
				models: {
					light: {
						model: `${head.provider}/${head.modelId}`,
						fallbacks: [`${fallback.provider}/${fallback.modelId}`],
					},
				},
			},
			unlockModels: unlock,
		});

		expect(written(result, Revision.key(changeset.revision))?.summary).toBe("Changes a value.");
		expect(unlock.mock.calls).toEqual([[[head.provider, fallback.provider]]]);
	});
	it("unlocks, uses and records a credentialed fallback when the first light model has no credentials", async () => {
		const unavailable = createFakeModels({
			provider: "uncredentialed",
			models: [{ id: "first-light" }],
			auth: "none",
		});
		const first = unavailable.ref();
		const fallback = models.ref("scripted");
		const fallbackAuth = await models.models.checkAuth(fallback.provider);
		vi.spyOn(models.models, "getModel").mockImplementation((provider, id) =>
			provider === first.provider ? unavailable.models.getModel(provider, id) : models.provider.getModel(id),
		);
		vi.spyOn(models.models, "checkAuth").mockImplementation((provider, options) =>
			provider === first.provider ? unavailable.models.checkAuth(provider, options) : Promise.resolve(fallbackAuth),
		);
		expect(await unavailable.models.checkAuth(first.provider)).toBeUndefined();
		const used: string[] = [];
		const before: number[] = [];
		const unlock = vi.fn(async () => {
			before.push(models.provider.state.callCount);
		});
		scriptConversations(models, [
			{
				match: "You write Melian's walkthrough",
				replies: [
					(_messages, model) => {
						used.push(model);
						return success();
					},
				],
			},
		]);
		const revision = Revision.key(changeset.revision);
		const result = await summarize({
			config: {
				...config,
				models: {
					light: {
						model: `${first.provider}/${first.modelId}`,
						fallbacks: [`${fallback.provider}/${fallback.modelId}`],
					},
				},
			},
			unlockModels: unlock,
		});
		expect(written(result, revision)?.summary).toBe("Changes a value.");
		expect(used).toEqual([fallback.modelId]);
		expect(unlock).toHaveBeenCalledOnce();
		expect(unlock).toHaveBeenCalledWith([fallback.provider]);
		expect(before).toEqual([0]);
		const index = defineDoc<{ tasks: Record<string, number>; counted: Record<string, number> }>({
			kind: "melian.summaries",
			version: 2,
			scope: "conversation",
			history: "rewindable",
			fork: "asOf",
			initial: () => ({ tasks: {}, counted: {} }),
		});
		const root = await harness.root(context);
		await root.commit(async (tx) => {
			const task = (await tx.doc(index, root.id)).tasks[revision]!;
			expect((await tx.task(task as TaskId))?.input).toMatchObject({
				root: root.id,
				revision,
				model: fallback,
			});
		}, context);
	});
	describe("on a light route whose first model refuses", () => {
		const limit = "You have hit your ChatGPT usage limit (plus plan). Try again in ~5 min.";
		const filtered = "The model refused to complete the request";
		const failed = (errorMessage: string) => fauxAssistantMessage("", { stopReason: "error", errorMessage });
		// Each reply records the model it reached, so a test asserts the request reached the fallback. The first also reads
		// the walkthrough's own conversation from its running task, since a terminal task keeps no checkpoint.
		let child: Promise<ConversationId> | undefined;
		const routed = (replies: ReturnType<typeof fauxAssistantMessage>[]) => {
			const used: string[] = [];
			child = undefined;
			scriptConversations(models, [
				{
					match: "You write Melian's walkthrough",
					replies: replies.map((reply) => (_messages: unknown, model: string) => {
						used.push(model);
						child ??= running();
						return reply;
					}),
				},
			]);
			return used;
		};
		async function running(): Promise<ConversationId> {
			const root = await harness.root(context);
			const task = (await harness.snapshot(SummaryIndex, root.id, context))!.tasks[
				Revision.key(changeset.revision)
			]!;
			const record = await harness.getTask(task as TaskId, context);
			return (record!.state.checkpoint as { child: ConversationId }).child;
		}
		const onRoute = (): MelianConfig => {
			const [head, fallback] = [models.ref("scripted"), models.ref("other")];
			return {
				...config,
				models: {
					light: {
						model: `${head.provider}/${head.modelId}`,
						fallbacks: [`${fallback.provider}/${fallback.modelId}`],
					},
				},
			};
		};
		// The models the walkthrough's own conversation records: the one that answered and those that refused before it.
		async function answered() {
			const { model, refused } = (await harness.snapshot(SummaryResult, await child!, context)) ?? {};
			return { model, refused };
		}
		const name = (id: string) => `${models.ref(id).provider}/${id}`;
		it.each([
			["a usage limit", limit],
			["a content filter's refusal", filtered],
		])("moves to the next model on %s, and records which refused and which answered", async (_label, message) => {
			const used = routed([failed(message), success()]);
			const unlock = vi.fn(async () => {});
			const revision = Revision.key(changeset.revision);
			const doc = await summarize({ config: onRoute(), unlockModels: unlock });
			expect(used).toEqual(["scripted", "other"]);
			expect(written(doc, revision)?.summary).toBe("Changes a value.");
			expect(writtenRoute(doc, revision)).toBe(`${name("other")}@`);
			expect(doc?.walkthroughNotes?.[revision]).toBeUndefined();
			expect(unlock.mock.calls).toEqual([[[models.ref("scripted").provider]]]);
			expect(await answered()).toEqual({ model: name("other"), refused: [name("scripted")] });
			expect(JSON.stringify(doc)).not.toContain(message);
		});
		it.each([
			["at its own level", "high", "high"],
			["at the route's level when it names none", undefined, "low"],
		] as const)("asks a fallback %s, and stores its walkthrough by that level", async (_label, own, level) => {
			const levels: (string | undefined)[] = [];
			const at =
				(reply: ReturnType<typeof fauxAssistantMessage>) =>
				(_messages: unknown, _model: string, reasoning?: string) => {
					levels.push(reasoning);
					return reply;
				};
			scriptConversations(models, [
				{ match: "You write Melian's walkthrough", replies: [at(failed(limit)), at(success())] },
			]);
			const fallback = models.ref("other");
			const revision = Revision.key(changeset.revision);
			const doc = await summarize({
				config: {
					...onRoute(),
					models: {
						light: {
							...onRoute().models.light,
							thinking: "low",
							fallbacks: [
								{
									model: `${fallback.provider}/${fallback.modelId}`,
									...(own === undefined ? {} : { thinking: own }),
								},
							],
						},
					},
				},
			});
			expect(levels).toEqual(["low", level]);
			expect(writtenRoute(doc, revision)).toBe(`${name("other")}@${level}`);
		});
		// Records that the round was decided under a plan whose light route is `ids`, in order.
		async function decidedOn(ids: readonly string[], walkthrough?: string) {
			const plan = ReviewPlan.from({
				tiers: [
					{
						tier: "light",
						status: "routed",
						models: ids.map((id) => ({ model: name(id), credential: "test" })),
					},
				],
				lenses: [],
			});
			const root = await harness.root(context);
			await root.commit(async (tx) => {
				(await tx.doc(VerdictDocument, root.id)).provenance = {
					[Revision.key(changeset.revision)]: {
						kind: "pull-request",
						policy: `revision:${changeset.revision.base}`,
						manifest: [],
						lenses: [],
						plan: plan.toJSON(),
						...(walkthrough === undefined ? {} : { walkthrough }),
					},
				};
			}, context);
		}
		// Each walkthrough request's key, in the order the summaries asked them.
		let keys: (string | undefined)[] = [];
		const asked = (key: string | undefined) => {
			keys.push(key);
		};
		const onOther = (): MelianConfig => ({ ...config, models: { light: { model: name("other") } } });
		it("keeps the walkthrough each request wrote, so a rerun that fails over never replaces another plan's on the same model", async () => {
			keys = [];
			const used = routed([success("Written by plan B."), failed(limit), success("The rerun's walkthrough.")]);
			const revision = Revision.key(changeset.revision);
			await summarize({ config: onOther(), asked });
			await summarize({ config: onRoute(), rerun: true, asked });
			expect(used).toEqual(["other", "scripted", "other"]);

			await decidedOn(["other"], keys[0]);
			expect(publishedWalkthrough(await stored(), revision)?.summary).toBe("Written by plan B.");
			await decidedOn(["scripted", "other"], keys[1]);
			expect(publishedWalkthrough(await stored(), revision)?.summary).toBe("The rerun's walkthrough.");
			expect(keys).toHaveLength(2);
			expect(keys[0]).not.toBe(keys[1]);
		});
		it("exports nothing for a rerun every model refuses, and keeps the walkthrough an earlier request wrote", async () => {
			keys = [];
			routed([success("Written by plan B."), failed(limit), failed(limit)]);
			const revision = Revision.key(changeset.revision);
			const root = (await harness.root(context)).id;
			await summarize({ config: onOther(), asked });
			await summarize({ config: onRoute(), rerun: true, asked });

			await decidedOn(["scripted", "other"], keys[1]);
			expect(await exportedWalkthrough(harness, root, revision, context, keys[1])).toBeUndefined();
			await decidedOn(["other"], keys[0]);
			expect(await exportedWalkthrough(harness, root, revision, context, keys[0])).toEqual({
				key: keys[0],
				route: `${name("other")}@`,
				walkthrough: { summary: "Written by plan B.", files: [{ path: "src/a.ts", summary: "Changes a." }] },
			});
		});
		it("files the fallback's walkthrough under its route's request, so a plan that drops it publishes none and asks again", async () => {
			keys = [];
			const used = routed([failed(limit), success("Written on other."), success("Written on scripted.")]);
			const revision = Revision.key(changeset.revision);
			await summarize({ config: onRoute(), asked });
			const root = (await harness.root(context)).id;
			await decidedOn(["scripted", "other"], keys[0]);
			expect((await exportedWalkthrough(harness, root, revision, context, keys[0]))?.route).toBe(
				`${name("other")}@`,
			);

			await decidedOn(["scripted"]);
			const doc = await summarize({ asked });
			await decidedOn(["scripted"], keys[1]);

			expect(used).toEqual(["scripted", "other", "scripted"]);
			expect(keys[1]).not.toBe(keys[0]);
			expect(publishedWalkthrough(await stored(), revision)?.summary).toBe("Written on scripted.");
			expect(doc?.routedWalkthroughs?.[revision]?.[keys[0]!]?.walkthrough.summary).toBe("Written on other.");
		});
		it.each([
			["its first model answers", [success("Written on scripted.")]],
			["every model refuses", [failed(limit), failed(limit)]],
		])("keeps another request's walkthrough on its fallback when %s", async (_label, replies) => {
			routed(replies);
			const revision = Revision.key(changeset.revision);
			const earlier = { walkthrough: { summary: "Round A's walkthrough.", files: [] }, by: `${name("other")}@` };
			const other = await keyOf(["other"]);
			const root = await harness.root(context);
			await root.commit(async (tx) => {
				(await tx.doc(VerdictDocument, root.id)).routedWalkthroughs = { [revision]: { [other]: earlier } };
			}, context);
			const doc = await summarize({ config: onRoute(), rerun: true });

			expect(doc?.routedWalkthroughs?.[revision]?.[other]).toEqual(earlier);
		});
		it("keeps the fallback's walkthrough on a later review whose head is back, and asks no model", async () => {
			const used = routed([failed(limit), success("Written on other."), success("Written on scripted.")]);
			const revision = Revision.key(changeset.revision);
			await summarize({ config: onRoute() });
			const unlock = vi.fn(async () => {});
			const doc = await summarize({ config: onRoute(), unlockModels: unlock });

			expect(used).toEqual(["scripted", "other"]);
			expect(unlock).not.toHaveBeenCalled();
			expect(written(doc, revision)?.summary).toBe("Written on other.");
		});
		it("keeps a fallback's walkthrough of the same request stored between its reads and its commit, and asks no model", async () => {
			const used = routed([success("Written on scripted.")]);
			const revision = Revision.key(changeset.revision);
			const key = await keyOf(["scripted", "other"]);
			const written = { walkthrough: { summary: "Written on other.", files: [] }, by: `${name("other")}@` };
			const root = await harness.root(context);
			const doc = await summarize({
				config: onRoute(),
				unlockModels: async () => {
					await root.commit(async (tx) => {
						(await tx.doc(VerdictDocument, root.id)).routedWalkthroughs = { [revision]: { [key]: written } };
					}, context);
				},
			});

			expect(used).toEqual([]);
			expect(doc?.routedWalkthroughs?.[revision]).toEqual({ [key]: written });
		});
		it("hands the next model the prompt once, with a line saying the model before it failed", async () => {
			const seen: unknown[][] = [];
			scriptConversations(models, [
				{
					match: "You write Melian's walkthrough",
					replies: [failed(limit), success()].map((reply) => (messages: readonly unknown[]) => {
						seen.push([...messages]);
						return reply;
					}),
				},
			]);
			await summarize({ config: onRoute() });
			const inputs = (messages: unknown[]) =>
				messages
					.filter((message) => (message as { role: string }).role === "user")
					.map((message) => JSON.stringify((message as { content: unknown }).content));
			const [prompt] = inputs(seen[0]!);
			expect(inputs(seen[0]!)).toHaveLength(1);
			const handed = inputs(seen[1]!);
			expect(handed.filter((input) => input === prompt)).toHaveLength(1);
			expect(handed.at(-1)).toContain("The model before you failed");
		});
		it("records only the answering model when the first model answers", async () => {
			const used = routed([success()]);
			await summarize({ config: onRoute() });
			expect(used).toEqual(["scripted"]);
			expect(await answered()).toEqual({
				model: name("scripted"),
				refused: undefined,
			});
		});
		it("stops at the first model on a failure that is not the route's to move past", async () => {
			const used = routed([failed("400 invalid_request_error"), success()]);
			const revision = Revision.key(changeset.revision);
			const doc = await summarize({ config: onRoute() });
			expect(used).toEqual(["scripted"]);
			expect(written(doc, revision)).toBeUndefined();
			expect(doc?.walkthroughNotes?.[revision]).toBe(
				"No walkthrough available. The summariser returned no summary.",
			);
		});
		it("leaves the fixed note when every model of the route refuses", async () => {
			const used = routed([failed(limit), failed(filtered)]);
			const revision = Revision.key(changeset.revision);
			const doc = await summarize({ config: onRoute() });
			expect(used).toEqual(["scripted", "other"]);
			expect(written(doc, revision)).toBeUndefined();
			expect(doc?.walkthroughNotes?.[revision]).toBe(
				"No walkthrough available. The summariser returned no summary.",
			);
			expect(JSON.stringify(doc)).not.toContain(limit);
			expect(await answered()).toEqual({ model: undefined, refused: [name("scripted"), name("other")] });
		});
		it("leaves the fixed note when a route of one model is at its limit", async () => {
			const used = routed([failed(limit), success()]);
			const revision = Revision.key(changeset.revision);
			const head = models.ref("scripted");
			const doc = await summarize({
				config: { ...config, models: { light: { model: `${head.provider}/${head.modelId}` } } },
			});
			expect(used).toEqual(["scripted"]);
			expect(written(doc, revision)).toBeUndefined();
			expect(await answered()).toEqual({ model: undefined, refused: [name("scripted")] });
		});
		it("asks each model of a longer route in turn", async () => {
			const used = routed([failed(limit), failed(filtered), success()]);
			const [head, fallback] = [models.ref("scripted"), models.ref("other")];
			const doc = await summarize({
				config: {
					...config,
					models: {
						light: {
							model: `${head.provider}/${head.modelId}`,
							fallbacks: [`${fallback.provider}/${fallback.modelId}`, `${head.provider}/${head.modelId}`],
						},
					},
				},
			});
			expect(used).toEqual(["scripted", "other", "scripted"]);
			expect(written(doc, Revision.key(changeset.revision))?.summary).toBe("Changes a value.");
			expect(await answered()).toEqual({ model: name("scripted"), refused: [name("scripted"), name("other")] });
		});
		it("asks a route of three at most twice over: two refused tasks make six calls and a third review none", async () => {
			const used = routed([...Array.from({ length: 6 }, () => failed(limit)), success()]);
			const [head, fallback] = [models.ref("scripted"), models.ref("other")];
			const threeModels = {
				...config,
				models: {
					light: {
						model: `${head.provider}/${head.modelId}`,
						fallbacks: [`${fallback.provider}/${fallback.modelId}`, `${head.provider}/${head.modelId}`],
					},
				},
			};
			const revision = Revision.key(changeset.revision);
			const first = await summarize({ config: threeModels });
			expect(used).toHaveLength(3);
			expect(first?.walkthroughAttempts?.[revision]).toBe(1);
			const second = await summarize({ config: threeModels });
			expect(used).toHaveLength(6);
			expect(second?.walkthroughAttempts?.[revision]).toBe(2);
			const third = await summarize({ config: threeModels });
			expect(used).toHaveLength(6);
			expect(written(third, revision)).toBeUndefined();
		});
		it("stops at the first model when its request faults, whatever the fault says", async () => {
			const getModel = models.models.getModel.bind(models.models);
			let asked = 0;
			vi.spyOn(models.models, "getModel").mockImplementation((provider, modelId) => {
				if (modelId === "scripted" && ++asked > 1) throw new Error("503 overloaded_error");
				return getModel(provider, modelId);
			});
			const used = routed([success()]);
			const doc = await summarize({ config: onRoute() });
			expect(used).toEqual([]);
			expect(written(doc, Revision.key(changeset.revision))).toBeUndefined();
		});
		it("checkpoints the next model it asks, so a resume asks that one", async () => {
			let resumed: Promise<unknown> | undefined;
			scriptConversations(models, [
				{
					match: "You write Melian's walkthrough",
					replies: [
						failed(limit),
						() => {
							resumed = (async () => {
								const root = await harness.root(context);
								const task = (await harness.snapshot(SummaryIndex, root.id, context))!.tasks[
									Revision.key(changeset.revision)
								]!;
								return (await harness.getTask(task as TaskId, context))!.state.checkpoint;
							})();
							return success();
						},
					],
				},
			]);
			await summarize({ config: onRoute() });
			expect(await resumed).toEqual({ phase: "summarize", child: expect.any(Number), attempt: 1 });
		});
		it("resumes on the model its checkpoint names, under that attempt's request", async () => {
			const scratch = mkdtempSync(join(tmpdir(), "melian-walkthrough-resume-"));
			const reopen = async () =>
				openHarness(await openSqliteStorage(join(scratch, "store.sqlite")), {
					models: models.models,
					registry: createReviewRegistry(),
					settings: { retry: { enabled: false } },
				});
			try {
				await harness.close(context);
				harness = await reopen();
				const revision = Revision.key(changeset.revision);
				const seeded = await harness.root(context);
				await seeded.commit(async (tx) => {
					(await tx.doc(VerdictDocument, seeded.id)).provenance = {
						[revision]: {
							kind: "pull-request",
							policy: `revision:${changeset.revision.base}`,
							manifest: [],
							lenses: [],
						},
					};
				}, context);
				// The first harness stops while the fallback's request is open, after the checkpoint names it.
				let reached!: () => void;
				const parked = new Promise<void>((resolve) => {
					reached = resolve;
				});
				let release!: (reply: ReturnType<typeof fauxAssistantMessage>) => void;
				scriptConversations(models, [
					{
						match: "You write Melian's walkthrough",
						replies: [
							failed(limit),
							() => {
								reached();
								return new Promise((resolve) => {
									release = resolve;
								});
							},
						],
					},
				]);
				const review = summarize({ config: onRoute() }).catch(() => undefined);
				await parked;
				const root = await harness.root(context);
				const task = (await harness.snapshot(SummaryIndex, root.id, context))!.tasks[revision]! as TaskId;
				const { child: conversation, ...checkpoint } = (await harness.getTask(task, context))!.state.checkpoint as {
					child: ConversationId;
				};
				expect(checkpoint).toEqual({ phase: "summarize", attempt: 1 });
				const closing = harness.close(context);
				release(failed(limit));
				await closing;
				await review;

				harness = await reopen();
				const used: string[] = [];
				scriptConversations(models, [
					{
						match: "You write Melian's walkthrough",
						replies: [
							(_messages, model) => {
								used.push(model);
								return success("Written on resume.");
							},
						],
					},
				]);
				harness.resume();
				expect((await harness.waitForTask(task, context)).state.outcome).toEqual({
					status: "completed",
					result: "recorded",
				});
				// A resume replays each settled attempt by its request ID; one that asked a model again would fail here.
				expect(used).toEqual(["other"]);
				const submissions = await harness.snapshot(SummaryResult, conversation, context);
				expect(submissions).toMatchObject({ model: name("other"), refused: [name("scripted")] });
				const doc = await stored();
				expect(written(doc, revision)?.summary).toBe("Written on resume.");
				expect(writtenRoute(doc, revision)).toBe(`${name("other")}@`);
			} finally {
				rmSync(scratch, { recursive: true, force: true });
			}
		});
		it("moves past a model the harness no longer knows", async () => {
			const getModel = models.models.getModel.bind(models.models);
			let asked = 0;
			vi.spyOn(models.models, "getModel").mockImplementation((provider, modelId) =>
				modelId === "scripted" && ++asked > 1 ? undefined : getModel(provider, modelId),
			);
			const used = routed([success()]);
			const doc = await summarize({ config: onRoute() });
			expect(used).toEqual(["other"]);
			expect(written(doc, Revision.key(changeset.revision))?.summary).toBe("Changes a value.");
			expect(await answered()).toEqual({ model: name("other"), refused: [name("scripted")] });
		});
	});
	it("stores fixed notes for provider errors and no tool call, then stops after two attempts", async () => {
		const revision = Revision.key(changeset.revision);
		for (const reply of [
			fauxAssistantMessage("", { stopReason: "error", errorMessage: "private provider detail" }),
			fauxAssistantMessage("No tool used."),
		]) {
			scriptConversations(models, [{ match: "You write Melian's walkthrough", replies: [reply] }]);
			const doc = await summarize();
			expect(written(doc, revision)).toBeUndefined();
			expect(doc?.walkthroughNotes?.[revision]).toBe(
				"No walkthrough available. The summariser returned no summary.",
			);
			expect(JSON.stringify(doc?.walkthroughNotes)).not.toContain("private provider detail");
		}
		const captured = scriptConversations(models, [{ match: "You write Melian's walkthrough", replies: [success()] }]);
		await summarize();
		await summarize();
		expect(captured["You write Melian's walkthrough"]).toHaveLength(0);
		scriptConversations(models, [{ match: "You write Melian's walkthrough", replies: [success("Rerun summary.")] }]);
		expect(written(await summarize({ rerun: true }), revision)?.summary).toBe("Rerun summary.");
	});
	it("unlocks the route's providers for a rerun once the attempts are spent", async () => {
		for (let attempt = 0; attempt < 2; attempt++) {
			scriptConversations(models, [
				{ match: "You write Melian's walkthrough", replies: [fauxAssistantMessage("No.")] },
			]);
			await summarize();
		}
		scriptConversations(models, [{ match: "You write Melian's walkthrough", replies: [success("Rerun summary.")] }]);
		const unlock = vi.fn(async () => {});
		const doc = await summarize({ rerun: true, unlockModels: unlock });
		expect(written(doc, Revision.key(changeset.revision))?.summary).toBe("Rerun summary.");
		expect(unlock.mock.calls).toEqual([[[models.ref().provider]]]);
	});
	it("summarises once across two reviews and reads the stored walkthrough the second time", async () => {
		const captured = scriptConversations(models, [{ match: "You write Melian's walkthrough", replies: [success()] }]);
		const revision = Revision.key(changeset.revision);
		expect(written(await summarize(), revision)?.summary).toBe("Changes a value.");
		const result = await summarize();
		expect(written(result, revision)?.summary).toBe("Changes a value.");
		expect(captured["You write Melian's walkthrough"]).toHaveLength(1);
	});
	it("unlocks credentials once, before the first request, and not for a review that reads a stored walkthrough", async () => {
		scriptConversations(models, [{ match: "You write Melian's walkthrough", replies: [success()] }]);
		const before: number[] = [];
		const unlock = vi.fn(async () => {
			before.push(models.provider.state.callCount);
		});
		const revision = Revision.key(changeset.revision);
		expect(written(await summarize({ unlockModels: unlock }), revision)?.summary).toBe("Changes a value.");
		expect(before).toEqual([0]);
		expect(unlock).toHaveBeenCalledWith([models.ref().provider]);

		const repeat = vi.fn(async () => {});
		await summarize({ unlockModels: repeat });
		expect(repeat).not.toHaveBeenCalled();
	});
	it("does not unlock for a review that finds no light model with credentials", async () => {
		vi.spyOn(models.models, "checkAuth").mockResolvedValue(undefined);
		const unlock = vi.fn(async () => {});
		await summarize({ unlockModels: unlock });
		expect(unlock).not.toHaveBeenCalled();
	});
	it.each([
		["no walkthrough is stored", undefined],
		["only another revision's is stored", { other: {} }],
	])("asks for a walkthrough when the verdict names a key and %s", async (_, routed) => {
		const root = await harness.root(context);
		await root.commit(async (tx) => {
			const doc = await tx.doc(VerdictDocument, root.id);
			doc.provenance![Revision.key(changeset.revision)]!.walkthrough = "an earlier request";
			if (routed !== undefined) doc.routedWalkthroughs = routed;
		}, context);
		scriptConversations(models, [{ match: "You write Melian's walkthrough", replies: [success()] }]);
		const asked = vi.fn();
		const doc = await summarize({ asked });
		expect(asked.mock.calls).toEqual([[await keyOf()]]);
		expect(written(doc, Revision.key(changeset.revision))?.summary).toBe("Changes a value.");
	});
	describe("with a walkthrough stored under the key the revision's verdict names", () => {
		// Stores the walkthrough of the light route's request, and names that request's key as the verdict's.
		async function keep(named?: string) {
			scriptConversations(models, [{ match: "You write Melian's walkthrough", replies: [success()] }]);
			await summarize();
			const key = await keyOf();
			const root = await harness.root(context);
			await root.commit(async (tx) => {
				const provenance = (await tx.doc(VerdictDocument, root.id)).provenance![Revision.key(changeset.revision)]!;
				provenance.walkthrough = named ?? key;
			}, context);
			return key;
		}
		it("reports that key when no light model has credentials", async () => {
			const key = await keep();
			vi.spyOn(models.models, "checkAuth").mockResolvedValue(undefined);
			const asked = vi.fn();
			await summarize({ asked });
			expect(asked.mock.calls).toEqual([[key]]);
		});
		it("reports that key when reading the change fails before a request is asked", async () => {
			const key = await keep();
			vi.spyOn(changeset.revision.files, Symbol.iterator).mockImplementationOnce(() => {
				throw new Error("private prompt error");
			});
			const asked = vi.fn();
			await summarize({ asked });
			expect(asked.mock.calls).toEqual([[key]]);
		});
		it("reports no key on a rerun with no credentialed light model, which keeps no walkthrough", async () => {
			await keep();
			vi.spyOn(models.models, "checkAuth").mockResolvedValue(undefined);
			const asked = vi.fn();
			await summarize({ asked, rerun: true });
			expect(asked.mock.calls).toEqual([[undefined]]);
		});
		it("reports no key the verdict names when no walkthrough is stored under it", async () => {
			await keep("another request");
			vi.spyOn(models.models, "checkAuth").mockResolvedValue(undefined);
			const asked = vi.fn();
			await summarize({ asked });
			expect(asked.mock.calls).toEqual([[undefined]]);
		});
	});
	it("checks the light model's credentials without running a command credential", async () => {
		const dir = mkdtempSync(join(tmpdir(), "melian-summary-"));
		try {
			const marker = join(dir, "ran");
			const keyed = createFakeModels({
				provider: "fake-key",
				models: [{ id: "scripted" }],
				credentials: [
					{
						name: "vault",
						provider: "fake-key",
						type: "api_key",
						value: { kind: "command", command: `touch ${marker}; printf key-value` },
						file: "f",
					},
				],
				authPath: join(dir, "auth.json"),
			});
			const ref = keyed.ref("scripted");
			const unlock = vi.fn().mockRejectedValue(new Error("stop before the request"));
			await summarize({
				config: { ...config, models: { light: { model: `${ref.provider}/${ref.modelId}` } } },
				models: keyed.review,
				unlockModels: unlock,
			});
			expect(unlock).toHaveBeenCalledOnce();
			expect(existsSync(marker)).toBe(false);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
	it("asks a persistently failing summariser twice across three reviews, and again on a rerun", async () => {
		const fail = fauxAssistantMessage("", { stopReason: "error", errorMessage: "down" });
		const captured = scriptConversations(models, [
			{ match: "You write Melian's walkthrough", replies: [fail, fail, fail, fail] },
		]);
		for (let review = 0; review < 3; review++) await summarize();
		expect(captured["You write Melian's walkthrough"]).toHaveLength(2);
		await summarize({ rerun: true });
		expect(captured["You write Melian's walkthrough"]).toHaveLength(3);
	});
	it("runs no credential command at the attempt cap, and one once below it", async () => {
		const fail = fauxAssistantMessage("", { stopReason: "error", errorMessage: "down" });
		const captured = scriptConversations(models, [
			{ match: "You write Melian's walkthrough", replies: [fail, fail, fail] },
		]);
		await summarize();
		const belowCap = vi.fn(async () => {});
		await summarize({ unlockModels: belowCap });
		expect(belowCap).toHaveBeenCalledOnce();
		expect(captured["You write Melian's walkthrough"]).toHaveLength(2);
		const atCap = vi.fn(async () => {});
		await summarize({ unlockModels: atCap });
		expect(atCap).not.toHaveBeenCalled();
		expect(captured["You write Melian's walkthrough"]).toHaveLength(2);
		const rerun = vi.fn(async () => {});
		await summarize({ unlockModels: rerun, rerun: true });
		expect(rerun).toHaveBeenCalledOnce();
	});
	it("runs the credential command when it read the cap reached and a rerun meanwhile started a task it attaches to", async () => {
		const fail = fauxAssistantMessage("", { stopReason: "error", errorMessage: "down" });
		const held = Promise.withResolvers<void>();
		scriptConversations(models, [
			{
				match: "You write Melian's walkthrough",
				replies: [
					fail,
					fail,
					async () => {
						await held.promise;
						return success();
					},
				],
			},
		]);
		const revision = Revision.key(changeset.revision);
		const root = await harness.root(context);
		await summarize();
		await summarize();
		const capped = (await harness.snapshot(SummaryIndex, root.id, context))!.tasks[revision]!;
		const snapshot = harness.snapshot.bind(harness) as Harness["snapshot"];
		const getTask = harness.getTask.bind(harness);
		let readCapped = false;
		vi.spyOn(harness, "getTask").mockImplementation(async (...args) => {
			if (args[0] === capped) readCapped = true;
			return getTask(...args);
		});
		let racer: Promise<unknown> | undefined;
		// Once this review has read the capped task and the spent attempts, a --rerun starts a live task, so this
		// review's commit attaches to a task its read never saw.
		vi.spyOn(harness, "snapshot").mockImplementation((async (...args: Parameters<Harness["snapshot"]>) => {
			const read = await snapshot(...args);
			if (racer === undefined && readCapped && (args[0] as unknown) === VerdictDocument) {
				racer = summarize({ rerun: true });
				while ((await snapshot(SummaryIndex, root.id, context))!.tasks[revision] === capped)
					await new Promise((resolve) => setTimeout(resolve, 5));
				setTimeout(() => held.resolve(), 50);
			}
			return read;
		}) as Harness["snapshot"]);
		const unlock = vi.fn(async (_providers: readonly string[]) => {});
		const doc = await summarize({ unlockModels: unlock });
		await racer;
		expect((await harness.snapshot(SummaryIndex, root.id, context))!.tasks[revision]).not.toBe(capped);
		expect(written(doc, revision)?.summary).toBe("Changes a value.");
		expect(unlock.mock.calls).toEqual([[[models.ref("scripted").provider]]]);
	});
	it("runs the credential command when it read the cap reached and a failed rerun meanwhile left an attempt", async () => {
		const fail = fauxAssistantMessage("", { stopReason: "error", errorMessage: "down" });
		const captured = scriptConversations(models, [
			{ match: "You write Melian's walkthrough", replies: [fail, fail, fail, success()] },
		]);
		const revision = Revision.key(changeset.revision);
		const root = await harness.root(context);
		await summarize();
		await summarize();
		const capped = (await harness.snapshot(SummaryIndex, root.id, context))!.tasks[revision]!;
		const snapshot = harness.snapshot.bind(harness) as Harness["snapshot"];
		const getTask = harness.getTask.bind(harness);
		let readCapped = false;
		vi.spyOn(harness, "getTask").mockImplementation(async (...args) => {
			if (args[0] === capped) readCapped = true;
			return getTask(...args);
		});
		let raced = false;
		// Once this review has read the capped task and the spent attempts, a --rerun resets them and fails once, so
		// this review's commit finds an attempt left and creates a task its read never planned.
		vi.spyOn(harness, "snapshot").mockImplementation((async (...args: Parameters<Harness["snapshot"]>) => {
			const read = await snapshot(...args);
			if (!raced && readCapped && (args[0] as unknown) === VerdictDocument) {
				raced = true;
				await summarize({ rerun: true });
			}
			return read;
		}) as Harness["snapshot"]);
		const unlock = vi.fn(async (_providers: readonly string[]) => {});
		const doc = await summarize({ unlockModels: unlock });
		expect(captured["You write Melian's walkthrough"]).toHaveLength(4);
		expect(written(doc, revision)?.summary).toBe("Changes a value.");
		expect(unlock.mock.calls).toEqual([[[models.ref("scripted").provider]]]);
	});
	it("stores the failure note, and runs no second credential command, when its commit fails for another reason", async () => {
		const captured = scriptConversations(models, [{ match: "You write Melian's walkthrough", replies: [success()] }]);
		const revision = Revision.key(changeset.revision);
		const root = harness.root.bind(harness);
		// The walkthrough's commit fails as a full disk would make it fail, which asks for no unlock.
		vi.spyOn(harness, "root").mockImplementationOnce(async (...args) => {
			const conversation = await root(...args);
			let failed = false;
			return new Proxy(conversation, {
				get(target, property) {
					if (property === "commit" && !failed) {
						failed = true;
						return async () => {
							throw new Error("disk full");
						};
					}
					const value = Reflect.get(target, property, target);
					return typeof value === "function" ? value.bind(target) : value;
				},
			});
		});
		const unlock = vi.fn(async (_providers: readonly string[]) => {});
		const doc = await summarize({ unlockModels: unlock });
		expect(written(doc, revision)).toBeUndefined();
		expect(doc?.walkthroughNotes?.[revision]).toBe("No walkthrough available. The summariser failed.");
		expect(unlock.mock.calls).toEqual([[[models.ref("scripted").provider]]]);
		expect(captured["You write Melian's walkthrough"] ?? []).toHaveLength(0);
	});
	it("counts a finished task the index has not counted before deciding to run a credential command", async () => {
		const fail = fauxAssistantMessage("", { stopReason: "error", errorMessage: "down" });
		const captured = scriptConversations(models, [
			{ match: "You write Melian's walkthrough", replies: [fail, fail, fail] },
		]);
		const revision = Revision.key(changeset.revision);
		const root = await harness.root(context);
		await summarize();
		const first = (await harness.snapshot(SummaryIndex, root.id, context))!.tasks[revision]!;
		await summarize();
		const second = (await harness.snapshot(SummaryIndex, root.id, context))!.tasks[revision]!;
		expect(second).not.toBe(first);
		await root.commit(async (tx) => {
			(await tx.doc(VerdictDocument, root.id)).walkthroughAttempts = { [revision]: 1 };
			(await tx.doc(SummaryIndex, root.id)).counted[revision] = first;
		}, context);
		const asked = captured["You write Melian's walkthrough"]!.length;

		const repeat = vi.fn(async () => {});
		await summarize({ unlockModels: repeat });
		expect(repeat).not.toHaveBeenCalled();
		expect((await harness.snapshot(SummaryIndex, root.id, context))!.tasks[revision]).toBe(second);
		expect(captured["You write Melian's walkthrough"]).toHaveLength(asked);

		const rerun = vi.fn(async () => {});
		await summarize({ unlockModels: rerun, rerun: true });
		expect(rerun).toHaveBeenCalledOnce();
	});
	it("catches credential, prompt and missing-extension failures without failing review", async () => {
		const revision = Revision.key(changeset.revision);
		const unlock = vi.fn().mockRejectedValue(new Error("private credential error"));
		expect((await summarize({ unlockModels: unlock }))?.walkthroughNotes?.[revision]).toBe(
			"No walkthrough available. The summariser failed.",
		);
		expect(unlock).toHaveBeenCalledOnce();
		expect(models.provider.state.callCount).toBe(0);
		const files = vi.spyOn(changeset.revision.files, Symbol.iterator).mockImplementationOnce(() => {
			throw new Error("private prompt error");
		});
		expect((await summarize())?.walkthroughNotes?.[revision]).toBe(
			"No walkthrough available. The summariser failed.",
		);
		files.mockRestore();
		await harness.close(context);
		harness = await openHarness(createMemoryStorage(), { models: models.models, registry: createRegistry() });
		const root = await harness.root(context);
		await root.commit(async (tx) => {
			(await tx.doc(VerdictDocument, root.id)).provenance = {
				[revision]: { kind: "pull-request", policy: "config", manifest: [], lenses: [] },
			};
		}, context);
		expect((await summarize())?.walkthroughNotes?.[revision]).toBe(
			"No walkthrough available. The summariser failed.",
		);
	});
	it("resumes an indexed pending task even when the old start counter reached the limit", async () => {
		await harness.close(context);
		const registry = createRegistry();
		harness = await openHarness(createMemoryStorage(), { models: models.models, registry });
		const root = await harness.root(context);
		const revision = Revision.key(changeset.revision);
		const oldIndex = defineDoc<{ tasks: Record<string, number> }>({
			kind: "melian.summaries",
			version: 1,
			scope: "conversation",
			history: "rewindable",
			fork: "asOf",
			initial: () => ({ tasks: {} }),
		});
		await root.commit(async (tx) => {
			const document = await tx.doc(VerdictDocument, root.id);
			document.provenance = { [revision]: { kind: "pull-request", policy: "config", manifest: [], lenses: [] } };
			document.walkthroughAttempts = { [revision]: 2 };
			const task = await tx.createTask(
				SummaryTask,
				{
					...builtBy("walkthrough"),
					root: root.id,
					revision,
					prompt: "Summarise the change.",
					model: models.ref("scripted"),
					paths: ["src/a.ts"],
					key: await keyOf(),
				},
				{ ownership: { kind: "conversation" } },
			);
			(await tx.doc(oldIndex, root.id)).tasks[revision] = task;
		}, context);
		harness.resume();
		const pending = (await harness.inspect(context)).tasks.find(({ record }) => record.kind === "melian.summarize");
		expect(pending?.state.kind).toBe("blocked");
		expect((await summarize())?.walkthroughAttempts?.[revision]).toBe(1);
		expect((await summarize())?.walkthroughAttempts?.[revision]).toBe(1);
		const captured = scriptConversations(models, [{ match: "You write Melian's walkthrough", replies: [success()] }]);
		registry.install(summarizeExtension);
		const result = await summarize();
		expect(written(result, revision)?.summary).toBe("Changes a value.");
		expect(captured["You write Melian's walkthrough"]).toHaveLength(1);
	});

	it("does not charge repeated reviews for a task still pending without its extension", async () => {
		await harness.close(context);
		const registry = createRegistry();
		harness = await openHarness(createMemoryStorage(), { models: models.models, registry });
		const root = await harness.root(context);
		const revision = Revision.key(changeset.revision);
		await root.commit(async (tx) => {
			(await tx.doc(VerdictDocument, root.id)).provenance = {
				[revision]: { kind: "pull-request", policy: "config", manifest: [], lenses: [] },
			};
		}, context);
		await summarize();
		await summarize();
		expect((await stored())?.walkthroughAttempts?.[revision] ?? 0).toBe(0);
		const captured = scriptConversations(models, [{ match: "You write Melian's walkthrough", replies: [success()] }]);
		registry.install(summarizeExtension);
		const result = await summarize();
		expect(written(result, revision)?.summary).toBe("Changes a value.");
		expect(captured["You write Melian's walkthrough"]).toHaveLength(1);
	});

	it("unlocks for a live task it attaches to, even with the attempts spent", async () => {
		await harness.close(context);
		const registry = createRegistry();
		harness = await openHarness(createMemoryStorage(), { models: models.models, registry });
		const root = await harness.root(context);
		const revision = Revision.key(changeset.revision);
		await root.commit(async (tx) => {
			(await tx.doc(VerdictDocument, root.id)).provenance = {
				[revision]: { kind: "pull-request", policy: "config", manifest: [], lenses: [] },
			};
		}, context);
		await summarize();
		await root.commit(async (tx) => {
			(await tx.doc(VerdictDocument, root.id)).walkthroughAttempts = { [revision]: 2 };
		}, context);
		const unlock = vi.fn(async () => {});
		await summarize({ unlockModels: unlock });
		expect(unlock).toHaveBeenCalledOnce();
	});

	it("records a task failure as a fixed note and retries a new task", async () => {
		const wait = vi.spyOn(harness, "waitForTask").mockRejectedValueOnce(new Error("task failed with private detail"));
		scriptConversations(models, [{ match: "You write Melian's walkthrough", replies: [success()] }]);
		expect((await summarize())?.walkthroughNotes?.[Revision.key(changeset.revision)]).toContain(
			"The summariser failed.",
		);
		wait.mockRestore();
		await harness.waitForIdle(context);
		scriptConversations(models, [{ match: "You write Melian's walkthrough", replies: [success("Recovered.")] }]);
		expect(written(await summarize({ rerun: true }), Revision.key(changeset.revision))?.summary).toBe("Recovered.");
	});
	it("records a failed task outcome without throwing", async () => {
		await harness.close(context);
		const failure = defineTask<unknown, { phase: "fail" }, string>({
			name: "melian.summarize",
			version: 3,
			initial: () => ({ phase: "fail" }),
			phases: {
				fail: async (_task, runtime, context) => {
					await runtime.commit(
						() => ({
							status: "terminal",
							outcome: { status: "failed", error: { message: "private task detail" } },
						}),
						context,
					);
				},
			},
			abort: async (_task, runtime, context) => {
				await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context);
			},
		});
		const registry = createRegistry();
		registry.install(defineExtension({ name: "summary-failure", tasks: [failure] }));
		harness = await openHarness(createMemoryStorage(), { models: models.models, registry });
		const root = await harness.root(context);
		await root.commit(async (tx) => {
			(await tx.doc(VerdictDocument, root.id)).provenance = {
				[Revision.key(changeset.revision)]: { kind: "pull-request", policy: "config", manifest: [], lenses: [] },
			};
		}, context);
		const doc = await summarize();
		expect(doc?.walkthroughNotes?.[Revision.key(changeset.revision)]).toBe(
			"No walkthrough available. The summariser failed.",
		);
		expect(JSON.stringify(doc)).not.toContain("private task detail");
	});
	it("starts no third task after two terminal failed summaries across reviews", async () => {
		await harness.close(context);
		const started: TaskId[] = [];
		const failure = defineTask<unknown, { phase: "spawn" }, string>({
			name: "melian.summarize",
			version: 3,
			initial: () => ({ phase: "spawn" }),
			phases: {
				spawn: async (_task, runtime, context) => {
					started.push(runtime.taskId);
					await runtime.commit(
						() => ({ status: "terminal", outcome: { status: "failed", error: { message: "Summary failed." } } }),
						context,
					);
				},
			},
			abort: async (_task, runtime, context) => {
				await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context);
			},
		});
		const registry = createRegistry();
		registry.install(defineExtension({ name: "summary-failure", tasks: [failure] }));
		harness = await openHarness(createMemoryStorage(), { models: models.models, registry });
		const root = await harness.root(context);
		const revision = Revision.key(changeset.revision);
		await root.commit(async (tx) => {
			(await tx.doc(VerdictDocument, root.id)).provenance = {
				[revision]: { kind: "pull-request", policy: "config", manifest: [], lenses: [] },
			};
		}, context);
		for (let review = 0; review < 2; review++) {
			await summarize();
			expect(started).toHaveLength(review + 1);
			expect((await harness.getTask(started[review]!, context))?.state).toMatchObject({
				status: "terminal",
				outcome: { status: "failed" },
			});
		}
		expect(new Set(started).size).toBe(2);
		const doc = await summarize();
		expect(started).toHaveLength(2);
		expect(doc?.walkthroughAttempts?.[revision]).toBe(2);
		expect(written(doc, revision)).toBeUndefined();
		expect(doc?.walkthroughNotes?.[revision]).toBe("No walkthrough available. The summariser failed.");
	});

	it("bounds total input across large changed files", async () => {
		rmSync(repo, { recursive: true, force: true });
		const files = Object.fromEntries(
			Array.from({ length: 20 }, (_, index) => [
				`src/file${String(index).padStart(2, "0")}.ts`,
				`export const value = "${"x".repeat(6500)}";\n`,
			]),
		);
		repo = baseAndHead({ "README.md": "Base.\n" }, files);
		changeset = await Changeset.resolve(repo, "main...feature");
		const root = await harness.root(context);
		await root.commit(async (tx) => {
			(await tx.doc(VerdictDocument, root.id)).provenance = {
				[Revision.key(changeset.revision)]: { kind: "pull-request", policy: "config", manifest: [], lenses: [] },
			};
		}, context);
		const captured = scriptConversations(models, [{ match: "You write Melian's walkthrough", replies: [success()] }]);
		await summarize();
		const prompt = captured["You write Melian's walkthrough"]![0]!.map(textOf).join("\n");
		const blocks = [...prompt.matchAll(/<untrusted-[a-f0-9]+ label="file">\n([\s\S]*?)\n<\/untrusted-[a-f0-9]+>/g)];
		expect(blocks).toHaveLength(9);
		expect(blocks.reduce((size, block) => size + block[1]!.length, 0)).toBe(100_000);
		expect(prompt).toContain("[The remaining files were not read for the summary.]");
		expect(prompt).not.toContain("src/file09.ts");
	});

	// Pi answers the malformed call itself, so nothing of ours runs for it.
	it.each(["before", "after"])(
		"keeps a walkthrough recorded %s a malformed call in one turn, and asks the model nothing more",
		async (place) => {
			const { content } = success("Changes one value.");
			const malformed = fauxToolCall("record_walkthrough", {});
			const captured = scriptConversations(models, [
				{
					match: "You write Melian's walkthrough",
					replies: [
						fauxAssistantMessage(
							(place === "before" ? [...content, malformed] : [malformed, ...content]) as never,
							{ stopReason: "toolUse" },
						),
						fauxAssistantMessage("", { stopReason: "error", errorMessage: "the request is malformed" }),
					],
				},
			]);
			const doc = await summarize();
			expect(written(doc, Revision.key(changeset.revision))).toEqual({
				summary: "Changes one value.",
				files: [{ path: "src/a.ts", summary: "Changes a." }],
			});
			expect(captured["You write Melian's walkthrough"]).toHaveLength(1);
		},
	);

	it("rejects extra properties and validates paths against the changed files", async () => {
		const captured = scriptConversations(models, [
			{
				match: "You write Melian's walkthrough",
				replies: [
					fauxAssistantMessage(
						[fauxToolCall("record_walkthrough", { summary: "summary", files: [], unexpected: "payload" })],
						{ stopReason: "toolUse" },
					),
					fauxAssistantMessage(
						[
							fauxToolCall("record_walkthrough", {
								summary: "summary",
								files: [{ path: "src/a.ts", summary: "summary", unexpected: "payload" }],
							}),
						],
						{ stopReason: "toolUse" },
					),
					fauxAssistantMessage(
						[
							fauxToolCall("record_walkthrough", {
								summary: "s".repeat(4000),
								files: Array.from({ length: 100 }, (_, i) => ({
									path: i === 0 ? "not-changed.ts" : "src/a.ts",
									summary: "x".repeat(2000),
								})),
								diagram: "d".repeat(4000),
							}),
						],
						{ stopReason: "toolUse" },
					),
				],
			},
		]);
		const doc = await summarize();
		const walkthrough = written(doc, Revision.key(changeset.revision));
		expect(walkthrough).toBeDefined();
		expect(walkthrough?.files.every(({ path }) => path === "src/a.ts")).toBe(true);
		expect(JSON.stringify(walkthrough).length).toBeLessThan(17_000);
		const requests = captured["You write Melian's walkthrough"]!;
		expect(requests).toHaveLength(3);
		expect(requests[1]?.map(textOf).join("\n")).toContain("unexpected");
		expect(requests[2]?.map(textOf).join("\n")).toContain("unexpected");
	});
	// A record holds no lone surrogate, so a walkthrough that kept one would fail the review as it exports.
	it("stores half of a character as the replacement character, whether the model wrote it or the cut made it", async () => {
		const pairs = `x${"\u{1F600}".repeat(999)}`;
		scriptConversations(models, [
			{
				match: "You write Melian's walkthrough",
				replies: [
					fauxAssistantMessage(
						[
							fauxToolCall("record_walkthrough", {
								summary: "s\ud800",
								files: ["a", pairs, pairs, pairs, pairs].map((summary) => ({ path: "src/a.ts", summary })),
								diagram: "d\udc00",
							}),
						],
						{ stopReason: "toolUse" },
					),
				],
			},
		]);
		const walkthrough = written(await summarize(), Revision.key(changeset.revision))!;
		expect(walkthrough).toMatchObject({ summary: "s\ufffd", diagram: "d\ufffd" });
		// The first four entries and the last one's path leave 1,962 of the 8,000 units, which end inside a pair.
		expect(walkthrough.files.map(({ summary }) => summary)).toEqual([
			"a",
			pairs,
			pairs,
			pairs,
			`${pairs.slice(0, 1961)}\ufffd`,
		]);
	});

	// The schema counts characters and the cut counts units, so a summary the schema takes can still be cut.
	it("cuts a summary and a diagram inside a character as the replacement character", async () => {
		const long = `x${"\u{1F600}".repeat(3999)}`;
		scriptConversations(models, [
			{
				match: "You write Melian's walkthrough",
				replies: [
					fauxAssistantMessage([fauxToolCall("record_walkthrough", { summary: long, files: [], diagram: long })], {
						stopReason: "toolUse",
					}),
				],
			},
		]);
		const cut = `${long.slice(0, 3999)}\ufffd`;
		expect(written(await summarize(), Revision.key(changeset.revision))).toMatchObject({
			summary: cut,
			diagram: cut,
		});
	});

	describe("started alongside the review, before its verdict records a provenance", () => {
		const pullRequest = {
			kind: "pull-request",
			repository: { owner: "melian-agent", name: "example" },
			pullRequest: 7,
			base: "b".repeat(40),
			head: "c".repeat(40),
		} as const;
		async function withoutProvenance() {
			const root = await harness.root(context);
			await root.commit(async (tx) => {
				delete (await tx.doc(VerdictDocument, root.id)).provenance;
			}, context);
		}
		it("summarises a pull request from the origin it is given", async () => {
			await withoutProvenance();
			scriptConversations(models, [{ match: "You write Melian's walkthrough", replies: [success()] }]);
			const doc = await summarize({ origin: pullRequest });
			expect(written(doc, Revision.key(changeset.revision))?.summary).toBe("Changes a value.");
		});
		it("summarises a pull request from its origin before any verdict document exists", async () => {
			const fresh = await openHarness(createMemoryStorage(), {
				models: models.models,
				registry: createReviewRegistry(),
				settings: { retry: { enabled: false } },
			});
			try {
				scriptConversations(models, [{ match: "You write Melian's walkthrough", replies: [success()] }]);
				await summarizeReview({ harness: fresh, changeset, config, models: models.review, origin: pullRequest });
				const doc = await fresh.snapshot(VerdictDocument, (await fresh.root(context)).id, context);
				expect(written(doc, Revision.key(changeset.revision))?.summary).toBe("Changes a value.");
			} finally {
				await fresh.close(context);
			}
		});
		it("skips a review with neither an origin nor a stored provenance", async () => {
			await withoutProvenance();
			const auth = vi.spyOn(models.models, "checkAuth");
			await summarize();
			expect(auth).not.toHaveBeenCalled();
			expect((await stored())?.routedWalkthroughs).toBeUndefined();
			expect((await stored())?.walkthroughNotes).toBeUndefined();
		});
		it("summarises again when the review's plan routes the walkthrough to another model, and not when it does not", async () => {
			await withoutProvenance();
			const revision = Revision.key(changeset.revision);
			const routed = (id: string) =>
				ReviewPlan.from({
					tiers: [
						{
							tier: "light",
							status: "routed",
							models: [{ model: `${models.ref(id).provider}/${id}`, credential: "test" }],
						},
					],
					lenses: [],
				});
			const seen: string[] = [];
			const reply = (summary: string) => (_messages: unknown, model: string) => {
				seen.push(model);
				return success(summary);
			};
			scriptConversations(models, [
				{
					match: "You write Melian's walkthrough",
					replies: [reply("Written on scripted."), reply("Written on other.")],
				},
			]);
			await summarize({ origin: pullRequest, plan: routed("scripted") });
			await summarize({ origin: pullRequest, plan: routed("scripted") });
			expect(seen).toEqual(["scripted"]);
			const doc = await summarize({ origin: pullRequest, plan: routed("other") });
			expect(seen).toEqual(["scripted", "other"]);
			expect(
				Object.fromEntries(
					Object.values(doc?.routedWalkthroughs?.[revision] ?? {}).map(({ by, walkthrough }) => [
						by,
						walkthrough.summary,
					]),
				),
			).toEqual({
				[`${models.ref("scripted").provider}/scripted@`]: "Written on scripted.",
				[`${models.ref("other").provider}/other@`]: "Written on other.",
			});
		});
		it.each([
			["returns no summary", () => fauxAssistantMessage("No tool call.")],
			["writes its own", () => success("Written on other.")],
		])(
			"keeps the walkthrough the decided round's light route wrote when a review on another route %s",
			async (_name, replacement) => {
				await withoutProvenance();
				const revision = Revision.key(changeset.revision);
				const routed = (id: string) =>
					ReviewPlan.from({
						tiers: [
							{
								tier: "light",
								status: "routed",
								models: [{ model: `${models.ref(id).provider}/${id}`, credential: "test" }],
							},
						],
						lenses: [],
					});
				scriptConversations(models, [
					{ match: "You write Melian's walkthrough", replies: [success("Written on scripted."), replacement()] },
				]);
				await summarize({ origin: pullRequest, plan: routed("scripted") });
				await summarize({ origin: pullRequest, plan: routed("other") });
				const root = await harness.root(context);
				const key = await keyOf(["scripted"]);
				await root.commit(async (tx) => {
					(await tx.doc(VerdictDocument, root.id)).provenance = {
						[revision]: {
							kind: "pull-request",
							policy: `revision:${changeset.revision.base}`,
							manifest: [],
							lenses: [],
							plan: routed("scripted").toJSON(),
							walkthrough: key,
						},
					};
				}, context);
				const doc = await stored();
				expect(publishedWalkthrough(doc, revision)?.summary).toBe("Written on scripted.");
				expect(publishedWalkthroughNote(doc, revision)).toBeUndefined();
			},
		);
		it("summarises again when only the light route's thinking level changes", async () => {
			const asked: string[] = [];
			scriptConversations(models, [
				{
					match: "You write Melian's walkthrough",
					replies: [
						(_messages: unknown, model: string) => {
							asked.push(model);
							return success("At low thinking.");
						},
						(_messages: unknown, model: string) => {
							asked.push(model);
							return success("At high thinking.");
						},
					],
				},
			]);
			const light = config.models.light!;
			await summarize({ config: { ...config, models: { light: { ...light, thinking: "low" } } } });
			const high = { ...config, models: { light: { ...light, thinking: "high" as const } } };
			const doc = await summarize({ config: high });
			expect(asked).toHaveLength(2);
			expect(
				Object.fromEntries(
					Object.values(doc?.routedWalkthroughs?.[Revision.key(changeset.revision)] ?? {}).map(
						({ by, walkthrough }) => [by, walkthrough.summary],
					),
				),
			).toEqual({ [`${light.model}@low`]: "At low thinking.", [`${light.model}@high`]: "At high thinking." });
			await summarize({ config: high });
			expect(asked).toHaveLength(2);
		});
		it("keeps a walkthrough an older Melian stored without its route, and asks no model", async () => {
			const revision = Revision.key(changeset.revision);
			const root = await harness.root(context);
			await root.commit(async (tx) => {
				(await tx.doc(VerdictDocument, root.id)).walkthroughs = {
					[revision]: { summary: "Stored before routes.", files: [{ path: "src/a.ts", summary: "Changes a." }] },
				};
			}, context);
			const before = models.provider.state.callCount;
			const unlock = vi.fn(async () => {});
			const doc = await summarize({ origin: pullRequest, unlockModels: unlock });
			expect(models.provider.state.callCount).toBe(before);
			expect(unlock).not.toHaveBeenCalled();
			expect(written(doc, revision)?.summary).toBe("Stored before routes.");
			expect(doc?.walkthroughNotes).toBeUndefined();
		});
		it("keeps a walkthrough another route wrote while no light model has credentials", async () => {
			const revision = Revision.key(changeset.revision);
			scriptConversations(models, [
				{ match: "You write Melian's walkthrough", replies: [success("Written first.")] },
			]);
			await summarize();
			const other = models.ref("other");
			vi.spyOn(models.models, "checkAuth").mockResolvedValue(undefined);
			const doc = await summarize({
				config: { ...config, models: { light: { model: `${other.provider}/${other.modelId}` } } },
			});
			expect(written(doc, revision)?.summary).toBe("Written first.");
			expect(doc?.walkthroughNotes?.[revision]).toBeUndefined();
		});
		it("counts a failed attempt on top of the attempts already spent", async () => {
			const revision = Revision.key(changeset.revision);
			const root = await harness.root(context);
			await root.commit(async (tx) => {
				(await tx.doc(VerdictDocument, root.id)).walkthroughAttempts = { [revision]: 1 };
			}, context);
			scriptConversations(models, [
				{ match: "You write Melian's walkthrough", replies: [fauxAssistantMessage("No tool used.")] },
			]);
			const doc = await summarize();
			expect(doc?.walkthroughAttempts).toEqual({ [revision]: 2 });
		});
		it("restarts the attempt count on a rerun for its own revision alone", async () => {
			const revision = Revision.key(changeset.revision);
			const root = await harness.root(context);
			await root.commit(async (tx) => {
				(await tx.doc(VerdictDocument, root.id)).walkthroughAttempts = { [revision]: 2, "other..revision": 2 };
			}, context);
			scriptConversations(models, [
				{ match: "You write Melian's walkthrough", replies: [fauxAssistantMessage("No tool used.")] },
			]);
			const doc = await summarize({ rerun: true });
			expect(doc?.walkthroughAttempts).toEqual({ [revision]: 1, "other..revision": 2 });
		});
		it("skips a range origin, whatever a stored provenance says", async () => {
			const auth = vi.spyOn(models.models, "checkAuth");
			await summarize({ origin: { kind: "range" } });
			expect(auth).not.toHaveBeenCalled();
			expect((await stored())?.routedWalkthroughs).toBeUndefined();
			expect((await stored())?.walkthroughNotes).toBeUndefined();
		});
		it("resolves the light model through the plan it is given, not the configuration", async () => {
			await withoutProvenance();
			const revision = Revision.key(changeset.revision);
			const plan = ReviewPlan.from({ tiers: [{ tier: "light", status: "unrouted", models: [] }], lenses: [] });
			expect((await summarize({ origin: pullRequest, plan }))?.walkthroughNotes?.[revision]).toContain(
				"No light model is configured.",
			);
		});
		it.each([
			{ change: "model", seeded: { modelId: "scripted" }, wanted: { modelId: "other" } },
			{
				change: "thinking level",
				seeded: { modelId: "scripted", thinking: "low" as const },
				wanted: { modelId: "scripted", thinking: "high" as const },
			},
		])("replaces a pending task on another light $change rather than attach to it", async ({ seeded, wanted }) => {
			const revision = Revision.key(changeset.revision);
			const root = await harness.root(context);
			const stale = await root.commit(async (tx) => {
				const task = await tx.createTask(
					SummaryTask,
					{
						...builtBy("walkthrough"),
						root: root.id,
						revision,
						prompt: "Summarise the change.",
						model: models.ref(seeded.modelId),
						...("thinking" in seeded ? { thinking: seeded.thinking } : {}),
						paths: ["src/a.ts"],
					},
					{ ownership: { kind: "conversation" } },
				);
				(await tx.doc(SummaryIndex, root.id)).tasks[revision] = task;
				return task;
			}, context);
			const asked: string[] = [];
			const reply = (summary: string) => (_messages: unknown, model: string) => {
				asked.push(model);
				return success(summary);
			};
			scriptConversations(models, [
				{
					match: "You write Melian's walkthrough",
					replies: [reply("Written on the new route."), reply("Written twice.")],
				},
			]);
			const light = models.ref(wanted.modelId);
			const thinking = "thinking" in wanted ? wanted.thinking : undefined;
			const doc = await summarize({
				config: {
					...config,
					models: {
						light: {
							model: `${light.provider}/${light.modelId}`,
							...(thinking === undefined ? {} : { thinking }),
						},
					},
				},
			});
			expect(asked).toEqual([wanted.modelId]);
			expect(written(doc, revision)?.summary).toBe("Written on the new route.");
			expect(writtenRoute(doc, revision)).toBe(`${light.provider}/${light.modelId}@${thinking ?? ""}`);
			const record = await harness.getTask(stale as TaskId, context);
			expect(record?.state.status === "terminal" && record.state.outcome.status).toBe("aborted");
		});
		it("charges no attempt for a pending task it aborts for another route", async () => {
			const revision = Revision.key(changeset.revision);
			const root = await harness.root(context);
			await root.commit(async (tx) => {
				(await tx.doc(VerdictDocument, root.id)).walkthroughAttempts = { [revision]: 1 };
				const task = await tx.createTask(
					SummaryTask,
					{
						...builtBy("walkthrough"),
						root: root.id,
						revision,
						prompt: "Summarise the change.",
						model: models.ref("scripted"),
						paths: ["src/a.ts"],
					},
					{ ownership: { kind: "conversation" } },
				);
				(await tx.doc(SummaryIndex, root.id)).tasks[revision] = task;
			}, context);
			scriptConversations(models, [
				{ match: "You write Melian's walkthrough", replies: [fauxAssistantMessage("No tool used.")] },
			]);
			const other = models.ref("other");
			const doc = await summarize({
				config: { ...config, models: { light: { model: `${other.provider}/${other.modelId}` } } },
			});
			expect(doc?.walkthroughNotes?.[revision]).toBe(
				"No walkthrough available. The summariser returned no summary.",
			);
			expect(doc?.walkthroughAttempts).toEqual({ [revision]: 2 });
		});
		it("charges no attempt for an indexed task that ended aborted, and unlocks the model it then asks", async () => {
			const revision = Revision.key(changeset.revision);
			const root = await harness.root(context);
			const aborted = await root.commit(async (tx) => {
				(await tx.doc(VerdictDocument, root.id)).walkthroughAttempts = { [revision]: 1 };
				const task = await tx.createTask(
					SummaryTask,
					{
						...builtBy("walkthrough"),
						root: root.id,
						revision,
						prompt: "Summarise the change.",
						model: models.ref("scripted"),
						paths: ["src/a.ts"],
					},
					{ ownership: { kind: "conversation" } },
				);
				(await tx.doc(SummaryIndex, root.id)).tasks[revision] = task;
				return task;
			}, context);
			await harness.abortTask(aborted, context);
			harness.resume();
			expect((await harness.waitForTask(aborted, context)).state.outcome.status).toBe("aborted");
			scriptConversations(models, [
				{ match: "You write Melian's walkthrough", replies: [fauxAssistantMessage("No tool used.")] },
			]);
			const unlockModels = vi.fn(async () => {});
			const doc = await summarize({ unlockModels });
			expect(unlockModels).toHaveBeenCalledTimes(1);
			expect(doc?.walkthroughNotes?.[revision]).toBe(
				"No walkthrough available. The summariser returned no summary.",
			);
			expect(doc?.walkthroughAttempts).toEqual({ [revision]: 2 });
		});
		it("unlocks nothing for a pending task on another route once the attempts are spent", async () => {
			const revision = Revision.key(changeset.revision);
			const root = await harness.root(context);
			await root.commit(async (tx) => {
				(await tx.doc(VerdictDocument, root.id)).walkthroughAttempts = { [revision]: 2 };
				const task = await tx.createTask(
					SummaryTask,
					{
						...builtBy("walkthrough"),
						root: root.id,
						revision,
						prompt: "Summarise the change.",
						model: models.ref("scripted"),
						paths: ["src/a.ts"],
					},
					{ ownership: { kind: "conversation" } },
				);
				const index = await tx.doc(SummaryIndex, root.id);
				index.tasks[revision] = task;
				index.counted[revision] = task;
			}, context);
			const unlockModels = vi.fn(async () => {});
			const other = models.ref("other");
			const before = models.provider.state.callCount;
			await summarize({
				config: { ...config, models: { light: { model: `${other.provider}/${other.modelId}` } } },
				unlockModels,
			});
			expect(unlockModels).not.toHaveBeenCalled();
			expect(models.provider.state.callCount).toBe(before);
		});
		it("attaches to a pending task on the light route it wants", async () => {
			const revision = Revision.key(changeset.revision);
			const root = await harness.root(context);
			const pending = await seedKeyed(await keyOf());
			scriptConversations(models, [{ match: "You write Melian's walkthrough", replies: [success()] }]);
			const doc = await summarize();
			expect(written(doc, revision)?.summary).toBe("Changes a value.");
			expect((await harness.snapshot(SummaryIndex, root.id, context))?.tasks[revision]).toBe(pending);
		});
		async function seedKeyed(key: string) {
			const revision = Revision.key(changeset.revision);
			const root = await harness.root(context);
			return root.commit(async (tx) => {
				const task = await tx.createTask(
					SummaryTask,
					{
						...builtBy("walkthrough"),
						root: root.id,
						revision,
						prompt: "Summarise the change.",
						model: models.ref("scripted"),
						paths: ["src/a.ts"],
						key,
					},
					{ ownership: { kind: "conversation" } },
				);
				(await tx.doc(SummaryIndex, root.id)).tasks[revision] = task;
				return task;
			}, context);
		}
		it("replaces a pending task whose request key differs", async () => {
			const revision = Revision.key(changeset.revision);
			const stale = await seedKeyed("another request");
			scriptConversations(models, [{ match: "You write Melian's walkthrough", replies: [success()] }]);
			const doc = await summarize();
			expect(written(doc, revision)?.summary).toBe("Changes a value.");
			const root = await harness.root(context);
			expect((await harness.snapshot(SummaryIndex, root.id, context))?.tasks[revision]).not.toBe(stale);
		});
		const keyNow = async () => {
			const read = await WalkthroughPrompt.read(changeset);
			return walkthroughRequest({
				revision: Revision.key(changeset.revision),
				prompt: (nonce) => read.render(nonce),
				model: models.ref("scripted"),
				paths: ["src/a.ts"],
				nonce: "x".repeat(24),
			}).key;
		};
		it("attaches to a pending task whose request key matches", async () => {
			const revision = Revision.key(changeset.revision);
			const pending = await seedKeyed(await keyNow());
			scriptConversations(models, [{ match: "You write Melian's walkthrough", replies: [success()] }]);
			const doc = await summarize();
			expect(written(doc, revision)?.summary).toBe("Changes a value.");
			const root = await harness.root(context);
			expect((await harness.snapshot(SummaryIndex, root.id, context))?.tasks[revision]).toBe(pending);
		});
		it("replaces a pending task asked on a route whose fallbacks differ", async () => {
			const revision = Revision.key(changeset.revision);
			const read = await WalkthroughPrompt.read(changeset);
			const stale = await seedKeyed(
				walkthroughRequest({
					revision,
					prompt: (nonce) => read.render(nonce),
					model: models.ref("scripted"),
					fallbacks: [models.ref("other")],
					paths: ["src/a.ts"],
					nonce: "x".repeat(24),
				}).key,
			);
			scriptConversations(models, [{ match: "You write Melian's walkthrough", replies: [success()] }]);
			const doc = await summarize();
			expect(written(doc, revision)?.summary).toBe("Changes a value.");
			const root = await harness.root(context);
			expect((await harness.snapshot(SummaryIndex, root.id, context))?.tasks[revision]).not.toBe(stale);
		});
		it("replaces a pending task keyed under another build's walkthrough code", async () => {
			const revision = Revision.key(changeset.revision);
			build.walkthrough = "older";
			const stale = await seedKeyed(await keyNow());
			build.walkthrough = "recorded";
			scriptConversations(models, [{ match: "You write Melian's walkthrough", replies: [success()] }]);
			const doc = await summarize();
			expect(written(doc, revision)?.summary).toBe("Changes a value.");
			const root = await harness.root(context);
			expect((await harness.snapshot(SummaryIndex, root.id, context))?.tasks[revision]).not.toBe(stale);
		});
		it("replaces a pending task whose key matches on an install Melian cannot identify", async () => {
			const revision = Revision.key(changeset.revision);
			build.identified = false;
			const pending = await seedKeyed(await keyNow());
			scriptConversations(models, [{ match: "You write Melian's walkthrough", replies: [success()] }]);
			const doc = await summarize();
			expect(written(doc, revision)?.summary).toBe("Changes a value.");
			const root = await harness.root(context);
			const index = await harness.snapshot(SummaryIndex, root.id, context);
			expect(index?.tasks[revision]).not.toBe(pending);
			expect((await harness.getTask(pending as TaskId, context))?.state).toMatchObject({
				status: "terminal",
				outcome: { status: "aborted" },
			});
		});
		it("creates its own task when one keyed alike appears after the read, on an install Melian cannot identify", async () => {
			const revision = Revision.key(changeset.revision);
			build.identified = false;
			const key = await keyNow();
			let pending: number | undefined;
			scriptConversations(models, [{ match: "You write Melian's walkthrough", replies: [success()] }]);
			await summarize({
				unlockModels: async () => {
					pending = await seedKeyed(key);
				},
			});
			const root = await harness.root(context);
			expect(pending).toBeDefined();
			expect((await harness.snapshot(SummaryIndex, root.id, context))?.tasks[revision]).not.toBe(pending);
		});
	});
});

describe("the walkthrough publication posts", () => {
	const revision = "base..head";
	const walkthrough = { summary: "Changes a value.", files: [{ path: "src/a.ts", summary: "Changes a." }] };
	const planned = (light: { model: string; thinking?: string; own?: string }[]) => ({
		kind: "pull-request" as const,
		policy: "revision:base",
		manifest: [],
		lenses: [],
		plan: {
			tiers: [
				{
					tier: "light",
					status: "routed",
					models: light.map(({ model, own }) => ({
						model,
						credential: "test",
						...(own === undefined ? {} : { thinking: own }),
					})),
					...(light[0]?.thinking === undefined ? {} : { thinking: light[0].thinking }),
				},
			],
			lenses: [],
		},
	});
	const keyed = (summary: string) => ({ walkthrough: { ...walkthrough, summary }, by: "faux/first@" });
	it("is the one written for the request the verdict names, beside another request's and a moved one", () => {
		const state = {
			walkthroughs: { [revision]: { ...walkthrough, summary: "Stored without a route." } },
			routedWalkthroughs: { [revision]: { asked: keyed("Asked."), other: keyed("Other.") } },
			slotWalkthroughs: { [revision]: { "faux/first@": walkthrough } },
			provenance: { [revision]: { ...planned([{ model: "faux/first" }]), walkthrough: "asked" } },
		};
		expect(publishedWalkthrough(state as never, revision)?.summary).toBe("Asked.");
		expect(publishedWalkthroughNote(state as never, revision)).toBeUndefined();
	});
	it("is the one stored without a route when the request the verdict names wrote none, and never a moved one", () => {
		const state = {
			walkthroughs: { [revision]: walkthrough },
			routedWalkthroughs: { [revision]: { other: keyed("Other.") } },
			slotWalkthroughs: { [revision]: { "faux/first@": { ...walkthrough, summary: "Moved." } } },
			provenance: { [revision]: { ...planned([{ model: "faux/first" }]), walkthrough: "asked" } },
		};
		expect(publishedWalkthrough(state as never, revision)).toEqual(walkthrough);
		const none = { ...state, walkthroughs: undefined };
		expect(publishedWalkthrough(none as never, revision)).toBeUndefined();
		expect(publishedWalkthroughNote(none as never, revision)).toBe(
			"No walkthrough available. Another light route wrote it.",
		);
	});
	it("is the one stored without a route when the request the verdict names finds none stored for its revision", () => {
		const provenance = { [revision]: { ...planned([{ model: "faux/first" }]), walkthrough: "asked" } };
		const walkthroughs = { [revision]: walkthrough };
		expect(publishedWalkthrough({ walkthroughs, provenance } as never, revision)).toEqual(walkthrough);
		const elsewhere = { "other..revision": { asked: keyed("Another revision's.") } };
		expect(
			publishedWalkthrough({ walkthroughs, routedWalkthroughs: elsewhere, provenance } as never, revision),
		).toEqual(walkthrough);
	});
	it("is none for a verdict that names no request, though a request wrote one on its plan's model", () => {
		const state = {
			routedWalkthroughs: { [revision]: { asked: keyed("Asked.") } },
			provenance: { [revision]: planned([{ model: "faux/first" }]) },
		};
		expect(publishedWalkthrough(state as never, revision)).toBeUndefined();
	});
	it("is the stored one when the round's plan routes its light tier to the model that wrote it", () => {
		const state = {
			slotWalkthroughs: { [revision]: { "faux/first@": walkthrough } },
			provenance: { [revision]: planned([{ model: "faux/first" }]) },
		};
		expect(publishedWalkthrough(state as never, revision)).toEqual(walkthrough);
	});
	it("is the stored one, with no note, when its route matches the round's light model at an explicit thinking level", () => {
		const state = {
			slotWalkthroughs: { [revision]: { "faux/first@high": walkthrough } },
			provenance: { [revision]: planned([{ model: "faux/first", thinking: "high" }]) },
		};
		expect(publishedWalkthrough(state as never, revision)).toEqual(walkthrough);
		expect(publishedWalkthroughNote(state as never, revision)).toBeUndefined();
	});
	it("is the stored one when the model that wrote it is a fallback of the round's light tier", () => {
		const state = {
			slotWalkthroughs: { [revision]: { "faux/second@": walkthrough } },
			provenance: { [revision]: planned([{ model: "faux/first" }, { model: "faux/second" }]) },
		};
		expect(publishedWalkthrough(state as never, revision)).toEqual(walkthrough);
	});
	it("is the one a light fallback wrote at the level its own entry names, never at the tier's", () => {
		const provenance = {
			[revision]: planned([
				{ model: "faux/first", thinking: "low" },
				{ model: "faux/second", own: "high" },
			]),
		};
		const at = (level: string) => ({
			slotWalkthroughs: { [revision]: { [`faux/second@${level}`]: walkthrough } },
			provenance,
		});
		expect(publishedWalkthrough(at("high") as never, revision)).toEqual(walkthrough);
		expect(publishedWalkthrough(at("low") as never, revision)).toBeUndefined();
	});
	it("is the walkthrough of the round's first light model when its fallback wrote one too", () => {
		const fallback = { ...walkthrough, summary: "Written on the fallback." };
		const state = {
			slotWalkthroughs: { [revision]: { "faux/second@": fallback, "faux/first@": walkthrough } },
			provenance: { [revision]: planned([{ model: "faux/first" }, { model: "faux/second" }]) },
		};
		expect(publishedWalkthrough(state as never, revision)).toEqual(walkthrough);
	});
	it("is none when another plan's light model wrote it", () => {
		const state = {
			slotWalkthroughs: { [revision]: { "faux/other@": walkthrough } },
			provenance: { [revision]: planned([{ model: "faux/first" }]) },
		};
		expect(publishedWalkthrough(state as never, revision)).toBeUndefined();
	});
	it("is none when the round's plan sets another thinking level", () => {
		const state = {
			slotWalkthroughs: { [revision]: { "faux/first@low": walkthrough } },
			provenance: { [revision]: planned([{ model: "faux/first", thinking: "high" }]) },
		};
		expect(publishedWalkthrough(state as never, revision)).toBeUndefined();
	});
	it("is the stored one when an older Melian recorded no route, or the round no plan", () => {
		expect(
			publishedWalkthrough(
				{
					walkthroughs: { [revision]: walkthrough },
					provenance: { [revision]: planned([{ model: "faux/first" }]) },
				} as never,
				revision,
			),
		).toEqual(walkthrough);
		expect(
			publishedWalkthrough(
				{
					slotWalkthroughs: { [revision]: { "faux/other@": walkthrough } },
					provenance: { [revision]: { ...planned([]), plan: undefined } },
				} as never,
				revision,
			),
		).toEqual(walkthrough);
	});
	it("is none when the round's plan routes no light model", () => {
		const state = {
			slotWalkthroughs: { [revision]: { "faux/first@": walkthrough } },
			provenance: {
				[revision]: {
					...planned([]),
					plan: { tiers: [{ tier: "light", status: "unrouted", models: [] }], lenses: [] },
				},
			},
		};
		expect(publishedWalkthrough(state as never, revision)).toBeUndefined();
	});
	it("is the stored one when only another revision has a provenance", () => {
		const state = {
			slotWalkthroughs: { [revision]: { "faux/other@": walkthrough } },
			provenance: { "other..revision": planned([{ model: "faux/first" }]) },
		};
		expect(publishedWalkthrough(state as never, revision)).toEqual(walkthrough);
	});
	it("is none when the round has no plan and two light routes wrote one", () => {
		const state = {
			slotWalkthroughs: { [revision]: { "faux/first@": walkthrough, "faux/other@": walkthrough } },
			provenance: { [revision]: { ...planned([]), plan: undefined } },
		};
		expect(publishedWalkthrough(state as never, revision)).toBeUndefined();
	});
	it("is none when nothing is stored", () => {
		expect(publishedWalkthrough({} as never, revision)).toBeUndefined();
		expect(publishedWalkthrough(undefined, revision)).toBeUndefined();
	});
	it.each([
		["no state", undefined, undefined],
		["no walkthrough and no note", {}, undefined],
		["the stored note", { walkthroughNotes: { [revision]: "Stored note." } }, "Stored note."],
		[
			"no note beside a walkthrough it posts",
			{
				slotWalkthroughs: { [revision]: { "faux/first@": walkthrough } },
				provenance: { [revision]: planned([{ model: "faux/first" }]) },
			},
			undefined,
		],
		[
			"the fixed note for a walkthrough another light route wrote",
			{
				slotWalkthroughs: { [revision]: { "faux/other@": walkthrough } },
				provenance: { [revision]: planned([{ model: "faux/first" }]) },
			},
			"No walkthrough available. Another light route wrote it.",
		],
	])("posts %s as its note", (_name, state, note) => {
		expect(publishedWalkthroughNote(state as never, revision)).toBe(note);
	});
});

describe("the walkthrough a round exports", () => {
	const revision = () => Revision.key(changeset.revision);
	const exported = async (key: string | undefined) =>
		exportedWalkthrough(harness, (await harness.root(context)).id, revision(), context, key);
	const scripted = () => `${models.ref("scripted").provider}/scripted@`;
	let keys: (string | undefined)[] = [];
	const asked = (key: string | undefined) => {
		keys.push(key);
	};
	beforeEach(() => {
		keys = [];
	});
	// Records that the verdict was decided beside the request `key`, under `plan` when given.
	async function decidedBeside(key: string | undefined, plan?: ReviewPlan) {
		const root = await harness.root(context);
		await root.commit(async (tx) => {
			const document = await tx.doc(VerdictDocument, root.id);
			document.provenance = {
				[revision()]: {
					kind: "pull-request",
					policy: `revision:${changeset.revision.base}`,
					manifest: [],
					lenses: [],
					...(plan === undefined ? {} : { plan: plan.toJSON() }),
					...(key === undefined ? {} : { walkthrough: key }),
				},
			};
		}, context);
	}

	it("is the walkthrough written for the request the verdict names, under its key and the route that answered", async () => {
		scriptConversations(models, [{ match: "You write Melian's walkthrough", replies: [success()] }]);
		const doc = await summarize({ asked });
		await decidedBeside(keys[0]);

		expect(keys).toEqual([await keyOf()]);
		expect(await exported(keys[0])).toEqual({
			key: keys[0],
			route: scripted(),
			walkthrough: doc!.routedWalkthroughs![revision()]![keys[0]!]!.walkthrough,
		});
	});

	it("is none when no request was named, or the named one wrote none", async () => {
		scriptConversations(models, [{ match: "You write Melian's walkthrough", replies: [success()] }]);
		await summarize({ asked });
		await decidedBeside(keys[0]);
		expect(await exported(undefined)).toBeUndefined();
		expect(await exported("f".repeat(64))).toBeUndefined();
	});

	it("is none when the summariser recorded no walkthrough", async () => {
		scriptConversations(models, [
			{ match: "You write Melian's walkthrough", replies: [fauxAssistantMessage("None.")] },
		]);
		await summarize({ asked });
		await decidedBeside(keys[0]);
		expect(keys[0]).toMatch(/^[0-9a-f]{64}$/);
		expect(await exported(keys[0])).toBeUndefined();
	});

	it("is none when the store holds walkthroughs of another revision alone, or no verdict document", async () => {
		scriptConversations(models, [{ match: "You write Melian's walkthrough", replies: [success()] }]);
		await summarize({ asked });
		await decidedBeside(keys[0]);
		const root = await harness.root(context);
		await root.commit(async (tx) => {
			const document = await tx.doc(VerdictDocument, root.id);
			document.routedWalkthroughs = { "other..revision": document.routedWalkthroughs![revision()]! };
		}, context);
		expect(await exported(keys[0])).toBeUndefined();

		const empty = await openHarness(createMemoryStorage(), {
			models: models.models,
			registry: createReviewRegistry(),
			settings: { retry: { enabled: false } },
		});
		try {
			const id = (await empty.root(context)).id;
			expect(await exportedWalkthrough(empty, id, revision(), context, keys[0])).toBeUndefined();
		} finally {
			await empty.close(context);
		}
	});

	it("is none when the verdict names another request, whose walkthrough publication posts", async () => {
		const routed = (id: string) =>
			ReviewPlan.from({
				tiers: [
					{
						tier: "light",
						status: "routed",
						models: [{ model: `${models.ref(id).provider}/${id}`, credential: "test" }],
					},
				],
				lenses: [],
			});
		scriptConversations(models, [
			{
				match: "You write Melian's walkthrough",
				replies: [success("Written on scripted."), success("Written on other.")],
			},
		]);
		const pullRequest = {
			kind: "pull-request",
			repository: { owner: "melian-agent", name: "example" },
			pullRequest: 7,
			base: changeset.revision.base,
			head: changeset.revision.head,
		} as const;
		await summarize({ origin: pullRequest, plan: routed("scripted"), asked });
		await summarize({ origin: pullRequest, plan: routed("other"), asked });
		await decidedBeside(keys[1], routed("other"));

		expect(Object.keys((await stored())?.routedWalkthroughs?.[revision()] ?? {})).toHaveLength(2);
		expect(await exported(keys[0])).toBeUndefined();
		expect((await exported(keys[1]))?.walkthrough.summary).toBe("Written on other.");
	});

	it("is none, asking no model, from a task with no key, as an older Melian created", async () => {
		const root = await harness.root(context);
		const task = await root.commit(async (tx) => {
			const created = await tx.createTask(
				SummaryTask,
				{
					...builtBy("walkthrough"),
					root: root.id,
					revision: revision(),
					prompt: "Summarise the change.",
					model: models.ref("scripted"),
					paths: ["src/a.ts"],
				},
				{ ownership: { kind: "conversation" } },
			);
			(await tx.doc(SummaryIndex, root.id)).tasks[revision()] = created;
			return created;
		}, context);
		scriptConversations(models, [{ match: "You write Melian's walkthrough", replies: [success()] }]);
		const calls = models.provider.state.callCount;
		harness.resume();
		expect((await harness.waitForTask(task as TaskId, context)).state.outcome).toEqual({ status: "aborted" });
		expect(models.provider.state.callCount).toBe(calls);
		expect((await stored())?.routedWalkthroughs).toBeUndefined();
	});

	it("is none, asking no model, from a task another build's walkthrough code created", async () => {
		const root = await harness.root(context);
		const task = await root.commit(async (tx) => {
			const created = await tx.createTask(
				SummaryTask,
				{
					...builtBy("walkthrough"),
					root: root.id,
					revision: revision(),
					prompt: "Summarise the change.",
					model: models.ref("scripted"),
					paths: ["src/a.ts"],
					key: "f".repeat(64),
					code: "another build",
				},
				{ ownership: { kind: "conversation" } },
			);
			(await tx.doc(SummaryIndex, root.id)).tasks[revision()] = created;
			return created;
		}, context);
		scriptConversations(models, [{ match: "You write Melian's walkthrough", replies: [success()] }]);
		const calls = models.provider.state.callCount;
		harness.resume();
		expect((await harness.waitForTask(task as TaskId, context)).state.outcome).toEqual({ status: "aborted" });
		expect(models.provider.state.callCount).toBe(calls);
		expect(await exported("f".repeat(64))).toBeUndefined();
	});
});
