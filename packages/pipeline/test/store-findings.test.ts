// What `melian dismiss --records` writes, from a store's records alone, on real git repositories.
import { mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import {
	canonicalHash,
	type DismissalPayloadV3,
	injectionAttemptRuleId,
	type LensPayload,
	type RecordEnvelope,
	Revision,
	reviewPayloads,
	SharedRecord,
	type StoredFinding,
} from "@melian-agent/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	change,
	check,
	close,
	decide,
	dismissAll,
	finding,
	fullRound,
	open,
	round,
	run,
	thirty,
	verify,
} from "./fixtures/naming-dismissals.ts";
import { commit, gitIn } from "./fixtures/repo.ts";

let repo: string;
beforeEach(async () => {
	repo = await open();
});
afterEach(close);
const slow = { timeout: 60_000 };
const both = { applies: () => ["correctness", "contracts"] };
const sighted = async (
	of: readonly StoredFinding[],
	lens = "correctness",
	verdict: "confirmed" | "refuted" = "confirmed",
) => {
	const made = await run(of, { lens });
	return round([
		made,
		await verify(
			[made],
			of.map((each) => ({ of: each, verdict })),
		),
	]);
};
const answers = (record: SharedRecord) =>
	(record.payload as unknown as DismissalPayloadV3).sightings.map((each) => each.record);
const lensOf = (records: readonly SharedRecord[]) => records.find(({ kind }) => kind === "lens")!.id;
const idOf = (f: StoredFinding) => f.properties.id;
const second = () => finding({ lens: "contracts", rule: "broken-contract", severity: "P2" });
const planted = (severity: "P1" | "P3" = "P1") =>
	finding({ lens: "contracts", rule: injectionAttemptRuleId, severity });

describe("which findings one dismissal answers", slow, () => {
	it("answers a finding another lens reported on the same code, in a record of its own", async () => {
		const S = [...(await sighted([finding()])), ...(await sighted([second()], "contracts"))];
		const { findings, records } = await dismissAll(S, idOf(finding()), {}, both);
		expect(findings.toSorted()).toEqual([idOf(finding()), idOf(second())].sort());
		expect(records.map(({ key }) => key).toSorted()).toEqual(findings.toSorted());
		expect((await decide([...S, ...records], both)).status).toBe("success");
	});
	it("answers the one report alone with only", async () => {
		const S = [...(await sighted([finding()])), ...(await sighted([second()], "contracts"))];
		const { findings, live } = await dismissAll(S, idOf(finding()), { only: true }, both);
		expect([findings, live]).toEqual([[idOf(finding())], [idOf(second())]]);
	});
	it("answers what stands of a finding whose own report a verifier refuted, by the ID a reader shows it by", async () => {
		const [f, g] = [finding(), second()];
		const runs = [await run([f]), await run([g], { lens: "contracts" })];
		const S = await round([
			...runs,
			await verify(runs, [
				{ of: f, verdict: "refuted" },
				{ of: g, verdict: "confirmed" },
			]),
		]);
		const { findings, finding: named, live, records } = await dismissAll(S, idOf(f), {}, both);
		expect([findings, named.id, live]).toEqual([[idOf(g)], idOf(g), []]);
		expect((await decide([...S, ...records], both)).status).toBe("success");
		await expect(dismissAll(S, idOf(f), { only: true }, both)).rejects.toMatchObject({ code: "refutedFinding" });
	});
	it("writes the finding named last, so the same command finishes a write that stopped", async () => {
		const S = [...(await sighted([finding()])), ...(await sighted([second()], "contracts"))];
		const { records } = await dismissAll(S, idOf(finding()), {}, both);
		expect(records.map(({ key }) => key)).toEqual([idOf(second()), idOf(finding())]);
		const again = await dismissAll([...S, records[0]!], idOf(finding()), {}, both);
		expect(again.records.map(({ key }) => key)).toEqual([idOf(finding())]);
		expect((await decide([...S, records[0]!, ...again.records], both)).status).toBe("success");
	});
	it("answers a merged report alone by its own ID", async () => {
		const S = [...(await sighted([finding()])), ...(await sighted([second()], "contracts"))];
		const { defect } = await dismissAll(S, idOf(finding()), {}, both);
		const [member] = defect.members;
		const { findings } = await dismissAll(S, member!.id, {}, both);
		expect(findings).toEqual([member!.id]);
	});
	it("leaves a report of planted text waiting when an ordinary finding on its lines is dismissed", async () => {
		const S = [...(await sighted([finding()])), ...(await sighted([planted("P3")], "contracts"))];
		const { findings } = await dismissAll(S, idOf(finding()), {}, both);
		expect(findings).toEqual([idOf(finding())]);
	});
	it("leaves an ordinary finding waiting when a report of planted text on its lines is dismissed", async () => {
		const mild = finding({ severity: "P3" });
		const S = [...(await sighted([mild])), ...(await sighted([planted()], "contracts"))];
		const { findings } = await dismissAll(S, idOf(planted()), {}, both);
		expect(findings).toEqual([idOf(planted())]);
	});
});

