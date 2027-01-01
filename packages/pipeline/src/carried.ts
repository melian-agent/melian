import {
	type CitedRegion,
	canonicalJson,
	type FileEntries,
	Finding,
	FindingKey,
	type FindingPair,
	type FindingSource,
	type KeptProbe,
	type LensPayload,
	type MemberClaim,
	type RecordEnvelope,
	Revision,
	type Severity,
	SharedRecord,
	type StoredFinding,
	stricter,
	type Verification,
	type VerificationPayloadV6,
	VerificationRecord,
} from "@melian-agent/core";
import { provedByProbe, type ReadCandidate } from "./coverage-reader.ts";
import { type Context, type ConversationId, type DocumentReader, defineDoc, type Tx } from "./harness.ts";
import type { ProvedReport, RerunReport } from "./kept-probes.ts";
import { claimKey } from "./verification-waves.ts";

/** What a review that acts on a coverage answer carries from earlier rounds. */
export type CarriedInput = {
	/** The findings the answer leaves for a verifier, each with the reports it must judge. */
	readonly candidates: readonly ReadCandidate[];
	/** The lens records those reports are in, and the verification records that answered them, as the store holds them. */
	readonly records: readonly RecordEnvelope[];
	/** The IDs of the records the answer relied on, which the round's own record names. */
	readonly relied: readonly string[];
};

// A claim's text as a verifier is shown it: severity goes on its label, outside the quoted data.
type ClaimText = Omit<MemberClaim, "severity" | "verification">;

// An earlier round's reports under one claim: the finding's ID and the source that reported it.
export type CarriedClaim = {
	// Whether this revision holds no report of the claim, so its own text is an earlier round's too.
	alone: boolean;
	ruleId: string;
	// The strictest severity any of the claim's reports has, this round's included.
	severity: Severity;
	// Each earlier report the verifier is shown, by its lens record and finding hash.
	sightings: FindingPair[];
	// The earlier texts shown beside the claim's own, each once.
	texts: ClaimText[];
	// Each answer that did not refute one of the reports, by its verification record in ID order. A refutation names them all.
	answers: EarlierAnswer[];
	// What git says changed since the commits those reports and answers were made at; absent when none is another commit.
	changes?: string;
	// Each report a probe proved: the commit it was made at, what its probes did when this review ran them again, and the
	// lines it cites; absent when there is none.
	proofs?: Proof[];
};

// A probe's proof of an earlier report. Like an answer that the problem was there, a refutation must outweigh it.
export type Proof = {
	report: FindingPair;
	// The revision the report was made at, and that revision's head; both absent where its record names none.
	revision?: string;
	head?: string;
	rerun: RerunReport;
	regions: CitedRegion[];
	// Whether a refutation need name nothing new: git alone shows it no longer holds, as an answer's `lapsed` does, or it
	// was made at this very revision, where a verifier weighs the probe itself. Set once the present head is read.
	lapsed?: boolean;
	cited: FileEntries[];
};

// What a verifier said of a carried report before: that the problem was there, or could be. `head` is what it read, and
// `cited` the files it rested on, as they were.
export type EarlierAnswer = {
	record: string;
	// Absent from a record that names no revision, which nothing can then be compared with.
	head?: string;
	verdict: Verification["verdict"];
	reason: string;
	cited: FileEntries[];
	// Each report it was about: the commit it was made at, absent as `head` is, and the lines it cites there.
	about: { head?: string; regions: CitedRegion[] }[];
	// Whether git alone shows it no longer holds: each of those reports lost a line it cites since, or the clone lacks
	// `head` and each cites a file edited in place. Set once the present head is read.
	lapsed?: boolean;
};

type Earlier = {
	readonly name: FindingPair;
	readonly revision: string | undefined;
	readonly head: string | undefined;
	readonly cited: readonly FileEntries[];
	readonly answers: readonly Omit<EarlierAnswer, "about">[];
	readonly finding: Finding;
	readonly text: ClaimText;
	readonly finder: string | undefined;
	// Present where a probe proved it: the probes its record keeps, and what they did when this review ran them again.
	readonly proof?: { readonly probes: readonly KeptProbe[] | undefined; readonly rerun?: RerunReport };
};

