import {
	Adjudication,
	type ChangedFile,
	type CheckCause,
	type CheckRecord,
	type CheckStatus,
	ConfigError,
	canonicalJson,
	LensError,
	type MelianConfig,
	type ModelRoute,
	openSource,
	type PreExistingCap,
	type PublicationDetails,
	type RepositorySource,
	type Resolution,
	type ReviewPlan,
	Revision,
	type ScrutinyLevel,
	type Severity,
	type StoredPlan,
	type StoredVerdict,
	Verdict,
	type Walkthrough,
} from "@melian-agent/core";
import { verdictWithLegacyCaveats, withLegacyCaveats } from "./caveats.ts";
import type { RunIdentity } from "./checks.ts";
import { codeVersion, melianInstall } from "./code-version.ts";
import { configsFor } from "./configurations.ts";
import {
	FindingsDocument,
	type FindingsState,
	findingsVersion,
	type Producer,
	readFindings,
	seenBefore,
} from "./findings.ts";
import {
	type Context,
	type ConversationId,
	type DocumentReader,
	defineDoc,
	defineTask,
	type JsonObject,
} from "./harness.ts";
import type { StoredBudgetEnd } from "./lens-tools.ts";
import { ReviewIndex } from "./review-index.ts";
import { RoundWriter } from "./rounds.ts";
import { type CountedSighting, fingerprinted, settle, unsettledBy } from "./settled-round.ts";
import { StaticProof } from "./static-proof.ts";
import { TaskTiming } from "./task-timing.ts";

// Type aliases with mutable arrays, not core's interfaces: a document's value must satisfy Pi's JsonObject.
type StoredAlias = string[] | { rules: string[]; distinct?: boolean };
type StoredCheck = {
	name: string;
	status: CheckStatus;
	reason?: string;
	cause?: CheckCause;
	error?: string;
	version?: string;
	level?: ScrutinyLevel;
	budgetEnded?: StoredBudgetEnd;
	lineage?: {
		thinking?: {
			level: NonNullable<ModelRoute["thinking"]> | "unset";
			wanted: NonNullable<ModelRoute["thinking"]> | "unset";
			by: string;
		};
		model: string;
		wanted?: string;
		by: string;
		answeredAt?: NonNullable<ModelRoute["thinking"]>;
		moved?: { by: string; from: string; to: string };
		outside: boolean;
	};
	caveats?: string[];
};

/**
 * Where a review's revision came from. A `pull-request` review names the repository and pull request as its provider
 * reported them, and the base branch's tip and head commit the provider reported when the review fetched it. Any other
 * review is a `range`, even one naming the refs Melian fetched for a pull request.
 */
export type ReviewOrigin =
	| { readonly kind: "range" }
	| {
			readonly kind: "pull-request";
			readonly repository: { readonly owner: string; readonly name: string };
			readonly pullRequest: number;
			readonly base: string;
			readonly head: string;
	  };

/**
 * What a verdict was decided from, recorded beside it: its {@link ReviewOrigin}, where policy came from (`worktree`,
 * `revision:<sha>`, or `config` when the review named no source), the tier's checks, each lens that ran as
 * `name@version@level`, the level of the run whose record stands for it, and the review plan, as `ReviewPlan.from`
 * reads it, when the review had one. Publishing reads it to refuse a verdict that must never reach a pull request; a
 * summary reads the plan the review ran under, even after a crash, rather than resolve another.
 */
export type VerdictProvenance = ReviewOrigin & {
	readonly policy: string;
	readonly manifest: readonly string[];
	readonly lenses: readonly string[];
	readonly plan?: StoredPlan;
	readonly verifierVersion?: string;
	readonly walkthrough?: string;
};

type StoredProvenance = {
	kind: "range" | "pull-request";
	repository?: { owner: string; name: string };
	pullRequest?: number;
	base?: string;
	head?: string;
	policy: string;
	manifest: string[];
	lenses: string[];
	plan?: StoredPlan;
	verifierVersion?: string;
	// The key of the walkthrough request the review asked beside its verdict, whose walkthrough publication posts.
	walkthrough?: string;
};

