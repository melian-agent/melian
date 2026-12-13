import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	Changeset,
	defaultConfig,
	diffFlags,
	Finding,
	Lens,
	LevelBand,
	loadConfig,
	type MelianConfig,
	type ScrutinyLevel,
	Standards,
	StandardsReading,
} from "@melian-agent/core";
import { changesetWithUnsafePaths } from "@melian-agent/core/testing";
import { RecordedDecider } from "@melian-agent/decisions";
import {
	ChangeLenses,
	type ConversationId,
	Coverage,
	CoverageDocument,
	CoverageWriter,
	backgroundContext as context,
	coverageVersion,
	createMemoryStorage,
	createRegistry,
	FilePolicies,
	FindingCitation,
	type Harness,
	openHarness,
	openSqliteStorage,
	PolicyDigest,
	ReviewHarness,
	reviewChangeset,
	type Storage,
	TreePairs,
} from "@melian-agent/pipeline";
import { createFakeModels } from "@melian-agent/pipeline/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RoundsDocument, RoundWriter } from "../src/rounds.ts";
import { gitIn, isolatedGitEnv, writeFiles } from "./fixtures/repo.ts";

const policy = [
	"tiers:",
	"  full: [lens.correctness, lens.conventions]",
	"models:",
	"  medium: { model: fake/medium, accept: [fake/medium, fake/spare] }",
	"  heavy: { model: fake/heavy, fallbacks: [fake/backup] }",
	"",
].join("\n");

let repo: string;
let harness: Harness;
let store: Storage;
let root: ConversationId;
let conversation: Awaited<ReturnType<Harness["root"]>>;
let rounds: number;
let opened: Harness[];

beforeEach(async () => {
	for (const [key, value] of Object.entries(isolatedGitEnv)) vi.stubEnv(key, value);
	repo = realpathSync(mkdtempSync(join(tmpdir(), "melian-file-coverage-")));
	gitIn(repo, "init", "--quiet", "--initial-branch=main");
	rounds = 0;
	opened = [];
	await open(createMemoryStorage());
});

afterEach(async () => {
	for (const each of opened.splice(0)) await each.close(context);
	vi.unstubAllEnvs();
	rmSync(repo, { recursive: true, force: true });
});

async function open(storage: Storage) {
	store = storage;
	const fake = createFakeModels();
	harness = await openHarness(storage, { models: fake.models, registry: createRegistry() });
	opened.push(harness);
	conversation = await harness.root(context, { agent: { model: fake.ref() } });
	root = conversation.id;
}

function commit(files: Record<string, string>, message = "commit"): string {
	writeFiles(repo, files);
	gitIn(repo, "add", "--all");
	gitIn(repo, "commit", "--quiet", "--allow-empty", "-m", message);
	return gitIn(repo, "rev-parse", "HEAD");
}

// `main` holds the policy and `base`; `feature` writes `head` on top.
function branches(base: Record<string, string>, head: Record<string, string>): void {
	commit({ "melian.yaml": policy, ...base }, "base");
	gitIn(repo, "checkout", "--quiet", "-b", "feature");
	commit(head, "head");
}

async function policiesOf(changeset: Changeset): Promise<FilePolicies> {
	const source = { kind: "revision", commit: changeset.revision.base } as const;
	const paths = changeset.revision.paths();
	const { config } = await loadConfig(repo, source, ".");
	const lenses = await Lens.load(repo, source, paths);
	return FilePolicies.read({
		changeset,
		policy: source,
		lenses: await ChangeLenses.read({ changeset, lenses, config, tier: "full", policy: source, floor: "quick" }),
		standards: await Standards.load(repo, source, paths),
		floor: "quick",
		config,
	});
}

type Stage = { level?: ScrutinyLevel; model?: string; digest?: string; only?: readonly string[]; lenses?: string[] };

// One round with a verdict, as the review and the adjudication commit run it: the pairs at the round's start, what the
// lenses stage, then the promotion with the round's final findings.
async function round(changeset: Changeset, stage: Stage | false = {}, findings: readonly Finding[] = []) {
	const key = `r${++rounds}`;
	const policies = await policiesOf(changeset);
	const pending = {
		changeset: changeset.id,
		mergeBases: await changeset.mergeBases(),
		pairs: await TreePairs.ofChange(changeset),
	};
	await begin(changeset, key, pending, policies, stage);
	await promote(changeset, key, findings);
	return key;
}

async function begin(
	changeset: Changeset,
	key: string,
	pending: Parameters<CoverageWriter["begin"]>[1],
	policies: FilePolicies,
	stage: Stage | false,
) {
	await conversation.commit(async (tx) => {
		const writer = new CoverageWriter(tx, root);
		await writer.begin(key, pending);
		if (stage === false) return;
		for (const file of changeset.revision.files) {
			if (stage.only !== undefined && !stage.only.includes(file.path)) continue;
			for (const lens of policies.lenses(file.path)) {
				if (stage.lenses !== undefined && !stage.lenses.includes(lens.name)) continue;
				await writer.stage(key, lens.name, file.path, {
					level: stage.level ?? "quick",
					digest: stage.digest ?? policies.digest(file.path, lens)!.value,
					model: stage.model ?? "fake/medium",
				});
			}
		}
	}, context);
}

async function promote(changeset: Changeset, key: string | undefined, findings: readonly Finding[] = []) {
	const citations = findings.map((finding) => FindingCitation.from(finding));
	const cited = await TreePairs.ofPaths(
		repo,
		changeset.revision.base,
		changeset.revision.head,
		[...new Set(citations.flatMap(({ cited }) => cited))].sort(),
	);
	await conversation.commit(async (tx) => {
		await new CoverageWriter(tx, root).promote(key, citations, cited);
	}, context);
}

async function owed(changeset: Changeset, findings: readonly Finding[] = []) {
	const coverage = await Coverage.owed({
		store,
		context,
		changeset,
		policies: await policiesOf(changeset),
		findings,
	});
	return Object.fromEntries(coverage.rows.map(({ key, lens, reasons }) => [`${key} ${lens}`, reasons.join(",")]));
}

const resolve = () => Changeset.resolve(repo, "main...feature");
// A store written before Melian refused names it cannot show safely, or a library caller, can still hold this changeset.
const unrefused = () => changesetWithUnsafePaths(repo, "main", "feature");
const state = async () => (await harness.snapshot(CoverageDocument, root, context))!;

function finding(file: string, options: { rule?: string; cites?: string[]; check?: string } = {}): Finding {
	return Finding.create({
		rule: options.rule ?? "wrong-result",
		message: "wrong",
		file,
		startLine: 1,
		snippet: "line",
		occurrence: 0,
		cause: "introduced",
		failureScenario: "it fails",
		evidence: [file, ...(options.cites ?? [])].map((cited) => ({
			file: cited,
			startLine: 1,
			role: cited === file ? ("cause" as const) : ("context" as const),
			revision: "head" as const,
			snippet: "line",
		})),
		severity: "P2",
		explanation: { what: "wrong", whyHere: "here", whatToDo: "fix" },
		source: { check: options.check ?? "lens.correctness", version: "1" },
	});
}

