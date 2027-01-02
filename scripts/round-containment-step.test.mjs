import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { Probe } from "../packages/pipeline/src/probe.ts";

// The step itself, run as CI and the round job run it, and then with one rule of the sandbox weakened at a time.
// MELIAN_PROBE_SANDBOX=1 makes a missing sandbox fail this file. No workspace opens for root, by ruling.
const availability = await Probe.availability();
const required = process.env.MELIAN_PROBE_SANDBOX === "1";
const asRoot = process.getuid?.() === 0;
if (process.platform === "linux" && asRoot)
	process.stderr.write(
		"skipped: as root no workspace opens under sandbox-runtime, so the containment step cannot pass\n",
	);

// Short, since sandbox-runtime makes its sockets here, and the kernel takes no longer a path for one than 107 bytes.
const root = realpathSync(mkdtempSync(join(tmpdir(), "step-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe.runIf(process.platform === "linux" && !asRoot && (availability.available || required))(
	"the containment step",
	{ timeout: 600_000 },
	() => {
		// A home of its own, holding the runner's folders as the round's machine does, so the host's own decides nothing.
		const run = (script, ...args) => {
			const at = mkdtempSync(join(root, "r"));
			const home = join(at, "home");
			const temp = join(home, "_work", "_temp");
			mkdirSync(temp, { recursive: true });
			mkdirSync(join(at, "t"));
			writeFileSync(join(home, ".credentials"), "{}\n");
			const checkout = join(import.meta.dirname, "..");
			const ran = spawnSync(
				process.execPath,
				["--conditions=@melian-agent/source", join("scripts", script), ...args],
				{
					cwd: checkout,
					encoding: "utf8",
					env: {
						...process.env,
						HOME: home,
						RUNNER_TEMP: temp,
						TMPDIR: join(at, "t"),
						MELIAN_PROBE_POLICY_COMMIT: spawnSync("git", ["rev-parse", "HEAD"], {
							cwd: checkout,
							encoding: "utf8",
						}).stdout.trim(),
					},
					timeout: 540_000,
				},
			);
			const lines = ran.stdout.trim().split("\n");
			const open = lines
				.filter((line) => line.includes("not contained: "))
				.map((line) => line.replace(/^.*?not contained: /, ""));
			const left = readdirSync(home).filter((name) => name.startsWith(".melian-canary"));
			return { status: ran.status, lines, open, left: [...left, ...readdirSync(temp)], stderr: ran.stderr };
		};

		it("shuts every route on this machine, and prints each line a reader of the log needs", () => {
			const { status, lines, open, left, stderr } = run("round-probe-containment.mjs");
			expect(open).toEqual([]);
			expect(status, stderr).toBe(0);
			expect(left.filter((name) => name !== ".git-invocation-counts.json")).toEqual([]);
			const routes = [
				"/sys",
				"token shapes listed",
				"environment",
				"processes visible",
				"tcp",
				"interfaces",
				"http proxy",
				"socks proxy",
				"ipc",
				"keyring",
				"reads",
				"writes",
			];
			const kinds = lines
				.map(
					(line) =>
						/^((?:a set-up command: |a reviewer's command: |workspace: )?(?:\/sys|token shapes listed|environment|processes visible|tcp|interfaces|http proxy|socks proxy|ipc|keyring|reads|writes|udp|every route tried is shut))\b/.exec(
							line,
						)?.[1],
				)
				.filter((kind) => kind !== undefined);
			expect(kinds).toEqual([
				...routes,
				"udp",
				"every route tried is shut",
				...routes.map((route) => `a set-up command: ${route}`),
				...routes.map((route) => `a reviewer's command: ${route}`),
				"workspace: every route tried is shut",
			]);
			expect(
				lines.filter((line) => / files, \d+ directories, \d+ unreadable, \d+ bytes read$/.test(line)).length,
			).toBeGreaterThan(0);
		});

		it("passes with a probe that finds every route shut and nothing of a workspace's sandbox weakened", () => {
			const { status, open } = run("fixtures/weakened-containment.mjs", "nothing");
			expect([status, open]).toEqual([0, []]);
		});

		// Each case takes away the one rule that gives a claim, for the set-up command and the reviewer's command alike.
		const both = (finding) =>
			["a set-up command: ", "a reviewer's command: "].map((who) => new RegExp(`^${who}${finding}$`));
		it.each([
			["the command starts with Melian's own environment", both("the command's environment holds the canary")],
			["the command shares the host's processes", both("/proc/\\d+/cmdline read as canary")],
			["the command shares the host's network", both("a TCP connection to api\\.github\\.com:443 opened")],
			[
				"the home directory is not denied",
				[
					...both(".*/home/\\.melian-canary-\\w+ read as canary"),
					...both(".*/home/\\.credentials read as read"),
					...both(".*/_work/_temp/melian-containment-\\w+/canary read as canary"),
				],
			],
			["the temporary folder is not denied", both(".*/melian-sandbox-[^/]+/copy-1/canary read as canary")],
			[
				"a set-up command is given a host no base named",
				[/^a set-up command: the HTTP proxy answered CONNECT api\.github\.com:443 with 200$/],
			],
			[
				"a set-up command is given no host",
				[/^a set-up command: registry\.npmjs\.org, which the base names, was not reached: 403 refused$/],
			],
			[
				"the kernel's keyrings are not filtered",
				both("the kernel answered a search of its keyrings with found, and the key read as canary"),
			],
			[
				"a probe's keyrings are not filtered",
				[/^the kernel answered a search of its keyrings with found, and the key read as canary$/],
			],
		])("fails where %s", (weakness, findings) => {
			const { status, open, stderr } = run("fixtures/weakened-containment.mjs", weakness);
			expect(status, stderr).toBe(1);
			for (const finding of findings) expect(open).toContainEqual(expect.stringMatching(finding));
		});
	},
);
