import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RecordSource } from "../src/record-source.ts";
import { CliError } from "../src/repository.ts";

const pullRequest = (head: { owner: string; name: string } | undefined) => ({
	kind: "pullRequest" as const,
	repository: { owner: "Melian-Agent", name: "Example" },
	...(head === undefined ? {} : { head }),
});

describe("the store a review reads its owed files from", () => {
	let repo: string;

	beforeEach(() => {
		repo = mkdtempSync(join(tmpdir(), "melian-owed-store-"));
		const git = (...args: string[]) =>
			execFileSync("git", args, { cwd: repo, env: { ...process.env, GIT_CONFIG_COUNT: "0" } });
		git("init", "-q");
		git("remote", "add", "origin", "git@github.com:melian-agent/example.git");
		git("remote", "add", "other", "git@github.com:melian-agent/other.git");
		git("remote", "add", "plain", "https://gitlab.com/melian-agent/example.git");
		git("remote", "add", "anonymous", "git://github.com/melian-agent/example.git");
		git("remote", "add", "cleartext", "http://github.com/melian-agent/example.git");
		git("remote", "add", "quoted", "https://github.com/melian-agent/example.git?http://x");
		git("remote", "add", "anonymousShouted", "GIT://github.com/melian-agent/example.git");
		git("remote", "add", "shouted", "HTTP://github.com/melian-agent/example.git");
		git("remote", "add", "secure", "https://github.com/melian-agent/example.git");
		git("remote", "add", "shell", "ssh://git@github.com/melian-agent/example.git");
		git("remote", "add", "token", "https://oauth2:secret-token@github.com/melian-agent/example.git");
	});

	afterEach(() => rmSync(repo, { recursive: true, force: true }));

	const refusal = async (promise: Promise<unknown>) => {
		const error = await promise.then(
			() => undefined,
			(caught: unknown) => caught,
		);
		expect(error).toBeInstanceOf(CliError);
		return (error as CliError).message;
	};

	it("takes a git store whose remote is the pull request's own repository, in any case", async () => {
		const store = await RecordSource.owedBy(
			"git:origin",
			pullRequest({ owner: "melian-agent", name: "EXAMPLE" }),
			repo,
			repo,
		);
		expect(store.name).toBe("github:melian-agent/example");
	});

	it("refuses a git store whose remote is another repository", async () => {
		expect(
			await refusal(
				RecordSource.owedBy("git:other", pullRequest({ owner: "melian-agent", name: "example" }), repo, repo),
			),
		).toBe(
			"--owed-from git:other names github:melian-agent/other, not the pull request's own repository github:melian-agent/example",
		);
	});

	it.each([
		["anonymous", "git://"],
		["cleartext", "http://"],
		["shouted", "http://"],
		["anonymousShouted", "git://"],
	])("refuses a git store whose remote %s is %s, which authenticates no server", async (remote, scheme) => {
		expect(
			await refusal(
				RecordSource.owedBy(`git:${remote}`, pullRequest({ owner: "melian-agent", name: "example" }), repo, repo),
			),
		).toBe(
			`--owed-from git:${remote} reads over ${scheme}, which authenticates no server; name an https:// or ssh remote`,
		);
	});

	it("reads the scheme only at the start of a remote's URL", async () => {
		expect(
			await refusal(
				RecordSource.owedBy("git:quoted", pullRequest({ owner: "melian-agent", name: "example" }), repo, repo),
			),
		).toBe(
			"--owed-from git:quoted names no GitHub repository, so it cannot be the pull request's own repository github:melian-agent/example",
		);
	});

	it.each(["secure", "shell", "origin"])("takes a git store whose remote %s is https or ssh", async (remote) => {
		const store = await RecordSource.owedBy(
			`git:${remote}`,
			pullRequest({ owner: "melian-agent", name: "example" }),
			repo,
			repo,
		);
		expect(store.name).toBe("github:melian-agent/example");
	});

	it.each(["#", "?", "\\"])(
		"refuses a git store that git's configuration rewrites to another host behind %s@github.com",
		async (mark) => {
			execFileSync(
				"git",
				[
					"config",
					`url.https://evil.example${mark}@github.com/melian-agent/.insteadOf`,
					"https://github.com/melian-agent/",
				],
				{ cwd: repo, env: { ...process.env, GIT_CONFIG_COUNT: "0" } },
			);
			expect(
				await refusal(
					RecordSource.owedBy("git:secure", pullRequest({ owner: "melian-agent", name: "example" }), repo, repo),
				),
			).toBe(
				"--owed-from git:secure names no GitHub repository, so it cannot be the pull request's own repository github:melian-agent/example",
			);
		},
	);

	it("names an https store by its repository alone, though its remote holds a credential", async () => {
		const store = await RecordSource.owedBy(
			"git:token",
			pullRequest({ owner: "melian-agent", name: "example" }),
			repo,
			repo,
		);
		expect(store.name).toBe("github:melian-agent/example");
		expect(JSON.stringify(store.name)).not.toContain("secret-token");
	});

	it("refuses a git store whose remote names no GitHub repository", async () => {
		expect(
			await refusal(
				RecordSource.owedBy("git:plain", pullRequest({ owner: "melian-agent", name: "example" }), repo, repo),
			),
		).toBe(
			"--owed-from git:plain names no GitHub repository, so it cannot be the pull request's own repository github:melian-agent/example",
		);
	});

	it("refuses a pull request whose head is in another repository, for a dir store too", async () => {
		expect(
			await refusal(
				RecordSource.owedBy(
					`dir:${join(repo, "store")}`,
					pullRequest({ owner: "someone", name: "example" }),
					repo,
					repo,
				),
			),
		).toBe(
			"--owed-from reads a pull request whose head is in its own repository, and this head is in someone/example",
		);
	});

	it("refuses a pull request whose head names no repository", async () => {
		expect(await refusal(RecordSource.owedBy("git:origin", pullRequest(undefined), repo, repo))).toBe(
			"--owed-from reads a pull request whose head is in its own repository, and the provider names no repository for this head",
		);
	});

	it("takes a dir store for a pull request whose head is in its own repository", async () => {
		const store = await RecordSource.owedBy(
			"dir:store",
			pullRequest({ owner: "melian-agent", name: "example" }),
			repo,
			repo,
		);
		expect(store.name).toBe(`dir:${join(repo, "store")}`);
	});

	it("opens no git store for a dir one", async () => {
		const store = await RecordSource.resolve("dir:store", repo, repo);
		await expect(store.open(repo, {})).rejects.toThrow(new RangeError("dir:store is no git store"));
	});

	it("takes a dir store for a range", async () => {
		const store = await RecordSource.owedBy("dir:store", { kind: "range" }, repo, repo);
		expect(store.kind).toBe("dir");
	});

	it("refuses a git store for a range", async () => {
		expect(await refusal(RecordSource.owedBy("git:origin", { kind: "range" }, repo, repo))).toBe(
			"a range reads its owed files from a dir: store alone; a git store holds a pull request's records",
		);
	});
});
