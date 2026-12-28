import {
	Finding,
	type RecordEnvelope,
	RecordError,
	type RecordJson,
	reviewPayloads,
	SharedRecord,
	withheld,
} from "@melian-agent/core";
import { recordKey } from "@melian-agent/core/testing";
import { describe, expect, it } from "vitest";

const head = "b".repeat(40);
const revision = `${"a".repeat(40)}..${head}`;
const dismissed = "0123456789abcdef";
const dismissalRecord = "c".repeat(64);
const lensVersion = "0123456789ab";
const verifierVersion = "0123456789abcdef";
const blindCallers = "callers were unavailable for every changed site, so no lens saw who calls the changed code";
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

// A sighting whose evidence cites `files` beside its own file.
function cites(check: string, version: string, files: readonly string[]): RecordJson {
	const json = finding(check, version) as { properties: Record<string, RecordJson> };
	const evidence = files.map((file) => ({ file, startLine: 1, role: "context", revision: "head", snippet: "x" }));
	return { ...json, properties: { ...json.properties, evidence } } as unknown as RecordJson;
}

// A file's tree entries, a file at both sides unless a side is given; `null` for a side that holds none.
function entries(
	path: string,
	base: RecordJson | undefined = undefined,
	tip: RecordJson | undefined = undefined,
): RecordJson {
	const blob = { mode: "100644", oid: "d".repeat(40) };
	return { path, base: base === undefined ? blob : base, head: tip === undefined ? blob : tip };
}

const snapshot = {
	commit: head,
	snapshotId,
	receipt: JSON.stringify({ format_version: 1, snapshot_id: snapshotId, enola_version: "0.4.0" }),
	cacheKey: hash("f"),
	coverage: { graph: hash("1"), review: hash("2"), test: hash("3") },
};
const budgetEnded = { budget: "tokens", limit: 10, tokens: 11, tools: 2 };
const verification = {
	verdict: "confirmed",
	reason: "It is reachable",
	matches: { [dismissed]: "same" },
	executor: "llm",
	model: "anthropic/opus",
	version: verifierVersion,
};
// A lineage as version 1 wrote it, and as version 2 writes it, naming the level its model answered at.
const legacyLineage = {
	model: "openai/terra",
	thinking: { level: "low", wanted: "high", by: "melian.local.yaml" },
	wanted: "anthropic/opus",
	by: "melian.local.yaml",
	moved: { by: "lenses.security.route", from: "careful", to: "own route" },
	outside: true,
};
const lineage = { ...legacyLineage, answeredAt: "medium" };
// A check as the review decided it, with every field present.
const decided = (name: string, version: string, level: string | null, line: RecordJson = lineage) => ({
	name,
	status: "ended",
	reason: withheld,
	error: "timeout",
	version,
	level,
	budgetEnded,
	caveats: [blindCallers],
	coverage: { graph: hash("4"), review: hash("5"), test: hash("6") },
	lineage: line,
});
const lens = (
	outcome: RecordJson,
	check: RecordJson | null = { ...decided("lens.security", lensVersion, "careful"), unreached: [2] },
	v = 3,
) => ({
	v,
	name: "security",
	version: lensVersion,
	level: "careful",
	probe: false,
	outcome,
	sightings: [finding("lens.security", `${lensVersion}@careful`)],
	delivery: null,
	check,
});

