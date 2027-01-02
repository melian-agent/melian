import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

const read = (name) =>
	parse(readFileSync(fileURLToPath(new URL(`../.github/workflows/${name}`, import.meta.url)), "utf8"));
const workflow = read("release.yml");
const { prepare, publish, after } = workflow.jobs;
const from = (expression) => `\${{ ${expression} }}`;
const step = (job, name) => job.steps.find((each) => each.name === name);
const names = (job) => job.steps.map((each) => each.name ?? each.run ?? each.uses.split("@")[0]);

describe("the release workflow", () => {
	it("gives everyone a version only when a person starts it, and names its channels in one place", () => {
		expect(workflow.on).toEqual({
			schedule: [{ cron: "23 17 * * *" }],
			workflow_dispatch: {
				inputs: {
					from: { description: expect.any(String), required: true },
					to: { description: expect.any(String), required: true },
				},
			},
		});
		expect(workflow.env).toEqual({ CHANNEL: from("github.event_name == 'workflow_dispatch' && 'latest' || 'next'") });
		const jobs = JSON.stringify(workflow.jobs).replaceAll("ubuntu-latest", "");
		expect(jobs.match(/latest/g)).toEqual(["latest"]);
		expect(step(prepare, "Make the package, or say why there is nothing to publish").run).toContain("latest");
		for (const job of Object.values(workflow.jobs))
			for (const { env } of [job, ...job.steps]) expect(env ?? {}).not.toHaveProperty("CHANNEL");
	});

	it("lets one job alone prove itself to npm, in the one Environment npm trusts, and holds no stored login", () => {
		expect(workflow.permissions).toEqual({});
		expect(Object.keys(workflow.jobs)).toEqual(["prepare", "publish", "after"]);
		expect([prepare, publish, after].map(({ permissions, environment }) => [permissions, environment])).toEqual([
			[{ contents: "read", actions: "read" }, undefined],
			[{ "id-token": "write" }, "npm"],
			[undefined, undefined],
		]);
		expect(JSON.stringify(workflow)).not.toContain("secrets");
	});

	it("publishes with two actions of GitHub's and npm, and runs nothing of ours or the package's there", () => {
		expect(names(publish)).toEqual(["actions/setup-node", "actions/download-artifact", "Publish it"]);
		expect(publish.steps[2]).toEqual({
			name: "Publish it",
			env: { VERSION: from("needs.prepare.outputs.version"), COMMIT: from("needs.prepare.outputs.commit") },
			run: [
				'npm publish ./melian-*.tgz --ignore-scripts --tag "$CHANNEL"',
				'echo "Published melian $VERSION as $CHANNEL, from commit $COMMIT." >> "$GITHUB_STEP_SUMMARY"',
				"",
			].join("\n"),
		});
	});

	it("pins each action to the commit the check workflow uses", () => {
		const uses = ({ jobs }) => Object.values(jobs).flatMap(({ steps }) => steps.flatMap((each) => each.uses ?? []));
		for (const action of uses(workflow)) expect(uses(read("check.yml"))).toContain(action);
	});

	it("keeps the file before anything in it runs, and publishes that very file once it has run well", () => {
		expect(names(prepare)).toEqual([
			"Refuse unless the npm Environment takes the default branch alone",
			"actions/checkout",
			"actions/setup-node",
			"npm ci --ignore-scripts",
			"Make the package, or say why there is nothing to publish",
			"actions/upload-artifact",
			"Let probes run under bubblewrap",
			"Install and run the package as a user does",
		]);
		const name = `release-${from("github.run_attempt")}`;
		expect(prepare.steps[5].with).toEqual({
			name,
			path: `${from("runner.temp")}/release/melian-*.tgz`,
			"if-no-files-found": "error",
			"retention-days": 1,
		});
		expect(prepare.outputs.artifact).toBe(name);
		expect(publish.steps[1].with).toEqual({ name: from("needs.prepare.outputs.artifact") });
		expect(prepare.steps[7].run).toBe('scripts/try-package.sh "$RUNNER_TEMP"/release/melian-*.tgz');
		expect([publish.needs, after.needs]).toEqual(["prepare", ["prepare", "publish"]]);
	});

	it("does no more when there is nothing to publish", () => {
		expect(prepare.steps.slice(5).map((each) => each.if)).toEqual(Array(3).fill("steps.make.outputs.version"));
		expect(publish.if).toBe("needs.prepare.outputs.version");
		// A job whose need was skipped is skipped, unless it says otherwise.
		expect(after.if).toBeUndefined();
	});

	it("reads the whole history, and leaves no token in the checkout", () => {
		expect(prepare.steps[1].with).toEqual({ "fetch-depth": 0, "persist-credentials": false });
	});

	it("runs one release at a time, each job bounded, on Node 26", () => {
		expect(workflow.concurrency).toEqual({ group: "release", "cancel-in-progress": false });
		for (const job of Object.values(workflow.jobs)) {
			expect(job["timeout-minutes"]).toBeLessThanOrEqual(30);
			expect(
				job.steps.filter(({ uses }) => uses?.startsWith("actions/setup-node@")).map((each) => each.with),
			).toEqual([{ "node-version": 26 }]);
		}
	});

	it("puts nothing a person typed into a script's text", () => {
		for (const { steps } of Object.values(workflow.jobs))
			for (const { run = "" } of steps) expect(run).not.toContain("${{");
	});
});

