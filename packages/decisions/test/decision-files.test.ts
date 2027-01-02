import { fileURLToPath } from "node:url";
import { openSource, visibleText } from "@melian-agent/core";
import { DecisionFile, DecisionFiles, decisionIndexWarning } from "@melian-agent/decisions";
import { describe, expect, it, vi } from "vitest";
import { gitIn, removeDirectory, temporaryDirectory, writeFiles } from "../../core/test/fixtures/repo.ts";

const a = "docs/decisions/2026-10-01-a.md";
const b = "docs/decisions/2026-10-02-b.md";
const c = "docs/decisions/2026-10-03-c.md";
const parse = (path: string, text: string) => DecisionFile.parse(path, text);

it("keeps whole retirement out of amendment targets", () => {
	const decision = DecisionFile.parse(c, `Supersedes: ${a}\n\nAmends: ${b}, routing.`);
	expect(decision.amends).toEqual([b]);
	expect(decision.supersedes).toEqual([a]);
});

async function expectRepositoryIndex(repo: string): Promise<void> {
	const commit = gitIn(repo, "rev-parse", "HEAD");

	const source = await openSource(repo, { kind: "revision", commit });
	const paths = await source.findPaths(/^docs\/decisions\/.*\.md$/s);
	const files = await Promise.all(paths.map(async (path) => parse(path, (await source.readText(path, 256 * 1024))!)));
	const inactive = new Set(files.flatMap((file) => [...file.supersedes]));
	const active = files.filter((file) => !inactive.has(file.path));
	expect(active.length).toBeGreaterThan(100);
	const rendered = (await DecisionFiles.load(repo, commit)).render();
	for (const file of active) {
		const ending = visibleText(`] ${file.path} — ${file.title}`);
		const row = rendered.split("\n").find((line) => line.endsWith(ending));
		expect(row).toMatch(/^\[ACTIVE(?:; amended by .+)?\] /);
	}
	// The index may grow past 64 KiB; past it, the review warns rather than refusing.
	const index = await DecisionFiles.load(repo, commit);
	expect(index.warning() === undefined).toBe(Buffer.byteLength(rendered) <= decisionIndexWarning.bytes);
}

