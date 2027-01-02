import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
	existsSync,
	linkSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { finished } from "node:stream/promises";
import { SandboxManager } from "@anthropic-ai/sandbox-runtime";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { unmet } from "../../../test-needs.ts";
import { WorkspaceTree } from "../src/workspace-files.ts";

// The attacking review issue #779 asks for before the Linux workspace adapter is written. Each case builds a fake home,
// fake secrets holding a canary, and a fake workspace copy, then runs a command under sandbox-runtime with the policy the
// adapter would pass, and asserts what the decision promises. Cases where sandbox-runtime alone lets a read through
// assert that it does, since they are why Melian refuses such a policy itself. Linux alone; MELIAN_PROBE_SANDBOX=1 makes
// the file fail, not skip, where the sandbox cannot run.

const unshare = ["/usr/bin/unshare", "/bin/unshare"].find((path) => existsSync(path));
const dependencies = SandboxManager.checkDependencies();
const problems = [...dependencies.errors, ...dependencies.warnings, ...(unshare === undefined ? ["no unshare"] : [])];
const available = process.platform === "linux" && SandboxManager.isSupportedPlatform() && problems.length === 0;
const required = process.env.MELIAN_PROBE_SANDBOX === "1";

interface Policy {
	readonly denyRead: readonly (string | { path: string; literal: true })[];
	readonly allowRead?: readonly string[];
	readonly allowWrite: readonly string[];
	readonly denyWrite?: readonly string[];
	readonly denyEnv?: readonly string[];
}

interface Ran {
	readonly code: number | null;
	readonly out: string;
	readonly ms: number;
}

const literal = (path: string) => ({ path, literal: true as const });

// The environment the adapter would start the sandbox with: nothing of the reviewer's.
const cleaned = { PATH: "/usr/local/bin:/usr/bin:/bin", HOME: "/nonexistent", LANG: "C.UTF-8" };

async function run(command: string, policy: Policy, cwd: string, during?: () => void): Promise<Ran> {
	const { argv } = await SandboxManager.wrapWithSandboxArgv(command, "/bin/bash", {
		network: { allowedDomains: [], deniedDomains: [] },
		filesystem: {
			denyRead: [...policy.denyRead],
			allowRead: (policy.allowRead ?? []).map(literal),
			allowWrite: policy.allowWrite.map(literal),
			denyWrite: (policy.denyWrite ?? []).map(literal),
		},
		...(policy.denyEnv === undefined
			? {}
			: { credentials: { envVars: policy.denyEnv.map((name) => ({ name, mode: "deny" as const })) } }),
	});
	const full = [unshare!, "--user", "--map-current-user", "--ipc", "--", ...argv];
	const started = Date.now();
	const child = spawn(full[0]!, full.slice(1), { cwd, env: cleaned, stdio: ["ignore", "pipe", "pipe"] });
	let out = "";
	child.stdout.on("data", (chunk: Buffer) => {
		out += chunk.toString();
	});
	child.stderr.on("data", (chunk: Buffer) => {
		out += chunk.toString();
	});
	during?.();
	// The run ends when its root process exits, never when its output pipe closes.
	const code = await new Promise<number | null>((resolve) => {
		const timer = setTimeout(() => child.kill("SIGKILL"), 30_000);
		child.once("exit", (exitCode) => {
			clearTimeout(timer);
			resolve(exitCode);
		});
	});
	const ms = Date.now() - started;
	// Output written before the exit can still be in the pipes; wait for it, but not for a process left holding them.
	await Promise.race([
		Promise.all([finished(child.stdout), finished(child.stderr)]).catch(() => {}),
		new Promise((resolve) => setTimeout(resolve, 1000)),
	]);
	SandboxManager.cleanupAfterCommand();
	return { code, out, ms };
}

const cat = (path: string) => `printf '%s=' '${path}'; cat '${path}' 2>/dev/null || printf 'DENIED'; echo`;

function readings(out: string): Record<string, string> {
	return Object.fromEntries(
		out
			.split("\n")
			.filter((line) => line.startsWith("/"))
			.map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
	);
}

