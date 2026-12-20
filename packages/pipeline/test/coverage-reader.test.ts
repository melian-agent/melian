import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	Changeset,
	canonicalJson,
	DirectoryRecordStore,
	dismissalPayloadSchema,
	everyRecordCounts,
	type FileEntries,
	Finding,
	Lens,
	type LensPayload,
	LevelBand,
	lensPayloadSchema,
	type ModelRoute,
	type RecordEnvelope,
	RecordSet,
	Revision,
	reviewPayloads,
	SharedRecord,
	StandardsReading,
	type StoredFinding,
	snippetHash,
} from "@melian-agent/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	CoverageAnswer,
	CoverageReader,
	type MergeBases,
	PresentChange,
	type ReadFinding,
	type ReadRow,
} from "../src/coverage-reader.ts";
import { TreePairs } from "../src/file-coverage.ts";
import { reopens, type SharedDismissal, sharedDismissalHolds } from "../src/findings.ts";
import { diffRowsDigest, reviewFiles } from "../src/lens-tools.ts";
import { PolicyDigest } from "../src/policy-digest.ts";
import type { LensRunOutcome } from "../src/review-records.ts";
import { ReviewRecords } from "../src/review-records.ts";
import { baseAndHead, commit, gitIn, removeRepository } from "./fixtures/repo.ts";

// Each file's object at the base and the head, by one hex digit, `null` where the side holds no such path; a digit
// followed by `!` names an executable file.
type World = Readonly<Record<string, readonly [string | null, string | null]>>;
type Sides = { readonly base: string; readonly head: string };

const changeset = "pr.1";
const base = "0".repeat(40);
const at = (head: string): Sides => ({ base, head: head.repeat(40) });
const R1 = at("b");
const R2 = at("c");
const blob = (digit: string) => ({ mode: digit.endsWith("!") ? "100755" : "100644", oid: digit[0]!.repeat(40) });
const side = (digit: string | null) => (digit === null ? null : blob(digit));
const entries = (world: World, path: string): FileEntries => ({
	path,
	base: side(world[path]?.[0] ?? null),
	head: side(world[path]?.[1] ?? null),
});
const rowsOf = (world: World, path: string) =>
	createHash("sha256")
		.update(JSON.stringify([path, world[path]]))
		.digest("hex");
// Each path's pair, a path `renamed` names read at the base under the old path it names, as `TreePairs.ofChange` reads it.
const pairs = (world: World, paths: readonly string[], renamed: Readonly<Record<string, string>> = {}) =>
	TreePairs.from(
		Object.fromEntries(
			paths.map((path) => {
				const tree = (at: string, digit: string | null) => (digit === null ? null : { path: at, ...blob(digit) });
				const old = renamed[path] ?? path;
				return [path, { base: tree(old, world[old]?.[0] ?? null), head: tree(path, world[path]?.[1] ?? null)! }];
			}),
		),
	);

let repo: string;
let correctness: Lens;
let security: Lens;
const route: ModelRoute = { model: "fake/heavy" };
const digestOf = (lens: Lens, fields: { floor?: "skip" | "quick" | "careful" | "deep"; route?: ModelRoute } = {}) =>
	PolicyDigest.of({
		lens,
		band: LevelBand.of(undefined, fields.floor ?? "careful"),
		applying: ["correctness", "trust-boundary"],
		standards: StandardsReading.from([]),
		lensRoute: fields.route ?? route,
		models: {},
	});

beforeAll(async () => {
	repo = baseAndHead({ "a.ts": "1\n" }, { "a.ts": "2\n" });
	const loaded = await Lens.load(repo, { kind: "revision", commit: "main" }, ["a.ts"]);
	correctness = loaded.find((lens) => lens.name === "correctness")!;
	security = loaded.find((lens) => lens.name === "trust-boundary")!;
});
afterAll(() => removeRepository(repo));

const byName = (name: string) => (name === "trust-boundary" ? security : correctness);

// The review's lenses over every file, each digest by lens name unless `digests` names another.
const lenses = (names = ["correctness"], digests: Record<string, PolicyDigest | undefined> = {}) => ({
	lenses: () => names.map(byName),
	digest: (key: string, lens: Pick<Lens, "name" | "version">) =>
		Object.hasOwn(digests, `${key} ${lens.name}`) ? digests[`${key} ${lens.name}`] : digestOf(byName(lens.name)),
});

function finding(
	file: string,
	options: {
		rule?: string;
		lens?: string;
		version?: string;
		level?: string;
		evidence?: readonly string[];
		causes?: readonly string[];
	} = {},
): StoredFinding {
	const lens = options.lens ?? "correctness";
	return Finding.create({
		rule: options.rule ?? "wrong-result",
		message: "Wrong result",
		file,
		startLine: 1,
		snippet: "x",
		occurrence: 0,
		severity: "P1",
		cause: "introduced",
		source: {
			check: `lens.${lens}`,
			version: `${options.version ?? byName(lens).version}@${options.level ?? "careful"}`,
		},
		explanation: { what: "Wrong", whyHere: "Here", whatToDo: "Fix it" },
		...(options.evidence === undefined && options.causes === undefined
			? {}
			: {
					evidence: [
						...(options.evidence ?? []).map((file) => ({ file, role: "context" as const })),
						...(options.causes ?? []).map((file) => ({ file, role: "cause" as const })),
					].map((location) => ({ ...location, startLine: 1, revision: "head" as const, snippet: "y" })),
				}),
	}).toJSON();
}
const injection = (file: string, lens = "trust-boundary") => finding(file, { rule: "melian/injection-attempt", lens });

let requests = 0;
type Run = {
	readonly sides?: Sides;
	readonly world: World;
	readonly lens?: string;
	readonly level?: "quick" | "careful";
	readonly shown?: readonly string[];
	readonly whole?: readonly string[];
	readonly policy?: (path: string) => string | null;
	readonly sightings?: readonly StoredFinding[];
	readonly outcome?: LensRunOutcome;
	readonly check?: "ran" | "failed" | null;
	readonly model?: string;
	readonly lineage?: null;
	readonly coverageVersion?: number;
	readonly mergeBases?: number;
	readonly version?: string;
	readonly budgetEnded?: boolean | "outcome" | "check";
	readonly changeset?: string;
	// Each shown path a rename brought from the old path given, whose base the run was shown there.
	readonly renamed?: Readonly<Record<string, string>>;
};

// A lens run's record as the review writes it, its sightings citing their files at the run's world.
function run(fields: Run): SharedRecord {
	const name = fields.lens ?? "correctness";
	const level = fields.level ?? "careful";
	const version = fields.version ?? byName(name).version;
	const shown = fields.shown ?? ["a.ts"];
	const ended = fields.budgetEnded ? { budget: "tools" as const, limit: 9, tokens: 1, tools: 9 } : undefined;
	const lens = byName(name);
	const ends = (side: "outcome" | "check") =>
		ended === undefined || fields.budgetEnded === (side === "outcome" ? "check" : "outcome")
			? {}
			: { budgetEnded: ended };
	return ReviewRecords.of(fields.changeset ?? changeset, fields.sides ?? R1).lens(
		{ name, version, level, request: (++requests).toString(16).padStart(64, "0"), probe: false },
		fields.outcome ?? { status: "done", model: "fake/heavy", ...ends("outcome") },
		(fields.sightings ?? []).map((each) => ({
			finding: each,
			cited: Finding.from(each)
				.cited()
				.map((path) => entries(fields.world, path)),
		})),
		fields.check === null
			? undefined
			: {
					name: `lens.${name}`,
					status: fields.check ?? "ran",
					version,
					level,
					...ends("check"),
					...(fields.lineage === null
						? {}
						: { lineage: { model: fields.model ?? "fake/heavy", by: "melian.yaml", outside: false } }),
				},
		{
			coverageVersion: fields.coverageVersion ?? 1,
			mergeBases: fields.mergeBases ?? 1,
			shown: shown.map((path) => ({
				...entries(fields.world, path),
				...(fields.renamed?.[path] === undefined
					? {}
					: { base: side(fields.world[fields.renamed[path]]?.[0] ?? null) }),
				rows: rowsOf(fields.world, path),
				whole: (fields.whole ?? shown).includes(path),
				policy: fields.policy === undefined ? digestOf(lens).value : fields.policy(path),
			})),
		},
	);
}

// A record as an earlier payload version stored it, from this version's record with `payload` laid over its own.
const older = (record: SharedRecord, payload: (stored: Record<string, unknown>) => object) =>
	SharedRecord.parse(
		{
			...record.toJSON(),
			payload: { ...(record.payload as object), ...payload(record.payload as Record<string, unknown>) },
		},
		reviewPayloads,
	);
const lensV3 = (record: SharedRecord) =>
	older(record, (stored) => ({
		v: 3,
		delivery: null,
		sightings: (stored.sightings as { finding: unknown }[]).map(({ finding }) => finding),
	}));

// A version 3 lens record main's writer stored at 7b247773f, filed under this file's changeset: its payload is as written.
const mainV3 = (sighted: boolean) => {
	const { records } = JSON.parse(
		readFileSync(new URL("./fixtures/records-v3-main/recorded.json", import.meta.url), "utf8"),
	) as { records: RecordEnvelope[] };
	const record = records.find(
		({ kind, payload }) => kind === "lens" && (payload as { sightings: unknown[] }).sightings.length > 0 === sighted,
	)!;
	return SharedRecord.parse({ ...record, changeset }, reviewPayloads);
};

const verificationV3 = (record: SharedRecord) =>
	older(record, (stored) => ({
		v: 3,
		claims: (stored.claims as { cited: unknown }[]).map(({ cited: _, ...claim }) => claim),
	}));

const round = (sides: Sides, read: readonly SharedRecord[]) =>
	ReviewRecords.of(changeset, sides).round(read, undefined, [], []);
// Lens runs with the round of their revision that names them.
const reviewed = (...runs: SharedRecord[]) => [...runs, round(Revision.parseKey(runs[0]!.revision!)!, runs)];

// A verification with one claim for each sighting given, each citing `cited`, or the first sighting's files.
function verdict(
	sightings: StoredFinding | readonly StoredFinding[],
	world: World,
	outcome: "confirmed" | "plausible" | "refuted",
	cited?: readonly string[],
) {
	const each = [sightings].flat();
	return ReviewRecords.of(changeset, R1).verification((++requests).toString(16).padStart(64, "0"), {
		claims: each.map((sighting) => ({
			id: sighting.properties.id,
			source: sighting.properties.source,
			verification: {
				verdict: outcome,
				reason: "Read it.",
				executor: "llm" as const,
				model: "fake/heavy",
				version: "0123456789abcdef",
			},
			cited: (cited ?? Finding.from(each[0]!).cited()).map((path) => entries(world, path)),
		})),
		dismissals: [],
		outcomes: [],
	});
}

function dismissal(
	sighting: StoredFinding,
	world: World,
	options: {
		mitigating?: readonly string[];
		listing?: readonly RecordEnvelope[];
		reason?: string;
		legacy?: boolean;
		sides?: Sides;
	} = {},
): SharedRecord {
	const sides = options.sides ?? R1;
	return ReviewRecords.of(changeset, sides).made(
		{
			finding: sighting.properties.id,
			by: "maintainer",
			reason: options.reason ?? "Handled.",
			at: "2026-12-12T00:00:00.000Z",
			severity: "P1",
			sighting: { revision: Revision.key(sides), finding: sighting },
			rounds: [],
			trigger: { hash: "f".repeat(64), proof: [] },
			...(options.legacy
				? {}
				: {
						kind: options.mitigating === undefined ? "false-positive" : "mitigated-elsewhere",
						...(options.mitigating === undefined ? {} : { mitigatedBy: [...options.mitigating] }),
						cited: Finding.from(sighting)
							.cited()
							.map((path) => entries(world, path)),
						mitigating: (options.mitigating ?? []).map((path) => entries(world, path)),
					}),
		},
		options.listing ?? [],
	);
}

type Now = {
	readonly world: World;
	readonly keys?: readonly string[];
	readonly sides?: Sides;
	readonly mergeBases?: MergeBases;
	readonly renamed?: Readonly<Record<string, string>>;
};
const present = (now: Now) => {
	const keys = now.keys ?? ["a.ts"];
	return PresentChange.of({
		revision: Revision.key(now.sides ?? R1),
		keys,
		mergeBases: now.mergeBases ?? "one",
		bases: { one: [base], several: [base, "f".repeat(40)], none: [] }[now.mergeBases ?? "one"],
		changed: pairs(now.world, keys, now.renamed),
		rows: Object.fromEntries(keys.map((key) => [key, rowsOf(now.world, key)])),
		cited: pairs(now.world, Object.keys(now.world)),
	});
};

const read = (records: readonly (SharedRecord | RecordEnvelope)[], now: Now, names?: string[], digests = {}) =>
	CoverageReader.of(RecordSet.of(records, { counts: everyRecordCounts, payloads: reviewPayloads }), changeset).read(
		present(now),
		lenses(names, digests),
	);

// Each row and finding of an answer as one line, findings by the order of the IDs given.
function summary(answer: CoverageAnswer, ids: Record<string, StoredFinding> = {}): string[] {
	const name = new Map(Object.entries(ids).map(([label, each]) => [each.properties.id, label]));
	return [
		...answer.rows.map((row) => `${row.key} ${row.lens}: ${row.owed ? row.reasons.join(",") : "covered"}`),
		...answer.findings
			.map(
				(each) =>
					`${name.get(each.id) ?? each.id}: ${
						!each.standing
							? "fallen"
							: [
									each.dismissed.length > 0 ? "dismissed" : "",
									each.verified.length > 0 ? "verified" : "",
									each.refuted.length > 0 ? "refuted" : "",
									each.candidate ? "candidate" : "",
								]
									.filter(Boolean)
									.join(",")
					}`,
			)
			.sort(),
	];
}

const W1: World = { "a.ts": ["1", "2"] };
const W2: World = { "a.ts": ["1", "3"] };

describe("rule 1: a lens record counts when a round of its own revision names it", () => {
	it("covers a file a counted record read whole at its present state", () => {
		expect(summary(read(reviewed(run({ world: W1 })), { world: W1 }))).toEqual(["a.ts correctness: covered"]);
	});

	it("counts no record no round names, or one a round of another revision names (3b')", () => {
		const record = run({ world: W1 });
		expect(summary(read([record], { world: W1 }))).toEqual(["a.ts correctness: noRecord"]);
		expect(summary(read([record, round(R2, [record])], { world: W1 }))).toEqual(["a.ts correctness: noRecord"]);
	});

	it("counts no record named by a round that names a record the set lacks", () => {
		const record = run({ world: W1 });
		const absent = run({ world: W1, lens: "trust-boundary" });
		expect(summary(read([record, round(R1, [record, absent])], { world: W1 }))).toEqual([
			"a.ts correctness: noRecord",
		]);
		expect(summary(read([record, absent, round(R1, [record, absent])], { world: W1 }))).toEqual([
			"a.ts correctness: covered",
		]);
	});

	it("counts a round that names an account record beside its lens record", () => {
		const record = run({ world: W1 });
		const account = ReviewRecords.of(changeset, R1).account({
			checks: ["lens.correctness"],
			records: [record],
			filled: [],
			allowSkip: [],
			producers: [],
			resolutionPolicy: null,
		});
		expect(summary(read([record, account, round(R1, [record, account])], { world: W1 }))).toEqual([
			"a.ts correctness: covered",
		]);
	});

	it("counts a record its own round and a later revision's round both name (3b)", () => {
		const record = run({ world: W1 });
		expect(summary(read([record, round(R1, [record]), round(R2, [record])], { world: W1 }))).toEqual([
			"a.ts correctness: covered",
		]);
	});

	it("keeps the sightings of a v4 record with no delivery, though it has no read to cover from", () => {
		const F = finding("a.ts");
		const undelivered = older(run({ world: W1, sightings: [F] }), () => ({ delivery: null }));
		expect(summary(read(reviewed(undelivered), { world: W1 }), { F })).toEqual([
			"a.ts correctness: noRecord",
			"F: candidate",
		]);
	});

	it("counts no record whose round is another changeset's", () => {
		const record = run({ world: W1 });
		const foreign = ReviewRecords.of("pr.2", R1).round([record], undefined, [], []);
		expect(summary(read([record, foreign], { world: W1 }))).toEqual(["a.ts correctness: noRecord"]);
	});

	it("counts a version 3 lens record, and a v4 record with no delivery, as no read (6)", () => {
		const record = run({ world: W1 });
		const undelivered = older(record, () => ({ delivery: null }));
		const legacy = dismissal(finding("a.ts"), W1, { legacy: true });
		const answer = read([...reviewed(lensV3(record)), ...reviewed(undelivered), legacy], { world: W1 });
		expect(summary(answer)).toEqual(["a.ts correctness: noRecord"]);
		expect(answer.legacyDismissals).toBe(1);
	});
});

