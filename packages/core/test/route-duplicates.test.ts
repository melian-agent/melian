import { ConfigError, loadConfig } from "@melian-agent/core";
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

const heavy = (route: string) => ({ "melian.yaml": `models:\n  heavy:\n    thinking: low\n${route}` });

describe("a route that names one model twice", () => {
	it.each([
		["its model as a fallback", "    model: faux/a\n    fallbacks: [{ model: faux/a, thinking: high }]\n"],
		["its model as a bare fallback", "    model: faux/a\n    fallbacks: [faux/b, faux/a]\n"],
		["two fallbacks", "    model: faux/a\n    fallbacks: [faux/b, { model: faux/b, thinking: high }]\n"],
		["two fallbacks with no model", "    accept: [faux/a]\n    fallbacks: [faux/b, faux/b]\n"],
	])("is refused when it names %s", async (_, route) => {
		const refused = loaded(heavy(route));
		await expect(refused).rejects.toBeInstanceOf(ConfigError);
		await expect(refused).rejects.toThrow(/"models\.heavy\.fallbacks" names .*faux\/[ab].* twice/);
	});

	it("refuses a lens route that names one model twice", async () => {
		await expect(
			loaded({
				"melian.yaml":
					"lenses:\n  correctness:\n    route:\n      model: faux/a\n      thinking: low\n      fallbacks: [{ model: faux/a, thinking: high }]\n",
			}),
		).rejects.toThrow(/"lenses\.correctness\.route\.fallbacks" names .*faux\/a.* twice/);
	});

	it.each([
		["distinct models", "    model: faux/a\n    fallbacks: [faux/b, { model: faux/c, thinking: high }]\n"],
		[
			"a fallback that accept also lists",
			"    accept: [faux/a, faux/b]\n    fallbacks: [{ model: faux/b, thinking: high }]\n",
		],
	])("loads a route that names %s", async (_, route) => {
		await expect(loaded(heavy(route))).resolves.toBeDefined();
	});

	it("names the file and key that set the repeated fallback", async () => {
		await expect(
			loaded({
				"melian.local.yaml": "lenses:\n  correctness:\n    tier: heavy\n",
				...heavy("    model: faux/a\n    fallbacks: [faux/a]\n"),
			}),
		).rejects.toMatchObject({
			code: "invalidValue",
			file: "melian.yaml",
			key: "models.heavy.fallbacks",
			message: expect.stringMatching(/^melian\.yaml: "models\.heavy\.fallbacks" names faux\/a twice/),
		});
	});
});
