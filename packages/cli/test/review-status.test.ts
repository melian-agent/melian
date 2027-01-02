import { Changeset, type CheckRecord, type RecordEnvelope, type Verdict } from "@melian-agent/core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ReviewRecords } from "../../pipeline/src/review-records.ts";
import { baseAndHead, gitIn, removeRepository } from "../../pipeline/test/fixtures/repo.ts";
import type { DecidedRounds } from "../src/commands.ts";
import { backs, type DecidedStatus, PullRequestStatus, pooled } from "../src/review-status.ts";

// Issue #806: what several rounds of one version, each decided on every record there is, come to together.

let repo: string;
let changeset: Changeset;
beforeAll(async () => {
	// b.ts is a renamed file, which is one file changed.
	const text = "one\ntwo\nthree\n";
	repo = baseAndHead({ "a.ts": "1\n", "old.ts": text, "c.ts": "1\n" }, { "a.ts": "2\n", "b.ts": text, "c.ts": "2\n" });
	gitIn(repo, "rm", "--quiet", "old.ts");
	gitIn(repo, "commit", "--quiet", "--amend", "--no-edit");
	changeset = await Changeset.resolve(repo, "main...feature");
});
afterAll(() => removeRepository(repo));

type Given = {
	readonly status?: Verdict["status"];
	readonly block?: number | readonly string[];
	readonly acknowledge?: number | readonly string[];
	readonly notRun?: readonly Partial<CheckRecord>[];
	readonly ran?: readonly Partial<CheckRecord>[];
	readonly owed?: readonly string[];
	readonly waits?: readonly string[];
	readonly impasse?: "lostRecord" | "mergeBases";
};
const found = (given: number | readonly string[]) =>
	(typeof given === "number" ? Array.from({ length: given }, (_, index) => `${index}`) : given).map((id) => ({ id }));
const round = ({
	status = "findings",
	block = 0,
	acknowledge = 0,
	notRun = [],
	ran,
	owed = [],
	waits,
	impasse,
}: Given) => ({
	round: "",
	read: {
		owed,
		waits,
		...(impasse && { impasse }),
		verdict: { status, findings: { block: found(block), acknowledge: found(acknowledge) }, notRun, ran },
	},
});
const of = (rounds: readonly Given[], records: readonly RecordEnvelope[] = []) => {
	const { files, ...status } = pooled(
		{ rounds: rounds.map(round) as unknown as DecidedRounds["rounds"], records },
		changeset.revision,
	);
	return { ...status, files };
};
const files = { changed: 3, read: 0 };
const records = (reason: string) => ({ name: "records", status: "failed" as const, reason });
const unread = { status: "not-reviewed", notRun: [{ name: "static.tsc", reason: "it printed a secret" }] } as const;
const short = { budgetEnded: { budget: "tokens", limit: 1, tokens: 1, tools: 1 } } as Partial<CheckRecord>;