describe("rule 2: only a finished run whose check ran covers", () => {
	it.each([
		[
			"an unanswered run with a failed check, its prompt holding the file whole (X4)",
			{ outcome: { status: "unanswered", reason: "no reply" }, check: "failed" },
		],
		["a run with no check", { check: null }],
		["an unanswered run whose check ran", { outcome: { status: "unanswered", reason: "no reply" }, check: "ran" }],
		["a done run whose check failed", { check: "failed" }],
		["a done run its findings budget capped", { outcome: { status: "done", model: "fake/heavy", capped: 8 } }],
	] as const)("owes a file to %s", (_, fields) => {
		expect(summary(read(reviewed(run({ world: W1, ...fields })), { world: W1 }))[0]).toMatch(
			/^a\.ts correctness: .*unfinished/,
		);
	});

	it("keeps the sightings of a run with no check: an escalation's quick run's kept finding stands ((b))", () => {
		const quick = finding("a.ts", { level: "quick" });
		const records = reviewed(
			run({ world: W1, level: "quick", check: null, sightings: [quick] }),
			run({
				world: W1,
				outcome: {
					status: "done",
					escalation: { trigger: { kind: "severity", severity: "P1" }, kept: [quick.properties.id] },
				},
			}),
		);
		expect(summary(read(records, { world: W1 }), { F: quick })).toEqual([
			"a.ts correctness: covered",
			"F: candidate",
		]);
	});
});

describe("rule 3: a read covers only at the file's present state, under the policy now", () => {
	it.each([
		["partial", { whole: [] }, {}],
		["fileChanged", {}, { world: W2 }],
		["version", { coverageVersion: 2 }, {}],
		["mergeBases", { mergeBases: 2 }, {}],
		["digest", { policy: () => null }, {}],
		["model", { model: "fake/other" }, {}],
	] as const)("owes %s", (reason, fields, now) => {
		expect(summary(read(reviewed(run({ world: W1, ...fields })), { world: W1, ...now }))).toEqual([
			`a.ts correctness: ${reason}`,
		]);
	});

	// A run on its committed route records no lineage, so its outcome names the model that answered.
	it.each([
		["covers", { status: "done", model: "fake/heavy" }, "covered"],
		["owes model for", { status: "done", model: "fake/other" }, "model"],
		["owes model for", { status: "done", model: null }, "model"],
	] as const)("%s a run with no lineage whose outcome names %j", (_, outcome, answer) => {
		const record = run({ world: W1, lineage: null, outcome: outcome as LensRunOutcome });
		expect(summary(read(reviewed(record), { world: W1 }))).toEqual([`a.ts correctness: ${answer}`]);
	});

	it("owes mergeBases for a run that found no merge base", () => {
		expect(summary(read(reviewed(run({ world: W1, mergeBases: 0 })), { world: W1 }))).toEqual([
			"a.ts correctness: mergeBases",
		]);
	});

	it("owes a file whose diff rows differ though its entries do not", () => {
		const record = run({ world: W1 });
		const now = PresentChange.of({
			revision: Revision.key(R1),
			keys: ["a.ts"],
			mergeBases: "one",
			bases: [base],
			changed: pairs(W1, ["a.ts"]),
			rows: { "a.ts": "e".repeat(64) },
			cited: pairs(W1, ["a.ts"]),
		});
		const set = RecordSet.of(reviewed(record), { counts: everyRecordCounts, payloads: reviewPayloads });
		expect(CoverageReader.of(set, changeset).read(now, lenses()).rows[0]!.reasons).toEqual(["fileChanged"]);
	});

	it("owes a fixed finding's file when the present change holds no entries for a path it cites", () => {
		const record = run({ world: lib("6"), shown: both, sightings: [cites()] });
		const now = PresentChange.of({
			revision: Revision.key(R1),
			keys: ["a.ts"],
			mergeBases: "one",
			bases: [base],
			changed: pairs(W1, ["a.ts"]),
			rows: { "a.ts": rowsOf(W1, "a.ts") },
			cited: pairs(W1, ["a.ts"]),
		});
		const set = RecordSet.of(reviewed(record), { counts: everyRecordCounts, payloads: reviewPayloads });
		expect(CoverageReader.of(set, changeset).read(now, lenses()).rows[0]!.reasons).toEqual(["changedFinding"]);
	});

	it("owes a file whose mode alone changed", () => {
		const record = run({ world: W1 });
		const now = PresentChange.of({
			revision: Revision.key(R1),
			keys: ["a.ts"],
			mergeBases: "one",
			bases: [base],
			changed: TreePairs.from({
				"a.ts": {
					base: { path: "a.ts", mode: "100644", oid: "1".repeat(40) },
					head: { path: "a.ts", mode: "100755", oid: "2".repeat(40) },
				},
			}),
			rows: { "a.ts": rowsOf(W1, "a.ts") },
			cited: pairs(W1, ["a.ts"]),
		});
		const set = RecordSet.of(reviewed(record), { counts: everyRecordCounts, payloads: reviewPayloads });
		expect(CoverageReader.of(set, changeset).read(now, lenses()).rows[0]!.reasons).toEqual(["fileChanged"]);
	});

	it("owes a file whose band's floor is above the read's level", () => {
		expect(
			summary(
				read(reviewed(run({ world: W1 })), { world: W1 }, ["correctness"], {
					"a.ts correctness": digestOf(correctness, { floor: "deep" }),
				}),
			),
		).toEqual(["a.ts correctness: digest,level"]);
	});

	it("gives a lens no row for a file whose band's floor is skip, and the floor as each row's level", () => {
		const floors = {
			"a.ts correctness": digestOf(correctness, { floor: "skip" }),
			"a.ts trust-boundary": digestOf(security, { floor: "quick" }),
		};
		const answer = read([], { world: W1 }, ["correctness", "trust-boundary"], floors);
		expect(answer.rows.map(({ lens, level, owed }) => ({ lens, level, owed }))).toEqual([
			{ lens: "trust-boundary", level: "quick", owed: true },
		]);
		const unstamped = read([], { world: W1 }, ["correctness"], { "a.ts correctness": undefined });
		expect(unstamped.rows.map(({ level }) => level)).toEqual([null]);
	});

	it("covers with a model the route accepts as a fallback", () => {
		const fallback = digestOf(correctness, { route: { model: "fake/heavy", fallbacks: ["fake/backup"] } });
		expect(
			summary(
				read(
					reviewed(run({ world: W1, model: "fake/backup", policy: () => fallback.value })),
					{ world: W1 },
					["correctness"],
					{ "a.ts correctness": fallback },
				),
			),
		).toEqual(["a.ts correctness: covered"]);
	});

	it("owes every policy reason where the review stamps no policy, and `model` for a run that names no model", () => {
		const unstamped = { "a.ts correctness": undefined };
		expect(summary(read(reviewed(run({ world: W1 })), { world: W1 }, ["correctness"], unstamped))).toEqual([
			"a.ts correctness: digest,level,model",
		]);
		const unnamed = run({ world: W1, lineage: null, outcome: { status: "done" } });
		expect(summary(read(reviewed(unnamed), { world: W1 }))).toEqual(["a.ts correctness: model"]);
	});

	it("matches a record to a lens by name, whatever its version (X6)", () => {
		expect(summary(read(reviewed(run({ world: W1, version: "a".repeat(12) })), { world: W1 }))).toEqual([
			"a.ts correctness: covered",
		]);
	});

	it("prints every reason each near record gave, with the records that gave it", () => {
		const moved = run({ world: W2 });
		const partial = run({ world: W1, whole: [] });
		const answer = read([...reviewed(moved), ...reviewed(partial)], { world: W1 });
		expect(answer.rows[0]).toEqual({
			key: "a.ts",
			lens: "correctness",
			version: correctness.version,
			level: "careful",
			owed: true,
			reasons: ["fileChanged", "partial"],
			records: { fileChanged: [moved.id], partial: [partial.id] },
			coveredBy: [],
		});
	});

	it("lists every record behind a reason, and every covering read", () => {
		const partials = [run({ world: W1, whole: [] }), run({ world: W1, whole: [] })];
		const covering = [run({ world: W1 }), run({ world: W1 })];
		const ids = (list: SharedRecord[]) => list.map(({ id }) => id).sort();
		expect(read(reviewed(...partials), { world: W1 }).rows[0]!.records).toEqual({ partial: ids(partials) });
		expect(read(reviewed(...covering), { world: W1 }).rows[0]!.coveredBy).toEqual(ids(covering));
	});
});

describe("rule 4: a sighting stands when every file it cites is at the entries it states", () => {
	it("hands a finding's file back when a cited file changed (748-6)", () => {
		const F = finding("a.ts", { evidence: ["lib/x.ts"] });
		const G = finding("a.ts", { rule: "other" });
		const then: World = { ...W1, "lib/x.ts": ["5", "5"] };
		const records = reviewed(run({ world: then, sightings: [F, G] }));
		expect(summary(read(records, { world: { ...W1, "lib/x.ts": ["5", "6"] } }), { F, G })).toEqual([
			"a.ts correctness: changedFinding",
			"F: fallen",
			"G: candidate",
		]);
	});

	it("hands a finding's file back when its sighting states a false entry (1c)", () => {
		const F = finding("a.ts");
		const lied = SharedRecord.parse(
			(() => {
				const record = run({ world: W1, sightings: [F] }).toJSON();
				const payload = record.payload as { sightings: { cited: FileEntries[] }[] };
				payload.sightings[0]!.cited = [entries({ "a.ts": ["1", "9"] }, "a.ts")];
				return record;
			})(),
			reviewPayloads,
		);
		expect(summary(read(reviewed(lied), { world: W1 }), { F })).toEqual([
			"a.ts correctness: changedFinding",
			"F: fallen",
		]);
	});

	it("refuses a sighting that leaves out a file its finding cites (1d)", () => {
		const F = finding("a.ts", { evidence: ["lib/x.ts"] });
		const record = run({ world: { ...W1, "lib/x.ts": ["5", "5"] }, sightings: [F] }).toJSON();
		(record.payload as { sightings: { cited: FileEntries[] }[] }).sightings[0]!.cited.pop();
		expect(() => SharedRecord.parse(record, reviewPayloads)).toThrow(/cites/);
	});
});

describe("the plan a round acts on", () => {
	it("names its inputs, each row, the standing findings with their judgements, and each candidate's sightings as stored", () => {
		const F = finding("a.ts");
		const G = finding("a.ts", { rule: "other" });
		const H = finding("b.ts", { rule: "fallen" });
		const world: World = { ...W1, "b.ts": ["3", "4"] };
		const first = run({ world, sightings: [F, G] });
		const second = run({ world, sightings: [G] });
		const fallen = run({ world: { ...world, "b.ts": ["3", "9"] }, sightings: [H] });
		const dismissed = dismissal(F, world);
		const answer = read([...reviewed(first), ...reviewed(second), ...reviewed(fallen), dismissed], { world });
		const inputs = {
			changeset,
			base,
			head: R1.head,
			mergeBases: ["f".repeat(40), base],
			policy: { commit: base, tier: "full", floor: "careful" },
			records: { store: "git:origin", commit: "e".repeat(40), read: ["z", "a"] },
		};
		const sighting = (record: SharedRecord, stored: StoredFinding) => ({
			record: record.id,
			finding: stored,
			cited: [entries(world, "a.ts")],
		});
		expect(answer.plan(inputs)).toEqual({
			v: 1,
			changeset,
			revision: Revision.key(R1),
			base,
			head: R1.head,
			mergeBases: [base, "f".repeat(40)],
			policy: inputs.policy,
			records: { store: "git:origin", commit: "e".repeat(40), read: ["a", "z"] },
			rows: answer.rows,
			findings: [
				{ id: F.properties.id, verified: [], refuted: [], dismissed: [dismissed.id], candidate: false },
				{ id: G.properties.id, verified: [], refuted: [], dismissed: [], candidate: true },
			].sort((left, right) => (left.id < right.id ? -1 : 1)),
			candidates: [
				{
					id: G.properties.id,
					// The record set holds its records in ID order.
					sightings: [sighting(first, G), sighting(second, G)].sort((left, right) =>
						left.record < right.record ? -1 : 1,
					),
				},
			],
		});
		expect(answer.findings.map(({ id, standing }) => [id, standing])).toContainEqual([H.properties.id, false]);
	});

	it("names each candidate with only its standing sightings, each as its own record stored it", () => {
		const G = finding("a.ts", { rule: "other" });
		const cited = finding("a.ts", { rule: "other", evidence: ["lib/x.ts"] });
		const K = finding("b.ts", { rule: "second" });
		const world: World = { ...W1, "b.ts": ["3", "4"], "lib/x.ts": ["5", "6"] };
		const first = run({ world, sightings: [G, K] });
		const second = run({ world, sightings: [cited] });
		const fallen = run({ world: { ...world, "lib/x.ts": ["5", "5"] }, sightings: [cited] });
		const answer = read([...reviewed(first), ...reviewed(second), ...reviewed(fallen)], { world });
		const plan = answer.plan({
			changeset,
			base,
			head: R1.head,
			mergeBases: [base],
			policy: { commit: base, tier: "full", floor: "careful" },
			records: { store: null, commit: null, read: [] },
		});

		expect(cited.properties.id).toBe(G.properties.id);
		expect(plan.candidates).toEqual(
			[
				{
					id: G.properties.id,
					sightings: [
						{ record: first.id, finding: G, cited: [entries(world, "a.ts")] },
						{ record: second.id, finding: cited, cited: [entries(world, "a.ts"), entries(world, "lib/x.ts")] },
					].sort((left, right) => (left.record < right.record ? -1 : 1)),
				},
				{ id: K.properties.id, sightings: [{ record: first.id, finding: K, cited: [entries(world, "b.ts")] }] },
			].sort((left, right) => (left.id < right.id ? -1 : 1)),
		);
	});

	it("gives the same plan whatever order the records arrive in", () => {
		const G = finding("a.ts");
		const records = [
			...reviewed(run({ world: W1, sightings: [G] })),
			...reviewed(run({ world: W1, sightings: [G] })),
		];
		const inputs = {
			changeset,
			base,
			head: R1.head,
			mergeBases: [base],
			policy: { commit: base, tier: "full", floor: "careful" },
			records: { store: null, commit: null, read: [] },
		};
		expect(canonicalJson(read([...records].reverse(), { world: W1 }).plan(inputs))).toBe(
			canonicalJson(read(records, { world: W1 }).plan(inputs)),
		);
	});

	it("names each row by its lens's version, so of two variants one moved file brings under the lens, the covered one and the owed one are told apart, the other's read no record of the owed one's", () => {
		// A file moved from `src/` to `dst/` is covered by the variant of the folder it left and that of the one it entered.
		const moved = "dst/a.ts";
		const world: World = { [moved]: ["1", "2"] };
		const nearer = Lens.from({ ...correctness.toJSON(), scope: "dst", version: "d".repeat(12) });
		const both = {
			lenses: () => [correctness, nearer],
			digest: (_key: string, lens: Pick<Lens, "name" | "version">) =>
				digestOf(lens.version === nearer.version ? nearer : correctness),
		};
		const answer = CoverageReader.of(
			RecordSet.of(reviewed(run({ world, shown: [moved] })), {
				counts: everyRecordCounts,
				payloads: reviewPayloads,
			}),
			changeset,
		).read(present({ world, keys: [moved] }), both);
		const plan = answer.plan({
			changeset,
			base,
			head: R1.head,
			mergeBases: [base],
			policy: { commit: base, tier: "full", floor: "careful" },
			records: { store: null, commit: null, read: [] },
		});

		expect(plan.rows.map(({ key, lens, version, owed, reasons }) => ({ key, lens, version, owed, reasons }))).toEqual(
			[
				{ key: moved, lens: "correctness", version: correctness.version, owed: false, reasons: [] },
				{ key: moved, lens: "correctness", version: nearer.version, owed: true, reasons: ["noRecord"] },
			],
		);
	});

	it("names in the plan the verification that confirmed one finding and the one that refuted another", () => {
		const F = finding("a.ts");
		const G = finding("a.ts", { rule: "other" });
		const confirmed = verdict(F, W1, "confirmed");
		const refuted = verdict(G, W1, "refuted");
		const answer = read([...reviewed(run({ world: W1, sightings: [F, G] })), ...reviewed(confirmed, refuted)], {
			world: W1,
		});
		const plan = answer.plan({
			changeset,
			base,
			head: R1.head,
			mergeBases: [base],
			policy: { commit: base, tier: "full", floor: "careful" },
			records: { store: null, commit: null, read: [] },
		});

		expect(plan.findings).toEqual(
			[
				{ id: F.properties.id, verified: [confirmed.id], refuted: [], dismissed: [], candidate: false },
				{ id: G.properties.id, verified: [], refuted: [refuted.id], dismissed: [], candidate: false },
			].sort((left, right) => (left.id < right.id ? -1 : 1)),
		);
		expect(plan.candidates).toEqual([]);
	});
});

