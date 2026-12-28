import { constants } from "node:fs";
import { open } from "node:fs/promises";
import {
	type AccountPayloadV4,
	type Changeset,
	canonicalJson,
	everyRecordCounts,
	Lens,
	loadConfig,
	type RecordEnvelope,
	RecordSet,
	type RepositorySource,
	reviewPayloads,
	Standards,
} from "@melian-agent/core";
import {
	ChangeLenses,
	type CoverageAnswer,
	type CoveragePlan,
	CoverageReader,
	FilePolicies,
	lensesByPath,
	type OwedRow,
	PlanBytes,
	PlanError,
	PresentChange,
	policyLensNames,
	type ReviewOptions,
	triageFloor,
} from "@melian-agent/pipeline";
import { OffBranchRead, type RecordSource, StaleRead, type StoreRead } from "./record-source.ts";
import { CliError, git } from "./repository.ts";

// The most bytes a plan file is read to; a plan names records and rows, far below this.
export const planByteLimit = 16 * 1024 * 1024;
/**
 * What a store's records say each lens of a review still owes a read, under committed policy: the coverage answer, and
 * the records and policy it was read from, which a plan names. With no store nothing is recorded, so every file is owed.
 */
export class OwedAnswer {
	readonly changeset: Changeset;
	readonly answer: CoverageAnswer;
	readonly read: StoreRead;
	readonly records: RecordSet;
	readonly present: PresentChange;
	/** The committed policy the answer was read under: the review's revision, or the base for a working tree. */
	readonly policy: { readonly kind: "revision"; readonly commit: string };
	readonly tier: string;
	readonly floor: ReturnType<typeof triageFloor>;
	/** The store as a plan names it, `null` for none. */
	readonly store: string | null;
	/** The policy's commit as git names it in full. */
	readonly policyCommit: string;
	// The review's own lens selection, from the same policy, tier and floor.
	readonly lenses: ChangeLenses;
	// The answer of the store's records once it also holds `added`, under the policy this one was read under.
	readonly #answers: (added: readonly RecordEnvelope[]) => Promise<CoverageAnswer>;

	private constructor(fields: {
		changeset: Changeset;
		answer: CoverageAnswer;
		read: StoreRead;
		records: RecordSet;
		present: PresentChange;
		policy: { readonly kind: "revision"; readonly commit: string };
		tier: string;
		floor: ReturnType<typeof triageFloor>;
		store: string | null;
		policyCommit: string;
		lenses: ChangeLenses;
		answers: (added: readonly RecordEnvelope[]) => Promise<CoverageAnswer>;
	}) {
		this.changeset = fields.changeset;
		this.answer = fields.answer;
		this.read = fields.read;
		this.records = fields.records;
		this.present = fields.present;
		this.policy = fields.policy;
		this.tier = fields.tier;
		this.floor = fields.floor;
		this.store = fields.store;
		this.policyCommit = fields.policyCommit;
		this.lenses = fields.lenses;
		this.#answers = fields.answers;
	}

	/**
	 * The answer for `changeset`, whose review reads policy from `source`, from the records `store` holds, read at `at`
	 * when given. Coverage holds only under committed policy, so a working tree reads its base's.
	 */
	static async read(options: {
		readonly changeset: Changeset;
		readonly source: RepositorySource;
		readonly store?: RecordSource;
		readonly env: NodeJS.ProcessEnv;
		readonly at?: string;
	}): Promise<OwedAnswer> {
		const { changeset, source, store, env, at } = options;
		const { policy, config, tier, floor, commit: policyCommit } = await OwedAnswer.#policyOf(changeset, source);
		const paths = changeset.revision.paths();
		const lenses = await ChangeLenses.read({
			changeset,
			lenses: await Lens.load(changeset.repoRoot, policy, paths),
			config,
			tier,
			policy,
			floor,
		});
		const read: StoreRead =
			store === undefined ? { commit: null, records: [] } : await store.read(changeset, env, at);
		const standards = await Standards.load(changeset.repoRoot, policy, paths);
		const answering = async (envelopes: readonly RecordEnvelope[]) => {
			const records = RecordSet.of(envelopes, { counts: everyRecordCounts, payloads: reviewPayloads });
			const present = await PresentChange.read(changeset, records);
			const reader = CoverageReader.of(records, changeset.id);
			const policies = await FilePolicies.read({
				changeset,
				policy,
				lenses,
				config,
				standards,
				floor,
				named: await policyLensNames({ repoRoot: changeset.repoRoot, policy, config, tier }),
				unchanged: await lensesByPath({
					repoRoot: changeset.repoRoot,
					policy,
					config,
					tier,
					paths: reader.unchangedFiles(present),
				}),
			});
			return { records, present, answer: reader.read(present, policies) };
		};
		const { records, present, answer } = await answering(read.records);
		return new OwedAnswer({
			changeset,
			answer,
			read,
			records,
			present,
			policy,
			tier,
			floor,
			store: store?.name ?? null,
			policyCommit,
			lenses,
			answers: async (added) => (await answering([...read.records, ...added])).answer,
		});
	}

