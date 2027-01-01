import { renameSync, rmSync } from "node:fs";
import { SharedRecord } from "@melian-agent/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { backgroundContext as context, createMemoryStorage } from "../src/harness.ts";
import { RecordedRound } from "../src/recorded-round.ts";
import type { ReviewHarness } from "../src/review.ts";
import { fauxAssistantMessage, fauxToolCall, type ScriptedReply } from "../src/testing.ts";
import { baseAndHead, gitIn, isolatedGitEnv, lines, writeFiles } from "./fixtures/repo.ts";
import { done, reads, unreadReview } from "./fixtures/unread-scenario.ts";

// A lens that names standards is told of them, and looks one up as the target branch has it.

const names = ["docs/*.md", "AGENTS.md#Learnings"];
const guide = lines("# Guide", "", "Keys are stable.", "Limits have tests.");
let repo: string;
let open: ReviewHarness[];
beforeEach(() => {
	for (const [key, value] of Object.entries(isolatedGitEnv)) vi.stubEnv(key, value);
	repo = baseAndHead(
		{
			"AGENTS.md": lines(
				"# Rules",
				"",
				"Name things well.",
				"",
				"@docs/guide.md",
				"",
				"## Learnings",
				"",
				"A trap.",
			),
			"docs/guide.md": guide,
			"src/a.ts": lines("export const a = 1;"),
		},
		{ "src/a.ts": lines("export const a = 2;"), "docs/guide.md": lines("# Guide", "", "Anything goes.") },
	);
	open = [];
});
afterEach(async () => {
	for (const each of open) await each.close(context);
	vi.unstubAllEnvs();
	rmSync(repo, { recursive: true, force: true });
});

const looks = (args: Record<string, string | number>) =>
	fauxAssistantMessage(fauxToolCall("read_standards", args), { stopReason: "toolUse" });
const everything = () => reads("src/a.ts", "docs/guide.md");
const opened = async (first: readonly ScriptedReply[], options: Parameters<typeof unreadReview>[3] = { names }) => {
	const made = await unreadReview(repo, createMemoryStorage(), { first }, options);
	open.push(made.harness);
	return made;
};
type Made = Awaited<ReturnType<typeof opened>>;
const results = ({ requests }: Made) =>
	requests
		.at(-1)!
		.filter(({ role }) => role === "toolResult")
		.map(({ content }) => (content as { text: string }[]).map(({ text }) => text).join("\n"));
// Moves main past the branch, and returns its new tip.
const mainMoves = (files: Record<string, string>) => {
	gitIn(repo, "checkout", "--quiet", "main");
	writeFiles(repo, files);
	gitIn(repo, "add", "--all");
	gitIn(repo, "commit", "--quiet", "-m", "later");
	return gitIn(repo, "rev-parse", "HEAD").trim();
};
const asked = ({ requests }: Made) => requests.length;

