import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { platform as hostPlatform } from "node:os";
import { isAbsolute } from "node:path";
import type { Readable } from "node:stream";
import {
	type AdapterCommand,
	type AdapterExit,
	type AdapterRequest,
	type NetworkReach,
	type PrepareScope,
	type WorkspaceAdapter,
	WorkspaceError,
	type WorkspaceRecipe,
	workspaceLimits,
} from "./workspace.ts";

/**
 * The fixed shape of a command's machine under Apple's `container` tool. Every command runs in a machine of its own,
 * which Melian kills by name when the command ends, so nothing a command started outlives it.
 */
export const containerSettings = {
	/** Where Apple's installer puts the tool. A fixed list, never PATH, which the host's environment decides. */
	paths: ["/usr/local/bin/container"],
	/** The unprivileged user a command runs as, so the process limit binds: the kernel exempts root from it. */
	user: "1000",
	processes: 512,
	memory: "4G",
	cpus: "4",
	/** Where the workspace copy is mounted, and the command's working directory. */
	mount: "/work",
	/** The machine's root is read-only; this is its one writable directory beside the mount, in the machine's memory. */
	home: "/tmp",
	/** How long one call to the tool, such as a kill, may take. */
	callTimeout: 30_000,
	/** How long the client may take to exit after a kill before Melian kills again. */
	grace: 2_000,
	/** How many kills Melian sends before it says the machine did not stop. */
	kills: 5,
	/** The most bytes of the tool's own text Melian keeps from a command that never started. */
	launchText: 65_536,
	/** The exact form of the names the adapter gives a machine and a prepare network when its caller names none. */
	made: { machine: /^melian-ws-[0-9a-f]{16}$/, network: /^melian-prepare-[0-9a-f]{16}$/ },
} as const;

/** A prepare network the tool still lists, and the machines on it. */
export interface PrepareLeftover {
	readonly network: string;
	readonly machines: readonly string[];
}

// Each entry's ID from one of the tool's JSON listings; anything else is no listing.
function listedEntries(result: ToolResult, what: string): Record<string, unknown>[] {
	if (result.code !== 0) throw new Error(`the tool could not list ${what}: ${result.stderr.trim()}`);
	const entries: unknown = JSON.parse(result.stdout);
	if (!Array.isArray(entries) || !entries.every((entry) => typeof entry?.id === "string"))
		throw new Error(`the tool's list of ${what} is not a list of entries with IDs`);
	return entries;
}

/** What one call to the tool returned. */
export interface ToolResult {
	readonly code: number;
	readonly stdout: string;
	readonly stderr: string;
}

/** A started client of the tool, as much of a child process as the adapter reads. */
export interface ToolProcess {
	readonly stdout: Readable | null;
	readonly stderr: Readable | null;
	once(event: "close", listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
	once(event: "error", listener: (error: Error) => void): unknown;
}

export interface ContainerAdapterOptions {
	/** Where to look for the tool, in place of {@link containerSettings}' fixed list. */
	readonly paths?: readonly string[];
	readonly platform?: string;
	/** Runs the tool with `args` to completion. */
	readonly call?: (tool: string, args: readonly string[], timeout: number) => Promise<ToolResult>;
	/** Starts the tool with `args`, its output on pipes. */
	readonly spawn?: (tool: string, args: readonly string[]) => ToolProcess;
	/** Names each command's machine; every name starts `melian-ws-`. */
	readonly name?: () => string;
	/** Names each prepare's network; every name starts `melian-prepare-`. */
	readonly network?: () => string;
	readonly grace?: number;
}

// The tool runs with no variable of the reviewer's, so none can reach a machine: `--env NAME` without a value would
// copy the host's, and Melian never passes one.
function called(tool: string, args: readonly string[], timeout: number): Promise<ToolResult> {
	return new Promise((resolve) => {
		execFile(tool, args, { env: {}, timeout, maxBuffer: 1_048_576 }, (error, stdout, stderr) => {
			const code = error === null ? 0 : typeof error.code === "number" ? error.code : 1;
			resolve({ code, stdout, stderr });
		});
	});
}

function spawned(tool: string, args: readonly string[]): ToolProcess {
	return spawn(tool, args, { env: {}, stdio: ["ignore", "pipe", "pipe"] });
}

// A call the tool answers with "not found" found nothing left to end, which is what ending wants.
function gone(result: ToolResult): boolean {
	return result.code === 0 || result.stderr.includes("notFound");
}

/**
 * Apple's `container` tool as a workspace adapter, for macOS. Each command runs in a Linux machine of its own with only
 * the workspace copy mounted, no network, an unprivileged user, no capabilities, a read-only root and a process limit,
 * and the image's own environment with `HOME` set to `/tmp`; nothing of the host's environment reaches it. The one
 * exception is a prepare command, whose machine joins its prepare's own network, which reaches the internet, the host
 * and its local network. Ending a command kills its machine by name, never by a signal to the client, which would
 * leave the command running inside.
 */
export class ContainerAdapter implements WorkspaceAdapter {
	readonly kind: string;
	/**
	 * Every network the tool 1.7.1 gives reaches the host through its gateway and the host's LAN address, as measured on
	 * 2026-12-12. The maintainer accepted that for prepare on 2026-12-13.
	 */
	readonly reach: NetworkReach = "internet-and-host";
	readonly #tool: string | undefined;
	readonly #reason: string | undefined;
	readonly #call: (tool: string, args: readonly string[], timeout: number) => Promise<ToolResult>;
	readonly #spawn: (tool: string, args: readonly string[]) => ToolProcess;
	readonly #name: () => string;
	readonly #network: () => string;
	readonly #grace: number;

