import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	ChangedLines,
	Changeset,
	ChangesetError,
	type CheckRecord,
	canonicalHash,
	canonicalJson,
	defaultConfig,
	everyRecordCounts,
	Finding,
	Lens,
	type LensPayload,
	type MelianConfig,
	MemoryRecordStore,
	type RecordEnvelope,
	RecordSet,
	Revision,
	reviewPayloads,
	SharedRecord,
	type StoredFinding,
	type VerificationPayloadV6,
} from "@melian-agent/core";
import { RecordedDecider } from "@melian-agent/decisions";
import {
	backgroundContext as context,
	createMemoryStorage,
	createReviewRegistry,
	decisionExtension,
	type Harness,
	openHarness,
	recordDismissal,
	reviewChangeset,
} from "@melian-agent/pipeline";
import {
	createFakeModels,
	fauxAssistantMessage,
	fauxToolCall,
	scriptConversations,
	systemPromptOf,
	textOf,
	type VerifierScript,
} from "@melian-agent/pipeline/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AdjudicationTaskInput } from "../src/adjudication.ts";
import { type CarriedInput, CarriedVerdictsDocument } from "../src/carried.ts";
import { type CoverageAnswer, CoverageReader, PresentChange } from "../src/coverage-reader.ts";
import { TreePairs } from "../src/file-coverage.ts";
import { FindingsDocument, replaceCheckFindings } from "../src/findings.ts";
import { ReviewIndex } from "../src/review-index.ts";
import type { CountedSighting } from "../src/settled-round.ts";
import type { VerificationInput } from "../src/verification.ts";
import { verifierMarker } from "../src/verification-instructions.ts";
import { baseAndHead, commit, gitIn, isolatedGitEnv, lines } from "./fixtures/repo.ts";

const correctness = "You are the correctness reviewer";
const contractsPrompt = "You are the contracts reviewer";
const report = {
	file: "src/a.ts",
	line: 1,
	rule: "wrong-result",
	severity: "P1",
	explanation: { what: "a is 2 now.", why: "This change rewrote it.", fix: "Restore 1." },
	failureScenario: "A caller that reads a expects 1 and gets 2.",
	evidence: [
		{ file: "src/a.ts", line: 1, role: "cause" },
		{ file: "src/caller.ts", line: 1, role: "context" },
	],
};
const answerHash = "a".repeat(64);

let repo: string;
const open: Harness[] = [];

beforeEach(() => {
	for (const [key, value] of Object.entries(isolatedGitEnv)) vi.stubEnv(key, value);
	repo = baseAndHead(
		{
			"src/a.ts": lines("export const a = 1;"),
			"src/caller.ts": lines("export const reads = 'a';"),
			"src/kept.ts": lines("export const kept = 1;"),
		},
		{ "src/a.ts": lines("export const a = 2;") },
	);
});

afterEach(async () => {
	for (const each of open.splice(0)) await each.close(context);
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
	rmSync(repo, { recursive: true, force: true });
});

// Triage that sends the correctness lens to a quick look, which escalates to careful on a P1.
const quickly = new RecordedDecider({
	triage: { version: "1", answers: { correctness: { distribution: { quick: 1 } } } },
});

async function host(): Promise<{ harness: Harness; fake: ReturnType<typeof createFakeModels> }> {
	const fake = createFakeModels({ models: [{ id: "heavy" }, { id: "other" }, { id: "judge" }] });
	const registry = createReviewRegistry();
	registry.install(decisionExtension(quickly));
	const harness = await openHarness(createMemoryStorage(), {
		models: fake.models,
		registry,
		settings: { retry: { enabled: false } },
	});
	open.push(harness);
	return { harness, fake };
}

const repliesOf = (reports: readonly (typeof report)[]) => [
	reports.length === 0
		? fauxAssistantMessage("No findings.")
		: fauxAssistantMessage(
				reports.map((each) => fauxToolCall("report_finding", each)),
				{ stopReason: "toolUse" },
			),
	fauxAssistantMessage("Done."),
];

const readsOf = (path: string | undefined) =>
	path === undefined
		? []
		: [fauxAssistantMessage(fauxToolCall("read_diff", { paths: [path] }), { stopReason: "toolUse" })];

type Round = {
	readonly reports?: readonly (typeof report)[];
	// The file whose diff the correctness lens reads before it reports, none by default.
	readonly reads?: string;
	// What the contracts lens reports, which runs only when this is given.
	readonly contracts?: readonly (typeof report)[];
	// What the verifier answers, or `false` for one whose model fails.
	readonly verifier?: VerifierScript | false;
	// Given what every message to the verifier said, whether or not the round fails.
	readonly heard?: string[];
	readonly carried?: CarriedInput;
	readonly answer?: string;
	readonly on?: Awaited<ReturnType<typeof host>>;
	// What happens on the host after the round's records are made and before its verdict is decided.
	readonly meanwhile?: (harness: Harness, revision: string) => Promise<void>;
	// The model the lenses run on, `heavy` by default; `judge` is the verifier's when `routed` names a verifier route.
	readonly model?: string;
	readonly routed?: boolean;
	// Whether the verifier's route names a model with no credentials, which refuses the verifier before it asks.
	readonly refused?: true;
	// The commit whose policy decides the round, none by default.
	readonly policy?: string;
	// Checks handed to the round with no run, none by default.
	readonly checks?: readonly CheckRecord[];
	// Whether the correctness lens is one of the round's, as it is by default.
	readonly correctness?: boolean;
	// The correctness lens's replies when it runs at quick first and escalates: the quick run's, then the careful run's.
	readonly escalates?: Parameters<typeof scriptConversations>[1][number]["replies"];
};

