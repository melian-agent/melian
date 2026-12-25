import { Changeset, LineMap, movedPaths, searchRevision, searchRevisionFiles } from "@melian-agent/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { gitIn, isolatedGitEnv, removeDirectory, temporaryDirectory, writeFiles } from "./fixtures/repo.ts";

let repo: string;

beforeEach(() => {
	for (const [key, value] of Object.entries(isolatedGitEnv)) vi.stubEnv(key, value);
	repo = temporaryDirectory();
});

afterEach(() => {
	vi.unstubAllEnvs();
	removeDirectory(repo);
});

const tip = (ref: string) => gitIn(repo, "rev-parse", ref).trim();
const commit = (files: Record<string, string>) => {
	writeFiles(repo, files);
	gitIn(repo, "add", "--all");
	gitIn(repo, "commit", "--quiet", "-m", "commit");
};
const body = (value: string) => Array.from({ length: 12 }, (_, i) => `export const v${i} = ${value};\n`).join("");

// No `.gitattributes` a repository holds decides what Melian reads, in either of git's object formats.
describe.each(["sha1", "sha256"])("a repository's .gitattributes, in a %s repository", (format) => {
	beforeEach(() => {
		gitIn(repo, "init", "--quiet", "--initial-branch=main", `--object-format=${format}`);
	});

	it("hides no line of a change", async () => {
		commit({ "a.ts": body("1"), ".gitattributes": "*.ts -diff\n" });
		gitIn(repo, "checkout", "--quiet", "-b", "feature");
		commit({ "a.ts": body("2") });

		const { revision } = await Changeset.resolve(repo, "main...feature");

		expect(revision.files).toMatchObject([{ path: "a.ts", binary: false }]);
		expect(revision.files[0]!.hunks).toHaveLength(1);
	});

	it("hides nothing from a search, a line map or a rename", async () => {
		commit({ "a.ts": body("1"), ".gitattributes": "*.ts -diff\n" });
		const from = tip("HEAD");
		commit({ "a.ts": `// first\n${body("1")}` });
		const to = tip("HEAD");
		gitIn(repo, "mv", "a.ts", "b.ts");
		commit({ "b.ts": `// first\n// second\n${body("1")}` });
		const search = { pattern: "v11" };

		expect((await searchRevision(repo, to, search)).matches).toMatchObject([{ path: "a.ts", line: 13 }]);
		expect(await searchRevisionFiles(repo, to, search, ["a.ts"])).toMatchObject([
			{ path: "a.ts", matches: [{ line: 13 }] },
		]);
		expect(await searchRevisionFiles(repo, to, { pattern: "absent" }, ["a.ts"])).toEqual([
			{ path: "a.ts", matches: [], truncated: false },
		]);
		const map = await LineMap.between(repo, { from, to, path: "a.ts" });
		expect(map.map({ startLine: 5, endLine: 6 })).toEqual({ startLine: 6, endLine: 7 });
		expect([...((await movedPaths(repo, to, tip("HEAD"))) ?? [])]).toEqual([["a.ts", "b.ts"]]);
	});

	it("still reads a file as binary by its content", async () => {
		commit({ "a.ts": body("1") });
		gitIn(repo, "checkout", "--quiet", "-b", "feature");
		commit({ "a.ts": "one\0two\n", ".gitattributes": "*.ts diff\n" });

		expect((await Changeset.resolve(repo, "main...feature")).revision.files).toMatchObject([
			{ path: ".gitattributes" },
			{ path: "a.ts", binary: true, hunks: [] },
		]);
	});
});