	private constructor(
		kind: string,
		tool: string | undefined,
		reason: string | undefined,
		options: ContainerAdapterOptions,
	) {
		this.kind = kind;
		this.#tool = tool;
		this.#reason = reason;
		this.#call = options.call ?? called;
		this.#spawn = options.spawn ?? spawned;
		this.#name = options.name ?? (() => `melian-ws-${randomBytes(8).toString("hex")}`);
		this.#network = options.network ?? (() => `melian-prepare-${randomBytes(8).toString("hex")}`);
		this.#grace = options.grace ?? containerSettings.grace;
	}

	/** Finds the tool and its version. An adapter that found none opens no workspace, and says why. */
	static async find(options: ContainerAdapterOptions = {}): Promise<ContainerAdapter> {
		if ((options.platform ?? hostPlatform()) !== "darwin")
			return new ContainerAdapter("container", undefined, "the container adapter runs on macOS", options);
		const paths = options.paths ?? containerSettings.paths;
		const tool = paths.find((path) => existsSync(path));
		if (tool === undefined)
			return new ContainerAdapter(
				"container",
				undefined,
				`Apple's container tool is not at ${paths.join(" or ")}`,
				options,
			);
		const version = await (options.call ?? called)(tool, ["--version"], containerSettings.callTimeout);
		const found = /version (\d+\.\d+\.\d+)/.exec(version.stdout)?.[1];
		if (version.code !== 0 || found === undefined)
			return new ContainerAdapter("container", undefined, `${tool} --version did not name a version`, options);
		return new ContainerAdapter(`container ${found}`, tool, undefined, options);
	}

