import { rmSync } from "node:fs";
import {
	Adjudication,
	Changeset,
	defaultConfig,
	dismissalVersion,
	Finding,
	Revision,
	replyKey,
	Verdict,
} from "@melian-agent/core";
import { createGitHubProvider, marker, parseMarker } from "@melian-agent/github";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeGitHub } from "../../github/test/fixtures/fake-github.ts";
import previous from "../../github/test/fixtures/publish-v4.json" with { type: "json" };
import { moveTo, pullRequestState } from "../../github/test/fixtures/scenario.ts";
import { VerdictDocument } from "../src/adjudication.ts";
import { PublishError } from "../src/errors.ts";
import {
	type Conversation,
	backgroundContext as context,
	createMemoryStorage,
	createRegistry,
	defineTask,
	type Harness,
	openHarness,
	type TaskId,
} from "../src/harness.ts";
import {
	failedAttestations,
	interruptedVerdict,
	PublishedDocument,
	PublisherDocument,
	type PublishOptions,
	publishExtension,
	publishReview,
} from "../src/publish.ts";
import { legacyKey, RoundWriter } from "../src/rounds.ts";
import { TaskTiming } from "../src/task-timing.ts";
import { createFakeModels } from "../src/testing.ts";
import { RecordedReview, recordedReviewTask } from "./fixtures/recorded-review.ts";
import { baseAndHead, isolatedGitEnv } from "./fixtures/repo.ts";

let repo: string | undefined;
let harness: Harness | undefined;

afterEach(async () => {
	await harness?.close(context);
	harness = undefined;
	if (repo !== undefined) rmSync(repo, { recursive: true, force: true });
	repo = undefined;
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
});

