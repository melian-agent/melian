import { Changeset, ChangesetError, capSnippet, Finding, maxPathBytes, maxSnippetBytes } from "@melian-agent/core";
import { afterEach, describe, expect, it } from "vitest";
import { wasCut } from "../src/findings.ts";
import { evalInput } from "./fixtures/findings.ts";
import { gitIn, rejection, removeDirectory, temporaryDirectory, writeFiles } from "./fixtures/repo.ts";

const marker = " [cut at 2 KiB]";
// The bytes a snippet takes between its quotes in a stored record.
const stored = (text: string) => Buffer.byteLength(JSON.stringify(text)) - 2;

describe("the bound on a stored snippet", () => {
	it.each([
		["plain characters", "a", 1],
		["quotes", '"', 2],
		["control characters", "\u0001", 6],
		["accented characters", "é", 2],
		["characters outside the basic plane", "\u{1f600}", 4],
	])("measures %s as the store writes them, keeping the bound whole and cutting past it", (_, character, bytes) => {
		const most = Math.floor(maxSnippetBytes / bytes);
		const whole = character.repeat(most);
		expect(capSnippet(whole)).toBe(whole);
		const cut = capSnippet(character.repeat(most + 1));
		expect(cut).toBe(`${character.repeat(Math.floor((maxSnippetBytes - marker.length) / bytes))}${marker}`);
		expect(stored(cut)).toBeLessThanOrEqual(maxSnippetBytes);
		expect(wasCut(cut)).toBe(true);
	});

	it("gives a finding's own text without the mark of a cut, and none for a finding with no snippet", () => {
		const text = (snippet: string | undefined) =>
			Finding.create({ ...evalInput, snippet, discriminator: "one" }).reportedText();
		expect(text("a()")).toBe("a()");
		expect(text("a".repeat(maxSnippetBytes + 1))).toBe("a".repeat(maxSnippetBytes - marker.length));
		expect(text(undefined)).toBe("");
	});

	it("gives the text of the base lines a finding blames, without the mark of a cut, and of no other lines it cites", () => {
		const long = "a".repeat(maxSnippetBytes + 1);
		const at = (snippet: string, role: "cause" | "context", revision: "base" | "head") => ({
			...{ file: "a.ts", startLine: 1, endLine: 1, snippet, role, revision },
		});
		const evidence = [
			at("gone()", "cause", "base"),
			at("kept()", "cause", "head"),
			at("near()", "context", "base"),
			at(capSnippet(long), "cause", "base"),
		];
		const given = (more: object) => Finding.create({ ...evalInput, discriminator: "one", ...more }).deletedTexts();
		expect(given({ evidence })).toEqual(["gone()", "a".repeat(maxSnippetBytes - marker.length)]);
		expect(given({})).toEqual([]);
	});

	it("never cuts a character in two", () => {
		const cut = capSnippet(`${"a".repeat(maxSnippetBytes - marker.length - 1)}\u{1f600}${"a".repeat(marker.length)}`);
		expect(cut).toBe(`${"a".repeat(maxSnippetBytes - marker.length - 1)}${marker}`);
		expect(wasCut(cut)).toBe(true);
	});

	it("knows a snippet an older Melian cut by its UTF-8, and one that only ends as a cut does", () => {
		const older = `${'"'.repeat(maxSnippetBytes - marker.length)}${marker}`;
		expect(Buffer.byteLength(older)).toBe(maxSnippetBytes);
		expect(wasCut(older)).toBe(true);
		expect(wasCut(`a line${marker}`)).toBe(false);
		// A cut before a character of six bytes can leave five of the bound unused, and no cut leaves six.
		const ending = (bytes: number) => `${"a".repeat(bytes - marker.length)}${marker}`;
		expect(wasCut(ending(maxSnippetBytes - 5))).toBe(true);
		expect(wasCut(ending(maxSnippetBytes - 6))).toBe(false);
	});

	it("gives a finding the ID of its whole snippet", () => {
		const snippet = "\u0001".repeat(maxSnippetBytes);
		const finding = Finding.create({ ...evalInput, snippet });
		expect(finding.locations[0]!.physicalLocation.region.snippet!.text).toBe(capSnippet(snippet));
		expect(finding.id).not.toBe(Finding.create({ ...evalInput, snippet: capSnippet(snippet) }).id);
		expect(finding.id).toBe(Finding.create({ ...evalInput, snippet }).id);
	});
});

