import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import type * as nodeFs from "node:fs";
import {
	chmodSync,
	existsSync,
	linkSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	watch,
	writeFileSync,
} from "node:fs";
import type * as nodeFsPromises from "node:fs/promises";
import { lstat } from "node:fs/promises";
import type * as nodeOs from "node:os";
import { homedir, tmpdir, userInfo } from "node:os";
import { basename, dirname, isAbsolute, join, sep } from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import NpmConfig from "@npmcli/config";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { rejection } from "../../core/test/fixtures/repo.ts";
import * as entry from "../src/index.ts";
import { installedVersion } from "../src/installed-version.ts";
import type { HostPass, HostPassSandbox, ProbePolicy } from "../src/probe.ts";
import {
	asRoot,
	deniedRegions,
	genericNames,
	hostSeam,
	listedPaths,
	noPrepareHosts,
	openedDirectories,
	SandboxAdapter,
	type SandboxHost,
	type SandboxProcess,
	sandboxWorkspaceSettings,
} from "../src/sandbox-workspace.ts";
import { type AdapterRequest, WorkspaceError, type WorkspaceRecipe } from "../src/workspace.ts";
import { WorkspaceTree } from "../src/workspace-files.ts";

vi.mock("node:fs", async (importOriginal) => {
	const fs = await importOriginal<typeof nodeFs>();
	return {
		...fs,
		existsSync: vi.fn(fs.existsSync),
		lstatSync: vi.fn(fs.lstatSync),
		mkdirSync: vi.fn(fs.mkdirSync),
		readFileSync: vi.fn(fs.readFileSync),
	};
});

vi.mock("node:fs/promises", async (importOriginal) => {
	const fs = await importOriginal<typeof nodeFsPromises>();
	return { ...fs, lstat: vi.fn(fs.lstat) };
});

vi.mock("node:os", async (importOriginal) => {
	const os = await importOriginal<typeof nodeOs>();
	return { ...os, homedir: vi.fn(os.homedir), userInfo: vi.fn(os.userInfo) };
});

const version = installedVersion("@anthropic-ai/sandbox-runtime", import.meta.url);
const seccompHelpers = join(
	realpathSync(dirname(dirname(fileURLToPath(import.meta.resolve("@anthropic-ai/sandbox-runtime"))))),
	"vendor",
	"seccomp",
);
const recipe: WorkspaceRecipe = { image: `example.invalid/none@sha256:${"0".repeat(64)}`, prepare: [] };

class FakeSandbox implements HostPassSandbox {
	readonly platform = "linux";
	readonly kind = "fake";
	readonly calls: string[] = [];
	readonly policies: ProbePolicy[] = [];
	readonly commands: string[] = [];
	readonly passes: (readonly string[])[] = [];
	reason: string | undefined;
	failOpen = false;
	failWrap = false;
	failCleanup = false;
	failClose = false;
	// Holds `open` or `wrap` until it settles.
	openGate: Promise<void> | undefined;
	wrapGate: Promise<void> | undefined;
	// Runs inside each wrap, as a host process acting while the sandbox starts would, and can name the wrap's argv.
	onWrap: ((policy: ProbePolicy) => readonly string[] | undefined) | undefined;
	unavailable(): string | undefined {
		return this.reason;
	}
	async open(): Promise<void> {
		this.calls.push("open");
		await this.openGate;
		if (this.failOpen) throw new Error("open failed");
	}
	pass(hosts: readonly string[]): HostPass {
		const id = `pass-${this.passes.length + 1}`;
		this.passes.push(hosts);
		this.calls.push(id);
		return { id, end: () => void this.calls.push(`end ${id}`) };
	}
	async wrap(command: string, policy: ProbePolicy, pass?: HostPass): Promise<readonly string[]> {
		this.calls.push(pass === undefined ? "wrap" : `wrap ${pass.id}`);
		await this.wrapGate;
		if (this.failWrap) throw new Error("wrap failed");
		this.commands.push(command);
		this.policies.push(policy);
		return this.onWrap?.(policy) ?? ["/sandbox", command];
	}
	cleanup(): void {
		this.calls.push("cleanup");
		if (this.failCleanup) throw new Error("cleanup failed");
	}
	async close(): Promise<void> {
		this.calls.push("close");
		if (this.failClose) throw new Error("close failed");
	}
}

