import { EventEmitter } from "node:events";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { PassThrough } from "node:stream";
import { Owner, type ProcessEntry } from "@melian-agent/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { rejection } from "../../core/test/fixtures/repo.ts";
import {
	ContainerAdapter,
	type ContainerAdapterOptions,
	containerSettings,
	type ToolProcess,
	type ToolResult,
} from "../src/container-workspace.ts";
import { WorkspaceError, workspaceLimits } from "../src/workspace.ts";
import { sweepWorkspaces } from "../src/workspace-sweep.ts";

// The adapter against a fake tool. The fake process has no kill method, as ToolProcess has none: the adapter can end a
// command only by asking the tool to kill its machine by name, and these tests prove each path that does.

const image = `example.invalid/image@sha256:${"a".repeat(64)}`;
const request = { directory: "/scratch/copy-1", command: "npm test", image, reach: "none" as const };

class FakeProcess extends EventEmitter implements ToolProcess {
	readonly stdout: PassThrough | null;
	readonly stderr: PassThrough | null;

	constructor(pipes = true) {
		super();
		this.stdout = pipes ? new PassThrough() : null;
		this.stderr = pipes ? new PassThrough() : null;
	}

	close(code: number | null): void {
		this.stdout?.end();
		this.stderr?.end();
		setImmediate(() => this.emit("close", code, null));
	}
}

class FakeTool {
	readonly calls: (readonly string[])[] = [];
	readonly spawns: (readonly string[])[] = [];
	readonly answers = new Map<string, ToolResult>();
	readonly processes: FakeProcess[] = [];
	// What a kill does to the running client: exit it, or leave it.
	killExits = true;

	options(more: Partial<ContainerAdapterOptions> = {}): ContainerAdapterOptions {
		return {
			platform: "darwin",
			paths: [process.execPath],
			grace: 20,
			name: () => "melian-ws-test",
			network: () => "melian-prepare-test",
			call: async (_, args) => {
				this.calls.push(args);
				if (args[0] === "kill" && this.killExits) for (const each of this.processes) each.close(137);
				return this.answers.get(args.join(" ")) ?? (args[0] === "--version" ? version : ok);
			},
			spawn: (_, args) => {
				this.spawns.push(args);
				const process = new FakeProcess();
				this.processes.push(process);
				return process;
			},
			...more,
		};
	}
}

const ok: ToolResult = { code: 0, stdout: "", stderr: "" };
const version: ToolResult = {
	code: 0,
	stdout: "container CLI version 1.7.1 (build: release, commit: a15b460)\n",
	stderr: "",
};
const notFound: ToolResult = {
	code: 1,
	stdout: "",
	stderr: 'Error: notFound: "container with ID melian-ws-test not found"',
};

// A label that names this process as the owner, as a later sweep reads it.
const ownLabel = expect.toSatisfy(
	(label: string) =>
		label.startsWith("melian.owner=") && Owner.parse(label.slice("melian.owner=".length))?.pid === process.pid,
);

function marker(args: readonly string[]): string {
	return args.at(-2)!;
}

describe("find", () => {
	it("names the tool's version as its kind", async () => {
		const adapter = await ContainerAdapter.find(new FakeTool().options());
		expect(adapter.kind).toBe("container 1.7.1");
		expect(await adapter.unavailable({ image, prepare: [] })).toBeUndefined();
	});

	// Findings 8ddab78d11d420b2, 8948e656b433e89d, afd71040935af3a0 and 48964347b2d61dbc.
	it("gives every call outside a sweep 30 seconds", async () => {
		const tool = new FakeTool();
		const { call, ...options } = tool.options();
		const timeouts: [string, number][] = [];
		const adapter = await ContainerAdapter.find({
			...options,
			call: (path, args, timeout) => {
				timeouts.push([args.slice(0, 2).join(" "), timeout]);
				return call!(path, args, timeout);
			},
		});
		await adapter.unavailable({ image, prepare: [] });
		await (await adapter.prepare()).close();
		await adapter.start(request, () => {}).end();
		expect(timeouts).toEqual([
			["--version", 30_000],
			["system status", 30_000],
			["image inspect", 30_000],
			["network create", 30_000],
			["network delete", 30_000],
			["kill melian-ws-test", 30_000],
			["delete --force", 30_000],
		]);
	});

	it("opens nothing off macOS, without asking the tool", async () => {
		const tool = new FakeTool();
		const adapter = await ContainerAdapter.find(tool.options({ platform: "linux" }));
		expect(await adapter.unavailable({ image, prepare: [] })).toBe("the container adapter runs on macOS");
		expect(tool.calls).toEqual([]);
		expect(() => adapter.start(request, () => {})).toThrow("the container adapter runs on macOS");
	});

	it("opens nothing where the tool is not installed, naming where it looked", async () => {
		const adapter = await ContainerAdapter.find({ platform: "darwin", paths: ["/absent/one", "/absent/two"] });
		expect(await adapter.unavailable({ image, prepare: [] })).toBe(
			"Apple's container tool is not at /absent/one or /absent/two",
		);
	});

	it("looks for the tool where Apple's installer puts it, then where Homebrew does, and nowhere else", () => {
		expect(containerSettings.paths).toEqual(["/usr/local/bin/container", "/opt/homebrew/bin/container"]);
	});

	it.each([
		["the installer's alone", ["installer"], "installer"],
		["Homebrew's alone", ["homebrew"], "homebrew"],
		["the installer's where both are there", ["installer", "homebrew"], "installer"],
	])("uses %s, by its place in the list", async (_, present, used) => {
		const directory = mkdtempSync(join(tmpdir(), "melian-container-find-"));
		try {
			const [installer, homebrew] = [join(directory, "installer"), join(directory, "homebrew")];
			// Homebrew's is a link into the folder that holds the version it installed.
			for (const each of present)
				if (each === "homebrew") symlinkSync(process.execPath, homebrew);
				else writeFileSync(installer, "");
			const tools: string[] = [];
			const call = async (tool: string) => {
				tools.push(tool);
				return version;
			};
			const adapter = await ContainerAdapter.find({ platform: "darwin", paths: [installer, homebrew], call });
			expect(adapter.kind).toBe("container 1.7.1");
			expect(tools).toEqual([join(directory, used)]);
		} finally {
			rmSync(directory, { recursive: true, force: true });
		}
	});

	it("opens nothing for a tool whose version call fails, though it prints a version", async () => {
		const tool = new FakeTool();
		tool.answers.set("--version", { ...version, code: 1 });
		const adapter = await ContainerAdapter.find(tool.options());
		expect(await adapter.unavailable({ image, prepare: [] })).toContain("did not name a version");
	});

	it("opens nothing for a tool that names no version", async () => {
		const tool = new FakeTool();
		tool.answers.set("--version", { code: 0, stdout: "something else\n", stderr: "" });
		const adapter = await ContainerAdapter.find(tool.options());
		expect(await adapter.unavailable({ image, prepare: [] })).toContain("did not name a version");
	});
});

