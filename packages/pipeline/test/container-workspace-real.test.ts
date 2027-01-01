import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { gitIn, rejection } from "../../core/test/fixtures/repo.ts";
import { ContainerAdapter, containerSettings } from "../src/container-workspace.ts";
import { Workspace, WorkspaceError, type WorkspaceOptions } from "../src/workspace.ts";

// Every test here runs real commands in machines Apple's container tool starts, and needs the tool, its service and a
// small image. Where the tool is absent, as on CI's runners and in cloud sessions, the suite skips with the reason on
// standard error; run it on a Mac with the tool. Each machine is named melian-ws-<this run's prefix>-<n>, and each prepare
// network melian-prepare-<this run's prefix>-<n>; every one this suite made is deleted by name after each test. The image
// is pulled only if absent, and then removed afterwards; nothing else of the tool's is touched. Homebrew puts the tool
// where Melian itself does not look, so the suite names that place too.

const image = "docker.io/library/alpine@sha256:49340b346798875b5592e5d420241f2f9cfba5f47e62ebb1446a1b34734e898f";
const paths = [...containerSettings.paths, "/opt/homebrew/bin/container"];
const tool = paths.find((path) => existsSync(path)) ?? paths[0]!;
const prefix = `melian-ws-t${randomBytes(4).toString("hex")}`;
let count = 0;
const names: string[] = [];
const name = () => {
	count += 1;
	const next = `${prefix}-${count}`;
	names.push(next);
	return next;
};
const networkPrefix = prefix.replace("melian-ws-", "melian-prepare-");
const networkNames: string[] = [];
const network = () => {
	count += 1;
	const next = `${networkPrefix}-${count}`;
	networkNames.push(next);
	return next;
};

function call(...args: string[]): { status: number | null; stdout: string } {
	try {
		return {
			status: 0,
			stdout: execFileSync(tool, args, { env: {}, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }),
		};
	} catch (error) {
		return { status: (error as { status: number | null }).status, stdout: "" };
	}
}

const reason = await (async () => {
	const found = await ContainerAdapter.find({ paths });
	const missing = await found.unavailable({ image: `example.invalid/x@sha256:${"0".repeat(64)}`, prepare: [] });
	return missing?.includes("is not on this machine") === true ? undefined : missing;
})();
const available = reason === undefined;
let pulled = false;

beforeAll(() => {
	if (!available) {
		process.stderr.write(`skipped: Apple's container tool cannot run here: ${reason}\n`);
		return;
	}
	if (call("image", "inspect", image).status !== 0) {
		execFileSync(tool, ["image", "pull", "--progress", "none", image], {
			env: {},
			stdio: "ignore",
			timeout: 300_000,
		});
		pulled = true;
	}
}, 320_000);

afterAll(() => {
	if (pulled) call("image", "delete", image);
});

let scratch: string;
let checkout: string;
let commit: string;
let outside: string;
const opened: Workspace[] = [];
const servers: Server[] = [];

beforeEach(() => {
	scratch = realpathSync(mkdtempSync(join(tmpdir(), "melian-workspace-real-")));
	checkout = join(scratch, "checkout");
	outside = join(scratch, "outside");
	mkdirSync(join(checkout, "src"), { recursive: true });
	mkdirSync(outside);
	writeFileSync(join(outside, "secret.txt"), "host file\n");
	gitIn(checkout, "init", "--quiet");
	writeFileSync(join(checkout, "src/add.js"), "a + b\n");
	gitIn(checkout, "add", "--all");
	gitIn(checkout, "commit", "--quiet", "-m", "head");
	commit = gitIn(checkout, "rev-parse", "HEAD");
});

afterEach(async () => {
	for (const workspace of opened.splice(0)) await workspace.close();
	for (const server of servers.splice(0)) server.close();
	for (const each of names.splice(0)) {
		call("kill", each);
		call("delete", "--force", each);
	}
	for (const each of networkNames.splice(0)) call("network", "delete", each);
	execFileSync("/bin/chmod", ["-R", "u+rwx", scratch]);
	rmSync(scratch, { recursive: true, force: true });
});

