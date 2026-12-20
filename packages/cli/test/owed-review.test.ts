import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	Changeset,
	DirectoryRecordStore,
	Finding,
	Lens,
	loadConfig,
	reviewPayloads,
	Standards,
} from "@melian-agent/core";
import type * as Pipeline from "@melian-agent/pipeline";
import { ChangeLenses, FilePolicies, TreePairs } from "@melian-agent/pipeline";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { diffRowsDigest, reviewFiles } from "../../pipeline/src/lens-tools.ts";
import { ReviewRecords } from "../../pipeline/src/review-records.ts";
import { commit, createRepository, gitIn, removeRepository } from "../../pipeline/test/fixtures/repo.ts";
import type { Io } from "../src/commands.ts";
import { main } from "../src/main.ts";

// Counts every check run and review the CLI starts, and stops a review that gets that far, so a test can tell a refusal
// before anything ran from one after.
const started = vi.hoisted(() => ({ checks: 0, reviews: 0 }));
vi.mock("@melian-agent/pipeline", async (importOriginal) => {
	const actual = await importOriginal<typeof Pipeline>();
	return {
		...actual,
		runChecks: async (...args: Parameters<typeof actual.runChecks>) => {
			started.checks += 1;
			return actual.runChecks(...args);
		},
		reviewChangeset: async () => {
			started.reviews += 1;
			throw new Error("the review started");
		},
	};
});

const policy =
	"tiers:\n  full: [lens.correctness]\nmodels:\n  medium: { model: fake/medium }\n  heavy: { model: fake/heavy }\ntrust:\n  writers: true\n";

let repo: string;
let io: Io & {
	stdout: ReturnType<typeof vi.fn<(text: string) => void>>;
	stderr: ReturnType<typeof vi.fn<(text: string) => void>>;
};

beforeEach(() => {
	started.checks = 0;
	started.reviews = 0;
	repo = createRepository();
	commit(repo, { "melian.yaml": policy, "a.ts": "a\n", "b.ts": "b\n" });
	gitIn(repo, "checkout", "--quiet", "-b", "feature");
	commit(repo, { "a.ts": "a2\n", "b.ts": "b2\n" });
	writeFileSync(join(repo, "script.json"), "{}");
	io = {
		cwd: repo,
		env: {
			MELIAN_TEST_SCRIPT: join(repo, "script.json"),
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
	removeRepository(repo);
});

const errors = () => io.stderr.mock.calls.map(([text]) => text).join("");

// A correctness finding on the head's first line of `path`.
const finding = (path: string) =>
	Finding.create({
		rule: "wrong-result",
		message: "Wrong result",
		file: path,
		startLine: 1,
		snippet: "x",
		occurrence: 0,
		severity: "P1",
		cause: "introduced",
		source: { check: "lens.correctness", version: "v@careful" },
		explanation: { what: "Wrong", whyHere: "Here", whatToDo: "Fix it" },
	}).toJSON();

// A counted correctness run over a.ts and b.ts, reporting a finding in each of `found`, with its round, in `store`.
async function stage(store: string, found: readonly string[]) {
	const changeset = await Changeset.resolve(repo, "main...feature");
	const { revision } = changeset;
	const source = { kind: "revision", commit: revision.base } as const;
	const { config } = await loadConfig(repo, source, ".");
	const lenses = await Lens.load(repo, source, revision.paths());
	const policies = await FilePolicies.read({
		changeset,
		policy: source,
		lenses: await ChangeLenses.read({ changeset, lenses, config, tier: "full", policy: source, floor: "careful" }),
		config,
		standards: await Standards.load(repo, source, revision.paths()),
		floor: "careful",
	});
	const lens = policies.lenses("a.ts").find(({ name }) => name === "correctness")!;
	const pairs = await TreePairs.ofChange(changeset);
	const records = ReviewRecords.of(changeset.id, revision);
	const files = reviewFiles(revision.files);
	const sightings = found.map((path) => {
		const stored = finding(path);
		stored.properties.source.version = `${lens.version}@careful`;
		return {
			finding: stored,
			cited: Finding.from(stored)
				.cited()
				.map((cited) => pairs.entries(cited)),
		};
	});
	const run = records.lens(
		{ name: lens.name, version: lens.version, level: "careful", request: "a".repeat(64), probe: false },
		{ status: "done", model: "fake/heavy" },
		sightings,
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
			shown: ["a.ts", "b.ts"].map((path) => ({
				...pairs.entries(path),
				rows: diffRowsDigest(files.find((file) => file.path === path)!),
				whole: true,
				policy: policies.digest(path, lens)!.value,
			})),
		},
	);
	const writer = await DirectoryRecordStore.open(store, reviewPayloads);
	await writer.add([run, records.round([run], undefined, [], [])].map((record) => record.toJSON()));
	await writer.close();
}

describe("melian review --owed-from", { timeout: 60_000 }, () => {
	it("refuses, before any check, lens or record, an answer that holds a standing finding, naming how many", async () => {
		const owed = join(repo, "owed");
		const out = join(repo, "out");
		mkdirSync(out);
		await stage(owed, ["a.ts", "b.ts"]);
		const code = await main(
			["review", "main...feature", "--owed-from", `dir:${owed}`, "--records", `dir:${out}`],
			io,
		);
		expect(errors()).toBe(
			"melian: the record store holds 2 standing findings, which a review with --owed-from cannot yet carry; review without --owed-from until issue #861 lands\n",
		);
		expect(code).toBe(2);
		expect({ checks: started.checks, reviews: started.reviews }).toEqual({ checks: 0, reviews: 0 });
		expect(readdirSync(out)).toEqual([]);
	});

	it("names one standing finding in the singular", async () => {
		const owed = join(repo, "owed");
		await stage(owed, ["a.ts"]);
		expect(await main(["review", "main...feature", "--owed-from", `dir:${owed}`], io)).toBe(2);
		expect(errors()).toContain("the record store holds 1 standing finding, which");
		expect(started.checks).toBe(0);
	});

	it("goes on to the checks and the review when no finding stands", async () => {
		const owed = join(repo, "owed");
		await stage(owed, []);
		expect(await main(["review", "main...feature", "--owed-from", `dir:${owed}`], io)).toBe(2);
		expect(errors()).not.toContain("standing finding");
		expect({ checks: started.checks, reviews: started.reviews }).toEqual({ checks: 1, reviews: 1 });
	});

	it("refuses a store when the base does not trust writers, before any check", async () => {
		const owed = join(repo, "owed");
		await stage(owed, []);
		gitIn(repo, "checkout", "--quiet", "main");
		commit(repo, { "melian.yaml": policy.replace("trust:\n  writers: true\n", "") });
		gitIn(repo, "checkout", "--quiet", "feature");
		gitIn(repo, "merge", "--quiet", "--no-edit", "main");
		expect(await main(["review", "main...feature", "--owed-from", `dir:${owed}`], io)).toBe(2);
		expect(errors()).toContain("does not set trust.writers: true");
		expect(started.checks).toBe(0);
	});
});
