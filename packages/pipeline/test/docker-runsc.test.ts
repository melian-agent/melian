import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { type ProcessEntry, ProcessTable, terminateRecorded } from "@melian-agent/core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { RunscRuntime, runscCauses } from "../src/docker-runsc.ts";

const version = { code: 0, stdout: "runsc version release-20261207.4\nspec: 1.1.0\n", stderr: "" };

// A fake that answers only the one request the check may make: `--version`, at the absolute path the entry names.
function answering(path: string, result = version) {
	const calls: { tool: string; args: readonly string[]; timeout: number }[] = [];
	const call = async (tool: string, args: readonly string[], timeout: number) => {
		calls.push({ tool, args, timeout });
		if (tool !== path || args.length !== 1 || args[0] !== "--version")
			throw new Error(`unexpected call ${tool} ${args}`);
		return result;
	};
	return { calls, call };
}

type Recorded = { pid: number; start: string; command?: string };

// A stand-in writes its pids as it starts; reading them then, while each runs, records the start that guards cleanup
// against a pid a later process took.
// The records keep the file's order, shell first, and each process's command, which `terminateRecorded` also matches.
// A child can write its pid before the table lists it or before it execs. So the helper waits until the table lists
// every pid, each running the program `settled` names for it. It compares base names, since macOS's ps gives a path.
async function recordWritten(
	file: string,
	settled: readonly (string | undefined)[],
	list = () => new ProcessTable().list(),
): Promise<Recorded[]> {
	for (let wait = 0; wait < 500; wait++) {
		const text = existsSync(file) ? readFileSync(file, "utf8") : "";
		if (text.endsWith("\n")) {
			const table = list();
			const entries = text
				.trim()
				.split(" ")
				.map(Number)
				.map((pid) => table.find((entry) => entry.pid === pid && entry.state?.startsWith("Z") !== true));
			const found = entries.filter((entry): entry is ProcessEntry => entry !== undefined);
			const ready = found.every(
				(entry, at) => settled[at] === undefined || basename(entry.command ?? "") === settled[at],
			);
			if (found.length === entries.length && ready)
				return found.map(({ pid, start, command }) =>
					command === undefined ? { pid, start } : { pid, start, command },
				);
		}
		await new Promise((done) => setTimeout(done, 10));
	}
	throw new Error(`${file} was never written, or its processes never ran ${settled.join(" ")}`);
}

function stillRunning(records: Recorded[]): Recorded[] {
	const table = new ProcessTable().list();
	return records.filter((record) =>
		table.some(
			(entry) =>
				entry.pid === record.pid &&
				entry.start === record.start &&
				(record.command === undefined || entry.command === record.command) &&
				entry.state?.startsWith("Z") !== true,
		),
	);
}

const stopRecorded = (records: Recorded[]) =>
	terminateRecorded(records, new ProcessTable(), (ms) => new Promise((done) => setTimeout(done, ms)), []);

function info(runsc: unknown): unknown {
	return { Runtimes: { runc: { path: "runc" }, ...(runsc === undefined ? {} : { runsc }) } };
}

