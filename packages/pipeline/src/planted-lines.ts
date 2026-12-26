import { type Finding, git, normaliseSnippet, Revision, TreeEntries, withoutAttributes } from "@melian-agent/core";

// The most of one file, and the most files, read to say whether a report's lines stand. Past either, git has not said.
const limits = { fileBytes: 16 * 1024 * 1024, files: 100 };

/**
 * What git says of the planted text a person called real: at which revisions its lines stand, and which revisions have
 * the one a person closed it at in their history. A report holds the lines it points at, so a commit a force push took
 * away is not needed to look for them. A {@link Revision.key} names each revision.
 */
export class PlantedLines {
	readonly #stand = new Map<string, boolean | undefined>();
	readonly #after = new Set<string>();

	/** What a reader with no clone knows: nothing, so no such report is closed. */
	static readonly unknown: PlantedLines = new PlantedLines();

	/**
	 * Reads, for each of `reports`, whether its lines stand at the revision `closedAt` and at each of `revisions`
	 * that has it in its history. Nothing is read once `inTime` says no, and what is unread is unknown.
	 */
	static async read(
		repoRoot: string,
		reports: readonly { readonly finding: Finding; readonly closedAt: string }[],
		revisions: readonly string[],
		inTime: () => boolean,
	): Promise<PlantedLines> {
		const lines = new PlantedLines();
		// Many reports can hold one text, which is looked for once.
		const asked = new Map(reports.map((each) => [named(each.closedAt, each.finding), each]));
		for (const { finding, closedAt } of asked.values())
			for (const at of new Set([closedAt, ...revisions])) {
				if (!inTime()) return lines;
				if (!(await descends(repoRoot, closedAt, at))) continue;
				lines.#after.add(pair(closedAt, at));
				if (inTime()) lines.#stand.set(named(at, finding), await stands(repoRoot, finding, at));
			}
		return lines;
	}

	/** Whether the lines `finding` points at stand at `revision`, or `undefined` where git has not said. */
	stand(finding: Finding, revision: string): boolean | undefined {
		return this.#stand.get(named(revision, finding));
	}

	/** Whether `revision` is `from` or has it in its history, as far as git has said. */
	follows(from: string, revision: string): boolean {
		return this.#after.has(pair(from, revision));
	}
}

const pair = (from: string, to: string) => `${from} ${to}`;
const named = (revision: string, finding: Finding) =>
	JSON.stringify([finding.properties.path, finding.reportedText(), revision]);

async function descends(repoRoot: string, from: string, to: string): Promise<boolean> {
	const [older, newer] = [from, to].map((key) => Revision.parseKey(key)!.head) as [string, string];
	const args = ["merge-base", "--is-ancestor", older, newer];
	return (await git(repoRoot, args, { env: { GIT_GRAFT_FILE: "/dev/null/none" } })).code === 0;
}

// The lines stand where their text, but for its whitespace, is in the file reported or in one the change put it in, such
// as the file's new name. A file the base holds them in too, other than the one reported, says nothing of this change.
async function stands(repoRoot: string, finding: Finding, revision: string): Promise<boolean | undefined> {
	const text = finding.reportedText();
	const sought = normaliseSnippet(text);
	if (sought === "") return undefined;
	const { base, head } = Revision.parseKey(revision)!;
	const line = text
		.split("\n")
		.map((each) => each.trim())
		.reduce((longest, each) => (each.length > longest.length ? each : longest));
	const [now, before] = [await holding(repoRoot, line, head), await holding(repoRoot, line, base)];
	if (now === undefined || before === undefined) return undefined;
	const paths = [finding.properties.path, ...now.filter((path) => !before.includes(path))];
	if (paths.length > limits.files) return undefined;
	const entries = await TreeEntries.at(repoRoot, head, paths);
	let unread = false;
	for (const path of new Set(paths)) {
		const entry = entries.get(path);
		if (entry === null) continue;
		const file = await git(repoRoot, ["cat-file", "blob", entry.oid], { maxBytes: limits.fileBytes });
		// A file past the limit is stopped, and reads as a failure too.
		if (file.code !== 0) unread = true;
		else if (normaliseSnippet(file.stdout).includes(sought)) return true;
	}
	return unread ? undefined : false;
}

// The files `commit` holds `line` in. Every file is read as text, one git would call binary included.
async function holding(repoRoot: string, line: string, commit: string): Promise<string[] | undefined> {
	const args = [
		withoutAttributes(commit),
		"grep",
		"-l",
		"-z",
		"-a",
		"-F",
		"--no-color",
		"--full-name",
		"-e",
		line,
		commit,
	];
	const found = await git(repoRoot, args);
	// Git goes on past a file it cannot read, and says so.
	if (![0, 1].includes(found.code) || found.stderr !== "") return undefined;
	return found.stdout
		.split("\0")
		.filter(Boolean)
		.map((name) => name.slice(commit.length + 1));
}
