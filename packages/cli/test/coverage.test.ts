import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import {
	type AccountPayloadV4,
	Changeset,
	canonicalJson,
	DirectoryRecordStore,
	Finding,
	Lens,
	loadConfig,
	RecordError,
	Revision,
	reviewPayloads,
	SharedRecord,
	Standards,
} from "@melian-agent/core";
import { createGitHubProvider } from "@melian-agent/github";
import { ChangeLenses, FilePolicies, TreePairs } from "@melian-agent/pipeline";
import { GitRecordStore } from "@melian-agent/state-git";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeGitHub } from "../../github/test/fixtures/fake-github.ts";
import { moveTo, pullRequestState } from "../../github/test/fixtures/scenario.ts";
import { configsFor } from "../../pipeline/src/configurations.ts";
import { diffRowsDigest, reviewFiles } from "../../pipeline/src/lens-tools.ts";
import { ReviewRecords } from "../../pipeline/src/review-records.ts";
import { commit, createRepository, gitIn, removeRepository } from "../../pipeline/test/fixtures/repo.ts";
import { RecordRepository } from "../../state-git/src/repository.ts";
import { type Io, ReviewSource } from "../src/commands.ts";
import { main } from "../src/main.ts";
import { OwedAnswer } from "../src/owed-answer.ts";
import { RecordSource } from "../src/record-source.ts";
import * as targets from "../src/target.ts";
import { ownRemote, sshServing } from "./fixtures/github-remote.ts";

const policy =
	"tiers:\n  full: [lens.correctness]\nmodels:\n  medium: { model: fake/medium }\n  heavy: { model: fake/heavy }\n";

let repo: string;
// A plan is written outside the checkout, which holds the head's files and so the head's links.
let outside: string;
let planPath: string;
let io: Io & {
	stdout: ReturnType<typeof vi.fn<(text: string) => void>>;
	stderr: ReturnType<typeof vi.fn<(text: string) => void>>;
};

beforeEach(() => {
	repo = createRepository();
	outside = realpathSync(mkdtempSync(join(tmpdir(), "melian-plan-")));
	planPath = join(outside, "plan.json");
	commit(repo, { "melian.yaml": policy, "a.ts": "a\n", "b.ts": "b\n" });
	gitIn(repo, "checkout", "--quiet", "-b", "feature");
	commit(repo, { "a.ts": "a2\n", "b.ts": "b2\n" });
	io = {
		cwd: repo,
		env: { XDG_CONFIG_HOME: join(repo, "config"), PI_CODING_AGENT_DIR: join(repo, "pi") },
		color: false,
		stdout: vi.fn<(text: string) => void>(),
		stderr: vi.fn<(text: string) => void>(),
	};
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
	removeRepository(repo);
	rmSync(outside, { recursive: true, force: true });
});

// The version of the built-in lens `name`, which every row it covers names; no test here gives a folder variant.
const versionOf = async (name: string) =>
	(await Lens.load(repo, { kind: "revision", commit: "main" }, ["a.ts"])).find((lens) => lens.name === name)!.version;

// A counted correctness run that read `key` whole at careful under the digest a band of `floor` gives it, with its round.
async function stage(store: string, floor: "quick" | "careful", key: string) {
	const changeset = await Changeset.resolve(repo, "main...feature");
	const { revision } = changeset;
	const policy = { kind: "revision", commit: revision.base } as const;
	const { config } = await loadConfig(repo, policy, ".");
	const lenses = await Lens.load(repo, policy, revision.paths());
	const policies = await FilePolicies.read({
		changeset,
		policy,
		lenses: await ChangeLenses.read({
			changeset,
			lenses,
			config,
			tier: "full",
			policy,
			floor,
		}),
		config,
		standards: await Standards.load(repo, policy, revision.paths()),
		floor,
	});
	const lens = policies.lenses(key).find(({ name }) => name === "correctness")!;
	const records = ReviewRecords.of(changeset.id, revision);
	const file = reviewFiles(revision.files).find(({ path }) => path === key)!;
	const run = records.lens(
		{ name: lens.name, version: lens.version, level: "careful", request: key[0]!.repeat(64), probe: false },
		{ status: "done", model: "fake/heavy" },
		[],
		{
			name: "lens.correctness",
			status: "ran",
			version: lens.version,
			level: "careful",
			lineage: { model: "fake/heavy", by: "melian.yaml", outside: false },
		},
		{
			coverageVersion: 1,
			mergeBases: 1,
			shown: [
				{
					...(await TreePairs.ofChange(changeset)).entries(key),
					rows: diffRowsDigest(file),
					whole: true,
					policy: policies.digest(key, lens)!.value,
				},
			],
		},
	);
	const writer = await DirectoryRecordStore.open(store, reviewPayloads);
	await writer.add([run, records.round([run], undefined, [], [])].map((record) => record.toJSON()));
	await writer.close();
	return run.id;
}

const printed = () => io.stdout.mock.calls.map(([text]) => text).join("");
const errors = () => io.stderr.mock.calls.map(([text]) => text).join("");

