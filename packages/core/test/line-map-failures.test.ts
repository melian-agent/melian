import { afterEach, describe, expect, it, vi } from "vitest";
import { ChangesetError } from "../src/errors.ts";
import { LineMap } from "../src/line-map.ts";

// Each test decides how git's one call fails, so a failure git reports is told apart from a git that never started.
const failure = vi.hoisted(() => ({ next: undefined as unknown, calls: 0 }));
vi.mock("../src/git.ts", () => ({
	git: () => {
		failure.calls++;
		return Promise.reject(failure.next);
	},
	withoutAttributes: () => "",
}));

const sides = { from: "a".repeat(40), to: "b".repeat(40), path: "a.ts" };

afterEach(() => {
	failure.next = undefined;
	failure.calls = 0;
});

describe("LineMap.between, when git's call rejects", () => {
	it("leaves the map unmapped when git's output is too large to read", async () => {
		failure.next = new ChangesetError("gitOutputTooLarge", "git ls-tree wrote too much");
		expect((await LineMap.between("/repo", sides)).mapped).toBe(false);
	});

	it("leaves the map unmapped for a failure that is no ChangesetError", async () => {
		failure.next = Object.assign(new Error("parse"), { code: "gitUnavailable" });
		expect((await LineMap.between("/repo", sides)).mapped).toBe(false);
	});

	it.each(["from", "to"])("runs no git when `%s` reads as an option", async (side) => {
		expect((await LineMap.between("/repo", { ...sides, [side]: "--output=x" })).mapped).toBe(false);
		expect(failure.calls).toBe(0);
	});

	it("throws when git cannot be started", async () => {
		failure.next = new ChangesetError("gitUnavailable", "git could not be started");
		await expect(LineMap.between("/repo", sides)).rejects.toBe(failure.next);
	});
});
