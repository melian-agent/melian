// A review of one lens, correctness, over the two files a branch changes, for tests of what Melian tells a lens it has
// not read. Its route holds two providers, `first` and `second`, so a move between them shows.
import {
	Changeset,
	defaultConfig,
	everyRecordCounts,
	Lens,
	type LensBudget,
	MemoryRecordStore,
	RecordSet,
	reviewPayloads,
	Standards,
} from "@melian-agent/core";
import { ChangeLenses, type OwedRow, triageFloor } from "../../src/change-lenses.ts";
import { CoverageReader, PresentChange } from "../../src/coverage-reader.ts";
import type { Storage } from "../../src/harness.ts";
import { FilePolicies } from "../../src/policy-digest.ts";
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
		readonly resume?: true;
		readonly tools?: readonly [];
		readonly owed?: (version: string) => OwedRow[];
		// Whether the base's own policy decides, as in a review whose records say what is still owed.
		readonly policy?: true;
		// The standards the lens looks up instead of carrying.
		readonly names?: readonly string[];
	} = {},
) {
	const first = createFakeModels({ provider: "first", models: [{ id: "a" }] });
	const second = createFakeModels({ provider: "second", models: [{ id: "b" }] }, first.review);
	const script = (given: readonly ScriptedReply[]) => [
		{ match: correctness, replies: given, reminded: true as const },
	];
	const requests = scriptConversations(first, script(replies.first))[correctness]!;
	const later = scriptConversations(second, script(replies.second ?? []))[correctness]!;
	const harness = await ReviewHarness.open(storage, first.review, { retry: options.resume === true });
	const changeset = await Changeset.resolve(repo, "main...feature");
	const lenses = (await Lens.builtins())
		.filter(({ name }) => name === "correctness")
		.map((lens) => {
			const careful = lens.level("careful");
			return Lens.from({
				...lens.toJSON(),
				...(options.tools === undefined ? {} : { tools: [] }),
				...(options.names === undefined ? {} : { standards: { name: options.names } }),
				levels: { ...lens.levels, careful: { ...careful, budget: { ...careful.budget, ...options.budget } } },
			});
		});
	const records = new MemoryRecordStore({ payloads: reviewPayloads });
	const config = {
		...defaultConfig,
		tiers: { full: ["lens.correctness" as const] },
		models: { heavy: { model: "first/a", fallbacks: ["second/b"] } },
	};
	// `at` is the commit the standards and policy are read from, the base unless a later one is given, or `worktree`.
	const review = async (at: string = changeset.revision.base) => {
		const source = at === "worktree" ? ({ kind: "worktree" } as const) : ({ kind: "revision", commit: at } as const);
		return reviewChangeset({
			harness,
			changeset,
			config,
			...(options.policy === undefined ? {} : { policy: source }),
			lenses,
			standards: await Standards.load(repo, source, changeset.revision.paths()),
			models: first.review,
			records,
			...(options.owed === undefined
				? {}
				: { owed: { rows: options.owed(lenses[0]!.version), hash: "e".repeat(64), basis: null } }),
		});
	};
	// What `shared` leaves each file owed to the lens, as a later review reads it.
	const owes = async (
		shared: Parameters<typeof RecordSet.of>[0],
		at: string = changeset.revision.base,
		names: readonly string[] | undefined = options.names,
	): Promise<OwedRow[]> => {
		const policy = { kind: "revision", commit: at } as const;
		const standards = await Standards.load(repo, policy, changeset.revision.paths());
		const read =
			names === options.names
				? lenses
				: lenses.map((lens) => Lens.from({ ...lens.toJSON(), standards: { name: names! } }));
		const floor = triageFloor({ policy });
		const selection = await ChangeLenses.read({ changeset, lenses: read, config, tier: "full", policy, floor });
		const policies = await FilePolicies.read({ changeset, policy, lenses: selection, standards, floor, config });
		const set = RecordSet.of(shared, { counts: everyRecordCounts, payloads: reviewPayloads });
		return [...CoverageReader.of(set, changeset.id).read(await PresentChange.read(changeset, set), policies).rows];
	};
	return { harness, review, requests, later, records, changeset, owes };
}
