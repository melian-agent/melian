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
	LevelBand,
	type RecordEnvelope,
	type RepositorySource,
	Revision,
	SharedRecord,
	StandardsError,
	type StoredFinding,
	snippetHash,
	TierAccount,
	type Verdict,
} from "@melian-agent/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configsFor } from "../src/configurations.ts";
import { CoverageAnswer, type ReadFinding, type ReadRow } from "../src/coverage-reader.ts";
import { TreePairs } from "../src/file-coverage.ts";
import { mergeSightings } from "../src/findings.ts";
import { type RecordedRead, RecordedRound, type StoredState } from "../src/recorded-round.ts";
import { ReviewRecords } from "../src/review-records.ts";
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
const nameOf = (record: SharedRecord, found: StoredFinding): FindingPair => ({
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
						(fields.resolves ?? []).map((each) => Finding.from(each)),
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
	findings?: ReadFinding[];
	mergeBases?: "one" | "none";
	missing?: CoverageAnswer["missing"];
	planted?: CoverageAnswer["planted"];
};
const answerOf = (fields: Answered) =>
	new CoverageAnswer({
		revision: "r",
		mergeBases: fields.mergeBases ?? "one",
		rows: fields.rows ?? [],
		findings: fields.findings ?? [],
		candidates: [],
		checks: [],
		missing: fields.missing ?? [],
		stoppedShort: 0,
		legacyDismissals: 0,
		planted: fields.planted ?? [],
		relied: [],
	});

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
			return answerOf(envelopes.length === held.length ? answered : joined);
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
		const written = await skipping(basisOf(), { filled: "ran", counted: [] });
		const decided = await read(written, stateOf([], answered).state);

		expect([decided.verdict.status, reasonOf(decided.verdict)]).toEqual([
			"not-reviewed",
			`round ${roundOf(written)} at its basis ${basisCommit} ${gap}`,
		]);
	});

	// A probing run's record can hold its planner's report of a finding beside its prober's, and one alone be open. The
	// gap asks whose record an open sighting sits in, so which of the two it is changes nothing.
	it("asks whose record an open sighting sits in: an earlier round's leaves the round undecided, its own does not", async () => {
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
			);
		const run = probing("a");
		const other = probing("b");
		const open = (...names: FindingPair[]): ReadFinding => ({
			id: found.properties.id,
			standing: true,
			sightings: names,
			verified: [],
			refuted: [],
			dismissed: [],
			candidate: true,
			open: names,
			advice: [],
		});
		const written = await skipping(basisOf(), { resolves: [found] });

		for (const [names, stays] of [
			[[nameOf(run, found)], run.id],
			[[nameOf(run, planned), nameOf(run, found), nameOf(other, found)], `${run.id}, ${other.id}`],
		] as const) {
			const decided = await read(written, stateOf([run, other], { findings: [open(...names)] }).state);
			expect([decided.verdict.status, reasonOf(decided.verdict)]).toEqual([
				"not-reviewed",
				`round ${roundOf(written)} at its basis ${basisCommit} leaves finding ${found.properties.id} undecided while ${stays} stays open`,
			]);
		}

		const own = await skipping(basisOf(), { counted: [run], filled: "ran" });
		const decided = await read(own, stateOf([], { findings: [open(nameOf(run, found))] }).state);
		expect(reasonOf(decided.verdict)).not.toContain("stays open");
	});

	it("carries the one report of a record the answer names, not another the record holds of the same finding", async () => {
		const found = sighting();
		const planned = sighting("P3", "wrong-result", { level: "careful@planner" });
		const cited = (await pairs()).entries("src/a.ts");
		const run = records().lens(
			{ name: "correctness", version: "0123456789ab", level: "careful", request: "a".repeat(64), probe: true },
			{ status: "done", model: "fake/heavy" },
			[planned, found].map((finding) => ({ finding, cited: [cited] })),
		);
		const written = await skipping(basisOf(), { resolves: [found] });
		const standing: ReadFinding = {
			id: found.properties.id,
			standing: true,
			sightings: [nameOf(run, found)],
			verified: [],
			refuted: [],
			dismissed: [],
			candidate: false,
			open: [],
			advice: [],
		};

		const decided = await read(written, stateOf([run], { findings: [standing] }).state);

		expect(decided.verdict.findings.block.map(({ properties }) => properties.reportedBy)).toEqual([
			[found.properties.source],
		]);
	});

	it("fails a round on an earlier round's confirmed P1 that stands at its basis, on a file it owed nothing", async () => {
		const found = sighting();
		const { run, judged } = await earlier(found);
		const written = await skipping(basisOf(), { resolves: [found] });
		const standing: ReadFinding = {
			id: found.properties.id,
			standing: true,
			sightings: [nameOf(run, found)],
			verified: [judged!.id],
			refuted: [],
			dismissed: [],
			candidate: false,
			open: [],
			advice: [],
		};

		const decided = await read(written, stateOf([run, judged!], { findings: [standing] }).state);

		expect([decided.verdict.status, decided.verdict.blocking]).toEqual(["findings", true]);
		expect(
			[...decided.verdict.findings.block, ...decided.verdict.findings.acknowledge].map(({ properties }) => [
				properties.id,
				properties.severity,
			]),
		).toEqual([[found.properties.id, "P1"]]);
	});

	it("counts no earlier sighting the answer does not hold standing", async () => {
		const found = sighting();
		const { run, judged } = await earlier(found);
		const written = await skipping(basisOf());
		const fallen: ReadFinding = {
			id: found.properties.id,
			standing: false,
			sightings: [],
			verified: [],
			refuted: [],
			dismissed: [],
			candidate: false,
			open: [],
			advice: [],
		};

		const decided = await read(written, stateOf([run, judged!], { findings: [fallen] }).state);

		expect([decided.verdict.status, Object.values(decided.verdict.findings).flat()]).toEqual(["passed", []]);
	});

	it("keeps a finding the answer calls dismissed when no dismissal record the round reads applies", async () => {
		const found = sighting();
		const { run, judged } = await earlier(found);
		const written = await skipping(basisOf(), { resolves: [found] });
		const dismissedByAnswer: ReadFinding = {
			id: found.properties.id,
			standing: true,
			sightings: [nameOf(run, found)],
			verified: [],
			refuted: [],
			dismissed: ["c".repeat(64)],
			candidate: false,
			open: [],
			advice: [],
		};

		const decided = await read(written, stateOf([run, judged!], { findings: [dismissedByAnswer] }).state);

		expect([decided.verdict.status, decided.verdict.blocking, decided.dismissals]).toEqual(["findings", true, []]);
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
		const standing: ReadFinding = {
			id: found.properties.id,
			standing: true,
			sightings: [nameOf(run, found)],
			verified: [judged!.id],
			refuted: [],
			dismissed: [],
			candidate: false,
			open: [],
			advice: [],
		};
		const answers = [];
		for (const order of [
			[run, judged!],
			[judged!, run],
		]) {
			const decided = await read(written, stateOf(order, { findings: [standing] }).state, {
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
		const refuted: ReadFinding = {
			id: found.properties.id,
			standing: true,
			sightings: [nameOf(run, found)],
			verified: [],
			refuted: [judged!.id],
			dismissed: [],
			candidate: false,
			open: [],
			advice: [],
		};

		const decided = await read(written, stateOf([run, judged!], { findings: [refuted] }).state);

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
		const standing = (found: StoredFinding): ReadFinding => ({
			id: found.properties.id,
			standing: true,
			sightings: [nameOf(run, found)],
			verified: [],
			refuted: [],
			dismissed: [],
			candidate: false,
			open: [],
			advice: [],
		});

		const decided = await read(written, stateOf([run], { findings: [standing(first), standing(second)] }).state);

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
		const standing = (found: StoredFinding, verified: string[]): ReadFinding => ({
			id: found.properties.id,
			standing: true,
			sightings: [nameOf(run, found)],
			verified,
			refuted: [],
			dismissed: [],
			candidate: false,
			open: [],
			advice: [],
		});
		return { findings, run, judged, standing };
	}

	it("carries no sighting of a finding the answer does not hold, though its lens record holds it", async () => {
		const { findings, run, standing } = await both(["confirmed", "confirmed"]);
		const [first] = findings;
		const written = await skipping(basisOf(), { resolves: [first!] });

		const decided = await read(written, stateOf([run], { findings: [standing(first!, [])] }).state);

		expect(decided.verdict.findings.block.map(({ properties }) => properties.id)).toEqual([first!.properties.id]);
	});

	it("gives a finding no claim the answer gave another, though one verification judged both", async () => {
		const { findings, run, judged, standing } = await both(["confirmed", "refuted"]);
		const [first, second] = findings;
		const written = await skipping(basisOf(), { resolves: [first!, second!] });

		// The answer lets the verification judge the first finding alone, so the second stays unjudged and blocks.
		const decided = await read(
			written,
			stateOf([run, judged], { findings: [standing(first!, [judged.id]), standing(second!, [])] }).state,
		);

		expect(decided.verdict.findings.block.map(({ properties }) => properties.id).sort()).toEqual(
			[first!.properties.id, second!.properties.id].sort(),
		);
	});
});

// By the owed-only round decision, a dismissal holds past a round that names a basis only against what that round
// counts, its carried sightings included.
describe("a dismissal past a round that names a basis", () => {
	// An earlier round's confirmed P1 that stands at the basis, and a state that holds it.
	async function standing() {
		const found = sighting();
		const { run, judged } = await earlier(found);
		const finding: ReadFinding = {
			id: found.properties.id,
			standing: true,
			sightings: [nameOf(run, found)],
			verified: [judged!.id],
			refuted: [],
			dismissed: [],
			candidate: false,
			open: [],
			advice: [],
		};
		const written = await skipping(basisOf(), { resolves: [found] });
		return { found, written, ...stateOf([run, judged!], { findings: [finding] }) };
	}

	it("clears the carried sighting it answered, and holds for no reader without a melian/state", async () => {
		const { found, written, state, asked } = await standing();
		const made = await dismissal(found);
		const envelopes = [...written, made];

		const decided = await read(written, state, { envelopes });

		// The dismissal must hold past the round read, whose basis is read once: its records alone, then with the round's.
		expect(asked).toHaveLength(2);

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
		["holds past a later round read at its own basis", basisCommit, false],
		["ends past a later round whose basis cannot be read", "3".repeat(40), true],
	])("%s", async (_, later, blocking) => {
		const { found, written, state } = await standing();
		const made = await dismissal(found, written);
		// Another policy fingerprint makes another round of the same basis.
		const since = await skipping(
			{ policy: basePolicy, store: { git: later } },
			{ fingerprint: "3:0123456789abcdef" },
		);

		const decided = await read(written, state, { envelopes: [...written, ...since, made] });

		expect([decided.verdict.blocking, decided.dismissals]).toEqual([blocking, blocking ? [] : [made.id]]);
	});

	it("ends past a later round whose basis policy does not load, and still decides the round read", async () => {
		const { found, written, state } = await standing();
		const made = await dismissal(found, written);
		const broken = "7".repeat(40);
		const since = await skipping({ policy: broken, store: { git: basisCommit } });
		const failing: StoredState = {
			...state,
			onBase: async () => true,
			tier: async (policy) => {
				if (policy === broken) throw new ConfigError("invalidYaml", "melian.yaml", "secret-words");
				return state.tier(policy);
			},
		};

		const decided = await read(written, failing, { envelopes: [...written, ...since, made] });

		expect([decided.verdict.status, decided.verdict.blocking, decided.dismissals]).toEqual(["findings", true, []]);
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

	it("reports a dismissal a push ended for a round it cannot read at its basis, and one it leaves undecided", async () => {
		const found = sighting();
		const { run } = await earlier(found, null);
		const open: ReadFinding = {
			id: found.properties.id,
			standing: true,
			sightings: [nameOf(run, found)],
			verified: [],
			refuted: [],
			dismissed: [],
			candidate: false,
			open: [nameOf(run, found)],
			advice: [],
		};
		const written = await skipping(basisOf(), { resolves: [found] });
		const before = await dismissal(found, [], Revision.key({ base: basePolicy, head: "6".repeat(40) } as never));
		const envelopes = [...written, before];

		const unread = await read(written, undefined, { envelopes });
		const undecided = await read(written, stateOf([run], { findings: [open] }).state, { envelopes });

		expect(reasonOf(unread.verdict)).toContain("was read from no melian/state");
		expect(reasonOf(undecided.verdict)).toContain(`leaves finding ${found.properties.id} undecided`);
		expect([unread, undecided].map(({ ended }) => ended.map(({ record }) => record))).toEqual([
			[before.id],
			[before.id],
		]);
	});

	// The coordinator's reading of the owed-only round decision: only a dismissal closes a sighting no verifier can judge,
	// and one made after the round closes it in that round too.
	it.each([
		["closes a sighting that stands with nothing judging it", 1, false, false],
		["closes nothing when it answered other lines", 2, false, true],
		["leaves a fallen sighting of its finding open", 1, true, true],
	])("%s", async (_, startLine, fallen, undecided) => {
		const found = sighting();
		const { run } = await earlier(found, null);
		const old: FindingPair = { record: "f".repeat(64), finding: "e".repeat(64) };
		const open: ReadFinding = {
			id: found.properties.id,
			standing: true,
			sightings: [nameOf(run, found)],
			verified: [],
			refuted: [],
			dismissed: [],
			candidate: false,
			open: [nameOf(run, found), ...(fallen ? [old] : [])],
			advice: [],
		};
		const written = await skipping(basisOf(), { resolves: [found] });
		const made = await dismissal(sighting("P1", "wrong-result", { startLine }), written);
		const { state } = stateOf([run], { findings: [open] });

		const decided = await read(written, state, { envelopes: [...written, made] });

		const stays = [run.id, ...(fallen ? [old.record] : [])].join(", ");
		expect([decided.verdict.status, reasonOf(decided.verdict), decided.dismissals]).toEqual(
			undecided
				? [
						"not-reviewed",
						`round ${roundOf(written)} at its basis ${basisCommit} leaves finding ${found.properties.id} undecided while ${stays} stays open`,
						[],
					]
				: ["passed", undefined, [made.id]],
		);
	});

	it("holds past a later round that leaves another finding undecided", async () => {
		const { found, written, state } = await standing();
		const other = sighting("P1", "other-result");
		const unjudged: ReadFinding = {
			id: other.properties.id,
			standing: true,
			sightings: [],
			verified: [],
			refuted: [],
			dismissed: [],
			candidate: false,
			open: [{ record: "f".repeat(64), finding: canonicalHash(other) }],
			advice: [],
		};
		const since = await skipping(basisOf(), { fingerprint: "3:0123456789abcdef" });
		const later: StoredState = {
			...state,
			answer: async (policy, envelopes) => {
				const answer = await state.answer(policy, envelopes);
				const ofSince = envelopes.some((each) => SharedRecord.parseEnvelope(each).id === roundOf(since));
				return ofSince ? new CoverageAnswer({ ...answer, findings: [...answer.findings, unjudged] }) : answer;
			},
		};
		const made = await dismissal(found, written);

		const decided = await read(written, later, { envelopes: [...written, ...since, made] });

		expect([decided.verdict.status, decided.dismissals]).toEqual(["passed", [made.id]]);
	});

	it("closes no open sighting of another finding, and is not undone by a finding no dismissal closes", async () => {
		const dismissed = sighting();
		const other = sighting("P1", "other-result");
		const cited = (await pairs()).entries("src/a.ts");
		const run = records().lens(
			{ name: "correctness", version: "0123456789ab", level: "careful", request: "a".repeat(64), probe: false },
			{ status: "done", model: "fake/heavy" },
			[dismissed, other].map((finding) => ({ finding, cited: [cited] })),
		);
		const unjudged = (found: StoredFinding, open: boolean): ReadFinding => ({
			id: found.properties.id,
			standing: true,
			sightings: [nameOf(run, found)],
			verified: [],
			refuted: [],
			dismissed: [],
			candidate: false,
			open: open ? [nameOf(run, found)] : [],
			advice: [],
		});
		const written = await skipping(basisOf(), { resolves: [dismissed, other] });
		const envelopes = [...written, await dismissal(dismissed, written)];
		const at = (open: boolean) =>
			read(written, stateOf([run], { findings: [unjudged(dismissed, true), unjudged(other, open)] }).state, {
				envelopes,
			});

		const undecided = await at(true);
		expect([undecided.verdict.status, reasonOf(undecided.verdict)]).toEqual([
			"not-reviewed",
			`round ${roundOf(written)} at its basis ${basisCommit} leaves finding ${other.properties.id} undecided while ${run.id} stays open`,
		]);
		const decided = await at(false);
		expect(decided.verdict.findings.block.map(({ properties }) => properties.id)).toEqual([other.properties.id]);
	});

	it("counts none of the round's own sightings its account leaves out, though the answer holds them standing", async () => {
		const found = sighting();
		const { run } = await earlier(found, null);
		const written = await skipping(basisOf(), {
			counted: [run],
			filled: "ran",
			extra: [{ name: "lens.correctness", status: "failed", reason: "ended", cause: "timeout" }],
		});
		const standing: ReadFinding = {
			id: found.properties.id,
			standing: true,
			sightings: [nameOf(run, found)],
			verified: [],
			refuted: [],
			dismissed: [],
			candidate: true,
			open: [nameOf(run, found)],
			advice: [],
		};

		const { verdict } = await read(written, stateOf([], { findings: [standing] }).state);

		expect([verdict.notRun.map(({ name }) => name), Object.values(verdict.findings).flat()]).toEqual([
			["lens.correctness"],
			[],
		]);
	});

	it("reads a round its records cannot stand for as reading nothing at a basis", async () => {
		const { written, state } = await standing();

		const { verdict: _, ...rest } = await read(written, state, { envelopes: written.slice(1) });

		expect(rest).toEqual({ at: tip, basis: null, dismissals: [], ended: [] });
	});
});

// By the owed-only round decision each standing sighting is judged on its own, at the severity its record holds. One
// lens can sight a finding more than once, and no order of the records decides which counts.
describe("a finding one lens sighted more than once", () => {
	type Outcome = "confirmed" | "refuted";
	const standing = (names: FindingPair[], verified: string[], refuted: string[] = []): ReadFinding => ({
		id: sighting().properties.id,
		standing: true,
		sightings: [...names].sort((a, b) => (a.record < b.record ? -1 : 1)),
		verified: [...verified].sort(),
		refuted: [...refuted].sort(),
		dismissed: [],
		candidate: false,
		open: [],
		advice: [],
	});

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
			const of = (outcome: Outcome) => [
				...(left[1] === outcome ? [one.judged!.id] : []),
				...(right[1] === outcome ? [other.judged!.id] : []),
			];
			const seen = (each: Severity) => sighting(each, "wrong-result", { lens });
			const answered: ReadFinding = {
				...standing(
					[nameOf(one.run, seen(left[0])), nameOf(other.run, seen(right[0]))],
					of("confirmed"),
					// The reader lists a refutation only when nothing confirms the finding.
					of("confirmed").length > 0 ? [] : of("refuted"),
				),
				id: seen("P1").properties.id,
			};
			const written = await skipping(basisOf(), { resolves: [seen("P1")] });
			const held = [one.run, one.judged!, other.run, other.judged!];

			const { verdict } = await read(written, stateOf(held, { findings: [answered] }).state);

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
		const answered = standing([nameOf(before.run, quick)], [before.judged!.id]);

		const { verdict } = await read(written, stateOf([before.run, before.judged!], { findings: [answered] }).state);

		expect(reasonOf(verdict)).toBeUndefined();
		expect(blocked(verdict)).toEqual([quick.properties.id]);
	});

	it("admits no own sighting its account dropped for a source its basis carries", async () => {
		const quick = sighting("P1", "wrong-result", { level: "quick" });
		const dropped = sighting("P1", "other-result", { level: "quick" });
		const before = await earlier(quick, "confirmed", { level: "quick" });
		const own = await earlier(dropped, null, { level: "quick", request: "c", decided: true });
		const written = await ranRound([own.run], []);
		const answered = standing([nameOf(before.run, quick)], [before.judged!.id]);

		const { verdict } = await read(written, stateOf([before.run, before.judged!], { findings: [answered] }).state);

		expect(reasonOf(verdict)).toBeUndefined();
		expect(blocked(verdict)).toEqual([quick.properties.id]);
	});

	it("keeps an earlier confirmed P1 when the round's own run reports it again as a refuted P3", async () => {
		const before = await earlier(sighting("P1"));
		const own = await earlier(sighting("P3"), "refuted", { request: "c", decided: true });
		const written = await ranRound([own.run, own.judged!], [source("careful")]);
		const answered = standing(
			[nameOf(before.run, sighting("P1")), nameOf(own.run, sighting("P3"))],
			[before.judged!.id],
		);

		const { verdict } = await read(written, stateOf([before.run, before.judged!], { findings: [answered] }).state);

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
	async function judgement(shown: SharedRecord[], judgements: Judgement[], key: string) {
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
					version: verifierVersion,
					...(lowered === undefined ? {} : { lowered }),
				},
				cited: [cited],
			})),
			dismissals: [],
			outcomes: [],
			check: { name: "verifier", status: "ran", version: verifierVersion },
		});
	}
	// Each finding as its reports merge, which is what a round's fingerprint covers.
	const merged = (found: StoredFinding[]) =>
		mergeSightings(
			found,
			[],
			found.map(({ properties }) => properties.source),
			new Map(),
			[],
		).map((each) => each.toJSON());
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
				merged([serious, planned, other]),
			);

			const { verdict } = await read(written, stateOf([]).state);

			expect([reasonOf(verdict), blocked(verdict)]).toEqual([undefined, [serious.properties.id]]);
			const { source: spoken, verification } = verdict.findings.block[0]!.properties;
			expect([spoken, verification?.verdict]).toEqual([stands.properties.source, "confirmed"]);
		},
	);

	// Reads a round whose basis holds `held`, with the finding standing in each of `names`.
	async function carrying(
		held: SharedRecord[],
		names: FindingPair[],
		verified: SharedRecord[],
		extra: SharedRecord[] = [],
		reports = [serious],
		refuted: SharedRecord[] = [],
	) {
		const written = await skipping(basisOf(), { resolves: merged(reports) });
		const answered = standing(
			names,
			verified.map(({ id }) => id),
			refuted.map(({ id }) => id),
		);
		return (
			await read(written, stateOf([...held, ...extra], { findings: [answered] }).state, {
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

		const verdict = await carrying(
			[run, judged],
			[nameOf(run, serious), nameOf(run, mild)],
			[judged],
			[],
			[serious, mild],
		);

		expect(shownAs(verdict)).toEqual([["advisory", "P3", "confirmed"]]);
	});

	it.each([[["a", "b"]], [["b", "a"]]])(
		"lowers one of two alike reports by its own claim alone, whatever the order: %s",
		async (keys) => {
			const [one, two] = [await seen([serious], "a"), await seen([serious], "b")];
			const lowered = { from: "P1", to: "P3", reason: "Mild." } as const;
			const less = await judgement([one!], [{ found: serious, verdict: "confirmed", lowered }], keys[0]!);
			const full = await judgement([two!], [{ found: serious, verdict: "confirmed" }], keys[1]!);
			const names = [nameOf(one!, serious), nameOf(two!, serious)];

			for (const held of [
				[one!, less, two!, full],
				[two!, full, one!, less],
			])
				expect(shownAs(await carrying(held, names, [less, full]))).toEqual([["block", "P1", "confirmed"]]);
		},
	);

	it("applies a claim to each text it names, and a confirmation before a refutation of the same text", async () => {
		const [one, two] = [await seen([serious], "a"), await seen([serious], "b")];
		const lowered = { from: "P1", to: "P3", reason: "Mild." } as const;
		const both = await judgement([one!, two!], [{ found: serious, verdict: "confirmed", lowered }], "c");
		const names = [nameOf(one!, serious), nameOf(two!, serious)];
		expect(shownAs(await carrying([one!, two!, both], names, [both]))).toEqual([["advisory", "P3", "confirmed"]]);

		const refuted = await judgement([one!], [{ found: serious, verdict: "refuted" }], "d");
		const confirmed = await judgement([one!], [{ found: serious, verdict: "confirmed" }], "e");
		for (const held of [
			[one!, refuted, confirmed],
			[one!, confirmed, refuted],
		])
			expect(shownAs(await carrying(held, [nameOf(one!, serious)], [confirmed]))).toEqual([
				["block", "P1", "confirmed"],
			]);
	});

	it("counts no confirmation the answer leaves out, as of an earlier verifier, beside the refutation it lists", async () => {
		const run = await seen([serious], "a");
		const lapsed = await judgement([run], [{ found: serious, verdict: "confirmed" }], "b");
		const refuted = await judgement([run], [{ found: serious, verdict: "refuted" }], "c");

		const verdict = await carrying([run, lapsed, refuted], [nameOf(run, serious)], [], [], [serious], [refuted]);

		expect(shownAs(verdict)).toEqual([["refuted", "P1", "refuted"]]);
	});

	it("counts a refutation the answer leaves out beside a dismissal of another finding, not beside one of its own", async () => {
		const mild = sighting("P3");
		const [one, two] = [await seen([serious], "a"), await seen([mild], "b")];
		const refuted = await judgement([one!], [{ found: serious, verdict: "refuted" }], "c");
		const confirmed = await judgement([two!], [{ found: mild, verdict: "confirmed" }], "d");
		const held = [one!, refuted, two!, confirmed];
		const names = [nameOf(one!, serious), nameOf(two!, mild)];
		const of = (found: StoredFinding) => dismissal(found);

		const another = await carrying(held, names, [confirmed], [await of(sighting("P1", "other-result"))]);
		expect(shownAs(another)).toEqual([["advisory", "P3", "confirmed"]]);
		// It answered other lines, so it closes nothing here, and the P1 reads unjudged.
		const own = await carrying(
			held,
			names,
			[confirmed],
			[await of(sighting("P1", "wrong-result", { startLine: 9 }))],
		);
		expect(shownAs(own)).toEqual([["block", "P1", undefined]]);
	});

	// By the maintainer's ruling "901 quick stays advice", a report from a level no verifier follows needs no judgement and
	// stays capped at advisory. The answer lists it in `advice`, and leaves the finding decided.
	describe("beside a report that is advice", () => {
		const quick = sighting("P1", "wrong-result", { level: "quick" });
		const advising = (names: FindingPair[], advice: FindingPair[], verified: SharedRecord[] = []): ReadFinding => ({
			...standing(
				names,
				verified.map(({ id }) => id),
			),
			advice,
		});
		const readWith = async (
			held: SharedRecord[],
			finding: ReadFinding,
			own: SharedRecord[] = [],
			producers: { check: string; version: string }[] = [],
		) => {
			const reports = [serious, quick];
			const written =
				own.length === 0
					? await skipping(basisOf(), { resolves: merged([quick]) })
					: await ranRound(own, producers, merged(reports));
			return (await read(written, stateOf(held, { findings: [finding] }).state)).verdict;
		};

		it("caps it at advisory, and a refutation the answer does not count changes nothing", async () => {
			const { run, judged } = await earlier(quick, "refuted", { level: "quick" });

			const verdict = await readWith([run, judged!], advising([nameOf(run, quick)], [nameOf(run, quick)]));

			expect([reasonOf(verdict), shownAs(verdict)]).toEqual([undefined, [["advisory", "P1", undefined]]]);
		});

		// The round's own verifier was asked about the finding, which holds a deeper report beside the advice.
		it.each([
			["refuted", "findings", [["advisory", "P1", "refuted"]]],
			["confirmed", "findings", [["block", "P1", "confirmed"]]],
			[null, "not-reviewed", [["block", "P1", undefined]]],
		] as const)("owes a judgement of the round's own deeper report alone, %s", async (outcome, status, shown) => {
			const { run } = await earlier(quick, null, { level: "quick" });
			const deeper = await seen([serious], "c");
			const cited = (await pairs()).entries("src/a.ts");
			const { id } = serious.properties;
			const judged = records().verification("e".repeat(64), {
				shown: [deeper],
				claims:
					outcome === null
						? []
						: [
								{
									id,
									source: serious.properties.source,
									verification: {
										verdict: outcome,
										reason: outcome,
										executor: "llm",
										model: "fake/heavy",
										version: verifierVersion,
									},
									cited: [cited],
								},
							],
				dismissals: [],
				outcomes: [{ candidate: id, members: [id], outcome: { status: "done", model: "fake/heavy" } }],
				check: { name: "verifier", status: "ran", version: verifierVersion },
			});
			const names = [nameOf(run, quick), nameOf(deeper, serious)];

			const verdict = await readWith(
				[run],
				advising(names, [nameOf(run, quick)]),
				[deeper, judged],
				[source("careful")],
			);

			expect([verdict.status, reasonOf(verdict), shownAs(verdict)]).toEqual([status, undefined, shown]);
		});

		it("counts a refutation of a deeper report that the answer leaves out because of the advice", async () => {
			const { run } = await earlier(quick, null, { level: "quick" });
			const deeper = await earlier(serious, "refuted", { request: "c" });
			const names = [nameOf(run, quick), nameOf(deeper.run, serious)];
			const written = await skipping(basisOf(), { resolves: merged([quick, serious]) });
			const held = [run, deeper.run, deeper.judged!];

			const { verdict } = await read(
				written,
				stateOf(held, { findings: [advising(names, [nameOf(run, quick)])] }).state,
			);

			expect([reasonOf(verdict), shownAs(verdict)]).toEqual([undefined, [["advisory", "P1", "refuted"]]]);
		});

		// The level of a careful run a policy left without a verifier, so nothing but `advice` caps what it reports.
		it("caps no report of another run that wrote the same text", async () => {
			const one = await earlier(sighting(), null);
			const other = await earlier(sighting(), null, { request: "c" });
			const names = [nameOf(one.run, sighting()), nameOf(other.run, sighting())];
			const written = await skipping(basisOf(), { resolves: [sighting()] });

			const answered = advising(names, [names[0]!]);
			const { verdict } = await read(written, stateOf([one.run, other.run], { findings: [answered] }).state);

			expect([reasonOf(verdict), shownAs(verdict)]).toEqual([undefined, [["block", "P1", undefined]]]);
		});

		it("caps no other report of the finding in the same run", async () => {
			const cited = [(await pairs()).entries("src/a.ts")];
			const run = records().lens(
				{ name: "correctness", version: "0123456789ab", level: "careful", request: "a".repeat(64), probe: false },
				{ status: "done", model: "fake/heavy" },
				[sighting("P3"), sighting("P1")].map((finding) => ({ finding, cited })),
				undefined,
			);
			const names = [nameOf(run, sighting("P3")), nameOf(run, sighting("P1"))];
			const written = await skipping(basisOf(), { resolves: [sighting()] });

			const answered = advising(names, [names[0]!]);
			const { verdict } = await read(written, stateOf([run], { findings: [answered] }).state);

			expect([reasonOf(verdict), shownAs(verdict)]).toEqual([undefined, [["block", "P1", undefined]]]);
		});

		// Every report a lens makes gives its failure scenario, and a record's shape does not require one.
		it("caps no report that makes no claim", async () => {
			const { failureScenario: _, ...properties } = sighting().properties;
			const bare = { ...sighting(), properties };
			const { run } = await earlier(bare, null);
			const written = await skipping(basisOf(), { resolves: [bare] });

			const answered = standing([nameOf(run, bare)], []);
			const { verdict } = await read(written, stateOf([run], { findings: [answered] }).state);

			expect([reasonOf(verdict), shownAs(verdict)]).toEqual([undefined, [["block", "P1", undefined]]]);
		});

		it.each([true, false])(
			"never stands before a judged report of its own producer, its record first: %s",
			async (first) => {
				const judged = await earlier(quick, "confirmed", { level: "quick" });
				let advice: SharedRecord;
				for (let request = 0; ; request++) {
					const other = await earlier(quick, null, {
						level: "quick",
						request: request.toString(16).padStart(8, "b"),
					});
					advice = other.run;
					if (advice.id < judged.run.id === first) break;
				}
				const names = [nameOf(judged.run, quick), nameOf(advice, quick)];

				const verdict = await readWith(
					[judged.run, judged.judged!, advice],
					advising(names, [nameOf(advice, quick)], [judged.judged!]),
				);

				expect(shownAs(verdict)).toEqual([["block", "P1", "confirmed"]]);
			},
		);
	});

	it("reads a round with two sightings of one finding not reviewed when it has no checkout to decide under", async () => {
		const { one, other } = await pair(true, ["P1", "confirmed"], ["P3", "confirmed"]);
		const names = [nameOf(one.run, sighting("P1")), nameOf(other.run, sighting("P3"))];
		const written = await skipping(basisOf(), { resolves: [sighting()] });
		const answered = standing(names, [one.judged!.id, other.judged!.id]);
		const { state } = stateOf([one.run, one.judged!, other.run, other.judged!], { findings: [answered] });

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
		const answered: ReadFinding = {
			id: near.properties.id,
			standing: true,
			sightings: [nameOf(one.run, near), nameOf(other.run, far)],
			verified: [one.judged!.id, other.judged!.id],
			refuted: [],
			dismissed: [],
			candidate: false,
			open: [],
			advice: [],
		};
		const { state } = stateOf([one.run, one.judged!, other.run, other.judged!], { findings: [answered] });

		const decided = await read(written, state, { envelopes: [...written, await dismissal(near)] });

		expect([decided.verdict.blocking, decided.dismissals]).toEqual([true, []]);
	});

	// The round read carries nothing of the finding but its dismissed sighting; a later round, at another basis commit,
	// carries `later` too.
	it.each([
		["on other lines", { startLine: 2 }, ""],
		["for another trigger", {}, "another line"],
	])("ends a dismissal past a later round that carries the finding %s", async (_, where, trigger) => {
		const found = sighting();
		const { run, judged } = await earlier(found);
		const later = Finding.from(sighting("P1", "wrong-result", where)).toJSON();
		const since = Finding.from({
			...later,
			properties: {
				...later.properties,
				...(trigger === "" ? {} : { trigger: { file: "src/a.ts", index: 0, snippet: trigger } }),
			},
		} as StoredFinding).toJSON();
		const again = await earlier(since, "confirmed", { request: "d" });
		const second = "7".repeat(40);
		const finding = (names: FindingPair[], verified: string[]): ReadFinding => ({
			id: found.properties.id,
			standing: true,
			sightings: names,
			verified,
			refuted: [],
			dismissed: [],
			candidate: false,
			open: [],
			advice: [],
		});
		const written = await skipping(basisOf(), { resolves: [found] });
		const round = await skipping({ policy: basePolicy, store: { git: second } }, { resolves: [found] });
		const first = stateOf([run, judged!], { findings: [finding([nameOf(run, found)], [judged!.id])] }).state;
		const state: StoredState = {
			...first,
			at: async (commit) =>
				commit === second ? [again.run, again.judged!].map((record) => record.toJSON()) : first.at(commit),
			answer: async (policy, envelopes) =>
				envelopes.some((each) => SharedRecord.parseEnvelope(each).id === again.run.id)
					? answerOf({ findings: [finding([nameOf(again.run, since)], [again.judged!.id])] })
					: first.answer(policy, envelopes),
		};
		const made = await dismissal(found, written);

		const alone = await read(written, state, { envelopes: [...written, made] });
		expect([alone.verdict.blocking, alone.dismissals]).toEqual([false, [made.id]]);
		const decided = await read(written, state, { envelopes: [...written, ...round, made] });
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

		// Two rounds, each the answer at its basis and the answer with its own records.
		expect(asked).toHaveLength(4);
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
		const finding: ReadFinding = {
			id: found.properties.id,
			standing: true,
			sightings: [nameOf(run, found)],
			verified: [judged!.id],
			refuted: [],
			dismissed: [],
			candidate: false,
			open: [],
			advice: [],
		};
		const failed = (error: Error) => {
			vi.spyOn(Lens, "everywhere").mockRejectedValueOnce(error);
			const { state } = stateOf([run, judged!], { findings: [finding] });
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
