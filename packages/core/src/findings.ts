import { createHash } from "node:crypto";
import { posix } from "node:path";
import Type, { type Static } from "typebox";
import Value from "typebox/value";
import type { Revision } from "./changeset.ts";
import {
	type Resolution,
	resolutionOrder,
	resolutionSchema,
	type Severity,
	severitySchema,
	stricter,
} from "./config.ts";
import { outcomeMarks, resolutionMarks, severityMarks, verifierMark, verifierMarks } from "./emoji.ts";
import { FindingError } from "./errors.ts";
import {
	evidenceLocationSchema,
	evidenceRevisionSchema,
	evidenceRoleSchema,
	findingEvidenceSchema,
} from "./evidence.ts";
import { isLensFile, melianPaths } from "./paths.ts";
import type { DiffLines, Placement } from "./publication.ts";
import {
	describeDecision,
	describeInheritance,
	describeKind,
	evidenceLines,
	messageContinuation,
	plural,
	prose,
	Rendering,
	severityColor,
	visibleText,
} from "./render.ts";
import { lesser, type ResolutionClaim, type ResolutionSource, ResolutionWalk } from "./resolution.ts";
import {
	injectionAttemptRuleId,
	trustFloorProtects,
	type Verification,
	VerificationState,
	verificationSchema,
} from "./verification.ts";

export { evidenceLocationSchema, evidenceRevisionSchema, evidenceRoleSchema, findingEvidenceSchema };

const strict = { additionalProperties: false } as const;
const text = Type.String({ minLength: 1 });
const line = Type.Integer({ minimum: 1 });
const count = Type.Integer({ minimum: 0 });
const idSchema = Type.String({ pattern: "^[0-9a-f]{16}$" });

// Whether the change introduced the finding, as its status line says it.
const causeWords: Readonly<Record<Cause, string>> = {
	introduced: "New in this change",
	affected: "Caused by this change",
	"pre-existing": "Predates this change",
};

/** The `partialFingerprints` key under which a SARIF result carries Melian's stable ID. */
export const fingerprintKey = "melian/v1";

/** The JSON Schema of a SARIF `level`. Melian never emits `none`, which SARIF reserves for results that are not failures. */
export const sarifLevelSchema = Type.Union([Type.Literal("error"), Type.Literal("warning"), Type.Literal("note")]);

/** The JSON Schema of a {@link Cause}. */
export const causeSchema = Type.Union([
	Type.Literal("introduced"),
	Type.Literal("affected"),
	Type.Literal("pre-existing"),
]);

/** The JSON Schema of a {@link FindingStatus}. */
export const findingStatusSchema = Type.Union([
	Type.Literal("new"),
	Type.Literal("open"),
	Type.Literal("resolved"),
	Type.Literal("dismissed"),
	Type.Literal("stale"),
]);

const sha256 = Type.String({ pattern: "^[0-9a-f]{64}$" });

/** The JSON Schema of a {@link ProvingHunk}. */
export const provingHunkSchema = Type.Object({ file: text, hash: sha256 }, strict);

/** The JSON Schema of a {@link FindingTrigger}. */
export const findingTriggerSchema = Type.Object(
	{
		file: text,
		index: count,
		snippet: Type.Optional(Type.String()),
		hash: Type.Optional(sha256),
		proof: Type.Optional(Type.Array(provingHunkSchema, { minItems: 1 })),
	},
	strict,
);

/** The JSON Schema of a {@link FindingExplanation}. */
export const findingExplanationSchema = Type.Object({ what: text, whyHere: text, whatToDo: text }, strict);

/** The JSON Schema of a {@link FindingSource}. */
export const findingSourceSchema = Type.Object({ check: text, version: Type.Optional(text) }, strict);

/**
 * Why a finding was dismissed: the finding is wrong, it is right and stays, other code handles it, or, of planted text
 * alone, it was right and the text is gone at the commit it is dismissed at, or the change still shows it and a person
 * read that one version.
 */
export const dismissalKinds = ["false-positive", "wont-fix", "mitigated-elsewhere", "removed", "vouched"] as const;
export type DismissalKind = (typeof dismissalKinds)[number];

/** The JSON Schema of a {@link DismissalKind}. */
export const dismissalKindSchema = Type.Union([
	Type.Literal("false-positive"),
	Type.Literal("wont-fix"),
	Type.Literal("mitigated-elsewhere"),
	Type.Literal("removed"),
	Type.Literal("vouched"),
]);

/** The JSON Schema of a {@link FindingDismissal}. */
export const findingDismissalSchema = Type.Object(
	{
		by: text,
		reason: text,
		at: text,
		inheritedFrom: Type.Optional(idSchema),
		kind: Type.Optional(dismissalKindSchema),
		mitigatedBy: Type.Optional(Type.Array(text, { minItems: 1 })),
	},
	strict,
);

/** The JSON Schema of an {@link AlsoReportedAs}. */
export const alsoReportedAsSchema = Type.Object(
	{
		id: idSchema,
		ruleId: text,
		check: text,
		severity: Type.Optional(severitySchema),
		dismissed: Type.Optional(Type.Literal(true)),
		dismissal: Type.Optional(findingDismissalSchema),
	},
	strict,
);

/** The JSON Schema of a {@link MemberClaim}. */
export const memberClaimSchema = Type.Object(
	{
		id: idSchema,
		ruleId: text,
		source: findingSourceSchema,
		severity: Type.Optional(severitySchema),
		failureScenario: Type.Optional(text),
		evidence: Type.Optional(findingEvidenceSchema),
		verification: Type.Optional(verificationSchema),
	},
	strict,
);

/** The JSON Schema of a {@link PastDismissal}. */
export const pastDismissalSchema = Type.Object(
	{
		by: Type.String(),
		reason: Type.String(),
		at: Type.String(),
		kind: Type.Optional(dismissalKindSchema),
		mitigatedBy: Type.Optional(Type.Array(text, { minItems: 1 })),
		reopenedRevision: Type.Optional(text),
		replacedAt: Type.Optional(text),
	},
	strict,
);

/**
 * The JSON Schema of a {@link GuardrailMatch}: the configured rules a guardrail finding matched, by name, or the class
 * of a policy-change notice, with `resolution` set when the change is to a `resolution` key or a lens's declared one.
 */
export const guardrailMatchSchema = Type.Union([
	Type.Object({ rules: Type.Array(text, { minItems: 1 }) }, strict),
	Type.Object(
		{
			notice: Type.Union([Type.Literal("policy"), Type.Literal("analyser")]),
			resolution: Type.Optional(Type.Literal(true)),
		},
		strict,
	),
]);

const entryKey = Type.Object(
	{
		entry: Type.Union([
			Type.Literal("rule"),
			Type.Literal("check"),
			Type.Literal("table"),
			Type.Literal("lens-default"),
			Type.Literal("built-in"),
		]),
		key: Type.Optional(text),
	},
	strict,
);

const trustFloorSchema = Type.Object(
	{
		id: idSchema,
		source: findingSourceSchema,
		ruleId: text,
		path: text,
		severity: severitySchema,
		action: Type.Union([Type.Literal("lowered"), Type.Literal("refuted")]),
		minimum: resolutionSchema,
		verification: verificationSchema,
	},
	strict,
);

/** The JSON Schema of a {@link DecidedBy}. */
export const decidedBySchema = Type.Object(
	{
		file: Type.Optional(text),
		lens: Type.Optional(text),
		check: text,
		rule: Type.Optional(text),
		requirement: entryKey,
		ceiling: Type.Optional(entryKey),
		cap: Type.Optional(
			Type.Union([Type.Literal("pre-existing"), Type.Literal("unproven-cause"), Type.Literal("unverified")]),
		),
		capBy: Type.Optional(Type.Object({ file: text, key: text }, strict)),
		trustFloor: Type.Optional(Type.Array(trustFloorSchema, { minItems: 1 })),
		floor: Type.Optional(
			Type.Union([
				Type.Literal("policy-change"),
				Type.Literal("injection-attempt"),
				Type.Literal("pre-existing-important"),
				Type.Literal("lowered-trust"),
				Type.Literal("refuted-trust"),
			]),
		),
	},
	strict,
);

/** The JSON Schema of {@link FindingProperties}. Unknown keys are rejected, so a misspelt optional key is not lost. */
export const findingPropertiesSchema = Type.Object(
	{
		id: idSchema,
		path: text,
		occurrence: Type.Optional(count),
		discriminator: Type.Optional(text),
		cause: causeSchema,
		failureScenario: Type.Optional(text),
		evidence: Type.Optional(findingEvidenceSchema),
		trigger: Type.Optional(findingTriggerSchema),
		severity: severitySchema,
		originalSeverity: Type.Optional(severitySchema),
		resolvedAtOriginal: Type.Optional(Type.Literal(true)),
		confidence: Type.Optional(Type.Number({ minimum: 0, maximum: 1 })),
		verification: Type.Optional(verificationSchema),
		resolution: Type.Optional(resolutionSchema),
		decidedBy: Type.Optional(decidedBySchema),
		guardrail: Type.Optional(guardrailMatchSchema),
		status: findingStatusSchema,
		dismissal: Type.Optional(findingDismissalSchema),
		pastDismissals: Type.Optional(Type.Array(pastDismissalSchema)),
		likelyDismissedAs: Type.Optional(Type.Object({ id: idSchema }, strict)),
		explanation: findingExplanationSchema,
		source: findingSourceSchema,
		reportedBy: Type.Optional(Type.Array(findingSourceSchema, { minItems: 1 })),
		alsoReportedAs: Type.Optional(Type.Array(alsoReportedAsSchema)),
		otherClaims: Type.Optional(Type.Array(memberClaimSchema)),
	},
	strict,
);

const region = Type.Object(
	{
		startLine: line,
		endLine: Type.Optional(line),
		startColumn: Type.Optional(line),
		endColumn: Type.Optional(line),
		snippet: Type.Optional(Type.Object({ text: Type.String() }, strict)),
	},
	strict,
);

/** The JSON Schema of a {@link FindingLocation}: a SARIF `location` with a physical location. */
export const findingLocationSchema = Type.Object(
	{
		physicalLocation: Type.Object({ artifactLocation: Type.Object({ uri: text }, strict), region }, strict),
	},
	strict,
);

/**
 * The JSON Schema of a {@link Finding}: a SARIF 2.1.0 `result` with Melian's extensions in its property bag. Every
 * object lists the SARIF members Melian supports and rejects any other, so a result from outside cannot smuggle data
 * into storage.
 */
export const findingSchema = Type.Object(
	{
		ruleId: text,
		level: sarifLevelSchema,
		message: Type.Object({ text }, strict),
		locations: Type.Array(findingLocationSchema, { minItems: 1 }),
		partialFingerprints: Type.Object({ [fingerprintKey]: idSchema }, strict),
		properties: findingPropertiesSchema,
	},
	strict,
);

const logResultSchema = Type.Object({ ...findingSchema.properties, ruleIndex: count }, strict);

/** The longest reason a dismissal may give, in UTF-16 code units. */
export const maxDismissalReasonLength = 1000;

/** The longest failure scenario a lens may report, in UTF-16 code units. */
export const maxFailureScenarioLength = 2000;

/** The most evidence locations one finding may carry. */
export const maxEvidenceLocations = 10;

/** The most lines one evidence location may span, so it names the code that matters rather than a whole file. */
export const maxEvidenceLines = 60;

/** The most bytes of JSON, quotes aside, a snippet a lens finding stores may take, the cut marker included. */
export const maxSnippetBytes = 2048;

// The bytes `text` takes in a stored record.
function storedBytes(text: string): number {
	return Buffer.byteLength(JSON.stringify(text));
}

