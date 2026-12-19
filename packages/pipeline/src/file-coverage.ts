import {
	type Changeset,
	type FileEntries,
	type Finding,
	injectionAttemptRuleId,
	TreeEntries,
	type TreeEntry,
} from "@melian-agent/core";

/**
 * The version of what a coverage record means: the rename settings of core's `diffFlags` and the rule for what a lens
 * read. A record of another version never covers, so a change to either moves this constant.
 */
export const coverageVersion = 1;

type Pair = { base: TreeEntry | null; head: TreeEntry | null };

/** The tree entries of some paths at a merge base and a head, keyed by the path a reader names each pair by. */
export class TreePairs {
	readonly #pairs: ReadonlyMap<string, Pair>;

	private constructor(pairs: ReadonlyMap<string, Pair>) {
		this.#pairs = pairs;
	}

	/**
	 * Each changed file's pair, keyed by its head path, or its base path when it was deleted, from the old path at the
	 * merge base and the path at the head. A file whose path is not UTF-8 has no pair, since git names it by bytes.
	 */
	static async ofChange(changeset: Changeset): Promise<TreePairs> {
		const files = changeset.revision.files.filter((file) => file.percentEncoded !== true);
		const { repoRoot, revision } = changeset;
		const [base, head] = await Promise.all([
			TreeEntries.at(
				repoRoot,
				revision.base,
				files.map((file) => file.oldPath ?? file.path),
			),
			TreeEntries.at(
				repoRoot,
				revision.head,
				files.map((file) => file.path),
			),
		]);
		return new TreePairs(
			new Map(
				files.map((file) => [file.path, { base: base.get(file.oldPath ?? file.path), head: head.get(file.path) }]),
			),
		);
	}

	/** Each of `paths`, at `base` and at `head`, keyed by the path. */
	static async ofPaths(repoRoot: string, base: string, head: string, paths: readonly string[]): Promise<TreePairs> {
		const [atBase, atHead] = await Promise.all([
			TreeEntries.at(repoRoot, base, paths),
			TreeEntries.at(repoRoot, head, paths),
		]);
		return new TreePairs(new Map(paths.map((path) => [path, { base: atBase.get(path), head: atHead.get(path) }])));
	}

	/** The pairs given, keyed as given, for a reader that already holds them. */
	static from(pairs: Readonly<Record<string, Pair>>): TreePairs {
		return new TreePairs(new Map(Object.entries(pairs)));
	}

	get(key: string): Pair | undefined {
		return this.#pairs.get(key);
	}

	/** The entries of `path`, as a record states them: each side's mode and object ID, `null` where it holds no such path. */
	entries(path: string): FileEntries {
		const pair = this.#pairs.get(path);
		if (pair === undefined) throw new RangeError(`no entries were read for ${path}`);
		const side = (entry: TreeEntry | null) => (entry === null ? null : { mode: entry.mode, oid: entry.oid });
		return { path, base: side(pair.base), head: side(pair.head) };
	}
}

/**
 * What coverage reads of a finding: its file, the files it cites, those it cites as a cause, and whether it is an
 * injection attempt.
 */
export class FindingCitation {
	readonly id: string;
	readonly path: string;
	readonly cited: readonly string[];
	/** Each cited file but those every location of the finding and its claims names only as `context`. */
	readonly causes: readonly string[];
	readonly injection: boolean;

	private constructor(fields: Omit<FindingCitation, never>) {
		this.id = fields.id;
		this.path = fields.path;
		this.cited = fields.cited;
		this.causes = fields.causes;
		this.injection = fields.injection;
	}

	static from(finding: Finding): FindingCitation {
		const { properties } = finding;
		const others = properties.otherClaims ?? [];
		const locations = [...(properties.evidence ?? []), ...others.flatMap((claim) => claim.evidence ?? [])];
		const cited = finding.cited();
		return new FindingCitation({
			id: finding.id,
			path: properties.path,
			cited,
			// The finding's own file has no role, so it counts as a cause, as a path with no location does.
			causes: cited.filter(
				(path) =>
					path === properties.path ||
					!locations.every((location) => location.file !== path || location.role === "context"),
			),
			injection: [finding.ruleId, ...others.map((claim) => claim.ruleId)].includes(injectionAttemptRuleId),
		});
	}
}
