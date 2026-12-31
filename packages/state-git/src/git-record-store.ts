import { randomUUID } from "node:crypto";
import { join } from "node:path";
import {
	checkCellValue,
	checkChangeset,
	disposalMark,
	disposedError,
	type PayloadChecks,
	type Processes,
	ProcessTable,
	type RecordCell,
	type RecordEnvelope,
	RecordError,
	type RecordStore,
	recordLimit,
	SharedRecord,
} from "@melian-agent/core";
import { type Clock, Deadline, systemClock } from "./deadline.ts";
import { RecordRepository, type Sweep, type TreeChange } from "./repository.ts";
import { type Cell, cellBytes, cellPath, type Judged, StateTree } from "./state-tree.ts";
import { TipSize } from "./tip-size.ts";

/** Where a {@link GitRecordStore} keeps its repository and which branch of which remote it holds. */
export type GitRecordStoreOptions = {
	/** The directory that holds the store's own bare repository, `records.git`: the clone's state directory. */
	readonly directory: string;
	/** The remote's URL, the clone's `origin`. */
	readonly remote: string;
	/** The branch, `melian/state` unless a test or a trial names another. */
	readonly branch?: string;
	/** The kinds `add` can check; a round needs none. */
	readonly payloads?: PayloadChecks;
	/** How long one call may take, two minutes unless given. */
	readonly deadlineMs?: number;
	readonly clock?: Clock;
	/** The process table the store reads to tell whose leftovers are stale, core's `ProcessTable` unless a test gives another. */
	readonly processes?: Processes;
};

// A lost race waits a random time below this bound, which doubles from the first to the last, past one push's time.
const firstBackoffMs = 50;
const defaultDeadlineMs = 120_000;
const lastBackoffMs = 8_000;

type Write<T> = { readonly changes: readonly TreeChange[]; readonly value: T };

/**
 * What {@link GitRecordStore.retire} did with each changeset it was given: removed its folder, kept it because the
 * folder holds a cell, a lease or a disposal mark, or because its pull request is not known to be merged, kept it
 * because the folder's tree changed since it was seen, kept it because the folder holds a stray, found no folder
 * there, or kept it unjudged because judging it would take the call past the store's entry or byte limit, for a later
 * call to retire.
 */
export type Retirement = {
	readonly removed: readonly string[];
	readonly kept: readonly string[];
	readonly changed: readonly string[];
	readonly strays: readonly string[];
	readonly absent: readonly string[];
	readonly deferred: readonly string[];
};

/**
 * The record store of rule 12 of [the shared record
 * decision](../../../docs/decisions/2026-11-13-shared-record-behind-a-store-port.md), on a branch of a git remote. A
 * record is a plain JSON file at its `record.path` and a changeset's cell is `changesets/<changeset>/cell.json`. Every
 * call fetches the branch, its whole history, into the store's own repository, so it answers fresh or fails with
 * `RecordError` `unreachable`. Only a read given the tip an earlier call read, as `readAt` can be, fetches nothing. A
 * write builds one commit with git's plumbing and pushes it leased on the tip it fetched, retrying a
 * lost race until the deadline. A file the store did not write refuses every call on the changeset whose folder holds
 * it, or every call when it sits anywhere else, by [the amending decision](../../../docs/decisions/2026-11-14-git-record-store-refuses-by-location.md).
 */
export class GitRecordStore implements RecordStore {
	readonly #repository: RecordRepository;
	readonly #remote: string;
	readonly #branch: string;
	readonly #payloads: PayloadChecks;
	readonly #deadlineMs: number;
	readonly #clock: Clock;
	readonly #judged = new Map<string, Judged>();
	#closed = false;
	/** What opening the store swept from its directory, for `melian doctor` to report. */
	readonly sweep: Sweep;

	private constructor(repository: RecordRepository, sweep: Sweep, options: GitRecordStoreOptions) {
		this.#repository = repository;
		this.sweep = sweep;
		this.#remote = options.remote;
		this.#branch = options.branch ?? "melian/state";
		this.#payloads = options.payloads ?? {};
		this.#deadlineMs = options.deadlineMs ?? defaultDeadlineMs;
		this.#clock = options.clock ?? systemClock;
	}

