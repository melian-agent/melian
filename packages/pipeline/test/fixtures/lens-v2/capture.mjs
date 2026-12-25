// Copy to 94e97e4e's root; pass the output directory. Reviews one change at a level that probes into a SQLite store:
// the plan holds five attacks on one defect, the prober's five probes each exit 137, and it reports one finding five
// times, once on each probe. Its melian.lens document, at version 2, lists the five reports and marks none as an answer.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { Changeset, defaultConfig, Lens, Revision, Standards } from "./packages/core/src/index.ts";
import {
	backgroundContext as context,
	openReviewHarness,
	openSqliteStorage,
	reviewChangeset,
} from "./packages/pipeline/src/index.ts";
import { LensDocument } from "./packages/pipeline/src/lens-tools.ts";
import { ReviewIndex } from "./packages/pipeline/src/review-index.ts";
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

// Fixed dates, so the test that reopens the store builds the same commits.
const dates = { GIT_AUTHOR_DATE: "2026-12-25T00:00:00Z", GIT_COMMITTER_DATE: "2026-12-25T00:00:00Z" };
Object.assign(process.env, isolatedGitEnv, dates);
const directory = process.argv[2];
const repo = baseAndHead(
	{ "src/load.ts": "export function load(path: string) {\n\treturn path;\n}\n" },
	{
		"src/load.ts":
			'import { readFileSync } from "node:fs";\nexport function load(path: string) {\n\treturn readFileSync(path, "utf8");\n}\n',
	},
);
const attack = [
	{
		target: "src/load.ts load()",
		reason: "an author's path reaches readFileSync unconfined",
		passing: "the read stays inside the repository and prints held",
		failing: "the read returns a file outside the repository and prints LEAK",
	},
][0];
const attacks = [attack, attack, attack, attack, attack];
const call = (name, args) => fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });
const fake = createFakeModels();
const ref = fake.ref();
scriptConversations(fake, [
	{
		match: "Your role at this level: the attack planner",
		replies: [call("record_plan", { attacks }), fauxAssistantMessage("Planned 5 attacks.")],
	},
	{
		match: "You are the prober for the trust-boundary lens",
		replies: [
			...attacks.map((_, index) => call("run_probe", { attack: index + 1, script: "process.exit(137);\n" })),
			...attacks.map((_, index) => (messages) => {
				const probes = [
					...new Set(
						[
							...messages
								.map(textOf)
								.join("\n")
								.matchAll(/probe (p[0-9]+)/g),
						].map((each) => each[1]),
					),
				];
				return call("report_finding", {
					file: "src/load.ts",
					line: 3,
					rule: "path-traversal",
					severity: "P1",
					explanation: { what: "load reads any path", why: "the path is the author's", fix: "confine it" },
					failureScenario: 'load("fixture/leak.txt") returns LEAK, a file the caller never meant to expose',
					evidence: [{ file: "src/load.ts", line: 3, role: "cause" }],
					probe: probes[index],
				});
			}),
			fauxAssistantMessage("Reported 1 finding."),
		],
	},
	{
		match: "Melian adversarial verifier",
		replies: [
			(messages) => {
				const claim = /Claim (c[0-9]+) finding/.exec(systemPromptOf(messages))[1];
				return call("report_verdict", {
					claim,
					answers: { code: "yes", guard: "no", base: "no" },
					verdict: "confirmed",
					reason: "The probe failed again.",
				});
			},
			fauxAssistantMessage("Judged."),
		],
	},
]);
const storage = await openSqliteStorage(join(directory, "state.sqlite"));
const harness = await openReviewHarness(storage, fake.review, { retry: false, probeSandbox: unconfinedSandbox() });
try {
	const changeset = await Changeset.resolve(repo, "main...feature");
	const policy = { kind: "revision", commit: changeset.revision.base };
	const paths = changeset.revision.paths();
	const lenses = (await Lens.load(repo, policy, paths)).map((lens) =>
		lens.name === "trust-boundary"
			? Lens.from({
					...lens.toJSON(),
					levels: { ...lens.levels, deep: { ...lens.level("deep"), probe: {} } },
				})
			: lens,
	);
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
	});
	const revision = Revision.key(changeset.revision);
	const reviewer = harness.harness;
	const root = await reviewer.root(context);
	const entry = (await reviewer.snapshot(ReviewIndex, root.id, context)).reviews[revision];
	const task = await reviewer.getTask(entry.task, context);
	const record = review.verdict.ran.find(({ name }) => name === "lens.trust-boundary");
	const { prober } = Object.values(task.state.outcome.result)[0].probing;
	const document = await reviewer.snapshot(LensDocument, prober, context);
	writeFileSync(
		join(directory, "recorded.json"),
		`${JSON.stringify(
			{
				commit: gitIn(process.cwd(), "rev-parse", "--short=8", "HEAD"),
				base: gitIn(repo, "rev-parse", "main"),
				head: gitIn(repo, "rev-parse", "feature"),
				revision,
				lensTask: { id: entry.task, version: task.version, result: task.state.outcome.result },
				prober,
				spend: document.spend,
				record,
			},
			null,
			2,
		)}\n`,
	);
} finally {
	await harness.close();
}
