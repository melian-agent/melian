import { ConfigError, loadConfig, ModelRoutingError, parseModelReference } from "@melian-agent/core";
import { describe, expect, it } from "vitest";
import { gitIn, removeDirectory, temporaryDirectory, writeFiles } from "./fixtures/repo.ts";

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

// A message writes a control character as its escape, so a tab reads as \u0009.
const refused = (file: string, key: string, name: string) =>
	expect.objectContaining({
		code: "invalidValue",
		file,
		key,
		message: `${file}: "${key}": "${name.replace("\t", "\\u0009")}" is not provider/model-id`,
	});

describe("a model name that is not its own provider/model-id", () => {
	// The round on pull request #536 at c713fdaf0: a preference's "faux/a " was trimmed for the request and missed by
	// the judge's lookup, so a low level passed a tier that accepts faux/a only at high.
	it("fails to load from a preference that slips a spaced alias of an accepted model under a guarded tier", async () => {
		const failure = loaded({
			"melian.yaml":
				"models:\n  heavy:\n    model: faux/a\n    thinking: high\n    accept: [faux/a, faux/b]\n    acceptOverridden: false\n",
			"melian.local.yaml":
				'models:\n  heavy:\n    model: faux/b\n    thinking: high\n    fallbacks: [{ model: "faux/a ", thinking: low }]\n',
		});
		await expect(failure).rejects.toBeInstanceOf(ConfigError);
		await expect(failure).rejects.toEqual(refused("melian.local.yaml", "models.heavy.fallbacks.0.model", "faux/a "));
	});

	it.each([
		[
			"a fallback beside its own model",
			'model: faux/a\n    fallbacks: [{ model: "faux/a ", thinking: low }]',
			"models.heavy.fallbacks.0.model",
			"faux/a ",
		],
		[
			"a bare fallback beside its own model",
			'model: faux/a\n    fallbacks: ["faux/a "]',
			"models.heavy.fallbacks.0",
			"faux/a ",
		],
		[
			"a space after the slash",
			'model: faux/a\n    fallbacks: [{ model: "faux/ b", thinking: low }]',
			"models.heavy.fallbacks.0.model",
			"faux/ b",
		],
		["a space before the slash", 'model: "faux /a"', "models.heavy.model", "faux /a"],
		["a leading space", 'model: " faux/a"', "models.heavy.model", " faux/a"],
		["an accept entry", 'model: faux/a\n    accept: [faux/a, "faux/b\\t"]', "models.heavy.accept.1", "faux/b\t"],
		["no slash", "model: faux", "models.heavy.model", "faux"],
		["no provider", "model: /a", "models.heavy.model", "/a"],
		["no model ID", "model: faux/", "models.heavy.model", "faux/"],
	])("refuses %s, naming the key", async (_, route, key, name) => {
		await expect(loaded({ "melian.yaml": `models:\n  heavy:\n    thinking: low\n    ${route}\n` })).rejects.toEqual(
			refused("melian.yaml", key, name),
		);
	});

	it("refuses a lens route's spaced model", async () => {
		await expect(
			loaded({ "melian.yaml": 'lenses:\n  correctness:\n    route:\n      model: "faux/a "\n' }),
		).rejects.toEqual(refused("melian.yaml", "lenses.correctness.route.model", "faux/a "));
	});

	it("keeps a space inside a model ID, which is one name and names no model a provider has", async () => {
		const { config } = await loaded({ "melian.yaml": "models:\n  heavy:\n    model: faux/a b\n" });
		expect(config.models.heavy?.model).toBe("faux/a b");
		expect(parseModelReference("faux/a b", "heavy")).toEqual({ provider: "faux", modelId: "a b" });
	});
});

describe("parseModelReference", () => {
	it.each(["faux/a ", " faux/a", "faux /a", "faux/ a", "faux/a\n"])("refuses %j rather than trim it", (text) => {
		expect(() => parseModelReference(text, "heavy")).toThrow(ModelRoutingError);
		expect(() => parseModelReference(text, "heavy")).toThrow(
			`models.heavy: ${JSON.stringify(text).replace("\\n", "\\u000a")} is not provider/model-id`,
		);
	});
});
