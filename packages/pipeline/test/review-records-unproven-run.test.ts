import { rmSync } from "node:fs";
import {
	Changeset,
	defaultConfig,
	everyRecordCounts,
	Finding,
	type FindingSource,
	KeyedRequest,
	Lens,
	type MelianConfig,
	MemoryRecordStore,
	type RecordEnvelope,
	type RecordJson,
	Revision,
	reviewPayloads,
	SharedRecord,
} from "@melian-agent/core";
import {
	type CheckRun,
	type CheckRunRecord,
	checksExtension,
	backgroundContext as context,
	createMemoryStorage,
	createNodeExecutionEnv,
	createReviewRegistry,
	DismissError,
	type Harness,
	openHarness,
	RecordedRound,
	recordDismissal,
	reviewChangeset,
	runChecks,
} from "@melian-agent/pipeline";
import { createFakeModels, fauxAssistantMessage, scriptConversations } from "@melian-agent/pipeline/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CheckSources, ChecksDocument, identityKey } from "../src/checks.ts";
import { replaceCheckFindings } from "../src/findings.ts";
import { ReviewRecords } from "../src/review-records.ts";
import { reviewedTier } from "./fixtures/read-exported.ts";
import { baseAndHead, gitIn, isolatedGitEnv, lines } from "./fixtures/repo.ts";
import { twoLensTiers } from "./fixtures/review-scenario.ts";

// Text an earlier build stored from Biome's output, which the head's tree does not hold, such as a login it led Biome to
// read. Before issue #281 a static finding held its tool's text; such a sighting can still sit in a host's store.
const token = "melian-test-token-5d18e2";

const checks: CheckRunRecord[] = [
	{ name: "guardrails", status: "ran", findings: 0, notes: [] },
	{ name: "static.biome", status: "ran", version: "2.5.0", findings: 1, notes: [] },
	{ name: "static.tsc", status: "ran", version: "5.9.3", findings: 0, notes: [] },
	{ name: "decisions.fast", status: "skipped", reason: "no decision provider is configured" },
];

let repo: string;
let harness: Harness | undefined;

beforeEach(() => {
	for (const [key, value] of Object.entries(isolatedGitEnv)) vi.stubEnv(key, value);
	repo = baseAndHead({ "src/a.ts": lines("export const a = 1;") }, { "src/a.ts": lines("export const a = 2;") });
});

afterEach(async () => {
	await harness?.close(context);
	harness = undefined;
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
	rmSync(repo, { recursive: true, force: true });
});

// A blocking Biome finding as a build stored it. An earlier build put the tool's text in its rule, message and
// discriminator; this one writes a fixed sentence and no discriminator.
const sighting = (text: string | undefined, source: FindingSource = { check: "static.biome", version: "2.5.0" }) =>
	Finding.create({
		rule: text === undefined ? "lint/suspicious/noDebugger" : `lint/${text}`,
		message: text === undefined ? "Biome reports lint/suspicious/noDebugger here." : `Biome said ${text}`,
		file: "src/a.ts",
		startLine: 1,
		...(text === undefined ? {} : { discriminator: `Biome said ${text}` }),
		cause: "introduced",
		severity: "P1",
		explanation:
			text === undefined
				? { what: "Biome reports a rule here.", whyHere: "The change adds it.", whatToDo: "Fix it." }
				: { what: `Biome said ${text}`, whyHere: text, whatToDo: text },
		source,
	});

// A request for `versions` of Melian's own check code, and a check run that names it by `key`, its own by default.
// Every run's request keys the checkout's install, here one identified, so no second run shares the key.
const install = { digests: { "package-lock.json": "a".repeat(64) }, identified: true };
// And Melian's own install, identified, so only the checkout's install decides.
const packages = { digest: "b".repeat(64), identified: true };
const askFor = (versions: Record<string, number>) => KeyedRequest.of("check", { checks: versions, install, packages });
const runUnder = (versions: Record<string, number>, key?: string): CheckRun => {
	const asked = askFor(versions);
	return {
		identity: { base: "b".repeat(40), head: "c".repeat(40), tier: "full", policy: asked.key.slice(0, 16), task: 7 },
		request: key ?? asked.key,
		records: checks,
	};
};
const current = { guardrails: 1, "static.biome": 3, "static.tsc": 4, "static.enola": 5, "static.mutation": 3 };
const asked = askFor(current);

