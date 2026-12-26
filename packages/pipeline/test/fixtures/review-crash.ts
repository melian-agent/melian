// Runs a review in its own process and parks so the parent can SIGKILL it. `finding` parks once report_finding has
// committed, before the tool's result is stored, with the lens at its full budget of one finding. `legacy` offers
// report_finding as the Melian before failure scenarios defined it, and parks once a call in that shape has been
// accepted, so the parent replays it through the current tool. `request` parks in each lens's first model request.
// `adjudication` lets both lenses finish and parks at the start of adjudication, before it records a verdict. `read`
// parks once read_file has counted its call against a budget of two, before the tool's result is stored. `spent` and
// `tokens` park in the read_file call that ends the lens, once its commit has recorded the spent budget and before the
// tool's result is stored: `spent` in the second read under a budget of one call, `tokens` in the first under a budget
// of one token. `escalation` triages correctness to quick through a recorded decider, has it report a P1, and parks in
// the first model request of the careful run it escalates to, after the commit that created that run's conversation.
// `callers` is `request` with a caller section in each lens's instructions.
// `functions` is `request` with correctness at `deep`, which reads the head's functions into its prompt.
// `decision` parks in the decider's first call, with the decision task live and named by the decision document.
// `replacement` first records a verdict, then parks in replacement triage after its decision commit.
// `lowered-verdict` has the verifier confirm the claim and lower it one step, and parks once report_verdict has
// committed, before the tool's result is stored and before adjudication.
// `wave` lets correctness finish while contracts parks in its first model request, and parks once the wave that verifies
// correctness's claim has committed its report_verdict, before the tool's result is stored.
// `again-verdict` has the verifier settle its first ask with no verdict, and parks once its second ask's report_verdict
// has committed, before the tool's result is stored.
import { Changeset, type Decider, defaultConfig, Lens, severitySchema } from "@melian-agent/core";
import { RecordedDecider } from "@melian-agent/decisions";
import { AdjudicationTask } from "../../src/adjudication.ts";
import { CallerContext } from "../../src/callers.ts";
import { decisionExtension } from "../../src/decisions.ts";
import {
	backgroundContext,
	createRegistry,
	defineExtension,
	defineTask,
	defineTool,
	openHarness,
	openSqliteStorage,
	Type,
} from "../../src/harness.ts";
import { lensReadTools, reportFinding, reportVerdict } from "../../src/lens-tools.ts";
import { lensExtension, reviewChangeset } from "../../src/review.ts";
import {
	createFakeModels,
	fauxAssistantMessage,
	fauxToolCall,
	type ScriptedReply,
	scriptConversations,
	scriptVerifier,
} from "../../src/testing.ts";
import { isolatedGitEnv } from "./repo.ts";
import {
	budgetLenses,
	crashFinding,
	crashLenses,
	endingBudgets,
	legacyCrashFinding,
	record,
	twoLensTiers,
} from "./review-scenario.ts";

const [scenario, repo, database, log] = process.argv.slice(2) as [
	(
		| "finding"
		| "legacy"
		| "request"
		| "callers"
		| "functions"
		| "adjudication"
		| "read"
		| "spent"
		| "tokens"
		| "escalation"
		| "verifier"
		| "verdict"
		| "conflicting-verdict"
		| "lowered-verdict"
		| "decision"
		| "replacement"
		| "lens-failover"
		| "verifier-failover"
		| "wave"
		| "again-verdict"
		| "reports"
		| "refused-report"
	),
	string,
	string,
	string,
];
const park = () => new Promise<never>(() => setInterval(() => {}, 60_000));
Object.assign(process.env, isolatedGitEnv);

