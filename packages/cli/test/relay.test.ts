import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
	Changeset,
	DirectoryRecordStore,
	pullRequestChangesetId,
	RecordError,
	reviewPayloads,
	type SharedRecord,
} from "@melian-agent/core";
import { createGitHubProvider } from "@melian-agent/github";
import { GitRecordStore } from "@melian-agent/state-git";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeGitHub } from "../../github/test/fixtures/fake-github.ts";
import { moveTo, pullRequestState } from "../../github/test/fixtures/scenario.ts";
import { ReviewRecords } from "../../pipeline/src/review-records.ts";
import { baseAndHead, gitIn, isolatedGitEnv, writeFiles } from "../../pipeline/test/fixtures/repo.ts";
import { main } from "../src/main.ts";
import { RecordSource } from "../src/record-source.ts";
import { relayRecords } from "../src/relay.ts";
import * as targets from "../src/target.ts";
import { ownRemote, sshServing } from "./fixtures/github-remote.ts";

// A base that trusts writers, with a tier of one check, so a round accounts for little.
const trusting = "trust:\n  writers: true\ntiers:\n  full: [static.biome]\n";
const request = "d".repeat(64);
const cleanup: string[] = [];

beforeEach(() => {
	for (const [key, value] of Object.entries(isolatedGitEnv)) vi.stubEnv(key, value);
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
	for (const path of cleanup.splice(0)) rmSync(path, { recursive: true, force: true });
});

function scratch(): string {
	const path = realpathSync(mkdtempSync(join(tmpdir(), "melian-relay-cli-")));
	cleanup.push(path);
	return path;
}

// A pull request #7 whose base is `policy`, pushed by octocat with `permission`, in a clone whose origin is its own
// repository on GitHub, served from a bare repository.
async function pullRequest(
	options: {
		policy?: string;
		permission?: string;
		fork?: boolean;
		origin?: string;
		// Whether the origin's server answers nothing.
		unreachable?: boolean;
		env?: NodeJS.ProcessEnv;
		// Files of a commit main takes after the gate approved the pull request, with the head unchanged.
		mainMoved?: Record<string, string>;
		// The branch GitHub says the pull request merges into, when it is not the repository's default.
		baseRef?: string;
		// The repository's default branch, when it is not main.
		defaultBranch?: string;
		check?: string;
	} = {},
) {
	const repo = baseAndHead({ "melian.yaml": options.policy ?? trusting, "a.ts": "1\n" }, { "a.ts": "2\n" });
	cleanup.push(repo);
	const remote = join(scratch(), "origin.git");
	execFileSync("git", ["init", "--bare", "--quiet", remote], { env: { ...process.env, ...isolatedGitEnv } });
	gitIn(repo, "remote", "add", "origin", options.origin ?? ownRemote);
	vi.stubEnv("GIT_SSH_COMMAND", options.unreachable === true ? "false" : sshServing(scratch(), remote));
	const range = await Changeset.resolve(repo, "main...feature");
	const changeset = range.withId(pullRequestChangesetId("github", { owner: "melian-agent", name: "example" }, 7));
	const state = pullRequestState();
	moveTo(state, changeset);
	if (options.mainMoved !== undefined) {
		gitIn(repo, "checkout", "--quiet", "main");
		writeFiles(repo, options.mainMoved);
		gitIn(repo, "add", "--all");
		gitIn(repo, "commit", "--quiet", "-m", "main moved");
		state.pull.base.sha = gitIn(repo, "rev-parse", "HEAD");
		gitIn(repo, "checkout", "--quiet", "feature");
	}
	if (options.baseRef !== undefined) state.pull.base.ref = options.baseRef;
	if (options.defaultBranch !== undefined) state.defaultBranch = options.defaultBranch;
	state.author = "octocat";
	state.permissions = { octocat: options.permission ?? "write" };
	if (options.fork === true) state.headRepository = { owner: "someone", name: "example" };
	state.activity = [
		{
			activity_type: "push",
			actor: { login: "octocat" },
			before: changeset.revision.base,
			after: changeset.revision.head,
			ref: `refs/heads/${state.pull.head.ref}`,
		},
	];
	const provider = createGitHubProvider({
		owner: state.owner,
		repo: state.repo,
		token: "test-token",
		fetch: fakeGitHub(state),
	});
	vi.spyOn(targets, "gitHubFor").mockResolvedValue(provider);
	vi.spyOn(targets, "fetchedPullRequest").mockResolvedValue({ pullRequest: await provider.pullRequest(7), changeset });
	const records = ReviewRecords.of(changeset.id, changeset.revision);
	const check = records.check(
		request,
		{ name: options.check ?? "static.biome", status: "ran", version: "2.0.0", findings: 0, notes: [] },
		[],
	);
	const account = records.account({
		basis: null,
		checks: ["static.biome"],
		records: [check],
		filled: [],
		allowSkip: [],
		producers: [],
		resolutionPolicy: null,
	});
	const round = records.round([check, account], undefined, [], []);
	let stdout = "";
	let stderr = "";
	const io = {
		cwd: repo,
		env: { ...process.env, MELIAN_STATE_DIR: scratch(), ...options.env } as NodeJS.ProcessEnv,
		stdout: (text: string) => {
			stdout += text;
		},
		stderr: (text: string) => {
			stderr += text;
		},
		color: false,
	};
	const relay = (artefact: string, expect: { base: string; head: string } = changeset.revision, ...extra: string[]) =>
		main(
			[
				"records",
				"relay",
				"#7",
				"--from",
				`dir:${artefact}`,
				"--expect-base",
				expect.base,
				"--expect-head",
				expect.head,
				...extra,
			],
			io,
		);
	const onState = () => {
		try {
			return execFileSync("git", ["ls-tree", "-r", "--name-only", "melian/state"], {
				cwd: remote,
				env: { ...process.env, ...isolatedGitEnv },
			})
				.toString()
				.split("\n")
				.filter(Boolean);
		} catch {
			return undefined;
		}
	};
	return {
		repo,
		state,
		changeset,
		check,
		account,
		round,
		relay,
		onState,
		remote,
		out: () => stdout,
		err: () => stderr,
	};
}

