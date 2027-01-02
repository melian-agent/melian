import { isDeepStrictEqual } from "node:util";
import {
	type CheckRecord,
	deterministicChecks,
	type LensCoverage,
	type ModelFallback,
	modelLines,
	type ReasoningValue,
	type RequestReasoning,
	Revision,
	RunDetails,
	type RunStage,
	type StoredPlan,
	type StoredRunDetails,
	type telemetryOutcomes,
	thinkingLevelSchema,
	visibleText,
} from "@melian-agent/core";
import Value from "typebox/value";
import { type CheckRunRecord, CheckSources, ChecksDocument, type RunIdentity } from "./checks.ts";
import { DecisionDocument } from "./decisions.ts";
import { DiffReads } from "./diff-reads.ts";
import {
	backgroundContext,
	type Context,
	type ConversationId,
	type DocumentRecord,
	defineDocFamily,
	type EntryId,
	type EntryRecord,
	type Harness,
	type JsonObject,
	ROOT_CONVERSATION_ID,
	type Storage,
	type TaskId,
	UsageDoc,
} from "./harness.ts";
import { LensDocument, type LensPolicy } from "./lens-tools.ts";
import { fallback } from "./model-fallback.ts";
import { probeLimits } from "./probe.ts";
import { type Attack, type ProbeRecord, ProbingDocument, probeConclusive, probeFailed } from "./probing.ts";
import { ReviewTranscript } from "./review-coverage.ts";
import { ReviewIndex } from "./review-index.ts";
import { type Round, RoundsDocument } from "./rounds.ts";
import { PrepareDocument, type PrepareRecord } from "./spans.ts";
import { SummaryIndex } from "./summarize.ts";
import { TimingDocument } from "./task-timing.ts";
import { ModelAttemptsDocument, ModelUsageDocument, TokenUsage, type UsageSummary } from "./token-usage.ts";
import { VerificationWaves, VerificationWavesDocument } from "./verification-waves.ts";

export const RunDetailsDocument = defineDocFamily<{ run?: StoredRunDetails }, null>({
	kind: "melian.run-details",
	family: true,
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "current",
	initial: () => ({}),
});

type TaskRecord = NonNullable<Awaited<ReturnType<Storage["task"]>>>;
type DocumentScope = DocumentRecord["scope"];
// A lens run a lens task copied, as its input names it: the conversation it ran in, and the task that asked it.
type CopiedRun = { readonly conversation?: ConversationId; readonly reused: number };
type Doc<T> = {
	definition: { kind: string; version: number; migrate?: (value: JsonObject, from: number) => T };
};

function interval(
	startedAt: number | undefined,
	endedAt: number | undefined,
): Pick<Stage, "startedAt" | "endedAt" | "durationMs" | "clockRegressed" | "timing" | "note"> {
	return {
		...(startedAt === undefined
			? ({ timing: "unavailable", note: "No start recorded by the older build, or stage not started." } as const)
			: ({ timing: "available", startedAt } as const)),
		...(endedAt === undefined ? {} : { endedAt }),
		...(startedAt === undefined || endedAt === undefined
			? {}
			: { durationMs: Math.max(0, endedAt - startedAt), clockRegressed: endedAt < startedAt }),
	};
}

// Typed to core's set, so a status Pi adds fails to compile here before a record can carry it.
type Outcome = (typeof telemetryOutcomes)[number];

function outcome(task: TaskRecord): { outcome: Outcome; error?: string } {
	const state = task.state;
	if (state.status !== "terminal" && state.status !== "completing") return { outcome: "running" };
	const result = state.outcome;
	if (result.status !== "completed")
		return { outcome: result.status, ...("error" in result ? { error: result.error!.message } : {}) };
	const kind = (result.result as { kind?: string } | null)?.kind;
	if (result.result === "superseded" || kind === "superseded") return { outcome: "superseded" };
	if (kind === "staleTarget") return { outcome: "failed" };
	return { outcome: "completed" };
}

function checkOutcome(record: CheckRecord): { outcome: Outcome; error?: string } {
	switch (record.status) {
		case "ran":
			return { outcome: "completed" };
		case "skipped":
			return { outcome: record.cause === "timeout" ? "timed-out" : "skipped" };
		case "failed":
			return { outcome: "failed", error: record.error };
		case "ended":
			return { outcome: "ended" };
		case "provisional":
			return { outcome: "provisional" };
	}
}

/** One durable stage, projected without changing its source records. */
export type Stage = {
	/** The change of model, only when the stage finished on a fallback. */
	fallback?: ModelFallback;
	id: string;
	name: string;
	subject: string;
	task: number;
	conversation?: number;
	outcome: string;
	/** The check record’s outcome, which the run table uses ahead of the conversation status. */
	checkOutcome?: string;
	startedAt?: number;
	endedAt?: number;
	durationMs?: number;
	timing: "available" | "unavailable";
	note?: string;
	error?: string;
	clockRegressed?: boolean;
	reused: boolean;
	resumed: boolean;
	usage?: UsageSummary;
	usageIncomplete?: number;
	/** For a model stage, the summed response time of its answers; the rest is tools and orchestration. */
	modelMs?: number;
	/** For a lens, the tool calls its tools budget counted. */
	tools?: number;
	/** For a lens, its level's token and tool budgets. */
	limits?: { tokens?: number; tools?: number };
	/** For a lens, the budget that ended it. */
	ended?: "tokens" | "tools";
	/** For a lens at a level that probes, which of its two conversations this is. */
	role?: "planner" | "prober";
	/** For a lens, where its stored policy let it look. */
	coverage?: LensCoverage;
	/** For a lens, the head path of each file whose diff its prompt carried whole; absent from a lens an older Melian created. */
	shown?: string[];
	/** For a lens, each file whose whole diff `read_diff` returned, by its head path, or its base path when deleted. */
	diffRead?: { path: string }[];
	/** For a lens, how many times it called `read_diff`. */
	diffReads?: number;
	/**
	 * For a lens, the head lines of each changed file that `read_file` delivered to it, and those new since it last read
	 * the file once `read_diff` returned them all, as first and last line of each run.
	 */
	read?: { path: string; ranges: [number, number][] }[];
	/**
	 * For a prober, the probes it ran, their summed time, and each probe's time limit; the attacks in the plan it was
	 * given and the ones it skipped; and how each probe ended.
	 */
	probes?: {
		count: number;
		milliseconds: number;
		limit: number;
		attacks: number;
		skipped: number[];
		runs: ProbeStage[];
	};
};

