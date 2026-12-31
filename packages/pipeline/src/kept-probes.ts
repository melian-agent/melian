import { canonicalHash, git, type KeptProbe, type ProofResult, Revision } from "@melian-agent/core";
import { type Context, type ConversationId, defineDoc, type Harness } from "./harness.ts";
import { type ProbeRun, probeConclusive, probingLimits, rerunPasses, type StoredProbeResult } from "./probing.ts";

// One of an earlier report's probes, run again: how its last run at the present head ended, how many passes came before
// it there, and, once it passed each time, how it ended at the commit the report was made at. A run is absent where
// the probe could not run.
export type RerunProbe = KeptProbe & {
	readonly passes: number;
	readonly here?: StoredProbeResult;
	readonly found?: StoredProbeResult;
};
// What Melian can show of the probes that proved an earlier report, or why it can show none: its record keeps none, none
// may run on this host, the head refuses them all, or this review has run as many as it may.
export type RerunReport =
	| { readonly probes: readonly RerunProbe[] }
	| { readonly none: "kept" | "allowed" | "refused" | "left" };

// Runs one probe at `head`.
export type RunAt = (probe: Pick<KeptProbe, "script" | "files">, head: string) => Promise<ProbeRun>;

/**
 * What each probe of an earlier report did when a review ran it again, by revision and then by the probe's own hash, the
 * commit it ran at and which run it was. Working state: a review that resumes, or repeats at the same head, reads a run
 * that ended rather than make it again, so its verifier is shown the same evidence.
 */
export const KeptProbeRuns = defineDoc<{ runs: Record<string, Record<string, ProbeRun>> }>({
	kind: "melian.kept-probe-runs",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "current",
	initial: () => ({ runs: {} }),
});

// An earlier report a probe proved: the commit it was made at, where its record names one, and the probes it keeps.
export type ProvedReport = { readonly head: string | undefined; readonly probes: readonly KeptProbe[] | undefined };

// What each of `proved` can show a verifier, in its order, once this review has run its probes again. `run` is how one
// runs, or why none can here.
export async function rerunReports(
	harness: Harness,
	root: ConversationId,
	revision: { readonly repoRoot: string; readonly base: string; readonly head: string },
	proved: readonly ProvedReport[],
	run: () => Promise<RunAt | "allowed" | "refused">,
	context: Context,
): Promise<RerunReport[]> {
	if (!proved.some(({ probes }) => probes !== undefined)) return proved.map(() => ({ none: "kept" }));
	const runs = await run();
	const at = Revision.key(revision);
	const stored = { ...(await harness.snapshot(KeptProbeRuns, root, context))?.runs[at] };
	const once = async ({ script, files }: KeptProbe, head: string, name: string): Promise<ProbeRun> => {
		const key = JSON.stringify([canonicalHash({ script, files }), head, name]);
		const known = stored[key];
		if (known !== undefined && "result" in known && probeConclusive(known.result)) return known;
		const made = await (runs as RunAt)({ script, files }, head);
		stored[key] = made;
		await (await harness.root(context)).commit(async (tx) => {
			const document = await tx.doc(KeptProbeRuns, root);
			document.runs = { ...document.runs, [at]: { ...document.runs[at], [key]: made } };
		}, context);
		return made;
	};
	let left: number = probingLimits.probes;
	const reports: RerunReport[] = [];
	for (const { head, probes } of proved) {
		if (probes === undefined) reports.push({ none: "kept" });
		else if (typeof runs === "string") reports.push({ none: runs });
		else {
			left -= probes.length * (rerunPasses + 1);
			if (left < 0) {
				reports.push({ none: "left" });
				continue;
			}
			// Only code this change's history holds is run: nobody vouched for a commit a record alone names.
			const found = head !== undefined && (await within(revision, head)) ? head : undefined;
			const ran: RerunProbe[] = [];
			for (const probe of probes) ran.push({ ...probe, ...(await rerun(probe, revision.head, found, once)) });
			reports.push({ probes: ran });
		}
	}
	return reports;
}

async function rerun(
	probe: KeptProbe,
	present: string,
	found: string | undefined,
	once: (probe: KeptProbe, head: string, name: string) => Promise<ProbeRun>,
): Promise<Omit<RerunProbe, keyof KeptProbe>> {
	let last: ProbeRun | undefined;
	for (const passes of Array(rerunPasses).keys()) {
		last = await once(probe, present, `here ${passes}`);
		if ("refused" in last) return { passes };
		if (!probeConclusive(last.result) || last.result.exitCode !== 0) return { passes, here: last.result };
	}
	const { result: here } = last as Extract<ProbeRun, { result: unknown }>;
	const then = found === undefined ? undefined : await once(probe, found, "found");
	return { passes: rerunPasses - 1, here, ...(then === undefined || "refused" in then ? {} : { found: then.result }) };
}

async function within({ repoRoot, head }: { repoRoot: string; head: string }, commit: string): Promise<boolean> {
	const args = ["merge-base", "--is-ancestor", "--end-of-options", commit, head];
	return (await git(repoRoot, args, { env: { GIT_GRAFT_FILE: "/dev/null/none" } })).code === 0;
}

// What a claim's record says of those probes. One the change can have kept from running did not pass, by a head that
// refuses every probe or by findings enough to pass the limit, or a change could put its own failing probe out of the way.
export function proofResult(rerun: RerunReport): ProofResult {
	if ("none" in rerun)
		return ({ kept: "none", allowed: "unrun", refused: "failed", left: "failed" } as const)[rerun.none];
	const passed = rerun.probes.every(({ here }) => here !== undefined && probeConclusive(here) && here.exitCode === 0);
	return passed ? "passed" : "failed";
}
