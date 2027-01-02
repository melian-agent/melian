// What the melian-round workflow does beside running melian: find whose code the head is, take the Codex access token
// from a Codex login, and turn a round's output into a pull request comment it posts once. round-writer.mjs,
// round-codex-token.mjs, round-comment.mjs, round-own-comment.mjs and round-record.mjs are its commands.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import {
	describeLineage,
	describeStoppedShort,
	fallbackCauses,
	modelLines,
	visibleText,
} from "../packages/core/src/render.ts";

// The access token of a Codex login, `~/.codex/auth.json` base64-encoded as this repository's `CODEX_AUTH_B64` holds
// it. Only the access token leaves: a refresh would rotate the refresh token and break the login's other copies. Each
// error names what is missing and never quotes the login, as a `JSON.parse` error would.
export function codexAccessToken(encoded) {
	if (encoded === undefined || encoded === "") throw new Error("CODEX_AUTH_B64 is unset");
	let token;
	try {
		token = JSON.parse(Buffer.from(encoded, "base64").toString("utf8")).tokens.access_token;
	} catch {
		throw new Error("CODEX_AUTH_B64 is not a Codex login");
	}
	if (typeof token !== "string" || token === "")
		throw new Error("the Codex login in CODEX_AUTH_B64 has no access token");
	return token;
}

// Whose code the head is: the first push, newest first, that left exactly this SHA on exactly this branch names the
// pusher. With none the gate fails closed, by the maintainer's ruling, where Melian's provider would trust the pull
// request's author. `events` are JSON lines of `{ actor, head, ref }`, one per push, force push or branch creation in
// the repository's activity. An entry that names no actor, or a line that is not one, is refused rather than passed over.
export function headWriter(events, { sha, branch }) {
	for (const line of events.split("\n").filter((each) => each.trim() !== "")) {
		let event;
		try {
			event = JSON.parse(line);
		} catch {
			throw new Error("a push event could not be read");
		}
		if (event.head !== sha || event.ref !== `refs/heads/${branch}`) continue;
		if (typeof event.actor !== "string" || event.actor === "")
			throw new Error("the head's push event names no pushing identity");
		return event.actor;
	}
	throw new Error("no push, force push or branch creation in the repository's activity left this head on this branch");
}

// Each run's comment opens with a marker naming the run and a nonce its round job drew and uploaded, so a rerun of the
// report job finds and updates that comment, and a builder can find the run's record of its body. The nonce guards against
// nothing that can read the run's artefact: a workflow that does can post a matching marker first, and the report then
// overwrites that comment with the round's own body.
export function marker(runId, nonce) {
	const id = /^\d+$/.test(runId) ? runId : "unknown";
	return `<!-- melian-round run:${id} nonce:${/^[0-9a-f]{32}$/.test(nonce) ? nonce : "unknown"} -->`;
}

// The commit status that records what a round's comment says, so a builder can tell the comment from an edit of it.
// Only the round holds melian-status-bot's token, and GitHub lets no one edit or delete a status, so the status is the
// run's own record. `posted` is GitHub's answer to the post or edit, never the file sent, so the hash is of the body as
// GitHub stored it. GitHub caps a status description at 140 characters; a longer one is refused here, never cut.
export const recordContext = "melian/round-comment";

export function commentRecord(posted, { runId, pull }) {
	if (!/^[1-9]\d*$/.test(runId)) throw new Error("the run has no ID to record the comment under");
	if (!/^[1-9]\d*$/.test(pull)) throw new Error("the round has no pull request to record the comment under");
	let comment;
	try {
		comment = JSON.parse(posted);
	} catch {
		throw new Error("GitHub's answer to the comment could not be read");
	}
	if (typeof comment?.body !== "string" || typeof comment.html_url !== "string")
		throw new Error("GitHub's answer to the comment holds no body or address");
	if (!comment.issue_url?.endsWith(`/issues/${pull}`))
		throw new Error(`GitHub's answer puts the comment on another pull request than ${pull}`);
	const digest = createHash("sha256").update(comment.body, "utf8").digest("hex");
	const description = `run ${runId} pull ${pull} body sha256 ${digest}`;
	if (description.length > 140) throw new Error("the record would not fit a status description");
	return { state: "success", context: recordContext, description, target_url: comment.html_url };
}

