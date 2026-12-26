import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Changeset, diff, parseRangeSpec, Revision } from "./changeset.ts";
import { DirectoryRecordStore } from "./directory-record-store.ts";
import { RecordError, type RecordErrorCode } from "./errors.ts";
import { findingIdDigits } from "./findings.ts";
import { gitOutput } from "./git.ts";
import { type PayloadChecks, type RecordEnvelope, type RecordJson, recordLimit, SharedRecord } from "./record.ts";
import { disposalMark, MemoryRecordSpace, MemoryRecordStore, type RecordStore } from "./record-store.ts";
import type { KeyedRequest, UnkeyedInput } from "./request-key.ts";

/** One store under test, with as many handles on it as a case asks for. */
export interface RecordStoreSubject {
	/** Opens another handle on the same store, as a second host would, checking payloads with `payloads`, `testPayloads` by default. */
	open(payloads?: PayloadChecks): Promise<RecordStore>;
	/** Cuts every handle off from the store, so that no call can be answered fresh. */
	cutOff(): Promise<void>;
	/**
	 * Puts among a changeset's records of `kind` an entry the store did not write, leading out of the store where the
	 * store can hold such a thing, as a directory holds a link. Resolves to a check that something reached outside.
	 */
	plant(changeset: string, kind: string): Promise<() => Promise<boolean>>;
	/** Closes every handle and releases the store. */
	close(): Promise<void>;
}

/** Makes a new, empty store for one conformance case. */
export type RecordStoreFixture = () => Promise<RecordStoreSubject>;

/** One promise of the record store port, and the case that fails when an adapter breaks it. */
export type RecordStoreCase = { name: string; run(fixture: RecordStoreFixture): Promise<void> };

/**
 * Payload checks that take any payload of every kind but a round, for tests alone. A kind's real check comes from the
 * build that defines its payload, and core registers none, so without these no record but a round parses.
 * `packages/core/test/test-payloads-boundary.test.ts` fails the gate when product source names this value.
 */
export const testPayloads: PayloadChecks = Object.fromEntries(
	[
		"check",
		"lens",
		"verification",
		"walkthrough",
		"triage",
		"account",
		"telemetry",
		"marker",
		"dismissal",
		"post",
		"status",
		"ledger-comment",
		"comparison",
	].map((kind) => [kind, () => undefined]),
);

const labels = new Map<string, string>();

/**
 * A key such as Melian writes for a review's record, made from `label`, so a test names its record by what it is and
 * the key still passes the check a record's key gets on read. {@link labelOf} reads the label back.
 */
export function recordKey(label: string): string {
	const key = createHash("sha256").update(label).digest("hex");
	labels.set(key, label);
	return key;
}

/** A finding's ID made from `label`, the key a dismissal record takes. */
export function findingKey(label: string): string {
	return createHash("sha256").update(label).digest("hex").slice(0, findingIdDigits);
}

/** The label {@link recordKey} made `key` from, or `key` itself when it made none. */
export function labelOf(key: string): string {
	return labels.get(key) ?? key;
}

const changeset = "pull-0123456789abcdef";
const other = "range-0123456789abcdef";

const revision = ["a".repeat(40), "b".repeat(40)].join("..");

function envelope(kind: string, key: string, payload: RecordJson, within = changeset): RecordEnvelope {
	if (kind === "round") payload = { read: [], walkthrough: null, replaces: [], before: [] };
	return {
		v: 1,
		changeset: within,
		kind,
		key: recordKey(key),
		payload,
		...(kind === "round" ? { revision } : {}),
	};
}

// A check record whose canonical bytes are exactly `size` bytes of UTF-8 long.
function sized(label: string, size: number): RecordEnvelope {
	const bare = SharedRecord.parse(envelope("check", label, { pad: "" }), testPayloads).bytes.length;
	return envelope("check", label, { pad: "x".repeat(size - bare) });
}

function ids(records: RecordEnvelope[]): string[] {
	return records.map((record) => SharedRecord.parse(record, testPayloads).id).sort();
}

function idsOf(...records: RecordEnvelope[]): string[] {
	return ids(records);
}

function refusal(code: RecordErrorCode): (error: unknown) => boolean {
	return (error) => error instanceof RecordError && error.code === code;
}

