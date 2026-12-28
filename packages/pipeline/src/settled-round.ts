import { type ConfigFor, Finding, resolutionOrder, type StoredFinding } from "@melian-agent/core";
import { type CoverageAnswer, type SettledSighting, waysOut } from "./coverage-reader.ts";
import { mergeSightings, type SharedDismissal, severityRank, type VerificationClaim } from "./findings.ts";

// A sighting a round at a basis counts, settled alone: a lens's as the coverage reader settled it, or one of the
// round's other checks, which no verifier judges, as `reported` unless a dismissal covers it.
export type CountedSighting = {
	readonly sighting: StoredFinding;
	readonly state: SettledSighting["state"] | "reported";
	// The lens record that holds it, absent for another check's.
	readonly record?: string;
	readonly claim?: VerificationClaim;
	readonly dismissals: readonly CoveringDismissal[];
};

// A dismissal that covers a sighting, and the record that shares it, which one a host has just made may lack.
export type CoveringDismissal = SharedDismissal & { readonly record?: string };

// What a round's counted sightings come to under a policy.
export type Settlement = {
	readonly findings: Finding[];
	// The findings only advice speaks for, which no verifier owes a judgement, so each is capped at advisory.
	readonly advice: ReadonlySet<string>;
	// The dismissal record each dismissed finding carries, in ID order.
	readonly dismissals: readonly string[];
};

const producerOf = ({ sighting }: CountedSighting) =>
	`${sighting.properties.source.check}@${sighting.properties.source.version ?? ""}`;

// Every sighting a round counts: the lens sightings `answer` settled, and the `reported` ones of its other checks.
export function countedSightings(
	answer: Pick<CoverageAnswer, "settled" | "covering">,
	reported: readonly StoredFinding[],
): CountedSighting[] {
	return [
		// A report two claims judge counts once under each, and the strictest speaks.
		...answer.settled.flatMap(({ finding: _, claims, ...each }) =>
			claims.length === 0 ? [each] : claims.map((claim) => ({ ...each, claim })),
		),
		...reported.map((sighting): CountedSighting => {
			const finding = asNew(sighting);
			const dismissals = answer.covering(finding);
			const state = dismissals.length > 0 ? "dismissed" : "reported";
			return { sighting, state, dismissals };
		}),
	];
}

// `finding` with the lifecycle `answer` gives it: dismissed once a dismissal covers each of its own `sightings`, and
// otherwise live, whatever the host's own store holds.
export function closedAt(
	answer: Pick<CoverageAnswer, "covering">,
	finding: Finding,
	sightings: readonly StoredFinding[],
): Finding {
	const covering = sightings.map((sighting) => answer.covering(asNew(sighting)));
	if (covering.length > 0 && covering.every((each) => each.length > 0))
		return dismissedAs(latest(covering.flat()), finding);
	if (finding.properties.status !== "dismissed") return finding;
	const { dismissal: _, ...properties } = finding.toJSON().properties;
	return asNew({ ...finding.toJSON(), properties });
}

// The reports a round's policy fingerprint covers: one of each path, rule and producer it counts, whatever closes it.
export const fingerprinted = (counted: readonly CountedSighting[]): Finding[] => [
	...new Map(
		counted.map((each) => {
			const finding = asNew(each.sighting);
			return [JSON.stringify([finding.properties.path, finding.ruleId, producerOf(each)]), finding];
		}),
	).values(),
];

// Why no round can be decided on `answer`, or `undefined`: no review of it counts, or a file is still owed. `waiting`
// says why no verifier was asked about each finding whose own probes the review ran again.
export function owing(answer: CoverageAnswer, waiting: ReadonlyMap<string, string> = new Map()): string | undefined {
	const owed = answer.rows.find((row) => row.owed);
	const stopped = answer.stopped();
	if (stopped !== undefined) return stopped;
	if (owed === undefined) return undefined;
	const finding = owed.reasons.includes("changedFinding")
		? answer.findings.find(
				({ owes, open }) =>
					owes.includes(owed.key) && open.some(({ record }) => owed.records.changedFinding!.includes(record)),
			)
		: undefined;
	return `still owes ${owed.key} to lens.${owed.lens} (${owed.reasons.join(", ")})${
		finding?.awaits == null ? "" : `. Finding ${finding.id} is open: ${waysOut[finding.awaits]}`
	}${answer.findings
		.flatMap(({ id, awaits }) =>
			awaits === "probes" && waiting.has(id) ? [`. Finding ${id}: ${waiting.get(id)}`] : [],
		)
		.join("")}`;
}

// Why a round that counts `counted` decides nothing, or `undefined`: a sighting nothing settled, whichever round made it.
export function unsettledBy(counted: readonly CountedSighting[]): string | undefined {
	const open = Map.groupBy(
		counted.filter(({ state }) => state === "open"),
		({ sighting }) => sighting.properties.id,
	);
	const [first] = [...open].sort(([a], [b]) => (a < b ? -1 : 1));
	if (first === undefined) return undefined;
	const records = [...new Set(first[1].map(({ record }) => record))].sort().join(", ");
	return `leaves finding ${first[0]} undecided: no answer settles it; melian coverage '<range or #N>' --records <store> says what it waits for, as ${records} holds it`;
}

