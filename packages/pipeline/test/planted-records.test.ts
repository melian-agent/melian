import {
	ChangesetError,
	canonicalHash,
	type LensPayload,
	RecordError,
	Revision,
	type StoredFinding,
} from "@melian-agent/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TreePairs } from "../src/file-coverage.ts";
import { type ConversationId, backgroundContext as context } from "../src/harness.ts";
import { plantedReports } from "../src/planted-records.ts";
import { ReviewRecords } from "../src/review-records.ts";
import { change, close, finding, open, pairsOf, run } from "./fixtures/naming-dismissals.ts";

// Issue #915: a machine makes the record of a stored report of planted text whose own never landed.

beforeEach(async () => {
	await open();
});
afterEach(close);

const planted = (more: Parameters<typeof finding>[0] = {}) => finding({ rule: "melian/injection-attempt", ...more });
// The findings document as reviews at `revision` left it.
const reading = async (reports: readonly StoredFinding[], revision?: string) => {
	const changeset = await change();
	const at = revision ?? Revision.key(changeset.revision);
	const items = Object.fromEntries(
		[...Map.groupBy(reports, ({ properties }) => properties.id)].map(([id, all]) => [
			id,
			{
				lifecycle: { status: "dismissed", dismissedKind: "false-positive" },
				sightings: {
					[at]: Object.fromEntries(
						all.map(({ properties: { status: _, ...properties }, ...rest }) => [
							`${properties.source.check}@${properties.source.version}`,
							{ ...rest, properties },
						]),
					),
				},
			},
		]),
	);
	const reader = { snapshot: async () => ({ items }) };
	return plantedReports(reader as never, 1 as unknown as ConversationId, changeset, context);
};

it("makes the record each report's own run would have held it in, and the same one each time", async () => {
	const reports = [planted(), planted({ lens: "contracts", at: 20 }), finding({ at: 9 })];
	const made = await reading(reports);

	expect(made.map(({ id }) => id).sort()).toEqual(
		reports
			.slice(0, 2)
			.map(({ properties }) => properties.id)
			.sort(),
	);
	const own = (await run([planted()])).payload as LensPayload;
	const one = made.find(({ id }) => id === planted().properties.id)!;
	expect(one.hash).toBe(canonicalHash(own.sightings[0]!.finding));
	const changeset = await change();
	expect(one.revision).toBe(Revision.key(changeset.revision));
	expect(one.record).toMatchObject({ kind: "lens", changeset: changeset.id, revision: one.revision });
	expect(one.record!.payload).toEqual({
		...own,
		outcome: { status: "unanswered", reason: "no record" },
		sightings: [{ finding: own.sightings[0]!.finding, cited: await pairsOf(changeset, ["a.ts"]) }],
		delivery: null,
		check: null,
	});
	const ids = (all: typeof made) => all.map(({ record }) => record!.id);
	expect(ids(await reading(reports))).toEqual(ids(made));
	expect(new Set(made.map(({ record }) => record!.key)).size).toBe(2);
});

it("names the level its run was at, and makes none where its version names no level", async () => {
	const at = async (version: (own: string) => string) => {
		const report = planted({ level: "deep" });
		const { source } = report.properties;
		const named = { ...source, version: version(source.version!.split("@")[0]!) };
		const [made] = await reading([{ ...report, properties: { ...report.properties, source: named } }]);
		return (made!.record?.payload as LensPayload | undefined)?.level;
	};
	expect(await at((own) => `${own}@deep@planner`)).toBe("deep");
	expect(await at((own) => `${own}@quick`)).toBe("quick");
	expect(await at((own) => own)).toBeUndefined();
});

it("gives no record, and still its hash, where git lacks the commit or the record's schema refuses the report", async () => {
	const gone = `${"1".repeat(40)}..${"2".repeat(40)}`;
	const [lost] = await reading([planted()], gone);
	expect(lost).toEqual({
		id: planted().properties.id,
		revision: gone,
		hash: canonicalHash(planted()),
		record: undefined,
	});
	const report = planted();
	vi.spyOn(ReviewRecords.prototype, "lens").mockImplementationOnce(() => {
		throw new RecordError("invalidRecord", "a record is at most 4194304 bytes");
	});
	const [refused] = await reading([report]);
	expect([refused!.id, refused!.record]).toEqual([report.properties.id, undefined]);
	const old = { ...report.properties.source, version: "none Melian writes" };
	const [unread] = await reading([{ ...report, properties: { ...report.properties, source: old } }]);
	expect(unread!.record).toBeUndefined();
});

it.each([new Error("out of memory"), new ChangesetError("gitUnavailable", "git could not be started")])(
	"takes no passing failure for a lost commit: %s",
	async (error) => {
		vi.spyOn(TreePairs, "ofPaths").mockRejectedValue(error);
		await expect(reading([planted()])).rejects.toBe(error);
		vi.restoreAllMocks();
	},
);

it("gives nothing where nothing was stored", async () => {
	const reader = { snapshot: async () => undefined };
	expect(await plantedReports(reader as never, 1 as unknown as ConversationId, await change(), context)).toEqual([]);
});
