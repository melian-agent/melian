import {
	type Changeset,
	type ChangesetFields,
	CheckError,
	type CheckErrorCode,
	type CheckReport,
	ConfigError,
	checksOfTier,
	configLookup,
	type DeterministicCheck,
	deterministicChecks,
	type EnolaSnapshot,
	evaluateGuardrails,
	hostFacts,
	type KeyedRequest,
	type MelianConfig,
	type MutationSkipCause,
	mutationSkips,
	type PolicyText,
	packwerkNotices,
	type RecordJson,
	type RepositorySource,
	Revision,
	SightingBudget,
	type StaticTool,
	staticFindings,
	type ToolLog,
} from "@melian-agent/core";
import { builtBy, builtHere } from "./built-by.ts";
import { type CheckRequestInput, checkRequest, checkReusable, maxKeyedPolicyBytes } from "./check-request.ts";
import { melianInstall } from "./code-version.ts";
import { replaceCheckFindings } from "./findings.ts";
import {
	backgroundContext,
	type Context,
	type ConversationId,
	defineDoc,
	defineDocFamily,
	defineExtension,
	defineTask,
	type ExecutionEnv,
	type Harness,
	type TaskId,
} from "./harness.ts";
import type { HeadTrust } from "./mutation-cache.ts";
import { type MutationProcessHooks, MutationTree, type MutationTreeRecord } from "./mutation-process.ts";
import { installDigests, MutationRun, mutationInstallation, strykerVersion } from "./mutation-static.ts";
import { attachable } from "./review-index.ts";
import { runStaticTool, staticToolSource, staticToolVersion, toolLocale } from "./static.ts";
import { StaticProof } from "./static-proof.ts";
import { type StaticInput, transferred } from "./static-transfer.ts";
import { SupersessionReview } from "./supersession.ts";
import { TaskTiming } from "./task-timing.ts";
import { ToolProvisioning } from "./tool-provisioning.ts";

// Type aliases, not interfaces: a document's value must satisfy Pi's JsonObject, which an interface never does.

/**
 * What became of one check on one revision, in the shape of core's `CheckRecord`, so a review takes it as it is: it
 * ran, with the tool version its findings name, how many findings it wrote, and anything it could not look at; it was
 * skipped, and why; or it failed, with the error's code as `reason` and its message as `error`. A failed check wrote no
 * findings, so adjudication reports the revision as not reviewed by it rather than as clean.
 */
export type CheckRunRecord =
	| { name: string; status: "ran"; version?: string; findings: number; notes: string[]; snapshots?: EnolaSnapshot[] }
	| {
			name: string;
			status: "provisional";
			version?: string | undefined;
			findings: number;
			notes: string[];
			reason: string;
	  }
	| { name: string; status: "skipped"; reason: string; cause?: MutationSkipCause }
	| { name: string; status: "failed"; reason: string; error: string };

/**
 * What identifies one run of a tier: both commits, the tier, a hash of the configuration and source it ran under, and
 * the task that ran it, since a rerun of failed checks is a new task with the same policy.
 */
export type RunIdentity = { base: string; head: string; tier: string; policy: string; task: number };

/** One run of a tier: its identity, and one record per check the tier names, in the tier's order. */
export interface CheckRun {
	readonly identity: RunIdentity;
	/** The full key of the request every check of the run answers, which `identity` holds only a prefix of. */
	readonly request: string;
	readonly records: readonly CheckRunRecord[];
}

type Runs = {
	// Each run's check records, keyed by its whole identity, then by check.
	runs: Record<string, Record<string, CheckRunRecord>>;
	// The latest task for each identity short of its task, so asking again finds it rather than starting another.
	tasks: Record<string, number>;
	// The latest check parent's authority includes its task ID, so older children stay retired when a policy key returns.
	owners?: Record<string, string>;
	// Each run's whole request by its key, written once when a run is first asked under the key. Nothing removes one: a
	// stamp or a dismissal may name any key, and an entry is as large as one request.
	requests?: Record<string, RecordJson>;
};

export const ChecksDocument = defineDoc<Runs>({
	kind: "melian.checks",
	version: 5,
	scope: "conversation",
	history: "rewindable",
	fork: "asOf",
	initial: () => ({ runs: {}, tasks: {} }),
	// Version 5 keeps each run's whole request by its key; a version 4 document has none, and reads unchanged.
	// Version 4 lets a mutation record be `provisional`; a version 3 document has none, and reads unchanged. An older
	// Melian refuses version 4, so it never takes a provisional record for a run that may approve.
	migrate: (value, from) => {
		if (from < 3) throw new Error(`the checks document needs migrating from version ${from}, which Melian cannot do`);
		return value as Runs;
	},
});

export const CheckSources = defineDocFamily<{ tasks: Record<string, number> }, null>({
	kind: "melian.check-sources",
	family: true,
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "current",
	initial: () => ({ tasks: {} }),
});

