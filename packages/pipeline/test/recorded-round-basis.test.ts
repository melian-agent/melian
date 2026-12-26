import { createHash } from "node:crypto";
import { rmSync } from "node:fs";
import {
	type AccountPayloadV4,
	Changeset,
	ConfigError,
	canonicalHash,
	defaultConfig,
	everyRecordCounts,
	Finding,
	type FindingPair,
	Lens,
	LensError,
	type LensPayload,
	LevelBand,
	type RecordEnvelope,
	RecordSet,
	type RepositorySource,
	Revision,
	reviewPayloads,
	SharedRecord,
	StandardsError,
	type StoredFinding,
	snippetHash,
	TierAccount,
	type Verdict,
} from "@melian-agent/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configsFor } from "../src/configurations.ts";
import { CoverageAnswer, CoverageReader, PresentChange, type ReadRow } from "../src/coverage-reader.ts";
import { TreePairs } from "../src/file-coverage.ts";
import { probeClaimKey } from "../src/probing.ts";
import { type RecordedRead, RecordedRound, type StoredState } from "../src/recorded-round.ts";
import { ReviewRecords } from "../src/review-records.ts";
import { fingerprinted } from "../src/settled-round.ts";
import { verifierVersion } from "../src/verification-instructions.ts";
import { baseAndHead, commit, isolatedGitEnv, lines } from "./fixtures/repo.ts";

// Issue #877: a round whose account names a melian/state commit is read at it, under the policy it names.

const worktree: RepositorySource = { kind: "worktree" };
const tip = "1".repeat(40);
const basisCommit = "2".repeat(40);
const baseTip = "4".repeat(40);
let repo: string;
let changeset: Changeset;
let basePolicy: string;
let treePairs: ReturnType<typeof TreePairs.ofChange> | undefined;
const pairs = () => (treePairs ??= TreePairs.ofChange(changeset));

beforeEach(async () => {
	for (const [key, value] of Object.entries(isolatedGitEnv)) vi.stubEnv(key, value);
	repo = baseAndHead({ "src/a.ts": lines("export const a = 1;") }, { "src/a.ts": lines("export const a = 2;") });
	changeset = await Changeset.resolve(repo, "main...feature");
	basePolicy = changeset.revision.base;
	treePairs = undefined;
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	rmSync(repo, { recursive: true, force: true });
});

const records = () => ReviewRecords.of(changeset.id, changeset.revision);
const tier = () =>
	TierAccount.of({ ...defaultConfig, tiers: { relay: ["lens.correctness"] } }, "relay", {
		loaded: ["correctness"],
		selected: [{ name: "correctness", covers: ["src/a.ts"], band: LevelBand.of(undefined) }],
	});

const sighting = (
	severity: "P0" | "P1" | "P3" = "P1",
	rule = "wrong-result",
	{
		level = "careful",
		startLine = 1,
		lens = "correctness",
	}: { level?: string; startLine?: number; lens?: string } = {},
): StoredFinding =>
	Finding.create({
		rule,
		message: "Wrong result",
		file: "src/a.ts",
		startLine,
		snippet: "export const a = 2;",
		occurrence: 0,
		severity,
		cause: "introduced",
		source: { check: `lens.${lens}`, version: `0123456789ab@${level}` },
		failureScenario: "It returns the wrong result.",
		explanation: { what: "Wrong", whyHere: "Here", whatToDo: "Fix it" },
	}).toJSON();

// How an answer names the sighting `found` in `record`.
const _nameOf = (record: SharedRecord, found: StoredFinding): FindingPair => ({
	record: record.id,
	finding: canonicalHash(found),
});

// An earlier round's lens run that sighted `found`, and the verification that judged it, as the basis holds them.
async function earlier(
	found: StoredFinding,
	outcome: "confirmed" | "refuted" | null = "confirmed",
	{
		request = "a",
		level = "careful",
		decided = false,
	}: { request?: string; level?: "quick" | "careful"; decided?: boolean } = {},
) {
	const cited = (await pairs()).entries("src/a.ts");
	const run = records().lens(
		{
			name: found.properties.source.check.slice("lens.".length),
			version: "0123456789ab",
			level,
			request: request.padEnd(64, "0"),
			probe: false,
		},
		{ status: "done", model: "fake/heavy" },
		[{ finding: found, cited: [cited] }],
		decided
			? {
					name: "lens.correctness",
					status: "ran",
					version: "0123456789ab",
					level,
					lineage: { model: "fake/heavy", by: "melian.yaml", outside: false },
				}
			: undefined,
	);
	if (outcome === null) return { run, judged: undefined };
	const judged = records().verification(createHash("sha256").update(run.id).digest("hex"), {
		shown: [run],
		claims: [
			{
				id: found.properties.id,
				source: found.properties.source,
				verification: {
					verdict: outcome,
					reason: "Read it.",
					executor: "llm",
					model: "fake/heavy",
					version: verifierVersion,
				},
				cited: [cited],
			},
		],
		dismissals: [],
		outcomes: [],
		...(decided ? { check: { name: "verifier", status: "ran" as const, version: verifierVersion } } : {}),
	});
	return { run, judged };
}

// A round that skips correctness as covered and names `basis`, decided under `fingerprint`.
async function skipping(
	basis: AccountPayloadV4["basis"],
	fields: {
		fingerprint?: string | null;
		counted?: SharedRecord[];
		filled?: "covered" | "ran";
		checks?: string[];
		extra?: { name: string; status: "skipped" | "failed"; reason: string; cause: "triage" | "timeout" }[];
		resolves?: StoredFinding[];
		producers?: { check: string; version: string; ids?: string[] }[];
	} = {},
): Promise<SharedRecord[]> {
	const counted = fields.counted ?? [];
	const fingerprint =
		fields.fingerprint === undefined
			? (
					await configsFor(
						repo,
						{ kind: "revision", commit: basePolicy },
						fingerprinted(
							(fields.resolves ?? []).map((sighting) => ({ sighting, state: "open", dismissals: [] })),
						),
					)
				).fingerprint
			: fields.fingerprint;
	const account = records().account({
		basis,
		checks: fields.checks ?? ["lens.correctness"],
		records: counted,
		filled: [
			...(fields.filled === "ran"
				? []
				: [
						{
							name: "lens.correctness",
							status: "skipped" as const,
							reason: "owes nothing",
							cause: "covered" as const,
						},
					]),
			...(fields.extra ?? []),
		],
		allowSkip: fields.filled === "ran" ? [] : ["lens.correctness"],
		producers: fields.producers ?? [],
		resolutionPolicy: fingerprint,
	});
	return [...counted, account, records().round([...counted, account], undefined, [], [])];
}

// A maintainer's dismissal of `found`, made at `revision` while the store held `listing`.
async function dismissal(
	found: StoredFinding,
	listing: readonly SharedRecord[] = [],
	revision = Revision.key(changeset.revision),
	trigger = "",
): Promise<SharedRecord> {
	return records().made(
		{
			finding: found.properties.id,
			by: "maintainer",
			reason: "Handled.",
			at: "2026-12-21T00:00:00.000Z",
			severity: "P1",
			sighting: { revision, finding: found },
			rounds: [],
			trigger: { hash: snippetHash(trigger), proof: [] },
			kind: "false-positive",
			cited: [(await pairs()).entries("src/a.ts")],
			mitigating: [],
		},
		listing.map((record) => record.toJSON()),
	);
}

