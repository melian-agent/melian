import { valid } from "semver";
import { RevisionError } from "./errors.ts";
import { readRevisionFile } from "./revision.ts";

/**
 * Why a dependency cannot be read, from a closed set every ecosystem's adapter answers with. Each reason's sentence
 * names no ecosystem, so a lens reads the same words whatever the package manager.
 */
export const dependencyReasons = {
	noLockfile: "the head holds no lockfile Melian reads dependencies from",
	unsupportedLockfile: "the head's lockfile is of a kind Melian cannot read dependencies from",
	unreadableLockfile: "the head's lockfile could not be read",
	lockfileUnreadByGit: "git could not read the head's lockfile",
	notPinned: "the head's lockfile pins no dependency of that name",
	inRepository: "the lockfile takes it from a folder in this repository; read it there with path",
	notFromRegistry:
		"the lockfile takes it from somewhere other than a registry, such as a git repository, and fetching it there could run the package's own code",
	bundled: "it ships inside another package the lockfile pins; read it in that package",
	unreachable: "the registry could not be reached",
	registryError: "the registry answered with an error",
	hashMismatch: "the package the registry served does not match the hash the head's lockfile records",
	unreadableHash: "the head's lockfile records a hash for it that Melian cannot read",
	noStrongHash:
		"the head's lockfile records no sha256, sha384 or sha512 hash for it, so nothing vouches for what a registry would serve",
	unreadableConfig: "the package manager's configuration could not be read",
	unsafeArchive:
		"the package's archive holds an entry Melian does not serve, such as a link, a device, or a path outside the package",
	tooLarge: "the package is larger than Melian reads",
	tooMany: "this lens has read as many dependencies as it may",
	cacheFull: "Melian's dependency cache is full",
} as const;

/** One of {@link dependencyReasons}. */
export type DependencyReason = keyof typeof dependencyReasons;

/**
 * The reasons that depend on the host rather than the head, so a lens run that met one is asked again by a later review
 * instead of reused: the head's lockfile, and the content its hashes vouch for, decide every other reason.
 */
export const transientDependencyReasons: ReadonlySet<DependencyReason> = new Set([
	"lockfileUnreadByGit",
	"unreachable",
	"registryError",
	"hashMismatch",
	"cacheFull",
	"unreadableConfig",
]);

/**
 * A dependency the head's lockfile pins: its ecosystem, the name the lockfile gives it, the exact version, and the hash
 * the lockfile records for its content, absent where the lockfile records none. `refused` names why no fetch may serve
 * it, such as a source that is a git repository.
 */
export type DependencyPin = {
	readonly ecosystem: string;
	readonly name: string;
	readonly version: string;
	readonly hash?: string;
	/** Where the lockfile records the package was fetched from, when it records a URL. */
	readonly resolved?: string;
	readonly refused?: DependencyReason;
};

/** What a {@link DependencySource} found in the head: its pins, or why it cannot read them. */
export type DependencyPins = { readonly pins: readonly DependencyPin[] } | { readonly unavailable: DependencyReason };

/**
 * A fetched dependency, its bytes matching the lockfile's strong hash, stored as a commit of a git repository, so it is
 * read as a revision is; or why it could not be.
 */
export type FetchedDependency =
	| { readonly repoRoot: string; readonly commit: string }
	| { readonly unavailable: DependencyReason };

/**
 * How an adapter applies the package manager's configuration the head's tree holds. `asWritten` applies it as the tree
 * states it, every setting and every variable it reads, and is only for a head the reviewer vouches for. `sanitised`
 * applies only the settings that choose a registry served over https and the logins sent to one, and drops any setting
 * that reads the environment. The user's own configuration applies in full in both, and neither runs a package's code.
 */
export type TreeConfiguration = "asWritten" | "sanitised";

/**
 * The port an ecosystem's adapter implements. `pins` reads the head's lockfile from git and answers `undefined` when the
 * head holds no lockfile of this ecosystem. `fetch` fetches one pin of that head, its bytes checked against a hash of
 * the lockfile's that a forger cannot match, and refuses a pin with none; it never installs the package or runs any of
 * its code, and answers a reason, never a throw, when it cannot. It takes the head because the head's own
 * configuration can name the registry, and `tree`, how that configuration applies, which the task reading it fixed.
 */
export interface DependencySource {
	readonly ecosystem: string;
	pins(repoRoot: string, head: string): Promise<DependencyPins | undefined>;
	fetch(pin: DependencyPin, repoRoot: string, head: string, tree: TreeConfiguration): Promise<FetchedDependency>;
}

/** A lens's request for one dependency: the name its lockfile gives it, and the ecosystem and version when two match. */
export type DependencyQuery = { readonly name: string; readonly ecosystem?: string; readonly version?: string };

/** The dependencies the head pins, across every ecosystem whose lockfile it holds. */
export class Dependencies {
	readonly #pins: readonly DependencyPin[];
	readonly #unavailable: readonly { ecosystem: string; reason: DependencyReason }[];

