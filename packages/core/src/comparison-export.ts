import { Revision } from "./changeset.ts";
import type { ComparisonMiss } from "./comparison.ts";
import type { ExportedMissReason, StoredComparisonAdjudication } from "./comparison-adjudication.ts";
import type { ComparisonEntry } from "./comparison-set.ts";
import { ComparisonSet, markdownText } from "./comparison-set.ts";
import { ComparisonError } from "./errors.ts";
import type { MissCauseRecord } from "./miss-cause.ts";
import { visibleText } from "./render.ts";

/** One valid miss as the measurement tool's misses file holds it. */
export type MissCase = {
	readonly name: string;
	readonly repo: string;
	readonly base: string;
	readonly head: string;
	readonly file: string;
	readonly lines: [number, number];
};

/** The misses a comparison export can replay, and those it cannot, each by name with the reason. */
export type MissesExport = {
	readonly cases: readonly MissCase[];
	readonly skipped: readonly { readonly name: string; readonly reason: string }[];
};

/** The markdown record of one changeset's comparison rounds; no output leaves the process here. */
export class ComparisonExport {
	private readonly entries: readonly ComparisonEntry[];
	private readonly target: string;
	private readonly url: string | undefined;

	constructor(entries: readonly ComparisonEntry[], target: string, url?: string) {
		this.entries = [...entries];
		this.target = target;
		this.url = url;
	}

	/** The comparison record, including replacement history. Controls appear as JSON `\\uXXXX` escapes. Refuses duplicate unattributed revision keys from different stores. */
	renderJson(): string {
		const stores = new Map<string, string>();
		for (const entry of this.entries) {
			if (entry.unattributed === undefined) continue;
			const previous = stores.get(entry.unattributed);
			if (previous !== undefined && previous !== entry.changeset)
				throw new ComparisonError(
					"unattributedCollision",
					`cannot export JSON: unattributed revision ${entry.unattributed} occurs in stores ${previous} and ${entry.changeset}; export Markdown to show both records and their current adjudications`,
				);
			stores.set(entry.unattributed, entry.changeset);
		}
		const json = JSON.stringify(
			{
				comparisons: Object.fromEntries(
					this.entries
						.filter((entry) => entry.unattributed === undefined)
						.map(({ comparison, round }) => [round ?? Revision.key(comparison), comparison.toJSON()]),
				),
				unattributed: Object.fromEntries(
					this.entries
						.filter((entry) => entry.unattributed !== undefined)
						.map((entry) => [entry.unattributed!, entry.comparison.toJSON()]),
				),
				...(this.entries.some((entry) => entry.readFrom !== undefined)
					? {
							readFrom: Object.fromEntries(
								this.entries.flatMap(({ round, readFrom, comparison }) =>
									readFrom === undefined
										? []
										: [
												[
													round ?? Revision.key(comparison),
													{
														...readFrom,
														base: comparison.base,
														head: comparison.head,
														note: recordedNote,
													},
												],
											],
								),
							),
						}
					: {}),
				...(this.caused().length === 0
					? {}
					: {
							missCauses: {
								note: causeNote,
								rounds: Object.fromEntries(
									this.caused().map(({ entry, causes }) => [
										entry.round ?? Revision.key(entry.comparison),
										causes,
									]),
								),
							},
						}),
			},
			null,
			2,
		);
		return `${json.split("\n").map(visibleText).join("\n")}\n`;
	}

