// Dismissal records a test puts in a store: the ones `melian dismiss --records` writes, and the older ones it no longer does.
import {
	canonicalHash,
	type DismissalPayload,
	Finding,
	type MemoryRecordStore,
	type RecordJson,
	Revision,
	reviewPayloads,
	SharedRecord,
	type StoredFinding,
} from "@melian-agent/core";
import { reportsOf } from "../../src/answered-reports.ts";
import type { DismissalOptions } from "../../src/dismiss.ts";

type Said = Pick<DismissalPayload, "by" | "reason" | "at"> & { kind?: DismissalPayload["kind"] | undefined };

/** What `recordDismissal` takes to share the dismissal of `id` in `store`: one record naming a report a round there holds. */
export async function sharing(
	store: MemoryRecordStore,
	changeset: { readonly id: string; readonly revision: Revision },
	id: string,
	{ by, reason, at, kind = "false-positive" }: Said,
): Promise<NonNullable<DismissalOptions["records"]>> {
	const held = (await store.list(changeset.id)).map((each) => SharedRecord.parseEnvelope(each));
	const named = (record: string) =>
		held.find((each) => each.kind === "round" && each.manifest()!.read.some(({ id: read }) => read === record));
	// A lens's record is written once as it ends, and again with its check: a round names the second alone.
	const holding = held.find(
		(each) => named(each.id) !== undefined && reportsOf(each).some(({ properties }) => properties.id === id),
	)!;
	const round = named(holding.id)!;
	const report = reportsOf(holding).find(({ properties }) => properties.id === id)!;
	const record = SharedRecord.parse(
		{
			v: 1,
			changeset: changeset.id,
			kind: "dismissal",
			key: id,
			payload: {
				v: 3,
				by,
				reason,
				at,
				kind,
				mitigatedBy: null,
				revision: Revision.key(changeset.revision),
				sightings: [{ round: round.id, record: holding.id, finding: canonicalHash(report) }],
			},
		},
		reviewPayloads,
	);
	return {
		findings: [id],
		write: async () => {
			await store.add([record.toJSON()]);
		},
		// A review of a whole change decides its own verdict, and reads no answer for it.
		answer: undefined as never,
		held: new Set(),
	};
}

/** The dismissal of `finding` as an earlier Melian shared one, a copy of what it dismissed: version 1, or 2 with a kind. */
export function copiedDismissal(
	changeset: string,
	finding: StoredFinding,
	revision: string,
	{ by, reason, at, kind }: Said,
	trigger = "a".repeat(64),
): SharedRecord {
	const cited = Finding.from(finding)
		.cited()
		.map((path) => ({ path, base: null, head: { mode: "100644", oid: "b".repeat(40) } }));
	return SharedRecord.parse(
		{
			v: 1,
			changeset,
			kind: "dismissal",
			key: finding.properties.id,
			payload: {
				v: kind === undefined ? 1 : 2,
				by,
				reason,
				at,
				severity: finding.properties.severity,
				sighting: { revision, finding: finding as unknown as RecordJson },
				head: revision.split("..")[1]!,
				rounds: [],
				trigger: { hash: trigger, proof: [] },
				...(kind === undefined ? {} : { kind, mitigatedBy: null, cited, mitigating: [] }),
			},
		},
		reviewPayloads,
	);
}
