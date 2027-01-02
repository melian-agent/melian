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

export async function needTags(root: string, env: NodeJS.ProcessEnv): Promise<TestTagDefinition[]> {
	const ci = inCi(env);
	return Promise.all(
		testNeeds.map(async ({ name, what, present }) => ({
			name,
			description: what,
			...(ci || present === undefined || (await answers(() => present(root))) ? {} : { skip: true }),
		})),
	);
}

export interface RunTest {
	readonly fullName: string;
	readonly tags: readonly string[];
	readonly state: string;
}

export interface Selection {
	// The needs this place was found to lack, so a test that names several is listed under one it lacks.
	readonly missing?: ReadonlySet<string>;
	readonly name?: RegExp | undefined;
	readonly tags?: readonly string[] | undefined;
}

// Each test the run was asked for and skipped for a need, under that need's name.
export function unable(tests: readonly RunTest[], { missing, name, tags }: Selection): Map<string, string[]> {
	const found = new Map<string, string[]>();
	// A tags filter is the caller's own word on what to leave out.
	if (tags !== undefined) return found;
	for (const test of tests) {
		const needs = test.tags.filter((tag) => tag.startsWith("needs-"));
		const need = needs.find((tag) => missing?.has(tag)) ?? needs[0];
		if (need === undefined || test.state !== "skipped" || name?.test(test.fullName) === false) continue;
		found.set(need, [...(found.get(need) ?? []), test.fullName]);
	}
	return found;
}

export function renderUnable(found: ReadonlyMap<string, readonly string[]>, named: boolean): string {
	const lines = [...found].map(([need, tests]) => {
		const what = testNeeds.find(({ name }) => name === need)?.what ?? need;
		const more = tests.length > 3 ? `; and ${tests.length - 3} more` : "";
		return `- ${need}, ${what}: ${tests.slice(0, 3).join("; ")}${more}`;
	});
	const end = named
		? "This run exits 125, which a reviewer reads as showing nothing. To run a test that needs none of these, name it with -t."
		: "The run was of the whole suite, so its exit code is that of the tests that ran.";
	return ["Some tests could not run here, for want of what each needs:", ...lines, end].join("\n");
}

// A global setup, since --reporter on the command line replaces every reporter a configuration names.
export default function setup({ vitest }: TestProject) {
	if (inCi(process.env)) return undefined;
	return () => {
		const { testNamePattern, tagsFilter } = vitest.config;
		// Vitest keeps the files a run was asked for here, and types it for itself alone.
		const files = (vitest as unknown as { readonly filenamePattern?: readonly string[] }).filenamePattern;
		const missing = new Set(vitest.config.tags.filter(({ skip }) => skip).map(({ name }) => name));
		const tests = vitest.state
			.getTestModules()
			.flatMap((module) => [...module.children.allTests()])
			.map((test) => ({ fullName: test.fullName, tags: test.tags, state: test.result().state }));
		const found = unable(tests, { missing, name: testNamePattern, tags: tagsFilter });
		if (found.size === 0) return;
		const named = files !== undefined || testNamePattern !== undefined;
		console.error(renderUnable(found, named));
		if (named && !process.exitCode) process.exitCode = 125;
	};
}
