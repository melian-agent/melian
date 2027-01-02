import { readFileSync } from "node:fs";
import {
	type CatalogModel,
	defaultConfig,
	Lens,
	type LensTier,
	loadConfig,
	type MelianConfig,
	type ModelRoute,
	ModelRoutingError,
	type PlanInput,
	type PlannedModel,
	ReviewPlan,
} from "@melian-agent/core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { gitIn, isolatedGitEnv, lines, removeDirectory, temporaryDirectory, writeFiles } from "./fixtures/repo.ts";

function model(provider: string, id: string, name: string, input: number, output: number): CatalogModel {
	return { provider, id, name, contextWindow: 1_000_000, reasoning: true, cost: { input, output } };
}

const catalog: CatalogModel[] = [
	model("amazon-bedrock", "us.anthropic.claude-opus-5-5", "Claude Opus 5.5 (US)", 4.4, 22),
	model("amazon-bedrock", "anthropic.claude-opus-5-5", "Claude Opus 5.5", 4, 20),
	model("anthropic", "claude-opus-5-5", "Claude Opus 5.5", 4, 20),
	model("anthropic", "claude-sonnet-5-5", "Claude Sonnet 5.5", 2, 10),
	model("openai", "gpt-5.5", "GPT-5.5", 5, 30),
	model("openai", "gpt-5.4-mini", "GPT-5.4 mini", 0.75, 4.5),
	model("openrouter", "anthropic/claude-opus-5.5", "Anthropic: Claude Opus 5.5", 4, 20),
];

const opus = "anthropic/claude-opus-5-5";
const sonnet = "anthropic/claude-sonnet-5-5";
const gpt = "openai/gpt-5.5";

const fallbackWarning =
	"lenses verify, but the verifier tier routes no model of its own; verification falls back to lens tiers, heavy then medium then light";
const ownModelWarning = "every verification candidate would be judged by its finder's own model";

let lenses: Lens[];
let repo: string;

beforeAll(async () => {
	for (const [key, value] of Object.entries(isolatedGitEnv)) vi.stubEnv(key, value);
	repo = temporaryDirectory();
	gitIn(repo, "init", "--quiet", "--initial-branch=main");
	lenses = await Lens.load(repo, { kind: "worktree" }, []);
});

afterAll(() => {
	vi.unstubAllEnvs();
	removeDirectory(repo);
});

type Routes = MelianConfig["models"];

// A plan where `committed` is what melian.yaml routes, `preferences` what melian.local.yaml adds over it.
function plan(
	committed: Routes,
	credentials: Record<string, string>,
	options: {
		preferences?: Routes;
		model?: string;
		checks?: string[];
		disabled?: string[];
		retier?: Record<string, LensTier>;
		committedTiers?: Record<string, LensTier>;
		catalog?: CatalogModel[];
		partialCatalog?: boolean;
		lenses?: Lens[];
		lensRoutes?: Record<string, ModelRoute>;
		lensRoutePreferences?: Record<string, ModelRoute>;
	} = {},
): ReviewPlan {
	const preferences = options.preferences ?? {};
	const models: Record<string, unknown> = { ...committed };
	for (const [tier, route] of Object.entries(preferences)) {
		models[tier] = { ...(committed[tier as keyof Routes] ?? {}), ...route };
	}
	const retier = options.retier ?? {};
	const committedTiers = options.committedTiers ?? {};
	const committedRoutes = options.lensRoutes ?? {};
	const preferredRoutes = options.lensRoutePreferences ?? {};
	const routed = [...new Set([...Object.keys(committedRoutes), ...Object.keys(preferredRoutes)])];
	const routeBy = Object.entries(preferredRoutes).filter(
		([, route]) => route.model !== undefined || route.fallbacks !== undefined,
	);
	const routeThinking = routed.flatMap((name): [string, string][] =>
		preferredRoutes[name]?.thinking !== undefined
			? [[name, "melian.local.yaml"]]
			: committedRoutes[name]?.thinking !== undefined
				? [[name, "melian.yaml"]]
				: [],
	);
	const input: PlanInput = {
		config: {
			...defaultConfig,
			models: models as Routes,
			lenses: Object.fromEntries(
				[
					...new Set([
						...Object.keys(committedTiers),
						...Object.keys(retier),
						...routed,
						...(options.disabled ?? []),
					]),
				].map((name) => [
					name,
					{
						...(Object.hasOwn({ ...committedTiers, ...retier }, name)
							? { tier: { ...committedTiers, ...retier }[name] }
							: {}),
						...(routed.includes(name) ? { route: { ...committedRoutes[name], ...preferredRoutes[name] } } : {}),
						...((options.disabled ?? []).includes(name) ? { enabled: false } : {}),
					},
				]),
			),
		},
		routes: {
			committed,
			overridden: Object.fromEntries(Object.keys(preferences).map((tier) => [tier, "melian.local.yaml"])),
			lensTiers: committedTiers,
			retiered: Object.fromEntries(Object.keys(retier).map((name) => [name, "melian.local.yaml"])),
			...(Object.keys(committedRoutes).length === 0 ? {} : { lensRoutes: committedRoutes }),
			...(routeBy.length === 0
				? {}
				: { lensRouteBy: Object.fromEntries(routeBy.map(([name]) => [name, "melian.local.yaml"])) }),
			...(routeThinking.length === 0 ? {} : { lensRouteThinking: Object.fromEntries(routeThinking) }),
		},
		...(options.model === undefined ? {} : { model: options.model }),
		catalog: options.catalog ?? catalog,
		...(options.partialCatalog === true ? { partialCatalog: true as const } : {}),
		credentials,
		lenses: options.lenses ?? lenses,
		checks: options.checks ?? ["lens.correctness"],
	};
	return ReviewPlan.resolve(input);
}