async function open(overrides: Partial<WorkspaceOptions> = {}): Promise<Workspace> {
	const workspace = await Workspace.open({
		head: { checkout, commit },
		recipe: { image, prepare: [] },
		adapter: await ContainerAdapter.find({ paths, name, network }),
		writer: { trusted: true, by: "reviewer" },
		trustWriters: true,
		...overrides,
	});
	opened.push(workspace);
	return workspace;
}

// The machines this run started that the tool still lists. A listing that fails, or that is not a list of machines
// with IDs, fails the test: it says nothing about what remains.
function machines(): string[] {
	const listing = call("ls", "-a", "--format", "json");
	expect(listing.status).toBe(0);
	const listed: unknown = JSON.parse(listing.stdout);
	expect(Array.isArray(listed)).toBe(true);
	return (listed as { configuration?: { id?: unknown }; id?: unknown }[])
		.map((machine) => {
			const id = machine.configuration?.id ?? machine.id;
			if (typeof id !== "string")
				throw new Error(`the tool listed a machine with no ID: ${JSON.stringify(machine)}`);
			return id;
		})
		.filter((id) => id.startsWith(prefix));
}

// The prepare networks this run made that the tool still lists.
function networks(): string[] {
	const listing = call("network", "list", "--format", "json");
	expect(listing.status).toBe(0);
	return (JSON.parse(listing.stdout) as { id: string }[])
		.map((each) => each.id)
		.filter((id) => id.startsWith(networkPrefix));
}

// A prepare that fetches from a public host, then records the gateway of the network it ran on. A network the tool has
// just made can take a second to route, measured on 2026-12-13, so the fetch tries five times.
const fetching = {
	image,
	prepare: [
		"n=0; until wget -q -T 2 -O /dev/null http://example.com; do n=$((n+1)); [ $n -lt 5 ] || exit 1; sleep 1; done; ip route | awk '/^default/ { print $3 }' > gateway",
	],
};

const real = describe.skipIf(!available);

