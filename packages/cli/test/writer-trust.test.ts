import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { Changeset } from "@melian-agent/core";
import { createGitHubProvider } from "@melian-agent/github";
import * as Pipeline from "@melian-agent/pipeline";
import { NpmSource, ToolCache, ToolProvisioning } from "@melian-agent/pipeline";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeGitHub } from "../../github/test/fixtures/fake-github.ts";
import { moveTo, pullRequestState } from "../../github/test/fixtures/scenario.ts";
import { fakeMutationProcesses } from "../../pipeline/test/fixtures/mutation-process.ts";
import { baseAndHead, fakeTool, gitIn, isolatedGitEnv, writeFiles } from "../../pipeline/test/fixtures/repo.ts";
import { emptyVitestInstall } from "../../pipeline/test/fixtures/vitest-listing.ts";
import * as commands from "../src/commands.ts";
import { review } from "../src/commands.ts";
import { main } from "../src/main.ts";
import { RecordSource } from "../src/record-source.ts";
import * as targets from "../src/target.ts";

let repo: string;
let calls: string;

// Who each review is told vouches for the head, which decides how the head's package configuration applies.
const writers = vi.hoisted(() => [] as unknown[]);
const failExport = vi.hoisted(() => vi.fn());
const sources = vi.hoisted(() => [] as unknown[]);

vi.mock("@melian-agent/pipeline", async (importOriginal) => {
	const actual = await importOriginal<typeof Pipeline>();
	return {
		...actual,
		exportStatic: async (...args: Parameters<typeof actual.exportStatic>) => {
			await actual.exportStatic(...args);
			failExport(args[0]);
		},
		reviewChangeset: (options: Parameters<typeof actual.reviewChangeset>[0]) => {
			writers.push(options.writer);
			return actual.reviewChangeset(options);
		},
		openReviewHarness: (...args: Parameters<typeof actual.openReviewHarness>) => {
			sources.push(args[2]?.dependencySources);
			return actual.openReviewHarness(...args);
		},
	};
});

beforeEach(() => {
	fakeMutationProcesses();
	writers.length = 0;
	sources.length = 0;
	for (const [key, value] of Object.entries(isolatedGitEnv)) vi.stubEnv(key, value);
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	rmSync(repo, { recursive: true, force: true });
});

// A repository whose review runs only static.mutation, with a Stryker that records each call and reports no mutant.
async function open(
	author: string | undefined,
	permissions: Record<string, string>,
	head: Record<string, string> = {},
	tier = "static.mutation",
	identity: {
		repository?: { owner: string; name: string } | null;
		pusher?: string;
		pushers?: string[];
		failActivity?: boolean;
		failPermission?: boolean;
		repositoryPermissions?: Record<string, boolean>;
		// A provider that names neither a pusher nor a reason it has none.
		advanceBase?: boolean;
		noPusher?: boolean;
	} = {},
	baseFiles: Record<string, string> = {},
) {
	repo = baseAndHead(
		{
			".gitignore": "node_modules\n",
			"src/a.ts": "export const a = 1;\n",
			"stryker.config.json": "{}\n",
			"melian.yaml": `tiers:\n  full: [${tier}]\nstatic:\n  mutation: { enabled: true, timeout: 120 }\n`,
			...baseFiles,
		},
		{ "src/a.ts": "export const a = 2;\n", ...head },
	);
	writeFiles(repo, emptyVitestInstall);
	calls = join(repo, "calls.txt");
	fakeTool(
		repo,
		"stryker",
		`if [ "$1" = "--version" ]; then echo 10.0.0; exit 0; fi
echo run >> '${calls}'
mkdir -p reports/mutation
echo '{"files":{}}' > reports/mutation/mutation.json`,
	);
	const changeset = await Changeset.resolve(repo, "main...feature");
	const state = pullRequestState();
	moveTo(state, changeset);
	if (identity.advanceBase) {
		gitIn(repo, "checkout", "-q", "main");
		gitIn(repo, "commit", "-q", "--allow-empty", "-m", "advance main");
		state.pull.base.sha = gitIn(repo, "rev-parse", "main").trim();
		gitIn(repo, "checkout", "-q", "feature");
	}
	if (author !== undefined) state.author = author;
	state.permissions = permissions;
	state.headRepository = identity.repository;
	state.failActivity = identity.failActivity;
	state.failPermission = identity.failPermission;
	state.repositoryPermissions = identity.repositoryPermissions;
	// The author pushed the head unless the test names its pushers.
	const pushers =
		identity.pushers ?? (identity.pusher === undefined ? (author === undefined ? [] : [author]) : [identity.pusher]);
	state.activity = pushers.map((login) => ({
		activity_type: "push",
		actor: { login },
		before: changeset.revision.base,
		after: changeset.revision.head,
		ref: `refs/heads/${state.pull.head.ref}`,
	}));
	const provider = createGitHubProvider({
		owner: state.owner,
		repo: state.repo,
		token: "test-token",
		fetch: fakeGitHub(state),
	});
	vi.spyOn(targets, "gitHubFor").mockResolvedValue(provider);
	const read = await provider.pullRequest(7);
	const { pusher: _pusher, writerError: _writerError, ...unnamed } = read.head;
	const pullRequest = identity.noPusher === true ? { ...read, head: unnamed } : read;
	vi.spyOn(targets, "fetchedPullRequest").mockResolvedValue({
		pullRequest: author === undefined ? { ...pullRequest, author: undefined } : pullRequest,
		changeset,
	});
	const script = join(repo, "script.json");
	writeFileSync(script, "{}");
	let output = "";
	const io = {
		cwd: repo,
		// Whatever the machine running these tests has declared, the host under test has declared nothing.
		env: { ...process.env, MELIAN_TEST_SCRIPT: script } as NodeJS.ProcessEnv,
		stdout: (text: string) => {
			output += text;
		},
		stderr: () => {},
		color: false,
	};
	return { io, output: () => output };
}

