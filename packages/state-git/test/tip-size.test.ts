import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { RecordError, recordLimit } from "@melian-agent/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RecordRepository } from "../src/repository.ts";
import { entryLimit, listingLimit, tipLimit } from "../src/state-tree.ts";
import { TipSize } from "../src/tip-size.ts";
import { changeset, check, filed, other, Remote } from "./fixtures/remote.ts";

let remote: Remote;

beforeEach(async () => {
	remote = await Remote.create();
});

afterEach(async () => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
	await remote.close();
});

describe("a tip's size", { timeout: 60_000 }, () => {
	it("counts every file, the bytes of the records, and the listing git gives", async () => {
		const store = await remote.open();
		await store.add([check("a"), check("b", other)]);
		remote.plant({ "notes.txt": { bytes: "a stray is an entry, and none of its bytes are read" } });
		const bytes = [check("a"), check("b", other)].reduce((sum, each) => sum + filed(each).bytes.length, 0);
		const listing = remote.git(["ls-tree", "-r", "-z", "--full-tree", remote.tip()!]).length;
		expect(await store.size()).toEqual(new TipSize({ entries: 3, bytes, listing }));
	});

	it("is nothing where the branch does not exist", async () => {
		expect(await (await remote.open()).size()).toEqual(new TipSize({ entries: 0, bytes: 0, listing: 0 }));
	});

	it("answers on a tip past the byte limit, which every read refuses", async () => {
		const store = await remote.open();
		await store.add(Array.from({ length: 65 }, (_, n) => check(`r${n}`)));
		vi.spyOn(RecordRepository.prototype, "sizes").mockImplementation(
			async (oids) => new Map(oids.map((oid) => [oid, recordLimit])),
		);
		await expect(store.list(changeset)).rejects.toMatchObject({ code: "unreachable" });
		const size = await store.size();
		expect(size?.bytes).toBe(65 * recordLimit);
		expect(size?.bytes).toBeGreaterThan(tipLimit);
	});

	it("is unknown past the limit on files or on their listing, and is counted at the limit on files", async () => {
		const store = await remote.open();
		await store.add([check("a")]);
		const entry = { mode: "100644", type: "blob", oid: "0".repeat(40), path: Buffer.from("stray") };
		const listed = vi.spyOn(RecordRepository.prototype, "entries");
		listed.mockResolvedValueOnce(undefined);
		expect(await store.size()).toBeUndefined();
		expect(listed).toHaveBeenLastCalledWith(expect.any(String), expect.anything(), listingLimit);
		const sizes = vi.spyOn(RecordRepository.prototype, "sizes");
		listed.mockResolvedValueOnce(Array.from({ length: entryLimit + 1 }, () => entry));
		expect(await store.size()).toBeUndefined();
		expect(sizes).not.toHaveBeenCalled();
		listed.mockResolvedValueOnce(Array.from({ length: entryLimit }, () => entry));
		expect((await store.size())?.entries).toBe(entryLimit);
	});

	it("fails where the branch cannot be fetched, which says nothing of its size", async () => {
		const store = await remote.open({ remote: "file:///nowhere" });
		await expect(store.size()).rejects.toMatchObject({ code: "unreachable" });
	});

	it("refuses once closed", async () => {
		const store = await remote.open();
		await store.close();
		await expect(store.size()).rejects.toMatchObject({ code: "closed" });
	});

	it("says which measures are past half their limit, and says none at half exactly", () => {
		const half = { entries: entryLimit / 2, bytes: tipLimit / 2, listing: listingLimit / 2 };
		expect(new TipSize(half).pastHalf()).toEqual([]);
		expect(new TipSize({ ...half, entries: half.entries + 1 }).pastHalf()).toEqual(["files"]);
		expect(new TipSize({ ...half, bytes: half.bytes + 1 }).pastHalf()).toEqual(["bytes of records"]);
		expect(new TipSize({ ...half, listing: half.listing + 1 }).pastHalf()).toEqual(["bytes of listing"]);
	});

	it("reads in MiB and whole files", () => {
		expect(new TipSize({ entries: 10_130, bytes: 142_370_000, listing: 2_296_387 }).render()).toBe(
			"135.8 of 256 MiB of records, 10,130 of 65,536 files and 2.2 of 64 MiB of listing",
		);
	});
});

