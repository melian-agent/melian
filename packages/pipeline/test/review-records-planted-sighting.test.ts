import {
	Changeset,
	defaultConfig,
	everyRecordCounts,
	Finding,
	KeyedRequest,
	Lens,
	type MelianConfig,
	MemoryRecordStore,
	type RecordEnvelope,
	type RecordJson,
	Revision,
	reviewPayloads,
	SharedRecord,
	type StoredFinding,
} from "@melian-agent/core";
import {
	type CheckRun,
	checksExtension,
	backgroundContext as context,
	createMemoryStorage,
	createNodeExecutionEnv,
	createReviewRegistry,
	dismissFinding,
	type Harness,
	openHarness,
	RecordedRound,
	reviewChangeset,
	runChecks,
	upsertFinding,
} from "@melian-agent/pipeline";
import { createFakeModels, fauxAssistantMessage, scriptConversations } from "@melian-agent/pipeline/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CheckSources, ChecksDocument, identityKey } from "../src/checks.ts";
import { DismissError } from "../src/errors.ts";
import { TreePairs } from "../src/file-coverage.ts";
import { FindingsDocument, replaceCheckFindings, stampOf } from "../src/findings.ts";
import { type DismissalFacts, ReviewRecords } from "../src/review-records.ts";
import { StaticProof } from "../src/static-proof.ts";
import { reviewedTier } from "./fixtures/read-exported.ts";
import { commit, createRepository, lines, removeRepository } from "./fixtures/repo.ts";

// Text an earlier build stored from Biome's output, such as a login it led Biome to read.
const token = "melian-test-token-0b71c4";

// A Biome sighting as a build from before issue #281 stored it, with the tool's text in its rule and discriminator.
const planted = Finding.create({
	rule: `lint/${token}`,
	message: `Biome said ${token}`,
	file: "src/a.ts",
	startLine: 2,
	discriminator: `Biome said ${token}`,
	cause: "introduced",
	severity: "P1",
	explanation: { what: `Biome said ${token}`, whyHere: token, whatToDo: token },
	source: { check: "static.biome", version: "2.5.15" },
});

let repo: string;
let harness: Harness;
let fake: ReturnType<typeof createFakeModels>;
let config: MelianConfig;

beforeEach(async () => {
	vi.stubEnv("MELIAN_STATE_DIR", undefined);
	repo = createRepository();
	commit(repo, { "src/a.ts": "export const a = 1;\n" });
	commit(repo, { "src/a.ts": lines("debugger;", "export const a = 2;") });
	fake = createFakeModels({ models: [{ id: "orchestrator" }, { id: "heavy" }] });
	const heavy = fake.ref("heavy");
	config = {
		...defaultConfig,
		tiers: { ...defaultConfig.tiers, full: ["static.biome", "lens.correctness"] },
		models: { heavy: { model: `${heavy.provider}/${heavy.modelId}` } },
	};
	const registry = createReviewRegistry();
	registry.install(checksExtension);
	harness = await openHarness(createMemoryStorage(), {
		models: fake.models,
		registry,
		env: () => createNodeExecutionEnv(repo),
		settings: { retry: { enabled: false } },
	});
});

afterEach(async () => {
	await harness.close(context);
	vi.unstubAllEnvs();
	removeRepository(repo);
});

// Runs the checks as a host does, lets `between` write into the store, then reviews with the run it returns, or that
// run, and exports.
async function round(
	between: (
		root: Awaited<ReturnType<Harness["root"]>>,
		revision: string,
		run: CheckRun,
	) => Promise<CheckRun | undefined>,
) {
	const changeset = await Changeset.resolve(repo, "HEAD~1..HEAD");
	const root = await harness.root(context, { agent: { model: fake.ref() } });
	const run: CheckRun = await runChecks(
		harness,
		{
			rootConversationId: root.id,
			changeset,
			config,
			source: { kind: "revision", commit: changeset.revision.base },
			tier: "full",
		},
		context,
	);
	const handed = (await between(root, Revision.key(changeset.revision), run)) ?? run;
	const quiet = () => fauxAssistantMessage("No findings.");
	scriptConversations(fake, [{ match: "You are the correctness reviewer", replies: [quiet, quiet] }]);
	const store = new MemoryRecordStore({ payloads: reviewPayloads });
	const lenses = (await Lens.builtins()).filter(({ name }) => name === "correctness");
	const { verdict } = await reviewChangeset({
		harness,
		changeset,
		config,
		lenses,
		standards: [],
		models: fake.review,
		checkRun: handed,
		policy: { kind: "worktree" },
		records: store,
	});
	const tier = await reviewedTier({ changeset, config, lenses, policy: { kind: "worktree" } });
	return { changeset, tier, verdict, root, store, handed, stored: await store.list(changeset.id) };
}

