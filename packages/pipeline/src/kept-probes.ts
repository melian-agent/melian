import { randomBytes } from "node:crypto";
import { git, type KeptProbe, type ProofResult } from "@melian-agent/core";
import {
	type ProbeRun,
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

// Runs one probe at `head`.
export type RunAt = (probe: Pick<KeptProbe, "script" | "files">, head: string) => Promise<ProbeRun>;

// An earlier report a probe proved: the commit it was made at, where its record names one, and the probes it keeps.
export type ProvedReport = { readonly head: string | undefined; readonly probes: readonly KeptProbe[] | undefined };

// What each of `proved` can show a verifier, in its order, once this review has run its probes again. `run` is how one
// runs, or why none can here. Nothing of a run is stored: a review that restarts runs them again.
export async function rerunReports(
	revision: { readonly repoRoot: string; readonly head: string },
	proved: readonly ProvedReport[],
	run: () => Promise<RunAt | "allowed" | "refused">,
): Promise<RerunReport[]> {
	if (!proved.some(({ probes }) => probes !== undefined)) return proved.map(() => ({ none: "kept" }));
	const runs = await run();
	let left: number = probingLimits.probes;
	let room: number = rerunEvidenceBudget;
	// Drawn here, since a nonce a script could guess would render shorter wherever the script held it.
	const nonce = randomBytes(12).toString("hex");
	const reports: RerunReport[] = [];
	for (const { head, probes } of proved) {
		if (probes === undefined) reports.push({ none: "kept" });
		else if (typeof runs === "string") reports.push({ none: runs });
		else {
			const runsAsked = probes.length * (rerunPasses + 1);
			if (runsAsked > left) {
				reports.push({ none: "left" });
				continue;
			}
			left -= runsAsked;
			// Only code this change's history holds is run: nobody vouched for a commit a record alone names.
			const found = head !== undefined && (await within(revision, head)) ? head : undefined;
			const ran: RerunProbe[] = [];
			for (const probe of probes) ran.push({ ...probe, ...(await rerun(probe, revision.head, found, runs)) });
			const bytes = Buffer.byteLength(renderProof("c1", { head, rerun: { probes: ran } }, nonce));
			const fits = bytes <= room;
			if (fits) room -= bytes;
			reports.push(fits ? { probes: ran } : { none: "left" });
		}
	}
	return reports;
}

async function rerun(
	probe: KeptProbe,
	present: string,
	found: string | undefined,
	run: RunAt,
): Promise<Omit<RerunProbe, keyof KeptProbe>> {
	let last: ProbeRun | undefined;
	for (const passes of Array(rerunPasses).keys()) {
		last = await run(probe, present);
		if ("refused" in last) return { passes };
		if (!probeConclusive(last.result) || last.result.exitCode !== 0) return { passes, here: last.result };
	}
	const { result: here } = last as Extract<ProbeRun, { result: unknown }>;
	const then = found === undefined ? undefined : await run(probe, found);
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