describe("the status several rounds give together", () => {
	it.each<[string, Given[], string, string]>([
		["one that passed", [{}], "success", "Passed"],
		["one that passed beside one that did not finish", [unread, {}], "success", "Passed"],
		["one finding that blocks", [{ block: 1 }], "failure", "Blocked by 1 finding"],
		["a block in one round alone", [{}, { block: 2 }, {}], "failure", "Blocked by 2 findings"],
		["a block in a round that did not finish", [{ ...unread, block: 1 }], "failure", "Blocked by 1 finding"],
		[
			"blocks two rounds share, and one of each",
			[{ block: ["a", "b"] }, { block: ["b", "c"] }],
			"failure",
			"Blocked by 3 findings",
		],
		[
			"one to acknowledge that another round alone raised",
			[{}, { acknowledge: ["a"] }],
			"success",
			"Passed; 1 finding to acknowledge",
		],
		[
			"one to acknowledge of a round that did not finish",
			[{ ...unread, acknowledge: ["a"] }, {}],
			"success",
			"Passed; 1 finding to acknowledge",
		],
		[
			"each to acknowledge once",
			[{ acknowledge: ["a", "b"] }, { acknowledge: ["b"] }],
			"success",
			"Passed; 2 findings to acknowledge",
		],
		[
			"a lens that stopped short in another round alone",
			[{ ran: [{}] }, { ran: [{ ...short, name: "lens.a" }] }],
			"success",
			"Passed; 1 lens stopped short",
		],
		["one to acknowledge", [{ acknowledge: 1 }], "success", "Passed; 1 finding to acknowledge"],
		[
			"a lens that stopped short",
			[{ ran: [{ ...short, name: "lens.a" }, {}] }],
			"success",
			"Passed; 1 lens stopped short",
		],
		["lenses that ran whole", [{ ran: [{}] }], "success", "Passed"],
		[
			"two lenses that stopped short, and two to acknowledge",
			[{ acknowledge: 2, ran: ["lens.a", "lens.b"].map((name) => ({ ...short, name })) }],
			"success",
			"Passed; 2 findings to acknowledge; 2 lenses stopped short",
		],
		["a check that did not run, by name alone", [unread], "error", "Not reviewed: static.tsc did not run"],
		[
			"a reason of the records before a check's",
			[unread, { ...unread, notRun: [records("lacks record 1")] }],
			"error",
			"Not reviewed: lacks record 1",
		],
		[
			"a reason that opens with its round and basis, without them",
			[{ ...unread, notRun: [records(`round ${"a".repeat(64)} at its basis ${"b".repeat(40)} still owes a.ts`)] }],
			"error",
			"Not reviewed: still owes a.ts",
		],
		[
			"a reason that opens with its round alone, and names another later",
			[{ ...unread, notRun: [records(`round ${"a".repeat(64)} is not round ${"b".repeat(64)} of it`)] }],
			"error",
			`Not reviewed: is not round ${"b".repeat(64)} of it`,
		],
		[
			"a reason that names a round but does not open with one, whole",
			[{ ...unread, notRun: [records(`lacks record 1, which round ${"a".repeat(64)} names`)] }],
			"error",
			`Not reviewed: lacks record 1, which round ${"a".repeat(64)} names`,
		],
		[
			"a file name's hidden characters, spelt out",
			[{ ...unread, notRun: [records("still owes \u202egnp.\u009b.ts")] }],
			"error",
			"Not reviewed: still owes \\u202egnp.\\u009b.ts",
		],
	])("reads %s", (_, rounds, state, description) => {
		expect(of(rounds)).toEqual({ state, description, files });
	});

	it.each([
		["lostRecord", "a stored record is lost; open a new pull request from this branch"],
		["mergeBases", "the change has several merge bases; merge the target branch in"],
	] as const)("names the way out of %s, whichever round says it, and still says what blocks", (impasse, why) => {
		const stuck = { ...unread, notRun: [records("lacks record 1")], impasse };
		for (const rounds of [
			[stuck, unread],
			[unread, stuck],
		])
			expect(of(rounds)).toEqual({ state: "error", description: `Not reviewed: ${why}`, files });
		expect(of([{ ...stuck, block: 1 }])).toMatchObject({ state: "failure" });
		// GitHub shows 140 characters, 47 of them the reviewed base.
		expect(`Not reviewed: ${why}`.length).toBeLessThanOrEqual(93);
	});

	it("names the files still owed only where the status is an error", () => {
		const owed = ["a.ts"];
		expect(of([{ ...unread, owed }])).toMatchObject({ state: "error", owed });
		expect(of([{ owed }])).not.toHaveProperty("owed");
		expect(of([{ block: 1, owed }])).not.toHaveProperty("owed");
	});

	it("names the findings only a person can close, from the round that waits for them", () => {
		const waits = ["0123456789abcdef"];
		const waiting = { ...unread, notRun: [records("still owes b.ts")], waits };
		const refused = { ...unread, notRun: [records("a record was refused")] };
		for (const rounds of [
			[unread, waiting],
			[waiting, unread],
			[refused, waiting],
			[waiting, refused],
		]) {
			expect(of(rounds)).toMatchObject({ description: "Not reviewed: still owes b.ts", waits });
			expect(of(rounds)).not.toHaveProperty("owed");
		}
		expect(of([unread])).not.toHaveProperty("waits");
		expect(of([{ waits }])).not.toHaveProperty("waits");
	});

	it("names a file still to read in one round beside a finding that another waits for", () => {
		const waiting = { ...unread, notRun: [records("still owes b.ts")], waits: ["0123456789abcdef"] };
		const owing = { ...unread, notRun: [records("still owes c.ts")], owed: ["c.ts"] };
		for (const rounds of [
			[waiting, owing],
			[owing, waiting],
		])
			expect(of(rounds)).toMatchObject({
				...{ description: "Not reviewed: still owes c.ts", owed: ["c.ts"], waits: ["0123456789abcdef"] },
			});
	});

	it("says why, and what is owed, from a round that owes files before one its own records refuse", () => {
		const refused = { ...unread, notRun: [records("names two accounts")] };
		const owing = { ...unread, notRun: [records("still owes b.ts")], owed: ["b.ts"] };
		for (const rounds of [
			[refused, owing],
			[owing, refused],
		])
			expect(of(rounds)).toMatchObject({ description: "Not reviewed: still owes b.ts", owed: ["b.ts"] });
	});

	it("counts each changed file a lens of this version was shown once, and none of another version's or with no delivery", async () => {
		const shown = (path: string) => ({
			path,
			base: null,
			head: null,
			rows: "0".repeat(64),
			whole: true,
			policy: null,
		});
		const lens = (paths: string[] | undefined, request: string, revision = changeset.revision) =>
			ReviewRecords.of(changeset.id, revision).lens(
				{
					name: "correctness",
					version: "0123456789ab",
					level: "careful",
					request: request.repeat(64),
					probe: false,
				},
				{ status: "done", model: "fake/heavy" },
				[],
				undefined,
				paths && { coverageVersion: 1, mergeBases: 1, shown: paths.map(shown) },
			);
		const other = (await Changeset.resolve(repo, "main...main")).revision;
		const held = [
			lens(["a.ts"], "a"),
			lens(["a.ts", "old.ts", "b.ts", "outside.ts"], "b"),
			lens(undefined, "c"),
			lens(["c.ts"], "d", other),
			ReviewRecords.of(changeset.id, changeset.revision).check(
				"e".repeat(64),
				{ name: "static.tsc", status: "ran", version: "1", findings: 0, notes: [] },
				[],
			),
		].map((each) => each.toJSON());
		expect(of([{}], held).files).toEqual({ changed: 3, read: 2 });
		// Two reviewers were shown only the new lines of one file, and a third its whole diff.
		const entry = (digit: string) => ({ mode: "100644", oid: digit.repeat(40) });
		const since = (request: string, path: string) =>
			ReviewRecords.of(changeset.id, changeset.revision).lens(
				{
					name: "correctness",
					version: "0123456789ab",
					level: "careful",
					request: request.repeat(64),
					probe: false,
				},
				{ status: "done", model: "fake/heavy" },
				[],
				undefined,
				{
					coverageVersion: 1,
					mergeBases: 1,
					shown: [{ ...shown(path), head: entry("2"), since: entry("1") }],
				},
			);
		expect(of([{}], [...held, since("1", "a.ts").toJSON(), since("2", "c.ts").toJSON()]).files).toEqual({
			changed: 3,
			read: 3,
			news: 2,
		});
		expect(of([{}], [...held, since("1", "a.ts").toJSON(), since("2", "a.ts").toJSON()]).files).toEqual({
			changed: 3,
			read: 2,
			news: 1,
		});
	});
});

