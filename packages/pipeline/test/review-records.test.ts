import { readFileSync } from "node:fs";
import {
	canonicalHash,
	canonicalJson,
	Finding,
	KeyedRequest,
	keptProbesBytes,
	type LensPayload,
	type RecordEnvelope,
	RecordError,
	reviewPayloads,
	SharedRecord,
	type StoredFinding,
} from "@melian-agent/core";
import { describe, expect, it } from "vitest";
import type { NamingDismissal } from "../src/answered-reports.ts";
import type { FindingsState } from "../src/findings.ts";
import { probeClaimKey } from "../src/probing.ts";
import { checkIdentity, ReviewRecords, withheld } from "../src/review-records.ts";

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

	it("keeps every probe that proved a finding, or none when core would refuse them", () => {
		const attack = { target: "load()", reason: "it reads any path", passing: "held", failing: "LEAK" };
		const kept = { attack, script: "process.exit(1);\n", files: [{ path: "note.txt", text: "a\n" }], exit: 1 };
		const written = (...scripts: string[]) => {
			const sighting = {
				...cited(finding("lens.security", "0123456789ab@careful", "one")),
				probes: scripts.map((script) => ({ ...kept, script })),
			};
			const { payload } = records().lens({ ...lensRun, probe: true }, { status: "unanswered", reason: "no reply" }, [
				sighting,
			]);
			return (payload as LensPayload).sightings[0]!;
		};
		expect(written("one", "two").probes).toEqual([
			{ ...kept, script: "one" },
			{ ...kept, script: "two" },
		]);
		const room = keptProbesBytes - Buffer.byteLength(canonicalJson([{ ...kept, script: "" }]));
		expect(written("x".repeat(room))).toHaveProperty("probes");
		expect(written("x".repeat(room + 1))).not.toHaveProperty("probes");
		expect(written("one", `ghp_${"a".repeat(36)}`)).not.toHaveProperty("probes");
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

	it("says what the probes that proved each earlier report of a claim do now, and nothing for none", () => {
		const severe = finding("lens.security", "0123456789ab@careful", "one");
		const [proved, read] = ["8", "9"].map((digit) =>
			records().lens(
				{ ...lensRun, request: digit.repeat(64), probe: digit === "8" },
				{ status: "unanswered", reason: "no reply" },
				[cited(severe)],
			),
		) as [SharedRecord, SharedRecord];
		const pair = ({ id }: SharedRecord) => ({ record: id, finding: canonicalHash(severe) });
		const claimed = (proofs?: readonly (ReturnType<typeof pair> & { probes: "passed" | "none" })[]) => {
			const source = { check: "lens.security", version: "0123456789ab@careful" };
			const verification = {
				verdict: "refuted" as const,
				reason: "Traced it.",
				executor: "llm" as const,
				model: "openai/sol",
				version: "0123456789abcdef",
			};
			const { payload } = records().verification(request, {
				claims: [{ id: severe.properties.id, source, verification, cited: cited(severe).cited, earlier: true }],
				dismissals: [],
				outcomes: [],
				shown: [],
				carried: {
					records: [proved, read],
					sightings: [pair(proved), pair(read)],
					...(proofs === undefined ? {} : { proofs }),
				},
			});
			return (payload as unknown as { claims: { from: unknown[] }[] }).claims[0]!;
		};
		const [first, second] = [proved, read].sort((a, b) => (a.id < b.id ? -1 : 1)) as [SharedRecord, SharedRecord];
		const said = [
			{ ...pair(first), probes: "passed" as const },
			{ ...pair(second), probes: "none" as const },
		];
		expect(claimed([...said].reverse())).toMatchObject({ proofs: said, probed: [] });
		// One about another claim's report is not this claim's.
		expect(claimed([said[0]!, { ...pair(second), finding: "0".repeat(64), probes: "none" }])).toMatchObject({
			proofs: [said[0]],
		});
		expect(claimed([])).not.toHaveProperty("proofs");
		expect(claimed()).not.toHaveProperty("proofs");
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
			v: 5,
			policy: null,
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
		// The commit a round read its policy from keys it: the same records under two policies are two accounts.
		const under = (policy: string) => records().account({ ...facts, policy });
		expect(under(base).payload).toMatchObject({ policy: base });
		expect(new Set([account.key, under(base).key, under(head).key]).size).toBe(3);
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

describe("the record that shares a dismissal", () => {
	const id = "0123456789abcdef";
	const lifecycle = {
		status: "dismissed",
		dismissedBy: "Ana",
		dismissedReason: "Handled.",
		dismissedKind: "mitigated-elsewhere",
		dismissedMitigatedBy: ["b.ts", "a.ts", "b.ts"],
		dismissedSighting: { revision: "one", sighting: {} },
	};
	const state = (fields: object = {}) =>
		({ items: { [id]: { lifecycle: { ...lifecycle, ...fields } } } }) as unknown as FindingsState;
	const said = {
		v: 3,
		by: "Ana",
		reason: "Handled.",
		kind: "mitigated-elsewhere",
		mitigatedBy: ["a.ts", "b.ts"],
		revision: "one",
	};
	const held = (payload: object = {}, fields: object = {}): RecordEnvelope => ({
		v: 1,
		changeset,
		kind: "dismissal",
		key: id,
		payload: { ...said, ...payload },
		...fields,
	});
	const idOf = (each: RecordEnvelope) => SharedRecord.parseEnvelope(each).id;
	const naming = (each: RecordEnvelope, reports: readonly object[] = [{}]) =>
		({ record: SharedRecord.parseEnvelope(each), payload: each.payload, reports }) as unknown as NamingDismissal;
	const shared = (from: FindingsState, ...listing: RecordEnvelope[]) =>
		records().sharedDismissal(
			from,
			id,
			listing.map((each) => naming(each)),
		);

	it("is the first, in ID order, of those that say the same but for the time", () => {
		const copies = [1, 2, 3, 4].map((hour) => held({ at: `2026-12-25T0${hour}:00:00.000Z` }));
		const [first] = copies.map(idOf).sort();
		expect(shared(state(), ...copies)).toBe(first);
		expect(shared(state(), ...copies.toReversed())).toBe(first);
	});

	it("is none that differs in any one thing it says, is of another finding, or answers no report the store holds", () => {
		const others = [
			held({ by: "Ben" }),
			held({ reason: "Other." }),
			held({ kind: "wont-fix" }),
			held({ mitigatedBy: ["a.ts"] }),
			held({ mitigatedBy: null }),
			held({ revision: "two" }),
			held({}, { key: "fedcba9876543210" }),
		];
		expect(others.map((each) => shared(state(), each))).toEqual(others.map(() => undefined));
		expect(shared(state(), ...others, held())).toBe(idOf(held()));
		expect(records().sharedDismissal(state(), id, [naming(held(), [])])).toBeUndefined();
	});

	it("is one that names no mitigating file for a dismissal that names none", () => {
		const plain = held({ kind: "wont-fix", mitigatedBy: null });
		const own = state({ dismissedKind: "wont-fix", dismissedMitigatedBy: undefined });
		expect(shared(own, plain)).toBe(idOf(plain));
	});

	it("is none for a dismissal an older Melian stored with no sighting of what it dismissed", () => {
		expect(shared(state({ dismissedSighting: undefined }), held())).toBeUndefined();
	});

	it("is none once the finding is no longer dismissed here", () => {
		expect(shared(state({ status: "open" }), held())).toBeUndefined();
	});
});
