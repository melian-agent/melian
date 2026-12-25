import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Changeset, defaultConfig, Lens, type MelianConfig } from "@melian-agent/core";
import { ChangeLenses, triageFloor } from "@melian-agent/pipeline";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { gitIn, isolatedGitEnv, writeFiles } from "./fixtures/repo.ts";

const skipFloor = "lenses:\n  correctness:\n    level: { floor: skip }\n";
const config: MelianConfig = {
	...defaultConfig,
	tiers: { ...defaultConfig.tiers, full: ["guardrails", "lens.correctness", "lens.contracts"] },
	lenses: { contracts: { paths: ["docs/**"] } },
};

let repo: string;

beforeEach(() => {
	for (const [key, value] of Object.entries(isolatedGitEnv)) vi.stubEnv(key, value);
	repo = realpathSync(mkdtempSync(join(tmpdir(), "melian-change-lenses-")));
	gitIn(repo, "init", "--quiet", "--initial-branch=main");
	writeFiles(repo, { "src/old/melian.yaml": skipFloor, "src/old/user.ts": "export const user = 1;\n" });
	gitIn(repo, "add", "--all");
	gitIn(repo, "commit", "--quiet", "-m", "base");
	gitIn(repo, "checkout", "--quiet", "-b", "feature");
	gitIn(repo, "mv", "src/old/user.ts", "src/user.ts");
	gitIn(repo, "commit", "--quiet", "-m", "head");
});

afterEach(() => {
	vi.unstubAllEnvs();
	rmSync(repo, { recursive: true, force: true });
});

async function read(
	options: {
		policy?: boolean;
		tier?: string;
		settings?: Partial<MelianConfig>;
		owed?: readonly { key: string; lens: string; version: string; owed: boolean }[];
	} = {},
) {
	const changeset = await Changeset.resolve(repo, "main...feature");
	const policy = { kind: "revision", commit: changeset.revision.base } as const;
	return ChangeLenses.read({
		changeset,
		lenses: await Lens.load(repo, policy, changeset.revision.paths()),
		config: { ...config, ...options.settings },
		tier: options.tier ?? "full",
		...(options.policy === false ? {} : { policy }),
		floor: "quick",
		...(options.owed === undefined ? {} : { owed: options.owed }),
	});
}

