// One changed file's diff as `read_diff` delivered it: the file's key, its head path or a deletion's base path, the
// number of rows in its diff, and the runs of rows delivered whole, merged. A row cut for its length is cut in every call,
// so it never enters a run and its file is never read whole.
// `since` marks the rows of the lines new since the lens last read the file, which are another diff than its whole one.
export type StoredDiffRead = { path: string; rows: number; covered: [number, number][]; since?: true };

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
	 * Records that rows `first` to `last` of the diff of the file keyed `path` of `rows` rows were delivered whole, none when
	 * `last` is below `first`. With `since`, the diff is of its new lines alone.
	 */
	add(path: string, rows: number, first: number, last: number, since = false): void {
		const index = this.stored.findIndex((each) => each.path === path && (each.since ?? false) === since);
		const stored = this.stored[index];
		const entry: StoredDiffRead =
			stored === undefined
				? { path, rows, covered: [], ...(since ? { since: true as const } : {}) }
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
		return [...new Set(this.stored.map(({ path }) => path))];
	}

	/**
	 * The files whose diff was read whole: every row from the first to the last delivered, in any order and over any
	 * number of calls. A file read only in part was not read.
	 */
	whole(): { path: string }[] {
		return this.#delivered(false);
	}

	// The files whose every new line was read, by the diff `since` marks.
	news(): { path: string }[] {
		return this.#delivered(true);
	}

	// The files `read_diff` delivered as their new lines, all or some, and never as their whole diff.
	stepped(): string[] {
		const whole = new Set(this.whole().map(({ path }) => path));
		return this.stored.filter(({ path, since }) => since === true && !whole.has(path)).map(({ path }) => path);
	}

	#delivered(since: boolean): { path: string }[] {
		return this.stored
			.filter((each) => (each.since ?? false) === since)
			.filter(({ rows, covered }) => covered.length === 1 && covered[0]![0] === 1 && covered[0]![1] === rows)
			.map(({ path }) => ({ path }));
	}
}
