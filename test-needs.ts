import { spawnSync } from "node:child_process";
import { lookup } from "node:dns/promises";
import { accessSync, constants, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir, userInfo } from "node:os";
import { join, sep } from "node:path";
import type { TestTagDefinition } from "vitest/config";
import type { TestProject } from "vitest/node";

// What a test can need and a probe or a workspace can lack, by docs/decisions/2027-01-02-a-test-names-what-it-needs.md.
// Each check looks for the thing itself, never for a sandbox, so a new kind of place needs no new check.
export interface TestNeed {
	readonly name: `needs-${string}`;
	readonly what: string;
	// Absent where only the test's own file can tell, which then skips itself.
	readonly present?: (root: string) => boolean | Promise<boolean>;
}

const answers = async (check: () => unknown): Promise<boolean> => {
	try {
		return (await check()) !== false;
	} catch {
		return false;
	}
};

export const testNeeds: readonly TestNeed[] = [
	{
		name: "needs-git-checkout",
		what: "the repository's own .git, which a copy of its files does not have",
		present: (root) => {
			const top = spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd: root, encoding: "utf8" });
			// A refusal prints no path, and an empty one resolves to the working directory.
			return top.status === 0 && realpathSync(top.stdout.trim()) === realpathSync(root);
		},
	},
	{
		name: "needs-own-packages",
		what: "packages installed in this checkout's node_modules, not links into another's",
		present: (root) => realpathSync(join(root, "node_modules", "vitest")).startsWith(realpathSync(root) + sep),
	},
	{
		name: "needs-writable-checkout",
		what: "to write in this checkout's node_modules",
		present: (root) => accessSync(join(root, "node_modules"), constants.W_OK) === undefined,
	},
	{
		name: "needs-local-sockets",
		what: "to listen on a socket file",
		present: async () => {
			const directory = mkdtempSync(join(tmpdir(), "melian-needs-"));
			const server = createServer();
			try {
				await new Promise<void>((resolve, reject) => {
					server.once("error", reject).listen(join(directory, "s"), resolve);
				});
				return true;
			} finally {
				server.close();
				rmSync(directory, { recursive: true, force: true });
			}
		},
	},
	{
		name: "needs-host-files",
		what: "the host's /etc, which names localhost and this user",
		present: async () => userInfo().homedir !== "" && (await lookup("localhost")).address !== "",
	},
	{
		name: "needs-host-programs",
		what: "npm and which on the PATH",
		present: () => spawnSync("which", ["npm"]).status === 0,
	},
	{ name: "needs-sandbox", what: "a sandbox of its own, which cannot start here" },
];

// CI must run every test, so there a need counts as met and a test that lacks it fails. No sandbox passes CI on.
const inCi = (env: NodeJS.ProcessEnv) => (env.CI ?? "") !== "";

declare module "vitest" {
	interface TaskMeta {
		// The need this place lacks, which test-needs-runner.ts skips the test for when the run was asked for it.
		unmetNeed?: string;
		skippedFor?: string;
	}
}

// What a file that checks a need itself gives its tests as `meta`.
export const unmet = (need: string, absent: boolean) => (absent ? { unmetNeed: need } : {});

export async function needTags(
	root: string,
	env: NodeJS.ProcessEnv,
	needs: readonly TestNeed[] = testNeeds,
): Promise<TestTagDefinition[]> {
	const ci = inCi(env);
	return Promise.all(
		needs.map(async ({ name, what, present }) => ({
			name,
			description: what,
			meta: unmet(name, !ci && present !== undefined && !(await answers(() => present(root)))),
		})),
	);
}

// What a run that named its tests ends with: its own failure where it has one, and otherwise 125.
const ending = (named: boolean, failed: boolean) => {
	if (!named) return "The run was of the whole suite, so its exit code is that of the tests that ran.";
	if (failed) return "The run failed for another reason, above, and exits with that.";
	return "So this run exits 125, which a reviewer reads as showing nothing. To run a test that needs none of these, name it with -t.";
};

export function renderUnable(tests: readonly { readonly name: string; readonly need: string }[], end: string): string {
	const shown = (name: string) =>
		name.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (each) => `\\u{${each.codePointAt(0)!.toString(16)}}`);
	const lines = [...Map.groupBy(tests, ({ need }) => need)].map(([need, found]) => {
		const what = testNeeds.find(({ name }) => name === need)?.what ?? need;
		const more = found.length > 3 ? `; and ${found.length - 3} more` : "";
		return `- ${need}, ${what}: ${found
			.slice(0, 3)
			.map(({ name }) => shown(name))
			.join("; ")}${more}`;
	});
	return ["Some tests could not run here, for want of what each needs:", ...lines, end].join("\n");
}

// A global setup, since --reporter on the command line replaces every reporter a configuration names.
export default function setup({ vitest }: TestProject) {
	if (inCi(process.env)) return undefined;
	// Vitest forgets these once it has run.
	const { related, changed } = vitest.config;
	return () => {
		const { testNamePattern, tagsFilter } = vitest.config;
		// Vitest keeps the files a run was asked for here, and types it for itself alone.
		const files = (vitest as unknown as { readonly filenamePattern?: readonly string[] }).filenamePattern;
		const found = vitest.state
			.getTestModules()
			.flatMap((module) => [...module.children.allTests()])
			.flatMap((test) => {
				const need = test.meta().skippedFor;
				return need === undefined ? [] : [{ name: test.fullName, need }];
			});
		if (found.length === 0) return;
		const named = [files, testNamePattern, tagsFilter, related, changed || undefined].some(
			(each) => each !== undefined,
		);
		console.error(renderUnable(found, ending(named, Boolean(process.exitCode))));
		if (named && !process.exitCode) process.exitCode = 125;
	};
}
