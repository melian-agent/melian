// The maintainer's ruling of 2026-12-26, "889 reread keeps it", on real repositories: a dismissal made while a report stood
// closes it once an edit elsewhere made it fall, from when the same lens has read the finding's file with every edit in
// place. The cases are those that compared the rules he chose between.

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { reviewPayloads, SharedRecord } from "@melian-agent/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { close, decide, dismiss, finding, open, round, run, thirty, verify } from "./fixtures/naming-dismissals.ts";
import { commit, gitIn } from "./fixtures/repo.ts";

let repo: string;
beforeEach(async () => {
	repo = await open();
});
afterEach(close);
const slow = { timeout: 60_000 };
type Report = ReturnType<typeof finding>;
type Run = NonNullable<Parameters<typeof run>[1]>;
type Applies = (path: string) => readonly string[];
const edit = (more: Record<number, string>) => commit(repo, { "a.ts": thirty("a", { 5: "a five", ...more }) });
const elsewhere = () => edit({ 20: "a twenty" });
const both = () => ["correctness", "contracts"];
const silent = async (r: Run = {}) => round([await run([], r)]);
const sighted = async (f: Report, r: Run = {}, verdict: "confirmed" | "refuted" = "confirmed") => {
	const made = await run([f], r);
	return round([made, await verify([made], [{ of: f, verdict }])]);
};
// The same tree under a new commit, the one before it gone from the clone, as in a fresh clone on Actions.
const forcePush = () => {
	gitIn(repo, "commit", "--quiet", "--amend", "--allow-empty", "-m", "amended");
	gitIn(repo, "reflog", "expire", "--expire=now", "--expire-unreachable=now", "--all");
	gitIn(repo, "gc", "--quiet", "--prune=now");
};
const mergeMain = (change: () => unknown) => {
	gitIn(repo, "checkout", "--quiet", "main");
	change();
	gitIn(repo, "checkout", "--quiet", "feature");
	gitIn(repo, "merge", "--quiet", "--no-edit", "main");
};

type Case = {
	f?: Report;
	r?: Run;
	applies?: Applies;
	// The lenses after the push, where they differ.
	applied?: Applies;
	beside?: () => Promise<SharedRecord[]>;
	push: () => unknown;
	later?: () => Promise<SharedRecord[]>;
	mitigatedBy?: string[];
};
// The answer after `push` and what `later` read, `f` having been dismissed where it stood.
async function after({ f = finding(), r = {}, applies, applied = applies, beside, push, later, mitigatedBy }: Case) {
	const before = [...(await sighted(f, r)), ...((await beside?.()) ?? [])];
	const reading = (under: Applies | undefined) => (under === undefined ? {} : { applies: under });
	const made = (await dismiss(before, f, mitigatedBy === undefined ? {} : { mitigatedBy }, reading(applies)))!;
	expect((await decide(before, { ...reading(applies), naming: [made] })).status).toBe("success");
	push();
	const all = [...before, ...((await later?.()) ?? [])];
	const { status, owed } = await decide(all, { ...reading(applied), naming: [made] });
	return { status, owed };
}