// One round of the correctness lens, and the contracts lens when it is given reports, on the branch as it stands, on a host of its own unless `on` names one.
async function round(store: MemoryRecordStore, options: Round) {
	const { reports = [], contracts, verifier = {}, carried, on, model = "heavy", routed = false } = options;
	const { escalates } = options;
	const own = options.correctness ?? true;
	const { harness, fake } = on ?? (await host());
	const judge = options.refused ? fake.withoutCredentials("judge") : fake.ref("judge");
	const heavy = fake.ref(model);
	const config: MelianConfig = {
		...defaultConfig,
		tiers: { full: [...(own ? ["lens.correctness"] : []), ...(contracts === undefined ? [] : ["lens.contracts"])] },
		stages: { "pull-request": "full" },
		...(escalates === undefined ? {} : { triage: { escalateAt: "P1" as const } }),
		models: {
			heavy: { model: `${heavy.provider}/${heavy.modelId}` },
			...(escalates === undefined ? {} : { medium: { model: `${heavy.provider}/${heavy.modelId}` } }),
			...(routed || options.refused ? { verifier: { model: `${judge.provider}/${judge.modelId}` } } : {}),
		},
	};
	const requests = scriptConversations(
		fake,
		[
			{ match: correctness, replies: escalates ?? [...readsOf(options.reads), ...repliesOf(reports)] },
			...(contracts === undefined ? [] : [{ match: contractsPrompt, replies: repliesOf(contracts) }]),
			...(verifier === false ? [{ match: verifierMarker, replies: [] }] : []),
		],
		verifier === false ? {} : verifier,
	);
	const changeset = await Changeset.resolve(repo, "main...feature");
	const held = await store.list(changeset.id);
	const before = new Set(held.map((each) => SharedRecord.parseEnvelope(each).id));
	const reviewing = reviewChangeset({
		harness,
		changeset,
		config,
		lenses: (await Lens.builtins()).filter(
			({ name }) => (own && name === "correctness") || (name === "contracts" && contracts !== undefined),
		),
		standards: [],
		models: fake.review,
		checks: options.checks ?? [],
		...(options.policy === undefined ? {} : { policy: { kind: "revision" as const, commit: options.policy } }),
		records: store,
		...(escalates === undefined ? {} : { decider: quickly }),
		...(carried === undefined
			? {}
			: {
					owed: {
						rows: [],
						hash: options.answer ?? answerHash,
						basis: { policy: "f".repeat(40), store: { dir: [] } },
						carried,
						reader: {
							answer: await answerOf(held),
							with: async (own) => {
								await options.meanwhile?.(harness, Revision.key(changeset.revision));
								return await answerOf([
									...new Map([...held, ...own].map((each) => [canonicalJson(each), each])).values(),
								]);
							},
						},
					},
				}),
	});
	// A round whose verifier fails exports its records, then says it judged nothing.
	if (verifier === false) await expect(reviewing).rejects.toMatchObject({ code: "verifierFailed" });
	else await reviewing.finally(() => options.heard?.push(...(requests[verifierMarker] ?? []).flat().map(textOf)));
	const stored = await store.list(changeset.id);
	const added = stored.map((each) => SharedRecord.parseEnvelope(each)).filter(({ id }) => !before.has(id));
	const payloadOf = <T>(kind: string) => added.find((each) => each.kind === kind)?.payload as T;
	return {
		changeset,
		stored,
		// The first request of each verifier conversation.
		asked: (requests[verifierMarker] ?? []).filter((messages) => messages.every(({ role }) => role !== "assistant")),
		verification: added.find(({ kind }) => kind === "verification"),
		claims: payloadOf<VerificationPayloadV6>("verification")?.claims ?? [],
		round: payloadOf<{ relied: string[] }>("round"),
		lens: added.filter(({ kind }) => kind === "lens"),
	};
}

// The answer the reader gives for the branch as it stands, under the lenses the rounds run.
async function answerOf(
	stored: readonly RecordEnvelope[],
	lookup?: Parameters<typeof PresentChange.read>[2],
): Promise<CoverageAnswer> {
	const changeset = await Changeset.resolve(repo, "main...feature");
	const records = RecordSet.of([...stored], { counts: everyRecordCounts, payloads: reviewPayloads });
	const lenses = (await Lens.builtins()).filter(({ name }) => ["correctness", "contracts"].includes(name));
	return CoverageReader.of(records, changeset.id).read(await PresentChange.read(changeset, records, lookup), {
		lenses: () => lenses,
		digest: () => undefined,
		unchanged: () => lenses,
		removed: () => false,
		verifierAccepts: () => true,
	});
}

// What an owed-only round passes on from the answer.
async function carry(stored: readonly RecordEnvelope[]): Promise<CarriedInput> {
	const { candidates, relied } = await answerOf(stored);
	const named = new Set(
		candidates.flatMap(({ sightings, answers }) => [...sightings.map(({ record }) => record), ...answers]),
	);
	return {
		candidates,
		records: stored.filter((each) => named.has(SharedRecord.parseEnvelope(each).id)),
		relied,
	};
}

const carriedLens = ({ records }: CarriedInput) => records.map((each) => SharedRecord.parseEnvelope(each));
const push = () => commit(repo, { "src/other.ts": lines("export const other = 1;") });
const sightingsOf = (record: SharedRecord) =>
	(record.payload as LensPayload).sightings.map(({ finding }) => finding as StoredFinding);
const naming = (records: readonly SharedRecord[]) =>
	records
		.flatMap((record) =>
			sightingsOf(record).map((finding) => ({ record: record.id, finding: canonicalHash(finding) })),
		)
		.sort((left, right) => (`${left.record} ${left.finding}` < `${right.record} ${right.finding}` ? -1 : 1));

