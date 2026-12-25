import { execFileSync } from "node:child_process";
import {
	closeSync,
	constants,
	cpSync,
	mkdirSync,
	mkdtempSync,
	openSync,
	readdirSync,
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
	canonicalJson,
	DirectoryRecordStore,
	Finding,
	Lens,
	loadConfig,
	RecordError,
	reviewPayloads,
	SharedRecord,
	Standards,
} from "@melian-agent/core";
import type * as Pipeline from "@melian-agent/pipeline";
import {
	ChangeLenses,
	CoverageAnswer,
	type CoveragePlan,
	CoverageReader,
	FilePolicies,
	PlanBytes,
	TreePairs,
} from "@melian-agent/pipeline";
import { GitRecordStore } from "@melian-agent/state-git";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { diffRowsDigest, reviewFiles } from "../../pipeline/src/lens-tools.ts";
import { ReviewRecords } from "../../pipeline/src/review-records.ts";
import { commit, createRepository, gitIn, removeRepository } from "../../pipeline/test/fixtures/repo.ts";
import { RecordRepository } from "../../state-git/src/repository.ts";
import { Remote } from "../../state-git/test/fixtures/remote.ts";
import type { Io } from "../src/commands.ts";
import { main } from "../src/main.ts";
import { OwedAnswer, planByteLimit } from "../src/owed-answer.ts";
import { RecordSource } from "../src/record-source.ts";
import type * as Repository from "../src/repository.ts";

// Counts every check run and review the CLI starts, and stops a review that gets that far, so a test can tell a refusal
// before anything ran from one after.
const started = vi.hoisted(() => ({
	checks: 0,
	reviews: 0,
	owed: [] as unknown[],
	decide: false as boolean | "throwing",
}));
vi.mock("@melian-agent/pipeline", async (importOriginal) => {
	const actual = await importOriginal<typeof Pipeline>();
	return {
		...actual,
		runChecks: async (...args: Parameters<typeof actual.runChecks>) => {
			started.checks += 1;
			return actual.runChecks(...args);
		},
		reviewChangeset: async (options: Pipeline.ReviewOptions) => {
			started.reviews += 1;
			started.owed.push(options.owed);
			if (started.decide === true) return actual.reviewChangeset(options);
			if (started.decide === false) throw new Error("the review started");
			// A review that decided and then failed, as one whose export or verifier failed after its verdict does.
			const { verdict } = await actual.reviewChangeset(options);
			throw new actual.ReviewError("verifierFailed", "the review failed after its verdict", { lenses: [], verdict });
		},
	};
});

// Counts each storage the CLI opens and closes, so a test can tell one left open.
const storages = vi.hoisted(() => ({ opened: 0, closed: 0 }));
vi.mock("../src/repository.ts", async (importOriginal) => {
	const actual = await importOriginal<typeof Repository>();
	return {
		...actual,
		openStorage: async (...args: Parameters<typeof actual.openStorage>) => {
			const storage = await actual.openStorage(...args);
			storages.opened += 1;
			const close = storage.close.bind(storage);
			storage.close = async (...closing: Parameters<typeof storage.close>) => {
				storages.closed += 1;
				return close(...closing);
			};
			return storage;
		},
	};
});

const policy =
	"tiers:\n  full: [lens.correctness]\nmodels:\n  medium: { model: fake/medium }\n  heavy: { model: fake/heavy }\ntrust:\n  writers: true\n";

let repo: string;
// Plans are written outside the checkout, which holds the head's files.
let outside: string;
let io: Io & {
	stdout: ReturnType<typeof vi.fn<(text: string) => void>>;
	stderr: ReturnType<typeof vi.fn<(text: string) => void>>;
};

beforeEach(() => {
	started.checks = 0;
	started.reviews = 0;
	started.owed = [];
	started.decide = false;
	storages.opened = 0;
	storages.closed = 0;
	repo = createRepository();
	outside = realpathSync(mkdtempSync(join(tmpdir(), "melian-owed-")));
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
	rmSync(outside, { recursive: true, force: true });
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

// A counted correctness run over a.ts and b.ts, reporting a finding in each of `found`, with its round, in `store`. Its
// digests take `floor`, as the review's answer does: `careful` for a policy read from a revision, `quick` for a
// checked-out range. A sighting in `stale` cites a head entry the file no longer has, so it does not stand.
async function stage(
	store: string,
	found: readonly string[],
	request = "a",
	floor: "careful" | "quick" = "careful",
	stale: readonly string[] = [],
) {
	const changeset = await Changeset.resolve(repo, "main...feature");
	const { revision } = changeset;
	const source = { kind: "revision", commit: revision.base } as const;
	const { config } = await loadConfig(repo, source, ".");
	const lenses = await Lens.load(repo, source, revision.paths());
	const policies = await FilePolicies.read({
		changeset,
		policy: source,
		lenses: await ChangeLenses.read({ changeset, lenses, config, tier: "full", policy: source, floor }),
		config,
		standards: await Standards.load(repo, source, revision.paths()),
		floor,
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
				.map((cited) => (stale.includes(path) ? { ...pairs.entries(cited), head: null } : pairs.entries(cited))),
		};
	});
	const run = records.lens(
		{ name: lens.name, version: lens.version, level: "careful", request: request.repeat(64), probe: false },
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
			given: [],
		},
	);
	const writer = await DirectoryRecordStore.open(store, reviewPayloads);
	await writer.add([run, records.round([run], undefined, [], [])].map((record) => record.toJSON()));
	await writer.close();
}

