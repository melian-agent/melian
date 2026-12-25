// A dismissal that names its reports, in a round whose account names no basis, alone and beside rounds that name one: the
// cases a second attack broke the built reader with, under the names they had then.
import {
	type AccountPayloadV4,
	type CheckPayload,
	canonicalHash,
	defaultConfig,
	everyRecordCounts,
	Lens,
	type LensPayload,
	LevelBand,
	type RecordEnvelope,
	type SharedRecord,
	StandardsReading,
	type StoredFinding,
	TierAccount,
} from "@melian-agent/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { reportsOf } from "../src/answered-reports.ts";
import { configsFor } from "../src/configurations.ts";
import { CoverageReader, PresentChange } from "../src/coverage-reader.ts";
import { mergeSightings } from "../src/findings.ts";
import { PolicyDigest } from "../src/policy-digest.ts";
import { RecordedRound, type StoredState } from "../src/recorded-round.ts";
import { ReviewRecords } from "../src/review-records.ts";
import { countedSightings, fingerprinted } from "../src/settled-round.ts";
import {
	change,
	close,
	dismiss,
	dismiss2,
	finding,
	fullRound,
	idOf,
	lens,
	type Naming,
	noBasis,
	open,
	recordOf,
	round,
	run,
	setOf,
	thirty,
	verify,
} from "./fixtures/naming-dismissals.ts";
import { commit, gitIn } from "./fixtures/repo.ts";

let repo: string;
beforeEach(async () => {
	repo = await open();
});
afterEach(close);
const slow = { timeout: 90_000 };
type Source = { check: string; version: string };
const goto = (at: string) => gitIn(repo, "reset", "--quiet", "--hard", at);
const src = (f: StoredFinding) => f.properties.source as Source;

const digestOf = (name: string) =>
	PolicyDigest.of({
		lens: lens(name),
		band: LevelBand.of(undefined, "careful"),
		applying: ALL,
		standards: StandardsReading.from([]),
		lensRoute: { model: "fake/heavy" },
		models: {},
	});
let ALL: string[] = [];
const tierOf = (applying: readonly string[], checks: readonly string[]) =>
	TierAccount.of({ ...defaultConfig, tiers: { full: checks } } as never, "full", {
		loaded: applying as string[],
		selected: applying.map((name) => ({ name, covers: ["a.ts"], band: LevelBand.of(undefined, "careful") })) as never,
	});
const policyNow = async () => ({ kind: "revision", commit: (await change()).revision.base }) as const;
const envs = (records: readonly SharedRecord[]): RecordEnvelope[] => [
	...new Map(records.map((r) => [r.id, r.toJSON()])).values(),
];

