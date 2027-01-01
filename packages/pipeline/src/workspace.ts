import { lstat, mkdir, rename, statfs } from "node:fs/promises";
import { join } from "node:path";
import { KeyedRequest, withoutReplacements, workspaceRecipe } from "@melian-agent/core";
import { builtBy } from "./built-by.ts";
import type { WriterTrust } from "./checks.ts";
import { melianInstall } from "./code-version.ts";
import { completeUtf8, git } from "./probe.ts";
import {
	toolText,
	type WorkspaceCleanup,
	WorkspaceError,
	type WorkspaceFile,
	type WorkspaceRead,
	WorkspaceTree,
} from "./workspace-files.ts";
import { type LeftCommand, ownedFolder, sweepWorkspaces, workspaceFolders } from "./workspace-sweep.ts";

export {
	type WorkspaceCleanup,
	WorkspaceError,
	type WorkspaceErrorCode,
	type WorkspaceFile,
	type WorkspaceRead,
} from "./workspace-files.ts";

/** The bounds a workspace's commands run within. A limit past its `max` is refused. */
export const workspaceLimits = {
	/** Milliseconds a command may run. */
	timeout: { default: 300_000, max: 3_600_000 },
	/** Bytes of standard output and standard error, together. */
	output: { default: 1_048_576, max: 16_777_216 },
	/** Bytes the workspace may hold on disk while a command runs. */
	size: { default: 8 * 1024 ** 3, max: 64 * 1024 ** 3 },
	/** Bytes the host's disk keeps free; a command that brings it below this is ended. */
	floor: 2 * 1024 ** 3,
	/** Milliseconds between two readings of the workspace's size and the disk's free space. */
	interval: 1_000,
	/** Bytes one host read returns. */
	read: 16_777_216,
	/** Files and bytes one write takes. */
	files: 64,
	fileBytes: 16_777_216,
	/** Bytes of a command. */
	command: 65_536,
} as const;

/** What the base policy says a workspace runs: its image, pinned by digest, and the commands that prepare it. */
export interface WorkspaceRecipe {
	readonly image: string;
	readonly prepare: readonly string[];
}

/** The bounds of one command; each defaults to {@link workspaceLimits}' default. */
export interface WorkspaceRunLimits {
	readonly timeout?: number;
	readonly output?: number;
	readonly size?: number;
}

/** The bound Melian ended a command at, if any. */
export type WorkspaceBound = "time" | "output" | "size" | "space";

/**
 * A command's record. `clean` is Melian's own fact, never read from inside the workspace: the command was the first to
 * run in a fresh copy at a fresh path, and nothing was written there since but the named files in `written`. Each name
 * is data, held whole, though it may hold a newline or start with a dash.
 */
export interface WorkspaceRun {
	readonly command: string;
	/**
	 * How the command's process exited. A signal inside the workspace may read as 128 plus its number, and a command
	 * Melian ended reads as whatever the ending left; `bound` says when Melian ended it.
	 */
	readonly exitCode: number | null;
	readonly signal: string | null;
	/** Standard output and standard error, interleaved as they arrived, at most the output limit. */
	readonly output: string;
	readonly truncated: boolean;
	readonly bound: WorkspaceBound | null;
	readonly clean: boolean;
	readonly written: readonly string[];
	/** Why ending the command failed, when it did; it may still run, and the workspace takes no more commands. */
	readonly error?: string;
}

/** How a command ended, as the adapter saw it. */
export interface AdapterExit {
	readonly exitCode: number | null;
	readonly signal: string | null;
}

/** One command an adapter started. */
export interface AdapterCommand {
	/** Settles once the command has ended. Rejects with {@link WorkspaceError} `unavailable` if it never started. */
	wait(): Promise<AdapterExit>;
	/**
	 * Ends the command and everything it started, by the adapter's own means, never by a signal to a process on the
	 * host. Safe to call more than once, and settles the same way each time. Rejects when it cannot say that nothing of
	 * the command still runs; {@link AdapterCommand.wait} may then never settle.
	 */
	end(): Promise<void>;
}

/**
 * What a command's network reaches: nothing, the hosts it names, the internet alone, or the internet with the host and
 * its local network.
 */
export type NetworkReach = "none" | `hosts ${string}` | "internet" | "internet-and-host";

