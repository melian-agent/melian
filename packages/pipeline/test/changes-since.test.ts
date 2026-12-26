import { rmSync } from "node:fs";
import { join } from "node:path";
import { Changeset } from "@melian-agent/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CarriedClaim, EarlierAnswer } from "../src/carried.ts";
import { changesSinceLimit, withChangesSince } from "../src/changes-since.ts";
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

	it("reads a file that only moved as it was, and one that is gone as changed", async () => {
		const at = async () => {
			const { revision } = await Changeset.resolve(repo, "main...feature");
			return (await TreePairs.ofPaths(repo, revision.base, revision.head, ["a.ts"])).entries("a.ts");
		};
		const answer = { record: "1", head: head(), verdict: "confirmed" as const, reason: "There.", about: [["a.ts"]] };
		const given = claim([{ ...answer, cited: [await at()] }]);
		const start = head();
		gitIn(repo, "mv", "a.ts", "v.ts");
		commit(repo, {});
		expect((await since(given, [])).answers[0]!.moved).toBe(false);
		gitIn(repo, "reset", "--quiet", "--hard", start);
		gitIn(repo, "rm", "--quiet", "a.ts");
		commit(repo, {});
		expect((await since(given, [])).answers[0]!.moved).toBe(true);
	});

	it("reads a file that is where it was as changed by its content, though git cannot say what moved", async () => {
		const at = async () => {
			const { revision } = await Changeset.resolve(repo, "main...feature");
			return (await TreePairs.ofPaths(repo, revision.base, revision.head, ["a.ts"])).entries("a.ts");
		};
		const said = { verdict: "confirmed" as const, reason: "There.", about: [["a.ts", "b.ts"]], cited: [await at()] };
		// A force push took one commit from the clone, and the other's record names none.
		const given = claim([
			{ ...said, record: "1", head: "0123456789".repeat(4) },
			{ ...said, record: "2" },
		]);
		const moved = async () => (await since(given, [])).answers.map((answer) => answer.moved);
		expect(await moved()).toEqual([false, false]);
		commit(repo, { "a.ts": lines("fixed") });
		expect(await moved()).toEqual([true, true]);
		gitIn(repo, "mv", "a.ts", "v.ts");
		commit(repo, {});
		expect(await moved()).toEqual([false, false]);
	});

	it("says git cannot say what changed when the clone holds the commit and not its files", async () => {
		const then = head();
		const blob = gitIn(repo, "rev-parse", "HEAD:a.ts").trim();
		commit(repo, { "a.ts": lines("three") });
		rmSync(join(repo, ".git", "objects", blob.slice(0, 2), blob.slice(2)));
		expect((await since(claim(), [then])).changes).toBe(`Since ${then}: git cannot say what changed.`);
	});

	it("says nothing of a commit an answer does not name", async () => {
		const unnamed: EarlierAnswer = {
			record: "1",
			verdict: "confirmed",
			reason: "There.",
			cited: [],
			about: [["a.ts"]],
		};
		expect(await since(claim([unnamed]), [head()])).toEqual(claim([{ ...unnamed, moved: false }]));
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
			about: [["a.ts"]],
		});
		const both = await answer("2", ["a.ts", "b.ts"]);
		// The third was about a second report too, which cites c.ts alone, and that did not change.
		const answers = [await answer("1", ["b.ts"]), both, { ...both, record: "3", about: [["a.ts"], ["c.ts"]] }];
		// The claim cites a.ts alone, so a change to b.ts says nothing of either answer.
		commit(repo, { "a.ts": lines("three"), "b.ts": lines("two") });
		expect((await since(claim(answers), [])).answers!.map(({ moved }) => moved)).toEqual([false, true, false]);
	});
});