const exported = (stored: readonly RecordEnvelope[], check: string) =>
	stored.find(
		({ kind, payload }) => kind === "check" && (payload as { result: { name: string } }).result.name === check,
	)!.payload as { result: { status: string; reason?: string }; sightings: unknown[] };
const biome = (stored: readonly RecordEnvelope[]) => exported(stored, "static.biome");

describe("a static check's sightings, beside the run a host made of the same revision", { timeout: 120_000 }, () => {
	it("are shared when that run's terminal commit wrote them all", async () => {
		const { stored } = await round(async () => {});

		expect(biome(stored).result).toMatchObject({ status: "ran" });
		expect(biome(stored).sightings).toHaveLength(1);
	});

	it("are withheld when a sighting an older build stored sits beside them", async () => {
		// tsc's shared sighting on the same file lets the reader fingerprint the policy as the host did, so only the
		// withheld record can leave the round not reviewed.
		config = { ...config, tiers: { ...config.tiers, full: ["static.biome", "static.tsc", "lens.correctness"] } };
		commit(repo, {
			"tsconfig.json": '{ "compilerOptions": { "strict": true, "noEmit": true }, "include": ["src"] }\n',
			"src/a.ts": lines("debugger;", 'export const a: number = "two";'),
		});
		const reviewed = await round(async (root, revision) => {
			await root.commit((tx) => upsertFinding(tx, root.id, planted, revision), context);
		});

		// The host's own verdict reads the same proof as the export, so Biome's sightings read as not run here too.
		expect(reviewed.verdict.status).toBe("not-reviewed");
		expect(JSON.stringify(reviewed.stored)).not.toContain(token);
		expect(biome(reviewed.stored)).toEqual({
			v: 1,
			result: { name: "static.biome", status: "failed", reason: "withheld", error: expect.any(String) },
			sightings: [],
		});
		const id = SharedRecord.parseEnvelope(reviewed.stored.filter(({ kind }) => kind === "round").at(-1)!).id;
		const read = await RecordedRound.of(reviewed.stored, id, everyRecordCounts).verdict({
			revision: reviewed.changeset.revision,
			config,
			repoRoot: repo,
			policy: { kind: "worktree" },
			tier: reviewed.tier,
		});
		expect(read.status).toBe("not-reviewed");
		expect(read.ran?.map(({ name }) => name)).toEqual(["static.tsc", "lens.correctness"]);
		expect(read.notRun).toEqual([
			{ name: "static.biome", status: "failed", reason: "withheld", error: expect.any(String) },
		]);
	});

	// A caller can pair one run's records with another request, or a request can share a run's 16-character task key.
	it("are withheld when the run handed in names a request the store keeps that did not write them", async () => {
		let other = "";
		const reviewed = await round(async (root, _, run) => {
			const kept = (await harness.snapshot(ChecksDocument, root.id, context))!.requests![run.request]!;
			const asked = KeyedRequest.of("check", { ...(kept as Record<string, RecordJson>), host: "another" });
			other = asked.key;
			await root.commit(async (tx) => {
				(await tx.doc(ChecksDocument, root.id)).requests![asked.key] = asked.request;
			}, context);
			return { ...run, request: asked.key };
		});

		expect((await StaticProof.read(harness, reviewed.root.id, context)).asks("static.biome", other)).toBe(true);
		expect(biome(reviewed.stored)).toEqual({
			v: 1,
			result: { name: "static.biome", status: "failed", reason: "withheld", error: expect.any(String) },
			sightings: [],
		});
	});
});