// What the host's store holds beside the sightings: the request key each check task's terminal commit stamped, and the
// requests the checks document keeps by key.
type Store = {
	readonly stamps?: { readonly biome?: string; readonly tsc?: string };
	readonly requests?: Readonly<Record<string, RecordJson>>;
	// Whether Biome sighted nothing; it holds one sighting otherwise.
	readonly clean?: boolean;
	// Another check that sighted one finding holding the tool's text, with no stamp.
	readonly under?: string;
};
// A store a run under the current request wrote: both checks stamped with its key, and the request kept under it.
const proven: Store = { stamps: { biome: asked.key, tsc: asked.key }, requests: { [asked.key]: asked.request } };

// One review of the fixture, after the host's store already holds Biome's sighting of the revision, holding `text`.
async function review(
	store: MemoryRecordStore,
	run: { readonly checkRun?: CheckRun; readonly asMade?: true; readonly bare?: CheckRun["records"] } = {},
	text: string | undefined = token,
	held: Store = {},
) {
	const fake = createFakeModels({ models: [{ id: "orchestrator" }, { id: "heavy" }] });
	const heavy = fake.ref("heavy");
	const config: MelianConfig = {
		...defaultConfig,
		tiers: twoLensTiers,
		models: { heavy: { model: `${heavy.provider}/${heavy.modelId}` } },
	};
	harness ??= await openHarness(createMemoryStorage(), {
		models: fake.models,
		registry: createReviewRegistry(),
		settings: { retry: { enabled: false } },
	});
	const quiet = () => fauxAssistantMessage("No findings.");
	scriptConversations(fake, [
		{ match: "You are the correctness reviewer", replies: [quiet, quiet] },
		{ match: "You are the contracts reviewer", replies: [quiet, quiet] },
	]);
	const changeset = await Changeset.resolve(repo, "main...feature");
	const root = await harness.root(context);
	const at = Revision.key(changeset.revision);
	// A run built here names this review's revision, so only its proof is in question.
	const checkRun =
		run.checkRun === undefined || run.asMade
			? run.checkRun
			: {
					...run.checkRun,
					identity: { ...run.checkRun.identity, base: changeset.revision.base, head: changeset.revision.head },
				};
	await root.commit(async (tx) => {
		const runs = await tx.doc(ChecksDocument, root.id);
		runs.requests = structuredClone({ ...held.requests });
		// The run's own task stored the records it was handed, under its identity.
		if (checkRun !== undefined)
			runs.runs[identityKey(checkRun.identity)] = Object.fromEntries(
				checkRun.records.map((record) => [record.name, record]),
			);
		// The run's own task, 7, records the check task it started for each check, which stamps what that task wrote.
		(await tx.doc(CheckSources, root.id, "7", null)).tasks = {
			guardrails: 10,
			"static.biome": 11,
			"static.tsc": 12,
		};
		const stamp = (request: string | undefined, task: number) =>
			request === undefined ? undefined : { request, task };
		// The guardrails are always this run's own, so only the static checks' proof is in question.
		await replaceCheckFindings(tx, root.id, "guardrails", at, [], stamp(checkRun?.request, 10));
		await replaceCheckFindings(
			tx,
			root.id,
			"static.biome",
			at,
			held.clean ? [] : [sighting(text)],
			stamp(held.stamps?.biome, 11),
		);
		await replaceCheckFindings(tx, root.id, "static.tsc", at, [], stamp(held.stamps?.tsc, 12));
		if (held.under !== undefined)
			await replaceCheckFindings(tx, root.id, held.under, at, [sighting(text, { check: held.under })]);
	}, context);
	const lenses = (await Lens.builtins()).filter(({ name }) => name === "correctness" || name === "contracts");
	const { verdict, unshared } = await reviewChangeset({
		harness,
		changeset,
		config,
		lenses,
		standards: [],
		models: fake.review,
		...(checkRun === undefined ? { checks: run.bare ?? checks } : { checkRun }),
		policy: { kind: "worktree" },
		records: store,
	});
	const stored = await store.list(changeset.id);
	const tier = await reviewedTier({ changeset, config, lenses, policy: { kind: "worktree" } });
	return { changeset, config, tier, verdict, stored, unshared };
}