const covered = (keys: string[]) =>
	Object.fromEntries(keys.flatMap((key) => [`${key} conventions`, `${key} correctness`].map((row) => [row, ""])));

describe("the pairs of a change", () => {
	it("keys a renamed file by its head path, its base entry from the old path, and a deleted one by its base path", async () => {
		branches({ "old.ts": "a\nb\nc\nd\n", "gone.ts": "gone\n" }, {});
		gitIn(repo, "mv", "old.ts", "new.ts");
		gitIn(repo, "rm", "--quiet", "gone.ts");
		commit({}, "move");
		const changeset = await resolve();

		const pairs = (await TreePairs.ofChange(changeset)).toJSON();

		expect(pairs).toEqual({
			"gone.ts": {
				base: { path: "gone.ts", mode: "100644", oid: gitIn(repo, "rev-parse", "main:gone.ts") },
				head: null,
			},
			"new.ts": {
				base: { path: "old.ts", mode: "100644", oid: gitIn(repo, "rev-parse", "main:old.ts") },
				head: { path: "new.ts", mode: "100644", oid: gitIn(repo, "rev-parse", "feature:new.ts") },
			},
		});
	});

	it("states a file's entries as a record does, null on the side without it, and refuses a path it never read", async () => {
		branches({ "gone.ts": "gone\n" }, { "added.ts": "new\n" });
		gitIn(repo, "rm", "--quiet", "gone.ts");
		commit({}, "remove");
		const pairs = await TreePairs.ofChange(await resolve());
		const entry = (side: string) => ({ mode: "100644", oid: gitIn(repo, "rev-parse", side) });

		expect([pairs.entries("added.ts"), pairs.entries("gone.ts")]).toEqual([
			{ path: "added.ts", base: null, head: entry("feature:added.ts") },
			{ path: "gone.ts", base: entry("main:gone.ts"), head: null },
		]);
		expect(() => pairs.entries("unread.ts")).toThrow(new RangeError("no entries were read for unread.ts"));
	});
});

describe("a record covers a file", () => {
	it("covers every file a round with a verdict staged, and only after the verdict", async () => {
		branches({ "a.ts": "a\n", "b.ts": "b\n" }, { "a.ts": "a2\n", "b.ts": "b2\n" });
		const changeset = await resolve();
		expect(await owed(changeset)).toEqual({
			"a.ts conventions": "noRecord",
			"a.ts correctness": "noRecord",
			"b.ts conventions": "noRecord",
			"b.ts correctness": "noRecord",
		});

		await round(changeset);

		expect(await owed(changeset)).toEqual(covered(["a.ts", "b.ts"]));
		expect((await state()).pending).toEqual({});
	});

	it("owes only the file a fix changes, and keeps the others covered", async () => {
		branches({ "a.ts": "a\n", "b.ts": "b\n", "c.md": "c\n" }, { "a.ts": "a2\n", "b.ts": "b2\n", "c.md": "c2\n" });
		await round(await resolve());
		commit({ "b.ts": "b3\n" }, "fix");

		expect(await owed(await resolve())).toEqual({
			...covered(["a.ts", "c.md"]),
			"b.ts conventions": "pairChanged",
			"b.ts correctness": "pairChanged",
		});
	});

	it("keeps a file covered across a later round that read only another file", async () => {
		branches({ "a.ts": "a\n", "b.ts": "b\n" }, { "a.ts": "a2\n", "b.ts": "b2\n" });
		await round(await resolve());
		commit({ "b.ts": "b3\n" }, "fix");
		await round(await resolve(), { only: ["b.ts"] });

		expect(await owed(await resolve())).toEqual(covered(["a.ts", "b.ts"]));
	});

	it("owes a file whose epoch moved under a round that staged nothing for it, even when its content returns", async () => {
		branches({ "a.ts": "a\n", "b.ts": "b\n" }, { "a.ts": "a2\n", "b.ts": "eval(input)\n" });
		const reported = finding("b.ts");
		await round(await resolve(), {}, [reported]);
		commit({ "b.ts": "safe(input)\n" }, "fix");
		await round(await resolve(), { only: ["a.ts"] }, [reported]);
		commit({ "b.ts": "eval(input)\n" }, "revert");

		expect(await owed(await resolve(), [reported])).toEqual({
			...covered(["a.ts"]),
			"b.ts conventions": "spent",
			"b.ts correctness": "spent,changedFinding",
		});
	});

	it("spends a file a decided round's diff no longer holds, so restoring its reviewed content owes it", async () => {
		branches({ "a.ts": "a\n", "b.ts": "safe\n" }, { "a.ts": "a2\n", "b.ts": "eval(input)\n" });
		await round(await resolve());
		commit({ "b.ts": "safe\n" }, "revert to base");
		await round(await resolve());
		commit({ "b.ts": "eval(input)\n" }, "restore");

		expect(await owed(await resolve())).toEqual({
			...covered(["a.ts"]),
			"b.ts conventions": "noRecord",
			"b.ts correctness": "noRecord",
		});
	});

	it("spends a file an injection attempt cites after the diff stopped holding it", async () => {
		branches({ "a.ts": "a\n", "b.ts": "safe\n" }, { "a.ts": "a2\n", "b.ts": "eval(input)\n" });
		await round(await resolve());
		commit({ "b.ts": "safe\n" }, "revert to base");
		await round(await resolve(), {}, [finding("a.ts", { rule: "melian/injection-attempt", cites: ["b.ts"] })]);
		commit({ "b.ts": "eval(input)\n" }, "restore");

		expect(await owed(await resolve())).toEqual({
			"a.ts conventions": "spent",
			"a.ts correctness": "spent",
			"b.ts conventions": "noRecord",
			"b.ts correctness": "noRecord",
		});
	});

	it("keeps no record a round staged when no verdict was recorded for it", async () => {
		branches({ "a.ts": "a\n" }, { "a.ts": "a2\n" });
		const changeset = await resolve();
		const policies = await policiesOf(changeset);
		await begin(
			changeset,
			"r1",
			{
				changeset: changeset.id,
				mergeBases: await changeset.mergeBases(),
				pairs: await TreePairs.ofChange(changeset),
			},
			policies,
			{},
		);

		expect(await owed(changeset)).toEqual({ "a.ts conventions": "noRecord", "a.ts correctness": "noRecord" });
		expect((await state()).records).toEqual({});
	});

	it("records nothing for a promotion with no round, and drops the cited pairs of its findings", async () => {
		branches({ "a.ts": "a\n" }, { "a.ts": "a2\n" });
		const changeset = await resolve();
		const reported = finding("a.ts");
		await round(changeset, {}, [reported]);
		expect(Object.keys((await state()).findings)).toEqual([reported.id]);

		await promote(changeset, undefined, [reported]);

		expect((await state()).findings).toEqual({});
		expect(await owed(changeset, [reported])).toEqual({
			"a.ts conventions": "",
			"a.ts correctness": "changedFinding",
		});
	});

	it("never covers one changeset's file with another's record", async () => {
		branches({ "a.ts": "a\n" }, { "a.ts": "a2\n" });
		gitIn(repo, "branch", "other");
		await round(await resolve());

		expect(await owed(await Changeset.resolve(repo, "main...other"))).toEqual({
			"a.ts conventions": "noRecord",
			"a.ts correctness": "noRecord",
		});
	});

	it("starts over when another changeset's round is promoted into the same document", async () => {
		branches({ "a.ts": "a\n" }, { "a.ts": "a2\n" });
		gitIn(repo, "branch", "other");
		const first = await resolve();
		await round(first);
		await round(await Changeset.resolve(repo, "main...other"), false);

		expect(await owed(first)).toEqual({ "a.ts conventions": "noRecord", "a.ts correctness": "noRecord" });
		expect((await state()).sequence).toBe(1);
	});
});

