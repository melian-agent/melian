// Copy to de9538c09's root; pass the output directory. Reviews one change of two files into a SQLite store: the lens
// reads one file's whole diff, and the first two of the other's five rows. Its melian.lens document is at version 3.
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
} from "./packages/pipeline/src/testing.ts";
import { baseAndHead, gitIn, isolatedGitEnv } from "./packages/pipeline/test/fixtures/repo.ts";

const dates = { GIT_AUTHOR_DATE: "2026-12-31T00:00:00Z", GIT_COMMITTER_DATE: "2026-12-31T00:00:00Z" };
Object.assign(process.env, isolatedGitEnv, dates);
const directory = process.argv[2];
const repo = baseAndHead(
	{ "src/a.ts": "export const a = 1;\n", "src/b.ts": `${"b".repeat(30_000)}\n${"c".repeat(30_000)}\n` },
	{ "src/a.ts": "export const a = 2;\n", "src/b.ts": `${"d".repeat(30_000)}\n${"e".repeat(30_000)}\n` },
);
const fake = createFakeModels();
const ref = fake.ref();
const read = (path) => fauxAssistantMessage(fauxToolCall("read_diff", { paths: [path] }), { stopReason: "toolUse" });
scriptConversations(fake, [
	{
		match: "You are the correctness reviewer",
		replies: [read("src/a.ts"), read("src/b.ts"), fauxAssistantMessage("Done."), fauxAssistantMessage("Done.")],
	},
]);
const storage = await openSqliteStorage(join(directory, "state.sqlite"));
const harness = await openReviewHarness(storage, fake.review, { retry: false });
try {
	const changeset = await Changeset.resolve(repo, "main...feature");
	const policy = { kind: "revision", commit: changeset.revision.base };
	const paths = changeset.revision.paths();
	await reviewChangeset({
		harness,
		changeset,
		config: {
			...defaultConfig,
			tiers: { full: ["lens.correctness"] },
			models: { heavy: { model: `${ref.provider}/${ref.modelId}` } },
		},
		lenses: await Lens.load(repo, policy, paths),
		standards: await Standards.load(repo, policy, paths),
		models: fake.review,
	});
	const reviewer = harness.harness;
	const root = await reviewer.root(context);
	const entry = (await reviewer.snapshot(ReviewIndex, root.id, context)).reviews[Revision.key(changeset.revision)];
	const task = await reviewer.getTask(entry.task, context);
	const [{ conversation }] = Object.values(task.state.outcome.result);
	const { diffRead, told } = await reviewer.snapshot(LensDocument, conversation, context);
	const commit = gitIn(process.cwd(), "rev-parse", "--short=8", "HEAD");
	writeFileSync(
		join(directory, "recorded.json"),
		`${JSON.stringify({ commit, conversation, diffRead, told }, null, 2)}\n`,
	);
} finally {
	await harness.close();
}