async function using(fixture: RecordStoreFixture, body: (subject: RecordStoreSubject) => Promise<void>): Promise<void> {
	const subject = await fixture();
	try {
		await body(subject);
	} finally {
		await subject.close();
	}
}

/**
 * The conformance suite every `RecordStore` adapter passes: one case per promise of rule 3 of [the shared record
 * decision](../../../docs/decisions/2026-12-26-hosts-share-immutable-records-behind-a-store-port.md), and one that refuses a changeset
 * name no envelope could hold. Register each case with the test runner, as `it(c.name, () => c.run(fixture))`.
 */
export const recordStoreConformance: readonly RecordStoreCase[] = [
	{
		name: "add: the same bytes added twice are one record, and a repeat completes a batch",
		run: (fixture) =>
			using(fixture, async (subject) => {
				const store = await subject.open();
				const first = envelope("check", "static.biome", { status: "ran", findings: 0 });
				const second = envelope("check", "guardrails", { status: "ran", findings: 1 });
				await store.add([first]);
				await store.add([
					{
						payload: { findings: 0, status: "ran" },
						key: recordKey("static.biome"),
						kind: "check",
						changeset,
						v: 1,
					},
				]);
				await store.add([first, second]);
				const listed = await store.list(changeset);
				assert.deepEqual(ids(listed), idsOf(first, second));
				assert.deepEqual(
					listed.map((record) => SharedRecord.parse(record, testPayloads).bytes).sort(),
					[first, second].map((record) => SharedRecord.parse(record, testPayloads).bytes).sort(),
				);
			}),
	},
	{
		name: "add: two records in one slot are both kept",
		run: (fixture) =>
			using(fixture, async (subject) => {
				const store = await subject.open();
				const one = envelope("lens", "correctness", { findings: 1 });
				const two = envelope("lens", "correctness", { findings: 3 });
				await store.add([one, two]);
				assert.deepEqual(ids(await store.list(changeset)), idsOf(one, two));
			}),
	},
	{
		name: "add: refuses a batch's invalid record by name, never lists it, and a repeat of the rest completes the batch",
		run: (fixture) =>
			using(fixture, async (subject) => {
				const store = await subject.open();
				const valid = envelope("check", "guardrails", {});
				const invalid = envelope("not-a-kind", "x", {});
				const named = (error: unknown) =>
					refusal("unknownKind")(error) && (error as RecordError).message.includes("not-a-kind");
				for (let attempt = 0; attempt < 2; attempt++) {
					await assert.rejects(store.add([valid, invalid]), named);
					assert.ok((await store.list(changeset)).every((each) => each.kind !== "not-a-kind"));
				}
				await store.add([valid]);
				assert.deepEqual(ids(await store.list(changeset)), idsOf(valid));
			}),
	},
	{
		name: "add: takes a record of the record limit, and refuses one a byte past it, which never lists",
		run: (fixture) =>
			using(fixture, async (subject) => {
				const store = await subject.open();
				const small = envelope("check", "guardrails", {});
				const past = sized("past", recordLimit + 1);
				assert.equal(Buffer.byteLength(SharedRecord.parse(past, testPayloads).bytes), recordLimit + 1);
				await assert.rejects(store.add([small, past]), refusal("invalidRecord"));
				assert.ok(!ids(await store.list(changeset)).includes(idsOf(past)[0]!));
				const at = sized("at", recordLimit);
				assert.equal(Buffer.byteLength(SharedRecord.parse(at, testPayloads).bytes), recordLimit);
				await store.add([at, small]);
				assert.deepEqual(ids(await store.list(changeset)), idsOf(at, small));
			}),
	},
	{
		name: "list: returns every record whose add returned before it, on any handle, and only its changeset's",
		run: (fixture) =>
			using(fixture, async (subject) => {
				const writer = await subject.open();
				const reader = await subject.open();
				assert.deepEqual(await reader.list(changeset), []);
				const first = envelope("check", "guardrails", {});
				await writer.add([first, envelope("check", "guardrails", {}, other)]);
				assert.deepEqual(ids(await reader.list(changeset)), idsOf(first));
				const second = envelope("round", "r", {});
				await writer.add([second]);
				assert.deepEqual(ids(await reader.list(changeset)), idsOf(first, second));
			}),
	},
	{
		name: "list: fails when the store cannot answer it fresh",
		run: (fixture) =>
			using(fixture, async (subject) => {
				const store = await subject.open();
				await store.add([envelope("check", "guardrails", {})]);
				await subject.cutOff();
				await assert.rejects(store.list(changeset), refusal("unreachable"));
			}),
	},
	{
		name: "readCell: returns the last value a writeCell stored, on any handle",
		run: (fixture) =>
			using(fixture, async (subject) => {
				const writer = await subject.open();
				const reader = await subject.open();
				assert.deepEqual(await reader.readCell(changeset), {});
				assert.equal(await writer.writeCell(changeset, undefined, '"lease A"'), true);
				const first = await reader.readCell(changeset);
				assert.equal(first.value, '"lease A"');
				assert.equal(typeof first.version, "string");
				assert.equal(await writer.writeCell(changeset, first.version, '"lease B"'), true);
				assert.equal((await reader.readCell(changeset)).value, '"lease B"');
				assert.deepEqual(await reader.readCell(other), {});
			}),
	},
	{
		name: "readCell: fails when the store cannot answer it fresh",
		run: (fixture) =>
			using(fixture, async (subject) => {
				const store = await subject.open();
				await store.writeCell(changeset, undefined, '"lease"');
				await subject.cutOff();
				await assert.rejects(store.readCell(changeset), refusal("unreachable"));
			}),
	},
	{
		name: "add and writeCell: fail when the store cannot be reached",
		run: (fixture) =>
			using(fixture, async (subject) => {
				const store = await subject.open();
				await subject.cutOff();
				await assert.rejects(store.add([envelope("check", "guardrails", {})]), refusal("unreachable"));
				await assert.rejects(store.writeCell(changeset, undefined, '"lease"'), refusal("unreachable"));
			}),
	},
	{
		name: "writeCell: succeeds only while the version is still the expected one",
		run: (fixture) =>
			using(fixture, async (subject) => {
				const store = await subject.open();
				assert.equal(await store.writeCell(changeset, "never-written", '"lease A"'), false);
				assert.deepEqual(await store.readCell(changeset), {});
				assert.equal(await store.writeCell(changeset, undefined, '"lease A"'), true);
				const { version } = await store.readCell(changeset);
				assert.equal(await store.writeCell(changeset, undefined, '"lease B"'), false);
				assert.equal(await store.writeCell(changeset, `${version}x`, '"lease B"'), false);
				assert.equal((await store.readCell(changeset)).value, '"lease A"');
				assert.equal(await store.writeCell(changeset, version, '"lease B"'), true);
				assert.equal(await store.writeCell(changeset, version, '"lease C"'), false);
				assert.equal((await store.readCell(changeset)).value, '"lease B"');
			}),
	},
	{
		name: "writeCell: every successful write changes the version, the same value included",
		run: (fixture) =>
			using(fixture, async (subject) => {
				const store = await subject.open();
				await store.writeCell(changeset, undefined, '"same"');
				const first = await store.readCell(changeset);
				assert.equal(await store.writeCell(changeset, first.version, '"same"'), true);
				const second = await store.readCell(changeset);
				assert.equal(second.value, '"same"');
				assert.notEqual(second.version, first.version);
				assert.equal(await store.writeCell(changeset, first.version, '"same"'), false);
			}),
	},
	{
		name: "writeCell: refuses a version whose value went away and came back",
		run: (fixture) =>
			using(fixture, async (subject) => {
				const store = await subject.open();
				await store.writeCell(changeset, undefined, '"A"');
				const stale = await store.readCell(changeset);
				await store.writeCell(changeset, stale.version, '"B"');
				await store.writeCell(changeset, (await store.readCell(changeset)).version, '"A"');
				const back = await store.readCell(changeset);
				assert.equal(back.value, '"A"');
				assert.notEqual(back.version, stale.version);
				assert.equal(await store.writeCell(changeset, stale.version, '"C"'), false);
				assert.equal((await store.readCell(changeset)).value, '"A"');
			}),
	},
	{
		name: "writeCell: of two writers racing from one version, exactly one wins",
		run: (fixture) =>
			using(fixture, async (subject) => {
				const [first, second] = [await subject.open(), await subject.open()];
				const won = await Promise.all([
					first.writeCell(changeset, undefined, '"first"'),
					second.writeCell(changeset, undefined, '"second"'),
				]);
				assert.equal(won.filter(Boolean).length, 1);
				assert.equal((await first.readCell(changeset)).value, won[0] ? '"first"' : '"second"');
			}),
	},
	{
		name: "writeCell: refuses the disposal mark, which only dispose writes",
		run: (fixture) =>
			using(fixture, async (subject) => {
				const store = await subject.open();
				await assert.rejects(store.writeCell(changeset, undefined, disposalMark), refusal("invalidCell"));
				assert.deepEqual(await store.readCell(changeset), {});
				await store.writeCell(changeset, undefined, '"lease"');
				const { version } = await store.readCell(changeset);
				await assert.rejects(store.writeCell(changeset, version, disposalMark), refusal("invalidCell"));
				assert.equal((await store.readCell(changeset)).value, '"lease"');
				await store.add([envelope("check", "guardrails", {})]);
				assert.equal((await store.list(changeset)).length, 1);
			}),
	},
	{
		name: "writeCell: refuses a value no adapter could store unchanged",
		run: (fixture) =>
			using(fixture, async (subject) => {
				const store = await subject.open();
				const lone = `"lease ${String.fromCharCode(0xd800)}"`;
				await assert.rejects(store.writeCell(changeset, undefined, lone), refusal("invalidCell"));
				assert.deepEqual(await store.readCell(changeset), {});
				const pair = `"lease ${String.fromCharCode(0xd83d, 0xde00)}"`;
				assert.equal(await store.writeCell(changeset, undefined, pair), true);
				assert.equal((await store.readCell(changeset)).value, pair);
			}),
	},
	{
		name: "writeCell: refuses a value that is not one JSON value",
		run: (fixture) =>
			using(fixture, async (subject) => {
				const store = await subject.open();
				for (const value of ["lease A", "", '{"lease":1', '"a" "b"'])
					await assert.rejects(store.writeCell(changeset, undefined, value), refusal("invalidCell"));
				assert.equal(await store.writeCell(changeset, undefined, ' {"lease":1} '), true);
				assert.equal((await store.readCell(changeset)).value, ' {"lease":1} ');
			}),
	},
	{
		name: "dispose: marks the cell, removes the records for good, and leaves other changesets",
		run: (fixture) =>
			using(fixture, async (subject) => {
				const store = await subject.open();
				const kept = envelope("check", "guardrails", {}, other);
				await store.add([envelope("check", "guardrails", {}), kept]);
				await store.writeCell(changeset, undefined, '"lease"');
				await store.writeCell(other, undefined, '"lease"');
				await store.dispose(changeset);
				assert.deepEqual(await store.list(changeset), []);
				const cell = await store.readCell(changeset);
				assert.equal(cell.value, disposalMark);
				await assert.rejects(store.add([envelope("check", "late", {})]), refusal("disposed"));
				assert.deepEqual(await store.list(changeset), []);
				await assert.rejects(store.writeCell(changeset, cell.version, '"lease"'), refusal("disposed"));
				await store.dispose(changeset);
				assert.equal((await store.readCell(changeset)).value, disposalMark);
				assert.deepEqual(ids(await store.list(other)), idsOf(kept));
				assert.equal((await store.readCell(other)).value, '"lease"');
			}),
	},
	{
		name: "list and add refuse an entry the store did not write, and write nothing through it",
		run: (fixture) =>
			using(fixture, async (subject) => {
				const store = await subject.open();
				const escaped = await subject.plant(changeset, "check");
				await assert.rejects(store.list(changeset), refusal("unknownFile"));
				await assert.rejects(store.add([envelope("check", "guardrails", {})]), refusal("unknownFile"));
				assert.equal(await escaped(), false);
				const elsewhere = envelope("check", "guardrails", {}, other);
				await store.add([elsewhere]);
				assert.deepEqual(ids(await store.list(other)), idsOf(elsewhere));
			}),
	},
	{
		name: "list returns a record whose envelope holds though this handle's payload check refuses it",
		run: (fixture) =>
			using(fixture, async (subject) => {
				const writer = await subject.open();
				const reader = await subject.open({ ...testPayloads, check: () => "is refused by this reader" });
				const record = envelope("check", "guardrails", {});
				await writer.add([record]);
				assert.deepEqual(ids(await reader.list(changeset)), idsOf(record));
			}),
	},
	{
		name: "add refuses a record this handle's payload check refuses, and never lists it",
		run: (fixture) =>
			using(fixture, async (subject) => {
				const writer = await subject.open({ ...testPayloads, check: () => "is refused by this writer" });
				const reader = await subject.open();
				await assert.rejects(writer.add([envelope("check", "guardrails", {})]), refusal("invalidRecord"));
				assert.deepEqual(await reader.list(changeset), []);
			}),
	},
	{
		name: "every call refuses a changeset name no envelope could hold, and takes a dotted one",
		run: (fixture) =>
			using(fixture, async (subject) => {
				const store = await subject.open();
				for (const outside of ["../outside", "a/b", "a.", "a..b", "A"]) {
					await assert.rejects(store.list(outside), refusal("invalidChangeset"));
					await assert.rejects(store.readCell(outside), refusal("invalidChangeset"));
					await assert.rejects(store.writeCell(outside, undefined, '"lease"'), refusal("invalidChangeset"));
					await assert.rejects(store.dispose(outside), refusal("invalidChangeset"));
				}
				const dotted = "github.melian-agent.pull-399";
				const record = envelope("check", "guardrails", {}, dotted);
				await store.add([record]);
				assert.deepEqual(ids(await store.list(dotted)), idsOf(record));
				assert.equal(await store.writeCell(dotted, undefined, '"lease"'), true);
			}),
	},
];