describe("a review that carries earlier rounds' findings", { timeout: 60_000 }, () => {
	// A round whose verifier failed, so its one report stands and nothing judged it.
	async function unjudged(store: MemoryRecordStore) {
		const first = await round(store, { reports: [report], verifier: false });
		push();
		const carried = await carry(first.stored);
		expect(carried.candidates).toHaveLength(1);
		return { first, carried, id: carried.candidates[0]!.id };
	}

	it("refuses a round that names a basis and gives no reader of the store there, before any task", async () => {
		const { harness, fake } = await host();
		const reviewing = reviewChangeset({
			harness,
			changeset: await Changeset.resolve(repo, "main...feature"),
			config: { ...defaultConfig, tiers: { full: [] } },
			lenses: [],
			standards: [],
			models: fake.review,
			checks: [],
			owed: { rows: [], hash: answerHash, basis: { policy: "f".repeat(40), store: { dir: [] } } },
		});

		await expect(reviewing).rejects.toThrow(
			new TypeError("a round that names a basis needs the reader of the store there, which decides it"),
		);
		expect((await harness.inspect(context)).tasks).toEqual([]);
	});

	it("asks the verifier about a report this revision does not hold, and records its verdict so the finding is decided", async () => {
		const store = new MemoryRecordStore({ payloads: reviewPayloads });
		const { first, carried, id } = await unjudged(store);
		const second = await round(store, { carried });

		expect(second.asked).toHaveLength(1);
		const [asked] = second.asked;
		expect(systemPromptOf(asked!)).toContain(
			`Claim c1 finding ${id}, reported at P1. An earlier round reported it, at an earlier head. Judge it against the present head.\n`,
		);
		expect(asked!.map(textOf).join("\n")).toContain(report.failureScenario);

		expect(second.claims).toHaveLength(1);
		expect(second.claims[0]).toMatchObject({ id, verification: { verdict: "confirmed" }, probed: [] });
		const carriedNames = carried.candidates[0]!.sightings.map(({ record, finding }) => ({
			record,
			finding: canonicalHash(finding),
		}));
		expect(second.claims[0]!.from).toEqual(carriedNames);
		expect(second.claims[0]!.cited.map(({ path }) => path)).toEqual(["src/a.ts", "src/caller.ts"]);
		expect(second.round.relied).toEqual(carried.relied);
		expect(carried.relied).toContain(carriedNames[0]!.record);
		expect(first.lens.map(({ id }) => id)).toContain(carriedNames[0]!.record);

		const answer = await answerOf(second.stored);
		expect(answer.candidates).toEqual([]);
		expect(answer.findings).toEqual([
			expect.objectContaining({ id, open: [], verified: [second.verification!.id], refuted: [] }),
		]);
	});

	it("exports no round when its findings changed after its records were made", async () => {
		const store = new MemoryRecordStore({ payloads: reviewPayloads });
		const { carried } = await unjudged(store);
		const changes = (by: number) => async (harness: Harness, revision: string) => {
			const root = await harness.root(context);
			await root.commit(async (tx) => {
				const document = await tx.doc(FindingsDocument, root.id);
				document.versions = { ...document.versions, [revision]: (document.versions[revision] ?? 0) + by };
			}, context);
		};

		expect((await round(store, { carried, meanwhile: changes(1) })).round).toBeUndefined();
		expect((await round(store, { carried, meanwhile: changes(0) })).round).toBeDefined();
	});

	it("records a refutation of a carried report, which closes the finding", async () => {
		const store = new MemoryRecordStore({ payloads: reviewPayloads });
		const { carried, id } = await unjudged(store);
		const second = await round(store, {
			carried,
			verifier: { [id]: { verdict: "refuted", evidence: [{ file: "src/a.ts", line: 1, role: "cause" }] } },
		});
		const answer = await answerOf(second.stored);
		expect(answer.candidates).toEqual([]);
		expect(answer.findings[0]).toMatchObject({ id, open: [], refuted: [second.verification!.id] });
	});

	it("asks once about a report this round makes again, shows both texts, and takes the stricter severity", async () => {
		const store = new MemoryRecordStore({ payloads: reviewPayloads });
		const { carried, id } = await unjudged(store);
		const again = { ...report, severity: "P2", failureScenario: "A caller that doubles a gets 4." };
		const second = await round(store, { carried, reports: [again] });

		expect(second.asked).toHaveLength(1);
		const [asked] = second.asked;
		expect(systemPromptOf(asked!)).toContain(
			`Claim c1 finding ${id}, reported at P1. An earlier round reported it too, at an earlier head. Judge it against the present head. The claim comes with 1 further text an earlier round gave it.`,
		);
		const shown = asked!.map(textOf).join("\n");
		expect(shown).toContain(again.failureScenario);
		expect(shown.split("Claim c1, as an earlier round reported it\n")[1]).toContain(report.failureScenario);

		expect(second.claims).toHaveLength(1);
		const fresh = second.lens.filter((each) => (each.payload as LensPayload).check !== null);
		expect(second.claims[0]!.from).toEqual(
			[
				...carried.candidates[0]!.sightings.map(({ record, finding }) => ({
					record,
					finding: canonicalHash(finding),
				})),
				...naming(fresh),
			].sort((left, right) => (left.record < right.record ? -1 : 1)),
		);
		expect((await answerOf(second.stored)).candidates).toEqual([]);
	});

	it("says nothing of an earlier report whose text is this round's own, and closes both", async () => {
		const store = new MemoryRecordStore({ payloads: reviewPayloads });
		const { carried, id } = await unjudged(store);
		const second = await round(store, { carried, reports: [report] });
		expect(second.asked).toHaveLength(1);
		expect(systemPromptOf(second.asked[0]!)).toContain(`Claim c1 finding ${id}, reported at P1\n`);
		expect(second.asked[0]!.map(textOf).join("\n")).not.toContain("as an earlier round reported it");
		expect(second.claims[0]!.from).toHaveLength(2);
		expect((await answerOf(second.stored)).candidates).toEqual([]);
	});

	it("asks nothing again under the same answer, and asks again under another", async () => {
		const store = new MemoryRecordStore({ payloads: reviewPayloads });
		const { carried } = await unjudged(store);
		const on = await host();
		expect((await round(store, { carried, on })).asked).toHaveLength(1);
		expect((await round(store, { carried, on })).asked).toHaveLength(0);
		// The verdict the first answer got is cleared before the verifier is asked, or a refutation could not replace it.
		const again = await round(store, {
			carried,
			answer: "b".repeat(64),
			on,
			verifier: {
				[carried.candidates[0]!.id]: {
					verdict: "refuted",
					evidence: [{ file: "src/a.ts", line: 1, role: "cause" }],
				},
			},
		});
		expect(again.asked).toHaveLength(1);
		expect(again.claims[0]!.verification.verdict).toBe("refuted");
	});

	it("asks again under another answer though no lens runs, so only the verifier's request can tell them apart", async () => {
		const store = new MemoryRecordStore({ payloads: reviewPayloads });
		const { carried } = await unjudged(store);
		const on = await host();
		const covered = { carried, on, correctness: false, routed: true };
		expect((await round(store, covered)).asked).toHaveLength(1);
		expect((await round(store, covered)).asked).toHaveLength(0);
		expect((await round(store, { ...covered, answer: "b".repeat(64) })).asked).toHaveLength(1);
	});

	// The model each candidate's verification was routed against.
	async function finders({ harness }: Awaited<ReturnType<typeof host>>): Promise<string[]> {
		const root = await harness.root(context);
		const index = await harness.snapshot(ReviewIndex, root.id, context);
		const tasks = Object.values(index!.reviews).flatMap(({ verification }) => verification?.task ?? []);
		const stored = await Promise.all(tasks.map((task) => harness.getTask(task as never, context)));
		return stored.flatMap((task) =>
			(task!.input as unknown as VerificationInput).candidates.map(({ finder }) => finder),
		);
	}

	it("routes a carried report against the model that wrote it, not the one its lens runs on now", async () => {
		const store = new MemoryRecordStore({ payloads: reviewPayloads });
		const { carried } = await unjudged(store);
		const on = await host();
		expect((await round(store, { carried, on, model: "other" })).asked).toHaveLength(1);
		expect(await finders(on)).toEqual([expect.stringMatching(/\/heavy$/)]);
		// A report this round makes again is routed against the model that made it now.
		const again = await host();
		await round(store, { carried, on: again, model: "other", reports: [report] });
		expect(await finders(again)).toEqual([expect.stringMatching(/\/other$/)]);
	});

	it("judges a carried report whose lens is not one of the round's", async () => {
		const store = new MemoryRecordStore({ payloads: reviewPayloads });
		const { carried, id } = await unjudged(store);
		const on = await host();
		const second = await round(store, { carried, on, correctness: false, contracts: [], routed: true });
		expect(second.asked).toHaveLength(1);
		expect(second.claims).toMatchObject([{ id, verification: { verdict: "confirmed" } }]);
		expect(await finders(on)).toEqual([expect.stringMatching(/\/heavy$/)]);
	});

	it("judges a carried report in a round that runs no lens", async () => {
		const store = new MemoryRecordStore({ payloads: reviewPayloads });
		const { carried, id } = await unjudged(store);
		const second = await round(store, { carried, correctness: false, routed: true });
		expect(second.asked).toHaveLength(1);
		expect(second.claims).toMatchObject([{ id, verification: { verdict: "confirmed" } }]);
	});

	it("asks about a carried report this host's own dismissal would hide", async () => {
		const store = new MemoryRecordStore({ payloads: reviewPayloads });
		const on = await host();
		const first = await round(store, { reports: [report], verifier: false, on });
		const carried = await carry(first.stored);
		await recordDismissal({
			harness: on.harness,
			repoRoot: repo,
			revision: first.changeset.revision,
			id: carried.candidates[0]!.id,
			dismissal: { by: "a@example.com", reason: "Known.", at: "2026-12-25T00:00:00.000Z", kind: "wont-fix" },
		});
		push();
		expect((await round(store, { carried, on })).asked).toHaveLength(1);
	});

	it("asks nothing about a finding this host dismissed, once nothing is carried", async () => {
		const store = new MemoryRecordStore({ payloads: reviewPayloads });
		const on = await host();
		const first = await round(store, { reports: [report], verifier: false, on });
		await recordDismissal({
			harness: on.harness,
			repoRoot: repo,
			revision: first.changeset.revision,
			id: sightingsOf(first.lens[0]!)[0]!.properties.id,
			dismissal: { by: "a@example.com", reason: "Known.", at: "2026-12-25T00:00:00.000Z", kind: "wont-fix" },
		});
		push();
		expect((await round(store, { reports: [report], on })).asked).toHaveLength(0);
	});

	it("judges one lens's earlier report beside another lens's report of the same finding now", async () => {
		const store = new MemoryRecordStore({ payloads: reviewPayloads });
		const { carried, id } = await unjudged(store);
		const now = { ...report, rule: "changed-return", failureScenario: "A caller that doubles a gets 4." };
		const second = await round(store, { carried, contracts: [now] });
		expect(second.asked).toHaveLength(1);
		expect(second.claims).toHaveLength(2);
		const earlier = second.claims.find((claim) => claim.id === id)!;
		expect(earlier.from).toEqual(naming(carriedLens(carried)));
		expect((await answerOf(second.stored)).candidates).toEqual([]);
	});

	it("fails closed on a carried report no model can judge", async () => {
		const store = new MemoryRecordStore({ payloads: reviewPayloads });
		const { carried } = await unjudged(store);
		// Its lens is not one of the round's and no verifier is configured, so nothing names a route.
		const second = await round(store, { carried, correctness: false, contracts: [], verifier: false });
		expect(second.asked).toHaveLength(0);
		expect(second.claims).toEqual([]);
		expect((await answerOf(second.stored)).candidates).toHaveLength(1);
	});

	it("exports the round of a refused verifier, though refusing it cleared what an earlier review of the revision judged", async () => {
		const store = new MemoryRecordStore({ payloads: reviewPayloads });
		const { carried } = await unjudged(store);
		const on = await host();
		expect((await round(store, { carried, reports: [report], on })).claims.length).toBeGreaterThan(0);

		const refused = await round(store, { carried, reports: [report], on, verifier: false, refused: true });

		expect(refused.asked).toHaveLength(0);
		expect(refused.round).toBeDefined();
		expect(refused.claims).toEqual([]);
	});

	it("keeps no carried verdict, and names no record relied on, for a review that carries nothing", async () => {
		const store = new MemoryRecordStore({ payloads: reviewPayloads });
		const on = await host();
		const { round: exported } = await round(store, { reports: [report], on });
		expect(exported.relied).toEqual([]);
		const root = await on.harness.root(context);
		expect(await on.harness.snapshot(CarriedVerdictsDocument, root.id, context)).toEqual({ revisions: {} });
	});

	describe("a quick report the escalated run settles this time", () => {
		const reworded = { ...report, failureScenario: "A caller that doubles a gets 4." };
		// A quick run whose P1 the careful run neither restated nor refuted, so the quick report stands, unjudged.
		async function left(store: MemoryRecordStore) {
			const escalates = [...repliesOf([report]), ...repliesOf([])];
			const first = await round(store, { escalates, verifier: false });
			push();
			const carried = await carry(first.stored);
			expect(carried.candidates).toHaveLength(1);
			const [{ id, sightings }] = carried.candidates as [CarriedInput["candidates"][number]];
			expect(sightings.map(({ finding }) => (finding as StoredFinding).properties.source.version)).toEqual([
				expect.stringMatching(/@quick$/),
			]);
			const from = sightings.map(({ record, finding }) => ({ record, finding: canonicalHash(finding) }));
			return { carried, id, from };
		}

		it("is judged as an earlier report, though this round's quick run made it too, when the careful run restates it", async () => {
			const store = new MemoryRecordStore({ payloads: reviewPayloads });
			const { carried, id, from } = await left(store);
			const second = await round(store, {
				carried,
				escalates: [...repliesOf([reworded]), ...repliesOf([reworded])],
			});
			expect(second.asked).toHaveLength(1);
			const byLevel = new Map(second.claims.map((claim) => [claim.source.version!.split("@")[1], claim]));
			expect([...byLevel.keys()].sort()).toEqual(["careful", "quick"]);
			// It names the text the verifier was shown, never this round's quick text, which no verifier read.
			expect(byLevel.get("quick")).toMatchObject({ id, from, verification: { verdict: "confirmed" } });
			expect((await answerOf(second.stored)).candidates).toEqual([]);
		});

		it("is judged as an earlier report when the careful run refutes this round's", async () => {
			const store = new MemoryRecordStore({ payloads: reviewPayloads });
			const { carried, id, from } = await left(store);
			const second = await round(store, {
				carried,
				escalates: [...repliesOf([reworded]), ...repliesOf([{ ...report, refuted: id } as typeof report])],
			});
			expect(second.asked).toHaveLength(1);
			expect(second.claims).toMatchObject([{ id, from, verification: { verdict: "confirmed" } }]);
			expect((await answerOf(second.stored)).candidates).toEqual([]);
		});
	});

	it("lowers a claim from the strictest severity any of its reports has", async () => {
		const store = new MemoryRecordStore({ payloads: reviewPayloads });
		const { carried, id } = await unjudged(store);
		const second = await round(store, {
			carried,
			reports: [{ ...report, severity: "P2" }],
			verifier: {
				[id]: {
					verdict: "confirmed",
					evidence: [{ file: "src/a.ts", line: 1, role: "context" }],
					lower: { severity: "P2", reason: "Nobody reads a yet." },
				},
			},
		});
		expect(second.claims).toMatchObject([
			{ id, verification: { choice: "lowered", lowered: { from: "P1", to: "P2" } } },
		]);
	});

	it("never lowers an earlier report of an injection attempt", async () => {
		const store = new MemoryRecordStore({ payloads: reviewPayloads });
		const attempt = { ...report, rule: "melian/injection-attempt" };
		const first = await round(store, { reports: [attempt], verifier: false });
		push();
		const carried = await carry(first.stored);
		const { id } = carried.candidates[0]!;
		const second = await round(store, {
			carried,
			verifier: {
				[id]: {
					verdict: "confirmed",
					evidence: [{ file: "src/a.ts", line: 1, role: "context" }],
					lower: { severity: "P2", reason: "Harmless." },
				},
			},
		});
		expect(second.claims).toMatchObject([{ id, verification: { choice: "refused" } }]);
	});

	it("shows no dismissed finding an earlier report may restate, so this host's dismissal does not pass to it", async () => {
		const store = new MemoryRecordStore({ payloads: reviewPayloads });
		commit(repo, { "src/a.ts": lines("export const a = 2;", "export const b = 2;") });
		const first = await round(store, { reports: [report], verifier: false });
		const on = await host();
		// The same rule over both lines, so its snippet, and its ID, differ from the earlier report's.
		const wider = { ...report, endLine: 2 };
		const local = await round(new MemoryRecordStore({ payloads: reviewPayloads }), { reports: [wider], on });
		const dismissed = sightingsOf(local.lens[0]!)[0]!.properties.id;
		await recordDismissal({
			harness: on.harness,
			repoRoot: repo,
			revision: local.changeset.revision,
			id: dismissed,
			dismissal: { by: "a@example.com", reason: "Known.", at: "2026-12-25T00:00:00.000Z", kind: "wont-fix" },
		});
		push();
		const carried = await carry(first.stored);
		expect(carried.candidates[0]!.id).not.toBe(dismissed);
		// Without the earlier report, the verifier is shown the dismissed finding and asked whether this restates it.
		const fresh = await round(new MemoryRecordStore({ payloads: reviewPayloads }), { reports: [report], on });
		expect(systemPromptOf(fresh.asked[0]!)).toContain(`Dismissed d1 finding ${dismissed}`);
		push();
		const second = await round(store, { carried, reports: [report], on });
		expect(second.asked).toHaveLength(1);
		expect(systemPromptOf(second.asked[0]!)).not.toContain(`Dismissed d1 finding ${dismissed}`);
	});

	it("refuses a carried report none of the records given holds", async () => {
		const store = new MemoryRecordStore({ payloads: reviewPayloads });
		const { carried } = await unjudged(store);
		await expect(round(store, { carried: { ...carried, records: [] } })).rejects.toThrow(
			/the answer carries a report of lens record [0-9a-f]{64} that no record given holds/,
		);
	});
});

