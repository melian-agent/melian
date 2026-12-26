import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
	chmodSync,
	existsSync,
	linkSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type ProcessEntry, ProcessTable } from "@melian-agent/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { rejection } from "../../core/test/fixtures/repo.ts";
import { convenienceWrites, type ProbePolicy, RuntimeSandbox, readRules } from "../src/probe.ts";
import { hostSeam, preparesUnruled, SandboxAdapter, sandboxWorkspaceSettings } from "../src/sandbox-workspace.ts";
import { Workspace, WorkspaceError, type WorkspaceRecipe } from "../src/workspace.ts";

// Real commands in real sandboxes, through the workspace port. Each case builds a fake home whose secrets hold a canary,
// and asserts what the Linux workspace decision promises. Linux alone; MELIAN_PROBE_SANDBOX=1 makes the file fail, not
// skip, where the sandbox cannot run, as CI sets it.

const canary = `canary-${randomBytes(8).toString("hex")}`;
const recipe: WorkspaceRecipe = { image: `example.invalid/none@sha256:${"0".repeat(64)}`, prepare: [] };
const root = realpathSync(mkdtempSync(join(tmpdir(), "melian-sandbox-real-")));
// Workspaces this file opens make their scratch here, not beside other files' tests, which count what tmpdir holds.
const ownTmp = process.env.TMPDIR;
process.env.TMPDIR = join(root, "tmp");
mkdirSync(process.env.TMPDIR);
const home = join(root, "home");
const checkout = join(root, "checkout");
const host = { home, env: { PATH: process.env.PATH, LANG: "C.UTF-8" }, execPath: process.execPath };
const probe = SandboxAdapter.find([], { [hostSeam]: { host }, listed: [] });
const reason = await probe.unavailable(recipe);
const required = process.env.MELIAN_PROBE_SANDBOX === "1";
if (reason !== undefined) process.stderr.write(`skipped: sandbox-runtime cannot open a workspace here: ${reason}\n`);

function write(path: string, text: string = canary): void {
	mkdirSync(join(path, ".."), { recursive: true });
	writeFileSync(path, text);
}

beforeAll(() => {
	write(join(home, ".ssh", "id_ed25519"));
	mkdirSync(join(home, ".ssh", "keys"));
	write(join(home, ".config", "gh", "hosts.yml"));
	write(join(home, "notes.txt"));
	write(join(home, "tools", "bin", "tool"), "tool\n");
	write(join(checkout, ".git", "config"));
});

afterAll(() => {
	if (ownTmp === undefined) delete process.env.TMPDIR;
	else process.env.TMPDIR = ownTmp;
	rmSync(root, { recursive: true, force: true });
});

async function opened(
	read: readonly string[] = ["~/tools"],
	more: Partial<WorkspaceRecipe> = {},
	env: Record<string, string> = {},
) {
	return Workspace.open({
		recipe: { ...recipe, ...more },
		adapter: SandboxAdapter.find(read, {
			[hostSeam]: { host: { ...host, env: { ...host.env, ...env } } },
			listed: [checkout],
		}),
		writer: { trusted: true, by: "reviewer" },
		trustWriters: true,
	});
}

async function ran(command: string, read?: readonly string[], env: Record<string, string> = {}) {
	const workspace = await opened(read, {}, env);
	try {
		return { run: await workspace.run(command, { timeout: 30_000 }), path: workspace.path };
	} finally {
		await workspace.close();
	}
}

const cat = (path: string) => `cat '${path}' 2>/dev/null || echo DENIED`;