describe("RunscRuntime.find", () => {
	it("runs --version at an absolute path and keeps the path and release together", async () => {
		const fake = answering("/usr/local/bin/runsc");
		const found = await RunscRuntime.find(info({ path: "/usr/local/bin/runsc" }), { call: fake.call });
		expect(found).toBeInstanceOf(RunscRuntime);
		expect(found).toEqual(expect.objectContaining({ path: "/usr/local/bin/runsc", release: "release-20261207.4" }));
		expect(fake.calls).toEqual([{ tool: "/usr/local/bin/runsc", args: ["--version"], timeout: 30_000 }]);
	});

	it("passes the timeout it is given", async () => {
		const fake = answering("/usr/local/bin/runsc");
		await RunscRuntime.find(info({ path: "/usr/local/bin/runsc" }), { call: fake.call, timeout: 5 });
		expect(fake.calls).toEqual([{ tool: "/usr/local/bin/runsc", args: ["--version"], timeout: 5 }]);
	});

	it.each([
		["a bare name", "runsc"],
		["a relative path", "./runsc"],
		["a path relative to a parent", "../bin/runsc"],
		["an empty path", ""],
		["a Windows path with a drive", "C:\\runsc"],
		["a Windows path from the drive's root", "\\runsc"],
	])("refuses %s, and runs nothing", async (_label, path) => {
		const fake = answering(path);
		const found = await RunscRuntime.find(info({ path }), { call: fake.call });
		expect(found).toEqual({ cause: "runsc-relative-path", reason: expect.stringContaining("absolute") });
		expect(fake.calls).toEqual([]);
	});

	it("refuses a shim entry with no path, and runs nothing", async () => {
		const fake = answering("/usr/local/bin/runsc");
		const found = await RunscRuntime.find(info({ runtimeType: "io.containerd.runsc.v1" }), { call: fake.call });
		expect(found).toEqual({ cause: "runsc-no-path", reason: expect.stringContaining("runtimeType") });
		expect(fake.calls).toEqual([]);
	});

	it.each([
		["a number", 7],
		["null", null],
	])("refuses a path that is %s as no path", async (_label, path) => {
		const fake = answering("/usr/local/bin/runsc");
		const found = await RunscRuntime.find(info({ path }), { call: fake.call });
		expect(found).toEqual({ cause: "runsc-no-path", reason: "Docker's runsc runtime names no path" });
		expect(fake.calls).toEqual([]);
	});

	it.each([
		["no runsc runtime", info(undefined)],
		["a runsc entry that is not an object", info("runsc")],
		["a runsc entry that is a list", info(["/usr/local/bin/runsc"])],
		["no runtimes", {}],
		["runtimes that are not an object", { Runtimes: ["runsc"] }],
		["an answer that is not an object", null],
	])("reads %s as runsc missing, and runs nothing", async (_label, answer) => {
		const fake = answering("/usr/local/bin/runsc");
		const found = await RunscRuntime.find(answer, { call: fake.call });
		expect(found).toEqual({ cause: "runsc-missing", reason: expect.stringContaining("runsc") });
		expect(fake.calls).toEqual([]);
	});

	it.each([
		["exits non-zero", { code: 1, stdout: version.stdout, stderr: "" }],
		["prints no version line", { code: 0, stdout: "spec: 1.1.0\n", stderr: "" }],
		["prints an empty version", { code: 0, stdout: "runsc version \n", stderr: "" }],
		[
			"prints the version on a later line only",
			{ code: 0, stdout: "spec: 1.1.0\nrunsc version release-1\n", stderr: "" },
		],
		["prints a version with a space in it", { code: 0, stdout: "runsc version release-1 extra\n", stderr: "" }],
		["prints the version after other text", { code: 0, stdout: "xrunsc version release-1\n", stderr: "" }],
	])("refuses a binary that %s", async (_label, result) => {
		const fake = answering("/usr/local/bin/runsc", result);
		const found = await RunscRuntime.find(info({ path: "/usr/local/bin/runsc" }), { call: fake.call });
		expect(found).toEqual({ cause: "runsc-no-release", reason: expect.stringContaining("/usr/local/bin/runsc") });
		expect(fake.calls).toHaveLength(1);
	});

	it.each([
		["a terminal escape", "runsc version \u001b[31mrelease-1\n"],
		["a control character", "runsc version rel\u0001ease\n"],
		["a character past ASCII", "runsc version release-\u00e9\n"],
		["the delete character", "runsc version rel\u007fease\n"],
		["129 characters", `runsc version ${"r".repeat(129)}\n`],
	])("refuses a release holding %s", async (_label, stdout) => {
		const fake = answering("/usr/local/bin/runsc", { code: 0, stdout, stderr: "" });
		const found = await RunscRuntime.find(info({ path: "/usr/local/bin/runsc" }), { call: fake.call });
		expect(found).toEqual({ cause: "runsc-no-release", reason: expect.stringContaining("/usr/local/bin/runsc") });
	});

	it("keeps a release of one character", async () => {
		const fake = answering("/usr/local/bin/runsc", { code: 0, stdout: "runsc version !\n", stderr: "" });
		const found = await RunscRuntime.find(info({ path: "/usr/local/bin/runsc" }), { call: fake.call });
		expect(found).toEqual(expect.objectContaining({ release: "!" }));
	});

	it("keeps a release of 128 printable characters", async () => {
		const release = `!${"r".repeat(125)}~=`;
		const fake = answering("/usr/local/bin/runsc", { code: 0, stdout: `runsc version ${release}\n`, stderr: "" });
		const found = await RunscRuntime.find(info({ path: "/usr/local/bin/runsc" }), { call: fake.call });
		expect(found).toEqual(expect.objectContaining({ release }));
	});

	it("names each cause the decision names, and no other", () => {
		expect([...runscCauses]).toEqual(["runsc-missing", "runsc-no-path", "runsc-relative-path", "runsc-no-release"]);
	});

	it("builds no runtime but through find", () => {
		// The path and release come out of one object, so a caller cannot read the path without the check.
		expect(() =>
			Reflect.construct(RunscRuntime, [Symbol("RunscRuntime.find"), "/usr/local/bin/runsc", "release-1"]),
		).toThrow();
	});
});

