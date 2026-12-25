import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type Changeset,
	DirectoryRecordStore,
	everyRecordCounts,
	type Lens,
	type MelianConfig,
	type RecordEnvelope,
	type RepositorySource,
	Revision,
	reviewPayloads,
	SharedRecord,
	TierAccount,
} from "@melian-agent/core";
import { ChangeLenses, RecordedRound } from "@melian-agent/pipeline";
import { headCodeChecks } from "../../src/checks.ts";
import { RelayBatch } from "../../src/record-relay.ts";

// What each reader of an exported round says of it: the stored-round reader's refusal, and the relay's, under the tier
// the review read. The stored-round reader's answer is one only when every order and rebuild gives it. `undefined` is a round the reader takes.
export async function readExported(
	stored: readonly RecordEnvelope[],
	review: { changeset: Changeset; config: MelianConfig; lenses: readonly Lens[]; policy?: RepositorySource },
): Promise<{ recorded: string | undefined; relayed: string | undefined }> {
	const round = stored.filter(({ kind }) => kind === "round").at(-1)!;
	const id = SharedRecord.parseEnvelope(round).id;
	// The stored-round reader answers alike in reverse order, and when rebuilt from fresh copies of the envelopes.
	const answers = [stored, [...stored].reverse(), structuredClone([...stored])].map((each) =>
		RecordedRound.of(each, id, everyRecordCounts).refusal(),
	);
	const recorded = answers.every((answer) => answer === answers[0])
		? answers[0]
		: `the stored-round reader answers apart: ${JSON.stringify(answers)}`;
	const directory = await mkdtemp(join(tmpdir(), "melian-read-exported-"));
	try {
		const artefact = await DirectoryRecordStore.open(directory, reviewPayloads);
		await artefact.add([...stored]);
		await artefact.close();
		const { changeset } = review;
		const relayed = await RelayBatch.read(directory, {
			changeset: changeset.id,
			revision: Revision.key(changeset.revision),
			fork: false,
			tier: await reviewedTier(review),
			handedOver: headCodeChecks,
			base: changeset.revision.base,
		}).then(
			() => undefined,
			(error: Error) => error.message,
		);
		return { recorded, relayed };
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
}

// The account of the tier a review in memory read, built as the CLI's readers build theirs from the base's policy.
export async function reviewedTier(review: {
	changeset: Changeset;
	config: MelianConfig;
	lenses: readonly Lens[];
	policy?: RepositorySource;
	tier?: string;
}): Promise<TierAccount> {
	const { changeset, config, lenses, policy, tier = "full" } = review;
	const selection = await ChangeLenses.read({
		changeset,
		lenses,
		config,
		tier,
		floor: "quick",
		...(policy === undefined ? {} : { policy }),
	});
	return TierAccount.of(config, tier, selection.tierLenses());
}