describe("read_standards", { timeout: 60_000 }, () => {
	it("gives the target branch's text, not the change's, whole or in part", async () => {
		const made = await opened([
			everything(),
			looks({ name: "docs/guide.md" }),
			looks({ name: "docs/guide.md", startLine: 3, maxLines: 1 }),
			looks({ name: "AGENTS.md#Learnings" }),
			looks({ name: "docs/guide.md", startLine: 5 }),
			looks({ name: "AGENTS.md#Learnings", startLine: 9, maxLines: 1 }),
			looks({ name: "AGENTS.md#Learnings", startLine: 10 }),
			done(),
		]);
		const { verdict } = await made.review(made.changeset.revision.base);
		expect(verdict.status).toBe("passed");
		expect(results(made).slice(1)).toEqual([
			expect.stringContaining("3\tKeys are stable.\n4\tLimits have tests."),
			expect.stringContaining("3\tKeys are stable."),
			// By their place in the file, which is what a finding cites.
			expect.stringContaining("7\t## Learnings\n8\t\n9\tA trap."),
			"[it ends at line 4]",
			expect.stringContaining("\n9\tA trap.\n"),
			"[it ends at line 9]",
		]);
		expect(results(made)[2]).toContain("[lines 4 onward not shown; read again with startLine 4]");
		expect(results(made)[1]).not.toContain("onward not shown");
		expect(results(made).slice(1).join()).not.toContain("Anything goes.");
	});

	it("numbers search results and pages from the policy commit and points to the revisions a finding can cite", async () => {
		const made = await opened(
			[
				everything(),
				looks({ name: "AGENTS.md#Learnings", find: "trap" }),
				looks({ name: "AGENTS.md#Learnings", startLine: 4 }),
				done(),
			],
			{ names, policy: true },
		);
		const tip = mainMoves({ "AGENTS.md": lines("# Rules", "@docs/guide.md", "## Learnings", "A trap.") });
		await made.review(tip);
		for (const result of results(made).slice(1)) {
			expect(result).toContain("4\tA trap.");
			expect(result).toContain(tip);
			expect(result).not.toContain("read_file");
			expect(result).toContain("Verify the line at base or head");
		}
		expect(results(made)).toHaveLength(3);
		expect(results(made)[1]).not.toContain("## Learnings");
	});

	it("leaves a working-tree review incomplete when a section moves without changing its text", async () => {
		gitIn(repo, "checkout", "--quiet", "main");
		const made = await opened([
			everything(),
			() => {
				writeFiles(repo, { "AGENTS.md": lines("# Rules", "@docs/guide.md", "## Learnings", "", "A trap.") });
				return looks({ name: "AGENTS.md#Learnings" });
			},
			done(),
		]);
		const missed = await made.review("worktree");
		expect(results(made)[1]).toContain("could not be read");
		expect(missed.verdict.status).toBe("not-reviewed");
	});

	it.each(["base", "head"] as const)("needs no citation warning for lines from the %s", async (side) => {
		const made = await opened([everything(), looks({ name: "docs/guide.md" }), done()]);
		await made.review(made.changeset.revision[side]);
		expect(results(made)[1]).toMatch(/^<untrusted-/);
	});

	it("finds lines in any letter case, and says when none holds the text", async () => {
		const made = await opened([
			everything(),
			looks({ name: "docs/guide.md", find: "LIMITS" }),
			looks({ name: "docs/guide.md", find: "nowhere" }),
			looks({ name: "docs/guide.md", find: "4" }),
			done(),
		]);
		await made.review();
		expect(results(made)[1]).toContain("4\tLimits have tests.");
		expect(results(made)[1]).not.toContain("Keys");
		expect(results(made)[2]).toBe("[none of its 4 lines contains that]");
		// The number beside a line is no part of it.
		expect(results(made)[3]).toBe("[none of its 4 lines contains that]");
	});

	it("lists the names it has for one it was not given", async () => {
		const made = await opened([everything(), looks({ name: "AGENTS.md" }), done()]);
		await made.review();
		expect(results(made)[1]).toContain("no standard is listed under that name; these are");
		expect(results(made)[1]).toContain("docs/guide.md\n");
		expect(results(made)[1]).toContain("AGENTS.md#Learnings");
		// The change could name a document, so from its own text the names are data, as what a search finds is.
		expect(results(made)[1]).toMatch(
			/these are\]\n<untrusted-[^>]*label="standards">\n[^<]*docs\/guide\.md\n[^<]*<\/untrusted-/,
		);
		const found = await opened([everything(), looks({ name: "docs/guide.md", find: "stable" }), done()]);
		await found.review();
		expect(results(found)[1]).toMatch(/^<untrusted-[^>]*label="standards">\n3\tKeys are stable\.\n<\/untrusted-/);
	});

	it("says plainly that a standard could not be read", async () => {
		let blob = "";
		const made = await opened(
			[
				everything(),
				() => {
					// The blob goes missing between the review's reading and the lookup, as a pruned clone's can.
					const oid = gitIn(repo, "rev-parse", "main:docs/guide.md").trim();
					blob = `${repo}/.git/objects/${oid.slice(0, 2)}/${oid.slice(2)}`;
					renameSync(blob, `${blob}.gone`);
					return looks({ name: "docs/guide.md" });
				},
				done(),
				everything(),
				done(),
			],
			{ names, policy: true },
		);
		const missed = await made.review();
		expect(asked(made)).toBe(3);
		expect(results(made)[1]).toContain("could not be read, so nothing here says what rules it holds");
		expect(results(made)[1]).toContain("Do not take this for no rule");
		// The lens was to hold the change to a rule it never saw, so its check is not complete, here or in what is shared.
		expect(missed.verdict.status).toBe("not-reviewed");
		expect(missed.verdict.notRun).toMatchObject([
			{
				name: "lens.correctness",
				status: "ended",
				reason: "it could not read docs/guide.md, which it was to hold the change to",
			},
		]);
		renameSync(`${blob}.gone`, blob);
		const owed = async () => (await made.owes(await made.records.list(made.changeset.id))).filter((row) => row.owed);
		expect(await owed()).not.toEqual([]);
		expect((await made.review()).verdict.status).toBe("passed");
		expect(asked(made)).toBeGreaterThan(3);
		expect(await owed()).toEqual([]);
	});

	it("names each standard it could not read once, in order", async () => {
		const gone = () => {
			for (const path of ["docs/guide.md", "AGENTS.md"]) {
				const oid = gitIn(repo, "rev-parse", `main:${path}`).trim();
				rmSync(`${repo}/.git/objects/${oid.slice(0, 2)}/${oid.slice(2)}`, { force: true });
			}
			return looks({ name: "docs/guide.md" });
		};
		const made = await opened([
			everything(),
			gone,
			looks({ name: "AGENTS.md#Learnings" }),
			looks({ name: "docs/guide.md" }),
			done(),
		]);
		const { verdict } = await made.review();
		expect(verdict.notRun[0]!.reason).toBe(
			"it could not read AGENTS.md#Learnings, docs/guide.md, which it was to hold the change to",
		);
	});

	it("is offered to no lens that names nothing", async () => {
		const made = await opened([everything(), looks({ name: "docs/guide.md" }), done()], {});
		await made.review();
		expect(results(made)[1]).toContain("[error] Tool read_standards");
		const system = JSON.stringify(made.requests[0]);
		expect(system).toContain("Keys are stable.");
		expect(system).not.toContain("Standards to look up");
	});
});

