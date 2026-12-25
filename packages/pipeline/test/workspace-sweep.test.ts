import {
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Owner, type ProcessEntry } from "@melian-agent/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type LeftCommand, ownedFolder, sweepWorkspaces, workspaceFolders } from "../src/workspace-sweep.ts";

const self: ProcessEntry = { pid: process.pid, ppid: process.ppid, start: "" };
const live = 4_000_001;
const dead = 4_000_002;
const table = { list: (): ProcessEntry[] => [self, { pid: live, ppid: 1, start: "" }] };
// A name as the process `pid` would have made it, on this host or another.
const by = (pid: number, host?: string) => {
	const [here, , ...uuid] = Owner.current([self])!.name().split("-");
	return [host ?? here, pid, ...uuid].join("-");
};

let parent: string;
let ended: string[];

beforeEach(() => {
	parent = mkdtempSync(join(tmpdir(), "melian-sweep-test-"));
	ended = [];
});

afterEach(() => {
	vi.restoreAllMocks();
	rmSync(parent, { recursive: true, force: true });
});

function folder(prefix: string, name: string): string {
	mkdirSync(join(parent, `${prefix}${name}`, "copy-1"), { recursive: true });
	writeFileSync(join(parent, `${prefix}${name}`, "copy-1", "file"), "x");
	return `${prefix}${name}`;
}

const command = (owner: string, end = async () => {}): LeftCommand => ({
	owner,
	end: async () => {
		ended.push(owner);
		await end();
	},
});
const listing = (...commands: LeftCommand[]) => ({ left: async () => commands });
const { outlives, ends } = workspaceFolders;

describe("sweepWorkspaces", () => {
	it("ends a dead run's commands, then removes its folders, and touches no live run's", async () => {
		const [gone, kept] = [by(dead), by(live)];
		folder(outlives, gone);
		folder(ends, by(dead));
		const lives = [folder(outlives, kept), folder(ends, by(live)), folder(outlives, by(process.pid))];
		await sweepWorkspaces(listing(command(gone), command(kept)), table, parent);
		expect(ended).toEqual([gone]);
		expect(readdirSync(parent).sort()).toEqual(lives.sort());
	});

	it("keeps every folder of a run one of whose commands may still run", async () => {
		const stuck = folder(outlives, by(dead));
		const other = by(dead + 1);
		folder(outlives, other);
		await sweepWorkspaces(
			listing(
				command(by(dead), () => Promise.reject(new Error("still running"))),
				command(other),
			),
			table,
			parent,
		);
		expect(readdirSync(parent)).toEqual([stuck]);
	});

	it.each([
		["cannot list its commands", { left: () => Promise.reject(new Error("no daemon")) }],
		["has no way to ask", {}],
	])("keeps a folder a command may still write where the adapter %s", async (_, adapter) => {
		const kept = folder(outlives, by(dead));
		folder(ends, by(dead));
		await sweepWorkspaces(adapter, table, parent);
		expect(readdirSync(parent)).toEqual([kept]);
	});

	it.each([
		["made on another host or in another process namespace", by(dead, "0".repeat(16))],
		["that names no owner, as an earlier build's did", "2lExBe"],
	])("keeps what a run %s left", async (_, name) => {
		const kept = [folder(outlives, name), folder(ends, name)];
		await sweepWorkspaces(listing(command(name)), table, parent);
		expect(ended).toEqual([]);
		expect(readdirSync(parent).sort()).toEqual(kept.sort());
	});

	it.each([
		[
			"cannot be read",
			() => {
				throw new Error("ps failed");
			},
		],
		["does not list this process", () => []],
	])("ends and removes nothing when the process table %s", async (_, list) => {
		const kept = folder(outlives, by(dead));
		await sweepWorkspaces(listing(command(by(dead))), { list }, parent);
		expect(ended).toEqual([]);
		expect(readdirSync(parent)).toEqual([kept]);
	});

	// A run that started after the table was read would be in no table, and read as gone.
	it("lists the folders and the commands before it reads the process table", async () => {
		const order: string[] = [];
		folder(outlives, by(dead));
		await sweepWorkspaces(
			{
				left: async () => {
					order.push("commands");
					return [];
				},
			},
			{
				list: () => {
					order.push("table");
					folder(outlives, by(dead + 1));
					return table.list();
				},
			},
			parent,
		);
		expect(order).toEqual(["commands", "table"]);
		expect(readdirSync(parent)).toHaveLength(1);
	});

	it("finishes a removal that an earlier run began", async () => {
		mkdirSync(join(parent, `${folder(outlives, by(dead))}.trash`));
		const half = folder(outlives, by(dead));
		mkdirSync(join(parent, `${half}.trash`));
		rmSync(join(parent, half), { recursive: true });
		await sweepWorkspaces(listing(), table, parent);
		expect(readdirSync(parent)).toEqual([]);
	});

	it("leaves a link and a file under a workspace's name, and anything under another", async () => {
		const outside = mkdtempSync(join(tmpdir(), "melian-sweep-outside-"));
		writeFileSync(join(outside, "keep"), "x");
		symlinkSync(outside, join(parent, `${outlives}${by(dead)}`));
		writeFileSync(join(parent, `${ends}${by(dead)}`), "x");
		folder("melian-other-", by(dead));
		await sweepWorkspaces(listing(), table, parent);
		expect(readdirSync(parent)).toHaveLength(3);
		expect(existsSync(join(outside, "keep"))).toBe(true);
		rmSync(outside, { recursive: true });
	});

	// A process table can hide another user's processes, so a folder of theirs would read as a dead run's.
	it("leaves a folder another user owns", async () => {
		const kept = folder(ends, by(dead));
		const uid = process.getuid!();
		vi.spyOn(process, "getuid").mockReturnValue(uid + 1);
		await sweepWorkspaces(listing(), table, parent);
		expect(readdirSync(parent)).toEqual([kept]);
	});

	it("does nothing, and throws nothing, where the temporary directory cannot be listed", async () => {
		await sweepWorkspaces(listing(command(by(dead))), table, join(parent, "absent"));
		expect(ended).toHaveLength(1);
	});
});

describe("ownedFolder", () => {
	it("still makes a folder, which names no owner, where the process table cannot be read", async () => {
		vi.resetModules();
		const core = await import("@melian-agent/core");
		vi.spyOn(core.ProcessTable.prototype, "list").mockImplementation(() => {
			throw new Error("ps failed");
		});
		const fresh = await import("../src/workspace-sweep.ts");
		expect(fresh.ownedName()).toBeUndefined();
		const path = fresh.ownedFolder(outlives, parent);
		expect(readdirSync(parent)).toHaveLength(1);
		expect(path.slice(path.indexOf(outlives) + outlives.length)).toMatch(/^\w{6}$/);
	});

	it("names this process as its owner, and opens to its user alone", () => {
		const path = ownedFolder(outlives, parent);
		expect(Owner.parse(path.slice(path.indexOf(outlives) + outlives.length))).toMatchObject({ pid: process.pid });
		expect(lstatSync(path).mode & 0o777).toBe(0o700);
		expect(ownedFolder(outlives, parent)).not.toBe(path);
	});
});