describe("which reports a record names", slow, () => {
	it("names each run's report of the finding, and not one a verifier refuted", async () => {
		const f = finding();
		const [first, again] = [await sighted([f]), await sighted([finding({ why: "Again" })])];
		const refuted = await sighted([finding({ why: "Wrong" })], "correctness", "refuted");
		const { records } = await dismissAll([...first, ...again, ...refuted], idOf(f));
		expect(records).toHaveLength(1);
		expect(answers(records[0]!).toSorted()).toEqual([lensOf(first), lensOf(again)].sort());
	});
	it("names a static check's report at this revision, and none from an earlier one", async () => {
		const f = finding({ check: "static.biome", rule: "biome/lint" });
		const producers = [{ check: "static.biome", version: "1.0.0" }];
		const old = await fullRound([await check("static.biome", [f])], producers);
		commit(repo, { "b.ts": thirty("b", { 5: "b five", 9: "b nine" }) });
		await expect(dismissAll(old, idOf(f))).rejects.toMatchObject({ code: "unknownFinding" });
		const now = await fullRound([await check("static.biome", [f])], producers);
		const { records } = await dismissAll([...old, ...now], idOf(f));
		expect(answers(records[0]!)).toEqual([now.find(({ kind }) => kind === "check")!.id]);
	});
	it("names a report whose code changed since", async () => {
		const S = await sighted([finding()]);
		commit(repo, { "a.ts": thirty("a", { 5: "a five", 20: "a twenty" }) });
		const quiet = await round([await run([])]);
		expect((await decide([...S, ...quiet])).status).toBe("not-reviewed");
		const { records } = await dismissAll([...S, ...quiet], idOf(finding()));
		expect((await decide([...S, ...quiet, ...records])).status).toBe("success");
	});
	it("names no report of a run no round holds", async () => {
		await expect(dismissAll([await run([finding()])], idOf(finding()))).rejects.toMatchObject({
			code: "unknownFinding",
		});
		const biome = finding({ check: "static.biome", rule: "biome/lint" });
		await expect(dismissAll([await check("static.biome", [biome])], idOf(biome))).rejects.toMatchObject({
			code: "unknownFinding",
		});
	});
	it("refuses a report only a lens record too old to state its entries holds", async () => {
		const f = finding();
		const { payload, ...fields } = (await run([f])).toJSON();
		const { sightings, checked: _, ...old } = payload as unknown as LensPayload & { checked?: unknown };
		const version3 = {
			...fields,
			payload: { ...old, v: 3, delivery: null, sightings: sightings.map((each) => each.finding) },
		};
		const lens = SharedRecord.parse(version3 as unknown as RecordEnvelope, reviewPayloads);
		const { check: name, version } = f.properties.source;
		const S = await fullRound([lens], [{ check: name, version: version! }]);
		await expect(dismissAll(S, idOf(f))).rejects.toMatchObject({ code: "unknownFinding" });
	});
	it("names the reports of the finding alone, and replaces no dismissal of another", async () => {
		const [f, other] = [finding(), finding({ file: "b.ts", snippet: "b five" })];
		const S = await round([await run([f, other])]);
		const { records: first } = await dismissAll(S, idOf(other));
		const { records: made, finding: named } = await dismissAll([...S, ...first], idOf(f));
		const { sightings } = made[0]!.payload as unknown as DismissalPayloadV3;
		expect(sightings).toEqual([{ round: S.at(-1)!.id, record: S[0]!.id, finding: canonicalHash(f) }]);
		expect([made[0]!.supersedes, named.id]).toEqual([[], idOf(f)]);
		expect((await dismissAll(S, idOf(other))).finding.id).toBe(idOf(other));
	});
	it("names them by round, then record", async () => {
		const [one, two] = [
			await round(await Promise.all([1, 2, 3, 4].map((n) => run([finding({ why: `One ${n}` })])))),
			await round(await Promise.all([1, 2, 3, 4].map((n) => run([finding({ why: `Two ${n}` })])))),
		];
		const { records } = await dismissAll([...one, ...two], idOf(finding()));
		const lines = (records[0]!.payload as unknown as DismissalPayloadV3).sightings.map(
			(each) => `${each.round} ${each.record}`,
		);
		expect(lines).toHaveLength(8);
		expect(lines).toEqual(lines.toSorted());
	});
});

