import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	Changeset,
	defaultConfig,
	Lens,
	LevelBand,
	type LevelBandSettings,
	loadConfig,
	type ModelRoute,
	Standards,
	StandardsReading,
} from "@melian-agent/core";
import { ChangeLenses, FilePolicies, lensesByPath, PolicyDigest, policyLensNames } from "@melian-agent/pipeline";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { gitIn, isolatedGitEnv, writeFiles } from "./fixtures/repo.ts";

const policy = (routes: string, full = "[lens.correctness, lens.twin]") =>
	[
		"tiers:",
		`  full: ${full}`,
		"models:",
		"  medium: { model: fake/medium }",
		"  heavy: { model: fake/heavy }",
		routes,
		"",
	].join("\n");

let repo: string;

beforeEach(() => {
	for (const [key, value] of Object.entries(isolatedGitEnv)) vi.stubEnv(key, value);
	repo = realpathSync(mkdtempSync(join(tmpdir(), "melian-policy-digest-")));
	gitIn(repo, "init", "--quiet", "--initial-branch=main");
});

afterEach(() => {
	vi.unstubAllEnvs();
	rmSync(repo, { recursive: true, force: true });
});

function commit(files: Record<string, string>): string {
	writeFiles(repo, files);
	gitIn(repo, "add", "--all");
	gitIn(repo, "commit", "--quiet", "--allow-empty", "-m", "commit");
	return gitIn(repo, "rev-parse", "HEAD");
}

// Two policy revisions that differ only in `routes`, with `files` in both.
async function twoPolicies(first: string, second: string, files: Record<string, string> = {}) {
	return twoRevisions({ ...files, "melian.yaml": policy(first) }, { "melian.yaml": policy(second) });
}

// A change to `a.ts`, and two policy revisions beside it: `first`, then `first` with `second` written over it.
async function twoRevisions(first: Record<string, string>, second: Record<string, string>) {
	const one = commit({ ...first, "a.ts": "a\n" });
	gitIn(repo, "checkout", "--quiet", "-b", "feature");
	commit({ "a.ts": "b\n" });
	gitIn(repo, "checkout", "--quiet", "-b", "other", one);
	const two = commit(second);
	return { changeset: await Changeset.resolve(repo, "main...feature"), revisions: [one, two] as const };
}

// The correctness lens, and a twin that shares its version under another name.
async function lenses(changeset: Changeset, commit = changeset.revision.base) {
	const source = { kind: "revision", commit } as const;
	const correctness = (await Lens.load(repo, source, ["a.ts"])).find(({ name }) => name === "correctness")!;
	return [correctness, Lens.from({ ...correctness.toJSON(), name: "twin" })];
}

async function policiesAt(
	changeset: Changeset,
	commit: string,
	loaded: readonly Lens[],
	unchanged?: ReadonlyMap<string, readonly Lens[]>,
	names?: ReadonlySet<string>,
) {
	const source = { kind: "revision", commit } as const;
	const { config } = await loadConfig(repo, source, ".");
	return FilePolicies.read({
		changeset,
		policy: source,
		lenses: await ChangeLenses.read({
			changeset,
			lenses: loaded,
			config,
			tier: "full",
			policy: source,
			floor: "quick",
		}),
		standards: await Standards.load(repo, source, ["a.ts", "melian.yaml"]),
		floor: "quick",
		config,
		...(unchanged === undefined ? {} : { unchanged }),
		...(names === undefined ? {} : { named: names }),
	});
}

describe("a lens the policy no longer has", () => {
	it("is one no folder of the policy commit defines, or its tier leaves out", async () => {
		const { changeset, revisions } = await twoPolicies("", "", {
			"lib/.melian/lenses/rails/LENS.md": "---\nname: rails\nextends: correctness\n---\n",
			"lib/.agents/lenses/ties/LENS.md": "---\nname: ties\nextends: correctness\n---\n",
		});
		const policy = { kind: "revision", commit: revisions[0] } as const;
		const names = await policyLensNames({
			repoRoot: repo,
			policy,
			config: { ...defaultConfig, tiers: { full: ["lens.rails", "lens.gone", "lens.correctness", "static.biome"] } },
			tier: "full",
		});
		expect([...names].sort()).toEqual(["correctness", "rails"]);
		const loaded = await lenses(changeset);
		const removed = async (known?: ReadonlySet<string>) => {
			const policies = await policiesAt(changeset, revisions[0], loaded, undefined, known);
			return ["rails", "ties", "gone", "correctness"].filter((name) => policies.removed(name));
		};
		expect(await removed(names)).toEqual(["ties", "gone"]);
		// A caller that read no names calls no lens removed.
		expect(await removed()).toEqual([]);
	});
});