/** What a workspace asks an adapter to run. */
export interface AdapterRequest {
	/** The workspace copy, the only path of the host the command may see, at the adapter's working directory. */
	readonly directory: string;
	readonly command: string;
	readonly image: string;
	/** `none` for every command but prepare's, which runs on the reach the adapter gives prepare. */
	readonly reach: NetworkReach;
}

/** Starts a command, handing its output to `output` as it arrives. */
export interface CommandStarter {
	start(request: AdapterRequest, output: (chunk: Buffer) => void): AdapterCommand;
}

/** One prepare's network, which its commands start on, open until {@link PrepareScope.close}. */
export interface PrepareScope extends CommandStarter {
	/** Removes the network. Rejects, naming what is left, when it cannot. */
	close(): Promise<void>;
}

/** Where a workspace's commands run. The stage that uses a workspace never learns which adapter is behind it. */
export interface WorkspaceAdapter extends CommandStarter {
	/** The adapter and its version, which the key of a kept prepare result holds. */
	readonly kind: string;
	/** What the network the adapter gives prepare reaches, which the key of a kept prepare result holds. */
	readonly reach: NetworkReach;
	/**
	 * Why no workspace can open here for `recipe`, or `undefined` when one can. Creates nothing a workspace keeps, and
	 * runs nothing of the recipe's; an adapter may run its own check, as Docker's proves gVisor's kernel.
	 */
	unavailable(recipe: WorkspaceRecipe): Promise<string | undefined>;
	/** Why no prepare command can run here, or `undefined` when one can. */
	readonly unprepared: string | undefined;
	/** Whether a prepare result may be kept, and a kept one used: whether its key can hold all that prepare reads and reaches. */
	readonly keeps: boolean;
	/** Whether a command can outlive the Melian that started it, so a folder it may write waits for {@link left}. */
	readonly outlives: boolean;
	/**
	 * This user's commands the adapter's tool still lists, whichever Melian started them. Rejects when the tool cannot say.
	 * Absent where the adapter has no way to ask.
	 */
	left?(): Promise<readonly LeftCommand[]>;
	/** Opens a network for one prepare's commands, on {@link WorkspaceAdapter.reach}. */
	prepare(): Promise<PrepareScope>;
}

/** The head a workspace holds: its tracked tree, written from git's objects. */
export interface WorkspaceHead {
	readonly checkout: string;
	readonly commit: string;
}

export interface WorkspaceOptions {
	/** Without one, the workspace starts empty. */
	readonly head?: WorkspaceHead;
	readonly recipe: WorkspaceRecipe;
	readonly adapter: WorkspaceAdapter;
	/** The host's decision on whether the head's code may run here, as a probe takes it. */
	readonly writer: WriterTrust;
	/** The base policy's `trust.writers`; `false` refuses a writer's head. */
	readonly trustWriters: boolean;
	/** A directory that keeps prepare results for reuse, by their key. Without one, nothing is kept. */
	readonly keep?: string;
	/**
	 * Bytes the workspace may hold on disk, which a head past them never fills, and each command's limit unless it names
	 * its own. {@link workspaceLimits}' default otherwise.
	 */
	readonly size?: number;
	/** The free bytes of the disk under `path`. */
	readonly freeSpace?: (path: string) => Promise<number>;
	/** Milliseconds between two readings of size and free space. */
	readonly interval?: number;
}

export type WorkspaceAvailability =
	| { readonly available: true }
	| {
			readonly available: false;
			readonly reason: string;
			/** What the run printed. Under an adapter that runs the image, its publisher wrote it, so no agent may read it. */
			readonly output?: string | undefined;
	  };

/**
 * The request a kept prepare result answers, keyed: the image by digest, the prepare commands, the adapter and its
 * version, what prepare's network reaches, Melian's build, and the head's tree, which holds every file prepare can read.
 * The checkout's path names the host, and a commit's message, author and parents reach no prepare command, so neither is
 * in it. Nor is the prepare network's name, subnet, gateway or DNS server, which differ between two prepares of one
 * request.
 */
export function prepareRequest(input: {
	readonly image: string;
	readonly prepare: readonly string[];
	readonly adapter: string;
	readonly reach: NetworkReach;
	readonly tree: string | null;
	readonly build: { readonly code: string; readonly packages: string };
}): KeyedRequest<typeof input> {
	return KeyedRequest.of("workspace.prepare", input);
}

