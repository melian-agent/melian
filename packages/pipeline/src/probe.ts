import { AsyncLocalStorage } from "node:async_hooks";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { subscribe } from "node:diagnostics_channel";
import {
	accessSync,
	constants,
	existsSync,
	lstatSync,
	readdirSync,
	readlinkSync,
	realpathSync,
	rmSync,
	statSync,
} from "node:fs";
import { cp, lstat, mkdir, mkdtemp, open as openFile, rm, rmdir, symlink, writeFile } from "node:fs/promises";
import type { Server, Socket } from "node:net";
import { homedir, constants as osConstants, platform, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, posix, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { type FilesystemPathEntry, getDefaultWritePaths, SandboxManager } from "@anthropic-ai/sandbox-runtime";
import { probeConditions, probeTools } from "@melian-agent/core";
import type { WriterTrust } from "./checks.ts";
import { backgroundContext, createNodeExecutionEnv } from "./harness.ts";
import { linkDependencies } from "./link-dependencies.ts";
import { type HostAsk, type ProbeGit, probeGit } from "./probe-git.ts";
import { closeGraceMs, ProbeProcess } from "./probe-process.ts";
import type { ProbeTools } from "./probe-tools.ts";
import { neverStarted } from "./sandbox-refusal.ts";

// The runner the sandbox executes is the probe's parent. It writes how the probe's own process ended to fd 3, because a
// sandbox reports a child a signal killed as exit 128+n: bubblewrap read SIGKILL as 137, and a probe can exit 137 itself.
// The probe never holds fd 3. The record starts on a line of its own, so stray bytes before it cannot join it. The
// parent signals nothing.
// Node reports a child that a signal it cannot name killed, such as a real-time one on Linux, as exit 0 with no signal.
// So the runner records exit 0 only when the probe's own exit handler, which no signal runs, said 0 on fd 4; otherwise
// it records an ending with no record of how. A probe that writes 0 there itself gains no ending it could not exit with.
// The runner keeps three characters of fd 4, enough to tell `0\n` from anything longer, so a flood cannot grow it.
// The conditions go in NODE_OPTIONS, not flags, so a node the probe starts resolves under them too. Their pattern
// admits no space, so joining them with one keeps each whole.
function runnerSource(conditions: readonly string[]): string {
	const options = conditions.map((condition) => `--conditions=${condition}`).join(" ");
	const env = options === "" ? "" : `, env: { ...process.env, NODE_OPTIONS: ${JSON.stringify(options)} }`;
	return [
		`import { spawn } from "node:child_process";`,
		`import { writeSync } from "node:fs";`,
		`import { fileURLToPath } from "node:url";`,
		`const probe = spawn(process.execPath, ["--import", new URL("./${watchdogName}", import.meta.url).href, fileURLToPath(new URL("./${scriptName}", import.meta.url))], { stdio: ["ignore", "inherit", "inherit", "ignore", "pipe"]${env} });`,
		`const exited = probe.stdio[4];`,
		`let said = "";`,
		`exited.setEncoding("utf8").on("data", (chunk) => { said = (said + chunk).slice(0, 3); }).on("error", () => {});`,
		`probe.once("error", () => { process.exitCode = 127; });`,
		`probe.once("exit", (code, signal) => {`,
		`\tconst known = () => signal !== null || code !== 0 || said === "0\\n";`,
		`\tlet written = false;`,
		`\tconst record = () => {`,
		`\t\tif (written) return;`,
		`\t\twritten = true;`,
		`\t\texited.destroy();`,
		`\t\ttry { writeSync(3, \`\\n\${JSON.stringify(known() ? { code, signal } : { code: null, signal: null })}\\n\`); } catch {}`,
		`\t\tprocess.exitCode = code ?? 1;`,
		`\t};`,
		`\tif (known() || exited.readableEnded) return record();`,
		`\texited.once("end", record);`,
		`\tsetTimeout(record, 1000);`,
		`});`,
		"",
	].join("\n");
}

// The runner starts the probe's own process with the watchdog preloaded by --import, so it runs before the probe's
// module links, and a probe that fails to link fails after the start marker, as its own failure. The watchdog sets the
// exit handler that reports on fd 4, and exits the probe at `deadline` milliseconds even if nothing outside the sandbox
// stops it. Its timer is unref'd, so a probe that finishes leaves at its own exit code; a probe that hangs keeps the
// event loop alive until the timer fires and exits 124.
// The watchdog also leaves a marker, before the probe is imported, that Probe.run reads back: a sandbox or Node that
// fails to launch exits with a code of its own, which without the marker would read as the probe's.
function watchdogSource(deadline: number): string {
	return [
		`import { writeFileSync, writeSync } from "node:fs";`,
		`process.on("exit", (code) => { try { writeSync(4, \`\${code}\\n\`); } catch {} });`,
		`setTimeout(() => process.exit(124), ${deadline}).unref();`,
		`writeFileSync(new URL("../run/${startedName}", import.meta.url), "");`,
		"",
	].join("\n");
}

// The backstop past Melian's own deadline, in milliseconds. A probe that never yields never lets the watchdog's timer
// fire, so the probe also runs under a CPU-time limit of this many seconds, which the kernel enforces.
function backstop(timeout: number): number {
	return timeout + closeGraceMs + 5_000;
}

// Rejects with a {@link ProbeError} if `work` has not settled within `ms`, so a step that can hang, such as starting the
// sandbox, cannot stall a caller unbounded. The timer is unref'd so it never keeps the process alive on its own.
export function withBound<T>(work: Promise<T>, ms: number, message: string): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		const timer = setTimeout(
			() => reject(new ProbeError("sandboxUnavailable", `${message} within ${ms / 1000}s`)),
			ms,
		);
		timer.unref();
		work.then(resolve, reject).finally(() => clearTimeout(timer));
	});
}

/** The bounds a probe runs within. A time or output limit past its `max` is refused. */
export const probeLimits = {
	timeout: { default: 30_000, max: 600_000 },
	output: { default: 65_536, max: 1_048_576 },
	script: 262_144,
	files: 64,
	fileBytes: 1_048_576,
	path: 200,
	/** The Node conditions a probe's process resolves under, and the longest name of one. */
	conditions: { count: probeConditions.count, length: probeConditions.length },
	/** How long starting the sandbox (open and wrap) may take, apart from the probe's own time limit. */
	setup: 120_000,
	/** What `probe.read` may copy into the tree, across all its entries; past any of them the probe is refused. */
	// About twice Melian's own install, 25,566 entries and 300 MB copied in 7.6 s, and half the head tree's limits, since
	// every probe copies again.
	read: { entries: 50_000, bytes: 536_870_912, time: 60_000 },
} as const;

/** A fixture file a probe's script reads, at a relative path beside the script, as text or as raw bytes. */
export interface ProbeFile {
	readonly path: string;
	readonly text?: string;
	/** Raw bytes for a binary fixture, used in place of `text` and never decoded. */
	readonly bytes?: Uint8Array;
}

/** The bytes a fixture carries, from its raw `bytes` or its `text`. */
function fileBytes(file: ProbeFile): Uint8Array {
	return file.bytes ?? Buffer.from(file.text ?? "");
}

/** A probe: a Node ES module, run as `probe.mjs` with its files beside it and the head's tracked tree as its directory. */
export interface ProbeInput {
	readonly script: string;
	readonly files?: readonly ProbeFile[];
}