describe("the bound on a changed file's path", () => {
	let repo = "";
	afterEach(() => removeDirectory(repo));

	// Git holds a path no file system would, so each tree is written through the index, with no checkout.
	function range(base: readonly string[], head: readonly string[]): string {
		repo = temporaryDirectory();
		gitIn(repo, "init", "--quiet");
		const commit = (paths: readonly string[], ...parents: string[]) => {
			gitIn(repo, "read-tree", "--empty");
			for (const path of paths) {
				writeFiles(repo, { blob: "export const a = 1;\nexport const b = 2;\nexport const c = 3;\n" });
				const blob = gitIn(repo, "hash-object", "-w", "blob");
				gitIn(repo, "update-index", "--add", "--cacheinfo", `100644,${blob},${path}`);
			}
			return gitIn(
				repo,
				"commit-tree",
				gitIn(repo, "write-tree"),
				"-m",
				"c",
				...parents.flatMap((each) => ["-p", each]),
			);
		};
		const from = commit(base);
		return `${from}..${commit(head, from)}`;
	}

	const resolved = async ([base, head]: [string[], string[]]) => {
		const spec = range(base, head);
		return await Changeset.resolve(repo, spec);
	};

	// `bytes` of UTF-8, in folders no name of which passes a file system's 255 bytes.
	const long = (bytes: number, end = "a") => {
		const folders = `${"d".repeat(99)}/`.repeat(Math.floor((bytes - 1) / 100));
		return `${folders}${end.repeat((bytes - folders.length) / Buffer.byteLength(end))}`;
	};

	it.each([
		["added", (path: string) => [["a.ts"], ["a.ts", path]]],
		["deleted", (path: string) => [["a.ts", path], ["a.ts"]]],
		["renamed from", (path: string) => [[path], ["b.ts"]]],
	])("reviews a change with a path of exactly the bound %s, and refuses one byte more", async (_, trees) => {
		const at = trees(long(maxPathBytes)) as [string[], string[]];
		await expect(resolved(at)).resolves.toBeInstanceOf(Changeset);
		removeDirectory(repo);
		const over = trees(long(maxPathBytes + 1)) as [string[], string[]];
		const error = await rejection(resolved(over), ChangesetError);
		expect(error.code).toBe("pathTooLong");
		expect(error.paths).toEqual([]);
		expect(error.message).toBe(
			`Melian does not review a change that names a file by a path over ${maxPathBytes} bytes as Melian stores it, since its findings could not be stored; the longest here is ${maxPathBytes + 1} bytes`,
		);
	});

	it("counts a path's bytes as the store writes them, where a quote takes two", async () => {
		const quoted = (over: string) => `${"d".repeat(99)}/${'"'.repeat(100)}/${'"'.repeat(105)}${over}`;
		await expect(resolved([["a.ts"], ["a.ts", quoted("a")]])).resolves.toBeInstanceOf(Changeset);
		removeDirectory(repo);
		const error = await rejection(resolved([["a.ts"], ["a.ts", quoted("aa")]]), ChangesetError);
		expect(error.code).toBe("pathTooLong");
		expect(error.message).toMatch(new RegExp(`the longest here is ${maxPathBytes + 1} bytes$`));
	});

	it("counts bytes and not characters, and names the longest", async () => {
		const accented = long(maxPathBytes + 100, "é");
		expect(accented.length).toBeLessThan(maxPathBytes + 100);
		const trees: [string[], string[]] = [["a.ts"], ["a.ts", long(maxPathBytes + 1), accented]];
		const error = await rejection(resolved(trees), ChangesetError);
		expect(error.message).toMatch(new RegExp(`the longest here is ${maxPathBytes + 100} bytes$`));
	});
});
