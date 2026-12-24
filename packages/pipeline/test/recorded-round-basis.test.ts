import { rmSync } from "node:fs";
import {
	type AccountPayloadV4,
	Changeset,
	defaultConfig,
	everyRecordCounts,
	Finding,
	LevelBand,
	type RecordEnvelope,
	type RepositorySource,
	SharedRecord,
	type StoredFinding,
	TierAccount,
	type Verdict,
} from "@melian-agent/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configsFor } from "../src/configurations.ts";
import { CoverageAnswer, type ReadFinding, type ReadRow } from "../src/coverage-reader.ts";
import { TreePairs } from "../src/file-coverage.ts";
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

beforeEach(async () => {
	for (const [key, value] of Object.entries(isolatedGitEnv)) vi.stubEnv(key, value);
	repo = baseAndHead({ "src/a.ts": lines("export const a = 1;") }, { "src/a.ts": lines("export const a = 2;") });
	changeset = await Changeset.resolve(repo, "main...feature");
	basePolicy = changeset.revision.base;
});

afterEach(() => {
	vi.unstubAllEnvs();
	rmSync(repo, { recursive: true, force: true });
});

const records = () => ReviewRecords.of(changeset.id, changeset.revision);
const tier = () =>
	TierAccount.of({ ...defaultConfig, tiers: { relay: ["lens.correctness"] } }, "relay", {
		loaded: ["correctness"],
		selected: [{ name: "correctness", covers: ["src/a.ts"], band: LevelBand.of(undefined) }],
	});

const sighting = (severity: "P1" | "P3" = "P1", rule = "wrong-result"): StoredFinding =>
	Finding.create({
		rule,
		message: "Wrong result",
		file: "src/a.ts",
		startLine: 1,
		snippet: "export const a = 2;",
		occurrence: 0,
		severity,
		cause: "introduced",
		source: { check: "lens.correctness", version: "0123456789ab@careful" },
		failureScenario: "It returns the wrong result.",
		explanation: { what: "Wrong", whyHere: "Here", whatToDo: "Fix it" },
	}).toJSON();

// An earlier round's lens run that sighted `found`, and the verification that judged it, as the basis holds them.
async function earlier(found: StoredFinding, outcome: "confirmed" | "refuted" | null = "confirmed") {
	const cited = (await TreePairs.ofChange(changeset)).entries("src/a.ts");
	const run = records().lens(
		{ name: "correctness", version: "0123456789ab", level: "careful", request: "a".repeat(64), probe: false },
		{ status: "done", model: "fake/heavy" },
		[{ finding: found, cited: [cited] }],
	);
	if (outcome === null) return { run, judged: undefined };
	const judged = records().verification("b".repeat(64), {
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
		extra?: { name: string; status: "skipped"; reason: string; cause: "triage" }[];
		resolves?: StoredFinding[];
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
		producers: [],
		resolutionPolicy: fingerprint,
	});
	return [...counted, account, records().round([...counted, account], undefined, [], [])];
}

const atBasis = { policy: "", store: { git: basisCommit } };
const basisOf = () => ({ ...atBasis, policy: basePolicy });

