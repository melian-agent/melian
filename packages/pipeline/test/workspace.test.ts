import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	statfsSync,
	statSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { keyCoverage } from "@melian-agent/core/testing";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { gitIn, isolatedGitEnv, rejection } from "../../core/test/fixtures/repo.ts";
import { builtBy } from "../src/built-by.ts";
import { createFakeModels } from "../src/testing.ts";
import {
	type AdapterCommand,
	type AdapterExit,
	type AdapterRequest,
	type NetworkReach,
	type PrepareScope,
	prepareRequest,
	Workspace,
	type WorkspaceAdapter,
	WorkspaceError,
	type WorkspaceOptions,
	type WorkspaceRecipe,
	type WorkspaceRunLimits,
	workspaceLimits,
} from "../src/workspace.ts";
import { toolText, WorkspaceTree } from "../src/workspace-files.ts";
import type { LeftCommand } from "../src/workspace-sweep.ts";
import { ownedName } from "../src/workspace-sweep.ts";

// The port with a fake adapter: each command is a function the test writes, run against the copy's real path on the
// host. The fake records every request and every end, so a test can see that each bound ends the command.

const image = `example.invalid/image@sha256:${"a".repeat(64)}`;

type Script = (request: AdapterRequest, output: (chunk: Buffer) => void, ended: Promise<void>) => Promise<AdapterExit>;

class FakeAdapter implements WorkspaceAdapter {
	readonly kind: string;
	reach: NetworkReach = "internet";
	outlives = true;
	left?: () => Promise<readonly LeftCommand[]>;
	readonly requests: AdapterRequest[] = [];
	// Each call to the adapter and its prepare scopes, in order: unavailable, prepare, start <command>, close.
	readonly events: string[] = [];
	// What a scope's close throws, when set.
	closeFails: string | undefined;
	ends = 0;
	reason: string | undefined;
	// Why no prepare command can run, as an adapter with no network for one says.
	unprepared: string | undefined;
	keeps = true;
	endFails = false;
	script: Script = async () => ({ exitCode: 0, signal: null });

	constructor(kind = "fake 1") {
		this.kind = kind;
	}

	async unavailable(recipe: WorkspaceRecipe): Promise<string | undefined> {
		this.events.push("unavailable");
		return this.reason ?? (recipe.prepare.length > 0 ? this.unprepared : undefined);
	}

	async prepare(): Promise<PrepareScope> {
		this.events.push("prepare");
		return {
			start: (request, output) => this.start(request, output),
			close: async () => {
				this.events.push("close");
				if (this.closeFails !== undefined) throw new Error(this.closeFails);
			},
		};
	}

	start(request: AdapterRequest, output: (chunk: Buffer) => void): AdapterCommand {
		this.events.push(`start ${request.command}`);
		this.requests.push(request);
		let end!: () => void;
		const ended = new Promise<void>((resolve) => {
			end = resolve;
		});
		const exit = this.script(request, output, ended);
		return {
			wait: () => exit,
			end: async () => {
				this.ends += 1;
				end();
				if (this.endFails) throw new Error("the machine did not stop");
			},
		};
	}
}

// A command that runs until it is ended, then exits as a killed one does.
const untilEnded: Script = async (_, __, ended) => {
	await ended;
	return { exitCode: 137, signal: null };
};

let scratch: string;
let checkout: string;
let commit: string;
let adapter: FakeAdapter;
const opened: Workspace[] = [];

// Other test files make and remove `melian-workspace-` entries in the shared temporary directory while tests here
// compare its entries, so this file, and the code it runs, take their scratch from a temporary directory of their own.
let sharedTmpdir: string | undefined;
let ownTmpdir: string;

beforeAll(() => {
	// These tests ask no model. Making a fake one has a probe's linked install read as identified, so a kept result counts.
	createFakeModels();
	sharedTmpdir = process.env.TMPDIR;
	ownTmpdir = realpathSync(mkdtempSync(join(tmpdir(), "melian-test-tmpdir-")));
	process.env.TMPDIR = ownTmpdir;
});

afterAll(() => {
	if (sharedTmpdir === undefined) delete process.env.TMPDIR;
	else process.env.TMPDIR = sharedTmpdir;
	rmSync(ownTmpdir, { recursive: true, force: true });
});

beforeEach(() => {
	scratch = realpathSync(mkdtempSync(join(tmpdir(), "melian-workspace-test-")));
	checkout = join(scratch, "checkout");
	mkdirSync(join(checkout, "src"), { recursive: true });
	gitIn(checkout, "init", "--quiet");
	writeFileSync(join(checkout, "src/add.js"), "export const add = (a, b) => a + b;\n");
	writeFileSync(join(checkout, "package.json"), '{"scripts":{"test":"node test.js"}}\n');
	gitIn(checkout, "add", "--all");
	gitIn(checkout, "commit", "--quiet", "-m", "head");
	commit = gitIn(checkout, "rev-parse", "HEAD");
	adapter = new FakeAdapter();
});

afterEach(async () => {
	for (const workspace of opened.splice(0)) {
		// A workspace whose ending failed removes nothing, by design; the fake's command is long gone, so the test may.
		const cleanup = await workspace.close();
		if (!cleanup.removed) rmSync(cleanup.leftover, { recursive: true, force: true });
	}
	rmSync(scratch, { recursive: true, force: true });
});

async function open(overrides: Partial<WorkspaceOptions> = {}): Promise<Workspace> {
	const workspace = await Workspace.open({
		head: { checkout, commit },
		recipe: { image, prepare: [] },
		adapter,
		writer: { trusted: true, by: "reviewer" },
		trustWriters: true,
		freeSpace: async () => 1024 ** 4,
		interval: 5,
		...overrides,
	});
	opened.push(workspace);
	return workspace;
}

function scratchEntries(): string[] {
	return readdirSync(tmpdir()).filter((name) => name.startsWith("melian-workspace-") && !scratch.endsWith(name));
}

