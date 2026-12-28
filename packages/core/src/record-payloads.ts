import { valid } from "semver";
import Type, { type Static, type TLiteral, type TSchema, type TUnion } from "typebox";
import Value from "typebox/value";
import { noRecord } from "./adjudication.ts";
import { severitySchema, thinkingLevelSchema } from "./config.ts";
import { type CheckErrorCode, FindingError } from "./errors.ts";
import { FindingKey } from "./finding-key.ts";
import { dismissalKindSchema, Finding, findingIdPattern, type StoredFinding } from "./findings.ts";
import { lensVersionDigits, type ScrutinyLevel, scrutinyLevels } from "./lens.ts";
import {
	canonicalHash,
	canonicalJson,
	hashPattern,
	type PayloadChecks,
	type RecordJson,
	type SharedRecord,
} from "./record.ts";
import { verificationSchema } from "./verification.ts";

/** What an exported record says in place of text a tool, a provider or the head's code may have written. */
export const withheld = "Melian shares none of this text, which the reviewing host's store and terminal hold";

/** The start of the caveat a review states once when no lens saw who calls the changed code. */
export const blindCallers =
	"callers were unavailable for every changed site, so no lens saw who calls the changed code";

/** The note, and the caveat, of a review in which triage chose quick for every lens. */
export const lightTriage =
	"triage chose quick for every lens, so the whole review looked lightly, at a change that can steer triage";

/** The caveat of a review in which triage was asked and gave no decision, so every lens was left at its default level. */
export const noTriage = "triage gave no decision, so every lens was left at its default level";

/**
 * The codes a record carries as they are, where a reason or an error would otherwise be text: a check error's, a task
 * outcome's, a manifest's and the export's own.
 */
export const recordCodes = [
	...([
		"unknownCheck",
		"unknownTier",
		"tierCycle",
		"unknownConversation",
		"notCompleted",
		"noEnvironment",
		"worktreeFailed",
		"toolMissing",
		"toolFailed",
		"timeout",
		"aborted",
		"nothingToCheck",
		"outputTooLarge",
		"invalidOutput",
		"unreadable",
		"tooLarge",
	] as const satisfies readonly CheckErrorCode[]),
	"failed",
	"orphaned",
	"faulted",
	noRecord,
	"unexpected",
	"withheld",
	"unkeyed",
	"unjudged",
] as const;

/**
 * A telemetry stage's outcome: a Pi task's end, as the telemetry projection reads it, a check record's, or a run row's
 * `ran` or `reused`.
 */
export const telemetryOutcomes = [
	"ran",
	"reused",
	"running",
	"completed",
	"superseded",
	"failed",
	"aborted",
	"orphaned",
	"faulted",
	"timed-out",
	"skipped",
	"ended",
	"provisional",
] as const;

/** An Enola snapshot's ID, which Melian computes as a SHA-256 hash. */
export const snapshotIdPattern = "^sha256:[0-9a-f]{64}$";

/** A git object ID, SHA-1 or SHA-256, as a revision names a commit. */
export const objectIdPattern = "^(?:[0-9a-f]{40}|[0-9a-f]{64})$";

/** The receipt a record keeps of Enola's: the three fields Melian checks, in the order Melian writes them. */
const receiptPattern =
	'^\\{"format_version":1,"snapshot_id":"sha256:[0-9a-f]{64}","enola_version":"([0-9][0-9A-Za-z.+-]{0,63})"\\}$';

/** Whether `text` is a receipt as a record keeps it, its Enola version in semver's own form, which `valid` decides. */
export function isReceipt(text: string): boolean {
	const version = new RegExp(receiptPattern).exec(text)?.[1];
	return version !== undefined && isSemver(version);
}

/**
 * Whether a record may carry `version` as a tool's: a version in semver's own form of at most 64 characters, which
 * `valid` decides, or Melian's `unavailable`. A tool's version comes from its installed manifest, which the head can
 * write, so anything else is text Melian did not write.
 */
export function isToolVersion(version: string): boolean {
	return version === "unavailable" || isSemver(version);
}

function isSemver(version: string): boolean {
	return version.length <= 64 && valid(version) === version;
}

/** How many hex digits of its hash the verifier's version keeps, which pipeline's `verifierVersion` cuts it to. */
export const verifierVersionDigits = 16;

const lensVersion = new RegExp(`^[0-9a-f]{${lensVersionDigits}}$`);
const verifierVersion = new RegExp(`^[0-9a-f]{${verifierVersionDigits}}$`);

/** Whether `name` is a lens's, a decision question's or the verifier's, whose result a check record never holds. */
export function hasOwnRecord(name: string): boolean {
	return name.startsWith("lens.") || name.startsWith("decisions.") || name === "verifier";
}

// A check's version as a record holds it: a lens's and the verifier's are Melian's hashes, and any other check's is a
// tool's, or Melian's sentence where the tool's was not one.
function checkVersion(name: string, version: string): boolean {
	if (name.startsWith("lens.")) return lensVersion.test(version);
	if (name === "verifier") return verifierVersion.test(version);
	return version === withheld || isToolVersion(version);
}

// A probing run's planner reports under the run's version and level with this role after them, a producer of its own.
const plannerRole = "planner";

/** A lens finding's source version read into its parts. */
export type LensVersionParts = {
	/** The lens's version hash. */
	readonly hash: string;
	/** The scrutiny level the run reviewed at, absent for a version 1 lens task, which resumes with none. */
	readonly level?: ScrutinyLevel;
	/** Whether a probing run's planner reported it, under the run's version and level. */
	readonly planner: boolean;
};

/**
 * Reads a lens finding's source version, `<hash>`, `<hash>@<level>` or `<hash>@<level>@planner`, into its parts, or
 * answers undefined for any other text, which no Melian lens writes.
 */
export function lensVersionParts(version: string): LensVersionParts | undefined {
	const [hash, level, role, ...rest] = version.split("@");
	if (rest.length > 0 || !lensVersion.test(hash ?? "")) return undefined;
	if (level === undefined) return { hash: hash!, planner: false };
	if (!scrutinyLevels.includes(level as never) || (role !== undefined && role !== plannerRole)) return undefined;
	return { hash: hash!, level: level as ScrutinyLevel, planner: role === plannerRole };
}

// A finding's source as a record holds it: a lens's version at its level, or a check's version as `checkVersion` has.
function sourceVersion(check: string, version: string): boolean {
	return check.startsWith("lens.") ? lensVersionParts(version) !== undefined : checkVersion(check, version);
}

