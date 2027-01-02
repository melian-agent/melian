import {
	type Changeset,
	canonicalHash,
	Finding,
	lensVersionParts,
	noRecord,
	RecordError,
	Revision,
	type SharedRecord,
	type StoredFinding,
} from "@melian-agent/core";
import { lacksCommit } from "./changes-since.ts";
import { TreePairs } from "./file-coverage.ts";
import { FindingsDocument } from "./findings.ts";
import type { Context, ConversationId, Harness } from "./harness.ts";
import { asShared, ReviewRecords } from "./review-records.ts";

/**
 * A report of planted text a review stored: its finding's ID, the revision it was made at, the hash its run's own record
 * holds it under, and a lens record made from it, `undefined` where none can be.
 */
export type PlantedReport = {
	readonly id: string;
	readonly revision: string;
	readonly hash: string;
	readonly record: SharedRecord | undefined;
};

/**
 * Each report of planted text stored under `root`, at every revision reviewed, with a record of it, since the run's own
 * may never have landed. That record says the run gave no answer and was shown nothing, so it covers nothing and can only
 * add a wait. The same report makes the same record. One whose commit git no longer holds makes none, nor does one the
 * record's schema refuses.
 */
export async function plantedReports(
	reader: Pick<Harness, "snapshot">,
	root: ConversationId,
	{ id, repoRoot }: Changeset,
	context: Context,
): Promise<PlantedReport[]> {
	const items = (await reader.snapshot(FindingsDocument, root, context))?.items ?? {};
	const reports = Object.values(items)
		.flatMap(({ sightings }) => Object.entries(sightings))
		.flatMap(([revision, byProducer]) =>
			Object.values(byProducer).map((each) => {
				const properties = { ...each.properties, status: "new" as const };
				return {
					revision,
					report: structuredClone({ ...each, properties }) as StoredFinding,
				};
			}),
		)
		.filter(({ report }) => Finding.from(report).injectionAttempt());
	return Promise.all(
		reports.map(async ({ revision, report }) => ({
			id: report.properties.id,
			revision,
			hash: canonicalHash(asShared(report)),
			record: await recordOf(id, repoRoot, revision, report).catch((error: unknown) => {
				if (error instanceof RecordError) return undefined;
				throw error;
			}),
		})),
	);
}

async function recordOf(changeset: string, repoRoot: string, revision: string, report: StoredFinding) {
	const at = Revision.parseKey(revision)!;
	const { check, version = "" } = report.properties.source;
	// A report of a version that names no level was made before records held one, and no record can hold it.
	const parts = lensVersionParts(version);
	if (parts?.level === undefined) return undefined;
	const { hash, level, planner } = parts;
	const paths = Finding.from(report).cited();
	const pairs = await TreePairs.ofPaths(repoRoot, at.base, at.head, paths).catch(async (error: unknown) => {
		// Git can fail for a moment too, which loses no commit.
		for (const commit of [at.base, at.head]) if (await lacksCommit(repoRoot, commit)) return undefined;
		throw error;
	});
	if (pairs === undefined) return undefined;
	// A planner reports only in a run that probes, and the record says so.
	const run = { name: check.slice("lens.".length), version: hash, level, probe: planner };
	return ReviewRecords.of(changeset, at).lens(
		{ ...run, request: canonicalHash([check, version]) },
		{ status: "unanswered", reason: noRecord },
		[{ finding: report, cited: paths.map((path) => pairs.entries(path)) }],
	);
}