const bytes = (stored: readonly RecordEnvelope[]) => JSON.stringify(stored);
const checkRecord = (stored: readonly RecordEnvelope[], name: string) =>
	stored.find(
		({ kind, payload }) => kind === "check" && (payload as { result: { name: string } }).result.name === name,
	)!.payload as { result: { status: string; reason?: string }; sightings: unknown[] };
const biomeRecord = (stored: readonly RecordEnvelope[]) => checkRecord(stored, "static.biome");
const withheldRecord = (name: string) => ({
	v: 1,
	result: { name, status: "failed", reason: "withheld", error: expect.any(String) },
	sightings: [],
});

function readBack(reviewed: Awaited<ReturnType<typeof review>>) {
	const rounds = reviewed.stored.filter(({ kind }) => kind === "round");
	const id = SharedRecord.parseEnvelope(rounds.at(-1)!).id;
	return RecordedRound.of(reviewed.stored, id, everyRecordCounts).verdict({
		revision: reviewed.changeset.revision,
		config: reviewed.config,
		repoRoot: repo,
		policy: { kind: "worktree" },
		tier: reviewed.tier,
	});
}

const old = askFor({ ...current, "static.biome": 1 });

describe("a static check's sightings, exported from a run the store proves wrote them", () => {
	it("are shared, with each static check's record, when its stamp and stored request prove the run", async () => {
		const reviewed = await review(
			new MemoryRecordStore({ payloads: reviewPayloads }),
			{ checkRun: runUnder(current) },
			undefined,
			proven,
		);

		expect(biomeRecord(reviewed.stored)).toMatchObject({ result: { name: "static.biome", status: "ran" } });
		expect(biomeRecord(reviewed.stored).sightings).toHaveLength(1);
		expect(checkRecord(reviewed.stored, "static.tsc")).toMatchObject({
			result: { name: "static.tsc", status: "ran" },
			sightings: [],
		});
	});
});