const strict = { additionalProperties: false } as const;
const text = Type.String({ minLength: 1 });
const count = Type.Integer({ minimum: 0 });
const findingId = Type.String({ pattern: findingIdPattern });
const hash = Type.String({ pattern: hashPattern });
// The title marks each field that names another record, so a test can find every one and hold `recordsNamed` to them.
export const recordIdTitle = "record ID";
const recordId = Type.String({ pattern: hashPattern, title: recordIdTitle });
const objectId = "(?:[0-9a-f]{40}|[0-9a-f]{64})";
const revision = Type.String({ pattern: `^${objectId}\\.\\.${objectId}$` });
// TypeBox types a union built by `map` as `never`, since it reads literals only from a tuple; the cast names the tuple.
type Literals<T extends readonly string[]> = { -readonly [K in keyof T]: TLiteral<T[K] & string> };
const literals = <const T extends readonly string[]>(values: T) =>
	Type.Union(values.map((each) => Type.Literal(each))) as unknown as TUnion<Literals<T>>;
const level = literals(scrutinyLevels);
const nullable = <T extends TSchema>(schema: T) => Type.Union([schema, Type.Null()]);
// A sighting is checked by `Finding.parse`, the authority on what a finding is, after the shape.
const sightings = Type.Array(Type.Unknown());
const v = Type.Literal(1);
const code = literals([...recordCodes, withheld]);
const caveat = literals([blindCallers, lightTriage, withheld]);
const coverage = nullable(Type.Object({ graph: nullable(hash), review: nullable(hash), test: nullable(hash) }, strict));
const thinking = Type.Union([thinkingLevelSchema, Type.Literal("unset")]);

const snapshot = Type.Object(
	{
		commit: Type.String({ pattern: objectIdPattern }),
		snapshotId: Type.String({ pattern: snapshotIdPattern }),
		receipt: Type.Union([Type.Literal(withheld), Type.String({ pattern: receiptPattern })]),
		cacheKey: nullable(hash),
		coverage,
	},
	strict,
);
// A record keeps no note, since a note is a check's own text.
const notes = Type.Array(Type.String(), { maxItems: 0 });
const name = text;
// Why a check was skipped, where it says.
const skipCause = literals(["noProductionLines", "headNotAllowed", "timeout", "unmutated", "covered", "triage"]);

const version = nullable(text);

/**
 * The JSON Schema of a check's result as its record holds it: the run record `melian.checks` keeps, with `null` where
 * the stored record leaves a field out, so a record missing any field is refused.
 */
export const checkResultSchema = Type.Union([
	Type.Object(
		{ name, status: Type.Literal("ran"), version, findings: count, notes, snapshots: nullable(Type.Array(snapshot)) },
		strict,
	),
	Type.Object({ name, status: Type.Literal("provisional"), version, findings: count, notes, reason: code }, strict),
	Type.Object(
		{
			name,
			status: Type.Literal("skipped"),
			reason: code,
			cause: nullable(skipCause),
		},
		strict,
	),
	Type.Object(
		{ name, status: Type.Literal("failed"), reason: literals(recordCodes), error: Type.Literal(withheld) },
		strict,
	),
]);

/** A check record's payload: the check's result and the findings it reported at the record's revision. */
export const checkPayloadSchema = Type.Object({ v, result: checkResultSchema, sightings }, strict);

const budgetEnd = Type.Object(
	{ budget: Type.Union([Type.Literal("tokens"), Type.Literal("tools")]), limit: count, tokens: count, tools: count },
	strict,
);
const lineageFields = {
	model: text,
	thinking: nullable(Type.Object({ level: thinking, wanted: thinking, by: text }, strict)),
	wanted: nullable(text),
	by: text,
	moved: nullable(Type.Object({ by: text, from: text, to: text }, strict)),
	outside: Type.Boolean(),
};
// Version 2 adds `answeredAt`, the level the model's own route entry ran it at, from a closed set of levels.
const lineage = Type.Object({ ...lineageFields, answeredAt: nullable(thinkingLevelSchema) }, strict);
const legacyLineage = Type.Object(lineageFields, strict);

// A check record's fields as a review decided them, with `null` where the record leaves one out.
const decidedFields = <T extends TSchema>(lineage: T) => ({
	name: text,
	reason: nullable(code),
	error: nullable(code),
	version: nullable(text),
	level: nullable(level),
	budgetEnded: nullable(budgetEnd),
	caveats: nullable(Type.Array(caveat)),
	coverage,
	lineage: nullable(lineage),
});

// The check record a run decided, with `null` where the record leaves a field out. A reader takes it as the run's
// result, so a record that must hold one and does not reads as not reviewed.
const decidedStatus = literals(["ran", "ended", "failed"]);
const decidedCheckSchema = Type.Object({ ...decidedFields(lineage), status: decidedStatus }, strict);
const legacyDecidedCheckSchema = Type.Object({ ...decidedFields(legacyLineage), status: decidedStatus }, strict);
// A lens's decided check, which also names the attacks its prober's own budget stopped it reaching.
const unreached = nullable(Type.Array(Type.Integer({ minimum: 1 })));
const lensCheckSchema = Type.Object({ ...decidedFields(lineage), status: decidedStatus, unreached }, strict);
const unreachedLensCheckSchema = Type.Object(
	{ ...decidedFields(legacyLineage), status: decidedStatus, unreached },
	strict,
);

const trigger = Type.Union([
	Type.Object({ kind: Type.Literal("severity"), severity: severitySchema }, strict),
	Type.Object(
		{ kind: Type.Literal("budget"), budget: Type.Union([Type.Literal("tokens"), Type.Literal("tools")]) },
		strict,
	),
]);
const findingIds = Type.Array(findingId);

/**
 * A lens run's outcome. Every field is present, `null` where the run has no such fact, and the spend is in whole
 * millionths of a US dollar, since a record holds integers only.
 */
export const lensOutcomeSchema = Type.Union([
	Type.Object(
		{
			status: Type.Literal("done"),
			model: nullable(text),
			budgetEnded: nullable(budgetEnd),
			capped: nullable(count),
			escalation: nullable(
				Type.Object(
					{ trigger, to: nullable(text), carried: findingIds, kept: findingIds, refuted: findingIds },
					strict,
				),
			),
			usage: nullable(Type.Object({ models: Type.Array(text), tokens: count, costMicros: count }, strict)),
		},
		strict,
	),
	Type.Object({ status: Type.Literal("unanswered"), reason: code }, strict),
	Type.Object({ status: Type.Literal("exhausted"), tried: Type.Array(text), reason: code }, strict),
]);

// A tree entry's mode, as git writes one: a directory, a file, an executable, a symlink or a submodule.
const entry = Type.Object(
	{
		mode: Type.String({ pattern: "^(?:040000|100644|100755|120000|160000)$" }),
		oid: Type.String({ pattern: `^${objectId}$` }),
	},
	strict,
);

/**
 * A file's tree entries at a revision's merge base and head, `null` on a side that holds no such path. A record lists
 * files in path order, each once, so one set of files has one form.
 */