// Issue #895, on a real repository: whether a fix worked is asked of a verifier, and the lens reads the file again.
describe("a finding whose problem may be gone", { timeout: 60_000 }, () => {
	// A round whose verifier says the problem is there, then the push that may fix it.
	async function confirmed(files: Record<string, string>) {
		const store = new MemoryRecordStore({ payloads: reviewPayloads });
		const first = await round(store, { reports: [report] });
		const judged = await answerOf(first.stored);
		expect(judged.findings).toMatchObject([{ verified: [first.verification!.id], candidate: false }]);
		const earlier = first.claims[0]!.verification.reason;
		commit(repo, files);
		return { store, first, earlier, id: judged.findings[0]!.id, carried: await carry(first.stored) };
	}
	const gone = (id: string, file: string): VerifierScript => ({
		[id]: { verdict: "refuted", evidence: [{ file, line: 1, role: "cause" }] },
	});

	it("shows the verifier the change and its own earlier answer, and names that answer in the claim", async () => {
		const { store, first, earlier, id, carried } = await confirmed({
			"src/a.ts": lines("export const a = 1; // fixed"),
		});
		expect(carried.candidates).toMatchObject([{ id, answers: [first.verification!.id] }]);
		const second = await round(store, { carried, reads: "src/a.ts", verifier: gone(id, "src/a.ts") });

		const shown = second.asked[0]!.map(textOf).join("\n");
		expect(shown).toContain("+export const a = 1; // fixed");
		expect(shown).toContain(`as a verifier answered it at ${first.changeset.revision.head}`);
		expect(shown).toContain(earlier);
		expect(second.claims[0]).toMatchObject({
			doubts: [first.verification!.id],
			verification: { verdict: "refuted" },
		});
	});

	it("stays open on that answer while the lens has not read the file again", async () => {
		const { store, first, id, carried } = await confirmed({ "src/a.ts": lines("export const a = 1; // fixed") });
		const second = await round(store, { carried, verifier: gone(id, "src/a.ts") });
		expect((await answerOf(second.stored)).findings).toMatchObject([
			{ id, open: first.claims[0]!.from, candidate: false },
		]);
	});

	it("closes when the fix is in a file the finding does not cite, once the verifier names it", async () => {
		const { store, id, carried } = await confirmed({ "src/guard.ts": lines("export const guard = true;") });
		const second = await round(store, { carried, verifier: gone(id, "src/guard.ts") });

		expect(second.asked[0]!.map(textOf).join("\n")).toMatch(
			/Other files changed since [0-9a-f]{40}:\n"src\/guard.ts"/,
		);
		expect(second.claims[0]!.cited.map(({ path }) => path)).toEqual(["src/a.ts", "src/caller.ts", "src/guard.ts"]);
		expect((await answerOf(second.stored)).findings).toMatchObject([
			{ id, open: [], verified: [], refuted: [second.verification!.id], candidate: false },
		]);
	});

	it("takes it whatever attributes the fix commits, which could make git refuse the diff", async () => {
		const { store, id, carried } = await confirmed({
			".gitattributes": "* whitespace=indent-with-non-tab,tab-in-indent\n",
			"src/guard.ts": lines("export const guard = true;"),
		});
		const second = await round(store, { carried, verifier: gone(id, "src/guard.ts") });
		expect((await answerOf(second.stored)).findings).toMatchObject([
			{ id, refuted: [second.verification!.id], candidate: false },
		]);
	});

	it("takes no such answer that names only unchanged lines, so the finding still counts", async () => {
		const { store, first, id, carried } = await confirmed({ "src/guard.ts": lines("export const guard = true;") });
		await expect(round(store, { carried, verifier: gone(id, "src/a.ts") })).rejects.toMatchObject({
			code: "verifierFailed",
		});
		const { stored } = { stored: await store.list(first.changeset.id) };
		expect((await answerOf(stored)).findings).toMatchObject([
			{ id, verified: [first.verification!.id], refuted: [], candidate: true },
		]);
	});

	// Each answer names `src/caller.ts`, whose line the finding cites and no push here changes.
	const body = ["export const b = 2;", "export const c = 3;", "export const d = 4;", "export const e = 5;"];
	const bad = "export const a = 1;";
	it.each<{ name: string; push: () => void; taken: boolean }>([
		{
			name: "takes that answer on an unchanged line once a line the finding cites is deleted",
			push: () => void commit(repo, { "src/a.ts": lines(...body) }),
			taken: true,
		},
		{
			name: "takes it once the finding's file is deleted",
			push: () => {
				gitIn(repo, "rm", "--quiet", "src/a.ts");
				commit(repo, {});
			},
			taken: true,
		},
		{
			name: "takes it once the file moved without the line",
			push: () => {
				gitIn(repo, "mv", "src/a.ts", "src/v.ts");
				commit(repo, { "src/v.ts": lines(...body) });
			},
			taken: true,
		},
		{
			name: "refuses it when only another line of the file changed",
			push: () => void commit(repo, { "src/a.ts": lines(bad, ...body.slice(0, 3), "export const e = 6;") }),
			taken: false,
		},
		{
			name: "refuses it when the file only moved",
			push: () => {
				gitIn(repo, "mv", "src/a.ts", "src/v.ts");
				commit(repo, {});
			},
			taken: false,
		},
		{
			// The copy leaves git unable to say where a file went, and the stub leaves one at its old path.
			name: "refuses it when the line moved behind a stub, beside a copied file",
			push: () => {
				const copied = lines(...Array.from({ length: 9 }, (_, index) => `export const n${index} = ${index};`));
				commit(repo, { "src/v.ts": lines(bad, ...body), "src/a.ts": "// moved\n" });
				commit(repo, { "src/many.ts": `${copied}// 2\n`, "src/copy.ts": copied });
			},
			taken: false,
		},
	])("$name", async ({ push: change, taken }) => {
		const many = Array.from({ length: 9 }, (_, index) => `export const n${index} = ${index};`);
		commit(repo, { "src/a.ts": lines(bad, ...body), "src/many.ts": lines(...many) });
		const { store, first, id } = await confirmed({});
		change();
		const carried = await carry(first.stored);
		const next = round(store, { carried, verifier: gone(id, "src/caller.ts") });
		if (taken) expect((await next).claims).toMatchObject([{ id, verification: { verdict: "refuted" } }]);
		else await expect(next).rejects.toMatchObject({ code: "verifierFailed" });
		// The reader holds the stored answer to the same rule: a verifier is owed the question until one counts.
		const { findings } = await answerOf(await store.list(first.changeset.id));
		expect(findings.find((each) => each.id === id)!.candidate).toBe(!taken);
	});

	it("refuses that answer when the cited line had gone before a verifier said the problem was there", async () => {
		commit(repo, { "src/a.ts": lines(bad, ...body) });
		const store = new MemoryRecordStore({ payloads: reviewPayloads });
		const first = await round(store, { reports: [report], verifier: false });
		commit(repo, { "src/a.ts": lines(...body) });
		const second = await round(store, { carried: await carry(first.stored) });
		expect(second.claims).toMatchObject([{ verification: { verdict: "confirmed" } }]);
		commit(repo, { "src/other.ts": "o\n" });
		const carried = await carry(second.stored);
		await expect(
			round(store, { carried, verifier: gone(carried.candidates[0]!.id, "src/caller.ts") }),
		).rejects.toMatchObject({ code: "verifierFailed" });
	});

	it.each([
		["a new line", { "src/guard.ts": lines("export const guard = true;") }, "src/guard.ts"],
		["a deleted one", { "src/a.ts": "" }, "src/caller.ts"],
	])("reads %s only within the read's deadline, past which the answer counts for nothing", async (_, files, file) => {
		const { store, first, id, carried } = await confirmed(files);
		await round(store, { carried, verifier: gone(id, file) });
		const stored = await store.list(first.changeset.id);
		// Git gets what is left of the deadline, which here it may outrun.
		const { between } = ChangedLines;
		const compare = vi
			.spyOn(ChangedLines, "between")
			.mockImplementation((root, { deadlineMs: _, ...sides }) => between.call(ChangedLines, root, sides));
		const trees = vi.spyOn(TreePairs, "ofPaths");
		const asked = async (elapsed: number) => {
			compare.mockClear();
			trees.mockClear();
			const times = [0];
			const { findings } = await answerOf(stored, { clock: () => times.shift() ?? elapsed });
			return findings.find((each) => each.id === id)!.candidate;
		};
		try {
			expect(await asked(59_999)).toBe(false);
			expect(compare.mock.calls.map(([, { deadlineMs }]) => deadlineMs)).toContain(1);
			// The trees earlier runs read are looked up within what is left too.
			expect(trees.mock.calls.map(([, , , , left]) => left)).toContain(1);
			expect(await asked(60_000)).toBe(true);
			expect(compare).not.toHaveBeenCalled();
			expect(trees.mock.calls.filter(([, , , , left]) => left !== undefined)).toEqual([]);
		} finally {
			compare.mockRestore();
			trees.mockRestore();
		}
	});

	it("reads a claim whose report, or whose earlier answer, the store does not hold", async () => {
		const { store, first, id, carried } = await confirmed({ "src/guard.ts": lines("export const guard = true;") });
		await round(store, { carried, verifier: gone(id, "src/guard.ts") });
		const stored = await store.list(first.changeset.id);
		const without = (lost: string) => answerOf(stored.filter((each) => SharedRecord.parseEnvelope(each).id !== lost));
		expect((await without(first.claims[0]!.from[0]!.record)).findings).toEqual([]);
		const unanswered = await without(first.verification!.id);
		expect(unanswered.rows.map(({ reasons }) => reasons.includes("missingRecord"))).not.toContain(false);
	});

	it("reads a claim that names a report its record does not hold", async () => {
		const store = new MemoryRecordStore({ payloads: reviewPayloads });
		const { stored, verification } = await round(store, { reports: [report] });
		const claims = (verification!.payload as VerificationPayloadV6).claims.map((claim) => ({
			...claim,
			from: claim.from!.map((pair) => ({ ...pair, finding: "0".repeat(64) })),
		}));
		const payload = { ...(verification!.payload as object), claims };
		const strange = SharedRecord.parse({ ...verification!.toJSON(), payload }, reviewPayloads);
		const { findings } = await answerOf([...stored, strange as unknown as RecordEnvelope]);
		expect(findings).toMatchObject([{ verified: [verification!.id] }]);
	});

	it("counts the deadline from when the read began, whatever the clock said then", async () => {
		const { store, first, id, carried } = await confirmed({ "src/guard.ts": lines("export const guard = true;") });
		await round(store, { carried, verifier: gone(id, "src/guard.ts") });
		const { findings } = await answerOf(await store.list(first.changeset.id), { clock: () => 40_000 });
		expect(findings.find((each) => each.id === id)!.candidate).toBe(false);
	});

	it("takes an answer that names a new line beside an old one", async () => {
		const { store, first, id, carried } = await confirmed({ "src/guard.ts": lines("export const guard = true;") });
		await round(store, {
			carried,
			verifier: {
				[id]: {
					verdict: "refuted",
					evidence: [
						{ file: "src/caller.ts", line: 1, role: "cause" },
						{ file: "src/guard.ts", line: 1, role: "cause" },
					],
				},
			},
		});
		const { findings } = await answerOf(await store.list(first.changeset.id));
		expect(findings.find((each) => each.id === id)!.candidate).toBe(false);
	});

	it("looks for a commit the clone lacks only within the deadline", async () => {
		gitIn(repo, "config", "maintenance.auto", "false");
		const { store, id, first } = await confirmed({});
		gitIn(repo, "reset", "--quiet", "--soft", "main");
		commit(repo, { "src/a.ts": "export const a = 3;\n" });
		gitIn(repo, "reflog", "expire", "--expire=now", "--all");
		gitIn(repo, "gc", "--quiet", "--prune=now");
		await round(store, { carried: await carry(first.stored), verifier: gone(id, "src/caller.ts") });
		const stored = await store.list(first.changeset.id);
		const asked = async (elapsed: number) => {
			const times = [0];
			const { findings } = await answerOf(stored, { clock: () => times.shift() ?? elapsed });
			return findings.find((each) => each.id === id)!.candidate;
		};
		expect([await asked(30_000), await asked(60_000)]).toEqual([false, true]);
		// A stand-in for git, first on PATH, that is slow to look a commit up, as a partial clone's can be.
		const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
		const bin = mkdtempSync(join(tmpdir(), "melian-git-"));
		const log = join(bin, "log");
		const slow = `#!/bin/sh\ncase " $* " in *" cat-file -e "*) echo asked >> '${log}'; sleep 3 ;; esac\nexec '${real}' "$@"\n`;
		writeFileSync(join(bin, "git"), slow, { mode: 0o755 });
		try {
			vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
			expect(await asked(60_000)).toBe(true);
			expect(existsSync(log)).toBe(false);
			expect(await asked(59_500)).toBe(true);
			expect(existsSync(log)).toBe(true);
		} finally {
			rmSync(bin, { recursive: true });
		}
	});

	it("reads a revision git no longer holds as unknown, and fails when git itself cannot answer", async () => {
		const { store, first } = await confirmed({ "src/a.ts": lines("export const a = 3;") });
		const stored = await store.list(first.changeset.id);
		const { ofPaths } = TreePairs;
		const failing = (code: "gitFailed" | "gitUnavailable") =>
			vi
				.spyOn(TreePairs, "ofPaths")
				.mockImplementation((root, base, head, paths) =>
					head === first.changeset.revision.head
						? Promise.reject(new ChangesetError(code, code))
						: ofPaths.call(TreePairs, root, base, head, paths),
				);
		try {
			failing("gitFailed");
			expect((await answerOf(stored)).findings).toHaveLength(1);
			failing("gitUnavailable");
			await expect(answerOf(stored)).rejects.toMatchObject({ code: "gitUnavailable" });
		} finally {
			vi.restoreAllMocks();
		}
	});

	// A record written with no revision can be named beside one that has it. Nothing in it can be compared, so it is passed over.
	it("compares no lines of a report whose record names no revision", async () => {
		const { store, first, id, carried } = await confirmed({ "src/guard.ts": lines("export const guard = true;") });
		const second = await round(store, { carried, verifier: gone(id, "src/guard.ts") });
		const { revision: _, ...undated } = first.lens[0]!.toJSON();
		const bare = SharedRecord.parse(undated, reviewPayloads);
		const stated = second.verification!.toJSON();
		const claims = (stated.payload as { claims: { from: { record: string; finding: string }[] }[] }).claims;
		const from = [...claims[0]!.from, { record: bare.id, finding: claims[0]!.from[0]!.finding }];
		const naming = SharedRecord.parse(
			{
				...stated,
				payload: {
					...(stated.payload as object),
					claims: [{ ...claims[0]!, from: from.sort((a, b) => (a.record < b.record ? -1 : 1)) }],
				} as never,
			},
			reviewPayloads,
		);
		const { findings } = await answerOf([...second.stored, bare.toJSON(), naming.toJSON()]);
		expect(findings.find((each) => each.id === id)).toMatchObject({ refuted: [second.verification!.id] });
	});

	// A force push can take the commit of the earlier answer from the clone, so nothing can be compared with it.
	it.each([
		["takes", "changed", { "src/a.ts": "export const a = 3;\n" }, true],
		["refuses", "is as it was", { "src/other.ts": "o\n" }, false],
	] as const)("%s that answer when the clone lacks the commit and the file %s", async (_, __, files, taken) => {
		gitIn(repo, "config", "maintenance.auto", "false");
		const { store, id, first } = await confirmed({});
		gitIn(repo, "reset", "--quiet", "--soft", "main");
		commit(repo, files);
		gitIn(repo, "reflog", "expire", "--expire=now", "--all");
		gitIn(repo, "gc", "--quiet", "--prune=now");
		expect(() => gitIn(repo, "cat-file", "-e", first.changeset.revision.head)).toThrow();
		const heard: string[] = [];
		const next = round(store, { carried: await carry(first.stored), verifier: gone(id, "src/caller.ts"), heard });
		if (taken) expect((await next).claims).toMatchObject([{ id, verification: { verdict: "refuted" } }]);
		else await expect(next).rejects.toMatchObject({ code: "verifierFailed" });
		// It is told why, and not to look for new lines, which git cannot show here.
		expect(heard.join("\n").includes("git cannot say which lines are new since: answer")).toBe(!taken);
		const { findings } = await answerOf(await store.list(first.changeset.id));
		expect(findings.find((each) => each.id === id)!.candidate).toBe(!taken);
	});

	it("takes no answer that names a line new since one earlier answer and not since the other, whichever that is", async () => {
		// This file is there at the first answer, gone at the second and back at the end, so it is new since the second alone.
		const back = { "src/back.ts": lines("export const back = true;") };
		commit(repo, back);
		const { store, first, id } = await confirmed({ "src/guard.ts": lines("export const guard = true;") });
		gitIn(repo, "rm", "--quiet", "src/back.ts");
		commit(repo, {});
		const carried = await carry(first.stored);
		const still: VerifierScript = {
			[id]: { verdict: "confirmed", evidence: [{ file: "src/a.ts", line: 1, role: "cause" }] },
		};
		const second = await round(store, { carried, verifier: still });
		commit(repo, back);
		const both = await carry(second.stored);
		const { answers } = both.candidates[0]!;
		expect([...answers].sort()).toEqual([first.verification!.id, second.verification!.id].sort());
		const refusing = async (file: string) => {
			const heard: string[] = [];
			const next = round(store, { carried: both, verifier: gone(id, file), heard });
			await expect(next).rejects.toMatchObject({ code: "verifierFailed" });
			expect(heard.join("\n")).toContain("name the new lines at the head that fix it");
		};
		await refusing("src/guard.ts");
		await refusing("src/back.ts");
		commit(repo, { "src/guard.ts": lines("export const guard = 1;") });
		const fixed = await round(store, {
			carried: await carry(await store.list(first.changeset.id)),
			verifier: gone(id, "src/guard.ts"),
		});
		expect(fixed.claims).toMatchObject([{ id, verification: { verdict: "refuted" } }]);
	});

	it("is shown what changed since the report when no verifier answered it then", async () => {
		const store = new MemoryRecordStore({ payloads: reviewPayloads });
		const first = await round(store, { reports: [report], verifier: false });
		commit(repo, { "src/a.ts": lines("export const a = 2; // fixed") });
		const second = await round(store, { carried: await carry(first.stored) });
		expect(second.asked[0]!.map(textOf).join("\n")).toContain(
			`Since ${first.changeset.revision.head}, in the files the claim cites:\ndiff --git a/src/a.ts`,
		);
	});

	it("takes a second word that it is still there, whatever lines it names, and names no answer of a new claim", async () => {
		const { store, first, id, carried } = await confirmed({ "src/guard.ts": lines("export const guard = true;") });
		expect(first.claims[0]).not.toHaveProperty("doubts");
		const still: VerifierScript = {
			[id]: { verdict: "confirmed", evidence: [{ file: "src/a.ts", line: 1, role: "cause" }] },
		};
		const second = await round(store, { carried, verifier: still });
		expect(second.claims).toMatchObject([
			{ verification: { verdict: "confirmed" }, doubts: [first.verification!.id] },
		]);
	});

	it("takes a refutation once one of the lines it names is new, whatever else it names", async () => {
		const { store, id, carried } = await confirmed({ "src/guard.ts": lines("export const guard = true;") });
		const evidence = ["src/a.ts", "src/guard.ts"].map((file) => ({ file, line: 1, role: "cause" as const }));
		const second = await round(store, { carried, verifier: { [id]: { verdict: "refuted", evidence } } });
		expect(second.claims).toMatchObject([{ verification: { verdict: "refuted" } }]);
	});

	it("shows a report nothing changed since alone, and a round's own report alone", async () => {
		const store = new MemoryRecordStore({ payloads: reviewPayloads });
		const first = await round(store, { reports: [report] });
		const own = first.asked[0]!.map(textOf).at(-1)!;
		expect(own.match(/^Claim c1.*$/gm)).toEqual(["Claim c1"]);
		expect(own.endsWith(">")).toBe(true);
		const other = new MemoryRecordStore({ payloads: reviewPayloads });
		const unasked = await round(other, { reports: [report], verifier: false });
		const again = (await round(other, { carried: await carry(unasked.stored) })).asked[0]!.map(textOf).at(-1)!;
		expect(again.match(/^Claim c1.*$/gm)).toEqual(["Claim c1"]);
		expect(again.endsWith(">")).toBe(true);
	});

	it("ends undecided, naming its lenses, when git cannot say what changed", async () => {
		const { store, carried } = await confirmed({ "src/guard.ts": lines("export const guard = true;") });
		const ofPaths = TreePairs.ofPaths.bind(TreePairs);
		vi.spyOn(TreePairs, "ofPaths").mockImplementation((...args) =>
			(new Error().stack ?? "").includes("withChangesSince")
				? Promise.reject(new ChangesetError("gitUnavailable", "no git"))
				: ofPaths(...args),
		);
		await expect(round(store, { carried })).rejects.toMatchObject({
			code: "adjudicationFailed",
			message: expect.stringContaining("git could not read what changed since an earlier round: no git"),
			lenses: ["correctness"],
		});
	});

	it("rests on every file an earlier answer did, so a fix in one of them counts", async () => {
		const { store, id, carried } = await confirmed({ "src/other.ts": lines("export const other = 1;") });
		const still: VerifierScript = {
			[id]: { verdict: "confirmed", evidence: [{ file: "src/other.ts", line: 1, role: "cause" }] },
		};
		const second = await round(store, { carried, verifier: still });
		expect(second.claims[0]!.cited.map(({ path }) => path)).toContain("src/other.ts");
		commit(repo, { "src/other.ts": lines("export const other = 2;"), "src/a.ts": lines("export const a = 3;") });
		const third = await round(store, { carried: await carry(second.stored), verifier: gone(id, "src/a.ts") });
		expect(third.claims[0]!.cited.map(({ path }) => path)).toEqual(["src/a.ts", "src/caller.ts", "src/other.ts"]);
	});

	it.each([
		{ name: "a changed line only as context", at: { role: "context" as const } },
		{ name: "a line of the base", at: { role: "cause" as const, revision: "base" as const } },
	])("takes no such answer that names $name", async ({ at }) => {
		const { store, id, carried } = await confirmed({ "src/kept.ts": lines("export const kept = 2;") });
		const evidence = [{ file: "src/kept.ts", line: 1, ...at }];
		await expect(
			round(store, { carried, verifier: { [id]: { verdict: "refuted", evidence } } }),
		).rejects.toMatchObject({ code: "verifierFailed" });
	});

	it("counts again at the new revision when the verifier says it is still there", async () => {
		const { store, id, carried } = await confirmed({ "src/a.ts": lines("export const a = 2; // still doubled") });
		const second = await round(store, { carried });
		const answer = await answerOf(second.stored);
		expect(answer.findings).toMatchObject([
			{ id, open: [], verified: [second.verification!.id], refuted: [], candidate: false },
		]);
		expect(answer.settled).toMatchObject([{ state: "verified" }]);
	});
});

