import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { ChangedLines, Changeset } from "@melian-agent/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CarriedClaim, EarlierAnswer } from "../src/carried.ts";
import { changesSinceLimit, lostSince, withChangesSince } from "../src/changes-since.ts";
import { TreePairs } from "../src/file-coverage.ts";
import { commit, createRepository, gitIn, lines, removeRepository } from "./fixtures/repo.ts";

let repo: string;
beforeEach(() => {
	repo = createRepository();
	commit(repo, { "a.ts": lines("one"), "b.ts": lines("one") });
	gitIn(repo, "checkout", "--quiet", "-b", "feature");
	commit(repo, { "a.ts": lines("two") });
});
afterEach(() => removeRepository(repo));

const head = () => gitIn(repo, "rev-parse", "HEAD");
const claim = (answers: EarlierAnswer[] = []): CarriedClaim => ({
	alone: true,
	ruleId: "wrong-result",
	severity: "P1",
	sightings: [],
	texts: [],
	answers,
});
const since = async (given: CarriedClaim, heads: readonly string[], paths: readonly string[] = ["a.ts"]) =>
	withChangesSince(repo, (await Changeset.resolve(repo, "main...feature")).revision, given, { paths, heads });

describe("what a verifier is told changed since an earlier round", () => {
	it("says nothing at the commit the finding was reported at", async () => {
		expect(await since(claim(), [head()])).toEqual(claim());
	});

	it("shows the diff of the files the claim cites, and names every other file that changed", async () => {
		const then = head();
		commit(repo, { "a.ts": lines("three"), "b.ts": lines("two"), "new file.ts": lines("one") });
		const { changes } = await since(claim(), [then]);
		expect(changes).toContain(`Since ${then}, in the files the claim cites:\ndiff --git a/a.ts b/a.ts`);
		expect(changes).toContain("-two\n+three\nOther files changed");
		expect(changes!.endsWith(`Other files changed since ${then}:\n"b.ts"\n"new file.ts"`)).toBe(true);
	});

	it("shows a cited file that moved as a move, with what changed in it, and never as deleted", async () => {
		const body = Array.from({ length: 12 }, (_, index) => `line ${index}`);
		commit(repo, { "a.ts": lines(...body) });
		const then = head();
		gitIn(repo, "mv", "a.ts", "moved.ts");
		gitIn(repo, "mv", "b.ts", "elsewhere.ts");
		commit(repo, { "moved.ts": lines(...body.slice(0, 11), "edited") });
		const { changes } = await since(claim(), [then]);
		expect(changes).toContain("rename from a.ts\nrename to moved.ts");
		expect(changes).toContain("-line 11\n+edited");
		expect(changes).not.toContain("deleted file");
		expect(changes).not.toContain("-line 1\n");
		expect(changes!.endsWith(`Other files changed since ${then}:\n"b.ts"\n"elsewhere.ts"`)).toBe(true);
	});

	it("shows the move however many other files changed", async () => {
		const body = Array.from({ length: 12 }, (_, index) => `line ${index}`);
		commit(repo, { "a.ts": lines(...body) });
		const then = head();
		gitIn(repo, "mv", "a.ts", "z.ts");
		const many = Array.from({ length: 500 }, (_, index) => [`c/${"x".repeat(60)}-${index}.ts`, "n\n"]);
		commit(repo, { ...Object.fromEntries(many), "z.ts": lines(...body.slice(0, 11), "edited") });
		const { changes } = await since(claim(), [then]);
		expect(changes).toContain("rename from a.ts\nrename to z.ts");
		expect(changes).not.toContain("deleted file");
	});

	it("says a deletion it shows may be a move when git cannot say what moved", async () => {
		const then = head();
		// A copy beside the deletion, which names no single place the file went.
		const text = lines(...Array.from({ length: 12 }, (_, index) => `line ${index}`));
		commit(repo, { "a.ts": text });
		const held = head();
		gitIn(repo, "rm", "--quiet", "a.ts");
		commit(repo, { "one.ts": text, "two.ts": text });
		const note = "git cannot say which files moved, so one shown as deleted may only have moved";
		expect((await since(claim(), [held])).changes).toContain(note);
		expect((await since(claim(), [then])).changes).not.toContain(note);
	});

	it("says so when neither the cited files nor any other changed", async () => {
		const then = head();
		gitIn(repo, "commit", "--quiet", "--allow-empty", "-m", "empty");
		expect((await since(claim(), [then])).changes).toBe(
			`Since ${then}, in the files the claim cites:\nno change\nOther files changed since ${then}:\nnone`,
		);
	});

	it("puts the nearest commit first, and one this clone lacks last", async () => {
		const [far, lost] = [head(), "0123456789".repeat(4)];
		commit(repo, { "a.ts": lines("three") });
		const near = head();
		commit(repo, { "a.ts": lines("four") });
		const { changes } = await since(claim(), [lost, far, near].sort());
		const order = [near, far, lost].map((each) => changes!.indexOf(`Since ${each}`));
		expect(order[0]).toBe(0);
		expect(order).toEqual([...order].sort((a, b) => a - b));
		expect(changes).toContain(`Since ${lost}: git cannot say what changed.`);
	});

	it("cuts past its limit, and says so", async () => {
		const then = head();
		commit(repo, { "a.ts": `${"é".repeat(changesSinceLimit)}\n` });
		const { changes } = await since(claim(), [then]);
		const [shown, note] = changes!.split("\n[cut here");
		expect(note).toBe("; read the files at the head for the rest]");
		expect(Buffer.byteLength(shown!)).toBeGreaterThanOrEqual(changesSinceLimit - 1);
		expect(Buffer.byteLength(shown!)).toBeLessThanOrEqual(changesSinceLimit);
		expect(shown).not.toContain("\ufffd");
	});

	it("keeps to its limit over several commits, and cuts the oldest", async () => {
		const far = head();
		commit(repo, { "a.ts": lines("short") });
		const near = head();
		commit(repo, { "a.ts": `${"y".repeat(changesSinceLimit * 0.7)}\n` });
		const [shown, note] = (await since(claim(), [far, near])).changes!.split("\n[cut here");
		expect(note).toBeDefined();
		expect(shown!.startsWith(`Since ${near}`)).toBe(true);
		expect(shown).toContain(`Since ${far}`);
		expect(Buffer.byteLength(shown!)).toBe(changesSinceLimit + 2);
	});

	it("cuts nothing at its limit, and cuts one byte past it", async () => {
		const then = head();
		const sized = async (count: number) => {
			commit(repo, { "a.ts": `${"y".repeat(count)}\n` });
			return (await since(claim(), [then])).changes!;
		};
		const fits = changesSinceLimit - Buffer.byteLength(await sized(1000)) + 1000;
		expect(Buffer.byteLength(await sized(fits))).toBe(changesSinceLimit);
		expect(await sized(fits)).not.toContain("[cut here");
		expect(await sized(fits + 1)).toContain("[cut here");
	});

	it("says what changed since a commit only an answer names, with the lines around, whatever the clone's settings", async () => {
		commit(repo, { "a.ts": lines("1", "2", "3", "4", "5") });
		const answer = {
			record: "1",
			head: head(),
			verdict: "confirmed" as const,
			reason: "There.",
			cited: [],
			about: [],
		};
		commit(repo, { "a.ts": lines("1", "2", "3", "4", "five") });
		gitIn(repo, "config", "diff.context", "0");
		expect((await since(claim([answer]), [])).changes).toContain(`Since ${answer.head}, in the files`);
		expect((await since(claim([answer]), [])).changes).toContain(" 2\n 3\n 4\n-5\n+five");
	});

	const line = (path: string, startLine: number, side: "head" | "base" = "head") => ({
		path,
		side,
		startLine,
		endLine: startLine,
	});
	// An earlier answer about a report made at `at` that cites `regions`, resting on the files as they are now.
	const answered = async (at: string | undefined, regions: ReturnType<typeof line>[]): Promise<EarlierAnswer> => {
		const { revision } = await Changeset.resolve(repo, "main...feature");
		const paths = ["a.ts", "b.ts"];
		const pairs = await TreePairs.ofPaths(repo, revision.base, revision.head, paths);
		return {
			record: "1",
			head: head(),
			verdict: "confirmed",
			reason: "There.",
			cited: paths.map((path) => pairs.entries(path)),
			about: [{ ...(at && { head: at }), regions }],
		};
	};
	const lapsed = async (...answers: EarlierAnswer[]) =>
		(await since(claim(answers), [])).answers.map((answer) => answer.lapsed);

	it("says an answer lapsed once every report it was about lost a line it cites at the head", async () => {
		commit(repo, { "a.ts": lines("1", "2", "3"), "b.ts": lines("b1", "b2") });
		const at = head();
		const answer = async (...regions: ReturnType<typeof line>[]) => answered(at, regions);
		const [first, second, both] = [
			await answer(line("a.ts", 1)),
			await answer(line("a.ts", 2)),
			await answer(line("b.ts", 1), line("a.ts", 2)),
		];
		const other = await answer(line("a.ts", 2, "base"));
		const two = { ...second, about: [...second.about, ...first.about] };
		const unnamed = await answered(undefined, [line("a.ts", 2)]);
		commit(repo, { "a.ts": lines("1", "3") });
		expect(await lapsed(first, second, both, other, two, unnamed)).toEqual([false, true, true, false, false, false]);
	});

	it("reads attributes from the base, never from the head, which could make git refuse the diff", async () => {
		commit(repo, { "a.ts": lines("1", "2") });
		const given = await answered(head(), [line("a.ts", 2)]);
		commit(repo, { ".gitattributes": "* whitespace=indent-with-non-tab,tab-in-indent\n", "a.ts": lines("1") });
		expect(await lapsed(given)).toEqual([true]);
	});

	it("says no answer lapsed for a line that had gone when it was given, or that moved", async () => {
		commit(repo, { "a.ts": lines("1", "2", "3") });
		const made = head();
		commit(repo, { "a.ts": lines("1", "3") });
		const [gone, stays] = [await answered(made, [line("a.ts", 2)]), await answered(made, [line("a.ts", 3)])];
		commit(repo, { "a.ts": lines("1"), "b.ts": lines("one", "3") });
		expect(await lapsed(gone, stays)).toEqual([false, false]);
		commit(repo, { "b.ts": lines("one") });
		expect(await lapsed(gone, stays)).toEqual([false, true]);
	});

	it("says no answer lapsed when the clone lacks the commit its report was made at", async () => {
		const given = await answered("0123456789".repeat(4), [line("a.ts", 1)]);
		commit(repo, { "a.ts": "" });
		expect(await lapsed(given, { ...given, about: [{ ...given.about[0]!, head: given.head! }] })).toEqual([
			false,
			true,
		]);
	});

	it("calls no line lost when git can compare the report's commit with only one of the other two", async () => {
		commit(repo, { "a.ts": lines("1", "2") });
		const from = head();
		commit(repo, { "a.ts": lines("1") });
		const sides = { reported: from, answered: "answered", now: "now" };
		const lost = (known: Record<string, string>) =>
			lostSince(
				async (_, to) =>
					known[to] === undefined
						? undefined
						: await ChangedLines.between(repo, { from, to: known[to], attributesFrom: from }),
				sides,
				[line("a.ts", 2)],
			);
		expect(await lost({ answered: from, now: head() })).toBe(true);
		expect(await lost({ now: head() })).toBe(false);
		expect(await lost({ answered: from })).toBe(false);
	});

	it("reads no file as changed in place for its base's change alone, or one the report does not cite", async () => {
		const { head: _, ...given } = await answered(undefined, [line("a.ts", 1)]);
		const based = given.cited.map((entry) => ({ ...entry, base: entry.head }));
		expect(await lapsed({ ...given, cited: based })).toEqual([false]);
		commit(repo, { "b.ts": lines("other") });
		expect(await lapsed(given)).toEqual([false]);
		gitIn(repo, "update-index", "--chmod=+x", "a.ts");
		gitIn(repo, "commit", "--quiet", "-m", "mode");
		expect(await lapsed(given)).toEqual([false]);
		const absent = given.cited.map((entry) => ({ ...entry, head: null }));
		expect(await lapsed({ ...given, cited: absent })).toEqual([false]);
		gitIn(repo, "reset", "--quiet", "--hard");
		commit(repo, { "a.ts": lines("other") });
		expect(await lapsed(given)).toEqual([true]);
	});

	it("shows no hidden character in the name of another file that changed", async () => {
		// Melian reviews no change that holds such a name, but an earlier commit can hold one that is gone since.
		const start = head();
		const [override, separator] = [0x202e, 0x2028].map((code) => String.fromCharCode(code));
		commit(repo, { [`evil${override}gpj.ts`]: "e\n", [`sep${separator}arator.ts`]: "s\n" });
		const then = head();
		gitIn(repo, "reset", "--quiet", "--hard", start);
		const { changes } = await since(claim(), [then]);
		expect(changes).toContain("evil");
		expect(changes).toContain("sep");
		expect(changes).not.toContain(override);
		expect(changes).not.toContain(separator);
	});

	it("reads a file edited in place as changed where the clone lacks the answer's commit, or its record names none", async () => {
		const given = await answered(undefined, [line("b.ts", 1), line("a.ts", 1)]);
		const { head: _, ...none } = given;
		const answers = [{ ...given, head: "0123456789".repeat(4) }, none];
		expect(await lapsed(...answers)).toEqual([false, false]);
		commit(repo, { "a.ts": lines("fixed") });
		expect(await lapsed(...answers)).toEqual([true, true]);
		gitIn(repo, "rm", "--quiet", "a.ts");
		commit(repo, {});
		expect(await lapsed(...answers)).toEqual([false, false]);
	});

	it("says git cannot say what changed when the clone holds the commit and not its files", async () => {
		const then = head();
		const blob = gitIn(repo, "rev-parse", "HEAD:a.ts").trim();
		commit(repo, { "a.ts": lines("three") });
		rmSync(join(repo, ".git", "objects", blob.slice(0, 2), blob.slice(2)));
		expect((await since(claim(), [then])).changes).toBe(`Since ${then}: git cannot say what changed.`);
	});

	it("reads no earlier commit as an option of git's", async () => {
		const written = join(repo, "written");
		const { changes } = await since(claim(), [`--output=${written}`]);
		expect(changes).toBe(`Since --output=${written}: git cannot say what changed.`);
		expect(readdirSync(repo).filter((name) => name.startsWith("written"))).toEqual([]);
	});

	it("says nothing of a commit an answer does not name", async () => {
		const { head: _, ...unnamed } = await answered(undefined, [line("a.ts", 1)]);
		expect(await since(claim([unnamed]), [head()])).toEqual(claim([{ ...unnamed, lapsed: false }]));
	});

	it("ends the review when git cannot start, rather than say nothing changed", async () => {
		const { revision } = await Changeset.resolve(repo, "main...feature");
		await expect(
			withChangesSince(join(repo, "absent"), revision, claim(), { paths: ["a.ts"], heads: ["1".repeat(40)] }),
		).rejects.toMatchObject({ code: "gitUnavailable" });
	});
});
