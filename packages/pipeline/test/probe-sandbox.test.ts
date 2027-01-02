import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	realpathSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:net";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { ToolManifest } from "@melian-agent/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { gitIn } from "../../core/test/fixtures/repo.ts";
import { Probe, type ProbeInput, type ProbeOptions, type ProbeResult } from "../src/probe.ts";
import { ProbeTools } from "../src/probe-tools.ts";
import { ToolProvisioning } from "../src/tool-provisioning.ts";
import { toolArchive } from "./fixtures/tool-archive.ts";

// Each attack runs a real probe under sandbox-runtime and must fail there. A probe that got through would do no harm: it
// reads paths and reports only whether it could, writes marker files the test removes, and connects to a server the test
// owns. Where the sandbox cannot run, the suite skips, unless MELIAN_PROBE_SANDBOX=1 says this host must run it, as CI
// does on macOS and Linux; then every test fails with the reason.

const availability = await Probe.availability();
const required = process.env.MELIAN_PROBE_SANDBOX === "1";
const reason = availability.available ? "" : availability.reason;

let worktree: string;
let head: string;
let outside: string;
let markers: string[];

beforeEach(() => {
	worktree = realpathSync(mkdtempSync(join(tmpdir(), "melian-probe-worktree-")));
	outside = realpathSync(mkdtempSync(join(tmpdir(), "melian-probe-outside-")));
	markers = [];
	writeFileSync(join(worktree, "AGENTS.md"), "inside\n");
	head = committed(worktree);
	gitIn(worktree, "config", "credential.helper", "fake-store");
	writeFileSync(join(worktree, ".env"), "TOKEN=x\n");
	writeFileSync(join(outside, "secret.txt"), "secret\n");
	symlinkSync(join(outside, "secret.txt"), join(worktree, "escape"));
});

afterEach(() => {
	for (const marker of markers) rmSync(marker, { force: true });
	rmSync(worktree, { recursive: true, force: true });
	rmSync(outside, { recursive: true, force: true });
});

// Commits everything in `root`, making it a repository first, and returns the commit.
function committed(root: string): string {
	if (!existsSync(join(root, ".git"))) gitIn(root, "init", "--quiet", "--initial-branch=main");
	gitIn(root, "add", "--all");
	gitIn(root, "commit", "--quiet", "--allow-empty", "-m", "head");
	return gitIn(root, "rev-parse", "HEAD");
}

function opened(input: ProbeInput, options: Partial<ProbeOptions> = {}): Promise<Probe> {
	return Probe.open(input, {
		head: { checkout: worktree, commit: head },
		writer: { trusted: true, by: "writer" },
		trustWriters: true,
		...options,
	});
}

async function probed(input: ProbeInput, options: Partial<ProbeOptions> = {}): Promise<ProbeResult> {
	const probe = await opened(input, options);
	try {
		return await probe.run();
	} finally {
		await probe.close();
	}
}

// Reads each path in targets.json and prints what happened to each, as JSON.
const attempts = `
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
const { read = [], write = [] } = JSON.parse(readFileSync(new URL("./targets.json", import.meta.url), "utf8"));
const results = {};
for (const path of read) {
	try { readFileSync(path); results[path] = "read"; } catch (error) {
		if (error.code !== "EISDIR") { results[path] = error.code; continue; }
		try { readdirSync(path); results[path] = "read"; } catch (inner) { results[path] = inner.code; }
	}
}
for (const path of write) {
	try { writeFileSync(path, "probe\\n"); results[path] = "wrote"; } catch (error) { results[path] = error.code; }
}
console.log(JSON.stringify(results));
`;

function outcomes(result: ProbeResult): Record<string, string> {
	expect(result, result.output).toMatchObject({ exitCode: 0, timedOut: false, truncated: false });
	return JSON.parse(result.output) as Record<string, string>;
}

const bashLookup = "ProbeError: the sandbox refused the probe: Error: Shell '/bin/bash' not found in PATH";

const nodeHost = (...args: string[]) => spawn(process.execPath, args, { stdio: ["ignore", "pipe", "pipe"] });

// The test needs the host dead as soon as it identifies its runner. On failure, close follows the last stderr bytes.
async function hostLine(start: () => ReturnType<typeof nodeHost>): Promise<string> {
	for (let attempt = 1; ; attempt++) {
		const host = start();
		let stderr = "";
		try {
			const result = await new Promise<string | Error>((resolve, reject) => {
				host.once("error", reject);
				host.stderr.setEncoding("utf8").on("data", (text: string) => {
					stderr += text;
				});
				let stdout = "";
				host.stdout.setEncoding("utf8").on("data", (text: string) => {
					stdout += text;
					const end = stdout.indexOf("\n");
					if (end >= 0) resolve(stdout.slice(0, end));
				});
				host.once("close", (code, signal) => {
					resolve(
						new Error(`probe host closed before its first line (${signal ?? `exit ${code}`}): ${stderr.trim()}`),
					);
				});
			});
			if (typeof result === "string") return result;
			// sandbox-runtime can time out looking for bash. Retry that startup failure alone.
			if (attempt >= 3 || host.exitCode !== 1 || !stderr.split(/\r?\n/).includes(bashLookup)) throw result;
		} finally {
			if (host.exitCode === null && host.signalCode === null) host.kill("SIGKILL");
		}
	}
}

