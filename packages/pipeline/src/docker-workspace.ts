import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, rmSync } from "node:fs";
import { lchown, lstat, mkdir, readdir, rm } from "node:fs/promises";
import { platform as hostPlatform } from "node:os";
import { isAbsolute, join } from "node:path";
import { ContainerCommand, type ContainerEnding, type ToolProcess, type ToolResult } from "./container-command.ts";
import { type RunscCause, RunscRuntime } from "./docker-runsc.ts";
import {
	type AdapterCommand,
	type AdapterExit,
	type AdapterRequest,
	type NetworkReach,
	type PrepareScope,
	type WorkspaceAdapter,
	WorkspaceError,
	type WorkspaceRecipe,
} from "./workspace.ts";
import { type ToolText, toolText } from "./workspace-files.ts";
import { type LeftCommand, ownedFolder, ownedName, ownerLabel, workspaceFolders } from "./workspace-sweep.ts";

const gib = 1024 ** 3;

// The fixed shape of a command's container under Docker on gVisor. Every command runs in a container of its own, which
// Melian kills by name when the command ends, so nothing a command started outlives it.
export const dockerSettings = {
	// Where Docker's packages put the client. A fixed list, never PATH, which the host's environment decides.
	paths: ["/usr/bin/docker", "/usr/local/bin/docker"],
	// The kernel check's image, named by digest, never the base's: the official busybox 1.37.0, by the maintainer's
	// choice of 2026-12-21, as the decision of 2026-12-20 records.
	checkImage: "busybox@sha256:5b0da975d434fb4475a57a353c505122dffbe8b066b7414a3a4391e20bc41028",
	// The user a root Melian gives the copy to and runs every command as: `nobody`.
	nobody: 65_534,
	processes: 1280,
	memory: "4g",
	// The most CPUs a container gets; a host with fewer gives each container all of its own.
	cpus: 4,
	// Each container's memory, and what the host keeps beside the containers.
	slotBytes: 4 * gib,
	reserveBytes: 4 * gib,
	labels: { user: "melian.user", owner: ownerLabel },
	mount: "/work",
	home: "/tmp",
	// How long one call to the client, such as an inspect or a kill, may take.
	callTimeout: 30_000,
	// How long the kernel check's container may run.
	checkTimeout: 60_000,
	grace: 2_000,
	kills: 5,
	launchText: 65_536,
} as const;

// The closed causes for which no Docker workspace opens, or a command never starts.
export type DockerCause =
	| "linux-only"
	| "docker-missing"
	| "daemon-unanswered"
	| "not-docker-engine"
	| RunscCause
	| "limits-unenforced"
	| "memory-short"
	| "prepare-unsupported"
	| "check-image-missing"
	| "image-missing"
	| "image-volumes"
	| "image-config-key"
	| "kernel-check-failed"
	| "kernel-not-gvisor"
	| "kernel-keys";

// Each cause's one sentence. Nothing a tool wrote can be a reason, since the type holds only these.
const dockerReasons = {
	"linux-only": "the Docker adapter runs on Linux",
	"docker-missing": "Docker's client is not on this machine",
	"daemon-unanswered": "Docker's daemon did not answer",
	"not-docker-engine": "`docker version` does not name Docker Engine as the server",
	"runsc-missing": "Docker's daemon lists no runsc runtime",
	"runsc-no-path": "Docker's runsc runtime names no path",
	"runsc-relative-path": "Docker's runsc runtime names a path that is not absolute",
	"runsc-no-release": "runsc --version did not name a release",
	"limits-unenforced": "Docker cannot enforce every bound a command gets here",
	"memory-short": "the host has less than 8 GiB of memory: 4 GiB for a container and 4 GiB in reserve",
	"prepare-unsupported": "a recipe with prepare commands opens no Docker workspace until issue #1015",
	"check-image-missing": `Melian's kernel-check image is not on this machine; pull it with \`docker pull ${dockerSettings.checkImage}\``,
	"image-missing": "the recipe's image is not on this machine; pull it with `docker pull` and the recipe's image",
	"image-volumes": "the image declares a volume, which Docker would make writable on the host's disk",
	"image-config-key": "the image's configuration is not one Melian knows how to turn off in full",
	"kernel-check-failed": "the kernel check failed",
	"kernel-not-gvisor": "the kernel check read a kernel that is not gVisor's",
	"kernel-keys": "the kernel check found /proc/keys, which gVisor has not",
} as const satisfies Record<DockerCause, string>;

