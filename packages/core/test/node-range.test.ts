import { readFileSync } from "node:fs";
import { nodeSupported, supportedNode } from "@melian-agent/core";
import { describe, expect, it } from "vitest";

describe("nodeSupported", () => {
	it("is the root package's engines range", () => {
		const root = JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8"));
		expect(supportedNode).toBe(root.engines.node);
	});

	it.each([
		["22.22.1", false],
		["22.22.2", true],
		["23.11.0", false],
		["24.14.9", false],
		["24.15.0", true],
		["25.9.0", false],
		["26.0.0", true],
	])("answers %s with %s", (version, supported) => {
		expect(nodeSupported(version)).toBe(supported);
	});
});