function bounded(name: string, value: number | undefined, limit: { default: number; max: number }): number {
	if (value === undefined) return limit.default;
	if (!Number.isSafeInteger(value) || value < 1 || value > limit.max)
		throw new WorkspaceError("invalid", `${name} must be a whole number from 1 to ${limit.max}`);
	return value;
}

function validRecipe(recipe: WorkspaceRecipe): WorkspaceRecipe {
	if (
		!workspaceRecipe.image.test(recipe.image) ||
		recipe.prepare.length > workspaceRecipe.count ||
		!recipe.prepare.every(
			(command) => command.length <= workspaceRecipe.length && workspaceRecipe.command.test(command),
		)
	)
		throw new WorkspaceError(
			"invalid",
			`a workspace's image is pinned by digest, and it has at most ${workspaceRecipe.count} prepare commands of one line each`,
		);
	return recipe;
}

function validCommand(command: string): string {
	if (command.length === 0 || command.includes("\0") || Buffer.byteLength(command) > workspaceLimits.command)
		throw new WorkspaceError("invalid", `a command is text of 1 to ${workspaceLimits.command} bytes with no NUL`);
	return command;
}

// Why the head's code may not run in a workspace here, or `undefined` when the host trusts it to.
export function headRefusal(writer: WriterTrust, trustWriters: boolean): string | undefined {
	if (!writer.trusted) return `the head's code may not run here: ${writer.detail}`;
	if (writer.by === "writer" && !trustWriters)
		return "the head's code may not run here: trust.writers is false in the repository's policy";
	return undefined;
}

type Bounded = Omit<WorkspaceRun, "command" | "clean" | "written">;

// What a bounded run reports beyond its record: the way to end it early, and an ending it could not confirm.
interface RunContext {
	readonly recipe: WorkspaceRecipe;
	readonly freeSpace: (path: string) => Promise<number>;
	readonly interval: number;
	readonly size: number;
	readonly started?: (halt: () => Promise<void>) => void;
	readonly unended: (reason: string) => void;
}

// Refuses bytes past what a workspace may hold, or that would leave the disk under `path` less than it keeps free. No
// command's reading watches what Melian itself writes, so each tree asks before it is written.
function roomAt(path: string, freeSpace: RunContext["freeSpace"], size: number): (bytes: number) => Promise<void> {
	return async (bytes) => {
		if (bytes > size)
			throw new WorkspaceError("refused", `a copy would take more than the ${size} bytes a workspace may hold`);
		if ((await freeSpace(path)) - bytes < workspaceLimits.floor)
			throw new WorkspaceError(
				"refused",
				`the disk has no room for ${bytes} bytes beside the ${workspaceLimits.floor} it keeps free`,
			);
	};
}