/**
 * How one probe ended: `failed` when it ran to its end and exited non-zero, so it shows its attack's defect; `passed`
 * when it exited 0; `inconclusive` when it timed out, was signalled, or printed past its output limit.
 */
export type ProbeStage = {
	id: string;
	attack: number;
	ended: "failed" | "passed" | "inconclusive";
	exitCode: number | null;
	signal: string | null;
	timedOut: boolean;
	truncated: boolean;
	milliseconds: number;
};

/**
 * A prober's own record: the plan it was given, each attack it skipped with the model's reason, one it probed later too, and each probe's
 * script, files and output. Model and head text, so it is never telemetry; a caller that keeps it keeps it local.
 */
export type ProberRecord = {
	plan: Attack[];
	skips: { attack: number; reason: string }[];
	probes: { id: string; attack: number; script: string; files: { path: string; text: string }[]; output: string }[];
};

// The run table's name for each stage kind; publication runs in another command, so the table leaves it out.
const runNames: Readonly<Record<string, string>> = {
	"melian.check": "check",
	"melian.triage": "triage",
	"melian.lens": "lens",
	"melian.adjudication": "adjudication",
	"melian.verification": "verification",
	"melian.walkthrough": "walkthrough",
};

function runModels(stage: Stage): string[] {
	const requests = stage.usage?.requests;
	if (requests === undefined) return Object.keys(stage.usage?.models ?? {});
	return [
		...new Set(
			requests.map(({ model, reasoning: { requested, providerReported } }) => {
				const level = requested === "unset" ? "" : ` ${requested}`;
				const reported =
					providerReported === undefined || providerReported === requested
						? ""
						: ` (reported ${Value.Check(thinkingLevelSchema, providerReported) ? providerReported : "unrecognised"})`;
				return `${model}${level}${reported}`;
			}),
		),
	];
}

// The model stages, whose usage a run must have measured to be complete.
const modelStages: readonly string[] = [
	"melian.verification",
	"melian.triage",
	"melian.lens",
	"melian.verification.candidate",
	"melian.walkthrough",
];

// One row from one stage, or from every verification claim. A claim an earlier run judged cost this run nothing, so
// only the claims this run judged count, and any outcome but completed among them is the row's.
function runStage(name: string, stages: readonly Stage[]): RunStage {
	const [first] = stages;
	const own = stages.filter((stage) => !stage.reused);
	const usage = own.flatMap((stage) => (stage.usage === undefined ? [] : [stage.usage.total]));
	const timed = own.filter((stage) => stage.durationMs !== undefined);
	// A lens that ran has a conversation. One with none, whose check says it was skipped or refused before its first
	// request, sent nothing. One whose check says it ran but left no conversation is an older build's record, whose usage
	// is unknown. Triage has no conversation even when it sent a request, so the rule is for lenses alone.
	const sentNothing = (stage: Stage) =>
		stage.name === "melian.lens" &&
		stage.conversation === undefined &&
		["skipped", "failed"].includes(stage.checkOutcome ?? stage.outcome);
	const unmeasured = own.some(
		(stage) =>
			modelStages.includes(stage.name) &&
			!sentNothing(stage) &&
			(stage.usage === undefined || (stage.usageIncomplete ?? 0) > 0),
	);
	const outcome =
		stages.map((stage) => stage.checkOutcome ?? stage.outcome).find((outcome) => outcome !== "completed") ??
		(own.length === 0 ? "reused" : "ran");
	return {
		name,
		models: [...new Set((own.length === 0 ? stages : own).flatMap(runModels))],
		...(timed.length === 0 ? {} : { durationMs: timed.reduce((sum, stage) => sum + stage.durationMs!, 0) }),
		...(usage.length === 0
			? {}
			: {
					tokens: usage.reduce((sum, each) => sum + each.totalTokens, 0),
					cacheRead: usage.reduce((sum, each) => sum + each.cacheRead, 0),
					cost: usage.reduce((sum, each) => sum + each.cost.total, 0),
				}),
		outcome,
		...(first!.tools === undefined ? {} : { tools: first!.tools }),
		...(first!.limits === undefined ? {} : { limits: { ...first!.limits } }),
		...(first!.ended === undefined ? {} : { ended: first!.ended }),
		...(unmeasured ? { usageIncomplete: true as const } : {}),
	};
}

/** A stretch of a review's wall clock that no span or stage covers. */
export type Untimed = { startedAt: number; endedAt: number; durationMs: number };

// A gap this long between timed work is worth naming; shorter ones are the orchestrator's own bookkeeping.
const untimedLimitMs = 1000;

