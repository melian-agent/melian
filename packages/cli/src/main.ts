import { realpathSync, statSync } from "node:fs";
import { join, parse, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import {
	ComparisonAdjudication,
	ComparisonError,
	type DismissalKind,
	dismissalKinds,
	dismissalReason,
	type ExportedMissReason,
	exportedMissReasons,
	FindingError,
	isCommitId,
	type StoredComparisonAdjudication,
	visibleText,
} from "@melian-agent/core";
import { type LinuxRoute, MergeBaseFirstError, probeLimits } from "@melian-agent/pipeline";
import { dismiss, findings, type Io, publish, review, reviewExitCodes, telemetry } from "./commands.ts";
import {
	adjudicateComparison,
	compare,
	comparisonBacklog,
	comparisonEvidence,
	comparisonStats,
	exportComparison,
	exportMisses,
	matchByHand,
	parseImportSource,
} from "./compare.ts";
import { coverage } from "./coverage.ts";
import { doctor } from "./doctor.ts";
import { MergeGroupStatus } from "./merge-group.ts";
import { listMutants, sampleMutants } from "./mutants.ts";
import { probe } from "./probe.ts";
import { PullRequestComparison } from "./pull-request-comparison.ts";
import { pruneRecords } from "./records-prune.ts";
import { relayRecords } from "./relay.ts";
import { PullRequestStatus } from "./review-status.ts";
import { storePrune } from "./store.ts";
import { parseTarget } from "./target.ts";
import { tools } from "./tools.ts";

/** The exit code for a command line Melian cannot read, as `sysexits.h` numbers it. */
export const usageExitCode = 64;

export const usage = `Usage: melian <command> [options]

Commands:
  review <range|#pr>     Review a git range, such as main or main...feature, or a pull request, such as "#12".
                         Exits 0 passed, 1 blocking findings, 2 not reviewed, 3 findings with none blocking.
  review <range|#pr> --owed-from dir:<path>|git:<remote> [--plan <file> --expect-plan <sha256>]
                         Run each lens on the files a record store says it still owes a read, and skip a lens that
                         owes none as covered; the deterministic checks run whole. It needs trust.writers: true
                         written out in the base's melian.yaml. A range reads only a dir: store, and git:<remote>
                         must name the pull request's own repository. --plan acts on a plan melian coverage wrote,
                         once its bytes hash to --expect-plan and it rebuilds byte for byte from the store.
  status review <#pr> --records git:<remote> [--post] [--round <id>] [--expect-base <sha>
         --expect-head <sha>]
                         Decide the pull request's melian/review status from every record its repository shares, and
                         print it as JSON. It asks no model. --post sets it on the head. git:<remote> must name the
                         pull request's own repository.
  status merge-group [--head <sha>] [--base <sha>]
                         Copy the group’s own reviewed head status. Exits 0 success, 1 failure.
  publish <#pr>          Post the stored review of the pull request's current head to GitHub.
  findings <range|#pr>   Print the stored review. --open prints only findings that need attention, --all silent and
                         dismissed findings too; --json prints JSON. --rounds lists the target's stored rounds.
  findings --round <id>  Print a round's frozen verdict without resolving its former range.
  findings <range|#pr> --records dir:<path>|git:<remote>
                         Decide each round a record store holds at the target's revision from its records alone,
                         under the base's policy, when that policy sets trust.writers: true. git:<remote> reads
                         melian/state, where a round that names a basis is read at that commit under its policy.
  records relay <#pr> --from dir:<path> --expect-base <sha> --expect-head <sha> [--check]
                         Add the records a round of the pull request left in a directory store to melian/state,
                         refusing the whole batch unless the head's job may hand over every record in it. --check
                         checks the batch the same way and writes nothing. The clone's origin must be an https or ssh
                         remote, and is pushed to at its own address, whatever a pushInsteadOf rule says.
  records prune [--apply]
                         List the pull requests whose records melian/state holds and that merged, and were last
                         written to, more than 14 days ago; --apply removes them in one commit, which the branch's
                         history keeps. Exits 0, or 1 once it has removed what it may where something needs a person,
                         such as a branch still past half of what it may hold.
  telemetry <range|#pr>  Read durable stage timings without running tasks. --json prints JSON.
  coverage <range|#pr> [--records dir:<path>|git:<remote>] [--plan <file>]
                         List each changed file and each lens of the review, as covered by the store's records or owed
                         a read, with why, then each finding and what judges it. Without --records every file is owed.
                         git:<remote> reads melian/state from that remote of the clone, and never pushes. For a pull
                         request, --records asks GitHub, so it needs a token, and takes only the pull request's own
                         repository and a head in it. The answer names the repository whose records it read.
                         --plan <file> also writes the answer as a plan for a round, naming what it was computed
                         from. It takes a three-dot range or a pull request, and a path outside any checkout,
                         reached through no link a checkout holds. It refuses the plain cases of a path inside the
                         checkout, and promises nothing more. It refuses a file that exists, and writes none when
                         the head shares no history.
                         It runs nothing. --json prints JSON. Exits 0, or 2 when the head shares no history with
                         its base.
  dismiss <range|#pr> <id>... --kind <kind> --reason <text> [--mitigated-by <path>]... [--only]
          [--records dir:<path>|git:<remote>] [--head <sha>] [--base <sha>]
                         Dismiss findings of the stored review for one reason, and decide its verdict again once.
                         If one cannot be dismissed, none is, and it says which. With --head, it refuses a head
                         other than the commit you read. The
                         kind says why: false-positive, wont-fix, or mitigated-elsewhere, which names each file
                         that handles it with --mitigated-by. A fourth, removed, is for planted text alone, and
                         needs --head: it was real, and is gone at that commit, so reviews count from
                         there on. Where the change still shows the text, such as a line it deletes, removed
                         prints each place. Read the change, then vouch for that one version with a fifth,
                         vouched, which needs --head and --base: its reviews count until the next push. The
                         dismissal keeps the tree entries of the files
                         the finding cites and of those, at the review's base and head. It
                         dismisses the reports merged into the finding by snippet unless --only names one report
                         alone; a report merged only through a hunk stays live, and the ID of a merged report
                         dismisses that report alone. --records reads the finding from the store's records
                         instead, so it needs no review on this machine, and writes there which reports the
                         dismissal answers, when the base's policy sets trust.writers: true. Every review that reads
                         the store then counts it. A git: store is the pull request's own repository; without
                         --records the dismissal counts on this machine alone.
                         Exits 0 when recorded, 1 when the review or a finding is not found, or when the
                         dismissal was recorded but the verdict could not be decided again.
  compare <range|#pr> [--from <source>]... [--round <id|unattributed>]
                         Import other reviewers' findings and match them against the stored review of the head,
                         by site. A source is github for CodeRabbit's review threads, github:<login> for another
                         login's, or file:<path> for a reviewer's JSON file. Without --from, a pull request
                         refreshes and reads its stored membership; a range matches again.
  compare refresh <#pr> [--accept]
                         Refresh membership; accept rejected earlier members with an audit trail.
  compare match|unmatch <range|#pr> <external-id> <melian-id> [--round <id|unattributed>]
                         Match an external finding with a Melian finding by hand, or keep them apart.
  compare adjudicate <range|#pr> <finding-id> --verdict valid|noise|duplicate [--round <id|unattributed>]
                         Record a local judgement, with --severity, --reason, --golden, --rule, --note, and --of.
  compare evidence <range|#pr> <external-id> [--round <id>] [--json]
                         Print the conversations kept when compare adjudicate judged a miss valid: each lens run whose
                         coverage held its file, and each verifier that judged a lens sighting on its lines. Kept in
                         the clone alone, never published or exported. When keeping it would pass evidence.budget,
                         adjudicate writes no evidence file and loses none already kept; melian store prune keeps
                         <state>/evidence/<changeset>/, so raise evidence.budget until issue #633 lets it remove any.
  compare stats [--since <date>|--last <n>]
                         Show recall, precision, pending findings, miss reasons, candidate checks, and drain due.
  compare backlog [--markdown]
                         List owed goldens by lens; --markdown prints BACKLOG.md's generated section.
  compare export <range|#pr> [--out <path>] [--json]
                         Write the local comparison record as markdown, or its whole document as JSON.
  compare misses <range|#pr> [--reason <reason>]... [--out <path>]
                         Write each valid miss with a reason --reason names, needs-execution by default, as a
                         misses file for MELIAN_EVAL_MISSES: needs-execution for the probing measurement,
                         owned-missed for lens parity or a lens's goldens, no-owner for a new rule or lens.
  tools [fetch <name>]   List pinned tool readiness, or fetch and verify one tool. Exits 0 success, 1 failure.
  mutants list <range|#pr> [<file>...] [--claims-in <file>]... [--json] [--limit N|--all]
                         Enumerate changed production lines without running tests or head code. --claims-in records a
                         file whose mutants owe a claim. Files after the range limit the listing, for reading only;
                         such a listing cannot be sampled. Each file must be one the range changes.
                         Exits 0 success, 1 failure.
  mutants sample <inventory>
                         Print deterministic probes from a complete classified inventory. Exits 0 success, 1 refused.
  probe <dir> --trust-head [--timeout <seconds>] [--json]
                         Run <dir>/probe.mjs, with the directory's other files beside it, in the head's tracked tree
                         under the sandbox: no network, writes to its scratch alone, reads of the tree, the install,
                         Node and the system alone. Exits 0 when it exits 0, 1 when it fails, times out or floods its output,
                         2 when it cannot run here.
  store prune [--apply]  Print the rebuildable cache Melian's state directory holds past its retention, and the space
                         removing it frees; --apply removes it. Changeset files and records/ are never removed. It lists each
                         round's evidence nothing wrote for more than 90 days; the maintainer agreed on 2026-11-21
                         to its removal under --apply, which waits for an exclusion, issue #633. Exits 0, or 1
                         when a static check is running, which stops prune removing anything, or when the state
                         directory is a link, which prune does not follow.
  doctor [--workspace <adapter>]
                         Check Node, git, credentials, model routes, tool readiness, the probe sandbox, GitHub
                         access, and the evidence directory's size against evidence.budget. Its workspace line says
                         which adapter a workspace would open under for a trusted head and for an untrusted one.

Options:
  --head, --base <sha>   Confirm the merge_group event SHAs (status merge-group). For dismiss, --head is the full
                         ID of the commit you read, and --kind removed needs it, since you vouch for that commit.
                         --kind vouched needs --base too, the full ID of the commit the change starts from.
  --expect-base, --expect-head <sha>
                         Review the pull request only at this base and head, as the pull request reports them;
                         refuse before reading a model credential if it moved (review).
  --model <provider/id>  Route every tier to this model, over any route melian.yaml sets (review).
  --records dir:<path>   Export the review's records to a directory store as its tasks finish, when the base's
                         melian.yaml sets trust.writers: true; otherwise say so and export nothing (review). Read
                         the rounds a directory store holds (findings). Read a directory store, or melian/state
                         from a remote of the clone as git:<remote> (findings, coverage).
  --workspace <adapter>  Ask about one workspace adapter alone, with no fallback (doctor). On Linux, docker for
                         Docker on gVisor or sandbox for sandbox-runtime; elsewhere, container.
  --plan <file>          Write the answer as a plan for a round to that new file (coverage). Act on that plan,
                         which needs --expect-plan and --owed-from (review).
  --owed-from <store>    Read which files each lens owes from dir:<path> or git:<remote> (review).
  --expect-plan <sha256> The sha256 of the plan's bytes, as 64 lowercase hex digits (review).
  --rerun                Run again the checks and lenses that failed in the last review of this base and head,
                         and ask triage again if its decision did not complete, rather than print what it
                         stored; a completed triage decision is never asked again (review).
  --trust-head           Run the change's own tests, as the mutation check does, for a head that is not your own
                         checked-out work, such as a fork's; pass it only for code you have read (review).
                         For probe, run the probe in your checkout; pass it only for code you have read.
  --require-probes       Fail each level that probes and cannot probe here, rather than run it without probes (review).
  --probe-gaps <file>    Write each level --require-probes failed, by check, level and cause, to <file> as JSON (review).
  --cold                 Run the mutation check without an earlier head's results; only a cold run can pass the
                         review, so run it before the queue (review).
  --open, --all, --json  For findings; --json also applies to review, telemetry, coverage, probe and compare
                         evidence.
  --notes                Show each distinct lens note once (review, findings).
  --round <id>          Read a stored verdict; select a range comparison by ID or unattributed; for status review, the
                         round the records must hold.
  --accept              Accept rejected members (compare refresh only).
  --apply               Remove what the dry run lists (store prune, records prune).
  --rounds              List a target's stored rounds (findings).
  --post                Set the status it decided on the pull request's head (status review).
  --reason <text>        Dismissal reason, or owned-missed, no-owner, needs-execution, out-of-scope (adjudicate).
                         compare misses takes it again for each miss reason to write. It keeps each round's
                         misses from a reviewer's file, so a withdrawn one stays and a repeated one appears once
                         per round; only a GitHub thread a later round compares replaces its earlier miss. Read
                         the misses and enter each one's lines by hand before a measurement uses them.
  --only                 Dismiss the report the ID names alone, leaving the reports merged with it live (dismiss).
  --kind <kind>          Why a finding does not stand: false-positive, wont-fix, mitigated-elsewhere, or, for planted
                         text, removed or vouched (dismiss).
  --mitigated-by <path>  A file at the head that handles the finding; repeat it for several (dismiss).
  --from <source>        Where to import external findings from; repeat it for several (compare). records relay
                         takes one, the directory store its round wrote.
  --verdict <value>     valid, noise, or duplicate (compare adjudicate).
  --severity <value>    P0, P1, P2, P3, or nit (compare adjudicate).
  --of <finding-id>    The finding duplicated (compare adjudicate).
  --golden <lens|none>  The lens owed a golden (compare adjudicate).
  --rule <tag>          Cluster repeated valid findings under this rule (compare adjudicate).
  --note <text>         Maintainer decision, at most 1000 characters (compare adjudicate).
  --since <date>        Comparisons recorded since this ISO date (compare stats).
  --last <n>            The last n changesets compared (compare stats).
  --markdown            Print BACKLOG.md's generated section (compare backlog).
  --out <path>          Write the export to this path (compare export, compare misses).
  --limit <N>           List at most N mutants (default 200); --all lists every mutant (mutants list).
  --timeout <seconds>    End the probe after this many seconds, at most 600 (default 30) (probe).
  --no-walkthrough       Omit the walkthrough (review, publish).
  --no-color             Print without colour.
  -h, --help             Show this help.

Quote a pull request number: an unquoted # starts a comment in most shells.
`;

class UsageError extends Error {}

function dismissalKind(kind: string | undefined): DismissalKind {
	if (kind === undefined)
		throw new UsageError(
			`dismiss needs --kind, one of ${dismissalKinds.join(", ")}, to say why the finding does not stand`,
		);
	if (!(dismissalKinds as readonly string[]).includes(kind))
		throw new UsageError(`${kind} is not a kind of dismissal; --kind takes ${dismissalKinds.join(", ")}`);
	return kind as DismissalKind;
}

// A reason Melian refuses, blank or too long, is a command line it cannot read.
function readableReason(reason: string): string {
	try {
		return dismissalReason(reason);
	} catch (error) {
		if (error instanceof FindingError) throw new UsageError(error.message);
		throw error;
	}
}

function single(values: readonly string[] | undefined, command: string): string | undefined {
	if (values !== undefined && values.length > 1) throw new UsageError(`${command} takes one --reason`);
	return values?.[0];
}

function missesReasons(values: readonly string[] | undefined): ExportedMissReason[] {
	if (values === undefined) return ["needs-execution"];
	for (const value of values) {
		if (value === "out-of-scope")
			throw new UsageError("compare misses never writes an out-of-scope miss, since no lens owed it");
		if (!(exportedMissReasons as readonly string[]).includes(value))
			throw new UsageError(
				`${value} is not a miss reason; compare misses takes owned-missed, no-owner or needs-execution`,
			);
	}
	return [...new Set(values as ExportedMissReason[])];
}

function one(positionals: readonly string[], command: string, what: string): string {
	if (positionals.length !== 1) throw new UsageError(`${command} takes one ${what}`);
	return positionals[0]!;
}

// macOS has one adapter, so naming it there changes nothing.
function namedWorkspace(value: string | undefined): { workspace?: LinuxRoute } {
	if (value === undefined) return {};
	if (process.platform !== "linux") {
		if (value !== "container") throw new UsageError(`--workspace takes container off Linux, not ${value}`);
		return {};
	}
	if (value !== "docker" && value !== "sandbox")
		throw new UsageError(`--workspace takes docker or sandbox on Linux, not ${value}`);
	return { workspace: value };
}

/**
 * Runs the `melian` command line `args` and returns its exit code. Errors print to `io.stderr` as one line; a failed
 * review exits `2`, any other failed command `1`, and a command line Melian cannot read {@link usageExitCode}.
 */
export async function main(args: readonly string[], io: Io): Promise<number> {
	let command: string | undefined;
	let jsonReview = false;
	let printed = false;
	try {
		const { values, positionals, tokens } = parseArgs({
			args: [...args],
			tokens: true,
			allowPositionals: true,
			options: {
				head: { type: "string" },
				base: { type: "string" },
				"expect-base": { type: "string" },
				"expect-head": { type: "string" },
				open: { type: "boolean", default: false },
				round: { type: "string" },
				rounds: { type: "boolean" },
				post: { type: "boolean" },
				accept: { type: "boolean" },
				apply: { type: "boolean", default: false },
				json: { type: "boolean", default: false },
				model: { type: "string" },
				walkthrough: { type: "boolean", default: true },
				rerun: { type: "boolean", default: false },
				"trust-head": { type: "boolean", default: false },
				"require-probes": { type: "boolean", default: false },
				"probe-gaps": { type: "string" },
				records: { type: "string" },
				plan: { type: "string" },
				"owed-from": { type: "string" },
				"expect-plan": { type: "string" },
				check: { type: "boolean", default: false },
				cold: { type: "boolean", default: false },
				all: { type: "boolean", default: false },
				limit: { type: "string" },
				timeout: { type: "string" },
				notes: { type: "boolean", default: false },
				reason: { type: "string", multiple: true },
				verdict: { type: "string" },
				severity: { type: "string" },
				out: { type: "string" },
				since: { type: "string" },
				last: { type: "string" },
				markdown: { type: "boolean", default: false },
				golden: { type: "string" },
				of: { type: "string" },
				rule: { type: "string" },
				note: { type: "string" },
				only: { type: "boolean", default: false },
				kind: { type: "string" },
				"mitigated-by": { type: "string", multiple: true },
				from: { type: "string", multiple: true, default: [] },
				"claims-in": { type: "string", multiple: true },
				workspace: { type: "string" },
				color: { type: "boolean", default: true },
				help: { type: "boolean", short: "h", default: false },
			},
			allowNegative: true,
		});
		const [name, ...rest] = positionals;
		command = name;
		jsonReview = name === "review" && values.json;
		if (values.help || name === "help") {
			io.stdout(usage);
			return 0;
		}
		if (name === undefined) {
			io.stderr(usage);
			return usageExitCode;
		}
		if (name !== "findings" && values.rounds !== undefined)
			throw new UsageError("--rounds is only available for findings");
		if (!["findings", "compare", "status"].includes(name) && values.round !== undefined)
			throw new UsageError("--round is only available for findings, compare and status review");
		if (values.accept !== undefined && (name !== "compare" || rest[0] !== "refresh"))
			throw new UsageError("--accept is only available for compare refresh");
		if (values.workspace !== undefined && name !== "doctor")
			throw new UsageError("--workspace is only available for doctor");
		if (values.post && name !== "status") throw new UsageError("--post is only available for status review");
		if (values.apply && name !== "store" && !(name === "records" && rest[0] === "prune"))
			throw new UsageError("--apply is only available for store prune and records prune");
		const scoped: Io = { ...io, color: io.color && values.color };
		if (name !== "mutants" && values.limit !== undefined)
			throw new UsageError("--limit is only available for mutants list");
		const claimsIn = values["claims-in"];
		if ((name !== "mutants" || rest[0] !== "list") && claimsIn !== undefined)
			throw new UsageError("--claims-in is only available for mutants list");
		if (name !== "probe" && values.timeout !== undefined)
			throw new UsageError("--timeout is only available for probe");
		if (name !== "dismiss" && (values.kind !== undefined || values["mitigated-by"] !== undefined))
			throw new UsageError("--kind and --mitigated-by are only available for dismiss");
		if (name !== "coverage" && name !== "review" && values.plan !== undefined)
			throw new UsageError("--plan is only available for review and coverage");
		const owedFrom = values["owed-from"];
		const expectPlan = values["expect-plan"];
		if (name !== "review" && owedFrom !== undefined) throw new UsageError("--owed-from is only available for review");
		if (name !== "review" && expectPlan !== undefined)
			throw new UsageError("--expect-plan is only available for review");
		// Git decides which names a remote may have, so only an empty one is refused here.
		if (owedFrom !== undefined && !/^(dir|git):./.test(owedFrom))
			throw new UsageError('--owed-from takes a store such as "dir:<path>" or "git:origin"');
		if (name === "review" && values.plan !== undefined && expectPlan === undefined)
			throw new UsageError("review --plan reads a plan, so it needs --expect-plan with the plan's sha256");
		if (name === "review" && values.plan !== undefined && owedFrom === undefined)
			throw new UsageError("review --plan acts on the owed files of a store, so it needs --owed-from");
		if (expectPlan !== undefined && values.plan === undefined) throw new UsageError("--expect-plan needs --plan");
		if (expectPlan !== undefined && !/^[0-9a-f]{64}$/.test(expectPlan))
			throw new UsageError("--expect-plan takes the plan's sha256 as 64 lowercase hex digits");
		if (
			owedFrom?.startsWith("dir:") &&
			values.records?.startsWith("dir:") &&
			oneDirectory(resolve(io.cwd, owedFrom.slice(4)), resolve(io.cwd, values.records.slice(4)))
		)
			throw new UsageError(
				"--owed-from and --records name one store; a review writes its records apart from the store it reads",
			);
		if (!["review", "findings", "dismiss", "coverage", "status"].includes(name) && values.records !== undefined)
			throw new UsageError("--records is only available for review, findings, dismiss, coverage and status review");
		// Git decides which names a remote may have, so only an empty one is refused here.
		const takesGit = name !== "review";
		if (values.records !== undefined && takesGit && values.records.startsWith("git:")) {
			if (values.records === "git:")
				throw new UsageError(`${name} --records git: takes a remote of the clone, such as "git:origin"`);
		} else if (values.records !== undefined && !/^dir:./.test(values.records))
			throw new UsageError(
				takesGit
					? '--records takes a store such as "dir:<path>" or "git:origin"'
					: '--records takes a store such as "dir:<path>"',
			);
		const expectBase = values["expect-base"];
		const expectHead = values["expect-head"];
		if (!(name === "records" && rest[0] === "relay") && values.check)
			throw new UsageError("--check is only available for records relay");
		if (!["review", "records", "status"].includes(name) && (expectBase !== undefined || expectHead !== undefined))
			throw new UsageError(
				"--expect-base and --expect-head are only available for review, records relay and status review",
			);
		if ((expectBase === undefined) !== (expectHead === undefined))
			throw new UsageError(`${name} takes --expect-base and --expect-head together`);
		const expected =
			expectBase === undefined || expectHead === undefined ? undefined : { base: expectBase, head: expectHead };
		switch (name) {
			case "mutants": {
				const [subcommand, ...targets] = rest;
				if (subcommand === undefined) throw new UsageError("mutants takes a subcommand: list or sample");
				if (subcommand === "sample") {
					if (values.limit !== undefined || values.all)
						throw new UsageError("mutants sample takes neither --limit nor --all");
					return await sampleMutants(scoped, one(targets, "mutants sample", "inventory"));
				}
				if (subcommand !== "list") throw new UsageError("mutants takes list or sample");
				if (values.limit !== undefined && values.all)
					throw new UsageError("mutants list takes --limit or --all, not both");
				if (
					values.limit !== undefined &&
					(!/^\d+$/.test(values.limit) || !Number.isSafeInteger(Number(values.limit)))
				)
					throw new UsageError("--limit takes a non-negative safe integer");
				const [target, ...limitedTo] = targets;
				if (target === undefined) throw new UsageError("mutants list takes a range or pull request");
				return await listMutants(scoped, target, {
					json: values.json,
					all: values.all,
					...(values.limit === undefined ? {} : { limit: Number(values.limit) }),
					...(claimsIn === undefined ? {} : { claimsIn }),
					...(limitedTo.length === 0 ? {} : { limitedTo }),
				});
			}
			case "review": {
				const target = one(rest, name, "range or pull request");
				if (values["probe-gaps"] !== undefined && !values["require-probes"])
					throw new UsageError("--probe-gaps writes what --require-probes finds, so it needs --require-probes");
				if (expected !== undefined && parseTarget(target).kind !== "pullRequest")
					throw new UsageError('--expect-base and --expect-head take a pull request such as "#12", not a range');
				return await review(
					values.json
						? {
								...scoped,
								stdout: (text) => {
									printed = true;
									scoped.stdout(text);
								},
							}
						: scoped,
					target,
					{
						...(values.model === undefined ? {} : { model: values.model }),
						...(expected === undefined ? {} : { expect: expected }),
						rerun: values.rerun,
						notes: values.notes,
						walkthrough: values.walkthrough,
						trustHead: values["trust-head"],
						cold: values.cold,
						...(values.records === undefined ? {} : { records: values.records }),
						...(owedFrom === undefined ? {} : { owedFrom }),
						...(values.plan === undefined || expectPlan === undefined
							? {}
							: { plan: { path: values.plan, sha256: expectPlan } }),
						...(values.json ? { json: true } : {}),
						...(values["require-probes"] ? { requireProbes: true } : {}),
						...(values["probe-gaps"] === undefined ? {} : { probeGaps: values["probe-gaps"] }),
					},
				);
			}
			case "records": {
				const [subcommand, ...targets] = rest;
				if (subcommand === "prune") {
					if (targets.length > 0) throw new UsageError("records prune takes no pull request");
					const taken = ["apply", "color", "no-color"];
					if (tokens.some((token) => token.kind === "option" && !taken.includes(token.name)))
						throw new UsageError("records prune takes --apply alone");
					return await pruneRecords(scoped, { apply: values.apply });
				}
				if (subcommand !== "relay") throw new UsageError("records takes a subcommand: relay or prune");
				const target = one(targets, "records relay", "pull request");
				if (parseTarget(target).kind !== "pullRequest")
					throw new UsageError('records relay takes a pull request such as "#12", not a range');
				const [from, ...more] = values.from;
				if (from === undefined || more.length > 0 || !/^dir:./.test(from))
					throw new UsageError('records relay takes one --from, a store such as "dir:<path>"');
				if (expected === undefined)
					throw new UsageError(
						"records relay takes --expect-base and --expect-head, the base and head its round reviewed",
					);
				return await relayRecords(scoped, target, { from, expect: expected, check: values.check });
			}
			case "status":
				if (rest[0] === "review") {
					const target = parseTarget(one(rest.slice(1), "status review", "pull request"));
					if (target.kind !== "pullRequest")
						throw new UsageError('status review takes a pull request such as "#12", not a range');
					if (values.records === undefined)
						throw new UsageError('status review takes --records, such as "git:origin"');
					const { round } = values;
					if (round !== undefined && !/^[0-9a-f]{64}$/.test(round))
						throw new UsageError("--round takes a round's ID, 64 lowercase hex digits");
					const status = PullRequestStatus.of(scoped, target.number, values.records, { at: expected, round });
					io.stdout(`${JSON.stringify(await (values.post ? status.post() : status.decide()))}\n`);
					return 0;
				}
				if (one(rest, name, "subcommand") !== "merge-group")
					throw new UsageError("status takes merge-group or review");
				if (values.post || values.records !== undefined || values.round !== undefined || expected !== undefined)
					throw new UsageError("status merge-group takes --head and --base alone");
				return await (
					await MergeGroupStatus.load(scoped, {
						...(values.head === undefined ? {} : { head: values.head }),
						...(values.base === undefined ? {} : { base: values.base }),
					})
				).post();
			case "publish":
				return await publish(scoped, one(rest, name, "pull request"), { walkthrough: values.walkthrough });
			case "findings":
				if (values.open && values.all) throw new UsageError("findings takes --open or --all, not both");
				if (values.round !== undefined && (values.rounds || rest.length > 0))
					throw new UsageError("findings --round takes a round ID alone");
				if (values.rounds && (values.open || values.all))
					throw new UsageError("findings --rounds lists rounds alone");
				if (values.records !== undefined && (values.open || values.round !== undefined || values.rounds))
					throw new UsageError("findings --records takes no --open, --round or --rounds");
				return await findings(scoped, values.round === undefined ? one(rest, name, "range or pull request") : "", {
					open: values.open,
					all: values.all,
					notes: values.notes,
					json: values.json,
					round: values.round,
					rounds: values.rounds,
					...(values.records === undefined ? {} : { records: values.records }),
				});
			case "telemetry":
				return await telemetry(scoped, one(rest, name, "range or pull request"), { json: values.json });
			case "coverage":
				return await coverage(scoped, one(rest, name, "range or pull request"), {
					json: values.json,
					...(values.records === undefined ? {} : { records: values.records }),
					...(values.plan === undefined ? {} : { plan: values.plan }),
				});
			case "dismiss": {
				const [target = "", ...named] = rest;
				if (named.length === 0)
					throw new UsageError("dismiss takes a range or pull request and one finding ID or more");
				for (const id of named)
					if (!/^[0-9a-f]{16}$/.test(id))
						throw new UsageError(
							`${id} is not a finding ID; an ID is 16 hex digits, as melian findings prints it`,
						);
				const reason = single(values.reason, "dismiss");
				if (reason === undefined) throw new UsageError("dismiss needs --reason <text>");
				const kind = dismissalKind(values.kind);
				const mitigatedBy = values["mitigated-by"] ?? [];
				if ((kind === "mitigated-elsewhere") !== mitigatedBy.length > 0)
					throw new UsageError(
						"dismiss takes --mitigated-by <path> with --kind mitigated-elsewhere, and only then",
					);
				// A short ID would do for an author, who can make a commit that shares it.
				if (values.head === undefined ? kind === "removed" || kind === "vouched" : !isCommitId(values.head))
					throw new UsageError(
						"dismiss takes --head <full commit ID>, the commit you read, and --kind removed and --kind vouched need it",
					);
				if (values.base === undefined ? kind === "vouched" : kind !== "vouched" || !isCommitId(values.base))
					throw new UsageError(
						"dismiss takes --base <full commit ID>, the commit the change starts from, with --kind vouched, and only then",
					);
				return await dismiss(scoped, target, [...new Set(named)], readableReason(reason), {
					kind,
					...(mitigatedBy.length === 0 ? {} : { mitigatedBy }),
					only: values.only,
					...(values.records === undefined ? {} : { records: values.records }),
					...(values.head === undefined ? {} : { head: values.head }),
					...(values.base === undefined ? {} : { base: values.base }),
				});
			}
			case "compare": {
				const [first, ...others] = rest;
				if (
					values.round !== undefined &&
					(["export", "misses", "stats", "backlog"].includes(first ?? "") ||
						rest.some((target) => /^#\d+$/.test(target)))
				)
					throw new UsageError("--round is available for range comparison writes only");
				if (first === "refresh") {
					if (values.round !== undefined || values.from.length > 0)
						throw new UsageError("compare refresh takes membership options only");
					const target = parseTarget(one(others, "compare refresh", "pull request"));
					if (target.kind !== "pullRequest")
						throw new UsageError('compare refresh takes a pull request such as "#12"');
					return await (await PullRequestComparison.open(scoped, target.number)).refresh(values.accept ?? false);
				}
				if (first === "export") {
					return await exportComparison(scoped, one(others, "compare export", "range or pull request"), {
						json: values.json,
						...(values.out === undefined ? {} : { out: values.out }),
					});
				}
				if (first === "misses") {
					if (values.json) throw new UsageError("compare misses always writes JSON; it takes no --json");
					return await exportMisses(scoped, one(others, "compare misses", "range or pull request"), {
						reasons: missesReasons(values.reason),
						...(values.out === undefined ? {} : { out: values.out }),
					});
				}
				if (first === "stats") {
					if (others.length > 0) throw new UsageError("compare stats takes no target");
					if (values.since !== undefined && values.last !== undefined)
						throw new UsageError("compare stats takes --since or --last, not both");
					if (
						values.since !== undefined &&
						(!/^\d{4}-\d{2}-\d{2}(T.*)?$/.test(values.since) ||
							!Number.isFinite(Date.parse(values.since)) ||
							new Date(`${values.since.slice(0, 10)}T00:00:00Z`).toISOString().slice(0, 10) !==
								values.since.slice(0, 10))
					)
						throw new UsageError("--since takes an ISO date");
					if (
						values.last !== undefined &&
						(!/^[1-9]\d*$/.test(values.last) || !Number.isSafeInteger(Number(values.last)))
					)
						throw new UsageError("--last takes a positive integer");
					return await comparisonStats(scoped, {
						...(values.since === undefined ? {} : { since: values.since }),
						...(values.last === undefined ? {} : { last: Number(values.last) }),
					});
				}
				if (first === "backlog") {
					if (others.length > 0) throw new UsageError("compare backlog takes no target");
					return await comparisonBacklog(scoped, values.markdown);
				}
				if (first === "adjudicate") {
					if (others.length !== 2)
						throw new UsageError("compare adjudicate takes a range or pull request and a finding ID");
					const [target, id] = others as [string, string];
					if (!/^[0-9a-f]{16}$/.test(id)) throw new UsageError("a finding ID is 16 hex digits");
					let fields: StoredComparisonAdjudication;
					try {
						fields = ComparisonAdjudication.create({
							verdict: values.verdict,
							severity: values.severity,
							reason: single(values.reason, "compare adjudicate"),
							golden: values.golden,
							of: values.of,
							rule: values.rule,
							note: values.note,
							by: "CLI",
							at: new Date().toISOString(),
						}).toJSON();
					} catch (error) {
						if (error instanceof ComparisonError) throw new UsageError(error.message);
						throw error;
					}
					return await adjudicateComparison(scoped, target, id, fields, values.round);
				}
				if (first === "evidence") {
					if (others.length !== 2)
						throw new UsageError("compare evidence takes a range or pull request and an external finding ID");
					const [target, id] = others as [string, string];
					if (!/^[0-9a-f]{16}$/.test(id)) throw new UsageError("a finding ID is 16 hex digits");
					return await comparisonEvidence(scoped, target, id, {
						json: values.json,
						...(values.round === undefined ? {} : { round: values.round }),
					});
				}
				if (first === "match" || first === "unmatch") {
					if (others.length !== 3) {
						throw new UsageError(
							`compare ${first} takes a range or pull request, an external ID, and a Melian ID`,
						);
					}
					const [target, external, melian] = others as [string, string, string];
					for (const id of [external, melian]) {
						if (!/^[0-9a-f]{16}$/.test(id)) {
							throw new UsageError(
								`${id} is not a finding ID; an ID is 16 hex digits, as melian compare prints it`,
							);
						}
					}
					return await matchByHand(scoped, target, { external, melian }, first === "match", values.round);
				}
				const target = one(rest, name, "range or pull request");
				const sources = values.from.map((value) => {
					const source = parseImportSource(value);
					if (source === undefined) {
						throw new UsageError(`--from takes github, github:<login>, or file:<path>, not ${value}`);
					}
					return source;
				});
				const pullRequest = parseTarget(target).kind === "pullRequest";
				if (sources.some((source) => source.kind === "github") && !pullRequest) {
					throw new UsageError(`--from github reads a pull request's threads; name it as "#12", not a range`);
				}
				const fallback: typeof sources = [];
				return await compare(scoped, target, [...sources, ...fallback], values.round);
			}
			case "probe": {
				const seconds = values.timeout;
				if (
					seconds !== undefined &&
					(!/^[1-9]\d*$/.test(seconds) || Number(seconds) * 1000 > probeLimits.timeout.max)
				)
					throw new UsageError(`--timeout takes whole seconds from 1 to ${probeLimits.timeout.max / 1000}`);
				return await probe(scoped, one(rest, name, "directory"), {
					trustHead: values["trust-head"],
					json: values.json,
					...(seconds === undefined ? {} : { timeout: Number(seconds) * 1000 }),
				});
			}
			case "store":
				if (rest.length !== 1 || rest[0] !== "prune") throw new UsageError("store takes prune");
				return await storePrune(scoped, values.apply);
			case "doctor":
				if (rest.length > 0) throw new UsageError("doctor takes no arguments");
				return await doctor(scoped, namedWorkspace(values.workspace));
			case "tools":
				if (rest.length === 0) return await tools(scoped);
				if (rest.length === 2 && rest[0] === "fetch") return await tools(scoped, rest[1]!);
				throw new UsageError("tools takes no arguments or fetch <name>");
			default:
				throw new UsageError(`unknown command ${name}`);
		}
	} catch (error) {
		const usageError =
			error instanceof UsageError || String((error as { code?: unknown }).code).startsWith("ERR_PARSE_ARGS");
		// A message can quote what a repository, a reviewer's file, or GitHub supplied, so it prints as visible text.
		io.stderr(`melian: ${visibleText(error instanceof Error ? error.message : String(error))}\n`);
		if (usageError) {
			io.stderr("Run melian --help for usage.\n");
			return usageExitCode;
		}
		if (jsonReview && !printed)
			io.stdout(
				`${JSON.stringify({
					error: {
						message: error instanceof Error ? error.message : String(error),
						...(error instanceof MergeBaseFirstError ? { merge: error.commit } : {}),
					},
					telemetry: null,
				})}\n`,
			);
		return command === "review" ? reviewExitCodes.notReviewed : 1;
	}
}

// The path the filesystem resolves an absolute `path` to, links followed. It walks down from the root and keeps, as
// written, the parts from the first that does not exist.
// Two spellings of one directory, in another case where the filesystem folds it, or through a bind mount, share its
// device and inode; spellings of one store not made yet resolve to one path.
function oneDirectory(a: string, b: string): boolean {
	const [one, other] = [a, b].map((path) => statSync(path, { bigint: true, throwIfNoEntry: false }));
	if (one?.isDirectory() && other?.isDirectory()) return one.dev === other.dev && one.ino === other.ino;
	return realPath(a) === realPath(b);
}

function realPath(path: string): string {
	const { root } = parse(path);
	const parts = path.slice(root.length).split(sep).filter(Boolean);
	let real = root;
	for (const [index, part] of parts.entries()) {
		try {
			real = realpathSync(join(real, part));
		} catch {
			return join(real, parts.slice(index).join(sep));
		}
	}
	return real;
}
