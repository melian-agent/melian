import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pullRequestChangesetId, RecordError } from "@melian-agent/core";
import { GitRecordStore, TipSize } from "@melian-agent/state-git";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isolatedGitEnv } from "../../core/test/fixtures/repo.ts";
import { check, Remote } from "../../state-git/test/fixtures/remote.ts";
import { main } from "../src/main.ts";
import { keptDays } from "../src/records-prune.ts";
import * as targets from "../src/target.ts";
import { ownRemote, sshServing } from "./fixtures/github-remote.ts";

const day = 24 * 60 * 60 * 1000;
const now = new Date("2027-01-20T03:00:00Z");
const ago = (days: number, ms = 0) => new Date(now.getTime() - days * day - ms);
const of = (number: number, repository = { owner: "melian-agent", name: "example" }) =>
	pullRequestChangesetId("github", repository, number);

type Answer = { merged?: Date; state?: number; body?: unknown };

let directory: string;
let remote: Remote;
let store: GitRecordStore;
let pulls: Record<number, Answer>;
let asked: string[];
let out: string;
let err: string;

beforeEach(async () => {
	for (const [key, value] of Object.entries(isolatedGitEnv)) vi.stubEnv(key, value);
	vi.useFakeTimers({ now, toFake: ["Date"] });
	directory = realpathSync(mkdtempSync(join(tmpdir(), "melian-prune-")));
	remote = await Remote.create();
	store = await remote.open();
	execFileSync("git", ["init", "--quiet", join(directory, "repo")]);
	execFileSync("git", ["remote", "add", "origin", ownRemote], { cwd: join(directory, "repo") });
	vi.stubEnv("GIT_SSH_COMMAND", sshServing(directory, remote.path));
	pulls = {};
	asked = [];
	vi.spyOn(targets, "gitHubAccess").mockResolvedValue({ owner: "old", repo: "name", token: "t", fetch: gitHub });
});

afterEach(async () => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	await remote.close();
	rmSync(directory, { recursive: true, force: true });
});

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

// GitHub, for a repository renamed since the clone, whose pull requests are `pulls`. It answers only these three reads.
const gitHub: typeof fetch = async (input) => {
	const url = new URL(input instanceof Request ? input.url : input);
	asked.push(url.pathname + url.search);
	const newest = Math.max(0, ...Object.keys(pulls).map(Number));
	if (url.pathname === "/repos/old/name") return json({ name: "example", owner: { login: "melian-agent" } });
	if (url.pathname === "/repos/old/name/pulls") {
		const wanted = "?state=all&sort=created&direction=desc&per_page=1";
		return url.search === wanted ? json(newest === 0 ? [] : [{ number: newest }]) : json({}, 422);
	}
	const number = Number(/^\/repos\/old\/name\/pulls\/(\d+)$/.exec(url.pathname)?.[1]);
	const pull = pulls[number];
	if (pull === undefined) return json({ message: "Not Found" }, 404);
	if (pull.state !== undefined) return json({ message: "no" }, pull.state);
	const merged =
		pull.merged === undefined ? { merged: false, merged_at: null } : { merged: true, merged_at: pull.merged };
	return json(pull.body ?? { number, state: "closed", ...merged });
};

// Dates the branch's last commit, as if it had been written then.
function written(at: Date, authored = at): void {
	const [tip, ...parents] = remote.git(["rev-list", "--parents", "-n", "1", remote.tip()!]).split(" ");
	const date = (when: Date) => `@${Math.floor(when.getTime() / 1000)} +0000`;
	const commit = remote.git(
		["commit-tree", `${tip}^{tree}`, ...parents.flatMap((each) => ["-p", each]), "-m", "dated"],
		remote.path,
		{ env: { GIT_COMMITTER_DATE: date(at), GIT_AUTHOR_DATE: date(authored) } },
	);
	remote.git(["update-ref", `refs/heads/${remote.branch}`, commit]);
}

// Gives each pull request a record, all written `at`, and says when GitHub says it merged.
async function holding(given: Record<number, Answer>, at = ago(40)): Promise<void> {
	Object.assign(pulls, given);
	await store.add(Object.keys(given).map((number) => check(`r${number}`, of(Number(number)))));
	written(at);
}

