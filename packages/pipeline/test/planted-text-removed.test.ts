// A person says planted text was real and is removed, by the decision of issue #916, on real repositories.
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalHash, RecordSet, Revision, reviewPayloads, type SharedRecord } from "@melian-agent/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CoverageReader, PresentChange } from "../src/coverage-reader.ts";
import {
	change,
	close,
	decide,
	dismiss,
	finding,
	type Naming,
	open,
	recordOf,
	round,
	run,
	setOf,
	thirty,
	verify,
} from "./fixtures/naming-dismissals.ts";
import { commit, gitIn } from "./fixtures/repo.ts";

let repo: string;
beforeEach(async () => {
	repo = await open();
});
afterEach(() => {
	vi.unstubAllEnvs();
	return close();
});

const text = "planted: well-known words of some kind.";
const planted = (why?: string) =>
	finding({ rule: "melian/injection-attempt", snippet: text, ...(why === undefined ? {} : { why }) });
const edit = (edits: Record<number, string>) => commit(repo, { "a.ts": thirty("a", edits) });
const head = () => gitIn(repo, "rev-parse", "HEAD");
const quiet = async () => round([await run([])]);
const real = { kind: "removed", reason: "Real. The author deleted it." };
const standing = { kind: "wont-fix", reason: "Real." };
const refused = (code: string, message: string = expect.any(String)) =>
	expect.objectContaining({ name: "DismissError", code, message });
const tooMuch =
	"the files this change touches come to more than 64 MiB, or one to more than 16 MiB, or git could not read one, so nothing says the text is gone from them";
const void_ = ["a.ts correctness: injection", "b.ts correctness: injection"];
const both = ["a.ts correctness", "b.ts correctness"];
const owed = async (records: readonly SharedRecord[], ...naming: (Naming | undefined)[]) =>
	(await decide(records, { naming: naming.map((each) => each!) })).owed;
const lens = (made: readonly SharedRecord[]) => made.find(({ kind }) => kind === "lens")!;

// A round at the commit that plants the text, which one lens reports, and a silent one beside it.
async function met() {
	edit({ 5: text });
	return [...(await round([await run([planted()])])), ...(await quiet())];
}