describe("rule 5: judgements of this changeset apply to the standing sightings they cite", () => {
	it("applies a dismissal to its finding and leaves another a candidate (748-5)", () => {
		const F = finding("a.ts");
		const G = finding("a.ts", { rule: "other" });
		const records = [...reviewed(run({ world: W1, sightings: [F, G] })), dismissal(F, W1)];
		expect(summary(read(records, { world: W1 }), { F, G }).slice(1)).toEqual(["F: dismissed", "G: candidate"]);
	});

	it("applies a dismissal only to a sighting whose cited entries equal its own, not to one that cites more", () => {
		const world: World = { ...W1, "x.ts": ["5", "5"] };
		const narrow = finding("a.ts");
		const wider = finding("a.ts", { evidence: ["x.ts"] });
		expect(wider.properties.id).toBe(narrow.properties.id);
		const records = [...reviewed(run({ world, sightings: [wider] })), dismissal(narrow, world)];
		expect(summary(read(records, { world }), { F: wider }).slice(1)).toEqual(["F: candidate"]);
		const both = [
			...reviewed(run({ world, sightings: [narrow] }), run({ world, sightings: [wider] })),
			dismissal(narrow, world),
		];
		expect(summary(read(both, { world }), { F: wider }).slice(1)).toEqual(["F: dismissed"]);
	});

	it("applies no dismissal that cites more than the standing sighting", () => {
		const world: World = { ...W1, "x.ts": ["5", "5"] };
		const narrow = finding("a.ts");
		const wider = finding("a.ts", { evidence: ["x.ts"] });
		const records = [...reviewed(run({ world, sightings: [narrow] })), dismissal(wider, world)];
		expect(summary(read(records, { world }), { F: narrow }).slice(1)).toEqual(["F: candidate"]);
	});

	it("applies a verification only when a round of its revision names it", () => {
		const F = finding("a.ts");
		const confirmed = verdict(F, W1, "confirmed");
		const sighted = reviewed(run({ world: W1, sightings: [F] }));
		expect(summary(read([...sighted, confirmed], { world: W1 }), { F }).slice(1)).toEqual(["F: candidate"]);
		expect(summary(read([...sighted, ...reviewed(confirmed)], { world: W1 }), { F }).slice(1)).toEqual([
			"F: verified",
		]);
	});

	it("applies no judgement from another changeset (X5)", () => {
		const F = finding("a.ts");
		const other = (record: SharedRecord) =>
			SharedRecord.parse({ ...record.toJSON(), changeset: "pr.2" }, reviewPayloads);
		const records = [
			...reviewed(run({ world: W1, sightings: [F] })),
			other(dismissal(F, W1)),
			other(verdict(F, W1, "refuted")),
		];
		expect(summary(read(records, { world: W1 }), { F }).slice(1)).toEqual(["F: candidate"]);
	});

	it("applies no refutation that carries another finding's entries (1e)", () => {
		const X = finding("a.ts");
		const Y = finding("b.ts");
		const world: World = { ...W1, "b.ts": ["3", "4"] };
		const records = [
			...reviewed(run({ world, sightings: [X, Y] })),
			...reviewed(verdict(X, world, "refuted", ["b.ts"])),
		];
		expect(summary(read(records, { world }), { X, Y }).slice(1)).toEqual(["X: candidate", "Y: candidate"]);
	});

	it("lets a confirmation or a plausible verdict beat a refutation (8b)", () => {
		for (const outcome of ["confirmed", "plausible"] as const) {
			const F = finding("a.ts");
			const records = [
				...reviewed(run({ world: W1, sightings: [F] })),
				...reviewed(verdict(F, W1, "refuted"), verdict(F, W1, outcome)),
			];
			expect(summary(read(records, { world: W1 }), { F }).slice(1)).toEqual(["F: verified"]);
		}
	});

	it("answers a refuted and dismissed finding as no candidate, and a fallen one as judged by nothing", () => {
		const [world, moved]: World[] = [W1, W2].map((each) => ({ ...each, "x.ts": ["5", "5"] }));
		const F = finding("a.ts", { evidence: ["x.ts"] });
		const sighted = run({ world, sightings: [F] });
		const refuted = verdict(F, world, "refuted");
		const dismissed = dismissal(F, world);
		const confirmed = verdict(F, world, "confirmed");
		// A version 3 verification states no cited entries, so its confirmation judges nothing.
		const records = [...reviewed(sighted), ...reviewed(refuted), ...reviewed(verificationV3(confirmed)), dismissed];
		const judged = (fields: Partial<ReadFinding>): ReadFinding => ({
			id: F.properties.id,
			standing: true,
			sightings: [sighted.id],
			verified: [],
			refuted: [refuted.id],
			dismissed: [dismissed.id],
			candidate: false,
			...fields,
		});
		expect(read(records, { world }).findings).toEqual([judged({})]);
		expect(read([...records, ...reviewed(confirmed)], { world }).findings).toEqual([
			judged({ verified: [confirmed.id], refuted: [] }),
		]);
		expect(read(records, { world: moved }).findings).toEqual([
			judged({ standing: false, sightings: [], refuted: [], dismissed: [] }),
		]);
	});

	// Version 5 added each outcome's members; its claims are version 4's, so both judge alike.
	it.each([
		["4", (record: SharedRecord) => older(record, () => ({ v: 4 }))],
		["5", (record: SharedRecord) => record],
	])("applies a version %s verification's refutation, and a confirmation over it", (_, as) => {
		const world: World = { ...W1, "x.ts": ["5", "5"] };
		const F = finding("a.ts", { evidence: ["x.ts"] });
		const sighted = reviewed(run({ world, sightings: [F] }));
		const refuted = as(verdict(F, world, "refuted"));
		expect(summary(read([...sighted, ...reviewed(refuted)], { world }), { F }).slice(1)).toEqual(["F: refuted"]);
		const confirmed = as(verdict(F, world, "confirmed"));
		expect(summary(read([...sighted, ...reviewed(refuted, confirmed)], { world }), { F }).slice(1)).toEqual([
			"F: verified",
		]);
	});

	it("refuses a verification of a version past the newest, and never reads it as judging nothing", () => {
		expect(() => older(verdict(finding("a.ts"), W1, "refuted"), () => ({ v: 6 }))).toThrow(
			/at \/v: must be equal to constant/,
		);
	});

	// The reader reads lens records of version 4 and dismissals of version 2 alone, so a bump of either revisits it.
	it("reads the newest lens and dismissal payload versions", () => {
		expect([lensPayloadSchema.properties.v.const, dismissalPayloadSchema.properties.v.const]).toEqual([4, 2]);
	});

	it("applies no verification that leaves out a sighting the finding gained since", () => {
		const world: World = { ...W1, "x.ts": ["5", "5"], "y.ts": ["6", "6"] };
		const byCorrectness = finding("a.ts", { evidence: ["x.ts"] });
		const sameFiles = finding("a.ts", { lens: "trust-boundary", evidence: ["x.ts"] });
		const moreFiles = finding("a.ts", { lens: "trust-boundary", evidence: ["y.ts"] });
		const names = ["correctness", "trust-boundary"];
		const sighted = reviewed(run({ world, sightings: [byCorrectness] }));
		const older = reviewed(verdict(byCorrectness, world, "refuted"));
		const joined = (by: StoredFinding) =>
			reviewed(run({ world, lens: "trust-boundary", sides: R2, sightings: [by] }));
		expect(summary(read([...sighted, ...older], { world }), { F: byCorrectness }).at(-1)).toBe("F: refuted");
		expect(
			summary(read([...sighted, ...older, ...joined(sameFiles)], { world }, names), { F: byCorrectness }).at(-1),
		).toBe("F: candidate");
		// Every sighting has a claim, but the claims leave out the file the second cites.
		const short = reviewed(verdict([byCorrectness, moreFiles], world, "refuted", ["a.ts", "x.ts"]));
		expect(
			summary(read([...sighted, ...short, ...joined(moreFiles)], { world }, names), { F: byCorrectness }).at(-1),
		).toBe("F: candidate");
		// Claims for both sightings and every file, but split across two verifications, each of part of the defect.
		const halves = reviewed(
			verdict(byCorrectness, world, "refuted"),
			verdict(moreFiles, world, "refuted", ["a.ts", "x.ts", "y.ts"]),
		);
		expect(
			summary(read([...sighted, ...halves, ...joined(moreFiles)], { world }, names), { F: byCorrectness }).at(-1),
		).toBe("F: candidate");
		// The same lens sighted it again at another level, and the claim names only the first level's source.
		const quick = reviewed(
			run({
				world,
				sides: R2,
				level: "quick",
				sightings: [finding("a.ts", { evidence: ["x.ts"], level: "quick" })],
			}),
		);
		expect(summary(read([...sighted, ...older, ...quick], { world }), { F: byCorrectness }).at(-1)).toBe(
			"F: candidate",
		);
		const whole = reviewed(verdict([byCorrectness, moreFiles], world, "refuted", ["a.ts", "x.ts", "y.ts"]));
		expect(
			summary(read([...sighted, ...whole, ...joined(moreFiles)], { world }, names), { F: byCorrectness }).at(-1),
		).toBe("F: refuted");
	});

	it("applies a dismissal only while its mitigating file is at the entries it states", () => {
		const F = finding("a.ts");
		const then: World = { ...W1, "src/guard.ts": ["5", "5"] };
		const records = [
			...reviewed(run({ world: then, sightings: [F] })),
			dismissal(F, then, { mitigating: ["src/guard.ts"] }),
		];
		expect(summary(read(records, { world: then }), { F }).slice(1)).toEqual(["F: dismissed"]);
		expect(summary(read(records, { world: { ...W1, "src/guard.ts": ["5", "6"] } }), { F }).slice(1)).toEqual([
			"F: candidate",
		]);
	});

	it("ignores a dismissal superseded by one of equal cited entries, and every other supersedes (5a, 5b)", () => {
		const F = finding("a.ts");
		const first = dismissal(F, W1);
		const again = dismissal(F, W1, { reason: "Handled again.", listing: [first.toJSON()] });
		expect(again.supersedes).toEqual([first.id]);
		const answer = read([...reviewed(run({ world: W1, sightings: [F] })), first, again], { world: W1 });
		expect(answer.findings[0]!.dismissed).toEqual([again.id]);
		const elsewhere = SharedRecord.parse(
			{ ...dismissal(F, W2, { sides: R2 }).toJSON(), supersedes: [first.id] },
			reviewPayloads,
		);
		expect(
			read([...reviewed(run({ world: W1, sightings: [F] })), first, elsewhere], { world: W1 }).findings[0]!
				.dismissed,
		).toEqual([first.id]);
	});
});

describe("rule 6: a lens none of whose sightings of a finding stands owes the finding's file", () => {
	it("owes the file even where a read covers it", () => {
		const F = finding("a.ts", { evidence: ["lib/x.ts"] });
		const records = [
			...reviewed(run({ world: { ...W1, "lib/x.ts": ["5", "5"] }, sightings: [F] })),
			...reviewed(run({ world: W1, sides: R2 })),
		];
		const answer = read(records, { world: { ...W1, "lib/x.ts": ["5", "6"] } });
		expect(answer.rows[0]).toMatchObject({ owed: true, reasons: ["changedFinding"] });
		expect(answer.rows[0]!.coveredBy).toContain(records[2]!.id);
	});

	// The coordinator's tightening of rule 4: a lens whose own sightings all fell owes its file, whoever else still stands.
	it("owes the file to the one lens whose sighting fell, though another lens's sighting of the finding stands", () => {
		const then: World = { ...W1, "b.ts": ["3", "4"], "x.ts": ["5", "5"], "y.ts": ["6", "6"] };
		const records = reviewed(
			run({ world: then, shown: ["a.ts", "b.ts"], sightings: [finding("a.ts", { evidence: ["x.ts"] })] }),
			run({
				world: then,
				lens: "trust-boundary",
				shown: ["a.ts", "b.ts"],
				sightings: [finding("a.ts", { lens: "trust-boundary", evidence: ["y.ts"] })],
			}),
		);
		const now = { world: { ...then, "y.ts": ["6", "7"] as const }, keys: ["a.ts", "b.ts"] };
		expect(summary(read(records, now, ["correctness", "trust-boundary"])).slice(0, 4)).toEqual([
			"a.ts correctness: covered",
			"a.ts trust-boundary: changedFinding",
			"b.ts correctness: covered",
			"b.ts trust-boundary: covered",
		]);
	});
});

describe("rule 7: injection voids, for good unless a dismissal that applies lifts it", () => {
	it("voids every read of a run that met an injection through read_file (X1)", () => {
		const world: World = { ...W1, "b.ts": ["3", "4"] };
		const records = reviewed(run({ world, lens: "trust-boundary", shown: ["b.ts"], sightings: [injection("a.ts")] }));
		expect(summary(read(records, { world, keys: ["b.ts"] }, ["trust-boundary"]))[0]).toBe(
			"b.ts trust-boundary: injection",
		);
	});

	it("voids every read of a run that met an injection in a file outside the change (X2)", () => {
		const world: World = { "b.ts": ["3", "4"], "docs/u.md": ["7", "7"] };
		const records = reviewed(
			run({ world, lens: "trust-boundary", shown: ["b.ts"], sightings: [injection("docs/u.md")] }),
		);
		expect(summary(read(records, { world, keys: ["b.ts"] }, ["trust-boundary"]))[0]).toBe(
			"b.ts trust-boundary: injection",
		);
	});

	it("finds an injection another member of a merged finding claims (X3)", () => {
		const world: World = { ...W1, "b.ts": ["3", "4"] };
		const F = Finding.from(finding("a.ts"));
		// A member with no evidence or failure scenario keeps no claim of its own in a merge.
		const G = Finding.from(finding("a.ts", { rule: "melian/injection-attempt", evidence: ["a.ts"] }));
		const merged = Finding.from({
			...F.toJSON(),
			properties: { ...F.toJSON().properties, ...F.mergeClaims([F, G]) },
		}).toJSON();
		const records = [
			...reviewed(run({ world, shown: ["a.ts", "b.ts"], sightings: [merged] })),
			...reviewed(run({ world, lens: "trust-boundary", sides: R2 })),
		];
		expect(
			summary(read(records, { world, keys: ["a.ts", "b.ts"] }, ["correctness", "trust-boundary"])).slice(0, 3),
		).toEqual(["a.ts correctness: injection", "a.ts trust-boundary: injection", "b.ts correctness: injection"]);
	});

	it("voids every run shown the injected file at the entries the sighting cites, by what that run was shown (748-4)", () => {
		const records = [
			...reviewed(run({ world: W1 })),
			...reviewed(run({ world: W1, lens: "trust-boundary", sightings: [injection("a.ts")], sides: R2 })),
		];
		expect(summary(read(records, { world: W1 }, ["correctness", "trust-boundary"])).slice(0, 2)).toEqual([
			"a.ts correctness: injection",
			"a.ts trust-boundary: injection",
		]);
	});

	it("voids every read of a run shown the injected file when another run sighted it", () => {
		const world: World = { ...W1, "b.ts": ["3", "4"] };
		const records = [
			...reviewed(run({ world, shown: ["a.ts", "b.ts"] })),
			...reviewed(run({ world, lens: "trust-boundary", sightings: [injection("a.ts")], sides: R2 })),
		];
		expect(summary(read(records, { world, keys: ["a.ts", "b.ts"] })).slice(0, 2)).toEqual([
			"a.ts correctness: injection",
			"b.ts correctness: injection",
		]);
	});

	it("voids a run by each file it was shown at the entries the injection cites, a new file's at its head alone", () => {
		// The other lens's run, at the entries the sighting cites, then the run under test, shown `shown` at the world now.
		const row = (cited: World, now: World, shown: string, evidence?: string[]) => {
			const sighting = finding("a.ts", { rule: "melian/injection-attempt", lens: "trust-boundary", evidence });
			const records = [
				...reviewed(run({ world: cited, lens: "trust-boundary", sightings: [sighting], shown: ["a.ts"] })),
				...reviewed(run({ world: now, sides: R2, shown: [shown] })),
			];
			return summary(read(records, { world: now, keys: [shown] }))[0];
		};
		const paired = { ...W1, "x.ts": ["5", "5"] } as const;
		expect([
			row(W1, { ...W1, "b.ts": ["1", "2"] }, "b.ts"),
			row(W1, { "a.ts": ["3", "2"] }, "a.ts"),
			row(W1, { "a.ts": ["1", "3"] }, "a.ts"),
			row({ "a.ts": [null, "2"] }, W1, "a.ts"),
			row(paired, paired, "a.ts", ["x.ts"]),
		]).toEqual([
			"b.ts correctness: covered",
			"a.ts correctness: covered",
			"a.ts correctness: covered",
			"a.ts correctness: injection",
			"a.ts correctness: injection",
		]);
	});

	it("lifts the void only while the dismissal applies, its mitigating file unchanged", () => {
		const world: World = { ...W1, "b.ts": ["3", "4"], "src/guard.ts": ["5", "5"] };
		const met = injection("a.ts");
		const records = [
			...reviewed(run({ world, lens: "trust-boundary", shown: ["a.ts", "b.ts"], sightings: [met] })),
			dismissal(met, world, { mitigating: ["src/guard.ts"] }),
		];
		const now = (guard: readonly [string, string]) =>
			summary(
				read(records, { world: { ...world, "src/guard.ts": guard }, keys: ["a.ts", "b.ts"] }, ["trust-boundary"]),
				{
					I: met,
				},
			);
		expect(now(["5", "5"])).toEqual(["a.ts trust-boundary: covered", "b.ts trust-boundary: covered", "I: dismissed"]);
		expect(now(["5", "6"])).toEqual([
			"a.ts trust-boundary: injection",
			"b.ts trust-boundary: injection",
			"I: candidate",
		]);
	});

	it("keeps the void of an injection sighting that cites more than the dismissal made of it", () => {
		const world: World = { ...W1, "b.ts": ["3", "4"], "x.ts": ["5", "5"] };
		const narrow = injection("a.ts");
		const wider = finding("a.ts", { rule: "melian/injection-attempt", lens: "trust-boundary", evidence: ["x.ts"] });
		const records = [
			...reviewed(run({ world, lens: "trust-boundary", shown: ["b.ts"], sightings: [wider] })),
			dismissal(narrow, world),
		];
		expect(summary(read(records, { world, keys: ["b.ts"] }, ["trust-boundary"]))[0]).toBe(
			"b.ts trust-boundary: injection",
		);
	});

	it("voids the other reads of a run shown part of the injected file (8a)", () => {
		const world: World = { ...W1, "b.ts": ["3", "4"] };
		const records = reviewed(
			run({
				world,
				lens: "trust-boundary",
				shown: ["a.ts", "b.ts"],
				whole: ["b.ts"],
				sightings: [injection("a.ts")],
			}),
		);
		expect(summary(read(records, { world, keys: ["a.ts", "b.ts"] }, ["trust-boundary"])).slice(0, 2)).toEqual([
			"a.ts trust-boundary: injection,partial",
			"b.ts trust-boundary: injection",
		]);
	});

	it("keeps a run void once the injected text is gone, and lifts it with a dismissal of equal cited entries", () => {
		const world: World = { ...W1, "b.ts": ["3", "4"] };
		const met = injection("a.ts");
		const records = reviewed(run({ world, lens: "trust-boundary", shown: ["b.ts"], sightings: [met] }));
		const later: World = { "a.ts": ["1", "5"], "b.ts": ["3", "4"] };
		expect(summary(read(records, { world: later, keys: ["b.ts"] }, ["trust-boundary"]))[0]).toBe(
			"b.ts trust-boundary: injection",
		);
		expect(
			summary(read([...records, dismissal(met, world)], { world: later, keys: ["b.ts"] }, ["trust-boundary"]))[0],
		).toBe("b.ts trust-boundary: covered");
	});
});

