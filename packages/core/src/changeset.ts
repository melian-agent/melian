import { createHash } from "node:crypto";
import { stat } from "node:fs/promises";
import type { ChangeOverlap, CodeLocation, EvidenceSite } from "./cause.ts";
import { type ChangedFile, gitQuoted, joinDiff, parseNumstatBinary, parsePatchHunks, parseRaw } from "./diff.ts";
import { ChangesetError, FindingError } from "./errors.ts";
import {
	type Cause,
	canonicalPath,
	type EvidenceRevision,
	type Finding,
	type FindingTrigger,
	type LocationCause,
} from "./findings.ts";
import { git, gitFailure, gitOutput, gitOutputBytes, isNotARepository, requireGitVersion } from "./git.ts";
import { isPolicyFile, maxPathBytes, pathBytes } from "./paths.ts";
import { visibleText } from "./render.ts";

/**
 * How a range picks its base.
 *
 * - `twoDot`, written `a..b`: the base is `a` itself. The diff includes the reverse of anything `a` gained since `b`
 *   branched from it.
 * - `threeDot`, written `a...b`: the base is the merge base of `a` and `b`. The diff holds only what `b` added, which is
 *   what a pull request shows. This is the default.
 */
export type RangeMode = "twoDot" | "threeDot";

/** A parsed range, with each side as the user wrote it. */
export interface RangeSpec {
	readonly base: string;
	readonly head: string;
	readonly mode: RangeMode;
}

/** Options for {@link Changeset.resolve}. */
export interface ResolveRangeOptions {
	/** Throw `dirtyWorktree` when the working tree has uncommitted or untracked changes. */
	readonly requireClean?: boolean;
}

/**
 * Parses a range as the CLI accepts it.
 *
 * `a..b` and `a...b` keep git's meaning, and an empty side means `HEAD`. A single ref `a` means `a...HEAD`, the pull
 * request view of the current branch against `a`.
 */
export function parseRangeSpec(spec: string): RangeSpec {
	const threeDot = spec.indexOf("...");
	const twoDot = spec.indexOf("..");
	const [base, head, mode]: [string, string, RangeMode] =
		threeDot !== -1
			? [spec.slice(0, threeDot), spec.slice(threeDot + 3), "threeDot"]
			: twoDot !== -1
				? [spec.slice(0, twoDot), spec.slice(twoDot + 2), "twoDot"]
				: [spec, "HEAD", "threeDot"];
	if (spec === "" || (base === "" && head === "")) {
		throw new ChangesetError("invalidRange", `"${spec}" names no ref; write base..head, base...head, or base`, {
			ref: spec,
		});
	}
	return checkRange({ base: base || "HEAD", head: head || "HEAD", mode });
}

// Refuses anything git could read as an option or a second range before it reaches a git argument list.
function checkRange(spec: RangeSpec): RangeSpec {
	for (const side of [spec.base, spec.head]) {
		// `^ref` is a negation: rev-parse answers `^<sha>`, which is not a commit.
		if (side === "" || side.includes("..") || side.startsWith("-") || side.startsWith("^") || /\s/.test(side)) {
			throw new ChangesetError("invalidRange", `"${side}" is not a ref`, { ref: side });
		}
	}
	return spec;
}

async function repositoryRoot(path: string): Promise<string> {
	const notARepository = new ChangesetError("notARepository", `${path} is not inside a git working tree`);
	const info = await stat(path).catch(() => undefined);
	if (!info?.isDirectory()) throw notARepository;
	const args = ["rev-parse", "--show-toplevel"];
	const result = await git(path, args);
	// Only git's own words mean no repository. Dubious ownership or a broken config also fail here, and need saying.
	if (result.code !== 0) throw isNotARepository(result.stderr) ? notARepository : gitFailure(args, result);
	return result.stdout.trim();
}

