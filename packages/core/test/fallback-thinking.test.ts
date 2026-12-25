import {
	ConfigError,
	defaultConfig,
	describeLineage,
	loadConfig,
	type ModelRoute,
	type ModelTier,
	ReviewPlan,
	resolveModelForTier,
	routeInOrder,
	writtenRoute,
} from "@melian-agent/core";
import { describe, expect, it } from "vitest";
import { gitIn, removeDirectory, temporaryDirectory, writeFiles } from "./fixtures/repo.ts";

const catalog = ["first", "second", "third"].map((id) => ({
	provider: "faux",
	id,
	name: id,
	reasoning: true,
	contextWindow: 200000,
	cost: { input: 0, output: 0 },
}));

function planOf(models: Partial<Record<ModelTier, ModelRoute>>, model?: string): ReviewPlan {
	return ReviewPlan.resolve({
		config: { ...defaultConfig, models },
		routes: { committed: models, overridden: {}, lensTiers: {}, retiered: {} },
		...(model === undefined ? {} : { model }),
		catalog,
		credentials: { faux: "test" },
		lenses: [],
		checks: [],
	});
}

async function loaded(files: Record<string, string>) {
	const repo = temporaryDirectory();
	try {
		gitIn(repo, "init", "--quiet", "--initial-branch=main");
		writeFiles(repo, files);
		return await loadConfig(repo, { kind: "worktree" }, ".");
	} finally {
		removeDirectory(repo);
	}
}

