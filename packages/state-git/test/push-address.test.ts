import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RecordRepository } from "../src/repository.ts";
import { changeset, check, keys, Remote } from "./fixtures/remote.ts";

let remote: Remote;
let elsewhere: Remote;

beforeEach(async () => {
	remote = await Remote.create();
	elsewhere = await Remote.create();
});

afterEach(async () => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	await remote.close();
	await elsewhere.close();
});

const configured = async (text: string) => {
	const path = join(remote.root, "global-config");
	await writeFile(path, text);
	vi.stubEnv("GIT_CONFIG_GLOBAL", path);
};

// A caller judged the URL it gave the store, so a write reaches that address or fails, whatever the user's git
// configuration says of pushes.
describe("where a write goes", { timeout: 60_000 }, () => {
	it("is the store's own address, though a pushInsteadOf rule sends pushes to another", async () => {
		await configured(`[url "${elsewhere.url}"]\n\tpushInsteadOf = ${remote.url}\n`);
		const store = await remote.open();

		await store.add([check("a")]);

		expect(elsewhere.tip()).toBeUndefined();
		expect(keys(await store.list(changeset))).toEqual(["a"]);
	});

	it("is nowhere when an insteadOf rule sends the store's address to another", async () => {
		await configured(`[url "${elsewhere.url}"]\n\tinsteadOf = ${remote.url}\n`);
		const store = await remote.open();

		await expect(store.add([check("a")])).rejects.toMatchObject({ code: "unreachable" });

		expect([remote.tip(), elsewhere.tip()]).toEqual([undefined, undefined]);
	});

	it("is the store's own address when that rule appears between the read and the push", async () => {
		const store = await remote.open();
		const push = RecordRepository.prototype.push;
		vi.spyOn(RecordRepository.prototype, "push").mockImplementation(async function (this: RecordRepository, ...args) {
			await configured(`[url "${elsewhere.url}"]\n\tinsteadOf = ${remote.url}\n`);
			return push.apply(this, args);
		});

		await store.add([check("a")]).catch(() => {});

		expect(elsewhere.tip()).toBeUndefined();
	});
});
