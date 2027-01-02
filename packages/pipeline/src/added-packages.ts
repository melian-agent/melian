import { posix } from "node:path";
import {
	guardrailLimits,
	npmLockfilePlaces,
	openSource,
	packageNotInstalled,
	type Revision,
	type SourceReader,
	type ToolLog,
} from "@melian-agent/core";

type ToolResult = ToolLog["runs"][0]["results"][0];

// The codes tsc gives a module the source names and it cannot find: an import, an import for its side effects, and an
// augmentation.
const moduleNotFound: ReadonlySet<string> = new Set(["TS2307", "TS2882", "TS2664"]);

// File names that leave it in doubt what a change adds, or which file an error is in. npm reads a shrinkwrap in place of
// package-lock.json, in any case where the file system ignores case, and the other package managers read their own. A
// name that holds what tsc prints between a file and its error, or a line break, can pass one file's error off as
// another's.
const doubtful = /^(?:npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?)$|\(\d+,\d+\): |[\r\n]/i;

// The packages a change adds to its lockfile, which the install a review runs on can lack.
export class AddedPackages {
	readonly #base: ReadonlyMap<string, boolean>;
	readonly #head: ReadonlyMap<string, boolean>;
	readonly #source: SourceReader;
	readonly #rows = new Map<string, Promise<readonly string[]>>();

	private constructor(base: ReadonlyMap<string, boolean>, head: ReadonlyMap<string, boolean>, source: SourceReader) {
		this.#base = base;
		this.#head = head;
		this.#source = source;
	}

	// `undefined` where nothing certain says what the change adds.
	static async of(repoRoot: string, { base, head }: Revision): Promise<AddedPackages | undefined> {
		const [before, after] = await Promise.all(
			[base, head].map(async (commit) => {
				const source = await openSource(repoRoot, { kind: "revision", commit });
				const places = await npmLockfilePlaces(repoRoot, commit);
				return places === undefined || (await source.findPaths(doubtful)).length > 0
					? undefined
					: { source, places };
			}),
		);
		if (before === undefined || after === undefined) return undefined;
		return new AddedPackages(before.places, after.places, after.source);
	}

	// `log`, which tsc wrote at the head, with each module it could not find named `package-not-installed` where the change
	// adds its package and the install has none. `root` is the folder tsc ran in, and `aliases` the names its configuration
	// gives the project's own files. `absent` says that nothing is at a path, and never so of one it could not look at.
	async name(
		log: ToolLog,
		root: string,
		aliases: readonly string[],
		absent: (path: string) => Promise<boolean>,
	): Promise<ToolLog> {
		const [run] = log.runs;
		const results: ToolResult[] = [];
		for (const result of run.results)
			results.push(
				(await this.#lacks(result, root, aliases, absent)) ? { ...result, ruleId: packageNotInstalled } : result,
			);
		return { ...log, runs: [{ ...run, results }] };
	}

	async #lacks(
		result: ToolResult,
		root: string,
		aliases: readonly string[],
		absent: (path: string) => Promise<boolean>,
	): Promise<boolean> {
		if (!moduleNotFound.has(result.ruleId)) return false;
		const { artifactLocation, region } = result.locations[0]!.physicalLocation;
		const file = artifactLocation.uri.split("/").map(decodeURIComponent).join("/");
		const module = await this.#moduleAt(file, region.startLine, region.startColumn ?? 1);
		if (module === undefined || aliases.some((alias) => matches(alias, module))) return false;
		// A name, then a path that climbs out of no folder.
		const name = /^((?:@[^/]+\/)?[^@./#][^/]*)(?:\/(?!\.{0,2}(?:\/|$))[^/]+)*$/.exec(module)?.[1];
		if (name === undefined) return false;
		// A package can bring types alone, in a folder named for the package they describe.
		const names = [name, `@types/${name.replace(/^@(.*)\//, "$1__")}`];
		const places = names.flatMap((each) => reachable(file, each));
		if (!places.some((place) => this.#head.get(place)) || places.some((place) => this.#base.has(place))) return false;
		// tsc looks above the folder it runs in too.
		for (const place of names.flatMap((each) => reachable(posix.join(root, file), each)))
			if (!(await absent(place))) return false;
		return true;
	}

	// The string at the place tsc gave, in the head's own source. tsc's message quotes it too, but a message is text the
	// head can shape. One written with an escape, or in a file that cannot be read, is not read, so its error blocks.
	async #moduleAt(file: string, line: number, column: number): Promise<string | undefined> {
		const rows = this.#rows.get(file) ?? this.#read(file);
		this.#rows.set(file, rows);
		return /^(["'`])([^"'`\\$]+)\1/.exec((await rows)[line - 1]?.slice(column - 1) ?? "")?.[2];
	}

	// By tsc's own line ends, and like tsc with no column for a byte order mark. tsc decodes UTF-16, and may count bytes
	// that are not UTF-8 another way, so a file with either, which reads here with U+FFFD in it, gives no lines.
	async #read(file: string): Promise<readonly string[]> {
		const text = await this.#source.readText(file, guardrailLimits.fileBytes).catch(() => undefined);
		if (text === undefined || text.includes("\u{fffd}")) return [];
		return text.replace(/^\u{feff}/u, "").split(/\r\n|[\n\r\u{2028}\u{2029}]/u);
	}
}

// Whether a name in `paths` gives `module`, as tsc reads one: whole, or around its one star.
function matches(alias: string, module: string): boolean {
	const [before, after] = alias.split("*");
	return after === undefined ? module === alias : module.startsWith(before!) && module.endsWith(after);
}

// Where a file's import of a package can find it, as Node and tsc look: in each folder above the file.
function reachable(file: string, name: string): string[] {
	const folder = posix.dirname(file);
	return [
		posix.join(folder, "node_modules", name),
		...(folder === posix.dirname(folder) ? [] : reachable(folder, name)),
	];
}