describe("what changes a file's pair", () => {
	it("gives each variant its own digest when a rename moves a file under a nearer variant of the lens", async () => {
		branches(
			{
				"old.ts": "one\ntwo\nthree\n",
				"services/pay/.melian/lenses/correctness/LENS.md": "---\nname: correctness\nextends: correctness\n---\n",
			},
			{ "services/pay/old.ts": "one\ntwo\nthree\n" },
		);
		gitIn(repo, "rm", "--quiet", "old.ts");
		commit({}, "move");
		const changeset = await resolve();
		const policies = await policiesOf(changeset);
		const variants = policies.lenses("services/pay/old.ts").filter(({ name }) => name === "correctness");

		expect(variants.map(({ scope }) => scope).sort()).toEqual(["", "services/pay"]);
		const digests = variants.map((lens) => policies.digest("services/pay/old.ts", lens)?.value);
		expect(digests).toEqual([expect.stringMatching(/^[0-9a-f]{64}$/), expect.stringMatching(/^[0-9a-f]{64}$/)]);
		expect(new Set(digests).size).toBe(2);
		expect(policies.digest("services/pay/old.ts", { name: "correctness", version: "0".repeat(12) })).toBeUndefined();
		await expect(owed(changeset)).resolves.toBeDefined();
	});

	it("covers no variant of a renamed file by another variant's record, though both share the lens's name", async () => {
		branches(
			{
				"old.ts": "one\ntwo\nthree\n",
				"services/pay/.melian/lenses/correctness/LENS.md": "---\nname: correctness\nextends: correctness\n---\n",
			},
			{ "services/pay/old.ts": "one\ntwo\nthree\n" },
		);
		gitIn(repo, "rm", "--quiet", "old.ts");
		commit({}, "move");
		const changeset = await resolve();
		await round(changeset);

		const coverage = await Coverage.owed({
			store,
			context,
			changeset,
			policies: await policiesOf(changeset),
			findings: [],
		});

		expect(
			coverage.rows
				.filter(({ key, lens }) => key === "services/pay/old.ts" && lens === "correctness")
				.map(({ reasons }) => reasons.join(","))
				.sort(),
		).toEqual(["", "digest"]);
	});

	it("owes a file renamed without edits, by its new pair", async () => {
		branches({ "old.ts": "one\ntwo\nthree\n" }, { "new.ts": "one\ntwo\nthree\n", "a.ts": "a\n" });
		await round(await resolve());
		gitIn(repo, "rm", "--quiet", "old.ts");
		commit({}, "rename");

		expect(await owed(await resolve())).toEqual({
			...covered(["a.ts"]),
			"new.ts conventions": "pairChanged",
			"new.ts correctness": "pairChanged",
		});
	});

	it("owes a file whose rename pairing moved because another file changed", async () => {
		branches({ "old.ts": "one\ntwo\nthree\nfour\n" }, {});
		gitIn(repo, "mv", "old.ts", "new.ts");
		commit({ "new.ts": "one\ntwo\nthree\nfour\nfive\n" }, "rename with an edit");
		await round(await resolve());
		commit({ "copy.ts": "one\ntwo\nthree\nfour\n" }, "an exact copy takes the pairing");

		const reasons = await owed(await resolve());

		expect(reasons["new.ts correctness"]).toBe("pairChanged");
		expect(reasons["copy.ts correctness"]).toBe("noRecord");
	});

	it("owes a file renamed only in case, by git's entries whatever the filesystem folds", async () => {
		branches({ "A.ts": "a\n1\n2\n3\n4\n5\n" }, { "A.ts": "A\n1\n2\n3\n4\n5\n" });
		await round(await resolve());
		gitIn(repo, "mv", "--force", "A.ts", "a.ts");
		commit({}, "case");
		const changeset = await resolve();

		expect(await owed(changeset)).toEqual({ "a.ts conventions": "noRecord", "a.ts correctness": "noRecord" });
		expect((await TreePairs.ofChange(changeset)).get("a.ts")?.base?.path).toBe("A.ts");
	});

	it("owes a file whose mode flipped with no content change", async () => {
		branches({ "run.sh": "echo\n" }, { "run.sh": "echo 2\n" });
		await round(await resolve());
		chmodSync(join(repo, "run.sh"), 0o755);
		commit({}, "executable");

		expect(await owed(await resolve())).toEqual({
			"run.sh conventions": "pairChanged",
			"run.sh correctness": "pairChanged",
		});
	});

	it("owes a file turned into a symlink", async () => {
		branches({ "target.txt": "t\n", "a.txt": "a\n" }, { "a.txt": "a2\n" });
		await round(await resolve());
		unlinkSync(join(repo, "a.txt"));
		symlinkSync("target.txt", join(repo, "a.txt"));
		commit({}, "symlink");

		expect(await owed(await resolve())).toEqual({
			"a.txt conventions": "pairChanged",
			"a.txt correctness": "pairChanged",
		});
	});
});

