import { expect, it } from "vitest";
import {
	backgroundContext as context,
	createMemoryStorage,
	type EntryId,
	type GenerationTask,
	type hook,
	openHarness,
} from "../src/harness.ts";
import { budgetRoundHook, EndBudgetRound, LensDocument } from "../src/lens-tools.ts";
import { createReviewRegistry } from "../src/review.ts";
import { summarizeExtension } from "../src/summarize.ts";
import { createFakeModels, fauxAssistantMessage, fauxToolCall, scriptConversations, textOf } from "../src/testing.ts";
import { ModelUsageDocument } from "../src/token-usage.ts";

it("Pi contract keeps ordinary lens and usage changes as deltas", () => {
	const policy = { deltasSinceBase: 3 };
	expect(LensDocument.definition.checkpointWhen(LensDocument.definition.initial(), [], policy)).toBe(false);
	expect(ModelUsageDocument.definition.checkpointWhen(ModelUsageDocument.definition.initial(null), [], policy)).toBe(
		false,
	);
});

it("Pi contract aborts a pending budget stop without asking the model", async () => {
	const checkpoint = EndBudgetRound.definition.initial(null);
	expect(checkpoint).toEqual({ phase: "end" });
	expect(EndBudgetRound.definition.phases[checkpoint.phase]).toBeTypeOf("function");
	const fake = createFakeModels();
	const harness = await openHarness(createMemoryStorage(), { models: fake.models, registry: createReviewRegistry() });
	try {
		const root = await harness.root(context);
		const id = await root.commit(
			(tx) => tx.createTask(EndBudgetRound, null, { ownership: { kind: "conversation" } }),
			context,
		);
		await harness.abortTask(id, context);
		const task = await harness.waitForTask(id, context);
		expect(task.kind).toBe("melian.end-budget-round");
		expect(task.state.outcome).toEqual({ status: "aborted" });
		expect(fake.provider.state.callCount).toBe(0);
	} finally {
		await harness.close(context);
	}
});

// A walkthrough ends in the tool round. Its acknowledgement remains visible without a further model turn.
it("Pi contract retains the walkthrough result and stops after the tool", async () => {
	const fake = createFakeModels();
	const requests = scriptConversations(fake, [
		{
			match: "Record a walkthrough",
			replies: [
				fauxAssistantMessage(fauxToolCall("record_walkthrough", { summary: "Changed one line.", files: [] }), {
					stopReason: "toolUse",
				}),
			],
		},
	]);
	const harness = await openHarness(createMemoryStorage(), { models: fake.models, registry: createReviewRegistry() });
	try {
		const root = await harness.root(context, {
			agent: {
				model: fake.ref(),
				instructions: "Record a walkthrough",
				tools: [...(summarizeExtension.tools ?? [])],
				extensions: [summarizeExtension],
			},
		});
		const outcome = await (
			await root.submit({ type: "input", content: "Record.", requestId: "record" }, context)
		).wait(context);
		expect(outcome.status).toBe("done");
		expect(requests["Record a walkthrough"]).toHaveLength(1);
		expect(
			(await root.context(context)).messages.filter((message) => message.role === "toolResult").map(textOf),
		).toEqual(["Walkthrough recorded."]);
	} finally {
		await harness.close(context);
	}
});

// The extension also sees rounds before a lens has metered a tool. Neither absence is a hook failure.
it.each([undefined, {}])("Pi contract leaves an unmetered round alone with lens state %j", async (state) => {
	const hooks = budgetRoundHook.handlers as Parameters<typeof hook<typeof GenerationTask>>[1];
	const afterTools = hooks.afterTools!;
	const api = { conversationId: 1, snapshot: async () => state } as unknown as Parameters<typeof afterTools>[2];
	expect(await afterTools(2 as EntryId, [3 as EntryId, 4 as EntryId], api, context)).toBeUndefined();
});