// The adjudication task that recorded a verdict, and the findings version it read before deciding. Absent for a verdict
// recorded before Melian kept it.
type StoredDecision = { task: number; findingsVersion: number };

// Each revision's verdict, keyed by `Revision.key` of its base and head, on the changeset's root conversation, with what
// it was decided from and the task that decided it under the same key.
export type StoredVerdictState = {
	verdicts: Record<string, StoredVerdict>;
	provenance?: Record<string, StoredProvenance>;
	decisions?: Record<string, StoredDecision>;
	details?: Record<string, PublicationDetails>;
	walkthroughs?: Record<string, Walkthrough>;
	walkthroughNotes?: Record<string, string>;
	// Finished or replaced summariser attempts since the last success; pending tasks spend no attempt.
	walkthroughAttempts?: Record<string, number>;
	// Each revision's walkthroughs by the key of the request that wrote them, with the light route, as
	// `provider/model@thinking`, of the model that answered, so a review never replaces another request's walkthrough.
	// `walkthroughs` holds those an older Melian stored without a route.
	routedWalkthroughs?: Record<string, Record<string, { walkthrough: Walkthrough; by: string }>>;
	// Walkthroughs a version 15 or 16 Melian stored by the light route that wrote them, which only a verdict that names
	// no request posts.
	slotWalkthroughs?: Record<string, Record<string, Walkthrough>>;
};

class VerdictState {
	readonly stored: StoredVerdictState;

	constructor(stored: StoredVerdictState) {
		this.stored = stored;
	}

	static upgrade(value: unknown, from: number): StoredVerdictState {
		if (from < 1)
			throw new Error(`the verdict document needs migrating from version ${from}, which Melian cannot do`);
		const state = value as StoredVerdictState;
		const walkthroughs = { ...state.walkthroughs };
		const walkthroughNotes = { ...state.walkthroughNotes };
		for (const [revision, walkthrough] of Object.entries(walkthroughs)) {
			if (walkthrough.note !== undefined) {
				walkthroughNotes[revision] = "No walkthrough available. The summariser returned no summary.";
				delete walkthroughs[revision];
			}
		}
		const verdicts = Object.fromEntries(
			Object.entries(state.verdicts).map(([revision, verdict]) => {
				const upgraded = Verdict.upgrade(verdict);
				return [revision, from >= 13 ? upgraded : verdictWithLegacyCaveats(upgraded)];
			}),
		);
		// Only a document older than version 17 reaches here. Version 15 and 16 store walkthroughs by route alike, so
		// both move aside with one conversion; an older document has none.
		const { routedWalkthroughs, ...rest } = state as StoredVerdictState & {
			routedWalkthroughs?: Record<string, Record<string, Walkthrough>>;
		};
		return new VerdictState({
			...rest,
			...(routedWalkthroughs === undefined ? {} : { slotWalkthroughs: routedWalkthroughs }),
			verdicts,
			...(state.walkthroughs === undefined ? {} : { walkthroughs }),
			...(Object.keys(walkthroughNotes).length === 0 ? {} : { walkthroughNotes }),
		}).toJSON();
	}

	toJSON(): StoredVerdictState {
		return this.stored;
	}
}

export const VerdictDocument = defineDoc<StoredVerdictState>({
	kind: "melian.verdicts",
	version: 18,
	// Version 18 lets a finding's dismissal hold its kind and mitigating files, so an older build refuses a store this
	// one wrote rather than fail on them; a version 17 document reads unchanged.
	// Version 17 keeps walkthroughs by the key of the request that wrote them, and the verdict's provenance names the
	// request it was decided beside; a version 15 or 16 document's walkthroughs move to `slotWalkthroughs`, and a version
	// 16 reader refuses this one.
	// Version 16 lets a check's lineage name `answeredAt`, the level its model's own route entry ran it at, so an older
	// build refuses a store this one wrote rather than drop that level; a version 15 document reads unchanged.
	// Version 15 keeps walkthroughs by the light route that wrote them, so an older build refuses a store this one wrote
	// rather than write a route-less walkthrough beside them; a version 14 or 13 document reads unchanged.
	// Version 14 lets a provenance's plan hold lens routes; a version 13 plan has none and reads unchanged.
	// Version 13 lets a check record carry caveats; a version 12 verdict has none and reads unchanged.
	// Version 10 permits protected-claim diagnostics; old verdicts keep their recorded resolutions.
	scope: "conversation",
	history: "rewindable",
	fork: "asOf",
	initial: () => new VerdictState({ verdicts: {} }).toJSON(),
	// Version 9 lets a check that did not complete be `provisional`, a mutation run that reused an earlier head's results;
	// a version 8 verdict has none and reads unchanged.
	// Version 8 lets a finding hold what its guardrail matched and which file and entry decided its resolution; a
	// version 7 finding holds neither and reads unchanged.
	// Version 7 lets a verdict list its important pre-existing findings and a finding hold an original severity; a
	// version 6 verdict has neither and reads unchanged. Older records keep head-only keys and leave per-lens standards absent.
	migrate: (value, from) => (from >= 17 ? (value as StoredVerdictState) : VerdictState.upgrade(value, from)),
});

