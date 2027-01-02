import {
	accountPayloadSchema,
	canonicalJson,
	checkPayloadSchema,
	dismissalPayloadSchema,
	dismissalPayloadV3Schema,
	Finding,
	keptProbesBytes,
	legacyAccountPayloadSchema,
	legacyDismissalPayloadSchema,
	lensPayloadSchema,
	RecordError,
	type RecordJson,
	reviewPayloads,
	SharedRecord,
	telemetryPayloadSchema,
	triagePayloadSchema,
	verificationPayloadSchema,
	walkthroughPayloadSchema,
	withheld,
} from "@melian-agent/core";
import type { TSchema } from "typebox";
import { describe, expect, it } from "vitest";

// A refusal is printed to a terminal and kept in a store, so it names where a record went wrong and never repeats what
// the record wrote: a terminal escape or a bidi control in a record must not reach either. The sentinel is built from
// char codes so a formatter cannot turn an escape into the character it names.
const terminalEscape = String.fromCharCode(0x1b);
const override = String.fromCharCode(0x202e);
const marker = "record-text-548";
const sentinel = `${terminalEscape}[31m${marker}${override}`;

const head = "b".repeat(40);
const revision = `${"a".repeat(40)}..${head}`;
const lensVersion = "0123456789ab";
const verifierVersion = "0123456789abcdef";
const findingId = "0123456789abcdef";
const otherId = "fedcba9876543210";
const hash = (digit: string) => digit.repeat(64);
const snapshotId = `sha256:${hash("e")}`;

function finding(check: string, version: string | undefined): RecordJson {
	return Finding.create({
		rule: "unsafe",
		message: "Unsafe input",
		file: "src/run.ts",
		startLine: 7,
		snippet: "run(input)",
		occurrence: 0,
		severity: "P1",
		cause: "introduced",
		source: { check, version },
		explanation: { what: "Unsafe input", whyHere: "New input", whatToDo: "Validate it" },
	}).toJSON() as unknown as RecordJson;
}

const blob = { mode: "100644", oid: "d".repeat(40) };
const budgetEnded = { budget: "tokens", limit: 10, tokens: 11, tools: 2 };
const coverage = { graph: hash("4"), review: hash("5"), test: hash("6") };
const lineage = {
	model: "openai/terra",
	thinking: { level: "low", wanted: "unset", by: "melian.local.yaml" },
	wanted: "anthropic/opus",
	by: "melian.local.yaml",
	moved: { by: "melian.yaml", from: "anthropic/opus", to: "openai/terra" },
	outside: false,
};
const decided = (name: string, version: string | null, level: string | null) => ({
	name,
	status: "ended",
	reason: withheld,
	error: "timeout",
	version,
	level,
	budgetEnded,
	caveats: [withheld],
	coverage,
	lineage,
});
const filled = (name: string, version: string | null) => ({
	name,
	status: "failed",
	reason: "timeout",
	error: withheld,
	version,
	level: null,
	budgetEnded,
	caveats: [withheld],
	coverage,
	lineage,
});
const snapshot = {
	commit: head,
	snapshotId,
	receipt: JSON.stringify({ format_version: 1, snapshot_id: snapshotId, enola_version: "0.4.0" }),
	cacheKey: hash("f"),
	coverage,
};
const verification = {
	verdict: "confirmed",
	reason: "It is reachable",
	correction: "It is reachable from the handler",
	answers: { code: "yes", guard: "no", base: "no" },
	evidence: [{ file: "src/run.ts", startLine: 7, endLine: 8, role: "cause", revision: "head", snippet: "run(input)" }],
	lowered: { from: "P1", to: "P2", reason: "Behind a flag" },
	matches: { [otherId]: "same" },
	executor: "llm",
	model: "anthropic/opus",
	version: verifierVersion,
};
const lens = (outcome: RecordJson) => ({
	v: 1,
	name: "security",
	version: lensVersion,
	level: "careful",
	probe: false,
	outcome,
	sightings: [finding("lens.security", `${lensVersion}@careful`)],
	delivery: null,
	check: decided("lens.security", lensVersion, "careful"),
});
// A version 4 lens record, whose sightings each state the entries of the files they cite.
const lensV4 = (outcome: RecordJson, seen = finding("lens.security", `${lensVersion}@careful`)) => ({
	...lens(outcome),
	v: 4,
	sightings: [{ finding: seen, cited: [{ path: "src/run.ts", base: blob, head: blob }] }],
	delivery: {
		coverageVersion: 1,
		mergeBases: 1,
		shown: [
			{ path: "src/a.ts", base: null, head: blob, rows: hash("7"), whole: false, policy: null },
			{ path: "src/run.ts", base: blob, head: blob, rows: hash("8"), whole: true, policy: hash("9") },
		],
	},
	check: null,
});
const accountFields = {
	checks: ["lens.security", "static.biome"],
	records: [hash("1"), hash("2")],
	filled: [filled("static.biome", "2.0.0"), filled("static.tsc", "5.0.0")],
	allowSkip: ["static.biome", "static.tsc"],
	producers: [
		{ check: "lens.security", version: `${lensVersion}@careful`, ids: [findingId, otherId] },
		{ check: "static.biome", version: "2.0.0", ids: null },
	],
};

