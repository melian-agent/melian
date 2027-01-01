import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { platform as hostPlatform } from "node:os";
import { basename, dirname, isAbsolute } from "node:path";
import { Owner } from "@melian-agent/core";
import { ContainerCommand, type ToolProcess, type ToolResult } from "./container-command.ts";
import {
	type AdapterCommand,
	type AdapterRequest,
	type NetworkReach,
	type PrepareScope,
	type WorkspaceAdapter,
	WorkspaceError,
	type WorkspaceRecipe,
} from "./workspace.ts";
import { type LeftCommand, ownedName, ownerLabel, workspaceFolders } from "./workspace-sweep.ts";

export type { ToolProcess, ToolResult } from "./container-command.ts";

/**
 * The fixed shape of a command's machine under Apple's `container` tool. Every command runs in a machine of its own,
 * which Melian kills by name when the command ends, so nothing a command started outlives it.
 */
export const containerSettings = {
	/**
	 * Where Apple's installer puts the tool, then where Homebrew links it. A fixed list, never PATH, which the host's
	 * environment decides.
	 */
	paths: ["/usr/local/bin/container", "/opt/homebrew/bin/container"],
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

// Every name the adapter gives what it makes, a caller's own included. The tool takes a machine's and a network's name
// as its ID, and no name of this form can read as one of the tool's options.
const given = { machine: /^melian-ws-[a-z0-9-]{1,64}$/, network: /^melian-prepare-[a-z0-9-]{1,64}$/ };

/** A prepare network the tool still lists, and the machines on it. */
export interface PrepareLeftover {
	readonly network: string;
	readonly machines: readonly string[];
}

type ListedEntry = { readonly id: string; readonly configuration?: unknown };

// Each entry's ID from one of the tool's JSON listings; anything else is no listing.
function listedEntries(result: ToolResult, what: string): ListedEntry[] {
	if (result.code !== 0) throw new Error(`the tool could not list ${what}: ${result.stderr.trim()}`);
	const entries: unknown = JSON.parse(result.stdout);
	if (!Array.isArray(entries) || !entries.every((entry) => typeof entry?.id === "string"))
		throw new Error(`the tool's list of ${what} is not a list of entries with IDs`);
	return entries;
}

// What a machine mounts from this Mac, or `undefined` when the tool does not say.
function mountedBy(entry: ListedEntry): unknown[] | undefined {
	const mounts = (entry.configuration as { mounts?: unknown } | null | undefined)?.mounts;
	if (!Array.isArray(mounts)) return undefined;
	return mounts.map((each) => each?.source).filter((source) => source !== "tmpfs");
}

function runOf(folder: string): string | undefined {
	return folder.startsWith(workspaceFolders.workspace) ? folder.slice(workspaceFolders.workspace.length) : undefined;
}

// The owners of a machine with a name of Melian's: the one whose workspace folder holds the copy it mounts, and mounts
// alone, as Melian's own do. Any other mount gives an empty name, which is no owner, and no mount gives none.
function ownersOf(entry: ListedEntry): string[] {
	const sources = mountedBy(entry) ?? [""];
	if (sources.length === 0) return [];
	const [source, ...others] = sources;
	return [(typeof source === "string" && others.length === 0 ? runOf(basename(dirname(source))) : undefined) ?? ""];
}

// The runs whose folders a machine of any other name can write, with an empty name where the tool does not say.
function writtenBy(entry: ListedEntry): string[] {
	return (mountedBy(entry) ?? [undefined]).flatMap((source) => {
		if (typeof source !== "string") return [""];
		return source.split("/").flatMap((part) => {
			const run = runOf(part) ?? "";
			return Owner.parse(run) === undefined ? [] : [run];
		});
	});
}

// The owner that a network's label names, or empty when it names none.
function labelled(entry: ListedEntry): string {
	const configuration = entry.configuration as { labels?: Record<string, unknown> | null } | null | undefined;
	const owner = configuration?.labels?.[ownerLabel];
	return typeof owner === "string" ? owner : "";
}

export interface ContainerAdapterOptions {
	/** Where to look for the tool, in place of {@link containerSettings}' fixed list. */
	readonly paths?: readonly string[];
	readonly platform?: string;
	/** Runs the tool with `args` to completion. */
	readonly call?: (tool: string, args: readonly string[], timeout: number) => Promise<ToolResult>;
	/** Starts the tool with `args`, its output on pipes. */
	readonly spawn?: (tool: string, args: readonly string[]) => ToolProcess;
	/** Names each command's machine; every name starts `melian-ws-`, and none may come twice. */
	readonly name?: () => string;
	/** Names each prepare's network; every name starts `melian-prepare-`, and none may come twice. */
	readonly network?: () => string;
	readonly grace?: number;
}

// The tool runs with no variable of the reviewer's, so none can reach a machine: `--env NAME` without a value would
// copy the host's, and Melian never passes one.
export function called(tool: string, args: readonly string[], timeout: number): Promise<ToolResult> {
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
	readonly outlives = true;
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
		const networks = await this.#networks(tool);
		const machines = await this.#machines(tool);
		// The tool lists a machine with no network as `networks: []`, so a machine whose networks cannot be read could be on
		// any of them, and reading it as on none would call a network in use empty.
		const attached = machines.map((machine) => {
			const names = (machine.configuration as { networks?: unknown } | null | undefined)?.networks;
			if (!Array.isArray(names) || !names.every((each) => typeof each?.network === "string"))
				throw new Error("the tool's list of its machines names a machine whose networks Melian cannot read");
			return { id: machine.id, networks: names.map((each) => each.network as string) };
		});
		return networks
			.map((entry) => entry.id)
			.filter((id) => id.startsWith("melian-prepare-"))
			.map((network) => ({
				network,
				machines: attached.filter((machine) => machine.networks.includes(network)).map((machine) => machine.id),
			}));
	}

	/**
	 * Every machine that may write a run's folder, then every prepare network, since the tool deletes no network a machine
	 * is on. Only a machine with a name of Melian's can be ended; another's is listed for the folder it mounts. A network
	 * the tool still lists may have a machine on it that the tool is still making and does not list yet, so the networks
	 * are read first. Networks that cannot be listed leave an entry that names no owner. Rejects when the tool cannot say
	 * which machines there are.
	 */
	async left(): Promise<readonly LeftCommand[]> {
		const tool = this.#tool;
		if (tool === undefined) throw new Error("there is no container tool to ask");
		const networks = await this.#networks(tool).catch(() => undefined);
		const machines = await this.#machines(tool);
		const unended = (owner: string): LeftCommand => ({ owner, end: async () => {} });
		const left = (owner: string, ...args: readonly string[]): LeftCommand => ({
			owner,
			end: async () => {
				await this.#call(tool, args, containerSettings.callTimeout);
			},
		});
		return [
			...machines.flatMap((entry) =>
				given.machine.test(entry.id)
					? ownersOf(entry).map((owner) => left(owner, "delete", "--force", entry.id))
					: writtenBy(entry).map(unended),
			),
			...(networks?.filter((entry) => given.network.test(entry.id)) ?? []).map((entry) =>
				left(labelled(entry), "network", "delete", entry.id),
			),
			...(networks === undefined ? [unended("")] : []),
		];
	}

	async #machines(tool: string): Promise<ListedEntry[]> {
		return listedEntries(
			await this.#call(tool, ["ls", "-a", "--format", "json"], containerSettings.callTimeout),
			"its machines",
		);
	}

	async #networks(tool: string): Promise<ListedEntry[]> {
		return listedEntries(
			await this.#call(tool, ["network", "list", "--format", "json"], containerSettings.callTimeout),
			"its networks",
		);
	}

	/**
	 * Creates a network of the prepare's own, labelled with its owner, and refuses one whose name exists: a network
	 * Melian did not make is never adopted.
	 */
	async prepare(): Promise<PrepareScope> {
		const tool = this.#tool;
		if (tool === undefined) throw new WorkspaceError("unavailable", this.#reason ?? "no container tool");
		const network = this.#network();
		if (!given.network.test(network))
			throw new WorkspaceError("invalid", `${network} is not a name Melian gives a network`);
		const created = await this.#call(
			tool,
			["network", "create", "--label", `${ownerLabel}=${ownedName() ?? "unknown"}`, network],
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
				const networks = await this.#networks(tool).catch(() => undefined);
				if (networks?.some((entry) => entry.id === network) !== false)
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
		if (!given.machine.test(name))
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
			ending: {
				noun: "machine",
				tool: "container tool",
				grace: this.#grace,
				kills: containerSettings.kills,
				launchText: containerSettings.launchText,
				// A call the tool answers with "not found" found nothing left to end.
				gone: (result) => result.code === 0 || result.stderr.includes("notFound"),
				kill: (what) =>
					this.#call(
						tool,
						what === "kill" ? ["kill", name] : ["delete", "--force", name],
						containerSettings.callTimeout,
					),
			},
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
