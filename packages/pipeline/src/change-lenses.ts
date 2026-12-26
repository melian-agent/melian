import {
	type Changeset,
	checksOfTier,
	configLookup,
	Lens,
	type LensSelection,
	LevelBand,
	type MelianConfig,
	type RepositorySource,
	type ScrutinyLevel,
	type TierLenses,
} from "@melian-agent/core";

/**
 * The floor a review holds each lens's band to where no file sets one. A head the host does not trust writes the change
 * triage reads, so until a calibrated decision model answers, its floor is careful: an uncalibrated model the head can
 * steer never sends every lens to a quick look. The host says it does not trust the head the way the CLI does for
 * policy: a pull request, or a range whose policy it reads from a revision rather than the working tree. `melian
 * coverage` reads its digests under the same floor, so a lens record's policy stamp matches.
 */
export function triageFloor(options: {
	readonly origin?: { readonly kind: string };
	readonly policy?: RepositorySource;
	readonly decider?: { readonly calibrated: boolean };
}): "careful" | "quick" {
	const untrusted = options.origin?.kind === "pull-request" || options.policy?.kind === "revision";
	return untrusted && options.decider?.calibrated !== true ? "careful" : "quick";
}

/** A lens a change calls for: what it covers, including the head path of each file it covers by its old path. */
export interface CoveringLens extends LensSelection {
	/** The head path of each file the lens covers only by its old path. */
	readonly moved: readonly string[];
	/** The changed files it reviews: `files`, then `moved`. */
	readonly covers: readonly string[];
}

/** A row of an owed answer, as `CoverageReader` gives it: whether `lens` at `version` owes the changed file `key`. */
export interface OwedRow {
	readonly key: string;
	readonly lens: string;
	readonly version: string;
	readonly owed: boolean;
}

// The names of the lenses `tier` runs under `config`.
function lensNames(config: MelianConfig, tier: string): ReadonlySet<string> {
	return new Set(
		checksOfTier(config, tier)
			.filter((name) => name.startsWith("lens."))
			.map((name) => name.slice("lens.".length)),
	);
}

/**
 * The lenses of `tier` that cover each of `paths`, files outside a change, as `policy` defines them. A
 * review selects lenses for changed files alone, so this loads the lenses of these files' own folders.
 */
export async function lensesByPath(options: {
	readonly repoRoot: string;
	readonly policy: RepositorySource;
	readonly config: MelianConfig;
	readonly tier: string;
	readonly paths: readonly string[];
}): Promise<ReadonlyMap<string, readonly Lens[]>> {
	const { repoRoot, policy, config, tier, paths } = options;
	const named = lensNames(config, tier);
	const loaded = await Lens.load(repoRoot, policy, paths);
	const selected = Lens.select(
		loaded.filter((lens) => named.has(lens.name)),
		config,
		paths,
	);
	return new Map(
		paths.map((path) => [path, selected.filter(({ files }) => files.includes(path)).map(({ lens }) => lens)]),
	);
}

/** The names of the lenses `tier` runs that `policy` defines in any folder, whatever files each covers. */
export async function policyLensNames(options: {
	readonly repoRoot: string;
	readonly policy: RepositorySource;
	readonly config: MelianConfig;
	readonly tier: string;
}): Promise<ReadonlySet<string>> {
	const defined = await Lens.names(options.repoRoot, options.policy);
	return new Set([...lensNames(options.config, options.tier)].filter((name) => defined.has(name)));
}

/**
 * The lenses a tier's review selects for a changeset, and the band of levels each one's covered paths set. The review
 * builds its selection here, and a reader that checks a round's account builds the same selection for `TierAccount`.
 */
export class ChangeLenses {
	/** Every lens the caller loaded, selected or not. */
	readonly loaded: readonly Lens[];
	/** The lenses selected for the change, in selection order, each over every file it covers. */
	readonly selected: readonly CoveringLens[];
	/** The lenses that run: `selected`, each narrowed to the files an owed answer owes it, less any left with none. */
	readonly covering: readonly CoveringLens[];
	readonly #bands: ReadonlyMap<Lens, LevelBand>;
	readonly #skippable: ReadonlyMap<Lens, ReadonlySet<string>>;
	readonly #heads: ReadonlyMap<string, string>;

	private constructor(
		loaded: readonly Lens[],
		selected: readonly CoveringLens[],
		covering: readonly CoveringLens[],
		bands: ReadonlyMap<Lens, LevelBand>,
		skippable: ReadonlyMap<Lens, ReadonlySet<string>>,
		heads: ReadonlyMap<string, string>,
	) {
		this.loaded = loaded;
		this.selected = selected;
		this.covering = covering;
		this.#bands = bands;
		this.#skippable = skippable;
		this.#heads = heads;
	}