// What the adjudication task decides from. Everything is fixed when the review creates it, so a rerun decides alike.
export type AdjudicationTaskInput = {
	root: ConversationId;
	repoRoot: string;
	base: string;
	head: string;
	// Where per-path configuration is read from; without it, `config` applies to every path.
	policy?: RepositorySource;
	// `configsFor`'s fingerprint of the policy the findings resolved under when the review created the task: each
	// path's layers and each lens's declared default, which `config` does not hold. A working tree's policy can change
	// under one source, so a repeat review after such a change starts a new task. Absent without a policy source, and
	// from a task an older Melian created.
	resolutionPolicy?: string;
	// `preExisting` is absent from an input an older Melian stored, and every cap is then advisory.
	config: {
		resolution: Record<Severity, Resolution> & { preExisting?: Record<Severity, PreExistingCap> };
		ruleAliases: Record<string, StoredAlias>;
	};
	// Every check the review's tier names. One with no record in `checks` makes the verdict not reviewed.
	manifest: string[];
	checks: StoredCheck[];
	// The findings document's version of this revision when the review read it: a dismissal or a new sighting changes
	// it, so a repeat review after one starts a new task rather than return the verdict from before.
	findingsVersion: number;
	allowSkip: string[];
	// The producers whose sightings at the revision count, derived from the manifest: each lens the review ran, by check and
	// version with the level of the run whose record stands for it, and every other check of the manifest, by name and
	// the tool version its record names. A lens that configuration has since disabled or retiered, or a quick run that
	// escalated, left sightings at this revision that are not this review's. One an older Melian recorded names a lens's
	// version alone, and still reads its own sightings.
	producers: { check: string; version?: string; ids?: string[] }[];
	// Recorded with the verdict, so publishing can refuse one that came from a range or from the working tree.
	provenance: StoredProvenance;
	// Absent from a task created before `asked`, whose `true` capped every lens report no verifier judged at advisory.
	verificationRan?: boolean;
	// The report IDs of every claim the review sent its verifier, or, in a task created before the verify phase recorded
	// them, each candidate's speaker alone. A defect any of them reports owes a judgement, and one no verifier gave leaves
	// the review not reviewed; any other lens report no verifier judged is capped at advisory.
	asked?: string[];
	// What the review ran, recorded in the commit that records the verdict.
	details?: PublicationDetails;
	// The changed files the findings name, with each hunk's ranges, so lens reports one hunk caused merge. Absent from a
	// version 1 input, which merges by snippet alone.
	files?: ChangedFile[];
	// `codeVersion("adjudication")` of the build that created the task, which only that code may decide. Absent from a
	// task created before version 8.
	code?: string;
	// The digest of Melian's install the task was created on, which only that install may decide. Absent
	// from a task created before it was keyed, which then fails to decide.
	packages?: string;
	// Whether Melian could identify that install, so a task on one it could not stands for no task on one it can.
	identified?: boolean;
	// The review's own check run, whose stamp a static check's sightings must carry to count, or `null` when the caller
	// handed in check records with no run. Absent from a task created before version 9, which decides nothing.
	run?: { identity: RunIdentity; request: string } | null;
	// What a round that names a basis counts, which it decides from in place of the findings document: absent from any
	// other round, and from a task created before version 10.
	settled?: StoredSettlement;
};

