import { recordLimit } from "@melian-agent/core";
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
		expect(size.bytes).toBe(65 * recordLimit);
		expect(size.bytes).toBeGreaterThan(tipLimit);
	});

	it("refuses a tip whose listing runs past its limit, in a read's words", async () => {
		const store = await remote.open();
		await store.add([check("a")]);
		vi.spyOn(RecordRepository.prototype, "entries").mockResolvedValue(undefined);
		await expect(store.size()).rejects.toMatchObject({
			code: "unreachable",
			message: expect.stringMatching(/^melian\/state lists more than .*; every call but a retirement fails/),
		});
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

describe("the folders the branch held at a time", { timeout: 60_000 }, () => {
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

	it("are those of the last commit no later than it, and none before the first", async () => {
		const store = await remote.open();
		await store.add([check("a")]);
		dated(1000);
		const first = await store.folders();
		await store.add([check("b")]);
		dated(2000);
		const second = await store.folders();
		expect(second).not.toEqual(first);
		const before = (seconds: number) => store.folders(new Date(seconds * 1000));
		expect(await before(999)).toEqual(new Map());
		expect(await before(1000)).toEqual(first);
		expect(await before(1999)).toEqual(first);
		expect(await before(2000)).toEqual(second);
	});

	it("are none where the branch does not exist", async () => {
		expect(await (await remote.open()).folders(new Date())).toEqual(new Map());
	});
});

describe("when a changeset's records left", { timeout: 60_000 }, () => {
	it("names the commit that removed them, and nothing for one still there or never written", async () => {
		const store = await remote.open();
		await store.add([check("a"), check("b", other)]);
		expect(await store.left(changeset)).toBeUndefined();
		await store.retire(await store.folders(), new Set([changeset]));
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