describe("an edit elsewhere in the finding's own file", slow, () => {
	it("keeps the dismissal once the lens has read the file again and said nothing", async () => {
		expect(await after({ push: elsewhere, later: silent })).toEqual({ status: "success", owed: [] });
	});

	it("keeps the file owed until then, and by the lens that reported it", async () => {
		const beside = () => silent({ lens: "contracts" });
		const unread = await after({ applies: both, beside, push: elsewhere });
		expect(unread.status).toBe("not-reviewed");
		expect(unread.owed).toHaveLength(2);
	});

	it("is not answered by another lens's read", async () => {
		const read = () => silent({ lens: "contracts" });
		const { status, owed } = await after({ applies: both, beside: read, push: elsewhere, later: read });
		expect(status).toBe("not-reviewed");
		expect(owed).toHaveLength(1);
		expect(owed[0]).toContain("a.ts correctness: ");
	});

	it("holds when the file is back at what the lens read before it reported", async () => {
		const early = await silent();
		const first = gitIn(repo, "rev-parse", "HEAD");
		elsewhere();
		const push = () => gitIn(repo, "reset", "--quiet", "--hard", first);
		expect((await after({ beside: async () => early, push })).status).toBe("success");
	});

	it("waits for a read whose head the clone still holds", async () => {
		const before = await sighted(finding());
		const made = (await dismiss(before, finding()))!;
		elsewhere();
		const read = await silent();
		expect((await decide([...before, ...read], { naming: [made] })).status).toBe("success");
		// A force push: the same tree under a new commit, the read's own gone, as in a fresh clone on Actions.
		gitIn(repo, "commit", "--quiet", "--amend", "--allow-empty", "-m", "amended");
		gitIn(repo, "reflog", "expire", "--expire=now", "--expire-unreachable=now", "--all");
		gitIn(repo, "gc", "--quiet", "--prune=now");
		expect((await decide([...before, ...read], { naming: [made] })).status).toBe("not-reviewed");
		expect((await decide([...before, ...read, ...(await silent())], { naming: [made] })).status).toBe("success");
	});

	it.each([
		["a report from a probe", () => ({ r: { probe: true }, later: () => silent({ probe: true }) })],
		["an injection attempt", () => ({ f: finding({ rule: "melian/injection-attempt" }), later: silent })],
	] as const)("holds for %s", async (_, given) => {
		expect((await after({ push: elsewhere, ...given() })).status).toBe("success");
	});

	it("ends where the cited line, or one beside it, was edited", async () => {
		expect((await after({ push: () => edit({ 6: "a six" }), later: silent })).status).toBe("not-reviewed");
		expect((await after({ push: () => edit({ 5: "a five again" }), later: silent })).status).toBe("not-reviewed");
	});

	it("ends with a change to a file that handles it elsewhere", async () => {
		const push = () => {
			elsewhere();
			commit(repo, { "src/guard.ts": thirty("g", { 3: "g three" }) });
		};
		const later = () => silent({ shown: ["a.ts", "b.ts", "src/guard.ts"] });
		expect((await after({ mitigatedBy: ["src/guard.ts"], push, later })).status).toBe("not-reviewed");
	});
});

describe("an edit in another file the report cites", slow, () => {
	const cites = () => finding({ cites: [["lib/x.ts", 10, 10]] });
	const guard = () => commit(repo, { "lib/x.ts": thirty("x", { 20: "the guard is gone" }) });
	// lib/x.ts belongs to contracts alone, and a.ts to the lens that reported.
	const apart: Applies = (path) => (path === "lib/x.ts" ? ["contracts"] : ["correctness"]);
	const other = () => silent({ lens: "contracts", shown: ["lib/x.ts"] });
	const owed = ["a.ts correctness: changedFinding"];

	it("owes the finding's file until its lens has read that one again", async () => {
		const given = { f: cites(), applies: apart, push: guard };
		expect(await after({ ...given, later: other })).toEqual({ status: "not-reviewed", owed });
	});

	it("keeps the dismissal once it has", async () => {
		const later = async () => [...(await other()), ...(await silent({ shown: ["a.ts"] }))];
		expect((await after({ f: cites(), applies: apart, push: guard, later })).status).toBe("success");
	});

	it("owes it too where the lens read the cited file alone", async () => {
		const later = () => silent({ shown: ["lib/x.ts"] });
		expect(await after({ f: cites(), push: guard, later })).toEqual({ status: "not-reviewed", owed });
	});

	it("owes it where a merge of main made the edit, outside the change", async () => {
		const push = () => mergeMain(guard);
		expect(await after({ f: cites(), applies: apart, push })).toEqual({ status: "not-reviewed", owed });
	});

	it("owes it again after a second edit there", async () => {
		const push = guard;
		const later = async () => {
			const read = await silent({ shown: ["a.ts", "b.ts", "lib/x.ts"] });
			commit(repo, { "lib/x.ts": thirty("x", { 20: "gone again" }) });
			return [...read, ...(await silent({ shown: ["lib/x.ts"] }))];
		};
		expect(await after({ f: cites(), push, later })).toEqual({ status: "not-reviewed", owed });
	});

	it("ends where the cited file is gone", async () => {
		const later = () => silent({ shown: ["a.ts", "b.ts", "lib/x.ts"] });
		const push = () => commit(repo, {}, ["lib/x.ts"]);
		expect((await after({ f: cites(), push, later })).status).toBe("not-reviewed");
	});
});