describe("unavailable", () => {
	it("says so when the service is not running", async () => {
		const tool = new FakeTool();
		tool.answers.set("system status", { code: 1, stdout: "", stderr: "not running" });
		const adapter = await ContainerAdapter.find(tool.options());
		expect(await adapter.unavailable({ image, prepare: [] })).toContain("container system start");
	});

	it("says how to pull an image the machine does not hold, and pulls nothing itself", async () => {
		const tool = new FakeTool();
		tool.answers.set(`image inspect ${image}`, { code: 1, stdout: "", stderr: "notFound" });
		const adapter = await ContainerAdapter.find(tool.options());
		expect(await adapter.unavailable({ image, prepare: [] })).toContain(`container image pull ${image}`);
		expect(tool.calls.some((args) => args.includes("pull"))).toBe(false);
	});

	// The maintainer's ruling of 2026-12-13: prepare may reach the host on macOS. Asking creates and runs nothing.
	it("opens for a recipe with prepare commands, creating and running nothing to say so", async () => {
		const tool = new FakeTool();
		const adapter = await ContainerAdapter.find(tool.options());
		tool.calls.length = 0;
		expect(await adapter.unavailable({ image, prepare: ["npm ci"] })).toBeUndefined();
		expect(tool.calls).toEqual([
			["system", "status"],
			["image", "inspect", image],
		]);
		expect(tool.spawns).toEqual([]);
	});
});

describe("prepare", () => {
	it("names what its prepare network reaches", async () => {
		const found = await ContainerAdapter.find(new FakeTool().options());
		expect([found.reach, found.unprepared, found.keeps]).toEqual(["internet-and-host", undefined, true]);
	});

	it.each([["internet"], ["internet-and-host"]] as const)(
		"starts no command after prepare on a network that reaches %s",
		async (reach) => {
			const tool = new FakeTool();
			const adapter = await ContainerAdapter.find(tool.options());
			expect(() => adapter.start({ ...request, reach }, () => {})).toThrow(
				new WorkspaceError("unavailable", `a command after prepare has no network, not ${reach}`),
			);
			expect(tool.spawns).toEqual([]);
		},
	);

	it("creates a network of its own with its owner's label, runs prepare's machines on it, and deletes it at close", async () => {
		const tool = new FakeTool();
		const adapter = await ContainerAdapter.find(tool.options());
		tool.calls.length = 0;
		const scope = await adapter.prepare();
		expect(tool.calls).toEqual([["network", "create", "--label", ownLabel, "melian-prepare-test"]]);
		scope.start({ ...request, reach: "internet-and-host" }, () => {});
		const args = tool.spawns[0]!;
		expect(args.slice(6, 8)).toEqual(["--network", "melian-prepare-test"]);
		expect(args.filter((arg) => arg === "--network")).toHaveLength(1);
		tool.calls.length = 0;
		await scope.close();
		expect(tool.calls).toEqual([["network", "delete", "melian-prepare-test"]]);
	});

	it.each([["none"], ["internet"]] as const)("starts no prepare command that asks for reach %s", async (reach) => {
		const tool = new FakeTool();
		const adapter = await ContainerAdapter.find(tool.options());
		const scope = await adapter.prepare();
		expect(() => scope.start({ ...request, reach }, () => {})).toThrow(
			new WorkspaceError("unavailable", `a prepare network here reaches internet-and-host, not ${reach}`),
		);
		expect(tool.spawns).toEqual([]);
	});

	// A name another process made is never adopted: the tool refuses to create it again, and Melian fails.
	it("fails on any refusal to create its network, naming it, and starts nothing", async () => {
		const tool = new FakeTool();
		const refused = { code: 1, stdout: "", stderr: "Error: network melian-prepare-test already exists\n" };
		const call = async (_: string, args: readonly string[]) => (args[1] === "create" ? refused : version);
		const adapter = await ContainerAdapter.find(tool.options({ call }));
		expect(await rejection(adapter.prepare(), WorkspaceError)).toMatchObject({
			code: "unavailable",
			message:
				"the prepare network melian-prepare-test could not be created: Error: network melian-prepare-test already exists",
		});
		expect(tool.spawns).toEqual([]);
	});

	// What container 1.7.1 prints for a network it cannot delete, whether it is gone or still in use.
	const refused = {
		code: 1,
		stdout: "",
		stderr: 'Error: failed to delete one or more networks: ["melian-prepare-test"]\n',
	};
	const listing = (ids: string[]) => ({ code: 0, stdout: JSON.stringify(ids.map((id) => ({ id }))), stderr: "" });

	it.each([
		["the tool still lists it", listing(["default", "melian-prepare-test"])],
		["the tool cannot list its networks", { code: 1, stdout: "", stderr: "XPC error\n" }],
		["the tool lists a network with no ID", { code: 0, stdout: "[{}]", stderr: "" }],
	])("says which network it could not delete, and how, when %s", async (_, answer) => {
		const tool = new FakeTool();
		tool.answers.set("network delete melian-prepare-test", refused);
		tool.answers.set("network list --format json", answer);
		const scope = await (await ContainerAdapter.find(tool.options())).prepare();
		await expect(scope.close()).rejects.toThrow(
			new Error(
				'the prepare network melian-prepare-test could not be deleted: Error: failed to delete one or more networks: ["melian-prepare-test"]; delete it with `container network delete melian-prepare-test`',
			),
		);
	});

	// Review of record R2: someone deleted the network by hand, and the tool refuses to delete it again.
	it("takes a network the tool no longer lists as deleted, though its delete failed", async () => {
		const tool = new FakeTool();
		tool.answers.set("network delete melian-prepare-test", refused);
		tool.answers.set("network list --format json", listing(["default", "melian-prepare-other"]));
		const scope = await (await ContainerAdapter.find(tool.options())).prepare();
		tool.calls.length = 0;
		await scope.close();
		expect(tool.calls).toEqual([
			["network", "delete", "melian-prepare-test"],
			["network", "list", "--format", "json"],
		]);
	});

	it("names its network melian-prepare- and sixteen random hex digits when the caller names none", async () => {
		const tool = new FakeTool();
		const options = tool.options();
		const adapter = await ContainerAdapter.find({ ...options, network: undefined });
		await adapter.prepare();
		expect(tool.calls.at(-1)?.at(-1)).toMatch(/^melian-prepare-[0-9a-f]{16}$/);
	});

	it.each([["default"], ["user-melian-prepare-1"], ["melian-prepare-"], ["melian-prepare-1 --internal"]])(
		"refuses the network name %j, which Melian would not give",
		async (network) => {
			const tool = new FakeTool();
			const adapter = await ContainerAdapter.find(tool.options({ network: () => network }));
			tool.calls.length = 0;
			expect((await rejection(adapter.prepare(), WorkspaceError)).code).toBe("invalid");
			expect(tool.calls).toEqual([]);
		},
	);

	it("takes a network name of 64 characters after its prefix, and refuses one of 65", async () => {
		const tool = new FakeTool();
		const longest = `melian-prepare-${"a".repeat(64)}`;
		await (await ContainerAdapter.find(tool.options({ network: () => longest }))).prepare();
		expect(tool.calls.at(-1)?.at(-1)).toBe(longest);
		const adapter = await ContainerAdapter.find(tool.options({ network: () => `${longest}a` }));
		tool.calls.length = 0;
		expect((await rejection(adapter.prepare(), WorkspaceError)).code).toBe("invalid");
		expect(tool.calls).toEqual([]);
	});

	it("creates no network off macOS", async () => {
		const tool = new FakeTool();
		const adapter = await ContainerAdapter.find(tool.options({ platform: "linux" }));
		expect(await rejection(adapter.prepare(), WorkspaceError)).toMatchObject({
			code: "unavailable",
			message: "the container adapter runs on macOS",
		});
		expect(tool.calls).toEqual([]);
	});
});

