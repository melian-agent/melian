import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Owner } from "@melian-agent/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { rejection } from "../../core/test/fixtures/repo.ts";
import { ContainerAdapter, called } from "../src/container-workspace.ts";
import { Workspace, WorkspaceError } from "../src/workspace.ts";
import { sweepWorkspaces } from "../src/workspace-sweep.ts";

// The adapter's own calls and client, against a stand-in for Apple's tool: a shell script that answers --version, logs
// every call, and for `run` executes the command the adapter wrapped, on this host, as the tool would in a machine. It
// proves the adapter's process handling with real pipes and exit codes, wherever the real tool is absent.

const image = `example.invalid/image@sha256:${"a".repeat(64)}`;
let scratch: string;
let tool: string;
let log: string;

beforeEach(() => {
	scratch = realpathSync(mkdtempSync(join(tmpdir(), "melian-container-client-")));
	tool = join(scratch, "container");
	log = join(scratch, "calls.log");
	writeFileSync(
		tool,
		[
			"#!/bin/sh",
			`printf '%s\\n' "$*" >> '${log}'`,
			`printf 'canary=%s\\n' "$MELIAN_CLIENT_CANARY" >> '${log}.env'`,
			'case "$1" in',
			'  --version) echo "container CLI version 19.28.37 (build: test)";;',
			'  system) [ -e "$0.stopped" ] && exit 1; exit 0;;',
			'  run) while [ "$1" != "--entrypoint" ]; do shift; done; shift 3; exec /bin/sh "$@";;',
			"  *) exit 0;;",
			"esac",
			"",
		].join("\n"),
	);
	chmodSync(tool, 0o755);
});

afterEach(() => {
	rmSync(scratch, { recursive: true, force: true });
});

function calls(): string[] {
	return readFileSync(log, "utf8").trim().split("\n");
}