// One payload of each shape a kind takes, as Melian writes it, filled so that between them they hold every string
// field each kind's schema has; the test below fails when a schema gains a string field no sample holds.
const payloads: readonly [string, RecordJson][] = [
	[
		"check",
		{
			v: 1,
			result: {
				name: "static.biome",
				status: "ran",
				version: "2.0.0",
				findings: 1,
				notes: [],
				snapshots: [snapshot],
			},
			sightings: [finding("static.biome", "2.0.0")],
		},
	],
	[
		"check",
		{
			v: 1,
			result: {
				name: "static.mutation",
				status: "provisional",
				version: "unavailable",
				findings: 0,
				notes: [],
				reason: withheld,
			},
			sightings: [],
		},
	],
	[
		"check",
		{
			v: 1,
			result: { name: "static.mutation", status: "skipped", reason: "timeout", cause: "timeout" },
			sightings: [],
		},
	],
	[
		"check",
		{
			v: 1,
			result: { name: "static.tsc", status: "failed", reason: "unexpected", error: withheld },
			sightings: [],
		},
	],
	[
		"lens",
		lens({
			status: "done",
			model: "openai/sol",
			budgetEnded,
			capped: 1,
			escalation: {
				trigger: { kind: "severity", severity: "P1" },
				to: "anthropic/opus",
				carried: [findingId],
				kept: [findingId, otherId],
				refuted: [otherId],
			},
			usage: { models: ["openai/sol", "anthropic/opus"], tokens: 12, costMicros: 13 },
		}),
	],
	["lens", lens({ status: "unanswered", reason: withheld })],
	[
		"lens",
		{
			...lensV4({ status: "unanswered", reason: withheld }),
			probe: true,
			sightings: [
				{
					...lensV4({ status: "unanswered", reason: withheld }).sightings[0]!,
					probes: [
						{
							attack: { target: "load()", reason: "it reads any path", passing: "held", failing: "LEAK" },
							script: "process.exit(1);\n",
							files: [{ path: "note.txt", text: "a\n" }],
							exit: 1,
						},
					],
				},
			],
		} as RecordJson,
	],
	["lens", lensV4({ status: "unanswered", reason: withheld })],
	["lens", lens({ status: "exhausted", tried: ["anthropic/opus", "openai/sol"], reason: "aborted" })],
	[
		"verification",
		{
			v: 1,
			claims: [
				{ id: findingId, source: { check: "static.biome", version: "2.0.0" }, verification },
				{ id: otherId, source: { check: "lens.security", version: `${lensVersion}@careful` }, verification },
			],
			dismissals: [
				{ finding: otherId, record: hash("3") },
				{ finding: findingId, record: hash("4") },
			],
			outcomes: [
				{ candidate: "1111111111111111", outcome: { status: "done", model: "anthropic/opus" } },
				{ candidate: "2222222222222222", outcome: { status: "ended", budgetEnded } },
				{ candidate: "3333333333333333", outcome: { status: "unanswered", reason: withheld } },
			],
			check: decided("verifier", verifierVersion, null),
		},
	],
	[
		"verification",
		{
			v: 5,
			claims: [
				{
					id: findingId,
					source: { check: "lens.security", version: `${lensVersion}@careful` },
					verification: { ...verification, choice: "none" },
					cited: [
						{ path: "src/a.ts", base: { mode: "100644", oid: "a".repeat(40) }, head: null },
						{ path: "src/b.ts", base: null, head: { mode: "100755", oid: "b".repeat(64) } },
					],
				},
			],
			dismissals: [
				{ finding: otherId, record: hash("3") },
				{ finding: findingId, record: hash("4") },
			],
			outcomes: [
				{
					candidate: findingId,
					members: [findingId, otherId].sort(),
					outcome: { status: "done", model: "anthropic/opus" },
				},
			],
			check: null,
		},
	],
	[
		"walkthrough",
		{
			v: 1,
			route: "openai/sol",
			summary: "Adds a check",
			files: [
				{ path: "src/a.ts", summary: "The check" },
				{ path: "src/b.ts", summary: "Its caller" },
			],
			diagram: "a --> b",
			note: "Read a first",
		},
	],
	[
		"triage",
		{
			v: 1,
			decision: {
				questionSet: { name: "triage", version: "1" },
				decider: "model",
				calibrated: false,
				model: "openai/terra",
				answers: [
					{ question: "risk", distribution: { low: 250_000, high: 750_000 }, chosen: "high" },
					{ question: "size", distribution: { small: 1_000_000 }, chosen: "small" },
				],
			},
			failure: withheld,
			inputCut: false,
		},
	],
	[
		"telemetry",
		{
			v: 1,
			durationMs: 10,
			stages: [
				{
					name: "lens.security",
					level: "careful",
					models: ["anthropic/opus", "openai/sol"],
					durationMs: 10,
					tokens: 11,
					cacheRead: 0,
					costMicros: 12,
					outcome: "completed",
					tools: 2,
					limits: { tokens: 10, tools: null },
					ended: "tokens",
					usageIncomplete: false,
				},
				{
					name: "lens.tests",
					level: null,
					models: [],
					durationMs: null,
					tokens: null,
					cacheRead: null,
					costMicros: null,
					outcome: "faulted",
					tools: null,
					limits: null,
					ended: null,
					usageIncomplete: true,
				},
			],
		},
	],
	[
		"dismissal",
		{
			v: 1,
			by: "maintainer",
			reason: "Not a defect",
			at: "2026-11-15T00:00:00.000Z",
			severity: "P1",
			sighting: { revision, finding: finding("lens.security", `${lensVersion}@careful`) },
			head,
			rounds: [hash("1"), hash("2")],
			frontier: [hash("1"), hash("2")],
			trigger: {
				hash: hash("7"),
				proof: [
					{ file: "src/a.ts", hash: hash("8") },
					{ file: "src/b.ts", hash: hash("9") },
				],
			},
		},
	],
	[
		"dismissal",
		{
			v: 2,
			by: "maintainer",
			reason: "Handled by the guard",
			at: "2026-11-15T00:00:00.000Z",
			severity: "P1",
			sighting: { revision, finding: finding("lens.security", `${lensVersion}@careful`) },
			head,
			rounds: [hash("1"), hash("2")],
			frontier: [hash("1"), hash("2")],
			trigger: { hash: hash("7"), proof: [{ file: "src/a.ts", hash: hash("8") }] },
			kind: "mitigated-elsewhere",
			mitigatedBy: ["lib/guard.ts", "src/check.ts"],
			cited: [{ path: "src/run.ts", base: blob, head: blob }],
			mitigating: [
				{ path: "lib/guard.ts", base: blob, head: blob },
				{ path: "src/check.ts", base: null, head: blob },
			],
		},
	],
	[
		"dismissal",
		{
			v: 3,
			by: "maintainer",
			reason: "Handled by the guard",
			at: "2026-12-25T00:00:00.000Z",
			kind: "mitigated-elsewhere",
			mitigatedBy: ["lib/guard.ts", "src/check.ts"],
			revision,
			sightings: [
				{ round: hash("1"), record: hash("3"), finding: hash("5") },
				{ round: hash("1"), record: hash("3"), finding: hash("6") },
				{ round: hash("1"), record: hash("4"), finding: hash("5") },
				{ round: hash("2"), record: hash("3"), finding: hash("5") },
			],
		},
	],
	[
		"dismissal",
		{
			v: 3,
			by: "maintainer",
			reason: "I read it",
			at: "2027-01-02T00:00:00.000Z",
			kind: "vouched",
			mitigatedBy: null,
			revision,
			sightings: [{ round: hash("1"), record: hash("3"), finding: hash("5") }],
			vouched: {
				planted: [{ path: "notes.md", side: "base", startLine: 4, endLine: 4 }],
				shown: [{ path: "notes.md", side: "base", startLine: 1, endLine: 7 }],
			},
		},
	],
	[
		"dismissal",
		{
			v: 2,
			by: "maintainer",
			reason: "Not reachable",
			at: "2026-11-15T00:00:00.000Z",
			severity: "P1",
			sighting: { revision, finding: finding("lens.security", `${lensVersion}@careful`) },
			head,
			rounds: [hash("1")],
			frontier: [hash("1")],
			trigger: { hash: hash("7"), proof: [{ file: "src/a.ts", hash: hash("8") }] },
			kind: "false-positive",
			mitigatedBy: null,
			cited: [{ path: "src/run.ts", base: null, head: blob }],
			mitigating: [],
		},
	],
	[
		"account",
		{
			v: 2,
			...accountFields,
			filled: [filled("lens.design", lensVersion), filled("lens.security", lensVersion)],
			resolutionPolicy: "2:0123456789abcdef",
		},
	],
	["account", { v: 1, ...accountFields }],
	[
		"round",
		{
			read: [
				{ kind: "check", key: hash("5"), id: hash("1") },
				{ kind: "lens", key: hash("6"), id: hash("2") },
			],
			walkthrough: { key: hash("7"), id: hash("3") },
			replaces: [hash("1"), hash("2")],
			before: [hash("3"), hash("4")],
		},
	],
];

