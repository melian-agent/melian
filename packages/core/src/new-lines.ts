import { diffFlags } from "./changeset.ts";
import { ChangesetError } from "./errors.ts";
import { git } from "./git.ts";
import type { LineSpan } from "./line-map.ts";

/** Which commits {@link NewLines} compares. */
export interface NewLinesSides {
	/** The older commit. */
	readonly from: string;
	/** The newer commit. */
	readonly to: string;
	/** The commit whose `.gitattributes` decide the diff, as every Melian diff reads its base's. */
	readonly attributesFrom: string;
}

// One color for each kind of line git tells apart, set on the command so no setting of the reader's changes it.
const colors = { new: "green", newMoved: "cyan", old: "red", oldMoved: "magenta" } as const;
const codes = { new: "\u001b[32m", old: "\u001b[31m" } as const;
const color = /^(?:\u001b\[[\d;]*m)+/;
const hunkHeader = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;
// The most bytes of one diff read. Past it nothing is known to be new.
const diffLimit = 64 * 1024 * 1024;

type Change = { readonly added: ReadonlySet<number>; readonly deletedAfter: ReadonlySet<number> };

/**
 * Which lines of one commit are new since another, as git's moved-line detection says over the whole diff: a line that
 * also went from somewhere else, whitespace aside, moved, and is not new. It compares two trees, so a rebase between them
 * changes nothing. A line copied from a file that still holds it is new, since git calls no copied line moved. Nothing is
 * new in a file git cannot diff as text, or when git fails.
 */
export class NewLines {
	readonly #files: ReadonlyMap<string, Change>;

	private constructor(files: ReadonlyMap<string, Change>) {
		this.#files = files;
	}

	/** Compares the two commits in `repoRoot`. Throws `ChangesetError` `gitUnavailable` when git cannot be started. */
	static async between(repoRoot: string, sides: NewLinesSides): Promise<NewLines> {
		return new NewLines(
			await NewLines.#read(repoRoot, sides).catch((error: unknown) => {
				if (error instanceof ChangesetError && error.code === "gitUnavailable") throw error;
				return new Map();
			}),
		);
	}

	static async #read(
		repoRoot: string,
		{ from, to, attributesFrom }: NewLinesSides,
	): Promise<ReadonlyMap<string, Change>> {
		if ([from, to, attributesFrom].some((ref) => ref.startsWith("-"))) return new Map();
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
					from,
					to,
				],
				{ maxBytes: diffLimit },
			);
		const [names, patch] = await Promise.all([
			diff("--name-status", "-z"),
			diff(
				"--unified=0",
				"--color=always",
				"--ws-error-highlight=none",
				"--color-moved=plain",
				"--color-moved-ws=ignore-all-space",
			),
		]);
		if (names.code !== 0 || patch.code !== 0) return new Map();
		const fields = names.stdout.split("\0").slice(0, -1);
		// Git prints a changed type, such as a file made a link, as a deletion and an addition, in two parts.
		const paths = fields.flatMap((path, index) =>
			index % 2 === 0 ? [] : fields[index - 1] === "T" ? [path, path] : [path],
		);
		const files = parse(patch.stdout.split("\n"));
		// The two list the same files in one order, so a path needs no unquoting.
		return paths.length === files.length ? new Map(files.map((file, index) => [paths[index]!, file])) : new Map();
	}

	/** Whether `path` at the newer commit holds a new line in `span`, or lost one, not moved elsewhere, between two of its own. */
	in(path: string, { startLine, endLine }: LineSpan): boolean {
		const change = this.#files.get(path);
		if (change === undefined) return false;
		return (
			[...change.added].some((line) => startLine <= line && line <= endLine) ||
			[...change.deletedAfter].some((line) => startLine <= line && line < endLine)
		);
	}
}

// Each file's changes, in order. A hunk's header counts the lines of its body, so no text in one is read as a header.
function parse(lines: readonly string[]): Change[] {
	const files: { added: Set<number>; deletedAfter: Set<number> }[] = [];
	for (let at = 0; at < lines.length; at++) {
		const header = hunkHeader.exec(lines[at]!.replace(color, ""));
		if (header === null) {
			if (lines[at]!.replace(color, "").startsWith("diff --git "))
				files.push({ added: new Set(), deletedAfter: new Set() });
			continue;
		}
		const [olds, start, news] = [Number(header[1] ?? 1), Number(header[2]), Number(header[3] ?? 1)];
		const file = files.at(-1)!;
		let [left, line] = [olds + news, start];
		while (left > 0) {
			const body = lines[++at]!;
			// Git's note that a side has no newline at its end is no line of either.
			if (body.replace(color, "").startsWith("\\")) continue;
			left--;
			if (left >= news) {
				// The header of a deletion names the line before it, and of any other change its first new line.
				if (body.startsWith(codes.old)) file.deletedAfter.add(news === 0 ? start : start - 1);
			} else {
				if (body.startsWith(codes.new)) file.added.add(line);
				line++;
			}
		}
	}
	return files;
}
