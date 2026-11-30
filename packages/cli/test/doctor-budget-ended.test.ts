import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Io } from "../src/commands.ts";
import { doctor } from "../src/doctor.ts";

let directory: string;
let repo: string;
let output: string;
let io: Io;

beforeEach(() => {
	directory = mkdtempSync(join(tmpdir(), "melian-doctor-budget-ended-"));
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
	rmSync(directory, { recursive: true, force: true });
});

function lens(path: string, budget: string): void {
	mkdirSync(join(repo, path, ".melian", "lenses", "correctness"), { recursive: true });
	writeFileSync(
		join(repo, path, ".melian", "lenses", "correctness", "LENS.md"),
		["---", "name: correctness", "extends: correctness", budget, "---", ""].join("\n"),
	);
}

const removed =
	/^warn\s+plan\s+(\S+): "budget\.ended" is no longer a lens setting: a lens that reaches a budget always counts as run, with a note; remove it$/gm;

describe("doctor on budget.ended", { timeout: 60_000 }, () => {
	it("says a lens file that sets budget.ended must drop it, naming the file", async () => {
		lens(".", "budget: { ended: count }");
		await doctor(io);
		expect([...output.matchAll(removed)].map((match) => match[1])).toEqual([".melian/lenses/correctness/LENS.md"]);
	});

	it("says nothing of budget.ended when no lens file sets it", async () => {
		lens(".", "budget: { tools: 20 }");
		await doctor(io);
		expect(output).toContain("plan");
		expect(output).not.toContain("budget.ended");
	});
});