export const fileEntriesSchema = Type.Object({ path: text, base: nullable(entry), head: nullable(entry) }, strict);
/**
 * What a lens run was shown of the change: the coverage version its reads are judged under, the number of merge bases
 * the round saw, and each changed file the run was shown any line of, in path order. A file states its key, its entries
 * at the merge base and the head, the sha256 of its diff rows as `read_diff` serves them, whether the run was shown
 * every row, and the digest of the committed policy it ran under for that file, `null` under a policy no revision holds.
 */
export const deliverySchema = Type.Object(
	{
		coverageVersion: Type.Integer({ minimum: 1 }),
		mergeBases: count,
		shown: Type.Array(
			Type.Object(
				{ ...fileEntriesSchema.properties, rows: hash, whole: Type.Boolean(), policy: nullable(hash) },
				strict,
			),
		),
	},
	strict,
);
/**
 * A lens record's payload: the lens, its version and level, whether the run probed, its outcome, each finding it
 * reported with the tree entries of every file that finding cites, what the run was shown, `null` where Melian could
 * not name it, and the check record the review decided for the run that stands for the lens, `null` in a
 * record exported as the lens ended, before the review decided. Since version 2 its check names the attacks its prober's
 * own budget stopped it reaching, `null` when there were none, since version 3 its lineage names `answeredAt`, and
 * since version 4 each sighting states its cited entries and its delivery states what the run was shown.
 */
export const lensPayloadSchema = Type.Object(
	{
		v: Type.Literal(4),
		name: text,
		version: Type.String({ pattern: lensVersion.source }),
		level,
		probe: Type.Boolean(),
		outcome: lensOutcomeSchema,
		sightings: Type.Array(Type.Object({ finding: Type.Unknown(), cited: Type.Array(fileEntriesSchema) }, strict)),
		delivery: nullable(deliverySchema),
		check: nullable(lensCheckSchema),
	},
	strict,
);

// A report a run was handed, named as a claim's `from` names it: its lens record's ID and the hash of the finding there.
const reportPair = Type.Object({ record: recordId, finding: hash }, strict);
/**
 * A lens record's payload at version 5, which keeps every field of version 4. Its delivery names each report the run was
 * handed, by its lens record and the hash of its finding, with its finding ID, its list, how the run's variant claims its
 * record and whether its diff was cut. `checked` holds each "fixed" answer: the entry, the report that answers it, which
 * carries its own explanation and evidence, the entries of the files the check rests on, and, for a probing entry, the
 * ID `run_probe` returned for a probe of this record's own run, `null` otherwise. Those files are every file the report
 * cites and every file the fallen sighting cites, in path order; core cannot see the sighting, so the reader checks it.
 * `held` names each entry a re-report restated.
 */
export const lensPayloadV5Schema = Type.Object(
	{
		...lensPayloadSchema.properties,
		v: Type.Literal(5),
		delivery: nullable(
			Type.Object(
				{
					...deliverySchema.properties,
					handed: Type.Array(
						Type.Object(
							{
								...reportPair.properties,
								id: findingId,
								list: Type.Union([Type.Literal(1), Type.Literal(2)]),
								claims: Type.Union([Type.Literal("version"), Type.Literal("digest"), Type.Literal("fallback")]),
								cut: Type.Boolean(),
							},
							strict,
						),
					),
				},
				strict,
			),
		),
		checked: Type.Array(
			Type.Object(
				{
					entry: reportPair,
					finding: Type.Unknown(),
					cited: Type.Array(fileEntriesSchema),
					probe: nullable(Type.String({ pattern: "^p[0-9]+$" })),
				},
				strict,
			),
		),
		held: Type.Array(reportPair),
	},
	strict,
);

/** A lens record's payload as version 3 wrote it, whose sightings state no cited entries. */
const lensPayloadV3Schema = Type.Object(
	{ ...lensPayloadSchema.properties, v: Type.Literal(3), sightings, delivery: Type.Null() },
	strict,
);

/** A lens record's payload as version 2 wrote it, whose check names the attacks it never reached but no `answeredAt`. */
const lensPayloadV2Schema = Type.Object(
	{ ...lensPayloadV3Schema.properties, v: Type.Literal(2), check: nullable(unreachedLensCheckSchema) },
	strict,
);

/** A lens record's payload as version 1 wrote it, whose check names neither its unreached attacks nor `answeredAt`. */
export const legacyLensPayloadSchema = Type.Object(
	{ ...lensPayloadV3Schema.properties, v, check: nullable(legacyDecidedCheckSchema) },
	strict,
);

const source = Type.Object({ check: text, version: nullable(text) }, strict);

const claim = { id: findingId, source, verification: verificationSchema };

const verificationOutcome = Type.Union([
	Type.Object({ status: Type.Literal("done"), model: text }, strict),
	Type.Object({ status: Type.Literal("ended"), budgetEnded: budgetEnd }, strict),
	Type.Object({ status: Type.Union([Type.Literal("unanswered"), Type.Literal("exhausted")]), reason: code }, strict),
]);

/**
 * A verification record's payload: each claim's verdict with the tree entries of every file its merged finding's
 * members cite, each dismissed finding the verifier was shown with the ID of its dismissal record, each candidate's
 * outcome with the report IDs of every claim the review sent a verifier for it, none when it sent nothing, and the
 * verifier's check record, `null` when the review decided none.
 */
export const verificationPayloadSchema = Type.Object(
	{
		v: Type.Literal(5),
		claims: Type.Array(Type.Object({ ...claim, cited: Type.Array(fileEntriesSchema, { minItems: 1 }) }, strict)),
		dismissals: Type.Array(Type.Object({ finding: findingId, record: recordId }, strict)),
		outcomes: Type.Array(
			Type.Object({ candidate: findingId, members: Type.Array(findingId), outcome: verificationOutcome }, strict),
		),
		check: nullable(decidedCheckSchema),
	},
	strict,
);

// A verification record's payload at version 6: each claim also names, in `from`, the lens record and finding hash of
// every text its verifier was shown, none for a finding no lens record holds, and in `probed`, the lens records whose
// probe evidence its verifier was shown. A claim on a fix check names in `checks` the one lens record whose check made it;
// it then judges one text. Its `doubts` name the verification records whose doubts about the texts in `from` it answers.
export const verificationPayloadV6Schema = Type.Object(
	{
		...verificationPayloadSchema.properties,
		v: Type.Literal(6),
		claims: Type.Array(
			Type.Object(
				{
					...claim,
					cited: Type.Array(fileEntriesSchema, { minItems: 1 }),
					from: Type.Array(Type.Object({ record: recordId, finding: hash }, strict)),
					probed: Type.Array(recordId),
					checks: Type.Optional(recordId),
					doubts: Type.Optional(Type.Array(recordId)),
				},
				strict,
			),
		),
	},
	strict,
);