describe("the lenses of a file outside the change", () => {
	// The policy commit gives lib/ a correctness of its own that reviews only lib/kept.ts, and tests/ no trust-boundary.
	const named = async (settings: string, tier = "full") => {
		const { revisions } = await twoPolicies(settings, "", {
			".melian/lenses/correctness/LENS.md": "---\nname: correctness\nextends: correctness\n---\n",
			".melian/lenses/rails/LENS.md":
				"---\nname: rails\ndescription: Reviews rails.\nrules: [{ id: bent, description: A bent rail. }]\nlevels: { careful: { tier: heavy } }\n---\nReview.\n",
			"lib/.melian/lenses/correctness/LENS.md":
				'---\nname: correctness\nextends: correctness\npaths: ["kept.ts"]\n---\n',
		});
		const policy = { kind: "revision", commit: revisions[0] } as const;
		const { config } = await loadConfig(repo, policy, ".");
		const paths = ["lib/kept.ts", "lib/left.ts", "src/b.ts"];
		return namesOf(
			await lensesByPath({
				repoRoot: repo,
				policy,
				config: {
					...config,
					tiers: { full: ["lens.correctness", "lens.trust-boundary"], light: ["guardrails", "lens.correctness"] },
				},
				tier,
				paths,
			}),
		);
	};
	const namesOf = (covering: ReadonlyMap<string, readonly Lens[]>) =>
		Object.fromEntries([...covering].map(([path, lenses]) => [path, lenses.map(({ name }) => name)]));

	it("are its own folder's, at the policy commit", async () => {
		expect(await named("")).toEqual({
			"lib/kept.ts": ["correctness", "trust-boundary"],
			"lib/left.ts": ["trust-boundary"],
			"src/b.ts": ["correctness", "trust-boundary"],
		});
	});

	it("are those the tier names, which a check such as guardrails is not", async () => {
		expect(await named("", "light")).toEqual({
			"lib/kept.ts": ["correctness"],
			"lib/left.ts": [],
			"src/b.ts": ["correctness"],
		});
	});

	it("leave out a lens configuration switches off or takes off the path", async () => {
		expect(
			await named('lenses:\n  correctness: { enabled: false }\n  trust-boundary: { paths: ["src/**"] }'),
		).toEqual({ "lib/kept.ts": [], "lib/left.ts": [], "src/b.ts": ["trust-boundary"] });
	});

	it("come from the policy's own commit, though its head and working tree lack the lens", async () => {
		const lens = "src/.melian/lenses/folder/LENS.md";
		writeFiles(repo, {
			"melian.yaml": policy("", "[lens.folder]"),
			[lens]: "---\nname: folder\nextends: correctness\ndescription: d\n---\nRead it.\n",
			"src/b.ts": "b\n",
			"lib/b.ts": "b\n",
		});
		gitIn(repo, "add", "--all");
		gitIn(repo, "commit", "--quiet", "-m", "policy");
		const commit = gitIn(repo, "rev-parse", "HEAD");
		gitIn(repo, "rm", "--quiet", lens);
		gitIn(repo, "commit", "--quiet", "-m", "head");
		const names = async (at: string) => {
			const source = { kind: "revision", commit: at } as const;
			const { config } = await loadConfig(repo, source, ".");
			const paths = ["src/b.ts", "lib/b.ts"];
			return namesOf(await lensesByPath({ repoRoot: repo, policy: source, config, tier: "full", paths }));
		};

		expect(await names(commit)).toEqual({ "src/b.ts": ["folder"], "lib/b.ts": [] });
		expect(await names(gitIn(repo, "rev-parse", "HEAD"))).toEqual({ "src/b.ts": [], "lib/b.ts": [] });
	});

	it("cannot be told, and stop the reader, when a lens in the file's own folder does not parse", async () => {
		const { revisions } = await twoPolicies("", "", {
			"src/.melian/lenses/correctness/LENS.md": "---\nname: [\n---\n",
		});
		const policy = { kind: "revision", commit: revisions[0] } as const;
		const { config } = await loadConfig(repo, policy, ".");
		const names = (path: string) => lensesByPath({ repoRoot: repo, policy, config, tier: "full", paths: [path] });

		await expect(names("src/b.ts")).rejects.toThrow("src/.melian/lenses/correctness/LENS.md");
		await expect(names("lib/b.ts")).resolves.toBeInstanceOf(Map);
	});

	it("are what the policy was read with, and none for a file it was not read for", async () => {
		const { changeset, revisions } = await twoPolicies("", "");
		const loaded = await lenses(changeset);
		const policies = await policiesAt(changeset, revisions[0], loaded, new Map([["src/b.ts", loaded.slice(0, 1)]]));
		expect(policies.unchanged("src/b.ts")).toEqual(loaded.slice(0, 1));
		expect(policies.unchanged("src/c.ts")).toEqual([]);
	});
});

