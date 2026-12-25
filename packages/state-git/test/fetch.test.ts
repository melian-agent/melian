import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RecordRepository } from "../src/repository.ts";
import { changeset, check, keys, other, Remote } from "./fixtures/remote.ts";

let remote: Remote;

beforeEach(async () => {
	remote = await Remote.create();
});

afterEach(async () => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
	await remote.close();
});

describe("reading the branch", { timeout: 60_000 }, () => {
	it("fails the call when the fetch dies part-way through the pack, and answers once it does not", async () => {
		const writer = await remote.open();
		await writer.add(
			Array.from({ length: 30 }, (_, n) => check(`k${n}`, changeset, { noise: randomBytes(512).toString("hex") })),
		);
		// Git honours this hook only from protected configuration, so the test's own global file carries it.
		const hook = join(remote.root, "cut-pack.sh");
		await writeFile(hook, '#!/bin/sh\n"$@" | head -c 2000\n');
		await chmod(hook, 0o755);
		const global = join(remote.root, "global-config");
		await writeFile(global, `[uploadpack]\n\tpackObjectsHook = ${hook}\n`);
		vi.stubEnv("GIT_CONFIG_GLOBAL", global);
		const reader = await remote.open();
		await expect(reader.list(changeset)).rejects.toMatchObject({
			code: "unreachable",
			message: expect.stringContaining("fetching melian/state from the clone's origin failed"),
		});
		vi.unstubAllEnvs();
		expect(keys(await reader.list(changeset))).toHaveLength(30);
	});

	it("refuses a URL git resolves again to another URL, before any fetch, and reads it once git does not", async () => {
		await (await remote.open()).add([check("a")]);
		const elsewhere = await Remote.create();
		try {
			await (await elsewhere.open()).add([check("b")]);
			const global = join(remote.root, "global-config");
			await writeFile(global, `[url "${elsewhere.url}"]\n\tinsteadOf = ${remote.url}\n`);
			vi.stubEnv("GIT_CONFIG_GLOBAL", global);
			const fetches = vi.spyOn(RecordRepository.prototype, "run");
			const reader = await remote.open();
			await expect(reader.list(changeset)).rejects.toMatchObject({
				code: "unreachable",
				message: expect.stringContaining("git resolves the clone's origin again to another URL"),
			});
			expect(String((await reader.list(changeset).catch((error: unknown) => error)) as Error)).not.toContain(
				elsewhere.path,
			);
			expect(fetches.mock.calls.filter(([args]) => args.includes("fetch"))).toEqual([]);
			vi.unstubAllEnvs();
			expect(keys(await reader.list(changeset))).toEqual(["a"]);
		} finally {
			await elsewhere.close();
		}
	});

	it("reads an absent branch as an empty store", async () => {
		const store = await remote.open();
		expect(await store.list(changeset)).toEqual([]);
		expect(await store.readCell(changeset)).toEqual({});
		expect(remote.tip()).toBeUndefined();
	});

	it("fetches the whole history into its own repository, and never touches the clone", async () => {
		const writer = await remote.open();
		for (const key of ["a", "b", "c"]) await writer.add([check(key)]);
		const clone = join(remote.root, "clone");
		remote.git(["clone", "--quiet", remote.url, clone], remote.root);
		const refs = remote.git(["for-each-ref"], clone);
		const store = await remote.open({ directory: join(clone, ".git", "melian") });
		expect(keys(await store.list(changeset))).toEqual(["a", "b", "c"]);
		expect(existsSync(join(clone, ".git", "shallow"))).toBe(false);
		expect(existsSync(join(clone, ".git", "FETCH_HEAD"))).toBe(false);
		expect(remote.git(["for-each-ref"], clone)).toBe(refs);
		const records = join(clone, ".git", "melian", "records.git");
		expect(remote.git(["--git-dir", records, "for-each-ref", "--format=%(refname) %(objectname)"], records)).toBe(
			`refs/melian/last ${remote.tip()}`,
		);
		expect(remote.git(["--git-dir", records, "rev-list", "--count", remote.tip()!], records)).toBe("3");
	});

	it("names the commit it read a changeset's records from, null for an absent branch, and pushes nothing", async () => {
		// A push of the tip it read would leave the tip in place, so the test watches for the attempt itself.
		const pushes = vi.spyOn(RecordRepository.prototype, "push");
		const reader = await remote.open();
		expect(await reader.read(changeset)).toEqual({ commit: null, records: [] });
		expect(pushes).not.toHaveBeenCalled();
		const writer = await remote.open();
		await writer.add([check("a")]);
		await writer.add([check("b")]);
		const tip = remote.tip();
		pushes.mockClear();
		const { commit, records } = await reader.read(changeset);
		expect({ commit, keys: keys(records) }).toEqual({ commit: tip, keys: ["a", "b"] });
		expect(pushes).not.toHaveBeenCalled();
		expect(remote.tip()).toBe(tip);
	});

	it("names the commit whose records it read when the branch moves during the read", async () => {
		const writer = await remote.open();
		await writer.add([check("a")]);
		const read = remote.tip();
		const fetch = RecordRepository.prototype.fetch;
		vi.spyOn(RecordRepository.prototype, "fetch").mockImplementationOnce(async function (
			this: RecordRepository,
			...args
		) {
			const tip = await fetch.apply(this, args);
			await writer.add([check("b")]);
			return tip;
		});
		const reader = await remote.open();
		const { commit, records } = await reader.read(changeset);
		expect(remote.tip()).not.toBe(read);
		expect({ commit, keys: keys(records) }).toEqual({ commit: read, keys: ["a"] });
	});

	it("answers each call from the tip as it is then, on any handle", async () => {
		const reader = await remote.open();
		expect(await reader.list(other)).toEqual([]);
		await (await remote.open()).add([check("late", other)]);
		expect(keys(await reader.list(other))).toEqual(["late"]);
	});
});

describe("reading a commit beside the tip", { timeout: 60_000 }, () => {
	it("reads the commit and the tip from one fetch, each with its own records", async () => {
		const writer = await remote.open();
		await writer.add([check("a")]);
		const pinned = remote.tip()!;
		await writer.add([check("b")]);
		const fetches = vi.spyOn(RecordRepository.prototype, "fetch");
		const read = await (await remote.open()).readAtAndTip(changeset, pinned);
		expect(fetches).toHaveBeenCalledTimes(1);
		expect({
			commit: read.commit,
			records: keys(read.records),
			tip: read.tip.commit,
			at: keys(read.tip.records),
		}).toEqual({ commit: pinned, records: ["a"], tip: remote.tip(), at: ["a", "b"] });
	});

	it("reads the tip's records once when the commit is the tip", async () => {
		await (await remote.open()).add([check("a")]);
		const tip = remote.tip()!;
		const read = await (await remote.open()).readAtAndTip(changeset, tip);
		expect({
			commit: read.commit,
			records: keys(read.records),
			tip: read.tip.commit,
			at: keys(read.tip.records),
		}).toEqual({ commit: tip, records: ["a"], tip, at: ["a"] });
	});
});