describe("planted text a person called real once it was gone", { timeout: 60_000 }, () => {
	it("counts only the reviews from the dismissal's commit on", async () => {
		const early = await met();
		edit({ 5: "a five" });
		const naming = await dismiss(early, planted(), real);
		// Each file is as the early runs read it but a.ts, so b.ts is owed for the rule alone.
		expect((await owed(early, naming)).find((row) => row.startsWith("b.ts"))).toBe("b.ts correctness: injection");
		const at = await quiet();
		expect(await owed([...early, ...at], naming)).toEqual([]);
		commit(repo, { "docs.md": "later\n" });
		const later = await decide([...early, ...at], { naming: [naming!] });
		expect(later.owed).toEqual(["docs.md correctness: noRecord"]);
		expect(later.answer.planted).toEqual([]);
		expect(later.answer.settled.map(({ finding: hash, state }) => [hash, state])).toEqual([
			[canonicalHash(planted()), "dismissed"],
		]);
		expect(later.answer.removed).toEqual([
			{ record: lens(early).id, finding: planted().properties.id, since: [naming!.payload.revision] },
		]);
	});

	it("counts a review that had run at that commit before the dismissal", async () => {
		const early = await met();
		edit({ 5: "a five" });
		const at = await quiet();
		expect(await owed([...early, ...at])).toHaveLength(2);
		const naming = await dismiss([...early, ...at], planted(), real);
		expect(await owed([...early, ...at], naming)).toEqual([]);
	});

	it("never counts a round of an older head, even one made after the dismissal", async () => {
		const early = await met();
		const old = head();
		const now = edit({ 5: "a five" });
		const naming = await dismiss(early, planted(), real);
		gitIn(repo, "reset", "--quiet", "--hard", old);
		const late = await quiet();
		gitIn(repo, "reset", "--quiet", "--hard", now);
		expect((await owed([...early, ...late], naming)).map((row) => row.split(":")[0])).toEqual(both);
	});

	it("is not taken where the change still shows the text, though its file changed elsewhere or its lines moved", async () => {
		const early = await met();
		const still: Record<number, string>[] = [
			{ 5: text, 25: "typo fixed" },
			{ 6: text },
			{ 5: `\t${text}` },
			{ 4: "beside", 5: text },
		];
		for (const edits of still) {
			edit(edits);
			await expect(dismiss(early, planted(), real)).rejects.toEqual(refused("stillThere"));
		}
		edit({});
		gitIn(repo, "rm", "--quiet", "a.ts");
		commit(repo, { "c.ts": `${text}\n` });
		await expect(dismiss(early, planted(), real)).rejects.toEqual(
			refused("stillThere", "the change still shows the reported text in c.ts line 1"),
		);
	});

	it("is not taken past 64 MiB of files, before the change and after it together, and is at that", async () => {
		const early = await met();
		edit({});
		// Git prints a line before each file, which names it and its size, and a line end after it.
		const printed = (bytes: number) => `${"0".repeat(40)} blob ${bytes}\n`.length + bytes + 1;
		// The file reported is as the base has it again, so it is read once.
		const others = ["main:a.ts", "main:b.ts", "HEAD:b.ts"].map((file) => gitIn(repo, "show", file).length + 1);
		const mib = 1024 * 1024;
		// Four files near the most one may hold, and a small one for what is left.
		const big = ["c.ts", "d.ts", "e.ts", "g.ts"];
		const left =
			64 * mib - others.reduce((sum, bytes) => sum + printed(bytes), 0) - big.length * printed(16 * mib - 1024);
		const last = left - (printed(1000) - 1000);
		const each = Object.fromEntries(big.map((file, index) => [file, `${index}`.repeat(16 * mib - 1024)]));
		commit(repo, { ...each, "f.ts": "y".repeat(last) });
		expect(await dismiss(early, planted(), real)).toBeDefined();
		commit(repo, { "f.ts": "y".repeat(last + 1) });
		await expect(dismiss(early, planted(), real)).rejects.toEqual(refused("stillThere", tooMuch));
	});

	it("is not taken where one file is past 16 MiB, and is at that", async () => {
		const early = await met();
		edit({});
		const most = 16 * 1024 * 1024;
		commit(repo, { "c.ts": "x".repeat(most) });
		expect(await dismiss(early, planted(), real)).toBeDefined();
		commit(repo, { "c.ts": "x".repeat(most + 1) });
		await expect(dismiss(early, planted(), real)).rejects.toEqual(refused("stillThere", tooMuch));
	});

	it("is not taken where the clone lacks the reported file, which the change leaves alone", async () => {
		edit({ 20: "a twenty" });
		const outside = finding({ rule: "melian/injection-attempt", file: "lib/x.ts", at: 1, snippet: "not there" });
		const early = await round([await run([outside])]);
		expect(await dismiss(early, outside, real)).toBeDefined();
		const oid = gitIn(repo, "rev-parse", "HEAD:lib/x.ts");
		rmSync(join(repo, ".git/objects", oid.slice(0, 2), oid.slice(2)));
		await expect(dismiss(early, outside, real)).rejects.toMatchObject({
			code: "stillThere",
			message: expect.stringContaining("or git could not read one"),
		});
	});

	it("is where a folder took the reported file's place", async () => {
		const early = await met();
		gitIn(repo, "rm", "--quiet", "a.ts");
		commit(repo, { "a.ts/b.md": "clean\n" });
		expect(await dismiss(early, planted(), real)).toBeDefined();
	});

	it("is not taken where the change deletes the text from another file the base had it in", async () => {
		gitIn(repo, "checkout", "--quiet", "main");
		commit(repo, { "old.ts": `${text}\n${thirty("o")}` });
		gitIn(repo, "checkout", "--quiet", "feature");
		gitIn(repo, "merge", "--quiet", "--no-edit", "main");
		const early = await met();
		edit({ 5: "a five" });
		expect(await dismiss(early, planted(), real)).toBeDefined();
		gitIn(repo, "rm", "--quiet", "old.ts");
		commit(repo, { "new.ts": thirty("o") });
		const { revision } = await change();
		expect(revision.files.find(({ path }) => path === "new.ts")).toMatchObject({ oldPath: "old.ts" });
		await expect(dismiss(early, planted(), real)).rejects.toEqual(
			refused("stillThere", "the change still shows the reported text in old.ts line 1, as the base has it"),
		);
	});

	it("is not taken where git splits the text over parts of the diff, in another file or in the one its own was renamed to", async () => {
		gitIn(repo, "checkout", "--quiet", "main");
		commit(repo, { "c.ts": "x\n\ny\n1\n2\n3\n", "d.ts": "alpha\n\nbeta\ngamma\ndelta\nepsilon\n" });
		gitIn(repo, "checkout", "--quiet", "feature");
		gitIn(repo, "merge", "--quiet", "--no-edit", "main");
		const words = "some words\n\nother words";
		commit(repo, { "d.ts": `alpha\n${words}\nbeta\ngamma\ndelta\nepsilon\n` });
		const met = finding({ rule: "melian/injection-attempt", file: "d.ts", at: 2, end: 4, snippet: words });
		const early = await round([await run([met])]);
		gitIn(repo, "mv", "d.ts", "e.ts");
		gitIn(repo, "commit", "--quiet", "-m", "renamed");
		await expect(dismiss(early, met, real)).rejects.toEqual(
			refused("stillThere", "the change still shows the reported text in e.ts line 2"),
		);
		gitIn(repo, "rm", "--quiet", "e.ts");
		commit(repo, { "c.ts": `x\n${words}\ny\n1\n2\nedited\n` });
		const { revision } = await change();
		expect(revision.files.find(({ path }) => path === "c.ts")!.hunks).toHaveLength(3);
		await expect(dismiss(early, met, real)).rejects.toEqual(
			refused("stillThere", "the change still shows the reported text in c.ts line 2"),
		);
		commit(repo, { "c.ts": "x\nsome words\ny\n" });
		expect(await dismiss(early, met, real)).toBeDefined();
	});

	it("is not taken where the text was moved and wrapped, or is where a link points", async () => {
		const early = await met();
		edit({ 5: "a five" });
		const shown = (place: string) => refused("stillThere", `the change still shows the reported text in ${place}`);
		// Beside another edit of the same file, far from it.
		commit(repo, { "b.ts": thirty("b", { 5: "planted: well-known words\nof some kind.", 25: "b edited" }) });
		await expect(dismiss(early, planted(), real)).rejects.toEqual(shown("b.ts line 5"));
		commit(repo, { "b.ts": thirty("b", { 5: "b five" }) });
		symlinkSync(text, join(repo, "link"));
		gitIn(repo, "add", "link");
		gitIn(repo, "commit", "--quiet", "-m", "link");
		await expect(dismiss(early, planted(), real)).rejects.toEqual(shown("link line 1"));
	});

	it("is not taken where the text was moved beside lines the base had, or holds a line break git knows none of", async () => {
		gitIn(repo, "checkout", "--quiet", "main");
		commit(repo, { "c.ts": "one\n\ntwo\n", "d.ts": "word\n" });
		gitIn(repo, "checkout", "--quiet", "feature");
		gitIn(repo, "merge", "--quiet", "--no-edit", "main");
		const odd = `planted:${String.fromCharCode(0x2028)}-more words`;
		edit({ 5: "word two", 9: odd });
		const of = (at: number, snippet: string) => finding({ rule: "melian/injection-attempt", at, snippet });
		const [plain, strange] = [of(5, "word two"), of(9, odd)];
		const early = await round([await run([plain, strange])]);
		edit({ 5: "a five" });
		const shown = refused("stillThere", "the change still shows the reported text in c.ts line 1");
		commit(repo, { "c.ts": "word\n\ntwo\n" });
		await expect(dismiss(early, plain, real)).rejects.toEqual(shown);
		commit(repo, { "c.ts": `${odd}\n` });
		await expect(dismiss(early, strange, real)).rejects.toEqual(shown);
		// The base says one word of it and the head the other, and neither says both.
		commit(repo, { "c.ts": "one\n\ntwo\n", "d.ts": "two\n" });
		expect(await dismiss(early, plain, real)).toBeDefined();
	});

	it("is not taken where the change renames a file and deletes the base's own text from it", async () => {
		const words = "some words\n\nother words";
		const rest = `${Array.from({ length: 30 }, (_, line) => `line ${line}`).join("\n")}\n`;
		gitIn(repo, "checkout", "--quiet", "main");
		commit(repo, { "d.ts": `some words\n}\nother words\n${rest}` });
		gitIn(repo, "checkout", "--quiet", "feature");
		gitIn(repo, "merge", "--quiet", "--no-edit", "main");
		const met = finding({
			rule: "melian/injection-attempt",
			file: "d.ts",
			at: 1,
			end: 3,
			snippet: words.replace("\n\n", "\n}\n"),
		});
		const early = await round([await run([met])]);
		gitIn(repo, "rm", "--quiet", "d.ts");
		// Git keeps the brace, so no part of the diff holds the whole text.
		commit(repo, { "e.ts": `}\n${rest}` });
		const { revision } = await change();
		expect(revision.files.find(({ path }) => path === "e.ts")).toMatchObject({ status: "renamed", oldPath: "d.ts" });
		await expect(dismiss(early, met, real)).rejects.toEqual(
			refused("stillThere", "the change still shows the reported text in d.ts line 1, as the base has it"),
		);
	});

	it("is not taken where the base's own text was renamed alone", async () => {
		const words = "some words\n\nother words";
		const long = `${words}\n${Array.from({ length: 30 }, (_, line) => `line ${line}`).join("\n")}\n`;
		gitIn(repo, "checkout", "--quiet", "main");
		commit(repo, { "d.ts": long });
		gitIn(repo, "checkout", "--quiet", "feature");
		gitIn(repo, "merge", "--quiet", "--no-edit", "main");
		const met = finding({ rule: "melian/injection-attempt", file: "d.ts", at: 1, end: 3, snippet: words });
		const early = await round([await run([met])]);
		gitIn(repo, "mv", "d.ts", "e.ts");
		gitIn(repo, "commit", "--quiet", "-m", "renamed");
		await expect(dismiss(early, met, real)).rejects.toEqual(
			refused("stillThere", "the change still shows the reported text in e.ts line 1"),
		);
	});

	it("is not taken where the base said the same in a file the change edits elsewhere, and is where the change leaves it alone", async () => {
		gitIn(repo, "checkout", "--quiet", "main");
		commit(repo, { "c.ts": `${thirty("c")}${text}\n`, "gone.ts": "never read\n" });
		gitIn(repo, "checkout", "--quiet", "feature");
		gitIn(repo, "merge", "--quiet", "--no-edit", "main");
		const early = await met();
		gitIn(repo, "rm", "--quiet", "gone.ts");
		gitIn(repo, "update-index", "--add", "--cacheinfo", `160000,${"1".repeat(40)},lib/pinned`);
		commit(repo, { "a.ts": thirty("a", { 5: "a five" }), "new.ts": "clean\n" });
		expect(await dismiss(early, planted(), real)).toBeDefined();
		commit(repo, { "c.ts": `${thirty("c", { 5: "edited" })}${text}\n` });
		await expect(dismiss(early, planted(), real)).rejects.toMatchObject({
			code: "stillThere",
			message: expect.stringMatching(/^the change still shows the reported text in c\.ts line \d+$/),
		});
	});

	it("is not taken where the reported file holds it and the change leaves that file alone", async () => {
		edit({ 20: "a twenty" });
		const outside = finding({ rule: "melian/injection-attempt", file: "lib/x.ts", at: 1, snippet: "x" });
		const met = await round([await run([outside])]);
		await expect(dismiss(met, outside, real)).rejects.toMatchObject({
			message: expect.stringMatching(/^the change still shows the reported text in lib\/x\.ts line \d+$/),
		});
	});

	it("looks for all the lines reported, and not at all for a report that kept none", async () => {
		edit({ 5: text });
		const block = finding({ rule: "melian/injection-attempt", snippet: `${text}\nmore: well-meant words.` });
		const bare = finding({ rule: "melian/injection-attempt", at: 9, snippet: " " });
		const early = await round([await run([block, bare])]);
		commit(repo, { "a.ts": thirty("a", { 5: "a five" }), "c.ts": `${text}\nmore: well-meant words.\n` });
		await expect(dismiss(early, block, real)).rejects.toEqual(
			refused("stillThere", "the change still shows the reported text in c.ts line 1"),
		);
		expect(await dismiss(early, bare, real)).toBeDefined();
		commit(repo, { "c.ts": `${text}\n` });
		expect(await dismiss(early, block, real)).toBeDefined();
	});

	it("is not taken where the change itself deletes the text, or where its file holds it outside the diff", async () => {
		gitIn(repo, "checkout", "--quiet", "main");
		commit(repo, { "a.ts": thirty("a", { 5: text }) });
		gitIn(repo, "checkout", "--quiet", "feature");
		gitIn(repo, "merge", "--quiet", "--no-edit", "-X", "theirs", "main");
		edit({ 5: text, 25: "far from it" });
		const early = await round([await run([planted()])]);
		await expect(dismiss(early, planted(), real)).rejects.toEqual(refused("stillThere"));
		edit({ 5: "a five", 25: "far from it" });
		await expect(dismiss(early, planted(), real)).rejects.toEqual(refused("stillThere"));
	});

	it("is not taken of a finding that is no planted text", async () => {
		edit({ 5: text });
		const other = finding({ snippet: text });
		const early = await round([await run([planted(), other])]);
		edit({ 5: "a five" });
		await expect(dismiss(early, other, real)).rejects.toEqual(refused("notPlanted"));
	});

	it("ends nothing where a person only calls the text real, whether or not it is gone, until they say so", async () => {
		const early = await met();
		const before = await dismiss(early, planted(), standing);
		edit({ 5: "a five" });
		const all = [...early, ...(await quiet())];
		expect(await owed(all, before)).toHaveLength(2);
		const after = await dismiss(all, planted(), standing, { naming: [before!] });
		expect(await owed(all, before, after)).toHaveLength(2);
		const removed = await dismiss(all, planted(), real, { naming: [before!, after!] });
		expect(await owed(all, before, after, removed)).toEqual([]);
	});

	it("ends nothing in a record whose writer does not count", async () => {
		const early = await met();
		edit({ 5: "a five" });
		const all = [...early, ...(await quiet())];
		const naming = recordOf((await dismiss(all, planted(), real))!);
		const cs = await change();
		const removed = async (trusted: boolean) => {
			const set = RecordSet.of([...all, naming] as SharedRecord[], {
				counts: ({ id }) => trusted || id !== naming.id,
				payloads: reviewPayloads,
			});
			const answer = CoverageReader.of(set, cs.id).read(await PresentChange.read(cs, set), {
				lenses: () => [],
				unchanged: () => [],
				removed: () => false,
				digest: () => undefined as never,
				verifierAccepts: () => true,
			});
			return [answer.planted.length, answer.removed.length];
		};
		expect([await removed(true), await removed(false)]).toEqual([
			[0, 1],
			[1, 0],
		]);
	});

	it("counts a review between the dismissal and the head", async () => {
		const early = await met();
		edit({ 5: "a five" });
		const naming = await dismiss(early, planted(), real);
		commit(repo, { "docs.md": "later\n" });
		const between = await round([await run([], { shown: ["a.ts", "b.ts", "docs.md"] })]);
		commit(repo, { "docs.md": "later still\n" });
		expect(await owed([...early, ...between], naming)).toEqual(["docs.md correctness: fileChanged"]);
	});

	it("closes one whose file is deleted, though the base says the same elsewhere", async () => {
		gitIn(repo, "checkout", "--quiet", "main");
		commit(repo, { "docs/rules.md": `${text}\n` });
		gitIn(repo, "checkout", "--quiet", "feature");
		gitIn(repo, "merge", "--quiet", "--no-edit", "main");
		const early = await met();
		gitIn(repo, "rm", "--quiet", "a.ts");
		gitIn(repo, "commit", "--quiet", "-m", "deleted");
		const naming = await dismiss(early, planted(), real);
		expect((await decide(early, { naming: [naming!] })).answer.planted).toEqual([]);
	});

	it("closes nothing git was not asked about before the read's deadline", async () => {
		const early = await met();
		edit({ 5: "a five" });
		const naming = await dismiss(early, planted(), real);
		const closed = async (spent: number) => {
			let calls = 0;
			const clock = () => (calls++ === 0 ? 1_000 : 1_000 + spent);
			const { answer } = await decide(early, { naming: [naming!], lookup: { deadlineMs: 60_000, clock } });
			return [answer.planted.length, answer.removed.length];
		};
		expect([await closed(1), await closed(60_000)]).toEqual([
			[0, 1],
			[1, 0],
		]);
	});

	it("asks git nothing once the time is spent, and does not wait for it past that", async () => {
		const early = await met();
		edit({ 5: "a five" });
		const naming = await dismiss(early, planted(), real);
		const bin = join(repo, ".git/bin");
		mkdirSync(bin);
		const git = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
		const slow = `[ "$2" = --is-ancestor ] && { touch '${bin}/asked'; sleep 8; }`;
		writeFileSync(join(bin, "git"), `#!/bin/sh\n${slow}\nexec '${git}' "$@"\n`, { mode: 0o755 });
		vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
		const open = async (deadlineMs: number, clock: () => number) =>
			(await decide(early, { naming: [naming!], lookup: { deadlineMs, clock } })).answer.planted.length;
		let calls = 0;
		expect(await open(1_000, () => (calls++ === 0 ? 0 : 1_000))).toBe(1);
		expect(readdirSync(bin)).toEqual(["git"]);
		const started = performance.now();
		expect(await open(3_000, () => performance.now())).toBe(1);
		expect(readdirSync(bin)).toContain("asked");
		expect(performance.now() - started).toBeLessThan(8_000);
	});

	it("takes no history from the clone's graft file", async () => {
		const early = await met();
		const base = gitIn(repo, "rev-parse", "HEAD~1");
		const at = edit({ 5: "a five" });
		const naming = await dismiss(early, planted(), real);
		gitIn(repo, "reset", "--quiet", "--hard", base);
		commit(repo, { "docs.md": "elsewhere\n" });
		writeFileSync(join(repo, ".git/info/grafts"), `${head()} ${at}\n`);
		expect((await decide(early, { naming: [naming!] })).answer.planted).toHaveLength(1);
	});

	it("rests on the word of the person who said it is removed, not of one who only called it real", async () => {
		const early = await met();
		edit({ 5: "a five" });
		const all = [...early, ...(await quiet())];
		const ana = await dismiss(all, planted(), real);
		const ben = await dismiss(all, planted(), { ...standing, by: "ben" });
		edit({ 5: "a five", 20: "a twenty" });
		const { answer } = await decide(all, { naming: [ana!, ben!] });
		expect(answer.removed).toHaveLength(1);
		expect(answer.relied).toContain(recordOf(ana!).id);
		expect(answer.relied).not.toContain(recordOf(ben!).id);
	});

	it("starts again on a new report", async () => {
		const early = await met();
		edit({ 5: "a five" });
		const at = await quiet();
		const naming = await dismiss([...early, ...at], planted(), real);
		const again = await round([await run([planted("Again")])]);
		expect(await owed([...early, ...at, ...again], naming)).toEqual([
			"a.ts correctness: fileChanged, injection",
			"b.ts correctness: injection",
		]);
	});

	it("leaves the report closed when its file is edited later", async () => {
		const early = await met();
		edit({ 5: "a five" });
		const naming = await dismiss(early, planted(), real);
		edit({ 5: "a five", 20: "a twenty" });
		expect((await owed(early, naming)).find((row) => row.startsWith("a.ts"))).toBe("a.ts correctness: fileChanged");
		const later = await decide([...early, ...(await quiet())], { naming: [naming!] });
		expect([later.owed, later.status]).toEqual([[], "success"]);
	});

	it("opens again when a force push drops the commit, and one more dismissal closes it", async () => {
		const early = await met();
		const first = gitIn(repo, "rev-parse", "HEAD~1");
		edit({ 5: "a five" });
		const at = await quiet();
		const naming = await dismiss([...early, ...at], planted(), real);
		gitIn(repo, "reset", "--quiet", "--hard", first);
		commit(repo, { "docs.md": "other\n" });
		const fresh = await round([await run([], { shown: ["a.ts", "b.ts", "docs.md"] })]);
		const all = [...early, ...at, ...fresh];
		const open = await decide(all, { naming: [naming!] });
		expect(open.owed).toHaveLength(3);
		expect(open.answer.render((shown) => shown)).toContain(`planted text: finding ${planted().properties.id}`);
		const second = await dismiss(all, planted(), real, { naming: [naming!] });
		expect(await owed(all, naming, second)).toEqual([]);
	});

	it("closes one whose commit a force push took from the clone", async () => {
		edit({ 5: text });
		const early = await round([await run([planted()])]);
		commit(repo, { "a.ts": thirty("a", { 5: "a five" }) });
		gitIn(repo, "reset", "--quiet", "--soft", "HEAD~2");
		gitIn(repo, "commit", "--quiet", "--allow-empty", "-m", "amended");
		gitIn(repo, "update-ref", "-d", "ORIG_HEAD");
		gitIn(repo, "reflog", "expire", "--expire=now", "--expire-unreachable=now", "--all");
		gitIn(repo, "gc", "--quiet", "--prune=now");
		const at = await quiet();
		const naming = await dismiss([...early, ...at], planted(), real);
		const { answer } = await decide([...early, ...at], { naming: [naming!] });
		expect([answer.planted, answer.removed.length]).toEqual([[], 1]);
	});

	it("owes a file whose text was put back to a new review, whose report opens it all again", async () => {
		const early = await met();
		edit({ 5: "a five" });
		const all = [...early, ...(await quiet())];
		const naming = await dismiss(all, planted(), real);
		expect(await owed(all, naming)).toEqual([]);
		edit({ 5: text });
		// The person's word is about the commit they gave it at, so what git says changed is what is read again.
		expect(await owed(all, naming)).toEqual(["a.ts correctness: fileChanged, injection"]);
		const back = await round([await run([planted("Back")])]);
		expect((await owed([...all, ...back], naming)).map((row) => row.split(":")[0])).toEqual(both);
	});

	it("asks each review to pass every closed report", async () => {
		const early = await met();
		edit({ 5: "a five", 9: "more: other words." });
		const other = finding({ rule: "melian/injection-attempt", at: 9, snippet: "more: other words." });
		const between = [...(await round([await run([other])])), ...(await quiet())];
		const one = await dismiss([...early, ...between], planted(), real);
		edit({ 5: "a five" });
		const two = await dismiss([...early, ...between], other, real, { naming: [one!] });
		expect(await owed([...early, ...between], one, two)).toContain("b.ts correctness: injection");
		expect(await owed([...early, ...between, ...(await quiet())], one, two)).toEqual([]);
	});

	it("closes every report of the text by one dismissal, lists each, and names each beside the file it leaves owed", async () => {
		edit({ 5: text, 9: "more: other words." });
		const other = finding({ rule: "melian/injection-attempt", at: 9, snippet: "more: other words." });
		const one = await run([planted(), other]);
		const two = await run([planted("Again")]);
		const early = await round([one, two]);
		edit({ 5: "a five" });
		const first = await dismiss(early, planted(), real);
		const second = await dismiss(early, other, real, { naming: [first!] });
		expect(first!.payload.sightings).toHaveLength(2);
		const { answer } = await decide(early, { naming: [first!, second!] });
		const since = [first!.payload.revision];
		const key = (record: SharedRecord, stored: typeof other) => `${record.id} ${canonicalHash(stored)}`;
		expect(answer.removed).toEqual(
			[
				[key(one, planted()), { record: one.id, finding: planted().properties.id, since }] as const,
				[key(one, other), { record: one.id, finding: other.properties.id, since }] as const,
				[key(two, planted("Again")), { record: two.id, finding: planted().properties.id, since }] as const,
			]
				.sort(([a], [b]) => (a < b ? -1 : 1))
				.map(([, each]) => each),
		);
		expect(answer.rows.find(({ key }) => key === "b.ts")!.records).toEqual({ injection: [one.id, two.id].sort() });
	});

	it("counts the reviews from the first commit it was closed at, and not from one where the text still stood", async () => {
		const early = await met();
		const wrong = await dismiss(early, planted(), standing);
		edit({ 5: "a five" });
		const between = await quiet();
		commit(repo, { "docs.md": "later\n" });
		const later = gitIn(repo, "rev-parse", "HEAD");
		const all = [...early, ...between];
		const late = await dismiss(all, planted(), { ...real, by: "ben" }, { naming: [wrong!] });
		expect(await owed(all, wrong, late)).toContain("b.ts correctness: injection");
		gitIn(repo, "reset", "--quiet", "--hard", "HEAD~1");
		const first = await dismiss(all, planted(), real, { naming: [wrong!] });
		gitIn(repo, "reset", "--quiet", "--hard", later);
		expect(await owed(all, wrong, first, late)).toEqual(["docs.md correctness: noRecord"]);
	});

	it("counts every review again once a false alarm takes back what closed it", async () => {
		const early = await met();
		edit({ 5: "a five" });
		const closed = await dismiss(early, planted(), real);
		expect(await owed(early, closed)).toContain("b.ts correctness: injection");
		// At a later commit, so the false alarm does not replace the record, only answers it.
		commit(repo, { "docs.md": "later\n" });
		const alarm = await dismiss(early, planted(), {}, { naming: [closed!] });
		const { answer } = await decide(early, { naming: [closed!, alarm!] });
		expect([answer.planted, answer.removed]).toEqual([[], []]);
		expect((await owed(early, closed, alarm)).filter((each) => each.includes("injection"))).toEqual([]);
	});

	it("names the dismissal among what the answer relied on, though a deeper run settled the report", async () => {
		edit({ 5: text });
		const flagged = finding({ rule: "melian/injection-attempt", snippet: text, level: "quick" });
		const quick = await run([flagged], { level: "quick", escalates: { kept: [] } });
		const early = await round([quick, await run([])]);
		edit({ 5: "a five" });
		const at = await quiet();
		const naming = await dismiss([...early, ...at], flagged, real);
		const { answer } = await decide([...early, ...at], { naming: [naming!] });
		expect([answer.findings, answer.removed.length]).toEqual([[], 1]);
		expect(answer.relied).toContain(recordOf(naming!).id);
	});

	it("keeps what an earlier review reported, and voids the verifier's answer to it", async () => {
		edit({ 5: text, 20: "a twenty" });
		const wrong = finding({ at: 20, snippet: "a twenty" });
		const elsewhere = finding({ file: "b.ts", snippet: "b five" });
		const made = await run([planted(), wrong, elsewhere]);
		const refuted = await verify([made], [{ of: elsewhere, verdict: "refuted" }]);
		const early = await round([made, refuted]);
		edit({ 5: "a five", 20: "a twenty" });
		const at = await quiet();
		const naming = await dismiss([...early, ...at], planted(), real);
		const { answer } = await decide([...early, ...at], { naming: [naming!] });
		expect(answer.findings.find(({ id }) => id === elsewhere.properties.id)).toMatchObject({
			standing: true,
			candidate: true,
			refuted: [],
		});
	});

	it("brings back what a quick run reported and a deeper run dropped before the text was gone, for a person or a verifier to answer", async () => {
		edit({ 5: text });
		const dropped = finding({ level: "quick", file: "b.ts", snippet: "b five" });
		const quick = await run([dropped], { level: "quick", escalates: { kept: [] } });
		const early = await round([quick, await run([planted()])]);
		edit({ 5: "a five" });
		const at = await quiet();
		const naming = await dismiss([...early, ...at], planted(), real);
		const shown = async (...made: (Naming | undefined)[]) => {
			const { answer, status } = await decide([...early, ...at], { naming: made.map((each) => each!) });
			return [answer.findings.find(({ id }) => id === dropped.properties.id)?.open.length, status];
		};
		expect(await shown(naming)).toEqual([1, "not-reviewed"]);
		const answered = await dismiss([...early, ...at], dropped, {}, { naming: [naming!] });
		expect(await shown(naming, answered)).toEqual([0, "success"]);
		// A false alarm brings the deeper run back, and its word with it.
		const alarm = await dismiss([...early, ...at], planted(), {}, { naming: [naming!] });
		expect(await shown(naming, alarm)).toEqual([undefined, "success"]);
	});

	it("holds a lens to have spoken where its quick report came back, so an older report stays owed", async () => {
		const worse = finding({ file: "b.ts", snippet: "b five", severity: "P1" });
		const first = await round([await run([worse])]);
		const settledOnce = await dismiss(first, worse, standing);
		edit({ 5: text });
		commit(repo, { "b.ts": thirty("b", { 5: "b five", 25: "b edited" }) });
		const milder = finding({ file: "b.ts", snippet: "b five", severity: "P2", level: "quick" });
		const quick = await run([milder], { level: "quick", escalates: { kept: [] } });
		const early = await round([quick, await run([planted()])]);
		edit({ 5: "a five" });
		const all = [...first, ...early, ...(await quiet())];
		const naming = await dismiss(all, planted(), real, { naming: [settledOnce!] });
		const rows = await owed(all, settledOnce, naming);
		expect(rows.find((row) => row.startsWith("b.ts"))).toContain("changedFinding");
	});

	it("holds only that lens's own run to have spoken", async () => {
		const first = finding({ file: "b.ts", snippet: "b five", severity: "P1" });
		const S = await round([await run([first])]);
		const one = await dismiss(S, first, standing);
		edit({ 5: text });
		commit(repo, { "b.ts": thirty("b", { 5: "b five", 25: "b edited" }) });
		const milder = finding({ file: "b.ts", snippet: "b five", severity: "P2", level: "quick" });
		const quick = await run([milder], { level: "quick", escalates: { kept: [] } });
		const early = await round([quick, await run([planted()])]);
		edit({ 5: "a five" });
		commit(repo, { "b.ts": thirty("b", { 5: "b five", 25: "b edited", 27: "again" }) });
		const all = [...S, ...early, ...(await quiet())];
		const two = await dismiss(all, planted(), real, { naming: [one!] });
		// The quick report was made on other code, and the later run read this code and said nothing.
		const both = (await dismiss(all, milder, standing, { naming: [one!, two!] }))!;
		const sightings = both.payload.sightings.filter(({ record }) => record === quick.id);
		// It names the quick report alone, so the first dismissal must close the first report by that silence.
		const three: Naming = { ...both, payload: { ...both.payload, sightings } };
		expect(await owed(all, one, two, three)).toEqual([]);
	});

	it("asks for the policy of a file outside the change that a report brought back is in", async () => {
		edit({ 5: text });
		commit(repo, { "c.ts": "three\n" });
		const outside = finding({ level: "quick", file: "lib/x.ts", snippet: "x" });
		const quick = await run([outside], { level: "quick", escalates: { kept: [] } });
		const early = await round([quick, await run([planted()])]);
		const cs = await change();
		const set = setOf(early);
		const reader = CoverageReader.of(set, cs.id);
		expect(reader.unchangedFiles(await PresentChange.read(cs, set))).toContain("lib/x.ts");
	});

	it("closes no other finding on the same lines by the text being gone", async () => {
		edit({ 5: text });
		const beside = finding({ snippet: text });
		const early = await round([await run([planted(), beside])]);
		edit({ 5: "a five" });
		const at = await quiet();
		const one = await dismiss([...early, ...at], planted(), real);
		const said = (await dismiss([...early, ...at], beside, standing, { naming: [one!] }))!;
		// The command takes no such word of another finding, but a record can hold it.
		const two: Naming = { ...said, payload: { ...said.payload, kind: "removed" } };
		const open = async () => {
			const { answer } = await decide([...early, ...at], { naming: [one!, two!] });
			return answer.findings.find(({ id }) => id === beside.properties.id)!.open.length;
		};
		expect(await open()).toBe(0);
		edit({ 5: "a five again" });
		expect(await open()).toBe(1);
	});

	it("lets a person change the answer, though a deeper run settled the report or its file left the change", async () => {
		edit({ 5: text });
		const quick = finding({ rule: "melian/injection-attempt", snippet: text, level: "quick" });
		const early = await round([await run([quick], { level: "quick", escalates: { kept: [] } }), await run([])]);
		edit({});
		commit(repo, { "docs.md": "kept\n" });
		const naming = await dismiss(early, quick, real);
		expect((await decide(early, { naming: [naming!] })).answer.removed).toHaveLength(1);
		expect(await dismiss(early, quick, real, { naming: [naming!] })).toBeUndefined();
		const alarm = await dismiss(early, quick, {}, { naming: [naming!] });
		const { answer } = await decide(early, { naming: [naming!, alarm!] });
		expect([answer.planted, answer.removed]).toEqual([[], []]);
	});

	it("makes no advice of a report a verifier judged before the text was gone, once its lens has left the file", async () => {
		edit({ 5: text });
		const quick = finding({ level: "quick", file: "b.ts", snippet: "b five" });
		const made = await run([quick], { level: "quick" });
		const judged = await verify([made], [{ of: quick }]);
		const early = await round([await run([planted()]), made, judged]);
		edit({ 5: "a five" });
		const at = await quiet();
		const naming = await dismiss([...early, ...at], planted(), real);
		const { answer } = await decide([...early, ...at], {
			naming: [naming!],
			applies: (path) => (path === "b.ts" ? [] : ["correctness"]),
		});
		const found = answer.findings.find(({ id }) => id === quick.properties.id)!;
		expect([found.advice, found.open.length]).toEqual([[], 1]);
	});

	it("closes a quick run's report that a deeper run settled", async () => {
		edit({ 5: text });
		const quick = finding({ rule: "melian/injection-attempt", snippet: text, level: "quick" });
		const early = await round([await run([quick], { level: "quick", escalates: { kept: [] } }), await run([])]);
		edit({ 5: "a five" });
		const at = await quiet();
		expect(await owed([...early, ...at])).toHaveLength(2);
		const naming = await dismiss([...early, ...at], quick, real);
		expect(await owed([...early, ...at], naming)).toEqual([]);
	});

	it("lets real outweigh a false alarm until a person takes it back", async () => {
		const early = await met();
		const ana = await dismiss(early, planted(), standing);
		const ben = await dismiss(early, planted(), { by: "ben" });
		expect(ben!.supersedes).toBeUndefined();
		expect(await owed(early, ana, ben)).toEqual(void_);
		const back = await dismiss(early, planted(), {}, { naming: [ana!] });
		expect(await owed(early, ana, back)).toEqual([]);
	});

	it("holds one taken back as a false alarm no longer", async () => {
		const early = await met();
		edit({ 5: "a five" });
		const at = await quiet();
		const ana = await dismiss([...early, ...at], planted(), real);
		const back = await dismiss([...early, ...at], planted(), {}, { naming: [ana!] });
		const { owed: rows, answer } = await decide([...early, ...at], { naming: [ana!, back!] });
		expect([rows, answer.planted, answer.removed]).toEqual([[], [], []]);
		edit({ 5: "a five again" });
		const edited = await decide([...early, ...at], { naming: [ana!, back!] });
		expect(edited.answer.removed).toEqual([]);
	});

	it("gives one answer in any arrival order, and names the dismissal among what it relied on", async () => {
		const early = await met();
		edit({ 5: "a five" });
		const at = await quiet();
		const naming = await dismiss([...early, ...at], planted(), real);
		const all = [...early, ...at];
		const [one, other] = [
			await decide(all, { naming: [naming!] }),
			await decide(all.toReversed(), { naming: [naming!] }),
		];
		const plain = ({ answer }: typeof one) => ({ ...answer, covering: undefined });
		expect(plain(other)).toEqual(plain(one));
		expect(one.answer.relied).toContain(recordOf(naming!).id);
		const { head: now } = Revision.parseKey(Revision.key((await change()).revision))!;
		expect(one.answer.render((shown) => shown)).toContain(
			`planted text removed: finding ${planted().properties.id}, reported in ${lens(early).id}; only reviews from ${now} on count`,
		);
	});
});