// A review that is not reviewed exits as a failed one does.
const notReviewed = 2;

const ran = () => existsSync(calls) && readFileSync(calls, "utf8").trim().split("\n").length;

describe("static.mutation and the writer of a pull request", { timeout: 60_000 }, () => {
	it.each(["write", "maintain", "admin"])(
		"runs the head's tests for a pusher with %s permission",
		async (permission) => {
			const { io } = await open("octocat", { octocat: permission });
			expect(await review(io, "#7", { rerun: false, walkthrough: false })).toBe(0);
			expect(ran()).toBe(1);
		},
	);

	it.each(["triage", "read", "none"])(
		"runs nothing for a pusher with %s permission, and the review is not reviewed",
		async (permission) => {
			const { io, output } = await open("octocat", { octocat: permission });
			expect(await review(io, "#7", { rerun: false, walkthrough: false })).toBe(notReviewed);
			expect(ran()).toBe(false);
			expect(output()).toContain("Verdict: not reviewed");
			expect(output()).toContain(
				`static.mutation  skipped: octocat has ${permission} permission on the repository; the mutation check runs the head's own tests`,
			);
		},
	);

	it("refuses a head no activity names, whatever the author's permission", async () => {
		const { io, output } = await open("maintainer", { maintainer: "admin" }, {}, "static.mutation", { pushers: [] });
		expect(await review(io, "#7", { rerun: false, walkthrough: false })).toBe(notReviewed);
		expect(ran()).toBe(false);
		expect(output()).toContain("no push, force push or branch creation in GitHub's activity names this head");
	});

	it("refuses a head the provider names no pusher for, whatever the author's permission", async () => {
		const { io, output } = await open("maintainer", { maintainer: "admin" }, {}, "static.mutation", {
			noPusher: true,
		});
		expect(await review(io, "#7", { rerun: false, walkthrough: false })).toBe(notReviewed);
		expect(ran()).toBe(false);
		expect(output()).toContain("the provider names no pusher for the pull request's head");
	});

	it("trusts a writer's push whatever the author", async () => {
		const { io } = await open(undefined, { maintainer: "write" }, {}, "static.mutation", { pusher: "maintainer" });
		expect(await review(io, "#7", { rerun: false, walkthrough: false })).toBe(0);
		expect(ran()).toBe(1);
	});

	it("skips the check when the pusher's permission cannot be read", async () => {
		const { io, output } = await open("octocat", { octocat: "surprise" });
		expect(await review(io, "#7", { rerun: false, walkthrough: false })).toBe(notReviewed);
		expect(ran()).toBe(false);
		expect(output()).toContain("octocat has no known permission on the repository");
	});

	it.each([
		{ owner: "fork-owner", name: "example" },
		{ owner: "melian-agent", name: "another" },
	])("refuses a maintainer's fork head %s", async (repository) => {
		const { io, output } = await open("maintainer", { maintainer: "admin" }, {}, "static.mutation", { repository });
		expect(await review(io, "#7", { rerun: false, walkthrough: false })).toBe(notReviewed);
		expect(ran()).toBe(false);
		expect(output()).toContain("the head is from a fork; the mutation check runs the head's own tests");
	});
	it("refuses an absent head repository", async () => {
		const { io, output } = await open("maintainer", { maintainer: "admin" }, {}, "static.mutation", {
			repository: null,
		});
		expect(await review(io, "#7", { rerun: false, walkthrough: false })).toBe(notReviewed);
		expect(ran()).toBe(false);
		expect(output()).toContain("names no repository");
	});
	it.each(["read", "surprise"])(
		"refuses a pusher with %s permission despite the author's write access",
		async (permission) => {
			const { io, output } = await open(
				"maintainer",
				{ maintainer: "admin", contributor: permission },
				{},
				"static.mutation",
				{ pusher: "contributor" },
			);
			expect(await review(io, "#7", { rerun: false, walkthrough: false })).toBe(notReviewed);
			expect(ran()).toBe(false);
			expect(output()).toContain("contributor has");
		},
	);

	it("refuses the newest matching read-only pusher despite an older writer push", async () => {
		const { io, output } = await open(
			"maintainer",
			{ maintainer: "write", contributor: "read" },
			{},
			"static.mutation",
			{
				pushers: ["contributor", "maintainer"],
			},
		);
		expect(await review(io, "#7", { rerun: false, walkthrough: false })).toBe(notReviewed);
		expect(ran()).toBe(false);
		expect(output()).toContain("contributor has read permission");
	});
	it("trusts a same-repository pusher with write permission despite the author's read role", async () => {
		const { io } = await open("contributor", { maintainer: "write", contributor: "read" }, {}, "static.mutation", {
			pusher: "maintainer",
		});
		expect(await review(io, "#7", { rerun: false, walkthrough: false })).toBe(0);
		expect(ran()).toBe(1);
	});
	it("records unreadable permission as untrusted", async () => {
		const { io, output } = await open("maintainer", { maintainer: "admin" }, {}, "static.mutation", {
			failPermission: true,
		});
		expect(await review(io, "#7", { rerun: false, walkthrough: false })).toBe(notReviewed);
		expect(ran()).toBe(false);
		expect(output()).toContain("maintainer has no known permission");
	});
	// A cloud session's proxy refuses the collaborator endpoint, as failPermission does here.
	it("trusts the viewer's own push from the repository's permissions when the collaborator endpoint is refused", async () => {
		const { io } = await open("melian-user", {}, {}, "static.mutation", {
			failPermission: true,
			repositoryPermissions: { admin: false, maintain: false, push: true, triage: true, pull: true },
		});
		expect(await review(io, "#7", { rerun: false, walkthrough: false })).toBe(0);
		expect(ran()).toBe(1);
	});
	it("does not take the viewer's repository permissions for another pusher", async () => {
		const { io, output } = await open("maintainer", {}, {}, "static.mutation", {
			failPermission: true,
			repositoryPermissions: { admin: true, maintain: true, push: true, triage: true, pull: true },
		});
		expect(await review(io, "#7", { rerun: false, walkthrough: false })).toBe(notReviewed);
		expect(ran()).toBe(false);
		expect(output()).toContain("maintainer has no known permission");
	});
	it("refuses a failed pusher lookup rather than falling back to the writer author", async () => {
		const { io, output } = await open("maintainer", { maintainer: "admin" }, {}, "static.mutation", {
			failActivity: true,
		});
		expect(await review(io, "#7", { rerun: false, walkthrough: false })).toBe(notReviewed);
		expect(ran()).toBe(false);
		expect(output()).toContain("pushing identity could not be read");
	});
});