/** A verification record's payload as version 4 wrote it, whose outcomes name no members. */
const verificationPayloadV4Schema = Type.Object(
	{
		...verificationPayloadSchema.properties,
		v: Type.Literal(4),
		outcomes: Type.Array(Type.Object({ candidate: findingId, outcome: verificationOutcome }, strict)),
	},
	strict,
);

const unchosenClaims = Type.Array(
	Type.Object(
		{
			id: findingId,
			source,
			verification: Type.Object(Type.Omit(verificationSchema, ["choice"]).properties, strict),
		},
		strict,
	),
);

/** A verification record's payload as version 3 wrote it, whose claims state no entries. */
const verificationPayloadV3Schema = Type.Object(
	{ ...verificationPayloadV4Schema.properties, v: Type.Literal(3), claims: Type.Array(Type.Object(claim, strict)) },
	strict,
);

/** A verification record's payload as version 2 wrote it, whose claims state no choice of severity. */
const verificationPayloadV2Schema = Type.Object(
	{ ...verificationPayloadV4Schema.properties, v: Type.Literal(2), claims: unchosenClaims },
	strict,
);

/**
 * A verification record's payload as version 1 wrote it, whose claims state no choice of severity and whose check's
 * lineage names no `answeredAt`.
 */
export const legacyVerificationPayloadSchema = Type.Object(
	{ ...verificationPayloadV4Schema.properties, v, claims: unchosenClaims, check: nullable(legacyDecidedCheckSchema) },
	strict,
);

/** A walkthrough record's payload: the route that wrote it and the walkthrough, `null` where it has no diagram or note. */
export const walkthroughPayloadSchema = Type.Object(
	{
		v,
		route: text,
		summary: text,
		files: Type.Array(Type.Object({ path: text, summary: text }, strict)),
		diagram: nullable(text),
		note: nullable(text),
	},
	strict,
);

/**
 * A triage record's payload: the decision, or why there is none, and whether the decider's input was cut. Each answer's
 * distribution is in whole millionths, since a record holds integers only.
 */
export const triagePayloadSchema = Type.Object(
	{
		v,
		decision: nullable(
			Type.Object(
				{
					questionSet: Type.Object({ name: text, version: text }, strict),
					decider: text,
					calibrated: Type.Boolean(),
					model: nullable(text),
					answers: Type.Array(
						Type.Object(
							{ question: text, distribution: Type.Record(Type.String(), count), chosen: text },
							strict,
						),
					),
				},
				strict,
			),
		),
		failure: nullable(code),
		inputCut: Type.Boolean(),
	},
	strict,
);

/** A telemetry record's payload: a round's duration and each stage's spend, in whole millionths of a US dollar. */
export const telemetryPayloadSchema = Type.Object(
	{
		v,
		durationMs: nullable(count),
		stages: Type.Array(
			Type.Object(
				{
					name: text,
					level: nullable(level),
					models: Type.Array(text),
					durationMs: nullable(count),
					tokens: nullable(count),
					cacheRead: nullable(count),
					costMicros: nullable(count),
					outcome: literals([...telemetryOutcomes, withheld]),
					tools: nullable(count),
					limits: nullable(Type.Object({ tokens: nullable(count), tools: nullable(count) }, strict)),
					ended: nullable(Type.Union([Type.Literal("tokens"), Type.Literal("tools")])),
					usageIncomplete: Type.Boolean(),
				},
				strict,
			),
		),
	},
	strict,
);

const files = Type.Array(fileEntriesSchema);

/**
 * A dismissal record's payload, by rule 5 of the shared record decision: the dismisser, the reason, the time, the
 * severity the verdict showed, the frozen sighting with the revision it was seen at, the head the dismissal was made
 * at, the rounds its writer listed, and the accepted trigger with its proof. `frontier` names, in ID order, every round
 * of the changeset its writer's store held as the dismissal was made; a reader counts the sightings of a round neither
 * it nor any ancestor of it names, and applies no dismissal whose record has none.
 */
export const legacyDismissalPayloadSchema = Type.Object(
	{
		v,
		by: text,
		reason: text,
		at: text,
		severity: severitySchema,
		sighting: Type.Object({ revision, finding: Type.Unknown() }, strict),
		head: Type.String({ pattern: `^${objectId}$` }),
		rounds: Type.Array(recordId),
		frontier: Type.Optional(Type.Array(recordId)),
		trigger: Type.Object({ hash, proof: Type.Array(Type.Object({ file: text, hash }, strict)) }, strict),
	},
	strict,
);

/**
 * A dismissal record's payload since version 2: version 1's fields, why the finding was dismissed, the files that
 * mitigate it when other code handles it, and the tree entries of the files its sighting cites and of those mitigating
 * files at the sighting's revision. A reader holds the dismissal only while those entries stand.
 */
export const dismissalPayloadSchema = Type.Object(
	{
		...legacyDismissalPayloadSchema.properties,
		v: Type.Literal(2),
		kind: dismissalKindSchema,
		mitigatedBy: nullable(Type.Array(text, { minItems: 1 })),
		cited: Type.Array(fileEntriesSchema, { minItems: 1 }),
		mitigating: files,
	},
	strict,
);

// One report a dismissal answers: the round that made it, the lens or check record of the round, and the report's hash.
const answeredReport = Type.Object({ round: recordId, record: recordId, finding: hash }, strict);

/**
 * A dismissal record's payload, version 3, by the decision that a dismissal names the reports it answers: who dismissed
 * the finding, why, when and of what kind, the files that mitigate it, the revision it was made at, and each report it
 * answers, by `canonicalHash` of the finding as its record holds it. It copies nothing of the finding, which a reader takes from the records it names.
 */
export const dismissalPayloadV3Schema = Type.Object(
	{
		v: Type.Literal(3),
		by: text,
		reason: text,
		at: text,
		kind: dismissalKindSchema,
		mitigatedBy: nullable(Type.Array(text, { minItems: 1 })),
		revision,
		sightings: Type.Array(answeredReport, { minItems: 1 }),
	},
	strict,
);

const accountFields = {
	checks: Type.Array(text),
	records: Type.Array(recordId),
	filled: Type.Array(
		Type.Object({ ...decidedFields(legacyLineage), status: literals(["skipped", "failed"]) }, strict),
	),
	allowSkip: Type.Array(text),
	producers: Type.Array(Type.Object({ check: text, version: nullable(text), ids: nullable(findingIds) }, strict)),
};
const resolutionPolicy = nullable(Type.String({ pattern: "^[0-9]+:[0-9a-f]{16}$" }));

/**
 * An account record's payload: how a round accounts for every check its tier names. It holds the tier's checks in tier
 * order, the IDs of the check, lens, verification and triage records it counts, the record it made for each check no record holds, the checks
 * whose skip lets the review pass, and the sources whose findings the review counts, each with the finding IDs it keeps
 * where it keeps only some. Version 2 names the resolution policy the review decided under by its fingerprint, or
 * `null` when the review read no policy source, so a reader decides the round only under that policy.
 */