const declarationCases: [
	name: string,
	positive: string,
	targets: string[],
	negative: string,
	negativeTargets: string[],
	from?: string,
][] = [
	[
		"code example 0",
		"Supersedes: [A](2026-10-01-a.md)",
		["docs/decisions/2026-10-01-a.md"],
		"```md\nSupersedes: [A](2026-10-01-a.md)\n```",
		[],
	],
	[
		"code example 1",
		"Supersedes: [A](2026-10-01-a.md)",
		["docs/decisions/2026-10-01-a.md"],
		"~~~md\nSupersedes: 2026-10-01-a.md\n~~~",
		[],
	],
	[
		"code example 2",
		"Supersedes: [A](2026-10-01-a.md)",
		["docs/decisions/2026-10-01-a.md"],
		"    Supersedes: [A](2026-10-01-a.md)",
		[],
	],
	[
		"code example 3",
		"Supersedes: [A](2026-10-01-a.md)",
		["docs/decisions/2026-10-01-a.md"],
		"`Supersedes: [A](2026-10-01-a.md)`",
		[],
	],
	[
		"code example 4",
		"Supersedes: [A](2026-10-01-a.md)",
		["docs/decisions/2026-10-01-a.md"],
		"`Example:\nSupersedes: [A](2026-10-01-a.md)\n`",
		[],
	],
	[
		"code example 5",
		"Supersedes: [A](2026-10-01-a.md)",
		["docs/decisions/2026-10-01-a.md"],
		"Supersedes: `[A](2026-10-01-a.md)`",
		[],
	],
	[
		"code example 6",
		"Supersedes: [A](2026-10-01-a.md)",
		["docs/decisions/2026-10-01-a.md"],
		"Supersedes: `2026-10-01-a.md`",
		[],
	],
	[
		'[2026-10-02-b.md](2026-10-01-a.md "See 2026-10-02-b.md")',
		'Supersedes: [2026-10-02-b.md](2026-10-01-a.md "See 2026-10-02-b.md")',
		["docs/decisions/2026-10-01-a.md"],
		'Context: [2026-10-02-b.md](2026-10-01-a.md "See 2026-10-02-b.md")',
		[],
	],
	[
		"[2026-10-02-b.md](2026-10-01-a.md 'See 2026-10-02-b.md')",
		"Supersedes: [2026-10-02-b.md](2026-10-01-a.md 'See 2026-10-02-b.md')",
		["docs/decisions/2026-10-01-a.md"],
		"Context: [2026-10-02-b.md](2026-10-01-a.md 'See 2026-10-02-b.md')",
		[],
	],
	[
		"[2026-10-02-b.md](2026-10-01-a.md (See 2026-10-02-b.md))",
		"Supersedes: [2026-10-02-b.md](2026-10-01-a.md (See 2026-10-02-b.md))",
		["docs/decisions/2026-10-01-a.md"],
		"Context: [2026-10-02-b.md](2026-10-01-a.md (See 2026-10-02-b.md))",
		[],
	],
	[
		'[**2026-10-02-b.md** and [context]]( <2026-10-01-a.md> "See 2026-10-02-b.md")',
		'Supersedes: [**2026-10-02-b.md** and [context]]( <2026-10-01-a.md> "See 2026-10-02-b.md")',
		["docs/decisions/2026-10-01-a.md"],
		'Context: [**2026-10-02-b.md** and [context]]( <2026-10-01-a.md> "See 2026-10-02-b.md")',
		[],
	],
	[
		"[`2026-10-02-b.md`](2026-10-01-a.md)",
		"Supersedes: [`2026-10-02-b.md`](2026-10-01-a.md)",
		["docs/decisions/2026-10-01-a.md"],
		"Context: [`2026-10-02-b.md`](2026-10-01-a.md)",
		[],
	],
	[
		"[`2026-10-02-b.md`][context]\n\n[context]: 2026-10-01-a.md",
		"Supersedes: [`2026-10-02-b.md`][context]\n\n[context]: 2026-10-01-a.md",
		["docs/decisions/2026-10-01-a.md"],
		"Context: [`2026-10-02-b.md`][context]\n\n[context]: 2026-10-01-a.md",
		[],
	],
	[
		'[A](2026-10-01-a.md "See \\"2026-10-02-b.md\\"")',
		'Supersedes: [A](2026-10-01-a.md "See \\"2026-10-02-b.md\\"")',
		["docs/decisions/2026-10-01-a.md"],
		'Context: [A](2026-10-01-a.md "See \\"2026-10-02-b.md\\"")',
		[],
	],
	[
		'[A](2026-10-01-a.md\n "See 2026-10-02-b.md")',
		'Supersedes: [A](2026-10-01-a.md\n "See 2026-10-02-b.md")',
		["docs/decisions/2026-10-01-a.md"],
		'Context: [A](2026-10-01-a.md\n "See 2026-10-02-b.md")',
		[],
	],
	[
		"[A](./2026-10-01-a.md#2026-10-02-b.md)",
		"Supersedes: [A](./2026-10-01-a.md#2026-10-02-b.md)",
		["docs/decisions/2026-10-01-a.md"],
		"Context: [A](./2026-10-01-a.md#2026-10-02-b.md)",
		[],
	],
	[
		"[A](2026-10-01-a.md?context=2026-10-02-b.md)",
		"Supersedes: [A](2026-10-01-a.md?context=2026-10-02-b.md)",
		["docs/decisions/2026-10-01-a.md"],
		"Context: [A](2026-10-01-a.md?context=2026-10-02-b.md)",
		[],
	],
	[
		"[A](%32%30%32%36-10-01-a.md)",
		"Supersedes: [A](%32%30%32%36-10-01-a.md)",
		["docs/decisions/2026-10-01-a.md"],
		"Context: [A](%32%30%32%36-10-01-a.md)",
		[],
	],
	[
		"[A](2026-10-01-a&#46;md)",
		"Supersedes: [A](2026-10-01-a&#46;md)",
		["docs/decisions/2026-10-01-a.md"],
		"Context: [A](2026-10-01-a&#46;md)",
		[],
	],
	[
		"[A](/docs/decisions/2026-10-01-a.md)",
		"Supersedes: [A](/docs/decisions/2026-10-01-a.md)",
		["docs/decisions/2026-10-01-a.md"],
		"Context: [A](/docs/decisions/2026-10-01-a.md)",
		[],
	],
	[
		'[A][ Context ]\n\n[context]: <2026-10-01-a.md> "See 2026-10-02-b.md"',
		'Supersedes: [A][ Context ]\n\n[context]: <2026-10-01-a.md> "See 2026-10-02-b.md"',
		["docs/decisions/2026-10-01-a.md"],
		'Context: [A][ Context ]\n\n[context]: <2026-10-01-a.md> "See 2026-10-02-b.md"',
		[],
	],
	[
		"[Context][]\n\n[context]: 2026-10-01-a.md 'See 2026-10-02-b.md'",
		"Supersedes: [Context][]\n\n[context]: 2026-10-01-a.md 'See 2026-10-02-b.md'",
		["docs/decisions/2026-10-01-a.md"],
		"Context: [Context][]\n\n[context]: 2026-10-01-a.md 'See 2026-10-02-b.md'",
		[],
	],
	[
		"[Context]\n\n[context]: 2026-10-01-a.md (See 2026-10-02-b.md)",
		"Supersedes: [Context]\n\n[context]: 2026-10-01-a.md (See 2026-10-02-b.md)",
		["docs/decisions/2026-10-01-a.md"],
		"Context: [Context]\n\n[context]: 2026-10-01-a.md (See 2026-10-02-b.md)",
		[],
	],
	[
		"[Context]\n\n[context]: 2026-10-01-a.md\n[context]: 2026-10-02-b.md",
		"Supersedes: [Context]\n\n[context]: 2026-10-01-a.md\n[context]: 2026-10-02-b.md",
		["docs/decisions/2026-10-01-a.md"],
		"Context: [Context]\n\n[context]: 2026-10-01-a.md\n[context]: 2026-10-02-b.md",
		[],
	],
	[
		"[A](<nested (old)/2026-10-01-a.md> 'See 2026-10-02-b.md')",
		"Supersedes: [A](<nested (old)/2026-10-01-a.md> 'See 2026-10-02-b.md'), 2026-10-02-b.md",
		["docs/decisions/nested (old)/2026-10-01-a.md", "docs/decisions/2026-10-02-b.md"],
		"Supersedes: none. [A](<nested (old)/2026-10-01-a.md> 'See 2026-10-02-b.md')",
		[],
	],
	[
		"[A](nested(old)/2026-10-01-a.md (See 2026-10-02-b.md))",
		"Supersedes: [A](nested(old)/2026-10-01-a.md (See 2026-10-02-b.md)), 2026-10-02-b.md",
		["docs/decisions/nested(old)/2026-10-01-a.md", "docs/decisions/2026-10-02-b.md"],
		"Supersedes: none. [A](nested(old)/2026-10-01-a.md (See 2026-10-02-b.md))",
		[],
	],
	[
		"[A](nested\\(old\\)/2026-10-01-a.md)",
		"Supersedes: [A](nested\\(old\\)/2026-10-01-a.md), 2026-10-02-b.md",
		["docs/decisions/nested(old)/2026-10-01-a.md", "docs/decisions/2026-10-02-b.md"],
		"Supersedes: none. [A](nested\\(old\\)/2026-10-01-a.md)",
		[],
	],
	[
		"[A](nested%28old%29/2026-10-01-a.md)",
		"Supersedes: [A](nested%28old%29/2026-10-01-a.md), 2026-10-02-b.md",
		["docs/decisions/nested(old)/2026-10-01-a.md", "docs/decisions/2026-10-02-b.md"],
		"Supersedes: none. [A](nested%28old%29/2026-10-01-a.md)",
		[],
	],
	[
		"[A](nested(old)/deep(inner)/2026-10-01-a.md)",
		"Supersedes: [A](nested(old)/deep(inner)/2026-10-01-a.md), 2026-10-02-b.md",
		["docs/decisions/nested(old)/deep(inner)/2026-10-01-a.md", "docs/decisions/2026-10-02-b.md"],
		"Supersedes: none. [A](nested(old)/deep(inner)/2026-10-01-a.md)",
		[],
	],
	[
		"[A](<nested&#10;/2026-10-01-a.md>)",
		"Supersedes: [A](<nested&#10;/2026-10-01-a.md>), 2026-10-02-b.md",
		["docs/decisions/nested\n/2026-10-01-a.md", "docs/decisions/2026-10-02-b.md"],
		"Supersedes: none. [A](<nested&#10;/2026-10-01-a.md>)",
		[],
	],
	[
		"[A](<nested&#xA;/2026-10-01-a.md>)",
		"Supersedes: [A](<nested&#xA;/2026-10-01-a.md>), 2026-10-02-b.md",
		["docs/decisions/nested\n/2026-10-01-a.md", "docs/decisions/2026-10-02-b.md"],
		"Supersedes: none. [A](<nested&#xA;/2026-10-01-a.md>)",
		[],
	],
	[
		"[A](nested%0A/2026-10-01-a.md)",
		"Supersedes: [A](nested%0A/2026-10-01-a.md), 2026-10-02-b.md",
		["docs/decisions/nested\n/2026-10-01-a.md", "docs/decisions/2026-10-02-b.md"],
		"Supersedes: none. [A](nested%0A/2026-10-01-a.md)",
		[],
	],
	[
		"nested/writer:trust/2026-10-01-a.md",
		"Supersedes: [A](nested/writer:trust/2026-10-01-a.md)",
		["docs/decisions/nested/writer:trust/2026-10-01-a.md"],
		"Supersedes: [A](https://example.com/nested/writer:trust/2026-10-01-a.md)",
		[],
	],
	[
		"./writer:trust/2026-10-01-a.md",
		"Supersedes: [A](./writer:trust/2026-10-01-a.md)",
		["docs/decisions/writer:trust/2026-10-01-a.md"],
		"Supersedes: [A](https://example.com/./writer:trust/2026-10-01-a.md)",
		[],
	],
	[
		"nested/writer%3Atrust/2026-10-01-a.md",
		"Supersedes: [A](nested/writer%3Atrust/2026-10-01-a.md)",
		["docs/decisions/nested/writer:trust/2026-10-01-a.md"],
		"Supersedes: [A](https://example.com/nested/writer%3Atrust/2026-10-01-a.md)",
		[],
	],
	[
		"writer%3Atrust/2026-10-01-a.md",
		"Supersedes: [A](writer%3Atrust/2026-10-01-a.md)",
		["docs/decisions/writer:trust/2026-10-01-a.md"],
		"Supersedes: [A](https://example.com/writer%3Atrust/2026-10-01-a.md)",
		[],
	],
	[
		"https%3A/host/2026-10-01-a.md",
		"Supersedes: [A](https%3A/host/2026-10-01-a.md)",
		["docs/decisions/https:/host/2026-10-01-a.md"],
		"Supersedes: [A](https://example.com/https%3A/host/2026-10-01-a.md)",
		[],
	],
	[
		"https:nested/2026-10-01-a.md",
		"Supersedes: [A](2026-10-01-a.md)",
		["docs/decisions/2026-10-01-a.md"],
		"Supersedes: [External](https:nested/2026-10-01-a.md)",
		[],
	],
	[
		"HTTPS:nested/2026-10-01-a.md",
		"Supersedes: [A](2026-10-01-a.md)",
		["docs/decisions/2026-10-01-a.md"],
		"Supersedes: [External](HTTPS:nested/2026-10-01-a.md)",
		[],
	],
	[
		"mailto:nested/2026-10-01-a.md",
		"Supersedes: [A](2026-10-01-a.md)",
		["docs/decisions/2026-10-01-a.md"],
		"Supersedes: [External](mailto:nested/2026-10-01-a.md)",
		[],
	],
	[
		"file:nested/2026-10-01-a.md",
		"Supersedes: [A](2026-10-01-a.md)",
		["docs/decisions/2026-10-01-a.md"],
		"Supersedes: [External](file:nested/2026-10-01-a.md)",
		[],
	],
	[
		"https://example.com/%ZZ/2026-10-01-a.md",
		"Supersedes: [A](2026-10-01-a.md)",
		["docs/decisions/2026-10-01-a.md"],
		"Supersedes: [External](https://example.com/%ZZ/2026-10-01-a.md)",
		[],
	],
	[
		"//example.com/%ZZ/2026-10-01-a.md",
		"Supersedes: [A](2026-10-01-a.md)",
		["docs/decisions/2026-10-01-a.md"],
		"Supersedes: [External](//example.com/%ZZ/2026-10-01-a.md)",
		[],
	],
	[
		"[`2026-10-02-b.md`](2026-10-01-a.md), 2026-10-02-b.md",
		"Supersedes: [`2026-10-02-b.md`](2026-10-01-a.md), 2026-10-02-b.md",
		["docs/decisions/2026-10-01-a.md", "docs/decisions/2026-10-02-b.md"],
		"Supersedes: no decision file. [`2026-10-02-b.md`](2026-10-01-a.md), 2026-10-02-b.md",
		[],
	],
	[
		"[`2026-10-02-b.md`][context], 2026-10-02-b.md\n\n[context]: 2026-10-01-a.md",
		"Supersedes: [`2026-10-02-b.md`][context], 2026-10-02-b.md\n\n[context]: 2026-10-01-a.md",
		["docs/decisions/2026-10-01-a.md", "docs/decisions/2026-10-02-b.md"],
		"Supersedes: no decision file. [`2026-10-02-b.md`][context], 2026-10-02-b.md\n\n[context]: 2026-10-01-a.md",
		[],
	],
	[
		"[2026-10-01-a.md](https://example.com/2026-10-01-a.md)",
		"Supersedes: [A](2026-10-01-a.md), 2026-10-02-b.md",
		["docs/decisions/2026-10-01-a.md", "docs/decisions/2026-10-02-b.md"],
		"Supersedes: [2026-10-01-a.md](https://example.com/2026-10-01-a.md), 2026-10-02-b.md",
		["docs/decisions/2026-10-02-b.md"],
	],
	[
		"[2026-10-01-a.md](//example.com/2026-10-01-a.md)",
		"Supersedes: [A](2026-10-01-a.md), 2026-10-02-b.md",
		["docs/decisions/2026-10-01-a.md", "docs/decisions/2026-10-02-b.md"],
		"Supersedes: [2026-10-01-a.md](//example.com/2026-10-01-a.md), 2026-10-02-b.md",
		["docs/decisions/2026-10-02-b.md"],
	],
	[
		"[2026-10-01-a.md](#2026-10-01-a.md)",
		"Supersedes: [A](2026-10-01-a.md), 2026-10-02-b.md",
		["docs/decisions/2026-10-01-a.md", "docs/decisions/2026-10-02-b.md"],
		"Supersedes: [2026-10-01-a.md](#2026-10-01-a.md), 2026-10-02-b.md",
		["docs/decisions/2026-10-02-b.md"],
	],
	[
		"undated query destination",
		"Supersedes: [2026-10-01-a.md](notes.md?next=2026-10-01-a.md)",
		["docs/decisions/notes.md"],
		"Supersedes: [2026-10-01-a.md](notes.txt?next=2026-10-01-a.md)",
		[],
	],
	[
		"[2026-10-01-a.md](2026-10-01-a.md.bak)",
		"Supersedes: [A](2026-10-01-a.md), 2026-10-02-b.md",
		["docs/decisions/2026-10-01-a.md", "docs/decisions/2026-10-02-b.md"],
		"Supersedes: [2026-10-01-a.md](2026-10-01-a.md.bak), 2026-10-02-b.md",
		["docs/decisions/2026-10-02-b.md"],
	],
	[
		"Markdown directory name",
		"Supersedes: [2026-10-01-a.md](2026-10-01-a.md/other.md)",
		["docs/decisions/2026-10-01-a.md/other.md"],
		"Supersedes: [2026-10-01-a.md](2026-10-01-a.md/other.txt)",
		[],
	],
	[
		"<https://example.com/2026-10-01-a.md>",
		"Supersedes: [A](2026-10-01-a.md), 2026-10-02-b.md",
		["docs/decisions/2026-10-01-a.md", "docs/decisions/2026-10-02-b.md"],
		"Supersedes: <https://example.com/2026-10-01-a.md>, 2026-10-02-b.md",
		["docs/decisions/2026-10-02-b.md"],
	],
	[
		"bare ordered targets",
		"Supersedes:2026-10-01-a.md, 2026-10-02-b.md; 2026-10-01-a.md",
		["docs/decisions/2026-10-01-a.md", "docs/decisions/2026-10-02-b.md"],
		"Context: 2026-10-01-a.md",
		[],
	],
	[
		"soft line declarations",
		"Context: a\nSupersedes: 2026-10-01-a.md\nContext: 2026-10-02-b.md",
		["docs/decisions/2026-10-01-a.md"],
		"Context: a\nContext: 2026-10-01-a.md",
		[],
	],
	[
		"hard line declarations",
		"Context: a  \nSupersedes: [A](2026-10-01-a.md)",
		["docs/decisions/2026-10-01-a.md"],
		"Supersedes: [A](2026-10-01-a.md)  \n[B](2026-10-02-b.md)",
		["docs/decisions/2026-10-01-a.md"],
	],
	[
		"link and bare order",
		"Supersedes: 2026-10-02-b.md, [A](2026-10-01-a.md), 2026-10-03-c.md",
		["docs/decisions/2026-10-02-b.md", "docs/decisions/2026-10-01-a.md", "docs/decisions/2026-10-03-c.md"],
		"Supersedes: [B](2026-10-02-b.md), [A](2026-10-01-a.md), 2026-10-03-c.md",
		["docs/decisions/2026-10-02-b.md", "docs/decisions/2026-10-01-a.md", "docs/decisions/2026-10-03-c.md"],
	],
	[
		"bare formatting",
		"**Supersedes:** **2026-10-01-a.md**.",
		["docs/decisions/2026-10-01-a.md"],
		"Supersedes: **none**. [A](2026-10-01-a.md)",
		[],
	],
	["absence filename extension", "Supersedes: none.md", ["docs/decisions/none.md"], "Supersedes: none.", []],
	[
		"absence filename hyphen",
		"Supersedes: none-policy.md",
		["docs/decisions/none-policy.md"],
		"Supersedes: none. The [x](2026-10-04-x.md) stays context",
		[],
	],
	[
		"absence phrase extension",
		"Supersedes: no decision file.md",
		["docs/decisions/file.md"],
		"Supersedes: no decision file. It cites [x](2026-10-04-x.md)",
		[],
	],
	["absence filename prefix", "Supersedes: nonesuch.md", ["docs/decisions/nonesuch.md"], "Supersedes: NONE", []],
	["absence whitespace", "Supersedes: none.md", ["docs/decisions/none.md"], "Supersedes: none old.md", []],
	["absence comma", "Supersedes: none-policy.md", ["docs/decisions/none-policy.md"], "Supersedes: none,old.md", []],
	["absence semicolon", "Supersedes: nonesuch.md", ["docs/decisions/nonesuch.md"], "Supersedes: none;old.md", []],
	["absence phrase end", "Supersedes: file.md", ["docs/decisions/file.md"], "Supersedes: NO DECISION FILE", []],
	[
		"absence phrase linked filename",
		"Supersedes: no decision file.md [Old](<no decision file.md>)",
		["docs/decisions/file.md", "docs/decisions/no decision file.md"],
		"Supersedes: no decision file. The [Old](<no decision file.md>) stays context",
		[],
	],
	[
		"absence anchored prefix",
		"Supersedes: old.md none",
		["docs/decisions/old.md"],
		"Supersedes:   none. [Old](old.md)",
		[],
	],
	["bare boundary end", "Supersedes: old.md", ["docs/decisions/old.md"], "Supersedes: old.md.bak", []],
	["bare boundary space", "Supersedes: old.md context", ["docs/decisions/old.md"], "Supersedes: old.md!", []],
	[
		"bare boundary comma",
		"Supersedes: old.md,other.md",
		["docs/decisions/old.md", "docs/decisions/other.md"],
		"Supersedes: old.md:other.txt",
		[],
	],
	[
		"bare boundary semicolon",
		"Supersedes: old.md;other.md",
		["docs/decisions/old.md", "docs/decisions/other.md"],
		"Supersedes: old.md-other.txt",
		[],
	],
	["bare boundary full stop end", "Supersedes: old.md.", ["docs/decisions/old.md"], "Supersedes: old.md.bak", []],
	[
		"bare boundary full stop space",
		"Supersedes: old.md. Context",
		["docs/decisions/old.md"],
		"Supersedes: old.md.Context",
		[],
	],
	[
		"absence case",
		"Supersedes: nonetheless.md",
		["docs/decisions/nonetheless.md"],
		"Supersedes: None. [A](2026-10-01-a.md)",
		[],
	],
	[
		"absence phrase",
		"Supersedes: [A](2026-10-01-a.md)",
		["docs/decisions/2026-10-01-a.md"],
		"Supersedes: no **decision** file. [A](2026-10-01-a.md)",
		[],
	],
	[
		"image opacity",
		"Supersedes: [A](2026-10-01-a.md), 2026-10-02-b.md",
		["docs/decisions/2026-10-01-a.md", "docs/decisions/2026-10-02-b.md"],
		"Supersedes: ![2026-10-01-a.md](2026-10-01-a.md), 2026-10-02-b.md",
		["docs/decisions/2026-10-02-b.md"],
	],
	[
		"reference image opacity",
		"Supersedes: [A][old], 2026-10-02-b.md\n\n[old]: 2026-10-01-a.md",
		["docs/decisions/2026-10-01-a.md", "docs/decisions/2026-10-02-b.md"],
		"Supersedes: ![2026-10-01-a.md][old], 2026-10-02-b.md\n\n[old]: 2026-10-01-a.md",
		["docs/decisions/2026-10-02-b.md"],
	],
	[
		"HTML opacity",
		"Supersedes: [A](2026-10-01-a.md)",
		["docs/decisions/2026-10-01-a.md"],
		"Supersedes: <!-- 2026-10-01-a.md -->",
		[],
	],
	[
		"HTML block opacity",
		"Supersedes: [A](2026-10-01-a.md)",
		["docs/decisions/2026-10-01-a.md"],
		"<div>\nSupersedes: [A](2026-10-01-a.md)\n</div>",
		[],
	],
	[
		"opaque declaration prefix",
		"Supersedes: 2026-10-01-a.md",
		["docs/decisions/2026-10-01-a.md"],
		"`x`Supersedes: 2026-10-01-a.md",
		[],
	],
	[
		"link separates prose tokens",
		"Supersedes: [Old](old.md)",
		["docs/decisions/old.md"],
		"Supersedes: old[Context](context.txt).md",
		[],
	],
	[
		"compact delimiters",
		"Supersedes:2026-10-01-a.md;2026-10-02-b.md,old.md",
		["docs/decisions/2026-10-01-a.md", "docs/decisions/2026-10-02-b.md", "docs/decisions/old.md"],
		"Context:2026-10-01-a.md;2026-10-02-b.md,old.md",
		[],
	],
	["code separates prose tokens", "Supersedes: old.md", ["docs/decisions/old.md"], "Supersedes: old`x`.md", []],
	[
		"label text opacity",
		"Supersedes: [See phantom.md](2026-10-01-a.md)",
		["docs/decisions/2026-10-01-a.md"],
		"Context: [See phantom.md](2026-10-01-a.md)",
		[],
	],
	["HTML declaration prefix", "Supersedes: old.md", ["docs/decisions/old.md"], "Super<i>sedes: old.md", []],
	[
		"image declaration prefix",
		"Supersedes: old.md",
		["docs/decisions/old.md"],
		"![x](ignored.png)Supersedes: old.md",
		[],
	],
	[
		"reference image declaration prefix",
		"Supersedes: old.md",
		["docs/decisions/old.md"],
		"![x][img]Supersedes: old.md\n\n[img]: ignored.png",
		[],
	],
	[
		"block quote",
		"Supersedes: [A](2026-10-01-a.md)",
		["docs/decisions/2026-10-01-a.md"],
		" > Supersedes: [A](2026-10-01-a.md)",
		[],
	],
	[
		"list paragraph",
		"Supersedes: [A](2026-10-01-a.md)",
		["docs/decisions/2026-10-01-a.md"],
		"- Supersedes: [A](2026-10-01-a.md)",
		[],
	],
	[
		"punctuation bound",
		"Supersedes: 2026-10-01-a.md.",
		["docs/decisions/2026-10-01-a.md"],
		"Supersedes: 2026-10-01-a.md.bak",
		[],
	],
	[
		"unused definition",
		"Supersedes: [A][old]\n\n[old]: 2026-10-01-a.md",
		["docs/decisions/2026-10-01-a.md"],
		"Supersedes: [A][unknown]\n\n[old]: 2026-10-01-a.md",
		[],
	],
	[
		"front matter ---",
		"---\nSupersedes: 2026-10-02-b.md\n---\nSupersedes: [A](2026-10-01-a.md)",
		["docs/decisions/2026-10-01-a.md"],
		"---\nSupersedes: 2026-10-01-a.md\n---\nContext only",
		[],
	],
	[
		"front matter +++",
		"+++\nSupersedes: 2026-10-02-b.md\n+++\nSupersedes: [A](2026-10-01-a.md)",
		["docs/decisions/2026-10-01-a.md"],
		"+++\nSupersedes: 2026-10-01-a.md\n+++\nContext only",
		[],
	],
	[
		"nested display label",
		"Supersedes: [2026-10-01-a.md](nested/2026-10-01-a.md)",
		["docs/decisions/nested/2026-10-01-a.md"],
		"Context: [2026-10-01-a.md](nested/2026-10-01-a.md)",
		[],
	],
	[
		"nested sibling",
		"Supersedes: 2026-10-01-a.md",
		["docs/decisions/nested/2026-10-01-a.md"],
		"Supersedes: ../2026-10-01-a.md",
		["docs/decisions/2026-10-01-a.md"],
		"docs/decisions/nested/2026-10-02-b.md",
	],
	[
		"repository-relative nested",
		"Supersedes: docs/decisions/2026-10-01-a.md",
		["docs/decisions/2026-10-01-a.md"],
		"Supersedes: /docs/decisions/2026-10-01-a.md",
		["docs/decisions/2026-10-01-a.md"],
		"docs/decisions/nested/2026-10-02-b.md",
	],
	[
		"declaring path controls",
		"Supersedes: old.md",
		["docs/decisions/nested\n#?/old.md"],
		"Supersedes: none. old.md",
		[],
		"docs/decisions/nested\n#?/new.md",
	],
	[
		"child target",
		"Supersedes: nested/2026-10-01-a.md",
		["docs/decisions/nested/2026-10-01-a.md"],
		"Supersedes: [Old](//melian-repository/repository/docs/decisions/2026-10-01-a.md)",
		[],
		"docs/decisions/2026-10-03-c.md",
	],
];