describe("a merge of main, a rebase and a retarget", () => {
	beforeEach(async () => {
		branches({ "a.ts": "a\n1\n2\n3\n4\n5\n6\nz\n", "b.ts": "b\n" }, { "a.ts": "A\n1\n2\n3\n4\n5\n6\nz\n" });
		await round(await resolve());
	});

	it("owes nothing for a clean merge, and lists no file only main touched", async () => {
		gitIn(repo, "checkout", "--quiet", "main");
		commit({ "b.ts": "b2\n" }, "main moves");
		gitIn(repo, "checkout", "--quiet", "feature");
		gitIn(repo, "merge", "--quiet", "--no-edit", "main");

		expect(await owed(await resolve())).toEqual(covered(["a.ts"]));
	});

	it("owes a file both sides touched", async () => {
		gitIn(repo, "checkout", "--quiet", "main");
		commit({ "a.ts": "a\n1\n2\n3\n4\n5\n6\nZ\n" }, "main edits a.ts");
		gitIn(repo, "checkout", "--quiet", "feature");
		gitIn(repo, "merge", "--quiet", "--no-edit", "main");

		expect(await owed(await resolve())).toEqual({
			"a.ts conventions": "pairChanged",
			"a.ts correctness": "pairChanged",
		});
	});

	it("keeps coverage across a rebase that keeps content", async () => {
		gitIn(repo, "commit", "--quiet", "--amend", "-m", "reworded");

		expect(await owed(await resolve())).toEqual(covered(["a.ts"]));
	});

	it("judges a retarget per file", async () => {
		gitIn(repo, "checkout", "--quiet", "-b", "parent", "main");
		commit({ "b.ts": "b on parent\n" }, "parent");
		gitIn(repo, "checkout", "--quiet", "-b", "child");
		commit({ "a.ts": "C\n1\n2\n3\n4\n5\n6\nz\n" }, "child");
		const stacked = await Changeset.resolve(repo, "parent...child");
		await round(stacked);

		const retargeted = (await Changeset.resolve(repo, "main...child")).withId(stacked.id);

		expect(await owed(retargeted)).toEqual({
			...covered(["a.ts"]),
			"b.ts conventions": "noRecord",
			"b.ts correctness": "noRecord",
		});
	});
});

describe("several merge bases", () => {
	it("owes every file and records nothing", async () => {
		branches({ "a.ts": "a\n", "main.txt": "m\n" }, { "a.ts": "a2\n" });
		const featureOne = gitIn(repo, "rev-parse", "HEAD");
		await round(await resolve());
		gitIn(repo, "checkout", "--quiet", "main");
		const mainOne = commit({ "main.txt": "m2\n" }, "main one");
		gitIn(repo, "merge", "--quiet", "--no-edit", featureOne);
		gitIn(repo, "checkout", "--quiet", "feature");
		gitIn(repo, "merge", "--quiet", "--no-edit", mainOne);
		commit({ "a.ts": "a3\n" }, "feature again");
		const changeset = await resolve();
		expect(await changeset.mergeBases()).toHaveLength(2);
		const before = await state();

		await round(changeset, {}, [finding("a.ts")]);

		// Which merge base the range takes depends on the commits' hashes, so `main.txt` is in the change for one alone.
		const reasons = await owed(changeset);
		expect(reasons).toMatchObject({
			"a.ts conventions": "mergeBases,pairChanged",
			"a.ts correctness": "mergeBases,pairChanged",
		});
		expect(Object.values(reasons).every((each) => each.startsWith("mergeBases,"))).toBe(true);
		const after = await state();
		expect({ ...after, pending: {} }).toEqual({ ...before, pending: {} });
	});
});

describe("evidence that cites a path outside the change", () => {
	it("owes the finding's file to its lens once a merge of main changes the cited path, and carries it once it holds", async () => {
		branches({ "a.ts": "a\n", "lib/x.ts": "x\n", "z.txt": "z\n" }, { "a.ts": "a2\n" });
		const reported = finding("a.ts", { cites: ["lib/x.ts"] });
		await round(await resolve(), {}, [reported]);
		expect(await owed(await resolve(), [reported])).toEqual(covered(["a.ts"]));

		gitIn(repo, "checkout", "--quiet", "main");
		commit({ "lib/x.ts": "x2\n" }, "main edits lib/x.ts");
		gitIn(repo, "checkout", "--quiet", "feature");
		gitIn(repo, "merge", "--quiet", "--no-edit", "main");
		expect(await owed(await resolve(), [reported])).toEqual({
			"a.ts conventions": "",
			"a.ts correctness": "changedFinding",
		});

		await round(await resolve(), {}, [reported]);
		gitIn(repo, "checkout", "--quiet", "main");
		commit({ "z.txt": "z2\n" }, "main edits z.txt");
		gitIn(repo, "checkout", "--quiet", "feature");
		gitIn(repo, "merge", "--quiet", "--no-edit", "main");
		expect(await owed(await resolve(), [reported])).toEqual(covered(["a.ts"]));
	});

	it("owes a finding no round recorded the cited pairs of, to the lens that reported it alone", async () => {
		branches({ "a.ts": "a\n" }, { "a.ts": "a2\n" });
		await round(await resolve());

		expect(await owed(await resolve(), [finding("a.ts", { check: "lens.conventions" })])).toEqual({
			"a.ts conventions": "changedFinding",
			"a.ts correctness": "",
		});
		expect(await owed(await resolve(), [finding("a.ts", { check: "static.tsc" })])).toEqual(covered(["a.ts"]));
	});
});

describe("an injection attempt", () => {
	it("promotes no record for its file, and spends the records an earlier round made", async () => {
		branches({ "a.ts": "a\n", "b.ts": "b\n" }, { "a.ts": "a2\n", "b.ts": "b2\n" });
		await round(await resolve());

		await round(await resolve(), {}, [finding("b.ts", { rule: "melian/injection-attempt" })]);

		expect(await owed(await resolve())).toEqual({
			...covered(["a.ts"]),
			"b.ts conventions": "spent",
			"b.ts correctness": "spent",
		});
		expect(await state()).toMatchObject({ records: { correctness: { "b.ts": { round: "r1" } } } });
	});

	it("spends every changed file it cites, beside its own", async () => {
		branches({ "a.ts": "a\n", "b.ts": "b\n" }, { "a.ts": "a2\n", "b.ts": "b2\n" });
		await round(await resolve());
		const injection = finding("a.ts", { rule: "melian/injection-attempt", cites: ["b.ts"] });

		await round(await resolve(), {}, [injection]);
		expect(await owed(await resolve())).toEqual({
			"a.ts conventions": "spent",
			"a.ts correctness": "spent",
			"b.ts conventions": "spent",
			"b.ts correctness": "spent",
		});

		await promote(await resolve(), "r3", [injection]);
		expect(await owed(await resolve())).toEqual({
			"a.ts conventions": "noRecord",
			"a.ts correctness": "noRecord",
			"b.ts conventions": "noRecord",
			"b.ts correctness": "noRecord",
		});
	});

	it("spends a file an injection attempt merged into another finding names", async () => {
		branches({ "a.ts": "a\n" }, { "a.ts": "a2\n" });
		await round(await resolve());
		const injection = finding("a.ts", { rule: "melian/injection-attempt" });
		const merged = Finding.from({
			...finding("a.ts").toJSON(),
			properties: {
				...finding("a.ts").toJSON().properties,
				otherClaims: [injection.claimAs()],
			},
		});

		await round(await resolve(), {}, [merged]);

		expect(await owed(await resolve())).toEqual({ "a.ts conventions": "spent", "a.ts correctness": "spent" });
	});
});

