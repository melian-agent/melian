// Copy to the recording commit's root; pass the output directory and that commit. Reviews two changes whose
// correctness lens has a variant for services/pay/: one where the plan refuses the variant and the root's lens runs,
// one where triage skips the root's lens and the variant runs. Exports each review's records, and writes them as JSON.
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	Changeset,
	defaultConfig,
	Lens,
	MemoryRecordStore,
	ReviewPlan,
	reviewPayloads,
} from "./packages/core/src/index.ts";
import { RecordedDecider } from "./packages/decisions/src/index.ts";
import {
	backgroundContext as context,
	createMemoryStorage,
	planInputs,
	ReviewHarness,
	reviewChangeset,
} from "./packages/pipeline/src/index.ts";
import { createFakeModels, fauxAssistantMessage, scriptConversations } from "./packages/pipeline/src/testing.ts";
import { baseAndHead, isolatedGitEnv, lines, writeFiles } from "./packages/pipeline/test/fixtures/repo.ts";

const dates = { GIT_AUTHOR_DATE: "2026-12-13T00:00:00Z", GIT_COMMITTER_DATE: "2026-12-13T00:00:00Z" };
Object.assign(process.env, isolatedGitEnv, dates);
const [directory, commit] = process.argv.slice(2);
const variant = (own) =>
	lines("---", "name: correctness", "extends: correctness", ...own, "---", "Check the payments too.");

async function exported({ files, own, after, config, decider, plan }) {
	const repo = baseAndHead(
		{ ...files, "services/pay/.melian/lenses/correctness/LENS.md": variant(own) },
		{ "src/a.ts": lines("export const a = 2;"), "services/pay/b.ts": lines("export const b = 2;") },
	);
	const fake = createFakeModels({ models: [{ id: "orchestrator" }, { id: "light" }, { id: "heavy" }] });
	const route = (id) => `${fake.ref(id).provider}/${id}`;
	const harness = await ReviewHarness.open(createMemoryStorage(), fake.review, {
		retry: false,
		...(decider === undefined ? {} : { decider }),
	});
	try {
		await harness.harness.root(context, { agent: { model: fake.ref("orchestrator") } });
		after?.(repo);
		const lenses = await Lens.load(repo, { kind: "worktree" }, ["src/a.ts", "services/pay/b.ts"]);
		const configured = config(route);
		scriptConversations(fake, [
			{ match: "", replies: Array.from({ length: 8 }, () => fauxAssistantMessage("No findings.")) },
		]);
		const changeset = await Changeset.resolve(repo, "main...feature");
		const store = new MemoryRecordStore({ payloads: reviewPayloads });
		const { catalog, credentials } = await planInputs(fake.review);
		const review = await reviewChangeset({
			harness: harness.harness,
			changeset,
			config: configured,
			lenses,
			standards: [],
			models: fake.review,
			checks: [],
			policy: { kind: "worktree" },
			records: store,
			...(decider === undefined ? {} : { decider }),
			...(plan === undefined ? {} : { plan: plan(configured, lenses, catalog, credentials) }),
		}).catch((error) => ({ verdict: error.verdict }));
		return {
			changeset: changeset.id,
			revision: changeset.revision,
			status: review.verdict?.status,
			records: await store.list(changeset.id),
		};
	} finally {
		await harness.close(context);
		rmSync(repo, { recursive: true, force: true });
	}
}

const files = { "src/a.ts": lines("export const a = 1;"), "services/pay/b.ts": lines("export const b = 1;") };
const refused = await exported({
	files,
	own: ["tier: light"],
	config: (route) => ({
		...defaultConfig,
		tiers: { full: ["lens.correctness"] },
		models: {
			heavy: { model: route("heavy") },
			light: { model: "nowhere/m", accept: ["nowhere/m"], unavailable: "fail" },
		},
	}),
	plan: (config, lenses, catalog, credentials) =>
		ReviewPlan.resolve({
			config,
			routes: { committed: config.models, overridden: {}, lensTiers: {}, retiered: {} },
			catalog,
			credentials,
			lenses,
			checks: ["lens.correctness"],
		}),
});
const triaged = await exported({
	files,
	own: [],
	after: (repo) =>
		writeFiles(repo, {
			"src/melian.yaml": lines("lenses:", "  correctness:", "    level: { floor: skip }"),
			"services/pay/melian.yaml": lines("lenses:", "  correctness:", "    level: { floor: quick }"),
		}),
	config: (route) => ({
		...defaultConfig,
		tiers: { full: ["lens.correctness"] },
		models: { light: { model: route("light") }, heavy: { model: route("heavy") } },
	}),
	decider: new RecordedDecider(
		{ triage: { version: "1", answers: { correctness: { distribution: { skip: 1 } } } } },
		{ name: "recorded", calibrated: false },
	),
});
writeFileSync(join(directory, "recorded.json"), `${JSON.stringify({ commit, refused, triaged }, null, "\t")}\n`);