describe("a fallback's own thinking level", () => {
	it("resolves each fallback with the level its entry names, and none for a bare model", () => {
		expect(
			resolveModelForTier("heavy", {
				heavy: {
					model: "faux/first",
					thinking: "low",
					fallbacks: [{ model: "faux/second", thinking: "medium" }, "faux/third", { model: "faux/first" }],
				},
			}),
		).toEqual({
			tier: "heavy",
			model: { provider: "faux", modelId: "first" },
			fallbacks: [
				{ provider: "faux", modelId: "second", thinking: "medium" },
				{ provider: "faux", modelId: "third" },
				{ provider: "faux", modelId: "first" },
			],
		});
	});

	it("loads a fallback entry with its own level from melian.yaml", async () => {
		const { config } = await loaded({
			"melian.yaml":
				"models:\n  heavy:\n    model: faux/first\n    thinking: low\n    fallbacks: [{ model: faux/second, thinking: medium }, faux/third]\n",
		});
		expect(config.models.heavy).toEqual({
			model: "faux/first",
			thinking: "low",
			fallbacks: [{ model: "faux/second", thinking: "medium" }, "faux/third"],
		});
	});

	it("refuses a fallback entry with a key other than model and thinking", async () => {
		await expect(
			loaded({
				"melian.yaml":
					"models:\n  heavy:\n    model: faux/first\n    fallbacks: [{ model: faux/second, effort: medium }]\n",
			}),
		).rejects.toBeInstanceOf(ConfigError);
	});

	it("refuses a fallback level Pi does not know", async () => {
		await expect(
			loaded({
				"melian.yaml":
					"models:\n  heavy:\n    model: faux/first\n    thinking: low\n    fallbacks: [{ model: faux/second, thinking: highest }]\n",
			}),
		).rejects.toThrow(/"models\.heavy\.fallbacks\.0"/);
	});

	it("plans each model with its own level, and the route's elsewhere", () => {
		const plan = planOf({
			heavy: {
				model: "faux/first",
				thinking: "low",
				fallbacks: [{ model: "faux/second", thinking: "medium" }, "faux/third"],
			},
		});
		expect(plan.tier("heavy")).toMatchObject({
			status: "routed",
			thinking: "low",
			models: [
				{ model: "faux/first", credential: "test", name: "first", family: "first" },
				{ model: "faux/second", credential: "test", name: "second", family: "second", thinking: "medium" },
				{ model: "faux/third", credential: "test", name: "third", family: "third" },
			],
		});
		expect(plan.tier("heavy").models[0]).not.toHaveProperty("thinking");
		expect(plan.tier("heavy").models[2]).not.toHaveProperty("thinking");
		expect(plan.routes().heavy).toEqual({
			model: "faux/first",
			thinking: "low",
			fallbacks: [{ model: "faux/second", thinking: "medium" }, "faux/third"],
		});
		expect(ReviewPlan.from(plan.toJSON()).toJSON()).toEqual(plan.toJSON());
	});

	it("gives the route's own model no level of its own, though a fallback entry names it too", () => {
		const plan = planOf({
			heavy: { model: "faux/first", thinking: "low", fallbacks: [{ model: "faux/first", thinking: "high" }] },
		});
		expect(plan.tier("heavy").models[0]).toEqual({
			model: "faux/first",
			credential: "test",
			name: "first",
			family: "first",
		});
	});

	it("runs --model at the route's level, though a fallback entry names that model's own", () => {
		const plan = planOf(
			{ heavy: { model: "faux/first", thinking: "low", fallbacks: [{ model: "faux/second", thinking: "medium" }] } },
			"faux/second",
		);
		expect(plan.tier("heavy").models).toEqual([
			{
				model: "faux/second",
				credential: "test",
				name: "second",
				family: "second",
				thinkingOverride: { level: "low", wanted: "medium", by: "--model" },
			},
		]);
	});

	it("runs a verifier on its own route's fallback levels", () => {
		const plan = planOf({
			verifier: { model: "faux/first", fallbacks: [{ model: "faux/second", thinking: "high" }] },
		});
		expect(plan.verifierRoute("faux/third")).toEqual([
			{ model: "faux/first", credential: "test", name: "first", family: "first" },
			{ model: "faux/second", credential: "test", name: "second", family: "second", thinking: "high" },
		]);
	});

	it("turns a route's reachable models into the route that runs, naming a level only where it differs from the route's", () => {
		const models = [{ model: "faux/second", thinking: "high" as const }, { model: "faux/third" }];
		expect(routeInOrder(models, "low")).toStrictEqual({
			thinking: "high",
			route: [{ model: "faux/second" }, { model: "faux/third", thinking: "low" }],
		});
		const bare: { model: string; thinking?: ModelRoute["thinking"] }[] = [{ model: "faux/third" }];
		expect(routeInOrder(bare, undefined)).toStrictEqual({ route: [{ model: "faux/third" }] });
		expect(writtenRoute({ route: [{ model: "faux/second" }, { model: "faux/third" }] })).toStrictEqual({
			model: "faux/second",
			fallbacks: ["faux/third"],
		});
	});

	it("refuses a route that names no level when one of its models names one, so no model inherits another's", () => {
		const models: { model: string; thinking?: ModelRoute["thinking"] }[] = [
			{ model: "faux/second" },
			{ model: "faux/third", thinking: "high" },
		];
		expect(() => routeInOrder(models, undefined)).toThrow(
			"a model names a thinking level on a route that names none; the route must name its own",
		);
		expect(routeInOrder(models, "low")).toStrictEqual({
			thinking: "low",
			route: [{ model: "faux/second" }, { model: "faux/third", thinking: "high" }],
		});
	});

	it("runs a fallback promoted past a first model it cannot reach at its own level, and the rest at the route's", () => {
		const plan = planOf({
			heavy: {
				model: "nowhere/first",
				thinking: "low",
				fallbacks: [{ model: "faux/second", thinking: "medium" }, "faux/third"],
			},
		});
		expect(plan.routes().heavy).toEqual({
			model: "faux/second",
			thinking: "medium",
			fallbacks: [{ model: "faux/third", thinking: "low" }],
		});
	});

	it("names the route's level, not a promoted fallback's, as the one a later bare fallback answered at", () => {
		const plan = planOf({
			verifier: {
				model: "nowhere/first",
				thinking: "low",
				fallbacks: [{ model: "faux/second", thinking: "medium" }, "faux/third"],
				accept: ["nowhere/first"],
			},
		});
		expect(plan.verifierLineage("faux/third")).toEqual({
			model: "faux/third",
			wanted: "nowhere/first",
			by: "melian.yaml",
			outside: true,
		});
	});

	it("runs a verifier borrowing a lens tier at verifier thinking, not the tier's fallback level", () => {
		const plan = planOf({
			heavy: { model: "faux/first", fallbacks: [{ model: "faux/second", thinking: "high" }] },
			verifier: { thinking: "off" },
		});
		expect(plan.tier("verifier").status).toBe("unrouted");
		expect(plan.verifierRoute("faux/third")).toEqual([
			{ model: "faux/first", credential: "test", name: "first", family: "first" },
			{ model: "faux/second", credential: "test", name: "second", family: "second" },
		]);
	});
});