/** A round whose account can be decided: full with no basis, or at `S` when given. */
async function made(
	own: readonly SharedRecord[],
	applying: readonly string[],
	S?: readonly SharedRecord[],
	store: readonly SharedRecord[] = S ?? [],
): Promise<SharedRecord[]> {
	const cs = await change();
	const records = ReviewRecords.of(cs.id, cs.revision);
	const runs = own.filter(({ kind }) => kind === "lens").map(({ payload }) => payload as LensPayload);
	const others = own.filter(({ kind }) => kind === "check").map(({ payload }) => payload as CheckPayload);
	const judged = own.some(({ kind }) => kind === "verification");
	const producers = [
		...runs
			.filter((r) => r.check !== null)
			.map((r) => ({ check: `lens.${r.name}`, version: `${r.version}@${r.level}` })),
		...others.map(({ result }) => ({ check: result.name, version: "1.0.0" })),
	];
	const checks = [...applying.map((n) => `lens.${n}`), ...others.map(({ result }) => result.name)];
	const covered = applying.filter((n) => !runs.some((r) => r.name === n && r.check !== null)).map((n) => `lens.${n}`);
	const account = (resolutionPolicy: string | null) =>
		records.account({
			basis: (S === undefined
				? null
				: { policy: cs.revision.base, store: { git: "2".repeat(40) } }) as AccountPayloadV4["basis"],
			checks: judged ? [...checks, "verifier"] : checks,
			records: own,
			filled:
				S === undefined
					? []
					: (covered.map((name) => ({
							name,
							status: "skipped",
							reason: "owes nothing",
							cause: "covered",
						})) as never),
			allowSkip: S === undefined ? [] : covered,
			producers,
			resolutionPolicy,
		});
	const wrap = (p: string | null) => {
		const a = account(p);
		return [...own, a, records.round([...own, a], undefined, [], [])];
	};
	const reports = own
		.flatMap(reportsOf)
		.filter((r) => producers.some((p) => p.check === src(r).check && p.version === src(r).version));
	const findings =
		S === undefined
			? mergeSightings(
					reports,
					own
						.filter((r) => r.kind === "verification")
						.flatMap((r) => (r.payload as never as { claims: never[] }).claims),
					producers,
					new Map(),
					[],
				)
			: fingerprinted(
					countedSightings(
						await answer(envs([...S, ...wrap(null)]), envs([...store, ...S, ...wrap(null)]), applying),
						others.flatMap(({ sightings }) => sightings as unknown as StoredFinding[]),
					),
				);
	return wrap((await configsFor(repo, await policyNow(), findings)).fingerprint);
}
async function answer(
	records: readonly RecordEnvelope[],
	store: readonly RecordEnvelope[],
	applying: readonly string[],
) {
	const cs = await change();
	const mine = applying.map(lens);
	const [set, held] = [setOf(records), setOf(store)];
	return CoverageReader.of(set, cs.id, held).read(await PresentChange.read(cs, set, { store: held }), {
		lenses: () => mine,
		unchanged: () => mine,
		digest: (_, { name }) => digestOf(name),
		verifierAccepts: () => true,
	});
}
/** Reads the round `id` over `all`, as `melian findings` does; `bases` gives what the state held at each round's basis. */
async function readRound(
	all: readonly SharedRecord[],
	id: string,
	applying: readonly string[],
	S?: readonly SharedRecord[],
) {
	const cs = await change();
	const checks = [
		...applying.map((n) => `lens.${n}`),
		...new Set(all.filter((r) => r.kind === "check").map((r) => (r.payload as CheckPayload).result.name)),
	];
	const tier = tierOf(applying, checks);
	const state: StoredState = {
		tip: "1".repeat(40),
		base: cs.revision.base,
		onBase: async () => true,
		at: async () => envs(S ?? []),
		tier: async () => tier,
		answer: async (_, given, store) => answer(given, store ?? given, applying),
	};
	const read = await RecordedRound.of(envs(all), id, everyRecordCounts).read({
		revision: cs.revision,
		config: defaultConfig,
		repoRoot: repo,
		policy: await policyNow(),
		tier,
		...(S === undefined ? {} : { state }),
	});
	const v = read.verdict;
	return {
		status: v.status === "not-reviewed" ? "not-reviewed" : v.blocking ? "failure" : "success",
		why: v.notRun.filter((e) => (e as { cause?: string }).cause !== "covered").map((e) => `${e.name}: ${e.reason}`),
		groups: Object.fromEntries(
			Object.entries({ ...v.findings, dismissed: v.dismissed, refuted: v.refuted ?? [] })
				.map(([k, fs]) => [k, fs.length])
				.filter(([, n]) => n),
		),
		read,
	};
}
beforeEach(async () => {
	ALL = (await Lens.load(repo, { kind: "revision", commit: "main" }, ["a.ts"])).map((l) => l.name);
});
const last = (r: readonly SharedRecord[]) => r.at(-1)!.id;