export const MutationProcesses = defineDoc<{ trees: Record<string, MutationTreeRecord> }>({
	kind: "melian.mutation-processes",
	version: 1,
	scope: "conversation",
	history: "rewindable",
	fork: "asOf",
	initial: () => ({ trees: {} }),
});

/**
 * The host's decision on whether a check that runs the head's own code, as `static.mutation` does through the head's
 * tests, may run for this head. Made by the host from what it knows itself, never from anything the head supplies:
 * `writer` when the head sits in the base repository and was pushed by someone with write access, `reviewer` when the
 * reviewer vouched for it with `melian review --trust-head`. Otherwise `detail` says why not, and the check does not run.
 */
export type WriterTrust = { trusted: true; by: "writer" | "reviewer" } | { trusted: false; detail: string };

/** The key the checks document stores a run's records under. */
export function identityKey({ base, head, tier, policy, task }: RunIdentity): string {
	return `${base} ${head} ${tier} ${policy} ${task}`;
}

interface CheckInput {
	// The run this check belongs to, as identityKey writes it.
	readonly run: string;
	readonly check: DeterministicCheck;
	// As JSON, since a task's input is stored.
	readonly changeset: ChangesetFields;
	readonly config: MelianConfig;
	readonly source: RepositorySource;
	readonly writer?: WriterTrust | undefined;
	// Whether the review asked for a mutation run that reuses no earlier head's results. Absent in an earlier build's input.
	readonly cold?: boolean | undefined;
	// When the task was made, which the mutation check's publication compares with the partition's. Absent in an earlier
	// build's input, which then never replaces another line's results.
	readonly created?: number;
	// The run identity, short of its task, that owns the revision's mutation check while it is the latest to ask. Absent in
	// an input an earlier build stored.
	readonly authority?: string;
	// The `LANG` the run's key read, which the tools run with. Absent in an input an earlier build stored.
	readonly lang?: string | null;
	// The run's whole request key, which the check stamps on its sightings. Absent in an input an earlier build stored,
	// whose sightings then carry no stamp.
	readonly request?: string;
	// The build that created the run, which alone runs it. Absent in an input an earlier build stored.
	readonly code?: string;
	readonly packages?: string;
}

type Outcome =
	| {
			readonly status: "ran";
			readonly report: CheckReport;
			readonly version?: string;
			readonly snapshots?: EnolaSnapshot[];
			readonly provisional?: string | undefined;
	  }
	| {
			readonly status: "skipped";
			readonly reason: string;
			readonly cause?: MutationSkipCause;
			readonly report?: CheckReport;
	  };

const toolOf: Readonly<Record<Exclude<DeterministicCheck, "guardrails">, StaticTool>> = {
	"static.biome": "biome",
	"static.tsc": "tsc",
	"static.enola": "enola",
	"static.mutation": "mutation",
};

/**
 * The checks that run the head’s own code. Keep them apart from the writer’s static job, which hands over
 * ordinary tool results without running the head’s tests.
 */
export const headCodeChecks: readonly DeterministicCheck[] = ["static.mutation"];

// The note a mutation check carries when it ran the head's tests only because the reviewer vouched for the head.
export const trustedHeadNote = "Ran the head's own tests because the reviewer passed --trust-head.";

// What lets the head's code run here, or why it may not. The repository's `trust.writers` policy, which publication reads
// too, can switch off trust in writers; it says nothing of the other leaves.
function leaveOf(input: CheckInput): { by: "writer" | "reviewer" } | { detail: string } {
	const { writer } = input;
	if (writer === undefined) return { detail: "the review did not say whose code the head is" };
	if (!writer.trusted) return { detail: writer.detail };
	if (writer.by === "writer" && !input.config.trust.writers)
		return { detail: "trust.writers is false in the repository's policy" };
	return { by: writer.by };
}

interface MutationHooks {
	readonly process: MutationProcessHooks;
	readonly holdsAuthority: () => Promise<boolean>;
}