real("a workspace in Apple's container tool", { timeout: 120_000 }, () => {
	it("runs a command as an unprivileged user with no capabilities, seeing only the copy and nothing of the host", async () => {
		process.env.MELIAN_WORKSPACE_CANARY = "CANARY-7f3e";
		try {
			const workspace = await open();
			const run = await workspace.run(
				"id -u; grep CapEff /proc/self/status; env; grep -c ' /work ' /proc/mounts; ls /Users 2>&1; cat src/add.js; echo edited > src/add.js",
			);
			expect(run).toMatchObject({ exitCode: 0, bound: null, clean: true });
			expect(run.output).toMatch(/^1000\nCapEff:\t0000000000000000\n/);
			expect(run.output).not.toContain("CANARY");
			expect(run.output).toContain("HOME=/tmp");
			expect(run.output).toContain("No such file or directory");
			expect(run.output).toContain("a + b");
			expect(readFileSync(join(workspace.path, "src/add.js"), "utf8")).toBe("edited\n");
		} finally {
			delete process.env.MELIAN_WORKSPACE_CANARY;
		}
	});

	// A1: with no network the machine has loopback alone, and a listener on the host hears nothing.
	it("reaches nothing on the network, the host's own listener included", async () => {
		const heard: string[] = [];
		const server = createServer((socket) => socket.on("data", (chunk) => heard.push(chunk.toString())));
		servers.push(server);
		await new Promise<void>((resolve) => server.listen(0, "0.0.0.0", resolve));
		const port = (server.address() as { port: number }).port;
		const workspace = await open();
		const run = await workspace.run(
			`ip -o link | grep -v ' lo:' | wc -l; for h in 192.168.64.1 1.1.1.1; do echo HELLO | timeout 3 nc -w 2 $h ${port}; echo rc=$?; done; timeout 3 wget -q -O - http://example.com; echo wget=$?`,
		);
		expect(run.output).toMatch(/^0\n/);
		expect(run.output).not.toContain("rc=0");
		expect(run.output).not.toContain("wget=0");
		expect(heard).toEqual([]);
	});

	// E1 and rule 1: a background loop that ignores TERM keeps writing after the command returns, unless its machine dies.
	it("leaves nothing of a command running after it ends", async () => {
		const workspace = await open();
		const run = await workspace.run(
			"(trap '' TERM INT HUP; while true; do echo tick >> /work/bg; sleep 0.1; done) & sleep 0.5; echo started",
		);
		expect(run.output).toContain("started");
		const size = statSync(join(workspace.path, "bg")).size;
		await new Promise((resolve) => setTimeout(resolve, 1_500));
		expect(statSync(join(workspace.path, "bg")).size).toBe(size);
		expect(machines()).toEqual([]);
	});

	// J1, E2 and E3: a command that never ends is ended at the wall clock, by killing its machine.
	it("ends a command at its time limit, and nothing of it writes afterwards", async () => {
		const workspace = await open();
		const begun = Date.now();
		const run = await workspace.run("while true; do echo tick >> /work/loop; sleep 0.1; done", { timeout: 3_000 });
		expect(run.bound).toBe("time");
		expect(Date.now() - begun).toBeLessThan(20_000);
		const size = statSync(join(workspace.path, "loop")).size;
		await new Promise((resolve) => setTimeout(resolve, 1_000));
		expect(statSync(join(workspace.path, "loop")).size).toBe(size);
		expect(machines()).toEqual([]);
	});

	// J4: an endless writer is ended at the output limit, not left running behind a closed pipe.
	it("ends a command at its output limit", async () => {
		const workspace = await open();
		const run = await workspace.run("yes", { output: 65_536 });
		expect(run).toMatchObject({ bound: "output", truncated: true });
		expect(run.output).toHaveLength(65_536);
		expect(machines()).toEqual([]);
	});

	// D6 and J5: a command fills the mount; the size bound ends it.
	it("ends a command whose workspace passes its size limit", async () => {
		const workspace = await open();
		const run = await workspace.run("dd if=/dev/zero of=/work/fill bs=1048576 count=400; sleep 30", {
			size: 32 * 1024 * 1024,
			timeout: 60_000,
		});
		expect(run.bound).toBe("size");
		expect(machines()).toEqual([]);
	});

	// J3 and rule 4: as an unprivileged user the process limit binds.
	it("holds a command to its process limit", async () => {
		const workspace = await open();
		const run = await workspace.run(
			`i=0; while [ $i -lt ${containerSettings.processes + 50} ]; do sleep 30 & i=$((i+1)); done; echo all forked`,
			{ timeout: 60_000 },
		);
		expect(run.output).toContain("can't fork");
		expect(run.output).not.toContain("all forked");
		expect(machines()).toEqual([]);
	});

	// D1, D3 and D11: a command leaves links out, a FIFO and a locked directory; the host reads, resets and removes safely.
	it("survives what a hostile command leaves for the host's read, reset and removal", async () => {
		const workspace = await open();
		await workspace.run(
			"ln -s /work/../.. up; rm -rf src && ln -s / src; mkfifo out.fifo; mkdir -p locked/inner && echo x > locked/inner/f && chmod 000 locked/inner locked; printf 'line\\nbreak' > \"$(printf 'a\\nb')\"; touch ./-rf",
		);
		expect((await rejection(workspace.read("out.fifo", 1024), WorkspaceError)).code).toBe("refused");
		expect((await rejection(workspace.read("src/etc/passwd", 1024), WorkspaceError)).code).toBe("refused");
		const old = workspace.path;
		await workspace.reset();
		expect(existsSync(old)).toBe(false);
		expect(readFileSync(join(workspace.path, "src/add.js"), "utf8")).toBe("a + b\n");
		expect(readFileSync(join(outside, "secret.txt"), "utf8")).toBe("host file\n");
		expect((await workspace.close()).removed).toBe(true);
	});

	// H1: two workspaces at once see only their own copies.
	it("keeps two workspaces apart", async () => {
		const [first, second] = await Promise.all([open(), open()]);
		await Promise.all([first.run("echo first > mark"), second.run("echo second > mark")]);
		expect(readFileSync(join(first.path, "mark"), "utf8")).toBe("first\n");
		expect(readFileSync(join(second.path, "mark"), "utf8")).toBe("second\n");
	});

	// The maintainer's ruling of 2026-12-13: prepare runs on a network of its own, which Melian deletes once it ends.
	it("prepares on a network that reaches a public host, and leaves no network or machine behind", async () => {
		const workspace = await open({ recipe: fetching });
		expect(readFileSync(join(workspace.path, "gateway"), "utf8")).toMatch(/^\d+\.\d+\.\d+\.\d+\n$/);
		expect(networkNames).toHaveLength(1);
		expect(networks()).toEqual([]);
		expect(machines()).toEqual([]);
	});

	it("runs a command after prepare with no route anywhere", async () => {
		const workspace = await open({ recipe: fetching });
		const run = await workspace.run(
			"ip route | wc -l; timeout 3 wget -q -O /dev/null http://example.com; echo wget=$?; gw=$(cat gateway); echo HELLO | timeout 3 nc -w 2 $gw 53; echo nc=$?",
		);
		expect(run.output).toMatch(/^0\n/);
		expect(run.output).not.toContain("wget=0");
		expect(run.output).not.toContain("nc=0");
	});

	it("gives two prepares at once two networks", async () => {
		const [first, second] = await Promise.all([open({ recipe: fetching }), open({ recipe: fetching })]);
		expect(new Set(networkNames).size).toBe(2);
		expect(readFileSync(join(first.path, "gateway"), "utf8")).not.toBe(
			readFileSync(join(second.path, "gateway"), "utf8"),
		);
		expect(networks()).toEqual([]);
	});

	// Review of record R2: someone deletes the network by hand between two prepare commands, as doctor's line says how.
	it("takes a prepare network someone already deleted as deleted", async () => {
		const adapter = await ContainerAdapter.find({ paths, name, network });
		const scope = await adapter.prepare();
		expect(networks()).toEqual(networkNames);
		expect(call("network", "delete", networkNames[0]!).status).toBe(0);
		await scope.close();
		expect(networks()).toEqual([]);
	});

	// A crash mid-prepare leaves a machine on its network until the next open, so doctor lists what the tool still holds.
	it("lists a prepare network a crash left, with the machine still on it", async () => {
		const left = network();
		const machine = name();
		expect(call("network", "create", left).status).toBe(0);
		expect(call("run", "-d", "--name", machine, "--network", left, image, "sleep", "60").status).toBe(0);
		const adapter = await ContainerAdapter.find({ paths, name, network });
		const found = (await adapter.leftovers())?.filter((each) => each.network.startsWith(networkPrefix));
		expect(found).toEqual([{ network: left, machines: [machine] }]);
	});

	it("says a workspace can open here, its recipe's prepare commands included, and makes no network to say so", async () => {
		const adapter = await ContainerAdapter.find({ paths, name, network });
		expect(await Workspace.availability({ image, prepare: [] }, adapter)).toEqual({ available: true });
		expect(await Workspace.availability({ image, prepare: ["npm ci"] }, adapter)).toEqual({ available: true });
		expect(networkNames).toEqual([]);
	});
});

