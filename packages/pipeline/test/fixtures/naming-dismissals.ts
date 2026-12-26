// Real git repositories, the records rounds leave of them, and the dismissals a person makes of what those report.
import {
	type AccountPayloadV4,
	Adjudication,
	Changeset,
	canonicalHash,
	canonicalJson,
	type DismissalPayloadV3,
	defaultConfig,
	everyRecordCounts,
	Finding,
	Lens,
	LevelBand,
	type RecordEnvelope,
	RecordSet,
	Revision,
	reviewPayloads,
	type ScrutinyLevel,
	SharedRecord,
	StandardsReading,
	type StoredFinding,
	snippetHash,
	TierAccount,
	trustFloorProtects,
} from "@melian-agent/core";
import { reportsOf } from "../../src/answered-reports.ts";
import { CoverageReader, PresentChange } from "../../src/coverage-reader.ts";
import { TreePairs } from "../../src/file-coverage.ts";
import { diffRowsDigest, reviewFiles } from "../../src/lens-tools.ts";
import { PolicyDigest } from "../../src/policy-digest.ts";
import { type Closing, RecordedRound } from "../../src/recorded-round.ts";
import { ReviewRecords } from "../../src/review-records.ts";
import { countedBy, ownAccount } from "../../src/round-account.ts";
import { countedSightings, judged, owing, settle, unsettledBy } from "../../src/settled-round.ts";
import { verifierVersion } from "../../src/verification-instructions.ts";
import { commit, createRepository, gitIn, lines, removeRepository } from "./repo.ts";

export type Named = DismissalPayloadV3["sightings"][number];
/** A dismissal before it is a record, so a test can build one no command would write. */
export type Naming = { changeset: string; key: string; supersedes?: string[]; payload: DismissalPayloadV3 };
const byName = (a: Named, b: Named) =>
	canonicalJson([a.round, a.record, a.finding]) < canonicalJson([b.round, b.record, b.finding]) ? -1 : 1;
// The record of `d`, its reports in order, as its payload check requires.
export const recordOf = ({ payload, ...fields }: Naming): SharedRecord =>
	SharedRecord.parse(
		{
			v: 1,
			kind: "dismissal",
			...fields,
			payload: {
				...payload,
				sightings: [...payload.sightings].sort(byName),
			},
		},
		reviewPayloads,
	);
export const idOf = (d: Naming) => recordOf(d).id;
const standing = (all: readonly Naming[]) => {
	const replaced = new Set(all.flatMap(({ supersedes }) => supersedes ?? []));
	return all.filter((d) => !replaced.has(idOf(d)));
};

export const thirty = (name: string, edits: Record<number, string> = {}) =>
	lines(...Array.from({ length: 30 }, (_, i) => edits[i + 1] ?? `${name} ${i + 1}`));
let repo: string;
let loaded: Lens[];
let requests = 0;
export async function open(): Promise<string> {
	repo = createRepository();
	commit(repo, {
		"a.ts": thirty("a"),
		"b.ts": thirty("b"),
		"lib/x.ts": thirty("x"),
		"src/guard.ts": thirty("g"),
		"melian.yaml": "tiers: {}\n",
	});
	gitIn(repo, "checkout", "--quiet", "-b", "feature");
	commit(repo, { "a.ts": thirty("a", { 5: "a five" }), "b.ts": thirty("b", { 5: "b five" }) });
	loaded = await Lens.load(repo, { kind: "revision", commit: "main" }, ["a.ts"]);
	return repo;
}
export const close = () => removeRepository(repo);
export const lens = (name: string) => loaded.find((l) => l.name === name)!;
export const change = () => Changeset.resolve(repo, "main...feature");
export const pairsOf = async ({ revision }: Changeset, paths: readonly string[]) => {
	const pairs = await TreePairs.ofPaths(repo, revision.base, revision.head, [...paths]);
	return paths.map((path) => pairs.entries(path));
};
const digestOf = (name: string, floor: ScrutinyLevel) =>
	PolicyDigest.of({
		lens: lens(name),
		band: LevelBand.of(undefined, floor),
		applying: loaded.map((l) => l.name),
		standards: StandardsReading.from([]),
		lensRoute: { model: "fake/heavy" },
		models: {},
	});

