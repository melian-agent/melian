import { readFileSync } from "node:fs";
import {
	canonicalHash,
	everyRecordCounts,
	Finding,
	KeyedRequest,
	type RecordEnvelope,
	RecordError,
	RecordSet,
	reviewPayloads,
	SharedRecord,
	type StoredFinding,
} from "@melian-agent/core";
import { describe, expect, it } from "vitest";
import type { FindingsState } from "../src/findings.ts";
import { probeClaimKey } from "../src/probing.ts";
import { checkIdentity, type DismissalFacts, ReviewRecords, withheld } from "../src/review-records.ts";

const base = "a".repeat(40);
const head = "b".repeat(40);
const changeset = "c".repeat(64);
const request = "d".repeat(64);
const lensRun = { name: "security", version: "0123456789ab", level: "careful", request, probe: false } as const;

function finding(
	check: string,
	version: string | undefined,
	rule: string,
	severity: "P1" | "P3" = "P1",
): StoredFinding {
	return Finding.create({
		rule,
		message: "Unsafe input",
		file: "src/run.ts",
		startLine: 7,
		snippet: "run(input)",
		occurrence: 0,
		severity,
		cause: "introduced",
		source: { check, version },
		explanation: { what: "Unsafe input", whyHere: "New input", whatToDo: "Validate it" },
	}).toJSON();
}

const records = () => ReviewRecords.of(changeset, { base, head });
// A finding as a lens record holds it, with the entries of the one file it cites.
const cited = (sighting: StoredFinding) => ({
	finding: sighting,
	cited: [{ path: "src/run.ts", base: { mode: "100644", oid: "e".repeat(40) }, head: null }],
});