function reasoningText(reasoning: RequestReasoning): string {
	const sent = reasoning.sent.map((body) => {
		if (body === "provider default") return body;
		const effort =
			(body.reasoning as { effort?: ReasoningValue } | undefined)?.effort ??
			body["output_config.effort"] ??
			body["additionalModelRequestFields.output_config.effort"] ??
			body.reasoning_effort ??
			body.reasoningEffort;
		return effort === undefined ? `sent=${JSON.stringify(body)}` : `effort=${String(effort)}`;
	});
	const mapped = reasoning.catalogMapped === null ? "provider default" : (reasoning.catalogMapped ?? "unavailable");
	return `requested=${reasoning.requested} ${sent.join(" / ") || `catalogue=${mapped}`} ${reasoning.source}${reasoning.providerReported === undefined ? "" : ` provider-reported=${reasoning.providerReported}`}`;
}

function usageText(usage: UsageSummary): string {
	return Object.entries(usage.models)
		.map(
			([model, usage]) =>
				`${model}: input=${usage.input} output=${usage.output} cache-read=${usage.cacheRead} cache-write=${usage.cacheWrite}${usage.reasoning === undefined ? "" : ` reasoning=${usage.reasoning}`}${usage.cacheWrite1h === undefined ? "" : ` cache-write-1h=${usage.cacheWrite1h}`} ${usage.totalTokens} tokens, $${usage.cost.total}`,
		)
		.join("; ");
}

function incompleteUsage(count: number | undefined): string {
	return count ? ` (usage incomplete: ${count} request(s) not measured)` : "";
}

/** The stages selected for one revision, with terminal renderings. */
export class StageTelemetry {
	readonly revision: string;
	readonly stages: readonly Stage[];
	readonly total?: UsageSummary;
	readonly usageUnavailable: readonly string[];
	readonly usageIncomplete?: number;
	readonly prepare?: PrepareRecord;
	private readonly checkStages: readonly Stage[];

	constructor(
		revision: string,
		stages: readonly Stage[],
		prepare?: PrepareRecord,
		checkStages: readonly Stage[] = [],
	) {
		this.revision = revision;
		this.stages = stages;
		this.checkStages = checkStages;
		if (prepare !== undefined) this.prepare = prepare;
		const unmeasured = stages.reduce((sum, stage) => sum + (stage.usageIncomplete ?? 0), 0);
		if (unmeasured > 0) this.usageIncomplete = unmeasured;
		const usage = new TokenUsage();
		for (const stage of stages) {
			if (stage.usage !== undefined) usage.include(stage.usage);
		}
		if (stages.some((stage) => stage.usage !== undefined)) this.total = usage.toJSON();
		this.usageUnavailable = stages
			.filter(
				(stage) =>
					["melian.triage", "melian.lens", "melian.verification.candidate", "melian.walkthrough"].includes(
						stage.name,
					) && stage.usage === undefined,
			)
			.map((stage) => stage.id);
	}

	/** Plain JSON beside a verdict, never part of its identity. */
	toJSON(): {
		revision: string;
		stages: readonly Stage[];
		total?: UsageSummary;
		usageUnavailable: readonly string[];
		usageIncomplete?: number;
		prepare?: PrepareRecord;
		untimed?: Untimed[];
	} {
		return {
			revision: this.revision,
			stages: this.stages,
			...(this.total === undefined ? {} : { total: this.total }),
			usageUnavailable: this.usageUnavailable,
			...(this.usageIncomplete === undefined ? {} : { usageIncomplete: this.usageIncomplete }),
			...(this.prepare === undefined ? {} : { prepare: this.prepare, untimed: this.untimed() }),
		};
	}

	/**
	 * What `melian review --json` and `melian telemetry --json` print: {@link toJSON}, with the ledger's run beside it,
	 * whose rows count nothing for a stage the review reused. Printed, never stored, so `toJSON` keeps its shape.
	 */
	report(): ReturnType<StageTelemetry["toJSON"]> & { run: StoredRunDetails } {
		return { ...this.toJSON(), run: this.runDetails() };
	}

	/** Model changes for a local review. */
	modelLines(): string[] {
		return modelLines(this.stages.flatMap((stage) => stage.fallback ?? []));
	}

	/**
	 * The run the ledger shows: the review's wall clock, its preparation spans as one row, each check, triage, lens,
	 * adjudication and walkthrough as a row, and every verification claim in one row.
	 */
	runDetails(): StoredRunDetails {
		const stages = [...this.stages, ...this.checkStages];
		const top = (this.prepare?.spans ?? []).filter((span) => span.parent === undefined);
		const preparation: RunStage[] =
			top.length === 0
				? []
				: [
						{
							name: "preparation",
							models: [],
							durationMs: top.reduce((sum, span) => sum + span.durationMs, 0),
							outcome: "ran",
						},
					];
		const claims = stages.filter((stage) => stage.name === "melian.verification.candidate");
		const count = claims.reduce((sum, stage) => sum + stage.subject.split(",").length, 0);
		const rows = stages.flatMap((stage): RunStage[] => {
			if (stage === claims[0]) return [runStage(`verification ${count} claims`, claims)];
			const kind = runNames[stage.name];
			if (kind === undefined) return [];
			const [subject, , level] = stage.subject.split("@");
			if (stage.name === "melian.lens")
				return [
					{
						...runStage(`lens ${subject}${stage.role === undefined ? "" : ` ${stage.role}`}`, [stage]),
						level: level!,
					},
				];
			return [runStage(stage.name === "melian.check" ? `check ${stage.subject}` : kind, [stage])];
		});
		return {
			...(this.prepare === undefined ? {} : { durationMs: this.prepare.endedAt - this.prepare.startedAt }),
			stages: [...preparation, ...rows],
		};
	}