describe("an injection attempt in a round that records no coverage", () => {
	it("spends its file when the round has no pending entry, as when git could not name the pairs", async () => {
		branches({ "a.ts": "a\n", "b.ts": "b\n" }, { "a.ts": "a2\n", "b.ts": "b2\n" });
		await round(await resolve());

		await promote(await resolve(), "r2", [finding("b.ts", { rule: "melian/injection-attempt" })]);

		expect(await owed(await resolve())).toEqual({
			...covered(["a.ts"]),
			"b.ts conventions": "noRecord",
			"b.ts correctness": "noRecord",
		});
	});

	it("spends its file when the round had several merge bases", async () => {
		branches({ "a.ts": "a\n", "b.ts": "b\n" }, { "a.ts": "a2\n", "b.ts": "b2\n" });
		const changeset = await resolve();
		await round(changeset);
		// The pending entry a criss-cross history writes; the range itself has one merge base again when coverage reads.
		const pending = {
			changeset: changeset.id,
			mergeBases: [changeset.revision.base, changeset.revision.head],
			pairs: await TreePairs.ofChange(changeset),
		};
		await begin(changeset, "r2", pending, await policiesOf(changeset), false);

		await promote(changeset, "r2", [finding("b.ts", { rule: "melian/injection-attempt" })]);

		expect(await owed(changeset)).toEqual({
			...covered(["a.ts"]),
			"b.ts conventions": "noRecord",
			"b.ts correctness": "noRecord",
		});
	});
});

describe("an injection attempt's cited paths", () => {
	it("moves the epoch of each changed file it names to its round, and of no path outside the change", async () => {
		branches({ "a.ts": "a\n", "lib/x.ts": "x\n" }, { "a.ts": "a2\n" });
		await round(await resolve());

		await round(await resolve(), {}, [finding("a.ts", { rule: "melian/injection-attempt", cites: ["lib/x.ts"] })]);

		expect((await state()).epochs).toEqual({
			"a.ts": { pair: (await TreePairs.ofChange(await resolve())).get("a.ts"), since: 2, round: "r2" },
		});
	});

	describe("naming a renamed file by its old path", () => {
		beforeEach(async () => {
			branches({ "old.ts": "a\nb\nc\nd\n", "b.ts": "b\n" }, { "b.ts": "b2\n" });
			gitIn(repo, "mv", "old.ts", "new.ts");
			commit({}, "move");
			await round(await resolve());
		});
		const injection = finding("b.ts", { rule: "melian/injection-attempt", cites: ["old.ts"] });

		it("spends the file under its head path in a round that records coverage", async () => {
			await round(await resolve(), {}, [injection]);

			expect(await owed(await resolve())).toEqual({
				"b.ts conventions": "spent",
				"b.ts correctness": "spent",
				"new.ts conventions": "spent",
				"new.ts correctness": "spent",
			});
		});

		it("spends the file under its head path in a round with no pending entry", async () => {
			await promote(await resolve(), "r2", [injection]);

			expect(await owed(await resolve())).toEqual({
				"b.ts conventions": "noRecord",
				"b.ts correctness": "noRecord",
				"new.ts conventions": "noRecord",
				"new.ts correctness": "noRecord",
			});
		});
	});
});

describe("what a finding cites", () => {
	it("cites only its own file when it has no evidence", () => {
		const reported = Finding.create({
			rule: "type-error",
			message: "wrong",
			file: "a.ts",
			startLine: 1,
			discriminator: "TS2322",
			cause: "introduced",
			severity: "P2",
			explanation: { what: "wrong", whyHere: "here", whatToDo: "fix" },
			source: { check: "static.tsc", version: "1" },
		});

		expect(FindingCitation.from(reported)).toEqual({
			id: reported.id,
			path: "a.ts",
			cited: ["a.ts"],
			lenses: [],
			injection: false,
		});
	});

	it("cites every merged claim's evidence and names each lens that reported it, sorted", () => {
		const base = finding("z.ts", { cites: ["m.ts"] }).toJSON();
		const claimed = finding("z.ts", { cites: ["b.ts"], check: "lens.conventions" }).claimAs();
		const bare = Finding.create({
			rule: "type-error",
			message: "wrong",
			file: "z.ts",
			startLine: 1,
			discriminator: "TS2322",
			cause: "introduced",
			severity: "P2",
			explanation: { what: "wrong", whyHere: "here", whatToDo: "fix" },
			source: { check: "static.tsc", version: "1" },
		}).claimAs();
		const merged = Finding.from({
			...base,
			properties: {
				...base.properties,
				reportedBy: [
					{ check: "lens.security", version: "1" },
					{ check: "static.biome", version: "1" },
				],
				otherClaims: [claimed, bare],
			},
		});

		expect(FindingCitation.from(merged)).toEqual({
			id: merged.id,
			path: "z.ts",
			cited: ["b.ts", "m.ts", "z.ts"],
			lenses: ["conventions", "correctness", "security"],
			injection: false,
		});
	});
});

describe("staging and promotion", () => {
	it("stages nothing for a round never begun or a file the round does not review", async () => {
		branches({ "a.ts": "a\n" }, { "a.ts": "a2\n" });
		const changeset = await resolve();
		const staged = { level: "careful", digest: "d", model: "fake/medium" } as const;

		await conversation.commit(async (tx) => {
			const writer = new CoverageWriter(tx, root);
			await writer.stage("r9", "correctness", "a.ts", staged);
			await writer.begin("r1", {
				changeset: changeset.id,
				mergeBases: await changeset.mergeBases(),
				pairs: await TreePairs.ofChange(changeset),
			});
			await writer.stage("r1", "correctness", "b.ts", staged);
		}, context);

		expect((await state()).pending).toEqual({
			r1: {
				changeset: changeset.id,
				mergeBases: [changeset.revision.base],
				pairs: (await TreePairs.ofChange(changeset)).toJSON(),
				lenses: {},
			},
		});
	});

	it("drops a finding's cited pairs when the commit has none to write, and keeps the round's records", async () => {
		branches({ "a.ts": "a\n" }, { "a.ts": "a2\n" });
		const reported = finding("a.ts");
		await round(await resolve(), {}, [reported]);
		expect(Object.keys((await state()).findings)).toEqual([reported.id]);
		const changeset = await resolve();

		await begin(
			changeset,
			"r2",
			{
				changeset: changeset.id,
				mergeBases: await changeset.mergeBases(),
				pairs: await TreePairs.ofChange(changeset),
			},
			await policiesOf(changeset),
			{},
		);
		await conversation.commit(async (tx) => {
			await new CoverageWriter(tx, root).promote("r2", [FindingCitation.from(reported)], undefined);
		}, context);

		const after = await state();
		expect(after.findings).toEqual({});
		expect(after.records.correctness?.["a.ts"]).toMatchObject({ round: "r2", seq: 2 });
	});
});

