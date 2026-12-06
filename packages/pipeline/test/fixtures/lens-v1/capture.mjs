// Copy to 25fd238d's root; pass the output directory. Reviews one change with the correctness lens into a SQLite store.
// The lens reads two lines of a changed file with read_file and ends, so its melian.lens document, at version 1,
// holds the lens's policy and its tool spend, and no record of a diff read.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { Changeset, defaultConfig, Lens, Revision } from "./packages/core/src/index.ts";
import {
	backgroundContext as context,
	openReviewHarness,
	openSqliteStorage,
	reviewChangeset,
	TelemetryReader,
} from "./packages/pipeline/src/index.ts";
import { LensDocument } from "./packages/pipeline/src/lens-tools.ts";
import {
	createFakeModels,
	fauxAssistantMessage,
	fauxToolCall,
	scriptConversations,
} from "./packages/pipeline/src/testing.ts";
import { baseAndHead, gitIn, isolatedGitEnv } from "./packages/pipeline/test/fixtures/repo.ts";

// Fixed dates, so the test that reopens the store builds the same commits.
const dates = { GIT_AUTHOR_DATE: "2026-12-06T00:00:00Z", GIT_COMMITTER_DATE: "2026-12-06T00:00:00Z" };
Object.assign(process.env, isolatedGitEnv, dates);
const directory = process.argv[2];
const repo = baseAndHead(
	{ "src/seed.ts": "export const seed = 1;\n", "src/b.ts": "export const b = 1;\nexport const c = 2;\n" },
	{ "src/b.ts": "export const b = 2;\nexport const c = 3;\n", "src/d.ts": "export const d = 4;\n" },
);
const fake = createFakeModels();
const ref = fake.ref();
scriptConversations(fake, [
	{
		match: "You are the correctness reviewer",
		replies: [
			fauxAssistantMessage(fauxToolCall("read_file", { path: "src/b.ts", startLine: 1, maxLines: 2 }), {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage("Done."),
		],
	},
]);
const storage = await openSqliteStorage(join(directory, "state.sqlite"));
const harness = await openReviewHarness(storage, fake.review, { retry: false });
try {
	const changeset = await Changeset.resolve(repo, "main...feature");
	const policy = { kind: "revision", commit: changeset.revision.base };
	await reviewChangeset({
		harness,
		changeset,
		config: {
			...defaultConfig,
			tiers: { full: ["lens.correctness"] },
			models: { heavy: { model: `${ref.provider}/${ref.modelId}` } },
		},
		lenses: await Lens.load(repo, policy, changeset.revision.paths()),
		standards: [],
		models: fake.review,
	});
	const revision = Revision.key(changeset.revision);
	const telemetry = await TelemetryReader.open(storage).read(revision);
	const stage = telemetry.stages.find((entry) => entry.name === "melian.lens");
	const document = await harness.harness.snapshot(LensDocument, stage.conversation, context);
	writeFileSync(
		join(directory, "recorded.json"),
		`${JSON.stringify(
			{
				commit: gitIn(process.cwd(), "rev-parse", "--short=8", "HEAD"),
				base: gitIn(repo, "rev-parse", "main"),
				head: gitIn(repo, "rev-parse", "feature"),
				revision,
				conversation: stage.conversation,
				document,
				stage: { outcome: stage.outcome, shown: stage.shown, read: stage.read },
			},
			null,
			2,
		)}\n`,
	);
} finally {
	await harness.close();
}