describe("the adapter's calls to the tool", () => {
	it("reads the tool's version through its own call", async () => {
		const adapter = await ContainerAdapter.find({ platform: "darwin", paths: [tool] });
		expect(adapter.kind).toBe("container 19.28.37");
		expect(await adapter.unavailable({ image, prepare: [] })).toBeUndefined();
		expect(calls()).toEqual(["--version", "system status", `image inspect ${image}`]);
	});

	it("runs a command through the tool's client, hands on its output after the marker, and reports its exit", async () => {
		const adapter = await ContainerAdapter.find({
			platform: "darwin",
			paths: [tool],
			name: () => "melian-ws-client",
		});
		const chunks: Buffer[] = [];
		const command = adapter.start(
			{ directory: scratch, command: "echo out; echo err >&2; exit 3", image, reach: "none" as const },
			(chunk) => chunks.push(chunk),
		);
		expect(await command.wait()).toEqual({ exitCode: 3, signal: null });
		expect(Buffer.concat(chunks).toString().split("\n").sort()).toEqual(["", "err", "out"]);
		await command.end();
		expect(calls().slice(-2)).toEqual(["kill melian-ws-client", "delete --force melian-ws-client"]);
	});

	it("reads a client that fails before the command as never started, with what it printed", async () => {
		writeFileSync(tool, "#!/bin/sh\necho 'Error: notFound: image' >&2\nexit 1\n");
		const adapter = await ContainerAdapter.find({
			platform: "darwin",
			paths: [tool],
			call: async () => ({ code: 0, stdout: "container CLI version 1.7.1\n", stderr: "" }),
		});
		const command = adapter.start({ directory: scratch, command: "true", image, reach: "none" as const }, () => {});
		const error = await rejection(command.wait(), WorkspaceError);
		expect(error).toMatchObject({
			code: "unavailable",
			message: "the command never started: Error: notFound: image",
		});
	});

	it("reads a client that cannot start as a tool that did not start", async () => {
		const unrunnable = join(scratch, "unrunnable");
		writeFileSync(unrunnable, "not a program\n", { mode: 0o644 });
		const adapter = await ContainerAdapter.find({
			platform: "darwin",
			paths: [unrunnable],
			call: async () => ({ code: 0, stdout: "container CLI version 1.7.1\n", stderr: "" }),
		});
		const command = adapter.start({ directory: scratch, command: "true", image, reach: "none" as const }, () => {});
		const error = await rejection(command.wait(), WorkspaceError);
		expect(error).toMatchObject({
			code: "unavailable",
			message: expect.stringContaining("the container tool did not start"),
		});
	});

	// Finding 942b6ed606d66ab7: a command a signal ended reads as that signal, through the client and the workspace.
	it("records the signal that ended a command, through the client and the workspace", async () => {
		const adapter = await ContainerAdapter.find({
			platform: "darwin",
			paths: [tool],
			name: () => "melian-ws-signal",
		});
		const workspace = await Workspace.open({
			recipe: { image, prepare: [] },
			adapter,
			writer: { trusted: true, by: "reviewer" },
			trustWriters: true,
			freeSpace: async () => 1024 ** 4,
		});
		try {
			expect(await workspace.run("kill -TERM $$")).toMatchObject({ exitCode: null, signal: "SIGTERM", bound: null });
		} finally {
			await workspace.close();
		}
	});

	// Rule 9: nothing of the host's environment reaches the tool, so nothing of it can reach a machine.
	it("starts the tool with none of the host's environment, for a call and for a command", async () => {
		process.env.MELIAN_CLIENT_CANARY = "CANARY-client";
		try {
			const adapter = await ContainerAdapter.find({
				platform: "darwin",
				paths: [tool],
				name: () => "melian-ws-env",
			});
			await adapter.unavailable({ image, prepare: [] });
			const command = adapter.start(
				{ directory: scratch, command: "true", image, reach: "none" as const },
				() => {},
			);
			await command.wait();
			await command.end();
		} finally {
			delete process.env.MELIAN_CLIENT_CANARY;
		}
		const seen = readFileSync(`${log}.env`, "utf8").trim().split("\n");
		expect(seen).toHaveLength(6);
		expect(new Set(seen)).toEqual(new Set(["canary="]));
	});

	it("hands on a call's exit code and what it printed, and 1 for a tool that cannot start", async () => {
		writeFileSync(tool, "#!/bin/sh\necho out; echo err >&2; exit 3\n");
		expect(await called(tool, [], 30_000)).toEqual({ code: 3, stdout: "out\n", stderr: "err\n" });
		expect((await called(join(scratch, "absent"), [], 30_000)).code).toBe(1);
	});

	it("says the service is not running when the tool's status call fails", async () => {
		writeFileSync(`${tool}.stopped`, "");
		const adapter = await ContainerAdapter.find({ platform: "darwin", paths: [tool] });
		expect(await adapter.unavailable({ image, prepare: [] })).toContain("container system start");
	});

	it("gives the client no standard input, so a command reading it sees its end", async () => {
		const adapter = await ContainerAdapter.find({ platform: "darwin", paths: [tool], name: () => "melian-ws-stdin" });
		const chunks: Buffer[] = [];
		const command = adapter.start(
			{ directory: scratch, command: "cat; echo after", image, reach: "none" as const },
			(chunk) => chunks.push(chunk),
		);
		expect(await command.wait()).toEqual({ exitCode: 0, signal: null });
		expect(Buffer.concat(chunks).toString()).toBe("after\n");
		await command.end();
	});

	// Findings 97d7b0025389f749, 200ef248a0664ba6 and 3b431e03c9b4f314: a call that never answered, and ignored SIGTERM,
	// would have held an open for ever.
	it.each(["network list", "ls -a", "delete --force", "network delete"])(
		"ends a sweep's stalled %s that ignores SIGTERM, and keeps the folder",
		async (stalled) => {
			const self = { pid: process.pid, ppid: process.ppid, start: "" };
			const owner = Owner.current([self])!.name().replace(`-${process.pid}-`, "-4000002-");
			const mounts = [{ source: join(scratch, `melian-workspace-${owner}`, "copy-1") }];
			const entry = (id: string) =>
				JSON.stringify([{ id, configuration: { labels: { "melian.owner": owner }, mounts } }]);
			writeFileSync(
				tool,
				`#!/bin/sh
case "$1 $2" in
  "${stalled}") trap '' TERM; exec /bin/sleep 20;;
  --version*) echo "container CLI version 1.8.0";;
  "ls -a") echo '${entry("melian-ws-1")}';;
  "network list") echo '${entry("melian-prepare-1")}';;
esac
`,
			);
			const folder = join(scratch, `melian-workspace-${owner}`);
			mkdirSync(folder);
			const adapter = await ContainerAdapter.find({
				platform: "darwin",
				paths: [tool],
				call: (path, args) => called(path, args, 1_000),
			});
			await sweepWorkspaces(adapter, { list: () => [self] }, scratch);
			expect(existsSync(folder)).toBe(true);
		},
		10_000,
	);
});
