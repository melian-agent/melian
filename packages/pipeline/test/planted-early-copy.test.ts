// A lens run's record is written twice: early, as the lens ends, with no check, and again with it. A round names only the
// second, on real repositories. One report of planted text must not wait twice.
import { type RecordJson, reviewPayloads, SharedRecord, type StoredFinding } from "@melian-agent/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	close,
	decide,
	dismiss,
	finding,
	type Naming,
	open,
	round,
	run,
	thirty,
} from "./fixtures/naming-dismissals.ts";
import { commit } from "./fixtures/repo.ts";

let repo: string;
beforeEach(async () => {
	repo = await open();
});
afterEach(close);

const planted = () => finding({ rule: "melian/injection-attempt", snippet: "a five" });
const early = (record: SharedRecord) =>
	SharedRecord.parse(
		{ ...record.toJSON(), payload: { ...(record.payload as { [key: string]: RecordJson }), check: null } },
		reviewPayloads,
	);
const push = () => commit(repo, { "a.ts": thirty("a", { 5: "a five", 20: "a twenty" }) });
// The reports that still wait after `times` dismissals of `of`, each in new words, made once its file has changed.
async function waiting(records: readonly SharedRecord[], of: StoredFinding, times: number) {
	push();
	const naming: Naming[] = [];
	for (let made = 0; made < times; made++)
		naming.push((await dismiss(records, of, { reason: `Harmless ${made}.` }, { naming }))!);
	return (await decide(records, { naming })).answer.planted.map(({ record }) => record);
}

describe("a report of planted text and its run's early copy", { timeout: 60_000 }, () => {
	it.each([1, 3])("are both answered by %i false alarms made once the file changed", async (times) => {
		const made = await run([planted()]);
		expect(await waiting([early(made), ...(await round([made]))], planted(), times)).toEqual([]);
	});

	it("both wait until one is made, the report being in a record a round names", async () => {
		const made = await run([planted()]);
		const left = await waiting([early(made), ...(await round([made]))], planted(), 0);
		expect(left).toContain(made.id);
	});

	it("leaves waiting an early copy no round names a decided copy of", async () => {
		const [made, other] = [await run([planted()]), await run([planted()])];
		const left = await waiting([early(other), ...(await round([made]))], planted(), 1);
		expect(left).toEqual([early(other).id]);
	});
});
