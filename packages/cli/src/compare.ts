import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
	Changeset,
	ChangesetError,
	type ComparisonEntry,
	ComparisonError,
	ComparisonExport,
	ComparisonSet,
	type ExportedMissReason,
	type ExternalImporter,
	Lens,
	LensError,
	type MissCase,
	type MissCauseRecord,
	type MissesExport,
	Revision,
	RevisionError,
	readRevisionFile,
	type StoredComparisonAdjudication,
	type Verdict,
	visibleText,
} from "@melian-agent/core";
import { coderabbitLogin, ReviewThreadImporter } from "@melian-agent/github";
import {
	CompareHarness,
	ComparisonCauses,
	ComparisonReader,
	backgroundContext as context,
	FileImporter,
	type ImportedSource,
	MissCause,
	type RecordComparisonAct,
	RecordComparisons,
	RecordedComparison,
	type RecordedRounds,
	type Round,
	RoundReader,
	readVerdict,
} from "@melian-agent/pipeline";
import { gitAuthor, type Io, StoredReview, shellQuote, short } from "./commands.ts";
import { ComparisonStores } from "./comparison-stores.ts";
import { CloneEvidence } from "./evidence.ts";
import { idleModels, isScripted } from "./models.ts";
import { PullRequestComparison } from "./pull-request-comparison.ts";
import { CliError, git, openStorage, roundChangeset, storagePath } from "./repository.ts";
import { type DecidedRound, StoreRounds } from "./store-rounds.ts";
import { gitHubAccess, parseTarget } from "./target.ts";

/** A record store, and the round of it `--round` names by its record's ID or `--head` names by the head it reviewed. */
export type RecordsChoice = { readonly store: string; readonly round?: string; readonly head?: string };

export type ImportSource =
	| { readonly kind: "github"; readonly login: string }
	| { readonly kind: "file"; readonly path: string };

export function parseImportSource(value: string): ImportSource | undefined {
	if (value === "github") return { kind: "github", login: coderabbitLogin };
	if (value.startsWith("github:") && value.length > "github:".length) {
		return { kind: "github", login: value.slice("github:".length) };
	}
	if (value.startsWith("file:") && value.length > "file:".length)
		return { kind: "file", path: value.slice("file:".length) };
	return undefined;
}

type ComparisonTarget = {
	changeset: {
		repoRoot: string;
		id: string;
		revision: { base: string; head: string; round?: string };
	};
	missing: () => CliError;
};

async function openComparison(io: Io, argument: string, round?: string) {
	let stored: ComparisonTarget;
	let verdict: Verdict | undefined;
	let path: string;
	let target: string | undefined = argument;
	if (round === undefined || round === "unattributed") {
		stored = await StoredReview.open(io, argument);
		if (round === "unattributed")
			stored = {
				...stored,
				changeset: { ...stored.changeset, revision: { ...stored.changeset.revision, round } },
				missing: () => new CliError(`Melian has no unattributed comparison for ${argument}`),
			};
		path = await storagePath(stored.changeset.repoRoot, stored.changeset.id, io.env, isScripted(io.env));
	} else {
		const changesetId = roundChangeset(round);
		if (changesetId === undefined) throw new CliError(`invalid round ID ${round}`);
		// Pull-request membership arrives with step 23's builds 3 and 4; until then its store takes no comparison writes.
		if (changesetId.startsWith("pull-"))
			throw new CliError(`${round} is a pull request's round, and #N writes come later; name a range round`);
		const named = await StoredReview.open(io, argument).catch(() => undefined);
		if (named !== undefined && named.changeset.id !== changesetId)
			throw new CliError(`round ${round} belongs to ${changesetId}, but ${argument} names ${named.changeset.id}`);
		if (named === undefined) target = undefined;
		const repoRoot = await git(io.cwd, ["rev-parse", "--show-toplevel"]);
		path = await storagePath(repoRoot, changesetId, io.env, isScripted(io.env));
		if (!existsSync(path)) throw new CliError(`Melian has no round ${round}`);
		const storage = await openStorage(path);
		let selected: Round | undefined;
		try {
			selected = (await new RoundReader(storage).read(changesetId)).find((each) => each.id === round);
		} finally {
			await storage.close(context);
		}
		if (selected === undefined) throw new CliError(`Melian has no round ${round}`);
		verdict = selected.verdict();
		stored = {
			changeset: {
				repoRoot,
				id: changesetId,
				revision: { base: selected.stored.base, head: selected.stored.head, round },
			},
			missing: () => new CliError(`Melian has no current, decided round ${round}`),
		};
	}
	const { changeset } = stored;
	if (!existsSync(path)) throw stored.missing();
	const harness = await CompareHarness.open(await openStorage(path), idleModels(io.env), changeset.id);
	const reviewed = await harness.reviewed(changeset.revision).catch(async (error: unknown) => {
		await harness.close(context);
		throw error;
	});
	if (!reviewed) {
		await harness.close(context);
		throw stored.missing();
	}
	return { stored, harness, verdict, target };
}