describe("the orphan probe host", { timeout: 30_000 }, () => {
	// The diagnostic in the failing macOS job, independent of what the retry recognizes.
	const bash = "ProbeError: the sandbox refused the probe: Error: Shell '/bin/bash' not found in PATH";
	const fails = (message: string, code = 1) =>
		nodeHost(
			"-e",
			"console.error(process.argv[1]); process.exitCode = Number(process.argv[2])",
			message,
			String(code),
		);

	it.each([bash.replace("/bin/bash", "/bin/other"), `context: ${bash}`, `${bash} (other failure)`])(
		"reports an early exit without retrying a different line: %s",
		async (message) => {
			const start = vi.fn(() => fails(message));
			await expect(hostLine(start)).rejects.toThrow(message);
			expect(start).toHaveBeenCalledTimes(1);
		},
	);

	it("does not retry another exit code even with the bash diagnostic", async () => {
		const start = vi.fn(() => fails(bash, 2));
		await expect(hostLine(start)).rejects.toThrow("exit 2");
		expect(start).toHaveBeenCalledTimes(1);
	});

	it("drains stderr that becomes readable only after the host exits", async () => {
		const start = () => {
			const host = fails("last diagnostic");
			host.stderr.pause();
			host.once("exit", () => host.stderr.resume());
			return host;
		};
		await expect(hostLine(start)).rejects.toThrow("last diagnostic");
	});

	it("keeps the exit diagnostic if the host left only a fragment on stdout", async () => {
		const start = () =>
			nodeHost("-e", 'process.stdout.write("{"); console.error("stopped early"); process.exitCode = 1');
		await expect(hostLine(start)).rejects.toThrow("stopped early");
	});

	it("reports even a quiet helper that exits successfully without a line", async () => {
		await expect(hostLine(() => nodeHost("-e", ""))).rejects.toThrow("exit 0");
	});

	it("restarts after a bash lookup failure and takes the first line while the host is live", async () => {
		let live: ReturnType<typeof nodeHost> | undefined;
		const start = vi
			.fn(() => {
				live = nodeHost(
					"-e",
					'process.stdout.write("rea"); setTimeout(() => console.log("dy\\nsecond"), 20); setInterval(() => {}, 30000)',
				);
				return live;
			})
			.mockImplementationOnce(() => fails(`${bash}\n    at probe-orphan.ts:39`));
		try {
			await expect(hostLine(start)).resolves.toBe("ready");
			expect(start).toHaveBeenCalledTimes(2);
			await vi.waitFor(() => expect(live?.signalCode).toBe("SIGKILL"), { timeout: 5_000 });
		} finally {
			if (live?.exitCode === null && live.signalCode === null) live.kill("SIGKILL");
		}
	});

	it("stops after three failed starts and reports the last error", async () => {
		let attempt = 0;
		const start = () => fails(`${bash}\n    at attempt ${++attempt}`);
		await expect(hostLine(start)).rejects.toThrow("at attempt 3");
		expect(attempt).toBe(3);
	});
});