async function runStatic(
	input: CheckInput,
	env: ExecutionEnv | undefined,
	context: Context,
	mutation: MutationHooks,
	environment: NodeJS.ProcessEnv,
): Promise<Outcome> {
	const tool = toolOf[input.check as keyof typeof toolOf];
	const settings = input.config.static[tool];
	if (!settings.enabled) return { status: "skipped", reason: `static.${tool}.enabled is false` };
	const leaveNotes: string[] = [];
	// Only a head-code check runs the head's code, and it gets its leave only past the guard below.
	let mutationLeave: { headCode: HeadTrust; target: string; cold?: true; created: number } | Record<string, never> =
		{};
	if (headCodeChecks.includes(input.check)) {
		// Asked first: a change with nothing to judge runs no head code, so it needs no leave and passes on any host.
		if (!MutationRun.judges(Revision.from(input.changeset.revision)))
			return { status: "skipped", reason: mutationSkips.noProductionLines, cause: "noProductionLines" };
		const leave = leaveOf(input);
		if ("detail" in leave) {
			return { status: "skipped", reason: mutationSkips.headNotAllowed(leave.detail), cause: "headNotAllowed" };
		}
		if (leave.by === "reviewer") leaveNotes.push(trustedHeadNote);
		mutationLeave = {
			headCode: leave.by,
			target: input.changeset.id,
			...(input.cold === true ? { cold: true } : {}),
			created: input.created ?? 0,
		};
	}
	if (env === undefined) {
		throw new CheckError(
			"noEnvironment",
			input.check,
			"the harness has no execution environment to run static tools in",
		);
	}
	const { repoRoot } = input.changeset;
	const revision = Revision.from(input.changeset.revision);
	const run = (commit: string) =>
		runStaticTool(
			{
				env,
				mutationProcess: mutation.process,
				holdsAuthority: mutation.holdsAuthority,
				repoRoot,
				environment,
				commit,
				base: revision.base,
				tool,
				settings,
				revision,
				...(input.lang === undefined ? {} : { lang: input.lang }),
				...mutationLeave,
				...(input.source.kind === "revision" ? { policyCommit: input.source.commit } : {}),
			},
			context,
		);
	const head = await run(revision.head);
	if (head.status === "skipped") {
		const { log, ...skipped } = head;
		if (log === undefined) return skipped;
		// A skip that still raises findings reports them against an empty base: the base was not run.
		const empty: ToolLog = { ...log, runs: [{ ...log.runs[0], results: [] }] };
		const raised = await staticFindings({ repoRoot, revision, tool, settings, base: empty, head: log });
		return { ...skipped, report: { findings: raised.findings, notes: raised.notes } };
	}
	const base =
		head.baseLog === undefined ? await run(revision.base) : { status: "ran" as const, log: head.baseLog, notes: [] };
	// A base without the tool's project, such as before a repository adopted TypeScript, reports nothing to subtract.
	const empty: ToolLog = { ...head.log, runs: [{ ...head.log.runs[0], results: [] }] };
	const report = await staticFindings({
		repoRoot,
		revision,
		tool,
		settings,
		base: base.status === "ran" ? base.log : empty,
		head: head.log,
	});
	const notes = [...leaveNotes, ...report.notes, ...head.notes, ...(base.status === "ran" ? base.notes : [])];
	const version = head.log.runs[0].tool.driver.version;
	// Enola reads Packwerk's files from the head, so a head that edits them draws the guardrail's notice from the files
	// Enola's own facts name. The guardrails check never sees Enola's facts.
	const notices =
		head.packwerk === undefined
			? []
			: await packwerkNotices({ repoRoot, revision, source: input.source }, head.packwerk, {
					check: input.check,
					version,
				});
	return {
		status: "ran",
		report: { findings: [...report.findings, ...notices], notes },
		version,
		...(head.snapshots === undefined ? {} : { snapshots: head.snapshots }),
		provisional: head.provisional,
	};
}

async function runCheck(
	input: CheckInput,
	env: () => Promise<ExecutionEnv | undefined>,
	context: Context,
	mutation: MutationHooks,
	environment: NodeJS.ProcessEnv,
): Promise<Outcome> {
	const outcome = await outcomeOf(input, env, context, mutation, environment);
	if (outcome.report === undefined) return outcome;
	return {
		...outcome,
		report: { ...outcome.report, findings: SightingBudget.checkRecord.fit(outcome.report.findings) },
	};
}

async function outcomeOf(
	input: CheckInput,
	env: () => Promise<ExecutionEnv | undefined>,
	context: Context,
	mutation: MutationHooks,
	environment: NodeJS.ProcessEnv,
): Promise<Outcome> {
	if (input.check === "guardrails") {
		const { repoRoot } = input.changeset;
		const revision = Revision.from(input.changeset.revision);
		const guardrailInput = { repoRoot, revision, source: input.source };
		const ordinary = await evaluateGuardrails(guardrailInput);
		const supersession = await new SupersessionReview(guardrailInput).report();
		return {
			status: "ran",
			report: {
				findings: [...ordinary.findings, ...supersession.findings],
				notes: [...ordinary.notes, ...supersession.notes],
			},
		};
	}
	return runStatic(input, await env(), context, mutation, environment);
}

// Aborts every live mutation task of the revision that a run other than `key` created. Its own check would end it when it
// next runs; this also stops one whose tests are running now.
async function abortRetiredMutation(harness: Harness, revision: string, key: string, context: Context): Promise<void> {
	const { tasks } = await harness.inspect(context);
	for (const { record } of tasks) {
		if (record.kind !== CheckTask.definition.name) continue;
		const input = record.input as unknown as CheckInput;
		if (
			input.check === "static.mutation" &&
			Revision.key(input.changeset.revision) === revision &&
			input.authority !== key
		) {
			await harness.abortTask(record.id, context);
			await harness.waitForTask(record.id, context);
		}
	}
}