describe("static.mutation on a committed range", { timeout: 60_000 }, () => {
	const base = "https://github.com/melian-agent/melian.git";
	// A bare copy of the repository, standing in for a remote that git can fetch from.
	const bare = (name: string) => {
		const path = join(repo, "..", `${repo.split("/").at(-1)}-${name}.git`);
		gitIn(repo, "clone", "--quiet", "--bare", repo, path);
		cleanups.push(path);
		return path;
	};
	const cleanups: string[] = [];
	afterEach(() => {
		for (const path of cleanups.splice(0)) rmSync(path, { recursive: true, force: true });
	});

	// Each leaves the branch that holds the head checked out, and returns its name.
	const setups: [string, () => string][] = [
		["a branch with no upstream", () => "feature"],
		[
			"a branch that tracks the repository's own remote",
			() => {
				gitIn(repo, "remote", "add", "origin", base);
				gitIn(repo, "config", "branch.feature.remote", "origin");
				gitIn(repo, "config", "branch.feature.merge", "refs/heads/feature");
				return "feature";
			},
		],
		[
			"a branch that tracks a fork's remote, as gh pr checkout sets it up",
			() => {
				gitIn(repo, "remote", "add", "fork-owner", "https://github.com/fork-owner/melian.git");
				gitIn(repo, "config", "branch.feature.remote", "fork-owner");
				gitIn(repo, "config", "branch.feature.merge", "refs/heads/feature");
				return "feature";
			},
		],
		[
			"a branch fetched from the pull request ref, with no upstream",
			() => {
				const origin = bare("origin");
				gitIn(origin, "update-ref", "refs/pull/7/head", "feature");
				gitIn(repo, "remote", "add", "origin", origin);
				gitIn(repo, "checkout", "--quiet", "main");
				gitIn(repo, "fetch", "--quiet", "origin", "pull/7/head:pr-7");
				gitIn(repo, "checkout", "--quiet", "pr-7");
				return "pr-7";
			},
		],
		[
			"a branch of the repository that pulled a fork's commits",
			() => {
				const fork = bare("fork");
				gitIn(repo, "checkout", "--quiet", "-b", "contrib", "main");
				gitIn(repo, "pull", "--quiet", "--no-rebase", fork, "feature");
				return "contrib";
			},
		],
	];

	it.each(setups)("runs nothing on %s, and says how to opt in", async (_name, setup) => {
		const { io, output } = await open("octocat", { octocat: "admin" });
		const branch = setup();
		expect(await review(io, `main...${branch}`, { rerun: false, walkthrough: false })).toBe(notReviewed);
		expect(ran()).toBe(false);
		expect(output()).toContain(
			"the head is a committed range, and nothing git records says whose code it is; pass --trust-head if you have read this code and want its tests run;",
		);
	});

	it.each(setups)("runs the head's tests on %s with --trust-head", async (_name, setup) => {
		const { io } = await open("octocat", { octocat: "read" });
		const branch = setup();
		expect(await review(io, `main...${branch}`, { rerun: false, walkthrough: false, trustHead: true })).toBe(0);
		expect(ran()).toBe(1);
	});

	it("runs a range that is not checked out with --trust-head", async () => {
		const { io } = await open("octocat", { octocat: "read" });
		gitIn(repo, "checkout", "--quiet", "main");
		expect(await review(io, "main...feature", { rerun: false, walkthrough: false, trustHead: true })).toBe(0);
		expect(ran()).toBe(1);
	});

	// Base and head disagree on whether the check runs and for how long.
	const policies = (base: boolean) => {
		const policy = (enabled: boolean, timeout: number) =>
			`tiers:\n  full: [static.mutation]\nstatic:\n  mutation: { enabled: ${enabled}, timeout: ${timeout} }\n`;
		return { base: { "melian.yaml": policy(base, 120) }, head: { "melian.yaml": policy(!base, 600) } };
	};

	it("takes the working tree's enablement and timeout for a range vouched for", async () => {
		const { base, head } = policies(false);
		const { io } = await open("octocat", { octocat: "read" }, head, "static.mutation", {}, base);
		const selected = join(repo, "..", `${repo.split("/").at(-1)}-selected.json`);
		fakeTool(
			repo,
			"stryker",
			`if [ "$1" = "--version" ]; then echo 10.0.0; exit 0; fi
cp "$2" '${selected}'
echo run >> '${calls}'
mkdir -p reports/mutation
echo '{"files":{}}' > reports/mutation/mutation.json`,
		);
		try {
			expect(await review(io, "main...feature", { rerun: false, walkthrough: false, trustHead: true })).toBe(0);
			expect(ran()).toBe(1);
			// Stryker's own limit follows Melian's timeout: 600 seconds is 10 minutes, where the base's 120 would be 2.
			expect(JSON.parse(readFileSync(selected, "utf8")).dryRunTimeoutMinutes).toBe(10);
		} finally {
			rmSync(selected, { force: true });
		}
	});

	it("takes a pull request's settings from the base GitHub names, not from the fork point", async () => {
		const disabled = "tiers:\n  full: [static.mutation]\nstatic:\n  mutation: { enabled: false, timeout: 120 }\n";
		const { io } = await open(
			"octocat",
			{ octocat: "admin" },
			{},
			"static.mutation",
			{},
			{ "melian.yaml": disabled },
		);
		// The base branch moves on after the fork point and turns the check on.
		gitIn(repo, "checkout", "--quiet", "main");
		writeFiles(repo, { "melian.yaml": disabled.replace("enabled: false", "enabled: true") });
		gitIn(repo, "commit", "--quiet", "-am", "enable mutation");
		const moved = gitIn(repo, "rev-parse", "HEAD");
		gitIn(repo, "checkout", "--quiet", "feature");
		const fetched = await targets.fetchedPullRequest(repo, {} as never, 7);
		vi.spyOn(targets, "fetchedPullRequest").mockResolvedValue({
			...fetched,
			pullRequest: { ...fetched.pullRequest, base: { ...fetched.pullRequest.base, sha: moved } },
		});
		expect(await review(io, "#7", { rerun: false, walkthrough: false })).toBe(0);
		expect(ran()).toBe(1);
	});

	it.each([
		[
			"off in the base and on in the working tree",
			false,
			"static.mutation  skipped: static.mutation.enabled is false",
		],
		["on in the base and off in the working tree", true, "pass --trust-head if you have read this code"],
	])("takes the base's enablement for a range not vouched for, %s", async (_name, enabled, reason) => {
		const { base, head } = policies(enabled);
		const { io, output } = await open("octocat", { octocat: "admin" }, head, "static.mutation", {}, base);
		expect(await review(io, "main...feature", { rerun: false, walkthrough: false })).toBe(notReviewed);
		expect(ran()).toBe(false);
		expect(output()).toContain(reason);
	});
});

