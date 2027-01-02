import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	chmodSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	realpathSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { type AddressInfo, connect, createServer, type Socket } from "node:net";
import { homedir, tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { gitIn } from "../../core/test/fixtures/repo.ts";
import {
	completeUtf8,
	copyReads,
	keylessBubblewrap,
	nodeReads,
	Probe,
	ProbeError,
	type ProbeInput,
	type ProbeOptions,
	type ProbePolicy,
	probeLimits,
	RuntimeSandbox,
	relaxScratch,
	type SandboxRuntime,
	withBound,
} from "../src/probe.ts";
import type { ProbeGit } from "../src/probe-git.ts";
import { closeGraceMs, ProbeProcess } from "../src/probe-process.ts";
import { type ProbeToolSource, ProbeTools } from "../src/probe-tools.ts";

// Probe's own rules, on a sandbox that runs the command unconfined and records what it was asked. Every script here is
// the test's own. The real sandbox's attacks are in probe-sandbox.test.ts.

const original = process.env.TMPDIR;
let scratch: string;
let worktree: string;
let head: string;

function passthrough(
	overrides: {
		unavailable?: string;
		open?: () => Promise<void>;
		wrap?: (command: string, policy: ProbePolicy) => Promise<never>;
		platform?: "darwin" | "linux";
		git?: () => Promise<ProbeGit>;
	} = {},
) {
	const asked: { command: string; policy: ProbePolicy }[] = [];
	const sandbox = {
		platform: overrides.platform ?? "darwin",
		kind: "fake",
		unavailable: vi.fn(() => overrides.unavailable),
		open: vi.fn(overrides.open ?? (async () => {})),
		wrap: vi.fn(
			overrides.wrap ??
				(async (command: string, policy: ProbePolicy) => {
					asked.push({ command, policy });
					return ["/bin/bash", "-c", command];
				}),
		),
		cleanup: vi.fn(),
		close: vi.fn(async () => {}),
		...(overrides.git === undefined ? {} : { git: vi.fn(overrides.git) }),
	};
	return { sandbox, asked };
}

function options(sandbox: ProbeOptions["sandbox"], more: Partial<ProbeOptions> = {}): ProbeOptions {
	return {
		head: { checkout: worktree, commit: head },
		writer: { trusted: true, by: "writer" },
		trustWriters: true,
		sandbox,
		...more,
	};
}

async function refusal(input: ProbeInput, given: ProbeOptions): Promise<ProbeError> {
	const error = await Probe.open(input, given).then(
		() => undefined,
		(thrown: unknown) => thrown,
	);
	if (!(error instanceof ProbeError)) throw new Error(`expected a ProbeError, got ${String(error)}`);
	expect(error.name).toBe("ProbeError");
	return error;
}

const left = () => readdirSync(scratch).filter((name) => name.startsWith("melian-probe-"));

beforeEach(() => {
	scratch = realpathSync(mkdtempSync(join(original ?? tmpdir(), "melian-probe-test-")));
	process.env.TMPDIR = scratch;
	worktree = join(scratch, "worktree");
	mkdirSync(worktree);
	head = committed();
});

// Commits everything in the worktree and returns the commit, which a probe of it reads.
function committed(): string {
	if (!existsSync(join(worktree, ".git"))) gitIn(worktree, "init", "--quiet", "--initial-branch=main");
	gitIn(worktree, "add", "--all");
	gitIn(worktree, "commit", "--quiet", "--allow-empty", "-m", "head");
	return gitIn(worktree, "rev-parse", "HEAD");
}

afterEach(() => {
	process.env.TMPDIR = original;
	if (original === undefined) delete process.env.TMPDIR;
	rmSync(scratch, { recursive: true, force: true });
});

describe("Probe.open", () => {
	it("refuses a head the host has not allowed, before anything else", async () => {
		const { sandbox } = passthrough();
		const error = await refusal(
			{ script: "" },
			options(sandbox, { writer: { trusted: false, detail: "the head is from a fork" } }),
		);
		expect(error.code).toBe("headNotAllowed");
		expect(error.message).toBe("the head's code may not run here: the head is from a fork");
		expect(sandbox.unavailable).not.toHaveBeenCalled();
		expect(sandbox.open).not.toHaveBeenCalled();
		expect(left()).toEqual([]);
	});

	it("refuses a writer's head when the policy trusts no writers, and runs a reviewer's", async () => {
		const { sandbox } = passthrough();
		const error = await refusal({ script: "" }, options(sandbox, { trustWriters: false }));
		expect(error.code).toBe("headNotAllowed");
		expect(error.message).toContain("trust.writers is false");
		const probe = await Probe.open(
			{ script: "" },
			options(sandbox, { trustWriters: false, writer: { trusted: true, by: "reviewer" } }),
		);
		await probe.close();
		expect(sandbox.open).toHaveBeenCalledOnce();
	});

	it("refuses where the sandbox cannot run, and never opens it", async () => {
		const { sandbox } = passthrough({ unavailable: "bubblewrap not found" });
		const error = await refusal({ script: "" }, options(sandbox));
		expect(error.code).toBe("sandboxUnavailable");
		expect(error.message).toBe("bubblewrap not found");
		expect(sandbox.open).not.toHaveBeenCalled();
		expect(left()).toEqual([]);
	});

	it("refuses when the sandbox fails to start, and removes its scratch", async () => {
		const { sandbox } = passthrough({
			open: async () => {
				throw new Error("user namespaces are restricted");
			},
		});
		const error = await refusal({ script: "" }, options(sandbox));
		expect(error.code).toBe("sandboxUnavailable");
		expect(error.message).toBe("the probe could not start: Error: user namespaces are restricted");
		expect(error.cause).toEqual(new Error("user namespaces are restricted"));
		expect(left()).toEqual([]);
	});

	it("wraps a ProbeError the open raises unless it refuses the probe itself", async () => {
		const late = new ProbeError("sandboxUnavailable", "the sandbox did not start within 120s");
		const { sandbox } = passthrough({
			open: async () => {
				throw late;
			},
		});
		const error = await refusal({ script: "" }, options(sandbox));
		expect(error).toMatchObject({
			code: "sandboxUnavailable",
			message: "the probe could not start: ProbeError: the sandbox did not start within 120s",
			cause: late,
		});
		expect(left()).toEqual([]);
	});

	it.each([
		["../escape"],
		["/absolute"],
		["a//b"],
		["a/./b"],
		["a/../b"],
		[".hidden"],
		["-flag"],
		["a/"],
		[""],
		["sp ace"],
		["probe.mjs"],
		["PROBE.MJS"],
		["watchdog.mjs"],
		["run.mjs"],
	])("refuses the file path %j", async (path) => {
		const { sandbox } = passthrough();
		const error = await refusal({ script: "", files: [{ path, text: "" }] }, options(sandbox));
		expect(error.code).toBe("invalidProbe");
		expect(sandbox.open).not.toHaveBeenCalled();
	});

	it.each([
		[["a", "A"]],
		[["a", "a/b"]],
		[["a/b", "a"]],
		[["x/y", "x/y"]],
		[["a/b", "a/b/c"]],
		[["a/b/c", "a/b"]],
		[["a/b", "a/b/c/d"]],
	])("refuses colliding paths %j", async (paths) => {
		const { sandbox } = passthrough();
		const error = await refusal({ script: "", files: paths.map((path) => ({ path, text: "" })) }, options(sandbox));
		expect(error.code).toBe("invalidProbe");
		expect(error.message).toContain("collides");
	});

	it("writes the script and its files beside each other, readable and outside the writable directory", async () => {
		const { sandbox } = passthrough();
		const probe = await Probe.open(
			{
				script: "// s",
				files: [
					{ path: "a/b.json", text: "{}" },
					{ path: "a/c-1_x.txt", text: "c" },
				],
			},
			options(sandbox),
		);
		const { policy } = probe;
		const root = dirname(policy.write[0]!);
		expect(readdirSync(join(root, "probe")).sort()).toEqual(["a", "probe.mjs", "run.mjs", "watchdog.mjs"]);
		expect(readdirSync(join(root, "probe", "a")).sort()).toEqual(["b.json", "c-1_x.txt"]);
		expect(policy.write).toEqual([join(root, "run")]);
		// The runner starts the probe's own process with the watchdog preloaded, so the watchdog is armed first. It exits
		// the probe at its own limit even if nothing outside the sandbox stops it, and is unref'd, so a probe that finishes
		// keeps its own exit code. It reports the exit code on fd 4 and leaves the start marker.
		const runner = readFileSync(join(root, "probe", "run.mjs"), "utf8");
		expect(runner).toContain(
			'["--import", new URL("./watchdog.mjs", import.meta.url).href, fileURLToPath(new URL("./probe.mjs", import.meta.url))]',
		);
		const watchdog = readFileSync(join(root, "probe", "watchdog.mjs"), "utf8");
		const lines = watchdog.split("\n");
		expect(lines).toHaveLength(5);
		expect(lines[0]).toBe('import { writeFileSync, writeSync } from "node:fs";');
		expect(lines[1]).toBe(`process.on("exit", (code) => { try { writeSync(4, \`\${code}\\n\`); } catch {} });`);
		expect(lines[2]).toMatch(/^setTimeout\(\(\) => process\.exit\(124\), \d+\)\.unref\(\);$/);
		expect(lines[3]).toBe('writeFileSync(new URL("../run/started", import.meta.url), "");');
		expect(lines[4]).toBe("");
		await probe.close();
		expect(existsSync(root)).toBe(false);
	});

	it("treats a scratch someone else removed as removed", async () => {
		const { sandbox } = passthrough();
		const probe = await Probe.open({ script: "" }, options(sandbox));
		rmSync(dirname(probe.policy.write[0]!), { recursive: true });
		expect(await probe.close()).toEqual({ removed: true });
	});

	it("sets the runner's watchdog past the time limit and its grace", async () => {
		const { sandbox } = passthrough();
		const probe = await Probe.open({ script: "" }, options(sandbox, { timeout: 1_000 }));
		const watchdog = readFileSync(join(dirname(probe.policy.write[0]!), "probe", "watchdog.mjs"), "utf8");
		expect(watchdog).toContain(`process.exit(124), ${1_000 + closeGraceMs + 5_000})`);
		await probe.close();
	});

	it("writes a binary fixture as its bytes, undecoded", async () => {
		const { sandbox } = passthrough();
		const bytes = new Uint8Array([0, 0xff, 0x80, 0xc3, 0x28]);
		const probe = await Probe.open(
			{ script: "", files: [{ path: "f.bin", bytes }, { path: "empty.txt" }] },
			options(sandbox),
		);
		const root = dirname(probe.policy.write[0]!);
		expect(new Uint8Array(readFileSync(join(root, "probe", "f.bin")))).toEqual(bytes);
		// A file with neither text nor bytes is written empty.
		expect(readFileSync(join(root, "probe", "empty.txt"), "utf8")).toBe("");
		await probe.close();
	});

	it.each([
		["timeout", probeLimits.timeout.max],
		["outputLimit", probeLimits.output.max],
	] as const)("takes a %s at its bound and refuses one past it, or below one", async (name, max) => {
		const { sandbox } = passthrough();
		await (await Probe.open({ script: "" }, options(sandbox, { [name]: max }))).close();
		await (await Probe.open({ script: "" }, options(sandbox, { [name]: 1 }))).close();
		for (const value of [max + 1, 0, 1.5])
			expect((await refusal({ script: "" }, options(sandbox, { [name]: value }))).code).toBe("invalidProbe");
	});

	it("refuses a script that is not text", async () => {
		const { sandbox } = passthrough();
		expect((await refusal({ script: 5 as never }, options(sandbox))).code).toBe("invalidProbe");
	});

	it("takes the script, file count, file bytes and path length at their bounds and refuses one past", async () => {
		const { sandbox } = passthrough();
		const name = (length: number) => "p".repeat(length);
		const many = (count: number) => Array.from({ length: count }, (_, index) => ({ path: `f${index}`, text: "" }));
		const fits: ProbeInput[] = [
			{ script: "x".repeat(probeLimits.script) },
			{ script: "", files: many(probeLimits.files) },
			{ script: "", files: [{ path: "a", text: "x".repeat(probeLimits.fileBytes) }] },
			{ script: "", files: [{ path: name(probeLimits.path), text: "" }] },
		];
		const past: ProbeInput[] = [
			{ script: "x".repeat(probeLimits.script + 1) },
			{ script: "", files: many(probeLimits.files + 1) },
			{
				script: "",
				files: [
					{ path: "a", text: "x".repeat(probeLimits.fileBytes) },
					{ path: "b", text: "x" },
				],
			},
			{ script: "", files: [{ path: name(probeLimits.path + 1), text: "" }] },
		];
		for (const input of fits) await (await Probe.open(input, options(sandbox))).close();
		for (const input of past) expect((await refusal(input, options(sandbox))).code).toBe("invalidProbe");
	});

	it("refuses a checkout that is missing, a file, the home directory or above it", async () => {
		const { sandbox } = passthrough();
		writeFileSync(join(scratch, "file"), "");
		for (const path of [join(scratch, "missing"), join(scratch, "file"), homedir(), dirname(homedir()), "/"]) {
			const error = await refusal({ script: "" }, options(sandbox, { head: { checkout: path, commit: head } }));
			expect(error.code, path).toBe("invalidProbe");
		}
		const missing = await refusal(
			{ script: "" },
			options(sandbox, { head: { checkout: join(scratch, "missing"), commit: head } }),
		);
		expect(missing.message).toBe(`the checkout ${join(scratch, "missing")} cannot be read`);
		expect(missing.cause).toMatchObject({ code: "ENOENT" });
		expect(sandbox.open).not.toHaveBeenCalled();
	});

	it("refuses a checkout that is a file", async () => {
		const { sandbox } = passthrough();
		const file = join(scratch, "file");
		writeFileSync(file, "");
		const error = await refusal({ script: "" }, options(sandbox, { head: { checkout: file, commit: head } }));
		expect(error).toMatchObject({ code: "invalidProbe", message: `the checkout ${file} is not a directory` });
	});

	it("refuses a head that is not a full commit hash, or not a commit the checkout holds", async () => {
		const { sandbox } = passthrough();
		for (const commit of ["HEAD", head.slice(0, 39), `${head}0`, head.toUpperCase()]) {
			const error = await refusal({ script: "" }, options(sandbox, { head: { checkout: worktree, commit } }));
			expect(error.message).toBe(`${commit} is not a full commit hash`);
		}
		const absent = "0".repeat(40);
		const error = await refusal({ script: "" }, options(sandbox, { head: { checkout: worktree, commit: absent } }));
		expect(error).toMatchObject({ code: "invalidProbe" });
		expect(error.message).toMatch(new RegExp(`^the head ${absent} could not be written from ${worktree}: `));
		expect(error.cause).toBeInstanceOf(Error);
		expect(sandbox.open).not.toHaveBeenCalled();
		expect(left()).toEqual([]);
		// A SHA-256 repository's hash is a full hash too, so it gets as far as git.
		const sha256 = "a".repeat(64);
		const later = await refusal({ script: "" }, options(sandbox, { head: { checkout: worktree, commit: sha256 } }));
		expect(later.message).toMatch(new RegExp(`^the head ${sha256} could not be written`));
	});

	it("takes a worktree inside the home directory, and refuses the home directory itself", async () => {
		const { sandbox } = passthrough();
		vi.stubEnv("HOME", scratch);
		try {
			await (await Probe.open({ script: "" }, options(sandbox))).close();
			expect(
				(await refusal({ script: "" }, options(sandbox, { head: { checkout: scratch, commit: head } }))).message,
			).toBe(`the checkout ${scratch} holds the home directory`);
		} finally {
			vi.unstubAllEnvs();
		}
	});

	it("reads only the head's tree, the install, Node, the sandbox's helpers, its own files and the system", async () => {
		const { sandbox } = passthrough();
		mkdirSync(join(worktree, "node_modules", "pkg"), { recursive: true });
		const probe = await Probe.open({ script: "" }, options(sandbox));
		const { policy } = probe;
		const root = dirname(policy.write[0]!);
		const node = nodeReads(process.execPath);
		const install = join(worktree, "node_modules");
		expect(policy.read.slice(0, 2 + node.length + 3)).toEqual([
			join(root, "tree"),
			install,
			...node,
			expect.stringMatching(/node_modules\/@anthropic-ai\/sandbox-runtime$/),
			join(root, "probe"),
			join(root, "run"),
		]);
		for (const path of policy.read.slice(2 + node.length + 3))
			expect(path).toMatch(/^\/(bin|sbin|lib|usr|System|private\/var\/select)/);
		expect(policy.read).not.toContain("/usr/local");
		expect(policy.read).not.toContain(worktree);
		const prefix = dirname(dirname(realpathSync(process.execPath)));
		expect(policy.deny).toEqual([
			"/",
			...node.map((path) => join(path, "etc")),
			join(prefix, "lib", "node_modules", "npm", "npmrc"),
		]);
		const globs = [
			"**/.env*",
			"**/.npmrc",
			"**/.git",
			"**/.git/**",
			"**/melian.secrets.yaml",
			"**/melian.local.yaml",
		];
		expect(policy.denyGlobs).toEqual(
			[join(root, "tree"), install].flatMap((at) => globs.map((glob) => join(at, glob))),
		);
		expect(policy.denyWrite).toContain("/tmp/claude");
		await probe.close();
		const plain = await Probe.open({ script: "" }, options(sandbox, { head: undefined }));
		expect(plain.policy.read[1]).toBe(node[0]);
		await plain.close();
	});
});

describe("Probe.open with a head's allowlist", () => {
	let checkout: string;
	let head: string;

	beforeEach(() => {
		checkout = join(scratch, "checkout");
		mkdirSync(checkout);
		gitIn(checkout, "init", "--quiet", "--initial-branch=main");
		writeFileSync(join(checkout, "tracked.txt"), "tracked\n");
		gitIn(checkout, "add", "--all");
		gitIn(checkout, "commit", "--quiet", "-m", "head");
		head = gitIn(checkout, "rev-parse", "HEAD");
		mkdirSync(join(checkout, "generated"));
		writeFileSync(join(checkout, "generated", "out.txt"), "out\n");
	});

	function atHead(read: readonly string[]): Partial<ProbeOptions> {
		return { head: { checkout, commit: head, read } };
	}

	it("opens with an allowed path inside the checkout", async () => {
		const { sandbox } = passthrough();
		const probe = await Probe.open({ script: "" }, options(sandbox, atHead(["generated"])));
		await probe.close();
	});

	it("refuses a probe whose probe.read copy passes its deadline part-way, and leaves no partial copy", async () => {
		const { sandbox } = passthrough();
		writeFileSync(join(checkout, "generated", "more.txt"), "more\n");
		const start = performance.now();
		const copying = () =>
			left().some((probe) =>
				["out.txt", "more.txt"].some((file) => existsSync(join(scratch, probe, "tree", "generated", file))),
			);
		vi.spyOn(performance, "now").mockImplementation(() => (copying() ? start + probeLimits.read.time + 1 : start));
		try {
			const error = await refusal({ script: "" }, options(sandbox, atHead(["generated"])));
			expect(error).toMatchObject({
				code: "invalidProbe",
				message: `probe.read's copy of generated passes its limit of ${probeLimits.read.time} milliseconds`,
			});
		} finally {
			vi.restoreAllMocks();
		}
		expect(left()).toEqual([]);
	});

	it("copies an allowed path over the tracked tree, keeping its links as written", async () => {
		const { sandbox } = passthrough();
		writeFileSync(join(checkout, "tracked.txt"), "local\n");
		symlinkSync("out.txt", join(checkout, "generated", "link"));
		const probe = await Probe.open({ script: "" }, options(sandbox, atHead(["tracked.txt", "generated"])));
		const tree = probe.policy.read[0]!;
		expect(readFileSync(join(tree, "tracked.txt"), "utf8")).toBe("local\n");
		expect(readlinkSync(join(tree, "generated", "link"))).toBe("out.txt");
		await probe.close();
	});

	it.each([["generated"], ["generated/out.txt"], ["node_modules"]])(
		"refuses %s in probe.read where the head tracks a link on its path, and writes nothing outside",
		async (entry) => {
			const { sandbox } = passthrough();
			const outside = join(scratch, "outside");
			mkdirSync(outside);
			writeFileSync(join(outside, "out.txt"), "canary\n");
			const live = entry.split("/")[0]!;
			rmSync(join(checkout, live), { recursive: true, force: true });
			symlinkSync(outside, join(checkout, live));
			gitIn(checkout, "add", "--all");
			gitIn(checkout, "commit", "--quiet", "-m", "link the allowed path out");
			head = gitIn(checkout, "rev-parse", "HEAD");
			rmSync(join(checkout, live));
			mkdirSync(join(checkout, live));
			writeFileSync(join(checkout, live, "out.txt"), "written by the copy\n");
			const error = await refusal({ script: "" }, options(sandbox, atHead([entry])));
			expect(error).toMatchObject({
				code: "invalidProbe",
				message: `the head's link ${entry.split("/")[0]} leads outside its tree or into its node_modules`,
			});
			expect(readdirSync(outside)).toEqual(["out.txt"]);
			expect(readFileSync(join(outside, "out.txt"), "utf8")).toBe("canary\n");
		},
	);

	// Commits the links `make` writes into the checkout, then removes them from the working tree, so the head holds them
	// and the live checkout does not.
	function headWithLinks(make: (at: string) => readonly string[]): void {
		const made = make(checkout);
		gitIn(checkout, "add", "--all");
		gitIn(checkout, "commit", "--quiet", "-m", "links");
		head = gitIn(checkout, "rev-parse", "HEAD");
		for (const path of made) rmSync(join(checkout, path), { force: true });
	}

	const linkRefusal = (path: string) => ({
		code: "invalidProbe",
		message: `the head's link ${path} leads outside its tree or into its node_modules`,
	});

	it("refuses a head that links a workspace out of its tree, and writes nothing outside", async () => {
		const { sandbox } = passthrough();
		const outside = join(scratch, "outside");
		mkdirSync(outside);
		headWithLinks((at) => {
			symlinkSync(outside, join(at, "foo"));
			return ["foo"];
		});
		mkdirSync(join(checkout, "foo", "node_modules", "only-foo"), { recursive: true });
		mkdirSync(join(checkout, "node_modules"));
		symlinkSync("../foo", join(checkout, "node_modules", "foo"));
		const error = await refusal({ script: "" }, options(sandbox, { head: { checkout, commit: head } }));
		expect(error).toMatchObject(linkRefusal("foo"));
		expect(readdirSync(outside)).toEqual([]);
	});

	it("refuses a head that links a workspace to its own root, and writes nothing into the install", async () => {
		const { sandbox } = passthrough();
		headWithLinks((at) => {
			symlinkSync(".", join(at, "foo"));
			return ["foo"];
		});
		mkdirSync(join(checkout, "foo", "node_modules", "dep"), { recursive: true });
		mkdirSync(join(checkout, "node_modules", "dep"), { recursive: true });
		symlinkSync("../foo", join(checkout, "node_modules", "foo"));
		const error = await refusal({ script: "" }, options(sandbox, { head: { checkout, commit: head } }));
		expect(error).toMatchObject(linkRefusal("foo"));
		expect(readdirSync(join(checkout, "node_modules", "dep"))).toEqual([]);
	});

	it.each([
		["an absolute link out", (at: string) => symlinkSync(join(scratch, "elsewhere"), join(at, "l"))],
		["a dangling link into node_modules", (at: string) => symlinkSync("node_modules/x", join(at, "l"))],
		["a link to node_modules itself", (at: string) => symlinkSync("node_modules", join(at, "l"))],
		[
			"a link that climbs out through a link to the root",
			(at: string) => {
				symlinkSync(".", join(at, "sub"));
				symlinkSync("sub/..", join(at, "l"));
			},
		],
		[
			"a dangling link that climbs out past a missing directory",
			(at: string) => symlinkSync("missing/../..", join(at, "l")),
		],
		[
			"a link loop",
			(at: string) => {
				symlinkSync("m", join(at, "l"));
				symlinkSync("l", join(at, "m"));
			},
		],
		[
			"a dangling link that would climb back inside past a missing directory",
			(at: string) => symlinkSync("missing/../x", join(at, "l")),
		],
		[
			"a link into a loop below the tree's root",
			(at: string) => {
				mkdirSync(join(at, "sub"));
				symlinkSync("n", join(at, "sub", "m"));
				symlinkSync("m", join(at, "sub", "n"));
				symlinkSync("sub/m", join(at, "l"));
			},
		],
	])("refuses a head holding %s", async (_, make) => {
		const { sandbox } = passthrough();
		headWithLinks((at) => {
			make(at);
			return [];
		});
		const error = await refusal({ script: "" }, options(sandbox, atHead([])));
		expect(error.code).toBe("invalidProbe");
		expect(error.message).toMatch(
			/^the head's link (l|m|sub|sub\/m|sub\/n) leads outside its tree or into its node_modules$/,
		);
	});

	it("refuses a head whose link names a component too long to look up", async () => {
		const { sandbox } = passthrough();
		headWithLinks((at) => {
			symlinkSync("x".repeat(300), join(at, "l"));
			return [];
		});
		const error = await refusal({ script: "" }, options(sandbox, atHead([])));
		expect(error.code).toBe("invalidProbe");
		expect(error.message).toMatch(/^the head [0-9a-f]{40} could not be written from .*ENAMETOOLONG/);
	});

	it("opens a head that tracks node_modules as a dangling link inside its tree, and links no install", async () => {
		const { sandbox } = passthrough();
		headWithLinks((at) => {
			symlinkSync("missing", join(at, "node_modules"));
			return ["node_modules"];
		});
		mkdirSync(join(checkout, "node_modules"), { recursive: true });
		const probe = await Probe.open({ script: "" }, options(sandbox, { head: { checkout, commit: head } }));
		expect(probe.policy.read).not.toContain(join(checkout, "node_modules"));
		await probe.close();
	});

	it("links no install, and leaves no node_modules, when probe.read leaves it out", async () => {
		const { sandbox } = passthrough();
		mkdirSync(join(checkout, "node_modules", "dep"), { recursive: true });
		const probe = await Probe.open({ script: "" }, options(sandbox, atHead([])));
		expect(probe.policy.read).not.toContain(join(checkout, "node_modules"));
		expect(existsSync(join(probe.policy.read[0]!, "node_modules"))).toBe(false);
		await probe.close();
	});

	it("refuses an allowed copy holding a link out of the tree, which only the second walk sees", async () => {
		const { sandbox } = passthrough();
		const outside = join(scratch, "outside");
		mkdirSync(outside);
		symlinkSync(outside, join(checkout, "generated", "out"));
		const error = await refusal({ script: "" }, options(sandbox, atHead(["generated"])));
		expect(error).toMatchObject({
			code: "invalidProbe",
			message: "the head's link generated/out leads outside its tree or into its node_modules",
		});
		expect(readdirSync(outside)).toEqual([]);
	});

	it("links the install only for a node_modules entry, and links each entry rather than copying it", async () => {
		const { sandbox } = passthrough();
		mkdirSync(join(checkout, "node_modules", "dep"), { recursive: true });
		const copied = await Probe.open({ script: "" }, options(sandbox, atHead(["generated"])));
		expect(copied.policy.read).not.toContain(join(checkout, "node_modules"));
		await copied.close();
		const linked = await Probe.open({ script: "" }, options(sandbox, atHead(["generated", "node_modules"])));
		expect(lstatSync(join(linked.policy.read[0]!, "node_modules", "dep")).isSymbolicLink()).toBe(true);
		await linked.close();
	});

	it("opens a head whose links stay inside its tree", async () => {
		const { sandbox } = passthrough();
		headWithLinks((at) => {
			mkdirSync(join(at, "real"));
			writeFileSync(join(at, "real", "file.txt"), "inside\n");
			symlinkSync("real/file.txt", join(at, "file"));
			symlinkSync("../real", join(at, "real", "self"));
			symlinkSync("not-yet", join(at, "pending"));
			return [];
		});
		const probe = await Probe.open({ script: "" }, options(sandbox, atHead([])));
		expect(readFileSync(join(probe.policy.read[0]!, "file"), "utf8")).toBe("inside\n");
		await probe.close();
	});

	it("links no install over a node_modules the head tracks", async () => {
		const { sandbox } = passthrough();
		mkdirSync(join(checkout, "node_modules"));
		writeFileSync(join(checkout, "node_modules", "kept.js"), "tracked\n");
		gitIn(checkout, "add", "--all");
		gitIn(checkout, "commit", "--quiet", "-m", "track node_modules");
		head = gitIn(checkout, "rev-parse", "HEAD");
		const probe = await Probe.open({ script: "" }, options(sandbox, { head: { checkout, commit: head } }));
		expect(probe.policy.read).not.toContain(join(checkout, "node_modules"));
		expect(readFileSync(join(probe.policy.read[0]!, "node_modules", "kept.js"), "utf8")).toBe("tracked\n");
		await probe.close();
	});

	it.each([
		["an absolute path", () => "/etc"],
		["a path through ..", () => "generated/../.."],
		[
			"a link that resolves outside the checkout",
			() => {
				symlinkSync(scratch, join(checkout, "out"));
				return "out";
			},
		],
		[
			"a link to a directory beside the checkout",
			() => {
				mkdirSync(join(scratch, "beside"));
				symlinkSync(join(scratch, "beside"), join(checkout, "out"));
				return "out";
			},
		],
		["the checkout itself", () => "."],
	])("refuses %s in probe.read", async (_, entry) => {
		const { sandbox } = passthrough();
		const path = entry();
		const error = await refusal({ script: "" }, options(sandbox, atHead(["generated", path])));
		expect(error).toMatchObject({
			code: "invalidProbe",
			message: `probe.read may name only a relative path inside the checkout, not ${path}`,
		});
		expect(sandbox.open).not.toHaveBeenCalled();
	});
});

describe("Probe.open with pinned tools", () => {
	const tool = (name: string) => `#!/bin/sh\necho pinned ${name}\n`;

	// A source that serves each named tool's script, and `swapped` in place of every tool once `swap` is set.
	function source(): { source: ProbeToolSource & { member: ReturnType<typeof vi.fn> }; swap: () => void } {
		let swapped = false;
		const member = vi.fn(async (name: string) => {
			const bytes = Buffer.from(swapped ? "#!/bin/sh\necho swapped\n" : tool(name));
			return { bytes, digest: createHash("sha256").update(bytes).digest("hex") };
		});
		return {
			source: { has: () => true, member },
			swap: () => {
				swapped = true;
			},
		};
	}

	async function opened(
		names: readonly string[],
		script: string,
		more: Partial<ProbeOptions> = {},
	): Promise<{ policy: ProbePolicy; output: string; scratch: string; removed: boolean }> {
		const { sandbox } = passthrough();
		const tools = await ProbeTools.provision(names, source().source);
		const probe = await Probe.open({ script }, options(sandbox, { tools, ...more }));
		const { policy } = probe;
		const root = dirname(policy.read[0]!);
		try {
			return { policy, output: (await probe.run()).output, scratch: root, removed: false };
		} finally {
			await probe.close();
		}
	}

	it("provisions each name once, reading its source once per distinct name, sorted", async () => {
		const served = source();
		const tools = await ProbeTools.provision(["b-tool", "a-tool", "b-tool"], served.source);
		const digest = (name: string) => createHash("sha256").update(tool(name)).digest("hex");
		expect(tools.tools).toEqual([
			{ name: "a-tool", digest: digest("a-tool") },
			{ name: "b-tool", digest: digest("b-tool") },
		]);
		expect(served.source.member.mock.calls).toEqual([["a-tool"], ["b-tool"]]);
	});

	it("sorts the tools a stored environment records by name", () => {
		const recorded = ["c-tool", "a-tool", "b-tool"].map((name) => ({ name, digest: name }));
		expect(ProbeTools.of(recorded, source().source).tools.map((tool) => tool.name)).toEqual([
			"a-tool",
			"b-tool",
			"c-tool",
		]);
	});

	const shell = (command: string) =>
		`import { execFileSync } from "node:child_process";\nprocess.stdout.write(execFileSync("/bin/sh", ["-c", ${JSON.stringify(command)}], { encoding: "utf8" }));\n`;

	it("runs each tool by name from a read-only copy that a same-named program on PATH does not shadow", async () => {
		const { output } = await opened(["cat", "fake-tool"], shell("fake-tool; cat; command -v cat"));
		const [first, second, found] = output.split("\n");
		expect(first).toBe("pinned fake-tool");
		expect(second).toBe("pinned cat");
		expect(found).toMatch(/\/melian-probe-[A-Za-z0-9]{6}\/tools\/cat$/);
	});

	it("copies each tool at mode 0555 into a directory only its owner may write, and lets the probe read it", async () => {
		const { sandbox, asked } = passthrough();
		const tools = await ProbeTools.provision(["fake-tool"], source().source);
		// Node's stat, since BSD stat on macOS has no -c.
		const modes =
			'import { execFileSync } from "node:child_process";\nimport { statSync } from "node:fs";\nimport { dirname } from "node:path";\nconst path = execFileSync("/bin/sh", ["-c", "command -v fake-tool"], { encoding: "utf8" }).trim();\nfor (const each of [path, dirname(path)]) console.log((statSync(each).mode & 0o777).toString(8));\n';
		const probe = await Probe.open({ script: modes }, options(sandbox, { tools }));
		try {
			const { output } = await probe.run();
			expect(output).toBe("555\n700\n");
			const root = dirname(asked[0]!.policy.read[0]!);
			expect(asked[0]!.policy.read).toContain(join(root, "tools"));
			expect(asked[0]!.policy.write).toEqual([join(root, "run")]);
			expect(readFileSync(join(root, "tools", "fake-tool"), "utf8")).toBe(tool("fake-tool"));
		} finally {
			expect(await probe.close()).toEqual({ removed: true });
		}
		expect(left()).toEqual([]);
	});

	it("removes a scratch holding read-only tools when it runs as a user other than root", async (context) => {
		if (process.getuid?.() === 0) {
			const reason = "root removes a read-only file whatever its directory's mode, so the test proves nothing";
			process.stderr.write(`skipped: ${reason}\n`);
			context.skip(reason);
		}
		const { sandbox } = passthrough();
		const tools = await ProbeTools.provision(["fake-tool"], source().source);
		const probe = await Probe.open({ script: "" }, options(sandbox, { tools }));
		expect(await probe.close()).toEqual({ removed: true });
		expect(left()).toEqual([]);
	});

	it("puts the tools first on PATH, before Node's directory, git's launcher and the system's", async () => {
		const git: ProbeGit = { program: "/usr/bin/git", version: "git version 2", reads: ["/usr/bin/git"] };
		const { sandbox } = passthrough({ git: async () => git });
		const tools = await ProbeTools.provision(["fake-tool"], source().source);
		const probe = await Probe.open(
			{ script: "process.stdout.write(process.env.PATH);\n" },
			options(sandbox, { tools }),
		);
		try {
			const root = dirname(probe.policy.read[0]!);
			expect((await probe.run()).output).toBe(
				[join(root, "tools"), dirname(process.execPath), join(root, "git"), "/usr/bin", "/bin"].join(":"),
			);
		} finally {
			await probe.close();
		}
	});

	it("runs a tool whose name has 64 characters, the longest a probe takes", async () => {
		const name = `t${"a".repeat(63)}`;
		const { output } = await opened([name], shell(name));
		expect(output).toBe(`pinned ${name}\n`);
	});

	it("leaves PATH and the policy as they were with no tools", async () => {
		const plain = await opened([], "process.stdout.write(process.env.PATH);\n");
		expect(plain.output).toBe(`${dirname(process.execPath)}:/usr/bin:/bin`);
		expect(plain.policy.read).not.toContain(join(plain.scratch, "tools"));
	});

	it("refuses a tool whose bytes changed since the review provisioned it, before the sandbox opens", async () => {
		const { sandbox } = passthrough();
		const served = source();
		const tools = await ProbeTools.provision(["fake-tool"], served.source);
		served.swap();
		const error = await refusal({ script: "" }, options(sandbox, { tools }));
		expect(error.code).toBe("toolUnverified");
		expect(error.message).toBe(
			"the pinned tool fake-tool no longer matches the digest the review recorded when it provisioned it",
		);
		expect(sandbox.open).not.toHaveBeenCalled();
		expect(left()).toEqual([]);
	});

	it("refuses a tool its source can no longer read, before the sandbox opens", async () => {
		const { sandbox } = passthrough();
		const served = source();
		const tools = await ProbeTools.provision(["fake-tool"], served.source);
		served.source.member.mockRejectedValue(new Error("the cache entry is gone"));
		const error = await refusal({ script: "" }, options(sandbox, { tools }));
		expect(error).toMatchObject({
			code: "toolUnverified",
			message: "the pinned tool fake-tool could not be read again: the cache entry is gone",
		});
		expect(sandbox.open).not.toHaveBeenCalled();
		expect(left()).toEqual([]);
	});

	it("refuses a head that links out of its tree before it reads any tool", async () => {
		const { sandbox } = passthrough();
		const served = source();
		const tools = await ProbeTools.provision(["fake-tool"], served.source);
		served.swap();
		symlinkSync(join(scratch, "elsewhere"), join(worktree, "l"));
		head = committed();
		served.source.member.mockClear();
		const error = await refusal({ script: "" }, options(sandbox, { tools }));
		expect(error).toMatchObject({
			code: "invalidProbe",
			message: "the head's link l leads outside its tree or into its node_modules",
		});
		expect(served.source.member).not.toHaveBeenCalled();
		expect(sandbox.open).not.toHaveBeenCalled();
	});

	it("copies the tools after the probe's own files, so a file cannot take a tool's place", async () => {
		const { sandbox } = passthrough();
		const served = source();
		const order: string[] = [];
		const tools = await ProbeTools.provision(["fake-tool"], served.source);
		served.source.member.mockImplementation(async (name: string) => {
			const [opening] = left();
			const probeDir = join(scratch, opening!, "probe");
			order.push(
				`tool after ${["fixture.txt", "probe.mjs", "run.mjs"].filter((name) => existsSync(join(probeDir, name))).join(", ")}`,
			);
			const bytes = Buffer.from(tool(name));
			return { bytes, digest: createHash("sha256").update(bytes).digest("hex") };
		});
		sandbox.open.mockImplementation(async () => {
			order.push("open");
		});
		const probe = await Probe.open(
			{ script: "", files: [{ path: "fixture.txt", text: "x" }] },
			options(sandbox, { tools }),
		);
		try {
			const root = dirname(probe.policy.read[0]!);
			expect(order).toEqual(["tool after fixture.txt, probe.mjs, run.mjs", "open"]);
			expect(readFileSync(join(root, "probe", "fixture.txt"), "utf8")).toBe("x");
		} finally {
			await probe.close();
		}
	});

	it.each([
		["a name no manifest could hold", [{ name: "../x", digest: "0".repeat(64) }]],
		["a reserved name", [{ name: "node", digest: "0".repeat(64) }]],
		["a digest that is not SHA-256", [{ name: "fake-tool", digest: "abc" }]],
		["a digest with text before its SHA-256", [{ name: "fake-tool", digest: `x${"0".repeat(64)}` }]],
		["a digest with text after its SHA-256", [{ name: "fake-tool", digest: `${"0".repeat(64)}x` }]],
		[
			"two entries of one name",
			[
				{ name: "a", digest: "0".repeat(64) },
				{ name: "a", digest: "0".repeat(64) },
			],
		],
		[
			"a valid entry beside one with a name no manifest could hold",
			[
				{ name: "fake-tool", digest: "0".repeat(64) },
				{ name: "../x", digest: "0".repeat(64) },
			],
		],
		[
			"a valid entry beside one whose digest is not SHA-256",
			[
				{ name: "fake-tool", digest: "0".repeat(64) },
				{ name: "other-tool", digest: "abc" },
			],
		],
		["nine tools", Array.from({ length: 9 }, (_, i) => ({ name: `t${i}`, digest: "0".repeat(64) }))],
		["a name of 65 characters", [{ name: `t${"a".repeat(64)}`, digest: "0".repeat(64) }]],
	])("refuses %s", async (_, given) => {
		const { sandbox } = passthrough();
		const served = source();
		const error = await refusal({ script: "" }, options(sandbox, { tools: ProbeTools.of(given, served.source) }));
		expect(error).toMatchObject({
			code: "invalidProbe",
			message:
				"a probe takes at most 8 pinned tools, each a distinct manifest name other than node, npm, npx, corepack, git, with its SHA-256",
		});
		expect(served.source.member).not.toHaveBeenCalled();
		expect(sandbox.unavailable).not.toHaveBeenCalled();
	});

	it("refuses a scratch whose path holds a ':', which would split PATH, before it reads a tool", async () => {
		const colon = join(scratch, "a:b");
		mkdirSync(colon);
		process.env.TMPDIR = colon;
		const { sandbox } = passthrough();
		const served = source();
		const tools = await ProbeTools.provision(["fake-tool"], served.source);
		served.source.member.mockClear();
		const error = await refusal({ script: "" }, options(sandbox, { tools }));
		expect(error).toMatchObject({
			code: "sandboxUnavailable",
			message: expect.stringMatching(
				/^the probe's scratch \/.+\/a:b\/melian-probe-\w{6} holds a ':', which would split its PATH$/,
			),
		});
		expect(served.source.member).not.toHaveBeenCalled();
		expect(readdirSync(colon)).toEqual([]);
	});

	it("runs a probe with no tools under a scratch whose path holds a ':', since nothing goes on PATH from it", async () => {
		const colon = join(scratch, "a:b");
		mkdirSync(colon);
		process.env.TMPDIR = colon;
		const { sandbox } = passthrough();
		const probe = await Probe.open({ script: 'console.log("ran");\n' }, options(sandbox));
		try {
			expect((await probe.run()).output).toBe("ran\n");
		} finally {
			expect(await probe.close()).toEqual({ removed: true });
		}
	});

	it("takes eight tools", async () => {
		const names = Array.from({ length: 8 }, (_, i) => `t${i}`);
		const { output } = await opened(names, shell('ls "$(dirname "$(command -v t0)")"'));
		expect(output.trim().split("\n")).toEqual(names);
	});
});

describe("Probe.policy", () => {
	const systems = {
		darwin: [
			"/bin",
			"/sbin",
			"/usr/bin",
			"/usr/sbin",
			"/usr/lib",
			"/usr/libexec",
			"/usr/share",
			"/System",
			"/private/var/select",
		],
		linux: [
			"/bin",
			"/sbin",
			"/lib",
			"/lib32",
			"/lib64",
			"/libx32",
			"/usr/bin",
			"/usr/sbin",
			"/usr/lib",
			"/usr/lib32",
			"/usr/lib64",
			"/usr/libexec",
			"/usr/share",
		],
	};

	it.each([
		["darwin", ["/tmp/claude", "/private/tmp/claude"], "/System"],
		["linux", ["/tmp/claude"], "/usr/lib"],
	] as const)("reads %s's own programs and libraries, each one present", async (platform, denyWrite, system) => {
		const { sandbox } = passthrough({ platform });
		const probe = await Probe.open({ script: "" }, options(sandbox));
		const { policy } = probe;
		await probe.close();
		expect(policy.denyWrite).toEqual(denyWrite);
		// A path the host lacks is left out, so the other system's mark is checked only where it exists.
		if (existsSync(system)) expect(policy.read).toContain(system);
		const before = 1 + nodeReads(process.execPath).length + 3;
		expect(policy.read.slice(before)).toEqual(systems[platform].filter((path) => existsSync(path)));
		expect(policy.read).not.toContain(platform === "linux" ? "/System" : "/lib64");
	});
});

describe("nodeReads", () => {
	// Builds a node binary at `prefix/bin/node`, optionally with `prefix/lib/node_modules`, and returns its path.
	function install(prefix: string, modules = false): string {
		mkdirSync(join(prefix, "bin"), { recursive: true });
		writeFileSync(join(prefix, "bin", "node"), "");
		if (modules) mkdirSync(join(prefix, "lib", "node_modules"), { recursive: true });
		return join(prefix, "bin", "node");
	}

	it.each([
		["an nvm version", ".nvm/versions/node/v24.18.0"],
		["a node- tarball", "node-v24.0.0-linux-x64"],
		["a directory named node", "opt/node"],
		["a version under a node directory", "Cellar/node/24.10.0"],
		["a v-prefixed version under a node directory", "Cellar/node/v24.10.0"],
	])("grants %s whole", (_, relative) => {
		const prefix = join(scratch, relative);
		expect(nodeReads(install(prefix, true))).toEqual([prefix]);
	});

	it.each([
		["a shared prefix such as /usr", "usr"],
		["a version not under a node directory", "tools/24.10.0"],
		["a name that only contains node", "xnode-1"],
		["a name that starts nodejs", "nodejs"],
		["a version-like name that is not one", "Cellar/node/a24.1.0"],
	])("grants %s its binary and module directory alone", (_, relative) => {
		const prefix = join(scratch, relative);
		const node = install(prefix, true);
		expect(nodeReads(node)).toEqual([node, join(prefix, "lib", "node_modules")]);
	});

	it("leaves out a module directory that does not exist", () => {
		const node = install(join(scratch, "usr"));
		expect(nodeReads(node)).toEqual([node]);
	});

	it("grants the host's own nvm node its prefix", () => {
		const real = realpathSync(process.execPath);
		if (real.includes(`${sep}.nvm${sep}`)) expect(nodeReads(real)).toEqual([dirname(dirname(real))]);
	});
});

describe("copyReads", () => {
	let source: string;
	let tree: string;
	const limits = { entries: 1_000, bytes: 1_000, time: 1_000 };

	// `d` holds three entries and seven bytes: the directory, a file of three bytes and one of four.
	beforeEach(() => {
		source = join(scratch, "source");
		tree = join(scratch, "tree");
		mkdirSync(join(source, "d"), { recursive: true });
		mkdirSync(tree);
		writeFileSync(join(source, "d", "a"), "aaa");
		writeFileSync(join(source, "d", "b"), "bbbb");
	});

	const copy = (bounds: Partial<typeof limits>, now?: () => number, entries = ["d"]) =>
		copyReads(
			entries.map((entry) => [entry, join(source, entry)] as const),
			tree,
			{ ...limits, ...bounds },
			now,
		);
	const copied = () => readdirSync(join(tree, "d")).sort();

	it("bounds what probe.read copies in by the limits the probe runs within", () => {
		expect(probeLimits.read).toEqual({ entries: 50_000, bytes: 536_870_912, time: 60_000 });
	});

	it("copies an entry at its limit of entries and refuses one past it", async () => {
		await copy({ entries: 3 });
		expect(copied()).toEqual(["a", "b"]);
		rmSync(join(tree, "d"), { recursive: true });
		await expect(copy({ entries: 2 })).rejects.toEqual(
			new ProbeError("invalidProbe", "probe.read's copy of d passes its limit of 2 entries"),
		);
	});

	it("copies an entry at its limit of bytes and refuses one past it", async () => {
		await copy({ bytes: 7 });
		expect(copied()).toEqual(["a", "b"]);
		rmSync(join(tree, "d"), { recursive: true });
		await expect(copy({ bytes: 6 })).rejects.toEqual(
			new ProbeError("invalidProbe", "probe.read's copy of d passes its limit of 6 bytes"),
		);
	});

	it("counts the limits across every entry, not each alone", async () => {
		mkdirSync(join(source, "e"));
		writeFileSync(join(source, "e", "c"), "c");
		await expect(copy({ entries: 4 }, undefined, ["d", "e"])).rejects.toEqual(
			new ProbeError("invalidProbe", "probe.read's copy of e passes its limit of 4 entries"),
		);
		await expect(copy({ bytes: 7 }, undefined, ["d", "e"])).rejects.toEqual(
			new ProbeError("invalidProbe", "probe.read's copy of e passes its limit of 7 bytes"),
		);
	});

	it("copies files, directories and links", async () => {
		symlinkSync("a", join(source, "d", "link"));
		await copy({});
		expect(copied()).toEqual(["a", "b", "link"]);
		expect(readlinkSync(join(tree, "d", "link"))).toBe("a");
	});

	it("refuses a FIFO in probe.read, naming the reviewer's path", async () => {
		execFileSync("mkfifo", [join(source, "d", "pipe")]);
		await expect(copy({})).rejects.toEqual(
			new ProbeError(
				"invalidProbe",
				`probe.read's copy of d meets ${join(source, "d", "pipe")}, which is not a file, directory or link`,
			),
		);
	});

	it("refuses a socket in probe.read", { tags: ["needs-local-sockets"] }, async () => {
		const server = createServer();
		await new Promise<void>((done) => server.listen(join(source, "d", "socket"), done));
		try {
			await expect(copy({})).rejects.toEqual(
				new ProbeError(
					"invalidProbe",
					`probe.read's copy of d meets ${join(source, "d", "socket")}, which is not a file, directory or link`,
				),
			);
		} finally {
			await new Promise((done) => server.close(done));
		}
	});

	// The clock reads the start until the copy has begun, so the deadline falls part-way.
	const clock = (late: number) => () => (existsSync(join(tree, "d")) ? 5_000 + late : 5_000);

	it("copies at its deadline and refuses part-way once the deadline has passed", async () => {
		await copy({ time: 1_000 }, clock(1_000));
		expect(copied()).toEqual(["a", "b"]);
		rmSync(join(tree, "d"), { recursive: true });
		await expect(copy({ time: 1_000 }, clock(1_001))).rejects.toEqual(
			new ProbeError("invalidProbe", "probe.read's copy of d passes its limit of 1000 milliseconds"),
		);
		expect(copied()).toEqual([]);
	});

	it("refuses a copy whose last entry finished past its deadline", async () => {
		const done = () => ["a", "b"].every((file) => existsSync(join(tree, "d", file)));
		await expect(copy({ time: 1_000 }, () => (done() ? 6_001 : 5_000))).rejects.toEqual(
			new ProbeError("invalidProbe", "probe.read's copy of d passes its limit of 1000 milliseconds"),
		);
	});
});

describe("withBound", () => {
	it("rejects with a ProbeError when the work does not settle in time", async () => {
		await expect(withBound(new Promise(() => {}), 20, "the sandbox did not wrap the probe")).rejects.toMatchObject({
			code: "sandboxUnavailable",
			message: "the sandbox did not wrap the probe within 0.02s",
		});
	});

	it("passes a value and a rejection straight through when they settle in time", async () => {
		await expect(withBound(Promise.resolve(7), 1000, "x")).resolves.toBe(7);
		await expect(withBound(Promise.reject(new Error("boom")), 1000, "x")).rejects.toThrow("boom");
	});
});

describe("completeUtf8", () => {
	const at = (...bytes: number[]) => completeUtf8(Buffer.from(bytes));
	it.each([
		["ASCII", [0x61, 0x62], 2],
		["a whole two-byte character", [0xc3, 0xa9], 2],
		["half a two-byte character", [0x61, 0xc3], 1],
		["a whole three-byte character", [0xe2, 0x82, 0xac], 3],
		["one byte of three", [0xe2], 0],
		["two bytes of three", [0x61, 0xe2, 0x82], 1],
		["a whole four-byte character", [0xf0, 0x9f, 0x98, 0x80], 4],
		["three bytes of four", [0xf0, 0x9f, 0x98], 0],
		["continuation bytes alone", [0x80, 0x80], 2],
		["an invalid lead byte", [0x61, 0xff, 0x80], 3],
		["nothing", [], 0],
	])("keeps %s", (_, bytes, length) => {
		expect(at(...bytes)).toBe(length);
	});
});

describe("relaxScratch", () => {
	const descriptors = () => readdirSync("/dev/fd").length;

	// Builds a scratch with the fixed directories close() may touch, and returns its root.
	function scratchTree(): string {
		const root = mkdtempSync(join(scratch, "scratch-"));
		for (const relative of ["probe", "run/home", "run/tmp", "tools"])
			mkdirSync(join(root, relative), { recursive: true });
		return root;
	}

	it("makes each fixed directory writable through a descriptor, and closes what it opened", async () => {
		const root = scratchTree();
		for (const relative of ["", "probe", "run", "run/home", "run/tmp", "tools"])
			chmodSync(join(root, relative), 0o500);
		const before = descriptors();
		await relaxScratch(root);
		expect(descriptors()).toBe(before);
		for (const relative of ["", "probe", "run", "run/home", "run/tmp", "tools"])
			expect(statSync(join(root, relative)).mode & 0o777, relative).toBe(0o700);
		rmSync(root, { recursive: true });
		expect(existsSync(root)).toBe(false);
	});

	it("does not follow a symlink swapped for a fixed directory", async () => {
		const root = scratchTree();
		const outside = join(scratch, "outside");
		mkdirSync(join(outside, "deeper"), { recursive: true });
		chmodSync(outside, 0o755);
		chmodSync(join(outside, "deeper"), 0o755);
		rmSync(join(root, "run", "home"), { recursive: true });
		symlinkSync(outside, join(root, "run", "home"));
		await relaxScratch(root);
		expect(statSync(outside).mode & 0o777).toBe(0o755);
		expect(statSync(join(outside, "deeper")).mode & 0o777).toBe(0o755);
	});

	it("does not touch anything deeper than the fixed directories, which rm and close() report as a leftover", async () => {
		const root = scratchTree();
		const locked = join(root, "run", "tmp", "locked");
		mkdirSync(locked);
		chmodSync(locked, 0);
		await relaxScratch(root);
		// A directory the probe locked deeper inside run is left as it was; cleanup never recurses by path into it.
		expect(statSync(locked).mode & 0o777).toBe(0);
		chmodSync(locked, 0o700);
		rmSync(root, { recursive: true });
	});
});

describe("Probe.run", () => {
	async function ran(script: string, more: Partial<ProbeOptions> = {}) {
		const { sandbox, asked } = passthrough();
		const probe = await Probe.open({ script }, options(sandbox, more));
		try {
			return { result: await probe.run(), asked, sandbox };
		} finally {
			await probe.close();
		}
	}

	it("runs the script in the head's tree with a scratch home and temporary directory and no other variable", async () => {
		writeFileSync(join(worktree, "marker"), "here");
		head = committed();
		process.env.MELIAN_PROBE_SECRET = "secret";
		try {
			const { result, asked, sandbox } = await ran(`
import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
writeFileSync(process.env.HOME + "/written", "x");
console.log(JSON.stringify({ marker: readFileSync("marker", "utf8"), home: process.env.HOME, tmp: tmpdir(), keys: Object.keys(process.env).sort() }));
`);
			expect(result.exitCode, result.output).toBe(0);
			const seen = JSON.parse(result.output) as { marker: string; home: string; tmp: string; keys: string[] };
			const root = dirname(asked[0]!.policy.write[0]!);
			expect(seen.marker).toBe("here");
			expect(seen.home).toBe(join(root, "run", "home"));
			expect(seen.tmp).toBe(join(root, "run", "tmp"));
			// bash adds PWD, SHLVL and _ to what the probe is given, and macOS adds __CF_USER_TEXT_ENCODING.
			const added = ["PWD", "SHLVL", "_", "OLDPWD", "__CF_USER_TEXT_ENCODING"];
			expect(seen.keys.filter((key) => !added.includes(key))).toEqual(
				["HOME", "LANG", "PATH", "TMPDIR"].filter((key) => key !== "LANG" || process.env.LANG !== undefined),
			);
			expect(sandbox.cleanup).toHaveBeenCalledOnce();
		} finally {
			delete process.env.MELIAN_PROBE_SECRET;
		}
	});

	it("returns the exit code and output, uncut and in time", async () => {
		const { result } = await ran(`process.stdout.write("out\\n"); process.stderr.write("err\\n"); process.exit(3);`);
		expect(result).toStrictEqual({
			exitCode: 3,
			signal: null,
			output: "out\nerr\n",
			truncated: false,
			timedOut: false,
		});
	});

	it("passes on a failure to stop the probe's processes", async () => {
		const wait = ProbeProcess.prototype.wait;
		const failed = vi.spyOn(ProbeProcess.prototype, "wait").mockImplementation(async function (this: ProbeProcess) {
			return { ...(await wait.call(this)), error: "ps failed" };
		});
		try {
			const { result } = await ran(`process.exit(0);`);
			expect(result).toStrictEqual({
				exitCode: 0,
				signal: null,
				output: "",
				truncated: false,
				timedOut: false,
				error: "ps failed",
			});
		} finally {
			failed.mockRestore();
		}
	});

	it("runs from a scratch whose path holds a quote", async () => {
		const quoted = join(scratch, "it's here");
		mkdirSync(quoted);
		process.env.TMPDIR = quoted;
		const { result, asked } = await ran(`console.log(process.cwd());`);
		const root = dirname(asked[0]!.policy.write[0]!);
		expect(root.startsWith(`${quoted}/`)).toBe(true);
		expect(result).toMatchObject({ exitCode: 0, output: `${join(root, "tree")}\n` });
	});

	it("leaves no timer behind once the probe has ended", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		try {
			await ran(`process.exit(0);`, { timeout: 60_000 });
			expect(vi.getTimerCount()).toBe(0);
		} finally {
			vi.useRealTimers();
		}
	});

	it("cuts truncated output at a code-point boundary, not mid-character", async () => {
		// "\u20ac" is three bytes; with room for one, no whole character fits, so the output is empty, not a replacement char.
		const one = await ran('process.stdout.write("\u20ac");', { outputLimit: 1 });
		expect(one.result).toMatchObject({ output: "", truncated: true });
		// With room for two characters of a three-character run, the third is dropped whole rather than split.
		const two = await ran('process.stdout.write("\u20ac\u20ac\u20ac");', { outputLimit: 7 });
		expect(two.result).toMatchObject({ output: "\u20ac\u20ac", truncated: true });
	});

	it("keeps output at its limit whole and cuts one byte past it", async () => {
		const at = await ran(`process.stdout.write("x".repeat(100));`, { outputLimit: 100 });
		expect(at.result).toMatchObject({ output: "x".repeat(100), truncated: false });
		const past = await ran(`process.stdout.write("x".repeat(101));`, { outputLimit: 100 });
		expect(past.result).toMatchObject({ output: "x".repeat(100), truncated: true });
	});

	it("ends a probe that runs past its time limit", { timeout: 30_000 }, async () => {
		const began = Date.now();
		const { result } = await ran(`console.log("started"); setInterval(() => {}, 1000);`, { timeout: 1_000 });
		expect(result).toMatchObject({ timedOut: true, truncated: false, output: "started\n" });
		expect(result.exitCode).not.toBe(0);
		expect(Date.now() - began).toBeLessThan(15_000);
	});

	it("refuses a second run while one runs, and any run after close", async () => {
		const { sandbox } = passthrough();
		const probe = await Probe.open({ script: "setTimeout(() => {}, 300);" }, options(sandbox));
		const first = probe.run();
		await expect(probe.run()).rejects.toMatchObject({ code: "invalidProbe" });
		await first;
		expect((await probe.run()).exitCode).toBe(0);
		expect(await probe.close()).toEqual({ removed: true });
		// A second close does nothing and still reports the scratch as removed.
		expect(await probe.close()).toEqual({ removed: true });
		expect(sandbox.close).toHaveBeenCalledOnce();
		await expect(probe.run()).rejects.toMatchObject({ code: "closed" });
	});

	it("refuses a run whose probe deletes the marker its runner left", async () => {
		const { sandbox } = passthrough();
		const probe = await Probe.open(
			{ script: 'import { rmSync } from "node:fs";\nrmSync(new URL("../run/started", import.meta.url));\n' },
			options(sandbox),
		);
		try {
			await expect(probe.run()).rejects.toMatchObject({
				code: "sandboxUnavailable",
				message: "the probe never started: its sandbox exited 0",
			});
		} finally {
			await probe.close();
		}
	});

	it.each([
		["imports a module that is not there", 'import "./missing.mjs";\n', "ERR_MODULE_NOT_FOUND"],
		["does not parse", "const = 1;\n", "SyntaxError"],
	])("reads a probe that %s as its own failure, after its runner started", async (_, script, error) => {
		const { sandbox } = passthrough();
		const probe = await Probe.open({ script }, options(sandbox));
		try {
			const result = await probe.run();
			expect([result.exitCode, result.timedOut, result.truncated]).toEqual([1, false, false]);
			expect(result.output).toContain(error);
		} finally {
			await probe.close();
		}
	});

	// The run keeps the last 256 bytes of fd 3, so a record whose opening newline falls before them is no record.
	it.each([
		["at", 230, { exitCode: 3, signal: null }],
		["one past", 231, { exitCode: null, signal: null }],
	])("reads a record %s the 256 bytes a run keeps of fd 3", async (_, pad, expected) => {
		const { sandbox } = passthrough({
			wrap: (async (_command: string, policy: ProbePolicy) => [
				"/bin/sh",
				"-c",
				`: > '${policy.write[0]}/started'; printf '\\n%${pad}s%s\\n' '' '{"code":3,"signal":null}' >&3; exit 3`,
			]) as never,
		});
		const probe = await Probe.open({ script: "" }, options(sandbox));
		try {
			const result = await probe.run();
			expect({ exitCode: result.exitCode, signal: result.signal }).toEqual(expected);
		} finally {
			await probe.close();
		}
	});

	it("reads a short record after a long prefix on fd 3", async () => {
		const { sandbox } = passthrough({
			wrap: (async (_command: string, policy: ProbePolicy) => [
				"/bin/sh",
				"-c",
				`: > '${policy.write[0]}/started'; printf '%4000s\\n%s\\n' '' '{"code":3,"signal":null}' >&3; exit 3`,
			]) as never,
		});
		const probe = await Probe.open({ script: "" }, options(sandbox));
		try {
			expect((await probe.run()).exitCode).toBe(3);
		} finally {
			await probe.close();
		}
	});

	it("refuses a run whose sandbox exits before its runner starts, though an earlier run of the probe started", async () => {
		let runs = 0;
		const { sandbox } = passthrough({
			wrap: (async (command: string) => ["/bin/bash", "-c", ++runs === 1 ? command : "exit 1"]) as never,
		});
		const probe = await Probe.open({ script: "" }, options(sandbox));
		try {
			expect((await probe.run()).exitCode).toBe(0);
			await expect(probe.run()).rejects.toMatchObject({
				code: "sandboxUnavailable",
				message: "the probe never started: its sandbox exited 1",
			});
		} finally {
			await probe.close();
		}
	});

	it.each([
		["settles", true],
		["never settles", false],
	])("holds the sandbox's session at close while a wrap past the setup bound %s", async (_, settles) => {
		const order: string[] = [];
		let settle!: (argv: never) => void;
		const { sandbox } = passthrough({
			wrap: () =>
				new Promise<never>((resolve) => {
					settle = resolve;
				}),
		});
		sandbox.cleanup.mockImplementation(() => order.push("cleanup"));
		sandbox.close.mockImplementation(async () => {
			order.push("close");
		});
		const probe = await Probe.open({ script: "" }, options(sandbox));
		vi.useFakeTimers({ toFake: ["setTimeout"] });
		try {
			const refused = expect(probe.run()).rejects.toMatchObject({ code: "sandboxUnavailable" });
			await vi.advanceTimersByTimeAsync(probeLimits.setup);
			await refused;
			let closed = false;
			const closing = probe.close().finally(() => {
				closed = true;
			});
			// Real time, since only setTimeout is faked: an unwaited close removes its scratch in a few milliseconds.
			for (const began = Date.now(); Date.now() - began < 200; )
				await new Promise((resolve) => setImmediate(resolve));
			expect({ closed, order }).toEqual({ closed: false, order: [] });
			if (settles) settle(["/bin/true"] as never);
			else await vi.advanceTimersByTimeAsync(probeLimits.setup);
			expect(await closing).toEqual({ removed: true });
		} finally {
			vi.useRealTimers();
		}
		expect(order).toEqual(settles ? ["cleanup", "close"] : []);
	});

	it("keeps the run's own failure when its wait and its final stop both fail", async () => {
		const { sandbox } = passthrough();
		const probe = await Probe.open({ script: "" }, options(sandbox));
		const wait = vi.spyOn(ProbeProcess.prototype, "wait").mockRejectedValue(new Error("wait failed"));
		const stop = vi.spyOn(ProbeProcess.prototype, "stop").mockRejectedValue(new Error("ps failed"));
		try {
			await expect(probe.run()).rejects.toThrow("wait failed");
		} finally {
			wait.mockRestore();
			stop.mockRestore();
			await probe.close();
		}
	});

	it("bounds the probe's CPU time in whole seconds of its backstop", async () => {
		const { sandbox, asked } = passthrough();
		const probe = await Probe.open({ script: "" }, options(sandbox, { timeout: 2_000 }));
		await probe.run();
		await probe.close();
		const seconds = Number(/ulimit -t (\d+) /.exec(asked[0]!.command)?.[1]);
		expect(seconds).toBeGreaterThanOrEqual(2);
		expect(seconds).toBeLessThanOrEqual(probeLimits.timeout.max / 1000);
	});

	it("starts the runner under Node, as the sandbox's last command", async () => {
		const { sandbox, asked } = passthrough();
		const probe = await Probe.open({ script: "" }, options(sandbox));
		const root = dirname(probe.policy.write[0]!);
		await probe.run();
		await probe.close();
		expect(asked[0]!.command).toMatch(
			new RegExp(` && exec '[^']+' '${join(root, "probe", "run.mjs").replaceAll(".", "\\.")}'$`),
		);
	});

	it("runs the watchdog, and leaves its marker, before the probe's first statement", async () => {
		const { sandbox } = passthrough();
		const probe = await Probe.open(
			{
				script:
					'import { existsSync } from "node:fs";\nconsole.log(existsSync(new URL("../run/started", import.meta.url)));\n',
			},
			options(sandbox),
		);
		try {
			const result = await probe.run();
			expect([result.exitCode, result.output]).toEqual([0, "true\n"]);
		} finally {
			await probe.close();
		}
	});

	it("cuts output that crosses its limit over several chunks", async () => {
		const { sandbox } = passthrough();
		const probe = await Probe.open(
			{
				script:
					'for (let i = 0; i < 5; i++) { process.stdout.write("x".repeat(1000)); await new Promise((resolve) => setTimeout(resolve, 50)); }',
			},
			options(sandbox, { outputLimit: 2_500 }),
		);
		const result = await probe.run();
		await probe.close();
		expect(result).toMatchObject({ output: "x".repeat(2_500), truncated: true });
	});

	it("keeps a settled run's result when the final stop fails, and still releases the sandbox", async () => {
		const { sandbox } = passthrough();
		const probe = await Probe.open({ script: "process.exit(3);" }, options(sandbox));
		const stop = vi.spyOn(ProbeProcess.prototype, "stop").mockRejectedValue(new Error("ps failed"));
		try {
			expect(await probe.run()).toMatchObject({ exitCode: 3, timedOut: false, error: "ps failed" });
			expect(sandbox.cleanup).toHaveBeenCalledOnce();
			expect((await probe.run()).exitCode).toBe(3);
		} finally {
			stop.mockRestore();
			await probe.close();
		}
	});

	it("refuses to run when the sandbox refuses the wrap, and runs nothing", async () => {
		const { sandbox } = passthrough({
			wrap: async () => {
				throw new Error("profile too long");
			},
		});
		const probe = await Probe.open({ script: "" }, options(sandbox));
		await expect(probe.run()).rejects.toMatchObject({
			code: "sandboxUnavailable",
			message: "the sandbox refused the probe: Error: profile too long",
			cause: new Error("profile too long"),
		});
		// sandbox-runtime releases a wrap that threw itself; a second release would take a running sandbox's mount points.
		expect(sandbox.cleanup).not.toHaveBeenCalled();
		await probe.close();
	});

	it.each([
		["resolves", 1],
		["rejects", 0],
	])(
		"releases a wrap that %s after the setup bound only once it settles, and only if it succeeded",
		async (_, releases) => {
			let settle!: { resolve: (argv: never) => void; reject: (error: Error) => void };
			const { sandbox } = passthrough({
				wrap: () =>
					new Promise<never>((resolve, reject) => {
						settle = { resolve, reject };
					}),
			});
			const probe = await Probe.open({ script: "" }, options(sandbox));
			vi.useFakeTimers({ toFake: ["setTimeout"] });
			try {
				const refused = expect(probe.run()).rejects.toMatchObject({
					code: "sandboxUnavailable",
					message: "the sandbox did not wrap the probe within 120s",
				});
				await vi.advanceTimersByTimeAsync(probeLimits.setup);
				await refused;
			} finally {
				vi.useRealTimers();
			}
			expect(sandbox.cleanup).not.toHaveBeenCalled();
			if (releases === 1) settle.resolve(["/bin/true"] as never);
			else settle.reject(new Error("late"));
			await new Promise((resolve) => setTimeout(resolve, 20));
			expect(sandbox.cleanup).toHaveBeenCalledTimes(releases);
			await probe.close();
		},
	);

	it("removes a scratch whose only restrictive directories are the fixed ones", async () => {
		const { sandbox } = passthrough();
		const probe = await Probe.open(
			{
				script: `import { chmodSync } from "node:fs"; import { tmpdir } from "node:os"; chmodSync(tmpdir(), 0o500); chmodSync(process.env.HOME, 0o500);`,
			},
			options(sandbox),
		);
		const root = dirname(probe.policy.write[0]!);
		expect((await probe.run()).exitCode).toBe(0);
		expect(await probe.close()).toEqual({ removed: true });
		expect(existsSync(root)).toBe(false);
	});

	it("leaves the scratch and reports it when the probe locked a directory cleanup must not touch", async ({
		skip,
	}) => {
		if (process.getuid?.() === 0) {
			const reason = "root's rm removes a mode-0 directory, so no lock can block cleanup as root";
			process.stderr.write(`skipped: ${reason}\n`);
			skip(reason);
		}
		const { sandbox } = passthrough();
		const probe = await Probe.open(
			{
				script: `import { chmodSync, mkdirSync } from "node:fs"; import { tmpdir } from "node:os"; mkdirSync(tmpdir() + "/locked/inner", { recursive: true }); chmodSync(tmpdir() + "/locked/inner", 0); chmodSync(tmpdir() + "/locked", 0);`,
			},
			options(sandbox),
		);
		const root = dirname(probe.policy.write[0]!);
		expect((await probe.run()).exitCode).toBe(0);
		const cleanup = await probe.close();
		expect(cleanup).toMatchObject({ removed: false, leftover: root, reason: expect.stringMatching(/^E[A-Z]+: /) });
		expect(existsSync(root)).toBe(true);
		expect(sandbox.close).toHaveBeenCalledOnce();
		// The leftover is the test's to remove.
		chmodSync(join(root, "run", "tmp", "locked"), 0o700);
		chmodSync(join(root, "run", "tmp", "locked", "inner"), 0o700);
		rmSync(root, { recursive: true, force: true });
	});
});

