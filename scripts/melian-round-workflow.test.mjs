import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

// An Actions expression, `${{ ... }}`, as the workflow file spells it.
const actions = (expression) => `\${{ ${expression} }}`;
const workflow = parse(
	readFileSync(fileURLToPath(new URL("../.github/workflows/melian-round.yml", import.meta.url)), "utf8"),
);
const steps = Object.entries(workflow.jobs).flatMap(([job, { steps }]) => steps.map((step) => ({ job, ...step })));

describe("the melian round workflow", () => {
	it("uploads only the public files, and the records the relay's checks passed, and writes no job summary", () => {
		const uploads = steps.filter((step) => step.uses?.startsWith("actions/upload-artifact@"));
		expect(uploads[0]).toMatchObject({
			job: "static",
			id: "upload",
			with: { path: `${actions("runner.temp")}/static`, "if-no-files-found": "error" },
		});
		uploads.shift();
		expect(uploads.map((s) => s.id)).toEqual(["records-upload", "public-upload"]);
		expect(uploads[1].with.name).toBe(actions("steps.artifact.outputs.name"));
		expect(uploads.map((step) => [step.job, step.with.path, step.if])).toEqual([
			["round", `${actions("runner.temp")}/checked-records`, "steps.records.outputs.name != ''"],
			["round", `${actions("runner.temp")}/public`, "always()"],
		]);
		expect(uploads[0].with.name).toBe(actions("steps.records.outputs.name"));
		const round = workflow.jobs.round.steps.map((step) => ({ job: "round", ...step }));
		expect(round.findIndex((step) => step.uses === uploads[0].uses && step.if === uploads[0].if)).toBe(
			round.findIndex((step) => step.id === "records") + 1,
		);
		expect(steps.filter((step) => JSON.stringify(step).includes("GITHUB_STEP_SUMMARY"))).toEqual([]);
	});

	it("sets up Node 26 in every job before a step runs node, at the round job's pin", () => {
		const setups = steps.filter((step) => step.uses?.startsWith("actions/setup-node@"));
		expect(setups.map((step) => [step.job, step.uses, step.with["node-version"]])).toEqual(
			["gate", "static", "round", "record", "report"].map((job) => [
				job,
				"actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020",
				"26.15.1",
			]),
		);
		for (const [job, { steps: jobSteps }] of Object.entries(workflow.jobs)) {
			const setup = jobSteps.findIndex((step) => step.uses?.startsWith("actions/setup-node@"));
			const first = jobSteps.findIndex((step) => /\bnode\b/.test(step.run ?? ""));
			if (first >= 0) expect([job, setup >= 0 && setup < first], job).toEqual([job, true]);
		}
	});

	it("hands the nonce to the report in the artefact, never through a job output or a step's printed env", () => {
		expect(workflow.jobs.round.outputs).toEqual({
			artifact: actions("steps.public-upload.outputs.artifact-id"),
			checked: actions("steps.checked.outputs.sha"),
			records: actions("steps.records-upload.outputs.artifact-id"),
			merge: actions("steps.review.outputs.merge"),
		});
		const printed = steps.filter((step) => /nonce/i.test(JSON.stringify(step.env ?? {})));
		expect(printed).toEqual([]);
		const drawn = workflow.jobs.round.steps.find((step) => step.id === "artifact");
		expect(drawn.run).toContain('openssl rand -hex 16 > "$RUNNER_TEMP/public/nonce"');
		// The status step reads the pull request's base policy, so the report job's checkout holds the history.
		const checkout = workflow.jobs.report.steps.find((step) => step.uses?.startsWith("actions/checkout@"));
		expect(checkout.with).toEqual({ "fetch-depth": 0, "persist-credentials": false });
		// The status step runs Melian, whose packages a fresh runner does not have.
		const report = workflow.jobs.report.steps;
		const install = report.findIndex((step) => step.run === "npm ci --ignore-scripts");
		expect(install).toBeGreaterThan(report.findIndex((step) => step.uses?.startsWith("actions/setup-node@")));
		expect(install).toBeLessThan(report.findIndex((step) => step.id === "decide"));
	});

	it("refuses, before any step holds a login, a commit the default branch has moved past", () => {
		const round = workflow.jobs.round.steps;
		const check = round.findIndex((step) => step.name === "Refuse a commit the default branch has moved past");
		const secret = round.findIndex((step) => JSON.stringify(step).includes("secrets."));
		expect(check).toBeGreaterThanOrEqual(0);
		expect(check).toBeLessThan(secret);
		expect(round.slice(0, check + 1).filter((step) => JSON.stringify(step).includes("secrets."))).toEqual([]);
		expect(round[check].env).toEqual({
			GH_TOKEN: actions("github.token"),
			REPOSITORY: actions("github.repository"),
			REF: actions("github.ref"),
			SHA: actions("github.sha"),
		});
	});

	it("refuses, in the pending job before anything else, the commit the round job refuses, and in the report job a rerun's", () => {
		const name = "Refuse a commit the default branch has moved past";
		const roundCheck = workflow.jobs.round.steps.find((step) => step.name === name);
		expect(workflow.jobs.pending.steps[0]).toEqual(workflow.jobs.static.steps[0]);
		expect(roundCheck).toEqual(workflow.jobs.static.steps[0]);
		expect(roundCheck.if).toBeUndefined();
		expect(workflow.jobs.static.outputs).toEqual({ records: actions("steps.upload.outputs.artifact-id") });
		expect(workflow.jobs.report.steps[0]).toMatchObject({
			name: "Refuse a rerun on a commit the default branch has moved past",
			env: {
				...roundCheck.env,
				ATTEMPT: actions("github.run_attempt"),
				CHECKED: actions("needs.round.outputs.checked"),
			},
		});
		expect(Object.keys(workflow.jobs.report.steps[0].env)).toEqual([
			...Object.keys(roundCheck.env),
			"ATTEMPT",
			"CHECKED",
		]);
	});

	it("lets the round run only on the default branch's current commit", () => {
		const { run } = workflow.jobs.round.steps.find(
			(step) => step.name === "Refuse a commit the default branch has moved past",
		);
		const dir = mkdtempSync(join(tmpdir(), "round-workflow-"));
		try {
			// A fake gh answers only the requests for the repository's default branch and a branch's commit. A branch that
			// was the default keeps the run's commit.
			writeFileSync(
				join(dir, "gh"),
				[
					"#!/bin/sh",
					'if [ "$*" = "api repos/o/r --jq .default_branch" ]; then [ -n "$NOW" ] && echo "$NOW"; exit; fi',
					'[ "$NOW" != main ] && [ "$*" = "api repos/o/r/branches/main --jq .commit.sha" ] && echo "$SHA" && exit',
					'[ "$*" = "api repos/o/r/branches/$NOW --jq .commit.sha" ] && [ -n "$CURRENT" ] && echo "$CURRENT"',
					"",
				].join("\n"),
			);
			chmodSync(join(dir, "gh"), 0o755);
			const step = (current, branch = "main", ref = "refs/heads/main") =>
				spawnSync("bash", ["-e", "-c", run], {
					encoding: "utf8",
					env: {
						PATH: `${dir}:${process.env.PATH}`,
						REPOSITORY: "o/r",
						REF: ref,
						SHA: "a".repeat(40),
						// What the run's event named as the default branch; a rerun replays it whatever the repository says now.
						DEFAULT: "main",
						NOW: branch,
						CURRENT: current,
						// A first attempt, which the report job lets carry on after a move; pending and round must not.
						ATTEMPT: "1",
						GITHUB_RUN_ATTEMPT: "1",
					},
				});
			expect(step("a".repeat(40)).status).toBe(0);
			const moved = step("b".repeat(40));
			expect([moved.status, moved.stdout]).toEqual([
				1,
				`::error::the default branch is at ${"b".repeat(40)}, not ${"a".repeat(40)}, which this run would build; start a new round\n`,
			]);
			const renamed = step("a".repeat(40), "trunk");
			expect([renamed.status, renamed.stdout]).toEqual([
				1,
				"::error::this run is from refs/heads/main, and the default branch is now trunk; start a new round\n",
			]);
			const movedTrunk = step("b".repeat(40), "trunk", "refs/heads/trunk");
			expect([movedTrunk.status, movedTrunk.stdout]).toEqual([
				1,
				`::error::the default branch is at ${"b".repeat(40)}, not ${"a".repeat(40)}, which this run would build; start a new round\n`,
			]);
			expect(step("a".repeat(40), "trunk", "refs/heads/trunk").status).toBe(0);
			const nameless = step("a".repeat(40), "");
			expect([nameless.status, nameless.stdout]).toEqual([
				1,
				"::error::this run is from refs/heads/main, and the default branch is now unreadable; start a new round\n",
			]);
			const unread = step("");
			expect([unread.status, unread.stdout]).toEqual([
				1,
				`::error::the default branch is at an unreadable commit, not ${"a".repeat(40)}, which this run would build; start a new round\n`,
			]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("lets a first attempt's report run after the default branch moves, and refuses a rerun's", () => {
		const { run, env } = workflow.jobs.report.steps[0];
		const dir = mkdtempSync(join(tmpdir(), "round-workflow-"));
		try {
			writeFileSync(
				join(dir, "gh"),
				[
					"#!/bin/sh",
					'if [ "$*" = "api repos/o/r --jq .default_branch" ]; then [ -n "$NOW" ] && echo "$NOW"; exit; fi',
					'[ "$NOW" != main ] && [ "$*" = "api repos/o/r/branches/main --jq .commit.sha" ] && echo "$SHA" && exit',
					'[ "$*" = "api repos/o/r/branches/$NOW --jq .commit.sha" ] && [ -n "$CURRENT" ] && echo "$CURRENT"',
					"",
				].join("\n"),
			);
			chmodSync(join(dir, "gh"), 0o755);
			const a = "a".repeat(40);
			const b = "b".repeat(40);
			const step = ({ attempt, current, branch = "main", ref = "refs/heads/main", checked = a }) => {
				const result = spawnSync("bash", ["-e", "-c", run], {
					encoding: "utf8",
					env: {
						PATH: `${dir}:${process.env.PATH}`,
						REPOSITORY: "o/r",
						REF: ref,
						SHA: a,
						ATTEMPT: attempt,
						CHECKED: checked,
						NOW: branch,
						CURRENT: current,
					},
				});
				return [result.status, result.stdout];
			};
			const refused = (message) => [1, `::error::${message}; start a new round\n`];
			expect(step({ attempt: "1", current: a })).toEqual([0, ""]);
			expect(step({ attempt: "1", current: b })).toEqual([0, ""]);
			expect(env.ATTEMPT).toBe(actions("github.run_attempt"));
			// A first attempt whose round never passed its own check, because pending refused the run or the round failed or
			// was skipped before it, carries on only if the default branch has not moved.
			for (const checked of ["", b]) {
				expect(step({ attempt: "1", current: b, checked })).toEqual(
					refused(`the default branch is at ${b}, not ${a}, and this run's round did not check ${a}`),
				);
				expect(step({ attempt: "1", current: a, checked })).toEqual([0, ""]);
			}
			expect(env.CHECKED).toBe(actions("needs.round.outputs.checked"));
			const round = workflow.jobs.round.steps;
			const check = round.findIndex((step) => step.name === "Refuse a commit the default branch has moved past");
			expect(round[check + 1]).toEqual({
				id: "checked",
				env: { SHA: actions("github.sha") },
				run: 'echo "sha=$SHA" >> "$GITHUB_OUTPUT"\n',
			});
			expect(workflow.jobs.round.outputs.checked).toBe(actions("steps.checked.outputs.sha"));
			expect(step({ attempt: "2", current: a })).toEqual([0, ""]);
			expect(step({ attempt: "2", current: b })).toEqual(
				refused(`the default branch is at ${b}, not ${a}, which this rerun would build`),
			);
			expect(step({ attempt: "10", current: b })).toEqual(
				refused(`the default branch is at ${b}, not ${a}, which this rerun would build`),
			);
			expect(step({ attempt: "1", current: a, branch: "trunk" })).toEqual(
				refused("this run is from refs/heads/main, and the default branch is now trunk"),
			);
			expect(step({ attempt: "1", current: a, branch: "" })).toEqual(
				refused("this run is from refs/heads/main, and the default branch is now unreadable"),
			);
			expect(step({ attempt: "1", current: "" })).toEqual(
				refused(`the default branch is at an unreadable commit, not ${a}, which this run would build`),
			);
			expect(step({ attempt: "1", current: "c".repeat(39) })).toEqual(
				refused(`the default branch is at an unreadable commit, not ${a}, which this run would build`),
			);
			expect(step({ attempt: "1", current: "c".repeat(41) })).toEqual(
				refused(`the default branch is at an unreadable commit, not ${a}, which this run would build`),
			);
			for (const attempt of ["", "0", "01", "1.5", "x", "1 ", "a[$(touch injected)]"]) {
				expect(step({ attempt, current: a })).toEqual(
					refused(`this run's attempt, ${attempt || "empty"}, is not a whole number above 0`),
				);
			}
			expect(readdirSync(process.cwd())).not.toContain("injected");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("refuses a fork's head, a closed pull request, a base other than the default and an unreadable SHA", () => {
		const { run } = workflow.jobs.gate.steps.find((step) => step.id === "pull");
		const dir = mkdtempSync(join(tmpdir(), "round-workflow-"));
		try {
			// A fake gh answers only the request for the pull request.
			writeFileSync(join(dir, "gh"), '#!/bin/sh\n[ "$*" = "api repos/o/r/pulls/7" ] && printf %s "$PULL"\n');
			chmodSync(join(dir, "gh"), 0o755);
			const head = "1".repeat(40);
			const base = "2".repeat(40);
			const pull = {
				state: "open",
				base: { ref: "main", sha: base },
				head: { sha: head, repo: { full_name: "o/r" } },
			};
			const gate = (overrides, defaultBranch = "main") => {
				writeFileSync(join(dir, "output"), "");
				const ran = spawnSync("bash", ["-e", "-c", run], {
					encoding: "utf8",
					env: {
						PATH: `${dir}:${process.env.PATH}`,
						HOME: dir,
						RUNNER_TEMP: dir,
						GITHUB_OUTPUT: join(dir, "output"),
						REPOSITORY: "o/r",
						NUMBER: "7",
						DEFAULT: defaultBranch,
						PULL: JSON.stringify({ ...pull, ...overrides }),
					},
				});
				return [ran.status, ran.stdout, readFileSync(join(dir, "output"), "utf8")];
			};
			expect(gate({})).toEqual([0, "", `head=${head}\nbase=${base}\n`]);
			const refused = (message) => [1, `::error::${message}\n`, ""];
			expect(gate({ head: { sha: head, repo: { full_name: "outsider/r" } } })).toEqual(
				refused("pull request 7's head is in outsider/r, not o/r; a fork's head never runs with secrets"),
			);
			expect(gate({ head: { sha: head, repo: null } })).toEqual(
				refused("pull request 7's head is in a deleted repository, not o/r; a fork's head never runs with secrets"),
			);
			expect(gate({ state: "closed" })).toEqual(refused("pull request 7 is closed"));
			const other = refused(
				"pull request 7 targets feature, not main; a round judges only a pull request into the default branch",
			);
			expect(gate({ base: { ref: "feature", sha: base } })).toEqual(other);
			expect(gate({}, "")).toEqual(
				refused("pull request 7 targets main, not ; a round judges only a pull request into the default branch"),
			);
			expect(gate({ base: { ref: "", sha: base } }, "")).toEqual(
				refused("pull request 7 targets , not ; a round judges only a pull request into the default branch"),
			);
			expect(gate({ head: { sha: `${head}0`, repo: { full_name: "o/r" } } })).toEqual(
				refused("unreadable head or base SHA"),
			);
			expect(gate({ base: { ref: "main", sha: base.slice(1) } })).toEqual(refused("unreadable head or base SHA"));
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("refuses, in the gate before any job holds a login, an Environment another branch could deploy from", () => {
		const gate = workflow.jobs.gate.steps;
		const name = "Refuse an Environment whose logins another branch could reach";
		const { run, env } = gate.find((step) => step.name === name);
		expect(env).toEqual({
			GH_TOKEN: actions("github.token"),
			REPOSITORY: actions("github.repository"),
			DEFAULT: actions("github.event.repository.default_branch"),
		});
		expect(workflow.jobs.gate.permissions.actions).toBe("read");
		expect(gate.filter((step) => JSON.stringify(step).includes("secrets."))).toEqual([]);
		const holding = Object.entries(workflow.jobs).filter(([, job]) => JSON.stringify(job).includes("secrets."));
		expect(holding.map(([name, job]) => [name, [job.needs].flat().includes("gate")])).toEqual([
			["pending", true],
			["round", true],
			["report", true],
		]);
		const dir = mkdtempSync(join(tmpdir(), "round-workflow-"));
		try {
			// A fake gh answers only the two requests for the Environment, running the step's own --jq over each raw
			// answer as gh does, page by page for the paginated one.
			writeFileSync(
				join(dir, "gh"),
				[
					"#!/bin/sh",
					'if [ "$1 $2 $3" = "api repos/o/r/environments/melian-round --jq" ]; then printf "%s" "$POLICY" | jq -r "$4"; exit; fi',
					'[ "$1 $2 $3 $4" = "api --paginate repos/o/r/environments/melian-round/deployment-branch-policies?per_page=100 --jq" ] && [ -n "$BRANCHES" ] && printf "%s\\n" "$BRANCHES" | jq -r "$5"',
					"",
				].join("\n"),
			);
			chmodSync(join(dir, "gh"), 0o755);
			const custom = { protected_branches: false, custom_branch_policies: true };
			const pages = (...pages) => pages.map((page) => JSON.stringify({ branch_policies: page })).join("\n");
			const step = ({ policy = custom, branches = pages([{ name: "main", type: "branch" }]), branch = "main" }) => {
				const ran = spawnSync("bash", ["-e", "-c", run], {
					encoding: "utf8",
					env: {
						PATH: `${dir}:${process.env.PATH}`,
						HOME: dir,
						REPOSITORY: "o/r",
						DEFAULT: branch,
						POLICY: JSON.stringify({ name: "melian-round", deployment_branch_policy: policy }),
						BRANCHES: branches,
					},
				});
				return [ran.status, ran.stdout];
			};
			const passed = [0, "the melian-round Environment deploys from main alone\n"];
			expect(step({})).toEqual(passed);
			// A policy GitHub stored before branch policies had a type names none, and a branch is the default.
			expect(step({ branches: pages([{ name: "main" }]) })).toEqual(passed);
			const unlimited = [
				1,
				"::error::the melian-round Environment has no custom branch policy; its logins would reach every branch\n",
			];
			expect(step({ policy: null })).toEqual(unlimited);
			expect(step({ policy: { protected_branches: true, custom_branch_policies: false } })).toEqual(unlimited);
			expect(step({ policy: { protected_branches: false, custom_branch_policies: false } })).toEqual(unlimited);
			expect(step({ policy: { protected_branches: true, custom_branch_policies: true } })).toEqual(unlimited);
			const wider = [1, "::error::the melian-round Environment must deploy from main alone\n"];
			for (const branches of [
				pages([]),
				pages([{ name: "main", type: "branch" }], [{ name: "feature", type: "branch" }]),
				pages([{ name: "main*", type: "branch" }]),
				pages([{ name: "main", type: "tag" }]),
				pages([
					{ name: "main", type: "branch" },
					{ name: "main", type: "tag" },
				]),
			]) {
				expect(step({ branches }), branches).toEqual(wider);
			}
			expect(step({ branch: "trunk" })).toEqual([
				1,
				"::error::the melian-round Environment must deploy from trunk alone\n",
			]);
			expect(step({ branch: "" })[0]).toBe(1);
			// A read GitHub refuses fails the step.
			expect(step({ branches: "" })[0]).toBe(1);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("refuses a head another open pull request shares, since a status names a commit, not a pull request", () => {
		const { run, env } = workflow.jobs.gate.steps.find(
			(step) => step.name === "Refuse a head another open pull request shares",
		);
		expect(env).toEqual({
			GH_TOKEN: actions("github.token"),
			REPOSITORY: actions("github.repository"),
			NUMBER: actions("inputs.pull_request"),
			HEAD: actions("steps.pull.outputs.head"),
		});
		const dir = mkdtempSync(join(tmpdir(), "round-workflow-"));
		try {
			const head = "1".repeat(40);
			// A fake gh answers only the listing of open pull requests, running the step's own --jq over each raw page.
			writeFileSync(
				join(dir, "gh"),
				[
					"#!/bin/sh",
					'[ "$1 $2 $3 $4" = "api --paginate repos/o/r/pulls?state=open&per_page=100 --jq" ] && [ "$PULLS" != unreadable ] && printf "%s\\n" "$PULLS" | jq -r "$5" && exit 0',
					"exit 1",
					"",
				].join("\n"),
			);
			chmodSync(join(dir, "gh"), 0o755);
			const pull = (number, sha) => ({ number, head: { sha } });
			const pages = (...pages) => pages.map((page) => JSON.stringify(page)).join("\n");
			const step = (pulls) => {
				const ran = spawnSync("bash", ["-e", "-c", run], {
					encoding: "utf8",
					env: {
						PATH: `${dir}:${process.env.PATH}`,
						HOME: dir,
						REPOSITORY: "o/r",
						NUMBER: "7",
						HEAD: head,
						PULLS: pulls,
					},
				});
				return [ran.status, ran.stdout];
			};
			const alone = [0, `no other open pull request has head ${head}\n`];
			expect(step(pages([pull(7, head), pull(8, "2".repeat(40))]))).toEqual(alone);
			expect(step(pages([]))).toEqual(alone);
			expect(step(pages([pull(7, head)], [pull(9, head)]))).toEqual([
				1,
				`::error::pull request 9 has head ${head} too; a status names a commit, so neither can take a round's melian/review\n`,
			]);
			expect(step("unreadable")).toEqual([1, "::error::the open pull requests could not be read\n"]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("runs a head only when its pusher holds write, maintain or admin permission", () => {
		const { run } = workflow.jobs.gate.steps.find(
			(step) => step.name === "Refuse a head its pusher could not have written",
		);
		const dir = mkdtempSync(join(tmpdir(), "round-workflow-"));
		try {
			const head = "1".repeat(40);
			// A fake gh answers only the request for the branch's activity, by running the step's own --jq over each raw
			// page as gh does, and the request for the pusher's permission.
			writeFileSync(
				join(dir, "gh"),
				[
					"#!/bin/sh",
					'if [ "$1 $2 $3 $4 $5 $6 $7 $8 $9" = "api -X GET --paginate repos/o/r/activity -f ref=refs/heads/feature -f per_page=100" ]; then shift 9; [ "$#" = 2 ] && [ "$1" = --jq ] || exit 1; printf "%s\\n" "$EVENTS" | jq -r "$2"; exit; fi',
					'[ "$*" = "api repos/o/r/collaborators/pusher-login/permission --jq .permission" ] && [ -n "$PERMISSION" ] && echo "$PERMISSION"',
					"",
				].join("\n"),
			);
			chmodSync(join(dir, "gh"), 0o755);
			writeFileSync(
				join(dir, "pull.json"),
				JSON.stringify({ head: { ref: "feature", sha: head }, user: { login: "author-login" } }),
			);
			const entry = (activity_type, login, fields) => ({
				activity_type,
				actor: { login },
				ref: "refs/heads/feature",
				before: "0".repeat(40),
				after: "0".repeat(40),
				...fields,
			});
			// Two raw pages. Each decoy names the head through an entry the projection must not read: a merge, a branch
			// deletion, a push whose earlier commit is the head, and a push of the head to another branch.
			const pages = (pushed) =>
				[
					[
						entry("pr_merge", "merger-login", { after: head }),
						entry("merge_queue_merge", "queue-login", { after: head }),
						entry("branch_deletion", "deleter-login", { before: head, after: head }),
						entry("push", "before-login", { before: head, after: "2".repeat(40) }),
					],
					[entry("push", "other-branch-login", { after: head, ref: "refs/heads/other" }), pushed],
				]
					.map((page) => JSON.stringify(page))
					.join("\n");
			const events = pages(entry("push", "pusher-login", { after: head }));
			const step = (permission) => {
				const ran = spawnSync("bash", ["-e", "-c", run], {
					cwd: fileURLToPath(new URL("..", import.meta.url)),
					encoding: "utf8",
					env: {
						PATH: `${dir}:${process.env.PATH}`,
						HOME: dir,
						RUNNER_TEMP: dir,
						REPOSITORY: "o/r",
						HEAD: head,
						EVENTS: events,
						PERMISSION: permission,
					},
				});
				return [ran.status, ran.stdout];
			};
			for (const permission of ["write", "maintain", "admin"]) {
				expect(step(permission), permission).toEqual([
					0,
					`pusher-login, whose code the head is, has ${permission} permission\n`,
				]);
			}
			for (const activity of ["force_push", "branch_creation"]) {
				const ran = spawnSync("bash", ["-e", "-c", run], {
					cwd: fileURLToPath(new URL("..", import.meta.url)),
					encoding: "utf8",
					env: {
						PATH: `${dir}:${process.env.PATH}`,
						HOME: dir,
						RUNNER_TEMP: dir,
						REPOSITORY: "o/r",
						HEAD: head,
						EVENTS: pages(entry(activity, "pusher-login", { after: head })),
						PERMISSION: "write",
					},
				});
				expect([ran.status, ran.stdout], activity).toEqual([
					0,
					"pusher-login, whose code the head is, has write permission\n",
				]);
			}
			const unnamed = spawnSync("bash", ["-e", "-c", run], {
				cwd: fileURLToPath(new URL("..", import.meta.url)),
				encoding: "utf8",
				env: {
					PATH: `${dir}:${process.env.PATH}`,
					HOME: dir,
					RUNNER_TEMP: dir,
					REPOSITORY: "o/r",
					HEAD: head,
					EVENTS: pages(entry("push", "pusher-login", { after: "3".repeat(40) })),
					PERMISSION: "write",
				},
			});
			expect([unnamed.status, unnamed.stdout, unnamed.stderr]).toEqual([
				1,
				"",
				"no push, force push or branch creation in the repository's activity left this head on this branch\n",
			]);
			for (const [permission, named] of [
				["read", "read"],
				["triage", "triage"],
				["none", "none"],
				["", "no known"],
			]) {
				expect(step(permission), permission).toEqual([
					1,
					`::error::pusher-login, whose code the head is, has ${named} permission; a round runs only a writer's head\n`,
				]);
			}
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("refuses, before any step holds a login, a pull request that moved after the gate", () => {
		const round = workflow.jobs.round.steps;
		const check = round.findIndex((step) => step.name === "Refuse a pull request that moved after the gate");
		const secret = round.findIndex((step) => JSON.stringify(step).includes("secrets."));
		expect(check).toBeGreaterThanOrEqual(0);
		expect(check).toBeLessThan(secret);
		const dir = mkdtempSync(join(tmpdir(), "round-workflow-"));
		try {
			const base = "2".repeat(40);
			const head = "1".repeat(40);
			// A fake gh answers only the request for the pull request's base and head.
			writeFileSync(
				join(dir, "gh"),
				[
					"#!/bin/sh",
					'[ "$*" = "api repos/o/r/pulls/7 --jq .base.sha + \\" \\" + .head.sha" ] && [ -n "$NOW" ] && echo "$NOW"',
					"",
				].join("\n"),
			);
			chmodSync(join(dir, "gh"), 0o755);
			const step = (now) => {
				rmSync(join(dir, "public"), { recursive: true, force: true });
				const ran = spawnSync("bash", ["-e", "-c", round[check].run], {
					encoding: "utf8",
					env: {
						PATH: `${dir}:${process.env.PATH}`,
						HOME: dir,
						RUNNER_TEMP: dir,
						REPOSITORY: "o/r",
						NUMBER: "7",
						BASE: base,
						HEAD: head,
						NOW: now,
					},
				});
				let exit;
				try {
					exit = readFileSync(join(dir, "public", "exit"), "utf8");
				} catch {
					exit = undefined;
				}
				return [ran.status, ran.stdout, exit];
			};
			expect(step(`${base} ${head}`)).toEqual([0, "", undefined]);
			const moved = "3".repeat(40);
			expect(step(`${base} ${moved}`)).toEqual([
				1,
				`::error::pull request 7 moved from ${base} ${head} to ${base} ${moved} after the gate\n`,
				"none\n",
			]);
			expect(step("")).toEqual([
				1,
				`::error::pull request 7 moved from ${base} ${head} to an unreadable revision after the gate\n`,
				"none\n",
			]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	const gap = { check: "lens.trust-boundary", level: "deep", cause: "untrusted-writer" };
	it.each(
		[
			[
				"a gap whose cause is a login",
				JSON.stringify([{ ...gap, cause: "sk-probe-SECRET-123" }]),
				[],
				["melian: the round's probe gaps did not read as Melian writes them, so this log names no cause"],
			],
			[
				"a gap beside a reason that quotes a login",
				JSON.stringify([{ ...gap, reason: "sk-probe-SECRET-123" }]),
				[],
				["melian: the round's probe gaps did not read as Melian writes them, so this log names no cause"],
			],
			[
				"a gap Melian writes",
				JSON.stringify([gap]),
				[gap],
				[
					"melian: lens.trust-boundary at deep could not probe here, untrusted-writer: the head's writer is not trusted to have its code run",
				],
			],
		].flatMap(([label, ...args]) => [false, true].map((present) => [label, present, ...args])),
	)(
		"uploads no file holding what a static tool printed, when Melian's output quotes a login, with %s and records present %s",
		(_, present, gaps, uploadedGaps, logged) => {
			const { run } = workflow.jobs.round.steps.find((step) => step.name === "Run the round");
			const probe = fileURLToPath(new URL("./fixtures/round-probe-verdict.json", import.meta.url));
			const token = "sk-probe-SECRET-123";
			const dir = mkdtempSync(join(tmpdir(), "round-workflow-"));
			try {
				// A fake node answers only the step's three melian commands: review, given the gate's base and head as the
				// revision it must find, prints the probe's own output, in which Biome quoted a file holding the token, on
				// both streams, since Melian's errors can quote a tool too. Every other script runs on the real Node.
				writeFileSync(
					join(dir, "node"),
					[
						"#!/bin/sh",
						'if [ "$1" = packages/cli/bin/melian.js ]; then',
						'  case "$2" in',
						`    review) [ "$*" = "packages/cli/bin/melian.js review #7 --expect-base ${"2".repeat(40)} --expect-head ${"1".repeat(40)} --json --no-walkthrough --static-in $RUNNER_TEMP/static --require-probes --probe-gaps $RUNNER_TEMP/raw/probe-gaps.json --records dir:$RUNNER_TEMP/records" ] && printf '%s' "$GAPS" > "$RUNNER_TEMP/raw/probe-gaps.json" && cat "$PROBE" && cat "$PROBE" >&2; exit 2 ;;`,
						"    doctor|findings) exit 0 ;;",
						"  esac",
						"  exit 1",
						"fi",
						`exec "${process.execPath}" "$@"`,
						"",
					].join("\n"),
				);
				chmodSync(join(dir, "node"), 0o755);
				if (present) mkdirSync(join(dir, "static", "records"), { recursive: true });
				const ran = spawnSync("bash", ["-e", "-c", run], {
					cwd: fileURLToPath(new URL("..", import.meta.url)),
					encoding: "utf8",
					env: {
						PATH: `${dir}:${process.env.PATH}`,
						HOME: dir,
						RUNNER_TEMP: dir,
						NUMBER: "7",
						BASE: "2".repeat(40),
						HEAD: "1".repeat(40),
						PROBE: probe,
						GAPS: gaps,
						GITHUB_OUTPUT: join(dir, "output"),
					},
				});
				expect(ran.status).toBe(0);
				expect(readFileSync(join(dir, "raw", "verdict.json"), "utf8")).toContain(token);
				// The step's own output is the job's public log, which shows each gap from its closed sets alone.
				expect(`${ran.stdout}${ran.stderr}`).not.toContain(token);
				expect(ran.stdout.split("\n").filter((line) => line.startsWith("melian: "))).toEqual(logged);
				expect(
					uploadedGaps.length === 0
						? !readdirSync(join(dir, "public")).includes("probe-gaps.json")
						: JSON.parse(readFileSync(join(dir, "public", "probe-gaps.json"), "utf8")),
				).toEqual(uploadedGaps.length === 0 ? true : uploadedGaps);
				const uploaded = readdirSync(join(dir, "public"));
				expect(uploaded).toContain("verdict.json");
				expect(uploaded.includes("missing-static")).toBe(!present);
				expect(uploaded.filter((name) => readFileSync(join(dir, "public", name), "utf8").includes(token))).toEqual(
					[],
				);
				// The probe's run failed, recording no tokens or cost, and a failed review reports no duration, so nothing leaves.
				expect(readFileSync(join(dir, "public", "verdict.json"), "utf8")).toBe("null\n");
			} finally {
				rmSync(dir, { recursive: true, force: true });
			}
		},
	);

	it("hands the comment the probe gaps the round job made public, and the status nothing of them", () => {
		const { run } = workflow.jobs.report.steps.find((step) => step.name === "Comment on the pull request");
		const calls = run.split("node scripts/round-comment.mjs").slice(1);
		expect(calls).toHaveLength(1);
		expect(calls[0]).toContain('--probe-gaps "$out/probe-gaps.json"');
		expect(calls[0]).toContain('--decided "$RUNNER_TEMP/status.json"');
		const status = workflow.jobs.report.steps.find((step) => step.id === "decide");
		expect(status.run).not.toContain("probe-gaps");
	});

	it("reads the logins only in jobs of the melian-round Environment, which only main may deploy to", () => {
		const reading = Object.entries(workflow.jobs).filter(([, job]) =>
			/secrets\.(CLAUDE_CODE_OAUTH_TOKEN|CODEX_AUTH_B64)\b/.test(JSON.stringify(job)),
		);
		expect(reading.map(([name, job]) => [name, job.environment])).toEqual([["round", "melian-round"]]);
		expect(JSON.stringify(workflow).match(/\$\{\{\s*secrets\.\w+\s*\}\}/g)).toEqual([
			actions("secrets.MELIAN_STATUS_TOKEN"),
			actions("secrets.CLAUDE_CODE_OAUTH_TOKEN"),
			actions("secrets.CODEX_AUTH_B64"),
			actions("secrets.MELIAN_STATUS_TOKEN"),
			actions("secrets.MELIAN_STATUS_TOKEN"),
			actions("secrets.MELIAN_STATUS_TOKEN"),
		]);
	});

	it("reads the status token only in the steps that set melian/review or post or record the round's comment, in jobs of the melian-round Environment", () => {
		const holding = steps.filter((step) => JSON.stringify(step).includes("secrets.MELIAN_STATUS_TOKEN"));
		expect(holding.map((step) => [step.job, step.name, step.env.STATUS_TOKEN ?? step.env.GITHUB_TOKEN])).toEqual([
			["pending", "Set melian/review to pending on the head", actions("secrets.MELIAN_STATUS_TOKEN")],
			["report", "Decide melian/review from the shared records", actions("secrets.MELIAN_STATUS_TOKEN")],
			["report", "Comment on the pull request", actions("secrets.MELIAN_STATUS_TOKEN")],
			["report", "Record the comment's body", actions("secrets.MELIAN_STATUS_TOKEN")],
		]);
		expect(workflow.jobs.report.steps.find((step) => step.name === "Comment on the pull request").env.GH_TOKEN).toBe(
			actions("github.token"),
		);
		expect(workflow.jobs.report.environment).toBe("melian-round");
		const { env } = workflow.jobs.report.steps.find((step) => step.id === "decide");
		expect(env).toEqual({
			GITHUB_TOKEN: actions("secrets.MELIAN_STATUS_TOKEN"),
			REPOSITORY: actions("github.repository"),
			NUMBER: actions("inputs.pull_request"),
			BASE: actions("needs.gate.outputs.base"),
			HEAD: actions("needs.gate.outputs.head"),
			REVIEW: actions("inputs.review"),
			RECORDED: actions("needs.record.result"),
			ROUND: actions("needs.record.outputs.round"),
			ATTEMPT: actions("github.run_attempt"),
			PENDING: actions("needs.pending.outputs.attempt"),
			MERGE: actions("needs.round.outputs.merge"),
			PULL_URL: `${actions("github.server_url")}/${actions("github.repository")}/pull/${actions("inputs.pull_request")}`,
		});
		// The job's own token only reads: melian-status-bot posts the comment, so nothing here posts as github-actions[bot].
		expect(workflow.jobs.report.permissions).toEqual({ contents: "read", "pull-requests": "read" });
	});

	it("decides melian/review from the shared records, and sets error where the round's did not land", () => {
		const { report } = workflow.jobs;
		expect(report.needs).toEqual(["gate", "pending", "round", "record"]);
		const { run, env } = report.steps.find((step) => step.id === "decide");
		expect(env).toMatchObject({
			GITHUB_TOKEN: actions("secrets.MELIAN_STATUS_TOKEN"),
			RECORDED: actions("needs.record.result"),
			REVIEW: actions("inputs.review"),
		});
		const dir = mkdtempSync(join(tmpdir(), "round-workflow-"));
		try {
			// Melian is a stand-in that keeps what it was asked and prints a status; gh keeps what it was handed to post.
			const bin = join(dir, "packages/cli/bin");
			mkdirSync(bin, { recursive: true });
			writeFileSync(
				join(bin, "melian.js"),
				`require("node:fs").writeFileSync(process.env.ASKED, JSON.stringify([process.argv.slice(2), process.env.GITHUB_TOKEN]));
				if (process.env.FAILS) process.exit(1);
				console.log(JSON.stringify({ state: "success", description: "Passed\\n::error::x" }));`,
			);
			writeFileSync(
				join(dir, "gh"),
				'#!/bin/sh\n[ "$*" = "api -X POST repos/o/r/statuses/$HEAD --input $RUNNER_TEMP/status.json" ] && [ "$GH_TOKEN" = bot ] && echo yes > "$POSTED"\n',
			);
			chmodSync(join(dir, "gh"), 0o755);
			const [base, head] = ["b".repeat(40), "a".repeat(40)];
			const step = (given) => {
				const [asked, posted, status] = ["asked", "posted", "status.json"].map((name) => join(dir, name));
				for (const path of [asked, posted, status]) rmSync(path, { force: true });
				const ran = spawnSync("bash", ["-e", "-c", run], {
					cwd: dir,
					encoding: "utf8",
					env: {
						PATH: `${dir}:${process.env.PATH}`,
						...{
							REPOSITORY: "o/r",
							NUMBER: "7",
							BASE: base,
							HEAD: head,
							REVIEW: "owed",
							RECORDED: "success",
							ATTEMPT: "1",
							PENDING: "1",
						},
						ROUND: "c".repeat(64),
						...{ GITHUB_TOKEN: "bot", PULL_URL: "https://github.com/o/r/pull/7" },
						...{ RUNNER_TEMP: dir, ASKED: asked, POSTED: posted, ...given },
					},
				});
				return {
					code: ran.status,
					said: ran.stdout,
					asked: existsSync(asked) ? JSON.parse(readFileSync(asked, "utf8")) : undefined,
					posted: existsSync(posted) ? JSON.parse(readFileSync(status, "utf8")) : undefined,
				};
			};
			const command = ["status", "review", "#7", "--records", "git:origin", "--post"];
			const asked = [...command, "--expect-base", base, "--expect-head", head];
			// One line of the log, whatever the description holds, so it can give the runner no command.
			const said = 'melian/review: {"state":"success","description":"Passed\\n::error::x"}\n';
			for (const given of [{}, { REVIEW: "full" }, { ATTEMPT: "2" }])
				expect(step(given)).toEqual({
					code: 0,
					said,
					asked: [[...asked, "--round", "c".repeat(64)], "bot"],
					posted: undefined,
				});
			expect(step({ REVIEW: "status", RECORDED: "skipped", ROUND: "" })).toEqual({
				...{ code: 0, said, asked: [asked, "bot"], posted: undefined },
			});
			// A rerun can come long after its run, so one whose records are lost never writes over what was decided since.
			expect(step({ RECORDED: "failure", ATTEMPT: "2" })).toEqual({
				code: 1,
				said: "::error::the round's records did not reach melian/state (failure); start a new round\n",
				...{ asked: undefined, posted: undefined },
			});
			// Every job of a rerun of them all runs again, so pending already stands over what was decided since.
			expect(step({ RECORDED: "failure", ATTEMPT: "2", PENDING: "2" })).toMatchObject({
				...{ code: 0, posted: { state: "error" } },
			});
			// A relay that names no round is none this step can count.
			expect(step({ ROUND: "" })).toMatchObject({ code: 1, asked: undefined, posted: undefined });
			for (const RECORDED of ["failure", "skipped", "cancelled", ""])
				expect(step({ RECORDED })).toMatchObject({
					code: 0,
					asked: undefined,
					posted: {
						state: "error",
						context: "melian/review",
						description: `Not reviewed: the round's records did not reach melian/state (${RECORDED}); start a new round`,
						target_url: "https://github.com/o/r/pull/7",
					},
				});
			// A round that stopped for the change to merge its base first wrote no records, so the status says what to do.
			const merging = (given) => step({ RECORDED: "skipped", ROUND: "", ...given }).posted?.description;
			expect(merging({ MERGE: base })).toBe("Not reviewed: merge the base branch into it first");
			for (const MERGE of ["", head])
				expect(merging({ MERGE })).toMatch(/^Not reviewed: the round's records did not reach/);
			expect(step({ FAILS: "1" })).toMatchObject({ code: 1, posted: undefined });
			expect(step({ GITHUB_TOKEN: "" })).toMatchObject({ code: 1, asked: undefined, posted: undefined });
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("hands on the commit to merge from a round that stopped for it, and nothing from any other", () => {
		const { run } = workflow.jobs.round.steps.find((step) => step.id === "review");
		const [hands] = /\n *echo "merge=[^\n]*/.exec(run);
		const dir = mkdtempSync(join(tmpdir(), "round-workflow-"));
		try {
			const output = join(dir, "output");
			const merge = "b".repeat(40);
			for (const verdict of [{ merge }, { status: "passed" }, null]) {
				writeFileSync(join(dir, "verdict.json"), JSON.stringify(verdict));
				execFileSync("bash", ["-e", "-c", hands], {
					env: { PATH: process.env.PATH, out: dir, GITHUB_OUTPUT: output },
				});
			}
			expect(readFileSync(output, "utf8")).toBe(`merge=${merge}\nmerge=\nmerge=\n`);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("reads what is owed unless a full review is asked for, and reads nothing to decide a status again", () => {
		const { review } = parse(
			readFileSync(fileURLToPath(new URL("../.github/workflows/melian-round.yml", import.meta.url)), "utf8"),
		).on.workflow_dispatch.inputs;
		expect(review).toMatchObject({ type: "choice", options: ["owed", "full", "status"], default: "owed" });
		const { run, env } = workflow.jobs.round.steps.find((step) => step.name === "Run the round");
		expect(env.OWED_FROM).toBe(actions("inputs.review == 'owed' && '--owed-from=git:origin' || ''"));
		const [asks] = /\n(node [^\n]*melian\.js review(?:[^\n]*\\\n)*[^\n]*)/.exec(run)[1].split(" \\\n            >");
		const reviewed = (OWED_FROM) =>
			spawnSync(
				"bash",
				["-c", `node() { printf '%s\\n' "$@"; }; ${asks.split("\n").slice(0, 2).join("\n").replace(/\\$/, "")}`],
				{
					encoding: "utf8",
					env: { PATH: process.env.PATH, OWED_FROM, NUMBER: "7", RUNNER_TEMP: "/t", raw: "/r" },
				},
			).stdout.split("\n");
		const given = reviewed("--owed-from=git:origin");
		expect(given.at(-2)).toBe("--owed-from=git:origin");
		expect(reviewed("")).toEqual(given.toSpliced(-2, 1));
		// `round` and `record` need `pending`, so neither runs when it is skipped.
		expect(workflow.jobs.pending.if).toBe("inputs.review != 'status'");
		expect([workflow.jobs.round.if, workflow.jobs.round.needs]).toEqual([
			"!cancelled() && needs.gate.result == 'success' && needs.pending.result == 'success'",
			["gate", "pending", "static"],
		]);
		expect(workflow.jobs.record.if).toBe(
			"!cancelled() && needs.round.result == 'success' && needs.round.outputs.records != ''",
		);
		// The comment follows the status, and is posted though deciding it failed, or the round it paid for is lost.
		const report = workflow.jobs.report.steps;
		const at = (find) => report.findIndex(find);
		const [decide, download, comment] = [
			at(({ id }) => id === "decide"),
			at(({ uses }) => uses?.startsWith("actions/download-artifact@")),
			at(({ id }) => id === "comment"),
		];
		expect(decide).toBeLessThan(download);
		expect(download).toBeLessThan(comment);
		expect([report[download].if, report[comment].if]).toEqual([
			actions("!cancelled() && needs.round.outputs.artifact != ''"),
			actions("!cancelled() && inputs.review != 'status'"),
		]);
	});

	it("sets melian/review to pending on the gate's head before the round job starts, in a job of the Environment", () => {
		const { pending, round } = workflow.jobs;
		expect(pending.needs).toBe("gate");
		expect(pending.environment).toBe("melian-round");
		expect(pending.permissions).toEqual({ contents: "read" });
		// A rerun of the failed jobs alone keeps the attempt that set it.
		expect(pending.outputs).toEqual({ attempt: actions("github.run_attempt") });
		expect(round.needs).toEqual(["gate", "pending", "static"]);
		expect(pending.steps.map((step) => step.name)).toEqual([
			"Refuse a commit the default branch has moved past",
			"Set melian/review to pending on the head",
		]);
		const [, { run, env }] = pending.steps;
		expect(env).toEqual({
			STATUS_TOKEN: actions("secrets.MELIAN_STATUS_TOKEN"),
			REPOSITORY: actions("github.repository"),
			HEAD: actions("needs.gate.outputs.head"),
			PULL_URL: `${actions("github.server_url")}/${actions("github.repository")}/pull/${actions("inputs.pull_request")}`,
		});
		const dir = mkdtempSync(join(tmpdir(), "round-workflow-"));
		try {
			const head = "1".repeat(40);
			// A fake gh answers only the status post when it carries the status token, which it keeps.
			writeFileSync(
				join(dir, "gh"),
				[
					"#!/bin/sh",
					'[ "$*" = "api -X POST repos/o/r/statuses/$HEAD --input -" ] && [ "$GH_TOKEN" = status-token ] && cat > "$POSTED" && exit 0',
					"exit 1",
					"",
				].join("\n"),
			);
			chmodSync(join(dir, "gh"), 0o755);
			const posted = join(dir, "posted.json");
			const step = (token) => {
				rmSync(posted, { force: true });
				const ran = spawnSync("bash", ["-e", "-c", run], {
					encoding: "utf8",
					env: {
						PATH: `${dir}:${process.env.PATH}`,
						HOME: dir,
						STATUS_TOKEN: token,
						REPOSITORY: "o/r",
						HEAD: head,
						PULL_URL: "https://github.com/o/r/pull/7",
						POSTED: posted,
					},
				});
				return {
					code: ran.status,
					stdout: ran.stdout,
					status: existsSync(posted) ? JSON.parse(readFileSync(posted, "utf8")) : undefined,
				};
			};
			expect(step("another-token")).toMatchObject({ code: 1, status: undefined });
			expect(step("status-token")).toEqual({
				code: 0,
				stdout: "",
				status: {
					state: "pending",
					context: "melian/review",
					description: "A Melian round is reviewing this head",
					target_url: "https://github.com/o/r/pull/7",
				},
			});
			expect(step("")).toEqual({
				code: 1,
				stdout: "::error::the melian-round Environment holds no MELIAN_STATUS_TOKEN\n",
				status: undefined,
			});
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("posts the moved notice when the pull request moved during the round, from a fresh read", () => {
		const { run } = workflow.jobs.report.steps.find((step) => step.name === "Comment on the pull request");
		const dir = mkdtempSync(join(tmpdir(), "round-workflow-"));
		try {
			const base = "b".repeat(40);
			const head = "1".repeat(40);
			const mergeBase = "e".repeat(40);
			// A fake gh answers only the fresh read of the pull request, the comment listing, and the post with the status token,
			// which it keeps.
			writeFileSync(
				join(dir, "gh"),
				[
					"#!/bin/sh",
					'if [ "$*" = "api repos/o/r/pulls/7 --jq .base.sha + \\" \\" + .head.sha" ]; then [ -n "$NOW" ] && echo "$NOW"; exit; fi',
					'[ "$1 $2 $3" = "api --paginate repos/o/r/issues/7/comments?per_page=100" ] && exit 0',
					'[ "$1 $2 $3 $4 $5" = "api -X POST repos/o/r/issues/7/comments -F" ] && [ "$GH_TOKEN" = status-token ] && cp "$(printf %s "$6" | sed s/^body=@//)" "$POSTED" && exit 0',
					"exit 1",
					"",
				].join("\n"),
			);
			chmodSync(join(dir, "gh"), 0o755);
			const round = join(dir, "round");
			mkdirSync(round);
			const verdict = { status: "passed", blocking: false, findings: { block: [], acknowledge: [] }, notRun: [] };
			writeFileSync(join(round, "verdict.json"), JSON.stringify(verdict));
			writeFileSync(join(round, "rounds.json"), JSON.stringify([{ base: mergeBase, head }]));
			writeFileSync(join(round, "exit"), "0\n");
			writeFileSync(join(round, "merge-base"), `${mergeBase}\n`);
			writeFileSync(join(round, "nonce"), "0123456789abcdef0123456789abcdef\n");
			const posted = join(dir, "posted.md");
			const step = (now) => {
				rmSync(posted, { force: true });
				const ran = spawnSync("bash", ["-e", "-c", run], {
					cwd: fileURLToPath(new URL("..", import.meta.url)),
					encoding: "utf8",
					env: {
						PATH: `${dir}:${process.env.PATH}`,
						HOME: dir,
						RUNNER_TEMP: dir,
						REPOSITORY: "o/r",
						NUMBER: "7",
						BASE: base,
						HEAD: head,
						RUN_URL: "https://example.test/run",
						RUN_ID: "9",
						NOW: now,
						POSTED: posted,
						STATUS_TOKEN: "status-token",
					},
				});
				expect(ran.status, ran.stderr).toBe(0);
				return readFileSync(posted, "utf8").split("\n").slice(1).join("\n");
			};
			const opening = "Melian round on `bbbbbbbbbbbb`...`111111111111`, exit 0: [run](https://example.test/run)\n\n";
			expect(step(`${base} ${head}`)).toBe(
				`${opening}\`\`\`text\nVerdict: passed\n\nNo findings above advisory.\n\`\`\`\n`,
			);
			expect(step(`${base} ${"3".repeat(40)}`)).toBe(
				`${opening}The pull request moved to \`bbbbbbbbbbbb\`...\`333333333333\` during the round, so this round posts no findings. Start a new round.\n`,
			);
			expect(step("")).toBe(
				`${opening}The pull request could not be read again before posting, so this round posts no findings. Start a new round.\n`,
			);
			const merge = "Merge the base first.";
			const retry = "The static job left no results. Rerun all jobs, including static.";
			writeFileSync(join(round, "missing-static"), "");
			for (const [target, advice, wrong] of [
				[base, merge, retry],
				[undefined, retry, merge],
				[mergeBase, retry, merge],
			]) {
				writeFileSync(join(round, "verdict.json"), JSON.stringify({ ...verdict, merge: target }));
				const body = step(`${base} ${head}`);
				expect(body).toContain(advice);
				expect(body).not.toContain(wrong);
			}
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("edits the comment this run already posted rather than post a second", () => {
		const { run } = workflow.jobs.report.steps.find((step) => step.name === "Comment on the pull request");
		const dir = mkdtempSync(join(tmpdir(), "round-workflow-"));
		try {
			const base = "b".repeat(40);
			const head = "1".repeat(40);
			const nonce = "0123456789abcdef0123456789abcdef";
			const actions = { login: "github-actions[bot]", id: 41898282 };
			const comments = [
				{ id: 54, user: actions, body: `<!-- melian-round run:8 nonce:${nonce} -->\nan earlier run` },
				{ id: 55, user: actions, body: `<!-- melian-round run:9 nonce:${nonce} -->\nany workflow` },
				{
					id: 56,
					user: { login: "melian-status-bot", id: 353727783 },
					body: `<!-- melian-round run:9 nonce:${nonce} -->\nthis run`,
				},
			];
			// A fake gh answers only the fresh read, the listing, which holds this run's comment, and an edit of comment 56
			// with the status token, which it answers as GitHub does, with the comment it stored.
			writeFileSync(
				join(dir, "gh"),
				[
					"#!/bin/sh",
					'if [ "$*" = "api repos/o/r/pulls/7 --jq .base.sha + \\" \\" + .head.sha" ]; then echo "$NOW"; exit; fi',
					'[ "$1 $2 $3 $4" = "api --paginate repos/o/r/issues/7/comments?per_page=100 --jq" ] && printf "%s" "$COMMENTS" | jq -r "$5" && exit 0',
					'[ "$1 $2 $3 $4 $5" = "api -X PATCH repos/o/r/issues/comments/56 -F" ] && [ "$GH_TOKEN" = status-token ] && cp "$(printf %s "$6" | sed s/^body=@//)" "$EDITED" && printf "%s" "$ANSWER" && exit 0',
					"exit 1",
					"",
				].join("\n"),
			);
			chmodSync(join(dir, "gh"), 0o755);
			const answer = JSON.stringify({
				id: 56,
				body: "the body GitHub stored",
				issue_url: "https://api.github.com/repos/o/r/issues/7",
			});
			const round = join(dir, "round");
			mkdirSync(round);
			writeFileSync(
				join(round, "verdict.json"),
				JSON.stringify({ status: "passed", blocking: false, findings: { block: [], acknowledge: [] }, notRun: [] }),
			);
			writeFileSync(join(round, "rounds.json"), JSON.stringify([{ base: "e".repeat(40), head }]));
			writeFileSync(join(round, "exit"), "0\n");
			writeFileSync(join(round, "merge-base"), `${"e".repeat(40)}\n`);
			writeFileSync(join(round, "nonce"), `${nonce}\n`);
			const ran = spawnSync("bash", ["-e", "-c", run], {
				cwd: fileURLToPath(new URL("..", import.meta.url)),
				encoding: "utf8",
				env: {
					PATH: `${dir}:${process.env.PATH}`,
					HOME: dir,
					RUNNER_TEMP: dir,
					REPOSITORY: "o/r",
					NUMBER: "7",
					BASE: base,
					HEAD: head,
					RUN_URL: "https://example.test/run",
					RUN_ID: "9",
					NOW: `${base} ${head}`,
					COMMENTS: JSON.stringify(comments),
					EDITED: join(dir, "edited.md"),
					STATUS_TOKEN: "status-token",
					ANSWER: answer,
				},
			});
			expect([ran.status, ran.stderr]).toEqual([0, ""]);
			// The record step hashes this answer, so an edit keeps it as a post does.
			expect(readFileSync(join(dir, "posted.json"), "utf8")).toBe(answer);
			expect(readFileSync(join(dir, "edited.md"), "utf8")).toBe(readFileSync(join(dir, "comment.md"), "utf8"));
			expect(readFileSync(join(dir, "edited.md"), "utf8")).toMatch(
				new RegExp(`^<!-- melian-round run:9 nonce:${nonce} -->\nMelian round on `),
			);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("posts as melian-status-bot alone: it overwrites no other login's comment, and posts nothing without the token", () => {
		const { run } = workflow.jobs.report.steps.find((step) => step.name === "Comment on the pull request");
		const dir = mkdtempSync(join(tmpdir(), "round-workflow-"));
		try {
			const base = "b".repeat(40);
			const head = "1".repeat(40);
			const nonce = "0123456789abcdef0123456789abcdef";
			// A fake gh answers the fresh read and the listing, and logs every write it is asked for with the token it saw.
			writeFileSync(
				join(dir, "gh"),
				[
					"#!/bin/sh",
					'if [ "$*" = "api repos/o/r/pulls/7 --jq .base.sha + \\" \\" + .head.sha" ]; then echo "$NOW"; exit; fi',
					'[ "$1 $2 $3 $4" = "api --paginate repos/o/r/issues/7/comments?per_page=100 --jq" ] && printf "%s" "$COMMENTS" | jq -r "$5" && exit 0',
					'[ "$1 $2" = "api -X" ] && echo "$3 $4 $GH_TOKEN" >> "$WRITES" && exit 0',
					"exit 1",
					"",
				].join("\n"),
			);
			chmodSync(join(dir, "gh"), 0o755);
			const round = join(dir, "round");
			mkdirSync(round);
			writeFileSync(
				join(round, "verdict.json"),
				JSON.stringify({ status: "passed", blocking: false, findings: { block: [], acknowledge: [] }, notRun: [] }),
			);
			writeFileSync(join(round, "rounds.json"), JSON.stringify([{ base: "e".repeat(40), head }]));
			writeFileSync(join(round, "exit"), "0\n");
			writeFileSync(join(round, "merge-base"), `${"e".repeat(40)}\n`);
			writeFileSync(join(round, "nonce"), `${nonce}\n`);
			const writes = join(dir, "writes.log");
			const step = (token, authors) => {
				rmSync(writes, { force: true });
				const comments = authors.map(([login, id], index) => ({
					id: 60 + index,
					user: { login, id },
					body: `<!-- melian-round run:9 nonce:${nonce} -->\nsame marker`,
				}));
				const ran = spawnSync("bash", ["-e", "-c", run], {
					cwd: fileURLToPath(new URL("..", import.meta.url)),
					encoding: "utf8",
					env: {
						PATH: `${dir}:${process.env.PATH}`,
						HOME: dir,
						RUNNER_TEMP: dir,
						REPOSITORY: "o/r",
						NUMBER: "7",
						BASE: base,
						HEAD: head,
						RUN_URL: "https://example.test/run",
						RUN_ID: "9",
						NOW: `${base} ${head}`,
						COMMENTS: JSON.stringify(comments),
						WRITES: writes,
						GH_TOKEN: "github-token",
						STATUS_TOKEN: token,
					},
				});
				return [ran.status, ran.stdout, existsSync(writes) ? readFileSync(writes, "utf8") : ""];
			};
			expect(
				step("status-token", [
					["github-actions[bot]", 41898282],
					["redbeard", 40684],
				]),
			).toEqual([0, "", "POST repos/o/r/issues/7/comments status-token\n"]);
			// After a rename, another account holds the login: its planted comment is never edited, even under that login.
			expect(
				step("status-token", [
					["melian-status-bot-renamed", 353727783],
					["melian-status-bot", 999],
				]),
			).toEqual([0, "", "POST repos/o/r/issues/7/comments status-token\n"]);
			expect(step("", [["melian-status-bot", 353727783]])).toEqual([
				1,
				"::error::the melian-round Environment holds no MELIAN_STATUS_TOKEN\n",
				"",
			]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("hands the status token to the gh writes alone, never to a node script that reads comments or verdicts", () => {
		const dir = mkdtempSync(join(tmpdir(), "round-workflow-"));
		try {
			const base = "b".repeat(40);
			const head = "1".repeat(40);
			const nonce = "0123456789abcdef0123456789abcdef";
			// A wrapper node logs each script it ran with a status token in its environment, then runs the real node.
			writeFileSync(
				join(dir, "node"),
				`#!/bin/sh\n[ -n "$STATUS_TOKEN" ] && echo "$1" >> "$NODE_SAW"\nexec ${JSON.stringify(process.execPath)} "$@"\n`,
			);
			chmodSync(join(dir, "node"), 0o755);
			// A fake gh answers the reads the steps make, and logs every write with the token it saw.
			writeFileSync(
				join(dir, "gh"),
				[
					"#!/bin/sh",
					'if [ "$*" = "api repos/o/r/pulls/7 --jq .base.sha + \\" \\" + .head.sha" ]; then echo "$NOW"; exit; fi',
					'[ "$1 $2 $3" = "api --paginate repos/o/r/issues/7/comments?per_page=100" ] && exit 0',
					'[ "$1 $2" = "api -X" ] && cat > /dev/null && echo "$3 $4 $GH_TOKEN" >> "$WRITES" && printf "%s" "$ANSWER" && exit 0',
					"exit 1",
					"",
				].join("\n"),
			);
			chmodSync(join(dir, "gh"), 0o755);
			const round = join(dir, "round");
			mkdirSync(round);
			writeFileSync(
				join(round, "verdict.json"),
				JSON.stringify({ status: "passed", blocking: false, findings: { block: [], acknowledge: [] }, notRun: [] }),
			);
			writeFileSync(join(round, "rounds.json"), JSON.stringify([{ base: "e".repeat(40), head }]));
			writeFileSync(join(round, "exit"), "0\n");
			writeFileSync(join(round, "merge-base"), `${"e".repeat(40)}\n`);
			writeFileSync(join(round, "nonce"), `${nonce}\n`);
			const saw = join(dir, "saw.log");
			const writes = join(dir, "writes.log");
			for (const name of ["Comment on the pull request", "Record the comment's body"]) {
				const { run } = workflow.jobs.report.steps.find((step) => step.name === name);
				const ran = spawnSync("bash", ["-e", "-c", run], {
					cwd: fileURLToPath(new URL("..", import.meta.url)),
					encoding: "utf8",
					env: {
						PATH: `${dir}:${process.env.PATH}`,
						HOME: dir,
						RUNNER_TEMP: dir,
						GITHUB_WORKSPACE: dir,
						REPOSITORY: "o/r",
						NUMBER: "7",
						BASE: base,
						HEAD: head,
						RUN_URL: "https://example.test/run",
						RUN_ID: "9",
						NOW: `${base} ${head}`,
						GH_TOKEN: "github-token",
						STATUS_TOKEN: "status-token",
						NODE_SAW: saw,
						WRITES: writes,
						SHA: "c".repeat(40),
						ANSWER: JSON.stringify({
							body: "posted",
							html_url: "https://github.com/o/r/pull/7#issuecomment-56",
							issue_url: "https://api.github.com/repos/o/r/issues/7",
						}),
					},
				});
				expect(ran.status, `${name}: ${ran.stderr}`).toBe(0);
			}
			expect(existsSync(saw) ? readFileSync(saw, "utf8") : "").toBe("");
			expect(readFileSync(writes, "utf8")).toBe(
				`POST repos/o/r/issues/7/comments status-token\nPOST repos/o/r/statuses/${"c".repeat(40)} status-token\n`,
			);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("records the body GitHub stored for the comment, on the commit this run built, after melian/review", () => {
		const report = workflow.jobs.report.steps;
		const index = report.findIndex((step) => step.name === "Record the comment's body");
		expect(index).toBe(report.length - 1);
		expect(index).toBeGreaterThan(report.findIndex((step) => step.name === "Set melian/review on the reviewed head"));
		const { run, env, if: condition } = report[index];
		// A comment step that failed or was skipped left no answer of this run's to record.
		expect(condition).toBe(actions("!cancelled() && steps.comment.outcome == 'success'"));
		expect(report.find((step) => step.name === "Comment on the pull request").id).toBe("comment");
		expect(env).toEqual({
			STATUS_TOKEN: actions("secrets.MELIAN_STATUS_TOKEN"),
			REPOSITORY: actions("github.repository"),
			NUMBER: actions("inputs.pull_request"),
			SHA: actions("github.sha"),
			RUN_ID: actions("github.run_id"),
		});
		const dir = mkdtempSync(join(tmpdir(), "round-workflow-"));
		try {
			const sha = "c".repeat(40);
			// A fake gh answers only the status post on the run's commit when it carries the status token, which it keeps.
			writeFileSync(
				join(dir, "gh"),
				[
					"#!/bin/sh",
					'[ "$*" = "api -X POST repos/o/r/statuses/$SHA --input $RUNNER_TEMP/record.json" ] && [ "$GH_TOKEN" = status-token ] && cp "$6" "$RECORDED" && exit 0',
					"exit 1",
					"",
				].join("\n"),
			);
			chmodSync(join(dir, "gh"), 0o755);
			const recorded = join(dir, "recorded.json");
			// The comment step sent this file, but the record hashes the body GitHub answered with, not the file.
			writeFileSync(join(dir, "comment.md"), "what the job sent\n");
			const step = ({ answer, token = "status-token", number = "7" }) => {
				rmSync(recorded, { force: true });
				writeFileSync(join(dir, "posted.json"), answer);
				const ran = spawnSync("bash", ["-e", "-c", run], {
					cwd: fileURLToPath(new URL("..", import.meta.url)),
					encoding: "utf8",
					env: {
						PATH: `${dir}:${process.env.PATH}`,
						HOME: dir,
						RUNNER_TEMP: dir,
						REPOSITORY: "o/r",
						NUMBER: number,
						SHA: sha,
						RUN_ID: "9",
						STATUS_TOKEN: token,
						RECORDED: recorded,
					},
				});
				return [
					ran.status,
					ran.stdout,
					existsSync(recorded) ? JSON.parse(readFileSync(recorded, "utf8")) : undefined,
				];
			};
			const stored = "<!-- melian-round run:9 nonce:0123456789abcdef0123456789abcdef -->\r\nwhat GitHub stored";
			const answer = JSON.stringify({
				body: stored,
				html_url: "https://github.com/o/r/pull/7#issuecomment-56",
				issue_url: "https://api.github.com/repos/o/r/issues/7",
			});
			const description = `run 9 pull 7 body sha256 ${createHash("sha256").update(stored, "utf8").digest("hex")}`;
			expect(step({ answer })).toEqual([
				0,
				`melian/round-comment on ${sha}: ${description}\n`,
				{
					state: "success",
					context: "melian/round-comment",
					description,
					target_url: "https://github.com/o/r/pull/7#issuecomment-56",
				},
			]);
			// An answer that cannot be read, or that puts the comment on another pull request, records nothing.
			expect(step({ answer: "" })).toEqual([1, "", undefined]);
			expect(step({ answer, number: "8" })).toEqual([1, "", undefined]);
			expect(step({ answer, token: "" })).toEqual([
				1,
				"::error::the melian-round Environment holds no MELIAN_STATUS_TOKEN\n",
				undefined,
			]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("keeps no token in any checkout's git configuration", () => {
		const checkouts = steps.filter((step) => step.uses?.startsWith("actions/checkout@"));
		expect(checkouts.map((step) => [step.job, step.with?.["persist-credentials"]])).toEqual([
			["gate", false],
			["static", false],
			["round", false],
			["record", false],
			["report", false],
		]);
	});

	it("relays the records in a job of its own, with no Environment, no secret and a token that writes contents", () => {
		const { record } = workflow.jobs;
		expect([record.needs, record.if, record.environment]).toEqual([
			["gate", "round"],
			"!cancelled() && needs.round.result == 'success' && needs.round.outputs.records != ''",
			undefined,
		]);
		expect(record.permissions).toEqual({ contents: "write", "pull-requests": "read" });
		expect(JSON.stringify(record)).not.toContain("secrets.");
		// A round outlasts several merges to main, so the record job carries on after a move as the report job does.
		expect(record.steps[0]).toEqual(workflow.jobs.report.steps[0]);
		expect(record.steps[1].with).toEqual({ path: "melian", "fetch-depth": 0, "persist-credentials": false });
		expect(record.steps[2]).toEqual({
			name: "Refuse unless rulesets keep the default branch and melian/state",
			env: { GH_TOKEN: actions("github.token"), REPOSITORY: actions("github.repository") },
			run: "bash melian/scripts/state-rulesets.sh",
		});
		const download = record.steps.find((step) => step.uses?.startsWith("actions/download-artifact@"));
		expect(download.with).toEqual({
			"artifact-ids": actions("needs.round.outputs.records"),
			"merge-multiple": true,
			path: `${actions("runner.temp")}/records`,
		});
		const relay = record.steps.at(-1);
		expect(relay.name).toBe("Relay the round's records to melian/state");
		expect(relay.env).toEqual({
			GH_TOKEN: actions("github.token"),
			NUMBER: actions("inputs.pull_request"),
			BASE: actions("needs.gate.outputs.base"),
			HEAD: actions("needs.gate.outputs.head"),
		});
		const lines = relay.run.trim().split("\n");
		expect(lines[0]).toBe("gh auth setup-git");
		expect(relay.run).toContain(
			'records relay "#$NUMBER" --from "dir:$RUNNER_TEMP/records" \\\n  --expect-base "$BASE" --expect-head "$HEAD"\n',
		);
		expect(relay.run).not.toContain("--check");
		expect([relay.id, record.outputs]).toEqual(["relay", { round: actions("steps.relay.outputs.round") }]);
		const dir = mkdtempSync(join(tmpdir(), "round-workflow-"));
		try {
			const id = "d".repeat(64);
			const batch = join(dir, "records/changesets/pull-0123456789abcdef");
			for (const file of [
				`round/${"e".repeat(64)}/${id}.json`,
				`account/${"f".repeat(64)}/${"0".repeat(64)}.json`,
			]) {
				mkdirSync(join(batch, file, ".."), { recursive: true });
				writeFileSync(join(batch, file), "{}");
			}
			// Stand-ins for gh and Melian, whose relay lands the batch or refuses it.
			for (const [name, code] of [
				["gh", "exit 0"],
				["node", 'exit "$RELAY"'],
			]) {
				writeFileSync(join(dir, name), `#!/bin/sh\n${code}\n`);
				chmodSync(join(dir, name), 0o755);
			}
			const named = (relayed) => {
				const output = join(dir, "output");
				writeFileSync(output, "");
				const env = { PATH: `${dir}:${process.env.PATH}`, RUNNER_TEMP: dir, GITHUB_OUTPUT: output, RELAY: relayed };
				const { status } = spawnSync("bash", ["-e", "-c", relay.run], { env });
				return [status, readFileSync(output, "utf8")];
			};
			expect([named("0"), named("1")]).toEqual([
				[0, `round=${id}\n`],
				[1, ""],
			]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("checks the round's records with the relay before uploading them, and names the artefact only when it passes", () => {
		const { run } = workflow.jobs.round.steps.find((step) => step.id === "records");
		const dir = mkdtempSync(join(tmpdir(), "round-workflow-"));
		try {
			// A fake node answers only the relay's check of this pull request's records, at the gate's base and head.
			writeFileSync(
				join(dir, "node"),
				[
					"#!/bin/sh",
					`[ "$*" = "packages/cli/bin/melian.js records relay #7 --from dir:$RUNNER_TEMP/checked-records --expect-base ${"2".repeat(40)} --expect-head ${"1".repeat(40)} --check" ] && exit "$RELAY"`,
					"exit 3",
					"",
				].join("\n"),
			);
			chmodSync(join(dir, "node"), 0o755);
			const step = (relay, records = true) => {
				const temp = mkdtempSync(join(dir, "temp-"));
				if (records) {
					mkdirSync(join(temp, "records", "changesets"), { recursive: true });
					writeFileSync(join(temp, "records", "changesets", "a.json"), "{}");
				}
				const output = join(temp, "output");
				writeFileSync(output, "");
				const ran = spawnSync("bash", ["-e", "-c", run], {
					encoding: "utf8",
					env: {
						PATH: `${dir}:${process.env.PATH}`,
						RUNNER_TEMP: temp,
						GITHUB_OUTPUT: output,
						NUMBER: "7",
						BASE: "2".repeat(40),
						HEAD: "1".repeat(40),
						ATTEMPT: "2",
						RELAY: String(relay),
					},
				});
				// What the upload reads is the copy the relay checked, never the folder the review wrote, which could change.
				if (records) writeFileSync(join(temp, "records", "late.json"), "{}");
				const copy = join(temp, "checked-records");
				const copied = records && ran.status === 0 ? readdirSync(copy, { recursive: true }).sort() : [];
				return [ran.status, readFileSync(output, "utf8"), copied];
			};
			expect(step(0)).toEqual([0, "name=melian-records-2\n", ["changesets", "changesets/a.json"]]);
			expect(step(1)).toEqual([1, "", []]);
			expect(step(0, false)).toEqual([0, "", []]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	const containment = "node --conditions=@melian-agent/source scripts/round-probe-containment.mjs";

	it("installs the sandbox and proves containment after the install, before any step holds a login, with no token", () => {
		const round = workflow.jobs.round.steps;
		const at = (find) => round.findIndex(find);
		const install = at((step) => step.run === "npm ci --ignore-scripts");
		const sandbox = at((step) => step.name === "Let probes run under bubblewrap");
		const proof = at((step) => step.name === "Prove a probe cannot reach the round's secrets");
		const moved = at((step) => step.name === "Refuse a pull request that moved after the gate");
		const secret = at((step) => JSON.stringify(step).includes("secrets."));
		expect([install < sandbox, sandbox < proof, proof < moved, moved < secret]).toEqual([true, true, true, true]);
		expect(round[sandbox].run).toContain("sudo apt-get install -y -qq bubblewrap socat ripgrep");
		expect(round[sandbox].run).toContain("sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0");
		expect(round[sandbox].env).toBeUndefined();
		for (const step of [round[sandbox], round[proof]]) {
			expect(JSON.stringify(step), step.name).not.toMatch(/secrets\.|github\.token|TOKEN/);
		}
		expect(round[proof]["working-directory"]).toBe("melian");
		expect(round[proof].run).toContain(`if ! ${containment}; then`);
		expect(round[proof].env).toEqual({ MELIAN_PROBE_POLICY_COMMIT: actions("needs.gate.outputs.base") });
	});

	it("ends the round unreviewed when a probe reaches what the round would hold, and carries on when none does", () => {
		const { run } = workflow.jobs.round.steps.find(
			(step) => step.name === "Prove a probe cannot reach the round's secrets",
		);
		const dir = mkdtempSync(join(tmpdir(), "round-workflow-"));
		try {
			// A fake node answers only the containment script's command line, with the exit the test asks for.
			writeFileSync(
				join(dir, "node"),
				[
					"#!/bin/sh",
					'[ "$*" = "--conditions=@melian-agent/source scripts/round-probe-containment.mjs" ] || exit 99',
					'exit "$CONTAINED"',
					"",
				].join("\n"),
			);
			chmodSync(join(dir, "node"), 0o755);
			const step = (contained) => {
				rmSync(join(dir, "public"), { recursive: true, force: true });
				const ran = spawnSync("bash", ["-e", "-c", run], {
					encoding: "utf8",
					env: { PATH: `${dir}:${process.env.PATH}`, HOME: dir, RUNNER_TEMP: dir, CONTAINED: contained },
				});
				const exit = existsSync(join(dir, "public", "exit"))
					? readFileSync(join(dir, "public", "exit"), "utf8")
					: undefined;
				return [ran.status, ran.stdout, exit];
			};
			expect(step("0")).toEqual([0, "", undefined]);
			const refused =
				"::error::a probe on this runner reached what the round would hold, so the round does not run\n";
			expect(step("1")).toEqual([1, refused, "none\n"]);
			expect(step("99")).toEqual([1, refused, "none\n"]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("sets none of the variables sandbox-runtime reads from Melian's process for a probe's command line", () => {
		const { env, run } = workflow.jobs.round.steps.find((step) => step.name === "Run the round");
		const read = [
			"CLAUDE_CODE_TMPDIR",
			"CLAUDE_TMPDIR",
			"JAVA_TOOL_OPTIONS",
			"GIT_CONFIG_COUNT",
			"NODE_EXTRA_CA_CERTS",
			"HTTP_PROXY",
			"HTTPS_PROXY",
			"ALL_PROXY",
			"NO_PROXY",
		];
		const named = new RegExp(`\\b(${read.join("|")})\\b`, "i");
		expect(Object.keys(env).filter((name) => named.test(name))).toEqual([]);
		expect(run.split("\n").filter((line) => named.test(line))).toEqual([]);
	});

	it("proves containment on every pull request in check.yml's Linux job, under the round job's Node", () => {
		const check = parse(
			readFileSync(fileURLToPath(new URL("../.github/workflows/check.yml", import.meta.url)), "utf8"),
		);
		// CI runs Node 26 alone, so the proof runs on every check job, under the Node the round job pins.
		expect(check.jobs.check.strategy.matrix.node).toEqual([26]);
		const linux = check.jobs.check.steps;
		const proof = linux.findIndex((step) => step.run === containment);
		expect(proof).toBeGreaterThan(-1);
		expect(linux[proof]?.if).toBeUndefined();
		// CI proves the change's own policy: the commit checked out, which github.sha names for every event it runs on.
		expect(linux[proof]?.env).toEqual({ MELIAN_PROBE_POLICY_COMMIT: actions("github.sha") });
		expect(linux.findIndex((step) => step.name === "Let probes run under bubblewrap")).toBeLessThan(proof);
		expect(linux.findIndex((step) => step.run === "npm ci --ignore-scripts")).toBeLessThan(proof);
	});
});

describe("the static job holds no model login", () => {
	it.each([0, 1])("runs the producer for the approved pair and handles exit %i", (code) => {
		const { run, env } = workflow.jobs.static.steps.find((s) => s.id === "produce");
		expect(env).toEqual({
			GITHUB_TOKEN: actions("github.token"),
			NUMBER: actions("inputs.pull_request"),
			BASE: actions("needs.gate.outputs.base"),
			HEAD: actions("needs.gate.outputs.head"),
		});
		const dir = mkdtempSync(join(tmpdir(), "round-producer-"));
		try {
			const stub = join(dir, "node");
			writeFileSync(
				stub,
				[
					"#!/bin/sh",
					'printf "%s\\n" "$@" > "$RUNNER_TEMP/args"',
					'echo "private stdout"',
					'echo "private stderr" >&2',
					'exit "$RESULT"',
					"",
				].join("\n"),
				{ mode: 0o755 },
			);
			const base = "a".repeat(40);
			const head = "b".repeat(40);
			const result = spawnSync("bash", ["-e", "-c", run], {
				encoding: "utf8",
				env: {
					PATH: `${dir}:${process.env.PATH}`,
					RUNNER_TEMP: dir,
					RESULT: String(code),
					NUMBER: "42",
					BASE: base,
					HEAD: head,
				},
			});
			expect(result.status).toBe(code);
			expect(readFileSync(join(dir, "args"), "utf8").trim().split("\n")).toEqual([
				"packages/cli/bin/melian.js",
				"review",
				"#42",
				"--expect-base",
				base,
				"--expect-head",
				head,
				"--static-out",
				join(dir, "static"),
			]);
			expect(readFileSync(join(dir, "static.log"), "utf8")).toBe("private stdout\nprivate stderr\n");
			expect(result.stderr).toBe("");
			expect(result.stdout).not.toContain("private");
			if (code === 0) expect(result.stdout).toBe("");
			else expect(result.stdout).toContain("::error::The static job could not prepare the checks.");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
	it("runs first without an Environment and the review cannot start static tools after a crash", () => {
		const { static: producer, round } = workflow.jobs;

		expect(producer.needs).toEqual(["gate", "pending"]);
		expect(producer.permissions).toEqual({ contents: "read", "pull-requests": "read" });
		expect(producer.environment).toBeUndefined();
		expect(JSON.stringify(producer)).not.toMatch(
			/secrets\.|CODEX_AUTH_B64|CLAUDE_CODE_OAUTH_TOKEN|MELIAN_STATUS_TOKEN/,
		);
		expect(producer.steps.find((s) => s.id === "produce").run).toContain('--static-out "$RUNNER_TEMP/static"');
		expect(round.if).toBe("!cancelled() && needs.gate.result == 'success' && needs.pending.result == 'success'");
		expect(round.steps.find((s) => s.id === "review").run).toContain('--static-in "$RUNNER_TEMP/static"');
		const receive = round.steps.findIndex((step) => step.id === "receive");
		expect(round.steps[receive].with.path).toBe(`${actions("runner.temp")}/received`);
		expect(round.steps[receive + 1]).toMatchObject({
			if: "steps.receive.outcome == 'success'",
			run: 'mv "$RUNNER_TEMP/received" "$RUNNER_TEMP/static"',
		});
		expect(round.steps[receive]["continue-on-error"]).toBe(true);
		expect(round.steps[receive].if).toBe("needs.static.result == 'success' && needs.static.outputs.records != ''");
	});
	it("passes exact artefact IDs to each reader, including on a retry of just the report", () => {
		const downloads = steps.filter((s) => s.uses?.startsWith("actions/download-artifact@"));
		expect(downloads.map((s) => [s.job, s.with["artifact-ids"], s.with.name])).toEqual([
			["round", actions("needs.static.outputs.records"), undefined],
			["record", actions("needs.round.outputs.records"), undefined],
			["report", actions("needs.round.outputs.artifact"), undefined],
		]);
		for (const s of downloads) expect(s.with["merge-multiple"]).toBe(true);
	});
});
