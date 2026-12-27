import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { internalTsdoc, listName, tsdocProblems } from "./check-tsdoc.mjs";

const root = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "");
const trees = [];
afterEach(() => {
	for (const tree of trees.splice(0)) rmSync(tree, { recursive: true, force: true });
});

// The breaches in a repository of one package, whose entry point is `src/index.ts`, and `src/testing.ts` when given.
function found(files) {
	const tree = realpathSync(mkdtempSync(join(tmpdir(), "melian-tsdoc-")));
	trees.push(tree);
	const entries = Object.fromEntries(
		["index", "testing"]
			.filter((name) => `src/${name}.ts` in files)
			.map((name) => [name === "index" ? "." : `./${name}`, { "@melian-agent/source": `./src/${name}.ts` }]),
	);
	const write = (path, text) => {
		mkdirSync(dirname(join(tree, path)), { recursive: true });
		writeFileSync(join(tree, path), text);
	};
	write(
		"tsconfig.json",
		JSON.stringify({
			compilerOptions: { module: "nodenext", target: "esnext", allowImportingTsExtensions: true, noEmit: true },
			include: ["packages/*/src/**/*", "packages/*/test/**/*"],
		}),
	);
	write(
		"packages/a/package.json",
		JSON.stringify({ type: "module", exports: { ...entries, "./package.json": "./package.json" } }),
	);
	for (const [path, text] of Object.entries(files)) write(`packages/a/${path}`, text);
	return internalTsdoc(tree);
}

describe("check-tsdoc", { timeout: 60_000 }, () => {
	it("passes TSDoc on what the package exports, however it is exported", () => {
		expect(
			found({
				"src/index.ts": `
/** Declared here. */
export function own() {}
export { renamed as other } from "./a.ts";
export * from "./b.ts";`,
				"src/testing.ts": `export { helper } from "./a.ts";`,
				"src/a.ts": `
/** Exported under another name. */
export const renamed = 1;
/** Exported from the second entry point alone. */
export function helper() {}`,
				"src/b.ts": `
/** Exported by a star. */
export type Starred = 1;`,
			}),
		).toEqual({});
	});

	it("reports a declaration no package exports, though its own file does", () => {
		expect(
			found({
				"src/index.ts": `export { used } from "./a.ts";`,
				"src/a.ts": `
/** The API. */
export function used() {}
/** Exported from its file alone. */
export function left() {}
/** Exported from nowhere. */
const local = 1;
// A plain comment.
export const plain = local;
/* Not TSDoc either. */
export const block = local;`,
				"test/a.test.ts": `
/** A test's helper. */
export const helper = 1;`,
			}),
		).toEqual({ "packages/a/src/a.ts": ["left", "local"], "packages/a/test/a.test.ts": ["helper"] });
	});

	it("reads a member as its owner is, unless the member is private", () => {
		expect(
			found({
				"src/index.ts": `export { Shown, settings, type Shape } from "./a.ts";`,
				"src/a.ts": `
export class Shown {
	/** Public. */
	open = 1;
	/** Protected, so a subclass outside the package sees it. */
	protected near = 1;
	/** Private by keyword. */
	private shut = 1;
	/** Private by name. */
	#hidden = 1;
	/** A method. */
	read() {
		/** Inside a function. */
		const inner = this.shut + this.#hidden;
		return inner;
	}
}
export interface Shape {
	/** A field. */
	readonly side: number;
}
export const settings = {
	/** A setting. */
	limit: 1,
};
export class Unshown {
	/** A member of a class no package exports. */
	open = 1;
}`,
			}),
		).toEqual({
			"packages/a/src/a.ts": ["Shown.#hidden", "Shown.read.inner", "Shown.shut", "Unshown.open"],
		});
	});

	it("reports TSDoc that documents no declaration", () => {
		expect(found({ "src/index.ts": `/** About the file. */\nimport "./a.ts";`, "src/a.ts": "export {};" })).toEqual({
			"packages/a/src/index.ts": ["(no name)"],
		});
	});

	it("refuses an entry point the compiler was not given", () => {
		expect(() => found({ "src/index.ts": "export {};", "src/testing.ts": "export {};" })).not.toThrow();
		const tree = trees.at(-1);
		rmSync(join(tree, "packages/a/src/testing.ts"));
		expect(() => internalTsdoc(tree)).toThrow("packages/a exports ./testing, which tsconfig.json leaves out");
	});

	it("names each breach the list lacks, and each entry that is no breach now", () => {
		const problems = tsdocProblems(
			{ "a.ts": ["kept", "twice", "twice"], "b.ts": ["added"] },
			{ "a.ts": ["kept", "twice"], "c.ts": ["gone"] },
		);
		expect(problems).toEqual([
			"a.ts: twice has a TSDoc comment, and no package exports it. Delete the comment, or make it a // comment if it says what the code cannot.",
			"b.ts: added has a TSDoc comment, and no package exports it. Delete the comment, or make it a // comment if it says what the code cannot.",
			`c.ts: gone breaks the rule no longer. Take it off ${listName}.`,
		]);
	});

	it("finds this repository's breaches to be the listed ones exactly", () => {
		expect(tsdocProblems(internalTsdoc(root), JSON.parse(readFileSync(join(root, listName), "utf8")))).toEqual([]);
	});
});
