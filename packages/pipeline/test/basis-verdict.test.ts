import {
	type AccountPayloadV4,
	Changeset,
	type CheckPayload,
	canonicalHash,
	defaultConfig,
	everyRecordCounts,
	Finding,
	Lens,
	type LensPayload,
	LevelBand,
	type RecordEnvelope,
	RecordSet,
	Revision,
	reviewPayloads,
	type ScrutinyLevel,
	type SharedRecord,
	StandardsReading,
	type StoredFinding,
	snippetHash,
	TierAccount,
	type VerificationPayload,
} from "@melian-agent/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { configsFor } from "../src/configurations.ts";
import { type CoverageAnswer, CoverageReader, PresentChange } from "../src/coverage-reader.ts";
import { TreePairs } from "../src/file-coverage.ts";
import { diffRowsDigest, reviewFiles } from "../src/lens-tools.ts";
import { PolicyDigest } from "../src/policy-digest.ts";
import { RecordedRound, type StoredState } from "../src/recorded-round.ts";
import { ReviewRecords } from "../src/review-records.ts";
import { countedSightings, fingerprinted } from "../src/settled-round.ts";
import { verifierVersion } from "../src/verification-instructions.ts";
import { commit, createRepository, gitIn, lines, removeRepository } from "./fixtures/repo.ts";

// Issue #861: what a round that acts on a coverage answer decides, read back from a store S, the round's own records N,
// and what the store's tip holds since, T. The host decides by the same rule, which packages/cli/test/basis-round.test.ts holds.

const thirty = (name: string, edits: Record<number, string> = {}) =>
	lines(...Array.from({ length: 30 }, (_, i) => edits[i + 1] ?? `${name} ${i + 1}`));
let repo: string;
let loaded: Lens[];
let requests = 0;
beforeEach(async () => {
	repo = createRepository();
	commit(repo, { "a.ts": thirty("a"), "b.ts": thirty("b"), "lib/x.ts": thirty("x"), "melian.yaml": "tiers: {}\n" });
	gitIn(repo, "checkout", "--quiet", "-b", "feature");
	commit(repo, { "a.ts": thirty("a", { 5: "a five" }), "b.ts": thirty("b", { 5: "b five" }) });
	loaded = await Lens.load(repo, { kind: "revision", commit: "main" }, ["a.ts"]);
});
afterEach(() => removeRepository(repo));

