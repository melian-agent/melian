import { TreeEntries } from "@melian-agent/core";

/** The most bytes one run's list may take in its record, so a record still fits the store's 4 MiB. */
export const maxGivenBytes = 1024 * 1024;

const submodule = "160000";

// What one path costs a record beyond its own text: its keys and an object ID of up to 64 characters.
const entryBytes = 96;

/** Repository paths whose text reached a lens, by the commit it was read at. */
export type GivenPaths = Readonly<Record<string, readonly string[]>>;

/**
 * A run's list as its conversation stores it, working state until the run's record is written. `cut` marks a list that
 * passed {@link maxGivenBytes} or that something no commit holds reached, so it names less than the run was given.
 */
export type StoredGiven = { at: Record<string, string[]>; cut?: true };

/** One content a run was given: a path and the object ID it held at the commit it was read at. */
export type GivenContent = { readonly path: string; readonly oid: string };

/** The file contents a lens run was given, by any tool or in its prompt. */
export class Given {
	readonly #at: Map<string, Set<string>>;
	#cut: boolean;
	#bytes = 0;

	private constructor(cut: boolean) {
		this.#at = new Map();
		this.#cut = cut;
	}

	static of(...lists: readonly (GivenPaths | "unknown")[]): Given {
		const given = new Given(lists.includes("unknown"));
		for (const list of lists) if (list !== "unknown") given.add(list);
		return given;
	}

	/** Reads a stored list. A conversation an older Melian created stores none, and what it was given is unknown. */
	static from(stored: StoredGiven | undefined): Given {
		if (stored === undefined) return new Given(true);
		const given = new Given(stored.cut === true);
		given.add(stored.at);
		return given;
	}

	/** Everything on any of `lists`; short when one of them is. */
	static union(lists: readonly (StoredGiven | "unknown")[]): Given {
		const given = new Given(lists.some((list) => list === "unknown" || list.cut === true));
		for (const list of lists) if (list !== "unknown") given.add(list.at);
		return given;
	}

	add(paths: GivenPaths): void {
		for (const [commit, named] of Object.entries(paths)) {
			for (const path of named) {
				if (this.#at.get(commit)?.has(path)) continue;
				const bytes = Buffer.byteLength(JSON.stringify(path)) + entryBytes;
				if (this.#bytes + bytes > maxGivenBytes) {
					this.#cut = true;
					return;
				}
				this.#bytes += bytes;
				const at = this.#at.get(commit) ?? new Set();
				this.#at.set(commit, at.add(path));
			}
		}
	}

	toJSON(): StoredGiven {
		return {
			at: Object.fromEntries([...this.#at].map(([commit, paths]) => [commit, [...paths]])),
			...(this.#cut ? { cut: true } : {}),
		};
	}

	/**
	 * Each content once, by path then object ID, or `null` when the list is short of what the run was given: it was cut,
	 * or git holds no entry for a path on it, such as one git names by bytes that are not UTF-8.
	 */
	async contents(repoRoot: string): Promise<GivenContent[] | null> {
		if (this.#cut) return null;
		const contents = new Map<string, GivenContent>();
		for (const [commit, paths] of this.#at) {
			const entries = await TreeEntries.at(repoRoot, commit, [...paths]);
			for (const path of paths) {
				const entry = entries.get(path);
				if (entry === null) return null;
				const { mode, oid } = entry;
				// A submodule's ID names a commit of another repository, so all a run read of it was that ID.
				if (mode !== submodule) contents.set(`${path}\0${oid}`, { path, oid });
			}
		}
		const order = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
		return [...contents.values()].sort((a, b) => order(a.path, b.path) || order(a.oid, b.oid));
	}
}
