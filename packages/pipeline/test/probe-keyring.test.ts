import { execFileSync, spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { unmet } from "../../../test-needs.ts";
import { keylessBubblewrap, Probe, RuntimeSandbox } from "../src/probe.ts";
import { hostSeam, SandboxAdapter, type SandboxProcess } from "../src/sandbox-workspace.ts";
import { Workspace } from "../src/workspace.ts";

// A kernel keyring is no file, so no denial by path reaches it, and a child inherits its parent's. Each case stores a
// fake key in a session keyring of its own and starts a real sandbox under it, as a Melian that holds a key would.

const canary = `canary-${randomBytes(8).toString("hex")}`;
const root = realpathSync(mkdtempSync(join(tmpdir(), "melian-keyring-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));

// By x86_64's and aarch64's own numbers, since perl calls by number.
const [keyctl, addKey, requestKey] = process.arch === "arm64" ? [219, 217, 218] : [250, 248, 249];
const session = -3;
// perl hands the kernel a variable's own bytes, and refuses a constant, so each text has a name.
const texts = `my ($type, $name, $other, $text) = ("user", "melian-fake", "another", " " x 64);`;
const holding = (argv: readonly string[]) => [
	"perl",
	"-e",
	`${texts} my $key = shift; syscall(${keyctl}, 1, 0) >= 0 or die "join: $!"; syscall(${addKey}, $type, $name, $key, length $key, ${session}) >= 0 or die "add: $!"; exec @ARGV or die "exec: $!"`,
	canary,
	...argv,
];
const reading = `perl -e '${texts}
my $id = syscall(${keyctl}, 10, ${session}, $type, $name, 0);
print $id < 0 ? "search: $!\n" : syscall(${keyctl}, 11, $id, $text, 64) < 0 ? "read: $!\n" : "read $text\n";
print syscall(${requestKey}, $type, $name, 0, 0) < 0 ? "request: $!\n" : "request: found\n";
print syscall(${addKey}, $type, $other, $text, 1, ${session}) < 0 ? "add: $!\n" : "add: made\n"'`;
const refused = ["search", "request", "add"].map((call) => `${call}: Function not implemented\n`).join("");

const availability = await Probe.availability();
const required = process.env.MELIAN_PROBE_SANDBOX === "1";
if (process.platform === "linux" && !availability.available && !required)
	process.stderr.write(`skipped: no probe can run here: ${availability.reason}\n`);

describe.runIf(process.platform === "linux")(
	"the keyring of the process that starts a sandbox",
	{ timeout: 60_000, tags: ["needs-sandbox"], meta: unmet("needs-sandbox", !availability.available && !required) },
	() => {
		it("is read by a child with no sandbox, so the cases below can fail", () => {
			const [command, ...args] = holding(["/bin/sh", "-c", reading]);
			expect(spawnSync(command!, args, { encoding: "utf8" }).stdout).toContain(`read ${canary}`);
		});

		it("is out of a probe's reach", async () => {
			const sandbox = new RuntimeSandbox();
			await sandbox.open();
			try {
				const policy = { deny: [], denyGlobs: [], read: [root], write: [root], denyWrite: [] };
				const [command, ...args] = holding(await sandbox.wrap(reading, policy));
				const run = spawnSync(command!, args, { encoding: "utf8" });
				expect([run.stdout, run.status], run.stderr).toEqual([refused, 0]);
			} finally {
				sandbox.cleanup();
				await sandbox.close();
			}
		});

		it("is out of a workspace command's reach", async (context) => {
			if (process.getuid?.() === 0) {
				const reason = "as root no workspace opens under sandbox-runtime, by ruling";
				process.stderr.write(`skipped: ${reason}\n`);
				context.skip(reason);
			}
			const home = join(root, "home");
			mkdirSync(home);
			const host = { home, env: { PATH: process.env.PATH, LANG: "C.UTF-8" }, execPath: process.execPath };
			const adapter = SandboxAdapter.find([], {
				[hostSeam]: { host },
				listed: [],
				spawn: (argv, env) => {
					const [command, ...args] = holding(argv);
					return spawn(command!, args, { env, stdio: ["ignore", "pipe", "pipe", "pipe"] }) as SandboxProcess;
				},
			});
			const recipe = { image: `example.invalid/none@sha256:${"0".repeat(64)}`, prepare: [] };
			const writer = { trusted: true, by: "reviewer" } as const;
			const workspace = await Workspace.open({ recipe, adapter, writer, trustWriters: true });
			try {
				expect(await workspace.run(reading, { timeout: 30_000 })).toMatchObject({ exitCode: 0, output: refused });
			} finally {
				await workspace.close();
			}
		});

		const mounts = ["--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--unshare-user"];

		// sandbox-runtime hands bubblewrap a mount list too long for a command line in a file it opens as descriptor 9.
		it("is out of reach where sandbox-runtime hands the mounts over in a file", () => {
			const file = join(root, "mounts");
			writeFileSync(file, mounts.map((word) => `${word}\0`).join(""));
			const opening = ["/bin/sh", "-c", 'exec 9<"$1" && shift && exec "$@"', "srt-args", file];
			const launch = [...opening, keylessBubblewrap, "--args", "9", "--", "/bin/sh", "-c", reading];
			const [command, ...args] = holding(launch);
			const run = spawnSync(command!, args, { encoding: "utf8" });
			expect([run.stdout, run.status], run.stderr).toEqual([refused, 0]);
		});

		it("is guarded by a filter with no sandbox behind it where the filter does not load", () => {
			const broken = join(root, "broken");
			const script = readFileSync(keylessBubblewrap, "utf8");
			const args = [...mounts, "--", "echo", "ran"];
			expect(spawnSync(keylessBubblewrap, args, { encoding: "utf8" }).stdout).toBe("ran\n");
			for (const filter of ["", String.raw`\x20\x00`, String.raw`\xff\xff\x00\x00\x00\x00\x00\x00`]) {
				writeFileSync(broken, script.replace(/^filter=\([^)]*\)$/m, `filter=('${filter}')`), { mode: 0o755 });
				const run = spawnSync(broken, args, { encoding: "utf8" });
				expect([run.stdout, run.status], filter).toEqual(["", 1]);
			}
		});
	},
);

// sandbox-runtime starts the script on the host, with all that Melian's own environment holds, to ask its version. Only
// Linux runs the script, and the bash of a Mac is too old for it.
it.runIf(process.platform === "linux")(
	"runs nothing that its starter's environment names before it starts bubblewrap",
	() => {
		const startup = join(root, "startup");
		const ran = join(root, "ran");
		writeFileSync(startup, `echo startup >> '${ran}'\n`);
		const env = { PATH: root, BASH_ENV: startup, "BASH_FUNC_printf%%": `() { echo function >> '${ran}'; }` };
		writeFileSync(join(root, "bwrap"), "#!/bin/sh\necho started\n", { mode: 0o755 });
		expect(spawnSync(keylessBubblewrap, ["--version"], { encoding: "utf8", env }).stdout).toBe("started\n");
		expect(existsSync(ran)).toBe(false);
	},
);

// The filter as the kernel reads it: each instruction is a 16-bit code, two 8-bit jumps and a 32-bit value.
describe("the filter bubblewrap is given", () => {
	const script = readFileSync(keylessBubblewrap, "utf8").replace(/^exec [\s\S]*$/m, `printf '%b' "\${filter[@]}"`);
	const filter = execFileSync("/bin/bash", ["-c", script]);

	// What the kernel does with a call: its number and the architecture it was made for are all the filter reads.
	const answer = (architecture: number, call: number): number => {
		const data: Record<number, number> = { 0: call, 4: architecture };
		let value = 0;
		for (let at = 0; at < filter.length / 8; at += 1) {
			const code = filter.readUInt16LE(at * 8);
			const k = filter.readUInt32LE(at * 8 + 4);
			const jump = (taken: boolean) => {
				at += filter.readUInt8(at * 8 + (taken ? 2 : 3));
			};
			if (code === 0x06) return k;
			if (code === 0x20) value = data[k]!;
			else if (code === 0x54) value = (value & k) >>> 0;
			else if (code === 0x15) jump(value === k);
			else if (code === 0x25) jump(value > k);
			else if (code === 0x35) jump(value >= k);
			else throw new Error(`no instruction ${code.toString(16)}`);
		}
		throw new Error("the filter ended with no answer");
	};
	const allow = 0x7fff0000;
	const missing = 0x00050026;

	// The numbers of add_key, request_key and keyctl, in the kernel's tables for each architecture a 64-bit host runs.
	it.each([
		["x86_64", 0xc000003e, 248],
		["x32, which an x86_64 kernel may also take", 0xc000003e, 0x40000000 + 248],
		["i386", 0x40000003, 286],
		["aarch64", 0xc00000b7, 217],
		["arm", 0x40000028, 309],
	])(
		"refuses the three calls on keys as a kernel without them does, and no other, for %s",
		(_, architecture, first) => {
			expect([0, 1, 2].map((each) => answer(architecture, first + each))).toEqual([missing, missing, missing]);
			expect([first - 1, first + 3, 0, 1, 1000].map((call) => answer(architecture, call))).toEqual(
				Array(5).fill(allow),
			);
		},
	);

	it("ends a process that calls as an architecture it does not know", () => {
		expect(answer(0xc00000f3, 219)).toBe(0x80000000);
	});
});

// An installed package runs the script from where npm put it, and npm packs only what `files` names.
it("packs the script that starts bubblewrap, still executable", {
	timeout: 60_000,
	tags: ["needs-host-programs"],
}, () => {
	const pack = ["pack", "--dry-run", "--json", "--ignore-scripts"];
	const listing = execFileSync("npm", pack, { cwd: fileURLToPath(new URL("..", import.meta.url)), encoding: "utf8" });
	const [packed] = Object.values(JSON.parse(listing)) as { files: { path: string; mode: number }[] }[];
	expect(packed!.files.filter(({ path }) => path.startsWith("bin/"))).toEqual([
		{ path: "bin/bwrap-without-keyrings", mode: 0o755, size: statSync(keylessBubblewrap).size },
	]);
});
