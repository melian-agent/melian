import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DirectoryRecordStore, reviewPayloads, type StoredVerdict } from "@melian-agent/core";
import { buildGoldenRepository, loadGoldens } from "@melian-agent/evals";
import { backgroundContext as context, openSqliteStorage, RecordComparisons } from "@melian-agent/pipeline";
import { GitRecordStore } from "@melian-agent/state-git";
import { afterEach, describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const bin = join(root, "packages/cli/bin/melian.js");
const golden = loadGoldens().find((each) => each.name === "correctness-null-deref")!;
const range = "main...feature";

const gitEnv = {
	GIT_CONFIG_GLOBAL: "/dev/null",
	GIT_CONFIG_NOSYSTEM: "1",
	GIT_CONFIG_COUNT: "0",
	GIT_AUTHOR_NAME: "Melian Test",
	GIT_AUTHOR_EMAIL: "test@melian.invalid",
	GIT_COMMITTER_NAME: "Melian Test",
	GIT_COMMITTER_EMAIL: "test@melian.invalid",
};

const cleanup: string[] = [];

afterEach(() => {
	for (const path of cleanup.splice(0)) rmSync(path, { recursive: true, force: true });
});

function scratch(prefix: string): string {
	const path = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
	cleanup.push(path);
	return path;
}

function git(repo: string, ...args: string[]): string {
	return execFileSync("git", args, { cwd: repo, env: { ...process.env, ...gitEnv }, encoding: "utf8" }).trim();
}

type Setup = { repo: string; files: string; store: string; env: Record<string, string> };

function melian(setup: Setup, args: string[], state: string) {
	const result = spawnSync(process.execPath, [bin, ...args], {
		cwd: setup.repo,
		encoding: "utf8",
		env: { ...process.env, ...gitEnv, NO_COLOR: "1", ...setup.env, MELIAN_STATE_DIR: state },
		timeout: 60_000,
	});
	return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

const trusting = "tiers:\n  fast: [guardrails]\ntrust:\n  writers: true\n";

// The null-dereference golden, with a policy on main that trusts a record store's writers merged into the feature
// branch, and main as the default branch the clone's `origin/HEAD` names, as a clone of GitHub has it.
function checkout(policy = trusting): Setup {
	const { repo } = buildGoldenRepository(golden);
	cleanup.push(repo);
	git(repo, "checkout", "--quiet", "main");
	writeFileSync(join(repo, "melian.yaml"), policy);
	git(repo, "add", "melian.yaml");
	git(repo, "commit", "--quiet", "-m", "policy");
	git(repo, "checkout", "--quiet", "feature");
	git(repo, "merge", "--quiet", "--no-edit", "main");
	git(repo, "update-ref", "refs/remotes/origin/main", "main");
	git(repo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
	const files = scratch("melian-compare-records-");
	const script = join(files, "script.json");
	writeFileSync(script, JSON.stringify(golden.script));
	return {
		repo,
		files,
		store: join(files, "store"),
		env: { MELIAN_TEST_SCRIPT: script, XDG_CONFIG_HOME: scratch("melian-xdg-") },
	};
}

// Reviews the range with the real exporter writing its records to the setup's store, in a state directory of its own.
function exported(setup: Setup): { state: string; id: string } {
	const state = scratch("melian-state-");
	expect(melian(setup, ["review", range, "--records", `dir:${setup.store}`], state).status).toBe(1);
	const verdict = JSON.parse(melian(setup, ["findings", range, "--json"], state).stdout) as StoredVerdict;
	return { state, id: verdict.findings.block[0]!.properties.id };
}

function codexFile(files: string, findings: object[]): string {
	const path = join(files, "codex.json");
	writeFileSync(path, JSON.stringify({ verdict: "needs-attention", summary: "s", findings, next_steps: [] }));
	return path;
}

const codexFinding = (line: number, title: string) => ({
	severity: "high",
	title,
	body: `${title}, in detail.`,
	file: "src/user.ts",
	line_start: line,
	line_end: line,
	confidence: 0.9,
	recommendation: "",
});

const roundLine =
	/^Round ([0-9a-f]{64}) from dir:.+, [0-9a-f]{12}\.\.[0-9a-f]{12}, decided under the policy at [0-9a-f]{12}, which stands in for the base its review read\.$/;

describe("melian compare --records", { timeout: 120_000 }, () => {
	it("lists the store's rounds and matches a reviewer's file against one, with no review of it in the clone", () => {
		const setup = checkout();
		const { id } = exported(setup);
		const fresh = scratch("melian-state-");
		const head = git(setup.repo, "rev-parse", "feature");
		const base = git(setup.repo, "merge-base", "main", "feature");
		const path = codexFile(setup.files, [codexFinding(8, "Null manager"), codexFinding(1, "Interface is wide")]);

		const listed = melian(setup, ["compare", range, "--records", `dir:${setup.store}`], fresh);
		expect(listed).toMatchObject({ status: 0, stderr: "" });
		expect(listed.stdout).toMatch(new RegExp(`^[0-9a-f]{64}  ${base.slice(0, 12)}\\.\\.${head.slice(0, 12)}\\n$`));

		const result = melian(
			setup,
			["compare", range, "--records", `dir:${setup.store}`, "--head", "feature", "--from", `file:${path}`],
			fresh,
		);

		expect(result).toMatchObject({ status: 0, stderr: "" });
		const lines = result.stdout.split("\n");
		expect(lines[0]).toMatch(roundLine);
		expect(lines[0]!.match(roundLine)![1]).toBe(listed.stdout.slice(0, 64));
		expect(lines[1]).toBe(`Imported 2 from file:${path}.`);
		expect(lines[2]).toBe(`Compared 2 external findings with Melian's 1 at ${head.slice(0, 12)}.`);
		expect(lines[3]).toBe(
			"Matched: 1 external finding, covering 1 Melian finding. External only: 1. Melian only: 0. Skipped review bodies: 0.",
		);
		expect(lines[5]).toBe(`  ${id}`);
	});

	it("gives the same matches for one reviewer file as the round read from the clone's own store", () => {
		const setup = checkout();
		const { state } = exported(setup);
		const path = codexFile(setup.files, [codexFinding(8, "Null manager"), codexFinding(1, "Interface is wide")]);

		const local = melian(setup, ["compare", range, "--from", `file:${path}`], state);
		const recorded = melian(
			setup,
			["compare", range, "--records", `dir:${setup.store}`, "--head", "feature", "--from", `file:${path}`],
			scratch("melian-state-"),
		);

		expect(local.status).toBe(0);
		expect(recorded.status).toBe(0);
		expect(recorded.stdout.split("\n").slice(1).join("\n")).toBe(local.stdout);
	});

	it("gives one comparison whatever order the store's records arrived in, and whether or not the clone reviewed it", async () => {
		const setup = checkout();
		const { state } = exported(setup);
		const [changeset] = readdirSync(join(setup.store, "changesets"));
		const written = await DirectoryRecordStore.open(setup.store, reviewPayloads);
		const records = await written.list(changeset!);
		await written.close();
		const reversed = join(setup.files, "reversed");
		const other = await DirectoryRecordStore.open(reversed, reviewPayloads);
		for (const record of [...records].reverse()) await other.add([record]);
		await other.close();
		const path = codexFile(setup.files, [codexFinding(8, "Null manager")]);
		const compared = (store: string, at: string) =>
			melian(
				setup,
				["compare", range, "--records", `dir:${store}`, "--head", "feature", "--from", `file:${path}`],
				at,
			);

		const first = compared(setup.store, scratch("melian-state-"));
		const second = compared(reversed, scratch("melian-state-"));
		// The clone's own review of the round is derived state the comparison never reads.
		const reviewed = compared(setup.store, state);

		expect(first.status).toBe(0);
		expect(second.stdout.split("\n").slice(1)).toEqual(first.stdout.split("\n").slice(1));
		expect(reviewed.stdout).toBe(first.stdout);
	});

	it("records a judgement, keeps no evidence for a valid miss and succeeds, and exports what it read", async () => {
		const setup = checkout();
		exported(setup);
		const state = scratch("melian-state-");
		const path = codexFile(setup.files, [codexFinding(1, "Interface is wide")]);
		const head = ["--records", `dir:${setup.store}`, "--head", "feature"];
		const imported = melian(setup, ["compare", range, ...head, "--from", `file:${path}`], state);
		const external = /^ {2}([0-9a-f]{16}) {2}codex/m.exec(imported.stdout)![1]!;

		const judged = melian(
			setup,
			["compare", "adjudicate", range, external, "--verdict", "valid", "--reason", "no-owner", ...head],
			state,
		);

		expect(judged).toMatchObject({ status: 0, stderr: "" });
		expect(judged.stdout).toBe(
			`Adjudicated ${external} as valid by Melian Test <test@melian.invalid>.\nKept no evidence for ${external}: round ${roundLine.exec(imported.stdout.split("\n")[0]!)![1]} was read from records, and this clone holds no record of its round's run.\n`,
		);

		const markdown = melian(setup, ["compare", "export", range, "--records", `dir:${setup.store}`], state);
		expect(markdown).toMatchObject({ status: 0, stderr: "" });
		const base = git(setup.repo, "merge-base", "main", "feature");
		const tip = git(setup.repo, "rev-parse", "feature");
		expect(markdown.stdout).toContain(
			`was read from the records in dir:${setup.store}: base ${base.slice(0, 12)}, head ${tip.slice(0, 12)}, decided under the policy at ${base.slice(0, 12)}. No import named the head it reviewed.`,
		);
		expect(markdown.stdout).toContain(": no record.");
		const json = JSON.parse(
			melian(setup, ["compare", "export", range, "--records", `dir:${setup.store}`, "--json"], state).stdout,
		) as {
			comparisons: Record<string, { adjudications: Record<string, { current: { verdict: string } }> }>;
			readFrom: Record<string, object>;
			missCauses: { rounds: Record<string, Record<string, { firstRead: string }>> };
		};
		const [round] = Object.keys(json.readFrom);
		expect(json.readFrom[round!]).toEqual({
			store: `dir:${setup.store}`,
			policy: base,
			reportedHeads: [],
			base,
			head: tip,
			note: expect.stringContaining("stands in for the base"),
		});
		expect(json.comparisons[round!]!.adjudications[external]!.current.verdict).toBe("valid");
		expect(json.missCauses.rounds[round!]![external]!.firstRead).toBe("no record");

		// The stored document holds the person's acts and nothing derived from them.
		const [file] = readdirSync(state, { recursive: true }).filter((name) => String(name).endsWith(".sqlite"));
		const storage = await openSqliteStorage(join(state, String(file)));
		try {
			const held = await RecordComparisons.read(storage);
			expect(Object.keys(held[round!]!).sort()).toEqual(["acts", "base", "head", "id"]);
			expect(held[round!]!.acts.map((act) => act.kind)).toEqual(["import", "adjudicate"]);
		} finally {
			await storage.close(context);
		}
	});

	it("says what an export and stats leave out without --records", () => {
		const setup = checkout();
		exported(setup);
		const state = scratch("melian-state-");
		const path = codexFile(setup.files, [codexFinding(8, "Null manager")]);
		expect(
			melian(
				setup,
				["compare", range, "--records", `dir:${setup.store}`, "--head", "feature", "--from", `file:${path}`],
				state,
			).status,
		).toBe(0);

		const exportedWithout = melian(setup, ["compare", "export", range], state);
		const stats = melian(setup, ["compare", "stats"], state);

		expect(exportedWithout.status).toBe(1);
		expect(exportedWithout.stderr).toBe(
			`Comparisons read from records, not exported: 1; pass --records <store>.\nmelian: no comparison recorded; run melian compare ${range} first\n`,
		);
		expect(stats.status).toBe(0);
		expect(stats.stdout).toContain("Comparisons read from records, not counted: 1.\n");
	});

	it("refuses to compare one revision against a round of the clone's own and a round read from records", () => {
		const setup = checkout();
		const { state } = exported(setup);
		const path = codexFile(setup.files, [codexFinding(8, "Null manager")]);
		const recorded = [
			"compare",
			range,
			"--records",
			`dir:${setup.store}`,
			"--head",
			"feature",
			"--from",
			`file:${path}`,
		];
		const fresh = scratch("melian-state-");
		expect(melian(setup, recorded, fresh).status).toBe(0);
		expect(melian(setup, ["compare", range, "--from", `file:${path}`], state).status).toBe(0);

		const intoLocal = melian(setup, recorded, state);
		expect(melian(setup, ["review", range], fresh).status).toBe(1);
		const intoRecorded = melian(setup, ["compare", range, "--from", `file:${path}`], fresh);

		expect(intoLocal).toMatchObject({ status: 1, stdout: "" });
		expect(intoLocal.stderr).toContain("against a round it reviewed itself");
		expect(intoRecorded).toMatchObject({ status: 1, stdout: "" });
		expect(intoRecorded.stderr).toMatch(
			/against round [0-9a-f]{64}, read from records; name it with --records and --round/,
		);
	});

	it("reads the round from melian/state on a remote of the clone", async () => {
		const setup = checkout();
		exported(setup);
		const remote = join(setup.files, "remote.git");
		git(setup.repo, "init", "--quiet", "--bare", remote);
		git(setup.repo, "--git-dir", remote, "config", "maintenance.auto", "false");
		git(setup.repo, "remote", "add", "shared", remote);
		const [changeset] = readdirSync(join(setup.store, "changesets"));
		const listed = await DirectoryRecordStore.open(setup.store, reviewPayloads);
		const records = await listed.list(changeset!);
		await listed.close();
		const shared = await GitRecordStore.open({
			directory: join(setup.files, "writer"),
			remote,
			payloads: reviewPayloads,
		});
		await shared.add(records);
		await shared.close();
		const path = codexFile(setup.files, [codexFinding(8, "Null manager")]);

		const result = melian(
			setup,
			["compare", range, "--records", "git:shared", "--head", "feature", "--from", `file:${path}`],
			scratch("melian-state-"),
		);

		expect(result).toMatchObject({ status: 0, stderr: "" });
		expect(result.stdout.split("\n")[0]).toMatch(/^Round [0-9a-f]{64} from git:shared, /);
	});
});

describe("melian compare --records refuses", { timeout: 120_000 }, () => {
	it("a store whose base does not trust its writers, before opening it", () => {
		const setup = checkout("tiers:\n  fast: [guardrails]\n");
		const result = melian(setup, ["compare", range, "--records", "dir:missing"], scratch("melian-state-"));

		expect(result).toMatchObject({ status: 1, stdout: "" });
		expect(result.stderr).toMatch(
			/^melian: the default branch's melian\.yaml at [0-9a-f]{12} does not set trust\.writers: true, so no record in the store counts\n$/,
		);
	});

	it("a clone that names no default branch", () => {
		const setup = checkout();
		git(setup.repo, "symbolic-ref", "--delete", "refs/remotes/origin/HEAD");
		const result = melian(setup, ["compare", range, "--records", "dir:missing"], scratch("melian-state-"));

		expect(result).toMatchObject({ status: 1, stdout: "" });
		expect(result.stderr).toContain("names no default branch as refs/remotes/origin/HEAD");
	});

	it("a reviewer's file with no round named, and lists the rounds", () => {
		const setup = checkout();
		exported(setup);
		const path = codexFile(setup.files, [codexFinding(8, "Null manager")]);
		const result = melian(
			setup,
			["compare", range, "--records", `dir:${setup.store}`, "--from", `file:${path}`],
			scratch("melian-state-"),
		);

		expect(result).toMatchObject({ status: 1, stdout: "" });
		expect(result.stderr).toMatch(
			/^melian: name the round to compare with --round <id> or --head <sha>; the store's rounds are [0-9a-f]{64} at [0-9a-f]{12}\.\.[0-9a-f]{12}\n$/,
		);
	});

	it("a head no round reviewed, a round the store does not hold, and a store with no round", () => {
		const setup = checkout();
		exported(setup);
		const state = scratch("melian-state-");

		const head = melian(setup, ["compare", range, "--records", `dir:${setup.store}`, "--head", "main"], state);
		const round = melian(
			setup,
			["compare", range, "--records", `dir:${setup.store}`, "--round", "e".repeat(64)],
			state,
		);
		const empty = melian(setup, ["compare", "#7", "--records", `dir:${setup.store}`], state);
		git(setup.repo, "remote", "add", "origin", "https://github.com/owner/repo.git");
		const pull = melian(setup, ["compare", "#7", "--records", `dir:${setup.store}`, "--head", "feature"], state);

		expect(head).toMatchObject({ status: 1, stdout: "" });
		expect(head.stderr).toContain(`no round of ${range}, changeset `);
		expect(round).toMatchObject({ status: 1, stdout: "" });
		expect(round.stderr).toContain(`holds no round ${"e".repeat(64)} of ${range}`);
		expect(empty.status).toBe(1);
		expect(pull).toMatchObject({ status: 1, stdout: "" });
		expect(pull.stderr).toMatch(
			/^melian: no round of #7, changeset pull-[0-9a-f]+, which Melian derives from origin's owner\/repo; a fork or a renamed repository as origin derives another reviewed [0-9a-f]{12}; the record store holds no round of #7/,
		);
	});

	it("a round whose base the default branch does not hold", () => {
		const setup = checkout();
		exported(setup);
		// A default branch that shares no history with the round, though its policy trusts the store's writers.
		const blob = execFileSync("git", ["hash-object", "-w", "--stdin"], {
			cwd: setup.repo,
			input: trusting,
			encoding: "utf8",
		}).trim();
		const tree = execFileSync("git", ["mktree"], {
			cwd: setup.repo,
			input: `100644 blob ${blob}\tmelian.yaml\n`,
			encoding: "utf8",
		}).trim();
		const unrelated = git(setup.repo, "commit-tree", tree, "-m", "unrelated");
		git(setup.repo, "update-ref", "refs/remotes/origin/main", unrelated);

		const result = melian(
			setup,
			["compare", range, "--records", `dir:${setup.store}`, "--head", "feature"],
			scratch("melian-state-"),
		);

		expect(result).toMatchObject({ status: 1, stdout: "" });
		expect(result.stderr).toMatch(
			/is not an ancestor of the default branch's tip, [0-9a-f]{12}, so no policy on the default branch decides it\n$/,
		);
	});

	it("a round its records cannot stand for, and writes nothing", () => {
		const setup = checkout();
		exported(setup);
		const [changeset] = readdirSync(join(setup.store, "changesets"));
		const records = join(setup.store, "changesets", changeset!);
		const [account] = readdirSync(records, { recursive: true, withFileTypes: true }).filter(
			(entry) => entry.isFile() && entry.parentPath.includes("account"),
		);
		rmSync(join(account!.parentPath, account!.name));
		const state = scratch("melian-state-");
		const path = codexFile(setup.files, [codexFinding(8, "Null manager")]);

		const result = melian(
			setup,
			["compare", range, "--records", `dir:${setup.store}`, "--head", "feature", "--from", `file:${path}`],
			state,
		);

		expect(result).toMatchObject({ status: 1, stdout: "" });
		expect(result.stderr).toMatch(
			/^melian: the records cannot stand for the round, under the policy at [0-9a-f]{12}: round [0-9a-f]{64} /,
		);
		expect(readdirSync(state, { recursive: true }).filter((name) => String(name).endsWith(".sqlite"))).toEqual([]);
	});

	it.each([
		[
			["compare", "match", range, "a".repeat(16), "b".repeat(16), "--records", "dir:x"],
			"--records is available for compare, compare adjudicate and compare export",
		],
		[
			["compare", "stats", "--records", "dir:x"],
			"--records is available for compare, compare adjudicate and compare export",
		],
		[
			["compare", range, "--records", "dir:x", "--round", "r1"],
			"with --records, --round takes a round record's ID, 64 hex digits",
		],
		[
			["compare", range, "--records", "dir:x", "--round", "a".repeat(64), "--head", "feature"],
			"name the round with --round or --head, not both",
		],
		[
			["compare", "export", range, "--records", "dir:x", "--head", "feature"],
			"compare export --records exports every round compared from records; it takes no --round or --head",
		],
		[
			["compare", range, "--head", "feature"],
			"--head is only available for status merge-group and compare --records",
		],
		[
			["compare", range, "--records", "git:"],
			'compare --records git: takes a remote of the clone, such as "git:origin"',
		],
		[["compare", range, "--records", "store"], '--records takes a store such as "dir:<path>" or "git:origin"'],
	])("the command line %j", (args, message) => {
		const setup = checkout();
		const result = melian(setup, args, scratch("melian-state-"));

		expect(result).toMatchObject({ status: 64, stdout: "" });
		expect(result.stderr).toContain(message);
	});
});