// The sightings a round with a basis counts, each settled alone by the coverage reader over the store there and the
// round's own records; why its files leave it undecided, when they do; and the findings an earlier round reported. It is
// a fact of one reading, which only `melian dismiss --records` replaces, by another reading of a store that holds each of
// `records`: the runs, checks and judgements this one counted. An input stored before Melian kept those names none, so
// nothing but the review run again reads for it.
export type StoredSettlement = {
	owing?: string;
	counted: JsonObject[];
	earlier: string[];
	records?: string[];
};

// The reason a verdict gives a static check, or the guardrails, whose findings another run wrote after this review's run.
export const replacedReason =
	"another run replaced this check's findings after this review's run wrote them, so a repeat review runs it again";

// What a stored adjudication is reused for: its input, whose `code` names the code that decides it, so a build whose
// deciding code differs decides again. The dismissal, compare and publish read the input back from the key. The JSON
// round trip drops an absent field, which `canonicalJson` refuses.
export function adjudicationKey(input: AdjudicationTaskInput): string {
	return canonicalJson(JSON.parse(JSON.stringify(input)));
}

// `superseded` when a later review of the revision created another adjudication task before this one recorded, or a
// review of another revision started since.
export type AdjudicationResult = "recorded" | "superseded";

// Adjudicates the findings the root conversation holds at the revision under review and records the verdict in
// `VerdictDocument` under that revision. It reads, decides, and writes in one phase that ends in one commit, so a
// rerun after a crash writes the same verdict again. It records nothing once the review index names another task for
// the revision, so a crashed task that resumes late cannot overwrite a newer review's verdict.
export const AdjudicationTask = defineTask<
	AdjudicationTaskInput,
	{ phase: "adjudicate"; legacyTiming?: true },
	AdjudicationResult