export const accountPayloadSchema = Type.Object(
	{
		v: Type.Literal(3),
		...accountFields,
		// A skip states its cause, so a reader of the shared records tells a covered skip from another.
		filled: Type.Array(
			Type.Union([
				Type.Object(
					{ ...decidedFields(legacyLineage), status: Type.Literal("skipped"), cause: nullable(skipCause) },
					strict,
				),
				Type.Object({ ...decidedFields(legacyLineage), status: Type.Literal("failed") }, strict),
			]),
		),
		resolutionPolicy,
	},
	strict,
);

const commitId = Type.String({ pattern: objectIdPattern });

// An account record's payload at version 4, which also names the basis of the answer its round acted on: the policy
// commit, and the `melian/state` commit of a `git:` store or the sorted record IDs of a `dir:` store, or `null` for a
// round that read no answer.
export const accountPayloadV4Schema = Type.Object(
	{
		...accountPayloadSchema.properties,
		v: Type.Literal(4),
		basis: nullable(
			Type.Object(
				{
					policy: commitId,
					store: Type.Union([
						Type.Object({ git: commitId }, strict),
						Type.Object({ dir: Type.Array(recordId) }, strict),
					]),
				},
				strict,
			),
		),
	},
	strict,
);

/**
 * An account record's payload at version 5, which keeps every field of version 4. `policy` is the commit the round read
 * its policy and standards from, `null` under a policy no commit holds. A standard a lens looked up, and did not carry,
 * had the text that commit has.
 */
export const accountPayloadV5Schema = Type.Object(
	{ ...accountPayloadV4Schema.properties, v: Type.Literal(5), policy: nullable(commitId) },
	strict,
);

/** An account record's payload at version 2, which main wrote before a filled skip stated its cause. */
export const accountPayloadV2Schema = Type.Object({ v: Type.Literal(2), ...accountFields, resolutionPolicy }, strict);

/** An account record's payload at version 1, which main wrote before accounts named their resolution policy. */
export const legacyAccountPayloadSchema = Type.Object({ v, ...accountFields }, strict);

export type CheckPayload = Static<typeof checkPayloadSchema>;
/** A lens record's payload as version 4 wrote it, before a run could be handed reports to check. */
export type LensPayloadV4 = Static<typeof lensPayloadSchema>;
export type LensPayloadV5 = Static<typeof lensPayloadV5Schema>;
/** A lens record's payload at version 4 or 5, whose sightings state their cited entries. */
export type LensPayload = LensPayloadV4 | LensPayloadV5;
export type LegacyLensPayload = Static<typeof legacyLensPayloadSchema>;
/** A lens record's payload as version 3 wrote it, its sightings bare findings. */
export type LensPayloadV3 = Static<typeof lensPayloadV3Schema>;

/**
 * The findings a lens record's payload of any version holds, without the entries a version 4 sighting states. A version 5
 * record's fixed reports are no findings, but an injection attempt one flags is listed after its sightings, unless the
 * record already lists the same report, word for word.
 */
export function lensFindings(payload: LensPayload | LensPayloadV3 | LegacyLensPayload): unknown[] {
	if (payload.v !== 4 && payload.v !== 5) return payload.sightings;
	const sighted = payload.sightings.map(({ finding }) => finding);
	if (payload.v === 4) return sighted;
	// A fixed report answers a handed entry and raises no finding, but an injection attempt it flags is shown, never hidden.
	const flagged = payload.checked
		.map(({ finding }) => finding)
		.filter((each) => Finding.parse(each).injectionAttempt());
	const seen = new Set(sighted.map((each) => canonicalHash(each)));
	// A set keeps its size when it holds the value already.
	return [...sighted, ...flagged.filter((each) => seen.size < seen.add(canonicalHash(each)).size)];
}

/**
 * The ID of every record `record` names that its store should hold, each as often as it is named. It leaves out the names
 * a store may rightly lack: the rounds and `frontier` a dismissal lists and the records a `dir:` basis lists, since their
 * writer read another store; the reports a version 3 dismissal names, since a reader looks those up in every record it
 * was given and says itself which it lacks; the dismissals a verifier was shown, since a host may keep one to itself; and what a record
 * supersedes, which rule 4 lets be absent.
 */
export function recordsNamed(record: SharedRecord): string[] {
	const manifest = record.manifest();
	if (manifest !== undefined) {
		const { read, walkthrough, replaces, before, relied } = manifest;
		return [
			...read.map(({ id }) => id),
			...(walkthrough === null ? [] : [walkthrough.id]),
			...replaces,
			...before,
			...relied,
		];
	}
	// A round names no telemetry, so the round's ID, its key, is all that ties the two together.
	if (record.kind === "telemetry") return [record.key];
	if (record.kind === "account") return [...(record.payload as AccountPayload).records];
	if (record.kind === "lens") {
		const payload = record.payload as LensPayload | LensPayloadV3 | LegacyLensPayload;
		if (payload.v !== 5) return [];
		const answered = payload.checked.map(({ entry }) => entry);
		return [...(payload.delivery?.handed ?? []), ...answered, ...payload.held].map((report) => report.record);
	}
	if (record.kind !== "verification") return [];
	const claims = (record.payload as unknown as { claims: readonly Partial<VerificationClaimV6>[] }).claims;
	return claims.flatMap(({ from = [], probed = [], checks, doubts = [] }) => [
		...from.map((report) => report.record),
		...probed,
		...(checks === undefined ? [] : [checks]),
		...doubts,
	]);
}
export type VerificationPayload = Static<typeof verificationPayloadSchema>;
/** A verification record's payload at version 6, whose claims name the texts and probes their verifier was shown. */
export type VerificationPayloadV6 = Static<typeof verificationPayloadV6Schema>;
type VerificationClaimV6 = VerificationPayloadV6["claims"][number];
/** A verification record's payload as version 4 wrote it, whose outcomes name no members. */
export type VerificationPayloadV4 = Static<typeof verificationPayloadV4Schema>;
export type LegacyVerificationPayload = Static<typeof legacyVerificationPayloadSchema>;
export type WalkthroughPayload = Static<typeof walkthroughPayloadSchema>;
export type TriagePayload = Static<typeof triagePayloadSchema>;
export type TelemetryPayload = Static<typeof telemetryPayloadSchema>;
export type DismissalPayload = Static<typeof dismissalPayloadSchema>;
export type DismissalPayloadV3 = Static<typeof dismissalPayloadV3Schema>;
export type LegacyDismissalPayload = Static<typeof legacyDismissalPayloadSchema>;
export type FileEntries = Static<typeof fileEntriesSchema>;
export type AccountPayload = Static<typeof accountPayloadSchema>;
export type AccountPayloadV2 = Static<typeof accountPayloadV2Schema>;
/** An account record's payload of any version a reader accepts. */
export type AnyAccountPayload =
	| AccountPayloadV5
	| AccountPayloadV4
	| AccountPayload
	| AccountPayloadV2
	| LegacyAccountPayload;
