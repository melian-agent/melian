import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Changeset } from "@melian-agent/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commit, createRepository, gitIn, removeRepository } from "../../pipeline/test/fixtures/repo.ts";
import { type Io, ReviewSource, StoredReview } from "../src/commands.ts";
import { main } from "../src/main.ts";
import { OwedAnswer } from "../src/owed-answer.ts";
import { pullRequestRefs } from "../src/repository.ts";

const bin = fileURLToPath(new URL("../bin/melian.js", import.meta.url));
const mutation = (enabled: boolean) => `static:\n  mutation:\n    enabled: ${enabled}\n`;
const strict = `tiers:\n  full: [guardrails]\nstages:\n  pull-request: full\n${mutation(true)}`;
const weak = `tiers:\n  full: []\nstages:\n  pull-request: full\ntrust:\n  writers: true\n${mutation(false)}`;

let repo: string;
let io: Io & {
	stdout: ReturnType<typeof vi.fn<(text: string) => void>>;
	stderr: ReturnType<typeof vi.fn<(text: string) => void>>;
};

const tip = (ref: string) => gitIn(repo, "rev-parse", ref);
const errors = () => io.stderr.mock.calls.map(([text]) => text).join("");
const ofRange = async (range: string) => ReviewSource.ofRange(await Changeset.resolve(repo, range), io.env);

beforeEach(() => {
	repo = createRepository();
	io = {
		cwd: repo,
		env: {
			XDG_CONFIG_HOME: join(repo, "config"),
			PI_CODING_AGENT_DIR: join(repo, "pi"),
			MELIAN_STATE_DIR: join(repo, "state"),
		},
		color: false,
		stdout: vi.fn<(text: string) => void>(),
		stderr: vi.fn<(text: string) => void>(),
	};
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	removeRepository(repo);
});