it("hands on what a provider holds that is no method", () => {
	const provider = { name: "github", login: () => "ana" } as never;
	const over = PullRequestStatus.of({} as never, 7, "git:origin").over(
		provider,
		() => ({}) as never,
		() => {},
	);
	expect([Reflect.get(over, "name"), Reflect.get(over, "absent")]).toEqual(["github", undefined]);
});

it("lets a publication set an error of its own, and no pass or failure the shared reviews did not decide", async () => {
	const status = PullRequestStatus.of({} as never, 7, "git:origin");
	const shared = { state: "failure", description: "Blocked by 1 finding" } as DecidedStatus;
	const post = vi.spyOn(status, "post").mockResolvedValue(shared);
	const [setStatus, told] = [vi.fn(), vi.fn()];
	const own = { state: "error", description: "Not reviewed: static.tsc did not run" } as const;
	const over = status.over({ setStatus } as never, () => own, told);
	// The last two are of a verdict that changed since `own` was read, as a dismissal on this machine changes one.
	for (const given of [own, { ...own, state: "success" }, { ...own, state: "failure" }] as const)
		await over.setStatus("h", given, "url", "b");
	expect([setStatus.mock.calls, post.mock.calls, told.mock.calls]).toEqual([
		[],
		[[{ url: "url" }], [{ url: "url" }], [{ url: "url" }]],
		[[shared], [shared], [shared]],
	]);
	const refused = { state: "error", description: "Melian could not post its review" } as const;
	await over.setStatus("h", refused, "url", "b");
	expect(setStatus.mock.calls).toEqual([["h", refused, "url", "b"]]);
	expect(post).toHaveBeenCalledTimes(3);
});

it.each([
	["P1", "P1", true],
	["P1", "P2", true],
	["P2", "P1", false],
	[undefined, "P1", false],
	[undefined, "nit", true],
	["P0", undefined, true],
	["P1", undefined, false],
] as const)("takes a shared report of severity %s for one of %s here: %s", (severity, here, expected) => {
	expect(backs({ id: "a", severity }, { id: "a", severity: here })).toBe(expected);
	expect(backs({ id: "a", severity }, { id: "b", severity: here })).toBe(false);
});