describe("publication planning recovery", () => {
	let options: PublishOptions;
	let storage: ReturnType<typeof createMemoryStorage>;
	let root: Conversation;
	let state: ReturnType<typeof pullRequestState>;
	let provider: ReturnType<typeof createGitHubProvider>;
	let finding: Finding;
	let revision: string;
	const old = "c".repeat(40);
	// A review records the verdict it decided as the revision's current round; publication reads that round.
	const publish = async () => {
		await root.commit(async (tx) => {
			const doc = await tx.doc(VerdictDocument, root.id);
			await new RoundWriter(tx, root.id).record(revision, 0, doc.verdicts[revision]!, doc.provenance![revision]!);
		}, context);
		return publishReview(options);
	};

	beforeEach(async () => {
		for (const [key, value] of Object.entries(isolatedGitEnv)) vi.stubEnv(key, value);
		repo = baseAndHead({ "src/a.ts": "old\n" }, { "src/a.ts": "new\n" });
		const changeset = await Changeset.resolve(repo, "main...feature");
		revision = Revision.key(changeset.revision);
		state = pullRequestState();
		moveTo(state, changeset);
		provider = createGitHubProvider({
			owner: state.owner,
			repo: state.repo,
			token: "test",
			fetch: fakeGitHub(state),
		});
		const fake = createFakeModels();
		const registry = createRegistry();
		registry.install(publishExtension(provider));
		registry.install({ name: "test.recorded-review", tasks: [recordedReviewTask] });
		storage = createMemoryStorage();
		harness = await openHarness(storage, { models: fake.models, registry });
		root = await harness.root(context, { agent: { model: fake.ref() } });
		finding = Finding.create({
			rule: "unsafe",
			file: "src/a.ts",
			startLine: 1,
			snippet: "new",
			occurrence: 0,
			severity: "P2",
			cause: "introduced",
			message: "Unsafe input",
			source: { check: "static.example" },
			explanation: { what: "Unsafe", whyHere: "New", whatToDo: "Validate" },
		});
		await root.commit(async (tx) => {
			const doc = await tx.doc(VerdictDocument, root.id);
			doc.verdicts[revision] = new Adjudication({ findings: [], manifest: [], checks: [], config: defaultConfig })
				.adjudicate()
				.toJSON();
			doc.provenance = {
				[revision]: {
					kind: "pull-request",
					manifest: [],
					lenses: [],
					repository: { owner: state.owner, name: state.repo },
					pullRequest: 7,
					base: changeset.revision.base,
					head: changeset.revision.head,
					policy: `revision:${changeset.revision.base}`,
				},
			};
		}, context);
		await new RecordedReview(harness).record(revision);
		options = {
			harness,
			provider,
			changeset,
			pullRequest: await provider.pullRequest(7),
			base: changeset.revision.base,
			trustedWriters: true,
		};
	});

	it("omits a run when the round advances after telemetry capture and before publication", async () => {
		const run = { roundId: legacyKey(revision), durationMs: 142_000, stages: [] };
		await root.commit(async (tx) => {
			const doc = await tx.doc(VerdictDocument, root.id);
			const verdict = JSON.parse(JSON.stringify(doc.verdicts[revision]!));
			const provenance = JSON.parse(JSON.stringify(doc.provenance![revision]!));
			const rounds = new RoundWriter(tx, root.id);
			await rounds.mint(revision, 0, "2026-10-27T00:00:00.000Z");
			await rounds.record(revision, 0, verdict, provenance);
			doc.verdicts[revision] = verdict;
			doc.provenance![revision] = provenance;
		}, context);
		await publishReview({ ...options, run });
		expect(state.ledgers[0]!.body).not.toContain("Run details: 142 s");
		expect(state.ledgers[0]!.body).not.toContain("| Stage |");
	});

	it.each([undefined, "another round", "bound"])("reads a run only for the captured round (%s)", async (binding) => {
		const readRun = vi.fn(async (roundId: string) =>
			binding === undefined
				? undefined
				: {
						roundId: binding === "bound" ? roundId : binding,
						durationMs: 142_000,
						stages: [],
					},
		);
		await publishReview({ ...options, readRun });
		expect(readRun).toHaveBeenCalledExactlyOnceWith(legacyKey(revision));
		const tasks = await storage.scanTasks({ kind: "melian.publish" }, 100, undefined, context);
		const input = tasks.items[0]!.input as { run?: { roundId?: string; durationMs: number; stages: [] } };
		expect(input.run).toEqual(
			binding === "bound" ? { roundId: legacyKey(revision), durationMs: 142_000, stages: [] } : undefined,
		);
		expect(state.ledgers[0]!.body.includes("Run details: 142 s")).toBe(binding === "bound");
		if (binding === "bound") {
			await publishReview(options);
			expect(state.ledgers[0]!.body).toContain("Run details: 142 s");
		}
	});

	it("publishes the verdict its host checked, and refuses any other", async () => {
		const { verdicts } = (await harness!.snapshot(VerdictDocument, root.id, context))!;
		const verdict = Verdict.from(structuredClone(verdicts[revision]!));
		const manifest = ["static.tsc"];
		const other = new Adjudication({ findings: [], manifest, checks: [], config: defaultConfig }).adjudicate();
		for (const checked of [{ verdict: other }, { verdict: undefined }])
			await expect(publishReview({ ...options, checked })).rejects.toMatchObject({ code: "notReviewed" });
		expect([state.ledgers, state.reviews, state.statuses]).toEqual([[], [], []]);
		await publishReview({ ...options, checked: { verdict } });
		expect(state.reviews).toHaveLength(1);
	});

	it("refuses a round that advances while its bound run is being read", async () => {
		await expect(
			publishReview({
				...options,
				readRun: async (roundId) => {
					await root.commit(async (tx) => {
						const doc = await tx.doc(VerdictDocument, root.id);
						const verdict = JSON.parse(JSON.stringify(doc.verdicts[revision]!));
						const provenance = JSON.parse(JSON.stringify(doc.provenance![revision]!));
						const rounds = new RoundWriter(tx, root.id);
						await rounds.mint(revision, 0, "2026-10-27T00:00:00.000Z");
						await rounds.record(revision, 0, verdict, provenance);
						doc.verdicts[revision] = verdict;
						doc.provenance![revision] = provenance;
					}, context);
					return { roundId, durationMs: 142_000, stages: [] };
				},
			}),
		).rejects.toMatchObject({ code: "notReviewed" });
		expect(state.ledgers).toEqual([]);
		expect(state.reviews).toEqual([]);
	});

	it("drops a prior round's stored table when the next round has no run", async () => {
		await publishReview({ ...options, run: { roundId: legacyKey(revision), durationMs: 142_000, stages: [] } });
		expect(state.ledgers[0]!.body).toContain("Run details: 142 s");
		await root.commit(async (tx) => {
			const doc = await tx.doc(VerdictDocument, root.id);
			const verdict = JSON.parse(JSON.stringify(doc.verdicts[revision]!));
			const provenance = JSON.parse(JSON.stringify(doc.provenance![revision]!));
			const rounds = new RoundWriter(tx, root.id);
			await rounds.mint(revision, 0, "2026-10-27T00:00:00.000Z");
			await rounds.record(revision, 0, verdict, provenance);
			doc.verdicts[revision] = verdict;
			doc.provenance![revision] = provenance;
		}, context);
		await publishReview(options);
		expect(state.ledgers[0]!.body).not.toContain("Run details: 142 s");
	});

	it.each([
		{ rounds: undefined, next: 1 },
		{ rounds: 2, next: 3 },
	])("asks only for round $next after $rounds planned rounds", async ({ rounds, next }) => {
		if (rounds !== undefined)
			await root.commit(async (tx) => {
				const doc = await tx.doc(PublishedDocument, root.id);
				doc.revisions[state.pull.head.sha] = { rounds, reviews: [], open: {}, resolved: {}, replies: {} };
			}, context);
		const discovery = vi.spyOn(provider, "findPublished");
		await publish();
		expect(discovery.mock.calls.map(([, , wanted]) => wanted.round)).toEqual([next]);
		expect(state.reviews).toHaveLength(1);
		expect(state.reviews[0]!.body).toContain(`round=${next}`);
	});

	// Pull request #344: a round that only adds a proposal kept the fingerprint, so publishing took it as posted.
	it("posts a new review when a later round of the head only adds a proposal", async () => {
		const decide = async (decided: Finding) => {
			const verdict = new Adjudication({
				findings: [decided],
				manifest: [],
				checks: [],
				config: defaultConfig,
			}).adjudicate();
			await root.commit(async (tx) => {
				(await tx.doc(VerdictDocument, root.id)).verdicts[revision] = verdict.toJSON();
			}, context);
			return verdict.fingerprint();
		};
		const live = await decide(finding);
		await publish();
		const proposed = await decide(
			Finding.from({
				...finding.toJSON(),
				properties: { ...finding.properties, likelyDismissedAs: { id: "0123456789abcdef" } },
			}),
		);
		await publish();
		const opening = (body: string) => parseMarker(body.split("\n")[0]!);
		expect(state.reviews.map(({ body }) => opening(body))).toMatchObject([
			{ kind: "verdict", id: live, round: 1 },
			{ kind: "verdict", id: proposed, round: 2 },
		]);
		expect(state.ledgers).toHaveLength(1);
		expect(state.ledgers[0]!.body).toContain(`"round":2,"verdict":"${proposed}"`);
		expect(state.ledgers[0]!.body.split("\n").filter((line) => line.includes("Likely the same"))).toEqual([
			`- ${finding.id}: \`src/a.ts\`:1 — \`unsafe\` (acknowledge): Unsafe Likely the same as dismissed finding 0123456789abcdef. To accept the match, dismiss only on the user's instruction: \`melian dismiss '#7' ${finding.id} --kind '<kind>' --reason '<reason>'\``,
		]);
	});

	it("recovers the root of the review it posted when an older review holds a root for the same finding", async () => {
		const decide = (findings: Finding[]) =>
			root.commit(async (tx) => {
				(await tx.doc(VerdictDocument, root.id)).verdicts[revision] = new Adjudication({
					findings,
					manifest: [],
					checks: [],
					config: defaultConfig,
				})
					.adjudicate()
					.toJSON();
			}, context);
		await decide([finding]);
		await publish();
		const older = state.comments[0]!.id;
		await decide([]);
		state.failReplies = true;
		await expect(publish()).rejects.toBeInstanceOf(PublishError);
		state.failReplies = false;
		state.resolvedThreads.push(older);
		await decide([finding]);
		const post = provider.postReview.bind(provider);
		const crash = vi.spyOn(provider, "postReview").mockImplementationOnce(async (review) => {
			await post(review);
			throw new Error("crashed before recording the review");
		});
		await expect(publish()).rejects.toThrow();
		crash.mockRestore();
		const roots = state.comments.filter((comment) => comment.in_reply_to_id === undefined);
		expect(roots).toHaveLength(2);
		const newer = roots[1]!.id;
		await publish();
		const head = state.pull.head.sha;
		const recorded = (await harness!.snapshot(PublishedDocument, root.id, context))!.revisions[head]!;
		expect(recorded.open[finding.id]?.thread).toBe(String(newer));
		await decide([]);
		await publish();
		expect(state.resolvedThreads).toContain(newer);
	});

	it("keeps a body-only resolution keyed by its finding ID", async () => {
		await root.commit(async (tx) => {
			const doc = await tx.doc(PublishedDocument, root.id);
			doc.order = [old];
			doc.revisions[old] = {
				reviews: ["old-review"],
				resolved: {},
				replies: {},
				open: {
					[finding.id]: { ruleId: finding.ruleId, path: "unplaced.ts", line: 1, revision: old },
				},
			};
		}, context);
		const post = vi.spyOn(provider, "postReview");
		await publish();
		expect(post.mock.calls[0]![0].resolved).toEqual([
			{
				id: finding.id,
				ruleId: finding.ruleId,
				path: "unplaced.ts",
				line: 1,
				revision: old,
				addressedIn: state.pull.head.sha,
			},
		]);
		const resolved = (await harness!.snapshot(PublishedDocument, root.id, context))!.revisions[state.pull.head.sha]!
			.resolved;
		expect(Object.keys(resolved)).toEqual([finding.id]);
		expect(state.reviews[0]!.body).toContain("Resolved since the last review");
	});

	it("preserves an owed body-only resolution when another body-only finding is assigned", async () => {
		const live = Finding.create({
			rule: "outside",
			file: "outside.ts",
			startLine: 1,
			snippet: "outside",
			occurrence: 0,
			severity: "P2",
			cause: "introduced",
			message: "Outside",
			source: { check: "static.example" },
			explanation: { what: "Outside", whyHere: "New", whatToDo: "Fix" },
		});
		const entry = { id: finding.id, ruleId: finding.ruleId, path: "old-outside.ts", line: 1, revision: old };
		await root.commit(async (tx) => {
			(await tx.doc(VerdictDocument, root.id)).verdicts[revision] = new Adjudication({
				findings: [live],
				manifest: [],
				checks: [],
				config: defaultConfig,
			})
				.adjudicate()
				.toJSON();
			const doc = await tx.doc(PublishedDocument, root.id);
			doc.order = [old];
			doc.revisions[old] = { reviews: ["old-review"], open: {}, resolved: { [finding.id]: entry }, replies: {} };
		}, context);
		await publish();
		const stored = (await harness!.snapshot(PublishedDocument, root.id, context))!;
		expect(stored.revisions[state.pull.head.sha]!.open[live.id]).not.toHaveProperty("thread");
		expect(stored.revisions[old]!.resolved).toEqual({ [finding.id]: entry });
	});

	it("does not carry or count an owed dismissal whose current answer is already journalled", async () => {
		const past = { by: "Maintainer", reason: "Old reason", at: "2026-10-17T00:00:00Z" };
		const dismissal = { ...past, reason: "Current reason" };
		const dismissed = Finding.from({
			...finding.toJSON(),
			properties: { ...finding.properties, status: "dismissed", dismissal },
		});
		await root.commit(async (tx) => {
			(await tx.doc(VerdictDocument, root.id)).verdicts[revision] = new Adjudication({
				findings: [dismissed],
				manifest: [],
				checks: [],
				config: defaultConfig,
			})
				.adjudicate()
				.toJSON();
			const doc = await tx.doc(PublishedDocument, root.id);
			doc.order = [old];
			doc.revisions[old] = {
				reviews: ["old-review"],
				open: {},
				resolved: {
					[replyKey(finding.id, "1", dismissalVersion(past))]: {
						id: finding.id,
						ruleId: finding.ruleId,
						path: "src/a.ts",
						line: 1,
						revision: old,
						thread: "1",
						dismissal: past,
					},
				},
				replies: { [replyKey(finding.id, "1", dismissalVersion(dismissal))]: "2" },
			};
		}, context);
		const result = await publish();
		expect(result.dismissed).toBe(0);
		expect(result.replies).toBe(0);
		expect(
			(await harness!.snapshot(PublishedDocument, root.id, context))!.revisions[state.pull.head.sha]!.resolved,
		).toEqual({});
	});

	it("does not carry an owed resolution whose ID a dismissed finding without a recorded dismissal holds", async () => {
		const dismissed = Finding.from({
			...finding.toJSON(),
			properties: { ...finding.properties, status: "dismissed" },
		});
		const entry = { id: finding.id, ruleId: finding.ruleId, path: "src/a.ts", line: 1, revision: old, thread: "1" };
		await root.commit(async (tx) => {
			(await tx.doc(VerdictDocument, root.id)).verdicts[revision] = new Adjudication({
				findings: [dismissed],
				manifest: [],
				checks: [],
				config: defaultConfig,
			})
				.adjudicate()
				.toJSON();
			const doc = await tx.doc(PublishedDocument, root.id);
			doc.order = [old];
			doc.revisions[old] = {
				reviews: ["old-review"],
				open: {},
				resolved: { [replyKey(finding.id, "1")]: entry },
				replies: {},
			};
		}, context);
		const result = await publish();
		expect(result).toMatchObject({ posted: 0, stillOpen: 0, resolved: 0, dismissed: 0, replies: 0, recovered: 0 });
		expect(state.comments).toEqual([]);
		expect(
			(await harness!.snapshot(PublishedDocument, root.id, context))!.revisions[state.pull.head.sha]!.resolved,
		).toEqual({});
	});

	it("retires only the assigned thread and preserves an unrelated owed resolution", async () => {
		const secret = "11".repeat(32);
		const unrelated = "0123456789abcdef";
		const entry = { id: finding.id, ruleId: finding.ruleId, path: "src/a.ts", line: 1, revision: old, thread: "1" };
		state.reviews.push({
			id: 1,
			user: { login: state.login },
			body: marker(old, "verdict", "9999999999999999", secret, { round: 1 }),
			commit_id: old,
			event: "COMMENT",
		});
		state.comments.push(
			...[finding.id, unrelated].map((id, index) => ({
				id: index + 1,
				user: { login: state.login },
				body: marker(old, "finding", id, secret),
				path: "src/a.ts",
				line: 1,
				side: "RIGHT",
				pull_request_review_id: 1,
			})),
		);
		await root.commit(async (tx) => {
			(await tx.doc(PublisherDocument, root.id)).secret = secret;
			(await tx.doc(VerdictDocument, root.id)).verdicts[revision] = new Adjudication({
				findings: [finding],
				manifest: [],
				checks: [],
				config: defaultConfig,
			})
				.adjudicate()
				.toJSON();
			const doc = await tx.doc(PublishedDocument, root.id);
			doc.order = [old];
			doc.revisions[old] = {
				reviews: ["1"],
				open: {},
				replies: {},
				resolved: {
					[replyKey(finding.id, "1")]: entry,
					[replyKey(unrelated, "2")]: { ...entry, id: unrelated, thread: "2" },
				},
			};
		}, context);
		await publish();
		const prior = (await harness!.snapshot(PublishedDocument, root.id, context))!.revisions[old]!;
		expect(prior.resolved).not.toHaveProperty(replyKey(finding.id, "1"));
		expect(prior.resolved[replyKey(unrelated, "2")]).toMatchObject({ id: unrelated, thread: "2" });
		expect(state.comments).toHaveLength(2);
		expect(state.resolvedThreads).toEqual([2]);
	});

	it.each(["unanswered", "journalled", "shown on GitHub"] as const)(
		"replaces a %s earlier reason when a crash left it queued and the reason changed",
		async (answer) => {
			const reasonA = { by: "Maintainer", reason: "Reason A", at: "2026-10-17T00:00:00Z" };
			const reasonB = { ...reasonA, reason: "Reason B", at: "2026-10-18T00:00:00Z" };
			const verdict = new Adjudication({
				findings: [
					Finding.from({
						...finding.toJSON(),
						properties: { ...finding.properties, status: "dismissed", dismissal: reasonB },
					}),
				],
				manifest: [],
				checks: [],
				config: defaultConfig,
			}).adjudicate();
			const head = state.pull.head.sha;
			const keyA = replyKey(finding.id, "1002", dismissalVersion(reasonA));
			const entryA = {
				id: finding.id,
				ruleId: finding.ruleId,
				path: "src/a.ts",
				line: 1,
				revision: head,
				thread: "1002",
				dismissal: reasonA,
			};
			await root.commit(async (tx) => {
				(await tx.doc(VerdictDocument, root.id)).verdicts[revision] = verdict.toJSON();
				(await tx.doc(PublisherDocument, root.id)).secret = "11".repeat(32);
				const doc = await tx.doc(PublishedDocument, root.id);
				doc.order = [head];
				doc.revisions[head] = {
					reviews: ["1"],
					rounds: 1,
					verdict: verdict.fingerprint(),
					verdictRevision: revision,
					open: {},
					resolved: { [keyA]: entryA },
					replies: answer === "journalled" ? { [keyA]: "1003" } : {},
				};
			}, context);
			if (answer === "shown on GitHub")
				state.comments.push(
					{
						id: 1002,
						user: { login: state.login },
						body: marker(head, "finding", finding.id, "11".repeat(32)),
						path: "src/a.ts",
						line: 1,
						side: "RIGHT",
						pull_request_review_id: 1,
					},
					{
						id: 1003,
						user: { login: state.login },
						body: marker(head, "resolved", finding.id, "11".repeat(32), { dismissal: dismissalVersion(reasonA) }),
						path: "src/a.ts",
						line: 1,
						side: "RIGHT",
						pull_request_review_id: 1,
						in_reply_to_id: 1002,
					},
				);
			const reply = vi.spyOn(provider, "replyResolved").mockResolvedValue("1004");
			await publish();
			expect(reply).toHaveBeenCalledExactlyOnceWith(
				7,
				expect.objectContaining({ thread: "1002", dismissal: reasonB }),
				head,
				expect.any(String),
			);
			const stored = (await harness!.snapshot(PublishedDocument, root.id, context))!.revisions[head]!;
			expect(Object.hasOwn(stored.resolved, keyA)).toBe(answer !== "unanswered");
		},
	);

	it("answers again when a restatement moves to another root with the same dismisser, reason and time", async () => {
		const fromA = { by: "melian", reason: "Same defect.", at: "2026-10-17T00:00:00Z", inheritedFrom: "root-a" };
		const fromB = { ...fromA, inheritedFrom: "root-b" };
		const verdict = new Adjudication({
			findings: [
				Finding.from({
					...finding.toJSON(),
					properties: { ...finding.properties, status: "dismissed", dismissal: fromB },
				}),
			],
			manifest: [],
			checks: [],
			config: defaultConfig,
		}).adjudicate();
		const head = state.pull.head.sha;
		const keyA = replyKey(finding.id, "1002", dismissalVersion(fromA));
		await root.commit(async (tx) => {
			(await tx.doc(VerdictDocument, root.id)).verdicts[revision] = verdict.toJSON();
			(await tx.doc(PublisherDocument, root.id)).secret = "11".repeat(32);
			const doc = await tx.doc(PublishedDocument, root.id);
			doc.order = [head];
			doc.revisions[head] = {
				reviews: ["1"],
				rounds: 1,
				verdict: verdict.fingerprint(),
				verdictRevision: revision,
				open: {},
				resolved: {
					[keyA]: {
						id: finding.id,
						ruleId: finding.ruleId,
						path: "src/a.ts",
						line: 1,
						revision: head,
						thread: "1002",
						dismissal: fromA,
					},
				},
				replies: { [keyA]: "1003" },
			};
		}, context);
		const reply = vi.spyOn(provider, "replyResolved").mockResolvedValue("1004");
		await publish();
		expect(reply).toHaveBeenCalledExactlyOnceWith(
			7,
			expect.objectContaining({ thread: "1002", dismissal: fromB }),
			head,
			expect.any(String),
		);
	});

	it.each([
		["kind", { kind: "false-positive" as const }, { kind: "wont-fix" as const }],
		[
			"mitigating files",
			{ kind: "mitigated-elsewhere" as const, mitigatedBy: ["src/a.ts"] },
			{ kind: "mitigated-elsewhere" as const, mitigatedBy: ["src/b.ts"] },
		],
	])("answers again when a dismissal changes only its %s", async (_, before, after) => {
		const person = { by: "Tal <tal@melian.invalid>", reason: "Handled.", at: "2026-10-17T00:00:00Z" };
		const fromA = { ...person, ...before };
		const fromB = { ...person, ...after };
		const verdict = new Adjudication({
			findings: [
				Finding.from({
					...finding.toJSON(),
					properties: { ...finding.properties, status: "dismissed", dismissal: fromB },
				}),
			],
			manifest: [],
			checks: [],
			config: defaultConfig,
		}).adjudicate();
		const head = state.pull.head.sha;
		const keyA = replyKey(finding.id, "1002", dismissalVersion(fromA));
		await root.commit(async (tx) => {
			(await tx.doc(VerdictDocument, root.id)).verdicts[revision] = verdict.toJSON();
			(await tx.doc(PublisherDocument, root.id)).secret = "11".repeat(32);
			const doc = await tx.doc(PublishedDocument, root.id);
			doc.order = [head];
			doc.revisions[head] = {
				reviews: ["1"],
				rounds: 1,
				verdict: verdict.fingerprint(),
				verdictRevision: revision,
				open: {},
				resolved: {
					[keyA]: {
						id: finding.id,
						ruleId: finding.ruleId,
						path: "src/a.ts",
						line: 1,
						revision: head,
						thread: "1002",
						dismissal: fromA,
					},
				},
				replies: { [keyA]: "1003" },
			};
		}, context);
		const reply = vi.spyOn(provider, "replyResolved").mockResolvedValue("1004");
		await publish();
		expect(reply).toHaveBeenCalledExactlyOnceWith(
			7,
			expect.objectContaining({ thread: "1002", dismissal: fromB }),
			head,
			expect.any(String),
		);
	});

	it("replaces the unanswered earlier reason of each of two findings whose reasons changed", async () => {
		const reasonA = { by: "Maintainer", reason: "Reason A", at: "2026-10-17T00:00:00Z" };
		const reasonB = { ...reasonA, reason: "Reason B", at: "2026-10-18T00:00:00Z" };
		const second = Finding.create({
			rule: "unsafe-two",
			file: "src/a.ts",
			startLine: 1,
			snippet: "new",
			occurrence: 0,
			severity: "P2",
			cause: "introduced",
			message: "Unsafe output",
			source: { check: "static.example" },
			explanation: { what: "Unsafe", whyHere: "New", whatToDo: "Validate" },
		});
		const dismissed = (each: Finding) =>
			Finding.from({
				...each.toJSON(),
				properties: { ...each.properties, status: "dismissed", dismissal: reasonB },
			});
		const verdict = new Adjudication({
			findings: [dismissed(finding), dismissed(second)],
			manifest: [],
			checks: [],
			config: defaultConfig,
		}).adjudicate();
		const head = state.pull.head.sha;
		const owed = (each: Finding, thread: string) => ({
			id: each.id,
			ruleId: each.ruleId,
			path: "src/a.ts",
			line: 1,
			revision: head,
			thread,
			dismissal: reasonA,
		});
		const keys = [
			replyKey(finding.id, "1002", dismissalVersion(reasonA)),
			replyKey(second.id, "2002", dismissalVersion(reasonA)),
		];
		await root.commit(async (tx) => {
			(await tx.doc(VerdictDocument, root.id)).verdicts[revision] = verdict.toJSON();
			const doc = await tx.doc(PublishedDocument, root.id);
			doc.order = [head];
			doc.revisions[head] = {
				reviews: ["1"],
				rounds: 1,
				verdict: verdict.fingerprint(),
				verdictRevision: revision,
				open: {},
				resolved: { [keys[0]!]: owed(finding, "1002"), [keys[1]!]: owed(second, "2002") },
				replies: {},
			};
		}, context);
		const reply = vi.spyOn(provider, "replyResolved").mockResolvedValue("1004");
		await publish();
		expect(reply.mock.calls.map(([, entry]) => [entry.thread, entry.dismissal?.reason]).sort()).toEqual([
			["1002", "Reason B"],
			["2002", "Reason B"],
		]);
		const stored = (await harness!.snapshot(PublishedDocument, root.id, context))!.revisions[head]!;
		expect(keys.filter((key) => Object.hasOwn(stored.resolved, key))).toEqual([]);
	});

	it("keeps an unanswered reason owed on another thread when the reason changes", async () => {
		const reasonA = { by: "Maintainer", reason: "Reason A", at: "2026-10-17T00:00:00Z" };
		const reasonB = { ...reasonA, reason: "Reason B", at: "2026-10-18T00:00:00Z" };
		const verdict = new Adjudication({
			findings: [
				Finding.from({
					...finding.toJSON(),
					properties: { ...finding.properties, status: "dismissed", dismissal: reasonB },
				}),
			],
			manifest: [],
			checks: [],
			config: defaultConfig,
		}).adjudicate();
		const head = state.pull.head.sha;
		const entry = { id: finding.id, ruleId: finding.ruleId, path: "src/a.ts", line: 1, revision: head };
		const other = replyKey(finding.id, "1001", dismissalVersion(reasonA));
		await root.commit(async (tx) => {
			(await tx.doc(VerdictDocument, root.id)).verdicts[revision] = verdict.toJSON();
			const doc = await tx.doc(PublishedDocument, root.id);
			doc.order = [head];
			doc.revisions[head] = {
				reviews: ["1"],
				rounds: 1,
				verdict: verdict.fingerprint(),
				verdictRevision: revision,
				open: {},
				resolved: {
					[other]: { ...entry, thread: "1001", dismissal: reasonA },
					[replyKey(finding.id, "1002", dismissalVersion(reasonA))]: {
						...entry,
						thread: "1002",
						dismissal: reasonA,
					},
				},
				replies: {},
			};
		}, context);
		vi.spyOn(provider, "replyResolved").mockResolvedValue("1004");
		await publish();
		const stored = (await harness!.snapshot(PublishedDocument, root.id, context))!.revisions[head]!;
		expect(stored.resolved[other]).toMatchObject({ thread: "1001", dismissal: reasonA });
	});

	it("redismisses the newer of two threads a finding was posted in at one head", async () => {
		const past = { by: "Maintainer", reason: "Old reason", at: "2026-10-17T00:00:00Z" };
		const dismissal = { ...past, reason: "New reason", at: "2026-10-18T00:00:00Z" };
		const dismissed = Finding.from({
			...finding.toJSON(),
			properties: { ...finding.properties, status: "dismissed", dismissal },
		});
		const verdict = new Adjudication({
			findings: [dismissed],
			manifest: [],
			checks: [],
			config: defaultConfig,
		}).adjudicate();
		const entry = {
			id: finding.id,
			ruleId: finding.ruleId,
			path: "src/a.ts",
			line: 1,
			revision: old,
			dismissal: past,
		};
		const newer = { ...entry, thread: "1009" };
		const older = { ...entry, thread: "1002" };
		await root.commit(async (tx) => {
			(await tx.doc(VerdictDocument, root.id)).verdicts[revision] = verdict.toJSON();
			const doc = await tx.doc(PublishedDocument, root.id);
			doc.order = [old, state.pull.head.sha];
			doc.revisions[old] = { reviews: ["1", "2"], open: {}, resolved: {}, replies: {} };
			doc.revisions[state.pull.head.sha] = {
				reviews: ["3"],
				verdict: verdict.fingerprint(),
				verdictRevision: revision,
				open: {},
				resolved: {
					[replyKey(finding.id, "1009", dismissalVersion(past))]: newer,
					[replyKey(finding.id, "1002", dismissalVersion(past))]: older,
				},
				replies: {
					[replyKey(finding.id, "1009", dismissalVersion(past))]: "1010",
					[replyKey(finding.id, "1002", dismissalVersion(past))]: "1011",
				},
			};
		}, context);
		const reply = vi.spyOn(provider, "replyResolved").mockResolvedValue("1012");
		await publish();
		expect(reply).toHaveBeenCalledExactlyOnceWith(
			7,
			expect.objectContaining({ thread: "1009", dismissal }),
			state.pull.head.sha,
			expect.any(String),
		);
	});

	it("posts no changed reason when the finding was last posted in a body after an older thread", async () => {
		const past = { by: "Maintainer", reason: "Old reason", at: "2026-10-17T00:00:00Z" };
		const dismissal = { ...past, reason: "New reason", at: "2026-10-18T00:00:00Z" };
		const dismissed = Finding.from({
			...finding.toJSON(),
			properties: { ...finding.properties, status: "dismissed", dismissal },
		});
		const verdict = new Adjudication({
			findings: [dismissed],
			manifest: [],
			checks: [],
			config: defaultConfig,
		}).adjudicate();
		const middle = "d".repeat(40);
		const entry = { id: finding.id, ruleId: finding.ruleId, path: "src/a.ts", line: 1, dismissal: past };
		await root.commit(async (tx) => {
			(await tx.doc(VerdictDocument, root.id)).verdicts[revision] = verdict.toJSON();
			const doc = await tx.doc(PublishedDocument, root.id);
			doc.order = [old, middle, state.pull.head.sha];
			doc.revisions[old] = { reviews: ["1"], open: {}, resolved: {}, replies: {} };
			doc.revisions[middle] = { reviews: ["2"], open: {}, resolved: {}, replies: {} };
			doc.revisions[state.pull.head.sha] = {
				reviews: ["3"],
				verdict: verdict.fingerprint(),
				verdictRevision: revision,
				open: {},
				resolved: {
					[finding.id]: { ...entry, revision: middle },
					[replyKey(finding.id, "1009", dismissalVersion(past))]: { ...entry, revision: old, thread: "1009" },
				},
				replies: { [replyKey(finding.id, "1009", dismissalVersion(past))]: "1010" },
			};
		}, context);
		const reply = vi.spyOn(provider, "replyResolved").mockResolvedValue("1012");
		await publish();
		expect(reply).not.toHaveBeenCalled();
	});

	it("redismisses the newest thread when the current record also carries an older resolution", async () => {
		const past = { by: "Maintainer", reason: "Old reason", at: "2026-10-17T00:00:00Z" };
		const dismissal = { ...past, reason: "New reason", at: "2026-10-18T00:00:00Z" };
		const dismissed = Finding.from({
			...finding.toJSON(),
			properties: { ...finding.properties, status: "dismissed", dismissal },
		});
		const verdict = new Adjudication({
			findings: [dismissed],
			manifest: [],
			checks: [],
			config: defaultConfig,
		}).adjudicate();
		const middle = "d".repeat(40);
		const entry = { id: finding.id, ruleId: finding.ruleId, path: "src/a.ts", line: 1, revision: old, thread: "1" };
		const newer = { ...entry, revision: middle, thread: "2", dismissal: past };
		await root.commit(async (tx) => {
			(await tx.doc(VerdictDocument, root.id)).verdicts[revision] = verdict.toJSON();
			const doc = await tx.doc(PublishedDocument, root.id);
			doc.order = [old, middle, state.pull.head.sha];
			doc.revisions[state.pull.head.sha] = {
				reviews: ["old-review"],
				verdict: verdict.fingerprint(),
				verdictRevision: revision,
				open: {},
				resolved: {
					[replyKey(finding.id, "2", dismissalVersion(past))]: newer,
					[replyKey(finding.id, "1")]: entry,
					[replyKey("unrelated", "3", dismissalVersion(past))]: {
						...newer,
						id: "unrelated",
						revision: state.pull.head.sha,
						thread: "3",
					},
				},
				replies: {
					[replyKey(finding.id, "1")]: "1",
					[replyKey(finding.id, "2", dismissalVersion(past))]: "3",
					[replyKey("unrelated", "3", dismissalVersion(past))]: "4",
				},
				threadResolutions: { [replyKey(finding.id, "1")]: true },
			};
			doc.revisions[old] = { reviews: [], open: {}, resolved: {}, replies: {} };
			doc.revisions[middle] = { reviews: [], open: {}, resolved: {}, replies: {} };
		}, context);
		const reply = vi.spyOn(provider, "replyResolved").mockResolvedValue("4");
		await publish();
		expect(reply).toHaveBeenCalledExactlyOnceWith(
			7,
			expect.objectContaining({ thread: "2", dismissal }),
			state.pull.head.sha,
			expect.any(String),
		);
		const stored = (await harness!.snapshot(PublishedDocument, root.id, context))!.revisions[state.pull.head.sha]!;
		expect(stored.resolved[replyKey(finding.id, "2", dismissalVersion(dismissal))]).toMatchObject({
			thread: "2",
			dismissal,
		});
		expect(Object.hasOwn(stored.resolved, finding.id)).toBe(false);
	});

	it("redismisses an older finding past a newer record containing only another finding", async () => {
		const past = { by: "Maintainer", reason: "Old reason", at: "2026-10-17T00:00:00Z" };
		const dismissal = { ...past, reason: "Current reason", at: "2026-10-18T00:00:00Z" };
		const dismissed = Finding.from({
			...finding.toJSON(),
			properties: { ...finding.properties, status: "dismissed", dismissal },
		});
		const verdict = new Adjudication({
			findings: [dismissed],
			manifest: [],
			checks: [],
			config: defaultConfig,
		}).adjudicate();
		const entry = {
			id: finding.id,
			ruleId: finding.ruleId,
			path: "src/a.ts",
			line: 1,
			revision: old,
			thread: "1",
			dismissal: past,
		};
		const unrelated = { ...entry, id: "0123456789abcdef", thread: "2" };
		await root.commit(async (tx) => {
			(await tx.doc(VerdictDocument, root.id)).verdicts[revision] = verdict.toJSON();
			const doc = await tx.doc(PublishedDocument, root.id);
			doc.order = [old, state.pull.head.sha];
			doc.revisions[old] = {
				reviews: ["old-review"],
				open: {},
				resolved: {
					[replyKey(finding.id, "1", dismissalVersion(past))]: entry,
					[replyKey(unrelated.id, "2", dismissalVersion(past))]: unrelated,
				},
				replies: { [replyKey(finding.id, "1", dismissalVersion(past))]: "3" },
			};
			doc.revisions[state.pull.head.sha] = {
				reviews: ["current-review"],
				verdict: verdict.fingerprint(),
				verdictRevision: revision,
				open: {},
				resolved: { [replyKey(unrelated.id, "2", dismissalVersion(past))]: unrelated },
				replies: { [replyKey(unrelated.id, "2", dismissalVersion(past))]: "4" },
			};
		}, context);
		const reply = vi.spyOn(provider, "replyResolved").mockResolvedValue("5");
		await publish();
		expect(reply).toHaveBeenCalledExactlyOnceWith(
			7,
			{ ...entry, dismissal },
			state.pull.head.sha,
			expect.any(String),
		);
	});

	it("keeps a reopened merged member's old dismissal out of the carry", async () => {
		const speaker = Finding.create({
			rule: "second",
			file: "src/a.ts",
			startLine: 1,
			snippet: "new",
			occurrence: 0,
			severity: "P1",
			cause: "introduced",
			message: "Unsafe input",
			source: { check: "static.other" },
			explanation: { what: "Unsafe", whyHere: "New", whatToDo: "Validate" },
		});
		const verdict = new Adjudication({
			findings: [finding, speaker],
			manifest: [],
			checks: [],
			config: defaultConfig,
		}).adjudicate();
		expect(verdict.findings.block[0]!.properties.alsoReportedAs?.map(({ id }) => id)).toEqual([finding.id]);
		const secret = "11".repeat(32);
		state.comments.push({
			id: 1,
			user: { login: state.login },
			body: marker(old, "finding", finding.id, secret),
			path: "src/a.ts",
			line: 1,
			side: "RIGHT",
			pull_request_review_id: 1,
		});
		await root.commit(async (tx) => {
			(await tx.doc(VerdictDocument, root.id)).verdicts[revision] = verdict.toJSON();
			(await tx.doc(PublisherDocument, root.id)).secret = secret;
			const doc = await tx.doc(PublishedDocument, root.id);
			doc.order = [old];
			doc.revisions[old] = {
				reviews: ["old-review"],
				open: {},
				resolved: {
					[finding.id]: {
						id: finding.id,
						ruleId: finding.ruleId,
						path: "src/a.ts",
						line: 1,
						revision: old,
						thread: "1",
						dismissal: { by: "Maintainer", reason: "Old trigger", at: "2026-10-17T00:00:00Z" },
					},
				},
				replies: {},
			};
		}, context);
		await publish();
		expect(state.comments).toHaveLength(2);
		expect(state.comments[0]!.body).not.toContain("resolved=");
		expect(state.resolvedThreads).toEqual([]);
		expect(
			(await harness!.snapshot(PublishedDocument, root.id, context))!.revisions[state.pull.head.sha]!.resolved,
		).toEqual({});
	});

	it("leaves an unrelated owed thread unread until after the review posts", async () => {
		const secret = "11".repeat(32);
		state.comments.push({
			id: 1,
			user: { login: state.login },
			body: marker(old, "finding", finding.id, secret),
			path: "src/a.ts",
			line: 1,
			side: "RIGHT",
			pull_request_review_id: 1,
		});
		await root.commit(async (tx) => {
			(await tx.doc(PublisherDocument, root.id)).secret = secret;
			const doc = await tx.doc(PublishedDocument, root.id);
			doc.order = [old];
			doc.revisions[old] = {
				reviews: ["old-review"],
				open: {},
				resolved: {
					[finding.id]: {
						id: finding.id,
						ruleId: finding.ruleId,
						path: "src/a.ts",
						line: 1,
						revision: old,
						thread: "1",
						addressedIn: old,
					},
				},
				replies: {},
			};
		}, context);
		const threadState = vi.spyOn(provider, "isThreadOpen");
		const postReview = provider.postReview.bind(provider);
		vi.spyOn(provider, "postReview").mockImplementation(async (draft) => {
			expect(threadState).not.toHaveBeenCalled();
			expect(draft.resolved).toEqual([]);
			return postReview(draft);
		});
		await publish();
		expect(threadState).toHaveBeenCalledExactlyOnceWith(7, "1");
		expect(state.resolvedThreads).toEqual([1]);
	});

	describe("an inherited dismissal at one head", () => {
		const rootA = "0123456789abcdef";
		const rootB = "fedcba9876543210";
		const lensFinding = () =>
			Finding.from({
				...finding.toJSON(),
				properties: { ...finding.properties, source: { check: "lens.correctness", version: "1" } },
			});
		const inherit = (from: string) =>
			Finding.from({
				...lensFinding().toJSON(),
				properties: {
					...lensFinding().properties,
					status: "dismissed",
					dismissal: { by: "melian", reason: "Same defect.", at: "2026-11-02T00:00:00Z", inheritedFrom: from },
				},
			});
		const decide = async (...findings: Finding[]) => {
			const verdict = new Adjudication({ findings, manifest: [], checks: [], config: defaultConfig }).adjudicate();
			await root.commit(async (tx) => {
				(await tx.doc(VerdictDocument, root.id)).verdicts[revision] = verdict.toJSON();
			}, context);
			return verdict.fingerprint();
		};
		const reviews = () =>
			state.reviews.map(({ body }) => {
				const { kind, id, round } = parseMarker(body.split("\n")[0]!)!;
				return { kind, id, round };
			});
		const status = () => {
			const { state: outcome, description } = state.statuses.at(-1)!;
			return { state: outcome, description };
		};
		const counted = (outcome: string, description: string) => ({
			state: outcome,
			description: `${description}; base ${options.base}`,
		});
		const replies = () =>
			state.comments
				.filter((comment) => comment.in_reply_to_id !== undefined)
				.map((comment) => comment.body.split("\n").find((line) => line.startsWith("Dismissed")));

		it("posts a review and recounts the status when one of two live findings inherits", async () => {
			const other = Finding.from({
				...lensFinding().toJSON(),
				properties: { ...lensFinding().properties, id: "fedcba9876543211" },
			});
			const live = await decide(lensFinding(), other);
			await publish();
			expect(status()).toEqual(counted("failure", "2 findings, 0 blocking, 2 unresolved acknowledgements"));
			const inherited = await decide(inherit(rootA), other);
			await publish();
			expect(reviews()).toEqual([
				{ kind: "verdict", id: live, round: 1 },
				{ kind: "verdict", id: inherited, round: 2 },
			]);
			expect(status()).toEqual(counted("failure", "1 finding, 0 blocking, 1 unresolved acknowledgement"));
		});

		it("posts a review again and fails the status again when the inheritance is revoked", async () => {
			const live = await decide(lensFinding());
			await publish();
			const inherited = await decide(inherit(rootA));
			await publish();
			expect(status()).toEqual(counted("success", `0 findings, 1 dismissed, 1 inherited from ${rootA}`));
			expect(await decide(lensFinding())).toBe(live);
			await publish();
			expect(reviews()).toEqual([
				{ kind: "verdict", id: live, round: 1 },
				{ kind: "verdict", id: inherited, round: 2 },
				{ kind: "verdict", id: live, round: 3 },
			]);
			expect(status()).toEqual(counted("failure", "1 finding, 0 blocking, 1 unresolved acknowledgement"));
			expect(state.ledgers[0]!.body).toContain(`"round":3,"verdict":"${live}"`);
		});

		it("posts no review when the root switches, and names the new root in a reply, the status and the ledger", async () => {
			const live = await decide(lensFinding());
			await publish();
			const fromA = await decide(inherit(rootA));
			await publish();
			const ledgerA = state.ledgers[0]!.body;
			expect(await decide(inherit(rootB))).toBe(fromA);
			await publish();
			expect(reviews()).toEqual([
				{ kind: "verdict", id: live, round: 1 },
				{ kind: "verdict", id: fromA, round: 2 },
			]);
			const short = state.pull.head.sha.slice(0, 12);
			expect(replies()).toEqual([
				`Dismissed at \`${short}\`, inherited from \`${rootA}\`: Same defect.`,
				`Dismissed at \`${short}\`, inherited from \`${rootB}\`: Same defect.`,
			]);
			expect(status()).toEqual(counted("success", `0 findings, 1 dismissed, 1 inherited from ${rootB}`));
			const ledger = state.ledgers[0]!.body.split("\n");
			expect(ledger).not.toEqual(ledgerA.split("\n"));
			expect(ledger.filter((line) => line.startsWith("This review alone:"))).toEqual([
				`This review alone: success (0 findings, 1 dismissed, 1 inherited from ${rootB}).`,
			]);
			expect(ledger.filter((line) => line.includes("Dismissed, inherited from"))).toEqual([
				`- ${finding.id}: Dismissed, inherited from \`${rootA}\`: Same defect.`,
				`- ${finding.id}: Dismissed, inherited from \`${rootB}\`: Same defect.`,
			]);
		});

		it("names a merged report's new root in the ledger alone while its speaker stays live", async () => {
			const asDesign = (report: Finding) =>
				Finding.from({
					...report.toJSON(),
					properties: { ...report.properties, source: { check: "lens.design", version: "1" } },
				});
			const live = await decide(lensFinding(), asDesign(lensFinding()));
			await publish();
			const fromA = await decide(lensFinding(), asDesign(inherit(rootA)));
			await publish();
			const surfaces = () => ({ status: status(), comments: state.comments.map(({ body }) => body) });
			const before = surfaces();
			expect(await decide(lensFinding(), asDesign(inherit(rootB)))).toBe(fromA);
			await publish();
			expect(reviews()).toEqual([
				{ kind: "verdict", id: live, round: 1 },
				{ kind: "verdict", id: fromA, round: 2 },
			]);
			expect(replies()).toEqual([]);
			expect(surfaces()).toEqual(before);
			expect(status()).toEqual(counted("failure", "1 finding, 0 blocking, 1 unresolved acknowledgement"));
			const named = (root: string) =>
				state.ledgers[0]!.body.split("\n").filter((line) => line.includes(`inherited from \`${root}\``));
			expect(named(rootA)).toEqual([]);
			expect(named(rootB)).toEqual([
				`- \`${finding.id}\` \`unsafe\` in \`src/a.ts\`, inherited from \`${rootB}\`: Same defect.`,
				`- ${finding.id} \`unsafe\`, inherited from \`${rootB}\`: Same defect.`,
			]);
		});

		it("keeps the status as it was when the switched root is among the roots it counts, and names it in the ledger", async () => {
			const at = (i: number, from: string) =>
				Finding.from({
					...inherit(from).toJSON(),
					properties: { ...inherit(from).properties, id: `20000000000000${i}0`, path: `src/s${i}.ts` },
				});
			const others = ["1111111111111111", "2222222222222222", "3333333333333333", "4444444444444444"].map(
				(root, i) => at(i, root),
			);
			await decide(lensFinding());
			await publish();
			const fromA = await decide(...others, at(9, rootA));
			await publish();
			const before = status();
			const reviewed = reviews();
			expect(before).toEqual(
				counted(
					"success",
					"0 findings, 5 dismissed, 5 inherited from 1111111111111111, 2222222222222222 and 3 more",
				),
			);
			expect(await decide(...others, at(9, rootB))).toBe(fromA);
			await publish();
			expect(reviews()).toEqual(reviewed);
			expect(status()).toEqual(before);
			const named = (root: string) =>
				state.ledgers[0]!.body.split("\n").filter((line) => line.includes(`inherited from \`${root}\``));
			expect(named(rootA)).toEqual([]);
			expect(named(rootB)).toHaveLength(2);
		});

		it("names a merged report's switched root only in publish's attestations once the ledger's dismissals pass GitHub's limit", async () => {
			const asDesign = (report: Finding) =>
				Finding.from({
					...report.toJSON(),
					properties: { ...report.properties, source: { check: "lens.design", version: "1" } },
				});
			// Their paths sort before src/a.ts, so the attested list reaches its cut before the merged report.
			const filler = Array.from({ length: 90 }, (_, i) =>
				Finding.from({
					...lensFinding().toJSON(),
					properties: {
						...lensFinding().properties,
						id: `10000000000000${i.toString(16).padStart(2, "0")}`,
						path: `src/0${i}.ts`,
						status: "dismissed",
						dismissal: { by: "maintainer", reason: `Reason ${i} `.padEnd(1000, "x"), at: "2026-11-02T00:00:00Z" },
					},
				}),
			);
			const live = await decide(lensFinding(), asDesign(lensFinding()), ...filler);
			await publish();
			const fromA = await decide(lensFinding(), asDesign(inherit(rootA)), ...filler);
			await publish();
			const before = { status: status(), comments: state.comments.map(({ body }) => body) };
			const ledgerA = state.ledgers[0]!.body;
			expect(state.reviews[1]!.body).not.toContain(rootA);
			expect(await decide(lensFinding(), asDesign(inherit(rootB)), ...filler)).toBe(fromA);
			const published = await publish();
			expect(reviews()).toEqual([
				{ kind: "verdict", id: live, round: 1 },
				{ kind: "verdict", id: fromA, round: 2 },
			]);
			expect(replies()).toEqual([]);
			expect({ status: status(), comments: state.comments.map(({ body }) => body) }).toEqual(before);
			expect(status()).toEqual(counted("failure", "1 finding, 0 blocking, 1 unresolved acknowledgement"));
			const ledger = state.ledgers[0]!.body;
			expect(ledger).toBe(ledgerA);
			expect(ledger.length).toBeLessThanOrEqual(65_536);
			expect(ledger).toContain("This ledger was cut to fit GitHub's limit");
			expect(ledger).not.toContain(rootA);
			expect(ledger).not.toContain(rootB);
			const attested = published.attestations
				.flatMap(({ dismissals }) => dismissals)
				.filter(({ dismissal }) => dismissal?.inheritedFrom !== undefined)
				.map(({ id, dismissal }) => ({ id, root: dismissal!.inheritedFrom }));
			expect(attested).toEqual([{ id: finding.id, root: rootB }]);
		});
	});
});

