import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { onMain } from "./check-inventories.mjs";
import { addedEntries, internalTsdoc, listName, tsdocProblems } from "./check-tsdoc.mjs";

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
				"src/index.ts": `export { make, Shown, settings, type Shape } from "./a.ts";`,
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
export const make = () => ({
	/** Inside a function with no braces. */
	made: 1,
});
export class Unshown {
	/** A member of a class no package exports. */
	open = 1;
}`,
			}),
		).toEqual({
			"packages/a/src/a.ts": ["Shown.#hidden", "Shown.read.inner", "Shown.shut", "Unshown.open", "make.made"],
		});
	});

	it("passes a member an exported type takes from one no package exports, and still reports that type", () => {
		expect(
			found({
				"src/index.ts": `export type { Child, Heir, Joined, Either } from "./a.ts";`,
				"src/a.ts": `
/** Not exported itself. */
class Base<T> {
	/** Inherited. */
	read(value: T) { return value; }
	/** Private, so not inherited. */
	private shut = 1;
}
export class Child extends Base<string> {}
interface Parent {
	/** Inherited. */
	side: number;
}
export interface Heir extends Parent {}
type Part = {
	/** A field of a joined type. */
	part: 1;
};
export type Joined = Part & { own: 2 };
type Left = {
	/** A field one side alone has. */
	left: 1;
};
export type Either = Left | { right: 2 };`,
			}),
		).toEqual({ "packages/a/src/a.ts": ["Base", "Base.shut"] });
	});

	it("passes a static member an exported class inherits", () => {
		expect(
			found({
				"src/index.ts": `export { Child } from "./a.ts";`,
				"src/a.ts": `
class Base {
	/** Inherited by the class itself. */
	static read() {}
}
export class Child extends Base {}`,
			}),
		).toEqual({});
	});

	it("reports what is inside a function, though an exported type is made from it", () => {
		expect(
			found({
				"src/index.ts": `
export const make = () => ({
	/** In what a function returns. */
	made: 1,
});
export type Made = ReturnType<typeof make>;
function base() {
	return class {
		/** In a class a function makes. */
		field = 1;
	};
}
export class Child extends base() {}`,
			}),
		).toEqual({ "packages/a/src/index.ts": ["base.field", "make.made"] });
	});

	it("reads two modules that export each other once", () => {
		expect(
			found({
				"src/index.ts": `export * as inner from "./a.ts";`,
				"src/a.ts": `
export * as outer from "./index.ts";
/** Exported. */
export function f() {}
/** Not exported. */
function g() {}
g();`,
			}),
		).toEqual({ "packages/a/src/a.ts": ["g"] });
	});

	it("passes a namespace export, a destructured one and a default with no name", () => {
		expect(
			found({
				"src/index.ts": `
export * as inner from "./a.ts";
export { default as nameless } from "./b.ts";
/** Destructured. */
export const { a, b: [c] } = { a: 1, b: [2] };`,
				"src/a.ts": `
/** Exported in a namespace. */
export function f() {}`,
				"src/b.ts": `
/** Has no name of its own. */
export default function () {}`,
			}),
		).toEqual({});
	});

	it("reports what is in a parameter's default, and passes what is in its type", () => {
		expect(
			found({
				"src/index.ts": `
export function open(
	options: {
		/** A caller sets it. */
		limit: number;
	} = {
		/** Only the default. */
		limit: 1,
	},
) {
	return options;
}`,
			}),
		).toEqual({ "packages/a/src/index.ts": ["open.options.limit"] });
	});

	it("reads a folder whose name only ends in node_modules", () => {
		expect(
			found({
				"src/index.ts": `import "./my_node_modules/a.ts";`,
				"src/my_node_modules/a.ts": "/** Internal. */\nfunction f() {}\nf();",
			}),
		).toEqual({ "packages/a/src/my_node_modules/a.ts": ["f"] });
	});

	it("passes over what is no package: a stray file, and the folder a removed one left", () => {
		found({ "src/index.ts": "export {};" });
		const tree = trees.at(-1);
		writeFileSync(join(tree, "packages/.DS_Store"), "");
		mkdirSync(join(tree, "packages/removed/dist"), { recursive: true });
		expect(internalTsdoc(tree)).toEqual({});
	});

	it("names a member that shares its owner's name in full", () => {
		expect(found({ "src/index.ts": "export {};\nclass x {\n\t/** A field. */\n\tx = 1;\n}\nvoid x;" })).toEqual({
			"packages/a/src/index.ts": ["x.x"],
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

	it("refuses an entry main's list lacks, in its own file, and takes a list main has not got yet", () => {
		const listed = { "a.ts": ["kept", "twice", "twice"], "b.ts": ["moved"] };
		expect(addedEntries(listed, { "a.ts": ["kept", "twice", "fixed"], "c.ts": ["moved"] })).toEqual([
			`a.ts: twice is on ${listName} and not on main's, which only shrinks. Fix the breach instead.`,
			`b.ts: moved is on ${listName} and not on main's, which only shrinks. Fix the breach instead.`,
		]);
		expect(addedEntries({ "a\u001b.ts": ["b\u202e"] }, {})).toEqual([
			`a\\u001b.ts: b\\u202e is on ${listName} and not on main's, which only shrinks. Fix the breach instead.`,
		]);
		expect(addedEntries(listed, listed)).toEqual([]);
		expect(addedEntries(listed, undefined)).toEqual([]);
	});

	it("adds nothing to main's list", { tags: ["needs-git-checkout"] }, () => {
		expect(addedEntries(JSON.parse(readFileSync(join(root, listName), "utf8")), onMain(listName))).toEqual([]);
	});

	it("finds this repository's breaches to be the listed ones exactly", () => {
		expect(tsdocProblems(internalTsdoc(root), JSON.parse(readFileSync(join(root, listName), "utf8")))).toEqual([]);
	});
});