const parkedReport = defineTool({
	...reportFinding,
	execute: async (args, api, context) => {
		const result = await reportFinding.execute(args, api, context);
		record(log, { event: "finding-committed" });
		await park();
		return result;
	},
});
// `reports` and `refused-report` have correctness report one finding twice in one round. The older report commits first
// and parks before its result is stored; the newer one then commits and settles. In `reports` the newer one raises the
// finding. In `refused-report` a first round held it at P0, the older one is refused for not saying it corrects, and the
// newer one says so.
let olderCommitted = () => {};
const older = new Promise<void>((resolve) => {
	olderCommitted = resolve;
});
const orderedReport = defineTool({
	...reportFinding,
	execute: async (args, api, context) => {
		if (args.explanation.what === "First.") return reportFinding.execute(args, api, context);
		const newer = args.explanation.what === "Newer.";
		if (newer) await older;
		const result = await reportFinding.execute(args, api, context);
		if (!newer) {
			olderCommitted();
			await park();
		}
		const settled = setInterval(async () => {
			if ((await harness.getTask(api.taskId, backgroundContext))?.state.status !== "terminal") return;
			clearInterval(settled);
			record(log, { event: "newer-settled" });
		}, 10);
		return result;
	},
});
const parkedVerdict = defineTool({
	...reportVerdict,
	execute: async (args, api, context) => {
		const result = await reportVerdict.execute(args, api, context);
		if (scenario === "conflicting-verdict" && args.verdict !== "refuted") return result;
		record(log, { event: "verdict-committed" });
		await park();
		return result;
	},
});
const parkedRead = defineTool({
	...lensReadTools.read_file,
	execute: async (args, api, context) => {
		const result = await lensReadTools.read_file.execute(args, api, context);
		if (scenario !== "read" && !("control" in result)) return result;
		record(log, { event: "read-counted" });
		await park();
		return result;
	},
});
// The report_finding an older Melian offered: evidence one optional location, no failure scenario, and no
// prepareArguments, so a call in that shape is accepted and its intent committed.
const { prepareArguments: _, ...current } = reportFinding;
const legacyReport = defineTool({
	...current,
	parameters: Type.Object({
		file: Type.String(),
		line: Type.Integer(),
		rule: Type.String(),
		severity: severitySchema,
		explanation: Type.Object({ what: Type.String(), why: Type.String(), fix: Type.String() }),
		evidence: Type.Optional(Type.Object({ file: Type.String(), line: Type.Integer() })),
	}),
	execute: async () => {
		record(log, { event: "legacy-call-accepted" });
		return await park();
	},
});
const parkedAdjudication = defineTask({
	...AdjudicationTask.definition,
	phases: {
		adjudicate: async () => {
			record(log, { event: "adjudication-started" });
			await park();
		},
	},
});
// Replaces the installed melian.lenses extension by name, so the lens conversations resolve this report_finding and
// the review creates this adjudication task.
const parked = defineExtension({
	...lensExtension,
	tools: lensExtension.tools?.map((tool) =>
		tool.name === "report_verdict" &&
		["verdict", "conflicting-verdict", "lowered-verdict", "wave", "again-verdict"].includes(scenario)
			? parkedVerdict
			: tool.name === lensReadTools.read_file.name && ["read", "spent", "tokens"].includes(scenario)
				? parkedRead
				: tool.name !== reportFinding.name ||
						[
							"escalation",
							"verifier",
							"verdict",
							"conflicting-verdict",
							"lowered-verdict",
							"verifier-failover",
							"wave",
							"again-verdict",
						].includes(scenario)
					? tool
					: scenario === "legacy"
						? legacyReport
						: scenario === "reports" || scenario === "refused-report"
							? orderedReport
							: parkedReport,
	),
	tasks: lensExtension.tasks?.map((task) =>
		scenario === "adjudication" && task === AdjudicationTask ? parkedAdjudication : task,
	),
});
const registry = createRegistry();
registry.install(parked);
const decider = new RecordedDecider({
	triage: { version: "1", answers: { correctness: { distribution: { quick: 1 } } } },
});
const parkedDecider: Decider = {
	name: "parked",
	calibrated: false,
	decide: () => {
		record(log, { event: "decision-asked" });
		return park();
	},
};
if (scenario === "escalation") registry.install(decisionExtension(decider));
if (scenario === "decision" || scenario === "replacement") registry.install(decisionExtension(parkedDecider));