const atBasis = { policy: "", store: { git: basisCommit } };
const basisOf = () => ({ ...atBasis, policy: basePolicy });

type Answered = {
	rows?: ReadRow[];
	mergeBases?: "one" | "none";
	missing?: CoverageAnswer["missing"];
	planted?: CoverageAnswer["planted"];
};

// The coverage reader's own answer on the sightings of `envelopes`, where a round names each record of `held`, as the
// round that wrote it did. The fixtures' runs hold no reads, so a test states the rows.
async function answerOf(fields: Answered, held: readonly SharedRecord[], envelopes: readonly RecordEnvelope[]) {
	const naming = held.filter(({ kind }) => kind === "lens" || kind === "verification");
	const set = RecordSet.of(
		[...envelopes, ...(naming.length === 0 ? [] : [records().round(naming, undefined, [], []).toJSON()])],
		{ counts: everyRecordCounts, payloads: reviewPayloads },
	);
	const lenses = [...new Set(set.records().filter(({ kind }) => kind === "lens"))].map(
		({ payload }) =>
			({
				name: (payload as LensPayload).name,
				version: "0123456789ab",
				levels: { quick: { verify: false }, careful: { verify: true } },
			}) as unknown as Lens,
	);
	const present = await PresentChange.read(changeset, set);
	const real = CoverageReader.of(set, changeset.id).read(present, {
		lenses: () => lenses,
		digest: () => undefined,
		unchanged: () => lenses,
		removed: () => false,
		verifierAccepts: () => true,
	});
	return new CoverageAnswer({
		...real,
		revision: "r",
		mergeBases: fields.mergeBases ?? "one",
		rows: fields.rows ?? [],
		missing: fields.missing ?? real.missing,
		planted: fields.planted ?? real.planted,
		settled: real.settled,
		covering: real.covering,
	});
}

// A melian/state whose basis commit holds `held`, which answers only for the basis policy, the one commit it places on
// the base's history. `answered` is the answer for the basis's records alone, and `joined` the answer once the round's
// own records join them.
function stateOf(
	held: readonly SharedRecord[],
	answered: Answered = {},
	joined: Answered = answered,
	given: () => TierAccount = tier,
) {
	const asked: { policy: string; records: string[] }[] = [];
	const state: StoredState = {
		tip,
		base: baseTip,
		onBase: async (commit) => commit === basePolicy,
		at: async (commit) => (commit === basisCommit ? held.map((record) => record.toJSON()) : undefined),
		tier: async (policy) => {
			if (policy !== basePolicy) throw new Error(`asked for the tier at ${policy}`);
			return given();
		},
		answer: async (policy, envelopes: readonly RecordEnvelope[]) => {
			if (policy !== basePolicy) throw new Error(`asked for an answer at ${policy}`);
			asked.push({ policy, records: envelopes.map((each) => SharedRecord.parseEnvelope(each).id).sort() });
			return answerOf(envelopes.length === held.length ? answered : joined, held, envelopes);
		},
	};
	return { state, asked };
}

function read(
	written: readonly SharedRecord[],
	state: StoredState | undefined,
	fields: { policy?: RepositorySource; envelopes?: readonly SharedRecord[]; checkout?: false } = {},
): Promise<RecordedRead> {
	const round = roundOf(written);
	return RecordedRound.of(
		(fields.envelopes ?? written).map((record) => record.toJSON()),
		round,
		everyRecordCounts,
	).read({
		revision: changeset.revision,
		config: defaultConfig,
		...(fields.checkout === false ? {} : { repoRoot: repo }),
		policy: fields.policy ?? worktree,
		// The checkout's tier names no lens, so a round read under it would differ from its account.
		tier: TierAccount.of({ ...defaultConfig, tiers: { relay: [] } }, "relay", { loaded: [], selected: [] }),
		...(state === undefined ? {} : { state }),
	});
}

const reasonOf = (verdict: Verdict) =>
	[...(verdict.ran ?? []), ...verdict.notRun].find((check) => check.name === "records")?.reason;
const roundOf = (written: readonly SharedRecord[]) => written.find((record) => record.kind === "round")!.id;