async function artefact(...written: SharedRecord[]): Promise<string> {
	const directory = scratch();
	const store = await DirectoryRecordStore.open(directory, reviewPayloads);
	await store.add(written.map((record) => record.toJSON()));
	await store.close();
	return directory;
}

describe("the store a relay writes to", { timeout: 60_000 }, () => {
	// GitHub is asked about the repository origin names, so its answer names another only once that one was renamed or moved.
	it("is refused, unread and unwritten, when the clone's origin names a repository by its old name", async () => {
		const { check, account, round, relay, onState, err } = await pullRequest({
			origin: "git@github.com:melian-agent/old-name.git",
		});
		const opened = vi.spyOn(GitRecordStore, "open");
		const from = await artefact(check, account, round);

		for (const extra of [[], ["--check"]]) expect(await relay(from, undefined, ...extra)).toBe(1);

		expect(err()).toContain(
			"the clone's origin names github:melian-agent/old-name, not the pull request's own repository github:melian-agent/example",
		);
		expect(opened).not.toHaveBeenCalled();
		expect(onState()).toBeUndefined();
	});

	it.each(["http", "git"])(
		"is refused, before anything is fetched, when origin is read over %s://",
		async (scheme) => {
			const { check, account, round, relay, onState, err } = await pullRequest({
				origin: `${scheme}://github.com/melian-agent/example.git`,
			});
			const from = await artefact(check, account, round);

			for (const extra of [[], ["--check"]]) expect(await relay(from, undefined, ...extra)).toBe(1);

			expect(err()).toContain(`the clone's origin reads over ${scheme}://, which authenticates no server`);
			expect(targets.fetchedPullRequest).not.toHaveBeenCalled();
			expect(onState()).toBeUndefined();
		},
	);

	// Nothing here stands in for how Melian finds the repository: it reads origin, and GitHub answers for the one it asks.
	it("takes no round of another repository's pull request, by the changeset its records name", async () => {
		const { repo, check, account, round, relay, onState, err, remote, changeset, state } = await pullRequest({
			origin: "git@github.com:someone/else.git",
		});
		vi.mocked(targets.gitHubFor).mockRestore();
		vi.mocked(targets.fetchedPullRequest).mockRestore();
		vi.stubEnv("GITHUB_TOKEN", "test-token");
		const { base, head } = changeset.revision;
		const push = (commit: string, ref: string) =>
			execFileSync("git", ["push", "--quiet", remote, `${commit}:${ref}`], {
				cwd: repo,
				env: { ...process.env, ...isolatedGitEnv },
			});
		push(base, `refs/heads/${state.pull.base.ref}`);
		push(head, "refs/pull/7/head");
		const asked = new Set<string>();
		vi.stubGlobal("fetch", (input: string | URL | Request, init?: RequestInit) => {
			const url = new URL(input instanceof Request ? input.url : input);
			const [, owner, repo] = /^\/repos\/([^/]+)\/([^/]+)/.exec(url.pathname) ?? [];
			asked.add(`${owner}/${repo}`);
			return fakeGitHub({ ...state, owner: owner!, repo: repo! })(input, init);
		});

		expect(await relay(await artefact(check, account, round))).toBe(1);

		expect([...asked]).toEqual(["someone/else"]);
		expect(err()).toContain("belongs to another changeset than the run's");
		expect(onState()).toBeUndefined();
	});
});

