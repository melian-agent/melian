import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as pipeline from "@melian-agent/pipeline";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { unmet } from "../../../test-needs.ts";
import { gitIn, isolatedGitEnv } from "../../core/test/fixtures/repo.ts";
import type { Io } from "../src/commands.ts";
import { main, usageExitCode } from "../src/main.ts";
import * as probeCommand from "../src/probe.ts";

// `melian probe` reads a directory and runs it through Probe. The runs that need the real sandbox skip where it cannot
// run, unless MELIAN_PROBE_SANDBOX=1 says this host must run them, as CI does on macOS and Linux.

const availability = await pipeline.Probe.availability();
const required = process.env.MELIAN_PROBE_SANDBOX === "1";

let repo: string;
let dir: string;

beforeEach(() => {
	for (const [key, value] of Object.entries(isolatedGitEnv)) vi.stubEnv(key, value);
	repo = realpathSync(mkdtempSync(join(tmpdir(), "melian-probe-cli-")));
	gitIn(repo, "init", "--quiet", "--initial-branch=main");
	writeFileSync(join(repo, "value.txt"), "from the checkout\n");
	gitIn(repo, "add", "value.txt");
	gitIn(repo, "commit", "--quiet", "-m", "base");
	dir = join(repo, "probes", "first");
	mkdirSync(join(dir, "fixture"), { recursive: true });
});

afterEach(() => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
	rmSync(repo, { recursive: true, force: true });
});

async function melian(args: readonly string[]) {
	let stdout = "";
	let stderr = "";
	const io: Io = {
		cwd: repo,
		env: process.env,
		stdout: (text) => {
			stdout += text;
		},
		stderr: (text) => {
			stderr += text;
		},
		color: false,
	};
	return { status: await main(args, io), stdout, stderr };
}

describe("melian probe arguments", () => {
	it("names the bound of --timeout, and the one directory it takes", async () => {
		expect((await melian(["probe"])).stderr).toBe(
			"melian: probe takes one directory\nRun melian --help for usage.\n",
		);
		expect((await melian(["probe", "a", "--timeout", "601"])).stderr).toBe(
			"melian: --timeout takes whole seconds from 1 to 600\nRun melian --help for usage.\n",
		);
		expect((await melian(["review", "main", "--timeout", "5"])).stderr).toBe(
			"melian: --timeout is only available for probe\nRun melian --help for usage.\n",
		);
	});

	it.each([
		[["probe"]],
		[["probe", "a", "b"]],
		[["probe", "a", "--timeout", "0"]],
		[["probe", "a", "--timeout", "601"]],
		[["probe", "a", "--timeout", "1.5"]],
		[["probe", "a", "--timeout", "-1"]],
		[["review", "main", "--timeout", "5"]],
	])("refuses %j as usage", async (args) => {
		const run = vi.spyOn(probeCommand, "probe");
		expect((await melian(args)).status).toBe(usageExitCode);
		expect(run).not.toHaveBeenCalled();
	});

	it.each([
		[["probe", "a", "--trust-head"], { trustHead: true, json: false }],
		[["probe", "a"], { trustHead: false, json: false }],
		[["probe", "a", "--json", "--timeout", "600"], { trustHead: false, json: true, timeout: 600_000 }],
		[["probe", "a", "--timeout", "1"], { trustHead: false, json: false, timeout: 1_000 }],
	])("passes %j on", async (args, options) => {
		const run = vi.spyOn(probeCommand, "probe").mockResolvedValue(0);
		expect((await melian(args)).status).toBe(0);
		expect(run).toHaveBeenCalledExactlyOnceWith(expect.anything(), "a", options);
	});
});