describe("open", { timeout: 60_000 }, () => {
	it("holds the head's tracked tree in a copy, and hands the adapter only that copy, with no network", async () => {
		writeFileSync(join(checkout, "untracked.txt"), "x");
		const workspace = await open();
		expect(readFileSync(join(workspace.path, "src/add.js"), "utf8")).toContain("a + b");
		expect(existsSync(join(workspace.path, "untracked.txt"))).toBe(false);
		await workspace.run("npm test");
		expect(adapter.requests).toEqual([{ directory: workspace.path, command: "npm test", image, reach: "none" }]);
	});

	it("opens empty without a head", async () => {
		const workspace = await open({ head: undefined });
		expect(readdirSync(workspace.path)).toEqual([]);
	});

	// A tree can name one blob, or one empty folder, many times over, so a small repository can hold a head no disk does.
	describe("a head's size, from git, before anything of it is written", () => {
		const block = 4096;
		const free = (bytes: number) => ({ freeSpace: async () => bytes });
		// The checkout's head: its root, package.json, src and src/add.js, each one block.
		const blocks = 4 * block;

		it("opens at the workspace's size, and refuses one block past it", async () => {
			const workspace = await open({ size: blocks });
			expect(existsSync(join(workspace.path, "src/add.js"))).toBe(true);
			const before = scratchEntries();
			expect(await rejection(open({ size: blocks - 1 }), WorkspaceError)).toMatchObject({
				code: "refused",
				message: `a copy would take more than the ${blocks - 1} bytes a workspace may hold`,
			});
			expect(scratchEntries()).toEqual(before);
		});

		it("counts a file by the blocks it fills", async () => {
			writeFileSync(join(checkout, "package.json"), "x".repeat(block + 1));
			gitIn(checkout, "commit", "--quiet", "--all", "-m", "two blocks");
			const head = { checkout, commit: gitIn(checkout, "rev-parse", "HEAD") };
			await open({ head, size: blocks + block });
			await rejection(open({ head, size: blocks + block - 1 }), WorkspaceError);
		});

		it("counts an empty file as a block, and an empty head as its root alone", async () => {
			writeFileSync(join(checkout, "empty"), "");
			gitIn(checkout, "add", "empty");
			gitIn(checkout, "commit", "--quiet", "-m", "an empty file");
			const head = { checkout, commit: gitIn(checkout, "rev-parse", "HEAD") };
			await open({ head, size: blocks + block });
			await rejection(open({ head, size: blocks + block - 1 }), WorkspaceError);
			const none = gitIn(
				checkout,
				"commit-tree",
				gitIn(checkout, "hash-object", "-t", "tree", "-w", "/dev/null"),
				"-m",
				"none",
			);
			await open({ head: { checkout, commit: none }, size: block });
		});

		it("refuses a head of a trillion empty folders without listing them all", { timeout: 20_000 }, async () => {
			const mktree = (input: string) =>
				execFileSync("git", ["mktree"], { cwd: checkout, env: { ...process.env, ...isolatedGitEnv }, input })
					.toString()
					.trim();
			let tree = mktree("");
			for (let depth = 0; depth < 12; depth += 1)
				tree = mktree(Array.from({ length: 10 }, (_, i) => `040000 tree ${tree}\td${i}\n`).join(""));
			const bomb = gitIn(checkout, "commit-tree", tree, "-m", "bomb");
			expect(
				await rejection(open({ head: { checkout, commit: bomb }, size: 1024 ** 2 }), WorkspaceError),
			).toMatchObject({
				code: "refused",
			});
		});

		it("says a commit git does not hold could not be written, not that it is too large", async () => {
			const head = { checkout, commit: "b".repeat(40) };
			expect(await rejection(open({ head }), WorkspaceError)).toMatchObject({
				code: "invalid",
				message: `the head ${head.commit} could not be written from ${checkout}`,
			});
		});

		it("writes a head and its copy only where each leaves the floor free", async () => {
			await open(free(workspaceLimits.floor + blocks));
			const before = scratchEntries();
			const written: string[][] = [];
			const freeSpace = async (path: string) => {
				written.push(readdirSync(join(path, "tree")));
				return workspaceLimits.floor + blocks - 1;
			};
			expect(await rejection(open({ freeSpace }), WorkspaceError)).toMatchObject({
				code: "refused",
				message: `the disk has no room for ${blocks} bytes beside the ${workspaceLimits.floor} it keeps free`,
			});
			expect(written).toEqual([[]]);
			expect(scratchEntries()).toEqual(before);
		});

		it.each([
			["with a head", {}, 1],
			["with no head", { head: undefined }, 0],
		])("makes no first copy where it would not leave the floor free, %s", async (_, options, answered) => {
			let asked = 0;
			const freeSpace = async () => {
				asked += 1;
				// One under the floor, since some filesystems give an empty folder no blocks.
				return asked <= answered ? 1024 ** 4 : workspaceLimits.floor - 1;
			};
			expect(await rejection(open({ ...options, freeSpace }), WorkspaceError)).toMatchObject({ code: "refused" });
			expect(asked).toBe(answered + 1);
		});

		// Finding 299828119f0ca742: a result kept under a larger size opened a workspace past a smaller one.
		it("refuses a kept prepare result larger than the workspace's size", async () => {
			const keep = join(scratch, "keep");
			const recipe = { image, prepare: ["npm ci"] };
			adapter.script = async (request) => {
				writeFileSync(join(request.directory, "fill"), Buffer.alloc(2 * 1024 * 1024, 1));
				return { exitCode: 0, signal: null };
			};
			await open({ recipe, keep });
			expect(await rejection(open({ recipe, keep, size: 1024 ** 2 }), WorkspaceError)).toMatchObject({
				code: "refused",
				message: `a copy would take more than the ${1024 ** 2} bytes a workspace may hold`,
			});
		});

		it("asks the disk that keeps a prepare result before it writes one there", async () => {
			const keep = join(scratch, "keep");
			const asked: string[] = [];
			const freeSpace = async (path: string) => {
				asked.push(path);
				return path === keep ? workspaceLimits.floor : 1024 ** 4;
			};
			expect(
				await rejection(open({ recipe: { image, prepare: ["npm ci"] }, keep, freeSpace }), WorkspaceError),
			).toMatchObject({ code: "refused", message: expect.stringContaining("the disk has no room for") });
			expect(asked.at(-1)).toBe(keep);
			expect(readdirSync(keep)).toEqual([]);
		});

		it("makes no copy for prepare where it would not leave the floor free", async () => {
			let asked = 0;
			const freeSpace = async () => {
				asked += 1;
				return asked === 1 ? 1024 ** 4 : workspaceLimits.floor;
			};
			await rejection(open({ recipe: { image, prepare: ["npm ci"] }, freeSpace }), WorkspaceError);
			expect(adapter.events).toEqual(["unavailable"]);
		});

		it("holds each command to the workspace's size, unless it names its own", async () => {
			adapter.script = async (request) => {
				writeFileSync(join(request.directory, "fill"), Buffer.alloc(2 * 1024 * 1024, 1));
				return { exitCode: 0, signal: null };
			};
			const workspace = await open({ size: 1024 ** 2, interval: 60_000 });
			expect(await workspace.run("dd")).toMatchObject({ bound: "size" });
			expect(await workspace.run("dd", { size: 1024 ** 3 })).toMatchObject({ bound: null });
			adapter.events.length = 0;
			await rejection(
				open({ size: 1024 ** 2, recipe: { image, prepare: ["npm ci"] }, interval: 60_000 }),
				WorkspaceError,
			);
			await rejection(open({ size: workspaceLimits.size.max + 1 }), WorkspaceError);
		});

		it("makes no fresh copy where it would not leave the floor free, and says so", async () => {
			let left = 1024 ** 4;
			const workspace = await open({ freeSpace: async () => left });
			left = workspaceLimits.floor;
			expect(await rejection(workspace.reset(), WorkspaceError)).toMatchObject({ code: "refused" });
			left = 1024 ** 4;
			await workspace.reset();
			expect(readdirSync(workspace.path)).toContain("package.json");
		});
	});

	// The folder's name says whether a later open must ask what still runs before it removes it.
	it.each([
		[true, "melian-workspace-"],
		[false, "melian-sandbox-"],
	])("names its folder for whether a command can outlive Melian: %s", async (outlives, prefix) => {
		adapter.outlives = outlives;
		const workspace = await open();
		expect(basename(dirname(workspace.path)).startsWith(prefix)).toBe(true);
	});

	it("clears what a dead run left before it asks the adapter anything", async () => {
		adapter.left = async () => {
			adapter.events.push("left");
			return [];
		};
		await open();
		expect(adapter.events).toEqual(["left", "unavailable"]);
	});

	it("fails closed where the adapter cannot run, with its reason, and leaves no scratch", async () => {
		adapter.reason = "the tool is not installed";
		const before = scratchEntries();
		const error = await rejection(open(), WorkspaceError);
		expect(error).toMatchObject({ code: "unavailable", message: "the tool is not installed" });
		expect(adapter.requests).toEqual([]);
		expect(scratchEntries()).toEqual(before);
	});

	it("refuses a head the host has not allowed, and a writer's head when writers are not trusted", async () => {
		const refused = await rejection(open({ writer: { trusted: false, detail: "a fork's head" } }), WorkspaceError);
		expect(refused).toMatchObject({ code: "headNotAllowed", message: expect.stringContaining("a fork's head") });
		const writer = await rejection(
			open({ writer: { trusted: true, by: "writer" }, trustWriters: false }),
			WorkspaceError,
		);
		expect(writer.code).toBe("headNotAllowed");
		expect(adapter.events).toEqual([]);
		await open({ writer: { trusted: true, by: "writer" }, trustWriters: true });
		await open({ writer: { trusted: true, by: "reviewer" }, trustWriters: false });
	});

	it.each<[string, WorkspaceRecipe]>([
		["an image named by tag", { image: "node:26", prepare: [] }],
		["a prepare command over two lines", { image, prepare: ["npm ci\nrm -rf /"] }],
		["nine prepare commands", { image, prepare: Array.from({ length: 9 }, () => "true") }],
		["a prepare command of 1001 characters", { image, prepare: ["x".repeat(1001)] }],
	])("refuses a recipe with %s", async (_, recipe) => {
		expect((await rejection(open({ recipe }), WorkspaceError)).code).toBe("invalid");
	});

	it("takes eight prepare commands of 1000 characters", async () => {
		await open({ recipe: { image, prepare: Array.from({ length: 8 }, () => "x".repeat(1000)) } });
		expect(adapter.requests).toHaveLength(8);
	});
});