describe("RecordedRound.read at a round's basis", () => {
	it("decides a skip as covered that the answer at the basis backs, under the basis policy", async () => {
		const written = await skipping(basisOf());
		const { state, asked } = stateOf([]);

		const decided = await read(written, state);

		expect([decided.verdict.status, reasonOf(decided.verdict)]).toEqual(["passed", undefined]);
		expect({ at: decided.at, basis: decided.basis, dismissals: decided.dismissals }).toEqual({
			at: tip,
			basis: basisCommit,
			dismissals: [],
		});
		// The basis alone decides what is covered; the round's own records join it only for the answer it is decided by.
		expect(asked.map(({ records: ids }) => ids)).toEqual([
			[],
			written
				.slice(-2)
				.map(({ id }) => id)
				.sort(),
		]);
	});

	it("answers with the round's walkthrough beside its other records, so the round misses none it names", async () => {
		const skipped = await skipping(basisOf());
		const account = skipped.at(-2)!;
		const walkthrough = records().walkthrough("d".repeat(64), "fake/light", {
			summary: "Changes a value.",
			files: [{ path: "src/a.ts", summary: "Returns two." }],
		});
		const round = records().round([account], walkthrough, [], []);
		const written = [account, walkthrough, round];
		const { state, asked } = stateOf([]);

		const decided = await read(written, state);

		expect([decided.verdict.status, reasonOf(decided.verdict)]).toEqual(["passed", undefined]);
		expect(asked.at(-1)!.records).toEqual(written.map(({ id }) => id).sort());
	});

	it("reads a round with no melian/state to read its basis from not reviewed", async () => {
		const written = await skipping(basisOf());

		const decided = await read(written, undefined);

		expect([decided.verdict.status, reasonOf(decided.verdict), decided.basis]).toEqual([
			"not-reviewed",
			`round ${roundOf(written)} names melian/state ${basisCommit} as its basis, and was read from no melian/state`,
			basisCommit,
		]);
	});

	it("reads a round whose basis is not the tip or an ancestor of it not reviewed", async () => {
		const written = await skipping({ policy: basePolicy, store: { git: "3".repeat(40) } });

		const decided = await read(written, stateOf([]).state);

		expect([decided.verdict.status, reasonOf(decided.verdict)]).toEqual([
			"not-reviewed",
			`round ${roundOf(written)} names melian/state ${"3".repeat(40)} as its basis, which is not the tip ${tip} or an ancestor of it`,
		]);
	});

	it("reads a round whose basis names a policy commit off the base's history not reviewed", async () => {
		const off = "5".repeat(40);
		const written = await skipping({ policy: off, store: { git: basisCommit } });

		const decided = await read(written, stateOf([]).state);

		expect([decided.verdict.status, reasonOf(decided.verdict), decided.basis]).toEqual([
			"not-reviewed",
			`round ${roundOf(written)} names policy commit ${off} for its basis, which is no commit that the base ${baseTip} was ever at in this clone's history`,
			basisCommit,
		]);
	});

	it("reads a round whose basis lists a directory store's records not reviewed, whatever the state holds", async () => {
		const written = await skipping({ policy: basePolicy, store: { dir: [] } });

		const decided = await read(written, stateOf([]).state);

		expect([decided.verdict.status, reasonOf(decided.verdict), decided.basis]).toEqual([
			"not-reviewed",
			`round ${roundOf(written)} names a basis that lists a directory store's records, which no later reader trusts`,
			null,
		]);
	});

	it("reads a round that skips a lens as covered while holding a record of it not reviewed", async () => {
		const { run } = await earlier(sighting(), null);
		const written = await skipping(basisOf(), { counted: [run] });

		const decided = await read(written, stateOf([]).state);

		expect([decided.verdict.status, reasonOf(decided.verdict)]).toEqual([
			"not-reviewed",
			`round ${roundOf(written)} holds a record of lens.correctness, which it skips as covered`,
		]);
	});

	it("reads a skip as covered the basis does not back as its account differing", async () => {
		const written = await skipping(basisOf());
		const owed: ReadRow = {
			key: "src/a.ts",
			lens: "correctness",
			version: "1.0.0",
			level: null,
			owed: true,
			reasons: ["noRecord"],
			records: {},
			coveredBy: [],
		};

		const decided = await read(written, stateOf([], { rows: [owed] }, {}).state);

		expect([decided.verdict.status, reasonOf(decided.verdict)]).toEqual([
			"not-reviewed",
			`round ${roundOf(written)} has an account that differs from what the tier of the policy at ${basePolicy} and the round's own records give (otherSkips)`,
		]);
	});

	it.each([
		["a head with no merge base", { mergeBases: "none" as const }, "shares no merge base with its base"],
		[
			"a missing record and no row to owe",
			{ missing: [{ namedBy: "1".repeat(64), record: "2".repeat(64) }] },
			`lacks record ${"2".repeat(64)}, which record ${"1".repeat(64)} names`,
		],
		[
			"an unanswered report of planted text and no row to owe",
			{ planted: [{ record: "1".repeat(64), finding: "0123456789abcdef" }] },
			`holds an unanswered report of planted text, finding 0123456789abcdef in record ${"1".repeat(64)}`,
		],
		[
			"a row still owed",
			{
				rows: [
					{
						key: "src/b.ts",
						lens: "security",
						version: "1.0.0",
						level: null,
						owed: true,
						reasons: ["noRecord" as const, "unfinished" as const],
						records: {},
						coveredBy: [],
					},
				],
			},
			"still owes src/b.ts to lens.security (noRecord, unfinished)",
		],
	])("reads a round whose answer at its basis holds %s not reviewed", async (_, answered, gap) => {
		const written = await skipping(basisOf());
		const decided = await read(written, stateOf([], {}, answered).state);

		expect([decided.verdict.status, reasonOf(decided.verdict)]).toEqual([
			"not-reviewed",
			`round ${roundOf(written)} at its basis ${basisCommit} ${gap}`,
		]);
	});

	it("leaves a round undecided while any sighting stays open, whichever round made it", async () => {
		const found = sighting();
		const planned = sighting("P1", "wrong-result", { level: "careful@planner" });
		expect(planned.properties.id).toBe(found.properties.id);
		const cited = (await pairs()).entries("src/a.ts");
		const probing = (request: string) =>
			records().lens(
				{
					name: "correctness",
					version: "0123456789ab",
					level: "careful",
					request: request.repeat(64),
					probe: true,
				},
				{ status: "done", model: "fake/heavy" },
				[planned, found].map((finding) => ({ finding, cited: [cited] })),
				{
					name: "lens.correctness",
					status: "ran",
					version: "0123456789ab",
					level: "careful",
					lineage: { model: "fake/heavy", by: "melian.yaml", outside: false },
				},
			);
		const run = probing("a");
		const other = probing("b");
		const written = await skipping(basisOf(), { resolves: [planned, found] });
		const own = await skipping(basisOf(), { counted: [run], filled: "ran", resolves: [planned, found] });

		for (const [round, held, stays] of [
			[written, [run], [run.id]],
			[written, [run, other], [run.id, other.id].sort()],
			[own, [], [run.id]],
		] as const) {
			const { verdict } = await read(round, stateOf(held).state);
			expect([verdict.status, reasonOf(verdict)]).toEqual([
				"not-reviewed",
				`round ${roundOf(round)} at its basis ${basisCommit} leaves finding ${found.properties.id} undecided while ${stays.join(", ")} stays open: no answer settles it; melian coverage '<range or #N>' --records <store> says what it waits for`,
			]);
			// What nothing judged is still shown, for a person to act on.
			expect(verdict.findings.block.map(({ properties }) => properties.id)).toEqual([found.properties.id]);
		}
	});

	it("fails a round on an earlier round's confirmed P1 that stands at its basis, on a file it owed nothing", async () => {
		const found = sighting();
		const { run, judged } = await earlier(found);
		const written = await skipping(basisOf(), { resolves: [found] });

		const decided = await read(written, stateOf([run, judged!]).state);

		expect([decided.verdict.status, decided.verdict.blocking]).toEqual(["findings", true]);
		expect(
			[...decided.verdict.findings.block, ...decided.verdict.findings.acknowledge].map(({ properties }) => [
				properties.id,
				properties.severity,
			]),
		).toEqual([[found.properties.id, "P1"]]);
	});

	it("reads a round decided under another policy than its basis names not reviewed", async () => {
		const written = await skipping(basisOf(), { fingerprint: "1:0123456789abcdef" });

		const decided = await read(written, stateOf([]).state);

		expect([decided.verdict.status, reasonOf(decided.verdict)]).toEqual([
			"not-reviewed",
			expect.stringContaining(`round ${roundOf(written)} was decided under resolution policy 1:0123456789abcdef`),
		]);
	});

	it("decides a round under its basis policy, whatever the checkout's policy now is", async () => {
		const written = await skipping(basisOf());
		commit(repo, { "melian.yaml": "tiers:\n  full: [lens.correctness, lens.security]\n" });

		const decided = await read(written, stateOf([]).state, { policy: worktree });

		expect([decided.verdict.status, reasonOf(decided.verdict)]).toEqual(["passed", undefined]);
	});

	it("gives the same answer whatever order the records arrived in", async () => {
		const found = sighting();
		const { run, judged } = await earlier(found);
		const written = await skipping(basisOf(), { resolves: [found] });
		const answers = [];
		for (const order of [
			[run, judged!],
			[judged!, run],
		]) {
			const decided = await read(written, stateOf(order).state, {
				envelopes: [...written].reverse(),
			});
			answers.push(decided.verdict.renderJson());
		}
		expect(answers[0]).toBe(answers[1]);
	});
	it("counts an earlier finding a verification refuted as refuted, so it blocks nothing", async () => {
		const found = sighting();
		const { run, judged } = await earlier(found, "refuted");
		const written = await skipping(basisOf(), { resolves: [found] });

		const decided = await read(written, stateOf([run, judged!]).state);

		expect([decided.verdict.status, decided.verdict.blocking, reasonOf(decided.verdict)]).toEqual([
			"passed",
			false,
			undefined,
		]);
	});

	it("counts every finding that stands at the basis, each from its own sighting", async () => {
		const first = sighting();
		const second = sighting("P1", "other-result");
		const cited = (await pairs()).entries("src/a.ts");
		const run = records().lens(
			{ name: "correctness", version: "0123456789ab", level: "careful", request: "a".repeat(64), probe: false },
			{ status: "done", model: "fake/heavy" },
			[first, second].map((finding) => ({ finding, cited: [cited] })),
		);
		const written = await skipping(basisOf(), { resolves: [first, second] });
		const decided = await read(written, stateOf([run]).state);

		expect(decided.verdict.findings.block.map(({ properties }) => properties.id).sort()).toEqual(
			[first.properties.id, second.properties.id].sort(),
		);
	});

	it("refuses only a record of a lens the round skips as covered, not of one it ran or triage skipped", async () => {
		const both = () =>
			TierAccount.of({ ...defaultConfig, tiers: { relay: ["lens.correctness", "lens.security"] } }, "relay", {
				loaded: ["correctness", "security"],
				selected: [
					{ name: "correctness", covers: ["src/a.ts"], band: LevelBand.of(undefined) },
					{ name: "security", covers: ["src/a.ts"], band: LevelBand.of(undefined) },
				],
			});
		const ran = records().lens(
			{ name: "security", version: "0123456789ab", level: "careful", request: "e".repeat(64), probe: false },
			{ status: "done", model: "fake/heavy" },
			[],
		);
		const written = await skipping(basisOf(), {
			checks: ["lens.correctness", "lens.security"],
			counted: [ran],
			extra: [{ name: "lens.security", status: "skipped", reason: "triage chose skip", cause: "triage" }],
		});

		const decided = await read(written, stateOf([], {}, {}, both).state);

		expect(reasonOf(decided.verdict) ?? "").not.toContain("which it skips as covered");
	});
	// One lens run that sighted both findings, and one verification that judged them as `outcomes` say.
	async function both(outcomes: readonly ("confirmed" | "refuted")[]) {
		const findings = [sighting(), sighting("P1", "other-result")];
		const cited = (await pairs()).entries("src/a.ts");
		const run = records().lens(
			{ name: "correctness", version: "0123456789ab", level: "careful", request: "a".repeat(64), probe: false },
			{ status: "done", model: "fake/heavy" },
			findings.map((finding) => ({ finding, cited: [cited] })),
		);
		const judged = records().verification("b".repeat(64), {
			shown: [run],
			claims: findings.map((found, index) => ({
				id: found.properties.id,
				source: found.properties.source,
				verification: {
					verdict: outcomes[index]!,
					reason: "Read it.",
					executor: "llm" as const,
					model: "fake/heavy",
					version: verifierVersion,
				},
				cited: [cited],
			})),
			dismissals: [],
			outcomes: [],
		});
		return { findings, run, judged };
	}

	it("judges each finding by its own claim alone, though one verification judged both", async () => {
		const { findings, run, judged } = await both(["confirmed", "refuted"]);
		const [first, second] = findings;
		const written = await skipping(basisOf(), { resolves: [first!, second!] });

		const { verdict } = await read(written, stateOf([run, judged]).state);

		expect(
			[reasonOf(verdict), verdict.findings.block, verdict.refuted].map((each) =>
				Array.isArray(each) ? each.map(({ properties }) => properties.id) : each,
			),
		).toEqual([undefined, [first!.properties.id], [second!.properties.id]]);
	});
});