/** A fixture for the memory adapter: every handle on one `MemoryRecordSpace`. */
export function memoryRecordStoreFixture(): RecordStoreFixture {
	return async () => {
		const space = new MemoryRecordSpace();
		const handles: RecordStore[] = [];
		return {
			open: async (payloads = testPayloads) => {
				const store = new MemoryRecordStore({ space, payloads });
				handles.push(store);
				return store;
			},
			cutOff: async () => space.disconnect(),
			plant: async (name, kind) => {
				space.plant(name, kind);
				return async () => false;
			},
			close: async () => {
				for (const store of handles) await store.close();
			},
		};
	};
}

/**
 * A fixture for the directory adapter: every handle on one temporary directory, which `cutOff` removes, and `plant`
 * links a kind's directory to a second one outside it.
 */
export function directoryRecordStoreFixture(): RecordStoreFixture {
	return async () => {
		const root = await mkdtemp(join(tmpdir(), "melian-records-"));
		const outside = await mkdtemp(join(tmpdir(), "melian-records-outside-"));
		const handles: RecordStore[] = [];
		return {
			open: async (payloads = testPayloads) => {
				const store = await DirectoryRecordStore.open(root, payloads);
				handles.push(store);
				return store;
			},
			cutOff: () => rm(root, { recursive: true, force: true }),
			plant: async (name, kind) => {
				await mkdir(join(root, "changesets", name), { recursive: true });
				await symlink(outside, join(root, "changesets", name, kind));
				return async () => (await readdir(outside)).length > 0;
			},
			close: async () => {
				for (const store of handles) await store.close();
				await rm(root, { recursive: true, force: true });
				await rm(outside, { recursive: true, force: true });
			},
		};
	};
}