/**
 * The most bytes the text a lens writes in one finding may take as Melian stores it. With every snippet at
 * {@link maxSnippetBytes} and every path at {@link maxPathBytes}, the findings a lens may report then fit one record.
 */
export const maxFindingTextBytes = 16_384;

/**
 * Why a finding's text is past {@link maxFindingTextBytes}, or `undefined` when it is not. It names fields and sizes and
 * quotes none of the text. A finding's bytes from the head, its paths and snippets, have bounds of their own.
 */
export function findingTextRefusal({
	explanation: { what, why, fix },
	failureScenario,
}: Pick<ReportFindingInput, "explanation" | "failureScenario">): string | undefined {
	const fields = [
		{ name: "explanation.what", bytes: 2 * storedBytes(what), note: " (stored twice, as the headline too)" },
		{ name: "explanation.why", bytes: storedBytes(why), note: "" },
		{ name: "explanation.fix", bytes: storedBytes(fix), note: "" },
		{ name: "failureScenario", bytes: storedBytes(failureScenario), note: "" },
	];
	const total = fields.reduce((sum, { bytes }) => sum + bytes, 0);
	if (total <= maxFindingTextBytes) return undefined;
	const [first, second, third] = fields
		.sort((a, b) => b.bytes - a.bytes)
		.map(({ name, bytes, note }) => `${name} ${bytes} bytes${note}`);
	return `report_finding was not recorded: its text takes ${total} bytes as Melian stores it, and a finding may take ${maxFindingTextBytes}. The largest fields are ${first}, ${second} and ${third}. Shorten them and report the finding again; it keeps its ID, and this report did not count against your findings budget.`;
}

const cutMarker = " [cut at 2 KiB]";

/**
 * A snippet as a finding stores it, for display: the snippet itself when its JSON fits in {@link maxSnippetBytes};
 * otherwise its longest prefix that ends on a character boundary and leaves room for the marker ` [cut at 2 KiB]`, then
 * the marker. One long line repeated across a finding's locations then stores kilobytes, not megabytes. Identity never
 * reads the cut copy: a finding's ID and its trigger's {@link snippetHash} come from the whole snippet.
 */
export function capSnippet(snippet: string): string {
	if (storedBytes(snippet) - 2 <= maxSnippetBytes) return snippet;
	let kept = "";
	let left = maxSnippetBytes - cutMarker.length;
	for (const character of snippet) {
		left -= storedBytes(character) - 2;
		if (left < 0) break;
		kept += character;
	}
	return `${kept}${cutMarker}`;
}

// Whether `text` is a snippet capSnippet cut, so the whole snippet its finding's ID came from is gone. A cut leaves at
// most five bytes of the cap unused, since JSON writes no character in more than six. An older Melian cut by UTF-8,
// which is never longer than the JSON, so its cuts pass this too.
export function wasCut(text: string): boolean {
	return text.endsWith(cutMarker) && storedBytes(text) - 2 > maxSnippetBytes - 6;
}

const uncut = (text: string) => (wasCut(text) ? text.slice(0, -cutMarker.length) : text);

/**
 * The JSON Schema of a {@link ReportFindingInput}: what a lens supplies through its `report_finding` tool, and nothing
 * else. Melian derives the rest of the finding.
 */
export const reportFindingInputSchema = Type.Object(
	{
		file: Type.String({ minLength: 1, description: "Repository-relative path of the flagged file at head" }),
		line: Type.Integer({ minimum: 1, description: "First flagged line at head" }),
		endLine: Type.Optional(Type.Integer({ minimum: 1, description: "Last flagged line at head" })),
		rule: Type.String({ minLength: 1, description: "One of the rules this lens declares" }),
		severity: severitySchema,
		explanation: Type.Object(
			{
				what: Type.String({ minLength: 1, description: "What is wrong" }),
				why: Type.String({ minLength: 1, description: "Why it matters in this change" }),
				fix: Type.String({ minLength: 1, description: "What the author should do" }),
			},
			strict,
		),
		failureScenario: Type.String({
			minLength: 1,
			maxLength: maxFailureScenarioLength,
			pattern: "\\S",
			description:
				"The concrete input, state, or sequence of calls that makes the code fail, and the wrong outcome it produces. Prose",
		}),
		evidence: Type.Array(
			Type.Object(
				{
					file: Type.String({ minLength: 1, description: "Repository-relative path at the named revision" }),
					line: Type.Integer({ minimum: 1, description: "First line at the named revision" }),
					endLine: Type.Optional(Type.Integer({ minimum: 1, description: "Last line at the named revision" })),
					role: Type.Union([Type.Literal("cause"), Type.Literal("context")], {
						description:
							"cause: the code that brings the failure about; context: code the claim reads but does not blame",
					}),
					revision: Type.Optional(
						Type.Union([Type.Literal("head"), Type.Literal("base")], {
							description: "head by default; base for lines this change deleted, read from the base commit",
						}),
					),
				},
				strict,
			),
			{
				minItems: 1,
				maxItems: maxEvidenceLocations,
				description:
					"The code the claim rests on, as locations, never prose. A finding outside the change is caused by it only when a cause location overlaps lines the change added, modified, or deleted, or names a file it renamed without editing, unless it only moved the finding's own file",
			},
		),
		refuted: Type.Optional(
			Type.String({
				pattern: "^[0-9a-f]{16}$",
				description:
					"Only for a finding an earlier, quicker look reported that you were asked to check: its ID, as you were given it, when the code shows it is not a defect. Report it at the finding's file, lines, and rule, with failureScenario saying why it cannot fail and evidence holding the code that prevents it",
			}),
		),
		probe: Type.Optional(
			Type.String({
				pattern: "^p[0-9]+$",
				description:
					"Only in a level that runs probes: the ID run_probe returned for the probe that shows this finding, one that failed",
			}),
		),
		corrects: Type.Optional(
			Type.Boolean({
				description:
					"Only to lower a finding you already reported: true says this report corrects it. Leave it out for a different defect, and report that one at different lines",
			}),
		),
	},
	strict,
);

/** The URI of the SARIF 2.1.0 JSON Schema, as `$schema` in a {@link FindingsLog}. */
export const sarifSchemaUri = "https://json.schemastore.org/sarif-2.1.0.json";

/** The JSON Schema of a {@link SarifLog}. */
export const findingsLogSchema = Type.Object(
	{
		$schema: Type.Optional(Type.String()),
		version: Type.Literal("2.1.0"),
		runs: Type.Array(
			Type.Object(
				{
					tool: Type.Object(
						{
							driver: Type.Object(
								{
									name: Type.Literal("Melian"),
									informationUri: Type.Optional(Type.String()),
									rules: Type.Array(Type.Object({ id: text }, strict)),
								},
								strict,
							),
						},
						strict,
					),
					results: Type.Array(logResultSchema),
				},
				strict,
			),
			{ minItems: 1, maxItems: 1 },
		),
	},
	strict,
);

/**
 * What a lens reports for one finding: a location, a rule from those the lens declares, a severity, an explanation, a
 * failure scenario, and evidence locations. Melian derives the rest so that a finding's identity never depends on the
 * model's wording: the snippet is read from the head revision at the reported lines, never taken from the model, and
 * each evidence location's snippet from the revision it names; `source` is the lens and its version; `cause` is
 * {@link Revision.classifyCause} of the location and its evidence; `resolution` comes from configuration; and `status`
 * from the findings document. {@link FindingInput} is the full internal input.
 */
export type ReportFindingInput = Static<typeof reportFindingInputSchema>;

/** A SARIF `level`. */
export type SarifLevel = Static<typeof sarifLevelSchema>;

/**
 * Why a finding is in scope.
 *
 * - `introduced`: in the code the changeset added or changed. Can block.
 * - `affected`: outside the changed code, but broken by it, as a `cause` location in `properties.evidence` shows. Can
 *   block.
 * - `pre-existing`: outside the changed code and not shown to be caused by it. Never blocks.
 */
export type Cause = Static<typeof causeSchema>;

/** The causes a location alone can prove. Only evidence makes a finding `affected`. */
export type LocationCause = Exclude<Cause, "affected">;

/** Where a finding stands across revisions. Melian assigns `new`, and `dismissed` once someone dismisses it. */
export type FindingStatus = Static<typeof findingStatusSchema>;

/**
 * The diff hunk that caused a finding, named as a {@link Hunk} names itself: its `file` and its `index` within that
 * file. `snippet` is the changed code as the producer saw it, perhaps cut for storage; `hash`, when present, is the
 * {@link snippetHash} of that code whole. A dismissed finding reopens when the whole code's {@link normaliseSnippet}
 * changes, not when the hunk moves. An `affected` finding's trigger names the first hunk that proves its cause, by file
 * then index, with that hunk's added lines as its `snippet`, and has no `hash`: its `proof` lists every proving hunk
 * as a {@link ProvingHunk}, and its dismissal reopens only when one of those hunks changes.
 * A policy notice instead hashes `blob:` followed by Git's head blob ID, with index zero, so any blob change reopens it.
 */
export type FindingTrigger = Static<typeof findingTriggerSchema>;

/**
 * A hunk that proves an `affected` finding's cause: its file, and the {@link snippetHash} of its added and removed lines,
 * each keeping its `+` or `-`. It names no index, so a hunk that moves within its file still proves the cause.
 */
export type ProvingHunk = Static<typeof provingHunkSchema>;

/** What an evidence location says about its lines: `cause` blames them for the failure, `context` only reads them. */
export type EvidenceRole = Static<typeof evidenceRoleSchema>;

/** A run of lines a finding rests on, both ends inclusive and 1-based, in one file on one side of its revision. */
export type CitedRegion = {
	readonly path: string;
	readonly side: EvidenceRevision;
	readonly startLine: number;
	readonly endLine: number;
};

/** Which commit an evidence location's lines are read from: the head, or the base for lines the change deleted. */
export type EvidenceRevision = Static<typeof evidenceRevisionSchema>;

/**
 * Lines a finding's claim rests on, at the head or the base, with the role they play and `snippet` read from that
 * revision at those lines, never written by the producer. A `cause` location overlapping the change is what makes a
 * finding outside the diff `affected`. `deleted` marks a base location whose lines the change deleted or replaced, or
 * whose file it renamed without editing when it did not only move the finding's own file, as Melian found when it
 * read the location; a base location without it names code the change left alone. `proves` marks a `cause` location
 * that overlaps the change by {@link Revision.causeOverlap}, the location that makes the finding `affected`, so a merge
 * can keep it when it must cut others.
 */
export type EvidenceLocation = Static<typeof evidenceLocationSchema>;

/** A finding's evidence: one or more {@link EvidenceLocation}s. */
export type FindingEvidence = Static<typeof findingEvidenceSchema>;

/**
 * Who dismissed a finding, why, and when, as an ISO 8601 timestamp. Present on a finding whose status is `dismissed`.
 * `by` is whoever the host says dismissed it; the CLI records the git author.
 */
export type FindingDismissal = Static<typeof findingDismissalSchema>;

/**
 * A dismissal that no longer stands, kept so its reason and kind are not lost: `reopenedRevision` names the revision
 * whose trigger changed materially and reopened the finding, and `replacedAt` the time a later dismissal replaced it.
 */
export type PastDismissal = Static<typeof pastDismissalSchema>;

/**
 * A dismissal's reason without surrounding whitespace, each line break a plain `\n`: a lone carriage return ends a
 * line in markdown too, so it would let a reason break out of the one line a pull request reply gives it. Throws {@link FindingError} `invalidDismissal` when it is blank
 * or longer than {@link maxDismissalReasonLength}.
 */
