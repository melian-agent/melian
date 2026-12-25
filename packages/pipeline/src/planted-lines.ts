import { ChangesetError, type Finding, git, normaliseSnippet, Revision, TreeEntries } from "@melian-agent/core";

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
	 * Reads, for each of `reports`, whether its lines stand at each of the revisions `closedAt` and at each of `revisions`
	 * that has one of those in its history. Nothing is read once `inTime` says no, and what is unread is unknown.
	 */
	static async read(
		repoRoot: string,
		reports: readonly { readonly finding: Finding; readonly closedAt: readonly string[] }[],
		revisions: readonly string[],
		inTime: () => boolean,
	): Promise<PlantedLines> {
		const lines = new PlantedLines();
		for (const { finding, closedAt } of reports)
			for (const at of new Set([...closedAt, ...revisions])) {
				for (const from of closedAt)
					if (!lines.follows(from, at) && inTime() && (await descends(repoRoot, from, at)))
						lines.#after.add(pair(from, at));
				const key = named(at, finding);
				if (lines.#stand.has(key) || !closedAt.some((from) => lines.follows(from, at)) || !inTime()) continue;
				lines.#stand.set(key, await stands(repoRoot, finding, at));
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
	const entries = await TreeEntries.at(repoRoot, head, paths).catch((error: unknown) => {
		if (error instanceof ChangesetError && error.code !== "gitUnavailable") return undefined;
		throw error;
	});
	if (entries === undefined) return undefined;
	let unread = false;
	for (const path of new Set(paths)) {
		const entry = entries.get(path);
		if (entry === null) continue;
		const file = await git(repoRoot, ["cat-file", "blob", entry.oid], { maxBytes: limits.fileBytes });
		if (file.code !== 0 || file.truncated === true) unread = true;
		else if (normaliseSnippet(file.stdout).includes(sought)) return true;
	}
	return unread ? undefined : false;
}

// The files `commit` holds `line` in. Every file is read as text, since a head's .gitattributes could call one binary.
async function holding(repoRoot: string, line: string, commit: string): Promise<string[] | undefined> {
	const args = ["grep", "-l", "-z", "-a", "-F", "--no-color", "--full-name", "-e", line, commit];
	const found = await git(repoRoot, args);
	if (found.code === 1 && found.stderr === "") return [];
	if (found.code !== 0) return undefined;
	return found.stdout
		.split("\0")
		.filter(Boolean)
		.map((name) => name.slice(commit.length + 1));
}