	/** Gaps over a second in the review's wall clock, from its process start to its verdict, that nothing timed. */
	untimed(): Untimed[] {
		if (this.prepare === undefined) return [];
		const { startedAt, endedAt, spans } = this.prepare;
		const timed = [
			...spans,
			// Publication runs in another command, and a stage that started before this process resumed across a crash and
			// restart, so neither covers this review's time.
			...this.stages.filter(
				(stage) =>
					stage.name !== "melian.publication" && stage.startedAt! >= startedAt && stage.endedAt !== undefined,
			),
		].toSorted((a, b) => a.startedAt! - b.startedAt!);
		const gaps: Untimed[] = [];
		let covered = startedAt;
		const gap = (until: number) => {
			if (until - covered > untimedLimitMs)
				gaps.push({ startedAt: covered, endedAt: until, durationMs: until - covered });
		};
		for (const interval of timed) {
			gap(Math.min(interval.startedAt!, endedAt));
			covered = Math.max(covered, interval.endedAt!);
		}
		gap(endedAt);
		return gaps;
	}

	/** The recorded spend, with missing stages named as incomplete coverage. */
	spend(): string {
		if (this.total === undefined) return `Token usage unavailable${incompleteUsage(this.usageIncomplete)}`;
		const models = this.models();
		return `${this.total.total.totalTokens} tokens, $${this.total.total.cost.total}${this.usageUnavailable.length === 0 ? "" : ` (usage unavailable for ${this.usageUnavailable.length} stage${this.usageUnavailable.length === 1 ? "" : "s"})`}${incompleteUsage(this.usageIncomplete)}${models === "" ? "" : `; ${models}`}`;
	}

	/** Recorded reasoning settings, grouped by actual model. */
	models(): string {
		const requests = this.total?.requests ?? [];
		return [...new Set(requests.map((request) => request.model))]
			.map((model) =>
				visibleText(
					`${model} ${[...new Set(requests.filter((request) => request.model === model).map((request) => reasoningText(request.reasoning)))].join("; ")}`,
				),
			)
			.join("; ");
	}

	/** Up to three slowest ended intervals. */
	slowest(): string {
		const ranked = this.stages
			.filter((stage) => stage.durationMs !== undefined)
			.toSorted(
				(a, b) =>
					b.durationMs! - a.durationMs! || a.name.localeCompare(b.name) || a.subject.localeCompare(b.subject),
			)
			.slice(0, 3);
		if (ranked.length === 0) return `melian: Stage timings unavailable. Total: ${this.spend()}.\n`;
		return `melian: Slowest stages: ${ranked.map((stage) => `${visibleText(stage.name)} ${visibleText(stage.subject)} ${stage.durationMs}ms${stage.reused ? " (reused)" : stage.resumed ? " (resumed)" : ""}`).join("; ")}. Total: ${this.spend()}.\n`;
	}

	/** The full local timing view, opening with the summary line the ledger shows. */
	render(): string {
		return `Run: ${visibleText(RunDetails.from(this.runDetails()).summary())}\n${this.stages
			.map((stage) =>
				visibleText(
					[
						stage.name,
						stage.subject,
						stage.outcome,
						`start=${stage.startedAt ?? "unavailable"}`,
						`end=${stage.endedAt ?? "unavailable"}`,
						`duration=${stage.durationMs ?? "unavailable"}ms`,
						stage.modelMs === undefined ? "" : `model=${stage.modelMs}ms`,
						stage.role ?? "",
						stage.probes === undefined
							? ""
							: `probes=${stage.probes.count} probeTime=${stage.probes.milliseconds}ms probeLimit=${stage.probes.limit}ms`,
						stage.reused ? "reused" : stage.resumed ? "resumed" : "",
						stage.note,
						stage.error,
						stage.usage === undefined ? "" : usageText(stage.usage),
						(stage.usage?.requests ?? [])
							.map(
								(request) =>
									`${request.model} ${reasoningText(request.reasoning)} sent=${JSON.stringify(request.reasoning.sent)}`,
							)
							.join("; "),
						incompleteUsage(stage.usageIncomplete).trim(),
						stage.clockRegressed ? "clock regressed" : "",
					]
						.filter(Boolean)
						.join(" "),
				),
			)
			.join(
				"\n",
			)}\nTotal: ${this.spend()}.\n${this.total === undefined ? "" : `${visibleText(usageText(this.total))}\n`}${(
			this.prepare?.spans ?? []
		)
			.toSorted((a, b) => a.startedAt - b.startedAt || b.endedAt - a.endedAt)
			.map(
				(span) =>
					`${visibleText(`span ${span.name} start=${span.startedAt} end=${span.endedAt} duration=${span.durationMs}ms${span.parent === undefined ? "" : ` parent=${span.parent}`}`)}\n`,
			)
			.join("")}${this.untimed()
			.map((gap) => `untimed start=${gap.startedAt} end=${gap.endedAt} duration=${gap.durationMs}ms\n`)
			.join("")}`;
	}
}

// The head lines `read_file` delivered whole for each changed file, and those of a file's new lines once `read_diff` returned
// them all, as runs of consecutive lines; a search confers none.
function delivered(records: readonly EntryRecord[], lens: LensPolicy, reads: DiffReads): NonNullable<Stage["read"]> {
	const { revision } = lens;
	const paths = revision.files.map((file) => file.path);
	const lines = new Map<string, Set<number>>();
	for (const read of ReviewTranscript.from(records, lens.name, paths, revision.nonce).reads())
		if (read.kind === "read" && read.revision === "head" && read.cut === undefined)
			for (const line of read.lines) lines.set(read.path, (lines.get(read.path) ?? new Set()).add(line));
	const news = new Set(reads.news().map(({ path }) => path));
	for (const { path, hunks } of (lens.news ?? []).filter((file) => news.has(file.path)))
		for (const { newStart, newLines } of hunks)
			for (let line = newStart; line < newStart + newLines; line++)
				lines.set(path, (lines.get(path) ?? new Set()).add(line));
	return [...lines].map(([path, numbers]) => {
		const ranges: [number, number][] = [];
		for (const line of [...numbers].sort((a, b) => a - b)) {
			const last = ranges.at(-1);
			if (last !== undefined && last[1] + 1 === line) last[1] = line;
			else ranges.push([line, line]);
		}
		return { path, ranges };
	});
}

