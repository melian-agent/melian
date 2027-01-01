import { createHash } from "node:crypto";
import { join } from "node:path";
import {
	Lens,
	LensError,
	lookupArgumentBytes,
	readNamedStandard,
	Standards,
	StandardsReading,
	shownLimits,
	splitStandard,
	standardsLimits,
} from "@melian-agent/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	gitIn,
	isolatedGitEnv,
	lines,
	removeDirectory,
	sourceFor,
	sourceKinds,
	temporaryDirectory,
	writeFiles,
} from "./fixtures/repo.ts";

const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const rules = `Intro.

# Root

## Code

Pin versions.

\`\`\`md
## Learnings
\`\`\`

## Learnings

One.

### A lesson

Two.

## Validation

Run the gate.
`;
const learnings = "## Learnings\n\nOne.\n\n### A lesson\n\nTwo.\n\n";
const section = { path: "AGENTS.md", content: rules };

describe("splitStandard", () => {
	it("carries a file no name matches, as it is", () => {
		expect(splitStandard(section, ["docs/*.md", "docs/AGENTS.md#Code"])).toEqual({ carried: section, named: [] });
		expect(splitStandard(section, [])).toEqual({ carried: section, named: [] });
	});

	it("names a whole file by its first heading, and by its path when it has none", () => {
		expect(splitStandard(section, ["*.md"])).toEqual({
			named: [
				{
					name: "AGENTS.md",
					path: "AGENTS.md",
					title: "Root",
					line: 1,
					content: rules,
					digest: digest(`1\0${rules}`),
				},
			],
		});
		expect(splitStandard({ path: "plain.md", content: "text" }, ["plain.md"]).named[0]!.title).toBe("plain.md");
	});

	it("takes a section up to the next heading of its depth, and reads no heading inside a code fence", () => {
		const { carried, named } = splitStandard({ ...section, importedBy: "x.md" }, ["AGENTS.md# Learnings "]);
		expect(named).toEqual([
			{
				name: "AGENTS.md#Learnings",
				path: "AGENTS.md",
				title: "Learnings",
				line: 13,
				content: learnings,
				digest: digest(`13\0${learnings}`),
			},
		]);
		expect(carried).toEqual({ path: "AGENTS.md", content: rules.replace(learnings, ""), importedBy: "x.md" });
	});

	it("takes a last section to the end, and one inside another once", () => {
		const text = "## B\n\nb\n\n## A\n\none\n\n### C\n\ninner";
		const { carried, named } = splitStandard({ path: "a.md", content: text }, ["a.md#A", "a.md#C", "a.md#B"]);
		expect(named.map(({ name, content }) => [name, content])).toEqual([
			["a.md#B", "## B\n\nb\n\n"],
			["a.md#A", "## A\n\none\n\n### C\n\ninner"],
		]);
		expect(carried!.content).toBe("");
		const first = splitStandard({ path: "a.md", content: "## A\n\n### C\n\ninner" }, ["a.md#A", "a.md#C"]);
		expect(first.named.map(({ name }) => name)).toEqual(["a.md#A"]);
	});

	it("carries the second section of a heading the file has twice, since a lookup gives the first", () => {
		const text = "## API\n\n### Rules\n\none\n\n## DB\n\n### Rules\n\ntwo\n\n## Notes\n\nn\n";
		const { carried, named } = splitStandard({ path: "a.md", content: text }, ["a.md#Rules", "a.md#Notes"]);
		expect(named.map(({ content }) => content)).toEqual(["### Rules\n\none\n\n", "## Notes\n\nn\n"]);
		expect(carried!.content).toBe("## API\n\n## DB\n\n### Rules\n\ntwo\n\n");
	});

	it("carries text whose name a call could not hold, or that a list shows by other letters than its own", () => {
		// A call names the standard and its first line in at most 8 KiB of JSON.
		const longest = "x".repeat(
			lookupArgumentBytes - Buffer.byteLength(JSON.stringify({ name: "a.md#", startLine: 1 })),
		);
		const split = (heading: string) =>
			splitStandard({ path: "a.md", content: `## ${heading}\n\nr\n` }, [`a.md#${heading}`]).named.map(
				({ name }) => name,
			);
		expect(split(longest)).toEqual([`a.md#${longest}`]);
		expect(split(`${longest}x`)).toEqual([]);
		expect(split("a\u202eb")).toEqual([]);
		const odd = { path: "a\u0007.md", content: "r" };
		expect(splitStandard(odd, ["*"])).toEqual({ carried: odd, named: [] });
	});

	it("carries text with a line no lookup can give whole", () => {
		const row = shownLimits.bytes - "3\t".length;
		const section = (length: number) => ({ path: "a.md", content: `# A\n\n${"x".repeat(length)}\n` });
		expect(splitStandard(section(row), ["a.md"]).named).toHaveLength(1);
		expect(splitStandard(section(row + 1), ["a.md"])).toEqual({ carried: section(row + 1), named: [] });
		expect(splitStandard(section(row + 1), ["a.md#A"])).toEqual({ carried: section(row + 1), named: [] });
	});

	it.each([
		["one page", 3],
		["a full page", shownLimits.lines],
		["a line past a page", shownLimits.lines + 1],
		["three pages", shownLimits.lines * 2 + 1],
	])("names text of %s, whose pages give it back with or without a last newline", (_, count) => {
		const content = Array.from({ length: count }, (_, index) => `\tline ${index}`).join("\n");
		for (const each of [content, `${content}\n`, `${content}\n\n`, `${content}\r\n`])
			expect(splitStandard({ path: "a.md", content: each }, ["*"]).named).toMatchObject([{ content: each }]);
		expect(splitStandard({ path: "a.md", content: "" }, ["*"]).named).toHaveLength(1);
	});

	it("names a section by its heading's text, without its markup, and lists a long title cut", () => {
		const { named } = splitStandard({ path: "a.md", content: "## API *Rules* for `x`\n\nr\n" }, [
			"a.md#API Rules for x",
		]);
		expect(named).toMatchObject([{ name: "a.md#API Rules for x", title: "API Rules for x" }]);
		const title = (length: number) =>
			splitStandard({ path: "a.md", content: `# ${"t".repeat(length)}\n` }, ["a.md"]).named[0]!.title;
		expect([title(200), title(201)]).toEqual(["t".repeat(200), `${"t".repeat(200)}\u2026`]);
		// A cut inside a letter of two units leaves half of it, which no record or request key may hold.
		const face = splitStandard({ path: "a.md", content: `# ${"t".repeat(199)}\u{1F600}\n` }, ["a.md"]).named[0]!;
		expect(face.title).toBe(`${"t".repeat(199)}\u2026`);
		const early = splitStandard({ path: "a.md", content: `# \u{1F600}${"t".repeat(199)}\n` }, ["a.md"]).named[0]!;
		expect(early.title).toBe(`\u{1F600}${"t".repeat(198)}\u2026`);
	});

	it("splits the largest file of nothing but headings without comparing each with each", () => {
		const content = "# x\n".repeat(standardsLimits.fileBytes / 4);
		const started = performance.now();
		expect(splitStandard({ path: "a.md", content }, ["a.md#x"]).carried!.content).toBe(content.slice(4));
		// Four billion comparisons take far longer than a parse on the slowest runner.
		expect(performance.now() - started).toBeLessThan(15_000);
	}, 60_000);

	it("splits a file once, however many changed files it applies to", async () => {
		const directory = temporaryDirectory();
		try {
			writeFiles(directory, { "AGENTS.md": rules });
			const loaded = await Standards.load(directory, { kind: "worktree" }, ["src/a.ts", "lib/b.ts"]);
			const named = (file: string, names: string[]) => loaded.forFiles([file], names).named[0];
			// The very object, so nothing was parsed or hashed again.
			expect(named("lib/b.ts", ["AGENTS.md#Learnings"])).toBe(named("src/a.ts", ["AGENTS.md#Learnings"]));
			expect(named("lib/b.ts", ["AGENTS.md#Code"])?.name).toBe("AGENTS.md#Code");
		} finally {
			removeDirectory(directory);
		}
	});

	it("keeps which file imported a split one, where two files import it", async () => {
		const directory = temporaryDirectory();
		try {
			gitIn(directory, "init", "--quiet");
			writeFiles(directory, {
				"guide.md": rules,
				"one/AGENTS.md": "@../guide.md\n",
				"two/AGENTS.md": "@../guide.md\n",
			});
			const loaded = await Standards.load(directory, { kind: "worktree" }, ["one/a.ts", "two/b.ts"]);
			const importer = (file: string) =>
				loaded.forFiles([file], ["guide.md#Learnings"]).sections.find(({ path }) => path === "guide.md")
					?.importedBy;
			expect([importer("one/a.ts"), importer("two/b.ts")]).toEqual(["one/AGENTS.md", "two/AGENTS.md"]);
		} finally {
			removeDirectory(directory);
		}
	});

	it("names a whole file once when the list also names a section of it", () => {
		expect(splitStandard(section, ["AGENTS.md#Code", "AGENTS.md"])).toEqual(splitStandard(section, ["AGENTS.md"]));
	});

	it("carries the text of a heading the file does not have", () => {
		expect(splitStandard(section, ["AGENTS.md#Lessons"])).toEqual({ carried: section, named: [] });
	});
});

