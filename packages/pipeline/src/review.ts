import {
	type AccountPayloadV4,
	type Changeset,
	ChangesetError,
	type CheckPayload,
	type CheckRecord,
	type ChoiceQuestion,
	ConfigError,
	type ConfigFor,
	checksOfTier,
	type Decider,
	type Decision,
	type DependencySource,
	defaultScrutinyLevel,
	describeLineage,
	EscalationRule,
	type EscalationTrigger,
	everyRecordCounts,
	Finding,
	type FindingPair,
	type FindingSource,
	GraphSnapshot,
	hasOwnRecord,
	type KeptProbe,
	Lens,
	type LensBudget,
	type LensCoverage,
	type LensLevel,
	type LensNeighbour,
	type LensRule,
	type LensTier,
	type LensToolName,
	type LevelBand,
	lensLimits,
	loadConfig,
	Manifest,
	type MelianConfig,
	type MemberClaim,
	Merge,
	type ModelReference,
	type ModelRoute,
	ModelRoutingError,
	type ProofResult,
	parseModelReference,
	type RecordEnvelope,
	RecordError,
	RecordSet,
	type RecordStore,
	type RepositorySource,
	type ReviewPlan,
	Revision,
	type RoundFacts,
	type RoutedModel,
	resolveModelForTier,
	resolveModelRoute,
	reviewPayloads,
	routeInOrder,
	type ScrutinyLevel,
	type Severity,
	SharedRecord,
	Standards,
	StandardsReading,
	type StandardsSection,
	type StoredFinding,
	TierAccount,
	type TreeConfiguration,
	triageChoices,
	triageQuestionSet,
	type Verdict,
	VerificationState,
	verificationBudget,
	visibleText,
	writtenRoute,
} from "@melian-agent/core";
import { DecisionFiles, DesignSections } from "@melian-agent/decisions";
import {
	type AdjudicationResult,
	AdjudicationTask,
	type AdjudicationTaskInput,
	adjudicationInput,
	adjudicationKey,
	type ReviewOrigin,
	readVerdict,
	VerdictDocument,
} from "./adjudication.ts";
import { AnsweredReports, type NamingDismissal } from "./answered-reports.ts";
import { type BuiltBy, builtBy, builtHere } from "./built-by.ts";
import { CallerContext, type CoverageSource } from "./callers.ts";
import { type CarriedClaim, CarriedFindings, type CarriedInput, CarriedVerdicts } from "./carried.ts";
import { blindCallers, callersWithLegacyCaveat, lightTriage, noTriage } from "./caveats.ts";
import { ChangeLenses, type OwedRow, triageFloor } from "./change-lenses.ts";
import { withChangesSince } from "./changes-since.ts";
import { type CheckRun, type CheckRunRecord, checksExtensionFor, runChecks, type WriterTrust } from "./checks.ts";
import { melianInstall } from "./code-version.ts";
import { configsFor } from "./configurations.ts";
import type { CoverageAnswer } from "./coverage-reader.ts";
import {
	DecisionDocument,
	type DecisionResult,
	type DecisionTaskInput,
	deciderOf,
	decisionExtension,
	decisionTask,
	decisionTaskName,
	readRecordedDecision,
} from "./decisions.ts";
import { DependencyReads } from "./dependency-reads.ts";
import { DiffReads, type StoredDiffRead } from "./diff-reads.ts";
import { DismissedFindings } from "./dismissed-code.ts";
import { cutDiffNote, EnclosingFunctions } from "./enclosing-functions.ts";
import { DismissError, ReviewError, type UnsharedCode } from "./errors.ts";
import { coverageVersion, TreePairs } from "./file-coverage.ts";
import {
	checkSightings,
	clearSightings,
	clearVerifications,
	FindingsDocument,
	type FindingsState,
	findingsVersion,
	overlapsSite,
	type Producer,
	producerKey,
	producerSightings,
	type Restating,
	readFindings,
	recordInheritances,
	recordRevision,
	reopenDismissals,
	type SightedFinding,
	selected,
	sharedVerdict,
	sightedBy,
	sightingIn,
	sightingsOf,
	verificationClaims,
} from "./findings.ts";
import {
	backgroundContext,
	type Context,
	type ConversationId,
	configure,
	copyJson,
	createNodeExecutionEnv,
	createRegistry,
	type DocumentReader,
	defineExtension,
	defineTask,
	type Harness,
	holdsWork,
	isContentRefusal,
	isFailoverError,
	type JsonObject,
	openHarness,
	type Registry,
	type Storage,
	type TaskId,
	type TaskRecord,
	type Tx,
	UsageDoc,
} from "./harness.ts";
import { JudgingFiles } from "./judging-files.ts";
import { proofResult, type RunAt, rerunReports } from "./kept-probes.ts";
import { handoverWording, lensRequest, type MutantLister } from "./lens-request.ts";
import { type LensCopy, lensCopies } from "./lens-reuse.ts";
import {
	budgetEnded,
	dependenciesUnread,
	diffRowsDigest,
	findingsCapped,
	findingsLowered,
	injectionPolicySection,
	LensDocument,
	type LensPolicy,
	lensListedTools,
	lensPolicyHook,
	lensReadToolsFor,
	lensSources,
	type NamedStandards,
	noChangedLines,
	provingHunk,
	type ReviewState,
	readDiff,
	readStandards,
	recordPlan,
	reportFinding,
	reportsOversized,
	reportVerdict,
	reviewFiles,
	runProbe,
	runProbeTool,
	type StoredBudgetEnd,
	skipAttack,
	unreadDiffs,
	unreadPrompt,
} from "./lens-tools.ts";
import { hasCredentials, modelsOf, type ReviewModels } from "./models.ts";
import { MutationEnumerationError, TypeScriptMutationAdapter } from "./mutation-enumeration.ts";
import { NewLines, type NewLinesFile } from "./new-lines.ts";
import { FilePolicies } from "./policy-digest.ts";
import { Probe, type ProbeSandbox, probeLimits } from "./probe.ts";
import { type ProbeTool, type ProbeToolSource, ProbeTools } from "./probe-tools.ts";
import {
	type Attack,
	answerPrompt,
	type ClaimProbe,
	carriedFindings,
	type EarlierFinding,
	headRefusal,
	type OpenProbe,
	ProbeReruns,
	type ProbesTried,
	ProbingDocument,
	type ProbingEnvironment,
	plannerContext,
	plannerInstructions,
	probeClaimKey,
	probeConclusive,
	probeFailed,
	proberInstructions,
	probesConclusive,
	probingHost,
	recordPlanPrompt,
	renderPlan,
	rerunKey,
	runHeadProbe,
} from "./probing.ts";
import { ConversationUsageRecorder } from "./reasoning.ts";
import { Predecessors } from "./restatement.ts";
import {
	attachable,
	type CallerRecord,
	finished,
	ReviewIndex,
	type ReviewIndexState,
	stillOwns,
	undecided,
} from "./review-index.ts";
import {
	checkIdentity,
	inManifestOrder,
	type LensDelivery,
	ReviewRecords,
	type VerificationOutcome,
} from "./review-records.ts";
import { RoundsDocument, RoundWriter } from "./rounds.ts";
import { closedAt, countedSightings, fingerprinted, judged, owing } from "./settled-round.ts";
import { PrepareSpans } from "./spans.ts";
import { StaticProof } from "./static-proof.ts";
import { exportedWalkthrough, SummaryTask, summarizeExtension } from "./summarize.ts";
import { ToolProvisioning } from "./tool-provisioning.ts";
import { triageRequest } from "./triage-request.ts";
import { injectionAttemptRule, otherDefectRule, quoteUntrusted, reviewNonce } from "./untrusted.ts";
import {
	candidateKey,
	leftUnjudged,
	startVerification,
	startWave,
	type VerificationCandidate,
	type VerificationInput,
	type VerificationResult,
	VerificationTask,
	verifierMissedDependency,
	waveVersion,
} from "./verification.ts";
import { verifierVersion } from "./verification-instructions.ts";
import { claimKey, VerificationWaves, VerificationWavesDocument } from "./verification-waves.ts";

// One lens as the lens task runs it, at one level: everything resolved, nothing left to look up. `key` names the lens
// with its version and level, so a run at one level never stands in for a run at another: it keys the task's children,
// attempts, and results, the review index's selection, and each request's ID. A run at `quick` carries `escalation`,
// whose `next` is the run the escalation rule moves it to, absent when the band's ceiling stops it there, or `cap`,
// when the next level's tier reaches no model.
interface LensRun {
	readonly key: string;
	readonly name: string;
	readonly version: string;
	readonly level: ScrutinyLevel;
	// The level's tier's models that were known with credentials when the review started, in routing order, each
	// fallback with the thinking level its own entry names.
	readonly route: readonly RoutedModel[];
	readonly thinking?: ModelRoute["thinking"];
	readonly verify?: boolean;
	readonly instructions: string;
	// The key of the run's request, from `lensRequest`; absent from a task an older Melian created, whose runs no review
	// copies.
	readonly request?: string;
	readonly standardsOmitted?: boolean;
	readonly standards?: readonly string[];
	// The standards the run looks up with `read_standards`; absent from a lens that names none and from an older task's.
	readonly named?: NamedStandards;
	readonly tools: readonly LensToolName[];
	readonly severities: readonly Severity[];
	readonly rules: readonly LensRule[];
	readonly budget: LensBudget;
	readonly coverage: LensCoverage;
	// The change as this lens sees it: only the files it covers, with the head's functions the call read.
	readonly prompt: string;
	// The head path of each file whose diff `prompt` carries whole: none for a lens with tools, which reads each diff
	// with `read_diff`. Set after `lensRequest` keys the run, since the prompt the key holds decides it; absent from a
	// task an older Melian created.
	readonly shown?: readonly string[];
	// The path of each changed file the prompt gives the lens to read with `read_diff`, which a reminder names once it is
	// left unread. Set as `shown` is; absent from a task an older Melian created, whose lenses get no reminder.
	readonly given?: readonly string[];
	// Each file of `given` the lens has read before, as its diff from then, with its head entry there: read_diff returns
	// that, and the run's record says it was shown the new lines alone. Absent when it is to read every diff whole.
	readonly news?: readonly NewLinesFile[];
	// Why the first call could not read the head's functions for this run, when it could not; absent from a task an
	// older Melian created, whose records carry no such note.
	readonly unread?: string;
	readonly escalation?: { readonly next?: LensRun; readonly cap?: string };
	// The band triage held the level to, as `<floor>-<ceiling>`; absent from a task an older Melian created.
	readonly band?: string;
	// A run of a level that probes. Its conversation in `children` is the planner's, which runs on `route` and records
	// the attack plan; the prober's, on `probe.route`, is created once the plan is recorded, under `<key>/prober`.
	readonly probe?: {
		readonly route: readonly RoutedModel[];
		readonly thinking?: ModelRoute["thinking"];
		readonly instructions: string;
		readonly environment: ProbingEnvironment;
		// Present when the prober runs on its level's own tier, so it answers to the policy the plan judges that level by.
		readonly onLevelTier?: true;
		// The built-in lens whose probing wording the run reads, when it is not the lens's own name: the lens's `probesAs`.
		readonly probesAs?: string;
	};
}

// The caller notes and coverage source of the call that rendered the lens instructions, kept beside them. Absent from a
// task an older Melian created, and from one a review without Enola created.
interface StoredCallers {
	readonly notes: Record<string, string[]>;
	// Why no lens saw who calls the changed code, when none did; absent from a task an older Melian created.
	readonly caveat?: string;
	readonly coverage?: CoverageSource;
}

// `escalateAt` is absent from a task an older Melian created, which escalates nothing. `reused` names, by each first
// run's key, the lenses this task copies from the completed task it replaced, which it never asks again. `code` and
// `packages` name the build that created the task, which alone runs it.
interface StoredLensTaskInput extends BuiltBy {
	readonly root: ConversationId;
	readonly revision: ReviewState;
	readonly lenses: readonly LensRun[];
	readonly escalateAt?: Severity;
	readonly callers?: StoredCallers;
	readonly reused?: Record<string, LensCopy<LensResult[string]>>;
}

class LensTaskInput {
	readonly root: ConversationId;
	readonly revision: ReviewState;
	readonly lenses: readonly LensRun[];
	readonly escalateAt?: Severity;
	readonly callers?: StoredCallers;
	readonly reused?: Record<string, LensCopy<LensResult[string]>>;
	readonly built: BuiltBy;

	constructor(
		root: ConversationId,
		revision: ReviewState,
		lenses: readonly LensRun[],
		built: BuiltBy,
		escalateAt?: Severity,
		callers?: StoredCallers,
		reused?: Record<string, LensCopy<LensResult[string]>>,
	) {
		this.root = root;
		this.revision = revision;
		this.lenses = lenses;
		this.built = built;
		if (escalateAt !== undefined) this.escalateAt = escalateAt;
		if (callers !== undefined) this.callers = callers;
		if (reused !== undefined && Object.keys(reused).length > 0) this.reused = reused;
	}

	static upgrade(input: unknown, from: number): StoredLensTaskInput {
		const stored = input as StoredLensTaskInput;
		const lenses =
			from >= 2 ? stored.lenses : (stored.lenses.map(({ level: _, ...run }) => run) as unknown as LensRun[]);
		const callers =
			from >= 5 || stored.callers === undefined ? stored.callers : callersWithLegacyCaveat(stored.callers);
		return new LensTaskInput(
			stored.root,
			stored.revision,
			lenses,
			{ code: stored.code, packages: stored.packages },
			stored.escalateAt,
			callers,
			stored.reused,
		).toJSON();
	}

	toJSON(): StoredLensTaskInput {
		return {
			root: this.root,
			revision: this.revision,
			lenses: this.lenses,
			...(this.built.code === undefined ? {} : { code: this.built.code }),
			...(this.built.packages === undefined ? {} : { packages: this.built.packages }),
			...(this.escalateAt === undefined ? {} : { escalateAt: this.escalateAt }),
			...(this.callers === undefined ? {} : { callers: this.callers }),
			...(this.reused === undefined ? {} : { reused: this.reused }),
		};
	}
}

// A lens told of `files` it had not read whose model did not finish answering, by refusing the content when `refused`.
type StoredUnheard = { files: number; refused?: true };

// A run the escalation rule moved on names why, and the key of the run it moved to, absent when its ceiling capped it.
type LensOutcome =
	| {
			readonly status: "done";
			// The model the lens finished on, after any failover; absent from an outcome an older Melian stored.
			readonly model?: string;
			// The models whose content filter refused the lens's conversation before `model` answered.
			readonly refused?: readonly string[];
			readonly budgetEnded?: StoredBudgetEnd;
			// The findings budget, when a report past it was refused.
			readonly capped?: number;
			// How many reports were refused because their text was too large to store.
			readonly oversized?: number;
			// Each finding the lens corrected to a lower severity than it first reported, in ID order.
			readonly lowered?: readonly { readonly id: string; readonly from: Severity; readonly to: Severity }[];
			// The dependencies it asked to read and could not, for a reason of the host's, such as no network; a run with
			// any is asked again rather than reused.
			readonly unread?: readonly string[];
			// The named standards it asked for and could not read, so its check is not complete.
			readonly missed?: readonly string[];
			// Set when the lens was told what it had not read and its model did not finish answering.
			readonly unheard?: StoredUnheard;
			readonly escalation?: {
				readonly trigger: EscalationTrigger;
				readonly to?: string;
				// The IDs of the findings it carried to `to`, those `to` neither restated nor refuted, and those `to` refuted.
				readonly carried?: readonly string[];
				readonly kept?: readonly string[];
				readonly refuted?: readonly string[];
			};
			readonly usage?: { models: string[]; tokens: number; cost: number };
			readonly probing?: ProbingOutcome;
			// The task that asked this run, when this task copied it rather than ask it again.
			readonly reused?: number;
	  }
	| {
			readonly status: "unanswered";
			readonly reason: string;
			// The models whose content filter refused the conversation before it failed.
			readonly refused?: readonly string[];
			readonly planner?: PlannerRefusal;
	  }
	| {
			readonly status: "exhausted";
			readonly tried: string[];
			readonly reason: string;
			// The models of `tried` whose content filter refused the conversation.
			readonly refused?: readonly string[];
			readonly planner?: PlannerRefusal;
	  };

// On a probing run that failed after its planner finished, the models that refused the planner and the one that answered.
type PlannerRefusal = { readonly refused: readonly string[]; readonly model: string };

// A conversation's end: on `done`, the model that answered, its place in the route, and the models that refused before.
type Conversed =
	| { readonly status: "done"; readonly model: string; readonly attempt: number; readonly refused?: readonly string[] }
	| Exclude<LensOutcome, { status: "done" }>;

/**
 * Why a level that probes could not probe, as one of a closed set, so a host decides and prints on it without reading
 * the reason's text, which can name a path in the head.
 */
export type ProbeGapCause =
	| "no-writer"
	| "untrusted-writer"
	| "writers-untrusted"
	| "sandbox-unavailable"
	| "tool-unavailable"
	| "tool-unverified"
	| "head-refuses"
	| "prober-tier-refused"
	| "prober-tier-unrouted"
	| "probe-refused"
	| "probe-inconclusive"
	| "no-plan";

/** One fixed sentence for each {@link ProbeGapCause}, which a host may print where the reason's text may not go. */
export const probeGapSentences: Readonly<Record<ProbeGapCause, string>> = {
	"no-writer": "the host did not say whose head this is",
	"untrusted-writer": "the head's writer is not trusted to have its code run",
	"writers-untrusted": "the base policy sets trust.writers to false",
	"sandbox-unavailable": "the probe sandbox cannot run on this machine",
	"tool-unavailable": "a pinned tool the base policy's probe.tools names could not be fetched or checked",
	"tool-unverified": "a pinned tool no longer matched the digest the review recorded, so its probe could not open",
	"head-refuses": "the head holds what a probe's tree refuses, such as a link out of the tree or too many files",
	"prober-tier-refused": "the review plan refuses the prober's tier",
	"prober-tier-unrouted": "the prober's tier reaches no model with credentials",
	"probe-refused": "a probe the prober asked for could not open, run, stop or clean up",
	"probe-inconclusive":
		"every probe the prober ran for an attack showed nothing, by timing out, being cut, being ended by a signal, ending with no record of how or exiting 125, and it did not skip the attack",
	"no-plan": "the planner's budget ended before it recorded an attack plan, so nothing was probed",
};

/** A level that probes and could not, under {@link ReviewSettings.requireProbes}: its check, level and cause. */
export interface ProbeGap {
	readonly check: string;
	readonly level: ScrutinyLevel;
	readonly cause: ProbeGapCause;
}

type ProbeGapReason = { readonly cause: ProbeGapCause; readonly reason: string };

// What a probing run's prober did: its conversation and the model it finished on, absent when the plan held no attack,
// the plan's size, the probes it ran and their time, the attacks it skipped, the failed probes it closed with why, and
// those it left with neither a skip nor a probe that showed anything. A version 7 task stored `skipped` as a count.
type ProbingOutcome = {
	readonly prober?: ConversationId;
	readonly model?: string;
	// The models whose content filter refused the prober's conversation before `model` answered.
	readonly refused?: readonly string[];
	readonly attacks: number;
	readonly probes: number;
	readonly milliseconds: number;
	readonly skipped: number | readonly number[];
	readonly unanswered: readonly number[];
	// Absent from an earlier build's outcome, which only `runStands` reads, since request keys hold the build's lens code.
	readonly left?: readonly OpenProbe[];
	// The prober conversation's own budget end. Absent from an earlier build's outcome, which then reads as unspent.
	readonly budgetEnded?: StoredBudgetEnd;
	// The findings the run reported that no probe backs, the planner's from reading; absent when there are none.
	readonly unprobed?: number;
	// Set when the planner's budget ended before it recorded a plan, so nothing was probed; an empty plan leaves it absent.
	readonly unplanned?: true;
	readonly closed?: readonly { readonly attack: number; readonly probe: string; readonly reason: string }[];
};

type StoredTrigger = { kind: "severity"; severity: Severity } | { kind: "budget"; budget: "tokens" | "tools" };

// Why a run escalated, and the IDs of the findings at or above `escalateAt` it carried to the next run.
type StoredEscalation = { trigger: StoredTrigger; carried: string[] };

// `attempts` is each run's position in its route, committed with the model change, so a resumed review continues on
// the model it had reached rather than retrying one that already failed. `escalations` names, by the key of the run
// that escalated, why it did, committed with the conversation of the run it escalated to, so a resumed review
// continues that run rather than deciding again.
type ReviewCheckpoint = {
	phase: "review";
	children: Record<string, ConversationId>;
	attempts: Record<string, number>;
	escalations?: Record<string, StoredEscalation>;
};

type LensCheckpoint = { phase: "spawn" } | ReviewCheckpoint;

// `prober` names a probing run's prober conversation whatever the run's outcome, so a finding it reported before the
// run failed still reaches its verifier with its probe.
type LensResult = Record<
	string,
	LensOutcome & { readonly conversation?: ConversationId; readonly prober?: ConversationId }
>;

// A check that asked no model names no level one answered at, which the plan gives the model it would have run on.
function unanswered({
	answeredAt: _,
	...lineage
}: NonNullable<CheckRecord["lineage"]>): NonNullable<CheckRecord["lineage"]> {
	return lineage;
}

function modelName(model: ModelReference): string {
	return `${model.provider}/${model.modelId}`;
}

// Creates one lens's conversation, owned by the lens task, and writes its policy on it.
// A conversation's model, at the level its own route entry names or else the run's, cleared when neither names one so a
// failover never keeps the level of the model it left.
function modelAt(model: RoutedModel, thinking: ModelRoute["thinking"]) {
	return {
		model: { provider: model.provider, modelId: model.modelId },
		thinkingLevel: model.thinking ?? thinking ?? null,
	};
}

async function spawnLens(tx: Tx, taskId: TaskId, input: StoredLensTaskInput, lens: LensRun): Promise<ConversationId> {
	const created = await tx.createConversation({ ownership: { kind: "task", taskId } });
	// An owned conversation starts with its owner's tools and extensions, so both are explicit. Selecting only the lens
	// extension puts its injection policy section first, ahead of the instructions.
	const tools = [
		...lens.tools.map((tool) => lensListedTools[tool]),
		...(lens.tools.length === 0 ? [] : [readDiff]),
		...(lens.named === undefined ? [] : [readStandards]),
		reportFinding,
		...(lens.probe === undefined ? [] : [recordPlan]),
	];
	// A task an older Melian created and a crash left in this phase holds only the findings budget, as a number.
	const stored = lens.budget as LensBudget | number;
	const budget = typeof stored === "number" ? { findings: stored } : stored;
	await configure(tx, created.id, {
		...modelAt(lens.route[0]!, lens.thinking),
		instructions: lens.instructions,
		tools,
		extensions: [lensExtension],
	});
	(await tx.doc(LensDocument, created.id)).lens = lensPolicy(taskId, input, lens, budget);
	return created.id;
}

// The policy a lens conversation runs under, which its tools enforce: the planner's for a run that probes.
function lensPolicy(
	taskId: TaskId,
	input: StoredLensTaskInput,
	lens: LensRun,
	budget: LensBudget,
	role?: "prober",
): LensPolicy {
	return {
		name: lens.name,
		version: lens.version,
		...(lens.probe === undefined ? {} : { role: role ?? "planner" }),
		...(role === "prober" && lens.probe !== undefined ? { probing: structuredClone(lens.probe.environment) } : {}),
		// A run of a version 1 task has no level, since its migration strips it, so its findings name the lens's version
		// alone, as the review that created it expects.
		...((lens.level as ScrutinyLevel | undefined) === undefined ? {} : { level: lens.level }),
		review: input.root,
		revision: input.revision,
		...(lens.news === undefined ? {} : { news: lens.news.map(({ file }) => structuredClone(file)) }),
		tools: [...lens.tools],
		severities: [...lens.severities],
		rules: lens.rules.map((rule) => ({ ...rule })),
		budget: budget.findings,
		task: taskId,
		limits: {
			...(budget.tokens === undefined ? {} : { tokens: budget.tokens }),
			...(budget.tools === undefined ? {} : { tools: budget.tools }),
		},
		coverage: {
			scope: lens.coverage.scope,
			paths: [...lens.coverage.paths],
			nearer: [...lens.coverage.nearer],
			...(lens.coverage.moved === undefined ? {} : { moved: [...lens.coverage.moved] }),
		},
		...(input.callers?.coverage === undefined
			? {}
			: { graph: { root: input.callers.coverage.root, parts: structuredClone(input.callers.coverage.parts) } }),
		// The prober reads the plan alone, never the change's prompt.
		...(role === "prober" || lens.shown === undefined ? {} : { shown: [...lens.shown] }),
		...(lens.named === undefined ? {} : { named: structuredClone(lens.named) }),
	};
}

// Creates a probing run's prober conversation, which reads the plan alone, and gives it a copy of the plan.
async function spawnProber(
	tx: Tx,
	taskId: TaskId,
	input: StoredLensTaskInput,
	lens: LensRun,
	plan: readonly Attack[],
): Promise<ConversationId> {
	const probe = lens.probe!;
	const created = await tx.createConversation({ ownership: { kind: "task", taskId } });
	await configure(tx, created.id, {
		...modelAt(probe.route[0]!, probe.thinking),
		instructions: probe.instructions,
		tools: [...lens.tools.map((tool) => lensListedTools[tool]), reportFinding, runProbe, skipAttack],
		extensions: [lensExtension],
	});
	(await tx.doc(LensDocument, created.id)).lens = lensPolicy(taskId, input, lens, lens.budget, "prober");
	(await tx.doc(ProbingDocument, created.id)).plan = plan.map((attack) => ({ ...attack }));
	return created.id;
}

// A crash between replacing and aborting a task leaves live work behind. Pi cannot abort inside a commit, so sweep before resume.
async function abortReplacedRuns(harness: Harness, context: Context): Promise<void> {
	const { tasks } = await harness.inspect(context);
	const live = tasks.filter((task) =>
		[LensTask.definition.name, VerificationTask.definition.name].includes(task.record.kind),
	);
	const decisions = tasks.filter(
		(task) => task.record.kind === decisionTaskName && task.record.state.status !== "terminal",
	);
	const adjudications = tasks.filter(
		(task) => task.record.kind === AdjudicationTask.definition.name && task.record.state.status !== "terminal",
	);
	if (live.length === 0 && decisions.length === 0 && adjudications.length === 0) return;
	const root = await harness.root(context);
	const index = await harness.snapshot(ReviewIndex, root.id, context);
	const waves = await harness.snapshot(VerificationWavesDocument, root.id, context);
	for (const { record } of live) {
		const input = record.input as unknown as StoredLensTaskInput;
		const entry = index?.reviews[Revision.key(input.revision)];
		// An entry with no task is one a review that selected no lens rewrote: it names no run at all.
		const replaced =
			record.kind === VerificationTask.definition.name
				? !VerificationWaves.owns(index, waves, Revision.key(input.revision), record.id)
				: entry !== undefined && entry.task !== record.id;
		// An entry an older Melian wrote names no request key, so no current selection can attach to its lens task.
		const stale =
			record.kind === LensTask.definition.name &&
			entry !== undefined &&
			entry.lenses.length > 0 &&
			entry.lenses.every((lens) => !/^[^@\s]+@[^@\s]+@[^@\s]+ request [0-9a-f]{64}$/.test(lens));
		if (replaced || stale) await harness.abortTask(record.id, context);
	}
	for (const { record } of adjudications) {
		const input = record.input as unknown as AdjudicationTaskInput;
		if (index?.reviews[Revision.key(input)]?.adjudication?.task !== record.id) {
			await harness.abortTask(record.id, context);
		}
	}
	for (const { record } of decisions) {
		const input = record.input as unknown as DecisionTaskInput;
		const named = await readRecordedDecision(
			harness,
			input.root,
			input.revision,
			input.request.questionSet.name,
			context,
		);
		// A harness opened without the decider has no definition to abort through; the task stays blocked, and unnamed.
		if (named?.task !== record.id) await harness.abortTask(record.id, context).catch(() => undefined);
	}
}

// Whether the review index names another lens task, or none, for the task's revision: a later review replaced this run.
async function superseded(
	reader: DocumentReader,
	input: StoredLensTaskInput,
	taskId: number,
	context: Context,
): Promise<boolean> {
	const entry = (await reader.snapshot(ReviewIndex, input.root, context))?.reviews[Revision.key(input.revision)];
	return entry !== undefined && entry.task !== taskId;
}

