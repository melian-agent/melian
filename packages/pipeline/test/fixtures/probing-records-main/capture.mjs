// Copy to the recording commit's root; pass the output directory. Reviews one change at a level that probes, exporting
// its records: the planner reports a finding from reading and plans one attack, the prober runs a probe that fails and
// reports a finding resting on it, and the verifier confirms both. Writes the records as JSON, and nothing when the
// review refused any scripted tool call.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	Changeset,
	defaultConfig,
	Lens,
	MemoryRecordStore,
	reviewPayloads,
	Standards,
} from "./packages/core/src/index.ts";
import {
	backgroundContext as context,
	createMemoryStorage,
	openReviewHarness,
	reviewChangeset,
} from "./packages/pipeline/src/index.ts";
import {
	createFakeModels,
	fauxAssistantMessage,
	fauxToolCall,
	scriptConversations,
	systemPromptOf,
	textOf,
	unconfinedSandbox,
} from "./packages/pipeline/src/testing.ts";
import { baseAndHead, gitIn, isolatedGitEnv } from "./packages/pipeline/test/fixtures/repo.ts";

const dates = { GIT_AUTHOR_DATE: "2026-11-16T00:00:00Z", GIT_COMMITTER_DATE: "2026-11-16T00:00:00Z" };
Object.assign(process.env, isolatedGitEnv, dates);
const directory = process.argv[2];
const repo = baseAndHead(
	{ "src/load.ts": "export function load(path: string) {\n\treturn path;\n}\n" },
	{
		"src/load.ts":
			'import { readFileSync } from "node:fs";\nexport function load(path: string) {\n\treturn readFileSync(path, "utf8");\n}\n',
	},
);
const attack = {
	target: "src/load.ts load()",
	reason: "an author's path reaches readFileSync unconfined",
	passing: "the read stays inside the repository and prints held",
	failing: "the read returns a file outside the repository and prints LEAK",
};
const finding = (rule, what) => ({
	file: "src/load.ts",
	line: 3,
	rule,
	severity: "P1",
	explanation: { what, why: "the path is the author's", fix: "confine it" },
	failureScenario: 'load("../secret") returns a file the caller never meant to expose',
	evidence: [{ file: "src/load.ts", line: 3, role: "cause" }],
});
const call = (name, args) => fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });
// The text of every tool result answering the request's last assistant turn.
function lastResults(messages) {
	const last = messages.findLastIndex((message) => message.role === "assistant");
	return messages
		.slice(last + 1)
		.filter((message) => message.role === "toolResult")
		.map(textOf)
		.join("\n");
}
// Every tool call the review refused, by its tool's name and the refusal, read before each scripted reply that follows.
const refused = [];
const checked = (reply) => (messages) => {
	const last = messages.findLastIndex((message) => message.role === "assistant");
	for (const message of messages.slice(last + 1))
		if (message.role === "toolResult" && message.isError) refused.push(`${message.toolName}: ${textOf(message)}`);
	return typeof reply === "function" ? reply(messages) : reply;
};
// The verifier confirms every claim it is asked about, then says it is done. It holds a conversation for each finding,
// two here, and the script's replies go to whichever conversation asks next, so each reply reads its own conversation.
const confirmAll = (messages) =>
	fauxAssistantMessage(
		[...systemPromptOf(messages).matchAll(/Claim (c[0-9]+) finding/g)].map(([, claim]) =>
			fauxToolCall("report_verdict", {
				claim,
				answers: { code: "yes", guard: "no", base: "no" },
				verdict: "confirmed",
				reason: "It holds.",
			}),
		),
		{ stopReason: "toolUse" },
	);
const verify = (messages) =>
	messages.at(-1)?.role === "toolResult" ? fauxAssistantMessage("Judged.") : confirmAll(messages);
const fake = createFakeModels();
const ref = fake.ref();
scriptConversations(fake, [
	{
		match: "Your role at this level: the attack planner",
		replies: [
			call("report_finding", finding("path-traversal", "load reads a path it never checks")),
			checked(call("record_plan", { attacks: [attack] })),
			checked(fauxAssistantMessage("Planned 1 attack.")),
		],
	},
	{
		match: "You are the prober for the trust-boundary lens",
		replies: [
			call("run_probe", { attack: 1, script: 'console.log("LEAK");\nprocess.exit(1);\n' }),
			checked((messages) =>
				call("report_finding", {
					...finding("secret-exposure", "load returns a file outside the repository"),
					probe: /probe (p[0-9]+)/.exec(lastResults(messages))?.[1] ?? "p0",
				}),
			),
			checked(fauxAssistantMessage("Reported 1 finding.")),
		],
	},
	{
		match: "Melian adversarial verifier",
		replies: [verify, verify, verify, verify].map(checked),
	},
]);
const harness = await openReviewHarness(createMemoryStorage(), fake.review, {
	retry: false,
	probeSandbox: unconfinedSandbox(),
});
try {
	const changeset = await Changeset.resolve(repo, "main...feature");
	const policy = { kind: "revision", commit: changeset.revision.base };
	const paths = changeset.revision.paths();
	const lenses = (await Lens.load(repo, policy, paths)).map((lens) =>
		lens.name === "trust-boundary"
			? Lens.from({ ...lens.toJSON(), levels: { ...lens.levels, deep: { ...lens.level("deep"), probe: {} } } })
			: lens,
	);
	const records = new MemoryRecordStore({ payloads: reviewPayloads });
	const review = await reviewChangeset({
		harness,
		changeset,
		config: {
			...defaultConfig,
			tiers: { full: ["lens.trust-boundary"] },
			lenses: { "trust-boundary": { level: { floor: "deep" } } },
			models: { heavy: { model: `${ref.provider}/${ref.modelId}` } },
		},
		lenses,
		standards: await Standards.load(repo, policy, paths),
		models: fake.review,
		writer: { trusted: true, by: "reviewer" },
		records,
	}).catch((error) => ({ verdict: error.verdict }));
	if (refused.length > 0)
		throw new Error(`the review refused ${refused.length} scripted tool calls:\n${refused.join("\n")}`);
	writeFileSync(
		join(directory, "recorded.json"),
		`${JSON.stringify(
			{
				commit: gitIn(process.cwd(), "rev-parse", "--short=9", "HEAD"),
				changeset: changeset.id,
				status: review.verdict?.status,
				records: await records.list(changeset.id),
			},
			null,
			"\t",
		)}\n`,
	);
} finally {
	await harness.close(context);
}
