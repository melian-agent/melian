import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { parseLensFile } from "@melian-agent/core";
import { describe, expect, it } from "vitest";
import { unmet } from "../../../test-needs.ts";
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

// The section this repository's lens file `name` gives its prober.
function proberSection(name: string): string {
	const file = join(".melian/lenses", name, "LENS.md");
	return parseLensFile(file, readFileSync(join(checkout, file), "utf8")).prober ?? "";
}

// Runs `script` as a probe of the checkout's HEAD in the real sandbox, as a review of a writer's head does.
async function probed(script: string): Promise<{ exitCode: number | null; output: string }> {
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
		const { exitCode, output } = await probe.run();
		return { exitCode, output };
	} finally {
		await probe.close();
	}
}

describe("the prober's paragraph on the sandbox", () => {
	it("defers to a lens's own recipe, and no wording of Melian's names a test runner", () => {
		const instructions = proberInstructions("tests", "POLICY", 60_000);
		expect(instructions).toContain(shared);
		expect(instructions).not.toMatch(/vitest|jest|mocha|--configLoader|\bvite\b/i);
	});

	it("points to the repository's lens files below it, where their recipe sits", () => {
		const instructions = proberInstructions("tests", "POLICY", 60_000, "tests", "RECIPE");
		const paragraph = instructions.indexOf(shared);
		const sandbox = instructions.slice(paragraph, instructions.indexOf("\n", paragraph));
		expect(sandbox).toContain(
			"Where the probes above, or this repository's lens files below, give this lens's own way to run something, follow that first.",
		);
		expect(instructions.indexOf("RECIPE")).toBeGreaterThan(paragraph);
	});
});

describe(`a probe following the prober's paragraph on the sandbox${reason ? ` (${reason})` : ""}`, {
	timeout: 120_000,
	tags: ["needs-sandbox"],
	meta: unmet("needs-sandbox", !availability.available && !required),
}, () => {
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
		const result = await probed(script);
		expect(
			{ exitCode: result.exitCode, answered: result.output.split("\n").includes("function") },
			result.output,
		).toEqual({ exitCode: 0, answered: true });
	});

	it("runs Vitest by the command the tests lens file gives its prober", async () => {
		const command = /`(node node_modules\/vitest\/vitest\.mjs [^`]*)<file>`/.exec(proberSection("tests"))?.[1];
		expect(command).toBeDefined();
		const [, ...args] = `${command}packages/core/test/pattern.test.ts`.split(" ");
		const script = [
			'import { spawnSync } from "node:child_process";',
			`const run = spawnSync(process.execPath, ${JSON.stringify(args)}, { encoding: "utf8", env: { ...process.env } });`,
			"process.stdout.write(run.stdout + run.stderr);",
			"process.exit(run.status ?? 1);",
			"",
		].join("\n");
		const result = await probed(script);
		expect(
			{ exitCode: result.exitCode, ran: /Tests\s+15 passed/.test(stripVTControlCharacters(result.output)) },
			result.output,
		).toEqual({
			exitCode: 0,
			ran: true,
		});
	});

	it("runs the worked script the trust-boundary-probes lens file gives its prober, as written", async () => {
		const script = /```js\n([\s\S]*?)```/.exec(proberSection("trust-boundary-probes"))?.[1];
		expect(script).toBeDefined();
		const result = await probed(script!);
		expect({ exitCode: result.exitCode, output: result.output.trim() }).toEqual({
			exitCode: 0,
			output: "matchesGlobs(['**'], \".github/workflows/ci.yml\") is true",
		});
	});
});