it.each(["current", "pending", "failed task"])(
	"returns a legacy dismissal without an undefined field after %s publication",
	async (scenario) => {
		for (const [key, value] of Object.entries(isolatedGitEnv)) vi.stubEnv(key, value);
		repo = baseAndHead({ "src/a.ts": "old\n" }, { "src/a.ts": "new\n" });
		const changeset = await Changeset.resolve(repo, "main...feature");
		const revision = Revision.key(changeset.revision);
		const state = pullRequestState();
		moveTo(state, changeset);
		const provider = createGitHubProvider({
			owner: state.owner,
			repo: state.repo,
			token: "test-token",
			fetch: fakeGitHub(state),
		});
		const fake = createFakeModels();
		const storage = createMemoryStorage();
		const registry = createRegistry();
		registry.install({ name: "test.recorded-review", tasks: [recordedReviewTask] });
		harness = await openHarness(storage, { models: fake.models, registry });
		const root = await harness.root(context, { agent: { model: fake.ref() } });
		const dismissed = Finding.create({
			rule: "legacy",
			file: "src/a.ts",
			startLine: 1,
			snippet: "new",
			occurrence: 0,
			severity: "P2",
			cause: "introduced",
			message: "Legacy dismissal",
			source: { check: "static.example" },
			status: "dismissed",
			explanation: { what: "Unsafe", whyHere: "New", whatToDo: "Validate" },
		});
		await root.commit(async (tx) => {
			const doc = await tx.doc(VerdictDocument, root.id);
			doc.verdicts[revision] = new Adjudication({
				findings: [dismissed],
				manifest: [],
				checks: [],
				config: defaultConfig,
			})
				.adjudicate()
				.toJSON();
			doc.provenance = {
				[revision]: {
					kind: "pull-request",
					manifest: [],
					lenses: [],
					repository: { owner: state.owner, name: state.repo },
					pullRequest: 7,
					base: changeset.revision.base,
					head: changeset.revision.head,
					policy: `revision:${changeset.revision.base}`,
				},
			};
		}, context);
		await new RecordedReview(harness).record(revision);
		let resumedTask: TaskId | undefined;
		if (scenario === "failed task") {
			const input = {
				root: root.id,
				target: {
					repository: `${state.owner}/${state.repo}`,
					pullRequest: 7,
					baseRef: state.pull.base.ref,
					baseTip: state.pull.base.sha,
					base: changeset.revision.base,
					head: changeset.revision.head,
					revision,
				},
				publishedBy: { trustedWriters: true },
				lines: changeset.revision.diffLines(),
			};
			const task = defineTask<typeof input, { phase: "publish" }, never>({
				name: "melian.publish",
				version: 4,
				initial: () => ({ phase: "publish" }),
				phases: {
					publish: async () => {
						throw new Error("must use the installed publication task");
					},
				},
				abort: async () => {
					throw new Error("must use the installed publication task");
				},
			});
			resumedTask = await root.commit(
				(tx) => tx.createTask(task, input, { ownership: { kind: "conversation" } }),
				context,
			);
		}
		if (scenario !== "current")
			vi.spyOn(provider, "postReview").mockRejectedValueOnce(new Error("interrupted round"));
		const resume = harness.resume.bind(harness);
		vi.spyOn(harness, "resume").mockImplementationOnce(() => {
			registry.install(publishExtension(provider));
			resume();
		});
		const options = {
			harness,
			provider,
			changeset,
			pullRequest: await provider.pullRequest(7),
			base: changeset.revision.base,
			trustedWriters: true,
		};
		if (scenario === "pending") await expect(publishReview(options)).rejects.toThrow("interrupted round");
		const result = await publishReview(options);
		expect(result.attestations).toStrictEqual([
			{
				revision,
				round: 1,
				dismissals: [{ id: dismissed.id, ruleId: "legacy", path: "src/a.ts" }],
			},
		]);
		if (resumedTask !== undefined)
			expect((await harness.getTask(resumedTask, context))!.state).toMatchObject({
				status: "terminal",
				outcome: { status: "failed", error: { message: "interrupted round" } },
			});
		expect(state.reviews).toHaveLength(1);
	},
);

