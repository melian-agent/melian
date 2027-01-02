import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { findTooYoung, parseLockfile, policyProblem, readWindowDays } from "./check-release-age.mjs";

const now = Date.parse("2026-10-03T12:00:00Z");
const hourAgo = new Date(now - 60 * 60 * 1000).toISOString();
const tarball = (name, version) => `https://registry.npmjs.org/${name}/-/${name.split("/").pop()}-${version}.tgz`;

const lock = {
	packages: {
		"": { name: "root" },
		"node_modules/old": { version: "1.0.0", resolved: tarball("old", "1.0.0") },
		"node_modules/fresh": { version: "2.0.0", resolved: tarball("fresh", "2.0.0") },
		"node_modules/@scope/excepted": { version: "3.0.0", resolved: tarball("@scope/excepted", "3.0.0") },
		"node_modules/@w/a": { resolved: "packages/a", link: true },
		"packages/a": { name: "@w/a", version: "0.0.0" },
	},
};

const times = new Map([
	["old", { "1.0.0": "2020-01-01T00:00:00Z" }],
	["fresh", { "2.0.0": hourAgo }],
	["@scope/excepted", { "3.0.0": hourAgo }],
]);

const exception = { name: "@scope/excepted", version: "3.0.0", reason: "reviewed", added: "2026-10-03" };

describe("parseLockfile", () => {
	it("keeps registry entries and skips the root and workspace links", () => {
		const { entries, foreign } = parseLockfile(lock);
		expect(entries.map((entry) => entry.name)).toEqual(["old", "fresh", "@scope/excepted"]);
		expect(foreign).toEqual([]);
	});

	it("reports entries that resolve outside the registry", () => {
		const { foreign } = parseLockfile({
			packages: { "node_modules/x": { version: "1.0.0", resolved: "https://example.com/x-1.0.0.tgz" } },
		});
		expect(foreign.map((entry) => entry.name)).toEqual(["x"]);
	});
});

describe("findTooYoung", () => {
	it("reports only the young entry without an exception", () => {
		const { entries } = parseLockfile(lock);
		const { tooYoung, excepted } = findTooYoung({ entries, times, now, windowDays: 2, exceptions: [exception] });
		expect(tooYoung.map((entry) => `${entry.name}@${entry.version}`)).toEqual(["fresh@2.0.0"]);
		expect(excepted.map((entry) => entry.exception)).toEqual([exception]);
	});

	it("reports a version the registry has no publish time for", () => {
		const entries = [{ path: "node_modules/old", name: "old", version: "9.9.9" }];
		const { tooYoung } = findTooYoung({ entries, times, now, windowDays: 2, exceptions: [] });
		expect(tooYoung).toHaveLength(1);
	});
});

describe("readWindowDays", () => {
	it("reads min-release-age and defaults to two days", () => {
		expect(readWindowDays("save-exact=true\nmin-release-age=5\n")).toBe(5);
		expect(readWindowDays("save-exact=true\n")).toBe(2);
		expect(readWindowDays(undefined)).toBe(2);
	});
});

describe("policyProblem", () => {
	it("accepts the copy Melian ships only when it is .npmrc byte for byte", () => {
		expect(policyProblem("min-release-age=2\n", "min-release-age=2\n")).toBeUndefined();
		for (const copy of ["min-release-age=1\n", "min-release-age=2", "", undefined])
			expect(policyProblem("min-release-age=2\n", copy)).toBe(
				"packages/pipeline/release-policy.npmrc is not .npmrc, whose release window Melian's own tools follow: copy it over",
			);
		// Two files that are not there are equal, and no tool could then read its window.
		expect(policyProblem(undefined, undefined)).toBe(policyProblem("a", "b"));
	});
});

describe("the gate step", () => {
	// A lockfile with no package asks the registry for nothing.
	function checked(npmrc, shipped) {
		const root = mkdtempSync(join(tmpdir(), "melian-release-age-"));
		try {
			mkdirSync(join(root, "packages/pipeline"), { recursive: true });
			writeFileSync(join(root, "package-lock.json"), "{}");
			if (npmrc !== undefined) writeFileSync(join(root, ".npmrc"), npmrc);
			if (shipped !== undefined) writeFileSync(join(root, "packages/pipeline/release-policy.npmrc"), shipped);
			const script = fileURLToPath(new URL("./check-release-age.mjs", import.meta.url));
			const { status, stderr } = spawnSync(process.execPath, [script], { cwd: root, encoding: "utf8" });
			return [status, stderr];
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	}

	it("fails when the copy Melian ships is missing or is not .npmrc, and passes when it is", () => {
		const differs = `${policyProblem("a", "b")}\n`;
		expect(checked("min-release-age=2\n", "min-release-age=1\n")).toEqual([1, differs]);
		expect(checked("min-release-age=2\n", undefined)).toEqual([1, differs]);
		expect(checked(undefined, "min-release-age=2\n")).toEqual([1, differs]);
		expect(checked(undefined, undefined)).toEqual([1, differs]);
		expect(checked("min-release-age=2\n", "min-release-age=2\n")).toEqual([0, ""]);
	});
});