// The ID of the comment this run already posted, or undefined when it posted none. `comments` are JSON lines of
// `{ id, login, body }`, one per comment on the pull request, oldest first. Only a comment `author` wrote under this
// run's whole marker counts; a line that is not a comment is refused rather than passed over.
export function ownComment(comments, { runId, nonce, author }) {
	if (!/^\d+$/.test(runId)) throw new Error("the run has no ID to find its comment by");
	if (!/^[0-9a-f]{32}$/.test(nonce)) throw new Error("the run has no nonce to find its comment by");
	const opening = `${marker(runId, nonce)}\n`;
	for (const line of comments.split("\n").filter((each) => each.trim() !== "")) {
		let comment;
		try {
			comment = JSON.parse(line);
		} catch {
			throw new Error("a comment could not be read");
		}
		if (comment.login === author && typeof comment.body === "string" && comment.body.startsWith(opening))
			return comment.id;
	}
	return undefined;
}
// GitHub refuses a comment over 65,536 characters.
export const maxLength = 60_000;
const aboveAdvisory = ["block", "acknowledge"];

const statuses = { passed: "passed", findings: "findings", "not-reviewed": "not reviewed" };

// What `melian review` exits with for a verdict, as the CLI's reviewExitCodes and ReviewOutcome decide it.
function exitFor({ status, blocking }) {
	if (status === "not-reviewed") return "2";
	if (blocking) return "1";
	return status === "passed" ? "0" : "3";
}

function oneLine(text) {
	return visibleText(String(text).replace(/\r?\n/g, " "));
}

// Why `value` is not a verdict this comment can render, or undefined when it is one.
function verdictProblem(value) {
	if (typeof value !== "object" || value === null) return "melian wrote no verdict";
	if (!Object.hasOwn(statuses, value.status)) return "the verdict names no known status";
	if (typeof value.blocking !== "boolean") return "the verdict does not say whether it blocks";
	const { findings } = value;
	if (typeof findings !== "object" || findings === null) return "the verdict holds no findings";
	if (!aboveAdvisory.every((resolution) => Array.isArray(findings[resolution])))
		return "the verdict holds no block or acknowledge findings";
	if (!Array.isArray(value.notRun)) return "the verdict does not list the checks that did not run";
	return undefined;
}

function checkLine({ name, status }) {
	return oneLine(`  ${name}  ${status}`);
}

const unprobed = "since it probes and could not probe here; the round's log names why";

// The checks the round's probe gaps name, from the file the round job wrote. The comment marks only a check the verdict
// also lists, so nothing else in the file reaches the comment.
function probeGapChecks(text) {
	try {
		return new Set(JSON.parse(text).map((gap) => field(gap, "check")));
	} catch {
		return new Set();
	}
}

const localRun = "A local run of melian review shows why each check did not run.";

function lineageLine({ name, lineage }) {
	return oneLine(`  ${name}  ${describeLineage(lineage)}`);
}

// What a lens that counted did not reach, from its budget's numbers alone: a budget with a field that is not a finite,
// non-negative number, or that names no budget Melian has, says nothing.
function stoppedShort(check) {
	const ended = field(check, "budgetEnded");
	const [limit, tokens, tools] = ["limit", "tokens", "tools"].map((key) => amount(field(ended, key)));
	const budget = field(ended, "budget");
	const budgetEnded =
		(budget === "tokens" || budget === "tools") && [limit, tokens, tools].every((value) => value !== undefined)
			? { budget, limit, tokens, tools }
			: undefined;
	const capped = amount(field(check, "capped"));
	const unreached = field(check, "unreached");
	const attacks =
		Array.isArray(unreached) &&
		unreached.length > 0 &&
		unreached.every((each) => Number.isSafeInteger(each) && each > 0)
			? unreached
			: undefined;
	return {
		...(budgetEnded === undefined ? {} : { budgetEnded }),
		...(capped === undefined ? {} : { capped }),
		...(attacks === undefined ? {} : { unreached: attacks }),
	};
}

