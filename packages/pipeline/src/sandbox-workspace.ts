import { spawn } from "node:child_process";
import type { Dirent } from "node:fs";
import { lstatSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { lstat, opendir, rm, writeFile } from "node:fs/promises";
import { homedir, platform as hostPlatform, tmpdir, userInfo } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Readable } from "node:stream";
import { finished } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import NpmConfig from "@npmcli/config";
import npmDefinitions from "@npmcli/config/lib/definitions/index.js";
import { installedVersion } from "./installed-version.ts";
import {
	convenienceWrites,
	type HostPass,
	type HostPassSandbox,
	type ProbePolicy,
	RuntimeSandbox,
	readRules,
} from "./probe.ts";
import {
	type AdapterCommand,
	type AdapterExit,
	type AdapterRequest,
	type CommandStarter,
	type NetworkReach,
	type PrepareScope,
	type WorkspaceAdapter,
	WorkspaceError,
	type WorkspaceRecipe,
	workspaceLimits,
} from "./workspace.ts";
import { WorkspaceTree } from "./workspace-files.ts";
import { ownedFolder, workspaceFolders } from "./workspace-sweep.ts";

/** The fixed shape of a Linux workspace's sandbox. */
export const sandboxWorkspaceSettings = {
	/** Entries one walk of the opened directories reads; past it, they are refused whole. */
	walk: 100_000,
	/** How long the sandbox may take to exit after a kill before Melian kills again, and how many kills it sends. */
	grace: 2_000,
	kills: 3,
	/** The bytes of the sandbox's own text Melian keeps from a command that never started. */
	launchText: 65_536,
	/**
	 * sandbox-runtime makes this, and its /private spelling, writable for every command it wraps, and every sandbox of the
	 * machine shares it.
	 */
	shared: "/tmp/claude",
} as const;

// Why no workspace with prepare commands opens on Linux for a base that names no host: prepare would reach nothing.
export const noPrepareHosts =
	"the base's workspace.hosts names no host for prepare to reach, so no workspace with prepare commands opens on Linux";

/**
 * Whether this machine names a proxy of its own. sandbox-runtime sends prepare's requests through it, but for a host that
 * `NO_PROXY` names, and the proxy then finds the host. So sandbox-runtime refuses no name that leads to this machine or
 * to a cloud's metadata address. It has no call that says whether it will, so the variables it reads are read here.
 */
export function namesProxy(env: NodeJS.ProcessEnv = process.env): boolean {
	return ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"].some((name) => env[name]);
}

/** Why no Linux workspace opens for Melian run as root: each command would run as root, mapped into the sandbox. */
export const asRoot =
	"Melian runs as root, so each command would run as root and read files no workspace may, such as /etc/shadow; run Melian as another user";

/**
 * The host's directories denied to every command, beside the list no policy opens. The home directory is denied by the
 * maintainer's ruling; widening the denial is a line here.
 */
export function deniedRegions(home: string): readonly string[] {
	return [home];
}

// The host's temporary folder, where every workspace's copy and scratch lie, each probe's files and sandbox-runtime's
// sockets. A command is shown its own two folders there, and what the base opens.
function temporaryFolders(scratch: string): readonly string[] {
	return [...new Set([tmpdir(), scratch].flatMap(spellings))];
}

// sandbox-runtime runs its seccomp helper from here inside the sandbox, so a denied home that holds the install needs it.
const seccompHelpers = join(
	realpathSync(dirname(dirname(fileURLToPath(import.meta.resolve("@anthropic-ai/sandbox-runtime"))))),
	"vendor",
	"seccomp",
);

// What the list names under the home directory: its credentials, configuration, stores and shell history.
const listedUnderHome = [
	".ssh",
	".aws",
	".gnupg",
	".codex",
	".claude",
	".pi",
	".npmrc",
	".netrc",
	".bash_history",
	".zsh_history",
	".history",
	".node_repl_history",
	".python_history",
	join(".config", "gh"),
	join(".config", "melian"),
	join(".local", "share", "keyrings"),
	join(".local", "share", "fish"),
	// Every other well-known credential store: a whole directory where all of it is credentials, and only the credential
	// file where the rest is a cache a workspace may open.
	".azure",
	join(".config", "gcloud"),
	join(".config", "doctl"),
	join(".terraform.d", "credentials.tfrc.json"),
	".vault-token",
	join(".cargo", "credentials.toml"),
	join(".cargo", "credentials"),
	join(".m2", "settings.xml"),
	join(".m2", "settings-security.xml"),
	join(".gradle", "gradle.properties"),
	".pypirc",
	join(".config", "pip", "pip.conf"),
	join(".pip", "pip.conf"),
	join(".config", "pypoetry", "auth.toml"),
	join(".gem", "credentials"),
	join(".local", "share", "gem", "credentials"),
	join(".bundle", "config"),
	join(".composer", "auth.json"),
	join(".config", "composer", "auth.json"),
	join(".nuget", "NuGet", "NuGet.Config"),
	join(".config", "NuGet", "NuGet.Config"),
	".yarnrc",
	".yarnrc.yml",
	join(".config", "go", "env"),
	".git-credentials",
	join(".config", "git", "credentials"),
	join(".config", "glab-cli"),
	join(".config", "hub"),
	".docker",
	join(".config", "containers", "auth.json"),
	".kube",
	join(".config", "helm"),
	".pgpass",
	".my.cnf",
	".password-store",
	".claude.json",
	".terraformrc",
	".s3cfg",
	".boto",
];

