import { chmod, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ToolResult } from "../src/container-command.ts";
import { ContainerSlots, DockerAdapter, type DockerAdapterOptions, dockerSettings } from "../src/docker-workspace.ts";

// The adapter's own way of running the client, against a shell script that stands in for it, records how it was run,
// and runs the command's shell itself. Every other test fakes the client, so these are what hold the empty
// environment, the configuration directory and the closed standard input.

const image = `example.invalid/image@sha256:${"a".repeat(64)}`;
const gib = 1024 ** 3;
const versionJson = JSON.stringify({
	Client: { Version: "29.9.3" },
	Server: { Version: "29.9.3", Os: "linux", Arch: "amd64", Components: [{ Name: "Engine", Version: "29.9.3" }] },
});
const infoJson = JSON.stringify({
	MemTotal: 16 * gib,
	NCPU: 4,
	MemoryLimit: true,
	SwapLimit: true,
	PidsLimit: true,
	SecurityOptions: ["name=seccomp,profile=builtin"],
	Runtimes: { runsc: { path: "/usr/bin/runsc" } },
});

let scratch: string;
let previous: string | undefined;

beforeAll(async () => {
	previous = process.env.TMPDIR;
	scratch = await mkdtemp(join(tmpdir(), "melian-docker-client-"));
	process.env.TMPDIR = scratch;
});

afterAll(async () => {
	if (previous === undefined) delete process.env.TMPDIR;
	else process.env.TMPDIR = previous;
	await rm(scratch, { recursive: true, force: true });
});

// Writes the stand-in client: it logs its arguments, whether its configuration directory exists, and its environment,
// then runs `body`.
async function client(body: string): Promise<{ path: string; log: string }> {
	const directory = await mkdtemp(join(scratch, "client-"));
	const path = join(directory, "docker");
	const log = join(directory, "log");
	await writeFile(
		path,
		[
			"#!/bin/sh",
			`{ printf 'call'; for a in "$@"; do printf ' [%s]' "$a"; done; printf '\\n'; if [ -d "$2" ]; then echo dir-exists; fi; /usr/bin/env; echo env-end; } >> '${log}'`,
			body,
		].join("\n"),
	);
	await chmod(path, 0o755);
	return { path, log };
}

// The calls the stand-in logged, each with its arguments, whether its directory existed, and its environment, less
// the `PWD` its own shell exports.
async function logged(log: string): Promise<{ args: string[]; dir: boolean; env: string[] }[]> {
	const calls: { args: string[]; dir: boolean; env: string[] }[] = [];
	for (const block of (await readFile(log, "utf8")).split("env-end\n").filter((each) => each !== "")) {
		const [first = "", ...rest] = block.split("\n").filter((line) => line !== "");
		const dir = rest[0] === "dir-exists";
		calls.push({
			args: [...first.matchAll(/\[([^\]]*)\]/g)].map((match) => match[1]!),
			dir,
			env: rest.slice(dir ? 1 : 0).filter((line) => !line.startsWith("PWD=")),
		});
	}
	return calls;
}

async function leftovers(): Promise<string[]> {
	return (await readdir(scratch)).filter(
		(name) => name.startsWith("melian-docker-") && !name.startsWith("melian-docker-client-"),
	);
}

// Answers every call but the container runs, as the daemon would for a host where they can run.
const call = async (tool: string, args: readonly string[]): Promise<ToolResult> => {
	if (tool === "/usr/bin/runsc") return { code: 0, stdout: "runsc version release-20261214.0\n", stderr: "" };
	if (args[0] === "version") return { code: 0, stdout: versionJson, stderr: "" };
	if (args[0] === "info") return { code: 0, stdout: infoJson, stderr: "" };
	if (args[0] === "image") return { code: 0, stdout: `${JSON.stringify({ Cmd: ["sh"] })}\n`, stderr: "" };
	return { code: 0, stdout: "", stderr: "" };
};

function options(path: string, more: Partial<DockerAdapterOptions> = {}): DockerAdapterOptions {
	let names = 0;
	return {
		platform: "linux",
		paths: [path],
		uid: 1000,
		gid: 1001,
		grace: 20,
		slots: new ContainerSlots(4),
		name: () => `melian-ws-client${names++}`,
		call,
		...more,
	};
}