/** An account record's payload at version 4, which names the basis its round read. */
export type AccountPayloadV4 = Static<typeof accountPayloadV4Schema>;
/** An account record's payload as a review writes it now. */
export type AccountPayloadV5 = Static<typeof accountPayloadV5Schema>;
export type LegacyAccountPayload = Static<typeof legacyAccountPayloadSchema>;

function shape(schema: TSchema, payload: RecordJson): string | undefined {
	const [error] = Value.Errors(schema, payload);
	if (error === undefined) return undefined;
	// The path keeps a segment only where the schema's own path names it: a property it defines, or an index into an
	// array it defines. Any other segment, an unknown field's or a map's key however it is spelt, is the record's text.
	// Melian's record schemas use `anyOf` for their unions and no other combinator.
	const known = error.schemaPath.split("/").slice(1);
	let at = 0;
	const where = error.instancePath
		.split("/")
		.slice(1)
		.map((segment) => {
			while (known[at] === "anyOf") at += 2;
			if (known[at] === "properties" && known[at + 1] === segment) {
				at += 2;
				return segment;
			}
			if (known[at] === "items") {
				at += 1;
				return segment;
			}
			// Past a segment the schema does not name, every segment is the record's.
			at = known.length;
			return "*";
		})
		.join("/");
	return `does not match its schema at ${error.instancePath === "" ? "(top level)" : `/${where}`}: ${error.message}`;
}

function finding(value: unknown, where: string): StoredFinding | string {
	try {
		return Finding.parse(value).toJSON();
	} catch (error) {
		if (error instanceof FindingError) return `holds a sighting at ${where} that is not a finding: ${error.code}`;
		throw error;
	}
}

// Each sighting must be a finding, and must name a producer the record is for, so a record cannot carry another's. With
// no `versions`, it may name any version Melian writes.
function sightingsOf(
	values: readonly unknown[],
	check: string,
	versions: readonly (string | undefined)[] | undefined,
	field = "",
	list = "/sightings",
): string | undefined {
	for (const [index, value] of values.entries()) {
		const parsed = finding(value, `${list}/${index}${field}`);
		if (typeof parsed === "string") return parsed;
		const { source } = parsed.properties;
		const { version } = source;
		const written = versions?.includes(version) ?? (version === undefined || checkVersion(check, version));
		if (source.check !== check || !written)
			return `holds a sighting at ${list}/${index} from another producer than the record's`;
	}
	return undefined;
}

const byPair = (a: { record: string; finding: string }, b: { record: string; finding: string }) =>
	byText(a.record, b.record) || byText(a.finding, b.finding);

// A version 5 record's answers: each names an entry its delivery handed, once. A "fixed" answer is the run's own report,
// never its planner's, to an entry shown whole. It names a probe only where the run probed, and states the entries of
// every file it cites, and of any other file the check rests on, in path order.
function answersOf(payload: LensPayloadV5, check: string, run: string): string | undefined {
	const handed = payload.delivery?.handed ?? [];
	if (!ordered(handed, byPair))
		return "lists the reports it was handed at /delivery/handed out of order, or one twice";
	const named = new Set(handed.map((each) => FindingKey.from(each).text));
	const unhanded = (pair: { record: string; finding: string }) => !named.has(FindingKey.from(pair).text);
	if (!ordered(payload.checked, (a, b) => byPair(a.entry, b.entry)))
		return "lists its fixed answers at /checked out of order, or one entry twice";
	const stray = payload.checked.findIndex(({ entry }) => unhanded(entry));
	if (stray !== -1) return `answers at /checked/${stray}/entry a report it was not handed`;
	const cut = new Set(handed.filter((each) => each.cut).map((each) => FindingKey.from(each).text));
	const partial = payload.checked.findIndex(({ entry }) => cut.has(FindingKey.from(entry).text));
	if (partial !== -1) return `answers at /checked/${partial}/entry a report whose diff was cut`;
	const unprobed = payload.probe ? -1 : payload.checked.findIndex(({ probe }) => probe !== null);
	if (unprobed !== -1) return `names a probe at /checked/${unprobed}/probe, though its run did not probe`;
	const foreign = sightingsOf(
		payload.checked.map(({ finding }) => finding),
		check,
		[run],
		"/finding",
		"/checked",
	);
	if (foreign !== undefined) return foreign;
	const unordered = payload.checked.findIndex(({ cited }) => !ordered(cited, (a, b) => byText(a.path, b.path)));
	if (unordered !== -1) return `lists the files at /checked/${unordered}/cited out of path order, or one twice`;
	const uncited = payload.checked.findIndex(({ finding, cited }) =>
		Finding.parse(finding)
			.cited()
			.some((path) => !cited.some((each) => each.path === path)),
	);
	if (uncited !== -1) return `leaves out at /checked/${uncited}/cited the entries of a file its report cites`;
	if (!ordered(payload.held, byPair)) return "lists the reports it restated at /held out of order, or one twice";
	const unheld = payload.held.findIndex(unhanded);
	if (unheld !== -1) return `restates at /held/${unheld} a report it was not handed`;
	return undefined;
}

// Whether `entries` state exactly the files at `paths`, in their order.
const names = (entries: readonly FileEntries[], paths: readonly string[]) =>
	entries.length === paths.length && entries.every((each, index) => each.path === paths[index]);

// Whether `values` is in the order `compare` sets, with none twice, so one account has one form.
function ordered<T>(values: readonly T[], compare: (a: T, b: T) => number): boolean {
	return values.every((value, index) => index === 0 || compare(values[index - 1] as T, value) < 0);
}

// The version a payload names, read only to pick its schema, which then checks the whole payload.
const versioned = (payload: RecordJson) => (payload as { v?: RecordJson } | null)?.v;

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

// A time as Melian stamps one: an ISO 8601 instant that reads back unchanged.
const stampedTime = (at: string) => {
	const stamped = new Date(at);
	return !Number.isNaN(stamped.getTime()) && stamped.toISOString() === at;
};

// A message names the field and never repeats its value, which may be the very text the record must not hold.
const decidedVersion = (check: { name: string; version: string | null } | null, where: string) =>
	check === null || check.version === null || checkVersion(check.name, check.version)
		? undefined
		: `names a version at ${where} that is not one Melian writes`;
const namedSource = (source: { check: string; version: string | null }, where: string) =>
	source.version === null || sourceVersion(source.check, source.version)
		? undefined
		: `names a version at ${where} that is not one Melian writes`;