// Every source is read before anything is written, so a source that fails records nothing.
export async function compare(
	io: Io,
	argument: string,
	sources: readonly ImportSource[],
	round?: string | RecordsChoice,
): Promise<number> {
	if (typeof round === "object") return compareRecorded(io, argument, sources, round);
	const target = parseTarget(argument);
	if (target.kind === "pullRequest" && sources.length === 0 && round === undefined)
		return (await PullRequestComparison.open(io, target.number)).refresh(false);
	const { stored, harness, verdict: frozen, target: recordedTarget } = await openComparison(io, argument, round);
	const { changeset } = stored;
	const { revision } = changeset;
	try {
		const held = await RecordComparisons.of(harness).holds(Revision.key(revision));
		if (held !== undefined)
			throw new CliError(
				`this clone already compares ${Revision.display(revision)} against round ${held}, read from records; name it with --records and --round`,
			);
		const read = await readSources(io, argument, sources, changeset.repoRoot, revision.head);
		const comparison = await harness.importFindings(
			{ ...revision, target: recordedTarget },
			read,
			new Date().toISOString(),
		);
		for (const { source, imported } of read) {
			const bodies = imported.skippedBodies === 1 ? "1 review body" : `${imported.skippedBodies} review bodies`;
			const skipped = imported.skippedBodies > 0 ? `, skipping ${bodies} without a thread` : "";
			const stored = comparison.importsBySource()[source]?.ids.length ?? 0;
			io.stdout(`Imported ${stored} from ${visibleText(source)}${skipped}.\n`);
		}
		const root = (await harness.harness.root(context)).id;
		const verdict =
			round === "unattributed"
				? undefined
				: (frozen ?? (await readVerdict(harness.harness, root, Revision.key(revision), context)));
		const external = comparison.externalFindings().length;
		const melian = comparison.melianFindings().length;
		io.stdout(
			`Compared ${external} external ${external === 1 ? "finding" : "findings"} with Melian's ${melian} at ${short(revision.head)}.\n`,
		);
		const skippedBodies = Object.values(comparison.importsBySource()).reduce(
			(sum, each) => sum + each.skippedBodies,
			0,
		);
		io.stdout(comparison.render(verdict, skippedBodies));
		return 0;
	} finally {
		await harness.close(context);
	}
}

