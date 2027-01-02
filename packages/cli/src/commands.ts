import { existsSync } from "node:fs";
import { lstat, mkdtemp, readdir, rename, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
	type AlsoReportedAs,
	Changeset,
	checksOfTier,
	DirectoryRecordStore,
	type DismissalKind,
	describeInheritance,
	everyRecordCounts,
	FindingsLog,
	Lens,
	loadConfig,
	loadSecrets,
	type MelianConfig,
	type PullRequest,
	type RecordEnvelope,
	RecordSet,
	Rendering,
	type RepositoryPermission,
	type RepositorySource,
	ReviewPlan,
	type ReviewProvider,
	type ReviewStatus,
	Revision,
	reviewPayloads,
	git as runGit,
	SharedRecord,
	Standards,
	type StoredRunDetails,
	TierAccount,
	userFiles,
	type Verdict,
	visibleText,
	writesWriterTrust,
} from "@melian-agent/core";
import {
	CallerContext,
	ChangeLenses,
	type CheckRun,
	type Closing,
	type CoverageAnswer,
	CoverageReader,
	checksExtensionFor,
	backgroundContext as context,
	createMemoryStorage,
	createModels,
	createNodeExecutionEnv,
	createReviewRegistry,
	type Dismissal,
	DismissError,
	DismissHarness,
	exportStatic,
	FilePolicies,
	interruptedVerdict,
	JudgingFiles,
	lensesByPath,
	NpmSource,
	OwedRead,
	openHarness,
	openPublishHarness,
	openReviewHarness,
	type PlantedReport,
	PrepareSpans,
	PresentChange,
	type ProbeGap,
	type Publication,
	PublishError,
	plantedReports,
	policyLensNames,
	publishReview,
	type RecordedDismissal,
	type RecordedRead,
	RecordedRound,
	type Review,
	ReviewError,
	type ReviewHarness,
	type ReviewOptions,
	type ReviewOrigin,
	RoundReader,
	readProvenance,
	readVerdict,
	recordDismissal,
	reviewChangeset,
	runChecks,
	StageTelemetry,
	type StoredState,
	summarizeReview,
	TelemetryReader,
	ToolProvisioning,
	triageFloor,
	type WriterTrust,
} from "@melian-agent/pipeline";
import { DecisionIndexWarning } from "./decision-index.ts";
import { CopiedRecords, LocalRecords, PlantedWait } from "./local-records.ts";
import {
	decisionProviderRefusal,
	type fallbackDecider,
	idleModels,
	isScripted,
	reviewModels,
	scriptVariable,
	Triage,
} from "./models.ts";
import { OwedAnswer } from "./owed-answer.ts";
import { RecordSource } from "./record-source.ts";

import { CliError, git, openStorage, roundChangeset, stateDirectory, storagePath } from "./repository.ts";

import { PullRequestStatus } from "./review-status.ts";

import { LocalStoreFailure, SharedDismissal } from "./shared-dismissal.ts";
import {
	checkExpected,
	currentBase,
	fetchedPullRequest,
	gitHubFor,
	parseTarget,
	pullRequestChangeset,
} from "./target.ts";

/** Where a command reads and writes: its working directory, environment, and output. */
export interface Io {
	readonly cwd: string;
	readonly env: NodeJS.ProcessEnv;
	readonly stdout: (text: string) => void;
	readonly stderr: (text: string) => void;
	/** Whether standard output takes colour: a terminal, with `NO_COLOR` unset. */
	readonly color: boolean;
	/** Whether standard output is a terminal, which `output.emoji: auto` asks. */
	readonly tty?: boolean;
	/** The path the shell ran `melian` from, which `doctor` reports. */
	readonly executable?: string;
	/** A seam for tests: the decider triage asks, in place of the LLM fallback, which scripted mode never triages with. */
	readonly decide?: typeof fallbackDecider;
	/** When the process started, in epoch milliseconds, so a review's spans cover its startup. */
	readonly startedAt?: number;
}

/**
 * `melian review`'s exit codes: `0` passed, `1` findings with one blocking, `2` not reviewed, `3` findings with none
 * blocking. A review that could not start at all also exits `2`, since nothing was reviewed.
 */
export const reviewExitCodes = { passed: 0, blocking: 1, notReviewed: 2, findings: 3 } as const;

/** What `melian review` prints for a verdict, and the exit code it ends with. */
export class ReviewOutcome {
	readonly verdict: Verdict;
	/** The range or `#N` reviewed, which each `melian dismiss` command the verdict prints names. */
	readonly target: string | undefined;

	constructor(verdict: Verdict, target?: string) {
		this.verdict = verdict;
		this.target = target;
	}

	/** One of {@link reviewExitCodes}. */
	exitCode(): number {
		const { verdict } = this;
		if (verdict.status === "not-reviewed") return reviewExitCodes.notReviewed;
		if (verdict.blocking) return reviewExitCodes.blocking;
		return verdict.status === "passed" ? reviewExitCodes.passed : reviewExitCodes.findings;
	}

	/**
	 * The verdict as the terminal shows it, with each finding's ID, which `melian dismiss` takes, and the file and
	 * entry that decided what it requires; with emojis when `emoji` is set, each lens's from `lenses`. `ran` is the
	 * configuration and paths the review selected them under, whose `tier` or `paths` give a lens the version its
	 * findings carry.
	 */
	render(
		color: boolean,
		emoji: boolean,
		lenses: readonly Lens[],
		ran?: { readonly config: MelianConfig; readonly paths: readonly string[] },
		notes?: boolean,
	): string {
		const selected = ran === undefined ? [] : Lens.select(lenses, ran.config, ran.paths).map(({ lens }) => lens);
		// Each variant by its version, loaded or as the review ran it; a name alone only when its variants agree, so a
		// report naming no version shows no variant's emoji as another's.
		const declared = [...lenses, ...selected].flatMap((lens) => (lens.emoji === undefined ? [] : [lens]));
		const lensEmojis = Object.fromEntries([
			...declared.map((lens) => [`lens.${lens.name}@${lens.version}`, lens.emoji!]),
			...declared
				.filter((lens) => lenses.every((other) => other.name !== lens.name || other.emoji === lens.emoji))
				.map((lens) => [`lens.${lens.name}`, lens.emoji!]),
		]);
		const { target } = this;
		return this.verdict.render(
			new Rendering({ color, emoji, lensEmojis, ids: true, decided: true, notes, target, changedPaths: ran?.paths }),
		);
	}
}

// Whether the terminal shows emojis. `output.emoji` is display alone, so it comes from the working tree and the
// preference files, and a configuration that does not load leaves it at `auto`: the command's own work reads its
// policy separately and fails there. `auto` shows them on a terminal whose
// locale, the first of `LC_ALL`, `LC_CTYPE` and `LANG` that is set, is UTF-8.
async function terminalEmoji(io: Io, repoRoot: string): Promise<boolean> {
	const source = { kind: "worktree", preferences: userFiles(io.env).config } as const;
	const setting = await loadConfig(repoRoot, source, ".").then(
		({ config }) => config.output.emoji,
		() => "auto" as const,
	);
	if (setting !== "auto") return setting === "on";
	const locale = io.env.LC_ALL || io.env.LC_CTYPE || io.env.LANG || "";
	return io.tty === true && /utf-?8/i.test(locale);
}

/** The dismissal snapshots a publication attested, grouped by round. */
export class PublicationAttestations {
	readonly rounds: Publication["attestations"];

	constructor(rounds: Publication["attestations"]) {
		this.rounds = rounds;
	}

	render(): string {
		return this.rounds
			.map(({ revision, round, dismissals }) => {
				if (dismissals.length === 0) return "";
				return [
					"Attested dismissals:",
					`  Revision ${visibleText(revision)}, round ${round}`,
					...dismissals.map(
						({ id, ruleId, path, dismissal }) =>
							`  ${visibleText(id)} ${visibleText(ruleId)} in ${visibleText(path)}${describeInheritance(dismissal ?? {})}: ${dismissal?.inheritedFrom === undefined ? `by ${visibleText(dismissal?.by ?? "unknown")} ` : ""}at ${visibleText(dismissal?.at ?? "unknown")}: ${visibleText(dismissal?.reason ?? "No reason stored.")}`,
					),
					"",
				].join("\n");
			})
			.join("");
	}
}

// The download has finished and no other job can write here. Check the whole tree once
// before either reader opens a file. Treat an invalid or incomplete download as missing.
async function receivedDirectory(directory: string): Promise<string | undefined> {
	try {
		if (!(await lstat(directory)).isDirectory()) return undefined;
		const pending = [directory];
		for (const parent of pending) {
			for (const entry of await readdir(parent, { withFileTypes: true })) {
				if (entry.isDirectory()) pending.push(resolve(parent, entry.name));
				else if (!entry.isFile()) return undefined;
			}
		}
		return directory;
	} catch {
		return undefined;
	}
}

