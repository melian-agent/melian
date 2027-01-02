import { readFileSync } from "node:fs";
import { nodeSupported, supportedNode } from "@melian-agent/core";
import { describe, expect, it } from "vitest";

describe("nodeSupported", () => {
	it("is the root package's engines range", () => {
		const root = JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8"));
		expect(supportedNode).toBe(root.engines.node);
	});

	it.each([
		["22.23.5", false],
		["24.24.0", false],
		["26.12.1", false],
		["26.13.0", true],
		["28.0.0", true],
	])("answers %s with %s", (version, supported) => {
		expect(nodeSupported(version)).toBe(supported);
	});
});
