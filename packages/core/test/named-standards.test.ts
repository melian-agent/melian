import { createHash } from "node:crypto";
import { join } from "node:path";
import {
	Lens,
	LensError,
	readNamedStandard,
	Standards,
	StandardsReading,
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
			named: [{ name: "AGENTS.md", path: "AGENTS.md", title: "Root", content: rules, digest: digest(rules) }],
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
				content: learnings,
				digest: digest(learnings),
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

	it("carries each section of a heading the file has twice, since one name could give only one of them", () => {
		const text = "## API\n\n### Rules\n\none\n\n## DB\n\n### Rules\n\ntwo\n\n## Notes\n\nn\n";
		const { carried, named } = splitStandard({ path: "a.md", content: text }, ["a.md#Rules", "a.md#Notes"]);
		expect(named.map(({ name }) => name)).toEqual(["a.md#Notes"]);
		expect(carried!.content).toBe(text.slice(0, text.indexOf("## Notes")));
	});

	it("carries a file with # in its path, which a section of another file could share its name with", () => {
		const content = "# Whole\n\n## Rules\n\nr\n";
		const section = { path: "a.md#Rules", content };
		expect(splitStandard(section, ["*"])).toEqual({ carried: section, named: [] });
		expect(splitStandard({ path: "a.md", content }, ["*#Rules"]).named.map(({ name }) => name)).toEqual([
			"a.md#Rules",
		]);
	});

	it("carries text whose name read_standards could not be asked for as it is listed", () => {
		// A tool call holds 8 KiB, so a name at the bound can be asked for whatever its letters.
		const longest = "x".repeat(1_000 - "a.md#".length);
		const split = (heading: string, path = "a.md") =>
			splitStandard({ path, content: `## ${heading}\n\nr\n` }, [`*#${heading}`]).named.map(({ name }) => name);
		expect(split(longest)).toEqual([`a.md#${longest}`]);
		expect(split(`${longest}x`)).toEqual([]);
		expect(split("a\u202eb")).toEqual([]);
		const whole = (path: string) => splitStandard({ path, content: "r" }, ["*"]).named.length;
		expect([whole("a".repeat(1_000)), whole("a".repeat(1_001)), whole("a\u0007.md")]).toEqual([1, 0, 0]);
	});

	it("names a section by its heading's text, without its markup, and lists a long title cut", () => {
		const { named } = splitStandard({ path: "a.md", content: "## API *Rules* for `x`\n\nr\n" }, [
			"a.md#API Rules for x",
		]);
		expect(named).toMatchObject([{ name: "a.md#API Rules for x", title: "API Rules for x" }]);
		const title = (length: number) =>
			splitStandard({ path: "a.md", content: `# ${"t".repeat(length)}\n` }, ["a.md"]).named[0]!.title;
		expect([title(200), title(201)]).toEqual(["t".repeat(200), `${"t".repeat(200)}\u2026`]);
	});

	it("splits the largest file of nothing but headings without comparing each with each", () => {
		const content = "# x\n".repeat(standardsLimits.fileBytes / 4);
		const started = performance.now();
		expect(splitStandard({ path: "a.md", content }, ["a.md#x"]).carried!.content).toBe(content);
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
		const big = { path: "docs/big.md", content: "x".repeat(standardsLimits.totalBytes) };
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
		expect(await read()).toBe(learnings);
		const [whole] = splitStandard({ path: "AGENTS.md", content: rules }, ["AGENTS.md"]).named;
		expect(await readNamedStandard(repo, sourceFor(repo, kind), whole!)).toBe(rules);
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