describe("a static check's sightings, exported from a run that does not prove the text they hold is Melian's", () => {
	// tsc found nothing, so its record holds no tool text, yet a run the store does not prove may not call it clean.
	it.each<[string, { readonly checkRun?: CheckRun }, Store, "ran" | "withheld"]>([
		["bare check records", {}, proven, "withheld"],
		[
			"a run whose sightings carry no stamp",
			{ checkRun: runUnder(current) },
			{ ...proven, stamps: { tsc: asked.key } },
			"ran",
		],
		[
			"a run whose sightings another run stamped",
			{ checkRun: runUnder(current) },
			{ ...proven, stamps: { biome: "d".repeat(64), tsc: asked.key } },
			"ran",
		],
		// A caller can hand in any run beside the sightings, so a request the store never kept proves nothing.
		[
			"a run whose request the store never kept",
			{ checkRun: runUnder(current) },
			{ stamps: proven.stamps },
			"withheld",
		],
		[
			"a run whose stored request was edited after it was keyed",
			{ checkRun: runUnder(current) },
			// It still asks for today's code, so only its hash fails.
			{ ...proven, requests: { [asked.key]: { checks: current, install, packages, edited: true } } },
			"withheld",
		],
		[
			"a run of a build whose Biome check stored its text",
			{ checkRun: runUnder({ ...current, "static.biome": 1 }) },
			// That build asked for today's tsc code, so tsc's empty result is proven.
			{ stamps: { biome: old.key, tsc: old.key }, requests: { [old.key]: old.request } },
			"ran",
		],
	])("leave no tool text in the record, from %s", async (_, run, held, tsc) => {
		const reviewed = await review(new MemoryRecordStore({ payloads: reviewPayloads }), run, token, held);

		// Records handed in with no run are the caller's word on this host. A run's Biome sightings it did not stamp read
		// as not run here too, by the ruling of 2026-11-18 on issue #562.
		expect(reviewed.verdict.status).toBe(run.checkRun === undefined ? "findings" : "not-reviewed");
		expect(bytes(reviewed.stored)).not.toContain(token);
		expect(biomeRecord(reviewed.stored)).toEqual(withheldRecord("static.biome"));
		// Guardrails hold no tool's text, so bare records are the caller's word for them in the export too.
		if (run.checkRun === undefined) expect(checkRecord(reviewed.stored, "guardrails").result.status).toBe("ran");
		expect(checkRecord(reviewed.stored, "static.tsc")).toEqual(
			tsc === "ran"
				? expect.objectContaining({ result: expect.objectContaining({ status: "ran" }), sightings: [] })
				: withheldRecord("static.tsc"),
		);
	});

	// A stale run that found nothing commits after the review's run, so it replaces tsc's sightings and stamps its own key.
	it("withhold a check that sighted nothing when another run stamped its empty result", async () => {
		const reviewed = await review(
			new MemoryRecordStore({ payloads: reviewPayloads }),
			{ checkRun: runUnder(current) },
			undefined,
			{ ...proven, stamps: { biome: asked.key, tsc: "d".repeat(64) } },
		);

		expect(biomeRecord(reviewed.stored)).toMatchObject({ result: { name: "static.biome", status: "ran" } });
		expect(checkRecord(reviewed.stored, "static.tsc")).toEqual(withheldRecord("static.tsc"));
	});

	// A skip shares the finding it raised, so it needs the proof a check that ran does. One that raised none needs only that
	// no other run replaced it, and a failure shares no finding at all.
	describe("beside a check that was skipped or failed", () => {
		const settled = checks.map((check) =>
			check.name === "static.biome"
				? { name: check.name, status: "skipped" as const, reason: "static.biome.enabled is false" }
				: check.name === "static.tsc"
					? { name: check.name, status: "failed" as const, reason: "toolFailed", error: "tsc exited 2" }
					: check,
		);
		const statuses = ({ stored }: Awaited<ReturnType<typeof review>>) =>
			["static.biome", "static.tsc"].map((name) => {
				const { status, reason } = checkRecord(stored, name).result;
				return status === "skipped" ? status : `${status} ${reason}`;
			});
		const fresh = () => new MemoryRecordStore({ payloads: reviewPayloads });

		it.each([
			["share a skip that raised nothing", true, "skipped"],
			["withhold a skip that raised a finding", false, "failed unkeyed"],
		])("%s when the run's request was not keyed fully", async (_, clean, skip) => {
			const unkeyed = KeyedRequest.of("check", {
				checks: current,
				install: { digests: { "package-lock.json": "unavailable" }, identified: false },
				packages,
			});
			const reviewed = await review(
				fresh(),
				{ checkRun: { ...runUnder(current, unkeyed.key), records: settled } },
				undefined,
				{ stamps: { biome: unkeyed.key, tsc: unkeyed.key }, requests: { [unkeyed.key]: unkeyed.request }, clean },
			);

			expect(statuses(reviewed)).toEqual([skip, "failed toolFailed"]);
		});

		it.each([[true], [false]])("withhold the skip alone when another run replaced both, clean: %s", async (clean) => {
			const reviewed = await review(fresh(), { checkRun: { ...runUnder(current), records: settled } }, undefined, {
				...proven,
				stamps: { biome: "d".repeat(64), tsc: "d".repeat(64) },
				clean,
			});

			expect(statuses(reviewed)).toEqual(["failed withheld", "failed toolFailed"]);
		});

		it("share a skip handed in with no run only when it raised nothing", async () => {
			const bare = (held: Store) => review(fresh(), { bare: settled }, token, held);

			expect(statuses(await bare({ clean: true }))).toEqual(["skipped", "failed toolFailed"]);
			const reviewed = await bare({});
			expect(statuses(reviewed)).toEqual(["failed withheld", "failed toolFailed"]);
			expect(bytes(reviewed.stored)).not.toContain(token);
		});

		// No proof covers either: guardrails handed in with no run, and a check of a host's own.
		it.each([
			["guardrails", undefined],
			["custom.tool", { ...runUnder(current) }],
		])("withhold a skip of %s that holds a finding no proof covers", async (name, checkRun) => {
			const skip = [
				...checks.filter((check) => check.name !== name),
				{ name, status: "skipped" as const, reason: "off" },
			];
			const handed = checkRun === undefined ? { bare: skip } : { checkRun: { ...checkRun, records: skip } };
			const share = async (held: Store) => {
				const reviewed = await review(fresh(), handed, token, { ...proven, clean: true, ...held });
				return { record: checkRecord(reviewed.stored, name), text: bytes(reviewed.stored) };
			};

			expect((await share({})).record.result).toMatchObject({ status: "skipped" });
			const { record, text } = await share({ under: name });
			expect(record).toMatchObject({ result: { status: "failed", reason: "withheld" }, sightings: [] });
			expect(text).not.toContain(token);
		});

		it.each([
			["guardrails", undefined],
			["custom.tool", { ...runUnder(current) }],
		])("share the finding of %s when it ran, though no proof covers it", async (name, checkRun) => {
			const ran = [
				...checks.filter((check) => check.name !== name),
				{ name, status: "ran" as const, findings: 1, notes: [] },
			];
			const handed = checkRun === undefined ? { bare: ran } : { checkRun: { ...checkRun, records: ran } };
			const reviewed = await review(fresh(), handed, undefined, { ...proven, clean: true, under: name });

			const { result, sightings } = checkRecord(reviewed.stored, name);
			expect(result).toMatchObject({ status: "ran" });
			expect(sightings).toHaveLength(1);
		});

		// The verification step owns the verifier's record, so one a host hands in under its name counts nowhere.
		it("leave out a check a host hands in under the verifier's name", async () => {
			const bare = [...checks, { name: "verifier", status: "ran" as const, findings: 0, notes: [] }];
			const { stored, unshared, verdict } = await review(fresh(), { bare }, undefined, { clean: true });

			const named = (kind: string, names: (payload: never) => readonly string[]) =>
				stored.filter((record) => record.kind === kind).flatMap(({ payload }) => names(payload as never));
			expect(unshared).toEqual([]);
			expect(named("check", ({ result }: { result: { name: string } }) => [result.name])).not.toContain("verifier");
			const listed = ({ checks, producers }: { checks: string[]; producers: { check: string }[] }) => [
				...checks,
				...producers.map(({ check }) => check),
			];
			expect(named("account", listed)).toContain("static.biome");
			expect(named("account", listed)).not.toContain("verifier");
			expect(verdict.ran?.map(({ name }) => name)).not.toContain("verifier");
		});

		// A failed check's task clears its slot, so only a store another build wrote could hold a finding under one.
		it("share no finding of a check that failed", async () => {
			const records = checks.map((check) =>
				check.name === "static.biome"
					? { name: check.name, status: "failed" as const, reason: "toolFailed", error: "Biome exited 2" }
					: check,
			);
			const reviewed = await review(fresh(), { checkRun: { ...runUnder(current), records } }, undefined, proven);

			expect(biomeRecord(reviewed.stored)).toMatchObject({
				result: { status: "failed", reason: "toolFailed" },
				sightings: [],
			});
		});
	});

	// A request that could not key the install starts a new run each time it is asked, so run B under run A's key can
	// replace A's blocker with nothing and stamp the key A's stamp held.
	it("withhold a check whose run's request was not keyed fully, though its stamp and stored request prove it", async () => {
		const unkeyed = KeyedRequest.of("check", {
			checks: current,
			install: { digests: { "package-lock.json": "unavailable" }, identified: false },
			packages,
		});
		const blocked = checks.map((check) => (check.name === "static.tsc" ? { ...check, findings: 1 } : check));
		const reviewed = await review(
			new MemoryRecordStore({ payloads: reviewPayloads }),
			{ checkRun: { ...runUnder(current, unkeyed.key), records: blocked } },
			undefined,
			{ stamps: { biome: unkeyed.key, tsc: unkeyed.key }, requests: { [unkeyed.key]: unkeyed.request } },
		);

		expect(checkRecord(reviewed.stored, "static.tsc")).toEqual({
			v: 1,
			result: { name: "static.tsc", status: "failed", reason: "unkeyed", error: expect.any(String) },
			sightings: [],
		});
		expect(biomeRecord(reviewed.stored)).toMatchObject({ result: { status: "failed", reason: "unkeyed" } });
		expect(checkRecord(reviewed.stored, "guardrails").result).toMatchObject({ status: "failed", reason: "unkeyed" });
	});

	it("never read back as passed on another host, where the host's own verdict blocks on them", async () => {
		const reviewed = await review(new MemoryRecordStore({ payloads: reviewPayloads }));
		const verdict = await readBack(reviewed);

		expect(reviewed.verdict.status).toBe("findings");
		expect(verdict.status).toBe("not-reviewed");
		// The withheld record drops the sighting whose path the review's policy was read for, so the reader reads another.
		expect(verdict.notRun.map(({ name }) => name)).toEqual(["records"]);
	});
});

