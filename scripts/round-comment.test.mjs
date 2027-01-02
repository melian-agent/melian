import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { fenced, marker, maxLength, RoundComment } from "./round.mjs";

const script = fileURLToPath(new URL("./round-comment.mjs", import.meta.url));
const goldenJson = fileURLToPath(new URL("../packages/core/test/golden/verdict.json", import.meta.url));
const golden = JSON.parse(readFileSync(goldenJson, "utf8"));
const run = "https://github.com/melian-agent/melian/actions/runs/1";
const nonce = "0123456789abcdef0123456789abcdef";
const base = "b".repeat(40);
const head = "0123456789abcdef0123456789abcdef01234567";
const ids = [...golden.findings.block, ...golden.findings.acknowledge].map((finding) => finding.properties.id);
const header = (exit) =>
	`${marker("1", nonce)}\nMelian round on \`bbbbbbbbbbbb\`...\`0123456789ab\`, exit ${exit}: [run](${run})`;
const scratch = [];

function directory() {
	const dir = mkdtempSync(join(tmpdir(), "round-comment-"));
	scratch.push(dir);
	return dir;
}

afterEach(() => {
	for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function finding({ id = "aaaaaaaaaaaaaaaa", resolution, severity = "P1", text = "A defect", region }) {
	return {
		ruleId: "rule-a",
		message: { text },
		locations: region === undefined ? [] : [{ physicalLocation: { artifactLocation: { uri: "src/a.ts" }, region } }],
		properties: { id, path: "src/a.ts", severity, resolution, source: { check: "lens.correctness" } },
	};
}

function verdict({ status = "findings", blocking = false, notRun = [], ran, ...findings } = {}) {
	return {
		status,
		blocking,
		findings: { block: [], acknowledge: [], advisory: [], silent: [], ...findings },
		notRun,
		...(ran === undefined ? {} : { ran }),
	};
}

const mergeBase = "e".repeat(40);
const comment = (value, exitCode, current = { base, head }, reviewed = { base: mergeBase, head }) =>
	new RoundComment({
		verdict: value,
		exitCode,
		runUrl: run,
		runId: "1",
		nonce,
		base,
		head,
		mergeBase,
		reviewed,
		current,
	}).body();

function roundsFile(rounds = [{ base: mergeBase, head }]) {
	const path = join(directory(), "rounds.json");
	writeFileSync(path, typeof rounds === "string" ? rounds : JSON.stringify(rounds));
	return path;
}

const read = (options) =>
	RoundComment.read({
		verdict: goldenJson,
		rounds: roundsFile(),
		exitCode: "2",
		runUrl: run,
		runId: "1",
		nonce,
		base,
		head,
		mergeBase,
		current: { base, head },
		...options,
	});
const local = "A local run of melian review shows why each check did not run.";
const fence = (exit, lines) => `${header(exit)}\n\n\`\`\`text\n${lines.join("\n")}\n\`\`\`\n`;

describe("RoundComment", () => {
	it("renders the verdict, the checks that did not run, and every block and acknowledge finding from the JSON", () => {
		expect(read().body()).toBe(
			fence(2, [
				"Verdict: not reviewed, blocking",
				"",
				"3 checks did not run:",
				"  lens.security  failed",
				"  lens.tests  ended",
				"  static.tsc  skipped",
				local,
				"",
				"1 lens stopped short, counted with what it found:",
				"  lens.contracts  its tool call budget of 10 ran out after 10 tool calls and 48,120 tokens",
				"",
				"Above advisory: 4",
				`  P0 block  src/run.ts:40  lens.security  sql-injection  ${ids[0]}  The query interpolates the user's name`,
				"    Why here: This change passes the name straight from the request.",
				"    What to do: Pass the name as a bound parameter.",
				`  P1 block  src/run.ts:12  lens.security  no-eval  ${ids[1]}  eval runs request input`,
				"    Why here: This change routes the body into run() without parsing it.",
				"    What to do: Parse the body with JSON.parse and validate it.",
				`  P1 block  src/run.ts:50  lens.security  no-eval  ${ids[2]}  eval runs a stored template`,
				"    Why here: This change lets users edit that template.",
				"    What to do: Render the template with a sandboxed engine.",
				`  P2 acknowledge  src/total.ts:9  lens.security  missing-test  ${ids[3]}  No test covers the new branch`,
				"    Why here: This change adds the branch.",
				"    What to do: Add a test with a total above the limit.",
			]),
		);
	});

	it("says a failed check the round's probe gaps name could not probe here, and points to the log", () => {
		const gaps = (value) => {
			const path = join(directory(), "probe-gaps.json");
			writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value));
			return path;
		};
		const plain = read().body();
		const unprobed = "  lens.security  failed, since it probes and could not probe here; the round's log names why";
		const security = { check: "lens.security", level: "deep", cause: "untrusted-writer" };
		expect(read({ probeGaps: gaps([security]) }).body()).toBe(
			plain.replace("  lens.security  failed\n", `${unprobed}\n`),
		);
		expect(plain).toContain("  lens.security  failed\n");
		for (const value of [
			[{ ...security, check: "lens.tests" }],
			[{ ...security, check: "static.tsc" }],
			[{ ...security, check: "lens.other" }],
			[{ ...security, check: "lens.security\n" }],
			[{ ...security, check: 7 }],
			[null],
			{ check: "lens.security" },
			"not json",
		])
			expect(read({ probeGaps: gaps(value) }).body()).toBe(plain);
		expect(read({ probeGaps: join(directory(), "missing.json") }).body()).toBe(plain);
	});

	it("says which commit to merge when Melian stopped for it, though the round recorded no review", () => {
		const said = new RoundComment({
			verdict: { merge: base },
			exitCode: "2",
			runUrl: run,
			runId: "1",
			nonce,
			base,
			head,
			mergeBase,
			reviewed: undefined,
			current: { base, head },
		}).body();
		expect(said).toBe(
			`${header(2)}\n\nThe review stopped before it asked any model. This change starts from a commit that holds files it is judged by as the base branch never did. Merge the base branch into it, then start a new round: \`git fetch\`, then \`git merge ${base}\`. A local run of melian review names the files.\n`,
		);
		for (const value of [{ merge: head }, {}, undefined]) expect(comment(value, "2")).not.toContain("git merge");
	});

	it("reports a not-reviewed verdict as not reviewed, whatever else the run printed", () => {
		const value = verdict({ status: "not-reviewed", notRun: [{ name: "lens.tests", status: "failed" }] });
		expect(comment(value, "2")).toBe(
			fence(2, [
				"Verdict: not reviewed",
				"",
				"1 check did not run:",
				"  lens.tests  failed",
				local,
				"",
				"No findings above advisory.",
			]),
		);
	});

	it("renders each status at the exit code melian gives it", () => {
		expect(comment(verdict({ status: "passed" }), "0")).toBe(
			fence(0, ["Verdict: passed", "", "No findings above advisory."]),
		);
		expect(comment(verdict(), "3")).toBe(fence(3, ["Verdict: findings", "", "No findings above advisory."]));
		expect(comment(verdict({ blocking: true }), "1")).toBe(
			fence(1, ["Verdict: findings, blocking", "", "No findings above advisory."]),
		);
	});

	it("reads a verdict whose exit code disagrees with its status as not reviewed", () => {
		const cases = [
			[verdict({ status: "passed" }), "2", "melian exited 2, which does not match a verdict that reads passed"],
			[
				verdict({ status: "not-reviewed" }),
				"0",
				"melian exited 0, which does not match a verdict that reads not reviewed",
			],
			[
				verdict({ blocking: true }),
				"3",
				"melian exited 3, which does not match a verdict that reads findings, blocking",
			],
			[verdict(), "1", "melian exited 1, which does not match a verdict that reads findings"],
			[
				verdict({ status: "passed" }),
				"none",
				"melian exited none, which does not match a verdict that reads passed",
			],
		];
		for (const [value, exit, problem] of cases) {
			expect(comment(value, exit)).toBe(
				fence(exit, ["Verdict: not reviewed", "", `${problem}; a local run of melian review says why.`]),
			);
		}
	});

	it("reads a missing or malformed verdict as not reviewed, naming what is wrong", () => {
		const { findings, ...noFindings } = verdict();
		const cases = [
			[undefined, "melian wrote no verdict"],
			[null, "melian wrote no verdict"],
			["Verdict: passed", "melian wrote no verdict"],
			[{ ...verdict(), status: "clean" }, "the verdict names no known status"],
			[{ ...verdict(), status: "toString" }, "the verdict names no known status"],
			[{ ...verdict(), blocking: "no" }, "the verdict does not say whether it blocks"],
			[noFindings, "the verdict holds no findings"],
			[{ ...verdict(), findings: null }, "the verdict holds no findings"],
			[{ ...verdict(), findings: { acknowledge: [] } }, "the verdict holds no block or acknowledge findings"],
			[{ ...verdict(), findings: { block: [] } }, "the verdict holds no block or acknowledge findings"],
			[{ ...verdict(), notRun: undefined }, "the verdict does not list the checks that did not run"],
		];
		for (const [value, problem] of cases) {
			expect(comment(value, "3"), problem).toBe(
				fence(3, ["Verdict: not reviewed", "", `${problem}; a local run of melian review says why.`]),
			);
		}
	});

	it("reads a verdict file that is absent or not JSON as no verdict", () => {
		const dir = directory();
		writeFileSync(join(dir, "verdict.json"), "Verdict: passed\n");
		expect(read({ verdict: join(dir, "absent.json"), exitCode: "0" }).verdict).toBeUndefined();
		expect(read({ verdict: join(dir, "verdict.json"), exitCode: "0" }).verdict).toBeNull();
	});

	it("lists provisional checks apart from the checks that did not run, by name and status alone", () => {
		const value = verdict({
			status: "not-reviewed",
			notRun: [
				{ name: "static.mutation", status: "provisional", reason: "reused an earlier head's results" },
				{
					name: "lens.a",
					status: "ended",
					level: "careful",
					budgetEnded: { budget: "tools", limit: 90, tokens: 12_000, tools: 90 },
					reason: "a note",
				},
				{ name: "lens.b", status: "skipped" },
			],
		});
		expect(comment(value, "2")).toBe(
			fence(2, [
				"Verdict: not reviewed",
				"",
				"Provisional:",
				"  static.mutation  provisional",
				local,
				"",
				"2 checks did not run:",
				"  lens.a  ended",
				"  lens.b  skipped",
				local,
				"",
				"No findings above advisory.",
			]),
		);
	});

	it("lists each lens that stopped short and still counted, from its budget's numbers alone", () => {
		const value = verdict({
			status: "passed",
			ran: [
				{
					name: "lens.durability",
					status: "ran",
					level: "quick",
					budgetEnded: { budget: "tools", limit: 30, tokens: 12_000, tools: 30 },
					unreached: [2],
					reason: "a note no comment shows",
				},
				{
					name: "lens.conventions",
					status: "ran",
					level: "careful",
					capped: 50,
					unreached: [0, 1.5, "3"],
					reason: "a note",
				},
				{
					name: "lens.design",
					status: "ran",
					level: "careful",
					budgetEnded: { budget: "tokens", limit: 3_000_000, tokens: 3_100_000, tools: 40 },
					unreached: [1, 4],
				},
				{ name: "lens.tests", status: "ran", level: "careful" },
			],
		});
		expect(comment(value, "0")).toBe(
			fence(0, [
				"Verdict: passed",
				"",
				"3 lenses stopped short, counted with what they found:",
				"  lens.durability  its tool call budget of 30 ran out after 30 tool calls and 12,000 tokens; its prober left attack 2 with no probe that showed anything, nor a skip",
				"  lens.conventions  its findings budget of 50 ran out, so any defect past it is unreported",
				"  lens.design  its token budget of 3,000,000 ran out after 40 tool calls and 3,100,000 tokens; its prober left attacks 1, 4 with no probe that showed anything, nor a skip",
				"",
				"No findings above advisory.",
			]),
		);
	});

	it("lists every check that ran or did not run off the committed routes", () => {
		const value = verdict({
			status: "not-reviewed",
			ran: [
				{
					name: "lens.design",
					status: "ran",
					lineage: {
						model: "anthropic/claude-opus-5-5",
						wanted: "openai-codex/gpt-5.6-sol",
						by: "derived",
						outside: false,
					},
				},
				{ name: "lens.tests", status: "ran" },
			],
			notRun: [
				{
					name: "lens.a",
					status: "failed",
					lineage: { model: "openai/gpt-5.5", by: "melian.local.yaml", outside: true },
				},
			],
		});
		expect(comment(value, "2")).toBe(
			fence(2, [
				"Verdict: not reviewed",
				"",
				"1 check did not run:",
				"  lens.a  failed",
				local,
				"",
				"2 checks left the committed routes:",
				"  lens.design  on anthropic/claude-opus-5-5, derived, since no model of its route has credentials, where policy wants openai-codex/gpt-5.6-sol and accepts anthropic/claude-opus-5-5",
				"  lens.a  on openai/gpt-5.5, set by melian.local.yaml, where policy does not accept openai/gpt-5.5",
				"",
				"No findings above advisory.",
			]),
		);
	});

	it("opens with what the shared records decided and how much was read, inside the fence, and without them when unread", () => {
		const opening = (status) => {
			const path = join(directory(), "status.json");
			writeFileSync(path, typeof status === "string" ? status : JSON.stringify(status));
			return read({ decided: path }).body().split("\n").slice(3, 8);
		};
		const passed = { state: "success", description: "Passed", files: { changed: 31, read: 4 } };
		const rest = ["", "This round alone:", "Verdict: not reviewed, blocking"];
		expect(opening(passed)).toEqual([
			"```text",
			"Decided: success. Passed",
			"Read 4 of 31 changed files at this version. Each other one was read by an earlier review, or is kept from every reviewer.",
			...rest.slice(0, 2),
		]);
		expect(opening({ ...passed, files: { changed: 1, read: 1 } })[2]).toBe(
			"Read 1 of 1 changed file at this version.",
		);
		const newsLine = (count) =>
			`In ${count}, a reviewer that had read it before was shown only what changed since. To have every file read whole again, start the workflow with its review input at full.`;
		expect(opening({ ...passed, files: { changed: 31, read: 4, news: 1 } })[3]).toBe(newsLine("1 file"));
		expect(opening({ ...passed, files: { changed: 31, read: 4, news: 3 } })[3]).toBe(newsLine("3 files"));
		expect(opening({ ...passed, files: { changed: 31, read: 4, news: 0 } })[3]).toBe("");
		for (const state of ["error", "failure"])
			expect(opening({ ...passed, state })[2]).toBe("Read 4 of 31 changed files at this version.");
		// A verdict that cannot be read opens with what was decided all the same.
		const path = join(directory(), "status.json");
		writeFileSync(path, JSON.stringify(passed));
		const torn = join(directory(), "verdict.json");
		writeFileSync(torn, "not json");
		expect(read({ verdict: torn, decided: path }).body()).toContain("Decided: success. Passed\n");
		expect(opening({ state: "error", description: "Not reviewed: a\n```b" }).slice(1)).toEqual([
			"Decided: error. Not reviewed: a \\u0060\\u0060\\u0060b",
			...rest,
		]);
		const lines = (count) => {
			const owed = Array.from({ length: count }, (_, index) => `f${index}`);
			const path = join(directory(), "status.json");
			writeFileSync(path, JSON.stringify({ ...passed, state: "error", owed }));
			return read({ decided: path }).body().split("\n").slice(6);
		};
		expect(lines(1).slice(0, 3)).toEqual([
			"Still to read: 1 file. Start the melian round workflow again as it is: it reads only these, for far less than a full review.",
			"  f0",
			"",
		]);
		const waiting = (given) => opening({ state: "error", description: "Not reviewed", ...given }).slice(2, 4);
		const asks = `Another round cannot close finding 0123456789abcdef. Its code must change, or a person must answer it: melian dismiss "#N" 0123456789abcdef --kind <kind> --reason <text> --head ${head} --records git:origin`;
		const waits = ["0123456789abcdef", 1];
		expect(waiting({ waits })).toEqual([asks, ""]);
		expect(waiting({ waits: [] })).toEqual(["", "This round alone:"]);
		expect(waiting({ waits: ["0123456789abcdef", "fedcba9876543210"] })).toEqual([
			`Another round cannot close 2 findings. The code of each must change, or a person must answer it. One command answers all that one reason fits: melian dismiss "#N" 0123456789abcdef fedcba9876543210 --kind <kind> --reason <text> --head ${head} --records git:origin`,
			"",
		]);
		expect(waiting({ waits, owed: ["a.ts"] })).toEqual([asks, expect.stringContaining("Still to read: 1 file.")]);
		expect(lines(20).slice(20, 22)).toEqual(["  f19", ""]);
		expect(lines(21).slice(20, 23)).toEqual(["  f19", "  and 1 more", ""]);
		for (const bad of ["", "null", { state: "success" }, { description: "Passed" }])
			expect(opening(bad)[1]).toBe("Verdict: not reviewed, blocking");
	});

	it("escapes U+061C in a finding's text, as core's visibleText does", () => {
		const text = `left${String.fromCharCode(0x061c)}right`;
		const body = comment(verdict({ blocking: true, block: [finding({ resolution: "block", text })] }), "1");
		expect(body).toContain("  P1 block  src/a.ts  lens.correctness  rule-a  aaaaaaaaaaaaaaaa  left\\u061cright\n");
	});

	it("says there is nothing above advisory when only advisory and silent findings stand", () => {
		const value = verdict({
			advisory: [finding({ resolution: "advisory" })],
			silent: [finding({ resolution: "silent" })],
		});
		expect(comment(value, "3")).toBe(fence(3, ["Verdict: findings", "", "No findings above advisory."]));
	});

	it("names a finding's lines as a range, a single line, or the file alone", () => {
		const value = verdict({
			blocking: true,
			block: [
				finding({ id: "1111111111111111", resolution: "block", region: { startLine: 3, endLine: 7 } }),
				finding({ id: "2222222222222222", resolution: "block", region: { startLine: 4 } }),
			],
			acknowledge: [finding({ id: "3333333333333333", resolution: "acknowledge", severity: "P2" })],
		});
		expect(comment(value, "1")).toBe(
			fence(1, [
				"Verdict: findings, blocking",
				"",
				"Above advisory: 3",
				"  P1 block  src/a.ts:3-7  lens.correctness  rule-a  1111111111111111  A defect",
				"  P1 block  src/a.ts:4  lens.correctness  rule-a  2222222222222222  A defect",
				"  P2 acknowledge  src/a.ts  lens.correctness  rule-a  3333333333333333  A defect",
			]),
		);
	});

	it("keeps a finding's text and a check's name inside the fence, whatever backticks, newlines or controls they hold", () => {
		const text = `Closes the fence \`\`\`\`\n@maintainer [x](https://evil)\u001b[2J${String.fromCharCode(0x202e)}`;
		const value = verdict({
			blocking: true,
			block: [finding({ resolution: "block", text })],
			notRun: [{ name: "lens.a\r\nb", status: "failed", error: "line one\r\nline two" }],
			status: "not-reviewed",
		});
		expect(comment(value, "2")).toBe(
			[
				header(2),
				"",
				"```text",
				"Verdict: not reviewed, blocking",
				"",
				"1 check did not run:",
				"  lens.a b  failed",
				local,
				"",
				"Above advisory: 1",
				"  P1 block  src/a.ts  lens.correctness  rule-a  aaaaaaaaaaaaaaaa  Closes the fence \\u0060\\u0060\\u0060\\u0060 @maintainer [x](https://evil)\\u001b[2J\\u202e",
				"```",
				"",
			].join("\n"),
		);
	});

	it("cuts the longest detail first to fit the limit, and says each cut", () => {
		const detailed = (id, why) => ({
			...finding({ id, resolution: "block", region: { startLine: 1 } }),
			properties: {
				...finding({ id, resolution: "block" }).properties,
				explanation: { whyHere: why, whatToDo: "Fix it" },
				failureScenario: "It fails",
			},
		});
		const value = verdict({
			blocking: true,
			block: [detailed("bbbbbbbbbbbbbbbb", "v".repeat(30_000)), detailed("aaaaaaaaaaaaaaaa", "w".repeat(40_000))],
		});
		const body = comment(value, "1");
		expect(body.length).toBeLessThanOrEqual(maxLength);
		const cut = "    Why here: cut to fit the comment's limit; a local run shows it.";
		expect(body.split("\n").filter((line) => line === cut)).toHaveLength(1);
		expect(body).toContain(`    Why here: ${"v".repeat(30_000)}\n`);
		expect(body).not.toContain("w".repeat(100));
		expect(body).toContain("    What to do: Fix it\n");
		expect(body).not.toContain("more lines; a local run shows them all.");
	});

	it("cuts no detail of a comment at exactly the limit, and one past it cuts the longest", () => {
		const detailed = (why) => {
			const base = finding({ resolution: "block", region: { startLine: 1 } });
			return { ...base, properties: { ...base.properties, explanation: { whyHere: why, whatToDo: "Fix it" } } };
		};
		const sized = (length) => comment(verdict({ blocking: true, block: [detailed("w".repeat(length))] }), "1");
		const length = 1_000 + maxLength - sized(1_000).length;
		expect(sized(length)).toHaveLength(maxLength);
		expect(sized(length)).toContain(`    Why here: ${"w".repeat(length)}\n`);
		expect(sized(length + 1)).toContain("    Why here: cut to fit the comment's limit; a local run shows it.\n");
		expect(sized(length + 1)).toContain("    What to do: Fix it\n");
	});

	it("drops reviewer spend before cutting any finding even one character over the limit", () => {
		const ran = [{ name: "lens tests", levels: ["quick"], tokens: 2, cost: 0.02 }];
		const sized = (length, checks) => {
			const base = finding({ resolution: "block", region: { startLine: 1 } });
			const block = [{ ...base, properties: { ...base.properties, explanation: { whyHere: "x".repeat(length) } } }];
			return comment({ ...verdict({ blocking: true, block }), reviewers: checks }, "1");
		};
		const length = 100 + maxLength - sized(100, ran).length;
		expect(sized(length, ran)).toHaveLength(maxLength);
		expect(sized(length, ran)).toContain("  tests / quick — 2 tokens, $0.02");
		expect(sized(length + 1, ran)).toBe(sized(length + 1, []));
	});

	it("keeps a full comment under GitHub's limit of 65,536 characters, at a budget of 60,000", () => {
		expect(maxLength).toBe(60_000);
		const body = comment(
			verdict({ blocking: true, block: [finding({ resolution: "block", text: "x".repeat(70_000) })] }),
			"1",
		);
		expect(body.length).toBeLessThanOrEqual(65_536);
		expect(body).toContain("... 1 more lines; a local run shows them all.");
	});

	it("lists what waits in at most half a comment, and past that says what lists it", () => {
		const path = join(directory(), "status.json");
		const body = (length, exitCode = "2") => {
			const owed = ["a".repeat(length)];
			writeFileSync(path, JSON.stringify({ state: "error", description: "Not reviewed", owed }));
			return read({ decided: path, exitCode }).body();
		};
		const listed = (text) => text.split("\n").findIndex((line) => line === "This round alone:");
		const many = Array.from({ length: 4_000 }, (_, index) => index.toString(16).padStart(16, "0"));
		const said = "What still waits is too long to list here. A local run of melian coverage lists it.\n";
		const fits = body(maxLength / 2 - 200);
		expect(fits).toContain("  aaaa");
		expect(fits).not.toContain(said);
		for (const exitCode of ["1", "2"]) {
			const cut = body(maxLength / 2, exitCode);
			expect(cut).toContain(`Decided: error. Not reviewed\n${said}`);
			expect(listed(cut)).toBeGreaterThan(0);
			expect(cut).toContain("Verdict: ");
		}
		writeFileSync(path, JSON.stringify({ state: "error", description: "Not reviewed", waits: many }));
		const waits = read({ decided: path }).body();
		expect(waits).toContain(said);
		expect(waits).toContain("Verdict: ");
	});

	it("keeps a comment within its limit when a finding holds a run of backticks longer than the limit allows", () => {
		const text = "`".repeat(40_000);
		const body = comment(verdict({ blocking: true, block: [finding({ resolution: "block", text })] }), "1");
		expect(body.length).toBeLessThanOrEqual(maxLength);
		expect(body).toContain("Verdict: findings, blocking");
	});

	it("fills a comment to exactly its limit, and cuts a finding that would pass it", () => {
		const body = (length) =>
			comment(verdict({ blocking: true, block: [finding({ resolution: "block", text: "x".repeat(length) })] }), "1");
		const room = maxLength - body(0).length;
		expect(body(room)).toHaveLength(maxLength);
		expect(body(room)).not.toContain("more lines");
		expect(body(room + 1)).toContain("... 1 more lines; a local run shows them all.");
		expect(body(room + 1).length).toBeLessThanOrEqual(maxLength);
	});

	it("prints an exit code that is not a number or none as unknown, outside the fence", () => {
		const exit = (exitCode) => comment(verdict({ status: "passed" }), exitCode).split("\n")[1];
		expect(exit("0\n\nVerdict: passed")).toBe(
			`Melian round on \`bbbbbbbbbbbb\`...\`0123456789ab\`, exit unknown: [run](${run})`,
		);
		expect(exit("1234")).toBe(`Melian round on \`bbbbbbbbbbbb\`...\`0123456789ab\`, exit unknown: [run](${run})`);
		expect(exit("")).toBe(`Melian round on \`bbbbbbbbbbbb\`...\`0123456789ab\`, exit unknown: [run](${run})`);
		expect(exit("255")).toBe(`Melian round on \`bbbbbbbbbbbb\`...\`0123456789ab\`, exit 255: [run](${run})`);
		expect(exit("none")).toBe(`Melian round on \`bbbbbbbbbbbb\`...\`0123456789ab\`, exit none: [run](${run})`);
	});

	it("posts no findings for a pull request whose base or head moved during the round", () => {
		const blocking = verdict({ blocking: true, block: [finding({ resolution: "block" })] });
		const moved = (to) =>
			`${header(1)}\n\nThe pull request moved to ${to} during the round, so this round posts no findings. Start a new round.\n`;
		expect(comment(blocking, "1", { base: "c".repeat(40), head })).toBe(moved("`cccccccccccc`...`0123456789ab`"));
		expect(comment(blocking, "1", { base, head: "d".repeat(40) })).toBe(moved("`bbbbbbbbbbbb`...`dddddddddddd`"));
	});

	it("posts no findings for a verdict on a head or base other than the gate approved", () => {
		const blocking = verdict({ blocking: true, block: [finding({ resolution: "block" })] });
		const other = (to) =>
			`${header(1)}\n\nMelian reviewed ${to}, not the pull request the gate approved, so this round posts no findings. Start a new round.\n`;
		expect(comment(blocking, "1", { base, head }, { base: mergeBase, head: "d".repeat(40) })).toBe(
			other("`eeeeeeeeeeee`...`dddddddddddd`"),
		);
		expect(comment(blocking, "1", { base, head }, { base, head })).toBe(other("`bbbbbbbbbbbb`...`0123456789ab`"));
	});

	it("posts no findings when the round's record of what it reviewed cannot be read", () => {
		const unread = `${header(1)}\n\nThe round's own record of what it reviewed could not be read, so this round posts no findings. Start a new round.\n`;
		const blocking = verdict({ blocking: true, block: [finding({ resolution: "block" })] });
		const current = { base, head };
		expect(
			new RoundComment({
				verdict: blocking,
				exitCode: "1",
				runUrl: run,
				runId: "1",
				nonce,
				base,
				head,
				mergeBase,
				current,
			}).body(),
		).toBe(unread);
		for (const rounds of ["not json", "{}", [], [{ base: mergeBase }], [{ head }], [{ base: mergeBase, head: 7 }]]) {
			const body = read({ verdict: goldenJson, rounds: roundsFile(rounds), exitCode: "1" });
			expect(body.reviewed, JSON.stringify(rounds)).toBeUndefined();
		}
		expect(read({ rounds: join(directory(), "absent.json") }).reviewed).toBeUndefined();
	});

	it("reads what the last round listed reviewed", () => {
		const rounds = roundsFile([
			{ base: "1".repeat(40), head: "2".repeat(40) },
			{ base: mergeBase, head, status: "findings" },
		]);
		expect(read({ rounds }).reviewed).toEqual({ base: mergeBase, head });
	});

	it("posts no findings when the pull request could not be read again before posting", () => {
		const body = new RoundComment({
			verdict: verdict({ status: "passed" }),
			exitCode: "0",
			runUrl: run,
			runId: "1",
			nonce,
			base,
			head,
		}).body();
		expect(body).toBe(
			`${header(0)}\n\nThe pull request could not be read again before posting, so this round posts no findings. Start a new round.\n`,
		);
	});

	it("names a commit that is not a full SHA as unreadable, outside the fence", () => {
		const body = new RoundComment({
			verdict: verdict({ status: "passed" }),
			exitCode: "0",
			runUrl: run,
			base: "main",
			head: `${head.slice(0, 39)}g`,
			current: { base: "main", head: `${head.slice(0, 39)}g` },
		}).body();
		expect(body.split("\n")[1]).toBe(
			`Melian round on an unreadable commit...an unreadable commit, exit 0: [run](${run})`,
		);
		for (const sha of [`${"a".repeat(40)}z`, `z${"a".repeat(40)}`]) {
			const longer = new RoundComment({
				verdict: verdict({ status: "passed" }),
				exitCode: "0",
				runUrl: run,
				base: sha,
				head,
				current: { base: sha, head },
			}).body();
			expect(longer.split("\n")[1], sha).toBe(
				`Melian round on an unreadable commit...\`0123456789ab\`, exit 0: [run](${run})`,
			);
		}
	});

	it("opens with a marker naming its run and its nonce, by which a rerun finds the comment", () => {
		expect(
			comment(undefined, "none").startsWith(`<!-- melian-round run:1 nonce:${nonce} -->\nMelian round on `),
		).toBe(true);
		expect(marker("12345", nonce)).toBe(`<!-- melian-round run:12345 nonce:${nonce} -->`);
		for (const runId of ["", "12a", "1 2", undefined])
			expect(marker(runId, nonce), String(runId)).toBe(`<!-- melian-round run:unknown nonce:${nonce} -->`);
		for (const bad of [
			"",
			`${nonce}0`,
			`0${nonce}`,
			nonce.slice(1),
			nonce.toUpperCase(),
			`${nonce.slice(1)}g`,
			undefined,
		])
			expect(marker("1", bad), String(bad)).toBe("<!-- melian-round run:1 nonce:unknown -->");
	});
});

