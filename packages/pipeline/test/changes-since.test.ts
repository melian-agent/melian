import { join } from "node:path";
import { Changeset } from "@melian-agent/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CarriedClaim, EarlierAnswer } from "../src/carried.ts";
import { changesSinceLimit, withChangesSince } from "../src/changes-since.ts";
import { RegionMaps } from "../src/dismissed-code.ts";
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
		expect(changes).toContain("-two\n+three");
		expect(changes!.endsWith(`Other files changed since ${then}:\n"b.ts"\n"new file.ts"`)).toBe(true);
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
		expect(changes).toContain(`Since ${lost}: this clone does not hold that commit, so git cannot say what changed.`);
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
		commit(repo, { "a.ts": `${"x".repeat(changesSinceLimit * 0.7)}\n` });
		const near = head();
		commit(repo, { "a.ts": lines("short") });
		const { changes } = await since(claim(), [far, near]);
		const [shown, note] = changes!.split("\n[cut here");
		expect(note).toBeUndefined();
		commit(repo, { "a.ts": `${"y".repeat(changesSinceLimit * 0.7)}\n` });
		const both = (await since(claim(), [far, near])).changes!.split("\n[cut here");
		expect(both).toHaveLength(2);
		expect(both[0]!.startsWith(`Since ${near}`)).toBe(true);
		expect(Buffer.byteLength(both[0]!)).toBeLessThanOrEqual(changesSinceLimit + 2);
		expect(Buffer.byteLength(shown!)).toBeLessThanOrEqual(changesSinceLimit);
	});

	it("ends the review when git cannot start, rather than say nothing changed", async () => {
		const { revision } = await Changeset.resolve(repo, "main...feature");
		await expect(
			withChangesSince(join(repo, "absent"), revision, claim(), { paths: ["a.ts"], heads: ["1".repeat(40)] }),
		).rejects.toMatchObject({ code: "gitUnavailable" });
	});

	it("says which earlier answers read a file the claim cites as it no longer is", async () => {
		const at = async (paths: readonly string[]) => {
			const { revision } = await Changeset.resolve(repo, "main...feature");
			const pairs = await TreePairs.ofPaths(repo, revision.base, revision.head, [...paths]);
			return paths.map((path) => pairs.entries(path));
		};
		const answer = async (record: string, paths: readonly string[]): Promise<EarlierAnswer> => ({
			record,
			head: head(),
			verdict: "confirmed",
			reason: "Still there.",
			cited: await at(paths),
		});
		const answers = [await answer("1", ["b.ts"]), await answer("2", ["a.ts", "b.ts"])];
		// The claim cites a.ts alone, so a change to b.ts says nothing of either answer.
		commit(repo, { "a.ts": lines("three"), "b.ts": lines("two") });
		expect((await since(claim(answers), [])).answers!.map(({ moved }) => moved)).toEqual([false, true]);
	});
});

describe("whether lines changed since an earlier answer", () => {
	const changed = async (then: string, path: string, line: number, endLine = line) =>
		(
			await new RegionMaps(repo, (await Changeset.resolve(repo, "main...feature")).revision).moves(
				then,
				"head",
				path,
			)
		).changedAt({ startLine: line, endLine });

	it("reads a changed line and a new file's lines as changed, and nothing else", async () => {
		const then = head();
		commit(repo, { "a.ts": lines("three", "x", "y", "z"), "new.ts": lines("first", "second") });
		const now = head();
		expect(await changed(then, "new.ts", 1)).toBe(true);
		expect(await changed(then, "a.ts", 1)).toBe(true);
		expect(await changed(then, "b.ts", 1)).toBe(false);
		expect(await changed(then, "absent.ts", 1)).toBe(false);
		expect(await changed(now, "new.ts", 1)).toBe(false);
		// Git does not hold that commit, so nothing is shown to have changed since.
		expect(await changed("0123456789".repeat(4), "new.ts", 1)).toBe(false);
	});

	it("reads no line beside a change as changed, and a deletion as one only in a range that spans it", async () => {
		commit(repo, { "a.ts": lines("1", "2", "3", "4", "5") });
		const then = head();
		commit(repo, { "a.ts": lines("1", "2", "three", "4", "5") });
		expect(await Promise.all([1, 2, 3, 4].map((line) => changed(then, "a.ts", line)))).toEqual([
			false,
			false,
			true,
			false,
		]);
		commit(repo, { "a.ts": lines("1", "2", "4", "5") });
		expect(await changed(then, "a.ts", 2)).toBe(false);
		expect(await changed(then, "a.ts", 3)).toBe(false);
		expect(await changed(then, "a.ts", 2, 3)).toBe(true);
	});

	it("reads no line of a file that was only moved or copied as changed", async () => {
		const text = lines(...Array.from({ length: 20 }, (_, index) => `line ${index}`));
		commit(repo, { "old.ts": text, "kept.ts": text.replaceAll("line", "kept") });
		const then = head();
		gitIn(repo, "mv", "old.ts", "moved.ts");
		gitIn(repo, "mv", "kept.ts", "grown.ts");
		const more = lines(...Array.from({ length: 60 }, (_, index) => `an added line ${index}`));
		commit(repo, {
			"grown.ts": `${text.replaceAll("line", "kept")}${more}`,
			"copy.ts": text.replaceAll("line", "kept"),
			"new.ts": lines("quite", "different"),
		});
		expect(await changed(then, "moved.ts", 1)).toBe(false);
		expect(await changed(then, "copy.ts", 1)).toBe(false);
		// Git calls it added, since most of it is new, and only those lines are.
		expect(await changed(then, "grown.ts", 1, 20)).toBe(false);
		expect(await changed(then, "grown.ts", 21)).toBe(true);
		expect(await changed(then, "new.ts", 1)).toBe(true);
	});
});