>({
	name: "melian.adjudication",
	// Version 2 added `files`, and version 3 marks a task created before stage timing. A version 1 input holds no files,
	// so its task decides by snippet, as it did. Version 6 lets a check record carry caveats; an older one has none.
	// Version 7 lets the provenance's plan hold lens routes; a version 6 input has none and reads unchanged. Version 8
	// adds `code`, so a build before it refuses a task it cannot check; an older input has none, and fails to decide.
	// Version 9 names the review's check run; an older input names none, and its code fails the same check. Version 10 lets
	// a round that names a basis hold what it counted; an older input holds none and reads unchanged.
	version: 10,
	initial: () => ({ phase: "adjudicate" }),
	migrate: (input, checkpoint, from) => ({
		input:
			from >= 6
				? (input as unknown as AdjudicationTaskInput)
				: {
						...(input as unknown as AdjudicationTaskInput),
						checks: (input as unknown as AdjudicationTaskInput).checks.map(withLegacyCaveats),
					},
		checkpoint: { ...(checkpoint as { phase: "adjudicate" }), ...(from < 3 ? { legacyTiming: true as const } : {}) },
	}),
	phases: {
		adjudicate: async (task, runtime, context) => {
			const timing = await TaskTiming.start(runtime, task.state.checkpoint.legacyTiming, context);
			const fail = async (message: string) => {
				await runtime.commit(async (tx) => {
					await timing.end(tx);
					return { status: "terminal", outcome: { status: "failed", error: { message } } };
				}, context);
			};
			// Builds share a store, so one can resume a task another created. Its verdict would sit under the other's code.
			if (task.input.code !== codeVersion("adjudication") || task.input.packages !== melianInstall().digest) {
				await fail(
					"another build's adjudication code, or another install's packages, created this task, so this build decides nothing; run melian review again to decide it here",
				);
				return;
			}
			// A dismissal repeats the stored review's input under this build's code, and an earlier build's names no run.
			const { run } = task.input;
			if (run === undefined) {
				const message =
					"an earlier build of Melian made this review and did not record which check run its findings came from";
				await runtime.commit(async (tx) => {
					await timing.end(tx);
					// A later review that replaced this task decides the verdict, so its caller reads that one.
					const { root, base, head } = task.input;
					const entry = (await tx.doc(ReviewIndex, root)).reviews[Revision.key({ base, head })];
					return entry?.adjudication?.task === runtime.taskId
						? { status: "terminal", outcome: { status: "failed", error: { message } } }
						: { status: "terminal", outcome: { status: "completed", result: "superseded" } };
				}, context);
				return;
			}
			const { root, repoRoot, base, head, policy, config, manifest, checks, allowSkip, producers } = task.input;
			const revision = Revision.key({ base, head });
			// Read before the findings, so a write that lands between the two reads makes the verdict look older, never
			// newer, than what it was decided from.
			// A round with a basis was settled before this task began, so it answers for the findings as they were then.
			const { settled } = task.input;
			const seen =
				settled === undefined
					? await findingsVersion(runtime, root, revision, context)
					: task.input.findingsVersion;
			const findings = await readFindings(runtime, root, revision, context, { producers });
			const carried = [...(await seenBefore(runtime, root, revision, context)), ...(settled?.earlier ?? [])];
			const counted = settled?.counted as unknown as CountedSighting[] | undefined;
			const asked = new Set(task.input.asked);
			// A static check counts only when the stamp on its sightings is this review's own run, by the maintainer's ruling
			// of 2026-11-18 on issue #562, and so do the guardrails; one another run has since written reads as not run. Records handed in with no run
			// are the caller's word. The deciding commit proves it again, since a run can write after this read.
			const replacedIn = (proof: StaticProof, state: FindingsState | undefined) =>
				run === null ? [] : proof.replaced(state, revision, checks, run.request);
			const proof = await StaticProof.read(runtime, root, context, run?.identity);
			const replaced = replacedIn(proof, await runtime.snapshot(FindingsDocument, root, context));
			let decide: (replaced: readonly string[]) => Verdict;
			let verdict: Verdict;
			try {
				const policies =
					policy === undefined
						? undefined
						: await configsFor(repoRoot, policy, counted === undefined ? findings : fingerprinted(counted));
				// The input names the policy the review read. A working tree can change before this phase runs, as after a
				// dismissal a crash cut short, and a verdict decided under another policy must not sit under this input. A
				// fingerprint version 2 made is compared with version 2's recipe, when a full object ID fixes the commit, by
				// the maintainer's ruling of 2026-11-17 on issue #502; a branch or an abbreviated ID can name another commit by
				// now. Git decides which a name is: only a name that resolves to itself, in the repository's object format,
				// is a full object ID, since a branch may be spelt like one. Every other stored fingerprint, the unversioned
				// one the ruling of 2026-10-24 retired included, is compared with the current one.
				const { resolutionPolicy } = task.input;
				if (policies !== undefined && resolutionPolicy !== undefined) {
					const fixedCommit =
						resolutionPolicy.startsWith("2:") &&
						policy?.kind === "revision" &&
						(await openSource(repoRoot, policy)).commit === policy.commit;
					const computed = fixedCommit ? policies.versionTwo : policies.fingerprint;
					if (computed !== resolutionPolicy) {
						throw new ConfigError(
							"invalidValue",
							repoRoot,
							"the resolution policy changed since the review read it, so its verdict would be decided under another",
						);
					}
				}
				const configFor = policies ?? (() => config);
				decide = (gone) => {
					const standing = checks.map((check) =>
						gone.includes(check.name) && check.status !== "failed"
							? { name: check.name, status: "failed" as const, reason: replacedReason }
							: check,
					);
					const kept = counted?.filter(({ sighting }) => !gone.includes(sighting.properties.source.check));
					const settling = kept && settle(kept, configFor);
					const undecided = settled?.owing ?? (kept && unsettledBy(kept));
					const refused =
						undecided === undefined
							? []
							: [{ name: "records", status: "failed" as const, reason: `the round ${undecided}` }];
					return new Adjudication({
						findings:
							settling?.findings ??
							findings.filter((finding) => !gone.includes(finding.properties.source.check)),
						manifest: [...manifest, ...refused.map(({ name }) => name)],
						checks: [...standing, ...refused],
						config: configFor,
						allowSkip,
						...(settling !== undefined
							? { verificationRan: false, unverifiedLevel: ({ id }) => settling.advice.has(id) }
							: task.input.asked === undefined
								? { verificationRan: task.input.verificationRan, unverifiedLevel: task.input.verificationRan }
								: {
										// A dismissal can hand a defect to another of its reports, so the verifier's question names any of them.
										verificationRan: (_, defect) => defect.reportIds().some((id) => asked.has(id)),
										unverifiedLevel: (_, defect) => !defect.reportIds().some((id) => asked.has(id)),
									}),
						seenBefore: carried,
						// A version 1 input holds no files, so no hunk merges it and the snippet rule decides alone.
						revision: Revision.from({ base, head, files: task.input.files ?? [] }),
					}).adjudicate();
				};
				verdict = decide(replaced);
			} catch (error) {
				// A policy that cannot be read is the task's outcome rather than a fault. It may not fail the same way next
				// time, as when a shallow clone fetches the base later, so the next review starts a new task.
				// A lens file is policy too: its declared resolution is read with the finding's configuration.
				if (!(error instanceof ConfigError) && !(error instanceof LensError)) throw error;
				await fail(error.message);
				return;
			}
			await runtime.commit(async (tx) => {
				await timing.end(tx);
				const current = (await tx.doc(ReviewIndex, root)).reviews[revision]?.adjudication?.task;
				// An entry without an adjudication task was replaced by a review that has not created one yet.
				if (current !== runtime.taskId) {
					return { status: "terminal", outcome: { status: "completed", result: "superseded" } };
				}
				// A review of another revision that started since may have had a dismissal made on it, which this verdict
				// would read untested against this revision's code, so a stale review records none.
				// A store that has recorded no revision has no newer one.
				const newest = (await tx.doc(FindingsDocument, root)).revisions.at(-1);
				if (newest !== undefined && newest !== revision) {
					// This task never decides, so a review of the revision run again must start a fresh one, not attach here.
					const index = await tx.doc(ReviewIndex, root);
					const { adjudication: _, ...entry } = index.reviews[revision]!;
					index.reviews = { ...index.reviews, [revision]: entry };
					return { status: "terminal", outcome: { status: "completed", result: "superseded" } };
				}
				const inCommit = await StaticProof.inCommit(tx, root, run?.identity);
				const now = replacedIn(inCommit.proof, inCommit.state);
				if (now.some((name) => !replaced.includes(name))) verdict = decide([...new Set([...replaced, ...now])]);
				const document = await tx.doc(VerdictDocument, root);
				await new RoundWriter(tx, root).record(revision, runtime.taskId, verdict.toJSON(), task.input.provenance);
				document.verdicts[revision] = structuredClone(verdict.toJSON());
				document.provenance = { ...document.provenance, [revision]: structuredClone(task.input.provenance) };
				if (task.input.details !== undefined)
					document.details = { ...document.details, [revision]: structuredClone(task.input.details) };
				document.decisions = { ...document.decisions, [revision]: { task: runtime.taskId, findingsVersion: seen } };
				return { status: "terminal", outcome: { status: "completed", result: "recorded" } };
			}, context);
		},
	},
	abort: async (_task, runtime, context) => {
		const timing = await TaskTiming.read(runtime, context);
		await runtime.commit(async (tx) => {
			await timing.end(tx);
			return { status: "terminal", outcome: { status: "aborted" } };
		}, context);
	},
});