/**
 * The last names of `listedUnderHome` paths that no opened directory is refused for holding: each is a name projects and
 * packages commit for their own use, so refusing it would close directories that hold no one's secret.
 */
export const genericNames: Readonly<Record<string, string>> = {
	gh: "a directory of GitHub scripts or workflows in many projects",
	melian: "Melian's own name, which its checkout and its packages carry",
	fish: "fish's own source tree and many plugins' directories",
	gcloud: "a directory of Google Cloud deployment files in many projects",
	doctl: "DigitalOcean's own source tree and many projects' deployment directories",
	credentials: "a directory Rails and many frameworks keep for encrypted files, and a common package name",
	"settings.xml": "a file Android, IDEs and Maven projects commit",
	"gradle.properties": "a file every Gradle project commits",
	"pip.conf": "a file projects commit to name their package index",
	"auth.toml": "a generic file name",
	config: "a generic name, in almost every project",
	"auth.json": "a generic file name, in many packages",
	"nuget.config": "a file .NET projects commit to name their package sources",
	".yarnrc": "a file Yarn projects commit",
	".yarnrc.yml": "a file every Yarn 2 project commits",
	env: "a generic name, such as a Python virtual environment's directory",
	hub: "a generic name",
	helm: "a directory of Helm charts in many projects",
};

// Names no opened directory may hold, at any depth, matched in any letter case: the last name of every path listed under
// the home directory but the generic ones, and the names listed elsewhere.
const listedNames = new Set([
	...listedUnderHome.map((path) => basename(path).toLowerCase()).filter((name) => !(name in genericNames)),
	".git",
	// npm's global and builtin configuration, in a Node install other than the one running Melian.
	"npmrc",
	"melian.secrets.yaml",
]);

function listedName(name: string): boolean {
	const lower = name.toLowerCase();
	return listedNames.has(lower) || lower.startsWith(".env") || lower === ".history" || lower.endsWith("_history");
}

// Variables that move a listed directory or file elsewhere, each with the listed paths under where it points; none
// names the value itself. Each is listed inside the home or not, as the decision says. npm reads its own in any letter
// case, so those match any spelling.
const listedByVariable: Readonly<Record<string, readonly string[]>> = {
	GH_CONFIG_DIR: [],
	CODEX_HOME: [],
	PI_CODING_AGENT_DIR: [],
	CLAUDE_CONFIG_DIR: [],
	MELIAN_STATE_DIR: [],
	npm_config_userconfig: [],
	npm_config_globalconfig: [],
	XDG_CONFIG_HOME: [
		"gh",
		"melian",
		"gcloud",
		"doctl",
		join("pip", "pip.conf"),
		join("pypoetry", "auth.toml"),
		join("composer", "auth.json"),
		join("NuGet", "NuGet.Config"),
		join("go", "env"),
		join("git", "credentials"),
		"glab-cli",
		"hub",
		join("containers", "auth.json"),
		"helm",
	],
	GNUPGHOME: [],
	AWS_SHARED_CREDENTIALS_FILE: [],
	AWS_CONFIG_FILE: [],
	HISTFILE: [],
	XDG_DATA_HOME: ["keyrings", "fish", join("gem", "credentials")],
	npm_config_prefix: [join("etc", "npmrc")],
	DOCKER_CONFIG: [],
	// A list of files, split on ":" as kubectl reads it.
	KUBECONFIG: [],
	CARGO_HOME: ["credentials.toml", "credentials"],
	GRADLE_USER_HOME: ["gradle.properties"],
	CLOUDSDK_CONFIG: [],
	AZURE_CONFIG_DIR: [],
	HELM_CONFIG_HOME: [],
	GLAB_CONFIG_DIR: [],
	COMPOSER_HOME: ["auth.json"],
	NETRC: [],
	PGPASSFILE: [],
	REGISTRY_AUTH_FILE: [],
	TF_CLI_CONFIG_FILE: [],
	BUNDLE_USER_CONFIG: [],
	GIT_CONFIG_GLOBAL: [],
	PIP_CONFIG_FILE: [],
	MYSQL_HOME: ["my.cnf"],
	// podman's, buildah's and skopeo's login.
	XDG_RUNTIME_DIR: [join("containers", "auth.json")],
	PASSWORD_STORE_DIR: [],
	POETRY_CONFIG_DIR: ["auth.toml"],
	GOENV: [],
	BUNDLE_USER_HOME: ["config"],
	HUB_CONFIG: [],
	NODE_REPL_HISTORY: [],
	PYTHON_HISTORY: [],
	GOOGLE_APPLICATION_CREDENTIALS: [],
	AWS_WEB_IDENTITY_TOKEN_FILE: [],
	AZURE_FEDERATED_TOKEN_FILE: [],
};