describe("the rows coverage answers", () => {
	it("marks a row owed exactly when it has a reason", async () => {
		branches({ "a.ts": "a\n", "b.ts": "b\n" }, { "a.ts": "a2\n", "b.ts": "b2\n" });
		const changeset = await resolve();
		await round(changeset, { only: ["a.ts"] });

		const coverage = await Coverage.owed({
			store,
			context,
			changeset,
			policies: await policiesOf(changeset),
			findings: [],
		});

		expect(coverage.rows).toEqual([
			{ key: "a.ts", lens: "conventions", owed: false, reasons: [] },
			{ key: "a.ts", lens: "correctness", owed: false, reasons: [] },
			{ key: "b.ts", lens: "conventions", owed: true, reasons: ["noRecord"] },
			{ key: "b.ts", lens: "correctness", owed: true, reasons: ["noRecord"] },
		]);
	});

	it("owes every file when no store is given, whatever a store holds", async () => {
		branches({ "a.ts": "a\n" }, { "a.ts": "a2\n" });
		const changeset = await resolve();
		await round(changeset);

		const coverage = await Coverage.owed({
			store: undefined,
			context,
			changeset,
			policies: await policiesOf(changeset),
			findings: [],
		});

		expect(coverage.rows.map(({ reasons }) => reasons)).toEqual([["noRecord"], ["noRecord"]]);
	});

	it("owes every file once the range's merge base is no longer the one it was resolved at", async () => {
		branches({ "a.ts": "a\n" }, { "a.ts": "a2\n" });
		commit({ "b.ts": "b\n" }, "second");
		const changeset = await resolve();
		await round(changeset);
		gitIn(repo, "checkout", "--quiet", "main");
		gitIn(repo, "merge", "--quiet", "--ff-only", "feature~1");
		gitIn(repo, "checkout", "--quiet", "feature");

		expect(await owed(changeset)).toEqual({
			"a.ts conventions": "mergeBases",
			"a.ts correctness": "mergeBases",
			"b.ts conventions": "mergeBases",
			"b.ts correctness": "mergeBases",
		});
	});

	it("owes a file whose record has no epoch beside it, as spent", async () => {
		branches({ "a.ts": "a\n" }, { "a.ts": "a2\n" });
		await round(await resolve());

		await conversation.commit(async (tx) => {
			delete (await tx.doc(CoverageDocument, root)).epochs["a.ts"];
		}, context);

		expect(await owed(await resolve())).toEqual({ "a.ts conventions": "spent", "a.ts correctness": "spent" });
	});

	it("owes a file whose path is not UTF-8, which has no pair", async () => {
		commit({ "melian.yaml": policy }, "base");
		gitIn(repo, "checkout", "--quiet", "-b", "feature");
		writeFileSync(Buffer.concat([Buffer.from(`${repo}/`), Buffer.from([0xff, 0x2e, 0x74, 0x73])]), "x\n");
		commit({ "a.ts": "a\n" }, "head");
		const changeset = await unrefused();
		const unreadable = changeset.revision.files.find((file) => file.percentEncoded === true)!.path;

		expect((await TreePairs.ofChange(changeset)).get(unreadable)).toBeUndefined();
		await round(changeset);

		expect(await owed(changeset)).toEqual({
			...covered(["a.ts"]),
			[`${unreadable} conventions`]: "unreadablePath,noRecord",
			[`${unreadable} correctness`]: "unreadablePath,noRecord",
		});
	});

	it("owes a path that is not UTF-8 whatever is recorded, though its encoding spells another file's name", async () => {
		commit({ "melian.yaml": policy }, "base");
		gitIn(repo, "checkout", "--quiet", "-b", "feature");
		writeFileSync(Buffer.concat([Buffer.from(`${repo}/`), Buffer.from([0xff, 0x2e, 0x74, 0x73])]), "x\n");
		commit({ "%FF.ts": "y\n" }, "head");
		const changeset = await unrefused();
		expect(changeset.revision.files.map(({ path, percentEncoded }) => [path, percentEncoded])).toEqual([
			["%FF.ts", undefined],
			["%FF.ts", true],
		]);

		await round(changeset);

		expect(
			(await Coverage.owed({ store, context, changeset, policies: await policiesOf(changeset), findings: [] })).rows,
		).toEqual([
			{ key: "%FF.ts", lens: "conventions", owed: false, reasons: [] },
			{ key: "%FF.ts", lens: "correctness", owed: false, reasons: [] },
			{ key: "%FF.ts", lens: "conventions", owed: true, reasons: ["unreadablePath", "noRecord"] },
			{ key: "%FF.ts", lens: "correctness", owed: true, reasons: ["unreadablePath", "noRecord"] },
		]);
	});
});

describe("the record's level, digest, version and model", () => {
	beforeEach(() => {
		branches({ "a.ts": "a\n" }, { "a.ts": "a2\n" });
	});

	it("owes a record below the band's floor", async () => {
		gitIn(repo, "checkout", "--quiet", "main");
		commit({ "melian.yaml": `${policy}lenses:\n  correctness:\n    level: { floor: careful }\n` }, "floor");
		gitIn(repo, "checkout", "--quiet", "feature");
		gitIn(repo, "merge", "--quiet", "--no-edit", "main");
		await round(await resolve(), { level: "quick", lenses: ["correctness"] });
		await round(await resolve(), { level: "careful", lenses: ["conventions"], model: "fake/heavy" });

		expect(await owed(await resolve())).toEqual({ "a.ts conventions": "", "a.ts correctness": "level" });
	});

	it("owes a record whose digest differs", async () => {
		await round(await resolve(), { digest: "0".repeat(64) });

		expect(await owed(await resolve())).toEqual({ "a.ts conventions": "digest", "a.ts correctness": "digest" });
	});

	it("owes a record of another coverage version", async () => {
		await round(await resolve());
		await conversation.commit(async (tx) => {
			(await tx.doc(CoverageDocument, root)).records.correctness!["a.ts"]!.coverageVersion = 0;
		}, context);

		expect(await owed(await resolve())).toEqual({ "a.ts conventions": "", "a.ts correctness": "version" });
	});

	it("owes a record whose model the committed route does not accept, and covers one its accept list names", async () => {
		await round(await resolve(), { model: "fake/spare", lenses: ["correctness"] });
		await round(await resolve(), { model: "fake/other", lenses: ["conventions"] });

		expect(await owed(await resolve())).toEqual({ "a.ts conventions": "model", "a.ts correctness": "" });
	});

	it("accepts a route's model and fallbacks where it has no accept list", async () => {
		await round(await resolve(), { level: "deep", model: "fake/backup" });

		expect(await owed(await resolve())).toEqual(covered(["a.ts"]));
	});
});