// A skip can raise findings, so the host reads one another run replaced as failed, and the shared record says so too.
describe("a skipped static check, beside the run a host made of the same revision", { timeout: 120_000 }, () => {
	beforeEach(() => {
		config = { ...config, static: { ...config.static, biome: { ...config.static.biome, enabled: false } } };
	});

	it("is shared as skipped when that run wrote its slot", async () => {
		const { stored } = await round(async () => {});

		expect(biome(stored).result).toMatchObject({ status: "skipped" });
	});

	it("is withheld once another run replaced its slot", async () => {
		const { stored } = await round(async (root, revision, run) => {
			await root.commit(
				(tx) =>
					replaceCheckFindings(tx, root.id, "static.biome", revision, [], { request: run.request, task: 9_999 }),
				context,
			);
			return run;
		});

		expect(biome(stored).result).toMatchObject({ status: "failed", reason: "withheld" });
	});

	// Stands in for static.mutation, whose timed-out run is a skip that raises a finding under its own run's stamp. The
	// skip's record names no version, and the finding names the tool's.
	it.each([["10.0.0"], [undefined]])(
		"shares the finding it raised at version %s, so a reader blocks as the host does",
		async (version) => {
			config = {
				...config,
				tiers: { ...config.tiers, full: ["static.biome", "static.tsc", "lens.correctness"] },
				checks: { ...config.checks, allowSkip: ["static.biome"] },
				resolution: { ...config.resolution, P1: "advisory" },
			};
			// tsc's advisory on the same file lets the reader fingerprint the policy as the host did.
			commit(repo, {
				"melian.yaml": lines("resolution:", "  P1: advisory", "  P0: block"),
				"tsconfig.json": '{ "compilerOptions": { "strict": true, "noEmit": true }, "include": ["src"] }\n',
				"src/a.ts": lines("debugger;", 'export const a: number = "two";'),
			});
			const raised = Finding.create({
				rule: "biome/not-judged",
				message: "The lines were not judged.",
				file: "src/a.ts",
				startLine: 1,
				snippet: "debugger;",
				occurrence: 1,
				cause: "introduced",
				severity: "P0",
				explanation: { what: "It was not judged.", whyHere: "The change adds it.", whatToDo: "Judge it." },
				source: { check: "static.biome", version },
			});
			const reviewed = await round(async (root, revision, run) => {
				await root.commit(async (tx) => {
					const own = stampOf(await tx.doc(FindingsDocument, root.id), revision, "static.biome");
					await replaceCheckFindings(tx, root.id, "static.biome", revision, [raised], own);
				}, context);
				return run;
			});
			expect(reviewed.verdict.blocking).toBe(true);

			expect(biome(reviewed.stored).result).toMatchObject({ status: "skipped" });
			const id = SharedRecord.parseEnvelope(reviewed.stored.filter(({ kind }) => kind === "round").at(-1)!).id;
			const read = await RecordedRound.of(reviewed.stored, id, everyRecordCounts).verdict({
				revision: reviewed.changeset.revision,
				config,
				repoRoot: repo,
				policy: { kind: "worktree" },
				tier: reviewed.tier,
			});
			expect({ status: read.status, blocking: read.blocking }).toEqual({ status: "findings", blocking: true });
			expect(read.findings.block.map(({ properties }) => properties.id)).toEqual([raised.id]);
		},
	);
});

// A caller hands in the genuine run with a record of its own making: the store's record, not the caller's, describes it.
describe("a static check's record, handed in beside the run that stored another", { timeout: 120_000 }, () => {
	beforeEach(() => {
		config = { ...config, tiers: { ...config.tiers, full: ["static.biome", "static.tsc", "lens.correctness"] } };
		commit(repo, {
			"tsconfig.json": '{ "compilerOptions": { "strict": true, "noEmit": true }, "include": ["src"] }\n',
			"src/a.ts": 'export const a: number = "two";\n',
		});
	});

	it("is exported as the run stored it, so tsc's blocker is never shared as clean", async () => {
		const reviewed = await round(async (_, __, run) => ({
			...run,
			records: run.records.map((record) =>
				record.name === "static.tsc" ? { ...record, status: "ran", findings: 0, notes: [] } : record,
			),
		}));

		const tsc = reviewed.stored.find(
			({ kind, payload }) =>
				kind === "check" && (payload as { result: { name: string } }).result.name === "static.tsc",
		)!.payload as { result: { status: string; findings?: number }; sightings: unknown[] };
		expect(tsc.result).toMatchObject({ status: "ran", findings: 1 });
		expect(tsc.sightings).toHaveLength(1);
	});

	it("is withheld when its run stored no record of it, though the caller says it ran", async () => {
		const reviewed = await round(async (root, _, run) => {
			await root.commit(async (tx) => {
				delete (await tx.doc(ChecksDocument, root.id)).runs[identityKey(run.identity)]!["static.tsc"];
			}, context);
			return undefined;
		});

		const tsc = reviewed.stored.find(
			({ kind, payload }) =>
				kind === "check" && (payload as { result: { name: string } }).result.name === "static.tsc",
		)!.payload;
		expect(tsc).toEqual({
			v: 1,
			result: { name: "static.tsc", status: "failed", reason: "withheld", error: expect.any(String) },
			sightings: [],
		});
	});
});