	/**
	 * Every valid miss with one of `reasons` of the comparisons, in the shape the measurement tool's misses file takes, `{ name, repo, base,
	 * head, file, lines }`, with each miss that names no lines at its compared head beside them and why. A later round
	 * replaces an earlier round's miss only through a review thread: when it compares any thread the earlier miss's
	 * defect held, the earlier miss leaves, and the later round's own miss, if any, stands for the defect. A finding read
	 * from a reviewer's file has no identity a later file keeps, since a reviewer may reuse a ref for another defect, so
	 * its miss stays with its round: a withdrawn file miss stays, and a defect a file reviewer reports again appears once
	 * per round, named by its round when another round's miss shares its ID. A thread an unattributed comparison shares
	 * with another is left out with its reason, since no order places that comparison among the rounds. `repo` is the
	 * clone the misses are reviewed in again.
	 */
	misses(repo: string, reasons: readonly ExportedMissReason[]): MissesExport {
		type Kept = {
			readonly entry: ComparisonEntry;
			readonly index: number;
			readonly miss: ComparisonMiss;
			readonly threads: ReadonlySet<string>;
		};
		// A thread is the one source whose ID names the same report in every round, so only threads order rounds.
		const threadsOf = (entry: ComparisonEntry) =>
			entry.comparison.groups().map((group) => ({
				members: group.external.map(({ id }) => id),
				threads: new Set(group.external.filter(({ source }) => source.kind === "thread").map(({ id }) => id)),
			}));
		const comparedIn = new Map<string, { changeset: string; unattributed: boolean; count: number }>();
		for (const entry of this.entries)
			for (const { threads } of threadsOf(entry))
				for (const thread of threads) {
					const seen = comparedIn.get(thread) ?? { unattributed: false, count: 0 };
					comparedIn.set(thread, {
						changeset: entry.changeset,
						unattributed: seen.unattributed || entry.unattributed !== undefined,
						count: seen.count + 1,
					});
				}
		const unordered = new Set(
			[...comparedIn].filter(([, { unattributed, count }]) => unattributed && count > 1).map(([thread]) => thread),
		);
		const meets = (threads: ReadonlySet<string>, others: ReadonlySet<string>) =>
			[...threads].some((thread) => others.has(thread));
		let kept: Kept[] = [];
		this.entries.forEach((entry, index) => {
			const groups = threadsOf(entry);
			const compared = new Set(groups.flatMap(({ threads }) => [...threads]));
			kept = kept.filter(({ threads }) => !meets(threads, compared));
			for (const miss of entry.comparison.misses(reasons)) {
				const threads = groups.find(({ members }) => members.includes(miss.id))?.threads ?? new Set<string>();
				kept.push({ entry, index, miss, threads });
			}
		});
		const skipped: { readonly name: string; readonly reason: string }[] = [];
		for (const thread of unordered)
			skipped.push({
				name: `${comparedIn.get(thread)!.changeset}-${thread}`,
				reason: "was compared in an unattributed comparison and in another, so which came last is unknown",
			});
		kept = kept.filter(({ threads }) => !meets(threads, unordered));
		const named = new Map<string, number>();
		for (const { entry, miss } of kept)
			named.set(`${entry.changeset}-${miss.id}`, (named.get(`${entry.changeset}-${miss.id}`) ?? 0) + 1);
		const cases: MissCase[] = [];
		for (const { entry, index, miss } of kept) {
			const name =
				named.get(`${entry.changeset}-${miss.id}`)! > 1
					? `${entry.round ?? `${entry.changeset}.${index + 1}`}-${miss.id}`
					: `${entry.changeset}-${miss.id}`;
			if ("skipped" in miss) skipped.push({ name, reason: miss.skipped });
			else
				cases.push({
					name,
					repo,
					base: entry.comparison.base,
					head: entry.comparison.head,
					file: miss.file,
					lines: [...miss.lines],
				});
		}
		return { cases, skipped };
	}