export function adjudicationInput(options: {
	root: ConversationId;
	repoRoot: string;
	base: string;
	head: string;
	policy: RepositorySource | undefined;
	resolutionPolicy?: string | undefined;
	config: Pick<MelianConfig, "resolution" | "ruleAliases">;
	manifest: readonly string[];
	checks: readonly CheckRecord[];
	findingsVersion: number;
	allowSkip: readonly string[];
	producers: readonly Producer[];
	origin: ReviewOrigin;
	lenses: readonly string[];
	plan?: ReviewPlan | undefined;
	verifierVersion?: string;
	asked?: readonly string[];
	files?: readonly ChangedFile[];
	run: { readonly identity: RunIdentity; readonly request: string } | null;
	/** The key of the walkthrough request the review asked, which publication posts beside the verdict. */
	walkthrough?: string | undefined;
	settled?: StoredSettlement | undefined;
}): AdjudicationTaskInput {
	const { root, repoRoot, base, head, policy, config, manifest, checks, findingsVersion, allowSkip, producers } =
		options;
	const { origin } = options;
	const provenance: StoredProvenance = {
		...(options.verifierVersion === undefined ? {} : { verifierVersion: options.verifierVersion }),
		kind: origin.kind,
		...(origin.kind === "pull-request"
			? {
					repository: { ...origin.repository },
					pullRequest: origin.pullRequest,
					base: origin.base,
					head: origin.head,
				}
			: {}),
		policy: policy === undefined ? "config" : policy.kind === "worktree" ? "worktree" : `revision:${policy.commit}`,
		manifest: [...manifest],
		lenses: [...options.lenses].sort(),
		...(options.plan === undefined ? {} : { plan: options.plan.toJSON() }),
		...(options.walkthrough === undefined ? {} : { walkthrough: options.walkthrough }),
	};
	return {
		root,
		repoRoot,
		base,
		head,
		...(policy === undefined ? {} : { policy: { ...policy } }),
		...(options.resolutionPolicy === undefined ? {} : { resolutionPolicy: options.resolutionPolicy }),
		config: {
			resolution: structuredClone(config.resolution),
			ruleAliases: structuredClone(config.ruleAliases) as Record<string, StoredAlias>,
		},
		manifest: [...manifest],
		checks: checks.map((check) => structuredClone(check) as StoredCheck),
		findingsVersion,
		allowSkip: [...allowSkip],
		producers: producers.map(({ ids, ...source }) => ({
			...source,
			...(ids === undefined ? {} : { ids: [...ids] }),
		})),
		provenance,
		...(options.asked === undefined ? {} : { asked: [...options.asked].sort() }),
		...(options.files === undefined ? {} : { files: structuredClone([...options.files]) }),
		code: codeVersion("adjudication"),
		packages: melianInstall().digest,
		identified: melianInstall().identified,
		run: options.run === null ? null : { identity: { ...options.run.identity }, request: options.run.request },
		...(options.settled === undefined ? {} : { settled: options.settled }),
	};
}