describe("the lineage of a fallback with its own level", () => {
	const verifier = (fallback: string | { model: string; thinking: "medium" }) =>
		planOf({ verifier: { model: "faux/first", thinking: "low", fallbacks: [fallback], accept: ["faux/first"] } });

	it("names the level a fallback outside accept answered at, from its own entry", () => {
		expect(verifier({ model: "faux/second", thinking: "medium" }).verifierLineage("faux/second")).toEqual({
			model: "faux/second",
			wanted: "faux/first",
			by: "melian.yaml",
			outside: true,
			answeredAt: "medium",
		});
	});

	it("names no level for a bare fallback, which answers at its route's", () => {
		expect(verifier("faux/second").verifierLineage("faux/second")).toEqual({
			model: "faux/second",
			wanted: "faux/first",
			by: "melian.yaml",
			outside: true,
		});
	});

	it("leaves no lineage for a committed fallback inside accept, whatever its level", () => {
		const plan = planOf({
			verifier: {
				model: "faux/first",
				thinking: "low",
				fallbacks: [{ model: "faux/second", thinking: "medium" }],
				accept: ["faux/first", "faux/second"],
			},
		});
		expect(plan.verifierLineage("faux/second")).toBeUndefined();
	});

	it("says in the verdict and in doctor the level a fallback answered at", () => {
		const plan = verifier({ model: "faux/second", thinking: "medium" });
		const own = "it answered at thinking medium";
		expect(describeLineage(plan.verifierLineage("faux/second")!)).toBe(
			`on faux/second, set by melian.yaml, where policy wants faux/first and does not accept faux/second; ${own}`,
		);
		expect(describeLineage(verifier("faux/second").verifierLineage("faux/second")!)).not.toContain("answered at");
	});

	it("says in doctor the level a fallback the plan runs first answers at", () => {
		const plan = planOf({
			verifier: {
				model: "faux/gone",
				thinking: "low",
				fallbacks: [{ model: "faux/second", thinking: "medium" }],
				accept: ["faux/gone"],
			},
		});
		expect(plan.lines().map(({ text }) => text)).toContain(
			"verifier runs faux/second, set by melian.yaml; the committed route wants faux/gone, and does not accept faux/second; it answers at thinking medium",
		);
		expect(
			planOf({
				verifier: { model: "faux/gone", thinking: "low", fallbacks: ["faux/second"], accept: ["faux/gone"] },
			})
				.lines()
				.map(({ text }) => text)
				.join("\n"),
		).not.toContain("answers at");
	});
});

