import {
	type Changeset,
	everyRecordCounts,
	Lens,
	loadConfig,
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
	PresentChange,
	triageFloor,
} from "@melian-agent/pipeline";
import type { RecordSource, StoreRead } from "./record-source.ts";
import { git } from "./repository.ts";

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
		const policy =
			source.kind === "revision"
				? ({ kind: "revision", commit: source.commit } as const)
				: ({ kind: "revision", commit: changeset.revision.base } as const);
		const paths = changeset.revision.paths();
		const { config } = await loadConfig(changeset.repoRoot, policy, ".");
		// The floor the review of this target takes. A pull request's policy is a revision, and no decider the CLI builds is
		// calibrated, so where its policy comes from decides it.
		const floor = triageFloor({ policy: source });
		const tier = config.stages["pull-request"] ?? "full";
		const lenses = await ChangeLenses.read({
			changeset,
			lenses: await Lens.load(changeset.repoRoot, policy, paths),
			config,
			tier,
			policy,
			floor,
		});
		const policies = await FilePolicies.read({
			changeset,
			policy,
			lenses,
			config,
			standards: await Standards.load(changeset.repoRoot, policy, paths),
			floor,
		});
		const read: StoreRead =
			store === undefined ? { commit: null, records: [] } : await store.read(changeset, env, at);
		const records = RecordSet.of(read.records, { counts: everyRecordCounts, payloads: reviewPayloads });
		const present = await PresentChange.read(changeset, records);
		const answer = CoverageReader.of(records, changeset.id).read(present, policies);
		const policyCommit = await git(changeset.repoRoot, ["rev-parse", "--verify", `${policy.commit}^{commit}`]);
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
		});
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

	/** How many findings of the answer stand, an earlier-refuted one included, which no record of this round judges. */
	standing(): number {
		return this.answer.findings.filter((finding) => finding.standing).length;
	}
}