describe("the lens reports again", slow, () => {
	it.each([
		["at other lines", () => finding({ at: 20, why: "The guard" }), "failure"],
		["under another ID", () => finding({ rule: "missing-guard", at: 20 }), "failure"],
		["on the lines the person read, more severely", () => finding({ severity: "P0", why: "No guard" }), "failure"],
		["on the lines the person read, as severely", () => finding({ why: "No guard" }), "success"],
		["on the lines the person read, more mildly", () => finding({ severity: "P3", why: "Milder" }), "not-reviewed"],
	])("%s", async (_, again, status) => {
		expect((await after({ push: elsewhere, later: () => sighted(again()) })).status).toBe(status);
	});

	it("at other lines, and is refuted", async () => {
		const later = () => sighted(finding({ at: 20, why: "Wrong" }), {}, "refuted");
		expect((await after({ push: elsewhere, later })).status).toBe("not-reviewed");
	});

	it("at other lines, and nobody has judged it", async () => {
		const later = async () => round([await run([finding({ at: 20, why: "The guard" })])]);
		expect((await after({ push: elsewhere, later })).status).toBe("not-reviewed");
	});
});

// Each case adds a silent run of the lens on the code the first run read, so only what that first run said can owe the file.
describe("a silent rerun on the code the lens already read", slow, () => {
	const milder = (o: Parameters<typeof finding>[0] = {}) => finding({ severity: "P3", why: "Milder", ...o });
	const quick = () => milder({ level: "quick" });
	const reported = async (f: Report, r: Run = {}) => round([await run([f], r)]);
	const inBothOrders = async (
		first: () => Promise<SharedRecord[]>,
		{ applies = () => ["correctness"], push }: { applies?: Applies; push?: () => unknown } = {},
	) => {
		const before = [...(await sighted(finding())), ...(await silent({ lens: "contracts" }))];
		const made = (await dismiss(before, finding(), {}, { applies }))!;
		elsewhere();
		const said = await first();
		push?.();
		const all = [...before, ...said, ...(await silent()), ...(await silent({ lens: "contracts" }))];
		const statuses = [];
		for (const records of [all, [...all].reverse()])
			statuses.push((await decide(records, { applies, naming: [made] })).status);
		return statuses;
	};
	const owed = ["not-reviewed", "not-reviewed"];
	const holds = ["success", "success"];

	it.each([
		["reported it again more mildly", () => sighted(milder())],
		["reported it at other lines, and was refuted", () => sighted(finding({ at: 20, why: "Wrong" }), {}, "refuted")],
		["reported it and then reached its findings budget", () => sighted(milder(), { capped: 50 })],
		["reported it at a level too low to cover the file", () => reported(quick(), { level: "quick" })],
		["reported it from a run shown another file", () => sighted(milder(), { shown: ["b.ts"] })],
	] as const)("clears nothing once a run %s", async (_, first) => {
		expect(await inBothOrders(first)).toEqual(owed);
	});

	// The clone no longer holds the commit the report was made at, so only its own record says what code it read.
	it.each([
		["more mildly", () => sighted(milder())],
		["at other lines, and was refuted", () => sighted(finding({ at: 20, why: "Wrong" }), {}, "refuted")],
	] as const)("clears nothing after a force push once a run reported it again %s", async (_, first) => {
		expect(await inBothOrders(first, { push: forcePush })).toEqual(owed);
	});

	it("clears nothing after a force push where the report's record does not say what a cited file held", async () => {
		const wide = () => finding({ cites: [["lib/x.ts", 10, 10]] });
		const before = await sighted(wide());
		const made = (await dismiss(before, wide()))!;
		commit(repo, { "lib/x.ts": thirty("x", { 20: "gone" }) });
		// It cites `a.ts` alone, and was shown no other file.
		const all = [...before, ...(await sighted(milder(), { shown: ["a.ts"] }))];
		forcePush();
		all.push(...(await silent({ shown: ["a.ts", "b.ts", "lib/x.ts"] })));
		expect((await decide(all, { naming: [made] })).status).toBe("not-reviewed");
	});

	it("keeps it after a force push where the report's own entries say it was made on other code", async () => {
		// The report's commit is amended away with an edit, so git holds nothing it was made at.
		const push = () => {
			writeFileSync(join(repo, "a.ts"), thirty("a", { 5: "a five", 20: "a twenty again" }));
			gitIn(repo, "add", "--all");
			forcePush();
		};
		expect(await inBothOrders(() => reported(quick(), { level: "quick" }), { push })).toEqual(holds);
	});

	it("clears nothing after a force push that changes only what a cited file is paired with", async () => {
		gitIn(repo, "mv", "lib/x.ts", "lib/z.ts");
		commit(repo, { "lib/z.ts": thirty("x") });
		const wide = () => finding({ cites: [["lib/z.ts", 10, 10]] });
		const shown = { shown: ["a.ts", "b.ts", "lib/z.ts"] };
		const before = await sighted(wide(), shown);
		const made = (await dismiss(before, wide()))!;
		commit(repo, { "lib/z.ts": thirty("x", { 20: "x twenty" }) });
		// It was shown `lib/z.ts` beside its old path, and does not cite it.
		const all = [...before, ...(await sighted(milder(), shown))];
		writeFileSync(join(repo, "lib/x.ts"), thirty("x"));
		gitIn(repo, "add", "--all");
		forcePush();
		all.push(...(await silent(shown)));
		for (const records of [all, [...all].reverse()])
			expect((await decide(records, { naming: [made] })).status).toBe("not-reviewed");
	});

	it("clears nothing after a force push once a run reported it again in a renamed file", async () => {
		gitIn(repo, "mv", "a.ts", "c.ts");
		commit(repo, { "c.ts": thirty("a", { 5: "a five" }) });
		const met = (more: object = {}) =>
			finding({ file: "c.ts", snippet: "a five", cites: [["lib/x.ts", 10, 10]], ...more });
		const shown = { shown: ["b.ts", "c.ts", "lib/x.ts"] };
		const before = await sighted(met(), { shown: ["b.ts", "c.ts"] });
		const made = (await dismiss(before, met()))!;
		commit(repo, { "lib/x.ts": thirty("x", { 20: "x twenty" }) });
		const said = await sighted(finding({ file: "c.ts", snippet: "a five", severity: "P3", why: "Milder" }), shown);
		const all = [...before, ...said];
		forcePush();
		all.push(...(await silent(shown)));
		for (const records of [all, [...all].reverse()])
			expect((await decide(records, { naming: [made] })).status).toBe("not-reviewed");
	});

	it("clears nothing once a run reported it in a review cut off before its round", async () => {
		expect(await inBothOrders(async () => [await run([milder()])])).toEqual(owed);
	});

	it("keeps the dismissal where another lens reported it", async () => {
		expect(
			await inBothOrders(() => sighted(milder({ lens: "contracts" }), { lens: "contracts" }), { applies: both }),
		).toEqual(holds);
	});

	it("keeps it where the lens reported it on code a later edit replaced", async () => {
		const first = async () => {
			// Its report leaves no debt of its own once the code changes, as a deeper one would.
			const read = await reported(quick(), { level: "quick" });
			edit({ 20: "a twenty again" });
			return read;
		};
		expect(await inBothOrders(first)).toEqual(holds);
	});

	it("keeps it where a quick run reported it and the deeper run it moved to did not", async () => {
		const first = async () =>
			round([await run([quick()], { level: "quick", escalates: { kept: [] } }), await run([])]);
		expect(await inBothOrders(first)).toEqual(holds);
	});

	it("keeps it where the early copy of a quick run holds the report its deeper run settled", async () => {
		const first = async () => {
			const final = await run([quick()], { level: "quick", escalates: { kept: [] } });
			const early = SharedRecord.parse(
				{
					...final.toJSON(),
					payload: {
						...(final.payload as object),
						outcome: { ...(final.payload as { outcome: object }).outcome, escalation: null },
					},
				} as never,
				reviewPayloads,
			);
			return [early, ...(await round([final, await run([])]))];
		};
		expect(await inBothOrders(first)).toEqual(holds);
	});
});