	/**
	 * The lenses of `tier` that `changeset`'s paths, a file's old path among them, call for under `config`. Each band
	 * comes from the `melian.yaml` nearest each covered path at `policy`, or from `config` alone without one, with
	 * `floor` as the floor no file sets. The review passes `careful` for a head it does not trust and an uncalibrated
	 * decider, and `quick` otherwise; neither is `skip`, so a reader checking which skips an account allows may pass
	 * either. With `owed`, each variant runs on only the files the answer owes it; a file the answer holds no row for, a
	 * pair whose floor is `skip`, stays. Each band is still read across every file the variant covers, so the band a
	 * narrowed run is held to is never looser than the full selection's.
	 */
	static async read(options: {
		readonly changeset: Changeset;
		readonly lenses: readonly Lens[];
		readonly config: MelianConfig;
		readonly tier: string;
		readonly policy?: RepositorySource;
		readonly floor: ScrutinyLevel;
		readonly owed?: readonly OwedRow[];
	}): Promise<ChangeLenses> {
		const { changeset, lenses, config, policy, floor, owed } = options;
		const named = lensNames(config, options.tier);
		const selected = Lens.select(
			lenses.filter((lens) => named.has(lens.name)),
			config,
			changeset.revision.paths(),
		);
		// A lens selected through a file's old path covers its head path for this review, so it can report what it moved.
		const full = selected.map((selection) => {
			const { files } = selection;
			const moved = changeset.revision.files
				.filter((file) => file.oldPath !== undefined && files.includes(file.oldPath) && !files.includes(file.path))
				.map((file) => file.path);
			return { ...selection, moved, covers: [...files, ...moved] };
		});
		const lookup = policy === undefined ? undefined : configLookup(changeset.repoRoot, policy);
		const heads = headPaths(changeset.revision.files);
		const bands = new Map<Lens, LevelBand>();
		const skippable = new Map<Lens, ReadonlySet<string>>();
		for (const { lens, covers } of full) {
			const configs = lookup === undefined ? [config] : await Promise.all(covers.map((path) => lookup(path)));
			const settings = configs.map((each) =>
				Object.hasOwn(each.lenses, lens.name) ? each.lenses[lens.name] : undefined,
			);
			const each = settings.map((setting) => LevelBand.of(setting?.level, floor));
			bands.set(lens, LevelBand.across(each));
			// A file may be skipped only when every path the lens covers it by allows it, as its policy digest reads it.
			const required = new Set(
				covers
					.filter((_, index) => (each[index] ?? each[0]!).floor !== "skip")
					.map((path) => heads.get(path) ?? path),
			);
			skippable.set(
				lens,
				new Set(covers.map((path) => heads.get(path) ?? path).filter((path) => !required.has(path))),
			);
		}
		const covering = owed === undefined ? full : narrowed(full, owed, heads);
		return new ChangeLenses(lenses, full, covering, bands, skippable, heads);
	}

	/**
	 * The rows of `owed` that owe a read no selected lens variant covers, a covered path taken by its head path. No
	 * narrowed run reads such a row's file, so a review must not act on an answer that holds one.
	 */
	unselected(owed: readonly OwedRow[]): OwedRow[] {
		return owed.filter(
			(row) =>
				row.owed &&
				!this.selected.some(
					({ lens, covers }) =>
						lens.name === row.lens &&
						lens.version === row.version &&
						covers.some((path) => (this.#heads.get(path) ?? path) === row.key),
				),
		);
	}

	/** The names of selected lenses no variant of which runs, since the answer owes each nothing. */
	covered(): string[] {
		const running = new Set(this.covering.map(({ lens }) => lens.name));
		return [...new Set(this.selected.map(({ lens }) => lens.name))].filter((name) => !running.has(name));
	}

	/** The band of levels `lens`'s covered paths set; it must be a selected lens. */
	band(lens: Lens): LevelBand {
		const band = this.#bands.get(lens);
		if (band === undefined) throw new RangeError(`lens ${lens.name} is not selected for the change`);
		return band;
	}

	/** The head path of each file `lens` covers whose settings let the lens skip it, so leaving it unread owes nothing. */
	skippable(lens: Lens): ReadonlySet<string> {
		return this.#skippable.get(lens) ?? new Set();
	}

	/** The lenses as `TierAccount.of` takes them. */
	tierLenses(): TierLenses {
		return {
			loaded: this.loaded.map((lens) => lens.name),
			selected: this.selected.map(({ lens, covers }) => ({ name: lens.name, covers, band: this.band(lens) })),
		};
	}
}

// Each changed path, a renamed file's old path included, by the head path an owed answer keys it by.
function headPaths(files: readonly { readonly path: string; readonly oldPath?: string }[]): Map<string, string> {
	const headPath = new Map<string, string>();
	for (const file of files) {
		if (file.oldPath !== undefined) headPath.set(file.oldPath, file.path);
	}
	for (const file of files) headPath.set(file.path, file.path);
	return headPath;
}

function narrowed(
	full: readonly CoveringLens[],
	owed: readonly OwedRow[],
	headPath: ReadonlyMap<string, string>,
): CoveringLens[] {
	const rows = new Map(owed.map((row) => [JSON.stringify([row.lens, row.version, row.key]), row.owed]));
	return full.flatMap((selection) => {
		const { lens } = selection;
		const keep = (path: string) =>
			rows.get(JSON.stringify([lens.name, lens.version, headPath.get(path) ?? path])) !== false;
		const files = selection.files.filter(keep);
		const moved = selection.moved.filter(keep);
		return files.length + moved.length === 0 ? [] : [{ ...selection, files, moved, covers: [...files, ...moved] }];
	});
}
