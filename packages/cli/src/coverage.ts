import { existsSync } from "node:fs";
import { resolve } from "node:path";
import {
	ChangesetError,
	DirectoryRecordStore,
	everyRecordCounts,
	Lens,
	loadConfig,
	type RecordEnvelope,
	RecordSet,
	reviewPayloads,
	Standards,
	visibleText,
} from "@melian-agent/core";
import {
	ChangeLenses,
	CoverageAnswer,
	CoverageReader,
	FilePolicies,
	PresentChange,
	triageFloor,
} from "@melian-agent/pipeline";
import { type Io, ReviewSource, StoredReview } from "./commands.ts";
import { CliError } from "./repository.ts";

/**
 * Prints, for each changed file of a range or pull request and each lens of the review's selection, whether the records
 * in `--records` cover it or the lens owes it a read, and why, then which findings stand and what judges them. It reads
 * the records and the committed policy alone, and runs nothing. With no store, nothing is recorded, so every file is owed.
 * It returns 2, with no rows, when the head shares no history with its base, by the maintainer's ruling on issue #775.
 */
export async function coverage(
	io: Io,
	argument: string,
	options: { readonly json: boolean; readonly records?: string },
): Promise<number> {
	const stored = await StoredReview.open(io, argument).catch((error: unknown) => {
		if (error instanceof ChangesetError && error.code === "noMergeBase") return undefined;
		throw error;
	});
	// A range whose sides never shared history has no changeset to read, and gets the answer such a head gets.
	if (stored === undefined)
		return print(
			io,
			options.json,
			new CoverageAnswer({
				revision: argument,
				mergeBases: "none",
				rows: [],
				findings: [],
				stoppedShort: 0,
				legacyDismissals: 0,
			}),
		);
	const { changeset } = stored;
	const reviewed = await ReviewSource.ofStored(stored, io.env);
	// Coverage holds only under committed policy, so a range whose head is checked out reads its base, not the tree.
	const policy =
		reviewed.source.kind === "revision"
			? reviewed.source
			: ({ kind: "revision", commit: changeset.revision.base } as const);
	const paths = changeset.revision.paths();
	const { config } = await loadConfig(changeset.repoRoot, policy, ".");
	// The floor the review of this target takes. A pull request's policy is a revision, and no decider the CLI builds is
	// calibrated, so where its policy comes from decides it.
	const floor = triageFloor({ policy: reviewed.source });
	const lenses = await ChangeLenses.read({
		changeset,
		lenses: await Lens.load(changeset.repoRoot, policy, paths),
		config,
		tier: config.stages["pull-request"] ?? "full",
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
	let listed: RecordEnvelope[] = [];
	if (options.records !== undefined) {
		if (!(await reviewed.trustsWriters()))
			throw new CliError(
				"the base's melian.yaml does not set trust.writers: true, so no record in the store counts",
			);
		const path = resolve(io.cwd, options.records.slice("dir:".length));
		if (!existsSync(path)) throw new CliError(`no record store at ${path}`);
		const store = await DirectoryRecordStore.open(path, reviewPayloads);
		try {
			listed = await store.list(changeset.id);
		} finally {
			await store.close();
		}
	}
	const records = RecordSet.of(listed, { counts: everyRecordCounts, payloads: reviewPayloads });
	const answer = CoverageReader.of(records, changeset.id).read(await PresentChange.read(changeset, records), policies);
	return print(io, options.json, answer);
}

function print(io: Io, json: boolean, answer: CoverageAnswer): number {
	// A path is the head's to choose, so it reaches the terminal only as escapes.
	io.stdout(
		json
			? `${JSON.stringify(answer, null, 2).split("\n").map(visibleText).join("\n")}\n`
			: answer.render(visibleText),
	);
	return answer.mergeBases === "none" ? 2 : 0;
}