// Every answer `reports` had, each once, in the order a claim names them, with the lines of each report it was about.
const answersOf = (reports: readonly Earlier[]): EarlierAnswer[] => {
	const answers = Map.groupBy(
		reports.flatMap(({ answers, head, finding }) =>
			answers.map((answer) => ({ answer, report: { ...(head && { head }), regions: finding.regions() } })),
		),
		({ answer }) => answer.record,
	);
	return [...answers.keys()].sort().map((record) => {
		const about = answers.get(record)!;
		return { ...structuredClone(about[0]!.answer), about: about.map(({ report }) => report) };
	});
};

const headOf = ({ revision }: SharedRecord): { head?: string } => {
	const sides = revision === undefined ? undefined : Revision.parseKey(revision);
	return sides === undefined ? {} : { head: sides.head };
};

// What the verification `record` said of the report `name` without refuting it.
function answersTo(name: FindingPair, record: SharedRecord): Earlier["answers"] {
	const { claims } = record.payload as VerificationPayloadV6;
	return claims.flatMap(({ from, verification, cited }) =>
		verification.verdict !== "refuted" &&
		from.some((pair) => pair.record === name.record && pair.finding === name.finding)
			? [
					{
						record: record.id,
						...headOf(record),
						verdict: verification.verdict,
						reason: verification.reason,
						cited: [...cited],
					},
				]
			: [],
	);
}

// The reports of earlier rounds that this review's verifier must judge, since no judgement of them applies now.
export class CarriedFindings {
	// The lens records those reports are in.
	readonly records: readonly SharedRecord[];
	// By claim key, each claim's reports from the strictest down, then by record and hash, so no arrival order shows.
	readonly #claims: ReadonlyMap<string, readonly Earlier[]>;

	private constructor(records: readonly SharedRecord[], claims: ReadonlyMap<string, readonly Earlier[]>) {
		this.records = records;
		this.#claims = claims;
	}

	static readonly none = new CarriedFindings([], new Map());

	// The reports `input` carries into a review of `changeset`. Throws for a record of another changeset, and for a report
	// no record of `input` holds, since no claim could then name it.
	static from(input: CarriedInput | undefined, changeset: string): CarriedFindings {
		if (input === undefined) return CarriedFindings.none;
		const records = input.records.map((each) => SharedRecord.parseEnvelope(each));
		const foreign = records.find((record) => record.changeset !== changeset);
		if (foreign !== undefined) throw new TypeError(`the answer carries record ${foreign.id} of another changeset`);
		const claims = new Map<string, Earlier[]>();
		for (const { sightings, answers } of input.candidates)
			for (const { record: id, finding: stored, cited } of sightings) {
				const report = FindingKey.of(id, stored);
				const record = records.find((record) => record.id === id && record.kind === "lens");
				const payload = record?.payload as LensPayload | undefined;
				const sighting = payload?.sightings.find((each) => FindingKey.of(id, each.finding).equals(report));
				if (payload === undefined || sighting === undefined)
					throw new TypeError(`the answer carries a report of lens record ${id} that no record given holds`);
				const finding = Finding.parse(stored);
				const { severity: _, verification: __, ...text } = finding.claimAs();
				const { outcome } = payload;
				// A run no model finished names those it tried, and one that names none has no finder.
				const finder =
					outcome.status === "exhausted" ? outcome.tried[0] : outcome.status === "done" ? outcome.model : null;
				const key = claimKey(finding.properties);
				claims.set(key, [
					...(claims.get(key) ?? []),
					{
						name: report.pair(),
						revision: record!.revision,
						head: headOf(record!).head,
						cited,
						answers: records
							.filter((each) => answers.includes(each.id))
							.flatMap((each) => answersTo(report.pair(), each)),
						finding,
						text: structuredClone(text),
						finder: finder ?? undefined,
						...(provedByProbe(payload, finding) ? { proof: { probes: sighting.probes } } : {}),
					},
				]);
			}
		for (const reports of claims.values())
			reports.sort((a, b) => {
				const [left, right] = [a.finding.original(), b.finding.original()];
				if (left !== right) return stricter(left, right) === left ? -1 : 1;
				return `${a.name.record} ${a.name.finding}` < `${b.name.record} ${b.name.finding}` ? -1 : 1;
			});
		return new CarriedFindings(
			records.filter(({ kind }) => kind === "lens"),
			claims,
		);
	}