/**
 * Whether `stage`, a lens run, reached `path`'s whole diff: its prompt carried it, or `read_diff` returned every row of
 * it. `path` is the file's key, its head path or a deletion's base path; a renamed file's base path matches nothing.
 * A file read only in part was not reached.
 */
export function reachedWhole(stage: Pick<Stage, "shown" | "diffRead">, path: string): boolean {
	return (stage.shown?.includes(path) ?? false) || (stage.diffRead?.some((file) => file.path === path) ?? false);
}

/** Reads durable records without opening a harness or scheduler. */
export class TelemetryReader {
	private readonly storage: Storage;

	private constructor(storage: Storage) {
		this.storage = storage;
	}

	/** The caller owns and closes storage. */
	static open(storage: Storage): TelemetryReader {
		return new TelemetryReader(storage);
	}

	/**
	 * The {@link ProberRecord} behind a prober's stage, or nothing for any other stage. Telemetry leaves this text out,
	 * as the telemetry decision requires.
	 */
	async proberRecord(stage: Stage, context: Context = backgroundContext): Promise<ProberRecord | undefined> {
		if (stage.role !== "prober" || stage.conversation === undefined) return undefined;
		// A stage stores its conversation as the plain number JSON can hold.
		const scope = { kind: "conversation", conversationId: stage.conversation as ConversationId } as const;
		const probed = await this.document(ProbingDocument, scope, context);
		if (probed?.plan === undefined) return undefined;
		const probes = Object.entries(probed.probes ?? {});
		return {
			plan: structuredClone(probed.plan),
			skips: Object.entries(probed.skips ?? {}).map(([attack, reason]) => ({ attack: Number(attack), reason })),
			probes: probes.map(([id, { attack, script, files, result }]) => ({
				id,
				attack,
				script,
				files: structuredClone(files),
				output: result.output,
			})),
		};
	}

	/** The frozen run for exactly this storage-local round, absent from older rounds. */
	async runDetails(roundId: string, context: Context = backgroundContext): Promise<StoredRunDetails | undefined> {
		const scope = { kind: "conversation", conversationId: ROOT_CONVERSATION_ID } as const;
		return (await this.document(RunDetailsDocument, scope, context, roundId))?.run;
	}

	/** Stores a round's first run, and only while that round still owns every source. */
	async recordRun(
		harness: Harness,
		revision: string,
		roundId: string,
		prepare: PrepareRecord,
		context: Context = backgroundContext,
	): Promise<void> {
		const root = await harness.root(context);
		await root.commit(async (tx) => {
			const rounds = await tx.doc(RoundsDocument, root.id);
			if (rounds.current[revision] !== roundId) return;
			const round = rounds.items[roundId]!;
			if (round.verdict === undefined) return;
			const selected = (await tx.doc(ReviewIndex, root.id)).reviews[revision]?.adjudication?.task;
			if (!round.tasks.some((task) => task === selected)) return;
			const authority = (await tx.doc(ChecksDocument, root.id)).owners?.[revision];
			const checkParent =
				round.checkRun === undefined ? undefined : (JSON.parse(round.checkRun) as RunIdentity).task;
			if ((authority === undefined ? undefined : Number(authority.split(" ").at(-1))) !== checkParent) return;
			// The round's own tasks are its run, whichever process records it; only carried checks read as reused.
			const telemetry = await this.read(revision, undefined, context);
			if (!isDeepStrictEqual(telemetry.prepare, prepare)) return;
			const stored = await tx.doc(RunDetailsDocument, root.id, roundId, null);
			// A repeat review reattaches to a decided round; its reused stages must not replace the run that decided it.
			if (stored.run !== undefined) return;
			stored.run = { ...telemetry.runDetails(), roundId };
		}, context);
	}

	/**
	 * The stages of `round`'s own run, or nothing when this storage does not hold it: the round has not decided, or a
	 * later review of its revision has replaced it in the review index.
	 */
	async round(round: Round, context: Context = backgroundContext): Promise<StageTelemetry | undefined> {
		const scope = { kind: "conversation", conversationId: ROOT_CONVERSATION_ID } as const;
		const owner = (await this.document(ReviewIndex, scope, context))?.reviews[round.revisionKey()]?.adjudication
			?.task;
		if (round.stored.verdict === undefined || !round.stored.tasks.some((task) => task === owner)) return undefined;
		return this.read(round.revisionKey(), undefined, context);
	}