async function terminateMutation(
	reader: Pick<Harness, "snapshot">,
	root: ConversationId,
	task: number,
	env: ExecutionEnv | undefined,
	context: Context,
): Promise<void> {
	const record = (await reader.snapshot(MutationProcesses, root, context))?.trees[String(task)];
	if (record === undefined) return;
	if (env === undefined) throw new Error("no environment to terminate a mutation process tree");
	await (await MutationTree.read(env, record, context)).terminate(env);
}

function failure(name: string, error: unknown): CheckRunRecord {
	const code =
		typeof (error as { code?: unknown })?.code === "string" ? (error as { code: string }).code : "unexpected";
	const message = error instanceof Error ? error.message : String(error);
	return { name, status: "failed", reason: code, error: message };
}

// Whether this task may still run the revision's mutation check and write its findings. A run that revokes trust, or
// changes the policy, takes the revision from the earlier run's tasks, which a crash left pending with the trust they were
// created under; they must not run the head's tests after the newer review decided not to.
function ownsMutation(input: CheckInput, owners: Readonly<Record<string, string>> | undefined): boolean {
	if (input.check !== "static.mutation") return true;
	const owner = owners?.[Revision.key(input.changeset.revision)];
	return owner === undefined || owner === input.authority;
}

// One check on one revision. Rerunning it after a crash runs the tools again on the same commits and writes the same
// findings, so the task is safe to replay. The check's findings at this base and head are replaced, not added to, in
// the commit that records it, so a failed rerun leaves none of an earlier run's findings behind.
// `environment` is the host's, which supplies the token pinned tools download with; it never enters the task's input.
function checkTask(environment: NodeJS.ProcessEnv, incoming?: StaticInput) {
	return defineTask<CheckInput, { phase: "run"; legacyTiming?: true }, CheckRunRecord>({
		name: "melian.check",
		version: 6,
		// Version 6 names the build that created the run, in `code` and `packages`; an older input names none, so it ends
		// aborted rather than record under another build's key. Version 5 adds `request`, so a build that would write the
		// sightings without their stamp refuses the task. Version 4 added `lang`. A version-3 or later task already records
		// its timing start.
		migrate: (input, checkpoint, from) => ({
			input: input as unknown as CheckInput,
			checkpoint:
				from >= 3 ? (checkpoint as { phase: "run" }) : { ...(checkpoint as { phase: "run" }), legacyTiming: true },
		}),
		initial: () => ({ phase: "run" }),
		phases: {
			run: async (task, runtime, context) => {
				const timing = await TaskTiming.start(runtime, task.state.checkpoint.legacyTiming, context);
				const { check, changeset, run } = task.input;
				await terminateMutation(
					runtime,
					runtime.conversationId,
					runtime.taskId,
					await runtime.env(context),
					context,
				);
				await runtime.commit(async (tx) => {
					delete (await tx.doc(MutationProcesses, runtime.conversationId)).trees[String(runtime.taskId)];
				}, context);
				// A task another build created ends aborted, once any tree it left is ended, so a review on this build runs it
				// again under its own key.
				if (!builtHere("checks", task.input)) {
					await runtime.commit(async (tx) => {
						await timing.end(tx);
						return { status: "terminal", outcome: { status: "aborted" } };
					}, context);
					return;
				}
				const current = await runtime.snapshot(ChecksDocument, runtime.conversationId, context);
				if (!ownsMutation(task.input, current?.owners)) {
					await runtime.commit(async (tx) => {
						await timing.end(tx);
						return { status: "terminal", outcome: { status: "aborted" } };
					}, context);
					return;
				}
				const revision = Revision.key(changeset.revision);
				const finish = (record: CheckRunRecord, findings: CheckReport["findings"]) =>
					runtime.commit(async (tx) => {
						const { runs, owners } = await tx.doc(ChecksDocument, runtime.conversationId);
						// The run may have lost the revision while its tests ran; what it found then belongs to nobody.
						await timing.end(tx);
						if (!ownsMutation(task.input, owners)) return { status: "terminal", outcome: { status: "aborted" } };
						const { request } = task.input;
						const stamp = request === undefined ? undefined : { request, task: runtime.taskId };
						await replaceCheckFindings(tx, runtime.conversationId, check, revision, findings, stamp);
						runs[run] = { ...runs[run], [check]: record };
						return { status: "terminal", outcome: { status: "completed", result: record } };
					}, context);
				if (incoming && check !== "guardrails") {
					let taken: Awaited<ReturnType<typeof transferred>>;
					try {
						taken = await transferred(incoming, task.input);
					} catch {
						const error = new Error(
							"The static job left no usable result. Rerun the workflow including the static job.",
						);
						await finish(failure(check, error), []);
						return;
					}
					await finish(taken.record, taken.findings);
					return;
				}
				let outcome: Outcome | undefined;
				let record: CheckRunRecord;
				try {
					outcome = await runCheck(
						task.input,
						() => runtime.env(context),
						context,
						{
							process: {
								started: async (tree) => {
									await runtime.commit(async (tx) => {
										(await tx.doc(MutationProcesses, runtime.conversationId)).trees[String(runtime.taskId)] =
											tree;
									}, context);
								},
								stopped: async () => {
									await runtime.commit(async (tx) => {
										delete (await tx.doc(MutationProcesses, runtime.conversationId)).trees[
											String(runtime.taskId)
										];
									}, backgroundContext);
								},
							},
							holdsAuthority: async () =>
								ownsMutation(
									task.input,
									(await runtime.snapshot(ChecksDocument, runtime.conversationId, context))?.owners,
								),
						},
						environment,
					);
					record =
						outcome.status === "skipped"
							? {
									name: check,
									status: "skipped",
									reason: outcome.reason,
									...(outcome.cause === undefined ? {} : { cause: outcome.cause }),
								}
							: outcome.provisional !== undefined
								? {
										name: check,
										status: "provisional",
										version: outcome.version,
										findings: outcome.report.findings.length,
										notes: [...outcome.report.notes],
										reason: outcome.provisional,
									}
								: {
										name: check,
										status: "ran",
										...(outcome.version === undefined ? {} : { version: outcome.version }),
										findings: outcome.report.findings.length,
										...(outcome.snapshots === undefined ? {} : { snapshots: outcome.snapshots }),
										notes: [...outcome.report.notes],
									};
				} catch (error) {
					record = failure(check, error);
				}
				await finish(record, outcome?.report?.findings ?? []);
			},
		},
		abort: async (_task, runtime, context) => {
			const timing = await TaskTiming.read(runtime, context);
			await terminateMutation(
				runtime,
				runtime.conversationId,
				runtime.taskId,
				await runtime.env(backgroundContext),
				backgroundContext,
			);
			await runtime.commit(async (tx) => {
				delete (await tx.doc(MutationProcesses, runtime.conversationId)).trees[String(runtime.taskId)];
				await timing.end(tx);
				return { status: "terminal", outcome: { status: "aborted" } };
			}, context);
		},
	});
}

