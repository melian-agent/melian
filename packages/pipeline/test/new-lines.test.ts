import { Changeset, TreeEntries } from "@melian-agent/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OwedRow } from "../src/change-lenses.ts";
import { NewLines } from "../src/new-lines.ts";
import { baseAndHead, commit, gitIn, removeRepository } from "./fixtures/repo.ts";

const lens = { name: "correctness", version: "1" };
const lines = (edit: Record<number, string> = {}, count = 30) =>
	`${Array.from({ length: count }, (_, index) => edit[index + 1] ?? `line ${index + 1}`).join("\n")}\n`;

let repo: string;
afterEach(() => removeRepository(repo));

// The step chosen for `path`, once its lens has read it at each of `commits`.
async function step(commits: readonly string[], path = "a.ts") {
	const changeset = await Changeset.resolve(repo, "main...feature");
	const read = await Promise.all(
		commits.map(async (commit) => {
			const entry = (await TreeEntries.at(repo, commit, [path]).catch(() => undefined))?.get(path);
			return { commit, head: { mode: entry?.mode ?? "100644", oid: entry?.oid ?? "0".repeat(40) } };
		}),
	);
	// A row for a file its lens never read stands beside it.
	const row = { lens: lens.name, version: lens.version, owed: true };
	const rows: OwedRow[] = [
		{ ...row, key: "never.ts" },
		{ ...row, key: path, read },
	];
	const news = await NewLines.read(changeset, rows);
	expect(news.of({ ...lens, version: "2" }, [path])).toEqual([]);
	expect(news.of(lens, ["never.ts"])).toEqual([]);
	return { step: news.of(lens, [path])[0], read, news };
}
const head = () => gitIn(repo, "rev-parse", "feature");
const added = (each: Awaited<ReturnType<typeof step>>["step"]) =>
	each?.file.hunks.flatMap(({ rows, changes }) => (rows ?? changes ?? "").split("\n"));

describe("NewLines", () => {
	it("takes the lines since the version read, with that version's entry", async () => {
		repo = baseAndHead({ "b.ts": "b\n" }, { "a.ts": lines() });
		const first = head();
		commit(repo, { "a.ts": lines({ 9: "nine" }) });
		const { step: chosen, read } = await step([first]);
		expect(added(chosen)).toEqual(["-line 9", "+nine"]);
		expect(chosen!.since).toEqual(read[0]!.head);
	});

	it("takes its own file's lines, among others that changed", async () => {
		repo = baseAndHead({ "b.ts": "b\n" }, { "a.ts": lines(), "z.ts": lines().replaceAll("line", "row") });
		const first = head();
		commit(repo, { "a.ts": lines({ 9: "nine" }), "z.ts": lines({ 7: "seven" }).replaceAll("line", "row") });
		expect(added((await step([first], "z.ts")).step)).toEqual(["-row 7", "+seven"]);
	});

	it("lets any other failure of git's escape", async () => {
		repo = baseAndHead({ "b.ts": "b\n" }, { "a.ts": lines() });
		const first = head();
		commit(repo, { "a.ts": lines({ 9: "nine" }) });
		const changeset = await Changeset.resolve(repo, "main...feature");
		const read = [{ commit: first, head: { mode: "100644", oid: "0".repeat(40) } }];
		vi.spyOn(Changeset, "resolve").mockRejectedValue(new TypeError("broken"));
		try {
			await expect(
				NewLines.read(changeset, [{ key: "a.ts", lens: "correctness", version: "1", owed: true, read }]),
			).rejects.toThrow("broken");
		} finally {
			vi.restoreAllMocks();
		}
	});

	it("takes the fewest lines, whatever order the versions come in", async () => {
		repo = baseAndHead({ "b.ts": "b\n" }, { "a.ts": lines() });
		const first = head();
		commit(repo, { "a.ts": lines({ 9: "nine" }) });
		const second = head();
		commit(repo, { "a.ts": lines({ 9: "nine", 20: "twenty" }) });
		for (const commits of [
			[first, second],
			[second, first],
		])
			expect(added((await step(commits)).step)).toEqual(["-line 20", "+twenty"]);
	});

	it("leaves out a file whose whole diff is as short, and takes one a line shorter", async () => {
		// The whole diff is a header, one line removed and one added, and so is the step.
		repo = baseAndHead({ "a.ts": lines() }, { "a.ts": lines({ 9: "nine" }) });
		const first = head();
		commit(repo, { "a.ts": lines({ 9: "neuf" }) });
		expect((await step([first])).step).toBeUndefined();
		const second = head();
		commit(repo, { "a.ts": lines({ 9: "neuf", 10: "dix" }) });
		expect(added((await step([second])).step)).toEqual(["-line 10", "+dix"]);
	});

	it("leaves out a version git no longer holds, and takes another it does", async () => {
		repo = baseAndHead({ "b.ts": "b\n" }, { "a.ts": lines() });
		const first = head();
		commit(repo, { "a.ts": lines({ 9: "nine" }) });
		expect((await step(["1".repeat(40)])).step).toBeUndefined();
		expect(added((await step(["1".repeat(40), first])).step)).toEqual(["-line 9", "+nine"]);
	});

	it("leaves out a file whose mode changed, one with nothing new, a binary one and one that is gone", async () => {
		repo = baseAndHead({ "gone.ts": "gone\n" }, { "a.ts": lines(), "b.bin": "\u0000one", "gone.ts": "going\n" });
		const first = head();
		expect((await step([first])).step).toBeUndefined();
		commit(repo, { "a.ts": lines({ 9: "nine" }), "b.bin": "\u0000two" });
		gitIn(repo, "update-index", "--chmod=+x", "a.ts");
		gitIn(repo, "rm", "--quiet", "--cached", "gone.ts");
		gitIn(repo, "commit", "--quiet", "-m", "modes");
		expect((await step([first])).step).toBeUndefined();
		expect((await step([first], "b.bin")).step).toBeUndefined();
		expect((await step([first], "gone.ts")).step).toBeUndefined();
	});

	it("gives the functions around the new lines alone", async () => {
		const body = (second: string) =>
			`export function one() {\n\treturn 1;\n}\n\nexport function two() {\n\treturn ${second};\n}\n${lines({}, 20).replaceAll("line", "// line")}`;
		repo = baseAndHead({ "b.ts": "b\n" }, { "a.ts": body("2") });
		const first = head();
		commit(repo, { "a.ts": body("3") });
		const { news } = await step([first]);
		const [around, ...rest] = await news.functions(lens, ["a.ts", "a.ts"]);
		expect(rest).toEqual([]);
		expect(around!.paths).toEqual(["a.ts"]);
		expect(around!.functions.functions.map(({ name }) => name)).toEqual(["two"]);
		// Parsed once, however many lenses ask.
		expect((await news.functions(lens, ["a.ts"]))[0]!.functions).toBe(around!.functions);
	});
});
