import {
	Dependencies,
	type DependencyPin,
	type DependencyQuery,
	type DependencyReason,
	type DependencyRegistries,
	type DependencySource,
	dependencyReasons,
	type FetchedDependency,
	type TreeConfiguration,
	transientDependencyReasons,
} from "@melian-agent/core";
import { GraphMemo } from "./graph-memo.ts";
import { quoteUntrusted } from "./untrusted.ts";

/** The sources a review reads dependencies through when its harness names none. */
export const defaultDependencySources: readonly DependencySource[] = [];

/** How many dependencies one lens conversation may read, counted by ecosystem, name and version. */
export const maxDependenciesPerLens = 16;

type Fetched = Exclude<FetchedDependency, { readonly unavailable: unknown }>;

/** A dependency a lens may read: where its verified content is stored as a commit, the facts it was fetched under, and the pin it answers. */
export type ReadableDependency = Fetched & { readonly pin: DependencyPin };

/** Hash algorithms a forger cannot match: a sha1 or md5 hash is checked but says little. */
export const strongHashes: ReadonlySet<string> = new Set(["sha256", "sha384", "sha512"]);

/** Why a dependency read was refused, with whether a later review could succeed where this one failed. */
export class DependencyRefusal extends Error {
	readonly reason: DependencyReason | undefined;
	readonly transient: boolean;
	constructor(message: string, reason?: DependencyReason) {
		super(message);
		this.reason = reason;
		this.transient = reason !== undefined && transientDependencyReasons.has(reason);
	}
}

/** The key a lens's spend counts a dependency under, and a failed read is recorded under. */
export function dependencyKey(pin: DependencyPin): string {
	return `${pin.ecosystem} ${pin.name} ${pin.version}`;
}

/**
 * The dependency sources a review's lens tools read through, with the pins of each head and each fetched pin memoised,
 * so a round of parallel reads parses a lockfile once. A failed fetch is not held, so the next read asks again.
 */
export class DependencyReads {
	readonly #sources: readonly DependencySource[];
	readonly #pins = new GraphMemo<Dependencies>(4);
	readonly #fetched = new GraphMemo<Fetched>(64);

	constructor(sources: readonly DependencySource[]) {
		this.#sources = sources;
	}

	/** The head's pins across every source. */
	async dependencies(repoRoot: string, head: string): Promise<Dependencies> {
		// A read the host failed is rejected out of the memo, so the next read asks git again.
		return this.#pins
			.get(`${repoRoot}\0${head}`, async () => {
				const read = await Dependencies.read(repoRoot, head, this.#sources);
				if (read.transient() !== undefined) throw new Unheld(read);
				return read;
			})
			.catch((error: unknown) => {
				if (error instanceof Unheld) return error.dependencies;
				throw error;
			});
	}

	/**
	 * The registries each source reads from for `head` under `tree`, sorted by ecosystem. A review's request keys hold
	 * them, so an answer made against one registry, or with no source, is never reused against another.
	 */
	async registries(repoRoot: string, head: string, tree: TreeConfiguration): Promise<DependencyRegistries> {
		const named = await Promise.all(
			this.#sources.map(async (source) => ({
				ecosystem: source.ecosystem,
				origins: (await source.registries(repoRoot, head, tree).catch(() => undefined))?.slice() ?? null,
			})),
		);
		// No two sources share an ecosystem, as `fetch` reads through the first that names it.
		return named.sort((a, b) => (a.ecosystem < b.ecosystem ? -1 : 1));
	}

	/** The pin `query` names at `head`, refused with the sentence a lens reads when none, several, or a refused one does. */
	async pin(repoRoot: string, head: string, query: DependencyQuery): Promise<DependencyPin> {
		const found = (await this.dependencies(repoRoot, head)).find(query);
		if ("problem" in found) throw new DependencyRefusal(found.problem, found.reason);
		const { pin } = found;
		if (pin.refused !== undefined)
			throw new DependencyRefusal(`${describe(pin)}: ${dependencyReasons[pin.refused]}`, pin.refused);
		return pin;
	}

	/** Fetches `pin` of `head` through its ecosystem's source, refused with the reason when it cannot be read. */
	async fetch(
		pin: DependencyPin,
		repoRoot: string,
		head: string,
		tree: TreeConfiguration,
	): Promise<ReadableDependency> {
		const source = this.#sources.find((each) => each.ecosystem === pin.ecosystem);
		if (source === undefined) throw unread(pin, "unreachable");
		// The head's configuration, as the mode applies it, can name the registry, so a pin is memoised per head and mode.
		const key = `${repoRoot}\0${head}\0${tree}\0${dependencyKey(pin)}\0${pin.hash ?? ""}`;
		// A refusal rejects the memo's promise, which drops it, so the next read asks the registry again.
		const fetched = await this.#fetched.get(key, async () => {
			const result = await source
				.fetch(pin, repoRoot, head, tree)
				.catch(() => ({ unavailable: "registryError" as const }));
			if ("unavailable" in result) throw unread(pin, result.unavailable);
			// A registry URL can carry the user's login, in its userinfo or its query, and the lens reads what it names.
			const url = URL.parse(result.registry);
			if (url === null || (url.protocol !== "https:" && url.protocol !== "http:"))
				throw unread(pin, "registryError");
			url.username = "";
			url.password = "";
			url.search = "";
			url.hash = "";
			return { ...result, registry: url.href.replace(/\/+$/, "") };
		});
		return { pin, ...fetched };
	}
}

class Unheld extends Error {
	readonly dependencies: Dependencies;
	constructor(dependencies: Dependencies) {
		super("dependencies the host failed to read");
		this.dependencies = dependencies;
	}
}

function unread(pin: DependencyPin, reason: DependencyReason): DependencyRefusal {
	return new DependencyRefusal(`${describe(pin)} could not be read: ${dependencyReasons[reason]}`, reason);
}

function describe(pin: DependencyPin): string {
	return `${pin.ecosystem} package ${JSON.stringify(pin.name)}${pin.version === "" ? "" : ` ${JSON.stringify(pin.version)}`}`;
}

/**
 * The lines a dependency read's result opens with: the package, the registry that served it and its lockfile hash's
 * algorithm, quoted, since the head can choose each, then the facts it was fetched under in Melian's own fixed words.
 */
export function dependencyHeading(dependency: ReadableDependency, nonce: string): string[] {
	const { registry, hashAlgorithm, headConfigured } = dependency;
	const hash = hashAlgorithm === undefined ? "no hash" : `a ${hashAlgorithm} hash`;
	const configured = headConfigured
		? "The head's own package configuration had a say in how it was fetched."
		: "Only the user's own package configuration decided how it was fetched.";
	const matched =
		hashAlgorithm === undefined
			? "The head's lockfile records no hash for it."
			: strongHashes.has(hashAlgorithm)
				? "Its bytes match the head's lockfile hash."
				: "Its bytes match the head's lockfile hash, in an algorithm that can be forged.";
	return [
		quoteUntrusted("dependency", `${describe(dependency.pin)}, from ${registry}, with ${hash}`, nonce),
		`[The dependency quoted above, as the head's lockfile pins it, from the registry quoted. ${configured} ${matched}]`,
	];
}
