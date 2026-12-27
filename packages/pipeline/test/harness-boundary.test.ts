import { readdirSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const permitted = ["packages/pipeline/src/harness.ts", "packages/pipeline/src/testing.ts"];
// Every way a module names another: `from "x"`, a side-effect `import "x"`, `import("x")` with any quote, and require.
const piImport =
	/(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["'`]@earendil-works\/(?:pi-durable|pi-ai|chord)(?:\/[^"'`]*)?["'`]/;

// Repository-relative posix paths, so the filters and the permitted paths match on Windows too. A golden's trees are
// another repository's code, which may have a wrapper of its own.
function sources(): string[] {
	return readdirSync(join(root, "packages"), { recursive: true, encoding: "utf8" })
		.map((path) => `packages/${path.split(sep).join("/")}`)
		.filter((path) => /\.[cm]?[jt]sx?$/.test(path))
		.filter((path) => !/(^|\/)(node_modules|dist)\//.test(path))
		.filter((path) => !path.startsWith("packages/evals/goldens/"));
}

// Its name anywhere, a comment included, or a re-export of the whole entry that holds it.
const reachesFake = /createFakeModels|\bexport\s*\*[^;]*\/testing(?:\.ts)?["'`]/;

describe("the assumed install", () => {
	// A review that assumed it would reuse a stored run after a package it cannot see has changed.
	it("is assumed by the testing entry alone", () => {
		const own = ["src/code-version.ts", "test/code-version.test.ts", "test/harness-boundary.test.ts"].map(
			(path) => `packages/pipeline/${path}`,
		);
		const named = sources().filter(
			(path) => !own.includes(path) && readFileSync(join(root, path), "utf8").includes("assumeIdentifiedInstall"),
		);
		expect(named).toEqual(["packages/pipeline/src/testing.ts"]);
	});

	// The command's scripted mode and the evals make their fakes with createScriptedModels, which assumes nothing: a
	// scripted run is stored, and an eval can ask a real model beside its fake.
	it("is reached from no code Melian ships, since only tests call createFakeModels", () => {
		const callers = sources().filter(
			(path) =>
				/^packages\/[^/]+\/(?:src|bin)\//.test(path) &&
				path !== "packages/pipeline/src/testing.ts" &&
				reachesFake.test(readFileSync(join(root, path), "utf8")),
		);
		expect(callers).toEqual([]);
	});

	it.each([
		`import { createFakeModels as f } from "@melian-agent/pipeline/testing";`,
		`export { createFakeModels } from "@melian-agent/pipeline/testing";`,
		`export * from "@melian-agent/pipeline/testing";`,
		`export * as testing from "./testing.ts";`,
		`testing["createFakeModels"]();`,
		`const { createFakeModels: f } = await import("@melian-agent/pipeline/testing");`,
	])("counts %s as reaching it", (line) => {
		expect(reachesFake.test(line)).toBe(true);
	});

	it("does not count the function that assumes nothing", () => {
		expect(reachesFake.test(`import { createScriptedModels } from "@melian-agent/pipeline/testing";`)).toBe(false);
	});
});

describe("harness boundary", () => {
	it("only the wrapper and its testing entry import Pi Durable, pi-ai, or Chord", () => {
		const importers = sources().filter((path) => {
			const text = readFileSync(join(root, path), "utf8");
			return piImport.test(
				path.startsWith("packages/core/src/")
					? text.replace(/import type\s*\{[^}]*\}\s*from\s*["']@earendil-works\/pi-ai["'];/g, "")
					: text,
			);
		});
		expect(importers.sort()).toEqual(permitted);
	});
});
