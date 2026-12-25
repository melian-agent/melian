import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RecordRepository } from "../src/repository.ts";
import { changeset, check, keys, Remote } from "./fixtures/remote.ts";

let remote: Remote;

beforeEach(async () => {
	remote = await Remote.create();
});

afterEach(async () => {
	vi.restoreAllMocks();
	await remote.close();
});

// Points the remote's branch at a commit of an empty tree with no parent, so every earlier commit leaves its history.
function rewrite(): string {
	const empty = remote.git(["hash-object", "-t", "tree", "-w", "--stdin"], undefined, { input: "" }).trim();
	const env = {
		GIT_AUTHOR_NAME: "t",
		GIT_AUTHOR_EMAIL: "t@example.com",
		GIT_COMMITTER_NAME: "t",
		GIT_COMMITTER_EMAIL: "t@example.com",
	};
	const commit = remote
		.git(["commit-tree", empty, "-m", "rewritten"], undefined, { env: { ...process.env, ...env } })
		.trim();
	remote.git(["update-ref", "refs/heads/melian/state", commit]);
	return commit;
}

describe("reading a changeset at a commit of the branch", { timeout: 60_000 }, () => {
	it("gives the records as that commit held them, not as the tip does", async () => {
		const store = await remote.open();
		await store.add([check("a")]);
		const earlier = remote.tip();
		await store.add([check("b")]);
		const read = await store.readAt(changeset, earlier!);
		expect(read.commit).toBe(earlier);
		expect(keys(read.records)).toEqual(["a"]);
		expect(keys(await store.list(changeset))).toEqual(["a", "b"]);
	});

	it("fails as unreachable when git cannot say whether it holds the commit, and never reads it as off the branch", async () => {
		const store = await remote.open();
		await store.add([check("a")]);
		const earlier = remote.tip()!;
		await store.add([check("b")]);
		const run = RecordRepository.prototype.run;
		vi.spyOn(RecordRepository.prototype, "run").mockImplementation(function (this: RecordRepository, args, ...rest) {
			return args[0] === "cat-file" && args[1] === "-e"
				? Promise.resolve({ code: -1, stdout: "", stdoutBytes: Buffer.alloc(0), stderr: "", timedOut: true })
				: run.call(this, args, ...rest);
		});
		await expect(store.readAt(changeset, earlier)).rejects.toMatchObject({ code: "unreachable" });
	});

	it("reads within a tip it is given, whatever the branch holds since", async () => {
		const store = await remote.open();
		await store.add([check("a")]);
		const earlier = remote.tip()!;
		await store.add([check("b")]);
		const { commit: tip } = await store.read(changeset);
		await store.add([check("c")]);
		const later = remote.tip()!;

		await expect(store.readAt(changeset, later, tip!)).rejects.toMatchObject({ code: "offBranch" });
		expect(keys((await store.readAt(changeset, tip!, tip!)).records)).toEqual(["a", "b"]);
		rewrite();
		expect(keys((await store.readAt(changeset, earlier, tip!)).records)).toEqual(["a"]);
	});

	it("fails within a tip it does not hold", async () => {
		const store = await remote.open();
		await store.add([check("a")]);

		await expect(store.readAt(changeset, remote.tip()!, "e".repeat(40))).rejects.toMatchObject({
			code: "unreachable",
		});
	});

	it("reads the tip itself", async () => {
		const store = await remote.open();
		await store.add([check("a"), check("b")]);
		const tip = remote.tip()!;
		expect(keys((await store.readAt(changeset, tip)).records)).toEqual(["a", "b"]);
	});

	it("refuses a commit the store already holds once it is no longer the tip or an ancestor of it", async () => {
		const store = await remote.open();
		await store.add([check("a")]);
		const earlier = remote.tip()!;
		// The store fetches the earlier tip, so its repository holds the commit after the branch leaves it.
		expect(keys((await store.readAt(changeset, earlier)).records)).toEqual(["a"]);
		rewrite();
		await expect(store.readAt(changeset, earlier)).rejects.toMatchObject({ code: "offBranch" });
	});

	it("refuses a commit the store holds once the remote no longer has the branch", async () => {
		const store = await remote.open();
		await store.add([check("a")]);
		const earlier = remote.tip()!;
		expect(keys((await store.readAt(changeset, earlier)).records)).toEqual(["a"]);
		remote.git(["update-ref", "-d", "refs/heads/melian/state"]);
		await expect(store.readAt(changeset, earlier)).rejects.toMatchObject({ code: "offBranch" });
	});

	it("refuses a commit of another branch of the remote", async () => {
		const trial = await remote.open({ branch: "melian/trial" });
		await trial.add([check("x")]);
		const elsewhere = remote.tip("melian/trial")!;
		const store = await remote.open();
		await store.add([check("a")]);
		await expect(store.readAt(changeset, elsewhere)).rejects.toMatchObject({ code: "offBranch" });
	});

	// Each would name the tip to git, or reach the remote, without the check of its spelling.
	it.each([
		["the branch's name", () => "melian/state"],
		["an abbreviated commit ID", (tip: string) => tip.slice(0, 12)],
		["a commit ID with a suffix", (tip: string) => `${tip}~0`],
		["a commit ID with a prefix", (tip: string) => `x${tip}`],
		["one hex digit", () => "a"],
		["64 characters that are not hex", () => "-".repeat(64)],
		["39 hex digits", () => "a".repeat(39)],
	])("refuses %s before it reaches the remote", async (_, spelling) => {
		const store = await remote.open();
		await store.add([check("a")]);
		const fetch = vi.spyOn(RecordRepository.prototype, "fetch");
		await expect(store.readAt(changeset, spelling(remote.tip()!))).rejects.toMatchObject({ code: "offBranch" });
		expect(fetch).not.toHaveBeenCalled();
	});

	it("refuses a changeset whose folder holds a file no record explains at that commit", async () => {
		const store = await remote.open();
		await store.add([check("a")]);
		const planted = remote.plant({ [`changesets/${changeset}/stray.txt`]: { bytes: "x" } });
		await expect(store.readAt(changeset, planted)).rejects.toMatchObject({ code: "unknownFile" });
	});

	it("gives a changeset disposed at that commit no records", async () => {
		const store = await remote.open();
		await store.add([check("a")]);
		await store.dispose(changeset);
		expect(await store.readAt(changeset, remote.tip()!)).toEqual({ commit: remote.tip(), records: [] });
	});

	it("refuses every commit of a branch the remote does not have", async () => {
		const store = await remote.open();
		await expect(store.readAt(changeset, "a".repeat(40))).rejects.toMatchObject({ code: "offBranch" });
	});

	it("refuses as closed once the handle is closed", async () => {
		const store = await remote.open();
		await store.add([check("a")]);
		const tip = remote.tip()!;
		await store.close();
		await expect(store.readAt(changeset, tip)).rejects.toMatchObject({ code: "closed" });
	});
});
