import {
	Dependencies,
	type DependencyPin,
	type DependencyQuery,
	type DependencyReason,
	type DependencySource,
	dependencyReasons,
	transientDependencyReasons,
} from "@melian-agent/core";
import { GraphMemo } from "./graph-memo.ts";
import { quoteUntrusted } from "./untrusted.ts";

/** The sources a review reads dependencies through when its harness names none. */
export const defaultDependencySources: readonly DependencySource[] = [];

/** How many dependencies one lens conversation may read, counted by ecosystem, name and version. */
export const maxDependenciesPerLens = 16;

/** A dependency a lens may read: where its verified content is stored as a commit, and the pin it answers. */
export type ReadableDependency = {
	readonly pin: DependencyPin;
	readonly repoRoot: string;
	readonly commit: string;
	readonly vouched: boolean;
	readonly headRegistry?: true;
};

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
	readonly #fetched = new GraphMemo<{ repoRoot: string; commit: string; vouched: boolean; headRegistry?: true }>(64);

	constructor(sources: readonly DependencySource[]) {
		this.#sources = sources;
	}

	/** The head's pins across every source. */
	dependencies(repoRoot: string, head: string): Promise<Dependencies> {
		return this.#pins.get(`${repoRoot}\0${head}`, () => Dependencies.read(repoRoot, head, this.#sources));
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
	async fetch(pin: DependencyPin, repoRoot: string, head: string): Promise<ReadableDependency> {
		const source = this.#sources.find((each) => each.ecosystem === pin.ecosystem);
		if (source === undefined) throw unread(pin, "unreachable");
		// The head's configuration can name the registry, so a pin is memoised per head.
		const key = `${repoRoot}\0${head}\0${dependencyKey(pin)}\0${pin.hash ?? ""}`;
		// A refusal rejects the memo's promise, which drops it, so the next read asks the registry again.
		const fetched = await this.#fetched.get(key, async () => {
			const result = await source
				.fetch(pin, repoRoot, head)
				.catch(() => ({ unavailable: "registryError" as const }));
			if ("unavailable" in result) throw unread(pin, result.unavailable);
			return result;
		});
		return { pin, ...fetched };
	}
}

function unread(pin: DependencyPin, reason: DependencyReason): DependencyRefusal {
	return new DependencyRefusal(`${describe(pin)} could not be read: ${dependencyReasons[reason]}`, reason);
}

function describe(pin: DependencyPin): string {
	return `${pin.ecosystem} package ${JSON.stringify(pin.name)}${pin.version === "" ? "" : ` ${JSON.stringify(pin.version)}`}`;
}

/** The lines a dependency read's result opens with: the package, quoted, and whether the head's lockfile vouched for it. */
export function dependencyHeading(dependency: ReadableDependency, nonce: string): string[] {
	const vouch = dependency.vouched
		? ""
		: dependency.headRegistry
			? "; the head's own configuration chose the registry it came from, so nothing vouches that this is the published package"
			: "; the head's lockfile records no strong hash for it, so nothing vouches that this is the published package";
	return [
		quoteUntrusted("dependency", describe(dependency.pin), nonce),
		`[The dependency quoted above, as the head's lockfile pins it${vouch}]`,
	];
}