// By the owed-only round decision, a dismissal holds past a round that names a basis only against what that round
// counts, its carried sightings included.
describe("a dismissal past a round that names a basis", () => {
	// An earlier round's confirmed P1 that stands at the basis, and a state that holds it.
	async function standing() {
		const found = sighting();
		const { run, judged } = await earlier(found);
		const written = await skipping(basisOf(), { resolves: [found] });
		return { found, written, ...stateOf([run, judged!]) };
	}

	it("clears the carried sighting it answered, and holds for no reader without a melian/state", async () => {
		const { found, written, state, asked } = await standing();
		const made = await dismissal(found);
		const envelopes = [...written, made];

		const decided = await read(written, state, { envelopes });

		// The basis alone, then with the round's own records, then with the dismissal made since.
		expect(asked).toHaveLength(3);

		expect([decided.verdict.status, decided.verdict.blocking, decided.dismissals]).toEqual([
			"passed",
			false,
			[made.id],
		]);
		const contents = RecordedRound.of(
			envelopes.map((record) => record.toJSON()),
			roundOf(written),
			everyRecordCounts,
		).contents(changeset.revision);
		expect("dismissals" in contents && contents.dismissals).toEqual([]);
	});

	it("leaves the carried sighting live when it answered other lines", async () => {
		const { found, written, state } = await standing();
		const elsewhere = sighting("P1", "wrong-result", { startLine: 2 });
		expect(elsewhere.properties.id).toBe(found.properties.id);

		const decided = await read(written, state, { envelopes: [...written, await dismissal(elsewhere)] });

		expect([decided.verdict.blocking, decided.dismissals]).toEqual([true, []]);
	});

	it("leaves the carried sighting live when it answered another trigger", async () => {
		const { found, written, state } = await standing();
		const made = await dismissal(found, [], Revision.key(changeset.revision), "another line");

		const decided = await read(written, state, { envelopes: [...written, made] });

		expect([decided.verdict.blocking, decided.dismissals]).toEqual([true, []]);
	});

	it.each([
		["holds past a later round read at its own basis", basisCommit],
		["holds past a later round whose basis cannot be read", "3".repeat(40)],
	])("%s", async (_, later) => {
		const { found, written, state } = await standing();
		const made = await dismissal(found, written);
		// Another policy fingerprint makes another round of the same basis.
		const since = await skipping(
			{ policy: basePolicy, store: { git: later } },
			{ fingerprint: "3:0123456789abcdef" },
		);

		const decided = await read(written, state, { envelopes: [...written, ...since, made] });

		expect([decided.verdict.blocking, decided.dismissals]).toEqual([false, [made.id]]);
	});

	it.each([
		["holds past a later round that carried a report on the lines it answered", 1, "", true],
		["ends at a later round that carried a report on other lines", 2, "", false],
		["ends at a later round that carried a report for another trigger", 1, "another line", false],
	])("of a round that names no basis %s", async (_, startLine, trigger, holds) => {
		const found = sighting();
		const own = await earlier(found, "confirmed", { decided: true });
		const plain = await skipping(null, {
			counted: [own.run, own.judged!],
			filled: "ran",
			producers: [{ check: "lens.correctness", version: "0123456789ab@careful" }],
			resolves: [found],
		});
		const made = await dismissal(found, plain);
		const again = sighting("P1", "wrong-result", { startLine });
		const carried = await earlier(
			trigger === ""
				? again
				: {
						...again,
						properties: { ...again.properties, trigger: { file: "src/a.ts", index: 0, snippet: trigger } },
					},
			"confirmed",
			{ request: "c" },
		);
		// Another finding there, whatever lines it cites and though nothing judged it, is no report of the one dismissed.
		const beside = await earlier(sighting("P1", "other-result", { startLine: 2 }), null, { request: "d" });
		const since = await skipping(basisOf(), { resolves: [found] });

		const { state } = stateOf([carried.run, carried.judged!, beside.run]);
		const decided = await read(plain, state, {
			envelopes: [...plain, ...since, made],
		});

		expect([decided.basis, decided.dismissals]).toEqual([null, holds ? [made.id] : []]);
	});

	it("ends at a later round whose own basis leaves a file owed", async () => {
		const found = sighting();
		const own = await earlier(found, "confirmed", { decided: true });
		const plain = await skipping(null, {
			counted: [own.run, own.judged!],
			filled: "ran",
			producers: [{ check: "lens.correctness", version: "0123456789ab@careful" }],
			resolves: [found],
		});
		const made = await dismissal(found, plain);
		const since = await skipping(basisOf(), { resolves: [found] });

		const row: ReadRow = {
			key: "src/b.ts",
			lens: "security",
			version: "1.0.0",
			level: null,
			owed: true,
			reasons: ["noRecord"],
			records: {},
			coveredBy: [],
		};
		const under = async (rows: ReadRow[]) => {
			const { state } = stateOf([], {}, { rows });
			return (await read(plain, state, { envelopes: [...plain, ...since, made] })).dismissals;
		};

		expect(await under([{ ...row, owed: false, reasons: [] }])).toEqual([made.id]);
		expect(await under([row])).toEqual([]);
	});

	it("ends past a later round whose basis policy does not load, and still decides the round read", async () => {
		const found = sighting();
		const own = await earlier(found, "confirmed", { decided: true });
		const plain = await skipping(null, {
			counted: [own.run, own.judged!],
			filled: "ran",
			producers: [{ check: "lens.correctness", version: "0123456789ab@careful" }],
			resolves: [found],
		});
		const made = await dismissal(found, plain);
		const broken = "7".repeat(40);
		const under = async (policy: string) => {
			const since = await skipping({ policy, store: { git: basisCommit } }, { resolves: [found] });
			const { state } = stateOf([]);
			const failing: StoredState = {
				...state,
				onBase: async () => true,
				tier: async (asked) => {
					if (asked === broken) throw new ConfigError("invalidYaml", "melian.yaml", "secret-words");
					return state.tier(asked);
				},
			};
			return (await read(plain, failing, { envelopes: [...plain, ...since, made] })).dismissals;
		};

		expect(await under(basePolicy)).toEqual([made.id]);
		expect(await under(broken)).toEqual([]);
	});

	it("reports a dismissal a push ended for a round it cannot read at its basis, and one it leaves undecided", async () => {
		const found = sighting();
		const { run } = await earlier(found, null);
		const written = await skipping(basisOf(), { resolves: [found] });
		const before = await dismissal(found, [], Revision.key({ base: basePolicy, head: "6".repeat(40) } as never));
		const envelopes = [...written, before];

		const unread = await read(written, undefined, { envelopes });
		const undecided = await read(written, stateOf([run]).state, { envelopes });

		expect(reasonOf(unread.verdict)).toContain("was read from no melian/state");
		expect(reasonOf(undecided.verdict)).toContain(`leaves finding ${found.properties.id} undecided`);
		expect([unread, undecided].map(({ ended }) => ended.map(({ record }) => record))).toEqual([
			[before.id],
			[before.id],
		]);
	});

	it("reports no dismissal a push ended that still covers one report while another keeps the finding live", async () => {
		const found = sighting();
		const { run, judged } = await earlier(found);
		const elsewhere = await earlier(sighting("P1", "wrong-result", { startLine: 2 }), "confirmed", { request: "c" });
		const written = await skipping(basisOf(), { resolves: [found] });
		// Made at a revision this checkout can read, whose lines are untouched since.
		commit(repo, { "src/b.ts": lines("export const b = 1;") });
		const pushed = await Changeset.resolve(repo, "main...feature");
		const made = await dismissal(found, [], Revision.key(pushed.revision));
		const { state } = stateOf([run, judged!, elsewhere.run, elsewhere.judged!]);

		const decided = await read(written, state, { envelopes: [...written, made] });

		expect([decided.verdict.blocking, decided.dismissals, decided.ended]).toEqual([true, [], []]);
	});

	it("applies no dismissal and shows no finding with no checkout to read the policy from", async () => {
		const { found, written, state } = await standing();

		const decided = await read(written, state, {
			envelopes: [...written, await dismissal(found)],
			checkout: false,
		});

		expect([decided.verdict.status, reasonOf(decided.verdict), decided.dismissals]).toEqual([
			"not-reviewed",
			`round ${roundOf(written)} is read with no resolution policy to decide under`,
			[],
		]);
	});

	it("answers with the basis, the round's own records and the changeset's dismissals, and nothing else the store holds", async () => {
		const { found, written, state, asked } = await standing();
		const made = await dismissal(found);
		const foreign = SharedRecord.parse({ ...made.toJSON(), changeset: "f".repeat(64) }, reviewPayloads);
		const other = await earlier(sighting("P1", "other-result"), null, { request: "d" });
		const later = await skipping(basisOf(), { counted: [other.run], fingerprint: "3:0123456789abcdef" });

		await read(written, state, { envelopes: [...written, ...later, made, foreign] });

		const held = asked[0]!.records;
		const own = [...held, ...written.map(({ id }) => id)];
		expect(asked.map(({ records }) => records)).toEqual([held, own.sort(), [...own, made.id].sort()]);
	});

	it("reads a round again when the store holds another dismissal in place of the one it read before", async () => {
		const { found, written, state } = await standing();
		const elsewhere = sighting("P1", "wrong-result", { startLine: 2 });
		const [covers, misses] = [await dismissal(found), await dismissal(elsewhere)];

		const first = await read(written, state, { envelopes: [...written, misses] });
		const second = await read(written, state, { envelopes: [...written, covers] });

		expect([first.dismissals, second.dismissals]).toEqual([[], [covers.id]]);
	});

	it("counts no report of a check its account names no producer for", async () => {
		const found = Finding.create({
			...{ rule: "static/wrong-type", message: "Wrong type", file: "src/a.ts", startLine: 1, occurrence: 0 },
			...{ snippet: "export const a = 2;", severity: "P1", cause: "introduced" },
			explanation: { what: "Wrong", whyHere: "Here", whatToDo: "Fix it" },
			source: { check: "guardrails", version: "1.0.0" },
		}).toJSON();
		const ran = records().check(
			"r",
			{
				name: "guardrails",
				status: "ran",
				version: "1.0.0",
				findings: 1,
				notes: [],
				reason: "",
				error: "",
			} as never,
			[found],
		);
		const checks = ["guardrails", "lens.correctness"];
		const given = () =>
			TierAccount.of({ ...defaultConfig, tiers: { relay: checks } }, "relay", {
				loaded: ["correctness"],
				selected: [{ name: "correctness", covers: ["src/a.ts"], band: LevelBand.of(undefined) }],
			});
		const blocked = async (producers: { check: string; version: string }[]) => {
			const written = await skipping(basisOf(), {
				counted: [ran],
				checks,
				producers,
				resolves: producers.length === 0 ? [] : [found],
			});
			const { verdict } = await read(written, stateOf([], {}, {}, given).state);
			return [verdict.notRun.map(({ name }) => name), verdict.findings.block.map(({ properties }) => properties.id)];
		};

		expect(await blocked([{ check: "guardrails", version: "1.0.0" }])).toEqual([
			["lens.correctness"],
			[found.properties.id],
		]);
		expect(await blocked([])).toEqual([["lens.correctness"], []]);
	});

	it("reports a dismissal a push ended only while no other holds its finding", async () => {
		const { found, written, state } = await standing();
		const before = await dismissal(found, [], Revision.key({ base: basePolicy, head: "6".repeat(40) } as never));
		const again = await dismissal(found);

		const live = await read(written, state, { envelopes: [...written, before] });
		expect([live.verdict.blocking, live.ended.map(({ record }) => record)]).toEqual([true, [before.id]]);

		const held = await read(written, state, { envelopes: [...written, before, again] });
		expect([held.verdict.blocking, held.dismissals, held.ended]).toEqual([false, [again.id], []]);
	});

	// The coordinator's reading of the owed-only round decision: only a dismissal closes a sighting no verifier can judge,
	// and one made after the round closes it in that round too.
	it.each([
		["closes a sighting that stands with nothing judging it", 1, false],
		["closes nothing when it answered other lines", 2, true],
	])("%s", async (_, startLine, undecided) => {
		const found = sighting();
		const { run } = await earlier(found, null);
		const written = await skipping(basisOf(), { resolves: [found] });
		const made = await dismissal(sighting("P1", "wrong-result", { startLine }), written);
		const { state } = stateOf([run]);

		const decided = await read(written, state, { envelopes: [...written, made] });

		expect([decided.verdict.status, reasonOf(decided.verdict), decided.dismissals]).toEqual(
			undecided
				? [
						"not-reviewed",
						`round ${roundOf(written)} at its basis ${basisCommit} leaves finding ${found.properties.id} undecided while ${run.id} stays open: no answer settles it; melian coverage '<range or #N>' --records <store> says what it waits for`,
						[],
					]
				: ["passed", undefined, [made.id]],
		);
	});

	it("closes no open sighting of another finding", async () => {
		const dismissed = sighting();
		const other = sighting("P1", "other-result");
		const cited = (await pairs()).entries("src/a.ts");
		const run = records().lens(
			{ name: "correctness", version: "0123456789ab", level: "careful", request: "a".repeat(64), probe: false },
			{ status: "done", model: "fake/heavy" },
			[dismissed, other].map((finding) => ({ finding, cited: [cited] })),
		);
		const written = await skipping(basisOf(), { resolves: [dismissed, other] });
		const envelopes = [...written, await dismissal(dismissed, written)];

		const undecided = await read(written, stateOf([run]).state, { envelopes });

		expect([undecided.verdict.status, reasonOf(undecided.verdict)]).toEqual([
			"not-reviewed",
			`round ${roundOf(written)} at its basis ${basisCommit} leaves finding ${other.properties.id} undecided while ${run.id} stays open: no answer settles it; melian coverage '<range or #N>' --records <store> says what it waits for`,
		]);
	});

	it("shows the round's own sightings its account leaves out, and is not reviewed for the check that failed", async () => {
		const found = sighting();
		const { run } = await earlier(found, null);
		const written = await skipping(basisOf(), {
			counted: [run],
			filled: "ran",
			extra: [{ name: "lens.correctness", status: "failed", reason: "ended", cause: "timeout" }],
			resolves: [found],
		});

		const { verdict } = await read(written, stateOf([]).state);

		expect([
			verdict.notRun.map(({ name }) => name),
			verdict.findings.block.map(({ properties }) => properties.id),
		]).toEqual([["lens.correctness", "records"], [found.properties.id]]);
	});

	it("reads a round its records cannot stand for as reading nothing at a basis", async () => {
		const { written, state } = await standing();

		const { verdict: _, ...rest } = await read(written, state, { envelopes: written.slice(1) });

		expect(rest).toEqual({ at: tip, basis: null, dismissals: [], ended: [], misfiled: 0 });
	});
});