// A sighting whose producer is the sentinel, so a refusal that names the producer it expected or found is caught.
const sighted: readonly [string, RecordJson][] = [
	[
		"check",
		{
			v: 1,
			result: { name: "static.biome", status: "ran", version: "2.0.0", findings: 1, notes: [], snapshots: null },
			sightings: [finding(sentinel, "2.0.0")],
		},
	],
	[
		"check",
		{
			v: 1,
			result: { name: "static.biome", status: "ran", version: "2.0.0", findings: 1, notes: [], snapshots: null },
			sightings: [finding("static.biome", sentinel)],
		},
	],
	["lens", { ...(lens({ status: "unanswered", reason: withheld }) as object), sightings: [finding(sentinel, "1")] }],
	["lens", lensV4({ status: "unanswered", reason: withheld }, finding(sentinel, "1"))],
];

const schemas: Record<string, TSchema> = {
	check: checkPayloadSchema,
	lens: lensPayloadSchema,
	verification: verificationPayloadSchema,
	walkthrough: walkthroughPayloadSchema,
	triage: triagePayloadSchema,
	telemetry: telemetryPayloadSchema,
	dismissal: dismissalPayloadSchema,
	"dismissal v1": legacyDismissalPayloadSchema,
	"dismissal v3": dismissalPayloadV3Schema,
	account: accountPayloadSchema,
	"account v1": legacyAccountPayloadSchema,
};

