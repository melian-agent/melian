import { execFileSync } from "node:child_process";
import { Changeset, ChangesetError } from "@melian-agent/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { gitIn, isolatedGitEnv, rejection, removeDirectory, temporaryDirectory } from "./fixtures/repo.ts";

// A name is raw bytes, so each tree is written with `git mktree`: no filesystem folds or refuses a name on the way.
type Entry = readonly [name: Buffer | string, content: string];

let repo: string;

beforeEach(() => {
	for (const [key, value] of Object.entries(isolatedGitEnv)) vi.stubEnv(key, value);
	repo = temporaryDirectory();
	gitIn(repo, "init", "--quiet", "--initial-branch=main");
});

afterEach(() => {
	vi.unstubAllEnvs();
	removeDirectory(repo);
});

const bytes = (name: Buffer | string) => (typeof name === "string" ? Buffer.from(name) : name);
const raw = (...parts: (string | number)[]) =>
	Buffer.concat(parts.map((part) => (typeof part === "number" ? Buffer.from([part]) : Buffer.from(part))));

function run(args: string[], input?: Buffer): string {
	return execFileSync("git", args, { cwd: repo, env: { ...process.env, ...isolatedGitEnv }, input })
		.toString("utf8")
		.trim();
}

function tree(entries: readonly Entry[]): string {
	const files: Buffer[] = [];
	const folders = new Map<string, { name: Buffer; entries: Entry[] }>();
	for (const [name, content] of entries) {
		const path = bytes(name);
		const slash = path.indexOf("/");
		if (slash === -1) {
			const blob = run(["hash-object", "-w", "--stdin"], Buffer.from(content));
			files.push(Buffer.concat([Buffer.from(`100644 blob ${blob}\t`), path, Buffer.from([0])]));
			continue;
		}
		const folder = path.subarray(0, slash);
		const key = folder.toString("hex");
		const held = folders.get(key) ?? { name: folder, entries: [] };
		held.entries.push([path.subarray(slash + 1), content]);
		folders.set(key, held);
	}
	const subtrees = [...folders.values()].map(({ name, entries: inner }) =>
		Buffer.concat([Buffer.from(`040000 tree ${tree(inner)}\t`), name, Buffer.from([0])]),
	);
	return run(["mktree", "-z"], Buffer.concat([...files, ...subtrees]));
}

// main holds `base`; feature, one commit on, holds `head`.
function change(base: readonly Entry[], head: readonly Entry[]): void {
	const first = run(["commit-tree", tree(base), "-m", "base"]);
	const second = run(["commit-tree", tree(head), "-p", first, "-m", "head"]);
	run(["update-ref", "refs/heads/main", first]);
	run(["update-ref", "refs/heads/feature", second]);
}

const refused = async (...paths: string[]) => {
	const error = await rejection(Changeset.resolve(repo, "main...feature"), ChangesetError);
	expect(error.code).toBe("unsafePath");
	expect(error.paths).toEqual(paths);
	for (const path of paths) expect(error.message).toContain(path);
};

const code = "export const value = 1;\n";
const other = "export const other = 2;\n";

