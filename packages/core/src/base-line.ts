import type { Changeset } from "./changeset.ts";
import { gitQuoted, paths as pathsOf, splitNul } from "./diff.ts";
import { ChangesetError } from "./errors.ts";
import { git, gitFailure, withoutAttributes } from "./git.ts";

const regular = ["100644", "100755"];

/**
 * The base branch's own commits, by first parent, from the one an earlier branch left it at to the one that merged that
 * branch, for a change whose merge base is a commit of that earlier branch and never was the base branch's own.
 */
export class BaseLine {
	/** The commit the range's named base was at, which a head that merges it has as its merge base. */
	readonly tip: string;
	/** Oldest first. */
	readonly commits: readonly string[];
	readonly #repoRoot: string;
	readonly #mergeBase: string;

	private constructor(repoRoot: string, mergeBase: string, tip: string, commits: readonly string[]) {
		this.#repoRoot = repoRoot;
		this.#mergeBase = mergeBase;
		this.tip = tip;
		this.commits = commits;
	}

	/**
	 * Reads the line for `changeset`, or gives `undefined` where its base is one of the base branch's own commits, as the
	 * base of a two-dot range is. Throws `ChangesetError` `baseMoved` when a stored changeset's base branch no longer holds the
	 * merge base, `shallowHistory` when the base is not on the part of the line a
	 * shallow clone holds, since what is missing could say otherwise, and `gitFailed` or `gitUnavailable` when git fails.
	 */
	static async behind(changeset: Changeset): Promise<BaseLine | undefined> {
		const { repoRoot, revision, spec } = changeset;
		const { base } = revision;
		if (spec.mode === "twoDot") return undefined;
		const tip = await changeset.namedBase();
		if (base === tip) return undefined;
		const read = async (...args: string[]) => {
			// A grafts file would give a commit other parents than the ones it names; no file can sit under /dev/null.
			const result = await git(repoRoot, args, { env: { GIT_GRAFT_FILE: "/dev/null/none" } });
			if (result.code !== 0) throw gitFailure(args, result);
			return result.stdout.split("\n").filter(Boolean);
		};
		// Each commit of the line the merge base does not contain, newest first, with its parents.
		const newer = (await read("rev-list", "--first-parent", "--parents", tip, `^${base}`)).map((line) =>
			line.split(" "),
		);
		const left = newer.at(-1)?.[1];
		if (left === base) return undefined;
		if ((await read("rev-parse", "--is-shallow-repository"))[0] !== "false")
			throw new ChangesetError(
				"shallowHistory",
				"this clone holds too little history to tell whether the base branch ever was at the commit this change starts from; run git fetch --unshallow, then review again",
			);
		const after = new Set(await read("rev-list", "--ancestry-path", tip, `^${base}`));
		const line = newer.map(([commit]) => commit!).reverse();
		const merged = line.findIndex((commit) => after.has(commit));
		if (merged === -1)
			throw new ChangesetError(
				"baseMoved",
				`the base branch no longer holds ${base.slice(0, 12)}, the commit this change was compared with; resolve the range again`,
			);
		return new BaseLine(repoRoot, base, tip, [...(left === undefined ? [] : [left]), ...line.slice(0, merged + 1)]);
	}

	/**
	 * The files `judges` picks that the merge base holds as no one commit of the line did, all of them together, by their
	 * difference from the line's newest commit; empty when one commit held every one so. A name that is not UTF-8 counts
	 * without asking, since `judges` cannot be given it, and is quoted as git quotes it. A file's executable bit is not
	 * compared.
	 */
	async neverHeld(judges: (path: string) => boolean | Promise<boolean>): Promise<string[]> {
		let differing: string[] = [];
		for (const commit of this.commits) {
			differing = [];
			// One at a time, since a judge may start git and a commit can differ in thousands of files.
			for (const { path, percentEncoded } of await this.#changed(commit)) {
				if (percentEncoded) differing.push(gitQuoted(path, true));
				else if (await judges(path)) differing.push(path);
			}
			if (differing.length === 0) return [];
		}
		return differing;
	}

	async #changed(commit: string): Promise<ReturnType<typeof pathsOf>[]> {
		const args = [
			withoutAttributes(commit),
			"diff-tree",
			"-r",
			"-z",
			"--raw",
			"--no-abbrev",
			"--no-renames",
			"--ignore-submodules=none",
			"--end-of-options",
			this.#mergeBase,
			commit,
		];
		const result = await git(this.#repoRoot, args);
		if (result.code !== 0) throw gitFailure(args, result);
		const fields = splitNul(result.stdoutBytes);
		const paths: ReturnType<typeof pathsOf>[] = [];
		for (let index = 0; index + 1 < fields.length; index += 2) {
			const header = fields[index]!.toString("latin1").slice(1);
			const [before, after, from, to] = header.split(" ") as [string, string, string, string];
			if (from !== to || !(regular.includes(before) && regular.includes(after)))
				paths.push(pathsOf([fields[index + 1]!]));
		}
		return paths;
	}
}