describe("melian coverage", { timeout: 60_000 }, () => {
	it("owes every file to every lens when no record store is named", async () => {
		expect(await main(["coverage", "main...feature"], io)).toBe(0);

		expect(printed()).toBe(
			`a.ts  correctness ${await versionOf("correctness")}  owed: noRecord\nb.ts  correctness ${await versionOf("correctness")}  owed: noRecord\n0 covered reads came from runs their budget ended.\n`,
		);
	});

	it("owes each file to the lenses of the tier the pull-request stage names", async () => {
		commit(repo, {
			"melian.yaml":
				"tiers:\n  full: [lens.correctness]\n  light: [lens.conventions]\nstages:\n  pull-request: light\nmodels:\n  medium: { model: fake/medium }\n  heavy: { model: fake/heavy }\n",
		});
		gitIn(repo, "checkout", "--quiet", "main");
		gitIn(repo, "merge", "--quiet", "--ff-only", "feature");
		gitIn(repo, "checkout", "--quiet", "-b", "next");
		commit(repo, { "a.ts": "a3\n" });

		expect(await main(["coverage", "main...next", "--json"], io)).toBe(0);

		expect(JSON.parse(printed()).rows).toEqual([
			{
				key: "a.ts",
				lens: "conventions",
				version: await versionOf("conventions"),
				level: "quick",
				owed: true,
				reasons: ["noRecord"],
				records: { noRecord: [] },
				coveredBy: [],
			},
		]);
	});

	it("refuses a policy read from a working tree, which no coverage answer can rest on", async () => {
		const changeset = await Changeset.resolve(repo, "main...feature");
		const source = ReviewSource.of(changeset, { kind: "worktree", preferences: undefined });

		await expect(source.filePolicies("careful", [])).rejects.toThrow("coverage reads only a committed policy");
	});

	it("reads a pull request's policy from its base branch's tip, not from the diff's merge base", async () => {
		gitIn(repo, "checkout", "--quiet", "main");
		commit(repo, {
			"melian.yaml":
				"tiers:\n  full: [lens.correctness]\n  light: [lens.conventions]\nstages:\n  pull-request: light\nmodels:\n  medium: { model: fake/medium }\n  heavy: { model: fake/heavy }\n",
		});
		const tip = gitIn(repo, "rev-parse", "HEAD");
		gitIn(repo, "checkout", "--quiet", "feature");
		// Stands in for a stored review of a pull request, whose policy is its base branch's tip as last fetched.
		vi.spyOn(ReviewSource, "ofStored").mockImplementation(async (stored) =>
			ReviewSource.of(stored.changeset, { kind: "revision", commit: tip }),
		);

		expect(await main(["coverage", "main...feature"], io)).toBe(0);

		expect(printed()).toBe(
			`a.ts  conventions ${await versionOf("conventions")}  owed: noRecord\nb.ts  conventions ${await versionOf("conventions")}  owed: noRecord\n0 covered reads came from runs their budget ended.\n`,
		);
	});

	it("names in the plan the policy's commit, tier and floor, where the policy is the base branch's tip", async () => {
		gitIn(repo, "checkout", "--quiet", "main");
		commit(repo, {
			"melian.yaml":
				"tiers:\n  full: [lens.correctness]\n  light: [lens.conventions]\nstages:\n  pull-request: light\nmodels:\n  medium: { model: fake/medium }\n  heavy: { model: fake/heavy }\n",
		});
		const tip = gitIn(repo, "rev-parse", "HEAD");
		gitIn(repo, "checkout", "--quiet", "feature");
		vi.spyOn(ReviewSource, "ofStored").mockImplementation(async (stored) =>
			ReviewSource.of(stored.changeset, { kind: "revision", commit: tip }),
		);

		expect(await main(["coverage", "main...feature", "--plan", planPath], io)).toBe(0);

		const plan = JSON.parse(readFileSync(planPath, "utf8"));
		expect(plan.policy).toEqual({ commit: tip, tier: "light", floor: "careful" });
		expect(plan.mergeBases).not.toContain(tip);
	});

	it("refuses a record store when the base does not trust writers, since no record in it counts", async () => {
		expect(await main(["coverage", "main...feature", "--records", `dir:${join(repo, "store")}`], io)).toBe(1);

		expect(printed()).toBe("");
		expect(errors()).toContain("does not set trust.writers: true");
	});

	it.each([
		["leaves trust.writers unset", undefined],
		["sets trust.writers: false", "trust:\n  writers: false\n"],
	])("refuses a git: store, opening none and writing no plan, when the base %s", async (_, trust) => {
		if (trust !== undefined) {
			gitIn(repo, "checkout", "--quiet", "main");
			commit(repo, { "melian.yaml": `${policy}${trust}` });
			gitIn(repo, "checkout", "--quiet", "feature");
		}
		const opened = vi.spyOn(GitRecordStore, "open");

		expect(await main(["coverage", "main...feature", "--records", "git:shared", "--plan", planPath], io)).toBe(1);

		expect(errors()).toContain("does not set trust.writers: true");
		expect(opened).not.toHaveBeenCalled();
		expect(existsSync(planPath)).toBe(false);
	});

	it("refuses a record store that does not exist, rather than reading it as empty", async () => {
		gitIn(repo, "checkout", "--quiet", "main");
		commit(repo, { "melian.yaml": `${policy}trust:\n  writers: true\n` });
		gitIn(repo, "checkout", "--quiet", "feature");
		gitIn(repo, "merge", "--quiet", "--no-edit", "main");

		expect(await main(["coverage", "main...feature", "--records", "dir:missing"], io)).toBe(1);

		expect(printed()).toBe("");
		expect(errors()).toContain(`no record store at ${join(repo, "missing")}`);
	});

	it("fails on a record store it cannot list, rather than reading it as empty", async () => {
		gitIn(repo, "checkout", "--quiet", "main");
		commit(repo, { "melian.yaml": `${policy}trust:\n  writers: true\n` });
		gitIn(repo, "checkout", "--quiet", "feature");
		gitIn(repo, "merge", "--quiet", "--no-edit", "main");
		const store = join(repo, "store");
		const covering = await stage(store, "quick", "a.ts");
		const [file] = readdirSync(store, { recursive: true, encoding: "utf8" }).filter((path) =>
			path.endsWith(`${covering}.json`),
		);
		writeFileSync(join(store, file!), "not a record");

		expect(await main(["coverage", "main...feature", "--records", `dir:${store}`], io)).toBe(1);

		expect(printed()).toBe("");
		expect(errors()).not.toBe("");
	});

	it.each([
		["asks the verifier about", "still applies there", '["**"]', true],
		["leaves open, with no candidate,", "has left the policy there", '["*.ts"]', false],
	])("e0417a07: %s a finding in a file outside the change whose lens %s", async (_, _policy, paths, candidate) => {
		gitIn(repo, "checkout", "--quiet", "main");
		commit(repo, {
			"melian.yaml": `${policy}trust:\n  writers: true\nlenses:\n  correctness: { paths: ${paths} }\n`,
			"src/session.ts": "x\n",
		});
		gitIn(repo, "checkout", "--quiet", "feature");
		gitIn(repo, "merge", "--quiet", "--no-edit", "main");
		const changeset = await Changeset.resolve(repo, "main...feature");
		const { base, head } = changeset.revision;
		const version = await versionOf("correctness");
		const finding = Finding.create({
			rule: "wrong-result",
			message: "Wrong result",
			file: "src/session.ts",
			startLine: 1,
			snippet: "x",
			occurrence: 0,
			severity: "P1",
			cause: "introduced",
			source: { check: "lens.correctness", version: `${version}@careful` },
			explanation: { what: "Wrong", whyHere: "Here", whatToDo: "Fix it" },
		}).toJSON();
		const records = ReviewRecords.of(changeset.id, changeset.revision);
		const run = records.lens(
			{ name: "correctness", version, level: "careful", request: "a".repeat(64), probe: false },
			{ status: "done", model: "fake/heavy" },
			[
				{
					finding,
					cited: [(await TreePairs.ofPaths(repo, base, head, ["src/session.ts"])).entries("src/session.ts")],
				},
			],
		);
		const store = join(repo, "store");
		const writer = await DirectoryRecordStore.open(store, reviewPayloads);
		await writer.add([run, records.round([run], undefined, [], [])].map((record) => record.toJSON()));
		await writer.close();

		expect(await main(["coverage", "main...feature", "--records", `dir:${store}`, "--json"], io)).toBe(0);

		const answer = JSON.parse(printed());
		// What a round decides from, each report whole with its dismissals, is no part of what the command prints.
		expect(answer).not.toHaveProperty("settled");
		expect(answer.findings).toMatchObject([
			{ id: finding.properties.id, standing: true, candidate, open: [{ record: run.id }] },
		]);
		expect(answer.candidates).toHaveLength(candidate ? 1 : 0);
	});

	// A review of a range whose head is checked out holds bands to quick, and with the head elsewhere to careful, while
	// both read policy from the base. The floor is hashed, so coverage must read the review's.
	it.each([
		{ head: "checked out", floor: "quick", other: "careful" },
		{ head: "not checked out", floor: "careful", other: "quick" },
	] as const)(
		"reads a file covered under the floor a review takes with the head $head",
		async ({ head, floor, other }) => {
			gitIn(repo, "checkout", "--quiet", "main");
			commit(repo, { "melian.yaml": `${policy}trust:\n  writers: true\n` });
			gitIn(repo, "checkout", "--quiet", "feature");
			gitIn(repo, "merge", "--quiet", "--no-edit", "main");
			// The checked-out tree's own policy is the reviewer's, never the base's.
			writeFileSync(join(repo, "melian.yaml"), "tiers:\n  full: [lens.conventions]\n");
			if (head === "not checked out") gitIn(repo, "checkout", "--quiet", "--detach", "main");
			const store = join(repo, "store");
			const covering = await stage(store, floor, "a.ts");
			const elsewhere = await stage(store, other, "b.ts");

			expect(await main(["coverage", "main...feature", "--records", `dir:${store}`, "--json"], io)).toBe(0);

			expect(printed()).toBe(`${JSON.stringify(JSON.parse(printed()), null, 2)}\n`);
			expect(JSON.parse(printed()).rows).toEqual([
				{
					key: "a.ts",
					lens: "correctness",
					version: await versionOf("correctness"),
					level: floor,
					owed: false,
					reasons: [],
					records: {},
					coveredBy: [covering],
				},
				{
					key: "b.ts",
					lens: "correctness",
					version: await versionOf("correctness"),
					level: floor,
					owed: true,
					reasons: ["digest"],
					records: { digest: [elsewhere] },
					coveredBy: [],
				},
			]);
		},
	);

	it("refuses a change whose file names hold control or separator characters, naming each as git quotes it", async () => {
		const names = ["\u001b", "‮", "\u0085", " "].map((char) => `x${char}.ts`);
		commit(repo, Object.fromEntries(names.map((name) => [name, "x\n"])));

		expect(await main(["coverage", "main...feature", "--json"], io)).toBe(1);

		expect(printed()).toBe("");
		expect(/[\u001b\u202e\u0085\u2028]/.test(errors())).toBe(false);
		for (const quoted of ['"x\\033.ts"', '"x\\342\\200\\256.ts"', '"x\\302\\205.ts"', '"x\\342\\200\\250.ts"'])
			expect(errors()).toContain(quoted);
	});

	it("exits 2 with no rows when the head now shares no history with its base", async () => {
		vi.spyOn(Changeset.prototype, "mergeBases").mockResolvedValue([]);

		expect(await main(["coverage", "main...feature"], io)).toBe(2);

		expect(printed()).toBe(
			"No merge base: the head shares no history with its base. Fetch the history or fix the base.\n0 covered reads came from runs their budget ended.\n",
		);
	});

	it("exits 2 with no rows for a range whose head never shared history with its base", async () => {
		gitIn(repo, "checkout", "--quiet", "--orphan", "lonely");
		commit(repo, { "c.ts": "c\n" });

		expect(await main(["coverage", "main...lonely"], io)).toBe(2);

		expect(printed()).toBe(
			"No merge base: the head shares no history with its base. Fetch the history or fix the base.\n0 covered reads came from runs their budget ended.\n",
		);
	});

	it("names no repository for a range's dir: store, whose records no repository is known to hold", async () => {
		gitIn(repo, "checkout", "--quiet", "main");
		commit(repo, { "melian.yaml": `${policy}trust:\n  writers: true\n` });
		gitIn(repo, "checkout", "--quiet", "feature");
		gitIn(repo, "merge", "--quiet", "--no-edit", "main");
		const store = join(outside, "store");
		mkdirSync(store);

		expect(await main(["coverage", "main...feature", "--records", `dir:${store}`], io)).toBe(0);
		expect(printed()).not.toContain("Records read");
		io.stdout.mockClear();
		expect(await main(["coverage", "main...feature", "--records", `dir:${store}`, "--json"], io)).toBe(0);
		expect(JSON.parse(printed()).repository).toBeNull();
	});

	it("names a record a round names that the store does not hold, in the text and in the JSON", async () => {
		gitIn(repo, "checkout", "--quiet", "main");
		commit(repo, { "melian.yaml": `${policy}trust:\n  writers: true\n` });
		gitIn(repo, "checkout", "--quiet", "feature");
		gitIn(repo, "merge", "--quiet", "--no-edit", "main");
		const changeset = await Changeset.resolve(repo, "main...feature");
		const record = "9".repeat(64);
		const round = ReviewRecords.of(changeset.id, changeset.revision).round([], undefined, [], [record]);
		const store = join(outside, "store");
		await (await DirectoryRecordStore.open(store, reviewPayloads)).add([round.toJSON()]);

		expect(await main(["coverage", "main...feature", "--records", `dir:${store}`], io)).toBe(0);
		expect(printed()).toContain(`missing record ${record}, named by ${round.id}`);
		io.stdout.mockClear();
		expect(await main(["coverage", "main...feature", "--records", `dir:${store}`, "--json"], io)).toBe(0);
		expect(JSON.parse(printed()).missing).toEqual([{ namedBy: round.id, record }]);
	});

	it("answers a range with no merge base in JSON with no rows, findings or candidates", async () => {
		gitIn(repo, "checkout", "--quiet", "--orphan", "lonely");
		commit(repo, { "c.ts": "c\n" });

		expect(await main(["coverage", "main...lonely", "--json"], io)).toBe(2);

		expect(JSON.parse(printed())).toEqual({
			revision: "main...lonely",
			mergeBases: "none",
			rows: [],
			findings: [],
			candidates: [],
			stoppedShort: 0,
			legacyDismissals: 0,
			vouched: [],
			unanswered: [],
			takenBack: [],
			checks: [],
			missing: [],
			planted: [],
			removed: [],
			repository: null,
			relied: [],
		});
	});

	it("writes a plan in canonical JSON that names what it was computed from", async () => {
		const changeset = await Changeset.resolve(repo, "main...feature");
		const [base, head] = [gitIn(repo, "rev-parse", "main"), gitIn(repo, "rev-parse", "feature")];

		expect(await main(["coverage", "main...feature", "--plan", planPath], io)).toBe(0);

		const bytes = readFileSync(planPath, "utf8");
		expect(bytes).toBe(canonicalJson(JSON.parse(bytes)));
		const version = await versionOf("correctness");
		const row = (key: string) => ({
			key,
			lens: "correctness",
			version,
			level: "quick",
			owed: true,
			reasons: ["noRecord"],
			records: { noRecord: [] },
			coveredBy: [],
		});
		expect(JSON.parse(bytes)).toEqual({
			v: 4,
			changeset: changeset.id,
			revision: Revision.key(changeset.revision),
			base,
			head,
			mergeBases: [base],
			policy: { commit: base, tier: "full", floor: "quick" },
			records: { store: null, commit: null, read: [] },
			rows: [row("a.ts"), row("b.ts")],
			findings: [],
			candidates: [],
		});
		expect(printed()).toContain(`a.ts  correctness ${await versionOf("correctness")}  owed: noRecord\n`);
	});

	it("names a directory store and every record it read in the plan, with no commit", async () => {
		gitIn(repo, "checkout", "--quiet", "main");
		commit(repo, { "melian.yaml": `${policy}trust:\n  writers: true\n` });
		gitIn(repo, "checkout", "--quiet", "feature");
		gitIn(repo, "merge", "--quiet", "--no-edit", "main");
		const store = join(repo, "store");
		await stage(store, "quick", "a.ts");
		const listed = await DirectoryRecordStore.open(store, reviewPayloads);
		const ids = (await listed.list((await Changeset.resolve(repo, "main...feature")).id))
			.map((record) => SharedRecord.parseEnvelope(record).id)
			.sort();
		await listed.close();

		expect(await main(["coverage", "main...feature", "--records", `dir:${store}`, "--plan", planPath], io)).toBe(0);

		expect(JSON.parse(readFileSync(planPath, "utf8")).records).toEqual({
			store: `dir:${store}`,
			commit: null,
			read: ids,
		});
		expect(ids).toHaveLength(2);
	});

	it("names in the plan every merge base of a criss-cross history", async () => {
		gitIn(repo, "checkout", "--quiet", "main");
		commit(repo, { "m.ts": "m\n" });
		gitIn(repo, "merge", "--quiet", "--no-edit", "feature~0");
		gitIn(repo, "checkout", "--quiet", "feature");
		gitIn(repo, "merge", "--quiet", "--no-edit", "main~1");
		commit(repo, { "a.ts": "a3\n" });
		const bases = gitIn(repo, "merge-base", "--all", "main", "feature").split("\n").sort();
		expect(bases).toHaveLength(2);

		expect(await main(["coverage", "main...feature", "--plan", planPath], io)).toBe(0);

		expect(JSON.parse(readFileSync(planPath, "utf8")).mergeBases).toEqual(bases);
	});

	it("refuses a plan path inside the checkout, which holds the head's files, and writes nothing", async () => {
		expect(await main(["coverage", "main...feature", "--plan", "plan.json"], io)).toBe(1);

		expect(existsSync(join(repo, "plan.json"))).toBe(false);
		expect(errors()).toBe(
			`melian: --plan names ${join(repo, "plan.json")}, inside the checkout ${repo}; write the plan outside it\n`,
		);
	});

	it("refuses the checkout's own root as a plan path", async () => {
		expect(await main(["coverage", "main...feature", "--plan", "."], io)).toBe(1);

		expect(errors()).toBe(`melian: --plan names ${repo}, inside the checkout ${repo}; write the plan outside it\n`);
	});

	it("refuses a plan path inside the checkout in a folder that does not exist yet, by its spelling", async () => {
		expect(await main(["coverage", "main...feature", "--plan", join("missing", "plan.json")], io)).toBe(1);

		expect(errors()).toBe(
			`melian: --plan names ${join(repo, "missing", "plan.json")}, inside the checkout ${repo}; write the plan outside it\n`,
		);
	});

	it("takes the checkout's parent as a path outside it, and then refuses it as a file that exists", async () => {
		expect(await main(["coverage", "main...feature", "--plan", ".."], io)).toBe(1);

		expect(errors()).toContain(`a file already exists at ${join(repo, "..")}`);
	});

	it("takes a plan path that leaves the checkout, named relative to the working directory", async () => {
		expect(await main(["coverage", "main...feature", "--plan", relative(repo, planPath)], io)).toBe(0);

		expect(existsSync(planPath)).toBe(true);
	});

	it("refuses a plan path through a link the head commits, though the link leads outside the checkout", async () => {
		symlinkSync(outside, join(repo, "out"));
		commit(repo, { "c.ts": "c\n" });

		expect(await main(["coverage", "main...feature", "--plan", join("out", "plan.json")], io)).toBe(1);

		expect(existsSync(planPath)).toBe(false);
		expect(errors()).toContain("inside the checkout");
	});

	it("refuses a plan path through the caller's own link to the checkout", async () => {
		const alias = join(outside, "alias");
		symlinkSync(repo, alias);

		expect(await main(["coverage", "main...feature", "--plan", join(alias, "plan.json")], io)).toBe(1);

		expect(existsSync(join(repo, "plan.json"))).toBe(false);
		expect(errors()).toBe(
			`melian: --plan names ${join(alias, "plan.json")}, inside the checkout ${repo}; write the plan outside it\n`,
		);
	});

	it.each([
		["refuses a two-dot range", "main..feature", 1],
		["writes the plan for a three-dot range", "main...feature", 0],
	])("takes --plan only on a three-dot range: it %s", async (_, range, code) => {
		expect(await main(["coverage", range, "--plan", planPath], io)).toBe(code);

		expect(existsSync(planPath)).toBe(code === 0);
		expect(errors()).toBe(
			code === 0
				? ""
				: "melian: --plan takes a three-dot range, such as main...feature, since a two-dot range names no merge base to check\n",
		);
	});

	it("refuses to write a plan over a file that exists", async () => {
		writeFileSync(planPath, "kept");

		expect(await main(["coverage", "main...feature", "--plan", planPath], io)).toBe(1);

		expect(readFileSync(planPath, "utf8")).toBe("kept");
		expect(errors()).toContain(
			`a file already exists at ${planPath}; delete it, or name another path, and run the command again`,
		);
	});

	it("fails with the file system's error, not a refusal, when the plan's directory does not exist", async () => {
		expect(await main(["coverage", "main...feature", "--plan", join(outside, "absent", "plan.json")], io)).toBe(1);

		expect(errors()).toContain("ENOENT");
		expect(errors()).not.toContain("a file already exists");
	});

	it("writes no plan when the head shares no history with its base", async () => {
		vi.spyOn(Changeset.prototype, "mergeBases").mockResolvedValue([]);

		expect(await main(["coverage", "main...feature", "--plan", planPath], io)).toBe(2);

		expect(existsSync(planPath)).toBe(false);
	});

	it("writes no plan for a range whose head never shared history with its base", async () => {
		gitIn(repo, "checkout", "--quiet", "--orphan", "lonely");
		commit(repo, { "c.ts": "c\n" });

		expect(await main(["coverage", "main...lonely", "--plan", planPath], io)).toBe(2);

		expect(existsSync(planPath)).toBe(false);
	});

	it("takes --plan for coverage and review alone", async () => {
		expect(await main(["findings", "main...feature", "--plan", planPath], io)).toBe(64);

		expect(errors()).toContain("--plan is only available for review and coverage");
	});

	it("takes one range or pull request", async () => {
		expect(await main(["coverage"], io)).toBe(64);
		expect(await main(["coverage", "main", "feature"], io)).toBe(64);
	});
});