describe("Probe.availability", () => {
	it("says why a probe cannot run", async () => {
		expect(await Probe.availability(passthrough({ unavailable: "no bubblewrap" }).sandbox)).toEqual({
			available: false,
			reason: "no bubblewrap",
		});
	});

	it("runs an empty probe and reports how it ended", async () => {
		const { sandbox, asked } = passthrough();
		expect(await Probe.availability(sandbox)).toEqual({ available: true });
		expect(asked).toHaveLength(1);
		expect(sandbox.close).toHaveBeenCalledOnce();
		const recorded = (ending: string) => `printf '\\n%s\\n' '${ending}' >&3`;
		const failing = passthrough({
			wrap: async () => ["/bin/sh", "-c", `echo broken; ${recorded('{"code":4,"signal":null}')}; exit 4`] as never,
		});
		expect(await Probe.availability(failing.sandbox)).toEqual({
			available: false,
			reason: "the probe never started: its sandbox exited 4: broken",
		});
		const silent = passthrough({ wrap: async () => ["/bin/sh", "-c", "exit 5"] as never });
		expect(await Probe.availability(silent.sandbox)).toEqual({
			available: false,
			reason: "the probe never started: its sandbox exited 5",
		});
		// A probe that started leaves the watchdog's marker, and then its runner's record says how it ended.
		const started = (policy: ProbePolicy) => `: > '${policy.write[0]}/started'`;
		const exited = passthrough({
			wrap: async (_command, policy) =>
				["/bin/sh", "-c", `${started(policy)}; ${recorded('{"code":5,"signal":null}')}; exit 5`] as never,
		});
		expect(await Probe.availability(exited.sandbox)).toEqual({ available: false, reason: "an empty probe exited 5" });
		const killed = passthrough({
			wrap: async (_command, policy) =>
				["/bin/sh", "-c", `${started(policy)}; ${recorded('{"code":null,"signal":"SIGKILL"}')}; exit 1`] as never,
		});
		expect(await Probe.availability(killed.sandbox)).toEqual({
			available: false,
			reason: "an empty probe was ended by SIGKILL",
		});
		const unrecorded = passthrough({
			wrap: async (_command, policy) => ["/bin/sh", "-c", `${started(policy)}; echo broken; exit 4`] as never,
		});
		expect(await Probe.availability(unrecorded.sandbox)).toEqual({
			available: false,
			reason: "an empty probe ended with no record of how: broken",
		});
		expect(left()).toEqual([]);
	});

	it("is unavailable where an empty probe exits 0 but its teardown fails", async () => {
		const stop = vi.spyOn(ProbeProcess.prototype, "stop").mockRejectedValue(new Error("ps failed"));
		try {
			expect(await Probe.availability(passthrough().sandbox)).toEqual({
				available: false,
				reason: "stopping an empty probe's processes failed: ps failed",
			});
		} finally {
			stop.mockRestore();
		}
		const close = vi
			.spyOn(Probe.prototype, "close")
			.mockResolvedValue({ removed: false, leftover: "/tmp/melian-probe-x", reason: "EPERM: rmdir" });
		try {
			expect(await Probe.availability(passthrough().sandbox)).toEqual({
				available: false,
				reason: "an empty probe's scratch could not be removed: EPERM: rmdir",
			});
		} finally {
			close.mockRestore();
		}
	});
});