describe("melian review --owed-from", { timeout: 60_000 }, () => {
	it("refuses, before any check or lens, an answer that holds a standing finding, naming how many", async () => {
		const owed = join(repo, "owed");
		await stage(owed, ["a.ts", "b.ts"]);
		gitIn(repo, "checkout", "--quiet", "--detach", "main");
		const code = await main(["review", "main...feature", "--owed-from", `dir:${owed}`], io);
		expect(errors()).toBe(
			"melian: the record store holds 2 findings that stand or stay open, which a review with --owed-from cannot yet carry; review without --owed-from until issue #861 lands\n",
		);
		expect(code).toBe(2);
		expect({ checks: started.checks, reviews: started.reviews }).toEqual({ checks: 0, reviews: 0 });
	});

	it("names one standing finding in the singular", async () => {
		const owed = join(repo, "owed");
		await stage(owed, ["a.ts"]);
		gitIn(repo, "checkout", "--quiet", "--detach", "main");
		expect(await main(["review", "main...feature", "--owed-from", `dir:${owed}`], io)).toBe(2);
		expect(errors()).toContain("the record store holds 1 finding that stands or stays open, which");
		expect(started.checks).toBe(0);
	});

	it("goes on to the checks, and hands the review the answer's rows, when no finding stands", async () => {
		const owed = join(repo, "owed");
		await stage(owed, []);
		gitIn(repo, "checkout", "--quiet", "--detach", "main");
		expect(await main(["review", "main...feature", "--owed-from", `dir:${owed}`], io)).toBe(2);
		expect(errors()).not.toContain("the record store holds");
		expect({ checks: started.checks, reviews: started.reviews }).toEqual({ checks: 1, reviews: 1 });
		const changeset = await Changeset.resolve(repo, "main...feature");
		const store = await DirectoryRecordStore.open(owed, reviewPayloads);
		const ids = (await store.list(changeset.id)).map((record) => SharedRecord.parseEnvelope(record).id);
		await store.close();
		// The answer's hash is the hash of the plan `melian coverage` writes from the same store.
		const { sha256 } = await planned(owed);
		expect(started.owed).toEqual([
			{
				rows: ["a.ts", "b.ts"].map((key) =>
					expect.objectContaining({ key, lens: "correctness", version: expect.any(String), owed: false }),
				),
				hash: sha256,
				basis: { policy: changeset.revision.base, store: { dir: ids.sort() } },
			},
		]);
	});

	describe("with a row no selected lens covers", () => {
		// The reader keys rows only by the lenses the review selects, so a row outside them is planted here.
		const extra = (owed: boolean) => {
			const read = CoverageReader.prototype.read;
			vi.spyOn(CoverageReader.prototype, "read").mockImplementation(function (this: CoverageReader, ...args) {
				const answer = read.apply(this, args);
				const row = { ...answer.rows[0]!, key: "elsewhere.ts", owed };
				return new CoverageAnswer({ ...answer, rows: [...answer.rows, row] });
			});
		};

		it("refuses an answer owing it a read, before any check", async () => {
			const owed = join(repo, "owed");
			await stage(owed, []);
			gitIn(repo, "checkout", "--quiet", "--detach", "main");
			extra(true);
			expect(await main(["review", "main...feature", "--owed-from", `dir:${owed}`], io)).toBe(2);
			expect(errors()).toBe(
				"melian: the owed answer owes correctness a read of elsewhere.ts, which no lens this review selects covers; review without --owed-from\n",
			);
			expect({ checks: started.checks, reviews: started.reviews }).toEqual({ checks: 0, reviews: 0 });
		});

		it("goes on to the review when the row owes nothing", async () => {
			const owed = join(repo, "owed");
			await stage(owed, []);
			gitIn(repo, "checkout", "--quiet", "--detach", "main");
			extra(false);
			expect(await main(["review", "main...feature", "--owed-from", `dir:${owed}`], io)).toBe(2);
			expect(errors()).not.toContain("no lens this review selects covers");
			expect({ checks: started.checks, reviews: started.reviews }).toEqual({ checks: 1, reviews: 1 });
		});
	});

	it.each([
		["covers a file", (owed: string) => stage(owed, [], "a", "quick")],
		["owes every file", async (owed: string) => mkdirSync(owed)],
	])("refuses a checked-out range whose answer %s, before reading the store or running a check", async (_, fill) => {
		const owed = join(repo, "owed");
		await fill(owed);
		const read = vi.spyOn(OwedAnswer, "read");
		expect(await main(["review", "main...feature", "--owed-from", `dir:${owed}`], io)).toBe(2);
		expect(errors()).toContain(
			"melian: this range's head is checked out, so its lens records would be written from the working tree, which no reader counts; review it from another checkout, or without --owed-from\n",
		);
		expect(read).not.toHaveBeenCalled();
		expect({ checks: started.checks, reviews: started.reviews }).toEqual({ checks: 0, reviews: 0 });
	});

	describe("on a range with several merge bases", () => {
		// A criss-cross: each branch merges the other's first commit, so main and feature have two merge bases.
		const crissCross = () => {
			gitIn(repo, "checkout", "--quiet", "main");
			commit(repo, { "c.ts": "c\n" });
			const first = gitIn(repo, "rev-parse", "main");
			gitIn(repo, "merge", "--quiet", "--no-edit", "feature~0");
			gitIn(repo, "checkout", "--quiet", "feature");
			gitIn(repo, "merge", "--quiet", "--no-edit", first);
			gitIn(repo, "checkout", "--quiet", "--detach", "main");
		};
		const line =
			"melian: --owed-from: the range has 2 merge bases, so the owed answer would keep every file owed; reading no store, and reviewing every file\n";

		it("runs a full review and reads no store", async () => {
			crissCross();
			const owedBy = vi.spyOn(RecordSource, "owedBy");
			const read = vi.spyOn(OwedAnswer, "read");
			expect(await main(["review", "main...feature", "--owed-from", `dir:${join(outside, "no-store")}`], io)).toBe(
				2,
			);
			expect(errors()).toContain(line);
			expect(owedBy).not.toHaveBeenCalled();
			expect(read).not.toHaveBeenCalled();
			expect(started.reviews).toBe(1);
			expect(started.owed).toEqual([undefined]);
		});

		it("checks a named plan against this revision, then reviews in full without reading the store", async () => {
			crissCross();
			const owed = join(repo, "owed");
			mkdirSync(owed);
			const plan = await planned(owed);
			const read = vi.spyOn(OwedAnswer, "read");
			expect(await reviewWith(owed, plan)).toBe(2);
			expect(errors()).toContain(line);
			expect(read).not.toHaveBeenCalled();
			expect(started.owed).toEqual([undefined]);
		});

		it("compares a plan's merge bases as a set, whatever order git lists them in", async () => {
			crissCross();
			const owed = join(repo, "owed");
			mkdirSync(owed);
			const plan = await planned(owed);
			const changeset = await Changeset.resolve(repo, "main...feature");
			const bases = await changeset.mergeBases();
			const source = { kind: "revision", commit: changeset.revision.base } as const;
			for (const order of [[...bases].sort(), [...bases].sort().reverse()])
				expect((await OwedAnswer.checkPlan({ changeset, source, plan }, order)).plan.mergeBases).toEqual(
					[...bases].sort(),
				);
		});

		it("refuses a plan made for another revision, before any check", async () => {
			const owed = join(repo, "owed");
			mkdirSync(owed);
			const plan = await planned(owed);
			crissCross();
			expect(await reviewWith(owed, plan)).toBe(2);
			expect(errors()).toContain("the plan names another base than this review");
			expect(errors()).not.toContain(line);
			expect({ checks: started.checks, reviews: started.reviews }).toEqual({ checks: 0, reviews: 0 });
		});

		it("refuses a named plan that is missing, before any check", async () => {
			crissCross();
			const owed = join(repo, "owed");
			mkdirSync(owed);
			expect(await reviewWith(owed, { path: join(outside, "no-plan.json"), sha256: "0".repeat(64) })).toBe(2);
			expect(errors()).toContain("no-plan.json");
			expect(errors()).not.toContain(line);
			expect({ checks: started.checks, reviews: started.reviews }).toEqual({ checks: 0, reviews: 0 });
		});
	});

	it("decides a review without --owed-from, handing it no answer", async () => {
		started.decide = true;
		// The fake model is not the committed route's, so the review decides "not reviewed", with its summary.
		expect(await main(["review", "main...feature"], io)).toBe(2);
		expect(errors()).not.toContain("--owed-from");
		expect(errors()).toContain("melian: Slowest stages:");
		expect(io.stdout).toHaveBeenCalled();
		expect(started.owed).toEqual([undefined]);
	});

	it("closes each directory store it opens", async () => {
		const owed = join(repo, "owed");
		await stage(owed, []);
		gitIn(repo, "checkout", "--quiet", "--detach", "main");
		const open = vi.spyOn(DirectoryRecordStore, "open");
		const close = vi.spyOn(DirectoryRecordStore.prototype, "close");
		expect(await main(["review", "main...feature", "--owed-from", `dir:${owed}`], io)).toBe(2);
		expect(open).toHaveBeenCalled();
		expect(close).toHaveBeenCalledTimes(open.mock.calls.length);
	});

	it("refuses, before any check, a finding whose sighting fell and stays open", async () => {
		const owed = join(repo, "owed");
		await stage(owed, ["a.ts"], "a", "careful", ["a.ts"]);
		gitIn(repo, "checkout", "--quiet", "--detach", "main");
		const read = vi.spyOn(OwedAnswer, "read");
		expect(await main(["review", "main...feature", "--owed-from", `dir:${owed}`], io)).toBe(2);
		const answer = (await read.mock.results[0]!.value) as OwedAnswer;
		expect(answer.answer.findings.map(({ standing, open }) => [standing, open.length])).toEqual([[false, 1]]);
		expect(errors()).toContain("the record store holds 1 finding that stands or stays open, which");
		expect({ checks: started.checks, reviews: started.reviews }).toEqual({ checks: 0, reviews: 0 });
	});

	// The reader's answer for one finding with every row covered, so only the finding can refuse the review.
	it.each([
		["stands with every sighting closed", true, 0, 0],
		["fell with a sighting open, as when its lens left the policy", false, 1, 0],
		["fell with every sighting closed", false, 0, 1],
	])("counts a finding that %s", async (_, standing, open, reviews) => {
		const owed = join(repo, "owed");
		await stage(owed, []);
		gitIn(repo, "checkout", "--quiet", "--detach", "main");
		const read = CoverageReader.prototype.read;
		vi.spyOn(CoverageReader.prototype, "read").mockImplementation(function (this: CoverageReader, ...args) {
			const answer = read.apply(this, args);
			expect(answer.rows.some(({ owed }) => owed)).toBe(false);
			const sighting = { record: "a".repeat(64), finding: "b".repeat(64) };
			return new CoverageAnswer({
				...answer,
				findings: [
					{
						id: "0123456789abcdef",
						standing,
						sightings: [sighting],
						verified: [],
						refuted: [],
						dismissed: [],
						open: open > 0 ? [sighting] : [],
						advice: [],
						candidate: false,
					},
				],
			});
		});
		expect(await main(["review", "main...feature", "--owed-from", `dir:${owed}`], io)).toBe(2);
		expect(started.reviews).toBe(reviews);
	});

	it("lets an error reading the plan that is not a refusal escape as itself", async () => {
		const changeset = await Changeset.resolve(repo, "main...feature");
		const path = join(outside, "plan.json");
		writeFileSync(path, "{}");
		vi.spyOn(PlanBytes, "parse").mockImplementation(() => {
			throw new TypeError("not a refusal");
		});
		await expect(
			OwedAnswer.checkPlan(
				{
					changeset,
					source: { kind: "revision", commit: changeset.revision.base },
					plan: { path, sha256: PlanBytes.hash("{}") },
				},
				await changeset.mergeBases(),
			),
		).rejects.toThrow(TypeError);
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

// The plan `melian coverage` writes for the store at `owed`, from a checkout whose head is not the range's, so the
// review reads its policy from the base.
async function planned(owed: string) {
	gitIn(repo, "checkout", "--quiet", "--detach", "main");
	const path = join(outside, "plan.json");
	expect(await main(["coverage", "main...feature", "--records", `dir:${owed}`, "--plan", path], io)).toBe(0);
	io.stdout.mockClear();
	return { path, sha256: PlanBytes.hash(readFileSync(path)) };
}

type Editable<T> = { -readonly [K in keyof T]: Editable<T[K]> };
type EditablePlan = Editable<CoveragePlan>;

// A copy of the plan at `path` with `change` applied, written canonically beside it, and its hash.
function rewritten(path: string, change: (plan: EditablePlan) => void, text?: (canonical: string) => string) {
	const plan = JSON.parse(readFileSync(path, "utf8"));
	change(plan);
	const bytes = (text ?? ((canonical) => canonical))(canonicalJson(plan));
	const copy = join(outside, `plan-${Math.random().toString(16).slice(2)}.json`);
	writeFileSync(copy, bytes);
	return { path: copy, sha256: PlanBytes.hash(bytes) };
}

const reviewWith = (owed: string, plan: { path: string; sha256: string }) =>
	main(
		["review", "main...feature", "--owed-from", `dir:${owed}`, "--plan", plan.path, "--expect-plan", plan.sha256],
		io,
	);

describe("melian review --owed-from git: on a resume", { timeout: 60_000 }, () => {
	let remote: Remote;
	// The commit on melian/state that holds a run covering both files, and the one after it that removed them.
	let covering: string;

	beforeEach(async () => {
		remote = await Remote.create();
		const staged = join(outside, "staged");
		await stage(staged, []);
		const reader = await DirectoryRecordStore.open(staged, reviewPayloads);
		const changeset = await Changeset.resolve(repo, "main...feature");
		const records = await reader.list(changeset.id);
		await reader.close();
		const writer = await GitRecordStore.open({
			directory: join(outside, "writer"),
			remote: remote.url,
			payloads: reviewPayloads,
		});
		await writer.add(records);
		await writer.close();
		covering = remote.tip()!;
		remote.plant(Object.fromEntries(remote.files().map((path) => [path, null])));
		gitIn(repo, "remote", "add", "state", remote.url);
		// A range reads a dir: store alone, so the store a pull request would name is handed over here.
		vi.spyOn(RecordSource, "owedBy").mockImplementation((_text, _review, root, cwd) =>
			RecordSource.resolve("git:state", root, cwd),
		);
		gitIn(repo, "checkout", "--quiet", "--detach", "main");
	});

	afterEach(async () => {
		await remote.close();
	});

	// The answer each review that read a store acted on; a review without --owed-from reads none.
	const owes = () =>
		(started.owed as ({ rows: { owed: boolean }[] } | undefined)[])
			.filter((owed) => owed !== undefined)
			.map(({ rows }) => rows.map(({ owed }) => owed));
	const review = () => main(["review", "main...feature", "--owed-from", "git:state"], io);
	// Another round lands the covering run's records again, on top of the branch's tip.
	const landCovering = (count?: number) => {
		const paths = remote
			.git(["ls-tree", "-r", "--name-only", "--full-tree", covering])
			.split("\n")
			.filter(Boolean)
			.slice(0, count);
		remote.plant(
			Object.fromEntries(
				paths.map((path) => [
					path,
					{ bytes: execFileSync("git", ["-C", remote.path, "cat-file", "blob", `${covering}:${path}`]) },
				]),
			),
		);
	};

	// A writer disposes the changeset's records on the branch's tip, as `melian records dispose` does.
	const dispose = async () => {
		const changeset = await Changeset.resolve(repo, "main...feature");
		const writer = await GitRecordStore.open({
			directory: join(outside, `disposer-${Math.random().toString(16).slice(2)}`),
			remote: remote.url,
			payloads: reviewPayloads,
		});
		try {
			await writer.dispose(changeset.id);
		} finally {
			await writer.close();
		}
	};

	it("reads the branch's tip on a resume once the changeset was disposed after the commit kept", async () => {
		remote.git(["update-ref", "refs/heads/melian/state", covering]);
		await review();
		await dispose();
		await review();

		expect(owes()).toEqual([
			[false, false],
			[true, true],
		]);
	});

	// The commit each review that read a store named as its answer's basis.
	const bases = () =>
		(started.owed as ({ basis: { store: { git?: string } } | null } | undefined)[])
			.filter((owed) => owed !== undefined)
			.map(({ basis }) => basis?.store.git);

	it("reads the store at the commit the first attempt read, though the branch moved since", async () => {
		remote.git(["update-ref", "refs/heads/melian/state", covering]);
		await review();
		// A later commit holding the same records of the changeset, as another changeset's write leaves it.
		const later = remote.plant({});
		await review();

		expect(later).not.toBe(covering);
		expect(owes()).toEqual([
			[false, false],
			[false, false],
		]);
		expect(bases()).toEqual([covering, covering]);
	});

	it("reads the branch's tip on a resume once a record of the changeset landed after the commit kept", async () => {
		await review();
		landCovering();
		await review();

		expect(owes()).toEqual([
			[true, true],
			[false, false],
		]);
	});

	// The later commit holds the same records of the changeset, so a kept commit would still be read there, and only the
	// basis says which commit was.
	it("reads the branch's tip again once a review decided", async () => {
		remote.git(["update-ref", "refs/heads/melian/state", covering]);
		started.decide = true;
		await review();
		started.decide = false;
		const later = remote.plant({});
		await review();

		expect(bases()).toEqual([covering, later]);
	});

	it.each([
		["with", ["--owed-from", "git:state"]],
		["without", []],
	])("reads the branch's tip again once a review %s --owed-from decided and then failed", async (_, flags) => {
		remote.git(["update-ref", "refs/heads/melian/state", covering]);
		await review();
		started.decide = "throwing";
		await main(["review", "main...feature", ...flags], io);
		started.decide = false;
		const later = remote.plant({});
		await review();

		// A review without the answer fails as its lens did not finish, a ReviewError with a verdict of its own.
		expect(errors()).toMatch(/melian: (the review failed after its verdict|lenses did not finish)/);
		expect(bases().at(-1)).toBe(later);
	});

	it("reads the branch's tip again once a review without --owed-from decided", async () => {
		remote.git(["update-ref", "refs/heads/melian/state", covering]);
		await review();
		started.decide = true;
		await main(["review", "main...feature"], io);
		started.decide = false;
		const later = remote.plant({});
		await review();

		expect(bases()).toEqual([covering, later]);
	});

	it("reads the tip on a first attempt", async () => {
		await review();

		expect(owes()).toEqual([[true, true]]);
	});

	it("names the commit it read and the policy commit as the round's basis", async () => {
		const tip = remote.tip()!;
		await review();

		const { base } = (await Changeset.resolve(repo, "main...feature")).revision;
		expect((started.owed as { basis: unknown }[]).map(({ basis }) => basis)).toEqual([
			{ policy: base, store: { git: tip } },
		]);
	});

	it("names no basis when melian/state has no branch, so the round is a full one", async () => {
		remote.git(["update-ref", "-d", "refs/heads/melian/state"]);
		await review();

		expect(owes()).toEqual([[true, true]]);
		expect((started.owed as { basis: unknown }[]).map(({ basis }) => basis)).toEqual([null]);
	});

	it("times reading the store as the review's owed step", async () => {
		started.decide = true;
		expect(await main(["review", "main...feature", "--owed-from", "git:state", "--json"], io)).toBe(2);
		const output = JSON.parse(io.stdout.mock.calls.map(([text]) => text).join("")) as {
			telemetry: { prepare: { spans: { name: string; parent?: string }[] } };
		};
		const names = output.telemetry.prepare.spans.filter((span) => span.parent === undefined).map(({ name }) => name);
		expect(names.slice(0, 4)).toEqual(["startup", "resolve", "owed", "lenses.load"]);
	});

	it("closes the store it read and the storage it read the kept commit from", async () => {
		const close = vi.spyOn(GitRecordStore.prototype, "close");
		await review();

		expect(close).toHaveBeenCalled();
		expect(storages.opened).toBeGreaterThan(0);
		expect(storages.closed).toBe(storages.opened);
	});

	it("reads the branch's tip on a resume after a first attempt found no branch", async () => {
		const tip = remote.tip()!;
		remote.git(["update-ref", "-d", "refs/heads/melian/state"]);
		await review();
		remote.git(["update-ref", "refs/heads/melian/state", covering]);
		await review();
		remote.git(["update-ref", "refs/heads/melian/state", tip]);

		expect(owes()).toEqual([
			[true, true],
			[false, false],
		]);
	});

	it.each([
		["deleted", () => remote.git(["update-ref", "-d", "refs/heads/melian/state"])],
		[
			"recreated with another history",
			() => {
				remote.git(["update-ref", "-d", "refs/heads/melian/state"]);
				remote.plant({});
			},
		],
	])("reads the branch's tip on a resume once the branch the kept commit was on is %s", async (_, change) => {
		remote.git(["update-ref", "refs/heads/melian/state", covering]);
		await review();
		change();
		await review();

		expect(owes()).toEqual([
			[false, false],
			[true, true],
		]);
		expect(errors()).not.toContain("offBranch");
	});

	it("lets a failure to reach the store at the kept commit escape, and never reads the tip in its place", async () => {
		remote.git(["update-ref", "refs/heads/melian/state", covering]);
		await review();
		vi.spyOn(GitRecordStore.prototype, "readAtAndTip").mockRejectedValue(new RecordError("unreachable", "gone"));
		const tip = vi.spyOn(GitRecordStore.prototype, "read");
		started.checks = 0;
		expect(await review()).toBe(2);

		expect(errors()).toContain("melian/state could not be read from state (unreachable)");
		expect(tip).not.toHaveBeenCalled();
		expect(started.checks).toBe(0);
	});

	describe("with a plan", () => {
		// The store a pull request names, by its GitHub repository, though the fixture's remote is a local path.
		beforeEach(() => {
			const resolve = RecordSource.resolve.bind(RecordSource);
			vi.spyOn(RecordSource, "resolve").mockImplementation(async (text, root, cwd) => {
				const store = await resolve(text, root, cwd);
				if (store.kind === "git") Object.defineProperty(store, "name", { value: "github:melian-agent/example" });
				return store;
			});
		});

		async function plannedFromState() {
			const path = join(outside, `plan-${Math.random().toString(16).slice(2)}.json`);
			expect(await main(["coverage", "main...feature", "--records", "git:state", "--plan", path], io)).toBe(0);
			io.stdout.mockClear();
			return { path, sha256: PlanBytes.hash(readFileSync(path)) };
		}
		const reviewPlanned = (plan: { path: string; sha256: string }) =>
			main(
				["review", "main...feature", "--owed-from", "git:state", "--plan", plan.path, "--expect-plan", plan.sha256],
				io,
			);

		it("reads the store at the plan's commit, and keeps it for no later review", async () => {
			remote.git(["update-ref", "refs/heads/melian/state", covering]);
			const plan = await plannedFromState();
			const later = remote.plant({});
			await reviewPlanned(plan);
			await review();

			expect(errors()).not.toContain("the plan");
			expect(owes()).toEqual([
				[false, false],
				[false, false],
			]);
			expect(bases()).toEqual([covering, later]);
		});

		it.each([
			[1, "1 record"],
			[2, "2 records"],
		])(
			"refuses a plan, before any check, once %i record of the changeset landed after the plan's commit",
			async (count, landed) => {
				const plan = await plannedFromState();
				landCovering(count);
				expect(await reviewPlanned(plan)).toBe(2);
				expect(errors()).toMatch(
					new RegExp(
						`the plan is stale: ${landed} of the changeset landed on melian/state after [0-9a-f]{40}, the plan's commit`,
					),
				);
				expect({ checks: started.checks, reviews: started.reviews }).toEqual({ checks: 0, reviews: 0 });
			},
		);

		it("refuses a plan, before any check, once the changeset was disposed after the plan's commit", async () => {
			remote.git(["update-ref", "refs/heads/melian/state", covering]);
			const plan = await plannedFromState();
			await dispose();
			expect(await reviewPlanned(plan)).toBe(2);
			expect(errors()).toMatch(
				/the plan is stale: 2 records of the changeset left melian\/state after [0-9a-f]{40}, the plan's commit/,
			);
			expect({ checks: started.checks, reviews: started.reviews }).toEqual({ checks: 0, reviews: 0 });
		});

		it("refuses a stale plan though the branch moves back to the plan's commit after the fetch that read it", async () => {
			const plan = await plannedFromState();
			const planned = remote.tip()!;
			landCovering();
			const fetch = RecordRepository.prototype.fetch;
			vi.spyOn(RecordRepository.prototype, "fetch").mockImplementation(async function (
				this: RecordRepository,
				...args
			) {
				const tip = await fetch.apply(this, args);
				remote.git(["update-ref", "refs/heads/melian/state", planned]);
				return tip;
			});
			expect(await reviewPlanned(plan)).toBe(2);
			expect(errors()).toMatch(
				/the plan is stale: 2 records of the changeset landed on melian\/state after [0-9a-f]{40}/,
			);
			expect({ checks: started.checks, reviews: started.reviews }).toEqual({ checks: 0, reviews: 0 });
		});

		it("reads a plan made at the tip, which holds every record the plan's commit holds", async () => {
			remote.git(["update-ref", "refs/heads/melian/state", covering]);
			const plan = await plannedFromState();
			expect(await reviewPlanned(plan)).toBe(2);

			expect(errors()).not.toContain("the plan");
			expect(owes()).toEqual([[false, false]]);
		});

		it("lets a failure to read the plan's commit escape as itself, never as a stale plan", async () => {
			const plan = await plannedFromState();
			remote.git(["update-ref", "-d", "refs/heads/melian/state"]);
			expect(await reviewPlanned(plan)).toBe(2);

			expect(errors()).toContain("melian/state could not be read from state (offBranch)");
			expect(errors()).not.toContain("stale");
		});

		it("reads a plan made when the store had no branch", async () => {
			remote.git(["update-ref", "-d", "refs/heads/melian/state"]);
			const plan = await plannedFromState();
			await reviewPlanned(plan);

			expect(errors()).not.toContain("the plan");
			expect(owes()).toEqual([[true, true]]);
		});
	});
});

describe("melian review --plan", { timeout: 60_000 }, () => {
	let owed: string;
	beforeEach(async () => {
		owed = join(repo, "owed");
		await stage(owed, []);
	});

	it("goes on to the review once the plan coverage wrote rebuilds from the store", async () => {
		const plan = await planned(owed);
		expect(await reviewWith(owed, plan)).toBe(2);
		expect(errors()).not.toContain("plan");
		expect(started.reviews).toBe(1);
	});

	it("refuses bytes one byte away from the hash it was given, before any check", async () => {
		const plan = await planned(owed);
		writeFileSync(plan.path, `${readFileSync(plan.path, "utf8")} `, { flag: "w" });
		expect(await reviewWith(owed, plan)).toBe(2);
		expect(errors()).toContain(
			`hashes to ${PlanBytes.hash(readFileSync(plan.path))}, not to --expect-plan ${plan.sha256}`,
		);
		expect(started.checks).toBe(0);
	});

	it("refuses a plan that is a FIFO with no writer, without waiting on it", async () => {
		gitIn(repo, "checkout", "--quiet", "--detach", "main");
		const path = join(outside, "plan.fifo");
		execFileSync("mkfifo", [path]);
		// A read that waits on a writer meets one here, so it ends and the test fails instead of hanging.
		let waited = false;
		const writer = setTimeout(() => {
			try {
				closeSync(openSync(path, constants.O_WRONLY | constants.O_NONBLOCK));
				waited = true;
			} catch {}
		}, 5_000);
		try {
			expect(await reviewWith(owed, { path, sha256: "a".repeat(64) })).toBe(2);
			expect(waited).toBe(false);
			expect(errors()).toContain(`the plan at ${path} is not a regular file`);
			expect(started.checks).toBe(0);
		} finally {
			clearTimeout(writer);
		}
	});

	it("refuses a plan that links to a device", async () => {
		gitIn(repo, "checkout", "--quiet", "--detach", "main");
		const path = join(outside, "plan-device.json");
		symlinkSync("/dev/null", path);
		try {
			expect(await reviewWith(owed, { path, sha256: "a".repeat(64) })).toBe(2);
			expect(errors()).toContain(`the plan at ${path} is not a regular file`);
		} finally {
			unlinkSync(path);
		}
	});

	it("reads a plan through a link to a regular file", async () => {
		const plan = await planned(owed);
		const path = join(outside, "plan-link.json");
		symlinkSync(plan.path, path);
		try {
			expect(await reviewWith(owed, { path, sha256: plan.sha256 })).toBe(2);
			expect(errors()).not.toContain("plan");
			expect(started.reviews).toBe(1);
		} finally {
			unlinkSync(path);
		}
	});

	it.each([
		[planByteLimit, "hashes to"],
		[planByteLimit + 1, `is larger than ${planByteLimit} bytes`],
	])("reads a plan of %i bytes only as far as its cap", async (size, said) => {
		gitIn(repo, "checkout", "--quiet", "--detach", "main");
		const path = join(outside, "plan-large.json");
		writeFileSync(path, Buffer.alloc(size, 0x20));
		try {
			expect(await reviewWith(owed, { path, sha256: "a".repeat(64) })).toBe(2);
			expect(errors()).toContain(said);
			expect(started.checks).toBe(0);
		} finally {
			unlinkSync(path);
		}
	});

	it("refuses bytes that are not canonical, though they hash to what it was given", async () => {
		const plan = await planned(owed);
		const spaced = rewritten(
			plan.path,
			() => {},
			(canonical) => `${canonical}\n`,
		);
		expect(await reviewWith(owed, spaced)).toBe(2);
		expect(errors()).toContain("is refused: the plan is not canonical JSON");
		expect(started.checks).toBe(0);
	});

	it("refuses a plan with a field its version does not hold", async () => {
		const plan = await planned(owed);
		expect(
			await reviewWith(
				owed,
				rewritten(plan.path, (value) => Object.assign(value, { extra: true })),
			),
		).toBe(2);
		expect(errors()).toContain("does not fit version 3 of its schema");
	});

	it.each([
		["changeset", (plan: EditablePlan) => Object.assign(plan, { changeset: "range-0000000000000000" })],
		["base", (plan: EditablePlan) => Object.assign(plan, { base: plan.head })],
		["head", (plan: EditablePlan) => Object.assign(plan, { head: plan.base })],
		[
			"set of merge bases",
			(plan: EditablePlan) => Object.assign(plan, { mergeBases: [plan.base, plan.head].sort() }),
		],
		["policy commit", (plan: EditablePlan) => Object.assign(plan.policy, { commit: plan.head })],
		["tier", (plan: EditablePlan) => Object.assign(plan.policy, { tier: "fast" })],
		["floor", (plan: EditablePlan) => Object.assign(plan.policy, { floor: "quick" })],
	])("refuses a plan that names another %s than the review resolves", async (field, change) => {
		const plan = await planned(owed);
		expect(await reviewWith(owed, rewritten(plan.path, change))).toBe(2);
		expect(errors()).toContain(`the plan names another ${field} than this review`);
		expect(started.checks).toBe(0);
	});

	it("refuses any plan for a range whose head is checked out, since its lens records come from the working tree", async () => {
		const plan = await planned(owed);
		gitIn(repo, "checkout", "--quiet", "feature");
		expect(await reviewWith(owed, plan)).toBe(2);
		expect(errors()).toContain("this range's head is checked out, so its lens records would be written");
	});

	it("refuses another store than the plan's, though it holds the same records", async () => {
		const plan = await planned(owed);
		const copy = join(repo, "copy");
		cpSync(owed, copy, { recursive: true });
		expect(await reviewWith(copy, plan)).toBe(2);
		expect(errors()).toContain(`the plan names the store dir:${owed}, not dir:${copy}`);
	});

	it("refuses a store that lacks a record the plan read", async () => {
		const plan = await planned(owed);
		const [file] = readdirSync(owed, { recursive: true, withFileTypes: true }).filter(
			(entry) => entry.isFile() && entry.name.endsWith(".json"),
		);
		unlinkSync(join(file!.parentPath, file!.name));
		expect(await reviewWith(owed, plan)).toBe(2);
		expect(errors()).toContain("the store lacks 1 of the records the plan read");
	});

	it("refuses a store holding a record the plan did not read", async () => {
		const plan = await planned(owed);
		await stage(owed, [], "b");
		expect(await reviewWith(owed, plan)).toBe(2);
		expect(errors()).toContain(
			"the store holds 2 records the plan did not read, so it is not the store the plan was computed from",
		);
	});

	it("refuses a plan with one row flipped to covered and its hash recomputed", async () => {
		const plan = await planned(owed);
		const flipped = rewritten(plan.path, (value) => {
			const row = value.rows.find((each) => each.owed) ?? value.rows[0];
			Object.assign(
				row,
				row.owed ? { owed: false, reasons: [], records: {} } : { owed: true, reasons: ["noRecord"] },
			);
		});
		expect(await reviewWith(owed, flipped)).toBe(2);
		expect(errors()).toContain("the plan does not rebuild from the store");
		expect(started.checks).toBe(0);
	});

	it("refuses a plan with a standing finding deleted and its hash recomputed", async () => {
		await stage(owed, ["a.ts"], "c");
		const plan = await planned(owed);
		const deleted = rewritten(plan.path, (value) => {
			expect(value.findings).toHaveLength(1);
			value.findings = [];
			value.candidates = [];
		});
		expect(await reviewWith(owed, deleted)).toBe(2);
		expect(errors()).toContain("the plan does not rebuild from the store");
	});

	// Changeset.resolve refuses unrelated histories, so only history lost after the range resolved, such as a fetch that
	// moved the base, reaches this refusal.
	it("refuses, before it reads the plan, a head that shares no history with its base", async () => {
		const changeset = await Changeset.resolve(repo, "main...feature");
		vi.spyOn(changeset, "mergeBases").mockResolvedValue([]);
		const missing = join(outside, "missing.json");
		await expect(
			OwedAnswer.forReview({
				changeset,
				source: { kind: "revision", commit: changeset.revision.base },
				store: undefined as never,
				env: {},
				plan: { path: missing, sha256: "0".repeat(64) },
			}),
		).rejects.toThrow("the head shares no history with its base");
	});
});