export function dismissalReason(reason: string): string {
	const trimmed = reason.replace(/\r\n?/g, "\n").trim();
	if (trimmed === "") {
		throw new FindingError("invalidDismissal", "a dismissal needs a reason", {
			path: "/properties/dismissal/reason",
		});
	}
	if (trimmed.length > maxDismissalReasonLength) {
		throw new FindingError(
			"invalidDismissal",
			`a dismissal's reason is ${trimmed.length} characters; the most is ${maxDismissalReasonLength}`,
			{ path: "/properties/dismissal/reason" },
		);
	}
	return trimmed;
}

/** A finding's explanation for the author: what is wrong, why it matters in this change, and what to do. */
export type FindingExplanation = Static<typeof findingExplanationSchema>;

/** The check that produced a finding, and the version of the lens or question set it ran. */
export type FindingSource = Static<typeof findingSourceSchema>;

/**
 * A report of the same defect that a finding lists: its ID, rule, check, and the severity it reported. A report
 * adjudication merged into the finding has no `dismissed`; a dismissed report a live finding never absorbed is listed
 * with `dismissed: true`, so a reader sees the defect was answered once under another rule. A report that was
 * dismissed itself carries its own `dismissal`, so merging two reports dismissed apart never gives one the other's
 * reason. A verdict recorded before Melian kept severities has none.
 */
export type AlsoReportedAs = Static<typeof alsoReportedAsSchema>;

/**
 * The claim of a finding or sighting merged into another, kept whole beside the speaker's in
 * `properties.otherClaims`: who made it, and its own failure scenario and evidence, so a verifier judges each claim
 * with its own proof.
 */
export type MemberClaim = Static<typeof memberClaimSchema>;

/**
 * What a guardrail finding matched, outside its ID: `rules` names the configured rules, so resolution can key one as
 * `guardrail/<name>/<rule>`; `notice` is the class of a policy-change notice, keyed
 * `guardrail/policy-change-review/<class>`. A notice with `resolution` reports a change to a `resolution` key in a
 * `melian.yaml`, or to a lens's declared resolution, which no entry under `guardrails` may move.
 */
export type GuardrailMatch = Static<typeof guardrailMatchSchema>;

/**
 * Which file and entry decided a finding's resolution, as adjudication recorded it: the `melian.yaml` that spoke, or
 * the lens whose declared default applied; the check and rule of the report it decided for; the entry the requirement
 * came from and the ceiling in force; and the cap or floor that then moved the result, with the file and key that set a
 * `preExisting` cap when one did.
 */
export type DecidedBy = Static<typeof decidedBySchema>;

/**
 * What a finding requires, and what decided it. `resolvedAtOriginal` says a lowered report resolved at the lens's
 * severity, because its keys silence the lowered one and a lowering never silences a finding. `lifted` marks a
 * display-only important outcome; it is not stored on the finding.
 */
export interface FindingDecision {
	readonly resolution: Resolution;
	readonly decidedBy: DecidedBy;
	readonly resolvedAtOriginal?: boolean;
	readonly lifted?: boolean;
}

type ProtectedMinimum = NonNullable<DecidedBy["trustFloor"]>[number] & { readonly lifted?: boolean };

/** Melian's extensions to a SARIF `result`, carried in its property bag. */
export type FindingProperties = Static<typeof findingPropertiesSchema>;

/** Where a finding points: a file, as a URI relative to the repository root, and a line region, with an optional snippet. */
export type FindingLocation = Static<typeof findingLocationSchema>;

/** A {@link Finding} as JSON: a SARIF 2.1.0 `result`, as a Pi Durable document stores it and a SARIF log carries it. */
export type StoredFinding = Static<typeof findingSchema>;

/**
 * A SARIF 2.1.0 log of one Melian run, as JSON. The driver lists each rule once, and each result names its rule by
 * `ruleIndex` as well as `ruleId`, which GitHub code scanning reads for rule metadata.
 */
export type SarifLog = Static<typeof findingsLogSchema>;

// The repository-relative posix form of a path: `./src//run.ts` becomes `src/run.ts`. Refuses what is not one.
export function canonicalPath(path: string, pointer = "/properties/path"): string {
	const segments = path.split("/").filter((segment) => segment !== "" && segment !== ".");
	const problem = path.startsWith("/")
		? "is absolute"
		: path.includes("\\")
			? "uses a backslash; use forward slashes"
			: segments.includes("..")
				? "escapes the repository"
				: segments.length === 0
					? "names no file"
					: path.isWellFormed()
						? undefined
						: "is not well-formed Unicode";
	if (problem !== undefined) {
		throw new FindingError("invalidPath", `${JSON.stringify(path)} ${problem}`, { path: pointer });
	}
	return segments.join("/");
}

// Percent-encodes each segment of a canonical path; decodeURIComponent on each segment reverses it.
function repositoryUri(path: string): string {
	return path.split("/").map(encodeURIComponent).join("/");
}

function requireCanonical(path: string, pointer: string): void {
	if (canonicalPath(path, pointer) !== path) {
		throw new FindingError("invalidPath", `${JSON.stringify(path)} is not in canonical form`, { path: pointer });
	}
}

/** What a finding's stable ID is computed from. */
export interface FindingIdInput {
	/** The repository-relative path, with forward slashes. */
	readonly file: string;
	readonly rule: string;
	/** The flagged code, or empty when the finding has none. Whitespace is collapsed before hashing. */
	readonly snippet: string;
	/**
	 * With a snippet: the zero-based ordinal of this snippet among identical normalised snippets in the file at head,
	 * in line order. {@link snippetOccurrence} counts it.
	 */
	readonly occurrence?: number;
	/**
	 * Without a snippet: what tells this finding apart from others with the same file and rule, such as the enclosing
	 * symbol or the hunk index.
	 */
	readonly discriminator?: string;
}

const word = /[\p{L}\p{M}\p{N}_$]/u;

// Normalises like normaliseSnippet, and records for each output code unit the source offset it came from.
function normaliseWithOffsets(source: string): { text: string; offsets: number[] } {
	let text = "";
	const offsets: number[] = [];
	let space = false;
	let previous = "";
	for (let index = 0; index < source.length; ) {
		const char = String.fromCodePoint(source.codePointAt(index)!);
		if (/\s/u.test(char)) {
			space = true;
		} else {
			if (space && word.test(previous) && word.test(char)) {
				text += " ";
				offsets.push(index);
			}
			text += char;
			for (let unit = 0; unit < char.length; unit++) offsets.push(index + unit);
			space = false;
			previous = char;
		}
		index += char.length;
	}
	return { text, offsets };
}

/**
 * The form of a snippet that {@link findingId} hashes: all whitespace removed, except that a run of whitespace between
 * two word characters (letters, marks, digits, `_`, and `$`) becomes one space. Two snippets that normalise alike are
 * the same code, so `foo(a, b)` and the same call wrapped one argument per line are one snippet, while `return x` keeps
 * its space.
 */
export function normaliseSnippet(snippet: string): string {
	return normaliseWithOffsets(snippet).text;
}

/** The sha256, in hex, of {@link normaliseSnippet} of `snippet`: two snippets that normalise alike hash alike. */
export function snippetHash(snippet: string): string {
	return createHash("sha256").update(normaliseSnippet(snippet)).digest("hex");
}

/** How many hex digits of its hash a finding's ID keeps. */
export const findingIdDigits = 16;
/** A finding's ID, which keys its dismissal. */
export const findingIdPattern = `^[0-9a-f]{${findingIdDigits}}$`;

/**
 * The stable ID of a finding: the first 16 hex characters of a sha256 over the length-prefixed file, rule,
 * {@link normaliseSnippet} of the snippet, and the occurrence or discriminator.
 *
 * Line numbers are not an input, so a finding keeps its ID when an edit above it shifts its lines, or when a formatter
 * reindents or rewraps the flagged code. Changing one token of the flagged code, such as `eval(input)` to `eval(body)`,
 * changes the ID, and so does moving the code to another file or reporting it under another rule. Inserting an
 * identical snippet earlier in the file renumbers the occurrences after it.
 *
 * Throws {@link FindingError} `missingDiscriminator` when a finding with a snippet has no occurrence, or one without a
 * snippet has no discriminator.
 */
export function findingId({ file, rule, snippet, occurrence, discriminator }: FindingIdInput): string {
	const normalised = normaliseSnippet(snippet);
	let distinguisher: string;
	if (normalised !== "") {
		if (occurrence === undefined || !Number.isInteger(occurrence) || occurrence < 0) {
			throw new FindingError("missingDiscriminator", "a finding with a snippet needs its occurrence in the file", {
				path: "/properties/occurrence",
			});
		}
		distinguisher = String(occurrence);
	} else {
		if (discriminator === undefined || discriminator === "") {
			throw new FindingError("missingDiscriminator", "a finding without a snippet needs a discriminator", {
				path: "/properties/discriminator",
			});
		}
		distinguisher = discriminator;
	}
	// Length-prefixed, so no character inside a field, NUL included, can move text from one field to the next.
	const input = [file, rule, normalised, distinguisher].map((field) => `${field.length}:${field}`).join("");
	return createHash("sha256").update(input).digest("hex").slice(0, findingIdDigits);
}

/** Where a snippet sits in a file: its first line and, optionally, its first column and last line. 1-based. */
export interface SnippetRegion {
	readonly startLine: number;
	readonly startColumn?: number;
	readonly endLine?: number;
}

function lineStarts(source: string): number[] {
	const starts = [0];
	for (let index = source.indexOf("\n"); index !== -1; index = source.indexOf("\n", index + 1)) starts.push(index + 1);
	return starts;
}

/**
 * The zero-based ordinal of the snippet at `region` among identical normalised snippets in `source`, the file's text at
 * head, counted in line order. This is a finding's `occurrence`.
 *
 * Throws {@link FindingError} `snippetNotFound` when the snippet is empty or does not start inside the region.
 */
export function snippetOccurrence(source: string, snippet: string, region: SnippetRegion): number {
	const target = normaliseSnippet(snippet);
	const { text, offsets } = normaliseWithOffsets(source);
	const starts = lineStarts(source);
	const from = (starts[region.startLine - 1] ?? source.length) + (region.startColumn ?? 1) - 1;
	const last = region.endLine ?? region.startLine;
	const until = starts[last] ?? source.length + 1;
	let ordinal = 0;
	for (let match = target === "" ? -1 : text.indexOf(target); match !== -1; match = text.indexOf(target, match + 1)) {
		const offset = offsets[match]!;
		if (offset >= until) break;
		if (offset >= from) return ordinal;
		ordinal++;
	}
	throw new FindingError("snippetNotFound", `the snippet does not start on lines ${region.startLine}-${last}`, {
		path: "/locations/0/physicalLocation/region/snippet",
	});
}

/** The 1-based line `snippet` first starts on in `source`, whatever its whitespace, or `undefined` where it is not or is empty. */
export function snippetLine(source: string, snippet: string): number | undefined {
	return snippetLines(source, snippet, 1)[0]?.startLine;
}

/** The 1-based lines `snippet` takes in `source`, whatever its whitespace, each time it is there, up to `most` times. */
export function snippetLines(
	source: string,
	snippet: string,
	most: number,
): { readonly startLine: number; readonly endLine: number }[] {
	const target = normaliseSnippet(snippet);
	const { text, offsets } = normaliseWithOffsets(source);
	const starts = lineStarts(source);
	const found: { startLine: number; endLine: number }[] = [];
	let line = 1;
	for (let match = target === "" ? -1 : text.indexOf(target); match !== -1; match = text.indexOf(target, match + 1)) {
		if (found.length === most) break;
		// Past the last line there is no start, and no number compares with that.
		while (starts[line]! <= offsets[match]!) line++;
		let endLine = line;
		while (starts[endLine]! <= offsets[match + target.length - 1]!) endLine++;
		found.push({ startLine: line, endLine });
	}
	return found;
}

