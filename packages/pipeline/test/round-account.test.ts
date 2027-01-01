import {
	type AccountPayloadV4,
	type AccountPayloadV5,
	everyRecordCounts,
	RecordSet,
	Revision,
	reviewPayloads,
	SharedRecord,
	type StoredFinding,
} from "@melian-agent/core";
import { describe, expect, it } from "vitest";
import { ReviewRecords } from "../src/review-records.ts";
import { countedBy, ownAccount, producersOf, type RoundAccount } from "../src/round-account.ts";

const sides = Revision.parseKey(`${"a".repeat(40)}..${"b".repeat(40)}`)!;
const records = ReviewRecords.of("pr.1", sides);
const check = (name: string) =>
	records.check(
		"r",
		{ name, status: "ran", version: "1.0.0", findings: 0, notes: [], reason: "", error: "" } as never,
		[],
	);
const account = (counted: readonly SharedRecord[]) =>
	records.account({
		basis: null as AccountPayloadV4["basis"],
		checks: ["guardrails"],
		records: counted,
		filled: [],
		allowSkip: [],
		producers: [{ check: "guardrails", version: "1.0.0" }],
		resolutionPolicy: null,
	});
const read = (round: SharedRecord, ...held: SharedRecord[]) =>
	ownAccount(RecordSet.of([...held, round], { counts: everyRecordCounts, payloads: reviewPayloads }), round);

describe("a round's own account", () => {
	// Six records, so chance rarely leaves the ones a round names in ID order.
	const ran = ["a", "b", "c", "d", "e", "f"].map((name) => check(`static.${name}`));

	it("counts exactly the records the round reads, whatever order the round names them in", () => {
		const own = account(ran);
		for (const order of [ran, [...ran].reverse()]) {
			const round = records.round([...order, own], undefined, [], []);
			expect(read(round, ...ran, own)).toEqual(own.payload);
		}
		const fewer = records.round([...ran.slice(1), own], undefined, [], []);
		expect(read(fewer, ...ran, own)).toBeUndefined();
	});

	it("is none for a round that names none, and for one written before accounts named their resolution policy", () => {
		expect(read(records.round(ran, undefined, [], []), ...ran)).toBeUndefined();
		const own = account(ran);
		const {
			v: _,
			basis: __,
			resolutionPolicy: ___,
			policy: ____,
			...payload
		} = own.payload as unknown as AccountPayloadV5;
		const old = SharedRecord.parse({ ...own.toJSON(), payload: { ...payload, v: 1 } }, reviewPayloads);
		expect(read(records.round([...ran, old], undefined, [], []), ...ran, old)).toBeUndefined();
	});
});

describe("what an account counts", () => {
	const of = (check: string, version: string | undefined, id: string) =>
		({ properties: { id, source: { check, ...(version === undefined ? {} : { version }) } } }) as StoredFinding;
	const payload = {
		producers: [
			{ check: "static.tsc", version: null, ids: null },
			{ check: "lens.tests", version: "v@careful", ids: null },
			{ check: "lens.design", version: "v@quick", ids: ["kept"] },
		],
	} as unknown as RoundAccount;

	it("names each producer with the version and the findings it was counted for, and neither where it names none", () => {
		expect(producersOf(payload)).toEqual([
			{ check: "static.tsc" },
			{ check: "lens.tests", version: "v@careful" },
			{ check: "lens.design", version: "v@quick", ids: ["kept"] },
		]);
	});

	it("is a report of a producer it names, at that version, among the findings it names", () => {
		const counts = countedBy(payload);
		expect(
			[
				of("static.tsc", undefined, "any"),
				of("lens.tests", "v@careful", "any"),
				of("lens.tests", "v@deep", "any"),
				of("lens.design", "v@quick", "kept"),
				of("lens.design", "v@quick", "settled"),
				of("lens.other", "v@careful", "any"),
			].map(counts),
		).toEqual([true, true, false, true, false, false]);
		expect(countedBy(undefined)(of("lens.other", "v@careful", "any"))).toBe(true);
	});
});
