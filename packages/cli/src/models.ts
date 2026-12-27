import { readFile } from "node:fs/promises";
import {
	type Decider,
	type Lens,
	type LensTier,
	type LoadedConfig,
	type MelianConfig,
	ModelRoutingError,
	type NamedCredential,
	ReviewPlan,
	resolveModelForTier,
	visibleText,
} from "@melian-agent/core";
import { FallbackDecider } from "@melian-agent/decisions";
import {
	createReviewModels,
	planInputs,
	type ReviewModels,
	RouteTextModel,
	unlockCredentials,
} from "@melian-agent/pipeline";
import { createScriptedModels, type LensScript, scriptLenses } from "@melian-agent/pipeline/testing";
import { CliError } from "./repository.ts";

/**
 * The environment variable that switches the CLI to scripted mode: the path of a lens script, in a golden's
 * `script.json` shape. Every lens tier routes to a fake model that answers each lens from it, as `--model` would
 * route it, and storage moves under `melian/scripted/` so nothing a script produced can be published. It exists so
 * tests can run the CLI end to end without a provider.
 */
export const scriptVariable = "MELIAN_TEST_SCRIPT";

const tiers: readonly LensTier[] = ["light", "medium", "heavy"];

export interface ReviewSetup {
	readonly models: ReviewModels;
	readonly plan: ReviewPlan;
	/** Whether a failed model request is retried with backoff; scripted mode fails it at once. */
	readonly retry: boolean;
}

// Triage's LLM fallback, on the first of the plan's lens tier routes with a model that has credentials. A tier whose route cannot be
// read is passed over, as one without credentials is, so a broken route no lens uses never stops a review. With none,
// every lens runs at its default level, and `skipped` says why.
export async function fallbackDecider(
	config: MelianConfig,
	models: ReviewModels,
): Promise<
	| { readonly decider: Decider; readonly model: string; readonly providers?: readonly string[] }
	| { readonly skipped: string }
> {
	const passed: string[] = [];
	for (const tier of tiers) {
		if (config.models[tier]?.model === undefined) {
			passed.push(`${tier} is not routed`);
			continue;
		}
		let route: ReturnType<typeof resolveModelForTier>;
		try {
			route = resolveModelForTier(tier, config.models);
		} catch (error) {
			if (!(error instanceof ModelRoutingError)) throw error;
			passed.push(error.message);
			continue;
		}
		const text = await RouteTextModel.create(
			models,
			[route.model, ...route.fallbacks],
			config.models[tier]?.thinking,
		);
		if (text !== undefined)
			return { decider: new FallbackDecider(text), model: text.name, providers: text.providers };
		passed.push(`no model of ${tier} has credentials`);
	}
	return { skipped: `no lens tier reaches a model for the LLM fallback: ${passed.join("; ")}` };
}

export class Triage {
	readonly decider: Decider | undefined;
	readonly skipped: string | undefined;
	readonly #models: ReviewModels;
	readonly #providers: readonly string[];

	private constructor(
		decider: Decider | undefined,
		skipped: string | undefined,
		models: ReviewModels,
		providers: readonly string[],
	) {
		this.decider = decider;
		this.skipped = skipped;
		this.#models = models;
		this.#providers = providers;
	}

	// Planning describes credentials; only the concrete task unlocks its route.
	static async create(options: {
		readonly scripted: boolean;
		readonly config: MelianConfig;
		readonly plan: ReviewPlan;
		readonly models: ReviewModels;
		readonly decide?: typeof fallbackDecider;
	}): Promise<Triage> {
		const { scripted, config, plan, models, decide = fallbackDecider } = options;
		if (plan.lenses.length === 0 || scripted) return new Triage(undefined, undefined, models, []);
		const chosen = await decide({ ...config, models: plan.routes() }, models);
		return "decider" in chosen
			? new Triage(
					chosen.decider,
					undefined,
					models,
					chosen.providers ?? /^([^/]+)\//.exec(chosen.model)?.slice(1) ?? [],
				)
			: new Triage(undefined, chosen.skipped, models, []);
	}

	/** Unlocks only this task's providers. The credential store runs each command once per process. */
	unlockModels(providers: readonly string[]): Promise<void> {
		return unlockCredentials(this.#models, providers);
	}

	harnessOptions(): { readonly decider?: Decider; readonly deciderProviders?: readonly string[] } {
		return this.decider === undefined ? {} : { decider: this.decider, deciderProviders: this.#providers };
	}

	reviewOptions(): {
		readonly decider?: Decider;
		readonly triageSkipped?: string;
		readonly triageProviders: readonly string[];
		readonly unlockModels: (providers: readonly string[]) => Promise<void>;
	} {
		return {
			triageProviders: this.#providers,
			unlockModels: (providers) => this.unlockModels(providers),
			...(this.decider === undefined ? {} : { decider: this.decider }),
			...(this.skipped === undefined ? {} : { triageSkipped: this.skipped }),
		};
	}
}

async function readScript(path: string): Promise<LensScript> {
	const text = await readFile(path, "utf8").catch(() => {
		throw new CliError(`${scriptVariable} names ${path}, which cannot be read`);
	});
	const script: unknown = JSON.parse(text);
	if (typeof script !== "object" || script === null || Array.isArray(script)) {
		throw new CliError(`${path} is not a lens script: expected an object of lens names to turns`);
	}
	return script as LensScript;
}

// Why a review cannot run, or undefined when it can: a decision provider has no adapter yet. `review` refuses on it;
// doctor reports it beside the plan.
export function decisionProviderRefusal(config: MelianConfig): string | undefined {
	const { provider } = config.decisions;
	return provider === undefined
		? undefined
		: `melian.yaml sets decisions.provider to ${visibleText(provider)}, and Melian has no adapter for a decision provider until milestone 4; remove the key, and triage runs on the LLM fallback`;
}

// Under the script variable every lens tier runs on the fake, routed as --model would route it.
export async function reviewModels(
	env: NodeJS.ProcessEnv,
	loaded: LoadedConfig,
	lenses: readonly Lens[],
	options: {
		readonly model?: string | undefined;
		readonly checks: readonly string[];
		readonly credentials: readonly NamedCredential[];
	},
): Promise<ReviewSetup> {
	const scriptPath = env[scriptVariable];
	const scripted = scriptPath !== undefined && scriptPath !== "";
	let models: ReviewModels;
	let model = options.model;
	if (scripted) {
		const fake = createScriptedModels({ models: [{ id: "scripted" }] });
		scriptLenses(fake, lenses, await readScript(scriptPath));
		const ref = fake.ref("scripted");
		models = fake.review;
		model = `${ref.provider}/${ref.modelId}`;
	} else {
		models = createReviewModels({ credentials: options.credentials });
	}
	const { catalog, credentials } = await planInputs(models);
	const plan = ReviewPlan.resolve({
		config: loaded.config,
		routes: loaded.routes,
		...(model === undefined ? {} : { model }),
		catalog,
		...(scripted ? { partialCatalog: true as const } : {}),
		credentials,
		lenses,
		checks: options.checks,
	});
	return { models, plan, retry: !scripted };
}

export function isScripted(env: NodeJS.ProcessEnv): boolean {
	return (env[scriptVariable] ?? "") !== "";
}

// For a harness that only reads or publishes, which never asks a model.
export function idleModels(env: NodeJS.ProcessEnv): ReviewModels {
	return isScripted(env) ? createScriptedModels().review : createReviewModels();
}
