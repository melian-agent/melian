import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hostFacts } from "@melian-agent/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Io } from "../src/commands.ts";
import { main } from "../src/main.ts";

const hash = "a".repeat(64);
let cwd: string;
let io: Io & { stderr: ReturnType<typeof vi.fn<(text: string) => void>> };

beforeEach(() => {
	cwd = realpathSync(mkdtempSync(join(tmpdir(), "melian-owed-usage-")));
	io = {
		cwd,
		env: {},
		color: false,
		stdout: vi.fn<(text: string) => void>(),
		stderr: vi.fn<(text: string) => void>(),
	};
});

afterEach(() => {
	rmSync(cwd, { recursive: true, force: true });
});

const errors = () => io.stderr.mock.calls.map(([text]) => text).join("");

// Each case is refused before Melian reads a repository, so the empty directory never matters.
describe("review --owed-from, --plan and --expect-plan", () => {
	it.each([
		[["coverage", "main...feature", "--owed-from", "dir:x"], "--owed-from is only available for review"],
		[
			["review", "main...feature", "--owed-from", "git:"],
			'--owed-from takes a store such as "dir:<path>" or "git:origin"',
		],
		[
			["review", "main...feature", "--owed-from", "dir:"],
			'--owed-from takes a store such as "dir:<path>" or "git:origin"',
		],
		[
			["review", "main...feature", "--owed-from", "xdir:a"],
			'--owed-from takes a store such as "dir:<path>" or "git:origin"',
		],
		[
			["review", "main...feature", "--owed-from", "origin"],
			'--owed-from takes a store such as "dir:<path>" or "git:origin"',
		],
		[["findings", "main...feature", "--plan", "p.json"], "--plan is only available for review and coverage"],
		[
			["review", "main...feature", "--owed-from", "dir:x", "--plan", "p.json"],
			"review --plan reads a plan, so it needs --expect-plan with the plan's sha256",
		],
		[
			["review", "main...feature", "--plan", "p.json", "--expect-plan", hash],
			"review --plan acts on the owed files of a store, so it needs --owed-from",
		],
		[["coverage", "main...feature", "--expect-plan", hash], "--expect-plan is only available for review"],
		[["review", "main...feature", "--owed-from", "dir:x", "--expect-plan", hash], "--expect-plan needs --plan"],
		[
			["review", "main...feature", "--owed-from", "dir:x", "--plan", "p.json", "--expect-plan", "A".repeat(64)],
			"--expect-plan takes the plan's sha256 as 64 lowercase hex digits",
		],
		[
			["review", "main...feature", "--owed-from", "dir:x", "--plan", "p.json", "--expect-plan", hash.slice(1)],
			"--expect-plan takes the plan's sha256 as 64 lowercase hex digits",
		],
		[
			["review", "main...feature", "--owed-from", "dir:store", "--records", "dir:store"],
			"--owed-from and --records name one store; a review writes its records apart from the store it reads",
		],
		[
			["review", "main...feature", "--owed-from", "dir:./store/", "--records", "dir:store"],
			"--owed-from and --records name one store; a review writes its records apart from the store it reads",
		],
	])("refuses %j", async (args, message) => {
		expect(await main(args, io)).toBe(64);
		expect(errors()).toBe(`melian: ${message}\nRun melian --help for usage.\n`);
	});

	it("takes 64 hex digits at the bound and refuses 65", async () => {
		const args = ["review", "main...feature", "--owed-from", "dir:x", "--plan", "p.json", "--expect-plan"];
		expect(await main([...args, `${hash}a`], io)).toBe(64);
		expect(errors()).toContain("--expect-plan takes the plan's sha256");
		io.stderr.mockClear();
		// Past parsing, a range outside a repository fails as not reviewed, never as usage.
		expect(await main([...args, hash], io)).not.toBe(64);
		expect(errors()).not.toContain("--expect-plan");
	});

	it.each([
		[["review", "main...feature", "--owed-from", "dir:a", "--records", "dir:b"]],
		[["review", "main...feature", "--owed-from", "git:origin", "--records", "dir:b"]],
	])("takes %j past usage, since an owed-only round's account names its basis", async (args) => {
		// Past parsing, a range outside a repository fails as not reviewed, never as usage.
		expect(await main(args, io)).not.toBe(64);
		expect(errors()).not.toContain("--records");
	});

	it("refuses one store named through a link, as one store", async () => {
		mkdirSync(join(cwd, "store"));
		symlinkSync(join(cwd, "store"), join(cwd, "link"));
		expect(await main(["review", "main...feature", "--owed-from", "dir:link", "--records", "dir:store"], io)).toBe(
			64,
		);
		expect(errors()).toContain("--owed-from and --records name one store");
	});

	it("refuses one store not made yet, named under a linked folder, as one store", async () => {
		mkdirSync(join(cwd, "real"));
		symlinkSync(join(cwd, "real"), join(cwd, "link"));
		expect(await main(["review", "main...feature", "--owed-from", "dir:link/s", "--records", "dir:real/s"], io)).toBe(
			64,
		);
		expect(errors()).toContain("--owed-from and --records name one store");
	});

	it("refuses one store named in another case, where the filesystem folds case", async (context) => {
		if (!hostFacts(cwd).caseFolds) {
			process.stderr.write(
				"skipped: this filesystem tells cases apart, so a directory has one spelling of its case\n",
			);
			context.skip();
		}
		mkdirSync(join(cwd, "store"));
		expect(await main(["review", "main...feature", "--owed-from", "dir:store", "--records", "dir:STORE"], io)).toBe(
			64,
		);
		expect(errors()).toContain("--owed-from and --records name one store");
	});

	it("refuses one store named through a bind mount, as one store", async (context) => {
		if (process.platform !== "linux" || process.getuid?.() !== 0) {
			process.stderr.write("skipped: only root on Linux can bind-mount a directory\n");
			context.skip();
		}
		mkdirSync(join(cwd, "store"));
		mkdirSync(join(cwd, "mounted"));
		execFileSync("mount", ["--bind", join(cwd, "store"), join(cwd, "mounted")]);
		try {
			expect(
				await main(["review", "main...feature", "--owed-from", "dir:store", "--records", "dir:mounted"], io),
			).toBe(64);
			expect(errors()).toContain("--owed-from and --records name one store");
		} finally {
			execFileSync("umount", [join(cwd, "mounted")]);
		}
	});

	it("tells two filesystems' roots apart, though they share an inode", async (context) => {
		if (process.platform !== "linux" || process.getuid?.() !== 0) {
			process.stderr.write("skipped: only root on Linux can mount a filesystem\n");
			context.skip();
		}
		const roots = ["one", "other"].map((name) => join(cwd, name));
		for (const root of roots) {
			mkdirSync(root);
			execFileSync("mount", ["-t", "tmpfs", "tmpfs", root]);
		}
		try {
			expect(
				await main(["review", "main...feature", "--owed-from", "dir:one", "--records", "dir:other"], io),
			).not.toBe(64);
			expect(errors()).not.toContain("name one store");
		} finally {
			for (const root of roots) execFileSync("umount", [root]);
		}
	});

	it("tells an existing store apart from one not made yet", async () => {
		mkdirSync(join(cwd, "a"));
		// Past parsing, a range outside a repository fails as not reviewed, there and nowhere sooner.
		expect(await main(["review", "main...feature", "--owed-from", "dir:a", "--records", "dir:b"], io)).toBe(2);
		expect(errors()).toBe(`melian: ${cwd} is not inside a git working tree\n`);
	});

	it("tells two existing stores apart", async () => {
		mkdirSync(join(cwd, "a"));
		mkdirSync(join(cwd, "b"));
		expect(await main(["review", "main...feature", "--owed-from", "dir:a", "--records", "dir:b"], io)).not.toBe(64);
		expect(errors()).not.toContain("name one store");
	});

	it("reads a deep path that does not exist without running out of stack", async () => {
		const deep = "a/".repeat(200_000);
		expect(
			await main(["review", "main...feature", "--owed-from", `dir:${deep}x`, "--records", `dir:${deep}y`], io),
		).not.toBe(64);
		expect(errors()).not.toContain("name one store");
	});

	it("leaves --records alone on a review without --owed-from", async () => {
		// Past parsing, a range outside a repository fails as not reviewed, never as usage.
		expect(await main(["review", "main...feature", "--records", "dir:b"], io)).not.toBe(64);
		expect(errors()).not.toContain("--records");
	});
});