describe("start", () => {
	it("runs the command in a machine of its own, unprivileged, with no network and only the copy mounted", async () => {
		const tool = new FakeTool();
		const adapter = await ContainerAdapter.find(tool.options());
		adapter.start({ ...request, command: "-rf\nline two" }, () => {});
		const args = tool.spawns[0]!;
		expect(args.slice(0, -2)).toEqual([
			"run",
			"--rm",
			"--name",
			"melian-ws-test",
			"--progress",
			"none",
			"--network",
			"none",
			"--uid",
			"1000",
			"--gid",
			"1000",
			"--cap-drop",
			"ALL",
			"--read-only",
			"--tmpfs",
			"/tmp",
			"--ulimit",
			"nproc=512:512",
			"--memory",
			"4G",
			"--cpus",
			"4",
			"--mount",
			"type=bind,source=/scratch/copy-1,target=/work",
			"--workdir",
			"/work",
			"--env",
			"HOME=/tmp",
			"--entrypoint",
			"/bin/sh",
			image,
			"-c",
			'printf "%s\\n" "$0" && exec /bin/sh -c "$1"',
		]);
		expect(marker(args)).toMatch(/^[0-9a-f]{32}$/);
		expect(args.at(-1)).toBe("-rf\nline two");
	});

	it.each([["relative/copy"], ["/scratch/a,source=/Users"], ["/scratch/a=b"]])(
		"refuses to mount the path %s",
		async (directory) => {
			const tool = new FakeTool();
			const adapter = await ContainerAdapter.find(tool.options());
			expect(() => adapter.start({ ...request, directory }, () => {})).toThrow(WorkspaceError);
			expect(tool.spawns).toEqual([]);
		},
	);

	it.each([["user-database"], ["user-melian-ws-1"], ["melian-ws-1 --rm"], ["melian-ws-"]])(
		"refuses the machine name %j, which Melian would not give",
		async (name) => {
			const tool = new FakeTool();
			const adapter = await ContainerAdapter.find(tool.options({ name: () => name }));
			expect(() => adapter.start(request, () => {})).toThrow(WorkspaceError);
			expect(tool.spawns).toEqual([]);
		},
	);

	it("hands on the command's output after the marker's line, and its standard error once the marker came", async () => {
		const tool = new FakeTool();
		const adapter = await ContainerAdapter.find(tool.options());
		const chunks: string[] = [];
		const command = adapter.start(request, (chunk) => chunks.push(chunk.toString()));
		const process = tool.processes[0]!;
		process.stderr!.write("early warning\n");
		const line = `${marker(tool.spawns[0]!)}\n`;
		process.stdout!.write(line.slice(0, 10));
		process.stdout!.write(`${line.slice(10)}first`);
		process.stdout!.write(" second\n");
		process.close(7);
		expect(await command.wait()).toEqual({ exitCode: 7, signal: null });
		expect(chunks.join("")).toBe("early warning\nfirst second\n");
	});

	// Finding 288750896f031ca2: standard error that arrived before the marker was cut at the launch text's cap.
	it("hands on all of a started command's standard error that arrived before the marker", async () => {
		const tool = new FakeTool();
		const adapter = await ContainerAdapter.find(tool.options());
		const chunks: Buffer[] = [];
		const command = adapter.start(request, (chunk) => chunks.push(chunk));
		const process = tool.processes[0]!;
		process.stderr!.write(Buffer.alloc(65_536, 97));
		process.stderr!.write(Buffer.alloc(65_536, 98));
		process.stdout!.write(`${marker(tool.spawns[0]!)}\n`);
		process.close(0);
		await command.wait();
		expect(Buffer.concat(chunks).length).toBe(131_072);
	});

	it("keeps standard error before the marker up to one byte past the largest output limit", async () => {
		const tool = new FakeTool();
		const adapter = await ContainerAdapter.find(tool.options());
		let size = 0;
		const command = adapter.start(request, (chunk) => {
			size += chunk.length;
		});
		const process = tool.processes[0]!;
		process.stderr!.write(Buffer.alloc(workspaceLimits.output.max, 97));
		process.stderr!.write(Buffer.alloc(1, 98));
		process.stderr!.write(Buffer.alloc(1, 99));
		process.stdout!.write(`${marker(tool.spawns[0]!)}\n`);
		process.close(0);
		await command.wait();
		expect(size).toBe(workspaceLimits.output.max + 1);
	});

	it("says its commands can outlive Melian, so no open removes a folder one may still write", async () => {
		expect((await ContainerAdapter.find(new FakeTool().options())).outlives).toBe(true);
	});

	it("reads a machine that never printed the marker as never started, with the tool's own words", async () => {
		const tool = new FakeTool();
		const adapter = await ContainerAdapter.find(tool.options());
		const chunks: string[] = [];
		const command = adapter.start(request, (chunk) => chunks.push(chunk.toString()));
		tool.processes[0]!.stderr!.write("Error: notFound: image\n");
		tool.processes[0]!.close(1);
		const error = await rejection(command.wait(), WorkspaceError);
		expect(error).toMatchObject({
			code: "unavailable",
			message: "the command never started: Error: notFound: image",
			plain: "the command never started",
			imageText: "Error: notFound: image",
		});
		expect(chunks).toEqual([]);
	});

	it("keeps what the tool printed on standard output before failing, and says nothing when it printed nothing", async () => {
		const tool = new FakeTool();
		const adapter = await ContainerAdapter.find(tool.options());
		const first = adapter.start(request, () => {});
		tool.processes[0]!.stdout!.write("Error: no such image\n");
		tool.processes[0]!.close(1);
		expect((await rejection(first.wait(), WorkspaceError)).message).toBe(
			"the command never started: Error: no such image",
		);
		const second = adapter.start(request, () => {});
		tool.processes[1]!.close(1);
		expect((await rejection(second.wait(), WorkspaceError)).message).toBe("the command never started");
	});

	it("keeps at most its limit of the tool's standard error from a command that never started", async () => {
		const tool = new FakeTool();
		const adapter = await ContainerAdapter.find(tool.options());
		const command = adapter.start(request, () => {});
		for (let index = 0; index < 70; index++) tool.processes[0]!.stderr!.write("x".repeat(1024));
		tool.processes[0]!.close(1);
		const { message } = await rejection(command.wait(), WorkspaceError);
		expect(message).toBe(`the command never started: ${"x".repeat(containerSettings.launchText)}`);
	});

	it("reads a client with no output pipes as never started", async () => {
		const process = new FakeProcess(false);
		const tool = new FakeTool();
		const adapter = await ContainerAdapter.find(tool.options({ spawn: () => process }));
		const command = adapter.start(request, () => {});
		setImmediate(() => process.emit("close", 0, null));
		expect((await rejection(command.wait(), WorkspaceError)).message).toBe("the command never started");
	});

	it("does not take a forged first line for the marker", async () => {
		const tool = new FakeTool();
		const adapter = await ContainerAdapter.find(tool.options());
		const command = adapter.start(request, () => {});
		tool.processes[0]!.stdout!.write(`${"0".repeat(32)}\n`);
		tool.processes[0]!.close(0);
		expect((await rejection(command.wait(), WorkspaceError)).code).toBe("unavailable");
	});
});

