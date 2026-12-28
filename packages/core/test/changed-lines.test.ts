import { rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ChangedLines } from "@melian-agent/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { gitIn, isolatedGitEnv, lines, removeDirectory, temporaryDirectory, writeFiles } from "./fixtures/repo.ts";

let repo: string;

function commit(files: Record<string, string | Buffer>): string {
	writeFiles(repo, files);
	gitIn(repo, "add", "-A");
	gitIn(repo, "commit", "--quiet", "--allow-empty", "-m", "change");
	return gitIn(repo, "rev-parse", "HEAD").trim();
}

type Span = number | [number, number];

// The lines of each of `spans` in `path` that git says came or went, a number standing for a line alone.
async function changed(side: "gained" | "lost", from: string, to: string, path: string, ...spans: Span[]) {
	const read = (await ChangedLines.between(repo, { from, to }))!;
	return spans.map((span) => {
		const [startLine, endLine] = typeof span === "number" ? [span, span] : span;
		return read[side](path, { startLine, endLine });
	});
}
// Whether each of `spans` in `path` holds a new line.
const newIn = async (from: string, to: string, path: string, ...spans: Span[]) =>
	(await changed("gained", from, to, path, ...spans)).map((lines) => lines.length > 0);

beforeEach(() => {
	for (const [key, value] of Object.entries(isolatedGitEnv)) vi.stubEnv(key, value);
	repo = temporaryDirectory();
	gitIn(repo, "init", "--quiet", "--initial-branch=main");
});

afterEach(() => {
	vi.unstubAllEnvs();
	removeDirectory(repo);
});

const twenty = (word: string) => lines(...Array.from({ length: 20 }, (_, index) => `${word} ${index}`));