	/** Today's comparison form: reviewers, lettered tables, notes, counts, and a differences heading. */
	render(): string {
		const reviewers = new Set<string>();
		for (const { comparison } of this.entries) {
			for (const reviewer of [
				...Object.values(comparison.importsBySource()).flatMap((each) => each.reviewers ?? []),
				...comparison.externalFindings().map((each) => each.reviewer),
			])
				reviewers.add(
					`${reviewer.name}${reviewer.version === undefined ? "" : ` ${reviewer.version}`}${reviewer.login === undefined ? "" : ` (${reviewer.login})`}`,
				);
		}
		const attributed = this.entries.filter((entry) => entry.unattributed === undefined).length;
		const link = this.url === undefined ? markdownText(this.target) : `[${markdownText(this.target)}](${this.url})`;
		const out = [
			`# Comparison review: ${/^#\d+$/.test(this.target) ? `pull request ${link}` : markdownText(this.target)}\n\n`,
			`Target: ${link}.\n\n`,
			`Reviewers: ${[...reviewers].sort().map(markdownText).join("; ")}${reviewers.size === 0 ? "" : "; "}Melian's own review, in ${attributed} stored ${attributed === 1 ? "round" : "rounds"}.\n\n`,
			"Adjudication records valid, noise, or duplicate, with severity and a miss reason where required. Pending findings await the maintainer.\n\n",
		];
		let section = 0;
		const rows = new Map<ComparisonEntry, Map<string, string>>();
		for (const entry of this.entries) {
			const { comparison, verdict, round, unattributed } = entry;
			const labels = new Map<string, string>();
			rows.set(entry, labels);
			if (unattributed !== undefined)
				out.push(`Unattributed comparison at ${comparison.head.slice(0, 12)}: no round can be proven.\n\n`);
			if (entry.readFrom !== undefined) {
				const { store, policy, reportedHeads } = entry.readFrom;
				const heads =
					reportedHeads.length === 0
						? "No import named the head it reviewed."
						: `The imports reported head ${reportedHeads.map((head) => head.slice(0, 12)).join(", ")}.`;
				out.push(
					`${markdownText(`Round ${round ?? Revision.key(comparison)} was read from the records in ${store}: base ${comparison.base.slice(0, 12)}, head ${comparison.head.slice(0, 12)}, decided under the policy at ${policy.slice(0, 12)}. ${heads} ${recordedNote}`)}\n\n`,
				);
			}
			const label =
				unattributed !== undefined
					? "unattributed comparison"
					: round === undefined
						? `revision ${Revision.display(comparison)}`
						: `round ${markdownText(round)}`;
			const groups = new Map<string, ReturnType<typeof comparison.externalFindings>>();
			for (const reviewer of Object.values(comparison.importsBySource()).flatMap((each) => each.reviewers ?? [])) {
				const name = `${reviewer.name}${reviewer.version === undefined ? "" : ` ${reviewer.version}`}${reviewer.login === undefined ? "" : ` (${reviewer.login})`}`;
				groups.set(name, []);
			}
			for (const finding of comparison.externalFindings()) {
				const name = `${finding.reviewer.name}${finding.reviewer.version === undefined ? "" : ` ${finding.reviewer.version}`}${finding.reviewer.login === undefined ? "" : ` (${finding.reviewer.login})`}`;
				groups.set(name, [...(groups.get(name) ?? []), finding]);
			}
			for (const [name, findings] of [...groups].sort(([a], [b]) => a.localeCompare(b))) {
				const letter = sectionLetter(section++);
				out.push(
					`## ${letter}. ${markdownText(name)}, ${label}\n\n`,
					`${findings.length} ${findings.length === 1 ? "finding" : "findings"} at ${comparison.head.slice(0, 12)}.\n\n`,
					tableHeader,
				);
				for (const [index, finding] of findings.entries()) {
					labels.set(finding.id, `${letter}${index + 1}`);
					const judgement = comparison.judgement(finding.id);
					const adjudication = comparison.needsReason(finding.id)
						? "Pending: miss reason required"
						: this.judgement(judgement);
					const golden = comparison.adjudication(finding.id)?.current.golden;
					out.push(
						`| ${letter}${index + 1} | ${markdownText(name)} | ${markdownText(finding.where())} | ${markdownText(`${finding.title}: ${firstParagraph(finding.body)}`)} | ${adjudication} | ${markdownText(golden ?? "Not decided")} |\n`,
					);
				}
				out.push("\n");
			}
			const letter = sectionLetter(section++);
			const dismissed = new Set((verdict?.dismissed ?? []).map((finding) => finding.id));
			const findings = (verdict?.all() ?? []).filter((finding) => comparison.melianFindings().includes(finding.id));
			out.push(
				`## ${letter}. Melian review, ${label}\n\n`,
				`${findings.length} ${findings.length === 1 ? "finding" : "findings"} at ${comparison.head.slice(0, 12)}, verdict ${verdict?.status ?? "not recorded"}.\n\n`,
				tableHeader,
			);
			for (const [index, finding] of findings.entries()) {
				const [start, end] = finding.lines();
				const { explanation, path, source } = finding.properties;
				const judgement = comparison.judgement(finding.id);
				out.push(
					`| ${letter}${index + 1} | ${markdownText(`Melian, ${source.check}`)} | ${markdownText(`${path}:${start}${start === end ? "" : `-${end}`}`)} | ${markdownText(`${finding.ruleId}: ${firstParagraph(explanation.what)}${dismissed.has(finding.id) ? " (dismissed)" : ""}`)} | ${this.judgement(judgement)} | ${markdownText(judgement?.golden ?? "Not decided")} |\n`,
				);
			}
			out.push("\n");
		}
		out.push("## Maintainer decisions\n\n");
		let notes = 0;
		for (const { comparison } of this.entries) {
			for (const [id, { current }] of Object.entries(comparison.adjudications()).sort(([a], [b]) =>
				a.localeCompare(b),
			)) {
				if (current.note === undefined || current.note === "") continue;
				out.push(
					`- ${markdownText(current.note)} From ${id} at ${comparison.head.slice(0, 12)}, by ${markdownText(current.by.replace(/\s*<[^>]*>\s*$/, "").trim())} (${markdownText(current.at)}).\n`,
				);
				notes++;
			}
		}
		if (notes === 0) out.push("No maintainer notes recorded.\n");
		const caused = this.caused();
		if (caused.length > 0) {
			out.push("\n## Melian's first read of each miss\n\n", `${markdownText(causeNote)}\n\n`);
			for (const { entry, causes } of caused)
				for (const [id, record] of Object.entries(causes))
					out.push(
						`- ${markdownText(ComparisonExport.causeLine(rows.get(entry)?.get(id) ?? id, id, entry, record))}\n`,
					);
		}
		out.push(
			"\n## Counts\n\n",
			`${new ComparisonSet(this.entries).renderStats({ drain: false }).trimEnd().split("\n").map(markdownText).join("\n")}\n`,
			"\n## Differences\n\n",
		);
		for (const { comparison, verdict } of this.entries) {
			const matches = comparison.effectiveMatches();
			out.push(
				`At ${comparison.head.slice(0, 12)}: ${new Set(matches.map((each) => each.external)).size} matched external findings, ${comparison.externalOnly().length} external-only defects, ${comparison.melianOnly().length} Melian-only findings.\n\n`,
				`${comparison.render(verdict).trimEnd().split("\n").map(markdownText).join("\n")}\n\n`,
			);
		}
		return `${out.join("").trimEnd()}\n`;
	}

