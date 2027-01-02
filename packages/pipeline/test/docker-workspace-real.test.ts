import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { unmet } from "../../../test-needs.ts";
import { DockerAdapter, dockerSettings } from "../src/docker-workspace.ts";
import { Workspace } from "../src/workspace.ts";

// Every test here runs real commands in containers Docker starts under runsc, and needs Docker Engine, runsc registered
// as a runtime and Melian's kernel-check image. Where any is missing, as on CI's runners, the suite skips with the reason
// on standard error; MELIAN_WORKSPACE_DOCKER=1 makes it fail instead. Each container is named melian-ws-<this run's
// prefix>-<n>, and every one this suite made is removed by name after each test. The image is Melian's own kernel-check
// image, so the suite pulls nothing.

const image = dockerSettings.checkImage;
const recipe = { image, prepare: [] };
const docker = dockerSettings.paths.find((path) => existsSync(path)) ?? dockerSettings.paths[0];
const prefix = `melian-ws-t${randomBytes(4).toString("hex")}`;
let count = 0;
const names: string[] = [];
const name = () => {
	count += 1;
	const next = `${prefix}-${count}`;
	names.push(next);
	return next;
};

function call(...args: string[]): { status: number | null; stdout: string } {
	const result = spawnSync(docker, args, { env: {}, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
	return { status: result.status, stdout: result.stdout ?? "" };
}

const reason = await (async () => {
	const found = await DockerAdapter.find({ name });
	const refusal = await found.refusal(recipe);
	// This is the local terminal, so the tools' own text in the detail belongs beside the reason.
	return refusal === undefined ? undefined : [refusal.reason, refusal.detail].filter(Boolean).join(": ");
})();
const available = reason === undefined;
const required = process.env.MELIAN_WORKSPACE_DOCKER === "1";
const root = process.getuid?.() === 0;

// Vitest runs no hook of a file whose every suite it skips, so the reason for a skip is written as the file loads.
if (!available && !required) process.stderr.write(`skipped: Docker on gVisor cannot run here: ${reason}\n`);

beforeAll(() => {
	if (!available) throw new Error(`MELIAN_WORKSPACE_DOCKER=1, and Docker on gVisor cannot run here: ${reason}`);
});

const workspaces: Workspace[] = [];
const servers: Server[] = [];
const directories: string[] = [];

afterEach(async () => {
	for (const workspace of workspaces.splice(0)) await workspace.close();
	for (const server of servers.splice(0)) await new Promise((resolve) => server.close(resolve));
	for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
	for (const each of names.splice(0)) call("rm", "-f", each);
});

afterAll(() => {
	for (const each of names) call("rm", "-f", each);
});

async function open(): Promise<Workspace> {
	const adapter = await DockerAdapter.find({ name });
	expect(await adapter.refusal(recipe)).toBeUndefined();
	const workspace = await Workspace.open({
		recipe,
		adapter,
		writer: { trusted: true, by: "reviewer" },
		trustWriters: true,
	});
	workspaces.push(workspace);
	return workspace;
}

function ours(): string[] {
	return call("ps", "-a", "--format", "{{.Names}}")
		.stdout.split("\n")
		.filter((line) => line.startsWith(`${prefix}-`));
}

// The host's cgroup directory of a running container's `controller`, under cgroup v1 or v2, or undefined.
function cgroup(container: string, controller: string): string | undefined {
	const id = call("inspect", "--format", "{{.Id}}", container).stdout.trim();
	if (!/^[0-9a-f]{64}$/.test(id)) return undefined;
	return [
		`/sys/fs/cgroup/${controller}/docker/${id}`,
		`/sys/fs/cgroup/system.slice/docker-${id}.scope`,
		`/sys/fs/cgroup/docker/${id}`,
	].find((path) => existsSync(path));
}

function readNumber(path: string): number {
	return Number(readFileSync(path, "utf8").trim().split(/\s+/)[0]);
}

async function until<T>(read: () => T | undefined, timeout = 30_000): Promise<T> {
	const deadline = Date.now() + timeout;
	for (;;) {
		const value = read();
		if (value !== undefined) return value;
		if (Date.now() > deadline) throw new Error("timed out waiting");
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
}

const real = { tags: ["needs-sandbox"], meta: unmet("needs-sandbox", !available && !required) };

describe("a workspace in Docker on gVisor", { timeout: 180_000, ...real }, () => {
	it("names runsc and its release in its kind, and runs on gVisor's kernel", async () => {
		const adapter = await DockerAdapter.find({ name });
		expect(adapter.kind).toMatch(
			/^docker client \S+ server \S+ linux\/\S+ runsc \/\S+ release-\S+ seccomp \S+ cpus [1-4] user \d+:\d+$/,
		);
		const workspace = await open();
		const run = await workspace.run("uname -r; test -e /proc/keys && echo keys || echo no-keys");
		expect(run).toMatchObject({ exitCode: 0, bound: null });
		expect(run.output).toMatch(/^[0-9][^\n]*-gvisor\nno-keys\n$/);
	});

	it("runs a command with no capabilities, as nobody under a root Melian, seeing nothing of the host", async () => {
		const outside = mkdtempSync(join(tmpdir(), "melian-docker-canary-"));
		directories.push(outside);
		writeFileSync(join(outside, "canary"), "CANARY-FILE-91c2\n");
		process.env.MELIAN_WORKSPACE_CANARY = "CANARY-ENV-7f3e";
		try {
			const workspace = await open();
			await workspace.write([{ name: "note.txt", bytes: Buffer.from("from the host\n") }]);
			const run = await workspace.run(
				`id -u; grep CapEff /proc/self/status; env; cat ${join(outside, "canary")} 2>&1; cat note.txt; awk '$2 == "/" { print "root " $4 }' /proc/mounts; cat /etc/resolv.conf; hostname; echo made > made.txt`,
			);
			expect(run).toMatchObject({ exitCode: 0, bound: null, clean: true });
			const uid = root ? 65_534 : process.getuid?.();
			expect(run.output.startsWith(`${uid}\nCapEff:\t0000000000000000\n`)).toBe(true);
			expect(run.output).not.toContain("CANARY");
			expect(run.output).toContain("HOME=/tmp");
			expect(run.output).toContain("No such file or directory");
			expect(run.output).toContain("from the host");
			expect(run.output).toMatch(/^root ro,/m);
			expect(run.output).toContain("nameserver 127.0.0.1");
			expect(run.output).toContain("melian-ws\n");
			expect(statSync(join(workspace.path, "made.txt")).uid).toBe(uid);
		} finally {
			delete process.env.MELIAN_WORKSPACE_CANARY;
		}
	});

	it("reaches nothing on the network, the host's own listener included", async () => {
		const heard: string[] = [];
		const server = createServer((socket) => socket.on("data", (chunk) => heard.push(chunk.toString())));
		servers.push(server);
		await new Promise<void>((resolve) => server.listen(0, "0.0.0.0", resolve));
		const port = (server.address() as { port: number }).port;
		const gateway =
			call("network", "inspect", "bridge", "--format", "{{(index .IPAM.Config 0).Gateway}}").stdout.trim() ||
			"172.17.0.1";
		const workspace = await open();
		const run = await workspace.run(
			`ip -o link | grep -v ' lo:' | wc -l; for h in ${gateway} 1.1.1.1; do echo HELLO | timeout 3 nc -w 2 $h ${port}; echo rc=$?; done; timeout 3 wget -q -O - http://example.com; echo wget=$?`,
		);
		expect(run.output).toMatch(/^0\n/);
		expect(run.output).not.toContain("rc=0");
		expect(run.output).not.toContain("wget=0");
		expect(heard).toEqual([]);
	});

	it("leaves no container behind once a command ends, whatever it started", async () => {
		const workspace = await open();
		const run = await workspace.run("sleep 300 & sleep 300 & echo started");
		expect(run).toMatchObject({ exitCode: 0, bound: null });
		expect(ours()).toEqual([]);
	});

	it("ends a command at its time bound and removes its container", async () => {
		const workspace = await open();
		const started = Date.now();
		const run = await workspace.run("sleep 60", { timeout: 2_000 });
		expect(run.bound).toBe("time");
		expect(Date.now() - started).toBeLessThan(20_000);
		expect(ours()).toEqual([]);
	});

	it("holds /tmp to 1 GiB: a file of 1023 MiB fits, and one of 1025 MiB does not", async () => {
		const workspace = await open();
		const run = await workspace.run(
			"dd if=/dev/zero of=/tmp/a bs=1M count=1023 2>/dev/null; echo at=$?; rm /tmp/a; dd if=/dev/zero of=/tmp/b bs=1M count=1025 2>&1 | head -1; echo past=$?",
		);
		expect(run.output).toContain("at=0\n");
		expect(run.output).toContain("No space left on device");
	});

	// dd cuts its block at 2 GiB, so three hold the memory at once. The shell and gVisor's own pages count too, so the
	// test brackets the bound rather than hitting it to the byte; the host's cgroup holds the exact value.
	it("holds memory to 4 GiB with no swap past it, and cpu to four", async () => {
		const workspace = await open();
		const hold = (size: number) =>
			`for i in 1 2 3; do dd if=/dev/zero bs=${size}M count=1 2>/dev/null | sleep 6 & done; wait; echo done`;
		const under = await workspace.run(hold(1250), { timeout: 60_000 });
		expect(under).toMatchObject({ exitCode: 0, bound: null });
		expect(under.output).toContain("done");
		const running = workspace.run(hold(1450), { timeout: 60_000 });
		// The cgroup goes with the container, so its limits are read while the command runs.
		const limits = await until(() => {
			const container = ours()[0];
			if (container === undefined) return undefined;
			const memory = cgroup(container, "memory");
			const cpu = cgroup(container, "cpu");
			if (memory === undefined || cpu === undefined) return "unreadable" as const;
			try {
				if (existsSync(join(memory, "memory.limit_in_bytes")))
					return {
						memory: readNumber(join(memory, "memory.limit_in_bytes")),
						swap:
							readNumber(join(memory, "memory.memsw.limit_in_bytes")) -
							readNumber(join(memory, "memory.limit_in_bytes")),
						cpus: readNumber(join(cpu, "cpu.cfs_quota_us")) / readNumber(join(cpu, "cpu.cfs_period_us")),
					};
				const [quota, period] = readFileSync(join(cpu, "cpu.max"), "utf8").trim().split(" ");
				return {
					memory: readNumber(join(memory, "memory.max")),
					swap: readNumber(join(memory, "memory.swap.max")),
					cpus: Number(quota) / Number(period),
				};
			} catch {
				return undefined;
			}
		});
		const past = await running;
		expect(past.exitCode).toBe(137);
		if (limits === "unreadable")
			process.stderr.write("skipped part: the host's memory or cpu cgroup of a container cannot be read here\n");
		else {
			const share = / cpus ([1-4]) /.exec((await DockerAdapter.find({ name })).kind)?.[1];
			expect(limits).toEqual({ memory: 4 * 1024 ** 3, swap: 0, cpus: Number(share) });
		}
	});

	// Under runsc each process in the sandbox costs the host about two pids, so the decision measures what a command
	// gets at the limit: at least 512 processes. Past what the limit allows, the sandbox fails as a whole.
	it("gives a command at least 512 processes under the host's limit of 1280, and fails past it", async () => {
		const workspace = await open();
		const fork = (n: number) =>
			`n=0; while [ $n -lt ${n} ]; do sleep 30 2>/dev/null & n=$((n+1)); done; sleep 1; echo running $(ps -o pid | wc -l); sleep 2`;
		// The open's kernel check runs before the first command, in a container this suite names too.
		expect((await workspace.run("true")).exitCode).toBe(0);
		const running = workspace.run(fork(512), { timeout: 120_000 });
		const container = await until(() => ours()[0]);
		const pids = cgroup(container, "pids");
		let most = 0;
		let max: number | undefined;
		const watch = setInterval(() => {
			try {
				if (pids === undefined) return;
				max ??= readNumber(join(pids, "pids.max"));
				most = Math.max(most, readNumber(join(pids, "pids.current")));
			} catch {
				// The cgroup goes with the container.
			}
		}, 50);
		const at = await running.finally(() => clearInterval(watch));
		expect(at).toMatchObject({ exitCode: 0, bound: null });
		expect(Number(/running (\d+)/.exec(at.output)?.[1])).toBeGreaterThanOrEqual(512);
		if (pids === undefined)
			process.stderr.write("skipped part: the host's pids cgroup of a container cannot be read\n");
		else {
			expect(max).toBe(dockerSettings.processes);
			expect(most).toBeGreaterThan(512);
			expect(most).toBeLessThanOrEqual(dockerSettings.processes);
		}
		const past = await workspace.run(fork(1500), { timeout: 120_000 });
		expect(past.exitCode).not.toBe(0);
		expect(ours()).toEqual([]);
	});
});

const asRoot = describe.skipIf((!available && !required) || !root);

asRoot("a root Melian's copy in Docker on gVisor", { timeout: 180_000 }, () => {
	it("lets nobody write the copy after a reset and after a write", async () => {
		const workspace = await open();
		expect((await workspace.run("echo one > one.txt")).exitCode).toBe(0);
		await workspace.reset();
		expect(await workspace.run("echo two > two.txt && ls")).toMatchObject({ exitCode: 0 });
		await workspace.reset();
		await workspace.write([{ name: "a/b.txt", bytes: Buffer.from("b") }]);
		const run = await workspace.run("echo c > a/c.txt && echo more >> a/b.txt && cat a/b.txt");
		expect(run).toMatchObject({ exitCode: 0, output: "bmore\n" });
	});

	it("lets nobody add a file beside one a root write put in new directories", async () => {
		const workspace = await open();
		await workspace.write([{ name: "new/dir/file", bytes: Buffer.from("f") }]);
		const run = await workspace.run("echo s > new/dir/sibling && ls new/dir");
		expect(run).toMatchObject({ exitCode: 0, output: "file\nsibling\n" });
		expect(statSync(join(workspace.path, "new/dir/file")).uid).toBe(65_534);
	});

	it("keeps a host process running as nobody out of the copy while a container writes it", async () => {
		const workspace = await open();
		const running = workspace.run("i=0; while [ $i -lt 30 ]; do echo $i >> log.txt; i=$((i+1)); sleep 0.1; done");
		await until(() => (existsSync(join(workspace.path, "log.txt")) ? true : undefined));
		const peek = spawnSync("cat", [join(workspace.path, "log.txt")], { uid: 65_534, gid: 65_534, encoding: "utf8" });
		expect(peek.status).not.toBe(0);
		expect(peek.stderr).toContain("Permission denied");
		expect((await running).exitCode).toBe(0);
	});
});

describe("a Melian killed mid-command", { timeout: 120_000, ...real }, () => {
	const fixture = fileURLToPath(new URL("fixtures/docker-workspace-crash.ts", import.meta.url));
	const children: ChildProcess[] = [];

	afterEach(() => {
		for (const child of children.splice(0)) child.kill("SIGKILL");
	});

	// Another Melian, running a command that never ends, and the folder that holds its copy.
	async function another(): Promise<{ child: ChildProcess; folder: string; container: string }> {
		const mark = `${prefix}-k${children.length}`;
		const child = spawn(process.execPath, ["--conditions=@melian-agent/source", fixture, mark], {
			stdio: ["ignore", "pipe", "inherit"],
		});
		children.push(child);
		let printed = "";
		child.stdout!.on("data", (chunk) => {
			printed += chunk;
		});
		const path = await until(() => (printed.endsWith("\n") ? printed.trim() : undefined), 60_000);
		const container = ours().find((each) => each.startsWith(mark))!;
		names.push(container);
		directories.push(dirname(path));
		return { child, folder: dirname(path), container };
	}

	// Issue 880: nothing ended the container of a Melian that died, so its command ran until a person stopped it.
	it("leaves a container and a folder that the next open ends and removes, and a live Melian's stay", async () => {
		const [dead, alive] = [await another(), await another()];
		dead.child.kill("SIGKILL");
		await until(() => (dead.child.signalCode === "SIGKILL" ? true : undefined));
		// Nothing is asserted here: any other Melian on this host may already have swept what the dead one left.

		await open();

		expect(ours()).not.toContain(dead.container);
		expect(existsSync(dead.folder)).toBe(false);
		expect(ours()).toContain(alive.container);
		expect(existsSync(alive.folder)).toBe(true);
	});

	// Finding 72805b9a95c50b55: a label's own line break read as another container, which the sweep then removed.
	it("removes no container but one whose own label names an owner that is gone", async () => {
		const { child, folder, container } = await another();
		const gone = basename(folder).replace("melian-workspace-", "");
		const label = `melian.user=${process.getuid?.()}`;
		const make = (...labels: string[]) => {
			const args = labels.flatMap((each) => ["--label", each]);
			return call("create", "--name", name(), "--network", "none", ...args, image, "true").stdout.trim();
		};
		const bystander = make();
		expect(bystander).toMatch(/^[0-9a-f]{64}$/);
		const kept = [
			bystander,
			make(label, `melian.owner=x\n${bystander} ${gone}`),
			make(label, `melian.owner=x"\n"${bystander}" "${gone}`),
			make(label, `melian.owner=${gone} `),
			make(label, `melian.owner=${gone}\n`),
			make(label),
			make(`melian.user=${process.getuid?.()}0`, `melian.owner=${gone}`),
		];
		child.kill("SIGKILL");
		await until(() => (child.signalCode === "SIGKILL" ? true : undefined));

		await open();

		expect(ours()).not.toContain(container);
		const left = call("ps", "-a", "--no-trunc", "--format", "{{.ID}}").stdout.split("\n");
		expect(kept.filter((id) => !left.includes(id))).toEqual([]);
	});
});