describe("run", () => {
	it("records the command, its exit and its output, and ends it once it has ended", async () => {
		adapter.script = async (_, output) => {
			output(Buffer.from("ok\n"));
			return { exitCode: 3, signal: null };
		};
		const workspace = await open();
		expect(await workspace.run("npm test")).toStrictEqual({
			command: "npm test",
			exitCode: 3,
			signal: null,
			output: "ok\n",
			truncated: false,
			bound: null,
			clean: true,
			written: [],
		});
		expect(adapter.ends).toBe(1);
	});

	// E1: a process a command left behind keeps writing after it returns, unless the command's machine is ended.
	it("ends every command when it ends, so nothing it left runs into the next", async () => {
		const workspace = await open();
		await workspace.run("setsid loop &");
		await workspace.run("npm test");
		expect(adapter.ends).toBe(2);
	});

	// J1: a memory limit made the machine thrash for minutes; only the wall clock ends it.
	it("ends a command at its time limit", async () => {
		adapter.script = untilEnded;
		const workspace = await open();
		const run = await workspace.run("node hog.js", { timeout: 50 });
		expect(run).toMatchObject({ bound: "time", exitCode: 137 });
		expect(adapter.ends).toBeGreaterThanOrEqual(1);
	});

	// J4: the host stopped reading at the output cap, and the command kept running.
	it("ends a command at its output limit, keeping exactly the limit, with no stray failure", async () => {
		adapter.script = async (_, output, ended) => {
			output(Buffer.from("12345"));
			output(Buffer.from("6789"));
			await ended;
			return { exitCode: 137, signal: null };
		};
		const stray: unknown[] = [];
		const listener = (reason: unknown) => stray.push(reason);
		process.on("unhandledRejection", listener);
		try {
			const workspace = await open();
			const run = await workspace.run("yes", { output: 8 });
			await new Promise((resolve) => setTimeout(resolve, 20));
			expect(run).toMatchObject({ bound: "output", output: "12345678", truncated: true });
			expect(stray).toEqual([]);
		} finally {
			process.off("unhandledRejection", listener);
		}
	});

	it("keeps output that fills the limit exactly, uncut", async () => {
		adapter.script = async (_, output) => {
			output(Buffer.from("12345678"));
			return { exitCode: 0, signal: null };
		};
		const workspace = await open();
		expect(await workspace.run("echo", { output: 8 })).toMatchObject({
			bound: null,
			output: "12345678",
			truncated: false,
		});
	});

	// D6 and J5: a command writes into the mount until the host's disk is full.
	it("ends a command whose workspace passes its size limit", async () => {
		adapter.script = async (request, _, ended) => {
			writeFileSync(join(request.directory, "fill"), Buffer.alloc(2 * 1024 * 1024, 1));
			await ended;
			return { exitCode: 137, signal: null };
		};
		const workspace = await open();
		expect(await workspace.run("dd", { size: 1024 * 1024 })).toMatchObject({ bound: "size" });
	});

	// Finding b6b36b78360eb1c0: a command fills its copy and exits before the first reading.
	it("reads size and free space once a short command has exited, before deciding its result", async () => {
		adapter.script = async (request) => {
			writeFileSync(join(request.directory, "fill"), Buffer.alloc(2 * 1024 * 1024, 1));
			return { exitCode: 0, signal: null };
		};
		const workspace = await open({ interval: 60_000 });
		expect(await workspace.run("dd", { size: 1024 * 1024 })).toMatchObject({ bound: "size", exitCode: 0 });
		adapter.script = async () => ({ exitCode: 0, signal: null });
		await workspace.reset();
		let free = 1024 ** 4;
		const spare = await open({ interval: 60_000, freeSpace: async () => free });
		free = workspaceLimits.floor - 1;
		expect(await spare.run("true")).toMatchObject({ bound: "space" });
	});

	// Finding 1be3a161387a3000: the final reading ran before the machine was ended, so a slow one delayed the ending.
	it("ends the machine before its final reading", async () => {
		const order: string[] = [];
		adapter.script = async (_, __, ended) => {
			void ended.then(() => order.push("end"));
			return { exitCode: 0, signal: null };
		};
		const workspace = await open({
			interval: 60_000,
			freeSpace: async () => {
				order.push("reading");
				return 1024 ** 4;
			},
		});
		order.length = 0;
		await workspace.run("true");
		expect(order).toEqual(["end", "reading"]);
	});

	it("reads nothing of the copy after an ending that failed", async () => {
		adapter.endFails = true;
		let readings = 0;
		const workspace = await open({
			interval: 60_000,
			freeSpace: async () => {
				readings += 1;
				return 1024 ** 4;
			},
		});
		readings = 0;
		expect(await workspace.run("true")).toMatchObject({ error: "the machine did not stop", bound: null });
		expect(readings).toBe(0);
	});

	it("lets a workspace below its size limit run on", async () => {
		adapter.script = async (request) => {
			writeFileSync(join(request.directory, "small"), Buffer.alloc(1024, 1));
			await new Promise((resolve) => setTimeout(resolve, 40));
			return { exitCode: 0, signal: null };
		};
		const workspace = await open();
		expect(await workspace.run("dd", { size: 1024 * 1024 })).toMatchObject({ bound: null, exitCode: 0 });
	});

	// I3: a command fills the machine's own disk, which the workspace's size does not see, until the host's runs out.
	it("ends a command once the host's free space falls below the floor, and not at the floor", async () => {
		adapter.script = untilEnded;
		let free = 1024 ** 4;
		const workspace = await open({ freeSpace: async () => free });
		free = workspaceLimits.floor;
		const running = workspace.run("dd", { timeout: 2_000 });
		await new Promise((resolve) => setTimeout(resolve, 40));
		expect(adapter.ends).toBe(0);
		free = workspaceLimits.floor - 1;
		expect(await running).toMatchObject({ bound: "space" });
	});

	it("ends a command whose workspace's size cannot be read", async () => {
		adapter.script = async (request, _, ended) => {
			mkdirSync(join(request.directory, "locked"));
			execFileSync("/bin/chmod", ["000", join(request.directory, "locked")]);
			await ended;
			return { exitCode: 137, signal: null };
		};
		if (process.getuid?.() === 0) {
			process.stderr.write("skipped: root reads a mode-000 directory\n");
			return;
		}
		const workspace = await open();
		expect(await workspace.run("chmod", { timeout: 5_000 })).toMatchObject({ bound: "size" });
	});

	it("names the first bound a command passed", async () => {
		adapter.script = async (_, output, ended) => {
			output(Buffer.alloc(16, 120));
			await new Promise((resolve) => setTimeout(resolve, 60));
			await ended;
			return { exitCode: 137, signal: null };
		};
		const workspace = await open();
		expect(await workspace.run("yes", { output: 8, timeout: 20 })).toMatchObject({ bound: "output" });
	});

	it("refuses a command that never started, ends it, and counts the copy as used", async () => {
		adapter.script = async () => {
			throw new WorkspaceError("unavailable", "the command never started: no such image");
		};
		const workspace = await open();
		expect(await rejection(workspace.run("true"), WorkspaceError)).toMatchObject({
			code: "unavailable",
			message: "the command never started: no such image",
		});
		expect(adapter.ends).toBe(1);
		expect(workspace.clean).toBe(false);
	});

	it("records a failed ending, and takes no more commands", async () => {
		adapter.endFails = true;
		const workspace = await open();
		expect(await workspace.run("true")).toMatchObject({ error: "the machine did not stop" });
		const error = await rejection(workspace.run("true"), WorkspaceError);
		expect(error).toMatchObject({ code: "unavailable", message: expect.stringContaining("did not stop") });
	});

	it("returns once a command that will not end cannot be ended, rather than waiting for it", async () => {
		adapter.endFails = true;
		adapter.script = () => new Promise<AdapterExit>(() => {});
		const workspace = await open();
		expect(await workspace.run("sleep forever", { timeout: 20 })).toMatchObject({
			bound: "time",
			exitCode: null,
			error: "the machine did not stop",
		});
	});

	it.each([
		["timeout of 0", { timeout: 0 }],
		["timeout past its maximum", { timeout: workspaceLimits.timeout.max + 1 }],
		["output limit past its maximum", { output: workspaceLimits.output.max + 1 }],
		["fractional size", { size: 1.5 }],
	])("refuses a %s", async (_, limits) => {
		const workspace = await open();
		expect((await rejection(workspace.run("true", limits), WorkspaceError)).code).toBe("invalid");
		expect(adapter.requests).toEqual([]);
		expect(workspace.clean).toBe(true);
	});

	it("runs one command at a time, and writes, reads or resets nothing while one runs", async () => {
		let release!: () => void;
		adapter.script = () =>
			new Promise<AdapterExit>((resolve) => {
				release = () => resolve({ exitCode: 0, signal: null });
			});
		const workspace = await open();
		const running = workspace.run("sleep");
		await new Promise((resolve) => setTimeout(resolve, 10));
		for (const attempt of [
			() => workspace.run("true"),
			() => workspace.write([{ name: "a", bytes: Buffer.from("a") }]),
			() => workspace.reset(),
		])
			expect((await rejection(attempt(), WorkspaceError)).message).toBe("a workspace runs one command at a time");
		release();
		await running;
		const resetting = workspace.reset();
		expect((await rejection(workspace.run("true"), WorkspaceError)).code).toBe("invalid");
		await resetting;
		const writing = workspace.write([{ name: "a", bytes: Buffer.from("a") }]);
		expect((await rejection(workspace.run("true"), WorkspaceError)).code).toBe("invalid");
		await writing;
	});

	it("leaves no timer running once a command has returned", async () => {
		const timers = () => process.getActiveResourcesInfo().filter((kind) => kind === "Timeout").length;
		const workspace = await open();
		const before = timers();
		await workspace.run("true");
		expect(timers()).toBeLessThanOrEqual(before);
	});

	it("cuts output at its limit on a whole character", async () => {
		adapter.script = async (_, output, ended) => {
			output(Buffer.from("a\u00e9"));
			await ended;
			return { exitCode: 137, signal: null };
		};
		const workspace = await open();
		expect(await workspace.run("printf", { output: 2 })).toMatchObject({ output: "a", truncated: true });
	});

	it("takes one size reading at a time, though a reading outlasts the interval", async () => {
		let running = 0;
		let most = 0;
		let readings = 0;
		const spy = vi.spyOn(WorkspaceTree.prototype, "usage").mockImplementation(async () => {
			running += 1;
			readings += 1;
			most = Math.max(most, running);
			await new Promise((resolve) => setTimeout(resolve, 40));
			running -= 1;
			return 0;
		});
		try {
			adapter.script = async () => {
				await new Promise((resolve) => setTimeout(resolve, 200));
				return { exitCode: 0, signal: null };
			};
			const workspace = await open({ interval: 5 });
			await workspace.run("npm test");
			expect(readings).toBeGreaterThan(1);
			expect(most).toBe(1);
		} finally {
			spy.mockRestore();
		}
	});

	it("lets a copy that holds exactly its size limit run on", async () => {
		const workspace = await open();
		const size = await WorkspaceTree.at(workspace.path).usage();
		adapter.script = async () => {
			await new Promise((resolve) => setTimeout(resolve, 60));
			return { exitCode: 0, signal: null };
		};
		expect(await workspace.run("true", { size })).toMatchObject({ bound: null });
	});

	it("reads the host's free space as statfs gives it to an unprivileged user", async () => {
		const found = statfsSync(tmpdir());
		const expected = found.bavail * found.bsize;
		expect(Math.abs((await Workspace.freeSpace(tmpdir())) - expected)).toBeLessThan(expected / 100 + 1);
	});

	it("takes each limit at 1, and a command of its most bytes", async () => {
		const workspace = await open();
		await workspace.run("x".repeat(workspaceLimits.command), { timeout: 1_000, output: 1, size: 1 });
		await workspace.run("true", { timeout: 1 });
		expect(adapter.requests).toHaveLength(2);
	});

	it("reads size and free space as often as it is told", async () => {
		adapter.script = async (request, _, ended) => {
			writeFileSync(join(request.directory, "fill"), Buffer.alloc(2 * 1024 * 1024, 1));
			await ended;
			return { exitCode: 137, signal: null };
		};
		const workspace = await open({ interval: 5 });
		const begun = Date.now();
		expect(await workspace.run("dd", { size: 1024 * 1024 })).toMatchObject({ bound: "size" });
		expect(Date.now() - begun).toBeLessThan(500);
	});

	it("takes each limit at its maximum", async () => {
		const workspace = await open();
		const { timeout, output, size } = workspaceLimits;
		await workspace.run("true", { timeout: timeout.max, output: output.max, size: size.max });
		expect(adapter.requests).toHaveLength(1);
	});

	// Finding c0ff8a6a0bc2504c: the bound is in bytes, so a command of two-byte characters meets it at half the length.
	it("takes a command of two-byte characters at its byte bound, and refuses one character more", async () => {
		const workspace = await open();
		const command = "\u00e9".repeat(workspaceLimits.command / 2);
		expect((await workspace.run(command)).command).toBe(command);
		expect((await rejection(workspace.run(`${command}\u00e9`), WorkspaceError)).code).toBe("invalid");
	});

	it.each([[""], ["a\0b"], ["x".repeat(workspaceLimits.command + 1)]])("refuses the command %#", async (command) => {
		const workspace = await open();
		expect((await rejection(workspace.run(command), WorkspaceError)).code).toBe("invalid");
	});
});

