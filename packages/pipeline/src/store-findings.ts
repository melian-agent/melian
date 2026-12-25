import {
	type Changeset,
	type ConfigFor,
	canonicalHash,
	canonicalJson,
	type Defect,
	type DismissalKind,
	type DismissalPayloadV3,
	type Finding,
	Merge,
	type RecordJson,
	type RecordSet,
	type RepositorySource,
	Revision,
	reviewPayloads,
	SharedRecord,
	TreeEntries,
} from "@melian-agent/core";
import { AnsweredReports, citesEntries, type NamingDismissal, reportsOf } from "./answered-reports.ts";
import { configsFor } from "./configurations.ts";
import type { CoverageAnswer } from "./coverage-reader.ts";
import { DismissError } from "./errors.ts";
import type { Dismissal } from "./findings.ts";
import { asNew, type CountedSighting, countedSightings, refutedAway, settle } from "./settled-round.ts";

/** A dismissal that says why it was made, as every shared one must. */
export type ReasonedDismissal = Dismissal & { readonly kind: DismissalKind };

type Name = DismissalPayloadV3["sightings"][number];
type NamedReport = CountedSighting & { readonly id: string; readonly name: Name };

/** What a store's records make of one dismissal: a record for each finding it answers, and which of them are new. */
export type AnsweringDismissal = {
	/** The finding dismissed, or the one that speaks for it. */
	readonly defect: Defect;
	/** The findings answered, the one named first. */
	readonly findings: readonly string[];
	/** The finding named, as one of the reports answered holds it. */
	readonly finding: Finding;
	/** The records the store lacks, none for a finding a dismissal there already answers in the same words. */
	readonly records: readonly SharedRecord[];
};

/**
 * The findings a store reports of a change, each with every report of it a person can still answer, by
 * [the decision](../../../docs/decisions/2026-12-25-a-dismissal-names-the-reports-it-answers.md#melian-dismiss) that a
 * dismissal names the reports it answers. It reads the store's own answer, so it needs no review on this machine.
 */
export class StoreFindings {
	readonly #changeset: Changeset;
	readonly #reports: readonly NamedReport[];
	readonly #refuted: ReadonlySet<string>;
	readonly #standing: readonly NamingDismissal[];
	readonly #defects: readonly Defect[];

	private constructor(
		changeset: Changeset,
		reports: readonly NamedReport[],
		refuted: ReadonlySet<string>,
		standing: readonly NamingDismissal[],
		defects: readonly Defect[],
	) {
		this.#changeset = changeset;
		this.#reports = reports;
		this.#refuted = refuted;
		this.#standing = standing;
		this.#defects = defects;
	}

	/** The findings `answer` and the checks of the present revision report, `answer` being the one `records` gives under `policy`. */
	static async read(options: {
		readonly changeset: Changeset;
		readonly records: RecordSet;
		readonly answer: CoverageAnswer;
		readonly policy: RepositorySource;
	}): Promise<StoreFindings> {
		const { changeset, records, answer, policy } = options;
		const now = Revision.key(changeset.revision);
		const all = records.records().filter((each) => each.changeset === changeset.id);
		// A coverage answer speaks for each lens record that states its entries; any other counts at its own revision alone.
		const apart = all.filter(
			({ kind, payload, revision }) =>
				revision === now && (kind === "check" || (kind === "lens" && !citesEntries(payload as { v?: unknown }))),
		);
		const counted = [
			...countedSightings(answer, []),
			...apart.flatMap((record) =>
				countedSightings({ settled: [], covering: answer.covering }, reportsOf(record)).map((each) => ({
					...each,
					record: record.id,
				})),
			),
		];
		const rounds = all.filter(({ kind }) => kind === "round");
		const finds = AnsweredReports.finder(records, changeset.id);
		const named = counted.flatMap((each): NamedReport[] => {
			const id = each.sighting.properties.id;
			const hash = canonicalHash(each.sighting);
			const name = rounds
				.map((round) => ({ round: round.id, record: each.record!, finding: hash }))
				.find((candidate) => finds(id, candidate));
			return name === undefined ? [] : [{ ...each, id, name }];
		});
		const config = await configsFor(
			changeset.repoRoot,
			policy,
			named.map(({ sighting }) => asNew(sighting)),
		);
		const reports = named.filter((each) => !refutedAway(each, config));
		const waiting = new Set(reports.map(({ id }) => id));
		return new StoreFindings(
			changeset,
			reports,
			new Set(named.map(({ id }) => id).filter((id) => !waiting.has(id))),
			AnsweredReports.of(records, changeset.id).standing,
			new Merge(speakers(reports, config), config).defects(),
		);
	}