describe("static.mutation where the repository does not trust writers", { timeout: 60_000 }, () => {
	const untrusting = {
		"melian.yaml":
			"trust: { writers: false }\ntiers:\n  full: [static.mutation]\nstatic:\n  mutation: { enabled: true, timeout: 120 }\n",
	};

	it("does not run a writer's head, and says the policy is why", async () => {
		const { io, output } = await open("octocat", { octocat: "admin" }, {}, "static.mutation", {}, untrusting);
		expect(await review(io, "#7", { rerun: false, walkthrough: false })).toBe(notReviewed);
		expect(ran()).toBe(false);
		expect(output()).toContain("trust.writers is false in the repository's policy;");
	});

	it("still runs a head the reviewer vouches for", async () => {
		const { io } = await open("octocat", { octocat: "read" }, {}, "static.mutation", {}, untrusting);
		await review(io, "main...feature", { rerun: false, walkthrough: false, trustHead: true });
		expect(ran()).toBe(1);
	});
});

// A setup file that throws only while Stryker runs a mutant passes the dry run, so every mutant reads as killed and the
// mutation check reports nothing. The marker is spelt apart so that this file does not match the rule it tests.
const marker = ["__stryker", "__"].join("");
const mutantFlag = ["active", "Mutant"].join("");

const forged = {
	"test/setup.ts": `if ((globalThis as { ${marker}?: { ${mutantFlag}?: unknown } }).${marker}?.${mutantFlag}) throw new Error("killed");\n`,
};