describe("ReviewRecords", () => {
	it("writes a lens run's record that its kind's check accepts, with its findings in ID order", () => {
		const first = finding("lens.security", "0123456789ab@careful", "one");
		const second = finding("lens.security", "0123456789ab@careful", "two");
		const [low, high] = first.properties.id < second.properties.id ? [first, second] : [second, first];
		const record = records().lens(
			lensRun,
			{ status: "done", model: "openai/sol", usage: { models: ["openai/sol"], tokens: 12, cost: 0.0123456 } },
			[high, low].map(cited),
		);
		expect(SharedRecord.parse(record.toJSON(), reviewPayloads).id).toBe(record.id);
		expect(record.toJSON()).toEqual({
			v: 1,
			changeset,
			revision: `${base}..${head}`,
			kind: "lens",
			key: request,
			payload: {
				v: 4,
				name: "security",
				version: "0123456789ab",
				level: "careful",
				probe: false,
				outcome: {
					status: "done",
					model: "openai/sol",
					budgetEnded: null,
					capped: null,
					escalation: null,
					usage: { models: ["openai/sol"], tokens: 12, costMicros: 12346 },
				},
				sightings: [low, high].map(cited),
				delivery: null,
				check: null,
			},
		});
	});

	it("writes the level a lineage's model answered at, and null where it names none", () => {
		const lineage = { model: "openai/terra", by: "melian.local.yaml", outside: true } as const;
		const check = (answeredAt?: "high") =>
			({
				name: "lens.security",
				status: "ran",
				version: "0123456789ab",
				level: "careful",
				lineage: { ...lineage, ...(answeredAt === undefined ? {} : { answeredAt }) },
			}) as const;
		const written = (answeredAt?: "high") => {
			const record = records().lens(lensRun, { status: "unanswered", reason: "no reply" }, [], check(answeredAt));
			expect(SharedRecord.parse(record.toJSON(), reviewPayloads).id).toBe(record.id);
			return (record.toJSON().payload as { check: { lineage: unknown } }).check.lineage;
		};
		const expected = { ...lineage, thinking: null, wanted: null, moved: null };
		expect(written("high")).toEqual({ ...expected, answeredAt: "high" });
		expect(written()).toEqual({ ...expected, answeredAt: null });
		const verification = records().verification(request, {
			shown: [],
			claims: [],
			dismissals: [],
			outcomes: [],
			check: { name: "verifier", status: "ran", lineage: { ...lineage, answeredAt: "high" } },
		});
		expect(SharedRecord.parse(verification.toJSON(), reviewPayloads).id).toBe(verification.id);
		expect(verification.toJSON().payload).toMatchObject({
			v: 6,
			check: { lineage: { ...expected, answeredAt: "high" } },
		});
	});

	it("writes each claim's stated choice of severity, which the shared record reads back", () => {
		const judged = {
			verdict: "confirmed",
			reason: "Traced it.",
			executor: "llm",
			model: "openai/sol",
			version: "0123456789abcdef",
		} as const;
		const lowered = { from: "P1", to: "P2", reason: "One caller." } as const;
		const claims = [
			{ id: "1".repeat(16), verification: { ...judged, choice: "none" } },
			{ id: "2".repeat(16), verification: { ...judged, lowered, choice: "lowered" } },
			{ id: "3".repeat(16), verification: { ...judged, choice: "refused" } },
		] as const;
		// Each claim is on a static finding, which no lens record holds, so its verifier is shown no lens text.
		const record = records().verification(request, {
			shown: [],
			claims: claims.map((claim) => ({
				...claim,
				source: { check: "static.biome", version: "2.0.0" },
				cited: [{ path: "src/review.ts", base: null, head: { mode: "100644", oid: "c".repeat(40) } }],
			})),
			dismissals: [],
			outcomes: [],
		});
		const read = SharedRecord.parse(record.toJSON(), reviewPayloads).toJSON().payload as {
			claims: { id: string; verification: unknown }[];
		};
		expect(read.claims.map(({ id, verification }) => ({ id, verification }))).toEqual(claims);
	});

	it("names in each claim every lens text its verifier was shown, and the probing runs among them", () => {
		const judged = {
			verdict: "refuted",
			reason: "Traced it.",
			executor: "llm",
			model: "openai/sol",
			version: "0123456789abcdef",
			choice: "none",
		} as const;
		const severe = finding("lens.security", "0123456789ab@careful", "one");
		const minor = finding("lens.security", "0123456789ab@careful", "one", "P3");
		const other = finding("lens.security", "0123456789ab@careful", "two");
		const reading = records().lens(lensRun, { status: "unanswered", reason: "no reply" }, [
			cited(severe),
			cited(other),
		]);
		const probing = records().lens(
			{ ...lensRun, request: "9".repeat(64), probe: true },
			{ status: "unanswered", reason: "no reply" },
			[cited(minor)],
		);
		const claim = (id: string, check: string) => ({
			id,
			source: { check, version: "0123456789ab@careful" },
			verification: judged,
			cited: [{ path: "src/run.ts", base: { mode: "100644", oid: "e".repeat(40) }, head: null }],
		});
		const record = records().verification(request, {
			claims: [claim(severe.properties.id, "lens.security"), claim("f".repeat(16), "static.biome")],
			dismissals: [],
			outcomes: [],
			shown: [probing, reading],
			probed: new Set([probeClaimKey(claim(severe.properties.id, "lens.security"))]),
		});
		const payload = SharedRecord.parse(record.toJSON(), reviewPayloads).toJSON().payload as {
			v: number;
			claims: { id: string; from: unknown; probed: unknown }[];
		};
		const pairs = [
			{ record: reading.id, finding: canonicalHash(severe) },
			{ record: probing.id, finding: canonicalHash(minor) },
		].sort((a, b) => (a.record < b.record ? -1 : 1));
		expect(minor.properties.id).toBe(severe.properties.id);
		expect(canonicalHash(minor)).not.toBe(canonicalHash(severe));
		expect(payload.v).toBe(6);
		expect(payload.claims.map(({ id, from, probed }) => ({ id, from, probed }))).toEqual([
			{ id: severe.properties.id, from: pairs, probed: [probing.id] },
			{ id: "f".repeat(16), from: [], probed: [] },
		]);
	});

	it("lists a claim's probing runs in order of their IDs, whatever order the verifier was shown them", () => {
		const severe = finding("lens.security", "0123456789ab@careful", "one");
		const runs = ["8", "9"].map((digit) =>
			records().lens(
				{ ...lensRun, request: digit.repeat(64), probe: true },
				{ status: "unanswered", reason: "no reply" },
				[cited(severe)],
			),
		);
		const shown = [...runs].sort((a, b) => (a.id < b.id ? 1 : -1));
		const record = records().verification(request, {
			claims: [
				{
					id: severe.properties.id,
					source: { check: "lens.security", version: "0123456789ab@careful" },
					verification: {
						verdict: "refuted",
						reason: "Traced it.",
						executor: "llm",
						model: "openai/sol",
						version: "0123456789abcdef",
						choice: "none",
					},
					cited: [{ path: "src/run.ts", base: { mode: "100644", oid: "e".repeat(40) }, head: null }],
				},
			],
			dismissals: [],
			outcomes: [],
			shown,
			probed: new Set([
				probeClaimKey({
					id: severe.properties.id,
					source: { check: "lens.security", version: "0123456789ab@careful" },
				}),
			]),
		});
		const payload = SharedRecord.parse(record.toJSON(), reviewPayloads).toJSON().payload as {
			claims: { probed: unknown }[];
		};
		expect(payload.claims[0]?.probed).toEqual(shown.map(({ id }) => id).reverse());
	});

	it("names only the texts of the claim's own source, never another level's or lens's sighting of the finding", () => {
		const deep = finding("lens.security", "0123456789ab@careful", "one");
		const quick = finding("lens.security", "0123456789ab@quick", "one");
		const design = finding("lens.design", "0123456789ab@careful", "one");
		const beside = records().lens(
			{ ...lensRun, name: "design", request: "7".repeat(64) },
			{ status: "unanswered", reason: "no reply" },
			[cited(design)],
		);
		const careful = records().lens(lensRun, { status: "unanswered", reason: "no reply" }, [cited(deep)]);
		const escalated = records().lens(
			{ ...lensRun, level: "quick", request: "8".repeat(64) },
			{ status: "unanswered", reason: "no reply" },
			[cited(quick)],
		);
		const record = records().verification(request, {
			claims: [
				{
					id: deep.properties.id,
					source: { check: "lens.security", version: "0123456789ab@careful" },
					verification: {
						verdict: "refuted",
						reason: "Traced it.",
						executor: "llm",
						model: "openai/sol",
						version: "0123456789abcdef",
						choice: "none",
					},
					cited: [{ path: "src/run.ts", base: { mode: "100644", oid: "e".repeat(40) }, head: null }],
				},
			],
			dismissals: [],
			outcomes: [],
			shown: [escalated, beside, careful],
			probed: new Set(),
		});
		const payload = SharedRecord.parse(record.toJSON(), reviewPayloads).toJSON().payload as {
			claims: { from: unknown }[];
		};
		expect([quick.properties.id, design.properties.id]).toEqual([deep.properties.id, deep.properties.id]);
		expect(payload.claims.map(({ from }) => from)).toEqual([[{ record: careful.id, finding: canonicalHash(deep) }]]);
	});

	it("writes a claim for each member of a candidate under its own source, each naming its own text alone", () => {
		const careful = finding("lens.security", "0123456789ab@careful", "one");
		const quick = finding("lens.security", "0123456789ab@quick", "one");
		const deep = records().lens(lensRun, { status: "unanswered", reason: "no reply" }, [cited(careful)]);
		const kept = records().lens(
			{ ...lensRun, level: "quick", request: "8".repeat(64) },
			{ status: "unanswered", reason: "no reply" },
			[cited(quick)],
		);
		const claim = (version: string) => ({
			id: careful.properties.id,
			source: { check: "lens.security", version },
			verification: {
				verdict: "refuted",
				reason: "Traced it.",
				executor: "llm",
				model: "openai/sol",
				version: "0123456789abcdef",
				choice: "none",
			} as const,
			cited: [{ path: "src/run.ts", base: { mode: "100644", oid: "e".repeat(40) }, head: null }],
		});
		// One candidate: its verifier was shown both members' texts.
		const record = records().verification(request, {
			claims: [claim("0123456789ab@careful"), claim("0123456789ab@quick")],
			dismissals: [],
			outcomes: [],
			shown: [deep, kept],
		});
		const payload = SharedRecord.parse(record.toJSON(), reviewPayloads).toJSON().payload as {
			claims: { source: { version: string }; from: unknown }[];
		};
		expect(payload.claims.map(({ source, from }) => ({ version: source.version, from }))).toEqual(
			[
				{ version: "0123456789ab@careful", from: [{ record: deep.id, finding: canonicalHash(careful) }] },
				{ version: "0123456789ab@quick", from: [{ record: kept.id, finding: canonicalHash(quick) }] },
			].sort((a, b) => (a.version < b.version ? -1 : 1)),
		);
	});

	it("lists no probing run for a claim whose verifier was shown none of its probes", () => {
		const severe = finding("lens.security", "0123456789ab@careful", "one");
		const probing = records().lens({ ...lensRun, probe: true }, { status: "unanswered", reason: "no reply" }, [
			cited(severe),
		]);
		const source = { check: "lens.security", version: "0123456789ab@careful" };
		const write = (probed: ReadonlySet<string>) =>
			SharedRecord.parse(
				records()
					.verification(request, {
						claims: [
							{
								id: severe.properties.id,
								source,
								verification: {
									verdict: "refuted",
									reason: "Traced it.",
									executor: "llm",
									model: "openai/sol",
									version: "0123456789abcdef",
									choice: "none",
								},
								cited: [{ path: "src/run.ts", base: { mode: "100644", oid: "e".repeat(40) }, head: null }],
							},
						],
						dismissals: [],
						outcomes: [],
						shown: [probing],
						probed,
					})
					.toJSON(),
				reviewPayloads,
			).toJSON().payload as { claims: { from: unknown[]; probed: unknown }[] };
		const unprobed = write(new Set());
		expect(unprobed.claims.map(({ from, probed }) => ({ from: from.length, probed }))).toEqual([
			{ from: 1, probed: [] },
		]);
		// Another claim's probe was shown, not this one's.
		expect(write(new Set([probeClaimKey({ id: "f".repeat(16), source })])).claims[0]?.probed).toEqual([]);
		expect(write(new Set([probeClaimKey({ id: severe.properties.id, source })])).claims[0]?.probed).toEqual([
			probing.id,
		]);
	});

	it("refuses to write a lens finding's claim that names no text its verifier was shown", () => {
		const sighted = finding("lens.security", "0123456789ab@careful", "one");
		const unshown = finding("lens.security", "0123456789ab@careful", "two");
		const shown = [records().lens(lensRun, { status: "unanswered", reason: "no reply" }, [cited(sighted)])];
		const claim = (id: string) => ({
			id,
			source: { check: "lens.security", version: "0123456789ab@careful" },
			verification: {
				verdict: "refuted",
				reason: "Traced it.",
				executor: "llm",
				model: "openai/sol",
				version: "0123456789abcdef",
				choice: "none",
			} as const,
			cited: [{ path: "src/run.ts", base: { mode: "100644", oid: "e".repeat(40) }, head: null }],
		});
		const write = (id: string) =>
			records().verification(request, { claims: [claim(id)], dismissals: [], outcomes: [], shown });
		expect(() => write(sighted.properties.id)).not.toThrow();
		expect(() => write(unshown.properties.id)).toThrow(
			`the claim on lens finding ${unshown.properties.id} names no text its verifier was shown`,
		);
	});

	it("refuses to name a record other than a lens run's as shown to the verifier", () => {
		const walkthrough = records().walkthrough("9".repeat(64), "openai/sol", { summary: "S", files: [] });
		expect(() =>
			records().verification(request, { claims: [], dismissals: [], outcomes: [], shown: [walkthrough] }),
		).toThrow("a verifier is shown lens records, not a walkthrough record");
	});

	it("writes an account's basis, the policy commit and the store state its answer read", () => {
		const facts = { checks: [], records: [], filled: [], allowSkip: [], producers: [], resolutionPolicy: null };
		const policy = "5".repeat(40);
		const basis = (store: { git: string } | { dir: string[] }) => {
			const account = records().account({ ...facts, basis: { policy, store } });
			expect(SharedRecord.parse(account.toJSON(), reviewPayloads).id).toBe(account.id);
			return (account.toJSON().payload as { basis: unknown }).basis;
		};
		expect(basis({ git: "6".repeat(40) })).toEqual({ policy, store: { git: "6".repeat(40) } });
		expect(basis({ dir: ["8".repeat(64), "7".repeat(64), "8".repeat(64)] })).toEqual({
			policy,
			store: { dir: ["7".repeat(64), "8".repeat(64)] },
		});
		expect(
			(
				records()
					.account({ ...facts, basis: null })
					.toJSON().payload as { basis: unknown }
			).basis,
		).toBeNull();
	});

	it("keys an account by its basis too, and one with none as version 3 keyed it", () => {
		const facts = { checks: [], records: [], filled: [], allowSkip: [], producers: [], resolutionPolicy: null };
		const policy = "5".repeat(40);
		const key = (basis: Parameters<ReturnType<typeof records>["account"]>[0]["basis"]) =>
			records().account({ ...facts, basis }).key;
		const keys = [
			key(null),
			key({ policy, store: { git: "6".repeat(40) } }),
			key({ policy, store: { git: "7".repeat(40) } }),
			key({ policy: "4".repeat(40), store: { git: "6".repeat(40) } }),
			key({ policy, store: { dir: [] } }),
		];
		expect(new Set(keys).size).toBe(keys.length);
		const revision = `${base}..${head}`;
		expect(key(null)).toBe(KeyedRequest.of("account", { revision, records: [], resolutionPolicy: null }).key);
	});

	it("writes an account's lineage as version 1 did, and refuses one that names the level its model answered at", () => {
		const lineage = { model: "openai/terra", by: "melian.local.yaml", outside: true } as const;
		const filled = (answeredAt?: "high") => [
			{
				name: "lens.design",
				status: "failed",
				reason: "refused",
				lineage: { ...lineage, ...(answeredAt === undefined ? {} : { answeredAt }) },
			} as const,
		];
		const account = (answeredAt?: "high") =>
			records().account({
				basis: null,
				checks: ["lens.design"],
				records: [],
				filled: filled(answeredAt),
				allowSkip: [],
				producers: [],
				resolutionPolicy: null,
			});
		const written = account();
		expect(SharedRecord.parse(written.toJSON(), reviewPayloads).id).toBe(written.id);
		expect(written.toJSON().payload).toMatchObject({
			filled: [{ lineage: { ...lineage, thinking: null, wanted: null, moved: null } }],
		});
		expect((written.toJSON().payload as { filled: { lineage: object }[] }).filled[0]?.lineage).not.toHaveProperty(
			"answeredAt",
		);
		expect(() => account("high")).toThrow(
			"lens.design's lineage names the level its model answered at, which an account cannot hold",
		);
	});

	it("reads the version-1 lens and verification records main wrote, whose lineage names no answeredAt", () => {
		const recorded = JSON.parse(
			readFileSync(new URL("./fixtures/lineage-v1-main/recorded.json", import.meta.url), "utf8"),
		) as { records: RecordEnvelope[] };
		const lineage = {
			model: "faux/backup",
			wanted: "faux/heavy",
			by: "melian.local.yaml",
			moved: null,
			outside: true,
		};
		const read = recorded.records
			.filter(({ kind }) => kind === "lens" || kind === "verification")
			.map((each) => SharedRecord.parse(each, reviewPayloads))
			.flatMap(({ kind, payload }) => {
				const { v, check } = payload as { v: number; check: { lineage: unknown } | null };
				return check === null ? [] : [{ kind, v, lineage: check.lineage }];
			});
		const lowered = { ...lineage, thinking: { level: "low", wanted: "high", by: "melian.yaml" } };
		expect(read).toEqual([
			{ kind: "lens", v: 1, lineage: lowered },
			{ kind: "lens", v: 1, lineage: lowered },
			{ kind: "verification", v: 1, lineage: { ...lineage, thinking: null } },
		]);
	});

	it("gives the same bytes and ID when a record is built twice", () => {
		const sighting = finding("lens.security", "0123456789ab@careful", "one");
		const build = () => records().lens(lensRun, { status: "unanswered", reason: "no reply" }, [cited(sighting)]);
		expect(build().bytes).toBe(build().bytes);
		expect(build().id).toBe(build().id);
	});

	it("refuses a lens record holding another producer's finding", () => {
		const other = finding("lens.design", "0123456789ab@careful", "one");
		expect(() => records().lens(lensRun, { status: "unanswered", reason: "no reply" }, [cited(other)])).toThrow(
			RecordError,
		);
	});

	it("keys a check record by the run, the revision and the check's name", () => {
		const result = { name: "static.biome", status: "ran" as const, version: "2.0.0", findings: 0, notes: [] };
		const one = records().check(request, result, []);
		const other = ReviewRecords.of(changeset, { base, head: "e".repeat(40) }).check(request, result, []);
		const renamed = records().check(request, { ...result, name: "static.tsc" }, []);
		expect(new Set([one.key, other.key, renamed.key]).size).toBe(3);
		expect(one.toJSON().payload).toEqual({
			v: 1,
			result: { name: "static.biome", status: "ran", version: "2.0.0", findings: 0, notes: [], snapshots: null },
			sightings: [],
		});
	});

	it("writes a dismissal with no revision, its rounds sorted once each", () => {
		const sighting = finding("lens.security", "0123456789ab@careful", "one");
		const rounds = ["2".repeat(64), "1".repeat(64), "2".repeat(64)];
		const record = records().made(
			{
				finding: sighting.properties.id,
				by: "maintainer",
				reason: "Accepted",
				at: "2026-11-15T00:00:00.000Z",
				severity: "P1",
				sighting: { revision: `${base}..${head}`, finding: sighting },
				rounds,
				trigger: { hash: "a".repeat(64), proof: [] },
			},
			[],
		);
		const json = record.toJSON();
		expect(json.revision).toBeUndefined();
		expect(json.key).toBe(sighting.properties.id);
		expect((json.payload as { rounds: string[] }).rounds).toEqual(["1".repeat(64), "2".repeat(64)]);
	});

	it("names as its frontier every round of its changeset the listing holds, in ID order, and no other record", () => {
		const sighting = finding("lens.security", "0123456789ab@careful", "one");
		const facts: DismissalFacts = {
			finding: sighting.properties.id,
			by: "maintainer",
			reason: "Accepted",
			at: "2026-11-15T00:00:00.000Z",
			severity: "P1",
			sighting: { revision: `${base}..${head}`, finding: sighting },
			rounds: [],
			trigger: { hash: "a".repeat(64), proof: [] },
		};
		const roundAt = (to: string, of = changeset) =>
			ReviewRecords.of(of, { base, head: to.repeat(40) }).round([], undefined, [], []);
		const later = roundAt("e");
		const earlier = roundAt("d");
		const elsewhere = roundAt("e", "f".repeat(64));
		const lens = records().lens(lensRun, { status: "unanswered", reason: "no reply" }, []);
		const listing = [later, elsewhere, lens, earlier].map((each) => each.toJSON());
		const frontierOf = (record: { toJSON(): RecordEnvelope }) =>
			(record.toJSON().payload as { frontier?: string[] }).frontier;
		expect(frontierOf(records().made(facts, listing))).toEqual([earlier.id, later.id].sort());
		expect(frontierOf(records().made(facts, []))).toEqual([]);
	});

	it("finds the record a store holds of a dismissal made again, whatever rounds its writer held", () => {
		const sighting = finding("lens.security", "0123456789ab@careful", "one");
		const facts: DismissalFacts = {
			finding: sighting.properties.id,
			by: "maintainer",
			reason: "Accepted",
			at: "2026-11-15T00:00:00.000Z",
			severity: "P1",
			sighting: { revision: `${base}..${head}`, finding: sighting },
			rounds: [],
			trigger: { hash: "a".repeat(64), proof: [] },
		};
		const held = records().made(facts, []);
		const round = ReviewRecords.of(changeset, { base, head: "e".repeat(40) }).round([], undefined, [], []);
		const listing = [held.toJSON(), round.toJSON()];
		expect(records().made(facts, listing).toJSON()).toEqual(held.toJSON());
		expect(records().dismissal(facts, listing).toJSON()).toEqual(held.toJSON());
	});

	it("gives no dismissal identity for a finding whose state froze no dismissed sighting", () => {
		const state = {
			items: { undismissed: { lifecycle: { status: "new" } } },
			revisions: [],
		} as unknown as FindingsState;
		expect(records().dismissalIdentity(state, "undismissed", [])).toBeUndefined();
	});

	it("makes and shares no dismissal record for a finding whose state froze no dismissed sighting", () => {
		const state = {
			items: { undismissed: { lifecycle: { status: "new" } } },
			revisions: [],
		} as unknown as FindingsState;
		expect(records().madeOf(state, "undismissed", [])).toBeUndefined();
		expect(records().dismissalOf(state, "undismissed", [])).toBeUndefined();
	});

	it("names the head of the dismissal's own sighting, not the head of the records that write it", () => {
		const sighting = finding("lens.security", "0123456789ab@careful", "one");
		const earlier = "e".repeat(40);
		const record = records().made(
			{
				finding: sighting.properties.id,
				by: "maintainer",
				reason: "Accepted",
				at: "2026-11-15T00:00:00.000Z",
				severity: "P1",
				sighting: { revision: `${base}..${earlier}`, finding: sighting },
				rounds: [],
				trigger: { hash: "a".repeat(64), proof: [] },
			},
			[],
		);
		expect((record.toJSON().payload as { head: string }).head).toBe(earlier);
	});

	describe("what a dismissal supersedes", () => {
		const sighting = finding("lens.security", "0123456789ab@careful", "one");
		const facts = (reason: string): DismissalFacts => ({
			finding: sighting.properties.id,
			by: "maintainer",
			reason,
			at: "2026-11-15T00:00:00.000Z",
			severity: "P1",
			sighting: { revision: `${base}..${head}`, finding: sighting },
			rounds: [],
			trigger: { hash: "a".repeat(64), proof: [] },
		});
		const other = finding("lens.security", "0123456789ab@careful", "two");
		// Built inside each test, so a mutant that throws while building it fails that test, never the file.
		const firstRecord = () => records().made(facts("Accepted once"), []);

		const resting = (reason: string, oid: string, at = "2026-11-15T00:00:01.000Z"): DismissalFacts => ({
			...facts(reason),
			at,
			kind: "false-positive",
			cited: [{ path: sighting.properties.path, base: null, head: { mode: "100644", oid: oid.repeat(40) } }],
			mitigating: [],
		});

		it("writes a version 2 record, with its kind and entries, for a dismissal with a kind", () => {
			const made = records().made(resting("Not reachable", "b"), []);
			expect(made.toJSON().payload).toMatchObject({
				v: 2,
				kind: "false-positive",
				mitigatedBy: null,
				cited: [{ path: sighting.properties.path, base: null, head: { mode: "100644", oid: "b".repeat(40) } }],
				mitigating: [],
			});
			expect((records().made(facts("Accepted"), []).toJSON().payload as { v: number }).v).toBe(1);
		});

		it("refuses a dismissal with a kind and no entries", () => {
			const { cited: _, ...bare } = resting("Not reachable", "b");
			expect(() => records().made(bare, [])).toThrow("has a kind and no entries of the files it rests on");
		});

		it("supersedes only a version 2 dismissal resting on the same entries", () => {
			const legacy = firstRecord();
			const same = records().made(resting("Not reachable", "b"), []);
			const elsewhere = records().made(resting("Not reachable there", "c"), []);
			const made = records().made(resting("Not reachable again", "b", "2026-11-15T00:00:02.000Z"), [
				legacy.toJSON(),
				same.toJSON(),
				elsewhere.toJSON(),
			]);
			expect(made.toJSON().supersedes).toEqual([same.id]);
			const merged = RecordSet.of([legacy, same, elsewhere, made], {
				counts: everyRecordCounts,
				payloads: reviewPayloads,
			});
			expect(merged.unsuperseded().map(({ id }) => id)).toEqual([legacy.id, elsewhere.id, made.id].sort());
		});

		it("supersedes no dismissal whose entries share its object IDs and differ in base or mode", () => {
			const at = (reason: string, entry: Pick<DismissalFacts, "cited">, time: string): DismissalFacts => ({
				...resting(reason, "b", time),
				...entry,
			});
			const blob = (oid: string, mode = "100644") => ({ mode, oid: oid.repeat(40) });
			const added = records().made(
				at(
					"Added",
					{ cited: [{ path: sighting.properties.path, base: null, head: blob("b") }] },
					"2026-11-15T00:00:01.000Z",
				),
				[],
			);
			const changed = records().made(
				at(
					"Changed",
					{ cited: [{ path: sighting.properties.path, base: blob("a"), head: blob("b") }] },
					"2026-11-15T00:00:02.000Z",
				),
				[added.toJSON()],
			);
			const executable = records().made(
				at(
					"Made executable",
					{ cited: [{ path: sighting.properties.path, base: null, head: blob("b", "100755") }] },
					"2026-11-15T00:00:03.000Z",
				),
				[added.toJSON(), changed.toJSON()],
			);
			expect([changed, executable].map((each) => each.toJSON().supersedes ?? [])).toEqual([[], []]);
			const merged = RecordSet.of([added, changed, executable], {
				counts: everyRecordCounts,
				payloads: reviewPayloads,
			});
			expect(merged.unsuperseded().map(({ id }) => id)).toEqual([added.id, changed.id, executable.id].sort());
		});

		it("supersedes a dismissal resting on the same entries, whatever its kind and mitigating files", () => {
			const falsePositive = records().made(resting("Not reachable", "b"), []);
			const mitigated: DismissalFacts = {
				...resting("The guard checks it", "b", "2026-11-15T00:00:02.000Z"),
				kind: "mitigated-elsewhere",
				mitigatedBy: ["lib/guard.ts"],
				mitigating: [{ path: "lib/guard.ts", base: null, head: { mode: "100644", oid: "e".repeat(40) } }],
			};
			const guarded = records().made(mitigated, [falsePositive.toJSON()]);
			expect(guarded.toJSON().supersedes).toEqual([falsePositive.id]);
			const wontFix = records().made(
				{ ...resting("Not worth it", "b", "2026-11-15T00:00:03.000Z"), kind: "wont-fix" },
				[falsePositive.toJSON(), guarded.toJSON()],
			);
			expect(wontFix.toJSON().supersedes).toEqual([guarded.id]);
			const merged = RecordSet.of([falsePositive, guarded, wontFix], {
				counts: everyRecordCounts,
				payloads: reviewPayloads,
			});
			expect(merged.unsuperseded().map(({ id }) => id)).toEqual([wontFix.id]);
		});

		it("supersedes only a version 1 dismissal, for a dismissal with no kind", () => {
			const legacy = firstRecord();
			const kinded = records().made(resting("Not reachable", "b"), []);
			const made = records().made({ ...facts("Accepted"), at: "2026-11-15T00:00:02.000Z" }, [
				legacy.toJSON(),
				kinded.toJSON(),
			]);
			expect(made.toJSON().supersedes).toEqual([legacy.id]);
		});

		it("writes no record keyed by one finding whose sighting is of another", () => {
			expect(() => records().made({ ...facts("Accepted once"), finding: other.properties.id }, [])).toThrow(
				`a dismissal of ${other.properties.id} holds a sighting of ${sighting.properties.id}`,
			);
		});

		it("leaves another host's later dismissal standing when a host that kept the earlier one exports it again", () => {
			const kept = firstRecord();
			const replacing = records().made({ ...facts("Accepted by two"), at: "2026-11-15T00:00:01.000Z" }, [
				kept.toJSON(),
			]);
			const exportedAgain = records().dismissal(facts("Accepted once"), [kept.toJSON(), replacing.toJSON()]);
			const merged = RecordSet.of([kept, replacing, exportedAgain], {
				counts: everyRecordCounts,
				payloads: reviewPayloads,
			});
			expect(merged.unsuperseded().map(({ id }) => id)).toEqual([replacing.id]);
		});

		it("exports the record a dismissal was made with, what it supersedes included", () => {
			const earlier = firstRecord();
			const made = records().made({ ...facts("Accepted again"), at: "2026-11-15T00:00:01.000Z" }, [
				earlier.toJSON(),
			]);
			const exported = records().dismissal({ ...facts("Accepted again"), at: "2026-11-15T00:00:01.000Z" }, [
				earlier.toJSON(),
				made.toJSON(),
			]);
			expect(exported.toJSON()).toEqual(made.toJSON());
			expect(exported.toJSON().supersedes).toEqual([earlier.id]);
		});

		it("shares no dismissal the store holds no record of, whatever other dismissals of its finding stand", () => {
			const earlier = firstRecord();
			expect(() => records().dismissal(facts("Accepted again"), [earlier.toJSON()])).toThrow(
				expect.objectContaining({ code: "madeWithoutStore", finding: sighting.properties.id }),
			);
		});

		it("names every standing dismissal of its finding the listing holds, and changes its key with them", () => {
			const earlier = firstRecord();
			const alone = records().made(facts("Accepted again"), []);
			const second = records().made({ ...facts("Accepted twice"), at: "2026-11-15T00:00:01.000Z" }, []);
			// Descending, with a repeat, so only a sorted list of distinct IDs passes.
			const listing = [earlier, second].sort((a, b) => (a.id < b.id ? 1 : -1));
			const record = records().made(
				facts("Accepted again"),
				[...listing, listing[0]!].map((each) => each.toJSON()),
			);
			expect(record.toJSON()).toEqual({ ...alone.toJSON(), supersedes: [earlier.id, second.id].sort() });
			expect(record.id).not.toBe(alone.id);
			expect(SharedRecord.parse(record.toJSON(), reviewPayloads).id).toBe(record.id);
		});

		it("supersedes a standing dismissal that a record of another slot names as superseded", () => {
			const earlier = firstRecord();
			const elsewhere = records().made(
				{
					...facts("Accepted"),
					finding: other.properties.id,
					sighting: { revision: `${base}..${head}`, finding: other },
				},
				[],
			);
			// Core ignores a supersedes edge across slots, so `earlier` still stands beside this record.
			const naming = SharedRecord.parse({ ...elsewhere.toJSON(), supersedes: [earlier.id] }, reviewPayloads);
			const made = records().made({ ...facts("Accepted twice"), at: "2026-11-15T00:00:01.000Z" }, [
				earlier.toJSON(),
				naming.toJSON(),
			]);
			expect(made.toJSON().supersedes).toEqual([earlier.id]);
		});

		it("supersedes no dismissal the listing already holds as superseded", () => {
			const earlier = firstRecord();
			const second = records().made({ ...facts("Accepted twice"), at: "2026-11-15T00:00:01.000Z" }, [
				earlier.toJSON(),
			]);
			const third = records().made({ ...facts("Accepted thrice"), at: "2026-11-15T00:00:02.000Z" }, [
				earlier.toJSON(),
				second.toJSON(),
			]);
			expect(third.toJSON().supersedes).toEqual([second.id]);
		});

		it("supersedes nothing, and keeps its key, for a listing with no other dismissal of its finding", () => {
			const alone = records().made(facts("Accepted again"), []);
			const otherFinding = records().made(
				{
					...facts("Accepted"),
					finding: other.properties.id,
					sighting: { revision: `${base}..${head}`, finding: other },
				},
				[],
			);
			const otherChangeset = ReviewRecords.of("e".repeat(64), { base, head }).made(facts("Accepted once"), []);
			const lens = records().lens(lensRun, { status: "unanswered", reason: "no reply" }, []);
			// A store's listing is read by envelope alone, so it can hold a lens record under a finding's key.
			const keyed = { ...lens.toJSON(), key: sighting.properties.id };
			const record = records().made(facts("Accepted again"), [
				otherFinding.toJSON(),
				otherChangeset.toJSON(),
				keyed,
			]);
			expect(record.toJSON()).toEqual(alone.toJSON());
			expect(record.id).toBe(alone.id);
		});

		it("leaves one standing dismissal for each of two writers who each dismissed again from the same listing", () => {
			const earlier = firstRecord();
			const first = records().made(facts("Accepted by one"), [earlier.toJSON()]);
			const second = records().made(facts("Accepted by two"), [earlier.toJSON()]);
			const merged = RecordSet.of([earlier, first, second], { counts: everyRecordCounts, payloads: reviewPayloads });
			expect(merged.unsuperseded().map(({ id }) => id)).toEqual([first.id, second.id].sort());
		});

		it("never supersedes itself, nor rewrites its own record a listing already holds", () => {
			const earlier = firstRecord();
			const alone = records().made(facts("Accepted again"), []);
			const made = records().made(facts("Accepted again"), [earlier.toJSON()]);
			expect(records().made(facts("Accepted again"), [alone.toJSON()]).id).toBe(alone.id);
			const again = records().made(facts("Accepted again"), [made.toJSON(), earlier.toJSON()]);
			expect(again.id).toBe(made.id);
			expect(again.toJSON().supersedes).toEqual([earlier.id]);
		});
	});

	it("carries a writer's dismisser and reason as written, and nothing else a writer wrote", () => {
		// What each field of a dismissal is, by the outside-text decision's list: a new field fails to compile until decided.
		const classes: Record<keyof DismissalFacts, "id" | "time" | "code" | "content" | "writer"> = {
			finding: "id",
			by: "writer",
			reason: "writer",
			at: "time",
			severity: "code",
			sighting: "content",
			rounds: "id",
			frontier: "id",
			trigger: "id",
			kind: "code",
			// A path `melian dismiss` refuses unless the head holds a file there, so the repository's content.
			mitigatedBy: "content",
			cited: "content",
			mitigating: "content",
		};
		const sighting = finding("lens.security", "0123456789ab@careful", "one");
		const record = records().made(
			{
				finding: sighting.properties.id,
				by: "writer-name-7c1d",
				reason: "writer-reason-7c1d",
				at: "2026-11-15T00:00:00.000Z",
				severity: "P1",
				sighting: { revision: `${base}..${head}`, finding: sighting },
				rounds: [],
				trigger: { hash: "a".repeat(64), proof: [{ file: "src/a.ts", hash: "f".repeat(64) }] },
				kind: "mitigated-elsewhere",
				mitigatedBy: ["src/guard.ts"],
				cited: [{ path: sighting.properties.path, base: null, head: { mode: "100644", oid: "b".repeat(40) } }],
				mitigating: [{ path: "src/guard.ts", base: null, head: { mode: "100644", oid: "c".repeat(40) } }],
			},
			[],
		);
		const { by, reason, ...rest } = record.toJSON().payload as Record<string, unknown>;
		expect([by, reason]).toEqual(["writer-name-7c1d", "writer-reason-7c1d"]);
		expect(JSON.stringify(rest)).not.toContain("7c1d");
		expect(Object.keys(rest).sort()).toEqual(
			[
				"v",
				"head",
				...Object.keys(classes).filter((key) => key !== "finding" && key !== "by" && key !== "reason"),
			].sort(),
		);
		expect(rest.v).toBe(2);
	});

	it("names each record a round read once, in order, relying on nothing more, and keys the round by what it read", () => {
		const lens = records().lens(lensRun, { status: "unanswered", reason: "no reply" }, []);
		const check = records().check(
			request,
			{ name: "static.biome", status: "skipped", reason: "No lines", cause: "noProductionLines" },
			[],
		);
		const later = "9".repeat(64);
		const earlier = "1".repeat(64);
		const round = records().round([lens, check, lens], undefined, [later, earlier, later], [later]);
		const read = [
			{ kind: "check", key: check.key, id: check.id },
			{ kind: "lens", key: lens.key, id: lens.id },
		].sort((a, b) => (a.id < b.id ? -1 : 1));
		expect(round.toJSON().payload).toEqual({
			v: 2,
			read,
			walkthrough: null,
			replaces: [earlier, later],
			before: [later],
			relied: [],
		});
		expect(records().round([check, lens], undefined, [], []).key).toBe(round.key);
		expect(records().round([check], undefined, [], []).key).not.toBe(round.key);
	});

	it("names each earlier record a round relied on once, in order, less any it read, under the same key", () => {
		const check = records().check(
			request,
			{ name: "static.biome", status: "skipped", reason: "No lines", cause: "noProductionLines" },
			[],
		);
		const [earlier, later] = ["1".repeat(64), "9".repeat(64)];
		const round = records().round([check], undefined, [], [], [later, check.id, earlier, later]);
		expect(round.manifest()!.relied).toEqual([earlier, later]);
		expect(round.key).toBe(records().round([check], undefined, [], []).key);
	});

	it("writes an account in one form, keyed by the revision and the records it counts", () => {
		const lens = records().lens(lensRun, { status: "unanswered", reason: "no reply" }, []);
		const check = records().check(
			request,
			{ name: "static.biome", status: "skipped", reason: "No lines", cause: "noProductionLines" },
			[],
		);
		const kept = ["fedcba9876543210", "0123456789abcdef", "fedcba9876543210"];
		const facts = {
			basis: null,
			checks: ["static.biome", "lens.security", "decisions.triage", "static.biome"],
			records: [lens, check, lens],
			filled: [
				{ name: "lens.design", status: "failed", reason: "refused", error: "no route", level: "careful" },
				{ name: "decisions.triage", status: "skipped", reason: "no decision provider is configured" },
				{ name: "lens.design", status: "failed", reason: "refused", error: "no route", level: "careful" },
			] as const,
			allowSkip: ["lens.design", "decisions.triage", "lens.design"],
			producers: [
				{ check: "static.biome", version: "2.0.0" },
				{ check: "lens.security", version: "0123456789ab@quick", ids: kept },
				{ check: "lens.security", version: "0123456789ab@careful" },
				{ check: "guardrails" },
				{ check: "static.biome", version: "2.0.0" },
			],
			resolutionPolicy: "2:0123456789abcdef",
		};
		const account = records().account(facts);
		expect(SharedRecord.parse(account.toJSON(), reviewPayloads).id).toBe(account.id);
		expect(account.revision).toBe(`${base}..${head}`);
		expect(account.toJSON().payload).toEqual({
			v: 4,
			basis: null,
			checks: ["static.biome", "lens.security", "decisions.triage"],
			records: [check.id, lens.id].sort(),
			filled: [
				{
					name: "decisions.triage",
					status: "skipped",
					cause: null,
					reason: withheld,
					error: null,
					version: null,
					level: null,
					budgetEnded: null,
					caveats: null,
					coverage: null,
					lineage: null,
				},
				{
					name: "lens.design",
					status: "failed",
					reason: withheld,
					error: withheld,
					version: null,
					level: "careful",
					budgetEnded: null,
					caveats: null,
					coverage: null,
					lineage: null,
				},
			],
			allowSkip: ["decisions.triage", "lens.design"],
			producers: [
				{ check: "guardrails", version: null, ids: null },
				{ check: "lens.security", version: "0123456789ab@careful", ids: null },
				{ check: "lens.security", version: "0123456789ab@quick", ids: ["0123456789abcdef", "fedcba9876543210"] },
				{ check: "static.biome", version: "2.0.0", ids: null },
			],
			resolutionPolicy: "2:0123456789abcdef",
		});
		const reordered = { ...facts, records: [check, lens], producers: [...facts.producers].reverse() };
		expect(records().account(reordered).bytes).toBe(account.bytes);
		expect(records().account({ ...facts, records: [check] }).key).not.toBe(account.key);
		expect(records().account({ ...facts, allowSkip: [] }).key).toBe(account.key);
		// Two reviews of one range under two policies count the same records, and must stay two accounts.
		const other = records().account({ ...facts, resolutionPolicy: "2:fedcba9876543210" });
		const none = records().account({ ...facts, resolutionPolicy: null });
		expect(new Set([account.key, other.key, none.key]).size).toBe(3);
		expect(none.toJSON().payload).toMatchObject({ resolutionPolicy: null });
		const round = records().round([account, lens, check], undefined, [], []);
		expect(round.manifest()?.read).toContainEqual({ kind: "account", key: account.key, id: account.id });
	});

	it.each(["noProductionLines", "headNotAllowed", "timeout", "unmutated", "covered", "triage"] as const)(
		"keeps a filled skip's %s cause as it stood",
		(cause) => {
			const account = records().account({
				basis: null,
				checks: ["lens.security"],
				records: [],
				filled: [{ name: "lens.security", status: "skipped", reason: "skipped", cause }],
				allowSkip: [],
				producers: [],
				resolutionPolicy: null,
			});

			expect(
				(account.toJSON().payload as { filled: { cause: string | null }[] }).filled.map((each) => each.cause),
			).toEqual([cause]);
		},
	);

	it("keeps a filled skip's cause, and writes none for an unjudged one, which no skip states", () => {
		const account = records().account({
			basis: null,
			checks: ["decisions.triage", "lens.tests"],
			records: [],
			filled: [
				{ name: "decisions.triage", status: "skipped", reason: "triaged", cause: "triage" },
				{ name: "lens.tests", status: "skipped", reason: "no verdict", cause: "unjudged" },
			],
			allowSkip: [],
			producers: [],
			resolutionPolicy: null,
		});

		expect(
			(account.toJSON().payload as { filled: { name: string; cause: string | null }[] }).filled.map(
				({ name, cause }) => [name, cause],
			),
		).toEqual([
			["decisions.triage", "triage"],
			["lens.tests", null],
		]);
	});

	it("keys telemetry by its round's ID and writes cost in millionths", () => {
		const round = records().round([], undefined, [], []);
		const record = records().telemetry(round, {
			durationMs: 10,
			stages: [
				{ name: "lens.security", models: ["openai/sol"], cost: 1.5, outcome: "done" },
				{ name: "lens.tests", models: [], outcome: "faulted" },
			],
		});
		expect(record.key).toBe(round.id);
		expect(record.toJSON().payload).toEqual({
			v: 1,
			durationMs: 10,
			stages: [
				{
					name: "lens.security",
					level: null,
					models: ["openai/sol"],
					durationMs: null,
					tokens: null,
					cacheRead: null,
					costMicros: 1_500_000,
					// A stored run's outcome is text, so one outside the set a record takes is withheld.
					outcome: withheld,
					tools: null,
					limits: null,
					ended: null,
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
					usageIncomplete: false,
				},
			],
		});
	});

	it("writes a triage distribution in millionths", () => {
		const record = records().triage(request, {
			decision: {
				questionSet: { name: "triage", version: "1" },
				decider: "model",
				calibrated: false,
				answers: [{ question: "risk", distribution: { low: 0.25, high: 0.75 }, chosen: "high" }],
			},
		});
		expect(record.toJSON().payload).toEqual({
			v: 1,
			decision: {
				questionSet: { name: "triage", version: "1" },
				decider: "model",
				calibrated: false,
				model: null,
				answers: [{ question: "risk", distribution: { low: 250_000, high: 750_000 }, chosen: "high" }],
			},
			failure: null,
			inputCut: false,
		});
	});
});

