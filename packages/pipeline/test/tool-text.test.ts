import { expect, it } from "vitest";
import { backgroundContext, defineTool, type ToolExecutionApi, Type } from "../src/harness.ts";

// A replay after a crash hands a tool the arguments its call stored, past `prepareArguments`, as this does.
it("gives a tool's code half of a character as the replacement character, at any depth, and all else as it came", async () => {
	const given: unknown[] = [];
	const api = {} as ToolExecutionApi;
	const tool = defineTool({
		name: "t",
		description: "d",
		parameters: Type.Object({ text: Type.String(), rows: Type.Array(Type.Unknown()) }),
		execute: async (...args) => {
			given.push(...args);
			return { content: [] };
		},
	});
	const args = { text: "a\ud800", rows: [{ deep: "\udc00b" }, "\u{1F600}", 1, true, null] };

	await tool.execute(args, api, backgroundContext);

	expect(given).toEqual([
		{ text: "a\ufffd", rows: [{ deep: "\ufffdb" }, "\u{1F600}", 1, true, null] },
		api,
		backgroundContext,
	]);
	expect(args.text).toBe("a\ud800");
	expect(tool).toMatchObject({ name: "t", description: "d" });
});