const mitigatingRefusal = (kind: DismissalPayload["kind"], mitigatedBy: readonly string[] | null) =>
	(kind === "mitigated-elsewhere") !== (mitigatedBy !== null)
		? "names the files that mitigate its finding if and only if it was dismissed as mitigated elsewhere"
		: mitigatedBy !== null && !ordered(mitigatedBy, byText)
			? "lists the files that mitigate its finding out of order, or one twice"
			: undefined;

// What a version 3 dismissal's payload breaks. Whether the reports it names exist is the set's to say, never the payload's.
function namingRefusal(payload: RecordJson): string | undefined {
	const refused = shape(dismissalPayloadV3Schema, payload);
	if (refused !== undefined) return refused;
	const { at, kind, mitigatedBy, sightings } = payload as DismissalPayloadV3;
	if (!stampedTime(at)) return "holds an `at` that is not a time as Melian stamps one";
	const unnamed = mitigatingRefusal(kind, mitigatedBy);
	if (unnamed !== undefined) return unnamed;
	const inOrder = ordered(
		sightings,
		(a, b) => byText(a.round, b.round) || byText(a.record, b.record) || byText(a.finding, b.finding),
	);
	return inOrder ? undefined : "lists the reports it answers out of order, or one twice";
}
// Every payload schema a reader takes, by kind, version 1 first. `recordsNamed`'s test walks them all, and the checks
// below take a schema from nowhere else, so none can hold a record ID that test never sees.
export const payloadSchemas = {
	check: [checkPayloadSchema],
	lens: [legacyLensPayloadSchema, lensPayloadV2Schema, lensPayloadV3Schema, lensPayloadSchema, lensPayloadV5Schema],
	verification: [
		legacyVerificationPayloadSchema,
		verificationPayloadV2Schema,
		verificationPayloadV3Schema,
		verificationPayloadV4Schema,
		verificationPayloadSchema,
		verificationPayloadV6Schema,
	],
	walkthrough: [walkthroughPayloadSchema],
	triage: [triagePayloadSchema],
	telemetry: [telemetryPayloadSchema],
	account: [
		legacyAccountPayloadSchema,
		accountPayloadV2Schema,
		accountPayloadSchema,
		accountPayloadV4Schema,
		accountPayloadV5Schema,
	],
	dismissal: [legacyDismissalPayloadSchema, dismissalPayloadSchema, dismissalPayloadV3Schema],
} satisfies Record<string, readonly TSchema[]>;

// The schema of version `v`. For a version Melian never wrote it is version 1's, which refuses it, as every schema does.
const atVersion = (schemas: readonly TSchema[], v: RecordJson | undefined): TSchema =>
	schemas[(v as number) - 1] ?? schemas[0]!;

/**
 * The payload check of each kind a review writes, and of a dismissal, for {@link SharedRecord.parse}
 * and {@link RecordSet.of}. Each refuses a payload missing any field, holding one more, or of a version it does not
 * know: a lens payload takes version 5, whose fixed answers must each keep the fix-check decision's rules, version 4, which
 * holds none, and versions 3, 2 and 1, whose sightings state no cited entries, whose versions 2 and 1 name no `answeredAt`
 * in a lineage, and whose version 1 names no unreached attacks; a sighting of version 4 or 5 must state the entries of
 * exactly the files it cites; a verification payload takes version 6, whose claims name the texts their verifier was shown,
 * version 5, version 4, whose outcomes name no members, and versions 3, 2 and 1, whose claims state no entries, whose versions 2 and 1 state no choice of severity, and whose version 1 lineage names no `answeredAt`; an account takes version 2 and version 1, which names no resolution policy; a dismissal takes version
 * 3, version 2, which holds a copy of the sighting it answers, and version 1, which states no kind and no entries; every other is version 1. A version 2 dismissal must state the
 * entries of exactly the files its sighting cites.
 */
