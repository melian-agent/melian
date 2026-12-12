import { createHash } from "node:crypto";
import {
	type ChangedFile,
	type Changeset,
	canonicalJson,
	checksOfTier,
	configLookup,
	Lens,
	LevelBand,
	type MelianConfig,
	type ModelRoute,
	modelTiers,
	type RepositorySource,
	type ScrutinyLevel,
	type Standards,
	StandardsReading,
	type TriageChoice,
} from "@melian-agent/core";

type Fallback = NonNullable<ModelRoute["fallbacks"]>[number];

const fallbackModel = (fallback: Fallback) => (typeof fallback === "string" ? fallback : fallback.model);

function routeInput(route: ModelRoute | undefined) {
	if (route === undefined) return null;
	const fallbacks = (route.fallbacks ?? []).map((each) =>
		typeof each === "string" ? { model: each } : { model: each.model, thinking: each.thinking ?? null },
	);
	return {
		model: route.model ?? null,
		thinking: route.thinking ?? null,
		fallbacks: fallbacks.map((each) => canonicalJson(each)).sort(),
	};
}

/**
 * The committed policy a lens reviews one changed file under, as a sha256, with the level the band requires and the
 * models the route accepts. A record of coverage holds only while the file's digest is unchanged.
 */
export class PolicyDigest {
	/** The sha256, in hex. */
	readonly value: string;
	/** The floor of the file's band for the lens, with `skip` read as `quick`, since a skip never discharges a file. */
	readonly required: ScrutinyLevel;
	readonly #accepted: ReadonlyMap<ScrutinyLevel, ReadonlySet<string>>;

	private constructor(
		value: string,
		required: ScrutinyLevel,
		accepted: ReadonlyMap<ScrutinyLevel, ReadonlySet<string>>,
	) {
		this.value = value;
		this.required = required;
		this.#accepted = accepted;
	}

	/**
	 * The digest of what `lens` reviews `file` under: the lens's name and scope, which name its variant; the file's band
	 * for the lens; the lenses that apply to the file, by
	 * name; the standards the lens reads for it; the lens's committed route at each level the band holds, its fallbacks
	 * as a set; the route of each held level's prober tier, its fallbacks as a set; and each model tier's accepted models,
	 * `acceptOverridden` and thinking. The decision index is not hashed, by the maintainer's ruling of 2026-12-07 in the
	 * coordinator's session.
	 */
	static of(input: {
		readonly lens: Lens;
		readonly band: LevelBand;
		readonly applying: readonly string[];
		readonly standards: StandardsReading;
		readonly lensRoute: ModelRoute | undefined;
		readonly models: Readonly<Partial<Record<string, ModelRoute>>>;
	}): PolicyDigest {
		const { lens, band, standards, lensRoute, models } = input;
		const levels = band.holds(lens.declaredLevels());
		const routes = new Map(
			lens.declaredLevels().map((level) => [level, lensRoute ?? models[lens.level(level).tier]] as const),
		);
		// Each prober tier's accepted models are hashed with every tier's below. A lens that never probes adds nothing,
		// so the digests already recorded for it hold.
		const probers = levels.flatMap((level) => {
			const tier = lens.level(level).probe?.prober;
			return tier === undefined ? [] : [{ level, tier, route: routeInput(models[tier]) }];
		});
		const digested = {
			lens: { name: lens.name, scope: lens.scope },
			band: { floor: band.floor, ceiling: band.ceiling },
			applying: [...new Set(input.applying)].sort(),
			standards: {
				sections: standards.sections.map(({ path, content, importedBy }) => ({
					path,
					content,
					importedBy: importedBy ?? null,
				})),
				omitted: [...standards.omitted].sort(),
				refused: [...standards.refused].sort(),
				oversized: [...standards.oversized].sort(),
			},
			routes: levels.map((level) => ({ level, route: routeInput(routes.get(level)) })),
			...(probers.length === 0 ? {} : { probers }),
			tiers: modelTiers.map((tier) => {
				const route = models[tier];
				return {
					tier,
					accept: route?.accept === undefined ? null : [...route.accept].sort(),
					acceptOverridden: route?.acceptOverridden ?? null,
					thinking: route?.thinking ?? null,
				};
			}),
		};
		const value = createHash("sha256")
			.update(canonicalJson(JSON.parse(JSON.stringify(digested))))
			.digest("hex");
		const accepted = new Map(
			[...routes].map(([level, route]) => {
				const listed = route?.accept ?? [
					...(route?.model === undefined ? [] : [route.model]),
					...(route?.fallbacks ?? []).map(fallbackModel),
				];
				return [level, new Set(listed)] as const;
			}),
		);
		return new PolicyDigest(value, band.floor === "skip" ? "quick" : band.floor, accepted);
	}

	/**
	 * Whether the committed route at `level` accepts `model`: one its `accept` names, or, without one, its model or a
	 * fallback. A level the lens does not declare accepts none.
	 */
	accepts(level: ScrutinyLevel, model: string): boolean {
		return this.#accepted.get(level)?.has(model) ?? false;
	}
}

/**
 * The committed policy of each changed file of a changeset, read once: which of a tier's lenses apply to each file, and
 * each lens's {@link PolicyDigest} for it. Policy comes from a revision, so no preference file reaches it.
 */