describe("saying it again", slow, () => {
	it("writes nothing for the same words later, and one record that replaces the first for others", async () => {
		const S = await sighted([finding()]);
		const { records: first } = await dismissAll(S, idOf(finding()));
		const later = { at: "2026-12-26T00:00:00.000Z" };
		const repeated = await dismissAll([...S, ...first], idOf(finding()), later);
		expect(repeated.records).toEqual([]);
		expect(repeated.findings).toEqual([idOf(finding())]);
		const other = { ...later, reason: "Other." };
		const { records: next, replaced } = await dismissAll([...S, ...first], idOf(finding()), other);
		expect(next.map((each) => each.supersedes)).toEqual([[first[0]!.id]]);
		expect([repeated.replaced, replaced.map(({ record }) => record.id)]).toEqual([[], [first[0]!.id]]);
		const { answer } = await decide([...S, ...first, ...next]);
		expect(answer.findings[0]!.dismissed).toEqual([next[0]!.id]);
	});
	it("still names a report the first one named and the answer no longer shows, so it replaces it", async () => {
		const S = await sighted([planted()], "contracts");
		commit(repo, { "a.ts": thirty("a", { 5: "a five", 20: "a twenty" }) });
		const quiet = [...(await round([await run([])])), ...(await round([await run([], { lens: "contracts" })]))];
		const { records: first } = await dismissAll([...S, ...quiet], idOf(planted()), {}, both);
		const { records: next } = await dismissAll(
			[...S, ...quiet, ...first],
			idOf(planted()),
			{ reason: "Other." },
			both,
		);
		expect(answers(next[0]!)).toEqual(answers(first[0]!));
		expect(next[0]!.supersedes).toEqual([first[0]!.id]);
	});
	it("names the reports in one order, whatever order the records arrive in", async () => {
		const S = [...(await sighted([finding()])), ...(await sighted([finding({ why: "Again" })]))];
		const [one, other] = [await dismissAll(S, idOf(finding())), await dismissAll(S.toReversed(), idOf(finding()))];
		expect(one.records.map(({ id }) => id)).toEqual(other.records.map(({ id }) => id));
	});
	it("replaces another person's dismissal that stands beside the same words", async () => {
		const S = await sighted([finding()]);
		const [{ records: ana }, { records: ben }] = [
			await dismissAll(S, idOf(finding()), { by: "Ana" }),
			await dismissAll(S, idOf(finding()), { by: "Ben" }),
		];
		const { records } = await dismissAll([...S, ...ana, ...ben], idOf(finding()), { by: "Ana" });
		expect(records.map((each) => each.supersedes)).toEqual([[ana[0]!.id, ben[0]!.id].sort()]);
		expect((await dismissAll([...S, ...ana, ...ben, ...records], idOf(finding()), { by: "Ana" })).records).toEqual(
			[],
		);
	});
	it("orders the reports one round holds by their record, and those one record holds by their own hash", async () => {
		const said = ["One", "Two", "Three", "Four"].map((why) => finding({ why }));
		const runs = [await run(said), await run(said.toReversed()), await run([finding()])];
		const S = await round([...runs, await verify(runs, [{ of: finding() }])]);
		const { records } = await dismissAll(S, idOf(finding()));
		const named = (records[0]!.payload as unknown as DismissalPayloadV3).sightings;
		expect(named).toHaveLength(9);
		expect(named).toEqual(
			named.toSorted((a, b) =>
				`${a.round} ${a.record} ${a.finding}` < `${b.round} ${b.record} ${b.finding}` ? -1 : 1,
			),
		);
	});
});

