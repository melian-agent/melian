import { Lens, loadConfig, ReviewPlan, resolveModelForTier } from "@melian-agent/core";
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

async function planned(files: Record<string, string>): Promise<ReviewPlan> {
	const repo = temporaryDirectory();
	try {
		gitIn(repo, "init", "--quiet", "--initial-branch=main");
		writeFiles(repo, files);
		const loaded = await loadConfig(repo, { kind: "worktree" }, ".");
		return ReviewPlan.resolve({
			config: loaded.config,
			routes: loaded.routes,
			catalog,
			credentials: { faux: "test" },
			lenses: await Lens.load(repo, { kind: "worktree" }, []),
			checks: ["lens.correctness"],
		});
	} finally {
		removeDirectory(repo);
	}
}

describe("the level each entry of a route runs at", () => {
	it("keeps a fallback's own level on a route that names only accept", () => {
		expect(
			resolveModelForTier("heavy", {
				heavy: {
					thinking: "low",
					accept: ["faux/first", "faux/second"],
					fallbacks: [
						{ model: "faux/second", thinking: "high" },
						{ model: "faux/third", thinking: "medium" },
					],
				},
			}),
		).toEqual({
			tier: "heavy",
			model: { provider: "faux", modelId: "first" },
			fallbacks: [
				{ provider: "faux", modelId: "second", thinking: "high" },
				{ provider: "faux", modelId: "third", thinking: "medium" },
			],
		});
	});

	it("runs a guarded tier's fallback on a lens route at that fallback's committed level", async () => {
		const plan = await planned({
			"melian.yaml":
				"models:\n  heavy:\n    model: faux/first\n    thinking: low\n    fallbacks: [{ model: faux/second, thinking: high }]\n    acceptOverridden: false\n",
			"melian.local.yaml": "lenses:\n  correctness:\n    route:\n      model: faux/second\n      thinking: high\n",
		});
		const judgement = plan.judge("correctness", "careful", "faux/second");
		expect(judgement.refusal).toBeUndefined();
		expect(judgement.lineage?.thinking).toBeUndefined();
	});

	it("records the level a moved lens's answering model ran at when its committed tier runs that model at another", async () => {
		const plan = await planned({
			"melian.yaml":
				"models:\n  heavy:\n    model: faux/first\n    thinking: low\n  light:\n    model: faux/second\n    thinking: low\n    fallbacks: [{ model: faux/first, thinking: high }]\n",
			"melian.local.yaml": "lenses:\n  correctness:\n    tier: light\n",
		});
		expect(plan.judge("correctness", "careful", "faux/first").lineage).toMatchObject({
			model: "faux/first",
			thinking: { level: "high", wanted: "low", by: "melian.yaml" },
			answeredAt: "high",
		});
	});

	it("leaves no level on an entry that names none", () => {
		expect(
			resolveModelForTier("heavy", {
				heavy: {
					model: "faux/first",
					thinking: "low",
					fallbacks: ["faux/second", { model: "faux/third", thinking: "high" }],
				},
			}),
		).toStrictEqual({
			tier: "heavy",
			model: { provider: "faux", modelId: "first" },
			fallbacks: [
				{ provider: "faux", modelId: "second" },
				{ provider: "faux", modelId: "third", thinking: "high" },
			],
		});
	});

	it("records the level a verifier ran a lens tier's model at when a preference relevels the verifier", async () => {
		const plan = await planned({
			"melian.yaml":
				"models:\n  heavy:\n    model: faux/second\n  verifier:\n    model: faux/first\n    thinking: low\n",
			"melian.local.yaml": "models:\n  verifier:\n    thinking: high\n",
		});
		expect(plan.verifierLineage("faux/second")?.thinking).toEqual({
			level: "high",
			wanted: "low",
			by: "melian.local.yaml",
		});
	});

	it("says a guarded tier refuses a model off its rerouted route at the level the lens route runs it", async () => {
		const plan = await planned({
			"melian.yaml":
				"models:\n  heavy:\n    model: faux/first\n    thinking: low\n    accept: [faux/first, faux/second]\n    acceptOverridden: false\n",
			"melian.local.yaml":
				"models:\n  heavy:\n    model: faux/first\nlenses:\n  correctness:\n    route:\n      model: faux/third\n      thinking: high\n      fallbacks: [{ model: faux/second, thinking: low }]\n",
		});
		expect(plan.judge("correctness", "careful", "faux/second").refusal).toBe(
			"models.heavy.acceptOverridden is false, and melian.local.yaml runs faux/second at thinking low; committed policy wants low",
		);
	});
});