describe("a file's policy digest", () => {
	it("moves for the lens whose own route changed, and for no other lens", async () => {
		const { changeset, revisions } = await twoPolicies(
			"lenses:\n  twin:\n    route: { model: fake/medium }",
			"lenses:\n  twin:\n    route: { model: fake/heavy }",
		);
		const loaded = await lenses(changeset);
		const [before, after] = await Promise.all(revisions.map((each) => policiesAt(changeset, each, loaded)));
		const digest = (policies: FilePolicies, lens: Lens) => policies.digest("a.ts", lens)?.value;
		const [correctness, twin] = loaded as [Lens, Lens];

		expect(twin.version).toBe(correctness.version);
		expect(digest(after, correctness)).toBe(digest(before, correctness));
		expect(digest(after, twin)).not.toBe(digest(before, twin));
	});

	it("keeps each lens's digest apart when two lenses share a version under different names", async () => {
		const { changeset, revisions } = await twoPolicies(
			"lenses:\n  correctness:\n    route: { model: fake/medium }",
			"lenses:\n  correctness:\n    route: { model: fake/heavy }",
		);
		const loaded = await lenses(changeset);
		const [before, after] = await Promise.all(revisions.map((each) => policiesAt(changeset, each, loaded)));
		const [correctness, twin] = loaded as [Lens, Lens];

		expect(after.digest("a.ts", twin)?.value).toBe(before.digest("a.ts", twin)?.value);
		expect(after.digest("a.ts", correctness)?.value).not.toBe(before.digest("a.ts", correctness)?.value);
		expect(before.digest("a.ts", correctness)?.value).not.toBe(before.digest("a.ts", twin)?.value);
	});

	it("moves when only a probing level's prober tier changes its model", async () => {
		const { changeset, revisions } = await twoPolicies(
			"  light: { model: fake/light }",
			"  light: { model: fake/other }",
			{
				".melian/lenses/correctness/LENS.md":
					"---\nname: correctness\nextends: correctness\nlevels: { careful: { probe: { prober: light } } }\n---\n",
			},
		);
		const loaded = await lenses(changeset);
		const [before, after] = await Promise.all(revisions.map((each) => policiesAt(changeset, each, loaded)));
		const [correctness] = loaded as [Lens, Lens];

		expect(correctness.level("careful").probe?.prober).toBe("light");
		expect(after.digest("a.ts", correctness)?.value).not.toBe(before.digest("a.ts", correctness)?.value);
	});

	it("keeps the hash main recorded for a lens that never probes, since another would owe every file again", async () => {
		const { changeset } = await twoPolicies("", "", {
			".melian/lenses/correctness/LENS.md":
				"---\nname: correctness\nextends: correctness\nlevels: { careful: { tier: medium } }\n---\n",
		});
		const [correctness] = (await lenses(changeset)) as [Lens, Lens];
		const { value } = PolicyDigest.of({
			lens: correctness,
			band: LevelBand.of({ floor: "careful", ceiling: "careful" }),
			applying: ["correctness"],
			standards: StandardsReading.from([]),
			lensRoute: undefined,
			models: { medium: { model: "fake/m" } },
		});
		expect(correctness.level("careful").probe).toBeUndefined();
		expect(value).toBe("2db5450d27354c375d11174a206f5763a0509c353f57d1eab06127a0cfa4f047");
	});

	it("holds the route and prober of a level above the band only for a run at that level", async () => {
		const { changeset, revisions } = await twoPolicies("", "", {
			".melian/lenses/correctness/LENS.md":
				"---\nname: correctness\nextends: correctness\nlevels: { quick: { tier: light }, careful: {}, deep: { tier: medium, probe: { prober: light } } }\n---\n",
		});
		const [correctness] = (await lenses(changeset, revisions[0])) as [Lens, Lens];
		const levels = ["quick", "careful", "deep"] as const;
		const at = (band: LevelBandSettings, models: Record<string, ModelRoute>) => {
			const digest = PolicyDigest.of({
				lens: correctness,
				band: LevelBand.of(band),
				applying: ["correctness"],
				standards: StandardsReading.from([]),
				lensRoute: undefined,
				models: { heavy: { model: "fake/h" }, medium: { model: "fake/m" }, light: { model: "fake/l" }, ...models },
			});
			return { value: digest.value, under: levels.map((level) => digest.under(level)) };
		};
		const moved = (band: Parameters<typeof at>[0], models: Record<string, ModelRoute>) => {
			const [before, after] = [at(band, {}), at(band, models)];
			return levels.filter((_, index) => before.under[index] !== after.under[index]);
		};
		const capped = { floor: "careful", ceiling: "careful" } as const;

		const { value, under } = at(capped, {});
		expect(under.slice(0, 2)).toEqual([value, value]);
		expect(under[2]).not.toBe(value);
		expect(new Set(at({}, {}).under)).toEqual(new Set([at({}, {}).value]));
		expect(moved(capped, { medium: { model: "fake/other" } })).toEqual(["deep"]);
		expect(moved(capped, { light: { model: "fake/other" } })).toEqual(["deep"]);
		expect(moved(capped, { heavy: { model: "fake/other" } })).toEqual(levels);
		expect(moved({ ceiling: "quick" }, { heavy: { model: "fake/other" } })).toEqual(["careful"]);
		expect(moved({ ceiling: "quick" }, { medium: { model: "fake/other" } })).toEqual(["deep"]);
		expect(moved({}, { light: { model: "fake/other" } })).toEqual(levels);
	});

	it("moves when only a fallback is added to a lens's route", async () => {
		const { changeset, revisions } = await twoPolicies(
			"lenses:\n  correctness:\n    route: { model: fake/heavy, fallbacks: [fake/backup] }",
			"lenses:\n  correctness:\n    route: { model: fake/heavy, fallbacks: [fake/backup, fake/third] }",
		);
		const loaded = await lenses(changeset);
		const [before, after] = await Promise.all(revisions.map((each) => policiesAt(changeset, each, loaded)));
		const [correctness, twin] = loaded as [Lens, Lens];

		expect(after.digest("a.ts", twin)?.value).toBe(before.digest("a.ts", twin)?.value);
		expect(after.digest("a.ts", correctness)?.value).not.toBe(before.digest("a.ts", correctness)?.value);
	});

	it("moves every applying lens's digest when another lens starts to apply", async () => {
		const { changeset, revisions } = await twoRevisions(
			{ "melian.yaml": policy("", "[lens.correctness]") },
			{ "melian.yaml": policy("") },
		);
		const loaded = await lenses(changeset);
		const [before, after] = await Promise.all(revisions.map((each) => policiesAt(changeset, each, loaded)));
		const [correctness, twin] = loaded as [Lens, Lens];

		expect(before.digest("a.ts", twin)).toBeUndefined();
		expect(after.digest("a.ts", correctness)?.value).not.toBe(before.digest("a.ts", correctness)?.value);
	});

	it("moves a lens that reads standards when they change, and not one that opted out", async () => {
		const optedOut = "---\nname: correctness\nextends: correctness\nstandards: false\n---\n";
		const { changeset, revisions } = await twoRevisions(
			{ "melian.yaml": policy(""), ".melian/lenses/correctness/LENS.md": optedOut },
			{ "AGENTS.md": "# Rules\n\nName things well.\n" },
		);
		const [correctness] = await lenses(changeset);
		const reader = Lens.from({ ...correctness!.toJSON(), name: "twin", standards: true });
		const loaded = [correctness!, reader];
		const [before, after] = await Promise.all(revisions.map((each) => policiesAt(changeset, each, loaded)));

		expect(correctness!.standards).toBe(false);
		expect(after.digest("a.ts", correctness!)?.value).toBe(before.digest("a.ts", correctness!)?.value);
		expect(after.digest("a.ts", reader)?.value).not.toBe(before.digest("a.ts", reader)?.value);
	});

	it("keeps a lens's digest when only its own version moves", async () => {
		const { changeset, revisions } = await twoRevisions(
			{ "melian.yaml": policy("") },
			{ ".melian/lenses/correctness/LENS.md": "---\nname: correctness\nextends: correctness\n---\nAlso this.\n" },
		);
		const [one, two] = revisions;
		const [first, second] = await Promise.all([lenses(changeset, one), lenses(changeset, two)]);
		const [before, after] = await Promise.all([
			policiesAt(changeset, one, first),
			policiesAt(changeset, two, second),
		]);

		expect(second[0]!.version).not.toBe(first[0]!.version);
		expect(after.digest("a.ts", second[0]!)?.value).toBe(before.digest("a.ts", first[0]!)?.value);
	});

	it("accepts a model its route's accept list names, though the route does not run it, and refuses one it omits", async () => {
		const route = "lenses:\n  correctness:\n    route: { model: fake/heavy, accept: [fake/heavy, fake/spare] }";
		const { changeset, revisions } = await twoPolicies(route, route);
		const loaded = await lenses(changeset);
		const digest = (await policiesAt(changeset, revisions[0], loaded)).digest("a.ts", loaded[0]!)!;

		expect(digest.accepts("careful", "fake/spare")).toBe(true);
		expect(digest.accepts("careful", "fake/heavy")).toBe(true);
		expect(digest.accepts("careful", "fake/other")).toBe(false);
	});
});