/**
 * What a probe's filesystem allows. Every entry but `denyGlobs` is a literal path: the wrap passes it to sandbox-runtime
 * as `{ path, literal: true }`, so a worktree whose name holds `*` or `**` cannot read as a glob. `denyGlobs` carries the
 * deny-read patterns, such as `**​/.env*`, which only ever deny, so a broad match is safe.
 */
export interface ProbePolicy {
	readonly read: readonly string[];
	readonly deny: readonly string[];
	readonly denyGlobs: readonly string[];
	readonly write: readonly string[];
	readonly denyWrite: readonly string[];
}

/** The sandbox a probe runs under. {@link Probe} uses sandbox-runtime's; a test may pass its own. */
export interface ProbeSandbox {
	/** Which system's programs and libraries a probe reads. */
	readonly platform: "darwin" | "linux";
	/** Which sandbox confines a probe, by a name the keys that reuse a probe's results hold. */
	readonly kind: string;
	/** Why a probe cannot run here, or `undefined` when it can. */
	unavailable(): string | undefined;
	/** Where a probe finds git, asked of the host before the sandbox starts. Without it, git is whatever `PATH` finds. */
	git?(): Promise<ProbeGit>;
	open(): Promise<void>;
	/** The argv that runs `command` under `policy`, with no network. */
	wrap(command: string, policy: ProbePolicy): Promise<readonly string[]>;
	cleanup(): void;
	close(): Promise<void>;
}

/** The hosts one command may open a connection to, until `end`. A connection it already holds stays open. */
export interface HostPass {
	/**
	 * What sandbox-runtime knows the command by. The command can read it, and another that presents it reaches the hosts
	 * too, so the hosts end with the command.
	 */
	readonly id: string;
	end(): void;
}

/** A {@link ProbeSandbox} that can also let one command reach named hosts. */
export interface HostPassSandbox extends ProbeSandbox {
	pass(hosts: readonly string[]): HostPass;
	/** The argv that runs `command` under `policy`, on the hosts of `pass`, or with no network where there is none. */
	wrap(command: string, policy: ProbePolicy, pass?: HostPass): Promise<readonly string[]>;
}

/**
 * The head a probe reads. Its tracked tree is written from git's objects into the probe's scratch, never read from the
 * checkout's working tree, so an untracked, modified or staged file there stays out of the probe's reach.
 */
export interface ProbeHead {
	/** The repository whose objects hold the commit, and whose dependency install the probe may read. */
	readonly checkout: string;
	/** The full hash of the commit under review. */
	readonly commit: string;
	/**
	 * The base policy's `probe.read`: paths relative to the checkout that the probe needs beyond the tracked tree.
	 * `node_modules` links the dependency install in; any other path is copied in when the probe opens. Defaults to
	 * `["node_modules"]`.
	 */
	readonly read?: readonly string[];
}

export interface ProbeOptions {
	/** The head the probe runs in and reads, never writes. Without one, its directory is empty. */
	readonly head?: ProbeHead;
	/** The host's decision on whether the head's code may run here, as `static.mutation` takes it. */
	readonly writer: WriterTrust;
	/** The base policy's `trust.writers`; `false` refuses a writer's head. */
	readonly trustWriters: boolean;
	/** Milliseconds; {@link probeLimits} sets the default and the bound. */
	readonly timeout?: number;
	/** Bytes of standard output and standard error, together; {@link probeLimits} sets the default and the bound. */
	readonly outputLimit?: number;
	/** The base policy's `probe.conditions`: the Node conditions the probe's process resolves packages under. */
	readonly conditions?: readonly string[];
	/**
	 * The base policy's `probe.tools`, as the review provisioned them. Each is copied, read-only, into the probe's own
	 * `tools` directory, first on its PATH, from a fresh read checked against the digest the review recorded.
	 */
	readonly tools?: ProbeTools;
	readonly sandbox?: ProbeSandbox;
}

export interface ProbeResult {
	/** `null` when a signal ended the probe, or when how it ended went unrecorded. */
	readonly exitCode: number | null;
	readonly signal: string | null;
	/** Standard output and standard error, interleaved as they arrived, at most the output limit. */
	readonly output: string;
	/** The output passed its limit, was cut there, and the probe was ended. */
	readonly truncated: boolean;
	readonly timedOut: boolean;
	/** Why stopping the probe's processes failed, when it did, such as a process table that could not be read. */
	readonly error?: string;
}

export type ProbeErrorCode = "headNotAllowed" | "sandboxUnavailable" | "invalidProbe" | "toolUnverified" | "closed";

export class ProbeError extends Error {
	readonly code: ProbeErrorCode;

	constructor(code: ProbeErrorCode, message: string, options: { cause?: unknown } = {}) {
		super(message, { cause: options.cause });
		this.name = "ProbeError";
		this.code = code;
	}
}

export type ProbeAvailability = { readonly available: true } | { readonly available: false; readonly reason: string };

/** What {@link Probe.close} did: it removed the scratch, or it left it in place with the reason it could not remove it. */
export type CleanupOutcome =
	| { readonly removed: true }
	| { readonly removed: false; readonly leftover: string; readonly reason: string };

const segment = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;
const scriptName = "probe.mjs";
const watchdogName = "watchdog.mjs";
const runnerName = "run.mjs";
const startedName = "started";
// The probe's folder links the tree's install here, so a bare import from probe.mjs resolves as one from the tree does.
const installName = "node_modules";
const gitName = "git";
const toolsName = "tools";
// Creates a repository in the probe's temporary directory with the git on its PATH, as a probe's own git call would.
const gitScript = [
	`import { spawnSync } from "node:child_process";`,
	`import { tmpdir } from "node:os";`,
	`import { join } from "node:path";`,
	`const ran = spawnSync("git", ["init", "--quiet", join(tmpdir(), "repository")], { stdio: ["ignore", "inherit", "inherit"] });`,
	"if (ran.error !== undefined) console.error(ran.error.message);",
	"process.exit(ran.status ?? 1);",
	"",
].join("\n");

// The operating system's programs and libraries, which Node and a shell need to start. They hold no user's data.
const systemReads: Readonly<Record<"darwin" | "linux", readonly string[]>> = {
	darwin: [
		"/bin",
		"/sbin",
		"/usr/bin",
		"/usr/sbin",
		"/usr/lib",
		"/usr/libexec",
		"/usr/share",
		"/System",
		"/private/var/select",
	],
	linux: [
		"/bin",
		"/sbin",
		"/lib",
		"/lib32",
		"/lib64",
		"/libx32",
		"/usr/bin",
		"/usr/sbin",
		"/usr/lib",
		"/usr/lib32",
		"/usr/lib64",
		"/usr/libexec",
		"/usr/share",
	],
};

// What the head's tree and the dependency install can hold that is no probe's business: a package can ship an `.npmrc`
// or a `.git`, and a tracked tree an `.env`. Each pattern matches a name at any depth.
const denyGlobs = ["**/.env*", "**/.npmrc", "**/.git", "**/.git/**", "**/melian.secrets.yaml", "**/melian.local.yaml"];

// Every stored blob is written as git holds it: no filter, such as a decrypting smudge or LFS, and no line-ending or
// ident conversion. The temporary repository's own attributes override every `.gitattributes` the tree holds.
export const asStored = "* -text -eol -ident -filter -working-tree-encoding\n";

const execFileAsync = promisify(execFile);

