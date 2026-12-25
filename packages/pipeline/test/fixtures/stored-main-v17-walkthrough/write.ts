import { rmSync } from "node:fs";
import { Changeset, defaultConfig, Revision } from "@melian-agent/core";
import {
	backgroundContext as context,
	createReviewRegistry,
	openHarness,
	openSqliteStorage,
	summarizeReview,
} from "@melian-agent/pipeline";
import {
	createFakeModels,
	fauxAssistantMessage,
	fauxToolCall,
	scriptConversations,
} from "@melian-agent/pipeline/testing";
import { VerdictDocument } from "../../../src/adjudication.ts";
import { baseAndHead, isolatedGitEnv } from "../repo.ts";

// Stores a pull-request provenance and runs one walkthrough on a scripted light model, into the SQLite file named by
// the first argument, and prints the verdict document with its version, the revision and the root's ID.
const [path] = process.argv.slice(2);
Object.assign(process.env, isolatedGitEnv);
const repo = baseAndHead({ "src/a.ts": "export const a = 1;\n" }, { "src/a.ts": "export const a = 2;\n" });
const changeset = await Changeset.resolve(repo, "main...feature");
const models = createFakeModels({ models: [{ id: "scripted" }] });
scriptConversations(models, [
	{
		match: "You write Melian's walkthrough",
		replies: [
			fauxAssistantMessage(
				[
					fauxToolCall("record_walkthrough", {
						summary: "Changes a value.",
						files: [{ path: "src/a.ts", summary: "Changes a." }],
					}),
				],
				{ stopReason: "toolUse" },
			),
		],
	},
]);
const harness = await openHarness(await openSqliteStorage(path!), {
	models: models.models,
	registry: createReviewRegistry(),
	settings: { retry: { enabled: false } },
});
try {
	const root = await harness.root(context);
	const revision = Revision.key(changeset.revision);
	await root.commit(async (tx) => {
		(await tx.doc(VerdictDocument, root.id)).provenance = {
			[revision]: { kind: "pull-request", policy: `revision:${changeset.revision.base}`, manifest: [], lenses: [] },
		};
	}, context);
	const ref = models.ref("scripted");
	await summarizeReview({
		harness,
		changeset,
		config: { ...defaultConfig, models: { light: { model: `${ref.provider}/${ref.modelId}` } } },
		models: models.review,
	});
	const value = await harness.snapshot(VerdictDocument, root.id, context);
	process.stdout.write(
		`${JSON.stringify({ root: root.id, revision, version: VerdictDocument.definition.version, value }, null, 2)}\n`,
	);
} finally {
	await harness.close(context);
	rmSync(repo, { recursive: true, force: true });
}
