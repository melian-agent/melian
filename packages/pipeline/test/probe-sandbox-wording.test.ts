import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { Probe } from "../src/probe.ts";
import { proberInstructions } from "../src/probing.ts";

// What the prober's instructions say about the sandbox holds for every repository and defers to a lens's own recipe,
// as issue #690 asks. Where the sandbox cannot run, the real-sandbox suite skips, unless MELIAN_PROBE_SANDBOX=1 says
// this host must run it.

const availability = await Probe.availability();
const required = process.env.MELIAN_PROBE_SANDBOX === "1";
const reason = availability.available ? "" : availability.reason;
const checkout = fileURLToPath(new URL("../../..", import.meta.url));
const shared = "The sandbox holds for every repository.";

describe("the prober's paragraph on the sandbox", () => {
	it("defers to the tests lens's own recipe and names no test runner of its own", () => {
		const instructions = proberInstructions("tests", "POLICY", 60_000);
		const recipe = instructions.indexOf("Run the test runner through node, as node node_modules/vitest/vitest.mjs");
		const paragraph = instructions.indexOf(shared);
		expect({ recipe: recipe >= 0, paragraph: paragraph > recipe }).toEqual({ recipe: true, paragraph: true });
		const sandbox = instructions.slice(paragraph, instructions.indexOf("\n", paragraph));
		expect(sandbox).toContain("Where the probes above give this lens's own way to run something, follow that first.");
		expect(sandbox).not.toMatch(/vitest|jest|mocha|--configLoader|\bvite\b/i);
	});
});

describe.skipIf(!availability.available && !required)(
	`a probe following the prober's paragraph on the sandbox${reason ? ` (${reason})` : ""}`,
	{ timeout: 120_000 },
	() => {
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
					// melian.yaml's probe conditions, as a review passes them.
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