describe("melian coverage --records git:<remote>", { timeout: 60_000 }, () => {
	let remote: string;

	beforeEach(() => {
		gitIn(repo, "checkout", "--quiet", "main");
		commit(repo, { "melian.yaml": `${policy}trust:\n  writers: true\n` });
		gitIn(repo, "checkout", "--quiet", "feature");
		gitIn(repo, "merge", "--quiet", "--no-edit", "main");
		remote = join(repo, "remote.git");
		gitIn(repo, "init", "--quiet", "--bare", remote);
		// Newer git detaches automatic maintenance after a push, which can still be writing into the remote as it is removed.
		gitIn(repo, "--git-dir", remote, "config", "maintenance.auto", "false");
		gitIn(repo, "remote", "add", "shared", remote);
	});

	// Puts what `stage` wrote to a directory store on the remote's melian/state, as a relay would.
	async function share(directory: string) {
		const listed = await DirectoryRecordStore.open(directory, reviewPayloads);
		const changeset = await Changeset.resolve(repo, "main...feature");
		const records = await listed.list(changeset.id);
		await listed.close();
		const store = await GitRecordStore.open({
			directory: join(repo, "writer"),
			remote,
			payloads: reviewPayloads,
		});
		await store.add(records);
		await store.close();
	}

	it("reads the records melian/state holds on that remote, and pushes nothing", async () => {
		const covering = await stage(join(repo, "store"), "quick", "a.ts");
		await share(join(repo, "store"));
		const tip = gitIn(repo, "--git-dir", remote, "rev-parse", "refs/heads/melian/state");
		// A push of the tip it read would leave the tip in place, so the test watches for the attempt itself.
		const pushes = vi.spyOn(RecordRepository.prototype, "push");

		expect(await main(["coverage", "main...feature", "--records", "git:shared", "--json"], io)).toBe(0);

		expect(pushes).not.toHaveBeenCalled();

		expect(
			JSON.parse(printed()).rows.map(({ key, coveredBy }: { key: string; coveredBy: string[] }) => [key, coveredBy]),
		).toEqual([
			["a.ts", [covering]],
			["b.ts", []],
		]);
		expect(gitIn(repo, "--git-dir", remote, "for-each-ref", "--format=%(refname) %(objectname)")).toBe(
			`refs/heads/melian/state ${tip}`,
		);
	});

	// Names the remote `shared` by `url`, a GitHub URL, which a stand-in for ssh serves from the bare remote whatever
	// host and path git asks for. A URL that names a GitHub repository is what lets a plan name the store.
	function asGitHub(url: string) {
		const ssh = join(repo, "ssh");
		writeFileSync(ssh, `#!/bin/sh\nexec git upload-pack '${remote}'\n`);
		chmodSync(ssh, 0o755);
		vi.stubEnv("GIT_SSH_COMMAND", ssh);
		gitIn(repo, "remote", "set-url", "shared", url);
	}

	it("names the melian/state commit and every record it read in the plan, and the store by its repository", async () => {
		const store = join(repo, "store");
		await stage(store, "quick", "a.ts");
		await share(store);
		asGitHub("git@github.com:Melian-Agent/Example.git");
		const listed = await DirectoryRecordStore.open(store, reviewPayloads);
		const ids = (await listed.list((await Changeset.resolve(repo, "main...feature")).id))
			.map((record) => SharedRecord.parseEnvelope(record).id)
			.sort();
		await listed.close();

		expect(await main(["coverage", "main...feature", "--records", "git:shared", "--plan", planPath], io)).toBe(0);

		expect(JSON.parse(readFileSync(planPath, "utf8")).records).toEqual({
			store: "github:melian-agent/example",
			commit: gitIn(repo, "--git-dir", remote, "rev-parse", "refs/heads/melian/state"),
			read: ids,
		});
		expect(ids).toHaveLength(2);
	});

	it.each([
		["an scp-style URL", "git@github.com:melian-agent/example.git"],
		["an ssh URL in another case", "ssh://git@GitHub.com/Melian-Agent/Example"],
		// The fixture serves git over a stand-in ssh, so the token stands as the user; owed-store.test.ts names an https one.
		["a URL whose user is a credential", "ssh://secret-token@github.com/melian-agent/example.git"],
	])("names one store for %s, and no credential reaches the plan", async (_, url) => {
		asGitHub(url);

		expect(await main(["coverage", "main...feature", "--records", "git:shared", "--plan", planPath], io)).toBe(0);

		const written = readFileSync(planPath, "utf8");
		expect(JSON.parse(written).records.store).toBe("github:melian-agent/example");
		expect(written).not.toContain("secret-token");
	});

	// Git hands an ssh URL's whole user info to ssh as its host, so a password there names no repository.
	it("refuses a plan for an ssh remote holding a password, and prints the password nowhere", async () => {
		asGitHub("ssh://oauth2:secret-token@github.com/melian-agent/example.git");

		expect(await main(["coverage", "main...feature", "--records", "git:shared", "--plan", planPath], io)).toBe(1);

		expect(existsSync(planPath)).toBe(false);
		expect(errors()).toContain("its remote names no GitHub repository");
		expect(errors()).not.toContain("secret-token");
		expect(io.stdout.mock.calls.join("")).not.toContain("secret-token");
	});

	it("names two repositories as two stores", async () => {
		asGitHub("git@github.com:melian-agent/other.git");

		expect(await main(["coverage", "main...feature", "--records", "git:shared", "--plan", planPath], io)).toBe(0);

		expect(JSON.parse(readFileSync(planPath, "utf8")).records.store).toBe("github:melian-agent/other");
		expect(printed()).toContain("Records read from melian-agent/other.\n");
	});

	it("names no repository for a remote whose server no one authenticates, since anyone could have answered", async () => {
		asGitHub("git@github.com:melian-agent/other.git");
		vi.spyOn(RecordSource.prototype, "unauthenticated").mockReturnValue("http");

		expect(await main(["coverage", "main...feature", "--records", "git:shared"], io)).toBe(0);
		expect(printed()).not.toContain("Records read");
		io.stdout.mockClear();
		expect(await main(["coverage", "main...feature", "--records", "git:shared", "--json"], io)).toBe(0);
		expect(JSON.parse(printed()).repository).toBeNull();
	});

	it("refuses a plan for a remote that names no GitHub repository, and writes none", async () => {
		expect(await main(["coverage", "main...feature", "--records", "git:shared", "--plan", planPath], io)).toBe(1);

		expect(existsSync(planPath)).toBe(false);
		expect(errors()).toContain("its remote names no GitHub repository");
	});

	it.each([
		["git://github.com/melian-agent/example.git", "git://"],
		["HTTP://github.com/melian-agent/example.git", "http://"],
	])("refuses a plan for the unauthenticated remote %s, and writes none", async (url, scheme) => {
		asGitHub(url);

		expect(await main(["coverage", "main...feature", "--records", "git:shared", "--plan", planPath], io)).toBe(1);

		expect(existsSync(planPath)).toBe(false);
		expect(errors()).toContain(
			`--plan cannot name git:shared: it reads over ${scheme}, which authenticates no server; name an https:// or ssh remote`,
		);
	});

	it("reads an unauthenticated remote without --plan, since that decides nothing", async () => {
		// A refused port, so the read fails at once on its own terms, never on the scheme.
		gitIn(repo, "remote", "set-url", "shared", "http://127.0.0.1:9/melian-agent/example.git");

		expect(await main(["coverage", "main...feature", "--records", "git:shared"], io)).toBe(1);
		expect(errors()).not.toContain("authenticates no server");
		expect(errors()).not.toBe("");
	});

	it("owes every file when the remote has no melian/state", async () => {
		expect(await main(["coverage", "main...feature", "--records", "git:shared"], io)).toBe(0);

		expect(printed()).toBe(
			`a.ts  correctness ${await versionOf("correctness")}  owed: noRecord\nb.ts  correctness ${await versionOf("correctness")}  owed: noRecord\n0 covered reads came from runs their budget ended.\n`,
		);
	});

	it("fails when the remote cannot be read, rather than owing everything", async () => {
		gitIn(repo, "remote", "set-url", "shared", join(repo, "absent.git"));

		expect(await main(["coverage", "main...feature", "--records", "git:shared"], io)).toBe(1);

		expect(printed()).toBe("");
		expect(errors()).toContain("melian/state could not be read from shared (unreachable)");
	});

	it("reads the records of a remote the clone names by a path relative to the checkout", async () => {
		const covering = await stage(join(repo, "store"), "quick", "a.ts");
		await share(join(repo, "store"));
		gitIn(repo, "remote", "set-url", "shared", "./remote.git");

		expect(await main(["coverage", "main...feature", "--records", "git:shared", "--json"], io)).toBe(0);

		expect(
			JSON.parse(printed()).rows.map(({ key, coveredBy }: { key: string; coveredBy: string[] }) => [key, coveredBy]),
		).toEqual([
			["a.ts", [covering]],
			["b.ts", []],
		]);
	});

	it("names only the store's error code when it cannot read the store, never the store's own words", async () => {
		vi.spyOn(GitRecordStore, "open").mockRejectedValue(new RecordError("unreachable", "credential-marker-123"));

		expect(await main(["coverage", "main...feature", "--records", "git:shared"], io)).toBe(1);

		expect(printed()).toBe("");
		expect(errors()).toBe("melian: melian/state could not be read from shared (unreachable)\n");
	});

	it("passes on an error that is not the store's own, rather than naming it unread", async () => {
		vi.spyOn(GitRecordStore, "open").mockRejectedValue(new Error("the disk went away"));

		expect(await main(["coverage", "main...feature", "--records", "git:shared"], io)).toBe(1);

		expect(printed()).toBe("");
		expect(errors()).toContain("the disk went away");
		expect(errors()).not.toContain("melian/state could not be read");
	});

	it("fails for a remote the clone does not have", async () => {
		expect(await main(["coverage", "main...feature", "--records", "git:elsewhere"], io)).toBe(1);

		expect(printed()).toBe("");
		expect(errors()).toContain("git remote failed");
	});

	it.each([
		["a slash, as git allows", "team/shared"],
		["the spelling of an option, which git reads only as a name", "--upload-pack=x"],
	])("reads a remote whose name holds %s", async (_, name) => {
		const covering = await stage(join(repo, "store"), "quick", "a.ts");
		await share(join(repo, "store"));
		// `shared` holds no records, so a read of the name's last part, or of any remote but this one, covers nothing.
		gitIn(repo, "init", "--quiet", "--bare", join(repo, "empty.git"));
		gitIn(repo, "remote", "set-url", "shared", join(repo, "empty.git"));
		gitIn(repo, "remote", "add", "--", name, remote);

		expect(await main(["coverage", "main...feature", "--records", `git:${name}`, "--json"], io)).toBe(0);

		expect(errors()).toBe("");
		expect(
			JSON.parse(printed()).rows.map(({ key, coveredBy }: { key: string; coveredBy: string[] }) => [key, coveredBy]),
		).toEqual([
			["a.ts", [covering]],
			["b.ts", []],
		]);
	});

	it.each([
		["coverage", "git:", 'coverage --records git: takes a remote of the clone, such as "git:origin"'],
		["findings", "git:", 'findings --records git: takes a remote of the clone, such as "git:origin"'],
		["findings", "xdir:a", '--records takes a store such as "dir:<path>" or "git:origin"'],
		["coverage", "store", '--records takes a store such as "dir:<path>" or "git:origin"'],
	])("refuses %s --records %s", async (command, store, message) => {
		expect(await main([command, "main...feature", "--records", store], io)).toBe(64);

		expect(errors()).toContain(`${message}\n`);
	});

	it("reads a store named dir:git:… as a directory, not a remote", async () => {
		expect(await main(["coverage", "main...feature", "--records", "dir:git:origin"], io)).toBe(1);

		expect(errors()).toContain(`no record store at ${join(repo, "git:origin")}`);
	});
});