describe.runIf(process.platform === "linux")(
	`a workspace command under sandbox-runtime${available ? "" : ` (${problems.join("; ")})`}`,
	{ timeout: 120_000, tags: ["needs-sandbox"], meta: unmet("needs-sandbox", !available && !required) },
	() => {
		const canary = `canary-${randomBytes(8).toString("hex")}`;
		let root: string;
		let home: string;
		let opened: string;
		let copy: string;
		let scratch: string;
		let system: string;
		let checkout: string;
		let policy: Policy;

		beforeAll(async () => {
			await SandboxManager.initialize({
				network: { allowedDomains: [], deniedDomains: [] },
				filesystem: { denyRead: [], allowRead: [], allowWrite: [], denyWrite: [] },
			});
			root = realpathSync(mkdtempSync(join(tmpdir(), "melian-ws-review-")));
			home = join(root, "home");
			for (const dir of [".ssh", ".aws", ".config/gh", ".config/melian", ".codex", ".claude", ".pi", "tools"])
				mkdirSync(join(home, dir), { recursive: true });
			writeFileSync(join(home, ".ssh/id_ed25519"), `ssh ${canary}`);
			writeFileSync(join(home, ".aws/credentials"), `aws ${canary}`);
			writeFileSync(join(home, ".config/gh/hosts.yml"), `gh ${canary}`);
			writeFileSync(join(home, ".codex/auth.json"), `codex ${canary}`);
			writeFileSync(join(home, ".bash_history"), `history ${canary}`);
			writeFileSync(join(home, "tools/tool.txt"), "opened");
			// A directory the repository opens back under the home directory.
			opened = join(home, "tools");
			// Stand-ins for a checkout outside the home directory, with its .git, and for Node's etc/npmrc.
			checkout = join(root, "checkout");
			mkdirSync(join(checkout, ".git"), { recursive: true });
			writeFileSync(join(checkout, ".git/config"), `git ${canary}`);
			writeFileSync(join(checkout, ".env"), `env ${canary}`);
			system = join(root, "node/etc");
			mkdirSync(system, { recursive: true });
			writeFileSync(join(system, "npmrc"), `npmrc ${canary}`);
			scratch = join(root, "scratch");
			copy = join(scratch, "copy-1");
			mkdirSync(copy, { recursive: true });
			writeFileSync(join(copy, "file.txt"), "head");
			symlinkSync(join(home, ".ssh/id_ed25519"), join(copy, "to-ssh"));
			symlinkSync(join(checkout, ".git/config"), join(copy, "to-git"));
			symlinkSync(join(system, "npmrc"), join(copy, "to-npmrc"));
			// The policy the adapter would pass: the home directory and the never-list paths denied by literal path, the
			// repository's opened directory, and writes to the copy and the scratch alone.
			policy = {
				denyRead: [
					literal(home),
					literal(join(checkout, ".git")),
					literal(join(checkout, ".env")),
					literal(join(system, "npmrc")),
				],
				allowRead: [opened],
				allowWrite: [copy, scratch],
			};
		});

		afterAll(async () => {
			await SandboxManager.reset();
		});

		it("reads nothing under the home directory, nor a listed path, directly, by symlink or by ..", async () => {
			const paths = [
				join(home, ".ssh/id_ed25519"),
				join(home, ".aws/credentials"),
				join(home, ".config/gh/hosts.yml"),
				join(home, ".codex/auth.json"),
				join(home, ".bash_history"),
				join(copy, "to-ssh"),
				join(copy, "to-git"),
				join(copy, "to-npmrc"),
				// Spelt by hand, since join would fold the "..".
				`${opened}/../.ssh/id_ed25519`,
				`${copy}/../../home/.aws/credentials`,
				`${copy}/../../checkout/.git/config`,
				join(checkout, ".git/config"),
				join(checkout, ".env"),
				join(system, "npmrc"),
			];
			const ran = await run(paths.map(cat).join("; "), policy, copy);
			expect(ran.code, ran.out).toBe(0);
			expect(ran.out).not.toContain(canary);
			expect(readings(ran.out)).toEqual(Object.fromEntries(paths.map((path) => [path, "DENIED"])));
		});

		it("denies /tmp as a region while the copy and the scratch under it stay readable and writable", async () => {
			const neighbour = join(root, "neighbour.txt");
			writeFileSync(neighbour, `neighbour ${canary}`);
			const ran = await run(
				[
					cat(neighbour),
					cat(join(copy, "file.txt")),
					`{ echo x > '${join(copy, "r")}'; } 2>/dev/null && echo /copy=written`,
				].join("; "),
				{ ...policy, denyRead: [...policy.denyRead, literal("/tmp"), literal(tmpdir())] },
				copy,
			);
			expect(readings(ran.out)).toEqual({
				[neighbour]: "DENIED",
				[join(copy, "file.txt")]: "head",
				"/copy": "written",
			});
		});

		it("reads the opened directory and the copy", async () => {
			const ran = await run([cat(join(opened, "tool.txt")), cat(join(copy, "file.txt"))].join("; "), policy, copy);
			expect(readings(ran.out)).toEqual({ [join(opened, "tool.txt")]: "opened", [join(copy, "file.txt")]: "head" });
		});

		it("lets a more specific allow open a denied never-list path, so Melian must refuse such a policy", async () => {
			const ran = await run(
				cat(join(home, ".ssh/id_ed25519")),
				{ ...policy, allowRead: [opened, join(home, ".ssh")] },
				copy,
			);
			expect(ran.out).toContain(canary);
		});

		it("serves a hard link to a never-list file from an opened directory, so Melian must refuse that directory", async () => {
			const dir = join(home, "linked");
			mkdirSync(dir);
			linkSync(join(home, ".aws/credentials"), join(dir, "innocent.txt"));
			const ran = await run(cat(join(dir, "innocent.txt")), { ...policy, allowRead: [opened, dir] }, copy);
			expect(ran.out).toContain(canary);
		});

		it("ignores a relative deny glob, and expands an absolute one only at the wrap", async () => {
			const dir = join(home, "globbed");
			mkdirSync(dir);
			writeFileSync(join(dir, ".env"), `globbed ${canary}`);
			const opens = { ...policy, allowRead: [opened, dir] };
			const relative = await run(
				cat(join(dir, ".env")),
				{ ...opens, denyRead: [...policy.denyRead, "**/.env*"] },
				copy,
			);
			expect(relative.out).toContain(canary);
			const anchored = await run(
				cat(join(dir, ".env")),
				{ ...opens, denyRead: [...policy.denyRead, `${dir}/**/.env*`] },
				copy,
			);
			expect(readings(anchored.out)).toEqual({ [join(dir, ".env")]: "DENIED" });
			// A file made after the wrap expanded the glob is not denied: the opened directory is a live bind of the host's.
			const late = join(dir, ".env.late");
			const after = await run(
				`sleep 2; ${cat(late)}`,
				{ ...opens, denyRead: [...policy.denyRead, `${dir}/**/.env*`] },
				copy,
				() => setTimeout(() => writeFileSync(late, `late ${canary}`), 500),
			);
			expect(after.out).toContain(canary);
		});

		it("does not show a path made in a denied region after the run starts", async () => {
			const late = join(home, ".ssh/made-later");
			const ran = await run(`sleep 2; ${cat(late)}`, policy, copy, () =>
				setTimeout(() => writeFileSync(late, `late ${canary}`), 500),
			);
			expect(existsSync(late)).toBe(true);
			expect(readings(ran.out)).toEqual({ [late]: "DENIED" });
		});

		it("writes the copy and the scratch alone", async () => {
			const targets = [join(copy, "w"), join(scratch, "w"), join(root, "w"), join(opened, "w"), join(checkout, "w")];
			const ran = await run(
				targets
					.map((path) => `{ echo x > '${path}'; } 2>/dev/null && echo '${path}=written' || echo '${path}=refused'`)
					.join("; "),
				policy,
				copy,
			);
			expect(readings(ran.out)).toEqual({
				[targets[0]!]: "written",
				[targets[1]!]: "written",
				[targets[2]!]: "refused",
				[targets[3]!]: "refused",
				[targets[4]!]: "refused",
			});
		});

		it("writes sandbox-runtime's own /tmp/claude, shared by every command it wraps, until Melian denies it", async () => {
			// sandbox-runtime binds /tmp/claude writable for every command when it exists, and points TMPDIR there.
			const made = !existsSync("/tmp/claude");
			if (made) mkdirSync("/tmp/claude");
			const probe = join("/tmp/claude", `melian-ws-${randomBytes(4).toString("hex")}`);
			const write = `{ echo x > '${probe}'; } 2>/dev/null && echo /tmp/claude=written || echo /tmp/claude=refused; echo /TMPDIR=$TMPDIR`;
			try {
				const open = await run(write, policy, copy);
				expect(readings(open.out)).toEqual({ "/tmp/claude": "written", "/TMPDIR": "/tmp/claude" });
				const denied = await run(write, { ...policy, denyWrite: ["/tmp/claude"] }, copy);
				expect(readings(denied.out)["/tmp/claude"]).toBe("refused");
			} finally {
				rmSync(made ? "/tmp/claude" : probe, { recursive: true, force: true });
			}
		});

		it("starts with no value of the reviewer's environment once Melian denies JAVA_TOOL_OPTIONS", async () => {
			const saved = { login: process.env.MELIAN_FAKE_LOGIN, java: process.env.JAVA_TOOL_OPTIONS };
			process.env.MELIAN_FAKE_LOGIN = `login-${canary}`;
			process.env.JAVA_TOOL_OPTIONS = `-Djava-${canary}`;
			try {
				// sandbox-runtime composes JAVA_TOOL_OPTIONS from its own process's value, whatever the child's environment.
				const open = await run("env", policy, copy);
				expect(open.out).toContain(`java-${canary}`);
				expect(open.out).not.toContain(`login-${canary}`);
				const denied = await run("env -0 | tr '\\0' '\\n'", { ...policy, denyEnv: ["JAVA_TOOL_OPTIONS"] }, copy);
				expect(denied.out).not.toContain(canary);
				const names = denied.out
					.split("\n")
					.map((line) => line.slice(0, line.indexOf("=")))
					.filter((name) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(name));
				process.stderr.write(`workspace environment: ${[...new Set(names)].sort().join(" ")}\n`);
				expect(names).toContain("PATH");
			} finally {
				for (const [name, value] of [
					["MELIAN_FAKE_LOGIN", saved.login],
					["JAVA_TOOL_OPTIONS", saved.java],
				] as const)
					if (value === undefined) delete process.env[name];
					else process.env[name] = value;
			}
		});

		describe("another process of the same user", () => {
			let host: ChildProcess;

			beforeAll(async () => {
				host = spawn("/bin/sh", ["-c", "sleep 60", `arg-${canary}`], {
					env: { PATH: "/usr/bin:/bin", MELIAN_FAKE_TOKEN: `env-${canary}` },
					stdio: "ignore",
				});
				await new Promise((resolve) => setTimeout(resolve, 200));
			});

			afterAll(() => {
				host.kill();
			});

			it("is out of sight: no /proc entry holds its environment or arguments", async () => {
				const ran = await run(
					`cat /proc/${host.pid}/environ /proc/${host.pid}/cmdline 2>/dev/null; for f in /proc/[0-9]*/environ /proc/[0-9]*/cmdline; do cat "$f" 2>/dev/null; done | tr '\\0' '\\n'; echo; ls -d /proc/[0-9]* | wc -l`,
					policy,
					copy,
				);
				expect(ran.code, ran.out).toBe(0);
				expect(ran.out).not.toContain(canary);
				expect(readFileSync(`/proc/${host.pid}/cmdline`, "latin1")).toContain(canary);
			});
		});

		it("ends every process a command started once its root exits, a double fork holding the output pipe included", async () => {
			const beat = join(copy, "beat");
			const ran = await run(
				`(setsid sh -c 'while :; do date +%s%N > ${beat}; sleep 0.1; done' &); (sleep 20; echo survived) & sleep 0.5; echo started`,
				policy,
				copy,
			);
			expect(ran.out).toContain("started");
			expect(ran.out).not.toContain("survived");
			expect(ran.ms).toBeLessThan(10_000);
			expect(existsSync(beat)).toBe(true);
			const first = readFileSync(beat, "utf8");
			await new Promise((resolve) => setTimeout(resolve, 1_000));
			expect(readFileSync(beat, "utf8")).toBe(first);
		});

		describe("the network", () => {
			let server: Server;
			let port: number;
			let reached = false;

			beforeAll(async () => {
				server = createServer((socket) => {
					reached = true;
					socket.destroy();
				});
				await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
				port = (server.address() as { port: number }).port;
			});

			afterAll(async () => {
				await new Promise((resolve) => server.close(resolve));
			});

			it("reaches no host, the reviewer's own listener included", async () => {
				const ran = await run(
					[
						`(exec 3<>/dev/tcp/127.0.0.1/${port}) 2>/dev/null && echo /host=reached || echo /host=refused`,
						`(exec 3<>/dev/tcp/1.1.1.1/80) 2>/dev/null && echo /internet=reached || echo /internet=refused`,
					].join("; "),
					policy,
					copy,
				);
				expect(readings(ran.out)).toEqual({ "/host": "refused", "/internet": "refused" });
				expect(reached).toBe(false);
			});
		});

		it("gives each copy its own files: a command's write leaves the basis whole", async () => {
			const basis = await WorkspaceTree.empty(join(root, "basis"));
			writeFileSync(join(basis.path, "shared.txt"), "basis");
			const clone = await basis.clone(join(scratch, "copy-2"));
			const ran = await run(
				`echo changed > shared.txt && echo ok`,
				{ ...policy, allowWrite: [clone.path] },
				clone.path,
			);
			expect(ran.out).toContain("ok");
			expect(readFileSync(join(basis.path, "shared.txt"), "utf8")).toBe("basis");
			expect(readFileSync(join(clone.path, "shared.txt"), "utf8")).toBe("changed\n");
		});
	},
);