/** The host a Linux workspace is built for; a test passes its own. */
export interface SandboxHost {
	/** The home directory `~` names, as $HOME and `os.homedir()` give it. */
	readonly home: string;
	/** Every other home directory a reader of Melian's would read, each denied with the list under it. */
	readonly otherHomes?: readonly string[];
	readonly env: Readonly<Record<string, string | undefined>>;
	/** The Node that runs Melian, whose prefix holds the global npmrc and npm's builtin one. */
	readonly execPath: string;
	/** Melian's user ID, whose runtime directory under `/run/user` holds podman's login when `XDG_RUNTIME_DIR` is unset. */
	readonly uid?: number;
}

/**
 * Every path the list names on `host`: under the home directory, where the host's variables move them, beside Node,
 * and the system's npm configuration. Each is absolute, and none need exist. A relative `MELIAN_STATE_DIR` is under
 * `checkout`, as the CLI resolves it, any other value starting `~/` is under the home directory, and any other
 * relative value is refused, since Melian cannot say what it names.
 */
export function listedPaths(
	host: SandboxHost,
	checkout?: string,
): { readonly paths: readonly string[] } | { readonly refused: string } {
	const variables: string[] = [];
	for (const [variable, under] of Object.entries(listedByVariable)) {
		const named = variable.startsWith("npm_config_")
			? Object.entries(host.env).filter(([key]) => key.toLowerCase() === variable)
			: variable === "KUBECONFIG"
				? (host.env[variable] ?? "").split(":").map((value) => [variable, value] as const)
				: [[variable, host.env[variable]] as const];
		for (const [name, value] of named) {
			if (value === undefined || value === "") continue;
			const state = name === "MELIAN_STATE_DIR";
			const given = isAbsolute(value)
				? value
				: state && checkout !== undefined
					? `${checkout}${sep}${value}`
					: value === "~" || value.startsWith("~/")
						? `${host.home}${value.slice(1)}`
						: undefined;
			if (given === undefined) return { refused: `${name} is ${value}, a relative path Melian cannot place` };
			// Melian reads MELIAN_STATE_DIR folded, so where the kernel cannot place it there is nothing more to deny.
			if (!state && value.split(sep).includes(".."))
				try {
					realpathSync.native(given);
				} catch {
					return {
						refused: `${name} is ${value}, a path through a parent directory that does not exist, which Melian cannot place`,
					};
				}
			const places = spellings(given);
			for (const place of places)
				variables.push(...(under.length === 0 ? [place] : under.map((path) => join(place, path))));
		}
	}
	const prefix = dirname(dirname(real(host.execPath)));
	return {
		paths: [
			...[host.home, ...(host.otherHomes ?? [])].flatMap((home) => listedUnderHome.map((path) => join(home, path))),
			...variables,
			...(host.uid === undefined ? [] : [join("/run", "user", String(host.uid), "containers", "auth.json")]),
			join(prefix, "etc", "npmrc"),
			join(prefix, "lib", "node_modules", "npm", "npmrc"),
			"/etc/npmrc",
			"/usr/local/etc/npmrc",
		],
	};
}

// The files npm's own loader reads its built-in, global and user configuration from on `host`, each of which can move
// the next. It reads from an empty project Melian makes, never the checkout: a checkout's .npmrc is the head's, and
// npm run in the copy reads it inside the sandbox. A loader that throws leaves Melian unable to say which files to
// deny, so no workspace opens.
async function npmFiles(
	host: SandboxHost,
	scratch: string,
): Promise<{ readonly paths: readonly string[] } | { readonly refused: string }> {
	const project = ownedFolder(workspaceFolders.npm, scratch);
	try {
		await writeFile(join(project, "package.json"), "{}\n");
		const execPath = real(host.execPath);
		const config = new NpmConfig({
			...npmDefinitions,
			npmPath: join(dirname(dirname(execPath)), "lib", "node_modules", "npm"),
			execPath,
			// A copy, since the loader writes `npm_config_*` variables into the environment it is given.
			env: { ...host.env },
			// Without it the loader walks up past the project to a workspace root that lists it, whose .npmrc would outrank
			// the user's.
			argv: [execPath, "melian", "--no-workspaces"],
			cwd: project,
			warn: false,
		});
		await config.load();
		// The loader names each layer's file once it has read it, or found it missing.
		return { paths: ["builtin", "global", "user"].map((where) => config.data.get(where)!.source!) };
	} catch {
		// The loader's message can quote a path it expanded from Melian's environment.
		return { refused: "npm's configuration loader cannot say which files npm reads on this host" };
	} finally {
		await rm(project, { recursive: true, force: true });
	}
}

// The home directory the password database names, which ssh reads whatever $HOME says. Where the lookup fails, as for a
// user ID with no entry, Melian cannot say which home to deny, so no workspace opens.
function databaseHome(): { readonly homes: readonly string[] } | { readonly refused: string } {
	try {
		return { homes: spellings(userInfo().homedir) };
	} catch (error) {
		return { refused: `Melian cannot find its home directory in the password database: ${(error as Error).message}` };
	}
}