describe("ChangeLenses", () => {
	it("gives TierAccount every loaded lens and each selected one's covered paths and band", async () => {
		const lenses = await read();

		expect(lenses.tierLenses()).toEqual({
			loaded: lenses.loaded.map((lens) => lens.name),
			selected: [
				{
					name: "correctness",
					covers: ["src/old/user.ts", "src/user.ts"],
					band: expect.objectContaining({ floor: "quick" }),
				},
			],
		});
		expect(lenses.loaded.map((lens) => lens.name)).toContain("contracts");
	});

	it("selects only the tier's lenses", async () => {
		const lenses = await read({ settings: { tiers: { ...config.tiers, quick: ["guardrails"] } }, tier: "quick" });

		expect(lenses.tierLenses().selected).toEqual([]);
	});

	it("reads each band from the configuration it is handed when no policy names the files", async () => {
		const lenses = await read({
			policy: false,
			settings: { lenses: { ...config.lenses, correctness: { level: { floor: "skip" } } } },
		});

		expect(lenses.tierLenses().selected.map(({ band }) => band.floor)).toEqual(["skip"]);
	});

	it("covers only the changed files a lens's paths hold", async () => {
		writeFiles(repo, { "docs/a.md": "a\n" });
		gitIn(repo, "add", "--all");
		gitIn(repo, "commit", "--quiet", "-m", "docs");

		const covers = Object.fromEntries((await read()).tierLenses().selected.map(({ name, covers }) => [name, covers]));

		expect(covers).toEqual({
			correctness: ["docs/a.md", "src/old/user.ts", "src/user.ts"],
			contracts: ["docs/a.md"],
		});
	});

	it("selects no lens whose name is the tail of a check that is not a lens", async () => {
		const lens = [
			"---",
			"name: rails",
			"description: Rails.",
			"tier: medium",
			"rules:",
			"  - id: rails",
			"    description: Rails.",
			"---",
			"Rails.",
			"",
		];
		writeFiles(repo, { ".melian/lenses/rails/LENS.md": lens.join("\n") });
		gitIn(repo, "add", "--all");
		gitIn(repo, "commit", "--quiet", "-m", "lens");
		const changeset = await Changeset.resolve(repo, "main...feature");
		const loaded = await Lens.load(
			repo,
			{ kind: "revision", commit: changeset.revision.head },
			changeset.revision.paths(),
		);
		expect(loaded.map((each) => each.name)).toContain("rails");

		const lenses = await ChangeLenses.read({ changeset, lenses: loaded, config, tier: "full", floor: "quick" });

		expect(lenses.tierLenses().selected.map(({ name }) => name)).toEqual(["correctness"]);
	});

	describe("with an owed answer", () => {
		beforeEach(() => {
			writeFiles(repo, { "docs/a.md": "a\n" });
			gitIn(repo, "add", "--all");
			gitIn(repo, "commit", "--quiet", "-m", "docs");
		});

		async function owing(rows: { key: string; lens: string; owed: boolean }[]) {
			const full = await read();
			const version = (name: string) => full.selected.find(({ lens }) => lens.name === name)!.lens.version;
			return read({ owed: rows.map((row) => ({ ...row, version: version(row.lens) })) });
		}
		const covers = (lenses: ChangeLenses) =>
			Object.fromEntries(lenses.covering.map(({ lens, covers }) => [lens.name, covers]));

		it("narrows each variant to the files the answer owes it, an old path by its head path", async () => {
			const lenses = await owing([
				{ key: "docs/a.md", lens: "correctness", owed: false },
				{ key: "src/user.ts", lens: "correctness", owed: true },
				{ key: "docs/a.md", lens: "contracts", owed: true },
			]);

			expect(covers(lenses)).toEqual({ correctness: ["src/old/user.ts", "src/user.ts"], contracts: ["docs/a.md"] });
			expect(lenses.covered()).toEqual([]);
		});

		it("keeps a file the answer holds no row for, as a pair whose floor is skip", async () => {
			const lenses = await owing([{ key: "src/user.ts", lens: "correctness", owed: false }]);

			expect(covers(lenses)).toEqual({ correctness: ["docs/a.md"], contracts: ["docs/a.md"] });
		});

		it("drops a variant the answer owes nothing and names its lens covered", async () => {
			const lenses = await owing([
				{ key: "docs/a.md", lens: "contracts", owed: false },
				{ key: "docs/a.md", lens: "correctness", owed: true },
			]);

			expect(covers(lenses)).toEqual({ correctness: ["docs/a.md", "src/old/user.ts", "src/user.ts"] });
			expect(lenses.covered()).toEqual(["contracts"]);
		});

		it("names each owed row no selected variant covers, a covered old path by its head path", async () => {
			const lenses = await read();
			const { version } = lenses.selected.find(({ lens }) => lens.name === "correctness")!.lens;
			const row = (key: string, owed = true, rowVersion = version) => ({
				key,
				lens: "correctness",
				version: rowVersion,
				owed,
			});

			expect(
				lenses.unselected([
					row("src/user.ts"),
					row("docs/a.md"),
					row("elsewhere.ts"),
					row("gone.ts", false),
					row("docs/a.md", true, "other"),
					{ ...row("src/user.ts"), lens: "unknown" },
				]),
			).toEqual([row("elsewhere.ts"), row("docs/a.md", true, "other"), { ...row("src/user.ts"), lens: "unknown" }]);
			expect(lenses.unselected([row("src/old/user.ts")])).toEqual([row("src/old/user.ts")]);
		});

		it("reads a row of another variant's version as no row", async () => {
			const lenses = await owing([{ key: "docs/a.md", lens: "contracts", owed: false }]);
			const stale = await read({ owed: [{ key: "docs/a.md", lens: "contracts", version: "other", owed: false }] });

			expect(lenses.covered()).toEqual(["contracts"]);
			expect(stale.covered()).toEqual([]);
		});

		describe("over a file a lens covers by its old path alone", () => {
			beforeEach(() => {
				gitIn(repo, "checkout", "--quiet", "main");
				writeFiles(repo, { "docs/b.md": "b\n" });
				gitIn(repo, "add", "--all");
				gitIn(repo, "commit", "--quiet", "-m", "base docs");
				gitIn(repo, "checkout", "--quiet", "feature");
				gitIn(repo, "merge", "--quiet", "--no-edit", "main");
				mkdirSync(join(repo, "notes"));
				gitIn(repo, "mv", "docs/b.md", "notes/b.md");
				gitIn(repo, "commit", "--quiet", "-m", "move");
			});

			it("runs the variant on the old path and the moved head path the answer owes", async () => {
				const lenses = await owing([
					{ key: "docs/a.md", lens: "contracts", owed: false },
					{ key: "notes/b.md", lens: "contracts", owed: true },
				]);

				expect(covers(lenses).contracts).toEqual(["docs/b.md", "notes/b.md"]);
			});

			// A rename's old path can never be another changed file's head path: without break detection, -B, which core's
			// diff flags leave out, git pairs only a deleted path as a rename's source.
			it("reads a new file at a moved file's old path as a change to that path, and no rename", async () => {
				writeFiles(repo, { "docs/b.md": "another b\n" });
				gitIn(repo, "add", "--all");
				gitIn(repo, "commit", "--quiet", "-m", "new b");
				const changeset = await Changeset.resolve(repo, "main...feature");

				expect(
					changeset.revision.files
						.filter(({ path }) => path.endsWith("b.md"))
						.map(({ path, oldPath, status }) => ({ path, oldPath, status })),
				).toEqual([
					{ path: "docs/b.md", oldPath: undefined, status: "modified" },
					{ path: "notes/b.md", oldPath: undefined, status: "added" },
				]);
			});

			it("drops the moved head path the answer does not owe", async () => {
				const lenses = await owing([
					{ key: "docs/a.md", lens: "contracts", owed: false },
					{ key: "notes/b.md", lens: "contracts", owed: false },
				]);

				expect(covers(lenses).contracts).toBeUndefined();
				expect(lenses.covered()).toEqual(["contracts"]);
			});
		});

		it("holds a narrowed lens to the floor of a file the answer dropped", async () => {
			gitIn(repo, "checkout", "--quiet", "main");
			writeFiles(repo, { "strict/melian.yaml": "lenses:\n  correctness:\n    level: { floor: deep }\n" });
			gitIn(repo, "add", "--all");
			gitIn(repo, "commit", "--quiet", "-m", "strict");
			gitIn(repo, "checkout", "--quiet", "feature");
			gitIn(repo, "merge", "--quiet", "--no-edit", "main");
			const correctness = (lenses: ChangeLenses) =>
				lenses.band(lenses.covering.find(({ lens }) => lens.name === "correctness")!.lens).floor;
			// Without the strict file in the change, no kept file asks for more than a quick look.
			expect(correctness(await read())).toBe("quick");
			writeFiles(repo, { "strict/c.ts": "c\n" });
			gitIn(repo, "add", "--all");
			gitIn(repo, "commit", "--quiet", "-m", "c");

			const lenses = await owing([{ key: "strict/c.ts", lens: "correctness", owed: false }]);

			expect(covers(lenses).correctness).not.toContain("strict/c.ts");
			expect(correctness(lenses)).toBe("deep");
		});

		it("gives TierAccount and the digests every selected file, and keeps each band", async () => {
			const full = await owing([]);
			const lenses = await owing([
				{ key: "docs/a.md", lens: "contracts", owed: false },
				{ key: "docs/a.md", lens: "correctness", owed: false },
			]);

			expect(lenses.tierLenses()).toEqual(full.tierLenses());
			expect(lenses.selected).toEqual(full.covering);
			expect(covers(lenses)).toEqual({ correctness: ["src/old/user.ts", "src/user.ts"] });
		});
	});

	it("refuses the band of a lens it did not select", async () => {
		const lenses = await read();
		const contracts = lenses.loaded.find((lens) => lens.name === "contracts")!;

		expect(() => lenses.band(contracts)).toThrow(new RangeError("lens contracts is not selected for the change"));
	});
});