describe("supersession prose", () => {
	it.each(declarationCases)("%s", (_name, positive, targets, negative, negativeTargets, from = c) => {
		expect(parse(from, positive).supersedes).toEqual(targets);
		expect(parse(from, negative).supersedes).toEqual(negativeTargets);
		const files = [...new Set([a, b, from, ...targets, ...negativeTargets])].map((path) =>
			parse(path, path === from ? positive : "# Baseline"),
		);
		if (!targets.includes(from)) {
			const rendered = DecisionFiles.from(files).render();
			for (const target of targets)
				expect(rendered).toContain(visibleText(`[INACTIVE; superseded by ${from}] ${target}`));
			for (const target of [a, b].filter((path) => !targets.includes(path)))
				expect(rendered).toContain(`[ACTIVE] ${target}`);
		}
	});
});

const lineEndingCases: [name: string, positive: string][] = [
	...["\r", "\r\n", "\n"].flatMap<[string, string]>((ending) => [
		[
			`declaration after prose ${JSON.stringify(ending)}`,
			`# New${ending}${ending}Context: a${ending}Supersedes: old.md`,
		],
		[
			`contextual link after declaration ${JSON.stringify(ending)}`,
			`# New${ending}${ending}Supersedes: old.md${ending}Context: [context](context.md)`,
		],
		[
			`declaration after sentinel ${JSON.stringify(ending)}`,
			`# New${ending}${ending}Supersedes: none${ending}Supersedes: old.md`,
		],
	]),
	["review reproduction: CR after prose", "# New\r\rContext: a\rSupersedes: old.md"],
	["review reproduction: mixed after prose", "# New\n\nContext: a\rSupersedes: old.md\r\nAfter"],
	["review reproduction: CR contextual link", "# New\r\rSupersedes: old.md\rContext: [context](context.md)"],
	["review reproduction: CR sentinel", "# New\r\rSupersedes: none\rSupersedes: old.md"],
	[
		"mixed contextual link after declaration",
		"# New\r\n\r\nSupersedes: old.md\rContext: [context](context.md)\nAfter",
	],
	["mixed declaration after sentinel", "# New\r\n\r\nSupersedes: none\rSupersedes: old.md\nAfter"],
];

