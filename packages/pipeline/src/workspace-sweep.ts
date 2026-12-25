import { lstatSync, mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Owner, type Processes, ProcessTable } from "@melian-agent/core";
import type { WorkspaceAdapter } from "./workspace.ts";
import { WorkspaceTree } from "./workspace-files.ts";

/** The folders a workspace makes in the temporary directory, by whether a command there can outlive its Melian. */
export const workspaceFolders = { outlives: "melian-workspace-", ends: "melian-sandbox-" } as const;

/** One command still listed by an adapter's tool: the owner its label records, and the way to end it for good. */
export interface LeftCommand {
	readonly owner: string;
	/** Ends the command. Rejects when it may still run. */
	readonly end: () => Promise<void>;
}

let own: Owner | undefined;

/** A new name for something this process makes, which names it as the owner, or `undefined` where it cannot say. */
export function ownedName(): string | undefined {
	try {
		own ??= Owner.current(new ProcessTable().list());
	} catch {}
	return own?.name();
}

/** Makes a folder of this process's own in `parent`, open to its user alone, whose name says who made it. */
export function ownedFolder(prefix: string, parent: string = tmpdir()): string {
	const name = ownedName();
	if (name === undefined) return realpathSync(mkdtempSync(join(parent, prefix)));
	const path = join(parent, `${prefix}${name}`);
	mkdirSync(path, { mode: 0o700 });
	return realpathSync(path);
}

/**
 * Ends what a Melian that is gone left behind: each of its commands `adapter` still lists, then its folders. A folder a
 * command may still write stays, so one goes only when its owner's commands were listed and all ended, or could not
 * outlive it. Whatever Melian cannot tell is a dead run's own stays too. It never throws, so it fails no open.
 */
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
	for (const name of new Set(names.map((each) => each.replace(/\.trash$/, "")))) {
		const prefix = Object.values(workspaceFolders).find((each) => name.startsWith(each));
		const pid = prefix === undefined ? undefined : gone(name.slice(prefix.length));
		if (pid === undefined) continue;
		if (prefix === workspaceFolders.outlives && (commands === undefined || running.has(pid))) continue;
		const path = join(parent, name);
		if (ours(path) || ours(`${path}.trash`)) await WorkspaceTree.at(path).remove();
	}
}

// Any user can make a folder of this name in a shared temporary directory.
function ours(path: string): boolean {
	const found = lstatSync(path, { throwIfNoEntry: false });
	return found?.isDirectory() === true && found.uid === process.getuid?.();
}
