// Run from the checkout's root with --conditions=@melian-agent/source; pass the output directory.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { triageQuestionSet } from "./packages/core/src/index.ts";
import { FallbackDecider } from "./packages/decisions/src/index.ts";
import { RouteTextModel } from "./packages/pipeline/src/index.ts";
import { createFakeModels } from "./packages/pipeline/src/testing.ts";
import { triageRequest } from "./packages/pipeline/src/triage-request.ts";

const fake = createFakeModels({ models: [{ id: "head" }] });
const text = await RouteTextModel.create(fake.review, [fake.ref("head")], "high");
const decider = new FallbackDecider(text);
const { request } = triageRequest({
	decider,
	questionSet: { ...triageQuestionSet },
	questions: [{ id: "correctness", text: "How closely should correctness look?", options: ["quick", "careful"] }],
	change: (nonce) => ({ text: `<untrusted-${nonce}>+const total = price * count;</untrusted-${nonce}>`, cut: false }),
	nonce: "a".repeat(24),
});
// The build's own code fields change with every edit to triage's code, so they are not what this records.
const { code, packages, identified, ...asked } = request;
writeFileSync(
	join(process.argv[2], "recorded.json"),
	`${JSON.stringify({ commit: process.env.CAPTURE_COMMIT, decider: { name: decider.name, version: decider.version }, request: asked }, null, "\t")}\n`,
);