// git with no system or user configuration, so the reviewer's own aliases, filters and hooks never apply.
export async function git(
	cwd: string,
	args: readonly string[],
	home: string,
	more: Record<string, string> = {},
	// Node takes `undefined` here as no limit at all, so its own default is written out.
	maxBuffer = 1_048_576,
) {
	const env = {
		PATH: process.env.PATH ?? "/usr/bin:/bin",
		HOME: home,
		GIT_CONFIG_GLOBAL: "/dev/null",
		GIT_CONFIG_NOSYSTEM: "1",
	};
	return (await execFileAsync("git", args, { cwd, env: { ...env, ...more }, maxBuffer })).stdout.trim();
}

async function shell(command: string): Promise<{ code: number; output: string }> {
	return execFileAsync("/bin/sh", ["-c", command], { env: { PATH: process.env.PATH ?? "/usr/bin:/bin" } }).then(
		(done) => ({ code: 0, output: done.stdout }),
		(error: { code?: number; stderr?: string }) => ({ code: error.code ?? 1, output: error.stderr ?? "" }),
	);
}

interface PlannedHead {
	readonly checkout: string;
	readonly commit: string;
	readonly entries: readonly (readonly [string, string])[];
}

function planned(head: ProbeHead): PlannedHead {
	const checkout = directory(head.checkout, "the checkout");
	if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(head.commit))
		throw new ProbeError("invalidProbe", `${head.commit} is not a full commit hash`);
	return { checkout, commit: head.commit, entries: allowed(checkout, head.read ?? ["node_modules"]) };
}

// Each `probe.read` entry with the real path it names. Refuses an absolute path, a `..` segment, and any path that
// resolves to the checkout itself or outside it; a path absent from the checkout gives nothing to copy.
function allowed(checkout: string, read: readonly string[]): readonly (readonly [string, string])[] {
	return read.flatMap((entry) => {
		const refusal = new ProbeError(
			"invalidProbe",
			`probe.read may name only a relative path inside the checkout, not ${entry}`,
		);
		if (isAbsolute(entry) || entry.split("/").includes("..")) throw refusal;
		const path = join(checkout, entry);
		if (!existsSync(path)) return [];
		const real = realpathSync(path);
		const inside = relative(checkout, real);
		if (inside === "" || inside === ".." || inside.startsWith(`..${sep}`)) throw refusal;
		return [[entry, real] as const];
	});
}

// The head chooses its links, and setup writes into the tree as the reviewer, before the sandbox starts. A link that
// leads outside the tree, to its root, or into a node_modules, where the install's links to the host land, would carry a
// later write to the host, so a head holding one is refused. Each link resolves one component at a time, as the kernel
// resolves it: folding `..` first would read `sub/..`, with `sub -> .`, as inside.
function refuseLinksOut(tree: string): void {
	const root = realpathSync.native(tree);
	const install = statSync(join(root, "node_modules"), { throwIfNoEntry: false });
	const pending = [root];
	for (let directory = pending.pop(); directory !== undefined; directory = pending.pop()) {
		for (const entry of readdirSync(directory, { withFileTypes: true })) {
			const path = join(directory, entry.name);
			if (entry.isDirectory()) pending.push(path);
			else if (entry.isSymbolicLink() && !staysInside(root, path, install))
				throw new ProbeError(
					"invalidProbe",
					`the head's link ${relative(root, path)} leads outside its tree or into its node_modules`,
				);
		}
	}
}

// What the filesystem holds at `path`, without following a link there. A component under a regular file is missing, as
// one that is absent is.
function entryAt(path: string): ReturnType<typeof lstatSync> {
	try {
		return lstatSync(path, { throwIfNoEntry: false });
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOTDIR") return undefined;
		throw error;
	}
}

// The install is matched by its file identity, never its name: a filesystem that ignores case or folds Unicode opens
// `NODE_MODULES` or `node_moduleſ` as the tree's `node_modules`, and realpath(3) on macOS keeps the spelling it was given.
function staysInside(root: string, link: string, install: ReturnType<typeof statSync>): boolean {
	const parts = readlinkSync(link).split("/");
	let at = parts[0] === "" ? "/" : realpathSync.native(dirname(link));
	for (const [index, part] of parts.entries()) {
		if (part === "" || part === ".") continue;
		if (part === "..") {
			at = dirname(at);
			continue;
		}
		const next = join(at, part);
		if (entryAt(next) === undefined) {
			// Nothing past a missing component can be resolved yet, and a `..` there could climb once it exists.
			if (parts.slice(index + 1).includes("..")) return false;
			at = join(next, ...parts.slice(index + 1));
			break;
		}
		try {
			at = realpathSync.native(next);
		} catch {
			return false;
		}
	}
	const inside = relative(root, at);
	if (inside === "" || inside === ".." || inside.startsWith(`..${sep}`) || inside.split(sep).includes("node_modules"))
		return false;
	for (let up = at; up !== root; up = dirname(up)) {
		const found = entryAt(up) === undefined ? undefined : statSync(up, { throwIfNoEntry: false });
		if (install !== undefined && found?.dev === install.dev && found.ino === install.ino) return false;
	}
	return true;
}

// Copies each allowed path over the tree, counting every entry before it is written. A copy past one of the limits is
// refused part-way, and `Probe.open` removes what it wrote. A copy that stalls inside one file is refused only once it
// returns, and a file that grows while it is copied passes the byte limit.
export async function copyReads(
	copies: readonly (readonly [string, string])[],
	tree: string,
	limits: { readonly entries: number; readonly bytes: number; readonly time: number } = probeLimits.read,
	now: () => number = () => performance.now(),
): Promise<void> {
	const deadline = now() + limits.time;
	let entries = 0;
	let bytes = 0;
	for (const [entry, real] of copies) {
		const past = (limit: string) =>
			new ProbeError("invalidProbe", `probe.read's copy of ${entry} passes its limit of ${limit}`);
		const filter = async (source: string) => {
			const stats = await lstat(source);
			// Node's cp refuses a FIFO or a socket with an error the probe would blame on the head, and copies a device empty.
			if (!stats.isFile() && !stats.isDirectory() && !stats.isSymbolicLink())
				throw new ProbeError(
					"invalidProbe",
					`probe.read's copy of ${entry} meets ${source}, which is not a file, directory or link`,
				);
			if (now() > deadline) throw past(`${limits.time} milliseconds`);
			entries += 1;
			if (entries > limits.entries) throw past(`${limits.entries} entries`);
			if (stats.isFile()) bytes += stats.size;
			if (bytes > limits.bytes) throw past(`${limits.bytes} bytes`);
			return true;
		};
		const target = join(tree, entry);
		await mkdir(dirname(target), { recursive: true });
		await cp(real, target, { recursive: true, verbatimSymlinks: true, force: true, filter });
		if (now() > deadline) throw past(`${limits.time} milliseconds`);
	}
}