describe("a false alarm someone called real", slow, () => {
	const other = { reason: "Other.", at: "2026-12-26T00:00:00.000Z" };
	const waits = async (records: readonly SharedRecord[]) => (await decide(records, both)).answer.planted.length;
	it("takes back the other kind after a push, so the text no longer waits", async () => {
		const S = await sighted([planted()], "contracts");
		const { records: real } = await dismissAll(S, idOf(planted()), { kind: "wont-fix" }, both);
		commit(repo, { "b.ts": thirty("b", { 5: "b five", 9: "b nine" }) });
		expect(await waits([...S, ...real])).toBe(1);
		const { records: alarm, replaced } = await dismissAll([...S, ...real], idOf(planted()), other, both);
		expect(alarm.map((each) => each.supersedes)).toEqual([[real[0]!.id]]);
		expect(replaced.map(({ record }) => record.id)).toEqual([real[0]!.id]);
		expect(await waits([...S, ...real, ...alarm])).toBe(0);
		expect((await dismissAll([...S, ...real, ...alarm], idOf(planted()), other, both)).records).toEqual([]);
	});
	it("replaces those of this revision and an earlier one in one list, in ID order", async () => {
		const S = await sighted([planted()], "contracts");
		const said = (reason: string) => dismissAll(S, idOf(planted()), { kind: "wont-fix", reason }, both);
		const older = await Promise.all(["1", "2", "3", "4"].map(said));
		commit(repo, { "b.ts": thirty("b", { 5: "b five", 9: "b nine" }) });
		const newer = await Promise.all(["5", "6", "7", "8"].map(said));
		const real = [...older, ...newer].flatMap(({ records }) => records);
		const { records } = await dismissAll([...S, ...real], idOf(planted()), other, both);
		expect(records[0]!.supersedes).toEqual(real.map(({ id }) => id).sort());
	});
	it("writes the same words again once another person has called it real beside them", async () => {
		const S = await sighted([planted()], "contracts");
		const [{ records: alarm }, { records: real }] = [
			await dismissAll(S, idOf(planted()), {}, both),
			await dismissAll(S, idOf(planted()), { kind: "wont-fix" }, both),
		];
		expect(await waits([...S, ...alarm, ...real])).toBe(1);
		const { records: again } = await dismissAll([...S, ...alarm, ...real], idOf(planted()), {}, both);
		expect(again.map((each) => each.supersedes)).toEqual([[alarm[0]!.id, real[0]!.id].sort()]);
		expect(await waits([...S, ...alarm, ...real, ...again])).toBe(0);
	});
	it("takes back no false alarm of an earlier revision, and nothing when it says the text is real", async () => {
		const S = await sighted([planted()], "contracts");
		const { records: alarm } = await dismissAll(S, idOf(planted()), {}, both);
		commit(repo, { "b.ts": thirty("b", { 5: "b five", 9: "b nine" }) });
		const held = [...S, ...alarm];
		expect((await dismissAll(held, idOf(planted()), other, both)).records[0]!.supersedes).toEqual([]);
		const real = { ...other, kind: "wont-fix" };
		expect((await dismissAll(held, idOf(planted()), real, both)).records[0]!.supersedes).toEqual([]);
		const { records: first } = await dismissAll(S, idOf(planted()), { kind: "wont-fix" }, both);
		commit(repo, { "b.ts": thirty("b", { 5: "b five", 9: "b nine again" }) });
		expect((await dismissAll([...S, ...first], idOf(planted()), real, both)).records[0]!.supersedes).toEqual([]);
	});
});