// The owed-only round decision's policy commit section: a reader of one directory store decides a round's skip as
// covered from the records its account's basis lists, alone, when that store holds them all.
describe("melian findings --records, with a lens skipped as covered", { timeout: 60_000 }, () => {
	// A directory store holds no history, so no round with a basis read from one is decided; findings-basis.test.ts reads
	// one from melian/state.
	// A round that skips correctness as covered, resting on `store` for the records of the store when it is written.
	async function skipping(store: string, basis: (listed: string[], base: string) => AccountPayloadV4["basis"]) {
		const changeset = await Changeset.resolve(repo, "main...feature");
		const { revision } = changeset;
		const reader = await DirectoryRecordStore.open(store, reviewPayloads);
		const listed = (await reader.list(changeset.id)).map((each) => SharedRecord.parseEnvelope(each).id);
		const records = ReviewRecords.of(changeset.id, revision);
		const policy = { kind: "revision", commit: revision.base } as const;
		const account = records.account({
			basis: basis(listed, revision.base),
			checks: ["lens.correctness"],
			records: [],
			filled: [{ name: "lens.correctness", status: "skipped", reason: "owes nothing", cause: "covered" }],
			allowSkip: ["lens.correctness"],
			producers: [],
			resolutionPolicy: (await configsFor(repo, policy, [])).fingerprint,
		});
		const round = records.round([account], undefined, [], []);
		await reader.add([account, round].map((record) => record.toJSON()));
		await reader.close();
		return round.id;
	}

	// The verdict `melian findings` prints for `round`, with the head elsewhere, so policy is read from the base.
	async function verdictOf(store: string, round: string) {
		gitIn(repo, "checkout", "--quiet", "--detach", "main");
		expect(await main(["findings", "main...feature", "--records", `dir:${store}`, "--json"], io)).toBe(0);
		const decided = JSON.parse(printed()) as { round: string; verdict: { status: string; notRun: unknown[] } }[];
		return decided.find((each) => each.round === round)!.verdict;
	}

	beforeEach(() => {
		gitIn(repo, "checkout", "--quiet", "main");
		commit(repo, { "melian.yaml": `${policy}trust:\n  writers: true\n` });
		gitIn(repo, "checkout", "--quiet", "feature");
		gitIn(repo, "merge", "--quiet", "--no-edit", "main");
	});

	const listedOnly = "names a basis that lists a directory store's records, which no later reader trusts";
	it.each([
		[
			"lists every record the store holds",
			(listed: string[], base: string) => ({ policy: base, store: { dir: listed } }),
			listedOnly,
		],
		[
			"lists a record the store does not hold",
			(listed: string[], base: string) => ({ policy: base, store: { dir: [...listed, "f".repeat(64)].sort() } }),
			listedOnly,
		],
		[
			"names a melian/state commit",
			(_: string[], base: string) => ({ policy: base, store: { git: "e".repeat(40) } }),
			`names melian/state ${"e".repeat(40)} as its basis, and was read from no melian/state`,
		],
	])("reads a round whose basis %s not reviewed", async (_, basis, reason) => {
		const store = join(repo, "store");
		await stage(store, "careful", "a.ts");
		await stage(store, "careful", "b.ts");
		const round = await skipping(store, basis);

		const verdict = await verdictOf(store, round);
		expect([verdict.status, JSON.stringify(verdict.notRun)]).toEqual([
			"not-reviewed",
			expect.stringContaining(reason),
		]);
	});

	it("reads a round whose basis leaves out a record that owes a file not reviewed", async () => {
		const store = join(repo, "store");
		await stage(store, "careful", "a.ts");
		const round = await skipping(store, (listed, base) => ({ policy: base, store: { dir: listed } }));

		expect((await verdictOf(store, round)).status).toBe("not-reviewed");
	});

	it("names the basis of a round read from a directory store, and no melian/state commit", async () => {
		const store = join(repo, "store");
		await stage(store, "careful", "a.ts");
		const basis = "e".repeat(40);
		const round = await skipping(store, (_, base) => ({ policy: base, store: { git: basis } }));
		gitIn(repo, "checkout", "--quiet", "--detach", "main");

		expect(await main(["findings", "main...feature", "--records", `dir:${store}`, "--json"], io)).toBe(0);
		const decided = JSON.parse(printed()) as { round: string; read?: unknown }[];
		// The round `stage` wrote names no basis, so nothing beyond its own records decided it.
		expect(decided.map((each) => [each.round === round, "read" in each, each.read])).toEqual(
			expect.arrayContaining([
				[true, true, { at: null, basis, dismissals: [] }],
				[false, false, undefined],
			]),
		);

		io.stdout.mockClear();
		expect(await main(["findings", "main...feature", "--records", `dir:${store}`], io)).toBe(0);
		expect(printed()).toContain(`Round ${round}\nbasis ${basis}; dismissals applied: none\n`);
		expect(printed().match(/dismissals applied/g)).toHaveLength(1);
	});

	it("fails for a directory store that is not there", async () => {
		const missing = join(repo, "absent");

		expect(await main(["findings", "main...feature", "--records", `dir:${missing}`], io)).toBe(1);

		expect(errors()).toBe(`melian: no record store at ${missing}\n`);
	});
});