const levels: Readonly<Record<Severity, SarifLevel>> = {
	P0: "error",
	P1: "error",
	P2: "warning",
	P3: "note",
	nit: "note",
};

/**
 * The SARIF level for a severity: `P0` and `P1` are `error`, `P2` is `warning`, `P3` and `nit` are `note`.
 *
 * The mapping follows the default resolution, so a SARIF consumer such as GitHub code scanning shows blocking findings
 * as errors. It does not follow a repository's resolution configuration: the level says how serious a finding is, and
 * `properties.resolution` says what it requires.
 */
export function levelForSeverity(severity: Severity): SarifLevel {
	return levels[severity];
}

/** What {@link Finding.create} builds a finding from. Optional fields are left out of the finding when absent. */
export interface FindingInput {
	readonly rule: string;
	readonly message: string;
	/** The repository-relative path, with forward slashes. */
	readonly file: string;
	readonly startLine: number;
	readonly endLine?: number;
	readonly startColumn?: number;
	readonly endColumn?: number;
	/** The flagged code, whole, as it appears at head. Part of the ID; the finding stores it cut by {@link capSnippet}. */
	readonly snippet?: string;
	/** Required with a snippet: its ordinal among identical snippets in the file, from {@link snippetOccurrence}. */
	readonly occurrence?: number;
	/** Required without a snippet: what tells this finding apart, such as the enclosing symbol or the hunk index. */
	readonly discriminator?: string;
	/**
	 * Usually {@link Revision.classifyCause} of the location and its evidence. `affected` needs a `cause` location in
	 * `evidence`; this function cannot see the change, so the caller confirms that location overlaps it.
	 */
	readonly cause: Cause;
	/** The input, state, or sequence that makes the code fail, and the wrong outcome. Every lens finding has one. */
	readonly failureScenario?: string;
	/** The code the claim rests on. Every lens finding has some; a static or guardrail finding has none. */
	readonly evidence?: FindingEvidence;
	readonly trigger?: FindingTrigger;
	readonly severity: Severity;
	readonly confidence?: number;
	/** The verifier judgement; never changes identity. {@link Finding.verifiedAs} applies a lowering it holds. */
	readonly verification?: Verification;
	/** What the finding requires. Only adjudication sets it; a producer leaves it out, and the finding is unresolved. */
	readonly resolution?: Resolution;
	/** What a guardrail finding matched. Never part of the ID. */
	readonly guardrail?: GuardrailMatch;
	/** Defaults to `new`. */
	readonly status?: FindingStatus;
	readonly explanation: FindingExplanation;
	readonly source: FindingSource;
}

// A JSON round trip drops undefined-valued keys; dropping them first keeps a finding equal to its stored copy.
function withoutUndefined(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(withoutUndefined);
	if (value === null || typeof value !== "object") return value;
	return Object.fromEntries(
		Object.entries(value)
			.filter(([, each]) => each !== undefined)
			.map(([key, each]) => [key, withoutUndefined(each)]),
	);
}

const severityRank: Readonly<Record<Severity, number>> = { P0: 0, P1: 1, P2: 2, P3: 3, nit: 4 };

function sameLocation(left: EvidenceLocation, right: EvidenceLocation): boolean {
	return (
		left.file === right.file &&
		left.startLine === right.startLine &&
		(left.endLine ?? left.startLine) === (right.endLine ?? right.startLine) &&
		left.role === right.role &&
		left.revision === right.revision
	);
}

// The speaker's evidence with the prover's `cause` locations it lacks, ten in all, those marked `proves` first. At
// least one of those stays, taking the speaker's last place if the speaker cites ten, so the merged cause never lacks
// its proof.
function withProof(own: FindingEvidence | undefined, proof: readonly EvidenceLocation[]): FindingEvidence | undefined {
	const cited = own ?? [];
	const missing = proof
		.filter((location) => !cited.some((each) => sameLocation(each, location)))
		.sort((left, right) => Number(right.proves === true) - Number(left.proves === true));
	if (missing.length === 0) return own;
	const imported = missing.slice(0, Math.max(maxEvidenceLocations - cited.length, 1));
	return [...cited.slice(0, maxEvidenceLocations - imported.length), ...imported];
}

/**
 * The message Melian stores for a Biome or tsc result of Melian rule `rule`, in place of the tool's own text, which can
 * quote files outside the checkout.
 */
export function withheldToolText(check: "static.biome" | "static.tsc", rule: string): string {
	// tsc may have checked a named project, or the projects a solution references, so the sentence points there.
	const [name, command] =
		check === "static.biome" ? ["Biome", "biome lint"] : ["tsc", "tsc --noEmit with the project Melian checked"];
	return `${name} reports ${rule} here. Melian keeps none of ${name}'s text; run ${command} at this commit to read its message.`;
}

/**
 * One objection, as a SARIF 2.1.0 `result`: a runtime view over a {@link StoredFinding}, holding its fields as they are
 * stored, so `toJSON()` gives back the stored shape and a Pi Durable document stays JSON.
 *
 * `level` follows `properties.severity` by {@link levelForSeverity}, and `properties.id` is {@link findingId} of the
 * first location's file, the rule, that location's snippet, and `properties.occurrence` or `properties.discriminator`.
 * {@link Finding.create} derives both, and {@link Finding.parse} rejects a finding where either disagrees.
 */
export class Finding {
	readonly ruleId: string;
	readonly level: SarifLevel;
	readonly message: StoredFinding["message"];
	readonly partialFingerprints: StoredFinding["partialFingerprints"];
	readonly locations: StoredFinding["locations"];
	readonly properties: FindingProperties;

	// Declared in the order a stored finding holds them, so its JSON, and every hash of it, is unchanged.
	private constructor(stored: StoredFinding) {
		this.ruleId = stored.ruleId;
		this.level = stored.level;
		this.message = stored.message;
		this.partialFingerprints = stored.partialFingerprints;
		this.locations = stored.locations;
		this.properties = stored.properties;
	}

	/**
	 * The finding a stored one describes, trusted as stored, as from a document Melian wrote. It is not validated;
	 * {@link Finding.parse} validates a finding from anywhere else.
	 */
	static from(stored: StoredFinding): Finding {
		return new Finding(stored);
	}

	/**
	 * Builds a finding, deriving its level, ID, and URI from the canonical repository-relative form of its file, so
	 * `./src/run.ts` and `src/run.ts` are one file. The ID comes from the whole snippet, and the finding stores it cut by
	 * {@link capSnippet}. Throws {@link FindingError}: `invalidPath` when the file is absolute, escapes the repository,
	 * or uses a backslash, `invalidRegion` when the region ends before it starts, `missingDiscriminator` when a finding
	 * with a snippet has no occurrence or one without a snippet has no discriminator, and `invalidFinding` if the result
	 * is invalid.
	 */
	static create(input: FindingInput): Finding {
		const { rule, snippet, occurrence, discriminator } = input;
		const file = canonicalPath(input.file);
		const trigger =
			input.trigger === undefined
				? undefined
				: {
						...input.trigger,
						file: canonicalPath(input.trigger.file, "/properties/trigger/file"),
						proof: input.trigger.proof?.map((hunk, index) => ({
							...hunk,
							file: canonicalPath(hunk.file, `/properties/trigger/proof/${index}/file`),
						})),
					};
		const id = findingId({ file, rule, snippet: snippet ?? "", occurrence, discriminator });
		const hasSnippet = normaliseSnippet(snippet ?? "") !== "";
		const evidence = input.evidence?.map((location, index) => ({
			...location,
			file: canonicalPath(location.file, `/properties/evidence/${index}/file`),
		}));
		return Finding.parse({
			ruleId: rule,
			level: levelForSeverity(input.severity),
			message: { text: input.message },
			partialFingerprints: { [fingerprintKey]: id },
			locations: [
				{
					physicalLocation: {
						artifactLocation: { uri: repositoryUri(file) },
						region: {
							startLine: input.startLine,
							endLine: input.endLine,
							startColumn: input.startColumn,
							endColumn: input.endColumn,
							snippet: snippet === undefined ? undefined : { text: capSnippet(snippet) },
						},
					},
				},
			],
			properties: {
				id,
				path: file,
				occurrence: hasSnippet ? occurrence : undefined,
				discriminator: hasSnippet ? undefined : discriminator,
				cause: input.cause,
				failureScenario: input.failureScenario,
				evidence,
				trigger,
				severity: input.severity,
				confidence: input.confidence,
				verification: input.verification,
				resolution: input.resolution,
				guardrail: input.guardrail,
				status: input.status ?? "new",
				explanation: input.explanation,
				source: input.source,
			},
		});
	}

	/**
	 * Checks that `input` is a valid finding and returns it without keys whose value is `undefined`, at any depth, so it
	 * equals what a JSON round trip stores.
	 *
	 * Throws {@link FindingError}: `invalidFinding` when it does not match {@link findingSchema}, `levelMismatch` when
	 * its level is not {@link levelForSeverity} of its severity, `invalidRegion` when its region ends before it starts,
	 * `invalidPath` when its path is not canonical or its URI does not encode that path, `missingEvidence` when it is
	 * `affected` without a `cause` evidence location, `missingDiscriminator` when it lacks the occurrence or
	 * discriminator its snippet calls for, and `idMismatch` when its ID is not {@link findingId} of its first location,
	 * which it cannot tell for a snippet {@link capSnippet} cut.
	 */
	static parse(input: unknown): Finding {
		const value = withoutUndefined(input);
		const errors = Value.Errors(findingSchema, value);
		const unknown = errors.find((error) => error.keyword === "additionalProperties");
		if (unknown !== undefined) {
			const [key] = (unknown.params as { additionalProperties: string[] }).additionalProperties;
			const path = `${unknown.instancePath}/${key}`;
			throw new FindingError("invalidFinding", `finding has an unknown key at ${path}`, { path });
		}
		const error = errors[0];
		if (error !== undefined) {
			const path = error.instancePath || "(top level)";
			throw new FindingError("invalidFinding", `finding ${path} ${error.message}`, { path: error.instancePath });
		}
		const finding = value as StoredFinding;
		const { severity, id } = finding.properties;
		const level = levelForSeverity(severity);
		if (finding.level !== level) {
			throw new FindingError("levelMismatch", `a ${severity} finding has level ${level}, not ${finding.level}`, {
				path: "/level",
			});
		}
		const { artifactLocation, region } = finding.locations[0]!.physicalLocation;
		const { path, trigger } = finding.properties;
		const { startLine, endLine = startLine, startColumn, endColumn } = region;
		if (endLine < startLine || (endLine === startLine && (endColumn ?? Infinity) < (startColumn ?? 1))) {
			throw new FindingError("invalidRegion", "the finding's region ends before it starts", {
				path: "/locations/0/physicalLocation/region",
			});
		}
		requireCanonical(path, "/properties/path");
		if (artifactLocation.uri !== repositoryUri(path)) {
			throw new FindingError("invalidPath", `finding URI ${artifactLocation.uri} does not encode its path ${path}`, {
				path: "/locations/0/physicalLocation/artifactLocation/uri",
			});
		}
		if (trigger !== undefined) requireCanonical(trigger.file, "/properties/trigger/file");
		for (const [index, hunk] of (trigger?.proof ?? []).entries()) {
			requireCanonical(hunk.file, `/properties/trigger/proof/${index}/file`);
		}
		const { cause, evidence = [] } = finding.properties;
		if (cause === "affected" && !evidence.some((location) => location.role === "cause")) {
			throw new FindingError(
				"missingEvidence",
				"an affected finding must cite, as a cause, the change that breaks it",
				{
					path: "/properties/evidence",
				},
			);
		}
		const cited = [
			{ at: "/properties/evidence", locations: evidence },
			...(finding.properties.otherClaims ?? []).map((claim, index) => ({
				at: `/properties/otherClaims/${index}/evidence`,
				locations: claim.evidence ?? [],
			})),
		];
		for (const { at, locations } of cited) {
			for (const [index, location] of locations.entries()) {
				requireCanonical(location.file, `${at}/${index}/file`);
				if ((location.endLine ?? location.startLine) < location.startLine) {
					throw new FindingError("invalidRegion", "an evidence location ends before it starts", {
						path: `${at}/${index}`,
					});
				}
			}
		}
		const snippet = region.snippet?.text ?? "";
		const { occurrence, discriminator } = finding.properties;
		const extra = normaliseSnippet(snippet) === "" ? occurrence : discriminator;
		if (extra !== undefined) {
			const key = normaliseSnippet(snippet) === "" ? "occurrence" : "discriminator";
			throw new FindingError("invalidFinding", `finding has a ${key} its snippet does not call for`, {
				path: `/properties/${key}`,
			});
		}
		// A cut snippet no longer holds the code its ID came from, so only an uncut one can be checked against it.
		const expected = wasCut(snippet)
			? id
			: findingId({ file: path, rule: finding.ruleId, snippet, occurrence, discriminator });
		if (id !== expected) {
			throw new FindingError("idMismatch", `finding ${id} should have ID ${expected}`, { path: "/properties/id" });
		}
		if (finding.partialFingerprints[fingerprintKey] !== id) {
			throw new FindingError("idMismatch", `finding ${id} has a different ${fingerprintKey} fingerprint`, {
				path: "/partialFingerprints/melian~1v1",
			});
		}
		return new Finding(finding);
	}