function message(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

// The one way an error is wrapped here: `words` follow its own, and an image's stay apart from both.
function followed(error: unknown, words: string): WorkspaceError {
	if (!(error instanceof WorkspaceError))
		return new WorkspaceError("unavailable", `${toolText(message(error))}${words}`, { cause: error });
	return new WorkspaceError(error.code, `${error.plain}${words}`, { cause: error, imageText: error.imageText });
}

/**
 * A writable copy of a head's tree where commands run, one at a time, through an adapter. Open it with
 * {@link Workspace.open}, run commands with {@link Workspace.run}, return it to the pristine tree with
 * {@link Workspace.reset}, and {@link Workspace.close} it. The host touches the copy only through its write, read and
 * remove routines, and runs no tool inside it.
 */
export class Workspace {
	readonly #scratch: string;
	readonly #basis: WorkspaceTree;
	readonly #recipe: WorkspaceRecipe;
	readonly #adapter: WorkspaceAdapter;
	readonly #freeSpace: (path: string) => Promise<number>;
	readonly #interval: number;
	readonly #size: number;
	#copy: WorkspaceTree;
	#copies = 1;
	#fresh = true;
	#written: string[] = [];
	// The operation under way, which close waits for, and the way to end the command it runs, if any.
	#busy: Promise<void> | undefined;
	#halt: (() => Promise<void>) | undefined;
	#closed = false;
	#broken: string | undefined;
	#closing: Promise<WorkspaceCleanup> | undefined;

	private constructor(
		scratch: string,
		basis: WorkspaceTree,
		copy: WorkspaceTree,
		options: {
			recipe: WorkspaceRecipe;
			adapter: WorkspaceAdapter;
			freeSpace: (path: string) => Promise<number>;
			interval: number;
			size: number;
		},
	) {
		this.#scratch = scratch;
		this.#basis = basis;
		this.#copy = copy;
		this.#recipe = options.recipe;
		this.#adapter = options.adapter;
		this.#freeSpace = options.freeSpace;
		this.#interval = options.interval;
		this.#size = options.size;
	}

	/**
	 * Writes the head's tree, prepares it when the recipe says how, and makes the first copy. Throws
	 * {@link WorkspaceError}: `headNotAllowed` for a head the host has not allowed, `invalid` for a recipe out of bounds,
	 * `unavailable` where the adapter cannot run it, and `refused` when a prepare command fails, so no command ever runs
	 * anywhere but in the adapter.
	 */
	static async open(options: WorkspaceOptions): Promise<Workspace> {
		const untrusted = headRefusal(options.writer, options.trustWriters);
		if (untrusted !== undefined) throw new WorkspaceError("headNotAllowed", untrusted);
		const recipe = validRecipe(options.recipe);
		const size = bounded("size", options.size, workspaceLimits.size);
		await sweepWorkspaces(options.adapter);
		if (options.keep !== undefined) await sweepWorkspaces({}, undefined, options.keep);
		const reason = await options.adapter.unavailable(recipe);
		if (reason !== undefined) throw new WorkspaceError("unavailable", reason);
		const scratch = ownedFolder(options.adapter.outlives ? workspaceFolders.workspace : workspaceFolders.sandbox);
		const freeSpace = options.freeSpace ?? Workspace.freeSpace;
		const interval = options.interval ?? workspaceLimits.interval;
		const room = roomAt(scratch, freeSpace, size);
		let unended: string | undefined;
		try {
			const pristine =
				options.head === undefined
					? await WorkspaceTree.empty(join(scratch, "tree"))
					: await WorkspaceTree.fromHead(
							options.head.checkout,
							options.head.commit,
							join(scratch, "tree"),
							size,
							room,
						);
			const basis =
				recipe.prepare.length === 0
					? pristine
					: await Workspace.#prepared(pristine, scratch, options, {
							recipe,
							freeSpace,
							interval,
							size,
							unended: (reason) => {
								unended ??= reason;
							},
						});
			const copy = await basis.clone(join(scratch, "copy-1"), room);
			return new Workspace(scratch, basis, copy, { recipe, adapter: options.adapter, freeSpace, interval, size });
		} catch (error) {
			if (unended === undefined) {
				await WorkspaceTree.at(scratch).remove();
				throw error;
			}
			// A prepare command may still write its copy, so nothing of the scratch is touched.
			throw followed(
				error,
				`; nothing was removed, since a prepare command may still run, and the scratch is left at ${scratch}`,
			);
		}
	}

	// The tree prepare left, from the kept result when its key matches, otherwise by running prepare in a copy of the
	// pristine tree, each command in its own run on the prepare's network, and keeping what it left.
	static async #prepared(
		pristine: WorkspaceTree,
		scratch: string,
		options: WorkspaceOptions,
		context: RunContext,
	): Promise<WorkspaceTree> {
		const install = melianInstall();
		const tree =
			options.head === undefined
				? null
				: // Replacement refs off, as the pristine tree is read, so the key names the tree the workspace holds.
					await git(
						options.head.checkout,
						["rev-parse", "--verify", `${options.head.commit}^{tree}`],
						scratch,
						withoutReplacements({}) as Record<string, string>,
					);
		// Read once, so the key names the reach every prepare request carries.
		const reach = options.adapter.reach;
		const key = prepareRequest({
			image: context.recipe.image,
			prepare: context.recipe.prepare,
			adapter: options.adapter.kind,
			reach,
			tree,
			build: builtBy("workspace"),
		}).key;
		// An install Melian cannot identify could be any build, so nothing it prepares is kept or reused.
		const keep = install.identified && options.adapter.keeps ? options.keep : undefined;
		if (keep !== undefined) {
			// Looked at without following a link: a link at the name would be cloned as a link, and its target mounted.
			const kept = await lstat(join(keep, key)).catch((error: NodeJS.ErrnoException) => {
				if (error.code === "ENOENT") return undefined;
				throw error;
			});
			if (kept !== undefined && !kept.isDirectory())
				throw new WorkspaceError("refused", `the kept result ${join(keep, key)} is not a directory`);
			if (kept !== undefined) return WorkspaceTree.at(join(keep, key));
		}
		const prepared = await pristine.clone(join(scratch, "prepare"), roomAt(scratch, context.freeSpace, context.size));
		const scope = await options.adapter.prepare();
		// A machine whose ending could not be confirmed may still be on the network, so it is left.
		let ended = true;
		const own: RunContext = {
			...context,
			unended: (reason) => {
				ended = false;
				context.unended(reason);
			},
		};
		let failure: { readonly error: unknown } | undefined;
		let result: WorkspaceTree | undefined;
		try {
			for (const [index, command] of context.recipe.prepare.entries()) {
				const run = await runBounded(scope, prepared, command, reach, resolved({}, context.size), own);
				if (run.bound !== null || run.exitCode !== 0 || run.error !== undefined)
					throw new WorkspaceError(
						"refused",
						`prepare command ${index + 1} of ${context.recipe.prepare.length} ${run.bound === null ? `exited ${run.exitCode ?? run.signal}` : `passed its ${run.bound} limit`}${run.error === undefined ? "" : `, and ${run.error}`}`,
						{ imageText: toolText(run.output.slice(-2048)) },
					);
			}
			result = keep === undefined ? prepared : await Workspace.#keep(prepared, keep, key, context);
		} catch (error) {
			failure = { error };
		} finally {
			const closing = ended ? await scope.close().then(() => undefined, message) : undefined;
			if (closing !== undefined)
				failure = {
					error:
						failure === undefined
							? new WorkspaceError("unavailable", closing)
							: followed(failure.error, `, and ${closing}`),
				};
		}
		if (failure !== undefined) throw failure.error;
		return result!;
	}

	// Publishes what prepare left under its key, and returns the kept result.
	static async #keep(
		prepared: WorkspaceTree,
		keep: string,
		key: string,
		{ freeSpace, size }: Pick<RunContext, "freeSpace" | "size">,
	): Promise<WorkspaceTree> {
		await mkdir(keep, { recursive: true, mode: 0o700 });
		const own = ownedFolder(workspaceFolders.staging, keep);
		try {
			const staging = await prepared.clone(join(own, "tree"), roomAt(keep, freeSpace, size));
			// Another review may have kept the same result first; its copy answers the same request.
			await rename(staging.path, join(keep, key)).catch(() => {});
		} finally {
			await WorkspaceTree.at(own).remove();
		}
		return WorkspaceTree.at(join(keep, key));
	}

	/** The bytes of the disk under `path` that an unprivileged user may still write. */
	static async freeSpace(path: string): Promise<number> {
		const found = await statfs(path);
		return found.bavail * found.bsize;
	}

	/** Whether a workspace can open here for `recipe`, by opening an empty one and running `true` in it. */
	static async availability(recipe: WorkspaceRecipe, adapter: WorkspaceAdapter): Promise<WorkspaceAvailability> {
		try {
			const workspace = await Workspace.open({
				recipe: { image: recipe.image, prepare: [] },
				adapter,
				writer: { trusted: true, by: "reviewer" },
				trustWriters: true,
			});
			let run: WorkspaceRun;
			let cleanup!: WorkspaceCleanup;
			try {
				run = await workspace.run("true", { timeout: 60_000 });
			} finally {
				cleanup = await workspace.close();
			}
			if (run.error !== undefined) return { available: false, reason: run.error };
			if (run.exitCode !== 0 || run.bound !== null) {
				const output = run.output.trim();
				return {
					available: false,
					reason: `\`true\` ${run.bound === null ? `exited ${run.exitCode}` : `passed its ${run.bound} limit`}`,
					...(output === "" ? {} : { output }),
				};
			}
			if (!cleanup.removed)
				return { available: false, reason: `its scratch could not be removed: ${cleanup.reason}` };
			const prepare = recipe.prepare.length === 0 ? undefined : adapter.unprepared;
			return prepare === undefined ? { available: true } : { available: false, reason: prepare };
		} catch (error) {
			if (error instanceof WorkspaceError) return { available: false, reason: error.plain, output: error.imageText };
			return { available: false, reason: message(error) };
		}
	}

	/** The copy's path on the host, which commands see as their working directory. */
	get path(): string {
		return this.#copy.path;
	}

	/** Whether no command has run in this copy since it was made. */
	get clean(): boolean {
		return this.#fresh;
	}

	#usable(): void {
		if (this.#closed) throw new WorkspaceError("closed", "the workspace is closed");
		if (this.#broken !== undefined)
			throw new WorkspaceError(
				"unavailable",
				`the workspace takes no more commands and touches nothing of its copy, since one may still run: ${this.#broken}`,
			);
		if (this.#busy !== undefined) throw new WorkspaceError("invalid", "a workspace runs one command at a time");
	}

	// Runs `work` as the workspace's one operation, which close waits for before it removes anything.
	async #exclusive<T>(work: () => Promise<T>): Promise<T> {
		this.#usable();
		let release!: () => void;
		this.#busy = new Promise<void>((resolve) => {
			release = resolve;
		});
		try {
			return await work();
		} finally {
			this.#busy = undefined;
			release();
		}
	}

	/** Writes named files into the copy, only before any command has run in it. */
	async write(files: readonly WorkspaceFile[]): Promise<void> {
		this.#usable();
		if (!this.#fresh)
			throw new WorkspaceError("refused", "a workspace takes named files only before any command has run in it");
		if (
			files.length > workspaceLimits.files ||
			files.reduce((sum, file) => sum + file.bytes.length, 0) > workspaceLimits.fileBytes
		)
			throw new WorkspaceError(
				"invalid",
				`a write takes at most ${workspaceLimits.files} files of ${workspaceLimits.fileBytes} bytes together`,
			);
		await this.#exclusive(async () => {
			try {
				await this.#copy.write(files);
			} finally {
				// A write that failed part-way may have written some of the files, so each name counts as written.
				this.#written.push(...files.map((file) => file.name));
			}
		});
	}

	/** Reads at most `limit` bytes of the regular file `name` in the copy. */
	async read(name: string, limit: number = workspaceLimits.read): Promise<WorkspaceRead> {
		this.#usable();
		if (!Number.isSafeInteger(limit) || limit < 0 || limit > workspaceLimits.read)
			throw new WorkspaceError("invalid", `a read takes from 0 to ${workspaceLimits.read} bytes`);
		return this.#exclusive(() => this.#copy.read(name, limit));
	}

	/** Runs `command` in the copy, within its limits, and ends everything it started once it ends. */
	async run(command: string, limits: WorkspaceRunLimits = {}): Promise<WorkspaceRun> {
		this.#usable();
		validCommand(command);
		const bounds = resolved(limits, this.#size);
		return this.#exclusive(async () => {
			const clean = this.#fresh;
			const written = [...this.#written];
			this.#fresh = false;
			try {
				const run = await runBounded(this.#adapter, this.#copy, command, "none", bounds, {
					recipe: this.#recipe,
					freeSpace: this.#freeSpace,
					interval: this.#interval,
					size: this.#size,
					started: (halt) => {
						this.#halt = halt;
					},
					unended: (reason) => {
						this.#broken ??= reason;
					},
				});
				return { command, ...run, clean, written };
			} finally {
				this.#halt = undefined;
			}
		});
	}

	/** Returns the workspace to the pristine tree: a fresh copy at a fresh path, and the old one removed. */
	async reset(): Promise<void> {
		await this.#exclusive(async () => {
			const old = this.#copy;
			this.#copies += 1;
			this.#copy = await this.#basis.clone(
				join(this.#scratch, `copy-${this.#copies}`),
				roomAt(this.#scratch, this.#freeSpace, this.#size),
			);
			this.#fresh = true;
			this.#written = [];
			const removed = await old.remove();
			if (!removed.removed)
				throw new WorkspaceError("refused", `the old copy is left at ${removed.leftover}: ${removed.reason}`);
		});
	}

	/**
	 * Ends a running command, waits for the operation under way, then removes the workspace's scratch, once. Every call,
	 * at once or later, gets the one result. After an ending Melian could not confirm, it removes nothing and returns the
	 * scratch's path with the reason. It never throws, so it cannot replace a command's result.
	 */
	close(): Promise<WorkspaceCleanup> {
		this.#closing ??= this.#close();
		return this.#closing;
	}

	async #close(): Promise<WorkspaceCleanup> {
		this.#closed = true;
		await this.#halt?.();
		await this.#busy;
		if (this.#broken !== undefined)
			return {
				removed: false,
				leftover: this.#scratch,
				reason: `nothing was removed, since a command may still run: ${this.#broken}`,
			};
		return WorkspaceTree.at(this.#scratch).remove();
	}
}