describe("CommonMark declaration line boundaries", () => {
	it.each(lineEndingCases.map(([name, positive]) => [name, positive, `~~~md\n${positive}\n~~~`] as const))(
		"%s",
		(_name, positive, negative) => {
			const fresh = parse("docs/decisions/new.md", positive);
			expect(fresh.supersedes).toEqual(["docs/decisions/old.md"]);
			expect(parse(fresh.path, negative).supersedes).toEqual([]);
			expect(
				DecisionFiles.from([
					parse("docs/decisions/old.md", "# Old"),
					parse("docs/decisions/context.md", "# Context"),
					fresh,
				]).render(),
			).toEqual(
				"[ACTIVE] docs/decisions/context.md — Context\n" +
					"[ACTIVE] docs/decisions/new.md — New\n" +
					"[INACTIVE; superseded by docs/decisions/new.md] docs/decisions/old.md — Old",
			);
		},
	);
});

const inlineLineCases = [
	[
		"code span",
		"Supersedes: old.md `example continued` [Context](context.md)",
		"Supersedes: old.md `example\ncontinued` [Context](context.md)",
	],
	[
		"HTML node",
		'Supersedes: old.md <span title="example continued"> [Context](context.md)',
		'Supersedes: old.md <span title="example\ncontinued"> [Context](context.md)',
	],
	[
		"link label",
		"Supersedes: [example continued](old.md) [Context](context.md)",
		"Supersedes: [example\ncontinued](old.md) [Context](context.md)",
	],
	[
		"reference link label",
		"Supersedes: [example continued][old] [Context](context.md)\n\n[old]: old.md",
		"Supersedes: [example\ncontinued][old] [Context](context.md)\n\n[old]: old.md",
	],
	[
		"image label",
		"Supersedes: old.md ![example continued](ignored.png) [Context](context.md)",
		"Supersedes: old.md ![example\ncontinued](ignored.png) [Context](context.md)",
	],
	[
		"reference image label",
		"Supersedes: old.md ![example continued][image] [Context](context.md)\n\n[image]: ignored.png",
		"Supersedes: old.md ![example\ncontinued][image] [Context](context.md)\n\n[image]: ignored.png",
	],
	[
		"bare text after code span",
		"Supersedes: old.md `example continued` context.md",
		"Supersedes: old.md `example\ncontinued` context.md",
	],
	[
		"formatted text",
		"*Supersedes: old.md* [Context](context.md)",
		"*Supersedes: old.md\ncontinued* [Context](context.md)",
	],
] as const;

