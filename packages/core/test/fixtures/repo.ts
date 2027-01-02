import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { RepositorySource } from "@melian-agent/core";
import { expect } from "vitest";

// Isolates git from the developer's own configuration, such as commit signing or a different diff algorithm.
// Automatic maintenance is off: after a commit, newer git can pack the objects a test is about to delete. Git drops this
// setting for the repository a push writes into, which needs its own, as packages/state-git/test/fixtures/remote.ts has.
export const isolatedGitEnv = {
	GIT_CONFIG_GLOBAL: "/dev/null",
	GIT_CONFIG_NOSYSTEM: "1",
	GIT_CONFIG_COUNT: "1",
	GIT_CONFIG_KEY_0: "maintenance.auto",
	GIT_CONFIG_VALUE_0: "false",
	GIT_AUTHOR_NAME: "Melian Test",
	GIT_AUTHOR_EMAIL: "test@melian.invalid",
	GIT_COMMITTER_NAME: "Melian Test",
	GIT_COMMITTER_EMAIL: "test@melian.invalid",
};

export function temporaryDirectory(): string {
	return realpathSync(mkdtempSync(join(tmpdir(), "melian-core-")));
}

export function removeDirectory(path: string): void {
	// A process a test started, such as git's detached maintenance, can add a file here after rmSync lists the directory.
	// Node's maxRetries repeats only the last rmdir, which then fails every time, so start the removal over instead.
	for (let attempt = 1; ; attempt++) {
		try {
			rmSync(path, { recursive: true, force: true });
			return;
		} catch (error) {
			if (attempt === 5 || (error as NodeJS.ErrnoException).code !== "ENOTEMPTY") throw error;
			Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100 * attempt);
		}
	}
}

export function writeFiles(root: string, files: Record<string, string | Buffer>): void {
	for (const [path, content] of Object.entries(files)) {
		mkdirSync(dirname(join(root, path)), { recursive: true });
		writeFileSync(join(root, path), content);
	}
}

export function lines(...content: string[]): string {
	return `${content.join("\n")}\n`;
}

export function gitIn(root: string, ...args: string[]): string {
	return execFileSync("git", args, { cwd: root, env: { ...process.env, ...isolatedGitEnv }, encoding: "utf8" }).trim();
}

export const sourceKinds = ["worktree", "revision"] as const;

// The working tree, or a commit of everything in it, so that one test body exercises both sources on the same files.
export function sourceFor(root: string, kind: (typeof sourceKinds)[number]): RepositorySource {
	if (kind === "worktree") return { kind };
	gitIn(root, "add", "--all");
	gitIn(root, "commit", "--quiet", "--allow-empty", "-m", "snapshot");
	return { kind: "revision", commit: gitIn(root, "rev-parse", "HEAD") };
}

// Resolves to the error a promise rejects with, failing the test unless it rejects with an instance of `type`.
export async function rejection<E extends Error>(
	promise: Promise<unknown>,
	type: abstract new (...args: never[]) => E,
): Promise<E> {
	const error = await promise.then(
		() => undefined,
		(error: unknown) => error,
	);
	expect(error).toBeInstanceOf(type);
	return error as E;
}