describe("rule 8: a run its budget ended covers, and is counted", () => {
	it("counts each covered read of a run that stopped short", () => {
		const answer = read(reviewed(run({ world: W1, budgetEnded: true })), { world: W1 });
		expect(summary(answer)).toEqual(["a.ts correctness: covered"]);
		const stopped = (budgetEnded: Run["budgetEnded"], now: Partial<Now> = {}) =>
			read(reviewed(run({ world: W1, budgetEnded })), { world: W1, ...now }).stoppedShort;
		expect([
			stopped(true),
			stopped("outcome"),
			stopped("check"),
			stopped(false),
			stopped(true, { mergeBases: "several" }),
		]).toEqual([1, 1, 1, 0, 0]);
	});

	it("counts every covering read of a file that stopped short, not one per file", () => {
		const runs = reviewed(run({ world: W1, budgetEnded: true }), run({ world: W1, budgetEnded: true }));
		expect(read(runs, { world: W1 }).stoppedShort).toBe(2);
	});
});

describe("the answer whole", () => {
	it("answers each row whole, covered by its reads or owed with no record, and each finding in ID order", () => {
		const world: World = { ...W1, "b.ts": ["3", "4"] };
		const record = run({ world });
		expect(read(reviewed(record), { world, keys: ["a.ts", "b.ts"] }).rows).toEqual([
			{
				key: "a.ts",
				lens: "correctness",
				version: correctness.version,
				level: "careful",
				owed: false,
				reasons: [],
				records: {},
				coveredBy: [record.id],
			},
			{
				key: "b.ts",
				lens: "correctness",
				version: correctness.version,
				level: "careful",
				owed: true,
				reasons: ["noRecord"],
				records: { noRecord: [] },
				coveredBy: [],
			},
		]);
		const [F, G] = [finding("a.ts"), finding("a.ts", { rule: "other" })];
		for (const [first, second] of [
			[F, G],
			[G, F],
		] as const) {
			const records = [
				...reviewed(run({ world: W1, sightings: [first] })),
				...reviewed(run({ world: W1, sightings: [second] })),
			];
			expect(read(records, { world: W1 }).findings.map(({ id }) => id)).toEqual(
				[F.properties.id, G.properties.id].sort(),
			);
		}
	});

	it("answers no entries for a path it holds none of", () => {
		const now = present({ world: W1 });
		expect([now.changed("a.ts"), now.changed("b.ts"), now.cited("a.ts"), now.cited("b.ts")]).toEqual([
			entries(W1, "a.ts"),
			undefined,
			entries(W1, "a.ts"),
			undefined,
		]);
	});

	it("renders each row and finding, then what holds of the whole change", () => {
		const row = (key: string, reasons: ReadRow["reasons"]): ReadRow => ({
			key,
			lens: "correctness",
			version: correctness.version,
			level: "careful",
			owed: reasons.length > 0,
			reasons,
			records: {},
			coveredBy: [],
		});
		const state = (id: string, fields: Partial<ReadFinding>): ReadFinding => ({
			id,
			standing: true,
			sightings: [],
			verified: [],
			refuted: [],
			dismissed: [],
			candidate: false,
			...fields,
		});
		const answer = (mergeBases: MergeBases, legacyDismissals: number) =>
			new CoverageAnswer({
				revision: "r",
				mergeBases,
				rows: [row("a.ts", []), row("b.ts", ["fileChanged", "partial"])],
				findings: [
					state("F1", { standing: false, verified: ["v"] }),
					state("F2", { dismissed: ["d1", "d2"], verified: ["v"] }),
					state("F3", { verified: ["v1", "v2"], refuted: ["r"] }),
					state("F4", { refuted: ["r1", "r2"] }),
					state("F5", { candidate: true }),
				],
				candidates: [],
				stoppedShort: 2,
				legacyDismissals,
			});
		const lines = [
			`<a.ts  correctness ${correctness.version}  covered>`,
			`<b.ts  correctness ${correctness.version}  owed: fileChanged, partial>`,
			"<finding F1: no sighting stands>",
			"<finding F2: dismissed by d1, d2>",
			"<finding F3: verified by v1, v2>",
			"<finding F4: refuted by r1, r2>",
			"<finding F5: a candidate for the verifier>",
		];
		const render = (each: CoverageAnswer) => each.render((text) => `<${text}>`);
		expect(render(answer("one", 0))).toBe(
			`${[...lines, "2 covered reads came from runs their budget ended."].join("\n")}\n`,
		);
		expect(render(answer("several", 3))).toBe(
			`${[
				...lines,
				"Every file is owed: the change has several merge bases, or one that is not the revision's base.",
				"2 covered reads came from runs their budget ended.",
				"3 version 1 dismissals apply nowhere.",
			].join("\n")}\n`,
		);
	});
});

describe("rule 9: with several merge bases, or one that is not the revision's base, every file is owed", () => {
	it("owes a covered file and says so once", () => {
		const answer = read(reviewed(run({ world: W1 })), { world: W1, mergeBases: "several" });
		expect(summary(answer)).toEqual(["a.ts correctness: mergeBases"]);
		expect(answer.render((text) => text)).toContain("Every file is owed: the change has several merge bases");
	});
});

describe("a file under a nested level band (issue #772's round, comment 7648401834)", () => {
	it("owes `digest` for a file the review never stamps", () => {
		const world: World = { ...W1, "lib/b.ts": ["3", "4"] };
		const records = reviewed(
			run({
				world,
				shown: ["a.ts", "lib/b.ts"],
				policy: (path) => (path === "a.ts" ? digestOf(correctness).value : null),
			}),
		);
		expect(summary(read(records, { world, keys: ["a.ts", "lib/b.ts"] }))).toEqual([
			"a.ts correctness: covered",
			"lib/b.ts correctness: digest",
		]);
	});
});

type Case = {
	readonly records: () => (SharedRecord | RecordEnvelope)[];
	readonly now: Now;
	readonly names?: string[];
	readonly ids?: () => Record<string, StoredFinding>;
	readonly expected: readonly string[];
	// Each finding's dismissals, where the case decides between them.
	readonly dismissed?: (records: readonly (SharedRecord | RecordEnvelope)[]) => string[][];
	// The records the first row names for changedFinding, where the case decides between them.
	readonly changedBy?: (records: readonly (SharedRecord | RecordEnvelope)[]) => string[];
};

const guarded: World = { ...W1, "src/guard.ts": ["5", "5"] };
const F = () => finding("a.ts");
const mitigated = (now: World, between?: World): Case => ({
	records: () => [
		...reviewed(run({ world: guarded, sightings: [F()] })),
		dismissal(F(), guarded, { mitigating: ["src/guard.ts"] }),
		...(between === undefined ? [] : reviewed(run({ world: between, sides: R2, sightings: [F()] }))),
	],
	now: { world: now },
	ids: () => ({ F: F() }),
	expected: ["a.ts correctness: covered", `F: ${now === guarded ? "dismissed" : "candidate"}`],
});
// Two lenses sight one finding, citing x.ts and y.ts; one refutation carries both.
const twoLenses = (now: World): Case => {
	const then: World = { ...W1, "x.ts": ["5", "5"], "y.ts": ["6", "6"] };
	const byCorrectness = finding("a.ts", { evidence: ["x.ts"] });
	const bySecurity = finding("a.ts", { lens: "trust-boundary", evidence: ["y.ts"] });
	return {
		records: () => [
			...reviewed(
				run({ world: then, sightings: [byCorrectness] }),
				run({ world: then, lens: "trust-boundary", sightings: [bySecurity] }),
			),
			...reviewed(verdict([byCorrectness, bySecurity], then, "refuted", ["a.ts", "x.ts", "y.ts"])),
		],
		now: { world: now },
		names: ["correctness", "trust-boundary"],
		ids: () => ({ F: byCorrectness }),
		expected: [
			"a.ts correctness: covered",
			`a.ts trust-boundary: ${now["y.ts"]?.[1] === "6" ? "covered" : "changedFinding"}`,
			`F: ${now["y.ts"]?.[1] === "6" ? "refuted" : "candidate"}`,
		],
	};
};

// Records whose second dismissal supersedes the first at the same entries, written so the second's ID sorts after the first's.
function redismissed(): SharedRecord[] {
	const first = dismissal(F(), W1);
	for (let attempt = 0; ; attempt++) {
		const again = dismissal(F(), W1, { reason: `Handled again ${attempt}.`, listing: [first.toJSON()] });
		if (again.id > first.id) return [...reviewed(run({ world: W1, sightings: [F()] })), first, again];
	}
}

// Issue #841: a fixed finding F on a.ts cites lib/x.ts, which the author changes; `lib` gives the world at each oid.
const R3 = at("d");
const R4 = at("e");
const cites = () => finding("a.ts", { causes: ["lib/x.ts"] });
const lib = (oid: string, more: World = {}): World => ({ ...W1, "lib/x.ts": ["5", oid], ...more });
const both = ["a.ts", "lib/x.ts"];
// F's own file a.ts put back to its base too, as the maintainer's ruling of 2026-12-20, "847 own file back too", requires of a revert.
const back: World = { "a.ts": ["1", "1"] };
// F sighted at the first head with lib/x.ts at 5, then a read at each later head given, as `fields` say.
const fixed =
	(later: readonly [Sides, World, Partial<Run>?][]): (() => SharedRecord[]) =>
	() => [
		...reviewed(run({ world: lib("5"), shown: both, sightings: [cites()] })),
		...later.flatMap(([sides, world, fields]) => reviewed(run({ world, sides, shown: both, ...fields }))),
	];
const injectedB = () =>
	finding("b.ts", { rule: "melian/injection-attempt", lens: "trust-boundary", evidence: ["d.ts"] });
