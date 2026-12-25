import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commit, createRepository, removeRepository } from "../../pipeline/test/fixtures/repo.ts";
import { main } from "../src/main.ts";

let repo: string;
let outside: string;

beforeEach(() => {
	outside = realpathSync(mkdtempSync(join(tmpdir(), "melian-refused-remote-")));
	repo = createRepository();
	commit(repo, { "melian.yaml": "trust:\n  writers: true\n" });
	vi.stubEnv("MELIAN_STATE_DIR", join(outside, "state"));
	vi.stubEnv("XDG_CONFIG_HOME", outside);
});

afterEach(() => {
	vi.unstubAllEnvs();
	removeRepository(repo);
	rmSync(outside, { recursive: true, force: true });
});

// Every command that names a repository from its origin, or a store from its remote.
describe("a remote refused for the credential it holds", { timeout: 60_000 }, () => {
	it.each([
		[["review", "#7"]],
		[["review", "#7", "--owed-from", "git:origin"]],
		[["coverage", "#7", "--records", "git:origin"]],
		[["coverage", "HEAD...HEAD", "--records", "git:origin", "--plan", "plan.json"]],
		[["findings", "#7"]],
		[["publish", "#7"]],
		[["dismiss", "#7", "a".repeat(16), "--kind", "false-positive", "--reason", "r"]],
		[["telemetry", "#7"]],
		[["mutants", "list", "#7"]],
		[["compare", "#7"]],
		[["compare", "refresh", "#7"]],
		[
			[
				"records",
				"relay",
				"#7",
				"--from",
				"dir:out",
				"--expect-base",
				"a".repeat(40),
				"--expect-head",
				"b".repeat(40),
			],
		],
		[["doctor"]],
	])("is never printed with its password by melian %j", async (args) => {
		execFileSync("git", ["remote", "add", "origin", "oauth2:secret-token@github.com:acme/app"], { cwd: repo });
		let printed = "";
		const print = (text: string) => {
			printed += text;
		};
		const env = { ...process.env, GITHUB_TOKEN: "test", GIT_SSH_COMMAND: "false" };
		await main(
			args.map((arg) => (arg === "plan.json" ? join(outside, arg) : arg)),
			{ cwd: repo, env, color: false, stdout: print, stderr: print },
		);

		expect(printed).not.toBe("");
		expect(printed).not.toContain("secret-token");
	});
});
