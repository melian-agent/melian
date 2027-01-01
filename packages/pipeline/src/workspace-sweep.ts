import { lstatSync, mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Owner, type Processes, ProcessTable } from "@melian-agent/core";
import type { WorkspaceAdapter } from "./workspace.ts";
import { purge } from "./workspace-files.ts";

// The folders a workspace and its adapters make, in the temporary directory or beside a kept prepare result. A command
// that outlives its Melian may still write the first two; nothing writes the rest once Melian is gone.
export const workspaceFolders = {
	workspace: "melian-workspace-",
	check: "melian-docker-check-",
	sandbox: "melian-sandbox-",
	client: "melian-docker-",
	npm: "melian-npm-",
	staging: ".staging-",
} as const;

// The label that names the owner of what an adapter's tool makes.
export const ownerLabel = "melian.owner";

const mounted: readonly string[] = [workspaceFolders.workspace, workspaceFolders.check];

// One command an adapter's tool still lists: the owner its label records, and the way to end it for good, which rejects
// when it may still run.
export interface LeftCommand {
	readonly owner: string;
	readonly end: () => Promise<void>;
}

let read: { readonly owner: Owner | undefined } | undefined;

// A new name for something this process makes, which names it as the owner, or `undefined` where it cannot say. The
// first answer stands for the process: a folder that named an owner its container did not would go while it still ran.
export function ownedName(length?: "whole" | "short"): string | undefined {
	read ??= { owner: current() };
	return read.owner?.name(length);
}

function current(): Owner | undefined {
	try {
		return Owner.current(new ProcessTable().list());
	} catch {
		return undefined;
	}
}

// Makes a folder of this process's own in `parent`, open to its user alone, whose name says who made it.
export function ownedFolder(prefix: string, parent: string = tmpdir()): string {
	const name = ownedName("short");
	if (name === undefined) return realpathSync(mkdtempSync(join(parent, prefix)));
	const path = join(parent, `${prefix}${name}`);
	mkdirSync(path, { mode: 0o700 });
	return realpathSync(path);
}

// Ends what a Melian that is gone left behind: each of its commands `adapter` still lists, then its folders. A folder a
// command may still write stays, so one goes only when its owner's commands were listed and all ended, or could not
// outlive it. Whatever Melian cannot tell is a dead run's own stays too. It never throws, so it fails no open.
export async function sweepWorkspaces(
	adapter: Pick<WorkspaceAdapter, "left">,
	processes: Processes = new ProcessTable(),
	parent: string = tmpdir(),
): Promise<void> {
	// Listed before the table is read: a run that starts later made nothing listed here, so it cannot read as gone.
	const names = await readdir(parent).catch(() => []);
	const commands = await adapter.left?.().catch(() => undefined);
	let table: ReturnType<Processes["list"]>;
	try {
		table = processes.list();
	} catch {
		return;
	}
	if (!Owner.lists(table)) return;
	const gone = (name: string) => {
		const owner = Owner.parse(name);
		return owner?.isHere() && owner.isGone(table) ? owner.pid : undefined;
	};
	const running = new Set<number>();
	for (const { owner, end } of commands ?? []) {
		const pid = gone(owner);
		if (pid !== undefined) await end().catch(() => running.add(pid));
	}
	for (const name of names)
		for (const prefix of Object.values(workspaceFolders)) {
			// A removal an earlier run began left the folder under its name with `.trash` added.
			const pid = name.startsWith(prefix) ? gone(name.slice(prefix.length).replace(/\.trash$/, "")) : undefined;
			if (pid === undefined || (mounted.includes(prefix) && (commands === undefined || running.has(pid)))) continue;
			const path = join(parent, name);
			if (ours(path)) await purge(path).catch(() => {});
		}
}

// Any user can make a folder of this name in a shared temporary directory.
function ours(path: string): boolean {
	const found = lstatSync(path, { throwIfNoEntry: false });
	return found?.isDirectory() === true && found.uid === process.getuid?.();
}