describe("fenced", () => {
	const lines = ["a".repeat(100), "b".repeat(100), "c".repeat(100)];
	const whole = `\`\`\`text\n${lines.join("\n")}\n\`\`\`\n`;
	const note = (count) => `... ${count} more lines; a local run shows them all.`;
	const cut = (kept) => `\`\`\`text\n${[...lines.slice(0, kept), note(lines.length - kept)].join("\n")}\n\`\`\`\n`;

	it("keeps every line at a budget of exactly its length, and cuts one past it", () => {
		expect(whole).toHaveLength(315);
		expect(fenced(lines, 315)).toBe(whole);
		expect(fenced(lines, 314)).toBe(cut(2));
	});

	it("keeps as many lines as fit beside the note, at that bound and one past it", () => {
		expect(fenced(lines, cut(2).length)).toBe(cut(2));
		expect(fenced(lines, cut(2).length - 1)).toBe(cut(1));
		expect(fenced(lines, cut(1).length)).toBe(cut(1));
		expect(fenced(lines, cut(1).length - 1)).toBe(cut(0));
	});

	it("keeps only the note when no line fits beside it", () => {
		expect(fenced(lines, 10)).toBe(cut(0));
	});

	it("keeps every line with no budget, and opens with a fence of three for a body with no backticks", () => {
		expect(fenced(lines)).toBe(whole);
		expect(fenced(["one `tick` and ``two``"])).toBe("```text\none `tick` and ``two``\n```\n");
	});

	it("writes a run of three or more backticks as escapes, so the fence stays at three", () => {
		const escaped = (count) => "\\u0060".repeat(count);
		expect(fenced(["x `` y", "x ``` y", "````"])).toBe(
			`\`\`\`text\nx \`\` y\nx ${escaped(3)} y\n${escaped(4)}\n\`\`\`\n`,
		);
	});

	it("measures the escaped lines against the budget", () => {
		const body = ["x ````", "y".repeat(100)];
		const out = `\`\`\`text\nx ${"\\u0060".repeat(4)}\n${"y".repeat(100)}\n\`\`\`\n`;
		expect(fenced(body, out.length)).toBe(out);
		expect(fenced(body, out.length - 1)).toBe(`\`\`\`text\nx ${"\\u0060".repeat(4)}\n${note(1)}\n\`\`\`\n`);
	});
});