describe("inline node declaration lines", () => {
	it.each(
		inlineLineCases.flatMap(([name, single, multiple]) =>
			["\r", "\r\n", "\n"].map(
				(ending) =>
					[
						`${name} ${JSON.stringify(ending)}`,
						single.replaceAll("\n", ending),
						multiple.replaceAll("\n", ending),
					] as const,
			),
		),
	)("%s", (_name, single, multiple) => {
		const fresh = parse("docs/decisions/new.md", `# New\n\n${multiple}`);
		expect(parse(fresh.path, single).supersedes).toEqual(["docs/decisions/old.md", "docs/decisions/context.md"]);
		expect(fresh.supersedes).toEqual(["docs/decisions/old.md"]);
		expect(parse(fresh.path, `~~~md\n${multiple}\n~~~`).supersedes).toEqual([]);
		expect(
			DecisionFiles.from([
				parse("docs/decisions/old.md", "# Old"),
				parse("docs/decisions/context.md", "# Context"),
				fresh,
			]).render(),
		).toEqual(
			"[ACTIVE] docs/decisions/context.md — Context\n" +
				"[ACTIVE] docs/decisions/new.md — New\n" +
				"[INACTIVE; superseded by docs/decisions/new.md] docs/decisions/old.md — Old",
		);
	});

	it.each([
		["code span", "`example\ncontinued`"],
		["HTML node", '<span title="example\ncontinued">'],
		["link label", "[example\ncontinued](ignored.txt)"],
		["image label", "![example\ncontinued](ignored.png)"],
	])("keeps the final line of a %s opaque", (_name, inline) => {
		expect(parse(c, `Context: ${inline}Supersedes: old.md`).supersedes).toEqual([]);
		expect(parse(c, `Context: ${inline}\nSupersedes: old.md`).supersedes).toEqual(["docs/decisions/old.md"]);
	});
});

