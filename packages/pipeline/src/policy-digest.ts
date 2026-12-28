import { createHash } from "node:crypto";
import {
	type ChangedFile,
	type Changeset,
	canonicalJson,
	configLookup,
	type Lens,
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
import type { ChangeLenses } from "./change-lenses.ts";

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
	/** The sha256, in hex, for a run at a level the band holds. */
	readonly value: string;
	// The sha256 for a run at each declared level above the band, which also covers the route it took there.
	readonly #above: ReadonlyMap<ScrutinyLevel, string>;
	/** The floor of the file's band for the lens; at `skip` the lens owes the file nothing, whatever triage chooses. */
	readonly required: ScrutinyLevel | "skip";
	readonly #accepted: ReadonlyMap<ScrutinyLevel, ReadonlySet<string>>;

	private constructor(
		value: string,
		above: ReadonlyMap<ScrutinyLevel, string>,
		required: ScrutinyLevel | "skip",
		accepted: ReadonlyMap<ScrutinyLevel, ReadonlySet<string>>,
	) {
		this.value = value;
		this.#above = above;
		this.required = required;
		this.#accepted = accepted;
	}

	/**
	 * The digest of what `lens` reviews `file` under: the lens's name and scope, which name its variant; the file's band
	 * for the lens; the lenses that apply to the file, by
	 * name; the standards the lens carries for it, and the names of those it looks up; the lens's committed route at each level the band holds, its fallbacks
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
		const routes = new Map(
			lens.declaredLevels().map((level) => [level, lensRoute ?? models[lens.level(level).tier]] as const),
		);
		// Each prober tier's accepted models are hashed with every tier's below. A lens that never probes adds nothing,
		// so the digests already recorded for it hold.
		const probersAt = (levels: readonly ScrutinyLevel[]) =>
			levels.flatMap((level) => {
				const tier = lens.level(level).probe?.prober;
				return tier === undefined ? [] : [{ level, tier, route: routeInput(models[tier]) }];
			});
		const digested = (levels: readonly ScrutinyLevel[], probers = probersAt(levels)) => ({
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
				// The names alone: a named standard's text decides nothing here, by the ruling of 2026-12-28.
				...(standards.named.length === 0 ? {} : { named: standards.named.map(({ name }) => name).sort() }),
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
		});
		const hashed = (levels: readonly ScrutinyLevel[]) =>
			createHash("sha256")
				.update(canonicalJson(JSON.parse(JSON.stringify(digested(levels)))))
				.digest("hex");
		const declared = lens.declaredLevels();
		const held = band.holds(declared);
		const above = LevelBand.of({ floor: band.ceiling }).holds(declared);
		const accepted = new Map(
			[...routes].map(([level, route]) => {
				const listed = route?.accept ?? [
					...(route?.model === undefined ? [] : [route.model]),
					...(route?.fallbacks ?? []).map(fallbackModel),
				];
				return [level, new Set(listed)] as const;
			}),
		);
		return new PolicyDigest(
			hashed(held),
			new Map(above.filter((level) => level !== band.ceiling).map((level) => [level, hashed([...held, level])])),
			band.floor,
			accepted,
		);
	}

	/**
	 * The sha256 a run at `level` read the file under. A run covers many files, so another file's floor can take it above
	 * this one's band, and the route it took there then counts too.
	 */
	under(level: ScrutinyLevel): string {
		return this.#above.get(level) ?? this.value;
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
 * The committed policy of each changed file of a changeset, read once: which of the review's lenses cover each file,
 * and each lens's {@link PolicyDigest} for it. The lenses are the review's own {@link ChangeLenses}, so a file's rows and
 * digests name the lens objects the review runs. Policy comes from a revision, so no preference file reaches it.
 */
export class FilePolicies {
	readonly #applying: ReadonlyMap<string, readonly Lens[]>;
	readonly #digests: ReadonlyMap<string, PolicyDigest>;
	readonly #verifier: ReadonlySet<string | undefined>;
	readonly #unchanged: ReadonlyMap<string, readonly Lens[]>;
	readonly #named: ReadonlySet<string> | undefined;

	private constructor(
		applying: ReadonlyMap<string, readonly Lens[]>,
		digests: ReadonlyMap<string, PolicyDigest>,
		verifier: ReadonlySet<string | undefined>,
		unchanged: ReadonlyMap<string, readonly Lens[]>,
		named: ReadonlySet<string> | undefined,
	) {
		this.#applying = applying;
		this.#digests = digests;
		this.#verifier = verifier;
		this.#unchanged = unchanged;
		this.#named = named;
	}

	/**
	 * Reads each changed file's policy from `policy`, a revision. A file's lenses are those of `lenses` that cover its
	 * path or its old path. Its band is taken across both paths, each end at `floor` where no file sets it, from the
	 * `melian.yaml` nearest each. `config` is the configuration the review routes its lenses with.
	 * `unchanged` gives the lenses that cover each file outside the change a reader asks about, and `named` every lens the
	 * policy has, as `policyLensNames` reads them.
	 */
	static async read(options: {
		readonly changeset: Changeset;
		readonly policy: Extract<RepositorySource, { kind: "revision" }>;
		readonly lenses: ChangeLenses;
		readonly standards: Standards;
		readonly floor: TriageChoice;
		readonly config: MelianConfig;
		readonly unchanged?: ReadonlyMap<string, readonly Lens[]>;
		readonly named?: ReadonlySet<string>;
	}): Promise<FilePolicies> {
		const { changeset, policy, lenses } = options;
		const lookup = configLookup(changeset.repoRoot, policy);
		const applying = new Map<string, readonly Lens[]>();
		const digests = new Map<string, PolicyDigest>();
		for (const file of changeset.revision.files) {
			const paths = coveragePaths(file);
			const covering = lenses.selected
				.filter(({ covers }) => paths.some((path) => covers.includes(path)))
				.map(({ lens }) => lens);
			const configs = await Promise.all(paths.map((path) => lookup(path)));
			applying.set(file.path, covering);
			for (const { lens, digest } of selection({ ...options, lenses: covering, paths, configs }))
				digests.set(digestKey(file.path, lens), digest);
		}
		// The verifier's route is the committed root melian.yaml's, never the review's, which a preference file can widen. With
		// no model or accept list of its own, the verifier borrows the lens tiers, as `ReviewPlan.verifierRoute` does.
		const { models } = await lookup("melian.yaml");
		const own = models.verifier;
		const routes = (
			own?.model !== undefined || own?.accept !== undefined ? [own] : [models.heavy, models.medium, models.light]
		).filter((route) => route !== undefined);
		const accepted = routes.flatMap(
			(route) => route.accept ?? [route.model, ...(route.fallbacks ?? []).map(fallbackModel)],
		);
		return new FilePolicies(applying, digests, new Set(accepted), options.unchanged ?? new Map(), options.named);
	}

	/**
	 * Whether the committed verifier route accepts `model`: one its `accept` names, or, without one, its model or a
	 * fallback, as {@link PolicyDigest.accepts} reads a lens's route.
	 */
	verifierAccepts(model: string): boolean {
		return this.#verifier.has(model);
	}

	/**
	 * Whether the policy no longer has a lens named `lens`, for any file. One it has for other files alone is not removed,
	 * since a push can move code out of its reach. Where the policy's names were not read, none is.
	 */
	removed(lens: string): boolean {
		return this.#named !== undefined && !this.#named.has(lens);
	}

	/** The lenses that cover the changed file keyed `key`, in selection order; none for a file outside the change. */
	lenses(key: string): readonly Lens[] {
		return this.#applying.get(key) ?? [];
	}

	/**
	 * The lenses that cover `path`, a file outside the change. A file the policy was not read for has none,
	 * so a reader takes its lens as gone and leaves the finding open.
	 */
	unchanged(path: string): readonly Lens[] {
		return this.#unchanged.get(path) ?? [];
	}

	/**
	 * The digest of `lens` for the changed file keyed `key`, or `undefined` when no lens that covers the file has its
	 * name and version. A file renamed across folders can be covered by two variants of one name, and each has its own
	 * digest. A run records it for each file it was shown, and the reader checks beside it that the run's level meets
	 * the file's band.
	 */
	digest(key: string, lens: Pick<Lens, "name" | "version">): PolicyDigest | undefined {
		return this.#digests.get(digestKey(key, lens));
	}
}

// Each of `lenses` with its digest for a file's `paths`, its band from `configs`, and its route from the review's
// `config`.
function selection(options: {
	readonly lenses: readonly Lens[];
	readonly standards: Standards;
	readonly floor: TriageChoice;
	readonly paths: readonly string[];
	readonly configs: readonly MelianConfig[];
	readonly config: MelianConfig;
}): { readonly lens: Lens; readonly digest: PolicyDigest }[] {
	const { lenses, paths, configs, config, floor, standards } = options;
	return lenses.map((lens) => ({
		lens,
		digest: PolicyDigest.of({
			lens,
			band: LevelBand.across(
				configs.map((each) =>
					LevelBand.of(Object.hasOwn(each.lenses, lens.name) ? each.lenses[lens.name]!.level : undefined, floor),
				),
			),
			applying: lenses.map(({ name }) => name),
			standards: lens.standards ? standards.forFiles(paths, lens.standardNames()) : StandardsReading.from([]),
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