	/**
	 * A finding stored before evidence became a list, in the current shape. Its single evidence location, which only an
	 * `affected` finding carried, becomes a one-entry list naming the location a `cause` at head. A finding from before
	 * failure scenarios has none, which the schema allows. Anything else comes back unchanged. A stored document that
	 * holds findings calls this when it migrates, so a review recorded before the change still reads, renders, and
	 * publishes.
	 */
	static upgrade<T>(stored: T): T {
		const properties = (stored as { properties?: { evidence?: unknown } } | null)?.properties;
		const evidence = properties?.evidence;
		if (evidence === null || typeof evidence !== "object" || Array.isArray(evidence)) return stored;
		const location = { ...evidence, role: "cause", revision: "head" };
		return { ...stored, properties: { ...properties, evidence: [location] } };
	}

	/** The finding's stable ID, `properties.id`. */
	get id(): string {
		return this.properties.id;
	}

	/** The first and last line of the finding's location. */
	lines(): [number, number] {
		const { startLine, endLine = startLine } = this.locations[0]!.physicalLocation.region;
		return [startLine, endLine];
	}

	/** Where the finding is posted, given the lines its revision changes. */
	place(lines: DiffLines): Placement {
		const ranges = Object.hasOwn(lines, this.properties.path) ? lines[this.properties.path]! : [];
		if (ranges.length === 0) return { kind: "body" };
		const [start, end] = this.lines();
		const overlap = ranges.find(([first, last]) => first <= end && start <= last);
		if (overlap !== undefined) {
			return { kind: "lines", startLine: Math.max(start, overlap[0]), line: Math.min(end, overlap[1]) };
		}
		let nearest = ranges[0]![0];
		for (const [first, last] of ranges) {
			for (const candidate of [first, last]) {
				if (Math.abs(candidate - start) < Math.abs(nearest - start)) nearest = candidate;
			}
		}
		return { kind: "nearest", line: nearest };
	}

	/**
	 * Where the finding sits, as a key two findings of one defect share: its file, its normalised snippet, and which of
	 * the identical snippets in that file it is. Two cut snippets alike may differ past the cut, so a cut one sits on its
	 * lines too. `undefined` for a finding without a snippet, which never merges.
	 */
	site(): string | undefined {
		const { path, occurrence } = this.properties;
		const { snippet: stored } = this.locations[0]!.physicalLocation.region;
		const snippet = normaliseSnippet(stored?.text ?? "");
		if (snippet === "") return undefined;
		return JSON.stringify([path, snippet, occurrence, ...(wasCut(stored!.text) ? this.lines() : [])]);
	}

	/** Whether the finding's lines overlap `other`'s. */
	overlaps(other: Finding): boolean {
		const [start, end] = this.lines();
		const [otherStart, otherEnd] = other.lines();
		return start <= otherEnd && otherStart <= end;
	}

	/**
	 * How strongly the finding is tied to the change: `0` introduced, `1` affected with a proving `cause` location, `2`
	 * anything else. A finding stored before Melian marked proving locations marks none, and any `cause` location of it
	 * counts, so it ranks as it did.
	 */
	causeRank(): number {
		const { cause, evidence = [] } = this.properties;
		if (cause === "introduced") return 0;
		if (cause !== "affected") return 2;
		const marked = evidence.some((location) => location.proves === true);
		return evidence.some((location) => location.role === "cause" && (location.proves === true || !marked)) ? 1 : 2;
	}

	/** The finding as another report of its defect lists it: its ID, rule, check, severity, and its own dismissal. */
	report(): AlsoReportedAs {
		const { id, source, severity, dismissal } = this.properties;
		return {
			id,
			ruleId: this.ruleId,
			check: source.check,
			severity,
			...(dismissal === undefined ? {} : { dismissal: { ...dismissal } }),
		};
	}

	/**
	 * The finding's status line as segments, for a renderer to join with ` | `: its severity and any lowering, its
	 * resolution, the check that found it, the verifier's outcome where a verifier judged it or a lens finding went
	 * unjudged, and whether the change introduced it. Each segment is a mark as `rendering` shows it.
	 */
	statusSegments(rendering: Rendering): string[] {
		const { severity, resolution, verification, source, cause } = this.properties;
		const lowered = this.lowered();
		const verifier =
			verification === undefined
				? source.check.startsWith("lens.")
					? verifierMarks.unverified
					: undefined
				: verifierMarks[verification.verdict];
		return [
			`${rendering.show(severityMarks[severity])}${lowered === undefined ? "" : `, lowered from ${lowered.from}`}`,
			resolution === undefined ? "Unresolved" : rendering.show(resolutionMarks[resolution]),
			visibleText(rendering.show(rendering.check(source.check, this.ruleId, source.version))),
			...(verifier === undefined ? [] : [rendering.show(verifier)]),
			causeWords[cause],
		];
	}

	/**
	 * The headline: the message, unless it repeats What, as a lens's message does, which then stands as the headline
	 * and What prints no more. Returns the headline and the What left to print, if any.
	 */
	headline(): { readonly headline: string; readonly what?: string } {
		const { what } = this.properties.explanation;
		const headline = this.message.text;
		return headline === what ? { headline } : { headline, what };
	}

	/**
	 * The finding as one block of terminal text: its status line; each other report of its defect, merged into it or
	 * dismissed beside it, with its severity, rule, and check; its trust floor; with the rendering's `decided`, the file
	 * and entry that decided its resolution, as {@link describeDecision} says it; a lowering and a resolution held at the
	 * original severity; the verifier's reason and correction; who dismissed it and why, and each earlier dismissal; then
	 * the headline, What unless the headline is it, Why here, the failure scenario, each evidence location with the code
	 * read there, and What to do. A footer names the rule, the lines, the ID `melian dismiss` takes when the rendering's
	 * `ids` is set, and the lifecycle status. A part the finding does not have is left out.
	 */
	render(rendering: Rendering = new Rendering()): string {
		const { ids } = rendering;
		const { severity, evidence, failureScenario, status, explanation, id, verification, source } = this.properties;
		const { decidedBy } = this.properties;
		const own = { check: source.check, rule: this.ruleId };
		// The other reports of its defect: those adjudication merged into it, which a dismissal of it dismisses too, and
		// the dismissed ones it lists beside it.
		const reports = (this.properties.alsoReportedAs ?? []).map((other) => {
			const { emoji } = rendering.check(other.check, other.ruleId);
			const check = `${rendering.emoji && emoji !== undefined ? `${emoji} ` : ""}${visibleText(other.check)}`;
			const what = `${other.severity === undefined ? "" : `${other.severity} `}${visibleText(other.ruleId)} from ${check}`;
			const dismissed = `Also reported, dismissed${describeInheritance(other.dismissal ?? {})}`;
			return `    ${other.dismissed ? dismissed : "Merged report"}: ${what}${ids ? `  ${visibleText(other.id)}` : ""}`;
		});
		const { region } = this.locations[0]!.physicalLocation;
		const lines =
			region.endLine === undefined || region.endLine === region.startLine
				? `Line ${region.startLine}`
				: `Lines ${region.startLine}-${region.endLine}`;
		const [first, ...rest] = this.statusSegments(rendering);
		const { headline, what } = this.headline();
		const lowered = this.lowered();
		const loweringNote = this.lowered({ includeTrustFloor: false });
		const verified = `${rendering.emoji ? `${verifierMark.emoji} ` : ""}Verified`;
		return [
			`  ${[rendering.paint(severityColor[severity], first!), ...rest].join(" | ")}`,
			...reports,
			...[...this.trustFloorNotes(), ...this.likelyDismissalNotes(rendering.target)].map(
				(line) => `    ${prose(line, "      ")}`,
			),
			...(decidedBy === undefined || !rendering.decided
				? []
				: [`    Decided by: ${prose(describeDecision(decidedBy, own), "      ")}`]),
			...(loweringNote === undefined
				? []
				: [`    Lowered from ${loweringNote.from}: ${prose(loweringNote.reason, "      ")}`]),
			...(lowered === undefined || this.properties.resolvedAtOriginal !== true
				? []
				: [
						`    Resolved at ${lowered.from}: the table in force resolves ${severity} silent, and a lowering never silences a finding.`,
					]),
			...(verification === undefined
				? []
				: [
						`    ${verified}: ${visibleText(verification.model)}: ${prose(verification.reason, "      ")}`,
						...(verification.correction === undefined
							? []
							: [`    Correction: ${prose(verification.correction, "      ")}`]),
					]),
			...this.#dismissals(rendering),
			`  ${prose(headline, messageContinuation)}`,
			...(what === undefined ? [] : [`    What: ${prose(what, "      ")}`]),
			`    Why here: ${prose(explanation.whyHere, "      ")}`,
			...(failureScenario === undefined ? [] : [`    Failure scenario: ${prose(failureScenario, "      ")}`]),
			...(evidence === undefined ? [] : ["    Evidence:", ...evidenceLines(evidence)]),
			`    What to do: ${prose(explanation.whatToDo, "      ")}`,
			`    Rule ${visibleText(this.ruleId)} | ${lines}${ids ? ` | Finding ${visibleText(id)}` : ""} | Status ${status}`,
		].join("\n");
	}