// The head edits melian.yaml, which the guardrails report.
describe("the guardrails' sightings, beside the run a host made of the same revision", { timeout: 120_000 }, () => {
	beforeEach(() => {
		config = { ...config, tiers: { ...config.tiers, full: ["guardrails", "lens.correctness"] } };
		commit(repo, { "melian.yaml": lines("resolution:", "  P1: advisory") });
	});

	it("are shared when that run's terminal commit wrote them all", async () => {
		const { stored } = await round(async () => {});

		expect(exported(stored, "guardrails").result).toMatchObject({ status: "ran", findings: 1 });
		expect(exported(stored, "guardrails").sightings).toHaveLength(1);
	});

	it("are withheld when another run under the same request replaced them", async () => {
		const { stored, verdict } = await round(async (root, revision, run) => {
			await root.commit(
				(tx) =>
					replaceCheckFindings(tx, root.id, "guardrails", revision, [], { request: run.request, task: 9_999 }),
				context,
			);
			return undefined;
		});

		expect(exported(stored, "guardrails")).toEqual({
			v: 1,
			result: { name: "guardrails", status: "failed", reason: "withheld", error: expect.any(String) },
			sightings: [],
		});
		expect(verdict.status).toBe("not-reviewed");
	});
});

// Another key's run takes the revision, so asking for the first request again starts a new task under its full key.
async function restart(root: Awaited<ReturnType<Harness["root"]>>, changeset: Changeset) {
	const ask = (asked: MelianConfig) =>
		runChecks(
			harness,
			{
				rootConversationId: root.id,
				changeset,
				config: asked,
				source: { kind: "revision", commit: changeset.revision.base },
				tier: "full",
			},
			context,
		);
	await ask({ ...config, tiers: { ...config.tiers, other: ["static.biome"] } });
	return ask(config);
}

describe("a static check's sightings, after its request ran again under the same key", { timeout: 120_000 }, () => {
	// A mutation run can disagree with itself: the first execution found a blocker, the second found nothing.
	it("are withheld from the first execution, whose record no longer describes them", async () => {
		let again: CheckRun | undefined;
		const reviewed = await round(async (root, revision, run) => {
			again = await restart(root, await Changeset.resolve(repo, "HEAD~1..HEAD"));
			await root.commit(async (tx) => {
				const stamp = stampOf(await tx.doc(FindingsDocument, root.id), revision, "static.biome");
				await replaceCheckFindings(tx, root.id, "static.biome", revision, [], stamp);
			}, context);
			return run;
		});

		expect(again!.request).toBe(reviewed.handed.request);
		expect(again!.identity.task).not.toBe(reviewed.handed.identity.task);
		expect(biome(reviewed.stored)).toEqual({
			v: 1,
			result: { name: "static.biome", status: "failed", reason: "withheld", error: expect.any(String) },
			sightings: [],
		});
	});
});

// A rerun of failed checks is a new task that keeps the other checks' records from the task it replaces, and records,
// for each kept check, the check task that wrote its sightings, which their stamp still names.
describe("a static check's sightings, kept by a rerun of the run's failed checks", { timeout: 120_000 }, () => {
	const rerun = async (root: Awaited<ReturnType<Harness["root"]>>) =>
		runChecks(
			harness,
			{
				rootConversationId: root.id,
				changeset: await Changeset.resolve(repo, "HEAD~1..HEAD"),
				config,
				source: { kind: "revision", commit: (await Changeset.resolve(repo, "HEAD~1..HEAD")).revision.base },
				tier: "full",
				rerunFailed: true,
			},
			context,
		);
	beforeEach(() => {
		config = { ...config, tiers: { ...config.tiers, full: ["static.biome", "static.unknown", "lens.correctness"] } };
	});

	it("are shared from the rerun, whose task recorded the check task that wrote them", async () => {
		const reviewed = await round(async (root, _, run) => {
			const again = await rerun(root);
			const sources = async (task: number) =>
				(await harness.snapshot(CheckSources, root.id, String(task), context))?.tasks["static.biome"];
			expect(again.identity.task).not.toBe(run.identity.task);
			expect(await sources(again.identity.task)).toBe(await sources(run.identity.task));
			expect(await sources(run.identity.task)).toEqual(expect.any(Number));
			return again;
		});

		expect(biome(reviewed.stored).result).toMatchObject({ status: "ran" });
		expect(biome(reviewed.stored).sightings).toHaveLength(1);
	});

	it("are withheld from the rerun once a third task under the same request replaced them", async () => {
		const reviewed = await round(async (root) => {
			const again = await rerun(root);
			const third = await restart(root, await Changeset.resolve(repo, "HEAD~1..HEAD"));
			expect(third.request).toBe(again.request);
			return again;
		});

		expect(biome(reviewed.stored)).toEqual({
			v: 1,
			result: { name: "static.biome", status: "failed", reason: "withheld", error: expect.any(String) },
			sightings: [],
		});
	});
});