describe("melian records relay", { timeout: 60_000 }, () => {
	it("adds a writer's round and the records it reads to melian/state", async () => {
		const { check, account, round, relay, onState, out } = await pullRequest();
		expect(await relay(await artefact(check, account, round))).toBe(0);
		expect(onState()?.sort()).toEqual([check.path, account.path, round.path].sort());
		expect(out()).toBe("melian: relayed 3 records of pull request #7 to melian/state\n");
	});

	it("checks a writer's batch with --check and writes nothing", async () => {
		const { check, account, round, relay, onState, out } = await pullRequest();
		expect(await relay(await artefact(check, account, round), undefined, "--check")).toBe(0);
		expect(onState()).toBeUndefined();
		expect(out()).toBe("melian: the relay would add 3 records of pull request #7 to melian/state\n");
	});

	it("refuses a round whose account the base's tier does not give", async () => {
		const policy = "trust:\n  writers: true\ntiers:\n  full: [static.biome, static.tsc]\n";
		const { check, account, round, relay, onState, err } = await pullRequest({ policy });
		expect(await relay(await artefact(check, account, round))).toBe(1);
		expect(onState()).toBeUndefined();
		expect(err()).toBe(
			`melian: melian records relay refused the batch: ${round.id}.json is a round whose account differs from what the base's tier and the round's own records give (otherChecks)\n`,
		);
	});

	it("refuses with --check what the relay refuses", async () => {
		const { round, relay, onState, err } = await pullRequest();
		expect(await relay(await artefact(round), undefined, "--check")).toBe(1);
		expect(onState()).toBeUndefined();
		expect(err()).toBe(
			`melian: melian records relay refused the batch: ${round.id}.json is a round that reads a record the batch does not hold\n`,
		);
	});

	it("refuses a fork's round, and melian/state is never created", async () => {
		const { check, round, relay, onState, err } = await pullRequest({
			fork: true,
			policy: "trust:\n  writers: true\ntiers:\n  full: [static.biome, static.mutation]\n",
			check: "static.mutation",
		});
		expect(await relay(await artefact(check, round))).toBe(1);
		expect(onState()).toBeUndefined();
		expect(err()).toBe(
			`melian: melian records relay refused the batch: ${round.id}.json is a kind of record the head's job may not hand over\n`,
		);
	});

	it("hands over what a fork's head may when the pusher is no writer", async () => {
		const { check, round, relay, onState } = await pullRequest({
			permission: "read",
			policy: "trust:\n  writers: true\ntiers:\n  full: [static.biome, static.mutation]\n",
			check: "static.mutation",
		});
		expect(await relay(await artefact(check, round))).toBe(1);
		expect(await relay(await artefact(check))).toBe(0);
		expect(onState()).toEqual([check.path]);
	});

	it("refuses a fork's record of a check the key-holding job runs itself", async () => {
		const { check, relay, onState, err } = await pullRequest({ permission: "read" });
		expect(await relay(await artefact(check))).toBe(1);
		expect(onState()).toBeUndefined();
		expect(err()).toBe(
			`melian: melian records relay refused the batch: ${check.id}.json is a check the job that holds the keys runs itself, so a fork's job may not hand it over\n`,
		);
	});

	it("refuses a pull request that moved from the approved head", async () => {
		const { changeset, check, relay, onState, err } = await pullRequest();
		expect(await relay(await artefact(check), { base: changeset.revision.base, head: "e".repeat(40) })).toBe(1);
		expect(onState()).toBeUndefined();
		expect(err()).toContain("so nothing was relayed");
	});

	it("refuses when the base does not trust writers", async () => {
		const { check, relay, onState, err } = await pullRequest({ policy: "tiers:\n  full: []\n" });
		expect(await relay(await artefact(check))).toBe(1);
		expect(onState()).toBeUndefined();
		expect(err()).toBe("melian: the base's melian.yaml does not set trust.writers: true, so nothing was relayed\n");
	});

	it("names only the store's code when the push fails, never git's words", async () => {
		const { check, account, round, relay, err } = await pullRequest({ unreachable: true });
		expect(await relay(await artefact(check, account, round))).toBe(1);
		expect(err()).toBe(
			"melian: melian/state refused or failed the relay (unreachable); repeat the relay, which completes a batch that landed in part. If its push failed: it goes to origin's own address, whatever a pushInsteadOf rule says, so an https origin needs an https login\n",
		);
	});

	it("says nothing of pushes when the store fails for another reason", async () => {
		const { check, account, round, relay, err } = await pullRequest();
		vi.spyOn(GitRecordStore.prototype, "add").mockRejectedValue(new RecordError("disposed", "git's words"));
		expect(await relay(await artefact(check, account, round))).toBe(1);
		expect(err()).toBe(
			"melian: melian/state refused or failed the relay (disposed); repeat the relay, which completes a batch that landed in part\n",
		);
	});

	describe("after main moves on from the base the gate approved", () => {
		it.each([false, true])("relays a round of the approved head, with --check %s", async (checkOnly) => {
			const { check, account, round, relay, onState } = await pullRequest({ mainMoved: { "b.ts": "1\n" } });
			const code = await relay(await artefact(check, account, round), undefined, ...(checkOnly ? ["--check"] : []));
			expect(code).toBe(0);
			if (!checkOnly) expect(onState()?.sort()).toEqual([check.path, account.path, round.path].sort());
		});

		it("judges the records under the policy the round read, not the base's tip", async () => {
			const { check, account, round, relay, onState } = await pullRequest({
				mainMoved: { "melian.yaml": "tiers:\n  full: [static.biome]\n" },
			});
			expect(await relay(await artefact(check, account, round))).toBe(0);
			expect(onState()?.sort()).toEqual([check.path, account.path, round.path].sort());
		});

		it.each([false, true])(
			"relays the approved base's round when the tip, trusting writers too, adds a check, with --check %s",
			async (checkOnly) => {
				const { check, account, round, relay, onState } = await pullRequest({
					mainMoved: { "melian.yaml": trusting.replace("[static.biome]", "[static.biome, static.tsc]") },
				});
				const code = await relay(
					await artefact(check, account, round),
					undefined,
					...(checkOnly ? ["--check"] : []),
				);
				expect(code).toBe(0);
				if (!checkOnly) expect(onState()?.sort()).toEqual([check.path, account.path, round.path].sort());
			},
		);

		it("refuses when only the base's tip trusts writers", async () => {
			const { check, account, round, relay, onState, err } = await pullRequest({
				policy: "tiers:\n  full: [static.biome]\n",
				mainMoved: { "melian.yaml": trusting },
			});
			expect(await relay(await artefact(check, account, round))).toBe(1);
			expect(err()).toContain("does not set trust.writers: true");
			expect(onState()).toBeUndefined();
		});

		it("refuses a pull request GitHub reports merging into a branch other than the default", async () => {
			const { check, account, round, relay, onState, err } = await pullRequest({ baseRef: "release" });
			expect(await relay(await artefact(check, account, round))).toBe(1);
			expect(err()).toContain("merges into release, not the default branch main,");
			expect(onState()).toBeUndefined();
		});

		it("refuses a pull request into main when the repository's default branch is another", async () => {
			const { check, account, round, relay, onState, err } = await pullRequest({ defaultBranch: "trunk" });
			expect(await relay(await artefact(check, account, round))).toBe(1);
			expect(err()).toContain("merges into main, not the default branch trunk,");
			expect(onState()).toBeUndefined();
		});

		it("refuses a base named by a branch, which resolves to the tip", async () => {
			const { changeset, check, account, round, relay, onState, err } = await pullRequest({
				mainMoved: { "b.ts": "1\n" },
			});
			expect(await relay(await artefact(check, account, round), { ...changeset.revision, base: "main" })).toBe(1);
			expect(err()).toContain("must be whole commit IDs, so nothing was relayed");
			expect(onState()).toBeUndefined();
		});

		it("decides a check and a relay with one guard", async () => {
			const guard = vi.spyOn(targets, "checkApproved");
			const { changeset, check, account, round, relay } = await pullRequest({ mainMoved: { "b.ts": "1\n" } });
			const batch = await artefact(check, account, round);
			expect(await relay(batch, undefined, "--check")).toBe(0);
			expect(await relay(batch)).toBe(0);
			const approved = { base: changeset.revision.base, head: changeset.revision.head };
			expect(guard.mock.calls.map((call) => ({ ...call[2] }))).toEqual([approved, approved]);
		});
	});

	it("relays a batch again, once the first relay has released the store", async () => {
		const { check, account, round, relay, onState } = await pullRequest();
		const written = await artefact(check, account, round);
		expect(await relay(written)).toBe(0);
		expect(await relay(written)).toBe(0);
		expect(onState()?.sort()).toEqual([check.path, account.path, round.path].sort());
	});

	it("checks the round against the tier the base's pull-request stage names", async () => {
		const policy = `${trusting}  relay: [static.biome]\nstages:\n  pull-request: relay\n`.replace(
			"full: [static.biome]",
			"full: [static.biome, static.tsc]",
		);
		const { check, account, round, relay } = await pullRequest({ policy });
		expect(await relay(await artefact(check, account, round), undefined, "--check")).toBe(0);
	});

	it("passes on an error that is not the store's in its own words", async () => {
		const { check, account, round, relay, onState, err } = await pullRequest({ env: { PATH: "/nonexistent" } });
		expect(await relay(await artefact(check, account, round))).toBe(1);
		expect(onState()).toBeUndefined();
		expect(err()).toMatch(/^melian: git rev-parse failed: /);
	});

	it("refuses a target that is no pull request", async () => {
		const io = { cwd: scratch(), env: {}, color: false, stdout: () => {}, stderr: () => {} };
		await expect(
			relayRecords(io, "main...feature", { from: "dir:x", expect: { base: "a", head: "b" } }),
		).rejects.toThrow('records relay takes a pull request such as "#12"');
	});

	it.each([
		[["records"], "records takes a subcommand: relay"],
		[
			["records", "relay", "main...feature", "--from", "dir:x", "--expect-base", "a", "--expect-head", "b"],
			"not a range",
		],
		[["records", "relay", "#7", "--expect-base", "a", "--expect-head", "b"], "takes one --from"],
		[["records", "relay", "#7", "--from", "file:x", "--expect-base", "a", "--expect-head", "b"], "takes one --from"],
		[
			["records", "relay", "#7", "--from", "dir:x", "--from", "dir:y", "--expect-base", "a", "--expect-head", "b"],
			"takes one --from",
		],
		[["records", "relay", "#7", "--from", "dir:x"], "takes --expect-base and --expect-head"],
		[["review", "#7", "--check"], "--check is only available for records relay"],
	])("refuses %j as usage", async (args, said) => {
		let stderr = "";
		const code = await main(args, {
			cwd: "/unused",
			env: {},
			color: false,
			stdout: () => {},
			stderr: (text) => {
				stderr += text;
			},
		});
		expect(code).toBe(64);
		expect(stderr).toContain(said);
	});
});