	// The reports a probe proved, with the probes each record keeps.
	proved(): ProvedReport[] {
		return this.#all().flatMap(({ head, proof }) => (proof === undefined ? [] : [{ head, probes: proof.probes }]));
	}

	// These reports, each of `proved` with what `reruns`, in its order, says of its probes.
	with(reruns: readonly RerunReport[]): CarriedFindings {
		const next = reruns.values();
		const claims = [...this.#claims].map(([key, reports]): [string, readonly Earlier[]] => [
			key,
			reports.map((each) =>
				each.proof === undefined ? each : { ...each, proof: { ...each.proof, rerun: next.next().value! } },
			),
		]);
		return new CarriedFindings(this.records, new Map(claims));
	}

	// The strictest report of each claim, which speaks for a claim this revision holds no report of.
	speaking(): StoredFinding[] {
		return [...this.#claims.values()].map(([first]) => first!.finding.toJSON());
	}

	// The model that wrote the speaking report of `claim`, when its record names one.
	finder(claim: { readonly id: string; readonly source: FindingSource }): string | undefined {
		const [first] = this.#claims.get(claimKey(claim)) ?? [];
		return first?.finder;
	}

	// Every file an earlier report of the finding `id` cites.
	cited(id: string): string[] {
		return this.#all().flatMap(({ finding }) => (finding.id === id ? finding.cited() : []));
	}

	// What `claim`, as its verifier is shown it, carries from earlier rounds, or `undefined` for nothing. `reported` is the
	// severity this revision's own report of it has, absent when it has none.
	under(claim: ClaimText, reported: Severity | undefined): CarriedClaim | undefined {
		const reports = this.#claims.get(claimKey(claim));
		if (reports === undefined) return undefined;
		const texts = new Map(reports.map(({ text }) => [canonicalJson(text), text]));
		texts.delete(canonicalJson(claim));
		const proofs = reports.flatMap(({ name, proof, revision, head, finding, cited }) =>
			proof?.rerun === undefined
				? []
				: [
						{
							report: name,
							...(revision && { revision }),
							...(head && { head }),
							rerun: proof.rerun,
							regions: finding.regions(),
							cited: [...cited],
						},
					],
		);
		return {
			alone: reported === undefined,
			ruleId: reports[0]!.finding.ruleId,
			severity: [
				...reports.map(({ finding }) => finding.original()),
				...(reported === undefined ? [] : [reported]),
			].reduce(stricter),
			sightings: reports.map(({ name }) => ({ ...name })),
			texts: [...texts.values()],
			answers: answersOf(reports),
			...(proofs.length === 0 ? {} : { proofs: structuredClone(proofs) }),
		};
	}

	// The answers earlier rounds gave `claim`, or `undefined` for one no earlier round reported.
	answers(claim: { readonly id: string; readonly source: FindingSource }): EarlierAnswer[] | undefined {
		const reports = this.#claims.get(claimKey(claim));
		return reports === undefined ? undefined : answersOf(reports);
	}

	// The files the reports of `claim` cite, and the commits they were made at.
	made(claim: { readonly id: string; readonly source: FindingSource }): {
		paths: string[];
		heads: (string | undefined)[];
	} {
		const reports = this.#claims.get(claimKey(claim))!;
		return { paths: reports.flatMap(({ finding }) => finding.cited()), heads: reports.map(({ head }) => head) };
	}

	#all(): Earlier[] {
		return [...this.#claims.values()].flat();
	}
}