type Path = readonly (string | number)[];

// Every path at which `schema` takes free string text, an array's item and a map's value written `*`. A literal is a
// value Melian names, not text, and an unknown value is a finding, which `Finding.parse` checks.
function stringFields(schema: TSchema, at = ""): string[] {
	const node = schema as {
		type?: string;
		const?: unknown;
		anyOf?: TSchema[];
		properties?: Record<string, TSchema>;
		items?: TSchema;
		maxItems?: number;
		patternProperties?: Record<string, TSchema>;
	};
	if (node.anyOf !== undefined) return node.anyOf.flatMap((each) => stringFields(each, at));
	if (node.type === "string" && node.const === undefined) return [at];
	if (node.properties !== undefined)
		return Object.entries(node.properties).flatMap(([key, each]) => stringFields(each, `${at}/${key}`));
	// A list that may hold no item, as a check's notes, holds no text.
	if (node.items !== undefined) return node.maxItems === 0 ? [] : stringFields(node.items, `${at}/*`);
	if (node.patternProperties !== undefined)
		return Object.values(node.patternProperties).flatMap((each) => stringFields(each, `${at}/*`));
	return [];
}

// Every string in `value`, outside a sighting's finding, by path.
function strings(value: RecordJson, at: Path = []): Path[] {
	if (typeof value === "string") return [at];
	if (typeof value !== "object" || value === null) return [];
	return Object.entries(value).flatMap(([key, each]) =>
		strings(each as RecordJson, [...at, Array.isArray(value) ? Number(key) : key]),
	);
}

function arrays(value: RecordJson, at: Path = []): Path[] {
	if (typeof value !== "object" || value === null) return [];
	const own = Array.isArray(value) && value.length > 0 ? [at] : [];
	return [
		...own,
		...Object.entries(value).flatMap(([key, each]) =>
			arrays(each as RecordJson, [...at, Array.isArray(value) ? Number(key) : key]),
		),
	];
}

function objectKeys(value: RecordJson, at: Path = []): Path[] {
	if (typeof value !== "object" || value === null) return [];
	return Object.entries(value).flatMap(([key, each]) => {
		const path = [...at, Array.isArray(value) ? Number(key) : key];
		return [...(Array.isArray(value) ? [] : [path]), ...objectKeys(each as RecordJson, path)];
	});
}

const pattern = (path: Path) => path.map((segment) => (typeof segment === "number" ? "*" : segment));

function edit(
	value: RecordJson,
	path: Path,
	change: (parent: Record<string | number, RecordJson>, key: string | number) => void,
) {
	const copy = structuredClone(value);
	let parent = copy as Record<string | number, RecordJson>;
	for (const segment of path.slice(0, -1)) parent = parent[segment] as Record<string | number, RecordJson>;
	change(parent, path.at(-1) as string | number);
	return copy;
}

const put = (value: RecordJson, path: Path, replacement: RecordJson) =>
	edit(value, path, (parent, key) => {
		parent[key] = replacement;
	});

const envelope = (kind: string, payload: RecordJson): RecordJson => ({
	v: 1,
	changeset: hash("c"),
	...(kind === "dismissal" ? {} : { revision }),
	kind,
	key: kind === "dismissal" ? findingId : hash("d"),
	payload,
});

function refusal(record: RecordJson): string | undefined {
	try {
		SharedRecord.parse(record, reviewPayloads);
		return undefined;
	} catch (error) {
		if (error instanceof RecordError) return error.message;
		throw error;
	}
}