// Every shape each kind's payload can take, each with every field present, so removing any one is a refusal.
const samples: [string, RecordJson][] = [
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
				version: "1.0.0",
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
			result: { name: "static.mutation", status: "skipped", reason: withheld, cause: "headNotAllowed" },
			sightings: [],
		},
	],
	[
		"check",
		{ v: 1, result: { name: "static.tsc", status: "failed", reason: "toolFailed", error: withheld }, sightings: [] },
	],
	[
		"lens",
		lens({
			status: "done",
			model: "anthropic/opus",
			budgetEnded,
			capped: 3,
			escalation: {
				trigger: { kind: "severity", severity: "P1" },
				to: "deep",
				carried: [dismissed],
				kept: [dismissed],
				refuted: [dismissed],
			},
			usage: { models: ["anthropic/opus"], tokens: 100, costMicros: 2_500_000 },
		}),
	],
	["lens", lens({ status: "unanswered", reason: withheld }, null)],
	// A lens record whose sighting states the tree entries of the file it cites.
	[
		"lens",
		{
			...lens({ status: "unanswered", reason: withheld }),
			v: 4,
			sightings: [
				{
					finding: finding("lens.security", `${lensVersion}@careful`),
					cited: [
						{
							path: "src/run.ts",
							base: { mode: "100644", oid: "c".repeat(40) },
							head: { mode: "100755", oid: "d".repeat(64) },
						},
					],
				},
			],
			delivery: {
				coverageVersion: 1,
				mergeBases: 2,
				shown: [
					{
						path: "src/run.ts",
						base: null,
						head: { mode: "100644", oid: "e".repeat(40) },
						rows: hash("7"),
						whole: true,
						policy: hash("8"),
					},
				],
			},
		},
	],
	[
		"lens",
		lens(
			{ status: "unanswered", reason: withheld },
			decided("lens.security", lensVersion, "careful", legacyLineage),
			1,
		),
	],
	[
		"lens",
		lens(
			{ status: "exhausted", tried: ["anthropic/opus"], reason: "aborted" },
			{
				name: "lens.security",
				status: "failed",
				reason: "failed",
				error: null,
				version: lensVersion,
				level: "careful",
				budgetEnded: null,
				caveats: null,
				coverage: null,
				lineage: null,
				unreached: null,
			},
		),
	],
	// A lens record main wrote at version 2, whose check names unreached attacks and whose lineage names no answeredAt.
	[
		"lens",
		lens(
			{ status: "unanswered", reason: withheld },
			{ ...decided("lens.security", lensVersion, "careful", legacyLineage), unreached: [2] },
			2,
		),
	],
	[
		"verification",
		{
			v: 2,
			claims: [
				{ id: dismissed, source: { check: "lens.security", version: `${lensVersion}@careful` }, verification },
			],
			dismissals: [{ finding: dismissed, record: dismissalRecord }],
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
			v: 1,
			claims: [
				{ id: dismissed, source: { check: "lens.security", version: `${lensVersion}@careful` }, verification },
			],
			dismissals: [{ finding: dismissed, record: dismissalRecord }],
			outcomes: [
				{ candidate: "1111111111111111", outcome: { status: "done", model: "anthropic/opus" } },
				{ candidate: "2222222222222222", outcome: { status: "ended", budgetEnded } },
				{ candidate: "3333333333333333", outcome: { status: "unanswered", reason: withheld } },
			],
			check: decided("verifier", verifierVersion, null, legacyLineage),
		},
	],
	[
		"verification",
		{
			v: 4,
			claims: [
				{
					id: dismissed,
					source: { check: "lens.security", version: `${lensVersion}@careful` },
					verification: { ...verification, choice: "none" },
					cited: [
						{ path: "src/a.ts", base: { mode: "100644", oid: "a".repeat(40) }, head: null },
						{ path: "src/b.ts", base: null, head: { mode: "100644", oid: "b".repeat(40) } },
					],
				},
			],
			dismissals: [{ finding: dismissed, record: dismissalRecord }],
			outcomes: [{ candidate: "1111111111111111", outcome: { status: "done", model: "anthropic/opus" } }],
			check: decided("verifier", verifierVersion, null),
		},
	],
	// A verification record main wrote at version 3, whose claims state no entries.
	[
		"verification",
		{
			v: 3,
			claims: [
				{
					id: dismissed,
					source: { check: "lens.security", version: `${lensVersion}@careful` },
					verification: { ...verification, choice: "none" },
				},
			],
			dismissals: [{ finding: dismissed, record: dismissalRecord }],
			outcomes: [],
			check: decided("verifier", verifierVersion, null),
		},
	],
	[
		"walkthrough",
		{
			v: 1,
			route: "anthropic/opus@high",
			summary: "It adds a check",
			files: [{ path: "src/run.ts", summary: "The check" }],
			diagram: "graph TD; a-->b",
			note: "One note",
		},
	],
	[
		"triage",
		{
			v: 1,
			decision: {
				questionSet: { name: "triage", version: "1" },
				decider: "fake",
				calibrated: true,
				model: "anthropic/opus",
				answers: [{ question: "security", distribution: { careful: 750_000, deep: 250_000 }, chosen: "careful" }],
			},
			failure: withheld,
			inputCut: false,
		},
	],
	[
		"telemetry",
		{
			v: 1,
			durationMs: 1000,
			stages: [
				{
					name: "lens.security",
					level: "careful",
					models: ["anthropic/opus"],
					durationMs: 900,
					tokens: 100,
					cacheRead: 50,
					costMicros: 1_200_000,
					outcome: "completed",
					tools: 4,
					limits: { tokens: 1000, tools: 10 },
					ended: "tools",
					usageIncomplete: false,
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
			rounds: [dismissalRecord],
			frontier: ["1".repeat(64), dismissalRecord],
			trigger: { hash: hash("7"), proof: [{ file: "src/run.ts", hash: hash("8") }] },
		},
	],
	[
		"dismissal",
		{
			v: 2,
			by: "maintainer",
			reason: "Not a defect",
			at: "2026-11-15T00:00:00.000Z",
			severity: "P1",
			sighting: { revision, finding: cites("lens.security", `${lensVersion}@careful`, ["lib/c.ts", "a.ts"]) },
			head,
			rounds: [dismissalRecord],
			frontier: ["1".repeat(64), dismissalRecord],
			trigger: { hash: hash("7"), proof: [{ file: "src/run.ts", hash: hash("8") }] },
			kind: "mitigated-elsewhere",
			mitigatedBy: ["lib/guard.ts", "src/check.ts"],
			cited: [entries("a.ts"), entries("lib/c.ts", null), entries("src/run.ts")],
			mitigating: [entries("lib/guard.ts"), entries("src/check.ts", null)],
		},
	],
];

// A dismissal version 2 wrote, in the sample's form.
const dismissalV2 = () =>
	samples.find(([kind, payload]) => kind === "dismissal" && (payload as { v: number }).v === 2)?.[1] as Record<
		string,
		RecordJson
	>;

const account = {
	v: 3,
	checks: ["guardrails", "lens.security"],
	records: ["1".repeat(64), "2".repeat(64)],
	filled: [
		{
			name: "decisions.triage",
			status: "skipped",
			cause: null,
			reason: "no record",
			error: null,
			version: null,
			level: null,
			budgetEnded: null,
			caveats: null,
			coverage: null,
			lineage: null,
		},
		{ ...decided("lens.design", lensVersion, "careful", legacyLineage), status: "failed" },
		{ ...decided("lens.design", lensVersion, "careful", legacyLineage), status: "failed", reason: "unexpected" },
	] as Record<string, RecordJson>[],
	allowSkip: ["decisions.triage", "lens.design"],
	producers: [
		{ check: "guardrails", version: null, ids: null },
		{ check: "lens.security", version: `${lensVersion}@careful`, ids: null },
		{ check: "lens.security", version: `${lensVersion}@quick`, ids: [dismissed, "1123456789abcdef"] },
	],
	resolutionPolicy: "2:0123456789abcdef",
};
samples.push(["account", account]);
// The account main wrote before a filled skip named its cause.
const accountV2 = {
	...account,
	v: 2,
	filled: account.filled.map(({ cause: _, ...rest }) => rest),
};
samples.push(["account", accountV2]);

// Checked by their own authority, so the walk removes them whole and does not go inside.
const opaque = new Set(["sightings", "sighting/finding", "claims/0/verification", "decision/answers/0/distribution"]);

function fields(value: RecordJson, at: readonly string[] = []): string[][] {
	if (value === null || typeof value !== "object") return [];
	if (Array.isArray(value)) return value.length === 0 ? [] : fields(value[0] as RecordJson, [...at, "0"]);
	return Object.entries(value).flatMap(([key, each]) => {
		const path = [...at, key];
		return [path, ...(opaque.has(path.join("/")) ? [] : fields(each, path))];
	});
}

function without(value: RecordJson, path: readonly string[]): RecordJson {
	const copy = structuredClone(value) as Record<string, RecordJson>;
	let parent = copy as RecordJson;
	for (const key of path.slice(0, -1)) parent = (parent as Record<string, RecordJson>)[key] as RecordJson;
	delete (parent as Record<string, RecordJson>)[path.at(-1) as string];
	return copy;
}

function at(value: RecordJson, path: readonly string[], replacement: RecordJson): RecordJson {
	const copy = structuredClone(value) as Record<string, RecordJson>;
	let parent = copy as RecordJson;
	for (const key of path.slice(0, -1)) parent = (parent as Record<string, RecordJson>)[key] as RecordJson;
	(parent as Record<string, RecordJson>)[path.at(-1) as string] = replacement;
	return copy;
}

// One value past each bound a field's schema sets, in the first sample of its kind.
const bounds: readonly [string, string, RecordJson][] = [
	["lens", "check/unreached/0", 0],
	["check", "result/name", ""],
	["check", "result/findings", -1],
	["lens", "level", "loud"],
	["lens", "outcome/escalation/carried/0", "0123456789abcdeg"],
	["lens", "check/lineage/answeredAt", "loud"],
	["lens", "check/lineage/answeredAt", ""],
	["verification", "check/lineage/answeredAt", "loud"],
	["dismissal", "rounds/0", "c".repeat(63)],
	["dismissal", "frontier/0", "1".repeat(63)],
	["dismissal", "sighting/revision", `${"a".repeat(40)}.${head}`],
	["dismissal", "head", "x"],
	["account", "records/0", "1".repeat(63)],
	["account", "filled/0/status", "ran"],
	["account", "producers/2/ids/0", "x"],
	["account", "resolutionPolicy", "2:0123456789abcdeg"],
	["account", "filled/0/cause", "unjudged"],
	["account", "filled/1/cause", "covered"],
	["account", "filled/1/cause", null],
];

// Each other value an enumerated field takes, so every one the schema lists is accepted.
const variants: readonly [string, string, RecordJson][] = [
	["lens", "outcome/budgetEnded/budget", "tools"],
	...["off", "minimal", "low", "high", "xhigh", "max", null].map(
		(level) => ["lens", "check/lineage/answeredAt", level] as [string, string, RecordJson],
	),
	["lens", "outcome/escalation/trigger", { kind: "budget", budget: "tokens" }],
	["lens", "outcome/escalation/trigger", { kind: "budget", budget: "tools" }],
	["verification", "outcomes/2/outcome", { status: "exhausted", reason: withheld }],
	["telemetry", "stages/0/ended", "tokens"],
	["telemetry", "stages/0/ended", null],
	["account", "filled/0/cause", "covered"],
	["account", "filled/0/cause", "triage"],
	["account", "filled/0/cause", "noProductionLines"],
	["account", "filled/0/cause", "headNotAllowed"],
	["account", "filled/0/cause", "timeout"],
	["account", "filled/0/cause", "unmutated"],
	["account", "filled/0/reason", null],
	["account", "resolutionPolicy", null],
];

const check = (kind: string, payload: RecordJson) => reviewPayloads[kind]?.(payload);

describe("review payload checks", () => {
	it.each(samples)("accepts a whole %s payload, sample %#", (kind, payload) => {
		expect(check(kind, payload)).toBeUndefined();
	});

	it("has a check for every kind a review writes, and a dismissal", () => {
		expect(Object.keys(reviewPayloads).sort()).toEqual(
			["account", "check", "dismissal", "lens", "telemetry", "triage", "verification", "walkthrough"].sort(),
		);
	});

	it.each(
		samples.flatMap(([kind, payload]) =>
			fields(payload)
				// A dismissal an earlier build wrote names no frontier; the test below accepts one.
				.filter((path) => kind !== "dismissal" || path.join("/") !== "frontier")
				.map((path) => [kind, path.join("/"), payload, path] as const),
		),
	)("refuses a %s payload without %s, case %#", (kind, _name, payload, path) => {
		expect(check(kind, without(payload, path))).toMatch(/schema/);
	});

	it.each(samples)("refuses a %s payload with a field more, sample %#", (kind, payload) => {
		expect(check(kind, { ...(payload as Record<string, RecordJson>), extra: 1 })).toMatch(/schema/);
	});

	it.each(samples)("refuses a %s payload of another version, sample %#", (kind, payload) => {
		const known =
			kind === "verification" || kind === "lens" ? 4 : kind === "account" ? 3 : kind === "dismissal" ? 2 : 1;
		for (const v of [0, known + 1])
			expect(check(kind, { ...(payload as Record<string, RecordJson>), v })).toMatch(/schema/);
	});

	it.each(["lens", "verification"])("refuses a %s payload that is not an object", (kind) => {
		for (const payload of [null, [], "v", 1]) expect(check(kind, payload)).toMatch(/schema/);
	});

	it.each([
		["lens", 3, [2]],
		["verification", 2, [1]],
	] as const)("reads a %s lineage's answeredAt only in version %i", (kind, current, older) => {
		const [, payload] = samples.find(([each]) => each === kind) as [string, Record<string, RecordJson>];
		const at = (v: number, line: RecordJson) =>
			check(kind, { ...payload, v, check: { ...(payload.check as object), lineage: line } });
		expect(at(current, lineage)).toBeUndefined();
		expect(at(current, { ...legacyLineage, answeredAt: null })).toBeUndefined();
		expect(at(current, legacyLineage)).toMatch(/schema/);
		for (const v of older) {
			expect(at(v, legacyLineage)).toBeUndefined();
			expect(at(v, lineage)).toMatch(/schema/);
			expect(at(v, { ...legacyLineage, answeredAt: null })).toMatch(/schema/);
		}
	});

	it("refuses a lens check that names unreached attacks at version 1, and one that leaves them out at versions 2 and 3", () => {
		const unanswered = { status: "unanswered", reason: withheld };
		const older = lens(
			unanswered,
			{ ...decided("lens.security", lensVersion, "careful", legacyLineage), unreached: [2] },
			2,
		);
		expect(check("lens", { ...older, v: 1 })).toMatch(/schema at \/check\/\*: schema is false/);
		for (const current of [older, lens(unanswered)]) {
			const { unreached: _, ...without } = current.check as Record<string, RecordJson>;
			expect(check("lens", { ...current, check: without })).toMatch(
				/schema at \/check: must have required properties unreached/,
			);
		}
	});

	it.each(bounds)("refuses a %s payload whose %s is %j", (kind, path, value) => {
		const [, payload] = samples.find(([each]) => each === kind) as [string, RecordJson];
		expect(check(kind, at(payload, path.split("/"), value))).toMatch(/schema/);
	});

	it.each(variants)("accepts a %s payload whose %s is %j", (kind, path, value) => {
		const [, payload] = samples.find(([each]) => each === kind) as [string, RecordJson];
		expect(check(kind, at(payload, path.split("/"), value))).toBeUndefined();
	});

	it.each([null, "noProductionLines", "headNotAllowed", "timeout", "unmutated", "covered", "triage"])(
		"accepts a skipped check whose cause is %j",
		(cause) => {
			const result = { name: "static.mutation", status: "skipped", reason: withheld, cause };
			expect(check("check", { v: 1, result, sightings: [] })).toBeUndefined();
		},
	);

	it("refuses a skipped check whose cause is none of those", () => {
		const result = { name: "static.mutation", status: "skipped", reason: withheld, cause: "bored" };
		expect(check("check", { v: 1, result, sightings: [] })).toMatch(/schema/);
	});

	it("refuses a float, since a record holds integers", () => {
		const [, telemetry] = samples.find(([kind]) => kind === "telemetry") as [string, RecordJson];
		const stages = (telemetry as { stages: Record<string, RecordJson>[] }).stages;
		expect(check("telemetry", { ...(telemetry as object), stages: [{ ...stages[0], costMicros: 1.5 }] })).toMatch(
			/schema/,
		);
	});

	it("refuses a check record whose sighting another check reported", () => {
		const payload = samples[0]?.[1] as Record<string, RecordJson>;
		expect(check("check", { ...payload, sightings: [finding("static.tsc", "2.0.0")] })).toBe(
			"holds a sighting at /sightings/0 from another producer than the record's",
		);
		expect(check("check", { ...payload, sightings: [finding("static.biome", "1.0.0")] })).toMatch(
			/than the record's$/,
		);
	});

	it("names a sighting with no version against a check with one", () => {
		const payload = samples[0]?.[1] as Record<string, RecordJson>;
		expect(check("check", { ...payload, sightings: [finding("static.biome", undefined)] })).toBe(
			"holds a sighting at /sightings/0 from another producer than the record's",
		);
	});

	it("names where a payload breaks its schema", () => {
		const payload = samples[0]?.[1] as { result: Record<string, RecordJson> };
		expect(check("check", { ...payload, result: { ...payload.result, findings: "one" } })).toMatch(
			/^does not match its schema at \/result\/findings: /,
		);
		expect(check("walkthrough", {})).toMatch(/^does not match its schema at \(top level\): /);
	});

	it("lets a fault inside the finding authority through, rather than call it a refusal", () => {
		const payload = samples[0]?.[1] as Record<string, RecordJson>;
		const faulty = {
			get ruleId(): string {
				throw new Error("the authority broke");
			},
		};
		expect(() => check("check", { ...payload, sightings: [faulty as unknown as RecordJson] })).toThrow(
			"the authority broke",
		);
	});

	it("matches a check with no version to a sighting with none", () => {
		const payload = samples[0]?.[1] as { result: Record<string, RecordJson> };
		const unversioned = {
			v: 1,
			result: { ...payload.result, version: null },
			sightings: [finding("static.biome", undefined)],
		};
		expect(check("check", unversioned)).toBeUndefined();
		expect(check("check", { ...unversioned, sightings: [finding("static.biome", "2.0.0")] })).toBe(
			"holds a sighting at /sightings/0 from another producer than the record's",
		);
	});

	const settled = (status: string) => {
		const [, payload] = samples.find(
			([kind, each]) => kind === "check" && (each as { result: { status: string } }).result.status === status,
		) as [string, Record<string, RecordJson>];
		return { payload, name: (payload.result as { name: string }).name };
	};

	it("refuses a check that failed and still holds sightings", () => {
		const { payload, name } = settled("failed");
		expect(check("check", { ...payload, sightings: [finding(name, undefined)] })).toBe(
			"holds sightings for a check that failed",
		);
	});

	it.each([["10.0.0"], [undefined], [withheld]])(
		"accepts a skipped check's own sighting at version %s, which its result does not name",
		(version) => {
			const { payload, name } = settled("skipped");
			expect(check("check", { ...payload, sightings: [finding(name, version)] })).toBeUndefined();
		},
	);

	// A lens, the verifier and a decision question each have records of their own kind, which prove more than this one.
	it.each(["lens.security", "verifier", "decisions.triage"])(
		"refuses a check record named %s, whatever it says",
		(name) => {
			const skipped = settled("skipped").payload.result as object;
			const failed = settled("failed").payload.result as object;
			const counted = { version: null, findings: 0, notes: [] };
			for (const result of [
				skipped,
				failed,
				{ ...counted, status: "ran", snapshots: null },
				{ ...counted, status: "provisional", reason: withheld },
			])
				expect(check("check", { v: 1, result: { ...result, name }, sightings: [] })).toBe(
					"names a producer that has a record of its own kind",
				);
		},
	);

	it.each(["guardrails", "static.lens", "custom.tool", "verifier.extra", "lens", "decisions"])(
		"accepts a check record named %s",
		(name) => {
			const result = { ...(settled("skipped").payload.result as object), name };
			expect(check("check", { v: 1, result, sightings: [] })).toBeUndefined();
		},
	);

	it("accepts the sighting of a host's own check that ran", () => {
		const payload = samples[0]?.[1] as { result: Record<string, RecordJson> };
		const result = { ...payload.result, name: "custom.tool", version: "10.0.0" };
		expect(check("check", { v: 1, result, sightings: [finding("custom.tool", "10.0.0")] })).toBeUndefined();
	});

	it("accepts a skipped guardrails' sighting", () => {
		const result = { ...(settled("skipped").payload.result as object), name: "guardrails" };
		expect(check("check", { v: 1, result, sightings: [finding("guardrails", undefined)] })).toBeUndefined();
	});

	it("refuses a skipped check's sighting from another check, or at a version Melian does not write", () => {
		const { payload, name } = settled("skipped");
		const refusal = "holds a sighting at /sightings/1 from another producer than the record's";
		const own = finding(name, "10.0.0");
		expect(check("check", { ...payload, sightings: [own, finding("static.other", "10.0.0")] })).toBe(refusal);
		expect(check("check", { ...payload, sightings: [own, finding(name, "a login")] })).toBe(refusal);
	});

	it("accepts a ran or provisional check holding no sightings", () => {
		const payload = samples[0]?.[1] as Record<string, RecordJson>;
		expect(check("check", { ...payload, sightings: [] })).toBeUndefined();
	});

	it("refuses a receipt whose Enola version is not in semver's own form of at most 64 characters", () => {
		const payload = samples[0]?.[1] as { v: 1; result: Record<string, RecordJson>; sightings: RecordJson };
		const receipt = (enola_version: string) =>
			check("check", {
				...payload,
				result: {
					...payload.result,
					snapshots: [
						{
							...snapshot,
							receipt: JSON.stringify({ format_version: 1, snapshot_id: snapshotId, enola_version }),
						},
					],
				},
			});
		const refusal = "names a version at /result/snapshots/0/receipt that is not one Melian writes";
		expect(receipt("0")).toBe(refusal);
		expect(receipt("01.2.3")).toBe(refusal);
		expect(receipt("0.4.40")).toBeUndefined();
		expect(receipt(`0.0.1-${"a".repeat(58)}`)).toBeUndefined();
		expect(receipt(`0.0.1-${"a".repeat(59)}`)).toMatch(
			/^does not match its schema at \/result\/snapshots\/0\/receipt/,
		);
	});

	it("refuses a verification outcome whose candidate is not a finding ID", () => {
		const payload = samples.find(([kind]) => kind === "verification")?.[1] as { outcomes: RecordJson[] };
		const outcome = { outcome: { status: "done", model: "anthropic/opus" } };
		const holding = (candidate: string) =>
			check("verification", { ...payload, outcomes: [{ candidate, ...outcome }] } as RecordJson);
		expect(holding("8f3f919a7c886b44")).toBeUndefined();
		expect(holding("anthropic/claude")).toMatch(/^does not match its schema at \/outcomes\/0\/candidate/);
		expect(holding("a".repeat(64))).toMatch(/^does not match its schema at \/outcomes\/0\/candidate/);
	});

	it("refuses a sighting that is not a finding", () => {
		const payload = samples[0]?.[1] as Record<string, RecordJson>;
		expect(check("check", { ...payload, sightings: [{ ruleId: "unsafe" }] })).toMatch(
			/^holds a sighting at \/sightings\/0 that is not a finding/,
		);
	});

	it("refuses a lens record whose sighting is another lens's, or another level's", () => {
		const payload = samples.find(([kind]) => kind === "lens")?.[1] as Record<string, RecordJson>;
		const refusal = "holds a sighting at /sightings/0 from another producer than the record's";
		expect(check("lens", { ...payload, sightings: [finding("lens.tests", `${lensVersion}@careful`)] })).toBe(refusal);
		expect(check("lens", { ...payload, sightings: [finding("lens.security", `${lensVersion}@quick`)] })).toBe(
			refusal,
		);
		expect(check("lens", { ...payload, sightings: [finding("lens.security", "0123456789ac@careful")] })).toBe(
			refusal,
		);
	});

	// Issue #713: only a run that probes has a planner, so only its record holds the planner's sightings.
	it("takes the planner's sighting of its own run in a record of a run that probes, and refuses it elsewhere", () => {
		const payload = samples.find(([kind]) => kind === "lens")?.[1] as Record<string, RecordJson>;
		const holding = (probe: boolean, ...versions: string[]) =>
			check("lens", { ...payload, probe, sightings: versions.map((version) => finding("lens.security", version)) });
		const refusal = (index: number) =>
			`holds a sighting at /sightings/${index} from another producer than the record's`;
		expect(holding(true, `${lensVersion}@careful`, `${lensVersion}@careful@planner`)).toBeUndefined();
		expect(holding(true, `${lensVersion}@careful@planner`)).toBeUndefined();
		expect(holding(false, `${lensVersion}@careful`, `${lensVersion}@careful@planner`)).toBe(refusal(1));
		expect(holding(true, `${lensVersion}@careful`, `${lensVersion}@deep@planner`)).toBe(refusal(1));
		expect(holding(true, `${lensVersion}@careful`, "0123456789ac@careful@planner")).toBe(refusal(1));
		expect(holding(true, `${lensVersion}@careful`, `${lensVersion}@careful@prober`)).toBe(refusal(1));
		expect(
			check("lens", {
				...payload,
				probe: true,
				sightings: [finding("lens.tests", `${lensVersion}@careful@planner`)],
			}),
		).toBe(refusal(0));
	});

	it("refuses a lens record that holds another lens's check, or one at another version or level", () => {
		const payload = samples.find(([kind]) => kind === "lens")?.[1] as Record<string, RecordJson>;
		const holding = (name: string, version: string | null, level: string | null) =>
			check("lens", { ...payload, check: { ...decided(name, version as string, level), unreached: null } });
		const refusal = "holds the check of another lens, version or level than its own";
		expect(holding("lens.security", lensVersion, "careful")).toBeUndefined();
		expect(holding("lens.tests", lensVersion, "careful")).toBe(refusal);
		expect(holding("lens.security", "0123456789ac", "careful")).toBe(refusal);
		expect(holding("lens.security", null, "careful")).toBe(refusal);
		expect(holding("lens.security", lensVersion, "deep")).toBe(refusal);
		expect(holding("lens.security", lensVersion, null)).toBe(refusal);
		expect(check("lens", { ...payload, check: null })).toBeUndefined();
	});

	it("refuses a verification that holds a check other than the verifier's", () => {
		const payload = samples.find(([kind]) => kind === "verification")?.[1] as Record<string, RecordJson>;
		expect(check("verification", { ...payload, check: decided("lens.security", lensVersion, null) })).toBe(
			"holds the check of another check than the verifier",
		);
		expect(check("verification", { ...payload, check: null })).toBeUndefined();
	});

	// A version 1 lens task resumes with no level, so a source names the bare lens version or that version at a level.
	it("takes a lens source's version bare or at a level, and refuses any other", () => {
		const payload = samples.find(([kind]) => kind === "account")?.[1] as Record<string, RecordJson>;
		const naming = (version: string) =>
			check("account", { ...payload, producers: [{ check: "lens.security", version, ids: null }] });
		const refusal = "names a version at /producers/0/version that is not one Melian writes";
		expect(naming(lensVersion)).toBeUndefined();
		expect(naming(`${lensVersion}@careful`)).toBeUndefined();
		expect(naming(`${lensVersion}@loud`)).toBe(refusal);
		expect(naming(`${lensVersion}@careful@careful`)).toBe(refusal);
		expect(naming(`${lensVersion}@`)).toBe(refusal);
		expect(naming("0123456789a")).toBe(refusal);
		expect(naming("0123456789a@careful")).toBe(refusal);
	});

	// Issue #713: a probing run's planner reports under its run's version and level, with its role after them.
	it("takes a planner's source only as the planner after a level, once", () => {
		const payload = samples.find(([kind]) => kind === "account")?.[1] as Record<string, RecordJson>;
		const naming = (version: string) =>
			check("account", { ...payload, producers: [{ check: "lens.security", version, ids: null }] });
		const refusal = "names a version at /producers/0/version that is not one Melian writes";
		expect(naming(`${lensVersion}@careful@planner`)).toBeUndefined();
		expect(naming(`${lensVersion}@planner`)).toBe(refusal);
		expect(naming(`${lensVersion}@careful@plan`)).toBe(refusal);
		expect(naming(`${lensVersion}@careful@prober`)).toBe(refusal);
		expect(naming(`${lensVersion}@careful@planner@planner`)).toBe(refusal);
		expect(naming(`${lensVersion}@careful@`)).toBe(refusal);
		expect(naming(`${lensVersion}@loud@planner`)).toBe(refusal);
	});

	it("takes a dismissal of a planner's sighting", () => {
		const payload = samples.find(([kind]) => kind === "dismissal")?.[1] as Record<string, RecordJson>;
		const dismissing = (version: string) =>
			check("dismissal", { ...payload, sighting: { revision, finding: finding("lens.security", version) } });
		expect(dismissing(`${lensVersion}@careful@planner`)).toBeUndefined();
		expect(dismissing(`${lensVersion}@careful@plan`)).toBe(
			"names a version at /sighting/finding/properties/source/version that is not one Melian writes",
		);
	});

	it("takes a verification claim from a planner's source", () => {
		const payload = samples.find(([kind]) => kind === "verification")?.[1] as Record<string, RecordJson>;
		const claims = payload.claims as Record<string, RecordJson>[];
		const claiming = (version: string) =>
			check("verification", {
				...payload,
				claims: claims.map((claim) => ({ ...claim, source: { check: "lens.security", version } })),
			});
		expect(claiming(`${lensVersion}@careful@planner`)).toBeUndefined();
		expect(claiming(`${lensVersion}@careful@plan`)).toBe(
			"names a version at /claims/0/source/version that is not one Melian writes",
		);
	});

	it("refuses a verification that matches a claim against a dismissal it does not name", () => {
		const payload = samples.find(([kind]) => kind === "verification")?.[1] as Record<string, RecordJson>;
		expect(check("verification", { ...payload, dismissals: [] })).toBe(
			`matches claim 0 against ${dismissed}, which names no dismissal record`,
		);
	});

	it("refuses a version 4 claim that states no entries, or lists them out of path order or one twice", () => {
		const payload = samples.find(
			([kind, each]) => kind === "verification" && (each as { v: number }).v === 4,
		)?.[1] as {
			claims: { cited: RecordJson[] }[];
		};
		const [claim] = payload.claims;
		const [a, b] = claim!.cited;
		const citing = (cited: RecordJson[] | undefined) =>
			check("verification", { ...(payload as object), claims: [{ ...claim, cited }] } as RecordJson);
		expect(citing([a!, b!])).toBeUndefined();
		expect(citing([b!, a!])).toBe("lists the files at /claims/0/cited out of path order, or one twice");
		expect(citing([a!, a!])).toBe("lists the files at /claims/0/cited out of path order, or one twice");
		expect(citing([])).toMatch(/^does not match its schema at \/claims\/0\/cited/);
		expect(citing(undefined)).toMatch(/^does not match its schema/);
	});

	it("refuses a version 3 claim that states entries", () => {
		const [v4, v3] = [4, 3].map(
			(v) => samples.find(([kind, each]) => kind === "verification" && (each as { v: number }).v === v)?.[1],
		) as { claims: Record<string, RecordJson>[] }[];
		const claims = [{ ...v3!.claims[0], cited: v4!.claims[0]!.cited! }];
		expect(check("verification", { ...(v3 as object), claims } as RecordJson)).toMatch(/^does not match its schema/);
	});

	it("refuses a verification that names one dismissed finding twice", () => {
		const payload = samples.find(([kind]) => kind === "verification")?.[1] as Record<string, RecordJson>;
		const twice = [
			{ finding: dismissed, record: dismissalRecord },
			{ finding: dismissed, record: "d".repeat(64) },
		];
		expect(check("verification", { ...payload, dismissals: twice })).toBe("names one dismissed finding twice");
	});

	it("accepts a verification whose claim matches nothing", () => {
		const payload = samples.find(([kind]) => kind === "verification")?.[1] as {
			claims: { verification: Record<string, RecordJson> }[];
		};
		const { matches: _, ...unmatched } = payload.claims[0]?.verification ?? {};
		const claims = [{ ...payload.claims[0], verification: unmatched }];
		expect(check("verification", { ...(payload as object), claims, dismissals: [] })).toBeUndefined();
	});

	it("refuses a dismissal made at a head other than its sighting's", () => {
		const payload = samples.find(([kind]) => kind === "dismissal")?.[1] as Record<string, RecordJson>;
		expect(check("dismissal", { ...payload, head: "c".repeat(40) })).toBe(
			"names a head that is not its sighting's revision's",
		);
	});

	it("accepts a dismissal an earlier build wrote, which names no frontier", () => {
		const sample = samples.find(([kind]) => kind === "dismissal")?.[1] as Record<string, RecordJson>;
		const { frontier: _, ...payload } = sample;
		expect(check("dismissal", payload)).toBeUndefined();
	});

	it.each([
		["out of order", [dismissalRecord, "1".repeat(64)]],
		["twice", [dismissalRecord, dismissalRecord]],
	])("refuses a dismissal that lists its frontier %s", (_, frontier) => {
		const payload = samples.find(([kind]) => kind === "dismissal")?.[1] as Record<string, RecordJson>;
		expect(check("dismissal", { ...payload, frontier })).toBe("lists its frontier out of order, or one twice");
	});

	it.each([
		["false-positive", null],
		["wont-fix", null],
		["mitigated-elsewhere", ["lib/guard.ts"]],
	])("accepts a dismissal of kind %s", (kind, mitigatedBy) => {
		const mitigating = mitigatedBy === null ? [] : [entries("lib/guard.ts")];
		expect(check("dismissal", { ...dismissalV2(), kind, mitigatedBy, mitigating })).toBeUndefined();
	});

	it.each([
		["a false positive with mitigating files", { kind: "false-positive" }],
		["a won't-fix with mitigating files", { kind: "wont-fix" }],
		["planted text called removed, with mitigating files", { kind: "removed" }],
		["one mitigated elsewhere by no file", { mitigatedBy: null, mitigating: [] }],
	])("refuses %s", (_, change) => {
		expect(check("dismissal", { ...dismissalV2(), ...change })).toBe(
			"names the files that mitigate its finding if and only if it was dismissed as mitigated elsewhere",
		);
	});

	it.each([
		["out of order", ["src/check.ts", "lib/guard.ts"]],
		["twice", ["lib/guard.ts", "lib/guard.ts"]],
	])("refuses a dismissal that lists its mitigating files %s", (_, mitigatedBy) => {
		const mitigating = mitigatedBy.map((path) => entries(path));
		expect(check("dismissal", { ...dismissalV2(), mitigatedBy, mitigating })).toBe(
			"lists the files that mitigate its finding out of order, or one twice",
		);
	});

	it.each([
		["leaves one out", [entries("lib/guard.ts")]],
		["adds one", [entries("lib/guard.ts"), entries("lib/other.ts"), entries("src/check.ts")]],
		["names them out of order", [entries("src/check.ts"), entries("lib/guard.ts")]],
		["join them into one path", [entries("lib/guard.ts\0src/check.ts")]],
	])("refuses a dismissal whose mitigating entries %s", (_, mitigating) => {
		expect(check("dismissal", { ...dismissalV2(), mitigating })).toBe(
			"states the entries of other files than those that mitigate its finding",
		);
	});

	it.each([
		["leaves out an evidence file", [entries("a.ts"), entries("src/run.ts")]],
		["leaves out the finding's own file", [entries("a.ts"), entries("lib/c.ts")]],
		["adds a file", [entries("a.ts"), entries("b.ts"), entries("lib/c.ts"), entries("src/run.ts")]],
		["names them out of order", [entries("lib/c.ts"), entries("a.ts"), entries("src/run.ts")]],
		["names one twice", [entries("a.ts"), entries("a.ts"), entries("lib/c.ts"), entries("src/run.ts")]],
		["join two into one path", [entries("a.ts\0lib/c.ts"), entries("src/run.ts")]],
	])("refuses a dismissal whose cited entries %s", (_, cited) => {
		expect(check("dismissal", { ...dismissalV2(), cited })).toBe(
			"states the entries of other files than those its sighting cites",
		);
	});

	it.each([
		["cited/0/base/mode", "100664"],
		["cited/0/head/oid", "d".repeat(39)],
		["cited", []],
		["mitigatedBy", []],
		["kind", "fixed"],
	])("refuses a dismissal with %s set to %j", (path, value) => {
		expect(check("dismissal", at(dismissalV2(), path.split("/"), value))).toMatch(/schema/);
	});

	it.each(["040000", "100644", "100755", "120000", "160000"])("takes a tree entry of mode %s", (mode) => {
		expect(check("dismissal", at(dismissalV2(), ["cited", "0", "head", "mode"], mode))).toBeUndefined();
	});

	it("reads a filled skip's cause only in an account of version 3", () => {
		const filled = (v: number, cause?: string | null) =>
			check("account", {
				...account,
				v,
				filled: [{ ...accountV2.filled[0]!, ...(cause === undefined ? {} : { cause }) }],
			});
		expect(filled(3, "covered")).toBeUndefined();
		expect(filled(3)).toMatch(/schema/);
		expect(filled(2)).toBeUndefined();
		expect(filled(2, "covered")).toMatch(/schema/);
		expect(filled(2, null)).toMatch(/schema/);
	});

	// A review fills only the tier's lenses and questions and the verifier; any other check arrives as its record.
	it.each(["guardrails", "static.mutation", "lenses.security", "verifiers"])(
		"refuses a version 3 account that fills %s",
		(name) => {
			const filled = [{ ...account.filled[0]!, name }];
			expect(check("account", { ...account, filled })).toBe("fills a check at /filled/0 that only a record holds");
		},
	);

	it("names the first entry that fills a check only a record holds", () => {
		const filled = [...account.filled, { ...account.filled[0]!, name: "static.mutation" }];
		expect(check("account", { ...account, filled })).toBe("fills a check at /filled/3 that only a record holds");
	});

	it.each(["decisions.triage", "lens.design", "verifier"])("takes a version 3 account that fills %s", (name) => {
		expect(check("account", { ...account, filled: [{ ...account.filled[0]!, name }] })).toBeUndefined();
	});

	it.each(["static.tsc", "static.mutation"])("refuses a version 2 account that fills %s", (name) => {
		expect(check("account", { ...accountV2, filled: [{ ...accountV2.filled[0]!, name }] })).toBe(
			"fills a check at /filled/0 that only a record holds",
		);
	});

	// Main's version-1 accounts filled static.enola honestly, as the records-main fixture holds.
	it("takes a version 1 account that fills static.enola", () => {
		const { resolutionPolicy: _, ...fields } = accountV2;
		expect(
			check("account", { ...fields, v: 1, filled: [{ ...accountV2.filled[0]!, name: "static.enola" }] }),
		).toBeUndefined();
	});

	it("refuses a version 1 dismissal that states a kind", () => {
		const payload = samples.find(([kind]) => kind === "dismissal")?.[1] as Record<string, RecordJson>;
		expect(check("dismissal", { ...payload, kind: "wont-fix" })).toMatch(/schema/);
	});

	it("refuses a dismissal whose sighting is not a finding", () => {
		const payload = samples.find(([kind]) => kind === "dismissal")?.[1] as Record<string, RecordJson>;
		expect(check("dismissal", { ...payload, sighting: { revision, finding: { ruleId: "unsafe" } } })).toMatch(
			/^holds a sighting at \/sighting\/finding that is not a finding/,
		);
	});

	it.each([
		["names one check twice", { checks: ["guardrails", "guardrails"] }],
		["lists its records out of ID order, or one twice", { records: ["2".repeat(64), "1".repeat(64)] }],
		["lists its records out of ID order, or one twice", { records: ["1".repeat(64), "1".repeat(64)] }],
		["fills its checks out of order, or one twice", { filled: [account.filled[1], account.filled[0]] }],
		["fills its checks out of order, or one twice", { filled: [account.filled[2], account.filled[1]] }],
		["fills its checks out of order, or one twice", { filled: [account.filled[0], account.filled[0]] }],
		["lists the skips it allows out of order, or one twice", { allowSkip: ["lens.design", "decisions.triage"] }],
		["lists the skips it allows out of order, or one twice", { allowSkip: ["lens.design", "lens.design"] }],
		["lists its producers out of order, or one twice", { producers: [account.producers[1], account.producers[0]] }],
		["lists its producers out of order, or one twice", { producers: [account.producers[2], account.producers[1]] }],
		["lists its producers out of order, or one twice", { producers: [account.producers[0], account.producers[0]] }],
		[
			"keeps the findings at /producers/0/ids out of order, or one twice",
			{
				producers: [
					{ check: "lens.security", version: `${lensVersion}@quick`, ids: ["1123456789abcdef", dismissed] },
				],
			},
		],
		[
			"keeps the findings at /producers/0/ids out of order, or one twice",
			{ producers: [{ check: "lens.security", version: `${lensVersion}@quick`, ids: [dismissed, dismissed] }] },
		],
	])("refuses an account that %s, case %#", (reason, fields) => {
		expect(check("account", { ...account, ...fields } as RecordJson)).toBe(reason);
	});

	it("takes a version-1 account, which names no resolution policy, and checks its order as version 2's", () => {
		const { resolutionPolicy: _, ...fields } = accountV2;
		const legacy = { ...fields, v: 1 };
		expect(check("account", legacy)).toBeUndefined();
		expect(check("account", { ...legacy, resolutionPolicy: account.resolutionPolicy })).toMatch(/schema/);
		expect(check("account", { ...fields, v: 2 })).toMatch(/schema/);
		expect(check("account", { ...legacy, checks: ["guardrails", "guardrails"] })).toBe("names one check twice");
	});

	it.each([null, "account", 2, [account]])("refuses an account payload of %j as a breach of its schema", (payload) => {
		expect(check("account", payload as RecordJson)).toMatch(/schema/);
	});

	it("takes an account whose producers share a check and differ in version, the one with none first", () => {
		const producers = [
			{ check: "static.biome", version: null, ids: null },
			{ check: "static.biome", version: "2.0.0", ids: null },
		];
		expect(check("account", { ...account, producers })).toBeUndefined();
		expect(check("account", { ...account, producers: [producers[1], producers[0]] } as RecordJson)).toBe(
			"lists its producers out of order, or one twice",
		);
	});

	it("orders producers by check before version, though a later check's version text sorts first", () => {
		// "lens.a-b" sorts after "lens.a", but "lens.a-b@" sorts before "lens.a@", since "-" sorts before "@".
		const producers = [
			{ check: "lens.a", version: null, ids: null },
			{ check: "lens.a-b", version: null, ids: null },
		];
		expect(check("account", { ...account, producers })).toBeUndefined();
		expect(check("account", { ...account, producers: [producers[1], producers[0]] } as RecordJson)).toBe(
			"lists its producers out of order, or one twice",
		);
	});

	it("names the kind when a record's payload is refused", () => {
		const envelope: RecordEnvelope = {
			v: 1,
			changeset: "pull-0123456789abcdef",
			kind: "walkthrough",
			key: recordKey("w"),
			revision,
			payload: { v: 1 },
		};
		let error: unknown;
		try {
			SharedRecord.parse(envelope, reviewPayloads);
		} catch (caught) {
			error = caught;
		}
		expect(error).toBeInstanceOf(RecordError);
		expect((error as Error).message).toMatch(/a walkthrough record's payload does not match its schema/);
	});
});

describe("a version 6 verification", () => {
	const lensRecord = (digit: string) => digit.repeat(64);
	const pair = (record: string, digit: string) => ({ record, finding: hash(digit) });
	const v4 = samples.find(([kind, each]) => kind === "verification" && (each as { v: number }).v === 4)?.[1] as {
		claims: Record<string, RecordJson>[];
	} & Record<string, RecordJson>;
	const payload = (claim: Record<string, RecordJson>) =>
		({
			...v4,
			v: 6,
			claims: [{ ...v4.claims[0], ...claim }],
			outcomes: [
				{
					candidate: "1111111111111111",
					members: [dismissed],
					outcome: { status: "done", model: "anthropic/opus" },
				},
			],
		}) as RecordJson;
	const from = [pair(lensRecord("1"), "7"), pair(lensRecord("2"), "6")];

	it("takes a claim naming the texts and the probes its verifier was shown", () => {
		expect(check("verification", payload({ from, probed: [lensRecord("2")] }))).toBeUndefined();
		expect(check("verification", payload({ from, probed: [] }))).toBeUndefined();
	});

	it("takes a claim naming no lens text, as a claim on a static check's finding does", () => {
		expect(check("verification", payload({ from: [], probed: [] }))).toBeUndefined();
		expect(check("verification", payload({ from: [], probed: [lensRecord("2")] }))).toBe(
			"names a probed record at /claims/0/probed that its texts at /claims/0/from do not",
		);
	});

	it("refuses a claim that cites no file", () => {
		expect(check("verification", payload({ from, probed: [], cited: [] }))).toMatch(
			/^does not match its schema at \/claims\/0\/cited: must not have fewer than 1 items/,
		);
	});

	it("refuses a claim that leaves out either list", () => {
		expect(check("verification", payload({ probed: [] }))).toMatch(/^does not match its schema/);
		expect(check("verification", payload({ from }))).toMatch(/^does not match its schema/);
	});

	it("refuses texts or probes out of order, or one twice", () => {
		const [a, b] = from;
		expect(check("verification", payload({ from: [b!, a!], probed: [] }))).toBe(
			"lists the texts at /claims/0/from out of order, or one twice",
		);
		expect(check("verification", payload({ from: [a!, a!], probed: [] }))).toBe(
			"lists the texts at /claims/0/from out of order, or one twice",
		);
		expect(check("verification", payload({ from, probed: [lensRecord("2"), lensRecord("1")] }))).toBe(
			"lists the probed records at /claims/0/probed out of order, or one twice",
		);
		expect(check("verification", payload({ from, probed: [lensRecord("1"), lensRecord("1")] }))).toBe(
			"lists the probed records at /claims/0/probed out of order, or one twice",
		);
	});

	it("orders texts by record, then by finding hash", () => {
		const same = [pair(lensRecord("1"), "6"), pair(lensRecord("1"), "7")];
		expect(check("verification", payload({ from: same, probed: [] }))).toBeUndefined();
		expect(check("verification", payload({ from: [same[1]!, same[0]!], probed: [] }))).toBe(
			"lists the texts at /claims/0/from out of order, or one twice",
		);
	});

	it("refuses a probed record its texts do not name", () => {
		expect(check("verification", payload({ from, probed: [lensRecord("3")] }))).toBe(
			"names a probed record at /claims/0/probed that its texts at /claims/0/from do not",
		);
	});

	it("refuses texts and probes in a version 5 claim", () => {
		const v5 = { ...(payload({}) as Record<string, RecordJson>), v: 5 } as RecordJson;
		expect(check("verification", v5)).toBeUndefined();
		const named = { ...(payload({ from, probed: [] }) as Record<string, RecordJson>), v: 5 } as RecordJson;
		expect(check("verification", named)).toMatch(/^does not match its schema/);
	});
});

describe("a version 4 account", () => {
	const commit = (digit: string) => digit.repeat(40);
	const v4 = (basis: RecordJson) => ({ ...account, v: 4, basis }) as RecordJson;
	const ids = [hash("1"), hash("2")];

	it("takes a basis of the policy commit and a melian/state commit, or of sorted record IDs, or none", () => {
		expect(check("account", v4(null))).toBeUndefined();
		expect(check("account", v4({ policy: commit("a"), store: { git: commit("b") } }))).toBeUndefined();
		expect(check("account", v4({ policy: commit("a"), store: { dir: ids } }))).toBeUndefined();
		expect(check("account", v4({ policy: commit("a"), store: { dir: [] } }))).toBeUndefined();
	});

	it("refuses an account that names no basis, or a basis that is not a commit and a store", () => {
		const { basis: _, ...none } = v4(null) as Record<string, RecordJson>;
		expect(check("account", none as RecordJson)).toMatch(/^does not match its schema/);
		expect(check("account", v4({ policy: "main", store: { git: commit("b") } }))).toMatch(/schema at \/basis/);
		expect(check("account", v4({ policy: commit("a"), store: { git: "melian/state" } }))).toMatch(
			/schema at \/basis/,
		);
		expect(check("account", v4({ policy: commit("a"), store: { git: commit("b"), dir: ids } }))).toMatch(
			/schema at \/basis/,
		);
		expect(check("account", v4({ policy: commit("a") }))).toMatch(/schema at \/basis/);
	});

	it("refuses a dir: basis whose IDs are out of order, or one twice", () => {
		const [a, b] = ids;
		const refusal = "lists the records at /basis/store/dir out of order, or one twice";
		expect(check("account", v4({ policy: commit("a"), store: { dir: [b!, a!] } }))).toBe(refusal);
		expect(check("account", v4({ policy: commit("a"), store: { dir: [a!, a!] } }))).toBe(refusal);
	});

	it("refuses a basis in a version 3 account", () => {
		const v3 = { ...account, basis: null } as RecordJson;
		expect(check("account", v3)).toMatch(/^does not match its schema/);
	});
});

describe("a version 6 claim that names the check that made it", () => {
	const lensRecord = (digit: string) => digit.repeat(64);
	const v4 = samples.find(([kind, each]) => kind === "verification" && (each as { v: number }).v === 4)?.[1] as {
		claims: Record<string, RecordJson>[];
	} & Record<string, RecordJson>;
	const payload = (claim: Record<string, RecordJson>) =>
		({
			...v4,
			v: 6,
			claims: [{ ...v4.claims[0], ...claim }],
			outcomes: [
				{
					candidate: "1111111111111111",
					members: [dismissed],
					outcome: { status: "done", model: "anthropic/opus" },
				},
			],
		}) as RecordJson;
	const one = [{ record: lensRecord("1"), finding: hash("7") }];

	it("takes one text and probes from that text or the checking record", () => {
		expect(check("verification", payload({ from: one, probed: [], checks: lensRecord("5") }))).toBeUndefined();
		expect(
			check(
				"verification",
				payload({ from: one, probed: [lensRecord("1"), lensRecord("5")], checks: lensRecord("5") }),
			),
		).toBeUndefined();
	});

	it("refuses a check claim with no text, or more than one", () => {
		const two = [...one, { record: lensRecord("2"), finding: hash("6") }];
		const refusal = "names a check at /claims/0/checks beside no text, or more than one, at /claims/0/from";
		expect(check("verification", payload({ from: two, probed: [], checks: lensRecord("5") }))).toBe(refusal);
		expect(check("verification", payload({ from: [], probed: [], checks: lensRecord("5") }))).toBe(refusal);
	});

	it("refuses a probed record that is neither a text's nor the checking record", () => {
		expect(check("verification", payload({ from: one, probed: [lensRecord("3")], checks: lensRecord("5") }))).toBe(
			"names a probed record at /claims/0/probed that its texts at /claims/0/from do not",
		);
	});

	const shown = { base: null, head: { mode: "100644", oid: "d".repeat(40) } };
	const judged = (verdict: "refuted" | "plausible", evidence: readonly string[], cited: readonly string[]) =>
		payload({
			from: one,
			probed: [],
			checks: lensRecord("5"),
			cited: cited.map((path) => ({ path, ...shown })),
			verification: {
				...(v4.claims[0]!.verification as object),
				verdict,
				...(evidence.length === 0
					? {}
					: {
							evidence: evidence.map((file) => ({
								file,
								startLine: 1,
								role: "context",
								revision: "head",
								snippet: "x",
							})),
						}),
			} as unknown as RecordJson,
		});

	it("refuses a refutation that gives no evidence", () => {
		expect(check("verification", judged("refuted", [], ["a.ts"]))).toBe(
			"refutes at /claims/0 a report on a check, and gives no evidence",
		);
		expect(check("verification", judged("refuted", ["a.ts"], ["a.ts"]))).toBeUndefined();
		expect(check("verification", judged("plausible", [], ["a.ts"]))).toBeUndefined();
	});

	it("refuses a claim whose files leave out one its evidence names, whatever its verdict", () => {
		const refusal = "leaves out at /claims/0/cited the entries of a file its evidence names";
		for (const verdict of ["refuted", "plausible"] as const) {
			expect(check("verification", judged(verdict, ["a.ts", "lib/e.ts"], ["a.ts"]))).toBe(refusal);
			expect(check("verification", judged(verdict, ["a.ts", "lib/e.ts"], ["a.ts", "lib/e.ts"]))).toBeUndefined();
		}
	});

	it("asks neither of a claim that names no check", () => {
		const { checks: _, ...ordinary } = (judged("refuted", ["lib/e.ts"], ["a.ts"]) as { claims: RecordJson[] })
			.claims[0] as Record<string, RecordJson>;
		expect(check("verification", payload(ordinary))).toBeUndefined();
	});

	it("names the doubts a claim answers by their verification records, in order, on a check or beside none", () => {
		const doubts = (named: RecordJson, checks = true) =>
			check(
				"verification",
				payload({ from: one, probed: [], ...(checks ? { checks: lensRecord("5") } : {}), doubts: named }),
			);
		expect(doubts([lensRecord("1"), lensRecord("2")])).toBeUndefined();
		expect(doubts([])).toBeUndefined();
		const unordered = "lists the doubts at /claims/0/doubts out of order, or one twice";
		expect(doubts([lensRecord("2"), lensRecord("1")])).toBe(unordered);
		expect(doubts([lensRecord("1"), lensRecord("1")])).toBe(unordered);
		expect(doubts([lensRecord("1")], false)).toBeUndefined();
		expect(doubts(["x"])).toMatch(/schema at \/claims\/0\/doubts\/0/);
	});

	it("refuses a check that is not one record ID", () => {
		expect(check("verification", payload({ from: one, probed: [], checks: [lensRecord("5")] }))).toMatch(
			/^does not match its schema/,
		);
		expect(check("verification", payload({ from: one, probed: [], checks: "x" }))).toMatch(
			/^does not match its schema/,
		);
	});
});
