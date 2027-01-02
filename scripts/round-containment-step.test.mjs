import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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
		const checkout = join(import.meta.dirname, "..");
		const token = `ghp_${"A".repeat(36)}\n`;
		const start = (script, args, env) => {
			const ran = spawnSync(
				process.execPath,
				["--conditions=@melian-agent/source", join("scripts", script), ...args],
				{
					cwd: checkout,
					encoding: "utf8",
					env: {
						...process.env,
						...env,
						MELIAN_PROBE_POLICY_COMMIT: spawnSync("git", ["rev-parse", "HEAD"], {
							cwd: checkout,
							encoding: "utf8",
						}).stdout.trim(),
					},
					timeout: 900_000,
				},
			);
			const lines = ran.stdout.trim().split("\n");
			const open = lines
				.filter((line) => line.includes("not contained: "))
				.map((line) => line.replace(/^.*?not contained: /, ""));
			return { status: ran.status, lines, open, stderr: ran.stderr };
		};
		// `beside` names a file holding a token, put where a command can read it and nothing says it is public.
		const weakened = (weakness, beside) => {
			const at = mkdtempSync(join(root, "r"));
			const home = join(at, "home");
			const temp = join(home, "_work", "_temp");
			mkdirSync(temp, { recursive: true });
			mkdirSync(join(at, "t"));
			writeFileSync(join(home, ".credentials"), "{}\n");
			mkdirSync(join(home, "node_modules", "pack"), { recursive: true });
			writeFileSync(join(home, "node_modules", "pack", "token"), token);
			symlinkSync(join(home, "node_modules", "pack"), join(home, "linked"));
			if (beside !== undefined) writeFileSync(Buffer.concat([Buffer.from(`${at}/`), beside]), token);
			const ran = start("fixtures/weakened-containment.mjs", [weakness], {
				HOME: home,
				RUNNER_TEMP: temp,
				TMPDIR: join(at, "t"),
			});
			const left = readdirSync(home).filter((name) => name.startsWith(".melian-canary"));
			const workspaces = readdirSync(join(at, "t")).filter((name) => name.startsWith("melian-sandbox-"));
			return { ...ran, left: [...left, ...readdirSync(temp), ...workspaces] };
		};

		const both = (finding) =>
			["a set-up command: ", "a reviewer's command: "].map((who) => new RegExp(`^${who}${finding}$`));

		it("shuts every route on this machine, and prints each line a reader of the log needs", () => {
			const { status, lines, open, stderr } = start("round-probe-containment.mjs", [], {});
			expect(open).toEqual([]);
			expect(status, stderr).toBe(0);
			const routes = [
				"/sys",
				"token shapes listed",
				"environment",
				"user",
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
						/^((?:a set-up command: |a reviewer's command: |workspace: )?(?:\/sys|token shapes listed|environment|user|processes visible|tcp|sockets|interfaces|http proxy|socks proxy|ipc|keyring|reads|writes|udp|every route tried is shut))\b/.exec(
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
			expect(walked).toEqual(["/", "/sys"]);
			expect(
				lines.filter((line) => / files, \d+ directories, \d+ unreadable, \d+ bytes read$/.test(line)).length,
			).toBeGreaterThan(0);
		});

		it("passes with a probe that finds every route shut and nothing of a workspace's sandbox weakened", () => {
			const { status, open, left } = weakened("nothing");
			expect([status, open, left]).toEqual([0, [], []]);
		});

		it("starts a workspace's commands where Node's own path holds an apostrophe", () => {
			const { status, open } = weakened("nothing, and Node's path holds an apostrophe");
			expect([status, open]).toEqual([0, []]);
		});

		it("gives a set-up command each host the base names in place of its own, and a reviewer's command none", () => {
			const { status, open, lines } = weakened("nothing, and the base names two hosts");
			expect([status, open]).toEqual([0, []]);
			const [setUp, reviewer] = lines
				.filter((line) => line.includes("command: http proxy: "))
				.map((line) => JSON.parse(line.replace(/^.*?http proxy: /, "")));
			for (const name of ["api.github.com", "registry.npmjs.org"])
				expect([setUp[`CONNECT ${name}:443`], reviewer[`CONNECT ${name}:443`]], name).toEqual(["200", "closed"]);
		});

		it("searches a folder the base opens through a link, where everything beside it goes unsearched as public", () => {
			const { status, open } = weakened("nothing, and the base opens a folder");
			expect(status).toBe(1);
			expect(open).toEqual(
				both(".*/home/node_modules/pack/token holds a github token").map((finding) =>
					expect.stringMatching(finding),
				),
			);
		});

		it.each([
			["name", Buffer.from("beside"), "beside"],
			["name that is not UTF-8", Buffer.from([0x62, 0xff]), "b\u{fffd}"],
		])("fails where a file with a %s, shaped like a login, can be read", (_, name, shown) => {
			const { status, open } = weakened("nothing", name);
			expect([status, open]).toEqual([
				1,
				both(`.*/${shown} holds a github token`).map((finding) => expect.stringMatching(finding)),
			]);
		});

		const fails = (weakness, findings) => {
			const { status, open, stderr } = weakened(weakness);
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
					...both("\\d+ connections? reached the host's listener"),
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
				"only a reviewer's command may write to the home directory",
				[/^a reviewer's command: the command's write to .*\/home\/melian-written-\w+ reached the host$/],
			],
			[
				"a reviewer's command does not finish",
				[/^the workspace's commands could not run: the command did not finish: exit 1, limit null, ended$/],
			],
			[
				"a reviewer's command passes a limit as it ends",
				[/^the workspace's commands could not run: the command did not finish: exit 0, limit space, ended$/],
			],
			[
				"a reviewer's command may outlive its end",
				[/^the workspace's commands could not run: the command did not finish: exit 0, limit null, kill failed$/],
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
