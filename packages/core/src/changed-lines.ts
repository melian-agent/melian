import { diffFlags } from "./changeset.ts";
import { git } from "./git.ts";
import type { LineSpan } from "./line-map.ts";

/** Which commits {@link ChangedLines} compares. */
export interface ChangedLinesSides {
	/** The older commit. */
	readonly from: string;
	/** The newer commit. */
	readonly to: string;
	/** The commit whose `.gitattributes` git reads, as every Melian diff reads its base's: git refuses some it could hold. */
	readonly attributesFrom: string;
	/** How long each git command may run, past which nothing is known. */
	readonly deadlineMs?: number;
	/** The most bytes of diff to read, past which nothing is known. */
	readonly maxBytes?: number;
}

// One colour for each kind of line git tells apart, set on the command so no setting of the reader's changes it.
const colors = {
	...{ new: "green", newMoved: "cyan", old: "red", oldMoved: "magenta" },
	...{ meta: "normal", frag: "normal", func: "normal", context: "normal" },
} as const;
const codes = { new: "\u001b[32m", old: "\u001b[31m" } as const;
const hunkHeader = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

// The lines a file gained, by their numbers in the newer commit, and lost, by theirs in the older one.
type Change = { readonly gained: readonly number[]; readonly lost: readonly number[] };

/**
 * Which lines one commit gained and lost since another, as git's moved-line detection says over the whole diff: a line
 * that left one place and came to another, whitespace aside, moved, and was neither gained nor lost. It compares two
 * trees, so a rebase between them changes nothing. A line copied from a file that still holds it is gained, since git
 * calls no copied line moved. Every file is read as text, or a line could hide in one a NUL byte or an attribute makes
 * binary, and pass as deleted.
 */
export class ChangedLines {
	readonly #files: ReadonlyMap<string, Change>;

	private constructor(files: ReadonlyMap<string, Change>) {
		this.#files = files;
	}

	/**
	 * Compares the two commits in `repoRoot`, or gives `undefined` when git cannot, as when the clone lacks one, or when their diff
	 * is past `maxBytes` or git runs past `deadlineMs`. Throws
	 * `ChangesetError` `gitUnavailable` when git cannot be started.
	 */
	static async between(
		repoRoot: string,
		{ from, to, attributesFrom, deadlineMs, maxBytes = 64 * 1024 * 1024 }: ChangedLinesSides,
	): Promise<ChangedLines | undefined> {
		const diff = (...format: string[]) =>
			git(
				repoRoot,
				[
					...Object.entries(colors).flatMap(([kind, color]) => ["-c", `color.diff.${kind}=${color}`]),
					`--attr-source=${attributesFrom}`,
					"diff",
					...diffFlags,
					// After the pinned --find-renames, so a renamed file's lines are read as moved, not as unchanged.
					"--no-renames",
					...format,
					"--end-of-options",
					from,
					to,
				],
				{ maxBytes, ...(deadlineMs === undefined ? {} : { deadlineMs }) },
			);
		const [names, patch] = await Promise.all([
			diff("--name-status", "-z"),
			diff(
				"--text",
				"--unified=0",
				"--color=always",
				"--ws-error-highlight=none",
				"--color-moved=plain",
				"--color-moved-ws=ignore-all-space",
			),
		]);
		if ([names, patch].some(({ code, truncated, timedOut }) => code !== 0 || truncated || timedOut)) return undefined;
		const fields = names.stdout.split("\0");
		// Git prints a changed type, such as a file made a link, as a deletion and an addition, in two parts.
		const paths = fields.flatMap((path, index) =>
			index % 2 === 0 ? [] : fields[index - 1] === "T" ? [path, path] : [path],
		);
		const files = parse(patch.stdout.split("\n"));
		// The two list the same files in one order, so a path needs no unquoting. A git that lists them otherwise says nothing.
		if (paths.length !== files.length) return undefined;
		const changes = new Map<string, Change>();
		for (const [index, { gained, lost }] of files.entries()) {
			const other = changes.get(paths[index]!);
			changes.set(paths[index]!, {
				gained: [...(other?.gained ?? []), ...gained],
				lost: [...(other?.lost ?? []), ...lost],
			});
		}
		return new ChangedLines(changes);
	}

	/** The lines of `span` in `path`, at the newer commit, that came from nowhere in the older one. */
	gained(path: string, span: LineSpan): number[] {
		return within(this.#files.get(path)?.gained, span);
	}

	/** The lines of `span` in `path`, at the older commit, that went nowhere in the newer one. */
	lost(path: string, span: LineSpan): number[] {
		return within(this.#files.get(path)?.lost, span);
	}
}

const within = (lines: readonly number[] = [], { startLine, endLine }: LineSpan) =>
	lines.filter((line) => startLine <= line && line <= endLine);

// Each file's changes, in order. A hunk's header counts the lines of its body, so no text in one is read as a header.
function parse(lines: readonly string[]): Change[] {
	const files: { gained: number[]; lost: number[] }[] = [];
	for (let at = 0; at < lines.length; at++) {
		const header = hunkHeader.exec(lines[at]!);
		if (header === null) {
			if (lines[at]!.startsWith("diff --git ")) files.push({ gained: [], lost: [] });
			continue;
		}
		const [oldStart, olds, newStart, news] = header.slice(1).map((count) => Number(count ?? 1)) as [
			...[number, number],
			...[number, number],
		];
		const file = files.at(-1)!;
		for (let line = 0; line < olds + news; ) {
			const body = lines[++at]!;
			// Git's note that a side has no newline at its end is no line of either.
			if (body.startsWith("\\")) continue;
			// A hunk with no context holds every line taken away before any added.
			if (line < olds) {
				if (body.startsWith(codes.old)) file.lost.push(oldStart + line);
			} else if (body.startsWith(codes.new)) file.gained.push(newStart + line - olds);
			line++;
		}
	}
	return files;
}