	// The attributed entries that carry a first read of at least one miss, in record order.
	private caused(): { readonly entry: ComparisonEntry; readonly causes: Readonly<Record<string, MissCauseRecord>> }[] {
		return this.entries.flatMap((entry) =>
			entry.unattributed === undefined && entry.causes !== undefined && Object.keys(entry.causes).length > 0
				? [{ entry, causes: entry.causes }]
				: [],
		);
	}

	private static causeLine(label: string, id: string, entry: ComparisonEntry, record: MissCauseRecord): string {
		const runs = record.runs.map(
			(run) =>
				`${run.lens} ${run.level}${run.role === undefined ? "" : ` ${run.role}`}, ${run.stage}: ${run.ended}, ${run.shownWhole ? "shown the file whole" : "not shown the file whole"}, ${run.read.length === 0 ? "read none of its lines" : `read lines ${run.read.map(([first, last]) => (first === last ? `${first}` : `${first}-${last}`)).join(", ")}`}`,
		);
		const sightings = record.sightings.map(
			(sighting) =>
				`${sighting.id} of ${sighting.finding}, ${sighting.check} ${sighting.rule}: ${sighting.verification}${sighting.lowered === true ? ", lowered" : ""}`,
		);
		return [
			`${label === id ? id : `${label}, ${id}`}, ${entry.round ?? Revision.display(entry.comparison)}: ${record.firstRead}.`,
			`Covering runs: ${runs.length === 0 ? "none" : runs.join("; ")}.`,
			`Sightings: ${sightings.length === 0 ? "none" : sightings.join("; ")}.`,
		].join(" ");
	}

	private judgement(value: StoredComparisonAdjudication | undefined): string {
		if (value === undefined) return "Pending";
		return markdownText(
			[
				value.verdict === "duplicate" ? `duplicate of ${value.of ?? "not recorded"}` : value.verdict,
				value.severity,
				value.reason,
			]
				.filter((each) => each !== undefined)
				.join(", "),
		);
	}
}

const recordedNote =
	"That commit stands in for the base the round's review read, which no record names. This clone holds no telemetry of the round's run, so each miss reads no record.";

const causeNote =
	"Melian's first read of each valid miss, computed from the round's own records when this record was exported. A later rule can change it. It is not a person's reason.";

const tableHeader = "| # | Reviewer | File | Summary | Adjudication | Golden |\n|---|---|---|---|---|---|\n";

function sectionLetter(index: number): string {
	let remaining = index + 1;
	let result = "";
	while (remaining > 0) {
		remaining--;
		result = String.fromCharCode(65 + (remaining % 26)) + result;
		remaining = Math.floor(remaining / 26);
	}
	return result;
}

function firstParagraph(body: string): string {
	const paragraph = body
		.trim()
		.split(/\r?\n[\t ]*\r?\n/, 1)[0]!
		.replace(/\s+/gu, " ");
	const points = [...paragraph];
	return points.length <= 300 ? paragraph : `${points.slice(0, 300).join("")}…`;
}