	/** Select the revision's stages, marking reuse against the optional call start. */
	async read(revision: string, before?: number, context: Context = backgroundContext): Promise<StageTelemetry> {
		const scope = { kind: "conversation", conversationId: ROOT_CONVERSATION_ID } as const;
		const index = await this.document(ReviewIndex, scope, context);
		const selected = index?.reviews[revision];
		const adjudication =
			selected?.adjudication === undefined
				? undefined
				: await this.storage.task(selected.adjudication.task as TaskId, context);
		const plan = (adjudication?.input as { provenance?: { plan?: StoredPlan } } | null)?.provenance?.plan;
		const decisions = await this.document(DecisionDocument, scope, context);
		const summaries = await this.document(SummaryIndex, scope, context);
		const checks = await this.document(ChecksDocument, scope, context);
		// Waves verified claims while the lens task ran; the final task asked only for what they had not settled.
		const waves = VerificationWaves.of(
			await this.document(VerificationWavesDocument, scope, context),
			revision,
			selected?.task,
		).tasks();
		const rows: Stage[] = [];
		const checkRows: Stage[] = [];
		for (const entry of Object.values(decisions?.decisions[revision] ?? {})) {
			const task = (await this.storage.task(entry.task as TaskId, context))!;
			const stage = await this.deterministic(
				task,
				"melian.triage",
				"triage",
				before,
				false,
				context,
				entry.failure === undefined ? undefined : { outcome: "failed", error: entry.failure },
			);
			const change = fallback(stage, plan, { decision: entry.decision });
			if (change) stage.fallback = change;
			rows.push(stage);
		}
		const authority = checks?.owners?.[revision];
		const { base, head } = Revision.parseKey(revision) ?? { base: revision, head: "" };
		const prefix = `${base} ${head} `;
		const parent =
			authority === undefined
				? Object.entries(checks?.tasks ?? {})
						.filter(([key]) => key.startsWith(prefix))
						.toSorted((a, b) => b[1] - a[1])[0]?.[1]
				: Number(authority.split(" ").at(-1));
		const sources = await this.document(CheckSources, scope, context, String(parent));
		const records =
			Object.entries(checks?.runs ?? {}).find(
				([key]) => key.startsWith(prefix) && key.endsWith(` ${parent}`),
			)?.[1] ?? {};
		const names = new Set([
			...Object.keys(sources?.tasks ?? {}),
			...Object.keys(records).filter((name) => (deterministicChecks as readonly string[]).includes(name)),
		]);
		for (const name of names) {
			const id = sources?.tasks[name];
			if (id === undefined) {
				rows.push({
					id: `check:${parent}:${name}`,
					task: parent!,
					name: "melian.check",
					subject: name,
					...checkOutcome(records[name]!),
					...interval(undefined, undefined),
					reused: false,
					resumed: false,
				});
				continue;
			}
			const task = (await this.storage.task(id as TaskId, context))!;
			const record =
				task.state.status === "terminal" && task.state.outcome.status === "completed"
					? (task.state.outcome.result as CheckRunRecord)
					: undefined;
			rows.push(
				await this.deterministic(
					task,
					"melian.check",
					name,
					before,
					task.owner !== parent,
					context,
					record === undefined ? undefined : checkOutcome(record),
				),
			);
		}
		for (const [id, name] of [
			[selected?.task, "melian.lens"],
			...waves.map((wave) => [wave, "melian.verification.candidate"] as const),
			[selected?.verification?.task, "melian.verification.candidate"],
			[summaries?.tasks[revision], "melian.walkthrough"],
		] as const) {
			if (id === undefined) continue;
			const task = (await this.storage.task(id as TaskId, context))!;
			let page = await this.storage.scanConversations({ ownerTaskId: task.id }, 200, undefined, context);
			for (;;) {
				for (const child of page.items) {
					const policy = (
						await this.document(LensDocument, { kind: "conversation", conversationId: child.id }, context)
					)?.lens;
					const subject =
						name === "melian.walkthrough"
							? "walkthrough"
							: name === "melian.lens"
								? `${policy!.name}@${policy!.version}@${policy!.level ?? "legacy"}`
								: policy!.claims!.map(({ id }) => id).join(",");
					rows.push(await this.conversation(task, child.id, name, subject, before, context, plan));
				}
				if (page.next === undefined) break;
				page = await this.storage.scanConversations({ ownerTaskId: task.id }, 200, page.next, context);
			}
			// A lens the task copied ran in the task that asked it, so its conversation is that task's, and cost this review nothing.
			if (name !== "melian.lens") continue;
			const copied = (task.input as { reused?: Record<string, { outcomes: Record<string, CopiedRun> }> } | null)
				?.reused;
			for (const run of Object.values(copied ?? {}).flatMap((copy) => Object.values(copy.outcomes))) {
				if (run.conversation === undefined) continue;
				const owner = (await this.storage.task(run.reused as TaskId, context))!;
				const policy = (
					await this.document(LensDocument, { kind: "conversation", conversationId: run.conversation }, context)
				)?.lens;
				const subject = `${policy!.name}@${policy!.version}@${policy!.level ?? "legacy"}`;
				const stage = await this.conversation(owner, run.conversation, name, subject, before, context, plan);
				rows.push({ ...stage, reused: true, resumed: false });
			}
		}
		if (adjudication !== undefined) {
			const task = adjudication;
			rows.push(await this.deterministic(task, "melian.adjudication", "adjudication", before, false, context));
			for (const check of (task.input as { checks?: CheckRecord[] } | null)?.checks ?? []) {
				const name = check.name.startsWith("lens.")
					? "melian.lens"
					: check.name === "verifier"
						? "melian.verification.candidate"
						: "melian.check";
				const matching = rows.filter(
					(stage) =>
						// Legacy records without a level fall back to matching the lens name and version.
						(check.level === undefined || stage.subject.split("@")[2] === check.level) &&
						stage.name === name &&
						(name === "melian.verification.candidate" ||
							(stage.subject.split("@")[0] === check.name.replace(/^lens\./, "") &&
								(name !== "melian.lens" ||
									check.version === undefined ||
									stage.subject.split("@")[1] === check.version))),
				);
				const result = checkOutcome(check);
				for (const stage of matching) if (stage.outcome !== result.outcome) stage.checkOutcome = result.outcome;
				if (matching.length === 0)
					checkRows.push({
						id: `check:${task.id}:${check.name}`,
						task: task.id,
						name: name === "melian.verification.candidate" ? "melian.verification" : name,
						subject: name === "melian.lens" ? `${check.name.slice(5)}@@${check.level}` : check.name,
						...result,
						...interval(undefined, undefined),
						reused: false,
						resumed: false,
					});
			}
		}

		let page = await this.storage.scanTasks({ kind: "melian.publish" }, 200, undefined, context);
		for (;;) {
			for (const task of page.items) {
				const input = task.input as { target?: { revision: string } };
				if (input.target?.revision !== revision) continue;
				rows.push(await this.deterministic(task, "melian.publication", "publication", before, false, context));
			}
			if (page.next === undefined) break;
			page = await this.storage.scanTasks({ kind: "melian.publish" }, 200, page.next, context);
		}
		return new StageTelemetry(
			revision,
			rows,
			await this.document(PrepareDocument, scope, context, revision),
			checkRows,
		);
	}

