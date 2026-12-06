import { gitOutputBytes } from "./git.ts";

/**
 * One entry of a commit's tree: its repository-relative path, git's octal mode, and the object it names. A symlink is
 * mode `120000` with a blob holding its target, and a submodule is mode `160000` with the commit it pins.
 */
export type TreeEntry = { path: string; mode: string; oid: string };

// Enough paths per call that a large change takes few calls, and few enough that no argument list nears the OS limit.
const pathsPerCall = 500;

/** The tree entries a commit holds for some paths, as `git ls-tree` names them, never as the filesystem does. */
export class TreeEntries {
	readonly commit: string;
	readonly #entries: ReadonlyMap<string, TreeEntry>;

	private constructor(commit: string, entries: ReadonlyMap<string, TreeEntry>) {
		this.commit = commit;
		this.#entries = entries;
	}

	/**
	 * The entries `commit` holds at each of `paths`, read with `git ls-tree` in the repository at `repoRoot`. A path the
	 * commit does not hold has no entry. Paths are matched literally, so a `*` in a name matches only itself. Throws
	 * `ChangesetError` `gitFailed` when git fails, such as for a commit the clone lacks.
	 */
	static async at(repoRoot: string, commit: string, paths: readonly string[]): Promise<TreeEntries> {
		const wanted = new Set(paths);
		const entries = new Map<string, TreeEntry>();
		const unique = [...wanted];
		for (let start = 0; start < unique.length; start += pathsPerCall) {
			const output = await gitOutputBytes(repoRoot, [
				"--literal-pathspecs",
				"ls-tree",
				"-z",
				"--full-tree",
				commit,
				"--",
				...unique.slice(start, start + pathsPerCall),
			]);
			for (const row of output.toString("utf8").split("\0")) {
				const tab = row.indexOf("\t");
				if (tab === -1) continue;
				const [mode, , oid] = row.slice(0, tab).split(" ");
				const path = row.slice(tab + 1);
				if (wanted.has(path)) entries.set(path, { path, mode: mode!, oid: oid! });
			}
		}
		return new TreeEntries(commit, entries);
	}

	/** The entry at `path`, or `null` when the commit holds none there. */
	get(path: string): TreeEntry | null {
		return this.#entries.get(path) ?? null;
	}
}