// Reads every source before anything is written, so a source that fails records nothing. A source that reports the
// pull request's head refuses one that moved since `head`, the head Melian's review is of.
async function readSources(
	io: Io,
	argument: string,
	sources: readonly ImportSource[],
	repoRoot: string,
	head: string,
): Promise<ImportedSource[]> {
	const target = parseTarget(argument);
	const importers: ExternalImporter[] = [];
	for (const source of sources) {
		if (source.kind === "file") {
			importers.push(await FileImporter.open(source.path, { cwd: io.cwd, repoRoot }));
			continue;
		}
		if (target.kind !== "pullRequest") {
			throw new CliError(`--from github reads a pull request's threads; name it as "#12", not a range`);
		}
		const access = await gitHubAccess(io.cwd, io.env);
		importers.push(ReviewThreadImporter.open({ ...access, pullRequest: target.number, login: source.login }));
	}
	const read: ImportedSource[] = [];
	for (const importer of importers) {
		const imported = await importer.import();
		if (imported.head !== undefined && imported.head !== head) {
			throw new CliError(
				`pull request ${argument} is at ${short(imported.head)} now, and Melian's review is of ${short(head)}; run melian review ${shellQuote(argument)} first`,
			);
		}
		read.push({ source: importer.source, imported });
	}
	return read;
}

// Opens the comparison of the round a record store holds, decided from its records, in the changeset's own storage.
async function openRecorded(io: Io, argument: string, choice: RecordsChoice) {
	const rounds = await StoreRounds.read(io, argument, choice.store);
	const decided = await rounds.decide(await rounds.select(choice));
	const path = await storagePath(decided.changeset.repoRoot, rounds.changeset, io.env, isScripted(io.env));
	const harness = await CompareHarness.open(await openStorage(path), idleModels(io.env), rounds.changeset);
	return { decided, harness, records: RecordComparisons.of(harness) };
}

// The line that heads a comparison read from records: which round, from which store, under which policy.
function recordedHeading({ round, policy }: DecidedRound, store: string): string {
	return visibleText(
		`Round ${round.id} from ${store}, ${short(round.base)}..${short(round.head)}, decided under the policy at ${short(policy)}, which stands in for the base its review read.`,
	);
}

function setAside(io: Io, folded: RecordedComparison): void {
	for (const act of folded.setAside())
		io.stderr(
			`${visibleText(`melian: set aside the ${act.kind === "import" ? `import from ${act.source}` : `judgement of ${act.finding}`} made at ${act.at}: the comparison cannot take it under this verdict`)}\n`,
		);
}

// `melian compare --records`: lists the store's rounds, prints a named round's comparison, or imports each source into
// it. Nothing but a person's acts is stored, and the comparison is folded again from them and the round's records.
async function compareRecorded(
	io: Io,
	argument: string,
	sources: readonly ImportSource[],
	choice: RecordsChoice,
): Promise<number> {
	if (choice.round === undefined && choice.head === undefined) {
		const rounds = await StoreRounds.read(io, argument, choice.store);
		// Naming no round is how a reviewer's file would be refused, so the refusal lists the rounds to choose from.
		if (sources.length > 0) await rounds.select(choice);
		io.stdout(rounds.listing());
		return 0;
	}
	const { decided, harness, records } = await openRecorded(io, argument, choice);
	try {
		const read = await readSources(io, argument, sources, decided.changeset.repoRoot, decided.round.head);
		const at = new Date().toISOString();
		const acts: RecordComparisonAct[] = read.map(({ source, imported }) => ({
			kind: "import",
			at,
			source,
			findings: imported.findings.map((finding) => finding.toJSON()),
			skippedBodies: imported.skippedBodies,
			...(imported.reviewers === undefined ? {} : { reviewers: [...imported.reviewers] }),
			...(imported.head === undefined ? {} : { head: imported.head }),
			target: argument,
		}));
		const folded =
			acts.length === 0
				? RecordedComparison.fold(decided.round, await records.acts(decided.round.id), decided.verdict)
				: await records.append(decided.round, acts, decided.verdict);
		io.stdout(`${recordedHeading(decided, choice.store)}\n`);
		setAside(io, folded);
		const { comparison } = folded;
		for (const { source, imported } of read) {
			const bodies = imported.skippedBodies === 1 ? "1 review body" : `${imported.skippedBodies} review bodies`;
			const skipped = imported.skippedBodies > 0 ? `, skipping ${bodies} without a thread` : "";
			io.stdout(
				`Imported ${comparison.importsBySource()[source]?.ids.length ?? 0} from ${visibleText(source)}${skipped}.\n`,
			);
		}
		const external = comparison.externalFindings().length;
		const melian = comparison.melianFindings().length;
		io.stdout(
			`Compared ${external} external ${external === 1 ? "finding" : "findings"} with Melian's ${melian} at ${short(decided.round.head)}.\n`,
		);
		const skippedBodies = Object.values(comparison.importsBySource()).reduce(
			(sum, each) => sum + each.skippedBodies,
			0,
		);
		io.stdout(comparison.render(decided.verdict, skippedBodies));
		return 0;
	} finally {
		await harness.close(context);
	}
}