// Writes the head's tracked tree into `tree` from a temporary repository that borrows the checkout's objects, then the
// allowed paths. Returns the install directories the tree's links lead into, which the probe may read.
async function writeHead({ checkout, commit, entries }: PlannedHead, tree: string): Promise<readonly string[]> {
	const repository = realpathSync(await mkdtemp(join(tmpdir(), "melian-head-")));
	try {
		const common = await git(checkout, ["rev-parse", "--path-format=absolute", "--git-common-dir"], repository);
		await git(repository, ["init", "--quiet", "--bare", "--template=", repository], repository);
		await mkdir(join(repository, "objects", "info"), { recursive: true });
		await mkdir(join(repository, "info"), { recursive: true });
		await writeFile(join(repository, "objects", "info", "alternates"), `${join(common, "objects")}\n`);
		await writeFile(join(repository, "info", "attributes"), asStored);
		const at = { GIT_DIR: repository, GIT_WORK_TREE: tree };
		await git(tree, ["read-tree", commit], repository, at);
		await git(tree, ["checkout-index", "--all"], repository, at);
		// The install's directory exists before the walks, so a link to another spelling of it resolves to it, and an empty
		// one goes again when nothing is linked in.
		const install = join(tree, "node_modules");
		const made = entryAt(install) === undefined;
		if (made) await mkdir(install);
		const linking = made && entries.some(([entry]) => entry === "node_modules");
		refuseLinksOut(tree);
		const copies = entries.filter(([entry]) => entry !== "node_modules");
		await copyReads(copies, tree);
		// A copy comes from the reviewer's checkout, and its links are kept as written.
		if (copies.length > 0) refuseLinksOut(tree);
		const installs: string[] = [];
		if (linking) {
			const env = createNodeExecutionEnv(checkout);
			const linked = await linkDependencies(env, backgroundContext, checkout, tree, repository, shell);
			if ("failed" in linked) throw new ProbeError("invalidProbe", `the dependency install: ${linked.failed}`);
			installs.push(...linked.linked.flatMap((path) => [path, realpathSync(path)]));
		} else if (made) await rmdir(install).catch(() => undefined);
		return [...new Set(installs)];
	} catch (error) {
		if (error instanceof ProbeError) throw error;
		throw new ProbeError(
			"invalidProbe",
			`the head ${commit} could not be written from ${checkout}: ${String(error)}`,
			{
				cause: error,
			},
		);
	} finally {
		await rm(repository, { recursive: true, force: true });
	}
}

// A parent env variable sandbox-runtime embeds in the wrapped command verbatim, so its value would reach a probe.
// JAVA_TOOL_OPTIONS can carry JVM-property credentials; denying it drops the inherited value from the wrap. The only
// other parent variable that survives is CLAUDE_CODE_TMPDIR, a path the probe's own `export TMPDIR` overrides, not a
// secret, so it is left alone.
const deniedEnvVars = ["JAVA_TOOL_OPTIONS"];

// Where util-linux puts unshare. A fixed list, not PATH, which the host's environment decides.
const unsharePaths = ["/usr/bin/unshare", "/bin/unshare"];

// sandbox-runtime's reads of Node's install, for a probe's `node`. The grandparent of the executable is granted only
// when it is a Node-only prefix, such as an nvm or a `node-*` directory; `/usr/bin/node`'s grandparent `/usr` would
// expose `/usr/local/etc/npmrc`, so a system install grants the binary and its module directory alone, both already
// under the system reads.
export function nodeReads(execPath: string): readonly string[] {
	const real = realpathSync(execPath);
	const prefix = dirname(dirname(real));
	const segments = prefix.split(sep);
	const nodeOnly =
		segments.includes(".nvm") ||
		/^node(-|$)/.test(basename(prefix)) ||
		(/^v?\d+\.\d+\.\d+/.test(basename(prefix)) && basename(dirname(prefix)) === "node");
	return (nodeOnly ? [prefix] : [real, join(prefix, "lib", "node_modules")]).filter((path) => existsSync(path));
}

// The length of the largest prefix of `buf` that ends on a complete UTF-8 sequence, so a cut never leaves a half
// character to decode as a replacement.
export function completeUtf8(buf: Buffer): number {
	let start = buf.length;
	while (start > 0 && (buf[start - 1]! & 0xc0) === 0x80) start--;
	if (start === 0) return buf.length;
	const lead = buf[start - 1]!;
	const expected =
		(lead & 0x80) === 0
			? 1
			: (lead & 0xe0) === 0xc0
				? 2
				: (lead & 0xf0) === 0xe0
					? 3
					: (lead & 0xf8) === 0xf0
						? 4
						: 0;
	if (expected === 0) return buf.length;
	return buf.length - (start - 1) >= expected ? buf.length : start - 1;
}

function gitLauncher(program: string): string {
	return `#!/bin/sh\nexec ${quote(program)} "$@"\n`;
}

function quote(text: string): string {
	return `'${text.replaceAll("'", "'\\''")}'`;
}

function bounded(name: string, value: number | undefined, limit: { default: number; max: number }): number {
	if (value === undefined) return limit.default;
	if (!Number.isSafeInteger(value) || value < 1 || value > limit.max)
		throw new ProbeError("invalidProbe", `${name} must be a whole number from 1 to ${limit.max}`);
	return value;
}

// A probe's files as given, or a ProbeError for a script or file out of bounds. It opens nothing.
export function validFiles(input: ProbeInput): readonly ProbeFile[] {
	if (typeof input.script !== "string" || Buffer.byteLength(input.script) > probeLimits.script)
		throw new ProbeError("invalidProbe", `a probe's script is text of at most ${probeLimits.script} bytes`);
	const files = input.files ?? [];
	if (files.length > probeLimits.files)
		throw new ProbeError("invalidProbe", `a probe has at most ${probeLimits.files} files`);
	const seen = new Set<string>([scriptName, runnerName, watchdogName, installName]);
	let bytes = 0;
	for (const file of files) {
		const parts = file.path.split("/");
		if (file.path.length > probeLimits.path || !parts.every((part) => segment.test(part)))
			throw new ProbeError(
				"invalidProbe",
				`a probe file's path is relative, at most ${probeLimits.path} characters, of letters, digits, '.', '_' and '-', and no segment starts with '.' or '-': ${JSON.stringify(file.path)}`,
			);
		// A case-insensitive filesystem opens two spellings as one file.
		const key = file.path.toLowerCase();
		const prefixes = parts.slice(0, -1).map((_, index) =>
			parts
				.slice(0, index + 1)
				.join("/")
				.toLowerCase(),
		);
		if (
			seen.has(key) ||
			prefixes.some((prefix) => seen.has(prefix)) ||
			[...seen].some((other) => other.startsWith(`${key}/`))
		)
			throw new ProbeError(
				"invalidProbe",
				`a probe file's path collides with another: ${JSON.stringify(file.path)}`,
			);
		seen.add(key);
		bytes += fileBytes(file).length;
	}
	if (bytes > probeLimits.fileBytes)
		throw new ProbeError("invalidProbe", `a probe's files hold at most ${probeLimits.fileBytes} bytes`);
	return files;
}

function validConditions(conditions: readonly string[] | undefined): readonly string[] {
	const given = conditions ?? [];
	const { count, length } = probeLimits.conditions;
	if (given.length > count || !given.every((each) => each.length <= length && probeConditions.pattern.test(each)))
		throw new ProbeError(
			"invalidProbe",
			`a probe takes at most ${count} Node conditions, each at most ${length} characters of letters, digits and '@', '_', '.', '/', ':', '+' or '-', not starting with one of the last five`,
		);
	return given;
}