class FakeProcess extends EventEmitter implements SandboxProcess {
	readonly stdio = [null, new PassThrough(), new PassThrough(), new PassThrough()] as const;
	exitCode: number | null = null;
	signalCode: NodeJS.Signals | null = null;
	readonly kills: NodeJS.Signals[] = [];
	// Whether a kill ends it.
	dies = true;
	kill(signal: NodeJS.Signals): boolean {
		this.kills.push(signal);
		if (this.dies) this.exit(null, signal);
		return true;
	}
	exit(code: number | null, signal: NodeJS.Signals | null = null): void {
		this.exitCode = code;
		this.signalCode = signal;
		this.emit("exit", code, signal);
		for (const stream of this.stdio.slice(1)) stream?.end();
	}
	get out() {
		return this.stdio[1];
	}
	get err() {
		return this.stdio[2];
	}
	get marker() {
		return this.stdio[3];
	}
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

let root: string;
let host: SandboxHost;

beforeEach(() => {
	root = realpathSync(mkdtempSync(join(tmpdir(), "melian-sandbox-unit-")));
	host = { home: join(root, "home"), env: { PATH: "/p", LANG: "L" }, execPath: process.execPath };
	mkdirSync(join(root, "home", "tools"), { recursive: true });
	mkdirSync(join(root, "scratch"));
	// sandbox-runtime finds the home directory itself, and so does the adapter for what it makes writable there.
	vi.stubEnv("HOME", host.home);
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	rmSync(root, { recursive: true, force: true });
});

function adapter(
	read: readonly string[] = ["~/tools"],
	more: {
		sandbox?: FakeSandbox;
		process?: FakeProcess;
		grace?: number;
		checkout?: string;
		hosts?: readonly string[];
		// A process for each spawn, where a test starts more than one command.
		next?: () => FakeProcess;
	} = {},
) {
	const sandbox = more.sandbox ?? new FakeSandbox();
	const child = more.process ?? new FakeProcess();
	const spawns: { argv: readonly string[]; env: Record<string, string> }[] = [];
	const found = SandboxAdapter.find(read, {
		platform: "linux",
		[hostSeam]: { host, uid: 1 },
		sandbox,
		listed: [join(root, "checkout")],
		...(more.hosts === undefined ? {} : { hosts: more.hosts }),
		...(more.checkout === undefined ? {} : { checkout: more.checkout }),
		spawn: (argv, env) => {
			spawns.push({ argv, env });
			return more.next?.() ?? child;
		},
		grace: more.grace ?? 50,
		scratch: join(root, "scratch"),
	});
	return { found, sandbox, child, spawns };
}

const request = (more: Partial<AdapterRequest> = {}): AdapterRequest => ({
	directory: join(root, "copy"),
	command: "echo 'hi'",
	image: recipe.image,
	reach: "none",
	...more,
});

function pathsOf(host: SandboxHost, checkout?: string): readonly string[] {
	const found = listedPaths(host, checkout);
	if ("refused" in found) throw new Error(found.refused);
	return found.paths;
}

describe("SandboxAdapter.find", () => {
	// bubblewrap ends its command with Melian, as the real suite's kill shows, so any later open removes its folders.
	it("says no command outlives Melian", () => {
		expect(SandboxAdapter.find([], { listed: [] }).outlives).toBe(false);
	});

	it("takes a host and a user ID only through a seam the package's entry does not export", () => {
		expect(Object.values(entry)).not.toContain(hostSeam);
		// @ts-expect-error The package's entry names no host, so a caller there cannot build one to hand in.
		const named: entry.SandboxHost | undefined = undefined;
		// @ts-expect-error A caller cannot hand the adapter a host or a user ID as a plain option.
		const handed = () => SandboxAdapter.find([], { host, uid: 1, listed: [] });
		expect([named, typeof handed]).toEqual([undefined, "function"]);
	});

	it("names sandbox-runtime's release and the opened directories as written, sorted", () => {
		expect(adapter(["~/b", "/a", "~/a"]).found.kind).toBe(`sandbox-runtime ${version} reading /a, ~/a, ~/b`);
		expect(adapter([]).found.kind).toBe(`sandbox-runtime ${version}`);
	});

	it("opens nothing off Linux, or where the sandbox cannot run, and says why", async () => {
		const sandbox = new FakeSandbox();
		const off = SandboxAdapter.find([], { platform: "darwin", sandbox, [hostSeam]: { host }, listed: [] });
		expect(await off.unavailable(recipe)).toBe("the sandbox-runtime adapter runs on Linux");
		sandbox.reason = "no bubblewrap";
		expect(await adapter([], { sandbox }).found.unavailable(recipe)).toBe("no bubblewrap");
		expect(() => adapter([], { sandbox }).found.start(request(), () => {})).toThrow("no bubblewrap");
	});

	it("opens nothing when Melian runs as root, and says why", async () => {
		const sandbox = new FakeSandbox();
		const options = { platform: "linux", sandbox, [hostSeam]: { host }, listed: [] };
		vi.spyOn(process, "getuid").mockReturnValue(0);
		expect(await SandboxAdapter.find([], options).unavailable(recipe)).toBe(asRoot);
		expect(() => SandboxAdapter.find([], options).start(request(), () => {})).toThrow(asRoot);
		expect(
			await SandboxAdapter.find([], { ...options, [hostSeam]: { host, uid: 1 } }).unavailable(recipe),
		).toBeUndefined();
		vi.spyOn(process, "getuid").mockReturnValue(1);
		vi.spyOn(process, "geteuid").mockReturnValue(1);
		expect(await SandboxAdapter.find([], { ...options, [hostSeam]: { host, uid: 0 } }).unavailable(recipe)).toBe(
			asRoot,
		);
		expect(await SandboxAdapter.find([], options).unavailable(recipe)).toBeUndefined();
	});

	it("reads Melian's own host and user ID when no seam stands in for them", async () => {
		vi.spyOn(process, "getuid").mockReturnValue(0);
		const found = SandboxAdapter.find([], { platform: "linux", sandbox: new FakeSandbox(), listed: [] });
		expect(await found.unavailable(recipe)).toBe(asRoot);
	});

	it("opens nothing when either Melian's real or its effective user ID is root", async () => {
		const options = { platform: "linux", sandbox: new FakeSandbox(), [hostSeam]: { host }, listed: [] };
		const real = vi.spyOn(process, "getuid").mockReturnValue(1);
		const effective = vi.spyOn(process, "geteuid").mockReturnValue(0);
		expect(await SandboxAdapter.find([], options).unavailable(recipe)).toBe(asRoot);
		real.mockReturnValue(0);
		effective.mockReturnValue(1);
		expect(await SandboxAdapter.find([], options).unavailable(recipe)).toBe(asRoot);
		real.mockReturnValue(1);
		expect(await SandboxAdapter.find([], options).unavailable(recipe)).toBeUndefined();
	});

	// Opens a workspace reading `read` with no host given, the password database naming `database` and $HOME naming
	// `environment`, and gives the denials of its first command.
	async function deniedWith(database: string, environment: string, read: readonly string[] = []) {
		vi.mocked(userInfo).mockReturnValueOnce({ ...userInfo(), homedir: database });
		const ownHome = process.env.HOME;
		process.env.HOME = environment;
		try {
			const sandbox = new FakeSandbox();
			const found = SandboxAdapter.find(read, {
				platform: "linux",
				[hostSeam]: { uid: 1 },
				sandbox,
				spawn: () => new FakeProcess(),
				scratch: root,
				listed: [],
			});
			expect(await found.unavailable(recipe)).toBeUndefined();
			found.start(request(), () => {});
			await tick();
			return sandbox.policies[0]!;
		} finally {
			process.env.HOME = ownHome;
		}
	}

	it("denies the home directory $HOME names both folded and through the link before its parent segment", {
		tags: ["needs-host-files"],
	}, async () => {
		mkdirSync(join(root, "vault", "inner"), { recursive: true });
		mkdirSync(join(root, "vault", "home"));
		mkdirSync(join(root, "home", "home"));
		symlinkSync(join(root, "vault", "inner"), join(root, "home", "link"));
		const database = realpathSync(mkdtempSync(join(root, "database-")));
		const policy = await deniedWith(database, `${root}/home/link/../home`);
		expect(policy.deny).toEqual(expect.arrayContaining([join(root, "vault", "home"), join(root, "home", "home")]));
	});

	it("denies the home directory the password database names both folded and through the link before its parent segment", {
		tags: ["needs-host-files"],
	}, async () => {
		mkdirSync(join(root, "vault", "inner"), { recursive: true });
		mkdirSync(join(root, "vault", "home"));
		mkdirSync(join(root, "db", "home"), { recursive: true });
		symlinkSync(join(root, "vault", "inner"), join(root, "db", "link"));
		const environment = realpathSync(mkdtempSync(join(root, "environment-")));
		const policy = await deniedWith(`${root}/db/link/../home`, environment);
		expect(policy.deny).toEqual(expect.arrayContaining([join(root, "vault", "home"), join(root, "db", "home")]));
	});

	it("denies the home directory $HOME names, and the list under it, where the password database names another", {
		tags: ["needs-host-files"],
	}, async () => {
		const database = realpathSync(mkdtempSync(join(root, "database-")));
		const environment = realpathSync(mkdtempSync(join(root, "environment-")));
		mkdirSync(join(environment, "tools"));
		const policy = await deniedWith(database, environment, ["~/tools"]);
		expect(policy.deny).toEqual(
			expect.arrayContaining([environment, join(environment, ".ssh"), join(environment, ".npmrc")]),
		);
		expect(policy.read).toContain(join(environment, "tools"));
	});

	it("denies the home directory the password database names, and the list under it, where $HOME names another", {
		tags: ["needs-host-files"],
	}, async () => {
		const database = realpathSync(mkdtempSync(join(root, "database-")));
		const environment = realpathSync(mkdtempSync(join(root, "environment-")));
		expect((await deniedWith(database, environment)).deny).toEqual(
			expect.arrayContaining([database, join(database, ".ssh"), join(database, ".npmrc")]),
		);
	});

	it("denies one home directory once where the password database and $HOME agree", {
		tags: ["needs-host-files"],
	}, async () => {
		const home = realpathSync(mkdtempSync(join(root, "home-")));
		// Under `npm run`, npm's own variables name one file more than once, and the denials name each once.
		expect((await deniedWith(home, home)).deny).toEqual([
			...new Set([
				home,
				realpathSync(tmpdir()),
				root,
				...pathsOf({
					home,
					env: { ...process.env, HOME: home },
					execPath: process.execPath,
					uid: process.getuid?.(),
				}),
				join(home, ".npm", "_logs"),
				join(home, ".claude", "debug"),
			]),
		]);
	});

	it("opens nothing when the password database names no home directory for Melian", async () => {
		vi.mocked(userInfo).mockImplementationOnce(() => {
			throw new Error("uv_os_get_passwd returned ENOENT");
		});
		const found = SandboxAdapter.find([], {
			platform: "linux",
			[hostSeam]: { uid: 1 },
			sandbox: new FakeSandbox(),
			listed: [],
		});
		expect(await found.unavailable(recipe)).toBe(
			"Melian cannot find its home directory in the password database: uv_os_get_passwd returned ENOENT",
		);
	});

	it("opens nothing, and says why, when Node cannot find Melian's home directory", async () => {
		vi.mocked(homedir).mockImplementationOnce(() => {
			throw new Error("uv_os_homedir returned ENOENT");
		});
		const found = SandboxAdapter.find([], {
			platform: "linux",
			[hostSeam]: { uid: 1 },
			sandbox: new FakeSandbox(),
			listed: [],
		});
		expect(await found.unavailable(recipe)).toBe(
			"Melian cannot find its home directory: uv_os_homedir returned ENOENT",
		);
	});

	it("never asks the password database or Node for a home when the caller names the host", async () => {
		vi.mocked(userInfo).mockImplementationOnce(() => {
			throw new Error("uv_os_get_passwd returned ENOENT");
		});
		vi.mocked(homedir).mockImplementationOnce(() => {
			throw new Error("uv_os_homedir returned ENOENT");
		});
		try {
			const found = SandboxAdapter.find([], {
				platform: "linux",
				[hostSeam]: { host, uid: 1 },
				sandbox: new FakeSandbox(),
				listed: [],
			});
			expect(await found.unavailable(recipe)).toBeUndefined();
			expect(userInfo).not.toHaveBeenCalled();
			expect(homedir).not.toHaveBeenCalled();
		} finally {
			vi.mocked(userInfo).mockReset();
			vi.mocked(homedir).mockReset();
		}
	});

	it("walks the opened directories to the limit it is given", async () => {
		writeFileSync(join(host.home, "tools", "a"), "a");
		writeFileSync(join(host.home, "tools", "b"), "b");
		const options = { platform: "linux", [hostSeam]: { host, uid: 1 }, sandbox: new FakeSandbox(), listed: [] };
		expect(await SandboxAdapter.find(["~/tools"], { ...options, walk: 2 }).unavailable(recipe)).toBeUndefined();
		expect(await SandboxAdapter.find(["~/tools"], { ...options, walk: 1 }).unavailable(recipe)).toBe(
			"the workspace's directories hold more than 1 entries",
		);
	});

	it("walks the opened directories to the settings' limit when it is given none", async () => {
		writeFileSync(join(host.home, "tools", "a"), "a");
		writeFileSync(join(host.home, "tools", "b"), "b");
		const settings = sandboxWorkspaceSettings as { walk: number };
		const walk = settings.walk;
		settings.walk = 1;
		try {
			const options = { platform: "linux", [hostSeam]: { host, uid: 1 }, sandbox: new FakeSandbox(), listed: [] };
			expect(await SandboxAdapter.find(["~/tools"], options).unavailable(recipe)).toBe(
				"the workspace's directories hold more than 1 entries",
			);
		} finally {
			settings.walk = walk;
		}
	});
});

describe("SandboxAdapter.unavailable", () => {
	it("opens a workspace for a recipe with no prepare commands, and none for one with any", async () => {
		expect(await adapter().found.unavailable(recipe)).toBeUndefined();
		const { found } = adapter();
		expect(await found.unavailable({ ...recipe, prepare: ["npm ci"] })).toBe(noPrepareHosts);
		expect(() => found.start(request(), () => {})).toThrow("the opened directories were not checked");
	});

	it("leaves the host's environment as it was, though npm's loader writes its variables into the one it is given", async () => {
		const env = { PATH: "/p", LANG: "L" };
		host = { ...host, env };
		expect(await adapter().found.unavailable(recipe)).toBeUndefined();
		expect(env).toEqual({ PATH: "/p", LANG: "L" });
	});

	it("starts no command before the opened directories are checked, or after they are refused", async () => {
		const { found } = adapter(["~/missing"]);
		expect(() => found.start(request(), () => {})).toThrow(WorkspaceError);
		expect(await found.unavailable(recipe)).toBe("the workspace reads ~/missing, which does not exist");
		expect(() => found.start(request(), () => {})).toThrow("the opened directories were not checked");
	});
});

describe("listedPaths", () => {
	it("lists the home directory's secrets, where variables move them, and npm's configuration beside Node", () => {
		const node = join(root, "node", "bin", "node");
		mkdirSync(dirname(node), { recursive: true });
		writeFileSync(node, "");
		const env = {
			GH_CONFIG_DIR: "/gh",
			CODEX_HOME: "/codex",
			PI_CODING_AGENT_DIR: "/pi",
			CLAUDE_CONFIG_DIR: "/claude",
			MELIAN_STATE_DIR: "/state",
			NPM_CONFIG_USERCONFIG: "/u1",
			npm_config_userconfig: "/u2",
			NPM_CONFIG_GLOBALCONFIG: "/g1",
			npm_config_globalconfig: "/g2",
			XDG_CONFIG_HOME: "/xdg",
			GNUPGHOME: "/gnupg",
			AWS_SHARED_CREDENTIALS_FILE: "/aws/credentials",
			AWS_CONFIG_FILE: "/aws/config",
			HISTFILE: "/history",
			XDG_DATA_HOME: "/data",
			NPM_CONFIG_PREFIX: "/p1",
			npm_config_prefix: "/p2",
			DOCKER_CONFIG: "/docker",
			KUBECONFIG: "/kube/a:/kube/b",
			CARGO_HOME: "/cargo",
			GRADLE_USER_HOME: "/gradle",
			CLOUDSDK_CONFIG: "/gcloud",
			AZURE_CONFIG_DIR: "/azure",
			HELM_CONFIG_HOME: "/helm",
			GLAB_CONFIG_DIR: "/glab",
			COMPOSER_HOME: "/composer",
			NETRC: "/netrc",
			PGPASSFILE: "/pgpass",
			REGISTRY_AUTH_FILE: "/containers-auth.json",
			TF_CLI_CONFIG_FILE: "/terraformrc",
			BUNDLE_USER_CONFIG: "/bundle-config",
			GIT_CONFIG_GLOBAL: "/gitconfig",
			PIP_CONFIG_FILE: "/pip.conf",
			MYSQL_HOME: "/mysql",
			XDG_RUNTIME_DIR: "/runtime",
			PASSWORD_STORE_DIR: "/pass",
			POETRY_CONFIG_DIR: "/poetry",
			GOENV: "/goenv",
			BUNDLE_USER_HOME: "/bundle",
			HUB_CONFIG: "/hub",
			NODE_REPL_HISTORY: "/node-history",
			PYTHON_HISTORY: "/python-history",
			GOOGLE_APPLICATION_CREDENTIALS: "/adc.json",
			AWS_WEB_IDENTITY_TOKEN_FILE: "/aws-token",
			AZURE_FEDERATED_TOKEN_FILE: "/azure-token",
		};
		const h = "/h";
		expect(pathsOf({ home: h, env, execPath: node, uid: 7 })).toEqual([
			...[".ssh", ".aws", ".gnupg", ".codex", ".claude", ".pi", ".npmrc", ".netrc"].map((name) => `/h/${name}`),
			...[".bash_history", ".zsh_history", ".history", ".node_repl_history", ".python_history"].map(
				(name) => `/h/${name}`,
			),
			"/h/.config/gh",
			"/h/.config/melian",
			"/h/.local/share/keyrings",
			"/h/.local/share/fish",
			...[
				".azure",
				".config/gcloud",
				".config/doctl",
				".terraform.d/credentials.tfrc.json",
				".vault-token",
				".cargo/credentials.toml",
				".cargo/credentials",
				".m2/settings.xml",
				".m2/settings-security.xml",
				".gradle/gradle.properties",
				".pypirc",
				".config/pip/pip.conf",
				".pip/pip.conf",
				".config/pypoetry/auth.toml",
				".gem/credentials",
				".local/share/gem/credentials",
				".bundle/config",
				".composer/auth.json",
				".config/composer/auth.json",
				".nuget/NuGet/NuGet.Config",
				".config/NuGet/NuGet.Config",
				".yarnrc",
				".yarnrc.yml",
				".config/go/env",
				".git-credentials",
				".config/git/credentials",
				".config/glab-cli",
				".config/hub",
				".docker",
				".config/containers/auth.json",
				".kube",
				".config/helm",
				".pgpass",
				".my.cnf",
				".password-store",
				".claude.json",
				".terraformrc",
				".s3cfg",
				".boto",
			].map((name) => `/h/${name}`),
			"/gh",
			"/codex",
			"/pi",
			"/claude",
			"/state",
			"/u1",
			"/u2",
			"/g1",
			"/g2",
			...[
				"gh",
				"melian",
				"gcloud",
				"doctl",
				"pip/pip.conf",
				"pypoetry/auth.toml",
				"composer/auth.json",
				"NuGet/NuGet.Config",
				"go/env",
				"git/credentials",
				"glab-cli",
				"hub",
				"containers/auth.json",
				"helm",
			].map((name) => `/xdg/${name}`),
			"/gnupg",
			"/aws/credentials",
			"/aws/config",
			"/history",
			"/data/keyrings",
			"/data/fish",
			"/data/gem/credentials",
			"/p1/etc/npmrc",
			"/p2/etc/npmrc",
			"/docker",
			"/kube/a",
			"/kube/b",
			"/cargo/credentials.toml",
			"/cargo/credentials",
			"/gradle/gradle.properties",
			"/gcloud",
			"/azure",
			"/helm",
			"/glab",
			"/composer/auth.json",
			"/netrc",
			"/pgpass",
			"/containers-auth.json",
			"/terraformrc",
			"/bundle-config",
			"/gitconfig",
			"/pip.conf",
			"/mysql/my.cnf",
			"/runtime/containers/auth.json",
			"/pass",
			"/poetry/auth.toml",
			"/goenv",
			"/bundle/config",
			"/hub",
			"/node-history",
			"/python-history",
			"/adc.json",
			"/aws-token",
			"/azure-token",
			"/run/user/7/containers/auth.json",
			join(root, "node", "etc", "npmrc"),
			join(root, "node", "lib", "node_modules", "npm", "npmrc"),
			"/etc/npmrc",
			"/usr/local/etc/npmrc",
		]);
	});

	it("reads npm's configuration variables in any letter case, as npm does", () => {
		const env = { Npm_Config_Userconfig: "/u3", NPM_config_globalconfig: "/g3", Npm_Config_Prefix: "/p3" };
		const paths = pathsOf({ home: "/h", env, execPath: "/n/bin/node" });
		expect(paths.filter((path) => /^\/[ugp]3/.test(path))).toEqual(["/u3", "/g3", "/p3/etc/npmrc"]);
	});

	it("splits KUBECONFIG's list on a colon, and lists any other variable's path holding one whole", () => {
		const paths = pathsOf({ home: "/h", env: { KUBECONFIG: "/k:/l", GNUPGHOME: "/g:h" }, execPath: "/n/bin/node" });
		expect(paths).toEqual(expect.arrayContaining(["/k", "/l", "/g:h"]));
		expect(paths).not.toContain("/k:/l");
		expect(paths).not.toContain("/g");
	});

	it("lists no runtime login under /run/user for a host that names no user ID", () => {
		expect(
			pathsOf({ home: "/h", env: {}, execPath: "/n/bin/node" }).filter((path) => path.startsWith("/run")),
		).toEqual([]);
	});

	it("ignores an empty variable", () => {
		const bare = pathsOf({ home: "/h", env: {}, execPath: "/n/bin/node" });
		expect(pathsOf({ home: "/h", env: { CODEX_HOME: "", XDG_CONFIG_HOME: "" }, execPath: "/n/bin/node" })).toEqual(
			bare,
		);
		expect(bare.filter((path) => !isAbsolute(path))).toEqual([]);
		expect(bare.slice(-4)).toEqual([
			"/n/etc/npmrc",
			"/n/lib/node_modules/npm/npmrc",
			"/etc/npmrc",
			"/usr/local/etc/npmrc",
		]);
	});

	it("places a value starting ~ under the home directory, and a relative MELIAN_STATE_DIR under the checkout", () => {
		const fixed = pathsOf({ home: "/h", env: {}, execPath: "/n/bin/node" });
		const at = (env: Record<string, string>, checkout?: string) =>
			pathsOf({ home: "/h", env, execPath: "/n/bin/node" }, checkout).filter((path) => !fixed.includes(path));
		expect(at({ CODEX_HOME: "~/codex", GNUPGHOME: "~", XDG_DATA_HOME: "~/data" })).toEqual([
			"/h/codex",
			"/h",
			"/h/data/keyrings",
			"/h/data/fish",
			"/h/data/gem/credentials",
		]);
		expect(at({ MELIAN_STATE_DIR: "../state" }, "/c/checkout")).toEqual(["/c/state"]);
		expect(at({ MELIAN_STATE_DIR: "~/state" }, "/c/checkout")).toEqual(["/c/checkout/~/state"]);
		expect(at({ MELIAN_STATE_DIR: "~/state" })).toEqual(["/h/state"]);
	});

	it("lists a parent segment both as written and resolved through the link before it", () => {
		mkdirSync(join(root, "vault", "inner"), { recursive: true });
		mkdirSync(join(root, "vault", "gnupg"));
		symlinkSync(join(root, "vault", "inner"), join(host.home, "link"));
		for (const value of [`${host.home}/link/../gnupg`, "~/link/../gnupg"]) {
			const paths = pathsOf({ ...host, env: { GNUPGHOME: value } });
			expect(paths).toContain(join(root, "vault", "gnupg"));
			expect(paths).toContain(join(host.home, "gnupg"));
		}
	});

	it("lists a variable's path through a link both as written and where the link leads", () => {
		mkdirSync(join(root, "vault", "gnupg"), { recursive: true });
		symlinkSync(join(root, "vault", "gnupg"), join(host.home, "keys"));
		expect(pathsOf({ ...host, env: { GNUPGHOME: `${host.home}/keys` } })).toEqual(
			expect.arrayContaining([join(host.home, "keys"), join(root, "vault", "gnupg")]),
		);
	});

	it("lists MELIAN_STATE_DIR where Melian folds it, and where the kernel resolves it when that exists", () => {
		mkdirSync(join(root, "vault", "inner"), { recursive: true });
		mkdirSync(join(host.home, "state"));
		symlinkSync(join(root, "vault", "inner"), join(host.home, "link"));
		const env = { MELIAN_STATE_DIR: `${host.home}/link/../state` };
		expect(pathsOf({ ...host, env })).toContain(join(host.home, "state"));
		expect(pathsOf({ ...host, env })).not.toContain(join(root, "vault", "state"));
		mkdirSync(join(root, "vault", "state"));
		expect(pathsOf({ ...host, env })).toEqual(
			expect.arrayContaining([join(host.home, "state"), join(root, "vault", "state")]),
		);
	});

	it("refuses a variable whose path holds a parent segment and does not exist", () => {
		const value = `${host.home}/link/../gnupg`;
		expect(listedPaths({ ...host, env: { GNUPGHOME: value } })).toEqual({
			refused: `GNUPGHOME is ${value}, a path through a parent directory that does not exist, which Melian cannot place`,
		});
	});

	it.each([
		["CODEX_HOME", "codex", undefined],
		["GNUPGHOME", "./gnupg", "/c"],
		["XDG_CONFIG_HOME", "~user/config", "/c"],
		["MELIAN_STATE_DIR", "state", undefined],
	])("refuses %s set to the relative %s", (name, value, checkout) => {
		expect(listedPaths({ home: "/h", env: { [name]: value }, execPath: "/n/bin/node" }, checkout)).toEqual({
			refused: `${name} is ${value}, a relative path Melian cannot place`,
		});
	});

	it("opens no workspace when a variable names a relative path", async () => {
		const found = SandboxAdapter.find([], {
			platform: "linux",
			[hostSeam]: { host: { ...host, env: { ...host.env, AWS_CONFIG_FILE: "aws" } }, uid: 1 },
			sandbox: new FakeSandbox(),
			listed: [],
		});
		expect(await found.unavailable(recipe)).toBe("AWS_CONFIG_FILE is aws, a relative path Melian cannot place");
	});

	it("denies the home directory as the one region", () => {
		expect(deniedRegions("/h")).toEqual(["/h"]);
	});
});

describe("openedDirectories", () => {
	const listed = () => pathsOf(host);
	const tools = () => join(host.home, "tools");

	it("resolves each opened directory, under the home directory by ~/ or absolute", async () => {
		mkdirSync(join(root, "opt"));
		symlinkSync(join(root, "opt"), join(host.home, "via"));
		expect(await openedDirectories(["~/tools", join(root, "opt"), "~/via"], host, listed())).toEqual({
			opened: [tools(), join(root, "opt"), join(root, "opt")],
		});
	});

	it("resolves a parent segment through the link before it, as the kernel opens the path", async () => {
		mkdirSync(join(root, "opt", "v1"), { recursive: true });
		mkdirSync(join(root, "opt", "shared"));
		mkdirSync(join(tools(), "shared"));
		symlinkSync(join(root, "opt", "v1"), join(tools(), "current"));
		expect(await openedDirectories(["~/tools/current/../shared"], host, listed())).toEqual({
			opened: [join(root, "opt", "shared")],
		});
	});

	it("refuses a directory under a listed directory", async () => {
		mkdirSync(join(host.home, ".ssh/keys"), { recursive: true });
		expect(await openedDirectories(["~/.ssh/keys"], host, listed())).toEqual({
			refused: `the workspace reads ~/.ssh/keys, and ${join(host.home, ".ssh")}, which no workspace may read, is at or under it`,
		});
	});

	it("refuses Cargo's home, which holds its credentials, and opens its registry beside them", async () => {
		mkdirSync(join(host.home, ".cargo", "registry"), { recursive: true });
		writeFileSync(join(host.home, ".cargo", "credentials.toml"), "x");
		expect(await openedDirectories(["~/.cargo"], host, listed())).toEqual({
			refused: `the workspace reads ~/.cargo, and ${join(host.home, ".cargo", "credentials.toml")}, which no workspace may read, is at or under it`,
		});
		expect(await openedDirectories(["~/.cargo/registry"], host, listed())).toEqual({
			opened: [join(host.home, ".cargo", "registry")],
		});
	});

	it.for([
		["vault", "VAULT"],
		["KEYS", "keys"],
	])("refuses a directory under listed %s, opened as %s", async ([listedAs, readAs]) => {
		mkdirSync(join(root, listedAs));
		mkdirSync(join(root, readAs, "child"), { recursive: true });
		const read = join(root, readAs, "child");
		expect(await openedDirectories([read], host, [join(root, listedAs)])).toEqual({
			refused: `the workspace reads ${read}, and ${join(root, listedAs)}, which no workspace may read, is at or under it`,
		});
	});

	it.for(["/proc/self", "/dev/fd"])("refuses %s, which resolves to Melian's own process", async (read, context) => {
		if (!existsSync("/proc/self")) {
			process.stderr.write("skipped: only a host with /proc resolves this into Melian's own process\n");
			return context.skip();
		}
		expect(await openedDirectories([read], host, listed())).toEqual({
			refused: `the workspace reads ${read}, and /proc, which no workspace may read, is at or under it`,
		});
	});

	it("refuses .SSH, a listed name spelt in another case, where the listed .ssh does not exist", async () => {
		mkdirSync(join(host.home, ".SSH"), { recursive: true });
		expect(await openedDirectories(["~/.SSH"], host, listed())).toEqual({
			refused: `the workspace reads ~/.SSH, under ${join(host.home, ".SSH")}, a name no workspace may read`,
		});
	});

	it("opens a directory whose name only begins with a listed one's, where the listed one exists", async () => {
		mkdirSync(join(host.home, ".ssh"));
		mkdirSync(join(host.home, ".sshx"));
		expect(await openedDirectories(["~/.sshx"], host, listed())).toEqual({ opened: [join(host.home, ".sshx")] });
	});

	it("refuses a name that is not UTF-8, whose decoded spelling can name a decoy beside it", async (context) => {
		const opened = join(root, "opt");
		mkdirSync(join(opened, "\u{FFFD}"), { recursive: true });
		const raw = Buffer.concat([Buffer.from(`${opened}/`), Buffer.from([0xff])]);
		try {
			mkdirSync(raw);
		} catch (error) {
			// APFS, macOS's own filesystem, takes only names that are UTF-8.
			if ((error as NodeJS.ErrnoException).code !== "EILSEQ") throw error;
			process.stderr.write("skipped: this filesystem takes only names that are UTF-8\n");
			return context.skip();
		}
		mkdirSync(Buffer.concat([raw, Buffer.from("/.ssh")]));
		expect(await openedDirectories([opened], host, listed())).toEqual({
			refused: `the name of ${join(opened, "\u{FFFD}")} holds U+FFFD, or bytes Melian cannot read as UTF-8`,
		});
	});

	it("refuses a UTF-8 name that holds U+FFFD among other characters", async () => {
		const opened = join(root, "opt");
		mkdirSync(join(opened, "a-\u{FFFD}-b"), { recursive: true });
		expect(await openedDirectories([opened], host, listed())).toEqual({
			refused: `the name of ${join(opened, "a-\u{FFFD}-b")} holds U+FFFD, or bytes Melian cannot read as UTF-8`,
		});
	});

	it("refuses a name with a byte that is not UTF-8 among other characters", async (context) => {
		const opened = join(root, "opt");
		mkdirSync(opened, { recursive: true });
		const raw = Buffer.concat([Buffer.from(`${opened}/a-`), Buffer.from([0xff]), Buffer.from("-b")]);
		try {
			mkdirSync(raw);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EILSEQ") throw error;
			process.stderr.write("skipped: this filesystem takes only names that are UTF-8\n");
			return context.skip();
		}
		expect(await openedDirectories([opened], host, listed())).toEqual({
			refused: `the name of ${join(opened, "a-\u{FFFD}-b")} holds U+FFFD, or bytes Melian cannot read as UTF-8`,
		});
	});

	it("refuses an opened directory that a link resolves into a listed one", async () => {
		mkdirSync(join(host.home, ".aws"));
		symlinkSync(join(host.home, ".aws"), join(host.home, "innocent"));
		expect(await openedDirectories(["~/innocent"], host, listed())).toEqual({
			refused: `the workspace reads ~/innocent, and ${join(host.home, ".aws")}, which no workspace may read, is at or under it`,
		});
	});

	describe.each([
		".ssh",
		".AWS",
		".gnupg",
		".codex",
		".claude",
		".pi",
		".git",
		".npmrc",
		"npmrc",
		".netrc",
		"keyrings",
		"melian.secrets.yaml",
		".env-store",
		".history",
		"fish_history",
	])("a directory named %s outside every listed path", (name) => {
		const named = () => join(root, "opt", name);
		beforeEach(() => mkdirSync(join(named(), "child"), { recursive: true }));

		it.each([
			["the opened directory", () => named()],
			["an ancestor of it", () => join(named(), "child")],
		])("is refused as %s", async (_, path) => {
			expect(await openedDirectories([path()], host, listed())).toEqual({
				refused: `the workspace reads ${path()}, under ${named()}, a name no workspace may read`,
			});
		});

		it("is refused through a link to it", async () => {
			symlinkSync(named(), join(host.home, "via"));
			expect(await openedDirectories(["~/via"], host, listed())).toEqual({
				refused: `the workspace reads ~/via, under ${named()}, a name no workspace may read`,
			});
		});
	});

	it("opens a Gradle project, whose gradle.properties the list names only under ~/.gradle", async () => {
		mkdirSync(join(root, "project"));
		writeFileSync(join(root, "project", "gradle.properties"), "");
		expect(await openedDirectories([join(root, "project")], host, listed())).toEqual({
			opened: [join(root, "project")],
		});
	});

	it("refuses a directory holding the last name of any path listed under the home directory, but the generic ones", async () => {
		const names = [
			...new Set(
				listed()
					.filter((path) => path.startsWith(`${host.home}/`))
					.map((path) => basename(path).toLowerCase()),
			),
		];
		expect(names.length).toBeGreaterThan(40);
		for (const [index, name] of names.entries()) {
			const holder = join(root, "named", `holder${index}`);
			mkdirSync(join(holder, "inner"), { recursive: true });
			writeFileSync(join(holder, "inner", name), "");
			const found = await openedDirectories([holder], host, listed());
			if (name in genericNames) expect(found, name).toEqual({ opened: [holder] });
			else
				expect(found, name).toEqual({
					refused: `the workspace reads ${join(holder, "inner", name)}, a name no workspace may read`,
				});
		}
		expect(Object.keys(genericNames).filter((name) => !names.includes(name))).toEqual([]);
		expect(Object.entries(genericNames).filter(([, reason]) => reason === "")).toEqual([]);
		expect(Object.keys(genericNames)).toEqual([
			"gh",
			"melian",
			"fish",
			"gcloud",
			"doctl",
			"credentials",
			"settings.xml",
			"gradle.properties",
			"pip.conf",
			"auth.toml",
			"config",
			"auth.json",
			"nuget.config",
			".yarnrc",
			".yarnrc.yml",
			"env",
			"hub",
			"helm",
		]);
	});

	it("opens a directory holding a listed path that does not exist, and refuses it once that path exists", async () => {
		const node = join(host.home, "nvm", "versions", "node", "v1");
		mkdirSync(join(node, "bin"), { recursive: true });
		writeFileSync(join(node, "bin", "node"), "");
		host = { ...host, execPath: join(node, "bin", "node") };
		expect(await openedDirectories(["~/nvm"], host, listed())).toEqual({ opened: [join(host.home, "nvm")] });
		mkdirSync(join(node, "etc"));
		writeFileSync(join(node, "etc", "npmrc"), "token");
		expect(await openedDirectories(["~/nvm"], host, listed())).toEqual({
			refused: `the workspace reads ~/nvm, and ${join(node, "etc", "npmrc")}, which no workspace may read, is at or under it`,
		});
	});

	it("refuses a directory that holds where a listed path links to", async () => {
		mkdirSync(join(root, "elsewhere", "aws"), { recursive: true });
		symlinkSync(join(root, "elsewhere", "aws"), join(host.home, ".aws"));
		expect(await openedDirectories([join(root, "elsewhere")], host, listed())).toEqual({
			refused: `the workspace reads ${join(root, "elsewhere")}, and ${join(root, "elsewhere", "aws")}, which no workspace may read, is at or under it`,
		});
	});

	it("refuses a path the caller lists, such as the checkout", async () => {
		mkdirSync(join(root, "checkout", "src"), { recursive: true });
		expect(await openedDirectories([join(root, "checkout", "src")], host, [join(root, "checkout")])).toEqual({
			refused: `the workspace reads ${join(root, "checkout", "src")}, and ${join(root, "checkout")}, which no workspace may read, is at or under it`,
		});
	});

	it.each([
		".ssh",
		".aws",
		".gnupg",
		".codex",
		".claude",
		".pi",
		".netrc",
		"fish_history",
		".git",
		".ENV",
		".env.local",
		".envrc",
		".npmrc",
		"npmrc",
		"Keyrings",
		".bash_history",
		".history",
		"melian.secrets.yaml",
		".docker",
		".kube",
		".Azure",
		".git-credentials",
		".pypirc",
		".pgpass",
		".vault-token",
		".password-store",
		"credentials.toml",
	])("refuses an opened directory holding %s at any depth", async (name) => {
		mkdirSync(join(tools(), "a", "b"), { recursive: true });
		writeFileSync(join(tools(), "a", "b", name), "x");
		expect(await openedDirectories(["~/tools"], host, listed())).toEqual({
			refused: `the workspace reads ${join(tools(), "a", "b", name)}, a name no workspace may read`,
		});
	});

	it.each(["env", "history.txt", "git", "npmrc.txt", ".gitignore"])("opens a directory holding %s", async (name) => {
		writeFileSync(join(tools(), name), "x");
		expect(await openedDirectories(["~/tools"], host, listed())).toEqual({ opened: [tools()] });
	});

	it("opens a file with a second link whose inode a listed file shares on another device", async () => {
		writeFileSync(join(tools(), "a"), "x");
		linkSync(join(tools(), "a"), join(tools(), "b"));
		mkdirSync(join(host.home, ".ssh"));
		writeFileSync(join(host.home, ".ssh", "id"), "x");
		const tool = await lstat(join(tools(), "a"));
		const listedFile = join(host.home, ".ssh", "id");
		const original = vi.mocked(lstat).getMockImplementation()!;
		vi.mocked(lstat).mockImplementation((async (path: string) => {
			const stat = await original(path);
			return path === listedFile
				? Object.assign(Object.create(Object.getPrototypeOf(stat)), stat, { dev: tool.dev + 1, ino: tool.ino })
				: stat;
		}) as typeof original);
		try {
			expect(await openedDirectories(["~/tools"], host, listed())).toEqual({ opened: [tools()] });
		} finally {
			vi.mocked(lstat).mockImplementation(original);
		}
	});

	it("refuses a hard link to a listed file, and opens a hard link to any other file or a symbolic link", async () => {
		writeFileSync(join(root, "store"), "x");
		mkdirSync(join(host.home, ".ssh"));
		writeFileSync(join(host.home, ".ssh", "id"), "x");
		symlinkSync(join(host.home, ".ssh", "id"), join(tools(), "soft"));
		mkdirSync(join(tools(), "deep"));
		linkSync(join(root, "store"), join(tools(), "deep", "pnpm"));
		expect(await openedDirectories(["~/tools"], host, listed())).toEqual({ opened: [tools()] });
		linkSync(join(host.home, ".ssh", "id"), join(tools(), "deep", "hard"));
		expect(await openedDirectories(["~/tools"], host, listed())).toEqual({
			refused: `the workspace reads ${join(tools(), "deep", "hard")}, a hard link to ${join(host.home, ".ssh", "id")}, which no workspace may read`,
		});
	});

	it("refuses a hard link to a listed file named directly, or under a listed directory at any depth", async () => {
		writeFileSync(join(host.home, ".npmrc"), "x");
		linkSync(join(host.home, ".npmrc"), join(tools(), "rc"));
		expect(await openedDirectories(["~/tools"], host, listed())).toEqual({
			refused: `the workspace reads ${join(tools(), "rc")}, a hard link to ${join(host.home, ".npmrc")}, which no workspace may read`,
		});
		rmSync(join(tools(), "rc"));
		mkdirSync(join(root, "checkout", "a", "b"), { recursive: true });
		writeFileSync(join(root, "checkout", "a", "b", ".env"), "x");
		linkSync(join(root, "checkout", "a", "b", ".env"), join(tools(), "env-copy"));
		expect(await openedDirectories(["~/tools"], host, [...listed(), join(root, "checkout")])).toEqual({
			refused: `the workspace reads ${join(tools(), "env-copy")}, a hard link to ${join(root, "checkout", "a", "b", ".env")}, which no workspace may read`,
		});
	});

	it("walks the listed paths only when an opened file has a second link, to the limit, and refuses past it", async () => {
		const checkout = join(root, "checkout");
		mkdirSync(join(checkout, ".git"), { recursive: true });
		for (const index of [1, 2]) writeFileSync(join(checkout, `${index}`), "x");
		writeFileSync(join(checkout, ".git", "x"), "x");
		// The checkout's three entries and its git directory's one, counted once though both are listed.
		const both = [checkout, join(checkout, ".git")];
		// A directory and a file with one link each, so no listed walk, which would pass the limit.
		mkdirSync(join(tools(), "sub"));
		writeFileSync(join(tools(), "plain"), "x");
		expect(await openedDirectories(["~/tools"], host, both, 3)).toEqual({ opened: [tools()] });
		writeFileSync(join(root, "store"), "x");
		linkSync(join(root, "store"), join(tools(), "pnpm"));
		expect(await openedDirectories(["~/tools"], host, both, 4)).toEqual({ opened: [tools()] });
		expect(await openedDirectories(["~/tools"], host, both, 3)).toEqual({
			refused: `the paths no workspace may read hold more than 3 entries, so Melian cannot tell whether a file the workspace reads is a hard link to one of them`,
		});
	});

	it("compares a listed file directly, and passes over a listed path that does not exist", async () => {
		writeFileSync(join(root, "store"), "x");
		linkSync(join(root, "store"), join(tools(), "pnpm"));
		writeFileSync(join(root, "listed"), "x");
		expect(await openedDirectories(["~/tools"], host, [join(root, "listed"), join(root, "gone")])).toEqual({
			opened: [tools()],
		});
	});

	it("refuses a directory holding a listed path that cannot be looked up, though it may not exist", async () => {
		const long = join(tools(), "x".repeat(5000));
		expect(await openedDirectories(["~/tools"], host, [long])).toEqual({
			refused: `the workspace reads ~/tools, and ${long}, which no workspace may read, is at or under it`,
		});
	});

	it("refuses when a listed path cannot be looked up and an opened file has a second link", async () => {
		writeFileSync(join(root, "store"), "x");
		linkSync(join(root, "store"), join(tools(), "pnpm"));
		const long = join(root, "x".repeat(5000));
		expect(await openedDirectories(["~/tools"], host, [long])).toEqual({
			refused: `Melian cannot look up ${long}: ENAMETOOLONG: name too long, lstat '${long}'`,
		});
		writeFileSync(join(root, "file"), "x");
		expect(await openedDirectories(["~/tools"], host, [join(root, "file", "under")])).toEqual({
			opened: [tools()],
		});
	});

	it("refuses when a listed path's parent cannot be searched and an opened file has a second link", async (context) => {
		if (process.getuid?.() === 0) {
			process.stderr.write("skipped: root searches a directory whatever its mode\n");
			return context.skip();
		}
		writeFileSync(join(root, "store"), "x");
		linkSync(join(root, "store"), join(tools(), "pnpm"));
		mkdirSync(join(root, "locked", "config"), { recursive: true });
		chmodSync(join(root, "locked"), 0);
		try {
			expect(await openedDirectories(["~/tools"], host, [join(root, "locked", "config")])).toMatchObject({
				refused: expect.stringMatching(/^Melian cannot look up .*config: EACCES/),
			});
		} finally {
			chmodSync(join(root, "locked"), 0o700);
		}
	});

	it("walks two listed directories whose names differ only in case, whether or not the filesystem folds case", async () => {
		mkdirSync(join(root, "data"));
		const folds = existsSync(join(root, "DATA"));
		if (!folds) mkdirSync(join(root, "DATA"));
		writeFileSync(join(root, "DATA", "token"), "x");
		linkSync(join(root, "DATA", "token"), join(tools(), "alias"));
		const refused = (directory: string) => ({
			refused: `the workspace reads ${join(tools(), "alias")}, a hard link to ${join(root, directory, "token")}, which no workspace may read`,
		});
		const found = await openedDirectories(["~/tools"], host, [join(root, "data"), join(root, "DATA")]);
		if (folds) expect([refused("data"), refused("DATA")]).toContainEqual(found);
		else expect(found).toEqual(refused("DATA"));
	});

	it("refuses when a listed directory cannot be listed and an opened file has a second link", async (context) => {
		if (process.getuid?.() === 0) {
			process.stderr.write("skipped: root lists a directory whatever its mode\n");
			context.skip();
		}
		writeFileSync(join(root, "store"), "x");
		linkSync(join(root, "store"), join(tools(), "pnpm"));
		mkdirSync(join(root, "locked"));
		chmodSync(join(root, "locked"), 0);
		try {
			expect(await openedDirectories(["~/tools"], host, [join(root, "locked")])).toMatchObject({
				refused: expect.stringMatching(/^Melian cannot list .*locked: /),
			});
		} finally {
			chmodSync(join(root, "locked"), 0o700);
		}
	});

	it("reads the limit's entries across every opened directory, and refuses one past it", async () => {
		mkdirSync(join(host.home, "more"));
		for (const index of [1, 2, 3]) writeFileSync(join(tools(), `${index}`), "x");
		mkdirSync(join(tools(), "dir"));
		writeFileSync(join(host.home, "more", "x"), "x");
		const read = ["~/tools", "~/more"];
		expect(await openedDirectories(read, host, listed(), 5)).toEqual({
			opened: [tools(), join(host.home, "more")],
		});
		expect(await openedDirectories(read, host, listed(), 4)).toEqual({
			refused: "the workspace's directories hold more than 4 entries",
		});
		expect(sandboxWorkspaceSettings.walk).toBe(100_000);
	});

	it("refuses an opened directory Melian cannot list", async () => {
		writeFileSync(join(host.home, "file"), "x");
		const found = await openedDirectories(["~/file"], host, listed());
		expect(found).toMatchObject({
			refused: expect.stringMatching(/^Melian cannot list .*file: /),
		});
	});
});

describe("SandboxAdapter.start", () => {
	async function started(more: Partial<AdapterRequest> = {}) {
		const made = adapter();
		expect(await made.found.unavailable(recipe)).toBeUndefined();
		const output: string[] = [];
		const command = made.found.start(request(more), (chunk) => output.push(chunk.toString()));
		await tick();
		return { ...made, command, output };
	}

	const busy = "this Linux workspace adapter already serves a workspace, and serves one alone";

	it("serves one workspace, and refuses a second open", async () => {
		const { found } = adapter();
		expect(await found.unavailable(recipe)).toBeUndefined();
		expect(await found.unavailable(recipe)).toBe(busy);
		expect(() => found.start(request(), () => {})).not.toThrow();
	});

	it("refuses the second of two opens that ask at once", async () => {
		const { found } = adapter();
		expect(await Promise.all([found.unavailable(recipe), found.unavailable(recipe)])).toEqual([undefined, busy]);
	});

	it("keeps a workspace's check when a later open is refused", async () => {
		const { found } = adapter();
		expect(await found.unavailable(recipe)).toBeUndefined();
		expect(await found.unavailable({ ...recipe, prepare: ["npm ci"] })).toBe(noPrepareHosts);
		expect(() => found.start(request(), () => {})).not.toThrow();
	});

	it("opens a workspace on an adapter whose earlier check was refused", async () => {
		const { found } = adapter(["~/missing"]);
		expect(await found.unavailable(recipe)).toBe("the workspace reads ~/missing, which does not exist");
		mkdirSync(join(host.home, "missing"));
		expect(await found.unavailable(recipe)).toBeUndefined();
	});

	it("refuses an open whose check throws, and opens the next once the cause is gone", async () => {
		const { found } = adapter();
		rmSync(join(root, "scratch"), { recursive: true, force: true });
		expect(await found.unavailable(recipe)).toMatch(/^Melian cannot check this Linux workspace: .*ENOENT/);
		mkdirSync(join(root, "scratch"));
		expect(await found.unavailable(recipe)).toBeUndefined();
	});

	it("refuses the network and a relative path", async () => {
		const { found } = adapter();
		await found.unavailable(recipe);
		for (const reach of ["internet", "internet-and-host", "hosts a.example"] as const) {
			let thrown: unknown;
			try {
				found.start(request({ reach }), () => {});
			} catch (error) {
				thrown = error;
			}
			expect(thrown).toMatchObject({
				code: "unavailable",
				message: `a command after prepare has no network, not ${reach}`,
			});
		}
		expect(found.reach).toBe("none");
		await expect(found.prepare()).rejects.toMatchObject({ code: "unavailable", message: noPrepareHosts });
		const relative = (() => {
			try {
				found.start(request({ directory: "copy" }), () => {});
			} catch (error) {
				return error;
			}
		})();
		expect(relative).toMatchObject({ code: "invalid", message: "the workspace's path copy is not absolute" });
	});

	describe("prepare on named hosts", () => {
		const hosts = ["b.example", "a.example"];
		const reach = "hosts b.example, a.example";

		async function preparing(more: Parameters<typeof adapter>[1] = {}) {
			const made = adapter([], { hosts, ...more });
			expect(await made.found.unavailable({ ...recipe, prepare: ["npm ci"] })).toBeUndefined();
			return { ...made, scope: await made.found.prepare() };
		}

		it("reaches the named hosts, and says that prepare can run", () => {
			const { found } = adapter([], { hosts });
			expect([found.reach, found.unprepared]).toEqual([reach, undefined]);
			expect([adapter().found.unprepared, adapter([], { hosts: [] }).found.unprepared]).toEqual([
				noPrepareHosts,
				noPrepareHosts,
			]);
		});

		it("keeps no result, since no key could follow what prepare reads and reaches on the host", () => {
			expect(adapter([], { hosts }).found.keeps).toBe(false);
		});

		it("ends a command that still runs when prepare closes, and says so when it cannot", async () => {
			const stuck = new FakeProcess();
			stuck.dies = false;
			const { sandbox, scope } = await preparing({ next: () => new FakeProcess(), grace: 1 });
			const both = [scope.start(request({ reach }), () => {}), scope.start(request({ reach }), () => {})];
			await tick();
			await scope.close();
			expect(sandbox.calls).toEqual(expect.arrayContaining(["end pass-1", "end pass-2"]));
			for (const each of both) await expect(each.wait()).rejects.toThrow("the command never started");
			const again = await preparing({ sandbox, next: () => stuck, grace: 1 });
			again.scope.start(request({ reach }), () => {});
			await tick();
			await expect(again.scope.close()).rejects.toThrow("the sandbox did not exit after 3 kills");
			expect(sandbox.calls).toContain("end pass-3");
		});

		it("gives each prepare command a pass of its own, ended with it, and a later command none", async () => {
			const { found, sandbox, scope } = await preparing({ next: () => new FakeProcess() });
			for (const id of ["pass-1", "pass-2"]) {
				sandbox.calls.length = 0;
				const command = scope.start(request({ reach }), () => {});
				await tick();
				expect(sandbox.calls).toEqual(["open", id, `wrap ${id}`]);
				await command.end();
				expect(new Set(sandbox.calls.slice(3))).toEqual(new Set([`end ${id}`, "cleanup", "close"]));
			}
			expect(sandbox.passes).toEqual([
				["b.example", "a.example"],
				["b.example", "a.example"],
			]);
			await scope.close();
			sandbox.calls.length = 0;
			const later = found.start(request(), () => {});
			await tick();
			expect(sandbox.calls).toEqual(["open", "wrap"]);
			await later.end();
		});

		it("starts no command on any other reach, nor once prepare has ended", async () => {
			const { sandbox, scope } = await preparing();
			for (const other of ["none", "internet", "hosts a.example"] as const)
				expect(() => scope.start(request({ reach: other }), () => {})).toThrow(
					`prepare here reaches ${reach}, not ${other}`,
				);
			await scope.close();
			expect(() => scope.start(request({ reach }), () => {})).toThrow(
				"this prepare has ended, so no command reaches its hosts",
			);
			expect(sandbox.calls).toEqual([]);
		});

		it("ends a pass before the kills, so a command that outlives them opens no new connection", async () => {
			const child = new FakeProcess();
			child.dies = false;
			const { sandbox, scope } = await preparing({ process: child, grace: 1 });
			const command = scope.start(request({ reach }), () => {});
			await tick();
			let atKill: readonly string[] | undefined;
			const kill = child.kill.bind(child);
			child.kill = (signal) => {
				atKill ??= [...sandbox.calls];
				return kill(signal);
			};
			await expect(command.end()).rejects.toThrow("the sandbox did not exit after 3 kills");
			expect(atKill).toEqual(["open", "pass-1", "wrap pass-1", "end pass-1"]);
			expect(sandbox.calls).toEqual(atKill);
		});

		it("ends a pass whose command never started", async () => {
			const sandbox = new FakeSandbox();
			sandbox.failWrap = true;
			const { scope } = await preparing({ sandbox });
			const command = scope.start(request({ reach }), () => {});
			await expect(command.wait()).rejects.toThrow("the sandbox did not start: wrap failed");
			expect(sandbox.calls).toEqual(["open", "pass-1", "wrap pass-1", "end pass-1", "close"]);
			await command.end();
		});

		it("ends a pass taken after its command was ended, once the setup settles", async () => {
			const sandbox = new FakeSandbox();
			let open!: () => void;
			sandbox.openGate = new Promise((resolve) => {
				open = resolve;
			});
			const { scope, spawns } = await preparing({ sandbox });
			const command = scope.start(request({ reach }), () => {});
			command.wait().catch(() => {});
			await command.end();
			expect(sandbox.calls).toEqual(["open"]);
			open();
			await vi.waitFor(() => expect(sandbox.calls.at(-1)).toBe("close"));
			expect(sandbox.calls).toEqual(["open", "pass-1", "wrap pass-1", "end pass-1", "cleanup", "close"]);
			expect(spawns).toEqual([]);
		});
	});

	it("wraps the command with the home directory and the list denied, the copy and its scratch writable", async () => {
		const { sandbox, spawns } = await started();
		const scratch = sandbox.policies[0]!.write[1]!;
		expect(dirname(scratch)).toBe(join(root, "scratch"));
		expect(basename(scratch)).toMatch(new RegExp(`^melian-sandbox-[0-9a-f]{16}-${process.pid}-`));
		expect(existsSync(join(scratch, "home"))).toBe(true);
		expect(existsSync(join(scratch, "tmp"))).toBe(true);
		expect(sandbox.policies).toEqual([
			{
				deny: [
					host.home,
					realpathSync(tmpdir()),
					join(root, "scratch"),
					...pathsOf(host),
					join(root, "checkout"),
					join(host.home, ".npm", "_logs"),
					join(host.home, ".claude", "debug"),
				],
				denyGlobs: [],
				read: [join(host.home, "tools"), join(root, "copy"), scratch, seccompHelpers],
				write: [join(root, "copy"), scratch],
				denyWrite: ["/tmp/claude"],
			},
		]);
		expect(sandbox.commands).toEqual([
			`export HOME='${scratch}/home' TMPDIR='${scratch}/tmp' && printf s >&3 && exec 3>&- && cd '${join(root, "copy")}' && exec /bin/sh -c 'echo '\\''hi'\\'''`,
		]);
		expect(spawns).toEqual([{ argv: ["/sandbox", sandbox.commands[0]], env: { PATH: "/p", LANG: "L" } }]);
		expect(sandbox.calls).toEqual(["open", "wrap"]);
	});

	it("denies the global configuration a user .npmrc moves elsewhere, as npm's loader reads it", async () => {
		writeFileSync(join(host.home, ".npmrc"), `globalconfig=${join(root, "company", "npmrc")}\n`);
		const { sandbox } = await started();
		expect(sandbox.policies[0]!.deny).toContain(join(root, "company", "npmrc"));
	});

	it("reads npm's configuration from its own empty project, whatever a workspace root above the scratch says", async () => {
		writeFileSync(join(host.home, ".npmrc"), `globalconfig=${join(root, "company", "npmrc")}\n`);
		writeFileSync(join(root, "package.json"), JSON.stringify({ workspaces: ["scratch/melian-npm-*"] }));
		writeFileSync(
			join(root, ".npmrc"),
			`globalconfig=${join(root, "decoy")}\nuserconfig=${join(root, "decoy-user")}\n`,
		);
		const { sandbox } = await started();
		expect(sandbox.policies[0]!.deny).toContain(join(root, "company", "npmrc"));
		expect(sandbox.policies[0]!.deny).toContain(join(host.home, ".npmrc"));
		expect(sandbox.policies[0]!.deny).not.toContain(join(root, "decoy"));
		expect(sandbox.policies[0]!.deny).not.toContain(join(root, "decoy-user"));
	});

	it("names npm's empty project for this process, so a later open removes one a dead run left", async () => {
		const made = new Set<string | null>();
		const watcher = watch(join(root, "scratch"), (_, name) => made.add(name));
		try {
			await started();
			const project = new RegExp(`^melian-npm-[0-9a-f]{16}-${process.pid}-[0-9a-f]{8}$`);
			await vi.waitFor(() => expect([...made].filter((name) => name?.match(project))).toHaveLength(1));
		} finally {
			watcher.close();
		}
	});

	it("reads no .npmrc of the checkout it is given, which npm run reads inside the sandbox", async () => {
		const checkout = join(root, "checkout");
		mkdirSync(checkout);
		writeFileSync(join(checkout, "package.json"), "{}\n");
		writeFileSync(join(checkout, ".npmrc"), `userconfig=${join(root, "company", "user")}\n`);
		const { found, sandbox } = adapter(["~/tools"], { checkout });
		expect(await found.unavailable(recipe)).toBeUndefined();
		found.start(request(), () => {});
		await tick();
		expect(sandbox.policies[0]!.deny).toContain(join(host.home, ".npmrc"));
		expect(sandbox.policies[0]!.deny).not.toContain(join(root, "company", "user"));
	});

	it("reads a user configuration that is a link to a regular file, as a dotfiles checkout makes", async () => {
		writeFileSync(join(root, "dotfiles-npmrc"), `globalconfig=${join(root, "company", "npmrc")}\n`);
		symlinkSync(join(root, "dotfiles-npmrc"), join(host.home, ".npmrc"));
		const { sandbox } = await started();
		expect(sandbox.policies[0]!.deny).toContain(join(root, "company", "npmrc"));
	});

	it("reads npm's configuration from no checkout but its own empty project when it is given none", async () => {
		const elsewhere = join(root, "elsewhere");
		mkdirSync(elsewhere);
		writeFileSync(join(elsewhere, "package.json"), "{}\n");
		writeFileSync(join(elsewhere, ".npmrc"), `userconfig=${join(root, "decoy-user")}\n`);
		vi.spyOn(process, "cwd").mockReturnValue(elsewhere);
		const { sandbox } = await started();
		expect(sandbox.policies[0]!.deny).toContain(join(host.home, ".npmrc"));
		expect(sandbox.policies[0]!.deny).not.toContain(join(root, "decoy-user"));
	});

	it("refuses to open a directory that holds a file npm's loader reads", async () => {
		mkdirSync(join(host.home, "tools", "company"));
		writeFileSync(join(host.home, "tools", "company", "npmrc"), "");
		writeFileSync(join(host.home, ".npmrc"), `globalconfig=${join(host.home, "tools", "company", "npmrc")}\n`);
		expect(await adapter(["~/tools"]).found.unavailable(recipe)).toBe(
			`the workspace reads ~/tools, and ${join(host.home, "tools", "company", "npmrc")}, which no workspace may read, is at or under it`,
		);
	});

	it("denies the global configuration under a prefix a user .npmrc sets, as npm's loader reads it", async () => {
		writeFileSync(join(host.home, ".npmrc"), `prefix=${join(root, "prefix")}\n`);
		const { sandbox } = await started();
		expect(sandbox.policies[0]!.deny).toContain(join(root, "prefix", "etc", "npmrc"));
	});

	it("denies the user configuration npm's built-in configuration moves elsewhere, as npm's loader reads it", async () => {
		const node = join(root, "node");
		mkdirSync(join(node, "bin"), { recursive: true });
		mkdirSync(join(node, "lib", "node_modules", "npm"), { recursive: true });
		writeFileSync(join(node, "bin", "node"), "");
		writeFileSync(join(node, "lib", "node_modules", "npm", "npmrc"), `userconfig=${join(root, "elsewhere")}\n`);
		host = { ...host, execPath: join(node, "bin", "node") };
		const { sandbox } = await started();
		expect(sandbox.policies[0]!.deny).toContain(join(root, "elsewhere"));
	});

	it("denies the global configuration under the prefix the host's PREFIX names, as npm's loader reads it", async () => {
		host = { ...host, env: { ...host.env, PREFIX: join(root, "prefix") } };
		const { sandbox } = await started();
		expect(sandbox.policies[0]!.deny).toContain(join(root, "prefix", "etc", "npmrc"));
	});

	it("leaves nothing in the scratch once npm's loader has answered", async () => {
		const { found } = adapter();
		expect(await found.unavailable(recipe)).toBeUndefined();
		expect(readdirSync(join(root, "scratch"))).toEqual([]);
	});

	it("opens no workspace when npm's configuration loader throws, and repeats none of its text", async () => {
		vi.spyOn(NpmConfig.prototype, "load").mockRejectedValueOnce(new Error("unreadable SECRETCANARY"));
		const { found } = adapter();
		expect(await found.unavailable(recipe)).toBe(
			"npm's configuration loader cannot say which files npm reads on this host",
		);
		expect(readdirSync(join(root, "scratch"))).toEqual([]);
	});

	it("gives two opens on one host the same denials", async () => {
		writeFileSync(join(host.home, ".npmrc"), `globalconfig=${join(root, "company", "npmrc")}\n`);
		const first = await started();
		const second = await started();
		expect(second.sandbox.policies[0]!.deny).toEqual(first.sandbox.policies[0]!.deny);
	});

	it("denies a listed path both folded and through the link before its parent segment", async () => {
		mkdirSync(join(root, "vault", "inner"), { recursive: true });
		mkdirSync(join(root, "vault", "secret"));
		mkdirSync(join(root, "a", "secret"), { recursive: true });
		symlinkSync(join(root, "vault", "inner"), join(root, "a", "link"));
		const sandbox = new FakeSandbox();
		const found = SandboxAdapter.find(["~/tools"], {
			platform: "linux",
			[hostSeam]: { host, uid: 1 },
			sandbox,
			listed: [`${root}/a/link/../secret`],
			spawn: () => new FakeProcess(),
			scratch: join(root, "scratch"),
		});
		expect(await found.unavailable(recipe)).toBeUndefined();
		found.start(request(), () => {});
		await tick();
		expect(sandbox.policies[0]!.deny).toEqual(
			expect.arrayContaining([join(root, "a", "secret"), join(root, "vault", "secret")]),
		);
	});

	it("denies reading what sandbox-runtime would make writable under every spelling of the home directory", async () => {
		mkdirSync(join(root, "vault", "inner"), { recursive: true });
		mkdirSync(join(root, "vault", "home", ".npm", "_logs"), { recursive: true });
		mkdirSync(join(root, "h", "home", ".npm", "_logs"), { recursive: true });
		symlinkSync(join(root, "vault", "inner"), join(root, "h", "link"));
		vi.stubEnv("HOME", `${root}/h/link/../home`);
		const { sandbox } = await started();
		expect(sandbox.policies[0]!.deny).toEqual(
			expect.arrayContaining([
				join(root, "h", "home", ".npm", "_logs"),
				join(root, "vault", "home", ".npm", "_logs"),
			]),
		);
	});

	it("denies reading what sandbox-runtime would make writable under the home directory, whether or not it exists", async () => {
		mkdirSync(join(host.home, ".npm", "_logs"), { recursive: true });
		const { sandbox } = await started();
		expect(sandbox.policies[0]!.deny.slice(-2)).toEqual([
			join(host.home, ".npm", "_logs"),
			join(host.home, ".claude", "debug"),
		]);
		expect(sandbox.policies[0]!.denyWrite).toEqual(["/tmp/claude"]);
	});

	it.each([
		["alone", ["~/.npm/_logs"]],
		["after a read sandbox-runtime makes nothing writable for", ["~/.npm", "~/.npm/_logs"]],
		["before one", ["~/.npm/_logs", "~/.npm"]],
		["beside one it sorts after", ["~/.npm/_logs2", "~/.npm/_logs"]],
	])("starts no command that reads a directory sandbox-runtime would make writable, %s", async (_, read) => {
		const logs = join(host.home, ".npm", "_logs");
		mkdirSync(logs, { recursive: true });
		mkdirSync(join(host.home, ".npm", "_logs2"));
		const { found, sandbox, spawns } = adapter(read);
		expect(await found.unavailable(recipe)).toBeUndefined();
		const command = found.start(request(), () => {});
		await tick();
		expect(sandbox.calls).not.toContain("wrap");
		expect(spawns).toEqual([]);
		expect(await rejection(command.wait(), WorkspaceError)).toMatchObject({
			code: "unavailable",
			message: `the sandbox did not start: sandbox-runtime would make ${logs} writable`,
		});
	});

	it("starts a command that reads nothing", async () => {
		const { found, sandbox } = adapter([]);
		expect(await found.unavailable(recipe)).toBeUndefined();
		found.start(request(), () => {});
		await tick();
		expect(sandbox.calls).toEqual(["open", "wrap"]);
	});

	it("starts a command that reads the directory above one sandbox-runtime would make writable, one beside it, or one under it", async () => {
		mkdirSync(join(host.home, ".npm", "_logs", "sub"), { recursive: true });
		mkdirSync(join(host.home, ".npm", "_logs2"));
		const { found, sandbox } = adapter(["~/.npm", "~/.npm/_logs2", "~/.npm/_logs/sub"]);
		expect(await found.unavailable(recipe)).toBeUndefined();
		found.start(request(), () => {});
		await tick();
		expect(sandbox.calls).toContain("wrap");
	});

	it.each([
		[
			"a link at it",
			(target: string) => symlinkSync(target, join(host.home, ".npm", "_logs")),
			(target: string) => target,
		],
		[
			"a link at its parent",
			(target: string) => {
				rmSync(join(host.home, ".npm"), { recursive: true });
				mkdirSync(join(target, "_logs"));
				symlinkSync(target, join(host.home, ".npm"));
			},
			(target: string) => join(target, "_logs"),
		],
	])(
		"denies reading where %s of one sandbox-runtime would make writable leads, and starts a command that reads it",
		async (_, link, logs) => {
			const target = join(root, "target");
			mkdirSync(join(host.home, ".npm"), { recursive: true });
			mkdirSync(target);
			link(target);
			const { found, sandbox } = adapter([logs(target)]);
			expect(await found.unavailable(recipe)).toBeUndefined();
			found.start(request(), () => {});
			await tick();
			expect(sandbox.policies[0]!.deny).toEqual(
				expect.arrayContaining([join(host.home, ".npm", "_logs"), logs(target)]),
			);
			expect(sandbox.calls).toContain("wrap");
		},
	);

	it("starts no command sandbox-runtime would give a write under a home directory that changed after the workspace opened", async () => {
		const later = join(root, "later");
		const logs = join(later, ".npm", "_logs");
		mkdirSync(logs, { recursive: true });
		const { found, sandbox } = adapter([logs]);
		expect(await found.unavailable(recipe)).toBeUndefined();
		vi.stubEnv("HOME", later);
		const command = found.start(request(), () => {});
		await tick();
		expect(sandbox.calls).not.toContain("wrap");
		await expect(command.wait()).rejects.toThrow(`sandbox-runtime would make ${logs} writable`);
	});

	it("denies the host's temporary folder, and where its copies really lie when it is a link", async () => {
		mkdirSync(join(root, "real"));
		symlinkSync(join(root, "real"), join(root, "link"));
		vi.stubEnv("TMPDIR", join(root, "link"));
		const { sandbox } = await started();
		expect(sandbox.policies[0]!.deny).toEqual(expect.arrayContaining([join(root, "link"), join(root, "real")]));
	});

	it("denies the temporary folder it checked and the one of now, where a link has moved between them", async () => {
		for (const name of ["before", "after"]) mkdirSync(join(root, name));
		symlinkSync(join(root, "before"), join(root, "link"));
		vi.stubEnv("TMPDIR", join(root, "link"));
		const { found, sandbox } = adapter();
		expect(await found.unavailable(recipe)).toBeUndefined();
		rmSync(join(root, "link"));
		symlinkSync(join(root, "after"), join(root, "link"));
		found.start(request(), () => {});
		await tick();
		expect(sandbox.policies[0]!.deny).toEqual(expect.arrayContaining([join(root, "before"), join(root, "after")]));
	});

	it.each([
		["the temporary folder", "scratch", "scratch"],
		["a folder above it", ".", "scratch"],
		["the folder its scratches are in, where the copies are in another", "scratch", "copies"],
		["the folder its copies are in, where the scratches are in another", "copies", "copies"],
	])("opens no workspace that reads %s", async (_, read, temporary) => {
		const path = join(root, read);
		mkdirSync(join(root, "copies"));
		const { found } = adapter([path]);
		vi.stubEnv("TMPDIR", join(root, temporary));
		expect(await found.unavailable(recipe)).toBe(
			`the workspace reads ${path}, which holds the files of every other workspace`,
		);
		expect(() => found.start(request(), () => {})).toThrow("the opened directories were not checked");
	});

	it("opens one that reads a folder in the temporary folder", async () => {
		mkdirSync(join(root, "scratch", "tools"));
		vi.stubEnv("TMPDIR", join(root, "scratch"));
		expect(await adapter([join(root, "scratch", "tools")]).found.unavailable(recipe)).toBeUndefined();
	});

	it("opens no workspace where the temporary folder is the root of the host", async () => {
		vi.stubEnv("TMPDIR", "/");
		expect(await adapter().found.unavailable(recipe)).toBe(
			"the host's temporary folder is /, which holds every program a command runs",
		);
	});

	it("asks which writes sandbox-runtime would make once the sandbox has opened, under the home directory it finds then", async () => {
		// Neither home lies in the temporary folder, whose denial would cover both.
		vi.stubEnv("TMPDIR", join(root, "scratch"));
		const later = join(root, "later");
		const logs = join(later, ".npm", "_logs");
		mkdirSync(logs, { recursive: true });
		const sandbox = new FakeSandbox();
		let open = () => {};
		sandbox.openGate = new Promise((resolve) => {
			open = resolve;
		});
		const { found, spawns } = adapter([logs], { sandbox });
		expect(await found.unavailable(recipe)).toBeUndefined();
		const command = found.start(request(), () => {});
		await tick();
		vi.stubEnv("HOME", later);
		open();
		await tick();
		expect(sandbox.calls).not.toContain("wrap");
		expect(spawns).toEqual([]);
		await expect(command.wait()).rejects.toThrow(
			`sandbox-runtime would make ${logs} and ${join(later, ".claude", "debug")} writable`,
		);
	});

	it.each([
		["", false, undefined],
		[", and says so when its session will not close", true, "close failed"],
	])("closes the session of a command it refused and removes its scratch%s", async (_, failClose, message) => {
		mkdirSync(join(host.home, ".npm", "_logs"), { recursive: true });
		const sandbox = new FakeSandbox();
		sandbox.failClose = failClose;
		const { found } = adapter(["~/.npm/_logs"], { sandbox });
		expect(await found.unavailable(recipe)).toBeUndefined();
		const command = found.start(request(), () => {});
		await rejection(command.wait(), WorkspaceError);
		if (message === undefined) await command.end();
		else expect(await rejection(command.end(), Error)).toMatchObject({ message });
		expect(sandbox.calls).toEqual(["open", "close"]);
		expect(readdirSync(join(root, "scratch"))).toEqual([]);
	});

	it("opens a directory sandbox-runtime would make writable only under another home of the user's, where it makes none", async () => {
		const other = join(root, "other");
		const logs = join(other, ".npm", "_logs");
		mkdirSync(logs, { recursive: true });
		host = { ...host, otherHomes: [other] };
		const { found, sandbox } = adapter([logs]);
		expect(await found.unavailable(recipe)).toBeUndefined();
		found.start(request(), () => {});
		await tick();
		expect(sandbox.policies[0]!.read).toContain(logs);
	});

	it("denies a directory sandbox-runtime would make writable that is there during the wrap and gone after it", async () => {
		const sandbox = new FakeSandbox();
		const logs = join(host.home, ".npm", "_logs");
		sandbox.onWrap = () => {
			mkdirSync(logs, { recursive: true });
			rmSync(logs, { recursive: true });
			return undefined;
		};
		const { found } = adapter(undefined, { sandbox });
		expect(await found.unavailable(recipe)).toBeUndefined();
		found.start(request(), () => {});
		await tick();
		const last = sandbox.policies.at(-1)!;
		expect([...last.deny, ...last.denyWrite]).toContain(logs);
	});

	it("releases each wrap it made once its command ends", async () => {
		const sandbox = new FakeSandbox();
		sandbox.onWrap = () => {
			mkdirSync(join(host.home, ".npm", "_logs"), { recursive: true });
			return undefined;
		};
		const { found, child } = adapter(undefined, { sandbox });
		child.dies = true;
		expect(await found.unavailable(recipe)).toBeUndefined();
		const command = found.start(request(), () => {});
		await tick();
		child.marker.write("s");
		await tick();
		await command.end();
		const count = (call: string) => sandbox.calls.filter((made) => made === call).length;
		expect(count("cleanup")).toBe(count("wrap"));
	});

	it("removes the scratch it made when it cannot build the command", async () => {
		const { found } = adapter();
		expect(await found.unavailable(recipe)).toBeUndefined();
		const real = vi.mocked(lstatSync).getMockImplementation()!;
		vi.mocked(lstatSync).mockImplementation(((path, options) => {
			if (path === `/private${sandboxWorkspaceSettings.shared}`) throw new Error("EACCES: permission denied");
			return real(path, options);
		}) as typeof lstatSync);
		try {
			expect(() => found.start(request(), () => {})).toThrow("EACCES: permission denied");
		} finally {
			vi.mocked(lstatSync).mockReset();
		}
		expect(readdirSync(join(root, "scratch"))).toEqual([]);
	});

	it("removes the scratch it made when it cannot make the command's home in it", async () => {
		const { found } = adapter();
		expect(await found.unavailable(recipe)).toBeUndefined();
		const real = vi.mocked(mkdirSync).getMockImplementation()!;
		vi.mocked(mkdirSync).mockImplementation(((path, options) => {
			if (String(path).endsWith(`${sep}home`) && String(path).includes("melian-sandbox-"))
				throw new Error("ENOSPC: no space left on device");
			return real(path, options);
		}) as typeof mkdirSync);
		try {
			expect(() => found.start(request(), () => {})).toThrow("ENOSPC: no space left on device");
		} finally {
			vi.mocked(mkdirSync).mockReset();
		}
		expect(readdirSync(join(root, "scratch"))).toEqual([]);
	});

	it("denies writes to sandbox-runtime's /private spelling of its shared directory, where it exists", async () => {
		const shared = `/private${sandboxWorkspaceSettings.shared}`;
		const real = vi.mocked(lstatSync).getMockImplementation()!;
		vi.mocked(lstatSync).mockImplementation(((path, options) =>
			path === shared ? real(root, options) : real(path, options)) as typeof lstatSync);
		try {
			const { sandbox } = await started();
			expect(sandbox.policies[0]!.denyWrite).toEqual(["/tmp/claude", shared]);
		} finally {
			vi.mocked(lstatSync).mockReset();
		}
	});

	it("starts with a fixed PATH and LANG when Melian has none", async () => {
		host = { ...host, env: {} };
		const { spawns } = await started();
		expect(spawns[0]!.env).toEqual({ PATH: "/usr/bin:/bin", LANG: "C.UTF-8" });
	});

	it("hands on output only once the marker says the command started, in the order it arrived", async () => {
		const { child, command, output } = await started();
		child.err.write("early");
		child.out.write(" out");
		await tick();
		expect(output).toEqual([]);
		child.marker.write("s");
		await tick();
		child.out.write(" late");
		child.marker.write("s");
		await tick();
		child.exit(3);
		expect(await command.wait()).toEqual({ exitCode: 3, signal: null });
		expect(output).toEqual(["early", " out", " late"]);
		expect([child.out.destroyed, child.err.destroyed, child.marker.destroyed]).toEqual([true, true, true]);
	});

	it("reads output a started command wrote before it exited, though its pipes deliver it after the exit", async () => {
		const made = adapter(["~/tools"], { grace: 60_000 });
		await made.found.unavailable(recipe);
		const output: string[] = [];
		const command = made.found.start(request(), (chunk) => output.push(chunk.toString()));
		await tick();
		made.child.marker.end("s");
		await tick();
		made.child.exitCode = 0;
		made.child.emit("exit", 0, null);
		await tick();
		made.child.out.end("tail");
		made.child.err.end(" trailer");
		expect(await command.wait()).toEqual({ exitCode: 0, signal: null });
		expect(output.join("")).toBe("tail trailer");
	});

	it("stops waiting for a started command's output a grace period after it exited, when a pipe never closes", async () => {
		const { child, command, output } = await started();
		child.marker.end("s");
		await tick();
		child.exitCode = 0;
		child.emit("exit", 0, null);
		const begun = Date.now();
		expect(await command.wait()).toEqual({ exitCode: 0, signal: null });
		expect(Date.now() - begun).toBeGreaterThanOrEqual(40);
		child.out.write("late");
		await tick();
		expect(output).toEqual([]);
	});

	it("reads a marker that arrives after the exit, and keeps none of the output past the largest limit", async () => {
		const { child, command, output } = await started();
		const big = Buffer.alloc(16_777_216, "a");
		child.out.write(big);
		await tick();
		child.out.write("dropped");
		await tick();
		child.exitCode = 0;
		child.emit("exit", 0, null);
		child.marker.end("s");
		expect(await command.wait()).toEqual({ exitCode: 0, signal: null });
		expect(output.join("").length).toBe(big.length + "dropped".length);
		const more = await started();
		more.child.out.write(Buffer.alloc(16_777_217, "a"));
		await tick();
		more.child.out.write("dropped");
		await tick();
		more.child.marker.write("s");
		await tick();
		expect(more.output.join("").length).toBe(16_777_217);
	});

	it("rejects a command that never started, with the sandbox's text, cut", async () => {
		const { child, command } = await started();
		child.err.write(`bwrap: no${"x".repeat(70_000)}`);
		await tick();
		child.exit(1);
		const error = await rejection(command.wait(), WorkspaceError);
		expect(error.code).toBe("unavailable");
		expect(error.message).toBe(`the command never started: bwrap: no${"x".repeat(65_536 - 9)}`);
		const quiet = await started();
		quiet.child.err.write(" \n");
		await tick();
		quiet.child.exit(1);
		expect(await rejection(quiet.command.wait(), WorkspaceError)).toMatchObject({
			message: "the command never started",
		});
	});

	it("names the Ubuntu defences that stopped a command, with the commands that lift them", async () => {
		const fs = await vi.importActual<typeof nodeFs>("node:fs");
		vi.mocked(readFileSync).mockImplementation(((path: string, ...rest: [never]) =>
			path === "/proc/sys/kernel/apparmor_restrict_unprivileged_userns"
				? "0\n"
				: fs.readFileSync(path, ...rest)) as typeof readFileSync);
		vi.mocked(existsSync).mockImplementation(
			(path) => path === "/etc/apparmor.d/bwrap-userns-restrict" || fs.existsSync(path),
		);
		try {
			const { child, command } = await started();
			const text =
				"apply-seccomp: write /proc/self/setgroups (nested userns is capability-restricted; caller must provide CAP_SYS_ADMIN): Permission denied";
			child.err.write(`${text}\n`);
			await tick();
			child.exit(1);
			const error = await rejection(command.wait(), WorkspaceError);
			expect(error.plain).toMatch(
				/^the command never started: apply-seccomp: .* `sudo apparmor_parser -R \/etc\/apparmor\.d\/bwrap-userns-restrict` unloads it\. /,
			);
			expect(error.plain).not.toContain("sysctl");
		} finally {
			vi.mocked(readFileSync).mockImplementation(fs.readFileSync);
			vi.mocked(existsSync).mockImplementation(fs.existsSync);
		}
	});

	it("waits a grace period for a marker whose pipe never closes, then reads the command as never started", async () => {
		const { child, command } = await started();
		child.exitCode = 1;
		child.emit("exit", 1, null);
		const begun = Date.now();
		expect(await rejection(command.wait(), WorkspaceError)).toMatchObject({ message: "the command never started" });
		expect(Date.now() - begun).toBeGreaterThanOrEqual(40);
	});

	it("waits the settings' grace period for a marker when it is given none", async () => {
		const settings = sandboxWorkspaceSettings as { grace: number };
		const grace = settings.grace;
		settings.grace = 150;
		try {
			const child = new FakeProcess();
			const found = SandboxAdapter.find(["~/tools"], {
				platform: "linux",
				[hostSeam]: { host, uid: 1 },
				sandbox: new FakeSandbox(),
				listed: [],
				spawn: () => child,
				scratch: join(root, "scratch"),
			});
			expect(await found.unavailable(recipe)).toBeUndefined();
			const command = found.start(request(), () => {});
			await tick();
			child.exitCode = 1;
			child.emit("exit", 1, null);
			const begun = Date.now();
			expect(await rejection(command.wait(), WorkspaceError)).toMatchObject({
				message: "the command never started",
			});
			const waited = Date.now() - begun;
			expect(waited).toBeGreaterThanOrEqual(140);
			expect(waited).toBeLessThan(1_000);
		} finally {
			settings.grace = grace;
		}
	});

	it("reads the command as never started as soon as the marker's pipe closes, not after the grace period", async () => {
		const made = adapter(["~/tools"], { grace: 60_000 });
		await made.found.unavailable(recipe);
		const command = made.found.start(request(), () => {});
		await tick();
		made.child.exit(1);
		expect(await rejection(command.wait(), WorkspaceError)).toMatchObject({ message: "the command never started" });
	});

	it("starts the wrapped argv itself, with the marker on fd 3 and only the environment it was given", async () => {
		// A shell stands in for the sandbox; the command exits on its own, and nothing ends it.
		const sandbox = new FakeSandbox();
		sandbox.wrap = async (command) => ["/bin/sh", "-c", command];
		const found = SandboxAdapter.find(["~/tools"], {
			platform: "linux",
			[hostSeam]: { host: { ...host, env: { ...host.env, CANARY: "leaked" } }, uid: 1 },
			sandbox,
			scratch: join(root, "scratch"),
			listed: [],
		});
		await found.unavailable(recipe);
		mkdirSync(join(root, "copy"));
		const output: string[] = [];
		const command = found.start(request({ command: 'printf "%s|%s|%s" "$PATH" "$LANG" "$CANARY"' }), (chunk) =>
			output.push(chunk.toString()),
		);
		expect(await command.wait()).toEqual({ exitCode: 0, signal: null });
		expect(output.join("")).toBe("/p|L|");
	});

	it("runs in a directory, and with a scratch, whose paths hold an apostrophe", async () => {
		const sandbox = new FakeSandbox();
		sandbox.wrap = async (command) => ["/bin/sh", "-c", command];
		const scratch = join(root, "it's scratch");
		mkdirSync(scratch);
		const found = SandboxAdapter.find(["~/tools"], {
			platform: "linux",
			[hostSeam]: { host, uid: 1 },
			sandbox,
			scratch,
			listed: [],
		});
		await found.unavailable(recipe);
		const directory = join(root, "it's copy");
		mkdirSync(directory);
		const output: string[] = [];
		const command = found.start(
			request({ directory, command: 'printf "%s|%s|%s" "$PWD" "$HOME" "$TMPDIR"' }),
			(chunk) => output.push(chunk.toString()),
		);
		expect(await command.wait()).toEqual({ exitCode: 0, signal: null });
		const [pwd, home, tmp] = output.join("").split("|");
		expect(pwd).toBe(directory);
		expect(dirname(home!)).toBe(dirname(tmp!));
		expect(home!.startsWith(`${scratch}/`)).toBe(true);
		expect([home!.slice(dirname(home!).length), tmp!.slice(dirname(tmp!).length)]).toEqual(["/home", "/tmp"]);
	});

	it("reads the exit of a started command at once, though its pipes closed before it", async () => {
		const made = adapter(["~/tools"], { grace: 60_000 });
		await made.found.unavailable(recipe);
		const command = made.found.start(request(), () => {});
		await tick();
		made.child.marker.end("s");
		made.child.out.end();
		made.child.err.end();
		await new Promise((resolve) => made.child.marker.once("close", resolve));
		made.child.exitCode = 0;
		made.child.emit("exit", 0, null);
		expect(await command.wait()).toEqual({ exitCode: 0, signal: null });
	});

	it("rejects a sandbox that failed to start", async () => {
		const { child, command } = await started();
		child.emit("error", new Error("ENOENT"));
		expect(await rejection(command.wait(), WorkspaceError)).toMatchObject({
			code: "unavailable",
			message: "the sandbox did not start: ENOENT",
		});
	});

	it.each([
		["a wrap", "failWrap", ["open", "wrap", "close"]],
		["an open", "failOpen", ["open"]],
	] as const)("rejects %s that failed, closing only a session it opened", async (_, flag, calls) => {
		const sandbox = new FakeSandbox();
		sandbox[flag] = true;
		const { found } = adapter(["~/tools"], { sandbox });
		await found.unavailable(recipe);
		const command = found.start(request(), () => {});
		expect(await rejection(command.wait(), WorkspaceError)).toMatchObject({
			code: "unavailable",
			message: `the sandbox did not start: ${flag === "failWrap" ? "wrap" : "open"} failed`,
			cause: new Error(`${flag === "failWrap" ? "wrap" : "open"} failed`),
		});
		await command.end();
		await tick();
		expect(sandbox.calls).toEqual(calls);
	});

	it.each([
		["its session will not close", "failClose", "close failed"],
		["its wrap's cleanup throws", "failCleanup", "cleanup failed"],
	] as const)("says so when a sandbox whose start failed is released and %s", async (_, flag, message) => {
		const sandbox = new FakeSandbox();
		sandbox[flag] = true;
		const found = SandboxAdapter.find(["~/tools"], {
			platform: "linux",
			[hostSeam]: { host, uid: 1 },
			sandbox,
			listed: [],
			scratch: join(root, "scratch"),
			spawn: () => {
				throw new Error("spawn EAGAIN");
			},
		});
		await found.unavailable(recipe);
		const command = found.start(request(), () => {});
		await rejection(command.wait(), WorkspaceError);
		expect(await rejection(command.end(), Error)).toMatchObject({ message });
		expect(sandbox.calls).toEqual(["open", "wrap", "cleanup", "close"]);
		expect(readdirSync(join(root, "scratch"))).toEqual([]);
	});
});

describe("ending a command", () => {
	async function running(dies = true) {
		const made = adapter();
		made.child.dies = dies;
		await made.found.unavailable(recipe);
		const command = made.found.start(request(), () => {});
		await tick();
		made.child.marker.write("s");
		await tick();
		const scratch = made.sandbox.policies[0]!.write[1]!;
		return { ...made, command, scratch };
	}

	it("kills a running sandbox by its own process, closes the session and removes the scratch, once", async () => {
		const { child, command, sandbox, scratch } = await running();
		await Promise.all([command.end(), command.end()]);
		expect(child.kills).toEqual(["SIGKILL"]);
		expect(await command.wait()).toEqual({ exitCode: null, signal: "SIGKILL" });
		expect(sandbox.calls).toEqual(["open", "wrap", "cleanup", "close"]);
		expect(existsSync(scratch)).toBe(false);
	});

	it("sends no kill to a sandbox that has exited", async () => {
		const { child, command, sandbox, scratch } = await running();
		child.exit(0);
		await command.end();
		expect(child.kills).toEqual([]);
		expect(sandbox.calls).toEqual(["open", "wrap", "cleanup", "close"]);
		expect(existsSync(scratch)).toBe(false);
	});

	it("sends no kill to a sandbox a signal ended", async () => {
		const { child, command } = await running();
		child.exit(null, "SIGTERM");
		await command.end();
		expect(child.kills).toEqual([]);
	});

	it("ends a command whose scratch is already gone", async () => {
		const { command, scratch } = await running();
		rmSync(scratch, { recursive: true });
		await command.end();
		expect(existsSync(scratch)).toBe(false);
	});

	it("ends a command whose sandbox never opens, without waiting for it", async () => {
		const sandbox = new FakeSandbox();
		sandbox.openGate = new Promise(() => {});
		const { found, spawns } = adapter(["~/tools"], { sandbox });
		await found.unavailable(recipe);
		const command = found.start(request(), () => {});
		await tick();
		await command.end();
		expect(await rejection(command.wait(), WorkspaceError)).toMatchObject({
			code: "unavailable",
			message: "the sandbox did not start: the command ended before its sandbox started",
		});
		expect(sandbox.calls).toEqual(["open"]);
		expect(spawns).toEqual([]);
		expect(readdirSync(join(root, "scratch"))).toEqual([]);
	});

	it.each([
		["opens", "openGate"],
		["wraps", "wrapGate"],
	] as const)(
		"cleans up and closes a sandbox that %s after its command ended, and starts nothing",
		async (_, gate) => {
			const sandbox = new FakeSandbox();
			let release = () => {};
			sandbox[gate] = new Promise((resolve) => {
				release = resolve;
			});
			const { found, spawns } = adapter(["~/tools"], { sandbox });
			await found.unavailable(recipe);
			const command = found.start(request(), () => {});
			await tick();
			await command.end();
			release();
			for (let turn = 0; turn < 5; turn++) await tick();
			expect(sandbox.calls).toEqual(["open", "wrap", "cleanup", "close"]);
			expect(spawns).toEqual([]);
		},
	);

	it("cleans up and closes a sandbox whose start threw, and removes the scratch", async () => {
		const sandbox = new FakeSandbox();
		const found = SandboxAdapter.find(["~/tools"], {
			platform: "linux",
			[hostSeam]: { host, uid: 1 },
			sandbox,
			listed: [],
			scratch: join(root, "scratch"),
			spawn: () => {
				throw new Error("spawn EAGAIN");
			},
		});
		await found.unavailable(recipe);
		const command = found.start(request(), () => {});
		expect(await rejection(command.wait(), WorkspaceError)).toMatchObject({
			message: "the sandbox did not start: spawn EAGAIN",
		});
		await command.end();
		await tick();
		expect(sandbox.calls).toEqual(["open", "wrap", "cleanup", "close"]);
		expect(readdirSync(join(root, "scratch"))).toEqual([]);
	});

	it("reports a sandbox that ran out of file descriptors as not started, as Node's spawn leaves it", async () => {
		const sandbox = new FakeSandbox();
		const found = SandboxAdapter.find(["~/tools"], {
			platform: "linux",
			[hostSeam]: { host, uid: 1 },
			sandbox,
			listed: [],
			scratch: join(root, "scratch"),
			// At the file limit, Node's spawn returns before it makes the pipes and emits the error on the next tick.
			spawn: () => {
				const child = Object.assign(new EventEmitter(), {
					stdio: undefined,
					exitCode: null as number | null,
					signalCode: null,
					kill: () => false,
				});
				process.nextTick(() => {
					child.exitCode = -24;
					child.emit("error", new Error("spawn bwrap EMFILE"));
				});
				return child as unknown as SandboxProcess;
			},
		});
		await found.unavailable(recipe);
		const command = found.start(request(), () => {});
		expect(await rejection(command.wait(), WorkspaceError)).toMatchObject({
			code: "unavailable",
			message: "the sandbox did not start: spawn bwrap EMFILE",
		});
		await command.end();
		await tick();
		expect(sandbox.calls).toEqual(["open", "wrap", "cleanup", "close"]);
	});

	it.each([
		["its cleanup throws", "failCleanup", "cleanup failed"],
		["its session will not close", "failClose", "close failed"],
	] as const)("closes the session and removes the scratch when %s, and says so", async (_, flag, message) => {
		const { command, sandbox, scratch } = await running();
		sandbox[flag] = true;
		expect(await rejection(command.end(), Error)).toMatchObject({ message });
		expect(sandbox.calls).toEqual(["open", "wrap", "cleanup", "close"]);
		expect(existsSync(scratch)).toBe(false);
	});

	it("says so when the scratch cannot be removed", async () => {
		const { command, sandbox, scratch } = await running();
		const at = vi
			.spyOn(WorkspaceTree, "at")
			.mockReturnValue({ remove: async () => ({ removed: false, leftover: scratch, reason: "EBUSY" }) } as never);
		try {
			expect(await rejection(command.end(), Error)).toMatchObject({
				message: `Melian could not remove ${scratch}: EBUSY`,
			});
		} finally {
			at.mockRestore();
		}
		expect(sandbox.calls).toEqual(["open", "wrap", "cleanup", "close"]);
	});

	it("removes a scratch the command made deeper than a path can name", async () => {
		const { command, scratch } = await running();
		const deepen = `const { mkdirSync } = require("node:fs"); for (let i = 0; i < 30; i++) { mkdirSync("${"d".repeat(200)}"); process.chdir("${"d".repeat(200)}"); }`;
		execFileSync(process.execPath, ["-e", deepen], { cwd: join(scratch, "tmp") });
		await command.end();
		expect(existsSync(scratch)).toBe(false);
	});

	it("removes a scratch the command left a directory of mode 000 in", async (context) => {
		if (process.getuid?.() === 0) {
			process.stderr.write("skipped: root removes a mode-000 directory's entries whatever its mode\n");
			return context.skip();
		}
		const { command, scratch } = await running();
		mkdirSync(join(scratch, "home", "locked"));
		writeFileSync(join(scratch, "home", "locked", "file"), "x");
		chmodSync(join(scratch, "home", "locked"), 0);
		await command.end();
		expect(existsSync(scratch)).toBe(false);
	});

	it("kills again until the sandbox exits, and says so when it never does", async () => {
		const { child, command, sandbox, scratch } = await running(false);
		const error = await rejection(command.end(), Error);
		expect(error.message).toBe("the sandbox did not exit after 3 kills");
		expect(child.kills).toEqual(["SIGKILL", "SIGKILL", "SIGKILL"]);
		expect(sandbox.calls).toEqual(["open", "wrap"]);
		expect(existsSync(scratch)).toBe(true);
	});

	it("does not take a kill that failed for an exit", async () => {
		const { child, command, sandbox } = await running(false);
		// Node emits "error" on a child whose kill failed, and the child goes on running.
		child.kill = (signal) => {
			child.kills.push(signal);
			if (child.kills.length === 1) child.emit("error", new Error("kill EPERM"));
			return false;
		};
		const error = await rejection(command.end(), Error);
		expect(error.message).toBe("the sandbox did not exit after 3 kills");
		expect(sandbox.calls).toEqual(["open", "wrap"]);
	});

	it("kills again after every kill that failed", async () => {
		const { child, command, sandbox, scratch } = await running(false);
		child.kill = (signal) => {
			child.kills.push(signal);
			child.emit("error", new Error("kill EPERM"));
			return false;
		};
		expect(await rejection(command.end(), Error)).toMatchObject({
			message: "the sandbox did not exit after 3 kills",
		});
		expect(child.kills).toEqual(["SIGKILL", "SIGKILL", "SIGKILL"]);
		expect(sandbox.calls).toEqual(["open", "wrap"]);
		expect(existsSync(scratch)).toBe(true);
	});

	it("kills again after a kill that threw, and ends the command once the next one stops the sandbox", async () => {
		const { child, command, sandbox, scratch } = await running(false);
		child.kill = (signal) => {
			child.kills.push(signal);
			if (child.kills.length === 1) throw new Error("kill EPERM");
			child.exit(null, signal);
			return true;
		};
		await command.end();
		expect(child.kills).toEqual(["SIGKILL", "SIGKILL"]);
		expect(sandbox.calls).toEqual(["open", "wrap", "cleanup", "close"]);
		expect(existsSync(scratch)).toBe(false);
	});

	it("reads an exit that comes after the second kill", async () => {
		const { child, command } = await running(false);
		const ending = command.end();
		await new Promise((resolve) => setTimeout(resolve, 70));
		child.exit(null, "SIGKILL");
		await ending;
		expect(child.kills).toEqual(["SIGKILL", "SIGKILL"]);
	});
});