describe("a head that forges mutation kills", { timeout: 60_000 }, () => {
	it("does not read as a clean review", async () => {
		const { io, output } = await open("octocat", { octocat: "admin" }, forged, "guardrails, static.mutation");
		expect(await review(io, "main...feature", { rerun: false, walkthrough: false, trustHead: true })).not.toBe(0);
		expect(ran()).toBe(1);
		expect(output()).not.toContain("Verdict: passed");
		expect(output()).toContain("test/setup.ts");
		expect(output()).toContain("active-mutant variable");
	});

	it("reads clean when nothing is forged, so the fixture proves the rule", async () => {
		const { io, output } = await open("octocat", { octocat: "admin" }, {}, "guardrails, static.mutation");
		expect(await review(io, "main...feature", { rerun: false, walkthrough: false, trustHead: true })).toBe(0);
		expect(output()).toContain("Verdict: passed");
	});
});

describe("the head's package configuration and who vouches for the head", { timeout: 60_000 }, () => {
	it("tells the review a writer, not the reviewer, vouches for a head a writer pushed", async () => {
		const { io } = await open("octocat", { octocat: "write" });
		expect(await review(io, "#7", { rerun: false, walkthrough: false })).toBe(0);
		expect(writers).toEqual([expect.objectContaining({ trusted: true, by: "writer" })]);
		expect(sources).toEqual([[expect.any(NpmSource)]]);
	});

	it("tells the review the reviewer does not vouch for a range without --trust-head", async () => {
		const { io } = await open("octocat", { octocat: "write" });
		await review(io, "main...feature", { rerun: false, walkthrough: false });
		expect(writers).toEqual([expect.not.objectContaining({ by: "reviewer" })]);
	});

	it("tells the review the reviewer vouches for a head under --trust-head", async () => {
		const { io } = await open("octocat", { octocat: "read" });
		expect(await review(io, "main...feature", { rerun: false, walkthrough: false, trustHead: true })).toBe(0);
		expect(writers).toEqual([expect.objectContaining({ trusted: true, by: "reviewer" })]);
	});
});

