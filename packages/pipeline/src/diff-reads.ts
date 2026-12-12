// One changed file's diff as `read_diff` delivered it: the file's key, its head path or a deletion's base path, the
// number of rows in its diff, and the runs of rows delivered whole, merged. A row cut for its length is cut in every call,
// so it never enters a run and its file is never read whole.
export type StoredDiffRead = { path: string; rows: number; covered: [number, number][] };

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

	/** Records that rows `first` to `last` of the diff of the file keyed `path` of `rows` rows were delivered whole, none when `last` is below `first`. */
	add(path: string, rows: number, first: number, last: number): void {
		const index = this.stored.findIndex((each) => each.path === path);
		const stored = this.stored[index];
		const entry: StoredDiffRead =
			stored === undefined
				? { path, rows, covered: [] }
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

	/** The files `read_diff` delivered any row of, whole or cut. */
	shown(): string[] {
		return this.stored.map(({ path }) => path);
	}

	/**
	 * The files whose diff was read whole: every row from the first to the last delivered, in any order and over any
	 * number of calls. A file read only in part was not read.
	 */
	whole(): { path: string }[] {
		return this.stored
			.filter(({ rows, covered }) => covered.length === 1 && covered[0]![0] === 1 && covered[0]![1] === rows)
			.map(({ path }) => ({ path }));
	}
}