describe("ReviewPlan.resolve", () => {
	it("routes the committed route, keeping only the models the catalogue holds and some credential covers", () => {
		const resolved = plan(
			{ heavy: { model: opus, fallbacks: ["nowhere/model", "openai/gpt-5.4-mini", gpt] } },
			{ anthropic: "ANTHROPIC_API_KEY", openai: "work-openai in melian.secrets.yaml" },
		);

		expect(resolved.tier("heavy")).toEqual({
			tier: "heavy",
			status: "routed",
			wanted: opus,
			accept: [opus, "nowhere/model", "openai/gpt-5.4-mini", gpt],
			unknown: [{ model: "nowhere/model", by: "melian.yaml", provider: "nowhere" }],
			models: [
				{ model: opus, credential: "ANTHROPIC_API_KEY", name: "Claude Opus 5.5", family: "claude" },
				{
					model: "openai/gpt-5.4-mini",
					credential: "work-openai in melian.secrets.yaml",
					name: "GPT-5.4 mini",
					family: "gpt",
				},
				{ model: gpt, credential: "work-openai in melian.secrets.yaml", name: "GPT-5.5", family: "gpt" },
			],
		});
		expect(resolved.routes()).toEqual({ heavy: { model: opus, fallbacks: ["openai/gpt-5.4-mini", gpt] } });
		expect(resolved.lineage("heavy")).toBeUndefined();
		expect(resolved.warnings()).toEqual([
			"heavy: nowhere/model, set by melian.yaml, is not a model the catalogue holds; it knows no provider nowhere",
			fallbackWarning,
			`${opus} could be judged by ${opus} (its own model) if openai/gpt-5.4-mini fails and ${gpt} fails`,
			`openai/gpt-5.4-mini could be judged by openai/gpt-5.4-mini (its own model) if ${opus} fails and ${gpt} fails`,
			`${gpt} could be judged by ${gpt} (its own model) if ${opus} fails and openai/gpt-5.4-mini fails`,
		]);
	});

	it("routes a route that names only accept to its first accepted model with credentials, saying nothing", () => {
		const resolved = plan({ verifier: { accept: [gpt, opus] } }, { anthropic: "ANTHROPIC_API_KEY" }, { checks: [] });
		expect(resolved.tier("verifier")).toMatchObject({ status: "routed", models: [{ model: opus }] });
		expect(resolved.warnings()).toEqual([]);
	});

	it("runs the fallbacks of a route that names only accept, after the accepted models, and warns when one runs outside accept", () => {
		const committed = { verifier: { accept: [opus], fallbacks: [gpt] } };
		const both = plan(committed, { anthropic: "ANTHROPIC_API_KEY", openai: "OPENAI_API_KEY" }, { checks: [] });
		expect(both.tier("verifier")).toMatchObject({ status: "routed", models: [{ model: opus }, { model: gpt }] });
		expect(both.warnings()).toEqual([]);

		const fallback = plan(committed, { openai: "OPENAI_API_KEY" }, { checks: [] });
		expect(fallback.tier("verifier")).toMatchObject({ status: "routed", models: [{ model: gpt }], outside: true });
		expect(fallback.warnings()).toEqual([expect.stringContaining(`does not accept ${gpt}`)]);
	});

	it("records the preference file that added fallbacks to an accept-only route", () => {
		const resolved = plan(
			{ verifier: { accept: [opus] } },
			{ openai: "OPENAI_API_KEY" },
			{ checks: [], preferences: { verifier: { fallbacks: [gpt] } } },
		);
		expect(resolved.tier("verifier")).toMatchObject({
			status: "routed",
			by: "melian.local.yaml",
			models: [{ model: gpt }],
		});
		expect(resolved.lineage("verifier")).toEqual({ model: gpt, by: "melian.local.yaml", outside: true });
	});

	it("stands an accepted model in for a committed one with no credentials, and says so", () => {
		const resolved = plan({ heavy: { model: opus, accept: [opus, gpt] } }, { openai: "OPENAI_API_KEY" });
		expect(resolved.tier("heavy")).toMatchObject({ status: "routed", models: [{ model: gpt }] });
		expect(resolved.lineage("heavy")).toBeUndefined();
		expect(resolved.warnings()).toEqual([
			`heavy runs ${gpt}, which the committed route accepts, since ${opus} has no credentials`,
			fallbackWarning,
			ownModelWarning,
		]);
	});

	it("derives the same model from another provider, preferring a name with no region", () => {
		const resolved = plan({ heavy: { model: opus } }, { "amazon-bedrock": "AWS_PROFILE" });
		expect(resolved.tier("heavy")).toMatchObject({
			status: "routed",
			by: "derived",
			outside: true,
			models: [{ model: "amazon-bedrock/anthropic.claude-opus-5-5", credential: "AWS_PROFILE" }],
		});
		expect(resolved.lineage("heavy")).toEqual({
			model: "amazon-bedrock/anthropic.claude-opus-5-5",
			wanted: opus,
			by: "derived",
			outside: true,
		});
		expect(resolved.warnings()).toEqual([
			`heavy runs amazon-bedrock/anthropic.claude-opus-5-5, derived since no model of its route has credentials; the committed route wants ${opus}, and does not accept amazon-bedrock/anthropic.claude-opus-5-5`,
			fallbackWarning,
			ownModelWarning,
		]);
	});

	it("tells doctor a derived route was derived, and an accept-only route that it left accept", () => {
		const derived = plan({ verifier: { accept: [opus] } }, { "amazon-bedrock": "AWS_PROFILE" }, { checks: [] });
		expect(derived.lines()).toEqual([
			...["light", "medium", "heavy", "decision", "verifier"].map((tier) => ({
				state: "ok",
				text: `${tier} thinking: unset; Pi default`,
			})),
			{
				state: "ok",
				text: "verifier: amazon-bedrock/anthropic.claude-opus-5-5 with AWS_PROFILE; derived, since no model of the committed route has credentials",
			},
			{
				state: "warn",
				text: "verifier runs amazon-bedrock/anthropic.claude-opus-5-5, derived since no model of its route has credentials; the committed route does not accept amazon-bedrock/anthropic.claude-opus-5-5",
			},
		]);
	});

	it("matches a model across a provider's prefix in its name", () => {
		// A decoy at the wanted model's price, sorting first, wins the nearest-price fallback unless the name decides.
		const decoy = model("openrouter", "aaa/decoy", "Decoy", 4, 20);
		const resolved = plan(
			{ heavy: { model: opus } },
			{ openrouter: "OPENROUTER_API_KEY" },
			{ catalog: [...catalog, decoy] },
		);
		expect(resolved.tier("heavy").models[0]?.model).toBe("openrouter/anthropic/claude-opus-5.5");
	});

	it("matches a model whose only listing carries a qualifier such as a region", () => {
		const decoy = model("amazon-bedrock", "aaa-decoy", "Decoy", 4, 20);
		const resolved = plan(
			{ heavy: { model: opus } },
			{ "amazon-bedrock": "AWS_PROFILE" },
			{ catalog: [catalog[2]!, catalog[0]!, decoy] },
		);
		expect(resolved.tier("heavy").models[0]?.model).toBe("amazon-bedrock/us.anthropic.claude-opus-5-5");
	});

	it("derives the model whose price is nearest when no provider with credentials serves the same one", () => {
		const resolved = plan({ heavy: { model: opus } }, { openai: "OPENAI_API_KEY" });
		expect(resolved.tier("heavy")).toMatchObject({ status: "routed", by: "derived", models: [{ model: gpt }] });
		const light = plan({ heavy: { model: "openai/gpt-5.4-mini" } }, { anthropic: "ANTHROPIC_API_KEY" });
		expect(light.tier("heavy").models[0]?.model).toBe("anthropic/claude-sonnet-5-5");
	});

	describe("by price, when no provider with credentials serves the same model", () => {
		// The wanted model, which no credential covers, and candidates from a provider that has credentials.
		const wanted = model("anthropic", "wanted", "Wanted", 4, 20);
		const derive = (...candidates: CatalogModel[]) =>
			plan(
				{ heavy: { model: "anthropic/wanted" } },
				{ other: "OTHER_API_KEY" },
				{
					catalog: [wanted, ...candidates],
				},
			).tier("heavy").models[0]?.model;
		const priced = (id: string, input: number, output: number, change: Partial<CatalogModel> = {}) => ({
			...model("other", id, id, input, output),
			...change,
		});

		it("skips a model that differs in reasoning, however close its price", () => {
			expect(derive(priced("flat", 4, 20, { reasoning: false }), priced("far", 1, 5))).toBe("other/far");
		});

		it("skips a model whose context window is below the wanted model's or 200,000 tokens", () => {
			expect(derive(priced("small", 4, 20, { contextWindow: 32_000 }), priced("far", 1, 5))).toBe("other/far");
		});

		it("measures price distance as a ratio, not a difference", () => {
			// From 24 dollars, 6 is 18 away and 60 is 36 away, but 60 is the nearer ratio, 2.5 to 4.
			expect(derive(priced("cheap", 1, 5), priced("dear", 10, 50))).toBe("other/dear");
		});

		it("takes a window between 200,000 tokens and the wanted model's, and no smaller", () => {
			const mid = priced("mid", 4, 20, { contextWindow: 500_000 });
			expect(derive(mid, priced("far", 1, 5))).toBe("other/mid");
			expect(derive(priced("small", 4, 20, { contextWindow: 150_000 }), priced("far", 1, 5))).toBe("other/far");
		});

		it("breaks a tie in price by the larger context window, then by provider and ID", () => {
			expect(derive(priced("narrow", 4, 20, { contextWindow: 400_000 }), priced("wide", 4, 20))).toBe("other/wide");
			expect(derive(priced("b", 4, 20), priced("a", 4, 20))).toBe("other/a");
		});
	});

	it("leaves a route uncredentialed when nothing can be derived, so the review says no model has credentials", () => {
		const resolved = plan({ heavy: { model: opus, fallbacks: [gpt] } }, {});
		expect(resolved.tier("heavy")).toMatchObject({
			status: "uncredentialed",
			models: [
				{ model: opus, credential: "none" },
				{ model: gpt, credential: "none" },
			],
		});
		expect(resolved.routes()).toEqual({ heavy: { model: opus, fallbacks: [gpt] } });
		expect(resolved.warnings()[0]).toMatch(/^heavy, for correctness: none of .* has credentials; log in with pi/);
	});

	it("says nothing of a refused tier that no lens the review runs uses", () => {
		const resolved = plan(
			{ verifier: { model: opus, accept: [opus], acceptOverridden: false } },
			{ anthropic: "ANTHROPIC_API_KEY", openai: "OPENAI_API_KEY" },
			{ preferences: { verifier: { model: gpt } }, checks: [] },
		);
		expect(resolved.tier("verifier").status).toBe("refused");
		expect(resolved.warnings()).toEqual([]);
	});

	it("says nothing of a tier with no credentials that no lens the review runs uses", () => {
		const resolved = plan({ verifier: { model: gpt } }, {}, { checks: [] });
		expect(resolved.tier("verifier").status).toBe("uncredentialed");
		expect(resolved.warnings()).toEqual([]);
	});

	it("fails every check on a tier whose policy says unavailable: fail and none of whose accepted models has credentials", () => {
		const resolved = plan(
			{ heavy: { model: opus, accept: [opus, gpt], unavailable: "fail" } },
			{ "amazon-bedrock": "AWS_PROFILE" },
		);
		expect(resolved.tier("heavy")).toMatchObject({ status: "unavailable", models: [] });
		expect(resolved.refusal("heavy")).toBe(
			`none of ${opus} and ${gpt}, which models.heavy accepts, has credentials, and models.heavy.unavailable is fail`,
		);
		expect(resolved.routes()).toEqual({});
	});

	it("leaves a route a preference file chose alone on an unavailable: fail tier", () => {
		const committed = { heavy: { model: opus, accept: [opus], unavailable: "fail" as const } };
		const resolved = plan(committed, { openai: "OPENAI_API_KEY" }, { preferences: { heavy: { model: gpt } } });
		expect(resolved.tier("heavy")).toMatchObject({ status: "routed", models: [{ model: gpt }] });
		expect(resolved.refusal("heavy")).toBeUndefined();
	});

	it("leaves a route --model chose alone on an unavailable: fail tier", () => {
		const committed = { heavy: { model: opus, accept: [opus, gpt], unavailable: "fail" as const } };
		const resolved = plan(committed, { openai: "OPENAI_API_KEY" }, { model: gpt });
		expect(resolved.tier("heavy")).toMatchObject({ status: "routed", models: [{ model: gpt }] });
		expect(resolved.refusal("heavy")).toBeUndefined();
	});

	it("records the lineage of a route a preference file changed, inside accept or outside it", () => {
		const committed = { heavy: { model: opus, accept: [opus, gpt] } };
		const credentials = { anthropic: "ANTHROPIC_API_KEY", openai: "OPENAI_API_KEY" };
		const inside = plan(committed, credentials, { preferences: { heavy: { model: gpt } } });
		const outside = plan(committed, credentials, { preferences: { heavy: { model: "openai/gpt-5.4-mini" } } });

		expect(inside.lineage("heavy")).toEqual({ model: gpt, wanted: opus, by: "melian.local.yaml", outside: false });
		expect(outside.lineage("heavy")).toEqual({
			model: "openai/gpt-5.4-mini",
			wanted: opus,
			by: "melian.local.yaml",
			outside: true,
		});
		expect(outside.tier("heavy").status).toBe("routed");
	});

	it("never replaces a preference file's route, even one with no credentials", () => {
		const resolved = plan(
			{ heavy: { model: opus } },
			{ anthropic: "ANTHROPIC_API_KEY" },
			{ preferences: { heavy: { model: gpt } } },
		);
		expect(resolved.tier("heavy")).toMatchObject({ status: "uncredentialed", by: "melian.local.yaml" });
	});

	it("refuses a route outside accept where policy says acceptOverridden: false, and keeps one inside it", () => {
		const committed = { heavy: { model: opus, accept: [opus, gpt], acceptOverridden: false } };
		const credentials = { anthropic: "ANTHROPIC_API_KEY", openai: "OPENAI_API_KEY" };
		const refused = plan(committed, credentials, { preferences: { heavy: { model: "openai/gpt-5.4-mini" } } });
		const flagged = plan(committed, credentials, { model: "openai/gpt-5.4-mini" });
		const kept = plan(committed, credentials, {
			preferences: { heavy: { model: gpt, fallbacks: ["openai/gpt-5.4-mini"] } },
		});

		expect(refused.tier("heavy")).toMatchObject({ status: "refused", by: "melian.local.yaml", outside: true });
		expect(refused.refusal("heavy")).toBe(
			"models.heavy.acceptOverridden is false, and melian.local.yaml puts it on openai/gpt-5.4-mini, which models.heavy.accept does not list",
		);
		expect(refused.warnings()).toEqual([
			`heavy, for correctness fails every check: ${refused.refusal("heavy")}`,
			fallbackWarning,
		]);
		expect(flagged.refusal("heavy")).toContain("--model puts it on openai/gpt-5.4-mini");
		// A fallback outside accept is dropped, so a failover never leaves policy either.
		expect(kept.tier("heavy")).toMatchObject({ status: "routed", models: [{ model: gpt }] });
		expect(kept.tier("heavy").outside).toBeUndefined();
		expect(kept.lineage("heavy")).toEqual({ model: gpt, wanted: opus, by: "melian.local.yaml", outside: false });
		expect(kept.refusal("heavy")).toBeUndefined();
	});

	it("judges a lens a preference file moved to another tier by its committed tier's policy", () => {
		const credentials = { anthropic: "ANTHROPIC_API_KEY", openai: "OPENAI_API_KEY" };
		const committed = { heavy: { model: opus, accept: [opus], acceptOverridden: false } };
		const moved = plan(committed, credentials, {
			preferences: { light: { model: "openai/gpt-5.4-mini" } },
			retier: { correctness: "light" },
		});
		const refusal = `lenses.correctness.tier moves it from heavy to light, and models.heavy.acceptOverridden is false; light runs openai/gpt-5.4-mini, which models.heavy.accept does not list`;
		const lineage = {
			model: "openai/gpt-5.4-mini",
			wanted: opus,
			by: "melian.local.yaml",
			moved: { by: "melian.local.yaml", from: "heavy", to: "light" },
			outside: true,
		};
		expect(moved.judge("correctness", "careful")).toEqual({ refusal, lineage });
		expect(moved.warnings()).toContain(`correctness fails: ${refusal}`);
		expect(moved.mark([{ name: "lens.correctness", status: "ran", level: "careful" }])[0]?.lineage).toEqual(lineage);
		// Without the guard, the move only records the lineage.
		const open = plan({ heavy: { model: opus } }, credentials, {
			preferences: { light: { model: "openai/gpt-5.4-mini" } },
			retier: { correctness: "light" },
		});
		expect(open.judge("correctness", "careful")).toEqual({ lineage });
		expect(open.warnings()).toContain(
			`correctness runs openai/gpt-5.4-mini, moved from heavy to light by melian.local.yaml, whose route is set by melian.local.yaml; the committed route wants ${opus}, and does not accept openai/gpt-5.4-mini`,
		);
	});

	it("runs a lens the committed files retiered on that tier, under that tier's own policy", () => {
		const credentials = { anthropic: "ANTHROPIC_API_KEY", openai: "OPENAI_API_KEY" };
		const resolved = plan(
			{ heavy: { model: opus, accept: [opus], acceptOverridden: false }, light: { model: gpt } },
			credentials,
			{ committedTiers: { correctness: "light" } },
		);
		expect(resolved.lenses.find((lens) => lens.name === "correctness")?.levels).toEqual([
			{ level: "quick", tier: "light" },
			{ level: "careful", tier: "light" },
			{ level: "deep", tier: "light" },
		]);
		// The committed files chose light, so heavy's guard does not reach it, and nothing left a committed route.
		expect(resolved.judge("correctness", "careful")).toEqual({});
	});

	it("records both what moved a lens and what routed the tier it moved to", () => {
		const credentials = { anthropic: "ANTHROPIC_API_KEY", openai: "OPENAI_API_KEY" };
		const flagged = plan({ heavy: { model: opus } }, credentials, { model: gpt, retier: { correctness: "light" } });
		expect(flagged.lenses.find((lens) => lens.name === "correctness")?.levels).toEqual([
			{ level: "quick", tier: "light", committed: "medium", by: "melian.local.yaml" },
			{ level: "careful", tier: "light", committed: "heavy", by: "melian.local.yaml" },
			{ level: "deep", tier: "light", committed: "heavy", by: "melian.local.yaml" },
		]);
		expect(flagged.judge("correctness", "careful").lineage).toEqual({
			model: gpt,
			wanted: opus,
			by: "--model",
			moved: { by: "melian.local.yaml", from: "heavy", to: "light" },
			outside: true,
		});
		const derived = plan(
			{ heavy: { model: opus }, light: { model: gpt } },
			{ "amazon-bedrock": "AWS_PROFILE" },
			{
				retier: { correctness: "light" },
			},
		);
		expect(derived.judge("correctness", "careful").lineage).toMatchObject({
			by: "derived",
			moved: { by: "melian.local.yaml", from: "heavy", to: "light" },
		});
	});

	describe("an accepted model with credentials comes before a fallback outside accept", () => {
		const bedrock = "amazon-bedrock/anthropic.claude-opus-5-5";
		const route = (extra: Partial<ModelRoute> = {}) => ({
			heavy: { model: opus, fallbacks: [gpt], accept: [opus, bedrock], ...extra },
		});
		const both = { openai: "OPENAI_API_KEY", "amazon-bedrock": "AWS_PROFILE" };

		it("under derive", () => {
			const resolved = plan(route(), both);
			expect(resolved.tier("heavy")).toMatchObject({
				status: "routed",
				models: [{ model: bedrock }, { model: gpt }],
			});
			expect(resolved.lineage("heavy")).toBeUndefined();
		});

		it("under acceptOverridden: false, which then drops the fallback", () => {
			const resolved = plan(route({ acceptOverridden: false }), both);
			expect(resolved.tier("heavy")).toMatchObject({ status: "routed", models: [{ model: bedrock }] });
		});

		it("under unavailable: fail, which fails only when no accepted model has credentials", () => {
			expect(plan(route({ unavailable: "fail" }), both).tier("heavy").models[0]?.model).toBe(bedrock);
			const onlyFallback = plan(route({ unavailable: "fail" }), { openai: "OPENAI_API_KEY" });
			expect(onlyFallback.tier("heavy")).toMatchObject({ status: "unavailable" });
		});
	});

	it("refuses a derived route outside accept where policy says acceptOverridden: false", () => {
		const resolved = plan({ heavy: { model: opus, acceptOverridden: false } }, { openai: "OPENAI_API_KEY" });
		expect(resolved.tier("heavy")).toMatchObject({ status: "refused", by: "derived" });
	});

	it("routes every lens tier, and only those, to --model", () => {
		const resolved = plan(
			{ heavy: { model: opus }, verifier: { model: opus } },
			{ anthropic: "ANTHROPIC_API_KEY", openai: "OPENAI_API_KEY" },
			{ model: gpt },
		);
		expect(resolved.routes()).toEqual({
			light: { model: gpt, fallbacks: [] },
			medium: { model: gpt, fallbacks: [] },
			heavy: { model: gpt, fallbacks: [] },
			verifier: { model: opus, fallbacks: [] },
		});
		expect(resolved.lineage("heavy")).toEqual({ model: gpt, wanted: opus, by: "--model", outside: true });
		// No committed route names light, so the flag leaves nothing.
		expect(resolved.lineage("light")).toBeUndefined();
	});

	it("warns for a tier the lenses run on that no file routes, naming the lenses", () => {
		const resolved = plan({}, { anthropic: "ANTHROPIC_API_KEY" }, { checks: ["lens.correctness", "lens.tests"] });
		expect(resolved.tier("heavy").status).toBe("unrouted");
		// Every lens runs at careful until triage chooses a level, so quick's medium tier needs no route yet.
		expect(resolved.warnings()).toEqual([
			"no model for heavy, for correctness and tests; set models.heavy.model in melian.local.yaml, or pass --model to review",
			fallbackWarning,
		]);
	});

	it("leaves a lens with lenses.<name>.enabled: false out of the plan", () => {
		const resolved = plan({}, {}, { checks: ["lens.correctness", "lens.tests"], disabled: ["tests"] });
		expect(resolved.lenses.map((lens) => lens.name)).toContain("correctness");
		expect(resolved.lenses.map((lens) => lens.name)).not.toContain("tests");
	});

	it("refuses a model that is not provider/model-id", () => {
		expect(() => plan({ heavy: { model: "opus" } }, {})).toThrow(ModelRoutingError);
		expect(() => plan({ verifier: { accept: ["opus"] } }, {})).toThrow(ModelRoutingError);
	});

	it("writes ESC and U+202E in a model that is not provider/model-id as visible escapes", () => {
		expect(() => plan({ heavy: { model: "opus\u001b[2J\u202eevil" } }, {})).toThrow(
			'models.heavy: "opus\\u001b[2J\\u202eevil" is not provider/model-id',
		);
	});
});