describe("recordWritten", () => {
	// A child can publish its pid before the table lists it, and before it execs. macOS's ps names a program by its path.
	// So the helper reads until every pid runs the program it names, and keeps each command as ps gave it.
	it("records every pid once each runs the program named, by ps's own name for it", async () => {
		const dir = mkdtempSync(join(tmpdir(), "melian-record-"));
		const pids = join(dir, "pids");
		writeFileSync(pids, "101 102\n");
		const start = "Mon Dec 21 00:00:00 2026";
		const commands = [undefined, "sh", "/bin/sleep"];
		let reads = 0;
		const list = () => {
			const command = commands[Math.min(reads++, commands.length - 1)];
			const shell = { pid: 101, ppid: 1, start, state: "S", command: "sh" };
			return command === undefined ? [shell] : [shell, { pid: 102, ppid: 101, start, state: "S", command }];
		};
		try {
			expect(await recordWritten(pids, [undefined, "sleep"], list)).toEqual([
				{ pid: 101, start, command: "sh" },
				{ pid: 102, start, command: "/bin/sleep" },
			]);
			expect(reads).toBe(3);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	}, 10_000);
});

describe("RunscRuntime.find with real binaries", () => {
	let root: string;
	const marker = "MELIAN_RUNSC_TEST_MARKER";

	beforeAll(() => {
		root = realpathSync(mkdtempSync(join(tmpdir(), "melian-runsc-")));
		mkdirSync(join(root, "bin"));
		mkdirSync(join(root, "sub"));
		// It names a release only when neither HOME nor the marker reached it, so an environment of the reviewer's fails it.
		// It also exits non-zero unless its one argument is `--version`, so a call that loses the argument names no release.
		const script = `#!/bin/sh\n[ "$#" = 1 ] && [ "$1" = --version ] || exit 2\nif [ -z "\${HOME+x}" ] && [ -z "\${${marker}+x}" ]; then echo "runsc version release-20261207.4"; else echo "runsc version release-leaked"; fi\n`;
		writeFileSync(join(root, "bin", "runsc"), script);
		chmodSync(join(root, "bin", "runsc"), 0o755);
		symlinkSync(join(root, "bin", "runsc"), join(root, "link"));
		writeFileSync(join(root, "bin", "failing"), '#!/bin/sh\necho "runsc version release-20261207.4"\nexit 3\n');
		chmodSync(join(root, "bin", "failing"), 0o755);
		for (const [name, release] of [
			["older", "release-20261207.4"],
			["newer", "release-20261208.1"],
		]) {
			writeFileSync(join(root, "bin", name), `#!/bin/sh\necho "runsc version ${release}"\n`);
			chmodSync(join(root, "bin", name), 0o755);
		}
		// Lexically `jump/..` is the root, but the kernel follows `jump` first and lands in `other`.
		mkdirSync(join(root, "other", "nested"), { recursive: true });
		mkdirSync(join(root, "other", "bin"));
		writeFileSync(join(root, "other", "bin", "runsc"), '#!/bin/sh\necho "runsc version release-other"\n');
		chmodSync(join(root, "other", "bin", "runsc"), 0o755);
		symlinkSync(join(root, "other", "nested"), join(root, "jump"));
		// The script names the release, so its padding is what the line `runsc version ...` leaves of each size.
		const line = "runsc version release-20261207.4\n";
		for (const size of [65_536, 65_537])
			for (const stream of ["out", "err"]) {
				const pad = stream === "out" ? size - line.length : size;
				const target = stream === "out" ? "" : " >&2";
				writeFileSync(
					join(root, "bin", `${stream}-${size}`),
					`#!/bin/sh\nprintf '%s' '${line.trimEnd()}'; echo\nhead -c ${pad} /dev/zero | tr '\\0' x${target}\n`,
				);
				chmodSync(join(root, "bin", `${stream}-${size}`), 0o755);
			}
		writeFileSync(join(root, "bin", "slow"), '#!/bin/sh\nsleep 1\necho "runsc version release-20261207.4"\n');
		chmodSync(join(root, "bin", "slow"), 0o755);
		writeFileSync(join(root, "bin", "slower"), '#!/bin/sh\nsleep 4\necho "runsc version release-20261207.4"\n');
		chmodSync(join(root, "bin", "slower"), 0o755);
		process.env[marker] = "set";
	});

	afterAll(() => {
		delete process.env[marker];
		rmSync(root, { recursive: true, force: true });
	});

	it("runs the binary with an empty environment", async () => {
		const found = await RunscRuntime.find(info({ path: join(root, "bin", "runsc") }));
		expect(found).toEqual(
			expect.objectContaining({ path: join(root, "bin", "runsc"), release: "release-20261207.4" }),
		);
	});

	// The binary answers after a second, so a deadline shorter than the one given, or than the default, refuses it.
	it("waits for a binary within the timeout it is given", async () => {
		expect(await RunscRuntime.find(info({ path: join(root, "bin", "slow") }), { timeout: 3_000 })).toEqual(
			expect.objectContaining({ release: "release-20261207.4" }),
		);
	});

	it("waits for a binary within the default timeout", async () => {
		expect(await RunscRuntime.find(info({ path: join(root, "bin", "slow") }))).toEqual(
			expect.objectContaining({ release: "release-20261207.4" }),
		);
	});

	// Four seconds is past every short deadline the other tests give, so only the default of 30 seconds lets it answer.
	it("waits for a binary that answers after four seconds under the default timeout", { timeout: 20_000 }, async () => {
		expect(await RunscRuntime.find(info({ path: join(root, "bin", "slower") }))).toEqual(
			expect.objectContaining({ release: "release-20261207.4" }),
		);
	});

	it("runs a path with .. segments as the kernel resolves it, and keeps the text as given", async () => {
		const path = `${root}/sub/../bin/runsc`;
		const found = await RunscRuntime.find(info({ path }));
		expect(found).toEqual(expect.objectContaining({ path, release: "release-20261207.4" }));
	});

	it("runs a symlink's target, and keeps the link's path as given", async () => {
		const path = join(root, "link");
		const found = await RunscRuntime.find(info({ path }));
		expect(found).toEqual(expect.objectContaining({ path, release: "release-20261207.4" }));
	});

	it("runs a .. after a linked directory where the kernel lands, not where the text reads", async () => {
		const path = `${root}/jump/../bin/runsc`;
		const found = await RunscRuntime.find(info({ path }));
		expect(found).toEqual(expect.objectContaining({ path, release: "release-other" }));
	});

	it("reads each release from the binary the link names at that call", async () => {
		const path = join(root, "current");
		symlinkSync(join(root, "bin", "older"), path);
		try {
			expect(await RunscRuntime.find(info({ path }))).toEqual(
				expect.objectContaining({ release: "release-20261207.4" }),
			);
			rmSync(path);
			symlinkSync(join(root, "bin", "newer"), path);
			expect(await RunscRuntime.find(info({ path }))).toEqual(
				expect.objectContaining({ release: "release-20261208.1" }),
			);
		} finally {
			rmSync(path, { force: true });
		}
	});

	it.each(["out", "err"])("keeps a release with 65,536 bytes on std%s, and refuses one byte more", async (stream) => {
		expect(await RunscRuntime.find(info({ path: join(root, "bin", `${stream}-65536`) }))).toEqual(
			expect.objectContaining({ release: "release-20261207.4" }),
		);
		expect(await RunscRuntime.find(info({ path: join(root, "bin", `${stream}-65537`) }))).toEqual(
			expect.objectContaining({ cause: "runsc-no-release" }),
		);
	});

	// Each stand-in writes its own pid and its child's to a file, so the test can see they ended and stop any that did not.
	it.each([
		["ignores SIGTERM", "trap '' TERM\nsleep 10 &\necho $$ $! > \"$1\"\nwait"],
		["leaves a child holding its output", 'sleep 10 &\necho $$ $! > "$1"\nwait'],
		[
			"exits cleanly on SIGTERM while its child ignores it",
			`(trap '' TERM; exec sleep 10) &\ntrap 'exit 0' TERM\necho $$ $! > "$1"\nwait`,
		],
	])(
		"ends a binary that %s by its deadline, with no release and nothing left running",
		async (_, body) => {
			const script = join(root, "bin", `deadline-${_.split(" ")[0]}`);
			const pids = join(root, `${_.split(" ")[0]}.pids`);
			writeFileSync(
				script,
				`#!/bin/sh\necho "runsc version release-20261207.4"\n${body.replace('"$1"', `'${pids}'`)}\n`,
			);
			chmodSync(script, 0o755);
			let records: Recorded[] = [];
			const started = performance.now();
			try {
				const finding = RunscRuntime.find(info({ path: script }), { timeout: 500 });
				records = await recordWritten(pids, [undefined, "sleep"]);
				expect(records).toHaveLength(2);
				const found = await finding;
				expect(performance.now() - started).toBeLessThan(5_000);
				expect(found).toEqual(expect.objectContaining({ cause: "runsc-no-release" }));
				expect(stillRunning(records)).toEqual([]);
			} finally {
				await stopRecorded(records);
			}
		},
		30_000,
	);

	it.each([
		["cannot be read, so only the binary's own handle ends it", 0],
		["fails partway through the stop, which still settles the call", 1],
	])(
		"ends a binary by its deadline when the process table %s",
		async (_, reads) => {
			const script = join(root, "bin", `deadline-table-${reads}`);
			const pids = join(root, `table-${reads}.pids`);
			writeFileSync(
				script,
				`#!/bin/sh\necho "runsc version release-20261207.4"\nsleep 10 &\necho $$ $! > '${pids}'\nwait\n`,
			);
			chmodSync(script, 0o755);
			let left = reads;
			let failed = 0;
			const processes = {
				list: () => {
					if (left-- <= 0) {
						failed++;
						throw new Error("ps is unavailable");
					}
					return new ProcessTable().list();
				},
				kill: () => {},
			};
			let records: Recorded[] = [];
			const running = () => stillRunning(records.slice(0, 1)).length > 0;
			try {
				const finding = RunscRuntime.find(info({ path: script }), { timeout: 500, processes });
				records = await recordWritten(pids, [undefined, "sleep"]);
				expect(records).toHaveLength(2);
				expect(await finding).toEqual(expect.objectContaining({ cause: "runsc-no-release" }));
				expect(failed).toBe(1);
				for (let wait = 0; wait < 40 && running(); wait++) await new Promise((done) => setTimeout(done, 50));
				expect(running()).toBe(false);
			} finally {
				await stopRecorded(records);
			}
		},
		10_000,
	);

	// The stop's own table reads take what a loaded host gives them, so they are measured and left out of the bound.
	it("stops the binary at its deadline, not before and not long after", async () => {
		const script = join(root, "bin", "deadline-plain");
		const pids = join(root, "plain.pids");
		writeFileSync(script, `#!/bin/sh\necho "runsc version release-20261207.4"\necho $$ > '${pids}'\nexec sleep 5\n`);
		chmodSync(script, 0o755);
		let reading = 0;
		const table = new ProcessTable();
		const processes = {
			list: () => {
				const started = performance.now();
				try {
					return table.list();
				} finally {
					reading += performance.now() - started;
				}
			},
			kill: (pid: number, signal: "SIGTERM" | "SIGKILL") => table.kill(pid, signal),
		};
		let records: Recorded[] = [];
		const started = performance.now();
		try {
			const finding = RunscRuntime.find(info({ path: script }), { timeout: 500, processes });
			records = await recordWritten(pids, ["sleep"], processes.list);
			expect(records).toHaveLength(1);
			const found = await finding;
			const took = performance.now() - started;
			expect(found).toEqual(expect.objectContaining({ cause: "runsc-no-release" }));
			expect(took).toBeGreaterThanOrEqual(500);
			expect(took - reading).toBeLessThan(900);
		} finally {
			await stopRecorded(records);
		}
	});

	// A child that writes after the deadline dies of SIGPIPE only once Melian has closed its end of the pipe.
	it.each(["", " >&2"])(
		"closes its end of each pipe at the deadline, here%s",
		async (target) => {
			const name = target === "" ? "stdout" : "stderr";
			const wrote = join(root, `wrote-${name}`);
			const pids = join(root, `pipe-${name}.pids`);
			const script = join(root, "bin", `deadline-pipe-${name}`);
			writeFileSync(
				script,
				`#!/bin/sh\necho "runsc version release-20261207.4"\n(sleep 1; echo more${target}; touch '${wrote}') &\necho $! > '${pids}'\n`,
			);
			chmodSync(script, 0o755);
			let records: Recorded[] = [];
			try {
				const finding = RunscRuntime.find(info({ path: script }), { timeout: 300 });
				records = await recordWritten(pids, [undefined]);
				expect(records).toHaveLength(1);
				expect(await finding).toEqual(expect.objectContaining({ cause: "runsc-no-release" }));
				await new Promise((done) => setTimeout(done, 1_500));
				expect(existsSync(wrote)).toBe(false);
			} finally {
				await stopRecorded(records);
			}
		},
		10_000,
	);

	// Each read stands for a ps that a loaded host makes take most of a second; unbounded, the stop makes about thirty.
	it("bounds the whole stop, however slow each read of the process table is", async () => {
		const script = join(root, "bin", "deadline-slow-table");
		const pids = join(root, "slow-table.pids");
		writeFileSync(
			script,
			`#!/bin/sh\necho "runsc version release-20261207.4"\ntrap '' TERM\nsleep 30 &\necho $$ $! > '${pids}'\nwait\n`,
		);
		chmodSync(script, 0o755);
		const table = new ProcessTable();
		const pause = new Int32Array(new SharedArrayBuffer(4));
		const processes = {
			list: () => {
				Atomics.wait(pause, 0, 0, 600);
				return table.list();
			},
			kill: () => {},
		};
		let records: Recorded[] = [];
		const started = performance.now();
		try {
			const finding = RunscRuntime.find(info({ path: script }), { timeout: 500, processes });
			records = await recordWritten(pids, [undefined, "sleep"]);
			expect(records).toHaveLength(2);
			expect(await finding).toEqual(expect.objectContaining({ cause: "runsc-no-release" }));
			expect(performance.now() - started).toBeLessThan(14_000);
		} finally {
			await stopRecorded(records);
		}
	}, 60_000);

	it("leaves no deadline pending once the binary has answered", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		try {
			expect(await RunscRuntime.find(info({ path: join(root, "bin", "runsc") }))).toEqual(
				expect.objectContaining({ release: "release-20261207.4" }),
			);
			expect(vi.getTimerCount()).toBe(0);
		} finally {
			vi.useRealTimers();
		}
	});

	// Once Node has reaped the binary its pid can be a stranger's, so the deadline asks the table nothing and stops none.
	it.each([
		["exited", ""],
		["ended by a signal", "kill -KILL $$\n"],
	])(
		"names no release and stops nothing for a binary that %s but left a child holding its output",
		async (_, end) => {
			const name = _.split(" ")[0];
			const script = join(root, "bin", `deadline-${name}`);
			const pids = join(root, `${name}.pids`);
			writeFileSync(
				script,
				`#!/bin/sh\necho "runsc version release-20261207.4"\nsleep 10 &\necho $! > '${pids}'\n${end}`,
			);
			chmodSync(script, 0o755);
			const asked: string[] = [];
			const processes = {
				list: () => {
					asked.push("list");
					return new ProcessTable().list();
				},
				kill: () => {
					asked.push("kill");
				},
			};
			let records: Recorded[] = [];
			try {
				const finding = RunscRuntime.find(info({ path: script }), { timeout: 500, processes });
				records = await recordWritten(pids, ["sleep"]);
				expect(records).toHaveLength(1);
				expect(await finding).toEqual(expect.objectContaining({ cause: "runsc-no-release" }));
				expect(asked).toEqual([]);
			} finally {
				await stopRecorded(records);
			}
		},
		30_000,
	);

	// Node copies the parent's NODE_V8_COVERAGE into every child it starts, an explicit environment included.
	it.each([
		["unset", undefined, "release-none"],
		["set", "/melian-coverage", "release-/melian-coverage"],
	])("passes the child NODE_V8_COVERAGE only as the parent holds it, here %s", async (_, value, release) => {
		const script = join(root, "bin", "coverage");
		writeFileSync(script, `#!/bin/sh\necho "runsc version release-\${NODE_V8_COVERAGE:-none}"\n`);
		chmodSync(script, 0o755);
		const before = process.env.NODE_V8_COVERAGE;
		if (value === undefined) delete process.env.NODE_V8_COVERAGE;
		else process.env.NODE_V8_COVERAGE = value;
		try {
			expect(await RunscRuntime.find(info({ path: script }))).toEqual(expect.objectContaining({ release }));
		} finally {
			if (before === undefined) delete process.env.NODE_V8_COVERAGE;
			else process.env.NODE_V8_COVERAGE = before;
		}
	});

	it("never looks a bare name up on PATH", async () => {
		const path = process.env.PATH;
		process.env.PATH = `${join(root, "bin")}:${path ?? ""}`;
		try {
			expect(await RunscRuntime.find(info({ path: "runsc" }))).toEqual(
				expect.objectContaining({ cause: "runsc-relative-path" }),
			);
		} finally {
			process.env.PATH = path;
		}
	});

	it("reads a binary that prints a release and exits non-zero as no release", async () => {
		const path = join(root, "bin", "failing");
		expect(await RunscRuntime.find(info({ path }))).toEqual(expect.objectContaining({ cause: "runsc-no-release" }));
	});

	it("reads an absolute path that names nothing as no release", async () => {
		const path = join(root, "absent");
		expect(await RunscRuntime.find(info({ path }))).toEqual(expect.objectContaining({ cause: "runsc-no-release" }));
	});

	it("reads a path holding a NUL as no release, rather than throwing", async () => {
		const path = `${root}/bin/runsc\u0000x`;
		expect(await RunscRuntime.find(info({ path }))).toEqual(expect.objectContaining({ cause: "runsc-no-release" }));
	});
});
