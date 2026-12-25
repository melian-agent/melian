import { chmodSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	Changeset,
	type DismissalPayloadV3,
	Finding,
	pullRequestChangesetId,
	Revision,
	reviewPayloads,
	SharedRecord,
} from "@melian-agent/core";
import { createGitHubProvider } from "@melian-agent/github";
import { backgroundContext as context, DismissError, DismissHarness } from "@melian-agent/pipeline";
import { GitRecordStore } from "@melian-agent/state-git";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeGitHub } from "../../github/test/fixtures/fake-github.ts";
import { moveTo, pullRequestState } from "../../github/test/fixtures/scenario.ts";
import { configsFor } from "../../pipeline/src/configurations.ts";
import { ReviewRecords } from "../../pipeline/src/review-records.ts";
import { baseAndHead, gitIn, isolatedGitEnv } from "../../pipeline/test/fixtures/repo.ts";
import { decideRecords } from "../src/commands.ts";
import { main } from "../src/main.ts";
import { openStorage, storagePath } from "../src/repository.ts";
import * as targets from "../src/target.ts";
import { ownRemote, sshServing } from "./fixtures/github-remote.ts";

// Issue #925: `melian dismiss "#7" --records git:origin` on a machine that never reviewed the pull request.

const cleanup: string[] = [];
beforeEach(() => {
	for (const [key, value] of Object.entries(isolatedGitEnv)) vi.stubEnv(key, value);
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	for (const path of cleanup.splice(0)) rmSync(path, { recursive: true, force: true });
});
function scratch(): string {
	const path = realpathSync(mkdtempSync(join(tmpdir(), "melian-dismiss-shared-")));
	cleanup.push(path);
	return path;
}

const reported = Finding.create({
	rule: "biome/lint",
	message: "Wrong result",
	file: "a.ts",
	startLine: 1,
	snippet: "2",
	occurrence: 0,
	severity: "P1",
	cause: "introduced",
	source: { check: "static.biome", version: "2.0.0" },
	explanation: { what: "Wrong", whyHere: "Here", whatToDo: "Fix it" },
}).toJSON();
const id = reported.properties.id;
const where = { revision: "", finding: id };

// Pull request #7, whose one round, made on another machine, stands on its repository's melian/state.
async function reviewedElsewhere(fork = false) {
	const policy = "trust:\n  writers: true\ntiers:\n  full: [static.biome]\n";
	const repo = baseAndHead({ "melian.yaml": policy, "a.ts": "1\n" }, { "a.ts": "2\n" });
	cleanup.push(repo);
	const remote = join(scratch(), "origin.git");
	gitIn(repo, "init", "--bare", "--quiet", remote);
	gitIn(repo, "--git-dir", remote, "config", "maintenance.auto", "false");
	gitIn(repo, "remote", "add", "origin", ownRemote);
	vi.stubEnv("GIT_SSH_COMMAND", sshServing(scratch(), remote));
	const range = await Changeset.resolve(repo, "main...feature");
	const changeset = range.withId(pullRequestChangesetId("github", { owner: "melian-agent", name: "example" }, 7));
	const state = pullRequestState();
	moveTo(state, changeset);
	if (fork) state.headRepository = { owner: "someone", name: "example" };
	const { owner, repo: name } = state;
	const provider = createGitHubProvider({ owner, repo: name, token: "test-token", fetch: fakeGitHub(state) });
	vi.spyOn(targets, "gitHubFor").mockResolvedValue(provider);
	// The command must fetch the pull request before it reads its refs, which this clone holds only from then on.
	vi.spyOn(targets, "fetchedPullRequest").mockImplementation(async () => {
		gitIn(repo, "update-ref", "refs/melian/pull/7/base", changeset.revision.base);
		gitIn(repo, "update-ref", "refs/melian/pull/7/head", changeset.revision.head);
		return { pullRequest: await provider.pullRequest(7), changeset };
	});
	const records = ReviewRecords.of(changeset.id, changeset.revision);
	const ran = { name: "static.biome", status: "ran" as const, version: "2.0.0", findings: 1, notes: [] };
	const check = records.check("d".repeat(64), ran, [reported]);
	const account = records.account({
		basis: null,
		checks: ["static.biome"],
		records: [check],
		filled: [],
		allowSkip: [],
		producers: [{ check: "static.biome", version: "2.0.0" }],
		resolutionPolicy: (
			await configsFor(repo, { kind: "revision", commit: changeset.revision.base }, [Finding.from(reported)])
		).fingerprint,
	});
	const round = records.round([check, account], undefined, [], []);
	const withState = async <T>(use: (store: GitRecordStore) => Promise<T>) => {
		const store = await GitRecordStore.open({ directory: scratch(), remote, payloads: reviewPayloads });
		try {
			return await use(store);
		} finally {
			await store.close();
		}
	};
	await withState((store) => store.add([check, account, round].map((each) => each.toJSON())));
	const said = { out: "", err: "" };
	const io = {
		cwd: repo,
		env: { ...process.env, MELIAN_STATE_DIR: scratch() } as NodeJS.ProcessEnv,
		stdout: (text: string) => {
			said.out += text;
		},
		stderr: (text: string) => {
			said.err += text;
		},
		color: false,
	};
	return {
		said,
		remote,
		check,
		round,
		changeset,
		dismissals: () =>
			withState(async (store) =>
				[...(await store.read(changeset.id)).records]
					.map((each) => SharedRecord.parseEnvelope(each))
					.filter(({ kind }) => kind === "dismissal"),
			),
		dismiss: (records: readonly string[] = ["--records", "git:origin"]) =>
			main(["dismiss", "#7", id, "--kind", "wont-fix", "--reason", "Meant.", ...records], io),
		// Storage of this machine for the pull request, which holds no review of it.
		storage: async () => (await openStorage(await storagePath(repo, changeset.id, io.env, false))).close(context),
		// What issue #806's report step asks once a dismissal lands, with no review on this machine.
		decided: async () => {
			const { repository, rounds } = await decideRecords(io, "#7", "git:origin");
			return { repository, rounds: rounds.map((each) => [each.round, each.read.verdict.reviewStatus().state]) };
		},
	};
}