describe("top-level supersession declarations", () => {
	it.each([
		["block quote first line", "> Supersedes: old.md"],
		["round seventeen block quote continuation", "> Context: a\n> Supersedes: old.md"],
		["list first line", "- Supersedes: old.md"],
		["list continuation", "- Context: a\n  Supersedes: old.md"],
		["nested quote in list", "- > Context: a\n  > Supersedes: old.md"],
		["quoted malformed destination", "> Supersedes: [Old](old%ZZ.md)"],
		["list malformed destination", "- Supersedes: [Old](old%ZZ.md)"],
		["quoted entity newline", "> Context: &#10;example\n> Supersedes: old.md"],
		["list entity newline", "- Context: &#13;example\n  Supersedes: old.md"],
	])("%s", (_name, contained) => {
		const path = "docs/decisions/new.md";
		expect(parse(path, contained).supersedes).toEqual([]);
		const declared = parse(path, `# New\n\n${contained}\n\nSupersedes: old.md`);
		expect(declared.supersedes).toEqual(["docs/decisions/old.md"]);
		const contextual = parse(path, `# New\n\nSupersedes: context.md\n\n${contained}`);
		expect(contextual.supersedes).toEqual(["docs/decisions/context.md"]);
		expect(
			DecisionFiles.from([
				parse("docs/decisions/old.md", "# Old"),
				parse("docs/decisions/context.md", "# Context"),
				contextual,
			]).render(),
		).toEqual(
			"[INACTIVE; superseded by docs/decisions/new.md] docs/decisions/context.md — Context\n" +
				"[ACTIVE] docs/decisions/new.md — New\n" +
				"[ACTIVE] docs/decisions/old.md — Old",
		);
	});
});

describe("supersession decoded text", () => {
	it.each([
		["bare filename", "Supersedes: old&#46;md", "Supersedes: `old&#46;md`"],
		["declaration prefix", "Supersedes&#58; old.md", "`Supersedes&#58;` old.md"],
		["sentinel spelling", "Supersedes: old.md", "Supersedes: n&#111;ne [Old](old.md)"],
		["sentinel punctuation", "Supersedes: old.md", "Supersedes: none&#46; [Old](old.md)"],
	] as const)("%s", (_name, positive, negative) => {
		const fresh = parse("docs/decisions/new.md", positive);
		expect(fresh.supersedes).toEqual(["docs/decisions/old.md"]);
		const contextual = parse(fresh.path, negative);
		expect(contextual.supersedes).toEqual([]);
		expect(DecisionFiles.from([parse("docs/decisions/old.md", "# Old"), fresh]).render()).toContain(
			"[INACTIVE; superseded by docs/decisions/new.md] docs/decisions/old.md",
		);
		expect(DecisionFiles.from([parse("docs/decisions/old.md", "# Old"), contextual]).render()).toContain(
			"[ACTIVE] docs/decisions/old.md",
		);
	});
});

describe("decoded paragraph line endings", { timeout: 60_000 }, () => {
	it.each(["&#10;", "&#13;"])("refuses parsing and loading a shifted declaration after %s", async (entity) => {
		const source = `Context: ${entity}example\nSupersedes: old.md`;
		const invalid = {
			name: "DecisionFilesError",
			code: "invalid",
			message: `Invalid paragraph text in ${c} at line 1: decoded line endings disagree with source lines`,
		};
		expect(() => parse(c, source)).toThrow(expect.objectContaining(invalid));
		expect(parse(c, "Context: example\nSupersedes: old.md").supersedes).toEqual(["docs/decisions/old.md"]);
		expect(parse(c, "Supersedes: old.md").supersedes).toEqual(["docs/decisions/old.md"]);
		const repo = temporaryDirectory();
		try {
			gitIn(repo, "init", "--quiet", "--initial-branch=main");
			writeFiles(repo, { "docs/decisions/old.md": "# Old", [c]: source });
			gitIn(repo, "add", "--all");
			gitIn(repo, "commit", "--quiet", "-m", "shifted baseline");
			await expect(DecisionFiles.load(repo, "HEAD")).rejects.toMatchObject(invalid);
			writeFiles(repo, { [c]: "Context: example\nSupersedes: old.md" });
			gitIn(repo, "commit", "--quiet", "--all", "-m", "valid baseline");
			expect((await DecisionFiles.load(repo, "HEAD")).render()).toContain(
				`[INACTIVE; superseded by ${c}] docs/decisions/old.md — Old`,
			);
		} finally {
			removeDirectory(repo);
		}
	});
});

describe("malformed supersession destinations", { timeout: 60_000 }, () => {
	const invalid = {
		name: "DecisionFilesError",
		code: "invalid",
		message: "Invalid destination old%ZZ.md: invalid URI encoding",
	};

	it("refuses parsing a malformed local destination", () => {
		expect(() => DecisionFile.parse(c, "Supersedes: [Old](old%ZZ.md)")).toThrow(expect.objectContaining(invalid));
		expect(DecisionFile.parse(c, "Supersedes: [Old](old.md)").supersedes).toEqual(["docs/decisions/old.md"]);
	});

	it("refuses loading a base with a malformed local destination", async () => {
		const repo = temporaryDirectory();
		try {
			gitIn(repo, "init", "--quiet", "--initial-branch=main");
			writeFiles(repo, {
				"docs/decisions/old.md": "# Old",
				[c]: "# New\n\nSupersedes: [Old](old%ZZ.md)",
			});
			gitIn(repo, "add", "--all");
			gitIn(repo, "commit", "--quiet", "-m", "malformed baseline");
			await expect(DecisionFiles.load(repo, "HEAD")).rejects.toMatchObject(invalid);
			writeFiles(repo, { [c]: "# New\n\nSupersedes: [Old](old.md)" });
			gitIn(repo, "commit", "--quiet", "--all", "-m", "valid baseline");
			expect((await DecisionFiles.load(repo, "HEAD")).render()).toContain(
				`[INACTIVE; superseded by ${c}] docs/decisions/old.md — Old`,
			);
		} finally {
			removeDirectory(repo);
		}
	});
});

