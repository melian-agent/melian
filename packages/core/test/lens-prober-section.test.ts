import { Lens, LensError, lensLimits, parseLensFile } from "@melian-agent/core";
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

const front = ["name: x", "description: X.", "rules:", "  - id: r", "    description: R."];

function parsed(body: string): ReturnType<typeof parseLensFile> {
	return parseLensFile("x/LENS.md", lines("---", ...front, "---", body));
}

describe("a lens file's section for the prober", () => {
	it("is the text under its heading up to the next heading of its depth or above, and the body keeps it", () => {
		const body = lines(
			"Read the change.",
			"",
			"## For the prober",
			"",
			"Run one test with `node run.mjs`.",
			"",
			"### Fixtures",
			"",
			"Build them under TMPDIR.",
			"",
			"## Reporting",
			"",
			"Report under r.",
		);
		const { prober, body: whole } = parsed(body);
		expect(prober).toBe(
			lines("Run one test with `node run.mjs`.", "", "### Fixtures", "", "Build them under TMPDIR.").trim(),
		);
		expect(whole).toBe(body.trim());
	});

	it("runs to the end of the file when no heading follows, and ends at a top-level heading", () => {
		expect(parsed(lines("## For the prober", "", "Last words.")).prober).toBe("Last words.");
		expect(parsed(lines("## For the prober", "", "Before.", "", "# Next", "", "After.")).prober).toBe("Before.");
	});

	it("is absent without the heading, with a heading that only resembles it, and in a code fence", () => {
		expect(Object.keys(parsed("Read the change."))).toEqual(["frontMatter", "body"]);
		for (const heading of [
			"## for the prober",
			"## For the prober:",
			"# For the prober",
			"### For the prober",
			"## `For the prober`",
			"## For the prober*now*",
		])
			expect(parsed(lines(heading, "", "Text.")), heading).not.toHaveProperty("prober");
		expect(parsed(lines("```md", "## For the prober", "", "Text.", "```"))).not.toHaveProperty("prober");
	});

	it("is absent when the heading has nothing under it", () => {
		expect(parsed(lines("## For the prober", "", "## Next", "", "Text."))).not.toHaveProperty("prober");
	});

	it("is refused when a file has the heading twice", () => {
		const twice = () => parsed(lines("## For the prober", "", "One.", "", "## For the prober", "", "Two."));
		expect(twice).toThrow(LensError);
		expect(twice).toThrow(expect.objectContaining({ code: "invalidValue", file: "x/LENS.md" }));
		expect(twice).toThrow(/"## For the prober" twice/);
	});

	it.each(["*_", "> "])("is found in a body of %j repeated to the size bound, in a moment", (unit) => {
		const filler = unit.repeat(Math.floor((lensLimits.fileBytes - 200) / unit.length));
		const started = performance.now();
		expect(parsed(lines("## For the prober", "", "Run it.", "", "## Next", "", filler)).prober).toBe("Run it.");
		expect(performance.now() - started).toBeLessThan(1_500);
	});
});

describe.each(sourceKinds)("a loaded lens's section for the prober, from the %s", (kind) => {
	let repo: string;

	beforeEach(() => {
		for (const [key, value] of Object.entries(isolatedGitEnv)) vi.stubEnv(key, value);
		repo = temporaryDirectory();
		gitIn(repo, "init", "--quiet", "--initial-branch=main");
		writeFiles(repo, { "src/index.ts": lines("export {};") });
	});

	afterEach(() => {
		vi.unstubAllEnvs();
		removeDirectory(repo);
	});

	const extending = (name: string, base: string, body: string) =>
		lines("---", `name: ${name}`, `extends: ${base}`, "---", body);

	it("is absent from every built-in lens, so a lens extending one gets only its repository's text", async () => {
		writeFiles(repo, {
			".melian/lenses/probes/LENS.md": extending(
				"probes",
				"trust-boundary",
				lines("Probe it.", "", "## For the prober", "", "Mine."),
			),
		});
		const lenses = await Lens.load(repo, sourceFor(repo, kind), []);
		for (const lens of lenses.filter((lens) => lens.name !== "probes"))
			expect(lens.toJSON(), lens.name).not.toHaveProperty("prober");
		const probes = lenses.find((lens) => lens.name === "probes")!;
		expect(probes.prober).toBe("Mine.");
		expect(probes.toJSON().prober).toBe("Mine.");
		expect(Lens.from(probes.toJSON()).prober).toBe("Mine.");
	});

	it("joins each file's section in chain order, the file extended first", async () => {
		writeFiles(repo, {
			".melian/lenses/first/LENS.md": extending("first", "trust-boundary", lines("## For the prober", "", "First.")),
			".melian/lenses/second/LENS.md": extending("second", "first", lines("## For the prober", "", "Second.")),
		});
		const lenses = await Lens.load(repo, sourceFor(repo, kind), []);
		expect(lenses.find((lens) => lens.name === "second")!.prober).toBe("First.\n\nSecond.");
	});

	it("is kept whole by a lens extending one with a section and writing none, or an empty one, of its own", async () => {
		writeFiles(repo, {
			".melian/lenses/first/LENS.md": extending("first", "trust-boundary", lines("## For the prober", "", "First.")),
			".melian/lenses/quiet/LENS.md": extending("quiet", "first", "Read it."),
			".melian/lenses/void/LENS.md": extending(
				"void",
				"first",
				lines("## For the prober", "", "## Next", "", "Text."),
			),
		});
		const lenses = await Lens.load(repo, sourceFor(repo, kind), []);
		for (const name of ["quiet", "void"]) {
			const lens = lenses.find((lens) => lens.name === name)!;
			expect(lens.prober, name).toBe("First.");
			expect(Lens.from(lens.toJSON()).prober, name).toBe("First.");
		}
	});

	it("is left out of the fields of a lens without one, so its version is the one it had", async () => {
		writeFiles(repo, { ".melian/lenses/probes/LENS.md": extending("probes", "trust-boundary", "Probe it.") });
		const lenses = await Lens.load(repo, sourceFor(repo, kind), []);
		expect(Object.keys(lenses.find((lens) => lens.name === "probes")!.toJSON())).not.toContain("prober");
	});
});