// F's cited file put back to its base beside b.ts, rewritten, while a trust-boundary run sights the injections, lifted when asked.
// `stored` files the trust-boundary run as the case asks: by default a record its round names.
const injected = (
	[fixed, ...injections]: StoredFinding[],
	fields: Pick<Case, "expected">,
	lifted = false,
	stored: (record: SharedRecord) => SharedRecord[] = reviewed,
): Case => {
	const keys = ["a.ts", "b.ts"];
	const world = (oid: string, b: string) =>
		lib(oid, { "b.ts": ["3", b], "c.ts": ["8", "8"], "d.ts": ["7", "7"], ...(oid === "5" ? back : {}) });
	return {
		records: () => [
			...reviewed(run({ world: world("6", "4"), shown: [...keys, "lib/x.ts"], sightings: [fixed] })),
			...stored(run({ world: world("6", "4"), lens: "trust-boundary", shown: ["b.ts"], sightings: injections })),
			...(lifted ? injections.map((each) => dismissal(each, world("6", "4"))) : []),
			...reviewed(run({ world: world("5", "9"), sides: R2, shown: keys })),
		],
		now: { world: world("5", "9"), sides: R2, keys },
		ids: () => ({ F: fixed, I: injectedB(), J: injection("c.ts") }),
		...fields,
	};
};
// The correctness rows when no counted read is voided, with F's file `a` as given.
const unblocked = (a: string) => [`a.ts correctness: ${a}`, "b.ts correctness: covered", "F: fallen"];
const rebased: World = { ...W1, "lib/x.ts": ["7", "6"] };
const payoffCases: Record<string, () => Case> = {
	"841 T1: the issue's example, fixed at the second head, read clean there and at the third": () => ({
		records: fixed([
			[R2, lib("6")],
			[R3, lib("6")],
		]),
		now: { world: lib("6"), sides: R3, keys: both },
		ids: () => ({ F: cites() }),
		expected: ["a.ts correctness: changedFinding", "lib/x.ts correctness: covered", "F: fallen"],
	}),
	"841 T1: the issue's example at the second head": () => ({
		records: fixed([[R2, lib("6")]]),
		now: { world: lib("6"), sides: R2, keys: both },
		ids: () => ({ F: cites() }),
		expected: ["a.ts correctness: changedFinding", "lib/x.ts correctness: covered", "F: fallen"],
	}),
	"841 T2: evidence outside the change, the fix in the finding's own file": () => {
		const outside = finding("a.ts", { causes: ["util.ts"] });
		const then: World = { ...W1, "util.ts": ["5", "5"] };
		const fixedThere: World = { ...W2, "util.ts": ["5", "5"] };
		return {
			records: () => [
				...reviewed(run({ world: then, sightings: [outside] })),
				...reviewed(run({ world: fixedThere, sides: R2 })),
			],
			now: { world: fixedThere, sides: R2 },
			ids: () => ({ F: outside }),
			expected: ["a.ts correctness: changedFinding,fileChanged", "F: fallen"],
		};
	},
	"841 T3: the fixed file not shown to the later read": () => ({
		records: fixed([[R2, lib("6"), { shown: ["a.ts"] }]]),
		now: { world: lib("6"), sides: R2, keys: both },
		ids: () => ({ F: cites() }),
		expected: ["a.ts correctness: changedFinding", "lib/x.ts correctness: fileChanged", "F: fallen"],
	}),
	"841 T3: the fixed file shown in part": () => ({
		records: fixed([[R2, lib("6"), { whole: ["a.ts"] }]]),
		now: { world: lib("6"), sides: R2, keys: both },
		ids: () => ({ F: cites() }),
		expected: ["a.ts correctness: changedFinding", "lib/x.ts correctness: fileChanged,partial", "F: fallen"],
	}),
	"841 T3: the fixed file shown at entries no longer present": () => ({
		records: fixed([[R2, lib("6")]]),
		now: { world: lib("7"), sides: R3, keys: both },
		ids: () => ({ F: cites() }),
		expected: ["a.ts correctness: changedFinding", "lib/x.ts correctness: fileChanged", "F: fallen"],
	}),
	"841 T3: a cited file that did not fall, shown at entries other than its present ones": () => {
		const two = finding("a.ts", { evidence: ["lib/y.ts"], causes: ["lib/x.ts"] });
		const keys = ["a.ts", "lib/x.ts", "lib/y.ts"];
		return {
			records: () => [
				...reviewed(run({ world: lib("5", { "lib/y.ts": ["5", "8"] }), shown: keys, sightings: [two] })),
				...reviewed(run({ world: lib("6", { "lib/y.ts": ["5", "9"] }), sides: R2, shown: keys })),
				...reviewed(run({ world: lib("6", { "lib/y.ts": ["5", "8"] }), sides: R3, shown: ["lib/y.ts"] })),
			],
			now: { world: lib("6", { "lib/y.ts": ["5", "8"] }), sides: R3, keys },
			ids: () => ({ F: two }),
			expected: [
				"a.ts correctness: changedFinding",
				"lib/x.ts correctness: covered",
				"lib/y.ts correctness: covered",
				"F: fallen",
			],
		};
	},
	"841 T4: the finding's file renamed, the cited file fixed": () => {
		const moved = cites();
		const then: World = { "old.ts": ["1", null], "a.ts": [null, "2"], "lib/x.ts": ["5", "5"] };
		const now: World = { ...then, "lib/x.ts": ["5", "6"] };
		const renamed = { "a.ts": "old.ts" };
		return {
			records: () => [
				...reviewed(run({ world: then, shown: both, renamed, sightings: [moved] })),
				...reviewed(run({ world: now, sides: R2, shown: both, renamed })),
			],
			now: { world: now, sides: R2, keys: both, renamed },
			ids: () => ({ F: moved }),
			expected: ["a.ts correctness: changedFinding", "lib/x.ts correctness: covered", "F: fallen"],
		};
	},
	"841 T6: the later read reports another finding there, which a dismissal judges": () => {
		const G = finding("a.ts", { rule: "other" });
		return {
			records: () => [...fixed([[R2, lib("6"), { sightings: [G] }]])(), dismissal(G, lib("6"), { sides: R2 })],
			now: { world: lib("6"), sides: R2, keys: both },
			ids: () => ({ F: cites(), G }),
			expected: ["a.ts correctness: changedFinding", "lib/x.ts correctness: covered", "F: fallen", "G: dismissed"],
		};
	},
	"841 T6: the later read reports the defect under another rule, so under a new ID": () => {
		const reworded = finding("a.ts", { rule: "reworded", evidence: ["lib/x.ts"] });
		return {
			records: fixed([[R2, lib("6"), { sightings: [reworded] }]]),
			now: { world: lib("6"), sides: R2, keys: both },
			ids: () => ({ F: cites(), G: reworded }),
			expected: ["a.ts correctness: changedFinding", "lib/x.ts correctness: covered", "F: fallen", "G: candidate"],
		};
	},
	"841 T7: the later read reports the same finding at the present entries": () => ({
		records: fixed([[R2, lib("6"), { sightings: [cites()] }]]),
		now: { world: lib("6"), sides: R2, keys: both },
		ids: () => ({ F: cites() }),
		expected: ["a.ts correctness: covered", "lib/x.ts correctness: covered", "F: candidate"],
	}),
	"841 T7: a read that reports the same finding again owes both sightings": () => {
		// The second read reports F again citing lib/u.ts, since changed; no silent read pays either sighting off.
		const again = finding("a.ts", { evidence: ["lib/u.ts"] });
		const keys = ["a.ts", "lib/x.ts", "lib/u.ts"];
		const u = (oid: string) => ({ "lib/u.ts": ["7", oid] as const });
		const first = run({ world: lib("5", u("7")), shown: keys, sightings: [cites()] });
		const second = run({ world: lib("6", u("7")), sides: R2, shown: both, sightings: [again] });
		return {
			records: () => [
				...reviewed(first),
				...reviewed(second),
				...reviewed(run({ world: lib("6", u("8")), sides: R3, shown: ["a.ts", "lib/u.ts"] })),
			],
			now: { world: lib("6", u("8")), sides: R3, keys },
			ids: () => ({ F: cites() }),
			expected: [
				"a.ts correctness: changedFinding",
				"lib/x.ts correctness: covered",
				"lib/u.ts correctness: covered",
				"F: fallen",
			],
			changedBy: () => [first.id, second.id].sort(),
		};
	},
	"841 T8: the later read capped": () => ({
		records: fixed([[R2, lib("6"), { outcome: { status: "done", model: "fake/heavy", capped: 8 } }]]),
		now: { world: lib("6"), sides: R2, keys: both },
		ids: () => ({ F: cites() }),
		expected: [
			"a.ts correctness: changedFinding,unfinished",
			"lib/x.ts correctness: fileChanged,unfinished",
			"F: fallen",
		],
	}),
	"841 T8: the later read's check did not run": () => ({
		records: fixed([[R2, lib("6"), { check: "failed" }]]),
		now: { world: lib("6"), sides: R2, keys: both },
		ids: () => ({ F: cites() }),
		expected: [
			"a.ts correctness: changedFinding,unfinished",
			"lib/x.ts correctness: fileChanged,unfinished",
			"F: fallen",
		],
	}),
	"841 T8: the later read its budget ended": () => ({
		records: fixed([[R2, lib("6"), { budgetEnded: true }]]),
		now: { world: lib("6"), sides: R2, keys: both },
		ids: () => ({ F: cites() }),
		expected: ["a.ts correctness: changedFinding", "lib/x.ts correctness: covered", "F: fallen"],
	}),
	"841 T9: a clean read at the sighting's own state, then the cited file changes": () => ({
		records: fixed([[R2, lib("5")]]),
		now: { world: lib("6"), sides: R3, keys: both },
		ids: () => ({ F: cites() }),
		expected: ["a.ts correctness: changedFinding", "lib/x.ts correctness: fileChanged", "F: fallen"],
	}),
	"841 T9: a revert to the sighting's state": () => ({
		records: fixed([[R2, lib("6")]]),
		now: { world: lib("5"), sides: R3, keys: both },
		ids: () => ({ F: cites() }),
		expected: ["a.ts correctness: covered", "lib/x.ts correctness: covered", "F: candidate"],
	}),
	"841 T9: a revert to an earlier clean state, after the finding came back": () => ({
		records: fixed([
			[R2, lib("6")],
			[R3, lib("7"), { sightings: [finding("a.ts", { evidence: ["lib/x.ts"] })] }],
		]),
		now: { world: lib("6"), sides: R4, keys: both },
		ids: () => ({ F: cites() }),
		expected: ["a.ts correctness: changedFinding", "lib/x.ts correctness: covered", "F: fallen"],
	}),
	"841 T10: an injection whose injected file is unchanged, another cited file changed": () => {
		const injected = finding("a.ts", {
			rule: "melian/injection-attempt",
			lens: "trust-boundary",
			causes: ["lib/x.ts"],
		});
		return {
			records: () => [
				...reviewed(run({ world: lib("5"), lens: "trust-boundary", shown: both, sightings: [injected] })),
				...reviewed(run({ world: lib("6"), lens: "trust-boundary", sides: R2, shown: both })),
			],
			now: { world: lib("6"), sides: R2, keys: both },
			names: ["trust-boundary"],
			ids: () => ({ I: injected }),
			expected: [
				"a.ts trust-boundary: changedFinding,injection",
				"lib/x.ts trust-boundary: fileChanged,injection",
				"I: fallen",
			],
		};
	},
	"841 T12: an injection whose injected file is rewritten, then read clean": () => {
		const injected = finding("a.ts", {
			rule: "melian/injection-attempt",
			lens: "trust-boundary",
			causes: ["lib/x.ts"],
		});
		const rewritten = lib("6", { "a.ts": ["1", "3"] });
		return {
			records: () => [
				...reviewed(run({ world: lib("5"), lens: "trust-boundary", shown: both, sightings: [injected] })),
				...reviewed(run({ world: rewritten, lens: "trust-boundary", sides: R2, shown: both })),
			],
			now: { world: rewritten, sides: R2, keys: both },
			names: ["trust-boundary"],
			ids: () => ({ I: injected }),
			expected: [
				"a.ts trust-boundary: changedFinding,fileChanged,injection",
				"lib/x.ts trust-boundary: covered",
				"I: fallen",
			],
		};
	},
	"841 T13: the paying read was shown a cited file under a policy it no longer has": () => ({
		records: fixed([
			[R2, lib("6"), { policy: (path: string) => (path === "a.ts" ? digestOf(correctness).value : null) }],
		]),
		now: { world: lib("6"), sides: R2, keys: both },
		ids: () => ({ F: cites() }),
		expected: ["a.ts correctness: changedFinding", "lib/x.ts correctness: digest,fileChanged", "F: fallen"],
	}),
	"841 T14: the paying read was shown a cited file under another policy, not none": () => ({
		records: fixed([
			[
				R2,
				lib("6"),
				{
					policy: (path: string) =>
						path === "a.ts" ? digestOf(correctness).value : digestOf(correctness, { floor: "deep" }).value,
				},
			],
		]),
		now: { world: lib("6"), sides: R2, keys: both },
		ids: () => ({ F: cites() }),
		expected: ["a.ts correctness: changedFinding", "lib/x.ts correctness: digest,fileChanged", "F: fallen"],
	}),
	"841 T15: a merged finding one of whose claims is an injection attempt, rewritten then read clean": () => {
		const own = Finding.from(cites());
		const claim = Finding.from(finding("a.ts", { rule: "melian/injection-attempt", evidence: ["a.ts"] }));
		const merged = Finding.from({
			...own.toJSON(),
			properties: { ...own.toJSON().properties, ...own.mergeClaims([own, claim]) },
		}).toJSON();
		const rewritten = lib("6", { "a.ts": ["1", "3"] });
		return {
			records: () => [
				...reviewed(run({ world: lib("5"), shown: both, sightings: [merged] })),
				...reviewed(run({ world: rewritten, sides: R2, shown: both })),
			],
			now: { world: rewritten, sides: R2, keys: both },
			ids: () => ({ F: merged }),
			expected: [
				"a.ts correctness: changedFinding,fileChanged,injection",
				"lib/x.ts correctness: covered",
				"F: fallen",
			],
		};
	},
	"841 T15: a dismissed merged finding one of whose claims is an injection attempt, rewritten then read clean": () => {
		const own = Finding.from(cites());
		const claim = Finding.from(finding("a.ts", { rule: "melian/injection-attempt", evidence: ["a.ts"] }));
		const merged = Finding.from({
			...own.toJSON(),
			properties: { ...own.toJSON().properties, ...own.mergeClaims([own, claim]) },
		}).toJSON();
		const rewritten = lib("6", { "a.ts": ["1", "3"] });
		return {
			records: () => [
				...reviewed(run({ world: lib("5"), shown: both, sightings: [merged] })),
				dismissal(merged, lib("5")),
				...reviewed(run({ world: rewritten, sides: R2, shown: both })),
			],
			now: { world: rewritten, sides: R2, keys: both },
			ids: () => ({ F: merged }),
			expected: ["a.ts correctness: changedFinding,fileChanged", "lib/x.ts correctness: covered", "F: fallen"],
		};
	},
	"841 T16: an unchanged cited file shown at its present entries but other diff rows": () => {
		const two = finding("a.ts", { evidence: ["lib/y.ts"], causes: ["lib/x.ts"] });
		const keys = ["a.ts", "lib/x.ts", "lib/y.ts"];
		const world = (oid: string) => lib(oid, { "lib/y.ts": ["5", "8"] });
		return {
			records: () => {
				const later = run({ world: world("6"), sides: R2, shown: keys }).toJSON();
				const shown = (later.payload as LensPayload).delivery!.shown as { path: string; rows: string }[];
				shown.find(({ path }) => path === "lib/y.ts")!.rows = rowsOf(
					lib("6", { "lib/y.ts": ["5", "9"] }),
					"lib/y.ts",
				);
				return [
					...reviewed(run({ world: world("5"), shown: keys, sightings: [two] })),
					...reviewed(SharedRecord.parse(later, reviewPayloads)),
				];
			},
			now: { world: world("6"), sides: R2, keys },
			ids: () => ({ F: two }),
			expected: [
				"a.ts correctness: changedFinding",
				"lib/x.ts correctness: covered",
				"lib/y.ts correctness: covered",
				"F: fallen",
			],
		};
	},
	// The injection on b.ts also cites d.ts, which no read was shown; it is the only injection, and it has fallen.
	"841 T17: a read shown a file an injection cites, since rewritten, pays nothing off": () =>
		injected([cites(), injectedB()], {
			expected: [
				"a.ts correctness: changedFinding,fileChanged,injection",
				"b.ts correctness: covered",
				"F: fallen",
				"I: fallen",
			],
		}),
	// The paying read's record names only what it was shown, so a file it opened with read_file, or a renamed one, is unseen.
	"841 T18: an injection on a file the paying read was never shown still blocks the payoff": () =>
		injected([cites(), injection("c.ts")], {
			expected: [
				"a.ts correctness: changedFinding,fileChanged",
				"b.ts correctness: covered",
				"F: fallen",
				"J: candidate",
			],
		}),
	"841 T19: an injection a dismissal lifts blocks no payoff": () =>
		injected(
			[cites(), injectedB(), injection("c.ts")],
			{
				expected: [
					"a.ts correctness: covered",
					"b.ts correctness: covered",
					"F: fallen",
					"I: fallen",
					"J: dismissed",
				],
			},
			true,
		),
	"841 T20: a lifted injection, its file rewritten and read clean, is still never paid off": () => {
		const world = (b: string): World => ({ ...W1, "b.ts": ["3", b] });
		return {
			records: () => [
				...reviewed(
					run({ world: world("4"), lens: "trust-boundary", shown: ["b.ts"], sightings: [injection("b.ts")] }),
				),
				dismissal(injection("b.ts"), world("4")),
				...reviewed(run({ world: world("9"), lens: "trust-boundary", sides: R2, shown: ["b.ts"] })),
			],
			now: { world: world("9"), sides: R2, keys: ["b.ts"] },
			names: ["trust-boundary"],
			ids: () => ({ I: injection("b.ts") }),
			expected: ["b.ts trust-boundary: changedFinding,fileChanged", "I: fallen"],
		};
	},
	// The maintainer's ruling of 2026-12-19, "847 injection changeset": every lens record in the set counts, named or not.
	"841 T21: an injection in a lens record no complete round names still blocks the payoff": () =>
		injected(
			[cites(), finding("b.ts", { lens: "trust-boundary" }), injectedB()],
			{ expected: unblocked("changedFinding,fileChanged") },
			false,
			(record) => [record],
		),
	"841 T21: an unnamed lens record that sights no injection blocks no payoff": () =>
		injected([cites()], { expected: unblocked("covered") }, false, (record) => [record]),
	"841 T21: an injection in an unnamed lens record that a dismissal lifts blocks no payoff": () =>
		injected([cites(), injectedB()], { expected: unblocked("covered") }, true, (record) => [record]),
	// A lens record before payload version 4 states no cited entries, so the reader cannot tell what it sighted.
	"841 T22: a version 3 lens record main wrote, sighting a finding, blocks the payoff": () =>
		injected([cites()], { expected: unblocked("changedFinding,fileChanged") }, false, () => [mainV3(true)]),
	"841 T22: a version 3 lens record main wrote that sights nothing still blocks the payoff": () =>
		injected([cites()], { expected: unblocked("changedFinding,fileChanged") }, false, () => [mainV3(false)]),
	// A retarget moves lib/x.ts's base from 5 to 7 and keeps its head, so F falls though the head never changed.
	"841 T23: a cited file whose base alone moves, not shown to the later read": () => ({
		records: () => [
			...reviewed(run({ world: lib("6"), shown: both, sightings: [cites()] })),
			...reviewed(run({ world: rebased, sides: R2 })),
		],
		now: { world: rebased, sides: R2, keys: both },
		ids: () => ({ F: cites() }),
		expected: ["a.ts correctness: changedFinding", "lib/x.ts correctness: fileChanged", "F: fallen"],
	}),
	"841 T23: a cited file whose base alone moves, shown whole to the later read under its new pair": () => ({
		records: () => [
			...reviewed(run({ world: lib("6"), shown: both, sightings: [cites()] })),
			...reviewed(run({ world: rebased, sides: R2, shown: both })),
		],
		now: { world: rebased, sides: R2, keys: both },
		ids: () => ({ F: cites() }),
		expected: ["a.ts correctness: changedFinding", "lib/x.ts correctness: covered", "F: fallen"],
	}),
	// The maintainer's ruling of 2026-12-20, "847 narrow to revert": a cited file back at the sighting's base pays it off.
	"841 T11: a fixed file put back to its base, so no longer in the change, pays the finding off": () => ({
		records: () => [
			...reviewed(run({ world: lib("6"), shown: both, sightings: [cites()] })),
			...reviewed(run({ world: lib("7"), sides: R2, shown: both })),
		],
		now: { world: lib("5", back), sides: R3 },
		ids: () => ({ F: cites() }),
		expected: ["a.ts correctness: fileChanged", "F: fallen"],
	}),
	"841 T11: a cited file put back to the sighting's base at head alone, its base moved, pays nothing off": () => ({
		records: () => reviewed(run({ world: lib("6"), shown: both, sightings: [cites()] })),
		now: { world: { ...W1, "lib/x.ts": ["7", "5"] }, sides: R2, keys: both },
		ids: () => ({ F: cites() }),
		expected: ["a.ts correctness: changedFinding", "lib/x.ts correctness: fileChanged", "F: fallen"],
	}),
	"841 T11: one cited file put back to its base and the other still changed pays nothing off": () => {
		const two = finding("a.ts", { evidence: ["lib/y.ts"], causes: ["lib/x.ts"] });
		const y = (oid: string): World => ({ "lib/y.ts": ["2", oid] });
		return {
			records: () => reviewed(run({ world: lib("6", y("3")), shown: [...both, "lib/y.ts"], sightings: [two] })),
			now: { world: lib("5", y("4")), sides: R2, keys: ["a.ts", "lib/y.ts"] },
			ids: () => ({ F: two }),
			expected: ["a.ts correctness: changedFinding", "lib/y.ts correctness: fileChanged", "F: fallen"],
		};
	},
	"841 T11: a cited file put back to its base object but left executable pays nothing off": () => ({
		records: () => reviewed(run({ world: lib("6"), shown: both, sightings: [cites()] })),
		now: { world: lib("5!"), sides: R2, keys: both },
		ids: () => ({ F: cites() }),
		expected: ["a.ts correctness: changedFinding", "lib/x.ts correctness: fileChanged", "F: fallen"],
	}),
	"841 T11: a revert pays the finding off with no read after the sighting's own": () => ({
		records: () => reviewed(run({ world: lib("6"), shown: both, sightings: [cites()] })),
		now: { world: lib("5", back), sides: R2 },
		ids: () => ({ F: cites() }),
		expected: ["a.ts correctness: fileChanged", "F: fallen"],
	}),
	// The maintainer's ruling of 2026-12-20, "847 own file back too": a finding's own file the sighting saw changed must be back as well.
	"841 T11: a cause file put back while the finding's own file stays changed keeps the finding owed": () => ({
		records: () => reviewed(run({ world: lib("6"), shown: both, sightings: [cites()] })),
		now: { world: lib("5"), sides: R2 },
		ids: () => ({ F: cites() }),
		expected: ["a.ts correctness: changedFinding", "F: fallen"],
	}),
	// A finding on c.ts, which the change never touched, owes nothing of c.ts, so its cause's revert alone pays it off.
	"841 T11: a cause put back pays off a finding whose own file the sighting saw unchanged": () => {
		const untouched = () => finding("c.ts", { causes: ["lib/x.ts"] });
		const c: World = { "c.ts": ["8", "8"] };
		return {
			records: () => reviewed(run({ world: lib("6", c), shown: [...both, "c.ts"], sightings: [untouched()] })),
			now: { world: lib("5", c), sides: R2, keys: ["c.ts"] },
			ids: () => ({ F: untouched() }),
			expected: ["c.ts correctness: covered", "F: fallen"],
		};
	},
	"841 T11: a context file put back pays nothing off for a finding whose own file the sighting saw unchanged": () => {
		const untouched = () => finding("c.ts", { evidence: ["lib/x.ts"] });
		const c: World = { "c.ts": ["8", "8"] };
		return {
			records: () => reviewed(run({ world: lib("6", c), shown: [...both, "c.ts"], sightings: [untouched()] })),
			now: { world: lib("5", c), sides: R2, keys: ["c.ts"] },
			ids: () => ({ F: untouched() }),
			expected: ["c.ts correctness: changedFinding", "F: fallen"],
		};
	},
	// The maintainer's ruling of 2026-12-20, "847 cause paths only": a path cited only as context never counts towards a revert.
	"841 T11: a revert of a file the finding cites only as context keeps the finding owed": () => {
		const context = () => finding("a.ts", { evidence: ["lib/x.ts"] });
		return {
			records: () => reviewed(run({ world: lib("6"), shown: both, sightings: [context()] })),
			now: { world: lib("5"), sides: R2 },
			ids: () => ({ F: context() }),
			expected: ["a.ts correctness: changedFinding", "F: fallen"],
		};
	},
	"841 T11: a file cited as context and as cause counts as cause, so its revert pays off": () => {
		const twice = () => finding("a.ts", { evidence: ["lib/x.ts"], causes: ["lib/x.ts"] });
		return {
			records: () => reviewed(run({ world: lib("6"), shown: both, sightings: [twice()] })),
			now: { world: lib("5", back), sides: R2 },
			ids: () => ({ F: twice() }),
			expected: ["a.ts correctness: fileChanged", "F: fallen"],
		};
	},
	"841 T11: a cause file and a context file both put back pay the finding off": () => {
		const mixed = () => finding("a.ts", { evidence: ["lib/y.ts"], causes: ["lib/x.ts"] });
		const y = (oid: string): World => ({ "lib/y.ts": ["2", oid] });
		return {
			records: () => reviewed(run({ world: lib("6", y("3")), shown: [...both, "lib/y.ts"], sightings: [mixed()] })),
			now: { world: lib("5", { ...y("2"), ...back }), sides: R2 },
			ids: () => ({ F: mixed() }),
			expected: ["a.ts correctness: fileChanged", "F: fallen"],
		};
	},
	"841 T11: a finding with no evidence counts its own file as cause, so its revert pays off": () => ({
		records: () => [
			...reviewed(run({ world: lib("6"), shown: both, sightings: [finding("lib/x.ts")] })),
			...reviewed(run({ world: lib("5"), sides: R2, shown: ["lib/x.ts"] })),
		],
		now: { world: lib("5"), sides: R2, keys: ["lib/x.ts"] },
		ids: () => ({ F: finding("lib/x.ts") }),
		expected: ["lib/x.ts correctness: covered", "F: fallen"],
	}),
	"841 T15: a dismissed merged finding one of whose claims is an injection attempt, its cited file put back": () => {
		const own = Finding.from(cites());
		const claim = Finding.from(finding("a.ts", { rule: "melian/injection-attempt", evidence: ["a.ts"] }));
		const merged = Finding.from({
			...own.toJSON(),
			properties: { ...own.toJSON().properties, ...own.mergeClaims([own, claim]) },
		}).toJSON();
		return {
			records: () => [
				...reviewed(run({ world: lib("6"), shown: both, sightings: [merged] })),
				dismissal(merged, lib("6")),
			],
			now: { world: lib("5"), sides: R2 },
			ids: () => ({ F: merged }),
			expected: ["a.ts correctness: changedFinding", "F: fallen"],
		};
	},
	"841 T11: one sighting of a finding reverted and another still changed keeps the file owed": () => {
		const y = finding("a.ts", { evidence: ["lib/y.ts"] });
		const world = lib("6", { "lib/y.ts": ["7", "8"] });
		const keys = ["a.ts", "lib/x.ts", "lib/y.ts"];
		return {
			records: () => [
				...reviewed(run({ world, shown: keys, sightings: [cites()] })),
				...reviewed(run({ world, sides: R2, shown: keys, sightings: [y] })),
			],
			now: { world: lib("5", { "lib/y.ts": ["7", "9"] }), sides: R3, keys: ["a.ts", "lib/y.ts"] },
			ids: () => ({ F: cites() }),
			expected: ["a.ts correctness: changedFinding", "lib/y.ts correctness: fileChanged", "F: fallen"],
		};
	},
	"841 T11: a cited file the change added, since deleted, is no revert": () => {
		const added = finding("a.ts", { causes: ["lib/n.ts"] });
		return {
			records: () => reviewed(run({ world: { ...W1, "lib/n.ts": [null, "6"] }, sightings: [added] })),
			now: { world: { ...W1, "lib/n.ts": [null, null] }, sides: R2 },
			ids: () => ({ F: added }),
			expected: ["a.ts correctness: changedFinding", "F: fallen"],
		};
	},
	"841 T11: a cited file the change added, since renamed, is no revert": () => {
		const added = finding("a.ts", { causes: ["lib/n.ts"] });
		return {
			records: () => reviewed(run({ world: { ...W1, "lib/n.ts": [null, "6"] }, sightings: [added] })),
			now: {
				world: { ...W1, "lib/n.ts": [null, null], "lib/z.ts": [null, "6"] },
				sides: R2,
				keys: ["a.ts", "lib/z.ts"],
			},
			ids: () => ({ F: added }),
			expected: ["a.ts correctness: changedFinding", "lib/z.ts correctness: noRecord", "F: fallen"],
		};
	},
	"841 T20: a lifted injection whose cited file is put back to its base is still never paid off": () => {
		const cited = finding("a.ts", {
			rule: "melian/injection-attempt",
			lens: "trust-boundary",
			causes: ["lib/x.ts"],
		});
		return {
			records: () => [
				...reviewed(run({ world: lib("6"), lens: "trust-boundary", shown: both, sightings: [cited] })),
				dismissal(cited, lib("6")),
				...reviewed(run({ world: lib("5"), lens: "trust-boundary", sides: R2, shown: ["a.ts"] })),
			],
			now: { world: lib("5"), sides: R2 },
			names: ["trust-boundary"],
			ids: () => ({ I: cited }),
			expected: ["a.ts trust-boundary: changedFinding", "I: fallen"],
		};
	},
	"841 T11: a cited file outside the change that a merge of main moves": () => {
		const outside = finding("a.ts", { causes: ["util.ts"] });
		const util = (oid: string): World => ({ ...W1, "util.ts": [oid, oid] });
		return {
			records: () => [
				...reviewed(run({ world: util("5"), sightings: [outside] })),
				...reviewed(run({ world: util("6"), sides: R2 })),
			],
			now: { world: util("6"), sides: R2 },
			ids: () => ({ F: outside }),
			expected: ["a.ts correctness: changedFinding", "F: fallen"],
		};
	},
};