describe("ChangedLines", () => {
	it("calls new a changed line and each line of a new file, and none beside one or in a file that is as it was", async () => {
		const from = commit({ "a.ts": lines("1", "2", "3", "4", "5"), "b.ts": lines("b") });
		const to = commit({ "a.ts": lines("1", "2", "three", "4", "5"), "new.ts": lines("first", "second") });
		expect(await newIn(from, to, "a.ts", 1, 2, 3, 4, [1, 2], [4, 5], [2, 3], [3, 4])).toEqual([
			...[false, false, true, false],
			...[false, false, true, true],
		]);
		expect(await newIn(from, to, "new.ts", 1, 2, 3)).toEqual([true, true, false]);
		expect(await newIn(from, to, "b.ts", 1)).toEqual([false]);
		expect(await newIn(from, to, "absent.ts", 1)).toEqual([false]);
		expect(await newIn(to, to, "new.ts", 1)).toEqual([false]);
	});

	it("reads each change of a file with several, at its own lines", async () => {
		const from = commit({ "a.ts": twenty("a") });
		const at = (edits: Record<number, string>) =>
			lines(...Array.from({ length: 20 }, (_, index) => edits[index + 1] ?? `a ${index}`));
		const to = commit({ "a.ts": at({ 2: "two\nand more", 9: "nine", 10: "ten" }) });
		expect(await newIn(from, to, "a.ts", 1, 2, 3, 4, 9, 10, 11, 12)).toEqual([
			...[false, true, true, false],
			...[false, true, true, false],
		]);
	});

	it("reads a change whose lines and counts have several digits", async () => {
		const many = (word: string, count: number) =>
			lines(...Array.from({ length: count }, (_, index) => `${word} ${index}`));
		const from = commit({ "a.ts": many("kept", 11) + many("old", 12), "z.ts": "z\n" });
		const to = commit({ "a.ts": many("kept", 11) + many("new", 10), "z.ts": lines("z", "last") });
		expect(await newIn(from, to, "a.ts", 11, 12, 21, 22)).toEqual([false, true, true, false]);
		expect(await newIn(from, to, "z.ts", 2)).toEqual([true]);
	});

	it("says which lines of the older commit were deleted, and not one that moved elsewhere", async () => {
		const from = commit({
			"a.ts": lines("1", "2", "gone", "gone too", "5", "6", "old"),
			"b.ts": lines("x", "leaves", "y"),
			"dead.ts": lines("d1", "d2"),
			"went.ts": twenty("went"),
		});
		gitIn(repo, "rm", "--quiet", "dead.ts");
		gitIn(repo, "mv", "went.ts", "v.ts");
		const to = commit({ "a.ts": lines("1", "2", "5", "6", "new", "\tleaves"), "b.ts": lines("x", "y") });
		expect(await changed("lost", from, to, "a.ts", [1, 9], 2, 3, 4, 5, [4, 6])).toEqual([
			...[[3, 4, 7], [], [3], [4], [], [4]],
		]);
		expect(await changed("gained", from, to, "a.ts", [1, 9])).toEqual([[5]]);
		expect(await changed("lost", from, to, "b.ts", [1, 3])).toEqual([[]]);
		expect(await changed("lost", from, to, "dead.ts", [1, 9])).toEqual([[1, 2]]);
		expect(await changed("lost", from, to, "went.ts", [1, 20])).toEqual([[]]);
		expect(await changed("lost", from, to, "absent.ts", 1)).toEqual([[]]);
	});

	it("calls no moved line new: in a renamed file, one that also grew, or a file that was there, re-indented", async () => {
		const from = commit({
			"old.ts": twenty("old"),
			"kept.ts": twenty("kept"),
			"a.ts": lines("a", "check(x);"),
			"b.ts": "b\n",
		});
		gitIn(repo, "mv", "old.ts", "moved.ts");
		gitIn(repo, "mv", "kept.ts", "grown.ts");
		const more = lines(...Array.from({ length: 60 }, (_, index) => `more ${index}`));
		const to = commit({ "grown.ts": twenty("kept") + more, "a.ts": "a\n", "b.ts": lines("b", "\t\tcheck(x);") });
		expect(await newIn(from, to, "moved.ts", [1, 20])).toEqual([false]);
		expect(await newIn(from, to, "grown.ts", [1, 20], 21)).toEqual([false, true]);
		expect(await newIn(from, to, "b.ts", 2)).toEqual([false]);
	});

	it("compares the two trees, though the history between them was rewritten", async () => {
		const start = commit({ "a.ts": "a\n" });
		const from = commit({ "z.ts": lines("secret();", "}") });
		gitIn(repo, "reset", "--quiet", "--hard", start);
		const to = commit({ "y.ts": lines("secret();", "}", "checked();") });
		expect(await newIn(from, to, "y.ts", 1, 2, 3)).toEqual([false, false, true]);
	});

	it("calls a line copied from a file that still holds it new, since git calls none moved", async () => {
		const from = commit({ "kept.ts": twenty("kept") });
		expect(await newIn(from, commit({ "copy.ts": twenty("kept") }), "copy.ts", 1)).toEqual([true]);
	});

	it("follows a line into a file git calls binary, by its text or an attribute, and reads that file's own changes", async () => {
		const from = commit({ ".gitattributes": "gen.ts -diff\n", "a.ts": lines("1", "evil(x);", "3"), "gen.ts": "g\n" });
		for (const [path, first] of [
			["run.ts", "// \0"],
			["gen.ts", "new"],
		] as const) {
			const to = commit({ "a.ts": lines("1", "3"), [path]: lines(first, "evil(x);") });
			expect(await changed("lost", from, to, "a.ts", [1, 3])).toEqual([[]]);
			expect(await changed("gained", from, to, path, [1, 9])).toEqual([[1]]);
			gitIn(repo, "reset", "--quiet", "--hard", from);
		}
	});

	it("says nothing of a commit the clone lacks", async () => {
		const held = commit({ "a.ts": "a\n" });
		const absent = "0123456789".repeat(4);
		for (const sides of [
			{ from: absent, to: held },
			{ from: held, to: absent },
			{ from: "--output=x", to: held },
		])
			expect(await ChangedLines.between(repo, sides)).toBeUndefined();
	});

	it("says nothing of a change past its size, and reads one at it", async () => {
		const from = commit({ "a.ts": "a\n" });
		const to = commit({ "a.ts": lines("a", "b") });
		const reads = async (maxBytes: number) =>
			(await ChangedLines.between(repo, { from, to, maxBytes })) !== undefined;
		let [size, short] = [4096, 0];
		while (size - short > 1) {
			const middle = Math.floor((size + short) / 2);
			if (await reads(middle)) size = middle;
			else short = middle;
		}
		expect([await reads(size - 1), await reads(size)]).toEqual([false, true]);
		expect(
			(await ChangedLines.between(repo, { from, to, maxBytes: size }))!.gained("a.ts", {
				startLine: 1,
				endLine: 9,
			}),
		).toEqual([2]);
	});

	it("reads no text of a line as git's own, and a path git would quote", async () => {
		const path = 'odd "né\tme @@ -1 +9 @@.ts';
		const from = commit({ "a.ts": "a\n", [path]: "a\n", "z.ts": "z\n" });
		const spoof = ["@@ -1 +90 @@", "diff --git a/x b/x", "\u001b[36m+moved?", "\\ No newline at end of file"];
		const to = commit({ "a.ts": lines("a", ...spoof), [path]: "a\nnew", "z.ts": lines("z", "last") });
		expect(await newIn(from, to, "a.ts", 1, 2, 3, 4, 5, 90)).toEqual([false, true, true, true, true, false]);
		expect(await newIn(from, to, path, 1, 2)).toEqual([false, true]);
		expect(await newIn(from, to, "z.ts", 1, 2)).toEqual([false, true]);
	});

	it("answers the same whatever colors and diff settings the clone has", async () => {
		const from = commit({ "old.ts": twenty("old"), "a.ts": lines("1", "gone", "2") });
		gitIn(repo, "mv", "old.ts", "moved.ts");
		const to = commit({ "a.ts": lines("1", "2", "new  ") });
		for (const [key, value] of [
			["color.diff.new", "cyan"],
			["color.diff.newMoved", "green"],
			["color.diff.old", "magenta"],
			["color.diff.oldMoved", "red"],
			["color.diff.meta", "bold"],
			["color.diff.plain", "white"],
			["color.diff.func", "blue"],
			["color.diff.frag", "bold yellow"],
			["diff.colorMoved", "no"],
			["diff.wsErrorHighlight", "all"],
			["diff.noprefix", "true"],
			["diff.renames", "copies"],
		] as const)
			gitIn(repo, "config", key, value);
		expect(await newIn(from, to, "moved.ts", [1, 20])).toEqual([false]);
		expect(await changed("gained", from, to, "a.ts", [1, 3])).toEqual([[3]]);
		expect(await changed("lost", from, to, "a.ts", [1, 3])).toEqual([[2]]);
	});

	it("reads every file when one changed its type, whose change git prints in two parts", async () => {
		const from = commit({ "a.ts": "a\n", "m.ts": lines("m", "n"), "z.ts": "z\n" });
		rmSync(join(repo, "m.ts"));
		symlinkSync("a.ts", join(repo, "m.ts"));
		const to = commit({ "a.ts": lines("a", "new"), "z.ts": lines("z", "last") });
		expect(await newIn(from, to, "a.ts", 1, 2)).toEqual([false, true]);
		expect(await newIn(from, to, "z.ts", 1, 2)).toEqual([false, true]);
		expect(await changed("gained", from, to, "m.ts", [1, 9])).toEqual([[1]]);
		expect(await changed("lost", from, to, "m.ts", [1, 9])).toEqual([[1, 2]]);
	});

	it("reads the lines after a last line that had no newline, whatever color git's note of it has", async () => {
		const from = commit({ "a.ts": "1\nold" });
		const to = commit({ "a.ts": lines("1", "guard();", "more();") });
		expect(await newIn(from, to, "a.ts", 1, 2, 3, 4)).toEqual([false, true, true, false]);
		gitIn(repo, "config", "color.diff.context", "white");
		expect(await newIn(from, to, "a.ts", 1, 2, 3, 4)).toEqual([false, true, true, false]);
	});

	it("counts a line deleted where moved ones took its place", async () => {
		const from = commit({ "a.ts": lines("ok();", "evil(x);", "done();"), "b.ts": lines("b", "sanitize(x);") });
		const to = commit({ "a.ts": lines("ok();", "sanitize(x);", "done();"), "b.ts": "b\n" });
		expect(await changed("lost", from, to, "a.ts", [1, 3])).toEqual([[2]]);
		expect(await changed("gained", from, to, "a.ts", [1, 3])).toEqual([[]]);
	});

	it("reads no attributes a commit or the checkout holds, though git refuses a diff under some", async () => {
		const refused = "* whitespace=indent-with-non-tab,tab-in-indent\n";
		const from = commit({ ".gitattributes": refused, "a.ts": "a\n" });
		const to = commit({ "a.ts": "b\n" });
		expect(await changed("gained", from, to, "a.ts", 1)).toEqual([[1]]);
	});

	it("reads the same lines whatever diff options the environment gives git", async () => {
		const from = commit({ "a.ts": lines("1", "2", "3") });
		const to = commit({ "a.ts": lines("1", "two", "3") });
		vi.stubEnv("GIT_DIFF_OPTS", "--unified=3");
		expect(await changed("gained", from, to, "a.ts", [1, 9])).toEqual([[2]]);
		expect(await changed("lost", from, to, "a.ts", [1, 9])).toEqual([[2]]);
	});

	it("says nothing when git runs past its deadline", async () => {
		const [from, to] = [commit({ "a.ts": "a\n" }), commit({ "a.ts": "b\n" })];
		// A stand-in for git, first on PATH, that never answers in time and ends by itself.
		const bin = temporaryDirectory();
		try {
			writeFileSync(join(bin, "git"), "#!/bin/sh\nexec sleep 20\n", { mode: 0o755 });
			vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
			expect(await ChangedLines.between(repo, { from, to, deadlineMs: 100 })).toBeUndefined();
		} finally {
			removeDirectory(bin);
		}
	});

	it("throws when git cannot start", async () => {
		const sides = { from: "1".repeat(40), to: "2".repeat(40) };
		await expect(ChangedLines.between(`${repo}/absent`, sides)).rejects.toMatchObject({ code: "gitUnavailable" });
	});
});
