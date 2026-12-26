import { ChangesetError } from "./errors.ts";
import { gitOutputBytes } from "./git.ts";

/**
 * One entry of a commit's tree: its repository-relative path, git's octal mode, and the object it names. A symlink is
 * mode `120000` with a blob holding its target, and a submodule is mode `160000` with the commit it pins.
 */
export type TreeEntry = { path: string; mode: string; oid: string };

// Enough paths per call that a large change takes few calls, and few enough that no argument list nears the OS limit,
// which counts bytes: 2 MiB on Linux and 1 MiB on macOS, the environment included. A path's author sets its length.
const pathsPerCall = 500;
const bytesPerCall = 128 * 1024;

// The paths in order, cut into runs that each fit one call; a path longer than a call's bytes goes alone.
function batches(paths: readonly string[]): string[][] {
	const runs: string[][] = [];
	let bytes = 0;
	for (const path of paths) {
		const size = Buffer.byteLength(path) + 1;
		const run = runs.at(-1);
		if (run === undefined || run.length === pathsPerCall || bytes + size > bytesPerCall) {
			runs.push([path]);
			bytes = size;
		} else {
			run.push(path);
			bytes += size;
		}
	}
	return runs;
}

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
	 * `ChangesetError` `gitFailed` when git fails, such as for a commit the clone lacks, or cannot be started, such as
	 * for a path too long for a command line, or when the read runs past `deadlineMs`.
	 */
	static async at(
		repoRoot: string,
		commit: string,
		paths: readonly string[],
		deadlineMs?: number,
	): Promise<TreeEntries> {
		const wanted = new Set(paths);
		const end = deadlineMs === undefined ? undefined : performance.now() + deadlineMs;
		const entries = new Map<string, TreeEntry>();
		for (const run of batches([...wanted])) {
			// Git walks into a directory to reach a path inside it and, without `-t`, then prints no entry for the directory.
			const args = ["--literal-pathspecs", "ls-tree", "-z", "-t", "--full-tree", commit, "--", ...run];
			// The deadline is the whole read's, so each batch has what the ones before it left. A millisecond ends git at once.
			const options = end === undefined ? {} : { deadlineMs: Math.max(1, end - performance.now()) };
			// Node throws a spawn failure such as E2BIG from `spawn` itself, so it reaches here as a plain error.
			const output = await gitOutputBytes(repoRoot, args, options).catch((cause: unknown) => {
				if (cause instanceof ChangesetError) throw cause;
				throw new ChangesetError("gitFailed", "git ls-tree could not be started", { cause });
			});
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