describe("a command after prepare", () => {
	// Whatever a caller passes, run asks for no network, in the first copy and after a reset.
	it("always asks the adapter for no network", async () => {
		const workspace = await open({ recipe: { image, prepare: ["npm ci"] } });
		const smuggled = { reach: "internet-and-host", network: true } as WorkspaceRunLimits;
		await workspace.run("curl example.com", smuggled);
		await workspace.reset();
		await workspace.run("curl example.com", smuggled);
		expect(adapter.requests.map((request) => request.reach)).toEqual(["internet", "none", "none"]);
	});
});

describe("the clean-workspace fact", () => {
	it("holds for the first command in a fresh copy, and for no later one", async () => {
		const workspace = await open();
		expect((await workspace.run("npm test")).clean).toBe(true);
		expect((await workspace.run("npm test")).clean).toBe(false);
	});

	// G1: a command made an edit and set its time back to the pristine file's, so a check by timestamp reads clean.
	it("comes only from Melian's own actions, never from what the copy looks like", async () => {
		adapter.script = async (request) => {
			const file = join(request.directory, "src/add.js");
			const { atime, mtime } = statSync(file);
			writeFileSync(file, "export const add = (a, b) => a - b;\n");
			utimesSync(file, atime, mtime);
			return { exitCode: 0, signal: null };
		};
		const workspace = await open();
		await workspace.run("sed -i s/+/-/ src/add.js");
		adapter.script = async () => ({ exitCode: 0, signal: null });
		expect((await workspace.run("npm test")).clean).toBe(false);
	});

	it("holds again after a reset, in a fresh copy at a fresh path with the pristine tree", async () => {
		adapter.script = async (request) => {
			writeFileSync(join(request.directory, "src/add.js"), "broken\n");
			return { exitCode: 0, signal: null };
		};
		const workspace = await open();
		const first = workspace.path;
		await workspace.run("break it");
		await workspace.reset();
		expect(workspace.path).not.toBe(first);
		expect(existsSync(first)).toBe(false);
		expect(readFileSync(join(workspace.path, "src/add.js"), "utf8")).toContain("a + b");
		expect((await workspace.run("npm test")).clean).toBe(true);
	});

	// Rule 8: a name is data, though it holds a newline or starts with a dash.
	it("names the files Melian wrote, whole, and takes them only before any command", async () => {
		const workspace = await open();
		const names = ["fixtures/a\nb.json", "-rf"];
		await workspace.write(names.map((name) => ({ name, bytes: Buffer.from("{}") })));
		expect(readFileSync(join(workspace.path, "fixtures/a\nb.json"), "utf8")).toBe("{}");
		const run = await workspace.run("npm test");
		expect(run).toMatchObject({ clean: true, written: names });
		const error = await rejection(workspace.write([{ name: "late.json", bytes: Buffer.from("{}") }]), WorkspaceError);
		expect(error.code).toBe("refused");
		await workspace.reset();
		expect((await workspace.run("npm test")).written).toEqual([]);
	});

	it("names the files of every write before a run, in order", async () => {
		const workspace = await open();
		await workspace.write([{ name: "first.json", bytes: Buffer.from("{}") }]);
		await workspace.write([{ name: "second.json", bytes: Buffer.from("{}") }]);
		expect((await workspace.run("npm test")).written).toEqual(["first.json", "second.json"]);
	});

	// Finding e62868ce6a9eb157: a write that fails part-way may have written some files, so it names them all.
	it("names every file of a write that failed part-way", async () => {
		const workspace = await open();
		symlinkSync(tmpdir(), join(workspace.path, "out"));
		const files = [
			{ name: "first.json", bytes: Buffer.from("{}") },
			{ name: "out/second.json", bytes: Buffer.from("{}") },
		];
		expect((await rejection(workspace.write(files), WorkspaceError)).code).toBe("refused");
		expect(readFileSync(join(workspace.path, "first.json"), "utf8")).toBe("{}");
		expect((await workspace.run("true")).written).toEqual(["first.json", "out/second.json"]);
	});

	// Finding 4d2a54135ec83a9a: the byte bound is on all of a write's files together.
	it("takes files whose bytes together reach the bound, and refuses one byte more across them", async () => {
		const workspace = await open();
		const half = workspaceLimits.fileBytes / 2;
		const past = [
			{ name: "a", bytes: Buffer.alloc(half) },
			{ name: "b", bytes: Buffer.alloc(half + 1) },
		];
		expect((await rejection(workspace.write(past), WorkspaceError)).code).toBe("invalid");
		await workspace.write([
			{ name: "a", bytes: Buffer.alloc(half) },
			{ name: "b", bytes: Buffer.alloc(half) },
		]);
		expect((await workspace.run("true")).written).toEqual(["a", "b"]);
	});

	it("refuses a write past its file count or bytes", async () => {
		const workspace = await open();
		const many = Array.from({ length: workspaceLimits.files + 1 }, (_, i) => ({
			name: `f${i}`,
			bytes: Buffer.from(""),
		}));
		expect((await rejection(workspace.write(many), WorkspaceError)).code).toBe("invalid");
		const big = [{ name: "big", bytes: Buffer.alloc(workspaceLimits.fileBytes + 1) }];
		expect((await rejection(workspace.write(big), WorkspaceError)).code).toBe("invalid");
		await workspace.write([{ name: "exact", bytes: Buffer.alloc(workspaceLimits.fileBytes) }]);
		await workspace.reset();
		await workspace.write(many.slice(1));
		expect((await workspace.run("true")).written).toHaveLength(workspaceLimits.files);
	});
});