describe("a reading with names", () => {
	it("carries a file that shares its name with a section of another, since a lookup gives the first", () => {
		const one = { path: "a.md", content: "## Rules\n\none\n" };
		const two = { path: "a.md#Rules", content: "two\n" };
		const names = ["a.md#Rules", "a.md?Rules"];
		const first = StandardsReading.from([one, two], [], [], [], names);
		expect([first.named.map(({ content }) => content), first.sections.map(({ content }) => content)]).toEqual([
			["## Rules\n\none\n"],
			["", "two\n"],
		]);
		const second = StandardsReading.from([two, one], [], [], [], names);
		expect([second.named.map(({ content }) => content), second.sections]).toEqual([["two\n"], [one]]);
		// One name of a file's shared is enough: the file is carried whole.
		const more = { path: "a.md", content: "## Notes\n\nn\n\n## Rules\n\none\n" };
		const third = StandardsReading.from([two, more], [], [], [], [...names, "a.md#Notes"]);
		expect([third.named.map(({ content }) => content), third.sections]).toEqual([["two\n"], [more]]);
		// A file that comes twice, as one two chains reach does, is read once.
		expect(StandardsReading.from([one, one], [], [], [], ["a.md"]).named).toHaveLength(1);
	});

	it("carries what its list has no room for, so a list of names alone stays within its bound", () => {
		const row = ({ name, title }: { name: string; title: string }) => `- \`${name}\`: ${title}`;
		const wide = Array.from({ length: 400 }, (_, index) => ({
			path: `${"p".repeat(200)}${String(index).padStart(3, "0")}.md`,
			content: "# T\n",
		}));
		const reading = StandardsReading.from(wide, [], [], [], ["*"]);
		const listed = reading.named.reduce((sum, each) => sum + Buffer.byteLength(row(each)) + 1, 0);
		const one = Buffer.byteLength(row(reading.named[0]!)) + 1;
		expect(reading.named).toHaveLength(Math.floor(standardsLimits.listedBytes / one));
		expect([listed <= standardsLimits.listedBytes, listed + one > standardsLimits.listedBytes]).toEqual([true, true]);
		expect(reading.named.length + reading.sections.length + reading.omitted.length).toBe(400);
		// At the bound to the byte, the last still fits.
		const spare = standardsLimits.listedBytes - (listed - one);
		const last = (length: number) => ({ path: "a.md", content: `# ${"t".repeat(length)}\n` });
		const filler = [...wide.slice(0, reading.named.length - 1), { path: "q".repeat(spare - 60), content: "# T\n" }];
		const left = spare - (Buffer.byteLength(row({ name: filler.at(-1)!.path, title: "T" })) + 1);
		const fits = (length: number) => StandardsReading.from([...filler, last(length)], [], [], [], ["*"]).named.length;
		const title = left - Buffer.byteLength("- `a.md`: \n");
		expect([fits(title), fits(title + 1)]).toEqual([filler.length + 1, filler.length]);
	});

	it("counts the line that lists a named standard against that bound", () => {
		const small = { path: "docs/a.md", content: "# A\n" };
		const line = Buffer.byteLength("- `docs/a.md`: A\n");
		const filling = (spare: number) => {
			const free = standardsLimits.totalBytes - 1024 - 128 - Buffer.byteLength("### big.md\n\n");
			return StandardsReading.from(
				[{ path: "big.md", content: "x".repeat(free - spare) }, small],
				[],
				[],
				[],
				["docs/*"],
			);
		};
		expect(filling(line).omitted).toEqual([]);
		expect(filling(line - 1).omitted).toEqual(["big.md"]);
	});

	it("counts no named text against the bound on what a lens carries", () => {
		const big = { path: "docs/big.md", content: `${"x".repeat(1_023)}\n`.repeat(standardsLimits.totalBytes / 1_024) };
		const reading = StandardsReading.from([section, big], [], [], [], ["docs/big.md"]);
		expect(reading.paths()).toEqual(["AGENTS.md"]);
		expect(reading.omitted).toEqual([]);
		expect(reading.named.map(({ name }) => name)).toEqual(["docs/big.md"]);
		expect(StandardsReading.from([section, big]).named).toEqual([]);
	});
});

