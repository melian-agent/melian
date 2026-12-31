import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	isBindingElement,
	isExportDeclaration,
	isParameterDeclaration,
	isPrivateIdentifier,
	isVariableDeclaration,
	isVariableStatement,
	SyntaxKind,
} from "typescript/unstable/ast";
import { API, SymbolFlags } from "typescript/unstable/sync";
import { visibleText } from "../packages/core/src/render.ts";

// The breaches from before this check, by file. A fix takes its names off; nothing adds one.
export const listName = ".tsdoc-internals.json";

const fold = (names) =>
	Object.fromEntries([...names].filter(([, found]) => found.length > 0).sort(([a], [b]) => (a < b ? -1 : 1)));

// Each TSDoc comment on code no package exports, as the declaration's name under its file.
export function internalTsdoc(root) {
	const api = new API({ cwd: root });
	const snapshot = api.updateSnapshot({ openProjects: [join(root, "tsconfig.json")] });
	try {
		const { checker, program } = snapshot.getProjects()[0];
		const exported = exportedDeclarations(root, program, checker);
		const found = new Map();
		for (const name of program.getSourceFileNames()) {
			const path = name.startsWith(`${root}/`) ? name.slice(root.length + 1) : "";
			if (!path.startsWith("packages/") || path.split("/").includes("node_modules")) continue;
			const names = [];
			const visit = (node) => {
				if (node.jsDoc !== undefined && !isExported(node, exported)) names.push(nameOf(node));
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

// The declarations each package's entry points export, by the source its `exports` name, and those of every member an
// exported type has, which it may take from a type no package exports.
function exportedDeclarations(root, program, checker) {
	const declarations = new Set();
	const read = new Set();
	const once = (kind, { id }) => !read.has(`${kind} ${id}`) && read.add(`${kind} ${id}`);
	const declare = (symbol) => {
		for (const handle of symbol.declarations)
			if (!handle.path.includes("/node_modules/")) declarations.add(handle.resolve());
	};
	const addType = (type) => {
		if (type === undefined || !once("type", type)) return;
		for (const part of type.isUnionType() ? type.getTypes() : []) addType(part);
		for (const member of checker.getPropertiesOfType(type)) declare(member);
	};
	const addModule = (module) => {
		if (module === undefined || !once("module", module)) return;
		for (const symbol of module.getExports().values()) {
			const stars = symbol.declarations
				.map((handle) => handle.resolve())
				.filter((node) => node !== undefined && isExportDeclaration(node) && node.exportClause === undefined);
			for (const star of stars) addModule(checker.getSymbolAtLocation(star.moduleSpecifier));
			if (stars.length > 0) continue;
			const target = symbol.flags & SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
			if (target.flags & SymbolFlags.ValueModule) addModule(target);
			declare(target);
			if (target.flags & SymbolFlags.Type) addType(checker.getDeclaredTypeOfSymbol(target));
			if (target.flags & SymbolFlags.Class) addType(checker.getTypeOfSymbol(target));
		}
	};
	for (const name of readdirSync(join(root, "packages"))) {
		// Finder leaves a file here, and a removed package its ignored folders.
		const manifest = join(root, "packages", name, "package.json");
		if (!existsSync(manifest)) continue;
		const { exports } = JSON.parse(readFileSync(manifest, "utf8"));
		for (const [entry, target] of Object.entries(exports ?? {})) {
			if (entry === "./package.json") continue;
			const source = program.getSourceFile(join(root, "packages", name, target["@melian-agent/source"]));
			if (source === undefined) throw new Error(`packages/${name} exports ${entry}, which tsconfig.json leaves out`);
			addModule(checker.getSymbolAtLocation(source));
		}
	}
	return declarations;
}

// Whether a declaration, or the one it is a part of, is exported. Nothing private is, nor anything inside a function.
function isExported(node, exported) {
	let shown = false;
	for (let each = node; each.kind !== SyntaxKind.SourceFile; each = each.parent) {
		if (each.parent.body === each) return false;
		if (isParameterDeclaration(each.parent) && each.parent.initializer === each) return false;
		if (each.modifiers?.some(({ kind }) => kind === SyntaxKind.PrivateKeyword)) return false;
		if (each.name !== undefined && isPrivateIdentifier(each.name)) return false;
		shown ||= declaredBy(each).some((declaration) => exported.has(declaration));
	}
	return shown;
}

// A comment on `const { a, b } = c` sits on the statement, and the compiler declares `a` and `b` inside it.
function declaredBy(node) {
	if (isVariableStatement(node)) return node.declarationList.declarations.flatMap(declaredBy);
	const names = isVariableDeclaration(node) || isBindingElement(node) ? node.name?.elements : undefined;
	return names === undefined ? [node] : names.flatMap(declaredBy);
}

function nameOf(node) {
	const names = isVariableStatement(node) ? [node.declarationList.declarations[0].name.getText()] : [];
	for (let each = node; each.kind !== SyntaxKind.SourceFile; each = each.parent)
		if (each.name !== undefined) names.unshift(each.name.getText());
	return names.length === 0 ? "(no name)" : names.join(".");
}

// The entries a list holds and main's does not, one sentence each. A list main has not got yet is the first one.
export function addedEntries(listed, mains) {
	if (mains === undefined) return [];
	return Object.entries(listed).flatMap(([path, names]) => {
		const left = [...(mains[path] ?? [])];
		return names
			.filter((name) => {
				const at = left.indexOf(name);
				if (at !== -1) left.splice(at, 1);
				return at === -1;
			})
			.map(
				(name) =>
					`${visibleText(path)}: ${visibleText(name)} is on ${listName} and not on main's, which only shrinks. Fix the breach instead.`,
			);
	});
}

// What the found breaches and the list disagree on, one sentence each.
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