	// Who dismissed the finding and why, and each dismissal before that no longer stands.
	#dismissals(rendering: Rendering): string[] {
		const { dismissal, pastDismissals = [] } = this.properties;
		const said = ({ by, at, reason }: { by: string; at: string; reason: string }, kind = "") =>
			`by ${visibleText(by)} at ${visibleText(at)}${kind}: ${prose(reason, "      ")}`;
		const mark = rendering.show(outcomeMarks.dismissed);
		const kind = dismissal === undefined ? "" : describeKind(dismissal);
		return [
			...(dismissal === undefined
				? []
				: dismissal.inheritedFrom === undefined
					? [`    ${mark} ${said(dismissal, kind)}`]
					: [
							`    ${mark}${describeInheritance(dismissal)}, at ${visibleText(dismissal.at)}${kind}: ${prose(dismissal.reason, "      ")}`,
						]),
			...pastDismissals.map((past) => {
				const ended =
					past.replacedAt === undefined
						? `reopened at ${visibleText(past.reopenedRevision ?? "a later revision")}`
						: `replaced at ${visibleText(past.replacedAt)}`;
				return `    Earlier dismissal, ${ended}, ${said(past, describeKind(past))}`;
			}),
		];
	}

	/** Whether the finding, or a claim merged into it, reports an injection attempt. */
	injectionAttempt(): boolean {
		return [this.ruleId, ...(this.properties.otherClaims ?? []).map((claim) => claim.ruleId)].includes(
			injectionAttemptRuleId,
		);
	}

	/**
	 * The code the finding rests on, as {@link CitedRegion}s: its own lines at the head, then each location of its
	 * evidence and of each merged claim's evidence, on the side the location names.
	 */
	regions(): CitedRegion[] {
		const [startLine, endLine] = this.lines();
		const { path, evidence = [], otherClaims = [] } = this.properties;
		const located = [...evidence, ...otherClaims.flatMap((claim) => claim.evidence ?? [])].map(
			(location): CitedRegion => ({
				path: location.file,
				side: location.revision,
				startLine: location.startLine,
				endLine: location.endLine ?? location.startLine,
			}),
		);
		return [{ path, side: "head", startLine, endLine }, ...located];
	}

	/** The text of the finding's own lines, as far as it stores them: a long one is cut, and one with none is empty. */
	reportedText(): string {
		return uncut(this.locations[0]!.physicalLocation.region.snippet?.text ?? "");
	}

	/** The text of each run of lines the finding blames that the change deletes, cut as {@link Finding.reportedText} is. */
	deletedTexts(): string[] {
		const evidence = this.properties.evidence?.filter(
			({ role, revision }) => role === "cause" && revision === "base",
		);
		return evidence?.map(({ snippet }) => uncut(snippet)) ?? [];
	}

	/** Every file the finding names, in order: its own, and each file its evidence or a merged claim's evidence cites. */
	cited(): string[] {
		const { path, evidence = [], otherClaims = [] } = this.properties;
		const files = [...evidence, ...otherClaims.flatMap((claim) => claim.evidence ?? [])].map(({ file }) => file);
		return [...new Set([path, ...files])].sort();
	}

	// Every verification the finding carries: the one it shows, then each claim's own.
	#verifications(): Verification[] {
		return [
			this.properties.verification,
			...[...this.claims(), ...(this.properties.otherClaims ?? [])].map((claim) => claim.verification),
		].filter((each) => each !== undefined);
	}

	/** The severity the lenses reported, before any lowering: `properties.originalSeverity`, else the severity. */
	original(): Severity {
		return this.properties.originalSeverity ?? this.properties.severity;
	}

	/**
	 * Whether the lens reported it as more severe than `answered`, so an answer to that one is none to it: the maintainer's
	 * ruling "942 louder asks again".
	 */
	worseThan(answered: Finding): boolean {
		return stricter(answered.original(), this.original()) !== answered.original();
	}

	/** The lens's severity and lowering reason; `includeTrustFloor: false` omits one the trust-floor notes already explain. */
	lowered(options: { readonly includeTrustFloor?: boolean } = {}): { from: Severity; reason: string } | undefined {
		const { originalSeverity, severity } = this.properties;
		const lowering = this.#verifications().find((each) => each.lowered?.to === severity)?.lowered;
		if (originalSeverity === undefined || lowering === undefined) return undefined;
		if (
			options.includeTrustFloor === false &&
			this.properties.decidedBy?.trustFloor?.some((claim) => claim.verification.lowered?.reason === lowering.reason)
		)
			return undefined;
		return { from: originalSeverity, reason: lowering.reason };
	}

	/**
	 * Whether the finding belongs under "Pre-existing, important": `pre-existing` with an original severity of P0 or
	 * P1.
	 */
	important(defect: Finding = this): boolean {
		return defect.properties.cause === "pre-existing" && severityRank[this.original()] <= severityRank.P1;
	}

	/**
	 * The finding as a verifier judged it: `verification` attached, its severity lowered when the record lowers the
	 * severity it has, keeping the lens's as `originalSeverity`. A record made for another severity lowers nothing.
	 */
	verifiedAs(verification: Verification): Finding {
		const { lowered } = verification;
		const { severity } = this.properties;
		const lowers = lowered !== undefined && lowered.from === severity;
		const stored = this.toJSON();
		return Finding.from({
			...stored,
			level: levelForSeverity(lowers ? lowered.to : severity),
			properties: {
				...stored.properties,
				...(lowers ? { severity: lowered.to, originalSeverity: lowered.from } : {}),
				verification,
			},
		});
	}

	/**
	 * The finding as publishing may render it. A finding that holds a Biome or tsc report, as its own or a member's, keeps
	 * only its rule, place, severity, resolution and identity, with Melian's sentence for that report: a tool's text, or
	 * a verifier's or caller's text about it, can quote a file outside the checkout. Any other finding is returned as it
	 * is.
	 */
	publishable(): Finding {
		const { source, reportedBy, alsoReportedAs, otherClaims } = this.properties;
		// By membership, not by speaker: a merge can let a lens report speak with a Biome report's text.
		const quoted = (check: string): check is "static.biome" | "static.tsc" =>
			check === "static.biome" || check === "static.tsc";
		const member = quoted(source.check)
			? { check: source.check, rule: this.ruleId }
			: [
					...(alsoReportedAs ?? []).map((other) => ({ check: other.check, rule: other.ruleId })),
					...(otherClaims ?? []).map((claim) => ({ check: claim.source.check, rule: claim.ruleId })),
					...(reportedBy ?? []).map((other) => ({ check: other.check, rule: this.ruleId })),
				].find((each) => quoted(each.check));
		if (member === undefined) return this;
		const said = withheldToolText(member.check as "static.biome" | "static.tsc", member.rule);
		const tool = member.check === "static.biome" ? "biome" : "tsc";
		const { id, path, occurrence, cause, severity, originalSeverity, resolution, decidedBy, status } =
			this.properties;
		const { dismissal, pastDismissals } = this.properties;
		return new Finding({
			ruleId: this.ruleId,
			level: this.level,
			message: { text: said },
			partialFingerprints: this.partialFingerprints,
			locations: this.locations.map(({ physicalLocation: { artifactLocation, region } }) => ({
				physicalLocation: {
					artifactLocation,
					region: {
						startLine: region.startLine,
						...(region.startColumn === undefined ? {} : { startColumn: region.startColumn }),
						...(region.endLine === undefined ? {} : { endLine: region.endLine }),
						...(region.endColumn === undefined ? {} : { endColumn: region.endColumn }),
					},
				},
			})),
			properties: {
				id,
				path,
				...(occurrence === undefined ? {} : { occurrence }),
				cause,
				severity,
				...(originalSeverity === undefined ? {} : { originalSeverity }),
				...(resolution === undefined ? {} : { resolution }),
				...(decidedBy === undefined
					? {}
					: { decidedBy: { check: decidedBy.check, requirement: decidedBy.requirement } }),
				status,
				...(dismissal === undefined ? {} : { dismissal }),
				...(pastDismissals === undefined ? {} : { pastDismissals }),
				explanation: {
					what: said,
					whyHere:
						cause === "introduced"
							? `${tool} reports this at head but not at the base, so this change introduced it.`
							: `${tool} reports this at the base too, so it predates this change.`,
					whatToDo: `Change the code so ${tool} no longer reports ${member.rule}.`,
				},
				source,
				...(reportedBy === undefined ? {} : { reportedBy }),
				...(alsoReportedAs === undefined ? {} : { alsoReportedAs }),
				...(otherClaims === undefined
					? {}
					: {
							otherClaims: otherClaims.map((claim) => ({
								id: claim.id,
								ruleId: claim.ruleId,
								source: claim.source,
							})),
						}),
			},
		});
	}

	/** The IDs of the reports the finding holds: its own, then each it lists in `alsoReportedAs`. */
	reportIds(): string[] {
		return [this.properties.id, ...(this.properties.alsoReportedAs ?? []).map((other) => other.id)];
	}

	/** Negative when the finding comes first in reading order: by path, then severity, then line, then ID. */
	compareReading(other: Finding): number {
		const order = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);
		return (
			order(this.properties.path, other.properties.path) ||
			severityRank[this.properties.severity] - severityRank[other.properties.severity] ||
			this.lines()[0] - other.lines()[0] ||
			order(this.id, other.id)
		);
	}

	/** Negative when the finding is more severe than `other`, the lower ID on a tie, as a sort comparator. */
	compareStrength(other: Finding): number {
		const { severity: left, id: leftId } = this.properties;
		const { severity: right, id: rightId } = other.properties;
		return severityRank[left] - severityRank[right] || (leftId < rightId ? -1 : leftId > rightId ? 1 : 0);
	}

	/** The finding's own failure scenario and evidence, as a finding it merges into keeps them; none without either. */
	claims(): MemberClaim[] {
		const claim = this.claimAs();
		const kept = this.properties.otherClaims?.includes(claim) ?? false;
		return kept || claim.failureScenario !== undefined || claim.evidence !== undefined ? [claim] : [];
	}

	/**
	 * The claim this finding makes as `source`, a check that reported it: the copy a merge kept among its other claims, or
	 * the finding's own fields.
	 */
	claimAs(source: FindingSource = this.properties.source): MemberClaim {
		const { id, failureScenario, evidence, verification } = this.properties;
		const original = this.properties.otherClaims?.find(
			(claim) => claim.id === id && claim.source.check === source.check && claim.source.version === source.version,
		);
		return (
			original ?? {
				id,
				ruleId: this.ruleId,
				source,
				severity: this.original(),
				...(failureScenario === undefined ? {} : { failureScenario }),
				...(evidence === undefined ? {} : { evidence }),
				...(verification === undefined ? {} : { verification }),
			}
		);
	}

	/**
	 * The cause, evidence, failure scenario, and other claims of `members` merged as one defect that this finding, one of
	 * them, speaks for. It keeps its own failure scenario and evidence. The cause is the strongest any member has, in the
	 * order `introduced`, `affected` with a `cause` location, `pre-existing`, so merging never turns a finding that blocks
	 * into one that does not. When another member proves it, the most severe such member, the lower ID on a tie, adds
	 * its `cause` locations to this finding's evidence, ten locations in all, those marked `proves` first, so the cause
	 * travels with its proof. Every other member's failure scenario and evidence, and any claims it already carries, are
	 * kept whole in `otherClaims`, so a verifier judges each claim with its own proof. Throws `RangeError` when `members`
	 * omits this finding.
	 */
	mergeClaims(
		members: readonly Finding[],
	): Pick<FindingProperties, "cause" | "evidence" | "failureScenario" | "otherClaims" | "verification"> {
		if (!members.includes(this)) throw new RangeError("mergeClaims needs the speaker among the members");
		const best = Math.min(...members.map((member) => member.causeRank()));
		const prover =
			this.causeRank() === best
				? this
				: members
						.filter((member) => member.causeRank() === best)
						.sort((left, right) => left.compareStrength(right))[0]!;
		const { failureScenario } = this.properties;
		const proof = prover === this ? [] : (prover.properties.evidence ?? []).filter((each) => each.role === "cause");
		const evidence = withProof(this.properties.evidence, proof);
		const otherClaims = [
			...(this.properties.otherClaims ?? []),
			...members
				.filter((member) => member !== this)
				.flatMap((member) => [...member.claims(), ...(member.properties.otherClaims ?? [])]),
		];
		const rank = { confirmed: 0, plausible: 1, refuted: 2 };
		const verification = [...members.flatMap((member) => member.claims()), ...otherClaims]
			.flatMap((claim) => (claim.verification === undefined ? [] : [claim.verification]))
			.sort((left, right) => rank[left.verdict] - rank[right.verdict])[0];
		if (
			members.some((member) => member.original() !== this.original()) ||
			JSON.stringify(verification) !== JSON.stringify(this.claims()[0]?.verification) ||
			proof.length > 0
		) {
			for (const claim of this.claims())
				if (
					!otherClaims.some(
						(each) =>
							each.id === claim.id &&
							each.source.check === claim.source.check &&
							each.source.version === claim.source.version,
					)
				)
					otherClaims.unshift(claim);
		}
		return {
			...(verification === undefined ? {} : { verification }),
			cause: (["introduced", "affected", "pre-existing"] as const)[best]!,
			...(evidence === undefined ? {} : { evidence }),
			...(failureScenario === undefined ? {} : { failureScenario }),
			...(otherClaims.length === 0 ? {} : { otherClaims }),
		};
	}

	/**
	 * What the finding requires under `source`, what resolution reads at its path. Each report it holds resolves through
	 * {@link ResolutionWalk.decide}: a lens or static finding under its check and rule, once for each check that reported
	 * it; a guardrail finding under each configured rule it matched, or its notice class. Each lens that sighted the ID
	 * resolves at the severity it reported, with its own judgement, and a refuted sighting is left out while another
	 * stands. The caps apply to each, and the strictest result stands. A `pre-existing` finding is never above the `preExisting` cap for its severity,
	 * `advisory` unless a folder opted in to `acknowledge`. An `affected` finding with no `cause` location marked
	 * `proves` is never above `advisory`; one stored before Melian marked proving locations marks none, and any `cause`
	 * location of it counts. The floors apply last, as {@link Finding.floored} lists them. It decides from rule, path,
	 * severity, cause, and evidence alone, never from a resolution the finding already carries.
	 */
	resolve(source: ResolutionSource): Resolution {
		return this.decision(source).resolution;
	}

	/** {@link Finding.resolve}, with the file and entry that decided. */
	decision(
		source: ResolutionSource,
		options: { readonly unverified?: boolean; readonly defect?: Finding } = {},
	): FindingDecision {
		const decision = this.capped(source, options);
		const claims = this.trustFloor(source, options.defect);
		const protectedClaims = new Set(
			claims.map((claim) => JSON.stringify([claim.id, claim.source.check, claim.source.version])),
		);
		const scope = options.defect ?? this;
		const standing = [
			...VerificationState.from(this)
				.claims.filter(
					(claim) =>
						claim.verification?.verdict !== "refuted" &&
						!protectedClaims.has(JSON.stringify([claim.id, claim.source.check, claim.source.version])),
				)
				.map((claim) => {
					const original = this.#claim(claim, scope);
					return claim.verification === undefined ? original : original.verifiedAs(claim.verification);
				}),
			...(this.properties.reportedBy ?? [this.properties.source])
				.filter((producer) => !producer.check.startsWith("lens."))
				.map((producer) =>
					Finding.from({
						...this.toJSON(),
						properties: {
							...this.properties,
							cause: scope.properties.cause,
							evidence: scope.properties.evidence,
							source: producer,
							reportedBy: [producer],
							verification: undefined,
							otherClaims: undefined,
						},
					}),
				),
		];
		const lifted =
			claims.some((claim) => claim.lifted && lesser(decision.resolution, claim.minimum) === decision.resolution) &&
			standing.every((report) => {
				const outcome = report.decision(source);
				return outcome.resolution === "silent" || outcome.lifted === true;
			});

		return this.floored(
			this.refuted() && claims.length > 0 ? { ...decision, resolution: "silent" } : { ...decision, lifted },
			[this.ruleId],
			claims,
			options.defect,
		);
	}

	/**
	 * Whether only the floor of "Pre-existing, important" keeps the finding above `silent` under `source`. Such a
	 * finding is listed and leaves the status as it was.
	 */
	lifted(source: ResolutionSource): boolean {
		return this.decision(source).lifted === true;
	}

	/**
	 * The resolution after the caps and before the floors, as one report of a defect resolves. The walk, the mapping,
	 * and the ceiling are the report's own. The two cause caps read `defect`, the finding that speaks for the merged
	 * defect, this one by default: its cause and its evidence, so one report's severity and another's proof combine and
	 * a merge never lowers what blocks. The `preExisting` cap is read at the severity the mapping was read at. With
	 * `unverified`, a lens report no verifier judged is never above `advisory`: adjudication sets it for a review that
	 * ran the verifier.
	 */
	capped(
		source: ResolutionSource,
		options: { readonly unverified?: boolean; readonly defect?: Finding } = {},
	): FindingDecision {
		const sightings = this.#sightings();
		if (sightings.length > 1) {
			const standing = sightings.filter((sighting) => !sighting.refuted());
			return (standing.length === 0 ? sightings : standing)
				.map((sighting) => sighting.capped(source, options))
				.reduce((strictest, each) =>
					resolutionOrder.indexOf(each.resolution) < resolutionOrder.indexOf(strictest.resolution)
						? each
						: strictest,
				);
		}
		const walk = ResolutionWalk.over(source);
		const scope = options.defect ?? this;
		const { cause } = scope.properties;
		const unproven = cause === "affected" && scope.causeRank() === 2;
		const unjudged = options.unverified === true && this.unjudged();
		return this.#claims()
			.map((claim): FindingDecision => {
				// The fence again, where the keys are read: a lowering never takes a finding into silence, whatever they
				// said when the verifier asked. The lens's severity then stands. An unlowered finding's original severity
				// is its own, so this changes only a lowered one.
				const asLowered = walk.decide(claim);
				const severity = asLowered.resolution === "silent" ? this.original() : claim.severity;
				const decided = severity === claim.severity ? asLowered : walk.decide({ ...claim, severity });
				const preExisting = cause === "pre-existing" ? walk.preExistingCap(severity) : undefined;
				const decidedBy = withoutUndefined({
					file: decided.file,
					lens: decided.lens,
					check: claim.check,
					rule: claim.rule ?? claim.group,
					requirement: { entry: decided.requirement.entry, key: decided.requirement.key },
					ceiling: decided.ceiling && { entry: decided.ceiling.entry, key: decided.ceiling.key },
				}) as DecidedBy;
				const limits: [Pick<DecidedBy, "cap" | "capBy">, Resolution | undefined][] = [
					[withoutUndefined({ cap: "pre-existing", capBy: preExisting?.by }) as DecidedBy, preExisting?.value],
					[{ cap: "unproven-cause" }, unproven ? "advisory" : undefined],
					[{ cap: "unverified" }, unjudged ? "advisory" : undefined],
				];
				// A later cap that lowers further replaces the earlier one whole, with the file and key that set it.
				const capped = limits.reduce<FindingDecision>(
					(result, [capped, limit]) => {
						if (limit === undefined || lesser(result.resolution, limit) === result.resolution) return result;
						const { capBy: _, ...kept } = result.decidedBy;
						return { resolution: limit, decidedBy: { ...kept, ...capped } };
					},
					{ resolution: decided.resolution, decidedBy },
				);
				return severity === claim.severity ? capped : { ...capped, resolvedAtOriginal: true };
			})
			.reduce((strictest, each) =>
				resolutionOrder.indexOf(each.resolution) < resolutionOrder.indexOf(strictest.resolution) ? each : strictest,
			);
	}

	/** Protected judgements with the confirmed outcome's count behaviour and resolution, capped at acknowledgement. */
	trustFloor(source: ResolutionSource, defect: Finding = this): ProtectedMinimum[] {
		return VerificationState.from(this).claims.flatMap((claim) => {
			const { source: producer, ruleId, verification } = claim;
			if (!trustFloorProtects(producer.check, ruleId)) return [];
			if (verification === undefined || (verification.verdict !== "refuted" && verification.lowered === undefined))
				return [];
			const original = this.#claim(claim, defect).verifiedAs({
				...verification,
				verdict: "confirmed",
				lowered: undefined,
			});
			const severity = original.properties.severity;
			const ordinary = original.decision(source);
			return [
				{
					id: claim.id,
					source: producer,
					ruleId,
					path: this.properties.path,
					severity,
					action: verification.verdict === "refuted" ? ("refuted" as const) : ("lowered" as const),
					minimum: lesser("acknowledge", ordinary.resolution),
					...(ordinary.lifted ? { lifted: true } : {}),
					verification,
				},
			];
		});
	}

	#claim(claim: MemberClaim, defect: Finding): Finding {
		const severity = claim.severity ?? claim.verification?.lowered?.from ?? this.original();
		return Finding.from({
			...this.toJSON(),
			ruleId: claim.ruleId,
			properties: {
				...this.properties,
				cause: defect.properties.cause,
				evidence: defect.properties.evidence,
				verification: undefined,
				otherClaims: undefined,
				severity,
				originalSeverity: severity,
				source: claim.source,
				reportedBy: [claim.source],
			},
		});
	}

	// One finding per lens that sighted this ID, at its own severity with its own judgement. A stored finding that lacks a
	// claim for some producer keeps the merged severity for all of them, the stricter reading.
	#sightings(): Finding[] {
		const { source, reportedBy = [source] } = this.properties;
		const claims = VerificationState.from(this).claims.filter(
			(claim) =>
				claim.id === this.id &&
				reportedBy.some(({ check, version }) => check === claim.source.check && version === claim.source.version),
		);
		if (claims.length !== reportedBy.length) return [this];
		return claims.map((claim) => {
			const sighting = this.#claim(claim, this);
			return claim.verification === undefined ? sighting : sighting.verifiedAs(claim.verification);
		});
	}

	/**
	 * Plain text naming the dismissed finding this one likely restates, and the command that accepts the match, which
	 * `quote` formats for a host; none when it has no likely root. The command names `target`, the range or `#N` the
	 * review covered, quoted for a shell, or a quoted placeholder when the host does not know it. Every other word is
	 * fixed text or a hexadecimal ID, so a host need not escape the note.
	 */
	likelyDismissalNotes(target = "<range or #N>", quote = (command: string) => command): string[] {
		const { likelyDismissedAs, id } = this.properties;
		if (likelyDismissedAs === undefined) return [];
		const command = `melian dismiss '${target.replaceAll("'", "'\\''")}' ${id} --kind '<kind>' --reason '<reason>'`;
		return [
			`Likely the same as dismissed finding ${likelyDismissedAs.id}. To accept the match, dismiss only on the user's instruction: ${quote(command)}`,
		];
	}

	/** Plain text explanations of the protected judgements, for hosts to escape in their own format. */
	trustFloorNotes(): string[] {
		const claims = this.properties.decidedBy?.trustFloor ?? [];
		if (claims.length === 0) return [];
		return [
			claims.some((claim) => claim.minimum === "acknowledge")
				? "Trust floor: acknowledge required; maintainer dismissal needed."
				: "Trust floor: reported-severity policy requires no acknowledgement.",
			...claims.flatMap((claim) => [
				`${claim.id} ${claim.source.check} ${claim.ruleId}: ${claim.verification.verdict}, reported ${claim.severity}, minimum ${claim.minimum}. ${claim.verification.reason}`,
				...(claim.verification.lowered === undefined
					? []
					: [
							`Lowered from ${claim.verification.lowered.from} to ${claim.verification.lowered.to}: ${claim.verification.lowered.reason}`,
						]),
				...(claim.action === "refuted" ? ["Verifier refuted this claim; maintainer review still required."] : []),
			]),
		];
	}

	/**
	 * `decision` after the floors, for the defect this finding speaks for, whose reports carry `rules`. A
	 * `guardrail/policy-change-review` notice on a `melian.yaml` or `LENS.md`, or one for a changed `resolution`, is never below
	 * `acknowledge`, so no file silences the review of a change to itself. Neither is a defect a lens reported as
	 * `melian/injection-attempt`, whatever a mapping, a ceiling, or a lens's default says. A member of "Pre-existing,
	 * important" ({@link Finding.important}) is never below `advisory`. Protected `claims` add their policy-bounded minima.
	 */
	floored(
		decision: FindingDecision,
		rules: readonly string[] = [this.ruleId],
		claims: readonly ProtectedMinimum[] = [],
		defect: Finding = this,
	): FindingDecision {
		// The notice carries no snippet, so adjudication never merges it into a finding of another rule.
		const notice =
			this.ruleId === "guardrail/policy-change-review" &&
			(posix.basename(this.properties.path).toLowerCase() === melianPaths.config ||
				isLensFile(this.properties.path) ||
				this.#resolutionNotice());
		const trustFloor = [
			...new Map(
				claims.map(({ lifted: _, ...claim }) => [
					JSON.stringify([claim.id, claim.source.check, claim.source.version, claim.ruleId, claim.action]),
					claim,
				]),
			).values(),
		].sort((left, right) =>
			JSON.stringify([left.id, left.source.check, left.source.version, left.ruleId, left.action]).localeCompare(
				JSON.stringify([right.id, right.source.check, right.source.version, right.ruleId, right.action]),
			),
		);
		const floors: [NonNullable<DecidedBy["floor"]>, Resolution | undefined][] = [
			["policy-change", notice ? "acknowledge" : undefined],
			["injection-attempt", rules.includes(injectionAttemptRuleId) ? "acknowledge" : undefined],
			["pre-existing-important", this.important(defect) ? "advisory" : undefined],
			...trustFloor.map((claim): [NonNullable<DecidedBy["floor"]>, Resolution] => [
				claim.action === "refuted" ? "refuted-trust" : "lowered-trust",
				claim.minimum,
			]),
		];
		const floored = floors.reduce<FindingDecision>(
			(result, [floor, least]) =>
				least === undefined || lesser(result.resolution, least) === least
					? result
					: { resolution: least, decidedBy: { ...result.decidedBy, floor } },
			trustFloor.length === 0 ? decision : { ...decision, decidedBy: { ...decision.decidedBy, trustFloor } },
		);
		return withoutUndefined({
			...floored,
			resolvedAtOriginal: decision.resolvedAtOriginal,
			lifted:
				((floored.decidedBy.floor === "pre-existing-important" ||
					decision.lifted === true ||
					(decision.resolution === "silent" && claims.some((claim) => claim.lifted))) &&
					!claims.some((claim) => claim.minimum !== "silent" && !claim.lifted)) ||
				undefined,
		}) as FindingDecision;
	}

	/**
	 * Whether no verifier judged the finding: only lenses reported it, and it has no claim, or one without a verdict.
	 * A static or guardrail report is never unjudged.
	 */
	unjudged(): boolean {
		const { source, reportedBy = [source] } = this.properties;
		const claims = VerificationState.from(this).claims;
		return (
			reportedBy.every(({ check }) => check.startsWith("lens.")) &&
			(claims.length === 0 || claims.some((claim) => claim.verification === undefined))
		);
	}

	/** Whether one check reported both findings, as the one that won either's ID or as one that sighted it. */
	sharesReporter(other: Finding): boolean {
		const checks = ({ properties }: Finding) => [
			properties.source.check,
			...(properties.reportedBy ?? []).map(({ check }) => check),
		];
		const theirs = checks(other);
		return checks(this).some((check) => theirs.includes(check));
	}

	/** Orders by the severity the lens reported, then by ID: an order a verifier's lowering never changes. */
	compareReported(other: Finding): number {
		return severityRank[this.original()] - severityRank[other.original()] || this.id.localeCompare(other.id);
	}

	/** Whether lenses alone reported the finding: its check and every check that sighted it. */
	lensReport(): boolean {
		const { source, reportedBy = [source] } = this.properties;
		return reportedBy.every(({ check }) => check.startsWith("lens."));
	}

	/** Whether a verifier refuted every claim of the finding, and only lenses reported it. */
	refuted(): boolean {
		const { source, reportedBy = [source] } = this.properties;
		const claims = VerificationState.from(this).claims;
		return (
			reportedBy.every(({ check }) => check.startsWith("lens.")) &&
			claims.length > 0 &&
			claims.every((claim) => claim.verification?.verdict === "refuted")
		);
	}

	/**
	 * The severities at which a check that reported the finding would resolve it `silent` under `source`, before caps
	 * and floors. A verifier lowers no claim of the finding to one of them.
	 */
	silentAt(source: ResolutionSource): Severity[] {
		const walk = ResolutionWalk.over(source);
		return (["P0", "P1", "P2", "P3", "nit"] as const).filter((severity) =>
			this.#claims().some((claim) => walk.decide({ ...claim, severity }).resolution === "silent"),
		);
	}

	// The reports the finding holds, as the walk reads them.
	#claims(): ResolutionClaim[] {
		const { severity, source, reportedBy = [source], guardrail } = this.properties;
		// Every other reporter keeps its claim whichever sighting speaks, so the answer does not depend on which won.
		const own = reportedBy
			.filter(({ check }) => check !== "guardrails")
			.map(
				({ check, version }) =>
					withoutUndefined({ check, rule: this.ruleId, severity, variant: version }) as ResolutionClaim,
			);
		// A guardrail notice another check raised, as Enola's Packwerk notice is, resolves under both, the stricter standing.
		if (guardrail === undefined)
			return source.check === "guardrails" ? [...own, { check: "guardrails", group: this.ruleId, severity }] : own;
		const whole = { check: "guardrails", group: this.ruleId, severity };
		if ("rules" in guardrail)
			return [...own, ...guardrail.rules.map((rule) => ({ ...whole, rule: `${this.ruleId}/${rule}` }))];
		const classed = { ...whole, rule: `${this.ruleId}/${guardrail.notice}` };
		// A notice of a changed resolution also resolves through the tables alone, and the stricter result stands: no
		// entry under `guardrails` lowers it, and one the base wrote to ask more of a policy notice still applies.
		return [
			...own,
			...(this.#resolutionNotice() ? [{ check: "guardrails", severity, tableOnly: true }, classed] : [classed]),
		];
	}

	// Whether the finding is a notice of a changed `resolution` key, or of a lens's changed declared resolution.
	#resolutionNotice(): boolean {
		const { guardrail } = this.properties;
		return guardrail !== undefined && "notice" in guardrail && guardrail.resolution === true;
	}

	/** A copy with `properties.resolution` and `properties.decidedBy` set by {@link Finding.decision}, replacing any it carries. */
	resolved(source: ResolutionSource): ResolvedFinding {
		return this.decided(this.decision(source));
	}

	/**
	 * A copy holding `decision`: the resolution adjudication reached, and what decided it. It carries
	 * `properties.resolvedAtOriginal` when the finding stands at a lowered severity and the report that decided resolved
	 * at the lens's, so a reader is told why a P2 blocks; any it carried is replaced.
	 */
	decided({ resolution, decidedBy, resolvedAtOriginal }: FindingDecision): ResolvedFinding {
		const { resolvedAtOriginal: _, ...properties } = this.properties;
		const held = resolvedAtOriginal === true && this.lowered() !== undefined;
		return Finding.from({
			...this.toJSON(),
			properties: { ...properties, resolution, ...(held ? { resolvedAtOriginal: true as const } : {}), decidedBy },
		}) as ResolvedFinding;
	}

	/**
	 * This finding with its detail left out for `note`: What becomes its headline, unless its What is the shorter in
	 * UTF-8 bytes, `note` stands as Why here, and What to do is kept. Nothing its ID, severity, resolution or place comes
	 * from changes.
	 */
	abridged(note: string): Finding {
		const { explanation } = this.properties;
		const what =
			Buffer.byteLength(explanation.what) < Buffer.byteLength(this.message.text)
				? explanation.what
				: this.message.text;
		return Finding.parse({
			...this.toJSON(),
			properties: { ...this.properties, explanation: { ...explanation, what, whyHere: note } },
		});
	}

	/** The finding as it is stored: a SARIF result, its fields in their stored order. */
	toJSON(): StoredFinding {
		const { ruleId, level, message, partialFingerprints, locations, properties } = this;
		return { ruleId, level, message, partialFingerprints, locations, properties };
	}
}

