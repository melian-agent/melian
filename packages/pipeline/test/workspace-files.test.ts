import { execFileSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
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

	it.each([["../escape"], ["/etc/passwd"], [""], ["a//b"], ["./a"], ["a/./b"], ["a\0b"]])(
		"refuses the name %j",
		async (name) => {
			const error = await rejection(tree.write([{ name, bytes: Buffer.from("x") }]), WorkspaceError);
			expect(error.code).toBe("invalid");
			expect(existsSync(join(scratch, "escape"))).toBe(false);
		},
	);
});

describe("read", () => {
	it("reads a regular file up to its limit, and says when it held more", async () => {
		writeFileSync(join(tree.path, "report.txt"), "0123456789");
		expect(await tree.read("report.txt", 10)).toEqual({ bytes: Buffer.from("0123456789"), truncated: false });
		expect(await tree.read("report.txt", 9)).toEqual({ bytes: Buffer.from("012345678"), truncated: true });
		expect(await tree.read("report.txt", 11)).toEqual({ bytes: Buffer.from("0123456789"), truncated: false });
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
		await tree.remove();
		chmodSync(outside, 0o755);
		expect(existsSync(tree.path)).toBe(false);
		expect(statSync(join(outside, "secret.txt")).mode).toBe(before);
		expect(statSync(outside).mode & 0o777).toBe(0o755);
		expect(readFileSync(join(outside, "secret.txt"), "utf8")).toBe("host file\n");
		expect(execFileSync("/bin/ls", ["-A", scratch], { encoding: "utf8" }).trim()).toBe("outside");
	});

	// D7: a tree deeper than a path can name, which du and cp -R cannot walk.
	it("removes a tree too deep for one path", async () => {
		execFileSync("/bin/sh", [
			"-c",
			'cd "$1" && i=0; while [ $i -lt 200 ]; do mkdir d0123456789 && cd d0123456789 || exit 1; i=$((i+1)); done; echo x > f',
			"sh",
			tree.path,
		]);
		await tree.remove();
		expect(existsSync(tree.path)).toBe(false);
	});

	it("is done when the tree is already gone", async () => {
		await tree.remove();
		await tree.remove();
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

	it("refuses a tree holding a FIFO, which only a command could have made", async () => {
		mkfifo(join(tree.path, "fifo"));
		const error = await rejection(tree.clone(join(scratch, "clone")), WorkspaceError);
		expect(error.code).toBe("refused");
		expect(existsSync(join(scratch, "clone"))).toBe(false);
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

	it("refuses a commit that is not a full hash", async () => {
		const error = await rejection(WorkspaceTree.fromHead(scratch, "HEAD", join(scratch, "p")), WorkspaceError);
		expect(error.code).toBe("invalid");
	});
});

describe("usage", () => {
	it("counts allocated blocks, so a sparse terabyte counts what it uses, and stops past its limit", async () => {
		writeFileSync(join(tree.path, "sparse"), "");
		truncateSync(join(tree.path, "sparse"), 1024 ** 4);
		expect(await tree.usage(1024 ** 3)).toBeLessThan(1024 * 1024);
		writeFileSync(join(tree.path, "real"), Buffer.alloc(4 * 1024 * 1024, 1));
		expect(await tree.usage(1024 ** 3)).toBeGreaterThanOrEqual(4 * 1024 * 1024);
		expect(await tree.usage(1024)).toBeGreaterThan(1024);
	});

	it("does not follow a link into the host", async () => {
		writeFileSync(join(outside, "big"), Buffer.alloc(4 * 1024 * 1024, 1));
		symlinkSync(outside, join(tree.path, "host"));
		expect(await tree.usage(1024 ** 3)).toBeLessThan(1024 * 1024);
	});

	it("fails when it cannot read a directory, rather than counting less", async () => {
		mkdirSync(join(tree.path, "locked"));
		writeFileSync(join(tree.path, "locked/f"), Buffer.alloc(1024 * 1024, 1));
		chmodSync(join(tree.path, "locked"), 0o000);
		if (process.getuid?.() === 0) {
			process.stderr.write("skipped: root reads a mode-000 directory\n");
			return;
		}
		await expect(tree.usage(1024 ** 3)).rejects.toThrow();
	});
});