// The home directory Node names, from $HOME or else the password database. Where neither names one, Melian cannot say
// which home to deny, so no workspace opens.
function ownHome(): { readonly homes: readonly string[] } | { readonly refused: string } {
	try {
		return { homes: spellings(homedir()) };
	} catch (error) {
		return { refused: `Melian cannot find its home directory: ${(error as Error).message}` };
	}
}

// Melian's own host. The sandbox denies every home any of Melian's own readers would read: $HOME's, and the password
// database's. A host with no home opens no workspace, so the root stands in for it.
function ownHost(
	database: { readonly homes: readonly string[] } | { readonly refused: string },
	own: { readonly homes: readonly string[] } | { readonly refused: string },
): SandboxHost {
	const [home = sep, ...others] = "homes" in own ? own.homes : [];
	return {
		home,
		otherHomes: [...new Set([...others, ...("homes" in database ? database.homes : [])])].filter(
			(other) => other !== home,
		),
		env: process.env,
		execPath: process.execPath,
		uid: process.getuid?.(),
	};
}

// Every path that names `path`: where the kernel opens it, following each link before a parent segment, and where a
// reader that folds the segment as text opens it, as Melian's own readers and npm do. The two differ through a link.
function spellings(path: string): readonly string[] {
	return [...new Set([real(path), resolve(path)])];
}

function real(path: string): string {
	try {
		return realpathSync.native(path);
	} catch {
		return resolve(path);
	}
}

// Whether `path` is `other` or under it, compared in any letter case, as a filesystem that folds case would.
function within(path: string, other: string): boolean {
	const a = path.toLowerCase();
	const b = other.toLowerCase();
	return a === b || a.startsWith(b.endsWith(sep) ? b : `${b}${sep}`);
}

/**
 * The opened directories, resolved, or why they are refused. A directory is refused when it does not exist, when it is
 * at or under a listed path or holds one, when its resolved path passes through a listed name, and when a walk of it,
 * following no link, finds an entry with a listed name or a hard link to a file under a listed path, since that reads
 * the listed file's bytes under another name. Each walk reads at most `limit` entries, and refuses past it.
 */
export async function openedDirectories(
	read: readonly string[],
	host: SandboxHost,
	listed: readonly string[],
	limit: number = sandboxWorkspaceSettings.walk,
): Promise<{ readonly opened: readonly string[] } | { readonly refused: string }> {
	// A listed path that does not exist yet cannot be opened by name; one made later is denied where the sandbox can
	// deny it, as the decision says.
	// /proc holds Melian's own process, which /proc/self and /dev/fd resolve to, with its environment and open files.
	const paths = [
		...listed
			.filter((path) => {
				try {
					return lstatSync(path, { throwIfNoEntry: false }) !== undefined;
				} catch {
					return true;
				}
			})
			.flatMap(spellings),
		"/proc",
	];
	const opened: string[] = [];
	for (const written of read) {
		const path = written.startsWith("~/") ? `${host.home}${written.slice(1)}` : written;
		let resolved: string;
		try {
			resolved = realpathSync.native(path);
		} catch {
			return { refused: `the workspace reads ${written}, which does not exist` };
		}
		const hit = paths.find((each) => within(resolved, each) || within(each, resolved));
		if (hit !== undefined)
			return {
				refused: `the workspace reads ${written}, and ${hit}, which no workspace may read, is at or under it`,
			};
		const parts = resolved.split(sep);
		const named = parts.findIndex(listedName);
		if (named !== -1)
			return {
				refused: `the workspace reads ${written}, under ${parts.slice(0, named + 1).join(sep)}, a name no workspace may read`,
			};
		opened.push(resolved);
	}
	// Files with a second link, by device and inode; only those can share their bytes with a listed file.
	const linked = new Map<string, string>();
	const found = await walk(opened, limit, async (path, entry) => {
		if (listedName(entry.name)) return `the workspace reads ${path}, a name no workspace may read`;
		if (!entry.isFile()) return undefined;
		const stat = await lstat(path);
		if (stat.nlink > 1) linked.set(`${stat.dev}:${stat.ino}`, path);
		return undefined;
	});
	if (found !== undefined)
		return { refused: found.refused ?? `the workspace's directories hold more than ${limit} entries` };
	if (linked.size === 0) return { opened };
	const all = [...new Set(listed.map(real))];
	// A root under another, by exact path, is walked with it, so its entries count once.
	const roots = all.filter((root) => !all.some((other) => root.startsWith(`${other}${sep}`)));
	const files: string[] = [];
	const directories: string[] = [];
	for (const root of roots) {
		let stat: Awaited<ReturnType<typeof lstat>>;
		try {
			stat = await lstat(root);
		} catch (error) {
			// Only a path that cannot exist is absent; any other failure leaves its files unchecked.
			const code = (error as NodeJS.ErrnoException).code;
			if (code === "ENOENT" || code === "ENOTDIR") continue;
			return { refused: `Melian cannot look up ${root}: ${(error as Error).message}` };
		}
		if (stat.isDirectory()) directories.push(root);
		else if (stat.isFile()) files.push(root);
	}
	const match = async (path: string, stat: { dev: number; ino: number }) => {
		const link = linked.get(`${stat.dev}:${stat.ino}`);
		return link === undefined
			? undefined
			: `the workspace reads ${link}, a hard link to ${path}, which no workspace may read`;
	};
	for (const file of files) {
		const refused = await match(file, await lstat(file));
		if (refused !== undefined) return { refused };
	}
	const secret = await walk(directories, limit, async (path, entry) =>
		entry.isFile() ? match(path, await lstat(path)) : undefined,
	);
	if (secret === undefined) return { opened };
	return {
		refused:
			secret.refused ??
			`the paths no workspace may read hold more than ${limit} entries, so Melian cannot tell whether a file the workspace reads is a hard link to one of them`,
	};
}