// The tools the probe copies: manifest names, none the probe already resolves to the reviewer's own, each once.
function validTools(tools: ProbeTools | undefined): ProbeTools | undefined {
	const given = tools?.tools ?? [];
	const names = new Set(given.map((tool) => tool.name));
	const reserved: readonly string[] = probeTools.reserved;
	if (
		given.length > probeTools.count ||
		names.size !== given.length ||
		!given.every(
			(tool) =>
				probeTools.pattern.test(tool.name) && !reserved.includes(tool.name) && /^[0-9a-f]{64}$/.test(tool.digest),
		)
	)
		throw new ProbeError(
			"invalidProbe",
			`a probe takes at most ${probeTools.count} pinned tools, each a distinct manifest name other than ${reserved.join(", ")}, with its SHA-256`,
		);
	return given.length === 0 ? undefined : tools;
}

function leave(options: ProbeOptions): void {
	const { writer } = options;
	if (!writer.trusted) throw new ProbeError("headNotAllowed", `the head's code may not run here: ${writer.detail}`);
	if (writer.by === "writer" && !options.trustWriters)
		throw new ProbeError(
			"headNotAllowed",
			"the head's code may not run here: trust.writers is false in the repository's policy",
		);
}

function directory(path: string, what: string): string {
	let real: string;
	try {
		real = realpathSync(path);
	} catch (error) {
		throw new ProbeError("invalidProbe", `${what} ${path} cannot be read`, { cause: error });
	}
	if (!statSync(real).isDirectory()) throw new ProbeError("invalidProbe", `${what} ${path} is not a directory`);
	const home = realpathSync(homedir());
	const outside = relative(real, home);
	// A worktree at or above the reviewer's home would hand the probe all of it.
	if (outside !== ".." && !outside.startsWith(`..${sep}`))
		throw new ProbeError("invalidProbe", `${what} ${path} holds the home directory`);
	return real;
}

// The installed package's own directory: Linux runs its seccomp helper from there.
function runtimePackage(): string {
	return dirname(dirname(fileURLToPath(import.meta.resolve("@anthropic-ai/sandbox-runtime"))));
}

// The paths a probe's policy is built from: its scratch and linked installs, and the host's Node, npm and system paths.
type PolicyPaths = {
	readonly platform: "darwin" | "linux";
	readonly scratch: string;
	/** Whether the probe holds pinned tools in its scratch's `tools` directory. */
	readonly tools: boolean;
	readonly installs: readonly string[];
	readonly node: readonly string[];
	readonly npmrc: string;
	readonly runtime: string;
	readonly system: readonly string[];
};

// What a probe may read and write, for its paths.
function policyFor(paths: PolicyPaths): ProbePolicy {
	const run = join(paths.scratch, "run");
	const tree = join(paths.scratch, "tree");
	return {
		read: [
			tree,
			...paths.installs,
			...paths.node,
			paths.runtime,
			join(paths.scratch, "probe"),
			run,
			...(paths.tools ? [join(paths.scratch, toolsName)] : []),
			...paths.system,
		],
		// A granted Node prefix's `etc` holds the global npmrc, and npm's own directory its builtin one; either can carry a
		// registry token.
		deny: ["/", ...paths.node.map((path) => join(path, "etc")), paths.npmrc],
		denyGlobs: [tree, ...paths.installs].flatMap((root) => denyGlobs.map((pattern) => posix.join(root, pattern))),
		write: [run],
		// sandbox-runtime keeps this writable for itself whatever the policy says.
		denyWrite: paths.platform === "darwin" ? ["/tmp/claude", "/private/tmp/claude"] : ["/tmp/claude"],
	};
}

// The most of fd 3 a run keeps, its last bytes: the runner's record is well under this.
const recordLimit = 256;

// How the probe's own process ended, from the last line its runner wrote to fd 3. A record that is absent, malformed or
// past the bound leaves both null, which shows nothing.
export function endingOf(record: Buffer): { exitCode: number | null; signal: string | null } {
	const unknown = { exitCode: null, signal: null };
	const lines = record.toString("utf8").split("\n");
	// The record ends with a newline and starts on a line of its own, so a whole line has a newline on each side of it.
	if (lines.length < 3 || lines.at(-1) !== "") return unknown;
	let ending: unknown;
	try {
		ending = JSON.parse(lines.at(-2)!);
	} catch {
		return unknown;
	}
	if (typeof ending !== "object" || ending === null || Object.keys(ending).length !== 2) return unknown;
	const { code, signal } = ending as { code?: unknown; signal?: unknown };
	if (Number.isInteger(code) && (code as number) >= 0 && (code as number) <= 255 && signal === null)
		return { exitCode: code as number, signal: null };
	if (code === null && typeof signal === "string" && Object.hasOwn(osConstants.signals, signal))
		return { exitCode: null, signal };
	return unknown;
}

// The shell command the sandbox runs for a probe in `scratch`.
function commandFor({ scratch, node, timeout }: { scratch: string; node: string; timeout: number }): string {
	const tree = join(scratch, "tree");
	const run = join(scratch, "run");
	return `cd ${quote(tree)} && export HOME=${quote(join(run, "home"))} TMPDIR=${quote(join(run, "tmp"))} && ulimit -t ${Math.ceil(backstop(timeout) / 1000)} && exec ${quote(node)} ${quote(join(scratch, "probe", runnerName))}`;
}

// The environment a probe in `scratch` starts with. spawn leaves out a variable whose value is undefined.
// The pinned tools come first, so a program of the same name elsewhere on PATH never shadows one.
function environmentFor({
	scratch,
	node,
	git,
	tools,
	lang,
}: {
	scratch: string;
	node: string;
	git: ProbeGit;
	tools: boolean;
	lang: string | undefined;
}) {
	const run = join(scratch, "run");
	const linked = "program" in git;
	const path = [
		...(tools ? [join(scratch, toolsName)] : []),
		dirname(node),
		...(linked ? [join(scratch, gitName)] : []),
		"/usr/bin",
		"/bin",
	].join(":");
	const noSystem = "noSystem" in git;
	return {
		PATH: path,
		HOME: join(run, "home"),
		TMPDIR: join(run, "tmp"),
		LANG: lang,
		...(noSystem ? { GIT_CONFIG_NOSYSTEM: "1" } : {}),
	};
}

function executable(path: string): boolean {
	try {
		accessSync(path, constants.X_OK);
		return statSync(path).isFile();
	} catch {
		return false;
	}
}

// bubblewrap with a filter that keeps the kernel's keyrings from what it runs, as the script says.
export const keylessBubblewrap = fileURLToPath(new URL("../bin/bwrap-without-keyrings", import.meta.url));

/** The parts of sandbox-runtime's manager a probe uses. */
export type SandboxRuntime = Pick<
	typeof SandboxManager,
	| "isSupportedPlatform"
	| "checkDependencies"
	| "initialize"
	| "getLinuxHttpSocketPath"
	| "registerCommandNetworkLists"
	| "unregisterCommandNetworkLists"
	| "wrapWithSandboxArgv"
	| "cleanupAfterCommand"
	| "reset"
>;

type ReadRules = { denyRead: FilesystemPathEntry[]; allowRead: FilesystemPathEntry[] };

// The read rules the wrap gives sandbox-runtime: every entry a literal path, but the deny globs.
export function readRules(policy: ProbePolicy): ReadRules {
	const literal = (path: string) => ({ path, literal: true as const });
	return { denyRead: [...policy.deny.map(literal), ...policy.denyGlobs], allowRead: policy.read.map(literal) };
}

// What sandbox-runtime makes writable for its own convenience, under the home directory it finds now, that `rules` leave
// writable; with no rules, all of it. A read denial of everything leaves only the writes every sandbox needs.
export function convenienceWrites(rules?: ReadRules): string[] {
	const own = getDefaultWritePaths({ denyRead: [{ path: "/", literal: true }] });
	return getDefaultWritePaths(rules).filter((path) => !own.includes(path));
}