// Pi creates a task from its definition's name and version, and runs whichever definition the registry holds under
// that name, so the checks task creates this one and the extension supplies the host's.
const CheckTask = checkTask({});

interface ChecksInput {
	readonly identity: Omit<RunIdentity, "task">;
	readonly changeset: ChangesetFields;
	readonly config: MelianConfig;
	readonly source: RepositorySource;
	readonly tier: string;
	readonly writer?: WriterTrust | undefined;
	readonly cold?: boolean;
	// The `LANG` the run's key read. Absent in an input an earlier build stored.
	readonly lang?: string | null;
	// The run's whole request key, which `identity` holds only a prefix of. Absent in an input an earlier build stored.
	readonly request?: string;
	// The build that created the run, which alone runs it. Absent in an input an earlier build stored.
	readonly code?: string;
	readonly packages?: string;
	// A rerun runs only `checks`, and keeps the earlier run's records for the rest.
	readonly rerun?: { readonly checks: readonly string[]; readonly kept: Readonly<Record<string, CheckRunRecord>> };
}

type ChecksState = { phase: "start" } | { phase: "collect"; checks: string[]; tasks: Record<string, number> };

function skippedReason(check: string): string | undefined {
	if (check.startsWith("lens.")) return "lenses run in the lens step, not as a check task";
	if (check.startsWith("decisions.")) return "decision-model questions are not built yet";
	return undefined;
}

