import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import dns from "node:dns";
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
import { createServer as createWebServer, type ServerResponse } from "node:http";
import { syncBuiltinESMExports } from "node:module";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { SandboxManager } from "@anthropic-ai/sandbox-runtime";
import { type ProcessEntry, ProcessTable } from "@melian-agent/core";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { unmet } from "../../../test-needs.ts";
import { rejection } from "../../core/test/fixtures/repo.ts";
import { convenienceWrites, type ProbePolicy, RuntimeSandbox, readRules } from "../src/probe.ts";
import { hostSeam, noPrepareHosts, SandboxAdapter, sandboxWorkspaceSettings } from "../src/sandbox-workspace.ts";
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
	hosts: readonly string[] = [],
) {
	return Workspace.open({
		recipe: { ...recipe, ...more },
		adapter: SandboxAdapter.find(read, {
			[hostSeam]: { host: { ...host, env: { ...host.env, ...env } } },
			hosts,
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
describe.runIf(process.platform === "linux" && !runsAsRoot)(
	"a Linux workspace under sandbox-runtime",
	{
		timeout: 60_000,
		tags: ["needs-sandbox", "needs-local-sockets"],
		meta: unmet("needs-sandbox", reason !== undefined && !required),
	},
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

		// The only name of a listener on this machine is one that the policy's key refuses, so the adapter is given it here.
		describe("the hosts of prepare", () => {
			const asked: string[] = [];
			let held: ServerResponse | undefined;
			let port: number;
			const web = createWebServer((request, response) => {
				asked.push(`${request.headers.host} ${request.url}`);
				if (request.url === "/away") {
					response.writeHead(302, { location: `http://other.localhost:${port}/away-from-it` });
					response.end();
				} else if (request.url === "/held") held = response;
				else response.end(canary);
			});
			beforeAll(async () => {
				// A proxy of the machine's own would find each name in place of sandbox-runtime's.
				for (const name of ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"]) vi.stubEnv(name, "");
				await new Promise<void>((resolve) => web.listen(0, "127.0.0.1", resolve));
				port = (web.address() as { port: number }).port;
			});
			afterAll(async () => {
				vi.unstubAllEnvs();
				await new Promise<void>((resolve) => web.close(() => resolve()));
			});
			beforeEach(() => {
				asked.length = 0;
				held = undefined;
			});
			// curl goes around the proxy for this machine's own names unless it is told not to.
			const get = (url: string, more = "") => `{ curl -sS -m 5 --noproxy '' ${more} '${url}' 2>&1 || echo failed; }`;
			const at = (name: string, path: string) => `http://${name}:${port}${path}`;
			// The IDs of the passes given, as a command's proxy address carries them.
			const passes: string[] = [];
			const give = RuntimeSandbox.prototype.pass;
			beforeAll(() => {
				vi.spyOn(RuntimeSandbox.prototype, "pass").mockImplementation(function (this: RuntimeSandbox, hosts) {
					const pass = give.call(this, hosts);
					passes.push(Buffer.from(pass.id).toString("base64"));
					return pass;
				});
			});
			afterAll(() => vi.restoreAllMocks());
			// A shell word: the command's own proxy address with another's ID in place of its own.
			const asPass = (proxy: string, id: string) =>
				`$(echo "${proxy}" | sed 's|//srt[^:]*:|//srt.${encodeURIComponent(id)}:|')`;
			const text = (workspace: Workspace, name: string) => readFileSync(join(workspace.path, name), "utf8");
			const outside = async (command: string) => {
				const sandbox = new RuntimeSandbox();
				await sandbox.open();
				try {
					const policy = { deny: [], denyGlobs: [], read: [], write: [], denyWrite: [] };
					const argv = await sandbox.wrap(command, policy);
					return await new Promise<string>((resolve) => {
						const child = spawn(argv[0]!, argv.slice(1), { stdio: ["ignore", "pipe", "ignore"] });
						let output = "";
						child.stdout.on("data", (chunk: Buffer) => {
							output += chunk.toString();
						});
						child.once("close", () => resolve(output));
					});
				} finally {
					sandbox.cleanup();
					await sandbox.close();
				}
			};

			it("are all that prepare reaches, by name, by address and by a redirect, and nothing after it reaches them", async () => {
				const prepare = [
					`${get(at("localhost", "/named"))} > named`,
					`${get(at("other.localhost", "/other"))} > other`,
					`${get(at("127.0.0.1", "/address"))} > address`,
					`${get(at("localhost", "/away"), "-L")} > away`,
					"env | grep -i '^http_proxy=' | head -1 | cut -d= -f2- > proxy",
				];
				const workspace = await opened([], { prepare }, {}, ["localhost"]);
				try {
					expect(text(workspace, "named")).toBe(canary);
					for (const name of ["other", "address", "away"])
						expect(text(workspace, name)).toContain("blocked by network allowlist");
					expect(asked).toEqual([`localhost:${port} /named`, `localhost:${port} /away`]);
					asked.length = 0;
					// The command that ended reached the host under an ID it could read, and keep.
					expect(text(workspace, "proxy")).toMatch(/^http:\/\/.+@/);
					const later = await workspace.run(
						`${get(at("localhost", "/later"))}; ${get(at("localhost", "/kept"), '--proxy "$(cat proxy)"')}`,
						{ timeout: 30_000 },
					);
					expect(later.output).not.toContain(canary);
					expect(asked).toEqual([]);
				} finally {
					await workspace.close();
				}
			});

			it("are closed to a probe that runs beside prepare", async () => {
				const opening = opened([], { prepare: [`${get(at("localhost", "/held"))} > held`] }, {}, ["localhost"]);
				try {
					await vi.waitFor(() => expect(held).toBeDefined(), { timeout: 20_000 });
					expect(await outside(get(at("localhost", "/beside")))).toContain("blocked by network allowlist");
					held!.end(canary);
					expect(text(await opening, "held")).toBe(canary);
					expect(asked).toEqual([`localhost:${port} /held`]);
				} finally {
					held?.end();
					await opening.then(
						(workspace) => workspace.close(),
						() => {},
					);
				}
			});

			// Were it to open them, `RuntimeSandbox.wrap` could hand it the hosts, and the passes would be needless.
			it("are not opened by the list that a wrap takes, in this release of sandbox-runtime", async () => {
				const sandbox = new RuntimeSandbox();
				await sandbox.open();
				try {
					const { argv } = await SandboxManager.wrapWithSandboxArgv(get(at("localhost", "/listed")), "/bin/bash", {
						network: { allowedDomains: ["localhost"], deniedDomains: [] },
						filesystem: { denyRead: [], allowRead: [], allowWrite: [], denyWrite: [] },
					});
					// Not spawnSync: the proxy that answers the command runs in this process.
					const output = await new Promise<string>((resolve) => {
						const child = spawn(argv[0]!, argv.slice(1), { stdio: ["ignore", "pipe", "ignore"] });
						let printed = "";
						child.stdout.on("data", (chunk: Buffer) => {
							printed += chunk.toString();
						});
						child.once("close", () => resolve(printed));
					});
					expect(output).toContain("blocked by network allowlist");
					expect(asked).toEqual([]);
				} finally {
					sandbox.cleanup();
					await sandbox.close();
				}
			});

			// The proxy finds the name in this process, and the sandboxed command never does, so Node's own lookup is the seam.
			it.each([
				["this machine", "127.0.0.1", "loopback"],
				["a cloud's metadata address", "169.254.169.254", "link-local"],
			])("are refused where their name leads to %s", async (_, address, kind) => {
				const real = dns.lookup;
				const looked: string[] = [];
				dns.lookup = ((name: string, options: dns.LookupOptions, done: (...found: unknown[]) => void) => {
					if (name !== "registry.example") return Reflect.apply(real, dns, [name, options, done]);
					looked.push(name);
					done(null, options.all ? [{ address, family: 4 }] : address, 4);
				}) as unknown as typeof dns.lookup;
				syncBuiltinESMExports();
				try {
					const prepare = [`${get(at("registry.example", "/led"))} > led`];
					const workspace = await opened([], { prepare }, {}, ["registry.example"]);
					try {
						expect(text(workspace, "led").trim()).toBe(
							`Connection to registry.example blocked: resolved to a ${kind} address`,
						);
						expect(looked).toContain("registry.example");
						expect(asked).toEqual([]);
					} finally {
						await workspace.close();
					}
				} finally {
					dns.lookup = real;
					syncBuiltinESMExports();
				}
			});

			// sandbox-runtime's own close waits for the far end of each connection, and this one never ends.
			it("hold up neither the workspace nor the next probe when one never answers", async () => {
				const sockets: Socket[] = [];
				const stalled = createServer({ allowHalfOpen: true }, (socket) => {
					socket.on("error", () => {});
					socket.pause();
					sockets.push(socket);
				});
				await new Promise<void>((resolve) => stalled.listen(0, "127.0.0.1", resolve));
				const to = `http://localhost:${(stalled.address() as { port: number }).port}/`;
				const prepare = [`curl -sS --noproxy '' --proxytunnel '${to}' >/dev/null 2>&1 & sleep 1`];
				const opening = opened([], { prepare }, {}, ["localhost"]);
				try {
					const workspace = await Promise.race([
						opening,
						new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 15_000).unref()),
					]);
					expect(sockets).toHaveLength(1);
					expect(workspace).toBeDefined();
				} finally {
					for (const socket of sockets) socket.destroy();
					stalled.close();
					await opening.then(
						(workspace) => workspace.close(),
						() => {},
					);
				}
				expect(await outside("echo ran")).toBe("ran\n");
			});

			// The proxy answers to an ID, whoever presents it, so a command must neither find another's nor be shown the proxy.
			it("stay one workspace's own while another is open", async () => {
				const workspace = await opened();
				const opening = opened(
					[],
					{ prepare: [`echo ${canary} > own; ${get(at("localhost", "/held"))} > held`] },
					{},
					["localhost"],
				);
				try {
					await vi.waitFor(() => expect(held).toBeDefined(), { timeout: 20_000 });
					const copies = readdirSync(tmpdir()).filter((name) => name.startsWith("melian-"));
					expect(copies.length).toBeGreaterThan(1);
					const live = passes.at(-1)!;
					const run = await workspace.run(
						[
							`grep -rl ${canary} '${realpathSync(tmpdir())}' 2>/dev/null`,
							"echo searched",
							get(at("localhost", "/borrowed"), `--proxy "${asPass("$http_proxy", live)}"`),
						].join("; "),
						{ timeout: 30_000 },
					);
					expect(run.output).toMatch(/^searched\n/);
					expect(run.output).not.toContain(canary);
					expect(asked).toEqual([`localhost:${port} /held`]);
				} finally {
					held?.end(canary);
					await opening.then(
						(other) => other.close(),
						() => {},
					);
					await workspace.close();
				}
			});

			// Both are shown the proxy, so the ID alone keeps them apart.
			it("stay each prepare's own while two run, whose IDs neither finds in a file or a process", async () => {
				const waits = (path: string) => `env > mine; ${get(at("localhost", path))} > held`;
				const first = opened([], { prepare: [waits("/held")] }, {}, ["localhost"]);
				let search: Workspace | undefined;
				try {
					await vi.waitFor(() => expect(held).toBeDefined(), { timeout: 20_000 });
					const live = passes.at(-1)!;
					// In two halves, so that no command line holds the ID whole.
					const look = [
						`printf '%s%s' '${live.slice(0, 9)}' '${live.slice(9)}' > "$TMPDIR/p"`,
						`grep -rlF -f "$TMPDIR/p" '${realpathSync(tmpdir())}' --exclude=p > found 2>/dev/null`,
						`cat /proc/[0-9]*/environ /proc/[0-9]*/cmdline 2>/dev/null | tr '\\0' '\\n' | grep -cF -f "$TMPDIR/p" > count`,
						"env | grep -c srt > own",
					];
					search = await opened([], { prepare: [`${look.join("; ")}; true`] }, {}, ["localhost"]);
					expect([text(search, "found"), text(search, "count")]).toEqual(["", "0\n"]);
					expect(Number(text(search, "own"))).toBeGreaterThan(0);
				} finally {
					held?.end();
					for (const each of [first, Promise.resolve(search)])
						await each.then(
							(one) => one?.close(),
							() => {},
						);
				}
			});

			it("are reached where the temporary folder is a link to another place", async () => {
				const before = process.env.TMPDIR;
				mkdirSync(join(root, "elsewhere"));
				symlinkSync(join(root, "elsewhere"), join(root, "link"));
				process.env.TMPDIR = join(root, "link");
				write(join(root, "elsewhere", "melian-other", "secret"));
				try {
					const workspace = await opened([], { prepare: [`${get(at("localhost", "/linked"))} > linked`] }, {}, [
						"localhost",
					]);
					try {
						expect(text(workspace, "linked")).toBe(canary);
						const secrets = ["link", "elsewhere"].map((each) => cat(join(root, each, "melian-other", "secret")));
						const run = await workspace.run(`cat linked; echo; ${secrets.join("; ")}`, { timeout: 30_000 });
						expect(run.output).toBe(`${canary}\nDENIED\nDENIED\n`);
					} finally {
						await workspace.close();
					}
				} finally {
					process.env.TMPDIR = before;
				}
			});

			it("may be the longest name the policy takes", async () => {
				const longest = `${"a".repeat(63)}.${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(61)}`;
				const workspace = await opened([], { prepare: ["true"] }, {}, [longest, "xn--bcher-kva.example", "a.bc"]);
				await workspace.close();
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

		it("opens no workspace with prepare commands for a base that names no host", async () => {
			expect(await rejection(opened(["~/tools"], { prepare: ["npm ci"] }), WorkspaceError)).toMatchObject({
				code: "unavailable",
				message: noPrepareHosts,
			});
		});
	},
);
