import { diffFlags, git, gitOutput, gitOutputBytes } from "@melian-agent/core";
import type { GivenContent } from "./given.ts";

/** Bounds and floors of the match, chosen on this repository's own history; the decision gives the measurements. */
export const flaggedTextLimits = {
	/** The largest content read; a larger one counts as holding every flagged text. */
	contentBytes: 8 * 1024 * 1024,
	/** The distinct words that make lines tell one text from another, for a match of whole lines. */
	lineWords: 3,
	/** The same for a match by words. */
	words: 6,
	/** The share of its distinct words a stretch must hold to be the flagged text reworded. */
	share: 0.75,
	/** How long that stretch may be, as a multiple of the flagged text. */
	stretch: 1.5,
} as const;

// How many bytes of contents are held in memory at once.
const batchBytes = 64 * 1024 * 1024;

/** Lines a finding flags, in the content its record states for their file and side. */
export type FlaggedPlace = {
	readonly path: string;
	/** The content the lines are in, `null` where the record states none. */
	readonly oid: string | null;
	readonly startLine: number;
	readonly endLine: number;
	/** The base's own content of the file, `null` for one the change adds. */
	readonly base: string | null;
};

type Hunk = { readonly start: number; readonly count: number; readonly removed: string[] };

const wordsOf = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [];
const linesOf = (text: string): string[] => {
	const lines = text.split("\n");
	if (lines.at(-1) === "") lines.pop();
	return lines;
};
const solid = (lines: readonly string[]): string[] => lines.map((line) => line.trim()).filter((line) => line !== "");
const enclosed = (lines: readonly string[]) => `\n${solid(lines).join("\n")}\n`;
const keyOf = (place: FlaggedPlace, { path, oid }: GivenContent) =>
	JSON.stringify([place.path, place.oid, place.startLine, place.endLine, place.base, path, oid]);

/** One content's text, by the lines and the words a flagged text is looked for in. */
class ContentText {
	readonly #lines: string;
	readonly #words: readonly string[];
	readonly #vocabulary: ReadonlySet<string>;

	constructor(text: string) {
		this.#lines = enclosed(linesOf(text));
		this.#words = wordsOf(text);
		this.#vocabulary = new Set(this.#words);
	}