// Answers the kernel check as gVisor would, and runs any other container's shell on the host.
const runs = [
	`for a in "$@"; do if [ "$a" = '${dockerSettings.checkImage}' ]; then eval "marker=\\\${$(($# - 1))}"; printf '%s\\n4.19.0-gvisor\\nno-keys\\n' "$marker"; exit 0; fi; done`,
	`while [ "$#" -gt 0 ] && [ "$1" != /bin/sh ]; do shift; done`,
	`exec "$@"`,
].join("\n");

describe("the Docker client as the adapter runs it", () => {
	it("calls it with an empty environment and a configuration directory it removes, and reads its exit codes", async () => {
		const { path, log } = await client(
			[
				`case "$3" in`,
				`version) printf '%s' '${versionJson}'; exit 0;;`,
				`info) printf '%s' '${infoJson}'; echo refused >&2; exit 7;;`,
				"esac",
				"exit 9",
			].join("\n"),
		);
		const adapter = await DockerAdapter.find(options(path, { call: undefined }));
		expect(await adapter.refusal({ image, prepare: [] })).toEqual({
			cause: "daemon-unanswered",
			reason: "Docker's daemon did not answer",
			detail: "`docker info` did not answer in a shape Melian reads",
		});
		const calls = await logged(log);
		expect(calls.map((each) => each.args.slice(2))).toEqual([
			["version", "--format", "{{json .}}"],
			["info", "--format", "{{json .}}"],
		]);
		for (const each of calls) {
			expect(each.args[0]).toBe("--config");
			expect(dirname(each.args[1]!)).toBe(scratch);
			expect(basename(each.args[1]!)).toMatch(new RegExp(`^melian-docker-[0-9a-f]{16}-${process.pid}-[0-9a-f]{8}$`));
			expect(each.dir).toBe(true);
			expect(each.env).toEqual([]);
		}
		expect(await leftovers()).toEqual([]);
	});

	it("starts a command with an empty environment, a configuration directory it removes, and no standard input", async () => {
		const { path, log } = await client(runs);
		const adapter = await DockerAdapter.find(options(path));
		expect(await adapter.refusal({ image, prepare: [] })).toBeUndefined();
		const chunks: Buffer[] = [];
		const started = adapter.start(
			{
				directory: scratch,
				command: "printf 'out\\n'; /bin/cat; printf 'after\\n' >&2; exit 5",
				image,
				reach: "none",
			},
			(chunk) => chunks.push(chunk),
		);
		expect(await started.wait()).toEqual({ exitCode: 5, signal: null });
		await started.end();
		expect(Buffer.concat(chunks).toString()).toBe("out\nafter\n");
		const calls = await logged(log);
		expect(calls).toHaveLength(2);
		for (const each of calls) {
			expect(each.args.slice(0, 1)).toEqual(["--config"]);
			expect(dirname(each.args[1]!)).toBe(scratch);
			expect(basename(each.args[1]!)).toMatch(new RegExp(`^melian-docker-[0-9a-f]{16}-${process.pid}-[0-9a-f]{8}$`));
			expect(each.args[2]).toBe("run");
			expect(each.dir).toBe(true);
			expect(each.env).toEqual([]);
		}
		expect(await leftovers()).toEqual([]);
	});

	it("gives up on a client that never answers once its call's time has passed", async () => {
		const { path } = await client("exec /bin/sleep 30");
		const began = Date.now();
		const adapter = await DockerAdapter.find(options(path, { call: undefined, callTimeout: 200 }));
		expect(await adapter.refusal({ image, prepare: [] })).toEqual({
			cause: "daemon-unanswered",
			reason: "Docker's daemon did not answer",
		});
		expect(Date.now() - began).toBeLessThan(5_000);
		expect(await leftovers()).toEqual([]);
	});

	it("removes the configuration directory of a client that never started", async () => {
		const { path } = await client(runs);
		const adapter = await DockerAdapter.find(options(path));
		await rm(path);
		const started = adapter.start({ directory: scratch, command: "true", image, reach: "none" }, () => {});
		await expect(started.wait()).rejects.toThrow("did not start");
		await started.end();
		expect(await leftovers()).toEqual([]);
	});
});