	async unavailable(recipe: WorkspaceRecipe): Promise<string | undefined> {
		if (this.#tool === undefined) return this.#reason;
		const status = await this.#call(this.#tool, ["system", "status"], containerSettings.callTimeout);
		if (status.code !== 0) return "the container service is not running; start it with `container system start`";
		const image = await this.#call(this.#tool, ["image", "inspect", recipe.image], containerSettings.callTimeout);
		if (image.code !== 0)
			return `the image ${recipe.image} is not on this machine; pull it with \`container image pull ${recipe.image}\``;
		return undefined;
	}

	start(request: AdapterRequest, output: (chunk: Buffer) => void): AdapterCommand {
		return this.#launch(request, output, "none");
	}

	/**
	 * The prepare networks the tool still lists, each with the machines on it, or `undefined` where there is no tool to
	 * ask. A crash mid-prepare leaves both. Creates and deletes nothing; throws when the tool cannot say.
	 */
	async leftovers(): Promise<readonly PrepareLeftover[] | undefined> {
		const tool = this.#tool;
		if (tool === undefined) return undefined;
		const networks = listedEntries(
			await this.#call(tool, ["network", "list", "--format", "json"], containerSettings.callTimeout),
			"its networks",
		);
		const machines = listedEntries(
			await this.#call(tool, ["ls", "-a", "--format", "json"], containerSettings.callTimeout),
			"its machines",
		);
		// The tool lists a machine with no network as `networks: []`, so a machine whose networks cannot be read could be on
		// any of them, and reading it as on none would call a network in use empty.
		const attached = machines.map((machine) => {
			const names = (machine.configuration as { networks?: unknown } | null | undefined)?.networks;
			if (!Array.isArray(names) || !names.every((each) => typeof each?.network === "string"))
				throw new Error("the tool's list of its machines names a machine whose networks Melian cannot read");
			return { id: machine.id as string, networks: names.map((each) => each.network as string) };
		});
		return networks
			.map((entry) => entry.id as string)
			.filter((id) => id.startsWith("melian-prepare-"))
			.map((network) => ({
				network,
				machines: attached.filter((machine) => machine.networks.includes(network)).map((machine) => machine.id),
			}));
	}

	/**
	 * Creates a network of the prepare's own, labelled with its owner, and refuses one whose name exists: a network
	 * Melian did not make is never adopted.
	 */
	async prepare(): Promise<PrepareScope> {
		const tool = this.#tool;
		if (tool === undefined) throw new WorkspaceError("unavailable", this.#reason ?? "no container tool");
		const network = this.#network();
		if (!/^melian-prepare-[a-z0-9-]{1,64}$/.test(network))
			throw new WorkspaceError("invalid", `${network} is not a name Melian gives a network`);
		const owner = `melian.owner=${process.pid}@${Math.trunc(performance.timeOrigin)}`;
		const created = await this.#call(
			tool,
			["network", "create", "--label", owner, network],
			containerSettings.callTimeout,
		);
		if (created.code !== 0)
			throw new WorkspaceError(
				"unavailable",
				`the prepare network ${network} could not be created: ${created.stderr.trim()}`,
			);
		return new ContainerPrepare(
			(request, output) => {
				if (request.reach !== this.reach)
					throw new WorkspaceError(
						"unavailable",
						`a prepare network here reaches ${this.reach}, not ${request.reach}`,
					);
				return this.#launch(request, output, network);
			},
			async () => {
				const deleted = await this.#call(tool, ["network", "delete", network], containerSettings.callTimeout);
				if (deleted.code === 0) return;
				// The tool prints the same failure for a network already gone as for one in use, so the listing decides.
				const listing = await this.#call(
					tool,
					["network", "list", "--format", "json"],
					containerSettings.callTimeout,
				);
				const listed = (() => {
					try {
						return listedEntries(listing, "its networks").some((entry) => entry.id === network);
					} catch {
						return true;
					}
				})();
				if (listed)
					throw new Error(
						`the prepare network ${network} could not be deleted: ${deleted.stderr.trim()}; delete it with \`container network delete ${network}\``,
					);
			},
		);
	}

	#launch(request: AdapterRequest, output: (chunk: Buffer) => void, network: string): AdapterCommand {
		const tool = this.#tool;
		if (tool === undefined) throw new WorkspaceError("unavailable", this.#reason ?? "no container tool");
		if (network === "none" && request.reach !== "none")
			throw new WorkspaceError("unavailable", `a command after prepare has no network, not ${request.reach}`);
		// The mount's option list splits on commas and equals signs, so a path holding one would name another mount.
		if (!isAbsolute(request.directory) || /[,=\n]/.test(request.directory))
			throw new WorkspaceError("invalid", `the workspace's path ${request.directory} cannot be mounted`);
		const name = this.#name();
		if (!/^melian-ws-[a-z0-9-]{1,64}$/.test(name))
			throw new WorkspaceError("invalid", `${name} is not a name Melian gives a machine`);
		const marker = randomBytes(16).toString("hex");
		const { user, processes, memory, cpus, mount, home } = containerSettings;
		const args = [
			"run",
			"--rm",
			"--name",
			name,
			"--progress",
			"none",
			"--network",
			network,
			"--uid",
			user,
			"--gid",
			user,
			"--cap-drop",
			"ALL",
			"--read-only",
			"--tmpfs",
			home,
			"--ulimit",
			`nproc=${processes}:${processes}`,
			"--memory",
			memory,
			"--cpus",
			cpus,
			"--mount",
			`type=bind,source=${request.directory},target=${mount}`,
			"--workdir",
			mount,
			"--env",
			`HOME=${home}`,
			"--entrypoint",
			"/bin/sh",
			request.image,
			"-c",
			// The marker's line says the command started: the tool's own failure to start a machine exits non-zero too.
			'printf "%s\\n" "$0" && exec /bin/sh -c "$1"',
			marker,
			request.command,
		];
		return new ContainerCommand(this.#spawn(tool, args), {
			name,
			marker,
			output,
			grace: this.#grace,
			kill: (what) =>
				this.#call(
					tool,
					what === "kill" ? ["kill", name] : ["delete", "--force", name],
					containerSettings.callTimeout,
				),
		});
	}
}

