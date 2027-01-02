import { SharedRecord } from "@melian-agent/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RecordRepository } from "../src/repository.ts";
import { changeset, check, keys, other, Remote } from "./fixtures/remote.ts";

// The owed-only round decision's relay checks its basis against the tip it writes onto, so `add` asks the caller's check
// of each tip it would land on, and a lost race asks again.

let remote: Remote;

beforeEach(async () => {
	remote = await Remote.create();
});

afterEach(async () => {
	vi.restoreAllMocks();
	await remote.close();
});

const idOf = (label: string, within = changeset) => SharedRecord.parseEnvelope(check(label, within)).id;

describe("adding onto a tip the caller checks", { timeout: 60_000 }, () => {
	it("lands when the check holds, asking it of the changeset's records at the tip alone", async () => {
		const store = await remote.open();
		await store.add([check("a"), check("x", other)]);
		const asked: string[][] = [];
		await store.add([check("b")], {
			changeset,
			holds: (records) => {
				asked.push(records.map((each) => SharedRecord.parseEnvelope(each).id));
				return true;
			},
		});
		expect([keys(await store.list(changeset)), asked]).toEqual([["a", "b"], [[idOf("a")]]]);
	});

	it("refuses, and writes nothing, when the check fails", async () => {
		const store = await remote.open();
		await store.add([check("a")]);
		const tip = remote.tip();
		await expect(store.add([check("b")], { changeset, holds: () => false })).rejects.toMatchObject({
			code: "ontoRefused",
		});
		expect([remote.tip(), keys(await store.list(changeset))]).toEqual([tip, ["a"]]);
	});

	it("asks the check of an empty changeset as holding no records", async () => {
		const store = await remote.open();
		const asked: string[][] = [];
		await store.add([check("a")], {
			changeset,
			holds: (records) => {
				asked.push(records.map((each) => SharedRecord.parseEnvelope(each).id));
				return true;
			},
		});
		expect(asked).toEqual([[]]);
	});

	it("asks again of the tip a lost race leaves, and refuses when that tip fails it", async () => {
		const store = await remote.open();
		await store.add([check("a")]);
		const rival = await remote.open();
		const push = RecordRepository.prototype.push;
		vi.spyOn(RecordRepository.prototype, "push").mockImplementationOnce(async function (
			this: RecordRepository,
			...args
		) {
			await rival.add([check("late")]);
			return push.apply(this, args);
		});
		const asked: string[][] = [];
		const write = store.add([check("b")], {
			changeset,
			holds: (records) => {
				asked.push(records.map((each) => SharedRecord.parseEnvelope(each).id).sort());
				return records.length === 1;
			},
		});
		await expect(write).rejects.toMatchObject({ code: "ontoRefused" });
		expect([asked, keys(await store.list(changeset))]).toEqual([
			[[idOf("a")], [idOf("a"), idOf("late")].sort()],
			["a", "late"],
		]);
	});

	it("checks another changeset than the records', asking a disposed one as holding no records", async () => {
		const store = await remote.open();
		await store.add([check("x", other)]);
		await store.dispose(other);
		const asked: string[][] = [];
		await store.add([check("a")], {
			changeset: other,
			holds: (records) => {
				asked.push(records.map((each) => SharedRecord.parseEnvelope(each).id));
				return true;
			},
		});
		expect([asked, keys(await store.list(changeset))]).toEqual([[[]], ["a"]]);
	});

	it("refuses, and writes nothing, when the checked changeset's folder holds a file no record explains", async () => {
		const store = await remote.open();
		await store.add([check("x", other)]);
		remote.plant({ [`changesets/${other}/stray.txt`]: { bytes: "x" } });
		const tip = remote.tip();
		await expect(store.add([check("a")], { changeset: other, holds: () => true })).rejects.toMatchObject({
			code: "unknownFile",
		});
		expect(remote.tip()).toBe(tip);
	});
});