export async function matchByHand(
	io: Io,
	argument: string,
	pair: { readonly external: string; readonly melian: string },
	matched: boolean,
	round?: string,
): Promise<number> {
	const { stored, harness, verdict: frozen } = await openComparison(io, argument, round);
	const { revision, repoRoot } = stored.changeset;
	try {
		const hand = { by: await gitAuthor(repoRoot, "matched a finding by hand"), at: new Date().toISOString() };
		const comparison = await (matched
			? harness.match(revision, pair, hand)
			: harness.unmatch(revision, pair, hand)
		).catch((error: unknown) => {
			if (!(error instanceof ComparisonError)) throw error;
			throw new CliError(`${error.message}; melian compare ${shellQuote(argument)} lists the findings`);
		});
		io.stdout(
			`${matched ? "Matched" : "Unmatched"} ${pair.external} ${matched ? "with" : "from"} ${pair.melian} as ${visibleText(hand.by)}.\n`,
		);
		if (!matched && comparison.needsReason(pair.external))
			io.stdout(`Finding ${pair.external} is pending until re-adjudicated with a miss reason.\n`);
		const root = (await harness.harness.root(context)).id;
		const verdict =
			round === "unattributed"
				? undefined
				: (frozen ?? (await readVerdict(harness.harness, root, Revision.key(revision), context)));
		io.stdout(comparison.render(verdict));
		return 0;
	} finally {
		await harness.close(context);
	}
}

export async function adjudicateComparison(
	io: Io,
	argument: string,
	id: string,
	fields: Omit<StoredComparisonAdjudication, "by" | "at">,
	round?: string | RecordsChoice,
): Promise<number> {
	if (typeof round === "object") return adjudicateRecorded(io, argument, id, fields, round);
	const { stored, harness } = await openComparison(io, argument, round);
	try {
		await warnOfGolden(io, stored.changeset.repoRoot, fields.golden);
		const by = await gitAuthor(stored.changeset.repoRoot, "adjudicated a comparison finding");
		const comparison = await harness.adjudicate({ ...stored.changeset.revision, target: argument }, id, {
			...fields,
			by,
			at: new Date().toISOString(),
		});
		io.stdout(`Adjudicated ${id} as ${fields.verdict} by ${visibleText(by)}.\n`);
		if (fields.verdict === "noise") {
			if (comparison.melianFindings().includes(id))
				io.stdout("This does not dismiss the Melian finding; melian dismiss records a dismissal.\n");
		}
		const missed = comparison.externalFinding(id);
		if (
			fields.verdict === "valid" &&
			missed !== undefined &&
			!comparison.effectiveMatches().some((match) => match.external === id)
		) {
			const evidence = await CloneEvidence.open(io, stored.changeset.repoRoot).catch((error: unknown) => error);
			if (!(evidence instanceof CloneEvidence)) return CloneEvidence.unkept(io, evidence);
			return await evidence.keep(harness, stored.changeset.revision, missed);
		}
		return 0;
	} finally {
		await harness.close(context);
	}
}