// Why no Docker workspace opens. `reason` is the cause's own sentence, so a record or a prompt may carry it; `detail`,
// for the local terminal and `melian doctor` alone, holds what a tool, the daemon or a container wrote, escaped.
export interface DockerRefusal {
	readonly cause: DockerCause;
	readonly reason: (typeof dockerReasons)[DockerCause];
	readonly detail?: ToolText;
}

// Each `Config` key whose effect a flag turns off or replaces, and each key `docker run` never reads from an image.
// Any other key with a value fails closed, so a way to run something that a later Docker adds is refused until named.
const handledConfig = new Set([
	"Entrypoint",
	"Cmd",
	"Healthcheck",
	"User",
	"WorkingDir",
	"Env",
	"StopSignal",
	"StopTimeout",
	"ExposedPorts",
	"Labels",
	"Shell",
	"OnBuild",
	"Hostname",
	"Domainname",
	"AttachStdin",
	"AttachStdout",
	"AttachStderr",
	"Tty",
	"OpenStdin",
	"StdinOnce",
	"ArgsEscaped",
	"Image",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function empty(value: unknown): boolean {
	return (
		value === null ||
		value === undefined ||
		value === "" ||
		(Array.isArray(value) && value.length === 0) ||
		(isRecord(value) && Object.keys(value).length === 0)
	);
}

// What an image's `Config`, as `docker image inspect` prints it, would run or add that no flag turns off. Its publisher
// writes the names, and an agent may read the detail in doctor's output, so the detail counts them.
export function configRefusal(config: unknown): DockerRefusal | undefined {
	if (config === null) return undefined;
	if (!isRecord(config)) return refused("image-config-key", toolText("the configuration is not an object"));
	if (!empty(config.Volumes))
		return refused(
			"image-volumes",
			toolText(`volumes: ${typeof config.Volumes === "object" ? Object.keys(config.Volumes!).length : 1}`),
		);
	const unknown = Object.keys(config).filter(
		(key) => key !== "Volumes" && !handledConfig.has(key) && !empty(config[key]),
	);
	if (unknown.length > 0) return refused("image-config-key", toolText(`keys: ${unknown.length}`));
	return undefined;
}

// The containers one Melian process runs at once, each with its memory, beside a reserve. A command that finds every
// slot taken waits, in the order it asked.
export class ContainerSlots {
	#free: number;
	readonly #waiting: Array<(held: boolean) => void> = [];

	constructor(count: number) {
		this.#free = count;
	}

	// How many containers a host of `memory` bytes holds at once.
	static count(memory: number): number {
		return Math.max(0, Math.floor((memory - dockerSettings.reserveBytes) / dockerSettings.slotBytes));
	}

	// `granted` settles true once a slot is held, or false once `withdraw` takes the claim back first.
	claim(): { readonly granted: Promise<boolean>; readonly withdraw: () => void } {
		let grant!: (held: boolean) => void;
		const granted = new Promise<boolean>((resolve) => {
			grant = resolve;
		});
		if (this.#free > 0) {
			this.#free -= 1;
			grant(true);
			return { granted, withdraw: () => undefined };
		}
		this.#waiting.push(grant);
		return {
			granted,
			withdraw: () => {
				const at = this.#waiting.indexOf(grant);
				if (at === -1) return;
				this.#waiting.splice(at, 1);
				grant(false);
			},
		};
	}

	release(): void {
		const next = this.#waiting.shift();
		if (next === undefined) this.#free += 1;
		else next(true);
	}
}

let processSlots: ContainerSlots | undefined;

export interface DockerAdapterOptions {
	// Where to look for the client, in place of dockerSettings' fixed list.
	readonly paths?: readonly string[];
	readonly platform?: string;
	// The reviewer's own uid and gid; 0 means Melian runs as root.
	readonly uid?: number;
	readonly gid?: number;
	// Runs the client with `args` to completion.
	readonly call?: (tool: string, args: readonly string[], timeout: number) => Promise<ToolResult>;
	// Starts the client with `args`, its output on pipes.
	readonly spawn?: (tool: string, args: readonly string[]) => ToolProcess;
	// Names each container; every name starts `melian-ws-`.
	readonly name?: () => string;
	// What each container's label names as its owner, in place of this process.
	readonly owner?: string;
	// The slots this adapter's containers take, in place of the process's own.
	readonly slots?: ContainerSlots;
	readonly grace?: number;
	readonly checkTimeout?: number;
	// How long one call to the client may take, in place of dockerSettings' own.
	readonly callTimeout?: number;
	// Gives a copy to `nobody` when Melian runs as root, in place of giveAway.
	readonly walk?: (path: string) => Promise<void>;
	// Changes one entry's owner for the default walk, in place of `lchown`.
	readonly change?: (path: string, uid: number, gid: number) => Promise<void>;
}

// The client runs with no variable of the reviewer's and an empty configuration directory of its own, so no host
// variable, context, proxy setting or plugin chooses a daemon or reaches a container.
async function called(tool: string, args: readonly string[], timeout: number): Promise<ToolResult> {
	const config = ownedFolder(workspaceFolders.client);
	try {
		return await new Promise<ToolResult>((resolve) => {
			execFile(
				tool,
				["--config", config, ...args],
				{ env: {}, timeout, maxBuffer: 1_048_576 },
				(error, stdout, stderr) => {
					const code = error === null ? 0 : typeof error.code === "number" ? error.code : 1;
					resolve({ code, stdout, stderr });
				},
			);
		});
	} finally {
		await rm(config, { recursive: true, force: true });
	}
}

function spawned(tool: string, args: readonly string[]): ToolProcess {
	const config = ownedFolder(workspaceFolders.client);
	const child = spawn(tool, ["--config", config, ...args], { env: {}, stdio: ["ignore", "pipe", "pipe"] });
	const remove = () => rmSync(config, { recursive: true, force: true });
	child.once("close", remove);
	child.once("error", remove);
	return child;
}

// Gives `path` and everything below it to `uid` and `gid`, changing each link itself and following none, with `change`
// in place of `lchown`. A directory changes owner only after everything in it, so no directory is `nobody`'s while the
// walk still reads inside it. Nothing has run in a copy when Melian walks it, so nothing races the walk.
export async function giveAway(
	path: string,
	uid: number,
	gid: number,
	change: (path: string, uid: number, gid: number) => Promise<void> = lchown,
): Promise<void> {
	if ((await lstat(path)).isDirectory())
		for (const entry of await readdir(path)) await giveAway(join(path, entry), uid, gid, change);
	await change(path, uid, gid);
}

function dockerVersion(stdout: string): { client: string; server: string; platform: string } | undefined {
	const word = (value: unknown) =>
		typeof value === "string" && /^[\x21-\x7e]{1,64}$/.test(value) ? value : undefined;
	let parsed: unknown;
	try {
		parsed = JSON.parse(stdout);
	} catch {
		return undefined;
	}
	if (!isRecord(parsed) || !isRecord(parsed.Client) || !isRecord(parsed.Server)) return undefined;
	const { Client: client, Server: server } = parsed;
	// A component named Engine is how Docker names its daemon, where Podman names "Podman Engine". The daemon writes
	// this, so it guards against a Podman shim by mistake; the kernel check, not this, proves gVisor.
	const engine =
		Array.isArray(server.Components) &&
		server.Components.some((component) => isRecord(component) && component.Name === "Engine");
	const [clientVersion, serverVersion, os, arch] = [client.Version, server.Version, server.Os, server.Arch].map(word);
	if (!engine || !clientVersion || !serverVersion || !os || !arch) return undefined;
	return { client: clientVersion, server: serverVersion, platform: `${os}/${arch}` };
}

function seccompProfile(info: Record<string, unknown>): string | undefined {
	const options = info.SecurityOptions;
	if (!Array.isArray(options) || !options.every((option) => typeof option === "string")) return undefined;
	const seccomp = options.find((option) => option.startsWith("name=seccomp,"));
	if (seccomp === undefined) return "none";
	return /(?:^|,)profile=([^,]+)/.exec(seccomp)?.[1] ?? "none";
}

// The uid and gid every command runs as: the reviewer's own, or `nobody`'s when Melian runs as root.
function commandUser(options: DockerAdapterOptions): { user: string; uid: number; root: boolean } {
	const uid = options.uid ?? process.getuid?.() ?? 0;
	const gid = options.gid ?? process.getgid?.() ?? 0;
	const { nobody } = dockerSettings;
	return uid === 0 ? { user: `${nobody}:${nobody}`, uid, root: true } : { user: `${uid}:${gid}`, uid, root: false };
}

function refused(cause: DockerCause, detail?: ToolText): DockerRefusal {
	const reason = dockerReasons[cause];
	return detail === undefined || detail === "" ? { cause, reason } : { cause, reason, detail };
}

const inspectUnanswered = refused("daemon-unanswered", toolText("`docker image inspect` did not answer"));

const limitFlags = ["MemoryLimit", "SwapLimit", "PidsLimit"] as const;

// `work`'s value, or `undefined` once the command ends first.
function unlessEnded<T>(work: Promise<T>, ending: Promise<void>): Promise<{ value: T } | undefined> {
	return Promise.race([work.then((value) => ({ value })), ending.then(() => undefined)]);
}

// Docker on gVisor as a workspace adapter, for Linux. Each command runs in a container of its own under `runsc`, with
// only the workspace copy mounted, no network, no capabilities, no new privileges, a read-only root, and process,
// memory and CPU limits, and the image's own environment with `HOME` set to `/tmp`; nothing of the host's environment
// reaches it. Each open runs a check in Melian's own image that proves gVisor's kernel answers. Ending a command kills
// its container by name, never by a signal to the client, which would leave the container running.
export class DockerAdapter implements WorkspaceAdapter {
	readonly kind: string;
	// Prepare runs nothing under Docker until issue #1015, so no prepare network reaches anything.
	readonly reach: NetworkReach = "none";
	readonly unprepared = dockerReasons["prepare-unsupported"];
	readonly keeps = true;
	readonly outlives = true;
	readonly #tool: string | undefined;
	readonly #refusal: DockerRefusal | undefined;
	readonly #user: string;
	readonly #uid: number;
	readonly #owner: string | undefined;
	readonly #walks: boolean;
	readonly #walk: (path: string) => Promise<void>;
	// Each copy's walk, shared by every command in it, so no command starts while a walk an ended one began still runs.
	readonly #walking = new Map<string, Promise<void>>();
	readonly #slots: ContainerSlots;
	readonly #call: (tool: string, args: readonly string[], timeout: number) => Promise<ToolResult>;
	readonly #spawn: (tool: string, args: readonly string[]) => ToolProcess;
	readonly #name: () => string;
	readonly #grace: number;
	readonly #checkTimeout: number;
	readonly #callTimeout: number;
	readonly #cpus: number;

	private constructor(
		kind: string,
		tool: string | undefined,
		refusal: DockerRefusal | undefined,
		slots: ContainerSlots,
		options: DockerAdapterOptions,
		cpus: number = dockerSettings.cpus,
	) {
		this.kind = kind;
		this.#tool = tool;
		this.#refusal = refusal;
		const { user, uid, root } = commandUser(options);
		this.#walks = root;
		this.#walk =
			options.walk ?? ((path) => giveAway(path, dockerSettings.nobody, dockerSettings.nobody, options.change));
		this.#user = user;
		this.#uid = uid;
		this.#owner = options.owner;
		this.#slots = slots;
		this.#call = options.call ?? called;
		this.#spawn = options.spawn ?? spawned;
		this.#name = options.name ?? (() => `melian-ws-${randomBytes(8).toString("hex")}`);
		this.#grace = options.grace ?? dockerSettings.grace;
		this.#checkTimeout = options.checkTimeout ?? dockerSettings.checkTimeout;
		this.#callTimeout = options.callTimeout ?? dockerSettings.callTimeout;
		this.#cpus = cpus;
	}

	// Finds the client and asks its daemon whether a container can run under `runsc` here. An adapter that cannot opens
	// no workspace, and its DockerAdapter.refusal says which condition failed.
	static async find(options: DockerAdapterOptions = {}): Promise<DockerAdapter> {
		const none = (refusal: DockerRefusal) =>
			new DockerAdapter("docker", undefined, refusal, options.slots ?? new ContainerSlots(0), options);
		if ((options.platform ?? hostPlatform()) !== "linux") return none(refused("linux-only"));
		const paths = options.paths ?? dockerSettings.paths;
		const tool = paths.find((path) => existsSync(path));
		if (tool === undefined) return none(refused("docker-missing", toolText(`looked at ${paths.join(" or ")}`)));
		const call = options.call ?? called;
		const timeout = options.callTimeout ?? dockerSettings.callTimeout;
		const version = await call(tool, ["version", "--format", "{{json .}}"], timeout);
		if (version.code !== 0) return none(refused("daemon-unanswered", toolText(version.stderr.trim())));
		const versions = dockerVersion(version.stdout);
		if (versions === undefined) return none(refused("not-docker-engine"));
		const answer = await call(tool, ["info", "--format", "{{json .}}"], timeout);
		let info: unknown;
		try {
			info = answer.code === 0 ? JSON.parse(answer.stdout) : undefined;
		} catch {
			info = undefined;
		}
		const memory = isRecord(info) ? info.MemTotal : undefined;
		const seccomp = isRecord(info) ? seccompProfile(info) : undefined;
		const cpus = isRecord(info) ? info.NCPU : undefined;
		if (
			!isRecord(info) ||
			typeof memory !== "number" ||
			seccomp === undefined ||
			!limitFlags.every((flag) => typeof info[flag] === "boolean") ||
			typeof cpus !== "number" ||
			!Number.isSafeInteger(cpus) ||
			cpus < 1
		)
			return none(refused("daemon-unanswered", toolText("`docker info` did not answer in a shape Melian reads")));
		// Docker warns and drops a bound the kernel cannot enforce, and still runs the container.
		const unenforced = limitFlags.filter((flag) => info[flag] === false);
		if (unenforced.length > 0)
			return none(refused("limits-unenforced", toolText(`\`docker info\` reports ${unenforced.join(", ")} false`)));
		const runsc = await RunscRuntime.find(info, options.call === undefined ? {} : { call: options.call });
		if (!(runsc instanceof RunscRuntime))
			return none(
				refused(runsc.cause, runsc.reason === dockerReasons[runsc.cause] ? undefined : toolText(runsc.reason)),
			);
		const count = ContainerSlots.count(memory);
		if (count < 1)
			return none(refused("memory-short", toolText(`the host has ${Math.floor(memory / 1024 ** 2)} MiB of memory`)));
		processSlots ??= new ContainerSlots(count);
		const share = Math.min(dockerSettings.cpus, cpus);
		const kind = `docker client ${versions.client} server ${versions.server} ${versions.platform} runsc ${runsc.path} ${runsc.release} seccomp ${seccomp} cpus ${share} user ${commandUser(options).user}`;
		return new DockerAdapter(kind, tool, undefined, options.slots ?? processSlots, options, share);
	}

	// Why no workspace can open here for `recipe`, or `undefined`. Once the images pass, runs the kernel check in a
	// container of its own, which takes a slot as a command does.
	async refusal(recipe: WorkspaceRecipe): Promise<DockerRefusal | undefined> {
		const tool = this.#tool;
		if (tool === undefined) return this.#refusal;
		if (recipe.prepare.length > 0) return refused("prepare-unsupported");
		const check = await this.#inspect(tool, dockerSettings.checkImage);
		if (check === "unanswered") return inspectUnanswered;
		if (check === "missing") return refused("check-image-missing");
		const image = await this.#inspect(tool, recipe.image);
		if (image === "unanswered") return inspectUnanswered;
		if (image === "missing") return refused("image-missing", toolText(`docker pull ${recipe.image}`));
		return configRefusal(image) ?? (await this.#kernelCheck(tool));
	}

	async unavailable(recipe: WorkspaceRecipe): Promise<string | undefined> {
		return (await this.refusal(recipe))?.reason;
	}

	prepare(): Promise<PrepareScope> {
		return Promise.reject(new WorkspaceError("unavailable", "prepare runs nothing under Docker until issue #1015"));
	}

	start(request: AdapterRequest, output: (chunk: Buffer) => void): AdapterCommand {
		const tool = this.#tool;
		if (tool === undefined) throw new WorkspaceError("unavailable", this.#refusal?.reason ?? "no Docker client");
		if (request.reach !== "none")
			throw new WorkspaceError("unavailable", `a Docker command has no network, not ${request.reach}`);
		// The mount's option list is comma-separated values, so a path holding a comma or a quote would name another mount.
		if (!isAbsolute(request.directory) || /[,="\n]/.test(request.directory))
			throw new WorkspaceError("invalid", `the workspace's path ${request.directory} cannot be mounted`);
		const name = this.#name();
		if (!/^melian-ws-[a-z0-9-]{1,64}$/.test(name))
			throw new WorkspaceError("invalid", `${name} is not a name Melian gives a container`);
		// Ending a command does not wait for its walk or its inspection, which counts against the deadline and has its own bound.
		// A failure before the container exists is a command that never started, as the workspace's contract names it.
		const unstarted = (failure: unknown) =>
			failure instanceof WorkspaceError
				? failure
				: new WorkspaceError("unavailable", "the command never started", {
						cause: failure,
						tool: toolText(failure instanceof Error ? failure.message : String(failure)),
					});
		return new DockerCommand(this.#slots, async (ended, ending) => {
			if (this.#walks) {
				let walk = this.#walking.get(request.directory);
				if (walk === undefined) {
					walk = this.#walk(request.directory);
					this.#walking.set(request.directory, walk);
					walk.catch(() => this.#walking.delete(request.directory));
				}
				const walked = await unlessEnded(walk, ending).catch((failure: unknown) => {
					throw unstarted(failure);
				});
				if (walked === undefined) return undefined;
			}
			const inspected = await unlessEnded(this.#inspect(tool, request.image), ending).catch((failure: unknown) => {
				throw unstarted(failure);
			});
			// The race settles a job before this resumes, and an end() can run between them.
			if (inspected === undefined || ended()) return undefined;
			const never = (refusal: DockerRefusal) =>
				new WorkspaceError("unavailable", `the command never started: ${refusal.reason} (${refusal.cause})`);
			if (inspected.value === "unanswered") throw never(inspectUnanswered);
			if (inspected.value === "missing")
				throw never(refused("image-missing", toolText(`docker pull ${request.image}`)));
			const config = configRefusal(inspected.value);
			if (config !== undefined) throw never(config);
			try {
				return this.#launch(tool, name, request.directory, request.image, request.command, output);
			} catch (failure) {
				throw unstarted(failure);
			}
		});
	}

	// Every container of this user's that names an owner, running or not, by Docker's own ID.
	async left(): Promise<readonly LeftCommand[]> {
		const tool = this.#tool;
		if (tool === undefined) throw new Error("there is no Docker client to ask");
		const { user, owner } = dockerSettings.labels;
		const listed = await this.#call(
			tool,
			[
				"ps",
				"--all",
				"--no-trunc",
				"--filter",
				`label=${user}=${this.#uid}`,
				"--format",
				`{{json .ID}} {{json (.Label "${owner}")}}`,
			],
			this.#callTimeout,
		);
		if (listed.code !== 0) throw new Error("Docker did not list its containers");
		return listed.stdout
			.split("\n")
			.filter((line) => line !== "")
			.map((line) => {
				// Anyone who starts a container writes its labels, so Docker prints one as JSON, on this line alone.
				const found = /^"([0-9a-f]{64})" ("(?:[^"\\]|\\.)*")$/.exec(line);
				if (found === null) throw new Error("Docker listed a container Melian cannot read");
				const id = found[1]!;
				const end = async () => {
					const removed = await this.#call(tool, ["rm", "-f", id], this.#callTimeout);
					if (removed.code !== 0 && !removed.stderr.includes("No such container"))
						throw new Error(`the container ${id} could not be removed`);
				};
				return { owner: JSON.parse(found[2]!) as string, end };
			});
	}

	// Which user's Melian started a container, and which process, so a later run can tell one whose owner is gone. A name
	// that says no owner is never judged gone.
	#labels(): string[] {
		const { user, owner } = dockerSettings.labels;
		return ["--label", `${user}=${this.#uid}`, "--label", `${owner}=${this.#owner ?? ownedName() ?? "unknown"}`];
	}

	// The image's `Config`, or "missing" when the daemon holds no such image.
	async #inspect(tool: string, image: string): Promise<unknown> {
		const result = await this.#call(
			tool,
			["image", "inspect", "--format", "{{json .Config}}", image],
			this.#callTimeout,
		);
		// Docker names an image it lacks; a call that timed out or a daemon that refused says nothing of the image.
		if (result.code !== 0) return result.stderr.includes("No such image") ? "missing" : "unanswered";
		try {
			return JSON.parse(result.stdout);
		} catch {
			return undefined;
		}
	}

	#launch(
		tool: string,
		name: string,
		directory: string,
		image: string,
		command: string,
		output: (chunk: Buffer) => void,
	): ContainerCommand {
		const marker = randomBytes(16).toString("hex");
		const { mount, home, processes, memory } = dockerSettings;
		const args = [
			"run",
			"--runtime=runsc",
			"--rm",
			"--pull",
			"never",
			"--name",
			name,
			...this.#labels(),
			"--network",
			"none",
			"--user",
			this.#user,
			"--cap-drop",
			"ALL",
			"--security-opt",
			"no-new-privileges",
			"--read-only",
			"--tmpfs",
			`${home}:size=1g,exec`,
			"--shm-size",
			"16m",
			"--log-driver",
			"none",
			"--mount",
			`type=bind,source=${directory},target=${mount}`,
			"--workdir",
			mount,
			"--env",
			`HOME=${home}`,
			"--hostname",
			"melian-ws",
			"--dns",
			"127.0.0.1",
			"--dns-search",
			".",
			"--dns-option",
			"ndots:0",
			"--entrypoint",
			"",
			"--no-healthcheck",
			"--pids-limit",
			String(processes),
			"--memory",
			memory,
			"--memory-swap",
			memory,
			"--cpus",
			String(this.#cpus),
			image,
			"/bin/sh",
			"-c",
			// The marker's line says the command started: Docker's own failure to start a container exits non-zero too.
			'printf "%s\\n" "$0" && exec /bin/sh -c "$1"',
			marker,
			command,
		];
		const ending: ContainerEnding = {
			noun: "container",
			tool: "Docker client",
			grace: this.#grace,
			kills: dockerSettings.kills,
			launchText: dockerSettings.launchText,
			// `docker kill` names a container already gone "No such container", and `docker rm -f` exits 0 for one.
			gone: (result) => result.code === 0 || result.stderr.includes("No such container"),
			kill: (what) => this.#call(tool, what === "kill" ? ["kill", name] : ["rm", "-f", name], this.#callTimeout),
		};
		return new ContainerCommand(this.#spawn(tool, args), { name, marker, output, ending });
	}

	// Runs Melian's own image under every flag a command gets, in a slot of its own, and refuses unless gVisor's kernel
	// answered. A check whose container outlives every kill keeps its slot and its directory, as a command does.
	// A full count is a wait, never a refusal, so the check's bound starts once its slot is granted.
	async #kernelCheck(tool: string): Promise<DockerRefusal | undefined> {
		await this.#slots.claim().granted;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const late = new Promise<"late">((resolve) => {
			timer = setTimeout(() => resolve("late"), this.#checkTimeout);
		});
		try {
			return await this.#checkInSlot(tool, late);
		} finally {
			clearTimeout(timer);
		}
	}

	async #checkInSlot(tool: string, late: Promise<"late">): Promise<DockerRefusal | undefined> {
		let parent: string | undefined;
		let kept = false;
		const failed = (failure: unknown) =>
			refused("kernel-check-failed", toolText(failure instanceof Error ? failure.message : String(failure)));
		try {
			// Only the inner directory goes to 65534. Its parent stays root's at 0700, as a workspace copy's does, so no host
			// process running as nobody can reach what root later removes.
			parent = ownedFolder(workspaceFolders.check);
			const directory = join(parent, "work");
			await mkdir(directory);
			if (this.#walks) await this.#walk(directory);
			const chunks: Buffer[] = [];
			const check = this.#launch(
				tool,
				this.#name(),
				directory,
				dockerSettings.checkImage,
				"uname -r; if [ -e /proc/keys ]; then echo keys; else echo no-keys; fi",
				(chunk) => {
					chunks.push(chunk);
				},
			);
			const exit: AdapterExit | "late" | Error = await Promise.race([check.wait(), late]).catch(
				(failure: unknown) => (failure instanceof Error ? failure : new Error(String(failure))),
			);
			try {
				await check.end();
			} catch (failure) {
				kept = true;
				return failed(failure);
			}
			if (exit === "late") return refused("kernel-check-failed", toolText(`ran past ${this.#checkTimeout} ms`));
			if (exit instanceof Error) return failed(exit);
			if (exit.exitCode !== 0)
				return refused("kernel-check-failed", toolText(`exited ${exit.exitCode ?? exit.signal}`));
			const [kernel = "", keys = ""] = Buffer.concat(chunks).toString("utf8").split("\n");
			if (!/^[0-9][\x21-\x7e]*-gvisor$/.test(kernel))
				return refused("kernel-not-gvisor", toolText(`kernel ${kernel}`));
			if (keys !== "no-keys") return refused("kernel-keys");
			return undefined;
		} catch (failure) {
			return failed(failure);
		} finally {
			if (!kept) {
				this.#slots.release();
				if (parent !== undefined) await rm(parent, { recursive: true, force: true });
			}
		}
	}
}