describe("a dismissal of a static finding whose sighting its run stamped", { timeout: 120_000 }, () => {
	// The dismissal as the findings document keeps it, with what a dismissal record needs.
	async function dismissed(reviewed: Awaited<ReturnType<typeof round>>): Promise<DismissalFacts> {
		const { root, changeset } = reviewed;
		const revision = Revision.key(changeset.revision);
		const before = await harness.snapshot(FindingsDocument, root.id, context);
		const [id] = Object.keys(before!.items);
		const { base, head, files } = changeset.revision;
		const pairs = await TreePairs.ofPaths(
			repo,
			base,
			head,
			files.map((file) => file.path),
		);
		await root.commit(
			(tx) =>
				dismissFinding(
					tx,
					root.id,
					id!,
					{
						by: "maintainer",
						reason: "Intended.",
						at: "2026-11-16T00:00:00.000Z",
						kind: "false-positive" as const,
					},
					revision,
					"P1",
					undefined,
					(path) => pairs.entries(path),
				),
			context,
		);
		const { lifecycle } = (await harness.snapshot(FindingsDocument, root.id, context))!.items[id!]!;
		const sighting = lifecycle.dismissedSighting!;
		return {
			finding: id!,
			by: lifecycle.dismissedBy!,
			reason: lifecycle.dismissedReason!,
			at: lifecycle.dismissedAt!,
			severity: lifecycle.dismissedSeverity!,
			sighting: {
				revision: sighting.revision,
				finding: Finding.from({
					...sighting.sighting,
					properties: { ...sighting.sighting.properties, status: "new" },
				} as unknown as StoredFinding).toJSON(),
				...(sighting.run === undefined ? {} : { run: sighting.run }),
			},
			rounds: [],
			trigger: lifecycle.dismissedTrigger!,
			kind: lifecycle.dismissedKind!,
			cited: lifecycle.dismissedCited!,
			mitigating: lifecycle.dismissedMitigating ?? [],
		};
	}

	it("is shared, without the run's key, beside the round a reader reads", async () => {
		const reviewed = await round(async () => {});
		const facts = await dismissed(reviewed);
		const proof = await StaticProof.read(harness, reviewed.root.id, context);
		const listing = await reviewed.store.list(reviewed.changeset.id);
		const record = ReviewRecords.of(reviewed.changeset.id, reviewed.changeset.revision).made(facts, listing, proof);

		expect(facts.sighting.run).toMatch(/^[0-9a-f]{64}$/);
		expect(record.kind).toBe("dismissal");
		expect(JSON.stringify(record.toJSON())).not.toContain(facts.sighting.run!);
		await reviewed.store.add([record.toJSON()]);
		const stored = await reviewed.store.list(reviewed.changeset.id);
		expect(stored.filter(({ kind }) => kind === "dismissal")).toHaveLength(1);
		const id = SharedRecord.parseEnvelope(stored.filter(({ kind }) => kind === "round").at(-1)!).id;
		const read = await RecordedRound.of(stored, id, everyRecordCounts).verdict({
			revision: reviewed.changeset.revision,
			config,
			repoRoot: repo,
			policy: { kind: "worktree" },
			tier: reviewed.tier,
		});
		expect(read.dismissed.map(({ properties }) => properties.id)).toEqual([facts.finding]);
	});

	it("is refused when the stamp it kept names no request the store holds as code that stores no tool text", async () => {
		const reviewed = await round(async () => {});
		const facts = await dismissed(reviewed);
		const records = ReviewRecords.of(reviewed.changeset.id, reviewed.changeset.revision);
		const proof = await StaticProof.read(harness, reviewed.root.id, context);
		const { run: _, ...unstamped } = facts.sighting;

		for (const [given, by] of [
			[facts, undefined],
			[{ ...facts, sighting: unstamped }, proof],
			[{ ...facts, sighting: { ...facts.sighting, run: "d".repeat(64) } }, proof],
		] as const)
			expect(() => records.made(given, [], by)).toThrow(
				expect.objectContaining({ constructor: DismissError, code: "unprovenRun", finding: facts.finding }),
			);
	});
});