describe("checkIdentity", () => {
	const failed = {
		name: "lens.correctness",
		status: "failed",
		version: "a".repeat(12),
		level: "careful",
		reason: "refused",
	};

	it("tells apart two failed lens variants that differ only by version", () => {
		const other = { ...failed, version: "b".repeat(12) };
		expect(checkIdentity(other)).not.toBe(checkIdentity(failed));
	});

	it("tells apart two failed lens variants that differ only by level", () => {
		const other = { ...failed, level: "quick" };
		expect(checkIdentity(other)).not.toBe(checkIdentity(failed));
	});

	it("gives two equal lens checks one identity whatever their key order, nested lineage included", () => {
		const ran = {
			name: "lens.correctness",
			status: "ran",
			version: "a".repeat(12),
			level: "careful",
			lineage: { model: "fake/heavy", by: "melian.yaml", outside: false },
		};
		const reordered = {
			lineage: { outside: false, by: "melian.yaml", model: "fake/heavy" },
			level: "careful",
			version: "a".repeat(12),
			status: "ran",
			name: "lens.correctness",
		};
		expect(checkIdentity(reordered)).toBe(checkIdentity(ran));
	});

	// A stored check states `null` where the check it was written from left the field out or held `undefined`, so all
	// three must match.
	it("gives an absent field, an undefined one and a null one the same identity, at the top and inside lineage", () => {
		const written = { ...failed, lineage: { model: "fake/heavy", by: "melian.yaml", outside: false } };
		const stored = {
			...failed,
			error: null,
			lineage: { model: "fake/heavy", by: "melian.yaml", outside: false, wanted: null, answeredAt: null },
		};
		expect(checkIdentity(stored)).toBe(checkIdentity(written));
		const unset = { ...failed, error: undefined, lineage: { ...written.lineage, wanted: undefined } };
		expect(checkIdentity(unset)).toBe(checkIdentity(written));
	});

	it("names any other check by its name alone", () => {
		const guardrails = { name: "guardrails", status: "failed" };
		expect(checkIdentity(guardrails)).toBe("guardrails");
	});
});
