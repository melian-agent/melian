// One changed file's diff as `read_diff` delivered it: the file's head path and, for a rename, its base path, the number
// of rows in its diff, the runs of rows delivered whole, merged, and whether a row was cut for its length, which no
// later call can deliver whole.
export type StoredDiffRead = { path: string; oldPath?: string; rows: number; covered: [number, number][]; cut?: true };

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

	/** Records that rows `first` to `last` of `file`'s diff of `rows` rows were delivered whole, none when `last` is below `first`, and whether a row was cut. */
	add(file: { path: string; oldPath?: string }, rows: number, first: number, last: number, cut: boolean): void {
		const index = this.stored.findIndex((each) => each.path === file.path);
		const stored = this.stored[index];
		const entry: StoredDiffRead =
			stored === undefined
				? { path: file.path, ...(file.oldPath === undefined ? {} : { oldPath: file.oldPath }), rows, covered: [] }
				: { ...stored, covered: stored.covered.map(([start, end]) => [start, end]) };
		if (cut) entry.cut = true;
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
	 * The files whose diff was read whole: every row from the first to the last delivered, in any order and over any
	 * number of calls, with none cut. A file read only in part was not read.
	 */
	whole(): { path: string; oldPath?: string }[] {
		return this.stored
			.filter(
				({ rows, covered, cut }) =>
					cut !== true && covered.length === 1 && covered[0]![0] === 1 && covered[0]![1] === rows,
			)
			.map(({ path, oldPath }) => ({ path, ...(oldPath === undefined ? {} : { oldPath }) }));
	}
}