function commit(sha) {
	return /^[0-9a-f]{40}$/.test(sha) ? `\`${sha.slice(0, 12)}\`` : "an unreadable commit";
}

function plural(count, noun) {
	return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function findingLine(finding) {
	const { id, severity, resolution, path, source } = finding.properties;
	const region = finding.locations[0]?.physicalLocation.region ?? {};
	const start = region.startLine;
	const end = region.endLine ?? start;
	const where = start === undefined ? path : `${path}:${start}${end === start ? "" : `-${end}`}`;
	return oneLine(
		`${severity} ${resolution}  ${where}  ${source.check}  ${finding.ruleId}  ${id}  ${finding.message.text}`,
	);
}

// What a builder needs to fix a finding, as the lines under its headline, labelled as the terminal labels them.
function details({ properties: { explanation, failureScenario } }) {
	return [
		["Why here", explanation?.whyHere],
		["Failure scenario", failureScenario],
		["What to do", explanation?.whatToDo],
	].filter(([, text]) => typeof text === "string");
}

// The most owed files a comment names.
const maxOwed = 20;

// What melian/review now says and what it rests on, from the JSON `melian status review` printed: the lines a comment opens
// with, none when it cannot be read. A reason can name a path in the head, so they sit inside the fence.
function decidedLines(text, head) {
	let status;
	try {
		status = JSON.parse(text);
	} catch {
		return [];
	}
	if (typeof field(status, "state") !== "string" || typeof status.description !== "string") return [];
	const [changed, read, news] = ["changed", "read", "news"].map((key) => amount(field(status.files, key)));
	const files =
		changed === undefined || read === undefined
			? []
			: [
					`Read ${read} of ${plural(changed, "changed file")} at this version.${read < changed && status.state === "success" ? " Each other one was read by an earlier review, or is kept from every reviewer." : ""}`,
					...(news === undefined || news === 0
						? []
						: [
								`In ${plural(news, "file")}, a reviewer that had read it before was shown only what changed since. To have every file read whole again, start the workflow with its review input at full.`,
							]),
				];
	const [owed, waits] = [status.owed, status.waits].map((given) =>
		Array.isArray(given) ? given.filter((each) => typeof each === "string") : [],
	);
	const ids = waits.join(" ");
	const person =
		waits.length === 0
			? []
			: [
					oneLine(
						waits.length === 1
							? `Another round cannot close finding ${ids}. Its code must change, or a person must answer it: melian dismiss "#N" ${ids} --kind <kind> --reason <text> --head ${head} --records git:origin`
							: `Another round cannot close ${waits.length} findings. The code of each must change, or a person must answer it. One command answers all that one reason fits: melian dismiss "#N" ${ids} --kind <kind> --reason <text> --head ${head} --records git:origin`,
					),
				];
	const left =
		owed.length === 0
			? []
			: [
					`Still to read: ${plural(owed.length, "file")}. Start the melian round workflow again as it is: it reads only these, for far less than a full review.`,
					...owed.slice(0, maxOwed).map((each) => oneLine(`  ${each}`)),
					...(owed.length > maxOwed ? [`  and ${owed.length - maxOwed} more`] : []),
				];
	// Half a comment at most, so what this round found always follows.
	const waiting = [...person, ...left];
	const fits = fenced(waiting).length <= maxLength / 2;
	return [
		oneLine(`Decided: ${status.state}. ${status.description}`),
		...files,
		...(fits ? waiting : ["What still waits is too long to list here. A local run of melian coverage lists it."]),
		"",
		"This round alone:",
	];
}

// The base and head of the last round `melian findings --rounds --json` lists, or undefined when there is none to read.
function lastRound(text) {
	let rounds;
	try {
		rounds = JSON.parse(text);
	} catch {
		return undefined;
	}
	const round = Array.isArray(rounds) ? rounds.at(-1) : undefined;
	return typeof round?.base === "string" && typeof round.head === "string"
		? { base: round.base, head: round.head }
		: undefined;
}

function readOr(path, fallback) {
	try {
		return readFileSync(path, "utf8");
	} catch {
		return fallback;
	}
}

// Pi's thinking levels, as core's thinkingLevelSchema names them.
const thinkingLevels = new Set(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);

// A check's route, by the fields core's CheckLineage names, so a field a later build adds stays in the job until this
// copies it. The level a model answered at leaves only as one of Pi's levels.
function routeOf({ model, wanted, by, outside, moved, thinking, answeredAt }) {
	return {
		model,
		wanted,
		by,
		outside,
		moved: moved && { by: moved.by, from: moved.from, to: moved.to },
		thinking: thinking && { level: thinking.level, wanted: thinking.wanted, by: thinking.by },
		answeredAt: thinkingLevels.has(answeredAt) ? answeredAt : undefined,
	};
}

// The gate imports this module before npm ci. The public verdict tests check these sentences against core.
const blindCallers = "callers were unavailable for every changed site, so no lens saw who calls the changed code";
const reach = new Set([
	blindCallers,
	"triage chose quick for every lens, so the whole review looked lightly, at a change that can steer triage",
	"triage gave no decision, so every lens was left at its default level",
]);

function publicCaveats(notes) {
	const caveats = new Set();
	if (Array.isArray(notes)) {
		for (const note of notes) {
			if (reach.has(note)) caveats.add(note);
			else if (typeof note === "string" && note.startsWith(`${blindCallers}: `)) caveats.add(blindCallers);
		}
	}
	return caveats.size ? { caveats: [...caveats] } : {};
}

// A run row has no folder, and an escalated lens's check names only its last level.
// Group the rows themselves, once, including the ones whose check failed.
function reviewerSpend(verdict) {
	const stages = verdict.telemetry?.run?.stages ?? verdict.reviewers;
	if (!Array.isArray(stages)) return {};
	const names = new Map();
	for (const name of readdirSync(new URL("../.melian/lenses/", import.meta.url))) {
		for (const suffix of ["", " planner", " prober"]) names.set(`lens ${name}${suffix}`, `lens ${name}`);
	}
	const groups = new Map();
	const other = [];
	for (const stage of stages) {
		if (!stage) continue;
		const name = names.get(stage.name);
		const spent = Object.hasOwn(stage, "tokens") || Object.hasOwn(stage, "cost") || stage.usageIncomplete;
		if (!name) {
			if (stage.name === "Other work" || spent) other.push(stage);
			continue;
		}
		if (!spent && (stage.outcome === "reused" || stage.outcome === "skipped")) continue;
		if (!groups.has(name)) groups.set(name, []);
		groups.get(name).push(stage);
	}
	if (other.length) groups.set("Other work", other);
	if (!groups.size) return {};
	const reviewers = [];
	for (const [name, rows] of groups) {
		const seen = new Set(rows.flatMap((row) => row.levels ?? [row.level]));
		const levels = ["quick", "careful", "deep"].filter((level) => seen.has(level));
		const reviewer = { name, levels };
		if (rows.every((row) => !row.usageIncomplete)) {
			const tokens = rows.reduce(
				(sum, row) => sum + (Number.isSafeInteger(row.tokens) ? amount(row.tokens) : Number.NaN),
				0,
			);
			const cost = amount(rows.reduce((sum, row) => sum + amount(row.cost), 0));
			if (Number.isSafeInteger(tokens)) reviewer.tokens = tokens;
			if (cost !== undefined) reviewer.cost = cost;
		}
		reviewers.push(reviewer);
	}
	return { reviewers };
}

function reviewerLine({ name, levels, tokens, cost }) {
	const label = name === "Other work" ? name : `${name.slice(5)} / ${levels.join(", ") || "level not known"}`;
	const count = tokens === undefined ? "tokens not known" : plural(tokens, "token");
	const price = cost === undefined ? "cost not known" : `$${cost.toFixed(2)}`;
	return `  ${label} — ${count}, ${price}`;
}

// The report job has no YAML parser. Keep the model names in the base's melian.yaml explicit here,
// with a test against that file, so a provider's responseModel cannot become a label.
const roundModels = new Set([
	"openai-codex/gpt-5.6-terra",
	"openai-codex/gpt-6.1-sol",
	"anthropic/claude-sonnet-5-5",
	"anthropic/claude-opus-5-5",
	"openai/gpt-5.5",
]);

function publicChoices(verdict) {
	const stages = verdict.telemetry?.stages;
	const raw = Array.isArray(stages) ? stages.map((stage) => stage?.fallback) : verdict.fallbacks;
	const checks = new Set(readdirSync(new URL("../.melian/lenses/", import.meta.url)).map((name) => `lens.${name}`));
	const fallbacks = [];
	for (const item of Array.isArray(raw) ? raw : []) {
		if (!item) continue;
		const { check, role, wanted, finished, cause } = item;
		if (
			checks.has(check)
				? !["lens", "planner", "prober"].includes(role)
				: !["triage", "verifier"].includes(check) || check !== role
		)
			continue;
		if (!fallbackCauses.includes(cause)) continue;
		if (!roundModels.has(wanted) || !roundModels.has(finished)) continue;
		fallbacks.push({ check, role, wanted, finished, cause });
	}
	return fallbacks.length ? { fallbacks } : {};
}

// What of a verdict may leave the job: the fields the comment renders, and nothing a static tool printed. A head's
// tool configuration can reach outside the checkout, as a biome.json that extends /proc/<pid>/environ does, and the
// tool's error then quotes that file. So a check keeps its name, status and route, a lens its budget's end, cap and
// unreached attacks, which Melian counted, and a static finding its rule and place but not its text. Null for anything that is not a verdict, which the comment reads as no verdict.
// A round's duration, tokens and cost leave as numbers alone: Melian computed them, and no tool or model wrote them.
// They leave even from a review that failed, which spent them all the same, alone in a copy the comment reads as no
// verdict.
export function publicVerdict(text) {
	let spend;
	try {
		const verdict = JSON.parse(text);
		// The one reason that leaves for a round that never began: a commit's hash, which no tool or model wrote.
		const merge = verdict.error?.merge ?? verdict.merge;
		if (typeof merge === "string" && /^[0-9a-f]{40}$/.test(merge)) return { merge };
		spend = spendOf(verdict);
		const check = ({ name, status, lineage, ...rest }) => ({
			name,
			status,
			lineage: lineage && routeOf(lineage),
			...stoppedShort(rest),
			...publicCaveats(rest.caveats),
		});
		const finding = ({ ruleId, message, locations, properties }) => {
			const { id, severity, resolution, path, source, explanation, failureScenario } = properties;
			const region = locations[0]?.physicalLocation.region;
			const lens = !source.check.startsWith("static.");
			return {
				ruleId,
				message: { text: lens ? message.text : staticText },
				locations:
					region === undefined
						? []
						: [{ physicalLocation: { region: { startLine: region.startLine, endLine: region.endLine } } }],
				properties: {
					id,
					severity,
					resolution,
					path,
					source: { check: source.check },
					// A lens wrote these about files it read from git; it never sees a static tool's text, so they may leave.
					...(lens
						? {
								explanation: explanation && { whyHere: explanation.whyHere, whatToDo: explanation.whatToDo },
								failureScenario,
							}
						: {}),
				},
			};
		};
		const { findings } = verdict;
		return {
			status: Object.hasOwn(statuses, verdict.status) ? verdict.status : undefined,
			blocking: typeof verdict.blocking === "boolean" ? verdict.blocking : undefined,
			findings: Object.fromEntries(
				aboveAdvisory.map((resolution) => [
					resolution,
					Array.isArray(findings[resolution]) ? findings[resolution].map(finding) : undefined,
				]),
			),
			notRun: Array.isArray(verdict.notRun) ? verdict.notRun.map(check) : undefined,
			...(Array.isArray(verdict.ran) ? { ran: verdict.ran.map(check) } : {}),
			...reviewerSpend(verdict),
			...publicChoices(verdict),
			...(spend === undefined ? {} : { spend }),
		};
	} catch {
		return spend === undefined ? null : { spend };
	}
}

// A finite, non-negative number, or undefined: anything else is refused. Number.isFinite coerces nothing, so a string
// of digits is refused too.
const amount = (value) => (Number.isFinite(value) && value >= 0 ? value : undefined);
const field = (object, key) => (typeof object === "object" && object !== null ? object[key] : undefined);

// One figure summed across the ledger's run rows. A row that holds it must hold a valid number or the figure is
// refused, and with no row holding it there is none.
function sumOf(rows, key) {
	const held = rows.filter((row) => Object.hasOwn(row, key)).map((row) => amount(row[key]));
	if (held.length === 0 || held.includes(undefined)) return undefined;
	return amount(held.reduce((sum, value) => sum + value, 0));
}

// A round's duration in whole seconds, its tokens and its cost in dollars: from what `melian review --json` writes
// beside the verdict, or from a public verdict's own `spend` on a second pass. Tokens and cost come from the ledger's
// run, `telemetry.run`, whose rows count nothing for a stage the review reused, never from the revision's whole total.
// A number that is not finite and non-negative is left out, and with none left the spend is left out whole. Tokens
// and cost are left out too when a row says its usage was recorded in part, since the sum would read as exact.
function spendOf(verdict) {
	let seconds;
	let tokens;
	let cost;
	if (field(verdict, "telemetry") !== undefined) {
		const prepare = field(verdict.telemetry, "prepare");
		const startedAt = amount(field(prepare, "startedAt"));
		const endedAt = amount(field(prepare, "endedAt"));
		// A missing end or start makes NaN, which amount refuses as it refuses a clock that ran backwards. A failed review
		// reports no duration: the CLI then keeps an earlier decided review's preparation, which is not this round's time.
		seconds = field(verdict, "error") === undefined ? amount(Math.round((endedAt - startedAt) / 1000)) : undefined;
		const rows = field(field(verdict.telemetry, "run"), "stages");
		const measured =
			Array.isArray(rows) &&
			rows.every((row) => typeof row === "object" && row !== null && row.usageIncomplete !== true);
		// The ledger writes a row's tokens and cost together, for a model stage this run ran. With neither on any row,
		// every stage was reused or ran no model, so the run spent nothing. A run with no row at all is the CLI's
		// fallback when it cannot read the telemetry, so it proves nothing.
		const spentNothing =
			measured && rows.length > 0 && !rows.some((row) => Object.hasOwn(row, "tokens") || Object.hasOwn(row, "cost"));
		tokens = spentNothing ? 0 : measured ? sumOf(rows, "tokens") : undefined;
		cost = spentNothing ? 0 : measured ? sumOf(rows, "cost") : undefined;
	} else {
		const spent = field(verdict, "spend");
		seconds = amount(field(spent, "seconds"));
		tokens = amount(field(spent, "tokens"));
		cost = amount(field(spent, "cost"));
	}
	const spend = {
		...(seconds === undefined ? {} : { seconds }),
		...(tokens === undefined ? {} : { tokens }),
		...(cost === undefined ? {} : { cost }),
	};
	return Object.keys(spend).length === 0 ? undefined : spend;
}

// The comment's line for a round's spend, which the pull request timeline reads back.
export function spendLine({ seconds, tokens, cost }) {
	const parts = [
		...(seconds === undefined ? [] : [`${seconds} s`]),
		...(tokens === undefined ? [] : [`${tokens} tokens`]),
		...(cost === undefined ? [] : [`$${cost.toFixed(2)}`]),
	];
	return `Spend: ${parts.join(", ")}`;
}

const staticText = "A static check's finding; a local run shows its text.";

// The comment for one round, from the verdict JSON `melian review --json` wrote and nothing it printed. `base` and
// `head` are what the gate approved, and `mergeBase` their merge base, which a round of them reviews from. `reviewed`
// is the base and head the round itself records, and `current` the pull request's, read again just before posting;
// either is undefined when its read failed. Finding text comes from models that read the head, so everything after
// the link sits inside one code fence that no backtick run in it can close.
export class RoundComment {
	constructor({
		verdict,
		exitCode,
		runUrl,
		runId,
		nonce,
		base,
		head,
		mergeBase,
		reviewed,
		current,
		unprobed,
		decided,
	}) {
		this.verdict = verdict;
		this.decided = decided;
		this.unprobed = unprobed ?? new Set();
		this.runId = runId;
		this.nonce = nonce;
		this.exitCode = exitCode;
		this.runUrl = runUrl;
		this.base = base;
		this.head = head;
		this.mergeBase = mergeBase;
		this.reviewed = reviewed;
		this.current = current;
	}

	static read({
		verdict,
		rounds,
		exitCode,
		runUrl,
		runId,
		nonce,
		base,
		head,
		mergeBase,
		current,
		probeGaps,
		decided,
	}) {
		let parsed;
		try {
			parsed = publicVerdict(readFileSync(verdict, "utf8"));
		} catch {
			parsed = undefined;
		}
		const reviewed = lastRound(readOr(rounds, ""));
		return new RoundComment({
			verdict: parsed,
			exitCode,
			runUrl,
			runId,
			nonce,
			base,
			head,
			mergeBase,
			reviewed,
			current,
			unprobed: probeGapChecks(readOr(probeGaps, "")),
			decided: decidedLines(readOr(decided, ""), head),
		});
	}

	// Whether Melian stopped for the change to merge its base first. It names the base the gate approved, so another
	// commit is no answer to this round.
	mergeFirst() {
		return this.verdict?.merge !== undefined && this.verdict.merge === this.base;
	}

	body() {
		// The exit code and commits sit outside the fence.
		const exit = /^(\d{1,3}|none)$/.test(this.exitCode) ? this.exitCode : "unknown";
		const header = `${marker(this.runId, this.nonce)}\nMelian round on ${commit(this.base)}...${commit(this.head)}, exit ${exit}: [run](${this.runUrl})`;
		// A round spent its time and tokens whether or not it may post its findings, so every outcome shows the spend.
		const spent = this.verdict?.spend === undefined ? [] : [spendLine(this.verdict.spend)];
		const unposted = (why) => `${header}\n\n${why}\n${spent.length === 0 ? "" : `\n${fenced(spent)}`}`;
		if (this.current === undefined)
			return unposted(
				"The pull request could not be read again before posting, so this round posts no findings. Start a new round.",
			);
		if (this.current.base !== this.base || this.current.head !== this.head) {
			const moved = `${commit(this.current.base)}...${commit(this.current.head)}`;
			return unposted(
				`The pull request moved to ${moved} during the round, so this round posts no findings. Start a new round.`,
			);
		}
		if (this.mergeFirst())
			return unposted(
				`The review stopped before it asked any model. This change starts from a commit that holds files it is judged by as the base branch never did. Merge the base branch into it, then start a new round: \`git fetch\`, then \`git merge ${this.base}\`. A local run of melian review names the files.`,
			);
		if (this.reviewed === undefined)
			return unposted(
				"The round's own record of what it reviewed could not be read, so this round posts no findings. Start a new round.",
			);
		if (this.reviewed.head !== this.head || this.reviewed.base !== this.mergeBase) {
			const other = `${commit(this.reviewed.base)}...${commit(this.reviewed.head)}`;
			return unposted(
				`Melian reviewed ${other}, not the pull request the gate approved, so this round posts no findings. Start a new round.`,
			);
		}
		const verdict = this.verdict;
		const decided = this.decided ?? [];
		const problem =
			verdictProblem(verdict) ??
			(exitFor(verdict) === this.exitCode
				? undefined
				: `melian exited ${exit}, which does not match a verdict that reads ${statuses[verdict.status]}${verdict.blocking ? ", blocking" : ""}`);
		if (problem !== undefined) {
			return `${header}\n\n${fenced([...decided, "Verdict: not reviewed", ...spent, "", `${problem}; a local run of melian review says why.`])}`;
		}
		const checks = [...(verdict.ran ?? []), ...verdict.notRun];
		const caveats = new Set(checks.flatMap((check) => check.caveats ?? []));
		const quoted = [
			...decided,
			`Verdict: ${statuses[verdict.status]}${verdict.blocking ? ", blocking" : ""}`,
			...modelLines(verdict.fallbacks ?? []),
			...[...caveats].map((note) => `Reach: ${note}.`),
			...spent,
		];
		const afterSpend = quoted.length;
		const provisional = verdict.notRun.filter((check) => check.status === "provisional");
		const notRun = verdict.notRun.filter((check) => check.status !== "provisional");
		if (provisional.length > 0) quoted.push("", "Provisional:", ...provisional.map(checkLine), localRun);
		if (notRun.length > 0)
			quoted.push(
				"",
				`${plural(notRun.length, "check")} did not run:`,
				...notRun.map((check) =>
					check.status === "failed" && this.unprobed.has(check.name)
						? oneLine(`  ${check.name}  failed, ${unprobed}`)
						: checkLine(check),
				),
				localRun,
			);
		const short = (verdict.ran ?? []).flatMap((check) => {
			const said = describeStoppedShort(stoppedShort(check));
			return said.length === 0 ? [] : [oneLine(`  ${check.name}  ${said.join("; ")}`)];
		});
		if (short.length > 0)
			quoted.push(
				"",
				`${short.length} ${short.length === 1 ? "lens" : "lenses"} stopped short, counted with what ${short.length === 1 ? "it" : "they"} found:`,
				...short,
			);
		const lineage = checks.filter((check) => check.lineage !== undefined);
		if (lineage.length > 0)
			quoted.push("", `${plural(lineage.length, "check")} left the committed routes:`, ...lineage.map(lineageLine));
		const findings = aboveAdvisory.flatMap((resolution) => verdict.findings[resolution]);
		quoted.push("", findings.length === 0 ? "No findings above advisory." : `Above advisory: ${findings.length}`);
		const cuttable = [];
		for (const finding of findings) {
			quoted.push(`  ${findingLine(finding)}`);
			for (const [label, text] of details(finding)) {
				cuttable.push({ at: quoted.length, label });
				quoted.push(oneLine(`    ${label}: ${text}`));
			}
		}
		// Past the limit, the longest detail goes first, and its line says so; fenced cuts whole lines only after that.
		const budget = maxLength - header.length - 2;
		for (const { at, label } of cuttable.sort((a, b) => quoted[b.at].length - quoted[a.at].length)) {
			if (fenced(quoted).length <= budget) break;
			quoted[at] = `    ${label}: cut to fit the comment's limit; a local run shows it.`;
		}
		const reviewers = (verdict.reviewers ?? []).map(reviewerLine);
		if (reviewers.length) {
			const detailed = quoted.toSpliced(afterSpend, 0, "", "Reviewers", ...reviewers);
			if (fenced(detailed).length <= budget) return `${header}\n\n${fenced(detailed)}`;
		}
		return `${header}\n\n${fenced(quoted, budget)}`;
	}
}

// `lines` in a three-backtick `text` code fence, at most `budget` characters long. A run of three or more backticks
// inside is written as `\u0060`s, as core's agent prompt writes backticks, so no line can close the fence and the fence
// never grows with the text. Past the budget it keeps the lines that fit and ends with one naming how many it cut.
export function fenced(text, budget = Number.POSITIVE_INFINITY) {
	const lines = text.map((line) => line.replace(/`{3,}/g, (run) => "\\u0060".repeat(run.length)));
	const render = (body) => `\`\`\`text\n${body.join("\n")}\n\`\`\`\n`;
	// Two fences, "text" and three newlines frame the body; each line costs its length and one newline less in all.
	const frame = 13;
	const sizes = [0];
	for (const line of lines) sizes.push(sizes.at(-1) + line.length + 1);
	if (frame + sizes[lines.length] - 1 <= budget) return render(lines);
	const note = (kept) => `... ${lines.length - kept} more lines; a local run shows them all.`;
	let kept = lines.length - 1;
	while (kept > 0 && frame + sizes[kept] + note(kept).length > budget) kept--;
	return render([...lines.slice(0, kept), note(kept)]);
}