describe("leftovers", () => {
	const networks = (ids: string[]) =>
		JSON.stringify(ids.map((id) => ({ id, configuration: { name: id, labels: {} } })));
	const machine = (id: string, network: string) => ({ id, configuration: { id, networks: [{ network }] } });

	it("lists each prepare network with the machines on it, and creates or deletes nothing", async () => {
		const tool = new FakeTool();
		tool.answers.set("network list --format json", {
			code: 0,
			stdout: networks(["default", "melian-prepare-a1", "melian-prepare-d4", "user-melian-prepare-x"]),
			stderr: "",
		});
		tool.answers.set("ls -a --format json", {
			code: 0,
			stdout: JSON.stringify([
				machine("melian-ws-b2", "melian-prepare-a1"),
				machine("database", "default"),
				machine("melian-ws-c3", "melian-prepare-a1"),
				// What container 1.7.1 lists for a machine started with no network, measured on 2026-12-13.
				{ id: "melian-ws-f6", configuration: { networks: [] } },
				{
					id: "melian-ws-e5",
					configuration: { networks: [{ network: "default" }, { network: "melian-prepare-d4" }] },
				},
			]),
			stderr: "",
		});
		const adapter = await ContainerAdapter.find(tool.options());
		tool.calls.length = 0;
		expect(await adapter.leftovers()).toEqual([
			{ network: "melian-prepare-a1", machines: ["melian-ws-b2", "melian-ws-c3"] },
			{ network: "melian-prepare-d4", machines: ["melian-ws-e5"] },
		]);
		expect(tool.calls).toEqual([
			["network", "list", "--format", "json"],
			["ls", "-a", "--format", "json"],
		]);
	});

	it("lists none when no prepare network is left", async () => {
		const tool = new FakeTool();
		tool.answers.set("network list --format json", { code: 0, stdout: networks(["default"]), stderr: "" });
		tool.answers.set("ls -a --format json", { code: 0, stdout: "[]", stderr: "" });
		expect(await (await ContainerAdapter.find(tool.options())).leftovers()).toEqual([]);
	});

	it.each([
		[
			"network list --format json",
			{ code: 1, stdout: "", stderr: "XPC error\n" },
			"the tool could not list its networks: XPC error",
		],
		[
			"ls -a --format json",
			{ code: 1, stdout: "", stderr: "XPC error\n" },
			"the tool could not list its machines: XPC error",
		],
		[
			"network list --format json",
			{ code: 0, stdout: '{"id":"x"}', stderr: "" },
			"the tool's list of its networks is not a list of entries with IDs",
		],
		[
			"ls -a --format json",
			{ code: 0, stdout: '[{"id":1}]', stderr: "" },
			"the tool's list of its machines is not a list of entries with IDs",
		],
		[
			"ls -a --format json",
			{ code: 0, stdout: '[{"id":"a"},{"id":1}]', stderr: "" },
			"the tool's list of its machines is not a list of entries with IDs",
		],
		[
			"ls -a --format json",
			{ code: 0, stdout: "[null]", stderr: "" },
			"the tool's list of its machines is not a list of entries with IDs",
		],
	])("says it could not look when %s answers %j", async (call, answer, reason) => {
		const tool = new FakeTool();
		tool.answers.set("network list --format json", { code: 0, stdout: networks([]), stderr: "" });
		tool.answers.set("ls -a --format json", { code: 0, stdout: "[]", stderr: "" });
		tool.answers.set(call, answer);
		const adapter = await ContainerAdapter.find(tool.options());
		await expect(adapter.leftovers()).rejects.toThrow(new Error(reason));
	});

	// Findings 0b12b47239641840 and 6c24bdd9d1d980f2: a machine whose networks cannot be read was taken for one on none,
	// so a network still in use read as empty.
	it.each([
		["no configuration", { id: "melian-ws-b2" }],
		["a null configuration", { id: "melian-ws-b2", configuration: null }],
		["no networks", { id: "melian-ws-b2", configuration: {} }],
		["a null network", { id: "melian-ws-b2", configuration: { networks: [null] } }],
		["a network with no ID", { id: "melian-ws-b2", configuration: { networks: [{ network: 1 }] } }],
		[
			"a network with no ID beside one with",
			{ id: "melian-ws-b2", configuration: { networks: [{ network: "default" }, { network: 1 }] } },
		],
	])("says it could not look when a machine has %s", async (_, entry) => {
		const tool = new FakeTool();
		tool.answers.set("network list --format json", {
			code: 0,
			stdout: networks(["melian-prepare-a1"]),
			stderr: "",
		});
		tool.answers.set("ls -a --format json", { code: 0, stdout: JSON.stringify([entry]), stderr: "" });
		await expect((await ContainerAdapter.find(tool.options())).leftovers()).rejects.toThrow(
			new Error("the tool's list of its machines names a machine whose networks Melian cannot read"),
		);
	});

	it("says it could not look when a listing is not JSON", async () => {
		const tool = new FakeTool();
		tool.answers.set("network list --format json", { code: 0, stdout: "NETWORK SUBNET", stderr: "" });
		await expect((await ContainerAdapter.find(tool.options())).leftovers()).rejects.toThrow(SyntaxError);
	});

	it("has nothing to ask off macOS", async () => {
		const tool = new FakeTool();
		expect(await (await ContainerAdapter.find(tool.options({ platform: "linux" }))).leftovers()).toBeUndefined();
		expect(tool.calls).toEqual([]);
	});
});