export class FilePolicies {
	readonly #applying: ReadonlyMap<string, readonly Lens[]>;
	readonly #digests: ReadonlyMap<string, FileDigest>;

	private constructor(applying: ReadonlyMap<string, readonly Lens[]>, digests: ReadonlyMap<string, FileDigest>) {
		this.#applying = applying;
		this.#digests = digests;
	}

	/**
	 * Reads each changed file's policy from `policy`, a revision, under `tier`. A file's band is taken across its path
	 * and its old path, each end at `floor` where no file sets it, as the review takes it. `config` is the configuration
	 * the review selects and routes its lenses with, which a nearer file can do differently.
	 */
	static async read(options: {
		readonly changeset: Changeset;
		readonly policy: Extract<RepositorySource, { kind: "revision" }>;
		readonly lenses: readonly Lens[];
		readonly tier: string;
		readonly standards: Standards;
		readonly floor: TriageChoice;
		readonly config: MelianConfig;
	}): Promise<FilePolicies> {
		const { changeset, policy } = options;
		const lookup = configLookup(changeset.repoRoot, policy);
		const applying = new Map<string, readonly Lens[]>();
		const digests = new Map<string, FileDigest>();
		for (const file of changeset.revision.files) {
			const paths = coveragePaths(file);
			const configs = await Promise.all(paths.map((path) => lookup(path)));
			const own = selection({ ...options, paths, configs });
			const run = new Map(
				selection({ ...options, paths, configs: [options.config] }).map(({ lens, digest }) => [
					digestKey(file.path, lens),
					digest,
				]),
			);
			applying.set(
				file.path,
				own.map(({ lens }) => lens),
			);
			for (const { lens, digest } of own) {
				const key = digestKey(file.path, lens);
				digests.set(key, { digest, reviewedAlike: run.get(key)?.value === digest.value });
			}
		}
		return new FilePolicies(applying, digests);
	}

	/** The lenses that apply to the changed file keyed `key`, in selection order; none for a file outside the change. */
	lenses(key: string): readonly Lens[] {
		return this.#applying.get(key) ?? [];
	}

	/**
	 * The digest of `lens` for the changed file keyed `key`, or `undefined` when no lens the file's own policy selects
	 * has its name and version: another folder's variant has another, and so does one its configuration tunes another
	 * way. A file renamed across folders can select two variants of one name, and each has its own digest.
	 */
	digest(key: string, lens: Pick<Lens, "name" | "version">): PolicyDigest | undefined {
		return this.#digests.get(digestKey(key, lens))?.digest;
	}

	/**
	 * The digest a run of `lens` reviewed the changed file keyed `key` under: its {@link digest}, while the review's own
	 * selection for the file, under the review's configuration, gives the same digest; otherwise `undefined`, so the
	 * file stays owed.
	 */
	stamp(key: string, lens: Pick<Lens, "name" | "version">): PolicyDigest | undefined {
		const entry = this.#digests.get(digestKey(key, lens));
		return entry?.reviewedAlike === true ? entry.digest : undefined;
	}
}

type FileDigest = { readonly digest: PolicyDigest; readonly reviewedAlike: boolean };

// Each lens the nearest of `configs` selects for a file's `paths`, with its digest. The file's own policy and the
// review's selection both come from here, so the stamp compares every field the digest hashes.
function selection(options: {
	readonly lenses: readonly Lens[];
	readonly tier: string;
	readonly standards: Standards;
	readonly floor: TriageChoice;
	readonly paths: readonly string[];
	readonly configs: readonly MelianConfig[];
}): { readonly lens: Lens; readonly digest: PolicyDigest }[] {
	const { paths, configs, floor, standards } = options;
	const config = configs.at(-1)!;
	const named = new Set(
		checksOfTier(config, options.tier)
			.filter((name) => name.startsWith("lens."))
			.map((name) => name.slice("lens.".length)),
	);
	const selected = Lens.select(
		options.lenses.filter((lens) => named.has(lens.name)),
		config,
		paths,
	).map(({ lens }) => lens);
	return selected.map((lens) => ({
		lens,
		digest: PolicyDigest.of({
			lens,
			band: LevelBand.across(
				configs.map((each) =>
					LevelBand.of(Object.hasOwn(each.lenses, lens.name) ? each.lenses[lens.name]!.level : undefined, floor),
				),
			),
			applying: selected.map(({ name }) => name),
			standards: lens.standards ? standards.forFiles(paths) : StandardsReading.from([]),
			lensRoute: Object.hasOwn(config.lenses, lens.name) ? config.lenses[lens.name]!.route : undefined,
			models: config.models,
		}),
	}));
}

// A lens's version hashes its scope, so two variants a renamed file's two paths select keep an entry each.
const digestKey = (key: string, lens: Pick<Lens, "name" | "version">) => JSON.stringify([key, lens.name, lens.version]);

/** A changed file's paths, its old path first: the paths whose policy it is reviewed under. */
function coveragePaths(file: ChangedFile): string[] {
	return file.oldPath === undefined ? [file.path] : [file.oldPath, file.path];
}