// GitHub's smart HTTP, as `git http-backend` serves it, behind basic authentication, so a push lands only when git
// finds a credential. The record job's push finds one through the helper `gh auth setup-git` writes to the runner's
// global git configuration.
async function guardedRemote(root: () => string) {
	const pushes: string[] = [];
	const server = createServer((request, response) => {
		const authorization = request.headers.authorization;
		if (authorization !== `Basic ${Buffer.from("relay:s3cret").toString("base64")}`) {
			response.writeHead(401, { "WWW-Authenticate": 'Basic realm="melian"' }).end();
			return;
		}
		const url = new URL(request.url ?? "/", "http://localhost");
		if (url.pathname.endsWith("/git-receive-pack")) pushes.push(url.pathname);
		const backend = spawn("git", ["http-backend"], {
			env: {
				...process.env,
				GIT_PROJECT_ROOT: root(),
				GIT_HTTP_EXPORT_ALL: "1",
				REMOTE_USER: "relay",
				REQUEST_METHOD: request.method ?? "GET",
				PATH_INFO: url.pathname,
				QUERY_STRING: url.search.slice(1),
				CONTENT_TYPE: request.headers["content-type"] ?? "",
			},
		});
		request.pipe(backend.stdin);
		const out: Buffer[] = [];
		backend.stdout.on("data", (chunk: Buffer) => out.push(chunk));
		backend.on("close", () => {
			const whole = Buffer.concat(out);
			const end = whole.indexOf("\r\n\r\n");
			const headers = whole.subarray(0, end).toString().split("\r\n");
			const status = headers.find((line) => line.startsWith("Status:"));
			response.statusCode = status === undefined ? 200 : Number(status.split(" ")[1]);
			for (const line of headers) {
				const colon = line.indexOf(":");
				if (!line.startsWith("Status:")) response.setHeader(line.slice(0, colon), line.slice(colon + 1).trim());
			}
			response.end(whole.subarray(end + 4));
		});
	});
	await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
	const { port } = server.address() as AddressInfo;
	return { url: `http://127.0.0.1:${port}`, pushes, close: () => new Promise((done) => server.close(done)) };
}