// A tier's checks on one revision: one child task per deterministic check, waited on together.
const ChecksTask = defineTask<ChecksInput, ChecksState, CheckRunRecord[]>({
	name: "melian.checks",
	// Version 5 names the build that created the run, in `code` and `packages`; an older input names none, so it ends
	// aborted rather than record under another build's key. Version 4 adds `request`, so a build that would create check
	// tasks without it refuses the task. Version 3 added `lang`.
	version: 5,
	migrate: (input, checkpoint, from) => {
		if (from < 2 || from > 4) throw new Error(`melian.checks cannot resume a version-${from} task`);
		return { input: input as unknown as ChecksInput, checkpoint: checkpoint as unknown as ChecksState };
	},
	initial: () => ({ phase: "start" }),
	phases: {
		start: async (task, runtime, context) => {
			// A task another build created ends aborted, so a review on this build runs it again under its own key.
			if (!builtHere("checks", task.input)) {
				await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context);
				return;
			}
			const { changeset, config, source, tier, rerun, writer, cold, lang, request } = task.input;
			const run = identityKey({ ...task.input.identity, task: runtime.taskId });
			let checks: string[];
			try {
				checks = checksOfTier(config, tier);
			} catch (error) {
				if (!(error instanceof CheckError)) throw error;
				const failed = { message: error.message, detail: { code: error.code } };
				await runtime.commit(() => ({ status: "terminal", outcome: { status: "failed", error: failed } }), context);
				return;
			}
			await runtime.commit(async (tx) => {
				const { runs } = await tx.doc(ChecksDocument, runtime.conversationId);
				const sources = await tx.doc(CheckSources, runtime.conversationId, String(runtime.taskId), null);
				const records: Record<string, CheckRunRecord> = {};
				const tasks: Record<string, number> = {};
				for (const check of checks) {
					const kept = rerun?.checks.includes(check) === false ? rerun.kept[check] : undefined;
					if (kept !== undefined) {
						records[check] = kept;
						continue;
					}
					if ((deterministicChecks as readonly string[]).includes(check)) {
						tasks[check] = await tx.createTask(
							CheckTask,
							{
								run,
								check: check as DeterministicCheck,
								changeset,
								config,
								source,
								writer,
								cold,
								created: Date.now(),
								authority: identityKey({ ...task.input.identity, task: runtime.taskId }),
								...(lang === undefined ? {} : { lang }),
								...(request === undefined ? {} : { request }),
								...(task.input.code === undefined ? {} : { code: task.input.code }),
								...(task.input.packages === undefined ? {} : { packages: task.input.packages }),
							},
							{ ownership: { kind: "task", taskId: runtime.taskId } },
						);
						sources.tasks[check] = tasks[check]!;
						continue;
					}
					const reason = skippedReason(check);
					records[check] =
						reason === undefined
							? { name: check, status: "failed", reason: "unknownCheck", error: `no check is named ${check}` }
							: { name: check, status: "skipped", reason };
				}
				runs[run] = records;
				const ids = Object.values(tasks) as TaskId[];
				if (ids.length === 0) {
					return {
						status: "terminal",
						outcome: { status: "completed", result: checks.map((check) => records[check]!) },
					};
				}
				return {
					status: "waiting",
					checkpoint: { phase: "collect", checks, tasks },
					on: ids,
					policy: "allSettled",
				};
			}, context);
		},
		collect: async (task, runtime, context) => {
			// A task another build created ends aborted, so a review on this build runs it again under its own key.
			if (!builtHere("checks", task.input)) {
				await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context);
				return;
			}
			const { checks, tasks } = task.state.checkpoint;
			const names = Object.keys(tasks);
			const outcomes = await runtime.outcomes(
				names.map((name) => tasks[name] as TaskId<CheckRunRecord>),
				context,
			);
			const run = identityKey({ ...task.input.identity, task: runtime.taskId });
			await runtime.commit(async (tx) => {
				const { runs } = await tx.doc(ChecksDocument, runtime.conversationId);
				const records = { ...runs[run] };
				// A check task that ended without recording itself, such as one that faulted, failed.
				names.forEach((name, index) => {
					const outcome = outcomes[index]!;
					if (outcome.status === "completed") return;
					const message =
						"error" in outcome && outcome.error !== undefined ? outcome.error.message : outcome.status;
					records[name] = { name, status: "failed", reason: outcome.status, error: message };
				});
				runs[run] = records;
				return {
					status: "terminal",
					outcome: { status: "completed", result: checks.map((check) => records[check]!) },
				};
			}, context);
		},
	},
	abort: async (_task, runtime, context) => {
		await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context);
	},
});

/**
 * The extension that runs checks. Install it in the registry of every harness that calls {@link runChecks}, including
 * one reopened after a crash, so pending check tasks resume. Static checks take their execution environment from the
 * harness's `env` option, the seam a container environment replaces. `environment` is the host's: its `GITHUB_TOKEN` or
 * `GH_TOKEN` downloads pinned tools through GitHub's release API.
 */
export function checksExtensionFor(environment: NodeJS.ProcessEnv, incoming?: StaticInput) {
	return defineExtension({ name: "melian.checks", tasks: [ChecksTask, checkTask(environment, incoming)] });
}

/** {@link checksExtensionFor} without a host environment, so pinned tools download with no token. */
export const checksExtension = checksExtensionFor({});

/** What {@link runChecks} runs. */
export interface RunChecksInput {
	/** The changeset's root conversation, which owns its findings and check records. */
	readonly rootConversationId: ConversationId;
	readonly changeset: Changeset;
	/** The configuration for the repository root, read from `source`; it names the tier's checks and static settings. */
	readonly config: MelianConfig;
	/** Where policy is read from: the base commit for a pull request. */
	readonly source: RepositorySource;
	/** Defaults to `fast`. */
	readonly tier?: string;
	/**
	 * Whether the head's writer is trusted to have its own code run, which `static.mutation` does. Without it that check
	 * records a skip. Part of the run's identity when mutation testing is on, so a change of trust runs it again.
	 */
	readonly writer?: WriterTrust;
	/** Run again the checks that failed in an earlier run with the same identity, or the whole tier if that run did not complete. */
	readonly rerunFailed?: boolean;
	/**
	 * Run `static.mutation` with no earlier head's results, so its result can let the review pass. Without it, a later
	 * head of the same review target reuses the last judged head's, and the check is `provisional`.
	 */
	readonly cold?: boolean;
}