describe("ReviewSource.onBase", { timeout: 60_000 }, () => {
	const at = async (base: string) =>
		ReviewSource.of(await Changeset.resolve(repo, `${base}...feature`), { kind: "revision", commit: base });
	const file = (name: string) => {
		writeFileSync(join(repo, name), name);
		gitIn(repo, "add", "--", name);
		gitIn(repo, "commit", "--quiet", "-m", name);
		return gitIn(repo, "rev-parse", "HEAD");
	};

	it("places the base, a commit its branch was at, and none that a merge brought in", async () => {
		gitIn(repo, "checkout", "--quiet", "main");
		const older = gitIn(repo, "rev-parse", "HEAD");
		gitIn(repo, "checkout", "--quiet", "-b", "side");
		const side = file("side.txt");
		file("restored.txt");
		gitIn(repo, "checkout", "--quiet", "main");
		// The merge queue lands a group as one merge commit for each pull request, each main's tip in turn.
		gitIn(repo, "merge", "--quiet", "--no-ff", "--no-edit", "side");
		const middle = gitIn(repo, "rev-parse", "HEAD");
		gitIn(repo, "checkout", "--quiet", "-b", "next", older);
		const next = file("next.txt");
		gitIn(repo, "checkout", "--quiet", "main");
		gitIn(repo, "merge", "--quiet", "--no-ff", "--no-edit", "next");
		const tip = gitIn(repo, "rev-parse", "HEAD");
		const source = await at(tip);

		const placed = await Promise.all(
			[tip, middle, older, side, next, "e".repeat(40)].map((each) => source.onBase(each)),
		);
		expect(placed).toEqual([true, true, true, false, false, false]);
	});

	it("reads the branch a pull request merges into, not the default one", async () => {
		const main = gitIn(repo, "rev-parse", "main");
		gitIn(repo, "checkout", "--quiet", "-b", "release", "main");
		const release = file("release.txt");
		gitIn(repo, "checkout", "--quiet", "main");
		const later = file("later.txt");

		const source = await at(release);

		expect(await source.historyBase()).toBe(release);
		expect(await Promise.all([release, main, later].map((each) => source.onBase(each)))).toEqual([true, true, false]);
	});

	// A merge base can sit on the head's own line, whose first parents are the head's commits and not the base branch's.
	it.each(["main...feature", "feature...feature"])("reads the branch %s names, not the merge base", async (range) => {
		const older = gitIn(repo, "rev-parse", "main");
		gitIn(repo, "checkout", "--quiet", "feature");
		const weak = file("weak.txt");
		const restored = file("restored.txt");
		gitIn(repo, "checkout", "--quiet", "main");
		gitIn(repo, "merge", "--quiet", "--no-ff", "--no-edit", "feature");
		const merged = gitIn(repo, "rev-parse", "HEAD");
		gitIn(repo, "checkout", "--quiet", "feature");
		file("later.txt");
		const changeset = await Changeset.resolve(repo, range);
		const [base] = range.split("...");
		if (base === "main") expect(changeset.revision.base).toBe(restored);

		for (const checkedOut of ["feature", "main"]) {
			gitIn(repo, "checkout", "--quiet", checkedOut);
			const source = await ReviewSource.ofRange(changeset, io.env);

			expect(await source.historyBase()).toBe(gitIn(repo, "rev-parse", base!));
			expect(await Promise.all([merged, older, weak].map((each) => source.onBase(each)))).toEqual(
				base === "main" ? [true, true, false] : [false, true, true],
			);
		}
	});

	it("holds to the base it first read, though the branch moves while the command runs", async () => {
		const changeset = await Changeset.resolve(repo, "main...feature");
		const source = ReviewSource.of(changeset, { kind: "worktree" });
		const before = await source.historyBase();
		gitIn(repo, "checkout", "--quiet", "main");
		const later = file("later.txt");

		expect([await source.historyBase(), await source.onBase(later)]).toEqual([before, false]);
	});

	it("ignores a grafts file that gives a branch commit the base as its child", async () => {
		const base = gitIn(repo, "rev-parse", "main");
		const branch = gitIn(repo, "rev-parse", "feature");
		mkdirSync(join(repo, ".git", "info"), { recursive: true });
		writeFileSync(join(repo, ".git", "info", "grafts"), `${base} ${branch}\n`);

		expect(await (await at(base)).onBase(branch)).toBe(false);
	});
});