	/**
	 * Opens the store, creating its repository in `options.directory` when it is not there, and sweeps what calls whose
	 * process has gone left there. Reaches no remote.
	 */
	static async open(options: GitRecordStoreOptions): Promise<GitRecordStore> {
		const deadline = Deadline.after(options.clock ?? systemClock, options.deadlineMs ?? defaultDeadlineMs);
		const processes = options.processes ?? new ProcessTable();
		const repository = await RecordRepository.open(join(options.directory, "records.git"), deadline, processes);
		return new GitRecordStore(repository, await repository.sweep(deadline, processes), options);
	}

	#check(changeset: string): void {
		if (this.#closed) throw new RecordError("closed", "the record store is closed");
		checkChangeset(changeset);
	}

	#deadline(): Deadline {
		return Deadline.after(this.#clock, this.#deadlineMs);
	}

	async #tree(deadline: Deadline): Promise<{ tip: string | undefined; tree: StateTree }> {
		const tip = await this.#repository.fetch(this.#remote, this.#branch, deadline);
		return {
			tip,
			tree:
				tip === undefined
					? StateTree.empty()
					: await StateTree.read(this.#repository, this.#branch, tip, this.#judged, deadline),
		};
	}

	/**
	 * Every entry the branch holds that the store did not write, wherever it sits, for `melian doctor` to name. Reads
	 * and never pushes.
	 */
	async strays(): Promise<string[]> {
		if (this.#closed) throw new RecordError("closed", "the record store is closed");
		return (await this.#tree(this.#deadline())).tree.strays;
	}

	// Reads the tip, lets `decide` say what to change, and pushes one commit, until it lands or the deadline passes.
	async #write<T>(decide: (tree: StateTree) => Write<T>): Promise<T> {
		return this.#land(async (tip, deadline) => {
			const tree =
				tip === undefined
					? StateTree.empty()
					: await StateTree.read(this.#repository, this.#branch, tip, this.#judged, deadline);
			const { changes, value } = decide(tree);
			if (changes.length === 0) return { value };
			const commit = await this.#repository.commit(tip, changes, deadline);
			await StateTree.measure(this.#repository, this.#branch, commit, deadline);
			return { commit, value };
		});
	}

	// Fetches the tip, lets `build` make a commit on it, and pushes it leased on that tip, until it lands or the deadline
	// passes. A lost race fetches and builds again.
	async #land<T>(
		build: (tip: string | undefined, deadline: Deadline) => Promise<{ commit?: string; value: T }>,
	): Promise<T> {
		const deadline = this.#deadline();
		for (let bound = firstBackoffMs; ; bound = Math.min(bound * 2, lastBackoffMs)) {
			if (deadline.left() <= 0)
				throw new RecordError("unreachable", `no write to ${this.#branch} landed within its deadline`);
			const tip = await this.#repository.fetch(this.#remote, this.#branch, deadline);
			const { commit, value } = await build(tip, deadline);
			if (commit === undefined) return value;
			// A push ends by three quarters of what is left, inside the call's deadline, so the landed check keeps the rest.
			const push = deadline.within((deadline.left() * 3) / 4);
			const outcome = await this.#repository.push(this.#remote, this.#branch, commit, tip, push);
			if (outcome === "landed") return value;
			if (outcome === "stopped" && (await this.#landed(commit, tip, deadline))) return value;
			await deadline.sleep(Math.random() * bound);
		}
	}

	// Whether a push Melian stopped before git ended landed: its commit is the tip or an ancestor of it, in the whole
	// history the fetch brought. Only a tip that has moved without it proves it lost; an unmoved tip leaves it unsure.
	async #landed(commit: string, parent: string | undefined, deadline: Deadline): Promise<boolean> {
		try {
			const tip = await this.#repository.fetch(this.#remote, this.#branch, deadline);
			// The lease still holds, so a push whose transport outlived git, such as ssh, can land yet.
			if (tip === parent) throw new Error(`${this.#branch} has not moved since the push`);
			if (tip === undefined) return false;
			return await this.#repository.isAncestor(commit, tip, deadline);
		} catch (cause) {
			throw new RecordError(
				"unreachable",
				`a push to ${this.#branch} was stopped before git ended and may have landed; repeat the call`,
				{ cause },
			);
		}
	}

	/**
	 * Adds `records` in one commit. With `onto`, each tip the commit would land on is first checked: `holds` is given the
	 * IDs of `onto.changeset`'s records there, and when it answers false nothing is written and the call fails with
	 * `ontoRefused`. A lost race checks the new tip again.
	 */
	async add(
		records: RecordEnvelope[],
		onto?: { readonly changeset: string; readonly holds: (ids: readonly string[]) => boolean },
	): Promise<void> {
		if (this.#closed) throw new RecordError("closed", "the record store is closed");
		const parsed = records.map((record) => SharedRecord.parse(record, this.#payloads).storable());
		if (parsed.length === 0) return;
		await this.#write((tree) => {
			for (const changeset of new Set(parsed.map((record) => record.changeset))) {
				tree.refuse(changeset);
				if (tree.disposed(changeset)) throw disposedError(changeset);
			}
			if (onto !== undefined) {
				tree.refuse(onto.changeset);
				const held = tree.records(onto.changeset).map((record) => record.id);
				if (!onto.holds(held))
					throw new RecordError("ontoRefused", `the check of ${onto.changeset}'s records at the tip failed`);
			}
			const missing = new Map(
				parsed.filter((record) => !tree.has(record)).map((record) => [record.path, record.bytes]),
			);
			return { changes: [...missing].map(([path, bytes]) => ({ path, bytes })), value: undefined };
		});
	}

	async list(changeset: string): Promise<RecordEnvelope[]> {
		return (await this.read(changeset)).records;
	}

	/**
	 * The records of `changeset`, as {@link GitRecordStore.list} gives them, with the branch's commit they were read
	 * from: `null` when the remote has no such branch. Reads and never pushes.
	 */
	async read(changeset: string): Promise<{ readonly commit: string | null; readonly records: RecordEnvelope[] }> {
		this.#check(changeset);
		const { tip, tree } = await this.#tree(this.#deadline());
		tree.refuse(changeset);
		const records = tree.disposed(changeset) ? [] : tree.records(changeset).map((record) => record.toJSON());
		return { commit: tip ?? null, records };
	}

	/**
	 * The records of `changeset` as `commit` held them. It refuses, as `offBranch`, a commit that is not the branch's tip
	 * or an ancestor of the tip, so a commit fetched from another remote or branch never reads. The tip is the one it
	 * fetches first, or `within`, a tip an earlier read gave, so that a caller's two reads see one state of the branch.
	 * Reads and never pushes.
	 */
	async readAt(
		changeset: string,
		commit: string,
		within?: string,
	): Promise<{ readonly commit: string; readonly records: RecordEnvelope[] }> {
		const { tip: _, ...pinned } = await this.readAtAndTip(changeset, commit, within);
		return pinned;
	}

	/**
	 * {@link GitRecordStore.readAt}'s records, with the changeset's records at the tip it read within, so a caller
	 * compares the two as one state of the branch.
	 */
	async readAtAndTip(
		changeset: string,
		commit: string,
		within?: string,
	): Promise<{
		readonly commit: string;
		readonly records: RecordEnvelope[];
		readonly tip: { readonly commit: string; readonly records: RecordEnvelope[] };
	}> {
		this.#check(changeset);
		if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit))
			throw new RecordError("offBranch", `${JSON.stringify(commit)} is no commit ID`);
		const deadline = this.#deadline();
		const tip = within ?? (await this.#repository.fetch(this.#remote, this.#branch, deadline));
		const held = tip !== undefined && (commit === tip || (await this.#repository.hasCommit(commit, deadline)));
		if (!held || !(commit === tip || (await this.#repository.isAncestor(commit, tip, deadline))))
			throw new RecordError("offBranch", `${commit} is not ${this.#branch}'s tip or an ancestor of it`);
		const read = async (at: string) => {
			const tree = await StateTree.read(this.#repository, this.#branch, at, this.#judged, deadline);
			tree.refuse(changeset);
			return tree.disposed(changeset) ? [] : tree.records(changeset).map((record) => record.toJSON());
		};
		const records = await read(commit);
		return { commit, records, tip: { commit: tip, records: commit === tip ? records : await read(tip) } };
	}

	async readCell(changeset: string): Promise<RecordCell> {
		this.#check(changeset);
		const { tree } = await this.#tree(this.#deadline());
		tree.refuse(changeset);
		const cell = tree.cell(changeset);
		return cell === undefined ? {} : { value: cell.value, version: cell.version };
	}

	async writeCell(changeset: string, expectedVersion: string | undefined, value: string): Promise<boolean> {
		checkCellValue(value);
		// The state tree reads no file past the record limit, so a cell is held to it too.
		if (Buffer.byteLength(cellBytes({ value, version: randomUUID() })) > recordLimit)
			throw new RecordError("invalidCell", `a cell is at most ${recordLimit} bytes`);
		this.#check(changeset);
		return this.#write((tree) => {
			tree.refuse(changeset);
			if (tree.disposed(changeset)) throw disposedError(changeset);
			if (tree.cell(changeset)?.version !== expectedVersion) return { changes: [], value: false };
			return { changes: [cellChange(changeset, { value, version: randomUUID() })], value: true };
		});
	}

	async dispose(changeset: string): Promise<void> {
		this.#check(changeset);
		await this.#write((tree) => {
			tree.refuse(changeset);
			const removals = tree.records(changeset).map((record) => ({ path: record.path, bytes: null }));
			const mark = tree.disposed(changeset)
				? []
				: [cellChange(changeset, { value: disposalMark, version: randomUUID() })];
			return { changes: [...mark, ...removals], value: undefined };
		});
	}

	/**
	 * Each changeset folder at the branch's tip, by its name, with its tree's object ID. It reads only the top level of
	 * `changesets/`, so it answers on a tip past the store's limits. Reads and never pushes.
	 */
	async folders(): Promise<Map<string, string>> {
		if (this.#closed) throw new RecordError("closed", "the record store is closed");
		const deadline = this.#deadline();
		const tip = await this.#repository.fetch(this.#remote, this.#branch, deadline);
		return tip === undefined ? new Map() : StateTree.folders(this.#repository, tip, deadline);
	}

	/**
	 * When the branch last changed each of `changesets`' folders, by its commits' dates: a write, or a removal of one no
	 * longer there. It leaves out one the branch never held. It answers past the store's limits, and never pushes.
	 */
	async lastChanged(changesets: readonly string[]): Promise<Map<string, Date>> {
		if (this.#closed) throw new RecordError("closed", "the record store is closed");
		for (const changeset of changesets) checkChangeset(changeset);
		const deadline = this.#deadline();
		const tip = await this.#repository.fetch(this.#remote, this.#branch, deadline);
		const changed = new Map<string, Date>();
		if (tip === undefined) return changed;
		for (const changeset of changesets) {
			const last = await this.#repository.lastChange(tip, `changesets/${changeset}`, deadline);
			if (last !== undefined) changed.set(changeset, last.at);
		}
		return changed;
	}

	/**
	 * How much the branch's tip holds, or `undefined` where that is more files than a call counts. It answers past the limit
	 * on record bytes, which every read refuses. Never pushes.
	 */
	async size(): Promise<TipSize | undefined> {
		if (this.#closed) throw new RecordError("closed", "the record store is closed");
		const deadline = this.#deadline();
		const tip = await this.#repository.fetch(this.#remote, this.#branch, deadline);
		if (tip === undefined) return new TipSize({ entries: 0, bytes: 0, listing: 0 });
		const size = await StateTree.size(this.#repository, tip, deadline);
		return size && new TipSize(size);
	}

	/** The commit that took `changeset`'s records off the branch, and its date; `undefined` for one still there or never written. */
	async left(changeset: string): Promise<{ readonly commit: string; readonly at: Date } | undefined> {
		this.#check(changeset);
		const deadline = this.#deadline();
		const tip = await this.#repository.fetch(this.#remote, this.#branch, deadline);
		if (tip === undefined || (await StateTree.folders(this.#repository, tip, deadline)).has(changeset))
			return undefined;
		return this.#repository.lastChange(tip, `changesets/${changeset}`, deadline);
	}

	/**
	 * Removes in one commit each changeset in `seen` whose folder at the fresh tip still has the tree ID `seen` gives it,
	 * whose name `merged` holds, and which holds records alone, so a later `add` starts the changeset afresh. `merged`
	 * names the changesets whose pull requests GitHub says are merged; any other is kept unread, since a pull request
	 * that can reopen would read a late relay's old round as standing. A folder with a cell, a lease or a disposal mark,
	 * is kept, since rule 3 of the shared record decision never recreates such a changeset. It
	 * pushes only a commit that removes whole changeset folders and changes nothing else, and pushes that whatever the
	 * tip's totals, so it can bring a tip past the store's limits back under. It judges folders, in `seen`'s order, only
	 * while their entries and readable bytes together stay within those limits, and defers the rest unread. Every lost
	 * race re-decides on the new tip. Given `unchangedSince`, it also keeps a folder the branch changed after that time, by
	 * its commits' dates: one removed and written back the same has the tree ID it had, and is a fresh write.
	 */
	async retire(
		seen: ReadonlyMap<string, string>,
		merged: ReadonlySet<string>,
		unchangedSince?: Date,
	): Promise<Retirement> {
		if (this.#closed) throw new RecordError("closed", "the record store is closed");
		for (const changeset of seen.keys()) checkChangeset(changeset);
		return this.#land(async (tip, deadline) => {
			const folders =
				tip === undefined ? new Map<string, string>() : await StateTree.folders(this.#repository, tip, deadline);
			const value = {
				removed: [] as string[],
				kept: [] as string[],
				changed: [] as string[],
				strays: [] as string[],
				absent: [] as string[],
				deferred: [] as string[],
			};
			// A call's own judgements and totals, so what it holds stays within one call's limits and outlives it in nothing.
			const judged = new Map<string, Judged>();
			const spent = { entries: 0, bytes: 0 };
			const fresh = async (changeset: string) => {
				if (tip === undefined || unchangedSince === undefined) return false;
				const last = await this.#repository.lastChange(tip, `changesets/${changeset}`, deadline);
				return last === undefined || !(last.at <= unchangedSince);
			};
			for (const [changeset, oid] of seen) {
				const now = folders.get(changeset);
				if (now === undefined) value.absent.push(changeset);
				else if (now !== oid) value.changed.push(changeset);
				else if (!merged.has(changeset)) value.kept.push(changeset);
				else if (await fresh(changeset)) value.changed.push(changeset);
				else if (value.deferred.length > 0) value.deferred.push(changeset);
				else {
					const verdict = await StateTree.judgeFolder(this.#repository, changeset, now, judged, spent, deadline);
					value[verdict === "clean" ? "removed" : verdict === "stray" ? "strays" : verdict].push(changeset);
				}
			}
			if (tip === undefined || value.removed.length === 0) return { value };
			const commit = await this.#repository.withoutFolders(tip, value.removed, deadline);
			if (!(await StateTree.removesOnly(this.#repository, tip, commit, deadline)))
				throw new RecordError(
					"unreachable",
					`the commit retiring ${value.removed.join(", ")} changes more of ${this.#branch} than it removes; nothing was pushed`,
				);
			return { commit, value };
		});
	}

	async close(): Promise<void> {
		this.#closed = true;
	}
}

function cellChange(changeset: string, cell: Cell): TreeChange {
	return { path: cellPath(changeset), bytes: cellBytes(cell) };
}