describe("RuntimeSandbox", () => {
	function runtime(
		answers: {
			supported?: boolean;
			errors?: string[];
			warnings?: string[];
			initialize?: () => Promise<void>;
			reset?: () => Promise<void>;
			socket?: string;
		} = {},
	) {
		const calls: unknown[][] = [];
		const fake = {
			isSupportedPlatform: () => {
				calls.push(["isSupportedPlatform"]);
				return answers.supported ?? true;
			},
			checkDependencies: () => {
				calls.push(["checkDependencies"]);
				return { errors: answers.errors ?? [], warnings: answers.warnings ?? [] };
			},
			initialize: async (config: unknown) => {
				calls.push(["initialize", config]);
				await answers.initialize?.();
			},
			getLinuxHttpSocketPath: () => answers.socket,
			registerCommandNetworkLists: (...args: unknown[]) => {
				calls.push(["registerCommandNetworkLists", ...args]);
			},
			unregisterCommandNetworkLists: (...args: unknown[]) => {
				calls.push(["unregisterCommandNetworkLists", ...args]);
			},
			wrapWithSandboxArgv: async (...args: unknown[]) => {
				calls.push(["wrapWithSandboxArgv", ...args]);
				return { argv: ["wrapped"], env: {} };
			},
			cleanupAfterCommand: () => {
				calls.push(["cleanupAfterCommand"]);
			},
			reset: async () => {
				calls.push(["reset"]);
				await answers.reset?.();
			},
		} as unknown as SandboxRuntime;
		return { fake, calls, names: () => calls.map(([name]) => name) };
	}

	it("runs on macOS and Linux alone, and asks sandbox-runtime nothing elsewhere", () => {
		const { fake, calls } = runtime();
		expect(new RuntimeSandbox(fake, "win32").unavailable()).toBe("probes run on macOS and Linux, not win32");
		expect(calls).toEqual([]);
		expect(new RuntimeSandbox(fake, "darwin").platform).toBe("darwin");
		expect(new RuntimeSandbox(fake, "linux", "/usr/bin/unshare").platform).toBe("linux");
	});

	it("finds git for its own platform, through the host it was given", async () => {
		const asked: string[] = [];
		const ask = async (file: string, args: readonly string[]) => {
			asked.push([file, ...args].join(" "));
			throw new Error("no developer tools");
		};
		expect(await new RuntimeSandbox(runtime().fake, "linux", "/usr/bin/unshare", ask).git()).toEqual({ reads: [] });
		expect(await new RuntimeSandbox(runtime().fake, "darwin", null, ask).git()).toEqual({
			unavailable: "git cannot be found for a probe: no developer tools",
		});
		expect(asked).toEqual(["xcode-select -p"]);
	});

	it("refuses Linux without unshare, before asking sandbox-runtime, and never needs it on macOS", () => {
		const linux = runtime();
		expect(new RuntimeSandbox(linux.fake, "linux", null).unavailable()).toBe(
			"util-linux's unshare is not installed, so a probe would share the host's IPC namespace",
		);
		expect(linux.names()).toEqual(["isSupportedPlatform"]);
		const mac = runtime();
		expect(new RuntimeSandbox(mac.fake, "darwin", null).unavailable()).toBeUndefined();
		expect(new RuntimeSandbox(runtime().fake, "linux", "/usr/bin/unshare").unavailable()).toBeUndefined();
	});

	it("starts bubblewrap in an IPC namespace of its own on Linux alone, and never wraps without unshare", async () => {
		const policy = { read: [], deny: ["/"], denyGlobs: [], write: [], denyWrite: [] };
		expect(await new RuntimeSandbox(runtime().fake, "darwin", "/usr/bin/unshare").wrap("true", policy)).toEqual([
			"wrapped",
		]);
		expect(await new RuntimeSandbox(runtime().fake, "linux", "/bin/unshare").wrap("true", policy)).toEqual([
			"/bin/unshare",
			"--user",
			"--map-current-user",
			"--ipc",
			"--",
			"wrapped",
		]);
		await expect(new RuntimeSandbox(runtime().fake, "linux", null).wrap("true", policy)).rejects.toThrow(
			"util-linux's unshare is not installed",
		);
	});

	it("says what sandbox-runtime lacks here, and refuses a warning that weakens confinement", () => {
		expect(new RuntimeSandbox(runtime({ supported: false }).fake, "linux").unavailable()).toBe(
			"sandbox-runtime does not support this platform",
		);
		const missing = runtime({ errors: ["bubblewrap (bwrap) not installed", "socat not found"] });
		expect(new RuntimeSandbox(missing.fake, "linux", "/usr/bin/unshare").unavailable()).toBe(
			"sandbox-runtime cannot run here: bubblewrap (bwrap) not installed; socat not found",
		);
		// A missing seccomp helper leaves unix sockets unrestricted; 0.0.81 reports it only as a warning.
		const weak = runtime({ warnings: ["seccomp not available - unix socket access not restricted"] });
		expect(new RuntimeSandbox(weak.fake, "linux", "/usr/bin/unshare").unavailable()).toBe(
			"sandbox-runtime cannot run here: seccomp not available - unix socket access not restricted",
		);
		const both = runtime({ errors: ["bwrap missing"], warnings: ["an old bubblewrap"] });
		expect(new RuntimeSandbox(both.fake, "linux", "/usr/bin/unshare").unavailable()).toBe(
			"sandbox-runtime cannot run here: bwrap missing; an old bubblewrap",
		);
		const ready = runtime();
		expect(new RuntimeSandbox(ready.fake, "darwin").unavailable()).toBeUndefined();
		expect(ready.names()).toEqual(["isSupportedPlatform", "checkDependencies"]);
	});

	it("closes an open that settles after the setup bound gave up, so no session leaks", async () => {
		let release!: () => void;
		const { fake, names } = runtime({ initialize: () => new Promise<void>((resolve) => (release = resolve)) });
		const sandbox = new RuntimeSandbox(fake, "darwin");
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		try {
			const refused = Probe.open({ script: "" }, options(sandbox)).then(
				() => undefined,
				(error: unknown) => error,
			);
			while (!names().includes("initialize")) await new Promise((resolve) => setImmediate(resolve));
			await vi.advanceTimersByTimeAsync(probeLimits.setup);
			expect(await refused).toMatchObject({ code: "sandboxUnavailable" });
			// The abandoned open now settles; its session must be released, taking the count back to zero.
			release();
			while (!names().includes("reset")) await new Promise((resolve) => setImmediate(resolve));
			expect(names()).toEqual(["isSupportedPlatform", "checkDependencies", "initialize", "reset"]);
		} finally {
			vi.useRealTimers();
		}
	});

	it("gives bubblewrap its filter on Linux alone, and runs nowhere that the filter's script cannot", async () => {
		const configured = async (name: string) => {
			const { fake, calls } = runtime();
			const sandbox = new RuntimeSandbox(fake, name, "/usr/bin/unshare");
			await sandbox.open();
			await sandbox.close();
			return calls.find(([call]) => call === "initialize")![1];
		};
		const bare = {
			network: { allowedDomains: [], deniedDomains: [] },
			filesystem: { denyRead: [], allowRead: [], allowWrite: [], denyWrite: [] },
		};
		expect(await configured("linux")).toEqual({ ...bare, bwrapPath: keylessBubblewrap });
		expect(await configured("darwin")).toEqual(bare);
		const lacking = (name: string, script: string) =>
			new RuntimeSandbox(runtime().fake, name, "/usr/bin/unshare", undefined, script).unavailable();
		for (const script of ["/nowhere/bwrap", "/etc/hostname", "/usr/bin"]) {
			expect(lacking("linux", script)).toBe(
				`${script} is missing or cannot be run, so a probe would reach the host's kernel keyrings`,
			);
			expect(lacking("darwin", script)).toBeUndefined();
		}
	});

	it("shares one session count among every wrapper of one runtime, so closing one never resets another's", async () => {
		const { fake, names } = runtime();
		const first = new RuntimeSandbox(fake, "linux", "/usr/bin/unshare");
		const second = new RuntimeSandbox(fake, "linux", "/usr/bin/unshare");
		await first.open();
		await second.open();
		await first.close();
		expect(names().filter((name) => name === "initialize" || name === "reset")).toEqual(["initialize"]);
		await second.close();
		expect(names().filter((name) => name === "initialize" || name === "reset")).toEqual(["initialize", "reset"]);
	});

	it("binds a pass's hosts to its command by 16 random bytes, and ends them alone", async () => {
		const { fake, calls } = runtime();
		const sandbox = new RuntimeSandbox(fake, "linux", "/usr/bin/unshare");
		const policy = { deny: [], denyGlobs: [], read: [], write: [], denyWrite: [] };
		const passes = [sandbox.pass(["a.example", "b.example"]), sandbox.pass(["c.example"])] as const;
		for (const { id } of passes) expect(Buffer.from(id, "base64url")).toHaveLength(16);
		expect(passes[0].id).not.toBe(passes[1].id);
		await sandbox.wrap("true", policy, passes[0]);
		await sandbox.wrap("true", policy);
		passes[0].end();
		expect(calls.filter(([name]) => name !== "wrapWithSandboxArgv")).toEqual([
			["registerCommandNetworkLists", passes[0].id, { allowedDomains: ["a.example", "b.example"] }],
			["registerCommandNetworkLists", passes[1].id, { allowedDomains: ["c.example"] }],
			["unregisterCommandNetworkLists", passes[0].id],
		]);
		const wraps = calls.filter(([name]) => name === "wrapWithSandboxArgv");
		expect(wraps.map((args) => args.at(-1))).toEqual([{ commandId: passes[0].id }, undefined]);
		// The process's list, and the one handed to each wrap, name no host.
		for (const [, , , config] of wraps)
			expect(config).toMatchObject({ network: { allowedDomains: [], deniedDomains: [] } });
	});

	// sandbox-runtime's reset waits until each connection through its proxy has closed at both ends.
	it("ends what still connects to a session's own servers before it resets, and no other connection", async () => {
		const listening = async () => {
			const server = createServer();
			await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
			const reach = async () => {
				const accepted = new Promise<Socket>((resolve) => server.once("connection", resolve));
				const client = connect((server.address() as AddressInfo).port, "127.0.0.1");
				client.on("error", () => {});
				return { client, held: await accepted };
			};
			return { server, reach };
		};
		const other = await listening();
		let own!: Awaited<ReturnType<typeof listening>>;
		let atReset: boolean[] = [];
		const held: Socket[] = [];
		const sandbox = new RuntimeSandbox(
			runtime({
				initialize: async () => {
					own = await listening();
				},
				reset: async () => {
					atReset = held.map((each) => each.destroyed);
				},
			}).fake,
			"linux",
			"/usr/bin/unshare",
		);
		const clients: Socket[] = [];
		try {
			await sandbox.open();
			await sandbox.open();
			expect([own, other].map(({ server }) => server.listenerCount("connection"))).toEqual([1, 0]);
			// One that has closed is forgotten, or a long session would hold every connection it ever had.
			const gone = await own.reach();
			const closed = new Promise((resolve) => gone.held.once("close", resolve));
			gone.client.destroy();
			gone.held.resume();
			await closed;
			const destroyed = vi.spyOn(gone.held, "destroy");
			for (const each of [own, other]) {
				const reached = await each.reach();
				clients.push(reached.client);
				held.push(reached.held);
			}
			await sandbox.close();
			expect(held.map((each) => each.destroyed)).toEqual([false, false]);
			await sandbox.close();
			expect(atReset).toEqual([true, false]);
			expect(destroyed).not.toHaveBeenCalled();
		} finally {
			for (const each of [...clients, ...held]) each.destroy();
			own.server.close();
			other.server.close();
		}
	});

	it.each([
		["the proxy's socket", "/t/http.sock", [{ path: "/t/http.sock", literal: true }]],
		["nothing where there is none, as on macOS", undefined, []],
	])("shows a command with a pass alone %s", async (_, socket, shown) => {
		const { fake, calls } = runtime(socket === undefined ? {} : { socket });
		const sandbox = new RuntimeSandbox(fake, "linux", "/usr/bin/unshare");
		const policy = { deny: ["/t"], denyGlobs: ["/w/**/.env*"], read: ["/w"], write: [], denyWrite: [] };
		await sandbox.wrap("true", policy, sandbox.pass(["a.example"]));
		await sandbox.wrap("true", policy);
		const reads = calls
			.filter(([name]) => name === "wrapWithSandboxArgv")
			.map((args) => {
				const { allowRead, denyRead } = (args[3] as { filesystem: Record<string, unknown> }).filesystem;
				return { allowRead, denyRead };
			});
		const own = { path: "/w", literal: true };
		const denyRead = [{ path: "/t", literal: true }, "/w/**/.env*"];
		expect(reads).toEqual([
			{ allowRead: [own, ...shown], denyRead },
			{ allowRead: [own], denyRead },
		]);
	});

	it("refuses a session under another script than the one the shared runtime already starts", async () => {
		const { fake, calls } = runtime();
		const sandbox = (script?: string) => new RuntimeSandbox(fake, "linux", "/usr/bin/unshare", undefined, script);
		const first = sandbox("/one");
		await first.open();
		await expect(sandbox("/two").open()).rejects.toThrow(
			"sandbox-runtime already starts /one for this process, so it cannot start /two",
		);
		await sandbox("/one").open();
		await first.close();
		await first.close();
		await sandbox("/two").open();
		await sandbox("/two").open();
		await expect(sandbox("/one").open()).rejects.toThrow("so it cannot start /one");
		const starting = (bwrapPath: string) => ["initialize", expect.objectContaining({ bwrapPath })];
		expect(calls.filter(([name]) => name === "initialize" || name === "reset")).toEqual([
			starting("/one"),
			["reset"],
			starting("/two"),
		]);
	});

	it("serialises open and close so a reset never tears down a newer session", async () => {
		const order: string[] = [];
		const gap = () => new Promise((resolve) => setTimeout(resolve, 5));
		const { fake } = runtime({
			initialize: async () => {
				order.push("init-start");
				await gap();
				order.push("init-end");
			},
			reset: async () => {
				order.push("reset-start");
				await gap();
				order.push("reset-end");
			},
		});
		const sandbox = new RuntimeSandbox(fake, "linux", "/usr/bin/unshare");
		await sandbox.open();
		// A's close and B's open race on the shared manager; serialised, B initialises only after A's reset finishes.
		const closing = sandbox.close();
		const reopening = sandbox.open();
		await Promise.all([closing, reopening]);
		expect(order).toEqual(["init-start", "init-end", "reset-start", "reset-end", "init-start", "init-end"]);
		await sandbox.close();
	});

	it("opens one session with no network for every open probe, and resets it when the last closes", async () => {
		const { fake, calls, names } = runtime();
		const sandbox = new RuntimeSandbox(fake, "darwin");
		await sandbox.close();
		await sandbox.open();
		await sandbox.open();
		expect(calls).toEqual([
			[
				"initialize",
				{
					network: { allowedDomains: [], deniedDomains: [] },
					filesystem: { denyRead: [], allowRead: [], allowWrite: [], denyWrite: [] },
				},
			],
		]);
		await sandbox.close();
		expect(names()).toEqual(["initialize"]);
		await sandbox.close();
		expect(names()).toEqual(["initialize", "reset"]);
		await sandbox.close();
		await sandbox.open();
		expect(names()).toEqual(["initialize", "reset", "initialize"]);
	});

	it("opens again after a session that failed to start", async () => {
		let attempts = 0;
		const { fake, names } = runtime({
			initialize: async () => {
				attempts++;
				if (attempts === 1) throw new Error("no user namespaces");
			},
		});
		const sandbox = new RuntimeSandbox(fake, "linux", "/usr/bin/unshare");
		await expect(sandbox.open()).rejects.toThrow("no user namespaces");
		await sandbox.close();
		expect(names()).toEqual(["initialize"]);
		await sandbox.open();
		await sandbox.close();
		expect(names()).toEqual(["initialize", "initialize", "reset"]);
	});

	it("passes every path as a literal, keeps deny globs as patterns, denies JAVA_TOOL_OPTIONS, and no network", async () => {
		const { fake, calls } = runtime();
		const sandbox = new RuntimeSandbox(fake, "linux", "/usr/bin/unshare");
		const policy = {
			read: ["/w", "/w/**"],
			deny: ["/", "/w/.git"],
			denyGlobs: ["/w/**/.env*"],
			write: ["/s/run"],
			denyWrite: ["/tmp/claude"],
		};
		expect(await sandbox.wrap("exec node probe.mjs", policy)).toEqual([
			"/usr/bin/unshare",
			"--user",
			"--map-current-user",
			"--ipc",
			"--",
			"wrapped",
		]);
		sandbox.cleanup();
		const literal = (path: string) => ({ path, literal: true });
		expect(calls).toEqual([
			[
				"wrapWithSandboxArgv",
				"exec node probe.mjs",
				"/bin/bash",
				{
					network: { allowedDomains: [], deniedDomains: [] },
					filesystem: {
						// The literal paths carry a worktree named "/w/**" without reading as a glob; only the deny pattern is one.
						denyRead: [literal("/"), literal("/w/.git"), "/w/**/.env*"],
						allowRead: [literal("/w"), literal("/w/**")],
						allowWrite: [literal("/s/run")],
						denyWrite: [literal("/tmp/claude")],
					},
					credentials: { envVars: [{ name: "JAVA_TOOL_OPTIONS", mode: "deny" }] },
				},
				undefined,
				undefined,
				undefined,
			],
			["cleanupAfterCommand"],
		]);
	});
});

