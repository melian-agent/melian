import { expect, it } from "vitest";
import { conversationEnding, endsConversation } from "../src/conversation-end.ts";

it("gives each extension a task and a hook of its own, since a registry takes a task's name once", () => {
	const { task, hook } = conversationEnding("melian.one");
	expect(task.definition.name).toBe("melian.one.end");
	expect(hook.handlers).toEqual({ afterTools: expect.any(Function) });
});

it("asks for the end beside what a result's details already hold", () => {
	const result = { output: "kept", details: { lineCut: true } };
	expect(endsConversation(result)).toEqual({ output: "kept", details: { lineCut: true, endsConversation: true } });
	expect(result).toEqual({ output: "kept", details: { lineCut: true } });
});
