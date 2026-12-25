import { mkdtempSync, realpathSync, rmSync } from "node:fs";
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

async function read(options: { policy?: boolean; tier?: string; settings?: Partial<MelianConfig> } = {}) {
	const changeset = await Changeset.resolve(repo, "main...feature");
	const policy = { kind: "revision", commit: changeset.revision.base } as const;
	return ChangeLenses.read({
		changeset,
		lenses: await Lens.load(repo, policy, changeset.revision.paths()),
		config: { ...config, ...options.settings },
		tier: options.tier ?? "full",
		...(options.policy === false ? {} : { policy }),
		floor: "quick",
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