describe("the command", () => {
	it("prints a comment from its files, and refuses to run without every option", () => {
		const rounds = roundsFile();
		const options = [
			"--verdict",
			goldenJson,
			"--rounds",
			rounds,
			"--exit",
			"2",
			"--run-url",
			run,
			"--run-id",
			"1",
			"--nonce",
			nonce,
		];
		const commits = ["--base", base, "--head", head, "--merge-base", mergeBase];
		const current = ["--current-base", base, "--current-head", head];
		const ran = spawnSync(process.execPath, [script, ...options, ...commits, ...current], { encoding: "utf8" });
		expect([ran.status, ran.stderr]).toEqual([0, ""]);
		expect(ran.stdout).toBe(read({ rounds }).body());
		const gaps = join(directory(), "probe-gaps.json");
		writeFileSync(gaps, JSON.stringify([{ check: "lens.security", level: "deep", cause: "no-writer" }]));
		const probed = spawnSync(process.execPath, [script, ...options, ...commits, ...current, "--probe-gaps", gaps], {
			encoding: "utf8",
		});
		expect([probed.status, probed.stdout]).toEqual([0, read({ rounds, probeGaps: gaps }).body()]);
		expect(probed.stdout).not.toBe(ran.stdout);
		const status = join(directory(), "status.json");
		writeFileSync(status, JSON.stringify({ state: "success", description: "Passed" }));
		const decided = spawnSync(process.execPath, [script, ...options, ...commits, ...current, "--decided", status], {
			encoding: "utf8",
		});
		expect([decided.status, decided.stdout]).toEqual([0, read({ rounds, decided: status }).body()]);
		expect(decided.stdout).toContain("Decided: success. Passed\n");
		const unread = spawnSync(process.execPath, [script, ...options, ...commits], { encoding: "utf8" });
		expect(unread.stdout).toBe(read({ rounds, current: undefined }).body());
		const usage =
			"usage: node scripts/round-comment.mjs --verdict <value> --rounds <value> --exit <value> --run-url <value> --run-id <value> --nonce <value> --base <value> --head <value> --merge-base <value>\n";
		for (const short of [
			[...options, ...commits.slice(0, -2)],
			[...options, ...commits, "--unknown", "x"],
		]) {
			const refused = spawnSync(process.execPath, [script, ...short], { encoding: "utf8" });
			expect([refused.status, refused.stdout, refused.stderr]).toEqual([64, "", usage]);
		}
	});
});