describe("what it refuses", slow, () => {
	it("refuses a finding the store does not report", async () => {
		const S = await sighted([finding()]);
		await expect(dismissAll(S, "0123456789abcdef")).rejects.toMatchObject({
			code: "unknownFinding",
			message: "the store reports no finding 0123456789abcdef",
			finding: "0123456789abcdef",
			revision: Revision.key((await change()).revision),
		});
		const merged = [...(await sighted([finding()])), ...(await sighted([second()], "contracts"))];
		await expect(dismissAll(merged, "0123456789abcdef", {}, both)).rejects.toMatchObject({ code: "unknownFinding" });
	});
	it("refuses a finding every report of which a verifier refuted", async () => {
		const S = await sighted([finding()], "correctness", "refuted");
		await expect(dismissAll(S, idOf(finding()))).rejects.toMatchObject({ code: "refutedFinding" });
	});
	it("takes a finding the policy calls silent, which nobody refuted", async () => {
		const S = await sighted([finding()]);
		gitIn(repo, "checkout", "--quiet", "main");
		commit(repo, { "melian.yaml": "tiers: {}\nresolution:\n  P1: silent\n" });
		gitIn(repo, "checkout", "--quiet", "feature");
		expect((await dismissAll(S, idOf(finding()))).records).toHaveLength(1);
	});
	it("takes a refuted report of planted text, which a trust floor keeps for a person", async () => {
		const S = await sighted([planted()], "contracts", "refuted");
		expect((await dismissAll(S, idOf(planted()), {}, both)).records).toHaveLength(1);
	});
	it("takes a refuted report of a trust lens, which a trust floor keeps for a person", async () => {
		const kept = finding({ lens: "trust-boundary", rule: "missing-authorisation" });
		const S = await sighted([kept], "trust-boundary", "refuted");
		expect((await dismissAll(S, idOf(kept), {}, { applies: () => ["trust-boundary"] })).records).toHaveLength(1);
	});
	it("takes a mitigating file, executable or not, and refuses a missing one, a folder and a symlink", async () => {
		mkdirSync(join(repo, "bin"));
		symlinkSync("a.ts", join(repo, "link.ts"));
		commit(repo, { "bin/run": "run\n" });
		const S = await sighted([finding()]);
		const by = (path: string) => dismissAll(S, idOf(finding()), { mitigatedBy: ["b.ts", path] });
		expect((await by("lib/x.ts")).records[0]!.payload).toMatchObject({ mitigatedBy: ["b.ts", "lib/x.ts"] });
		expect((await by("a.ts")).records[0]!.payload).toMatchObject({ mitigatedBy: ["a.ts", "b.ts"] });
		for (const path of ["gone.ts", "lib", "link.ts"])
			await expect(by(path)).rejects.toMatchObject({
				code: "noSuchFile",
				message: `the head holds no regular file at ${path}, which the dismissal names`,
			});
	});
});