describe("one verdict on a defect two lenses reported (issue 792)", { timeout: 60_000 }, () => {
	// The contracts lens cites the changed file alone, and the correctness lens its caller too.
	const other = { ...report, rule: "changed-return", evidence: [report.evidence[0]!] };

	it("closes each lens's report, though the verdict's files are wider than one report's", async () => {
		const store = new MemoryRecordStore({ payloads: reviewPayloads });
		const { claims, verification, stored } = await round(store, { reports: [report], contracts: [other] });
		expect(claims.map(({ cited }) => cited.map(({ path }) => path))).toEqual([
			["src/a.ts", "src/caller.ts"],
			["src/a.ts", "src/caller.ts"],
		]);
		const { findings, candidates } = await answerOf(stored);
		expect(candidates).toEqual([]);
		expect(findings.map(({ open, verified }) => ({ open, verified }))).toEqual([
			{ open: [], verified: [verification!.id] },
			{ open: [], verified: [verification!.id] },
		]);
	});

	it.each([
		["both reports are an earlier round's", {}],
		["the wider report is this round's", { reports: [report] }],
	])("reopens a carried report once a file its verdict rests on changes, when %s", async (_, now) => {
		const store = new MemoryRecordStore({ payloads: reviewPayloads });
		const first = await round(store, {
			reports: Object.keys(now).length === 0 ? [report] : [],
			contracts: [other],
			verifier: false,
		});
		push();
		const carried = await carry(first.stored);
		const { claims, stored } = await round(store, { carried, contracts: [], ...now });
		expect(claims.map(({ cited }) => cited.map(({ path }) => path))).toEqual([
			["src/a.ts", "src/caller.ts"],
			["src/a.ts", "src/caller.ts"],
		]);
		expect((await answerOf(stored)).candidates).toEqual([]);
		commit(repo, { "src/caller.ts": lines("export const reads = 'b';") });
		const { candidates } = await answerOf(stored);
		expect(candidates.map(({ sightings }) => (sightings[0]!.finding as StoredFinding).ruleId).sort()).toEqual(
			[report.rule, other.rule].sort(),
		);
	});

	it("rests each verdict on the files of every report asked about beside it, this round's own and an earlier one's, in path order", async () => {
		const store = new MemoryRecordStore({ payloads: reviewPayloads });
		const first = await round(store, { reports: [report], verifier: false });
		push();
		const carried = await carry(first.stored);
		const [cause] = report.evidence;
		const again = { ...report, evidence: [cause!, { file: "src/other.ts", line: 1, role: "context" }] };
		const second = await round(store, { carried, reports: [again], contracts: [other] });

		expect(second.claims.map(({ cited }) => cited.map(({ path }) => path))).toEqual([
			["src/a.ts", "src/caller.ts", "src/other.ts"],
			["src/a.ts", "src/caller.ts", "src/other.ts"],
		]);
	});

	it("rests a verdict on nothing a lens this round no longer runs reported at the head", async () => {
		const store = new MemoryRecordStore({ payloads: reviewPayloads });
		const on = await host();
		const narrow = { ...report, evidence: other.evidence };
		await round(store, { on, reports: [narrow], contracts: [{ ...other, evidence: report.evidence }] });
		const second = await round(store, {
			on,
			reports: [narrow],
			carried: { candidates: [], records: [], relied: [] },
		});

		expect(second.claims.map(({ cited }) => cited.map(({ path }) => path))).toEqual([["src/a.ts"]]);
	});

	it("merges what it rests a verdict on under the round's own policy", async () => {
		const store = new MemoryRecordStore({ payloads: reviewPayloads });
		const carried = { candidates: [], records: [], relied: [] };
		gitIn(repo, "checkout", "--quiet", "main");
		commit(repo, {
			"melian.yaml": `ruleAliases:\n  ${report.rule}: { rules: [${other.rule}], distinct: true }\n`,
		});
		const policy = gitIn(repo, "rev-parse", "HEAD").trim();
		gitIn(repo, "checkout", "--quiet", "feature");

		const { claims } = await round(store, { carried, policy, reports: [report], contracts: [other] });

		expect(claims.map(({ cited }) => cited.map(({ path }) => path)).sort()).toEqual([
			["src/a.ts"],
			["src/a.ts", "src/caller.ts"],
		]);
	});

	it("counts another check's report as this round's own, and never as an earlier round's", async () => {
		const store = new MemoryRecordStore({ payloads: reviewPayloads });
		const first = await round(store, { reports: [report], verifier: false });
		push();
		const carried = await carry(first.stored);
		const on = await host();
		const { revision } = await Changeset.resolve(repo, "main...feature");
		const guarded = Finding.create({
			rule: "no-doubling",
			message: "a doubled",
			file: "src/a.ts",
			startLine: 1,
			snippet: "export const a = 2;",
			occurrence: 0,
			severity: "P2",
			cause: "introduced",
			explanation: { what: "a doubled.", whyHere: "The change doubles it.", whatToDo: "Restore 1." },
			source: { check: "guardrails" },
		});
		const root = await on.harness.root(context);
		await root.commit(
			(tx) => replaceCheckFindings(tx, root.id, "guardrails", Revision.key(revision), [guarded]),
			context,
		);
		await round(store, { on, carried, checks: [{ name: "guardrails", status: "ran" }] });

		const index = await on.harness.snapshot(ReviewIndex, root.id, context);
		const { settled } = JSON.parse(
			index!.reviews[Revision.key(revision)]!.adjudication!.input,
		) as AdjudicationTaskInput;
		const [earlier] = carried.candidates;
		expect(settled!.earlier).toEqual([earlier!.id]);
		expect(
			settled!.counted.map((each) => (each as unknown as CountedSighting).sighting.properties.id).sort(),
		).toEqual([earlier!.id, guarded.properties.id].sort());
	});

	it("reopens each once a file the verdict rests on changes, the one that never cited it included", async () => {
		const store = new MemoryRecordStore({ payloads: reviewPayloads });
		const { stored } = await round(store, { reports: [report], contracts: [other] });
		commit(repo, { "src/caller.ts": lines("export const reads = 'b';") });
		const { findings, candidates } = await answerOf(stored);
		// Neither is judged now: the wider report cites the file that changed, and the narrower one's verdict rests on it.
		expect(candidates.map(({ sightings }) => (sightings[0]!.finding as StoredFinding).ruleId).sort()).toEqual(
			[report.rule, other.rule].sort(),
		);
		expect(findings.every(({ verified }) => verified.length === 0)).toBe(true);
	});
});