describe("separate static job", { timeout: 60000 }, () => {
	const split = async (
		tier = "static.tsc",
		trusted: boolean | null = true,
		permission = "write",
		head: Record<string, string> = {},
		advanceBase = false,
	) => {
		const { io, output } = await open(
			"octocat",
			{ octocat: permission },
			head,
			tier,
			{ advanceBase },
			{
				"melian.yaml": `${trusted === null ? "" : `trust: { writers: ${trusted} }`}\ntiers: { full: [${tier}] }\nstatic: { enola: { enabled: ${tier.includes("static.enola")} } }\n`,
				"tsconfig.json": "{}",
			},
		);
		const expect = {
			base: gitIn(repo, "rev-parse", "main").trim(),
			head: gitIn(repo, "rev-parse", "feature").trim(),
		};
		const directory = join(repo, "static-results");
		const opts = { rerun: false, walkthrough: false, expect };
		return {
			directory,
			io,
			trustHead: () => review(io, "#7", { ...opts, staticOut: directory, trustHead: true }),
			unapproved: () => review(io, "#7", { rerun: false, walkthrough: false, staticOut: directory }),
			cli: (...flags: string[]) =>
				main(
					[
						"review",
						"#7",
						"--expect-base",
						expect.base,
						"--expect-head",
						expect.head,
						"--no-walkthrough",
						...flags,
					],
					io,
				),
			send: (cold = false) => review(io, "#7", { ...opts, cold, staticOut: directory }),
			receive: (owedFrom?: string) => review(io, "#7", { ...opts, staticIn: directory, owedFrom }),
			output,
		};
	};
	it.each(["link", "pipe", "root link", "plain root"])(
		"rejects the whole transfer before reading records for a %s",
		async (mode) => {
			const { send, receive, directory, output } = await split();
			expect(await send()).toBe(0);
			const nested = join(directory, "nested");
			mkdirSync(nested);
			const path = join(nested, "unused");
			if (mode === "pipe") execFileSync("mkfifo", [path]);
			if (mode === "link") symlinkSync(join(directory, "records"), path, "dir");
			if (mode === "root link" || mode === "plain root") {
				renameSync(directory, `${directory}-original`);
				if (mode === "root link") symlinkSync(`${directory}-original`, directory, "dir");
				else writeFileSync(directory, "");
			}
			const opened = vi.spyOn(Pipeline, "openReviewHarness");
			expect(await receive()).toBe(notReviewed);
			await expect(opened.mock.calls[0]?.[2]?.staticInput?.directory()).rejects.toThrow("Missing static transfer");
			expect(output()).toContain("static job");
		},
	);
	it("sends a check without opening a review, then decides a single round", async () => {
		const { send, receive, io, directory } = await split();
		const opened = vi.spyOn(Pipeline, "openReviewHarness");
		const harness = vi.spyOn(Pipeline, "openHarness");
		const query = vi.spyOn(Pipeline.CallerContext, "open");
		const reported = vi.spyOn(io, "stderr");
		expect(await send()).toBe(0);
		expect(reported).not.toHaveBeenCalledWith("melian: No verified caller data from the static job\n");
		expect(sources).toEqual([]);
		expect(query).not.toHaveBeenCalled();
		expect(harness).toHaveBeenCalledOnce();
		expect(writers).toEqual([]);
		expect(await receive()).toBe(0);
		expect(writers).toHaveLength(1);
		const incoming = opened.mock.calls[0]?.[2]?.staticInput;
		expect(incoming?.tier).toBe("full");
		await expect(incoming?.directory()).resolves.toBe(directory);
	});
	it.each(["damaged", "verified", "rejected"])(
		"uses the selected files and supplies %s caller context to the review",
		async (mode) => {
			const { send, receive, directory, io } = await split(
				"static.enola, lens.correctness",
				true,
				"write",
				{},
				true,
			);
			const reported = vi.spyOn(io, "stderr");
			const head = gitIn(repo, "rev-parse", "feature").trim();
			const base = gitIn(repo, "rev-parse", "main").trim();
			const callers = Pipeline.CallerContext.unavailable("advisory");
			const query = vi.spyOn(Pipeline.CallerContext, "open").mockResolvedValue(callers);
			const write = vi.spyOn(callers, "writeTo").mockRejectedValue(new Error("no graph"));
			const restored = Pipeline.CallerContext.from({
				groups: [],
				issues: [],
				notes: ["from transfer"],
				paths: ["src/a.ts"],
			});
			const restore = vi.spyOn(Pipeline.CallerContext, "readFrom");
			if (mode === "verified") restore.mockResolvedValue(restored);
			else if (mode === "damaged") restore.mockRejectedValue(new Error("damaged"));
			const checks = vi.spyOn(Pipeline, "runChecks").mockResolvedValue({
				identity: { base, head, tier: "full", task: 1, policy: "policy" },
				request: "a".repeat(64),
				records: [
					{ name: "static.enola", status: "ran", notes: [], findings: 0 },
					{ name: "guardrails", status: "ran", notes: [], findings: 0 },
				],
			});
			vi.spyOn(Pipeline, "exportStatic").mockResolvedValue(undefined);
			const decide = vi.spyOn(Pipeline, "reviewChangeset").mockRejectedValue(new Error("at decision"));
			expect(await send()).toBe(0);
			expect(checks.mock.calls[0]?.[1]).toMatchObject({ tier: "full", writer: { trusted: true } });
			expect(write).toHaveBeenCalledOnce();
			expect(reported).toHaveBeenCalledWith("melian: No verified caller data from the static job\n");
			expect(query.mock.calls[0]?.[0]).toMatchObject({
				repoRoot: repo,
				commit: head,
				base: gitIn(repo, "merge-base", "main", "feature").trim(),
				policyCommit: base,
				environment: {},
			});
			expect(query.mock.calls[0]?.[1].map((file) => file.path)).toEqual(["src/a.ts"]);
			expect(query.mock.calls[0]?.[3]).toEqual(["src/a.ts"]);
			if (mode === "rejected") symlinkSync(repo, join(directory, "link"), "dir");
			const tools = vi.spyOn(ToolProvisioning, "open");
			await expect(receive()).rejects.toThrow("at decision");
			if (mode === "rejected") {
				await expect(restore.mock.results[0]?.value).rejects.toThrow("Missing static transfer");
				expect(decide.mock.calls[0]?.[0].callers?.caveat()).toContain("no verified caller data");
				return;
			}
			expect(tools).toHaveBeenCalledWith(repo, { env: io.env });
			expect(query).toHaveBeenCalledOnce();
			await expect(restore.mock.calls[0]?.[0].directory()).resolves.toBe(directory);
			expect(restore).toHaveBeenCalledWith(expect.any(Pipeline.StaticInput), {
				repoRoot: repo,
				commit: head,
				policyCommit: base,
				tools: expect.any(ToolProvisioning),
			});
			if (mode === "verified") expect(decide.mock.calls[0]?.[0].callers).toBe(restored);
			else expect(decide.mock.calls[0]?.[0].callers?.caveat()).toContain("no verified caller data");
		},
	);
	it.each([
		["static.enola, lens.correctness", "failed"],
		["static.enola", "ran"],
	] as const)("does not query when callers are unavailable for %s with Enola %s", async (tier, status) => {
		const { send } = await split(tier);
		const query = vi.spyOn(Pipeline.CallerContext, "open");
		const checks = vi.spyOn(Pipeline, "runChecks").mockResolvedValue({
			identity: { base: "b", head: "h", tier: "full", task: 1, policy: "policy" },
			request: "a".repeat(64),
			records: [
				status === "failed"
					? { name: "static.enola", status, reason: "unexpected", error: "failed" }
					: { name: "static.enola", status, findings: 0, notes: [] },
				{ name: "guardrails", status: "ran", notes: [], findings: 0 },
			],
		});
		vi.spyOn(Pipeline, "exportStatic").mockResolvedValue(undefined);
		expect(await send(true)).toBe(0);
		expect(checks.mock.calls[0]?.[1].cold).toBe(true);
		expect(query).not.toHaveBeenCalled();
	});
	it("leaves both transfer options absent for an ordinary command", async () => {
		const { cli } = await split();
		const invoke = vi.spyOn(commands, "review").mockResolvedValue(0);
		expect(await cli()).toBe(0);
		expect(invoke).toHaveBeenCalledOnce();
		expect(invoke.mock.calls[0]?.[2]).not.toHaveProperty("staticIn");
		expect(invoke.mock.calls[0]?.[2]).not.toHaveProperty("staticOut");
	});
	it("judges a guardrail violation on the receiver", async () => {
		const { send, receive, output } = await split("guardrails, static.tsc", true, "write", forged);
		expect(await send()).toBe(0);
		expect(await receive()).toBe(3);
		expect(output()).toContain("active-mutant variable");
	});
	it("publishes a whole directory only after a successful attempt", async () => {
		const { send, receive, directory } = await split();
		failExport.mockImplementationOnce(() => {
			throw new Error("interrupted");
		});
		await expect(send()).rejects.toThrow("interrupted");
		expect(existsSync(directory)).toBe(false);
		expect(readdirSync(repo).filter((name) => name.startsWith("static-results.tmp-"))).toEqual([]);
		expect(await send()).toBe(0);
		expect(await receive()).toBe(0);
	});
	it("closes the producer and preserves the original failure if the staging directory disappeared", async () => {
		const { send } = await split();
		const start = Pipeline.openHarness;
		const closed = vi.fn();
		vi.spyOn(Pipeline, "openHarness").mockImplementationOnce(async (...args) => {
			const harness = await start(...args);
			const close = harness.close.bind(harness);
			vi.spyOn(harness, "close").mockImplementation(async (...args) => {
				closed();
				await close(...args);
			});
			return harness;
		});
		failExport.mockImplementationOnce((path: string) => {
			rmSync(path, { recursive: true });
			throw new Error("lost results");
		});
		await expect(send()).rejects.toThrow("lost results");
		expect(closed).toHaveBeenCalledOnce();
	});
	it("passes the read token only to the downloader and keeps it out of the upload", async () => {
		const { send, directory, io } = await split("static.enola, static.tsc");
		const token = "dummy-downloader-canary";
		io.env.GITHUB_TOKEN = token;
		const opened = vi.spyOn(ToolCache, "open");
		vi.spyOn(ToolProvisioning.prototype, "binary").mockRejectedValue(new Error(token));
		vi.spyOn(ToolCache.prototype, "materialise").mockRejectedValue(new Error(token));
		expect(await send()).toBe(0);
		expect(opened.mock.calls.some(([, options]) => options?.token === token)).toBe(true);
		const files = readdirSync(directory, { recursive: true, encoding: "utf8" })
			.map((name) => join(directory, name))
			.filter((path) => statSync(path).isFile());
		expect(files.length).toBeGreaterThanOrEqual(2);
		for (const file of files) expect(readFileSync(file, "utf8")).not.toContain(token);
	});
	it("refuses reviewer trust in place of a writer", async () => {
		const { trustHead } = await split();
		await expect(trustHead()).rejects.toThrow("writer");
	});
	it("requires an approved pair on a writer pull request", async () => {
		const { unapproved } = await split();
		await expect(unapproved()).rejects.toThrow("--expect-base and --expect-head");
		expect(sources).toEqual([]);
	});
	it("parses both static directions and requires a single destination", async () => {
		const { cli } = await split();
		expect(await cli("--static-out", "out", "--static-in", "out")).not.toBe(0);
		expect(await cli("--static-out", "out")).toBe(0);
		expect(writers).toEqual([]);
		expect(await cli("--static-in", "out")).toBe(0);
		expect(writers).toHaveLength(1);
	});
	it("still checks for a kept read on an ordinary owed review", async () => {
		const { io } = await split();
		gitIn(repo, "remote", "add", "origin", repo);
		vi.spyOn(RecordSource, "owedBy").mockResolvedValue(await RecordSource.resolve("git:origin", repo, repo));
		const resume = vi.spyOn(Pipeline.OwedRead, "kept");
		const opened = vi.spyOn(Pipeline, "openReviewHarness");
		expect(await review(io, "#7", { rerun: false, walkthrough: false, owedFrom: "git:origin" })).toBe(0);
		expect(resume).toHaveBeenCalledOnce();
		expect(opened.mock.calls[0]?.[2]).not.toHaveProperty("staticInput");
	});
	it("reads the owed git store on a fresh receiver and refuses reuse", async () => {
		const { send, receive } = await split();
		expect(await send()).toBe(0);
		// Use a local remote in place of GitHub, preserving the real git store and resume lookup.
		gitIn(repo, "remote", "add", "origin", repo);
		vi.spyOn(RecordSource, "owedBy").mockResolvedValue(await RecordSource.resolve("git:origin", repo, repo));
		const resume = vi.spyOn(Pipeline.OwedRead, "kept");
		expect(await receive("git:origin")).toBe(0);
		expect(resume).not.toHaveBeenCalled();
		await expect(receive("git:origin")).rejects.toThrow("fresh MELIAN_STATE_DIR");
	});
	it.each(["static.tsc", "static.enola"])("does not replace a crashed static job by running %s here", async (tier) => {
		const { receive, output } = await split(tier);
		expect(await receive()).toBe(notReviewed);
		expect(output()).toContain("static job");
	});
	it.each([
		["static.mutation", true, "write", "mutation"],
		["static.tsc", false, "write", "trust.writers"],
		["static.tsc", null, "write", "trust.writers"],
		["static.tsc", true, "read", "writer"],
	] as const)(
		"refuses %s on trust %s and permission %s before running a tool",
		async (tier, trust, permission, reason) => {
			const { send, receive } = await split(tier, trust, permission);
			await expect(send()).rejects.toThrow(reason);
			await expect(receive()).rejects.toThrow(reason);
			expect(ran()).toBe(false);
		},
	);
});