/**
 * A finding adjudication has resolved. A finding without `properties.resolution` has not been adjudicated yet, which
 * says nothing about what it requires: it is neither `silent` nor anything else until adjudication resolves it.
 */
export type ResolvedFinding = Finding & {
	readonly properties: FindingProperties & { readonly resolution: Resolution };
};

/** A SARIF 2.1.0 log of one Melian run, as {@link SarifLog} describes it, over the findings it was made from. */
export class FindingsLog {
	readonly $schema: string;
	readonly version: "2.1.0";
	readonly runs: SarifLog["runs"];
	readonly #findings: readonly Finding[];

	private constructor(runs: SarifLog["runs"], findings: readonly Finding[]) {
		this.$schema = sarifSchemaUri;
		this.version = "2.1.0";
		this.runs = runs;
		this.#findings = findings;
	}

	/** Wraps findings in a SARIF 2.1.0 log of one Melian run, listing each rule once in the driver. */
	static of(findings: readonly Finding[]): FindingsLog {
		const rules = [...new Set(findings.map((finding) => finding.ruleId))].sort();
		const results = findings.map((finding) => {
			const { ruleId, ...rest } = finding.toJSON();
			return { ruleId, ruleIndex: rules.indexOf(ruleId), ...rest };
		});
		const driver = { name: "Melian" as const, informationUri: "https://github.com/melian-agent/melian" };
		const runs: SarifLog["runs"] = [{ tool: { driver: { ...driver, rules: rules.map((id) => ({ id })) } }, results }];
		return new FindingsLog(runs, findings);
	}

