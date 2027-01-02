import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const here = (path) => fileURLToPath(new URL(path, import.meta.url));
const script = here("state-rulesets.sh");
const workflow = parse(readFileSync(here("../.github/workflows/melian-state-prune.yml"), "utf8"));
const { steps } = workflow.jobs.prune;
const actions = (expression) => `\${{ ${expression} }}`;

describe("the melian state prune workflow", () => {
	it("starts once a day or by hand, and by hand removes nothing unless asked", () => {
		expect(workflow.on).toEqual({
			schedule: [{ cron: "37 2 * * *" }],
			workflow_dispatch: {
				inputs: { remove: { description: expect.any(String), type: "boolean", default: false } },
			},
		});
	});

	it("holds a token that writes contents and reads pull requests, and no other login or Environment", () => {
		expect(workflow.permissions).toEqual({ contents: "write", "pull-requests": "read" });
		expect(Object.keys(workflow.jobs)).toEqual(["prune"]);
		expect([workflow.jobs.prune.permissions, workflow.jobs.prune.environment]).toEqual([undefined, undefined]);
		expect(JSON.stringify(workflow)).not.toContain("secrets.");
	});

	it("checks out its own commit alone, and leaves no token in the checkout", () => {
		const checkouts = steps.filter((step) => step.uses?.startsWith("actions/checkout@"));
		expect(checkouts.map((step) => step.with)).toEqual([{ "persist-credentials": false }]);
	});

	it("refuses another branch, then missing rulesets, before it installs or runs anything", () => {
		expect(steps.map((step) => step.name ?? step.run ?? step.uses.split("@")[0])).toEqual([
			"Refuse any branch but the default",
			"actions/checkout",
			"Refuse unless rulesets keep the default branch and melian/state",
			"actions/setup-node",
			"npm ci --ignore-scripts",
			"Remove the records of pull requests merged more than 14 days ago",
		]);
		expect(steps[2]).toMatchObject({
			env: { GH_TOKEN: actions("github.token"), REPOSITORY: actions("github.repository") },
			run: "bash scripts/state-rulesets.sh",
		});
	});

	it("runs only for the default branch, whatever it is called", () => {
		expect(steps[0].env).toEqual({
			GH_TOKEN: actions("github.token"),
			REPOSITORY: actions("github.repository"),
			REF: actions("github.ref"),
		});
		const dir = mkdtempSync(join(tmpdir(), "state-prune-"));
		try {
			writeFileSync(
				join(dir, "gh"),
				'#!/bin/sh\n[ "$*" = "api repos/o/r --jq .default_branch" ] || exit 9\n[ -n "$DEFAULT" ] || exit 1\nprintf %s "$DEFAULT"\n',
			);
			chmodSync(join(dir, "gh"), 0o755);
			const step = (REF, DEFAULT) => {
				const env = { PATH: `${dir}:${process.env.PATH}`, REPOSITORY: "o/r", REF, DEFAULT };
				const ran = spawnSync("bash", ["-e", "-c", steps[0].run], { encoding: "utf8", env });
				return [ran.status, ran.stdout];
			};
			// It names neither branch, since a name can hold characters that make a public log misread.
			const refused = [1, "::error::this run is not known to be of the default branch, so nothing is removed\n"];
			expect(step("refs/heads/main", "main")).toEqual([0, ""]);
			expect(step("refs/heads/trunk", "trunk")).toEqual([0, ""]);
			expect(step("refs/heads/feature", "main")).toEqual(refused);
			expect(step("refs/tags/main", "main")).toEqual(refused);
			expect(step("refs/heads/", "")).toEqual(refused);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("passes --apply on the schedule, or by hand when asked, and nothing else", () => {
		const { env, run } = steps.at(-1);
		expect(env).toEqual({
			GH_TOKEN: actions("github.token"),
			APPLY: actions("(github.event_name == 'schedule' || inputs.remove) && '--apply' || ''"),
		});
		const dir = mkdtempSync(join(tmpdir(), "state-prune-"));
		try {
			for (const name of ["gh", "node"]) {
				writeFileSync(
					join(dir, name),
					`#!/bin/sh\necho ${name} "$@" "$MELIAN_STATE_DIR"\n[ ${name} = gh ] || exit "$CODE"\n`,
				);
				chmodSync(join(dir, name), 0o755);
			}
			mkdirSync(join(dir, "temp"));
			const ran = (APPLY, CODE = "0") =>
				spawnSync("bash", ["-e", "-c", run], {
					encoding: "utf8",
					env: { PATH: `${dir}:${process.env.PATH}`, RUNNER_TEMP: join(dir, "temp"), APPLY, CODE },
				});
			const step = (APPLY) => ran(APPLY).stdout.split("\n");
			// The run fails as the command does, which is how a person hears of it.
			expect([ran("--apply").status, ran("--apply", "1").status, ran("", "1").status]).toEqual([0, 1, 1]);
			const state = join(dir, "temp/state");
			const command = "node packages/cli/bin/melian.js records prune";
			expect(step("--apply")).toEqual([
				expect.stringMatching(/^gh auth setup-git/),
				`${command} --apply ${state}`,
				"",
			]);
			expect(step("")).toEqual([expect.stringMatching(/^gh auth setup-git/), `${command} ${state}`, ""]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("the rulesets a job that writes contents needs", () => {
	it("refuses unless rulesets no token may bypass keep the default branch and melian/state", () => {
		const jq = '.[] | "\\(.type) \\(.ruleset_id)"';
		const dir = mkdtempSync(join(tmpdir(), "state-rulesets-"));
		try {
			// A fake gh answers only the repository's default branch, the rules of a branch, in the form the step's jq asks
			// for, and each ruleset's bypass for this token. The default branch's rules sit on RULED, and any other branch
			// has none, as GitHub answers for a branch no ruleset targets.
			writeFileSync(
				join(dir, "gh"),
				[
					"#!/bin/sh",
					'case "$2" in repos/o/r/rulesets/*)',
					'  [ "$1 $3 $4" = "api --jq .current_user_can_bypass" ] || exit 9',
					'  if [ "$2" = "repos/o/r/rulesets/$ODD" ]; then printf "%s" "$ODD_BYPASS"; else printf never; fi',
					"  exit ;;",
					"esac",
					'if [ "$2" = repos/o/r ]; then [ "$1 $3 $4" = "api --jq .default_branch" ] || exit 9; [ "$DEFAULT" = fail ] && { printf "%s" "{\\"message\\":\\"Not Found\\"}"; exit 1; }; printf "%s" "$DEFAULT"; exit; fi',
					'[ "$1 $3" = "api --jq" ] && [ "$4" = "$JQ" ] || exit 9',
					'if [ "$2" = "repos/o/r/rules/branches/$RULED" ]; then [ "$MAIN" = fail ] && exit 1; printf "%s" "$MAIN"; exit; fi',
					'if [ "$2" = repos/o/r/rules/branches/melian/state ]; then printf "%s" "$STATE"; exit; fi',
					'case "$2" in repos/o/r/rules/branches/*) exit ;; esac',
					"exit 9",
					"",
				].join("\n"),
			);
			chmodSync(join(dir, "gh"), 0o755);
			const main = ["deletion 1", "non_fast_forward 1", "pull_request 2", "merge_queue 2"];
			const state = ["deletion 3", "non_fast_forward 3"];
			const step = (env = {}) => {
				const ran = spawnSync("bash", [script], {
					encoding: "utf8",
					env: {
						PATH: `${dir}:${process.env.PATH}`,
						REPOSITORY: "o/r",
						JQ: jq,
						DEFAULT: "main",
						RULED: "main",
						MAIN: main.join("\n"),
						STATE: state.join("\n"),
						ODD: "",
						ODD_BYPASS: "",
						...env,
					},
				});
				return [ran.status, ran.stdout];
			};
			expect(step()).toEqual([0, ""]);
			for (const type of ["deletion", "non_fast_forward", "pull_request", "merge_queue"])
				expect(step({ MAIN: main.filter((line) => !line.startsWith(`${type} `)).join("\n") })).toEqual([
					1,
					`::error::no ruleset applies ${type} to the default branch, so nothing is written\n`,
				]);
			for (const type of ["deletion", "non_fast_forward"])
				expect(step({ STATE: state.filter((line) => !line.startsWith(`${type} `)).join("\n") })).toEqual([
					1,
					`::error::no ruleset applies ${type} to melian/state, so nothing is written\n`,
				]);
			expect(step({ STATE: "" })).toEqual([
				1,
				"::error::no ruleset applies deletion to melian/state, so nothing is written\n",
			]);
			expect(step({ MAIN: "fail" })).toEqual([
				1,
				"::error::GitHub did not answer which rules apply to the default branch, so nothing is written\n",
			]);
			for (const [odd, bypass] of [
				["2", "always"],
				["3", "pull_requests_only"],
				["2", "\u001b[2K\n::error::forged"],
			])
				expect(step({ ODD: odd, ODD_BYPASS: bypass })).toEqual([
					1,
					`::error::ruleset ${odd} on ${odd === "2" ? "the default branch" : "melian/state"} is not known to keep this job's token from bypassing it, so nothing is written\n`,
				]);
			expect(step({ ODD: "1", ODD_BYPASS: "" })).toEqual([
				1,
				"::error::ruleset 1 on the default branch is not known to keep this job's token from bypassing it, so nothing is written\n",
			]);
			expect(step({ STATE: [...state, "deletion x"].join("\n") })).toEqual([
				1,
				"::error::a rule on melian/state names no ruleset ID\n",
			]);
			// The rules that keep the token from pushing are the default branch's, whatever its name.
			expect(step({ DEFAULT: "trunk" })).toEqual([
				1,
				"::error::no ruleset applies deletion to the default branch, so nothing is written\n",
			]);
			expect(step({ DEFAULT: "trunk", RULED: "trunk" })).toEqual([0, ""]);
			// A rule that names no ruleset proves nothing, and a name's own marks reach GitHub as part of the name.
			for (const id of ["", "\t", "x", "1 x"])
				expect(step({ MAIN: [`deletion ${id}`, ...main.slice(1)].join("\n") }), id).toEqual([
					1,
					"::error::no ruleset applies deletion to the default branch, so nothing is written\n",
				]);
			expect(step({ DEFAULT: "a#b?c%d", RULED: "a%23b%3Fc%25d" })).toEqual([0, ""]);
			expect(
				step({
					DEFAULT: "trunk",
					RULED: "trunk",
					MAIN: main.filter((line) => !line.startsWith("merge_queue ")).join("\n"),
				}),
			).toEqual([1, "::error::no ruleset applies merge_queue to the default branch, so nothing is written\n"]);
			expect(step({ DEFAULT: "fail" })).toEqual([
				1,
				"::error::GitHub did not answer which branch is the default, so nothing is written\n",
			]);
			expect(step({ DEFAULT: "" })).toEqual([
				1,
				"::error::GitHub did not answer which branch is the default, so nothing is written\n",
			]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
