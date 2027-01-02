import {
	type Changeset,
	type CitedRegion,
	canonicalHash,
	canonicalJson,
	type Defect,
	type DismissalKind,
	type DismissalPayloadV3,
	type Finding,
	FindingKey,
	type FindingPair,
	git,
	Merge,
	type RecordJson,
	type RecordSet,
	type RepositorySource,
	Revision,
	reviewPayloads,
	SharedRecord,
	snippetLine,
	snippetLines,
	TreeEntries,
} from "@melian-agent/core";
import { AnsweredReports, type NamingDismissal, reportsOf } from "./answered-reports.ts";
import { configsFor } from "./configurations.ts";
import { type CoverageAnswer, CoverageReader } from "./coverage-reader.ts";
import { DismissError } from "./errors.ts";
import type { Dismissal } from "./findings.ts";
import { asNew, type CountedSighting, countedSightings, refutedAway, settle } from "./settled-round.ts";

/** A dismissal that says why it was made, as every shared one must. */
export type ReasonedDismissal = Dismissal & { readonly kind: DismissalKind };

// The most git may print of the files a change touches, on both sides, to look for a text in them.
const mostBytes = 64 * 1024 * 1024;
// The most one of them may hold, since the look takes some sixty times the memory of the file it is in.
const mostFileBytes = 16 * 1024 * 1024;

type Name = DismissalPayloadV3["sightings"][number];
type NamedReport = CountedSighting & {
	readonly id: string;
	readonly name: Name;
	readonly revision: string | undefined;
};
type Where = { readonly revision: string; readonly finding: string };
type Touched = {
	readonly path: string;
	// Its path before the change, absent for a file the change adds.
	readonly was: string | undefined;
	readonly side: "base" | "head";
	readonly text: string | undefined;
};
// How many lines on each side of planted text a person who vouches is shown.
const linesAround = 3;
// The most places of it one dismissal lists.
const mostPlaces = 100;