describe("a check run made in this process for another revision", () => {
	it("is refused by a review of this one, so neither its records nor its proof stand for checks never run here", async () => {
		gitIn(repo, "checkout", "--quiet", "-b", "other");
		gitIn(repo, "commit", "--quiet", "--allow-empty", "-m", "other");
		gitIn(repo, "checkout", "--quiet", "feature");
		const fake = createFakeModels();
		const registry = createReviewRegistry();
		registry.install(checksExtension);
		const elsewhere = await openHarness(createMemoryStorage(), {
			models: fake.models,
			registry,
			env: () => createNodeExecutionEnv(repo),
		});
		try {
			const config: MelianConfig = { ...defaultConfig, tiers: twoLensTiers };
			const run = await runChecks(
				elsewhere,
				{
					rootConversationId: (await elsewhere.root(context, { agent: { model: fake.ref() } })).id,
					changeset: await Changeset.resolve(repo, "main...other"),
					config,
					source: { kind: "revision", commit: gitIn(repo, "rev-parse", "main") },
					tier: "full",
				},
				context,
			);
			const store = new MemoryRecordStore({ payloads: reviewPayloads });

			await expect(review(store, { checkRun: run, asMade: true })).rejects.toMatchObject({
				code: "foreignCheckRun",
			});
			expect(bytes(await store.list((await Changeset.resolve(repo, "main...feature")).id))).not.toContain(token);
		} finally {
			await elsewhere.close(context);
		}
	});
});

