import { type RecordJson, recordsNamed, SharedRecord } from "@melian-agent/core";
import { describe, expect, it } from "vitest";
import * as payloads from "../src/record-payloads.ts";

const id = (digit: string) => digit.repeat(64);
// The shape is the test's own, so no payload check runs: each payload holds only the fields under test.
const record = (kind: string, payload: RecordJson) =>
	SharedRecord.parse(
		{
			v: 1,
			changeset: "pr.1",
			...(kind === "dismissal" ? {} : { revision: `${"a".repeat(40)}..${"b".repeat(40)}` }),
			kind,
			key: kind === "dismissal" ? "0".repeat(16) : id("f"),
			payload,
		},
		{ [kind]: () => undefined },
	);

type Schema = { title?: string; properties?: Record<string, Schema>; items?: Schema; anyOf?: Schema[] };

// Every path at which `schema` holds a record ID, by the title each such field carries.
const idPaths = (schema: Schema, path = ""): string[] => [
	...(schema.title === payloads.recordIdTitle ? [path] : []),
	...Object.entries(schema.properties ?? {}).flatMap(([name, each]) =>
		idPaths(each, path === "" ? name : `${path}.${name}`),
	),
	...(schema.items === undefined ? [] : idPaths(schema.items, `${path}[]`)),
	...(schema.anyOf ?? []).flatMap((each) => idPaths(each, path)),
];

// What becomes of each: `counted` by `recordsNamed`, or why a store may rightly lack the record it names.
const fields: Record<string, string> = {
	"account records[]": "counted",
	"account basis.store.dir[]": "its writer read a store of its own",
	"dismissal rounds[]": "its writer may have read another store",
	"dismissal frontier[]": "its writer may have read another store",
	"dismissal sightings[].round": "a reader says itself that the dismissal applies to nothing",
	"dismissal sightings[].record": "a reader says itself that the dismissal applies to nothing",
	"lens delivery.handed[].record": "counted",
	"lens checked[].entry.record": "counted",
	"lens held[].record": "counted",
	"verification claims[].from[].record": "counted",
	"verification claims[].probed[]": "counted",
	"verification claims[].checks": "counted",
	"verification claims[].doubts[]": "counted",
	"verification dismissals[].record": "a host may keep a dismissal to itself",
};

// A payload holding one record ID at `path`, and an empty value in every other field `recordsNamed` reads.
const naming = (kind: string, path: string, value: string): RecordJson => {
	const empty =
		{ lens: { v: 5, delivery: null, checked: [], held: [] }, verification: { claims: [] }, account: { records: [] } }[
			kind
		] ?? {};
	const built = path.split(".").reduceRight<unknown>((inner, part) => {
		const name = part.replace("[]", "");
		return { [name]: part.endsWith("[]") ? [inner] : inner };
	}, value);
	return { ...empty, ...(built as object) } as RecordJson;
};

describe("recordsNamed", () => {
	it("has a rule for every field of every payload that holds a record ID", () => {
		const found = Object.entries(payloads.payloadSchemas).flatMap(([kind, schemas]) =>
			schemas.flatMap((schema) => idPaths(schema as unknown as Schema).map((path) => `${kind} ${path}`)),
		);
		expect([...new Set(found)].sort()).toEqual(Object.keys(fields).sort());
	});

	it.each(Object.entries(fields))("reads %s as %s", (field, rule) => {
		const [kind, path] = field.split(" ") as [string, string];
		expect(recordsNamed(record(kind, naming(kind, path, id("1"))))).toEqual(rule === "counted" ? [id("1")] : []);
	});

	it("names what each list of a round names, its walkthrough included", () => {
		const manifest = {
			v: 2,
			read: [{ kind: "check", key: id("a"), id: id("1") }],
			walkthrough: { key: id("b"), id: id("2") },
			replaces: [id("3")],
			before: [id("4")],
			relied: [id("5")],
		};
		expect(recordsNamed(record("round", manifest))).toEqual(["1", "2", "3", "4", "5"].map(id));
		expect(recordsNamed(record("round", { ...manifest, walkthrough: null, read: [] }))).toEqual(
			["3", "4", "5"].map(id),
		);
	});

	it("names the round a telemetry record is keyed by", () => {
		expect(recordsNamed(record("telemetry", {}))).toEqual([id("f")]);
	});

	it("names nothing for an older record that states none, or a kind that names no record", () => {
		expect(recordsNamed(record("lens", { v: 4, delivery: { shown: [] } }))).toEqual([]);
		expect(recordsNamed(record("verification", { v: 1, claims: [{}] }))).toEqual([]);
		expect(recordsNamed(record("triage", { records: [id("1")], claims: [] }))).toEqual([]);
	});
});