const lens = (name: string) => loaded.find((l) => l.name === name)!;
const change = () => Changeset.resolve(repo, "main...feature");
const pairsOf = async ({ revision }: Changeset, paths: readonly string[]) => {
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
	cites?: readonly (readonly [string, number, number])[];
	rule?: string;
	file?: string;
	why?: string;
	version?: string;
	snippet?: string;
	check?: string;
};
const finding = (f: F = {}): StoredFinding =>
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
		explanation: { what: "Wrong", whyHere: f.why ?? "Here", whatToDo: "Fix it" },
		...(f.cites === undefined
			? {}
			: {
					evidence: f.cites.map(([file, startLine, endLine]) => ({
						file,
						startLine,
						endLine,
						role: "context" as const,
						revision: "head" as const,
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
};
async function run(sightings: readonly StoredFinding[] = [], r: R = {}): Promise<SharedRecord> {
	const cs = await change();
	const name = r.lens ?? "correctness";
	const version = r.version ?? lens(name).version;
	const level = r.level ?? "careful";
	const changed = await TreePairs.ofChange(cs);
	const rows = new Map(reviewFiles(cs.revision.files).map((f) => [f.path, diffRowsDigest(f)]));
	return ReviewRecords.of(cs.id, cs.revision).lens(
		{ name, version, level, request: (++requests).toString(16).padStart(64, "0"), probe: false },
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
async function verify(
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
async function round(read: readonly SharedRecord[]): Promise<SharedRecord[]> {
	const cs = await change();
	return [...read, ReviewRecords.of(cs.id, cs.revision).round(read, undefined, [], [])];
}
async function dismiss(
	s: StoredFinding,
	listing: readonly SharedRecord[] = [],
	o: { trigger?: string; at?: string; kind?: "wont-fix" } = {},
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
			kind: o.kind ?? "false-positive",
			cited: await pairsOf(cs, Finding.from(s).cited()),
			mitigating: [],
		},
		listing.map((r) => r.toJSON()),
		{ asks: () => true } as never,
	);
}
async function check(name: string, sightings: readonly StoredFinding[], result: object = {}): Promise<SharedRecord> {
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
type Extra = {
	applying?: readonly string[];
	floor?: ScrutinyLevel;
	T?: readonly SharedRecord[];
	// The lenses the base's tier no longer has.
	removed?: readonly string[];
};
const basis = "2".repeat(40);
const envelopes = (records: readonly SharedRecord[]) => [
	...new Map(records.map((each) => [each.id, each.toJSON()])).values(),
];
async function verdict(
	S: readonly SharedRecord[],
	N: readonly SharedRecord[],
	{ applying = ["correctness"], floor = "careful", T = [], removed = [] }: Extra = {},
) {
	const mine = applying.map(lens);
	const cs = await change();
	const policy = { kind: "revision", commit: cs.revision.base } as const;
	const answer = async (records: readonly RecordEnvelope[]) => {
		const set = RecordSet.of(records, { counts: everyRecordCounts, payloads: reviewPayloads });
		return CoverageReader.of(set, cs.id).read(await PresentChange.read(cs, set), {
			lenses: () => mine,
			unchanged: () => mine,
			digest: (_, { name }) => digestOf(name, floor),
			removed: (name) => removed.includes(name),
			verifierAccepts: () => true,
		});
	};
	const own = N.filter(({ kind }) => kind !== "round");
	const runs = own.filter(({ kind }) => kind === "lens").map(({ payload }) => payload as LensPayload);
	const others = own.filter(({ kind }) => kind === "check").map(({ payload }) => payload as CheckPayload);
	const judged = own.some(
		({ kind, payload }) => kind === "verification" && (payload as VerificationPayload).check !== null,
	);
	const covered = applying
		.filter((name) => !runs.some((each) => each.name === name && each.check !== null))
		.map((name) => `lens.${name}`);
	const producers = [
		...runs.flatMap(({ name, version, level, check, outcome }) => {
			const kept = outcome.status === "done" ? (outcome.escalation?.kept ?? []) : [];
			return check === null && kept.length === 0
				? []
				: [{ check: `lens.${name}`, version: `${version}@${level}`, ...(check === null ? { ids: kept } : {}) }];
		}),
		...others.map(({ result }) => ({ check: result.name, version: "1.0.0" })),
	];
	const checks = [...applying.map((name) => `lens.${name}`), ...others.map(({ result }) => result.name)];
	const records = ReviewRecords.of(cs.id, cs.revision);
	const made = (resolutionPolicy: string | null) => {
		const account = records.account({
			basis: { policy: cs.revision.base, store: { git: basis } } as AccountPayloadV4["basis"],
			checks: judged ? [...checks, "verifier"] : checks,
			records: own,
			filled: covered.map((name) => ({ name, status: "skipped", reason: "owes nothing", cause: "covered" })),
			allowSkip: covered,
			producers,
			resolutionPolicy,
		});
		return [...own, account, records.round([...own, account], undefined, [], [])];
	};
	const before: CoverageAnswer = await answer(envelopes([...S, ...made(null)]));
	const reported = others.flatMap(({ sightings }) => sightings as unknown as StoredFinding[]);
	const round = made((await configsFor(repo, policy, fingerprinted(countedSightings(before, reported)))).fingerprint);
	const tier = TierAccount.of({ ...defaultConfig, tiers: { full: checks } }, "full", {
		loaded: applying,
		selected: applying.map((name) => ({ name, covers: ["a.ts"], band: LevelBand.of(undefined, floor) })),
	});
	const all = envelopes([...S, ...round, ...T]);
	const state: StoredState = {
		tip: "1".repeat(40),
		base: cs.revision.base,
		onBase: async () => true,
		at: async () => envelopes(S),
		tier: async () => tier,
		answer: async (_, given) => answer(given),
	};
	const read = await RecordedRound.of(all, round.at(-1)!.id, everyRecordCounts).read({
		revision: cs.revision,
		config: defaultConfig,
		repoRoot: repo,
		policy,
		tier,
		state,
	});
	const decided = read.verdict;
	return {
		status: decided.status === "not-reviewed" ? "not-reviewed" : decided.blocking ? "failure" : "success",
		why: decided.notRun.map((each) => `${each.name}: ${each.reason}`),
		shown: Object.entries({
			...decided.findings,
			refuted: decided.refuted ?? [],
			dismissed: decided.dismissed,
		}).flatMap(([group, findings]) =>
			findings.map(({ ruleId, properties }) => `${group} ${properties.severity} ${ruleId}`),
		),
		answer: await answer(all),
		ended: read.ended.map(({ finding }) => finding),
		misfiled: read.misfiled,
	};
}

const slow = { timeout: 60_000 };
describe("a round decided by the reader's answer: what the attack on the rule found", slow, () => {
	it("P1 a confirmed P1 is not hidden by the same quick run's later unjudged P0 of it", async () => {
		const f = finding({ level: "quick" });
		const quick = await run([f], { level: "quick", escalates: { kept: [f.properties.id] }, floor: "quick" });
		const deep = await run([], { floor: "quick" });
		const S = await round([quick, deep, await verify([quick], [{ of: f }])]);
		expect((await verdict(S, await round([]), { floor: "quick" })).status).toBe("failure");
		commit(repo, { "b.ts": thirty("b", { 5: "b five again" }) });
		const N = await round([
			await run([finding({ level: "quick", severity: "P0", why: "Worse" })], {
				level: "quick",
				shown: ["b.ts"],
				floor: "quick",
			}),
		]);
		expect((await verdict(S, N, { floor: "quick" })).status).toBe("failure");
	});
	it("P2 a kept quick report the verifier skipped for a local dismissal is not capped", async () => {
		const f = finding({ level: "quick" });
		const quick = await run([f], { level: "quick", escalates: { kept: [f.properties.id] } });
		const N = await round([quick, await run([])]);
		const out = await verdict([], N);
		expect(out.answer.findings[0]!.candidate).toBe(true);
		expect(out.status).not.toBe("success");
	});
	it("P3 a static check whose record is withheld does not pass", async () => {
		const N = await round([await run([]), await check("static.tsc", [], { status: "failed", reason: "withheld" })]);
		expect((await verdict([], N)).status).toBe("not-reviewed");
	});
	it("S1 two sightings of one finding in one file can both be dismissed", async () => {
		const one = finding({ cites: [["a.ts", 10, 11]] });
		const two = finding({ lens: "contracts", cites: [["a.ts", 20, 21]] });
		expect(one.properties.id).toBe(two.properties.id);
		const r1 = await run([one]);
		const r2 = await run([two], { lens: "contracts" });
		const S = await round([r1, r2, await verify([r1, r2], [{ of: one }, { of: two }])]);
		const d1 = await dismiss(one, S);
		const d2 = await dismiss(two, [...S, d1]);
		const d3 = await dismiss(one, [...S, d1, d2], { at: "2026-12-13T00:00:00.000Z" });
		expect(d2.supersedes).toEqual([d1.id]);
		const seen = [];
		for (const ds of [[d1], [d1, d2], [d1, d2, d3]])
			seen.push((await verdict([...S, ...ds], await round([]), { applying: ["correctness", "contracts"] })).status);
		expect(seen).toEqual(["failure", "success", "success"]);
	});
	it("S2 one sighting dismissed and the other refuted leaves nothing live", async () => {
		const one = finding();
		const two = finding({ lens: "contracts", cites: [["lib/x.ts", 20, 21]] });
		const r1 = await run([one]);
		const r2 = await run([two], { lens: "contracts" });
		const S = await round([r1, r2, await verify([r2], [{ of: two, verdict: "refuted" }])]);
		const out = await verdict([...S, await dismiss(one, S)], await round([]), {
			applying: ["correctness", "contracts"],
		});
		expect(out.answer.findings[0]!.refuted).toHaveLength(1);
		expect(out.status).toBe("success");
	});
	it("S3 a dismissed P0 sighting does not lend its severity to a live P3", async () => {
		const one = finding({ severity: "P0" });
		const two = finding({ lens: "contracts", severity: "P3", cites: [["lib/x.ts", 20, 21]] });
		const r1 = await run([one]);
		const r2 = await run([two], { lens: "contracts" });
		const S = await round([r1, r2, await verify([r1, r2], [{ of: one }, { of: two }])]);
		expect(
			(await verdict([...S, await dismiss(one, S)], await round([]), { applying: ["correctness", "contracts"] }))
				.status,
		).toBe("success");
	});
	it("S4 a refuted deep report beside quick advice stays refuted, and the advice stays advice", async () => {
		const deep = finding();
		const quick = finding({ level: "quick" });
		const r1 = await run([deep]);
		const S1 = await round([r1, await verify([r1], [{ of: deep, verdict: "refuted" }])]);
		const S2 = await round([await run([quick], { level: "quick", shown: ["b.ts"] })]);
		const out = await verdict([...S1, ...S2], await round([]));
		expect(out.answer.findings[0]).toMatchObject({ open: [], candidate: false });
		expect(out.status).toBe("success");
	});
	it("S5 own quick advice P1 beside a carried confirmed P3 does not block", async () => {
		const deep = finding({ severity: "P3" });
		const r1 = await run([deep]);
		const S = await round([r1, await verify([r1], [{ of: deep }])]);
		const N = await round([await run([finding({ level: "quick" })], { level: "quick", shown: ["b.ts"] })]);
		expect((await verdict(S, N)).status).toBe("success");
	});
	it("S6 advice from an earlier version of the lens stays advice", async () => {
		const old = finding({ level: "quick", version: "0123456789ab" });
		const S = [
			...(await round([await run([old], { level: "quick", version: "0123456789ab", shown: ["b.ts"] })])),
			...(await round([await run([])])),
		];
		const out = await verdict(S, await round([]));
		expect(out.answer.findings[0]).toMatchObject({ open: [], candidate: false });
		expect(out.status).toBe("success");
	});
	it("S7 a dismissed finding reads not reviewed after an edit elsewhere in its file, the lens silent, until issue #889", async () => {
		const f = finding();
		const r = await run([f]);
		const S = await round([r, await verify([r], [{ of: f }])]);
		const d = await dismiss(f, S);
		expect((await verdict([...S, d], await round([]))).status).toBe("success");
		commit(repo, { "a.ts": thirty("a", { 5: "a five", 20: "a twenty" }) });
		expect((await verdict([...S, d], await round([await run([])]))).status).toBe("not-reviewed");
	});
	it("S8 a void names the injection attempt someone must dismiss", async () => {
		const met = finding({ level: "quick", rule: "melian/injection-attempt" });
		const N = await round([await run([met], { level: "quick", escalates: { kept: [] } }), await run([])]);
		const out = await verdict([], N);
		expect(out.status).toBe("not-reviewed");
		expect(out.shown).not.toEqual([]);
	});
	it("fingerprints the round as it was decided, before a dismissal closed the last report of a rule", async () => {
		const met = finding({ level: "quick", rule: "melian/injection-attempt" });
		const N = await round([await run([met], { level: "quick", escalates: { kept: [] } }), await run([])]);
		expect((await verdict([], N, { T: [await dismiss(met, N)] })).status).toBe("success");
	});
	it("S9 carried quick advice merged with an own judged report of the defect leaves the round reviewed", async () => {
		const quick = finding({ level: "quick", rule: "other-rule", lens: "contracts", severity: "P1" });
		const S = await round([await run([quick], { level: "quick", lens: "contracts", shown: ["b.ts"] })]);
		const own = finding({ severity: "P3" });
		const r = await run([own]);
		const out = await verdict(S, await round([r, await verify([r], [{ of: own }])]));
		expect(out.answer.findings.every((f) => f.open.length === 0)).toBe(true);
		expect(out.status).toBe("success");
	});
	it("S11 a dismissal filed under another finding is skipped by both readers", async () => {
		const f = finding();
		const S = await round([await run([])]);
		const made = (await dismiss(f, S)).toJSON();
		const bad = RecordSet.of([{ ...made, key: "f".repeat(16) }], {
			counts: everyRecordCounts,
			payloads: reviewPayloads,
		}).records();
		const read = await verdict([...S, ...bad], await round([]));
		expect([read.status, read.misfiled]).toEqual(["success", 1]);
	});
	it("A1 a dismissal of the report that speaks does not hide a live one from the same lens", async () => {
		const one = finding({ severity: "P0" });
		const two = finding({ severity: "P1", cites: [["lib/x.ts", 20, 21]] });
		const r1 = await run([one]);
		const r2 = await run([two]);
		const S = [
			...(await round([r1, await verify([r1], [{ of: one }])])),
			...(await round([r2, await verify([r2], [{ of: two }])])),
		];
		const d = await dismiss(one, S);
		expect((await verdict([...S, d], await round([]))).status).toBe("failure");
	});
	it("A2 a locally dismissed, never verified P2 does not pass", async () => {
		const out = await verdict([], await round([await run([finding({ severity: "P2" })])]));
		expect(out.answer.findings[0]!.candidate).toBe(true);
		expect(out.status).not.toBe("success");
	});
	it("A5 a round with its own open P3 reads not reviewed, as the next round at the same head does", async () => {
		const N = await round([await run([finding({ severity: "P3" })])]);
		expect((await verdict([], N)).status).toBe("not-reviewed");
		expect((await verdict(N, await round([]))).status).toBe("not-reviewed");
	});
	it("S9b the round after S9 is reviewed", async () => {
		const quick = finding({ level: "quick", rule: "other-rule", lens: "contracts", severity: "P1" });
		const own = finding({ severity: "P3" });
		const r = await run([own]);
		const S = [
			...(await round([await run([quick], { level: "quick", lens: "contracts", shown: ["b.ts"] })])),
			...(await round([r, await verify([r], [{ of: own }])])),
		];
		expect((await verdict(S, await round([]))).status).toBe("success");
	});
	it("S1b two sightings on other lines, each dismissed with no sight of the other's record", async () => {
		const one = finding({ cites: [["a.ts", 10, 11]] });
		const two = finding({ lens: "contracts", cites: [["a.ts", 20, 21]] });
		const r1 = await run([one]);
		const r2 = await run([two], { lens: "contracts" });
		const S = await round([r1, r2, await verify([r1, r2], [{ of: one }, { of: two }])]);
		expect(
			(
				await verdict([...S, await dismiss(one, S), await dismiss(two, S)], await round([]), {
					applying: ["correctness", "contracts"],
				})
			).status,
		).toBe("success");
	});
	it("S8b a dismissal of an attempt an escalation settled ends the void, and a later clean round does not", async () => {
		const met = finding({ level: "quick", rule: "melian/injection-attempt" });
		const S = await round([await run([met], { level: "quick", escalates: { kept: [] } }), await run([])]);
		const clean = await verdict(S, await round([await run([])]));
		const again = await verdict([...S, await dismiss(met, S)], await round([]));
		expect([clean.status, again.status]).toEqual(["not-reviewed", "success"]);
	});
	it("A3 the injection lift: a dismissal at the tip covers a file only a voided run read", async () => {
		const met = finding({ rule: "melian/injection-attempt" });
		const r = await run([met]);
		const N = await round([r, await verify([r], [{ of: met }])]);
		expect((await verdict([], N)).status).toBe("not-reviewed");
		const out = await verdict([], N, { T: [await dismiss(met, N)] });
		expect(out.answer.rows.every((row) => row.coveredBy.includes(r.id))).toBe(true);
		expect(out.status).toBe("success");
	});
});

describe("a round decided by the reader's answer: what already held", slow, () => {
	it("H1 two dismissals in different files, each covering one sighting", async () => {
		const one = finding();
		const two = finding({ lens: "contracts", cites: [["lib/x.ts", 20, 21]] });
		const r1 = await run([one]);
		const r2 = await run([two], { lens: "contracts" });
		const S = await round([r1, r2, await verify([r1, r2], [{ of: one }, { of: two }])]);
		const d1 = await dismiss(one, S);
		const d2 = await dismiss(two, [...S, d1]);
		const o = { applying: ["correctness", "contracts"] };
		expect([
			(await verdict([...S, d1], await round([]), o)).status,
			(await verdict([...S, d2], await round([]), o)).status,
			(await verdict([...S, d1, d2], await round([]), o)).status,
		]).toEqual(["failure", "success", "success"]);
	});
	it("H2 a carried confirmed finding fails, an open one is not reviewed, one judged now is decided", async () => {
		const f = finding();
		const r = await run([f]);
		const S = await round([r]);
		expect(
			(await verdict([...S, ...(await round([r, await verify([r], [{ of: f }])]))], await round([]))).status,
		).toBe("failure");
		expect((await verdict(S, await round([]))).status).toBe("not-reviewed");
		const v = await verify([], [{ of: f, verdict: "refuted" }], { records: [r], of: [f] });
		expect((await verdict(S, await round([v]))).status).toBe("success");
	});
	it("H3 a refuted carried P3 beside an own unjudged P1 the verifier was not asked about does not pass", async () => {
		const old = finding({ severity: "P3" });
		const r = await run([old]);
		const S = await round([r, await verify([r], [{ of: old, verdict: "refuted" }])]);
		expect((await verdict(S, await round([await run([finding({ why: "New" })])]))).status).toBe("not-reviewed");
	});
	it("H4 a carried confirmed P1 beside an own refuted P3 or P1 blocks", async () => {
		const f = finding();
		const r = await run([f]);
		const S = await round([r, await verify([r], [{ of: f }])]);
		const again = finding({ why: "Again" });
		const own = await run([again]);
		expect(
			(await verdict(S, await round([own, await verify([own], [{ of: again, verdict: "refuted" }])]))).status,
		).toBe("failure");
	});
	it("H5 no order of the records changes the verdict", async () => {
		const f = finding({ severity: "P0" });
		const g = finding({ why: "Again" });
		const r = await run([f]);
		const s = await run([g]);
		const S = [
			...(await round([r, await verify([r], [{ of: f, verdict: "refuted" }])])),
			...(await round([s, await verify([s], [{ of: g }])])),
		];
		const N = await round([]);
		const a = await verdict(S, N);
		const b = await verdict([...S].reverse(), [...N].reverse());
		expect([a.status, a.shown]).toEqual([b.status, b.shown]);
		expect(a.status).toBe("failure");
	});
	it("H6 a static finding's dismissal follows its line across a push and ends at an edit to it", async () => {
		const at = (n: number, text = "a five") => finding({ check: "static.tsc", rule: "TS2345", at: n, snippet: text });
		const S = await round([await run([]), await check("static.tsc", [at(5)])]);
		const d = await dismiss(at(5), S);
		expect((await verdict([...S, d], await round([await run([]), await check("static.tsc", [at(5)])]))).status).toBe(
			"success",
		);
		commit(repo, { "a.ts": `new\n${thirty("a", { 5: "a five" })}` });
		expect((await verdict([...S, d], await round([await run([]), await check("static.tsc", [at(6)])]))).status).toBe(
			"success",
		);
		expect((await verdict([...S, d], await round([await run([]), await check("static.tsc", [at(12)])]))).status).toBe(
			"failure",
		);
		commit(repo, { "a.ts": `new\n${thirty("a", { 5: "a five changed" })}` });
		expect((await verdict([...S, d], await round([await run([]), await check("static.tsc", [at(6)])]))).status).toBe(
			"failure",
		);
	});
	it("H7 a policy notice's dismissal ends on any edit to its file", async () => {
		const notice = (blob: string) => {
			const f = finding({
				check: "guardrails",
				rule: "guardrail/policy-change-review",
				file: "melian.yaml",
				at: 1,
				severity: "P1",
			});
			return Finding.from({
				...f,
				properties: { ...f.properties, trigger: { file: "melian.yaml", index: 0, hash: snippetHash(blob) } },
			} as StoredFinding).toJSON();
		};
		const S = await round([await run([]), await check("guardrails", [notice("one")])]);
		const d = await dismiss(notice("one"), S);
		expect(
			(await verdict([...S, d], await round([await run([]), await check("guardrails", [notice("one")])]))).status,
		).toBe("success");
		expect(
			(await verdict([...S, d], await round([await run([]), await check("guardrails", [notice("two")])]))).status,
		).toBe("failure");
	});
	it("H8 a finding whose lens no longer covers its file counts as the verifier judged it, until a dismissal ends it", async () => {
		const f = finding({ lens: "contracts" });
		const r = await run([f], { lens: "contracts" });
		const stored = async (...judged: Parameters<typeof verify>[1]) => [
			...(await round([r, ...(judged.length === 0 ? [] : [await verify([r], judged)])])),
			...(await round([await run([])])),
		];
		const confirmed = await stored({ of: f });
		expect((await verdict(await stored(), await round([]))).status).toBe("not-reviewed");
		expect((await verdict(confirmed, await round([]))).status).toBe("failure");
		expect((await verdict(await stored({ of: f, verdict: "refuted" }), await round([]))).status).toBe("success");
		expect((await verdict([...confirmed, await dismiss(f, confirmed)], await round([]))).status).toBe("success");
	});
	it("H9 a partial or capped read leaves its file owed", async () => {
		expect((await verdict([], await round([await run([], { partial: true })]))).why.join()).toContain("partial");
		expect((await verdict([], await round([await run([], { capped: 50 })]))).why.join()).toContain("unfinished");
	});
	it("H10 a dismissal made at a later revision closes an older round's sighting only on untouched lines", async () => {
		const f = finding();
		const r = await run([f]);
		const N = await round([r, await verify([r], [{ of: f }])]);
		const first = gitIn(repo, "rev-parse", "HEAD");
		commit(repo, { "a.ts": `new\n${thirty("a", { 5: "a five" })}` });
		const kept = await dismiss(finding({ at: 6 }), N);
		commit(repo, { "a.ts": `new\n${thirty("a", { 5: "a five changed" })}` });
		const touched = await dismiss(finding({ at: 6 }), N);
		gitIn(repo, "reset", "--quiet", "--hard", first);
		expect([(await verdict([], N, { T: [kept] })).status, (await verdict([], N, { T: [touched] })).status]).toEqual([
			"success",
			"failure",
		]);
	});
	it("reads two confirming claims by the stricter, whichever record sorts first", async () => {
		const f = finding();
		const firsts = new Set<boolean>();
		// A record's ID is a hash, so a few pairs put each claim first in turn.
		for (let pair = 0; pair < 12 && firsts.size < 2; pair++) {
			const r = await run([f]);
			const plain = await verify([r], [{ of: f }]);
			const milder = await verify([r], [{ of: f, lowered: { from: "P1", to: "P3", reason: "Rare." } }]);
			firsts.add(plain.id < milder.id);
			const read = await verdict([...(await round([r, plain])), ...(await round([r, milder]))], await round([]));
			expect([read.status, read.shown]).toEqual(["failure", ["block P1 wrong-result"]]);
		}
		expect(firsts.size).toBe(2);
	});
	it.each([
		["a quick one of a lens the team removed", "acknowledge", "quick", undefined, undefined],
		["a quick one a person said was real", "acknowledge", "quick", "wont-fix", undefined],
		["one a person said was real", "block", "careful", "wont-fix", undefined],
		["one the verifier refuted", "block", "careful", undefined, "refuted"],
	] as const)(
		"passes nothing on unanswered planted text no file is owed for: %s",
		async (_, as, level, kind, judged) => {
			const met = finding({ level, rule: "melian/injection-attempt" });
			const r = await run([met], { level, floor: level });
			const S = await round([
				r,
				...(judged === undefined ? [] : [await verify([r], [{ of: met, verdict: judged }])]),
			]);
			const T = kind === undefined ? [] : [await dismiss(met, S, { kind })];
			const read = await verdict(S, await round([]), { applying: [], removed: ["correctness"], T });
			expect(read.answer.rows).toEqual([]);
			expect([read.status, read.shown]).toEqual(["not-reviewed", [`${as} P1 melian/injection-attempt`]]);
			expect(read.why.join()).toContain(met.properties.id);
		},
	);
	it("names no dismissal as ended whose finding is gone", async () => {
		const found = finding({ check: "static.tsc", snippet: "a five" });
		const S = await round([await run([]), await check("static.tsc", [found])]);
		const made = await dismiss(found, S);
		commit(repo, { "a.ts": thirty("a", { 5: "a fixed" }) });
		const read = await verdict([...S, made], await round([await run([]), await check("static.tsc", [])]));
		expect([read.status, read.ended]).toEqual(["success", []]);
	});
	it("H11 an own quick injection attempt is listed at acknowledge and its file stays owed", async () => {
		const out = await verdict(
			[],
			await round([
				await run([finding({ level: "quick", rule: "melian/injection-attempt" })], {
					level: "quick",
					floor: "quick",
				}),
			]),
			{ floor: "quick" },
		);
		expect([out.status, out.shown]).toEqual(["not-reviewed", ["acknowledge P1 melian/injection-attempt"]]);
	});
	it("H12 a never verified careful P1 does not pass", async () => {
		expect((await verdict([], await round([await run([finding()])]))).status).toBe("not-reviewed");
	});
	it("H13 a dismissal holds beside a later one of other lines at the tip", async () => {
		const one = finding({ cites: [["a.ts", 10, 11]] });
		const r = await run([one]);
		const N = await round([r, await verify([r], [{ of: one }])]);
		const d1 = await dismiss(one, N);
		const d2 = await dismiss(finding({ cites: [["a.ts", 20, 21]] }), [...N, d1]);
		expect((await verdict([d1], N)).status).toBe("success");
		expect((await verdict([d1], N, { T: [d2] })).status).toBe("success");
	});
	it("H14 a lens finding merged with another ID: a refuted report never hides the live one", async () => {
		const one = finding();
		const two = finding({ lens: "contracts", rule: "other-rule", severity: "P0" });
		const r1 = await run([one]);
		const r2 = await run([two], { lens: "contracts" });
		const S = await round([r1, await verify([r1], [{ of: one }])]);
		const N = await round([r2, await verify([r2], [{ of: two, verdict: "refuted" }])]);
		const o = { applying: ["correctness", "contracts"] };
		expect((await verdict(S, N, o)).status).toBe("failure");
		expect((await verdict([...S, await dismiss(one, S)], N, o)).status).toBe("success");
	});
	it("H15 a refuted finding reads not reviewed after an edit elsewhere in its file, the lens silent, until issue #865", async () => {
		const f = finding();
		const r = await run([f]);
		const S = await round([r, await verify([r], [{ of: f, verdict: "refuted" }])]);
		commit(repo, { "a.ts": thirty("a", { 5: "a five", 20: "a twenty" }) });
		expect((await verdict(S, await round([await run([])]))).status).toBe("not-reviewed");
	});
});