// A pull request reads policy from its base. A range on the checked-out commit reads it from the working tree, with the
// preference files, since its author runs Melian; any other range reads it from its base. Credentials come from the
// secrets files whatever the policy's source: they are the maintainer's, not the revision's.
export async function review(
	io: Io,
	argument: string,
	options: {
		readonly model?: string;
		readonly rerun: boolean;
		readonly walkthrough?: boolean;
		readonly trustHead?: boolean;
		readonly cold?: boolean;
		readonly json?: boolean;
		readonly notes?: boolean;
		// Where the review exports its records, as `dir:<path>`, resolved against the working directory.
		readonly records?: string;
		// The base and head the caller approved, such as the melian round workflow's gate; a pull request that moved
		// since is refused before any model credential is read.
		readonly expect?: { readonly base: string; readonly head: string };
		// Fail each level that probes and cannot, rather than run it without probes, and write each such level's check,
		// level and cause to `probeGaps` as JSON, where the reason's text, which can name a path in the head, never goes.
		readonly requireProbes?: boolean;
		readonly probeGaps?: string;
		readonly staticOut?: string;
		readonly staticIn?: string;
		// The store whose records say which files each lens still owes a read, as `dir:<path>` or `git:<remote>`, kept
		// apart from `records`, where the review writes.
		readonly owedFrom?: string;
		// A plan `melian coverage --plan` wrote, and the sha256 the caller expects of its bytes.
		readonly plan?: { readonly path: string; readonly sha256: string };
	},
): Promise<number> {
	const beganAt = Date.now();
	const spans = PrepareSpans.start("startup", io.startedAt ?? beganAt);
	spans.step("resolve");
	const target = parseTarget(argument);
	let changeset: Changeset;
	let source: RepositorySource;
	let origin: ReviewOrigin = { kind: "range" };
	// Whether a check that runs the head's own code may run it here. A pull request's head runs when it sits in the base
	// repository and a writer pushed it. Nothing git records about a committed range, its upstream, its author or where
	// it was fetched from, says whose code it is, so a range runs only on the reviewer's word. Any other head, such as a
	// fork's, runs its tests only in a credential-free job of the Actions host.
	let writer: WriterTrust = { trusted: false, detail: committedRange };
	// Which repositories the review's store may be: a pull request's own, and its head's, or none for a range.
	let owedReview: Parameters<typeof RecordSource.owedBy>[1] = { kind: "range" };
	if (target.kind === "pullRequest") {
		const provider = await gitHubFor(io.cwd, io.env);
		const { pullRequest, changeset: fetched } = await fetchedPullRequest(io.cwd, provider, target.number);
		// The policy and origin come from GitHub's answer, and the diff from the refs the fetch wrote.
		if (options.expect !== undefined)
			await checkExpected(pullRequest, fetched, options.expect, "nothing was reviewed");
		changeset = fetched;
		source = { kind: "revision", commit: pullRequest.base.sha };
		origin = {
			kind: "pull-request",
			repository: pullRequest.repository,
			pullRequest: pullRequest.number,
			base: pullRequest.base.sha,
			head: pullRequest.head.sha,
		};
		writer = await writerTrust(provider, pullRequest);
		owedReview = {
			kind: "pullRequest",
			repository: pullRequest.repository,
			...(pullRequest.head.repository === undefined ? {} : { head: pullRequest.head.repository }),
		};
	} else {
		changeset = await Changeset.resolve(io.cwd, target.spec);
		source = (await ReviewSource.ofRange(changeset, io.env)).source;
	}
	const split = options.staticIn !== undefined || options.staticOut !== undefined;
	if (split) {
		if (options.staticIn !== undefined && options.staticOut !== undefined)
			throw new CliError("Choose only one of --static-in and --static-out");
		if (
			!options.expect ||
			target.kind !== "pullRequest" ||
			!writer.trusted ||
			writer.by !== "writer" ||
			options.trustHead
		)
			throw new CliError(
				"Separate static checks require a writer’s pull request and --expect-base and --expect-head",
			);
		if (!(await ReviewSource.of(changeset, source).trustsWriters()))
			throw new CliError("Separate static checks require explicit trust.writers: true in the base policy");
	}
	// The reviewer vouches for the head on the command line, never in a file the repository holds.
	if (options.trustHead === true) writer = { trusted: true, by: "reviewer" };
	const { repoRoot } = changeset;
	let owedAnswer: ReviewOptions["owed"];
	// The store commit a review with no plan read from a git: store, kept as working state until the review decides.
	let owedCommit: string | undefined;
	let owedRecords: readonly RecordEnvelope[] = [];
	if (options.owedFrom !== undefined) {
		spans.step("owed");
		if (!(await ReviewSource.of(changeset, source).trustsWriters()))
			throw new CliError(
				"--owed-from reads a record store, and the base's melian.yaml does not set trust.writers: true, so no record in it counts",
			);
		// A checked-out range's lens records are written from the working tree with no policy, which no reader counts.
		if (source.kind === "worktree")
			throw new CliError(
				"this range's head is checked out, so its lens records would be written from the working tree, which no reader counts; review it from another checkout, or without --owed-from",
			);
		// Several merge bases keep every row owed, so the answer could never clear: such a range is reviewed in full, and
		// a head's author who makes several gains only a full review.
		const bases = await changeset.mergeBases();
		if (bases.length > 1) {
			// A named plan must still be this revision's.
			if (options.plan !== undefined)
				await OwedAnswer.checkPlan(
					{ changeset, source, plan: { path: resolve(io.cwd, options.plan.path), sha256: options.plan.sha256 } },
					bases,
				);
			io.stderr(
				`melian: --owed-from: the range has ${bases.length} merge bases, so the owed answer would keep every file owed; reading no store, and reviewing every file\n`,
			);
		} else {
			const store = await RecordSource.owedBy(options.owedFrom, owedReview, repoRoot, io.cwd);
			const keeps = options.plan === undefined && store.kind === "git";
			// A resume reads a git: store at the commit the first attempt read.
			let resumeAt: string | undefined;
			// A separate receiver requires fresh storage. Opening it to look for a resume would create it.
			if (keeps && options.staticIn === undefined) {
				const kept = await openStorage(await storagePath(repoRoot, changeset.id, io.env, isScripted(io.env)));
				try {
					resumeAt = await OwedRead.kept(kept, Revision.key(changeset.revision));
				} finally {
					await kept.close(context);
				}
			}
			const owed = await OwedAnswer.forReview({
				changeset,
				source,
				store,
				env: io.env,
				...(resumeAt === undefined ? {} : { resumeAt }),
				...(options.plan === undefined
					? {}
					: { plan: { path: resolve(io.cwd, options.plan.path), sha256: options.plan.sha256 } }),
			});
			// Until issue #875 widens the selection, an owed row no selected lens covers would run nothing and still pass.
			const [unselected] = owed.unselected();
			if (unselected !== undefined)
				throw new CliError(
					`the owed answer owes ${unselected.lens} a read of ${unselected.key}, which no lens this review selects covers; review without --owed-from`,
				);
			owedAnswer = owed.owed();
			owedRecords = owed.read.records;
			if (keeps && owed.read.commit !== null) owedCommit = owed.read.commit;
		}
	}
	const paths = changeset.revision.paths();
	spans.step("lenses.load");
	const lenses = await Lens.load(repoRoot, source, paths);
	spans.step("standards.load");
	const standardsSource =
		source.kind === "revision" ? source : ({ kind: "revision", commit: changeset.revision.head } as const);
	const standards = await Standards.load(repoRoot, standardsSource, paths);
	spans.step("config");
	const policy = await loadConfig(repoRoot, source, ".");
	const { config: loaded } = policy;
	// Before a login is read or a check runs, so a change that must merge its base first costs nothing.
	await new JudgingFiles(changeset).requireHeld();
	// Under --trust-head the reviewer has read the working tree's melian.yaml, so its mutation settings stand. Without the
	// flag, whether the check runs and for how long is the base's to say, even where the rest of the policy comes from the
	// working tree.
	const checksConfig =
		options.trustHead !== true && source.kind === "worktree"
			? {
					...loaded,
					static: {
						...loaded.static,
						mutation: (await loadConfig(repoRoot, { kind: "revision", commit: await changeset.namedBase() }, "."))
							.config.static.mutation,
					},
				}
			: loaded;
	const tier = loaded.stages["pull-request"] ?? "full";
	const selectedChecks = checksOfTier(loaded, tier);
	if (split && selectedChecks.includes("static.mutation"))
		throw new CliError(
			"Separate static checks cannot run static.mutation alongside other tools. Run the review locally with the head’s tests on a dedicated machine.",
		);
	const staticInput =
		options.staticIn === undefined
			? undefined
			: { directory: await receivedDirectory(resolve(io.cwd, options.staticIn)), tier };
	const callerContext = async (run: CheckRun) => {
		if (!loaded.static.enola.enabled) return undefined;
		if (split && !run.records.some((check) => check.name === "static.enola" && check.status === "ran"))
			return undefined;
		const callerLenses = new Set(
			checksOfTier(loaded, tier)
				.filter((name) => name.startsWith("lens."))
				.map((name) => name.slice(5)),
		);
		const callerPaths = new Set(
			Lens.select(
				lenses.filter((lens) => callerLenses.has(lens.name)),
				loaded,
				paths,
			).flatMap((selection) => selection.files),
		);
		const files = changeset.revision.files.filter(
			(file) => callerPaths.has(file.path) || (file.oldPath !== undefined && callerPaths.has(file.oldPath)),
		);
		if (split && files.length === 0) return undefined;
		if (staticInput) {
			try {
				if (!staticInput.directory) throw new Error("Missing static transfer");
				return await CallerContext.readFrom(staticInput.directory, {
					repoRoot,
					commit: changeset.revision.head,
					policyCommit: source.kind === "revision" ? source.commit : changeset.revision.base,
					tools: await ToolProvisioning.open(repoRoot, { env: io.env }),
				});
			} catch {
				return CallerContext.unavailable("The static job supplied no verified caller data");
			}
		}
		return CallerContext.open(
			{
				env: createNodeExecutionEnv(repoRoot),
				repoRoot,
				environment: split ? {} : io.env,
				base: changeset.revision.base,
				...(source.kind === "revision" ? { policyCommit: source.commit } : {}),
				commit: changeset.revision.head,
				tool: "enola",
				settings: loaded.static.enola,
			},
			files,
			context,
			changeset.revision.files.map((file) => file.path),
			spans,
		);
	};
	if (options.staticOut !== undefined) {
		const out = resolve(io.cwd, options.staticOut);
		const registry = createReviewRegistry();
		// Only the release downloader needs these. Static processes start with their own allowlisted environment.
		registry.install(checksExtensionFor({ GITHUB_TOKEN: io.env.GITHUB_TOKEN, GH_TOKEN: io.env.GH_TOKEN }));
		const harness = await openHarness(createMemoryStorage(), {
			models: createModels(),
			registry,
			env: () => createNodeExecutionEnv(repoRoot),
		});
		try {
			const rootConversationId = (await harness.root(context)).id;
			const run = await runChecks(
				harness,
				{
					rootConversationId,
					changeset,
					config: checksConfig,
					source,
					tier,
					writer,
					...(options.cold ? { cold: true } : {}),
				},
				context,
			);
			// A crashed producer can leave a sibling behind. Never read or upload that directory on retry.
			const staging = await mkdtemp(`${out}.tmp-`);
			try {
				await exportStatic(staging, harness, rootConversationId, changeset.id, run, context);
				try {
					const callers = await callerContext(run);
					await callers?.writeTo(staging);
				} catch {
					io.stderr("melian: No verified caller data from the static job\n");
				}
				await rename(staging, out);
			} catch (error) {
				await rm(staging, { recursive: true, force: true });
				throw error;
			}
			return 0;
		} finally {
			await harness.close(context);
		}
	}
	// A record counts only from a writer the base trusts, so a store is opened only under that base's policy.
	const trustsWriters =
		options.records === undefined ? false : await ReviewSource.of(changeset, source).trustsWriters();
	if (options.records !== undefined && !trustsWriters)
		io.stderr(
			"melian: records not exported: the base's melian.yaml does not set trust.writers: true, so no reader would count them\n",
		);
	spans.step("secrets");
	const secrets = await loadSecrets(repoRoot, userFiles(io.env).secrets);
	for (const warning of secrets.warnings) io.stderr(`melian: ${warning}\n`);
	const refusal = decisionProviderRefusal(loaded);
	if (refusal !== undefined) throw new CliError(refusal);
	spans.step("models");
	const { models, plan, retry } = await reviewModels(io.env, policy, lenses, {
		model: options.model,
		checks: checksOfTier(loaded, tier),
		credentials: secrets.credentials,
	});
	for (const line of plan.summary().split("\n").filter(Boolean)) io.stderr(`melian: ${line}\n`);
	spans.step("triage.create");
	const selected = new Set(Lens.select(lenses, loaded, paths).map(({ lens }) => `${lens.name}\0${lens.scope}`));
	const credentialPlan = plan.toJSON();
	credentialPlan.lenses = credentialPlan.lenses.filter((lens) => selected.has(`${lens.name}\0${lens.scope ?? ""}`));
	// A command a secrets file names runs when a task first needs a model, so a repeat review that spends no tokens
	// runs none. Triage unlocks the providers just before that point, and failing there names the credential.
	const triage = await Triage.create({
		scripted: isScripted(io.env) && io.decide === undefined,
		config: loaded,
		plan: ReviewPlan.from(credentialPlan),
		models,
		...(io.decide === undefined ? {} : { decide: io.decide }),
	});
	const unlockModels = (providers: readonly string[]) => spans.time("unlock", () => triage.unlockModels(providers));
	spans.step("storage.open");
	const path = await storagePath(repoRoot, changeset.id, io.env, isScripted(io.env));
	// Without the publish extension, so a publication a crash interrupted waits for melian publish rather than posting
	// from a review.
	if (options.staticIn !== undefined && existsSync(path))
		throw new CliError("Use a fresh MELIAN_STATE_DIR for the separate static job’s review");
	const storage = await openStorage(path);
	const reviewHarness = await openReviewHarness(storage, models, {
		retry,
		...(staticInput ? { staticInput } : {}),
		checkout: repoRoot,
		environment: io.env,
		dependencySources: [new NpmSource(await stateDirectory(repoRoot, io.env), io.env)],
		...triage.harnessOptions(),
	});
	const { harness } = reviewHarness;
	let walkthrough: Promise<void> | undefined;
	const local = await LocalRecords.of(repoRoot, io.env);
	let own: DirectoryRecordStore | undefined;
	let named: DirectoryRecordStore | undefined;
	try {
		own = await local.open();
		await own.add([...owedRecords]);
		const stored = async () => plantedReports(harness, (await harness.root(context)).id, changeset, context);
		let records: DirectoryRecordStore | CopiedRecords = own;
		// A report whose own record the named store holds needs none made, so that is copied here first. A store that cannot
		// be read stops the review, and costs no report.
		try {
			if (trustsWriters) {
				named = await DirectoryRecordStore.open(
					resolve(io.cwd, options.records!.slice("dir:".length)),
					reviewPayloads,
				);
				records = new CopiedRecords(named, own);
				await records.list(changeset.id);
			}
		} finally {
			await local.complete(changeset, await stored());
		}
		// Every review that decides drops the kept commit, one without --owed-from included, so no later resume reads it.
		const owedRead = OwedRead.of(harness, Revision.key(changeset.revision));
		if (owedCommit !== undefined) await owedRead.record(owedCommit);
		spans.step("resume");
		// A task a crash left unfinished resumes at the first wait below, so its commands run before it.
		const resumed = await reviewHarness.resumedProviders(context);
		await unlockModels(resumed);
		// Caller context needs the graph that deterministic checks produce.
		const rootConversationId = (await harness.root(context)).id;
		spans.end();
		const checks = await runChecks(
			harness,
			{
				rootConversationId,
				changeset,
				config: checksConfig,
				source,
				tier,
				rerunFailed: options.rerun,
				writer,
				...(options.cold === true ? { cold: true } : {}),
			},
			context,
		);
		spans.step("callers");
		const callers = await callerContext(checks);
		// The walkthrough needs the change, not the verdict, so it runs beside the lenses once their run is recorded. It
		// names the request it asks before asking a model, and the verdict records that key.
		let asked: (key: string | undefined) => void = () => {};
		const walkthroughKey = new Promise<string | undefined>((resolve) => {
			asked = resolve;
		});
		const summarize = () => {
			if (target.kind !== "pullRequest" || options.walkthrough === false) {
				asked(undefined);
				return;
			}
			walkthrough ??= summarizeReview({
				harness,
				changeset,
				config: loaded,
				models,
				origin,
				plan,
				rerun: options.rerun,
				asked,
				// The walkthrough is published, so it never names a credential; the terminal does. It runs beside the review,
				// so its unlock is a span of its own rather than part of whichever review step is open.
				unlockModels: async (providers) => {
					try {
						await spans.concurrent("walkthrough", "unlock", () => triage.unlockModels(providers));
					} catch (error) {
						io.stderr(`melian: ${visibleText(error instanceof Error ? error.message : String(error))}\n`);
						throw error;
					}
				},
			});
			return walkthrough;
		};
		let verdict: Verdict;
		let decisionIndexWarning: string | undefined;
		let unshared: Review["unshared"] = [];
		const gaps: ProbeGap[] = [];
		try {
			({ verdict, decisionIndexWarning, unshared } = await reviewChangeset({
				harness: reviewHarness,
				changeset,
				config: loaded,
				lenses,
				standards,
				models,
				plan,
				...triage.reviewOptions(),
				unlockModels,
				spans,
				policy: source,
				tier,
				checkRun: checks,
				...(callers === undefined ? {} : { callers }),
				rerun: options.rerun,
				origin,
				writer,
				lensesStarted: summarize,
				walkthroughKey: () => walkthroughKey,
				...(options.requireProbes === true ? { requireProbes: true, probeGap: (gap) => gaps.push(gap) } : {}),
				records,
				...(owedAnswer === undefined ? {} : { owed: owedAnswer }),
			}));
		} catch (error) {
			if (!(error instanceof ReviewError) || error.verdict === undefined) throw error;
			io.stderr(`melian: ${visibleText(error.message)}\n`);
			verdict = error.verdict;
			decisionIndexWarning = error.decisionIndexWarning;
			unshared = error.unshared;
		}
		await owedRead.clear();
		if (options.probeGaps !== undefined) await writeFile(options.probeGaps, `${JSON.stringify(gaps)}\n`, "utf8");
		summarize();
		spans.end();
		await walkthrough;
		const indexWarning = DecisionIndexWarning.from(decisionIndexWarning, [...(verdict.ran ?? []), ...verdict.notRun]);
		spans.step("output");
		// Read once every record of the review is written, so a report of planted text it made, or one it missed, holds it.
		const waiting = await local.waiting(changeset, await stored());
		verdict = waiting.over(verdict);
		const outcome = new ReviewOutcome(verdict, argument);
		const timings = await reviewTimings(reviewHarness, storage, spans, Revision.key(changeset.revision), beganAt, io);
		io.stderr(timings.slowest());
		const texts = [
			...(indexWarning === undefined ? [] : [indexWarning.text]),
			...waiting.lines(argument),
			...(trustsWriters ? unshared : []).map(
				({ finding, code }) => `the dismissal of ${finding} is not shared with the records (${code})`,
			),
		];
		for (const text of texts) io.stderr(`melian: ${text}\n`);
		const warnings = texts.length === 0 ? {} : { warnings: texts };
		io.stdout(
			options.json
				? `${JSON.stringify({ ...JSON.parse(verdict.renderJson()), ...warnings, telemetry: timings.report() }, null, 2)}\n`
				: outcome.render(
						io.color,
						await terminalEmoji(io, repoRoot),
						lenses,
						{ config: loaded, paths },
						options.notes,
					),
		);
		return outcome.exitCode();
	} catch (error) {
		spans.end();
		await walkthrough;
		const timings = await reviewTimings(
			reviewHarness,
			storage,
			spans,
			Revision.key(changeset.revision),
			beganAt,
			io,
			true,
		);
		io.stderr(timings.slowest());
		if (options.json)
			io.stdout(
				`${JSON.stringify(
					{
						error: { message: error instanceof Error ? error.message : String(error) },
						telemetry: timings.report(),
					},
					null,
					2,
				)}\n`,
			);
		throw error;
	} finally {
		await named?.close();
		await own?.close();
		await reviewHarness.close(context);
	}
}