// By the owed-only round decision each standing sighting is judged on its own, at the severity its record holds. One
// lens can sight a finding more than once, and no order of the records decides which counts.
describe("a finding one lens sighted more than once", () => {
	type Outcome = "confirmed" | "refuted";
	type Severity = "P0" | "P1" | "P3";
	// Two runs that sighted the finding, with the first one's record ID the lower or the higher of the two.
	async function pair(
		first: boolean,
		one: readonly [Severity, Outcome],
		other: readonly [Severity, Outcome],
		lens = "correctness",
	) {
		const seen = (each: Severity) => sighting(each, "wrong-result", { lens });
		const left = await earlier(seen(one[0]), one[1]);
		for (let request = 0; ; request++) {
			const right = await earlier(seen(other[0]), other[1], { request: request.toString(16).padStart(8, "b") });
			if (left.run.id < right.run.id === first) return { one: left, other: right };
		}
	}

	// A refuted sighting never stands while another does, and of two that decide alike the more severe stands.
	const cases = [
		[["P1", "confirmed"], ["P3", "confirmed"], "correctness", "block", "P1"],
		[["P1", "confirmed"], ["P3", "refuted"], "correctness", "block", "P1"],
		[["P1", "refuted"], ["P3", "confirmed"], "correctness", "advisory", "P3"],
		[["P0", "refuted"], ["P1", "confirmed"], "correctness", "block", "P1"],
		[["P1", "refuted"], ["P3", "refuted"], "correctness", "refuted", "P1"],
		[["P0", "confirmed"], ["P1", "confirmed"], "correctness", "block", "P0"],
		// A trust lens's refuted P1 still owes a person's read, which its confirmed P3 does not ask for.
		[["P1", "refuted"], ["P3", "confirmed"], "trust-boundary", "acknowledge", "P1"],
	] as const;
	it.each(cases.flatMap((each) => [true, false].map((first) => [...each, first] as const)))(
		"with %s beside %s from lens.%s reads %s at %s, the first's record lower: %s",
		async (left, right, lens, resolution, severity, first) => {
			const { one, other } = await pair(first, left, right, lens);
			const seen = (each: Severity) => sighting(each, "wrong-result", { lens });
			const written = await skipping(basisOf(), { resolves: [seen("P1")] });
			const held = [one.run, one.judged!, other.run, other.judged!];

			const { verdict } = await read(written, stateOf(held).state);

			const listed = Object.entries({ ...verdict.findings, refuted: verdict.refuted ?? [] }).flatMap(
				([each, findings]) => findings.map(({ properties }) => [each, properties.severity]),
			);
			expect([reasonOf(verdict), listed]).toEqual([undefined, [[resolution, severity]]]);
		},
	);

	// A round whose own correctness run is `counted`, under an account that counts the producers given.
	const ranRound = (
		counted: SharedRecord[],
		producers: { check: string; version: string; ids?: string[] }[],
		resolves = [sighting()],
	) => skipping(basisOf(), { counted, producers, filled: "ran", resolves });
	const source = (level: string) => ({ check: "lens.correctness", version: `0123456789ab@${level}` });
	const blocked = (verdict: Verdict) => verdict.findings.block.map(({ properties }) => properties.id);

	it("keeps a finding its basis carries beside the round's own run of the same source, kept for another", async () => {
		const quick = sighting("P1", "wrong-result", { level: "quick" });
		const other = sighting("P3", "other-result", { level: "quick" });
		const before = await earlier(quick, "confirmed", { level: "quick" });
		const own = await earlier(other, null, { level: "quick", request: "c", decided: true });
		const written = await ranRound([own.run], [{ ...source("quick"), ids: [other.properties.id] }], [quick, other]);

		const { verdict } = await read(written, stateOf([before.run, before.judged!]).state);

		expect(reasonOf(verdict)).toBeUndefined();
		expect(blocked(verdict)).toEqual([quick.properties.id]);
	});

	it("keeps an earlier confirmed P1 when the round's own run reports it again as a refuted P3", async () => {
		const before = await earlier(sighting("P1"));
		const own = await earlier(sighting("P3"), "refuted", { request: "c", decided: true });
		const written = await ranRound([own.run, own.judged!], [source("careful")]);

		const { verdict } = await read(written, stateOf([before.run, before.judged!]).state);

		expect(reasonOf(verdict)).toBeUndefined();
		expect(blocked(verdict)).toEqual([sighting().properties.id]);
	});

	// A lens run that sighted each of `found`, and a verification of one claim for each judgement given.
	type Judgement = { found: StoredFinding; verdict: Outcome; lowered?: { from: "P1"; to: "P3"; reason: string } };
	async function seen(found: StoredFinding[], request: string, probe = false) {
		const cited = (await pairs()).entries("src/a.ts");
		return records().lens(
			{ name: "correctness", version: "0123456789ab", level: "careful", request: request.repeat(64), probe },
			{ status: "done", model: "fake/heavy" },
			found.map((finding) => ({ finding, cited: [cited] })),
			{
				name: "lens.correctness",
				status: "ran",
				version: "0123456789ab",
				level: "careful",
				lineage: { model: "fake/heavy", by: "melian.yaml", outside: false },
			},
		);
	}
	async function judgement(shown: SharedRecord[], judgements: Judgement[], key: string, version = verifierVersion) {
		const cited = (await pairs()).entries("src/a.ts");
		return records().verification(key.repeat(64), {
			shown,
			claims: judgements.map(({ found, verdict, lowered }) => ({
				id: found.properties.id,
				source: found.properties.source,
				verification: {
					verdict,
					reason: verdict,
					executor: "llm" as const,
					model: "fake/heavy",
					version,
					...(lowered === undefined ? {} : { lowered }),
				},
				cited: [cited],
			})),
			// The verifier is shown each probing run's probes, as a review shows them.
			probed: new Set(judgements.map(({ found }) => probeClaimKey(found.properties))),
			dismissals: [],
			outcomes: [],
			check: { name: "verifier", status: "ran", version },
		});
	}
	const serious = sighting();
	const planned = sighting("P1", "wrong-result", { level: "careful@planner" });

	// One run holds the finding under two sources and another finding, each judged on its own.
	it.each([
		["the prober's", "confirmed", "refuted", serious],
		["the planner's", "refuted", "confirmed", planned],
	] as const)(
		"keeps each of the round's own claims with its finding and source, %s confirmed",
		async (_, one, two, stands) => {
			const other = sighting("P1", "other-result");
			const run = await seen([serious, planned, other], "c", true);
			const judged = await judgement(
				[run],
				[
					{ found: serious, verdict: one },
					{ found: planned, verdict: two },
					{ found: other, verdict: "refuted" },
				],
				"e",
			);
			const written = await ranRound(
				[run, judged],
				[source("careful"), source("careful@planner")],
				[serious, planned, other],
			);

			const { verdict } = await read(written, stateOf([]).state);

			expect([reasonOf(verdict), blocked(verdict)]).toEqual([undefined, [serious.properties.id]]);
			const { source: spoken, verification } = verdict.findings.block[0]!.properties;
			expect([spoken, verification?.verdict]).toEqual([stands.properties.source, "confirmed"]);
		},
	);

	// Reads a round whose basis holds `held`, with the finding standing in each of `names`.
	async function carrying(held: SharedRecord[], extra: SharedRecord[] = [], reports = [serious]) {
		const written = await skipping(basisOf(), { resolves: reports });
		return (
			await read(written, stateOf([...held, ...extra]).state, {
				envelopes: [...written, ...extra],
			})
		).verdict;
	}
	const shownAs = (verdict: Verdict) =>
		Object.entries({ ...verdict.findings, refuted: verdict.refuted ?? [] }).flatMap(([each, findings]) =>
			findings.map(({ properties }) => [each, properties.severity, properties.verification?.verdict]),
		);

	it("judges a record's two reports of a finding each by the claim that names its text", async () => {
		const mild = sighting("P3", "wrong-result", { level: "careful@planner" });
		const run = await seen([serious, mild], "a", true);
		const judged = await judgement(
			[run],
			[
				{ found: serious, verdict: "refuted" },
				{ found: mild, verdict: "confirmed" },
			],
			"b",
		);

		const verdict = await carrying([run, judged], [], [serious, mild]);

		expect(shownAs(verdict)).toEqual([["advisory", "P3", "confirmed"]]);
	});

	it.each([[["a", "b"]], [["b", "a"]]])(
		"lowers one of two alike reports by its own claim alone, whatever the order: %s",
		async (keys) => {
			const [one, two] = [await seen([serious], "a"), await seen([serious], "b")];
			const lowered = { from: "P1", to: "P3", reason: "Mild." } as const;
			const less = await judgement([one!], [{ found: serious, verdict: "confirmed", lowered }], keys[0]!);
			const full = await judgement([two!], [{ found: serious, verdict: "confirmed" }], keys[1]!);

			for (const held of [
				[one!, less, two!, full],
				[two!, full, one!, less],
			])
				expect(shownAs(await carrying(held))).toEqual([["block", "P1", "confirmed"]]);
		},
	);

	it("applies a claim to each text it names, and a confirmation before a refutation of the same text", async () => {
		const [one, two] = [await seen([serious], "a"), await seen([serious], "b")];
		const lowered = { from: "P1", to: "P3", reason: "Mild." } as const;
		const both = await judgement([one!, two!], [{ found: serious, verdict: "confirmed", lowered }], "c");
		expect(shownAs(await carrying([one!, two!, both]))).toEqual([["advisory", "P3", "confirmed"]]);

		const refuted = await judgement([one!], [{ found: serious, verdict: "refuted" }], "d");
		const confirmed = await judgement([one!], [{ found: serious, verdict: "confirmed" }], "e");
		for (const held of [
			[one!, refuted, confirmed],
			[one!, confirmed, refuted],
		])
			expect(shownAs(await carrying(held))).toEqual([["block", "P1", "confirmed"]]);
	});

	// Issue #895: a refutation names every answer that the problem was there, whichever verifier gave it.
	it("counts no refutation that leaves an earlier verifier's confirmation unnamed, nor that confirmation", async () => {
		const run = await seen([serious], "a");
		const lapsed = await judgement([run], [{ found: serious, verdict: "confirmed" }], "b", "0123456789abcdef");
		const refuted = await judgement([run], [{ found: serious, verdict: "refuted" }], "c");

		const verdict = await carrying([run, lapsed, refuted]);

		expect(shownAs(verdict)).toEqual([["block", "P1", undefined]]);
	});

	it("keeps a refuted report refuted whatever a dismissal of it on other lines closes", async () => {
		const mild = sighting("P3");
		const [one, two] = [await seen([serious], "a"), await seen([mild], "b")];
		const refuted = await judgement([one!], [{ found: serious, verdict: "refuted" }], "c");
		const confirmed = await judgement([two!], [{ found: mild, verdict: "confirmed" }], "d");
		const elsewhere = await dismissal(sighting("P1", "wrong-result", { startLine: 9 }));

		const verdict = await carrying([one!, refuted, two!, confirmed], [elsewhere]);

		expect(shownAs(verdict)).toEqual([["advisory", "P3", "confirmed"]]);
	});

	// By the maintainer's ruling "901 quick stays advice", a report from a level no verifier follows needs no judgement and
	// stays capped at advisory.
	describe("beside a report that is advice", () => {
		const quick = sighting("P1", "wrong-result", { level: "quick" });

		it("caps advice alone at advisory, whatever an earlier verifier said of it", async () => {
			const run = (await earlier(quick, null, { level: "quick" })).run;
			const lapsed = await judgement([run], [{ found: quick, verdict: "refuted" }], "b", "0123456789abcdef");

			expect(shownAs(await carrying([run, lapsed], [], [quick]))).toEqual([["advisory", "P1", undefined]]);
		});

		it.each([
			["refuted", "findings", [["advisory", "P1", undefined]]],
			["confirmed", "findings", [["block", "P1", "confirmed"]]],
			[null, "not-reviewed", [["block", "P1", undefined]]],
		] as const)("owes a judgement of the round's own deeper report alone, %s", async (outcome, status, shown) => {
			const { run } = await earlier(quick, null, { level: "quick" });
			const deeper = await seen([serious], "c");
			const judged = await judgement([deeper], outcome === null ? [] : [{ found: serious, verdict: outcome }], "e");
			const written = await ranRound([deeper, judged], [source("careful")], [quick, serious]);

			const { verdict } = await read(written, stateOf([run]).state);

			expect([verdict.status, shownAs(verdict)]).toEqual([status, shown]);
		});

		it.each([true, false])(
			"never speaks over a confirmed report of its own producer, its record first: %s",
			async (first) => {
				const judged = await earlier(quick, "confirmed", { level: "quick" });
				const severe = sighting("P0", "wrong-result", { level: "quick" });
				for (let request = 0; ; request++) {
					const { run } = await earlier(severe, null, {
						level: "quick",
						request: request.toString(16).padStart(8, "b"),
					});
					if (run.id < judged.run.id !== first) continue;
					const verdict = await carrying([judged.run, judged.judged!, run], [], [quick, severe]);
					expect(shownAs(verdict)).toEqual([["block", "P1", "confirmed"]]);
					return;
				}
			},
		);
	});

	it("reads a round with two sightings of one finding not reviewed when it has no checkout to decide under", async () => {
		const { one, other } = await pair(true, ["P1", "confirmed"], ["P3", "confirmed"]);
		const written = await skipping(basisOf(), { resolves: [sighting()] });
		const { state } = stateOf([one.run, one.judged!, other.run, other.judged!]);

		const { verdict } = await read(written, state, { checkout: false });

		expect([verdict.status, reasonOf(verdict)]).toEqual([
			"not-reviewed",
			`round ${roundOf(written)} is read with no resolution policy to decide under`,
		]);
	});
});

