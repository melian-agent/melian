import {
	type Finding,
	type GitOptions,
	type GitResult,
	git,
	Revision,
	TreeEntries,
	withoutAttributes,
} from "@melian-agent/core";

// The most git may print of the files one read asks for, at every revision together. Past it, no text is known to be gone.
const mostBytes = 64 * 1024 * 1024;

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
	 * that has it in its history. Nothing is read once `left` gives no milliseconds more, and text nobody looked for is not
	 * known to be gone.
	 */
	static async read(
		repoRoot: string,
		reports: readonly { readonly finding: Finding; readonly closedAt: string }[],
		revisions: readonly string[],
		left: () => number,
	): Promise<PlantedLines> {
		const lines = new PlantedLines();
		const clone = new Clone(repoRoot, left);
		// Many reports can hold one text, which is looked for once.
		const asked = new Map(reports.map((each) => [named(each.closedAt, each.finding), each]));
		for (const { finding, closedAt } of asked.values())
			for (const at of new Set([closedAt, ...revisions])) {
				if (!(await clone.descends(closedAt, at))) continue;
				lines.#after.add(pair(closedAt, at));
				if (await clone.lacks(finding, at)) lines.#gone.add(named(at, finding));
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

// Text as a reader sees its words: letters and digits alone, whatever their case, form or encoding, and one space for
// all between two words. So no comment marker, line break or invisible character put into it makes it other text.
const wordsOf = (text: string) =>
	` ${text
		.normalize("NFKC")
		.replace(/[\p{Cf}\0]/gu, "")
		.toLowerCase()
		.replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
		.trim()}`;

// What git says of one clone within the time and the bytes one read may take. Past either, it says nothing.
class Clone {
	readonly #repoRoot: string;
	readonly #left: () => number;
	#bytes = mostBytes;
	// The words of each file read, by its blob, since most stay as they were from one revision to the next.
	readonly #words = new Map<string, string>();

	constructor(repoRoot: string, left: () => number) {
		this.#repoRoot = repoRoot;
		this.#left = left;
	}

	async #git(args: readonly string[], options: GitOptions = {}): Promise<GitResult | undefined> {
		const deadlineMs = this.#left();
		const result = deadlineMs > 0 ? await git(this.#repoRoot, args, { ...options, deadlineMs }) : undefined;
		return result?.code === 0 ? result : undefined;
	}

	async descends(from: string, to: string): Promise<boolean> {
		const [older, newer] = [from, to].map((key) => Revision.parseKey(key)!.head) as [string, string];
		const args = ["merge-base", "--is-ancestor", older, newer];
		return (await this.#git(args, { env: { GIT_GRAFT_FILE: "/dev/null/none" } })) !== undefined;
	}

	// Whether the text `finding` points at is gone at `revision`: no file the change touches, and not the file reported,
	// holds a line of it. The diff shows a reviewer both sides, so text the change itself deletes is not gone. A line a
	// touched file already had in the base says nothing alone, such as a brace, and only a file with every line of the
	// text counts then. A file the change leaves alone says nothing.
	async lacks(finding: Finding, revision: string): Promise<boolean> {
		const { base, head } = Revision.parseKey(revision)!;
		const { path } = finding.properties;
		const sides = await this.#touched(base, head);
		const own = await TreeEntries.at(this.#repoRoot, head, [path], Math.max(1, this.#left())).then(
			(entries) => ({ entry: entries.get(path) }),
			() => undefined,
		);
		if (sides === undefined || own === undefined) return false;
		// A folder at the path is no file, and the change touches each file in it.
		const now = [...sides.now, ...(own.entry === null || own.entry.mode === "040000" ? [] : [own.entry.oid])];
		if (!(await this.#read(new Set([...sides.was, ...now])))) return false;
		const lines = finding
			.reportedText()
			.split("\n")
			.map(wordsOf)
			.filter((line) => line !== " ");
		const holds = (line: string) => (oid: string) => this.#words.get(oid)!.includes(line);
		return (
			![...sides.was, ...now].some((oid) => lines.every((line) => holds(line)(oid))) &&
			!lines.some((line) => now.some(holds(line)) && !sides.was.some(holds(line)))
		);
	}

	// The blobs on each side of the diff. A submodule's side names a commit, not a file.
	async #touched(base: string, head: string): Promise<{ was: string[]; now: string[] } | undefined> {
		const args = [withoutAttributes(head), "diff-tree", "-r", "-z", "--no-renames", "--no-abbrev", base, head];
		// Each file is two fields: ":<mode> <mode> <blob> <blob> <status>", then its path.
		const files = (await this.#git(args))?.stdout.split("\0").filter((_, index) => index % 2 === 0);
		const side = (mode: 0 | 1) =>
			files!.flatMap((file) => {
				const fields = file.slice(1).split(" ");
				return fields[mode]?.startsWith("1") && fields[mode] !== "160000" ? [fields[mode + 2]!] : [];
			});
		return files && { was: side(0), now: side(1) };
	}

	// Whether every one of `oids` is a file whose words are held now. A file is read as text, one git calls binary too.
	async #read(oids: ReadonlySet<string>): Promise<boolean> {
		const unread = [...oids].filter((oid) => !this.#words.has(oid));
		const input = `${unread.join("\n")}\n`;
		const read = await this.#git(["cat-file", "--batch"], { input, maxBytes: this.#bytes });
		if (read === undefined) return false;
		this.#bytes -= read.stdoutBytes.length;
		let at = 0;
		for (const oid of unread) {
			const end = read.stdoutBytes.indexOf("\n", at);
			const [, type, size] = read.stdoutBytes.toString("utf8", at, end).split(" ");
			// Git says "<oid> missing" of one the clone lacks, and gives a commit its own type.
			if (type !== "blob") return false;
			at = end + 1 + Number(size);
			this.#words.set(oid, wordsOf(read.stdoutBytes.toString("utf8", end + 1, at)));
			at++;
		}
		return true;
	}
}