// The spans end where the record is stored, just before the verdict prints, so the record covers the whole review.
async function reviewTimings(
	reviewHarness: ReviewHarness,
	storage: Awaited<ReturnType<typeof openStorage>>,
	spans: PrepareSpans,
	revision: string,
	before: number,
	io: Io,
	preserveDecided = false,
): Promise<StageTelemetry> {
	try {
		if (preserveDecided) {
			const root = await reviewHarness.harness.root(context);
			const verdict = await readVerdict(reviewHarness.harness, root.id, revision, context);
			const previous = await TelemetryReader.open(storage).read(revision, before);
			if (verdict !== undefined && previous.prepare !== undefined) return previous;
		}
		const prepare = await spans.record(reviewHarness.harness, revision, context);
		const reader = TelemetryReader.open(storage);
		if (spans.roundId !== undefined) await reader.recordRun(reviewHarness.harness, revision, spans.roundId, prepare);
		return await reader.read(revision, before);
	} catch (error) {
		io.stderr(
			`melian: Stage timings unavailable: ${visibleText(error instanceof Error ? error.message : String(error))}\n`,
		);
		return new StageTelemetry(revision, []);
	}
}

const committedRange =
	"the head is a committed range, and nothing git records says whose code it is; pass --trust-head if you have read this code and want its tests run";