describe("Changeset.resolve refuses a change whose paths Melian cannot name safely", () => {
	it("refuses an added file whose name is not UTF-8, with no twin (c5)", async () => {
		change(
			[["seed.ts", code]],
			[
				["seed.ts", code],
				[raw("caf", 0xe9, ".ts"), other],
			],
		);
		await refused('"caf\\351.ts"');
	});

	it("refuses an added file whose stored name is an unchanged file's literal name (c1)", async () => {
		change(
			[["caf%E9.ts", code]],
			[
				["caf%E9.ts", code],
				[raw("caf", 0xe9, ".ts"), other],
			],
		);
		await refused('"caf\\351.ts"');
	});

	it("refuses a deleted file whose stored name is an unchanged file's literal name (c3)", async () => {
		change(
			[
				["caf%E9.ts", code],
				[raw("caf", 0xe9, ".ts"), other],
			],
			[["caf%E9.ts", code]],
		);
		await refused('"caf\\351.ts"');
	});

	it("refuses a file under a folder whose name is not UTF-8, beside the literal twin (c4)", async () => {
		change(
			[["d%E9/x.ts", code]],
			[
				["d%E9/x.ts", code],
				[raw("d", 0xe9, "/x.ts"), other],
			],
		);
		await refused('"d\\351/x.ts"');
	});

	it("names a file that is not UTF-8 and holds a literal percent as git quotes it, decoding once", async () => {
		const name = raw("50%", 0xe9, "%41.ts");
		change(
			[["seed.ts", code]],
			[
				["seed.ts", code],
				[name, other],
			],
		);
		const quoted = run(["-c", "core.quotePath=true", "diff", "--name-only", "main", "feature"]);
		expect(quoted).toBe('"50%\\351%41.ts"');
		await refused(quoted);
	});

	it("refuses a rename from a name that is not UTF-8, naming both sides (a3)", async () => {
		change([[raw("old", 0xff, ".ts"), code]], [["café.ts", code]]);
		await refused('"old\\377.ts"', '"caf\\303\\251.ts"');
	});

	it("refuses a rename between UTF-8 names when one side holds a control character, naming both sides", async () => {
		change([["a b.ts", code]], [["a b\u0001.ts", code]]);
		await refused("a b.ts", '"a b\\001.ts"');
	});

	it("refuses a name holding a character a lens is shown escaped (a4')", async () => {
		change(
			[["a\\^G.ts", code]],
			[
				["a\\^G.ts", code],
				["a\u0007.ts", other],
			],
		);
		await refused('"a\\a.ts"');
	});

	it.each([
		["a line feed", "line\nfeed.ts", '"line\\nfeed.ts"'],
		["a tab", "tab\there.ts", '"tab\\there.ts"'],
		["a delete", "del\u007f.ts", '"del\\177.ts"'],
		["a C1 control", "c1\u0085.ts", '"c1\\302\\205.ts"'],
		["a bidi override", `bidi${String.fromCharCode(0x202e)}.ts`, '"bidi\\342\\200\\256.ts"'],
		["a line separator", `sep${String.fromCharCode(0x2028)}.ts`, '"sep\\342\\200\\250.ts"'],
	])("refuses a name holding %s", async (_, name, quoted) => {
		change(
			[["seed.ts", code]],
			[
				["seed.ts", code],
				[name, other],
			],
		);
		await refused(quoted);
	});

	it("names every refused file, in the diff's order, and none it accepts", async () => {
		change(
			[["seed.ts", code]],
			[
				["seed.ts", other],
				[raw("b", 0xe9, ".ts"), code],
				["a\u0007.ts", code],
			],
		);
		await refused('"a\\a.ts"', '"b\\351.ts"');
	});

	it("reviews a UTF-8 name holding a literal percent, a non-ASCII letter, a space and a quote", async () => {
		const name = `50% off café "quoted" \\ name.ts`;
		change(
			[["seed.ts", code]],
			[
				["seed.ts", code],
				[name, other],
			],
		);
		const changeset = await Changeset.resolve(repo, "main...feature");
		expect(changeset.revision.files).toEqual([expect.objectContaining({ status: "added", path: name })]);
		expect(changeset.revision.files[0]).not.toHaveProperty("percentEncoded");
	});

	it("quotes each name as git does", async () => {
		const names = [
			raw("ctl", 1, 7, 8, 9, 10, 11, 12, 13, 27, 31, ".ts"),
			raw("high", 0x80, 0xc3, 0xa9, 0xff, ".ts"),
			raw('q"b\\s', 0x7f, ".ts"),
		];
		change([["seed.ts", code]], [["seed.ts", code], ...names.map((name): Entry => [name, other])]);
		const quoted = run(["-c", "core.quotePath=true", "diff", "--name-only", "main...feature"]).split("\n");
		const error = await rejection(Changeset.resolve(repo, "main...feature"), ChangesetError);
		expect(error.paths).toEqual(quoted);
	});
});