// Each record with the sentinel in one string or one key, alone, beside one other string that is wrong, or beside an
// array out of order or holding one item twice, so each refusal a record can reach is reached with the sentinel in it.
function variants(record: RecordJson): RecordJson[] {
	const texts = strings(record);
	const lists = arrays(record);
	return [
		...objectKeys(record).map((path) =>
			edit(record, path, (parent, key) => {
				parent[sentinel] = parent[key] as RecordJson;
				delete parent[key];
			}),
		),
		...texts.flatMap((path) => {
			const marked = put(record, path, sentinel);
			return [
				marked,
				...texts.filter((other) => other.join("/") !== path.join("/")).map((other) => put(marked, other, "x")),
				...lists.flatMap((list) => [
					edit(marked, list, (parent, key) => {
						(parent[key] as RecordJson[]).reverse();
					}),
					edit(marked, list, (parent, key) => {
						const items = parent[key] as RecordJson[];
						items.push(structuredClone(items[0] as RecordJson));
					}),
				]),
			];
		}),
	];
}

// Every refusal the records below reached, so the last test can show the sentinel reached each that once named it.
const reached = new Set<string>();

describe("a shared record's refusal", () => {
	it.each(payloads)("accepts the %s sample %#", (kind, payload) => {
		expect(refusal(envelope(kind, payload))).toBeUndefined();
	});

	it.each(Object.entries(schemas))("has a sample holding each string field of the %s schema", (name, schema) => {
		const [kind, version] = name.split(" v");
		const held = new Set(
			payloads
				.filter(
					([each, payload]) =>
						each === kind && (version === undefined || (payload as { v: number }).v === Number(version)),
				)
				.filter(([, payload]) => (name !== "account" && name !== "dismissal") || (payload as { v: number }).v === 2)
				.flatMap(([, payload]) => strings(payload).map((path) => `/${pattern(path).join("/")}`)),
		);
		expect(stringFields(schema).filter((field) => !held.has(field))).toEqual([]);
	});

	// A kind is dot-joined segments of [a-z0-9-], so the one refusal that names a record's kind, of an unknown kind,
	// repeats only those characters, and the sentinel's terminalEscape fails the pattern before it.
	// A verification record has the most variants, and took past five seconds on a loaded runner on main too.
	it.each([...payloads, ...sighted])(
		"repeats no text from a %s record %#",
		(kind, payload) => {
			for (const record of [...variants(envelope(kind, payload)), ...[envelope(kind, payload)]]) {
				const refused = refusal(record) ?? "";
				reached.add(refused);
				expect(refused).not.toContain(marker);
				expect(refused).not.toContain(terminalEscape);
				expect(refused).not.toContain(override);
			}
		},
		30_000,
	);

	it("reaches the refusals that once named a producer, with the sentinel in the record", () => {
		expect([...reached]).toEqual(
			expect.arrayContaining([
				expect.stringMatching(/from another producer/),
				expect.stringMatching(/that is not one Melian writes/),
				expect.stringMatching(/holds the check of another lens/),
				expect.stringMatching(/keeps the findings at /),
			]),
		);
	});
});

const [, mitigatedSample] = payloads.find(
	([kind, payload]) => kind === "dismissal" && (payload as { v: number }).v === 2,
) as [string, { [key: string]: RecordJson }];
const payloadRefused = "a dismissal record's payload ";
const onlyIfMitigated = `${payloadRefused}names the files that mitigate its finding if and only if it was dismissed as mitigated elsewhere`;
const otherMitigating = `${payloadRefused}states the entries of other files than those that mitigate its finding`;
const otherCited = `${payloadRefused}states the entries of other files than those its sighting cites`;
const noFile = `${payloadRefused}states a file that mitigates its finding that is no file at its head`;
const reportsUnordered = `${payloadRefused}lists the reports it answers out of order, or one twice`;
const tree = (path: string, mode = "100644", oid = "d".repeat(40)) => ({ path, base: null, head: { mode, oid } });