describe("a round that dies between staging and its verdict", () => {
	it("changes no coverage after an SQLite reopen", async () => {
		const path = join(mkdtempSync(join(tmpdir(), "melian-file-coverage-store-")), "store.sqlite");
		await open(await openSqliteStorage(path));
		branches({ "a.ts": "a\n", "b.ts": "b\n" }, { "a.ts": "a2\n", "b.ts": "b2\n" });
		await round(await resolve());
		const before = await state();
		commit({ "b.ts": "b3\n" }, "fix");
		const changeset = await resolve();
		await begin(
			changeset,
			"r2",
			{
				changeset: changeset.id,
				mergeBases: await changeset.mergeBases(),
				pairs: await TreePairs.ofChange(changeset),
			},
			await policiesOf(changeset),
			{},
		);
		await harness.close(context);
		opened.splice(0);

		await open(await openSqliteStorage(path));

		const after = await state();
		expect({ ...after, pending: {} }).toEqual({ ...before, pending: {} });
		expect(Object.keys(after.pending)).toEqual(["r2"]);
		expect(await owed(changeset)).toEqual({
			...covered(["a.ts"]),
			"b.ts conventions": "pairChanged",
			"b.ts correctness": "pairChanged",
		});
		rmSync(join(path, ".."), { recursive: true, force: true });
	});
});

describe("a round that ends without a verdict", () => {
	// Mints each round as the review does, then begins its coverage in the same commit, and returns the round's key.
	async function mint(changeset: Changeset, revision: string, task: number, began = true): Promise<string> {
		let minted = "";
		await conversation.commit(async (tx) => {
			await new RoundWriter(tx, root).mint(revision, task, "2026-12-07T00:00:00.000Z");
			minted = (await tx.doc(RoundsDocument, root)).current[revision]!;
			if (!began) return;
			await new CoverageWriter(tx, root).begin(minted, {
				changeset: changeset.id,
				mergeBases: await changeset.mergeBases(),
				pairs: await TreePairs.ofChange(changeset),
			});
		}, context);
		return minted;
	}

	it("leaves its pending entry only while it is its revision's current round", async () => {
		branches({ "a.ts": "a\n" }, { "a.ts": "a2\n" });
		const changeset = await resolve();
		await mint(changeset, "base..one", 1);
		await mint(changeset, "base..two", 2);
		expect(Object.keys((await state()).pending)).toEqual(["r1", "r2"]);

		await mint(changeset, "base..one", 3);

		expect(Object.keys((await state()).pending).sort()).toEqual(["r2", "r3"]);

		await promote(changeset, await mint(changeset, "base..two", 4, false));

		expect(Object.keys((await state()).pending)).toEqual(["r3"]);
	});

	it("keeps no finding's cited pairs but those of the last round promoted", async () => {
		branches({ "a.ts": "a\n", "b.ts": "b\n" }, { "a.ts": "a2\n", "b.ts": "b2\n" });
		const gone = finding("a.ts");
		const kept = finding("b.ts");
		await round(await resolve(), {}, [gone, kept]);

		await round(await resolve(), {}, [kept]);

		expect(Object.keys((await state()).findings)).toEqual([kept.id]);
	});
});

describe("what the digest holds", () => {
	beforeEach(async () => {
		branches({ "a.ts": "a\n1\n2\n3\n" }, { "a.ts": "A\n1\n2\n3\n" });
		await round(await resolve());
	});

	function mergeMain(files: Record<string, string>) {
		gitIn(repo, "checkout", "--quiet", "main");
		commit(files, "main moves");
		gitIn(repo, "checkout", "--quiet", "feature");
		gitIn(repo, "merge", "--quiet", "--no-edit", "main");
	}

	it("owes every lens a file a newly applied lens reviews, since the lenses that apply are hashed", async () => {
		mergeMain({ "melian.yaml": policy.replace("lens.conventions]", "lens.conventions, lens.tests]") });

		expect(await owed(await resolve())).toEqual({
			"a.ts conventions": "digest",
			"a.ts correctness": "digest",
			"a.ts tests": "noRecord",
		});
	});

	it("owes a lens that reads standards when they change, and not one that opted out", async () => {
		mergeMain({
			"AGENTS.md": "# Rules\n\nName things well.\n",
			".melian/lenses/correctness/LENS.md": "---\nname: correctness\nextends: correctness\nstandards: false\n---\n",
		});

		expect(await owed(await resolve())).toEqual({ "a.ts conventions": "digest", "a.ts correctness": "" });
	});

	it("stamps a file under a review whose tier names a check that ends in a lens's name, since only lenses count", async () => {
		const changeset = await resolve();
		const source = { kind: "revision", commit: changeset.revision.base } as const;
		const paths = changeset.revision.paths();
		const loaded = await Lens.load(repo, source, paths);
		const { config } = await loadConfig(repo, source, ".");
		const tiered = { ...config, tiers: { ...config.tiers, full: ["guardrails", ...config.tiers.full!] } };
		const lenses = [
			...loaded,
			Lens.from({
				...loaded.find(({ name }) => name === "correctness")!.toJSON(),
				name: "rails",
				version: "c".repeat(12),
			}),
		];
		const policies = await FilePolicies.read({
			changeset,
			policy: source,
			lenses: await ChangeLenses.read({
				changeset,
				lenses,
				config: tiered,
				tier: "full",
				policy: source,
				floor: "quick",
			}),
			standards: await Standards.load(repo, source, paths),
			floor: "quick",
			config: tiered,
		});

		const correctness = policies.lenses("a.ts").find(({ name }) => name === "correctness")!;
		expect(policies.stamp("a.ts", correctness)?.value).toBe(policies.digest("a.ts", correctness)?.value);
		expect(policies.stamp("a.ts", correctness)?.value).toMatch(/^[0-9a-f]{64}$/);
	});

	it("stamps a file only by one digest for its own policy and the review's, so a field the digest gains changes both", async () => {
		const of = PolicyDigest.of.bind(PolicyDigest);
		const plain = await policiesOf(await resolve());
		const lens = plain.lenses("a.ts")[0]!;
		const spy = vi
			.spyOn(PolicyDigest, "of")
			.mockImplementation((input) => of({ ...input, applying: [...input.applying, "gained"] }));
		try {
			const gained = await policiesOf(await resolve());

			expect(plain.stamp("a.ts", lens)?.value).toMatch(/^[0-9a-f]{64}$/);
			expect(gained.stamp("a.ts", lens)?.value).toBe(gained.digest("a.ts", lens)?.value);
			expect(gained.stamp("a.ts", lens)?.value).not.toBe(plain.stamp("a.ts", lens)?.value);
		} finally {
			spy.mockRestore();
		}
	});

	it("owes a file whose committed route changed", async () => {
		mergeMain({ "melian.yaml": policy.replace("fallbacks: [fake/backup]", "fallbacks: [fake/backup, fake/third]") });

		const reasons = await owed(await resolve());

		expect(reasons["a.ts correctness"]).toBe("digest");
	});

	it("owes a file whose probing level's prober tier changed its model, and nothing else", async () => {
		const probing = `${policy}  light: { model: fake/light }\n`;
		mergeMain({
			"melian.yaml": probing,
			".melian/lenses/correctness/LENS.md":
				"---\nname: correctness\nextends: correctness\nlevels: { careful: { probe: { prober: light } } }\n---\n",
		});
		await round(await resolve());
		mergeMain({ "melian.yaml": probing.replace("fake/light", "fake/other") });

		expect(await owed(await resolve())).toEqual({ "a.ts conventions": "", "a.ts correctness": "digest" });
	});

	it("differs for a lens of another name or scope, and nothing else alike", async () => {
		const [lens] = await Lens.load(repo, { kind: "revision", commit: "main" }, ["a.ts"]);
		const digest = (fields: { name?: string; scope?: string }) =>
			PolicyDigest.of({
				lens: Lens.from({ ...lens!.toJSON(), ...fields }),
				band: LevelBand.of(undefined, "careful"),
				applying: ["correctness"],
				standards: StandardsReading.from([]),
				lensRoute: undefined,
				models: {},
			}).value;

		expect(new Set([digest({}), digest({ name: "other" }), digest({ scope: "pay" })]).size).toBe(3);
		expect(digest({})).toBe(digest({}));
	});

	it("keeps coverage when only a lens's own version moves", async () => {
		mergeMain({
			".melian/lenses/correctness/LENS.md": "---\nname: correctness\nextends: correctness\n---\nAlso this.\n",
		});

		expect(await owed(await resolve())).toEqual(covered(["a.ts"]));
	});
});