// Each limit, its default where none is given, checked against its bound before anything runs.
function resolved(limits: WorkspaceRunLimits, size: number): { timeout: number; output: number; size: number } {
	return {
		timeout: bounded("timeout", limits.timeout, workspaceLimits.timeout),
		output: bounded("output", limits.output, workspaceLimits.output),
		size: bounded("size", limits.size ?? size, workspaceLimits.size),
	};
}

// Runs one command in `tree` through `starter`, ending it at the first bound it passes, and always once it ends.
async function runBounded(
	starter: CommandStarter,
	tree: WorkspaceTree,
	command: string,
	reach: NetworkReach,
	limits: { timeout: number; output: number; size: number },
	context: RunContext,
): Promise<Bounded> {
	const { timeout, output: outputLimit, size: sizeLimit } = limits;
	const chunks: Buffer[] = [];
	let size = 0;
	let truncated = false;
	let reached: WorkspaceBound | null = null;
	let started: AdapterCommand | undefined;
	// A command whose ending failed may never report its own end, so the run stops waiting for it.
	let abandon!: () => void;
	const abandoned = new Promise<AdapterExit>((resolve) => {
		abandon = () => resolve({ exitCode: null, signal: null });
	});
	// Ends the command early. An ending that fails is reported at once, and the run stops waiting for the command.
	const halt = async () => {
		await started?.end().catch((failure: unknown) => {
			context.unended(message(failure));
			abandon();
		});
	};
	const stop = (at: WorkspaceBound) => {
		reached ??= at;
		void halt();
	};
	started = starter.start({ directory: tree.path, command, image: context.recipe.image, reach }, (chunk) => {
		if (truncated) return;
		const room = outputLimit - size;
		if (chunk.length > room) {
			chunks.push(chunk.subarray(0, room));
			size = outputLimit;
			truncated = true;
			stop("output");
			return;
		}
		chunks.push(chunk);
		size += chunk.length;
	});
	context.started?.(halt);
	// Output can pass its limit before start returns, while there is nothing yet to end.
	if (reached !== null) stop(reached);
	const timer = setTimeout(() => stop("time"), timeout);
	// One reading at a time; the run awaits the last one in flight, then takes one more after the command exits, so a
	// command that fills its copy and exits before the first interval still meets its bounds.
	let measuring: Promise<void> | undefined;
	const measure = async () => {
		try {
			if ((await tree.usage()) > sizeLimit) stop("size");
			else if ((await context.freeSpace(tree.path)) < workspaceLimits.floor) stop("space");
		} catch {
			// A workspace whose size cannot be read is past its size limit, as far as Melian can tell.
			stop("size");
		}
	};
	const watch = setInterval(() => {
		measuring ??= measure().finally(() => {
			measuring = undefined;
		});
	}, context.interval);
	let exit: AdapterExit;
	try {
		exit = await Promise.race([started.wait(), abandoned]);
	} catch (failure) {
		const ending = await started.end().then(
			() => undefined,
			(problem: unknown) => message(problem),
		);
		if (ending === undefined) throw failure;
		context.unended(ending);
		throw followed(failure, `, and ${ending}`);
	} finally {
		clearTimeout(timer);
		clearInterval(watch);
	}
	// The machine ends before the last reading, so no reading, each bounded by its deadline, can delay the ending; and
	// after an ending that failed, nothing reads the copy.
	let error: string | undefined;
	try {
		await started.end();
	} catch (failure) {
		error = message(failure);
		context.unended(error);
	}
	await measuring;
	if (error === undefined) await measure();
	const bytes = Buffer.concat(chunks);
	const output = new TextDecoder().decode(truncated ? bytes.subarray(0, completeUtf8(bytes)) : bytes);
	return {
		exitCode: exit.exitCode,
		signal: exit.signal,
		output,
		truncated,
		bound: reached,
		...(error === undefined ? {} : { error }),
	};
}
