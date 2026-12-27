import {
	type Changeset,
	canonicalHash,
	canonicalJson,
	type Defect,
	type DismissalKind,
	type DismissalPayloadV3,
	type Finding,
	FindingKey,
	type FindingPair,
	Merge,
	normaliseSnippet,
	openSource,
	type RecordJson,
	type RecordSet,
	type RepositorySource,
	Revision,
	reviewPayloads,
	SharedRecord,
	TreeEntries,
} from "@melian-agent/core";
import { AnsweredReports, type NamingDismissal, reportsOf } from "./answered-reports.ts";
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
	/** The findings answered, the one named first unless a verifier refuted it and another report of it stands. */
	readonly findings: readonly string[];
	/** The other findings of the defect a person can still answer. */
	readonly live: readonly string[];
	/** The first of `findings`, as one of the reports answered holds it. */
	readonly finding: Finding;
	/** The records the store lacks, none for a finding a dismissal there already answers in the same words. */
	readonly records: readonly SharedRecord[];
	/** The standing dismissals those records replace or take back, whoever made them. */
	readonly replaced: readonly NamingDismissal[];
};

/**
 * The findings a store reports of a change, each with every report of it a person can still answer, by
 * [the decision](../../../docs/decisions/2026-12-25-a-dismissal-names-the-reports-it-answers.md#melian-dismiss) that a
 * dismissal names the reports it answers. It reads the store's own answer, so it needs no review on this machine.
 */
export class StoreFindings {
	readonly #changeset: Changeset;
	readonly #reports: readonly NamedReport[];
	readonly #standing: readonly NamingDismissal[];
	readonly #defects: readonly Defect[];

	private constructor(
		changeset: Changeset,
		reports: readonly NamedReport[],
		standing: readonly NamingDismissal[],
		defects: readonly Defect[],
	) {
		this.#changeset = changeset;
		this.#reports = reports;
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
		const all = records.records();
		// A coverage answer speaks for each lens record that states its entries, and nothing for an older one, whose reports
		// are not answered here. A check's counts at its own revision alone.
		const checks = all.filter(({ kind, revision }) => revision === now && kind === "check");
		const counted = [
			...countedSightings(answer, []),
			...checks.flatMap((record) =>
				countedSightings({ settled: [], covering: answer.covering }, reportsOf(record)).map((each) => ({
					...each,
					record: record.id,
				})),
			),
		];
		const rounds = all.filter(({ kind }) => kind === "round");
		// The answer says which reports count, one planted text brought back included.
		const held = new Set(answer.settled.map((each) => FindingKey.from(each).text));
		const again = (report: FindingPair) => held.has(FindingKey.from(report).text);
		const finds = AnsweredReports.finder(records, changeset.id, again);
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
		return new StoreFindings(
			changeset,
			named.filter((each) => !refutedAway(each, config)),
			AnsweredReports.of(records, changeset.id, records, again).standing,
			// Merged with the refuted ones, as every reader does, so a finding keeps the ID a reader shows it by.
			new Merge(settle(named, config).findings, config).defects(),
		);
	}