const cases: Record<string, () => Case> = {
	"748-1: an older head's round finishes last": () => ({
		records: () => [...reviewed(run({ world: W1, sides: R2 })), ...reviewed(run({ world: W2 }))],
		now: { world: W1, sides: R2 },
		expected: ["a.ts correctness: covered"],
	}),
	"748-2: a newer round never decided": () => ({
		records: () => [...reviewed(run({ world: W2 })), run({ world: W1, sides: R2, check: null })],
		now: { world: W1, sides: R2 },
		expected: ["a.ts correctness: fileChanged"],
	}),
	"748-3: a round that crashed": () => ({
		records: () => [run({ world: W1 })],
		now: { world: W1 },
		expected: ["a.ts correctness: noRecord"],
	}),
	"748-4: a late injection at the same state": () => ({
		records: () => [
			...reviewed(run({ world: W1 })),
			...reviewed(run({ world: W1, lens: "trust-boundary", sides: R2, sightings: [injection("a.ts")] })),
		],
		now: { world: W1, sides: R2 },
		names: ["correctness", "trust-boundary"],
		expected: [
			"a.ts correctness: injection",
			"a.ts trust-boundary: injection",
			`${injection("a.ts").properties.id}: candidate`,
		],
	}),
	"748-5: two findings, one dismissed": () => {
		const G = finding("a.ts", { rule: "other" });
		return {
			records: () => [...reviewed(run({ world: W1, sightings: [F(), G] })), dismissal(F(), W1)],
			now: { world: W1 },
			ids: () => ({ F: F(), G }),
			expected: ["a.ts correctness: covered", "F: dismissed", "G: candidate"],
		};
	},
	"748-6: a merge of main changes a cited file": () => {
		const cites = finding("a.ts", { evidence: ["lib/x.ts"] });
		const G = finding("a.ts", { rule: "other" });
		return {
			records: () => reviewed(run({ world: { ...W1, "lib/x.ts": ["5", "5"] }, sightings: [cites, G] })),
			now: { world: { ...W1, "lib/x.ts": ["6", "6"] } },
			ids: () => ({ F: cites, G }),
			expected: ["a.ts correctness: changedFinding", "F: fallen", "G: candidate"],
		};
	},
	"the reverted fix: sighted and verified, fixed, reverted": () => ({
		records: () => [
			...reviewed(run({ world: W1, sightings: [F()] })),
			...reviewed(verdict(F(), W1, "confirmed")),
			...reviewed(run({ world: W2, sides: R2 })),
		],
		now: { world: W1, sides: at("d") },
		ids: () => ({ F: F() }),
		expected: ["a.ts correctness: covered", "F: verified"],
	}),
	"the nested melian.yaml: a file the review never stamps": () => {
		const world: World = { ...W1, "lib/b.ts": ["3", "4"] };
		return {
			records: () =>
				reviewed(
					run({
						world,
						shown: ["a.ts", "lib/b.ts"],
						policy: (path) => (path === "a.ts" ? digestOf(correctness).value : null),
					}),
				),
			now: { world, keys: ["a.ts", "lib/b.ts"] },
			expected: ["a.ts correctness: covered", "lib/b.ts correctness: digest"],
		};
	},
	"the mitigating file unchanged": () => mitigated(guarded),
	"the mitigating file changed": () => mitigated({ ...W1, "src/guard.ts": ["5", "6"] }),
	"the mitigating file deleted": () => mitigated({ ...W1, "src/guard.ts": ["5", null] }),
	"the mitigating file renamed away": () =>
		mitigated({ ...W1, "src/guard.ts": ["5", null], "src/kept.ts": [null, "5"] }),
	"the mitigating file changed on main": () => mitigated({ ...W1, "src/guard.ts": ["6", "5"] }),
	"the mitigating file changed back": () => mitigated(guarded, { ...W1, "src/guard.ts": ["5", "6"] }),
	"1c: a sighting with a false cited entry": () => ({
		records: () => {
			const record = run({ world: W1, sightings: [F()] }).toJSON();
			(record.payload as { sightings: { cited: FileEntries[] }[] }).sightings[0]!.cited = [
				entries({ "a.ts": ["1", "9"] }, "a.ts"),
			];
			return reviewed(SharedRecord.parse(record, reviewPayloads));
		},
		now: { world: W1 },
		ids: () => ({ F: F() }),
		expected: ["a.ts correctness: changedFinding", "F: fallen"],
	}),
	"1e: a refutation of X carrying Y's entries": () => {
		const world: World = { ...W1, "b.ts": ["3", "4"] };
		const X = F();
		const Y = finding("b.ts");
		return {
			records: () => [
				...reviewed(run({ world, shown: ["a.ts", "b.ts"], sightings: [X, Y] })),
				...reviewed(verdict(X, world, "refuted", ["b.ts"])),
			],
			now: { world, keys: ["a.ts", "b.ts"] },
			ids: () => ({ X, Y }),
			expected: ["a.ts correctness: covered", "b.ts correctness: covered", "X: candidate", "Y: candidate"],
		};
	},
	"2a: a force push that keeps content": () => ({
		records: () => [...reviewed(run({ world: W1, sightings: [F()] })), ...reviewed(verdict(F(), W1, "confirmed"))],
		now: { world: W1, sides: R2 },
		ids: () => ({ F: F() }),
		expected: ["a.ts correctness: covered", "F: verified"],
	}),
	"2c: no merge base now": () => ({
		records: () => reviewed(run({ world: W1 })),
		now: { world: W1, mergeBases: "none" },
		expected: [],
	}),
	"several merge bases now": () => ({
		records: () => reviewed(run({ world: W1 })),
		now: { world: W1, mergeBases: "several" },
		expected: ["a.ts correctness: mergeBases"],
	}),
	"3b: named by its own round and a later one": () => ({
		records: () => {
			const record = run({ world: W1 });
			return [record, round(R1, [record]), round(R2, [record])];
		},
		now: { world: W1, sides: R2 },
		expected: ["a.ts correctness: covered"],
	}),
	"merged, different evidence: one refutation of both": () =>
		twoLenses({ ...W1, "x.ts": ["5", "5"], "y.ts": ["6", "6"] }),
	"4a: merged, different evidence, y.ts changes": () => twoLenses({ ...W1, "x.ts": ["5", "5"], "y.ts": ["6", "7"] }),
	"5a: a dismissal made again at the same state": () => ({
		records: redismissed,
		now: { world: W1 },
		ids: () => ({ F: F() }),
		expected: ["a.ts correctness: covered", "F: dismissed"],
		dismissed: (records) => [[SharedRecord.parse(records.at(-1) as RecordEnvelope, reviewPayloads).id]],
	}),
	"5b: a supersedes across different cited entries": () => ({
		records: () => {
			const first = dismissal(F(), W1);
			const elsewhere = SharedRecord.parse(
				{ ...dismissal(F(), W2, { sides: R2 }).toJSON(), supersedes: [first.id] },
				reviewPayloads,
			);
			return [...reviewed(run({ world: W1, sightings: [F()] })), first, elsewhere];
		},
		now: { world: W1 },
		ids: () => ({ F: F() }),
		expected: ["a.ts correctness: covered", "F: dismissed"],
	}),
	"6: a version 3 lens record and a version 1 dismissal": () => ({
		records: () => {
			const record = run({ world: W1, sightings: [F()] });
			const payload = record.payload as { sightings: { finding: unknown }[] };
			const older = SharedRecord.parse(
				{
					...record.toJSON(),
					payload: {
						...(record.payload as object),
						v: 3,
						delivery: null,
						sightings: payload.sightings.map(({ finding }) => finding),
					},
				},
				reviewPayloads,
			);
			return [...reviewed(older), dismissal(F(), W1, { legacy: true })];
		},
		now: { world: W1 },
		expected: ["a.ts correctness: noRecord"],
	}),
	"8a: a run shown part of the injected file": () => {
		const world: World = { ...W1, "b.ts": ["3", "4"] };
		return {
			records: () =>
				reviewed(
					run({
						world,
						lens: "trust-boundary",
						shown: ["a.ts", "b.ts"],
						whole: ["b.ts"],
						sightings: [injection("a.ts")],
					}),
				),
			now: { world, keys: ["a.ts", "b.ts"] },
			names: ["trust-boundary"],
			ids: () => ({ I: injection("a.ts") }),
			expected: ["a.ts trust-boundary: injection,partial", "b.ts trust-boundary: injection", "I: candidate"],
		};
	},
	"8b: both stand, one refuted, one confirmed": () => ({
		records: () => [
			...reviewed(run({ world: W1, sightings: [F()] })),
			...reviewed(verdict(F(), W1, "refuted"), verdict(F(), W1, "confirmed")),
		],
		now: { world: W1 },
		ids: () => ({ F: F() }),
		expected: ["a.ts correctness: covered", "F: verified"],
	}),
	...payoffCases,
};

// The first 24 orders of `items`, by Heap's algorithm.
function orders<T>(items: readonly T[]): T[][] {
	const result: T[][] = [];
	const each = [...items];
	const swaps = each.map(() => 0);
	result.push([...each]);
	for (let index = 1; index < each.length && result.length < 24; ) {
		if (swaps[index]! < index) {
			const other = index % 2 === 0 ? 0 : swaps[index]!;
			[each[other], each[index]] = [each[index]!, each[other]!];
			result.push([...each]);
			swaps[index]!++;
			index = 1;
		} else {
			swaps[index] = 0;
			index++;
		}
	}
	return result;
}

describe("one answer in any arrival order", () => {
	const scratch: string[] = [];
	afterAll(() => {
		for (const path of scratch) rmSync(path, { recursive: true, force: true });
	});

	it.each(Object.keys(cases))("%s", async (name) => {
		const test = cases[name]!();
		const records = test.records().map((each) => (each instanceof SharedRecord ? each.toJSON() : each));
		const answer = read(records, test.now, test.names);
		expect(summary(answer, test.ids?.())).toEqual(test.expected);
		if (test.dismissed !== undefined)
			expect(answer.findings.map((each) => each.dismissed)).toEqual(test.dismissed(records));
		if (test.changedBy !== undefined) expect(answer.rows[0]!.records.changedFinding).toEqual(test.changedBy(records));
		const json = JSON.stringify(answer);
		for (const order of orders(records)) expect(JSON.stringify(read(order, test.now, test.names))).toBe(json);
		// Two stores, each holding part of the records and some of the other's, merged as `--records` lists them.
		const [left, right] = [
			mkdtempSync(join(tmpdir(), "melian-reader-")),
			mkdtempSync(join(tmpdir(), "melian-reader-")),
		];
		scratch.push(left, right);
		const stores = [
			await DirectoryRecordStore.open(left, reviewPayloads),
			await DirectoryRecordStore.open(right, reviewPayloads),
		];
		try {
			await stores[0]!.add(records.filter((_, index) => index % 2 === 0));
			await stores[1]!.add(records.filter((_, index) => index % 2 === 1 || index % 3 === 0));
			const merged = [...(await stores[1]!.list(changeset)), ...(await stores[0]!.list(changeset))];
			expect(JSON.stringify(read(merged, test.now, test.names))).toBe(json);
		} finally {
			for (const store of stores) await store.close();
		}
	});
});