describe("melian dismiss on a pull request's own store", { timeout: 60_000 }, () => {
	it("writes the dismissal to melian/state, and the records alone then decide success", async () => {
		const { said, check, round, changeset, dismissals, dismiss, decided } = await reviewedElsewhere();

		expect(await dismiss(), said.err).toBe(0);

		expect(said.err).toBe("");
		expect(said.out).toMatch(
			new RegExp(
				`^Dismissed biome/lint in a\\.ts line 1 \\(${id}\\) as [^\\n]+\\.\\nThis machine holds no review of [0-9a-f]+ with the finding, so it decided no verdict\\. The next review that reads the store counts the dismissal\\.\\n$`,
			),
		);
		const [made, ...others] = await dismissals();
		expect(others).toEqual([]);
		expect([made!.key, made!.payload as unknown as DismissalPayloadV3]).toEqual([
			id,
			expect.objectContaining({
				v: 3,
				kind: "wont-fix",
				reason: "Meant.",
				mitigatedBy: null,
				revision: Revision.key(changeset.revision),
				sightings: [{ round: round.id, record: check.id, finding: expect.stringMatching(/^[0-9a-f]{64}$/) }],
			}),
		]);
		expect(await decided()).toEqual({ repository: "melian-agent/example", rounds: [[round.id, "success"]] });
	});

	it("decides failure from the records until the dismissal lands", async () => {
		const { dismiss, decided, round } = await reviewedElsewhere();
		await targets.fetchedPullRequest("", {} as never, 7);
		expect((await decided()).rounds).toEqual([[round.id, "failure"]]);
		await dismiss();
		expect((await decided()).rounds).toEqual([[round.id, "success"]]);
	});

	it("says that the store failed, and may hold the record, when the push is refused", async () => {
		const { said, remote, dismissals, dismiss } = await reviewedElsewhere();
		const hook = join(remote, "hooks", "pre-receive");
		writeFileSync(hook, "#!/bin/sh\nexit 1\n");
		chmodSync(hook, 0o755);

		expect(await dismiss()).toBe(1);

		expect(said.out).toBe("");
		expect(said.err).toMatch(
			/^melian: the dismissal is not recorded, because the record store git:origin failed: melian\/state refused or failed the write \(\w+\); the store may hold its record, so run the command again\n$/,
		);
		rmSync(hook);
		expect(await dismissals()).toEqual([]);
		expect(await dismiss()).toBe(0);
	});

	it("answers from the store alone when this machine's storage holds no review of the head", async () => {
		const { said, dismissals, dismiss, storage } = await reviewedElsewhere();
		await storage();

		expect(await dismiss(), said.err).toBe(0);

		expect(said.out).toContain("so it decided no verdict");
		expect(await dismissals()).toHaveLength(1);
	});

	it("fetches nothing without --records, and says when this machine has no review", async () => {
		const { said, dismiss, storage } = await reviewedElsewhere();
		await targets.fetchedPullRequest("", {} as never, 7);
		vi.mocked(targets.fetchedPullRequest).mockClear();

		expect(await dismiss([])).toBe(1);
		const absent = said.err;
		await storage();
		said.err = "";
		expect(await dismiss([])).toBe(1);

		expect(absent).toContain("melian review");
		expect(said.err).toBe(absent);
		expect(targets.fetchedPullRequest).not.toHaveBeenCalled();
	});

	it.each([
		[
			new DismissError("storeFailed", "Raw.", { ...where, cause: new Error("full") }),
			"melian: the dismissal is not recorded, because the record store git:origin failed: full; the store may hold its record, so run the command again\n",
		],
		[new DismissError("reviewChanged", "The review changed.", where), "melian: The review changed.\n"],
		[new Error("Something else."), "melian: Something else.\n"],
	])("says why this machine's own verdict was not decided again: %s", async (error, message) => {
		const { said, dismissals, dismiss, storage } = await reviewedElsewhere();
		await storage();
		vi.spyOn(DismissHarness, "open").mockRejectedValue(error);

		expect(await dismiss()).toBe(1);

		expect([said.out, said.err]).toEqual(["", message]);
		expect(await dismissals()).toEqual([]);
	});

	it("refuses a fork's head, and writes nothing", async () => {
		const { said, dismissals, dismiss } = await reviewedElsewhere(true);

		expect(await dismiss()).toBe(1);

		expect(said.err).toContain("and this head is in someone/example");
		expect(await dismissals()).toEqual([]);
	});
});
