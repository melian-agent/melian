import { describe, expect, it } from "vitest";
import { type CheckRecord, Manifest } from "../src/index.ts";

const checks = ["static.biome", "static.tsc"];
const skipped: CheckRecord[] = checks.map((name) => ({ name, status: "skipped", reason: "timeout" }));

describe("Manifest", () => {
	it("passes a skip its constructor allowed", () => {
		expect(new Manifest(checks, skipped, [...checks]).complete()).toBe(true);
	});

	it("takes its skips from its constructor alone, so no caller widens them afterwards", () => {
		const allowSkip = ["static.biome"];
		const manifest = new Manifest(checks, skipped, allowSkip);
		allowSkip.push("static.tsc");
		expect(manifest.skippable()).toEqual(["static.biome"]);
		expect(manifest.complete()).toBe(false);
		// @ts-expect-error A manifest has no method that adds a skip; TierAccount derives every skip it allows.
		expect(manifest.allowSkip).toBeUndefined();
	});

	it("hands out its skips read-only, so no caller widens them through skippable()", () => {
		const manifest = new Manifest(checks, skipped, ["static.biome"]);
		expect(() => (manifest.skippable() as string[]).push("static.tsc")).toThrow(TypeError);
		expect(manifest.complete()).toBe(false);
	});

	it("hands out its skips read-only, so no caller swaps one for a skip it never allowed", () => {
		const manifest = new Manifest(["static.tsc"], [skipped[1]!], ["static.biome"]);
		expect(() => {
			(manifest.skippable() as string[])[0] = "static.tsc";
		}).toThrow(TypeError);
		expect(manifest.skippable()).toEqual(["static.biome"]);
		expect(manifest.complete()).toBe(false);
	});
});