// Walks `roots`, following no link, and stops at the first refusal `visit` returns, at a directory it cannot list, or
// past `limit` entries, which it reports without a refusal.
async function walk(
	roots: readonly string[],
	limit: number,
	visit: (path: string, entry: Dirent) => Promise<string | undefined>,
): Promise<{ readonly refused: string | undefined } | undefined> {
	let entries = 0;
	const stack = [...roots];
	for (let directory = stack.pop(); directory !== undefined; directory = stack.pop()) {
		let listing: Awaited<ReturnType<typeof opendir>>;
		try {
			listing = await opendir(directory);
		} catch (error) {
			return { refused: `Melian cannot list ${directory}: ${(error as Error).message}` };
		}
		for await (const entry of listing) {
			entries += 1;
			if (entries > limit) return { refused: undefined };
			const path = join(directory, entry.name);
			// opendir decodes a name as UTF-8, so a name that is not reads as U+FFFD and can spell a decoy beside it.
			if (entry.name.includes("\u{FFFD}"))
				return { refused: `the name of ${path} holds U+FFFD, or bytes Melian cannot read as UTF-8` };
			const refused = await visit(path, entry);
			if (refused !== undefined) return { refused };
			if (entry.isDirectory()) stack.push(path);
		}
	}
	return undefined;
}

/** A started sandbox, as much of a child process as the adapter reads. */
export interface SandboxProcess {
	readonly stdio: readonly (Readable | null | undefined | object)[] | undefined;
	readonly exitCode: number | null;
	readonly signalCode: NodeJS.Signals | null;
	kill(signal: NodeJS.Signals): boolean;
	once(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
	once(event: "error", listener: (error: Error) => void): unknown;
}

// A test's stand-in for the host and Melian's user ID. The package's entry does not export it, so no caller there can
// swap in homes the sandbox would deny in place of Melian's own.
export const hostSeam: unique symbol = Symbol("the host and user ID a test stands in");

export interface SandboxAdapterOptions {
	readonly platform?: string;
	readonly sandbox?: HostPassSandbox;
	readonly [hostSeam]?: { readonly host?: SandboxHost; readonly uid?: number };
	/** The base policy's `workspace.hosts`, which prepare's commands alone reach. */
	readonly hosts?: readonly string[];
	/** Paths beside the list that no workspace may read, such as the checkout and its git directory. */
	readonly listed: readonly string[];
	/** The checkout a relative `MELIAN_STATE_DIR` is under, as the CLI resolves it. */
	readonly checkout?: string;
	/** Starts the wrapped argv with the given environment; fd 3 is a pipe the wrap's prefix writes when it starts. */
	readonly spawn?: (argv: readonly string[], env: Record<string, string>) => SandboxProcess;
	readonly walk?: number;
	readonly grace?: number;
	readonly scratch?: string;
}

function spawned(argv: readonly string[], env: Record<string, string>): SandboxProcess {
	return spawn(argv[0]!, argv.slice(1), { env, stdio: ["ignore", "pipe", "pipe", "pipe"] });
}

const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

/**
 * sandbox-runtime as a workspace adapter, for Linux. Each command runs under bubblewrap, in user, IPC, process and
 * network namespaces of its own, with the host's system paths read-only, the home directory and the list no policy
 * opens denied, the directories the base policy opens readable, and the workspace copy and a scratch of its own
 * writable. It starts with `PATH` and `LANG` alone of Melian's environment. Ending a command kills the sandbox Melian
 * started, whose process namespace ends everything the command left behind.
 */
export class SandboxAdapter implements WorkspaceAdapter {
	readonly kind: string;
	readonly reach: NetworkReach;
	readonly unprepared: string | undefined;
	// bubblewrap ends its command when the Melian that started it dies.
	readonly outlives = false;
	readonly #reason: string | undefined;
	readonly #read: readonly string[];
	readonly #hosts: readonly string[];
	readonly #sandbox: HostPassSandbox;
	readonly #host: SandboxHost;
	readonly #listed: readonly string[];
	readonly #spawn: (argv: readonly string[], env: Record<string, string>) => SandboxProcess;
	readonly #walk: number;
	readonly #grace: number;
	readonly #scratch: string;
	#opened: { readonly directories: readonly string[]; readonly listed: readonly string[] } | undefined;
	// Whether a check has started that no refusal ended; the opened directories it found belong to one workspace.
	#claimed = false;

