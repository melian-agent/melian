// One changed file's diff as `read_diff` delivered it: the file's key, its 1-based place in the revision's file list; its
// head path, or a deletion's base path, for display; the number of rows in its diff; and the runs of rows delivered whole,
// merged. A row cut for its length is cut in every call, so it never enters a run and its file is never read whole. Two
// files can share a path, so the path is no key, and an entry written before the number was stored counts as not read.
export type StoredDiffRead = { file?: number; path: string; rows: number; covered: [number, number][] };

/** What a lens has read of each changed file's diff through `read_diff`, over the record its `melian.lens` document holds. */
export class DiffReads {
	private readonly stored: StoredDiffRead[];

	private constructor(stored: StoredDiffRead[]) {
		this.stored = stored;
	}

	/** Reads, and adds to, `stored` in place, so a tool's commit records into the document it holds. */
	static of(stored: StoredDiffRead[]): DiffReads {
		return new DiffReads(stored);
	}

	/**
	 * Records that rows `first` to `last` of the diff of `rows` rows of the file at place `file` in the revision's file
	 * list, shown as `path`, were delivered whole, none when `last` is below `first`.
	 */
	add(file: number, path: string, rows: number, first: number, last: number): void {
		const index = this.stored.findIndex((each) => each.file === file);
		const stored = this.stored[index];
		const entry: StoredDiffRead =
			stored === undefined
				? { file, path, rows, covered: [] }
				: { ...stored, covered: stored.covered.map(([start, end]) => [start, end]) };
		const merged: [number, number][] = [];
		const delivered: [number, number][] = last < first ? [] : [[first, last]];
		for (const [start, end] of [...entry.covered, ...delivered].sort((a, b) => a[0] - b[0])) {
			const previous = merged.at(-1);
			if (previous !== undefined && start <= previous[1] + 1) previous[1] = Math.max(previous[1], end);
			else merged.push([start, end]);
		}
		entry.covered = merged;
		// A document holds a copy of what is stored in it, so the entry is written back whole.
		if (index === -1) this.stored.push(entry);
		else this.stored[index] = entry;
	}

	/**
	 * The paths of `files`, the revision's file list, whose every file's diff was read whole: every row from the first to
	 * the last delivered, in any order and over any number of calls. A file read only in part was not read, and a path two
	 * files share is read only once both are.
	 */
	whole(files: readonly { path: string }[]): { path: string }[] {
		const read = this.stored.filter(
			({ file, rows, covered }) =>
				file !== undefined && covered.length === 1 && covered[0]![0] === 1 && covered[0]![1] === rows,
		);
		const numbers = new Set(read.map(({ file }) => file));
		const paths = new Set(
			read
				.flatMap(({ file }) => files[file! - 1]?.path ?? [])
				.filter((path) => files.every((each, index) => each.path !== path || numbers.has(index + 1))),
		);
		return [...paths].map((path) => ({ path }));
	}
}