describe("a lens two folders define", () => {
	it("judges each variant by its own tier, so one on a refused tier fails and the other runs", async () => {
		const folder = temporaryDirectory();
		try {
			gitIn(folder, "init", "--quiet", "--initial-branch=main");
			writeFiles(folder, {
				"services/pay/.melian/lenses/correctness/LENS.md": lines(
					"---",
					"name: correctness",
					"extends: correctness",
					"tier: light",
					"---",
				),
				"services/pay/a.ts": lines("export {};"),
			});
			const variants = await Lens.load(folder, { kind: "worktree" }, ["a.ts", "services/pay/a.ts"]);
			const credentials = { anthropic: "ANTHROPIC_API_KEY", openai: "OPENAI_API_KEY" };
			const input: PlanInput = {
				config: { ...defaultConfig, models: { heavy: { model: opus }, light: { model: "openai/gpt-5.4-mini" } } },
				routes: {
					committed: { heavy: { model: opus }, light: { model: gpt, acceptOverridden: false } },
					overridden: { light: "melian.local.yaml" },
					lensTiers: {},
					retiered: {},
				},
				catalog,
				credentials,
				lenses: variants,
				checks: ["lens.correctness"],
			};
			const resolved = ReviewPlan.resolve(input);

			expect(resolved.lenses.filter((lens) => lens.name === "correctness").map((lens) => lens.scope)).toEqual([
				"",
				"services/pay",
			]);
			expect(resolved.judge("correctness", "careful", undefined, "").refusal).toBeUndefined();
			expect(resolved.judge("correctness", "careful", undefined, "services/pay").refusal).toContain(
				"models.light.acceptOverridden is false",
			);
			expect(resolved.warnings()).toContain(
				`light, for correctness in services/pay/ fails every check: ${resolved.refusal("light")}`,
			);
			const ran = new Map([
				[
					"correctness",
					[
						{ scope: "", level: "careful" as const, model: opus },
						{ scope: "services/pay", level: "careful" as const, model: "openai/gpt-5.4-mini" },
					],
				],
			]);
			const [record] = resolved.mark([{ name: "lens.correctness", status: "ran", level: "careful" }], ran);
			expect(record).toMatchObject({
				status: "failed",
				reason: expect.stringContaining("acceptOverridden is false"),
			});
		} finally {
			removeDirectory(folder);
		}
	});
});

describe("a resolved plan", () => {
	it("omits moved-lens lineage when no committed route was left", () => {
		const resolved = plan({ light: { model: gpt } }, { openai: "key" }, { retier: { correctness: "light" } });
		expect(resolved.judge("correctness", "careful")).toEqual({});
		expect(resolved.warnings()).toEqual([fallbackWarning, ownModelWarning]);
	});

	it("marks each lens record whose level's tier left the committed route, and only those", () => {
		const resolved = plan(
			{ heavy: { model: opus }, medium: { model: "anthropic/claude-sonnet-5-5" } },
			{ anthropic: "ANTHROPIC_API_KEY", openai: "OPENAI_API_KEY" },
			{ preferences: { heavy: { model: gpt } } },
		);
		const records = resolved.mark([
			{ name: "lens.correctness", status: "ran", level: "careful" },
			{ name: "lens.correctness", status: "ran", level: "quick" },
			{ name: "static.biome", status: "ran" },
		]);
		expect(records).toEqual([
			{
				name: "lens.correctness",
				status: "ran",
				level: "careful",
				lineage: { model: gpt, wanted: opus, by: "melian.local.yaml", outside: true },
			},
			{ name: "lens.correctness", status: "ran", level: "quick" },
			{ name: "static.biome", status: "ran" },
		]);
	});

	it("judges each lens record on the model it finished on, and fails one that finished outside a guarded accept", () => {
		const credentials = { anthropic: "ANTHROPIC_API_KEY", openai: "OPENAI_API_KEY" };
		const resolved = plan({ heavy: { model: opus, accept: [opus], acceptOverridden: false } }, credentials, {
			preferences: { light: { model: opus, fallbacks: ["openai/gpt-5.4-mini"] } },
			retier: { correctness: "light" },
		});
		// The first model of the moved lens's route is inside accept, so the plan lets it run.
		expect(resolved.judge("correctness", "careful").refusal).toBeUndefined();
		const record = { name: "lens.correctness", status: "ran", level: "careful" } as const;
		expect(
			resolved.mark(
				[record],
				new Map([["correctness", [{ scope: "", version: "root", level: "careful" as const, model: opus }]]]),
			),
		).toEqual([record]);
		const [fallback] = resolved.mark(
			[record],
			new Map([
				["correctness", [{ scope: "", version: "root", level: "careful" as const, model: "openai/gpt-5.4-mini" }]],
			]),
		);
		expect(fallback).toMatchObject({
			status: "failed",
			reason: expect.stringContaining("light runs openai/gpt-5.4-mini, which models.heavy.accept does not list"),
			lineage: {
				model: "openai/gpt-5.4-mini",
				wanted: opus,
				by: "melian.local.yaml",
				moved: { by: "melian.local.yaml", from: "heavy", to: "light" },
				outside: true,
			},
		});
	});

	it("marks only the recorded version and level when completed runs differ", () => {
		const resolved = plan(
			{ heavy: { model: opus, accept: [opus], acceptOverridden: false } },
			{ anthropic: "key", openai: "key" },
		);
		const record = { name: "lens.correctness", version: "root", level: "careful", status: "ran" } as const;
		expect(
			resolved.mark(
				[record],
				new Map([
					[
						"correctness",
						[
							{ scope: "", version: "root", level: "careful" as const, model: opus },
							{ scope: "", version: "root", level: "quick" as const, model: gpt },
						],
					],
				]),
			),
		).toEqual([record]);
	});

	it("prints each routed tier, each lens's levels, and every warning for doctor", () => {
		const resolved = plan(
			{ heavy: { model: opus, fallbacks: [gpt] }, medium: { model: "anthropic/claude-sonnet-5-5" } },
			{ anthropic: "ANTHROPIC_API_KEY" },
			{ checks: ["lens.correctness", "lens.tests"] },
		);
		expect(resolved.lines()).toEqual([
			...["light", "medium", "heavy", "decision", "verifier"].map((tier) => ({
				state: "ok",
				text: `${tier} thinking: unset; Pi default`,
			})),
			{ state: "ok", text: "medium: anthropic/claude-sonnet-5-5 with ANTHROPIC_API_KEY; routed by melian.yaml" },
			{ state: "ok", text: `heavy: ${opus} with ANTHROPIC_API_KEY; routed by melian.yaml` },
			{
				state: "warn",
				text: "verifier: anthropic/claude-opus-5-5, then anthropic/claude-sonnet-5-5; fallback from lens tiers",
			},
			{
				state: "ok",
				text: `correctness and tests: quick on medium (anthropic/claude-sonnet-5-5), careful on heavy (${opus}), deep on heavy (${opus})`,
			},
			{ state: "warn", text: fallbackWarning },
			{ state: "warn", text: `${sonnet} could be judged by ${sonnet} (its own model) if ${opus} fails` },
			{ state: "warn", text: `${opus} could be judged by ${opus} (its own model) if ${sonnet} fails` },
		]);
		expect(resolved.summary()).toBe(
			`Plan: ${fallbackWarning}\nPlan: ${sonnet} could be judged by ${sonnet} (its own model) if ${opus} fails\nPlan: ${opus} could be judged by ${opus} (its own model) if ${sonnet} fails\n`,
		);
	});

	it("names a provider only a level other than careful needs, since triage may choose it", () => {
		const resolved = plan(
			{ heavy: { model: opus }, medium: { model: gpt } },
			{ anthropic: "ANTHROPIC_API_KEY", openai: "OPENAI_API_KEY" },
		);
		// medium serves only quick, yet a review that triages a lens to quick calls it.
		expect(resolved.providers()).toEqual(["openai", "anthropic"]);
	});

	it("names the providers the review's lenses may call, and no other tier's", () => {
		const resolved = plan(
			{
				heavy: { model: opus, fallbacks: [gpt, "anthropic/claude-sonnet-5-5"] },
				verifier: { model: "openai/gpt-5.4-mini" },
			},
			{ anthropic: "ANTHROPIC_API_KEY", openai: "OPENAI_API_KEY" },
		);
		expect(resolved.providers()).toEqual(["anthropic", "openai"]);
		expect(plan({ verifier: { model: gpt } }, { openai: "OPENAI_API_KEY" }).providers()).toEqual(["openai"]);
	});

	it("escapes a model name from melian.yaml in every line it prints", () => {
		const forged = "openai/gpt-5.5\u001b]0;pwned\u0007";
		const resolved = plan({ heavy: { model: forged } }, { openai: "OPENAI_API_KEY" });
		const printed = [...resolved.lines().map(({ text }) => text), resolved.summary()].join("\n");
		expect(printed).toContain("\\u001b]0;pwned\\u0007");
		expect(printed).not.toContain("\u001b");
		expect(printed).not.toContain("\u0007");
	});

	it("survives its JSON", () => {
		const resolved = plan({ heavy: { model: opus } }, { "amazon-bedrock": "AWS_PROFILE" });
		const stored = JSON.parse(JSON.stringify(resolved));
		expect(ReviewPlan.from(stored).toJSON()).toEqual(resolved.toJSON());
		expect(ReviewPlan.from(stored).summary()).toBe(resolved.summary());
	});
});

