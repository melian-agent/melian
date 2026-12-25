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

function parsed(prober: string[], body = "Read the change."): ReturnType<typeof parseLensFile> {
	return parseLensFile("x/LENS.md", lines("---", ...front, ...prober, "---", body));
}

describe("a lens file's text for the prober", () => {
	it("is its front matter's `prober` value, trimmed, kept out of the front matter and the body", () => {
		const file = parsed([
			"prober: |",
			"  Run one test with `node run.mjs`.",
			"",
			"  Build fixtures under TMPDIR.",
			"",
		]);
		expect(file.prober).toBe("Run one test with `node run.mjs`.\n\nBuild fixtures under TMPDIR.");
		expect(file.frontMatter).not.toHaveProperty("prober");
		expect(file.body).toBe("Read the change.");
	});

	it("is absent without the key, when its value is only white space, and from a heading in the body", () => {
		expect(Object.keys(parsed([]))).toEqual(["frontMatter", "body"]);
		expect(parsed(['prober: " "'])).not.toHaveProperty("prober");
		expect(parsed([], lines("## For the prober", "", "Text."))).not.toHaveProperty("prober");
	});

	it("is refused when it is not text", () => {
		for (const value of ['""', "1", "[a]", "{ a: b }"]) {
			const refused = () => parsed([`prober: ${value}`]);
			expect(refused, value).toThrow(expect.objectContaining({ code: "invalidValue", field: "prober" }));
		}
	});

	it("is taken up to its byte bound, counted in bytes, and refused one byte past it", () => {
		const atBound = "é".repeat(lensLimits.proberBytes / 2);
		expect(parsed([`prober: ${atBound}`]).prober).toBe(atBound);
		const past = () => parsed([`prober: ${atBound}a`]);
		expect(past).toThrow(LensError);
		expect(past).toThrow(expect.objectContaining({ code: "invalidValue", file: "x/LENS.md", field: "prober" }));
		expect(past).toThrow(`x/LENS.md: "prober" is over ${lensLimits.proberBytes} bytes`);
	});

	it("is taken at 8,192 bytes and refused at 8,193, white space it trims away included", () => {
		expect(parsed([`prober: ${"a".repeat(8192)}`]).prober).toHaveLength(8192);
		const refused = expect.objectContaining({ code: "invalidValue", field: "prober" });
		expect(() => parsed([`prober: ${"a".repeat(8193)}`])).toThrow(refused);
		expect(() => parsed([`prober: ${JSON.stringify(`x${" ".repeat(8192)}`)}`])).toThrow(refused);
	});
});

describe.each(sourceKinds)("a loaded lens's text for the prober, from the %s", (kind) => {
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

	const extending = (name: string, base: string, prober?: string) =>
		lines(
			"---",
			`name: ${name}`,
			`extends: ${base}`,
			...(prober === undefined ? [] : [`prober: ${JSON.stringify(prober)}`]),
			"---",
			"Read it.",
		);

	it("is absent from every built-in lens, so a lens extending one gets only its repository's text", async () => {
		writeFiles(repo, { ".melian/lenses/probes/LENS.md": extending("probes", "trust-boundary", "Mine.") });
		const lenses = await Lens.load(repo, sourceFor(repo, kind), []);
		for (const lens of lenses.filter((lens) => lens.name !== "probes"))
			expect(lens.toJSON(), lens.name).not.toHaveProperty("prober");
		const probes = lenses.find((lens) => lens.name === "probes")!;
		expect(probes.prober).toBe("Mine.");
		expect(probes.toJSON().prober).toBe("Mine.");
		expect(Lens.from(probes.toJSON()).prober).toBe("Mine.");
	});

	it("joins each file's text in chain order, the file extended first", async () => {
		writeFiles(repo, {
			".melian/lenses/first/LENS.md": extending("first", "trust-boundary", "First."),
			".melian/lenses/second/LENS.md": extending("second", "first", "Second."),
		});
		const lenses = await Lens.load(repo, sourceFor(repo, kind), []);
		expect(lenses.find((lens) => lens.name === "second")!.prober).toBe("First.\n\nSecond.");
	});

	it("is kept whole by a lens extending one with text and writing none, or only white space, of its own", async () => {
		writeFiles(repo, {
			".melian/lenses/first/LENS.md": extending("first", "trust-boundary", "First."),
			".melian/lenses/quiet/LENS.md": extending("quiet", "first"),
			".melian/lenses/void/LENS.md": extending("void", "first", " "),
		});
		const lenses = await Lens.load(repo, sourceFor(repo, kind), []);
		for (const name of ["quiet", "void"]) {
			const lens = lenses.find((lens) => lens.name === name)!;
			expect(lens.prober, name).toBe("First.");
			expect(Lens.from(lens.toJSON()).prober, name).toBe("First.");
		}
	});

	it("is left out of the fields of a lens without one, so its version is the one it had", async () => {
		writeFiles(repo, { ".melian/lenses/probes/LENS.md": extending("probes", "trust-boundary") });
		const lenses = await Lens.load(repo, sourceFor(repo, kind), []);
		expect(Object.keys(lenses.find((lens) => lens.name === "probes")!.toJSON())).not.toContain("prober");
	});
});
