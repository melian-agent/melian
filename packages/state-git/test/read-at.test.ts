import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { changeset, check, keys, Remote } from "./fixtures/remote.ts";

let remote: Remote;

beforeEach(async () => {
	remote = await Remote.create();
});

afterEach(async () => {
	await remote.close();
});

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

	it("reads the tip itself", async () => {
		const store = await remote.open();
		await store.add([check("a"), check("b")]);
		const tip = remote.tip()!;
		expect(keys((await store.readAt(changeset, tip)).records)).toEqual(["a", "b"]);
	});

	it("refuses a commit that is not the tip or an ancestor of it", async () => {
		const trial = await remote.open({ branch: "melian/trial" });
		await trial.add([check("x")]);
		const elsewhere = remote.tip("melian/trial")!;
		const store = await remote.open();
		await store.add([check("a")]);
		await expect(store.readAt(changeset, elsewhere)).rejects.toMatchObject({ code: "offBranch" });
	});

	it("refuses text that names no commit, before it reaches the remote", async () => {
		const store = await remote.open();
		await store.add([check("a")]);
		await expect(store.readAt(changeset, "melian/state")).rejects.toMatchObject({ code: "offBranch" });
		await expect(store.readAt(changeset, "a".repeat(39))).rejects.toMatchObject({ code: "offBranch" });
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