describe("a dismissal in a round with no basis", slow, () => {
	const two = ["correctness", "tests"];
	const live = () => finding();
	const floored = () => finding({ lens: "tests", at: 20, cites: [["lib/x.ts", 20, 21]], why: "Untested" });
	it("N2 the same made by a later round the dismissal's writer never met", async () => {
		const [r, s] = [await run([live()]), await run([], { lens: "tests" })];
		const N = await made([r, s, await verify([r], [{ of: live() }])], two);
		const d = (await dismiss(N, live(), {}, { applies: () => two }))!;
		const [r2, s2] = [await run([]), await run([floored()], { lens: "tests" })];
		const M = await made([r2, s2, await verify([s2], [{ of: floored(), verdict: "refuted" }])], two);
		const all = [...N, ...M];
		const plain = await readRound(all, last(M), two);
		expect(plain.groups, "with no dismissal").toEqual({ acknowledge: 1 });
		const out = await readRound([...all, recordOf(d)], last(M), two);
		expect(out.groups).toEqual({ acknowledge: 1 });
	});
	it("N3 a plain refuted report on other lines, from a later round, does not end it", async () => {
		const both = ["correctness", "contracts"];
		const [r, s] = [await run([live()]), await run([], { lens: "contracts" })];
		const N = await made([r, s, await verify([r], [{ of: live() }])], both);
		const d = (await dismiss(N, live(), {}, { applies: () => both }))!;
		const wrong = finding({ lens: "contracts", at: 20 });
		const [r2, s2] = [await run([]), await run([wrong], { lens: "contracts" })];
		const M = await made([r2, s2, await verify([s2], [{ of: wrong, verdict: "refuted" }])], both);
		expect((await readRound([...N, ...M, recordOf(d)], last(N), both)).status).toBe("success");
	});
	it("N4b the same, dismissed again, and one more round at a basis after that", async () => {
		const both = ["correctness", "contracts"];
		const [r, s] = [await run([live()]), await run([], { lens: "contracts" })];
		const N = await made([r, s, await verify([r], [{ of: live() }])], both);
		const d = (await dismiss(N, live(), {}, { applies: () => both }))!;
		const wrong = finding({ lens: "contracts", at: 20 });
		const s2 = await run([wrong], { lens: "contracts" });
		const S = [...N, recordOf(d)];
		const M = await made([s2, await verify([s2], [{ of: wrong, verdict: "refuted" }])], both, S);
		const all = [...S, ...M];
		const e = (await dismiss([...N, ...M], live(), { reason: "Again" }, { applies: () => both, naming: [d] }))!;
		const again = await readRound([...all, recordOf(e)], last(N), both, S);
		expect(again.status, "dismissed again").toBe("success");
		const T = [...all, recordOf(e)];
		const L = await made([], both, T);
		expect((await readRound([...T, ...L], last(L), both, T)).status, "the last round").toBe("success");
		expect((await readRound([...T, ...L], last(N), both, T)).status, "the full round after it").toBe("success");
	});
	it("N5b with the older round in the frontier and a later round at a basis", async () => {
		const both = ["correctness", "contracts"];
		const old = finding({ lens: "contracts" });
		const o = await run([old], { lens: "contracts" });
		const first = await round([o, await verify([o], [{ of: old }])]);
		commit(repo, { "a.ts": `new\n${thirty("a", { 5: "a five" })}` });
		const now = finding({ at: 6 });
		const [r, s] = [await run([now]), await run([], { lens: "contracts" })];
		const N = await made([r, s, await verify([r], [{ of: now }])], both);
		const T = [...first, ...N];
		const d = (await dismiss(T, now, {}, { applies: () => both }))!;
		const S = [...T, recordOf(d)];
		expect((await readRound(S, last(N), both, S)).status, "before the later round").toBe("success");
		const M = await made([], both, S);
		const beside = await readRound([...S, ...M], last(M), both, S);
		expect([beside.status, beside.why], "the later round").toEqual(["success", []]);
		expect((await readRound([...S, ...M], last(N), both, S)).status, "the full round").toBe("success");
	});
	it("N6 a version 3 dismissal that names a version 2 one in `supersedes` leaves it standing", async () => {
		const f = finding();
		const g = finding({ at: 12, why: "Two" });
		const N = await fullRound([await run([f])], [src(f)]);
		const v2 = await dismiss2(f, N);
		const d = (await dismiss(N, f))!;
		const lost: Naming = {
			...d,
			supersedes: [v2.id],
			payload: { ...d.payload, sightings: [{ ...d.payload.sightings[0]!, finding: canonicalHash(g) }] },
		};
		expect(await noBasis([...N, v2], last(N), [])).toBe(true);
		expect(await noBasis([...N, v2], last(N), [lost])).toBe(true);
	});
	it("N9 a since-round with contradictory claims on one report does not count as refuted", async () => {
		const f = finding();
		const N = await fullRound([await run([f])], [src(f)]);
		const d = (await dismiss(N, f))!;
		const g = finding({ at: 12 });
		const m = await run([g]);
		const M = await fullRound(
			[m, await verify([m], [{ of: g, verdict: "refuted" }]), await verify([m], [{ of: g }])],
			[src(g)],
		);
		expect(await noBasis([...N, ...M], last(N), [d])).toBe(false);
	});
	it("N10 a dismissal that answers nothing is not also said to have been ended by a push", async () => {
		const f = finding();
		const N = await fullRound([await run([f])], [src(f)]);
		const d = (await dismiss(N, f))!;
		const lost: Naming = {
			...d,
			payload: { ...d.payload, sightings: [{ ...d.payload.sightings[0]!, finding: "0".repeat(64) }] },
		};
		commit(repo, { "z.ts": "z\n" });
		const M = await fullRound([await run([f], { shown: ["z.ts"] })], [src(f)]);
		const cs = await change();
		const read = await RecordedRound.of(envs([...N, ...M, recordOf(lost)]), last(M), everyRecordCounts).read({
			revision: cs.revision,
			config: defaultConfig,
			tier: tierOf([], []),
		});
		expect(read.unanswered.map(({ record }) => record)).toEqual([idOf(lost)]);
		expect(read.ended).toEqual([]);
	});
	it("W1 `contents` keeps a copied dismissal whose writer held the round read, whatever trigger a settled report there has", async () => {
		const deep = finding({ trigger: "a five" });
		const quick = finding({ level: "quick", trigger: "a four\na five" });
		const N = await fullRound(
			[await run([quick], { level: "quick", escalates: { kept: [] } }), await run([deep])],
			[src(deep)],
		);
		expect(await noBasis([...N, await dismiss2(deep, N)], last(N), [])).toBe(true);
	});
});

