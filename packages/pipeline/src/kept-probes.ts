import { randomBytes } from "node:crypto";
import { canonicalHash, git, type KeptProbe, type ProofResult, Revision } from "@melian-agent/core";
import { type Context, type ConversationId, defineDoc, type Harness } from "./harness.ts";
import {
	type ProbeRun,
	type ProbingEnvironment,
	probeConclusive,
	probingLimits,
	renderProof,
	rerunEvidenceBudget,
	rerunPasses,
	type StoredProbeResult,
} from "./probing.ts";

// One of an earlier report's probes, run again: how its last run at the present head ended, how many passes came before
// it there, and, once it passed each time, how it ended at the commit the report was made at. A run is absent where
// the probe could not run.
export type RerunProbe = KeptProbe & {
	readonly passes: number;
	readonly here?: StoredProbeResult;
	readonly found?: StoredProbeResult;
};
// What Melian can show of the probes that proved an earlier report, or why it can show none: its record keeps none, none
// may run on this host, the head refuses them all, or this review has run, or can show a verifier, as many as it may.
export type RerunReport =
	| { readonly probes: readonly RerunProbe[] }
	| { readonly none: "kept" | "allowed" | "refused" | "left" };

// What a probe runs in now, and the run of one at a commit.
export type ProbeRunner = {
	readonly environment: ProbingEnvironment;
	readonly at: (probe: Pick<KeptProbe, "script" | "files">, head: string) => Promise<ProbeRun>;
};

// What each probe of an earlier report did when a review ran it again, by revision and then by the hash of the probe and
// what it ran in, the commit it ran at and which run it was. Working state: a review that resumes, or repeats at the same head, reads
// a run that ended rather than make it again, so its verifier is shown the same evidence.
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
	run: () => Promise<ProbeRunner | "allowed" | "refused">,
	context: Context,
): Promise<RerunReport[]> {
	if (!proved.some(({ probes }) => probes !== undefined)) return proved.map(() => ({ none: "kept" }));
	const runs = await run();
	const at = Revision.key(revision);
	const stored = { ...(await harness.snapshot(KeptProbeRuns, root, context))?.runs[at] };
	const environment = typeof runs === "string" ? undefined : runs.environment;
	const once = async ({ script, files }: KeptProbe, head: string, name: string): Promise<ProbeRun> => {
		const key = JSON.stringify([canonicalHash({ script, files, environment }), head, name]);
		const known = stored[key];
		if (ended(known)) return known;
		const made = await (runs as ProbeRunner).at({ script, files }, head);
		// Another review of this revision may have ended the same run meanwhile; the first one stands for both.
		stored[key] = await (await harness.root(context)).commit(async (tx) => {
			const document = await tx.doc(KeptProbeRuns, root);
			const other = document.runs[at]?.[key];
			if (ended(other)) return JSON.parse(JSON.stringify(other)) as ProbeRun;
			document.runs = { ...document.runs, [at]: { ...document.runs[at], [key]: made } };
			return made;
		}, context);
		return stored[key];
	};
	let left: number = probingLimits.probes;
	let room: number = rerunEvidenceBudget;
	// Drawn here, since a nonce a script could guess would render shorter wherever the script held it.
	const nonce = randomBytes(12).toString("hex");
	const reports: RerunReport[] = [];
	for (const { head, probes } of proved) {
		if (probes === undefined) reports.push({ none: "kept" });
		else if (typeof runs === "string") reports.push({ none: runs });
		else {
			left -= probes.length * (rerunPasses + 1);
			if (left < 0 || room < 0) {
				reports.push({ none: "left" });
				continue;
			}
			// Only code this change's history holds is run: nobody vouched for a commit a record alone names.
			const found = head !== undefined && (await within(revision, head)) ? head : undefined;
			const ran: RerunProbe[] = [];
			for (const probe of probes) ran.push({ ...probe, ...(await rerun(probe, revision.head, found, once)) });
			room -= Buffer.byteLength(renderProof("c1", { head, rerun: { probes: ran } }, nonce));
			reports.push(room < 0 ? { none: "left" } : { probes: ran });
		}
	}
	return reports;
}

const ended = (run: ProbeRun | undefined): run is Extract<ProbeRun, { result: unknown }> =>
	run !== undefined && "result" in run && probeConclusive(run.result);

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

const passes = (run: StoredProbeResult | undefined) => run !== undefined && probeConclusive(run) && run.exitCode === 0;

// What a claim's record says of those probes. One the change can have kept from running did not pass, by a head that
// refuses every probe or by findings enough to pass a limit, or a change could put its own failing probe out of the way. One
// that passes where it was found too shows nothing on this host, as one that could not run.
export function proofResult(rerun: RerunReport): ProofResult {
	if ("none" in rerun)
		return ({ kept: "none", allowed: "unrun", refused: "failed", left: "failed" } as const)[rerun.none];
	if (!rerun.probes.every(({ here }) => passes(here))) return "failed";
	return rerun.probes.some(({ found }) => passes(found)) ? "unrun" : "passed";
}
