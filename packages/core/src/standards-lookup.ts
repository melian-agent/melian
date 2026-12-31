/** What one call of a lens tool shows at most. */
export const shownLimits = Object.freeze({ bytes: 48 * 1024, lines: 2000 });

/** The most a call of `read_standards` may weigh as JSON. */
export const lookupArgumentBytes = 8192;

/** The first of `rows` that fit {@link shownLimits}, how many they are, and whether the first alone had to be cut. */
export function fitting(rows: readonly string[]): { body: string; count: number; cut: boolean; lineCut: boolean } {
	const shown: string[] = [];
	let size = 0;
	for (const row of rows) {
		const bytes = Buffer.byteLength(row) + (shown.length === 0 ? 0 : 1);
		if (shown.length === shownLimits.lines || size + bytes > shownLimits.bytes) {
			const lineCut = shown.length === 0;
			if (lineCut)
				shown.push(
					`${new TextDecoder().decode(Buffer.from(row).subarray(0, shownLimits.bytes - 64), { stream: true })} [line cut]`,
				);
			return { body: shown.join("\n"), count: shown.length, cut: true, lineCut };
		}
		shown.push(row);
		size += bytes;
	}
	return { body: shown.join("\n"), count: shown.length, cut: false, lineCut: false };
}

type Lookup = { readonly name: string; readonly startLine?: number; readonly maxLines?: number };

/** The standard of `listed` that a `read_standards` call serves: the first of that name, and none past the call's bound. */
export function listedAs<T extends { readonly name: string }>(listed: readonly T[], call: Lookup): T | undefined {
	if (Buffer.byteLength(JSON.stringify(call)) > lookupArgumentBytes) return undefined;
	return listed.find(({ name }) => name === call.name);
}

/** Each line of `content` as `read_standards` shows it, after its number and a tab. */
export function numbered(content: string): string[] {
	const lines = content.split("\n");
	if (lines.at(-1) === "") lines.pop();
	const width = String(lines.length).length;
	return lines.map((line, index) => `${String(index + 1).padStart(width)}\t${line}`);
}

/** What a `read_standards` call shows of `content`, and the line to read on from when more follows. */
export function pageOf(
	content: string,
	{ startLine = 1, maxLines = shownLimits.lines }: Lookup,
): { body: string; next?: number } {
	const rows = numbered(content);
	const { body, count } = fitting(rows.slice(startLine - 1, startLine - 1 + maxLines));
	const next = startLine + count;
	return { body, ...(next <= rows.length ? { next } : {}) };
}