describe("what a read at a basis shares and refuses", () => {
	it("holds no dismissal that answered one of two sightings a round carries", async () => {
		const near = sighting();
		const far = sighting("P1", "wrong-result", { startLine: 2 });
		const one = await earlier(near);
		const other = await earlier(far, "confirmed", { request: "b" });
		const written = await skipping(basisOf(), { resolves: [near] });
		const { state } = stateOf([one.run, one.judged!, other.run, other.judged!]);

		const decided = await read(written, state, { envelopes: [...written, await dismissal(near)] });

		expect([decided.verdict.blocking, decided.dismissals]).toEqual([true, []]);
	});

	it("reads each round's basis once for every round read from one state", async () => {
		const found = sighting();
		const written = await skipping(basisOf());
		const since = await skipping(basisOf(), { fingerprint: "3:0123456789abcdef" });
		const { state, asked } = stateOf([]);
		const envelopes = [...written, ...since, await dismissal(found, written)];

		await read(written, state, { envelopes });
		await read(since, state, { envelopes });
		await read(written, state, { envelopes });

		// Two rounds, each the answer at its basis, with its own records, and with the dismissal made since.
		expect(asked).toHaveLength(6);
	});

	const failing = (error: Error): StoredState => ({ ...stateOf([]).state, tier: () => Promise.reject(error) });

	it.each([
		new ConfigError("invalidYaml", "melian.yaml", "secret-words"),
		new LensError("missingFrontMatter", ".melian/lenses/x/LENS.md", "secret-words"),
		new StandardsError("tooLarge", "AGENTS.md", "secret-words"),
	])("reads a round whose basis policy does not load not reviewed: $name", async (error) => {
		const written = await skipping(basisOf());

		const decided = await read(written, failing(error));

		expect([decided.verdict.status, reasonOf(decided.verdict)]).toEqual([
			"not-reviewed",
			`round ${roundOf(written)} names policy commit ${basePolicy} for its basis, whose policy does not load (${error.code})`,
		]);
	});

	// Reading a basis's coverage loads the lenses of the changed files, and deciding the round loads every lens.
	it("reads a round not reviewed when only deciding it finds that its basis policy does not load", async () => {
		const found = sighting();
		const { run, judged } = await earlier(found);
		const written = await skipping(basisOf());
		const before = await dismissal(found, [], Revision.key({ base: basePolicy, head: "6".repeat(40) } as never));
		const failed = (error: Error) => {
			vi.spyOn(Lens, "everywhere").mockRejectedValueOnce(error);
			const { state } = stateOf([run, judged!]);
			return read(written, state, { envelopes: [...written, before] });
		};

		const decided = await failed(new LensError("missingFrontMatter", "x/LENS.md", "secret-words"));

		expect([reasonOf(decided.verdict), decided.at, decided.basis]).toEqual([
			`round ${roundOf(written)} names policy commit ${basePolicy} for its basis, whose policy does not load (missingFrontMatter)`,
			stateOf([]).state.tip,
			basisCommit,
		]);
		expect(decided.ended.map(({ record }) => record)).toEqual([before.id]);
		await expect(failed(new Error("the disk went away"))).rejects.toThrow("the disk went away");
	});

	it("passes on any other failure to read a round at its basis", async () => {
		const written = await skipping(basisOf());

		await expect(read(written, failing(new Error("the disk went away")))).rejects.toThrow("the disk went away");
	});
});
