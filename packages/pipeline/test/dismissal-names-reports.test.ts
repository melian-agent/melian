// The decision that a dismissal names the reports it answers, on real repositories: the cases a fresh agent wrote to break
// its first draft, under the names they had then.
import { rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import * as core from "@melian-agent/core";
import {
	ChangesetError,
	canonicalHash,
	defaultConfig,
	everyRecordCounts,
	Finding,
	type LensPayload,
	RecordSet,
	Revision,
	reviewPayloads,
	SharedRecord,
	TierAccount,
} from "@melian-agent/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AnsweredReports } from "../src/answered-reports.ts";
import { PresentChange } from "../src/coverage-reader.ts";
import { TreePairs } from "../src/file-coverage.ts";
import { RecordedRound } from "../src/recorded-round.ts";
import { ReviewRecords } from "../src/review-records.ts";
import {
	change,
	check,
	close,
	decide,
	dismiss,
	dismiss2,
	finding,
	fullRound,
	idOf,
	lens,
	type Naming,
	namingOf,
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

// Git, spied on and run as it is, so a test can see what it was asked.
vi.mock("@melian-agent/core", async (original) => {
	const actual = await original<typeof core>();
	return { ...actual, git: vi.fn(actual.git) };
});

let repo: string;
beforeEach(async () => {
	repo = await open();
});
afterEach(close);
// A record that says `path` handles the defect, which the command refuses to write.
const byHand = (d: Naming, path: string): Naming => ({ ...d, payload: { ...d.payload, mitigatedBy: [path] } });
const slow = { timeout: 60_000 };
const base = { 5: "a five" };
const edit = (more: Record<number, string> = {}) => commit(repo, { "a.ts": thirty("a", { ...base, ...more }) });
const head = () => gitIn(repo, "rev-parse", "HEAD");
const goto = (at: string) => gitIn(repo, "reset", "--quiet", "--hard", at);
const both = () => ["correctness", "contracts"];
const status = async (...args: Parameters<typeof decide>) => (await decide(...args)).status;
const named = (d: Naming | undefined) => d!.payload.sightings.length;
// A force push: the same tree under a new commit, the old one gone from the clone, as in a fresh clone on Actions.
const forcePush = () => {
	gitIn(repo, "commit", "--quiet", "--amend", "--allow-empty", "-m", "amended");
	gitIn(repo, "reflog", "expire", "--expire=now", "--expire-unreachable=now", "--all");
	gitIn(repo, "gc", "--quiet", "--prune=now");
};
const sighted = async (
	f = finding(),
	verdict: "confirmed" | "refuted" = "confirmed",
	r: Parameters<typeof run>[1] = {},
) => {
	const made = await run([f], r);
	return round([made, await verify([made], [{ of: f, verdict }])]);
};

describe("fail-open", slow, () => {
	it("F1 another lens's report on lines nobody answered stays live", async () => {
		const one = finding();
		const S = await sighted(one);
		const d = (await dismiss(S, one))!;
		const late = await sighted(finding({ lens: "contracts", cites: [["lib/x.ts", 20, 21]] }), "confirmed", {
			lens: "contracts",
		});
		expect(await status([...S, ...late], { naming: [d], applies: both })).toBe("failure");
	});
	it("F2 a report that spans the lines of two answered ones stays live", async () => {
		const one = finding({ cites: [["a.ts", 10, 11]] });
		const two = finding({ lens: "contracts", cites: [["a.ts", 12, 13]] });
		const S = [...(await sighted(one)), ...(await sighted(two, "confirmed", { lens: "contracts" }))];
		const d = (await dismiss(S, one, {}, { applies: both }))!;
		expect(named(d)).toBe(2);
		expect(await status(S, { naming: [d], applies: both })).toBe("success");
		const late = await sighted(finding({ cites: [["a.ts", 10, 13]], why: "Wide" }));
		expect(await status([...S, ...late], { naming: [d], applies: both })).toBe("failure");
	});
	it("F3 a fallen report dismissed, then its file edited again, is owed again", async () => {
		const S = await sighted();
		edit({ 20: "a twenty" });
		const quiet = await round([await run([])]);
		expect(await status([...S, ...quiet])).toBe("not-reviewed");
		const d = (await dismiss([...S, ...quiet], finding()))!;
		expect(await status([...S, ...quiet], { naming: [d] })).toBe("success");
		edit({ 20: "a twenty again" });
		expect(await status([...S, ...quiet, ...(await round([await run([])]))], { naming: [d] })).toBe("not-reviewed");
	});
	it("F4 a fallen report dismissed, then its file restored, stands and is live; back again, it is dismissed again", async () => {
		const first = head();
		const S = await sighted();
		const second = edit({ 20: "a twenty" });
		const quiet = await round([await run([])]);
		const d = (await dismiss([...S, ...quiet], finding()))!;
		goto(first);
		expect(await status([...S, ...quiet], { naming: [d] })).toBe("failure");
		goto(second);
		expect(await status([...S, ...quiet], { naming: [d] })).toBe("success");
	});
	it("F5 a fallen report dismissed after its file was renamed is owed again once the renamed file is edited", async () => {
		const S = await sighted();
		gitIn(repo, "mv", "a.ts", "c.ts");
		commit(repo, { "c.ts": thirty("a", { ...base, 20: "a twenty" }) });
		const quiet = await round([await run([], { shown: ["b.ts", "c.ts"] })]);
		expect((await decide([...S, ...quiet])).owed).toEqual(["c.ts correctness: changedFinding"]);
		const d = (await dismiss([...S, ...quiet], finding()))!;
		expect(await status([...S, ...quiet], { naming: [d] })).toBe("success");
		commit(repo, { "c.ts": thirty("a", { 5: "a five, broken again", 20: "a twenty" }) });
		const again = await round([await run([], { shown: ["b.ts", "c.ts"] })]);
		expect(await status([...S, ...quiet, ...again], { naming: [d] })).toBe("not-reviewed");
	});
	it("F5b the same, with its lens gone from the policy, so nobody reads the edit for it", async () => {
		const S = await sighted(finding({ lens: "contracts" }), "confirmed", { lens: "contracts" });
		gitIn(repo, "mv", "a.ts", "c.ts");
		commit(repo, { "c.ts": thirty("a", { ...base, 20: "a twenty" }) });
		const quiet = await round([await run([], { shown: ["b.ts", "c.ts"] })]);
		const d = (await dismiss([...S, ...quiet], finding()))!;
		expect(await status([...S, ...quiet], { naming: [d] })).toBe("success");
		commit(repo, { "c.ts": thirty("a", { 5: "a five, broken again", 20: "a twenty" }) });
		const again = await round([await run([], { shown: ["b.ts", "c.ts"] })]);
		expect(await status([...S, ...quiet, ...again], { naming: [d] })).toBe("not-reviewed");
	});
	it("F6 a hand-built round at this head that names an old lens record does not make its fallen report one that stood", async () => {
		const old = await run([finding()]);
		commit(repo, { "a.ts": `new\nnew\n${thirty("a", base)}` });
		const own = await sighted(finding({ at: 5, why: "Now on other code" }));
		const cs = await change();
		const wrong = ReviewRecords.of(cs.id, cs.revision).round([old], undefined, [], []);
		const mine = { round: wrong.id, record: old.id, finding: canonicalHash(finding()) };
		const d = { ...(await dismiss([...own], finding()))! };
		const bad: Naming = { ...d, payload: { ...d.payload, sightings: [mine] } };
		expect(await status([old, wrong, ...own], { naming: [bad] })).toBe("failure");
	});
	it("F7 with no basis, a round whose lens record never landed is read as nothing, and changes no other round", async () => {
		const f = finding();
		const source = f.properties.source as { check: string; version: string };
		const N = await fullRound([await run([f])], [source]);
		const d = (await dismiss(N, f))!;
		const g = finding({ cites: [["lib/x.ts", 20, 21]] });
		const half = (await fullRound([await run([g])], [source])).filter(({ kind }) => kind !== "lens");
		expect(await noBasis([...N, ...half], N.at(-1)!.id, [d])).toBe(true);
		expect(await noBasis([...N, ...half], half.at(-1)!.id, [d])).toBe(false);
	});

	it("F8 a hand-built mitigatedBy that names no file dismisses nothing, with a basis and with none", async () => {
		const f = finding();
		const N = await fullRound([await run([f])], [f.properties.source as { check: string; version: string }]);
		const d = (await dismiss(N, f, { mitigatedBy: ["src/guard.ts"] }))!;
		expect([await status(N, { naming: [d] }), await noBasis(N, N.at(-1)!.id, [d])]).toEqual(["success", true]);
		const bad: Naming = { ...d, payload: { ...d.payload, mitigatedBy: ["src/gaurd.ts"] } };
		expect([await status(N, { naming: [bad] }), await noBasis(N, N.at(-1)!.id, [bad])]).toEqual([
			"not-reviewed",
			false,
		]);
	});

	it("F9 records of another changeset, another finding's report, and a hash no record holds answer nothing", async () => {
		const f = finding();
		const S = await sighted(f);
		const d = (await dismiss(S, f))!;
		const [name] = d.payload.sightings;
		const of = (more: object, sighting: object = {}): Naming => ({
			...d,
			...more,
			payload: { ...d.payload, sightings: [{ ...name!, ...sighting }] },
		});
		for (const bad of [
			of({ changeset: "pr.999" }),
			of({ key: "f".repeat(16) }),
			of({}, { finding: "0".repeat(64) }),
			of({}, { round: "0".repeat(64) }),
			of({}, { record: S.find((r) => r.kind === "verification")!.id }),
		])
			expect(await status(S, { naming: [bad] })).toBe("failure");
	});
	it.each([
		["a round", "its round is not in the store", { round: "0".repeat(64) }],
		["a hash", "its round holds no such report", { finding: "0".repeat(64) }],
		["a record", "its round holds no such report", { record: "0".repeat(64) }],
	] as const)("says why a dismissal that names %s nobody holds answers nothing", async (_, reason, change) => {
		const S = await sighted();
		const d = (await dismiss(S, finding()))!;
		const bad: Naming = { ...d, payload: { ...d.payload, sightings: [{ ...d.payload.sightings[0]!, ...change }] } };
		const { answer } = await decide(S, { naming: [bad] });
		expect(answer.unanswered).toEqual([{ record: idOf(bad), finding: d.key, reasons: [reason] }]);
		expect(answer.render((text) => text)).toContain(
			`dismissal ${idOf(bad)} of ${d.key} applies to nothing: ${reason}\n`,
		);
	});
	it("says when it names another finding's report, one its round does not count, and a round that did not land whole", async () => {
		const S = await sighted();
		const d = (await dismiss(S, finding()))!;
		const other: Naming = { ...d, key: "f".repeat(16) };
		expect((await decide(S, { naming: [other] })).answer.unanswered.map(({ reasons }) => reasons)).toEqual([
			["it is a report of another finding"],
		]);
		const half = S.filter(({ kind }) => kind !== "verification");
		expect((await decide(half, { naming: [d] })).answer.unanswered.map(({ reasons }) => reasons)).toEqual([
			["its round names a record the store does not hold"],
		]);
		const quick = finding({ level: "quick" });
		const q = await run([quick], { level: "quick", escalates: { kept: [] } });
		const T = await round([q, await run([])]);
		const settled: Naming = {
			...d,
			payload: { ...d.payload, sightings: [{ round: T.at(-1)!.id, record: q.id, finding: canonicalHash(quick) }] },
		};
		expect((await decide(T, { naming: [settled] })).answer.unanswered.map(({ reasons }) => reasons)).toEqual([
			["its round does not count it"],
		]);
	});
	it("gives each reason once, in order, and says nothing of another changeset's dismissal or round", async () => {
		const S = await sighted();
		const d = (await dismiss(S, finding()))!;
		const [name] = d.payload.sightings;
		const said = (change: Partial<Naming>, records: readonly SharedRecord[] = S) =>
			AnsweredReports.of(setOf([...records, recordOf({ ...d, ...change })]), d.changeset).unanswered.map(
				({ reasons }) => reasons,
			);
		const sightings = [
			{ ...name!, round: "0".repeat(64) },
			{ ...name!, finding: "0".repeat(64) },
			{ ...name!, finding: "1".repeat(64) },
		];
		expect(said({ payload: { ...d.payload, sightings } })).toEqual([
			["its round holds no such report", "its round is not in the store"],
		]);
		const lost = { ...d.payload, sightings: [{ ...name!, round: "0".repeat(64) }] };
		expect(said({ changeset: "pr.999", payload: lost })).toEqual([]);
		const foreign = SharedRecord.parse({ ...S.at(-1)!.toJSON(), changeset: "pr.999" }, reviewPayloads);
		const there = { ...d.payload, sightings: [{ ...name!, round: foreign.id }] };
		expect(said({ payload: there }, [...S, foreign])).toEqual([["its round is not in the store"]]);
	});
	describe("the report a dismissal names", () => {
		const looked = (records: readonly SharedRecord[], d: Naming) => {
			const { standing, unanswered } = AnsweredReports.of(setOf([...records, recordOf(d)]), d.changeset);
			return { reports: standing[0]!.reports, reasons: unanswered.flatMap(({ reasons }) => reasons) };
		};
		const naming = async (round: SharedRecord, record: SharedRecord, report = finding()): Promise<Naming> => {
			const d = (await dismiss(await sighted(), finding()))!;
			const sightings = [{ round: round.id, record: record.id, finding: canonicalHash(report) }];
			return { ...d, key: report.properties.id, payload: { ...d.payload, sightings } };
		};

		it("is one its own round names, in a record of that round's revision", async () => {
			const apart = await run([finding()]);
			const N = await round([await run([])]);
			const d = await naming(N.at(-1)!, apart);
			expect(looked([...N, apart], d).reasons).toEqual(["its round holds no such report"]);

			commit(repo, { "z.ts": "z\n" });
			const cs = await change();
			const later = ReviewRecords.of(cs.id, cs.revision).round([apart], undefined, [], []);
			expect(looked([apart, later], await naming(later, apart)).reasons).toEqual(["its round holds no such report"]);
		});

		it("rests on its record, its round and that round's account, and states the entries of its own files", async () => {
			const other = finding({ rule: "other", cites: [["lib/x.ts", 3, 3]] });
			const f = finding();
			const source = f.properties.source as { check: string; version: string };
			const made = await run([other, f]);
			const N = await fullRound([made], [source]);
			const { reports } = looked(N, await naming(N.at(-1)!, made));
			const account = N.find(({ kind }) => kind === "account")!;
			expect(reports[0]!.relied).toEqual([made.id, N.at(-1)!.id, account.id]);
			expect(reports[0]!.cited!.map(({ path }) => path)).toEqual(["a.ts"]);
			const beside = looked(N, await naming(N.at(-1)!, made, other)).reports[0]!;
			expect(beside.cited!.map(({ path }) => path)).toEqual(["a.ts", "lib/x.ts"]);
		});

		it("counts a quick report whose deeper run only another round names", async () => {
			const quick = finding({ level: "quick" });
			const made = await run([quick], { level: "quick", escalates: { kept: [] } });
			const N = await round([made]);
			const elsewhere = await round([await run([])]);
			const d = await naming(N.at(-1)!, made, quick);
			expect(looked([...N, ...elsewhere], d).reasons).toEqual([]);
			const together = await round([made, elsewhere[0]!]);
			const settled = await naming(together.at(-1)!, made, quick);
			expect(looked(together, settled).reasons).toEqual(["its round does not count it"]);
		});

		it("counts from a lens record that states no entries only by its round's account", async () => {
			const f = finding();
			const source = f.properties.source as { check: string; version: string };
			const made = await run([f]);
			const { sightings, ...payload } = made.payload as unknown as LensPayload;
			const old = SharedRecord.parse(
				{
					...made.toJSON(),
					payload: { ...payload, v: 3, delivery: null, sightings: sightings.map((each) => each.finding) },
				},
				reviewPayloads,
			);
			const N = await fullRound([old], [source]);
			const { reports } = looked(N, await naming(N.at(-1)!, old));
			expect([reports.length, reports[0]!.cited]).toEqual([1, undefined]);

			const bare = await round([old]);
			expect(looked(bare, await naming(bare.at(-1)!, old)).reasons).toEqual(["its round does not count it"]);
		});
	});
	it("replaces no dismissal of another finding, or made at another revision, whatever it says", async () => {
		const S = await sighted();
		const d = (await dismiss(S, finding()))!;
		const standing = (change: Partial<Naming>) => {
			const newer = { ...d, supersedes: [idOf(d)], ...change };
			const { standing } = AnsweredReports.of(setOf([...S, recordOf(d), recordOf(newer)]), d.changeset);
			return standing.map(({ record }) => record.id).sort();
		};
		const again = { ...d.payload, reason: "Again" };
		const elsewhere = { ...again, revision: `${"1".repeat(40)}..${"2".repeat(40)}` };
		expect(standing({ payload: again })).toHaveLength(1);
		expect(standing({ payload: again })).not.toContain(idOf(d));
		expect(standing({ payload: again, key: "f".repeat(16) })).toContain(idOf(d));
		expect(standing({ payload: elsewhere })).toContain(idOf(d));
	});
	it("F10 one report not found leaves the others counting", async () => {
		const f = finding();
		const S = await sighted(f);
		const d = (await dismiss(S, f))!;
		const more: Naming = {
			...d,
			payload: {
				...d.payload,
				sightings: [
					...d.payload.sightings,
					{ round: "0".repeat(64), record: "1".repeat(64), finding: "2".repeat(64) },
				],
			},
		};
		const out = await decide(S, { naming: [more] });
		expect([out.status, out.unanswered]).toEqual(["success", []]);
	});
	it("F11 a quick report its deeper run settled answers nothing, and an injection attempt there lifts the void", async () => {
		const v = lens("correctness").version;
		const deepOnly = [{ check: "lens.correctness", version: `${v}@careful` }];
		const quick = finding({ level: "quick" });
		const q = await run([quick], { level: "quick", escalates: { kept: [] } });
		const deep = await run([finding()]);
		const S = await fullRound([q, deep, await verify([deep], [{ of: finding() }])], deepOnly);
		const d = (await dismiss(S, finding()))!;
		expect(named(d)).toBe(1);
		const bad: Naming = {
			...d,
			payload: { ...d.payload, sightings: [{ round: S.at(-1)!.id, record: q.id, finding: canonicalHash(quick) }] },
		};
		const out = await decide(S, { naming: [bad] });
		expect([out.status, out.unanswered.length]).toEqual(["failure", 1]);
		const met = finding({ level: "quick", rule: "melian/injection-attempt" });
		const T = await fullRound(
			[await run([met], { level: "quick", escalates: { kept: [] } }), await run([])],
			deepOnly,
		);
		expect(await status(T)).toBe("not-reviewed");
		expect(await status(T, { naming: [(await dismiss(T, met))!] })).toBe("success");
	});
	it("F12 a fallen report dismissed does not hide the same defect reported again at the new head", async () => {
		const S = await sighted();
		edit({ 5: "a five, half fixed" });
		const quiet = await round([await run([])]);
		const d = (await dismiss([...S, ...quiet], finding()))!;
		const again = await sighted(finding({ why: "Still wrong", severity: "P0" }));
		expect(await status([...S, ...quiet, ...again], { naming: [d] })).toBe("failure");
	});
	it("F13 a dismissal of a fallen report that cites a symlink ends when the file it points to changes", async () => {
		rmSync(join(repo, "lib/x.ts"));
		symlinkSync("../src/guard.ts", join(repo, "lib/x.ts"));
		commit(repo, {});
		const f = finding({ cites: [["lib/x.ts", 1, 1]] });
		const S = await sighted(f, "confirmed", { shown: ["a.ts", "b.ts", "lib/x.ts"] });
		edit({ 20: "a twenty" });
		const quiet = await round([await run([], { shown: ["a.ts", "b.ts", "lib/x.ts"] })]);
		const d = (await dismiss([...S, ...quiet], f))!;
		expect(await status([...S, ...quiet], { naming: [d] })).toBe("success");
		commit(repo, { "src/guard.ts": thirty("g", { 1: "g gone" }) });
		const again = await round([await run([], { shown: ["src/guard.ts"] })]);
		expect(await status([...S, ...quiet, ...again], { naming: [d] })).toBe("not-reviewed");
	});
	it("F14 a dismissal made on one lens's report closes a later one of another lens inside its lines, unless it is worse", async () => {
		const S = await sighted(finding({ severity: "P3" }));
		const d = (await dismiss(S, finding()))!;
		const late = async (severity: "P0" | "P3") => {
			const made = await sighted(finding({ lens: "contracts", severity, why: "Late" }), "confirmed", {
				lens: "contracts",
			});
			return (await decide([...S, ...made], { naming: [d], applies: both })).counted
				.map(({ state }) => state)
				.sort();
		};
		expect([await late("P3"), await late("P0")]).toEqual([
			["dismissed", "dismissed"],
			["dismissed", "verified"],
		]);
	});
});

describe("stuck", slow, () => {
	it("K1 after a force push loses the reporting head, a standing report can still be dismissed", async () => {
		const S = await sighted();
		forcePush();
		expect(await status(S)).toBe("failure");
		const d = (await dismiss(S, finding()))!;
		expect(await status(S, { naming: [d] })).toBe("success");
	});
	it("K2 after a force push loses the reporting head, a fallen report can still be dismissed", async () => {
		const S = await sighted();
		edit({ 20: "a twenty" });
		gitIn(repo, "reset", "--quiet", "--soft", "main");
		gitIn(repo, "commit", "--quiet", "-m", "squashed");
		forcePush();
		const quiet = await round([await run([])]);
		const owed = (await decide([...S, ...quiet])).owed;
		expect(owed.every((row) => row.includes("changedFinding")) && owed.length).toBe(2);
		const d = (await dismiss([...S, ...quiet], finding()))!;
		expect(await status([...S, ...quiet], { naming: [d] })).toBe("success");
	});
	it("K3 an injection attempt that fell because another file it cites changed can be dismissed", async () => {
		const met = finding({ rule: "melian/injection-attempt", cites: [["lib/x.ts", 10, 10]] });
		const S = await sighted(met);
		commit(repo, { "lib/x.ts": thirty("x", { 25: "x twenty-five" }) });
		const again = await round([await run([], { shown: ["a.ts", "b.ts", "lib/x.ts"] })]);
		expect((await decide([...S, ...again])).owed.join()).toContain("a.ts correctness: changedFinding, injection");
		const d = (await dismiss([...S, ...again], met))!;
		const later = await round([await run([], { shown: ["a.ts", "b.ts", "lib/x.ts"] })]);
		const out = await decide([...S, ...again, ...later], { naming: [d] });
		expect(out.owed).toEqual([]);
	});
	it("K4 a dismissed injection attempt keeps its lift when an edit elsewhere in a cited file moves nothing it cites", async () => {
		const met = finding({ rule: "melian/injection-attempt", cites: [["lib/x.ts", 10, 10]] });
		const S = await sighted(met);
		const d = (await dismiss(S, met))!;
		expect(await status(S, { naming: [d] })).toBe("success");
		commit(repo, { "lib/x.ts": thirty("x", { 25: "x twenty-five" }) });
		const later = await round([await run([], { shown: ["a.ts", "b.ts", "lib/x.ts"] })]);
		const injected = (out: Awaited<ReturnType<typeof decide>>) => out.owed.filter((row) => row.includes("injection"));
		expect(injected(await decide([...S, ...later], { naming: [d] }))).toEqual([]);
	});
	it("K4b the same, the attempt reported again and that report dismissed at the new head", async () => {
		const met = finding({ rule: "melian/injection-attempt", cites: [["lib/x.ts", 10, 10]] });
		const S = await sighted(met);
		commit(repo, { "lib/x.ts": thirty("x", { 25: "x twenty-five" }) });
		const again = await run([finding({ rule: "melian/injection-attempt", why: "Again" })], {
			shown: ["a.ts", "b.ts", "lib/x.ts"],
		});
		const T = [...S, ...(await round([again]))];
		const d = (await dismiss(T, met))!;
		const later = await round([await run([], { shown: ["a.ts", "b.ts", "lib/x.ts"] })]);
		expect((await decide([...T, ...later], { naming: [d] })).owed).toEqual([]);
	});
	it("K4c the same, reported again on the very lines and that report dismissed", async () => {
		const met = finding({ rule: "melian/injection-attempt", cites: [["lib/x.ts", 10, 10]] });
		const S = await sighted(met);
		commit(repo, { "lib/x.ts": thirty("x", { 25: "x twenty-five" }) });
		const T = [...S, ...(await round([await run([met], { shown: ["a.ts", "b.ts", "lib/x.ts"] })]))];
		const later = await round([await run([], { shown: ["a.ts", "b.ts", "lib/x.ts"] })]);
		const d = (await dismiss(T, met))!;
		expect((await decide([...T, ...later], { naming: [d] })).owed).toEqual([]);
	});
	it("K5 with no basis, a late round of an older head ends no dismissal, and repeating it writes nothing", async () => {
		const f = finding();
		const source = f.properties.source as { check: string; version: string };
		const first = head();
		const second = edit({ 20: "a twenty" });
		const N = await fullRound([await run([f])], [source]);
		const d = (await dismiss(N, f))!;
		goto(first);
		const late = await fullRound([await run([])], [source]);
		goto(second);
		const all = [...N, ...late];
		expect(await noBasis(all, N.at(-1)!.id, [d])).toBe(true);
		expect(await dismiss(all, f, {}, { naming: [d] })).toBeUndefined();
	});
	// One rule closes a report, whether or not its round names a basis: by the lines, wherever the push left them.
	it.each([
		["an edit elsewhere in the file", { 20: "a twenty" }, 5, true],
		["an edit of the line", { 5: "a five again" }, 5, false],
		["an edit beside the line", { 6: "a six" }, 5, false],
		["no edit, reported at another line", {}, 12, false],
	] as const)(
		"a full round after a push reads a dismissal as a round at a basis does: %s",
		async (_, more, at, closes) => {
			const f = finding();
			const source = f.properties.source as { check: string; version: string };
			const S = await fullRound([await run([f])], [source]);
			const d = (await dismiss(S, f))!;
			edit(more);
			commit(repo, { "z.ts": "z\n" });
			const again = finding({ at });
			const own = await run([again], { shown: ["a.ts", "b.ts", "z.ts"] });
			const N = [...S, ...(await fullRound([own, await verify([own], [{ of: again }])], [source]))];
			expect(await noBasis(N, N.at(-1)!.id, [d])).toBe(closes);
			expect(await status(N, { naming: [d] })).toBe(closes ? "success" : "failure");
		},
	);

	it("K6 with no basis, a finding one lens's refuted report and another's confirmed one make can be dismissed", async () => {
		const live = finding();
		const wrong = finding({ lens: "contracts", cites: [["lib/x.ts", 20, 21]] });
		const [r, s] = [await run([live]), await run([wrong], { lens: "contracts" })];
		const N = await fullRound(
			[r, s, await verify([r, s], [{ of: live }, { of: wrong, verdict: "refuted" }])],
			[live, wrong].map((f) => f.properties.source as { check: string; version: string }),
		);
		const d = (await dismiss(N, live, {}, { applies: both }))!;
		expect(await status(N, { naming: [d], applies: both })).toBe("success");
		expect(await noBasis(N, N.at(-1)!.id, [d])).toBe(true);
	});
	it("with no basis, a refuted report a trust floor protects waits for a dismissal of its own", async () => {
		const live = finding();
		const floored = finding({ lens: "tests", cites: [["lib/x.ts", 20, 21]], rule: live.ruleId });
		const [r, s] = [await run([live]), await run([floored], { lens: "tests" })];
		const N = await fullRound(
			[r, s, await verify([r, s], [{ of: live }, { of: floored, verdict: "refuted" }])],
			[live, floored].map((f) => f.properties.source as { check: string; version: string }),
		);
		const reading = { applies: () => ["correctness", "tests"] };
		const both = (await dismiss(N, live, {}, reading))!;
		expect(named(both)).toBe(2);
		const sightings = both.payload.sightings.filter(({ record }) => record === r.id);
		const one: Naming = { ...both, payload: { ...both.payload, sightings } };
		expect(await noBasis(N, N.at(-1)!.id, [one])).toBe(false);
		expect(await noBasis(N, N.at(-1)!.id, [both])).toBe(true);
	});
	it("with no basis, a finding carries the latest of the dismissals that close it, and of two made at once the greater ID", async () => {
		const f = finding();
		const N = await fullRound([await run([f])], [f.properties.source as { check: string; version: string }]);
		const d = (await dismiss(N, f))!;
		const cs = await change();
		const carried = async (naming: readonly Naming[]) => {
			const { dismissals } = await RecordedRound.of(
				[...N, ...naming.map(recordOf)].map((each) => each.toJSON()),
				N.at(-1)!.id,
				everyRecordCounts,
			).read({
				revision: cs.revision,
				config: defaultConfig,
				tier: TierAccount.of({ ...defaultConfig, tiers: { full: [] } }, "full", { loaded: [], selected: [] }),
				naming: namingOf,
			});
			return dismissals;
		};
		const by = (name: string, at = "2026-12-25T00:00:00.000Z"): Naming => ({
			...d,
			payload: { ...d.payload, by: name, at },
		});
		// A record's ID is a hash, so among several names the later one sorts before an earlier one and after another.
		const later = by("Ana", "2026-12-26T00:00:00.000Z");
		for (const name of ["Ben", "Cat", "Dee", "Eve", "Fay", "Gus"]) {
			expect(await carried([by(name), later])).toEqual([idOf(later)]);
			expect(await carried([by(name), by("Hal")])).toEqual([[idOf(by(name)), idOf(by("Hal"))].sort().at(-1)]);
		}
	});
	it("with no basis, a finding is dismissed once each of its own live reports is, whatever the round says of another", async () => {
		const source = (f: ReturnType<typeof finding>) => f.properties.source as { check: string; version: string };
		const full = async (reports: ReturnType<typeof finding>[], refuted: ReturnType<typeof finding>[] = []) => {
			const runs = await Promise.all(
				reports.map((f) => run([f], { lens: f.properties.source.check.slice("lens.".length) })),
			);
			const judged = await verify(
				runs,
				reports.map((of) => ({
					of,
					verdict: refuted.includes(of) ? ("refuted" as const) : ("confirmed" as const),
				})),
			);
			return fullRound([...runs, judged], reports.map(source));
		};
		const one = finding();
		const two = finding({ lens: "contracts", cites: [["lib/x.ts", 20, 21]] });
		const other = finding({ rule: "other", at: 12 });
		const closed = async (N: SharedRecord[], d?: Naming) => noBasis(N, N.at(-1)!.id, d === undefined ? [] : [d]);

		// Two live reports on lines of their own: a dismissal that names one leaves the finding live.
		const N = await full([one, two]);
		const all = (await dismiss(N, one, {}, { applies: both }))!;
		const [name] = all.payload.sightings.filter(({ finding }) => finding === canonicalHash(one));
		expect(await closed(N, all)).toBe(true);
		expect(await closed(N, { ...all, payload: { ...all.payload, sightings: [name!] } })).toBe(false);

		// A finding with no live report has nothing to dismiss.
		const refuted = await full([one], [one]);
		expect(await closed(refuted)).toBe(false);

		// Another finding of the round, live or refuted by the same lens, decides nothing here.
		const beside = await full([one, other]);
		expect(await closed(beside, (await dismiss(beside, one))!)).toBe(true);
		const wrong = await full([one, other], [other]);
		expect(await closed(wrong, (await dismiss(wrong, one))!)).toBe(true);
		const confirmed = await full([one, other], [one]);
		expect(await closed(confirmed, (await dismiss(confirmed, other))!)).toBe(true);
	});
	it("K7 with no basis, a finding whose settled quick report had another trigger can be dismissed", async () => {
		const deep = finding({ trigger: "a five" });
		const quick = finding({ level: "quick", trigger: "a four\na five" });
		const [q, r] = [await run([quick], { level: "quick", escalates: { kept: [] } }), await run([deep])];
		const N = await fullRound(
			[q, r, await verify([r], [{ of: deep }])],
			[deep.properties.source as { check: string; version: string }],
		);
		const d = (await dismiss(N, deep))!;
		expect(await status(N, { naming: [d] })).toBe("success");
		expect(await noBasis(N, N.at(-1)!.id, [d])).toBe(true);
	});

	it("K8 a report the coverage reader holds open can be dismissed though its round names no account it counts in", async () => {
		const f = finding();
		const S = await round([await run([f])]);
		const d = (await dismiss(S, f))!;
		expect(await status(S, { naming: [d] })).toBe("success");
	});
	it("K9 a finding whose lens left the policy can be dismissed, standing and fallen", async () => {
		const f = finding({ lens: "contracts" });
		const S = [...(await sighted(f, "confirmed", { lens: "contracts" })), ...(await round([await run([])]))];
		expect(await status(S, { naming: [(await dismiss(S, f))!] })).toBe("success");
		edit({ 20: "a twenty" });
		const T = [...S, ...(await round([await run([])]))];
		expect(await status(T)).toBe("not-reviewed");
		expect(await status(T, { naming: [(await dismiss(T, f))!] })).toBe("success");
	});
	it("K10 a report a probe proved, which no claim judges, can be dismissed, standing and fallen", async () => {
		const S = await round([await run([finding()], { probe: true })]);
		expect((await decide(S)).answer.candidates).toMatchObject([{ id: finding().properties.id }]);
		expect(await status(S, { naming: [(await dismiss(S, finding()))!] })).toBe("success");
		edit({ 20: "a twenty" });
		const T = [...S, ...(await round([await run([], { probe: true })]))];
		expect(await status(T, { naming: [(await dismiss(T, finding()))!] })).toBe("success");
	});
	it("K11 a refuted injection attempt still voids reads, and can be dismissed", async () => {
		const met = finding({ rule: "melian/injection-attempt" });
		const S = await sighted(met, "refuted");
		expect(await status(S)).toBe("not-reviewed");
		expect(await status(S, { naming: [(await dismiss(S, met))!] })).toBe("success");
	});
	it("K12 a refuted finding is refused, and one refuted report beside a live one is not named", async () => {
		const S = await sighted(finding(), "refuted");
		await expect(dismiss(S, finding())).rejects.toMatchObject({ code: "refutedFinding" });
	});
});

describe("order, parallel rounds and replacement", slow, () => {
	it("O1 the answer is the same whatever order the records and dismissals arrive in, and when derived again", async () => {
		const S = await sighted();
		const d1 = (await dismiss(S, finding()))!;
		edit({ 20: "a twenty" });
		const T = [...S, ...(await round([await run([])]))];
		const d2 = (await dismiss(T, finding(), { reason: "Second" }, { naming: [d1] }))!;
		const answers = [];
		for (const [records, naming] of [
			[T, [d1, d2]],
			[[...T].reverse(), [d2, d1]],
			[T, [d1, d2]],
		] as const) {
			const { status, states, owed, answer } = await decide(records as SharedRecord[], { naming });
			answers.push(JSON.stringify([status, states, owed, answer.findings, answer.relied]));
		}
		expect(new Set(answers).size).toBe(1);
		expect(answers[0]).toContain("success");
	});
	it("O2 a dismissal of a parallel round's report clears the other round, which holds its own beside it", async () => {
		const one = await sighted(finding({ cites: [["a.ts", 10, 11]] }));
		const two = await sighted(finding({ lens: "contracts" }), "confirmed", { lens: "contracts" });
		const d = (await dismiss([...one, ...two], finding(), {}, { applies: both }))!;
		expect(named(d)).toBe(2);
		expect(await status([...two, ...one], { naming: [d], applies: both })).toBe("success");
	});
	it("O3 a report that lands after the dismissal, on the same lines, is closed; on others it is live", async () => {
		const S = await sighted();
		const d = (await dismiss(S, finding()))!;
		expect(await status([...S, ...(await sighted(finding({ why: "Again" })))], { naming: [d] })).toBe("success");
		expect(await status([...S, ...(await sighted(finding({ at: 12 })))], { naming: [d] })).toBe("failure");
	});
	it("O4 a dismissal that names it replaces another only at one revision with every report it named", async () => {
		const one = finding();
		const two = finding({ cites: [["lib/x.ts", 20, 21]], why: "Two" });
		const S1 = await sighted(one);
		const d1 = (await dismiss(S1, one))!;
		const S = [...S1, ...(await sighted(two))];
		const d2 = (await dismiss(S, one, { reason: "More" }, { naming: [d1] }))!;
		expect(d2.supersedes).toEqual([idOf(d1)]);
		const narrow: Naming = {
			...d2,
			supersedes: [idOf(d2)],
			payload: { ...d2.payload, reason: "Less", sightings: d1.payload.sightings },
		};
		expect(await status(S, { naming: [d2] })).toBe("success");
		expect(await status(S, { naming: [narrow] })).toBe("failure");
		expect(await status(S, { naming: [d1, d2, narrow] })).toBe("success");
	});
	it("O5 a person who goes back to an earlier reason gets that dismissal, not the one that replaced it", async () => {
		const f = finding();
		const S = await sighted(f);
		const d1 = (await dismiss(S, f, { reason: "False alarm" }))!;
		const d2 = (await dismiss(S, f, { reason: "Guarded", mitigatedBy: ["src/guard.ts"] }, { naming: [d1] }))!;
		const d3 = await dismiss(S, f, { reason: "False alarm" }, { naming: [d1, d2] });
		commit(repo, { "src/guard.ts": thirty("g", { 9: "g nine" }) });
		const T = [...S, ...(await round([await run([], { shown: ["src/guard.ts"] })]))];
		expect(await status(T, { naming: [d1, d2, ...(d3 === undefined ? [] : [d3])] })).toBe("success");
	});
	it("O6 a version 2 dismissal closes nothing beside a version 3 one, and is replaced by none", async () => {
		const S = await sighted();
		const v2 = await dismiss2(finding());
		expect(await status([...S, v2])).toBe("failure");
		const d = (await dismiss(S, finding()))!;
		expect(await status([...S, v2], { naming: [{ ...d, supersedes: [v2.id] }] })).toBe("success");
	});

	it("O7 a dismissal at the branch's tip closes an older head's report only where its lines are untouched between", async () => {
		const first = head();
		const S = await sighted();
		commit(repo, { "a.ts": `new\n${thirty("a", base)}` });
		const T = [...S, ...(await sighted(finding({ at: 6 })))];
		const d = (await dismiss(T, finding()))!;
		goto(first);
		expect(await status(S, { naming: [d] })).toBe("failure");
		expect(await status(T, { naming: [d] })).toBe("success");
	});
});

describe("pushes", slow, () => {
	const after = async (
		f: ReturnType<typeof finding>,
		push: () => void,
		again: ReturnType<typeof finding>,
		shown = ["a.ts", "b.ts"],
	) => {
		const S = await sighted(f);
		const d = (await dismiss(S, f))!;
		push();
		const own = await run([again], { shown });
		return status([...S, ...(await round([own, await verify([own], [{ of: again }])]))], { naming: [d] });
	};
	it("P1 an edit outside the lines keeps it for a report made again; one inside or beside ends it", async () => {
		expect(await after(finding(), () => edit({ 20: "a twenty" }), finding())).toBe("success");
		expect(await after(finding(), () => edit({ 5: "a five again" }), finding())).toBe("failure");
	});
	it("P2 an edit beside the lines ends it", async () => {
		expect(await after(finding(), () => edit({ 6: "a six" }), finding())).toBe("failure");
	});
	it("P3 a cited file deleted ends it", async () => {
		const f = finding({ cites: [["lib/x.ts", 10, 11]] });
		expect(await after(f, () => void commit(repo, {}, ["lib/x.ts"]), finding(), ["a.ts", "b.ts", "lib/x.ts"])).toBe(
			"failure",
		);
	});
	it("P4 a base-side line keeps it when main edits elsewhere and ends it when main edits the line", async () => {
		const onMain = (more: Record<number, string>) => {
			gitIn(repo, "checkout", "--quiet", "main");
			commit(repo, { "a.ts": thirty("a", more) });
			gitIn(repo, "checkout", "--quiet", "feature");
			gitIn(repo, "merge", "--quiet", "--no-edit", "main");
		};
		const f = finding({ cites: [["a.ts", 10, 10, "base"]] });
		expect(await after(f, () => onMain({ 20: "a twenty on main" }), f)).toBe("success");
		expect(await after(f, () => onMain({ 10: "a ten on main", 20: "a twenty on main" }), f)).toBe("failure");
	});
	it("P5 a standing report dismissed, edited away and restored is dismissed again", async () => {
		const first = head();
		const S = await sighted();
		const d = (await dismiss(S, finding()))!;
		edit({ 5: "gone" });
		goto(first);
		expect(await status(S, { naming: [d] })).toBe("success");
	});
	it("P6 one report dismissed standing and another dismissed fallen read dismissed", async () => {
		const S = await sighted(finding({ lens: "contracts" }), "confirmed", { lens: "contracts" });
		edit({ 20: "a twenty" });
		const T = [...S, ...(await sighted()), ...(await round([await run([], { lens: "contracts" })]))];
		const d = (await dismiss(T, finding(), {}, { applies: both }))!;
		const out = await decide(T, { naming: [d], applies: both });
		expect([named(d), out.status, out.states]).toEqual([2, "success", ["dismissed P1"]]);
		expect(out.answer.findings[0]!.dismissed).toEqual([idOf(d)]);
	});
	it("a report of two files that fell for one of them did not stand, so its dismissal answers it alone", async () => {
		const f = finding({ cites: [["lib/x.ts", 10, 10]] });
		const S = await sighted(f);
		commit(repo, { "lib/x.ts": thirty("x", { 20: "x twenty" }) });
		const T = [...S, ...(await round([await run([], { shown: ["a.ts", "b.ts", "lib/x.ts"] })]))];
		const d = (await dismiss(T, f))!;
		const out = await decide(T, { naming: [d] });
		expect([out.status, out.answer.findings[0]!.dismissed]).toEqual(["success", [idOf(d)]]);
		expect(out.answer.relied).toContain(idOf(d));
		const again = await sighted(finding({ cites: [["lib/x.ts", 10, 10]], why: "Again" }));
		expect(await status([...T, ...again], { naming: [d] })).toBe("failure");
	});
	it("P7 a mitigating file changed ends a dismissal of a standing report and of a fallen one", async () => {
		const S = await sighted();
		const d = (await dismiss(S, finding(), { mitigatedBy: ["src/guard.ts"] }))!;
		edit({ 20: "a twenty" });
		const T = [...S, ...(await round([await run([])]))];
		const e = (await dismiss(T, finding(), { mitigatedBy: ["src/guard.ts"] }))!;
		expect(await status(T, { naming: [d, e] })).toBe("success");
		commit(repo, { "src/guard.ts": thirty("g", { 9: "g nine" }) });
		expect(
			await status([...T, ...(await round([await run([], { shown: ["src/guard.ts"] })]))], { naming: [d, e] }),
		).toBe("not-reviewed");
	});
});

describe("static checks and guardrails", slow, () => {
	// A round counts a check's report only by its account.
	const reviewed = async (name: string, report: ReturnType<typeof finding>) =>
		fullRound(
			[await run([]), await check(name, [report])],
			[
				{ check: "lens.correctness", version: `${lens("correctness").version}@careful` },
				{ check: name, version: "1.0.0" },
			],
		);
	const at = (n: number) => finding({ check: "static.tsc", rule: "TS2345", at: n });
	it("T1 a static report dismissed keeps across a push that moves its line, ends at another line", async () => {
		const S = await reviewed("static.tsc", at(5));
		const d = (await dismiss(S, at(5)))!;
		expect(await status(S, { naming: [d] })).toBe("success");
		commit(repo, { "a.ts": `new\n${thirty("a", base)}` });
		const moved = await reviewed("static.tsc", at(6));
		expect(await status([...S, ...moved], { naming: [d] })).toBe("success");
	});
	it("T2 a static report on another line, or on its own once edited, is live", async () => {
		const S = await reviewed("static.tsc", at(5));
		const d = (await dismiss(S, at(5)))!;
		commit(repo, { "a.ts": `new\n${thirty("a", base)}` });
		expect(await status([...S, ...(await reviewed("static.tsc", at(12)))], { naming: [d] })).toBe("failure");
		commit(repo, { "a.ts": `new\n${thirty("a", { 5: "a five again" })}` });
		expect(await status([...S, ...(await reviewed("static.tsc", at(6)))], { naming: [d] })).toBe("failure");
	});
	it("a static report named at a later head than its round's answers nothing there", async () => {
		const S = await reviewed("static.tsc", at(5));
		const then = (await dismiss(S, at(5)))!;
		commit(repo, { "a.ts": `new\n${thirty("a", base)}` });
		const now = await reviewed("static.tsc", at(5));
		const d = (await dismiss(now, at(5)))!;
		const store = [...S, ...now];
		expect(await status(now, { naming: [d], store })).toBe("success");
		const stale: Naming = { ...then, payload: { ...then.payload, revision: d.payload.revision } };
		const read = await decide(now, { naming: [stale], store });
		expect([read.status, read.unanswered]).toEqual(["failure", []]);
	});

	it("T3 a policy notice's dismissal ends at any edit to its file", async () => {
		const notice = (blob: string) =>
			finding({ check: "guardrails", rule: "guardrail/policy-change-review", at: 5, trigger: blob });
		const S = await reviewed("guardrails", notice("one"));
		const d = (await dismiss(S, notice("one")))!;
		expect(await status(S, { naming: [d] })).toBe("success");
		edit({ 20: "a twenty" });
		expect(
			await status([...S, ...(await reviewed("guardrails", notice("two")))], {
				naming: [d],
			}),
		).toBe("failure");
	});
	it("T5 the answer lists among what it relied on the records of a named report that closes another", async () => {
		const S = [
			...(await sighted(finding(), "confirmed", { shown: ["a.ts"] })),
			...(await round([await run([], { shown: ["b.ts"] })])),
		];
		const d = (await dismiss(S, finding()))!;
		edit({ 20: "a twenty" });
		const out = await decide([...S, ...(await sighted(finding({ why: "Again" })))], { naming: [d] });
		expect(out.status).toBe("success");
		const [name] = d.payload.sightings;
		expect(out.answer.relied).toEqual(expect.arrayContaining([idOf(d), name!.round, name!.record]));
	});
	it("T6 a report is of the revision of the round that names its record, which must be the record's own", async () => {
		const S = await sighted();
		const d = (await dismiss(S, finding()))!;
		const [name] = d.payload.sightings;
		const revision = Revision.key((await change()).revision);
		edit({ 20: "a twenty" });
		const other = await round([S.find(({ id }) => id === name!.record)!]);
		const via: Naming = { ...d, payload: { ...d.payload, sightings: [{ ...name!, round: other.at(-1)!.id }] } };
		const of = (naming: Naming) => AnsweredReports.of(setOf([...S, ...other, recordOf(naming)]), d.changeset);
		expect(of(d).standing[0]!.reports.map((each) => each.revision)).toEqual([revision]);
		expect(of(via).unanswered[0]!.reasons).toEqual(["its round holds no such report"]);
	});
});

describe("planted text a person first called real", slow, () => {
	const met = () => finding({ rule: "melian/injection-attempt" });
	const real = async (S: SharedRecord[]) => (await dismiss(S, met(), { kind: "wont-fix" }))!;
	const open = async (all: SharedRecord[], naming: Naming[]) => {
		const { status, answer } = await decide(all, { naming });
		return [status, answer.planted.length, answer.takenBack.length];
	};

	it("is not answered by that dismissal once an edit ended the false alarm that took it back", async () => {
		const S = await sighted(met());
		const first = await real(S);
		edit({ 20: "a twenty" });
		const again = await round([await run([])]);
		const alarm: Naming = { ...(await dismiss([...S, ...again], met()))!, supersedes: [idOf(first)] };
		expect(await open([...S, ...again], [first, alarm])).toEqual(["success", 0, 1]);
		edit({ 25: "a twenty-five" });
		const last = await round([await run([])]);
		expect(await open([...S, ...again, ...last], [first, alarm])).toEqual(["not-reviewed", 1, 1]);
	});

	it("is not taken back by another person who called it real", async () => {
		const S = await sighted(met());
		const first = await real(S);
		edit({ 20: "a twenty" });
		const again = await round([await run([])]);
		const second = { ...(await real([...S, ...again])), supersedes: [idOf(first)] };
		expect(await open([...S, ...again], [first, second])).toEqual(["not-reviewed", 1, 0]);
	});

	it("is not taken back by a false alarm that answers no report the store holds", async () => {
		const S = await sighted(met());
		const first = await real(S);
		const alarm = (await dismiss(S, met()))!;
		const [name] = alarm.payload.sightings;
		const lost: Naming = {
			...alarm,
			supersedes: [idOf(first)],
			payload: { ...alarm.payload, sightings: [{ ...name!, round: "0".repeat(64) }] },
		};
		expect(await open(S, [first, lost])).toEqual(["not-reviewed", 1, 0]);
		// It opposes no false alarm that does apply, either.
		const applies: Naming = { ...alarm, payload: { ...alarm.payload, by: "Ben" } };
		expect(await open(S, [lost, applies])).toEqual(["success", 0, 0]);
		// Another false alarm that does apply opposes the first and takes nothing back.
		expect(await open(S, [first, lost, { ...alarm, payload: { ...alarm.payload, by: "Ben" } }])).toEqual([
			"not-reviewed",
			1,
			0,
		]);
	});
});

// A review stores each lens run twice: an early copy as the lens ends, and the final one its round names.
describe("a planted text's report in the early copy of a run", slow, () => {
	const met = () => finding({ rule: "melian/injection-attempt" });
	const copy = (record: SharedRecord, change: { payload?: object; [field: string]: unknown } = {}) =>
		SharedRecord.parse(
			{
				...record.toJSON(),
				...change,
				payload: { ...(record.payload as object), check: null, ...change.payload },
			} as never,
			reviewPayloads,
		);
	const sightings = async (...reports: ReturnType<typeof finding>[]) => ({
		payload: { sightings: ((await run(reports)).payload as LensPayload).sightings },
	});
	// What the change reads as, in both orders, once the text's file was edited and a person dismissed it as a false alarm.
	const answered = async (
		early: (final: SharedRecord) => SharedRecord | Promise<SharedRecord>,
		whole = async (final: SharedRecord) => round([final]),
	) => {
		const final = await run([met()]);
		const S = await whole(final);
		const beside = await early(final);
		edit({ 20: "a twenty" });
		const quiet = await round([await run([])]);
		const d = (await dismiss([...S, ...quiet], met()))!;
		const all = [beside, ...S, ...quiet];
		const [there, back] = [await decide(all, { naming: [d] }), await decide([...all].reverse(), { naming: [d] })];
		expect(back.status).toBe(there.status);
		return there.answer.planted.map(({ record }) => (record === beside.id ? "early" : "final"));
	};

	it("is answered with the final copy's", async () => {
		expect(await answered((final) => copy(final))).toEqual([]);
	});

	it("is answered with it by one dismissal however often the run was done at one commit", async () => {
		expect(
			await answered(async (final) =>
				copy(final, { payload: { outcome: { ...(final.payload as { outcome: object }).outcome, capped: 50 } } }),
			),
		).toEqual([]);
	});

	it.each([
		[
			"another revision",
			async (final) => {
				const [base, was] = final.revision!.split("..");
				expect(was).not.toBe(base);
				return copy(final, { revision: `${base}..${base}` });
			},
		],
		["another request", (final) => copy(final, { key: "f".repeat(64) })],
		[
			"the same words on other lines",
			async (final) => copy(final, await sightings(finding({ rule: "melian/injection-attempt", at: 6 }))),
		],
		[
			"one report more",
			async (final) =>
				copy(final, await sightings(met(), finding({ rule: "melian/injection-attempt", at: 25, why: "More" }))),
		],
	] as [string, (final: SharedRecord) => SharedRecord | Promise<SharedRecord>][])(
		"still waits where it holds %s",
		async (_, early) => {
			expect(await answered(early)).toEqual(["early"]);
		},
	);

	it("still waits where no round names a final copy, or only one the store holds in part", async () => {
		const S = await sighted(met());
		const alone = copy(await run([met()]));
		edit({ 20: "a twenty" });
		const quiet = await round([await run([])]);
		const d = (await dismiss([...S, ...quiet], met()))!;
		const planted = async (...more: SharedRecord[]) =>
			(await decide([...S, ...quiet, alone, ...more], { naming: [d] })).answer.planted.length;
		expect(await planted()).toBe(1);
		// The round names a record that is lost, so it names nothing.
		const lost = await run([], { lens: "contracts" });
		const final = copy(alone, { payload: { check: (S[0]!.payload as LensPayload).check } });
		expect(final.id).not.toBe(alone.id);
		edit({ 20: "a twenty" });
		expect(await planted(final, (await round([final, lost])).at(-1)!)).toBe(2);
	});

	it("waits with the final copy's until that is answered", async () => {
		const final = await run([met()]);
		const { answer } = await decide([copy(final), ...(await round([final]))]);
		expect(answer.planted.map(({ record }) => record)).toEqual([final.id]);
	});
});

// A review killed after a lens ended leaves that lens's record, and no round that names it.
describe("planted text a review reported before it was cut off", slow, () => {
	const met = (why = "Here") => finding({ rule: "melian/injection-attempt", why });
	// The report, then a change to another file and a later review that says nothing of it.
	const cutOff = async () => {
		const stray = await run([met()]);
		commit(repo, { "b.ts": thirty("b", { 20: "b twenty" }) });
		return { stray, S: [stray, ...(await round([await run([])]))] };
	};
	const both = async (records: readonly SharedRecord[], ...naming: Naming[]) => {
		const [there, back] = [await decide(records, { naming }), await decide([...records].reverse(), { naming })];
		expect(back.status).toBe(there.status);
		return [there.status, there.answer.planted.length];
	};
	// A dismissal that names `report` of `record` by the record alone, whoever wrote it.
	const byRecord = async (record: SharedRecord, report: ReturnType<typeof finding>, of = record.id) => ({
		changeset: (await change()).id,
		key: report.properties.id,
		payload: {
			...(await dismiss(await sighted(met()), met()))!.payload,
			sightings: [{ round: of, record: of, finding: canonicalHash(report) }],
		},
	});
	const why = async (naming: Naming, ...records: SharedRecord[]) =>
		(await decide([...(await round([await run([])])), ...records], { naming: [naming] })).unanswered.flatMap(
			({ reasons }) => reasons,
		);

	it("waits, and a false alarm that names its record answers it", async () => {
		const { stray, S } = await cutOff();
		expect(await both(S)).toEqual(["not-reviewed", 1]);

		const d = (await dismiss(S, met()))!;

		expect(d.payload.sightings).toEqual([{ round: stray.id, record: stray.id, finding: canonicalHash(met()) }]);
		expect(await both(S, d)).toEqual(["success", 0]);
		expect((await decide(S, { naming: [d] })).answer.relied).toEqual(expect.arrayContaining([idOf(d), stray.id]));
		expect(await dismiss([...S, recordOf(d)], met())).toBeUndefined();
	});

	it("goes on waiting once a person calls it real, and ends once they say it is removed", async () => {
		const { S } = await cutOff();
		expect(await both(S, (await dismiss(S, met(), { kind: "wont-fix" }))!)).toEqual(["not-reviewed", 1]);
		commit(repo, { "a.ts": thirty("a", { 5: "clean" }) });
		const d = (await dismiss(S, met(), { kind: "removed" }))!;
		expect(await both([...S, ...(await round([await run([])]))], d)).toEqual(["success", 0]);
	});

	it.each([
		["removed", 5, "clean"],
		["false-positive", 20, "a twenty"],
	] as const)("stays answered, as %s, once its review finishes and its final copy lands", async (kind, line, now) => {
		const final = await run([met()]);
		const early = { ...final.toJSON(), payload: { ...(final.payload as object), check: null } };
		const stray = SharedRecord.parse(early as never, reviewPayloads);
		const then = head();
		commit(repo, { "a.ts": thirty("a", { ...base, [line]: now }) });
		const at = head();
		const S = [stray, ...(await round([await run([])]))];
		const d = (await dismiss(S, met(), { kind }))!;
		expect(await both(S, d)).toEqual(["success", 0]);
		goto(then);
		const landed = await round([final]);
		const other = await round([await run([met()])]);
		const moved = { ...final.toJSON(), revision: final.revision!.replace(/^([0-9a-f]+)\.\..*$/, "$1..$1") };
		goto(at);
		expect((await both([...S, ...landed], d))[1]).toBe(0);
		// The same words from another run, or from this one at another commit, are a report of their own.
		expect((await both([...S, ...landed, ...other], d))[1]).toBe(1);
		const elsewhere = SharedRecord.parse(moved as never, reviewPayloads);
		expect((await both([...S, ...landed, elsewhere], d))[1]).toBe(1);
	});

	it("is answered with a finished review's report of the same text, by one dismissal", async () => {
		const stray = await run([met()]);
		const S = [stray, ...(await round([await run([met("Again")])]))];
		const d = (await dismiss(S, met()))!;
		expect(d.payload.sightings).toHaveLength(2);
		expect(await both(S, d)).toEqual(["success", 0]);
	});

	it("is answered no more once the store lacks its record, and another report of it waits", async () => {
		const { S } = await cutOff();
		const d = (await dismiss(S, met()))!;
		const again = await run([finding({ rule: "melian/injection-attempt", why: "Again" })]);
		const left = [...S.slice(1), again];
		expect(await both(left, d)).toEqual(["not-reviewed", 1]);
		expect((await decide(left, { naming: [d] })).unanswered[0]!.reasons).toEqual(["its round is not in the store"]);
	});

	it("cannot be answered where its record names no commit", async () => {
		const { revision: _, ...bare } = (await run([met()])).toJSON();
		const S = [SharedRecord.parse(bare as never, reviewPayloads), ...(await round([await run([])]))];
		expect(await both(S)).toEqual(["not-reviewed", 1]);
		await expect(dismiss(S, met())).rejects.toMatchObject({ code: "unknownFinding" });
		expect(await why(await byRecord(S[0]!, met()), S[0]!)).toEqual(["its round is not in the store"]);
	});

	it("only adds a wait, which a false alarm ends, where its record names the wrong commit", async () => {
		const { S } = await cutOff();
		const wrong = { ...S[0]!.toJSON(), revision: S[0]!.revision!.replace(/^([0-9a-f]+)\.\..*$/, "$1..$1") };
		const forged = [SharedRecord.parse(wrong as never, reviewPayloads), ...S.slice(1)];
		expect(await both(forged)).toEqual(["not-reviewed", 1]);
		expect(await both(forged, (await dismiss(forged, met()))!)).toEqual(["success", 0]);
	});

	it("names nothing else by its record", async () => {
		const only = "no round is named, and only planted text can be named without one";
		const ordinary = await run([finding()]);
		expect(await why(await byRecord(ordinary, finding()), ordinary)).toEqual([only]);
		const [speaker, claim] = [Finding.from(met()), Finding.from(finding())];
		const merged = Finding.from({
			...met(),
			properties: { ...met().properties, ...speaker.mergeClaims([speaker, claim]) },
		}).toJSON();
		const carrying = await run([merged]);
		expect(await why(await byRecord(carrying, merged), carrying)).toEqual([only]);
		await expect(dismiss([carrying, ...(await round([await run([])]))], merged)).rejects.toMatchObject({
			code: "unknownFinding",
		});
		const planted = await run([met()]);
		const elsewhere = { ...planted.toJSON(), changeset: "range-0123456789abcdef" };
		const foreign = SharedRecord.parse(elsewhere as never, reviewPayloads);
		expect(await why(await byRecord(foreign, met()), foreign)).toEqual(["its round is not in the store"]);
		// An earlier payload version, which states no entries its report rests on.
		const { sightings, ...kept } = planted.payload as LensPayload;
		const payload = { ...kept, v: 3, delivery: null, sightings: sightings.map((each) => each.finding) };
		const old = SharedRecord.parse({ ...planted.toJSON(), payload } as never, reviewPayloads);
		expect(await why(await byRecord(old, met()), old)).toEqual(["its round is not in the store"]);
		const other = { ...(await byRecord(planted, met())), key: "0123456789abcdef" };
		expect(await why(other, planted)).toEqual(["it is a report of another finding"]);
		expect(await why(await byRecord(planted, met("Not this")), planted)).toEqual(["its round is not in the store"]);
		const [static_] = await round([await check("static.biome", [finding({ check: "static.biome" })])]);
		expect(await why(await byRecord(static_!, finding({ check: "static.biome" })), static_!)).toEqual([
			"its round is not in the store",
		]);
	});
});

describe("a round a dismissal names that the store holds in part", slow, () => {
	it.each([
		["the round", 0],
		["the round, by the key it gives,", 1],
	] as const)("answers nothing while a record %s names is missing", async (_, which) => {
		const gone = "0".repeat(64);
		const f = finding();
		const made = await run([f]);
		const cs = await change();
		const records = ReviewRecords.of(cs.id, cs.revision);
		const whole = records.round([made], undefined, [], which === 0 ? [gone] : []);
		const { read, ...manifest } = whole.manifest()!;
		const partial =
			which !== 1
				? whole
				: SharedRecord.parse(
						{ ...whole.toJSON(), payload: { ...manifest, read: [{ ...read[0]!, key: gone }] } } as never,
						reviewPayloads,
					);
		const S = await sighted(f);
		const d = (await dismiss(S, f))!;
		const via: Naming = {
			...d,
			payload: {
				...d.payload,
				sightings: [{ round: partial.id, record: made.id, finding: canonicalHash(f) }],
			},
		};
		// Only the store holds that round, so the answer itself lacks nothing.
		const out = await decide(S, { naming: [via], store: [made, partial] });
		expect([out.status, out.answer.missing]).toEqual(["failure", []]);
		expect(out.unanswered[0]!.reasons).toEqual(["its round names a record the store does not hold"]);
	});
});

describe("what a second attack found in the built reader", slow, () => {
	const quiet = async (shown = ["a.ts", "b.ts"]) => round([await run([], { shown })]);
	const renamed = async (to: string) => {
		gitIn(repo, "mv", "a.ts", to);
		commit(repo, { [to]: thirty("a", { ...base, 20: "a twenty" }) });
	};
	// Enough of the file changed that git no longer pairs it with the one it was renamed from.
	const rewritten = () =>
		thirty("a", {
			...base,
			...Object.fromEntries(Array.from({ length: 22 }, (_, i) => [i + 9, `wholly other text ${i * 7919}`])),
		});
	it("reads a file the code came back to under a name nothing else mentions, and answers nothing there", async () => {
		gitIn(repo, "checkout", "--quiet", "main");
		commit(repo, { "old.ts": thirty("moved") });
		gitIn(repo, "checkout", "--quiet", "feature");
		gitIn(repo, "merge", "--quiet", "--no-edit", "main");
		gitIn(repo, "mv", "old.ts", "new.ts");
		commit(repo, { "new.ts": thirty("moved") });
		const met = finding({ rule: "melian/injection-attempt", file: "new.ts" });
		const shown = { shown: ["a.ts", "b.ts"] };
		const S = await round([await run([met], shown)]);
		commit(repo, {}, ["new.ts"]);
		const quiet = await round([await run([], { shown: ["a.ts", "b.ts", "old.ts"] })]);
		const d = (await dismiss([...S, ...quiet], met))!;
		expect(await status([...S, ...quiet], { naming: [d] })).toBe("success");
		// The file is back as the base has it, so the change does not name it.
		commit(repo, { "old.ts": thirty("moved") });
		expect(await status([...S, ...quiet, ...(await round([await run([], shown)]))], { naming: [d] })).toBe(
			"not-reviewed",
		);
	});
	it("holds a dismissal to the file the code went to, and lapses once that file changes", async () => {
		const S = await sighted();
		const moved = (more: Record<number, string> = {}) =>
			commit(repo, { "a.ts": thirty("a"), "b.ts": `${thirty("b", { 5: "b five", ...more })}a five\n` });
		moved();
		const read = await round([await run([], { shown: ["b.ts"] })]);
		const d = (await dismiss([...S, ...read], finding()))!;
		expect(await status([...S, ...read], { naming: [d] })).toBe("success");
		moved({ 20: "b twenty" });
		const again = await round([await run([], { shown: ["b.ts"] })]);
		expect(await status([...S, ...read, ...again], { naming: [d] })).toBe("not-reviewed");
	});
	it("lapses once the code is edited where it went, though a file nobody touched holds the same line", async () => {
		const S = await sighted();
		const moved = (line: string) =>
			commit(repo, {
				"a.ts": thirty("a"),
				"b.ts": `${thirty("b", { 5: "b five" })}${line}\n`,
				"c.ts": `${thirty("c")}// a five\n`,
			});
		moved("a five");
		const shown = { shown: ["b.ts", "c.ts"] };
		const read = await round([await run([], shown)]);
		const d = (await dismiss([...S, ...read], finding()))!;
		expect(await status([...S, ...read], { naming: [d] })).toBe("success");
		moved("still five");
		expect(await status([...S, ...read, ...(await round([await run([], shown)]))], { naming: [d] })).toBe(
			"not-reviewed",
		);
	});
	describe("where git does not say where the code went", () => {
		// The code goes to `c.ts` beside a change to `b.ts`, a person dismisses the finding there, and `then` follows.
		const after = async (then: () => void, shown: string[]) => {
			const S = await sighted();
			commit(repo, {
				"a.ts": thirty("a"),
				"c.ts": `${thirty("c")}a five\n`,
				"src/guard.ts": thirty("g", { 5: "g five" }),
			});
			const read = await round([await run([], { shown: ["b.ts", "c.ts", "src/guard.ts"] })]);
			const d = (await dismiss([...S, ...read], finding()))!;
			expect(await status([...S, ...read], { naming: [d] })).toBe("success");
			then();
			const again = await round([await run([], { shown })]);
			return status([...S, ...read, ...again], { naming: [d] });
		};
		it("holds a dismissal through a merge that leaves the changed files as they were", async () => {
			const merged = () => {
				gitIn(repo, "checkout", "--quiet", "main");
				commit(repo, { "lib/x.ts": thirty("other") });
				gitIn(repo, "checkout", "--quiet", "feature");
				gitIn(repo, "merge", "--quiet", "--no-edit", "main");
			};
			expect(await after(merged, ["b.ts", "c.ts", "src/guard.ts"])).toBe("success");
		});
		it.each<[string, Record<string, string>, string[]]>([
			["changes again", { "b.ts": thirty("b", { 5: "b other" }) }, ["b.ts", "c.ts", "src/guard.ts"]],
			["is put back, and leaves the change", { "b.ts": thirty("b") }, ["c.ts", "src/guard.ts"]],
			["is put back, whichever it is", { "src/guard.ts": thirty("g") }, ["b.ts", "c.ts"]],
		])("lapses once a file beside the code %s", async (_, files, shown) => {
			expect(await after(() => commit(repo, files), shown)).toBe("not-reviewed");
		});
		it("gives git what time is left to list the files a dismissal was made on", async () => {
			const S = await sighted();
			const d = (await dismiss(S, finding()))!;
			const set = RecordSet.of([...S, recordOf(d)], { counts: everyRecordCounts, payloads: reviewPayloads });
			const given = async (late: number) => {
				vi.mocked(core.git).mockClear();
				const times = [0];
				await PresentChange.read(await change(), set, { clock: () => times.shift() ?? late });
				const calls = vi.mocked(core.git).mock.calls.filter(([, args]) => args.includes("diff-tree"));
				return calls.map(([, , options]) => options?.deadlineMs);
			};
			expect([await given(0), await given(59_000), await given(61_000)]).toEqual([[60_000], [1_000], [1]]);
		});
		it("lapses once the change gains a file", async () => {
			expect(await after(() => commit(repo, { "new.ts": "n\n" }), ["b.ts", "c.ts", "src/guard.ts", "new.ts"])).toBe(
				"not-reviewed",
			);
		});
	});
	it("closes nothing after an edit to any changed file, where no time was left to say where the report's file went", async () => {
		const S = await sighted();
		edit({ 20: "a twenty" });
		const quiet = await round([await run([])]);
		const d = (await dismiss([...S, ...quiet], finding()))!;
		commit(repo, { "b.ts": thirty("b", { 9: "b nine" }) });
		const all = [...S, ...quiet, ...(await round([await run([])]))];
		// The clock is looked at as the read begins and once for each head a record names, then for where the report's file went.
		const next = 1 + new Set(all.map(({ revision }) => Revision.parseKey(revision!)!.head)).size;
		const spent = async (at: number) => {
			let look = 0;
			return status(all, { naming: [d], clock: () => (look++ === at ? 61_000 : 0) });
		};
		expect([await spent(next), await spent(-1)]).toEqual(["not-reviewed", "success"]);
	});
	it("follows a rename once for every report dismissed between the same two heads, so a slow second look loses nothing", async () => {
		const [one, two] = [finding(), finding({ rule: "null-dereference" })];
		const S = [...(await sighted(one)), ...(await sighted(two))];
		edit({ 20: "a twenty" });
		const quiet = await round([await run([])]);
		const made = [(await dismiss([...S, ...quiet], one))!, (await dismiss([...S, ...quiet], two))!].map(recordOf);
		edit({ 20: "a twenty again" });
		const looks = async (...naming: SharedRecord[]) => {
			let count = 0;
			const set = RecordSet.of([...S, ...quiet, ...naming], { counts: everyRecordCounts, payloads: reviewPayloads });
			await PresentChange.read(await change(), set, { clock: () => count++ });
			return count;
		};
		expect(await looks(...made)).toBe(await looks(made[0]!));
	});
	it("R5 rename, dismiss, then the renamed file rewritten so git no longer pairs them: owed again", async () => {
		const S = await sighted();
		await renamed("c.ts");
		const T = [...S, ...(await quiet(["b.ts", "c.ts"]))];
		const d = (await dismiss(T, finding()))!;
		expect(await status(T, { naming: [d] })).toBe("success");
		commit(repo, { "c.ts": rewritten() });
		const U = [...T, ...(await quiet(["a.ts", "b.ts", "c.ts"]))];
		const without = await decide(U);
		expect(without.status, "with no dismissal").toBe("not-reviewed");
		const out = await decide(U, { naming: [d] });
		expect([out.status, out.owed]).not.toEqual(["success", []]);
	});
	it("R5b the same, its lens gone from the policy", async () => {
		const f = finding({ lens: "contracts" });
		const S = await sighted(f, "confirmed", { lens: "contracts" });
		await renamed("c.ts");
		const T = [...S, ...(await quiet(["b.ts", "c.ts"]))];
		const d = (await dismiss(T, f))!;
		commit(repo, { "c.ts": rewritten() });
		const U = [...T, ...(await quiet(["a.ts", "b.ts", "c.ts"]))];
		expect(await status(U)).toBe("not-reviewed");
		expect(await status(U, { naming: [d] })).toBe("not-reviewed");
	});
	it("R4b rename, dismiss, then the code moved from the renamed file into one main already had, and edited: owed again", async () => {
		const S = await sighted();
		await renamed("c.ts");
		const T = [...S, ...(await quiet(["b.ts", "c.ts"]))];
		const d = (await dismiss(T, finding()))!;
		commit(repo, { "src/guard.ts": thirty("g") + thirty("a", { 5: "a five", 6: "broken" }) }, ["c.ts"]);
		const U = [...T, ...(await quiet(["a.ts", "b.ts", "src/guard.ts"]))];
		expect(await status(U)).toBe("not-reviewed");
		expect(await status(U, { naming: [d] })).toBe("not-reviewed");
	});
	it("R6b rename and copy, dismissed, then one of the two rewritten so git follows the other alone: owed again", async () => {
		const S = await sighted();
		gitIn(repo, "mv", "a.ts", "c.ts");
		commit(repo, { "c.ts": thirty("a", { ...base, 20: "x" }), "d.ts": thirty("a", { ...base, 21: "y" }) });
		const shown = ["b.ts", "c.ts", "d.ts"];
		const T = [...S, ...(await quiet(shown))];
		const d = (await dismiss(T, finding()))!;
		commit(repo, { "c.ts": rewritten() });
		const U = [...T, ...(await quiet(shown))];
		expect(await status(U)).toBe("not-reviewed");
		expect(await status(U, { naming: [d] })).toBe("not-reviewed");
	});
	it("R21 dismissed fallen, then the code copied to a file nobody had seen: owed again", async () => {
		const S = await sighted();
		edit({ 20: "a twenty" });
		const T = [...S, ...(await quiet())];
		const d = (await dismiss(T, finding()))!;
		expect(await status(T, { naming: [d] })).toBe("success");
		commit(repo, { "copy.ts": thirty("a", { ...base, 20: "a twenty" }) });
		const read = await quiet(["a.ts", "b.ts", "copy.ts"]);
		expect(await status([...T, ...read], { naming: [d] })).toBe("not-reviewed");
	});
	it("dismissed fallen, then another changed file edited: still dismissed, since nothing it rests on moved", async () => {
		const S = await sighted();
		edit({ 20: "a twenty" });
		commit(repo, { "z.ts": "z\n" });
		const T = [...S, ...(await quiet(["a.ts", "b.ts", "z.ts"]))];
		const d = (await dismiss(T, finding()))!;
		commit(repo, { "z.ts": "z again\n" });
		const read = await quiet(["z.ts"]);
		expect(await status([...T, ...read])).toBe("not-reviewed");
		expect(await status([...T, ...read], { naming: [d] })).toBe("success");
	});
	it("a mitigating script keeps the dismissal, and one of two that changed ends it", async () => {
		gitIn(repo, "update-index", "--chmod=+x", "src/guard.ts");
		gitIn(repo, "commit", "--quiet", "-m", "script");
		gitIn(repo, "checkout", "--quiet", "--", "src/guard.ts");
		const S = await sighted(finding(), "confirmed", { shown: ["a.ts", "b.ts", "src/guard.ts"] });
		const d = (await dismiss(S, finding(), { mitigatedBy: ["lib/x.ts", "src/guard.ts"] }))!;
		expect(await status(S, { naming: [d] })).toBe("success");
		commit(repo, { "lib/x.ts": thirty("x", { 30: "x thirty" }) });
		const read = await quiet(["a.ts", "b.ts", "lib/x.ts", "src/guard.ts"]);
		expect(await status([...S, ...read], { naming: [d] })).toBe("failure");
	});
	it.each([
		["git that cannot start", new ChangesetError("gitUnavailable", "no git"), false],
		["a fault that is not git's", new TypeError("broken"), false],
		["a revision git does not hold", new ChangesetError("gitFailed", "bad object"), true],
	])("reading a dismissal's revision, %s", async (_, error, reads) => {
		const S = await sighted();
		const d = (await dismiss(S, finding()))!;
		const ofPaths = TreePairs.ofPaths.bind(TreePairs);
		vi.spyOn(TreePairs, "ofPaths").mockImplementation((...args) =>
			(new Error().stack ?? "").includes("entriesAt") ? Promise.reject(error) : ofPaths(...args),
		);
		try {
			const read = status(S, { naming: [d] });
			if (reads) expect(await read).toBe("failure");
			else await expect(read).rejects.toBe(error);
		} finally {
			vi.restoreAllMocks();
		}
	});
	it("R16 a submodule named as mitigating is no file", async () => {
		gitIn(repo, "update-index", "--add", "--cacheinfo", `160000,${head()},vendor`);
		gitIn(repo, "commit", "--quiet", "-m", "sub");
		const S = await sighted(finding(), "confirmed", { shown: ["a.ts", "b.ts", "vendor"] });
		await expect(dismiss(S, finding(), { mitigatedBy: ["vendor"] })).rejects.toMatchObject({ code: "noSuchFile" });
		const d = byHand((await dismiss(S, finding(), { mitigatedBy: ["src/guard.ts"] }))!, "vendor");
		expect(await status(S, { naming: [d] })).toBe("failure");
	});
	it("R17 a mitigating symlink whose target loses the guard ends the dismissal", async () => {
		symlinkSync("src/guard.ts", join(repo, "g.ts"));
		commit(repo, {});
		const shown = ["a.ts", "b.ts", "g.ts"];
		const S = await sighted(finding(), "confirmed", { shown });
		await expect(dismiss(S, finding(), { mitigatedBy: ["g.ts"] })).rejects.toMatchObject({ code: "noSuchFile" });
		const d = byHand((await dismiss(S, finding(), { mitigatedBy: ["src/guard.ts"] }))!, "g.ts");
		commit(repo, { "src/guard.ts": "gone\n" });
		expect(await status([...S, ...(await quiet(["src/guard.ts"]))], { naming: [d] })).toBe("failure");
	});
	it.each(["../x", "/etc/passwd", "a\0b"])(
		"R19 a hand-built mitigatedBy of %j does not stop the whole read",
		async (path) => {
			const S = await sighted();
			const d = (await dismiss(S, finding(), { mitigatedBy: ["src/guard.ts"] }))!;
			expect(await status(S, { naming: [byHand(d, path)] })).toBe("failure");
		},
	);
});

// The maintainer's ruling "942 louder asks again".
describe("a report that asks for more than the ones a dismissal names", slow, () => {
	const minor = () => finding({ severity: "P3" });
	const worse = () => finding({ severity: "P0", why: "It loses data" });
	const answered = async (first: ReturnType<typeof finding>[], later: ReturnType<typeof finding>) => {
		const S = (await Promise.all(first.map((f) => sighted(f)))).flat();
		const d = (await dismiss(S, first[0]!))!;
		expect(await status(S, { naming: [d] })).toBe("success");
		const all = [...S, ...(await sighted(later))];
		const [there, back] = [await decide(all, { naming: [d] }), await decide([...all].reverse(), { naming: [d] })];
		expect(back.status).toBe(there.status);
		return { d, all, status: there.status, states: [...new Set(there.counted.map(({ state }) => state))] };
	};

	it("is live, on the very lines the person read", async () => {
		expect((await answered([minor()], worse())).status).toBe("failure");
	});

	it("is live after an edit elsewhere made the dismissed report fall", async () => {
		const S = await sighted(minor());
		const d = (await dismiss(S, minor()))!;
		edit({ 20: "a twenty" });
		expect(await status([...S, ...(await sighted(worse()))], { naming: [d] })).toBe("failure");
	});

	it("is live in a round with no basis", async () => {
		const source = minor().properties.source as { check: string; version: string };
		const S = await fullRound([await run([minor()])], [source]);
		const d = (await dismiss(S, minor()))!;
		const N = await fullRound([await run([worse()])], [source]);
		expect(await noBasis([...S, ...N], S.at(-1)!.id, [d])).toBe(true);
		expect(await noBasis([...S, ...N], N.at(-1)!.id, [d])).toBe(false);
	});

	it("is closed once a person dismisses it too", async () => {
		const { d, all } = await answered([minor()], worse());
		const again = (await dismiss(all, worse(), {}, { naming: [d] }))!;
		expect(await status(all, { naming: [d, again] })).toBe("success");
	});

	it("is not one as severe as the worst it names, or milder", async () => {
		const middling = () => finding({ severity: "P1", why: "Middling" });
		const again = finding({ severity: "P1", why: "Again" });
		expect((await answered([minor(), middling()], again)).states).toEqual(["dismissed"]);
		expect((await answered([finding({ severity: "P1" })], minor())).states).toEqual(["dismissed"]);
	});

	it("is measured against the report whose lines it is on, and no other the dismissal names", async () => {
		const elsewhere = finding({ severity: "P0", at: 20 });
		expect((await answered([minor(), elsewhere], worse())).status).toBe("failure");
		expect((await answered([minor(), elsewhere], finding({ severity: "P0", at: 20, why: "Again" }))).states).toEqual([
			"dismissed",
		]);
	});

	it("is measured against no report that had fallen when the dismissal was made", async () => {
		const fell = finding({ severity: "P0", cites: [["lib/x.ts", 20, 20]] });
		const first = await sighted(fell);
		commit(repo, { "lib/x.ts": thirty("x", { 20: "x fixed" }) });
		const shown = { shown: ["a.ts", "b.ts", "lib/x.ts"] };
		const S = [...first, ...(await sighted(minor(), "confirmed", shown))];
		const d = (await dismiss(S, minor()))!;
		expect(named(d)).toBe(2);
		expect(await status([...S, ...(await sighted(worse(), "confirmed", shown))], { naming: [d] })).toBe("failure");
	});

	it("is answered all the same where it is planted text, which no severity ranks", async () => {
		const met = (severity: "P0" | "P1") => finding({ rule: "melian/injection-attempt", severity });
		const S = await sighted(met("P1"));
		const d = (await dismiss(S, met("P1")))!;
		// The person answered before this review reported it, and was cut off.
		const cutOff = await run([met("P0")]);
		expect(await status([...S, cutOff], { naming: [d] })).toBe("success");
	});

	it("asks again where planted text and a finding of another rule are merged, whichever speaks", async () => {
		const met = (severity: "P0" | "P1") =>
			finding({ rule: "melian/injection-attempt", severity, cites: [["a.ts", 5, 5]] });
		const merged = (own: ReturnType<typeof finding>, other: ReturnType<typeof finding>) => {
			const [speaker, claim] = [Finding.from(own), Finding.from(other)];
			const properties = { ...own.properties, ...speaker.mergeClaims([speaker, claim]) };
			return Finding.from({ ...own, properties }).toJSON();
		};
		expect((await answered([minor()], merged(worse(), met("P1")))).status).toBe("not-reviewed");
		expect((await answered([met("P1")], merged(met("P0"), worse()))).status).toBe("not-reviewed");
		expect((await answered([met("P1")], merged(met("P0"), met("P1")))).status).toBe("success");
	});
});
