import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const check = parse(readFileSync(fileURLToPath(new URL("../.github/workflows/check.yml", import.meta.url)), "utf8"));

describe("the check workflow", () => {
	it("bounds every job, so a test that never ends cannot hold a runner for GitHub's six hours", () => {
		expect(Object.entries(check.jobs).map(([job, { "timeout-minutes": minutes }]) => [job, minutes])).toEqual([
			["check", 30],
			["test-macos", 30],
			["check-macos", 5],
		]);
	});

	// A rerun leaves two reports of one name, and GitHub takes the one with the higher ID, which can be the older.
	it("compares the very reports the jobs it needs uploaded, never one of the same name from another attempt", () => {
		const using = (job, action) => check.jobs[job].steps.filter(({ uses }) => uses?.startsWith(`actions/${action}@`));
		const from = (expression) => `\${{ ${expression} }}`;
		const downloads = using("check-macos", "download-artifact").map((step) => step.with);
		expect(downloads).toEqual([
			{ "artifact-ids": from("needs.check.outputs.report"), path: `${from("runner.temp")}/linux` },
			{ "artifact-ids": from("needs.test-macos.outputs.report"), path: `${from("runner.temp")}/macos` },
		]);
		for (const job of ["check", "test-macos"]) {
			const uploads = using(job, "upload-artifact");
			expect(uploads).toHaveLength(1);
			expect(check.jobs[job].outputs).toEqual({ report: from(`steps.${uploads[0].id}.outputs.artifact-id`) });
			// GitHub reruns a job for 30 days, and a rerun of the macOS jobs alone reads the first attempt's Linux report.
			expect(uploads[0].with["retention-days"]).toBe(30);
		}
	});

	// Each leg of a matrix would overwrite the one output.
	it("uploads the Linux report from one leg alone", () => {
		expect(check.jobs.check.strategy.matrix).toEqual({ node: [26] });
	});
});
