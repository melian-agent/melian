// A review of a level that probes over SQLite, for a crash test: trust-boundary at deep with a prober on its own level's
// route, which holds two providers, `first` and `second`, so a failover is visible in the providers a task resumes.
import { Changeset, type DependencySource, defaultConfig, Lens, type MelianConfig } from "@melian-agent/core";
import { openSqliteStorage } from "../../src/harness.ts";
import type { ProbeSandbox } from "../../src/probe.ts";
import { ReviewHarness, reviewChangeset } from "../../src/review.ts";
import {
	createFakeModels,
	fauxAssistantMessage,
	type ScriptedReply,
	scriptConversations,
	unconfinedSandbox,
} from "../../src/testing.ts";

export const plannerMatch = "Your role at this level: the attack planner";
export const proberMatch = "You are the prober for the trust-boundary lens";

// The replies each provider gives each role; `planner` answers what it is told of unread files only when `reminded`.
export type ProbingReplies = Record<
	"first" | "second",
	{ planner: ScriptedReply[]; prober: ScriptedReply[]; reminded?: true }
>;

export async function probingReview(
	repo: string,
	database: string,
	replies: ProbingReplies & { readonly resume?: true },
	sandbox: ProbeSandbox = unconfinedSandbox(),
	// A lens that does not probe, which answers once; `extra` is added to its instructions, which changes its request.
	plain?: { readonly lens: string; readonly match: string; readonly extra?: string },
	dependencySources?: readonly DependencySource[],
) {
	const first = createFakeModels({ provider: "first", models: [{ id: "a" }] });
	const second = createFakeModels({ provider: "second", models: [{ id: "b" }] }, first.review);
	const [requests] = (
		[
			[first, replies.first],
			[second, replies.second],
		] as const
	).map(([fake, scripted]) =>
		scriptConversations(fake, [
			{ match: plannerMatch, replies: scripted.planner, ...(scripted.reminded ? { reminded: true } : {}) },
			{ match: proberMatch, replies: scripted.prober },
			...(plain === undefined ? [] : [{ match: plain.match, replies: [fauxAssistantMessage("Done.")] }]),
		]),
	);
	const harness = await ReviewHarness.open(await openSqliteStorage(database), first.review, {
		// On a hard restart Pi consumes a retry before asking the model again.
		retry: replies.resume === true,
		probeSandbox: sandbox,
		...(dependencySources === undefined ? {} : { dependencySources }),
	});
	const changeset = await Changeset.resolve(repo, "main...feature");
	const lenses = (await Lens.load(repo, { kind: "revision", commit: changeset.revision.base }, [])).map((lens) => {
		if (lens.name === "trust-boundary")
			return Lens.from({ ...lens.toJSON(), levels: { ...lens.levels, deep: { ...lens.level("deep"), probe: {} } } });
		if (lens.name === plain?.lens && plain.extra !== undefined)
			return Lens.from({ ...lens.toJSON(), instructions: `${lens.instructions}\n\n${plain.extra}` });
		return lens;
	});
	const config: MelianConfig = {
		...defaultConfig,
		tiers: { full: ["lens.trust-boundary", ...(plain === undefined ? [] : [`lens.${plain.lens}`])] },
		lenses: { "trust-boundary": { level: { floor: "deep" } } },
		models: { heavy: { model: "first/a", fallbacks: ["second/b"] } },
	};
	const review = () =>
		reviewChangeset({
			harness,
			changeset,
			config,
			lenses,
			standards: [],
			models: first.review,
			writer: { trusted: true, by: "reviewer" },
		});
	return { harness, review, requests: requests! };
}