describe("what an earlier Melian left", () => {
	const self: ProcessEntry = { pid: process.pid, ppid: process.ppid, start: "" };
	const [live, dead] = [4_000_001, 4_000_002];
	const table = { list: (): ProcessEntry[] => [self, { pid: live, ppid: 1, start: "" }] };
	const by = (pid: number) => Owner.current([self])!.name().replace(`-${process.pid}-`, `-${pid}-`);
	const labelled = (id: string, labels: unknown) => ({ id, configuration: { id, labels } });
	const owned = (id: string, owner: string) => labelled(id, { "melian.owner": owner });
	const mounting = (id: string, ...sources: unknown[]) => ({
		id,
		configuration: { id, labels: {}, mounts: sources.map((source) => ({ source, destination: "/work" })) },
	});
	// A machine as Melian starts one: it mounts its memory and one copy in a run's folder.
	const running = (id: string, owner: string, parent = "/tmp") =>
		mounting(id, "tmpfs", `${parent}/melian-workspace-${owner}/copy-1`);
	const relabelled = (machine: ReturnType<typeof mounting>, labels: unknown) => ({
		...machine,
		configuration: { ...machine.configuration, labels },
	});
	const list = (entries: unknown[]): ToolResult => ({ code: 0, stdout: JSON.stringify(entries), stderr: "" });

	let folders: string;
	beforeEach(() => {
		folders = mkdtempSync(join(tmpdir(), "melian-container-left-"));
	});
	afterEach(() => {
		rmSync(folders, { recursive: true, force: true });
	});

	// A tool that lists what it holds, and forgets what it deletes unless its name is in `refused`. `before` runs ahead of
	// each call's answer.
	async function holding(machines: unknown[], networks: unknown[] = [], before = (_: string) => {}) {
		const held = { machines: [...machines], networks: [...networks], refused: [] as string[] };
		const calls: (readonly string[])[] = [];
		const timeouts: number[] = [];
		const answers = new Map<string, ToolResult>();
		const call = async (_: string, args: readonly string[], timeout: number): Promise<ToolResult> => {
			calls.push(args);
			timeouts.push(timeout);
			before(args.join(" "));
			const answer = answers.get(args.join(" "));
			if (answer !== undefined) return answer;
			if (args[0] === "ls") return list(held.machines);
			if (args[1] === "list") return list(held.networks);
			if (!args.includes("delete")) return version;
			if (held.refused.includes(args.at(-1)!)) return { code: 1, stdout: "", stderr: "failed to delete\n" };
			const of = args[0] === "network" ? "networks" : "machines";
			held[of] = held[of].filter((each) => (each as { id: string }).id !== args.at(-1));
			return ok;
		};
		const adapter = await ContainerAdapter.find(new FakeTool().options({ call }));
		calls.length = 0;
		timeouts.length = 0;
		return {
			held,
			calls,
			timeouts,
			answers,
			adapter,
			removals: () => calls.filter((args) => args.includes("delete")),
		};
	}
	// Two dead runs' folders and a live one's, a folder of a person's own, and links to the first run's.
	function places() {
		const [dead1, dead2, alive] = [dead, dead + 1, live].map((pid) => join(folders, folder(pid))) as [
			string,
			string,
			string,
		];
		const own = join(folders, "elsewhere");
		for (const each of [join(dead1, "copy-1", "src"), join(dead1, "..data"), join(own, "data")])
			mkdirSync(each, { recursive: true });
		const link = (name: string, target: string) => {
			symlinkSync(target, join(own, name));
			return join(own, name);
		};
		return { dead1, dead2, alive, own, link };
	}
	type Places = ReturnType<typeof places>;
	// The folder a dead run's commands write, as the sweep finds it.
	const folder = (pid = dead): string => {
		const name = `melian-workspace-${by(pid)}`;
		mkdirSync(join(folders, name, "copy-1"), { recursive: true });
		return name;
	};

	// Issue 940: nothing ended the machine of a Melian that died, so its command ran until a person stopped it.
	it("is ended by the next sweep, each network after the machines, and a live Melian's stays", async () => {
		const { adapter, removals } = await holding(
			[running("melian-ws-live", by(live)), running("melian-ws-dead", by(dead))],
			[owned("melian-prepare-live", by(live)), owned("melian-prepare-dead", by(dead))],
		);
		await sweepWorkspaces(adapter, table, folders);
		expect(removals()).toEqual([
			["delete", "--force", "melian-ws-dead"],
			["network", "delete", "melian-prepare-dead"],
		]);
	});

	it("ends what the adapter itself makes, once its maker is gone", async () => {
		const maker = new FakeTool();
		const making = await ContainerAdapter.find(maker.options());
		making.start({ ...request, directory: join(folders, folder(), "copy-1") }, () => {});
		await making.prepare();
		const [run, create] = [maker.spawns[0]!, maker.calls.at(-1)!];
		const source = /source=([^,]+)/.exec(run[run.indexOf("--mount") + 1]!)![1];
		const [key, value] = create[create.indexOf("--label") + 1]!.split("=");
		const { adapter, removals } = await holding(
			[mounting("melian-ws-test", source)],
			[labelled("melian-prepare-test", { [key!]: value!.replace(`-${process.pid}-`, `-${dead}-`) })],
		);
		await sweepWorkspaces(adapter, table, folders);
		expect(removals()).toHaveLength(2);
	});

	// The tool would read a machine named --all as every machine.
	it.each([
		["a name Melian gives no machine", running("database", by(dead))],
		["a name that holds one Melian gives", running("my-melian-ws-1", by(dead))],
		["a name that reads as an option", running("--all", by(dead))],
		["a name past the length Melian gives", running(`melian-ws-${"a".repeat(65)}`, by(dead))],
		["a dead run's label and no mount", relabelled(mounting("melian-ws-1"), { "melian.owner": by(dead) })],
		["an owner on another host", running("melian-ws-1", by(dead).replace(/^.{16}/, "0".repeat(16)))],
		["an owner with a line added", running("melian-ws-1", `${by(dead)}\nmelian-ws-2`)],
		["an owner whose pid is in use again", running("melian-ws-1", by(live))],
	])("leaves a machine with %s, and ends the dead run's beside it", async (_, machine) => {
		const { adapter, removals } = await holding([machine, running("melian-ws-dead", by(dead))]);
		await sweepWorkspaces(adapter, table, folders);
		expect(removals()).toEqual([["delete", "--force", "melian-ws-dead"]]);
	});

	it.each([
		["a name Melian gives no network", owned("default", by(dead))],
		["a name that reads as an option", owned("--all", by(dead))],
		["a name past the length Melian gives", owned(`melian-prepare-${"a".repeat(65)}`, by(dead))],
		["no label", labelled("melian-prepare-1", {})],
		["an owner of an earlier form", owned("melian-prepare-1", `${dead}@1766000000000`)],
	])("leaves a network with %s", async (_, network) => {
		const { adapter, removals } = await holding([], [network, owned("melian-prepare-dead", by(dead))]);
		await sweepWorkspaces(adapter, table, folders);
		expect(removals()).toEqual([["network", "delete", "melian-prepare-dead"]]);
	});

	it("takes names of the longest form Melian gives", async () => {
		const [machine, network] = [`melian-ws-${"a".repeat(64)}`, `melian-prepare-${"a".repeat(64)}`];
		const { adapter, removals } = await holding([running(machine, by(dead))], [owned(network, by(dead))]);
		await sweepWorkspaces(adapter, table, folders);
		expect(removals()).toEqual([
			["delete", "--force", machine],
			["network", "delete", network],
		]);
	});

	// Findings R1, 3ae391bc147a39e1, d0dc54d74fb0eb39, 204e77ce87499616 and 34b58f82356af086: a label that was absent or
	// named no owner hid the folder the machine writes, which went while the machine ran on.
	it.each([
		["no label, as an earlier build's has", {}],
		["null for its labels", null],
		["a list for its labels", []],
		["a label that names no owner", { "melian.owner": "unknown" }],
		["a label that is no text", { "melian.owner": [by(dead)] }],
		["a live run's label", { "melian.owner": by(live) }],
	])("ends a machine with %s, by the folder it mounts, before that folder goes", async (_, labels) => {
		const machine = mounting("melian-ws-1", "tmpfs", join(folders, folder(), "copy-1"));
		const { adapter, removals } = await holding([relabelled(machine, labels)]);
		await sweepWorkspaces(adapter, table, folders);
		expect(removals()).toEqual([["delete", "--force", "melian-ws-1"]]);
		expect(readdirSync(folders)).toEqual([]);
	});

	// The tool may list /private/var for /var, and a run may have had another temporary directory than this one.
	it.each(["/var/folders/T", "/private/var/folders/T", "/Users/someone/elsewhere"])(
		"ends a dead run's machine and keeps a live one's, where their folders are in %s",
		async (parent) => {
			const { adapter, removals } = await holding([
				running("melian-ws-dead", by(dead), parent),
				running("melian-ws-live", by(live), parent),
			]);
			await sweepWorkspaces(adapter, table, folders);
			expect(removals()).toEqual([["delete", "--force", "melian-ws-dead"]]);
		},
	);

	// A reused pid reads as live too.
	it("leaves a machine that mounts a live run's folder, whatever its label", async () => {
		const machine = relabelled(running("melian-ws-1", by(live)), { "melian.owner": by(dead) });
		const { adapter, removals } = await holding([machine]);
		await sweepWorkspaces(adapter, table, folders);
		expect(removals()).toEqual([]);
	});

	// Findings efb769a66c8522ea and 56d568b557e0ce41: the spelling of a path passed for the folder it leads to.
	it.each<[string, (at: Places) => unknown[]]>([
		["whose folder is no longer there", () => [`${folders}/melian-workspace-${by(dead)}/copy-1`]],
		["that mounts its copy by a link to the copy", (at) => [at.link("a", join(at.dead1, "copy-1"))]],
		["that mounts its copy by a link to the folder", (at) => [join(at.link("a", at.dead1), "copy-1")]],
		["that mounts its copy by a link above, now gone", (at) => [join(at.link("a", at.dead1), "copy-9")]],
	])("ends a dead run's machine %s", async (_, sources) => {
		const { adapter, removals } = await holding([mounting("melian-ws-1", ...sources(places()))]);
		await sweepWorkspaces(adapter, table, folders);
		expect(removals()).toEqual([["delete", "--force", "melian-ws-1"]]);
	});

	const deadName = `melian-workspace-${by(dead)}`;
	it.each<[string, (at: Places) => unknown]>([
		["no configuration", () => ({ id: "melian-ws-1" })],
		["a null configuration", () => ({ id: "melian-ws-1", configuration: null })],
		["no list of mounts", () => labelled("melian-ws-1", {})],
		["a null mount", () => ({ id: "melian-ws-1", configuration: { mounts: [null] } })],
		["a mount with no source beside the copy", (at) => mounting("melian-ws-1", join(at.dead1, "copy-1"), undefined)],
		["the whole disk mounted", () => mounting("melian-ws-1", "tmpfs", "/")],
		["the run's whole folder mounted", (at) => mounting("melian-ws-1", at.dead1)],
		["a folder inside the copy mounted", (at) => mounting("melian-ws-1", join(at.dead1, "copy-1/src"))],
		["another folder mounted beside the copy", (at) => mounting("melian-ws-1", join(at.dead1, "copy-1"), at.own)],
		["a path that is not absolute", () => mounting("melian-ws-1", `${deadName}/copy-1`)],
		[
			"a dead run's name on a link to a live run's folder",
			(at) => mounting("melian-ws-1", join(at.link(deadName, at.alive), "copy-1")),
		],
		[
			"a dead run's name on a folder that links a live run's copy",
			(at) => {
				mkdirSync(join(at.own, deadName));
				return mounting("melian-ws-1", at.link(`${deadName}/copy-1`, join(at.alive, "copy-1")));
			},
		],
		[
			"a dead run's name on a link to nowhere",
			(at) => mounting("melian-ws-1", join(at.link(deadName, "/gone"), "copy-1")),
		],
		["a live run's folder that is no longer there", () => running("melian-ws-1", by(live))],
	])("never ends a machine with %s", async (_, machine) => {
		const { adapter, removals } = await holding([machine(places()), running("melian-ws-dead", by(dead))]);
		expect(typeof (await adapter.left())[0]?.owner).toBe("string");
		await sweepWorkspaces(adapter, table, folders);
		expect(removals()).toEqual([["delete", "--force", "melian-ws-dead"]]);
	});

	// Finding 2a2da127723d2560: an earlier build's network may be all there is to see of a machine still being made.
	it.each([
		["an earlier build's label", owned("melian-prepare-1", `${dead}@1766000000000`)],
		["no label", labelled("melian-prepare-1", {})],
		["labels Melian cannot read", labelled("melian-prepare-1", null)],
		["no configuration", { id: "melian-prepare-1" }],
		["a null configuration", { id: "melian-prepare-1", configuration: null }],
		["a label that is no text", labelled("melian-prepare-1", { "melian.owner": [by(dead)] })],
	])("leaves a network with %s, keeps every mounted folder, and ends the dead run's machine", async (_, network) => {
		const name = folder();
		const { adapter, removals } = await holding([running("melian-ws-dead", by(dead))], [network]);
		await sweepWorkspaces(adapter, table, folders);
		expect(removals()).toEqual([["delete", "--force", "melian-ws-dead"]]);
		expect(readdirSync(folders)).toEqual([name]);
	});

	// Findings 830924a5bf2d4c40, c26bdf27b738493f, 28d2a5e4e27e228d, 56d568b557e0ce41 and 189212f0dc097e22: a machine that
	// could write a folder by another name, or by another path to it, was taken for harmless.
	it.each<[string, (at: Places) => unknown[], "the first" | "both"]>([
		["the copy", (at) => ["tmpfs", join(at.dead1, "copy-1")], "the first"],
		["the whole folder", (at) => [at.dead1], "the first"],
		["a folder inside the copy", (at) => [join(at.dead1, "copy-1/src")], "the first"],
		["a folder inside whose name starts with two dots", (at) => [join(at.dead1, "..data")], "the first"],
		["the copy beside a folder of its own", (at) => [join(at.own, "data"), join(at.dead1, "copy-1")], "the first"],
		["a link to the copy", (at) => [at.link("a", join(at.dead1, "copy-1"))], "the first"],
		["the copy by a link to the folder", (at) => [join(at.link("a", at.dead1), "copy-1")], "the first"],
		["two runs' copies", (at) => [join(at.dead1, "copy-1"), join(at.dead2, "copy-1")], "both"],
		["the folder above", () => [folders], "both"],
		["the folder above by a link", (at) => [at.link("a", folders)], "both"],
		["the folder above by two dots", (at) => [`${at.own}/data/../..`], "both"],
		["the whole disk", () => ["/"], "both"],
		["a folder that is no longer there", (at) => [join(at.own, "gone")], "both"],
		["a link to nowhere", (at) => [at.link("a", "/gone")], "both"],
		["something with no source", () => [undefined], "both"],
	])(
		"never ends a machine of another name that mounts %s, and keeps the folders it can write",
		async (_, sources, keeps) => {
			const at = places();
			const { adapter, removals } = await holding([mounting("database", ...sources(at))]);
			await sweepWorkspaces(adapter, table, folders);
			expect(removals()).toEqual([]);
			expect([at.dead1, at.dead2].filter((each) => existsSync(each))).toEqual(
				keeps === "both" ? [at.dead1, at.dead2] : [at.dead1],
			);
		},
	);

	it("keeps every mounted folder for a machine of another name whose mounts the tool does not say", async () => {
		const name = folder();
		const { adapter } = await holding([{ id: "database" }]);
		await sweepWorkspaces(adapter, table, folders);
		expect(readdirSync(folders)).toEqual([name]);
	});

	// A disk that tells the cases apart holds no such folder, which keeps it too.
	it("keeps a folder that a machine mounts by another case", async () => {
		const at = places();
		const spelled = join(folders, basename(at.dead1).toUpperCase(), "COPY-1");
		const { adapter } = await holding([mounting("database", spelled)]);
		await sweepWorkspaces(adapter, table, folders);
		expect(existsSync(at.dead1)).toBe(true);
	});

	// Findings ae30bcda95368a36, 94dd6f07f38f0ebf and fcace03f46f5af6e: a removal an earlier run began renamed the folder.
	it.each(["copy-1", "no longer by this path"])(
		"keeps a half-removed folder that a machine mounts: %s",
		async (path) => {
			const name = `${folder()}.trash`;
			renameSync(join(folders, name.replace(".trash", "")), join(folders, name));
			const source =
				path === "copy-1" ? join(folders, name, path) : join(folders, name.replace(".trash", ""), "copy-1");
			const { adapter } = await holding([mounting("database", source)]);
			await sweepWorkspaces(adapter, table, folders);
			expect(readdirSync(folders)).toEqual([name]);
		},
	);

	it.each<[string, (at: Places) => unknown]>([
		["is another's and mounts a folder of theirs", (at) => mounting("database", "tmpfs", join(at.own, "data"))],
		["is another's and mounts nothing", () => mounting("database")],
		["mounts nothing", () => mounting("melian-ws-1")],
		["mounts its own memory alone", () => mounting("melian-ws-1", "tmpfs", "tmpfs")],
		["mounts a live run's folder", (at) => mounting("melian-ws-1", join(at.alive, "copy-1"))],
	])("leaves a machine that %s, and it keeps no folder", async (_, machine) => {
		const at = places();
		const { adapter, removals } = await holding([machine(at)]);
		await sweepWorkspaces(adapter, table, folders);
		expect(removals()).toEqual([]);
		expect([at.dead1, at.dead2, at.alive].filter((each) => existsSync(each))).toEqual([at.alive]);
	});

	// Findings bbf560e7c037f4f2 and 2af65396c19cfb0d: the machines were listed first, so one that appeared while the
	// networks were listed was missed, and its folder went while it ran on.
	it("ends a machine that appears while the networks are listed, before its folder goes", async () => {
		folder();
		const tool = await holding([], [], (args) => {
			if (args.startsWith("network list") && tool.removals().length === 0)
				tool.held.machines = [running("melian-ws-late", by(dead))];
		});
		await sweepWorkspaces(tool.adapter, table, folders);
		expect(tool.removals()).toEqual([["delete", "--force", "melian-ws-late"]]);
		expect(readdirSync(folders)).toEqual([]);
	});

	// Findings R2 and bbf560e7c037f4f2: a machine the tool was still making was in no list, and its folder went.
	it("keeps the folder of a run whose machine appears after the networks are read", async () => {
		const name = folder();
		folder(dead + 1);
		let lists = 0;
		const tool = await holding([], [], (args) => {
			if (args.startsWith("network list")) lists += 1;
			if (lists === 2 && tool.held.machines.length === 0)
				tool.held.machines.push(mounting("melian-ws-late", join(folders, name, "copy-1")));
		});
		await sweepWorkspaces(tool.adapter, table, folders);
		expect(readdirSync(folders)).toEqual([name]);
	});

	it("keeps the folder of a run whose network the tool will not delete, since a machine may be joining it", async () => {
		const name = folder();
		const { held, adapter } = await holding([], [owned("melian-prepare-1", by(dead))]);
		held.refused.push("melian-prepare-1");
		await sweepWorkspaces(adapter, table, folders);
		expect(readdirSync(folders)).toEqual([name]);
	});

	it.each([
		["cannot be listed", { code: 1, stdout: "", stderr: "XPC error\n" }],
		["are no list", list([{}])],
	])("ends the machines and keeps the folders when the networks %s", async (_, answer) => {
		const name = folder();
		const { answers, adapter, removals } = await holding([running("melian-ws-dead", by(dead))]);
		answers.set("network list --format json", answer);
		await (await adapter.left()).at(-1)!.end();
		await sweepWorkspaces(adapter, table, folders);
		expect(removals()).toEqual([["delete", "--force", "melian-ws-dead"]]);
		expect(readdirSync(folders)).toEqual([name]);
	});

	it.each([
		["the tool fails", { code: 1, stdout: "[]", stderr: "XPC error\n" }, "could not list its machines: XPC error"],
		["the tool prints no list", list([{}]), "is not a list of entries with IDs"],
	])("rejects, and keeps every mounted folder, when %s", async (_, answer, message) => {
		const name = folder();
		const { answers, adapter } = await holding([]);
		answers.set("ls -a --format json", answer);
		await expect(adapter.left()).rejects.toThrow(message);
		await sweepWorkspaces(adapter, table, folders);
		expect(readdirSync(folders)).toEqual([name]);
	});

	it("keeps the folder of a machine the tool did not delete, and removes one whose machine another Melian deleted", async () => {
		const name = folder();
		const copies = [name, folder(dead + 1)].map((each) => join(folders, each, "copy-1"));
		const tool = await holding(
			[mounting("melian-ws-1", copies[0]), mounting("melian-ws-2", copies[1])],
			[],
			(args) => {
				if (args === "delete --force melian-ws-2") tool.held.machines.pop();
			},
		);
		tool.held.refused.push("melian-ws-1", "melian-ws-2");
		await sweepWorkspaces(tool.adapter, table, folders);
		expect(readdirSync(folders)).toEqual([name]);
	});

	// Findings ded7456eed16b281 and 92f9aa4533c40a2e: an open waits for each of these calls.
	it("gives every call of a sweep 30 seconds", async () => {
		folder();
		const { calls, timeouts, adapter } = await holding(
			[running("melian-ws-dead", by(dead))],
			[owned("melian-prepare-dead", by(dead))],
		);
		await sweepWorkspaces(adapter, table, folders);
		expect(calls.map((args) => args.slice(0, 2).join(" "))).toEqual([
			"network list",
			"ls -a",
			"delete --force",
			"network delete",
			"network list",
			"ls -a",
		]);
		expect(timeouts).toEqual(Array(6).fill(30_000));
	});

	it("rejects with no tool to ask, off macOS", async () => {
		const adapter = await ContainerAdapter.find(new FakeTool().options({ platform: "linux" }));
		await expect(adapter.left()).rejects.toThrow("there is no container tool to ask");
	});
});