export const reviewPayloads: PayloadChecks = {
	check: (payload) => {
		const refused = shape(atVersion(payloadSchemas.check, 1), payload);
		if (refused !== undefined) return refused;
		const { result, sightings } = payload as CheckPayload;
		// Such a record would pass for a producer whose own kind of record proves more, as a lens's proves its delivery.
		if (hasOwnRecord(result.name)) return "names a producer that has a record of its own kind";
		const unwritten = decidedVersion("version" in result ? result : null, "/result/version");
		if (unwritten !== undefined) return unwritten;
		const unread = (("snapshots" in result && result.snapshots) || []).findIndex(
			({ receipt }) => receipt !== withheld && !isReceipt(receipt),
		);
		if (unread !== -1) return `names a version at /result/snapshots/${unread}/receipt that is not one Melian writes`;
		if (result.status === "failed" && sightings.length > 0) return "holds sightings for a check that failed";
		// A skipped check can raise a finding, and its result names no version to hold the finding's own to.
		return sightingsOf(sightings, result.name, "version" in result ? [result.version ?? undefined] : undefined);
	},
	lens: (payload) => {
		const named = versioned(payload);
		const refused = shape(atVersion(payloadSchemas.lens, named), payload);
		if (refused !== undefined) return refused;
		const { name, version, level, probe, sightings, check } = payload as LensPayloadV3 | LegacyLensPayload;
		if (check !== null && (check.name !== `lens.${name}` || check.version !== version || check.level !== level))
			return "holds the check of another lens, version or level than its own";
		// Only a run that probes has a planner of its own, so only its record holds the planner's sightings.
		const run = `${version}@${level}`;
		const versions = probe ? [run, `${run}@${plannerRole}`] : [run];
		if (named !== 4 && named !== 5) return sightingsOf(sightings, `lens.${name}`, versions);
		const cited = (payload as LensPayload).sightings;
		const foreign = sightingsOf(
			cited.map(({ finding }) => finding),
			`lens.${name}`,
			versions,
			"/finding",
		);
		if (foreign !== undefined) return foreign;
		const uncited = cited.findIndex(({ finding, cited }) => !names(cited, Finding.parse(finding).cited()));
		if (uncited !== -1)
			return `states the entries of other files at /sightings/${uncited}/cited than those its sighting cites`;
		const { delivery } = payload as LensPayload;
		if (delivery !== null && !ordered(delivery.shown, (a, b) => byText(a.path, b.path)))
			return "lists the files it was shown at /delivery/shown out of path order, or one twice";
		return named === 5 ? answersOf(payload as LensPayloadV5, `lens.${name}`, run) : undefined;
	},
	verification: (payload) => {
		const named = versioned(payload);
		const refused = shape(atVersion(payloadSchemas.verification, named), payload);
		if (refused !== undefined) return refused;
		const { claims, dismissals, check, outcomes } = payload as VerificationPayload | LegacyVerificationPayload;
		if (check !== null && check.name !== "verifier") return "holds the check of another check than the verifier";
		// A claim's verification ran under the verifier, so its version is the verifier's.
		const stamped = claims.findIndex((claim) => !verifierVersion.test(claim.verification.version));
		if (stamped !== -1)
			return `names a version at /claims/${stamped}/verification/version that is not the verifier's`;
		const unwritten =
			decidedVersion(check, "/check/version") ??
			claims.map((claim, index) => namedSource(claim.source, `/claims/${index}/source/version`)).find(Boolean);
		if (unwritten !== undefined) return unwritten;
		const shown = new Set(dismissals.map((each) => each.finding));
		if (shown.size !== dismissals.length) return "names one dismissed finding twice";
		for (const [index, claim] of claims.entries())
			for (const id of Object.keys(claim.verification.matches ?? {}))
				if (!shown.has(id)) return `matches claim ${index} against ${id}, which names no dismissal record`;
		const unsorted = (claims as readonly { cited?: readonly FileEntries[] }[]).findIndex(
			({ cited }) => cited !== undefined && !ordered(cited, (a, b) => byText(a.path, b.path)),
		);
		if (unsorted !== -1) return `lists the files at /claims/${unsorted}/cited out of path order, or one twice`;
		const unordered = (outcomes as readonly { members?: readonly string[] }[]).findIndex(
			({ members }) => members !== undefined && !ordered(members, byText),
		);
		if (unordered !== -1) return `lists the members at /outcomes/${unordered}/members out of order, or one twice`;
		for (const [index, claim] of (claims as readonly Partial<VerificationClaimV6>[]).entries()) {
			const { from, probed, checks, doubts } = claim;
			if (from === undefined || probed === undefined) continue;
			if (checks !== undefined && from.length !== 1)
				return `names a check at /claims/${index}/checks beside no text, or more than one, at /claims/${index}/from`;
			if (!ordered(doubts ?? [], byText))
				return `lists the doubts at /claims/${index}/doubts out of order, or one twice`;
			if (checks !== undefined) {
				const { evidence, verdict } = claim.verification!;
				if (verdict === "refuted" && evidence === undefined)
					return `refutes at /claims/${index} a report on a check, and gives no evidence`;
				if ((evidence ?? []).some(({ file }) => !claim.cited!.some(({ path }) => path === file)))
					return `leaves out at /claims/${index}/cited the entries of a file its evidence names`;
			}
			if (!ordered(from, (a, b) => byText(a.record, b.record) || byText(a.finding, b.finding)))
				return `lists the texts at /claims/${index}/from out of order, or one twice`;
			if (!ordered(probed, byText))
				return `lists the probed records at /claims/${index}/probed out of order, or one twice`;
			const shown = new Set([...from.map((each) => each.record), ...(checks === undefined ? [] : [checks])]);
			if (!probed.every((record) => shown.has(record)))
				return `names a probed record at /claims/${index}/probed that its texts at /claims/${index}/from do not`;
		}
		return undefined;
	},
	walkthrough: (payload) => shape(atVersion(payloadSchemas.walkthrough, 1), payload),
	triage: (payload) => shape(atVersion(payloadSchemas.triage, 1), payload),
	telemetry: (payload) => shape(atVersion(payloadSchemas.telemetry, 1), payload),
	account: (payload) => {
		const v = versioned(payload);
		const refused = shape(atVersion(payloadSchemas.account, v), payload);
		if (refused !== undefined) return refused;
		const { basis } = payload as Partial<AccountPayloadV4>;
		if (basis && "dir" in basis.store && !ordered(basis.store.dir, byText))
			return "lists the records at /basis/store/dir out of order, or one twice";
		const { checks, records, filled, allowSkip, producers } = payload as AnyAccountPayload;
		// A review fills only the tier's lenses and questions and the verifier, so any other check arrives as its record,
		// and an account cannot stand in for a record it left out. Version 1 is exempt: main's version-1 accounts honestly
		// filled static.enola, and no current code writes version 1.
		if (v !== 1) {
			const recordOnly = filled.findIndex(({ name }) => !hasOwnRecord(name));
			if (recordOnly !== -1) return `fills a check at /filled/${recordOnly} that only a record holds`;
		}
		const unwritten = [
			...filled.map((each, index) => decidedVersion(each, `/filled/${index}/version`)),
			...producers.map((each, index) => namedSource(each, `/producers/${index}/version`)),
		].find(Boolean);
		if (unwritten !== undefined) return unwritten;
		if (new Set(checks).size !== checks.length) return "names one check twice";
		if (!ordered(records, byText)) return "lists its records out of ID order, or one twice";
		if (!ordered(filled, (a, b) => byText(a.name, b.name) || byText(canonicalJson(a), canonicalJson(b))))
			return "fills its checks out of order, or one twice";
		if (!ordered(allowSkip, byText)) return "lists the skips it allows out of order, or one twice";
		const source = (each: (typeof producers)[number]) => `${each.check}@${each.version ?? ""}`;
		if (!ordered(producers, (a, b) => byText(a.check, b.check) || byText(source(a), source(b))))
			return "lists its producers out of order, or one twice";
		const unordered = producers.findIndex(({ ids }) => ids !== null && !ordered(ids, byText));
		if (unordered !== -1) return `keeps the findings at /producers/${unordered}/ids out of order, or one twice`;
		return undefined;
	},
	dismissal: (payload) => {
		if (versioned(payload) === 3) return namingRefusal(payload);
		const legacy = versioned(payload) === 1;
		const refused = shape(atVersion(payloadSchemas.dismissal, versioned(payload)), payload);
		if (refused !== undefined) return refused;
		const { at, sighting, head, frontier } = payload as DismissalPayload | LegacyDismissalPayload;
		if (!stampedTime(at)) return "holds an `at` that is not a time as Melian stamps one";
		if (sighting.revision.split("..")[1] !== head) return "names a head that is not its sighting's revision's";
		if (frontier !== undefined && !ordered(frontier, byText)) return "lists its frontier out of order, or one twice";
		const parsed = finding(sighting.finding, "/sighting/finding");
		if (typeof parsed === "string") return parsed;
		const { check, version } = parsed.properties.source;
		const unwritten = namedSource({ check, version: version ?? null }, "/sighting/finding/properties/source/version");
		if (unwritten !== undefined || legacy) return unwritten;
		const { kind, mitigatedBy, cited, mitigating } = payload as DismissalPayload;
		const unnamed = mitigatingRefusal(kind, mitigatedBy);
		if (unnamed !== undefined) return unnamed;
		if (!names(mitigating, mitigatedBy ?? []))
			return "states the entries of other files than those that mitigate its finding";
		if (mitigating.some(({ head }) => head === null || head.mode === "040000"))
			return "states a file that mitigates its finding that is no file at its head";
		if (!names(cited, Finding.parse(parsed).cited()))
			return "states the entries of other files than those its sighting cites";
		return undefined;
	},
};