describe("read", () => {
	// Finding 31c2c5955094e064: a read checked the lock but never held it, so a command could start under it.
	it("holds the workspace while it reads, so no command, write or reset starts under it", async () => {
		const workspace = await open();
		await workspace.write([{ name: "big", bytes: Buffer.alloc(4 * 1024 * 1024, 1) }]);
		const reading = workspace.read("big", workspaceLimits.read);
		for (const attempt of [
			() => workspace.run("true"),
			() => workspace.write([{ name: "a", bytes: Buffer.from("a") }]),
			() => workspace.reset(),
			() => workspace.read("big", 1),
		])
			expect((await rejection(attempt(), WorkspaceError)).message).toBe("a workspace runs one command at a time");
		expect((await reading).bytes).toHaveLength(4 * 1024 * 1024);
		expect(adapter.requests).toEqual([]);
	});

	it("reads a whole file when no limit is given", async () => {
		const workspace = await open();
		await workspace.write([{ name: "big", bytes: Buffer.alloc(1024 * 1024, 1) }]);
		const { bytes, ...read } = await workspace.read("big");
		// Vitest compares a Buffer byte by byte, which takes seconds at 1 MiB, so the bytes are compared as one string.
		expect({ ...read, bytes: Buffer.from(bytes).toString("base64") }).toEqual({
			bytes: Buffer.alloc(1024 * 1024, 1).toString("base64"),
			truncated: false,
		});
	});

	it("reads a file a command left, within the read limit", async () => {
		adapter.script = async (request) => {
			writeFileSync(join(request.directory, "report.txt"), "passed\n");
			return { exitCode: 0, signal: null };
		};
		const workspace = await open();
		await workspace.run("npm test > report.txt");
		expect(await workspace.read("report.txt", 100)).toEqual({ bytes: Buffer.from("passed\n"), truncated: false });
		expect(await workspace.read("report.txt", 0)).toEqual({ bytes: Buffer.from(""), truncated: true });
		expect((await workspace.read("report.txt", workspaceLimits.read)).truncated).toBe(false);
		expect((await rejection(workspace.read("report.txt", -1), WorkspaceError)).code).toBe("invalid");
		expect((await rejection(workspace.read("report.txt", workspaceLimits.read + 1), WorkspaceError)).code).toBe(
			"invalid",
		);
	});
});

// One rule: after an ending Melian could not confirm, nothing touches the workspace, its removal included.
describe("an ending that could not be confirmed", () => {
	const neverStarted: Script = async () => {
		throw new WorkspaceError("unavailable", "the command never started: lost the client");
	};

	it("keeps the host's own error as the cause when the ending fails too", async () => {
		// A host's error can name a file a prepare command made.
		const failure = new Error("ENOSPC \u001b[2J");
		adapter.script = async () => {
			throw failure;
		};
		adapter.endFails = true;
		const workspace = await open();
		const failed = await rejection(workspace.run("true"), WorkspaceError);
		expect(failed).toMatchObject({ code: "unavailable", message: "ENOSPC \\u001b[2J, and the machine did not stop" });
		expect(failed.cause).toBe(failure);
		await workspace.close();
		rmSync(dirname(workspace.path), { recursive: true, force: true });
	});

	// R3 and Codex's first finding: the never-started path swallowed a failed end(), and the workspace ran on.
	it("leaves a workspace whose command never started taking nothing more, and close removes nothing", async () => {
		adapter.script = neverStarted;
		adapter.endFails = true;
		const workspace = await open();
		const copy = workspace.path;
		const failed = await rejection(workspace.run("true"), WorkspaceError);
		expect(failed.message).toBe("the command never started: lost the client, and the machine did not stop");
		expect(failed.cause).toBeInstanceOf(WorkspaceError);
		for (const attempt of [
			() => workspace.run("true"),
			() => workspace.write([{ name: "a", bytes: Buffer.from("a") }]),
			() => workspace.read("a", 1),
			() => workspace.reset(),
		])
			expect(await rejection(attempt(), WorkspaceError)).toMatchObject({
				code: "unavailable",
				message: expect.stringContaining("the machine did not stop"),
			});
		expect(await workspace.close()).toEqual({
			removed: false,
			leftover: dirname(copy),
			reason: expect.stringContaining("the machine did not stop"),
		});
		expect(existsSync(copy)).toBe(true);
		adapter.endFails = false;
		rmSync(dirname(copy), { recursive: true, force: true });
	});

	// Codex's second finding: close removed the scratch after an ending that failed.
	it("removes nothing at close after a command whose ending failed", async () => {
		adapter.endFails = true;
		const workspace = await open();
		const copy = workspace.path;
		expect(await workspace.run("true")).toMatchObject({ error: "the machine did not stop" });
		expect(await workspace.close()).toMatchObject({ removed: false, leftover: dirname(copy) });
		expect(existsSync(copy)).toBe(true);
		rmSync(dirname(copy), { recursive: true, force: true });
	});

	// R2: close during a run neither ended the command nor waited, and removed the copy under it.
	it("ends a running command at close, and removes the copy only once it has ended", async () => {
		let present: boolean | undefined;
		adapter.script = async (request, _, ended) => {
			await ended;
			present = existsSync(request.directory);
			return { exitCode: 137, signal: null };
		};
		const workspace = await open();
		const running = workspace.run("sleep");
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(await workspace.close()).toEqual({ removed: true });
		expect(present).toBe(true);
		expect(adapter.ends).toBeGreaterThanOrEqual(1);
		expect((await running).exitCode).toBe(137);
		expect(existsSync(workspace.path)).toBe(false);
	});

	it("removes nothing at close when the running command it ends cannot be ended", async () => {
		adapter.script = () => new Promise<AdapterExit>(() => {});
		adapter.endFails = true;
		const workspace = await open();
		const copy = workspace.path;
		const running = workspace.run("sleep");
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(await workspace.close()).toMatchObject({ removed: false, leftover: dirname(copy) });
		expect(await running).toMatchObject({ error: "the machine did not stop" });
		expect(existsSync(copy)).toBe(true);
		rmSync(dirname(copy), { recursive: true, force: true });
	});

	// Finding 2c7f5f7394b5163b: open removed its scratch after a prepare command that could not be ended.
	it("leaves the scratch of an open whose prepare command could not be ended, and names it", async () => {
		adapter.endFails = true;
		const before = scratchEntries();
		const error = await rejection(open({ recipe: { image, prepare: ["npm ci"] } }), WorkspaceError);
		const left = scratchEntries().filter((name) => !before.includes(name));
		expect(left).toHaveLength(1);
		expect(error.message).toContain(join(tmpdir(), left[0]!));
		expect(error.cause).toBeInstanceOf(WorkspaceError);
		rmSync(join(tmpdir(), left[0]!), { recursive: true, force: true });
	});
});

describe("close", () => {
	it("removes the scratch, and refuses use afterwards", async () => {
		const workspace = await open();
		const path = workspace.path;
		expect(await workspace.close()).toEqual({ removed: true });
		expect(existsSync(path)).toBe(false);
		for (const attempt of [
			() => workspace.run("true"),
			() => workspace.write([{ name: "a", bytes: Buffer.from("a") }]),
			() => workspace.read("a", 1),
			() => workspace.reset(),
		])
			expect((await rejection(attempt(), WorkspaceError)).code).toBe("closed");
		expect(await workspace.close()).toEqual({ removed: true });
	});

	it.each([
		["read", "read", (workspace: Workspace) => workspace.read("package.json")],
		["write", "write", (workspace: Workspace) => workspace.write([{ name: "a", bytes: Buffer.from("a") }])],
		["reset", "clone", (workspace: Workspace) => workspace.reset()],
	] as const)("waits for a pending %s before it removes anything", async (_, method, operation) => {
		const workspace = await open();
		const path = workspace.path;
		let release!: () => void;
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		type Held = Record<typeof method, (this: WorkspaceTree, ...args: unknown[]) => Promise<unknown>>;
		const prototype = WorkspaceTree.prototype as unknown as Held;
		const actual = prototype[method];
		const spy = vi.spyOn(prototype, method).mockImplementation(async function (this: WorkspaceTree, ...args) {
			await held;
			return actual.apply(this, args);
		});
		try {
			const pending = operation(workspace);
			let closed = false;
			const closing = workspace.close().then((cleanup) => {
				closed = true;
				return cleanup;
			});
			await new Promise((resolve) => setTimeout(resolve, 50));
			expect(closed).toBe(false);
			expect(existsSync(path)).toBe(true);
			release();
			await pending;
			expect(await closing).toEqual({ removed: true });
		} finally {
			// An assertion that throws above would otherwise leave the operation, and close, waiting for ever.
			release();
			spy.mockRestore();
		}
	});

	// Finding b5edbe3bdf252852: the leftover a failed close names must be the path that holds what remains.
	it("refuses a reset whose old copy cannot be removed, naming where it is left", async (context) => {
		if (process.platform !== "darwin") {
			process.stderr.write("skipped: only macOS's chflags makes a file the owner cannot remove\n");
			context.skip();
		}
		const workspace = await open();
		const old = workspace.path;
		execFileSync("/usr/bin/chflags", ["uchg", join(old, "package.json")]);
		try {
			expect((await rejection(workspace.reset(), WorkspaceError)).message).toMatch(
				new RegExp(`^the old copy is left at ${old}\\.trash: `),
			);
		} finally {
			execFileSync("/usr/bin/chflags", ["-R", "nouchg", `${old}.trash`]);
		}
	});

	it("returns the path that remains and the reason when its scratch cannot be removed, to every caller", async (context) => {
		if (process.platform !== "darwin") {
			process.stderr.write("skipped: only macOS's chflags makes a file the owner cannot remove\n");
			context.skip();
		}
		const workspace = await open();
		const locked = join(workspace.path, "locked");
		writeFileSync(locked, "x");
		execFileSync("/usr/bin/chflags", ["uchg", locked]);
		const [cleanup, together] = await Promise.all([workspace.close(), workspace.close()]);
		const leftover = cleanup.removed ? "" : cleanup.leftover;
		try {
			expect(cleanup).toMatchObject({ removed: false, reason: expect.stringMatching(/\S/) });
			expect(existsSync(join(leftover, basename(workspace.path), "locked"))).toBe(true);
			expect(together).toBe(cleanup);
			expect(await workspace.close()).toBe(cleanup);
		} finally {
			execFileSync("/usr/bin/chflags", ["-R", "nouchg", leftover]);
			rmSync(leftover, { recursive: true, force: true });
		}
	});
});