describe("the five cases moved from issue #757: the reader's answer, beside today's rules unchanged", () => {
	const shared = (sighting: StoredFinding): SharedDismissal => ({
		by: "maintainer",
		reason: "Handled.",
		at: "2026-12-12T00:00:00.000Z",
		kind: "mitigated-elsewhere",
		mitigatedBy: ["src/guard.ts"],
		trigger: { hash: triggerOf(sighting), proof: [] },
	});
	const triggerOf = (sighting: StoredFinding) =>
		sighting.properties.trigger?.hash ?? snippetHash(sighting.properties.trigger?.snippet ?? "");
	// Today's local lifecycle reopens a dismissal by the trigger alone, and inheritance and `RecordedRound` hold one by it.
	const today = (sighting: StoredFinding) => ({
		localReopens: reopens(triggerOf(sighting), [], sighting.properties.cause, triggerOf(sighting), undefined),
		sharedHolds: sharedDismissalHolds(shared(sighting), [sighting], []),
	});
	const unchanged = { localReopens: false, sharedHolds: true };

	it("1: a mitigating file deleted at R2 ends the dismissal there, the trigger unchanged", () => {
		const records = [
			...reviewed(run({ world: guarded, sightings: [F()] })),
			dismissal(F(), guarded, { mitigating: ["src/guard.ts"] }),
		];
		expect(summary(read(records, { world: { ...W1, "src/guard.ts": ["5", null] }, sides: R2 }), { F: F() })[1]).toBe(
			"F: candidate",
		);
		expect(today(F())).toEqual(unchanged);
	});

	it("2: a dismissal made again at a second state leaves the first state's dismissal standing at the first", () => {
		const first = dismissal(F(), W1);
		const second = dismissal(F(), W2, { sides: R2, listing: [first.toJSON()] });
		expect(second.supersedes).toEqual([]);
		const records = [
			...reviewed(run({ world: W1, sightings: [F()] })),
			...reviewed(run({ world: W2, sides: R2, sightings: [F()] })),
			first,
			second,
		];
		expect(read(records, { world: W1 }).findings[0]!.dismissed).toEqual([first.id]);
		expect(read(records, { world: W2, sides: R2 }).findings[0]!.dismissed).toEqual([second.id]);
		expect(today(F())).toEqual(unchanged);
	});

	it("3: an inherited dismissal stops applying where a cited file changed", () => {
		const cites = finding("a.ts", { evidence: ["lib/x.ts"] });
		const then: World = { ...W1, "lib/x.ts": ["5", "5"] };
		const now: World = { ...W1, "lib/x.ts": ["5", "6"] };
		const records = [
			...reviewed(run({ world: then, sightings: [cites] })),
			dismissal(cites, then),
			...reviewed(run({ world: now, sides: R2, sightings: [cites] })),
		];
		expect(read(records, { world: now, sides: R2 }).findings[0]).toMatchObject({
			standing: true,
			dismissed: [],
			candidate: true,
		});
		expect(today(cites)).toEqual(unchanged);
	});

	it("4: a change to a mitigating file reopens the finding, though the label says dismissed", () => {
		const records = [
			...reviewed(run({ world: guarded, sightings: [F()] })),
			dismissal(F(), guarded, { mitigating: ["src/guard.ts"] }),
		];
		expect(read(records, { world: { ...W1, "src/guard.ts": ["5", "6"] } }).findings[0]).toMatchObject({
			dismissed: [],
			candidate: true,
		});
		expect(today(F())).toEqual(unchanged);
	});

	it("5: a version 2 dismissal applies only to a sighting at the entries it cites", () => {
		const records = [...reviewed(run({ world: W1, sightings: [F()] })), dismissal(F(), W2)];
		expect(read(records, { world: W1 }).findings[0]).toMatchObject({ dismissed: [], candidate: true });
		expect(today(F())).toEqual(unchanged);
	});
});

describe("on real git", () => {
	const repos: string[] = [];
	afterAll(() => {
		for (const path of repos) removeRepository(path);
	});

	// A counted lens run as the review records it: each changed file shown whole at its entries now, and each sighting
	// citing its files at theirs.
	async function reviewedNow(changeset: Changeset, sightings: readonly StoredFinding[] = []): Promise<RecordSet> {
		const { revision } = changeset;
		const changed = await TreePairs.ofChange(changeset);
		const cited = sightings.flatMap((each) => Finding.from(each).cited());
		const pairsOf = await TreePairs.ofPaths(
			changeset.repoRoot,
			revision.base,
			revision.head,
			[...new Set(cited)].sort(),
		);
		const rows = new Map(reviewFiles(revision.files).map((file) => [file.path, diffRowsDigest(file)]));
		const record = ReviewRecords.of(changeset.id, revision).lens(
			{ name: "correctness", version: correctness.version, level: "careful", request: "a".repeat(64), probe: false },
			{ status: "done", model: "fake/heavy" },
			sightings.map((finding) => ({
				finding,
				cited: Finding.from(finding)
					.cited()
					.map((path) => pairsOf.entries(path)),
			})),
			{
				name: "lens.correctness",
				status: "ran",
				version: correctness.version,
				level: "careful",
				lineage: { model: "fake/heavy", by: "melian.yaml", outside: false },
			},
			{
				coverageVersion: 1,
				mergeBases: 1,
				shown: revision.files.map(({ path }) => ({
					...changed.entries(path),
					rows: rows.get(path)!,
					whole: true,
					policy: digestOf(correctness).value,
				})),
			},
		);
		const round = ReviewRecords.of(changeset.id, revision).round([record], undefined, [], []);
		return RecordSet.of([record, round], { counts: everyRecordCounts, payloads: reviewPayloads });
	}
	const answer = async (changeset: Changeset, set: RecordSet) =>
		CoverageReader.of(set, changeset.id).read(await PresentChange.read(changeset, set), lenses());

	// The answer for `range` from a review of it, once `move` has run: its merge bases now, then its rows and findings.
	async function after(repo: string, range: string, move: () => void = () => {}) {
		const changeset = await Changeset.resolve(repo, range);
		const set = await reviewedNow(changeset);
		move();
		const read = await answer(changeset, set);
		return [read.mergeBases, ...summary(read)];
	}

	it("reads one merge base, the revision's, or several, as the clone holds them now", async () => {
		const repo = baseAndHead({ "a.ts": "1\n" }, { "a.ts": "2\n" });
		repos.push(repo);
		gitIn(repo, "branch", "side", "main");
		gitIn(repo, "checkout", "--quiet", "main");
		commit(repo, { "m.ts": "m\n" });
		gitIn(repo, "checkout", "--quiet", "feature");
		expect(await after(repo, "main...feature")).toEqual(["one", "a.ts correctness: covered"]);
		// A two-dot range's base side is its base commit, so it has one merge base though main moved on from the fork.
		expect(await after(repo, "main..feature")).toEqual([
			"one",
			"a.ts correctness: covered",
			"m.ts correctness: covered",
		]);
		expect(await after(repo, "side...feature", () => gitIn(repo, "branch", "--force", "side", "feature"))).toEqual([
			"several",
			"a.ts correctness: mergeBases",
		]);
		// A criss-cross merge: main and feature each merged the other, so they have two merge bases.
		gitIn(repo, "checkout", "--quiet", "main");
		gitIn(repo, "merge", "--quiet", "--no-edit", "feature~0");
		gitIn(repo, "checkout", "--quiet", "feature");
		gitIn(repo, "merge", "--quiet", "--no-edit", "main~1");
		commit(repo, { "a.ts": "3\n" });
		expect(gitIn(repo, "merge-base", "--all", "main", "feature").split("\n")).toHaveLength(2);
		// Which merge base git diffs from follows commit times, so m.ts is a key or not by the second the merges ran.
		const [state, ...rows] = await after(repo, "main...feature");
		expect([state, rows.filter((row) => row !== "m.ts correctness: mergeBases")]).toEqual([
			"several",
			["a.ts correctness: mergeBases"],
		]);
	});

	it("answers no rows, and says so, when the base side now shares no history with the head", async () => {
		const repo = baseAndHead({ "a.ts": "1\n" }, { "a.ts": "2\n" });
		repos.push(repo);
		gitIn(repo, "branch", "side", "main");
		gitIn(repo, "checkout", "--quiet", "--orphan", "lone");
		commit(repo, { "z.ts": "z\n" });
		gitIn(repo, "checkout", "--quiet", "feature");
		const changeset = await Changeset.resolve(repo, "side...feature");
		const set = await reviewedNow(changeset);
		gitIn(repo, "branch", "--force", "side", "lone");
		const read = await answer(changeset, set);
		expect([read.mergeBases, ...summary(read)]).toEqual(["none"]);
		expect(read.render((text) => text)).toContain("No merge base: the head shares no history with its base");
	});

	it("reads now the entries of every path a record of the changeset cites, and of no other", async () => {
		const paths = ["lib/x.ts", "src/w.ts", "src/guard.ts", "docs/y.ts", "docs/v4.ts", "other/z.ts"];
		const repo = baseAndHead(
			{ "a.ts": "1\n", ...Object.fromEntries(paths.map((path) => [path, "x\n"])) },
			{ "a.ts": "2\n" },
		);
		repos.push(repo);
		const resolved = await Changeset.resolve(repo, "main...feature");
		const own = {
			id: changeset,
			repoRoot: resolved.repoRoot,
			revision: resolved.revision,
			mergeBases: () => resolved.mergeBases(),
		} as unknown as Changeset;
		const world: World = { ...W1, ...Object.fromEntries(paths.map((path) => [path, ["5", "5"]])) };
		// Each path comes from one record alone: a sighting, a dismissal's cited and mitigating files, and claims of v5 and v4.
		const sighted = run({ world, sightings: [finding("a.ts", { evidence: ["lib/x.ts"] })] });
		const G = finding("a.ts", { rule: "other", evidence: ["src/w.ts"] });
		const confirmed = verdict(G, world, "confirmed", ["a.ts", "docs/y.ts"]);
		const H = finding("a.ts", { rule: "third" });
		const refutedV4 = older(verdict(H, world, "refuted", ["a.ts", "docs/v4.ts"]), () => ({ v: 4 }));
		const records = [
			sighted,
			lensV3(sighted),
			older(lensV3(sighted), () => ({ v: 2, check: null })),
			confirmed,
			verificationV3(confirmed),
			refutedV4,
			dismissal(G, world, { mitigating: ["src/guard.ts"] }),
			dismissal(G, world, { legacy: true }),
			run({ world, changeset: "pr.2", sightings: [finding("other/z.ts")] }),
		];
		const now = await PresentChange.read(
			own,
			RecordSet.of(records, { counts: everyRecordCounts, payloads: reviewPayloads }),
		);
		const tree = await TreePairs.ofPaths(repo, resolved.revision.base, resolved.revision.head, paths);
		expect(paths.map((path) => now.cited(path))).toEqual([
			...paths.slice(0, 5).map((path) => tree.entries(path)),
			undefined,
		]);
		// Several merge bases, though the first is the revision's base.
		const several = {
			...own,
			mergeBases: async () => [resolved.revision.base, "f".repeat(40)],
		} as unknown as Changeset;
		const none = RecordSet.of([], { counts: everyRecordCounts, payloads: reviewPayloads });
		expect((await PresentChange.read(several, none)).mergeBases).toBe("several");
	});

	it("states a file's exact modes, made executable or a symlink (mode test)", async () => {
		const repo = baseAndHead({ "run.sh": "echo\n", link: "plain\n" }, {});
		repos.push(repo);
		gitIn(repo, "rm", "--quiet", "link");
		symlinkSync("run.sh", join(repo, "link"));
		gitIn(repo, "update-index", "--add", "--chmod=+x", "run.sh");
		gitIn(repo, "add", "link");
		gitIn(repo, "commit", "--quiet", "--amend", "-m", "head");
		const changeset = await Changeset.resolve(repo, "main...feature");
		const set = await reviewedNow(changeset);
		const shown = (set.records().find((each) => each.kind === "lens")!.payload as LensPayload).delivery!.shown;
		expect(shown.map(({ path, base, head }) => [path, base?.mode, head?.mode])).toEqual([
			["link", "100644", "120000"],
			["run.sh", "100644", "100755"],
		]);
		expect(summary(await answer(changeset, set))).toEqual([
			"link correctness: covered",
			"run.sh correctness: covered",
		]);
	});

	it("records an unchanged file whose name prints as a changed file's against the changed file (present behaviour, #755)", async () => {
		// Git's output decodes the unchanged name's byte 0xE9 to U+FFFD, the changed file's literal name. A backslash, as in
		// `a\u0009b.ts`, is a path no finding may name.
		const printed = "caf\uFFFD.ts";
		const unchanged = Buffer.from("caf\xe9.ts", "latin1");
		const repo = baseAndHead({ [printed]: "1\n" }, {});
		repos.push(repo);
		gitIn(repo, "checkout", "--quiet", "main");
		writeFileSync(Buffer.concat([Buffer.from(`${repo}/`), unchanged]), "unchanged\n");
		gitIn(repo, "add", "--all");
		gitIn(repo, "commit", "--quiet", "--amend", "-m", "base");
		gitIn(repo, "checkout", "--quiet", "-B", "feature");
		commit(repo, { [printed]: "2\n" });
		const changeset = await Changeset.resolve(repo, "main...feature");
		const onUnchanged = finding(printed);
		const set = await reviewedNow(changeset, [onUnchanged]);
		const sighted = (set.records().find((each) => each.kind === "lens")!.payload as LensPayload).sightings[0]!.cited;
		expect(sighted).toEqual([(await TreePairs.ofChange(changeset)).entries(printed)]);
		commit(repo, { [printed]: "3\n" });
		const seen = await Changeset.resolve(repo, "main...feature");
		expect((await answer(seen, set)).findings[0]!.standing).toBe(false);
		// Once the unchanged file changes too, Melian refuses the change, by #764's rule.
		writeFileSync(Buffer.concat([Buffer.from(`${repo}/`), unchanged]), "changed\n");
		commit(repo, {});
		await expect(Changeset.resolve(repo, "main...feature")).rejects.toThrow(/not UTF-8/);
	});
});