	private constructor(
		kind: string,
		reason: string | undefined,
		read: readonly string[],
		options: SandboxAdapterOptions,
		host: SandboxHost,
		listed: readonly string[],
	) {
		this.kind = kind;
		this.#reason = reason;
		this.#read = read;
		// One spelling of one list, so two that name the same hosts give a kept prepare result one key.
		this.#hosts = [...new Set(options.hosts)].sort();
		this.reach = this.#hosts.length === 0 ? "none" : `hosts ${this.#hosts.join(", ")}`;
		this.unprepared = this.#hosts.length === 0 ? noPrepareHosts : undefined;
		this.#sandbox = options.sandbox ?? new RuntimeSandbox();
		this.#host = host;
		this.#listed = [...listed, ...options.listed];
		this.#spawn = options.spawn ?? spawned;
		this.#walk = options.walk ?? sandboxWorkspaceSettings.walk;
		this.#grace = options.grace ?? sandboxWorkspaceSettings.grace;
		this.#scratch = options.scratch ?? tmpdir();
	}

	/**
	 * The adapter for a base policy that opens `read`. Its kind names sandbox-runtime's installed release and the opened
	 * directories as the policy writes them, sorted, so a kept prepare result is reused only under the same release and
	 * reads, and never for what those directories hold.
	 */
	static find(read: readonly string[], options: SandboxAdapterOptions): SandboxAdapter {
		const sorted = [...read].sort();
		const kind = `sandbox-runtime ${installedVersion("@anthropic-ai/sandbox-runtime", import.meta.url)}${sorted.length === 0 ? "" : ` reading ${sorted.join(", ")}`}`;
		const seam = options[hostSeam];
		const database = seam?.host === undefined ? databaseHome() : { homes: [seam.host.home] };
		const own = seam?.host === undefined ? ownHome() : { homes: [seam.host.home] };
		const host = seam?.host ?? ownHost(database, own);
		const listed = listedPaths(host, options.checkout);
		const reason =
			(options.platform ?? hostPlatform()) !== "linux"
				? "the sandbox-runtime adapter runs on Linux"
				: (seam?.uid === undefined ? process.getuid?.() === 0 || process.geteuid?.() === 0 : seam.uid === 0)
					? asRoot
					: "refused" in own
						? own.refused
						: "refused" in database
							? database.refused
							: "refused" in listed
								? listed.refused
								: (options.sandbox ?? new RuntimeSandbox()).unavailable();
		return new SandboxAdapter(kind, reason, sorted, options, host, "paths" in listed ? listed.paths : []);
	}

	// Through a proxy of this machine's own, which host leads where is for that proxy and `NO_PROXY` to say, and not for
	// `reach`. Asked as prepare starts, since the host can set one at any time.
	get keeps(): boolean {
		return !namesProxy();
	}

