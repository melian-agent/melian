import { posix } from "node:path";
import {
	guardrailLimits,
	npmLockfilePlaces,
	openSource,
	packageNotInstalled,
	type Revision,
	SourceError,
	type SourceReader,
	type ToolLog,
} from "@melian-agent/core";

type ToolResult = ToolLog["runs"][0]["results"][0];

// The codes tsc gives a module it cannot find: an import, an import for its side effects, and an augmentation.
const moduleNotFound: ReadonlySet<string> = new Set(["TS2307", "TS2882", "TS2664"]);

// The packages a change adds to its lockfile, which the install a review runs on can lack.
export class AddedPackages {
	readonly #base: ReadonlySet<string>;
	readonly #head: ReadonlySet<string>;
	readonly #source: SourceReader;

	private constructor(base: ReadonlySet<string>, head: ReadonlySet<string>, source: SourceReader) {
		this.#base = base;
		this.#head = head;
		this.#source = source;
	}

	// `undefined` where a lockfile of the change cannot be read, since nothing then says what it adds.
	static async of(repoRoot: string, { base, head }: Revision): Promise<AddedPackages | undefined> {
		const [before, after] = await Promise.all([npmLockfilePlaces(repoRoot, base), npmLockfilePlaces(repoRoot, head)]);
		if (before === undefined || after === undefined) return undefined;
		return new AddedPackages(before, after, await openSource(repoRoot, { kind: "revision", commit: head }));
	}

	// `log`, which tsc wrote at the head, with each module it could not find named `package-not-installed` where the change
	// adds its package and `installed` says the install has none.
	async name(log: ToolLog, installed: (place: string) => Promise<boolean>): Promise<ToolLog> {
		const [run] = log.runs;
		const results: ToolResult[] = [];
		for (const result of run.results)
			results.push((await this.#lacks(result, installed)) ? { ...result, ruleId: packageNotInstalled } : result);
		return { ...log, runs: [{ ...run, results }] };
	}

	async #lacks(result: ToolResult, installed: (place: string) => Promise<boolean>): Promise<boolean> {
		if (!moduleNotFound.has(result.ruleId)) return false;
		const { artifactLocation, region } = result.locations[0]!.physicalLocation;
		const file = artifactLocation.uri.split("/").map(decodeURIComponent).join("/");
		const name = await this.#packageAt(file, region.startLine, region.startColumn ?? 1);
		if (name === undefined) return false;
		const places = reachable(file, name);
		if (!places.some((place) => this.#head.has(place)) || places.some((place) => this.#base.has(place))) return false;
		for (const place of places) if (await installed(place)) return false;
		return true;
	}

	// The package named by the string at the place tsc gave, in the head's own source. tsc's message quotes it too, but a
	// message is text the head can shape. One written with an escape is not read.
	async #packageAt(file: string, line: number, column: number): Promise<string | undefined> {
		const text = await this.#source.readText(file, guardrailLimits.fileBytes).catch((error: unknown) => {
			if (error instanceof SourceError) return undefined;
			throw error;
		});
		// tsc's own line ends, and like tsc no column for a byte order mark.
		const row = text?.replace(/^\u{feff}/u, "").split(/\r\n|[\n\r\u{2028}\u{2029}]/u)[line - 1];
		const literal = /^(["'`])([^"'`\\$]+)\1/.exec(row?.slice(column - 1) ?? "")?.[2];
		return literal === undefined ? undefined : /^(?:@[^/]+\/)?[^@./#][^/]*/.exec(literal)?.[0];
	}
}

// Where a file's import of a package can find it, as Node and tsc look: in each folder above the file.
function reachable(file: string, name: string): string[] {
	const places: string[] = [];
	for (let folder = posix.dirname(file); ; folder = posix.dirname(folder)) {
		places.push(posix.join(folder, "node_modules", name));
		if (folder === ".") return places;
	}
}