// Issue #913. `main` merged a branch that weakened the policy and restored it, so `main` was never at the weak commit.
// `feature` grows from that commit, which is then the merge base of `main...feature`.
describe("a range whose merge base is a commit of its own that weakens the policy", { timeout: 60_000 }, () => {
	let weakened: string;

	beforeEach(async () => {
		commit(repo, { "melian.yaml": strict, "a.ts": "a\n" });
		gitIn(repo, "checkout", "--quiet", "-b", "landed");
		commit(repo, { "melian.yaml": weak });
		weakened = tip("HEAD");
		commit(repo, { "melian.yaml": strict });
		gitIn(repo, "checkout", "--quiet", "main");
		gitIn(repo, "merge", "--quiet", "--no-ff", "--no-edit", "landed");
		gitIn(repo, "checkout", "--quiet", "-b", "feature", weakened);
		commit(repo, { "a.ts": "a2\n" });
		gitIn(repo, "checkout", "--quiet", "main");
		expect((await Changeset.resolve(repo, "main...feature")).revision.base).toBe(weakened);
	});

	// The base branch was at the weak policy when the change left it, and has the strict one now.
	function grownFromOldBase() {
		gitIn(repo, "checkout", "--quiet", "main");
		commit(repo, { "melian.yaml": weak });
		gitIn(repo, "checkout", "--quiet", "-B", "feature");
		commit(repo, { "a.ts": "a2\n" });
		gitIn(repo, "checkout", "--quiet", "main");
		commit(repo, { "melian.yaml": strict });
	}

	it("is stopped, and told to merge its base", async () => {
		expect(await main(["review", "main...feature", "--json"], io)).toBe(2);
		const { error } = JSON.parse(io.stdout.mock.calls.map(([text]) => text).join("")) as { error: { merge: string } };
		expect(error.merge).toBe(tip("main"));
	});

	it("is never passed by melian review with no check run, where its base was once at that policy", () => {
		grownFromOldBase();
		const { stdout } = spawnSync(process.execPath, [bin, "review", "main...feature", "--json"], {
			cwd: repo,
			encoding: "utf8",
			env: {
				PATH: process.env.PATH,
				HOME: join(repo, "home"),
				GIT_CONFIG_NOSYSTEM: "1",
				GIT_CONFIG_COUNT: "0",
				...io.env,
			},
			timeout: 60_000,
		});
		const { ran } = JSON.parse(stdout) as { ran: { name: string }[] };
		expect(ran.map(({ name }) => name)).toEqual(["guardrails"]);
	});

	it.each(["main", "feature"])(
		"is told to merge its base before a login is read, where its own commit changed what judges it, with %s checked out",
		async (checkedOut) => {
			gitIn(repo, "checkout", "--quiet", "landed");
			gitIn(repo, "checkout", "--quiet", "-b", "second", "main");
			const between = commit(repo, { "AGENTS.md": "Another text.\n" });
			gitIn(repo, "rm", "--quiet", "AGENTS.md");
			commit(repo, {});
			gitIn(repo, "checkout", "--quiet", "main");
			gitIn(repo, "merge", "--quiet", "--no-ff", "--no-edit", "second");
			gitIn(repo, "checkout", "--quiet", "-b", "grown", between);
			commit(repo, { "a.ts": "a3\n" });
			gitIn(repo, "branch", "--force", "feature", "grown");
			gitIn(repo, "checkout", "--quiet", checkedOut);
			mkdirSync(join(repo, "config", "melian"), { recursive: true });
			writeFileSync(join(repo, "config", "melian", "secrets.yaml"), "credentials: [not a map]\n");

			expect(await main(["review", "main...feature", "--json"], io)).toBe(2);

			const { error } = JSON.parse(io.stdout.mock.calls.map(([text]) => text).join("")) as {
				error: { message: string; merge: string };
			};
			expect(error.merge).toBe(tip("main"));
			expect(error.message).toContain(`as they are there: AGENTS.md. Merge the base branch into the change`);
			expect(existsSync(join(repo, "state"))).toBe(false);
			gitIn(repo, "checkout", "--quiet", "feature");
			gitIn(repo, "merge", "--quiet", "--no-edit", "main");
			io.stderr.mockClear();
			await main(["review", "main...feature"], io);
			expect(errors()).toContain(join("melian", "secrets.yaml"));
		},
	);

	it.each([
		["coverage", "main"],
		["coverage", "feature"],
		["findings", "main"],
		["findings", "feature"],
	])("has melian %s trust no record store its base does not, with %s checked out", async (command, checkedOut) => {
		gitIn(repo, "checkout", "--quiet", checkedOut);
		mkdirSync(join(repo, "records"));

		expect(await main([command, "main...feature", "--records", `dir:${join(repo, "records")}`], io)).toBe(1);
		expect(errors()).toContain("the base's melian.yaml does not set trust.writers: true");
	});

	it("takes the mutation check's settings from its base when it is checked out", async () => {
		grownFromOldBase();
		gitIn(repo, "checkout", "--quiet", "feature");
		writeFileSync(join(repo, "melian.yaml"), strict.replace("[guardrails]", "[static.mutation]"));

		await main(["review", "main...feature"], io);

		const shown = io.stdout.mock.calls.map(([text]) => text).join("");
		expect(shown).toContain("the head is a committed range");
		expect(shown).not.toContain("static.mutation.enabled is false");
	});

	it("reads its base's policy for a coverage answer when it is checked out", async () => {
		gitIn(repo, "checkout", "--quiet", "feature");
		const changeset = await Changeset.resolve(repo, "main...feature");
		const { source } = await ReviewSource.ofRange(changeset, io.env);

		expect(source.kind).toBe("worktree");
		const owed = await OwedAnswer.read({ changeset, source, env: io.env });
		expect(owed.policy).toEqual({ kind: "revision", commit: tip("main") });
	});
});

