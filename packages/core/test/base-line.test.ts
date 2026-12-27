import { chmodSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { BaseLine, Changeset, ChangesetError } from "@melian-agent/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { gitIn, isolatedGitEnv, rejection, removeDirectory, temporaryDirectory, writeFiles } from "./fixtures/repo.ts";

const a = "rules/a.md";
const b = "rules/b.md";
const judges = (path: string) => path.startsWith("rules/");
const spaced = 'rules/a "é.md';

let repo: string;
let clock: number;

beforeEach(() => {
	for (const [key, value] of Object.entries(isolatedGitEnv)) vi.stubEnv(key, value);
	repo = temporaryDirectory();
	clock = 1_700_000_000;
	git("init", "--quiet", "--initial-branch=main");
});

afterEach(() => {
	vi.unstubAllEnvs();
	removeDirectory(repo);
});

// Each command is a minute after the last, so git orders commits as they were made. `later` puts one a day ahead.
function git(...args: string[]): string {
	clock += 60;
	vi.stubEnv("GIT_AUTHOR_DATE", `${clock} +0000`);
	vi.stubEnv("GIT_COMMITTER_DATE", `${clock} +0000`);
	return gitIn(repo, ...args);
}
const at = (ref = "HEAD") => gitIn(repo, "rev-parse", ref);
type Files = Record<string, string | null>;
function commit(files: Files = {}): string {
	for (const [path, text] of Object.entries(files)) {
		rmSync(join(repo, path), { recursive: true, force: true });
		if (text !== null) writeFiles(repo, { [path]: text });
	}
	git("add", "--all");
	git("commit", "--quiet", "--allow-empty", "--message=commit");
	return at();
}
function later(files: Files): string {
	clock += 86_400;
	const made = commit(files);
	clock -= 86_400;
	return made;
}
const start = (files: Files = {}) => commit({ [a]: "a1\n", [b]: "b1\n", "code.ts": "0\n", ...files });
const branch = (name: string, from = "HEAD") => git("checkout", "--quiet", "-b", name, from);
const on = (name: string) => git("checkout", "--quiet", name);
const pick = (from: string) => {
	git("cherry-pick", from);
	return at();
};
const other = (name: number) => ({ [`other${name}.ts`]: "x\n" });
// Merges `from`, and writes `files` where the two conflict.
function merge(from: string | string[], files?: Files): string {
	try {
		git("merge", "--quiet", "--no-ff", "--no-commit", ...[from].flat());
	} catch (error) {
		if (files === undefined) throw error;
	}
	return commit(files);
}
const forward = (to: string) => git("merge", "--quiet", "--ff-only", to);
// The change under review: a branch grown from `from`.
const change = (from: string) => {
	branch("change", from);
	commit(other(1));
};

// Which files stop the review of `change` against `base`; empty when none does.
async function stopping(base = "main", head = "change"): Promise<string[]> {
	const line = await BaseLine.behind(await Changeset.resolve(repo, `${base}...${head}`));
	return (await line?.neverHeld(judges)) ?? [];
}

type Case = readonly [name: string, build: () => string | undefined, stops?: readonly string[]];

// What each history is, how it is made, and the files that stop a review of its change. A build returns the base branch
// when that is not main.
const own: Case[] = [
	[
		"a change grown from an old commit of main",
		() => {
			const old = start();
			commit({ [a]: "a2\n" });
			change(old);
			return undefined;
		},
	],
	[
		"a change that takes back what main wrote before it, by growing from there",
		() => {
			const old = start({ [a]: "old\n" });
			commit({ [a]: "a1\n" });
			change(old);
			return undefined;
		},
	],
	[
		"an earlier branch main took by squash",
		() => {
			start();
			branch("earlier");
			const between = commit({ [a]: "a2\n" });
			commit({ [a]: "a1\n", ...other(3) });
			on("main");
			git("merge", "--quiet", "--squash", "earlier");
			commit();
			change(between);
			return undefined;
		},
	],
	[
		"an earlier branch main took by fast-forward, at its tip",
		() => {
			start();
			branch("earlier");
			const tip = commit({ [a]: "a2\n" });
			on("main");
			forward("earlier");
			commit({ [a]: "a3\n" });
			change(tip);
			return undefined;
		},
	],
	[
		"a change that merged main in and git picks main's own merge base",
		() => {
			start();
			branch("earlier");
			const between = commit({ [a]: "a2\n" });
			commit({ [a]: "a1\n" });
			on("main");
			const mains = later(other(3));
			merge("earlier");
			branch("change", between);
			merge(mains);
			commit(other(1));
			return undefined;
		},
	],
];

const held: Case[] = [
	[
		"a change grown from the tip of a merged branch",
		() => {
			start();
			branch("earlier");
			const tip = commit({ [a]: "a2\n" });
			on("main");
			commit(other(2));
			merge("earlier");
			change(tip);
			return undefined;
		},
	],
	[
		"a branch that picked a text main has since replaced",
		() => {
			start();
			branch("earlier");
			commit(other(3));
			on("main");
			const picked = commit({ [a]: "a2\n" });
			on("earlier");
			const tip = pick(picked);
			on("main");
			commit({ [a]: "a3\n" });
			merge("earlier", { [a]: "a3\n" });
			change(tip);
			return undefined;
		},
	],
	[
		"a fix merged into the branch and into main, which main has since replaced",
		() => {
			start();
			branch("fix");
			commit({ [a]: "a2\n" });
			branch("earlier", "main");
			commit(other(3));
			const tip = merge("fix");
			on("main");
			merge("fix");
			commit({ [a]: "a3\n" });
			merge("earlier");
			change(tip);
			return undefined;
		},
	],
	[
		"a branch that merged main twice, at its first merge",
		() => {
			start();
			branch("earlier");
			commit(other(3));
			on("main");
			commit({ [a]: "a2\n" });
			on("earlier");
			const first = merge("main");
			on("main");
			commit({ [a]: "a3\n" });
			on("earlier");
			merge("main");
			on("main");
			commit({ [a]: "a4\n" });
			merge("earlier");
			change(first);
			return undefined;
		},
	],
	[
		"a text main set and reverted while the branch was open",
		() => {
			start();
			branch("earlier");
			commit(other(3));
			on("main");
			const set = commit({ [a]: "a2\n" });
			on("earlier");
			const tip = pick(set);
			commit({ [a]: "a1\n" });
			on("main");
			git("revert", "--no-edit", "HEAD");
			merge("earlier");
			change(tip);
			return undefined;
		},
	],
	[
		"a merge main has since reverted",
		() => {
			start();
			branch("earlier");
			const tip = commit({ [a]: "a2\n" });
			on("main");
			merge("earlier");
			git("revert", "--no-edit", "-m", "1", "HEAD");
			change(tip);
			return undefined;
		},
	],
	[
		"a file main deleted for a while",
		() => {
			start();
			branch("earlier");
			commit(other(3));
			on("main");
			const deleted = commit({ [a]: null });
			on("earlier");
			const tip = pick(deleted);
			on("main");
			commit({ [a]: "a1\n" });
			merge("earlier", { [a]: "a1\n" });
			change(tip);
			return undefined;
		},
	],
	[
		"a file the branch renamed",
		() => {
			start();
			branch("earlier");
			const tip = commit({ [a]: null, "rules/new.md": "a1\n" });
			on("main");
			merge("earlier");
			change(tip);
			return undefined;
		},
	],
	[
		"a commit from before the branch added a file",
		() => {
			start();
			branch("earlier");
			const before = commit(other(3));
			commit({ "rules/new.md": "new\n" });
			on("main");
			merge("earlier");
			change(before);
			return undefined;
		},
	],
	[
		"a stacked change, reviewed against its parent",
		() => {
			start();
			branch("parent");
			const tip = commit({ [a]: "a2\n" });
			change(tip);
			return "parent";
		},
	],
	[
		"a stacked change, once main has its parent",
		() => {
			start();
			branch("parent");
			const tip = commit({ [a]: "a2\n" });
			change(tip);
			on("main");
			merge("parent");
			return undefined;
		},
	],
	[
		"a branch that held another",
		() => {
			start();
			branch("inner");
			const tip = commit({ [a]: "a2\n" });
			branch("earlier", "main");
			commit(other(3));
			merge("inner");
			on("main");
			merge("earlier");
			change(tip);
			return undefined;
		},
	],
	[
		"one of two branches merged at once",
		() => {
			start();
			branch("earlier");
			const tip = commit({ [a]: "a2\n" });
			branch("second", "main");
			commit(other(3));
			on("main");
			merge(["earlier", "second"]);
			change(tip);
			return undefined;
		},
	],
	[
		"a branch main merged twice",
		() => {
			start();
			branch("earlier");
			commit({ [a]: "a2\n" });
			on("main");
			merge("earlier");
			commit({ [a]: "a3\n" });
			on("earlier");
			const tip = commit(other(3));
			on("main");
			merge("earlier");
			change(tip);
			return undefined;
		},
	],
	[
		"a file whose executable bit alone the branch changed",
		() => {
			start();
			branch("earlier");
			chmodSync(join(repo, a), 0o755);
			const between = commit();
			chmodSync(join(repo, a), 0o644);
			commit();
			on("main");
			merge("earlier");
			change(between);
			return undefined;
		},
	],
	[
		"a change to a file nothing is judged by",
		() => {
			start();
			branch("earlier");
			const between = commit({ "code.ts": "1\n" });
			commit({ "code.ts": "0\n" });
			on("main");
			merge("earlier");
			change(between);
			return undefined;
		},
	],
];

// A branch that changes `files`, changes them back or on, and is merged; the change grows from between.
const between = (files: Files, then: Files, first: Files = {}) => {
	start(first);
	branch("earlier");
	const middle = commit(files);
	commit(then);
	on("main");
	merge("earlier");
	change(middle);
	return undefined;
};

const never: Case[] = [
	["a text the branch took back", () => between({ [a]: "a2\n" }, { [a]: "a1\n" }), [a]],
	["a text the branch wrote again", () => between({ [a]: "a2\n" }, { [a]: "a3\n" }), [a]],
	["a file the branch deleted and restored", () => between({ [a]: null }, { [a]: "a1\n" }), [a]],
	[
		"a file the branch added and wrote again",
		() => between({ "rules/c.md": "1\n" }, { "rules/c.md": "2\n" }),
		["rules/c.md"],
	],
	["a file only that commit has", () => between({ "rules/c.md": "1\n" }, { "rules/c.md": null }), ["rules/c.md"]],
	[
		"a rename the branch then edited",
		() => between({ [a]: null, "rules/c.md": "a1\n" }, { "rules/c.md": "a2\n" }),
		["rules/c.md"],
	],
	["a name git would quote", () => between({ [spaced]: "2\n" }, { [spaced]: "1\n" }, { [spaced]: "1\n" }), [spaced]],
	[
		"a line moved between two files in two commits",
		() => between({ [a]: "rest\n" }, { [b]: "b1\nrule\n" }, { [a]: "rule\nrest\n" }),
		[b],
	],
	[
		"a text main wrote before the branch left",
		() => {
			start({ [a]: "old\n" });
			commit({ [a]: "a1\n" });
			branch("earlier");
			const middle = commit({ [a]: "old\n" });
			commit({ [a]: "a1\n" });
			on("main");
			merge("earlier");
			change(middle);
			return undefined;
		},
		[a],
	],
	[
		"a text main took up only after it merged the branch",
		() => {
			between({ [a]: "a2\n" }, { [a]: "a1\n" });
			on("main");
			commit({ [a]: "a2\n" });
			return undefined;
		},
		[a],
	],
	[
		"half of a move main made while the branch was open",
		() => {
			start({ [a]: "rule\nrest\n" });
			branch("earlier");
			const middle = commit({ [a]: "rest\n" });
			on("main");
			commit({ [a]: "rest\n", [b]: "b1\nrule\n" });
			merge("earlier");
			change(middle);
			return undefined;
		},
		[b],
	],
	[
		"two texts main held, each at another time",
		() => {
			start();
			branch("earlier");
			const middle = commit({ [a]: "a2\n", [b]: "b2\n" });
			on("main");
			commit({ [a]: "a2\n" });
			commit({ [a]: "a3\n" });
			commit({ [b]: "b2\n" });
			commit({ [b]: "b3\n" });
			merge("earlier", { [a]: "a3\n", [b]: "b3\n" });
			change(middle);
			return undefined;
		},
		[a, b],
	],
	[
		"one file the branch changed and another main did",
		() => {
			start();
			branch("earlier");
			const tip = commit({ [a]: "a2\n" });
			on("main");
			commit({ [b]: "b2\n" });
			merge("earlier");
			change(tip);
			return undefined;
		},
		[b],
	],
	[
		"a text written between two merges of main",
		() => {
			start();
			branch("earlier");
			commit(other(3));
			on("main");
			commit({ [b]: "b2\n" });
			on("earlier");
			merge("main");
			const middle = commit({ [a]: "a2\n" });
			on("main");
			commit({ [b]: "b3\n" });
			on("earlier");
			merge("main");
			commit({ [a]: "a1\n" });
			on("main");
			merge("earlier");
			change(middle);
			return undefined;
		},
		[a, b],
	],
	[
		"a change that merged main in and git picks the branch's merge base",
		() => {
			start();
			branch("earlier");
			const middle = later({ [a]: "a2\n" });
			commit({ [a]: "a1\n" });
			on("main");
			const mains = commit(other(3));
			merge("earlier");
			branch("change", middle);
			merge(mains);
			commit(other(1));
			return undefined;
		},
		[a],
	],
	[
		"a stacked change, once main has its parent",
		() => {
			start();
			branch("parent");
			const middle = commit({ [a]: "a2\n" });
			commit({ [a]: "a1\n" });
			change(middle);
			on("main");
			merge("parent");
			return undefined;
		},
		[a],
	],
	[
		"a merge queue's branch as the base",
		() => {
			start();
			branch("earlier");
			const middle = commit({ [a]: "a2\n" });
			commit({ [a]: "a1\n" });
			branch("queue", "main");
			merge("earlier");
			change(middle);
			return "queue";
		},
		[a],
	],
	[
		"a branch inside another",
		() => {
			start();
			branch("inner");
			const middle = commit({ [a]: "a2\n" });
			commit({ [a]: "a1\n" });
			branch("earlier", "main");
			commit(other(3));
			merge("inner");
			on("main");
			merge("earlier");
			change(middle);
			return undefined;
		},
		[a],
	],
	[
		"one of two branches merged at once",
		() => {
			start();
			branch("earlier");
			const middle = commit({ [a]: "a2\n" });
			commit({ [a]: "a1\n", ...other(4) });
			branch("second", "main");
			commit(other(3));
			on("main");
			merge(["earlier", "second"]);
			change(middle);
			return undefined;
		},
		[a],
	],
	[
		"the second of two merges of one branch",
		() => {
			start();
			branch("earlier");
			commit({ [a]: "a2\n" });
			on("main");
			merge("earlier");
			on("earlier");
			const middle = commit({ [a]: "a3\n" });
			commit({ [a]: "a2\n", ...other(4) });
			on("main");
			merge("earlier");
			change(middle);
			return undefined;
		},
		[a],
	],
	[
		"a file the branch swapped for a link",
		() => {
			start();
			branch("earlier");
			rmSync(join(repo, a));
			symlinkSync("../code.ts", join(repo, a));
			const middle = commit();
			commit({ [a]: "a1\n" });
			on("main");
			merge("earlier");
			change(middle);
			return undefined;
		},
		[a],
	],
	[
		"a file the branch swapped for a link that holds the same text",
		() => {
			start({ [a]: "../code.ts" });
			branch("earlier");
			rmSync(join(repo, a));
			symlinkSync("../code.ts", join(repo, a));
			const middle = commit();
			commit({ [a]: "../code.ts" });
			on("main");
			merge("earlier");
			change(middle);
			return undefined;
		},
		[a],
	],
	[
		"a submodule the branch moved and moved back",
		() => {
			const submodule = (digit: string) => {
				git("update-index", "--add", "--cacheinfo", `160000,${digit.repeat(40)},rules/sub`);
				git("commit", "--quiet", "--message=submodule");
				return at();
			};
			start();
			submodule("1");
			branch("earlier");
			const middle = submodule("2");
			submodule("1");
			on("main");
			merge("earlier");
			branch("change", middle);
			git("commit", "--quiet", "--allow-empty", "--message=change");
			return undefined;
		},
		["rules/sub"],
	],
	[
		"a history main took in whole",
		() => {
			start();
			git("checkout", "--quiet", "--orphan", "import");
			git("rm", "-r", "--force", "--quiet", ".");
			const imported = commit({ "lib/a.ts": "x\n" });
			on("main");
			git("merge", "--quiet", "--allow-unrelated-histories", "--no-edit", "import");
			change(imported);
			return undefined;
		},
		[a, b],
	],
	[
		"main's own commit, once main was moved to a branch that had merged it",
		() => {
			start();
			branch("earlier");
			commit(other(4));
			on("main");
			const mains = commit({ [a]: "a2\n" });
			change(mains);
			on("main");
			commit({ [a]: "a3\n" });
			on("earlier");
			merge("main");
			on("main");
			forward("earlier");
			return undefined;
		},
		[a],
	],
];

// Main holds these commits by its own first parents, so nothing says that it never was at them.
const unseen: Case[] = [
	[
		"main moved forward to the branch, which made each of its commits main's",
		() => {
			start();
			branch("earlier");
			const middle = commit({ [a]: "a2\n" });
			commit({ [a]: "a1\n" });
			on("main");
			forward("earlier");
			change(middle);
			return undefined;
		},
	],
	[
		"main took the branch by rebase",
		() => {
			start();
			branch("earlier");
			commit({ [a]: "a2\n" });
			commit({ [a]: "a1\n" });
			on("main");
			commit(other(3));
			on("earlier");
			git("rebase", "--quiet", "main");
			on("main");
			forward("earlier");
			change("main~1");
			return undefined;
		},
	],
	[
		"a stacked change, reviewed against the parent whose own commit it grew from",
		() => {
			start();
			branch("parent");
			const middle = commit({ [a]: "a2\n" });
			commit({ [a]: "a1\n" });
			change(middle);
			return "parent";
		},
	],
];

const named = (cases: readonly Case[]) => cases.map(([name, build, stops = []]) => ({ name, build, stops }));

describe("the base branch's own line behind a change", { timeout: 60_000 }, () => {
	// Merging the base makes it the merge base, whatever stopped the change before.
	async function cured(base: string) {
		git("reset", "--quiet", "--hard");
		on("change");
		try {
			git("merge", "--quiet", "--no-edit", base);
		} catch {
			git("checkout", "--quiet", base, "--", ".");
			git("add", "--all");
			git("commit", "--quiet", "--message=resolved");
		}
		expect(await stopping(base)).toEqual([]);
		expect((await Changeset.resolve(repo, `${base}...change`)).revision.base).toBe(at(base));
	}

	it.each(named(own))("is not asked for where the merge base is on it: $name", async ({ build }) => {
		const base = build() ?? "main";
		expect(await BaseLine.behind(await Changeset.resolve(repo, `${base}...change`))).toBeUndefined();
	});

	it.each(named(held))("held the files as the merge base has them: $name", async ({ build }) => {
		expect(await stopping(build())).toEqual([]);
	});

	it.each(named(never))("never held them so, until the change merges it: $name", async ({ build, stops }) => {
		const base = build() ?? "main";
		expect(await stopping(base)).toEqual(stops);
		await cured(base);
	});

	it.each(named(unseen))("cannot tell, a limit the decision names: $name", async ({ build }) => {
		expect(await stopping(build())).toEqual([]);
	});

	it("is not asked for in a two-dot range, or one whose head holds its base", async () => {
		between({ [a]: "a2\n" }, { [a]: "a1\n" });
		expect(await BaseLine.behind(await Changeset.resolve(repo, "main..change"))).toBeUndefined();
		expect(await BaseLine.behind(await Changeset.resolve(repo, "main...main"))).toBeUndefined();
	});

	it("runs from where the earlier branch left main to where main merged it, and names main's tip", async () => {
		const left = start();
		branch("earlier");
		const middle = commit({ [a]: "a2\n" });
		commit({ [a]: "a1\n" });
		on("main");
		const during = commit(other(2));
		const merged = merge("earlier");
		const tip = commit(other(3));
		change(middle);
		const line = await BaseLine.behind(await Changeset.resolve(repo, "main...change"));
		expect([line!.commits, line!.tip]).toEqual([[left, during, merged], tip]);
	});

	it("lists every file that differs from main's last moment, where all of them judge", async () => {
		between({ [a]: "a2\n", "code.ts": "1\n" }, { [a]: "a1\n", "code.ts": "2\n" });
		const line = await BaseLine.behind(await Changeset.resolve(repo, "main...change"));
		expect(await line!.neverHeld(() => true)).toEqual(["code.ts", a]);
	});

	it("refuses a stored changeset whose base branch no longer holds its merge base", async () => {
		const first = start();
		branch("earlier");
		const middle = commit({ [a]: "a2\n" });
		on("main");
		merge("earlier");
		change(middle);
		const stored = Changeset.from((await Changeset.resolve(repo, "main...change")).toJSON());
		const movedBase = async (changeset: Changeset) =>
			expect(await rejection(BaseLine.behind(changeset), ChangesetError)).toMatchObject(moved);
		const moved = {
			code: "baseMoved",
			message: `the base branch no longer holds ${middle.slice(0, 12)}, the commit this change was compared with; resolve the range again`,
		};
		git("branch", "--force", "main", first);
		await movedBase(stored);
		git("checkout", "--quiet", "--orphan", "elsewhere");
		commit();
		git("branch", "--force", "main", "elsewhere");
		await movedBase(stored);
		const direct = Changeset.from({ ...stored.toJSON(), spec: { base: "main", head: "change", mode: "twoDot" } });
		expect(await BaseLine.behind(direct)).toBeUndefined();
	});

	it("fails when git does, and never reads that as an answer", async () => {
		between({ [a]: "a2\n" }, { [a]: "a1\n" });
		const changeset = await Changeset.resolve(repo, "main...change");
		const line = await BaseLine.behind(changeset);
		rmSync(join(repo, ".git"), { recursive: true });
		await expect(BaseLine.behind(changeset)).rejects.toMatchObject({ code: "gitFailed" });
		await expect(line!.neverHeld(judges)).rejects.toMatchObject({ code: "gitFailed" });
	});

	it.each(["the repository's settings", ".gitmodules"])("holds a submodule that %s would ignore", async (where) => {
		const submodule = (digit: string) => {
			git("update-index", "--add", "--cacheinfo", `160000,${digit.repeat(40)},rules/sub`);
			git("commit", "--quiet", "--message=submodule");
			return at();
		};
		start({ ".gitmodules": '[submodule "sub"]\n\tpath = rules/sub\n\turl = ./sub\n\tignore = all\n' });
		if (where !== ".gitmodules") git("config", "diff.ignoreSubmodules", "all");
		submodule("1");
		branch("earlier");
		const middle = submodule("2");
		submodule("1");
		on("main");
		merge("earlier");
		branch("change", middle);
		git("commit", "--quiet", "--allow-empty", "--message=change");
		expect(await stopping()).toEqual(["rules/sub"]);
	});

	it("names a file whose name is not UTF-8 as a diff does", async () => {
		start();
		const name = Buffer.concat([Buffer.from(`${repo}/rules/`), Buffer.from([0xff]), Buffer.from(".md")]);
		branch("earlier");
		writeFileSync(name, "1\n");
		const middle = commit();
		rmSync(name);
		commit();
		on("main");
		merge("earlier");
		change(middle);
		expect(await stopping()).toEqual(['"rules/\\377.md"']);
		const line = await BaseLine.behind(await Changeset.resolve(repo, "main...change"));
		// No list can be asked about such a name, so it counts whatever the list says.
		const asked = () => {
			throw new Error("asked");
		};
		expect(await line!.neverHeld(asked)).toEqual(['"rules/\\377.md"']);
	});

	it("asks about one file at a time, and fails when it cannot be told of one", async () => {
		between({ [a]: "a2\n", [b]: "b2\n" }, { [a]: "a1\n", [b]: "b1\n" });
		const line = await BaseLine.behind(await Changeset.resolve(repo, "main...change"));
		let asking = 0;
		const alone: boolean[] = [];
		const slow = async () => {
			alone.push(++asking === 1);
			await new Promise((resolve) => setImmediate(resolve));
			asking--;
			return true;
		};
		expect(await line!.neverHeld(slow)).toEqual([a, b]);
		expect(new Set(alone)).toEqual(new Set([true]));
		const untold = new Error("no list");
		expect(
			await rejection(
				line!.neverHeld(async () => Promise.reject(untold)),
				Error,
			),
		).toBe(untold);
	});

	it("reads no graft, which would give a commit other parents", async () => {
		between({ [a]: "a2\n" }, { [a]: "a1\n" });
		writeFiles(repo, { ".git/info/grafts": `${at("main")} ${at("change^1")}\n` });
		expect(await stopping()).toEqual([a]);
	});

	it.each([
		["clones too little to tell, whatever its files hold", 3, "refuses"],
		["clones enough to see that the merge base is main's own", 3, "main's own"],
		["is whole", 50, "stops"],
	] as const)("in a clone that %s", async (_, depth, answer) => {
		start();
		if (answer === "main's own") {
			const mains = commit(other(5));
			commit(other(6));
			change(mains);
		} else {
			commit(other(5));
			branch("earlier");
			const middle = commit({ [a]: "a2\n" });
			commit({ [a]: "a1\n" });
			on("main");
			merge("earlier");
			change(middle);
		}
		const clone = temporaryDirectory();
		try {
			gitIn(dirname(clone), "clone", "--quiet", "--no-single-branch", `--depth=${depth}`, `file://${repo}`, clone);
			const changeset = await Changeset.resolve(clone, `${at("main")}...${at("change")}`);
			const line = BaseLine.behind(changeset);
			if (answer === "refuses")
				await expect(line).rejects.toMatchObject({
					code: "shallowHistory",
					message: expect.stringContaining("git fetch --unshallow"),
				});
			else if (answer === "stops") expect(await (await line)!.neverHeld(judges)).toEqual([a]);
			else expect(await line).toBeUndefined();
		} finally {
			removeDirectory(clone);
		}
	});
});