describe('melian coverage "#7" --records', { timeout: 60_000 }, () => {
	const own = { owner: "melian-agent", name: "example" };

	// Pull request #7, fetched, in a clone of its own repository, whose head GitHub says is in `head`.
	async function pullRequest(head: { owner: string; name: string } | null) {
		gitIn(repo, "checkout", "--quiet", "main");
		commit(repo, { "melian.yaml": `${policy}trust:\n  writers: true\n` });
		gitIn(repo, "checkout", "--quiet", "feature");
		gitIn(repo, "merge", "--quiet", "--no-edit", "main");
		const remote = join(outside, "remote.git");
		gitIn(repo, "init", "--quiet", "--bare", remote);
		gitIn(repo, "remote", "add", "origin", ownRemote);
		vi.stubEnv("GIT_SSH_COMMAND", sshServing(outside, remote));
		const changeset = await Changeset.resolve(repo, "main...feature");
		for (const side of ["base", "head"] as const)
			gitIn(repo, "update-ref", `refs/melian/pull/7/${side}`, changeset.revision[side]);
		mkdirSync(join(outside, "store"));
		const state = pullRequestState();
		moveTo(state, changeset);
		state.headRepository = head;
		const provider = createGitHubProvider({ ...state, token: "t", fetch: fakeGitHub(state) });
		return vi.spyOn(targets, "gitHubFor").mockResolvedValue(provider);
	}
	const stores = () => [`dir:${join(outside, "store")}`, "git:origin"];
	const cover = (store: string) => main(["coverage", "#7", "--records", store], io);

	it("reads either store for a head in the pull request's own repository, and names that repository", async () => {
		await pullRequest(own);
		const read = vi.spyOn(RecordSource.prototype, "read");
		for (const store of stores()) {
			io.stdout.mockClear();
			expect([store, await cover(store), errors()]).toEqual([store, 0, ""]);
			expect(printed()).toContain("Records read for pull request #7 of melian-agent/example.\n");
			io.stdout.mockClear();
			expect(await main(["coverage", "#7", "--records", store, "--json"], io)).toBe(0);
			expect(JSON.parse(printed()).repository).toBe("melian-agent/example");
		}
		// Each run read the store it was given, though both are empty and owe every file.
		expect(read).toHaveBeenCalledTimes(4);
	});

	it.each([
		["is in a fork", { owner: "someone", name: "example" }, "and this head is in someone/example"],
		["GitHub names no repository for", null, "and the provider names no repository for this head"],
	])("refuses either store for a head that %s, whose records no signature vouches for", async (_, head, said) => {
		await pullRequest(head);
		const read = vi.spyOn(OwedAnswer, "read");
		for (const store of stores()) {
			io.stderr.mockClear();
			expect(await cover(store)).toBe(1);
			expect(errors()).toBe(`melian: --records reads a pull request whose head is in its own repository, ${said}\n`);
		}
		expect(printed()).toBe("");
		expect(read).not.toHaveBeenCalled();
	});

	it.each([
		[
			"another repository",
			"git@github.com:someone/else.git",
			"names github:someone/else, not the pull request's own",
		],
		["a server no one authenticates", "http://github.com/melian-agent/example.git", "reads over http://, which"],
	])("refuses a git store at %s, with no plan asked for", async (_, url, said) => {
		await pullRequest(own);
		gitIn(repo, "remote", "add", "shared", url);

		expect(await cover("git:shared")).toBe(1);

		expect(errors()).toContain(`--records git:shared ${said}`);
		expect(printed()).toBe("");
	});

	// Which repository "#7" is in is the clone's to say, by its origin, so coverage says which it read and claims no more.
	it("names a fork as the repository, in a clone of one, asking GitHub about that one alone", async () => {
		await pullRequest(own);
		vi.mocked(targets.gitHubFor).mockRestore();
		gitIn(repo, "remote", "set-url", "origin", "git@github.com:someone/example.git");
		const changeset = await Changeset.resolve(repo, "main...feature");
		const state = pullRequestState();
		moveTo(state, changeset);
		const asked = new Set<string>();
		vi.stubGlobal("fetch", (input: string | URL | Request, init?: RequestInit) => {
			const url = new URL(input instanceof Request ? input.url : input);
			const [, owner, repo] = /^\/repos\/([^/]+)\/([^/]+)/.exec(url.pathname) ?? [];
			asked.add(`${owner}/${repo}`);
			return fakeGitHub({ ...state, owner: owner!, repo: repo!, headRepository: { owner: owner!, name: repo! } })(
				input,
				init,
			);
		});
		io.env.GITHUB_TOKEN = "test-token";

		expect(await cover("git:origin")).toBe(0);

		expect([...asked]).toEqual(["someone/example"]);
		expect(printed()).toContain("Records read for pull request #7 of someone/example.\n");
	});

	it("names the repository in lower case, and prints what GitHub calls it only as visible text", async () => {
		const name = "Ex\u001b]0;title\u0007ample";
		await pullRequest(own);
		const answer = await (await targets.gitHubFor(repo, io.env)).pullRequest(7);
		const repository = { ...answer.repository, name };
		vi.mocked(targets.gitHubFor).mockResolvedValue({
			pullRequest: async () => ({ ...answer, repository, head: { ...answer.head, repository } }),
		} as unknown as Awaited<ReturnType<typeof targets.gitHubFor>>);

		expect(await cover(stores()[0]!)).toBe(0);

		expect(printed()).toContain("Records read for pull request #7 of melian-agent/ex\\u001b]0;title\\u0007ample.\n");
	});

	it("asks GitHub nothing, and names no repository, when it reads no store", async () => {
		const asked = await pullRequest({ owner: "someone", name: "example" });

		expect(await main(["coverage", "#7"], io)).toBe(0);
		expect(printed()).not.toContain("Records read");
		io.stdout.mockClear();
		expect(await main(["coverage", "#7", "--json"], io)).toBe(0);
		expect(JSON.parse(printed()).repository).toBeNull();

		expect(asked).not.toHaveBeenCalled();
	});
});