	/** The findings the log holds, in the order of its results. */
	findings(): readonly Finding[] {
		return this.#findings;
	}

	/**
	 * The log as plain text for a terminal: its findings grouped by file, as {@link FindingsLog.files} groups them, then
	 * how many there are and in how many files.
	 */
	render(rendering: Rendering = new Rendering()): string {
		if (this.#findings.length === 0) return "No findings.\n";
		return `${[...this.files(rendering), this.summary()].join("\n\n")}\n`;
	}

	/**
	 * One block of text for each file the log's findings are in, in path order: the file's name, then each of its
	 * findings by severity, then line, then ID, as {@link Finding.render} renders it.
	 */
	files(rendering: Rendering): string[] {
		const byFile = new Map<string, Finding[]>();
		for (const finding of [...this.#findings].sort((a, b) => a.compareReading(b))) {
			const file = finding.properties.path;
			byFile.set(file, [...(byFile.get(file) ?? []), finding]);
		}
		return [...byFile].map(([file, findings]) =>
			[rendering.paint("1", visibleText(file)), ...findings.map((finding) => finding.render(rendering))].join(
				"\n\n",
			),
		);
	}

	/** How many findings the log holds, and in how many files: "3 findings in 2 files." */
	summary(): string {
		const files = new Set(this.#findings.map((finding) => finding.properties.path)).size;
		return `${plural(this.#findings.length, "finding")} in ${plural(files, "file")}.`;
	}

	/** The log as SARIF JSON text, indented by two spaces and ending in a newline. */
	renderJson(): string {
		return `${JSON.stringify(this, null, 2)}\n`;
	}

	/** The log as JSON. */
	toJSON(): SarifLog {
		const { $schema, version, runs } = this;
		return { $schema, version, runs };
	}
}

// What a dismissal's kind adds after its time: ", a false positive", ", won't fix", or the files that mitigate it.