// What the verdict on a claim starts from, and whether this revision counts no report of its own under the claim.
type CarriedReport = Pick<CarriedClaim, "alone" | "severity" | "ruleId">;
type CarriedVerdict = CarriedReport & { verdicts: Record<string, Verification> };
type CarriedVerdictsState = { revisions: Record<string, Record<string, CarriedVerdict>> };

// The verdicts on earlier rounds' reports at each revision, by claim key, for claims this revision's findings hold no
// report of. Working state: the verification that asked for them reads them back, and the round's record keeps them.
export const CarriedVerdictsDocument = defineDoc<CarriedVerdictsState>({
	kind: "melian.carried-verdicts",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "current",
	initial: () => ({ revisions: {} }),
});

type Claimed = { readonly id: string; readonly source: FindingSource };

// The verdicts on one revision's carried claims.
export class CarriedVerdicts {
	readonly #state: Pick<CarriedVerdictsState, "revisions">;
	readonly #revision: string;

	private constructor(state: Pick<CarriedVerdictsState, "revisions">, revision: string) {
		this.#state = state;
		this.#revision = revision;
	}

	// To read and write in the commit `tx`.
	static async in(tx: Tx, root: ConversationId, revision: string): Promise<CarriedVerdicts> {
		return new CarriedVerdicts(await tx.doc(CarriedVerdictsDocument, root), revision);
	}

	// To read alone.
	static async read(
		reader: Pick<DocumentReader, "snapshot">,
		root: ConversationId,
		revision: string,
		context: Context,
	): Promise<CarriedVerdicts> {
		const state = await reader.snapshot(CarriedVerdictsDocument, root, context);
		return new CarriedVerdicts(state ?? { revisions: {} }, revision);
	}

	#held(claim: Claimed): CarriedVerdict | undefined {
		return this.#state.revisions[this.#revision]?.[claimKey(claim)];
	}

	// Makes the place of a carried claim's verdict, keeping any verdict it holds.
	expect(claim: Claimed, { alone, severity, ruleId }: CarriedReport): void {
		this.#state.revisions[this.#revision] = {
			...this.#state.revisions[this.#revision],
			[claimKey(claim)]: { alone, severity, ruleId, verdicts: { ...this.#held(claim)?.verdicts } },
		};
	}

	// What the claim's reports give it, `undefined` for a claim nothing earlier reported.
	report(claim: Claimed): CarriedReport | undefined {
		const held = this.#held(claim);
		return held === undefined ? undefined : { alone: held.alone, severity: held.severity, ruleId: held.ruleId };
	}

	verdict(claim: Claimed, version: string): Verification | undefined {
		return this.#held(claim)?.verdicts[version];
	}

	// Records a verdict as one on this revision's own report is recorded, and says what was kept of it.
	record(claim: Claimed, verification: Verification): ReturnType<VerificationRecord["take"]>["taken"] {
		const held = this.#held(claim);
		if (held === undefined) throw new Error("the claim no longer has a sighting");
		const { taken, kept } = new VerificationRecord(held.verdicts[verification.version]).take(verification);
		held.verdicts = { ...held.verdicts, [verification.version]: kept };
		return taken;
	}

	// Drops every claim `clears` names by its key, so a verification that starts judges it afresh. Says whether any was.
	clear(clears: (claim: string) => boolean): boolean {
		const held = this.#state.revisions[this.#revision];
		if (held === undefined) return false;
		const kept = Object.entries(held).filter(([key]) => !clears(key));
		if (kept.length > 0) this.#state.revisions[this.#revision] = Object.fromEntries(kept);
		else delete this.#state.revisions[this.#revision];
		return kept.length < Object.keys(held).length;
	}
}