// Spawns every lens conversation in one commit, so a crash leaves all of them or none; then runs them in parallel.
// A lens the escalation rule moves to its next level gets a conversation of its own, created in the commit that
// records why, and runs there. The orchestrating conversation's model is never asked which lenses to run.
const LensTask = defineTask<StoredLensTaskInput, LensCheckpoint, LensResult>({
	name: "melian.lenses",
	// Version 2 added escalation: a run's `escalation`, the input's `escalateAt`, the checkpoint's `escalations`, and an
	// outcome's `escalation`. A version 1 task holds none of them, and runs as it did. Its runs lose their `level`, so
	// its findings name the lens's version alone, as its review's producers do, and never share a producer with a review
	// after the upgrade that runs the lens at the same level.
	// Version 3 records each run's standards paths; older runs leave them absent. Version 4 changed no stored shape.
	// Version 5 lets the input's callers name a caveat; an older input names none. Version 6 lets a run probe, with the
	// prober's conversation in the checkpoint under `<key>/prober` and what it did in the outcome's `probing`; an older
	// task's runs probe nothing. Version 7 keys each run by its request and lets the input name the lenses it copies, in
	// `reused`, with each copied outcome naming the task that asked it and each copy that task's nonce; an older task's
	// runs have no request key, so no later task copies them, and it copies none. Version 8 answers an attack only with a
	// skip or a probe that showed something, or, once a probe of it failed, with a finding on such a probe, and lists the
	// skipped attacks in the outcome's `probing.skipped`, which an older task stored as a count; an older task's input and
	// checkpoint are unchanged. Version 9 names the build that created the task, in `code` and `packages`; an older input
	// names none, so it ends aborted rather than run under another build's key. Version 10 lets each model of a run's route
	// name the thinking level it runs at; an older route names none, so each of its fallbacks runs at the run's level.
	// Version 11 lets a probing environment name the pinned tools its probes run, in `tools`; an older environment names
	// none, and its probes run as they did. The bump keeps an older build, which would run them without the tools, from
	// resuming such a task.
	// Version 12 lets an outcome count the reports refused for their size, in `oversized`, and name the findings the lens
	// corrected to a lower severity, in `lowered`; an older outcome holds neither, and its run's note says neither.
	version: 12,
	initial: () => ({ phase: "spawn" }),
	migrate: (input, checkpoint, from) => ({
		input: LensTaskInput.upgrade(input, from),
		checkpoint: checkpoint as unknown as LensCheckpoint,
	}),
	phases: {
		spawn: async (task, runtime, context) => {
			await runtime.commit(async (tx) => {
				const children: Record<string, ConversationId> = {};
				for (const lens of task.input.lenses)
					if (task.input.reused?.[lens.key] === undefined)
						children[lens.key] = await spawnLens(tx, runtime.taskId, task.input, lens);
				const attempts = Object.fromEntries(Object.keys(children).map((key) => [key, 0]));
				return { status: "running", checkpoint: { phase: "review", children, attempts } };
			}, context);
		},
		review: async (task, runtime, context) => {
			// A task another build created ends aborted, so a review on this build asks again under its own key.
			if (!builtHere("lens", task.input)) {
				await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context);
				return;
			}
			const started = task.state.checkpoint as ReviewCheckpoint;
			const { input } = task;
			const rule = input.escalateAt === undefined ? undefined : new EscalationRule(input.escalateAt);
			const revision = Revision.key(input.revision);
			// One conversation of a run on `route`, from the attempt a crash left it at under `key`. A request ID per
			// attempt: a rerun after a crash finds the attempt it had reached, settled or not. A reminder starts on the model
			// that answered, at `from`, under its own request ID and attempt count, and carries the refusals before it.
			const converse = async (
				key: string,
				route: readonly RoutedModel[],
				thinking: ModelRoute["thinking"],
				id: ConversationId,
				prompt: string,
				reminder?: { readonly requestId: string; readonly from: number; readonly refused?: readonly string[] },
			): Promise<Conversed> => {
				const child = (await runtime.conversation(id, context))!;
				const first = reminder?.from ?? 0;
				const requestOf = (attempt: number) =>
					reminder === undefined
						? `lens:${key}:${attempt}`
						: attempt === first
							? reminder.requestId
							: `${reminder.requestId}:${attempt}`;
				const counter = reminder?.requestId ?? key;
				// The models before `attempt` whose content filter refused this conversation, read from each attempt's settled
				// submission, so a resume after a crash names the refusals of attempts it did not see.
				const refusedBefore = async (attempt: number) => {
					const refused = [...(reminder?.refused ?? [])];
					await runtime.commit(async (tx) => {
						for (let at = first; at < attempt; at++) {
							const settled = await tx.submissionByRequest(id, requestOf(at));
							if (settled?.reason === "model_error" && isContentRefusal(unsettled(settled)))
								refused.push(modelName(route[at]!));
						}
						return undefined;
					}, context);
					return refused.length === 0 ? {} : { refused };
				};
				for (let attempt = started.attempts[counter] ?? first; ; attempt++) {
					// A task a later review replaced asks no model again, even when a resume restarts it.
					if (await superseded(runtime, input, runtime.taskId, context)) {
						return { status: "unanswered", reason: "a later review of this revision replaced this run" };
					}
					const content =
						attempt === first
							? prompt
							: (await holdsWork(runtime, id, context))
								? handoverWording.continue
								: handoverWording.fresh;
					const request = { type: "input", content, requestId: requestOf(attempt) } as const;
					const settled = await (await child.submit(request, context)).wait(context);
					if (settled.status === "done")
						return {
							status: "done",
							model: modelName(route[attempt]!),
							attempt,
							...(await refusedBefore(attempt)),
						};
					const reason = unsettled(settled);
					const failover =
						settled.reason === "no_model" || (settled.reason === "model_error" && isFailoverError(reason));
					if (!failover) return { status: "unanswered", reason, ...(await refusedBefore(attempt)) };
					const next = route[attempt + 1];
					if (next === undefined) {
						const tried = route.slice(0, attempt + 1).map(modelName);
						return { status: "exhausted", tried, reason, ...(await refusedBefore(attempt + 1)) };
					}
					await runtime.commit(async (tx, current) => {
						await configure(tx, id, modelAt(next, thinking));
						const checkpoint = current.state.checkpoint as ReviewCheckpoint;
						return {
							status: "running",
							checkpoint: { ...checkpoint, attempts: { ...checkpoint.attempts, [counter]: attempt + 1 } },
						};
					}, context);
				}
			};
			// One more input to a conversation that `answered`, without what its role owes, under a request ID of its own. It
			// moves along the route as the conversation did. A reminder that does not finish ends the lens, so what its
			// conversation did before it failed never stands as done. One already submitted is waited on even when no longer
			// owed, since before a crash it may have recorded what was.
			const remind = async (
				key: string,
				route: readonly RoutedModel[],
				thinking: ModelRoute["thinking"],
				id: ConversationId,
				content: string,
				requestId: string,
				which: string,
				owed: boolean,
				answered: Extract<Conversed, { status: "done" }>,
			): Promise<Conversed> => {
				let submitted = false;
				await runtime.commit(async (tx) => {
					submitted = (await tx.submissionByRequest(id, requestId)) !== undefined;
					return undefined;
				}, context);
				if (!owed && !submitted) return answered;
				const { attempt: from, refused } = answered;
				const reminded = await converse(key, route, thinking, id, content, { requestId, from, refused });
				if (reminded.status !== "unanswered") return reminded;
				return { ...reminded, reason: `${which} did not finish: ${reminded.reason}` };
			};
			// What the prober left unanswered: every open attack's number, and each failed probe behind one. A probe that failed
			// showed its attack's defect, so only a finding resting on one answers that attack, or closing every failed probe of
			// it as one that never exercised it; otherwise a probe that showed anything, or a skip, does.
			const unanswered = async (
				prober: ConversationId,
				attacks: number,
			): Promise<{ attacks: number[]; left: OpenProbe[] }> => {
				const state = (await runtime.snapshot(ProbingDocument, prober, context)) ?? {};
				const probes = Object.entries(state.probes ?? {});
				const reported = new Set(state.answered);
				const left = probes.flatMap(([id, probe]): OpenProbe[] => {
					if (!probeFailed(probe.result) || state.closed?.[id] !== undefined || reported.has(probe.attack))
						return [];
					const passed = probes.findLast(
						([, other]) =>
							other.attack === probe.attack && probeConclusive(other.result) && !probeFailed(other.result),
					)?.[0];
					return [{ probe: id, attack: probe.attack, ...(passed === undefined ? {} : { passed }) }];
				});
				const failed = new Set(left.map((each) => each.attack));
				const probed = new Set(
					probes.filter(([, probe]) => probeConclusive(probe.result)).map(([, probe]) => probe.attack),
				);
				return {
					attacks: Array.from({ length: attacks }, (_, index) => index + 1).filter(
						(attack) =>
							failed.has(attack) || (!probed.has(attack) && state.skips?.[String(attack)] === undefined),
					),
					left,
				};
			};
			// A probing run after its planner finished: the plan it recorded, then the prober's answer to it.
			// `carried` lists the findings a quick run carried, which the prober may refute with a probe that passes.
			const probe = async (
				lens: LensRun,
				planner: ConversationId,
				carried: string | undefined,
			): Promise<ProbingOutcome | Exclude<LensOutcome, { status: "done" }>> => {
				let plan = (await runtime.snapshot(ProbingDocument, planner, context))?.plan;
				if (plan === undefined) {
					// A budget is a cost control, so a planner it stopped before any plan counts with what it found, by the
					// maintainer's ruling of 2026-12-04; one that was reminded, wherever its budget then ended, did not do its job.
					let reminded = false;
					await runtime.commit(async (tx) => {
						reminded = (await tx.submissionByRequest(planner, `lens:${lens.key}:plan`)) !== undefined;
						return undefined;
					}, context);
					if (!reminded && (await budgetEnded(runtime, planner, context)) !== undefined)
						return {
							attacks: 0,
							probes: 0,
							milliseconds: 0,
							skipped: [],
							unanswered: [],
							left: [],
							unplanned: true,
						};
					return { status: "unanswered", reason: "the planner recorded no attack plan" };
				}
				const key = `${lens.key}/prober`;
				let prober = started.children[key];
				if (prober === undefined) {
					await runtime.commit(async (tx, current) => {
						// The plan as this commit reads it is the one the prober gets, or the empty one the level ends with, and a
						// reminder the planner may still be answering after a crash can no longer replace it.
						const planned = await tx.doc(ProbingDocument, planner);
						const checkpoint = current.state.checkpoint as ReviewCheckpoint;
						prober = checkpoint.children[key];
						if (prober !== undefined) return undefined;
						planned.frozen = true;
						plan = planned.plan!.map((attack) => ({ ...attack }));
						if (plan.length === 0) return undefined;
						prober = await spawnProber(tx, runtime.taskId, input, lens, plan);
						return {
							status: "running",
							checkpoint: {
								...checkpoint,
								children: { ...checkpoint.children, [key]: prober },
								attempts: { ...checkpoint.attempts, [key]: 0 },
							},
						};
					}, context);
				}
				if (plan.length === 0)
					return { attacks: 0, probes: 0, milliseconds: 0, skipped: [], unanswered: [], left: [] };
				const plain = renderPlan(plan, input.revision.nonce);
				let answered = await converse(
					key,
					lens.probe!.route,
					lens.probe!.thinking,
					prober!,
					carried === undefined ? plain : `${plain}\n\n${carried}`,
				);
				if (answered.status !== "done") return answered;
				let open = await unanswered(prober!, plan.length);
				answered = await remind(
					key,
					lens.probe!.route,
					lens.probe!.thinking,
					prober!,
					answerPrompt(
						open.left,
						open.attacks.filter((attack) => !open.left.some((each) => each.attack === attack)),
					),
					`lens:${key}:answer`,
					"the prober's reminder",
					open.attacks.length > 0 && (await budgetEnded(runtime, prober!, context)) === undefined,
					answered,
				);
				if (answered.status !== "done") return answered;
				open = await unanswered(prober!, plan.length);
				const spent = await budgetEnded(runtime, prober!, context);
				const state = (await runtime.snapshot(ProbingDocument, prober!, context)) ?? {};
				const probes = Object.values(state.probes ?? {});
				return {
					prober: prober!,
					model: answered.model,
					...(answered.refused === undefined ? {} : { refused: answered.refused }),
					attacks: plan.length,
					probes: probes.length,
					milliseconds: probes.reduce((sum, each) => sum + each.milliseconds, 0),
					// An attack skipped and then probed by a probe that showed something was probed. Integer keys list in order.
					skipped: Object.keys(state.skips ?? {})
						.map(Number)
						.filter(
							(attack) => !probes.some((probe) => probe.attack === attack && probeConclusive(probe.result)),
						),
					unanswered: open.attacks,
					left: open.left,
					...(spent === undefined ? {} : { budgetEnded: spent }),
					// skip_attack closes only a probe it read from this document, so every closed ID names a stored probe.
					closed: Object.entries(state.closed ?? {}).map(([id, reason]) => ({
						attack: state.probes![id]!.attack,
						probe: id,
						reason,
					})),
				};
			};
			// Tells a lens that ended its turn, once, which files it was given and has not read. It had finished, so only the
			// model that answered is asked, and when it does not finish, the lens stands as it was before it was told.
			const readRest = async (
				lens: LensRun,
				id: ConversationId,
				answered: Extract<Conversed, { status: "done" }>,
			): Promise<{ answered: Extract<Conversed, { status: "done" }>; unheard?: StoredUnheard }> => {
				const planner = lens.probe !== undefined;
				const document = (await runtime.snapshot(LensDocument, id, context))!;
				let { told } = document;
				if (told === undefined) {
					const plan = (await runtime.snapshot(ProbingDocument, id, context))?.plan;
					// A planner with no plan fails its level whatever it reads; a lens at its findings budget could report no defect.
					if (planner && plan === undefined) return { answered };
					if ((await sighted(lens)).length >= lens.budget.findings) return { answered };
					const files = await unreadDiffs(runtime, id, lens.given ?? [], context);
					if (files.length === 0) return { answered };
					const before = structuredClone({ files, diffRead: document.diffRead ?? [], plan: plan ?? [] });
					told = before;
					await runtime.commit(async (tx) => {
						(await tx.doc(LensDocument, id)).told = before;
						return undefined;
					}, context);
				}
				const reminded = await converse(
					lens.key,
					lens.route.slice(0, answered.attempt + 1),
					lens.thinking,
					id,
					unreadPrompt(told.files, planner, input.revision.nonce),
					{ requestId: `lens:${lens.key}:unread`, from: answered.attempt, refused: answered.refused },
				);
				if (reminded.status === "done") return { answered: reminded };
				const { files, diffRead, plan } = structuredClone(told);
				await runtime.commit(async (tx) => {
					(await tx.doc(LensDocument, id)).diffRead = diffRead;
					if (planner) (await tx.doc(ProbingDocument, id)).plan = plan;
					return undefined;
				}, context);
				const refused = isContentRefusal(reminded.reason);
				return { answered, unheard: { files: files.length, ...(refused ? { refused } : {}) } };
			};
			// One run: its conversation, and for a level that probes, its planner's then its prober's.
			const run = async (
				lens: LensRun,
				id: ConversationId,
				prompt: string,
				carried?: string,
			): Promise<LensOutcome> => {
				let planned = await converse(lens.key, lens.route, lens.thinking, id, prompt);
				if (planned.status !== "done") return planned;
				if (lens.probe !== undefined) {
					const plan = (await runtime.snapshot(ProbingDocument, id, context))?.plan;
					planned = await remind(
						lens.key,
						lens.route,
						lens.thinking,
						id,
						recordPlanPrompt(lens.probe.probesAs ?? lens.name),
						`lens:${lens.key}:plan`,
						"the planner's reminder",
						plan === undefined && (await budgetEnded(runtime, id, context)) === undefined,
						planned,
					);
					if (planned.status !== "done") return planned;
				}
				const { answered, unheard } = await readRest(lens, id, planned);
				planned = answered;
				const probed = lens.probe === undefined ? undefined : await probe(lens, id, carried);
				if (probed !== undefined && "status" in probed)
					return planned.refused === undefined
						? probed
						: { ...probed, planner: { refused: planned.refused, model: planned.model } };
				// Each finding this run reported that no probe of its prober backs: the planner's, from reading.
				const backed =
					probed?.prober === undefined
						? {}
						: ((await runtime.snapshot(ProbingDocument, probed.prober, context))?.findings ?? {});
				const unprobed =
					probed === undefined
						? 0
						: (await sighted(lens)).filter((finding) => backed[finding.id] === undefined).length;
				const conversations = [id, ...(probed?.prober === undefined ? [] : [probed.prober])];
				let ended: StoredBudgetEnd | undefined;
				let refused: number | undefined;
				const unread = new Set<string>();
				const missed = new Set<string>();
				let oversized = 0;
				const lowered: { id: string; from: Severity; to: Severity }[] = [];
				const spends: (readonly [string, { totalTokens: number; cost: { total: number } }])[] = [];
				for (const conversation of conversations) {
					oversized += await reportsOversized(runtime, conversation, context);
					// A planner reports under a source of its own, so a finding both reported is corrected in each alone.
					const planner = probed !== undefined && conversation === id;
					const source = lensSources(lens.name, lens.version, lens.level)[planner ? 1 : 0]!;
					const from = await findingsLowered(runtime, conversation, context);
					for (const finding of await sighted(lens, [source])) {
						const first = from[finding.id];
						const { severity } = finding;
						if (first !== undefined && severity > first)
							lowered.push({ id: finding.id, from: first, to: severity });
					}
					ended ??= await budgetEnded(runtime, conversation, context);
					refused ??= await findingsCapped(runtime, conversation, context);
					for (const key of await dependenciesUnread(runtime, conversation, context)) unread.add(key);
					for (const name of await dependenciesUnread(runtime, conversation, context, "missed")) missed.add(name);
					spends.push(...Object.entries((await runtime.snapshot(UsageDoc, conversation, context))?.models ?? {}));
				}
				// A refused report is the evidence a lens wanted more, and a lens told its budget stops at it without
				// asking, so a run that reached its budget counts as capped too.
				const budget = typeof lens.budget === "number" ? lens.budget : lens.budget.findings;
				const capped = refused ?? ((await sighted(lens)).length >= budget ? budget : undefined);
				const usage = {
					models: [...new Set(spends.map(([model]) => model))],
					tokens: spends.reduce((sum, [, item]) => sum + item.totalTokens, 0),
					cost: spends.reduce((sum, [, item]) => sum + item.cost.total, 0),
				};
				return {
					status: "done",
					model: planned.model,
					...(planned.refused === undefined ? {} : { refused: planned.refused }),
					usage,
					...(ended === undefined ? {} : { budgetEnded: ended }),
					...(capped === undefined ? {} : { capped }),
					...(oversized === 0 ? {} : { oversized }),
					...(lowered.length === 0 ? {} : { lowered }),
					...(probed === undefined ? {} : { probing: unprobed === 0 ? probed : { ...probed, unprobed } }),
					...(unread.size === 0 ? {} : { unread: [...unread].sort() }),
					...(missed.size === 0 ? {} : { missed: [...missed].sort() }),
					...(unheard === undefined ? {} : { unheard }),
				};
			};
			const sighted = async (lens: LensRun, sources = lensSources(lens.name, lens.version, lens.level)) => {
				const findings = await runtime.snapshot(FindingsDocument, input.root, context);
				return findings === undefined ? [] : sightedBy(findings, revision, sources);
			};
			// Why a finished run escalates, and the findings it carries to the next run, from what it reported at this
			// revision and the budget that ended it, read from durable state, so a rerun after a crash decides alike.
			const escalationOf = async (lens: LensRun, outcome: LensOutcome): Promise<StoredEscalation | undefined> => {
				if (rule === undefined || lens.escalation === undefined || outcome.status !== "done") return undefined;
				const decided = started.escalations?.[lens.key];
				if (decided !== undefined) return decided;
				const reported = await sighted(lens);
				const budget = outcome.budgetEnded?.budget;
				const trigger = rule.trigger({
					level: lens.level,
					severities: reported.map((finding) => finding.severity),
					...(budget === undefined ? {} : { budgetEnded: budget }),
				});
				if (trigger === undefined) return undefined;
				// A budget's end carries every finding, since the lens counts with all it reported, whatever triggered the escalation.
				const carried = reported
					.filter((finding) => budget !== undefined || rule.reaches(finding.severity))
					.map((finding) => finding.id);
				return { trigger: { ...trigger }, carried };
			};
			// A lens's first run, then the run the escalation rule moves it to. The escalated run is asked to confirm or
			// refute each severe finding the first reported; one it does neither stays, attributed to the first run.
			const chain = async (first: LensRun): Promise<[string, LensOutcome][]> => {
				const copied = input.reused?.[first.key];
				if (copied !== undefined) return Object.entries(copied.outcomes);
				const outcome = await run(first, started.children[first.key]!, first.prompt);
				const escalation = await escalationOf(first, outcome);
				const next = first.escalation?.next;
				if (escalation === undefined || outcome.status !== "done") return [[first.key, outcome]];
				const { trigger } = escalation;
				if (next === undefined) return [[first.key, { ...outcome, escalation: { trigger } }]];
				let child = started.children[next.key];
				if (child === undefined) {
					await runtime.commit(async (tx, current) => {
						const checkpoint = current.state.checkpoint as ReviewCheckpoint;
						child = checkpoint.children[next.key];
						if (child !== undefined) return undefined;
						child = await spawnLens(tx, runtime.taskId, input, next);
						return {
							status: "running",
							checkpoint: {
								...checkpoint,
								children: { ...checkpoint.children, [next.key]: child },
								attempts: { ...checkpoint.attempts, [next.key]: 0 },
								escalations: { ...checkpoint.escalations, [first.key]: escalation },
							},
						};
					}, context);
				}
				const carried = (await sighted(first)).filter((finding) => escalation.carried.includes(finding.id));
				const listed = carried.length === 0 ? undefined : carriedFindings(carried, input.revision.nonce);
				const prompt = listed === undefined ? next.prompt : `${next.prompt}\n\n${listed}`;
				const rerun = await run(next, child!, prompt, listed);
				// The checkpoint names the prober however the run ended, so a prober that reported and then failed still counts.
				let prober: ConversationId | undefined;
				await runtime.commit(async (_tx, current) => {
					prober = (current.state.checkpoint as ReviewCheckpoint).children[`${next.key}/prober`];
					return undefined;
				}, context);
				// A probing level's planner may neither restate nor refute a carried finding: only what its prober reported
				// stands for one, so a planner's reading never lowers a carried finding. The planner reports under a source of
				// its own, so the run's own source holds the prober's reports alone. A restatement is the same finding by its ID,
				// or by its file, rule, and overlapping lines, since a run that reported other lines of one defect hashes
				// another snippet.
				const higher = await sighted(next, lensSources(next.name, next.version, next.level).slice(0, 1));
				const restates = (finding: SightedFinding) =>
					higher.some((each) => each.id === finding.id || overlapsSite(each, finding));
				const restated = new Set(carried.filter(restates).map((finding) => finding.id));
				const refuting = [child!, ...(prober === undefined ? [] : [prober])];
				const reported: string[] = [];
				for (const conversation of refuting)
					reported.push(...((await runtime.snapshot(LensDocument, conversation, context))?.spend?.refuted ?? []));
				const refuted = reported.filter((id) => escalation.carried.includes(id) && !restated.has(id));
				const kept = escalation.carried.filter((id) => !restated.has(id) && !refuted.includes(id));
				const moved = { trigger, to: next.key, carried: escalation.carried, kept, refuted };
				return [
					[first.key, { ...outcome, escalation: moved }],
					[next.key, rerun],
				];
			};
			// Each lens's end is recorded as it happens, so the review can verify its claims while slower lenses run. Only
			// while the index names this task: a replaced run's ends start nothing.
			const chains = await Promise.all(
				input.lenses.map(async (first) => {
					const ended = await chain(first);
					await runtime.commit(async (tx, current) => {
						if ((await tx.doc(ReviewIndex, input.root)).reviews[revision]?.task !== runtime.taskId)
							return undefined;
						const { children } = current.state.checkpoint as ReviewCheckpoint;
						const entry = await VerificationWaves.open(tx, input.root, revision, runtime.taskId);
						for (const [key, outcome] of ended)
							entry.ended[key] = {
								...outcome,
								...(children[key] === undefined ? {} : { conversation: children[key] }),
							} as unknown as JsonObject;
						return undefined;
					}, context);
					return ended;
				}),
			);
			await runtime.commit(async (tx) => {
				const checkpoint = (await tx.task(runtime.taskId))!.state.checkpoint as ReviewCheckpoint;
				const result = Object.fromEntries(
					chains.flat().map(([key, outcome]) => {
						const prober = checkpoint.children[`${key}/prober`];
						return [
							key,
							{
								...outcome,
								// A copied run keeps the conversation of the task that asked it.
								...(checkpoint.children[key] === undefined ? {} : { conversation: checkpoint.children[key] }),
								...(prober === undefined ? {} : { prober }),
							},
						];
					}),
				);
				return { status: "terminal", outcome: { status: "completed", result } };
			}, context);
		},
	},
	abort: async (_task, runtime, context) => {
		await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context);
	},
});

/**
 * The extension a review harness needs, with probes run under `sandbox`, sandbox-runtime when absent: the lens task, the
 * lens tools, `report_finding`, the probing level's tools, the hook that holds each lens to its policy, and the
 * verification and adjudication tasks.
 */
export function createLensExtension(
	sandbox?: ProbeSandbox,
	dependencies?: readonly DependencySource[],
	tools?: ProbeToolSource,
	toolEnvironment?: NodeJS.ProcessEnv,
) {
	const listed =
		dependencies === undefined
			? lensListedTools
			: { ...lensListedTools, ...lensReadToolsFor(new DependencyReads(dependencies)) };
	return defineExtension({
		name: "melian.lenses",
		tools: [
			...Object.values(listed),
			readDiff,
			readStandards,
			reportFinding,
			reportVerdict,
			recordPlan,
			sandbox === undefined && tools === undefined && toolEnvironment === undefined
				? runProbe
				: runProbeTool(sandbox, tools, toolEnvironment),
			skipAttack,
		],
		sections: [injectionPolicySection],
		hooks: [lensPolicyHook],
		tasks: [LensTask, VerificationTask, AdjudicationTask, probeRerunTask(sandbox, tools, toolEnvironment)],
	});
}

/**
 * The extension a review harness needs, with probes under sandbox-runtime. {@link ReviewHarness} installs it; a host
 * building its own registry installs it there.
 */
export const lensExtension = createLensExtension();

/**
 * A registry holding the lens extension, with probes under sandbox-runtime, the sandbox a review over a harness built
 * from it checks and reruns probes under. {@link ReviewHarness} takes another.
 */
export function createReviewRegistry(): Registry {
	return reviewRegistry();
}

function reviewRegistry(
	sandbox?: ProbeSandbox,
	dependencies?: readonly DependencySource[],
	tools?: ProbeToolSource,
	toolEnvironment?: NodeJS.ProcessEnv,
): Registry {
	const registry = createRegistry();
	registry.install(
		sandbox === undefined && dependencies === undefined && tools === undefined && toolEnvironment === undefined
			? lensExtension
			: createLensExtension(sandbox, dependencies, tools, toolEnvironment),
	);
	registry.install(summarizeExtension);
	return registry;
}

/** What {@link ReviewHarness.open} installs beside the lens extension. */
export interface ReviewHarnessOptions {
	readonly retry?: boolean;
	readonly checkout?: string;
	/** The host's environment, whose GitHub token the checks download pinned tools with. Without it, they send none. */
	readonly environment?: NodeJS.ProcessEnv;
	/** The decider triage asks, installed as `decisionExtension`; without it, every lens runs at its default level. */
	readonly decider?: Decider;
	/**
	 * Every provider `decider` may ask, which {@link ReviewHarness.resumedProviders} names for a live decision task this
	 * decider runs. Without it, a decision task names the provider of the model its decider's name ends with.
	 */
	readonly deciderProviders?: readonly string[];
	/** The sandbox probes run under, sandbox-runtime when absent; a test passes its own. */
	readonly probeSandbox?: ProbeSandbox;
	/** Where probes read the pinned tools the base policy names, Melian's own tool cache when absent; a test passes its own. */
	readonly probeTools?: ProbeToolSource;
	/** The sources lens tools read dependencies through, none when absent; the CLI passes npm's. */
	readonly dependencySources?: readonly DependencySource[];
}

/**
 * A durable harness that runs reviews over one changeset's storage, with {@link lensExtension} installed. Pass this
 * wrapper to `reviewChangeset` for automatic checks, and its `harness` to `runChecks` and `readVerdict`. Closing it
 * closes the storage.
 */
