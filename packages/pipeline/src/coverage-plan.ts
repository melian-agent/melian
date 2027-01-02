import { createHash } from "node:crypto";
import {
	canonicalJson,
	Finding,
	FindingError,
	fileEntriesSchema,
	findingIdPattern,
	hashPattern,
	objectIdPattern,
	scrutinyLevels,
} from "@melian-agent/core";
import Type from "typebox";
import Value from "typebox/value";
import type { CoveragePlan, ReadReason } from "./coverage-reader.ts";

const strict = { additionalProperties: false } as const;
const text = Type.String({ minLength: 1 });
const objectId = Type.String({ pattern: objectIdPattern });
const nullable = <T extends Parameters<typeof Type.Union>[0][number]>(schema: T) => Type.Union([schema, Type.Null()]);

const reasons = [
	"noRecord",
	"unfinished",
	"injection",
	"missingRecord",
	"partial",
	"fileChanged",
	"level",
	"digest",
	"version",
	"model",
	"mergeBases",
	"changedFinding",
] as const satisfies readonly ReadReason[];
// The compiler refuses this line when the reader gains a reason the schema does not list.
const everyReason: [Exclude<ReadReason, (typeof reasons)[number]>] extends [never] ? true : never = true;
void everyReason;

const recordIds = Type.Array(Type.String({ pattern: hashPattern }));
const reason = Type.Union(reasons.map((each) => Type.Literal(each)));

const sightingNames = Type.Array(
	Type.Object(
		{ record: Type.String({ pattern: hashPattern }), finding: Type.String({ pattern: hashPattern }) },
		strict,
	),
);

/** Version 5 of a plan, as `CoverageAnswer.plan` writes it, with no field it does not write. */
const planSchema = Type.Object(
	{
		v: Type.Literal(5),
		changeset: text,
		revision: text,
		base: objectId,
		head: objectId,
		mergeBases: Type.Array(objectId),
		policy: Type.Object({ commit: objectId, tier: text, floor: text }, strict),
		records: Type.Object({ store: nullable(text), commit: nullable(objectId), read: recordIds }, strict),
		rows: Type.Array(
			Type.Object(
				{
					key: text,
					lens: text,
					version: text,
					level: nullable(Type.Union(scrutinyLevels.map((level) => Type.Literal(level)))),
					owed: Type.Boolean(),
					reasons: Type.Array(reason),
					records: Type.Object(
						Object.fromEntries(reasons.map((each) => [each, Type.Optional(recordIds)])),
						strict,
					),
					coveredBy: recordIds,
					read: Type.Optional(
						Type.Array(
							Type.Object({ commit: objectId, head: fileEntriesSchema.properties.head.anyOf[0] }, strict),
							{ minItems: 1 },
						),
					),
				},
				strict,
			),
		),
		findings: Type.Array(
			Type.Object(
				{
					id: Type.String({ pattern: findingIdPattern }),
					verified: recordIds,
					refuted: recordIds,
					dismissed: recordIds,
					open: sightingNames,
					advice: sightingNames,
					candidate: Type.Boolean(),
				},
				strict,
			),
		),
		candidates: Type.Array(
			Type.Object(
				{
					id: Type.String({ pattern: findingIdPattern }),
					sightings: Type.Array(
						Type.Object(
							{
								record: Type.String({ pattern: hashPattern }),
								finding: Type.Unknown(),
								cited: Type.Array(fileEntriesSchema),
							},
							strict,
						),
					),
					answers: recordIds,
				},
				strict,
			),
		),
	},
	strict,
);

/** Why a plan's bytes were refused. */
export type PlanErrorCode = "notCanonical" | "invalidPlan" | "invalidFinding";

export class PlanError extends Error {
	readonly code: PlanErrorCode;

	constructor(code: PlanErrorCode, message: string) {
		super(message);
		this.name = "PlanError";
		this.code = code;
	}
}

/**
 * A plan's exact bytes, read once, and the plan they hold, by [the rebuild decision](../../../docs/decisions/2026-12-19-a-round-acts-on-the-answer-it-rebuilt.md).
 * Only bytes that are canonical JSON, that fit version 5's strict schema, and whose every candidate finding core's
 * `Finding.parse` accepts, parse. The plan is a cache: a caller acts only on an answer it rebuilt to these bytes.
 */
export class PlanBytes {
	readonly text: string;
	readonly plan: CoveragePlan;

	private constructor(text: string, plan: CoveragePlan) {
		this.text = text;
		this.plan = plan;
	}

	/** The SHA-256 of `bytes`, in lowercase hex, as `--expect-plan` takes it. */
	static hash(bytes: Uint8Array | string): string {
		return createHash("sha256").update(bytes).digest("hex");
	}

	/** The plan `bytes` hold, or a {@link PlanError} saying why they hold none. */
	static parse(bytes: Uint8Array): PlanBytes {
		let text: string;
		let canonical: boolean;
		let value: unknown;
		try {
			text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
			value = JSON.parse(text);
			canonical = canonicalJson(value) === text;
		} catch {
			throw new PlanError("notCanonical", "the plan is not canonical JSON");
		}
		if (!canonical) throw new PlanError("notCanonical", "the plan is not canonical JSON");
		const error = Value.Errors(planSchema, value)[0];
		if (error !== undefined)
			throw new PlanError(
				"invalidPlan",
				`the plan does not fit version 5 of its schema at ${error.instancePath || "/"}`,
			);
		const plan = value as CoveragePlan;
		for (const candidate of plan.candidates)
			for (const sighting of candidate.sightings) {
				try {
					Finding.parse(sighting.finding);
				} catch (error) {
					if (!(error instanceof FindingError)) throw error;
					throw new PlanError("invalidFinding", `candidate ${candidate.id} holds a finding core refuses`);
				}
			}
		return new PlanBytes(text, plan);
	}

	/** Whether `plan`, written as canonical JSON, is these bytes. */
	matches(plan: CoveragePlan): boolean {
		return canonicalJson(plan) === this.text;
	}
}