describe("a preference that changes a fallback's level", () => {
	const committed =
		"models:\n  heavy:\n    model: faux/first\n    thinking: low\n    fallbacks: [{ model: faux/second, thinking: medium }]\n    accept: [faux/first, faux/second]\n";

	async function planWith(local: string, acceptOverridden?: false) {
		const { config, routes } = await loaded({
			"melian.yaml": `${committed}${acceptOverridden === false ? "    acceptOverridden: false\n" : ""}`,
			"melian.local.yaml": local,
		});
		return ReviewPlan.resolve({ config, routes, catalog, credentials: { faux: "test" }, lenses: [], checks: [] });
	}

	it("runs the preference's level where policy allows an override", async () => {
		const plan = await planWith(
			"models:\n  heavy:\n    model: faux/first\n    fallbacks: [{ model: faux/second, thinking: high }]\n",
		);
		expect(plan.tier("heavy")).toMatchObject({ status: "routed", by: "melian.local.yaml" });
		expect(plan.tier("heavy").models[1]).toEqual({
			model: "faux/second",
			credential: "test",
			name: "second",
			family: "second",
			thinking: "high",
			thinkingOverride: { level: "high", wanted: "medium", by: "melian.local.yaml" },
		});
	});

	it("drops a fallback a preference relevels under acceptOverridden false, and keeps the rest", async () => {
		const plan = await planWith(
			"models:\n  heavy:\n    model: faux/first\n    fallbacks: [{ model: faux/second, thinking: high }]\n",
			false,
		);
		expect(plan.tier("heavy")).toMatchObject({ status: "routed" });
		expect(plan.tier("heavy").models).toEqual([
			{ model: "faux/first", credential: "test", name: "first", family: "first" },
		]);
	});

	it("keeps a fallback a preference restates at its committed level under acceptOverridden false", async () => {
		const plan = await planWith(
			"models:\n  heavy:\n    model: faux/first\n    fallbacks: [{ model: faux/second, thinking: medium }]\n",
			false,
		);
		expect(plan.tier("heavy").models.map(({ model }) => model)).toEqual(["faux/first", "faux/second"]);
	});

	it("drops a fallback whose level a preference removes under acceptOverridden false", async () => {
		const plan = await planWith("models:\n  heavy:\n    model: faux/first\n    fallbacks: [faux/second]\n", false);
		expect(plan.tier("heavy").models.map(({ model }) => model)).toEqual(["faux/first"]);
	});

	it("keeps a bare fallback a preference moves ahead of a promoted fallback under acceptOverridden false, since it runs at the route's level wherever it stands", async () => {
		const { config, routes } = await loaded({
			"melian.yaml":
				"models:\n  heavy:\n    model: nowhere/first\n    thinking: low\n    fallbacks: [{ model: faux/second, thinking: high }, faux/third]\n    accept: [nowhere/first, faux/second, faux/third]\n    acceptOverridden: false\n",
			"melian.local.yaml":
				"models:\n  heavy:\n    model: nowhere/first\n    fallbacks: [faux/third, { model: faux/second, thinking: high }]\n",
		});
		const plan = ReviewPlan.resolve({
			config,
			routes,
			catalog,
			credentials: { faux: "test" },
			lenses: [],
			checks: [],
		});
		expect(plan.tier("heavy")).toMatchObject({ status: "routed" });
		expect(plan.tier("heavy").models).toEqual([
			{ model: "faux/third", credential: "test", name: "third", family: "third" },
			{ model: "faux/second", credential: "test", name: "second", family: "second", thinking: "high" },
		]);
	});

	it("judges a guarded route's models in its own order, not accept's", async () => {
		const { config, routes } = await loaded({
			"melian.yaml":
				"models:\n  heavy:\n    model: nowhere/first\n    thinking: low\n    fallbacks: [{ model: faux/second, thinking: high }, faux/third]\n    accept: [faux/third, faux/second, nowhere/first]\n    acceptOverridden: false\n",
		});
		const plan = ReviewPlan.resolve({
			config,
			routes,
			catalog,
			credentials: { faux: "test" },
			lenses: [],
			checks: [],
		});
		expect(plan.tier("heavy")).toMatchObject({ status: "routed" });
		expect(plan.tier("heavy").models).toEqual([
			{ model: "faux/second", credential: "test", name: "second", family: "second", thinking: "high" },
			{ model: "faux/third", credential: "test", name: "third", family: "third" },
		]);
	});

	it("judges a guarded route that names no model in accept's order, not its fallbacks'", async () => {
		const { config, routes } = await loaded({
			"melian.yaml":
				"models:\n  heavy:\n    thinking: low\n    accept: [faux/second, faux/third]\n    fallbacks: [{ model: faux/third, thinking: high }]\n    acceptOverridden: false\n",
		});
		const plan = ReviewPlan.resolve({
			config,
			routes,
			catalog,
			credentials: { faux: "test" },
			lenses: [],
			checks: [],
		});
		expect(plan.tier("heavy")).toMatchObject({ status: "routed" });
		expect(plan.tier("heavy").models).toEqual([
			{ model: "faux/second", credential: "test", name: "second", family: "second" },
			{ model: "faux/third", credential: "test", name: "third", family: "third", thinking: "high" },
		]);
	});

	it("refuses the tier, naming the level, when the only accepted model left is relevelled", async () => {
		const plan = await planWith(
			"models:\n  heavy:\n    model: faux/second\n    fallbacks: [{ model: faux/first, thinking: high }]\n",
			false,
		);
		expect(plan.tier("heavy")).toMatchObject({
			status: "refused",
			reason:
				"models.heavy.acceptOverridden is false, and melian.local.yaml runs faux/second at thinking low; committed policy wants medium",
		});
	});
});