describe("its scripts", () => {
	let dir;
	const program = (name, script) => {
		writeFileSync(join(dir, "bin", name), `#!/bin/bash\n${script}\n`);
		chmodSync(join(dir, "bin", name), 0o755);
	};
	const runs = (job, name, env) => {
		const given = { PATH: `${join(dir, "bin")}:${process.env.PATH}`, RUNNER_TEMP: "/runner", ...env };
		const { status, stdout } = spawnSync("bash", ["-e", "-c", step(job, name).run], {
			cwd: dir,
			encoding: "utf8",
			env: given,
		});
		return [status, stdout];
	};
	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "release-workflow-"));
		mkdirSync(join(dir, "bin"));
	});
	afterEach(() => rmSync(dir, { recursive: true, force: true }));

	it("refuses unless the npm Environment takes the default branch alone", () => {
		const name = "Refuse unless the npm Environment takes the default branch alone";
		expect(step(prepare, name).env).toEqual({
			GH_TOKEN: from("github.token"),
			ENVIRONMENT: `repos/${from("github.repository")}/environments/npm`,
			DEFAULT: from("github.event.repository.default_branch"),
		});
		program(
			"gh",
			`case "$2" in
E) printf '%s' "$POLICY" | jq -r "$4" ;;
E/deployment-branch-policies) printf '%s' "$BRANCHES" | jq -r "$4" ;;
*) exit 9 ;;
esac`,
		);
		const check = (custom, branches, more) =>
			runs(prepare, name, {
				ENVIRONMENT: "E",
				DEFAULT: "main",
				POLICY: JSON.stringify({
					deployment_branch_policy: custom === null ? null : { custom_branch_policies: custom },
				}),
				BRANCHES: JSON.stringify({ branch_policies: branches }),
				...more,
			});
		const main = { type: "branch", name: "main" };
		const refused = [1, "::error::the npm Environment must deploy from the default branch alone\n"];
		expect(check(true, [main])).toEqual([0, ""]);
		expect(check(true, [{ name: "main" }])).toEqual([0, ""]);
		expect(check(null, [main])).toEqual(refused);
		expect(check(false, [main])).toEqual(refused);
		expect(check(true, [])).toEqual(refused);
		expect(check(true, [main, { type: "branch", name: "*" }])).toEqual(refused);
		expect(check(true, [{ type: "tag", name: "main" }])).toEqual(refused);
		expect(check(true, [{ type: "branch", name: "" }], { DEFAULT: "" })).toEqual(refused);
		// An Environment nobody has made yet.
		expect(check(true, [main], { ENVIRONMENT: "none" })[0]).toBe(9);
	});

	it("promotes what it was given on latest, and packs the day's work otherwise", () => {
		const name = "Make the package, or say why there is nothing to publish";
		expect(step(prepare, name)).toMatchObject({
			id: "make",
			env: { GH_TOKEN: from("github.token"), FROM: from("inputs.from"), TO: from("inputs.to") },
		});
		expect(prepare.outputs).toMatchObject({
			version: from("steps.make.outputs.version"),
			commit: from("steps.make.outputs.commit"),
		});
		program("node", `printf '<%s>' "$@"`);
		expect(runs(prepare, name, { CHANNEL: "latest", FROM: "a b", TO: "$(c)" })).toEqual([
			0,
			"<scripts/release.mjs><promote><a b><$(c)></runner/release>",
		]);
		expect(runs(prepare, name, { CHANNEL: "next", FROM: "", TO: "" })).toEqual([
			0,
			"<scripts/release.mjs><next></runner/release>",
		]);
	});

	it("says what it published, and from which commit, only once npm has taken it", () => {
		writeFileSync(join(dir, "melian-1.2.3.tgz"), "");
		const env = { CHANNEL: "next", VERSION: "1.2.3", COMMIT: "abc", GITHUB_STEP_SUMMARY: join(dir, "summary") };
		program("npm", "exit 7");
		expect(runs(publish, "Publish it", env)[0]).toBe(7);
		expect(existsSync(join(dir, "summary"))).toBe(false);
		program("npm", `printf '<%s>' "$@"`);
		expect(runs(publish, "Publish it", env)).toEqual([
			0,
			"<publish><./melian-1.2.3.tgz><--ignore-scripts><--tag><next>",
		]);
		expect(readFileSync(join(dir, "summary"), "utf8")).toBe("Published melian 1.2.3 as next, from commit abc.\n");
	});

	it("waits for npm to hand out the version, runs it, and fails when it never comes", () => {
		const name = "Install what people now get, and run it";
		expect(step(after, name).env).toEqual({ VERSION: from("needs.prepare.outputs.version") });
		program("sleep", `echo "$1" >> waits`);
		// Each line of `answers` is what one install gets: a version, or nothing when npm refuses.
		program(
			"npm",
			`if [ "$1" = root ]; then echo "$PWD/global"; exit; fi
[ "$*" = "install --global --prefer-online melian@next" ] || exit 9
version=$(sed -n "$(wc -l < waits)p" answers)
[ -n "$version" ] || exit 1
mkdir -p global/melian
echo "{\\"version\\":\\"$version\\"}" > global/melian/package.json`,
		);
		program("melian", `[ "$*" = --help ] && echo "$HELP"`);
		const installs = (answers, HELP = "Usage: melian <command>") => {
			rmSync(join(dir, "global"), { recursive: true, force: true });
			writeFileSync(join(dir, "waits"), "");
			writeFileSync(join(dir, "answers"), `${answers.join("\n")}\n`);
			const result = runs(after, name, { CHANNEL: "next", VERSION: "1.2.3", HELP });
			return [...result, readFileSync(join(dir, "waits"), "utf8").trim().split("\n")];
		};
		const usage = "Usage: melian <command>\n";
		expect(installs(["1.2.3"])).toEqual([0, usage, ["0"]]);
		expect(installs(["", "1.2.2", "1.2.3"])).toEqual([0, usage, ["0", "30", "60"]]);
		const every = ["0", "30", "60", "120", "240"];
		expect(installs(["1.2.2", "", "1.2.2", "1.2.2", "1.2.2"])).toEqual([
			1,
			"::error::npm gives 1.2.2 for melian@next, and not 1.2.3\n",
			every,
		]);
		expect(installs(Array(5).fill(""))).toEqual([
			1,
			"::error::npm gives nothing for melian@next, and not 1.2.3\n",
			every,
		]);
		expect(installs(["1.2.3"], "no")[0]).toBe(1);
	});
});
