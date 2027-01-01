import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Standards, StandardsInventory, standardsLimits } from "@melian-agent/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Io } from "../src/commands.ts";
import { doctor } from "../src/doctor.ts";

let directory: string;
let repo: string;
let output: string;
let io: Io;

beforeEach(() => {
	directory = mkdtempSync(join(tmpdir(), "melian-doctor-inventory-"));
	repo = join(directory, "repo");
	mkdirSync(repo);
	execFileSync("git", ["init", "--quiet"], { cwd: repo });
	output = "";
	io = {
		cwd: repo,
		env: {
			PATH: process.env.PATH,
			XDG_CONFIG_HOME: directory,
			PI_CODING_AGENT_DIR: directory,
			MELIAN_STATE_DIR: join(directory, "state"),
			GITHUB_TOKEN: "test-token",
		},
		stdout: (text) => {
			output += text;
		},
		stderr: (text) => {
			throw new Error(text);
		},
		color: false,
	};
});

afterEach(() => {
	vi.restoreAllMocks();
	rmSync(directory, { recursive: true, force: true });
});

describe("doctor standards branches", { timeout: 60_000 }, () => {
	it("omits the standards check outside a repository", async () => {
		const inspect = vi.spyOn(StandardsInventory, "inspect");
		await doctor({ ...io, cwd: directory });
		expect(inspect).not.toHaveBeenCalled();
		expect(output).not.toMatch(/^(?:ok|warn)\s+standards\s/m);
	});

	it("prints an empty inventory without a path separator", async () => {
		await doctor(io);
		expect(output).toMatch(/^ok\s+standards\s+0 files, 0 bytes$/m);
	});

	it.each([new Error("bad\n\u001b[31mpath"), "bad\n\u001b[31mpath"])(
		"renders an inventory failure as visible text: %s",
		async (failure) => {
			vi.spyOn(StandardsInventory, "inspect").mockRejectedValueOnce(failure);
			await doctor(io);
			expect(output).toMatch(/^warn\s+standards\s+bad\\u000a\\u001b\[31mpath$/m);
			expect(output).not.toContain("\u001b");
		},
	);

	it("counts unequal oversized and symlink warnings", async () => {
		for (const name of ["AGENTS.md", "CLAUDE.md"])
			writeFileSync(join(repo, name), "x".repeat(standardsLimits.fileBytes + 1));
		for (const name of ["a", "b", "c"]) {
			mkdirSync(join(repo, name));
			symlinkSync("../AGENTS.md", join(repo, name, "AGENTS.md"));
		}
		await doctor(io);
		expect(output).toMatch(/^warn\s+standards\s+2 files, .*; 2 over 256 KiB; 3 symlinks skipped$/m);
	});

	it("names a remainder made entirely of skipped symlinks", async () => {
		for (let index = 0; index < 12; index++) {
			const path = join(repo, `p${String(index).padStart(2, "0")}`);
			mkdirSync(path);
			symlinkSync("missing.md", join(path, "AGENTS.md"));
		}
		await doctor(io);
		expect(output).toMatch(/^warn\s+standards\s+0 files, 0 bytes; .*2 more skipped symlinks; 12 symlinks skipped$/m);
		expect(output).not.toContain("and 0 more");
	});

	it("reads a lens in a folder with no standards of its own, and says when it cannot read them", async () => {
		mkdirSync(join(repo, "packages/app/.melian/lenses/conventions"), { recursive: true });
		writeFileSync(
			join(repo, "packages/app/.melian/lenses/conventions/LENS.md"),
			"---\nname: conventions\nextends: conventions\nstandards: { name: [AGENTS.md#Gone] }\n---\n",
		);
		writeFileSync(join(repo, "AGENTS.md"), "# Rules\n");
		await doctor(io);
		expect(output).toMatch(
			/^warn\s+lookups\s+lens\.conventions names AGENTS\.md#Gone, which gives it nothing to look up/m,
		);
		output = "";
		const failed = vi.spyOn(Standards, "load").mockRejectedValue(new Error("no\u001b read"));
		await doctor(io);
		failed.mockRestore();
		expect(output).toMatch(/^warn\s+lookups\s+no\\u001b read$/m);
	});

	it("checks the lens folder and its ancestors without borrowing a sibling’s imports", async () => {
		const lens = join(repo, "app/.melian/lenses/conventions");
		mkdirSync(lens, { recursive: true });
		mkdirSync(join(repo, "other"));
		writeFileSync(
			join(lens, "LENS.md"),
			'---\nname: conventions\nextends: conventions\nstandards: { name: ["AGENTS.md", "guide.md"] }\n---\n',
		);
		writeFileSync(join(repo, "AGENTS.md"), "# Root\n");
		writeFileSync(join(repo, "other/AGENTS.md"), "@../guide.md\n");
		writeFileSync(join(repo, "guide.md"), "# Guide\n");
		await doctor(io);
		expect(output).toMatch(/^warn\s+lookups\s+lens\.conventions names guide\.md,/m);
		expect(output).not.toMatch(/lookups.*names AGENTS\.md/);
	});

	it("checks the lens folder even before its first matching source file exists", async () => {
		const lens = join(repo, "app/.melian/lenses/conventions");
		mkdirSync(lens, { recursive: true });
		writeFileSync(
			join(lens, "LENS.md"),
			'---\nname: conventions\nextends: conventions\npaths: ["src/**"]\nstandards: { name: ["guide.md"] }\n---\n',
		);
		writeFileSync(join(repo, "app/AGENTS.md"), "@../guide.md\n");
		writeFileSync(join(repo, "guide.md"), "# Rule\n");
		await doctor(io);
		expect(output).toMatch(/^ok\s+lookups\s+lens\.conventions looks up 1/m);
	});

	it("uses the reviewer’s personal lens paths for lookups", async () => {
		const lens = join(repo, ".melian/lenses/conventions");
		mkdirSync(lens, { recursive: true });
		mkdirSync(join(repo, "other"));
		mkdirSync(join(directory, "melian"), { recursive: true });
		writeFileSync(
			join(lens, "LENS.md"),
			'---\nname: conventions\nextends: conventions\npaths: ["app/**"]\nstandards: { name: ["guide.md"] }\n---\n',
		);
		writeFileSync(join(repo, "other/a.ts"), "");
		writeFileSync(join(repo, "other/AGENTS.md"), "@../guide.md\n");
		writeFileSync(join(repo, "guide.md"), "# Rule\n");
		writeFileSync(join(directory, "melian/config.yaml"), 'lenses:\n  conventions:\n    paths: ["other/**"]\n');
		await doctor(io);
		expect(output).toMatch(/^ok\s+lookups\s+lens\.conventions looks up 1/m);
	});

	it("warns when two standards names compete for the same lookup", async () => {
		const lens = join(repo, ".melian/lenses/conventions");
		mkdirSync(lens, { recursive: true });
		writeFileSync(
			join(lens, "LENS.md"),
			'---\nname: conventions\nextends: conventions\nstandards: { name: ["a.md#Rule", "a.md?Rule"] }\n---\n',
		);
		writeFileSync(join(repo, "AGENTS.md"), "@a.md @a.md#Rule\n");
		writeFileSync(join(repo, "a.md"), "# Rule\n");
		writeFileSync(join(repo, "a.md#Rule"), "Other text\n");
		await doctor(io);
		expect(output).toMatch(/^warn\s+lookups\s+lens\.conventions names a\.md\?Rule, which gives it nothing/m);
	});

	it("gives the nearest folder first claim on a shared lookup name", async () => {
		const lens = join(repo, ".melian/lenses/conventions");
		mkdirSync(lens, { recursive: true });
		mkdirSync(join(repo, "app"));
		writeFileSync(
			join(lens, "LENS.md"),
			'---\nname: conventions\nextends: conventions\npaths: ["app/**/*.ts"]\nstandards: { name: ["a.md#Rule", "a.md?Rule"] }\n---\n',
		);
		writeFileSync(join(repo, "AGENTS.md"), "@a.md\n");
		writeFileSync(join(repo, "a.md"), "# Rule\n");
		writeFileSync(join(repo, "app/a.ts"), "");
		writeFileSync(join(repo, "app/AGENTS.md"), "@../a.md#Rule\n");
		writeFileSync(join(repo, "a.md#Rule"), "Nearest guide\n");
		await doctor(io);
		expect(output).toMatch(/^warn\s+lookups\s+lens\.conventions names a\.md#Rule, which gives it nothing/m);
		expect(output).not.toMatch(/lookups.*names a\.md\?Rule/);
	});

	it("checks imports only from folders with source paths the lens reviews", async () => {
		const lens = join(repo, ".melian/lenses/conventions");
		mkdirSync(lens, { recursive: true });
		mkdirSync(join(repo, "app/src"), { recursive: true });
		mkdirSync(join(repo, "other"));
		writeFileSync(
			join(lens, "LENS.md"),
			'---\nname: conventions\nextends: conventions\npaths: ["app/src/**"]\nstandards: { name: ["guide*.md#Rule"] }\n---\n',
		);
		writeFileSync(join(repo, "app/src/a.ts"), "");
		writeFileSync(join(repo, "other/AGENTS.md"), "@../guide1.md\n");
		writeFileSync(join(repo, "guide1.md"), "# Rule\n");
		await doctor(io);
		expect(output).toMatch(/^warn\s+lookups.*nothing to look up/m);
		output = "";
		writeFileSync(join(repo, "app/AGENTS.md"), "@../guide1.md\n");
		writeFileSync(join(repo, "guide1.md"), "# Rule\n## Rule\n");
		await doctor(io);
		expect(output).toMatch(/^ok\s+lookups/m);
		output = "";
		writeFileSync(join(repo, "app/src/AGENTS.md"), "@../../guide\u001b2.md\n");
		writeFileSync(join(repo, "guide\u001b2.md"), "# Other\n");
		await doctor(io);
		expect(output).toMatch(/^warn\s+lookups.*guide\\u001b2\.md/m);
		expect(output).not.toContain("\u001b");
	});

	it("does not count a guide imported only beneath a nearer lens definition", async () => {
		for (const folder of ["", "app"]) {
			const lens = join(repo, folder, ".melian/lenses/conventions");
			mkdirSync(lens, { recursive: true });
			writeFileSync(
				join(lens, "LENS.md"),
				"---\nname: conventions\nextends: conventions\nstandards: " +
					(folder ? "false" : '{ name: ["guide.md"] }') +
					"\n---\n",
			);
		}
		writeFileSync(join(repo, "app/AGENTS.md"), "@../guide.md\n");
		writeFileSync(join(repo, "guide.md"), "# Rule\n");
		await doctor(io);
		expect(output).toMatch(/^warn\s+lookups.*names guide\.md, which gives it nothing/m);
	});

	it.each(["# Other", "# Rule\n# Rule"])(
		"warns when one file under a glob lacks a unique section (%s)",
		async (heading) => {
			const lens = join(repo, ".melian/lenses/conventions");
			mkdirSync(lens, { recursive: true });
			writeFileSync(
				join(lens, "LENS.md"),
				'---\nname: conventions\nextends: conventions\nstandards: { name: ["guide*.md#Rule"] }\n---\n',
			);
			writeFileSync(join(repo, "AGENTS.md"), "@guide1.md @guide2.md\n");
			writeFileSync(join(repo, "guide1.md"), "# Rule\n");
			writeFileSync(join(repo, "guide2.md"), `${heading}\n`);
			await doctor(io);
			expect(output).toMatch(/^warn\s+lookups\s+.*guide2\.md/m);
		},
	);

	it("says which standards a lens looks up, and warns of a name that no standard has", async () => {
		const names = (...list: string[]) => {
			mkdirSync(join(repo, ".melian/lenses/conventions"), { recursive: true });
			writeFileSync(
				join(repo, ".melian/lenses/conventions/LENS.md"),
				`---\nname: conventions\nextends: conventions\nstandards: { name: ${JSON.stringify(list)} }\n---\n`,
			);
		};
		writeFileSync(join(repo, "AGENTS.md"), "# Rules\n\n@guide.md\n\n## Learnings\n\nOne.\n");
		writeFileSync(join(repo, "guide.md"), "# Guide\n");
		await doctor(io);
		expect(output).not.toMatch(/^\w+\s+lookups\s/m);
		names("guide.md", "AGENTS.md#Learnings");
		output = "";
		await doctor(io);
		expect(output).toMatch(/^ok\s+lookups\s+lens\.conventions looks up 2$/m);
		names("guide.md", "AGENTS.md#Lessons", "docs/\u001b*.md");
		output = "";
		await doctor(io);
		expect(output).toMatch(
			/^warn\s+lookups\s+lens\.conventions names AGENTS\.md#Lessons, which gives it nothing to look up; lens\.conventions names docs\/\\u001b\*\.md, which gives it nothing to look up; unlisted text is carried only if it fits$/m,
		);
	});
});