describe("the relay's push to an origin that needs a credential", { timeout: 60_000 }, () => {
	// The runner's git reads $HOME/.gitconfig, which `gh auth setup-git` writes with `git config --global`.
	async function relayWith(helper: boolean) {
		let root = "";
		const remote = await guardedRemote(() => root);
		const home = scratch();
		vi.stubEnv("HOME", home);
		vi.stubEnv("GIT_CONFIG_GLOBAL", undefined);
		if (helper) {
			const key = `credential.${remote.url}.helper`;
			execFileSync("git", ["config", "--global", "--add", key, ""]);
			execFileSync("git", [
				"config",
				"--global",
				"--add",
				key,
				"!f() { echo username=relay; echo password=s3cret; }; f",
			]);
		}
		try {
			// The credential is asked for by a server of the test's own, which is not GitHub, so its store is taken unjudged.
			vi.spyOn(RecordSource, "authenticated").mockImplementation((text, _label, root, cwd) =>
				RecordSource.resolve(text, root, cwd),
			);
			vi.spyOn(RecordSource, "ofRepository").mockImplementation((text, _repository, _label, root, cwd) =>
				RecordSource.resolve(text, root, cwd),
			);
			const pr = await pullRequest({ origin: `${remote.url}/origin.git` });
			root = dirname(pr.remote);
			const code = await pr.relay(await artefact(pr.check, pr.account, pr.round));
			return { code, pushes: remote.pushes, ...pr };
		} finally {
			await remote.close();
		}
	}

	it("lands with the helper in the global configuration", async () => {
		const { code, pushes, onState, check, account, round } = await relayWith(true);
		expect(code).toBe(0);
		expect(pushes).toEqual(["/origin.git/git-receive-pack"]);
		expect(onState()?.sort()).toEqual([check.path, account.path, round.path].sort());
	});

	it("says the store failed, and adds nothing, without one", async () => {
		const { code, pushes, onState, err } = await relayWith(false);
		expect(code).toBe(1);
		expect(pushes).toEqual([]);
		expect(onState()).toBeUndefined();
		expect(err()).toContain("melian/state refused or failed the relay (unreachable)");
	});
});