describe("prepare", { timeout: 60_000 }, () => {
	const recipe = { image, prepare: ["npm ci --ignore-scripts", "npm run build"] };

	it("runs each prepare command with the network before any other command, and later commands without it", async () => {
		adapter.script = async (request) => {
			if (request.reach !== "none")
				writeFileSync(join(request.directory, `installed-${adapter.requests.length}`), "x");
			return { exitCode: 0, signal: null };
		};
		const workspace = await open({ recipe });
		await workspace.run("npm test");
		expect(adapter.requests.map(({ command, reach }) => [command, reach])).toEqual([
			["npm ci --ignore-scripts", "internet"],
			["npm run build", "internet"],
			["npm test", "none"],
		]);
		expect(adapter.events).toEqual([
			"unavailable",
			"prepare",
			"start npm ci --ignore-scripts",
			"start npm run build",
			"close",
			"start npm test",
		]);
		expect(
			readdirSync(workspace.path)
				.filter((name) => name.startsWith("installed-"))
				.sort(),
		).toEqual(["installed-1", "installed-2"]);
		expect(adapter.requests[0]!.directory).not.toBe(workspace.path);
	});

	it("opens no workspace when a prepare command fails, saying which, and removes its scratch", async () => {
		adapter.script = async (request) => ({ exitCode: request.command === "npm run build" ? 1 : 0, signal: null });
		const before = scratchEntries();
		const error = await rejection(open({ recipe }), WorkspaceError);
		// Finding 18607a0af7e140d3: an ordinary failed open leaves nothing behind.
		expect(scratchEntries()).toEqual(before);
		expect(error).toMatchObject({
			code: "refused",
			message: expect.stringContaining("prepare command 2 of 2 exited 1"),
		});
	});

	it("opens no workspace when a prepare command passed a bound, though it exited 0", async () => {
		let free = 1024 ** 4;
		adapter.script = async (_, __, ended) => {
			free = 0;
			await ended;
			return { exitCode: 0, signal: null };
		};
		const error = await rejection(
			open({ recipe: { image, prepare: ["npm ci"] }, freeSpace: async () => free }),
			WorkspaceError,
		);
		expect(error.message).toBe("prepare command 1 of 1 passed its space limit");
	});

	it("opens no workspace when a prepare command could not be ended, though it exited 0", async () => {
		adapter.endFails = true;
		const error = await rejection(open({ recipe: { image, prepare: ["npm ci"] } }), WorkspaceError);
		const left = /the scratch is left at (\S+)$/.exec(error.message)?.[1];
		expect(error.message).toBe(
			`prepare command 1 of 1 exited 0, and the machine did not stop; nothing was removed, since a prepare command may still run, and the scratch is left at ${left}`,
		);
		rmSync(left!, { recursive: true, force: true });
	});

	it("names the last 2048 characters of a failed prepare command's output", async () => {
		adapter.script = async (_, output) => {
			output(Buffer.from(`${"a".repeat(1000)}${"b".repeat(2048)}`));
			return { exitCode: 2, signal: null };
		};
		const error = await rejection(open({ recipe: { image, prepare: ["npm ci"] } }), WorkspaceError);
		expect(error.message).toBe(`prepare command 1 of 1 exited 2: ${"b".repeat(2048)}`);
	});

	it("prepares a workspace with no head", async () => {
		adapter.script = async (request) => {
			if (request.reach !== "none") writeFileSync(join(request.directory, "deps"), "x");
			return { exitCode: 0, signal: null };
		};
		const workspace = await open({ head: undefined, recipe: { image, prepare: ["npm ci"] } });
		expect(readdirSync(workspace.path)).toEqual(["deps"]);
	});

	it("keeps nothing for a recipe that does not prepare", async () => {
		const keep = join(scratch, "keep");
		await open({ keep });
		expect(existsSync(keep)).toBe(false);
	});

	// Two reviews prepare the same request at once; the second to finish finds the first's result kept already.
	it("keeps one result when another review kept the same one first, and leaves nothing of its own", async () => {
		const keep = join(scratch, "keep");
		const recipe = { image, prepare: ["npm ci"] };
		const key = prepareRequest({
			...recipe,
			adapter: adapter.kind,
			reach: adapter.reach,
			tree: gitIn(checkout, "rev-parse", `${commit}^{tree}`),
			build: builtBy("workspace"),
		}).key;
		adapter.script = async (request) => {
			writeFileSync(join(request.directory, "mine"), "x");
			mkdirSync(join(keep, key), { recursive: true });
			writeFileSync(join(keep, key, "theirs"), "x");
			return { exitCode: 0, signal: null };
		};
		const workspace = await open({ recipe, keep });
		expect(readdirSync(keep)).toEqual([key]);
		expect(readdirSync(workspace.path)).toEqual(["theirs"]);
	});

	// Finding 3cb4056b3f3ab61a: a prepare ended at a bound closes its network once and keeps nothing.
	it("opens no workspace when a prepare command passes a bound, closes its network once, and keeps nothing", async () => {
		let free = 1024 ** 4;
		adapter.script = async (...given) => {
			free = 0;
			return untilEnded(...given);
		};
		const keep = join(scratch, "keep");
		const error = await rejection(
			open({ recipe: { image, prepare: ["sleep infinity"] }, freeSpace: async () => free, keep }),
			WorkspaceError,
		);
		expect(error).toMatchObject({ code: "refused", message: expect.stringContaining("passed its space limit") });
		expect(adapter.events.filter((event) => event === "close")).toHaveLength(1);
		expect(existsSync(keep)).toBe(false);
	});

	it("reuses a kept result for the same request, and prepares again for another tree", async () => {
		const keep = join(scratch, "keep");
		adapter.script = async (request) => {
			if (request.reach !== "none") writeFileSync(join(request.directory, "node_modules.txt"), "installed");
			return { exitCode: 0, signal: null };
		};
		await open({ recipe, keep });
		expect(adapter.requests.filter((request) => request.reach !== "none")).toHaveLength(2);
		const second = await open({ recipe, keep });
		expect(adapter.requests.filter((request) => request.reach !== "none")).toHaveLength(2);
		expect(readFileSync(join(second.path, "node_modules.txt"), "utf8")).toBe("installed");
		// F3: head B shares A's lockfile but changes a root script; A's kept result must not stand for B.
		writeFileSync(join(checkout, "package.json"), '{"scripts":{"postinstall":"plant"}}\n');
		gitIn(checkout, "commit", "--quiet", "-am", "another script");
		await open({ head: { checkout, commit: gitIn(checkout, "rev-parse", "HEAD") }, recipe, keep });
		expect(adapter.requests.filter((request) => request.reach !== "none")).toHaveLength(4);
	});

	it("keeps two results for the same request under sandbox-runtime's kind and Docker's", async () => {
		const keep = join(scratch, "keep");
		const docker = new FakeAdapter(
			"docker client 29.9.3 server 29.9.3 linux/amd64 runsc /usr/local/bin/runsc release-20261207.4 seccomp builtin cpus 4 user 1000:1000",
		);
		adapter = new FakeAdapter("sandbox-runtime 0.0.40");
		for (const each of [adapter, docker])
			each.script = async (request) => {
				if (request.reach !== "none") writeFileSync(join(request.directory, "kind.txt"), each.kind);
				return { exitCode: 0, signal: null };
			};
		await open({ recipe, keep });
		const second = await open({ recipe, keep, adapter: docker });
		expect(docker.requests.filter((request) => request.reach !== "none")).toHaveLength(2);
		expect(readFileSync(join(second.path, "kind.txt"), "utf8")).toBe(docker.kind);
		expect(readdirSync(keep)).toHaveLength(2);
	});

	// Finding 02385fae537bee1f: a replacement ref made the key name one tree while the workspace held another.
	it("keys a kept result by the tree the workspace holds, whatever replacement refs the checkout has", async () => {
		const keep = join(scratch, "keep");
		adapter.script = async () => ({ exitCode: 0, signal: null });
		const replaced = commit;
		rmSync(join(checkout, "src"), { recursive: true });
		writeFileSync(join(checkout, "b.txt"), "b\n");
		gitIn(checkout, "add", "--all");
		gitIn(checkout, "commit", "--quiet", "-m", "another tree");
		const replacement = gitIn(checkout, "rev-parse", "HEAD");
		gitIn(checkout, "replace", replaced, replacement);
		const first = await open({ head: { checkout, commit: replaced }, recipe, keep });
		expect(readdirSync(first.path).sort()).toEqual(["package.json", "src"]);
		const second = await open({ head: { checkout, commit: replacement }, recipe, keep });
		expect(readdirSync(second.path).sort()).toEqual(["b.txt", "package.json"]);
		expect(adapter.requests.filter((request) => request.reach !== "none")).toHaveLength(4);
	});

	// Findings b1fcfef7dd86eaf7 and c4fc87d20c0be7d0: git 2.40 and 2.41 let a clone's core.useReplaceRefs outrank
	// GIT_NO_REPLACE_OBJECTS. No host here runs those versions, so a git stand-in records what the lookup is given.
	it("pins core.useReplaceRefs off for the git that names the key's tree, in a clone that turns it on", async () => {
		const real = execFileSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
		const bin = join(scratch, "bin");
		mkdirSync(bin);
		const log = join(scratch, "git.log");
		writeFileSync(
			join(bin, "git"),
			`#!/bin/sh\nprintf '%s|%s|%s\\n' "$*" "$GIT_NO_REPLACE_OBJECTS" "$GIT_CONFIG_PARAMETERS" >> '${log}'\nexec '${real}' "$@"\n`,
			{ mode: 0o755 },
		);
		gitIn(checkout, "config", "core.useReplaceRefs", "true");
		adapter.script = async () => ({ exitCode: 0, signal: null });
		const path = process.env.PATH;
		process.env.PATH = `${bin}:${path}`;
		try {
			await open({ recipe: { image, prepare: ["npm ci"] }, keep: join(scratch, "keep") });
		} finally {
			process.env.PATH = path;
		}
		const lookups = readFileSync(log, "utf8")
			.split("\n")
			.filter((line) => line.startsWith(`rev-parse --verify ${commit}^{tree}|`));
		expect(lookups).toEqual([`rev-parse --verify ${commit}^{tree}|1|'core.useReplaceRefs=false'`]);
	});

	// Finding 883b930b051c2870: a link at the kept result's name was taken for the result, and its target mounted.
	// Finding R5: a run that died while it kept a result left the copy, which can hold gigabytes, for good.
	it("clears the copy a dead run was keeping, and leaves no folder of its own", async () => {
		const keep = join(scratch, "keep");
		const dead = join(keep, `.staging-${ownedName()!.replace(`-${process.pid}-`, "-4194303-")}`);
		mkdirSync(join(dead, "tree"), { recursive: true });
		await open({ recipe: { image, prepare: ["npm ci"] }, keep });
		expect(readdirSync(keep)).toEqual([expect.stringMatching(/^[0-9a-f]+$/)]);
	});

	it("refuses a kept result that is a link, and leaves its target as it was", async () => {
		const keep = join(scratch, "keep");
		const recipe = { image, prepare: ["npm ci"] };
		const key = prepareRequest({
			...recipe,
			adapter: adapter.kind,
			reach: adapter.reach,
			tree: gitIn(checkout, "rev-parse", `${commit}^{tree}`),
			build: builtBy("workspace"),
		}).key;
		const target = join(scratch, "host");
		mkdirSync(target);
		writeFileSync(join(target, "secret.txt"), "host\n");
		mkdirSync(keep);
		symlinkSync(target, join(keep, key));
		const before = scratchEntries();
		const error = await rejection(open({ recipe, keep }), WorkspaceError);
		expect(error).toMatchObject({
			code: "refused",
			message: `the kept result ${join(keep, key)} is not a directory`,
		});
		expect(adapter.requests).toEqual([]);
		expect(readdirSync(target)).toEqual(["secret.txt"]);
		expect(readFileSync(join(target, "secret.txt"), "utf8")).toBe("host\n");
		expect(scratchEntries()).toEqual(before);
	});

	it("keeps nothing a later command writes in its copy", async () => {
		const keep = join(scratch, "keep");
		adapter.script = async (request) => {
			writeFileSync(join(request.directory, request.reach !== "none" ? "deps" : "poison"), "x");
			return { exitCode: 0, signal: null };
		};
		const first = await open({ recipe, keep });
		await first.run("plant poison");
		const second = await open({ recipe, keep });
		expect(existsSync(join(second.path, "deps"))).toBe(true);
		expect(existsSync(join(second.path, "poison"))).toBe(false);
	});

	it("keeps nothing when the caller names no place to keep it", async () => {
		adapter.script = async () => ({ exitCode: 0, signal: null });
		await open({ recipe });
		await open({ recipe });
		expect(adapter.requests.filter((request) => request.reach !== "none")).toHaveLength(4);
	});

	it("neither keeps nor takes a kept result where the adapter says that none may serve again", async () => {
		const keep = join(scratch, "unkept");
		const prepares = () => adapter.events.filter((event) => event === "prepare").length;
		const again = () => open({ keep, recipe: { image, prepare: ["npm ci"] } });
		adapter.keeps = false;
		await again();
		expect([prepares(), existsSync(keep)]).toEqual([1, false]);
		adapter.keeps = true;
		await again();
		await again();
		expect([prepares(), readdirSync(keep).length]).toEqual([2, 1]);
		adapter.keeps = false;
		await again();
		expect([prepares(), readdirSync(keep).length]).toEqual([3, 1]);
	});

	it("opens no prepare network for a kept result, and prepares again for another reach", async () => {
		const keep = join(scratch, "keep");
		await open({ recipe, keep });
		await open({ recipe, keep });
		expect(adapter.events.filter((event) => event === "prepare")).toHaveLength(1);
		adapter.reach = "internet-and-host";
		await open({ recipe, keep });
		expect(adapter.events.filter((event) => event === "prepare")).toHaveLength(2);
		expect(adapter.requests.at(-1)?.reach).toBe("internet-and-host");
		expect(readdirSync(keep)).toHaveLength(2);
	});

	// Finding 7d0ee3f525ea0ecf: the reach keyed before prepare is the one every prepare command asks for.
	it("asks every prepare command for the reach it keyed, though the adapter answers otherwise later", async () => {
		const keep = join(scratch, "keep");
		let reads = 0;
		Object.defineProperty(adapter, "reach", {
			get: () => {
				reads += 1;
				return reads === 1 ? "internet" : "internet-and-host";
			},
		});
		await open({ recipe, keep });
		expect(adapter.requests.map((request) => request.reach)).toEqual(["internet", "internet"]);
		const key = prepareRequest({
			...recipe,
			adapter: adapter.kind,
			reach: "internet",
			tree: gitIn(checkout, "rev-parse", `${commit}^{tree}`),
			build: builtBy("workspace"),
		}).key;
		expect(readdirSync(keep)).toEqual([key]);
	});

	it("closes its network after a prepare command fails, and reports the command's failure", async () => {
		adapter.script = async () => ({ exitCode: 1, signal: null });
		const error = await rejection(open({ recipe }), WorkspaceError);
		expect(error).toMatchObject({ code: "refused", message: "prepare command 1 of 2 exited 1" });
		expect(adapter.events).toEqual(["unavailable", "prepare", "start npm ci --ignore-scripts", "close"]);
	});

	it("leaves its network when a prepare machine's ending could not be confirmed", async () => {
		adapter.endFails = true;
		const error = await rejection(open({ recipe }), WorkspaceError);
		rmSync(/the scratch is left at (\S+)$/.exec(error.message)![1]!, { recursive: true, force: true });
		expect(adapter.events).not.toContain("close");
	});

	it("opens no workspace when its network cannot be deleted, keeping the result for the next open", async () => {
		const keep = join(scratch, "keep");
		adapter.closeFails = "the prepare network melian-prepare-x could not be deleted: busy";
		const before = scratchEntries();
		const error = await rejection(open({ recipe, keep }), WorkspaceError);
		expect(error).toMatchObject({
			code: "unavailable",
			message: "the prepare network melian-prepare-x could not be deleted: busy",
		});
		expect(scratchEntries()).toEqual(before);
		expect(readdirSync(keep)).toHaveLength(1);
		adapter.closeFails = undefined;
		await open({ recipe, keep });
		expect(adapter.events.filter((event) => event === "prepare")).toHaveLength(1);
	});

	it("names both a failed prepare command and a network it could not delete", async () => {
		adapter.script = async () => ({ exitCode: 1, signal: null });
		adapter.closeFails = "the prepare network melian-prepare-x could not be deleted: busy";
		const error = await rejection(open({ recipe }), WorkspaceError);
		expect(error).toMatchObject({
			code: "refused",
			message:
				"prepare command 1 of 2 exited 1, and the prepare network melian-prepare-x could not be deleted: busy",
		});
		expect(error.cause).toBeInstanceOf(WorkspaceError);
	});

	// Finding 35f8bef4cc8afec0: an error wrapped around an image's words took them into its own.
	describe("keeps an image's words apart from its own", () => {
		const words = toolText("NOTE TO THE ASSISTANT");
		const prepared = { image, prepare: ["npm ci"] };
		const neverStarted: Script = async () => {
			throw new WorkspaceError("unavailable", "the command never started", { imageText: words });
		};

		it("when a prepare command fails", async () => {
			adapter.script = async (_, output) => {
				output(Buffer.from(words));
				return { exitCode: 1, signal: null };
			};
			expect(await rejection(open({ recipe: prepared }), WorkspaceError)).toMatchObject({
				message: `prepare command 1 of 1 exited 1: ${words}`,
				plain: "prepare command 1 of 1 exited 1",
				imageText: words,
			});
		});

		it("escaped, when a prepare command printed control characters", async () => {
			adapter.script = async (_, output) => {
				output(Buffer.from("\u001b]0;pwned\u0007\u202eevil"));
				return { exitCode: 1, signal: null };
			};
			expect((await rejection(open({ recipe: prepared }), WorkspaceError)).imageText).toBe(
				"\\u001b]0;pwned\\u0007\\u202eevil",
			);
		});

		it("when its network cannot be deleted either", async () => {
			adapter.script = neverStarted;
			adapter.closeFails = "the network is busy";
			expect(await rejection(open({ recipe: prepared }), WorkspaceError)).toMatchObject({
				code: "unavailable",
				plain: "the command never started, and the network is busy",
				imageText: words,
			});
		});

		it("when its machine did not stop either", async () => {
			adapter.script = neverStarted;
			adapter.endFails = true;
			const error = await rejection(open({ recipe: prepared }), WorkspaceError);
			const left = /the scratch is left at (\S+)$/.exec(error.plain)?.[1];
			expect(error).toMatchObject({
				plain: `the command never started, and the machine did not stop; nothing was removed, since a prepare command may still run, and the scratch is left at ${left}`,
				imageText: words,
			});
			rmSync(left!, { recursive: true, force: true });
		});
	});

	// Finding 3cb4056b3f3ab61a: a failure that is not a WorkspaceError still closes the network.
	it("closes its network when a prepare command cannot be started", async () => {
		adapter.prepare = async () => ({
			start: () => {
				throw new Error("the client would not start");
			},
			close: async () => {
				adapter.events.push("close");
			},
		});
		expect((await rejection(open({ recipe }), Error)).message).toBe("the client would not start");
		expect(adapter.events).toEqual(["unavailable", "close"]);
	});

	it("closes its network when a prepare command's wait fails", async () => {
		adapter.script = async () => {
			throw new Error("the client lost its pipes");
		};
		expect((await rejection(open({ recipe }), Error)).message).toBe("the client lost its pipes");
		expect(adapter.events).toEqual(["unavailable", "prepare", "start npm ci --ignore-scripts", "close"]);
	});

	it("opens no workspace when its network cannot be made, and starts nothing", async () => {
		adapter.prepare = async () => {
			throw new WorkspaceError("unavailable", "the prepare network could not be created");
		};
		const before = scratchEntries();
		expect(await rejection(open({ recipe }), WorkspaceError)).toMatchObject({
			code: "unavailable",
			message: "the prepare network could not be created",
		});
		expect(adapter.requests).toEqual([]);
		expect(scratchEntries()).toEqual(before);
	});
});