describe("a check run handed to a review", () => {
	it.each([
		["another base", (_: string, head: string) => ({ base: "a".repeat(40), head, tier: "full" })],
		["another tier", (base: string, head: string) => ({ base, head, tier: "standard" })],
	])("is refused when it names %s than the review's", async (_, names) => {
		const { base, head } = (await Changeset.resolve(repo, "main...feature")).revision;
		const made = runUnder(current);
		const checkRun = { ...made, identity: { ...made.identity, ...names(base, head) } };

		await expect(
			review(new MemoryRecordStore({ payloads: reviewPayloads }), { checkRun, asMade: true }),
		).rejects.toMatchObject({ code: "foreignCheckRun", lenses: [] });
	});
});

describe("a dismissed static finding, exported by a later round", () => {
	it("is left out, named by its code, and read back as not dismissed", async () => {
		const store = new MemoryRecordStore({ payloads: reviewPayloads });
		const first = await review(store, {}, undefined);
		const id = first.verdict.all().find(({ properties }) => properties.source.check === "static.biome")!.id;
		await recordDismissal({
			harness: harness!,
			repoRoot: repo,
			revision: first.changeset.revision,
			id,
			dismissal: {
				by: "maintainer",
				reason: "the debugger is meant to stay",
				at: "2026-11-18T00:00:00.000Z",
				kind: "false-positive" as const,
			},
		});

		const second = await review(store, {}, undefined);

		expect(second.verdict.status).toBe("passed");
		expect(second.unshared).toEqual([{ finding: id, code: "unprovenRun" }]);
		expect(second.stored.filter(({ kind }) => kind === "dismissal")).toEqual([]);
		const read = await readBack(second);
		expect(read.status).not.toBe("passed");
		expect(read.dismissed).toEqual([]);
	});

	it.each([
		["another error", () => new Error("the dismissal's sighting is unreadable")],
		[
			"a dismissal error of another code",
			() =>
				new DismissError("notReviewed", "the dismissal's sighting is unreadable", { revision: "r", finding: "f" }),
		],
	])("fails the review with %s that building its record throws", async (_, error) => {
		const store = new MemoryRecordStore({ payloads: reviewPayloads });
		const first = await review(store, {}, undefined);
		const id = first.verdict.all().find(({ properties }) => properties.source.check === "static.biome")!.id;
		await recordDismissal({
			harness: harness!,
			repoRoot: repo,
			revision: first.changeset.revision,
			id,
			dismissal: {
				by: "maintainer",
				reason: "the debugger is meant to stay",
				at: "2026-11-18T00:00:00.000Z",
				kind: "false-positive" as const,
			},
		});
		const thrown = error();
		vi.spyOn(ReviewRecords.prototype, "dismissalOf").mockImplementation(() => {
			throw thrown;
		});

		await expect(review(store, {}, undefined)).rejects.toBe(thrown);
	});
});

