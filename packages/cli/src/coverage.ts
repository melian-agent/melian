import { existsSync } from "node:fs";
import { type Finding, Lens, loadConfig, Standards, visibleText } from "@melian-agent/core";
import {
	Coverage,
	type CoverageRow,
	backgroundContext as context,
	FilePolicies,
	openReviewHarness,
	RoundReader,
	triageFloor,
} from "@melian-agent/pipeline";
import { type Io, ReviewSource, StoredReview } from "./commands.ts";
import { idleModels, isScripted } from "./models.ts";
import { openStorage, storagePath } from "./repository.ts";

/**
 * Prints, for each changed file of a range or pull request and each lens that applies to it, whether the stored rounds
 * cover it or the lens owes it a read, and why. It reads the store and the committed policy, and runs nothing.
 */
export async function coverage(io: Io, argument: string, options: { readonly json: boolean }): Promise<number> {
	const stored = await StoredReview.open(io, argument);
	const { changeset } = stored;
	const reviewed = (await ReviewSource.ofStored(stored, io.env)).source;
	// Coverage holds only under committed policy, so a range whose head is checked out reads its base, not the tree.
	const policy =
		reviewed.kind === "revision" ? reviewed : ({ kind: "revision", commit: changeset.revision.base } as const);
	const paths = changeset.revision.paths();
	const policies = await FilePolicies.read({
		changeset,
		policy,
		lenses: await Lens.load(changeset.repoRoot, policy, paths),
		tier: (await loadConfig(changeset.repoRoot, policy, ".")).config.stages["pull-request"] ?? "full",
		standards: await Standards.load(changeset.repoRoot, policy, paths),
		// The floor the review of this target takes. A pull request's policy is a revision, and no decider the CLI builds
		// is calibrated, so where its policy comes from decides it.
		floor: triageFloor({ policy: reviewed }),
	});
	const path = await storagePath(changeset.repoRoot, changeset.id, io.env, isScripted(io.env));
	const owed = (fields: Omit<Parameters<typeof Coverage.owed>[0], "context" | "changeset" | "policies">) =>
		Coverage.owed({ ...fields, context, changeset, policies });
	// With no store, no round recorded anything, so every lens owes every file.
	if (!existsSync(path)) return print(io, (await owed({ store: undefined, findings: [] })).rows, options);
	const storage = await openStorage(path);
	const reviewHarness = await openReviewHarness(storage, idleModels(io.env));
	try {
		const { harness } = reviewHarness;
		const root = (await harness.root(context)).id;
		// The changeset's latest decided round, whatever head it reviewed: a merge of main moves the head, and the findings
		// whose cited files it changed are the ones that send a file back to its lens. Coverage records only minted rounds.
		const decided = (await new RoundReader(storage).read(changeset.id))
			.filter((round) => round.stored.mintedAt !== undefined && round.stored.verdict !== undefined)
			.sort((left, right) => left.compare(right, new Map()));
		const verdict = decided.at(-1)?.verdict();
		const findings: Finding[] =
			verdict === undefined
				? []
				: [...Object.values(verdict.findings).flat(), ...verdict.dismissed, ...(verdict.refuted ?? [])];
		return print(io, (await owed({ store: { reader: harness, root }, findings })).rows, options);
	} finally {
		await reviewHarness.close(context);
	}
}

function print(io: Io, rows: readonly CoverageRow[], options: { readonly json: boolean }): number {
	// A path is the head's to choose, so it reaches the terminal only as escapes.
	if (options.json) io.stdout(`${JSON.stringify(rows, null, 2).split("\n").map(visibleText).join("\n")}\n`);
	else
		for (const row of rows)
			io.stdout(
				`${visibleText(`${row.key}  ${row.lens}  ${row.owed ? `owed: ${row.reasons.join(", ")}` : "covered"}`)}\n`,
			);
	return 0;
}