describe("a probe's git and Node conditions", () => {
	const developer = "/Library/Developer/CommandLineTools";
	const found: ProbeGit = {
		program: `${developer}/usr/bin/git`,
		version: "git version 2.39.5 (Apple Git-154)",
		reads: [
			`${developer}/usr/bin/git`,
			`${developer}/usr/libexec/git-core`,
			`${developer}/usr/share/git-core`,
			"/etc/gitconfig",
		],
	};

	async function seen(sandbox: ProbeOptions["sandbox"], more: Partial<ProbeOptions> = {}) {
		const script =
			'import { readFileSync } from "node:fs";\nconst entry = process.env.PATH.split(":")[1];\nconsole.log(process.env.PATH);\nif (entry.endsWith("/git")) process.stdout.write(readFileSync(entry + "/git", "utf8"));\n';
		const probe = await Probe.open({ script }, options(sandbox, more));
		try {
			return { policy: probe.policy, result: await probe.run() };
		} finally {
			await probe.close();
		}
	}

	const own = (text: string) => text.replaceAll(/\/melian-probe-[A-Za-z0-9]{6}\//g, "/scratch/");

	it("puts a script that starts git's one program on PATH after Node's, and reads it and git's own paths after the system's", async () => {
		const plain = await seen(passthrough().sandbox);
		const { sandbox } = passthrough({ git: async () => found });
		const { policy, result } = await seen(sandbox);
		expect(sandbox.git).toHaveBeenCalledOnce();
		const scratch = own(policy.read[0] ?? "").replace(/\/tree$/, "");
		expect(policy.read.map(own)).toEqual([...plain.policy.read.map(own), `${scratch}/git`, ...found.reads]);
		expect(own(result.output)).toBe(
			`${dirname(process.execPath)}:${scratch}/git:/usr/bin:/bin\n#!/bin/sh\nexec '${developer}/usr/bin/git' "$@"\n`,
		);
		expect(plain.result.output).toBe(`${dirname(process.execPath)}:/usr/bin:/bin\n`);
	});

	it("starts git by its own path, with every argument as given, whatever characters the path holds", async () => {
		const dir = realpathSync(mkdtempSync(join(tmpdir(), 'melian-probe-git-it\'s $HOME `x` "q" ')));
		try {
			const program = join(dir, "git");
			writeFileSync(
				program,
				`#!${process.execPath}\nprocess.stdout.write(JSON.stringify([process.argv[1], ...process.argv.slice(2)]));\n`,
				{ mode: 0o755 },
			);
			const { sandbox } = passthrough({
				git: async () => ({ program, version: "git version 2", reads: [program] }),
			});
			const probe = await Probe.open(
				{
					script: `import { execFileSync } from "node:child_process";\nprocess.stdout.write(execFileSync("git", ["a b", "it's", "$HOME", ""], { encoding: "utf8" }));\n`,
				},
				options(sandbox),
			);
			try {
				const result = await probe.run();
				expect(JSON.parse(result.output), result.output).toEqual([program, "a b", "it's", "$HOME", ""]);
			} finally {
				await probe.close();
			}
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("reads nothing more, and keeps the plain PATH, where git cannot run in a probe", async () => {
		const plain = await seen(passthrough().sandbox);
		const { policy, result } = await seen(passthrough({ git: async () => ({ unavailable: "no git" }) }).sandbox);
		expect(policy.read.map(own)).toEqual(plain.policy.read.map(own));
		expect(result.output).toBe(plain.result.output);
	});

	it("links no git, and keeps the plain PATH, where git needs no grant, as on Linux", async () => {
		const plain = await seen(passthrough().sandbox);
		const { policy, result } = await seen(passthrough({ git: async () => ({ reads: [] }) }).sandbox);
		expect(policy.read.map(own)).toEqual(plain.policy.read.map(own));
		expect(result.output).toBe(plain.result.output);
	});

	it("tells the probe's git to skip the system configuration only when the host has none", async () => {
		const env = async (git: ProbeGit) => {
			const probe = await Probe.open(
				{ script: "console.log(process.env.GIT_CONFIG_NOSYSTEM ?? 'unset');" },
				options(passthrough({ git: async () => git }).sandbox),
			);
			try {
				return (await probe.run()).output;
			} finally {
				await probe.close();
			}
		};
		expect(await env({ ...found, noSystem: true })).toBe("1\n");
		expect(await env(found)).toBe("unset\n");
		expect(await env({ unavailable: "no git" })).toBe("unset\n");
	});

	it("says why git failed in its own words, without Node's stack", async () => {
		const bin = mkdtempSync(join(tmpdir(), "melian-probe-fake-git-"));
		try {
			writeFileSync(join(bin, "git"), "#!/bin/sh\necho 'fatal: unable to access x' >&2\nexit 128\n", {
				mode: 0o755,
			});
			const { sandbox } = passthrough({
				git: async () => ({ program: join(bin, "git"), version: "git version 2.39.5 (Apple Git-154)", reads: [] }),
			});
			expect(await Probe.gitAvailability(sandbox)).toEqual({
				available: false,
				reason: "a probe's git init exited 128: fatal: unable to access x",
			});
		} finally {
			rmSync(bin, { recursive: true, force: true });
		}
	});

	it("refuses a probe whose git lookup fails, and removes its scratch", async () => {
		const { sandbox } = passthrough({
			git: async () => {
				throw new Error("xcrun hung");
			},
		});
		const error = await refusal({ script: "" }, options(sandbox));
		expect(error).toMatchObject({
			code: "sandboxUnavailable",
			message: "the probe could not start: Error: xcrun hung",
		});
		expect(sandbox.open).not.toHaveBeenCalled();
		expect(left()).toEqual([]);
	});

	it.each([["node_modules"], ["NODE_MODULES"], ["node_modules/dep/index.js"]])(
		"refuses the file path %j, where the probe's own install link goes",
		async (path) => {
			const { sandbox } = passthrough();
			const error = await refusal({ script: "", files: [{ path, text: "" }] }, options(sandbox));
			expect(error.code).toBe("invalidProbe");
			expect(sandbox.open).not.toHaveBeenCalled();
		},
	);

	it("takes conditions at their count and length and refuses one past either", async () => {
		const { count, length } = probeLimits.conditions;
		expect([count, length]).toEqual([16, 100]);
		const { sandbox } = passthrough();
		for (const conditions of [Array.from({ length: count }, (_, i) => `c${i}`), ["a".repeat(length)], []]) {
			const probe = await Probe.open({ script: "" }, options(sandbox, { conditions }));
			await probe.close();
		}
		for (const conditions of [Array.from({ length: count + 1 }, (_, i) => `c${i}`), ["a".repeat(length + 1)]]) {
			const error = await refusal({ script: "" }, options(sandbox, { conditions }));
			expect(error.code).toBe("invalidProbe");
		}
		expect(sandbox.open).toHaveBeenCalledTimes(3);
	});

	it.each([["-x"], ["--inspect"], ["a b"], [""], [".source"], ["a\nb"], ["a=b"]])(
		"refuses the condition %j, which Node would read as something else",
		async (condition) => {
			const { sandbox } = passthrough();
			const error = await refusal({ script: "" }, options(sandbox, { conditions: ["ok", condition] }));
			expect(error.code).toBe("invalidProbe");
			expect(sandbox.open).not.toHaveBeenCalled();
		},
	);

	it("takes a scoped condition such as Melian's own", async () => {
		const { sandbox } = passthrough();
		const probe = await Probe.open({ script: "" }, options(sandbox, { conditions: ["@melian-agent/source"] }));
		await probe.close();
	});

	it("says git can run in a probe once one has created a repository with it", async () => {
		const { sandbox, asked } = passthrough({ git: async () => ({ reads: [] }) });
		expect(await Probe.gitAvailability(sandbox)).toEqual({ available: true });
		expect(asked).toHaveLength(1);
	});

	it("says why git cannot run in a probe when the host's lookup found none, and runs no probe", async () => {
		const { sandbox } = passthrough({ git: async () => ({ unavailable: "xcrun: error: unable to find utility" }) });
		expect(await Probe.gitAvailability(sandbox)).toEqual({
			available: false,
			reason: "xcrun: error: unable to find utility",
		});
		expect(sandbox.open).not.toHaveBeenCalled();
	});

	it("says why git cannot run in a probe when the probe's git fails", async () => {
		const asked: string[] = [];
		const { sandbox } = passthrough({
			wrap: async (command) => {
				asked.push(command);
				return ["/bin/bash", "-c", `export PATH='${join(scratch, "no-git")}'; ${command}`] as never;
			},
		});
		const found = await Probe.gitAvailability(sandbox);
		expect(found).toEqual({
			available: false,
			reason: "a probe's git init exited 1: spawnSync git ENOENT",
		});
		expect(asked).toHaveLength(1);
	});

	it("asks the git lookup of a sandbox that has none for nothing, and runs the probe", async () => {
		const { sandbox, asked } = passthrough();
		expect(await Probe.gitAvailability(sandbox)).toEqual({ available: true });
		expect(asked).toHaveLength(1);
	});

	describe("a bare import of a workspace package", () => {
		beforeEach(() => {
			const pkg = join(worktree, "packages", "pkg");
			mkdirSync(join(pkg, "src"), { recursive: true });
			writeFileSync(join(worktree, ".gitignore"), "node_modules\n");
			writeFileSync(
				join(pkg, "package.json"),
				JSON.stringify({
					name: "@scope/pkg",
					type: "module",
					exports: { ".": { "probe-src": "./src/index.js", default: "./dist/index.js" } },
				}),
			);
			writeFileSync(join(pkg, "src", "index.js"), 'export const where = "source";\n');
			mkdirSync(join(worktree, "node_modules", "@scope"), { recursive: true });
			symlinkSync(join("..", "..", "packages", "pkg"), join(worktree, "node_modules", "@scope", "pkg"));
			head = committed();
		});

		const script = 'const { where } = await import("@scope/pkg");\nconsole.log(where);\n';

		it("resolves from the probe's own directory to the head's source under the policy's conditions", async () => {
			const { sandbox } = passthrough();
			const probe = await Probe.open({ script }, options(sandbox, { conditions: ["probe-src", "other"] }));
			try {
				const root = dirname(probe.policy.write[0]!);
				expect(readFileSync(join(root, "probe", "run.mjs"), "utf8")).toContain(
					'NODE_OPTIONS: "--conditions=probe-src --conditions=other"',
				);
				const result = await probe.run();
				expect([result.exitCode, result.output]).toEqual([0, "source\n"]);
			} finally {
				await probe.close();
			}
		});

		it("resolves under the policy's conditions in a node process the probe starts", async () => {
			const { sandbox } = passthrough();
			const parent = [
				'import { execFileSync } from "node:child_process";',
				'import { fileURLToPath } from "node:url";',
				'const child = fileURLToPath(new URL("./child.mjs", import.meta.url));',
				'process.stdout.write(execFileSync(process.execPath, [child], { encoding: "utf8" }));',
			].join("\n");
			const probe = await Probe.open(
				{ script: parent, files: [{ path: "child.mjs", text: script }] },
				options(sandbox, { conditions: ["probe-src", "other"] }),
			);
			try {
				const result = await probe.run();
				expect([result.exitCode, result.output]).toEqual([0, "source\n"]);
			} finally {
				await probe.close();
			}
		});

		it("resolves to the package's built entry without them, which the head has not built", async () => {
			const { sandbox } = passthrough();
			const probe = await Probe.open({ script }, options(sandbox));
			try {
				const result = await probe.run();
				expect(result.exitCode).not.toBe(0);
				expect(result.output).toContain("ERR_MODULE_NOT_FOUND");
				expect(result.output).toContain(join("@scope", "pkg", "dist", "index.js"));
			} finally {
				await probe.close();
			}
		});
	});
});