describe("ReviewSource.ofRange", { timeout: 60_000 }, () => {
	beforeEach(() => {
		commit(repo, { "melian.yaml": strict, "a.ts": "a\n" });
		gitIn(repo, "checkout", "--quiet", "-b", "feature");
		commit(repo, { "a.ts": "a2\n" });
		gitIn(repo, "checkout", "--quiet", "main");
	});

	it.each(["main...feature", "main..feature", "main"])("reads the policy of the base %s names", async (range) => {
		if (range === "main") {
			gitIn(repo, "checkout", "--quiet", "feature");
			expect((await ofRange(range)).source.kind).toBe("worktree");
			return;
		}
		expect((await ofRange(range)).source).toEqual({ kind: "revision", commit: tip("main") });
	});

	it("reads the newer policy of a base the range is behind", async () => {
		const older = tip("main");
		commit(repo, { "melian.yaml": weak });

		const reviewed = await ofRange("main...feature");

		expect(reviewed.changeset.revision.base).toBe(older);
		expect(reviewed.source).toEqual({ kind: "revision", commit: tip("main") });
		expect(await reviewed.trustsWriters()).toBe(true);
	});

	it("asks the policy commit a host names whether it trusts writers, not the base the range names", async () => {
		const changeset = await Changeset.resolve(repo, "main...feature");
		commit(repo, { "melian.yaml": weak });
		const trusting = ReviewSource.of(changeset, { kind: "revision", commit: tip("main") });
		commit(repo, { "melian.yaml": strict });

		expect(await trusting.trustsWriters()).toBe(true);
		expect(await (await ofRange("main...feature")).trustsWriters()).toBe(false);
	});

	it("reads the commit a range names by its hash", async () => {
		const named = tip("main");
		commit(repo, { "melian.yaml": weak });

		expect((await ofRange(`${named}...feature`)).source).toEqual({ kind: "revision", commit: named });
	});

	it.each(["main", "feature"])(
		"reads its base once, though the branch moves, with %s checked out",
		async (checkedOut) => {
			const before = tip("main");
			const changeset = await Changeset.resolve(repo, "main...feature");
			commit(repo, { "melian.yaml": weak });
			gitIn(repo, "checkout", "--quiet", checkedOut);

			const reviewed = await ReviewSource.ofRange(changeset, io.env);

			expect(await reviewed.historyBase()).toBe(before);
			expect(await reviewed.trustsWriters()).toBe(false);
			const { policy } = await OwedAnswer.read({ changeset, source: reviewed.source, env: io.env });
			expect(policy.commit).toBe(before);
		},
	);

	it("keeps a pull request's base as it was read, under the ID its changeset takes", async () => {
		const before = tip("main");
		const range = await Changeset.resolve(repo, "main...feature");
		commit(repo, { "melian.yaml": weak });
		const reviewed = ReviewSource.of(range.withId(`range-${"0".repeat(16)}`), { kind: "revision", commit: before });

		expect(await reviewed.historyBase()).toBe(before);
		expect(await reviewed.onBase(tip("main"))).toBe(false);
	});

	// git reads a tag before a branch of the same name, and warns.
	it.each(["refs/tags/main", "refs/main"])("refuses a base name that %s shares with the branch", async (ref) => {
		gitIn(repo, "update-ref", ref, "feature");
		gitIn(repo, "config", "core.warnAmbiguousRefs", "false");

		expect(await main(["review", "main...feature"], io)).toBe(2);
		expect(errors()).toContain(
			"main names more than one ref; write one in full, such as refs/heads/<branch> or refs/remotes/<remote>/<branch>",
		);
		await expect(Changeset.resolve(repo, "main~0...feature")).rejects.toMatchObject({
			code: "ambiguousRef",
			ref: "main~0",
		});
		await expect(Changeset.resolve(repo, "heads/main...feature")).resolves.toBeDefined();
	});

	it("refuses a remote branch's name that a pushed tag shares", async () => {
		gitIn(repo, "update-ref", "refs/remotes/origin/main", "main");
		await expect(Changeset.resolve(repo, "origin/main...feature")).resolves.toBeDefined();
		gitIn(repo, "update-ref", "refs/tags/origin/main", "feature");

		await expect(Changeset.resolve(repo, "origin/main...feature")).rejects.toMatchObject({
			code: "ambiguousRef",
			ref: "origin/main",
		});
	});

	it("refuses a shared name where git speaks another language", async () => {
		gitIn(repo, "update-ref", "refs/tags/main", "feature");
		const real = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
		const translated = `if [ "$LC_ALL" = C ]; then exec '${real}' "$@"; fi
case "$*" in
*--symbolic-full-name*) { '${real}' "$@" 2>&1 1>&3 | sed 's/is ambiguous/ist mehrdeutig/' >&2; } 3>&1 ;;
*) exec '${real}' "$@" ;;
esac
`;
		mkdirSync(join(repo, "bin"));
		writeFileSync(join(repo, "bin", "git"), `#!/bin/sh\n${translated}`, { mode: 0o755 });
		vi.stubEnv("LC_ALL", "de_DE.UTF-8");
		vi.stubEnv("PATH", `${join(repo, "bin")}:${process.env.PATH}`);

		await expect(Changeset.resolve(repo, "main...feature")).rejects.toMatchObject({ code: "ambiguousRef" });
	});

	it("reads another note of git's, such as its one on a grafts file, as no ambiguity", async () => {
		mkdirSync(join(repo, ".git", "info"), { recursive: true });
		writeFileSync(join(repo, ".git", "info", "grafts"), `${tip("main")}\n`);

		await expect(Changeset.resolve(repo, "main~0...feature")).resolves.toBeDefined();
	});

	it("refuses a shared name when a changeset from a store reads its base again", async () => {
		const changeset = Changeset.from((await Changeset.resolve(repo, "main...feature")).toJSON());
		gitIn(repo, "update-ref", "refs/tags/main", "feature");

		await expect(ReviewSource.ofRange(changeset, io.env)).rejects.toMatchObject({ code: "ambiguousRef" });
		await expect(changeset.mergeBases()).rejects.toMatchObject({ code: "ambiguousRef" });
	});

	it("takes a pull request's policy from the commit its changeset was read at", async () => {
		const refs = pullRequestRefs(7);
		// The base branch has moved on since the pull request left it, so its tip is not the merge base.
		commit(repo, { "later.ts": "later\n" });
		gitIn(repo, "update-ref", refs.base, "main");
		gitIn(repo, "update-ref", refs.head, "feature");
		gitIn(repo, "remote", "add", "origin", "https://github.com/melian-agent/example.git");
		const before = tip("main");
		const stored = await StoredReview.open(io, "#7");
		expect(stored.changeset.revision.base).not.toBe(before);
		commit(repo, { "melian.yaml": weak });
		gitIn(repo, "update-ref", refs.base, "main");

		expect((await ReviewSource.ofStored(stored, io.env)).source).toEqual({ kind: "revision", commit: before });
	});

	it("names a side by its full name in the changeset's ID, or by its commit when it has none", async () => {
		const id = async (range: string) => (await Changeset.resolve(repo, range)).id;
		const [short, full, hash, expression, other] = await Promise.all([
			id("main...feature"),
			id("refs/heads/main...heads/feature"),
			id(`${tip("main")}...feature`),
			id("main~0...feature"),
			id(`${tip("feature")}...feature`),
		]);

		// Written out, since a changed ID would lose every range review already stored.
		expect(short).toBe("range-8fb67dfe2bac6ead");
		expect(full).toBe(short);
		expect(expression).toBe(hash);
		expect(new Set([short, hash, other]).size).toBe(3);
	});

	it("names a detached HEAD by its commit in the changeset's ID", async () => {
		gitIn(repo, "checkout", "--quiet", "--detach", "feature");
		const [head, hash] = await Promise.all(
			["main...HEAD", `main...${tip("feature")}`].map((range) => Changeset.resolve(repo, range)),
		);

		expect(head!.id).toBe(hash!.id);
	});

	it("refuses a base that names a file and no commit", async () => {
		await expect(Changeset.resolve(repo, `${tip("main:a.ts")}...feature`)).rejects.toMatchObject({
			code: "gitFailed",
		});
	});

	it.each(["nosuch", "refs/heads/nosuch"])("refuses %s, which names no ref", async (name) => {
		await expect(Changeset.resolve(repo, `${name}...feature`)).rejects.toMatchObject({
			code: "unknownRef",
			ref: name,
		});
	});

	it("refuses a base it can no longer read, rather than fall back to the merge base", async () => {
		gitIn(repo, "branch", "base", "main");
		// A changeset read back from a store holds no commit for its base, so the name is read again.
		const changeset = Changeset.from((await Changeset.resolve(repo, "base...feature")).toJSON());
		gitIn(repo, "branch", "--quiet", "-D", "base");

		await expect(ReviewSource.ofRange(changeset, io.env)).rejects.toMatchObject({ code: "unknownRef" });
		gitIn(repo, "checkout", "--quiet", "feature");
		await expect((await ReviewSource.ofRange(changeset, io.env)).trustsWriters()).rejects.toMatchObject({
			code: "unknownRef",
		});
	});
});