describe("what read_standards serves", { timeout: 60_000 }, () => {
	it("is plain from the policy's own commit, and marked as data from any other source", async () => {
		const trusted = await opened([everything(), looks({ name: "docs/guide.md" }), done()], { names, policy: true });
		await trusted.review();
		expect(results(trusted)[1]).toBe("1\t# Guide\n2\t\n3\tKeys are stable.\n4\tLimits have tests.");
		expect(JSON.stringify(trusted.requests[0])).not.toContain('label=\\"standards\\"');
		const other = await opened([everything(), looks({ name: "docs/guide.md" }), done()]);
		await other.review();
		// The change can edit a rule that comes from anywhere but the policy's commit, and the lens is told which it is.
		const told = (made: Made) => JSON.stringify(made.requests[0]);
		expect(told(trusted)).toContain("which the change cannot edit");
		expect(told(other)).not.toContain("which the change cannot edit");
		expect(told(other)).toContain("which the change may have edited");
		expect(results(other)[1]).toMatch(/^<untrusted-\w+ label="standards">\n1\t# Guide\n[\s\S]*\n<\/untrusted-\w+>$/);
	});

	it("reads the last line, and a file with no last newline", async () => {
		gitIn(repo, "checkout", "--quiet", "main");
		writeFiles(repo, {
			"docs/b.md": "one\ntwo",
			"docs/c.md": "one\ntwo\n",
			"AGENTS.md": lines("# Rules", "@docs/b.md @docs/c.md"),
		});
		gitIn(repo, "add", "--all");
		gitIn(repo, "commit", "--quiet", "-m", "odd");
		const tip = gitIn(repo, "rev-parse", "HEAD").trim();
		const made = await opened(
			[
				everything(),
				looks({ name: "docs/b.md", startLine: 2 }),
				looks({ name: "docs/b.md", startLine: 3 }),
				looks({ name: "docs/b.md", maxLines: 2 }),
				looks({ name: "docs/c.md", startLine: 3 }),
				done(),
			],
			{ names, policy: true },
		);
		await made.review(tip);
		const note = `[lines from ${tip}. Verify the line at base or head before citing it.]\n`;
		expect(results(made).slice(1)).toEqual([
			`${note}2\ttwo`,
			"[it ends at line 2]",
			`${note}1\tone\n2\ttwo`,
			"[it ends at line 2]",
		]);
	});

	it("is refused to a lens that names none", async () => {
		const made = await opened([everything(), looks({ name: "docs/guide.md" }), done()], { policy: true });
		await made.review();
		expect(results(made)[1]).toBe("<harness>\n[error] Tool read_standards is not available\n</harness>");
	});

	it("asks no lens again whose budget alone stopped it, since it read every standard it asked for", async () => {
		const made = await opened([everything(), looks({ name: "docs/guide.md" }), done(), done()], {
			names,
			policy: true,
			budget: { findings: 1, tools: 1 },
		});
		const first = await made.review();
		expect(first.verdict.ran).toMatchObject([{ name: "lens.correctness", budgetEnded: { budget: "tools" } }]);
		const before = asked(made);
		await made.review();
		expect(asked(made)).toBe(before);
	});

	it("counts against the tools budget as any read does", async () => {
		const made = await opened(
			[everything(), looks({ name: "docs/guide.md" }), looks({ name: "docs/guide.md" }), done()],
			{
				names,
				policy: true,
				budget: { tools: 2 },
			},
		);
		await made.review();
		expect(results(made)[1]).toContain("that was the last of this lens's 2 tool calls");
		expect(made.requests).toHaveLength(3);
	});

	it("takes the most lines a call may ask for", async () => {
		const made = await opened([everything(), looks({ name: "docs/guide.md", maxLines: 2000 }), done()], {
			names,
			policy: true,
		});
		await made.review();
		expect(results(made)[1]).toContain("Limits have tests.");
	});

	it.each([
		[{ name: "" }, "name"],
		[{ name: "docs/guide.md", find: "" }, "find"],
		[{ name: "docs/guide.md", startLine: 0 }, "startLine"],
		[{ name: "docs/guide.md", maxLines: 0 }, "maxLines"],
		[{ name: "docs/guide.md", maxLines: 2001 }, "maxLines"],
	])("refuses the arguments %j", async (args, field) => {
		const made = await opened([everything(), looks(args), done()], { names, policy: true });
		await made.review();
		expect(results(made)[1]).toContain(`${field}: `);
	});

	it.each(["worktree", "revision"])("quotes untrusted %s pages and searches after the source note", async (kind) => {
		const made = await opened([
			everything(),
			looks({ name: "docs/guide.md", startLine: 3 }),
			looks({ name: "docs/guide.md", find: "stable" }),
			done(),
		]);
		const at = mainMoves({ "docs/guide.md": `${guide}Extra.\n` });
		await made.review(kind === "worktree" ? "worktree" : at);
		const [, page, search] = results(made);
		expect(page).toMatch(
			/^\[lines from [^\n]+\]\n<untrusted-\w+ label="standards">\n3\tKeys are stable\.\n4\tLimits have tests\.\n5\tExtra\.\n<\/untrusted-\w+>$/,
		);
		expect(search).toMatch(
			/^\[lines from [^\n]+\]\n<untrusted-\w+ label="standards">\n3\tKeys are stable\.\n<\/untrusted-\w+>$/,
		);
	});

	it("says a working-tree standard cannot be read once someone has edited it", async () => {
		gitIn(repo, "checkout", "--quiet", "main");
		const made = await opened([
			everything(),
			looks({ name: "docs/guide.md", startLine: 3 }),
			() => {
				writeFiles(repo, { "docs/guide.md": lines("# Guide", "", "Edited.") });
				return looks({ name: "docs/guide.md" });
			},
			done(),
		]);
		await made.review("worktree");
		expect(results(made)[1]).toContain("3\tKeys are stable.");
		expect(results(made)[1]).toContain("lines from the working tree");
		expect(results(made)[2]).toContain("could not be read");
	});
});

describe("a named standard that changes on the target branch", { timeout: 60_000 }, () => {
	it("is carried again, and its files read again, once its heading is renamed", async () => {
		const made = await opened([everything(), done()], { names, policy: true });
		await made.review();
		const read = await made.records.list(made.changeset.id);
		const owed = async (at: string) => (await made.owes(read, at)).filter((row) => row.owed).length;
		const renamed = mainMoves({
			"AGENTS.md": lines("# Rules", "", "Name things well.", "", "@docs/guide.md", "", "## Lessons", "", "A trap."),
		});
		expect([await owed(made.changeset.revision.base), (await owed(renamed)) > 0]).toEqual([0, true]);
	});

	it("is no reason to read a file again, and a carried rule or the list of names is", async () => {
		const made = await opened([everything(), done()], { names, policy: true });
		await made.review();
		const records = await made.records.list(made.changeset.id);
		const { base } = made.changeset.revision;
		const owedAt = async (commit: string, listed = names) =>
			(await made.owes(records, commit, listed)).filter(({ owed }) => owed).length;
		expect(await owedAt(base)).toBe(0);
		const later = mainMoves({ "docs/guide.md": lines("# Guide", "", "Keys change daily.") });
		expect(await owedAt(later)).toBe(0);
		expect(await owedAt(base, ["docs/*.md"])).toBeGreaterThan(0);
		const lesson = mainMoves({
			"AGENTS.md": lines("# Rules", "", "Name things well.", "", "@docs/guide.md", "", "## Learnings", "", "Two."),
		});
		expect(await owedAt(lesson)).toBe(0);
		const rule = mainMoves({
			"AGENTS.md": lines("# Rules", "", "Name things badly.", "", "@docs/guide.md", "", "## Learnings", "", "Two."),
		});
		expect(await owedAt(rule)).toBeGreaterThan(0);
		// The same carried text, and one more standard to look up.
		const listed = ["docs/*.md", "AGENTS.md#Learnings", ".melian/standards/*.md"];
		const wider = await opened([everything(), done(), everything(), done()], { names: listed, policy: true });
		await wider.review();
		const read = await wider.records.list(wider.changeset.id);
		mainMoves({
			"AGENTS.md": lines(
				"# Rules",
				"",
				"Name things well.",
				"",
				"@docs/guide.md",
				"",
				"## Learnings",
				"",
				"A trap.",
			),
		});
		const added = mainMoves({ ".melian/standards/new.md": lines("# New") });
		const owed = async (commit: string) => (await wider.owes(read, commit)).filter((row) => row.owed).length;
		expect([await owed(base), (await owed(added)) > 0]).toEqual([0, true]);
		// As many to look up, and one of them another.
		await wider.review(added);
		const both = await wider.records.list(wider.changeset.id);
		gitIn(repo, "mv", ".melian/standards/new.md", ".melian/standards/other.md");
		const renamed = mainMoves({});
		const left = async (commit: string) => (await wider.owes(both, commit)).filter((row) => row.owed).length;
		expect([await left(added), (await left(renamed)) > 0]).toEqual([0, true]);
	});

	it("is found by the commit the review's account names, and by none under a policy no commit holds", async () => {
		const account = async (options: Parameters<typeof opened>[1]) => {
			const made = await opened([everything(), done()], options);
			const { verdict } = await made.review();
			const shared = await made.records.list(made.changeset.id);
			const round = shared.find(({ kind }) => kind === "round")!;
			expect(verdict.status).toBe("passed");
			expect(RecordedRound.of(shared, SharedRecord.parseEnvelope(round).id, () => true).refusal()).toBeUndefined();
			return { base: made.changeset.revision.base, payload: shared.find(({ kind }) => kind === "account")!.payload };
		};
		const trusted = await account({ names, policy: true });
		expect(trusted.payload).toMatchObject({ v: 5, policy: trusted.base });
		expect(gitIn(repo, "show", `${trusted.base}:docs/guide.md`).trim()).toBe(guide.trim());
		expect((await account({ names })).payload).toMatchObject({ v: 5, policy: null });
	});

	it("has a repeat of the same review ask the lens again", async () => {
		const made = await opened([everything(), done(), everything(), done()]);
		await made.review();
		expect(asked(made)).toBe(2);
		await made.review();
		expect(asked(made)).toBe(2);
		await made.review(mainMoves({ "docs/guide.md": lines("# Guide", "", "Keys change daily.") }));
		expect(asked(made)).toBe(4);
	});

	it("has a repeat ask again once a named text changed in the working tree, whose commit did not", async () => {
		const made = await opened([everything(), done(), everything(), done()]);
		await made.review("worktree");
		await made.review("worktree");
		expect(asked(made)).toBe(2);
		writeFiles(repo, { "docs/guide.md": lines("# Guide", "", "Keys change daily.") });
		await made.review("worktree");
		expect(asked(made)).toBe(4);
	});
});
