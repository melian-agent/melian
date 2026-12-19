import * as childProcess from "node:child_process";
import { execFileSync } from "node:child_process";
import { chmodSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Changeset, ChangesetError, TreeEntries } from "@melian-agent/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	gitIn,
	isolatedGitEnv,
	lines,
	rejection,
	removeDirectory,
	temporaryDirectory,
	writeFiles,
} from "./fixtures/repo.ts";

vi.mock("node:child_process", async (original) => ({ ...(await original<typeof childProcess>()) }));

let repo: string;

beforeEach(() => {
	for (const [key, value] of Object.entries(isolatedGitEnv)) vi.stubEnv(key, value);
	repo = temporaryDirectory();
	gitIn(repo, "init", "--quiet", "--initial-branch=main");
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	removeDirectory(repo);
});

function commit(message: string): string {
	gitIn(repo, "add", "--all");
	gitIn(repo, "commit", "--quiet", "--allow-empty", "-m", message);
	return gitIn(repo, "rev-parse", "HEAD");
}

describe("TreeEntries.at", () => {
	it("names each requested path's mode and object as the commit's tree holds it", async () => {
		writeFiles(repo, { "a.txt": lines("a"), "dir/b.sh": lines("b"), "c*.txt": lines("star"), "cd.txt": lines("cd") });
		chmodSync(join(repo, "dir/b.sh"), 0o755);
		symlinkSync("a.txt", join(repo, "link"));
		const head = commit("files");
		gitIn(repo, "update-index", "--add", "--cacheinfo", `160000,${head},vendor/sub`);
		gitIn(repo, "commit", "--quiet", "-m", "gitlink");
		const withLink = gitIn(repo, "rev-parse", "HEAD");

		const entries = await TreeEntries.at(repo, withLink, [
			"a.txt",
			"dir/b.sh",
			"link",
			"vendor/sub",
			"c*.txt",
			"gone",
		]);

		expect(entries.commit).toBe(withLink);
		expect(entries.get("a.txt")).toEqual({
			path: "a.txt",
			mode: "100644",
			oid: gitIn(repo, "rev-parse", `${withLink}:a.txt`),
		});
		expect(entries.get("dir/b.sh")).toEqual({
			path: "dir/b.sh",
			mode: "100755",
			oid: gitIn(repo, "rev-parse", `${withLink}:dir/b.sh`),
		});
		expect(entries.get("link")).toEqual({
			path: "link",
			mode: "120000",
			oid: gitIn(repo, "rev-parse", `${withLink}:link`),
		});
		expect(entries.get("vendor/sub")).toEqual({ path: "vendor/sub", mode: "160000", oid: head });
		expect(entries.get("c*.txt")?.oid).toBe(gitIn(repo, "rev-parse", `${withLink}:c*.txt`));
		expect(entries.get("cd.txt")).toBeNull();
		expect(entries.get("gone")).toBeNull();
	});

	it("keeps only the paths asked for, not what a directory pathspec lists", async () => {
		writeFiles(repo, { "dir/one.txt": lines("1"), "dir/two.txt": lines("2") });
		const head = commit("dir");

		const entries = await TreeEntries.at(repo, head, ["dir"]);

		expect(entries.get("dir")?.mode).toBe("040000");
		expect(entries.get("dir/one.txt")).toBeNull();
	});

	it("reads a directory asked for beside a path inside it", async () => {
		writeFiles(repo, { "dir/one.txt": lines("1") });
		const head = commit("dir");

		const entries = await TreeEntries.at(repo, head, ["dir", "dir/one.txt"]);

		expect(entries.get("dir")).toEqual({ path: "dir", mode: "040000", oid: gitIn(repo, "rev-parse", `${head}:dir`) });
		expect(entries.get("dir/one.txt")?.oid).toBe(gitIn(repo, "rev-parse", `${head}:dir/one.txt`));
	});

	it("keeps none of what a pathspec ending in a slash lists inside the directory", async () => {
		writeFiles(repo, { "dir/one.txt": lines("1") });
		const head = commit("dir");

		const entries = await TreeEntries.at(repo, head, ["dir/"]);

		expect(entries.get("dir/one.txt")).toBeNull();
		expect(entries.get("dir/")).toBeNull();
	});

	it("reads every path when there are more than one call's worth", async () => {
		const files: Record<string, string> = {};
		for (let index = 0; index < 501; index++) files[`f${index}.txt`] = lines(String(index));
		writeFiles(repo, files);
		const head = commit("many");

		const entries = await TreeEntries.at(repo, head, Object.keys(files));

		expect(entries.get("f0.txt")?.oid).toBe(gitIn(repo, "rev-parse", `${head}:f0.txt`));
		expect(entries.get("f499.txt")?.oid).toBe(gitIn(repo, "rev-parse", `${head}:f499.txt`));
		expect(entries.get("f500.txt")?.oid).toBe(gitIn(repo, "rev-parse", `${head}:f500.txt`));
	});

	it("puts 500 paths on one command line, and 501 on two", async () => {
		writeFiles(repo, { "a.txt": lines("a") });
		const head = commit("a");
		const spawn = vi.spyOn(childProcess, "spawn");
		const listings = () => spawn.mock.calls.filter(([, args]) => args?.includes("ls-tree")).length;
		const paths = Array.from({ length: 501 }, (_, index) => `f${index}.txt`);

		await TreeEntries.at(repo, head, paths.slice(0, 500));
		expect(listings()).toBe(1);

		await TreeEntries.at(repo, head, paths);
		expect(listings()).toBe(3);
	});

	it("reads every path when their bytes pass what one command line may carry", async () => {
		const blob = execFileSync("git", ["hash-object", "-w", "--stdin"], { cwd: repo, input: "x\n" }).toString().trim();
		// Over 4 KiB each, so 500 of them pass Linux's 2 MiB for a command line.
		const directory = `${"d".repeat(254)}/`.repeat(17);
		const paths = Array.from({ length: 500 }, (_, index) => `${directory}f${index}`);
		execFileSync("git", ["update-index", "--add", "--index-info"], {
			cwd: repo,
			input: paths.map((path) => `100644 ${blob}\t${path}\n`).join(""),
		});
		gitIn(repo, "commit", "--quiet", "-m", "long paths");
		const head = gitIn(repo, "rev-parse", "HEAD");

		const entries = await TreeEntries.at(repo, head, paths);

		expect(paths.filter((path) => entries.get(path)?.oid !== blob).length).toBe(0);
	});

	it("puts paths of 128 KiB, a NUL after each, on one command line, and a byte more on two", async () => {
		writeFiles(repo, { "a.txt": lines("a") });
		const head = commit("a");
		const spawn = vi.spyOn(childProcess, "spawn");
		const listings = () => spawn.mock.calls.filter(([, args]) => args?.includes("ls-tree")).length;

		await TreeEntries.at(repo, head, ["a".repeat(65_535), "b".repeat(65_535)]);
		expect(listings()).toBe(1);

		await TreeEntries.at(repo, head, ["a".repeat(65_535), "b".repeat(65_536)]);
		expect(listings()).toBe(3);

		await TreeEntries.at(repo, head, ["a".repeat(65_535), "b".repeat(65_535), "c"]);
		expect(listings()).toBe(5);
	});

	it("counts a path's bytes, not its characters, against a command line's bound", async () => {
		writeFiles(repo, { "a.txt": lines("a") });
		const head = commit("a");
		const spawn = vi.spyOn(childProcess, "spawn");
		const listings = () => spawn.mock.calls.filter(([, args]) => args?.includes("ls-tree")).length;
		// 65,535 bytes in 32,768 characters: \u00e9 takes two bytes in UTF-8.
		const wide = `${"\u00e9".repeat(32_767)}a`;

		await TreeEntries.at(repo, head, [wide, "b".repeat(65_535)]);
		expect(listings()).toBe(1);

		await TreeEntries.at(repo, head, [wide, "b".repeat(65_536)]);
		expect(listings()).toBe(3);
	});

	it("throws ChangesetError when git cannot be started for the paths", async () => {
		writeFiles(repo, { "a.txt": lines("a") });
		const head = commit("a");
		vi.spyOn(childProcess, "spawn").mockImplementationOnce(() => {
			throw Object.assign(new Error("spawn E2BIG"), { code: "E2BIG" });
		});

		const error = await rejection(TreeEntries.at(repo, head, ["a.txt"]), ChangesetError);

		expect(error.code).toBe("gitFailed");
		expect(error.cause).toMatchObject({ code: "E2BIG" });
	});

	it("answers no entry and runs no git for no paths", async () => {
		const entries = await TreeEntries.at(repo, "0".repeat(40), []);

		expect(entries.get("anything")).toBeNull();
	});

	it("throws when git cannot read the commit", async () => {
		writeFiles(repo, { "a.txt": lines("a") });
		commit("a");

		const error = await rejection(TreeEntries.at(repo, "f".repeat(40), ["a.txt"]), ChangesetError);

		expect(error.code).toBe("gitFailed");
		expect(error.message).toMatch(/^git ls-tree failed: /);
	});
});

