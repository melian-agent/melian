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
	CoverageReader,
	FilePolicies,
	PresentChange,
	triageFloor,
} from "@melian-agent/pipeline";
import type { RecordSource, StoreRead } from "./record-source.ts";

/**
 * What a store's records say each lens of a review still owes a read, under committed policy: the coverage answer, and
 * the records and policy it was read from, which a plan names. With no store nothing is recorded, so every file is owed.
 */
export class OwedAnswer {
	readonly answer: CoverageAnswer;
	readonly read: StoreRead;
	readonly records: RecordSet;
	readonly present: PresentChange;
	/** The committed policy the answer was read under: the review's revision, or the base for a working tree. */
	readonly policy: { readonly kind: "revision"; readonly commit: string };
	readonly tier: string;
	readonly floor: ReturnType<typeof triageFloor>;

	private constructor(fields: {
		answer: CoverageAnswer;
		read: StoreRead;
		records: RecordSet;
		present: PresentChange;
		policy: { readonly kind: "revision"; readonly commit: string };
		tier: string;
		floor: ReturnType<typeof triageFloor>;
	}) {
		this.answer = fields.answer;
		this.read = fields.read;
		this.records = fields.records;
		this.present = fields.present;
		this.policy = fields.policy;
		this.tier = fields.tier;
		this.floor = fields.floor;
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
		return new OwedAnswer({ answer, read, records, present, policy, tier, floor });
	}

	/** How many findings of the answer stand, an earlier-refuted one included, which no record of this round judges. */
	standing(): number {
		return this.answer.findings.filter((finding) => finding.standing).length;
	}
}
