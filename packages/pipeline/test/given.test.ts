import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Given, maxGivenBytes } from "../src/given.ts";
import { diffGiven } from "../src/lens-tools.ts";
import { baseAndHead, gitIn, lines, removeRepository } from "./fixtures/repo.ts";

let repo: string;
let base: string;
let head: string;
beforeEach(() => {
	repo = baseAndHead(
		{ "a.ts": lines("one"), "b.ts": lines("same"), "z.ts": lines("last") },
		{ "a.ts": lines("two"), "copy.ts": lines("same") },
	);
	base = gitIn(repo, "rev-parse", "main");
	head = gitIn(repo, "rev-parse", "feature");
});
afterEach(() => removeRepository(repo));

const oid = (path: string, commit = head) => gitIn(repo, "rev-parse", `${commit}:${path}`);
const at = "a".repeat(40);
// A path whose entry costs `bytes`: its text, two quotes and the 96 the list counts for each entry.
const costing = (bytes: number, letter = "p") => letter.repeat(bytes - 98);

describe("the contents a lens run was given", () => {
	it("names each content once, by path then object ID, whichever commit it was read at", async () => {
		const given = Given.of({ [head]: ["b.ts", "a.ts", "copy.ts"] }, { [base]: ["z.ts", "b.ts", "a.ts"] });
		const [first, second] = [oid("a.ts"), oid("a.ts", base)].sort();
		expect(await given.contents(repo)).toEqual([
			{ path: "a.ts", oid: first },
			{ path: "a.ts", oid: second },
			{ path: "b.ts", oid: oid("b.ts") },
			{ path: "copy.ts", oid: oid("copy.ts") },
			{ path: "z.ts", oid: oid("z.ts") },
		]);
	});

	it("names nothing for a run given nothing", async () => {
		expect(await Given.from({ at: {} }).contents(repo)).toEqual([]);
	});

	it("is short when git holds no entry for a path on it", async () => {
		expect(await Given.of({ [head]: ["a.ts", "gone.ts"] }).contents(repo)).toBeNull();
	});

	it("leaves out a submodule, whose entry names a commit, and is not short for it", async () => {
		gitIn(repo, "update-index", "--add", "--cacheinfo", `160000,${base},vendor`);
		gitIn(repo, "commit", "--quiet", "-m", "submodule");
		const at = gitIn(repo, "rev-parse", "HEAD");
		expect(await Given.of({ [at]: ["a.ts", "vendor"] }).contents(repo)).toEqual([{ path: "a.ts", oid: oid("a.ts") }]);
	});

	it("is short for a conversation that stored no list", async () => {
		expect(await Given.from(undefined).contents(repo)).toBeNull();
	});

	it("stores what it holds, and reads it back the same", async () => {
		const given = Given.of({ [head]: ["a.ts"] }, { [head]: ["a.ts", "b.ts"], [base]: ["z.ts"] });
		expect(given.toJSON()).toEqual({ at: { [head]: ["a.ts", "b.ts"], [base]: ["z.ts"] } });
		expect(Given.from(given.toJSON()).toJSON()).toEqual(given.toJSON());
	});

	it("keeps what it can name beside something no commit holds, and is short", async () => {
		const given = Given.of("unknown", { [head]: ["a.ts"] });
		expect(given.toJSON()).toEqual({ at: { [head]: ["a.ts"] }, cut: true });
		expect(await Given.from(given.toJSON()).contents(repo)).toBeNull();
	});

	it("takes paths up to its byte limit exactly, and is short one byte past it", () => {
		const half = maxGivenBytes / 2;
		expect(Given.of({ [at]: [costing(half), costing(half, "q")] }).toJSON()).toEqual({
			at: { [at]: [costing(half), costing(half, "q")] },
		});
		expect(Given.of({ [at]: [costing(half), costing(half + 1, "q")] }).toJSON()).toEqual({
			at: { [at]: [costing(half)] },
			cut: true,
		});
	});

	it("counts a path's bytes as the record writes them, and one named twice once", () => {
		const half = maxGivenBytes / 2;
		// Two bytes in UTF-8 for each letter.
		const wide = "\u00e9".repeat((half - 98) / 2);
		expect(Given.of({ [at]: [wide, wide, costing(half)] }).toJSON()).toEqual({ at: { [at]: [wide, costing(half)] } });
		expect(Given.of({ [at]: [wide, costing(half + 1)] }).toJSON().cut).toBe(true);
	});

	it("joins the lists of several conversations, and is short when any one is", () => {
		const one = { at: { [head]: ["a.ts"] } };
		const two = { at: { [head]: ["b.ts"], [base]: ["a.ts"] } };
		expect(Given.union([one, two]).toJSON()).toEqual({ at: { [head]: ["a.ts", "b.ts"], [base]: ["a.ts"] } });
		expect(Given.union([one, { ...two, cut: true }]).toJSON().cut).toBe(true);
		expect(Given.union([one, "unknown"]).toJSON()).toEqual({ ...one, cut: true });
	});
});

it("names each side a file's diff shows, the base's by its old name, and neither side of a binary file", () => {
	const file = (path: string, status: "added" | "deleted" | "modified" | "renamed", more = {}) => ({
		path,
		status,
		binary: false,
		...more,
	});
	expect(
		diffGiven({ base: "b", head: "h" }, [
			file("edited.ts", "modified"),
			file("new.ts", "added"),
			file("gone.ts", "deleted"),
			file("moved.ts", "renamed", { oldPath: "was.ts" }),
			file("logo.png", "modified", { binary: true }),
		]),
	).toEqual({ b: ["edited.ts", "gone.ts", "was.ts"], h: ["edited.ts", "new.ts", "moved.ts"] });
});
