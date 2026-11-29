import { describe, expect, it, vi } from "vitest";
import { builtBy, builtHere } from "../src/built-by.ts";

vi.mock("../src/code-version.ts", () => ({
	codeVersion: (producer: string) => `code of ${producer}`,
	melianInstall: () => ({ digest: "install", identified: true }),
}));

describe("the build a task records", () => {
	it("names the producer's code and the install", () => {
		expect(builtBy("lens")).toEqual({ code: "code of lens", packages: "install" });
	});

	it("is this build's when both match", () => {
		expect(builtHere("lens", { code: "code of lens", packages: "install" })).toBe(true);
	});

	it("is another build's when only the code differs", () => {
		expect(builtHere("lens", { code: "code of verifier", packages: "install" })).toBe(false);
	});

	it("is another build's when only the install differs", () => {
		expect(builtHere("lens", { code: "code of lens", packages: "other install" })).toBe(false);
	});

	it("is never this build's when an older Melian recorded none", () => {
		expect(builtHere("lens", {})).toBe(false);
	});
});
