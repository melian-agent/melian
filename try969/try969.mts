// Issue #969: runs the conventions reviewer alone over past changes, one arm at a time.
// node --conditions=@melian-agent/source conventions-test.mts <out dir> <cap $> <arm,arm> <pull,pull>
// Dry by default: a scripted model answers and nothing is spent. MELIAN_969_SPEND=1 asks real models.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Lens } from "../packages/core/src/index.ts";
import { liveModels } from "../packages/evals/src/credentials.ts";
import { runRange } from "../packages/evals/src/goldens.ts";
import { createFakeModels, fauxAssistantMessage } from "../packages/pipeline/src/testing.ts";

const repo = process.cwd();
const verifier = "anthropic/claude-sonnet-5-5";
const arms: Record<string, { model: string }> = {
	new: { model: "anthropic/claude-opus-5-5" },
};

const [out, capText, armText, pullText] = process.argv.slice(2);
if (!out || !capText || !armText || !pullText) throw new Error("usage: <out dir> <cap $> <arms> <pulls>");
const spend = process.env.MELIAN_969_SPEND === "1";
mkdirSync(out, { recursive: true });

// Base and head of each pull request's largest full review.
const changes: Record<string, [string, string]> = JSON.parse(
	readFileSync(new URL("changes957.json", import.meta.url), "utf8"),
);

// What our conventions reviewer's file will list.
const standards = {
	name: [
		"docs/guidelines/*.md",
		"AGENTS.md#Learnings",
		"AGENTS.md#Delegation and the review loop",
		"AGENTS.md#Working in a cloud session",
		"AGENTS.md#Agents and the working tree",
	],
};

const spent = () =>
	readdirSync(out)
		.filter((name) => name.endsWith(".json"))
		.reduce((sum, name) => sum + (JSON.parse(readFileSync(join(out, name), "utf8")).cost ?? 0), 0);

for (const pull of pullText.split(","))
	for (const arm of armText.split(",")) {
		const chosen = arms[arm];
		const change = changes[pull];
		if (chosen === undefined || change === undefined) throw new Error(`no arm ${arm}, or no change ${pull}`);
		const { model } = chosen;
		const [base, head] = change;
		const file = join(out, `${pull}-${arm}.json`);
		if (existsSync(file)) {
			console.log(pull, arm, "already run");
			continue;
		}
		if (spent() >= Number(capText)) {
			console.log(`stopped: $${spent().toFixed(2)} is spent, and the cap is $${capText}`);
			process.exit(3);
		}
		const asked: string[] = [];
		let route = model;
		let checker = verifier;
		let models: Awaited<ReturnType<typeof liveModels>>;
		if (spend) models = await liveModels(repo);
		else {
			const fake = createFakeModels({ models: [{ id: "dry", contextWindow: 1_000_000 }] });
			const answer = (request: unknown) => {
				asked.push(JSON.stringify(request));
				return fauxAssistantMessage("Done.");
			};
			fake.provider.setResponses(Array.from({ length: 8 }, () => answer));
			const ref = fake.ref("dry");
			route = `${ref.provider}/${ref.modelId}`;
			checker = route;
			models = fake.review;
		}
		const started = Date.now();
		const record: Record<string, unknown> = { pull, arm, base, head, model: spend ? model : "dry" };
		try {
			const run = await runRange(
				{
					repo,
					base,
					range: `${base}...${head}`,
					writer: { trusted: false, detail: "a measurement" },
					policy: base,
					// The mode's own model leaves a tier the policy already routes alone, so the route is set here.
					scope: (config, lenses) => ({
						config: {
							...config,
							tiers: { ...config.tiers, full: ["lens.conventions"] },
							stages: { ...config.stages, "pull-request": "full" },
							models: {
								...config.models,
								light: { model: route },
								medium: { model: route },
								heavy: { model: route, thinking: "high" },
							},
						},
						lenses: lenses
							.filter((lens) => lens.name === "conventions")
							.map((lens) => Lens.from({ ...lens.toJSON(), standards })),
					}),
				},
				{ kind: "live", models, verifierModel: checker, store: join(out, `${pull}-${arm}.sqlite`) },
			);
			Object.assign(record, {
				cost: run.telemetry.total?.total.cost.total ?? 0,
				usage: run.telemetry.total,
				stages: run.telemetry.stages,
				ran: run.verdict.ran,
				notRun: run.verdict.notRun,
				notes: run.notes,
				sightings: run.sightings,
				findings: run.findings,
			});
		} catch (error) {
			const { telemetry } = error as { telemetry?: { total?: { total: { cost: { total: number } } } } };
			Object.assign(record, { cost: telemetry?.total?.total.cost.total ?? 0, error: String(error) });
		}
		record.seconds = Math.round((Date.now() - started) / 1000);
		writeFileSync(file, JSON.stringify(record, null, "\t"));
		const found = record.error ?? `${(record.sightings as unknown[]).length} findings`;
		const dry = spend ? "" : `dry: the first request is ${asked[0]?.length} characters`;
		console.log(pull, arm, found, `$${(record.cost as number).toFixed(2)}`, `${record.seconds}s`, dry);
		if (!spend && asked[0] !== undefined) writeFileSync(join(out, `${pull}-${arm}.request.txt`), asked[0]);
		if (record.error !== undefined && spend) process.exit(1);
	}