type F = {
	lens?: string;
	level?: string;
	severity?: "P0" | "P1" | "P2" | "P3";
	at?: number;
	end?: number;
	cites?: readonly (readonly [string, number, number, ("base" | "head")?])[];
	trigger?: string;
	cause?: "introduced" | "affected";
	rule?: string;
	file?: string;
	why?: string;
	version?: string;
	snippet?: string;
	check?: string;
};
export const finding = (f: F = {}): StoredFinding =>
	Finding.create({
		rule: f.rule ?? "wrong-result",
		message: "Wrong result",
		file: f.file ?? "a.ts",
		startLine: f.at ?? 5,
		endLine: f.end ?? f.at ?? 5,
		snippet: f.snippet ?? "a five",
		occurrence: 0,
		severity: f.severity ?? "P1",
		cause: "introduced",
		...(f.check ? {} : { failureScenario: "A caller gets the wrong result" }),
		source: f.check
			? { check: f.check, version: f.version ?? "1.0.0" }
			: {
					check: `lens.${f.lens ?? "correctness"}`,
					version: `${f.version ?? lens(f.lens ?? "correctness").version}@${f.level ?? "careful"}`,
				},
		...(f.trigger === undefined ? {} : { trigger: { file: f.file ?? "a.ts", index: 0, snippet: f.trigger } }),
		explanation: { what: "Wrong", whyHere: f.why ?? "Here", whatToDo: "Fix it" },
		...(f.cites === undefined
			? {}
			: {
					evidence: f.cites.map(([file, startLine, endLine, revision = "head" as const]) => ({
						file,
						startLine,
						endLine,
						role: "context" as const,
						revision,
						snippet: "y",
					})),
				}),
	}).toJSON();

type R = {
	lens?: string;
	level?: ScrutinyLevel;
	shown?: readonly string[];
	partial?: boolean;
	escalates?: { kept: string[]; to?: ScrutinyLevel };
	capped?: number;
	version?: string;
	floor?: ScrutinyLevel;
	none?: boolean;
	probe?: boolean;
};
export async function run(sightings: readonly StoredFinding[] = [], r: R = {}): Promise<SharedRecord> {
	const cs = await change();
	const name = r.lens ?? "correctness";
	const version = r.version ?? lens(name).version;
	const level = r.level ?? "careful";
	const changed = await TreePairs.ofChange(cs);
	const rows = new Map(reviewFiles(cs.revision.files).map((f) => [f.path, diffRowsDigest(f)]));
	return ReviewRecords.of(cs.id, cs.revision).lens(
		{ name, version, level, request: (++requests).toString(16).padStart(64, "0"), probe: r.probe ?? false },
		{
			status: "done",
			model: "fake/heavy",
			...(r.capped ? { capped: r.capped } : {}),
			...(r.escalates
				? {
						escalation: {
							trigger: { kind: "severity" as const, severity: "P1" as const },
							to: `${name}@${version}@${r.escalates.to ?? "careful"}`,
							carried: sightings.map((s) => s.properties.id),
							kept: r.escalates.kept,
							refuted: [],
						},
					}
				: {}),
		},
		await Promise.all(
			sightings.map(async (s) => ({ finding: s, cited: await pairsOf(cs, Finding.from(s).cited()) })),
		),
		r.escalates
			? undefined
			: {
					name: `lens.${name}`,
					status: "ran",
					version,
					level,
					lineage: { model: "fake/heavy", by: "melian.yaml", outside: false },
				},
		{
			coverageVersion: 1,
			mergeBases: 1,
			shown: (r.shown ?? ["a.ts", "b.ts"]).map((p) => ({
				...changed.entries(p),
				rows: rows.get(p)!,
				whole: !r.partial,
				policy: digestOf(name, r.floor ?? "careful").value,
			})),
		},
	);
}
type C = {
	of: StoredFinding;
	verdict?: "confirmed" | "refuted" | "plausible";
	lowered?: { from: "P0" | "P1"; to: "P3"; reason: string };
};
export async function verify(
	shown: readonly SharedRecord[],
	claims: readonly C[],
	carried?: { records: SharedRecord[]; of: StoredFinding[] },
): Promise<SharedRecord> {
	const cs = await change();
	return ReviewRecords.of(cs.id, cs.revision).verification((++requests).toString(16).padStart(64, "0"), {
		shown,
		claims: await Promise.all(
			claims.map(async ({ of, verdict = "confirmed", lowered }) => ({
				id: of.properties.id,
				source: of.properties.source,
				cited: await pairsOf(cs, Finding.from(of).cited()),
				verification: {
					verdict,
					reason: verdict,
					executor: "llm" as const,
					model: "fake/heavy",
					version: verifierVersion,
					...(lowered ? { lowered } : {}),
				},
			})),
		),
		dismissals: [],
		outcomes: claims.map(({ of }) => ({
			candidate: of.properties.id,
			members: [of.properties.id],
			outcome: { status: "done" as const, model: "fake/heavy" },
		})),
		check: { name: "verifier", status: "ran", version: verifierVersion },
		...(carried
			? {
					carried: {
						records: carried.records,
						sightings: carried.records.flatMap((r) =>
							carried.of.map((s) => ({ record: r.id, finding: canonicalHash(s) })),
						),
					},
				}
			: {}),
	});
}
export async function round(read: readonly SharedRecord[]): Promise<SharedRecord[]> {
	const cs = await change();
	return [...read, ReviewRecords.of(cs.id, cs.revision).round(read, undefined, [], [])];
}
export async function dismiss2(
	s: StoredFinding,
	listing: readonly SharedRecord[] = [],
	o: { trigger?: string; at?: string } = {},
): Promise<SharedRecord> {
	const cs = await change();
	return ReviewRecords.of(cs.id, cs.revision).made(
		{
			finding: s.properties.id,
			by: "maintainer",
			reason: `Handled ${canonicalHash(s).slice(0, 8)}.`,
			at: o.at ?? "2026-12-12T00:00:00.000Z",
			severity: "P1",
			sighting: { revision: Revision.key(cs.revision), finding: s },
			rounds: [],
			trigger: {
				hash: o.trigger ?? s.properties.trigger?.hash ?? snippetHash(s.properties.trigger?.snippet ?? ""),
				proof: [],
			},
			kind: "false-positive",
			cited: await pairsOf(cs, Finding.from(s).cited()),
			mitigating: [],
		},
		listing.map((r) => r.toJSON()),
		{ asks: () => true } as never,
	);
}
export async function check(
	name: string,
	sightings: readonly StoredFinding[],
	result: object = {},
): Promise<SharedRecord> {
	const cs = await change();
	return ReviewRecords.of(cs.id, cs.revision).check(
		"r",
		{
			name,
			status: "ran",
			version: "1.0.0",
			findings: sightings.length,
			notes: [],
			reason: "",
			error: "",
			...result,
		} as never,
		sightings,
	);
}