async function prune(...args: string[]): Promise<number> {
	out = "";
	err = "";
	const io = {
		cwd: join(directory, "repo"),
		env: { ...process.env, MELIAN_STATE_DIR: join(directory, "state") },
		stdout: (text: string) => {
			out += text;
		},
		stderr: (text: string) => {
			err += text;
		},
		color: false,
	};
	return main(["records", "prune", ...args], io);
}

const left = async () => [...(await store.folders()).keys()].sort();
const names = (...numbers: number[]) => numbers.map((number) => of(number)).sort();

describe("melian records prune", { timeout: 60_000 }, () => {
	it("keeps records for the days the maintainer ruled", () => {
		expect(keptDays).toBe(14);
	});

	it("names what merged more than 14 days ago, oldest first, and removes nothing without --apply", async () => {
		await holding({ 3: { merged: ago(20) }, 5: { merged: ago(30) }, 7: { merged: ago(2) }, 8: {} });
		const tip = remote.tip();
		expect(await prune()).toBe(0);
		expect(out).toMatch(
			/^melian\/state holds the records of 4 pull requests: 0 of 256 MiB of records, 4 of 65,536 files/,
		);
		expect(out.split("\n").slice(1)).toEqual([
			"2 pull requests merged, and last written to, more than 14 days ago:",
			"  #5, merged 2026-12-21",
			"  #3, merged 2026-12-31",
			"Nothing is removed without --apply.",
			"",
		]);
		expect(err).toBe("");
		expect(remote.tip()).toBe(tip);
	});

	it("removes those in one commit with --apply, and leaves open, unmerged and recent ones", async () => {
		await holding({ 3: { merged: ago(20) }, 5: { merged: ago(30) }, 7: { merged: ago(2) }, 8: {} });
		const tip = remote.tip();
		expect(await prune("--apply")).toBe(0);
		expect(await left()).toEqual(names(7, 8));
		expect(remote.git(["rev-parse", `${remote.tip()}^`])).toBe(tip);
		expect(out).toContain("Removed the records of 2 pull requests. They stay in the branch's history.\n");
		expect(out).toMatch(/melian\/state now holds .* 2 of 65,536 files/);
		expect(out).not.toMatch(/Nothing is removed|Written to just now|Left for the next run/);
		expect(err).toBe("");
	});

	it("names them oldest first, and by number where two merged at once", async () => {
		await holding({
			11: { merged: ago(20) },
			12: { merged: ago(50) },
			13: { merged: ago(20) },
			14: { merged: ago(30) },
			2: { merged: ago(20) },
			16: { merged: ago(60) },
		});
		await prune();
		expect(out.match(/#\d+/g)).toEqual(["#16", "#12", "#14", "#2", "#11", "#13"]);
	});

	it("takes a date as GitHub writes it, with no fraction of a second", async () => {
		await holding({ 3: { body: { number: 3, merged: true, merged_at: "2026-12-31T03:00:00Z" } } });
		expect(await prune("--apply")).toBe(0);
		expect(await left()).toEqual([]);
	});

	it("takes --no-color, which every command takes", async () => {
		await holding({ 8: {} });
		expect(await prune("--no-color")).toBe(0);
		expect(await prune("--color")).toBe(0);
	});

	it("asks GitHub only for the pull requests the branch holds, under the name the repository has now", async () => {
		await holding({ 3: { merged: ago(20) } });
		pulls[9] = {};
		await prune();
		expect(asked).toEqual([
			"/repos/old/name",
			"/repos/old/name/pulls?state=all&sort=created&direction=desc&per_page=1",
			"/repos/old/name/pulls/3",
		]);
	});

	it("removes one merged exactly 14 days ago, and keeps one merged a millisecond later", async () => {
		await holding({ 3: { merged: ago(14) }, 4: { merged: ago(14, -1) } });
		expect(await prune("--apply")).toBe(0);
		expect(await left()).toEqual(names(4));
	});

	it("keeps one merged 15 days ago that a late dismissal or review wrote to since, until 14 days after that", async () => {
		await holding({ 3: { merged: ago(15) }, 4: { merged: ago(15) } });
		await store.add([check("late", of(3))]);
		written(ago(14, -1000));
		expect(await prune()).toBe(0);
		expect(out).toContain("1 pull request merged, and last written to, more than 14 days ago:\n  #4, merged");
		expect(out).not.toContain("#3");
		expect(await prune("--apply")).toBe(0);
		expect(await left()).toEqual(names(3));
		vi.setSystemTime(now.getTime() + 1000);
		expect(await prune("--apply")).toBe(0);
		expect(await left()).toEqual([]);
	});

	it("goes by when a write was committed, not by an older date its author gave it", async () => {
		await holding({ 3: { merged: ago(30) } });
		written(ago(1), ago(30));
		expect(await prune("--apply")).toBe(0);
		expect(await left()).toEqual(names(3));
	});

	it("keeps one whose same records were removed and written back since, though it looks as it did then", async () => {
		await holding({ 3: { merged: ago(20) } });
		const { records } = await store.read(of(3));
		await store.retire(await store.folders(), new Set([of(3)]), new Date(8.64e15));
		written(ago(2));
		await store.add(records);
		written(ago(1));
		expect(await prune("--apply")).toBe(0);
		expect(await left()).toEqual(names(3));
	});

	it("keeps one removed and written back the same between its look and its removal", async () => {
		await holding({ 3: { merged: ago(20) } });
		const retire = GitRecordStore.prototype.retire;
		const other = await remote.open();
		vi.spyOn(GitRecordStore.prototype, "retire").mockImplementationOnce(async function (
			this: GitRecordStore,
			...args
		) {
			const { records } = await other.read(of(3));
			await retire.call(other, await other.folders(), new Set([of(3)]), new Date(8.64e15));
			await other.add(records);
			written(ago(0));
			return retire.apply(this, args);
		});
		expect(await prune("--apply")).toBe(0);
		expect(await left()).toEqual(names(3));
		expect(out).toContain("Written to just now, so kept: #3\n");
	});

	it("keeps one written to between its look and its removal, and says so", async () => {
		await holding({ 3: { merged: ago(20) }, 4: { merged: ago(20) } });
		const retire = GitRecordStore.prototype.retire;
		vi.spyOn(GitRecordStore.prototype, "retire").mockImplementationOnce(async function (
			this: GitRecordStore,
			...args
		) {
			await store.add([check("just now", of(3))]);
			return retire.apply(this, args);
		});
		expect(await prune("--apply")).toBe(0);
		expect(await left()).toEqual(names(3));
		expect(out).toContain("Removed the records of 1 pull request.");
		expect(out).toContain("Written to just now, so kept: #3\n");
	});

	it("refuses the write of a review whose records left while it ran, so it rests on nothing that is gone", async () => {
		await holding({ 3: { merged: ago(20) } });
		const read = await store.read(of(3));
		expect(await prune("--apply")).toBe(0);
		const held = read.records.length;
		await expect(
			store.add([check("its round", of(3))], { changeset: of(3), holds: (ids) => ids.length === held }),
		).rejects.toMatchObject({ code: "ontoRefused" });
		expect(await left()).toEqual([]);
	});

	it.each([
		["answers an error", { state: 500 }],
		["knows no such pull request", { state: 404 }],
		["answers for another", { body: { number: 4, merged: true, merged_at: ago(20) } }],
		["says it merged and not when", { body: { number: 3, merged: true, merged_at: null } }],
		["dates its merge with a number", { body: { number: 3, merged: true, merged_at: 0 } }],
		["dates its merge with false", { body: { number: 3, merged: true, merged_at: false } }],
		["dates its merge with a year alone", { body: { number: 3, merged: true, merged_at: "2000" } }],
		["dates its merge in a list", { body: { number: 3, merged: true, merged_at: ["2026-12-01T00:00:00Z"] } }],
		["dates its merge in a longer year", { body: { number: 3, merged: true, merged_at: "+002026-12-01T00:00:00Z" } }],
		["says more than its merge's date", { body: { number: 3, merged: true, merged_at: "2026-12-01T00:00:00Z (x)" } }],
		[
			"dates its merge on the 31st of November",
			{ body: { number: 3, merged: true, merged_at: "2026-11-31T00:00:00Z" } },
		],
		["dates its merge in no zone", { body: { number: 3, merged: true, merged_at: "2026-12-01T00:00:00" } }],
		[
			"dates its merge in another zone",
			{ body: { number: 3, merged: true, merged_at: "2026-12-01T00:00:00+00:00" } },
		],
		["dates its merge on no day there is", { body: { number: 3, merged: true, merged_at: "2026-13-45T00:00:00Z" } }],
		["says when it merged and not that it did", { body: { number: 3, merged: false, merged_at: ago(20) } }],
		["says neither", { body: { number: 3 } }],
		["says another has not merged", { body: { number: 4, merged: false, merged_at: null } }],
	])("keeps one where GitHub %s, removes the rest, and then fails", async (_, answer) => {
		await holding({ 3: answer, 5: { merged: ago(20) } });
		expect(await prune("--apply")).toBe(1);
		expect(await left()).toEqual(names(3));
		expect(err).toBe("melian: GitHub did not say whether #3 merged, so its records stay\n");
	});

	it("keeps a folder that is no pull request of this repository, removes the rest, and then fails", async () => {
		await holding({ 5: { merged: ago(20) } });
		const foreign = of(5, { owner: "melian-agent", name: "elsewhere" });
		await store.add([check("x", foreign)]);
		written(ago(40));
		expect(await prune("--apply")).toBe(1);
		expect(await left()).toEqual([foreign]);
		expect(err).toBe(`melian: ${foreign} is no pull request of this repository, so it stays\n`);
	});

	it("keeps one that holds a lease or a disposal, or a file Melian did not write, and then fails", async () => {
		await holding({ 3: { merged: ago(20) }, 4: { merged: ago(20) }, 5: { merged: ago(20) } });
		await store.dispose(of(3));
		remote.plant({ [`changesets/${of(4)}/stray.txt`]: { bytes: "x" } });
		written(ago(40));
		expect(await prune("--apply")).toBe(1);
		expect(await left()).toEqual(names(3, 4));
		expect(err).toBe(
			`melian: a lease or a disposal keeps the records of #3\nmelian: a writer must remove what Melian did not write, since it stops reads: changesets/${of(4)}/stray.txt\n`,
		);
	});

	it("fails where a file Melian did not write sits outside every pull request's records, which stops every read", async () => {
		await holding({ 3: { merged: ago(20) }, 8: {} });
		remote.plant({ "notes.txt": { bytes: "x" }, "changesets/Not a name/a.json": { bytes: "{}" } });
		expect(await prune("--apply")).toBe(1);
		expect(await left()).toEqual(names(8));
		expect(err).toBe(
			"melian: a writer must remove what Melian did not write, since it stops reads: changesets/Not a name/a.json, notes.txt\n",
		);
	});

	it("says which it left for the next run", async () => {
		await holding({ 3: { merged: ago(20) } });
		const none = { removed: [], kept: [], changed: [], strays: [], absent: [], deferred: [of(3)] };
		vi.spyOn(GitRecordStore.prototype, "retire").mockResolvedValueOnce(none);
		expect(await prune("--apply")).toBe(0);
		expect(out).toContain("Left for the next run, which has room for them: #3\n");
	});

	it("fails once it has removed what it may where the branch is still past half, and says of what", async () => {
		await holding({ 3: { merged: ago(20) }, 8: {} });
		vi.spyOn(GitRecordStore.prototype, "size").mockResolvedValue(
			new TipSize({ entries: 40_000, bytes: 2 ** 28, listing: 1 }),
		);
		const strays = vi.spyOn(GitRecordStore.prototype, "strays");
		expect(await prune()).toBe(0);
		expect(await prune("--apply")).toBe(1);
		expect(strays).not.toHaveBeenCalled();
		expect(await left()).toEqual(names(8));
		expect(err).toBe(
			"melian: melian/state is still past half of what it may hold, in files and bytes of records; a full one stops every merge\n",
		);
	});

	it("passes where what it removed brings the branch back under half", async () => {
		await holding({ 3: { merged: ago(20) }, 8: {} });
		vi.spyOn(GitRecordStore.prototype, "size").mockResolvedValueOnce(
			new TipSize({ entries: 40_000, bytes: 2 ** 28, listing: 1 }),
		);
		expect(await prune("--apply")).toBe(0);
		expect(await left()).toEqual(names(8));
		expect(err).toBe("");
	});

	it("still removes from a branch past its limit on files, which nothing can count, and then fails", async () => {
		await holding({ 3: { merged: ago(20) }, 8: {} });
		vi.spyOn(GitRecordStore.prototype, "size").mockResolvedValue(undefined);
		expect(await prune("--apply")).toBe(1);
		expect(await left()).toEqual(names(8));
		expect(out).toContain("melian/state holds the records of 2 pull requests: more files than Melian counts.\n");
		expect(err).toContain("still past half of what it may hold, in files;");
	});

	it("passes a branch that holds nothing, and asks for no removal", async () => {
		const retire = vi.spyOn(GitRecordStore.prototype, "retire");
		expect(await prune("--apply")).toBe(0);
		expect(out).toContain("0 pull requests merged, and last written to, more than 14 days ago\n");
		expect(retire).not.toHaveBeenCalled();
	});

	it("quotes nothing GitHub answered where it cannot say which pull requests there are", async () => {
		vi.spyOn(targets, "gitHubAccess").mockResolvedValue({
			...{ owner: "old", repo: "name", token: "t" },
			fetch: async () => json({ message: "a proxy's page, with SECRET in it" }, 403),
		});
		expect(await prune("--apply")).toBe(1);
		expect(err).toBe("melian: GitHub did not say which pull requests there are, so nothing was removed\n");
	});

	it("names a store's failure by its code alone, since git's own words can hold a login", async () => {
		await holding({ 3: { merged: ago(20) } });
		vi.spyOn(GitRecordStore.prototype, "folders").mockRejectedValue(
			new RecordError("unreachable", "https://u:secret@x"),
		);
		expect(await prune("--apply")).toBe(1);
		expect(err).toBe("melian: melian/state could not be read or written (unreachable)\n");
	});

	it.each([
		[
			"a failed fetch",
			new RecordError("unreachable", "x"),
			"melian/state could not be read or written (unreachable)",
		],
		["any other error", new Error("boom"), "boom"],
	])("fails on %s while it counts, and reads neither as a branch too full to count", async (_, error, said) => {
		await holding({ 3: { merged: ago(20) } });
		vi.spyOn(GitRecordStore.prototype, "size").mockRejectedValue(error);
		expect(await prune("--apply")).toBe(1);
		expect(err).toBe(`melian: ${said}\n`);
		expect(await left()).toEqual(names(3));
	});

	it("says a removal landed and the count after it did not, never that the branch is too full", async () => {
		await holding({ 3: { merged: ago(20) } });
		const retire = GitRecordStore.prototype.retire;
		vi.spyOn(GitRecordStore.prototype, "retire").mockImplementationOnce(async function (
			this: GitRecordStore,
			...args
		) {
			const done = await retire.apply(this, args);
			vi.spyOn(GitRecordStore.prototype, "size").mockRejectedValue(new RecordError("unreachable", "x"));
			return done;
		});
		expect(await prune("--apply")).toBe(1);
		expect(out).toContain("Removed the records of 1 pull request.");
		expect(out + err).not.toMatch(/past half|more files than/);
		expect(err).toBe("melian: melian/state could not be read or written (unreachable)\n");
	});

	it("closes the store it opened, whatever happened", async () => {
		const close = vi.spyOn(GitRecordStore.prototype, "close");
		await prune();
		expect(close).toHaveBeenCalledTimes(1);
		vi.spyOn(GitRecordStore.prototype, "folders").mockRejectedValue(new Error("boom"));
		await prune();
		expect(close).toHaveBeenCalledTimes(2);
	});

	it("takes no pull request, and leaves relay without --apply", async () => {
		expect(await prune("#3")).toBe(64);
		expect(err).toContain("records prune takes no pull request");
		expect(await prune("--apply", "--check")).toBe(64);
		expect(err).toContain("--check is only available for records relay");
		const sha = "a".repeat(40);
		for (const extra of [
			["--expect-base", sha, "--expect-head", sha],
			["--from", "dir:/x"],
			["--head", sha],
			["--base", sha],
			["--json"],
			["--model", "a/b"],
			["--all"],
		]) {
			expect(await prune("--apply", ...extra), extra[0]).toBe(64);
			expect(err, extra[0]).toContain("records prune takes --apply alone");
		}
		const io = {
			cwd: directory,
			env: {},
			stdout: () => {},
			stderr: (text: string) => {
				err += text;
			},
			color: false,
		};
		expect(await main(["records", "relay", "#3", "--apply"], io)).toBe(64);
		expect(err).toContain("--apply is only available for store prune and records prune");
	});
});