	/**
	 * The records that dismiss finding `id`, with the findings its snippet merged into it unless `only`. A report of
	 * planted text is dismissed by its own ID alone. Throws `DismissError` `unknownFinding` for a finding the store does
	 * not report, `refutedFinding` for one refuted, and `noSuchFile` for a mitigating path that is no regular file at the head.
	 */
	async dismiss(id: string, dismissal: ReasonedDismissal, only = false): Promise<AnsweringDismissal> {
		const { revision } = this.#changeset;
		const where = { revision: Revision.key(revision), finding: id };
		if (this.#refuted.has(id))
			throw new DismissError("refutedFinding", `a verifier refuted ${id}, so there is nothing to dismiss`, where);
		const defect =
			this.#defects.find((each) => each.speaker.id === id) ??
			this.#defects.find((each) => each.members.some((member) => member.id === id));
		if (defect === undefined) throw new DismissError("unknownFinding", `the store reports no finding ${id}`, where);
		const mitigatedBy = dismissal.mitigatedBy === undefined ? null : [...new Set(dismissal.mitigatedBy)].sort();
		await this.#regular(mitigatedBy ?? [], where);
		const planted = new Set(
			this.#reports.filter(({ sighting }) => asNew(sighting).injectionAttempt()).map((each) => each.id),
		);
		const findings = [...new Set(defect.dismiss(id, only || planted.has(id), planted))];
		return {
			defect,
			findings,
			finding: asNew(this.#reports.find((each) => each.id === id)!.sighting),
			records: findings.flatMap((finding) => {
				const record = this.#record(finding, {
					by: dismissal.by,
					reason: dismissal.reason,
					at: dismissal.at,
					kind: dismissal.kind,
					mitigatedBy,
				});
				return record === undefined ? [] : [record];
			}),
		};
	}

	#record(
		finding: string,
		said: Pick<DismissalPayloadV3, "by" | "reason" | "at" | "kind" | "mitigatedBy">,
	): SharedRecord | undefined {
		const revision = Revision.key(this.#changeset.revision);
		const made = this.#standing.filter(({ record }) => record.key === finding);
		// Of the finding at this revision, each dismissal is answered again whole, so this one can replace it.
		const mine = made.filter(({ payload }) => payload.revision === revision);
		// A report of planted text stays unanswered while anyone's word that it is real stands, whenever it was given.
		const opposed = said.kind === "false-positive" ? made.filter(({ payload }) => payload.kind !== said.kind) : [];
		const names = [
			...this.#reports.filter(({ id }) => id === finding).map(({ name }) => name),
			...mine.flatMap(({ payload }) => payload.sightings),
		];
		const sightings = [...new Map(names.map((name) => [canonicalJson(name), name])).values()].sort(byName);
		const payload: DismissalPayloadV3 = { v: 3, ...said, revision, sightings };
		const repeated = mine.some(
			(each) =>
				canonicalJson({ ...each.payload, at: said.at }) === canonicalJson(payload) &&
				opposed.every(({ record }) => each.record.supersedes.includes(record.id)),
		);
		if (repeated) return undefined;
		const supersedes = [...new Set([...mine, ...opposed].map(({ record }) => record.id))].sort();
		return SharedRecord.parse(
			{
				v: 1,
				changeset: this.#changeset.id,
				kind: "dismissal",
				key: finding,
				...(supersedes.length === 0 ? {} : { supersedes }),
				payload: payload as unknown as RecordJson,
			},
			reviewPayloads,
		);
	}

	async #regular(paths: readonly string[], where: { readonly revision: string; readonly finding: string }) {
		const held = await TreeEntries.at(this.#changeset.repoRoot, this.#changeset.revision.head, [...paths]);
		for (const path of paths)
			if (!["100644", "100755"].includes(held.get(path)?.mode ?? ""))
				throw new DismissError(
					"noSuchFile",
					`the head holds no regular file at ${path}, which the dismissal names`,
					where,
				);
	}
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const byName = (a: Name, b: Name) =>
	compare(a.round, b.round) || compare(a.record, b.record) || compare(a.finding, b.finding);

// Each finding once, as a verdict over these reports would show it: dismissed when every report of it is, else live.
function speakers(reports: readonly NamedReport[], config: ConfigFor): Finding[] {
	return [...Map.groupBy(reports, ({ id }) => id).values()].flatMap((each) => {
		const [finding] = settle(each, config).findings;
		return finding === undefined ? [] : [finding];
	});
}
