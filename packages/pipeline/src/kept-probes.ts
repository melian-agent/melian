import { canonicalHash, type FindingPair, type KeptProbe, Revision } from "@melian-agent/core";
import { type Context, type ConversationId, defineDoc, type Harness } from "./harness.ts";
import {
	type ProbeRun,
	type ProbingEnvironment,
	probeConclusive,
	probingLimits,
	rerunPasses,
	type StoredProbeResult,
} from "./probing.ts";

// One of a report's own probes, as it ended at the commit the report was made at and at the present one.
export type RerunProbe = KeptProbe & { readonly found: StoredProbeResult; readonly here: StoredProbeResult };
// The probes of one earlier report, each of which failed again where it was found and passes now.
export type RerunReport = {
	readonly report: FindingPair;
	readonly head: string;
	readonly probes: readonly RerunProbe[];
};

// Runs one probe at `head`.
export type RunAt = (probe: Pick<KeptProbe, "script" | "files">, head: string) => Promise<ProbeRun>;

/**
 * What each probe an earlier report rests on did when a review ran it again, by revision and then by the probe's own
 * hash, the commit it ran at and which run it was. Working state: a review that resumes, or repeats at the same head,
 * reads a run that ended rather than make it again, so its verifier is shown the same evidence.
 */
export const KeptProbeRuns = defineDoc<{ runs: Record<string, Record<string, ProbeRun>> }>({
	kind: "melian.kept-probe-runs",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "current",
	initial: () => ({ runs: {} }),
});

// An earlier report a probe proved: its finding's ID, the commit it was made at, and the probes its record keeps.
export type ProvedReport = {
	readonly report: FindingPair;
	readonly finding: string;
	readonly head: string;
	readonly probes: readonly KeptProbe[];
};

// Each of `proved` once this review has run its own probes again: what a verifier is shown of it, or why it keeps waiting.
// `run` runs one probe, or says why none can run here.
export async function rerunReports(
	harness: Harness,
	root: ConversationId,
	revision: { readonly base: string; readonly head: string },
	proved: readonly ProvedReport[],
	run: () => Promise<RunAt | string>,
	context: Context,
): Promise<(RerunReport | { readonly why: string })[]> {
	if (proved.length === 0) return [];
	const runs = await run();
	if (typeof runs === "string") return proved.map(() => ({ why: `its probes cannot run here: ${runs}` }));
	const at = Revision.key(revision);
	const stored = { ...(await harness.snapshot(KeptProbeRuns, root, context))?.runs[at] };
	let left: number = probingLimits.probes;
	const outcomes: (RerunReport | { why: string })[] = [];
	for (const { report, head, probes } of proved) {
		left -= probes.length * (rerunPasses + 1);
		if (left < 0) {
			outcomes.push({ why: `this review already ran the ${probingLimits.probes} probes it may` });
			continue;
		}
		const once = async ({ script, files }: KeptProbe, name: string, head: string) => {
			const key = JSON.stringify([canonicalHash({ script, files }), head, name]);
			const known = stored[key];
			if (known !== undefined && "result" in known && probeConclusive(known.result)) return known;
			const made = await runs({ script, files }, head);
			stored[key] = made;
			await (await harness.root(context)).commit(async (tx) => {
				const document = await tx.doc(KeptProbeRuns, root);
				document.runs = { ...document.runs, [at]: { ...document.runs[at], [key]: made } };
			}, context);
			return made;
		};
		const ran = await rerun(head, probes, revision.head, once);
		outcomes.push(typeof ran === "string" ? { why: ran } : { report, head, probes: ran });
	}
	return outcomes;
}

// How each of a report's probes ended then and now, or why no verifier is asked: the present head first, since a probe
// that still fails there needs no other run.
async function rerun(
	found: string,
	probes: readonly KeptProbe[],
	present: string,
	once: (probe: KeptProbe, name: string, head: string) => Promise<ProbeRun>,
): Promise<RerunProbe[] | string> {
	const here = new Map<KeptProbe, StoredProbeResult>();
	for (const pass of Array(rerunPasses).keys())
		for (const probe of probes) {
			const run = await once(probe, `here ${pass}`, present);
			// Why is the head's own text at times, so it stays out of what the review says.
			if ("refused" in run) return "its probe could not run at this commit";
			if (!probeConclusive(run.result)) return "its probe did not run to an end at this commit, which shows nothing";
			if (run.result.exitCode !== 0) return "its probe still fails at this commit";
			here.set(probe, run.result);
		}
	const both: RerunProbe[] = [];
	for (const probe of probes) {
		const run = await once(probe, "found", found);
		if ("refused" in run) return `its probe could not run at ${found.slice(0, 12)}, where it was found`;
		if (!probeConclusive(run.result) || run.result.exitCode !== probe.exit)
			return `its probe did not fail at ${found.slice(0, 12)} as it did when it was found, so its passing now shows nothing`;
		both.push({ ...probe, found: run.result, here: here.get(probe)! });
	}
	return both;
}