describe("the models whose verification the committed verifier route accepts", () => {
	const accepts = async (routes: string, models: readonly string[], review?: string) => {
		const { changeset, revisions } = await twoPolicies(routes, routes);
		const source = { kind: "revision", commit: revisions[0] } as const;
		const loaded = await lenses(changeset);
		const { config } = await loadConfig(repo, source, ".");
		const widened =
			review === undefined
				? config
				: { ...config, models: { ...config.models, verifier: { model: review, accept: [review] } } };
		const policies = await FilePolicies.read({
			changeset,
			policy: source,
			lenses: await ChangeLenses.read({
				changeset,
				lenses: loaded,
				config,
				tier: "full",
				policy: source,
				floor: "quick",
			}),
			standards: await Standards.load(repo, source, ["a.ts"]),
			floor: "quick",
			config: widened,
		});
		return models.filter((model) => policies.verifierAccepts(model));
	};
	const all = ["fake/verifier", "fake/spare", "fake/listed", "fake/heavy", "fake/medium", "fake/other"];

	it("takes the accept list alone where the route has one", async () => {
		const route =
			"  verifier: { model: fake/verifier, fallbacks: [fake/spare], accept: [fake/listed, fake/verifier] }";
		expect(await accepts(route, all)).toEqual(["fake/verifier", "fake/listed"]);
	});

	it("takes the accept list of a route that names no model", async () => {
		expect(await accepts("  verifier: { accept: [fake/listed] }", all)).toEqual(["fake/listed"]);
	});

	it("takes the model and its fallbacks where the route has no accept list", async () => {
		expect(await accepts("  verifier: { model: fake/verifier, fallbacks: [fake/spare] }", all)).toEqual([
			"fake/verifier",
			"fake/spare",
		]);
	});

	it.each([
		["a thinking level alone", "  verifier: { thinking: high }"],
		["nothing", ""],
	])("takes the lens tiers the verifier borrows where its route names %s", async (_, route) => {
		expect(await accepts(route, all)).toEqual(["fake/heavy", "fake/medium"]);
	});

	it.each([
		["model and fallbacks", "", ["fake/light", "fake/light-spare"]],
		["accept list", ", accept: [fake/light, fake/listed]", ["fake/light", "fake/listed"]],
	])("borrows the light tier's %s beside the other tiers' models", async (_, accept, light) => {
		const route = `  light: { model: fake/light, fallbacks: [fake/light-spare]${accept} }`;
		const models = ["fake/light", "fake/light-spare", "fake/listed", "fake/heavy", "fake/medium", "fake/other"];
		expect(await accepts(route, models)).toEqual([...light, "fake/heavy", "fake/medium"]);
	});

	it("reads the route at the policy commit, never at the change's base or its head", async () => {
		const route = (model: string) => `  verifier: { model: ${model} }`;
		const { revisions } = await twoPolicies(route("fake/verifier"), route("fake/listed"));
		gitIn(repo, "checkout", "--quiet", "feature");
		commit({ "melian.yaml": policy(route("fake/other")) });
		const changeset = await Changeset.resolve(repo, "main...feature");
		const loaded = await lenses(changeset);
		for (const [at, model] of [
			[revisions[0], "fake/verifier"],
			[revisions[1], "fake/listed"],
		] as const) {
			const policies = await policiesAt(changeset, at, loaded);
			expect(all.filter((each) => policies.verifierAccepts(each))).toEqual([model]);
		}
	});

	it("never widens what it accepts from the review's own configuration, which a preference file can change", async () => {
		const route = "  verifier: { model: fake/verifier, accept: [fake/verifier] }";
		expect(await accepts(route, all, "fake/other")).toEqual(["fake/verifier"]);
	});
});
