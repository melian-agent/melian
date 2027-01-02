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

	// Of two artefacts with one name GitHub keeps the one with the higher ID, which can be the older attempt's, whether
	// it is asked by name or by ID.
	it("names each attempt's report apart, and compares the very ones the jobs it needs uploaded", () => {
		const using = (job, action) =>
			check.jobs[job].steps.filter(({ uses }) => uses?.startsWith(`actions/${action}@`)).map((step) => step.with);
		const from = (expression) => `\${{ ${expression} }}`;
		expect(using("check-macos", "download-artifact")).toEqual([
			{ name: from("needs.check.outputs.report"), path: `${from("runner.temp")}/linux` },
			{ name: from("needs.test-macos.outputs.report"), path: `${from("runner.temp")}/macos` },
		]);
		const reports = [
			["check", "linux-vitest-report"],
			["test-macos", "macos-vitest-reports"],
		];
		for (const [job, name] of reports) {
			const report = `${name}-${from("github.run_attempt")}`;
			// A rerun of the other job keeps this output, so it still names the attempt that uploaded.
			expect(check.jobs[job].outputs).toEqual({ report });
			// GitHub reruns a job for 30 days, and a rerun of the macOS jobs alone reads the first attempt's Linux report.
			expect(using(job, "upload-artifact")).toEqual([
				{ name: report, path: expect.stringContaining(from("runner.temp")), "retention-days": 30 },
			]);
		}
	});

	it("sets up Node 26 in every job, the one line Melian supports", () => {
		const pins = Object.entries(check.jobs).flatMap(([job, { steps }]) =>
			steps
				.filter(({ uses }) => uses?.startsWith("actions/setup-node@"))
				.map((step) => [job, step.with["node-version"]]),
		);
		expect(pins).toEqual([
			["check", `\${{ ${"matrix.node"} }}`],
			["test-macos", 26],
			["check-macos", 26],
		]);
		expect(check.jobs.check.strategy.matrix).toEqual({ node: [26] });
	});

	it("installs and runs the very package it packs", () => {
		const { run } = check.jobs.check.steps.find(({ name }) => name === "Pack, install, and run the published CLI");
		expect(run.trim().split("\n")).toEqual([
			'npm run pack -- "$RUNNER_TEMP/release"',
			'scripts/try-package.sh "$RUNNER_TEMP"/release/melian-*.tgz',
		]);
	});

	// Each leg of a matrix would overwrite the one output.
	it("uploads the Linux report from one leg alone", () => {
		expect(check.jobs.check.strategy.matrix).toEqual({ node: [26] });
	});
});