	// Whether it holds `cited` as whole consecutive lines, or most of the words of all of them or of any one.
	holds(cited: readonly string[]): boolean {
		const whole = cited.join("\n");
		if (new Set(wordsOf(whole)).size >= flaggedTextLimits.lineWords && this.#lines.includes(enclosed(cited)))
			return true;
		return [whole, ...cited].some((text) => this.#reworded(text));
	}

	#reworded(text: string): boolean {
		const flagged = wordsOf(text);
		const wanted = new Set(flagged);
		if (wanted.size < flaggedTextLimits.words) return false;
		const need = Math.ceil(wanted.size * flaggedTextLimits.share);
		if ([...wanted].filter((word) => this.#vocabulary.has(word)).length < need) return false;
		const width = Math.ceil(flagged.length * flaggedTextLimits.stretch);
		const seen = new Map<string, number>();
		for (const [index, word] of this.#words.entries()) {
			if (wanted.has(word)) seen.set(word, (seen.get(word) ?? 0) + 1);
			const left = this.#words[index - width];
			const count = left === undefined ? undefined : seen.get(left);
			if (count === 1) seen.delete(left!);
			else if (count !== undefined) seen.set(left!, count - 1);
			if (seen.size >= need) return true;
		}
		return false;
	}
}

/**
 * Whether a content a lens run was given holds the text a finding flags. It does when it is the flagged content; when it
 * holds the flagged lines, or most of their words, at any path; when it is another version of the flagged file, unless
 * git shows the change from it added every flagged line; and when either cannot be read.
 */
export class FlaggedText {
	// Every pair asked of git and whether the content holds the text; `undefined` for a reader that asked nothing.
	readonly #answers: ReadonlyMap<string, boolean> | undefined;

	private constructor(answers: ReadonlyMap<string, boolean> | undefined) {
		this.#answers = answers;
	}

	/** Knows a flagged text by its content alone, for a reader with no clone. */
	static byContent(): FlaggedText {
		return new FlaggedText(undefined);
	}

	/** Compares each content with each place in the clone at `repoRoot`; `sameFile` says whether two paths are one file. */
	static async read(
		repoRoot: string,
		places: readonly FlaggedPlace[],
		contents: readonly GivenContent[],
		sameFile: (path: string, other: string) => boolean,
	): Promise<FlaggedText> {
		const answers = new Map<string, boolean>();
		if (places.length === 0 || contents.length === 0) return new FlaggedText(answers);
		const flagged = await textsOf(
			repoRoot,
			places.flatMap(({ oid, base }) => [oid, base].filter((each) => each !== null)),
		);
		const hunks = new Map<string, Promise<readonly Hunk[]>>();
		const paths = Map.groupBy(contents, ({ oid }) => oid);
		for (const batch of await batchesOf(repoRoot, [...paths.keys()])) {
			for (const [oid, text] of await batch()) {
				const held = text === undefined ? undefined : new ContentText(text);
				for (const place of places) {
					const source = place.oid === null ? undefined : flagged.get(place.oid);
					const cited = source === undefined ? [] : linesOf(source).slice(place.startLine - 1, place.endLine);
					// Lines past the end of their file name no text to look for.
					const unknown = held === undefined || cited.length < place.endLine - place.startLine + 1;
					const anywhere = unknown || held.holds(cited);
					for (const content of new Map(paths.get(oid)!.map((each) => [each.path, each])).values()) {
						const answer =
							anywhere ||
							(sameFile(place.path, content.path) &&
								!added(
									place,
									cited,
									await memoised(hunks, `${oid} ${place.oid}`, () => hunksOf(repoRoot, oid, place.oid!)),
									place.base === null ? undefined : flagged.get(place.base),
								));
						answers.set(keyOf(place, content), answer);
					}
				}
			}
		}
		return new FlaggedText(answers);
	}

	/** Whether `content` holds the lines at `place`. A pair {@link FlaggedText.read} was not asked about counts as held. */
	holds(place: FlaggedPlace, content: GivenContent): boolean {
		if (place.oid === content.oid) return true;
		return this.#answers === undefined ? false : (this.#answers.get(keyOf(place, content)) ?? true);
	}
}

// Whether every flagged line is one the change from the other version adds, in place of nothing, or of lines the base
// already held, which are no earlier wording of the author's.
function added(
	place: FlaggedPlace,
	cited: readonly string[],
	hunks: readonly Hunk[],
	base: string | undefined,
): boolean {
	const original = new Set(base === undefined ? [] : solid(linesOf(base)));
	return cited.every((text, index) => {
		if (text.trim() === "") return true;
		const line = place.startLine + index;
		const hunk = hunks.find(({ start, count }) => line >= start && line < start + count);
		return hunk?.removed.every((old) => old === "" || original.has(old)) ?? false;
	});
}

function memoised<T>(memo: Map<string, Promise<T>>, key: string, make: () => Promise<T>): Promise<T> {
	const made = memo.get(key) ?? make();
	memo.set(key, made);
	return made;
}

// Each hunk from one content to another. `--text`, so no attribute or byte hides one, and an end of line that changed
// alone is no change, or a CRLF file would read as rewritten.
async function hunksOf(repoRoot: string, from: string, to: string): Promise<readonly Hunk[]> {
	const args = ["diff", ...diffFlags, "--text", "--ignore-space-at-eol", "--unified=0", from, to];
	const hunks: Hunk[] = [];
	for (const line of (await gitOutput(repoRoot, args)).split("\n")) {
		const header = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
		if (header !== null) hunks.push({ start: Number(header[1]), count: Number(header[2] ?? 1), removed: [] });
		else if (line.startsWith("-")) hunks.at(-1)?.removed.push(line.slice(1).trim());
	}
	return hunks;
}

type Texts = ReadonlyMap<string, string | undefined>;

async function textsOf(repoRoot: string, oids: readonly string[]): Promise<Texts> {
	const batches = await batchesOf(repoRoot, [...new Set(oids)]);
	const texts = await Promise.all(batches.map((batch) => batch()));
	return new Map(texts.flatMap((each) => [...each]));
}

// Reads of each object's text, in batches that hold a bounded number of bytes. Sizes come first, so an object past the
// limit is never read; one that is missing, past the limit, no blob or binary has no text.
async function batchesOf(repoRoot: string, oids: readonly string[]): Promise<(() => Promise<Texts>)[]> {
	const sizes = await git(repoRoot, ["cat-file", "--batch-check"], { input: `${oids.join("\n")}\n` });
	const rows = linesOf(sizes.stdout).map((line) => line.split(" "));
	const unread = new Map<string, undefined>();
	const batches: string[][] = [];
	let bytes = Number.POSITIVE_INFINITY;
	for (const [index, oid] of oids.entries()) {
		const [, type, size] = rows[index] ?? [];
		if (type !== "blob" || Number(size) > flaggedTextLimits.contentBytes) {
			unread.set(oid, undefined);
			continue;
		}
		if (bytes + Number(size) > batchBytes) {
			batches.push([]);
			bytes = 0;
		}
		batches.at(-1)!.push(oid);
		bytes += Number(size);
	}
	return [async () => unread, ...batches.map((batch) => () => blobsOf(repoRoot, batch))];
}

async function blobsOf(repoRoot: string, oids: readonly string[]): Promise<Texts> {
	const output = await gitOutputBytes(repoRoot, ["cat-file", "--batch"], { input: `${oids.join("\n")}\n` });
	const texts = new Map<string, string | undefined>();
	let at = 0;
	for (const oid of oids) {
		const end = output.indexOf("\n", at);
		const size = Number(output.toString("latin1", at, end).split(" ")[2]);
		const bytes = output.subarray(end + 1, end + 1 + size);
		at = end + 1 + size + 1;
		texts.set(oid, bytes.includes(0) ? undefined : bytes.toString("utf8"));
	}
	return texts;
}