/** What a person who vouches for one version of a change is shown of its planted text. */
export type Vouched = {
	/** The lines that hold the text. */
	readonly planted: readonly CitedRegion[];
	/** Every line shown: those, the lines around them, and the lines a report at this revision cites. */
	readonly shown: readonly CitedRegion[];
	/** Each file of the change Melian could not read, which the person vouches for as well. */
	readonly unread: readonly string[];
	/** The lines of `shown`, each with whether it holds the text, and whether the change adds it. */
	readonly lines: readonly {
		readonly path: string;
		readonly side: "base" | "head";
		readonly line: number;
		readonly text: string;
		readonly planted: boolean;
		readonly added: boolean;
	}[];
};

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
	/** What the person was shown, for one that vouches. */
	readonly vouched?: Vouched;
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
		const madeAt = new Map(all.map(({ id, revision }) => [id, revision]));
		const named = counted.flatMap((each): NamedReport[] => {
			const id = each.sighting.properties.id;
			const hash = canonicalHash(each.sighting);
			const name = rounds
				.map((round) => ({ round: round.id, record: each.record!, finding: hash }))
				.find((candidate) => finds(id, candidate));
			return name === undefined ? [] : [{ ...each, id, name, revision: madeAt.get(name.record) }];
		});
		// Planted text waits whether or not its review finished, so a person can answer each report of it.
		for (const { record, sighting } of CoverageReader.of(records, changeset.id).unfinished()) {
			const { id } = sighting.properties;
			const name = { round: record, record, finding: canonicalHash(sighting) };
			const [each] = countedSightings({ settled: [], covering: answer.covering }, [sighting]);
			if (finds(id, name)) named.push({ ...each!, record, id, name, revision: madeAt.get(record) });
		}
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
		if (dismissal.kind === "removed") await this.#removed(this.#planted(id, planted.has(id), where), where);
		const vouched =
			dismissal.kind === "vouched"
				? await this.#vouched(this.#planted(id, planted.has(id), where), where)
				: undefined;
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
				...(vouched === undefined ? {} : { vouched: { planted: [...vouched.planted], shown: [...vouched.shown] } }),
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
			...(vouched === undefined ? {} : { vouched }),
		};
	}

	#record(
		finding: string,
		said: Pick<DismissalPayloadV3, "by" | "reason" | "at" | "kind" | "mitigatedBy" | "vouched">,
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

	// Every report of finding `id` a person can still answer, one of planted text.
	#planted(id: string, planted: boolean, where: Where): readonly NamedReport[] {
		if (!planted)
			throw new DismissError(
				"notPlanted",
				`${id} is no report of planted text, so it cannot be called removed`,
				where,
			);
		return this.#reports.filter((each) => each.id === id);
	}

	async #removed(reports: readonly NamedReport[], where: Where): Promise<void> {
		// Every report of one finding is of the same lines, and each can blame others the change deletes.
		const findings = reports.map(({ sighting }) => asNew(sighting));
		const texts = new Set([...findings.flatMap((each) => each.deletedTexts()), findings[0]!.reportedText()]);
		const touched = await this.#touched(findings[0]!.properties.path);
		const refuse = async (why: string) => {
			const vouched = await this.#vouched(reports, where).catch(() => undefined);
			throw new DismissError("stillThere", why, { ...where, ...(vouched === undefined ? {} : { vouched }) });
		};
		if (touched.some(({ text }) => text === undefined))
			await refuse(
				"the files this change touches come to more than 64 MiB, or one to more than 16 MiB, or git could not read one, so nothing says the text is gone from them",
			);
		for (const said of texts)
			for (const { path, side, text } of touched) {
				const line = snippetLine(text!, said);
				if (line !== undefined)
					await refuse(
						`the change still shows the reported text in ${path} line ${line}${side === "base" ? ", as the base has it" : ""}`,
					);
			}
	}

	// What a person who vouches for this one version is shown: each place the planted text still is, and the lines around it.
	async #vouched(reports: readonly NamedReport[], where: Where): Promise<Vouched> {
		const { revision } = this.#changeset;
		const now = Revision.key(revision);
		const findings = reports.map(({ sighting }) => asNew(sighting));
		// A report of a line the change deletes blames it at the base, and its own lines are the ones now in its place.
		const deleted = findings.flatMap((each) => each.deletedTexts());
		const texts = [...new Set(deleted.length > 0 ? deleted : findings.map((each) => each.reportedText()))];
		const touched = await this.#touched(findings[0]!.properties.path);
		const unread = [...new Set(touched.filter(({ text }) => text === undefined).map(({ path }) => path))].sort();
		const placesIn = ({ text = "" }: Touched, said: string) => snippetLines(text, said, mostPlaces + 1);
		const planted = touched.flatMap((file) =>
			texts.flatMap((said) =>
				placesIn(file, said).map((lines): CitedRegion => ({ path: file.path, side: file.side, ...lines })),
			),
		);
		if (planted.length > mostPlaces)
			throw new DismissError("tooManyPlaces", `the change shows the text in more than ${mostPlaces} places`, where);
		if (planted.length === 0 && unread.length === 0)
			throw new DismissError("nowhereShown", "the change shows the text nowhere, so call it removed", where);
		for (const file of touched.filter(({ side }) => side === "head")) {
			const before = touched.find(({ side, path }) => side === "base" && path === file.was);
			// A base no one could read says nothing of what the change adds, and the person vouches for that file.
			if (before !== undefined && before.text === undefined) continue;
			if (
				texts.some(
					(said) => placesIn(file, said).length > (before === undefined ? 0 : placesIn(before, said).length),
				)
			)
				throw new DismissError(
					"addsText",
					`the change adds the text in ${file.path}, so it is live. Push a commit that removes it`,
					where,
				);
		}
		const cited = reports.flatMap((each, index) => (each.revision === now ? findings[index]!.regions() : []));
		const sources = new Map(touched.map(({ path, side, text }) => [`${side} ${path}`, text?.split("\n")]));
		const shown = [...planted, ...cited].flatMap(({ path, side, startLine, endLine }): CitedRegion[] => {
			const lines = sources.get(`${side} ${path}`);
			if (lines === undefined) return [];
			return [
				{
					path,
					side,
					startLine: Math.max(1, startLine - linesAround),
					endLine: Math.min(lines.length, endLine + linesAround),
				},
			];
		});
		const merged = mergeRegions(shown);
		return {
			planted: mergeRegions(planted),
			shown: merged,
			unread,
			lines: merged.flatMap(({ path, side, startLine, endLine }) =>
				sources
					.get(`${side} ${path}`)!
					.slice(startLine - 1, endLine)
					.map((text, index) => {
						const line = startLine + index;
						return {
							path,
							side,
							line,
							text,
							planted: planted.some(
								(each) =>
									each.path === path && each.side === side && each.startLine <= line && line <= each.endLine,
							),
							added: side === "head" && revision.changeOverlap({ file: path, startLine: line })?.kind === "hunk",
						};
					}),
			),
		};
	}

	// Each file the change touches, before it and after it, and the file reported, whole: the parts of a diff can split a
	// text, or put a deleted line beside an added one. One git could not give, or past the bounds, has no text.
	async #touched(reported: string): Promise<Touched[]> {
		const { repoRoot, revision } = this.#changeset;
		const { files, base, head } = revision;
		const was = new Map(
			files.map((file) => [file.path, file.status === "added" ? undefined : (file.oldPath ?? file.path)]),
		);
		const sides = [
			{
				side: "head",
				commit: head,
				paths: files.filter(({ status }) => status !== "deleted").map((file) => file.path),
			},
			{ side: "base", commit: base, paths: [...was.values()].filter((path) => path !== undefined) },
		] as const;
		const held: (Omit<Touched, "text"> & { readonly oid: string })[] = [];
		for (const { side, commit, paths } of sides) {
			const all = new Set([...paths, reported]);
			const entries = await TreeEntries.at(repoRoot, commit, [...all]);
			for (const path of all) {
				const entry = entries.get(path);
				// The reported file can be gone, and a folder or a submodule holds no text of its own.
				if (entry === null || ["040000", "160000"].includes(entry.mode)) continue;
				held.push({ path, was: was.has(path) ? was.get(path) : path, side, oid: entry.oid });
			}
		}
		const texts = await this.#texts([...new Set(held.map(({ oid }) => oid))]);
		return held.map(({ oid, ...each }) => ({ ...each, text: texts.get(oid) }));
	}

	// The blobs of `oids` as text, but for the ones past the bounds or that git could not read.
	async #texts(oids: readonly string[]): Promise<ReadonlyMap<string, string>> {
		const { repoRoot } = this.#changeset;
		const ask = (how: string, asked: readonly string[]) =>
			git(repoRoot, ["cat-file", how], { input: `${asked.join("\n")}\n`, maxBytes: mostBytes });
		const texts = new Map<string, string>();
		const sizes = await ask("--batch-check", oids);
		if (sizes.code !== 0) return texts;
		// Git prints "<id> <type> <size>", and "<id> missing" of one the clone lacks, and succeeds.
		const small = sizes.stdout.split("\n").flatMap((each) => {
			const [oid, type, size] = each.split(" ");
			return type === "blob" && Number(size) <= mostFileBytes ? [oid!] : [];
		});
		if (small.length === 0) return texts;
		const read = await ask("--batch", small);
		if (read.code !== 0) return texts;
		let at = 0;
		for (const oid of small) {
			const end = read.stdoutBytes.indexOf("\n", at);
			const size = Number(read.stdoutBytes.toString("utf8", at, end).split(" ")[2]);
			texts.set(oid, read.stdoutBytes.toString("utf8", end + 1, end + 1 + size));
			at = end + size + 2;
		}
		return texts;
	}

	async #regular(paths: readonly string[], where: Where) {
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

// The lines of `regions`, in order, those that touch or overlap in one.
function mergeRegions(regions: readonly CitedRegion[]): CitedRegion[] {
	const ordered = regions.toSorted(
		(a, b) =>
			compare(a.path, b.path) || compare(a.side, b.side) || a.startLine - b.startLine || a.endLine - b.endLine,
	);
	const merged: CitedRegion[] = [];
	for (const each of ordered) {
		const last = merged.at(-1);
		if (last?.path === each.path && last.side === each.side && each.startLine <= last.endLine + 1)
			merged.splice(-1, 1, { ...last, endLine: Math.max(last.endLine, each.endLine) });
		else merged.push(each);
	}
	return merged;
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const byName = (a: Name, b: Name) =>
	compare(a.round, b.round) || compare(a.record, b.record) || compare(a.finding, b.finding);