describe("the coverage version", () => {
	it("is pinned beside the rename settings of the diffs a pair comes from", () => {
		// A change to how git pairs a renamed file changes every pair a record holds, so it moves `coverageVersion`.
		expect({
			coverageVersion,
			renames: diffFlags.filter((flag) => /rename|copies|^-[lMC]/.test(flag)),
		}).toEqual({ coverageVersion: 1, renames: ["--find-renames", "-l1000"] });
	});
});

describe("a document this build wrote", () => {
	const fixture = new URL("./fixtures/coverage-v1/state.json", import.meta.url);

	it("reads as covered after an SQLite reopen", async () => {
		branches({ "a.ts": "a\n1\n2\n3\n" }, { "a.ts": "A\n1\n2\n3\n" });
		const changeset = await resolve();
		if (process.env.MELIAN_RECORD_COVERAGE_FIXTURE === "1") {
			await round(changeset, {}, [finding("a.ts")]);
			mkdirSync(new URL(".", fixture), { recursive: true });
			writeFileSync(fixture, `${JSON.stringify(await state(), null, "\t")}\n`);
		}
		const recorded = JSON.parse(readFileSync(fixture, "utf8")) as Record<string, unknown>;
		const directory = mkdtempSync(join(tmpdir(), "melian-file-coverage-store-"));
		const path = join(directory, "store.sqlite");
		try {
			await open(await openSqliteStorage(path));
			// The changeset ID names the temporary repository, so it is the one field rebound to this run.
			await conversation.commit(async (tx) => {
				Object.assign(await tx.doc(CoverageDocument, root), { ...recorded, changeset: changeset.id });
			}, context);
			await harness.close(context);
			opened.splice(0);
			await open(await openSqliteStorage(path));

			expect(await owed(changeset, [finding("a.ts")])).toEqual(covered(["a.ts"]));
			commit({ "a.ts": "B\n1\n2\n3\n" }, "fix");
			expect(await owed(await resolve(), [finding("a.ts")])).toEqual({
				"a.ts conventions": "pairChanged",
				"a.ts correctness": "pairChanged,changedFinding",
			});
		} finally {
			rmSync(directory, { recursive: true, force: true });
		}
	});
});

describe("a file named for an object's own property", () => {
	it("reads noRecord for a name never staged, and covered for one staged, after an SQLite reopen", async () => {
		const names = ["__proto__", "a.ts", "constructor", "hasOwnProperty", "toString"];
		branches(
			Object.fromEntries(names.map((name) => [name, "a\n"])),
			Object.fromEntries(names.map((name) => [name, "a2\n"])),
		);
		const directory = mkdtempSync(join(tmpdir(), "melian-file-coverage-store-"));
		const path = join(directory, "store.sqlite");
		try {
			await open(await openSqliteStorage(path));
			await round(await resolve(), { only: ["__proto__", "a.ts", "hasOwnProperty"] });
			await harness.close(context);
			opened.splice(0);
			await open(await openSqliteStorage(path));

			expect(await owed(await resolve())).toEqual({
				...covered(["__proto__", "a.ts", "hasOwnProperty"]),
				"constructor conventions": "noRecord",
				"constructor correctness": "noRecord",
				"toString conventions": "noRecord",
				"toString correctness": "noRecord",
			});
		} finally {
			rmSync(directory, { recursive: true, force: true });
		}
	});
});

describe("a review's round", () => {
	it("records each changed file's epoch and leaves nothing pending once its verdict is recorded", async () => {
		await harness.close(context);
		opened.splice(0);
		const fake = createFakeModels({
			models: [{ id: "orchestrator" }, { id: "light" }, { id: "medium" }, { id: "heavy" }],
		});
		branches(
			{ "melian.yaml": "lenses:\n  correctness:\n    level: { floor: skip }\n", "a.ts": "a\n" },
			{ "a.ts": "a2\n" },
		);
		const route = (id: string) => ({ model: `${fake.ref(id).provider}/${id}` });
		const config: MelianConfig = {
			...defaultConfig,
			tiers: { ...defaultConfig.tiers, full: ["lens.correctness"] },
			models: { light: route("light"), medium: route("medium"), heavy: route("heavy") },
		};
		const decider = new RecordedDecider(
			{ triage: { version: "1", answers: { correctness: { distribution: { skip: 1 } } } } },
			{ name: "recorded", calibrated: true },
		);
		const review = await ReviewHarness.open(createMemoryStorage(), fake.review, { retry: false, decider });
		try {
			await review.harness.root(context, { agent: { model: fake.ref("orchestrator") } });
			const changeset = await resolve();
			const source = { kind: "revision", commit: changeset.revision.base } as const;
			await reviewChangeset({
				harness: review.harness,
				changeset,
				config,
				lenses: await Lens.load(repo, source, changeset.revision.paths()),
				standards: [],
				models: fake.review,
				checks: [],
				decider,
				policy: source,
			});
			const reviewRoot = await review.harness.root(context);

			const stored = await review.harness.snapshot(CoverageDocument, reviewRoot.id, context);

			expect(stored).toEqual({
				changeset: changeset.id,
				sequence: 1,
				pending: {},
				epochs: {
					"a.ts": {
						pair: (await TreePairs.ofChange(changeset)).get("a.ts"),
						since: 1,
						round: expect.stringMatching(/^r\d+$/),
					},
				},
				records: {},
				findings: {},
			});
		} finally {
			await review.close(context);
		}
	});
});