describe("a version 2 dismissal record's refusal", () => {
	it.each([
		[
			"a tree entry of a mode git does not write",
			{ cited: [tree("src/run.ts", "100600")] },
			`${payloadRefused}does not match its schema at /cited/0/head/mode: must match pattern "^(?:040000|100644|100755|120000|160000)$"`,
		],
		[
			"a tree entry whose object is no object ID",
			{ cited: [tree("src/run.ts", "100644", "d".repeat(39))] },
			`${payloadRefused}does not match its schema at /cited/0/head/oid: must match pattern "^(?:[0-9a-f]{40}|[0-9a-f]{64})$"`,
		],
		[
			"an empty list of mitigating files",
			{ mitigatedBy: [], mitigating: [] },
			`${payloadRefused}does not match its schema at /mitigatedBy: must not have fewer than 1 items`,
		],
		[
			"no entry of a file its sighting cites",
			{ cited: [] },
			`${payloadRefused}does not match its schema at /cited: must not have fewer than 1 items`,
		],
		["mitigating files for a false positive", { kind: "false-positive" }, onlyIfMitigated],
		["no mitigating files for a finding mitigated elsewhere", { mitigatedBy: null, mitigating: [] }, onlyIfMitigated],
		[
			"mitigating files out of order",
			{ mitigatedBy: ["src/check.ts", "lib/guard.ts"], mitigating: [tree("src/check.ts"), tree("lib/guard.ts")] },
			`${payloadRefused}lists the files that mitigate its finding out of order, or one twice`,
		],
		["the entries of one mitigating file fewer", { mitigating: [tree("lib/guard.ts")] }, otherMitigating],
		[
			"the entries of another mitigating file",
			{ mitigating: [tree("lib/guard.ts"), tree("src/other.ts")] },
			otherMitigating,
		],
		[
			"a mitigating file with no entry at its head",
			{ mitigating: [tree("lib/guard.ts"), { path: "src/check.ts", base: null, head: null }] },
			noFile,
		],
		[
			"a mitigating file that is a directory at its head",
			{ mitigating: [tree("lib/guard.ts"), tree("src/check.ts", "040000")] },
			noFile,
		],
		["the entries of one cited file more", { cited: [tree("src/run.ts"), tree("src/zz.ts")] }, otherCited],
		["the entries of another cited file", { cited: [tree("src/other.ts")] }, otherCited],
		[
			"a sighting by a lens level Melian does not write",
			{ sighting: { revision, finding: finding("lens.security", `${lensVersion}@reckless`) } },
			`${payloadRefused}names a version at /sighting/finding/properties/source/version that is not one Melian writes`,
		],
	])("refuses a record holding %s", (_, change, message) => {
		expect(refusal(envelope("dismissal", { ...mitigatedSample, ...change } as RecordJson))).toBe(message);
	});
});

const [, namingSample] = payloads.find(
	([kind, payload]) => kind === "dismissal" && (payload as { v: number }).v === 3,
) as [string, { sightings: Record<string, string>[] } & { [key: string]: RecordJson }];
const schemaRefused = `${payloadRefused}does not match its schema at `;

const onlyIfVouched = `${payloadRefused}names the lines a person was shown if and only if they vouched for its revision`;
const shownLines = { path: "a.ts", side: "base", startLine: 1, endLine: 4 };

describe("a version 3 dismissal record's refusal", () => {
	it("takes one that vouches, with the lines it showed", () => {
		const vouched = { planted: [{ ...shownLines, startLine: 4 }], shown: [shownLines] };
		const payload = { ...namingSample, kind: "vouched", mitigatedBy: null, vouched };
		expect(SharedRecord.parse(envelope("dismissal", payload as RecordJson), reviewPayloads).payload).toEqual(payload);
	});

	const [first, second] = namingSample.sightings as [Record<string, string>, Record<string, string>];
	it.each([
		["no report", { sightings: [] }, `${schemaRefused}/sightings: must not have fewer than 1 items`],
		[
			"a report named by more than its round, record and hash",
			{ sightings: [{ ...first, line: 7 }] },
			`${schemaRefused}/sightings/0/*: schema is false`,
		],
		["no revision", { revision: undefined }, `${schemaRefused}(top level): must have required properties revision`],

		[
			"a revision of one commit",
			{ revision: head },
			`${schemaRefused}/revision: must match pattern "^(?:[0-9a-f]{40}|[0-9a-f]{64})\\.\\.(?:[0-9a-f]{40}|[0-9a-f]{64})$"`,
		],
		["a copy of the finding", { severity: "P1" }, `${schemaRefused}/*: schema is false`],
		[
			"a time Melian does not stamp",
			{ at: "2026-12-25" },
			`${payloadRefused}holds an \`at\` that is not a time as Melian stamps one`,
		],
		["mitigating files for a false positive", { kind: "false-positive" }, onlyIfMitigated],
		[
			"an empty list of mitigating files",
			{ mitigatedBy: [] },
			`${schemaRefused}/mitigatedBy: must not have fewer than 1 items`,
		],
		["no mitigating files for a finding mitigated elsewhere", { mitigatedBy: null }, onlyIfMitigated],
		[
			"mitigating files out of order",
			{ mitigatedBy: ["src/check.ts", "lib/guard.ts"] },
			`${payloadRefused}lists the files that mitigate its finding out of order, or one twice`,
		],
		["no lines shown to a person who vouches", { kind: "vouched", mitigatedBy: null }, onlyIfVouched],
		["lines shown for another kind", { vouched: { planted: [], shown: [] } }, onlyIfVouched],
		[
			"a line before the first",
			{ kind: "vouched", mitigatedBy: null, vouched: { planted: [], shown: [{ ...shownLines, startLine: 0 }] } },
			`${schemaRefused}/vouched/shown/0/startLine: must be >= 1`,
		],
		["no reports", { sightings: [] }, `${schemaRefused}/sightings: must not have fewer than 1 items`],
		["its reports out of order", { sightings: [second, first] }, reportsUnordered],
		["one report twice", { sightings: [first, first] }, reportsUnordered],
	])("refuses a record holding %s", (_, change, message) => {
		const payload = { ...namingSample, ...change } as Record<string, unknown>;
		for (const [field, value] of Object.entries(change)) if (value === undefined) delete payload[field];
		expect(refusal(envelope("dismissal", payload as RecordJson))).toBe(message);
	});
});

