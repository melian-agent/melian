// Runs a review of a level that probes in its own process: the planner reports plannerFinding at P1 by reading, and the
// prober first reports its ID at P2 on a failing probe. Parks once that report has committed, before the tool's result
// is stored, so the parent can SIGKILL it there and replay the report.
import { reportFinding } from "../../src/lens-tools.ts";
import { fauxAssistantMessage, fauxToolCall, textOf } from "../../src/testing.ts";
import { probingReview } from "./probing-scenario.ts";
import { isolatedGitEnv } from "./repo.ts";
import { plannerFinding, proberRestatement } from "./review-scenario.ts";
import { record } from "./spike.ts";

const [repo, database, log] = process.argv.slice(2) as [string, string, string];
Object.assign(process.env, isolatedGitEnv);
// The lens extension holds this object, so a prober's report parks once its commit is done.
const execute = reportFinding.execute;
reportFinding.execute = async (args, api, context) => {
	const result = await execute(args, api, context);
	if (args.probe === undefined) return result;
	record(log, { event: "prober-report-committed" });
	return await new Promise<never>(() => setInterval(() => {}, 60_000));
};
const toolUse = (name: string, args: Record<string, unknown>) =>
	fauxAssistantMessage([fauxToolCall(name, args as Parameters<typeof fauxToolCall>[1])], { stopReason: "toolUse" });
const attack = { target: "src/user.ts", reason: "r", passing: "p", failing: "f" };
const { review } = await probingReview(repo, database, {
	first: {
		planner: [
			toolUse("report_finding", plannerFinding),
			toolUse("record_plan", { attacks: [attack] }),
			fauxAssistantMessage("Planned 1 attack."),
		],
		prober: [
			toolUse("run_probe", { attack: 1, script: "process.exit(1);\n" }),
			(messages) => {
				const probe = /probe (p[0-9]+)/.exec(textOf(messages.at(-1)!))?.[1] ?? "p0";
				return toolUse("report_finding", { ...proberRestatement, probe });
			},
		],
	},
	second: { planner: [], prober: [] },
});
await review();