describe("verifier routing", () => {
	it.each([true, false])("reports a verifier fallback that is the finder's own model, accepted %s", (accepted) => {
		const terra = "openai-codex/gpt-5.6-terra";
		const resolved = plan(
			{
				heavy: { model: terra },
				verifier: { model: opus, fallbacks: [terra], accept: accepted ? [terra] : [opus] },
			},
			{ anthropic: "key", openai: "key", "openai-codex": "Pi login" },
			{
				preferences: { verifier: { model: opus, fallbacks: [terra] } },
				catalog: [...catalog, model("openai-codex", "gpt-5.6-terra", "GPT-5.6 Terra", 2, 10)],
			},
		);
		expect(resolved.verifierRoute(terra).map(({ model }) => model)).toEqual([opus, terra]);
		const text = `${terra} could be judged by ${terra} (its own model) if ${opus} fails${accepted ? ", by the maintainer's choice" : ""}`;
		expect(resolved.lines()).toContainEqual({ state: accepted ? "ok" : "warn", text });
		expect(resolved.summary()).toContain(`Plan: ${text}\n`);
		expect(resolved.warnings().includes(text)).toBe(!accepted);
		expect(resolved.lines()).not.toContainEqual({ state: "warn", text: ownModelWarning });
		expect(ReviewPlan.from(resolved.toJSON()).lines()).toEqual(resolved.lines());
	});

	it("warns if one of two verifier fallbacks that are the finder's own model is unaccepted", () => {
		const bedrock = "amazon-bedrock/anthropic.claude-opus-5-5";
		const resolved = plan(
			{ heavy: { model: opus }, verifier: { model: gpt, fallbacks: [opus, bedrock], accept: [gpt, opus] } },
			{ anthropic: "key", openai: "key", "amazon-bedrock": "key" },
		);
		expect(resolved.lines()).toContainEqual({
			state: "warn",
			text: `${opus} could be judged by ${opus} and ${bedrock} (its own model) if ${gpt} fails`,
		});
	});

	it("says nothing when no verifier model is the finder's own, though one shares its family", () => {
		const resolved = plan(
			{ heavy: { model: gpt }, verifier: { model: "openai/gpt-5.4-mini", fallbacks: [opus] } },
			{ anthropic: "key", openai: "key" },
		);
		expect(resolved.verifierRoute(gpt).map(({ model }) => model)).toEqual(["openai/gpt-5.4-mini", opus]);
		expect(resolved.warnings()).toEqual([]);
		expect(resolved.summary()).toBe("");
		expect(resolved.lines().filter(({ text }) => text.includes("own model") || text.includes("finder's"))).toEqual(
			[],
		);
	});

	it("names the model the verifier tries first once the finder's own model moves last", () => {
		const resolved = plan(
			{ heavy: { model: gpt }, verifier: { model: gpt, fallbacks: [opus] } },
			{ anthropic: "key", openai: "key" },
		);
		expect(resolved.lines()).toContainEqual({
			state: "ok",
			text: `${gpt} could be judged by ${gpt} (its own model) if ${opus} fails, by the maintainer's choice`,
		});
	});

	it.each([true, false])("reports a finder fallback whose own model verifies, accepted %s", (accepted) => {
		const resolved = plan(
			{
				heavy: { model: gpt, fallbacks: [opus] },
				verifier: { model: sonnet, accept: accepted ? [sonnet, opus] : [sonnet] },
			},
			{ anthropic: "key", openai: "key" },
			{ preferences: { verifier: { model: opus, fallbacks: [] } } },
		);
		const text = `${opus} could be judged by ${opus} (its own model) if ${gpt} fails${accepted ? ", by the maintainer's choice" : ""}`;
		expect(resolved.lines()).toContainEqual({ state: accepted ? "ok" : "warn", text });
		expect(resolved.warnings().includes(text)).toBe(!accepted);
		expect(resolved.summary()).toContain(`Plan: ${text}\n`);
		expect(resolved.lines().some(({ text }) => text === ownModelWarning)).toBe(false);
	});

	it("names both failures when only the finder's fallback is the verifier's fallback", () => {
		const mini = "openai/gpt-5.4-mini";
		const resolved = plan(
			{ heavy: { model: gpt, fallbacks: [opus] }, verifier: { model: mini, fallbacks: [opus] } },
			{ anthropic: "key", openai: "key" },
		);
		expect(resolved.lines()).toContainEqual({
			state: "ok",
			text: `${opus} could be judged by ${opus} (its own model) if ${mini} fails and ${gpt} fails, by the maintainer's choice`,
		});
	});

	it("names every finder model ahead of a finder third in its route", () => {
		const mini = "openai/gpt-5.4-mini";
		const resolved = plan(
			{ heavy: { model: opus, fallbacks: [mini, gpt] }, verifier: { model: gpt } },
			{ anthropic: "key", openai: "key" },
		);
		expect(resolved.lines()).toContainEqual({
			state: "ok",
			text: `${gpt} could be judged by ${gpt} (its own model) if ${opus} fails and ${mini} fails, by the maintainer's choice`,
		});
	});

	it("accepts a Terra-only verifier override under the repository's committed policy", async () => {
		const fixture = temporaryDirectory();
		try {
			gitIn(fixture, "init", "--quiet", "--initial-branch=main");
			writeFiles(fixture, {
				"melian.yaml": readFileSync(new URL("../../../melian.yaml", import.meta.url), "utf8"),
			});
			const loaded = await loadConfig(fixture, { kind: "worktree" }, ".");
			const terra = "openai-codex/gpt-5.6-terra";
			const resolved = ReviewPlan.resolve({
				config: {
					...loaded.config,
					models: { ...loaded.config.models, verifier: { model: terra, fallbacks: [] } },
				},
				routes: { ...loaded.routes, overridden: { verifier: "verifier override" } },
				catalog: [
					...catalog,
					model("openai-codex", "gpt-6.1-sol", "GPT-6.1 Sol", 4, 20),
					model("openai-codex", "gpt-5.6-terra", "GPT-5.6 Terra", 2, 10),
				],
				credentials: { "openai-codex": "Pi login" },
				lenses,
				checks: ["lens.correctness"],
			});
			expect(resolved.verifierRoute("openai-codex/gpt-6.1-sol")).toEqual([
				{ model: terra, credential: "Pi login", name: "GPT-5.6 Terra", family: "gpt" },
			]);
			expect(resolved.verifierLineage(terra)).toEqual({
				model: terra,
				wanted: "anthropic/claude-sonnet-5-5",
				by: "verifier override",
				outside: false,
			});
			const notice = "the verifier is the finder's own model by the maintainer's choice";
			expect(resolved.lines()).toContainEqual({ state: "ok", text: notice });
			expect(resolved.warnings()).not.toContain(notice);
			expect(resolved.warnings()).not.toContain(ownModelWarning);
		} finally {
			removeDirectory(fixture);
		}
	});

	it.each([true, false])(
		"reports the finder's own model verifying at a non-default verified level, accepted %s",
		(accepted) => {
			const correctness = lenses.find((lens) => lens.name === "correctness")!;
			const mixed = Lens.from({
				...correctness.toJSON(),
				levels: { ...correctness.levels, quick: { ...correctness.level("quick"), verify: true } },
			});
			const resolved = plan(
				{
					heavy: { model: opus },
					medium: { model: gpt },
					verifier: { model: opus, accept: accepted ? [opus, gpt] : [opus] },
				},
				{ anthropic: "key", openai: "key" },
				{
					preferences: { verifier: { model: gpt, fallbacks: [] } },
					lenses: [mixed],
				},
			);
			const text = accepted
				? "the verifier is the finder's own model by the maintainer's choice"
				: "some verification candidates would be judged by their finder's own model";
			expect(resolved.lines()).toContainEqual({ state: accepted ? "ok" : "warn", text });
			expect(resolved.summary()).toContain(`Plan: ${text}\n`);
			expect(resolved.warnings().includes(text)).toBe(!accepted);
			expect(ReviewPlan.from(resolved.toJSON()).lines()).toContainEqual({ state: accepted ? "ok" : "warn", text });
		},
	);

	it("includes an unverified non-default level among potential finders", () => {
		const resolved = plan(
			{ heavy: { model: opus }, medium: { model: gpt }, verifier: { model: gpt } },
			{ anthropic: "key", openai: "key" },
		);
		expect(resolved.lines()).toContainEqual({
			state: "ok",
			text: "the verifier is the finder's own model by the maintainer's choice",
		});
	});

	it.each([true, false])("counts all levels when no selectable level verifies, accepted %s", (accepted) => {
		const unverified = lenses.map((lens) =>
			Lens.from({
				...lens.toJSON(),
				levels: {
					...Object.fromEntries(
						lens.declaredLevels().map((level) => [level, { ...lens.level(level), verify: false }]),
					),
					careful: { ...lens.level("careful"), verify: false },
				},
			}),
		);
		const resolved = plan(
			{
				heavy: { model: gpt },
				medium: { model: gpt },
				verifier: { model: opus, accept: accepted ? [opus, gpt] : [opus] },
			},
			{ openai: "key" },
			{
				lenses: unverified,
				preferences: { verifier: { model: gpt, fallbacks: [] } },
			},
		);
		const text = accepted ? "the verifier is the finder's own model by the maintainer's choice" : ownModelWarning;
		expect(resolved.lines()).toContainEqual({ state: accepted ? "ok" : "warn", text });
		expect(resolved.summary()).toContain(`Plan: ${text}\n`);
		expect(resolved.warnings().includes(text)).toBe(!accepted);
		expect(ReviewPlan.from(resolved.toJSON()).lines()).toContainEqual({ state: accepted ? "ok" : "warn", text });
	});

	it.each([true, false])("ignores extra verification flags in stored levels: %s", (verify) => {
		const stored = plan(
			{ heavy: { model: opus }, medium: { model: gpt }, verifier: { model: gpt } },
			{ anthropic: "key", openai: "key" },
		).toJSON();
		for (const lens of stored.lenses) lens.levels = lens.levels.map((level) => ({ ...level, verify }));
		expect(ReviewPlan.from(stored).lines()).toContainEqual({
			state: "ok",
			text: "the verifier is the finder's own model by the maintainer's choice",
		});
	});

	it("warns when the finder's own model is a fallback outside the accepted route", () => {
		const resolved = plan(
			{ heavy: { model: opus }, verifier: { model: sonnet, accept: [sonnet], fallbacks: [opus] } },
			{ anthropic: "key" },
		);
		expect(resolved.verifierRoute(opus).map(({ model }) => model)).toEqual([sonnet, opus]);
		expect(resolved.warnings()).toContain(`${opus} could be judged by ${opus} (its own model) if ${sonnet} fails`);
	});

	it("warns on a stored route of the finder's own model without acceptance policy", () => {
		const stored = plan(
			{ heavy: { model: gpt }, medium: { model: gpt }, verifier: { model: gpt } },
			{ openai: "key" },
		).toJSON();
		delete stored.tiers.find(({ tier }) => tier === "verifier")!.accept;
		const resolved = ReviewPlan.from(stored);
		expect(resolved.lines()).toContainEqual({ state: "warn", text: ownModelWarning });
		expect(resolved.warnings()).toContain(ownModelWarning);
	});

	it.each([true, false])(
		"judges a Codex override to the finder's own model against policy acceptance %s",
		(accepted) => {
			const terra = "openai-codex/gpt-5.6-terra";
			const resolved = plan(
				{ heavy: { model: terra }, verifier: { model: opus, accept: accepted ? [opus, terra] : [opus] } },
				{ "openai-codex": "Pi login" },
				{
					preferences: { verifier: { model: terra, fallbacks: [] } },
					catalog: [...catalog, model("openai-codex", "gpt-5.6-terra", "GPT-5.6 Terra", 2, 10)],
				},
			);
			expect(resolved.verifierLineage(terra)?.outside).toBe(!accepted);
			const notice = "the verifier is the finder's own model by the maintainer's choice";
			expect(resolved.lines()).toContainEqual({
				state: accepted ? "ok" : "warn",
				text: accepted ? notice : ownModelWarning,
			});
			expect(resolved.summary()).toContain(`Plan: ${accepted ? notice : ownModelWarning}\n`);
			expect(resolved.warnings().includes(ownModelWarning)).toBe(!accepted);
			expect(resolved.warnings()).not.toContain(notice);
		},
	);

	it("recognises the finder's own model under Bedrock's and OpenRouter's names, and moves both last", () => {
		const resolved = plan(
			{
				heavy: { model: opus },
				verifier: {
					accept: ["amazon-bedrock/us.anthropic.claude-opus-5-5", "openrouter/anthropic/claude-opus-5.5", gpt],
				},
			},
			{ anthropic: "key", "amazon-bedrock": "key", openrouter: "key", openai: "key" },
		);
		expect(resolved.verifierRoute(opus).map((model) => [model.model, model.name])).toEqual([
			[gpt, "GPT-5.5"],
			["amazon-bedrock/us.anthropic.claude-opus-5-5", "Claude Opus 5.5 (US)"],
			["openrouter/anthropic/claude-opus-5.5", "Anthropic: Claude Opus 5.5"],
		]);
		expect(resolved.lines()).toContainEqual({
			state: "ok",
			text: `${opus} could be judged by amazon-bedrock/us.anthropic.claude-opus-5-5 and openrouter/anthropic/claude-opus-5.5 (its own model) if ${gpt} fails, by the maintainer's choice`,
		});
	});

	it("moves the finder's own model behind another model of its family, and prints a notice", () => {
		const resolved = plan(
			{ heavy: { model: opus }, verifier: { model: opus, fallbacks: [sonnet] } },
			{ anthropic: "key" },
		);
		expect(resolved.verifierRoute(opus).map((model) => model.model)).toEqual([sonnet, opus]);
		expect(resolved.warnings()).not.toContain(ownModelWarning);
		expect(resolved.lines()).toContainEqual({
			state: "ok",
			text: `${opus} could be judged by ${opus} (its own model) if ${sonnet} fails, by the maintainer's choice`,
		});
	});

	it("falls back heavy then medium then light, the finder's own model last, with lineage", () => {
		const resolved = plan({ heavy: { model: opus }, medium: { model: gpt } }, { anthropic: "key", openai: "key" });
		expect(resolved.verifierRoute(opus).map((model) => model.model)).toEqual([gpt, opus]);
		expect(resolved.verifierLineage(gpt)?.by).toBe("lens tiers");
	});

	it("refuses an explicit verifier route without credentials and warns doctor", () => {
		const resolved = plan(
			{ heavy: { model: opus }, verifier: { model: opus } },
			{ anthropic: "key" },
			{ preferences: { verifier: { model: gpt } } },
		);
		expect(resolved.tier("verifier")).toMatchObject({
			status: "uncredentialed",
			reason: `none of ${gpt} has credentials`,
		});
		expect(resolved.verifierRoute(opus)).toEqual([]);
		expect(resolved.refusal("verifier")).toBe(`none of ${gpt} has credentials`);
		expect(resolved.lineage("verifier")).toEqual({
			model: gpt,
			wanted: opus,
			by: "melian.local.yaml",
			outside: true,
		});
		expect(resolved.warnings()).toContain(`verifier fails: none of ${gpt} has credentials`);
		expect(resolved.warnings()).not.toContain(fallbackWarning);
		expect(resolved.warnings()).not.toContain(ownModelWarning);
		expect(resolved.lines()).toContainEqual({
			state: "warn",
			text: `verifier fails: none of ${gpt} has credentials`,
		});
	});
	it("fails closed instead of falling back when verifier policy refuses", () => {
		const resolved = plan(
			{ heavy: { model: gpt }, verifier: { model: opus, unavailable: "fail" } },
			{ openai: "key" },
		);
		expect(resolved.refusal("verifier")).toContain("unavailable is fail");
		expect(resolved.verifierRoute(gpt)).toEqual([]);
	});
});

describe("the verifier's route order", () => {
	it("verifies with a route whose one model is the finder's own, and notes it", () => {
		const resolved = plan({ heavy: { model: opus }, verifier: { model: opus } }, { anthropic: "key" });
		expect(resolved.verifierRoute(opus).map(({ model }) => model)).toEqual([opus]);
		expect(resolved.lines()).toContainEqual({
			state: "ok",
			text: "the verifier is the finder's own model by the maintainer's choice",
		});
	});

	it("counts the finder's model under another provider's name as the finder's own", () => {
		const bedrock = "amazon-bedrock/us.anthropic.claude-opus-5-5";
		const resolved = plan(
			{ heavy: { model: bedrock }, verifier: { model: opus, fallbacks: [sonnet, gpt] } },
			{ anthropic: "key", "amazon-bedrock": "key", openai: "key" },
		);
		expect(resolved.verifierRoute(bedrock).map(({ model }) => model)).toEqual([sonnet, gpt, opus]);
		const openrouter = "openrouter/anthropic/claude-opus-5.5";
		const routed = plan(
			{ heavy: { model: openrouter }, verifier: { model: opus, fallbacks: [sonnet, gpt] } },
			{ anthropic: "key", openrouter: "key", openai: "key" },
		);
		expect(routed.verifierRoute(openrouter).map(({ model }) => model)).toEqual([sonnet, gpt, opus]);
	});

	it("notes a failover that ends on the finder's own model", () => {
		const resolved = plan(
			{ heavy: { model: opus }, verifier: { model: sonnet, fallbacks: [opus] } },
			{ anthropic: "key" },
		);
		expect(resolved.verifierRoute(opus).map(({ model }) => model)).toEqual([sonnet, opus]);
		const text = `${opus} could be judged by ${opus} (its own model) if ${sonnet} fails, by the maintainer's choice`;
		expect(resolved.lines()).toContainEqual({ state: "ok", text });
		expect(resolved.summary()).toContain(`Plan: ${text}\n`);
	});

	it("keeps each candidate's own thinking level when the finder's model moves last", () => {
		const resolved = plan(
			{
				heavy: { model: opus },
				verifier: {
					model: opus,
					thinking: "high",
					fallbacks: [
						{ model: sonnet, thinking: "low" },
						{ model: gpt, thinking: "medium" },
					],
				},
			},
			{ anthropic: "key", openai: "key" },
		);
		expect(resolved.verifierRoute(opus).map(({ model, thinking }) => ({ model, thinking }))).toEqual([
			{ model: sonnet, thinking: "low" },
			{ model: gpt, thinking: "medium" },
			{ model: opus, thinking: undefined },
		]);
	});
});

