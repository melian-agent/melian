import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	isExportDeclaration,
	isFunctionBody,
	isPrivateIdentifier,
	isVariableStatement,
	SyntaxKind,
} from "typescript/unstable/ast";
import { API, SymbolFlags } from "typescript/unstable/sync";
import { visibleText } from "../packages/core/src/render.ts";

// The breaches from before this check, by file. A fix takes its names off; nothing adds one.
export const listName = ".tsdoc-internals.json";

const fold = (names) =>
	Object.fromEntries([...names].filter(([, found]) => found.length > 0).sort(([a], [b]) => (a < b ? -1 : 1)));

/** Each TSDoc comment on code no package exports, as the declaration's name under its file. */
export function internalTsdoc(root) {
	const api = new API({ cwd: root });
	const snapshot = api.updateSnapshot({ openProjects: [join(root, "tsconfig.json")] });
	try {
		const { checker, program } = snapshot.getProjects()[0];
		const exported = exportedSymbols(root, program, checker);
		const found = new Map();
		for (const name of program.getSourceFileNames()) {
			const path = name.startsWith(`${root}/`) ? name.slice(root.length + 1) : "";
			if (!path.startsWith("packages/") || path.includes("node_modules/")) continue;
			const names = [];
			const visit = (node) => {
				if (node.jsDoc !== undefined && !isExported(node, checker, exported)) names.push(nameOf(node));
				node.forEachChild(visit);
			};
			visit(program.getSourceFile(name));
			found.set(path, names.sort());
		}
		return fold(found);
	} finally {
		snapshot.dispose();
		api.close();
	}
}

// The symbols each package's entry points export, by the source its `exports` name.
function exportedSymbols(root, program, checker) {
	const symbols = new Set();
	const read = new Set();
	const add = (module) => {
		if (module === undefined || read.has(module.id)) return;
		read.add(module.id);
		for (const symbol of module.getExports().values()) {
			const stars = symbol.declarations
				.map((handle) => handle.resolve())
				.filter((node) => node !== undefined && isExportDeclaration(node) && node.exportClause === undefined);
			for (const star of stars) add(checker.getSymbolAtLocation(star.moduleSpecifier));
			if (stars.length === 0)
				symbols.add((symbol.flags & SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol).id);
		}
	};
	for (const name of readdirSync(join(root, "packages"))) {
		const { exports } = JSON.parse(readFileSync(join(root, "packages", name, "package.json"), "utf8"));
		for (const [entry, target] of Object.entries(exports ?? {})) {
			if (entry === "./package.json") continue;
			const source = program.getSourceFile(join(root, "packages", name, target["@melian-agent/source"]));
			if (source === undefined) throw new Error(`packages/${name} exports ${entry}, which tsconfig.json leaves out`);
			add(checker.getSymbolAtLocation(source));
		}
	}
	return symbols;
}

// Whether a declaration, or the one it is a part of, is exported. Nothing private is, nor anything inside a function.
function isExported(node, checker, exported) {
	for (let each = node; each !== undefined && each.kind !== SyntaxKind.SourceFile; each = each.parent) {
		if (isFunctionBody(each)) return false;
		if (each.modifiers?.some(({ kind }) => kind === SyntaxKind.PrivateKeyword)) return false;
		if (each.name !== undefined && isPrivateIdentifier(each.name)) return false;
		const declared = isVariableStatement(each) ? each.declarationList.declarations : [each];
		for (const { name } of declared) {
			const symbol = name === undefined ? undefined : checker.getSymbolAtLocation(name);
			if (symbol !== undefined && exported.has(symbol.id)) return true;
		}
	}
	return false;
}

function nameOf(node) {
	const names = [];
	for (let each = node; each !== undefined && each.kind !== SyntaxKind.SourceFile; each = each.parent) {
		const name = isVariableStatement(each) ? each.declarationList.declarations[0].name : each.name;
		if (name !== undefined) names.unshift(name.getText());
	}
	return names.length === 0 ? "(no name)" : [...new Set(names)].join(".");
}

/** What the found breaches and the list disagree on, one sentence each. */
export function tsdocProblems(found, listed) {
	const problems = [];
	for (const path of [...new Set([...Object.keys(found), ...Object.keys(listed)])].sort()) {
		const left = [...(listed[path] ?? [])];
		for (const name of found[path] ?? []) {
			const at = left.indexOf(name);
			if (at === -1)
				problems.push(
					`${visibleText(path)}: ${visibleText(name)} has a TSDoc comment, and no package exports it. Delete the comment, or make it a // comment if it says what the code cannot.`,
				);
			else left.splice(at, 1);
		}
		for (const name of left)
			problems.push(
				`${visibleText(path)}: ${visibleText(name)} breaks the rule no longer. Take it off ${listName}.`,
			);
	}
	return problems;
}