export type Reading = {
	clock?: () => number;
	// The lenses that apply to each file; "correctness" alone by default.
	applies?: (path: string) => readonly string[];
	floor?: ScrutinyLevel;
	/** The dismissals beside the records. */
	naming?: readonly Naming[];
	/** Every record the reader was given, when the answer is computed from fewer. */
	store?: readonly SharedRecord[];
};
export const setOf = (records: readonly (SharedRecord | object)[]) =>
	RecordSet.of(records as SharedRecord[], { counts: everyRecordCounts, payloads: reviewPayloads });

// The coverage answer now, over `records` and the version 3 dismissals, and what a round at a basis decides on it.
export async function decide(
	records: readonly SharedRecord[],
	{ applies = () => ["correctness"], floor = "careful", naming = [], store, clock }: Reading = {},
) {
	const cs = await change();
	const made = naming.map(recordOf);
	const set = setOf([...records, ...made]);
	const held = store === undefined ? set : setOf([...store, ...records, ...made]);
	const present = await PresentChange.read(cs, set, { store: held, ...(clock === undefined ? {} : { clock }) });
	const at = (path: string) => applies(path).map(lens);
	const answer = CoverageReader.of(set, cs.id, held).read(present, {
		lenses: at,
		unchanged: at,
		removed: () => false,
		digest: (_, { name }) => digestOf(name, floor),
		verifierAccepts: () => true,
	});
	const now = Revision.key(cs.revision);
	const reported = set
		.records()
		.filter((r) => r.kind === "check" && r.revision === now)
		.flatMap(reportsOf);
	const counted = countedSightings(answer, reported);
	const why = owing(answer) ?? unsettledBy(counted);
	const { findings, advice } = settle(counted, () => defaultConfig as never);
	const verdict = new Adjudication({
		findings,
		manifest: [],
		checks: [],
		config: () => defaultConfig as never,
		verificationRan: false,
		unverifiedLevel: ({ id }) => advice.has(id),
		revision: cs.revision,
	}).adjudicate();
	const status = why !== undefined ? "not-reviewed" : verdict.blocking ? "failure" : "success";
	return {
		status,
		why,
		answer,
		counted,
		set,
		now,
		unanswered: answer.unanswered,
		states: findings.map(({ properties }) => `${properties.status} ${properties.severity}`),
		owed: answer.rows.filter((row) => row.owed).map((row) => `${row.key} ${row.lens}: ${row.reasons.join(", ")}`),
	};
}

