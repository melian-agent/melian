import { globSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { nodeSupported, supportedNode } from "@melian-agent/core";
import { describe, expect, it } from "vitest";

describe("nodeSupported", () => {
	// npm reads a package's own manifest when someone installs it, and the lockfile's copy when we do.
	it("is the engines range of every package here, and of its entry in the lockfile", () => {
		const root = new URL("../../../", import.meta.url);
		const read = (path: string) => JSON.parse(readFileSync(new URL(path, root), "utf8"));
		const manifests = globSync("packages/*/package.json", { cwd: fileURLToPath(root) });
		const packages = ["", ...manifests.map((path) => dirname(path))];
		const ranges = packages.map((path) => [
			path,
			read(`${path || "."}/package.json`).engines.node,
			read("package-lock.json").packages[path].engines.node,
		]);
		expect(ranges).toHaveLength(9);
		expect(ranges).toEqual(packages.map((path) => [path, supportedNode, supportedNode]));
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
