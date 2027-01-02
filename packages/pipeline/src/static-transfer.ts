import { join } from "node:path";
import {
	type ChangesetFields,
	type CheckPayload,
	DirectoryRecordStore,
	Finding,
	type MelianConfig,
	Revision,
	reviewPayloads,
	TierAccount,
} from "@melian-agent/core";
import type { CheckRun, CheckRunRecord } from "./checks.ts";
import { checkSightings, FindingsDocument } from "./findings.ts";
import type { Context, ConversationId, Harness } from "./harness.ts";
import { RelayBatch } from "./record-relay.ts";
import { ReviewRecords } from "./review-records.ts";
import { StaticProof } from "./static-proof.ts";

/** A fresh review's input from the job with no model logins. */
export interface StaticInput {
	/** Missing or rejected input still requires a transferred result. */
	readonly directory: string | undefined;
	readonly tier: string;
}

/** Write the static tasks' own records. No round has been decided yet. */
export async function exportStatic(
	directory: string,
	harness: Harness,
	root: ConversationId,
	changeset: string,
	run: CheckRun,
	context: Context,
): Promise<void> {
	const proof = await StaticProof.read(harness, root, context, run.identity);
	if (!proof.keyedFully(run.request))
		throw new Error(
			"Static checks need an identified installation. Install the locked dependencies on both runners.",
		);
	const state = await harness.snapshot(FindingsDocument, root, context);
	const records = ReviewRecords.of(changeset, run.identity);
	const store = await DirectoryRecordStore.open(join(directory, "records"), reviewPayloads);
	const batch = run.records
		.filter(({ name }) => name.startsWith("static."))
		.map(({ name }) => {
			const result = proof.recorded(name);
			if (!result || !state || !proof.proves(state, records.revision, name, run.request))
				throw new Error("Static task did not record its result");
			return records.check(run.request, result, checkSightings(state, records.revision, name));
		});
	await store.add(batch.map((record) => record.toJSON()));
}

// A writer may send only check records through this path.
export async function transferred(
	source: StaticInput,
	input: { check: string; config: MelianConfig; changeset: ChangesetFields; request?: string },
) {
	const { check, config, changeset, request } = input;
	const tier = TierAccount.of(config, source.tier, { loaded: [], selected: [] });
	const handedOver = tier.checks.filter((name) => name.startsWith("static.") && name !== "static.mutation");
	if (!source.directory) throw new Error("Missing static transfer");
	const directory = join(source.directory, "records");
	const { records } = await RelayBatch.read(directory, {
		changeset: changeset.id,
		revision: Revision.key(changeset.revision),
		base: changeset.revision.base,
		tier,
		fork: true,
		handedOver,
	});
	const matches = records.filter((record) => (record.payload as CheckPayload).result.name === check);
	const record = matches[0];
	if (!request || matches.length !== 1 || !record) throw new Error("Expected one static record");
	const { result, sightings } = record.payload as CheckPayload;
	const findings = sightings.map((item) => Finding.parse(item));
	if ("findings" in result && result.findings !== findings.length) throw new Error("Wrong finding count");
	// Rebuild the envelope with our own request. This also checks that the producer withheld tool text.
	const stored = JSON.parse(JSON.stringify(result), (_, value) =>
		value === null ? undefined : value,
	) as CheckRunRecord;
	const rebuilt = ReviewRecords.of(changeset.id, changeset.revision).check(
		request,
		stored,
		findings.map((f) => f.toJSON()),
	);
	if (record.id !== rebuilt.id) throw new Error("Unexpected static result");
	// The producing runner is discarded. Tell the reader how to recover the diagnostic on their own checkout.
	const displayed = findings.map((finding) => {
		const data = finding.toJSON();
		const what = `${check} reports ${data.ruleId} here.`;
		const whatToDo = `Run ${check.slice("static.".length)} at this commit to see the diagnostic.`;
		return Finding.from({
			...data,
			message: { text: `${what} ${whatToDo}` },
			properties: {
				...data.properties,
				explanation: { what, whyHere: "The static job withheld tool output.", whatToDo },
			},
		});
	});
	return { record: stored, findings: displayed };
}