// One prepare's network. Its commands start on it, and close deletes it.
class ContainerPrepare implements PrepareScope {
	readonly #launch: (request: AdapterRequest, output: (chunk: Buffer) => void) => AdapterCommand;
	readonly #remove: () => Promise<void>;

	constructor(
		launch: (request: AdapterRequest, output: (chunk: Buffer) => void) => AdapterCommand,
		remove: () => Promise<void>,
	) {
		this.#launch = launch;
		this.#remove = remove;
	}

	start(request: AdapterRequest, output: (chunk: Buffer) => void): AdapterCommand {
		return this.#launch(request, output);
	}

	close(): Promise<void> {
		return this.#remove();
	}
}

// One command's machine. Output before the marker's line is the tool's own; after it, the command's.
class ContainerCommand implements AdapterCommand {
	readonly #name: string;
	readonly #exit: Promise<AdapterExit>;
	readonly #closed: Promise<boolean>;
	readonly #kill: (what: "kill" | "delete") => Promise<ToolResult>;
	readonly #grace: number;
	readonly #process: ToolProcess;
	#ending: Promise<void> | undefined;

	constructor(
		process: ToolProcess,
		options: {
			name: string;
			marker: string;
			output: (chunk: Buffer) => void;
			grace: number;
			kill: (what: "kill" | "delete") => Promise<ToolResult>;
		},
	) {
		this.#name = options.name;
		this.#kill = options.kill;
		this.#grace = options.grace;
		this.#process = process;
		const expected = Buffer.from(`${options.marker}\n`);
		let head = Buffer.alloc(0);
		let started = false;
		let early: Buffer[] = [];
		let launch = Buffer.alloc(0);
		const keep = (chunk: Buffer) => {
			launch = Buffer.concat([launch, chunk]).subarray(0, containerSettings.launchText);
		};
		process.stdout?.on("data", (chunk: Buffer) => {
			if (started) return options.output(chunk);
			head = Buffer.concat([head, chunk]);
			if (head.length < expected.length && expected.subarray(0, head.length).equals(head)) return;
			if (head.subarray(0, expected.length).equals(expected)) {
				started = true;
				for (const each of early) options.output(each);
				early = [];
				const rest = head.subarray(expected.length);
				if (rest.length > 0) options.output(rest);
				return;
			}
			keep(head);
			head = Buffer.alloc(0);
		});
		// The command's standard error can arrive before its standard output's marker, so it waits for the marker.
		process.stderr?.on("data", (chunk: Buffer) => {
			if (started) return options.output(chunk);
			// Past the largest output limit a workspace takes, the workspace cuts the output anyway.
			if (early.reduce((sum, each) => sum + each.length, 0) <= workspaceLimits.output.max) early.push(chunk);
		});
		this.#exit = new Promise<AdapterExit>((resolve, reject) => {
			process.once("error", (error) =>
				reject(new WorkspaceError("unavailable", `the container tool did not start: ${error.message}`)),
			);
			process.once("close", (code, signal) => {
				if (started) return resolve({ exitCode: code, signal });
				const text = Buffer.concat([launch, head, ...early])
					.subarray(0, containerSettings.launchText)
					.toString("utf8")
					.trim();
				reject(new WorkspaceError("unavailable", `the command never started${text === "" ? "" : `: ${text}`}`));
			});
		});
		this.#closed = this.#exit.then(
			() => true,
			() => true,
		);
	}

	wait(): Promise<AdapterExit> {
		return this.#exit;
	}

	end(): Promise<void> {
		this.#ending ??= this.#end();
		return this.#ending;
	}

	// A kill sent before the tool has made the machine finds nothing, and the machine then starts, so Melian kills again
	// until the client exits, which it does once its machine is gone.
	async #end(): Promise<void> {
		let failure = "";
		for (let attempt = 0; attempt < containerSettings.kills; attempt++) {
			const killed = await this.#kill("kill");
			if (!gone(killed)) failure = killed.stderr.trim();
			const exited = await Promise.race([
				this.#closed,
				new Promise<false>((resolve) => setTimeout(() => resolve(false), this.#grace).unref()),
			]);
			if (exited) {
				const deleted = await this.#kill("delete");
				if (!gone(deleted))
					throw new Error(`the machine ${this.#name} could not be deleted: ${deleted.stderr.trim()}`);
				return;
			}
		}
		this.#process.stdout?.destroy();
		this.#process.stderr?.destroy();
		throw new Error(
			`the machine ${this.#name} did not stop after ${containerSettings.kills} kills${failure === "" ? "" : `: ${failure}`}`,
		);
	}
}
