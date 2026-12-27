// Issue #957: runs the conventions reviewer alone over past changes, one arm at a time.
// node --conditions=@melian-agent/source conventions-test.mts <out dir> <cap $> <arm,arm> <pull,pull>
// Dry by default: a scripted model answers and nothing is spent. MELIAN_957_SPEND=1 asks real models.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { liveModels } from "./packages/evals/src/credentials.ts";
import { runRange } from "./packages/evals/src/goldens.ts";
import { createFakeModels, fauxAssistantMessage } from "./packages/pipeline/src/testing.ts";

const repo = process.cwd();
const verifier = "anthropic/claude-sonnet-5-5";
const arms: Record<string, { model: string; rules: "all" | "few" }> = {
	sol: { model: "openai-codex/gpt-6.1-sol", rules: "all" },
	opus: { model: "anthropic/claude-opus-5-5", rules: "all" },
	"sol-few": { model: "openai-codex/gpt-6.1-sol", rules: "few" },
	"opus-few": { model: "anthropic/claude-opus-5-5", rules: "few" },
	sonnet: { model: "anthropic/claude-sonnet-5-5", rules: "all" },
	haiku: { model: "anthropic/claude-haiku-5-5", rules: "all" },
	luna: { model: "openai-codex/gpt-6-luna", rules: "all" },
	"sonnet-few": { model: "anthropic/claude-sonnet-5-5", rules: "few" },
	"haiku-few": { model: "anthropic/claude-haiku-5-5", rules: "few" },
	"luna-few": { model: "openai-codex/gpt-6-luna", rules: "few" },
};

const [out, capText, armText, pullText] = process.argv.slice(2);
if (!out || !capText || !armText || !pullText) throw new Error("usage: <out dir> <cap $> <arms> <pulls>");
const spend = process.env.MELIAN_957_SPEND === "1";
mkdirSync(out, { recursive: true });

// Base and head of each pull request's largest full review.
const changes: Record<string, [string, string]> = JSON.parse(
	readFileSync(new URL("changes957.json", import.meta.url), "utf8"),
);

const git = (args: string[], input?: string, env: Record<string, string> = {}) =>
	execFileSync("git", args, {
		cwd: repo,
		encoding: "utf8",
		maxBuffer: 1 << 30,
		env: { ...process.env, ...env },
		...(input === undefined ? {} : { input }),
	});

const aboutProcess =
	/^(Learnings|Delegation and the review loop|Working in a cloud session|Agents and the working tree)$/;

// AGENTS.md without its process sections, and each package's own rules with its guidelines named, not included.
function fewer(path: string, text: string): string {
	if (path === "AGENTS.md")
		return text
			.split(/^(?=## )/m)
			.filter((part) => !aboutProcess.test(part.match(/^## (.*)$/m)?.[1]?.trim() ?? ""))
			.join("");
	const line = /^@\.\.\/\.\.\/(docs\/guidelines\/\S+)$/gm;
	const named = [...text.matchAll(line)].map((match) => `\`${match[1]}\``);
	if (named.length === 0) return text;
	const note = `This package's guidelines are ${named.join(", ")}. They are not included here. When the change alters behaviour, a table row, a key or a limit that one of them could state, find the passage with \`search\` and read it with \`read_file\`, and report it when the change has made it wrong.`;
	let first = true;
	return text.replace(line, () => {
		if (!first) return "";
		first = false;
		return note;
	});
}

// A commit with the base's tree and those files changed, for the review to read its rules from. It is never pushed.
function trimmed(base: string): string {
	const env = { GIT_INDEX_FILE: join(out!, `index-${base}`) };
	git(["read-tree", base], undefined, env);
	for (const path of git(["ls-tree", "-r", "--name-only", base]).split("\n")) {
		if (path !== "AGENTS.md" && !/^packages\/[^/]+\/AGENTS\.md$/.test(path)) continue;
		const oid = git(["hash-object", "-w", "--stdin"], fewer(path, git(["show", `${base}:${path}`]))).trim();
		git(["update-index", "--cacheinfo", `100644,${oid},${path}`], undefined, env);
	}
	const tree = git(["write-tree"], undefined, env).trim();
	const date = "2026-12-27T00:00:00Z";
	return git(["commit-tree", tree, "-p", base, "-m", "fewer rules, for a measurement"], undefined, {
		GIT_AUTHOR_NAME: "t",
		GIT_AUTHOR_EMAIL: "t@example.com",
		GIT_AUTHOR_DATE: date,
		GIT_COMMITTER_NAME: "t",
		GIT_COMMITTER_EMAIL: "t@example.com",
		GIT_COMMITTER_DATE: date,
	}).trim();
}

const spent = () =>
	readdirSync(out)
		.filter((name) => name.endsWith(".json"))
		.reduce((sum, name) => sum + (JSON.parse(readFileSync(join(out, name), "utf8")).cost ?? 0), 0);

for (const pull of pullText.split(","))
	for (const arm of armText.split(",")) {
		const chosen = arms[arm];
		const change = changes[pull];
		if (chosen === undefined || change === undefined) throw new Error(`no arm ${arm}, or no change ${pull}`);
		const { model, rules } = chosen;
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
		const record: Record<string, unknown> = { pull, arm, base, head, model: spend ? model : "dry", rules };
		try {
			const run = await runRange(
				{
					repo,
					base,
					range: `${base}...${head}`,
					writer: { trusted: false, detail: "a measurement" },
					policy: rules === "few" ? trimmed(base) : base,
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
						lenses: lenses.filter((lens) => lens.name === "conventions"),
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