	private async document<T>(
		token: Doc<T>,
		scope: DocumentScope,
		context: Context,
		key?: string,
	): Promise<T | undefined> {
		const record = await this.storage.findDocument({ kind: token.definition.kind, scope, key }, "current", context);
		if (record === undefined) return undefined;
		const stored = (await this.storage.document(record.id, "current", context))!;
		if (stored.version > token.definition.version)
			throw new TelemetryError(`Cannot read newer ${token.definition.kind} version ${stored.version}`);
		return stored.version === token.definition.version
			? (stored.value as T)
			: token.definition.migrate!(stored.value, stored.version);
	}

	private async deterministic(
		task: TaskRecord,
		name: string,
		subject: string,
		before: number | undefined,
		kept: boolean,
		context: Context,
		result = outcome(task),
	): Promise<Stage> {
		const timing = await this.document(
			TimingDocument,
			{ kind: "conversation", conversationId: task.conversationId },
			context,
			String(task.id),
		);
		const startedAt =
			timing?.startedAt ??
			(typeof task.memos?.["telemetry.start"] === "number" ? task.memos["telemetry.start"] : undefined);
		const usage = await this.document(
			ModelUsageDocument,
			{ kind: "conversation", conversationId: task.conversationId },
			context,
			String(task.id),
		);
		const attempts = await this.document(
			ModelAttemptsDocument,
			{ kind: "conversation", conversationId: task.conversationId },
			context,
			String(task.id),
		);
		const unmeasured = attempts === undefined ? 0 : attempts.unmeasured;
		const faulted = result.outcome === "faulted";
		const start = timing?.legacy === true ? undefined : faulted ? task.startedAt : startedAt;
		const end = faulted ? task.endedAt : timing?.endedAt;
		return {
			id: `task:${task.id}`,
			name,
			subject,
			task: task.id,
			...result,
			...interval(start, end),
			...this.attachment(start, end, before, kept),
			...(usage?.usage === undefined ? {} : { usage: usage.usage }),
			...(unmeasured > 0 ? { usageIncomplete: unmeasured } : {}),
		};
	}

	private attachment(
		start: number | undefined,
		end: number | undefined,
		before: number | undefined,
		kept = false,
	): Pick<Stage, "reused" | "resumed"> {
		return {
			reused: kept || (before !== undefined && end !== undefined && end < before),
			resumed: before !== undefined && start !== undefined && start < before && (end === undefined || end >= before),
		};
	}