// Warns of a golden debt that targets a lens Melian does not know; the debt still targets it.
async function warnOfGolden(io: Io, repoRoot: string, golden: string | undefined): Promise<void> {
	if (golden === undefined || golden === "none") return;
	try {
		const lenses = await Lens.load(repoRoot, { kind: "worktree" }, []);
		if (!lenses.some((lens) => lens.name === golden))
			io.stdout(`Warning: Melian knows no lens ${visibleText(golden)}; golden debt will still target it.\n`);
	} catch (error) {
		if (!(error instanceof LensError)) throw error;
		io.stdout(`Warning: could not read lenses: ${visibleText(error.message)}\n`);
	}
}

// `melian compare adjudicate --records`: appends the judgement to the round's acts. A round read from records ran in no
// storage of this clone, so a valid miss keeps no evidence here, and the command says so and succeeds.
async function adjudicateRecorded(
	io: Io,
	argument: string,
	id: string,
	fields: Omit<StoredComparisonAdjudication, "by" | "at">,
	choice: RecordsChoice,
): Promise<number> {
	const { decided, harness, records } = await openRecorded(io, argument, choice);
	try {
		await warnOfGolden(io, decided.changeset.repoRoot, fields.golden);
		const by = await gitAuthor(decided.changeset.repoRoot, "adjudicated a comparison finding");
		const at = new Date().toISOString();
		const folded = await records.append(
			decided.round,
			[{ kind: "adjudicate", at, finding: id, judgement: { ...fields, by, at }, target: argument }],
			decided.verdict,
		);
		const { comparison } = folded;
		io.stdout(`Adjudicated ${id} as ${fields.verdict} by ${visibleText(by)}.\n`);
		if (fields.verdict === "noise" && comparison.melianFindings().includes(id))
			io.stdout("This does not dismiss the Melian finding; melian dismiss records a dismissal.\n");
		if (
			fields.verdict === "valid" &&
			comparison.externalFinding(id) !== undefined &&
			!comparison.effectiveMatches().some((match) => match.external === id)
		)
			io.stdout(
				`Kept no evidence for ${id}: round ${decided.round.id} was read from records, and this clone holds no record of its round's run.\n`,
			);
		return 0;
	} finally {
		await harness.close(context);
	}
}

/** Prints the evidence `melian compare adjudicate` kept for miss `id` of the round `argument` compares. */
export async function comparisonEvidence(
	io: Io,
	argument: string,
	id: string,
	options: { readonly json: boolean; readonly round?: string },
): Promise<number> {
	const { stored, harness } = await openComparison(io, argument, options.round);
	let round: string | undefined;
	try {
		round = (await harness.round(stored.changeset.revision))?.id;
	} finally {
		await harness.close(context);
	}
	if (round === undefined)
		throw new CliError(`an unattributed comparison has no round, so Melian kept no evidence for it`);
	return (await CloneEvidence.open(io, stored.changeset.repoRoot)).print(stored.changeset.id, round, id, options.json);
}

export async function comparisonStats(
	io: Io,
	options: { readonly since?: string; readonly last?: number },
): Promise<number> {
	const stores = await ComparisonStores.read(io, undefined, true, false, true);
	const comparisons = new ComparisonSet(stores.entries);
	io.stdout(comparisons.renderStats(options));
	const unattributed = new Set(
		[...stores.histories.values()].flatMap(
			(history) => history.current()?.unattributed.map((round) => round.id) ?? [],
		),
	);
	io.stdout(`Unattributed pull request rounds: ${unattributed.size}.\n`);
	const recorded = [...stores.recorded.values()].reduce((sum, count) => sum + count, 0);
	if (recorded > 0) io.stdout(`Comparisons read from records, not counted: ${recorded}.\n`);
	return 0;
}

export async function comparisonBacklog(io: Io, markdown: boolean): Promise<number> {
	const stores = await ComparisonStores.read(io);
	io.stdout(new ComparisonSet(stores.entries).renderBacklog(markdown));
	return 0;
}