const filenameCases = [
	["dated", "2026-10-01-a.md", "2026-10-01-a.md.bak"],
	["undated", "policy.md", "policy.txt"],
	["Unicode", "café.md", "café.MD"],
	["space", "writer trust.md", "writer trust.md/other.txt"],
	["newline", "line\nbreak.md", "line\nbreak.md.bak"],
	["terminal newline", "line\nbreak.md", "linebreak.md\n"],
	["nested", "nested/old.md", "../outside.md"],
	["colon", "nested/writer:trust.md", "https:writer.md"],
	["empty basename", ".md", ".md.bak"],
] as const;

describe("filename domain", { timeout: 60_000 }, () => {
	it("keeps literal filename padding distinct from an unpadded decision", async () => {
		const padded = "docs/decisions/ old.md";
		const plain = "docs/decisions/old.md";
		expect(parse(b, "Supersedes: [Old](< old.md>)").supersedes).toEqual([padded]);
		expect(parse(b, "Supersedes: [Old](<old.md >)").supersedes).toEqual([]);
		const repo = temporaryDirectory();
		try {
			gitIn(repo, "init", "--quiet", "--initial-branch=main");
			writeFiles(repo, {
				[padded]: "# Padded",
				[plain]: "# Plain",
				[b]: "# New\nSupersedes: [Old](< old.md>)",
			});
			gitIn(repo, "add", "--all");
			gitIn(repo, "commit", "--quiet", "-m", "base");
			const rendered = (await DecisionFiles.load(repo, "HEAD")).render();
			expect(rendered).toContain(`[INACTIVE; superseded by ${b}] ${padded} — Padded`);
			expect(rendered).toContain(`[ACTIVE] ${plain} — Plain`);
		} finally {
			removeDirectory(repo);
		}
	});
	it.each(filenameCases)("%s", async (_name, filename, excluded) => {
		const target = `docs/decisions/${filename}`;
		const destination = filename.split("/").map(encodeURIComponent).join("/");
		expect(parse(b, `Supersedes: [Old](<${destination}>)`).supersedes).toEqual([target]);
		expect(parse(b, `Supersedes: [Old](<${excluded.replaceAll("\n", "%0A")}>)`).supersedes).toEqual([]);
		const repo = temporaryDirectory();
		try {
			gitIn(repo, "init", "--quiet", "--initial-branch=main");
			writeFiles(repo, {
				[target]: "# Old",
				[b]: `# New\nSupersedes: [Old](<${destination}>)`,
				"docs/progress-log/policy.md": "# Excluded",
				"docs/decisions/notes.md\n": "# Excluded terminal newline",
			});
			gitIn(repo, "add", "--all");
			gitIn(repo, "commit", "--quiet", "-m", "base");
			const rendered = (await DecisionFiles.load(repo, "HEAD")).render();
			expect(rendered).toContain(visibleText(`[INACTIVE; superseded by ${b}] ${target} — Old`));
			expect(rendered).not.toContain("Excluded");
		} finally {
			removeDirectory(repo);
		}
	});
});

const titleCases = [
	["ATX", "# Title", "## Other"],
	["Setext", "Title\n=====", "    # Example"],
	["first H1", "## Other\n# Title\n# Later", "```md\n# Example\n```"],
	["YAML metadata", "---\n# Metadata\n---\n# Title", "---\n# Metadata\n---"],
	["TOML metadata", "+++\n# Metadata\n+++\n# Title", "+++\n# Metadata\n+++"],
	["markup", "# *Title*", "Context"],
] as const;

describe("decision titles", () => {
	it.each(titleCases)("%s", (_name, positive, negative) => {
		expect(parse(a, positive).title).toBe("Title");
		expect(parse(a, negative).title).toBe(a);
	});
});