describe("melian probe", () => {
	it("refuses without --trust-head, and opens nothing", async () => {
		writeFileSync(join(dir, "probe.mjs"), "console.log('ran');\n");
		const open = vi.spyOn(pipeline.Probe, "open");
		const result = await melian(["probe", "probes/first"]);
		expect(result).toEqual({
			status: 2,
			stdout: "",
			stderr:
				"melian: the head's code may not run here: nothing git records says whose code the checkout is; pass --trust-head if you have read this code and want it probed\n",
		});
		expect(open).toHaveBeenCalledOnce();
	});

	it("refuses a directory without probe.mjs, or holding a link", async () => {
		expect(await melian(["probe", "probes/first", "--trust-head"])).toMatchObject({
			status: 2,
			stderr: expect.stringContaining("ENOENT"),
		});
		writeFileSync(join(dir, "probe.mjs"), "");
		symlinkSync(join(repo, "value.txt"), join(dir, "fixture", "link"));
		expect(await melian(["probe", "probes/first", "--trust-head"])).toEqual({
			status: 2,
			stdout: "",
			stderr: "melian: fixture/link is neither a file nor a directory\n",
		});
	});

	it("never reads through a fixture swapped for a link or a FIFO after it was listed", {
		timeout: 120_000,
	}, async () => {
		// A process of the test's own swaps the fixture between a regular file, a link to an outside file and a FIFO, as
		// fast as it can, while the CLI reads the directory again and again. A read by path after the check follows the
		// link, and a read that trusts the listing reads the FIFO as an empty file.
		writeFileSync(join(dir, "probe.mjs"), "");
		const outside = join(repo, "outside.txt");
		writeFileSync(outside, "outside");
		const staging = join(repo, "staging");
		mkdirSync(staging);
		expect(spawnSync("mkfifo", [join(staging, "fifo")]).status).toBe(0);
		const stop = join(repo, "stop");
		const swaps = `
const fs = require("node:fs");
const [data, staging, outside, stop] = process.argv.slice(1);
const ends = Date.now() + 60000;
let count = 0;
while (!fs.existsSync(stop) && Date.now() < ends) {
	fs.writeFileSync(staging + "/file", "inside");
	fs.renameSync(staging + "/file", data);
	fs.symlinkSync(outside, staging + "/link");
	fs.renameSync(staging + "/link", data);
	fs.writeFileSync(staging + "/file", "inside");
	fs.renameSync(staging + "/file", data);
	fs.linkSync(staging + "/fifo", staging + "/pipe");
	fs.renameSync(staging + "/pipe", data);
	count++;
}
fs.writeFileSync(stop + ".count", String(count));
`;
		const swapper = spawn(process.execPath, ["-e", swaps, join(dir, "fixture", "data"), staging, outside, stop], {
			stdio: "ignore",
		});
		const read: string[] = [];
		const said = new Set<string>();
		try {
			vi.spyOn(pipeline.Probe, "open").mockImplementation(async (input) => {
				for (const file of input.files ?? []) read.push(Buffer.from(file.bytes ?? file.text ?? "").toString());
				throw new pipeline.ProbeError("invalidProbe", "stop");
			});
			for (let attempt = 0; attempt < 400; attempt++)
				said.add((await melian(["probe", "probes/first", "--trust-head"])).stderr);
		} finally {
			writeFileSync(stop, "");
			if (swapper.exitCode === null && swapper.signalCode === null) await once(swapper, "exit");
		}
		expect(Number(readFileSync(`${stop}.count`, "utf8"))).toBeGreaterThan(0);
		expect(read.filter((text) => text !== "inside")).toEqual([]);
		expect([...said].sort()).toEqual(["melian: fixture/data is neither a file nor a directory\n", "melian: stop\n"]);
	});

	it("refuses a socket without opening it", { tags: ["needs-local-sockets"] }, async () => {
		writeFileSync(join(dir, "probe.mjs"), "");
		// A socket's path has a short length limit, so it is bound in the temporary directory and moved into place.
		const bound = join(tmpdir(), `mps-${process.pid}.sock`);
		const server = createServer();
		await new Promise<void>((resolve, reject) => server.once("error", reject).listen(bound, resolve));
		try {
			renameSync(bound, join(dir, "fixture", "sock"));
			expect(await melian(["probe", "probes/first", "--trust-head"])).toEqual({
				status: 2,
				stdout: "",
				stderr: "melian: fixture/sock is neither a file nor a directory\n",
			});
		} finally {
			await new Promise((resolve) => server.close(resolve));
		}
	});

	it("closes every file it reads", async () => {
		writeFileSync(join(dir, "probe.mjs"), "");
		for (let index = 0; index < 8; index++) writeFileSync(join(dir, `f${index}`), "x");
		vi.spyOn(pipeline.Probe, "open").mockRejectedValue(new pipeline.ProbeError("invalidProbe", "stop"));
		const before = readdirSync("/dev/fd").length;
		await melian(["probe", "probes/first", "--trust-head"]);
		expect(readdirSync("/dev/fd").length).toBe(before);
	});

	it("refuses more files than a probe takes", async () => {
		writeFileSync(join(dir, "probe.mjs"), "");
		for (let index = 0; index <= pipeline.probeLimits.files; index++) writeFileSync(join(dir, `f${index}`), "");
		expect(await melian(["probe", "probes/first", "--trust-head"])).toMatchObject({
			status: 2,
			stderr: `melian: a probe has at most ${pipeline.probeLimits.files} files\n`,
		});
	});

	// Buffer.equals checks all 1 MiB without Vitest walking every byte or printing both buffers on failure.
	it("reads a file at the size bound and refuses one past it before reading it", { timeout: 30_000 }, async () => {
		writeFileSync(join(dir, "probe.mjs"), "");
		writeFileSync(join(dir, "fixture", "big"), "x".repeat(pipeline.probeLimits.fileBytes));
		const open = vi.spyOn(pipeline.Probe, "open").mockRejectedValue(new pipeline.ProbeError("invalidProbe", "stop"));
		expect((await melian(["probe", "probes/first", "--trust-head"])).stderr).toBe("melian: stop\n");
		const files = open.mock.calls[0]![0].files!;
		expect(files).toHaveLength(1);
		const { bytes, ...file } = files[0]!;
		expect(file).toEqual({ path: "fixture/big" });
		expect(Buffer.isBuffer(bytes) && bytes.equals(Buffer.alloc(pipeline.probeLimits.fileBytes, "x"))).toBe(true);
		writeFileSync(join(dir, "fixture", "big"), "x".repeat(pipeline.probeLimits.fileBytes + 1));
		expect(await melian(["probe", "probes/first", "--trust-head"])).toMatchObject({
			status: 2,
			stderr: `melian: fixture/big is larger than ${pipeline.probeLimits.fileBytes} bytes\n`,
		});
		expect(open).toHaveBeenCalledOnce();
	});

	it("reads as many files as a probe takes, and opens nothing past them", async () => {
		writeFileSync(join(dir, "probe.mjs"), "");
		for (let index = 0; index < pipeline.probeLimits.files; index++) writeFileSync(join(dir, `f${index}`), "");
		const open = vi.spyOn(pipeline.Probe, "open").mockRejectedValue(new pipeline.ProbeError("invalidProbe", "stop"));
		await melian(["probe", "probes/first", "--trust-head"]);
		expect(open.mock.calls[0]![0].files).toHaveLength(pipeline.probeLimits.files);
		writeFileSync(join(dir, "extra"), "");
		expect((await melian(["probe", "probes/first", "--trust-head"])).stderr).toBe(
			`melian: a probe has at most ${pipeline.probeLimits.files} files\n`,
		);
		expect(open).toHaveBeenCalledOnce();
	});

	it("refuses the aggregate byte limit while reading, before opening the probe", async () => {
		writeFileSync(join(dir, "probe.mjs"), "");
		// Two files that each fit but together exceed the aggregate: the CLI must refuse while reading, not leave it to
		// Probe.open after both are in memory.
		const half = Math.ceil(pipeline.probeLimits.fileBytes / 2) + 1;
		writeFileSync(join(dir, "a"), "x".repeat(half));
		writeFileSync(join(dir, "b"), "x".repeat(half));
		const open = vi.spyOn(pipeline.Probe, "open");
		expect((await melian(["probe", "probes/first", "--trust-head"])).stderr).toBe(
			`melian: a probe's files hold at most ${pipeline.probeLimits.fileBytes} bytes\n`,
		);
		expect(open).not.toHaveBeenCalled();
	});

	it("opens the probe under the base policy's probe.conditions, and never the head's", async () => {
		writeFileSync(join(repo, "melian.yaml"), "probe:\n  conditions: [base-condition]\n");
		gitIn(repo, "add", "melian.yaml");
		gitIn(repo, "commit", "--quiet", "-m", "base policy");
		gitIn(repo, "checkout", "--quiet", "-b", "head");
		writeFileSync(join(repo, "melian.yaml"), "probe:\n  conditions: [head-condition]\n");
		gitIn(repo, "add", "melian.yaml");
		gitIn(repo, "commit", "--quiet", "-m", "head policy");
		writeFileSync(join(dir, "probe.mjs"), "");
		const open = vi.spyOn(pipeline.Probe, "open").mockRejectedValue(new pipeline.ProbeError("invalidProbe", "stop"));
		await melian(["probe", "probes/first", "--trust-head"]);
		expect(open).toHaveBeenCalledOnce();
		expect(open.mock.calls[0]?.[1].conditions).toEqual(["base-condition"]);
	});

	describe("the base policy's probe.tools", () => {
		const bytes = Buffer.from("#!/bin/sh\necho pinned\n");
		const digest = createHash("sha256").update(bytes).digest("hex");

		function withPolicies(base: string, head: string) {
			writeFileSync(join(repo, "melian.yaml"), base);
			gitIn(repo, "add", "melian.yaml");
			gitIn(repo, "commit", "--quiet", "-m", "base policy");
			gitIn(repo, "checkout", "--quiet", "-b", "head");
			writeFileSync(join(repo, "melian.yaml"), head);
			gitIn(repo, "add", "melian.yaml");
			gitIn(repo, "commit", "--quiet", "-m", "head policy");
			writeFileSync(join(dir, "probe.mjs"), "");
		}

		function fakeSource(pinned: readonly string[]) {
			const member = vi.fn(async (name: string) => {
				if (!pinned.includes(name)) throw new Error(`asked for ${name}`);
				return { bytes, digest };
			});
			const source = { has: (name: string) => pinned.includes(name), member };
			const provisioning = vi
				.spyOn(pipeline.ToolProvisioning, "open")
				.mockResolvedValue(source as unknown as pipeline.ToolProvisioning);
			return { member, provisioning };
		}

		it("opens the probe with the base's pinned tools and their digests, and never the head's", async () => {
			withPolicies("probe:\n  tools: [base-tool]\n", "probe:\n  tools: [head-tool]\n");
			const { member } = fakeSource(["base-tool", "head-tool"]);
			const open = vi
				.spyOn(pipeline.Probe, "open")
				.mockRejectedValue(new pipeline.ProbeError("invalidProbe", "stop"));
			await melian(["probe", "probes/first", "--trust-head"]);
			expect(open).toHaveBeenCalledOnce();
			expect(open.mock.calls[0]?.[1].tools?.tools).toEqual([{ name: "base-tool", digest }]);
			expect(member.mock.calls).toEqual([["base-tool"]]);
		});

		it("opens the tool cache with the command's environment, so a token it holds reaches a fetch", async () => {
			withPolicies("probe:\n  tools: [base-tool]\n", "probe:\n  tools: []\n");
			const { provisioning } = fakeSource(["base-tool"]);
			vi.spyOn(pipeline.Probe, "open").mockRejectedValue(new pipeline.ProbeError("invalidProbe", "stop"));
			await melian(["probe", "probes/first", "--trust-head"]);
			expect(provisioning.mock.calls).toEqual([[expect.any(String), { env: process.env }]]);
		});

		it("opens the probe with no tools, and reads no tool cache, when the base names none", async () => {
			withPolicies("probe:\n  read: [node_modules]\n", "probe:\n  tools: [head-tool]\n");
			const { provisioning } = fakeSource(["head-tool"]);
			const open = vi
				.spyOn(pipeline.Probe, "open")
				.mockRejectedValue(new pipeline.ProbeError("invalidProbe", "stop"));
			await melian(["probe", "probes/first", "--trust-head"]);
			expect(open).toHaveBeenCalledOnce();
			expect(open.mock.calls[0]?.[1]).not.toHaveProperty("tools");
			expect(provisioning).not.toHaveBeenCalled();
		});

		it("refuses, and opens nothing, when the base names a tool Melian's manifest does not pin", async () => {
			withPolicies("probe:\n  tools: [unpinned]\n", "probe:\n  tools: []\n");
			const { member } = fakeSource([]);
			const open = vi.spyOn(pipeline.Probe, "open");
			expect(await melian(["probe", "probes/first", "--trust-head"])).toEqual({
				status: 2,
				stdout: "",
				stderr: "melian: the base policy's probe.tools names unpinned, which Melian's tool manifest does not pin\n",
			});
			expect(open).not.toHaveBeenCalled();
			expect(member).not.toHaveBeenCalled();
		});

		it("refuses an untrusted head before it provisions any tool the base names", async () => {
			withPolicies("probe:\n  tools: [base-tool]\n", "probe:\n  tools: []\n");
			const { member, provisioning } = fakeSource(["base-tool"]);
			member.mockRejectedValue(new Error("the download failed"));
			expect(await melian(["probe", "probes/first"])).toEqual({
				status: 2,
				stdout: "",
				stderr:
					"melian: the head's code may not run here: nothing git records says whose code the checkout is; pass --trust-head if you have read this code and want it probed\n",
			});
			expect(provisioning).not.toHaveBeenCalled();
			expect(member).not.toHaveBeenCalled();
		});

		it("refuses, and opens nothing, when a pinned tool cannot be provisioned", async () => {
			withPolicies("probe:\n  tools: [base-tool]\n", "probe:\n  tools: []\n");
			const { member } = fakeSource(["base-tool"]);
			member.mockRejectedValueOnce(new Error("the download failed"));
			const open = vi.spyOn(pipeline.Probe, "open");
			expect(await melian(["probe", "probes/first", "--trust-head"])).toEqual({
				status: 2,
				stdout: "",
				stderr: "melian: a pinned tool the base policy names could not be provisioned: the download failed\n",
			});
			expect(open).not.toHaveBeenCalled();
		});
	});

	it("fails as any other error does when the directory cannot be read", async () => {
		writeFileSync(join(repo, "plain"), "");
		expect(await melian(["probe", "plain", "--trust-head"])).toMatchObject({
			status: 1,
			stderr: expect.stringContaining("ENOTDIR"),
		});
	});

	it.each([
		[{ exitCode: 0, signal: null, timedOut: false, truncated: false }, 30, 0, "Probe: exited 0"],
		[
			{ exitCode: null, signal: "SIGKILL", timedOut: true, truncated: false },
			2,
			1,
			"Probe: timed out after 2 seconds",
		],
		[{ exitCode: null, signal: "SIGTERM", timedOut: false, truncated: false }, 30, 1, "Probe: ended by SIGTERM"],
		[
			{ exitCode: null, signal: null, timedOut: false, truncated: false },
			30,
			1,
			"Probe: ended with no record of how",
		],
		[
			{ exitCode: 0, signal: null, timedOut: false, truncated: true },
			30,
			1,
			"Probe: exited 0; its output was cut at its limit",
		],
	] as const)("says how the probe ended: %j", async (ended, seconds, status, line) => {
		writeFileSync(join(dir, "probe.mjs"), "");
		const close = vi.fn(async () => ({ removed: true }));
		vi.spyOn(pipeline.Probe, "open").mockResolvedValue({
			run: async () => ({ ...ended, output: "" }),
			close,
		} as never);
		const args = ["probe", "probes/first", "--trust-head", "--timeout", String(seconds)];
		expect(await melian(args)).toEqual({ status, stdout: `${line}\n`, stderr: "" });
		expect(close).toHaveBeenCalledOnce();
	});

	it("closes the probe when its run throws", async () => {
		writeFileSync(join(dir, "probe.mjs"), "");
		const close = vi.fn(async () => ({ removed: true }));
		const run = async () => {
			throw new pipeline.ProbeError("sandboxUnavailable", "refused");
		};
		vi.spyOn(pipeline.Probe, "open").mockResolvedValue({ run, close } as never);
		expect((await melian(["probe", "probes/first", "--trust-head"])).status).toBe(2);
		expect(close).toHaveBeenCalledOnce();
	});

	it("escapes bidi and C1 controls in JSON output, which JSON.stringify leaves alone", async () => {
		writeFileSync(join(dir, "probe.mjs"), "");
		// U+202E reverses the text after it; U+009B is the C1 control sequence introducer.
		const output = "safe\u202eevil\u009b[2Jdone";
		const result = { exitCode: 0, signal: null, output, truncated: false, timedOut: false, error: "ps\u202efailed" };
		const close = vi.fn(async () => ({ removed: true }));
		vi.spyOn(pipeline.Probe, "open").mockResolvedValue({ run: async () => result, close } as never);
		const run = await melian(["probe", "probes/first", "--trust-head", "--json"]);
		expect(run.stdout).not.toMatch(/[\u202e\u009b]/);
		expect(JSON.parse(run.stdout)).toMatchObject({
			output: "safe\\u202eevil\\u009b[2Jdone",
			error: "ps\\u202efailed",
		});
	});

	it("fails a probe that exited 0 when stopping its processes failed, and says why", async () => {
		writeFileSync(join(dir, "probe.mjs"), "");
		const result = {
			exitCode: 0,
			signal: null,
			output: "ok\n",
			truncated: false,
			timedOut: false,
			error: "ps failed",
		};
		const close = vi.fn(async () => ({ removed: true }));
		vi.spyOn(pipeline.Probe, "open").mockResolvedValue({ run: async () => result, close } as never);
		const run = await melian(["probe", "probes/first", "--trust-head"]);
		expect(run.status).toBe(1);
		expect(run.stdout).toBe("ok\nProbe: exited 0; stopping its processes failed: ps failed\n");
		expect((await melian(["probe", "probes/first", "--trust-head", "--json"])).status).toBe(1);
	});

	it("reports a leftover scratch without replacing the probe's result", async () => {
		writeFileSync(join(dir, "probe.mjs"), "");
		const result = { exitCode: 0, signal: null, output: "ok\n", truncated: false, timedOut: false };
		const close = vi.fn(async () => ({ removed: false, leftover: "/tmp/melian-probe-x", reason: "EPERM: unlink" }));
		vi.spyOn(pipeline.Probe, "open").mockResolvedValue({ run: async () => result, close } as never);
		const run = await melian(["probe", "probes/first", "--trust-head"]);
		// The probe passed, but the leftover downgrades the exit and prints a distinct warning naming the path.
		expect(run.status).toBe(1);
		expect(run.stdout).toBe("ok\nProbe: exited 0\n");
		expect(run.stderr).toBe(
			"melian: the probe's scratch could not be removed and was left at /tmp/melian-probe-x: EPERM: unlink\n",
		);
	});

	it("says where the sandbox cannot run", async () => {
		writeFileSync(join(dir, "probe.mjs"), "");
		vi.spyOn(pipeline.Probe, "open").mockRejectedValue(
			new pipeline.ProbeError(
				"sandboxUnavailable",
				"sandbox-runtime cannot run here: bubblewrap\u001b[2J not found",
			),
		);
		expect(await melian(["probe", "probes/first", "--trust-head"])).toEqual({
			status: 2,
			stdout: "",
			stderr: "melian: sandbox-runtime cannot run here: bubblewrap\\u001b[2J not found\n",
		});
	});

	const sandboxed = { tags: ["needs-sandbox"], meta: unmet("needs-sandbox", !availability.available && !required) };
	describe("under the sandbox", sandboxed, () => {
		it("runs the probe in the checkout with its files and prints how it ended", { timeout: 60_000 }, async () => {
			writeFileSync(join(dir, "fixture", "name.txt"), "fixture\n");
			writeFileSync(
				join(dir, "probe.mjs"),
				[
					'import { readFileSync } from "node:fs";',
					'process.stdout.write(readFileSync("value.txt", "utf8"));',
					'process.stdout.write(readFileSync(new URL("./fixture/name.txt", import.meta.url), "utf8"));',
					'process.stdout.write("\\u001b[31m\\n");',
				].join("\n"),
			);
			expect(await melian(["probe", "probes/first", "--trust-head"])).toEqual({
				status: 0,
				stdout: "from the checkout\nfixture\n\\u001b[31m\nProbe: exited 0\n",
				stderr: "",
			});
		});

		it("copies in what the base policy's probe.read allows, and ignores the head's", {
			timeout: 60_000,
		}, async () => {
			writeFileSync(join(repo, "melian.yaml"), "probe:\n  read: [base-allowed]\n");
			gitIn(repo, "add", "melian.yaml");
			gitIn(repo, "commit", "--quiet", "-m", "base policy");
			gitIn(repo, "checkout", "--quiet", "-b", "head");
			writeFileSync(join(repo, "melian.yaml"), "probe:\n  read: [base-allowed, head-allowed]\n");
			gitIn(repo, "add", "melian.yaml");
			gitIn(repo, "commit", "--quiet", "-m", "head policy");
			for (const name of ["base-allowed", "head-allowed"]) {
				mkdirSync(join(repo, name));
				writeFileSync(join(repo, name, "x.txt"), `${name}\n`);
			}
			writeFileSync(
				join(dir, "probe.mjs"),
				[
					'import { readFileSync } from "node:fs";',
					'for (const name of ["base-allowed", "head-allowed"]) {',
					'  try { console.log(readFileSync(name + "/x.txt", "utf8").trim()); } catch (error) { console.log(name, error.code); }',
					"}",
				].join("\n"),
			);
			expect(await melian(["probe", "probes/first", "--trust-head"])).toEqual({
				status: 0,
				stdout: "base-allowed\nhead-allowed ENOENT\nProbe: exited 0\n",
				stderr: "",
			});
		});

		it("exits 1 for a probe that fails, and prints JSON", { timeout: 60_000 }, async () => {
			writeFileSync(join(dir, "probe.mjs"), "console.log('no'); process.exit(4);\n");
			const result = await melian(["probe", "probes/first", "--trust-head", "--json"]);
			expect(result.status).toBe(1);
			expect(JSON.parse(result.stdout)).toEqual({
				exitCode: 4,
				signal: null,
				// visibleText escapes every control, the newline included, as the plain output does per line.
				output: "no\\u000a",
				truncated: false,
				timedOut: false,
			});
		});

		it("exits 1 for a probe past its time limit", { timeout: 60_000 }, async () => {
			writeFileSync(join(dir, "probe.mjs"), "setInterval(() => {}, 1000);\n");
			expect(await melian(["probe", "probes/first", "--trust-head", "--timeout", "1"])).toEqual({
				status: 1,
				stdout: "Probe: timed out after 1 second\n",
				stderr: "",
			});
		});

		it("exits 1 for a probe that floods its output", { timeout: 60_000 }, async () => {
			writeFileSync(
				join(dir, "probe.mjs"),
				'const flood = () => process.stdout.write("y".repeat(65536), flood);\nflood();\n',
			);
			const result = await melian(["probe", "probes/first", "--trust-head"]);
			expect(result.status).toBe(1);
			const output = "y".repeat(pipeline.probeLimits.output.default);
			expect(result.stdout.slice(0, output.length + 1)).toBe(`${output}\n`);
			expect(result.stdout.slice(output.length + 1)).toMatch(
				/^Probe: (exited \d+|ended by SIG[A-Z]+|ended with no record of how); its output was cut at its limit\n$/,
			);
		});
	});
});