it("reads a failed task’s legacy diagnostics without inventing attestations", () => {
	expect(failedAttestations(undefined)).toEqual([]);
	expect(failedAttestations({})).toEqual([]);
});

it("carries no attestations on a refusal before a round posts", () => {
	expect(new PublishError("notReviewed", "No review.", { pullRequest: 7, revision: "A" }).attestations).toEqual([]);
});

it.each(["stale", "resumed stale", "failed", "resumed failed", "aborted", "superseded", "resumed published"])(
	"carries exactly the posted attestations when publication ends %s",
	async (mode) => {
		for (const [key, value] of Object.entries(isolatedGitEnv)) vi.stubEnv(key, value);
		repo = baseAndHead({ "src/a.ts": "old\n" }, { "src/a.ts": "new\n" });
		const changeset = await Changeset.resolve(repo, "main...feature");
		const revision = Revision.key(changeset.revision);
		const state = pullRequestState();
		moveTo(state, changeset);
		const provider = createGitHubProvider({
			owner: state.owner,
			repo: state.repo,
			token: "test-token",
			fetch: fakeGitHub(state, async (call) => {
				if (mode.endsWith("stale") && call.path.endsWith("/reviews") && call.method === "POST")
					state.pull.head.sha = "a".repeat(40);
				if (mode === "resumed published" && call.path.endsWith("/reviews") && call.method === "POST") {
					await root.commit(async (tx) => {
						const doc = await tx.doc(VerdictDocument, root.id);
						doc.verdicts[revision] = new Adjudication({
							findings: [],
							manifest: [],
							checks: [],
							config: defaultConfig,
						})
							.adjudicate()
							.toJSON();
						await new RoundWriter(tx, root.id).record(
							revision,
							0,
							doc.verdicts[revision]!,
							doc.provenance![revision]!,
						);
					}, context);
				}
			}),
		});
		const fake = createFakeModels();
		const registry = createRegistry();
		registry.install({ name: "test.recorded-review", tasks: [recordedReviewTask] });
		harness = await openHarness(createMemoryStorage(), { models: fake.models, registry });
		const root = await harness.root(context, { agent: { model: fake.ref() } });
		const dismissal = { by: "Maintainer", reason: "Input is constant.", at: "2026-10-17T00:00:00Z" };
		const candidate = Finding.create({
			rule: "unsafe",
			file: "src/a.ts",
			startLine: 1,
			snippet: "new",
			occurrence: 0,
			severity: "P2",
			cause: "introduced",
			message: "Unsafe input",
			source: { check: "static.example" },
			status: "dismissed",
			explanation: { what: "Unsafe", whyHere: "New", whatToDo: "Validate" },
		});
		const finding = Finding.from({ ...candidate.toJSON(), properties: { ...candidate.properties, dismissal } });
		await root.commit(async (tx) => {
			const doc = await tx.doc(VerdictDocument, root.id);
			doc.verdicts[revision] = new Adjudication({
				findings: [finding],
				manifest: [],
				checks: [],
				config: defaultConfig,
			})
				.adjudicate()
				.toJSON();
			doc.provenance = {
				[revision]: {
					kind: "pull-request",
					manifest: [],
					lenses: [],
					repository: { owner: state.owner, name: state.repo },
					pullRequest: 7,
					base: changeset.revision.base,
					head: changeset.revision.head,
					policy: `revision:${changeset.revision.base}`,
				},
			};
		}, context);
		await new RecordedReview(harness).record(revision);
		if (mode.startsWith("resumed")) {
			const input = {
				...previous.input,
				root: root.id,
				target: {
					...previous.input.target,
					baseTip: state.pull.base.sha,
					base: changeset.revision.base,
					head: changeset.revision.head,
					revision,
				},
				lines: changeset.revision.diffLines(),
			};
			const token = defineTask<typeof input, { phase: "publish" }, never>({
				name: previous.kind,
				version: previous.version,
				initial: () => ({ ...previous.checkpoint, phase: "publish" }),
				phases: {
					publish: async () => {
						throw new Error("must use the installed publisher");
					},
				},
				abort: async () => {
					throw new Error("must use the installed publisher");
				},
			});
			await root.commit((tx) => tx.createTask(token, input, { ownership: { kind: "conversation" } }), context);
		}
		state.failLedger = mode.endsWith("failed");
		const resume = harness.resume.bind(harness);
		vi.spyOn(harness, "resume").mockImplementationOnce(() => {
			registry.install(publishExtension(provider));
			resume();
		});
		const options = {
			harness,
			provider,
			changeset,
			pullRequest: await provider.pullRequest(7),
			base: changeset.revision.base,
			trustedWriters: true,
		};
		if (mode === "superseded") {
			const start = TaskTiming.start.bind(TaskTiming);
			vi.spyOn(TaskTiming, "start").mockImplementationOnce(async (...args) => {
				const timing = await start(...args);
				await root.commit(async (tx) => {
					const publisher = await tx.doc(PublisherDocument, root.id);
					publisher.target = {
						...publisher.target!,
						head: "a".repeat(40),
						revision: `${changeset.revision.base}..${"a".repeat(40)}`,
					};
				}, context);
				return timing;
			});
		}
		let error: unknown;
		if (mode === "aborted") {
			const reached = Promise.withResolvers<void>();
			const release = Promise.withResolvers<void>();
			const getStatus = provider.getStatus.bind(provider);
			vi.spyOn(provider, "getStatus").mockImplementationOnce(async (head) => {
				reached.resolve();
				await release.promise;
				return getStatus(head);
			});
			const publishing = publishReview(options).catch((failure: unknown) => failure);
			await reached.promise;
			try {
				const task = (await harness.inspect(context)).tasks.find((each) => each.record.kind === "melian.publish")!;
				const stopping = harness.abortTask(task.record.id, context);
				release.resolve();
				await stopping;
			} finally {
				release.resolve();
			}
			error = await publishing;
		} else {
			error = await publishReview(options).catch((failure: unknown) => failure);
		}
		if (mode === "resumed published") {
			expect(error).toMatchObject({
				attestations: [
					{
						revision,
						round: 1,
						dismissals: [{ id: finding.id, ruleId: finding.ruleId, path: finding.properties.path, dismissal }],
					},
					{ revision, round: 2, dismissals: [] },
				],
			});
			expect(state.reviews).toHaveLength(2);
			return;
		}
		expect(error).toBeInstanceOf(PublishError);
		expect((error as PublishError).code).toBe(
			mode.endsWith("stale") || mode === "superseded" ? "staleTarget" : "publishFailed",
		);
		expect((error as PublishError).attestations).toStrictEqual(
			mode === "aborted" || mode === "superseded"
				? []
				: [
						{
							revision,
							round: 1,
							dismissals: [{ id: finding.id, ruleId: finding.ruleId, path: finding.properties.path, dismissal }],
						},
					],
		);
		expect(state.reviews).toHaveLength(mode === "aborted" || mode === "superseded" ? 0 : 1);
		if (mode.endsWith("stale")) expect((error as PublishError).message).not.toContain("stopped before posting");
	},
);

it("finds no interrupted publication where nothing was published yet, nor one of another revision", async () => {
	const verdict = new Adjudication({ findings: [], manifest: [], checks: [], config: defaultConfig })
		.adjudicate()
		.toJSON();
	const pending = { revision: "a..b", verdict };
	const at = (stored: unknown, head = "b", revision = "a..b") =>
		interruptedVerdict({ snapshot: async () => stored } as never, 1 as never, head, revision, context);
	expect(await at(undefined)).toBeUndefined();
	expect(await at({ revisions: {} })).toBeUndefined();
	expect(await at({ revisions: { b: {} } })).toBeUndefined();
	expect(await at({ revisions: { b: { pending } } }, "b", "c..b")).toBeUndefined();
	expect((await at({ revisions: { b: { pending } } }))?.toJSON()).toEqual(verdict);
});
