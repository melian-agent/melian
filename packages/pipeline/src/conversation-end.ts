import { defineTask, GenerationTask, hook, hookTask, type JsonObject, ToolResultEntry } from "./harness.ts";

/**
 * `result`, asking for its conversation to end. When any tool asks for the end, the conversation ends, whatever else was
 * in that turn: an extension whose tool returns one holds what {@link conversationEnding} defines.
 */
export function endsConversation<T extends { readonly output?: unknown; readonly details?: JsonObject }>(
	result: T,
): T & { details: JsonObject & { endsConversation: true } } {
	return { ...result, details: { ...result.details, endsConversation: true } };
}

/**
 * The hook and the task that end a conversation once a tool asked, for the extension `owner`. Pi honours a tool's own
 * `terminate` only if every call of the turn returns it, and a call it refuses itself, such as one with malformed
 * arguments, never does. So no tool asks Pi: the hook reads what each asked, once all have settled. Each extension has a
 * task of its own, since a registry takes a task's name once.
 */
export function conversationEnding(owner: string) {
	const task = defineTask<null, { phase: "end" }, { terminate: true }>({
		name: `${owner}.end`,
		version: 1,
		initial: () => ({ phase: "end" }),
		phases: {
			end: async (_task, runtime, context) => {
				await runtime.commit(
					() => ({ status: "terminal", outcome: { status: "completed", result: { terminate: true } } }),
					context,
				);
			},
		},
		abort: async (_task, runtime, context) => {
			await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context);
		},
	});
	return {
		task,
		hook: hook(GenerationTask, {
			afterTools: async (_assistant, results, api, context) => {
				for (const id of results) {
					const message = (await api.entry(ToolResultEntry, id, context))?.model?.[0];
					const details = message?.role === "toolResult" ? (message.details as JsonObject | undefined) : undefined;
					if (details?.endsConversation === true) return { tasks: [hookTask(task, null)] };
				}
				return undefined;
			},
		}),
	};
}