/**
 * What the verdict recorded for `revision` was decided from, or `undefined` when that revision has none, or its
 * verdict was recorded before Melian kept provenance.
 */
export async function readProvenance(
	reader: Pick<DocumentReader, "snapshot">,
	rootConversationId: ConversationId,
	revision: string,
	context: Context,
): Promise<VerdictProvenance | undefined> {
	const document = await reader.snapshot(VerdictDocument, rootConversationId, context);
	const stored = document?.provenance;
	if (stored === undefined || !Object.hasOwn(stored, revision)) return undefined;
	return structuredClone(stored[revision]) as VerdictProvenance;
}

/**
 * The adjudication task that recorded the verdict for `revision` and the findings version it decided from, or
 * `undefined` when that revision has no verdict, or its verdict was recorded before Melian kept them.
 */
export async function readDecision(
	reader: Pick<DocumentReader, "snapshot">,
	rootConversationId: ConversationId,
	revision: string,
	context: Context,
): Promise<StoredDecision | undefined> {
	const decisions = (await reader.snapshot(VerdictDocument, rootConversationId, context))?.decisions;
	return decisions === undefined || !Object.hasOwn(decisions, revision) ? undefined : { ...decisions[revision]! };
}

/**
 * The verdict recorded for `revision` on the changeset's root conversation, or `undefined` when that revision has none.
 * `revision` is the {@link Revision.key} of the base and head reviewed, so a pull request retargeted onto another base
 * has a verdict of its own. A copy, so changing it cannot reach the harness's cached document.
 */
export async function readVerdict(
	reader: Pick<DocumentReader, "snapshot">,
	rootConversationId: ConversationId,
	revision: string,
	context: Context,
): Promise<Verdict | undefined> {
	const document = await reader.snapshot(VerdictDocument, rootConversationId, context);
	if (document === undefined || !Object.hasOwn(document.verdicts, revision)) return undefined;
	return Verdict.from(structuredClone(document.verdicts[revision]!));
}