	/**
	 * The records that dismiss finding `id`, with the findings its snippet merged into it unless `only`. A report of
	 * planted text is dismissed by its own ID alone. Throws `DismissError` `unknownFinding` for a finding the store does
	 * not report, `refutedFinding` for one refuted, and `noSuchFile` for a mitigating path that is no regular file at the head.
	 * One called `removed` must be planted text, or it throws `notPlanted`, and `stillThere` where the change still shows
	 * the text as it was reported. That catches a mistake, not text written another way.
	 */
	async dismiss(id: string, dismissal: ReasonedDismissal, only = false): Promise<AnsweringDismissal> {
		const { revision } = this.#changeset;
		const where = { revision: Revision.key(revision), finding: id };
		const defect =
			this.#defects.find((each) => each.speaker.id === id) ??
			this.#defects.find((each) => each.members.some((member) => member.id === id));
		if (defect === undefined) throw new DismissError("unknownFinding", `the store reports no finding ${id}`, where);
		const mitigatedBy = dismissal.mitigatedBy === undefined ? null : [...new Set(dismissal.mitigatedBy)].sort();
		await this.#regular(mitigatedBy ?? [], where);
		const planted = new Set(
			this.#reports.filter(({ sighting }) => asNew(sighting).injectionAttempt()).map((each) => each.id),
		);
		if (dismissal.kind === "removed") await this.#removed(id, planted.has(id), where);
		const open = new Set(this.#reports.map((each) => each.id));
		const findings = [...new Set(defect.dismiss(id, only || planted.has(id), planted))].filter((each) =>
			open.has(each),
		);
		if (findings.length === 0)
			throw new DismissError("refutedFinding", `a verifier refuted ${id}, so there is nothing to dismiss`, where);
		// The one named comes last: a directory store writes one record at a time, and while that one is live the same
		// command finds the rest of a write that stopped.
		const records = findings.toReversed().flatMap((finding) => {
			const record = this.#record(finding, {
				by: dismissal.by,
				reason: dismissal.reason,
				at: dismissal.at,
				kind: dismissal.kind,
				mitigatedBy,
			});
			return record === undefined ? [] : [record];
		});
		const superseded = new Set(records.flatMap(({ supersedes }) => supersedes));
		return {
			defect,
			findings,
			live: [defect.speaker, ...defect.members].flatMap((each) =>
				open.has(each.id) && !findings.includes(each.id) ? [each.id] : [],
			),
			finding: asNew(this.#reports.find((each) => each.id === findings[0])!.sighting),
			records,
			replaced: this.#standing.filter(({ record }) => superseded.has(record.id)),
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
				[...mine, ...opposed].every((other) => other === each || each.record.supersedes.includes(other.record.id)),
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

	async #removed(id: string, planted: boolean, where: { readonly revision: string; readonly finding: string }) {
		if (!planted)
			throw new DismissError(
				"notPlanted",
				`${id} is no report of planted text, so it cannot be called removed`,
				where,
			);
		const { repoRoot, revision } = this.#changeset;
		// Every report of one finding is of the same text.
		const report = asNew(this.#reports.find((each) => each.id === id)!.sighting);
		const sought = normaliseSnippet(report.reportedText());
		const holds = (text: string) => sought !== "" && normaliseSnippet(text).includes(sought);
		const { path } = report.properties;
		const lines = report
			.reportedText()
			.split("\n")
			.map(normaliseSnippet)
			.filter((line) => line !== "");
		const refuse = (shown: string) => {
			throw new DismissError("stillThere", `the change still shows the reported text in ${shown}`, where);
		};
		// A hunk holds no line around it, and git can put the text's own lines in several, so a file with one is read whole.
		const holding = revision.files.filter((file) => {
			const hunks = file.hunks.map(({ text }) => text.replace(/^[-+]/gm, ""));
			if (hunks.some(holds)) refuse(file.path);
			return (
				file.oldPath === path || hunks.some((hunk) => lines.some((line) => normaliseSnippet(hunk).includes(line)))
			);
		});
		const sides = [
			{ commit: revision.head, paths: [...holding.map((file) => file.path), path] },
			{ commit: revision.base, paths: holding.map((file) => file.oldPath ?? file.path) },
		];
		for (const { commit, paths } of sides) {
			const source = await openSource(repoRoot, { kind: "revision", commit });
			for (const each of new Set(paths)) {
				// A folder is no file, and the diff shows all of a link.
				if ((await source.exists(each)) !== "file") continue;
				const text = await source.readText(each, 16 * 1024 * 1024).catch((cause: unknown) => {
					throw new DismissError("stillThere", `${each}, where the reported text could be, cannot be read whole`, {
						...where,
						cause,
					});
				});
				if (holds(text!)) refuse(each);
			}
		}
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