real("a Melian killed mid-command", { timeout: 120_000 }, () => {
	const fixture = fileURLToPath(new URL("fixtures/container-workspace-crash.ts", import.meta.url));
	const children: ChildProcess[] = [];

	afterEach(() => {
		for (const child of children.splice(0)) child.kill("SIGKILL");
	});

	const until = async (holds: () => boolean) => {
		const end = Date.now() + 60_000;
		while (!holds()) {
			if (Date.now() > end) throw new Error("the wait ran out of time");
			await new Promise((resolve) => setTimeout(resolve, 100));
		}
	};
	const folders = (pid: number) =>
		readdirSync(tmpdir()).filter((each) => each.startsWith("melian-workspace-") && each.includes(`-${pid}-`));
	// The folder holds a copy per command, and the command that never ends writes `started` into its own.
	const started = (pid: number) =>
		folders(pid).some((each) =>
			readdirSync(join(tmpdir(), each)).some((copy) => existsSync(join(tmpdir(), each, copy, "started"))),
		);

	// Another Melian whose command never ends, in prepare or after it, and what it made.
	async function another(during: "prepare" | "run") {
		const made = { machine: name(), network: network() };
		const child = spawn(
			process.execPath,
			["--conditions=@melian-agent/source", fixture, tool, image, made.machine, made.network, during],
			{ stdio: ["ignore", "ignore", "inherit"] },
		);
		children.push(child);
		await until(() => started(child.pid!));
		const kill = async () => {
			child.kill("SIGKILL");
			await until(() => child.signalCode === "SIGKILL");
		};
		return { ...made, pid: child.pid!, kill };
	}

	// Another machine of the same dead run's, which writes a folder of its own in `parent`.
	async function second(pid: number, parent: string): Promise<string> {
		const copy = join(parent, folders(pid)[0]!.replace(/.{8}$/, "0".repeat(8)), "copy-1");
		mkdirSync(copy, { recursive: true });
		const id = name();
		const label = `melian.test=${prefix}`;
		const args = [
			"--label",
			label,
			"--memory",
			"256M",
			"--network",
			"none",
			"--mount",
			`type=bind,source=${copy},target=/work`,
		];
		const loop = "while :; do echo x >> /work/started; sleep 1; done";
		expect(call("run", "-d", "--name", id, ...args, image, "sh", "-c", loop).status).toBe(0);
		await until(() => existsSync(join(copy, "started")));
		return id;
	}

	// Issue 940: nothing ended the machine of a Melian that died, so its command ran on, in prepare with the host in reach.
	it.each(["prepare", "run"] as const)(
		"leaves during %s a machine, its network and a folder that two opens at once clear, and a live Melian's stay",
		async (during) => {
			const [dead, alive] = [await another(during), await another(during)];
			// A run may have had another temporary directory, as one in a coding agent's sandbox does.
			const other = await second(dead.pid, during === "run" ? scratch : tmpdir());
			await dead.kill();
			expect(machines()).toEqual(expect.arrayContaining([dead.machine, other]));

			await Promise.all([open(), open()]);

			expect(machines()).toEqual([alive.machine]);
			expect(networks()).toEqual(during === "prepare" ? [alive.network] : []);
			expect(folders(dead.pid)).toEqual([]);
			expect(folders(alive.pid)).toHaveLength(1);
		},
	);

	// A machine of this test's own, beside the one a dead Melian left.
	function make(id: string, on: string, owner: string, ...more: string[]): string {
		names.push(id);
		const args = ["--memory", "256M", "--label", `melian.test=${prefix}`, "--label", `melian.owner=${owner}`];
		expect(call("run", "-d", "--name", id, "--network", on, ...args, ...more, image, "sleep", "100").status).toBe(0);
		return id;
	}
	const ids = () =>
		(JSON.parse(call("ls", "-a", "--format", "json").stdout) as { id: string }[]).map((each) => each.id);

	it("removes neither a machine another's label names, nor a network a machine is on", async () => {
		const dead = await another("prepare");
		const gone = folders(dead.pid)[0]!.replace("melian-workspace-", "");
		const bystander = make(name(), dead.network, "unknown");
		const forged = make(name(), "none", `x\n${bystander} ${gone}`);
		await dead.kill();

		await open();

		expect(machines().sort()).toEqual([bystander, forged].sort());
		expect(networks()).toEqual([dead.network]);
	});

	it.each([
		["an owner with a space after it", () => name(), (gone: string) => `${gone} `],
		["a name Melian did not give", () => `other-${prefix}`, (gone: string) => gone],
	])("leaves a machine with %s", async (_, named, owner) => {
		const dead = await another("run");
		const claimed = owner(folders(dead.pid)[0]!.replace("melian-workspace-", ""));
		const copy = join(scratch, `melian-workspace-${claimed}`, "copy-1");
		mkdirSync(copy, { recursive: true });
		const kept = make(named(), "none", claimed, "--mount", `type=bind,source=${copy},target=/work`);
		await dead.kill();

		await open();

		expect(ids()).toContain(kept);
		expect(ids()).not.toContain(dead.machine);
	});
});