describe("a dismissed static finding, made with the store", () => {
	const dismissal = {
		by: "maintainer",
		reason: "the debugger is meant to stay",
		at: "2026-11-18T00:00:00.000Z",
		kind: "false-positive" as const,
	};

	it("is recorded, written to no store, and named by its code", async () => {
		const store = new MemoryRecordStore({ payloads: reviewPayloads });
		const first = await review(store, {}, undefined);
		const id = first.verdict.all().find(({ properties }) => properties.source.check === "static.biome")!.id;
		const add = vi.spyOn(store, "add");

		const made = await recordDismissal({
			harness: harness!,
			repoRoot: repo,
			revision: first.changeset.revision,
			id,
			dismissal,
			records: { store, changeset: first.changeset.id },
		});

		expect(made.verdict.status).toBe("passed");
		expect(made.unshared).toEqual([{ finding: id, code: "unprovenRun" }]);
		expect(add.mock.calls).toEqual([[[]]]);
	});

	it.each([
		["another error", () => new Error("the store's listing is unreadable")],
		[
			"a dismissal error of another code",
			() => new DismissError("notReviewed", "the store's listing is unreadable", { revision: "r", finding: "f" }),
		],
	])("rejects with %s that building a record throws, and writes nothing", async (_, error) => {
		const store = new MemoryRecordStore({ payloads: reviewPayloads });
		const first = await review(store, {}, undefined);
		const id = first.verdict.all().find(({ properties }) => properties.source.check === "static.biome")!.id;
		const thrown = error();
		vi.spyOn(ReviewRecords.prototype, "madeOf").mockImplementation(() => {
			throw thrown;
		});
		const add = vi.spyOn(store, "add");

		await expect(
			recordDismissal({
				harness: harness!,
				repoRoot: repo,
				revision: first.changeset.revision,
				id,
				dismissal,
				records: { store, changeset: first.changeset.id },
			}),
		).rejects.toBe(thrown);
		expect(add).not.toHaveBeenCalled();
	});
});

describe("a dismissed static finding whose run the store proves", () => {
	const dismissal = {
		by: "maintainer",
		reason: "the debugger is meant to stay",
		at: "2026-11-18T00:00:00.000Z",
		kind: "false-positive" as const,
	};

	it("is recorded in the store, exported by a later round, and read back as dismissed", async () => {
		const store = new MemoryRecordStore({ payloads: reviewPayloads });
		const first = await review(store, { checkRun: runUnder(current) }, undefined, proven);
		const id = first.verdict.all().find(({ properties }) => properties.source.check === "static.biome")!.id;

		const made = await recordDismissal({
			harness: harness!,
			repoRoot: repo,
			revision: first.changeset.revision,
			id,
			dismissal,
			records: { store, changeset: first.changeset.id },
		});

		expect(made.unshared).toEqual([]);
		const recorded = (await store.list(first.changeset.id)).filter(({ kind }) => kind === "dismissal");
		expect(recorded.map(({ key }) => key)).toEqual([id]);

		const second = await review(store, { checkRun: runUnder(current) }, undefined, proven);

		expect(second.unshared).toEqual([]);
		expect(second.stored.filter(({ kind }) => kind === "dismissal")).toEqual(recorded);
		const read = await readBack(second);
		expect(read.dismissed.map(({ properties }) => properties.id)).toEqual([id]);
	});
});
