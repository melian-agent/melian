import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { Changeset, type PullRequest } from "@melian-agent/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commit, createRepository, gitIn, removeRepository } from "../../pipeline/test/fixtures/repo.ts";
import type { Io } from "../src/commands.ts";
import { main } from "../src/main.ts";
import { RecordSource } from "../src/record-source.ts";
import type * as Target from "../src/target.ts";

// GitHub's answer for the pull request under review; the fetch is the local range's, so no network is read.
const answer = vi.hoisted(() => ({ head: undefined as { owner: string; name: string } | undefined, repo: "" }));
vi.mock("../src/target.ts", async (importOriginal) => {
	const actual = await importOriginal<typeof Target>();
	return {
		...actual,
		gitHubFor: async () => ({}),
		fetchedPullRequest: async () => {
			const changeset = await Changeset.resolve(answer.repo, "main...feature");
			const pullRequest: PullRequest = {
				repository: { owner: "melian-agent", name: "example" },
				number: 7,
				title: "Change",
				url: "https://github.com/melian-agent/example/pull/7",
				state: "open",
				base: { ref: "main", sha: changeset.revision.base },
				head: {
					ref: "feature",
					sha: changeset.revision.head,
					...(answer.head === undefined ? {} : { repository: answer.head }),
					writerError: "no writer is checked here",
				},
				fetch: { url: "https://github.com/melian-agent/example.git", headRef: "refs/pull/7/head" },
			};
			return { pullRequest, changeset };
		},
	};
});

let repo: string;
let io: Io & { stderr: ReturnType<typeof vi.fn<(text: string) => void>> };

beforeEach(() => {
	repo = createRepository();
	answer.repo = repo;
	commit(repo, { "melian.yaml": "trust:\n  writers: true\n", "a.ts": "a\n" });
	gitIn(repo, "checkout", "--quiet", "-b", "feature");
	commit(repo, { "a.ts": "a2\n" });
	gitIn(repo, "checkout", "--quiet", "--detach", "main");
	writeFileSync(join(repo, "script.json"), "{}");
	io = {
		cwd: repo,
		env: { MELIAN_TEST_SCRIPT: join(repo, "script.json"), MELIAN_STATE_DIR: join(repo, "state") },
		color: false,
		stdout: vi.fn<(text: string) => void>(),
		stderr: vi.fn<(text: string) => void>(),
	};
});

afterEach(() => {
	vi.restoreAllMocks();
	removeRepository(repo);
});

// The repositories a pull request review hands the store check, which decides whether the store is the pull request's own.
async function storeCheck() {
	const owedBy = vi.spyOn(RecordSource, "owedBy").mockRejectedValue(new Error("the store was checked"));
	expect(await main(["review", "#7", "--owed-from", "git:origin"], io)).toBe(2);
	expect(io.stderr.mock.calls.map(([text]) => text).join("")).toContain("the store was checked");
	return owedBy.mock.calls[0]![1];
}

describe("melian review --owed-from on a pull request", { timeout: 60_000 }, () => {
	it("hands the store check the pull request's repository and its head's", async () => {
		answer.head = { owner: "melian-agent", name: "example" };
		expect(await storeCheck()).toStrictEqual({
			kind: "pullRequest",
			repository: { owner: "melian-agent", name: "example" },
			head: { owner: "melian-agent", name: "example" },
		});
	});

	it("hands it no head when the provider names no repository for the head", async () => {
		answer.head = undefined;
		expect(await storeCheck()).toStrictEqual({
			kind: "pullRequest",
			repository: { owner: "melian-agent", name: "example" },
		});
	});
});