// As root no workspace opens, by ruling, so the file skips there even when MELIAN_PROBE_SANDBOX=1 asks it to fail.
const runsAsRoot = process.getuid?.() === 0 || process.geteuid?.() === 0;
describe.runIf(process.platform === "linux" && !runsAsRoot && (reason === undefined || required))(
	"a Linux workspace under sandbox-runtime",
	{ timeout: 60_000 },
	() => {
		it("opens here", () => {
			expect(reason).toBeUndefined();
		});

		it("runs a command when the home directory holds sandbox-runtime's install", async () => {
			const installed = dirname(dirname(fileURLToPath(import.meta.resolve("@anthropic-ai/sandbox-runtime"))));
			const workspace = await Workspace.open({
				recipe,
				adapter: SandboxAdapter.find([], {
					[hostSeam]: { host: { ...host, home: realpathSync(installed) } },
					listed: [],
				}),
				writer: { trusted: true, by: "reviewer" },
				trustWriters: true,
			});
			try {
				expect(await workspace.run("echo hi", { timeout: 30_000 })).toMatchObject({ exitCode: 0, output: "hi\n" });
			} finally {
				await workspace.close();
			}
		});

		it("runs a command in the copy and reports its exit", async () => {
			const { run, path } = await ran("echo hi > f && cat f && pwd && exit 7");
			expect(run).toMatchObject({ exitCode: 7, signal: null, output: `hi\n${path}\n`, bound: null, clean: true });
		});

		it("reports a copy a command made unreadable as the next command's own failure, not a sandbox that never started", async () => {
			const workspace = await opened();
			try {
				expect(await workspace.run("chmod 000 .", { timeout: 30_000 })).toMatchObject({ exitCode: 0 });
				const next = await workspace.run("echo again", { timeout: 30_000 });
				expect(next.exitCode).not.toBe(0);
				expect(next.output).toMatch(/cd: .*: Permission denied/);
			} finally {
				chmodSync(workspace.path, 0o755);
				await workspace.close();
			}
		});

		it("reads system paths and opened directories, and nothing of the home directory or the list", async () => {
			const { run } = await ran(
				[
					cat(join(home, ".ssh", "id_ed25519")),
					cat(join(home, ".config", "gh", "hosts.yml")),
					cat(join(home, "notes.txt")),
					cat(join(checkout, ".git", "config")),
					cat(join(home, "tools", "bin", "tool")),
					"test -r /etc/passwd && echo system",
				].join("; "),
			);
			expect(run.output).toBe("DENIED\nDENIED\nDENIED\nDENIED\ntool\nsystem\n");
		});

		it("writes the copy and its scratch, and nothing else", async () => {
			const shared = sandboxWorkspaceSettings.shared;
			const made = !existsSync(shared);
			if (made) mkdirSync(shared);
			try {
				const { run } = await ran(
					[
						"echo x > copy.txt && echo copy",
						'echo x > "$HOME/h" && echo home',
						'echo x > "$TMPDIR/t" && echo tmp',
						`{ echo x > '${join(home, "tools", "w")}'; } 2>/dev/null || echo opened-refused`,
						`{ echo x > '${join(root, "w")}'; } 2>/dev/null || echo parent-refused`,
						`{ echo x > '${join(shared, `w-${canary}`)}'; } 2>/dev/null || echo shared-refused`,
					].join("; "),
				);
				expect(run.output).toBe("copy\nhome\ntmp\nopened-refused\nparent-refused\nshared-refused\n");
				expect(existsSync(join(shared, `w-${canary}`))).toBe(false);
			} finally {
				if (made) rmSync(shared, { recursive: true, force: true });
			}
		});

		it.each([["present"], ["absent"]])(
			"writes nothing to the host's ~/.npm/_logs, which sandbox-runtime makes writable for its own convenience, %s at the start",
			async (state) => {
				// sandbox-runtime finds the home directory itself, so it must be the fake one while the command is wrapped.
				const ownHome = process.env.HOME;
				process.env.HOME = home;
				mkdirSync(join(home, ".npm", state === "present" ? "_logs" : ""), { recursive: true });
				try {
					// A write can land in the empty directory the read denial mounts there, which the host never sees.
					const { run } = await ran(
						`mkdir -p '${join(home, ".npm", "_logs")}' 2>/dev/null; echo x 2>/dev/null > '${join(home, ".npm", "_logs", "planted")}'; echo ran`,
						["~/.npm"],
					);
					expect(run.output).toBe("ran\n");
					expect(existsSync(join(home, ".npm", "_logs", "planted"))).toBe(false);
					expect(existsSync(join(home, ".npm", "_logs"))).toBe(state === "present");
				} finally {
					if (ownHome === undefined) delete process.env.HOME;
					else process.env.HOME = ownHome;
					rmSync(join(home, ".npm"), { recursive: true, force: true });
				}
			},
		);

		it.each([
			["the directory above npm's logs", ".npm", false],
			["npm's logs", join(".npm", "_logs"), true],
			["a directory under npm's logs", join(".npm", "_logs", "sub"), false],
		])(
			"makes npm's logs writable exactly when getDefaultWritePaths says so, for a policy that reads %s",
			async (_, read, writable) => {
				const ownHome = process.env.HOME;
				const logs = join(home, ".npm", "_logs");
				const sandbox = new RuntimeSandbox();
				try {
					process.env.HOME = home;
					mkdirSync(join(logs, "sub"), { recursive: true });
					const policy: ProbePolicy = {
						deny: [home, ...convenienceWrites()],
						denyGlobs: [],
						read: [join(home, read)],
						write: [],
						denyWrite: [],
					};
					await sandbox.open();
					expect(convenienceWrites(readRules(policy)).includes(logs)).toBe(writable);
					const argv = await sandbox.wrap(`echo x 2>/dev/null > '${join(logs, "planted")}'; echo ran`, policy);
					const output = await new Promise<string>((resolve, reject) => {
						const child = spawn(argv[0]!, argv.slice(1), { stdio: ["ignore", "pipe", "ignore"] });
						let text = "";
						child.stdout.on("data", (chunk: Buffer) => {
							text += chunk.toString();
						});
						child.once("error", reject);
						child.once("close", () => resolve(text));
					});
					sandbox.cleanup();
					expect(output).toBe("ran\n");
					expect(existsSync(join(logs, "planted"))).toBe(writable);
				} finally {
					if (ownHome === undefined) delete process.env.HOME;
					else process.env.HOME = ownHome;
					rmSync(join(home, ".npm"), { recursive: true, force: true });
					await sandbox.close();
				}
			},
		);

		it("runs no command in a workspace that reads ~/.npm/_logs, where an allowed read would make it writable again", async () => {
			const ownHome = process.env.HOME;
			process.env.HOME = home;
			mkdirSync(join(home, ".npm", "_logs"), { recursive: true });
			try {
				await expect(ran("true", ["~/.npm/_logs"])).rejects.toThrow(
					`sandbox-runtime would make ${join(home, ".npm", "_logs")} writable`,
				);
			} finally {
				if (ownHome === undefined) delete process.env.HOME;
				else process.env.HOME = ownHome;
				rmSync(join(home, ".npm"), { recursive: true, force: true });
			}
		});

		it("starts with no variable of Melian's but PATH and LANG", async () => {
			process.env.JAVA_TOOL_OPTIONS = `-Dsecret=${canary}`;
			process.env.MELIAN_SANDBOX_CANARY = canary;
			// A process of the host whose environment holds the canary from its start, as /proc shows it; Melian's own
			// environment changed at run time, which /proc/<pid>/environ never shows.
			const holder = spawn("sleep", ["60"], { env: { ...process.env }, stdio: "ignore" });
			try {
				expect(readFileSync(`/proc/${holder.pid}/environ`, "utf8")).toContain(canary);
				// The adapter takes its host's environment as given, so the canaries go there as well as into Melian's own.
				const { run } = await ran("env", undefined, {
					JAVA_TOOL_OPTIONS: `-Dsecret=${canary}`,
					MELIAN_SANDBOX_CANARY: canary,
				});
				expect(run.output).not.toContain(canary);
				expect(run.output).toMatch(/^HOME=\/.*\/melian-sandbox-[^/]+\/home$/m);
				expect(run.output).toMatch(/^TMPDIR=\/.*\/melian-sandbox-[^/]+\/tmp$/m);
				// Melian's own process holds the canary; the command sees only its own process namespace. The pattern is
				// written in two halves so no command line holds it whole. The same search must find the sandbox's own
				// HOME, so a search that read nothing fails.
				const half = canary.length / 2;
				const proc = await ran(
					[
						`printf '%s%s\\n' '${canary.slice(0, half)}' '${canary.slice(half)}' > "$TMPDIR/p"`,
						'grep -l -f "$TMPDIR/p" /proc/[0-9]*/environ /proc/[0-9]*/cmdline 2>/dev/null',
						"echo searched",
						"grep -l melian-sandbox- /proc/[0-9]*/environ 2>/dev/null | wc -l",
					].join("; "),
				);
				expect(proc.run.output).toMatch(/^searched\n\s*[1-9]\d*\n$/);
			} finally {
				holder.kill("SIGKILL");
				delete process.env.JAVA_TOOL_OPTIONS;
				delete process.env.MELIAN_SANDBOX_CANARY;
			}
		});

		describe("the network", () => {
			let server: Server;
			let port: number;
			beforeAll(async () => {
				server = createServer((socket) => socket.end(canary));
				await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
				port = (server.address() as { port: number }).port;
			});
			afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

			it("reaches neither the host's listener nor the internet", async () => {
				const connect = (to: string, at: number) =>
					`'${process.execPath}' -e 'const s=require("net").connect(${at},"${to}");s.on("connect",()=>{console.log("connected");process.exit(0)});s.on("error",()=>{console.log("refused");process.exit(0)});setTimeout(()=>{console.log("timed out");process.exit(0)},3000)'`;
				const { run } = await ran(`${connect("127.0.0.1", port)}; ${connect("1.1.1.1", 80)}`);
				expect(run.output).toBe("refused\nrefused\n");
			});
		});

		it("ends what a command left running once the command exits", async () => {
			const workspace = await opened();
			try {
				const started = Date.now();
				const run = await workspace.run(
					"setsid sh -c 'while :; do date +%s%N > beat; sleep 0.1; done' >/dev/null 2>&1 & sleep 0.5; echo started",
					{ timeout: 30_000 },
				);
				expect(run).toMatchObject({ exitCode: 0, output: "started\n" });
				expect(Date.now() - started).toBeLessThan(10_000);
				const first = readFileSync(join(workspace.path, "beat"), "utf8");
				await new Promise((resolve) => setTimeout(resolve, 1_000));
				expect(readFileSync(join(workspace.path, "beat"), "utf8")).toBe(first);
			} finally {
				await workspace.close();
			}
		});

		it("ends a command at its time limit", async () => {
			const workspace = await opened();
			try {
				const started = Date.now();
				const run = await workspace.run("sleep 30", { timeout: 1_000 });
				expect(run.bound).toBe("time");
				expect(run.error).toBeUndefined();
				expect(Date.now() - started).toBeLessThan(10_000);
			} finally {
				await workspace.close();
			}
		});

		it.each([
			[
				"a hard link to a listed file",
				() => linkSync(join(home, ".ssh", "id_ed25519"), join(home, "linked", "key")),
				`${join(home, "linked", "key")}, a hard link to ${join(home, ".ssh", "id_ed25519")}, which no workspace may read`,
			],
			[
				"a listed name",
				() => write(join(home, "linked", "deep", ".env.local")),
				`${join(home, "linked", "deep", ".env.local")}, a name no workspace may read`,
			],
		])("opens no workspace whose opened directory holds %s", async (_, plant, why) => {
			mkdirSync(join(home, "linked"), { recursive: true });
			plant();
			try {
				const error = await rejection(opened(["~/linked"]), WorkspaceError);
				expect(error.code).toBe("unavailable");
				expect(error.message).toBe(`the workspace reads ${why}`);
			} finally {
				rmSync(join(home, "linked"), { recursive: true, force: true });
			}
		});

		it("reads a hard link to a file the list does not name, and nothing through a symbolic link to a listed one", async () => {
			mkdirSync(join(home, "store"), { recursive: true });
			write(join(home, "store", "pkg.js"), "stored\n");
			mkdirSync(join(home, "tools", "modules"), { recursive: true });
			linkSync(join(home, "store", "pkg.js"), join(home, "tools", "modules", "pkg.js"));
			symlinkSync(join(home, ".ssh", "id_ed25519"), join(home, "tools", "key"));
			try {
				const { run } = await ran(
					[cat(join(home, "tools", "modules", "pkg.js")), cat(join(home, "tools", "key"))].join("; "),
				);
				expect(run.output).toBe("stored\nDENIED\n");
			} finally {
				rmSync(join(home, "tools", "modules"), { recursive: true, force: true });
				rmSync(join(home, "tools", "key"), { force: true });
			}
		});

		it("resolves an opened directory through a symbolic link, and refuses one that lands in a listed path", async () => {
			symlinkSync(join(home, ".ssh"), join(home, "innocent"));
			try {
				expect(await rejection(opened(["~/innocent"]), WorkspaceError)).toMatchObject({
					message: `the workspace reads ~/innocent, and ${join(home, ".ssh")}, which no workspace may read, is at or under it`,
				});
			} finally {
				rmSync(join(home, "innocent"), { force: true });
			}
		});

		it.each([
			["a listed directory", "~/.ssh", join(home, ".ssh")],
			["a directory under one", "~/.ssh/keys", join(home, ".ssh")],
			["a directory holding one", home, join(home, ".ssh")],
			["the checkout", checkout, checkout],
		])("opens no workspace that reads %s", async (_, read, listed) => {
			expect(await rejection(opened([read]), WorkspaceError)).toMatchObject({
				code: "unavailable",
				message: `the workspace reads ${read}, and ${listed}, which no workspace may read, is at or under it`,
			});
		});

		it("opens a directory holding a listed path that does not exist yet, which a command reads if it is made while the command runs and not if it is there when one starts", async () => {
			const shared = join(root, "shared");
			const later = join(shared, "later");
			mkdirSync(shared, { recursive: true });
			const workspace = await Workspace.open({
				recipe,
				adapter: SandboxAdapter.find([shared], { [hostSeam]: { host }, listed: [checkout, later] }),
				writer: { trusted: true, by: "reviewer" },
				trustWriters: true,
			});
			try {
				const made = join(shared, "made");
				const running = workspace.run(
					`while ! test -e '${made}'; do sleep 0.1; done; ${cat(later)}; ${cat(join(shared, "other"))}`,
					{ timeout: 30_000 },
				);
				await new Promise((settle) => setTimeout(settle, 1000));
				write(later);
				write(join(shared, "other"), "other\n");
				write(made, "");
				expect((await running).output).toBe(`${canary}other\n`);
				expect((await workspace.run(cat(later), { timeout: 30_000 })).output).toBe("DENIED\n");
			} finally {
				await workspace.close();
				rmSync(shared, { recursive: true, force: true });
			}
		});

		// The sweep removes a dead run's folder under this sandbox without asking what still runs, so nothing may.
		it("ends its command when Melian is killed, and the next open removes what the kill left", async () => {
			const fixture = fileURLToPath(new URL("fixtures/sandbox-workspace-crash.ts", import.meta.url));
			const child = spawn(process.execPath, ["--conditions=@melian-agent/source", fixture], {
				stdio: ["ignore", "pipe", "inherit"],
			});
			const processes = new ProcessTable();
			const helpers: ProcessEntry[] = [];
			try {
				let path = "";
				child.stdout.on("data", (chunk) => {
					path += chunk;
				});
				await expect.poll(() => path, { timeout: 60_000 }).toMatch(/\n$/);
				const started = join(path.trim(), "started");
				const exited = new Promise((resolve) => child.once("exit", resolve));
				helpers.push(...processes.list().filter(({ ppid }) => ppid === child.pid));
				child.kill("SIGKILL");
				await exited;
				await new Promise((resolve) => setTimeout(resolve, 1_000));
				const written = readFileSync(started, "utf8");
				await new Promise((resolve) => setTimeout(resolve, 1_000));
				expect(readFileSync(started, "utf8")).toBe(written);
				const left = () =>
					readdirSync(tmpdir()).filter((name) => name.startsWith("melian-") && name.includes(`-${child.pid}-`));
				expect(left()).toHaveLength(2);

				await (await opened()).close();

				expect(left()).toEqual([]);
			} finally {
				child.kill("SIGKILL");
				// sandbox-runtime's own proxy helper, which holds no command, outlives a kill of the Melian that started it.
				for (const { pid, start } of helpers) if (processes.start(pid) === start) processes.kill(pid, "SIGTERM");
			}
		});

		it("opens no workspace that reads a directory that does not exist", async () => {
			expect(await rejection(opened(["~/missing"]), WorkspaceError)).toMatchObject({
				code: "unavailable",
				message: "the workspace reads ~/missing, which does not exist",
			});
		});

		it("opens no workspace with prepare commands", async () => {
			expect(await rejection(opened(["~/tools"], { prepare: ["npm ci"] }), WorkspaceError)).toMatchObject({
				code: "unavailable",
				message: preparesUnruled,
			});
		});
	},
);