// sandbox-runtime's manager is one per process, so every wrapper of one runtime shares its session count and queue; a
// count of its own would let one wrapper's last close reset the manager under another's open probe.
type Sessions = { count: number; queue: Promise<void>; bubblewrap: string; connections: Set<Socket> };
const sessionsOf = new WeakMap<SandboxRuntime, Sessions>();

// sandbox-runtime's reset waits until every connection through its proxy has closed, at the far end too, so a host that
// never answers would hold it, and every later session, for good. It keeps its servers to itself, so each that starts to
// listen as it initializes is found here, and its connections are kept for the last close to end.
const starting = new AsyncLocalStorage<Set<Socket>>();
subscribe("tracing:net.server.listen:asyncStart", (message) => {
	const connections = starting.getStore();
	if (connections === undefined) return;
	(message as { server: Server }).server.on("connection", (socket) => {
		connections.add(socket);
		socket.once("close", () => connections.delete(socket));
	});
});

/** sandbox-runtime as a {@link ProbeSandbox}. Its manager is one per process, so one session serves every open probe. */
export class RuntimeSandbox implements HostPassSandbox {
	readonly platform: "darwin" | "linux";
	readonly kind = "sandbox-runtime";
	readonly #name: string;
	readonly #runtime: SandboxRuntime;
	readonly #unshare: string | null;
	readonly #ask: HostAsk | undefined;
	readonly #bubblewrap: string;
	// open and close run one at a time on the shared manager, so a reset can never complete after a newer open tears its
	// session down. Each call waits for the ones before it, and a thrown step does not poison the chain.
	readonly #sessions: Sessions;

	constructor(
		runtime: SandboxRuntime = SandboxManager,
		name: string = platform(),
		unshare: string | null = unsharePaths.find((path) => existsSync(path)) ?? null,
		ask?: HostAsk,
		bubblewrap: string = keylessBubblewrap,
	) {
		this.#bubblewrap = bubblewrap;
		this.#runtime = runtime;
		this.#unshare = unshare;
		this.#ask = ask;
		this.#sessions = sessionsOf.get(runtime) ?? {
			count: 0,
			queue: Promise.resolve(),
			bubblewrap,
			connections: new Set(),
		};
		sessionsOf.set(runtime, this.#sessions);
		this.#name = name;
		this.platform = name === "darwin" ? "darwin" : "linux";
	}