describe("a dismissal read at a basis", slow, () => {
	it("B1 a dismissal in the basis whose round landed later leaves the round readable", async () => {
		const rule = "melian/injection-attempt";
		const met = finding({ rule, cites: [["lib/x.ts", 10, 10]] });
		const one = await run([met]);
		const S1 = await round([one, await verify([one], [{ of: met }])]);
		commit(repo, { "lib/x.ts": thirty("x", { 25: "x twenty-five" }) });
		const late = await fullRound(
			[await run([], { shown: ["a.ts", "b.ts", "lib/x.ts"] })],
			[{ check: "lens.correctness", version: `${lens("correctness").version}@careful` }],
		);
		const d = (await dismiss([...S1, ...late], met))!;
		// The record names the attempt through a second round that names the same lens record, which lands later.
		const cs = (await change()).revision;
		goto(gitIn(repo, "rev-parse", "HEAD~1"));
		const second = await round([one]);
		goto(cs.head);
		const via: Naming = {
			...d,
			payload: { ...d.payload, sightings: [{ ...d.payload.sightings[0]!, round: last(second) }] },
		};
		const S = [...S1, recordOf(via)];
		const M = await made([await run([], { shown: ["a.ts", "b.ts", "lib/x.ts"] })], ["correctness"], S);
		const then = await readRound([...S, ...M], last(M), ["correctness"], S);
		expect(then.status, "as it ran").toBe("not-reviewed");
		expect(then.why.join()).toContain("injection");
		const now = await readRound([...S, ...M, second.at(-1)!], last(M), ["correctness"], S);
		expect([now.status, now.why], "once the named round landed").toEqual(["success", []]);
	});
	it("B3 a lifted attempt's dismissal, made at an older head, is not said to have ended", async () => {
		const met = finding({ rule: "melian/injection-attempt", cites: [["lib/x.ts", 10, 10]], level: "quick" });
		const S1 = await round([await run([met], { level: "quick", escalates: { kept: [] } }), await run([])]);
		const d = (await dismiss(S1, met))!;
		commit(repo, { "z.ts": "z\n" });
		const S = [...S1, recordOf(d)];
		const M = await made([await run([], { shown: ["a.ts", "b.ts", "z.ts"] })], ["correctness"], S);
		const out = await readRound([...S, ...M], last(M), ["correctness"], S);
		expect([out.status, out.why]).toEqual(["success", []]);
		expect(out.read.ended).toEqual([]);
	});
});