describe("end", () => {
	// E3 and rule 1: ending the client leaves the command running inside; only a kill of the machine by name ends it.
	it("kills the machine by name, then deletes it, once however often it is asked", async () => {
		const tool = new FakeTool();
		const adapter = await ContainerAdapter.find(tool.options());
		const command = adapter.start(request, () => {});
		tool.calls.length = 0;
		await Promise.all([command.end(), command.end()]);
		await command.end();
		expect(tool.calls).toEqual([
			["kill", "melian-ws-test"],
			["delete", "--force", "melian-ws-test"],
		]);
	});

	it("takes a machine already gone as ended", async () => {
		const tool = new FakeTool();
		tool.answers.set("kill melian-ws-test", notFound);
		tool.answers.set("delete --force melian-ws-test", notFound);
		const adapter = await ContainerAdapter.find(tool.options());
		const command = adapter.start(request, () => {});
		tool.processes[0]!.close(0);
		await command.end();
	});

	// A kill sent before the tool made the machine finds nothing, and the machine then starts.
	it("kills again while the client still runs, until it exits", async () => {
		const tool = new FakeTool();
		tool.killExits = false;
		tool.answers.set("kill melian-ws-test", notFound);
		const adapter = await ContainerAdapter.find(tool.options());
		const command = adapter.start(request, () => {});
		tool.calls.length = 0;
		const ending = command.end();
		await new Promise((resolve) => setTimeout(resolve, 30));
		tool.processes[0]!.close(137);
		await ending;
		expect(tool.calls.filter((args) => args[0] === "kill").length).toBe(2);
		expect(tool.calls.at(-1)).toEqual(["delete", "--force", "melian-ws-test"]);
	});

	it("says the machine did not stop after its last kill, with the tool's words", async () => {
		const tool = new FakeTool();
		tool.killExits = false;
		tool.answers.set("kill melian-ws-test", { code: 1, stdout: "", stderr: "XPC connection error\n" });
		const adapter = await ContainerAdapter.find(tool.options());
		const command = adapter.start(request, () => {});
		tool.calls.length = 0;
		await expect(command.end()).rejects.toThrow(
			new Error(
				`the machine melian-ws-test did not stop after ${containerSettings.kills} kills: XPC connection error`,
			),
		);
		expect(tool.calls).toEqual(Array.from({ length: containerSettings.kills }, () => ["kill", "melian-ws-test"]));
	});

	it("says so when a stopped machine cannot be deleted", async () => {
		const tool = new FakeTool();
		tool.answers.set("delete --force melian-ws-test", { code: 1, stdout: "", stderr: "busy\n" });
		const adapter = await ContainerAdapter.find(tool.options());
		const command = adapter.start(request, () => {});
		await expect(command.end()).rejects.toThrow(new Error("the machine melian-ws-test could not be deleted: busy"));
	});

	it("names no failure when every kill found the machine already gone, though the client never exited", async () => {
		const process = new FakeProcess(false);
		const tool = new FakeTool();
		tool.killExits = false;
		tool.answers.set("kill melian-ws-test", notFound);
		const adapter = await ContainerAdapter.find(tool.options({ spawn: () => process }));
		const command = adapter.start(request, () => {});
		await expect(command.end()).rejects.toThrow(
			new Error(`the machine melian-ws-test did not stop after ${containerSettings.kills} kills`),
		);
	});
});