	// A confinement tool's dependency warnings each weaken it: a missing seccomp helper leaves unix sockets unrestricted,
	// an old bubblewrap cannot mask a non-regular file, a library in a writable path can be rewritten. So a warning is as
	// fatal as an error, and a probe is refused rather than run less confined than it says.
	unavailable(): string | undefined {
		if (this.#name !== "darwin" && this.#name !== "linux") return `probes run on macOS and Linux, not ${this.#name}`;
		if (!this.#runtime.isSupportedPlatform()) return "sandbox-runtime does not support this platform";
		if (this.platform === "linux" && this.#unshare === null)
			return "util-linux's unshare is not installed, so a probe would share the host's IPC namespace";
		// sandbox-runtime checks the program it is given only once it is configured, and that is when a probe opens.
		if (this.platform === "linux" && !executable(this.#bubblewrap))
			return `${this.#bubblewrap} is missing or cannot be run, so a probe would reach the host's kernel keyrings`;
		const { errors, warnings } = this.#runtime.checkDependencies();
		const problems = [...errors, ...warnings];
		return problems.length === 0 ? undefined : `sandbox-runtime cannot run here: ${problems.join("; ")}`;
	}

	git(): Promise<ProbeGit> {
		return probeGit(this.platform, this.#ask);
	}

	#enqueue(step: () => Promise<void>): Promise<void> {
		const run = this.#sessions.queue.then(step);
		this.#sessions.queue = run.then(
			() => {},
			() => {},
		);
		return run;
	}

	open(): Promise<void> {
		return this.#enqueue(async () => {
			if (this.#sessions.count === 0) {
				this.#sessions.bubblewrap = this.#bubblewrap;
				await starting.run(this.#sessions.connections, () =>
					this.#runtime.initialize({
						network: { allowedDomains: [], deniedDomains: [] },
						filesystem: { denyRead: [], allowRead: [], allowWrite: [], denyWrite: [] },
						...(this.platform === "linux" ? { bwrapPath: this.#bubblewrap } : {}),
					}),
				);
			} else if (this.#sessions.bubblewrap !== this.#bubblewrap)
				throw new Error(
					`sandbox-runtime already starts ${this.#sessions.bubblewrap} for this process, so it cannot start ${this.#bubblewrap}`,
				);
			this.#sessions.count++;
		});
	}

	// sandbox-runtime's own list of hosts is the process's, so a host there would open to every probe beside the command,
	// and the list `wrap` hands it allows nothing. A list registered under an ID opens to whoever presents the ID.
	pass(hosts: readonly string[]): HostPass {
		const id = randomBytes(16).toString("base64url");
		this.#runtime.registerCommandNetworkLists(id, { allowedDomains: [...hosts] });
		return { id, end: () => this.#runtime.unregisterCommandNetworkLists(id) };
	}

	async wrap(command: string, policy: ProbePolicy, pass?: HostPass): Promise<readonly string[]> {
		const literal = (path: string) => ({ path, literal: true as const });
		// The proxy's socket lies in the temporary folder, which a policy may deny, so only a command with a pass is shown it.
		const socket = pass === undefined ? undefined : this.#runtime.getLinuxHttpSocketPath();
		const shown = socket === undefined ? policy : { ...policy, read: [...policy.read, socket] };
		const { argv } = await this.#runtime.wrapWithSandboxArgv(
			command,
			"/bin/bash",
			{
				network: { allowedDomains: [], deniedDomains: [] },
				filesystem: {
					...readRules(shown),
					allowWrite: policy.write.map(literal),
					denyWrite: policy.denyWrite.map(literal),
				},
				credentials: { envVars: deniedEnvVars.map((name) => ({ name, mode: "deny" as const })) },
			},
			undefined,
			undefined,
			pass === undefined ? undefined : { commandId: pass.id },
		);
		if (this.platform === "darwin") return argv;
		// bubblewrap shares the host's IPC namespace, where a probe running as the host's user could read or remove its
		// System V and POSIX queues, semaphores and shared memory. A user namespace of our own, keeping the uid that
		// sandbox-runtime chose its flags for, gives everything under bubblewrap a fresh one. unshare execs bubblewrap in
		// place, so the pid Melian records is still the sandbox's.
		if (this.#unshare === null) throw new Error("util-linux's unshare is not installed");
		return [this.#unshare, "--user", "--map-current-user", "--ipc", "--", ...argv];
	}

	cleanup(): void {
		this.#runtime.cleanupAfterCommand();
	}

	close(): Promise<void> {
		return this.#enqueue(async () => {
			if (this.#sessions.count === 0) return;
			this.#sessions.count--;
			if (this.#sessions.count > 0) return;
			for (const connection of this.#sessions.connections) connection.destroy();
			await this.#runtime.reset();
		});
	}
}

// One per process, since sandbox-runtime's manager is.
const runtime = new RuntimeSandbox();

// The scratch's own fixed directories, those close() may make writable so `rm` can remove them. `probe`, `run` and
// `tools` sit directly under the scratch, which the probe cannot write, so their names cannot be swapped; `run/home` and
// `run/tmp` sit under the writable `run`, so a survivor could swap one for a symlink, and the open below guards against
// that.
const fixedScratchDirs = ["probe", "run", join("run", "home"), join("run", "tmp"), toolsName];

// Makes each fixed scratch directory writable through an O_NOFOLLOW, O_DIRECTORY descriptor and changes its mode through
// that descriptor alone. Cleanup never changes a mode or lists a directory by path: a survivor that swaps one of these
// for a symlink to a host directory makes the open fail (ELOOP), which skips it, rather than chmodding the target. Every
// component above each of these is a directory the probe cannot write, so the path cannot be swapped on the way down.
// Anything the probe locked deeper inside `run` is left for `rm`; if `rm` then cannot remove it, close() reports it.
export async function relaxScratch(scratch: string): Promise<void> {
	for (const relative of ["", ...fixedScratchDirs]) {
		let handle: Awaited<ReturnType<typeof openFile>> | undefined;
		try {
			handle = await openFile(
				join(scratch, relative),
				constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
			);
			await handle.chmod(0o700);
		} catch {
			// Gone, or swapped for a symlink, or already unopenable: leave it for rm, which close() reports if it blocks.
		} finally {
			await handle?.close();
		}
	}
}

/**
 * One probe: a script and its files, run under sandbox-runtime with no network, a scratch home, writes to its scratch
 * directory alone and reads of the head's tracked tree, its dependency install, Node and the system's libraries alone. Open it with
 * {@link Probe.open}, run it with {@link Probe.run} as often as needed, and {@link Probe.close} it to remove its scratch.
 */
export class Probe {
	readonly #scratch: string;
	readonly #installs: readonly string[];
	readonly #timeout: number;
	readonly #outputLimit: number;
	readonly #sandbox: ProbeSandbox;
	readonly #git: ProbeGit;
	readonly #tools: boolean;
	#closed = false;
	#running = false;
	// A wrap still running past its setup bound, released once it settles. close() waits for it before releasing the
	// session, since a reset under it would let its late release take a newer probe's resources.
	#lateWrap: Promise<void> | undefined;

	private constructor(
		scratch: string,
		installs: readonly string[],
		limits: { timeout: number; output: number },
		sandbox: ProbeSandbox,
		git: ProbeGit,
		tools: boolean,
	) {
		this.#scratch = scratch;
		this.#installs = installs;
		this.#timeout = limits.timeout;
		this.#outputLimit = limits.output;
		this.#sandbox = sandbox;
		this.#git = git;
		this.#tools = tools;
	}

	/**
	 * Writes the probe into a fresh scratch directory and opens the sandbox. Throws {@link ProbeError}: `headNotAllowed`
	 * for a head the host has not allowed, `invalidProbe` for a script, file, limit, tool list or directory out of bounds,
	 * `toolUnverified` for a pinned tool that no longer matches the digest the review recorded, and `sandboxUnavailable`
	 * where the sandbox cannot run, so a probe never runs unconfined.
	 */
	static async open(input: ProbeInput, options: ProbeOptions): Promise<Probe> {
		leave(options);
		const files = validFiles(input);
		const conditions = validConditions(options.conditions);
		const tools = validTools(options.tools);
		const limits = {
			timeout: bounded("timeout", options.timeout, probeLimits.timeout),
			output: bounded("outputLimit", options.outputLimit, probeLimits.output),
		};
		const sandbox = options.sandbox ?? runtime;
		const reason = sandbox.unavailable();
		if (reason !== undefined) throw new ProbeError("sandboxUnavailable", reason);
		const head = options.head === undefined ? undefined : planned(options.head);
		const scratch = realpathSync(await mkdtemp(join(tmpdir(), "melian-probe-")));
		// PATH separates its entries with ':', so a tools directory under a path holding one would put another on it.
		if (tools !== undefined && scratch.includes(":")) {
			await rm(scratch, { recursive: true }).catch(() => undefined);
			throw new ProbeError(
				"sandboxUnavailable",
				`the probe's scratch ${scratch} holds a ':', which would split its PATH`,
			);
		}
		let installs: readonly string[] = [];
		let git: ProbeGit = { reads: [] };
		try {
			git = (await sandbox.git?.()) ?? git;
			for (const path of ["probe", "run/home", "run/tmp", "tree"])
				await mkdir(join(scratch, path), { recursive: true });
			// The probe's PATH reaches git through this one script, so no neighbour of git's program is on it. It starts git by
			// its own path, not a link's, since Apple's git finds its exec path and templates from the path it was started by.
			if ("program" in git) {
				await mkdir(join(scratch, gitName));
				await writeFile(join(scratch, gitName, "git"), gitLauncher(git.program), { mode: 0o755 });
			}
			if (head !== undefined) installs = await writeHead(head, join(scratch, "tree"));
			await writeFile(join(scratch, "probe", scriptName), input.script);
			// A watchdog inside the probe's Node process exits the probe at its own limit even if the Melian process dies
			// and so never stops it. It is a backstop past Melian's own deadline, so a running Melian stops the probe
			// first; a grandchild that reparents away from that process still escapes it, as the decision records.
			await writeFile(join(scratch, "probe", watchdogName), watchdogSource(backstop(limits.timeout)));
			await writeFile(join(scratch, "probe", runnerName), runnerSource(conditions));
			if (existsSync(join(scratch, "tree", installName)))
				await symlink(join("..", "tree", installName), join(scratch, "probe", installName));
			for (const file of files) {
				const target = join(scratch, "probe", ...file.path.split("/"));
				await mkdir(dirname(target), { recursive: true });
				await writeFile(target, fileBytes(file));
			}
			// Last, after every write the head can steer: the copy reads each tool again and checks it against the digest
			// the review recorded, so nothing between the review's provisioning and this probe can change what runs.
			if (tools !== undefined) {
				await mkdir(join(scratch, toolsName), { mode: 0o700 });
				await tools.copy(join(scratch, toolsName));
			}
			const opening = sandbox.open();
			await withBound(opening, probeLimits.setup, "the sandbox did not start").catch((error: unknown) => {
				// The bound gave up on an open that may still finish; release its session then, so the shared manager's
				// count returns to zero instead of leaking.
				void opening.then(
					() => sandbox.close(),
					() => undefined,
				);
				throw error;
			});
		} catch (error) {
			await rm(scratch, { recursive: true }).catch(() => undefined);
			if (error instanceof ProbeError && (error.code === "invalidProbe" || error.code === "toolUnverified"))
				throw error;
			throw new ProbeError("sandboxUnavailable", `the probe could not start: ${String(error)}`, { cause: error });
		}
		return new Probe(scratch, installs, limits, sandbox, git, tools !== undefined);
	}

	/** The sandbox a probe runs under when its options name none. */
	static readonly sandbox: ProbeSandbox = runtime;

	/** Whether a probe can run on this machine, by running an empty one. */
	static async availability(sandbox: ProbeSandbox = runtime): Promise<ProbeAvailability> {
		return Probe.#tried("process.exit(0);\n", "an empty probe", sandbox);
	}

	/**
	 * Whether a probe can run git on this machine, by running one that creates a repository in its temporary directory.
	 * The probe runs under no variable of the reviewer's, so no `GIT_` variable reaches its git.
	 */
	static async gitAvailability(sandbox: ProbeSandbox = runtime): Promise<ProbeAvailability> {
		const found = await sandbox.git?.();
		if (found !== undefined && "unavailable" in found) return { available: false, reason: found.unavailable };
		return Probe.#tried(gitScript, "a probe's git init", sandbox);
	}

	static async #tried(script: string, what: string, sandbox: ProbeSandbox): Promise<ProbeAvailability> {
		try {
			const probe = await Probe.open(
				{ script },
				{ writer: { trusted: true, by: "reviewer" }, trustWriters: true, sandbox },
			);
			let result: ProbeResult;
			let cleanup!: CleanupOutcome;
			try {
				result = await probe.run();
			} finally {
				cleanup = await probe.close();
			}
			if (result.error !== undefined)
				return { available: false, reason: `stopping ${what}'s processes failed: ${result.error}` };
			if (result.exitCode !== 0) {
				const ended =
					result.exitCode !== null
						? `exited ${result.exitCode}`
						: result.signal !== null
							? `was ended by ${result.signal}`
							: "ended with no record of how";
				return {
					available: false,
					reason: `${what} ${ended}${result.output === "" ? "" : `: ${result.output.trim()}`}`,
				};
			}
			if (!cleanup.removed)
				return { available: false, reason: `${what}'s scratch could not be removed: ${cleanup.reason}` };
			return { available: true };
		} catch (error) {
			return { available: false, reason: error instanceof Error ? error.message : String(error) };
		}
	}

	/** What the probe may read and write, as the sandbox is given it. */
	get policy(): ProbePolicy {
		const { platform } = this.#sandbox;
		return policyFor({
			platform,
			scratch: this.#scratch,
			tools: this.#tools,
			installs: this.#installs,
			node: nodeReads(process.execPath),
			npmrc: join(dirname(dirname(realpathSync(process.execPath))), "lib", "node_modules", "npm", "npmrc"),
			runtime: runtimePackage(),
			system: [...systemReads[platform].filter((path) => existsSync(path)), ...this.#gitReads],
		});
	}

	get #gitReads(): readonly string[] {
		if (!("reads" in this.#git)) return [];
		return "program" in this.#git ? [join(this.#scratch, gitName), ...this.#git.reads] : this.#git.reads;
	}

	/** Runs the probe once, within its time and output limits, and ends every process it started. */
	async run(): Promise<ProbeResult> {
		if (this.#closed) throw new ProbeError("closed", "the probe is closed");
		if (this.#running) throw new ProbeError("invalidProbe", "a probe runs once at a time");
		this.#running = true;
		const node = realpathSync(process.execPath);
		const tree = join(this.#scratch, "tree");
		const command = commandFor({ scratch: this.#scratch, node, timeout: this.#timeout });
		const chunks: Buffer[] = [];
		let size = 0;
		let truncated = false;
		let record = Buffer.alloc(0);
		// How the sandbox's own process exited, which a launch failure decides, apart from the probe's recorded ending.
		let launched: number | null = null;
		let child: ProbeProcess | undefined;
		let argv: readonly string[] | undefined;
		let outcome: ProbeResult | undefined;
		try {
			rmSync(join(this.#scratch, "run", startedName), { force: true });
			// Starting the sandbox is bounded apart from the run, so wrapping the command cannot hang unbounded before the
			// probe's own time limit begins.
			const wrapping = this.#sandbox.wrap(command, this.policy);
			const wrapped = wrapping.catch((error: unknown) => {
				throw new ProbeError("sandboxUnavailable", `the sandbox refused the probe: ${String(error)}`, {
					cause: error,
				});
			});
			// sandbox-runtime counts the sandboxes it wrapped and releases one that threw itself, so only a wrap that succeeded
			// is released, a late one once it settles; a second release would take a running sandbox's mount points.
			argv = await withBound(wrapped, probeLimits.setup, "the sandbox did not wrap the probe").catch(
				(error: unknown) => {
					this.#lateWrap = wrapping.then(
						() => this.#sandbox.cleanup(),
						() => {},
					);
					throw error;
				},
			);
			child = ProbeProcess.start(argv, {
				cwd: tree,
				env: environmentFor({
					scratch: this.#scratch,
					node,
					git: this.#git,
					tools: this.#tools,
					lang: process.env.LANG,
				}),
				timeoutMs: this.#timeout,
				record: (chunk) => {
					record = Buffer.concat([record, chunk]).subarray(-recordLimit);
				},
				output: (chunk) => {
					if (truncated) return;
					const room = this.#outputLimit - size;
					if (chunk.length > room) {
						chunks.push(chunk.subarray(0, room));
						size = this.#outputLimit;
						truncated = true;
						child!.cut();
						return;
					}
					chunks.push(chunk);
					size += chunk.length;
				},
			});
			const exit = await child.wait();
			launched = exit.code;
			const bytes = Buffer.concat(chunks);
			// A cut at the output limit can fall inside a multi-byte character; decode only up to the last whole one.
			const output = new TextDecoder().decode(truncated ? bytes.subarray(0, completeUtf8(bytes)) : bytes);
			const result = { ...endingOf(record), output, truncated, timedOut: exit.timedOut };
			outcome = exit.error === undefined ? result : { ...result, error: exit.error };
		} finally {
			const stopped = await child?.stop().then(
				() => undefined,
				(error: unknown) => (error instanceof Error ? error.message : String(error)),
			);
			if (argv !== undefined) this.#sandbox.cleanup();
			this.#running = false;
			// A run that settled keeps its result, with the failed stop as its error unless it already holds one.
			if (outcome !== undefined && stopped !== undefined) outcome = { ...outcome, error: outcome.error ?? stopped };
		}
		const ended = !outcome.timedOut && !outcome.truncated && launched !== null;
		if (
			ended &&
			!(await lstat(join(this.#scratch, "run", startedName)).then(
				() => true,
				() => false,
			))
		)
			throw new ProbeError(
				"sandboxUnavailable",
				neverStarted(`the probe never started: its sandbox exited ${launched}`, outcome.output.trim(), {
					// A probe can delete its started file and print a refusal's words. Its runner still records its ending, and a
					// probe that kills the runner first ends the sandbox by that signal, where Ubuntu's refusals exit 1.
					sandboxWrote: record.length === 0 && launched === 1,
				}),
			);
		return outcome;
	}

	/**
	 * Removes the scratch directory and releases the sandbox. Safe to call twice. A cleanup failure never throws: it
	 * returns `{ removed: false }` with the leftover path, so it cannot replace the probe's result, and the scratch is
	 * left in place rather than risking a host change. The sandbox is released either way.
	 */
	async close(): Promise<CleanupOutcome> {
		if (this.#closed) return { removed: true };
		this.#closed = true;
		try {
			await relaxScratch(this.#scratch);
			await rm(this.#scratch, { recursive: true, force: true, maxRetries: 2, retryDelay: 50 });
			return { removed: true };
		} catch (error) {
			// rm's force already treats a scratch someone else removed as gone, so any error here is a real leftover.
			return { removed: false, leftover: this.#scratch, reason: (error as Error).message };
		} finally {
			// A wrap that never settles keeps the session: a leaked session is safe, a reset under a live wrap is not.
			const settled =
				this.#lateWrap === undefined ||
				(await withBound(this.#lateWrap, probeLimits.setup, "the sandbox did not wrap the probe").then(
					() => true,
					() => false,
				));
			if (settled) await this.#sandbox.close();
		}
	}
}