describe("a route naming a model the catalogue does not hold", () => {
	const credentials = { anthropic: "ANTHROPIC_API_KEY", openai: "OPENAI_API_KEY" };

	it("warns, naming the file and the model, for a misspelt model ID in melian.yaml", () => {
		const resolved = plan({ heavy: { model: "anthropic/claude-opus-5-55", fallbacks: [gpt] } }, credentials);
		expect(resolved.tier("heavy")).toMatchObject({ status: "routed", models: [{ model: gpt }] });
		const text =
			"heavy: anthropic/claude-opus-5-55, set by melian.yaml, is not a model the catalogue holds; a newer pi-ai may hold it";
		expect(resolved.warnings()).toContain(text);
		expect(resolved.warnings()).toContain(
			`heavy runs ${gpt}, which the committed route accepts, since anthropic/claude-opus-5-55 is not in the catalogue`,
		);
		expect(resolved.lines()).toContainEqual({ state: "warn", text });
		expect(resolved.summary()).toContain(`Plan: ${text}\n`);
	});

	it("also names the provider when the catalogue holds none of that name", () => {
		const old = "azure-openai-responses/gpt-5.5";
		const resolved = plan({ heavy: { model: old, fallbacks: [opus] } }, credentials);
		expect(resolved.warnings()).toContain(
			`heavy: ${old}, set by melian.yaml, is not a model the catalogue holds; it knows no provider azure-openai-responses`,
		);
	});

	it("warns for an unknown model inside accept", () => {
		const resolved = plan({ heavy: { model: opus, accept: [opus, "openai/gpt-9"] } }, credentials);
		expect(resolved.warnings()).toContain(
			"heavy: openai/gpt-9, set by melian.yaml, is not a model the catalogue holds; a newer pi-ai may hold it",
		);
	});

	it("names the preference file that set an unknown fallback, and says it once", () => {
		const resolved = plan({ heavy: { model: opus } }, credentials, {
			preferences: { heavy: { fallbacks: ["openai/gpt-9"] } },
		});
		const hits = resolved.warnings().filter((line) => line.includes("openai/gpt-9"));
		expect(hits).toEqual([expect.stringContaining("set by melian.local.yaml")]);
	});

	it("names --model for an unknown model the flag routes a lens tier to", () => {
		const resolved = plan({ heavy: { model: opus } }, credentials, { model: "anthropic/typo" });
		expect(resolved.warnings()).toContain(
			"medium: anthropic/typo, set by --model, is not a model the catalogue holds; a newer pi-ai may hold it",
		);
	});

	it("names melian.yaml for an unknown committed model when a preference file changed only the fallbacks", () => {
		const resolved = plan({ heavy: { model: "anthropic/typo", fallbacks: [gpt] } }, credentials, {
			preferences: { heavy: { fallbacks: ["openai/gpt-9"] } },
		});
		expect(resolved.tier("heavy").unknown).toEqual([
			{ model: "anthropic/typo", by: "melian.yaml" },
			{ model: "openai/gpt-9", by: "melian.local.yaml" },
		]);
	});

	it("names melian.yaml for a committed model and fallback that accept does not list", () => {
		const resolved = plan(
			{ heavy: { model: "anthropic/typo", fallbacks: ["openai/gpt-8"], accept: [opus, "openai/gpt-7"] } },
			credentials,
			{ preferences: { heavy: { fallbacks: ["openai/gpt-8", "openai/gpt-9", "openai/gpt-7"] } } },
		);
		expect(resolved.tier("heavy").unknown).toEqual([
			{ model: "anthropic/typo", by: "melian.yaml" },
			{ model: "openai/gpt-8", by: "melian.yaml" },
			{ model: "openai/gpt-9", by: "melian.local.yaml" },
			{ model: "openai/gpt-7", by: "melian.yaml" },
		]);
	});

	it("says nothing for a catalogue marked partial", () => {
		const resolved = plan({ heavy: { model: "anthropic/typo" } }, credentials, { partialCatalog: true });
		expect(resolved.tier("heavy").unknown).toBeUndefined();
		expect(resolved.warnings().filter((line) => line.includes("catalogue"))).toEqual([]);
	});

	it("lists each distinct unknown name, and keeps no list when there is none", () => {
		const two = plan({ heavy: { model: opus, fallbacks: ["openai/gpt-8", "openai/gpt-9"] } }, credentials);
		expect(two.tier("heavy").unknown).toEqual([
			{ model: "openai/gpt-8", by: "melian.yaml" },
			{ model: "openai/gpt-9", by: "melian.yaml" },
		]);
		const none = plan({ heavy: { model: opus } }, credentials);
		expect(Object.hasOwn(none.tier("heavy"), "unknown")).toBe(false);
	});

	it("escapes the model name", () => {
		const resolved = plan({ heavy: { model: opus, fallbacks: ["openai/x\u001b[31my"] } }, credentials);
		const [line] = resolved.warnings().filter((each) => each.includes("openai/x"));
		expect(line).not.toContain("\u001b");
	});

	it("says nothing when every route model is in the catalogue", () => {
		const resolved = plan({ heavy: { model: opus, fallbacks: [gpt] } }, credentials);
		expect(resolved.warnings().filter((line) => line.includes("catalogue"))).toEqual([]);
	});

	it("reads a plan stored before the plan kept them as having none", () => {
		const stored = plan({ heavy: { model: opus } }, credentials).toJSON();
		expect(
			ReviewPlan.from(stored)
				.warnings()
				.filter((line) => line.includes("catalogue")),
		).toEqual([]);
	});
});

it("records removing the effective route's thinking under committed policy", () => {
	const committed = { heavy: { model: opus, thinking: "high" as const, acceptOverridden: false } };
	const resolved = ReviewPlan.resolve({
		config: { ...defaultConfig, models: {} },
		routes: { committed, overridden: {}, lensTiers: {}, retiered: {} },
		catalog,
		credentials: { anthropic: "test" },
		lenses: [],
		checks: [],
	});
	expect(resolved.tier("heavy").thinkingOverride).toStrictEqual({
		level: "unset",
		wanted: "high",
		by: "melian.yaml",
	});
	expect(resolved.refusal("heavy")).toBe(
		"models.heavy.acceptOverridden is false, and melian.yaml sets thinking unset; committed policy wants high",
	);
});

it("records thinking on a route with no committed tier", () => {
	const resolved = ReviewPlan.resolve({
		config: { ...defaultConfig, models: { heavy: { model: opus, thinking: "high" } } },
		routes: { committed: {}, overridden: {}, lensTiers: {}, retiered: {} },
		catalog,
		credentials: { anthropic: "test" },
		lenses: [],
		checks: [],
	});
	expect(resolved.tier("heavy").thinkingOverride).toStrictEqual({
		level: "high",
		wanted: "unset",
		by: "melian.yaml",
	});
});

it("omits absent wanted and thinking fields from fallback lineage", () => {
	const resolved = plan({ heavy: { model: opus } }, { anthropic: "test" });
	expect(resolved.verifierLineage(opus)).toStrictEqual({ model: opus, by: "lens tiers", outside: false });
	const accepted = plan(
		{ verifier: { accept: [opus] } },
		{ anthropic: "test", openai: "test" },
		{ preferences: { verifier: { model: gpt } } },
	);
	expect(accepted.verifierLineage(gpt)).toStrictEqual({
		model: gpt,
		by: "melian.local.yaml",
		outside: true,
	});
});

it("explains a retiered lens's model refusal when neither tier sets thinking", () => {
	const resolved = plan(
		{ heavy: { model: opus, acceptOverridden: false }, light: { model: gpt } },
		{ anthropic: "test", openai: "test" },
		{ retier: { correctness: "light" } },
	);
	expect(resolved.judge("correctness", "careful").refusal).toBe(
		`lenses.correctness.tier moves it from heavy to light, and models.heavy.acceptOverridden is false; light runs ${gpt}, which models.heavy.accept does not list`,
	);
});

describe("a retiered lens under a guarded tier whose fallback names a level", () => {
	const heavy: ModelRoute = {
		model: gpt,
		thinking: "low",
		fallbacks: [{ model: opus, thinking: "medium" }],
		accept: [gpt, opus],
		acceptOverridden: false,
	};

	it("refuses a tier at the same level that runs the guarded fallback at another level than its committed entry", () => {
		const resolved = plan(
			{ heavy, light: { model: gpt, thinking: "low", fallbacks: [opus] } },
			{ anthropic: "test" },
			{ retier: { correctness: "light" } },
		);
		expect(resolved.judge("correctness", "careful").refusal).toMatch(
			/^models\.heavy\.acceptOverridden is false, and .* runs anthropic\/claude-opus-5-5 at thinking low; committed policy wants medium$/,
		);
	});

	it("refuses a tier at the same level whose fallback names a level above the one its committed route runs it at", () => {
		const resolved = plan(
			{
				heavy: { ...heavy, fallbacks: [opus] },
				light: { model: gpt, thinking: "low", fallbacks: [{ model: opus, thinking: "high" }] },
			},
			{ anthropic: "test" },
			{ retier: { correctness: "light" } },
		);
		expect(resolved.judge("correctness", "careful").refusal).toMatch(/at thinking high; committed policy wants low$/);
	});

	it("writes a control character in the fallback's name as a visible escape in each refusal", () => {
		const id = "claude-opus\u001b]8;;x\u0007\u202e";
		const hostile = `anthropic/${id}`;
		const options = { catalog: [...catalog, model("anthropic", id, "Hostile", 4, 20)] };
		const guarded: ModelRoute = {
			model: gpt,
			thinking: "low",
			fallbacks: [{ model: hostile, thinking: "medium" }],
			accept: [gpt, hostile],
			acceptOverridden: false,
		};
		const levelled: ModelRoute = { ...guarded, fallbacks: [{ model: hostile, thinking: "high" }] };
		const refusals = [
			plan({ heavy: guarded }, { anthropic: "test" }, { ...options, preferences: { heavy: levelled } }).refusal(
				"heavy",
			),
			plan(
				{ heavy: guarded, light: { model: gpt, thinking: "low", fallbacks: [hostile] } },
				{ anthropic: "test" },
				{ ...options, retier: { correctness: "light" } },
			).judge("correctness", "careful").refusal,
		];
		for (const refusal of refusals) {
			expect(refusal).toContain(String.raw`claude-opus\u001b]8;;x\u0007\u202e at thinking`);
			expect(refusal).not.toMatch(/[\u001b\u0007\u202e]/);
		}
	});

	// Round on #536, 01753db6: light's own override, low to medium, decided the judgement, though heavy runs opus at medium.
	it("runs a tier a preference relevelled when the guarded fallback lands at its committed level", () => {
		const light: ModelRoute = { model: gpt, thinking: "low", fallbacks: [{ model: opus, thinking: "low" }] };
		const resolved = plan(
			{ heavy, light },
			{ anthropic: "test" },
			{
				retier: { correctness: "light" },
				preferences: { light: { ...light, fallbacks: [{ model: opus, thinking: "medium" }] } },
			},
		);
		expect(resolved.judge("correctness", "careful", opus).refusal).toBeUndefined();
	});

	it("still refuses a tier a preference relevelled when the guarded fallback lands off its committed level", () => {
		const light: ModelRoute = { model: gpt, thinking: "low", fallbacks: [{ model: opus, thinking: "medium" }] };
		const resolved = plan(
			{ heavy, light },
			{ anthropic: "test" },
			{
				retier: { correctness: "light" },
				preferences: { light: { ...light, fallbacks: [{ model: opus, thinking: "high" }] } },
			},
		);
		expect(resolved.judge("correctness", "careful", opus).refusal).toBe(
			`models.heavy.acceptOverridden is false, and melian.local.yaml runs ${opus} at thinking high; committed policy wants medium`,
		);
	});

	it("runs a tier at the same level that gives the guarded fallback its committed level", () => {
		const resolved = plan(
			{ heavy, light: { model: gpt, thinking: "low", fallbacks: [{ model: opus, thinking: "medium" }] } },
			{ anthropic: "test" },
			{ retier: { correctness: "light" } },
		);
		expect(resolved.judge("correctness", "careful").refusal).toBeUndefined();
	});
});

describe("a tier's refusal", () => {
	it("refuses only a tier policy fails, or a verifier without credentials", () => {
		const resolved = plan(
			{ heavy: { model: "nowhere/opus" }, verifier: { model: "nowhere/judge" } },
			{ openai: "key" },
		);
		expect(resolved.tier("light").status).toBe("unrouted");
		expect(resolved.refusal("light")).toBeUndefined();
		expect(resolved.tier("heavy").status).toBe("uncredentialed");
		expect(resolved.refusal("heavy")).toBeUndefined();
		expect(resolved.refusal("verifier")).toBe("none of nowhere/judge has credentials");
	});

	it("names the committed route a guarded lens left, on a model its route does not list", () => {
		const resolved = plan({ heavy: { model: opus, accept: [opus], acceptOverridden: false } }, { anthropic: "key" });
		const [record] = resolved.mark(
			[{ name: "lens.correctness", status: "ran", level: "careful" }],
			new Map([["correctness", [{ scope: "", version: "v", level: "careful" as const, model: gpt }]]]),
		);
		expect(record).toMatchObject({
			status: "failed",
			reason: `models.heavy.acceptOverridden is false, and its route puts it on ${gpt}, which models.heavy.accept does not list`,
		});
	});
});