export async function exportComparison(
	io: Io,
	argument: string,
	options: { readonly out?: string; readonly json: boolean; readonly records?: string },
): Promise<number> {
	const target = parseTarget(argument);
	const recorded = options.records === undefined ? undefined : await recordedEntries(io, argument, options.records);
	if (target.kind === "pullRequest")
		return (await PullRequestComparison.open(io, target.number, true, true)).export(options, recorded);
	const { entries, repoRoot } = await rangeComparisons(io, argument, true, recorded);
	const remote = await git(repoRoot, ["remote", "get-url", "origin"]).catch(() => "");
	const repository =
		/^(?:git@github\.com:|https:\/\/github\.com\/)([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?$/.exec(remote)?.[1];
	const url =
		repository !== undefined && /^#\d+$/.test(argument)
			? `https://github.com/${repository}/pull/${argument.slice(1)}`
			: undefined;
	const record = new ComparisonExport(entries, argument, url);
	await written(io, options.json ? record.renderJson() : record.render(), options.out, "comparison");
	return 0;
}

/**
 * Writes every valid miss of the stored comparisons with one of the reasons asked for as the misses file the measurement tool reads, naming on standard
 * error, once the file is written, each one it leaves out and why. It refuses to write a file with no miss, which the tool would refuse to read.
 */
export async function exportMisses(
	io: Io,
	argument: string,
	options: { readonly reasons: readonly ExportedMissReason[]; readonly out?: string },
): Promise<number> {
	const target = parseTarget(argument);
	let misses: MissesExport;
	let notice: string | undefined;
	if (target.kind === "pullRequest") {
		const repoRoot = await git(io.cwd, ["rev-parse", "--show-toplevel"]);
		({ misses, notice } = (await PullRequestComparison.open(io, target.number, true)).misses(
			repoRoot,
			options.reasons,
		));
	} else {
		const { entries, repoRoot } = await rangeComparisons(io, argument);
		misses = new ComparisonExport(entries, argument).misses(repoRoot, options.reasons);
	}
	misses = await placed(misses);
	const left = () => {
		for (const { name, reason } of misses.skipped) io.stderr(`${visibleText(`Not exported: ${name} ${reason}.`)}\n`);
	};
	if (misses.cases.length === 0) {
		left();
		throw new CliError(
			`no valid miss of ${argument} ruled ${options.reasons.join(" or ")} names its lines at its compared head; adjudicate one valid with melian compare adjudicate`,
		);
	}
	const json = `${JSON.stringify(misses.cases, null, 2).split("\n").map(visibleText).join("\n")}\n`;
	await written(io, json, options.out, `${misses.cases.length} ${misses.cases.length === 1 ? "miss" : "misses"}`);
	left();
	if (notice !== undefined) io.stderr(`${visibleText(notice)}\n`);
	return 0;
}

// The measurement tool refuses the whole file for one miss it cannot place, so each is checked here as it checks it.
async function placed({ cases, skipped }: MissesExport): Promise<MissesExport> {
	const kept: MissCase[] = [];
	const refused = [...skipped];
	for (const each of cases) {
		const reason = await unplaced(each);
		if (reason === undefined) kept.push(each);
		else refused.push({ name: each.name, reason });
	}
	return { cases: kept, skipped: refused };
}

async function unplaced({ repo, base, head, file, lines: [first, last] }: MissCase): Promise<string | undefined> {
	const range = `${base}...${head}`;
	const changeset = await Changeset.resolve(repo, range).catch((error: unknown) => {
		if (error instanceof ChangesetError && error.code === "unknownRef") return error;
		throw error;
	});
	if (changeset instanceof ChangesetError) return `cannot be placed, since ${changeset.message} in this clone`;
	if (!changeset.revision.files.some(({ path }) => path === file))
		return `${file} is not among the files ${range} changes`;
	const read = await readRevisionFile(repo, head, file).catch((error: unknown) => {
		if (error instanceof RevisionError && ["notFound", "notAFile", "symlink", "binary"].includes(error.code))
			return error;
		throw error;
	});
	if (read instanceof RevisionError) return `${read.message}${read.code === "notFound" ? "" : ` at ${head}`}`;
	if (read.content === "") return `${file} is empty at ${head}`;
	const lines = read.content.split("\n");
	if (read.truncated || lines.at(-1) === "") lines.pop();
	if (last <= lines.length) return undefined;
	return read.truncated
		? `a lens reads only the first ${lines.length} lines of ${file} at ${head}`
		: `lines ${first}-${last} run past ${file}, which has ${lines.length} lines at ${head}`;
}

// A range's stored comparisons, and after them `recorded`, its comparisons against rounds read from shared records.
// Without `recorded`, it names on standard error how many of those it left out.
async function rangeComparisons(io: Io, argument: string, causes = false, recorded?: readonly ComparisonEntry[]) {
	const stored = await StoredReview.open(io, argument);
	const { repoRoot } = stored.changeset;
	const path = await storagePath(repoRoot, stored.changeset.id, io.env, isScripted(io.env));
	const none = () => new CliError(`no comparison recorded; run melian compare ${shellQuote(argument)} first`);
	if (!existsSync(path)) {
		if ((recorded ?? []).length === 0) throw none();
		return { entries: [...recorded!], repoRoot };
	}
	const storage = await openStorage(path);
	try {
		const read = await ComparisonReader.open(storage).read(stored.changeset.id);
		const entries = [
			...(causes ? await ComparisonCauses.open(storage, repoRoot).read(read, stored.changeset.id) : read),
			...(recorded ?? []),
		];
		const left = Object.keys(await RecordComparisons.read(storage)).length;
		if (recorded === undefined && left > 0)
			io.stderr(`Comparisons read from records, not exported: ${left}; pass --records <store>.\n`);
		if (entries.length === 0) throw none();
		return { entries, repoRoot };
	} finally {
		await storage.close(context);
	}
}

// Each comparison the changeset's storage holds against a round of `store`, folded from its acts and the verdict the
// round's records decide now, with Melian's first read of each valid miss, which reads no record, since the round ran
// in no storage of this clone.
async function recordedEntries(io: Io, argument: string, store: string): Promise<ComparisonEntry[]> {
	const rounds = await StoreRounds.read(io, argument, store);
	const path = await storagePath(rounds.repoRoot, rounds.changeset, io.env, isScripted(io.env));
	if (!existsSync(path)) return [];
	const storage = await openStorage(path);
	let held: RecordedRounds;
	try {
		held = await RecordComparisons.read(storage);
	} finally {
		await storage.close(context);
	}
	const entries: ComparisonEntry[] = [];
	for (const id of Object.keys(held).sort()) {
		const decided = await rounds.decide(await rounds.select({ round: id }));
		const folded = RecordedComparison.fold(decided.round, held[id]!.acts, decided.verdict);
		setAside(io, folded);
		const causes: Record<string, MissCauseRecord> = {};
		for (const finding of folded.comparison.validMisses()) {
			const cause = MissCause.of(finding, decided.verdict.all());
			if (cause !== undefined) causes[finding.id] = cause.toJSON();
		}
		entries.push({
			changeset: rounds.changeset,
			round: id,
			comparison: folded.comparison,
			verdict: decided.verdict,
			causes,
			readFrom: { store, policy: decided.policy, reportedHeads: folded.reportedHeads() },
		});
	}
	return entries;
}

async function written(io: Io, output: string, out: string | undefined, what: string): Promise<void> {
	if (out === undefined) {
		io.stdout(output);
		return;
	}
	const path = resolve(io.cwd, out);
	await writeFile(path, output, "utf8");
	io.stdout(`Exported ${what} to ${visibleText(path)}.\n`);
}