describe("what a person still has to dismiss again", slow, () => {
	it("a report whose lens has left the policy, though another lens read the file", async () => {
		const read = () => silent({ lens: "contracts" });
		const given = { applies: both, applied: () => ["contracts"], beside: read, push: elsewhere, later: read };
		expect((await after(given)).status).toBe("not-reviewed");
	});

	it("a report whose file was renamed or deleted", async () => {
		const push = () => {
			gitIn(repo, "mv", "a.ts", "c.ts");
			commit(repo, { "c.ts": thirty("a", { 5: "a five", 20: "a twenty" }) });
		};
		expect((await after({ push, later: () => silent({ shown: ["b.ts", "c.ts"] }) })).status).toBe("not-reviewed");
	});

	it("another lens's report of it, which the dismissal does not name", async () => {
		const before = [...(await sighted(finding())), ...(await silent({ lens: "contracts" }))];
		const made = (await dismiss(before, finding(), {}, { applies: both }))!;
		const joined = [...before, ...(await sighted(finding({ lens: "contracts" }), { lens: "contracts" }))];
		expect((await decide(joined, { applies: both, naming: [made] })).status).toBe("success");
		elsewhere();
		const all = [...joined, ...(await silent()), ...(await silent({ lens: "contracts" }))];
		expect((await decide(all, { applies: both, naming: [made] })).status).toBe("not-reviewed");
	});
});