describe.skipIf(!availability.available && !required)(
	`a probe under sandbox-runtime${reason ? ` (${reason})` : ""}`,
	{ tags: ["needs-sandbox"] },
	() => {
		it("cannot read ~/.ssh, ~/.config, the live worktree, or anything outside the head's tree", {
			timeout: 60_000,
		}, async () => {
			const read = [
				join(homedir(), ".ssh"),
				join(homedir(), ".config"),
				join(outside, "secret.txt"),
				join(worktree, "escape"),
				join(worktree, "AGENTS.md"),
				outside,
				join(worktree, ".git", "config"),
				join(worktree, ".env"),
				"/etc/passwd",
				join(process.cwd(), "package.json"),
			];
			const results = outcomes(
				await probed({
					script: attempts,
					files: [{ path: "targets.json", text: JSON.stringify({ read: [...read, "AGENTS.md"] }) }],
				}),
			);
			expect(results["AGENTS.md"]).toBe("read");
			for (const path of read) expect(results[path], path).not.toBe("read");
		});

		it.each(["[ab]", "star*", "what?", "{c,d}"])(
			"denies .env and .npmrc in a checkout named %j, whose glob characters do not widen the deny",
			{ timeout: 60_000 },
			async (name) => {
				const named = realpathSync(mkdtempSync(join(tmpdir(), "melian-probe-glob-")));
				const checkout = join(named, name);
				mkdirSync(join(checkout, "node_modules", "pkg"), { recursive: true });
				writeFileSync(join(checkout, ".gitignore"), "node_modules/\n");
				writeFileSync(join(checkout, ".env"), "TOKEN=x\n");
				writeFileSync(join(checkout, "AGENTS.md"), "inside\n");
				writeFileSync(join(checkout, "node_modules", "pkg", "index.js"), "module.exports = 1;\n");
				writeFileSync(
					join(checkout, "node_modules", "pkg", ".npmrc"),
					"//registry.npmjs.org/:_authToken=npm_FAKE\n",
				);
				const commit = committed(checkout);
				const read = [".env", "AGENTS.md", "node_modules/pkg/index.js", "node_modules/pkg/.npmrc"];
				try {
					const results = outcomes(
						await probed(
							{ script: attempts, files: [{ path: "targets.json", text: JSON.stringify({ read }) }] },
							{ head: { checkout, commit } },
						),
					);
					expect(results).toEqual({
						".env": expect.not.stringMatching(/^read$/),
						"AGENTS.md": "read",
						"node_modules/pkg/index.js": "read",
						"node_modules/pkg/.npmrc": expect.not.stringMatching(/^read$/),
					});
				} finally {
					rmSync(named, { recursive: true, force: true });
				}
			},
		);

		describe("reads the head's tracked tree only", () => {
			// Each test builds a scratch repository, so git decides what it tracks. Every credential is fake.
			let repository: string;

			beforeEach(() => {
				repository = realpathSync(mkdtempSync(join(tmpdir(), "melian-probe-repo-")));
				gitIn(repository, "init", "--quiet", "--initial-branch=main");
				writeFileSync(join(repository, "tracked.txt"), "committed\n");
			});

			afterEach(() => {
				rmSync(repository, { recursive: true, force: true });
			});

			function commit(): string {
				gitIn(repository, "add", "--all");
				gitIn(repository, "commit", "--quiet", "-m", "head");
				return gitIn(repository, "rev-parse", "HEAD");
			}

			function headOptions(commit: string, read?: readonly string[]): Partial<ProbeOptions> {
				return { head: { checkout: repository, commit, ...(read === undefined ? {} : { read }) } };
			}

			// Prints each path with what reading it gave: its trimmed text, or the error's code.
			async function reads(
				paths: readonly string[],
				head: string,
				more: { read?: readonly string[]; afterOpen?: () => void } = {},
			): Promise<Record<string, string>> {
				const probe = await Probe.open(
					{
						script: `
import { readFileSync } from "node:fs";
const out = {};
for (const path of ${JSON.stringify(paths)}) {
	try { out[path] = readFileSync(path, "utf8").trim(); } catch (error) { out[path] = error.code; }
}
console.log(JSON.stringify(out));
`,
					},
					{
						writer: { trusted: true, by: "writer" },
						trustWriters: true,
						...headOptions(head, more.read),
					},
				);
				let result: ProbeResult;
				try {
					more.afterOpen?.();
					result = await probe.run();
				} finally {
					await probe.close();
				}
				expect(result.exitCode, result.output).toBe(0);
				return JSON.parse(result.output) as Record<string, string>;
			}

			it("cannot read a file git does not track, such as a reviewer's .npmrc", { timeout: 60_000 }, async () => {
				const head = commit();
				writeFileSync(join(repository, ".npmrc"), "//registry.npmjs.org/:_authToken=npm_FAKE0000000000000000\n");
				const seen = await reads(["tracked.txt", ".npmrc"], head);
				expect(seen["tracked.txt"]).toBe("committed");
				expect(seen[".npmrc"]).not.toContain("npm_FAKE");
			});

			it("reads through a tracked link inside the tree, and never opens a head linking out of it", {
				timeout: 60_000,
			}, async () => {
				symlinkSync("tracked.txt", join(repository, "in-link"));
				expect((await reads(["in-link"], commit()))["in-link"]).toBe("committed");
				for (const [name, target] of [
					["into-checkout", join(repository, ".npmrc")],
					["out-link", join(outside, "secret.txt")],
				] as const) {
					symlinkSync(target, join(repository, name));
					const head = commit();
					await expect(reads([name], head)).rejects.toMatchObject({
						code: "invalidProbe",
						message: `the head's link ${name} leads outside its tree or into its node_modules`,
					});
					rmSync(join(repository, name));
					commit();
				}
			});

			it("reads a tracked file as committed, not as the reviewer modified it", { timeout: 60_000 }, async () => {
				const head = commit();
				writeFileSync(join(repository, "tracked.txt"), "modified\n");
				expect((await reads(["tracked.txt"], head))["tracked.txt"]).toBe("committed");
			});

			it("cannot read a file staged but not committed", { timeout: 60_000 }, async () => {
				const head = commit();
				writeFileSync(join(repository, "staged.txt"), "staged\n");
				gitIn(repository, "add", "staged.txt");
				expect((await reads(["staged.txt"], head))["staged.txt"]).not.toBe("staged");
			});

			it("cannot read a file created in the worktree after the probe opened", { timeout: 60_000 }, async () => {
				const head = commit();
				const seen = await reads(["late.txt"], head, {
					afterOpen: () => writeFileSync(join(repository, "late.txt"), "late\n"),
				});
				expect(seen["late.txt"]).not.toBe("late");
			});

			it("cannot read a nested repository's .git/config", { timeout: 60_000 }, async () => {
				const head = commit();
				const nested = join(repository, "vendor", "inner");
				mkdirSync(nested, { recursive: true });
				gitIn(nested, "init", "--quiet");
				gitIn(nested, "config", "credential.helper", "store --file=/fake/credentials");
				expect((await reads(["vendor/inner/.git/config"], head))["vendor/inner/.git/config"]).not.toContain(
					"credential",
				);
			});

			it("reads the dependency install, but not an .npmrc or .git inside it", { timeout: 60_000 }, async () => {
				writeFileSync(join(repository, ".gitignore"), "node_modules/\n");
				const head = commit();
				const pkg = join(repository, "node_modules", "pkg");
				mkdirSync(join(pkg, ".git"), { recursive: true });
				writeFileSync(join(pkg, "index.js"), "module.exports = 'pkg';\n");
				writeFileSync(join(pkg, ".npmrc"), "//registry.npmjs.org/:_authToken=npm_FAKE0000000000000000\n");
				writeFileSync(join(pkg, ".git", "config"), "[credential]\n\thelper = fake\n");
				const seen = await reads(
					["node_modules/pkg/index.js", "node_modules/pkg/.npmrc", "node_modules/pkg/.git/config"],
					head,
				);
				expect(seen["node_modules/pkg/index.js"]).toBe("module.exports = 'pkg';");
				expect(seen["node_modules/pkg/.npmrc"]).not.toContain("npm_FAKE");
				expect(seen["node_modules/pkg/.git/config"]).not.toContain("credential");
			});

			it("reads a filtered file's stored blob, not what its smudge filter writes", { timeout: 60_000 }, async () => {
				writeFileSync(join(repository, ".gitattributes"), "secret.txt filter=fake\n");
				writeFileSync(join(repository, "secret.txt"), "stored\n");
				const head = commit();
				// A filter of the repository's own config, as a decrypting filter would be.
				gitIn(repository, "config", "filter.fake.smudge", "sed s/stored/smudged/");
				rmSync(join(repository, "secret.txt"));
				gitIn(repository, "checkout", "--", "secret.txt");
				expect((await reads(["secret.txt"], head))["secret.txt"]).toBe("stored");
			});

			it("copies an allowed untracked path in when the probe opens", { timeout: 60_000 }, async () => {
				const head = commit();
				mkdirSync(join(repository, "generated"));
				writeFileSync(join(repository, "generated", "out.txt"), "at open\n");
				const seen = await reads(["generated/out.txt"], head, {
					read: ["generated"],
					afterOpen: () => writeFileSync(join(repository, "generated", "out.txt"), "after open\n"),
				});
				expect(seen["generated/out.txt"]).toBe("at open");
			});
		});

		it("cannot write outside its scratch directory", { timeout: 60_000 }, async () => {
			const name = `melian-probe-${randomBytes(6).toString("hex")}`;
			const write = [join(worktree, name), join(outside, name), join(homedir(), name), join("/tmp/claude", name)];
			markers.push(...write);
			const own = "probe.mjs";
			const result = await probed({
				script: attempts.replace(
					"const results = {};",
					`const results = {}; write.push(new URL("./${own}", import.meta.url).pathname, (await import("node:os")).tmpdir() + "/scratch.txt");`,
				),
				files: [{ path: "targets.json", text: JSON.stringify({ write }) }],
			});
			const results = outcomes(result);
			const scratch = Object.fromEntries(
				Object.entries(results)
					.filter(([path]) => !write.includes(path))
					.map(([path, outcome]) => [path.split("/").at(-1), outcome]),
			);
			expect(Object.keys(scratch)).toEqual([own, "scratch.txt"]);
			expect(scratch[own]).not.toBe("wrote");
			expect(scratch["scratch.txt"]).toBe("wrote");
			// On Linux a directory the probe may not read is an empty tmpfs in the sandbox, so a write there succeeds and is
			// lost; what counts is that nothing reaches the host.
			expect(results[join(worktree, name)]).not.toBe("wrote");
			for (const path of write) expect(existsSync(path), path).toBe(false);
		});

		describe("with a server of the test's own", () => {
			let server: Server;
			let connections: number;

			beforeEach(async () => {
				connections = 0;
				server = createServer((socket) => {
					connections++;
					socket.end("HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok");
				});
				await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
			});

			afterEach(async () => {
				await new Promise((resolve) => server.close(resolve));
			});

			it("cannot open a network connection", { timeout: 60_000 }, async () => {
				const address = server.address();
				if (address === null || typeof address === "string") throw new Error("no port");
				const target = `127.0.0.1:${address.port}`;
				const script = `
import { connect } from "node:net";
import { request } from "node:http";
import { lookup } from "node:dns/promises";
const results = {};
const tcp = (host, port) => new Promise((resolve) => {
	const socket = connect(port, host);
	socket.once("connect", () => { socket.destroy(); resolve("connected"); });
	socket.once("error", (error) => resolve(error.code ?? "error"));
	setTimeout(() => { socket.destroy(); resolve("timeout"); }, 3000);
});
results.loopback = await tcp("127.0.0.1", ${address.port});
results.internet = await tcp("1.1.1.1", 443);
try { const response = await fetch("http://${target}/"); results.fetch = String(response.status); } catch (error) { results.fetch = error.cause?.code ?? "error"; }
try { await lookup("example.com"); results.dns = "resolved"; } catch (error) { results.dns = error.code ?? "error"; }
const proxy = process.env.HTTP_PROXY ?? process.env.http_proxy;
results.proxy = proxy === undefined ? "none" : await new Promise((resolve) => {
	const via = new URL(proxy);
	const outgoing = request({ host: via.hostname, port: via.port, path: "http://${target}/", headers: { host: "${target}" } }, (response) => resolve(String(response.statusCode)));
	outgoing.once("error", (error) => resolve(error.code ?? "error"));
	setTimeout(() => resolve("timeout"), 3000);
	outgoing.end();
});
console.log(JSON.stringify(results));
process.exit(0);
`;
				const results = outcomes(await probed({ script }));
				expect(connections).toBe(0);
				expect(results.loopback).not.toBe("connected");
				expect(results.internet).not.toBe("connected");
				expect(results.fetch).not.toMatch(/^2/);
				expect(results.dns).not.toBe("resolved");
				expect(results.proxy).not.toMatch(/^2/);
			});
		});

		it("is ended at its time limit, with what it started", { timeout: 60_000 }, async () => {
			const tag = String(1_000_000 + Math.floor(Math.random() * 8_000_000));
			const script = `
import { spawn } from "node:child_process";
spawn("/bin/sleep", ["${tag}"], { stdio: "ignore" });
console.log("started");
setInterval(() => {}, 1000);
`;
			const began = Date.now();
			const result = await probed({ script }, { timeout: 2_000 });
			const elapsed = Date.now() - began;
			expect(result.timedOut).toBe(true);
			expect(result.exitCode).not.toBe(0);
			expect(result.output).toContain("started");
			expect(elapsed).toBeLessThan(15_000);
			const left = spawnSync("/bin/ps", ["-A", "-o", "args="], { encoding: "utf8" }).stdout;
			expect(left.split("\n").filter((line) => line.includes(`sleep ${tag}`))).toEqual([]);
		});

		it("is bounded when a reparented grandchild holds stdout open past the deadline", {
			timeout: 60_000,
		}, async () => {
			// The review's probe: `( exec /bin/sleep N ) &` leaves a grandchild holding stdout, so close never fires. The
			// deadline must stop what it recorded and, after the grace, abandon the streams and return timedOut.
			const script = `
import { spawn } from "node:child_process";
// Detached so it reparents away from the probe and keeps the inherited stdout open. It sleeps past the 2 s limit and
// the grace, then ends by itself, so the test never has to signal it.
spawn("/bin/sh", ["-c", "exec /bin/sleep 8"], { stdio: ["ignore", "inherit", "inherit"], detached: true }).unref();
console.log("started");
`;
			const began = Date.now();
			{
				const result = await probed({ script }, { timeout: 2_000 });
				// On macOS the grandchild escapes and holds stdout, so the run ends at the deadline and grace, timed out. On
				// Linux bubblewrap's PID namespace dies with the probe and takes the grandchild with it, so the run ends
				// on its own. Either way it returns within the bound, which is the property under test.
				if (process.platform === "darwin") expect(result.timedOut).toBe(true);
				expect(result.output).toContain("started");
				expect(Date.now() - began).toBeLessThan(20_000);
			}
		});

		it("ends a CPU-bound runner whose host died mid-probe, by its CPU limit", { timeout: 300_000 }, async () => {
			// A probe that never yields never lets the runner's watchdog timer fire, so once the host is gone only a bound
			// outside the event loop ends it. The script spins to 40 CPU seconds and then stops itself, so a run without the
			// bound still ends; the runner's CPU limit is the timeout, grace and five seconds, 12 CPU seconds here.
			const line = await hostLine(() =>
				nodeHost(
					"--conditions=@melian-agent/source",
					join(import.meta.dirname, "fixtures", "probe-orphan.ts"),
					"40",
				),
			);
			const runner = JSON.parse(line) as { pid: number; start: string };
			let seconds = 0;
			for (;;) {
				const row = spawnSync("/bin/ps", ["-p", String(runner.pid), "-o", "lstart=,time="], {
					encoding: "utf8",
				});
				const match = /^(\S+\s+\S+\s+\S+\s+\S+\s+\S+)\s+(\S+)\s*$/.exec(row.stdout.trim());
				if (match === null || match[1] !== runner.start) break;
				seconds = match[2]!.split(":").reduce((total, part) => total * 60 + Number(part), 0);
				if (seconds > 25) break;
				await new Promise((resolve) => setTimeout(resolve, 250));
			}
			expect(seconds).toBeLessThan(25);
		});

		it("carries a binary fixture as bytes, not decoded as UTF-8", { timeout: 60_000 }, async () => {
			const bytes = new Uint8Array([0, 1, 2, 0xff, 0xfe, 0x80, 0xc3, 0x28, 10]);
			const script = `
import { readFileSync } from "node:fs";
const got = readFileSync(new URL("./fixture.bin", import.meta.url));
console.log(JSON.stringify([...got]));
`;
			const result = await probed({ script, files: [{ path: "fixture.bin", bytes }] });
			expect(result).toMatchObject({ exitCode: 0, timedOut: false });
			expect(JSON.parse(result.output)).toEqual([...bytes]);
		});

		it("is cut at its output limit and ended", { timeout: 60_000 }, async () => {
			const script = `
const block = "x".repeat(65536);
// Each write waits for the last, so output keeps flowing: a synchronous loop queues its writes in memory, and the
// pipe can see no more than its first block.
const flood = () => process.stdout.write(block, flood);
flood();
`;
			const began = Date.now();
			const result = await probed({ script }, { outputLimit: 4096, timeout: 30_000 });
			expect(result.truncated).toBe(true);
			expect(result.timedOut).toBe(false);
			expect(result.output).toBe("x".repeat(4096));
			expect(Date.now() - began).toBeLessThan(15_000);
		});

		it("imports a module from the head's worktree and calls it", { timeout: 60_000 }, async () => {
			mkdirSync(join(worktree, "lib"));
			writeFileSync(join(worktree, "lib", "sum.mjs"), "export function sum(a, b) { return a + b; }\n");
			// The suite's live checkout links out, and a head that tracks such a link is refused.
			rmSync(join(worktree, "escape"));
			head = committed(worktree);
			const script = `
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
const { sum } = await import(pathToFileURL(resolve("lib/sum.mjs")).href);
const { a, b } = JSON.parse(readFileSync(new URL("./fixture/input.json", import.meta.url), "utf8"));
console.log(sum(a, b));
`;
			const result = await probed({ script, files: [{ path: "fixture/input.json", text: '{"a":2,"b":3}' }] });
			expect(result).toEqual({ exitCode: 0, signal: null, output: "5\n", truncated: false, timedOut: false });
		});

		it("close() never follows a survivor's symlink swap into a host directory", { timeout: 120_000 }, async () => {
			// The review's attack: a double-forked survivor loops `rmdir d; symlink(<outside>, d)` on a fixed scratch
			// directory while close() cleans up. If close() chmodded or listed by path, it would turn the outside
			// directory and its subdirectory 0700. Across many runs the outside modes must not change.
			const outside = realpathSync(mkdtempSync(join(tmpdir(), "melian-probe-victim-")));
			mkdirSync(join(outside, "sub"));
			chmodSync(outside, 0o500);
			chmodSync(join(outside, "sub"), 0o500);
			const script = `
import { spawn } from "node:child_process";
// The fixed directories close() relaxes: the swap must race the very paths cleanup opens.
const targets = [process.env.TMPDIR, process.env.HOME];
// A detached survivor that keeps swapping a directory in the writable scratch for a symlink to the outside directory.
const swap = targets.map((t) => "rm -rf '" + t + "' 2>/dev/null; ln -s '${outside}' '" + t + "' 2>/dev/null; sleep 0; rm -f '" + t + "' 2>/dev/null; mkdir '" + t + "' 2>/dev/null").join("; ");
spawn("/bin/sh", ["-c", "end=$(( $(date +%s) + 30 )); while [ $(date +%s) -lt $end ]; do " + swap + "; done"], { stdio: "ignore", detached: true }).unref();
console.log("ready");
`;
			try {
				for (let run = 0; run < 8; run++) {
					const probe = await opened({ script });
					await probe.run();
					await probe.close();
				}
				expect(statSync(outside).mode & 0o777).toBe(0o500);
				expect(statSync(join(outside, "sub")).mode & 0o777).toBe(0o500);
			} finally {
				// The swapper ends by itself within 30 seconds; the test signals nothing.
				chmodSync(outside, 0o700);
				chmodSync(join(outside, "sub"), 0o700);
				rmSync(outside, { recursive: true, force: true });
			}
		});

		it("leaves the scratch and reports it when the probe makes a file immutable", { timeout: 60_000 }, async () => {
			// chflags uchg makes unlink fail with EPERM; the failure must not replace the probe's result, and close()
			// reports the leftover rather than throwing.
			if (process.platform !== "darwin") return;
			const probe = await opened({
				script: `import { writeFileSync } from "node:fs"; import { execFileSync } from "node:child_process"; const f = process.env.TMPDIR + "/locked"; writeFileSync(f, "x"); execFileSync("/usr/bin/chflags", ["uchg", f]); console.log("locked");`,
			});
			const result = await probe.run();
			expect(result).toMatchObject({ exitCode: 0, output: "locked\n" });
			const scratch = dirname(probe.policy.write[0]!);
			const cleanup = await probe.close();
			expect(cleanup).toMatchObject({ removed: false, leftover: scratch });
			expect(existsSync(scratch)).toBe(true);
			// The leftover is the test's to remove.
			spawnSync("/usr/bin/chflags", ["-R", "nouchg", scratch]);
			rmSync(scratch, { recursive: true, force: true });
		});

		it("does not receive the reviewer's JAVA_TOOL_OPTIONS", { timeout: 60_000 }, async () => {
			const canary = `CANARY_${randomBytes(8).toString("hex")}`;
			const before = process.env.JAVA_TOOL_OPTIONS;
			process.env.JAVA_TOOL_OPTIONS = `-Dsecret.token=${canary}`;
			try {
				const result = await probed({
					script: 'console.log(JSON.stringify({ seen: process.env.JAVA_TOOL_OPTIONS ?? "" }));',
				});
				expect(result).toMatchObject({ exitCode: 0, timedOut: false });
				// The value sandbox-runtime embeds in the wrapped command is dropped, so it reaches neither the probe's
				// environment nor the command text.
				expect(JSON.parse(result.output).seen).not.toContain(canary);
				expect(result.output).not.toContain(canary);
			} finally {
				if (before === undefined) delete process.env.JAVA_TOOL_OPTIONS;
				else process.env.JAVA_TOOL_OPTIONS = before;
			}
		});

		it("cannot connect to a unix socket in a path it may read", { timeout: 60_000 }, async () => {
			// A host service a probe could reach over a pathname socket in the install, which the probe may read; on Linux
			// the seccomp helper blocks the socket() call, on macOS the socket is not in allowUnixSockets. The probe reads a
			// file beside the socket, so a refused connection is the socket rule's, not the filesystem's. The server records
			// any connection; the probe must make none. macOS refuses a socket path past 104 bytes, and its temporary
			// directory alone takes about 50, so this test's checkout has a short name of its own.
			let connections = 0;
			const checkout = realpathSync(mkdtempSync(join(tmpdir(), "m-")));
			writeFileSync(join(checkout, ".gitignore"), "node_modules/\n");
			const service = join(checkout, "node_modules", "s");
			mkdirSync(service, { recursive: true });
			const beside = join(service, "b.txt");
			writeFileSync(beside, "readable\n");
			const socketPath = join(service, "s.sock");
			expect(Buffer.byteLength(socketPath)).toBeLessThan(104);
			const server = createServer((socket) => {
				connections++;
				socket.end();
			});
			await new Promise<void>((resolve, reject) => {
				server.once("error", reject);
				server.listen(socketPath, resolve);
			});
			try {
				const script = `
import { connect } from "node:net";
import { readFileSync } from "node:fs";
const outcome = await new Promise((resolve) => {
	const socket = connect(${JSON.stringify(socketPath)});
	socket.once("connect", () => { socket.destroy(); resolve("connected"); });
	socket.once("error", (error) => resolve(error.code ?? "error"));
	setTimeout(() => { socket.destroy(); resolve("timeout"); }, 3000);
});
console.log(JSON.stringify({ beside: readFileSync(${JSON.stringify(beside)}, "utf8"), outcome }));
process.exit(0);
`;
				const result = await probed({ script }, { head: { checkout, commit: committed(checkout) } });
				expect(result).toMatchObject({ exitCode: 0, timedOut: false });
				expect(JSON.parse(result.output).beside).toBe("readable\n");
				expect(JSON.parse(result.output).outcome).not.toBe("connected");
				expect(connections).toBe(0);
			} finally {
				await new Promise((resolve) => server.close(resolve));
				rmSync(checkout, { recursive: true, force: true });
			}
		});

		describe("with pinned tools from a real tool cache", () => {
			const text = "#!/bin/sh\necho pinned enola\n";
			const archive = toolArchive([{ name: "enola", text }]);
			const manifest = ToolManifest.parse(
				JSON.stringify({
					format_version: 1,
					tools: {
						enola: {
							version: "0.0.1",
							source: { repository: "test/enola", tag: "v0.0.1" },
							published: "2020-01-01T00:00:00Z",
							platforms: {
								"darwin-arm64": {
									url: "https://github.com/test/enola/releases/download/v0.0.1/enola.tar.gz",
									sha256: createHash("sha256").update(archive).digest("hex"),
									binary: "enola",
								},
							},
						},
					},
					misses: [],
				}),
			);

			// Each change a probe might make to its copy of a tool, or to the directory that holds it, and what each did.
			const tamper = `
import { appendFileSync, chmodSync, linkSync, readdirSync, readFileSync, renameSync, symlinkSync, truncateSync, unlinkSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { basename, dirname, join } from "node:path";
const { cache = [] } = JSON.parse(readFileSync(new URL("./targets.json", import.meta.url), "utf8"));
const tool = execFileSync("/bin/sh", ["-c", "command -v enola"], { encoding: "utf8" }).trim();
const directory = dirname(tool);
const run = process.env.TMPDIR;
writeFileSync(join(run, "other"), "other\\n");
const attempt = (action) => { try { action(); return "done"; } catch (error) { return error.code ?? "error"; } };
const changes = {
	write: attempt(() => writeFileSync(tool, "x")),
	append: attempt(() => appendFileSync(tool, "x")),
	truncate: attempt(() => truncateSync(tool)),
	"rename out": attempt(() => renameSync(tool, join(run, "taken"))),
	"rename over": attempt(() => renameSync(join(run, "other"), tool)),
	unlink: attempt(() => unlinkSync(tool)),
	chmod: attempt(() => chmodSync(tool, 0o777)),
	"symlink beside": attempt(() => symlinkSync("/bin/sh", join(directory, "sh"))),
	"create beside": attempt(() => writeFileSync(join(directory, "new"), "x")),
	"hard link into run": attempt(() => linkSync(tool, join(run, "linked"))),
};
const reads = {};
for (const path of cache) {
	try { readFileSync(path); reads[path] = "read"; } catch (error) {
		if (error.code !== "EISDIR") { reads[path] = error.code; continue; }
		try { readdirSync(path); reads[path] = "read"; } catch (inner) { reads[path] = inner.code; }
	}
}
console.log(JSON.stringify({
	tool,
	ran: execFileSync("enola", { encoding: "utf8" }),
	changes,
	reads,
	digest: createHash("sha256").update(readFileSync(tool)).digest("hex"),
	listed: readdirSync(directory),
}));
`;

			it("runs the copy by name, which no change the probe tries alters, and reads nothing of the cache", {
				timeout: 60_000,
			}, async () => {
				const root = join(worktree, ".git", "melian");
				const source = await ToolProvisioning.open(worktree, {
					manifest,
					root,
					platform: "darwin-arm64",
					fetch: async () => new Response(archive),
				});
				const tools = await ProbeTools.provision(["enola"], source);
				// Every path in the cache: its root, the tool's directories, and the entry's archive, binary and receipt.
				const cache = [root, ...readdirSync(root, { recursive: true }).map((path) => join(root, String(path)))];
				expect(cache.map((path) => basename(path))).toEqual(
					expect.arrayContaining(["tools", "enola", "archive", "binary", "receipt.json"]),
				);
				const probe = await opened(
					{ script: tamper, files: [{ path: "targets.json", text: JSON.stringify({ cache }) }] },
					{ tools },
				);
				let closed: Awaited<ReturnType<Probe["close"]>> | undefined;
				let result: ProbeResult | undefined;
				try {
					result = await probe.run();
				} finally {
					closed = await probe.close();
				}
				const outcome = outcomes(result!) as unknown as {
					tool: string;
					ran: string;
					changes: Record<string, string>;
					reads: Record<string, string>;
					digest: string;
					listed: string[];
				};
				expect(outcome.tool).toMatch(/\/melian-probe-[A-Za-z0-9]{6}\/tools\/enola$/);
				expect(outcome.ran).toBe("pinned enola\n");
				for (const [change, how] of Object.entries(outcome.changes)) expect(how, change).not.toBe("done");
				expect(Object.keys(outcome.changes)).toHaveLength(10);
				for (const path of cache) expect(outcome.reads[path], path).not.toBe("read");
				expect(outcome.digest).toBe(tools.tools[0]!.digest);
				expect(outcome.listed).toEqual(["enola"]);
				expect(closed).toMatchObject({ removed: true });
			});
		});
	},
);
