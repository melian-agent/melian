import { createHash } from "node:crypto";
import { join } from "node:path";
import { Lens, LensError, Standards, StandardsReading, splitStandard, standardsLimits } from "@melian-agent/core";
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

	it("takes a last section to the end, a repeated heading each time, and one inside another once", () => {
		const text = "## B\n\nb\n\n## A\n\none\n\n### B\n\ninner\n\n## A\n\ntwo";
		const { carried, named } = splitStandard({ path: "a.md", content: text }, ["a.md#A", "a.md#B"]);
		expect(named.map(({ content }) => content)).toEqual([
			"## B\n\nb\n\n",
			"## A\n\none\n\n### B\n\ninner\n\n",
			"## A\n\ntwo",
		]);
		expect(carried!.content).toBe("");
	});

	it("carries the text of a heading the file does not have", () => {
		expect(splitStandard(section, ["AGENTS.md#Lessons"])).toEqual({ carried: section, named: [] });
	});
});

describe("a reading with names", () => {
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
		expect(told).toContain("## Standards to look up\n\n");
		expect(told).toContain("Run the gate.");
		expect(told).not.toContain("The table.");
		expect(told).not.toContain("A lesson");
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
	});

	it.each([
		["", "standards"],
		["#Code", "names no file"],
		["AGENTS.md#", "names no heading after its #"],
		["AGENTS.md# ", "names no heading after its #"],
		["!docs/a.md", "a name cannot leave files out"],
		["/docs/a.md", "no path from the repository's root"],
		["docs/../../a.md", "no path from the repository's root"],
	])("refuses the name %j", async (name, problem) => {
		const refused = await lensWith("standards:", `  name: [${JSON.stringify(name)}]`).then(
			() => undefined,
			(error: unknown) => error,
		);
		expect(refused).toBeInstanceOf(LensError);
		expect((refused as LensError).message).toContain(problem);
	});
});
