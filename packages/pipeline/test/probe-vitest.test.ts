import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { Probe } from "../src/probe.ts";
import { proberInstructions } from "../src/probing.ts";

// A prober runs one of the repository's test files from the probe's read-only checkout with the command its
// instructions give, under the real sandbox, as issue #690 asks. Where the sandbox cannot run, the suite skips, unless
// MELIAN_PROBE_SANDBOX=1 says this host must run it.

const availability = await Probe.availability();
const required = process.env.MELIAN_PROBE_SANDBOX === "1";
const reason = availability.available ? "" : availability.reason;
const checkout = fileURLToPath(new URL("../../..", import.meta.url));

describe.skipIf(!availability.available && !required)(
	`a probe running a repository test file${reason ? ` (${reason})` : ""}`,
	{ timeout: 120_000 },
	() => {
		it("runs one with the Vitest command the prober's instructions give", async () => {
			const command = proberInstructions("trust-boundary", "POLICY", 60_000).match(
				/node (node_modules\/vitest\/vitest\.mjs [^<]*)<file>/,
			);
			expect(command).not.toBeNull();
			const args = [...(command?.[1].trim().split(" ") ?? []), "packages/core/test/node-range.test.ts"];
			const script = [
				'import { spawnSync } from "node:child_process";',
				`const run = spawnSync(process.execPath, ${JSON.stringify(args)}, { encoding: "utf8" });`,
				"process.stdout.write(run.stdout + run.stderr);",
				"process.exit(run.status ?? 1);",
				"",
			].join("\n");
			const commit = execFileSync("git", ["-C", checkout, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
			const probe = await Probe.open(
				{ script },
				{
					head: { checkout, commit },
					writer: { trusted: true, by: "writer" },
					trustWriters: true,
					timeout: 90_000,
					// melian.yaml's probe conditions, as a review passes them.
					conditions: ["@melian-agent/source"],
				},
			);
			try {
				const result = await probe.run();
				expect({ exitCode: result.exitCode, timedOut: result.timedOut }, result.output).toEqual({
					exitCode: 0,
					timedOut: false,
				});
				expect(result.output).toMatch(/Test Files .*1 passed/);
			} finally {
				await probe.close();
			}
		});

		it("runs a check of the prober's own under TMPDIR that imports the checkout's source by absolute path", async () => {
			expect(proberInstructions("trust-boundary", "POLICY", 60_000)).toContain(
				"write a script under TMPDIR, run it with node, and import the repository's modules by absolute path under the checkout",
			);
			const script = [
				'import { spawnSync } from "node:child_process";',
				'import { writeFileSync } from "node:fs";',
				'import { join } from "node:path";',
				'const check = join(process.env.TMPDIR ?? "", "check.ts");',
				'const source = join(process.cwd(), "packages/pipeline/src/probing.ts");',
				"writeFileSync(check, 'import { proberInstructions } from ' + JSON.stringify(source) + '; console.log(typeof proberInstructions);');",
				'const run = spawnSync(process.execPath, [check], { encoding: "utf8", env: { ...process.env } });',
				"process.stdout.write(run.stdout + run.stderr);",
				"process.exit(run.status ?? 1);",
				"",
			].join("\n");
			const commit = execFileSync("git", ["-C", checkout, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
			const probe = await Probe.open(
				{ script },
				{
					head: { checkout, commit },
					writer: { trusted: true, by: "writer" },
					trustWriters: true,
					timeout: 90_000,
					conditions: ["@melian-agent/source"],
				},
			);
			try {
				const result = await probe.run();
				expect(
					{ exitCode: result.exitCode, answered: result.output.split("\n").includes("function") },
					result.output,
				).toEqual({ exitCode: 0, answered: true });
			} finally {
				await probe.close();
			}
		});
	},
);