const [, lensSample] = payloads.find(
	([kind, payload]) => kind === "lens" && (payload as { v: number }).v === 4 && !(payload as { probe: boolean }).probe,
) as [string, { sightings: { finding: RecordJson; cited: RecordJson[] }[] }];
const lensRefused = "a lens record's payload ";
const otherLensCited = `${lensRefused}states the entries of other files at /sightings/0/cited than those its sighting cites`;

describe("a version 4 lens record's refusal", () => {
	const { finding: seen } = lensSample.sightings[0]!;
	it.each([
		["no entry of the file its sighting cites", [], otherLensCited],
		["the entries of one cited file more", [tree("src/run.ts"), tree("src/zz.ts")], otherLensCited],
		["the entries of another cited file", [tree("src/other.ts")], otherLensCited],
		[
			"a tree entry whose object is no object ID",
			[tree("src/run.ts", "100644", "d".repeat(39))],
			`${lensRefused}does not match its schema at /sightings/0/cited/0/head/oid: must match pattern "^(?:[0-9a-f]{40}|[0-9a-f]{64})$"`,
		],
	])("refuses a record whose sighting states %s", (_, cited, message) => {
		expect(refusal(envelope("lens", { ...lensSample, sightings: [{ finding: seen, cited }] } as RecordJson))).toBe(
			message,
		);
	});

	describe("the probes that proved a sighting", () => {
		const attack = { target: "load()", reason: "it reads any path", passing: "held", failing: "LEAK" };
		const kept = { attack, script: "process.exit(1);\n", files: [{ path: "note.txt", text: "a\n" }], exit: 1 };
		const holding = (probe: unknown, version = `${lensVersion}@careful`, probes = true, others: unknown[] = []) =>
			refusal(
				envelope("lens", {
					...lensSample,
					probe: probes,
					sightings: [
						{
							...lensSample.sightings[0]!,
							finding: finding("lens.security", version),
							probes: [probe, ...others],
						},
					],
				} as RecordJson),
			);

		it("are taken from a run that probes", () => {
			expect(holding(kept)).toBeUndefined();
			expect(holding({ ...kept, files: [] })).toBeUndefined();
			expect(holding({ ...kept, exit: 255 })).toBeUndefined();
		});

		it("are left out rather than listed empty", () => {
			const { sightings } = lensSample as unknown as { sightings: Record<string, unknown>[] };
			const empty = { ...lensSample, probe: true, sightings: [{ ...sightings[0]!, probes: [] }] };
			expect(refusal(envelope("lens", empty as unknown as RecordJson))).toMatch(
				/does not match its schema at \/sightings\/0\/probes/,
			);
		});

		it("are refused from a run that does not, and beside a planner's sighting", () => {
			const refused = `${lensRefused}holds probes at /sightings/0/probes that its producer did not run`;
			expect(holding(kept, `${lensVersion}@careful`, false)).toBe(refused);
			expect(holding(kept, `${lensVersion}@careful@planner`)).toBe(refused);
		});

		it("are refused past the bytes a record keeps of them, or with text shaped like a token", () => {
			const unkept = `${lensRefused}holds probes at /sightings/0/probes of more than ${keptProbesBytes} bytes, or with text shaped like a token`;
			const room = keptProbesBytes - Buffer.byteLength(canonicalJson([{ ...kept, script: "" }]));
			expect(holding({ ...kept, script: "x".repeat(room) })).toBeUndefined();
			expect(holding({ ...kept, script: "x".repeat(room + 1) })).toBe(unkept);
			// Together, and not each: fails once the bound is asked of every probe alone.
			const half = { ...kept, script: "x".repeat(9000) };
			const rest = keptProbesBytes - Buffer.byteLength(canonicalJson([half, { ...kept, script: "" }]));
			const two = (bytes: number) => holding(half, undefined, undefined, [{ ...kept, script: "x".repeat(bytes) }]);
			expect([two(rest), two(rest + 1)]).toEqual([undefined, unkept]);
			// Bytes, not characters: each of these is three.
			expect(holding({ ...kept, script: "\u2713".repeat(Math.floor(room / 3) + 1) })).toBe(unkept);
			// Built here, so no literal in this repository has the shape.
			const token = `ghp_${"a".repeat(36)}`;
			expect(holding({ ...kept, script: token })).toBe(unkept);
			for (const longer of ["aaaa", "_suffix"]) expect(holding({ ...kept, script: token + longer })).toBe(unkept);
			// JSON writes each as a backslash and a letter or a digit, and a script can write one the same way.
			for (const before of ["\n", "\t", "\u0001", "\\n"])
				expect(holding({ ...kept, script: `x${before}${token}` }), JSON.stringify(before)).toBe(unkept);
			expect(holding({ ...kept, files: [{ path: "a", text: token }] })).toBe(unkept);
			expect(holding({ ...kept, attack: { ...attack, reason: token } })).toBe(unkept);
		});

		it.each([
			["what it printed", { ...kept, output: "LEAK" }],
			["no script", { attack, files: [], exit: 1 }],
			["an exit that shows no failure", { ...kept, exit: 0 }],
			["an exit no process has", { ...kept, exit: 256 }],
			["an attack that does not say what a pass shows", { ...kept, attack: { ...attack, passing: undefined } }],
		])("are refused with %s", (_, probe) => {
			expect(holding(JSON.parse(JSON.stringify(probe)))).toMatch(/does not match its schema at \/sightings\/0/);
		});
	});

	it("refuses a sighting by another lens", () => {
		const other = finding("lens.contracts", `${lensVersion}@careful`);
		expect(
			refusal(
				envelope("lens", {
					...lensSample,
					sightings: [{ ...lensSample.sightings[0]!, finding: other }],
				} as RecordJson),
			),
		).toBe(`${lensRefused}holds a sighting at /sightings/0 from another producer than the record's`);
	});

	it("refuses a sighting whose finding does not parse, naming where its finding is", () => {
		expect(
			refusal(
				envelope("lens", {
					...lensSample,
					sightings: [{ ...lensSample.sightings[0]!, finding: {} }],
				} as RecordJson),
			),
		).toMatch(/ at \/sightings\/0\/finding\b/);
	});

	it.each([
		["out of path order", (shown: RecordJson[]) => [...shown].reverse()],
		["one twice", (shown: RecordJson[]) => [shown[0]!, shown[0]!]],
	])("refuses a record listing the files it was shown %s", (_, list) => {
		const delivery = (lensSample as unknown as { delivery: { shown: RecordJson[] } }).delivery;
		expect(
			refusal(
				envelope("lens", { ...lensSample, delivery: { ...delivery, shown: list(delivery.shown) } } as RecordJson),
			),
		).toBe(`${lensRefused}lists the files it was shown at /delivery/shown out of path order, or one twice`);
	});

	it("takes a record that could not name what its run was shown", () => {
		expect(refusal(envelope("lens", { ...lensSample, delivery: null } as RecordJson))).toBeUndefined();
	});

	it.each(["rows", "policy"])("takes a shown file's %s only as a sha256", (field) => {
		const delivery = (lensSample as unknown as { delivery: { shown: Record<string, unknown>[] } }).delivery;
		const at = (value: string) =>
			refusal(
				envelope("lens", {
					...lensSample,
					delivery: { ...delivery, shown: [delivery.shown[0], { ...delivery.shown[1], [field]: value }] },
				} as RecordJson),
			);
		expect(at(hash("c"))).toBeUndefined();
		for (const value of ["not-a-hash", "c".repeat(63), "c".repeat(65), "C".repeat(64)])
			expect(at(value)).toMatch(
				new RegExp(`^a lens record's payload does not match its schema at /delivery/shown/1/${field}\\b`),
			);
	});

	it("takes coverage version 1 and refuses 0", () => {
		const delivery = (lensSample as unknown as { delivery: Record<string, unknown> }).delivery;
		const at = (coverageVersion: number) =>
			refusal(envelope("lens", { ...lensSample, delivery: { ...delivery, coverageVersion } } as RecordJson));
		expect(at(1)).toBeUndefined();
		expect(at(0)).toMatch(/^a lens record's payload does not match its schema at \/delivery\/coverageVersion\b/);
	});

	it("refuses a sighting that is a bare finding", () => {
		expect(refusal(envelope("lens", { ...lensSample, sightings: [seen] } as RecordJson))).toMatch(
			/^a lens record's payload does not match its schema at \/sightings\/0/,
		);
	});

	it("refuses a version 3 record that states what its run was shown, and takes one that states nothing", () => {
		const older = { ...lensSample, v: 3, sightings: [seen] };
		expect(refusal(envelope("lens", older as RecordJson))).toMatch(
			/^a lens record's payload does not match its schema at \/delivery\b/,
		);
		expect(refusal(envelope("lens", { ...older, delivery: null } as RecordJson))).toBeUndefined();
	});
});