/** How {@link keyCoverage} treats a builder's input. */
export type KeyCoverageOptions = {
	/**
	 * Input paths the key must not follow, each as dotted segments with array indices, such as `state.nonce`. A path
	 * covers everything under it. Each must name something in the sample.
	 */
	excluded?: readonly string[];
	/**
	 * A changed value for the leaf at `path`, for a leaf whose default change the builder would refuse, such as a
	 * commit, or one the helper cannot change, such as a class instance. `undefined` keeps the default.
	 */
	vary?: (path: string, value: unknown) => unknown;
};

function plainContainer(value: unknown): value is { [key: string]: unknown } | unknown[] {
	if (Array.isArray(value)) return true;
	if (typeof value !== "object" || value === null) return false;
	const prototype = Object.getPrototypeOf(value);
	return prototype === Object.prototype || prototype === null;
}

function leaves(value: unknown, path: readonly string[], out: (readonly string[])[]): void {
	if (plainContainer(value)) {
		const entries = Object.entries(value);
		if (entries.length > 0) {
			for (const [key, field] of entries) leaves(field, [...path, key], out);
			return;
		}
	}
	out.push(path);
}

function replaced(value: unknown, path: readonly string[], leaf: unknown): unknown {
	if (path.length === 0) return leaf;
	const [head, ...rest] = path;
	const container = value as { [key: string]: unknown } | unknown[];
	const copy: { [key: string]: unknown } | unknown[] = Array.isArray(container) ? [...container] : { ...container };
	(copy as { [key: string]: unknown })[head] = replaced((container as { [key: string]: unknown })[head], rest, leaf);
	return copy;
}