	private constructor(pins: readonly DependencyPin[], unavailable: { ecosystem: string; reason: DependencyReason }[]) {
		this.#pins = pins;
		this.#unavailable = unavailable;
	}

	/**
	 * Asks every source for the head's pins. A source that throws reads as an unreadable lockfile, never a failed review,
	 * and one whose git failed reads as a reason a later review may not meet.
	 */
	static async read(repoRoot: string, head: string, sources: readonly DependencySource[]): Promise<Dependencies> {
		const pins: DependencyPin[] = [];
		const unavailable: { ecosystem: string; reason: DependencyReason }[] = [];
		for (const source of sources) {
			const found = await source.pins(repoRoot, head).catch((error: unknown) => ({
				unavailable:
					error instanceof RevisionError && error.code === "gitFailed"
						? ("lockfileUnreadByGit" as const)
						: ("unreadableLockfile" as const),
			}));
			if (found === undefined) continue;
			if ("unavailable" in found) unavailable.push({ ecosystem: source.ecosystem, reason: found.unavailable });
			else pins.push(...found.pins.filter((pin) => pin.ecosystem === source.ecosystem));
		}
		return new Dependencies(pins, unavailable);
	}

	/** Every pin, ordered by ecosystem, name and version. */
	pins(): DependencyPin[] {
		return this.#pins.toSorted(
			(a, b) => compare(a.ecosystem, b.ecosystem) || compare(a.name, b.name) || compare(a.version, b.version),
		);
	}

	/** Why no dependency can be read here, when no ecosystem's lockfile gave a pin; `undefined` when some did. */
	unreadable(): string | undefined {
		if (this.#pins.length > 0) return undefined;
		if (this.#unavailable.length === 0) return dependencyReasons.noLockfile;
		return this.#unavailable.map(({ ecosystem, reason }) => `${ecosystem}: ${dependencyReasons[reason]}`).join("; ");
	}

	/** The reason of the host's, one of {@link transientDependencyReasons}, that left some lockfile unread; else `undefined`. */
	transient(): DependencyReason | undefined {
		return this.#unavailable.find(({ reason }) => transientDependencyReasons.has(reason))?.reason;
	}

	/** The one pin `query` names, or the sentence that says why none or several do, with the host's reason when one does. */
	find(query: DependencyQuery): { pin: DependencyPin } | { problem: string; reason?: DependencyReason } {
		const unreadable = this.unreadable();
		if (unreadable !== undefined) {
			const reason = this.transient();
			return {
				problem: `dependencies cannot be read here: ${unreadable}`,
				...(reason === undefined ? {} : { reason }),
			};
		}
		const named = this.pins()
			.filter(
				(pin) =>
					pin.name === query.name &&
					(query.ecosystem === undefined || pin.ecosystem === query.ecosystem) &&
					(query.version === undefined || pin.version === query.version),
			)
			// A version pinned both inside a bundle and on its own is served from its own copy.
			.toSorted((a, b) => Number(a.refused !== undefined) - Number(b.refused !== undefined));
		const seen = new Set<string>();
		const distinct = named.filter((pin) => {
			const key = JSON.stringify([pin.ecosystem, pin.version]);
			if (seen.has(key)) return false;
			seen.add(key);
			return true;
		});
		if (distinct.length === 1) {
			const pin = distinct[0]!;
			// Two copies of one version can carry different hashes, and the read would serve whichever came first.
			if (named.some((other) => other.refused === undefined && other.hash !== pin.hash))
				return {
					problem: `the head's lockfiles pin ${JSON.stringify(query.name)} ${pin.ecosystem} ${JSON.stringify(pin.version)} more than once with different hashes, so a read cannot tell which copy it means`,
				};
			return { pin };
		}
		if (distinct.length === 0) {
			// A lockfile that could not be read may pin it.
			const unread = this.#unavailable.find(({ ecosystem }) => (query.ecosystem ?? ecosystem) === ecosystem);
			if (unread === undefined) return { problem: `${JSON.stringify(query.name)}: ${dependencyReasons.notPinned}` };
			return {
				problem: `${JSON.stringify(query.name)}: the head's ${unread.ecosystem} lockfile could not be read: ${dependencyReasons[unread.reason]}`,
				...(transientDependencyReasons.has(unread.reason) ? { reason: unread.reason } : {}),
			};
		}
		const choices = distinct.map((pin) => `${pin.ecosystem} ${JSON.stringify(pin.version)}`).join(", ");
		return {
			problem: `the head's lockfiles pin ${JSON.stringify(query.name)} more than once, as ${choices}; name the ecosystem and version`,
		};
	}
}

function compare(a: string, b: string): number {
	return a < b ? -1 : a > b ? 1 : 0;
}

// What `package-lock.json` versions 2 and 3 record for one place in the tree.
type LockEntry = {
	name?: unknown;
	version?: unknown;
	resolved?: unknown;
	integrity?: unknown;
	link?: unknown;
	inBundle?: unknown;
};

/** The largest lockfile Melian reads; a larger one reads as unreadable. */
export const maxLockfileBytes = 32 * 1024 * 1024;

/** The ecosystem name npm's pins carry. */
export const npmEcosystem = "npm";

/**
 * The pins of the head's root `npm-shrinkwrap.json`, or its `package-lock.json` when it holds no shrinkwrap, as npm
 * installs; `undefined` when it holds neither and no other npm-family lockfile.
 */
export async function readNpmLockfile(repoRoot: string, head: string): Promise<DependencyPins | undefined> {
	const lockfile =
		(await present(repoRoot, head, "npm-shrinkwrap.json")) ?? (await present(repoRoot, head, "package-lock.json"));
	if (lockfile === undefined) {
		for (const other of ["yarn.lock", "pnpm-lock.yaml", "bun.lock", "bun.lockb"])
			if ((await present(repoRoot, head, other)) !== undefined) return { unavailable: "unsupportedLockfile" };
		return undefined;
	}
	if (lockfile.truncated) return { unavailable: "unreadableLockfile" };
	return parseNpmLockfile(lockfile.content);
}

/**
 * Every place the root `package-lock.json` at `commit` lists, such as `node_modules/tar`, relative to the repository root,
 * and whether its entry describes a package: one with a version, or a link to a workspace's. `undefined` when Melian
 * cannot read the file there.
 */
export async function npmLockfilePlaces(
	repoRoot: string,
	commit: string,
): Promise<ReadonlyMap<string, boolean> | undefined> {
	const lockfile = await present(repoRoot, commit, "package-lock.json").catch((error: unknown) => {
		if (error instanceof RevisionError) return undefined;
		throw error;
	});
	if (lockfile === undefined || lockfile.truncated) return undefined;
	const packages = lockedPackages(lockfile.content);
	if ("unavailable" in packages) return undefined;
	return new Map(
		Object.entries(packages.entries).map(([place, entry]) => [
			place,
			entry?.link === true || (typeof entry?.version === "string" && valid(entry.version) !== null),
		]),
	);
}

/** The pins one `package-lock.json` of version 2 or 3 records. */
export function parseNpmLockfile(text: string): DependencyPins {
	const packages = lockedPackages(text);
	if ("unavailable" in packages) return packages;
	const pins: DependencyPin[] = [];
	for (const [place, value] of Object.entries(packages.entries)) {
		const at = place.lastIndexOf("node_modules/");
		if (at === -1 || typeof value !== "object" || value === null) continue;
		// An alias, `"foo": "npm:bar@1.2.3"`, installs `bar` in the folder `foo`, and the entry names `bar`.
		const name = typeof value.name === "string" ? value.name : place.slice(at + "node_modules/".length);
		const refused = refusal(value);
		const version = typeof value.version === "string" ? value.version : "";
		if (refused === undefined && valid(version) === null) continue;
		pins.push({
			ecosystem: npmEcosystem,
			name,
			version,
			...(typeof value.integrity === "string" ? { hash: value.integrity } : {}),
			...(refused === undefined && typeof value.resolved === "string" ? { resolved: value.resolved } : {}),
			...(refused === undefined ? {} : { refused }),
		});
	}
	return { pins };
}

function lockedPackages(
	text: string,
): { readonly entries: Record<string, LockEntry | null> } | { readonly unavailable: DependencyReason } {
	let parsed: { lockfileVersion?: unknown; packages?: unknown } | null;
	try {
		parsed = JSON.parse(text);
	} catch {
		return { unavailable: "unreadableLockfile" };
	}
	if (parsed === null) return { unavailable: "unreadableLockfile" };
	if (parsed.lockfileVersion !== 2 && parsed.lockfileVersion !== 3) return { unavailable: "unsupportedLockfile" };
	if (typeof parsed.packages !== "object" || parsed.packages === null) return { unavailable: "unreadableLockfile" };
	return { entries: parsed.packages as Record<string, LockEntry | null> };
}

// Only a registry tarball is fetched: npm's git and folder fetchers run a package's prepare script.
function refusal(entry: LockEntry): DependencyReason | undefined {
	if (entry.link === true) return "inRepository";
	if (entry.inBundle === true) return "bundled";
	if (entry.resolved === undefined) return undefined;
	if (typeof entry.resolved !== "string" || !/^https?:\/\//i.test(entry.resolved)) return "notFromRegistry";
	return undefined;
}

async function present(repoRoot: string, head: string, path: string) {
	try {
		return await readRevisionFile(repoRoot, head, path, maxLockfileBytes);
	} catch (error) {
		if (error instanceof RevisionError && error.code === "notFound") return undefined;
		throw error;
	}
}