const writePermissions: readonly RepositoryPermission[] = ["write", "maintain", "admin"];

export async function writerTrust(provider: ReviewProvider, pullRequest: PullRequest): Promise<WriterTrust> {
	const head = pullRequest.head.repository;
	if (head === undefined)
		return { trusted: false, detail: "the provider names no repository for the pull request head" };
	if (
		head.owner.toLowerCase() !== pullRequest.repository.owner.toLowerCase() ||
		head.name.toLowerCase() !== pullRequest.repository.name.toLowerCase()
	)
		return { trusted: false, detail: "the head is from a fork" };
	if (pullRequest.head.writerError !== undefined) return { trusted: false, detail: pullRequest.head.writerError };
	const writer = pullRequest.head.pusher;
	if (writer === undefined)
		return { trusted: false, detail: "the provider names no pusher for the pull request's head" };
	const permission = await provider.permission(writer);
	if (writePermissions.some((each) => each === permission)) return { trusted: true, by: "writer" };
	return {
		trusted: false,
		detail: `${writer} has ${permission === undefined ? "no known" : permission} permission on the repository`,
	};
}

export function short(commit: string): string {
	return commit.slice(0, 12);
}

// An argument echoed in a command to run, quoted so it can be pasted into a shell: an unquoted `#` starts a comment.
// Control characters are written visibly first, so a path cannot rewrite the terminal the command is printed to.
export function shellQuote(text: string): string {
	const argument = visibleText(text);
	if (/^[\w@%+=:,./-]+$/.test(argument)) return argument;
	if (!/["$`\\!]/.test(argument)) return `"${argument}"`;
	return `'${argument.replace(/'/g, `'\\''`)}'`;
}

export async function publish(
	io: Io,
	argument: string,
	options: { readonly walkthrough?: boolean } = {},
): Promise<number> {
	const target = parseTarget(argument);
	if (target.kind !== "pullRequest") {
		throw new CliError(`publish takes a pull request, such as "#12"; Melian never posts a review of a range`);
	}
	if (isScripted(io.env)) throw new CliError(`publish refuses to run under ${scriptVariable}`);
	const reader = await gitHubFor(io.cwd, io.env);
	const pullRequest = await reader.pullRequest(target.number);
	const changeset = await pullRequestChangeset(io.cwd, target.number);
	const base = await currentBase(io.cwd, pullRequest);
	const { config } = await loadConfig(changeset.repoRoot, { kind: "revision", commit: pullRequest.base.sha }, ".");
	// `publish.emoji` is the base's to say, and the base is known only once the pull request is read.
	const posting = config.publish.emoji === "on" ? reader : await gitHubFor(io.cwd, io.env, { emoji: false });
	// Shared reviews count only where the base writes that they do, never for a fork's head, and `melian records relay` takes
	// none of a pull request into another branch than the default one. There this machine's own review is all there is, and
	// sets the status.
	const { repository, head: from } = pullRequest;
	const { ref, defaultBranch } = pullRequest.base;
	const ours =
		`${from.repository?.owner}/${from.repository?.name}`.toLowerCase() ===
		`${repository.owner}/${repository.name}`.toLowerCase();
	// A status stays with its commit, so one set here would still stand once the pull request moved back.
	const written = await writesWriterTrust(changeset.repoRoot, pullRequest.base.sha);
	const reviewed = () =>
		PullRequestStatus.shares(io, target.number, changeset, pullRequest.head.sha).catch((error) => {
			// A repository that shares no review needs no store that can be read.
			if (written) throw error;
			return false;
		});
	if (ours && ref !== defaultBranch && (await reviewed())) {
		const back = defaultBranch ?? "the default branch";
		throw new CliError(
			`this review is not published: the pull request merges into ${ref}, and this repository already shares a review of its head made for ${back}, whose status this one alone would replace; publish once it merges into ${back} again, or has a new head`,
		);
	}
	const shares = ours && ref === defaultBranch && written;
	// publishReview refuses a review of another head or base, and says to review again.
	const { revision } = changeset;
	const stale = revision.head !== pullRequest.head.sha || revision.base !== (base ?? pullRequest.base.sha);
	const local = await LocalRecords.of(changeset.repoRoot, io.env);
	const refuseWhileWaiting = async (planted: readonly PlantedReport[], done: string) => {
		const waiting = await local.waiting(changeset, planted);
		if (waiting.findings.length === 0 || stale) return waiting;
		// The shared reviews decide the status where there are any, and hold the same wait if the report is theirs.
		if (!shares) {
			const description = "Not reviewed: planted text waits for a person";
			const { base, head } = changeset.revision;
			// A publish cut off once GitHub had taken it finds the error standing.
			if ((await posting.getStatus(head, base))?.state !== "error")
				await posting.setStatus(head, { state: "error", description }, pullRequest.url, base);
		}
		throw new CliError(
			`${done}${shares ? "" : ", and melian/review says so"}: ${waiting.lines(argument).join("\n")}`,
		);
	};
	const at = { base: pullRequest.base.sha, head: pullRequest.head.sha };
	const shared = shares ? PullRequestStatus.of(io, target.number, "git:origin", { at }) : undefined;
	let own: Verdict | undefined;
	let decided: ReviewStatus | undefined;
	const provider =
		shared?.over(
			posting,
			() => own!.publishable().reviewStatus(),
			(status) => {
				decided = status;
			},
		) ?? posting;
	const path = await storagePath(changeset.repoRoot, changeset.id, io.env, false);
	const storage = await openStorage(path);
	// Only the publish task: a review a crash interrupted must not resume here and spend tokens on real models.
	const publishHarness = await openPublishHarness(storage, idleModels(io.env), provider);
	const { harness } = publishHarness;
	try {
		const root = (await harness.root(context)).id;
		const { head } = changeset.revision;
		own = await readVerdict(harness, root, Revision.key(changeset.revision), context);
		const planted = () => plantedReports(harness, root, changeset, context);
		const clear = await refuseWhileWaiting(await planted(), "nothing is published");
		for (const warning of clear.warnings()) io.stderr(`melian: ${warning}\n`);
		const interrupted = await interruptedVerdict(harness, root, head, Revision.key(changeset.revision), context);
		// Sharing a stale review is no way to publish it.
		const lacking = async (verdict: Verdict | undefined) =>
			verdict === undefined || stale ? [] : ((await shared?.unshared(verdict)) ?? []);
		const alone = await lacking(own);
		if (alone.length > 0) {
			const writer = await writerTrust(reader, pullRequest);
			throw new CliError(
				`this review is not published, since no review this repository shares holds ${alone.map(({ id }) => id).join(", ")} as it does here, so the status could turn green over ${alone.length === 1 ? "it" : "them"}; ${
					writer.trusted
						? `share this review first, then publish: melian review "${argument}" --no-walkthrough --records dir:<folder>, then melian records relay "${argument}" --from dir:<folder> --expect-base ${pullRequest.base.sha} --expect-head ${head}; if it is shared already, a later shared review answered what it found, and this one stays unpublished`
						: `it cannot be shared while ${writer.detail}: have someone with write permission push the head, then review it again`
				}`,
			);
		}
		const left = await lacking(interrupted);
		if (left.length > 0)
			throw new CliError(
				`this review is not published, since an earlier publication of this head was cut off and would now post ${left.map(({ id }) => id).join(", ")}, which no review this repository shares holds; share a review that finds the same, or publish once the pull request has a new head`,
			);
		// A head that moved has no merge base here, and publishReview refuses it for the head before it reads this.
		// Another review can report planted text while this one is posted, whether or not it then fails.
		const late = async () =>
			refuseWhileWaiting(await planted(), "a report of planted text landed while this review was published");
		const published = await publishReview({
			harness,
			provider,
			changeset,
			pullRequest,
			base: base ?? pullRequest.base.sha,
			trustedWriters: config.trust.writers,
			...(shared && { checked: { verdict: own } }),
			walkthrough: {
				...config.publish.walkthrough,
				enabled: options.walkthrough !== false && config.publish.walkthrough.enabled,
			},
			readRun: (roundId) => reviewRun(storage, roundId, io),
		}).catch(async (error: unknown) => {
			await late().catch((waits: Error) => io.stderr(`melian: ${visibleText(waits.message)}\n`));
			throw error;
		});
		await late();
		const parts = [
			`${published.posted} new ${published.posted === 1 ? "finding" : "findings"}`,
			...(published.stillOpen > 0 ? [`${published.stillOpen} still open`] : []),
			...(published.resolved > 0 ? [`${published.resolved} resolved`] : []),
			...(published.dismissed > 0 ? [`${published.dismissed} dismissed`] : []),
		];
		io.stdout(
			`Published review ${published.review} of ${short(pullRequest.head.sha)} to ${pullRequest.url}: ${parts.join(", ")}.\n`,
		);
		io.stdout(
			decided === undefined
				? `Status ${published.status.state}: ${published.status.description}\n`
				: `Status ${decided.state}: ${visibleText(decided.description)}, as every review this repository shares decides it together.\n`,
		);
		io.stdout(new PublicationAttestations(published.attestations).render());
		for (const { reason } of published.superseded) {
			io.stdout(`An interrupted publication for an earlier target was dropped without posting: ${reason}\n`);
		}
		for (const { fingerprint, refusals, error } of published.abandoned) {
			io.stdout(
				`An earlier review of this head, verdict ${fingerprint}, was abandoned after ${refusals} refusals: ${error}\n`,
			);
		}
		return 0;
	} catch (error) {
		if (error instanceof PublishError) io.stdout(new PublicationAttestations(error.attestations).render());
		throw error;
	} finally {
		await publishHarness.close(context);
	}
}

// The ledger is still worth posting without its run details, so an unreadable record leaves them out and says so.
async function reviewRun(
	storage: Awaited<ReturnType<typeof openStorage>>,
	roundId: string,
	io: Io,
): Promise<StoredRunDetails | undefined> {
	try {
		return await TelemetryReader.open(storage).runDetails(roundId);
	} catch (error) {
		io.stderr(
			`melian: Run details unavailable: ${visibleText(error instanceof Error ? error.message : String(error))}\n`,
		);
		return undefined;
	}
}

// A review stored in the clone's storage, named by `argument`: the refs `review` fetched for a pull request, or the
// range. Opening it reads only local refs, never the network.
export class StoredReview {
	readonly changeset: Changeset;
	readonly argument: string;

	private constructor(changeset: Changeset, argument: string) {
		this.changeset = changeset;
		this.argument = argument;
	}

	static of(changeset: Changeset, argument: string): StoredReview {
		return new StoredReview(changeset, argument);
	}

	static async open(io: Io, argument: string): Promise<StoredReview> {
		const target = parseTarget(argument);
		const changeset =
			target.kind === "pullRequest"
				? await pullRequestChangeset(io.cwd, target.number)
				: await Changeset.resolve(io.cwd, target.spec);
		return new StoredReview(changeset, argument);
	}

	// The error for a head Melian has no review of, saying how to make one.
	missing(): CliError {
		return new CliError(
			`Melian has no review of ${short(this.changeset.revision.head)}; run melian review ${shellQuote(this.argument)}`,
		);
	}
}

// A changeset and the source a review of it reads its policy from.
export class ReviewSource {
	readonly changeset: Changeset;
	readonly source: RepositorySource;

	private constructor(changeset: Changeset, source: RepositorySource) {
		this.changeset = changeset;
		this.source = source;
	}

	// The commit of the base whose branch must once have been at a basis's policy commit: a pull request's base branch, or
	// the base a range names. A three-dot range's merge base can sit on the head's own line instead. The changeset read it
	// once, so every round a command decides is held to one base, though the branch moves.
	historyBase(): Promise<string> {
		return this.changeset.namedBase();
	}

	// Whether the base's branch was ever at `commit`, by its first parents. A merge brings in a pull request's own commits,
	// one of which may weaken the policy a later one restores, and the branch was never at those. A grafts file would give a
	// commit parents other than the ones it names. In a clone too shallow to hold `commit`, no parent leads to it.
	async onBase(commit: string): Promise<boolean> {
		const args = ["rev-list", "--first-parent", "--end-of-options", await this.historyBase()];
		const { stdout } = await runGit(this.changeset.repoRoot, args, {
			env: { GIT_GRAFT_FILE: "/dev/null/none" },
		});
		return stdout.split("\n").includes(commit);
	}

	static of(changeset: Changeset, source: RepositorySource): ReviewSource {
		return new ReviewSource(changeset, source);
	}

	// The source a stored review read its policy from: a pull request's base, or what a range reads.
	static async ofStored(stored: StoredReview, env: Io["env"]): Promise<ReviewSource> {
		const target = parseTarget(stored.argument);
		if (target.kind !== "pullRequest") return ReviewSource.ofRange(stored.changeset, env);
		return ReviewSource.of(stored.changeset, { kind: "revision", commit: await stored.changeset.namedBase() });
	}

	// A range reads the working tree when its head is checked out, so the reviewer's own edits count, and otherwise the
	// commit the base it names is at, as a pull request does. Its merge base can be a commit the change itself made.
	static async ofRange(changeset: Changeset, env: Io["env"]): Promise<ReviewSource> {
		const checkedOut = await git(changeset.repoRoot, ["rev-parse", "--verify", "--quiet", "HEAD"]).catch(() => "");
		if (checkedOut === changeset.revision.head)
			return new ReviewSource(changeset, { kind: "worktree", preferences: userFiles(env).config });
		return new ReviewSource(changeset, { kind: "revision", commit: await changeset.namedBase() });
	}

	// Whether the base's policy writes out trust in a record store's writers. A working tree's melian.yaml is the
	// reviewer's, never the base's.
	async trustsWriters(): Promise<boolean> {
		const { source } = this;
		const commit = source.kind === "revision" ? source.commit : await this.historyBase();
		return writesWriterTrust(this.changeset.repoRoot, commit);
	}

	// The account of the tier the source names for a pull request, which decides the skips a round's records may allow.
	// The floor decides no skip, since neither default floor is skip, so a reader need not know the writer's.
	async tierAccount(): Promise<TierAccount> {
		const { changeset, source } = this;
		const { config } = await loadConfig(changeset.repoRoot, source, ".");
		const tier = config.stages["pull-request"] ?? "full";
		const lenses = await Lens.load(changeset.repoRoot, source, changeset.revision.paths());
		const selection = await ChangeLenses.read({ changeset, lenses, config, tier, policy: source, floor: "quick" });
		return TierAccount.of(config, tier, selection.tierLenses());
	}

	// The policy of each changed file and lens a coverage answer reads under the source, with the source's tier, and the
	// lenses that cover each of `unchanged`, the files outside the change its findings sit in.
	async filePolicies(
		floor: "careful" | "quick",
		unchanged: readonly string[],
	): Promise<{ readonly policies: FilePolicies; readonly tier: string }> {
		const { changeset, source } = this;
		// Coverage holds only under committed policy, so a working tree's has none to give.
		if (source.kind !== "revision") throw new CliError("coverage reads only a committed policy");
		const paths = changeset.revision.paths();
		const { config } = await loadConfig(changeset.repoRoot, source, ".");
		const tier = config.stages["pull-request"] ?? "full";
		const lenses = await ChangeLenses.read({
			changeset,
			lenses: await Lens.load(changeset.repoRoot, source, paths),
			config,
			tier,
			policy: source,
			floor,
		});
		const policies = await FilePolicies.read({
			changeset,
			policy: source,
			lenses,
			config,
			standards: await Standards.load(changeset.repoRoot, source, paths),
			floor,
			named: await policyLensNames({ repoRoot: changeset.repoRoot, policy: source, config, tier }),
			unchanged: await lensesByPath({
				repoRoot: changeset.repoRoot,
				policy: source,
				config,
				tier,
				paths: unchanged,
			}),
		});
		return { policies, tier };
	}

	// The lenses of `lenses` that owe nothing by the coverage answer `records` alone give under the source.
	async covered(records: readonly RecordEnvelope[], lenses: readonly string[]): Promise<string[]> {
		const set = RecordSet.of(records, { counts: everyRecordCounts, payloads: reviewPayloads });
		const present = await PresentChange.read(this.changeset, set);
		// Only the rows decide this, and no row reads the policy of a file outside the change.
		const { policies } = await this.filePolicies(triageFloor({ policy: this.source }), []);
		return CoverageReader.of(set, this.changeset.id).read(present, policies).covered(lenses);
	}

	// The dismissals in `records` that close a report of this revision by naming one like it. It reads no policy, so it
	// serves a range read from a working tree too.
	async naming(records: readonly RecordEnvelope[]): Promise<Closing> {
		const set = RecordSet.of(records, { counts: everyRecordCounts, payloads: reviewPayloads });
		return CoverageReader.of(set, this.changeset.id).naming(await PresentChange.read(this.changeset, set));
	}

	// The coverage answer `records` alone give under the source, with the reports a dismissal names looked up in `store`.
	async answer(records: readonly RecordEnvelope[], store: readonly RecordEnvelope[]): Promise<CoverageAnswer> {
		const [set, held] = [records, store].map((each) =>
			RecordSet.of(each, { counts: everyRecordCounts, payloads: reviewPayloads }),
		) as [RecordSet, RecordSet];
		const present = await PresentChange.read(this.changeset, set, { store: held });
		const reader = CoverageReader.of(set, this.changeset.id, held);
		const { policies } = await this.filePolicies(
			triageFloor({ policy: this.source }),
			reader.unchangedFiles(present),
		);
		return reader.read(present, policies);
	}
}

export async function findings(
	io: Io,
	argument: string,
	options: {
		readonly open: boolean;
		readonly all: boolean;
		readonly json: boolean;
		readonly notes?: boolean;
		readonly round?: string;
		readonly rounds?: boolean;
		readonly records?: string;
	},
): Promise<number> {
	if (options.round !== undefined) return roundFindings(io, options.round, options);
	if (options.records !== undefined) return recordedFindings(io, argument, options.records, options);
	const stored = await StoredReview.open(io, argument);
	const { changeset } = stored;
	const path = await storagePath(changeset.repoRoot, changeset.id, io.env, isScripted(io.env));
	const missing = stored.missing();
	if (!existsSync(path)) throw missing;
	if (options.rounds) {
		const storage = await openStorage(path);
		try {
			const rounds = await new RoundReader(storage).read(changeset.id);
			const dates = new Map<string, number>();
			for (const round of rounds.filter((round) => round.stored.mintedAt === undefined)) {
				try {
					dates.set(
						round.stored.head,
						Number(await git(changeset.repoRoot, ["show", "-s", "--format=%ct", round.stored.head, "--"])),
					);
				} catch {}
			}
			rounds.sort((left, right) => left.compare(right, dates));
			const listed = rounds.map((round) => {
				const date = dates.get(round.stored.head);
				const listed = {
					id: round.id,
					base: round.stored.base,
					head: round.stored.head,
					mintedAt: round.stored.mintedAt,
					date: round.stored.mintedAt ?? (date === undefined ? "unknown" : new Date(date * 1000).toISOString()),
					status: round.verdict()?.status ?? "undecided",
				};
				return options.json ? listed : `${listed.id}  ${round.revisionKey()}  ${listed.status}  ${listed.date}\n`;
			});
			io.stdout(options.json ? `${JSON.stringify(listed, null, 2)}\n` : listed.join(""));
			return 0;
		} finally {
			await storage.close(context);
		}
	}
	const reviewHarness = await openReviewHarness(await openStorage(path), idleModels(io.env));
	const { harness } = reviewHarness;
	try {
		const root = (await harness.root(context)).id;
		const revision = Revision.key(changeset.revision);
		const stands = await readVerdict(harness, root, revision, context);
		if (stands === undefined) throw missing;
		const waiting = await (await LocalRecords.of(changeset.repoRoot, io.env)).waiting(
			changeset,
			await plantedReports(harness, root, changeset, context),
		);
		const verdict = waiting.over(stands);
		for (const line of waiting.lines(argument)) io.stderr(`melian: ${line}\n`);
		// The plan the review ran under, as stored with its verdict, never one resolved now: routes or credentials may have
		// changed since, and a review a crash interrupted is summarised as it ran.
		const stored = (await readProvenance(harness, root, revision, context))?.plan;
		if (stored !== undefined && !options.json) {
			for (const line of ReviewPlan.from(stored).summary().split("\n").filter(Boolean))
				io.stderr(`melian: ${line}\n`);
		}
		const emoji = await terminalEmoji(io, changeset.repoRoot);
		const render = new Rendering({
			color: io.color,
			emoji,
			ids: true,
			all: options.all,
			decided: true,
			notes: options.notes,
			target: argument,
		});
		if (!options.open) {
			io.stdout(options.json ? verdict.renderJson() : verdict.render(render) + verdict.agentPrompt(argument));
			return 0;
		}
		const open = FindingsLog.of(verdict.attention());
		io.stdout(options.json ? open.renderJson() : open.render(render) + verdict.agentPrompt(argument));
		return 0;
	} finally {
		await reviewHarness.close(context);
	}
}

// A record store that holds no round of the revision asked about.
export class NoRoundError extends CliError {}

// The rounds a store holds of one revision, each decided from the store's records alone.
export type DecidedRounds = {
	readonly repoRoot: string;
	// The GitHub repository a `git:` store is, or `null` where nothing names one.
	readonly repository: string | null;
	// The records of the target's changeset, every round's, as they were read.
	readonly records: readonly RecordEnvelope[];
	// In record ID order, at least one.
	readonly rounds: readonly { readonly round: string; readonly read: RecordedRead }[];
};

// Decides every round `store` holds of the target's revision again, from the records it holds now, dismissals
// included. It needs no review on this machine and asks no model, so a dismissal that lands changes the answer at once.
// With `pooled` each round is decided on what every round recorded, not its own records alone. A caller that fetched the
// target hands on what it read as `fetched`, since another command in this clone can move the refs before a second read.
export async function decideRecords(
	io: Io,
	argument: string,
	store: string,
	{ pooled = false, fetched }: { readonly pooled?: boolean; readonly fetched?: Changeset } = {},
): Promise<DecidedRounds> {
	const review = fetched === undefined ? await StoredReview.open(io, argument) : StoredReview.of(fetched, argument);
	const { changeset } = review;
	const { repoRoot } = changeset;
	const reviewed = await ReviewSource.ofStored(review, io.env);
	const { source } = reviewed;
	const { config } = await loadConfig(repoRoot, source, ".");
	if (!(await reviewed.trustsWriters()))
		throw new CliError("the base's melian.yaml does not set trust.writers: true, so no record in the store counts");
	// These records decide a verdict, so no server that anyone could have answered for gives them.
	const given = await RecordSource.authenticated(store, "--records", repoRoot, io.cwd);
	// Asking whose records a `git:` store holds needs the provider for a pull request, and a directory store's are the
	// caller's own.
	const { store: from, read } =
		given.kind === "git" ? await RecordSource.ofTarget(store, argument, io, repoRoot) : { store: given };
	const { commit, records } = await from.read(changeset, io.env);
	if (from.kind === "git" && commit === null)
		throw new NoRoundError(`${store.slice("git:".length)} has no melian/state, so it holds no round`);
	const archived = records.length === 0 ? await from.archived(argument, changeset, io.env) : undefined;
	if (archived !== undefined) throw new NoRoundError(archived);
	const state = commit === null ? undefined : await storedState(from, reviewed, commit, io.env);
	const revision = Revision.key(changeset.revision);
	const rounds = records
		.map((each) => SharedRecord.parseEnvelope(each))
		.filter((record) => record.kind === "round" && record.revision === revision)
		.sort((left, right) => (left.id < right.id ? -1 : 1));
	if (rounds.length === 0)
		throw new NoRoundError(`the record store holds no round of ${short(changeset.revision.head)}`);
	const tier = await reviewed.tierAccount();
	// Every round here is of one revision and reads one store, so one read of the clone serves them all.
	let closing: Promise<Closing> | undefined;
	const naming = (given: readonly RecordEnvelope[]) => {
		closing ??= reviewed.naming(given);
		return closing;
	};
	// A round decided on every record there is answers for planted text itself.
	const waiting = pooled ? undefined : await PlantedWait.in(changeset, records);
	for (const line of waiting?.lines(argument, store) ?? []) io.stderr(`melian: ${line}\n`);
	const decided: { round: string; read: RecordedRead }[] = [];
	for (const { id } of rounds) {
		const round = RecordedRound.of(records, id, () => true);
		const read = await round.read({
			revision: changeset.revision,
			config,
			repoRoot,
			policy: source,
			tier,
			naming,
			pooled,
			...(state === undefined ? {} : { state }),
		});
		if (read.legacyDismissals > 0)
			io.stderr(
				`melian: round ${id} was read without ${read.legacyDismissals} dismissal${read.legacyDismissals === 1 ? "" : "s"} in the older form, which ${read.legacyDismissals === 1 ? "closes" : "close"} nothing and must be made again\n`,
			);
		for (const { record, finding, reasons } of read.unanswered)
			io.stderr(
				`melian: round ${id} was read without the dismissal ${record} of ${finding}, which applies to nothing: ${reasons.join("; ")}\n`,
			);
		decided.push({
			round: id,
			read: waiting === undefined ? read : { ...read, verdict: waiting.over(read.verdict) },
		});
	}
	return { repoRoot, repository: read?.repository ?? null, records, rounds: decided };
}

// Decides each round a record store holds at the target's revision from its records alone, under the policy source the
// review read. Every round is shown, by ID, since no round names another it replaces until issue #395 decides who may.
async function recordedFindings(
	io: Io,
	argument: string,
	store: string,
	options: { readonly all: boolean; readonly json: boolean; readonly notes?: boolean },
): Promise<number> {
	const { repoRoot, repository, rounds } = await decideRecords(io, argument, store);
	const emoji = await terminalEmoji(io, repoRoot);
	const render = new Rendering({
		color: io.color,
		emoji,
		ids: true,
		all: options.all,
		decided: true,
		notes: options.notes,
		target: argument,
	});
	io.stdout(
		options.json
			? `${JSON.stringify(
					rounds.map(({ round, read: { verdict, at, basis, dismissals } }) => ({
						round,
						...(at === null && basis === null
							? {}
							: { read: { ...(at === null ? {} : { repository }), at, basis, dismissals } }),
						verdict: JSON.parse(verdict.renderJson()) as unknown,
					})),
					null,
					2,
				)}\n`
			: rounds
					.map(({ round, read }) => `Round ${round}\n${readLine(read, repository)}${read.verdict.render(render)}`)
					.join("\n"),
	);
	return 0;
}

// What a round read from `from` at `tip` reads at its basis: the changeset's records at a commit of the history `tip`
// has, whether the base was ever at a policy commit, and the tier and coverage answer the policy at a commit gives.
async function storedState(
	from: RecordSource,
	reviewed: ReviewSource,
	tip: string,
	env: Io["env"],
): Promise<StoredState> {
	const { changeset } = reviewed;
	const under = (commit: string) => ReviewSource.of(changeset, { kind: "revision", commit });
	return {
		tip,
		base: await reviewed.historyBase(),
		onBase: (commit) => reviewed.onBase(commit),
		at: (commit) => from.readWithin(changeset, env, commit, tip),
		tier: (policy) => under(policy).tierAccount(),
		answer: (policy, records, store) => under(policy).answer(records, store),
	};
}

// What a round's reading rested on beyond its own records, as one line; none for a round read from a directory store
// with no basis, which rests on nothing else.
function readLine({ at, basis, dismissals }: RecordedRead, repository: string | null): string {
	if (at === null && basis === null) return "";
	const parts = [
		...(at === null ? [] : [`read ${repository === null ? "" : `${repository} `}at melian/state ${at}`]),
		...(basis === null ? [] : [`basis ${basis}`]),
		`dismissals applied: ${dismissals.length === 0 ? "none" : dismissals.join(", ")}`,
	];
	return `${parts.join("; ")}\n`;
}

async function roundFindings(
	io: Io,
	id: string,
	options: { readonly open: boolean; readonly all: boolean; readonly json: boolean; readonly notes?: boolean },
): Promise<number> {
	const changesetId = roundChangeset(id);
	if (changesetId === undefined) throw new CliError(`invalid round ID ${id}`);
	const repoRoot = await git(io.cwd, ["rev-parse", "--show-toplevel"]);
	const path = await storagePath(repoRoot, changesetId, io.env, isScripted(io.env));
	if (!existsSync(path)) throw new CliError(`Melian has no round ${id}`);
	const storage = await openStorage(path);
	try {
		const round = (await new RoundReader(storage).read(changesetId)).find((round) => round.id === id);
		if (round === undefined) throw new CliError(`Melian has no round ${id}`);
		const verdict = round.verdict();
		if (verdict === undefined) throw new CliError(`Melian has no decided round ${id}`);
		const plan = round.stored.provenance?.plan;
		if (plan !== undefined && !options.json) {
			for (const line of ReviewPlan.from(plan).summary().split("\n").filter(Boolean)) io.stderr(`melian: ${line}\n`);
		}
		const emoji = await terminalEmoji(io, repoRoot);
		const render = new Rendering({
			color: io.color,
			emoji,
			ids: true,
			all: options.all,
			decided: true,
			historical: true,
			notes: options.notes,
		});
		if (options.open) {
			const open = FindingsLog.of(verdict.attention());
			io.stdout(options.json ? open.renderJson() : open.render(render));
		} else io.stdout(options.json ? verdict.renderJson() : verdict.render(render));
		return 0;
	} finally {
		await storage.close(context);
	}
}

// The git author, as `Name <email>`, in git's own order: GIT_AUTHOR_NAME and GIT_AUTHOR_EMAIL, then user.name and
// user.email.
export async function gitAuthor(repoRoot: string, act = "dismissed a finding"): Promise<string> {
	const ident = await git(repoRoot, ["var", "GIT_AUTHOR_IDENT"]).catch((error: Error) => {
		// git explains a missing identity over several lines; its first says what is wrong.
		const why = error.message.split("\n")[0]!.trim();
		throw new CliError(
			`Melian records who ${act} as the git author, and git has none: ${why}; set user.name and user.email`,
		);
	});
	return ident.replace(/ \d+ [+-]\d{4}$/, "");
}

const verdictWords: Readonly<Record<Verdict["status"], string>> = {
	passed: "passed",
	findings: "findings",
	"not-reviewed": "not reviewed",
};

type DismissOptions = {
	readonly kind: DismissalKind;
	readonly mitigatedBy?: readonly string[];
	readonly only: boolean;
	readonly records?: string;
	// The commit the person read, for the one kind that vouches for it.
	readonly head?: string;
};

// Dismisses a finding. With `--records` it answers every report the store holds of it, and needs no review here. It then
// decides the verdict this machine stored again, when it holds one of the finding, and otherwise reads only local refs.
export async function dismiss(
	io: Io,
	argument: string,
	id: string,
	reason: string,
	options: DismissOptions,
): Promise<number> {
	const target = parseTarget(argument);
	// A store answers for the head the pull request has now, which this clone may never have fetched.
	if (options.records !== undefined && target.kind === "pullRequest")
		await fetchedPullRequest(io.cwd, await gitHubFor(io.cwd, io.env), target.number);
	const stored = await StoredReview.open(io, argument);
	const { changeset } = stored;
	const { head } = changeset.revision;
	const removed = `melian dismiss ${shellQuote(argument)} ${id} --kind removed --head ${head} --reason ${shellQuote(reason)}${options.records === undefined ? "" : ` --records ${shellQuote(options.records)}`}`;
	if (options.head !== undefined && options.head !== head)
		throw new CliError(
			`the head is now ${head}, not ${options.head}, the commit you read. Read it. If the text is gone there too, say so with this command, by which you vouch for that commit: ${removed}`,
		);
	const path = await storagePath(changeset.repoRoot, changeset.id, io.env, isScripted(io.env));
	const reviewed = existsSync(path);
	const planted = reviewed ? await plantedHere(io, stored, path) : [];
	const local = await LocalRecords.of(changeset.repoRoot, io.env);
	const complete = () =>
		local.complete(changeset, planted).catch((error: unknown) => {
			throw storeFailed(undefined, error);
		});
	const dismissal = {
		reason,
		at: new Date().toISOString(),
		kind: options.kind,
		...(options.mitigatedBy === undefined ? {} : { mitigatedBy: [...options.mitigatedBy] }),
	};
	// With no store named, the records this machine keeps answer, where they report the finding.
	let shared: SharedDismissal | undefined;
	if (options.records === undefined) {
		await complete();
		shared = await SharedDismissal.here(io, stored, id, dismissal, options.only);
	} else {
		// This copies the named store's records here, so a report it holds gets no second one, which would want its own answer.
		shared = await SharedDismissal.of(io, stored, options.records, id, dismissal, options.only)
			.catch((error: unknown) => {
				throw error instanceof LocalStoreFailure ? storeFailed(undefined, error) : error;
			})
			.finally(complete);
	}
	// Of this machine's own records a later review reads only what was said of planted text.
	const read = options.records !== undefined || shared?.told.finding.injectionAttempt() === true;
	if (!reviewed && !read) throw stored.missing();
	if (options.kind === "removed" && shared === undefined)
		throw new CliError(`the records on this machine report no planted text as finding ${id}`);
	const by = shared?.by ?? (await gitAuthor(changeset.repoRoot));
	const recorded = !reviewed
		? undefined
		: await dismissHere(io, stored, path, id, { ...dismissal, by }, options, shared).catch((error: unknown) => {
				// The store alone answers for a finding this machine never reviewed, or not since it reviewed a later head.
				if (read && error instanceof DismissError && notHere.has(error.code)) return undefined;
				if (!(error instanceof DismissError)) throw error;
				if (error.code === "notReviewed") throw stored.missing();
				if (error.code === "storeFailed") throw storeFailed(options.records, error.cause);
				if (error.code === "unknownFinding") {
					throw new CliError(
						`the review of ${short(changeset.revision.head)} has no finding ${id}; melian findings ${shellQuote(argument)} --all lists them`,
					);
				}
				throw error;
			});
	if (recorded === undefined)
		await shared!.write().catch((error: unknown) => {
			throw storeFailed(options.records, error);
		});
	// The store's own merge decides what is dismissed with a finding, whatever this machine's verdict merged.
	const { finding, also, live } = shared?.told ?? recorded!;
	const { ruleId } = finding;
	const { path: file, id: shown } = finding.properties;
	const line = finding.locations[0]!.physicalLocation.region.startLine;
	const what = `${visibleText(ruleId)} in ${visibleText(file)} line ${line} (${shown})`;
	const replaced = recorded?.replaced;
	const taken = shared?.told.replaced ?? [];
	const updated = replaced !== undefined || taken.length > 0;
	io.stdout(`${updated ? "Updated the dismissal of" : "Dismissed"} ${what} as ${visibleText(by)}.\n`);
	if (replaced !== undefined && taken.length === 0)
		io.stdout(`It was dismissed by ${visibleText(replaced.by)}: ${visibleText(replaced.reason)}\n`);
	for (const { finding: of, by: whose, kind, reason: why } of taken)
		io.stdout(`It replaces what ${visibleText(whose)} said of ${of}, ${kind}: ${visibleText(why)}\n`);
	const listed = (reports: readonly AlsoReportedAs[]) =>
		reports
			.map((other) => `  ${visibleText(other.ruleId)} from ${visibleText(other.check)} (${other.id})\n`)
			.join("");
	if (also.length > 0) {
		io.stdout(`Also dismissed, as reports adjudication merged into it:\n${listed(also)}`);
		io.stdout(`To dismiss one report alone, run melian dismiss with --only.\n`);
	}
	if (live.length > 0) io.stdout(`Still live, merged with it before:\n${listed(live)}`);
	if (options.records !== undefined && shared!.repeated)
		io.stdout("The record store already holds this dismissal in the same words, so nothing was added to it.\n");
	const removal = await shared?.removal(options.kind, removed);
	if (removal !== undefined) io.stdout(removal);
	// The dismissal is shared by now, so a status that cannot be set takes nothing from it.
	if (target.kind === "pullRequest" && options.records?.startsWith("git:")) {
		const status = PullRequestStatus.of(io, target.number, options.records);
		await status.post({ decided: true }).then(
			({ state, description }) => io.stdout(`melian/review is now ${state}: ${visibleText(description)}.\n`),
			(error: unknown) =>
				io.stderr(
					`melian: the dismissal is shared, and melian/review could not be settled: ${visibleText(error instanceof Error ? error.message : String(error))}; melian status review ${shellQuote(argument)} --post, with the same --records and a login that may set one, decides it again\n`,
				),
		);
	}
	const waiting = await local.waiting(changeset, planted).catch((error: unknown) => {
		throw new CliError(
			`the dismissal is recorded, and what still waits on this machine could not be read: ${visibleText(error instanceof Error ? error.message : String(error))}`,
		);
	});
	for (const warning of waiting.warnings()) io.stderr(`melian: ${warning}\n`);
	if (recorded === undefined) {
		io.stdout(
			`This machine holds no verdict of ${short(changeset.revision.head)} with the finding that it can decide again, so it decided none. The next review that reads ${options.records === undefined ? "this machine's records" : "the store"} counts the dismissal.\n`,
		);
		return 0;
	}
	const { decided } = recorded;
	if (!decided) {
		// The store the review read is the one that decides it, which this machine's review does not name.
		io.stdout(
			`The verdict is not decided again: this review took it from the shared records. ${
				options.records === undefined
					? "Run this command again with --records and the store that review read, which shares the dismissal."
					: `Run melian review ${shellQuote(argument)} --owed-from ${shellQuote(options.records)} to decide it; it asks no model for what those records already cover.`
			}\n`,
		);
		return 0;
	}
	const { verdict: stands } = recorded;
	const verdict = waiting.over(stands);
	io.stdout(`Verdict now: ${verdictWords[verdict.status]}${verdict.blocking ? ", blocking" : ""}.\n`);
	if (options.records === undefined)
		io.stdout(
			"The dismissal is not shared, so it counts on this machine alone. Dismiss it again with --records to share it.\n",
		);
	if (target.kind === "pullRequest")
		io.stdout(`Run melian publish ${shellQuote(argument)} to post the new verdict to the pull request.\n`);
	return 0;
}

// A write a store reports failed may have landed, as its port allows; the same command again writes the same record.
function storeFailed(store: string | undefined, cause: unknown): CliError {
	const why = cause instanceof Error ? cause.message : String(cause);
	return new CliError(
		`the dismissal is not recorded, because ${store === undefined || cause instanceof LocalStoreFailure ? "this machine's record store" : `the record store ${visibleText(store)}`} failed: ${visibleText(why)}; the store may hold its record, so run the command again`,
	);
}

// Why this machine's own storage has nothing to say of a finding the store reports.
const notHere: ReadonlySet<DismissError["code"]> = new Set(["notReviewed", "unknownFinding", "notNewest"]);

// Records the dismissal in the changeset's storage, shared by every worktree of the clone, and decides the verdict again.
// The records the reports of planted text stored here give, read with no task of a review or a publication resumed.
async function plantedHere(io: Io, { changeset }: StoredReview, path: string): Promise<PlantedReport[]> {
	const opened = await DismissHarness.open(await openStorage(path), idleModels(io.env));
	try {
		return await plantedReports(opened.harness, (await opened.harness.root(context)).id, changeset, context);
	} finally {
		await opened.close(context);
	}
}

async function dismissHere(
	io: Io,
	{ changeset }: StoredReview,
	path: string,
	id: string,
	dismissal: Dismissal,
	{ only }: DismissOptions,
	shared: SharedDismissal | undefined,
): Promise<RecordedDismissal> {
	// Only the adjudication task: a review or publication a crash interrupted must not resume here.
	const harness = await DismissHarness.open(await openStorage(path), idleModels(io.env));
	try {
		return await recordDismissal({
			harness: harness.harness,
			revision: changeset.revision,
			id,
			dismissal,
			only,
			repoRoot: changeset.repoRoot,
			...(shared === undefined ? {} : { records: shared.here }),
		});
	} finally {
		await harness.close(context);
	}
}

export async function telemetry(io: Io, argument: string, options: { readonly json: boolean }): Promise<number> {
	const stored = await StoredReview.open(io, argument);
	const path = await storagePath(stored.changeset.repoRoot, stored.changeset.id, io.env, isScripted(io.env));
	if (!existsSync(path)) throw new CliError("No stage telemetry is stored for this revision.");
	const storage = await openStorage(path);
	try {
		const timings = await TelemetryReader.open(storage).read(Revision.key(stored.changeset.revision));
		if (timings.stages.length === 0 && timings.prepare === undefined)
			throw new CliError("No stage telemetry is stored for this revision.");
		io.stdout(options.json ? `${JSON.stringify(timings.report(), null, 2)}\n` : timings.render());
		return 0;
	} finally {
		await storage.close(context);
	}
}