// What decides a run's results: both commits, the tier, and the request every check of the run answers, so a build
// that pins another tool, a bumped install, another host, or a change of the head's trust runs it again. A run whose
// request is not reusable never stands for a later one.
async function runIdentity(
	input: RunChecksInput,
	tier: string,
): Promise<{
	identity: Omit<RunIdentity, "task">;
	request: string;
	asked: KeyedRequest<RecordJson>;
	reusable: boolean;
	lang: string | null;
}> {
	const { base, head } = input.changeset.revision;
	const { repoRoot } = input.changeset;
	const analyser = (tool: "biome" | "tsc") => ({
		from: staticToolSource(repoRoot, tool).from,
		version: staticToolVersion(repoRoot, tool),
	});
	const facts: CheckRequestInput = {
		config: input.config,
		source: input.source,
		tools: (await ToolProvisioning.manifest()).toJSON(),
		analysers: { biome: analyser("biome"), tsc: analyser("tsc") },
		install: installDigests(repoRoot),
		packages: { digest: melianInstall().digest, identified: melianInstall().identified },
		...(input.config.static.mutation.enabled
			? {
					mutation: {
						stryker: {
							version: strykerVersion(repoRoot),
							installation: mutationInstallation(repoRoot),
							source: staticToolSource(repoRoot, "mutation"),
						},
						writer: input.writer ?? null,
						// A cold run is another run of the check: a provisional result of the same head must not stand in for it.
						cold: input.cold === true,
					},
				}
			: {}),
		// The local environment runs every tool on this host. One that runs tools elsewhere must supply its own host facts.
		host: hostFacts(),
		lang: toolLocale(),
		...(input.source.kind === "worktree" ? { policy: await worktreePolicy(input) } : {}),
	};
	const asked = checkRequest(facts);
	const request = asked.key;
	return {
		identity: { base, head, tier, policy: request.slice(0, 16) },
		request,
		asked,
		reusable: checkReusable(facts),
		lang: facts.lang,
	};
}

// A working tree's melian.yaml files are no commit's, so their text is keyed as the guardrails read it for the touched
// paths, both sides of a rename. A file they cannot read whole makes the run not reusable, and the guardrails report the
// failure as before. The text can still change between keying and running.
async function worktreePolicy(input: RunChecksInput): Promise<readonly PolicyText[] | "unread"> {
	return configLookup(input.changeset.repoRoot, input.source)
		.policyText(Revision.from(input.changeset.revision).paths(), maxKeyedPolicyBytes)
		.catch((error: unknown) => {
			if (error instanceof ConfigError) return "unread";
			throw error;
		});
}

// Whether a rerun repeats this record's check: one that failed, or a mutation run that passed its timeout. That run is
// recorded as a skip, and it leaves the review not reviewed until it is run again, as a failure does.
function repeated(record: CheckRunRecord): boolean {
	return record.status === "failed" || (record.status === "skipped" && record.cause === "timeout");
}

// What a rerun repeats: the checks `repeated` names, or the whole tier when the run did not complete.
function rerunOf(outcome: {
	status: string;
	result?: readonly CheckRunRecord[];
}): ChecksInput["rerun"] | "none" | "all" {
	if (outcome.status !== "completed" || outcome.result === undefined) return "all";
	const again = outcome.result.filter(repeated).map((record) => record.name);
	if (again.length === 0) return "none";
	const kept = Object.fromEntries(
		outcome.result.filter((record) => !repeated(record)).map((record) => [record.name, record]),
	);
	return { checks: again, kept };
}

/**
 * Runs a tier's checks on the changeset's revision as durable tasks in its root conversation: one task per check,
 * waited on together, each replacing its findings at the revision in the root's findings document and recording its status
 * under the run's identity, in one commit. Resolves with the run's identity and one record per check the tier names, in
 * the tier's order.
 *
 * Asking again with the same base, head, tier, configuration, source, and tool pins, even from a new process after a crash, finds
 * the task already started and waits for it, so the checks run once. A different base, configuration, source, or tool pin runs
 * them again. `rerunFailed` runs again the checks that failed, as a new task with its own identity, so a transient
 * failure is not kept for good. Lens checks are recorded as skipped, since they run in the lens step; a name that is no
 * check is recorded as failed with `unknownCheck`. Rejects when the tier is unknown or includes
 * itself, and when the root conversation does not exist.
 */
