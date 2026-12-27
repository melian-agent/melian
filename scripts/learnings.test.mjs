import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

// An entry's symptom is its first sentence; a full stop inside a code span ends nothing.
const symptomOf = (entry) =>
	entry
		.replace(/`[^`]*`/g, (span) => span.replaceAll(".", "\0"))
		.split(/\.(?:\s|$)/, 1)[0]
		.replaceAll("\0", ".");

describe("the learnings", () => {
	const entries = read("docs/learnings.md")
		.split(/^## /m)
		.slice(1)
		.map((section) => section.split(/\n+/, 2));
	const listed = read("AGENTS.md").split("\nThe symptoms:\n\n")[1].trimEnd().split("\n");

	it("are numbered in order, so a number keeps naming one entry", () => {
		expect(entries.map(([number]) => number)).toEqual(entries.map((_, index) => `${index + 1}`));
	});

	it("each have their symptom, by number, in AGENTS.md", () => {
		// The two files sit in different folders, so a link within the repository differs by its prefix alone.
		const line = ([number, text]) => `${number}. ${symptomOf(text)}`.replace(/\]\((?!https?:)/g, "](docs/");
		expect(listed).toEqual(entries.map(line));
	});

	it("draw a policy notice when they change, as AGENTS.md does", () => {
		expect(parse(read("melian.yaml")).guardrails["policy-change-review"].files).toContain("docs/learnings.md");
	});
});