	private async conversation(
		task: TaskRecord,
		id: ConversationId,
		name: string,
		subject: string,
		before: number | undefined,
		context: Context,
		plan: StoredPlan | undefined,
	): Promise<Stage> {
		const submissions = [];
		let page = await this.storage.scanSubmissions({ conversationId: id }, 200, undefined, context);
		for (;;) {
			submissions.push(...page.items.filter((entry) => entry.type === "input"));
			if (page.next === undefined) break;
			page = await this.storage.scanSubmissions({ conversationId: id }, 200, page.next, context);
		}
		const first = submissions[0];
		const last = submissions.at(-1);
		const start = first?.entry === undefined ? undefined : await this.timestamp(first.entry, context);
		let ending: Pick<Stage, "endedAt" | "note"> = {};
		let result = outcome(task);
		if (last?.status === "done") {
			ending = await this.ending(last.answer, context);
			result = { outcome: "completed" };
		} else if (last?.status === "unanswered") {
			const entries = await this.storage.scanEntries({ conversationId: id }, 1, undefined, context);
			const latest = entries.items[0];
			ending = latest === undefined ? {} : await this.ending(latest.id, context);
			result = { outcome: "failed", ...(typeof last.detail === "string" ? { error: last.detail } : {}) };
		}
		const policy = await this.document(LensDocument, { kind: "conversation", conversationId: id }, context);
		const role = policy?.lens?.role === "verifier" ? undefined : policy?.lens?.role;
		const probing = policy?.lens?.probing;
		const probed =
			probing === undefined
				? undefined
				: ((await this.document(ProbingDocument, { kind: "conversation", conversationId: id }, context)) ?? {});
		const probes = probed === undefined ? undefined : Object.entries(probed.probes ?? {});
		if (policy?.spend?.ended !== undefined || policy?.spend?.capped !== undefined) result = { outcome: "ended" };
		if (ending.endedAt === undefined && task.state.status === "terminal" && task.state.outcome.status === "faulted") {
			ending = { endedAt: task.endedAt };
			result = outcome(task);
		}
		// A reply's wall-clock timestamp plus its monotonic duration can pass its owning task's terminal commit.
		const settled = task.endedAt;
		if (settled !== undefined && ending.endedAt !== undefined && ending.endedAt > settled)
			ending = { ...ending, endedAt: settled };
		const recorded = await this.document(
			ModelUsageDocument,
			{ kind: "conversation", conversationId: id },
			context,
			`conversation:${id}`,
		);
		const usage = await this.document(UsageDoc, { kind: "conversation", conversationId: id }, context);
		// An answer without a duration leaves the wait unknown, so the stage reports none rather than a short one.
		let modelMs: number | undefined = 0;
		let diffReads = 0;
		const records: EntryRecord[] = [];
		let entries = await this.storage.scanEntries({ conversationId: id }, 200, undefined, context);
		for (;;) {
			records.push(...entries.items);
			for (const entry of entries.items)
				for (const message of entry.model ?? [])
					if (message.role === "assistant") {
						for (const block of message.content)
							if (block.type === "toolCall" && block.name === "read_diff") diffReads++;
						modelMs =
							modelMs === undefined || message.durationMs === undefined
								? undefined
								: modelMs + message.durationMs;
					}
			if (entries.next === undefined) break;
			entries = await this.storage.scanEntries({ conversationId: id }, 200, entries.next, context);
		}
		const reads = DiffReads.of(policy?.diffRead ?? []);
		// A stored policy that names no revision gives no paths or nonce to read against.
		const read =
			name !== "melian.lens" || policy?.lens?.revision === undefined ? [] : delivered(records, policy.lens, reads);
		const diffRead = reads.whole();
		const stage: Stage = {
			id: `conversation:${id}`,
			name,
			subject,
			task: task.id,
			conversation: id,
			...result,
			...interval(start, ending.endedAt),
			...ending,
			...this.attachment(start, ending.endedAt, before),
			...(modelMs === undefined ? {} : { modelMs }),
			...(name !== "melian.lens" || policy === undefined
				? {}
				: {
						tools: policy.spend?.calls.length ?? 0,
						...(policy.lens?.limits === undefined ? {} : { limits: { ...policy.lens.limits } }),
						...(policy.spend?.ended === undefined ? {} : { ended: policy.spend.ended }),
						...(role === undefined ? {} : { role }),
						...(policy.lens?.coverage === undefined ? {} : { coverage: structuredClone(policy.lens.coverage) }),
						...(policy.lens?.shown === undefined ? {} : { shown: [...policy.lens.shown] }),
						...(read.length === 0 ? {} : { read }),
						...(diffRead.length === 0 ? {} : { diffRead }),
						...(diffReads === 0 ? {} : { diffReads }),
						...(probes === undefined
							? {}
							: { probes: proberStage(probed!, probes, probing!.timeout ?? probeLimits.timeout.default) }),
					}),
			...(usage === undefined
				? {}
				: {
						usage: {
							...new TokenUsage(usage.models).toJSON(),
							...(recorded?.requests === undefined ? {} : { requests: recorded.requests }),
						},
					}),
		};
		// A budget end can hide a later unanswered submission in the timing outcome.
		if (last?.status !== "done") return stage;
		// A background compaction can append usage after the answer, even on a model that failed earlier.
		const answer = records.find((entry) => entry.id === last.answer)?.model?.[0];
		if (answer?.role !== "assistant") return stage;
		const failed = submissions.find(
			(item) => item.status === "unanswered" && (item.reason === "model_error" || item.reason === "no_model"),
		);
		const change = fallback(stage, plan, {
			answered: `${answer.provider}/${answer.model}`,
			failure: failed === undefined ? undefined : typeof failed.detail === "string" ? failed.detail : "",
		});
		if (change) stage.fallback = change;
		return stage;
	}

	private async ending(id: EntryId, context: Context): Promise<Pick<Stage, "endedAt" | "note">> {
		const message = (await this.storage.entry(id, context))?.entry.model?.[0];
		const durationMs = message?.role === "assistant" ? message.durationMs : 0;
		return {
			endedAt: message === undefined ? undefined : message.timestamp + (durationMs ?? 0),
			...(durationMs === undefined
				? { note: "Response duration unavailable; end uses the request timestamp." }
				: {}),
		};
	}

	private async timestamp(id: EntryId, context: Context): Promise<number | undefined> {
		const entry = await this.storage.entry(id, context);
		return entry?.entry.model?.[0]?.timestamp;
	}
}

/** A stored timing shape this build cannot read. */
export class TelemetryError extends Error {
	readonly code = "unreadable";
}

// Integer keys list in ascending order. An attack skipped and then probed conclusively was probed.
function unprobedSkips(skips: Record<string, string> | undefined, probes: [string, ProbeRecord][]): number[] {
	return Object.keys(skips ?? {})
		.map(Number)
		.filter((attack) => !probes.some(([, probe]) => probe.attack === attack && probeConclusive(probe.result)));
}

// A prober's stage: its probes and how each ended, the size of the plan it was given, and the attacks it skipped.
function proberStage(
	probed: { plan?: Attack[]; skips?: Record<string, string> },
	probes: [string, ProbeRecord][],
	limit: number,
): NonNullable<Stage["probes"]> {
	return {
		count: probes.length,
		milliseconds: probes.reduce((sum, [, probe]) => sum + probe.milliseconds, 0),
		limit,
		attacks: probed.plan!.length,
		skipped: unprobedSkips(probed.skips, probes),
		runs: probes.map(([probeId, { attack, result, milliseconds }]) => ({
			id: probeId,
			attack,
			ended: probeFailed(result) ? "failed" : probeConclusive(result) ? "passed" : "inconclusive",
			exitCode: result.exitCode,
			signal: result.signal,
			timedOut: result.timedOut,
			truncated: result.truncated,
			milliseconds,
		})),
	};
}