type Answered = { rows?: ReadRow[]; findings?: ReadFinding[]; mergeBases?: "one" | "none" };
const answerOf = (fields: Answered) =>
	new CoverageAnswer({
		revision: "r",
		mergeBases: fields.mergeBases ?? "one",
		rows: fields.rows ?? [],
		findings: fields.findings ?? [],
		candidates: [],
		stoppedShort: 0,
		legacyDismissals: 0,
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
	fields: { policy?: RepositorySource; envelopes?: readonly SharedRecord[] } = {},
): Promise<RecordedRead> {
	const round = written.find((record) => record.kind === "round")!.id;
	return RecordedRound.of(
		(fields.envelopes ?? written).map((record) => record.toJSON()),
		round,
		everyRecordCounts,
	).read({
		revision: changeset.revision,
		config: defaultConfig,
		repoRoot: repo,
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
			`round ${roundOf(written)} names policy commit ${off} for its basis, which is not on the history of the base ${baseTip}`,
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

	it("reads a round whose answer leaves an earlier round's sighting open not reviewed, and its own open sightings to it", async () => {
		const found = sighting();
		const { run } = await earlier(found, null);
		const written = await skipping(basisOf());
		const fallen = "f".repeat(64);
		const open = (record: string, ...others: string[]): ReadFinding => ({
			id: found.properties.id,
			standing: true,
			sightings: [record],
			verified: [],
			refuted: [],
			dismissed: [],
			candidate: true,
			open: [record, ...others],
		});

		const earlierOpen = await read(written, stateOf([run], { findings: [open(run.id, fallen)] }).state);
		expect([earlierOpen.verdict.status, reasonOf(earlierOpen.verdict)]).toEqual([
			"not-reviewed",
			`round ${roundOf(written)} at its basis ${basisCommit} leaves finding ${found.properties.id} undecided while ${run.id}, ${fallen} stays open`,
		]);

		const ownOpen = await read(written, stateOf([], { findings: [open(roundOf(written))] }).state);
		expect(reasonOf(ownOpen.verdict)).toBeUndefined();
	});

	it("fails a round on an earlier round's confirmed P1 that stands at its basis, on a file it owed nothing", async () => {
		const found = sighting();
		const { run, judged } = await earlier(found);
		const written = await skipping(basisOf(), { resolves: [found] });
		const standing: ReadFinding = {
			id: found.properties.id,
			standing: true,
			sightings: [run.id],
			verified: [judged!.id],
			refuted: [],
			dismissed: [],
			candidate: false,
			open: [],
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
			sightings: [run.id],
			verified: [],
			refuted: [],
			dismissed: ["c".repeat(64)],
			candidate: false,
			open: [],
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
			sightings: [run.id],
			verified: [judged!.id],
			refuted: [],
			dismissed: [],
			candidate: false,
			open: [],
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
			sightings: [run.id],
			verified: [],
			refuted: [judged!.id],
			dismissed: [],
			candidate: false,
			open: [],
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
		const cited = (await TreePairs.ofChange(changeset)).entries("src/a.ts");
		const run = records().lens(
			{ name: "correctness", version: "0123456789ab", level: "careful", request: "a".repeat(64), probe: false },
			{ status: "done", model: "fake/heavy" },
			[first, second].map((finding) => ({ finding, cited: [cited] })),
		);
		const written = await skipping(basisOf(), { resolves: [first, second] });
		const standing = (found: StoredFinding): ReadFinding => ({
			id: found.properties.id,
			standing: true,
			sightings: [run.id],
			verified: [],
			refuted: [],
			dismissed: [],
			candidate: false,
			open: [],
		});

		const decided = await read(written, stateOf([run], { findings: [standing(first), standing(second)] }).state);

		expect(decided.verdict.findings.block.map(({ properties }) => properties.id).sort()).toEqual(
			[first.properties.id, second.properties.id].sort(),
		);
	});

	it("carries no static check's sighting, since every round runs its checks again", async () => {
		const found = Finding.create({
			rule: "lint/style",
			message: "Lint",
			file: "src/a.ts",
			startLine: 1,
			snippet: "export const a = 2;",
			occurrence: 0,
			severity: "P1",
			cause: "introduced",
			source: { check: "static.biome", version: "2.0.0" },
			explanation: { what: "Lint", whyHere: "Here", whatToDo: "Fix it" },
		}).toJSON();
		const check = records().check(
			"c".repeat(64),
			{ name: "static.biome", status: "ran", version: "2.0.0", findings: 1, notes: [] },
			[found],
		);
		const written = await skipping(basisOf());
		const standing: ReadFinding = {
			id: found.properties.id,
			standing: true,
			sightings: [check.id],
			verified: [],
			refuted: [],
			dismissed: [],
			candidate: false,
			open: [],
		};

		const decided = await read(written, stateOf([check], { findings: [standing] }).state);

		expect([decided.verdict.status, reasonOf(decided.verdict)]).toEqual(["passed", undefined]);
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
		const cited = (await TreePairs.ofChange(changeset)).entries("src/a.ts");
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
			sightings: [run.id],
			verified,
			refuted: [],
			dismissed: [],
			candidate: false,
			open: [],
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
