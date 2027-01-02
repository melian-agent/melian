import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { gitIn as pipelineGitIn } from "../../pipeline/test/fixtures/repo.ts";
import { gitIn, removeDirectory, temporaryDirectory, writeFiles } from "./fixtures/repo.ts";

let repo: string;
beforeEach(() => {
	repo = temporaryDirectory();
	gitIn(repo, "init", "--quiet");
	// The setting git itself counts loose objects by, so that two in one folder would be packed after any commit.
	gitIn(repo, "config", "gc.auto", "1");
	gitIn(repo, "config", "gc.autoDetach", "false");
});
afterEach(() => {
	vi.unstubAllEnvs();
	removeDirectory(repo);
});

// A test that makes an object unreadable deletes its loose file, which does nothing once git has packed it.
it.each([
	["core", gitIn],
	["pipeline", pipelineGitIn],
])("the %s fixture commits without git packing what it wrote", (_, git) => {
	for (let commit = 0; commit < 4; commit++) {
		writeFiles(repo, Object.fromEntries(Array.from({ length: 200 }, (_, n) => [`${commit}-${n}`, `${commit} ${n}`])));
		git(repo, "add", "--all");
		git(repo, "commit", "--quiet", "-m", "more");
	}
	const counted = Object.fromEntries(
		git(repo, "count-objects", "-v")
			.split("\n")
			.map((line) => line.split(": ")),
	);
	expect(counted).toMatchObject({ packs: "0", "in-pack": "0" });
	expect(Number(counted.count)).toBeGreaterThan(800);
});