// One command waiting for its slot and its image's inspection, then its container.
class DockerCommand implements AdapterCommand {
	readonly #ready: Promise<ContainerCommand | undefined>;
	readonly #slots: ContainerSlots;
	readonly #withdraw: () => void;
	readonly #endingNow: Promise<void>;
	#endNow: () => void = () => undefined;
	#ended = false;
	#ending: Promise<void> | undefined;

	constructor(
		slots: ContainerSlots,
		launch: (ended: () => boolean, ending: Promise<void>) => Promise<ContainerCommand | undefined>,
	) {
		this.#slots = slots;
		this.#endingNow = new Promise<void>((resolve) => {
			this.#endNow = resolve;
		});
		const claim = slots.claim();
		this.#withdraw = claim.withdraw;
		this.#ready = claim.granted.then(async (held) => {
			if (!held) return undefined;
			try {
				const command = this.#ended ? undefined : await launch(() => this.#ended, this.#endingNow);
				if (command === undefined) slots.release();
				return command;
			} catch (failure) {
				slots.release();
				throw failure;
			}
		});
	}

	// A command ended before its container started ran nothing, and exits as the timed-out command it is.
	async wait(): Promise<AdapterExit> {
		const command = await this.#ready;
		return command === undefined ? { exitCode: null, signal: null } : command.wait();
	}

	end(): Promise<void> {
		this.#ending ??= this.#end();
		return this.#ending;
	}

	// The slot frees once the container is gone. An ending that fails keeps it, since the container may still run.
	async #end(): Promise<void> {
		this.#ended = true;
		this.#endNow();
		this.#withdraw();
		const command = await this.#ready.catch(() => undefined);
		if (command === undefined) return;
		await command.end();
		this.#slots.release();
	}
}