export type By = { by?: string; reason?: string; at?: string; kind?: string; mitigatedBy?: string[] };
// `melian dismiss`, steps 3 to 6: one record for `of`'s finding, or `undefined` when it writes nothing.
export async function dismiss(
	records: readonly SharedRecord[],
	of: StoredFinding,
	how: By = {},
	reading: Reading = {},
): Promise<Naming | undefined> {
	const existing = reading.naming ?? [];
	const { id } = of.properties;
	const { counted, set, now } = await decide(records, reading);
	const cs = await change();
	const rounds = set.records().filter((r) => r.kind === "round" && r.changeset === cs.id);
	const refuted = (each: (typeof counted)[number]) =>
		each.state === "refuted" && !trustFloorProtects(each.sighting.properties.source.check, judged(each).ruleId);
	const shown = counted.filter((each) => each.sighting.properties.id === id && !refuted(each));
	const name = (report: StoredFinding, record?: string): Named[] => {
		const hash = canonicalHash(report);
		const holding = set
			.records()
			.filter(
				(r) =>
					(record === undefined ? r.kind === "check" && r.revision === now : r.id === record) &&
					reportsOf(r).some((each) => canonicalHash(each) === hash),
			);
		return holding.flatMap((r) => {
			const naming = rounds.filter(
				(each) => each.revision === r.revision && each.manifest()!.read.some((named) => named.id === r.id),
			);
			const round = naming.find((each) => countedBy(ownAccount(set, each))(report)) ?? naming[0];
			return round === undefined ? [] : [{ round: round.id, record: r.id, finding: hash }];
		});
	};
	const sightings = shown
		.flatMap((each) => name(each.sighting, each.record))
		.sort((a, b) => (canonicalJson(a) < canonicalJson(b) ? -1 : 1));
	if (sightings.length === 0) throw new Error("refused: the store reports no such finding, or it is refuted");
	const kind = how.kind ?? (how.mitigatedBy ? "mitigated-elsewhere" : "false-positive");
	const said = {
		by: how.by ?? "maintainer",
		reason: how.reason ?? "Handled.",
		kind: kind as DismissalPayloadV3["kind"],
		mitigatedBy: how.mitigatedBy ?? null,
		revision: now,
		sightings,
	};
	const mine = existing.filter((d) => d.key === id && d.payload.revision === now);
	if ((await pairsOf(cs, said.mitigatedBy ?? [])).some((each) => each.head === null))
		throw new Error("refused: no file");
	const repeats = standing(mine).some(
		({ payload: { v: _, at: __, ...rest } }) => canonicalJson(rest) === canonicalJson(said),
	);
	if (repeats) return undefined;
	const replaced = standing(mine).filter((d) =>
		d.payload.sightings.every((s) => sightings.some((t) => canonicalJson(s) === canonicalJson(t))),
	);
	return {
		changeset: cs.id,
		key: id,
		...(replaced.length === 0 ? {} : { supersedes: replaced.map(idOf).sort() }),
		payload: { v: 3, ...said, at: how.at ?? "2026-12-25T00:00:00.000Z" },
	};
}

// A full round, with an account that names no basis, or with `ids` for what a quick run keeps.
export async function fullRound(
	own: readonly SharedRecord[],
	producers: readonly { check: string; version: string; ids?: string[] }[],
): Promise<SharedRecord[]> {
	const cs = await change();
	const records = ReviewRecords.of(cs.id, cs.revision);
	const account = records.account({
		basis: null as AccountPayloadV4["basis"],
		checks: [...new Set(producers.map((p) => p.check))],
		records: own,
		filled: [],
		allowSkip: [],
		producers,
		resolutionPolicy: null,
	});
	return [...own, account, records.round([...own, account], undefined, [], [])];
}
// The dismissals of a store that close a report by naming one like it, as `melian findings` asks for them.
export async function namingOf(records: readonly RecordEnvelope[]): Promise<Closing> {
	const cs = await change();
	const set = RecordSet.of(records, { counts: everyRecordCounts, payloads: reviewPayloads });
	return CoverageReader.of(set, cs.id).naming(await PresentChange.read(cs, set));
}
// Whether a dismissal closes the finding of the round `id`, whose account names no basis.
export async function noBasis(
	records: readonly SharedRecord[],
	id: string,
	naming: readonly Naming[],
): Promise<boolean> {
	const cs = await change();
	const all = [...records, ...naming.map(recordOf)].map((each) => each.toJSON());
	const read = await RecordedRound.of(all, id, everyRecordCounts).read({
		revision: cs.revision,
		config: defaultConfig,
		tier: TierAccount.of({ ...defaultConfig, tiers: { full: [] } }, "full", { loaded: [], selected: [] }),
		naming: namingOf,
	});
	return read.dismissals.length > 0;
}