describe("a lens route", () => {
	const both = { anthropic: "ANTHROPIC_API_KEY", openai: "OPENAI_API_KEY" };
	const mini = "openai/gpt-5.4-mini";
	const levels = (resolved: ReviewPlan) => resolved.lenses.find((lens) => lens.name === "correctness")?.levels;

	it("runs every level on the route, so a routed lens whose own tiers are unrouted runs and draws no tier warning", () => {
		const resolved = plan({}, { openai: "OPENAI_API_KEY" }, { lensRoutes: { correctness: { model: gpt } } });
		expect(levels(resolved)).toEqual([
			{ level: "quick", tier: "medium", route: true },
			{ level: "careful", tier: "heavy", route: true },
			{ level: "deep", tier: "heavy", route: true },
		]);
		expect(resolved.lensRoute("correctness", "")).toEqual({
			lens: "correctness",
			scope: "",
			status: "routed",
			models: [{ model: gpt, credential: "OPENAI_API_KEY", name: "GPT-5.5", family: "gpt" }],
			wanted: gpt,
			accept: [gpt],
		});
		expect(resolved.lensRoute("correctness", "services")).toBeUndefined();
		expect(resolved.lensRoute("tests", "")).toBeUndefined();
		expect(resolved.judge("correctness", "careful")).toEqual({});
		expect(resolved.warnings()).toEqual([fallbackWarning]);
		expect(resolved.routes()).toEqual({});
		expect(resolved.providers()).toEqual(["openai"]);
		expect(resolved.lines().some(({ text }) => text.includes("route thinking"))).toBe(false);
	});

	it("reads no Object.prototype member for a lens named constructor when another lens's route comes from a preference", () => {
		const correctness = lenses.find((lens) => lens.name === "correctness")!;
		const named = Lens.from({ ...correctness.toJSON(), name: "constructor" });
		const resolved = plan({}, both, {
			lenses: [named, correctness],
			checks: ["lens.constructor", "lens.correctness"],
			lensRoutes: { constructor: { model: gpt } },
			lensRoutePreferences: { correctness: { model: opus, thinking: "high" } },
		});
		expect(resolved.lensRoute("constructor", "")).toEqual({
			lens: "constructor",
			scope: "",
			status: "routed",
			models: [{ model: gpt, credential: "OPENAI_API_KEY", name: "GPT-5.5", family: "gpt" }],
			wanted: gpt,
			accept: [gpt],
		});
		expect(resolved.lenses.find((lens) => lens.name === "constructor")?.levels).toEqual([
			{ level: "quick", tier: "medium", route: true },
			{ level: "careful", tier: "heavy", route: true },
			{ level: "deep", tier: "heavy", route: true },
		]);
		expect(resolved.lensRoute("correctness", "")).toMatchObject({
			thinking: "high",
			thinkingBy: "melian.local.yaml",
			by: "melian.local.yaml",
		});
		expect(() => structuredClone(resolved.toJSON())).not.toThrow();
	});

	it("prints a route line, each level on the route, and the route's thinking for doctor", () => {
		const resolved = plan({}, both, { lensRoutes: { correctness: { model: gpt, thinking: "high" } } });
		const texts = resolved.lines().map(({ text }) => text);
		expect(texts).toContain("correctness route thinking: high; set by melian.yaml");
		expect(texts).toContain(`correctness route: ${gpt} with OPENAI_API_KEY; routed by melian.yaml`);
		expect(texts).toContain(
			`correctness: quick on lens route (${gpt}), careful on lens route (${gpt}), deep on lens route (${gpt})`,
		);
		expect(resolved.lensRoute("correctness", "")).toMatchObject({ thinking: "high", thinkingBy: "melian.yaml" });
	});

	it("says a lens route has no credentials, naming the lens", () => {
		const resolved = plan({}, { nowhere: "NOWHERE_KEY" }, { lensRoutes: { correctness: { model: gpt } } });
		expect(resolved.lensRoute("correctness", "")?.status).toBe("uncredentialed");
		expect(resolved.warnings()).toContain(
			`correctness route: none of ${gpt} has credentials; log in with pi, set the provider's API key, or add a credential to melian.secrets.yaml`,
		);
		expect(resolved.providers()).toEqual([]);
		expect(resolved.lines().some(({ text }) => text.includes("; routed by"))).toBe(false);
		expect(resolved.lines()).toContainEqual({
			state: "ok",
			text: "correctness: quick on lens route (no model), careful on lens route (no model), deep on lens route (no model)",
		});
	});

	it("inherits a guarded tier's acceptOverridden and unavailable from the tiers its levels declare, unless it states its own", () => {
		const guarded = { heavy: { model: opus, accept: [opus], unavailable: "fail" as const, acceptOverridden: false } };
		const inherited = plan(
			guarded,
			{ anthropic: "ANTHROPIC_API_KEY" },
			{ lensRoutes: { correctness: { model: gpt } } },
		);
		expect(inherited.lensRoute("correctness", "")).toMatchObject({
			status: "unavailable",
			acceptOverridden: false,
			reason: `none of ${gpt}, which lenses.correctness.route accepts, has credentials, and lenses.correctness.route.unavailable is fail`,
		});
		expect(inherited.judge("correctness", "careful").refusal).toBe(inherited.lensRoute("correctness", "")!.reason);
		expect(inherited.warnings()).toContain(
			`correctness route fails every check: ${inherited.lensRoute("correctness", "")!.reason}`,
		);
		expect(inherited.warnings().some((text) => text.startsWith("correctness fails at"))).toBe(false);
		const own = plan(guarded, both, {
			model: opus,
			lensRoutes: { correctness: { model: gpt, acceptOverridden: true, unavailable: "derive" } },
		});
		expect(own.lensRoute("correctness", "")).toMatchObject({ status: "routed", by: "--model" });
		expect(own.lensRoute("correctness", "")?.acceptOverridden).toBeUndefined();
	});

	it("inherits no guard from a tier none of its levels declares", () => {
		const resolved = plan({ light: { model: opus, accept: [opus], acceptOverridden: false } }, both, {
			model: opus,
			lensRoutes: { correctness: { model: gpt } },
		});
		expect(resolved.lensRoute("correctness", "")).toMatchObject({ status: "routed", by: "--model" });
	});

	it("replaces every lens route with --model, and a guarded route refuses it unless its accept lists the model", () => {
		const open = plan({}, both, { model: opus, lensRoutes: { correctness: { model: gpt } } });
		expect(open.lensRoute("correctness", "")?.models.map(({ model }) => model)).toEqual([opus]);
		expect(open.judge("correctness", "careful").lineage).toEqual({
			model: opus,
			wanted: gpt,
			by: "--model",
			outside: true,
		});
		const guarded = plan({}, both, {
			model: opus,
			lensRoutes: { correctness: { model: gpt, acceptOverridden: false } },
		});
		expect(guarded.judge("correctness", "careful").refusal).toBe(
			`lenses.correctness.route.acceptOverridden is false, and --model puts it on ${opus}, which lenses.correctness.route.accept does not list`,
		);
		const listed = plan({}, both, {
			model: opus,
			lensRoutes: { correctness: { model: gpt, accept: [gpt, opus], acceptOverridden: false } },
		});
		expect(listed.judge("correctness", "careful").refusal).toBeUndefined();
	});

	it("records a preference file that changes a committed route, and the route's own guard applies to it", () => {
		const resolved = plan({}, both, {
			lensRoutes: { correctness: { model: gpt } },
			lensRoutePreferences: { correctness: { model: opus } },
		});
		const lineage = { model: opus, wanted: gpt, by: "melian.local.yaml", outside: true };
		expect(resolved.judge("correctness", "careful")).toEqual({ lineage });
		expect(resolved.mark([{ name: "lens.correctness", status: "ran", level: "careful" }])[0]?.lineage).toEqual(
			lineage,
		);
		expect(resolved.warnings()).toContain(
			`correctness runs ${opus}, set by melian.local.yaml; the committed route wants ${gpt}, and does not accept ${opus}`,
		);
		const guarded = plan({}, both, {
			lensRoutes: { correctness: { model: gpt, acceptOverridden: false } },
			lensRoutePreferences: { correctness: { model: opus } },
		});
		expect(guarded.lensRoute("correctness", "")?.status).toBe("refused");
		expect(guarded.judge("correctness", "careful").refusal).toBe(
			`lenses.correctness.route.acceptOverridden is false, and melian.local.yaml puts it on ${opus}, which lenses.correctness.route.accept does not list`,
		);
	});

	it("moves a lens a preference file routes, judging each level under its committed tier, and names each refused level", () => {
		const committed = { heavy: { model: opus, accept: [opus], acceptOverridden: false } };
		const resolved = plan(committed, both, { lensRoutePreferences: { correctness: { model: gpt } } });
		expect(levels(resolved)).toEqual([
			{ level: "quick", tier: "medium", route: true, by: "melian.local.yaml" },
			{ level: "careful", tier: "heavy", route: true, by: "melian.local.yaml" },
			{ level: "deep", tier: "heavy", route: true, by: "melian.local.yaml" },
		]);
		const refusal = `lenses.correctness.route moves it from heavy to its own route, and models.heavy.acceptOverridden is false; the route runs ${gpt}, which models.heavy.accept does not list`;
		expect(resolved.judge("correctness", "careful")).toEqual({
			refusal,
			lineage: {
				model: gpt,
				wanted: opus,
				by: "melian.local.yaml",
				moved: { by: "melian.local.yaml", from: "heavy", to: "lens route" },
				outside: true,
			},
		});
		expect(resolved.judge("correctness", "quick")).toEqual({});
		expect(resolved.warnings()).toEqual(
			expect.arrayContaining([`correctness fails at careful: ${refusal}`, `correctness fails at deep: ${refusal}`]),
		);
		expect(resolved.warnings().some((text) => text.startsWith("correctness fails at quick"))).toBe(false);
		expect(resolved.warnings().some((text) => text.startsWith("correctness runs"))).toBe(false);
	});

	it("still names each refused level of a preference route that has no credentials, after the credentials warning", () => {
		const committed = { heavy: { model: opus, accept: [opus], acceptOverridden: false } };
		const resolved = plan(
			committed,
			{ anthropic: "ANTHROPIC_API_KEY" },
			{ lensRoutePreferences: { correctness: { model: gpt } } },
		);
		expect(resolved.lensRoute("correctness", "")?.status).toBe("uncredentialed");
		const refusal = `lenses.correctness.route moves it from heavy to its own route, and models.heavy.acceptOverridden is false; the route runs ${gpt}, which models.heavy.accept does not list`;
		const warnings = resolved.warnings();
		const credentials = warnings.indexOf(
			`correctness route: none of ${gpt} has credentials; log in with pi, set the provider's API key, or add a credential to melian.secrets.yaml`,
		);
		expect(credentials).toBeGreaterThanOrEqual(0);
		expect(warnings.slice(credentials + 1, credentials + 3)).toEqual([
			`correctness fails at careful: ${refusal}`,
			`correctness fails at deep: ${refusal}`,
		]);
		expect(warnings.some((text) => text.startsWith("correctness fails at quick"))).toBe(false);
	});

	it("drops a moved route's fallbacks outside a guarded committed tier's accept, and fails a run that finished on one", () => {
		const committed = { heavy: { model: opus, accept: [opus], acceptOverridden: false } };
		const resolved = plan(committed, both, {
			lensRoutePreferences: { correctness: { model: opus, fallbacks: [gpt] } },
		});
		expect(resolved.lensRoute("correctness", "", "careful")?.models.map(({ model }) => model)).toEqual([opus]);
		expect(resolved.lensRoute("correctness", "", "quick")?.models.map(({ model }) => model)).toEqual([opus, gpt]);
		expect(resolved.lensRoute("correctness", "")?.models.map(({ model }) => model)).toEqual([opus, gpt]);
		expect(resolved.judge("correctness", "careful").refusal).toBeUndefined();
		const record = { name: "lens.correctness", status: "ran", level: "careful" } as const;
		const [finished] = resolved.mark(
			[record],
			new Map([["correctness", [{ scope: "", version: "v", level: "careful" as const, model: gpt }]]]),
		);
		expect(finished).toMatchObject({
			status: "failed",
			reason: expect.stringContaining("the route runs openai/gpt-5.5"),
		});
	});

	it("drops a moved route's accepted fallback at a level the guarded committed tier does not give it, and fails a run on it", () => {
		const committed = {
			heavy: {
				model: opus,
				thinking: "low" as const,
				fallbacks: [{ model: gpt, thinking: "medium" as const }],
				accept: [opus, gpt],
				acceptOverridden: false as const,
			},
		};
		const at = (thinking?: "medium" | "high") =>
			plan(committed, both, {
				lensRoutePreferences: {
					correctness: {
						model: opus,
						thinking: "low",
						fallbacks: [thinking === undefined ? gpt : { model: gpt, thinking }],
					},
				},
			});
		const models = (resolved: ReviewPlan) =>
			resolved.lensRoute("correctness", "", "careful")?.models.map(({ model }) => model);
		expect(models(at("medium"))).toEqual([opus, gpt]);
		expect(models(at("high"))).toEqual([opus]);
		expect(models(at())).toEqual([opus]);
		expect(at("medium").judge("correctness", "careful", gpt).refusal).toBeUndefined();
		const rerouted = plan(committed, both, {
			preferences: { heavy: { model: opus, fallbacks: [] } },
			lensRoutePreferences: { correctness: { model: opus, thinking: "low", fallbacks: [gpt] } },
		});
		expect(models(rerouted)).toEqual([opus]);
		const [finished] = at("high").mark(
			[{ name: "lens.correctness", status: "ran", level: "careful" }],
			new Map([["correctness", [{ scope: "", version: "v", level: "careful" as const, model: gpt }]]]),
		);
		expect(finished).toMatchObject({
			status: "failed",
			reason:
				"models.heavy.acceptOverridden is false, and melian.local.yaml runs openai/gpt-5.5 at thinking high; committed policy wants medium",
		});
	});

	it("names the level a guarded tier's relevelled fallback runs at, and the level policy gives it", () => {
		const committed = (fallback: string | { model: string; thinking: "medium" }) => ({
			heavy: {
				model: opus,
				thinking: "low" as const,
				fallbacks: [fallback],
				accept: [opus, gpt],
				acceptOverridden: false as const,
			},
		});
		const unset = plan(committed({ model: gpt, thinking: "medium" }), both, {
			preferences: { heavy: { model: gpt, fallbacks: [] } },
		});
		expect(unset.refusal("heavy")).toBe(
			`models.heavy.acceptOverridden is false, and melian.local.yaml runs ${gpt} at thinking low; committed policy wants medium`,
		);
		const high = plan(
			committed(gpt),
			{ openai: "OPENAI_API_KEY" },
			{
				preferences: { heavy: { model: opus, fallbacks: [{ model: gpt, thinking: "high" }] } },
			},
		);
		expect(high.refusal("heavy")).toBe(
			`models.heavy.acceptOverridden is false, and melian.local.yaml runs ${gpt} at thinking high; committed policy wants low`,
		);
	});

	it("names its own route when a guarded committed route can run only outside its accept", () => {
		const resolved = plan(
			{ heavy: { model: gpt, accept: [opus], acceptOverridden: false } },
			{ openai: "OPENAI_API_KEY" },
		);
		expect(resolved.refusal("heavy")).toBe(
			`models.heavy.acceptOverridden is false, and its route puts it on ${gpt}, which models.heavy.accept does not list`,
		);
	});

	it("names melian.yaml for an unknown committed fallback a preference route keeps", () => {
		const typo = "anthropic/typo";
		const resolved = plan({ heavy: { model: opus, fallbacks: [gpt, typo], accept: [opus, gpt] } }, both, {
			preferences: { heavy: { model: opus } },
		});
		expect(resolved.warnings()).toContain(
			`heavy: ${typo}, set by melian.yaml, is not a model the catalogue holds; a newer pi-ai may hold it`,
		);
	});

	describe("a guarded tier's moved lens route", () => {
		const mini = "openai/gpt-5.4-mini";
		const guarded = { heavy: { model: opus, fallbacks: [gpt], accept: [opus, gpt], acceptOverridden: false } };
		const anthropicOnly = { anthropic: "ANTHROPIC_API_KEY" };
		const openaiOnly = { openai: "OPENAI_API_KEY" };
		const ownMedium = { correctness: { model: opus, fallbacks: [{ model: gpt, thinking: "medium" as const }] } };
		const moved = { by: "melian.local.yaml", from: "heavy", to: "lens route" };
		const thinkingLines = ["light", "medium", "heavy", "decision", "verifier"].map((tier) => ({
			state: "ok",
			text: `${tier} thinking: unset; Pi default`,
		}));

		it("runs the route's first model at the level committed policy gives it", () => {
			const resolved = plan(guarded, openaiOnly, { lensRoutePreferences: ownMedium });
			expect(resolved.judge("correctness", "careful", opus)).toEqual({});
		});

		it("refuses a fallback that answers at its own entry's level, naming both levels", () => {
			const resolved = plan(guarded, both, { lensRoutePreferences: ownMedium });
			expect(resolved.judge("correctness", "careful", gpt)).toEqual({
				refusal: `models.heavy.acceptOverridden is false, and melian.local.yaml runs ${gpt} at thinking medium; committed policy wants unset`,
				lineage: {
					model: gpt,
					wanted: opus,
					by: "melian.local.yaml",
					outside: false,
					thinking: { level: "medium", wanted: "unset", by: "melian.local.yaml" },
					answeredAt: "medium",
					moved,
				},
			});
		});

		it("marks a lens that failed before any model answered without the level a model answers at", () => {
			const resolved = plan(guarded, openaiOnly, { lensRoutePreferences: ownMedium });
			const failed = {
				name: "lens.correctness",
				status: "failed" as const,
				level: "careful" as const,
				reason: "probes",
			};
			const [record] = resolved.mark([failed]);
			expect(record?.lineage).toBeDefined();
			expect(record?.lineage).not.toHaveProperty("answeredAt");
			const ran = new Map([["correctness", [{ scope: "", level: "careful" as const, model: gpt }]]]);
			expect(resolved.mark([{ ...failed, status: "ran" }], ran)[0]?.lineage).toMatchObject({ answeredAt: "medium" });
		});

		it("accepts a stored run on a model the route no longer holds when its level matches", () => {
			const resolved = plan(guarded, both, { lensRoutePreferences: ownMedium });
			expect(resolved.judge("correctness", "quick", mini)).toEqual({});
		});

		it("fails closed on a model of a rerouted tier that holds no committed level for it", () => {
			const rerouted = plan(guarded, anthropicOnly, {
				preferences: { heavy: { model: gpt, fallbacks: [] } },
				lensRoutePreferences: ownMedium,
			});
			expect(rerouted.judge("correctness", "careful", gpt)).toEqual({
				refusal: `models.heavy.acceptOverridden is false, and melian.local.yaml runs ${gpt} at thinking unset; committed policy wants unset`,
				lineage: { model: gpt, wanted: opus, by: "melian.local.yaml", outside: false, moved },
			});
			const openai = plan(guarded, openaiOnly, {
				preferences: { heavy: { model: gpt, fallbacks: [] } },
				lensRoutePreferences: ownMedium,
			});
			expect(openai.judge("correctness", "careful", opus)).toEqual({
				refusal: `models.heavy.acceptOverridden is false, and melian.local.yaml runs ${opus} at thinking unset; committed policy wants unset`,
			});
		});

		it("leaves a moved route that names a level and no model to the run's own refusal", () => {
			const resolved = plan(guarded, both, { lensRoutePreferences: { correctness: { thinking: "high" } } });
			expect(resolved.judge("correctness", "careful")).toEqual({});
		});

		it("judges a lens on its tier, not a route's level, when no lens route moves it", () => {
			const resolved = plan(guarded, both, { preferences: { heavy: { model: gpt, fallbacks: [] } } });
			expect(resolved.judge("correctness", "careful", opus)).toEqual({});
		});

		it("names the model outside accept, not a level, for a run outside a rerouted tier's accept", () => {
			const resolved = plan(guarded, both, {
				preferences: { heavy: { model: gpt, fallbacks: [] } },
				lensRoutePreferences: ownMedium,
			});
			expect(resolved.judge("correctness", "careful", mini)).toEqual({
				refusal: `lenses.correctness.route moves it from heavy to its own route, and models.heavy.acceptOverridden is false; the route runs ${mini}, which models.heavy.accept does not list`,
				lineage: { model: mini, wanted: opus, by: "melian.local.yaml", outside: true, moved },
			});
			const refused = `models.heavy.acceptOverridden is false, and melian.local.yaml runs ${opus} at thinking unset; committed policy wants unset`;
			expect(resolved.lines()).toEqual([
				...thinkingLines,
				{ state: "ok", text: `heavy: ${gpt} with OPENAI_API_KEY; routed by melian.local.yaml` },
				{
					state: "ok",
					text: `correctness route: ${opus} with ANTHROPIC_API_KEY, then ${gpt} at medium with OPENAI_API_KEY; routed by melian.local.yaml`,
				},
				{ state: "warn", text: `verifier: ${gpt}; fallback from lens tiers` },
				{
					state: "ok",
					text: `correctness: quick on lens route (${opus}), careful on lens route (${opus}), deep on lens route (${opus})`,
				},
				{ state: "warn", text: `heavy runs ${gpt}, set by melian.local.yaml; the committed route wants ${opus}` },
				{ state: "warn", text: `correctness fails at careful: ${refused}` },
				{ state: "warn", text: `correctness fails at deep: ${refused}` },
				{ state: "warn", text: fallbackWarning },
				{ state: "warn", text: `${gpt} could be judged by ${gpt} (its own model) if ${opus} fails` },
			]);
		});

		it("says a moved route's model is one the committed route accepts, with no outside clause", () => {
			const resolved = plan(guarded, openaiOnly, {
				lensRoutePreferences: { correctness: { model: opus, fallbacks: [gpt] } },
			});
			expect(resolved.lines()).toEqual([
				...thinkingLines,
				{ state: "ok", text: `heavy: ${gpt} with OPENAI_API_KEY; routed by melian.yaml` },
				{ state: "ok", text: `correctness route: ${gpt} with OPENAI_API_KEY; routed by melian.local.yaml` },
				{ state: "warn", text: `verifier: ${gpt}; fallback from lens tiers` },
				{
					state: "ok",
					text: `correctness: quick on lens route (${gpt}), careful on lens route (${gpt}), deep on lens route (${gpt})`,
				},
				{
					state: "warn",
					text: `heavy runs ${gpt}, which the committed route accepts, since ${opus} has no credentials`,
				},
				{
					state: "warn",
					text: `correctness runs ${gpt}, moved from heavy to lens route by melian.local.yaml, whose route is set by melian.local.yaml; the committed route wants ${opus}`,
				},
				{ state: "warn", text: fallbackWarning },
				{ state: "warn", text: ownModelWarning },
			]);
		});
	});

	it("prints each model of a lens route and of a stored verifier route with no catalogue names", () => {
		const resolved = plan({}, both, {
			lensRoutes: { correctness: { model: opus, fallbacks: [{ model: gpt, thinking: "high" }] } },
		});
		expect(resolved.lines()).toContainEqual({
			state: "ok",
			text: `correctness route: ${opus} with ANTHROPIC_API_KEY, then ${gpt} at high with OPENAI_API_KEY; routed by melian.yaml`,
		});
		const verifier = plan({ verifier: { model: gpt } }, both).toJSON();
		const stored = {
			...verifier,
			tiers: verifier.tiers.map((tier) =>
				tier.tier === "verifier" ? { ...tier, models: tier.models.map(({ name: _, ...model }) => model) } : tier,
			),
		};
		expect(ReviewPlan.from(stored).lines()).toContainEqual({
			state: "ok",
			text: `verifier: ${gpt} with OPENAI_API_KEY; routed by melian.yaml`,
		});
	});

	it("tells the finder's own model in a stored plan with no catalogue names by its reference alone", () => {
		const bedrock = "amazon-bedrock/anthropic.claude-opus-5-5";
		const verifier = plan(
			{ heavy: { model: opus }, verifier: { model: sonnet, fallbacks: [opus, gpt] } },
			{ ...both, "amazon-bedrock": "AWS_PROFILE" },
			{ lensRoutes: { correctness: { model: bedrock } } },
		).toJSON();
		const unnamed = ({ name: _, ...model }: PlannedModel) => model;
		const stored = {
			...verifier,
			tiers: verifier.tiers.map((tier) => ({ ...tier, models: tier.models.map(unnamed) })),
			lensRoutes: verifier.lensRoutes!.map((route) => ({ ...route, models: route.models.map(unnamed) })),
		};
		const route = (finder: string) =>
			ReviewPlan.from(stored)
				.verifierRoute(finder)
				.map(({ model }) => model);
		expect(route(opus)).toEqual([sonnet, gpt, opus]);
		expect(route(bedrock)).toEqual([sonnet, opus, gpt]);
	});

	it("orders a stored plan in which the finder's model keeps its catalogue name and another model has none", () => {
		const verifier = plan(
			{ heavy: { model: opus }, verifier: { model: sonnet, fallbacks: [opus, gpt] } },
			both,
		).toJSON();
		const stored = {
			...verifier,
			tiers: verifier.tiers.map((tier) => ({
				...tier,
				models: tier.models.map(({ name, ...model }) => (model.model === opus ? { ...model, name } : model)),
			})),
		};
		expect(
			ReviewPlan.from(stored)
				.verifierRoute(opus)
				.map(({ model }) => model),
		).toEqual([sonnet, gpt, opus]);
	});

	it("refuses a moved route whose thinking differs from a guarded committed tier's", () => {
		const committed = { heavy: { model: opus, accept: [opus], acceptOverridden: false } };
		const resolved = plan(committed, both, {
			lensRoutePreferences: { correctness: { model: opus, thinking: "high" } },
		});
		expect(resolved.judge("correctness", "careful").refusal).toBe(
			"models.heavy.acceptOverridden is false, and melian.local.yaml sets thinking high; committed policy wants unset",
		);
	});

	it("names a lens tier it ignores, and the file that set it", () => {
		const resolved = plan({}, both, {
			retier: { correctness: "light" },
			lensRoutes: { correctness: { model: gpt } },
		});
		expect(levels(resolved)?.map(({ tier }) => tier)).toEqual(["medium", "heavy", "heavy"]);
		expect(resolved.lines()).toContainEqual({
			state: "warn",
			text: "correctness: lenses.correctness.tier light, set by melian.local.yaml, is ignored, since the lens names its own route",
		});
	});

	it("reads a finder's model from a lens route for the verifier's order and its notes", () => {
		const bedrock = "amazon-bedrock/anthropic.claude-opus-5-5";
		const resolved = plan(
			{ heavy: { model: opus, fallbacks: [gpt] } },
			{ ...both, "amazon-bedrock": "AWS_PROFILE" },
			{ lensRoutes: { correctness: { model: bedrock } } },
		);
		expect(resolved.verifierRoute(bedrock).map(({ model }) => model)).toEqual([gpt, opus]);
		const same = plan({ heavy: { model: gpt } }, both, { lensRoutes: { correctness: { model: gpt } } });
		expect(same.warnings()).toContain(ownModelWarning);
	});

	it("names a preference file it cannot name, and adds no ignored tier to a lens with none", () => {
		const resolved = plan({}, both, { lensRoutePreferences: { correctness: { accept: [gpt] } } });
		expect(levels(resolved)?.map(({ by }) => by)).toEqual([
			"a preference file",
			"a preference file",
			"a preference file",
		]);
		expect(Object.keys(resolved.lenses[0]!)).toEqual(["name", "scope", "levels"]);
	});

	it("keeps a route that states unavailable: derive from a guarded tier's fail", () => {
		const guarded = { heavy: { model: opus, accept: [opus], unavailable: "fail" as const } };
		const resolved = plan(
			guarded,
			{ "amazon-bedrock": "AWS_PROFILE" },
			{
				lensRoutes: { correctness: { model: opus, unavailable: "derive" } },
			},
		);
		expect(resolved.lensRoute("correctness", "")).toMatchObject({ status: "routed", by: "derived" });
		expect(resolved.lines()).toContainEqual({
			state: "ok",
			text: "correctness route: amazon-bedrock/anthropic.claude-opus-5-5 with AWS_PROFILE; derived, since no model of the committed route has credentials",
		});
	});

	it("keys a lens route by the folder that defined the lens", () => {
		const root = lenses.find(({ name }) => name === "correctness")!;
		const scoped = Lens.from({ ...root.toJSON(), scope: "services" });
		const resolved = plan({}, both, { lenses: [scoped], lensRoutes: { correctness: { model: gpt } } });
		expect(resolved.lensRoute("correctness", "services")).toMatchObject({ lens: "correctness", scope: "services" });
		expect(resolved.lensRoute("correctness", "")).toBeUndefined();
		expect(resolved.judge("correctness", "careful", undefined, "services")).toEqual({});
		const texts = resolved.lines().map(({ text }) => text);
		expect(texts).toContain(`correctness in services/ route: ${gpt} with OPENAI_API_KEY; routed by melian.yaml`);
		expect(texts).toContain(
			`correctness in services/: quick on lens route (${gpt}), careful on lens route (${gpt}), deep on lens route (${gpt})`,
		);
		const thinking = plan({}, both, {
			lenses: [scoped],
			lensRoutes: { correctness: { model: gpt, thinking: "high" } },
		});
		expect(thinking.lines().map(({ text }) => text)).toContain(
			"correctness in services/ route thinking: high; set by melian.yaml",
		);
		const uncredentialed = plan(
			{},
			{ nowhere: "NOWHERE_KEY" },
			{
				lenses: [scoped],
				lensRoutes: { correctness: { model: gpt } },
			},
		);
		expect(uncredentialed.warnings()).toContain(
			`correctness in services/ route: none of ${gpt} has credentials; log in with pi, set the provider's API key, or add a credential to melian.secrets.yaml`,
		);
		const committed = { heavy: { model: opus, accept: [opus], acceptOverridden: false } };
		const moved = plan(committed, both, {
			lenses: [scoped],
			lensRoutePreferences: { correctness: { model: opus, fallbacks: [gpt] } },
		});
		expect(moved.lensRoute("correctness", "services", "careful")?.models.map(({ model }) => model)).toEqual([opus]);
	});

	it("judges a scoped lens a preference route moves, by its own variant's committed tiers", () => {
		const root = lenses.find(({ name }) => name === "correctness")!;
		const light = Object.fromEntries(
			Object.entries(root.levels).map(([level, settings]) => [level, { ...settings, tier: "light" as const }]),
		);
		const scoped = Lens.from({ ...root.toJSON(), scope: "services", levels: light as typeof root.levels });
		const committed = { heavy: { model: opus, accept: [opus], acceptOverridden: false } };
		const resolved = plan(committed, both, {
			lenses: [root, scoped],
			lensRoutePreferences: { correctness: { model: opus, fallbacks: [gpt] } },
		});
		expect(resolved.lensRoute("correctness", "", "careful")?.models.map(({ model }) => model)).toEqual([opus]);
		expect(resolved.lensRoute("correctness", "services", "careful")?.models.map(({ model }) => model)).toEqual([
			opus,
			gpt,
		]);
		const refused = plan(committed, both, {
			lenses: [Lens.from({ ...root.toJSON(), scope: "services" })],
			lensRoutePreferences: { correctness: { model: gpt } },
		});
		expect(refused.judge("correctness", "careful", undefined, "services").refusal).toContain(
			"lenses.correctness.route moves it from heavy to its own route",
		);
	});

	it("finds no route for a moved lens a stored plan lost its route for", () => {
		const resolved = plan({ heavy: { model: opus, accept: [opus], acceptOverridden: false } }, both, {
			lensRoutePreferences: { correctness: { model: opus } },
		});
		const { lensRoutes: _, ...stored } = resolved.toJSON();
		expect(ReviewPlan.from(stored).lensRoute("correctness", "", "careful")).toBeUndefined();
	});

	it("keeps a committed route's models at every level, and a moved route's under an unguarded tier", () => {
		const guarded = { heavy: { model: opus, accept: [opus], acceptOverridden: false } };
		const own = plan(guarded, both, {
			lensRoutes: { correctness: { model: gpt, fallbacks: [mini], acceptOverridden: true } },
		});
		expect(own.lensRoute("correctness", "", "careful")?.models.map(({ model }) => model)).toEqual([gpt, mini]);
		const open = plan({ heavy: { model: opus, accept: [opus] } }, both, {
			lensRoutePreferences: { correctness: { model: opus, fallbacks: [gpt] } },
		});
		expect(open.lensRoute("correctness", "", "careful")?.models.map(({ model }) => model)).toEqual([opus, gpt]);
	});

	it("says a moved route runs off the committed route at its default level, by that level's committed tier", () => {
		const resolved = plan({ heavy: { model: opus, accept: [opus] } }, both, {
			lensRoutePreferences: { correctness: { model: gpt } },
		});
		expect(resolved.judge("correctness", "quick")).toEqual({});
		expect(resolved.warnings()).toContain(
			`correctness runs ${gpt}, moved from heavy to lens route by melian.local.yaml, whose route is set by melian.local.yaml; the committed route wants ${opus}, and does not accept ${gpt}`,
		);
	});

	it("judges a stored plan whose routed lens lost its route as nothing", () => {
		const committed = { heavy: { model: opus, accept: [opus], acceptOverridden: false } };
		const resolved = plan(committed, both, {
			preferences: { heavy: { model: gpt } },
			lensRoutes: { correctness: { model: opus } },
		});
		expect(resolved.refusal("heavy")).toBeDefined();
		const { lensRoutes: _, ...stored } = resolved.toJSON();
		expect(ReviewPlan.from(stored).judge("correctness", "careful")).toEqual({});
	});

	it("drops fallbacks by the routed lens's own level, beside a lens the route leaves alone", () => {
		const committed = { heavy: { model: opus, accept: [opus], acceptOverridden: false } };
		const resolved = plan(committed, both, {
			checks: ["lens.contracts", "lens.correctness"],
			lensRoutePreferences: { correctness: { model: opus, fallbacks: [gpt] } },
		});
		expect(resolved.lenses.map(({ name }) => name)).toEqual(["contracts", "correctness"]);
		expect(resolved.lensRoute("correctness", "", "careful")?.models.map(({ model }) => model)).toEqual([opus]);
	});

	it("refuses a malformed accepted model under --model, even from a partial catalogue", () => {
		expect(() =>
			plan({ heavy: { model: opus, accept: ["no-slash"] } }, both, { model: gpt, partialCatalog: true }),
		).toThrow(ModelRoutingError);
	});

	it("survives its JSON, and a plan with no lens route stores none", () => {
		const resolved = plan({}, both, { lensRoutes: { correctness: { model: gpt } } });
		const stored = JSON.parse(JSON.stringify(resolved));
		expect(stored.lensRoutes).toHaveLength(1);
		expect(ReviewPlan.from(stored).lensRoute("correctness", "")).toEqual(resolved.lensRoute("correctness", ""));
		expect(Object.keys(plan({}, both).toJSON())).toEqual(["tiers", "lenses"]);
		expect(
			ReviewPlan.from({ tiers: plan({}, both).toJSON().tiers, lenses: [] }).lensRoute("correctness", ""),
		).toBeUndefined();
	});
});

