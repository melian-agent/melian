import { execFile } from "node:child_process";
import { constants, existsSync, realpathSync } from "node:fs";
import { cp, type FileHandle, lstat, mkdir, mkdtemp, open, rename, rm, writeFile } from "node:fs/promises";
import { platform, tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { visibleText } from "@melian-agent/core";
import { asStored, git } from "./probe.ts";

const execFileAsync = promisify(execFile);

export type WorkspaceErrorCode = "headNotAllowed" | "unavailable" | "invalid" | "refused" | "closed";

declare const escaped: unique symbol;

// Text a tool, its daemon or a container wrote, escaped for a terminal. Only toolText makes one.
export type ToolText = string & { readonly [escaped]: true };

export function toolText(raw: string): ToolText {
	return visibleText(raw) as ToolText;
}

export class WorkspaceError extends Error {
	readonly code: WorkspaceErrorCode;
	/** `message` without {@link imageText}. */
	readonly plain: string;
	/** What an image's program may have written, so its publisher chose the words: never for an agent to read. */
	readonly imageText: ToolText | undefined;

	constructor(
		code: WorkspaceErrorCode,
		message: string,
		options: { cause?: unknown; tool?: ToolText; imageText?: ToolText | undefined } = {},
	) {
		const plain = options.tool ? `${message}: ${options.tool}` : message;
		super(options.imageText ? `${plain}: ${options.imageText}` : plain, { cause: options.cause });
		this.name = "WorkspaceError";
		this.code = code;
		this.plain = plain;
		this.imageText = options.imageText || undefined;
	}
}

/** A file Melian writes into a workspace, by a relative name, before any command has run there. */
export interface WorkspaceFile {
	readonly name: string;
	readonly bytes: Uint8Array;
}

/** What {@link WorkspaceTree.read} returns: at most the limit's bytes, and whether the file held more. */
export interface WorkspaceRead {
	readonly bytes: Uint8Array;
	readonly truncated: boolean;
}

// macOS's open(2) flag that refuses a link at any component of the path, the last included. Node does not export it,
// and macOS refuses it beside O_NOFOLLOW. Linux has none, so there the walk below checks each directory first, and no
// command runs while the host reads.
const noFollow = platform() === "darwin" ? 0x20000000 : constants.O_NOFOLLOW;

// Programs called by path, never through PATH or a shell, so a function in the reviewer's profile cannot stand in.
const findPaths = ["/usr/bin/find"];
const chmodPaths = ["/bin/chmod", "/usr/bin/chmod"];
const rmPaths = ["/bin/rm", "/usr/bin/rm"];
const duPaths = ["/usr/bin/du", "/bin/du"];
// How long one size reading may take; a copy a command filled with entries enough to slow it reads as past its limit.
const readingDeadline = 30_000;
const clonePaths = platform() === "darwin" ? ["/bin/cp"] : [];

// A name a host routine takes: relative, with no empty, `.` or `..` segment and no NUL. Any other byte, a newline or a
// leading dash included, is data: it reaches the filesystem as one path argument and never a shell.
function segments(name: string): readonly string[] {
	const parts = name.split("/");
	if (
		name.length === 0 ||
		name.length > 4096 ||
		name.includes("\0") ||
		parts.some((part) => part === "" || part === "." || part === "..")
	)
		throw new WorkspaceError("invalid", `${JSON.stringify(name)} is not a relative name inside a workspace`);
	return parts;
}

function program(paths: readonly string[], what: string): string {
	const found = paths.find((path) => existsSync(path));
	if (found === undefined) throw new WorkspaceError("unavailable", `${what} is not at ${paths.join(" or ")}`);
	return found;
}

/** What a removal did: removed the tree, or left it at `leftover`, with the reason. */
export type WorkspaceCleanup =
	| { readonly removed: true }
	| { readonly removed: false; readonly leftover: string; readonly reason: string };

async function present(path: string): Promise<boolean> {
	return lstat(path).then(
		() => true,
		(error: NodeJS.ErrnoException) => {
			if (error.code === "ENOENT") return false;
			throw error;
		},
	);
}

// Deletes a tree nothing runs in. find -P never follows a link and -type d never names one; -execdir hands chmod
// `./<name>` from inside the parent, so neither a long path nor a leading dash reaches it, and each directory opens
// before find reads it. rm walks by directory, so a tree deeper than a path can name goes too, where Node's fails.
async function purge(path: string): Promise<void> {
	await execFileAsync(
		program(findPaths, "find"),
		["-P", path, "-type", "d", "!", "-perm", "-u=rwx", "-execdir", program(chmodPaths, "chmod"), "u+rwx", "{}", ";"],
		{ env: {}, maxBuffer: 1_048_576 },
	);
	await execFileAsync(program(rmPaths, "rm"), ["-rf", "--", path], { env: {}, maxBuffer: 1_048_576 });
}

const block = 4096;

// The bytes `commit`'s tree takes on disk, from git's own sizes, or Infinity once they are known to pass `size`. A tree
// can name one blob or folder many times over, so every entry counts at least a block and the listing stops at a bound:
// a line of `d` digits is at most five bytes for each block its entry fills, so more output than that is over `size`.
async function headBytes(repository: string, commit: string, size: number): Promise<number> {
	const bound = size === Number.POSITIVE_INFINITY ? size : Math.ceil(size / block) * 5 + 5;
	const listed = await git(
		repository,
		["ls-tree", "-r", "-t", "--full-tree", "--format=%(objectsize)", commit],
		repository,
		{},
		bound,
	).catch((error: { code?: unknown }) => {
		if (error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") return undefined;
		throw error;
	});
	if (listed === undefined) return Number.POSITIVE_INFINITY;
	const entries = listed === "" ? [] : listed.split("\n");
	return entries.reduce((sum, bytes) => sum + Math.max(1, Math.ceil((Number(bytes) || 0) / block)) * block, block);
}

/**
 * A directory Melian made that holds a tree: the pristine tree written from git's objects, a kept prepare result, or a
 * workspace copy of either. Commands inside a copy write it as the reviewer's user, so the host touches one only
 * through the three routines here, {@link WorkspaceTree.write}, {@link WorkspaceTree.read} and
 * {@link WorkspaceTree.remove}, none of which follows a link, and never runs git or any tool that reads configuration
 * inside one.
 */
export class WorkspaceTree {
	readonly path: string;

	private constructor(path: string) {
		this.path = path;
	}

	/** An empty tree at the fresh path `path`, for a workspace with no head. */
	static async empty(path: string): Promise<WorkspaceTree> {
		await mkdir(path, { mode: 0o700 });
		return new WorkspaceTree(path);
	}

	/**
	 * Writes `commit`'s tracked tree at the fresh path `path` from git's objects, as a probe's tree is written: a
	 * temporary repository borrows the checkout's object store, git runs under no user or system configuration, and
	 * attributes turn off every filter and conversion. Nothing of the checkout's working tree reaches it. Refuses a head
	 * of more than `size` bytes on disk before it writes any of it, and one `room` refuses.
	 */
	static async fromHead(
		checkout: string,
		commit: string,
		path: string,
		size: number = Number.POSITIVE_INFINITY,
		room: (bytes: number) => Promise<void> = async () => {},
	): Promise<WorkspaceTree> {
		if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit))
			throw new WorkspaceError("invalid", `${commit} is not a full commit hash`);
		const repository = realpathSync(await mkdtemp(join(tmpdir(), "melian-workspace-head-")));
		try {
			await mkdir(path, { mode: 0o700 });
			const common = await git(checkout, ["rev-parse", "--path-format=absolute", "--git-common-dir"], repository);
			// A repository borrows objects only in its own format, so it takes the checkout's: SHA-1 or SHA-256.
			const format = await git(checkout, ["rev-parse", "--show-object-format"], repository);
			await git(
				repository,
				["init", "--quiet", "--bare", "--template=", `--object-format=${format}`, repository],
				repository,
			);
			await mkdir(join(repository, "objects", "info"), { recursive: true });
			await mkdir(join(repository, "info"), { recursive: true });
			await writeFile(join(repository, "objects", "info", "alternates"), `${join(common, "objects")}\n`);
			await writeFile(join(repository, "info", "attributes"), asStored);
			const at = { GIT_DIR: repository, GIT_WORK_TREE: path };
			const bytes = await headBytes(repository, commit, size);
			if (bytes > size)
				throw new WorkspaceError(
					"refused",
					`the head ${commit} takes more than the ${size} bytes a workspace may hold`,
				);
			await room(bytes);
			await git(path, ["read-tree", commit], repository, at);
			await git(path, ["checkout-index", "--all"], repository, at);
			return new WorkspaceTree(path);
		} catch (error) {
			if (error instanceof WorkspaceError) throw error;
			throw new WorkspaceError("invalid", `the head ${commit} could not be written from ${checkout}`, {
				cause: error,
			});
		} finally {
			await rm(repository, { recursive: true, force: true });
		}
	}

	/** A tree Melian already wrote at `path`, such as a kept prepare result. */
	static at(path: string): WorkspaceTree {
		return new WorkspaceTree(path);
	}

	/**
	 * Copies this tree to the fresh path `target`, storing only differences where the host allows: a file clone on
	 * APFS through `cloner`, a reflink on btrfs and XFS through Node's copy, a plain copy otherwise. Links are copied as
	 * links, never followed. Refuses a target that exists, and a tree holding anything but files, directories and links,
	 * which only a command could have made. `room` may refuse the bytes this tree takes.
	 */
	async clone(
		target: string,
		room: (bytes: number) => Promise<void> = async () => {},
		cloner: string | null = clonePaths.find((path) => existsSync(path)) ?? null,
	): Promise<WorkspaceTree> {
		if (existsSync(target)) throw new WorkspaceError("invalid", `${target} already exists`);
		await this.#refuseSpecialFiles();
		await room(await this.usage());
		if (cloner !== null) {
			const cloned = await execFileAsync(cloner, ["-c", "-R", "-P", this.path, target], { env: {} }).then(
				() => true,
				() => false,
			);
			if (cloned) return new WorkspaceTree(target);
			await WorkspaceTree.at(target).remove();
		}
		await cp(this.path, target, {
			recursive: true,
			verbatimSymlinks: true,
			errorOnExist: true,
			force: false,
			mode: constants.COPYFILE_FICLONE,
		});
		return new WorkspaceTree(target);
	}

	async #refuseSpecialFiles(): Promise<void> {
		const find = program(findPaths, "find");
		const { stdout } = await execFileAsync(
			find,
			["-P", this.path, "!", "-type", "f", "!", "-type", "d", "!", "-type", "l", "-print", "-quit"],
			{ env: {}, maxBuffer: 1_048_576 },
		);
		if (stdout !== "")
			throw new WorkspaceError("refused", `${this.path} holds something other than a file, directory or link`);
	}

	/**
	 * Writes each file, creating directories on the way, through opens that follow no link at any component and never
	 * wait on a FIFO. A name whose path meets a link, or that names anything but a regular file, is refused.
	 */
	async write(files: readonly WorkspaceFile[]): Promise<void> {
		for (const file of files) {
			const parts = segments(file.name);
			let at = this.path;
			for (const part of parts.slice(0, -1)) {
				at = join(at, part);
				const found = await lstat(at).catch((error: NodeJS.ErrnoException) => {
					if (error.code === "ENOENT") return undefined;
					throw error;
				});
				if (found === undefined) await mkdir(at, { mode: 0o755 });
				else if (!found.isDirectory())
					throw new WorkspaceError(
						"refused",
						`${JSON.stringify(file.name)} passes through something not a directory`,
					);
			}
			const handle = await this.#open(
				file.name,
				join(at, parts.at(-1)!),
				constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC,
			);
			try {
				await handle.writeFile(file.bytes);
			} finally {
				await handle.close();
			}
		}
	}

	/**
	 * Reads at most `limit` bytes of the regular file `name`, through an open that follows no link at any component and
	 * never waits on a FIFO. A name that meets a link, or names anything but a regular file, is refused, so a FIFO
	 * cannot hang the host and a sparse file cannot read as a terabyte.
	 */
	async read(name: string, limit: number): Promise<WorkspaceRead> {
		if (!Number.isSafeInteger(limit) || limit < 0)
			throw new WorkspaceError("invalid", "a read's limit is a whole number of bytes");
		const parts = segments(name);
		let at = this.path;
		for (const part of parts.slice(0, -1)) {
			at = join(at, part);
			if (!(await lstat(at)).isDirectory())
				throw new WorkspaceError("refused", `${JSON.stringify(name)} passes through something not a directory`);
		}
		const handle = await this.#open(name, join(at, parts.at(-1)!), constants.O_RDONLY);
		try {
			const buffer = Buffer.alloc(limit + 1);
			let filled = 0;
			while (filled < buffer.length) {
				const { bytesRead } = await handle.read(buffer, filled, buffer.length - filled, filled);
				if (bytesRead === 0) break;
				filled += bytesRead;
			}
			return { bytes: buffer.subarray(0, Math.min(filled, limit)), truncated: filled > limit };
		} finally {
			await handle.close();
		}
	}

	async #open(name: string, path: string, flags: number): Promise<FileHandle> {
		let handle: FileHandle;
		try {
			handle = await open(path, flags | constants.O_NONBLOCK | noFollow, 0o644);
		} catch (error) {
			// A link refuses with ELOOP, a FIFO opened for writing with ENXIO, a socket with EOPNOTSUPP, a directory with
			// EISDIR: whatever the reason, the host does not touch it.
			throw new WorkspaceError("refused", `${JSON.stringify(name)} cannot be opened as a regular file`, {
				cause: error,
			});
		}
		if ((await handle.stat()).isFile()) return handle;
		await handle.close();
		throw new WorkspaceError("refused", `${JSON.stringify(name)} is not a regular file`);
	}

	/**
	 * Removes the tree, once nothing runs in it: renames it aside to `<path>.trash`, gives the owner every permission on
	 * each directory without following a link, then deletes it. A mode-000 directory, a link out, a FIFO, a name with a
	 * newline or a leading dash, and a tree too deep for a path all go. A link is removed, never followed. The name aside
	 * is fixed, so a later removal finds what an earlier one left there and removes it first. A removal that fails
	 * returns the path that still holds the tree, with the reason; it never throws.
	 */
	async remove(): Promise<WorkspaceCleanup> {
		const aside = `${this.path}.trash`;
		try {
			if (await present(aside)) await purge(aside);
			try {
				await rename(this.path, aside);
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code === "ENOENT") return { removed: true };
				throw error;
			}
			await purge(aside);
			return { removed: true };
		} catch (error) {
			return {
				removed: false,
				// A parent that cannot be searched fails this look too; the tree is then wherever the rename left it.
				leftover: (await present(aside).catch(() => false)) ? aside : this.path,
				reason: error instanceof Error ? error.message : String(error),
			};
		}
	}

	/**
	 * The bytes the tree holds on disk, by allocated blocks so a sparse file counts what it uses, as `du` reads them
	 * without following a link or leaving the filesystem. It runs while a command writes the copy, so it asks `du`,
	 * which walks by directory handle, never a path a command could swap for a link to the host. An entry that vanished
	 * during the walk counts as gone. Throws when the tree itself, or any directory, cannot be read, or the reading passes
	 * its deadline, so a caller bounding a command's disk use fails closed rather than counting less or waiting.
	 */
	async usage(du: string = program(duPaths, "du"), deadline: number = readingDeadline): Promise<number> {
		const read = await execFileAsync(du, ["-s", "-k", "-P", "-x", this.path], {
			env: {},
			maxBuffer: 1_048_576,
			timeout: deadline,
		}).then(
			({ stdout }) => ({ stdout, stderr: "", code: 0, late: false }),
			(error: { stdout?: string; stderr?: string; code?: number; killed?: boolean }) => ({
				stdout: error.stdout ?? "",
				stderr: error.stderr ?? "",
				code: error.code ?? 1,
				late: error.killed === true,
			}),
		);
		if (read.late)
			throw new WorkspaceError("refused", `the size of ${this.path} was not read within ${deadline} milliseconds`);
		const total = /^(\d+)\t/.exec(read.stdout);
		// Every line du writes to standard error ends with the error it met; only an entry gone since its listing is fine.
		const vanished = read.stderr
			.split("\n")
			.filter((line) => line !== "")
			.every((line) => line.endsWith(": No such file or directory"));
		if (total === null || (read.code !== 0 && !vanished))
			throw new WorkspaceError("refused", `the size of ${this.path} cannot be read: ${read.stderr.trim()}`);
		return Number(total[1]) * 1024;
	}
}
