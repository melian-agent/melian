import {
	canonicalHash,
	FindingKey,
	type FindingPair,
	type KeptProbe,
	type LensPayload,
	Revision,
	SharedRecord,
} from "@melian-agent/core";
import type { CarriedInput } from "./carried.ts";
import { type Context, type ConversationId, defineDoc, type Harness } from "./harness.ts";
import {
	type ProbeRun,
	type ProbingEnvironment,
	probeConclusive,
	probingLimits,
	type StoredProbeResult,
} from "./probing.ts";

// How many times each probe must pass at the present head: one that wins a race by luck seldom wins it three times.
const passes = 3;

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

const ended = (run: ProbeRun): run is Extract<ProbeRun, { result: unknown }> =>
	"result" in run && probeConclusive(run.result);

type Proved = {
	readonly report: FindingPair;
	readonly finding: string;
	readonly head: string;
	readonly probes: readonly KeptProbe[];
};

// The reports `input` carries that a probe proved, with the commit each was made at, in the order it carries them. Only a
// run that probes keeps probes, which core checks of every record it reads.
function provedIn(input: CarriedInput): Proved[] {
	const records = new Map(
		input.records.map((each) => SharedRecord.parseEnvelope(each)).map((each) => [each.id, each]),
	);
	return input.candidates.flatMap(({ id: finding, sightings }) =>
		sightings.flatMap(({ record: id, finding: stored }): Proved[] => {
			const report = FindingKey.of(id, stored);
			const record = records.get(id);
			const probes = (record?.payload as LensPayload | undefined)?.sightings.find((each) =>
				FindingKey.of(id, each.finding).equals(report),
			)?.probes;
			const sides = record?.revision === undefined ? undefined : Revision.parseKey(record.revision);
			return probes === undefined || sides === undefined
				? []
				: [{ report: report.pair(), finding, head: sides.head, probes }];
		}),
	);
}

// The earlier reports a probe proved, once this review has run each one's own probes again.
export class RerunReports {
	// Those a verifier may be asked about.
	readonly shown: readonly RerunReport[];
	// Why each other one keeps waiting, by finding ID.
	readonly waiting: ReadonlyMap<string, string>;
	readonly #waiting: readonly FindingPair[];

	private constructor(shown: readonly RerunReport[], waiting: readonly (Proved & { readonly why: string })[]) {
		this.shown = shown;
		this.waiting = new Map(waiting.map(({ finding, why }) => [finding, why]));
		this.#waiting = waiting.map(({ report }) => report);
	}

	static readonly none = new RerunReports([], []);

	// Runs the probes of each report `input` carries. `run` runs one, or says why none can run here.
	static async of(
		harness: Harness,
		root: ConversationId,
		revision: { readonly base: string; readonly head: string },
		input: CarriedInput | undefined,
		run: () => Promise<RunAt | string>,
		context: Context,
	): Promise<RerunReports> {
		const proved = input === undefined ? [] : provedIn(input);
		if (proved.length === 0) return RerunReports.none;
		const runs = await run();
		if (typeof runs === "string")
			return new RerunReports(
				[],
				proved.map((each) => ({ ...each, why: `its probes cannot run here: ${runs}` })),
			);
		const at = Revision.key(revision);
		const stored = { ...(await harness.snapshot(KeptProbeRuns, root, context))?.runs[at] };
		let left: number = probingLimits.probes;
		const shown: RerunReport[] = [];
		const waiting: (Proved & { why: string })[] = [];
		for (const each of proved) {
			left -= each.probes.length * (passes + 1);
			if (left < 0) {
				waiting.push({ ...each, why: `this review already ran the ${probingLimits.probes} probes it may` });
				continue;
			}
			const once = async (index: number, name: string, head: string) => {
				const { script, files } = each.probes[index]!;
				const key = JSON.stringify([canonicalHash({ script, files }), head, name]);
				const known = stored[key];
				if (known !== undefined && ended(known)) return known;
				const made = await runs({ script, files }, head);
				stored[key] = made;
				await (await harness.root(context)).commit(async (tx) => {
					const document = await tx.doc(KeptProbeRuns, root);
					document.runs = { ...document.runs, [at]: { ...document.runs[at], [key]: made } };
				}, context);
				return made;
			};
			const outcome = await rerun(each, revision.head, once);
			if (typeof outcome === "string") waiting.push({ ...each, why: outcome });
			else shown.push({ report: each.report, head: each.head, probes: outcome });
		}
		return new RerunReports(shown, waiting);
	}

	// `input` without the reports that keep waiting, which no verifier is asked about.
	asked(input: CarriedInput | undefined): CarriedInput | undefined {
		if (input === undefined || this.#waiting.length === 0) return input;
		const waits = (record: string, finding: unknown) => {
			const key = FindingKey.of(record, finding);
			return this.#waiting.some((pair) => key.names(pair));
		};
		const candidates = input.candidates
			.map((each) => ({
				...each,
				sightings: each.sightings.filter(({ record, finding }) => !waits(record, finding)),
			}))
			.filter(({ sightings }) => sightings.length > 0);
		return { ...input, candidates };
	}
}

// How each of a report's probes ended then and now, or why no verifier is asked: the present head first, since a probe
// that still fails there needs no other run.
async function rerun(
	{ head, probes }: Proved,
	present: string,
	once: (index: number, name: string, head: string) => Promise<ProbeRun>,
): Promise<RerunProbe[] | string> {
	const here: StoredProbeResult[] = [];
	for (let pass = 1; pass <= passes; pass++)
		for (const index of probes.keys()) {
			const run = await once(index, `now ${pass}`, present);
			// Why is the head's own text at times, so it stays out of what the review says.
			if ("refused" in run) return "its probe could not run at this commit";
			if (!probeConclusive(run.result)) return "its probe did not run to an end at this commit, which shows nothing";
			if (run.result.exitCode !== 0) return "its probe still fails at this commit";
			here[index] ??= run.result;
		}
	const both: RerunProbe[] = [];
	for (const [index, probe] of probes.entries()) {
		const run = await once(index, "then", head);
		if ("refused" in run) return `its probe could not run at ${head.slice(0, 12)}, where it was found`;
		if (!probeConclusive(run.result) || run.result.exitCode !== probe.exit)
			return `its probe did not fail at ${head.slice(0, 12)} as it did when it was found, so its passing now shows nothing`;
		both.push({ ...probe, found: run.result, here: here[index]! });
	}
	return both;
}
