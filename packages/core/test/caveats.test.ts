import { Adjudication, defaultConfig, Rendering, Verdict } from "@melian-agent/core";
import { expect, it } from "vitest";

const verdictOf = (caveats?: string[]) =>
	new Adjudication({
		findings: [],
		manifest: [],
		checks: [
			{
				name: "lens.correctness",
				status: "ran",
				level: "careful",
				reason: "Callers unavailable: x",
				...(caveats === undefined ? {} : { caveats }),
			},
			{
				name: "lens.contracts",
				status: "skipped",
				reason: "triage skipped it",
				...(caveats === undefined ? {} : { caveats }),
			},
		],
		config: defaultConfig,
	}).adjudicate();

it("hashes a verdict alike with or without caveats, so an upgraded verdict is not published again", () => {
	const caveat = "callers were unavailable for every changed site, so no lens saw who calls the changed code: x";
	expect(verdictOf([caveat]).fingerprint()).toBe(verdictOf().fingerprint());
	expect(verdictOf([caveat]).toJSON().notRun[0]).toMatchObject({ caveats: [caveat] });
	expect(verdictOf([caveat]).toJSON().ran![0]).toMatchObject({ caveats: [caveat] });
	expect(verdictOf(["another"]).fingerprint()).toBe(verdictOf().fingerprint());
});

it("hashes a verdict recorded before verdicts kept the checks that ran", () => {
	const { ran: _, ...stored } = verdictOf().toJSON();
	const legacy = Verdict.from(stored);
	expect(legacy.ran).toBeUndefined();
	expect(legacy.fingerprint()).toMatch(/^[0-9a-f]{16}$/);
	expect(legacy.fingerprint()).not.toBe(verdictOf().fingerprint());
});

it("hashes a verdict alike with or without unreached attacks, which the reason restates", () => {
	const stopped = (unreached?: number[]) =>
		new Adjudication({
			findings: [],
			manifest: [],
			checks: [
				{
					name: "lens.trust-boundary",
					status: "ran",
					level: "deep",
					budgetEnded: { budget: "tools", limit: 1, tokens: 900, tools: 1 },
					reason: "its prober left attack 2 open",
					...(unreached === undefined ? {} : { unreached }),
				},
			],
			config: defaultConfig,
		}).adjudicate();
	expect(stopped([2]).toJSON().ran![0]).toMatchObject({ unreached: [2] });
	expect(stopped([2]).fingerprint()).toBe(stopped().fingerprint());
	expect(stopped([2, 3]).fingerprint()).toBe(stopped([2]).fingerprint());
});

it("prints each caveat once as a Reach line, from a check that ran and from one that did not", () => {
	const rendered = new Adjudication({
		findings: [],
		manifest: [],
		checks: [
			{ name: "lens.correctness", status: "ran", level: "careful", caveats: ["shared reach", "ran reach"] },
			{
				name: "lens.contracts",
				status: "skipped",
				reason: "triage skipped it",
				caveats: ["shared reach", "skipped reach"],
			},
		],
		config: defaultConfig,
	})
		.adjudicate()
		.render(new Rendering());
	expect(rendered.match(/^Reach: .*$/gm)).toEqual([
		"Reach: shared reach.",
		"Reach: ran reach.",
		"Reach: skipped reach.",
	]);
});