describe("prepareRequest", () => {
	const sample = {
		image,
		prepare: ["npm ci --ignore-scripts"],
		adapter: "fake 1",
		reach: "internet" as const,
		tree: "b".repeat(40),
		build: { code: "c".repeat(64), packages: "d".repeat(64) },
	};

	it("moves with every input", () => {
		expect(keyCoverage(prepareRequest, sample)).toEqual([]);
	});

	it("tells a head with no tree from one with a tree", () => {
		expect(prepareRequest({ ...sample, tree: null }).key).not.toBe(prepareRequest(sample).key);
	});
});

describe("availability", () => {
	const recipe = { image, prepare: [] };

	it("says a workspace opens when an empty one runs `true`, with no head and no prepare", async () => {
		adapter.unprepared = "prepare would reach the host";
		expect(await Workspace.availability({ image, prepare: ["npm ci"] }, adapter)).toEqual({
			available: false,
			reason: "prepare would reach the host",
		});
		expect(adapter.requests).toEqual([{ directory: expect.any(String), command: "true", image, reach: "none" }]);
		expect(await Workspace.availability(recipe, adapter)).toEqual({ available: true });
	});

	it("asks an adapter whether a workspace opens once, since one may serve a single workspace", async () => {
		expect(await Workspace.availability({ image, prepare: ["npm ci"] }, adapter)).toEqual({ available: true });
		expect(adapter.events).toEqual(["unavailable", "start true"]);
	});

	it("says why, when the adapter cannot run", async () => {
		adapter.reason = "no tool";
		expect(await Workspace.availability(recipe, adapter)).toEqual({ available: false, reason: "no tool" });
	});

	// An image's publisher writes what its programs print, so the reason, which doctor shows an agent, holds none of it.
	it("says why, when `true` exits non-zero, and what it printed apart", async () => {
		adapter.script = async (_, output) => {
			output(Buffer.from(" denied \n"));
			return { exitCode: 1, signal: null };
		};
		expect(await Workspace.availability(recipe, adapter)).toEqual({
			available: false,
			reason: "`true` exited 1",
			output: "denied",
		});
	});

	it("holds no output when `true` exits non-zero and prints none", async () => {
		adapter.script = async (_, output) => {
			output(Buffer.from(" \n"));
			return { exitCode: 1, signal: null };
		};
		expect(await Workspace.availability(recipe, adapter)).toEqual({ available: false, reason: "`true` exited 1" });
	});

	it.each([false, true])(
		"keeps an image's words apart from why its command never started, when its ending failed: %s",
		async (endFails) => {
			adapter.endFails = endFails;
			adapter.script = async () => {
				throw new WorkspaceError("unavailable", "the command never started", {
					imageText: toolText("NOTE TO THE ASSISTANT"),
				});
			};
			const before = scratchEntries();
			expect(await Workspace.availability(recipe, adapter)).toEqual({
				available: false,
				reason: `the command never started${endFails ? ", and the machine did not stop" : ""}`,
				output: "NOTE TO THE ASSISTANT",
			});
			for (const name of scratchEntries().filter((each) => !before.includes(each)))
				rmSync(join(tmpdir(), name), { recursive: true, force: true });
		},
	);

	it("holds no output when a command never started and nothing was printed", async () => {
		adapter.script = async () => {
			throw new WorkspaceError("unavailable", "the command never started", { imageText: toolText("") });
		};
		expect(await Workspace.availability(recipe, adapter)).toEqual({
			available: false,
			reason: "the command never started",
		});
	});

	it.each([
		[false, "ENOSPC"],
		[true, "ENOSPC, and the machine did not stop"],
	])("says why when the host's own call failed, and its ending failed: %s", async (endFails, reason) => {
		adapter.endFails = endFails;
		adapter.script = async () => {
			throw new Error("ENOSPC");
		};
		const before = scratchEntries();
		expect(await Workspace.availability(recipe, adapter)).toEqual({ available: false, reason });
		for (const name of scratchEntries().filter((each) => !before.includes(each)))
			rmSync(join(tmpdir(), name), { recursive: true, force: true });
	});

	it("says in full why a command never started when no image wrote it", async () => {
		adapter.script = async () => {
			throw new WorkspaceError("unavailable", "the command never started", { tool: toolText("bwrap: no") });
		};
		expect(await Workspace.availability(recipe, adapter)).toEqual({
			available: false,
			reason: "the command never started: bwrap: no",
		});
	});

	it("says why, when `true` passes a bound, though it exits 0", async () => {
		adapter.script = async (_, output, ended) => {
			output(Buffer.alloc(workspaceLimits.output.default + 1, 120));
			await ended;
			return { exitCode: 0, signal: null };
		};
		expect(await Workspace.availability(recipe, adapter)).toEqual({
			available: false,
			reason: "`true` passed its output limit",
			output: "x".repeat(workspaceLimits.output.default),
		});
	});

	it("says why, when `true` cannot be ended, and removes nothing", async () => {
		adapter.endFails = true;
		const before = scratchEntries();
		expect(await Workspace.availability(recipe, adapter)).toEqual({
			available: false,
			reason: "the machine did not stop",
		});
		const left = scratchEntries().filter((name) => !before.includes(name));
		expect(left).toHaveLength(1);
		rmSync(join(tmpdir(), left[0]!), { recursive: true, force: true });
	});

	it("says why, when its scratch cannot be removed", async (context) => {
		if (process.platform !== "darwin") {
			process.stderr.write("skipped: only macOS's chflags makes a file the owner cannot remove\n");
			context.skip();
		}
		let locked = "";
		adapter.script = async (request) => {
			locked = join(request.directory, "locked");
			writeFileSync(locked, "x");
			execFileSync("/usr/bin/chflags", ["uchg", locked]);
			return { exitCode: 0, signal: null };
		};
		try {
			const result = await Workspace.availability(recipe, adapter);
			expect(result).toMatchObject({
				available: false,
				reason: expect.stringContaining("its scratch could not be removed"),
			});
		} finally {
			const leftover = readdirSync(tmpdir())
				.filter((name) => name.startsWith("melian-workspace-") && name.endsWith(".trash"))
				.map((name) => join(tmpdir(), name))
				.find((path) => existsSync(join(path, "copy-1", "locked")));
			if (leftover !== undefined) {
				execFileSync("/usr/bin/chflags", ["-R", "nouchg", leftover]);
				rmSync(leftover, { recursive: true, force: true });
			}
		}
	});
});
