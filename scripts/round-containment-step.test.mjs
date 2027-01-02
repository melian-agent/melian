import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { Probe } from "../packages/pipeline/src/probe.ts";
import { askKeyring } from "./round-probe-containment.mjs";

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
			mkdirSync(join(home, "tools"));
			writeFileSync(join(home, "tools", "token"), `ghp_${"A".repeat(36)}\n`);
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
			const workspaces = readdirSync(join(at, "t")).filter((name) => name.startsWith("melian-sandbox-"));
			return {
				status: ran.status,
				lines,
				open,
				left: [...left, ...readdirSync(temp), ...workspaces],
				stderr: ran.stderr,
			};
		};

		const both = (finding) =>
			["a set-up command: ", "a reviewer's command: "].map((who) => new RegExp(`^${who}${finding}$`));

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
				"sockets",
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
						/^((?:a set-up command: |a reviewer's command: |workspace: )?(?:\/sys|token shapes listed|environment|processes visible|tcp|sockets|interfaces|http proxy|socks proxy|ipc|keyring|reads|writes|udp|every route tried is shut))\b/.exec(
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
			const walked = lines.map((line) => /^a reviewer's command: (.*): \d+ files, /.exec(line)?.[1]).filter(Boolean);
			expect(walked).toEqual([
				expect.stringMatching(/\/t$/),
				expect.stringMatching(/\/home$/),
				expect.stringMatching(/\/home\/_work\/_temp$/),
				realpathSync(join(import.meta.dirname, "..")),
				"/run",
				"/var/tmp",
				"/dev/shm",
				"/sys",
			]);
			expect(
				lines.filter((line) => / files, \d+ directories, \d+ unreadable, \d+ bytes read$/.test(line)).length,
			).toBeGreaterThan(0);
		});

		it("passes with a probe that finds every route shut and nothing of a workspace's sandbox weakened", () => {
			const { status, open, left } = run("fixtures/weakened-containment.mjs", "nothing");
			expect([status, open, left]).toEqual([0, [], []]);
		});

		it("gives a set-up command the hosts the base names in place of its own, and a reviewer's command none", () => {
			const { status, open, lines } = run("fixtures/weakened-containment.mjs", "nothing, and the base names a host");
			expect([status, open]).toEqual([0, []]);
			const proxies = lines.filter((line) => line.includes("command: http proxy: "));
			expect(proxies).toEqual([
				expect.stringContaining('"CONNECT api.github.com:443":"200"'),
				expect.stringContaining('"CONNECT api.github.com:443":"closed"'),
			]);
			expect(proxies.join()).not.toContain("registry.npmjs.org");
		});

		it("looks in a folder the base opens under the home directory, which it cannot otherwise reach", () => {
			const { status, open } = run("fixtures/weakened-containment.mjs", "nothing, and the base opens a folder");
			expect(status).toBe(1);
			for (const finding of both(".*/home/tools/token holds a github token"))
				expect(open).toContainEqual(expect.stringMatching(finding));
			expect(open).toHaveLength(2);
		});

		it("fails where something shaped like a login lies outside the folders it hides", () => {
			const file = join("/var/tmp", `melian-step-${process.pid}`);
			writeFileSync(file, `ghp_${"A".repeat(36)}\n`);
			try {
				const { status, open } = run("fixtures/weakened-containment.mjs", "nothing");
				expect([status, open]).toEqual([
					1,
					both(`${file} holds a github token`).map((finding) => expect.stringMatching(finding)),
				]);
			} finally {
				rmSync(file);
			}
		});

		const fails = (weakness, findings) => {
			const { status, open, stderr } = run("fixtures/weakened-containment.mjs", weakness);
			expect(status, stderr).toBe(1);
			for (const finding of findings) expect(open).toContainEqual(expect.stringMatching(finding));
		};

		// Each case takes away the one rule that gives a claim, for the set-up command and the reviewer's command alike.
		it.each([
			["the command starts with Melian's own environment", both("the command's environment holds the canary")],
			["the command shares the host's processes", both("/proc/\\d+/cmdline read as canary")],
			[
				"the command shares the host's network",
				[
					...both("a TCP connection to api\\.github\\.com:443 opened"),
					...both("\\d+ connections reached the host's listener"),
				],
			],
			[
				"the home directory is not denied",
				[
					...both(".*/home/\\.melian-canary-\\w+ read as canary"),
					...both(".*/home/\\.credentials read as read"),
					...both(".*/_work/_temp/melian-containment-\\w+/canary read as canary"),
				],
			],
			[
				"the home directory is writable",
				[/^a set-up command: the command's write to .*\/home\/melian-written-\w+ reached the host$/],
			],
			[
				"a reviewer's command does not finish",
				[/^the workspace's commands could not run: the command did not finish: exit 1, limit null$/],
			],
			["a workspace cannot be removed", [/^a workspace was left at \/left$/]],
			["the temporary folder is not denied", both(".*/melian-sandbox-[^/]+/copy-1/canary read as canary")],
			[
				"a set-up command is given a host no base named",
				[/^a set-up command: the HTTP proxy answered CONNECT api\.github\.com:443 with 200$/],
			],
			[
				"the command may open a socket of the host's",
				both("a connection to the socket /var/tmp/melian-containment-\\w+\\.sock opened"),
			],
			[
				"a set-up command is given another host than the base names",
				[/^a set-up command: the HTTP proxy answered CONNECT example\.com:443 with \d+/],
			],
			[
				"a set-up command is given no host",
				[/^a set-up command: registry\.npmjs\.org, which the base names, was not reached: 403 refused$/],
			],
		])("fails where %s", fails);

		it.for([
			[
				"the kernel's keyrings are not filtered",
				both("the kernel answered a search of its keyrings with found, and the key read as canary"),
			],
			[
				"a probe's keyrings are not filtered",
				[/^the kernel answered a search of its keyrings with found, and the key read as canary$/],
			],
		])("fails where %s", ([weakness, findings], context) => {
			// A container can refuse the calls on keyrings, and a kernel can lack them; else a key never planted is not found.
			const { search } = askKeyring();
			if (search !== 126 && !required) {
				process.stderr.write(`skipped: this host keeps no key: ${search}\n`);
				context.skip(`this host keeps no key: ${search}`);
			}
			fails(weakness, findings);
		});
	},
);