	// The committed policy an answer for `changeset` reads, its commit in full, and the tier and floor it gives.
	static async #policyOf(changeset: Changeset, source: RepositorySource) {
		const policy =
			source.kind === "revision"
				? ({ kind: "revision", commit: source.commit } as const)
				: ({ kind: "revision", commit: await changeset.namedBase() } as const);
		const { config } = await loadConfig(changeset.repoRoot, policy, ".");
		// The floor the review of this target takes. A pull request's policy is a revision, and no decider the CLI builds is
		// calibrated, so where its policy comes from decides it.
		const floor = triageFloor({ policy: source });
		const tier = config.stages["pull-request"] ?? "full";
		const commit = await git(changeset.repoRoot, ["rev-parse", "--verify", `${policy.commit}^{commit}`]);
		return { policy, config, tier, floor, commit };
	}

	// A plan comes from a job without logins, so it may be a FIFO that never ends or a link to a device: it is opened
	// without waiting on a writer, and read only as a regular file, and only up to the cap, from that one handle.
	static async #planBytes(path: string): Promise<Buffer> {
		const handle = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0)).catch(
			(error: NodeJS.ErrnoException) => {
				throw new CliError(`the plan at ${path} cannot be read: ${error.code}`);
			},
		);
		try {
			if (!(await handle.stat()).isFile()) throw new CliError(`the plan at ${path} is not a regular file`);
			const buffer = Buffer.alloc(planByteLimit + 1);
			let length = 0;
			for (;;) {
				const { bytesRead } = await handle.read(buffer, length, buffer.length - length, null);
				if (bytesRead === 0) break;
				length += bytesRead;
				if (length === buffer.length)
					throw new CliError(`the plan at ${path} is larger than ${planByteLimit} bytes`);
			}
			return buffer.subarray(0, length);
		} finally {
			await handle.close();
		}
	}

	/**
	 * Checks the first four steps of a plan against this review: its bytes hash to `plan.sha256`, they are a canonical,
	 * strictly valid plan, and it names this review's changeset, revision, merge bases `bases` and policy. It reads no
	 * store. Returns the parsed plan.
	 */
	static async checkPlan(
		options: {
			readonly changeset: Changeset;
			readonly source: RepositorySource;
			readonly plan: { readonly path: string; readonly sha256: string };
		},
		bases: readonly string[],
	): Promise<PlanBytes> {
		const { changeset, source } = options;
		const { path, sha256 } = options.plan;
		// The bytes are read once: the hash and the parse both read these, never the file again.
		const bytes = await OwedAnswer.#planBytes(path);
		const hash = PlanBytes.hash(bytes);
		if (hash !== sha256) throw new CliError(`the plan at ${path} hashes to ${hash}, not to --expect-plan ${sha256}`);
		let file: PlanBytes;
		try {
			file = PlanBytes.parse(bytes);
		} catch (error) {
			if (error instanceof PlanError) throw new CliError(`the plan at ${path} is refused: ${error.message}`);
			throw error;
		}
		const { plan } = file;
		const { tier, floor, commit } = await OwedAnswer.#policyOf(changeset, source);
		const differs = (field: string, planned: unknown, now: unknown) => {
			if (canonicalJson(planned) !== canonicalJson(now))
				throw new CliError(
					`the plan names another ${field} than this review: ${canonicalJson(planned)}, not ${canonicalJson(now)}`,
				);
		};
		differs("changeset", plan.changeset, changeset.id);
		differs("base", plan.base, changeset.revision.base);
		differs("head", plan.head, changeset.revision.head);
		differs("set of merge bases", plan.mergeBases, [...bases].sort());
		differs("policy commit", plan.policy.commit, commit);
		differs("tier", plan.policy.tier, tier);
		differs("floor", plan.policy.floor, floor);
		return file;
	}

	/**
	 * The answer a review with `--owed-from` acts on, by [the rebuild decision](../../../docs/decisions/2026-12-19-a-round-acts-on-the-answer-it-rebuilt.md).
	 * It refuses a head with no history shared with its base. With a plan it then checks, in order: the plan's bytes hash
	 * to `plan.sha256`; they are a canonical, strictly valid plan; it names this review's changeset, revision, merge bases
	 * and policy; the store is the plan's and holds exactly the records it read, a `git:` store read at the plan's commit;
	 * and the answer computed now writes the same bytes. The plan is a cache: the answer computed now is what is returned.
	 * With no plan, a `git:` store is read at `resumeAt`, the commit an earlier attempt read, when given.
	 */
	static async forReview(options: {
		readonly changeset: Changeset;
		readonly source: RepositorySource;
		readonly store: RecordSource;
		readonly env: NodeJS.ProcessEnv;
		readonly plan?: { readonly path: string; readonly sha256: string };
		readonly resumeAt?: string;
	}): Promise<OwedAnswer> {
		const { changeset, source, store, env, resumeAt } = options;
		const bases = await changeset.mergeBases();
		if (bases.length === 0)
			throw new CliError(
				"the head shares no history with its base, so no record covers or owes it; fetch the history or fix the base",
			);
		if (options.plan === undefined) {
			// Only a git: store's review keeps a commit, and a dir: store reads no commit.
			try {
				return await OwedAnswer.read({
					changeset,
					source,
					store,
					env,
					...(resumeAt === undefined ? {} : { at: resumeAt }),
				});
			} catch (error) {
				// Records that landed since the earlier attempt, or a branch that lost its commit, change its answer, so the
				// resume reads the tip instead.
				if (!(error instanceof StaleRead || error instanceof OffBranchRead)) throw error;
				return OwedAnswer.read({ changeset, source, store, env });
			}
		}
		const file = await OwedAnswer.checkPlan({ changeset, source, plan: options.plan }, bases);
		const { plan } = file;
		if (plan.records.store !== store.name)
			throw new CliError(
				`the plan names the store ${plan.records.store ?? "none"}, not ${store.name ?? "this one"}`,
			);
		let owed: OwedAnswer;
		try {
			owed = await OwedAnswer.read({
				changeset,
				source,
				store,
				env,
				...(store.kind === "git" && plan.records.commit !== null ? { at: plan.records.commit } : {}),
			});
		} catch (error) {
			if (error instanceof StaleRead)
				throw new CliError(`the plan is stale: ${error.message}, the plan's commit; compute the plan again`);
			throw error;
		}
		const held = new Set(owed.records.records().map(({ id }) => id));
		const missing = plan.records.read.filter((id) => !held.has(id));
		if (missing.length > 0)
			throw new CliError(`the store lacks ${missing.length} of the records the plan read, such as ${missing[0]}`);
		if (held.size !== plan.records.read.length)
			throw new CliError(
				`the store holds ${held.size - plan.records.read.length} records the plan did not read, so it is not the store the plan was computed from`,
			);
		if (!file.matches(owed.plan()))
			throw new CliError("the plan does not rebuild from the store: the answer computed now writes other bytes");
		return owed;
	}

	/** The SHA-256 of the plan this answer writes, which names the answer in a review's working-state key. */
	hash(): string {
		return PlanBytes.hash(canonicalJson(this.plan()));
	}

	/**
	 * The plan a round acts on: the answer and what it was computed from. `melian coverage --plan` writes it, and
	 * `melian review --plan` rebuilds it, so the writer and the check share this one function.
	 */
	plan(): CoveragePlan {
		const { changeset, present, read, records } = this;
		return this.answer.plan({
			changeset: changeset.id,
			base: changeset.revision.base,
			head: changeset.revision.head,
			mergeBases: present.bases,
			policy: { commit: this.policyCommit, tier: this.tier, floor: this.floor },
			records: { store: this.store, commit: read.commit, read: records.records().map(({ id }) => id) },
		});
	}

	// What the round's account names as the answer's basis: the policy commit and the store state read. A `git:` store
	// with no `melian/state` branch read no records, so its round is a full one and names none.
	basis(): AccountPayloadV4["basis"] {
		const { read, policyCommit: policy } = this;
		if (read.commit !== null) return { policy, store: { git: read.commit } };
		if (this.store?.startsWith("dir:")) return { policy, store: { dir: this.records.records().map(({ id }) => id) } };
		return null;
	}

	// The rows that owe a read no lens the review selects covers, so no narrowed run would read them.
	unselected(): OwedRow[] {
		return this.lenses.unselected(this.answer.rows);
	}

	// The answer of the store's records once it also holds `added`, under the policy this one was read under.
	once(added: readonly RecordEnvelope[]): Promise<CoverageAnswer> {
		return this.#answers(added);
	}

	// What a review acts on: the rows, the findings it carries, and the reader of the store that decides its round.
	owed(): NonNullable<ReviewOptions["owed"]> {
		const { rows, candidates, relied } = this.answer;
		const carrying = new Set(
			candidates.flatMap(({ sightings, answers }) => [...sightings.map(({ record }) => record), ...answers]),
		);
		const records = this.records
			.records()
			.filter(({ id }) => carrying.has(id))
			.map((record) => record.toJSON());
		return {
			rows,
			hash: this.hash(),
			basis: this.basis(),
			carried: { candidates, records, relied },
			reader: { answer: this.answer, with: this.#answers },
		};
	}
}