describe("Changeset.mergeBases", () => {
	beforeEach(() => {
		writeFiles(repo, { "shared.txt": lines("shared") });
		commit("root");
	});

	it("answers the one merge base of a three-dot range", async () => {
		const root = gitIn(repo, "rev-parse", "HEAD");
		gitIn(repo, "checkout", "--quiet", "-b", "feature");
		writeFiles(repo, { "feature.txt": lines("feature") });
		commit("feature");
		gitIn(repo, "checkout", "--quiet", "main");
		writeFiles(repo, { "main.txt": lines("main") });
		commit("main");

		const changeset = await Changeset.resolve(repo, "main...feature");

		expect(await changeset.mergeBases()).toEqual([root]);
	});

	it("answers every merge base of a criss-cross history, sorted", async () => {
		gitIn(repo, "checkout", "--quiet", "-b", "feature");
		writeFiles(repo, { "feature.txt": lines("feature") });
		const featureOne = commit("feature one");
		gitIn(repo, "checkout", "--quiet", "main");
		writeFiles(repo, { "main.txt": lines("main") });
		const mainOne = commit("main one");
		gitIn(repo, "merge", "--quiet", "--no-edit", featureOne);
		gitIn(repo, "checkout", "--quiet", "feature");
		gitIn(repo, "merge", "--quiet", "--no-edit", mainOne);

		const changeset = await Changeset.resolve(repo, "main...feature");

		expect(await changeset.mergeBases()).toEqual([featureOne, mainOne].sort());
	});

	it("reads each commit's own parents, never a grafts file's", async () => {
		const root = gitIn(repo, "rev-parse", "HEAD");
		gitIn(repo, "checkout", "--quiet", "-b", "feature");
		writeFiles(repo, { "feature.txt": lines("feature") });
		const feature = commit("feature");
		gitIn(repo, "checkout", "--quiet", "main");
		writeFiles(repo, { "main.txt": lines("main") });
		const main = commit("main");
		const changeset = await Changeset.resolve(repo, "main...feature");
		// The grafts file says the feature commit's parent is main's tip, which would make it the merge base.
		writeFileSync(join(repo, ".git", "info", "grafts"), `${feature} ${main}\n`);

		expect(gitIn(repo, "merge-base", "--all", "main", "feature")).toBe(main);
		expect(await changeset.mergeBases()).toEqual([root]);
	});

	it("resolves a three-dot range's base from each commit's own parents, never a grafts file's", async () => {
		const root = gitIn(repo, "rev-parse", "HEAD");
		gitIn(repo, "checkout", "--quiet", "-b", "feature");
		writeFiles(repo, { "feature.txt": lines("feature") });
		const feature = commit("feature");
		gitIn(repo, "checkout", "--quiet", "main");
		writeFiles(repo, { "main.txt": lines("main") });
		const main = commit("main");
		// The grafts file says main's tip descends from the feature commit, which would make the feature commit the base.
		writeFileSync(join(repo, ".git", "info", "grafts"), `${main} ${feature}\n`);

		const changeset = await Changeset.resolve(repo, "main...feature");

		expect(gitIn(repo, "merge-base", "main", "feature")).toBe(feature);
		expect(changeset.revision.base).toBe(root);
		expect(changeset.revision.paths()).toEqual(["feature.txt"]);
	});

	it("resolves a three-dot range's base and counts its merge bases from each commit's own parents, never a replacement's", async () => {
		const root = gitIn(repo, "rev-parse", "HEAD");
		gitIn(repo, "checkout", "--quiet", "-b", "feature");
		writeFiles(repo, { "feature.txt": lines("feature") });
		const feature = commit("feature");
		gitIn(repo, "checkout", "--quiet", "main");
		writeFiles(repo, { "main.txt": lines("main") });
		const main = commit("main");
		// The replacement shows main's tip with the feature commit as its parent, which would make the feature commit the base.
		const forged = gitIn(repo, "commit-tree", `${main}^{tree}`, "-p", feature, "-m", "forged");
		gitIn(repo, "replace", main, forged);

		const changeset = await Changeset.resolve(repo, "main...feature");

		expect(gitIn(repo, "merge-base", "main", "feature")).toBe(feature);
		expect(changeset.revision.base).toBe(root);
		expect(changeset.revision.paths()).toEqual(["feature.txt"]);
		expect(await changeset.mergeBases()).toEqual([root]);
	});

	it("answers the base commit alone for a two-dot range whose base is not an ancestor of its head", async () => {
		const root = gitIn(repo, "rev-parse", "HEAD");
		gitIn(repo, "checkout", "--quiet", "-b", "feature");
		writeFiles(repo, { "feature.txt": lines("feature") });
		commit("feature");
		gitIn(repo, "checkout", "--quiet", "main");
		writeFiles(repo, { "main.txt": lines("main") });
		const main = commit("main");

		const changeset = await Changeset.resolve(repo, "main..feature");

		expect(await changeset.mergeBases()).toEqual([main]);
		expect(main).not.toBe(root);
	});

	it("answers the base commit alone for a two-dot range", async () => {
		const root = gitIn(repo, "rev-parse", "HEAD");
		writeFiles(repo, { "next.txt": lines("next") });
		commit("next");

		const changeset = await Changeset.resolve(repo, `${root}..main`);

		expect(await changeset.mergeBases()).toEqual([root]);
	});

	it("follows the base side as it names a commit now", async () => {
		gitIn(repo, "checkout", "--quiet", "-b", "feature");
		writeFiles(repo, { "feature.txt": lines("feature") });
		const feature = commit("feature");
		gitIn(repo, "checkout", "--quiet", "main");
		const changeset = await Changeset.resolve(repo, "main...feature");
		gitIn(repo, "merge", "--quiet", "--ff-only", feature);

		expect(await changeset.mergeBases()).toEqual([feature]);
	});

	it("answers none when the base side has come to share no history with the head", async () => {
		gitIn(repo, "checkout", "--quiet", "-b", "feature");
		writeFiles(repo, { "feature.txt": lines("feature") });
		commit("feature");
		const changeset = await Changeset.resolve(repo, "main...feature");
		gitIn(repo, "checkout", "--quiet", "--orphan", "unrelated");
		const unrelated = commit("unrelated");
		gitIn(repo, "branch", "--force", "main", unrelated);

		expect(await changeset.mergeBases()).toEqual([]);
	});

	it("throws when the base side no longer names a commit", async () => {
		gitIn(repo, "checkout", "--quiet", "-b", "feature");
		writeFiles(repo, { "feature.txt": lines("feature") });
		commit("feature");
		gitIn(repo, "branch", "base", "main");
		const changeset = await Changeset.resolve(repo, "base...feature");
		gitIn(repo, "branch", "--delete", "--force", "base");

		const error = await rejection(changeset.mergeBases(), ChangesetError);

		expect(error.code).toBe("unknownRef");
	});

	// A git on PATH that answers only `merge-base` its own way, and runs the rest.
	it.each([
		["fails", "128", "", "fatal: bad object"],
		["fails silently", "128", "", ""],
		["exits 1 with a warning", "1", "", "warning: odd\\n"],
		["exits 1 with output", "1", "abc\\n", ""],
	])("throws when merge-base %s", async (_, code, stdout, stderr) => {
		gitIn(repo, "checkout", "--quiet", "-b", "feature");
		writeFiles(repo, { "feature.txt": lines("feature") });
		commit("feature");
		const changeset = await Changeset.resolve(repo, "main...feature");
		const bin = temporaryDirectory();
		const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
		writeFileSync(
			join(bin, "git"),
			`#!/bin/sh\ncase " $* " in *" merge-base "*) printf '${stdout}'; printf '${stderr}' >&2; exit ${code};; esac\nexec "${real}" "$@"\n`,
			{ mode: 0o755 },
		);
		vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
		try {
			expect((await rejection(changeset.mergeBases(), ChangesetError)).code).toBe("gitFailed");
		} finally {
			removeDirectory(bin);
		}
	});

	it("answers none when merge-base exits 1 with only whitespace on standard error", async () => {
		gitIn(repo, "checkout", "--quiet", "-b", "feature");
		writeFiles(repo, { "feature.txt": lines("feature") });
		commit("feature");
		const changeset = await Changeset.resolve(repo, "main...feature");
		const bin = temporaryDirectory();
		const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
		writeFileSync(
			join(bin, "git"),
			`#!/bin/sh\ncase " $* " in *" merge-base "*) printf '\\n' >&2; exit 1;; esac\nexec "${real}" "$@"\n`,
			{ mode: 0o755 },
		);
		vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
		try {
			expect(await changeset.mergeBases()).toEqual([]);
		} finally {
			removeDirectory(bin);
		}
	});
});