	async unavailable(recipe: WorkspaceRecipe): Promise<string | undefined> {
		if (this.#reason !== undefined) return this.#reason;
		if (recipe.prepare.length > 0 && this.unprepared !== undefined) return this.unprepared;
		// No close reaches an adapter, so it cannot tell when its workspace is done with the directories it checked.
		if (this.#claimed) return "this Linux workspace adapter already serves a workspace, and serves one alone";
		this.#claimed = true;
		let listed: readonly string[] = [];
		let found: Awaited<ReturnType<typeof openedDirectories>>;
		try {
			const npm = await npmFiles(this.#host, this.#scratch);
			if ("paths" in npm) listed = [...new Set([...this.#listed, ...npm.paths].flatMap(spellings))];
			found = "refused" in npm ? npm : await openedDirectories(this.#read, this.#host, listed, this.#walk);
		} catch (error) {
			found = { refused: `Melian cannot check this Linux workspace: ${(error as Error).message}` };
		}
		if ("opened" in found) {
			const folders = temporaryFolders(this.#scratch);
			const holds = folders.includes(sep)
				? "the host's temporary folder is /, which holds every program a command runs"
				: found.opened
						.filter((path) => folders.some((folder) => within(folder, path)))
						.map((path) => `the workspace reads ${path}, which holds the files of every other workspace`)[0];
			if (holds !== undefined) found = { refused: holds };
		}
		if ("refused" in found) {
			this.#claimed = false;
			return found.refused;
		}
		this.#opened = { directories: found.opened, listed };
		return undefined;
	}

	async prepare(): Promise<PrepareScope> {
		if (this.unprepared !== undefined) throw new WorkspaceError("unavailable", this.unprepared);
		return new SandboxPrepare(this.reach, (request, output) => this.#launch(request, output, this.#hosts));
	}

	start(request: AdapterRequest, output: (chunk: Buffer) => void): AdapterCommand {
		if (request.reach !== "none")
			throw new WorkspaceError("unavailable", `a command after prepare has no network, not ${request.reach}`);
		return this.#launch(request, output, []);
	}

	#launch(request: AdapterRequest, output: (chunk: Buffer) => void, hosts: readonly string[]): AdapterCommand {
		const opened = this.#opened;
		if (opened === undefined)
			throw new WorkspaceError("unavailable", this.#reason ?? "the opened directories were not checked");
		if (!isAbsolute(request.directory))
			throw new WorkspaceError("invalid", `the workspace's path ${request.directory} is not absolute`);
		const scratch = ownedFolder(workspaceFolders.sandbox, this.#scratch);
		try {
			mkdirSync(join(scratch, "home"));
			mkdirSync(join(scratch, "tmp"));
			const policy: ProbePolicy = {
				// sandbox-runtime leaves out a directory it would make writable when a read denial names it, whether or not it
				// exists, and a denial of a missing path mounts nothing.
				deny: [this.#host.home, ...(this.#host.otherHomes ?? [])].flatMap(deniedRegions).concat(
					temporaryFolders(this.#scratch),
					opened.listed,
					// sandbox-runtime joins each to the home directory by its characters; the kernel may resolve `..` elsewhere.
					convenienceWrites().flatMap((path) => spellings(`${homedir()}${sep}${relative(homedir(), path)}`)),
				),
				denyGlobs: [],
				read: [...opened.directories, request.directory, scratch, seccompHelpers],
				write: [request.directory, scratch],
				// A write denial of a path that does not exist makes a mount point on the host, and nothing missing is writable.
				denyWrite: [
					sandboxWorkspaceSettings.shared,
					...[`/private${sandboxWorkspaceSettings.shared}`].filter(
						(path) => lstatSync(path, { throwIfNoEntry: false }) !== undefined,
					),
				],
			};
			// The prefix writes fd 3 once the sandbox has started, then closes it, so the command never holds it.
			const command = `export HOME=${quote(join(scratch, "home"))} TMPDIR=${quote(join(scratch, "tmp"))} && printf s >&3 && exec 3>&- && cd ${quote(request.directory)} && exec /bin/sh -c ${quote(request.command)}`;
			const env = { PATH: this.#host.env.PATH ?? "/usr/bin:/bin", LANG: this.#host.env.LANG ?? "C.UTF-8" };
			return new SandboxCommand(this.#sandbox, this.#spawn, {
				command,
				policy,
				hosts,
				env,
				scratch,
				output,
				grace: this.#grace,
			});
		} catch (error) {
			// Only the command, once built, removes its scratch.
			rmSync(scratch, { recursive: true, force: true });
			throw error;
		}
	}
}

// One prepare's hosts. Each command gets a pass of its own, which ends with it, so a close ends the commands.
class SandboxPrepare implements PrepareScope {
	readonly #reach: NetworkReach;
	readonly #launch: CommandStarter["start"];
	readonly #started: AdapterCommand[] = [];
	#open = true;

	constructor(reach: NetworkReach, launch: CommandStarter["start"]) {
		this.#reach = reach;
		this.#launch = launch;
	}

	start(request: AdapterRequest, output: (chunk: Buffer) => void): AdapterCommand {
		if (!this.#open)
			throw new WorkspaceError("unavailable", "this prepare has ended, so no command reaches its hosts");
		if (request.reach !== this.#reach)
			throw new WorkspaceError("unavailable", `prepare here reaches ${this.#reach}, not ${request.reach}`);
		const command = this.#launch(request, output);
		this.#started.push(command);
		return command;
	}

	async close(): Promise<void> {
		this.#open = false;
		await Promise.all(this.#started.map((command) => command.end()));
	}
}

// One command's sandbox. It ends when its root process exits, never when its output pipes close.
class SandboxCommand implements AdapterCommand {
	readonly #sandbox: HostPassSandbox;
	readonly #scratch: string;
	readonly #grace: number;
	readonly #child: Promise<SandboxProcess>;
	readonly #exit: Promise<AdapterExit>;
	readonly #exited: Promise<void>;
	#ending: Promise<void> | undefined;
	#spawned: SandboxProcess | undefined;
	#released: Promise<void> | undefined;
	#ended = false;
	#session = false;
	#pass: HostPass | undefined;
	#wrapped = false;
	#abort: (error: Error) => void = () => {};

	constructor(
		sandbox: HostPassSandbox,
		start: (argv: readonly string[], env: Record<string, string>) => SandboxProcess,
		options: {
			command: string;
			policy: ProbePolicy;
			hosts: readonly string[];
			env: Record<string, string>;
			scratch: string;
			output: (chunk: Buffer) => void;
			grace: number;
		},
	) {
		this.#sandbox = sandbox;
		this.#scratch = options.scratch;
		this.#grace = options.grace;
		const setup = (async () => {
			await sandbox.open();
			this.#session = true;
			// sandbox-runtime finds the home directory again as it wraps, so it is asked again here, of the rules it is given.
			const writes = convenienceWrites(readRules(options.policy));
			if (writes.length > 0)
				throw new WorkspaceError("unavailable", `sandbox-runtime would make ${writes.join(" and ")} writable`);
			if (options.hosts.length > 0) this.#pass = sandbox.pass(options.hosts);
			const argv = await sandbox.wrap(options.command, options.policy, this.#pass);
			this.#wrapped = true;
			if (this.#ended) throw new Error("the command ended before its sandbox started");
			this.#spawned = start(argv, options.env);
			return this.#spawned;
		})();
		// A sandbox that never started is released here, once its setup settles, which can be after its command ended. An end
		// that comes after reports the release's failure.
		setup
			.catch(() => {
				this.#released = this.#release();
				return this.#released;
			})
			.catch(() => {});
		this.#child = Promise.race([
			setup,
			new Promise<never>((_, reject) => {
				this.#abort = reject;
			}),
		]);
		this.#exit = this.#child.then(
			(child) =>
				new Promise<AdapterExit>((resolve, reject) => {
					let started = false;
					// Output can be read before the marker though written after it, so it waits for the marker; past the
					// largest output limit a workspace takes, the workspace cuts the output anyway.
					let early: Buffer[] = [];
					child.once("error", (error) =>
						reject(new WorkspaceError("unavailable", `the sandbox did not start: ${error.message}`)),
					);
					// At the file limit Node's spawn makes no pipes and reports the error on the next tick, which settles this.
					if (child.stdio === undefined) return;
					const [, stdout, stderr, marker] = child.stdio as Readable[];
					marker.once("data", () => {
						started = true;
						for (const chunk of early) options.output(chunk);
						early = [];
					});
					for (const stream of [stdout, stderr])
						stream.on("data", (chunk: Buffer) => {
							if (started) return options.output(chunk);
							if (early.reduce((sum, each) => sum + each.length, 0) <= workspaceLimits.output.max)
								early.push(chunk);
						});
					child.once("exit", (code, signal) => {
						// The marker's byte, and output written before the exit, can arrive after it; every pipe closes once the
						// sandbox is gone.
						const settle = () => {
							for (const stream of [stdout, stderr, marker]) stream.destroy();
							if (started) return resolve({ exitCode: code, signal });
							const text = Buffer.concat(early)
								.subarray(0, sandboxWorkspaceSettings.launchText)
								.toString("utf8")
								.trim();
							reject(
								new WorkspaceError("unavailable", `the command never started${text === "" ? "" : `: ${text}`}`),
							);
						};
						const timer = setTimeout(settle, this.#grace);
						timer.unref();
						void Promise.all([stdout, stderr, marker].map((stream) => finished(stream).catch(() => {}))).then(
							() => {
								clearTimeout(timer);
								settle();
							},
						);
					});
				}),
			(error: unknown) => {
				throw new WorkspaceError("unavailable", `the sandbox did not start: ${(error as Error).message}`, {
					cause: error,
				});
			},
		);
		this.#exited = this.#exit.then(
			() => {},
			() => {},
		);
	}

	wait(): Promise<AdapterExit> {
		return this.#exit;
	}

	end(): Promise<void> {
		this.#ending ??= this.#end();
		return this.#ending;
	}

	// Kills the sandbox Melian started, by its own pid. bubblewrap kills the command's process namespace with it, so
	// nothing the command started survives; Melian kills again until the sandbox exits.
	// A command whose sandbox has not started yet ends without waiting for it, since its setup may never settle.
	async #end(): Promise<void> {
		// First, so a command that outlives every kill opens no new connection. One it holds stays open: sandbox-runtime asks
		// for a pass only as a connection opens, and has no way to end one command's.
		this.#pass?.end();
		const child = this.#spawned;
		if (child === undefined) {
			this.#ended = true;
			this.#abort(new Error("the command ended before its sandbox started"));
		} else {
			// Only an exit counts: Node emits "error" on a kill that failed, and the sandbox goes on running. A spawn that
			// failed sets the exit code.
			const exit = new Promise<true>((resolve) => child.once("exit", () => resolve(true)));
			let exited = child.exitCode !== null || child.signalCode !== null;
			for (let attempt = 0; !exited && attempt < sandboxWorkspaceSettings.kills; attempt++) {
				try {
					child.kill("SIGKILL");
				} catch {
					// Node throws a failed kill's error when nothing listens for it; the sandbox goes on running.
				}
				exited = await Promise.race([
					exit,
					new Promise<false>((resolve) => setTimeout(() => resolve(false), this.#grace).unref()),
				]);
			}
			// A sandbox that may still run keeps its mount points, its session and its scratch.
			if (!exited) throw new Error(`the sandbox did not exit after ${sandboxWorkspaceSettings.kills} kills`);
		}
		let cleanup: Awaited<ReturnType<WorkspaceTree["remove"]>>;
		try {
			if (child !== undefined) {
				await this.#exited;
				await this.#release();
			} else await this.#released;
		} finally {
			// The command can leave its scratch unsearchable or deeper than a path can name, as it can a workspace copy.
			cleanup = await WorkspaceTree.at(this.#scratch).remove();
		}
		if (!cleanup.removed) throw new Error(`Melian could not remove ${cleanup.leftover}: ${cleanup.reason}`);
	}

	// Releases what the setup took, each whatever the one before did: the hosts, which a setup that settled after its
	// command ended can have taken since, the wrap's mount points, then the session. sandbox-runtime says a wrap that
	// threw owes no cleanup.
	async #release(): Promise<void> {
		try {
			this.#pass?.end();
			if (this.#wrapped) this.#sandbox.cleanup();
		} finally {
			if (this.#session) await this.#sandbox.close();
		}
	}
}