describe("the lineage of a fallback a preference file relevelled", () => {
	const committed: ModelRoute = {
		model: "gone/sol",
		thinking: "low",
		fallbacks: [{ model: "faux/second", thinking: "medium" }],
	};
	const planWith = (effective: ModelRoute, policy = committed) =>
		ReviewPlan.resolve({
			config: { ...defaultConfig, models: { heavy: effective } },
			routes: {
				committed: { heavy: policy },
				overridden: { heavy: "melian.local.yaml" },
				lensTiers: {},
				retiered: {},
			},
			catalog: [...catalog, { ...catalog[0]!, provider: "gone", id: "sol", name: "sol" }],
			credentials: { faux: "test" },
			lenses: [],
			checks: [],
		});

	it("records the level the fallback runs at, the level its committed entry names, and the file", () => {
		const plan = planWith({ model: "gone/sol", thinking: "low", fallbacks: ["faux/second"] });
		expect(plan.lineage("heavy")).toEqual({
			model: "faux/second",
			wanted: "gone/sol",
			by: "melian.local.yaml",
			outside: false,
			thinking: { level: "low", wanted: "medium", by: "melian.local.yaml" },
		});
		expect(plan.lines().map(({ text }) => text)).toContain(
			"heavy runs faux/second, set by melian.local.yaml; the committed route wants gone/sol; thinking low set by melian.local.yaml; committed policy wants medium",
		);
	});

	it("records unset as the committed level of a bare fallback on a route that names none", () => {
		const plan = planWith(
			{ model: "gone/sol", thinking: "low", fallbacks: [{ model: "faux/second", thinking: "medium" }] },
			{ model: "gone/sol", fallbacks: ["faux/second"] },
		);
		expect(plan.tier("heavy").models).toEqual([
			{
				model: "faux/second",
				credential: "test",
				name: "second",
				family: "second",
				thinking: "medium",
				thinkingOverride: { level: "medium", wanted: "unset", by: "melian.local.yaml" },
			},
		]);
	});

	it("records no level of its own for a bare fallback that runs at the route's changed level", () => {
		const plan = planWith(
			{ model: "gone/sol", thinking: "high", fallbacks: ["faux/second"] },
			{ model: "gone/sol", thinking: "low", fallbacks: ["faux/second"] },
		);
		expect(plan.tier("heavy").models).toStrictEqual([
			{ model: "faux/second", credential: "test", name: "second", family: "second" },
		]);
	});

	it("records no level when the fallback keeps its committed one", () => {
		const plan = planWith({ ...committed, fallbacks: [{ model: "faux/second", thinking: "medium" }] });
		expect(plan.lineage("heavy")).toEqual({
			model: "faux/second",
			wanted: "gone/sol",
			by: "melian.local.yaml",
			outside: false,
			answeredAt: "medium",
		});
	});
});
