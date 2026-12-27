import { type Finding, git, normaliseSnippet, Revision, TreeEntries, withoutAttributes } from "@melian-agent/core";

// The most git may print of the files read at once. Past it, no text is known to be gone.
const mostBytes = 16 * 1024 * 1024;

/**
 * What git says of the planted text a person called real: at which revisions it is gone, and which revisions have the one
 * a person closed it at in their history. A report holds the lines it points at, so a commit a force push took away is
 * not needed to look for them. A {@link Revision.key} names each revision.
 */
export class PlantedLines {
	readonly #gone = new Set<string>();
	readonly #after = new Set<string>();

	/** What a reader with no clone knows: nothing, so no such report is closed. */
	static readonly unknown: PlantedLines = new PlantedLines();

	/**
	 * Reads, for each of `reports`, whether its text is gone at the revision `closedAt` and at each of `revisions`
	 * that has it in its history. Nothing is read once `inTime` says no, and text nobody looked for is not known to be gone.
	 */
	static async read(
		repoRoot: string,
		reports: readonly { readonly finding: Finding; readonly closedAt: string }[],
		revisions: readonly string[],
		inTime: () => boolean,
	): Promise<PlantedLines> {
		const lines = new PlantedLines();
		const read = new Map<string, string>();
		// Many reports can hold one text, which is looked for once.
		const asked = new Map(reports.map((each) => [named(each.closedAt, each.finding), each]));
		for (const { finding, closedAt } of asked.values())
			for (const at of new Set([closedAt, ...revisions])) {
				if (!inTime()) return lines;
				if (!(await descends(repoRoot, closedAt, at))) continue;
				lines.#after.add(pair(closedAt, at));
				if (inTime() && (await isGone(repoRoot, finding, at, read))) lines.#gone.add(named(at, finding));
			}
		return lines;
	}

	/** Whether git said that the text `finding` points at is gone at `revision`. */
	gone(finding: Finding, revision: string): boolean {
		return this.#gone.has(named(revision, finding));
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

// Whether the text is in no file the change touches, as it was or as it is now, and not in the file reported, whatever its
// whitespace. The diff shows a reviewer both sides, so text the change itself deletes is not gone. A file the change
// leaves alone says nothing of it. `read` holds the text of each blob read before, since most stay as they were.
async function isGone(
	repoRoot: string,
	finding: Finding,
	revision: string,
	read: Map<string, string>,
): Promise<boolean> {
	const sought = normaliseSnippet(finding.reportedText());
	const { base, head } = Revision.parseKey(revision)!;
	const { path } = finding.properties;
	const touched = await touchedBlobs(repoRoot, base, head);
	if (sought === "" || touched === undefined) return false;
	const own = (await TreeEntries.at(repoRoot, head, [path])).get(path);
	const blobs = [...new Set([...touched, ...(own === null ? [] : [own.oid])])];
	const unread = blobs.filter((oid) => !read.has(oid));
	if (unread.length > 0 && !(await readBlobs(repoRoot, unread, read))) return false;
	return blobs.every((oid) => !read.get(oid)!.includes(sought));
}

// Each blob on either side of the diff, or `undefined` where git fails. A submodule's side names a commit, not a file.
async function touchedBlobs(repoRoot: string, base: string, head: string): Promise<string[] | undefined> {
	const args = [withoutAttributes(head), "diff-tree", "-r", "-z", "--no-renames", "--no-abbrev", base, head];
	const { code, stdout } = await git(repoRoot, args);
	if (code !== 0) return undefined;
	// Each file is two fields: ":<mode> <mode> <blob> <blob> <status>", then its path.
	return stdout
		.split("\0")
		.filter((_, index) => index % 2 === 0)
		.flatMap((entry) => {
			const [was, is, before, after] = entry.slice(1).split(" ");
			return [[was, before] as const, [is, after] as const];
		})
		.flatMap(([mode, oid]) => (mode?.startsWith("1") && mode !== "160000" ? [oid!] : []));
}

// Reads each of `oids` into `into`, and says whether it read them all. A file is read as text, one git calls binary too.
async function readBlobs(repoRoot: string, oids: readonly string[], into: Map<string, string>): Promise<boolean> {
	const input = `${oids.join("\n")}\n`;
	const { code, stdoutBytes } = await git(repoRoot, ["cat-file", "--batch"], { input, maxBytes: mostBytes });
	if (code !== 0) return false;
	let at = 0;
	for (const oid of oids) {
		const end = stdoutBytes.indexOf("\n", at);
		const [, type, size] = stdoutBytes.toString("utf8", at, end).split(" ");
		// Git says "<oid> missing" of one the clone lacks, and gives a commit its own type.
		if (type !== "blob") return false;
		at = end + 1 + Number(size);
		into.set(oid, normaliseSnippet(stdoutBytes.toString("utf8", end + 1, at)));
		at++;
	}
	return true;
}
