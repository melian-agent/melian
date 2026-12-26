// A review of one lens, correctness, over the two files a branch changes, for tests of what Melian tells a lens it has
// not read. Its route holds two providers, `first` and `second`, so a move between them shows.
import { Changeset, defaultConfig, Lens, type LensBudget, MemoryRecordStore, reviewPayloads } from "@melian-agent/core";
import type { OwedRow } from "../../src/change-lenses.ts";
import type { Storage } from "../../src/harness.ts";
import { ReviewHarness, reviewChangeset } from "../../src/review.ts";
import {
	createFakeModels,
	fauxAssistantMessage,
	fauxToolCall,
	type ScriptedReply,
	scriptConversations,
} from "../../src/testing.ts";

export const correctness = "You are the correctness reviewer";
export const done = () => fauxAssistantMessage("Done.");
export const reads = (...paths: string[]) =>
	fauxAssistantMessage(fauxToolCall("read_diff", { paths }), { stopReason: "toolUse" });
export const failing = (errorMessage: string) => fauxAssistantMessage("", { stopReason: "error", errorMessage });
export const limited = () => failing("usage_limit_reached");

export async function unreadReview(
	repo: string,
	storage: Storage,
	replies: { readonly first: readonly ScriptedReply[]; readonly second?: readonly ScriptedReply[] },
	options: {
		readonly budget?: Partial<LensBudget>;
		readonly tools?: readonly [];
		readonly owed?: (version: string) => OwedRow[];
	} = {},
) {
	const first = createFakeModels({ provider: "first", models: [{ id: "a" }] });
	const second = createFakeModels({ provider: "second", models: [{ id: "b" }] }, first.review);
	const script = (given: readonly ScriptedReply[]) => [
		{ match: correctness, replies: given, reminded: true as const },
	];
	const requests = scriptConversations(first, script(replies.first))[correctness]!;
	const later = scriptConversations(second, script(replies.second ?? []))[correctness]!;
	const harness = await ReviewHarness.open(storage, first.review, { retry: false });
	const changeset = await Changeset.resolve(repo, "main...feature");
	const lenses = (await Lens.builtins())
		.filter(({ name }) => name === "correctness")
		.map((lens) => {
			const careful = lens.level("careful");
			return Lens.from({
				...lens.toJSON(),
				...(options.tools === undefined ? {} : { tools: [] }),
				levels: { ...lens.levels, careful: { ...careful, budget: { ...careful.budget, ...options.budget } } },
			});
		});
	const records = new MemoryRecordStore({ payloads: reviewPayloads });
	const review = () =>
		reviewChangeset({
			harness,
			changeset,
			config: {
				...defaultConfig,
				tiers: { full: ["lens.correctness"] },
				models: { heavy: { model: "first/a", fallbacks: ["second/b"] } },
			},
			lenses,
			standards: [],
			models: first.review,
			records,
			...(options.owed === undefined
				? {}
				: { owed: { rows: options.owed(lenses[0]!.version), hash: "e".repeat(64), basis: null } }),
		});
	return { harness, review, requests, later, records, changeset };
}