describe("written decisions", () => {
	it("marks every superseded decision inactive, including a chain and two successors", () => {
		const rendered = DecisionFiles.from([
			parse(c, "# C\nSupersedes: 2026-10-01-a.md, 2026-10-02-b.md\n"),
			parse(b, "# B\nSupersedes: 2026-10-01-a.md\n"),
			parse(a, "# A\n"),
		]).render();
		expect(rendered.split("\n").slice(0, 3)).toEqual([
			`[INACTIVE; superseded by ${c}, ${b}] ${a} — A`,
			`[INACTIVE; superseded by ${c}] ${b} — B`,
			`[ACTIVE] ${c} — C`,
		]);
	});

	it("refuses a missing target or a cycle, including a self-reference", () => {
		expect(() => DecisionFiles.from([parse(b, "# B\nSupersedes: 2026-10-01-a.md\n")])).toThrow(/supersedes absent/);
		expect(() =>
			DecisionFiles.from([parse(a, "Supersedes: 2026-10-02-b.md\n"), parse(b, "Supersedes: 2026-10-01-a.md\n")]),
		).toThrow(/cycle/);
		expect(() => DecisionFiles.from([parse(a, "Supersedes: 2026-10-01-a.md\n")])).toThrow(/cycle/);
		expect(DecisionFiles.from([]).render()).not.toContain("[and");
	});

	it("renders the index whole at any size, and warns only past 64 KiB", () => {
		expect(decisionIndexWarning).toEqual({ bytes: 65536 });
		const prefix = `[ACTIVE] ${a} — `;
		const title = "x".repeat(65536 - Buffer.byteLength(prefix));
		const atBound = DecisionFiles.from([parse(a, `# ${title}`)]);
		expect(atBound.render()).toBe(prefix + title);
		expect(atBound.warning()).toBeUndefined();
		const past = DecisionFiles.from([parse(a, `# ${title}x`)]);
		expect(past.render()).toBe(`${prefix}${title}x`);
		expect(past.warning()).toBe(
			"The decision log is long: its index is 65537 bytes for 1 decision, past 64 KiB. The design lens and its verifier read the index whole, so it costs tokens and can dilute a reviewer's attention. Compact the decision log: fold amendments into the decisions they amend, merge decisions that belong together, and delete superseded decisions with the Supersedes lines that name them; git history keeps what you delete. Superseding a decision does not shorten the index, since inactive decisions are still listed. See https://github.com/melian-agent/melian/blob/main/docs/guidelines/decisions.md#compacting-the-decision-log.",
		);
		const wide = DecisionFiles.from([parse(a, `# ${title.slice(1)}é`)]);
		expect(wide.render()).toBe(`${prefix}${title.slice(1)}é`);
		expect(wide.warning()).toContain("65537 bytes for 1 decision,");
		expect(DecisionFiles.from([parse(a, "# hidden\ttitle")]).render()).toContain("hidden\\u0009title");
	});

	it("renders every decision of an index past the warning, and counts them in it", () => {
		const files = [parse(a, `# ${"x".repeat(65536)}`), parse(b, "# B")];
		const index = DecisionFiles.from(files);
		expect(index.render().split("\n")).toEqual([`[ACTIVE] ${a} — ${"x".repeat(65536)}`, `[ACTIVE] ${b} — B`]);
		expect(index.warning()).toContain("for 2 decisions, past 64 KiB");
	});

	it("shortens the index by the steps the warning advises, and lengthens it by superseding alone", () => {
		const path = (n: number) => `docs/decisions/2026-10-01-d${n}.md`;
		const log = Array.from({ length: 10 }, (_, n) =>
			parse(path(n), n === 1 ? `# Decision ${n}\nAmends: 2026-10-01-d0.md, scope.\n` : `# Decision ${n}`),
		);
		const before = Buffer.byteLength(DecisionFiles.from(log).render());
		// Superseding five decisions with one new file keeps every old row and lengthens each.
		const superseding = parse(
			"docs/decisions/2026-10-02-merged.md",
			"# Merged\nSupersedes: 2026-10-01-d5.md, 2026-10-01-d6.md, 2026-10-01-d7.md, 2026-10-01-d8.md, 2026-10-01-d9.md\n",
		);
		expect(Buffer.byteLength(DecisionFiles.from([...log, superseding]).render())).toBeGreaterThan(before);
		// Folding the amendment into its decision, merging five decisions into one, and deleting the superseded files.
		const compacted = [
			parse(path(0), "# Decision 0"),
			...log.slice(2, 5),
			parse("docs/decisions/2026-10-02-merged.md", "# Merged"),
		];
		expect(Buffer.byteLength(DecisionFiles.from(compacted).render())).toBeLessThan(before);
	});

	it("lists every active path and full title at the commit under test, and warns exactly when it is long", {
		tags: ["needs-git-checkout"],
		timeout: 60_000,
	}, async () => {
		await expectRepositoryIndex(fileURLToPath(new URL("../../../", import.meta.url)));
	});

	it("checks a repository snapshot without remote refs or a branch named main", async () => {
		const repo = temporaryDirectory();
		try {
			writeFiles(
				repo,
				Object.fromEntries(
					Array.from({ length: 102 }, (_, index) => [
						`docs/decisions/snapshot-${String(index).padStart(3, "0")}.md`,
						`# Full title of snapshot decision ${index}\n`,
					]),
				),
			);
			gitIn(repo, "init", "--quiet", "--initial-branch=snapshot");
			gitIn(repo, "add", "--all");
			gitIn(repo, "commit", "--quiet", "-m", "snapshot");
			expect(gitIn(repo, "for-each-ref", "--format=%(refname)")).toBe("refs/heads/snapshot");
			await expectRepositoryIndex(repo);
		} finally {
			removeDirectory(repo);
		}
	}, 60_000);
	it("checks an active decision with an amendment in the repository index", async () => {
		const repo = temporaryDirectory();
		try {
			writeFiles(
				repo,
				Object.fromEntries(
					Array.from({ length: 102 }, (_, index) => [
						`docs/decisions/snapshot-${String(index).padStart(3, "0")}.md`,
						`# Full title of snapshot decision ${index}\n`,
					]),
				),
			);
			writeFiles(repo, { "docs/decisions/amendment.md": "# Amendment\n\nAmends: snapshot-000.md, routing.\n" });
			gitIn(repo, "init", "--quiet", "--initial-branch=snapshot");
			gitIn(repo, "add", "--all");
			gitIn(repo, "commit", "--quiet", "-m", "amended snapshot");
			await expectRepositoryIndex(repo);
			const rendered = (await DecisionFiles.load(repo, "HEAD")).render();
			const target = rendered.split("\n").find((line) => line.includes("] docs/decisions/snapshot-000.md —"))!;
			for (const replacement of [
				target.replace("snapshot-000.md", "missing.md"),
				target.replace("Full title of snapshot decision 0", "Wrong title"),
				target.replace("[ACTIVE; amended by", "[INACTIVE; superseded by"),
			]) {
				const render = vi
					.spyOn(DecisionFiles.prototype, "render")
					.mockReturnValueOnce(rendered.replace(target, replacement));
				try {
					await expect(expectRepositoryIndex(repo)).rejects.toThrow();
				} finally {
					render.mockRestore();
				}
			}
		} finally {
			removeDirectory(repo);
		}
	}, 60_000);
});

describe("base decision reads", () => {
	it("loads base, including nested files removed at head, and ignores other directories", async () => {
		const repo = temporaryDirectory();
		try {
			gitIn(repo, "init", "--quiet", "--initial-branch=main");
			writeFiles(repo, {
				[a]: "# Base title\n",
				[b]: "# B\nSupersedes: 2026-10-01-a.md\n",
				"docs/decisions/nested/2026-10-01-extra.md": "# Nested\n",
				"docs/decisions/2026-10-01-line\nbreak.md": "# Newline path\n",
				"docs/progress-log/2026-10-01-other.md": "# Not a decision\n",
			});
			gitIn(repo, "add", "--all");
			gitIn(repo, "commit", "--quiet", "-m", "base");
			gitIn(repo, "rm", "--quiet", b);
			writeFiles(repo, { [a]: "# Head title\n" });
			gitIn(repo, "commit", "--quiet", "--all", "-m", "head");
			const base = gitIn(repo, "rev-parse", "HEAD~");
			const rendered = (await DecisionFiles.load(repo, base)).render();
			expect(rendered).toContain(`[INACTIVE; superseded by ${b}] ${a} — Base title`);
			expect(rendered).toContain(`[ACTIVE] ${b} — B`);
			expect(rendered).toContain("— Nested");
			expect(rendered).toContain("2026-10-01-line\\u000abreak.md — Newline path");
			expect(rendered).not.toContain("Not a decision");
			expect(rendered).not.toContain("Head title");
			const source = await openSource(repo, { kind: "revision", commit: base });
			const read = vi.spyOn(Object.getPrototypeOf(source), "readText").mockResolvedValue(undefined);
			try {
				await expect(DecisionFiles.load(repo, base)).rejects.toMatchObject({ code: "incomplete" });
			} finally {
				read.mockRestore();
			}
		} finally {
			removeDirectory(repo);
		}
	});

	it("accepts the base read byte bound, rejects one past it, and loads an empty corpus", async () => {
		const repo = temporaryDirectory();
		try {
			gitIn(repo, "init", "--quiet", "--initial-branch=main");
			writeFiles(repo, { "src/index.ts": "export const answer = 42;\n" });
			gitIn(repo, "add", "--all");
			gitIn(repo, "commit", "--quiet", "-m", "empty");
			expect((await DecisionFiles.load(repo, "HEAD")).render()).not.toContain("ACTIVE");
			writeFiles(repo, { [a]: `# Title\n${"x".repeat(256 * 1024 - 8)}` });
			gitIn(repo, "add", "--all");
			gitIn(repo, "commit", "--quiet", "-m", "bound");
			expect((await DecisionFiles.load(repo, "HEAD")).render()).toContain("— Title");
			writeFiles(repo, { [a]: `# Title\n${"x".repeat(256 * 1024 - 7)}` });
			gitIn(repo, "commit", "--quiet", "--all", "-m", "past");
			await expect(DecisionFiles.load(repo, "HEAD")).rejects.toMatchObject({ code: "tooLarge" });
		} finally {
			removeDirectory(repo);
		}
	});
});