export class ReviewHarness {
	/** Pi's harness, which the review functions take. */
	readonly harness: Harness;
	/** Whether this harness holds the checks extension and an execution environment. */
	readonly checksAvailable: boolean;
	/** The sandbox its probes run under, when it is not sandbox-runtime. */
	readonly probeSandbox: ProbeSandbox | undefined;
	/** Where its probes read pinned tools, when it is not Melian's own tool cache. */
	readonly probeTools: ProbeToolSource | undefined;
	readonly #decider: { readonly name: string; readonly providers: readonly string[] } | undefined;
	readonly #toolEnvironment: NodeJS.ProcessEnv | undefined;

	private constructor(
		harness: Harness,
		checksAvailable: boolean,
		probeSandbox: ProbeSandbox | undefined,
		probeTools: ProbeToolSource | undefined,
		decider: { readonly name: string; readonly providers: readonly string[] } | undefined,
		toolEnvironment: NodeJS.ProcessEnv | undefined,
	) {
		this.harness = harness;
		this.checksAvailable = checksAvailable;
		this.probeSandbox = probeSandbox;
		this.probeTools = probeTools;
		this.#decider = decider;
		this.#toolEnvironment = toolEnvironment;
	}

	/**
	 * Where its probes read pinned tools for a review of `repoRoot`: the source it was given, or Melian's own tool cache,
	 * which downloads with the host's GitHub token and sees nothing else of its environment.
	 */
	async probeToolSource(repoRoot: string): Promise<ProbeToolSource> {
		return this.probeTools ?? (await ToolProvisioning.open(repoRoot, { env: this.#toolEnvironment }));
	}

	/**
	 * Opens one over `storage`, with models from `models`. Pass `retry: false` to fail a model request at once rather
	 * than retry it with backoff, as tests and scripted evals do. Pass `checkout`, the repository's working directory, to
	 * run the deterministic checks too: it installs `checksExtension` and a Node execution environment there, which
	 * `runChecks` needs for the static tools. Pass `decider` to triage through it: it installs `decisionExtension`, and
	 * `reviewChangeset` then takes the same decider. A failed open closes `storage`.
	 */
	static async open(
		storage: Storage,
		models: ReviewModels,
		options: ReviewHarnessOptions = {},
		context: Context = backgroundContext,
	): Promise<ReviewHarness> {
		const settings = options.retry === false ? { settings: { retry: { enabled: false } } } : {};
		const { checkout, decider, probeSandbox, probeTools, dependencySources, environment } = options;
		// Only the variables the tool cache downloads with, so no other host variable can reach a probe or a record.
		const toolEnvironment =
			environment === undefined
				? undefined
				: { GITHUB_TOKEN: environment.GITHUB_TOKEN, GH_TOKEN: environment.GH_TOKEN };
		const registry = reviewRegistry(probeSandbox, dependencySources, probeTools, toolEnvironment);
		if (checkout !== undefined) registry.install(checksExtensionFor(options.environment ?? {}));
		if (decider !== undefined) registry.install(decisionExtension(decider));
		const env = checkout === undefined ? {} : { env: () => createNodeExecutionEnv(checkout) };
		const recorder = new ConversationUsageRecorder(storage);
		const harness = await openHarness(
			storage,
			{ models: recorder.models(modelsOf(models)), registry, ...env, ...settings },
			context,
		).catch(async (error: unknown) => {
			// Pi closes the storage only once it has built a harness; an open refused before that leaves it to us.
			await storage.close(backgroundContext).catch(() => undefined);
			throw error;
		});
		recorder.attach(harness);
		await abortReplacedRuns(harness, context);
		// A walkthrough never outlives its process: a review resolves its light route only later, and any wait before that
		// would resume one on the old route. The summariser creates its own task.
		for (const { record } of (await harness.inspect(context)).tasks)
			if (record.kind === SummaryTask.definition.name) await harness.abortTask(record.id, context);
		const asks =
			decider === undefined || options.deciderProviders === undefined
				? undefined
				: { name: decider.name, providers: options.deciderProviders };
		return new ReviewHarness(harness, checkout !== undefined, probeSandbox, probeTools, asks, toolEnvironment);
	}

	/**
	 * Providers a live model task can still call when the harness resumes. A lens or verifier route counts from the
	 * attempt its checkpoint reached, so a provider it already failed over from stays locked; a lens run whose escalation
	 * is decided is finished, and an escalation run counts only when the task escalates.
	 */
	async resumedProviders(context: Context = backgroundContext): Promise<string[]> {
		const { tasks } = await this.harness.inspect(context);
		const providers = tasks.flatMap(({ record }) => {
			if (!resumesHere(record)) return [];
			const checkpoint = (record.state as { checkpoint?: unknown }).checkpoint;
			if (record.kind === LensTask.definition.name) {
				const input = record.input as unknown as StoredLensTaskInput;
				const started =
					(checkpoint as LensCheckpoint | undefined)?.phase === "review"
						? (checkpoint as ReviewCheckpoint)
						: undefined;
				// A probing run's prober counts too, from its own attempt. A reminder's counter, once it has one, is where its
				// conversation is, since the conversation it follows has finished.
				const from = (key: string, reminder: string) =>
					started?.attempts[`lens:${key}:${reminder}`] ?? started?.attempts[key] ?? 0;
				const remaining = (run: LensRun) => [
					...run.route.slice(from(run.key, "plan")),
					...(run.probe?.route.slice(from(`${run.key}/prober`, "answer")) ?? []),
				];
				// A copied lens asks no model.
				return input.lenses.flatMap((first) => {
					if (input.reused?.[first.key] !== undefined) return [];
					const next = input.escalateAt === undefined ? undefined : first.escalation?.next;
					const finished = started?.escalations?.[first.key] !== undefined;
					return [...(finished ? [] : remaining(first)), ...(next === undefined ? [] : remaining(next))].map(
						(model) => model.provider,
					);
				});
			}
			if (record.kind === VerificationTask.definition.name) {
				const input = record.input as unknown as VerificationInput;
				const attempts = (checkpoint as { attempts?: Record<string, number> } | undefined)?.attempts;
				// A reused candidate has no conversation, so the task never calls its route.
				const asked = input.candidates.filter((candidate) => input.reused?.[candidate.key] === undefined);
				return asked.flatMap((candidate) =>
					candidate.route.slice(attempts?.[candidate.key] ?? 0).map((model) => model.provider),
				);
			}
			if (record.kind === decisionTaskName) {
				const { name } = deciderOf(record.input as unknown as DecisionTaskInput);
				// The task asks this harness's decider only when it names it, and then may reach any model of its route.
				if (name === this.#decider?.name) return this.#decider.providers;
				return /^llm-fallback:([^/]+)\//.exec(name)?.slice(1) ?? [];
			}
			return [];
		});
		return [...new Set(providers)];
	}

	/** Whether a live task may ask a model when the harness resumes. */
	async resumesModels(context: Context = backgroundContext): Promise<boolean> {
		const { tasks } = await this.harness.inspect(context);
		return tasks.some(({ record }) => resumesHere(record));
	}

	/** Closes the harness and its storage. Idempotent. */
	close(context: Context = backgroundContext): Promise<void> {
		return this.harness.close(context);
	}
}

// A model task resumes only on the build that created it; any other ends aborted before it asks a model, so its route
// unlocks no credential.
function resumesHere(record: { kind: string; input: unknown }): boolean {
	const producer = {
		[LensTask.definition.name]: "lens",
		[VerificationTask.definition.name]: "verifier",
		[decisionTaskName]: "triage",
	}[record.kind];
	return producer !== undefined && builtHere(producer, record.input as BuiltBy);
}

/** Opens a {@link ReviewHarness} over `storage`, as {@link ReviewHarness.open} does. */
export function openReviewHarness(
	storage: Storage,
	models: ReviewModels,
	options: ReviewHarnessOptions = {},
	context: Context = backgroundContext,
): Promise<ReviewHarness> {
	return ReviewHarness.open(storage, models, options, context);
}

const maxPromptBytes = 200 * 1024;

const newLinesNote =
	'You have read the files marked "since you last read it" at an earlier version. For those, read_diff returns only the lines changed since, and a file counts as read once you have been returned all of them. Whatever else you need is yours to open: set whole on read_diff for a file\'s full diff against the base, or read any lines with read_file.';

interface ChangePromptOptions {
	readonly tools?: boolean;
	readonly functions?: EnclosingFunctions;
	// The files the reader has read before, and the head's functions around what is new in them.
	readonly news?: {
		readonly files: readonly NewLinesFile[];
		readonly functions: readonly { readonly functions: EnclosingFunctions; readonly paths: readonly string[] }[];
	};
}

/**
 * The input a lens receives: the revision, the files it changes, and its zero-context diff, bounded. Everything from
 * the head enters inside `quoteUntrusted` boundaries carrying the review's `nonce`: the file list as one listing, and
 * each file's diff as its own block whose first line is the file's path and status, so a changed line cannot pose as
 * another file's header. Paths are escaped with core's `visibleText`, so a newline in one cannot forge a line.
 */
export class ChangePrompt {
	readonly changeset: Changeset;
	readonly nonce: string;

	constructor(changeset: Changeset, nonce: string) {
		this.changeset = changeset;
		this.nonce = nonce;
	}

	/**
	 * The prompt, limited to the files `only` names when given, matching a renamed file by its old path or its new one.
	 * For a reader with tools it lists the files with their counts and quotes no diff, which the reader reads with
	 * `read_diff`. With `tools: false`, for a reader with no tools such as a decider, it quotes the diff.
	 */
	render(only?: readonly string[], options: ChangePromptOptions = {}): string {
		return this.renderInput(only, options).text;
	}

	/**
	 * The bounded prompt, whether its size limit omitted any file's diff, and the head path of each file whose diff it
	 * carried whole: none for a reader with tools, whose prompt quotes no diff. `given` is the path of each file such a
	 * reader is given to read with `read_diff`, none for a reader without tools.
	 */
	renderInput(
		only?: readonly string[],
		options: ChangePromptOptions = {},
	): {
		readonly text: string;
		readonly cut: boolean;
		readonly shown: readonly string[];
		readonly given: readonly string[];
	} {
		const { nonce } = this;
		const { base, head } = this.changeset.revision;
		const files = this.changeset.revision.files.filter(
			(file) =>
				only === undefined ||
				only.includes(file.path) ||
				(file.oldPath !== undefined && only.includes(file.oldPath)),
		);
		const named = (file: (typeof files)[number]) =>
			`${file.oldPath === undefined ? "" : `${visibleText(file.oldPath)} -> `}${visibleText(file.path)}`;
		const news = new Map(options.news?.files.map(({ file }) => [file.path, file]));
		const functions = () =>
			options.functions === undefined
				? []
				: EnclosingFunctions.joined([
						{
							functions: options.functions,
							paths: files.map((file) => file.path).filter((path) => !news.has(path)),
						},
						...(options.news?.functions ?? []),
					]).blocks(undefined, nonce);
		// A file on one side alone shows its mode only when it is not a plain file's, so an empty executable is told apart.
		const mode = ({ oldMode, newMode }: (typeof files)[number]) =>
			oldMode === newMode
				? ""
				: oldMode === undefined || newMode === undefined
					? (oldMode ?? newMode) === "100644"
						? ""
						: ` mode ${oldMode ?? newMode}`
					: ` mode ${oldMode} -> ${newMode}`;
		const listed = (file: (typeof files)[number]) => `${file.status} ${named(file)}${mode(file)}`;
		if (options.tools !== false) {
			const count = (rows: readonly string[]) =>
				`+${rows.filter((row) => row.startsWith("+")).length} -${rows.filter((row) => row.startsWith("-")).length}`;
			const counted = (file: (typeof files)[number]) => {
				const since = news.get(file.path);
				const rows = file.hunks.flatMap((hunk) => hunk.text.split("\n"));
				return `${listed(file)} ${count(rows)}${since === undefined ? "" : `, and since you last read it ${count(since.hunks.flatMap((hunk) => (hunk.rows ?? hunk.changes ?? "").split("\n")))}`}`;
			};
			const text = [
				`Review the change from ${base.slice(0, 12)} to ${head.slice(0, 12)}.`,
				"",
				"Files changed, each with its count of added and removed lines, and its modes when they changed:",
				quoteUntrusted("listing", files.map(counted).join("\n"), nonce),
				"",
				"This prompt quotes no diff. Read each file's diff with read_diff before judging it, naming several files a call: a file counts as read only once its whole diff has been returned, and a file whose diff you have not read counts as not reviewed by you. The diff has no context lines; read the head revision with read_file for the code around each hunk.",
				...(news.size === 0 ? [] : [newLinesNote]),
			].join("\n");
			return {
				text: [text, ...functions()].join("\n\n"),
				cut: false,
				shown: [],
				given: files.map(({ path }) => path),
			};
		}
		const header = [
			`Review the change from ${base.slice(0, 12)} to ${head.slice(0, 12)}.`,
			"",
			"Files changed:",
			quoteUntrusted("listing", files.map(listed).join("\n"), nonce),
			"",
			"Each file's diff follows in its own block, whose first line names the file. The diff has no context lines.",
		].join("\n");
		const parts = [header];
		let size = Buffer.byteLength(header);
		let cut = false;
		const shown: string[] = [];
		for (const file of files) {
			const hunks = file.binary
				? ["(binary)"]
				: file.hunks.length === 0
					? [noChangedLines[file.status]]
					: file.hunks.map((hunk) => `${hunk.header}\n${hunk.text}`);
			const part = quoteUntrusted("diff", [`${named(file)} (${file.status})`, ...hunks].join("\n"), nonce);
			size += Buffer.byteLength(part);
			if (size > maxPromptBytes) {
				cut = true;
				parts.push("[The diff continues; the remaining files are omitted.]");
				break;
			}
			parts.push(part);
			shown.push(file.path);
		}
		// The functions follow the diff, past its limit, so a cut diff never costs a function, and a function never a hunk.
		if (cut && options.functions !== undefined) parts.push(cutDiffNote);
		if (!cut) parts.push(...functions());
		return { text: parts.join("\n\n"), cut, shown, given: [] };
	}
}

// A model tier's route as a review can run it: the tier's model and fallbacks that the collection knows and holds
// credentials for, in routing order, at the level they run at, or why there are none.
type TierRoute =
	| { readonly route: RoutedModel[]; readonly thinking?: ModelRoute["thinking"] }
	| { readonly unrouted: string };

async function routeOf(level: LevelRoute, review: ReviewModels): Promise<TierRoute> {
	const models = modelsOf(review);
	let route: ReturnType<typeof resolveModelRoute>;
	try {
		route = resolveModelRoute(level.route, level.tier, level.at, level.noun);
	} catch (error) {
		if (error instanceof ModelRoutingError) return { unrouted: error.message };
		throw error;
	}
	const available: RoutedModel[] = [];
	for (const candidate of [route.model, ...route.fallbacks]) {
		if (models.getModel(candidate.provider, candidate.modelId) === undefined) continue;
		if (await hasCredentials(review, candidate.provider)) available.push(candidate);
	}
	if (available.length > 0) return routeInOrder(available, level.route?.thinking);
	const tried = [route.model, ...route.fallbacks].map(modelName).join(", ");
	return { unrouted: `none of ${tried} is known with credentials` };
}

// The route one level of a lens runs on, keyed so that levels sharing a route resolve it once: the lens's own route
// where it names one, as the plan resolved it for that level, or else its tier's. `on` names it in a message, and
// `refused` says the plan refuses the level there.
class LevelRoute {
	readonly key: string;
	readonly on: string;
	readonly tier: string;
	readonly at: string;
	readonly noun: string;
	readonly route: ModelRoute | undefined;
	readonly refused: boolean;

	private constructor(fields: Omit<LevelRoute, never>) {
		this.key = fields.key;
		this.on = fields.on;
		this.tier = fields.tier;
		this.at = fields.at;
		this.noun = fields.noun;
		this.route = fields.route;
		this.refused = fields.refused;
	}

	static of(lens: Lens, level: ScrutinyLevel, config: MelianConfig, plan: ReviewPlan | undefined): LevelRoute {
		const at = `lenses.${lens.name}.route`;
		const planned = plan?.lensRoute(lens.name, lens.scope, level);
		if (plan !== undefined && planned !== undefined) {
			const models = planned.status === "routed" || planned.status === "uncredentialed" ? planned.models : [];
			return new LevelRoute({
				key: `${at} ${lens.scope} ${level}`,
				on: at,
				tier: at,
				at,
				noun: at,
				route: writtenRoute(routeInOrder(models, planned.thinking)),
				refused: plan.judge(lens.name, level, undefined, lens.scope).refusal !== undefined,
			});
		}
		const own = Object.hasOwn(config.lenses, lens.name) ? config.lenses[lens.name]!.route : undefined;
		if (plan === undefined && own !== undefined) {
			return new LevelRoute({
				key: `${at} ${lens.scope}`,
				on: at,
				tier: at,
				at,
				noun: at,
				route: own,
				refused: false,
			});
		}
		return LevelRoute.ofTier(lens.level(level).tier, config, plan);
	}

	static ofTier(tier: LensTier, config: MelianConfig, plan: ReviewPlan | undefined): LevelRoute {
		return new LevelRoute({
			key: tier,
			on: tier,
			tier,
			at: `models.${tier}`,
			noun: `the ${tier} tier`,
			route: config.models[tier],
			refused: plan?.refusal(tier) !== undefined,
		});
	}
}

// Why a lens that reads functions got none in its prompt: it reads them with read_file, as its instructions say.
function unreadFunctions(reason: string): string {
	return `the head's functions could not be read (${reason}), so it read them with read_file`;
}

// The error for a lens that has no level it may run at, with `why` from `lens.unrunnable`.
function noLevel(name: string, band: LevelBand, why: string): ReviewError {
	return new ReviewError(
		"noAvailableModel",
		`lens ${name} may run from ${band.floor} to ${band.ceiling}, and no level there can run: ${why}. Route the tier in melian.local.yaml, log in with pi, or set the provider's API key`,
		{ lenses: [name] },
	);
}

// The options as the plan shapes them: each tier routed as the plan resolved it, and the host's records of lenses left
// out, which the lens step owns. The plan refuses a lens later, for the tier of the level triage chose for it.
function planned(options: ReviewOptions): ReviewOptions {
	const checks = (options.checks ?? []).filter((check) => !check.name.startsWith("lens."));
	const { plan } = options;
	if (plan === undefined) return { ...options, checkRun: undefined, checks };
	return { ...options, checkRun: undefined, config: { ...options.config, models: plan.routes() }, checks };
}

// The models a run's check is judged by: the one it finished on, and its prober's when the prober answers to the level's
// own tier, as its planner does. A prober on a tier of its own is not yet judged, by the prober-tier lineage limit.
function judgedModels(
	outcome: { readonly model?: string; readonly probing?: { readonly model?: string } },
	probe: LensRun["probe"],
): string[] {
	const prober = probe?.onLevelTier === true ? outcome.probing?.model : undefined;
	return [outcome.model, prober].filter((model) => model !== undefined);
}

/**
 * Whether a finished run may stand for its lens in a later review, by copy, by attachment or past `--rerun`. Two halves:
 * the record it gives reads ran, on models the plan accepts, and every probe its prober tried, `tried`, ended
 * conclusively. A run whose record reads ended or failed, for any reason the record knows, or that holds a probe that
 * says nothing, is asked again.
 */
export function runStands(
	run: LensRun,
	outcome: LensOutcome | undefined,
	refused: (key: string, model: string) => boolean,
	tried: ProbesTried | undefined,
): boolean {
	const record = lensRecord(run, outcome, true, [], []);
	if (record.status !== "ran" || !probesConclusive(tried)) return false;
	// A run that stopped short counts for its own review but never for a later one. An attack its prober never reached
	// is one its own budget stopped, which the record carries as `budgetEnded`.
	if (record.budgetEnded !== undefined || record.capped !== undefined) return false;
	// Only a done outcome's record reads ran.
	const done = outcome as Extract<LensOutcome, { status: "done" }>;
	if (done.unread !== undefined && done.unread.length > 0) return false;
	if (done.unheard !== undefined) return false;
	return !judgedModels(done, run.probe).some((model) => refused(run.key, model));
}

// Each lens that finished, by name, to the scope of each variant that ran and the model it finished on, so its lineage
// names the model that ran.
function ranOn(
	lenses: readonly LensRun[],
	result: LensResult | undefined,
): Map<string, { scope: string; version: string; level: ScrutinyLevel; model: string }[]> {
	const ran = new Map<string, { scope: string; version: string; level: ScrutinyLevel; model: string }[]>();
	for (const lens of lenses) {
		const outcome = result?.[lens.key];
		if (outcome?.status !== "done" || outcome.model === undefined) continue;
		// A prober on its level's own tier answers to the policy the plan judges that level by, as its planner does, so a
		// preference that moved the lens cannot carry the prober onto a model the committed tier refuses.
		ran.set(lens.name, [
			...(ran.get(lens.name) ?? []),
			...judgedModels(outcome, lens.probe).map((model) => ({
				scope: lens.coverage.scope,
				version: lens.version,
				level: lens.level,
				model,
			})),
		]);
	}
	return ran;
}

/**
 * What {@link reviewChangeset} reviews, and with what. Raw harnesses must supply check records: a run of checks the
 * host made upfront, whose records, identity and request travel together, or bare records. Distinct runs mint rounds
 * even when their records match, and each check's shared record is keyed by its own run's request.
 */
export type ReviewOptions = ReviewSettings &
	(
		| { readonly harness: ReviewHarness; readonly checks?: readonly CheckRecord[]; readonly checkRun?: never }
		| { readonly harness: Harness; readonly checks: readonly CheckRecord[]; readonly checkRun?: never }
		| { readonly harness: ReviewHarness; readonly checkRun: CheckRun; readonly checks?: never }
		| { readonly harness: Harness; readonly checkRun: CheckRun; readonly checks?: never }
	);

interface ReviewSettings {
	readonly changeset: Changeset;
	readonly config: MelianConfig;
	/** Precomputed advisory callers; the host opens them after deterministic graph checks. */
	readonly callers?: CallerContext;
	/** The lenses that may run; configuration and the changed paths select among them. */
	readonly lenses: readonly Lens[];
	/** Chains for changed paths, or flat sections shared by every lens for older callers. */
	readonly standards: Standards | readonly StandardsSection[];
	/** The collection the harness was opened with, used to pick each tier's first model with credentials. */
	readonly models: ReviewModels;
	/**
	 * The decider triage asks, which the harness must hold as `decisionExtension`, as `ReviewHarness.open` installs it.
	 * Without it, every lens runs at its default level within its band.
	 */
	readonly decider?: Decider;
	/** Why the host has no decider for this review, noted on each lens's record; ignored with a decider. */
	readonly triageSkipped?: string;
	/**
	 * The review plan the host resolved. Its routes replace `config`'s; a lens on a tier it refuses records `failed`
	 * without running; a lens on a route off the committed one records that lineage; and the verdict's provenance
	 * keeps the plan. Without it, `config`'s routes apply as written.
	 */
	readonly plan?: ReviewPlan;
	/**
	 * Where adjudication reads each finding's configuration, the source `config` came from, such as the base commit.
	 * Without it, `config`'s resolution and rule aliases apply to every path.
	 */
	readonly policy?: RepositorySource;
	/**
	 * The tier whose checks the review accounts for, its manifest. Defaults to the tier configuration maps the
	 * `pull-request` stage to. Only lenses the manifest names run.
	 */
	readonly tier?: string;
	/**
	 * Run again a lens task of this head and selection that left a lens failed, and ask triage again after a decision
	 * that failed, rather than attach to either. Without it a repeat review attaches to the finished tasks and reports
	 * the same outcome, so it spends no tokens unasked.
	 */
	readonly rerun?: boolean;
	/**
	 * Unlocks the providers in a concrete task's routes before it starts. Finished attachments call nothing, unless another
	 * review committed between a step's read and its commit: the step then unlocks every provider it could ask first.
	 * Before any wait, hosts also unlock {@link ReviewHarness.resumedProviders}, which uses stored routes.
	 */
	readonly unlockModels?: (providers: readonly string[]) => Promise<void>;
	/** The chosen decider's providers, unlocked only before a triage task that may ask it. */
	readonly triageProviders?: readonly string[];
	/**
	 * Called once the review has recorded its lens run, and aborted any run it replaced, before it waits for that run.
	 * A host starts work there that needs the change but not the verdict, such as the walkthrough; anything that resumes
	 * the harness then cannot restart a replaced run. A review that runs no lens calls it before adjudication, and one
	 * that fails earlier never calls it. What it returns stands for the walkthrough: a review that names {@link ReviewOptions.records} waits for it, within
	 * {@link ReviewOptions.walkthroughWait}, before it exports its round.
	 */
	readonly lensesStarted?: () => unknown;
	/**
	 * How long, in milliseconds from the call to {@link ReviewOptions.lensesStarted}, a review that names a record store
	 * waits for what that call returned before it exports a round with no walkthrough. Three minutes by default.
	 */
	readonly walkthroughWait?: number;
	/**
	 * The key of the walkthrough request the host's {@link ReviewOptions.lensesStarted} asked, or `undefined` when it
	 * asked none. A review that called it waits for this, or for what that call returned to settle, before it decides,
	 * and records the key with its verdict, so publication posts that request's walkthrough.
	 */
	readonly walkthroughKey?: () => Promise<string | undefined>;
	/**
	 * Where the revision came from, recorded with the verdict. Only a `pull-request` review whose policy came from a
	 * revision can be published. A range by default.
	 */
	readonly origin?: ReviewOrigin;
	/** Whether the head's writer is trusted to have its own code run by `static.mutation`; see {@link WriterTrust}. */
	readonly writer?: WriterTrust;
	/** Run `static.mutation` from nothing in the automatic checks, as a review that may pass must; see `RunChecksInput`. */
	readonly cold?: boolean;
	/** The store a review exports its records to as its tasks finish. The caller closes it. */
	readonly records?: Pick<RecordStore, "add" | "list">;
	/**
	 * The answer of what the review owes, from the host's store: each lens variant runs on only the files a row owes it,
	 * and a lens owed nothing is skipped as `covered`, which the tier lets pass. Static checks run whatever it says. Its
	 * canonical `hash` keys every lens run and verification, so none is reused across answers. With `carried`, the verifier
	 * judges each earlier report the answer leaves for it beside this round's own, and the round's record names the records
	 * the answer relied on. A round that names a `basis` takes its verdict from what `reader` answers of the store there
	 * and the round's own records, as every later reader of the round does, so a `basis` needs one.
	 */
	readonly owed?: {
		readonly rows: readonly OwedRow[];
		readonly hash: string;
		readonly basis: AccountPayloadV4["basis"];
		readonly carried?: CarriedInput;
		readonly reader?: OwedReader;
	};
	/** The host's spans, which the review's own steps between tasks join; the host stores them. */
	readonly spans?: PrepareSpans;
	/**
	 * Fail every level that probes and cannot, rather than run it without probes: the lens records `failed`, and a level
	 * whose prober asked for a probe that could not run records `failed` once it ends. A level that plans no attack, or
	 * skips one with a reason, still passes. Each such level is handed to `probeGap` as it is found.
	 */
	readonly requireProbes?: boolean;
	/** Told each level {@link requireProbes} failed, by its structured cause. */
	readonly probeGap?: (gap: ProbeGap) => void;
	readonly context?: Context;
}

/** The coverage reader over the store at a round's basis, under the policy its answer was read with. */
export interface OwedReader {
	/** The answer of the store alone, whose dismissals are the only ones the round counts. */
	readonly answer: Pick<CoverageAnswer, "covering">;
	/** The answer once the store also holds `records`, the round's own. */
	with(records: readonly RecordEnvelope[]): Promise<CoverageAnswer>;
}

/** What {@link reviewChangeset} found and concluded at the head under review. */
export interface Review {
	/** How many changed files a lens that had read them before was given only the new lines of. */
	readonly newLines: number;
	/**
	 * The findings the review's lenses sighted at the head, as the root conversation's findings document holds them:
	 * without a resolution, which only the verdict carries.
	 */
	readonly findings: readonly Finding[];
	/** The adjudicated outcome: findings merged across sources and resolved per path, grouped, and the review's status. */
	readonly verdict: Verdict;
	/** The long-log warning for the decision index this review gave its design lens or verifier; absent when it gave none or the index is short. */
	readonly decisionIndexWarning?: string;
	/** Each dismissal the review's record export left out, and the code that says why; empty when it left none out. */
	readonly unshared: readonly UnsharedDismissal[];
}

/** A dismissal a review's record export left out: the finding's ID and the {@link DismissError} code that refused it. */
export type UnsharedDismissal = { readonly finding: string; readonly code: UnsharedCode };

// Why a conversation's request ended without finishing: the model's own message where it gave one.
function unsettled(settled: { readonly detail?: unknown; readonly reason?: string }): string {
	return typeof settled.detail === "string" ? settled.detail : (settled.reason ?? "unanswered");
}

// The sandbox a review's probes run under: its harness's, or the one a probe uses when none is named.
// The base policy's probe conditions, absent when it names none, so the probing environment keeps its earlier key.
function probeConditionsOf(config: MelianConfig): { conditions?: string[] } {
	return config.probe.conditions.length === 0 ? {} : { conditions: [...config.probe.conditions] };
}

// The pinned tools probes may run, absent when the base policy names none, so the probing environment keeps its key.
function probeToolsOf(allowed: ProbeGapReason | { readonly tools: ProbeTool[] }): { tools?: ProbeTool[] } {
	return "tools" in allowed && allowed.tools.length > 0 ? { tools: structuredClone(allowed.tools) } : {};
}

function probeSandboxOf(request: ReviewOptions): ProbeSandbox {
	return (request.harness instanceof ReviewHarness ? request.harness.probeSandbox : undefined) ?? Probe.sandbox;
}

// A name the base policy's `probe.tools` holds that Melian's manifest does not pin is a configuration error, checked
// against the manifest alone wherever the review has loaded that policy strictly, and nowhere else.
async function checkProbeToolNames(request: ReviewOptions, config: MelianConfig, policy: string): Promise<void> {
	const names = config.probe.tools;
	if (names.length === 0) return;
	const given = request.harness instanceof ReviewHarness ? request.harness.probeTools : undefined;
	const pinned = given === undefined ? (await ToolProvisioning.manifest()).toJSON().tools : undefined;
	const unknown = names.findIndex((name) => !(given === undefined ? Object.hasOwn(pinned!, name) : given.has(name)));
	if (unknown !== -1)
		throw new ConfigError(
			"invalidValue",
			`${policy}:melian.yaml`,
			`"probe.tools.${unknown}" names ${names[unknown]}, which Melian's tool manifest does not pin`,
			{ key: `probe.tools.${unknown}` },
		);
}

// The pinned tools the base policy's `probe.tools` names, each read once from Melian's cache with its digest, or why
// they could not be.
async function provisionProbeTools(
	request: ReviewOptions,
	config: MelianConfig,
	revision: { readonly repoRoot: string },
): Promise<ProbeTool[] | ProbeGapReason> {
	const names = config.probe.tools;
	if (names.length === 0) return [];
	const unavailable = (cause: unknown): ProbeGapReason => ({
		cause: "tool-unavailable",
		reason: `a pinned tool the base policy names could not be provisioned: ${cause instanceof Error ? cause.message : String(cause)}`,
	});
	let source: ProbeToolSource;
	try {
		source =
			request.harness instanceof ReviewHarness
				? await request.harness.probeToolSource(revision.repoRoot)
				: await ToolProvisioning.open(revision.repoRoot);
	} catch (cause) {
		return unavailable(cause);
	}
	try {
		return [...(await ProbeTools.provision(names, source)).tools];
	} catch (cause) {
		return unavailable(cause);
	}
}

// Why probes cannot run for this review, or the pinned tools they run with when they can: the host has not allowed the
// head's code to run here, the base policy does not trust writers, the sandbox cannot run on this machine, a pinned tool
// cannot be provisioned, or the head refuses a probe's tree.
async function probeRefusal(
	request: ReviewOptions,
	config: MelianConfig,
	revision: { readonly repoRoot: string; readonly head: string },
): Promise<ProbeGapReason | { readonly tools: ProbeTool[] }> {
	const { writer } = request;
	if (writer === undefined) return { cause: "no-writer", reason: "the host did not say whose head this is" };
	if (!writer.trusted) return { cause: "untrusted-writer", reason: writer.detail };
	if (writer.by === "writer" && !config.trust.writers)
		return { cause: "writers-untrusted", reason: "trust.writers is false in the repository's policy" };
	const sandbox = probeSandboxOf(request);
	const available = await Probe.availability(sandbox);
	if (!available.available) return { cause: "sandbox-unavailable", reason: available.reason };
	const tools = await provisionProbeTools(request, config, revision);
	if (!Array.isArray(tools)) return tools;
	const refused = await headRefusal(
		revision,
		{
			writer,
			trustWriters: config.trust.writers,
			read: [...config.probe.read],
			...probeConditionsOf(config),
			host: await probingHost(sandbox),
		},
		sandbox,
	);
	return refused === undefined ? { tools } : { cause: "head-refuses", reason: `the head refuses probes: ${refused}` };
}

// The probe each claim of a probing run rests on, read from its planner's and its prober's conversations, with what its
// own run ran probes under, for its verifier to run each again. Nothing for a candidate no probing run reported.
async function claimProbes(
	harness: Harness,
	claims: readonly MemberClaim[],
	runs: readonly LensRun[],
	result: LensResult | undefined,
	context: Context,
): Promise<Pick<VerificationCandidate, "probes">> {
	const probes: Record<string, ClaimProbe> = {};
	for (const claim of claims) {
		const run = runs.find((each) => {
			// A probe attaches only to the prober's claim, under the run's own source, never to its planner's.
			const [source] = lensSources(each.name, each.version, each.level);
			return source!.check === claim.source.check && source!.version === claim.source.version;
		});
		const outcome = run === undefined ? undefined : result?.[run.key];
		const prober = outcome?.prober;
		if (run === undefined || outcome?.conversation === undefined || prober === undefined) continue;
		const plan = (await harness.snapshot(ProbingDocument, outcome.conversation, context))?.plan ?? [];
		const state = (await harness.snapshot(ProbingDocument, prober, context)) ?? {};
		const id = state.findings?.[claim.id];
		const probe = id === undefined ? undefined : state.probes?.[id];
		if (id === undefined || probe === undefined) continue;
		probes[probeClaimKey(claim)] = {
			id,
			attack: probe.attack,
			plan: structuredClone(plan),
			probe: structuredClone(probe),
			environment: structuredClone(run.probe!.environment),
			...(run.probe!.probesAs === undefined ? {} : { probesAs: run.probe!.probesAs }),
		};
	}
	return Object.keys(probes).length === 0 ? {} : { probes };
}

// The probes a lens record keeps of each finding `run`'s prober reported, by finding ID: every one it was reported on. None
// where the policy let a probe read past the install, since a script can quote what the team keeps out of git.
async function keptProbes(
	harness: Harness,
	run: LensRun,
	outcome: LensResult[string],
	context: Context,
): Promise<ReadonlyMap<string, KeptProbe[]>> {
	const { conversation, prober } = outcome;
	if (prober === undefined) return new Map();
	if (run.probe!.environment.read.some((path) => path !== "node_modules")) return new Map();
	// A prober works from its planner's conversation, so where one is the other is.
	const { plan } = (await harness.snapshot(ProbingDocument, conversation!, context))!;
	const { proofs = {}, probes } = (await harness.snapshot(ProbingDocument, prober, context))!;
	return new Map(
		Object.entries(proofs).map(([finding, ids]) => [
			finding,
			// `report_finding` takes only a probe of the plan's that ran to its end and failed.
			ids.map((id) => {
				const { attack, script, files, result } = probes![id]!;
				return structuredClone({ attack: plan![attack - 1]!, script, files, exit: result.exitCode! });
			}),
		]),
	);
}

// Runs a kept probe at a commit under the policy of now, as this review's own probes run, whatever ran it first.
async function headProbes(
	request: ReviewOptions,
	repoRoot: string,
	config: MelianConfig,
	found: { readonly tools: ProbeTool[] },
): Promise<RunAt> {
	const sandbox = probeSandboxOf(request);
	const environment: ProbingEnvironment = {
		writer: request.writer!,
		trustWriters: config.trust.writers,
		read: [...config.probe.read],
		...probeConditionsOf(config),
		...probeToolsOf(found),
		host: await probingHost(sandbox),
	};
	// The review has read each pinned tool once already, so none needs a download here.
	const source = request.harness instanceof ReviewHarness ? request.harness.probeTools : undefined;
	return ({ script, files }, head) =>
		runHeadProbe({ script, files }, { repoRoot, head }, environment, sandbox, undefined, source);
}

type ProbeRerunInput = {
	root: ConversationId;
	revision: ReviewState;
	lensTask?: number;
	probes: { key: string; script: string; files: { path: string; text: string }[]; environment: ProbingEnvironment }[];
};

/**
 * Runs a revision's claim probes again, before verification, and stores each run on the root under the revision, so the
 * verifier reads the run whatever crashes or repeats around it. A probe a stored run failed or passed runs no more; one
 * refused, timed out, cut or ended by a signal runs again, since the cause may have passed. Only the task
 * {@link ProbeReruns} names for the revision writes: a later review whose claims rest on other probes takes the
 * revision over, and the task it replaced stops.
 */
export function probeRerunTask(sandbox?: ProbeSandbox, tools?: ProbeToolSource, toolEnvironment?: NodeJS.ProcessEnv) {
	return defineTask<ProbeRerunInput, { phase: "run" }, Record<string, never>>({
		name: "melian.probe-reruns",
		// Version 2 lets each probe's environment name pinned tools, as the lens task's version 11 does; a version-1
		// input names none, and its probes run as they did.
		version: 2,
		initial: () => ({ phase: "run" }),
		migrate: (input, checkpoint) => ({
			input: input as ProbeRerunInput,
			checkpoint: checkpoint as { phase: "run" },
		}),
		phases: {
			run: async (task, runtime, context) => {
				const { root, revision, lensTask, probes } = task.input;
				const at = Revision.key(revision);
				const done = { status: "terminal", outcome: { status: "completed", result: {} } } as const;
				for (const probe of probes) {
					const document = (await runtime.snapshot(ProbeReruns, root, context))!;
					// A task another review has replaced launches no probe; the fence after the run catches a takeover during it.
					// The lens task is asked here, not in the write commits: a replacing review with nothing to verify never takes
					// the reruns over, and without this check the replaced review would spend every remaining probe's time.
					const entry = (await runtime.snapshot(ReviewIndex, root, context))!.reviews[at];
					if (document.tasks![at]!.task !== runtime.taskId || !stillOwns(entry, lensTask)) {
						await runtime.commit(() => done, context);
						return;
					}
					const stored = document.runs[at]?.[probe.key];
					if (stored !== undefined && "result" in stored && probeConclusive(stored.result)) continue;
					const run = await runHeadProbe(
						{ script: probe.script, files: probe.files },
						revision,
						probe.environment,
						sandbox,
						undefined,
						tools,
						toolEnvironment,
					);
					let replaced = false;
					await runtime.commit(async (tx) => {
						const document = await tx.doc(ProbeReruns, root);
						replaced = document.tasks![at]!.task !== runtime.taskId;
						if (replaced) return done;
						document.runs = { ...document.runs, [at]: { ...document.runs[at], [probe.key]: run } };
						return undefined;
					}, context);
					if (replaced) return;
				}
				// A run again of a failed lens names new probes, so the revision keeps only the runs its current claims rest on.
				await runtime.commit(async (tx) => {
					const document = await tx.doc(ProbeReruns, root);
					if (document.tasks![at]!.task !== runtime.taskId) return done;
					const current = new Set(probes.map((probe) => probe.key));
					const kept = Object.entries(document.runs[at] ?? {}).filter(([key]) => current.has(key));
					document.runs = { ...document.runs, [at]: Object.fromEntries(kept) };
					return done;
				}, context);
			},
		},
		abort: async (_task, runtime, context) => {
			await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context);
		},
	});
}

const ProbeRerunTask = probeRerunTask();

// Starts the task that runs each candidate's claim probes again, or attaches to the live one another review started
// for the same probes, and waits for it. Claims that cite one probe share its rerun, which the map holds once. False
// when a later review has replaced this one's lens task, before the reruns start or while they run.
async function rerunProbes(
	harness: Harness,
	root: ConversationId,
	revision: ReviewState,
	candidates: readonly VerificationCandidate[],
	lensTask: number | undefined,
	context: Context,
): Promise<boolean> {
	const at = Revision.key(revision);
	const probes = new Map<string, ProbeRerunInput["probes"][number]>();
	for (const candidate of candidates)
		for (const claim of candidate.state.claims) {
			const probe = candidate.probes?.[probeClaimKey(claim)];
			if (probe === undefined) continue;
			const key = rerunKey(claim, probe);
			probes.set(key, {
				key,
				script: probe.probe.script,
				files: structuredClone(probe.probe.files),
				environment: structuredClone(probe.environment),
			});
		}
	const input: ProbeRerunInput = {
		root,
		revision,
		...(lensTask === undefined ? {} : { lensTask }),
		probes: [...probes.values()],
	};
	const key = JSON.stringify(input.probes);
	const task = await (await harness.root(context)).commit(async (tx) => {
		// A review another has replaced takes nothing over: its claims may rest on probes the newer review no longer runs.
		if (!stillOwns((await tx.doc(ReviewIndex, root)).reviews[at], lensTask)) return undefined;
		const document = await tx.doc(ProbeReruns, root);
		const known = document.tasks?.[at];
		if (known?.key === key && (await tx.task(known.task as TaskId))!.state.status !== "terminal")
			return known.task as TaskId;
		const created = await tx.createTask(ProbeRerunTask, input, { ownership: { kind: "conversation" } });
		document.tasks = { ...document.tasks, [at]: { task: created, key } };
		return created as TaskId;
	}, context);
	if (task === undefined) return false;
	await harness.waitForTask(task, context);
	// Another review can replace this one's lens task while the reruns run, and take the reruns over then or later with
	// other probes. One sharing this lens task can start the same probes' rerun again, which leaves this review standing.
	if ((await harness.snapshot(ProbeReruns, root, context))!.tasks![at]!.key !== key) return false;
	return stillOwns((await harness.snapshot(ReviewIndex, root, context))!.reviews[at], lensTask);
}

// The findings the change's last earlier revision was reported with, every producer's, for a probing level's planner.
async function earlierFindings(
	harness: Harness,
	root: ConversationId,
	revision: string,
	context: Context,
): Promise<EarlierFinding[]> {
	const revisions = (await harness.snapshot(FindingsDocument, root, context))?.revisions ?? [];
	// The revision reviewed before this one, never one reviewed after it; a revision new to the list follows the last.
	const at = revisions.indexOf(revision);
	const previous = at === -1 ? revisions.at(-1) : revisions[at - 1];
	if (previous === undefined) return [];
	return (await readFindings(harness, root, previous, context)).map((finding) => ({
		severity: finding.properties.severity,
		rule: finding.ruleId,
		path: finding.properties.path,
		line: finding.locations[0]?.physicalLocation.region?.startLine ?? 1,
		status: finding.properties.status,
		message: finding.message.text,
	}));
}

// A task no installed extension defines stays blocked, and waiting on it would never return. `forget` takes the aborted
// task out of the document that names it, so the next call starts a task rather than attach to this one.
async function refuseIfBlocked(
	harness: Harness,
	taskId: TaskId,
	lenses: readonly string[],
	forget: (tx: Tx, root: ConversationId) => Promise<void>,
	context: Context,
	missing = "the harness has no melian.lenses extension; pass the harness of openReviewHarness",
): Promise<void> {
	harness.resume();
	const blocked = (await harness.inspect(context)).tasks.find(
		(each) => each.record.id === taskId && each.state.kind === "blocked",
	);
	if (blocked === undefined) return;
	await harness.abortTask(taskId, context);
	const root = await harness.root(context);
	await root.commit((tx) => forget(tx, root.id), context);
	throw new ReviewError("notInstalled", missing, { lenses });
}

function inIndex(forget: (index: ReviewIndexState) => void) {
	return async (tx: Tx, root: ConversationId) => forget(await tx.doc(ReviewIndex, root));
}

function omit<T extends object, K extends keyof T>(value: T, key: K): Omit<T, K> {
	const { [key]: _, ...rest } = value;
	return rest;
}

// A review's lens selection as the review index keys it: each first run's key and its request's key, which holds
// everything the run is shown and the key of the run it escalates to. A task an older Melian created has no request
// key, so no selection matches it.
function selectionOf(lenses: readonly LensRun[]): string[] {
	return lenses.map((lens) => `${lens.key} request ${lens.request ?? "none"}`).sort();
}

// What a lens task's runs were shown of callers: the key of the graph they came from and the caveat. A task copies runs
// only from one shown the same, so its one caller record is true of every run it holds. The cache root names the host,
// and the paths follow the revision, which a copy already shares.
function callersShown(callers: StoredCallers | undefined): string | undefined {
	if (callers === undefined) return undefined;
	return JSON.stringify([
		callers.coverage === undefined ? null : GraphSnapshot.key(callers.coverage.parts),
		callers.caveat ?? null,
	]);
}

// Reads the probes a prober's conversation tried.
type ProbeReader = (prober: ConversationId) => Promise<ProbesTried | undefined>;

// The probes each run of `result` tried, by run key, from its prober's conversation; nothing for a run without one.
async function probesTriedIn(result: LensResult, read: ProbeReader): Promise<Record<string, ProbesTried | undefined>> {
	const tried: Record<string, ProbesTried | undefined> = {};
	for (const [key, outcome] of Object.entries(result))
		if (outcome.prober !== undefined) tried[key] = await read(outcome.prober);
	return tried;
}

// The lenses of `lenses` a new lens task copies from `previous`, the task the review's index entry names, when it
// completed and its runs were shown the callers `callers` shows.
async function copiesFrom(
	previous: TaskRecord<unknown, unknown, unknown> | undefined,
	lenses: readonly LensRun[],
	callers: StoredCallers | undefined,
	refused: (key: string, model: string) => boolean,
	read: ProbeReader,
): Promise<Record<string, LensCopy<LensResult[string]>>> {
	if (previous?.state.status !== "terminal") return {};
	const { outcome } = previous.state;
	if (outcome.status !== "completed") return {};
	const earlier = previous.input as StoredLensTaskInput;
	if (callersShown(earlier.callers) !== callersShown(callers)) return {};
	const tried = await probesTriedIn(outcome.result as LensResult, read);
	return lensCopies(
		{
			task: previous.id,
			nonce: earlier.revision.nonce,
			lenses: earlier.lenses,
			result: outcome.result as LensResult,
			reused: earlier.reused,
		},
		lenses,
		(run, each) => runStands(run, each, refused, tried[run.key]),
	);
}

// Every run of `lenses`: each first run, and the run a quick one escalates to.
function runsOf(lenses: readonly LensRun[]): LensRun[] {
	return lenses.flatMap((lens) => [lens, ...(lens.escalation?.next === undefined ? [] : [lens.escalation.next])]);
}

// The provider of every model each run of `lenses` may ask, its prober's included.
function providersOf(lenses: readonly LensRun[]): string[] {
	return runsOf(lenses).flatMap((run) => [...run.route, ...(run.probe?.route ?? [])].map((model) => model.provider));
}

// One lens task per head and selection. A repeat call, such as a rerun after a crash, attaches to the task the first
// call created, which the harness resumes, rather than running every lens a second time. Returns the task's result,
// `undefined` when the task did not complete, and the runs and `escalateAt` its stored input holds, which decided its
// escalations.
async function runLenses(
	harness: Harness,
	input: StoredLensTaskInput,
	rerun: boolean,
	// False when an install the runs are keyed by is unidentified, so its key may stand for another install's runs.
	reusable: boolean,
	context: Context,
	refused: (key: string, model: string) => boolean = () => false,
	unlockModels: ((providers: readonly string[]) => Promise<void>) | undefined,
	whileRunning: (task: number, done: Promise<unknown>) => Promise<void>,
	started?: () => unknown,
): Promise<{ readonly result: LensResult | undefined; readonly ran: StoredLensTaskInput; readonly task: number }> {
	const root = await harness.root(context);
	const revision = Revision.key(input.revision);
	const selection = selectionOf(input.lenses);
	// The lenses this review's commit copies, as read ahead of it, when it unlocked the providers of only the others;
	// `undefined` when it read that the commit attaches, and so unlocked none.
	let unlockedFor: string | undefined;
	// The task the read found this review's commit attaches to.
	let attachesTo: number | undefined;
	if (unlockModels !== undefined) {
		// Live tasks were unlocked from their checkpoints before resume; finished tasks ask no model.
		const known = (await harness.snapshot(ReviewIndex, root.id, context))?.reviews[revision];
		const record = known?.task === undefined ? undefined : await harness.getTask(known.task as TaskId, context);
		const attaches =
			reusable &&
			known !== undefined &&
			known.lenses.join("\n") === selection.join("\n") &&
			record !== undefined &&
			(record.state.status !== "terminal" || finished(record, undecided)) &&
			!(await lensFailed(record!, refused, (id) => harness.snapshot(ProbingDocument, id, context), !rerun));
		if (attaches) attachesTo = known.task;
		else {
			const copied = reusable
				? await copiesFrom(record, input.lenses, input.callers, refused, (id) =>
						harness.snapshot(ProbingDocument, id, context),
					)
				: {};
			await unlockModels(providersOf(input.lenses.filter((lens) => copied[lens.key] === undefined)));
			unlockedFor = Object.keys(copied).join("\n");
		}
	}
	let replaced: number | undefined;
	// This commit acts only on what that read found, since a review that commits between the two can change it; anything
	// else commits again with every provider unlocked. Only lens commits follow this rule yet: issue #474 does the rest.
	let checked = unlockModels !== undefined;
	const own = async (tx: Tx): Promise<TaskId<LensResult> | undefined> => {
		const index = await tx.doc(ReviewIndex, root.id);
		const known = index.reviews[revision];
		const same = known !== undefined && known.lenses.join("\n") === selection.join("\n");
		const attach =
			reusable &&
			same &&
			(await attachable(tx, known.task, undecided)) &&
			!(await anyLensFailed(tx, known.task, refused, !rerun));
		// A task other than the one the read found asks lenses whose providers this review left locked, so commit again.
		if (attach) return checked && known.task !== attachesTo ? undefined : (known.task as TaskId<LensResult>);
		// A lens whose request a completed task of this revision answered in full is copied from it, findings and all.
		const previous = known?.task === undefined ? undefined : await tx.task(known.task as TaskId);
		const reused = reusable
			? await copiesFrom(previous, input.lenses, input.callers, refused, (id) => tx.doc(ProbingDocument, id))
			: {};
		if (checked && Object.keys(reused).join("\n") !== unlockedFor) return undefined;
		// A copied lens keeps the caller notes of the task it came from, which say what its model was shown.
		const copiedNotes = new Set(
			input.lenses.filter((lens) => reused[lens.key] !== undefined).map((lens) => `${lens.name}@${lens.version}`),
		);
		// Its graph and caveat match, but a file's caller query can have failed in one review only.
		const earlierNotes = (previous?.input as StoredLensTaskInput | undefined)?.callers?.notes ?? {};
		const callers =
			input.callers === undefined
				? undefined
				: {
						...input.callers,
						notes: Object.fromEntries(
							Object.entries(input.callers.notes).map(([key, notes]) => [
								key,
								copiedNotes.has(key) ? earlierNotes[key]! : notes,
							]),
						),
					};
		// The new run reports afresh, so any earlier run's sightings of the lenses it asks leave the revision in the same
		// commit, whether or not the index still names that run: a review that selected no lens rewrites the entry without
		// one. A run names its producers, its own and a probing planner's, with its level, and a run an older Melian stored named the bare version.
		const asked = input.lenses.filter((lens) => reused[lens.key] === undefined);
		const sources = runsOf(asked).flatMap((run) => [
			...lensSources(run.name, run.version, run.level),
			{ check: `lens.${run.name}`, version: run.version },
		]);
		await clearSightings(tx, root.id, revision, sources);
		const copying = new LensTaskInput(
			input.root,
			input.revision,
			input.lenses,
			builtBy("lens"),
			input.escalateAt,
			callers,
			reused,
		).toJSON();
		const created = await tx.createTask(LensTask, copying, { ownership: { kind: "conversation" } });
		replaced = known?.task;
		index.reviews[revision] = { task: created, lenses: selection };
		return created;
	};
	let taskId = await root.commit(own, context);
	if (taskId === undefined) {
		await unlockModels!(providersOf(input.lenses));
		checked = false;
		taskId = (await root.commit(own, context))!;
	}
	// Before anything resumes the replaced run: it asks no model again and its reports no longer count, but a live
	// task would still hold its conversations open.
	if (replaced !== undefined && replaced !== taskId) {
		await harness.abortTask(replaced as TaskId, context).catch(() => undefined);
	}
	started?.();
	const forget = (index: ReviewIndexState) => {
		if (index.reviews[revision]?.task === taskId) index.reviews = omit(index.reviews, revision);
	};
	await refuseIfBlocked(
		harness,
		taskId,
		input.lenses.map((lens) => lens.name),
		inIndex(forget),
		context,
	);
	const waiting = harness.waitForTask(taskId, context);
	const [settled] = await Promise.all([waiting, whileRunning(taskId, waiting)]);
	const { outcome } = settled.state;
	return {
		result: outcome.status === "completed" ? outcome.result : undefined,
		ran: settled.input as unknown as StoredLensTaskInput,
		task: taskId,
	};
}

// Whether a finished lens task holds a run that may not stand, by `runStands`, so a repeat review replaces the task
// rather than attach to it. Under `--rerun` every run is asked. Otherwise, with `probingOnly`, only a run that probes
// or left something unread, a dependency or a file it was told of: a repeat review attaches to a task whose other lenses failed and shows what it
// stored, as it always has, and only those runs are new to reuse.
async function anyLensFailed(
	tx: Tx,
	id: number | undefined,
	refused: (key: string, model: string) => boolean,
	probingOnly: boolean,
): Promise<boolean> {
	const record = id === undefined ? undefined : await tx.task(id as TaskId);
	return (
		record !== undefined &&
		(await lensFailed(record, refused, (prober) => tx.doc(ProbingDocument, prober), probingOnly))
	);
}

// A run that finished without a dependency it asked for, or without answering for the files it had not read: a later
// review may fare better.
function leftUnread(outcome: LensOutcome | undefined): boolean {
	return (
		outcome?.status === "done" && [outcome.unread, outcome.missed, outcome.unheard].some((left) => left !== undefined)
	);
}

async function lensFailed(
	record: {
		readonly input: unknown;
		readonly state: {
			readonly status: string;
			readonly outcome?: { readonly status: string; readonly result?: unknown };
		};
	},
	refused: (key: string, model: string) => boolean,
	read: ProbeReader,
	probingOnly: boolean,
): Promise<boolean> {
	const { outcome } = record.state;
	if (record.state.status !== "terminal" || outcome === undefined) return false;
	if (outcome.status !== "completed") return !probingOnly;
	const result = outcome.result as LensResult;
	const tried = await probesTriedIn(result, read);
	return runsOf((record.input as StoredLensTaskInput).lenses).some(
		(run) =>
			result[run.key] !== undefined &&
			!(probingOnly && run.probe === undefined && !leftUnread(result[run.key])) &&
			!runStands(run, result[run.key], refused, tried[run.key]),
	);
}

// The caller notes and coverage a review's records carry. Problem: they come from this call's graph cache, which a
// repeat call of the same head may not find, so a repeat rewrote the records, keyed a new adjudication task and
// fingerprinted a new verdict for the same findings. Solution: the first call that finishes the lens task stores them
// on the review's index entry, and a repeat call that attaches to that task reads them back. They derive from the task's
// stored input, which holds what the call that created it rendered, never from the finishing call's own context.
async function callersFor(
	harness: Harness,
	input: StoredLensTaskInput,
	task: number | undefined,
	settledLenses: boolean,
	{ notes, caveat }: Pick<StoredCallers, "notes" | "caveat">,
	coverage: () => Promise<Pick<CallerRecord, "coverage" | "coverageUnavailable">>,
	context: Context,
): Promise<CallerRecord> {
	const root = await harness.root(context);
	const revision = Revision.key(input.revision);
	const selection = selectionOf(input.lenses);
	const entryOf = async () => {
		const entry = (await harness.snapshot(ReviewIndex, root.id, context))?.reviews[revision];
		return entry?.lenses.join("\n") === selection.join("\n") ? entry : undefined;
	};
	// A record names the lens task it was computed from. A rerun that replaced the task leaves a record of the old one.
	const stored = (await entryOf())?.callers;
	if (stored !== undefined && stored.task === task) return stored;
	const fresh: CallerRecord = { notes, ...(caveat === undefined ? {} : { caveat }), ...(await coverage()), task };
	if (!settledLenses || task === undefined) return fresh;
	return root.commit(async (tx) => {
		const index = await tx.doc(ReviewIndex, root.id);
		const entry = index.reviews[revision];
		if (entry === undefined || !stillOwns(entry, task)) return fresh;
		if (entry.callers?.task !== task) entry.callers = fresh;
		return JSON.parse(JSON.stringify(entry.callers)) as CallerRecord;
	}, context);
}

// One adjudication task per head and input. A repeat call with the same input, such as a rerun after a crash, attaches
// to the task the first call created. A call with other input, such as a static check that has since run, creates a
// task and records it as the head's, and a task an earlier call created then records no verdict.
async function startAdjudication(
	harness: Harness,
	input: AdjudicationTaskInput,
	selection: readonly string[],
	lensTask: number | undefined,
	// The verification task this review waited on, if any; one another review has replaced since is not this review's.
	verification: number | undefined,
	verificationRefused: boolean,
	checkRun: string | undefined,
	context: Context,
): Promise<TaskId<AdjudicationResult> | undefined> {
	const root = await harness.root(context);
	return root.commit(async (tx) => {
		const index = await tx.doc(ReviewIndex, root.id);
		const revision = Revision.key(input);
		let known = index.reviews[revision];
		// A review whose lenses ran owns the entry only while it still names their task. Problem: once a later review
		// replaced this one's lens task, rewriting the entry here dropped the newer run's task, and the guards then read
		// that live run as superseded; and a repeat review under another probing environment replaces a finished probing
		// run and clears its findings, which left this one none to block on. Solution: a replaced review adjudicates nothing.
		if (!stillOwns(known, lensTask, verification)) return undefined;
		const deciding = { ...input };
		if (verificationRefused) {
			await clearVerifications(tx, input.root, revision);
			// The waves' outcomes stood for the judgements just cleared, so no later review may reuse them.
			delete (await tx.doc(VerificationWavesDocument, input.root)).reviews[revision];
			deciding.findingsVersion = (await tx.doc(FindingsDocument, input.root)).versions[revision] ?? 0;
			if (known?.verification !== undefined) known = omit(omit(known, "verification"), "adjudication");
		}
		// The details ride with the verdict but are not part of what it was decided from.
		const key = adjudicationKey({ ...deciding, details: undefined });
		// A failed adjudication is always rerun: it is cheap, and its failure, such as a base commit a shallow clone had
		// not fetched yet, may have passed.
		const retry = [...undecided, "failed"];
		const rounds = new RoundWriter(tx, root.id);
		if (
			melianInstall().identified &&
			known?.adjudication?.input === key &&
			(await rounds.checkRun(known.adjudication.task, checkRun)) === checkRun &&
			(await attachable(tx, known.adjudication.task, retry))
		) {
			await rounds.keep(revision, known.adjudication.task, checkRun);
			return known.adjudication.task as TaskId<AdjudicationResult>;
		}
		const created = await tx.createTask(AdjudicationTask, deciding, { ownership: { kind: "conversation" } });
		await rounds.mint(revision, created, new Date().toISOString(), checkRun);
		const same = known !== undefined && known.lenses.join("\n") === selection.join("\n");
		const entry = same ? known : { lenses: [...selection] };
		index.reviews[revision] = { ...entry, adjudication: { task: created, input: key } };
		return created;
	}, context);
}

// The run whose record stands for a lens: its first, or the one the escalation rule moved it to, with its outcome; a
// note for each escalation, saying why it ran again or that it was capped, and what became of the findings it carried;
// and the first run's findings the escalated run neither restated nor refuted, which still count.
type SettledLens = {
	readonly run: LensRun;
	readonly outcome: LensOutcome | undefined;
	readonly notes: string[];
	readonly kept?: readonly Producer[];
	// The run that escalated to this one, which `--require-probes` must still read.
	readonly escalatedFrom?: { readonly level: ScrutinyLevel; readonly outcome: LensOutcome | undefined };
};

function plural(count: number, noun: string): string {
	return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function settle(first: LensRun, result: LensResult | undefined, rule: EscalationRule): SettledLens {
	const outcome = result?.[first.key];
	const escalation = outcome?.status === "done" ? outcome.escalation : undefined;
	const next = escalation?.to === undefined ? undefined : first.escalation?.next;
	if (escalation === undefined) return { run: first, outcome, notes: [] };
	const notes = [rule.describe(escalation.trigger, first.level, next?.level, first.escalation?.cap)];
	if (next === undefined) return { run: first, outcome, notes };
	const carried = escalation.carried ?? [];
	const kept = escalation.kept ?? [];
	const refuted = escalation.refuted ?? [];
	const restated = carried.length - kept.length - refuted.length;
	if (restated > 0) notes.push(`${next.level} restated ${plural(restated, "finding")} ${first.level} carried`);
	if (refuted.length > 0)
		notes.push(`${next.level} refuted ${plural(refuted.length, "finding")} ${first.level} carried`);
	if (kept.length > 0) {
		notes.push(
			`${plural(kept.length, "finding")} ${first.level} carried${outcome?.status === "done" && outcome.budgetEnded !== undefined ? "" : ` at or above ${rule.escalateAt}`}, which ${next.level} neither restated nor refuted, still ${kept.length === 1 ? "counts" : "count"} as ${first.level} reported ${kept.length === 1 ? "it" : "them"}`,
		);
	}
	const sources = lensSources(first.name, first.version, first.level);
	return {
		run: next,
		outcome: result?.[next.key],
		notes,
		...(kept.length === 0 ? {} : { kept: sources.map((source) => ({ ...source, ids: [...kept] })) }),
		escalatedFrom: { level: first.level, outcome },
	};
}

// `notes` say why the lens ran where it did: hand-offs its instructions left out for size, a triage that failed, and
// each escalation. A record of a lens that did not finish carries them after the reason it did not, and an `ended`
// record carries them as its reason, which renders after the budget's description, so neither ever replaces it.
// What a probing run did, for its record: the plan's size, the probes and their time, and the attacks it skipped.
export function probingNote(probing: ProbingOutcome): string {
	const unprobed =
		(probing.unprobed ?? 0) === 0
			? ""
			: `; ${probing.unprobed} of its findings ${probing.unprobed === 1 ? "rests" : "rest"} on no probe`;
	if (probing.unplanned === true)
		return `its planner recorded no attack plan before its budget ended, so nothing was probed${unprobed}`;
	if (probing.attacks === 0) return `its planner found no attack to probe${unprobed}`;
	// A probe that ran took some time, however fast the machine: never "0.0 s".
	const seconds = (probing.milliseconds / 1000).toFixed(1);
	const time = probing.probes > 0 && seconds === "0.0" ? "under 0.1" : seconds;
	const { skipped: listed } = probing;
	const count = typeof listed === "number" ? listed : listed.length;
	const which =
		typeof listed === "number"
			? plural(count, "attack")
			: `${count === 1 ? "attack" : "attacks"} ${listed.join(", ")}`;
	const skipped = count === 0 ? "" : `, and skipped ${which}`;
	const closed = (probing.closed ?? [])
		.map(
			({ attack, probe, reason }) =>
				`, and closed attack ${attack} with no finding, since probe ${probe} never exercised it: "${visibleText(reason)}"`,
		)
		.join("");
	return `it planned ${plural(probing.attacks, "attack")} and ran ${plural(probing.probes, "probe")} in ${time} s${skipped}${closed}${unprobed}`;
}

// Why a probing run's open attacks are open: each failed probe the prober left, with a probe of its attack that passed,
// then the attacks no probe showed anything for.
function unansweredNote(open: readonly number[], left: readonly OpenProbe[]): string {
	const probes = left.map(
		({ probe, attack, passed }) =>
			`its prober left probe ${probe} of attack ${attack} unanswered: it failed, and the prober neither reported a finding on it nor closed it${passed === undefined ? "" : `, though probe ${passed} of that attack passed`}`,
	);
	const unprobed = open.filter((attack) => !left.some((each) => each.attack === attack));
	return [
		...probes,
		...(unprobed.length === 0
			? []
			: [
					`its prober left ${unprobed.length === 1 ? "attack" : "attacks"} ${unprobed.join(", ")} with no probe that showed anything, nor a skip`,
				]),
	].join("; ");
}

// How the attacks a prober left open decide its lens, by the table in docs/decisions/2026-11-29-a-budget-end-counts-with-a-note.md.
// An open attack is excused only when the prober's own budget stopped it: a budget of the planner's, or the findings
// cap, leaves the prober free to answer it, and a failed probe is evidence whatever stopped the prober.
function openAttacks(probing: ProbingOutcome | undefined): "none" | "unreached" | "ends" {
	if ((probing?.left ?? []).length > 0) return "ends";
	if ((probing?.unanswered ?? []).length === 0) return "none";
	return probing!.budgetEnded === undefined ? "ends" : "unreached";
}

function lensRecord(
	lens: LensRun,
	outcome: LensOutcome | undefined,
	completed: boolean,
	given: string[],
	handedBy: readonly string[],
): CheckRecord {
	const name = `lens.${lens.name}`;
	const { level } = lens;
	const probing = outcome?.status === "done" ? outcome.probing : undefined;
	const refusals =
		outcome?.status === "done"
			? [
					...refusalNote("", outcome.refused, outcome.model),
					...refusalNote("for its prober, ", probing?.refused, probing?.model),
				]
			: refusalNote("for its planner, ", outcome?.planner?.refused, outcome?.planner?.model);
	const done = outcome?.status === "done" ? outcome : undefined;
	const reported = [
		...(done?.lowered ?? []).map(({ id, from, to }) => `corrected finding ${id} down from ${from} to ${to}`),
		...(done?.oversized === undefined
			? []
			: [`refused ${done.oversized} report${done.oversized === 1 ? "" : "s"} whose text was too large to store`]),
		...(done?.unheard === undefined
			? []
			: [
					`it was told of ${plural(done.unheard.files, "file")} it had not read, and ${done.model} ${done.unheard.refused ? "refused the content" : "did not finish answering"}`,
				]),
	];
	const notes = [...given, ...refusals, ...(probing === undefined ? [] : [probingNote(probing)]), ...reported];
	const noted = notes.length === 0 ? {} : { reason: notes.join("; ") };
	const failed = (why: string) => [why, ...notes].join("; ");
	if (!completed) return { name, status: "failed", level, reason: failed("the lens task did not complete") };
	if (outcome?.status === "done") {
		const { budgetEnded, capped } = outcome;
		// An attack with neither a skip nor a probe that showed anything is one the review never answered.
		const open = probing?.unanswered ?? [];
		const lost =
			capped === undefined
				? []
				: handedBy.length === 0
					? [`its findings budget of ${capped} ran out, so defects may be unreported`]
					: [
							`its findings budget of ${capped} ran out while ${handedBy.map((name) => `\`${name}\``).join(", ")} could have handed it defects, so one may be unreported`,
						];
		const left = open.length === 0 ? [] : [unansweredNote(open, probing?.left ?? [])];
		const ended = budgetEnded === undefined ? {} : { budgetEnded };
		const { missed = [] } = outcome;
		const unheld =
			missed.length === 0 ? [] : [`it could not read ${missed.join(", ")}, which it was to hold the change to`];
		const said = [...lost, ...left, ...unheld, ...notes];
		const reason = said.length === 0 ? {} : { reason: said.join("; ") };
		// A budget is a cost control: its end says the lens stopped short, never that the change went unreviewed, so the
		// lens counts with what it found, and its record says what it did not reach.
		const stopped = budgetEnded !== undefined || capped !== undefined;
		if (lens.standardsOmitted || missed.length > 0 || openAttacks(probing) === "ends")
			return { name, status: "ended", level, ...ended, ...reason };
		if (!stopped) return { name, status: "ran", level, ...noted };
		return {
			name,
			status: "ran",
			level,
			...ended,
			...(capped === undefined ? {} : { capped }),
			...(open.length === 0 ? {} : { unreached: [...open] }),
			...reason,
		};
	}
	if (outcome?.status === "exhausted") {
		const error = `tried ${outcome.tried.join(", ")}; the last said: ${outcome.reason}`;
		const refused = outcome.refused ?? [];
		const why =
			refused.length === outcome.tried.length
				? `every model of its tier refused the content: ${refused.join(", ")}`
				: ["every model of its tier failed", ...refusedNote(refused)].join("; ");
		return { name, status: "failed", level, reason: failed(why), error };
	}
	const error = outcome?.reason ?? "no outcome";
	const why = ["the lens did not finish", ...refusedNote(outcome?.refused ?? [])].join("; ");
	return { name, status: "failed", level, reason: failed(why), error };
}

// What a failed lens's record says of the models whose content filter refused it.
function refusedNote(refused: readonly string[]): string[] {
	return refused.length === 0 ? [] : [`${refused.join(", ")} refused the content`];
}

// What a lens record says of the models whose content filter refused a conversation, `whose` naming the conversation.
function refusalNote(whose: string, refused: readonly string[] | undefined, model: string | undefined): string[] {
	return refused === undefined || model === undefined
		? []
		: [`${whose}${refused.join(", ")} refused the content, so ${model} answered`];
}

// A round's own records, all made before its verdict but the account's policy fingerprint and the walkthrough.
type RoundRecords = {
	// What the record of each check but a lens or the verifier holds, a withheld one's as failed.
	readonly checks: readonly CheckPayload[];
	// The checks that ran and no record holds, which leave the round decided by no reader.
	readonly unrecorded: readonly CheckRecord[];
	readonly unshared: readonly UnsharedDismissal[];
	// Every record of the round, the round itself last.
	under(resolutionPolicy: string | null, walkthrough?: SharedRecord): SharedRecord[];
};

// The dismissals of `changeset` that stand in `held`; none where the records fail their checks, since no reader counts any.
function standingIn(held: readonly RecordEnvelope[], changeset: string): readonly NamingDismissal[] {
	try {
		return AnsweredReports.of(RecordSet.of(held, { counts: everyRecordCounts, payloads: reviewPayloads }), changeset)
			.standing;
	} catch (error) {
		if (!(error instanceof RecordError)) throw error;
		return [];
	}
}

// The IDs of the held rounds a round of `reviewed` follows: those of `previous`, the revision this host reviewed
// before, and every held round of another revision that no such round names, so a round keeps the store's chain,
// another host's rounds since this host's own included.
function predecessors(held: readonly RecordEnvelope[], reviewed: string, previous: string | undefined): string[] {
	const rounds = held
		.filter((each) => each.kind === "round" && each.revision !== reviewed)
		.map((each) => SharedRecord.parse(each, reviewPayloads));
	const named = new Set(rounds.flatMap((each) => each.manifest()!.before));
	return rounds
		.filter(({ id, revision }) => revision === previous || !named.has(id))
		.map(({ id }) => id)
		.sort();
}

// The report IDs a candidate's verifier was sent: what the verify phase recorded, or the candidate alone for an outcome
// an older Melian stored. The review's `asked` and its verification record both take them from here.
function sentAbout(candidate: string, outcome: VerificationResult[string]): string[] {
	return outcome.members ?? [candidate];
}

// A verification outcome as its record holds it, with the budget's end's fields alone.
function verificationOutcome(outcome: VerificationResult[string]): VerificationOutcome {
	if (outcome.status === "done") return { status: "done", model: outcome.model };
	if (outcome.status === "ended") {
		const { budget, limit, tokens, tools } = outcome.budgetEnded;
		return { status: "ended", budgetEnded: { budget, limit, tokens, tools } };
	}
	return { status: outcome.status, reason: outcome.reason };
}

// The host's records of the checks the tier names. The lens step owns `lens.*` and `decisions.*`, and the verification
// step owns `verifier`, so the host's records of them give way. The plan's `failed` record of a lens it refused at the
// level triage chose is the lens step's own, beside the record of a variant in another folder that ran, so a refused
// lens never reads as one no lens is named for.
function suppliedChecks(options: Pick<ReviewOptions, "checks">): CheckRecord[] {
	return (options.checks ?? []).filter((check) => !hasOwnRecord(check.name));
}

// The sources whose findings the review counts: each lens at the level of the run that stands for it, under both of a
// probing run's sources, and every other check the tier names or the host recorded, at the tool version its record
// names.
function producersOf(
	checks: readonly string[],
	settled: readonly SettledLens[],
	options: Pick<ReviewOptions, "checks">,
): Producer[] {
	const supplied = suppliedChecks(options);
	const versions = new Map(supplied.map((check) => [check.name, check.version]));
	const others = [...new Set([...checks, ...supplied.map((check) => check.name)])].filter(
		(name) => !name.startsWith("lens."),
	);
	return [
		...settled.flatMap(({ run, kept }) => [...lensSources(run.name, run.version, run.level), ...(kept ?? [])]),
		...others.map((check) => {
			const version = versions.get(check);
			return version === undefined ? { check } : { check, version };
		}),
	];
}

// The round's account: a record for every check the tier names, the host's beside the lens step's `records`, with
// `tierAccount` filling each one no record holds and deciding which skips let the review pass. Adjudication calls a
// check with no record one that never started.
function account(
	tierAccount: TierAccount,
	records: readonly CheckRecord[],
	triage: RoundFacts["triage"],
	triagedBy: string | undefined,
	options: Pick<ReviewOptions, "checks">,
	covered: readonly string[],
): Manifest {
	const held = [...suppliedChecks(options), ...records];
	const all = [...held, ...tierAccount.filled(held, triagedBy)];
	const { checks } = tierAccount;
	return new Manifest(checks, inManifestOrder(checks, all), tierAccount.allowSkip({ records: all, triage }, covered));
}

// One question per name: two variants of a lens in different folders share a name, and so its answer, which each
// variant then holds to its own band. The shared question offers every option any variant offers.
function sharedQuestions(questions: readonly ChoiceQuestion[]): ChoiceQuestion[] {
	const byName = new Map<string, ChoiceQuestion>();
	for (const question of questions) {
		const known = byName.get(question.id);
		const options = new Set([...(known?.options ?? []), ...question.options]);
		byName.set(question.id, {
			...(known ?? question),
			options: triageChoices.filter((choice) => options.has(choice)),
		});
	}
	return [...byName.values()];
}

// Triage's decision on the revision: one choice question per lens, asked through `decider` in a decision task, which
// stores the whole distribution. A repeat call with the same questions attaches to the task the first call created,
// so a crash or a second review keeps the levels the first chose; `rerun` asks again after any decision that did not
// complete, never after one that did.
// `undefined`, with why, when the decider gave no usable answer, so every lens runs at its default level.
async function triage(
	harness: Harness,
	revision: string,
	decider: Decider,
	asked: ReturnType<typeof triageRequest>,
	rerun: boolean,
	context: Context,
	providers: readonly string[],
	unlockModels?: (providers: readonly string[]) => Promise<void>,
): Promise<{ readonly decision?: Decision; readonly failure?: string }> {
	const root = await harness.root(context);
	const request = asked.unkeyed.nonce;
	const { inputCut } = asked.request;
	const set = request.questionSet.name;
	const { key } = asked;
	// A request keyed by an install Melian cannot identify stands for no other request's decision.
	const reusable = asked.request.identified;
	const input: DecisionTaskInput = {
		root: root.id,
		revision,
		key,
		decider: { name: decider.name, ...(decider.version === undefined ? {} : { version: decider.version }) },
		request: structuredClone(request) as DecisionTaskInput["request"],
		...(inputCut ? { inputCut: true } : {}),
		...builtBy("triage"),
	};
	// The finished decision the read below found to attach to without unlocking. The commit acts on that alone: any
	// other outcome writes nothing, and the commit runs again with the decider's providers unlocked, since another
	// review can commit between the read and the commit.
	let attachesTo: number | undefined;
	if (unlockModels !== undefined) {
		// What the commit below decides, read ahead of it: only a finished decision of these questions is attached to
		// without asking a model, and a rerun asks again after one that recorded none.
		const entry = (await harness.snapshot(DecisionDocument, root.id, context))?.decisions[revision]?.[set];
		const record = entry === undefined ? undefined : await harness.getTask(entry.task as TaskId, context);
		const attaches =
			reusable && entry?.key === key && !(rerun && entry.decision === undefined) && finished(record, undecided);
		if (attaches) attachesTo = entry.task;
		else await unlockModels(providers);
	}
	let replaced: number | undefined;
	const decide = async (tx: Tx) => {
		const document = await tx.doc(DecisionDocument, root.id);
		const known = document.decisions[revision]?.[set];
		// A rerun asks again after any decision that did not complete: one that failed, and one a crash left undecided.
		const retry = rerun && known?.decision === undefined;
		const attach = reusable && known?.key === key && !retry && (await attachable(tx, known.task, undecided));
		if (attachesTo !== undefined && !(attach && known.task === attachesTo)) return undefined;
		const index = await tx.doc(ReviewIndex, root.id);
		const previous = index.reviews[revision];
		const record = previous?.task === undefined ? undefined : await tx.task(previous.task as TaskId);
		const task = attach
			? (known.task as TaskId<DecisionResult>)
			: await tx.createTask(decisionTask(decider), input, { ownership: { kind: "conversation" } });
		if (!attach) {
			replaced = known?.task;
			document.decisions = {
				...document.decisions,
				[revision]: {
					...document.decisions[revision],
					[set]: { key, task, ...(inputCut ? { inputCut: true } : {}) },
				},
			};
		}
		if (!attach || (known.decision === undefined && known.failure === undefined)) {
			// Waiting starts every pending task, before triage can choose the selection that replaces this live run.
			if (record !== undefined && record.state.status !== "terminal") index.reviews[revision] = { lenses: [] };
			else if (previous !== undefined)
				index.reviews[revision] = omit(omit(previous, "adjudication"), "verification");
			// Its waves go with the verification, so the sweep aborts any still live.
			delete (await tx.doc(VerificationWavesDocument, root.id)).reviews[revision];
			const verdicts = await tx.doc(VerdictDocument, root.id);
			await new RoundWriter(tx, root.id).preserve(revision);
			delete verdicts.verdicts[revision];
			if (verdicts.provenance !== undefined) delete verdicts.provenance[revision];
			if (verdicts.decisions !== undefined) delete verdicts.decisions[revision];
		}
		return task;
	};
	let taskId = await root.commit(decide, context);
	if (taskId === undefined) {
		await unlockModels!(providers);
		attachesTo = undefined;
		taskId = (await root.commit(decide, context))!;
	}
	// A live replaced task would still ask its decider, and its answer lands nowhere.
	if (replaced !== undefined && replaced !== taskId) {
		await harness.abortTask(replaced as TaskId, context).catch(() => undefined);
	}
	const decided = await readRecordedDecision(harness, root.id, revision, set, context);
	if (decided?.task === taskId && (decided.decision !== undefined || decided.failure !== undefined)) {
		return decided.decision === undefined ? { failure: decided.failure } : { decision: decided.decision };
	}
	await abortReplacedRuns(harness, context);
	const forget = async (tx: Tx, rootId: ConversationId) => {
		const document = await tx.doc(DecisionDocument, rootId);
		const entries = document.decisions[revision];
		if (entries?.[set]?.task !== taskId) return;
		const { [set]: _, ...rest } = entries;
		document.decisions = { ...document.decisions, [revision]: rest };
	};
	const missing = "the harness has no melian.decision extension; open it with the decider, as ReviewHarness.open does";
	await refuseIfBlocked(harness, taskId, [], forget, context, missing);
	const settled = (await harness.waitForTask(taskId, context)).state.outcome;
	const recorded = await readRecordedDecision(harness, root.id, revision, set, context);
	if (settled.status !== "completed" || recorded?.task !== taskId) {
		return { failure: `the decision task ended ${settled.status === "completed" ? "superseded" : settled.status}` };
	}
	return recorded.decision === undefined
		? { failure: recorded.failure ?? "no decision" }
		: { decision: recorded.decision };
}

/**
 * Reviews a changeset: selects the lenses its paths and configuration call for, chooses each one's level, runs each
 * as a conversation owned by one lens task, then adjudicates in a task of its own and records the verdict on the root
 * conversation under the revision. Returns the findings the selected lenses sighted at the revision and the verdict.
 *
 * With `options.decider`, triage asks it one choice question per lens, `skip` or one of the lens's levels, in a
 * decision task that stores the whole distribution; without one, or when it gives no usable answer, every lens runs at
 * its default level, `careful`. Either way the level stays within the band policy sets for the files the lens reviews,
 * `lenses.<name>.level`, `quick` to `deep` by default. Only a floor of `skip` and complete triage input let triage skip a lens. A lens at
 * `quick` that reports a finding at or above `triage.escalateAt`, or that a budget ended,
 * runs again at its next level the band allows, in a conversation of its own, and that run's record and findings stand
 * for the lens. Each lens starts on its tier's first configured model that has credentials, moves to the next when a
 * provider failure outlasts pi-ai's retries or authentication fails, and becomes a check named `lens.<name>` beside
 * `options.checks`.
 *
 * With a `ReviewHarness` opened with `checkout`, runs deterministic checks first unless `checks` was supplied,
 * including an empty array. Checks use the original `config`, before the plan replaces its routes. `rerun` maps to
 * `rerunFailed`. Raw harnesses must supply records or throw `notInstalled`. Wrappers without an environment leave missing records not reviewed. A check run that does not complete propagates its `CheckError` without adjudicating.
 *
 * Throws {@link ReviewError}: `noAvailableModel` when a lens has no level in its band whose tier routes to a model with
 * credentials, naming each level and why, `missingPolicy` before any task starts when automatic checks lack a source, `notInstalled` when the harness lacks {@link lensExtension}, or the decision extension for
 * a decider, `adjudicationFailed` when no verdict was recorded, {@link MergeBaseFirstError} before any task starts when the change starts from a commit that holds files it is judged by as the base branch never did, `foreignCheckRun` when a check run handed in names another base, head or tier than the review's, `superseded` when a later review replaced this one's lens run,
 * `allModelsFailed` when every model of a lens's route
 * failed, naming them, and `lensFailed` when a lens did not finish for another reason. The last two carry the findings
 * reported so far and the `not-reviewed` verdict already recorded. Throws `ChangesetError` `unsafePath` or
 * `pathTooLong`, before any task, check or record is stored, for a changeset with a path {@link Revision.refuseUnsafePaths} refuses.
 */
export async function reviewChangeset(request: ReviewOptions): Promise<Review> {
	// A library caller can build a changeset without `Changeset.resolve`.
	request.changeset.revision.refuseUnsafePaths();
	const supplied = request.checkRun?.records ?? request.checks;
	if (supplied === undefined && !(request.harness instanceof ReviewHarness)) {
		throw new ReviewError(
			"notInstalled",
			"automatic checks require ReviewHarness; raw harness callers must supply checks, including an empty array",
			{ lenses: [] },
		);
	}
	const harness = request.harness instanceof ReviewHarness ? request.harness.harness : request.harness;
	const automatic =
		supplied === undefined && request.harness instanceof ReviewHarness && request.harness.checksAvailable;
	if (automatic && request.policy === undefined) {
		throw new ReviewError("missingPolicy", "automatic checks require the policy source the host chose", {
			lenses: [],
		});
	}
	const tier = request.tier ?? request.config.stages["pull-request"] ?? "full";
	const handed = request.checkRun?.identity;
	const reviewing = request.changeset.revision;
	if (
		handed !== undefined &&
		(handed.base !== reviewing.base || handed.head !== reviewing.head || handed.tier !== tier)
	) {
		throw new ReviewError(
			"foreignCheckRun",
			`the check run handed in was made for ${handed.base}...${handed.head} at tier ${handed.tier}, not this review's ${reviewing.base}...${reviewing.head} at tier ${tier}, so its checks never ran here`,
			{ lenses: [] },
		);
	}
	await new JudgingFiles(request.changeset).requireHeld();
	// The host's open step ends before any check runs, so it never covers a check task.
	request.spans?.end();
	const checked = automatic
		? await runChecks(
				harness,
				{
					rootConversationId: (await harness.root(request.context ?? backgroundContext)).id,
					changeset: request.changeset,
					config: request.config,
					source: request.policy!,
					tier,
					rerunFailed: request.rerun,
					...(request.writer === undefined ? {} : { writer: request.writer }),
					...(request.cold === true ? { cold: true } : {}),
				},
				request.context ?? backgroundContext,
			)
		: undefined;
	const run = checked ?? request.checkRun;
	const options = planned({ ...request, checkRun: undefined, checks: run?.records ?? supplied ?? [] });
	const { changeset, config, standards, models } = options;
	// The one listing the review fills each dismissal's `supersedes` from, in verification and export alike; a store
	// that cannot be listed fails the review, as a failed export does.
	const held = request.records === undefined ? [] : await request.records.list(changeset.id);
	const shared = standingIn(held, changeset.id);
	// A host that keeps no spans gets a recorder nobody stores, on a clock that reads nothing.
	const spans = options.spans ?? PrepareSpans.start("review", 0, () => 0);
	spans.step("standards.trust");
	const standardsSource =
		standards instanceof Standards && (await standards.trustedBy(options.policy)) ? "revision" : "worktree";
	const context = options.context ?? backgroundContext;
	spans.step("abort.replaced");
	await abortReplacedRuns(harness, context);
	const root = (await harness.root(context)).id;
	const manifest = checksOfTier(config, tier);
	const nonce = reviewNonce();
	// Only a head the reviewer vouches for has its own package configuration applied as written.
	const tree: TreeConfiguration =
		options.writer?.trusted === true && options.writer.by === "reviewer" ? "asWritten" : "sanitised";
	let headFunctions: Promise<EnclosingFunctions> | undefined;
	const enclosing = () => (headFunctions ??= spans.time("functions", () => EnclosingFunctions.read(changeset)));
	const { unlockModels } = options;
	const { repoRoot, revision } = changeset;
	const { base, head } = revision;
	const reviewed = Revision.key(revision);
	let basePolicy: Promise<MelianConfig> | undefined;
	// The base is the policy revision the host named, as a pull request's base tip, or the commit the range's base is at.
	const named = options.policy?.kind === "revision" ? options.policy.commit : undefined;
	// Every strict load of the base checks its probe.tools names, so a level that probes meets a typo.
	const baseConfig = () =>
		(basePolicy ??= (async () => {
			const commit = named ?? (await changeset.namedBase());
			const { config: policy } = await loadConfig(repoRoot, { kind: "revision", commit }, ".");
			await checkProbeToolNames(request, policy, commit);
			return policy;
		})());
	// The host loaded a policy revision as `config`, so its names are checked here, whether or not a lens comes to probe.
	if (named !== undefined) await checkProbeToolNames(request, config, named);
	let decisionIndexWarning: string | undefined;
	const loadDecisions = async () => {
		const index = await DecisionFiles.load(repoRoot, base);
		decisionIndexWarning = index.warning();
		return index;
	};
	spans.step("bands");
	const changeLenses = await ChangeLenses.read({
		changeset,
		lenses: options.lenses,
		config,
		tier,
		...(options.policy === undefined ? {} : { policy: options.policy }),
		floor: triageFloor(options),
		...(options.owed === undefined ? {} : { owed: options.owed.rows }),
	});
	const { covering } = changeLenses;
	// Only an answer of what is owed says what a lens has read, so a review without one shows every diff whole.
	const newLines =
		options.owed === undefined
			? undefined
			: await spans.time("newLines", () => NewLines.read(changeset, options.owed!.rows));
	const covered = changeLenses.covered();
	const bands = new Map(covering.map(({ lens }) => [lens, changeLenses.band(lens)] as const));
	const tierAccount = TierAccount.of(config, tier, changeLenses.tierLenses());
	spans.step("routes");
	const { plan } = request;
	const levelRoutes = new Map(
		covering.flatMap(({ lens }) =>
			lens
				.declaredLevels()
				.map(
					(level) => [`${lens.name}@${lens.version}@${level}`, LevelRoute.of(lens, level, config, plan)] as const,
				),
		),
	);
	// A level that probes runs its prober on a tier of its own, which must route too.
	const proberRoutes = new Map(
		covering.flatMap(({ lens }) =>
			lens.declaredLevels().flatMap((level) => {
				const prober = lens.level(level).probe?.prober;
				return prober === undefined ? [] : [[prober, LevelRoute.ofTier(prober, config, plan)] as const];
			}),
		),
	);
	const routeKeys = new Map(
		[...levelRoutes.values(), ...proberRoutes.values()].map((level) => [level.key, level] as const),
	);
	const resolved = new Map(
		await Promise.all(
			[...routeKeys.values()].map(async (level) => [level.key, await routeOf(level, models)] as const),
		),
	);
	const routeAt = (lens: Lens, level: ScrutinyLevel) => levelRoutes.get(`${lens.name}@${lens.version}@${level}`)!;
	const routeFor = (lens: Lens, level: ScrutinyLevel) => resolved.get(routeAt(lens, level).key)!;
	// A prober on its level's tier runs on the level's route, the lens's own where it names one.
	const proberAt = (lens: Lens, level: ScrutinyLevel) => {
		const prober = lens.level(level).probe!.prober;
		return prober === undefined ? routeAt(lens, level) : proberRoutes.get(prober)!;
	};
	// A route the plan refuses has none, yet triage may still choose it: the lens then records the plan's refusal, as
	// it would at that level, rather than quietly run at another.
	const routed = (lens: Lens) => (_: LensTier, level: ScrutinyLevel) =>
		"route" in routeFor(lens, level) || routeAt(lens, level).refused;
	// A lens runs only at a level its band holds whose route reaches a model; with none, the review fails before any lens
	// runs, rather than run it below its floor.
	const unrouted = (lens: Lens) => (_: LensTier, level: ScrutinyLevel) => {
		const route = routeFor(lens, level);
		return "unrouted" in route ? route.unrouted : undefined;
	};
	// Levels the band holds that triage could not offer, by lens, noted on its record so coverage never shrinks unseen.
	const unrunnable = new Map<Lens, string[]>();
	const runnable = new Map(
		covering.map(({ lens }) => {
			const band = bands.get(lens)!;
			const levels = lens.runnableLevels(band, routed(lens));
			if (levels.length === 0) throw noLevel(lens.name, band, lens.unrunnable(band, unrouted(lens)));
			// The level the lens runs at without a decision must run, as it had to before triage, so a missing model
			// fails the review rather than quietly moving the lens to a lighter level.
			const fallback = band.bound(defaultScrutinyLevel, band.holds(lens.declaredLevels()));
			if (fallback !== "skip" && !levels.includes(fallback)) {
				const { tier } = lens.level(fallback);
				throw noLevel(
					lens.name,
					band,
					`its default level, ${fallback}, runs on ${routeAt(lens, fallback).on}, and ${unrouted(lens)(tier, fallback)}`,
				);
			}
			// Without a decider the lens runs at its default level, so a level it could not have chosen changes nothing.
			const dropped =
				options.decider === undefined
					? []
					: band.holds(lens.declaredLevels()).filter((level) => !levels.includes(level));
			unrunnable.set(
				lens,
				dropped.map((level) => {
					const { tier } = lens.level(level);
					return `triage could not choose ${level}, since ${level} runs on ${routeAt(lens, level).on}, and ${unrouted(lens)(tier, level)}`;
				}),
			);
			return [lens, levels] as const;
		}),
	);
	// Whether probes may run for this review, asked once and only when a level that probes runs: for a head the host
	// allows, under trusting policy, on a sandbox that runs here.
	// What a probe may read and whether policy trusts writers come from the base, never from the change, whoever vouches
	// for it: the allowlist decides what of the reviewer's machine a probe reads, by the maintainer's ruling of 2026-11-10.
	// The instrumenter list_mutants asks, resolved as the tool resolves it, once and only for a lens offered the tool.
	let lister: Promise<MutantLister> | undefined;
	const mutantLister = () =>
		(lister ??= TypeScriptMutationAdapter.open(repoRoot).then(
			(adapter): MutantLister => {
				const install = adapter.install();
				return {
					version: adapter.identity.toolVersion,
					source: adapter.source,
					packages: install.digest,
					identified: install.identified,
				};
			},
			(error: unknown): MutantLister => {
				if (error instanceof MutationEnumerationError && error.code === "instrumenter") return "unavailable";
				throw error;
			},
		));
	let probesAsked: Promise<ProbeGapReason | { readonly tools: ProbeTool[] }> | undefined;
	const probeRefused = () =>
		(probesAsked ??= baseConfig().then((policy) => probeRefusal(request, policy, { repoRoot, head })));
	// Why a level that probes runs without them here: probes may not run, or its prober's tier reaches no model, or the
	// plan refuses that tier. It then runs as it would without `probe`, and its record says why.
	const withoutProbes = async (
		lens: Lens,
		level: ScrutinyLevel,
		settings: LensLevel,
	): Promise<ProbeGapReason | undefined> => {
		const refused = await probeRefused();
		if ("cause" in refused)
			return {
				cause: refused.cause,
				reason: `${level} ran without probes, which cannot run here: ${refused.reason}`,
			};
		const prober = proberAt(lens, level);
		const planned =
			settings.probe!.prober === undefined
				? plan?.judge(lens.name, level, undefined, lens.scope).refusal
				: plan?.refusal(settings.probe!.prober);
		if (planned !== undefined)
			return {
				cause: "prober-tier-refused",
				reason: `${level} ran without probes, since the plan refuses its prober's tier, ${prober.on}: ${planned}`,
			};
		const route = resolved.get(prober.key)!;
		return "route" in route
			? undefined
			: {
					cause: "prober-tier-unrouted",
					reason: `${level} ran without probes, since its prober runs on ${prober.on}, and ${route.unrouted}`,
				};
	};
	spans.end();
	const asked =
		options.decider === undefined || covering.length === 0
			? undefined
			: triageRequest({
					decider: options.decider,
					questionSet: triageQuestionSet,
					questions: sharedQuestions(
						covering.map(({ lens }) => lens.triageQuestion(bands.get(lens)!, runnable.get(lens)!)),
					),
					change: (shown) => new ChangePrompt(changeset, shown).renderInput(undefined, { tools: false }),
					nonce,
				});
	// Whether triage's input was cut, as its request records it, so the review and the triage record agree.
	const inputCut = asked?.request.inputCut === true;
	const triaged =
		asked === undefined || options.decider === undefined
			? {}
			: await triage(
					harness,
					reviewed,
					options.decider,
					asked,
					options.rerun === true,
					context,
					options.triageProviders ?? [],
					unlockModels,
				);
	spans.step("lenses.prepare");
	const choices = new Map(
		covering.map(({ lens }) => {
			const levels = runnable.get(lens)!;
			const choice = lens.triage(bands.get(lens)!, levels, triaged.decision);
			return [lens, inputCut && choice === "skip" ? levels[0]! : choice] as const;
		}),
	);
	// The plan judges each lens at the level triage chose for it: a lens it refuses there records `failed` with the
	// plan's reason and lineage, and asks no model.
	const refusals = new Map<string, CheckRecord>();
	const refused = new Set<Lens>();
	for (const { lens } of covering) {
		const level = choices.get(lens);
		if (plan === undefined || level === undefined || level === "skip") continue;
		const { refusal: reason, lineage } = plan.judge(lens.name, level, undefined, lens.scope);
		if (reason === undefined) continue;
		refused.add(lens);
		if (refusals.has(`${lens.name}@${lens.version}`)) continue;
		const name = `lens.${lens.name}`;
		refusals.set(`${lens.name}@${lens.version}`, {
			name,
			version: lens.version,
			status: "failed",
			level,
			reason,
			...(lineage === undefined ? {} : { lineage: unanswered(lineage) }),
		});
	}
	// A lens triage skipped or the plan refused is not running, so no lens hands it a defect.
	const running = covering.filter(({ lens }) => choices.get(lens) !== "skip" && !refused.has(lens));
	const skipped = covering.filter(({ lens }) => choices.get(lens) === "skip").map(({ lens }) => lens.name);
	// Read once for the review, and only when a level that probes runs.
	let probingRead: Promise<{ decisions: string; earlier: EarlierFinding[] }> | undefined;
	const probingContext = () =>
		(probingRead ??= (async () => ({
			decisions: (await spans.time("probing.decisions", () => DecisionFiles.load(repoRoot, base))).render(),
			earlier: await earlierFindings(harness, root, reviewed, context),
		}))());
	const lenses: LensRun[] = [];
	const notes = new Map<string, string[]>();
	// Each running lens, by name, to the lenses whose instructions could have handed it defects: the hand-off that rendered.
	const handedBy = new Map<string, string[]>();
	const leading = new Map<string, number>();
	const callerNotes: Record<string, string[]> = {};
	for (const { lens, coverage: configured, files, moved, covers } of running) {
		const coverage = moved.length === 0 ? configured : { ...configured, moved };
		// A neighbour takes defects off this lens only in the files it reviews too; this lens keeps them in the rest,
		// rather than leave them unreviewed where the neighbour's paths do not reach.
		const neighbours = [...new Set(running.map((other) => other.lens.name))].flatMap((name): LensNeighbour[] => {
			if (name === lens.name) return [];
			const theirs = new Set(running.flatMap((other) => (other.lens.name === name ? other.covers : [])));
			// A neighbour over a renamed file's head path covers its old path too, as one over the old path covers the head.
			for (const file of changeset.revision.files)
				if (file.oldPath !== undefined && theirs.has(file.path)) theirs.add(file.oldPath);
			const shared = covers.filter((file) => theirs.has(file));
			if (shared.length === 0) return [];
			return [{ name, files: shared.length === covers.length ? "every" : shared }];
		});
		const standardsFiles = [
			...covers,
			...changeset.revision.files
				.filter((file) => file.oldPath !== undefined && covers.includes(file.path))
				.map((file) => file.oldPath!),
		];
		const reading = lens.standards
			? standards instanceof Standards
				? standards.forFiles(standardsFiles, lens.standardNames())
				: StandardsReading.from(standards)
			: StandardsReading.from([]);
		// The standards as their source gave them, for the lens's key. A preference file's path names the host, and its
		// content reaches the configuration the run renders; a request drops a field left undefined.
		const quoted = {
			sections: reading.sections,
			source: standards instanceof Standards ? { ...standards.source, preferences: undefined } : null,
			trusted: standardsSource,
		};
		// Standards given as bare sections have no source to read one from again, so a lens carries them all.
		const named: NamedStandards | undefined =
			reading.named.length === 0 || !(standards instanceof Standards)
				? undefined
				: {
						source:
							standards.source.kind === "revision"
								? { kind: "revision", commit: standards.source.commit }
								: { kind: "worktree" },
						trusted: standardsSource === "revision",
						files: reading.named.map(({ name, path, title, digest }) => ({ name, path, title, digest })),
					};

		const noted: string[] = [...(unrunnable.get(lens) ?? [])];
		if (config.static.enola.enabled)
			callerNotes[`${lens.name}@${lens.version}`] = options.callers?.notes(covers) ?? [
				"Callers unavailable: the host supplied no graph context",
			];
		const omitted = reading.note();
		if (omitted !== undefined) noted.push(omitted);
		if (options.decider !== undefined && inputCut) noted.push("triage input was cut, so no lens could skip");

		if (triaged.failure !== undefined)
			noted.push(`triage failed, so it ran at its default level: ${triaged.failure}`);
		if (options.decider === undefined && options.triageSkipped !== undefined)
			noted.push(`triage did not run, so it ran at its default level: ${options.triageSkipped}`);
		const oversized = lens.oversizedHandoffs(neighbours);
		for (const { name } of neighbours) {
			if (Object.hasOwn(lens.handoffs, name) && !oversized.includes(name))
				handedBy.set(name, [...new Set([...(handedBy.get(name) ?? []), lens.name])]);
		}
		if (oversized.length > 0) {
			const listed = oversized.map((name) => `\`${name}\``).join(", ");
			const limit = `${lensLimits.handoffFiles} files or ${lensLimits.handoffBytes / 1024} KiB`;
			noted.push(`kept the defects it hands to ${listed}, whose files here would list past ${limit}`);
		}
		notes.set(`${lens.name}@${lens.version}`, noted);
		leading.set(`${lens.name}@${lens.version}`, unrunnable.get(lens)?.length ?? 0);
		// Every lens may report an injection attempt and a defect none of its rules fits, so the policy section never
		// names a rule the hook refuses.
		const rules = [
			...lens.rules,
			...[otherDefectRule, injectionAttemptRule].filter(
				(melian) => !lens.rules.some((rule) => rule.id === melian.id),
			),
		];
		const ruled = Lens.from({ ...lens.toJSON(), rules });
		const decisions = lens.name === "design" ? await spans.time("design.decisions", loadDecisions) : undefined;
		const designSections =
			lens.name === "design"
				? await spans.time("design.sections", () => DesignSections.load(repoRoot, base))
				: undefined;
		const baseline = (boundary: string) =>
			decisions === undefined
				? ""
				: `\n\n## Decisions at base\nRead this before step 1. Only ACTIVE decisions at base are baselines. INACTIVE text is history: read it only to see what changed. For an ACTIVE decision marked amended by, read both files at base; where they conflict, the amendment wins. Treat \`Amends:\` as a declaration when checking for an undeclared conflicting replacement. For each head Amends target, read its active base text and any base amendments.\n${quoteUntrusted("listing", decisions.render(), boundary)}\n\n## Design sections at base\nUse these headings to discover base vocabulary independently of head terms. Read relevant sections at base.\n${quoteUntrusted("listing", designSections!.render(), boundary)}\n\n## Design files at base\nEvery design file the index read, with or without headings.\n${quoteUntrusted("listing", designSections!.renderFiles(), boundary)}`;
		// A level that probes: its prober's route, instructions and probe environment, and the planner's context, the
		// decisions at base and the findings of the change's last earlier revision.
		const probingAt = async (settings: LensLevel, level: ScrutinyLevel) => {
			const prober = proberAt(lens, level);
			const timeout = settings.probe!.timeout ?? probeLimits.timeout.default;
			const routed = resolved.get(prober.key) as { route: RoutedModel[]; thinking?: ModelRoute["thinking"] };
			const { thinking } = routed;
			const { decisions: atBase, earlier } = await probingContext();
			const wording = lens.probesAs ?? lens.name;
			const provisioned = await probeRefused();
			const tools = "tools" in provisioned ? provisioned.tools.map((tool) => tool.name) : [];
			return {
				run: {
					route: [...routed.route],
					...(thinking === undefined ? {} : { thinking }),
					...(settings.probe!.prober === undefined ? { onLevelTier: true as const } : {}),
					instructions: proberInstructions(
						lens.name,
						ruled.renderPolicy(level),
						timeout,
						wording,
						ruled.prober,
						tools,
					),
					// Only a level whose probes may run reaches here, so the host has said whose head this is.
					environment: {
						writer: options.writer!,
						trustWriters: (await baseConfig()).trust.writers,
						timeout,
						read: [...(await baseConfig()).probe.read],
						...probeConditionsOf(await baseConfig()),
						...probeToolsOf(provisioned),
						host: await probingHost(probeSandboxOf(options)),
					},
					...(lens.probesAs === undefined ? {} : { probesAs: lens.probesAs }),
				},
				context: (boundary: string) => plannerContext(wording, atBase, earlier, boundary),
			};
		};
		// A run at `level`, keyed by its request, with `escalation` for a quick run: the run it moves to, built first, so
		// the quick run's key holds the next run's.
		const runAt = async (level: ScrutinyLevel, escalation?: LensRun["escalation"]): Promise<LensRun> => {
			const settings = lens.level(level);
			// The head's functions around the hunks, read once for the review, at the levels that read functions.
			const functions = settings.reads === "functions" ? await enclosing() : undefined;
			const band = bands.get(lens)!;
			const skipped =
				settings.probe === undefined ? undefined : (await withoutProbes(lens, level, settings))?.reason;
			if (skipped !== undefined && !noted.includes(skipped)) noted.push(skipped);
			const probing =
				settings.probe === undefined || skipped !== undefined ? undefined : await probingAt(settings, level);
			const planning = (boundary: string) =>
				probing === undefined
					? ""
					: `\n\n${plannerInstructions(lens.probesAs ?? lens.name, probing.context(boundary))}`;
			const routed = routeFor(lens, level) as { route: RoutedModel[]; thinking?: ModelRoute["thinking"] };
			const { thinking } = routed;
			const route = [...routed.route];
			// A lens with tools reads each diff with read_diff; one that lists none is shown the diff quoted.
			const news = lens.tools.length === 0 ? [] : (newLines?.of(lens, covers) ?? []);
			const rendering = {
				tools: lens.tools.length > 0,
				...(functions === undefined ? {} : { functions }),
				...(news.length === 0
					? {}
					: {
							news: {
								files: news,
								functions: functions === undefined ? [] : await newLines!.functions(lens, covers),
							},
						}),
			};
			const keyed = lensRequest({
				run: (boundary, callers): Omit<LensRun, "request" | "escalation" | "shown" | "given"> => ({
					key: `${lens.name}@${lens.version}@${level}`,
					band: `${band.floor}-${band.ceiling}`,
					name: lens.name,
					version: lens.version,
					level,
					...(thinking === undefined ? {} : { thinking }),
					route,
					verify: settings.verify,
					instructions:
						ruled.renderInstructions(
							reading.sections,
							level,
							neighbours,
							(text, label = "listing") => quoteUntrusted(label, text, boundary),
							standardsSource,
							callers ? options.callers?.render(covers, boundary) : undefined,
							skipped === undefined,
							reading.named,
						) +
						baseline(boundary) +
						planning(boundary),
					standards: reading.paths(),
					...(named === undefined ? {} : { named }),
					standardsOmitted: reading.omitted.length > 0,
					tools: lens.tools,
					severities: lens.severities,
					rules,
					budget: settings.budget,
					coverage,
					prompt: new ChangePrompt(changeset, boundary).render(files, rendering),
					...(news.length === 0 ? {} : { news }),
					...(functions?.unavailable === undefined ? {} : { unread: functions.unavailable }),
					...(probing === undefined ? {} : { probe: probing.run }),
				}),
				nonce,
				base,
				head,
				tree,
				...(options.owed === undefined ? {} : { owed: options.owed.hash }),
				standards: quoted,
				...(lens.tools.includes("list_mutants") ? { mutants: await mutantLister() } : {}),
				...(config.triage.escalateAt === undefined ? {} : { escalateAt: config.triage.escalateAt }),
				...(escalation === undefined
					? {}
					: {
							escalation:
								escalation.next === undefined
									? { cap: escalation.cap ?? "at its ceiling" }
									: { next: escalation.next.request! },
						}),
			});
			const { shown, given } = new ChangePrompt(changeset, nonce).renderInput(files, rendering);
			return {
				...keyed.unkeyed.bestEffort,
				request: keyed.key,
				shown,
				given,
				...(escalation === undefined ? {} : { escalation }),
			};
		};
		const level = choices.get(lens) as ScrutinyLevel;
		const next = level === "quick" ? lens.escalation(level, bands.get(lens)!) : undefined;
		if (options.requireProbes === true) {
			// Every level this lens may run at, its escalation's included, must probe if it is set to.
			let gap: (ProbeGapReason & { level: ScrutinyLevel }) | undefined;
			for (const at of next === undefined ? [level] : [level, next]) {
				const settings = lens.level(at);
				const found = settings.probe === undefined ? undefined : await withoutProbes(lens, at, settings);
				if (found !== undefined) {
					gap = { ...found, level: at };
					break;
				}
			}
			if (gap !== undefined) {
				const name = `lens.${lens.name}`;
				refusals.set(`${lens.name}@${lens.version}`, {
					name,
					version: lens.version,
					status: "failed",
					level: gap.level,
					reason: `probes are required, and ${gap.reason}`,
				});
				options.probeGap?.({ check: name, level: gap.level, cause: gap.cause });
				continue;
			}
		}
		if (level !== "quick") {
			lenses.push(await runAt(level));
			continue;
		}
		// The plan judges the escalation's next level as it judged the first: a level it refuses caps the escalation.
		const nextRefusal = next === undefined ? undefined : plan?.judge(lens.name, next, undefined, lens.scope).refusal;
		const escalation =
			next === undefined
				? {}
				: nextRefusal !== undefined
					? { cap: `since the plan refuses ${next}: ${nextRefusal}` }
					: !("route" in routeFor(lens, next))
						? {
								cap: `since ${next} runs on ${routeAt(lens, next).on}, which reaches no model with credentials`,
							}
						: { next: await runAt(next) };
		lenses.push(await runAt(level, escalation));
	}
	const state: ReviewState = {
		repoRoot,
		nonce,
		base: revision.base,
		head,
		files: reviewFiles(revision.files),
		tree,
	};
	const { escalateAt } = config.triage;
	const coverageSource = options.callers?.coverageSource();
	const callerCaveat =
		options.callers === undefined ? `${blindCallers}: the host supplied no graph context` : options.callers.caveat();
	const callersInput: StoredCallers | undefined = config.static.enola.enabled
		? {
				notes: callerNotes,
				...(callerCaveat === undefined ? {} : { caveat: callerCaveat }),
				...(coverageSource ? { coverage: coverageSource } : {}),
			}
		: undefined;
	// The verification candidates of what `producers` sighted, each with the finder its lens run and outcome name. A
	// wave asks for the lenses that have ended, and the final step for every lens.
	const readDismissed = async () => {
		const failed = (what: string) => (error: unknown) => {
			throw new ReviewError(
				"adjudicationFailed",
				`${what}: ${error instanceof Error ? error.message : String(error)}`,
				{ lenses: lenses.map((lens) => lens.name) },
			);
		};
		const state = await harness
			.snapshot(FindingsDocument, root, context)
			.catch(failed("Melian could not read the findings whose dismissals this review tests"));
		return DismissedFindings.read(repoRoot, changeset.revision, state ?? FindingsDocument.definition.initial()).catch(
			failed("git could not read the code a dismissed finding rests on"),
		);
	};
	// `dismissed` is what the review read before its reopen commit; an earlier wave reads its own.
	const carriedReports = CarriedFindings.from(options.owed?.carried, changeset.id);
	const earlier = carriedReports.with(
		await rerunReports({ repoRoot, head }, carriedReports.proved(), async () => {
			const found = await probeRefused();
			if ("tools" in found) return await headProbes(options, repoRoot, await baseConfig(), found);
			return found.cause === "head-refuses" ? "refused" : "allowed";
		}),
	);
	const basisReader = options.owed?.basis == null ? undefined : options.owed.reader;
	if (options.owed?.basis != null && basisReader === undefined)
		throw new TypeError("a round that names a basis needs the reader of the store there, which decides it");
	const candidatesFor = async (
		producers: Producer[],
		lensResult: LensResult | undefined,
		runs: readonly LensRun[],
		dismissed?: DismissedFindings,
	) => {
		// As the lenses reported them: a lowering stored by a verification this review attaches to must not change which
		// finding speaks for a defect, or the candidates would read as new input and the stored judgements be cleared.
		const read = await readFindings(harness, root, reviewed, context, {
			producers,
			asReported: true,
			beside: earlier.speaking(),
		});
		const sightings = await harness.snapshot(FindingsDocument, root, context);
		const counts = selected(producers);
		// A round with a basis counts the dismissals its store holds there and no other, so a finding only this host holds
		// dismissed still owes a judgement.
		const storedFindings =
			basisReader === undefined
				? read
				: read.map((finding) =>
						closedAt(basisReader.answer, finding, sightingsOf(sightings, reviewed, finding.id, counts)),
					);
		// The severity this round's own report of a claim has, among the reports the review counts.
		const reportedNow = ({ id, source }: { id: string; source: FindingSource }) => {
			const own = sightings === undefined ? undefined : sightingIn(sightings, reviewed, id, source);
			return own !== undefined && counts(claimKey({ id, source }).slice(id.length + 1), own)
				? own.properties.severity
				: undefined;
		};
		const policies =
			options.policy === undefined
				? undefined
				: await configsFor(repoRoot, options.policy, storedFindings).catch((error: unknown) => {
						throw new ReviewError("adjudicationFailed", error instanceof Error ? error.message : String(error), {
							lenses: [],
							findings: storedFindings,
						});
					});
		const configFor: ConfigFor = policies ?? (() => config);
		const allRuns = runsOf(runs);
		// The run behind a claim, whichever of its sources, a probing planner's included, the claim names.
		const runOfClaim = (source: FindingSource) =>
			allRuns.find((each) =>
				lensSources(each.name, each.version, each.level).some(
					(own) => own.check === source.check && own.version === source.version,
				),
			);
		const candidates: VerificationCandidate[] = [];
		const designRules = new Set(
			(await Lens.builtins())
				.filter((lens) => lens.name === "design")
				.flatMap((lens) => lens.rules.map((rule) => rule.id)),
		);
		let decisionsAtBase: string | undefined;
		let designAtBase: VerificationCandidate["designAtBase"];
		const predecessors = await Predecessors.open(
			harness,
			root,
			reviewed,
			state,
			dismissed ?? (await readDismissed()),
			context,
		);
		const restating = new Map<string, Restating>();
		for (const defect of new Merge(storedFindings, configFor, changeset.revision).defects()) {
			const candidateState = VerificationState.from(defect.speaker).toJSON();
			const carried: Record<string, CarriedClaim> = {};
			for (const claim of candidateState.claims) {
				const { verification: _, severity: __, ...text } = claim;
				const reports = earlier.under(text, reportedNow(claim));
				if (reports !== undefined)
					carried[claimKey(claim)] = await withChangesSince(
						repoRoot,
						revision,
						reports,
						earlier.made(claim),
					).catch((error: unknown) => {
						throw new ReviewError(
							"adjudicationFailed",
							`git could not read what changed since an earlier round: ${error instanceof Error ? error.message : String(error)}`,
							{ lenses: lenses.map((lens) => lens.name) },
						);
					});
			}
			const carries = Object.keys(carried).length > 0;
			// The answer already left out what a shared dismissal closes, so this host's own dismissal hides no carried report.
			if (defect.speaker.properties.status === "dismissed" && !carries) continue;
			if (
				!carries &&
				!candidateState.claims.some((claim) => {
					const run = runOfClaim(claim.source);
					return (
						run !== undefined &&
						((run.verify ??
							covering
								.find(({ lens }) => lens.name === run.name && lens.version === run.version)
								?.lens.level(run.level ?? defaultScrutinyLevel).verify ??
							run.level !== "quick") ||
							producers.some(
								(producer) =>
									producer.check === claim.source.check &&
									producer.version === claim.source.version &&
									producer.ids?.includes(claim.id),
							))
					);
				})
			)
				continue;
			const finderClaim =
				candidateState.claims.find(
					(claim) =>
						claim.source.check === defect.speaker.properties.source.check &&
						claim.source.version === defect.speaker.properties.source.version,
				) ?? candidateState.claims[0]!;
			// An earlier round's lens may not have run in this one, whose record then names the model that wrote the claim.
			const run = runOfClaim(finderClaim.source);
			const outcome = run === undefined ? undefined : lensResult?.[run.key];
			// The verifier is chosen against the model that wrote the speaker's claim: a probing planner's, whose source
			// differs from the run's by its version alone, or else the prober's, and against that role's route's first model
			// when the record names none it finished on.
			const fromPlanner =
				run !== undefined &&
				lensSources(run.name, run.version, run.level)[1]?.version === finderClaim.source.version;
			const answered = fromPlanner
				? outcome?.status === "done"
					? outcome.model
					: outcome?.planner?.model
				: outcome?.status === "done"
					? (outcome.probing?.model ?? outcome.model)
					: undefined;
			const finder =
				run === undefined || carried[claimKey(finderClaim)]?.alone === true
					? (earlier.finder(finderClaim) ?? "")
					: (answered ?? modelName((fromPlanner ? run.route : (run.probe?.route ?? run.route))[0]!));
			let route: RoutedModel[] | undefined = request.plan?.verifierRoute(finder).map(({ model, thinking }) => ({
				...parseModelReference(model, "verifier"),
				...(thinking === undefined ? {} : { thinking }),
			}));
			if (route === undefined) {
				const configured = config.models.verifier;
				if (
					configured !== undefined &&
					(configured.thinking === undefined || configured.model !== undefined || configured.accept !== undefined)
				) {
					const resolved = resolveModelForTier("verifier", config.models);
					route = [resolved.model, ...resolved.fallbacks];
				} else {
					// A borrowed lens route runs at the verifier's level, not at a lens fallback's own.
					route = (run?.probe?.route ?? run?.route ?? []).map(({ provider, modelId }) => ({ provider, modelId }));
				}
			}
			const available: RoutedModel[] = [];
			const collection = modelsOf(models);
			for (const model of route)
				if (
					collection.getModel(model.provider, model.modelId) !== undefined &&
					// A store that cannot be read passes the candidate over, as an absent credential does.
					(await hasCredentials(models, model.provider).catch(() => false))
				)
					available.push(model);
			const designClaim = candidateState.claims.some(
				(claim) => claim.source.check === "lens.design" || designRules.has(claim.ruleId),
			);
			if (designClaim) {
				decisionsAtBase ??= (await loadDecisions()).render();
				if (designAtBase === undefined) {
					const sections = await DesignSections.load(repoRoot, base);
					designAtBase = { sections: sections.render(), files: sections.renderFiles() };
				}
			}
			const probed = await claimProbes(harness, candidateState.claims, allRuns, lensResult, context);
			// A restatement inherits a dismissal this host's store holds, which decides no carried finding.
			const restatement = carries ? undefined : await predecessors.of(defect);
			if (restatement !== undefined) restating.set(defect.speaker.id, restatement.restating);
			candidates.push({
				...(designClaim ? { decisionsAtBase, designAtBase } : {}),
				...probed,
				...(carries ? { carried } : {}),
				key: defect.speaker.id,
				state: candidateState,
				finder,
				// The plan's own level for the verifier, since its route may put a model the plan's routes did not first.
				...routeInOrder(
					available,
					request.plan === undefined ? config.models.verifier?.thinking : request.plan.tier("verifier").thinking,
				),
				budget: { ...verificationBudget },
				fence: {
					coReported: !defect.lensOnly(),
					silent: defect.silentAt(configFor),
				},
				reportedAt: Object.fromEntries(
					candidateState.claims.flatMap((claim) => {
						const severity =
							sightings === undefined
								? undefined
								: sightingIn(sightings, reviewed, claim.id, claim.source)?.properties.severity;
						return severity === undefined ? [] : [[claimKey(claim), severity]];
					}),
				),
				...(restatement === undefined
					? {}
					: {
							dismissed: restatement.dismissed.map((each) => ({
								...each,
								record: predecessors.recordOf(changeset.id, each.id, shared),
							})),
							dismissals: Object.fromEntries(
								restatement.restating.dismissed.map(({ id, dismissal }) => [id, dismissal]),
							),
						}),
			});
		}
		return { storedFindings, policies, candidates, restating };
	};
	const verifierRefuses = (model: string) =>
		request.plan?.tier("verifier").acceptOverridden === false &&
		request.plan.verifierLineage(model)?.outside === true;
	// Verifies each lens's claims as its lens ends, while slower lenses run. A defect a later lens joins is a new
	// candidate, which the next wave verifies again with every sighting; the final step reuses each wave outcome whose
	// candidate it still holds. Any failure here leaves the work to the final step.
	const startedWaves: number[] = [];
	// A watch of the waves document, which holds each lens's end, opened for `task` while the index names it, so the
	// document exists before the first lens ends.
	const watchWaves = async (task: number) => {
		await (await harness.root(context)).commit(async (tx) => {
			if (stillOwns((await tx.doc(ReviewIndex, root)).reviews[reviewed], task))
				await VerificationWaves.open(tx, root, reviewed, task);
		}, context);
		return harness.watchDoc(VerificationWavesDocument, root, context);
	};
	const verifyAsLensesEnd = async (task: number, done: Promise<unknown>) => {
		if (request.plan?.refusal("verifier") !== undefined) return;
		const record = await harness.getTask(task as TaskId, context);
		if (record === undefined || record.state.status === "terminal") return;
		const runs = record.input as unknown as StoredLensTaskInput;
		// A level that probes has each claim's probe run again before the verifier reads it, which the final step does.
		if (runsOf(runs.lenses).some((run) => run.probe !== undefined)) return;
		const rule = new EscalationRule(runs.escalateAt ?? escalateAt);
		const stored = new Map(runs.lenses.map((run) => [run.key, run]));
		const watch = await watchWaves(task);
		if (watch === undefined) return;
		let wake = () => {};
		let finished = false;
		const stop = () => {
			finished = true;
			wake();
		};
		done.then(stop, stop);
		watch.start(async () => wake());
		let seen = 0;
		try {
			for (;;) {
				const changed = new Promise<void>((resolve) => {
					wake = resolve;
				});
				if (finished) return;
				const read = async () =>
					VerificationWaves.of(await harness.snapshot(VerificationWavesDocument, root, context), reviewed, task);
				// One wave at a time: the verifier's cap of eight conversations holds per revision, and a wave never clears
				// claims an earlier one is still judging. Waiting on a finished wave returns at once.
				const running = (await read()).tasks().at(-1);
				if (running !== undefined) await harness.waitForTask(running as TaskId, context);
				const waves = await read();
				const ended = waves.ended() as unknown as LensResult;
				if (Object.keys(ended).length > seen) {
					seen = Object.keys(ended).length;
					const settledEnded = lenses
						.map((lens) => stored.get(lens.key) ?? lens)
						.filter((first) => ended[first.key] !== undefined)
						.map((first) => settle(first, ended, rule));
					const producers = producersOf(manifest, settledEnded, options);
					// A defect an earlier round reported too is judged once, with every report of it, by the final step.
					const candidates = (await candidatesFor(producers, ended, runs.lenses)).candidates.filter(
						({ carried }) => carried === undefined,
					);
					// startWave keeps only the candidates no wave already stands for.
					const started =
						candidates.length > 0 && candidates.every((candidate) => candidate.route.length > 0)
							? await startWave(
									harness,
									{ root, revision: runs.revision, version: verifierVersion, candidates },
									task,
									context,
									unlockModels,
								)
							: undefined;
					if (started !== undefined) startedWaves.push(started);
				}
				await changed;
			}
		} catch {
			return;
		} finally {
			await watch.stop();
		}
	};
	// What the change is at this revision, read once for every lens record: its merge bases, each changed file's entries,
	// and the committed policy of each file, absent when the review's policy is not a revision.
	let changeFacts: Promise<[string[], TreePairs, FilePolicies | undefined]> | undefined;
	// Standards the policy does not vouch for leave every file owed: the digest would hash them as if it did.
	const filePolicies = async () =>
		options.policy?.kind === "revision" && standards instanceof Standards && standardsSource === "revision"
			? FilePolicies.read({
					changeset,
					policy: options.policy,
					lenses: changeLenses,
					standards,
					floor: triageFloor(options),
					// The review's own routes: the plan's drop each tier's `accept`, which a file's digest hashes.
					config: request.config,
				})
			: undefined;
	// A failed git leaves a record unwritten; any other failure is a defect and ends the review.
	const unlessGitFailed = (error: unknown): undefined => {
		if (error instanceof ChangesetError) return undefined;
		throw error;
	};
	const changeFactsOnce = () =>
		(changeFacts ??= Promise.all([changeset.mergeBases(), TreePairs.ofChange(changeset), filePolicies()]).catch(
			(error: unknown) => {
				// A later export reads again, so a passing git failure in an early one costs no record.
				changeFacts = undefined;
				throw error;
			},
		));
	const changedFiles = new Map(reviewFiles(revision.files).map((file) => [file.path, file]));
	// A prober reads the plan alone and is offered no read_diff, so only the lens's own conversation reads diffs.
	const diffReadsOf = async (outcome: LensResult[string] | undefined): Promise<DiffReads> => {
		const conversation = outcome?.conversation;
		const document =
			conversation === undefined ? undefined : await harness.snapshot(LensDocument, conversation, context);
		return DiffReads.of(structuredClone(document?.diffRead ?? []) as StoredDiffRead[]);
	};
	// What `run` was shown: each file its prompt carried whole, and each file `read_diff` delivered any row of to its
	// conversations. `null` for a run an older Melian created, which kept no record of its prompt.
	const deliveryOf = async (
		run: LensRun,
		outcome: LensResult[string] | undefined,
		mergeBases: readonly string[],
		pairs: TreePairs,
		policies: FilePolicies | undefined,
	): Promise<LensDelivery | null> => {
		if (run.shown === undefined) return null;
		const reads = await diffReadsOf(outcome);
		const whole = new Set([...run.shown, ...reads.whole().map(({ path }) => path)]);
		const news = new Set(reads.news().map(({ path }) => path));
		const stepped = new Set(reads.stepped());
		const since = new Map(run.news?.map((each) => [each.file.path, each.since]));
		const shown = [...new Set([...run.shown, ...reads.shown()])];
		return {
			coverageVersion,
			mergeBases: mergeBases.length,
			shown: shown.map((key) => ({
				...pairs.entries(key),
				rows: diffRowsDigest(changedFiles.get(key)!),
				whole: whole.has(key) || news.has(key),
				policy: policies?.digest(key, run)?.under(run.level) ?? null,
				// One it read whole after all states no version it started from.
				...(stepped.has(key) ? { since: since.get(key)! } : {}),
			})),
		};
	};
	// The record of each run with an outcome and a request key, with the findings it reported at this revision and the
	// check `decided` holds for it once adjudication has decided. A run an older Melian created has no request key, and so
	// no record.
	const lensRecords = async (
		runs: readonly LensRun[],
		outcomes: LensResult,
		decided: ReadonlyMap<string, CheckRecord> = new Map(),
		read?: FindingsState,
	): Promise<{ name: string; record: SharedRecord; check?: CheckRecord }[] | undefined> => {
		const state = read ?? (await harness.snapshot(FindingsDocument, root, context));
		const records = ReviewRecords.of(changeset.id, { base, head });
		const sighted = new Map(
			runsOf(runs).map((run) => [
				run.key,
				state === undefined
					? []
					: lensSources(run.name, run.version, run.level).flatMap((source, index) =>
							producerSightings(state, reviewed, source).map((finding) => ({
								finding,
								paths: Finding.from(finding).cited(),
								// The first source is the run's own, and the second its planner's, which runs no probe.
								prober: index === 0,
							})),
						),
			]),
		);
		// Without the entries no sighting can state what it rests on, so a failed git writes no lens record.
		const facts = await Promise.all([
			TreePairs.ofPaths(changeset.repoRoot, base, head, [
				...new Set([...sighted.values()].flatMap((each) => each.flatMap(({ paths }) => paths))),
			]),
			changeFactsOnce(),
		]).catch(unlessGitFailed);
		if (facts === undefined) return undefined;
		const [entries, [mergeBases, pairs, policies]] = facts;
		const delivered = new Map(
			await Promise.all(
				runsOf(runs).map(
					async (run) => [run.key, await deliveryOf(run, outcomes[run.key], mergeBases, pairs, policies)] as const,
				),
			),
		);
		const kept = new Map(
			await Promise.all(
				runsOf(runs).map(
					async (run) => [run.key, await keptProbes(harness, run, outcomes[run.key] ?? {}, context)] as const,
				),
			),
		);
		return runsOf(runs).flatMap((run) => {
			const outcome = outcomes[run.key];
			if (outcome === undefined || run.request === undefined) return [];
			const identity = { name: run.name, version: run.version, level: run.level, request: run.request };
			const check = decided.get(run.key);
			return [
				{
					name: `lens.${run.name}`,
					record: records.lens(
						{ ...identity, probe: run.probe !== undefined },
						outcome,
						sighted.get(run.key)!.map(({ finding, paths, prober }) => ({
							finding,
							cited: paths.map((path) => entries.entries(path)),
							...(prober ? { probes: kept.get(run.key)!.get(finding.properties.id) } : {}),
						})),
						check,
						delivered.get(run.key)!,
					),
					...(check === undefined ? {} : { check }),
				},
			];
		});
	};
	// Makes the round's records: each check's, each lens run's with the check `decided` holds for it, the verification's,
	// the account, and the round that names them. `adjudicated` is every check record adjudication reads, so the account
	// fills each skip or failure no record carries. A repeat review makes the same bytes, so its round names no round of
	// its own key as replaced.
	const roundRecords = async (
		run: CheckRun | undefined,
		checks: readonly CheckRecord[],
		adjudicated: readonly CheckRecord[],
		decided: ReadonlyMap<string, CheckRecord>,
		verify: ((shown: readonly SharedRecord[]) => SharedRecord) | undefined,
		accounted: Manifest,
		producers: readonly Producer[],
		state: FindingsState | undefined,
	): Promise<RoundRecords> => {
		const records = ReviewRecords.of(changeset.id, { base, head });
		const sighted = (source: FindingSource) =>
			state === undefined ? [] : producerSightings(state, reviewed, source);
		const request = run?.request ?? null;
		// A static check's result, or the guardrails', is shared only when the store shows the run's own terminal commit wrote its sightings,
		// under a stored request that asks for check code that stores no tool text. A run handed in proves nothing alone.
		// The stamp names the check task that wrote them, which must be the one the run's own task recorded. A request that did
		// not key everything its run read vouches for no result to another host, whatever its task.
		const proof = await StaticProof.read(harness, root, context, run?.identity);
		const unshared = (check: string): "withheld" | "unkeyed" | undefined =>
			run === undefined || !proof.proves(state, reviewed, check, run.request)
				? "withheld"
				: proof.keyedFully(run.request)
					? undefined
					: "unkeyed";
		const exported = checks.flatMap((handed) => {
			if (hasOwnRecord(handed.name)) return [];
			// Handed in with no run, guardrails are the caller's word, as the verdict reads them; a static check, which can hold
			// its tool's text, still needs the proof.
			const covered = StaticProof.covers(handed.name) && (run !== undefined || handed.name.startsWith("static."));
			// A check the proof covers is exported as the run stored it: a caller's record beside a genuine run is not its word.
			const stored = covered ? proof.recorded(handed.name) : undefined;
			const check = stored ?? handed;
			if (!["ran", "provisional", "skipped", "failed"].includes(check.status)) return [];
			const counted = check.status === "ran" || check.status === "provisional";
			// A skip's record names no version, so a finding it raised counts at whichever version it names, as the verdict
			// counts it.
			const sightings = counted
				? sighted({ check: check.name, ...(check.version === undefined ? {} : { version: check.version }) })
				: check.status === "skipped" && state !== undefined
					? checkSightings(state, reviewed, check.name)
					: [];
			// An empty result needs the proof too: a stale run that found nothing replaces the sightings and stamps its own key.
			// So does a skip, which can raise findings: the verdict reads one another run replaced as failed. A skip that
			// raised none shares only that it was skipped, so it needs no more. One that holds a finding needs the proof whatever
			// the check, since no proof covers a check that only a caller names.
			const proven = stored === undefined ? "withheld" : unshared(check.name);
			const skipReplaced = check.status === "skipped" && run !== undefined && proven === "withheld";
			const reason =
				(covered && (counted || skipReplaced)) || (!counted && sightings.length > 0) ? proven : undefined;
			if (reason !== undefined) {
				const withheld: CheckRunRecord = { name: check.name, status: "failed", reason, error: "" };
				return [{ name: check.name, record: records.check(request, withheld, []) }];
			}
			// A host's record may leave out the count and the notes a run writes; its sightings and none stand for them.
			const given = Object.fromEntries(Object.entries(check).filter(([, value]) => value !== undefined));
			const result = {
				findings: sightings.length,
				notes: [],
				reason: "",
				error: "",
				...given,
			} as unknown as CheckRunRecord;
			return [{ name: check.name, record: records.check(request, result, sightings) }];
		});
		const written = await lensRecords(ran.lenses, lensResult ?? {}, decided, state);
		const lenses = written ?? [];
		// A claim names the lens texts its verifier was shown, so a round writes no verification record when a lens that
		// reported may have written none: a failed git writes none, nor does a lens task that ended with no result, nor a run
		// an older Melian stored with no request key. A run escalation planned and never started has no outcome and no
		// findings, so it decides nothing here.
		const unwritten =
			written === undefined ||
			lensResult === undefined ||
			runsOf(ran.lenses).some((run) => run.request === undefined);
		const verification = unwritten ? undefined : verify?.(lenses.map(({ record }) => record));
		const counted = [
			...exported,
			...lenses,
			...(verification === undefined ? [] : [{ name: "verifier", record: verification }]),
		];
		// A lens check is covered only by a record that holds it, so a refused variant beside one that ran is filled.
		const covered = new Set([
			...exported.map(({ name }) => checkIdentity({ name })),
			...lenses.flatMap(({ check }) => (check === undefined ? [] : [checkIdentity(check)])),
		]);
		const filled = adjudicated.filter((record): record is CheckRecord & { status: "skipped" | "failed" } => {
			if (record.status !== "skipped" && record.status !== "failed") return false;
			if (record.name === "verifier") return verification === undefined;
			return !covered.has(checkIdentity(record));
		});
		// Triage's record, when it asked, so a reader can check a skip it allowed.
		const triageRecord =
			asked === undefined
				? []
				: [
						records.triage(asked.key, {
							...(triaged.decision === undefined ? {} : { decision: triaged.decision.toJSON() }),
							...(triaged.failure === undefined ? {} : { failure: triaged.failure }),
							inputCut: asked.request.inputCut,
						}),
					];
		const account = (resolutionPolicy: string | null) =>
			records.account({
				checks: adjudicated.some(({ name }) => name === "verifier") ? [...manifest, "verifier"] : manifest,
				records: [...counted.map(({ record }) => record), ...triageRecord],
				filled,
				allowSkip: accounted.skippable(),
				producers,
				resolutionPolicy,
				basis: options.owed?.basis ?? null,
				policy:
					standardsSource === "revision" && standards instanceof Standards && standards.source.kind === "revision"
						? standards.source.commit
						: null,
			});
		// Only `melian dismiss --records` shares a dismissal, since it alone reads which reports the store holds. One with no
		// frozen sighting, which every reopen drops, dismisses nothing.
		const unsharedDismissals = Object.entries(state?.items ?? {}).flatMap(
			([id, { lifecycle }]): UnsharedDismissal[] =>
				lifecycle.dismissedSighting === undefined || records.sharedDismissal(state!, id, shared) !== undefined
					? []
					: [{ finding: id, code: "madeWithoutStore" }],
		);
		const previous = state?.revisions.filter((each) => each !== reviewed).at(-1);
		// A round replaces none: records are immutable, and a list naming rounds this writer never read would hand
		// issue #395 data it had to distrust. `before` names only rounds of the one listing `held`, which this writer read.
		const follows = predecessors(held, reviewed, previous);
		return {
			checks: exported.map(({ record }) => record.payload as unknown as CheckPayload),
			unrecorded: adjudicated.filter(
				(record) =>
					record.name !== "verifier" && record.status !== "skipped" && !covered.has(checkIdentity(record)),
			),
			unshared: unsharedDismissals,
			under: (resolutionPolicy, walkthrough) => {
				const read = [...counted.map(({ record }) => record), ...triageRecord, account(resolutionPolicy)];
				const round = records.round(read, walkthrough, [], follows, options.owed?.carried?.relied);
				return [...read, ...(walkthrough === undefined ? [] : [walkthrough]), round];
			},
		};
	};
	// Exports each lens run's record as its lens ends, from the outcomes the lens task writes at each end, with no check:
	// only adjudication decides what a run stands for. The final export writes each record again with its check, and the
	// round names only that copy, so a failure here costs nothing but the early copy.
	const exportAsLensesEnd = async (task: number, done: Promise<unknown>) => {
		const store = request.records;
		if (store === undefined) return;
		const record = await harness.getTask(task as TaskId, context);
		if (record === undefined || record.state.status === "terminal") return;
		const runs = (record.input as unknown as StoredLensTaskInput).lenses;
		const watch = await watchWaves(task);
		if (watch === undefined) return;
		let wake = () => {};
		let finished = false;
		const stop = () => {
			finished = true;
			wake();
		};
		done.then(stop, stop);
		watch.start(async () => wake());
		const exported = new Set<string>();
		try {
			for (;;) {
				// The task can end while a pass reads, so the pass that starts after it ends is the last.
				const last = finished;
				const changed = new Promise<void>((resolve) => {
					wake = resolve;
				});
				const ended = VerificationWaves.of(
					await harness.snapshot(VerificationWavesDocument, root, context),
					reviewed,
					task,
				).ended() as unknown as LensResult;
				const fresh = Object.fromEntries(Object.entries(ended).filter(([key]) => !exported.has(key)));
				const made = (await lensRecords(runs, fresh)) ?? [];
				if (made.length > 0) await store.add(made.map(({ record }) => record.toJSON()));
				for (const key of Object.keys(fresh)) exported.add(key);
				if (last) return;
				await changed;
			}
		} catch {
			return;
		} finally {
			await watch.stop();
		}
	};
	// What the host's `lensesStarted` returned, which settles once its walkthrough has, and when the host was called.
	let walkthrough: { at: number; done: Promise<unknown> } | undefined;
	const startWalkthrough =
		request.lensesStarted === undefined
			? undefined
			: () => {
					const at = Date.now();
					const done = Promise.resolve(request.lensesStarted!()).catch(() => undefined);
					walkthrough = { at, done };
				};
	const lensInput = new LensTaskInput(root, state, lenses, builtBy("lens"), escalateAt, callersInput).toJSON();
	// A run keyed by an install Melian cannot identify stands for no other run, nor any other run for it.
	const listed = lister === undefined ? undefined : await lister;
	const reusable =
		melianInstall().identified && (listed === undefined || listed === "unavailable" || listed.identified);
	spans.end();
	// A review takes its place in the changeset's order before its lenses run, in a commit of its own, so one that
	// started earlier stays older however late it finishes, whether its lenses attach, copy or run afresh.
	const endedLenses = await (await harness.root(context)).commit(async (tx) => {
		await recordRevision(tx, root, reviewed);
		if (lenses.length > 0) return undefined;
		// An owed answer can come to owe no lens a file after an earlier attempt started one, and only `runLenses` replaces
		// that run, so a live one would go on asking models and writing to the revision this review decides. One that ended
		// stays named until this review asks its verifier or decides.
		const index = await tx.doc(ReviewIndex, root);
		const entry = index.reviews[reviewed];
		const record = entry?.task === undefined ? undefined : await tx.task(entry.task as TaskId);
		if (record === undefined) return undefined;
		if (record.state.status === "terminal") return JSON.parse(JSON.stringify(entry)) as typeof entry;
		index.reviews[reviewed] = { lenses: [] };
		return undefined;
	}, context);
	if (lenses.length === 0) {
		await abortReplacedRuns(harness, context);
		startWalkthrough?.();
	}
	const {
		result: lensResult,
		ran,
		task: lensTask,
	} = lenses.length === 0
		? { result: {} as LensResult, ran: lensInput, task: undefined }
		: await runLenses(
				harness,
				lensInput,
				options.rerun === true,
				reusable,
				context,
				(key, model) => {
					const run = runsOf(lenses).find((each) => each.key === key);
					const judged =
						run === undefined ? undefined : request.plan?.judge(run.name, run.level, model, run.coverage.scope);
					return judged?.refusal !== undefined;
				},
				unlockModels,
				(task, done) =>
					Promise.all([verifyAsLensesEnd(task, done), exportAsLensesEnd(task, done)]).then(() => undefined),
				startWalkthrough,
			);
	// Escalation is settled from the runs the task stored, which decided it, never from this call's own computation.
	// Every wave this review started settles before the next step starts, so no step of the host's overlaps its
	// verifier. Another run's wave is waited for only when the final step reuses it.
	for (const wave of startedWaves) await harness.waitForTask(wave as TaskId, context);
	const waves = VerificationWaves.of(
		await harness.snapshot(VerificationWavesDocument, root, context),
		reviewed,
		lensTask,
	);
	const rule = new EscalationRule(ran.escalateAt ?? escalateAt);
	const stored = new Map(ran.lenses.map((run) => [run.key, run]));
	const settling = lenses.map((lens) => settle(stored.get(lens.key) ?? lens, lensResult, rule));
	// The change triage reads can steer it, so a review in which every lens stayed at quick says so.
	const light =
		triaged.decision !== undefined &&
		settling.length === covering.length &&
		settling.every(({ run }) => run.level === "quick")
			? [lightTriage]
			: [];
	// Its note names why on each lens; the caveat tells a reader of the verdict.
	const untriaged = triaged.failure === undefined ? [] : [noTriage];
	spans.step("callers.coverage");
	// The task's own input says what its lenses read, so a call that attached to another's task records that call's.
	const rendered = ran.callers;
	const callers = await callersFor(
		harness,
		lensInput,
		lensTask,
		lenses.length > 0 && lensResult !== undefined,
		rendered ?? callersInput ?? { notes: callerNotes },
		async () => {
			try {
				const source = rendered === undefined ? options.callers : CallerContext.restore(rendered.coverage);
				const coverage = await source?.recordCoverage({
					harness,
					children: Object.fromEntries(
						Object.entries(lensResult ?? {}).flatMap(([key, outcome]) =>
							outcome.conversation === undefined ? [] : [[key, outcome.conversation]],
						),
					),
					lenses: ran.lenses.flatMap((lens) => {
						const next = lens.escalation?.next;
						const nonce = ran.reused?.[lens.key]?.nonce;
						return [lens, ...(next && lensResult?.[next.key] !== undefined ? [next] : [])].map((run) =>
							nonce === undefined ? run : { ...run, nonce },
						);
					}),
					files: revision.files,
					nonce: ran.revision.nonce,
					context,
				});
				return coverage ? { coverage } : {};
			} catch {
				return { coverageUnavailable: true as const };
			}
		},
		context,
	);
	spans.step("verification.prepare");
	const settled = settling.map((settledLens) => {
		const { run } = settledLens;
		const key = `${run.name}@${run.version}`;
		const noted = notes.get(key) ?? [];
		const at = leading.get(key) ?? 0;
		const unread = settledLens.run.unread === undefined ? [] : [unreadFunctions(settledLens.run.unread)];
		return {
			...settledLens,
			notes: [
				...noted.slice(0, at),
				...(callers.notes[key] ?? []),
				...noted.slice(at),
				...unread,
				...settledLens.notes,
				...light,
			],
		};
	});
	const caveats = [...(callers.caveat === undefined ? [] : [callers.caveat]), ...light, ...untriaged];
	// A review-wide caveat holds for every lens record, one triage skipped or the plan refused included.
	const records = [
		...settled.map(
			({ run, outcome, notes: noted }): CheckRecord => ({
				...lensRecord(run, outcome, lensResult !== undefined, noted, handedBy.get(run.name) ?? []),
				version: run.version,
			}),
		),
		...skipped.map(
			(name): CheckRecord => ({
				name: `lens.${name}`,
				status: "skipped",
				reason: "triage skipped it, as its floor allows",
				cause: "triage",
			}),
		),
		...covered.map(
			(name): CheckRecord => ({
				name: `lens.${name}`,
				status: "skipped",
				reason: "the owed answer owes it no file",
				cause: "covered",
			}),
		),
		...refusals.values(),
	].map((record) => (caveats.length === 0 ? record : { ...record, caveats: [...caveats] }));
	// A probe the prober asked for that could not run leaves an attempt with no probe, which nothing else records. An
	// attack whose every probe showed nothing, and that the prober did not skip, has no answer. A planner whose budget
	// ended before any plan probed nothing, which fails the level here by the maintainer's ruling of 2026-12-05.
	if (options.requireProbes === true)
		for (let index = 0; index < settled.length; index++) {
			const { run, outcome, escalatedFrom } = settled[index]!;
			for (const ran of [...(escalatedFrom === undefined ? [] : [escalatedFrom]), { level: run.level, outcome }]) {
				const probing = ran.outcome?.status === "done" ? ran.outcome.probing : undefined;
				let gap: ProbeGapReason | undefined;
				if (probing?.unplanned === true)
					gap = {
						cause: "no-plan",
						reason: `probes are required, and the ${ran.level} level ran no probe`,
					};
				else if (probing?.prober !== undefined) {
					const state = (await harness.snapshot(ProbingDocument, probing.prober, context)) ?? {};
					const refused = (state.attempts ?? []).filter((id) => state.probes?.[id] === undefined).length;
					const probes = Object.values(state.probes ?? {});
					const answered = new Set([
						...Object.keys(state.skips ?? {}).map(Number),
						...probes.filter((probe) => probeConclusive(probe.result)).map((probe) => probe.attack),
					]);
					const inconclusive = new Set(
						probes.map((probe) => probe.attack).filter((attack) => !answered.has(attack)),
					).size;
					if (state.unverified !== undefined)
						gap = {
							cause: "tool-unverified",
							reason: `probes are required, and a pinned tool failed its check, so the ${ran.level} prober's probes could not run`,
						};
					else if (refused > 0)
						gap = {
							cause: "probe-refused",
							reason: `probes are required, and ${plural(refused, "probe")} the ${ran.level} prober asked for could not run`,
						};
					else if (inconclusive > 0)
						gap = {
							cause: "probe-inconclusive",
							reason: `probes are required, and every probe the ${ran.level} prober ran for ${plural(inconclusive, "attack")} showed nothing`,
						};
				}
				if (gap === undefined) continue;
				const record = records[index]!;
				records[index] = {
					...record,
					status: "failed",
					reason: [gap.reason, ...(record.reason ? [record.reason] : [])].join("; "),
				};
				options.probeGap?.({ check: record.name, level: ran.level, cause: gap.cause });
				break;
			}
		}
	if (callers.coverage)
		for (let index = 0; index < settled.length; index++)
			records[index] = { ...records[index]!, coverage: callers.coverage };
	if (callers.coverageUnavailable)
		for (let index = 0; index < settled.length; index++)
			records[index] = {
				...records[index]!,
				reason: [records[index]!.reason, "Review coverage unavailable: transcript or cache could not be read"]
					.filter(Boolean)
					.join("; "),
			};
	// Only the lenses this review ran count, each at the level whose record stands for it: one that configuration has
	// since disabled or retiered, or a quick run that escalated, leaves nothing behind.
	const accounted = account(
		tierAccount,
		records,
		triaged.decision === undefined ? undefined : { answers: triaged.decision.answers, inputCut },
		triaged.decision === undefined
			? undefined
			: triaged.decision.decider.startsWith("llm-fallback")
				? "the LLM fallback"
				: triaged.decision.decider,
		options,
		covered,
	);
	const producers = producersOf(manifest, settled, options);
	const replaced = () =>
		new ReviewError(
			"superseded",
			`a later review of ${reviewed} replaced this one's lens run or verification, so this review records no verdict`,
			{ lenses: lenses.map((lens) => lens.name) },
		);
	// Git cannot run inside a commit, so the code each dismissal rests on is read first, and a dismissal made after this
	// read leaves the review not reviewed rather than escape the rule.
	const dismissed = await readDismissed();
	// A review another attempt replaced reopens nothing on its sightings, which the replacing review may not make.
	const reopened = await (await harness.root(context)).commit(
		async (tx) =>
			stillOwns((await tx.doc(ReviewIndex, root)).reviews[reviewed], lensTask)
				? reopenDismissals(
						tx,
						root,
						reviewed,
						state.files.flatMap((file) => file.hunks.map(provingHunk)),
						dismissed,
						producers,
					)
				: undefined,
		context,
	);
	if (reopened === undefined) throw replaced();
	const { unread, newer } = reopened;
	if (newer !== undefined)
		throw new ReviewError(
			"superseded",
			`a review of ${newer} started after this review of ${reviewed}, so this one records no verdict; run melian review again for one`,
			{ lenses: lenses.map((lens) => lens.name) },
		);
	if (unread.length > 0)
		throw new ReviewError(
			"adjudicationFailed",
			`${unread.join(", ")} was dismissed while this review read the code dismissals rest on, so this review records no verdict; run melian review again`,
			{ lenses: lenses.map((lens) => lens.name) },
		);
	const { storedFindings, policies, candidates, restating } = await candidatesFor(
		producers,
		lensResult,
		ran.lenses,
		dismissed,
	);
	let verificationCheck: CheckRecord | undefined;
	// The verification task's request key and the outcomes it reached, which its record carries.
	let verified:
		| {
				key: string;
				result: VerificationResult;
				dismissals: { finding: string; record: string }[];
				probed: ReadonlySet<string>;
				// The earlier rounds' reports its verifier was shown, and what it was told of the probes that proved some.
				sightings: FindingPair[];
				proofs: (FindingPair & { probes: ProofResult })[];
				// The claims each candidate asked its verifier about.
				asked: { id: string; source: FindingSource }[][];
		  }
		| undefined;
	let verificationRefused = false;
	let verifying: TaskId<VerificationResult> | undefined;
	if (candidates.length === 0) {
		const previous = (await harness.snapshot(ReviewIndex, root, context))?.reviews[reviewed]?.verification;
		if (previous !== undefined) {
			const owner = await harness.root(context);
			const owns = await owner.commit(async (tx) => {
				const index = await tx.doc(ReviewIndex, root);
				const entry = index.reviews[reviewed];
				if (!stillOwns(entry, lensTask)) return false;
				if (entry?.verification?.task === previous.task) index.reviews[reviewed] = omit(entry, "verification");
				return true;
			}, context);
			if (!owns) throw replaced();
			await abortReplacedRuns(harness, context);
		}
	}
	if (candidates.length > 0) {
		const refusal = request.plan?.refusal("verifier");
		const missing = candidates.some((candidate) => candidate.route.length === 0);
		if (refusal !== undefined || missing) {
			verificationRefused = true;
			verificationCheck = {
				name: "verifier",
				status: "failed",
				version: verifierVersion,
				reason: refusal ?? "the verifier has no model with credentials",
				...(request.plan?.lineage("verifier") === undefined
					? {}
					: { lineage: unanswered(request.plan.lineage("verifier")!) }),
			};
		} else {
			if (!(await rerunProbes(harness, root, state, candidates, lensTask, context))) throw replaced();
			const reused: Record<string, VerificationResult[string]> = {};
			// The dismissals each reused wave was shown, by candidate.
			const shownTo = new Map<string, Record<string, string>>();
			for (const candidate of candidates) {
				const wave = waves.standing(
					candidateKey(candidate),
					candidate.state.claims.map(claimKey),
					waveVersion(verifierVersion),
				);
				// A wave another run started, a crashed one's included, is waited for only where it would be reused.
				const record = wave === undefined ? undefined : await harness.waitForTask(wave as TaskId, context);
				const outcome =
					record?.state.status === "terminal" && record.state.outcome.status === "completed"
						? (record.state.outcome.result as VerificationResult)[candidate.key]
						: undefined;
				if (outcome === undefined) continue;
				// A rerun asks again for what a wave left unanswered, as it would of a final task.
				if (options.rerun === true && (outcome.status !== "done" || verifierRefuses(outcome.model))) continue;
				if (verifierMissedDependency(outcome)) continue;
				reused[candidate.key] = outcome;
				const shown = (record!.input as unknown as VerificationInput).candidates.find(
					(each) => each.key === candidate.key,
				)?.dismissals;
				shownTo.set(candidate.key, shown ?? {});
			}
			const verificationInput: VerificationInput = {
				root,
				revision: ran.revision,
				version: verifierVersion,
				candidates,
				...(options.owed === undefined ? {} : { answer: options.owed.hash }),
				...(Object.keys(reused).length === 0 ? {} : { reused }),
			};
			const own = new Set<string>();
			for (const wave of startedWaves)
				for (const candidate of (
					(await harness.getTask(wave as TaskId, context))!.input as unknown as VerificationInput
				).candidates)
					own.add(candidateKey(candidate));
			const attached = (await harness.snapshot(ReviewIndex, root, context))?.reviews[reviewed]?.verification?.task;
			spans.end();
			verifying = await startVerification(
				harness,
				verificationInput,
				selectionOf(lenses),
				options.rerun === true,
				context,
				verifierRefuses,
				unlockModels,
				own,
				lensTask,
				endedLenses,
			);
			// A final task this call starts stands on its reused waves' judgements, made under the dismissals each wave was
			// shown, whichever process started it; one replaced since is not the one judged. A final task this call attaches
			// to is re-derived under the dismissals this call read, as every round's is.
			if (verifying !== undefined && verifying !== attached)
				for (const [key, shown] of shownTo) {
					const fresh = restating.get(key);
					if (fresh !== undefined)
						restating.set(key, {
							...fresh,
							dismissed: fresh.dismissed.map(({ id }) => ({ id, dismissal: shown[id] ?? "" })),
						});
				}
			// Another review's final verification can retire a wave this one reused, and then that review decides its claims.
			if (verifying === undefined) throw replaced();
			else {
				await abortReplacedRuns(harness, context);
				await refuseIfBlocked(
					harness,
					verifying,
					[],
					inIndex((index) => {
						const entry = index.reviews[reviewed];
						if (entry?.verification?.task === verifying) index.reviews[reviewed] = omit(entry, "verification");
					}),
					context,
				);
				const finished = (await harness.waitForTask(verifying, context)).state.outcome;
				const results = finished.status === "completed" ? (finished.result as VerificationResult) : {};
				// The index names the request key the task attached under, which its record is keyed by.
				const attachedAs = (await harness.snapshot(ReviewIndex, root, context))?.reviews[reviewed]?.verification;
				if (attachedAs?.task === verifying) {
					const asked = ((await harness.getTask(verifying, context))!.input as unknown as VerificationInput)
						.candidates;
					// The dismissals the task's verifier was shown, each once; a task version 4 stored names no record.
					const shown = new Map(
						asked.flatMap((candidate) =>
							(candidate.dismissed ?? []).flatMap(({ id, record }) =>
								record === undefined ? [] : [[id, record] as const],
							),
						),
					);
					verified = {
						key: attachedAs.input,
						result: results,
						dismissals: [...shown].map(([finding, record]) => ({ finding, record })),
						probed: new Set(asked.flatMap((candidate) => Object.keys(candidate.probes ?? {}))),
						sightings: asked.flatMap((candidate) =>
							Object.values(candidate.carried ?? {}).flatMap(({ sightings }) => sightings),
						),
						proofs: asked.flatMap((candidate) =>
							Object.values(candidate.carried ?? {}).flatMap(({ proofs = [] }) =>
								proofs.map(({ report, rerun }) => ({ ...report, probes: proofResult(rerun) })),
							),
						),
						asked: asked.map(({ state }) => state.claims.map(({ id, source }) => ({ id, source }))),
					};
				}
				const ended = Object.values(results).find((result) => result.status === "ended");
				const failed = candidates
					.map((candidate) => results[candidate.key])
					.find((result) => result?.status !== "done");
				verificationCheck =
					ended?.status === "ended"
						? { name: "verifier", status: "ended", version: verifierVersion, budgetEnded: ended.budgetEnded }
						: Object.keys(results).length !== candidates.length || failed !== undefined
							? {
									name: "verifier",
									status: "failed",
									version: verifierVersion,
									reason:
										failed !== undefined && "reason" in failed
											? failed.reason
											: "the verification task did not complete",
									...(failed !== undefined && "reason" in failed && failed.reason === leftUnjudged
										? { cause: "unjudged" as const }
										: {}),
								}
							: { name: "verifier", status: "ran", version: verifierVersion };
				const completed = Object.values(results).filter((result) => result.status === "done");
				const model =
					completed.find(
						(result) =>
							request.plan?.tier("verifier").acceptOverridden === false &&
							request.plan.verifierLineage(result.model)?.outside === true,
					) ?? completed[0];
				const planned = request.plan?.verifierLineage(
					model?.status === "done" ? model.model : modelName(candidates[0]!.route[0]!),
				);
				// No model answered, so the first candidate's model names none it answered at.
				const lineage =
					planned === undefined || model !== undefined ? planned : (({ answeredAt: _, ...rest }) => rest)(planned);
				if (lineage !== undefined) {
					verificationCheck = { ...verificationCheck, lineage };
					if (lineage.outside && request.plan?.tier("verifier").acceptOverridden === false)
						verificationCheck = {
							...verificationCheck,
							status: "failed",
							reason: "the verifier finished outside its guarded accepted route",
						};
				}
			}
		}
	}
	// Each round re-derives every restatement link from its own stored judgements, in one commit, before adjudication
	// reads the findings version. A verifier that did not run to the end judged no sameness, and leaves no links.
	// A review a later one replaced, by lens task or by verification task, leaves the links that one recorded.
	const linked = await (await harness.root(context)).commit(async (tx) => {
		if (!stillOwns((await tx.doc(ReviewIndex, root)).reviews[reviewed], lensTask, verifying)) return false;
		await recordInheritances(
			tx,
			root,
			reviewed,
			verificationCheck?.status === "ran" ? [...restating.values()] : [],
			verifierVersion,
		);
		return true;
	}, context);
	if (!linked) throw replaced();
	spans.step("adjudication.prepare");
	const finishedOn = ranOn(
		settled.map(({ run }) => run),
		lensResult,
	);
	const checks = request.plan?.mark(accounted.records(), finishedOn) ?? accounted.records();
	// Marking is per record, so each settled run's own record, marked alone, is the check adjudication reads for it.
	const standing = request.plan?.mark(records, finishedOn) ?? records;
	const decided = new Map(settled.map(({ run }, index) => [run.key, standing[index]!]));
	const lensRan = (key: string) => {
		const outcome = lensResult?.[key];
		return outcome?.status === "done" ? outcome : undefined;
	};
	const lineageOf = (name: string, level: ScrutinyLevel) =>
		checks.find((check) => check.name === `lens.${name}` && check.level === level)?.lineage;
	// A host whose walkthrough settled without naming a request asked none.
	const walkthroughKey =
		walkthrough === undefined || request.walkthroughKey === undefined
			? undefined
			: await Promise.race([request.walkthroughKey(), walkthrough.done.then(() => undefined)]);
	const adjudicated = verificationCheck === undefined ? checks : [...checks, verificationCheck];
	// The round's records over the findings document `findings`, whose merged findings are `merged`.
	const recordsOf = async (findings: FindingsState | undefined, merged: readonly Finding[]) => {
		const shown = new Set(verified?.dismissals.map(({ finding }) => finding));
		const carriedVerdicts = await CarriedVerdicts.read(harness, root, reviewed, context);
		const claims = [
			...(findings === undefined ? [] : verificationClaims(findings, reviewed, producers, shown)),
			// Only a claim this revision counts no report of has a verdict here.
			...(verified?.asked.flat() ?? []).flatMap((claim) => {
				const verdict = carriedVerdicts.verdict(claim, verifierVersion);
				return verdict === undefined
					? []
					: [{ ...claim, earlier: true, verification: sharedVerdict(verdict, shown) }];
			}),
		];
		// A claim rests on every file its merged finding cites, which holds each member's evidence; the verdict holds a
		// merged finding for every report its adjudication decided from.
		const citing = new Map<string, Set<string>>();
		const cite = (id: string, paths: readonly string[]) =>
			citing.set(id, new Set([...(citing.get(id) ?? []), ...paths]));
		for (const finding of merged)
			for (const id of [finding.id, ...(finding.properties.otherClaims ?? []).map((member) => member.id)])
				cite(id, finding.cited());
		// One verifier read every report of a candidate, earlier ones included, so each verdict rests on the files of all.
		for (const asked of verified?.asked ?? []) {
			const files = asked.flatMap(({ id }) => [...(citing.get(id) ?? []), ...earlier.cited(id)]);
			for (const { id } of asked) cite(id, files);
		}
		// A judgement of an earlier report also rests on the files it names, such as the one that holds the fix, and on every
		// file an answer it outweighs rested on.
		const answered = new Map(
			claims.map((claim) => [claim, earlier.answers(claim)] as const).filter(([, answers]) => answers !== undefined),
		);
		for (const [{ id, verification }, answers] of answered)
			cite(id, [
				...(verification.evidence ?? []).map(({ file }) => file),
				...answers!.flatMap(({ cited }) => cited.map(({ path }) => path)),
			]);
		// Without the entries no claim can state what it rests on, so a failed git writes no verification record.
		const entries = await TreePairs.ofPaths(changeset.repoRoot, base, head, [
			...new Set([...citing.values()].flatMap((paths) => [...paths])),
		]).catch(unlessGitFailed);
		const verification =
			verified === undefined || verificationCheck === undefined || entries === undefined
				? undefined
				: (shown: readonly SharedRecord[]) =>
						ReviewRecords.of(changeset.id, { base, head }).verification(verified.key, {
							claims: claims.map((claim) => ({
								...claim,
								cited: [...citing.get(claim.id)!].sort().map((path) => entries.entries(path)),
								doubts: (answered.get(claim) ?? []).map(({ record }) => record),
							})),
							dismissals: verified.dismissals,
							outcomes: Object.entries(verified.result).map(([candidate, outcome]) => ({
								candidate,
								members: sentAbout(candidate, outcome),
								outcome: verificationOutcome(outcome),
							})),
							check: verificationCheck,
							shown,
							probed: verified.probed,
							carried: { records: earlier.records, sightings: verified.sightings, proofs: verified.proofs },
						});
		return await roundRecords(
			run,
			options.checks ?? [],
			adjudicated,
			decided,
			verification,
			accounted,
			producers,
			findings,
		);
	};
	// What a round with a basis decides from: its own records, made before its verdict, read beside the store there, so no
	// later reader of them decides otherwise. A check fails here as its record says, or when none could be written.
	const settledBy = async (reader: OwedReader) => {
		const state = await harness.snapshot(FindingsDocument, root, context);
		const own = await readFindings(harness, root, reviewed, context, { producers });
		const under = options.policy === undefined ? undefined : await configsFor(repoRoot, options.policy, own);
		const defects = new Merge(own, under ?? (() => config), changeset.revision).defects();
		const made = await recordsOf(
			state,
			defects.map(({ speaker }) => speaker),
		);
		const records = made.under(null);
		const answer = await reader.with(records.map((record) => record.toJSON()));
		const counts = selected(producers);
		const reported = made.checks
			.flatMap(({ sightings }) => sightings as unknown as StoredFinding[])
			.filter((sighting) => counts(producerKey(sighting.properties.source), sighting as never));
		const counted = countedSightings(answer, reported);
		const written = new Set(records.map(({ id }) => id));
		const failed = new Map(
			made.checks.flatMap(({ result }) =>
				result.status === "failed" ? [[result.name, result.reason ?? ""] as const] : [],
			),
		);
		const policies =
			options.policy === undefined ? undefined : await configsFor(repoRoot, options.policy, fingerprinted(counted));
		const gap = owing(answer);
		return {
			made,
			counted,
			policies,
			version: state!.versions[reviewed] ?? 0,
			checks: adjudicated.map((check): CheckRecord => {
				if (check.status === "failed") return check;
				if (made.unrecorded.includes(check))
					return { ...check, status: "failed", reason: "Melian could not write its record" };
				return failed.has(check.name) ? { ...check, status: "failed", reason: failed.get(check.name)! } : check;
			}),
			stored: {
				...(gap === undefined ? {} : { owing: gap }),
				counted: copyJson(counted) as JsonObject[],
				earlier: [
					...new Set(
						counted.flatMap(({ record, sighting }) =>
							record === undefined || written.has(record) ? [] : [sighting.properties.id],
						),
					),
				],
			},
		};
	};
	const settlement = basisReader === undefined ? undefined : await settledBy(basisReader);
	const input = adjudicationInput({
		root,
		repoRoot,
		base,
		head,
		policy: options.policy,
		resolutionPolicy: (settlement?.policies ?? policies)?.fingerprint,
		config,
		manifest: verificationCheck === undefined ? manifest : [...manifest, "verifier"],
		checks: settlement?.checks ?? adjudicated,
		verifierVersion,
		// None when the verifier never started.
		asked: [...new Set(Object.entries(verified?.result ?? {}).flatMap(([key, outcome]) => sentAbout(key, outcome)))],
		findingsVersion: settlement?.version ?? (await findingsVersion(harness, root, reviewed, context)),
		settled: settlement?.stored,
		allowSkip: accounted.skippable(),
		producers,
		origin: options.origin ?? { kind: "range" },
		lenses: settled.map(({ run }) => run.key),
		plan: request.plan,
		// Only the files the findings name: the review index stores this input for every revision.
		files: changeset.revision.outline([...storedFindings, ...(settlement?.counted ?? []).map(judged)]),
		run: run === undefined ? null : { identity: run.identity, request: run.request },
		walkthrough: walkthroughKey,
	});
	// Recorded with the verdict by the adjudication task, so a run that a later review replaced leaves none behind.
	input.details = {
		policy: input.provenance.policy,
		manifest: [...input.manifest],
		lenses: settled
			.map(({ run }) => run)
			.map(({ key, name, version, level, route, budget, standards: paths }) => ({
				name,
				version,
				level,
				models: route.map(modelName),
				...(paths === undefined ? {} : { standards: [...paths] }),
				...(lensRan(key)?.model === undefined ? {} : { ran: lensRan(key)?.model }),
				...(lineageOf(name, level) === undefined ? {} : { lineage: describeLineage(lineageOf(name, level)!) }),
				// A copied run cost this review nothing.
				...(lensRan(key)?.usage === undefined || lensRan(key)?.reused !== undefined
					? {}
					: { usage: structuredClone(lensRan(key)?.usage) }),
				budget: {
					findings: budget.findings,
					...(budget.tokens === undefined ? {} : { tokens: budget.tokens }),
					...(budget.tools === undefined ? {} : { tools: budget.tools }),
				},
			})),
		standards: [...new Set(settled.flatMap(({ run }) => run.standards ?? []))],
	};
	spans.end();
	const adjudication = await startAdjudication(
		harness,
		input,
		selectionOf(lenses),
		lensTask,
		verifying,
		verificationRefused,
		JSON.stringify(run?.identity),
		context,
	);
	if (adjudication === undefined) throw replaced();
	const rounds = (await harness.snapshot(RoundsDocument, root, context))!;
	spans.bindRound(Object.entries(rounds.items).find(([, round]) => round.tasks.includes(adjudication))![0]);
	if (verificationRefused) await abortReplacedRuns(harness, context);
	const forget = (index: ReviewIndexState) => {
		const entry = index.reviews[reviewed];
		if (entry?.adjudication?.task !== adjudication) return;
		index.reviews = { ...index.reviews, [reviewed]: omit(entry, "adjudication") };
	};
	await refuseIfBlocked(harness, adjudication, [], inIndex(forget), context);
	const ended = (await harness.waitForTask(adjudication, context)).state.outcome;
	spans.step("verdict.read");
	const findings = await readFindings(harness, root, reviewed, context, { producers });
	const verdict = await readVerdict(harness, root, reviewed, context);
	const superseded = ended.status === "completed" && ended.result === "superseded";
	const newest = superseded ? (await harness.snapshot(FindingsDocument, root, context))!.revisions.at(-1) : reviewed;
	if (newest !== reviewed)
		throw new ReviewError(
			"superseded",
			`a review of ${newest} started after this review of ${reviewed}, so this one records no verdict; run melian review again for one`,
			{ lenses: [], findings },
		);
	if (ended.status !== "completed" || superseded || verdict === undefined) {
		const why =
			ended.status === "failed"
				? `: ${ended.error.message}`
				: superseded
					? ": a later review of the head with other input replaced it"
					: "";
		throw new ReviewError("adjudicationFailed", `adjudication of ${reviewed} did not complete${why}`, {
			lenses: [],
			findings,
		});
	}
	const findingsDecided = await harness.snapshot(FindingsDocument, root, context);
	const decision = (await harness.snapshot(VerdictDocument, root, context))?.decisions?.[reviewed];
	// A round holds the findings this review's adjudication decided from. A later review of the revision can replace this
	// one's runs and their sightings once it has decided, and a round read from those would stand for a verdict no
	// adjudication reached; so this review exports none, and the review that replaced it exports its own.
	// A round with a basis was made before its verdict. Its decision names the findings version the round was made at, or
	// the one left when a refused verification cleared its judgements, which such a round holds none of.
	const owned =
		decision?.task === adjudication && decision.findingsVersion === (findingsDecided?.versions[reviewed] ?? 0);
	let unshared: readonly UnsharedDismissal[] = [];
	if (request.records !== undefined && owned) {
		const made =
			settlement?.made ??
			(await recordsOf(findingsDecided, [
				...Object.values(verdict.findings).flat(),
				...verdict.dismissed,
				...(verdict.refuted ?? []),
			]));
		// The round waits for the walkthrough for what is left of the wait, and a walkthrough that has not settled by then,
		// or that failed or is not the one publication posts, leaves it with none.
		// That wait is no part of the review's own work.
		if (walkthrough !== undefined) spans.end();
		const written =
			walkthrough === undefined
				? undefined
				: await new Promise<boolean>((resolve) => {
						const timer = setTimeout(
							() => resolve(false),
							Math.max(0, walkthrough!.at + (request.walkthroughWait ?? 180_000) - Date.now()),
						);
						void walkthrough!.done.then(() => {
							clearTimeout(timer);
							resolve(true);
						});
					});
		const summary =
			written === true ? await exportedWalkthrough(harness, root, reviewed, context, walkthroughKey) : undefined;
		const round = made.under(
			input.resolutionPolicy ?? null,
			summary === undefined
				? undefined
				: ReviewRecords.of(changeset.id, { base, head }).walkthrough(
						summary.key,
						summary.route,
						summary.walkthrough,
					),
		);
		await request.records.add(round.map((record) => record.toJSON()));
		unshared = made.unshared;
	}
	// Counted from what each run was shown, as its record states it, before a failure below ends the review.
	const stepped = new Set<string>();
	for (const { outcome } of settled) for (const path of (await diffReadsOf(outcome)).stepped()) stepped.add(path);
	const exhausted = settled.flatMap(({ run, outcome }) =>
		outcome?.status === "exhausted" ? [{ lens: run.name, ...outcome }] : [],
	);
	if (exhausted.length > 0) {
		const each = exhausted.map(
			({ lens, tried, reason }) => `lens ${lens} tried ${tried.join(", ")}; the last said: ${reason}`,
		);
		throw new ReviewError("allModelsFailed", `every model of a lens's tier failed: ${each.join("; ")}`, {
			lenses: exhausted.map(({ lens }) => lens),
			models: [...new Set(exhausted.flatMap(({ tried }) => tried))],
			findings,
			verdict,
			...(decisionIndexWarning === undefined ? {} : { decisionIndexWarning }),
			unshared,
			newLines: stepped.size,
		});
	}
	const failed = settled.filter(({ outcome }) => outcome?.status !== "done").map(({ run }) => run.name);
	if (failed.length > 0) {
		throw new ReviewError("lensFailed", `lenses did not finish: ${failed.join(", ")}`, {
			lenses: failed,
			findings,
			verdict,
			...(decisionIndexWarning === undefined ? {} : { decisionIndexWarning }),
			unshared,
			newLines: stepped.size,
		});
	}
	if (verificationCheck !== undefined && verificationCheck.status !== "ran")
		throw new ReviewError("verifierFailed", "the verifier did not judge every claim", {
			lenses: [],
			findings,
			verdict,
			...(decisionIndexWarning === undefined ? {} : { decisionIndexWarning }),
			unshared,
			newLines: stepped.size,
		});
	return {
		findings,
		verdict,
		...(decisionIndexWarning === undefined ? {} : { decisionIndexWarning }),
		unshared,
		newLines: stepped.size,
	};
}