const fake = createFakeModels({ models: [{ id: "orchestrator" }, { id: "medium" }, { id: "heavy" }] });
const fallback = createFakeModels({ provider: "fallback-provider", models: [{ id: "heavy" }] }, fake.review);
const harness = await openHarness(await openSqliteStorage(database), {
	models: fake.models,
	registry,
	settings: { retry: { enabled: false } },
});
await harness.root(backgroundContext, { agent: { model: fake.ref("orchestrator") } });
const reported = (...reports: [what: string, severity: string, corrects?: true][]) =>
	fauxAssistantMessage(
		reports.map(([what, severity, corrects]) =>
			fauxToolCall("report_finding", {
				...crashFinding,
				severity,
				explanation: { ...crashFinding.explanation, what },
				...(corrects === undefined ? {} : { corrects }),
			}),
		),
		{ stopReason: "toolUse" },
	);
const requested = (lens: string) => () => {
	record(log, { event: "model-request", lens });
	return park();
};
const toolUse = (name: string, args: Parameters<typeof fauxToolCall>[1]) =>
	fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });
const done = fauxAssistantMessage("Done.");
const correctness: Readonly<Record<typeof scenario, readonly ScriptedReply[]>> = {
	verifier: [toolUse("report_finding", crashFinding), done],
	"verifier-failover": [toolUse("report_finding", crashFinding), done],
	"lens-failover": [fauxAssistantMessage("", { stopReason: "error", errorMessage: "HTTP 503 service unavailable" })],
	verdict: [toolUse("report_finding", crashFinding), done],
	"conflicting-verdict": [toolUse("report_finding", crashFinding), done],
	"lowered-verdict": [toolUse("report_finding", crashFinding), done],
	finding: [toolUse("report_finding", crashFinding)],
	legacy: [toolUse("report_finding", legacyCrashFinding)],
	reports: [reported(["Older.", "P2"], ["Newer.", "P1"])],
	"refused-report": [reported(["First.", "P0"]), reported(["Older.", "P2"], ["Newer.", "P2", true])],
	request: [requested("correctness")],
	callers: [requested("correctness")],
	functions: [requested("correctness")],
	adjudication: [done],
	read: [toolUse("read_file", { path: "src/user.ts" })],
	spent: [toolUse("read_file", { path: "src/user.ts" }), toolUse("read_file", { path: "src/user.ts", startLine: 7 })],
	tokens: [toolUse("read_file", { path: "src/user.ts" })],
	escalation: [toolUse("report_finding", crashFinding), done, requested("correctness")],
	decision: [done],
	replacement: [done],
	wave: [toolUse("report_finding", crashFinding), done],
	"again-verdict": [toolUse("report_finding", crashFinding), done],
};
scriptConversations(fake, [
	...(scenario === "again-verdict"
		? [
				{
					match: "Melian adversarial verifier",
					replies: [
						done,
						toolUse("report_verdict", {
							claim: "c1",
							answers: { code: "yes", guard: "no", base: "no" },
							verdict: "confirmed",
							reason: "Traced the dereference.",
							evidence: [{ file: "src/user.ts", line: 7, role: "context" }],
						}),
					],
				},
			]
		: []),
	...(["verifier", "verdict", "conflicting-verdict", "lowered-verdict", "verifier-failover", "wave"].includes(scenario)
		? [
				{
					match: "Melian adversarial verifier",
					replies: [
						scenario === "verifier-failover"
							? fauxAssistantMessage("", { stopReason: "error", errorMessage: "HTTP 503 service unavailable" })
							: scenario === "verifier"
								? requested("verifier")
								: scenario === "conflicting-verdict"
									? fauxAssistantMessage(
											["confirmed", "refuted"].map((verdict) =>
												fauxToolCall("report_verdict", {
													claim: "c1",
													answers: { code: "yes", guard: "no", base: "no" },
													verdict,
													reason: `Reported ${verdict}.`,
													evidence: [{ file: "src/user.ts", line: 7, role: "context" }],
												}),
											),
											{ stopReason: "toolUse" },
										)
									: scenario === "lowered-verdict"
										? toolUse("report_verdict", {
												claim: "c1",
												answers: { code: "yes", guard: "no", base: "no" },
												verdict: "confirmed",
												reason: "Traced the dereference.",
												evidence: [{ file: "src/user.ts", line: 6, role: "context" }],
												lower: { severity: "P2", reason: "The only caller checks for a manager first." },
											})
										: (messages: Parameters<typeof scriptVerifier>[0]) => scriptVerifier(messages),
					],
				},
			]
		: []),
	{
		match: "You are the correctness reviewer",
		// A lens that has reported its one finding is told of no file, so it reads them before.
		...(scenario === "verifier-failover" ? { reading: "first" as const } : {}),
		replies: correctness[scenario],
	},
	{
		match: "You are the contracts reviewer",
		replies: [
			scenario === "request" || scenario === "callers" || scenario === "functions" || scenario === "wave"
				? requested("contracts")
				: done,
		],
	},
]);
function lensesFor(lenses: Lens[]) {
	if (scenario === "escalation" || scenario === "decision") return lenses;
	if (scenario === "spent" || scenario === "tokens") return budgetLenses(lenses, endingBudgets[scenario]);
	return scenario === "read" ? budgetLenses(lenses) : crashLenses(lenses);
}
scriptConversations(fallback, [
	{ match: "You are the correctness reviewer", replies: [requested("correctness")] },
	{ match: "Melian adversarial verifier", replies: [requested("verifier")] },
]);
const heavy = fake.ref("heavy");
const medium = fake.ref("medium");
record(log, { event: "review-started" });
const changeset = await Changeset.resolve(repo, "main...feature");
const options = {
	harness,
	changeset,
	config: {
		...defaultConfig,
		...(scenario === "functions"
			? { lenses: { correctness: { level: { floor: "deep" as const, ceiling: "deep" as const } } } }
			: {}),
		...(scenario === "callers"
			? { static: { ...defaultConfig.static, enola: { ...defaultConfig.static.enola, enabled: true } } }
			: {}),
		tiers:
			scenario === "escalation" || scenario === "decision"
				? { ...defaultConfig.tiers, full: ["standard"] }
				: scenario === "lens-failover"
					? { full: ["lens.correctness"] }
					: twoLensTiers,
		models: {
			medium: { model: `${medium.provider}/${medium.modelId}` },
			heavy: {
				model: `${heavy.provider}/${heavy.modelId}`,
				...(scenario === "lens-failover" ? { fallbacks: ["fallback-provider/heavy"] } : {}),
			},
			...(scenario === "verifier-failover"
				? { verifier: { model: `${medium.provider}/${medium.modelId}`, fallbacks: ["fallback-provider/heavy"] } }
				: {}),
		},
	},
	...(scenario === "escalation" ? { decider } : scenario === "decision" ? { decider: parkedDecider } : {}),
	...(scenario === "callers"
		? {
				callers: CallerContext.from(
					{
						groups: [
							{
								file: "src/user.ts",
								symbol: "managerName",
								callers: [{ name: "First", kind: "symbol", file: "caller.ts", line: 1 }],
								truncated: false,
							},
						],
						issues: [],
						notes: ["Call one's note"],
						paths: ["caller.ts"],
						parts: {
							tree: "a".repeat(40),
							version: "1.2.3",
							binary: "b".repeat(64),
							config: "c".repeat(64),
						},
					},
					"/cache-root",
				),
			}
		: {}),
	lenses: lensesFor(await Lens.load(repo, { kind: "worktree" }, ["src/user.ts"])),
	checks: [],
	standards: [],
	models: fake.review,
	...(scenario === "replacement"
		? {
				policy: { kind: "revision" as const, commit: changeset.revision.base },
				origin: {
					kind: "pull-request" as const,
					repository: { owner: "test", name: "repo" },
					pullRequest: 62,
					base: changeset.revision.base,
					head: changeset.revision.head,
				},
			}
		: {}),
};
await reviewChangeset(options);
if (scenario === "replacement") {
	record(log, { event: "verdict-recorded" });
	await reviewChangeset({ ...options, decider: parkedDecider });
}