function defaultChange(value: unknown): unknown {
	if (typeof value === "string") return `${value}~`;
	if (typeof value === "number") return value + 1;
	if (typeof value === "boolean") return !value;
	if (value === null) return "~";
	return undefined;
}

function kindOf(value: unknown): string {
	if (Array.isArray(value)) return "an empty list";
	if (plainContainer(value)) return "an empty object";
	if (typeof value === "object" && value !== null) return `a ${value.constructor?.name ?? "class"} instance`;
	return typeof value;
}

/**
 * Checks a request builder against its key, field by field, as [the identity guideline](../../../docs/guidelines/identity.md#tests-a-key-needs)
 * asks: it changes each leaf of `sample` in turn and expects the key to change, unless the leaf is under an
 * `excluded` path, where it expects the key to stay. It returns one line for each leaf that broke that, and for each
 * leaf it could not change, so a test asserts the list is empty. A field the sample leaves out, or an empty list, is
 * a field nobody tests, and the helper reports the empty list; give the sample every optional field.
 */
export function keyCoverage<Input>(
	build: (input: Input) => KeyedRequest<unknown, UnkeyedInput>,
	sample: Input,
	options: KeyCoverageOptions = {},
): string[] {
	const failures: string[] = [];
	const excluded = options.excluded ?? [];
	const base = build(sample).key;
	if (build(sample).key !== base) failures.push("the key differs between two builds of the same input");
	const paths: (readonly string[])[] = [];
	leaves(sample, [], paths);
	const named = paths.map((path) => path.join("."));
	for (const exclusion of excluded) {
		if (!named.some((name) => name === exclusion || name.startsWith(`${exclusion}.`))) {
			failures.push(`${exclusion} is excluded but names nothing in the sample`);
		}
	}
	for (const [index, path] of paths.entries()) {
		const name = named[index];
		const value = path.reduce<unknown>((at, segment) => (at as { [key: string]: unknown })[segment], sample);
		const change = options.vary?.(name, value) ?? defaultChange(value);
		if (change === undefined) {
			failures.push(
				`${name || "the input"} holds ${kindOf(value)}, which the helper cannot change; give vary a value`,
			);
			continue;
		}
		if (Object.is(change, value)) {
			failures.push(`${name || "the input"} was varied to the value it holds`);
			continue;
		}
		let key: string;
		try {
			key = build(replaced(sample, path, change) as Input).key;
		} catch (error) {
			failures.push(
				`${name || "the input"}: the builder refused the changed value (${(error as Error).message}); give vary one it takes`,
			);
			continue;
		}
		const out = excluded.some((exclusion) => name === exclusion || name.startsWith(`${exclusion}.`));
		if (out && key !== base) failures.push(`${name} is excluded, but changing it changed the key`);
		if (!out && key === base) failures.push(`${name} reaches the builder, but changing it left the key alone`);
	}
	return failures;
}

/**
 * The changeset `Changeset.resolve` gives for `base...head`, without its refusal of paths Melian cannot name safely:
 * the revision a store written before the refusal, or a library caller's own, can still hand a reader.
 */
export async function changesetWithUnsafePaths(repoRoot: string, base: string, head: string): Promise<Changeset> {
	const [from, to] = await Promise.all([
		gitOutput(repoRoot, ["merge-base", base, head]),
		gitOutput(repoRoot, ["rev-parse", "--verify", `${head}^{commit}`]),
	]);
	const revision = Revision.from({
		base: from.trim(),
		head: to.trim(),
		files: await diff(repoRoot, from.trim(), to.trim()),
	});
	return Changeset.from({
		kind: "range",
		id: "range-unsafe-paths",
		repoRoot,
		spec: parseRangeSpec(`${base}...${head}`),
		revision: revision.toJSON(),
	});
}