export async function runChecks(harness: Harness, input: RunChecksInput, context: Context): Promise<CheckRun> {
	const tier = input.tier ?? "fast";
	const root = await harness.conversation(input.rootConversationId, context);
	if (root === undefined) {
		throw new CheckError("unknownConversation", tier, `no conversation has ID ${input.rootConversationId}`);
	}
	const { identity, request, asked, reusable, lang } = await runIdentity(input, tier);
	const key = identityKey({ ...identity, task: 0 });
	const task: ChecksInput = {
		identity,
		changeset: input.changeset.toJSON(),
		config: input.config,
		source: input.source,
		tier,
		writer: input.writer,
		...(input.cold === true ? { cold: true } : {}),
		lang,
		request,
		...builtBy("checks"),
	};
	// An unknown tier fails the checks task with its own error, so it is not this call's to report.
	let knownTier = true;
	try {
		checksOfTier(input.config, tier);
	} catch (error) {
		if (!(error instanceof CheckError)) throw error;
		knownTier = false;
	}
	const revision = Revision.key(input.changeset.revision);
	// Starts a run unless one with this key exists, or replaces `stale` with a rerun when it is still the key's task. A task
	// whose run lost the revision's mutation authority ended aborted, so `restart` replaces it too, and so is one another
	// build ended aborted.
	const start = (rerun: ChecksInput["rerun"] | undefined, stale: number | undefined, restart: boolean) =>
		root.commit(async (tx) => {
			const runs = await tx.doc(ChecksDocument, root.id);
			runs.requests ??= {};
			if (runs.requests[request] === undefined) runs.requests[request] = asked.request;
			const existing = runs.tasks[key];
			if (existing !== stale && !restart && reusable && (await attachable(tx, existing, ["aborted"]))) {
				// A finished run whose sightings another run has since replaced is not reused, so a repeat review runs
				// the check again rather than read as not reviewed each time. The verdict proves the stamp again as it decides.
				// A run still going is attached to whatever its slots hold: a second one beside it would write the same slots.
				// A failed check holds no findings to lose, and a rerun of it is the caller's to ask for.
				const own = { ...identity, task: existing as number };
				const { proof, state } = await StaticProof.inCommit(tx, root.id, own);
				const records = Object.values(runs.runs[identityKey(own)] ?? {}).filter(
					({ status }) => status !== "failed",
				);
				const live = (await tx.task(existing as TaskId))!.state.status !== "terminal";
				if (live || proof.replaced(state, revision, records, request).length === 0)
					return existing as TaskId<CheckRunRecord[]>;
			}
			const created = await tx.createTask(ChecksTask, rerun === undefined ? task : { ...task, rerun }, {
				ownership: { kind: "conversation" },
			});
			if (stale !== undefined) {
				const previous = await tx.doc(CheckSources, root.id, String(stale), null);
				const sources = await tx.doc(CheckSources, root.id, String(created), null);
				for (const name of Object.keys(rerun?.kept ?? {})) {
					const source = previous.tasks[name];
					if (source !== undefined) sources.tasks[name] = source;
				}
			}
			runs.tasks[key] = created;
			if (knownTier) {
				runs.owners ??= {};
				runs.owners[revision] = identityKey({ ...identity, task: created });
			}
			return created;
		}, context);
	// Retire older parents before aborting their children; commit the new parent's authority with its creation.
	let restart = false;
	if (knownTier) {
		const retirement = await root.commit(async (tx) => {
			const runs = await tx.doc(ChecksDocument, root.id);
			runs.owners ??= {};
			const parent = runs.tasks[key];
			const authority = parent === undefined ? undefined : identityKey({ ...identity, task: parent });
			const lost = runs.owners[revision] !== authority;
			if (parent === undefined || lost) runs.owners[revision] = `retired:${key}`;
			return { restart: lost, authority: runs.owners[revision]! };
		}, context);
		restart = retirement.restart;
		await abortRetiredMutation(harness, revision, retirement.authority, context);
	}
	let taskId = await start(undefined, undefined, restart);
	let settled = await harness.waitForTask(taskId, context);
	if (input.rerunFailed) {
		const rerun = rerunOf(settled.state.outcome as { status: string; result?: readonly CheckRunRecord[] });
		if (rerun !== "none") {
			taskId = await start(rerun === "all" ? undefined : rerun, taskId, false);
			settled = await harness.waitForTask(taskId, context);
		}
	}
	const { outcome } = settled.state;
	if (outcome.status === "completed") {
		return { identity: { ...identity, task: taskId }, request, records: outcome.result };
	}
	if (outcome.status === "failed") {
		const code = (outcome.error.detail as { code?: CheckErrorCode } | undefined)?.code ?? "notCompleted";
		throw new CheckError(code, tier, outcome.error.message);
	}
	const reason = outcome.status === "faulted" ? outcome.error.message : (outcome.reason ?? outcome.status);
	throw new CheckError("notCompleted", tier, `the ${tier} checks ended ${outcome.status}: ${reason}`);
}

/** The check records of one run, by check. Empty when no run has that identity. */
export async function readCheckRecords(
	harness: Pick<Harness, "snapshot">,
	rootConversationId: ConversationId,
	identity: RunIdentity,
	context: Context,
): Promise<Readonly<Record<string, CheckRunRecord>>> {
	const document = await harness.snapshot(ChecksDocument, rootConversationId, context);
	return structuredClone(document?.runs[identityKey(identity)] ?? {});
}
