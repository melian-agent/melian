import { readFileSync } from "node:fs";
import { triageQuestionSet } from "@melian-agent/core";
import { FallbackDecider } from "@melian-agent/decisions";
import { RouteTextModel } from "@melian-agent/pipeline";
import { createFakeModels } from "@melian-agent/pipeline/testing";
import { expect, it } from "vitest";
import { triageRequest } from "../src/triage-request.ts";

const recorded = JSON.parse(
	readFileSync(new URL("./fixtures/triage-name-main/recorded.json", import.meta.url), "utf8"),
) as { decider: { name: string; version: string }; request: Record<string, unknown> };

// The request capture.mjs built, on the same fake models and input.
async function asked(ids: readonly string[]) {
	const fake = createFakeModels({ models: ids.map((id) => ({ id })) });
	const text = await RouteTextModel.create(
		fake.review,
		ids.map((id) => fake.ref(id)),
		"high",
	);
	const decider = new FallbackDecider(text!);
	const { request } = triageRequest({
		decider,
		questionSet: { ...triageQuestionSet },
		questions: [{ id: "correctness", text: "How closely should correctness look?", options: ["quick", "careful"] }],
		change: (nonce) => ({
			text: `<untrusted-${nonce}>+const total = price * count;</untrusted-${nonce}>`,
			cut: false,
		}),
		nonce: "a".repeat(24),
	});
	// The build's own code fields change with every edit to triage's code, so the fixture does not hold them.
	const { code: _code, packages: _packages, identified: _identified, ...rest } = request;
	return { decider, rest };
}

it("asks triage on a route of one model as the build before failover did, byte for byte", async () => {
	const { decider, rest } = await asked(["head"]);

	expect({ name: decider.name, version: decider.version }).toStrictEqual(recorded.decider);
	expect(JSON.stringify(rest)).toBe(JSON.stringify(recorded.request));
});

it("asks triage on a route of two models under a name that holds both", async () => {
	const { decider, rest } = await asked(["head", "fallback"]);

	expect(decider.name).toBe(`${recorded.decider.name}, faux/fallback thinking=high`);
	expect(rest.decider).toBe(decider.name);
});