describe("when the branch last changed a folder", { timeout: 60_000 }, () => {
	const at = (seconds: number) => ({ GIT_COMMITTER_DATE: `@${seconds} +0000`, GIT_AUTHOR_DATE: `@${seconds} +0000` });
	// Moves the tip's commit to `seconds`, keeping its tree and parent.
	const dated = (seconds: number) => {
		const tip = remote.tip()!;
		const parents = remote.git(["rev-list", "--parents", "-n", "1", tip]).split(" ").slice(1);
		const commit = remote.git(
			["commit-tree", `${tip}^{tree}`, ...parents.flatMap((each) => ["-p", each]), "-m", "dated"],
			remote.path,
			{ env: at(seconds) },
		);
		remote.git(["update-ref", `refs/heads/${remote.branch}`, commit]);
	};

	it("is its last write, or its removal, by the commit's date, whatever another folder did since", async () => {
		const store = await remote.open();
		await store.add([check("a"), check("b", other)]);
		dated(1000);
		await store.add([check("c", other)]);
		dated(2000);
		const third = "pull-fedcba9876543210";
		const at = (seconds: number) => new Date(seconds * 1000);
		expect(await store.lastChanged([changeset, other, third])).toEqual(
			new Map([
				[changeset, at(1000)],
				[other, at(2000)],
			]),
		);
		await store.retire(await store.folders(), new Set([changeset]), new Date(8.64e15));
		dated(3000);
		expect(await store.lastChanged([changeset])).toEqual(new Map([[changeset, at(3000)]]));
	});

	it("is when the branch itself took a change in, not when a side branch it merged made it", async () => {
		const store = await remote.open();
		await store.add([check("a")]);
		dated(1000);
		const base = remote.tip()!;
		const commit = (tree: string, seconds: number, ...parents: string[]) =>
			remote.git(["commit-tree", tree, ...parents.flatMap((each) => ["-p", each]), "-m", "x"], remote.path, {
				env: at(seconds),
			});
		const without = commit("4b825dc642cb6eb9a060e54bf8d69288fbee4904", 1500, base);
		const own = commit(`${base}^{tree}`, 1600, base);
		const merge = commit(`${without}^{tree}`, 9000, own, without);
		remote.git(["update-ref", `refs/heads/${remote.branch}`, merge]);
		expect(await store.lastChanged([changeset])).toEqual(new Map([[changeset, new Date(9_000_000)]]));
		expect((await store.left(changeset))?.commit).toBe(merge);
	});

	it("is read the same whatever a host's git settings do to a log", async () => {
		const settings = join(remote.root, "gitconfig");
		writeFileSync(
			settings,
			"[i18n]\n\tlogOutputEncoding = utf-16\n[log]\n\tshowSignature = true\n\tdate = relative\n",
		);
		vi.stubEnv("GIT_CONFIG_GLOBAL", settings);
		const run = vi.spyOn(RecordRepository.prototype, "run");
		const store = await remote.open();
		await store.add([check("a")]);
		dated(1000);
		expect(await store.lastChanged([changeset])).toEqual(new Map([[changeset, new Date(1_000_000)]]));
		// The commit is unsigned, so only the option itself shows that a signature would not be printed.
		expect(run.mock.calls.find(([[command]]) => command === "log")?.[0]).toContain("--no-show-signature");
	});

	it("is nothing where the branch does not exist, and is refused once closed", async () => {
		const store = await remote.open();
		expect(await store.lastChanged([changeset])).toEqual(new Map());
		await store.close();
		await expect(store.lastChanged([changeset])).rejects.toMatchObject({ code: "closed" });
		await expect(store.lastChanged([])).rejects.toMatchObject({ code: "closed" });
	});

	it("refuses a name no changeset bears, which would name another path", async () => {
		const store = await remote.open();
		await store.add([check("a")]);
		await expect(store.lastChanged(["../changesets"])).rejects.toBeInstanceOf(RecordError);
	});
});

describe("when a changeset's records left", { timeout: 60_000 }, () => {
	it("names the commit that removed them, and nothing for one still there or never written", async () => {
		const store = await remote.open();
		await store.add([check("a"), check("b", other)]);
		expect(await store.left(changeset)).toBeUndefined();
		await store.retire(await store.folders(), new Set([changeset]), new Date(8.64e15));
		const commit = remote.tip()!;
		await store.add([check("later", other)]);
		expect(await store.left(changeset)).toEqual({
			commit,
			at: new Date(remote.git(["show", "-s", "--format=%cI", commit])),
		});
		expect(await store.left(other)).toBeUndefined();
		expect(await store.left("pull-fedcba9876543210")).toBeUndefined();
	});

	it("is nothing where the branch does not exist, and is refused once closed", async () => {
		const store = await remote.open();
		expect(await store.left(changeset)).toBeUndefined();
		await store.close();
		await expect(store.left(changeset)).rejects.toMatchObject({ code: "closed" });
	});
});