describe("triageFloor", () => {
	const revision = { kind: "revision", commit: "base" } as const;
	const worktree = { kind: "worktree" } as const;
	const calibrated = { calibrated: true };
	const uncalibrated = { calibrated: false };

	const cases = [
		["a range of the working tree, with nothing else said", {}, "quick"],
		["a range whose origin says so", { origin: { kind: "range" } }, "quick"],
		["a pull request", { origin: { kind: "pull-request" } }, "careful"],
		["a range whose policy is a revision", { policy: revision }, "careful"],
		["a range whose policy is the working tree", { origin: { kind: "range" }, policy: worktree }, "quick"],
		["a revision's policy under a calibrated decider", { policy: revision, decider: calibrated }, "quick"],
		["a revision's policy under an uncalibrated decider", { policy: revision, decider: uncalibrated }, "careful"],
		["a pull request under a calibrated decider", { origin: { kind: "pull-request" }, decider: calibrated }, "quick"],
		["a trusted head under an uncalibrated decider", { decider: uncalibrated }, "quick"],
	] as const;
	// One named test per case, so a mutant can be run against the case that decides it.
	for (const [name, options, floor] of cases) {
		it(`holds ${name} to ${floor}`, () => {
			expect(triageFloor(options)).toBe(floor);
		});
	}
});
