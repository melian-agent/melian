import { lstat, opendir } from "node:fs/promises";
import { join, resolve } from "node:path";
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
import { RelayBatch, relayLimits } from "./record-relay.ts";
import { ReviewRecords } from "./review-records.ts";
import { StaticProof } from "./static-proof.ts";

// The download has finished and no other job can write here. Check the whole tree once
// before either reader opens a file. Treat an invalid or incomplete download as missing.
async function receivedDirectory(directory: string): Promise<string | undefined> {
	try {
		if (!(await lstat(directory)).isDirectory()) return undefined;
		// Include graph files and directories in the same budget as the records.
		let entries = 0;
		const pending = [directory];
		for (const parent of pending) {
			for await (const entry of await opendir(parent)) {
				if (++entries > relayLimits.entries) return undefined;
				if (entry.isDirectory()) pending.push(resolve(parent, entry.name));
				else if (!entry.isFile()) return undefined;
			}
		}
		return directory;
	} catch {
		return undefined;
	}
}

/** One completed download, inspected once for all static tasks and caller data. */
export class StaticInput {
	readonly tier: string;
	readonly #checked: Promise<string | undefined>;

	constructor(directory: string, tier: string) {
		this.tier = tier;
		this.#checked = receivedDirectory(resolve(directory));
	}

	/** A failed download must never fall back to local execution. */
	async directory(): Promise<string> {
		const directory = await this.#checked;
		if (!directory) throw new Error("Missing static transfer");
		return directory;
	}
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

	const directory = join(await source.directory(), "records");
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
