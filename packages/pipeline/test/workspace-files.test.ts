import { execFileSync, spawn } from "node:child_process";
import {
	chmodSync,
	existsSync,
	linkSync,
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
	truncateSync,
	writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { gitIn, rejection } from "../../core/test/fixtures/repo.ts";
import { git } from "../src/probe.ts";
import { WorkspaceError, WorkspaceTree } from "../src/workspace-files.ts";

// The host routines a workspace is touched through, each against the hostile fixtures the attacking review of issue #778
// left in a workspace: links out, a FIFO, a socket, a sparse terabyte, mode-000 directories, odd names and a deep tree.

let scratch: string;
let outside: string;
let tree: WorkspaceTree;
const servers: Server[] = [];

beforeEach(async () => {
	scratch = realpathSync(mkdtempSync(join(tmpdir(), "melian-workspace-files-")));
	outside = join(scratch, "outside");
	mkdirSync(outside);
	writeFileSync(join(outside, "secret.txt"), "host file\n");
	chmodSync(join(outside, "secret.txt"), 0o640);
	tree = await WorkspaceTree.empty(join(scratch, "copy"));
});

afterEach(() => {
	for (const server of servers.splice(0)) server.close();
	execFileSync("/bin/chmod", ["-R", "u+rwx", scratch]);
	rmSync(scratch, { recursive: true, force: true });
});

// Reads with `read` again and again, for a second and a half, while a shell runs `script` beside it, and returns every
// reading. The shell is this test's own child, stopped through its handle.
async function whileRunning<T>(script: string, read: () => Promise<T>): Promise<T[]> {
	const writer = spawn("/bin/sh", ["-c", script], { stdio: "ignore" });
	const readings: T[] = [];
	try {
		const end = Date.now() + 1_500;
		while (Date.now() < end) readings.push(await read());
	} finally {
		writer.kill();
		await new Promise((resolve) => writer.once("exit", resolve));
		// A program the shell started last may still be finishing.
		await new Promise((resolve) => setTimeout(resolve, 200));
	}
	return readings;
}

function mkfifo(path: string): void {
	execFileSync("/usr/bin/mkfifo", [path]);
}

async function socketAt(path: string): Promise<void> {
	const server = createServer();
	servers.push(server);
	await new Promise<void>((resolve) => server.listen(path, resolve));
}

describe("write", () => {
	it("writes a named file, making its directories", async () => {
		await tree.write([{ name: "fixtures/deep/input.json", bytes: Buffer.from("{}") }]);
		expect(readFileSync(join(tree.path, "fixtures/deep/input.json"), "utf8")).toBe("{}");
	});

	// Finding d169b8ebb8cba3ec: a write over a longer file must leave only the new bytes.
	it("replaces an existing file whole, though the new contents are shorter", async () => {
		writeFileSync(join(tree.path, "report.json"), "a much longer earlier report\n");
		await tree.write([{ name: "report.json", bytes: Buffer.from("{}") }]);
		expect(readFileSync(join(tree.path, "report.json"), "utf8")).toBe("{}");
	});

	it("writes into a directory the tree already holds", async () => {
		mkdirSync(join(tree.path, "src"));
		await tree.write([{ name: "src/new.json", bytes: Buffer.from("{}") }]);
		expect(readFileSync(join(tree.path, "src/new.json"), "utf8")).toBe("{}");
	});

	it("closes every file it opens", async () => {
		const open = () => readdirSync("/dev/fd").length;
		const before = open();
		await tree.write(Array.from({ length: 20 }, (_, index) => ({ name: `f${index}`, bytes: Buffer.from("x") })));
		for (let index = 0; index < 20; index++) await tree.read(`f${index}`, 1);
		expect(open()).toBe(before);
	});

	it("writes names holding a newline, a leading dash, a star and a leading space as data", async () => {
		const names = ["line\nbreak", "-rf", "*", " lead"];
		await tree.write(names.map((name) => ({ name, bytes: Buffer.from(name) })));
		for (const name of names) expect(readFileSync(join(tree.path, name), "utf8")).toBe(name);
	});

	// D1: a command replaced src with a link to a host directory; Melian's write of src/fixture.json must not land there.
	it("refuses a name whose directory a command replaced with a link to a host directory", async () => {
		symlinkSync(outside, join(tree.path, "src"));
		const error = await rejection(
			tree.write([{ name: "src/fixture.json", bytes: Buffer.from("x") }]),
			WorkspaceError,
		);
		expect(error.code).toBe("refused");
		expect(existsSync(join(outside, "fixture.json"))).toBe(false);
	});

	it("refuses a name a command made a link to a host file, and leaves the host file as it was", async () => {
		symlinkSync("../outside/secret.txt", join(tree.path, "planted-rel"));
		symlinkSync(join(outside, "secret.txt"), join(tree.path, "planted-abs"));
		for (const name of ["planted-rel", "planted-abs"]) {
			const error = await rejection(tree.write([{ name, bytes: Buffer.from("MELIAN-WROTE") }]), WorkspaceError);
			expect(error.code).toBe("refused");
		}
		expect(readFileSync(join(outside, "secret.txt"), "utf8")).toBe("host file\n");
	});

	it("refuses a link to the tree itself and a chain of links", async () => {
		symlinkSync(".", join(tree.path, "self"));
		symlinkSync("self", join(tree.path, "chain"));
		for (const name of ["self/a", "chain/a", "chain"]) {
			const error = await rejection(tree.write([{ name, bytes: Buffer.from("x") }]), WorkspaceError);
			expect(error.code).toBe("refused");
		}
	});

	it("refuses a FIFO without waiting for a reader", async () => {
		mkfifo(join(tree.path, "out"));
		const error = await rejection(tree.write([{ name: "out", bytes: Buffer.from("x") }]), WorkspaceError);
		expect(error.code).toBe("refused");
	});

	it.each([["../escape"], ["/etc/passwd"], [""], ["a//b"], ["./a"], ["a/./b"], ["a\0b"], [`${"a/".repeat(2048)}a`]])(
		"refuses the name %j",
		async (name) => {
			const error = await rejection(tree.write([{ name, bytes: Buffer.from("x") }]), WorkspaceError);
			expect(error.code).toBe("invalid");
			expect(existsSync(join(scratch, "escape"))).toBe(false);
		},
	);
});

describe("read", () => {
	it("takes a name of 4096 characters to the filesystem, and refuses one longer", async () => {
		const longest = `${"a/".repeat(2047)}aa`;
		expect(longest).toHaveLength(4096);
		expect(await rejection(tree.read(longest, 1), Error)).not.toBeInstanceOf(WorkspaceError);
		expect((await rejection(tree.read(`${longest}a`, 1), WorkspaceError)).code).toBe("invalid");
	});

	it("reads a regular file up to its limit, and says when it held more", async () => {
		writeFileSync(join(tree.path, "report.txt"), "0123456789");
		expect(await tree.read("report.txt", 10)).toEqual({ bytes: Buffer.from("0123456789"), truncated: false });
		expect(await tree.read("report.txt", 9)).toEqual({ bytes: Buffer.from("012345678"), truncated: true });
		expect(await tree.read("report.txt", 11)).toEqual({ bytes: Buffer.from("0123456789"), truncated: false });
	});

	it("reads through a directory, and reads nothing at a limit of 0", async () => {
		mkdirSync(join(tree.path, "out"));
		writeFileSync(join(tree.path, "out/report.txt"), "passed\n");
		expect(await tree.read("out/report.txt", 100)).toEqual({ bytes: Buffer.from("passed\n"), truncated: false });
		expect(await tree.read("out/report.txt", 0)).toEqual({ bytes: Buffer.from(""), truncated: true });
	});

	it("keeps the open's failure as the cause of a refusal", async () => {
		symlinkSync(join(outside, "secret.txt"), join(tree.path, "link"));
		expect((await rejection(tree.read("link", 1), WorkspaceError)).cause).toBeInstanceOf(Error);
	});

	// D3: Melian reads out/report.txt, which the command made a FIFO; a plain read hangs until a writer comes.
	it("refuses a FIFO without hanging", async () => {
		mkdirSync(join(tree.path, "out"));
		mkfifo(join(tree.path, "out/report.txt"));
		const error = await rejection(tree.read("out/report.txt", 1024), WorkspaceError);
		expect(error.code).toBe("refused");
	});

	// D6: a sparse file shows a terabyte to ls and nothing to du; a plain read would stream all of it.
	it("reads a one-terabyte sparse file only to its limit", async () => {
		writeFileSync(join(tree.path, "huge"), "");
		truncateSync(join(tree.path, "huge"), 1024 ** 4);
		const read = await tree.read("huge", 4096);
		expect(read.bytes).toHaveLength(4096);
		expect(read.truncated).toBe(true);
	});

	it("refuses a link, a link on the way, a directory and a socket", async () => {
		symlinkSync(join(outside, "secret.txt"), join(tree.path, "link"));
		symlinkSync(outside, join(tree.path, "dir-link"));
		mkdirSync(join(tree.path, "folder"));
		await socketAt(join(tree.path, "sock"));
		for (const name of ["link", "dir-link/secret.txt", "folder", "sock"]) {
			const error = await rejection(tree.read(name, 1024), WorkspaceError);
			expect([name, error.code]).toEqual([name, "refused"]);
		}
	});

	it("refuses a negative or fractional limit", async () => {
		writeFileSync(join(tree.path, "a"), "a");
		for (const limit of [-1, 1.5])
			expect((await rejection(tree.read("a", limit), WorkspaceError)).code).toBe("invalid");
	});
});

describe("remove", () => {
	// D11: the removal of a workspace holding every hostile entry at once, which must follow no link.
	it("removes a workspace of hostile entries, and changes nothing a link points at", async () => {
		const at = (name: string) => join(tree.path, name);
		symlinkSync(join(outside, "secret.txt"), at("abs"));
		symlinkSync("../outside/secret.txt", at("rel"));
		symlinkSync(".", at("self"));
		symlinkSync(outside, at("src"));
		mkfifo(at("fifo"));
		await socketAt(at("sock"));
		for (const name of ["line\nbreak", "-rf", "*", " lead"]) writeFileSync(at(name), "x");
		writeFileSync(at("sparse"), "");
		truncateSync(at("sparse"), 1024 ** 4);
		mkdirSync(at("locked/inner"), { recursive: true });
		writeFileSync(at("locked/inner/file"), "x");
		chmodSync(at("locked/inner"), 0o000);
		chmodSync(at("locked"), 0o000);
		chmodSync(outside, 0o555);
		const before = statSync(join(outside, "secret.txt")).mode;
		try {
			expect(await tree.remove()).toEqual({ removed: true });
			expect(statSync(outside).mode & 0o777).toBe(0o555);
		} finally {
			chmodSync(outside, 0o755);
		}
		expect(existsSync(tree.path)).toBe(false);
		expect(statSync(join(outside, "secret.txt")).mode).toBe(before);
		expect(readFileSync(join(outside, "secret.txt"), "utf8")).toBe("host file\n");
		expect(execFileSync("/bin/ls", ["-A", scratch], { encoding: "utf8" }).trim()).toBe("outside");
	});

	// D7: a tree deeper than a path can name, which du and cp -R cannot walk.
	it("removes a tree too deep for one path", async () => {
		// 200 levels as four `mkdir -p` of 50 each, every one short enough for a path: a process per level took past the
		// test's timeout on a loaded runner.
		const fifty = Array.from({ length: 50 }, () => "d0123456789").join("/");
		execFileSync("/bin/sh", [
			"-c",
			'cd "$1" || exit 1; for k in 1 2 3 4; do mkdir -p "$2" && cd "$2" || exit 1; done; echo x > f',
			"sh",
			tree.path,
			fifty,
		]);
		expect(
			execFileSync("/usr/bin/find", [tree.path, "-name", "f"], { encoding: "utf8" }).trim().split("/d0123456789"),
		).toHaveLength(201);
		expect(await tree.remove()).toEqual({ removed: true });
		expect(existsSync(tree.path)).toBe(false);
		// Finding 0fb9314f5434706e: a removal that renames the tree and then leaves it must not pass.
		expect(existsSync(`${tree.path}.trash`)).toBe(false);
	});

	it("fails, and removes nothing, when it cannot move the tree aside", async () => {
		if (process.getuid?.() === 0) {
			process.stderr.write("skipped: root renames in a read-only directory\n");
			return;
		}
		writeFileSync(join(tree.path, "a"), "a");
		chmodSync(scratch, 0o555);
		try {
			expect(await tree.remove()).toEqual({
				removed: false,
				leftover: tree.path,
				reason: expect.stringMatching(/\S/),
			});
		} finally {
			chmodSync(scratch, 0o755);
		}
		expect(readFileSync(join(tree.path, "a"), "utf8")).toBe("a");
	});

	// Finding cc8ca9594305ffb5: a removal that fails after its rename must name what remains, and a retry must find it.
	it("names the path that remains when a removal fails, and a later removal finds and removes it", async (context) => {
		if (process.platform !== "darwin") {
			process.stderr.write("skipped: only macOS's chflags makes a file the owner cannot remove\n");
			context.skip();
		}
		writeFileSync(join(tree.path, "locked"), "x");
		execFileSync("/usr/bin/chflags", ["uchg", join(tree.path, "locked")]);
		const failed = await tree.remove();
		expect(failed).toMatchObject({ removed: false, reason: expect.stringMatching(/\S/) });
		const leftover = failed.removed ? "" : failed.leftover;
		try {
			expect(existsSync(join(leftover, "locked"))).toBe(true);
		} finally {
			execFileSync("/usr/bin/chflags", ["-R", "nouchg", leftover]);
		}
		expect(await tree.remove()).toEqual({ removed: true });
		expect(existsSync(leftover)).toBe(false);
		expect(execFileSync("/bin/ls", ["-A", scratch], { encoding: "utf8" }).trim()).toBe("outside");
	});

	it("is done when the tree is already gone", async () => {
		expect(await tree.remove()).toEqual({ removed: true });
		expect(await tree.remove()).toEqual({ removed: true });
		expect(existsSync(tree.path)).toBe(false);
	});
});

describe("clone", () => {
	// F2: a command that writes its copy, in place or by rename, changes nothing of the tree it was cloned from.
	it("makes a copy a command can change without changing the source, keeping links as links", async () => {
		writeFileSync(join(tree.path, "a.js"), "a + b\n");
		writeFileSync(join(tree.path, "run.sh"), "#!/bin/sh\n");
		chmodSync(join(tree.path, "run.sh"), 0o755);
		symlinkSync(join(outside, "secret.txt"), join(tree.path, "out"));
		const copy = await tree.clone(join(scratch, "clone"));
		expect(readlinkSync(join(copy.path, "out"))).toBe(join(outside, "secret.txt"));
		expect(lstatSync(join(copy.path, "out")).isSymbolicLink()).toBe(true);
		expect(statSync(join(copy.path, "run.sh")).mode & 0o111).not.toBe(0);
		execFileSync("/bin/dd", ["of=a.js", "conv=notrunc"], {
			cwd: copy.path,
			input: "a - b\n",
			stdio: ["pipe", "ignore", "ignore"],
		});
		writeFileSync(join(copy.path, "new"), "x");
		expect(readFileSync(join(tree.path, "a.js"), "utf8")).toBe("a + b\n");
		expect(existsSync(join(tree.path, "new"))).toBe(false);
		expect(readFileSync(join(outside, "secret.txt"), "utf8")).toBe("host file\n");
	});

	// Where no file clone can be made, Node's copy stands in, and keeps links as written.
	it.each<[string, string | null]>([
		["Node's copy alone", null],
		["Node's copy after a cloner that fails", "/absent/cp"],
	])("makes the same copy with %s", async (_, cloner) => {
		mkdirSync(join(tree.path, "src"));
		writeFileSync(join(tree.path, "src/a.js"), "a + b\n");
		symlinkSync("../outside/secret.txt", join(tree.path, "rel"));
		const copy = await tree.clone(join(scratch, "clone"), undefined, cloner);
		expect(readFileSync(join(copy.path, "src/a.js"), "utf8")).toBe("a + b\n");
		expect(readlinkSync(join(copy.path, "rel"))).toBe("../outside/secret.txt");
		writeFileSync(join(copy.path, "src/a.js"), "changed\n");
		expect(readFileSync(join(tree.path, "src/a.js"), "utf8")).toBe("a + b\n");
	});

	// Finding 78ba92c67a1c0d26: a cloner can make part of the copy before it fails, and Node's copy must not meet it.
	it("removes what a failed cloner left before Node copies the tree whole", async () => {
		mkdirSync(join(tree.path, "src"));
		writeFileSync(join(tree.path, "src/a.js"), "a + b\n");
		writeFileSync(join(tree.path, "b.js"), "b\n");
		const partial = join(scratch, "partial-cp");
		writeFileSync(partial, `#!/bin/sh\nmkdir -p "$5/src" && echo partial > "$5/src/a.js"\nexit 1\n`, { mode: 0o755 });
		const copy = await tree.clone(join(scratch, "clone"), undefined, partial);
		expect(readFileSync(join(copy.path, "src/a.js"), "utf8")).toBe("a + b\n");
		expect(readFileSync(join(copy.path, "b.js"), "utf8")).toBe("b\n");
		expect(readdirSync(scratch).filter((name) => name.endsWith(".trash"))).toEqual([]);
	});

	it.each<[string, string | null]>([
		["a file clone", "/bin/cp"],
		["Node's copy", null],
	])("refuses a target that exists, with %s, and leaves it as it was", async (_, cloner) => {
		writeFileSync(join(tree.path, "a"), "a");
		mkdirSync(join(scratch, "taken"));
		writeFileSync(join(scratch, "taken/keep"), "keep");
		expect((await rejection(tree.clone(join(scratch, "taken"), undefined, cloner), WorkspaceError)).code).toBe(
			"invalid",
		);
		expect(readdirSync(join(scratch, "taken"))).toEqual(["keep"]);
	});

	it("refuses a tree holding a FIFO, which only a command could have made", async () => {
		mkfifo(join(tree.path, "fifo"));
		const error = await rejection(tree.clone(join(scratch, "clone")), WorkspaceError);
		expect(error.code).toBe("refused");
		expect(existsSync(join(scratch, "clone"))).toBe(false);
	});
});

describe("a copy's size", () => {
	// Finding 9945331a846faff6: du counts a file of many links once, and a copy writes each link out.
	it("counts every link of a file", async () => {
		const tree = await WorkspaceTree.empty(join(scratch, "linked"));
		writeFileSync(join(tree.path, "one"), Buffer.alloc(1024 ** 2, 1));
		for (let i = 0; i < 9; i += 1) linkSync(join(tree.path, "one"), join(tree.path, `link${i}`));
		const asked: number[] = [];
		await tree.clone(join(scratch, "linked-copy"), async (bytes) => {
			asked.push(bytes);
		});
		expect(asked).toHaveLength(1);
		expect(asked[0]).toBeGreaterThanOrEqual(10 * 1024 ** 2);
		expect(await tree.usage()).toBeLessThan(2 * 1024 ** 2);
	});
});

describe("git's output", () => {
	// Finding 11dd3f1aeaa9b592: a limit passed as undefined took Node's own 1 MiB off every other call.
	it("stops past 1 MiB unless a caller names another limit", async () => {
		const print = (limit?: number) => git(scratch, ["config", "--file", "big.ini", "a.b"], scratch, {}, limit);
		writeFileSync(join(scratch, "big.ini"), `[a]\n\tb = ${"c".repeat(1024 ** 2)}\n`);
		await expect(print()).rejects.toMatchObject({ code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" });
		expect(await print(2 * 1024 ** 2)).toHaveLength(1024 ** 2);
	});
});

describe("fromHead", () => {
	it("writes the commit's tracked tree, and nothing the working tree holds beside it", async () => {
		const checkout = join(scratch, "checkout");
		mkdirSync(checkout);
		gitIn(checkout, "init", "--quiet");
		writeFileSync(join(checkout, "tracked.txt"), "committed\n");
		writeFileSync(join(checkout, ".gitattributes"), "*.txt filter=leak\n");
		gitIn(checkout, "add", "--all");
		gitIn(checkout, "commit", "--quiet", "-m", "head");
		const commit = gitIn(checkout, "rev-parse", "HEAD");
		writeFileSync(join(checkout, "tracked.txt"), "modified\n");
		writeFileSync(join(checkout, "untracked.txt"), "untracked\n");
		const head = await WorkspaceTree.fromHead(checkout, commit, join(scratch, "pristine"));
		expect(readFileSync(join(head.path, "tracked.txt"), "utf8")).toBe("committed\n");
		expect(existsSync(join(head.path, "untracked.txt"))).toBe(false);
		expect(existsSync(join(head.path, ".git"))).toBe(false);
	});

	// git would resolve each of these to a tree, so only the hash's own shape keeps a name from choosing what is written.
	// Finding 556d69c2d9631667: only an active conversion shows the attributes override at work.
	// Findings 6761de0ef57b0532 and 7c81a2dd44f15448: a SHA-256 repository's head could not be written.
	it("writes the head of a repository whose objects are named by SHA-256", async () => {
		const checkout = join(scratch, "checkout");
		mkdirSync(checkout);
		gitIn(checkout, "init", "--quiet", "--object-format=sha256");
		writeFileSync(join(checkout, "a.txt"), "a\n");
		gitIn(checkout, "add", "--all");
		gitIn(checkout, "commit", "--quiet", "-m", "head");
		const commit = gitIn(checkout, "rev-parse", "HEAD");
		expect(commit).toMatch(/^[0-9a-f]{64}$/);
		const head = await WorkspaceTree.fromHead(checkout, commit, join(scratch, "p"));
		expect(readFileSync(join(head.path, "a.txt"), "utf8")).toBe("a\n");
	});

	it("writes each file as git stores it, though the tree's attributes ask for a conversion", async () => {
		const checkout = join(scratch, "checkout");
		mkdirSync(checkout);
		gitIn(checkout, "init", "--quiet");
		writeFileSync(join(checkout, ".gitattributes"), "*.txt text eol=crlf\n");
		writeFileSync(join(checkout, "a.txt"), "one\ntwo\n");
		gitIn(checkout, "add", "--all");
		gitIn(checkout, "commit", "--quiet", "-m", "head");
		const head = await WorkspaceTree.fromHead(checkout, gitIn(checkout, "rev-parse", "HEAD"), join(scratch, "p"));
		expect(readFileSync(join(head.path, "a.txt"))).toEqual(Buffer.from("one\ntwo\n"));
	});

	it("refuses a name git resolves that is not a full commit hash, and writes nothing", async () => {
		const checkout = join(scratch, "checkout");
		mkdirSync(checkout);
		gitIn(checkout, "init", "--quiet");
		writeFileSync(join(checkout, "a.txt"), "a\n");
		gitIn(checkout, "add", "--all");
		gitIn(checkout, "commit", "--quiet", "-m", "head");
		const commit = gitIn(checkout, "rev-parse", "HEAD");
		gitIn(checkout, "branch", `release-${commit}`);
		for (const [index, name] of ["HEAD", `release-${commit}`, `${commit}^0`, commit.slice(0, 12)].entries()) {
			const error = await rejection(
				WorkspaceTree.fromHead(checkout, name, join(scratch, `p${index}`)),
				WorkspaceError,
			);
			expect([name, error.code, existsSync(join(scratch, `p${index}`))]).toEqual([name, "invalid", false]);
		}
		await WorkspaceTree.fromHead(checkout, commit, join(scratch, "whole"));
		expect(readFileSync(join(scratch, "whole/a.txt"), "utf8")).toBe("a\n");
	});

	it("leaves no temporary repository behind, whether the head is written or refused", async () => {
		const temporary = join(scratch, "tmp");
		mkdirSync(temporary);
		const checkout = join(scratch, "checkout");
		mkdirSync(checkout);
		gitIn(checkout, "init", "--quiet");
		gitIn(checkout, "commit", "--quiet", "--allow-empty", "-m", "empty");
		const commit = gitIn(checkout, "rev-parse", "HEAD");
		const original = process.env.TMPDIR;
		process.env.TMPDIR = temporary;
		try {
			await WorkspaceTree.fromHead(checkout, commit, join(scratch, "written"));
			await rejection(WorkspaceTree.fromHead(checkout, "b".repeat(40), join(scratch, "refused")), WorkspaceError);
		} finally {
			if (original === undefined) delete process.env.TMPDIR;
			else process.env.TMPDIR = original;
		}
		expect(readdirSync(temporary)).toEqual([]);
	});

	it("keeps git's failure as the cause when a head cannot be written", async () => {
		const error = await rejection(
			WorkspaceTree.fromHead(scratch, "a".repeat(40), join(scratch, "p")),
			WorkspaceError,
		);
		expect(error.code).toBe("invalid");
		expect(error.cause).toBeInstanceOf(Error);
	});

	it("writes the tree into a directory only its owner can enter", async () => {
		const checkout = join(scratch, "checkout");
		mkdirSync(checkout);
		gitIn(checkout, "init", "--quiet");
		gitIn(checkout, "commit", "--quiet", "--allow-empty", "-m", "empty");
		const head = await WorkspaceTree.fromHead(checkout, gitIn(checkout, "rev-parse", "HEAD"), join(scratch, "p"));
		expect(statSync(head.path).mode & 0o777).toBe(0o700);
		expect(statSync(tree.path).mode & 0o777).toBe(0o700);
	});
});

describe("usage", () => {
	it("counts allocated blocks, so a sparse terabyte counts what it uses", async () => {
		writeFileSync(join(tree.path, "sparse"), "");
		truncateSync(join(tree.path, "sparse"), 1024 ** 4);
		expect(await tree.usage()).toBeLessThan(1024 * 1024);
		writeFileSync(join(tree.path, "real"), Buffer.alloc(4 * 1024 * 1024, 1));
		expect(await tree.usage()).toBeGreaterThanOrEqual(4 * 1024 * 1024);
	});

	it("counts an empty tree as its directory's own blocks", async () => {
		expect(await tree.usage()).toBe(lstatSync(tree.path).blocks * 512);
	});

	it("does not follow a link into the host", async () => {
		writeFileSync(join(outside, "big"), Buffer.alloc(4 * 1024 * 1024, 1));
		symlinkSync(outside, join(tree.path, "host"));
		expect(await tree.usage()).toBeLessThan(1024 * 1024);
	});

	// Finding 6bf77a6920e5c9fc: while the size is read, a command swaps a queued directory for a link to a host directory.
	it("never counts a host directory a running command swaps in for one of its own", async () => {
		writeFileSync(join(outside, "big"), Buffer.alloc(8 * 1024 * 1024, 1));
		mkdirSync(join(tree.path, "d"));
		const swapping = `cd '${tree.path}' || exit 1; while true; do mv d d.real; ln -s '${outside}' d; rm d; mv d.real d; ln -s '${outside}' d.link; mv d d.real; mv d.link d; rm d; mv d.real d; done`;
		// Under load du has once failed a reading for a reason other than a vanished entry, and the reading then refuses,
		// which counts nothing of the host; no run here has reproduced it.
		const readings = await whileRunning(swapping, () =>
			tree.usage().catch((error: unknown) => {
				if (error instanceof WorkspaceError && error.code === "refused") return "refused" as const;
				throw error;
			}),
		);
		const counted = readings.filter((reading) => reading !== "refused");
		expect(counted.length).toBeGreaterThan(10);
		expect(Math.max(...counted)).toBeLessThan(1024 * 1024);
	});

	// R1: a command that keeps making and removing files must not read as past any limit.
	it("reads a copy whose files a running command keeps making and removing", async () => {
		const churning = `cd '${tree.path}' || exit 1; while true; do for i in 1 2 3 4; do mkdir -p c$i; for j in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do echo x > c$i/f$j; done; done; rm -rf c1 c2 c3 c4; done`;
		const readings = await whileRunning(churning, () => tree.usage());
		expect(readings.length).toBeGreaterThan(10);
		expect(readings.every((reading) => Number.isFinite(reading) && reading < 16 * 1024 * 1024)).toBe(true);
	});

	// A stand-in for du that prints `stdout` and `stderr` and exits `code`, to pin how a reading is judged.
	function du(stdout: string, stderr: string, code: number): string {
		const path = join(scratch, `du-${code}-${Math.random().toString(16).slice(2)}`);
		writeFileSync(path, `#!/bin/sh\nprintf '%s' '${stdout}'\nprintf '%s' '${stderr}' >&2\nexit ${code}\n`, {
			mode: 0o755,
		});
		return path;
	}

	it("takes du's total in KiB, and keeps it when du's only errors name entries that vanished", async () => {
		expect(await tree.usage(du("12\t/copy\n", "", 0))).toBe(12 * 1024);
		const vanished = "du: /copy/a: No such file or directory\ndu: /copy/b: No such file or directory\n";
		expect(await tree.usage(du("7\t/copy\n", vanished, 1))).toBe(7 * 1024);
		expect(await tree.usage(du("9\t/copy\n", "du: odd note\n", 0))).toBe(9 * 1024);
	});

	it("fails on any other error, on a vanished entry beside it, and on no total, naming what du said", async () => {
		const refused = await rejection(
			tree.usage(du("5\t/copy\n", "du: /copy/x: Permission denied\n", 1)),
			WorkspaceError,
		);
		expect(refused).toMatchObject({
			code: "refused",
			message: `the size of ${tree.path} cannot be read: du: /copy/x: Permission denied`,
		});
		const mixed = "du: /copy/a: No such file or directory\ndu: /copy/x: Permission denied\n";
		expect((await rejection(tree.usage(du("5\t/copy\n", mixed, 1)), WorkspaceError)).code).toBe("refused");
		expect((await rejection(tree.usage(du("", "", 0)), WorkspaceError)).code).toBe("refused");
		expect((await rejection(tree.usage(du("x 5\t/copy\n", "", 0)), WorkspaceError)).code).toBe("refused");
	});

	// Finding 1be3a161387a3000: a reading had no deadline, so a slow walk could hold a run past its wall clock.
	it("takes a reading that finishes inside its deadline, and fails one that passes it, without waiting it out", async () => {
		const slow = (seconds: number) => {
			const path = join(scratch, `du-slow-${seconds}`);
			writeFileSync(path, `#!/bin/sh\nsleep ${seconds}\nprintf '3\\t/copy\\n'\n`, { mode: 0o755 });
			return path;
		};
		expect(await tree.usage(slow(0.2), 3_000)).toBe(3 * 1024);
		const begun = Date.now();
		const late = await rejection(tree.usage(slow(30), 500), WorkspaceError);
		expect(late).toMatchObject({
			code: "refused",
			message: `the size of ${tree.path} was not read within 500 milliseconds`,
		});
		expect(Date.now() - begun).toBeLessThan(5_000);
	});

	it("fails when the tree itself is gone", async () => {
		rmSync(tree.path, { recursive: true });
		await expect(tree.usage()).rejects.toThrow();
	});

	it("fails when it cannot read a directory, rather than counting less", async () => {
		mkdirSync(join(tree.path, "locked"));
		writeFileSync(join(tree.path, "locked/f"), Buffer.alloc(1024 * 1024, 1));
		chmodSync(join(tree.path, "locked"), 0o000);
		if (process.getuid?.() === 0) {
			process.stderr.write("skipped: root reads a mode-000 directory\n");
			return;
		}
		await expect(tree.usage()).rejects.toThrow();
	});
});