// --quiet silences an unknown ref, so anything on stderr is a different failure.
async function commitOf(repoRoot: string, ref: string): Promise<string> {
	const args = ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`];
	const result = await git(repoRoot, args);
	if (result.code !== 0 && result.stderr.trim() === "") {
		throw new ChangesetError("unknownRef", `${ref} does not name a commit`, { ref });
	}
	if (result.code !== 0) throw gitFailure(args, result);
	return result.stdout.trim();
}

// One side of a range: the commit it is at, and the name that stands for it in a changeset's ID. That is the full name,
// such as refs/heads/main, so `main` and `heads/main` give one identity, and the commit for a hash or an expression like
// HEAD~2, which has no full name. The commit is read from the full name, so it is the ref that was checked.
async function sideOf(repoRoot: string, ref: string): Promise<{ readonly name: string; readonly commit: string }> {
	// A configuration can turn git's warning off, and a locale can translate it.
	const args = ["-c", "core.warnAmbiguousRefs=true", "rev-parse", "--symbolic-full-name", ref];
	const result = await git(repoRoot, args, { env: { LC_ALL: "C" } });
	// git warns when several refs share a name, and reads a tag before a branch, so whoever pushes a tag named main would
	// pick what `main` means here.
	if (/refname '.*' is ambiguous/.test(result.stderr))
		throw new ChangesetError(
			"ambiguousRef",
			`${ref} names more than one ref; write one in full, such as refs/heads/<branch> or refs/remotes/<remote>/<branch>`,
			{ ref },
		);
	const full = result.stdout.trim();
	if (result.code !== 0 || !full.startsWith("refs/")) {
		const commit = await commitOf(repoRoot, ref);
		return { name: commit, commit };
	}
	return { name: full, commit: await commitOf(repoRoot, full) };
}

async function mergeBase(repoRoot: string, spec: RangeSpec, base: string, head: string): Promise<string> {
	const args = ["merge-base", base, head];
	// A grafts file would give a commit other parents than the ones it names; no file can sit under /dev/null.
	const result = await git(repoRoot, args, { env: { GIT_GRAFT_FILE: "/dev/null/none" } });
	// git exits 1 without a word when the sides share no history, and 128 with a message for anything else.
	if (result.code === 1 && result.stderr.trim() === "") {
		throw new ChangesetError("noMergeBase", `${spec.base} and ${spec.head} share no history`, {
			ref: `${spec.base}...${spec.head}`,
		});
	}
	if (result.code !== 0) throw gitFailure(args, result);
	return result.stdout.trim();
}

async function dirtyPaths(repoRoot: string): Promise<string[]> {
	const output = await gitOutput(repoRoot, [
		"status",
		"--porcelain=v1",
		"-z",
		"--untracked-files=normal",
		"--ignore-submodules=none",
	]);
	const paths: string[] = [];
	const fields = output.split("\0");
	for (let i = 0; i < fields.length && fields[i] !== ""; i++) {
		paths.push(fields[i]!.slice(3));
		// A rename or copy, in the index or the working tree, is followed by its source path in a field of its own.
		if (/^(?:[RC].|.[RC])/.test(fields[i]!)) i++;
	}
	return paths;
}

/**
 * The flags of every diff Melian reads, pinned so that hunks and rename pairs do not depend on a user's diff
 * configuration. A change to the rename settings changes what a file's tree entries pair, so it moves the pipeline's
 * coverage version.
 */
export const diffFlags = [
	"--no-color",
	"--no-ext-diff",
	"--no-textconv",
	"--no-relative",
	"--find-renames",
	// git's default; a lower diff.renameLimit turns an edited rename into a deletion and an addition.
	"-l1000",
	"--diff-algorithm=myers",
	"--indent-heuristic",
	"--inter-hunk-context=0",
	"--submodule=short",
	// Overrides diff.ignoreSubmodules and the ignore setting in .gitmodules, which a head commit controls.
	"--ignore-submodules=none",
	// Cancels diff.orderFile, so files come in git's path order.
	"-O/dev/null",
];

export async function diff(repoRoot: string, base: string, head: string): Promise<ChangedFile[]> {
	// diff.renames=copies would report copies, whose hunks are against the copy's source.
	// The working tree's .gitattributes belong to whatever is checked out, often the head; `*.ts -diff` there would
	// turn the head's own changes into a binary file with no hunks.
	const args = (format: string[]) => [
		`--attr-source=${base}`,
		"-c",
		"diff.renames=true",
		"diff",
		...diffFlags,
		...format,
		base,
		head,
		"--",
	];
	// Paths come from the raw view as bytes; the other two views only need counting.
	const [raw, numstat, patch] = await Promise.all([
		gitOutputBytes(repoRoot, args(["--raw", "-z", "--no-abbrev"])),
		gitOutput(repoRoot, args(["--numstat", "-z"])),
		gitOutput(repoRoot, args(["--unified=0"])),
	]);
	return joinDiff(parseRaw(raw), parseNumstatBinary(numstat), parsePatchHunks(patch));
}

const commitShape = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const moveStatus = /^(?:[ADMT]|[MR]\d{3})$/;

/**
 * Where each path that moved between commits `from` and `to` sits at `to`, by git's rename and copy detection with
 * rewrites broken (`-B -M -C`), so a file renamed away while another takes its path is followed by content. These flags are this
 * lookup's alone, never {@link diffFlags}, which key coverage. Git reads attributes from the commit `attributes`, which
 * the caller trusts, as {@link diff} reads them from its base. `undefined` when git cannot answer: a commit missing
 * from the clone, a failure, `deadlineMs` passed, a note on standard error such as a skipped rename search, or output
 * this does not read. A copy is output this does not read: git prints one where a changed or deleted file's text also
 * went to a new file, and a copy names no single place the file went.
 */
export async function movedPaths(
	repoRoot: string,
	attributes: string,
	from: string,
	to: string,
	deadlineMs = 30_000,
): Promise<Map<string, string> | undefined> {
	if (![attributes, from, to].every((side) => commitShape.test(side))) return undefined;
	// A head's .gitattributes, checked out or committed, could mark files binary and so change what git calls a rename.
	const args = [
		`--attr-source=${attributes}`,
		"-c",
		"diff.renames=true",
		"diff",
		"--no-color",
		"--no-ext-diff",
		"--no-relative",
		"--ignore-submodules=none",
		"-B",
		"--find-renames",
		// Copies only to refuse them: content copied away while its old path changes or goes has no single destination.
		// It also sets the rename threshold, git's 50%, over any score --find-renames gives.
		"--find-copies",
		"-l1000",
		// Cancels diff.orderFile, which a missing file turns into a failure.
		"-O/dev/null",
		"--name-status",
		"-z",
		from,
		to,
		"--",
	];
	const result = await git(repoRoot, args, { deadlineMs }).catch(() => undefined);
	// Git warns, and still exits 0, when it skips its rename search past -l, so any note there leaves the answer in doubt.
	if (result === undefined || result.code !== 0 || result.timedOut || result.stderr !== "") return undefined;
	// A path may begin with U+FEFF, which a decoder that strips a byte-order mark would drop.
	const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
	const fields: string[] = [];
	try {
		for (let start = 0; start < result.stdoutBytes.length; ) {
			const end = result.stdoutBytes.indexOf(0, start);
			if (end === -1) return undefined;
			fields.push(decoder.decode(result.stdoutBytes.subarray(start, end)));
			start = end + 1;
		}
	} catch {
		return undefined;
	}
	const moved = new Map<string, string>();
	for (let index = 0; index < fields.length; ) {
		const status = fields[index]!;
		if (!moveStatus.test(status)) return undefined;
		const width = status.startsWith("R") ? 3 : 2;
		if (index + width > fields.length) return undefined;
		if (width === 3) moved.set(fields[index + 1]!, fields[index + 2]!);
		index += width;
	}
	return moved;
}

const idDigits = 16;
const idShape = new RegExp(`^(?:pull|range)-[0-9a-f]{${idDigits}}$`);

/**
 * Whether `text` has the shape of an ID that {@link pullRequestChangesetId} or {@link Changeset.resolve} returns: `pull-`
 * or `range-` and sixteen lowercase hex digits, nothing before or after. A store file's name, or a round ID, is such an
 * ID plus a suffix its caller strips first.
 */
export function isChangesetId(text: string): boolean {
	return idShape.test(text);
}

/**
 * The changeset ID of a pull request reviewed as one: a hash of the kind, the provider, the repository, and the number,
 * so every push to the pull request is a new revision of one changeset. A range hashes its kind too, so a range that
 * names the refs a host fetched for a pull request never shares the pull request's ID, and so never its storage.
 */
export function pullRequestChangesetId(
	provider: string,
	repository: { readonly owner: string; readonly name: string },
	number: number,
): string {
	const identity = ["pull-request", provider, repository.owner.toLowerCase(), repository.name.toLowerCase(), number];
	return `pull-${createHash("sha256").update(identity.join("\0")).digest("hex").slice(0, idDigits)}`;
}

function onlyMoved(file: ChangedFile): boolean {
	return file.status === "renamed" && file.hunks.length === 0;
}

function overlaps(start: number, end: number, from: number, count: number): boolean {
	return count > 0 && start < from + count && end >= from;
}

/** What a round of review covers of a revision. The one scope today is the whole diff. */
export type RevisionScope = "diff";

/** The two commits a revision runs between, as a stored record names them. */
export interface RevisionSides {
	readonly base: string;
	readonly head: string;
}

/** A revision key read back by {@link Revision.parseKey}. */
export interface RevisionKeyParts extends RevisionSides {
	readonly scope: RevisionScope;
}

const scopes: readonly string[] = ["diff"] satisfies readonly RevisionScope[];

/** A {@link Revision} as JSON. */
export interface RevisionFields {
	readonly head: string;
	readonly base: string;
	readonly files: readonly ChangedFile[];
	readonly policyFiles: readonly string[];
}

/** A {@link Changeset} as JSON. */
export interface ChangesetFields {
	readonly kind: "range";
	readonly id: string;
	readonly repoRoot: string;
	readonly spec: RangeSpec;
	readonly revision: RevisionFields;
}

/**
 * One version of a changeset, identified by its head commit. Base and head are full commit hashes.
 *
 * `policyFiles` lists, sorted, every path in `files` that steers Melian itself: a `melian.yaml`, an `AGENTS.md` or
 * `CLAUDE.md`, anything under a `.melian/` directory, or a static tool's configuration such as `biome.json`,
 * `tsconfig*.json`, or `package.json`, at any depth, on either side of a rename. A review reads
 * policy from the base, so these changes are reviewed as code rather than obeyed; a lens can be handed them as quoted
 * data. A file such a standard imports with `@` is not listed, because only loading the standards reveals it.
 */
export class Revision {
	readonly head: string;
	readonly base: string;
	readonly files: readonly ChangedFile[];
	readonly policyFiles: readonly string[];

	private constructor(fields: RevisionFields) {
		this.head = fields.head;
		this.base = fields.base;
		this.files = fields.files;
		this.policyFiles = fields.policyFiles;
	}

	/**
	 * The revision from `base` to `head` that changes `files`. Its policy files are the ones given, as a stored revision
	 * holds them, or else derived from `files`.
	 */
	static from(fields: Omit<RevisionFields, "policyFiles"> & { readonly policyFiles?: readonly string[] }): Revision {
		const policyFiles =
			fields.policyFiles ?? [...new Set(Revision.#touched(fields.files).filter(isPolicyFile))].sort();
		return new Revision({ head: fields.head, base: fields.base, files: fields.files, policyFiles });
	}

	/**
	 * The key every document stores a reviewed revision under, and the one place a key is built: `<base>..<head>` for
	 * the whole diff. A pull request retargeted onto a new base keeps its head but has another diff, so it is another
	 * revision, reviewed afresh. Throws `ChangesetError` `unknownScope` for a scope it does not know, so a stored or
	 * typed-around scope never makes a key of its own.
	 */
	static key(sides: RevisionSides, scope: RevisionScope = "diff"): string {
		if (!scopes.includes(scope)) {
			throw new ChangesetError(
				"unknownScope",
				`a revision key has no scope "${String(scope)}"; the one scope is "diff"`,
			);
		}
		return [sides.base, sides.head].join("..");
	}

	/** The sides and scope of a key {@link Revision.key} built, or `undefined` for text that is not one. */
	static parseKey(key: string): RevisionKeyParts | undefined {
		const sides = key.split("..");
		if (sides.length !== 2 || sides.some((side) => side === "" || side.startsWith("."))) return undefined;
		return { base: sides[0]!, head: sides[1]!, scope: "diff" };
	}

	/** A revision for a reader: each side cut to its first twelve characters, as `<base>..<head>`. */
	static display(sides: RevisionSides): string {
		return Revision.key({ base: sides.base.slice(0, 12), head: sides.head.slice(0, 12) });
	}

	static #touched(files: readonly ChangedFile[]): string[] {
		return files.flatMap((file) => (file.oldPath === undefined ? [file.path] : [file.oldPath, file.path]));
	}

	/** Every path the revision changes, a renamed file by its old path and its new one, in diff order. */
	paths(): string[] {
		return Revision.#touched(this.files);
	}

	/**
	 * Throws `ChangesetError` `unsafePath` when a changed file's path, on either side, is not UTF-8 or holds a character
	 * {@link visibleText} escapes. Melian then cannot name each file to a lens apart from every other, so it reviews
	 * none of the change. The error's `paths` name each such file as git quotes it.
	 *
	 * Throws `pathTooLong` when one passes {@link maxPathBytes}, naming its length and never the path.
	 */
	refuseUnsafePaths(): void {
		const unsafe = this.files.flatMap((file) => {
			const sides = file.oldPath === undefined ? [file.path] : [file.oldPath, file.path];
			if (!file.percentEncoded && sides.every((path) => visibleText(path) === path)) return [];
			return sides.map((path) => visibleText(gitQuoted(path, file.percentEncoded === true)));
		});
		if (unsafe.length > 0) {
			throw new ChangesetError(
				"unsafePath",
				`Melian does not review a change whose file paths are not UTF-8 or hold a control, separator or bidi character; rename ${unsafe.join(", ")}`,
				{ paths: unsafe },
			);
		}
		const longest = this.paths().reduce((most, path) => Math.max(most, pathBytes(path)), 0);
		if (longest > maxPathBytes)
			throw new ChangesetError(
				"pathTooLong",
				`Melian does not review a change that names a file by a path over ${maxPathBytes} bytes as Melian stores it, since its findings could not be stored; the longest here is ${longest} bytes`,
			);
	}

	/**
	 * The lines the revision adds or changes, by repository-relative path: inclusive `[first, last]` ranges at head, in
	 * line order. Deleted, binary, and percent-encoded files have none. Only these lines take an inline comment that is
	 * sure to land.
	 */
	diffLines(): Record<string, [number, number][]> {
		const lines: Record<string, [number, number][]> = {};
		for (const file of this.files) {
			if (file.status === "deleted" || file.binary || file.percentEncoded) continue;
			const ranges = file.hunks
				.filter((hunk) => hunk.newLines > 0)
				.map((hunk): [number, number] => [hunk.newStart, hunk.newStart + hunk.newLines - 1]);
			if (ranges.length > 0) lines[file.path] = ranges;
		}
		return lines;
	}

	/**
	 * Whether a head-side hunk of `path` holds a line of one of `ranges`, each an inclusive `[first, last]` at head. The
	 * diff has no context lines, so a prompt that carries the file's diff whole shows only the lines its hunks hold.
	 */
	shows(path: string, ranges: readonly (readonly [number, number])[]): boolean {
		return this.files
			.filter((file) => file.path === path)
			.flatMap((file) => file.hunks)
			.some(
				({ newStart, newLines }) =>
					newLines > 0 && ranges.some(([first, last]) => newStart <= last && newStart + newLines - 1 >= first),
			);
	}

	/**
	 * The hunk that introduced lines `startLine` to `endLine` of `path` at head, as a finding's trigger names it, with
	 * its added lines as the snippet; `undefined` when no hunk adds any of them.
	 */
	trigger(path: string, startLine: number, endLine: number): FindingTrigger | undefined {
		const file = this.files.find((each) => each.path === path);
		const hunk = file?.hunks.find(
			(each) => each.newLines > 0 && startLine < each.newStart + each.newLines && endLine >= each.newStart,
		);
		if (hunk === undefined) return undefined;
		const added = hunk.text
			.split("\n")
			.filter((row) => row.startsWith("+"))
			.map((row) => row.slice(1))
			.join("\n");
		return { file: path, index: hunk.index, snippet: added };
	}

	/** The revision as JSON, as a durable task's input holds it. */
	toJSON(): RevisionFields {
		const { head, base, files, policyFiles } = this;
		return { head, base, files, policyFiles };
	}

	/**
	 * The changed files `findings` name, by their own path or any evidence location's, head or base, with each hunk's
	 * ranges and no text: what the merge reads, small enough for a stored task input to hold.
	 */
	outline(findings: readonly Finding[]): ChangedFile[] {
		const paths = new Set<string | undefined>(
			findings.flatMap((finding) => [
				finding.properties.path,
				...[...finding.claims(), ...(finding.properties.otherClaims ?? [])].flatMap((claim) =>
					(claim.evidence ?? []).map((location) => location.file),
				),
			]),
		);
		return this.files
			.filter((file) => paths.has(file.path) || paths.has(file.oldPath))
			.map((file) => ({ ...file, hunks: file.hunks.map((hunk) => ({ ...hunk, header: "", text: "" })) }));
	}

	/**
	 * The part of the change a location falls on, whatever its role, or `undefined` when it falls on nothing the change
	 * did. At head: a hunk's new lines in a file the change keeps. At the base: a hunk's old lines in a file the base
	 * had, named by its base path, so deleted lines count as changed code. On either side, any line of a file the change
	 * renamed without editing, named by its path on that side, since the rename is what the change did to it, unless
	 * `findingFile`, the head path of the finding the location supports, is itself a file the change only moved: moving
	 * files changes none of their lines, so no rename proves anything about a defect inside one, its own or a sibling's.
	 * Compares canonical paths; throws `FindingError` `invalidPath` for a path that is not repository-relative.
	 */
	changeOverlap(
		location: CodeLocation & { readonly revision?: EvidenceRevision },
		findingFile?: string,
	): ChangeOverlap | undefined {
		return this.changeOverlaps(location, findingFile)[0];
	}

	/** Every part of the change a location falls on, as {@link Revision.changeOverlap} reads each, in diff order. */
	changeOverlaps(
		location: CodeLocation & { readonly revision?: EvidenceRevision },
		findingFile?: string,
	): ChangeOverlap[] {
		const path = canonicalPath(location.file, "/evidence/file");
		const end = location.endLine ?? location.startLine;
		const base = location.revision === "base";
		const changed = this.files.find((file) =>
			base
				? (file.oldPath ?? file.path) === path && file.status !== "added"
				: file.path === path && file.status !== "deleted",
		);
		if (changed === undefined) return [];
		if (onlyMoved(changed)) {
			const findingPath = findingFile === undefined ? undefined : canonicalPath(findingFile, "/file");
			const findingMoved = this.files.some((file) => file.path === findingPath && onlyMoved(file));
			return findingMoved ? [] : [{ kind: "rename", file: changed }];
		}
		return changed.hunks
			.filter((each) =>
				base
					? overlaps(location.startLine, end, each.oldStart, each.oldLines)
					: overlaps(location.startLine, end, each.newStart, each.newLines),
			)
			.map((hunk): ChangeOverlap => ({ kind: "hunk", hunk }));
	}

	/**
	 * The part of the change a piece of evidence proves caused a finding in `findingFile`, by
	 * {@link Revision.changeOverlap}, or `undefined` when it proves nothing. Only a `cause` location proves anything; a
	 * `context` location never does.
	 */
	causeOverlap(site: EvidenceSite, findingFile?: string): ChangeOverlap | undefined {
		canonicalPath(site.file, "/evidence/file");
		return site.role === "cause" ? this.changeOverlap(site, findingFile) : undefined;
	}

	/**
	 * Classifies a finding's cause by where it sits and, given its evidence, by what that evidence proves.
	 *
	 * Location proves `introduced` only: a location in an added file, binary files included, or overlapping any hunk's
	 * new lines is `introduced`. Any other location is `affected` when one of `evidence`'s locations proves the change
	 * caused it, by {@link Revision.causeOverlap}, and `pre-existing` otherwise, including code beside or around a pure
	 * deletion, which has no new lines, and code in a file the change only renamed, whatever renamed file its evidence
	 * cites. A file deleted at head has no lines to point at, so a location in one throws `FindingError` `deletedFile`.
	 * Compares canonical paths, so `./src/run.ts` is `src/run.ts`; throws `FindingError` `invalidPath` for a path that is
	 * absolute, escapes the repository, or uses a backslash.
	 */
	classifyCause(location: CodeLocation): LocationCause;
	classifyCause(location: CodeLocation, evidence: readonly EvidenceSite[]): Cause;
	classifyCause(location: CodeLocation, evidence: readonly EvidenceSite[] = []): Cause {
		const located = this.#causeByLocation(location);
		if (located === "introduced") return located;
		return evidence.some((site) => this.causeOverlap(site, location.file) !== undefined)
			? "affected"
			: "pre-existing";
	}

	#causeByLocation(location: CodeLocation): LocationCause {
		const path = canonicalPath(location.file, "/file");
		const changed = this.files.find((file) => file.path === path);
		if (changed === undefined) return "pre-existing";
		if (changed.status === "deleted") {
			throw new FindingError("deletedFile", `${path} is deleted at head, so no finding can point into it`, {
				path: "/file",
			});
		}
		if (changed.status === "added") return "introduced";
		const end = location.endLine ?? location.startLine;
		return changed.hunks.some((hunk) => overlaps(location.startLine, end, hunk.newStart, hunk.newLines))
			? "introduced"
			: "pre-existing";
	}
}

/**
 * A branch range under review.
 *
 * `id` is unique within a repository and stable across revisions: it hashes the range's refs by full name, so new
 * commits on the head branch give a new revision of the same changeset. A side with no ref name, such as a detached
 * `HEAD` or a commit hash, is hashed by its commit, so every new commit there starts a new changeset. Only ranges exist
 * so far; staged, working-tree, and pull request changesets join as other kinds.
 */
export class Changeset {
	readonly kind: "range";
	readonly id: string;
	readonly repoRoot: string;
	readonly spec: RangeSpec;
	readonly revision: Revision;
	// The commit the named base was at when the range was resolved, absent from a changeset read back from a store.
	readonly #namedBase: string | undefined;

	private constructor(
		fields: Omit<ChangesetFields, "revision"> & { readonly revision: Revision },
		namedBase?: string,
	) {
		this.kind = fields.kind;
		this.id = fields.id;
		this.repoRoot = fields.repoRoot;
		this.spec = fields.spec;
		this.revision = fields.revision;
		this.#namedBase = namedBase;
	}

	/** The changeset a stored one describes, as a durable task's input holds it. */
	static from(fields: ChangesetFields): Changeset {
		return new Changeset({ ...fields, revision: Revision.from(fields.revision) });
	}

	/**
	 * Resolves a range in the repository containing `repoRoot` to a changeset with one revision.
	 *
	 * Shells out to `git`. Throws {@link ChangesetError}: `notARepository`, `invalidRange`, `unknownRef`, `ambiguousRef` for a name several refs share, `noMergeBase`
	 * when a three-dot range has unrelated sides, `dirtyWorktree` under `requireClean`, `unsafePath` or
	 * `pathTooLong` for a changed path {@link Revision.refuseUnsafePaths} refuses, `gitTooOld` before git 2.40, and
	 * `gitUnavailable` or `gitFailed` when git itself fails. Diff attributes come from the base commit, never from the
	 * working tree.
	 */
	static async resolve(
		repoRoot: string,
		range: string | RangeSpec,
		options: ResolveRangeOptions = {},
	): Promise<Changeset> {
		const spec = typeof range === "string" ? parseRangeSpec(range) : checkRange(range);
		const root = await repositoryRoot(repoRoot);
		await requireGitVersion(root);
		const [named, { commit: head, name: headName }] = await Promise.all([
			sideOf(root, spec.base),
			sideOf(root, spec.head),
		]);
		const base = spec.mode === "threeDot" ? await mergeBase(root, spec, named.commit, head) : named.commit;
		if (options.requireClean) {
			const paths = await dirtyPaths(root);
			if (paths.length > 0) {
				throw new ChangesetError(
					"dirtyWorktree",
					`the working tree has uncommitted changes in ${paths.join(", ")}`,
					{
						paths,
					},
				);
			}
		}
		const identity = ["range", spec.mode, named.name, headName].join("\0");
		const revision = Revision.from({ head, base, files: await diff(root, base, head) });
		revision.refuseUnsafePaths();
		return new Changeset(
			{
				kind: "range",
				id: `range-${createHash("sha256").update(identity).digest("hex").slice(0, idDigits)}`,
				repoRoot: root,
				spec,
				revision,
			},
			named.commit,
		);
	}

	/**
	 * The commit the base this range names was at when the range was resolved, whose policy judges the change. The merge
	 * base can instead be a commit the change itself made, once the base has merged an earlier part of it. A changeset
	 * read back from a store reads the name now, and throws `ChangesetError` `unknownRef` when it names no commit.
	 */
	async namedBase(): Promise<string> {
		return this.#namedBase ?? (await sideOf(this.repoRoot, this.spec.base)).commit;
	}

	/**
	 * Every merge base of the base side, as it names a commit now, and the revision's head, sorted, from `git merge-base
	 * --all` with replace refs and grafts off; empty when they share no history. A two-dot range's base side is its base commit, so it answers that alone.
	 * One answer that is not {@link Revision.base} means the base side moved since the changeset was resolved. Throws
	 * `ChangesetError` as {@link Changeset.resolve} does for a ref that names no commit or a git that fails.
	 */
	async mergeBases(): Promise<string[]> {
		if (this.spec.mode === "twoDot") return [this.revision.base];
		const { commit: base } = await sideOf(this.repoRoot, this.spec.base);
		const args = ["merge-base", "--all", base, this.revision.head];
		const result = await git(this.repoRoot, args, { env: { GIT_GRAFT_FILE: "/dev/null/none" } });
		if (result.code === 1 && result.stdout === "" && result.stderr.trim() === "") return [];
		if (result.code !== 0) throw gitFailure(args, result);
		return result.stdout.split("\n").filter(Boolean).sort();
	}

	/** The same range under another changeset ID, such as a pull request's from `pullRequestChangesetId`. */
	withId(id: string): Changeset {
		return new Changeset({ ...this, id }, this.#namedBase);
	}

	/** The changeset as JSON, as a durable task's input holds it. */
	toJSON(): ChangesetFields {
		const { kind, id, repoRoot, spec } = this;
		return { kind, id, repoRoot, spec, revision: this.revision.toJSON() };
	}
}