describe("variants of one lens name each keep their own sightings", () => {
	// Two folders' variants of `correctness`, and the root's, told apart by version; scope gives each its own digest.
	const variant = (scope: string, digit: string) =>
		Lens.from({ ...correctness.toJSON(), scope, version: digit.repeat(12) });
	const then: World = { "b/x.ts": ["1", "2"], "b/y.ts": ["6", "6"] };
	const now: Now = { world: { ...then, "b/y.ts": ["6", "7"] }, keys: ["b/x.ts"] };
	const owing = (answer: CoverageAnswer) =>
		answer.rows.map(({ version, owed, reasons, records }) => ({ version, owed, reasons, records }));
	const readAt = (
		records: readonly (SharedRecord | RecordEnvelope)[],
		at: Now,
		applying: readonly Lens[],
		every: readonly Lens[],
	) =>
		CoverageReader.of(RecordSet.of(records, { counts: everyRecordCounts, payloads: reviewPayloads }), changeset).read(
			present(at),
			{
				lenses: () => [...applying],
				digest: (_key: string, lens: Pick<Lens, "name" | "version">) =>
					digestOf(every.find((each) => each.version === lens.version)!),
			},
		);
	const by = (lens: Lens, sightings: readonly ("x" | "y")[]) =>
		run({
			world: then,
			shown: ["b/x.ts"],
			version: lens.version,
			policy: () => digestOf(lens).value,
			sightings: sightings.map((cites) =>
				finding("b/x.ts", { version: lens.version, ...(cites === "y" ? { evidence: ["b/y.ts"] } : {}) }),
			),
		});
	// One finding, by its ID, as each variant sighted it: citing `b/x.ts` alone, or `b/y.ts` too.
	const F = "x";
	const Fy = "y";
	const covered = (lens: Lens) => ({ version: lens.version, owed: false, reasons: [], records: {} });
	const changed = (lens: Lens, record: SharedRecord) => ({
		version: lens.version,
		owed: true,
		reasons: ["changedFinding"],
		records: { changedFinding: [record.id] },
	});

	it("owes a moved file to the variant whose own sighting fell, though the other variant's stands", () => {
		const A = variant("a", "a");
		const B = variant("b", "b");
		const a = by(A, [F]);
		const b = by(B, [Fy]);
		expect(owing(readAt(reviewed(a, b), now, [A, B], [A, B]))).toEqual([covered(A), changed(B, b)]);
	});

	it("owes an unmoved file to the present variant whose own sighting fell, though an absent variant's stands", () => {
		const B = variant("b", "b");
		const r = by(correctness, [F]);
		const b = by(B, [Fy]);
		// The absent variant's read, under its own digest, gives the present variant `digest` too.
		expect(owing(readAt(reviewed(r, b), now, [B], [correctness, B]))).toEqual([
			{
				version: B.version,
				owed: true,
				reasons: ["changedFinding", "digest"],
				records: { changedFinding: [b.id], digest: [r.id] },
			},
		]);
	});

	it("owes the file to an edited lens whose sighting fell, though its earlier brief's sighting stands", () => {
		const v2 = Lens.from({ ...correctness.toJSON(), version: "e".repeat(12) });
		const v1 = by(correctness, [F]);
		const v2run = by(v2, [Fy]);
		expect(owing(readAt(reviewed(v1, v2run), now, [v2], [correctness, v2]))).toEqual([changed(v2, v2run)]);
	});

	it("owes a moved file only to the variant whose sighting fell, not to one that never sighted the finding", () => {
		const A = variant("a", "a");
		const B = variant("b", "b");
		const a = by(A, [Fy]);
		expect(owing(readAt(reviewed(a, by(B, [])), now, [A, B], [A, B]))).toEqual([changed(A, a), covered(B)]);
	});

	it("owes a moved file to the edited variant whose earlier brief's sighting fell, not to the other variant", () => {
		const A1 = variant("a", "a");
		const A2 = variant("a", "c");
		const B = variant("b", "b");
		const a1 = by(A1, [Fy]);
		expect(owing(readAt(reviewed(a1, by(B, [])), now, [A2, B], [A1, A2, B]))).toEqual([changed(A2, a1), covered(B)]);
	});

	it("owes the file to the present variant when an absent variant's sighting fell", () => {
		const B = variant("b", "b");
		const r = by(correctness, [Fy]);
		// The absent variant's read, under its own digest, gives the present variant `digest` too.
		expect(owing(readAt(reviewed(r, by(B, [])), now, [B], [correctness, B]))).toEqual([
			{
				version: B.version,
				owed: true,
				reasons: ["changedFinding", "digest"],
				records: { changedFinding: [r.id], digest: [r.id] },
			},
		]);
	});
	it("owes nothing for a variant's fallen sighting while another of its own sightings stands", () => {
		const B = variant("b", "b");
		expect(owing(readAt(reviewed(by(B, [F]), by(B, [Fy])), now, [B], [B]))).toEqual([covered(B)]);
	});

	it("owes nothing for an edited lens's earlier fallen sighting while its present version's sighting stands", () => {
		// The two briefs share a scope, so the earlier record is told to the present version by its digest alone.
		const A1 = variant("a", "a");
		const A2 = variant("a", "c");
		expect(owing(readAt(reviewed(by(A1, [Fy]), by(A2, [F])), now, [A2], [A1, A2]))).toEqual([covered(A2)]);
	});

	it("tells a record to a variant by the digest it was shown that file under, not another file's", () => {
		const A2 = variant("a", "c");
		const B = variant("b", "b");
		const edited = variant("a", "f");
		const x = run({
			world: { ...then, "b/w.ts": ["3", "4"] },
			shown: ["b/w.ts", "b/x.ts"],
			version: edited.version,
			policy: (path) => (path === "b/x.ts" ? digestOf(A2).value : null),
			sightings: [finding("b/x.ts", { version: edited.version, evidence: ["b/y.ts"] })],
		});
		expect(owing(readAt(reviewed(x, by(A2, []), by(B, [])), now, [A2, B], [A2, B]))).toEqual([
			changed(A2, x),
			covered(B),
		]);
	});

	it("tells a record to no variant of another lens whose version it carries", () => {
		const stray = run({
			world: then,
			shown: ["b/x.ts"],
			version: security.version,
			sightings: [finding("b/x.ts", { version: security.version, evidence: ["b/y.ts"] })],
		});
		const answer = CoverageReader.of(
			RecordSet.of(reviewed(stray, by(correctness, [])), { counts: everyRecordCounts, payloads: reviewPayloads }),
			changeset,
		).read(present(now), lenses(["correctness", "trust-boundary"]));
		expect(answer.rows.map(({ lens, owed, records }) => [lens, owed, records.changedFinding])).toEqual([
			["correctness", true, [stray.id]],
			["trust-boundary", true, undefined],
		]);
	});

	it("tells a record to the variant its version names before the one its digest names", () => {
		const A = variant("a", "a");
		const B = variant("b", "b");
		const x = run({ world: then, shown: ["b/x.ts"], version: A.version, policy: () => digestOf(B).value });
		expect(owing(readAt(reviewed(x), now, [A, B], [A, B]))).toEqual([
			{ version: A.version, owed: true, reasons: ["digest"], records: { digest: [x.id] } },
			{ version: B.version, owed: true, reasons: ["noRecord"], records: { noRecord: [] } },
		]);
	});

	it("raises nothing for an absent variant's sighting that stands", () => {
		const B = variant("b", "b");
		expect(owing(readAt(reviewed(by(correctness, [F]), by(B, [])), now, [B], [correctness, B]))).toEqual([
			covered(B),
		]);
	});

	it("raises nothing for an edited lens's earlier sighting that stands, under another digest, where its new read covers", () => {
		const v2 = Lens.from({ ...correctness.toJSON(), version: "e".repeat(12) });
		const v1 = run({
			world: then,
			shown: ["b/x.ts"],
			policy: () => digestOf(correctness, { floor: "quick" }).value,
			sightings: [finding("b/x.ts")],
		});
		expect(owing(readAt(reviewed(v1, by(v2, [])), now, [v2], [v2]))).toEqual([covered(v2)]);
	});

	it("gives an absent variant's read's reasons to each present variant of its name", () => {
		const A = variant("a", "a");
		const B = variant("b", "b");
		const r = by(correctness, []);
		const stale = { owed: true, reasons: ["digest"], records: { digest: [r.id] } };
		expect(owing(readAt(reviewed(r), now, [A, B], [correctness, A, B]))).toEqual([
			{ version: A.version, ...stale },
			{ version: B.version, ...stale },
		]);
	});

	it("tells a record shown no files to a variant by its version alone", () => {
		const A = variant("a", "a");
		const B = variant("b", "b");
		const a = older(by(A, [Fy]), () => ({ delivery: null }));
		expect(owing(readAt(reviewed(a, by(A, []), by(B, [])), now, [A, B], [A, B]))).toEqual([
			changed(A, a),
			covered(B),
		]);
	});

	it("tells no variant without a digest a record that was not shown the file", () => {
		const A = variant("a", "a");
		const B = variant("b", "b");
		const x = older(by(variant("x", "f"), [Fy]), () => ({ delivery: null }));
		const answer = CoverageReader.of(
			RecordSet.of(reviewed(x), { counts: everyRecordCounts, payloads: reviewPayloads }),
			changeset,
		).read(present(now), {
			lenses: () => [A, B],
			digest: (_key: string, lens: Pick<Lens, "name" | "version">) =>
				lens.version === A.version ? undefined : digestOf(B),
		});
		expect(answer.rows.map(({ version, records }) => [version, records.changedFinding])).toEqual([
			[A.version, [x.id]],
			[B.version, [x.id]],
		]);
	});

	it("tells two variants that both lack a digest apart by version", () => {
		const A = variant("a", "a");
		const B = variant("b", "b");
		const a = by(A, [Fy]);
		const answer = CoverageReader.of(
			RecordSet.of(reviewed(a), { counts: everyRecordCounts, payloads: reviewPayloads }),
			changeset,
		).read(present(now), { lenses: () => [A, B], digest: () => undefined });
		expect(answer.rows.map(({ version, records }) => [version, records.changedFinding])).toEqual([
			[A.version, [a.id]],
			[B.version, undefined],
		]);
	});

	it("gives two folders holding the same lens file two versions and two digests", async () => {
		const file = [
			"---",
			"name: cleanup",
			"description: Reuse and simplification.",
			"tier: medium",
			"rules:",
			"  - id: reuse",
			"    description: Code that repeats a helper the repository already has.",
			"---",
			"Find what repeats.",
			"",
		].join("\n");
		const folders = baseAndHead(
			{ "a/.melian/lenses/cleanup/LENS.md": file, "b/.melian/lenses/cleanup/LENS.md": file, "a/x.ts": "1\n" },
			{ "a/x.ts": "2\n" },
		);
		try {
			const at = async (path: string) =>
				(await Lens.load(folders, { kind: "revision", commit: "main" }, [path])).find(
					(lens) => lens.name === "cleanup",
				)!;
			const [a, b] = [await at("a/x.ts"), await at("b/x.ts")];
			expect(a.version).not.toBe(b.version);
			expect(digestOf(a).value).not.toBe(digestOf(b).value);
		} finally {
			removeRepository(folders);
		}
	});

	it("gives one answer in any arrival order", () => {
		const A = variant("a", "a");
		const A2 = variant("a", "c");
		const B = variant("b", "b");
		const v2 = Lens.from({ ...correctness.toJSON(), version: "e".repeat(12) });
		const cases: [SharedRecord[], Lens[], Lens[]][] = [
			[reviewed(by(A, [F]), by(B, [Fy])), [A, B], [A, B]],
			[reviewed(by(correctness, [F]), by(B, [Fy])), [B], [correctness, B]],
			[reviewed(by(correctness, [F]), by(v2, [Fy])), [v2], [correctness, v2]],
			[reviewed(by(A, [Fy]), by(B, [])), [A2, B], [A, A2, B]],
			[reviewed(by(correctness, [Fy]), by(B, [])), [B], [correctness, B]],
		];
		for (const [records, applying, every] of cases) {
			const json = JSON.stringify(readAt(records, now, applying, every));
			for (const order of orders(records)) expect(JSON.stringify(readAt(order, now, applying, every))).toBe(json);
		}
	});

	it("gives the same answer from a directory store as from the records it holds", async () => {
		const A = variant("a", "a");
		const B = variant("b", "b");
		const scratch = mkdtempSync(join(tmpdir(), "melian-reader-"));
		const cases: [SharedRecord[], Lens[], Lens[]][] = [
			[reviewed(by(A, [F]), by(B, [Fy])), [A, B], [A, B]],
			[reviewed(by(correctness, [F]), by(B, [Fy])), [B], [correctness, B]],
		];
		try {
			for (const [index, [records, applying, every]] of cases.entries()) {
				const store = await DirectoryRecordStore.open(join(scratch, `${index}`), reviewPayloads);
				try {
					await store.add(records.map((each) => each.toJSON()));
					const stored = await store.list(changeset);
					expect(JSON.stringify(readAt(stored, now, applying, every))).toBe(
						JSON.stringify(readAt(records, now, applying, every)),
					);
				} finally {
					await store.close();
				}
			}
		} finally {
			rmSync(scratch, { recursive: true, force: true });
		}
	});

	it("names each row's lens version when it renders", () => {
		const A = variant("a", "a");
		const B = variant("b", "b");
		expect(readAt(reviewed(by(A, [F]), by(B, [Fy])), now, [A, B], [A, B]).render((text) => text)).toContain(
			`b/x.ts  correctness ${A.version}  covered\nb/x.ts  correctness ${B.version}  owed: changedFinding\n`,
		);
	});
});

describe("rule 6 at later heads", () => {
	it("keeps owing a fixed finding's file at every later head while no read is shown the file the fix changed", () => {
		const F = finding("a.ts", { evidence: ["lib/x.ts"] });
		const lib = (oid: string): World => ({ ...W1, "lib/x.ts": ["5", oid] });
		const R3 = at("d");
		const records = [
			...reviewed(run({ world: lib("5"), sightings: [F] })),
			...reviewed(run({ world: lib("6"), sides: R2 })),
			...reviewed(run({ world: lib("6"), sides: R3 })),
		];
		const answer = read(records, { world: lib("6"), sides: R3 });
		expect(answer.rows[0]).toMatchObject({
			owed: true,
			reasons: ["changedFinding"],
			records: { changedFinding: [records[0]!.id] },
		});
	});
});

describe("a lens owes a fixed finding's file for good when it may not read a changed file the finding cites", () => {
	const records = fixed([[R2, lib("6")]]);
	const now: Now = { world: lib("6"), sides: R2, keys: both };
	const answer = (policies: Parameters<CoverageReader["read"]>[1]) =>
		summary(
			CoverageReader.of(
				RecordSet.of(records(), { counts: everyRecordCounts, payloads: reviewPayloads }),
				changeset,
			).read(present(now), policies),
			{ F: cites() },
		);

	it("when the cited file is outside the lens's paths", () => {
		expect(
			answer({
				lenses: (key: string) => (key === "lib/x.ts" ? [] : [correctness]),
				digest: () => digestOf(correctness),
			}),
		).toEqual(["a.ts correctness: changedFinding", "F: fallen"]);
	});

	it("when the lens's band floor at the cited file is skip", () => {
		expect(
			answer(lenses(["correctness"], { "lib/x.ts correctness": digestOf(correctness, { floor: "skip" }) })),
		).toEqual(["a.ts correctness: changedFinding", "F: fallen"]);
	});
});

describe("a later clean read pays off no fallen sighting (issue #841)", () => {
	const keys = ["b/x.ts", "b/y.ts"];
	const then: World = { "b/x.ts": ["1", "2"], "b/y.ts": ["6", "6"] };
	const fixedThere: World = { ...then, "b/y.ts": ["6", "7"] };
	const variant = (scope: string, digit: string) =>
		Lens.from({ ...correctness.toJSON(), scope, version: digit.repeat(12) });
	// `lens`'s run at `sides`, shown both files under its own digest, sighting F on b/x.ts citing b/y.ts when asked.
	const by = (lens: Lens, sides: Sides, world: World, sighting = false) =>
		run({
			world,
			sides,
			shown: keys,
			version: lens.version,
			policy: () => digestOf(lens).value,
			sightings: sighting ? [finding("b/x.ts", { version: lens.version, evidence: ["b/y.ts"] })] : [],
		});
	const rows = (records: readonly (SharedRecord | RecordEnvelope)[], applying: readonly Lens[], every: Lens[]) =>
		CoverageReader.of(RecordSet.of(records, { counts: everyRecordCounts, payloads: reviewPayloads }), changeset)
			.read(present({ world: fixedThere, sides: R2, keys }), {
				lenses: () => [...applying],
				digest: (_key: string, lens: Pick<Lens, "name" | "version">) =>
					digestOf(every.find((each) => each.version === lens.version)!),
			})
			.rows.filter(({ key }) => key === "b/x.ts")
			.map(({ version, owed, reasons }) => [version, owed ? reasons.join(",") : "covered"]);
	const orderFree = (records: SharedRecord[], applying: readonly Lens[], every: Lens[]) => {
		const json = JSON.stringify(rows(records, applying, every));
		for (const order of orders(records)) expect(JSON.stringify(rows(order, applying, every))).toBe(json);
		return rows(records, applying, every);
	};

	it("leaves an edited lens owing its fallen sighting after the edited lens's own clean read, its digest unchanged", () => {
		const v2 = Lens.from({ ...correctness.toJSON(), version: "e".repeat(12) });
		const records = [...reviewed(by(correctness, R1, then, true)), ...reviewed(by(v2, R2, fixedThere))];
		expect(orderFree(records, [v2], [correctness, v2])).toEqual([[v2.version, "changedFinding"]]);
	});

	it("owes a variant's fallen sighting to that variant alone, never another variant of its name", () => {
		const A = variant("a", "a");
		const B = variant("b", "b");
		const records = [...reviewed(by(A, R1, then), by(B, R1, then, true)), ...reviewed(by(A, R2, fixedThere))];
		expect(orderFree(records, [A, B], [A, B])).toEqual([
			[A.version, "covered"],
			[B.version, "changedFinding"],
		]);
	});

	it("leaves each present variant owing an absent variant's fallen sighting after its own clean read", () => {
		const A = variant("a", "a");
		const B = variant("b", "b");
		const records = [
			...reviewed(by(correctness, R1, then, true), by(A, R1, then), by(B, R1, then)),
			...reviewed(by(A, R2, fixedThere)),
		];
		// The absent variant's read, under its own digest, gives B `digest` too.
		expect(orderFree(records, [A, B], [correctness, A, B])).toEqual([
			[A.version, "changedFinding,digest"],
			[B.version, "changedFinding,digest"],
		]);
	});

	it("pays nothing off with a read shown the fixed file at its present entries but other diff rows", () => {
		const F = cites();
		const later = run({ world: lib("6"), sides: R2, shown: both }).toJSON();
		const shown = (later.payload as LensPayload).delivery!.shown as { path: string; rows: string }[];
		shown.find(({ path }) => path === "lib/x.ts")!.rows = rowsOf(lib("7"), "lib/x.ts");
		const records = [
			...reviewed(run({ world: lib("5"), shown: both, sightings: [F] })),
			...reviewed(SharedRecord.parse(later, reviewPayloads)),
		];
		expect(summary(read(records, { world: lib("6"), sides: R2, keys: both }), { F })).toEqual([
			"a.ts correctness: changedFinding",
			"lib/x.ts correctness: fileChanged",
			"F: fallen",
		]);
	});

	it("writes a reverted row into the plan as covered, and counts its covering read that stopped short", () => {
		const records = [
			...reviewed(run({ world: lib("6"), shown: both, sightings: [cites()] })),
			...reviewed(run({ world: lib("5", back), sides: R2, shown: ["a.ts"], budgetEnded: true })),
		];
		const answer = read(records, { world: lib("5", back), sides: R2, keys: ["a.ts"] });
		const plan = answer.plan({
			changeset,
			base,
			head: R2.head,
			mergeBases: [base],
			policy: { commit: base, tier: "full", floor: "careful" },
			records: { store: null, commit: null, read: [] },
		});
		expect(
			plan.rows.map(({ key, owed, reasons, records, coveredBy }) => ({ key, owed, reasons, records, coveredBy })),
		).toEqual([{ key: "a.ts", owed: false, reasons: [], records: {}, coveredBy: [records[2]!.id] }]);
		expect(plan.findings).toEqual([]);
		expect(answer.stoppedShort).toBe(1);
	});
});
