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

	it("says which earlier answers rested on a file that has changed", async () => {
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
		commit(repo, { "a.ts": lines("three") });
		expect((await since(claim(answers), [])).answers!.map(({ moved }) => moved)).toEqual([false, true]);
	});
});

describe("whether lines changed since an earlier answer", () => {
	const changed = async (then: string, path: string, line: number) =>
		(
			await new RegionMaps(repo, (await Changeset.resolve(repo, "main...feature")).revision).moves(
				then,
				"head",
				path,
			)
		).changedAt({ startLine: line, endLine: line });

	it("reads a changed line and a new file's lines as changed, and nothing else", async () => {
		const then = head();
		commit(repo, { "a.ts": lines("three", "x", "y", "z"), "new.ts": lines("one") });
		const now = head();
		expect(await changed(then, "new.ts", 1)).toBe(true);
		expect(await changed(then, "a.ts", 1)).toBe(true);
		expect(await changed(then, "b.ts", 1)).toBe(false);
		expect(await changed(then, "absent.ts", 1)).toBe(false);
		expect(await changed(now, "new.ts", 1)).toBe(false);
		// Git does not hold that commit, so nothing is shown to have changed since.
		expect(await changed("0123456789".repeat(4), "new.ts", 1)).toBe(false);
	});
});