// The findings `counted` make, by the decision that the verdict of a round at a basis is the reader's answer. A
// dismissed or refuted sighting does not speak while another of its finding is live, though a refuted one a trust floor
// holds stays live. Each live one is capped before they are compared, so advice never speaks over a judged report it does
// not outrank. A finding with none live reads dismissed when dismissals cover every sighting, and refuted otherwise.
export function settle(counted: readonly CountedSighting[], configFor: ConfigFor): Settlement {
	const advice = new Set<string>();
	const applied: string[] = [];
	const groups = [...Map.groupBy(counted, ({ sighting }) => sighting.properties.id)].sort(([a], [b]) =>
		a < b ? -1 : 1,
	);
	const findings = groups.flatMap(([id, sightings]) => {
		if (sightings.every(({ state }) => state === "dismissed")) {
			const dismissal = latest(sightings.flatMap(({ dismissals }) => dismissals));
			if (dismissal.record !== undefined) applied.push(dismissal.record);
			return merged(strongest(sightings, configFor)).map((finding) => dismissedAs(dismissal, finding));
		}
		const undismissed = sightings.filter(({ state }) => state !== "dismissed");
		const live = undismissed.filter((each) => rankOf(each, configFor)[0] !== silent);
		if (live.length === 0) return merged(strongest(undismissed, configFor));
		const [first] = strongest(live, configFor);
		const speaks = first!.state === "advice";
		if (speaks) advice.add(id);
		return merged(
			strongest(
				live.filter(({ state }) => (state === "advice") === speaks),
				configFor,
			),
		);
	});
	return { findings, advice, dismissals: applied.sort() };
}

const silent = resolutionOrder.indexOf("silent");

// The sighting as a finding with no lifecycle of its own, as its claim leaves it.
export function judged({ sighting, claim }: Pick<CountedSighting, "sighting" | "claim">): Finding {
	const finding = asNew(sighting);
	return claim === undefined ? finding : finding.verifiedAs(claim.verification);
}

// A sighting as a finding with no lifecycle of its own.
export const asNew = (sighting: StoredFinding) =>
	Finding.from({ ...sighting, properties: { ...sighting.properties, status: "new" } });

// Whether a verifier refuted a sighting and no trust floor keeps it for a person to read.
export const refutedAway = (each: CountedSighting, configFor: ConfigFor) =>
	each.state === "refuted" && rankOf(each, configFor)[0] === silent;

// How much a sighting asks for alone: its resolution, then a refuted one after one that stands, then its severity.
// Adjudication leaves a refuted finding out unless a trust floor asks for a person's read of it, which the resolution
// then already says.
function rankOf(each: CountedSighting, configFor: ConfigFor): [number, number, number] {
	const finding = judged(each);
	const { resolution, decidedBy } = finding.decision(configFor(finding.properties.path, finding.ruleId), {
		unverified: each.state === "advice",
	});
	const refuted = finding.refuted();
	return [
		refuted && decidedBy.trustFloor === undefined ? silent : resolutionOrder.indexOf(resolution),
		refuted ? 1 : 0,
		severityRank[finding.properties.severity],
	];
}

// The sighting of each producer that asks for most, the strictest first, so no order of the records decides which.
function strongest(sightings: readonly CountedSighting[], configFor: ConfigFor): CountedSighting[] {
	const ranked = sightings
		.map((each) => ({ each, rank: rankOf(each, configFor) }))
		.sort((a, b) => a.rank.reduce((order, value, index) => order || value - b.rank[index]!, 0))
		.map(({ each }) => each);
	return [...Map.groupBy(ranked, producerOf).values()].map(([first]) => first!);
}

function merged(sightings: readonly CountedSighting[]): Finding[] {
	return mergeSightings(
		sightings.map(({ sighting }) => sighting),
		// A claim writes a source with no version as `null`, so each is read under its sighting's own source.
		sightings.flatMap(({ claim, sighting: { properties } }) =>
			claim === undefined ? [] : { ...claim, id: properties.id, source: properties.source },
		),
		sightings.map(({ sighting }) => sighting.properties.source),
	);
}

// Of two dismissals the later speaks, and of two made at one time the greater record ID.
const order = (a: CoveringDismissal, b: CoveringDismissal) =>
	a.at === b.at ? ((a.record ?? "") < (b.record ?? "") ? -1 : 1) : a.at < b.at ? -1 : 1;

// The dismissal of `dismissals` whose reason a finding shows.
export const latest = <T extends CoveringDismissal>(dismissals: readonly T[]): T =>
	dismissals.reduce((kept, each) => (order(kept, each) < 0 ? each : kept));

// `finding` as `dismissal` closes it.
export function dismissedAs({ by, reason, at, kind, mitigatedBy }: CoveringDismissal, finding: Finding): Finding {
	const { properties, ...rest } = finding.toJSON();
	return Finding.from({
		...rest,
		properties: {
			...properties,
			status: "dismissed",
			dismissal: {
				by,
				reason,
				at,
				...(kind === undefined ? {} : { kind }),
				...(mitigatedBy === undefined ? {} : { mitigatedBy: [...mitigatedBy] }),
			},
		},
	});
}