describe("a fallback's level in melian doctor", () => {
	const both = { anthropic: "ANTHROPIC_API_KEY", openai: "OPENAI_API_KEY" };
	const sonnet = "anthropic/claude-sonnet-5-5";
	const mini = "openai/gpt-5.4-mini";
	const texts = (resolved: ReviewPlan) => resolved.lines().map(({ text }) => text);
	const warning = (label: string, fallback: string, level: string, first: string) =>
		`${label}: fallback ${fallback} names no thinking level, so it runs at ${level}, which was chosen for ${first}`;

	it("prints a fallback's own level beside it, and none for a bare fallback", () => {
		const resolved = plan(
			{ heavy: { model: gpt, thinking: "low", fallbacks: [{ model: opus, thinking: "medium" }, sonnet] } },
			both,
		);
		const route = texts(resolved).find((text) => text.startsWith("heavy") && text.includes(gpt))!;
		expect(route).toContain(`${opus} at medium with ANTHROPIC_API_KEY`);
		expect(route).toContain(`${sonnet} with ANTHROPIC_API_KEY`);
		expect(route).not.toContain(`${sonnet} at`);
	});

	it.each(["off", "minimal", "low"] as const)(
		"warns when a bare fallback on another provider inherits %s",
		(level) => {
			const resolved = plan({ heavy: { model: gpt, thinking: level, fallbacks: [opus] } }, both);
			expect(resolved.lines()).toContainEqual({ state: "warn", text: warning("heavy", opus, level, gpt) });
		},
	);

	it.each<[string, ModelRoute]>([
		["the same provider", { model: opus, thinking: "low", fallbacks: [sonnet] }],
		["a fallback with its own level", { model: gpt, thinking: "low", fallbacks: [{ model: opus, thinking: "low" }] }],
		["medium", { model: gpt, thinking: "medium", fallbacks: [opus] }],
		["no level", { model: gpt, fallbacks: [opus] }],
	])("does not warn for %s", (_, route) => {
		const resolved = plan({ heavy: route }, both);
		expect(texts(resolved).some((text) => text.includes("names no thinking level"))).toBe(false);
	});

	it("warns only for the bare cross-provider fallback among several", () => {
		const resolved = plan(
			{ heavy: { model: opus, thinking: "low", fallbacks: [sonnet, gpt, { model: mini, thinking: "high" }] } },
			both,
		);
		expect(texts(resolved).filter((text) => text.includes("names no thinking level"))).toEqual([
			warning("heavy", gpt, "low", opus),
		]);
	});

	it("names the committed route's model as the one a low level was chosen for, when a fallback promoted to first names its own", () => {
		const unreachable = "nowhere/first";
		const promoted = plan(
			{ heavy: { model: unreachable, thinking: "low", fallbacks: [{ model: opus, thinking: "high" }, gpt] } },
			both,
		);
		expect(promoted.lines()).toContainEqual({ state: "warn", text: warning("heavy", gpt, "low", unreachable) });
		const named = plan(
			{
				heavy: {
					model: unreachable,
					thinking: "low",
					fallbacks: [
						{ model: opus, thinking: "low" },
						{ model: gpt, thinking: "low" },
					],
				},
			},
			both,
		);
		expect(texts(named).some((text) => text.includes("names no thinking level"))).toBe(false);
	});

	it("names a bare fallback promoted to first as the model a low level was chosen for", () => {
		const promoted = plan({ heavy: { model: "nowhere/first", thinking: "low", fallbacks: [opus, gpt] } }, both);
		expect(promoted.warnings().filter((text) => text.startsWith("heavy: fallback"))).toEqual([
			warning("heavy", gpt, "low", opus),
		]);
	});

	it("does not warn for a route no committed route names, when a fallback promoted to first names its own level", () => {
		const resolved = plan({}, both, {
			preferences: {
				heavy: { model: "nowhere/first", thinking: "low", fallbacks: [{ model: opus, thinking: "high" }, gpt] },
			},
		});
		expect(resolved.tier("heavy").models.map(({ model }) => model)).toEqual([opus, gpt]);
		expect(resolved.warnings()).toEqual([
			"heavy: nowhere/first, set by melian.local.yaml, is not a model the catalogue holds; it knows no provider nowhere",
			`heavy runs ${opus}, set by melian.local.yaml; the committed route accepts ${opus}; thinking high set by melian.local.yaml; committed policy wants unset; it answers at thinking high`,
			"lenses verify, but the verifier tier routes no model of its own; verification falls back to lens tiers, heavy then medium then light",
			`${opus} could be judged by ${opus} (its own model) if ${gpt} fails`,
			`${gpt} could be judged by ${gpt} (its own model) if ${opus} fails`,
		]);
	});

	it("does not warn for a route that does not run", () => {
		const resolved = plan({ heavy: { model: gpt, thinking: "low", fallbacks: [opus] } }, {});
		expect(texts(resolved).some((text) => text.includes("names no thinking level"))).toBe(false);
	});

	it("warns for a lens route and prints its fallback's level", () => {
		const bare = plan({}, both, { lensRoutes: { correctness: { model: gpt, thinking: "low", fallbacks: [opus] } } });
		expect(bare.lines()).toContainEqual({
			state: "warn",
			text: warning("correctness route", opus, "low", gpt),
		});
		const own = plan({}, both, {
			lensRoutes: { correctness: { model: gpt, thinking: "low", fallbacks: [{ model: opus, thinking: "high" }] } },
		});
		expect(texts(own).some((text) => text.includes("names no thinking level"))).toBe(false);
		expect(texts(own).some((text) => text.includes(`${opus} at high with ANTHROPIC_API_KEY`))).toBe(true);
	});
});
