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
import { basename, join } from "node:path";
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
// A tool that lists each command until it has ended.
const listing = (...commands: LeftCommand[]) => {
	let left = commands.map((each) => ({
		owner: each.owner,
		end: async () => {
			await each.end();
			left = left.filter(({ owner }) => owner !== each.owner);
		},
	}));
	return { left: async () => left };
};
const { workspace: outlives, check, sandbox: ends } = workspaceFolders;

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
		const stuck = [folder(outlives, by(dead)), folder(check, by(dead))];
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
		expect(readdirSync(parent).sort()).toEqual(stuck.sort());
	});

	// Finding bbf560e7c037f4f2: the one listing was read before anything ended, so a command that started late was missed.
	it("keeps the folder of a run whose command is listed once the others have ended", async () => {
		const kept = [folder(outlives, by(dead)), folder(check, by(dead))];
		folder(ends, by(dead));
		const lists: LeftCommand[][] = [[], [command(by(dead))]];
		await sweepWorkspaces({ left: async () => lists.shift()! }, table, parent);
		expect(ended).toEqual([]);
		expect(readdirSync(parent).sort()).toEqual(kept.sort());
	});

	// Findings 34b58f82356af086 and 2a2da127723d2560: an owner Melian could not read passed for somebody else's.
	it.each(["", "unknown", `${dead}@1766000000000`])(
		"keeps every mounted folder for a command whose owner reads %j, and ends the others",
		async (owner) => {
			const kept = folder(outlives, by(dead));
			folder(ends, by(dead));
			const gone = by(dead);
			await sweepWorkspaces(listing(command(owner), command(gone)), table, parent);
			expect(ended).toEqual([gone]);
			expect(readdirSync(parent)).toEqual([kept]);
		},
	);

	// Finding 8ca2a02df42a2de2: no test had the first listing work and the last one fail.
	it("keeps every mounted folder when the last listing fails, though the first held nothing", async () => {
		const kept = [folder(outlives, by(dead)), folder(check, by(dead))];
		folder(ends, by(dead));
		const answers = [async () => [], () => Promise.reject(new Error("no daemon"))];
		await sweepWorkspaces({ left: () => answers.shift()!() }, table, parent);
		expect(readdirSync(parent).sort()).toEqual(kept.sort());
	});

	// Finding 6c011cc685dddfeb: no test had the first listing fail and the last one work.
	it("removes a dead run's folders by the last listing, though the first failed", async () => {
		folder(outlives, by(dead));
		folder(check, by(dead));
		const answers = [() => Promise.reject(new Error("no daemon")), async () => []];
		await sweepWorkspaces({ left: () => answers.shift()!() }, table, parent);
		expect(readdirSync(parent)).toEqual([]);
	});

	it("lists once where no folder waits for the answer", async () => {
		folder(ends, by(dead));
		folder(outlives, by(live));
		let lists = 0;
		const left = async () => {
			lists += 1;
			return [];
		};
		await sweepWorkspaces({ left }, table, parent);
		expect(lists).toBe(1);
		expect(readdirSync(parent)).toHaveLength(1);
	});

	it.each([
		["cannot list its commands", { left: () => Promise.reject(new Error("no daemon")) }],
		["has no way to ask", {}],
	])("keeps a folder a command may still write where the adapter %s", async (_, adapter) => {
		const kept = [folder(outlives, by(dead)), folder(check, by(dead))];
		folder(ends, by(dead));
		await sweepWorkspaces(adapter, table, parent);
		expect(readdirSync(parent).sort()).toEqual(kept.sort());
	});

	it.each([
		["made on another host or in another process namespace", by(dead, "0".repeat(16))],
		["that names no owner, as an earlier build's did", "2lExBe"],
		["that holds .trash before its end", `${by(dead).slice(0, -1)}.trash${by(dead).slice(-1)}`],
	])("keeps what a run %s left", async (_, name) => {
		const kept = [folder(outlives, name), folder(ends, name)];
		await sweepWorkspaces(listing(command(name)), table, parent);
		expect(ended).toEqual([]);
		expect(readdirSync(parent).sort()).toEqual(kept.sort());
	});

	// Finding R6: where process 1 reaps no child, a killed Melian stays in the table as a zombie for good.
	it("takes an owner that has exited, and only waits to be reaped, as gone", async () => {
		folder(outlives, by(live));
		const list = () => [self, { pid: live, ppid: 1, start: "", state: "Zs" }];
		await sweepWorkspaces(listing(), { list }, parent);
		expect(readdirSync(parent)).toEqual([]);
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
		expect(order).toEqual(["commands", "table", "commands"]);
		expect(readdirSync(parent)).toHaveLength(1);
	});

	it("finishes a removal that an earlier run began", async () => {
		mkdirSync(join(parent, `${folder(outlives, by(dead))}.trash`));
		mkdirSync(join(parent, `${outlives}${by(dead)}.trash`));
		await sweepWorkspaces(listing(), table, parent);
		expect(readdirSync(parent)).toEqual([]);
	});

	// Findings e8aa1cc7109d0675 and R7: one entry of ours stood for the other beside it. A file stands for another
	// user's folder here, since both fail the one check, and only root can give a folder away.
	it.each(["", ".trash"])("removes its own folder and leaves what is not beside it: %j", async (theirs) => {
		const name = folder(outlives, by(dead));
		mkdirSync(join(parent, `${name}.trash`));
		rmSync(join(parent, `${name}${theirs}`), { recursive: true });
		writeFileSync(join(parent, `${name}${theirs}`), "");
		await sweepWorkspaces(listing(), table, parent);
		expect(readdirSync(parent)).toEqual([`${name}${theirs}`]);
	});

	it.each(["melian-docker-check-", "melian-docker-", "melian-npm-", ".staging-"])(
		"removes a dead run's %s folder",
		async (prefix) => {
			folder(prefix, by(dead));
			const kept = folder(prefix, by(live));
			await sweepWorkspaces(listing(), table, parent);
			expect(readdirSync(parent)).toEqual([kept]);
		},
	);

	it("leaves a link and a file under a workspace's name, and anything under another", async () => {
		const outside = join(parent, "outside");
		mkdirSync(outside);
		writeFileSync(join(outside, "keep"), "x");
		symlinkSync(outside, join(parent, `${outlives}${by(dead)}`));
		writeFileSync(join(parent, `${ends}${by(dead)}`), "x");
		folder("melian-other-", by(dead));
		await sweepWorkspaces(listing(), table, parent);
		expect(readdirSync(parent)).toHaveLength(4);
		expect(existsSync(join(outside, "keep"))).toBe(true);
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
		// Finding R1: a name the process found later would have named the folder and not the container beside it.
		vi.restoreAllMocks();
		expect(fresh.ownedName()).toBeUndefined();
		expect(readdirSync(parent)).toHaveLength(1);
		expect(path.slice(path.indexOf(outlives) + outlives.length)).toMatch(/^\w{6}$/);
	});

	// Finding e816f3ef0e58f6a5: a socket's path holds 107 bytes, and a tool makes its own under a command's TMPDIR.
	it("leaves room for a socket's path below it", () => {
		const longest = `/tmp/${basename(ownedFolder(ends, parent)).replace(`-${process.pid}-`, "-4194304-")}/tmp/`;
		expect(longest.length).toBeLessThanOrEqual(60);
	});

	it("names this process as its owner, and opens to its user alone", () => {
		const path = ownedFolder(outlives, parent);
		expect(Owner.parse(path.slice(path.indexOf(outlives) + outlives.length))).toMatchObject({ pid: process.pid });
		expect(lstatSync(path).mode & 0o777).toBe(0o700);
		expect(ownedFolder(outlives, parent)).not.toBe(path);
	});
});