describe.each(sourceKinds)("a lens that names standards, from the %s", (kind) => {
	let parent: string;
	let repo: string;
	beforeEach(() => {
		for (const [key, value] of Object.entries(isolatedGitEnv)) vi.stubEnv(key, value);
		parent = temporaryDirectory();
		repo = join(parent, "repo");
		writeFiles(repo, {
			"AGENTS.md": rules,
			"packages/app/AGENTS.md": lines("# App rules", "@../../docs/app.md"),
			"docs/app.md": lines("# App guide", "", "The table."),
		});
		gitIn(repo, "init", "--quiet", "--initial-branch=main");
	});
	afterEach(() => {
		vi.unstubAllEnvs();
		removeDirectory(parent);
	});
	const lensWith = async (...standards: string[]) => {
		writeFiles(repo, {
			".melian/lenses/house/LENS.md": lines(
				"---",
				"name: house",
				"description: House rules.",
				"tier: heavy",
				"budget: { findings: 5, tokens: 100k, tools: 10 }",
				"rules: [{ id: house, description: A house rule. }]",
				...standards,
				"---",
				"Look.",
			),
		});
		return (await Lens.load(repo, sourceFor(repo, kind), ["packages/app/a.ts"])).find(
			({ name }) => name === "house",
		)!;
	};

	it.runIf(kind === "worktree")("reports precisely the guides beyond the combined listing budget", async () => {
		const guides = Array.from({ length: 200 }, (_, i) => `${(i < 100 ? "a" : "b").repeat(190) + i}.md`);
		writeFiles(repo, {
			"AGENTS.md": guides.map((path) => `@${path}`).join("\n"),
			...Object.fromEntries(guides.map((path) => [path, `# ${"T".repeat(190)}\n`])),
		});
		const files = ["src/file.ts"];
		const standards = await Standards.load(repo, sourceFor(repo, kind), files);
		const names = ["a*.md", "b*.md"];
		const reading = standards.forFiles(files, names);
		const listed = reading.named.map(({ path }) => path);
		expect(listed.length).toBeGreaterThan(100);
		expect(listed.length).toBeLessThan(guides.length);
		expect(listed).toEqual(guides.slice(0, listed.length));
		expect(reading.lookupGaps("b*.md")).toEqual(guides.slice(listed.length));
	});

	it("checks each heading in the final list by path and name", async () => {
		writeFiles(repo, { "AGENTS.md": lines("# Rule", "## Nested", "# Other") });
		const files = ["src/file.ts"];
		const standards = await Standards.load(repo, sourceFor(repo, kind), files);
		const names = ["AGENTS.md#Rule", "AGENTS.md#Nested", "AGENTS.md#Other"];
		const reading = standards.forFiles(files, names);
		expect(names.map((name) => reading.lookupGaps(name))).toEqual([[], undefined, []]);
	});

	it("detects an omitted duplicate without flagging unrelated omitted text", async () => {
		const dirs = ["a", "b", "c", "d", "e"];
		const filler = "A line of ordinary text.\n".repeat(9500);
		writeFiles(repo, {
			...Object.fromEntries(dirs.map((dir) => [`${dir}/AGENTS.md`, filler])),
			"e/AGENTS.md": `@guide1.md @guide2.md @guide3.md @other.md\n${filler}`,
			"e/guide1.md": lines("# Rule", "# Other"),
			"e/guide2.md": lines("# Other"),
			"e/guide3.md": lines("# Rule", "# Other", "# Rule"),
			"e/other.md": lines("# Other"),
		});
		const paths = dirs.map((dir) => `${dir}/src.ts`);
		const standards = await Standards.load(repo, sourceFor(repo, kind), paths);
		const name = "e/guide*.md#Rule";
		const reading = standards.forFiles(paths, [name]);
		expect(reading.omitted).toEqual(
			expect.arrayContaining(["e/guide1.md", "e/guide2.md", "e/guide3.md", "e/other.md"]),
		);
		expect(reading.named.map(({ path }) => path)).toEqual(["e/guide1.md", "e/guide3.md"]);
		expect(reading.lookupGaps(name)?.sort()).toEqual(["e/guide2.md", "e/guide3.md"]);
	});

	it("reports only the files missing a unique, readable lookup under a glob", async () => {
		writeFiles(repo, {
			"AGENTS.md": lines("# Root", "@a.md @b.md @c.md @d.md @e.md @f.md @unrelated.md"),
			"a.md": lines("# Rule", "# Other", "# More"),
			"b.md": lines("# Other"),
			"c.md": lines("# Rule", "# Other", "# Rule"),
			"d.md": lines("# Rule", "x".repeat(shownLimits.bytes)),
			"e.md": lines("# Rule", "## Rule"),
			"f.md": "x".repeat(standardsLimits.fileBytes + 1),
			"unrelated.md": "x".repeat(standardsLimits.fileBytes + 1),
		});
		const paths = ["src/file.ts"];
		const standards = await Standards.load(repo, sourceFor(repo, kind), paths);
		expect(standards.forFiles(paths, ["missing.md"]).lookupGaps("missing.md")).toBeUndefined();
		expect(standards.forFiles(paths, ["a.md"]).lookupGaps("a.md")).toEqual([]);
		expect(standards.forFiles(paths, ["?.md"]).lookupGaps("?.md")).toEqual(["f.md", "d.md"]);
		expect(standards.forFiles(paths, ["e.md#Rule"]).lookupGaps("e.md#Rule")).toEqual([]);
		expect(standards.forFiles(paths, ["?.md#Rule"]).lookupGaps("?.md#Rule")).toEqual([
			"f.md",
			"b.md",
			"c.md",
			"d.md",
		]);
	});

	it("is told of each by name and title, and carries the rest", async () => {
		const lens = await lensWith("standards:", "  name:", "    - docs/*.md", "    - AGENTS.md#Learnings");
		expect(lens.standards).toEqual({ name: ["docs/*.md", "AGENTS.md#Learnings"] });
		const loaded = await Standards.load(repo, sourceFor(repo, kind), ["packages/app/a.ts"]);
		const reading = loaded.forFiles(["packages/app/a.ts"], lens.standardNames());
		expect(reading.paths()).toEqual(["packages/app/AGENTS.md", "AGENTS.md"]);
		const told = lens.renderInstructions(
			reading.sections,
			"careful",
			[],
			(text, label) => `<${label}>${text}</${label}>`,
			kind === "worktree" ? "worktree" : "revision",
			undefined,
			true,
			reading.named,
		);
		const list = "- `docs/app.md`: App guide\n- `AGENTS.md#Learnings`: Learnings";
		expect(told.endsWith(kind === "worktree" ? `<standards>${list}</standards>` : list)).toBe(true);
		// Inside the section that the conventions lens is told holds its only rules.
		expect(told).toContain("\n### Standards to look up\n\n");
		expect(told).toContain("Run the gate.");
		expect(told).not.toContain("The table.");
		expect(told).not.toContain("A lesson");
	});

	it("reads one again by its text, and gives none once the text has moved or gone", async () => {
		const [named] = splitStandard({ path: "AGENTS.md", content: rules }, ["AGENTS.md#Learnings"]).named;
		const read = () => readNamedStandard(repo, sourceFor(repo, kind), named!);
		const line = rules.slice(0, rules.lastIndexOf("## Learnings")).split("\n").length;
		expect([named!.line, await read()]).toEqual([line, { content: learnings, line }]);
		// The page that fit when listed might no longer fit after an edit above it.
		writeFiles(repo, { "AGENTS.md": `Above.\n${rules}` });
		expect(await read()).toBeUndefined();
		writeFiles(repo, { "AGENTS.md": rules });
		const [whole] = splitStandard({ path: "AGENTS.md", content: rules }, ["AGENTS.md"]).named;
		expect(await readNamedStandard(repo, sourceFor(repo, kind), whole!)).toEqual({ content: rules, line: 1 });
		writeFiles(repo, { "AGENTS.md": rules.replace("Two.", "Three.") });
		expect(await read()).toBeUndefined();
		expect(await readNamedStandard(repo, sourceFor(repo, kind), { ...named!, path: "gone.md" })).toBeUndefined();
		expect(await readNamedStandard(join(repo, "gone"), sourceFor(repo, kind), named!)).toBeUndefined();
	});

	it("is told of them though it carries none, and of nothing when it names none", async () => {
		const lens = await lensWith("standards:", "  name: ['**']");
		const reading = (await Standards.load(repo, sourceFor(repo, kind), ["a.ts"])).forFiles(
			["a.ts"],
			lens.standardNames(),
		);
		expect(reading.sections).toEqual([]);
		const quote = (text: string) => text;
		expect(lens.renderInstructions([], "careful", [], quote, "revision", undefined, true, reading.named)).toContain(
			"- `AGENTS.md`: Root",
		);
		const plain = await lensWith();
		expect(plain.standards).toBe(true);
		expect(plain.standardNames()).toEqual([]);
		expect(plain.renderInstructions([section])).not.toContain("Standards to look up");
		expect(plain.renderInstructions([section]).endsWith("Run the gate.")).toBe(true);
	});

	it("is inherited by a lens that extends one, unless it lists its own", async () => {
		await lensWith("standards: { name: [AGENTS.md#Learnings] }");
		const nested = async (...own: string[]) => {
			writeFiles(repo, {
				"packages/app/.melian/lenses/house/LENS.md": lines("---", "name: house", "extends: house", ...own, "---"),
			});
			gitIn(repo, "add", "--all");
			gitIn(repo, "commit", "--quiet", "--allow-empty", "-m", "nested");
			const loaded = await Lens.load(repo, sourceFor(repo, kind), ["packages/app/a.ts"]);
			return loaded.find(({ name }) => name === "house")!.standardNames();
		};
		expect(await nested()).toEqual(["AGENTS.md#Learnings"]);
		expect(await nested("standards: { name: [docs/app.md] }")).toEqual(["docs/app.md"]);
	});

	it("refuses a field beside the names", async () => {
		const refused = lensWith("standards:", "  name: [AGENTS.md]", "  extra: true");
		await expect(refused).rejects.toMatchObject({ code: "unknownField", field: "standards.extra" });
	});

	it("refuses an empty list", async () => {
		await expect(lensWith("standards:", "  name: []")).rejects.toThrow(LensError);
	});

	it.each([
		["", "standards"],
		["#Code", "names no file"],
		["AGENTS.md#", "names no heading after its #"],
		["AGENTS.md# ", "names no heading after its #"],
		["!docs/a.md", "a name cannot leave files out"],
		["docs/{a}.md", "globs do not support braces"],
		[`docs/${"a".repeat(2_000)}`, "which is not a safe glob: the pattern compiles to more than"],
		["/docs/a.md", "no path from the repository's root"],
		["docs/../../a.md", "no path from the repository's root"],
		["/a\u001b[2J\nok.md", "names /a\\u001b[2J\\u000aok.md, which is no path"],
	])("refuses the name %j", async (name, problem) => {
		const refused = await lensWith("standards:", `  name: [${JSON.stringify(name)}]`).then(
			() => undefined,
			(error: unknown) => error,
		);
		expect(refused).toBeInstanceOf(LensError);
		expect((refused as LensError).message).toContain(problem);
		expect((refused as LensError).field).toBe("standards");
	});
});

describe("Melian's own conventions lens", () => {
	it("looks up the guidelines and AGENTS.md's process sections, and carries the rest", async () => {
		const root = join(import.meta.dirname, "../../..");
		const file = "packages/pipeline/src/review.ts";
		const lens = (await Lens.load(root, { kind: "worktree" }, [file])).find(({ name }) => name === "conventions")!;
		const reading = (await Standards.load(root, { kind: "worktree" }, [file])).forFiles([file], lens.standardNames());
		// A heading renamed in AGENTS.md would be carried again, at many times the cost, so its new name goes in the lens.
		for (const name of lens.standardNames().filter((each) => each.startsWith("AGENTS.md#")))
			expect(reading.named.map((each) => each.name)).toContain(name);
		expect(reading.named.map(({ path }) => path)).toContain("docs/guidelines/pipeline.md");
		const carried = reading.sections.map(({ content }) => content).join("\n");
		expect(carried).toContain("TSDoc only on exported package API");
		expect(carried).toContain("skips with `context.skip(reason)`");
		expect(carried).toContain("goes on `scripts/macos-tests.json`");
		expect(Buffer.byteLength(carried)).toBeLessThan(64 * 1024);
	});
});
