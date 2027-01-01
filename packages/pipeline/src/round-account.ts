import type {
	AccountPayload,
	AccountPayloadV2,
	AccountPayloadV4,
	AccountPayloadV5,
	RecordSet,
	SharedRecord,
	StoredFinding,
} from "@melian-agent/core";
import { type Producer, selected } from "./findings.ts";
import { accountKey } from "./review-records.ts";

export type RoundAccount = AccountPayloadV5 | AccountPayloadV4 | AccountPayload | AccountPayloadV2;

// `round`'s account when it names its resolution policy and counts exactly the other records `round` reads, under the
// key those decide.
export function ownAccount(set: RecordSet, round: SharedRecord): RoundAccount | undefined {
	const record = set.account(round);
	if (record === undefined || (record.payload as { v: number }).v === 1) return undefined;
	const account = record.payload as RoundAccount;
	// Both lists are in ID order, which each record's own check holds.
	const ids = round
		.manifest()!
		.read.filter((entry) => entry.kind !== "account")
		.map((entry) => entry.id);
	return record.key === accountKey(round.revision ?? null, account) && account.records.join() === ids.join()
		? account
		: undefined;
}

export function producersOf(account: RoundAccount): Producer[] {
	return account.producers.map(({ check, version, ids }) => ({
		check,
		...(version === null ? {} : { version }),
		...(ids === null ? {} : { ids }),
	}));
}

// Whether `account` counts a report; every report when there is none.
export function countedBy(account: RoundAccount | undefined): (report: StoredFinding) => boolean {
	const counts = selected(account === undefined ? undefined : producersOf(account));
	return (report) => counts(`${report.properties.source.check}@${report.properties.source.version ?? ""}`, report);
}
