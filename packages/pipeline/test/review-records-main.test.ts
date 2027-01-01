import { readFileSync, rmSync } from "node:fs";
import {
	Changeset,
	defaultConfig,
	Lens,
	type LensPayloadV3,
	lensFindings,
	type RecordEnvelope,
	type Revision,
	reviewPayloads,
	SharedRecord,
	type StoredFinding,
} from "@melian-agent/core";
import { RecordedRound } from "@melian-agent/pipeline";
import { describe, expect, it, vi } from "vitest";
import { reviewedTier } from "./fixtures/read-exported.ts";
import { baseAndHead, isolatedGitEnv, lines } from "./fixtures/repo.ts";
import { twoLensTiers } from "./fixtures/review-scenario.ts";

// Records main's build wrote at e6ed960bd, one of each shape, captured from its own tests that build records. Captures
// from tests that handed `ReviewRecords` a lens version of their own, `1`, `abc`, `a` or `b`, were left out, since no
// lens Melian loads has one. So were a telemetry stage's outcome `done` and a claim's verification version `1`, which
// tests handed it: main's telemetry projection writes only the outcomes core lists, as its types now prove, and a
// claim's verification carries the verifier's version, as the one claim kept here does. So were two verifications whose
// candidates were model names that tests handed it: the verifier keys each candidate by its finding's ID, as
// `review.ts` does. The payload version stays 1 only if the schema still reads every one of these.
const { writtenBy, records } = JSON.parse(
	readFileSync(new URL("./fixtures/records-main/records.json", import.meta.url), "utf8"),
) as { writtenBy: string; records: RecordEnvelope[] };

describe("a record main's build wrote", () => {
	it("covers every kind a review writes but telemetry, from the build before the classes were checked on read", () => {
		expect(writtenBy).toBe("e6ed960bd");
		expect([...new Set(records.map(({ kind }) => kind))].sort()).toEqual(
			["account", "check", "lens", "round", "triage", "verification", "walkthrough"].sort(),
		);
	});

	it("reads each verification main's build wrote by its candidates, finding IDs, here and at 4d08b08c", () => {
		const candidates = (record: RecordEnvelope) =>
			(record.payload as { outcomes: { candidate: string }[] }).outcomes.map(({ candidate }) => candidate);
		const verifications = records.filter(({ kind }) => kind === "verification");
		expect(verifications.map(candidates)).toEqual([["8f3f919a7c886b44"], ["8f3f919a7c886b44"]]);
		for (const record of verifications) expect(() => SharedRecord.parse(record, reviewPayloads)).not.toThrow();
		// The amendment of 2026-11-18 refuses this record for its outcome's provider text; its candidate still reads.
		const [atAccount] = (
			JSON.parse(readFileSync(new URL("./fixtures/account-v1/recorded.json", import.meta.url), "utf8")) as {
				records: RecordEnvelope[];
			}
		).records.filter(({ kind }) => kind === "verification");
		expect(candidates(atAccount!)).toEqual(["8f3f919a7c886b44"]);
		expect(() => SharedRecord.parse(atAccount!, reviewPayloads)).toThrow(
			"a verification record's payload does not match its schema at /outcomes/0/outcome: must have required properties model",
		);
	});

	it.each(records.map((record, index) => [index, record.kind, record] as const))(
		"reads record %i, a %s record, under the payload version it was written with",
		(_index, _kind, record) => {
			// A round's manifest has no payload version; core checks its shape apart from the payload checks.
			if (record.kind !== "round") expect(record.payload).toMatchObject({ v: 1 });
			expect(() => SharedRecord.parse(record, reviewPayloads)).not.toThrow();
		},
	);
});

describe("an account main's build wrote before a filled skip named its cause", () => {
	const recorded = JSON.parse(
		readFileSync(new URL("./fixtures/account-v2/recorded.json", import.meta.url), "utf8"),
	) as { commit: string; records: RecordEnvelope[] };
	const account = recorded.records.find(({ kind }) => kind === "account")!;

	it("reads the account under version 2, whose filled skip names no cause", () => {
		expect(recorded.commit).toBe("f95fd6e5a");
		expect(account.payload).toMatchObject({ v: 2, filled: [{ name: "decisions.fast", status: "skipped" }] });
		const { filled } = SharedRecord.parse(account, reviewPayloads).payload as { filled: object[] };
		for (const entry of filled) expect(entry).not.toHaveProperty("cause");
	});

	it("stands the round those records make", () => {
		const round = SharedRecord.parseEnvelope(recorded.records.find(({ kind }) => kind === "round")!).id;
		expect(RecordedRound.of(recorded.records, round, () => true).refusal()).toBeUndefined();
	});
});

describe("an account main's build wrote before an account named its policy commit", () => {
	const recorded = JSON.parse(
		readFileSync(new URL("./fixtures/account-v4/recorded.json", import.meta.url), "utf8"),
	) as { commit: string; records: RecordEnvelope[] };

	it("reads the account under version 4, which names none, and stands its round", () => {
		expect(recorded.commit).toBe("2bf96ecc6");
		const account = SharedRecord.parse(recorded.records.find(({ kind }) => kind === "account")!, reviewPayloads);
		expect(account.payload).toMatchObject({ v: 4, basis: null });
		expect(account.payload).not.toHaveProperty("policy");
		const round = SharedRecord.parseEnvelope(recorded.records.find(({ kind }) => kind === "round")!).id;
		expect(RecordedRound.of(recorded.records, round, () => true).refusal()).toBeUndefined();
	});
});

describe("the accounts main's build wrote for a lens with a folder variant", () => {
	const recorded = JSON.parse(
		readFileSync(new URL("./fixtures/account-v2-variants/recorded.json", import.meta.url), "utf8"),
	) as { commit: string; refused: { records: RecordEnvelope[] }; triaged: { records: RecordEnvelope[] } };

	it.each([
		["the plan refused", "refused", { name: "lens.correctness", status: "failed", level: "careful" }],
		["triage skipped", "triaged", { name: "lens.correctness", status: "skipped" }],
	] as const)(
		"stands a round that fills the variant %s beside the record of the one that ran",
		(_, scenario, filled) => {
			expect(recorded.commit).toBe("f53409718");
			const { records } = recorded[scenario];
			const account = records.find(({ kind }) => kind === "account")!;
			expect(account.payload).toMatchObject({ v: 2, filled: [filled] });
			const ran = records.filter(
				({ kind, payload }) =>
					kind === "lens" && (payload as { check: { status: string } | null }).check?.status === "ran",
			);
			expect(ran).toHaveLength(1);
			const round = SharedRecord.parseEnvelope(records.find(({ kind }) => kind === "round")!).id;
			expect(RecordedRound.of(records, round, () => true).refusal()).toBeUndefined();
		},
	);
});

describe("a lens record main's build wrote before lens records named what a prober never reached", () => {
	const recorded = JSON.parse(
		readFileSync(new URL("./fixtures/lens-payload-v1/recorded.json", import.meta.url), "utf8"),
	) as { commit: string; records: RecordEnvelope[] };
	const lenses = recorded.records.filter(({ kind }) => kind === "lens");

	it("reads each lens record under version 1, whose check names no unreached attack", () => {
		expect(recorded.commit).toBe("90c90a143");
		expect(lenses.filter(({ payload }) => (payload as { check: unknown }).check !== null)).toHaveLength(2);
		for (const record of lenses) {
			expect(record.payload).toMatchObject({ v: 1 });
			const { check } = SharedRecord.parse(record, reviewPayloads).payload as { check: object | null };
			if (check !== null) expect(check).not.toHaveProperty("unreached");
		}
	});

	it("stands the round those records make", () => {
		const round = SharedRecord.parseEnvelope(recorded.records.find(({ kind }) => kind === "round")!).id;
		expect(RecordedRound.of(recorded.records, round, () => true).refusal()).toBeUndefined();
	});
});

describe("a lens record main's build wrote after it named unreached attacks, before a lineage named answeredAt", () => {
	const recorded = JSON.parse(
		readFileSync(new URL("./fixtures/lens-payload-v2-main/recorded.json", import.meta.url), "utf8"),
	) as { commit: string; records: RecordEnvelope[] };
	const lenses = recorded.records.filter(({ kind }) => kind === "lens");

	it("reads each lens record under version 2, whose check names unreached attacks and whose lineage names no answeredAt", () => {
		expect(recorded.commit).toBe("7b70a1dd7");
		const read = lenses.map((record) => SharedRecord.parse(record, reviewPayloads).payload as LegacyCheck);
		expect(read.map(({ v }) => v)).toEqual([2, 2, 2, 2]);
		const checks = read.flatMap(({ check }) => (check === null ? [] : [check]));
		expect(checks).toHaveLength(2);
		for (const check of checks) {
			expect(check).toHaveProperty("unreached", null);
			expect(check.lineage).toEqual({
				model: "faux/backup",
				thinking: { level: "low", wanted: "high", by: "melian.yaml" },
				wanted: "faux/heavy",
				by: "melian.local.yaml",
				moved: null,
				outside: true,
			});
		}
	});

	it("stands the round those records make", () => {
		const round = SharedRecord.parseEnvelope(recorded.records.find(({ kind }) => kind === "round")!).id;
		expect(RecordedRound.of(recorded.records, round, () => true).refusal()).toBeUndefined();
	});
});

describe("a verification record main's build wrote before a claim stated its choice of severity", () => {
	const recorded = JSON.parse(
		readFileSync(new URL("./fixtures/verification-payload-v2-main/recorded.json", import.meta.url), "utf8"),
	) as { commit: string; records: RecordEnvelope[] };
	const [verification] = recorded.records.filter(({ kind }) => kind === "verification");

	it("reads it under version 2, with its claim's lowering and no choice", () => {
		expect(recorded.commit).toBe("b8931fe7f");
		const { v, claims } = SharedRecord.parse(verification!, reviewPayloads).payload as {
			v: number;
			claims: { verification: Record<string, unknown> }[];
		};
		expect(v).toBe(2);
		expect(claims).toHaveLength(1);
		expect(claims[0]!.verification).toMatchObject({ lowered: { from: "P2", to: "P3" } });
		expect(claims[0]!.verification).not.toHaveProperty("choice");
	});

	it("stands the round those records make", () => {
		const round = SharedRecord.parseEnvelope(recorded.records.find(({ kind }) => kind === "round")!).id;
		expect(RecordedRound.of(recorded.records, round, () => true).refusal()).toBeUndefined();
	});
});

describe("records main's build wrote before lens and verification records stated the files they rest on", () => {
	const recorded = JSON.parse(
		readFileSync(new URL("./fixtures/records-v3-main/recorded.json", import.meta.url), "utf8"),
	) as { commit: string; records: RecordEnvelope[] };
	const [verification] = recorded.records.filter(({ kind }) => kind === "verification");

	it("reads the verification record under version 3, its claim stating no cited entries", () => {
		expect(recorded.commit).toBe("7b247773f");
		const { v, claims } = SharedRecord.parse(verification!, reviewPayloads).payload as {
			v: number;
			claims: { source: { check: string } }[];
		};
		expect(v).toBe(3);
		expect(claims.map(({ source }) => source.check)).toEqual(["lens.contracts"]);
		expect(claims[0]).not.toHaveProperty("cited");
	});

	it("reads each lens record under version 3, its sightings bare findings", () => {
		const lenses = recorded.records
			.filter(({ kind }) => kind === "lens")
			.map((record) => SharedRecord.parse(record, reviewPayloads).payload as LensPayloadV3);
		expect(lenses.map(({ v }) => v)).toEqual([3, 3, 3, 3]);
		const sighted = lenses.flatMap((payload) => lensFindings(payload) as StoredFinding[]);
		expect(sighted.map(({ properties }) => properties.source.check)).toEqual(["lens.contracts", "lens.contracts"]);
		expect(sighted).toEqual(lenses.flatMap(({ sightings }) => sightings));
	});

	it("stands the round those records make", () => {
		const round = SharedRecord.parseEnvelope(recorded.records.find(({ kind }) => kind === "round")!).id;
		expect(RecordedRound.of(recorded.records, round, () => true).refusal()).toBeUndefined();
	});
});

// Main's round writer at that commit is the one this branch started from, so its round is the shape rounds had before
// version 2.
describe("a round record main's build wrote before a round named the records it relied on", () => {
	const recorded = JSON.parse(
		readFileSync(new URL("./fixtures/records-v3-main/recorded.json", import.meta.url), "utf8"),
	) as { commit: string; records: RecordEnvelope[] };
	const round = SharedRecord.parse(recorded.records.find(({ kind }) => kind === "round")!, reviewPayloads);

	it("reads it as version 1, relying on nothing beyond what it read", () => {
		expect(recorded.commit).toBe("7b247773f");
		expect(round.payload).not.toHaveProperty("v");
		const manifest = round.manifest()!;
		expect(manifest).toEqual({ ...(round.payload as object), v: 2, relied: [] });
		expect(manifest.read.length).toBeGreaterThan(0);
	});
});

describe("records main's build wrote for a level that probes, before its planner reported under a key of its own", () => {
	const recorded = JSON.parse(
		readFileSync(new URL("./fixtures/probing-records-main/recorded.json", import.meta.url), "utf8"),
	) as { commit: string; records: RecordEnvelope[] };
	const lenses = recorded.records.filter(({ kind }) => kind === "lens");
	type Sighting = { properties: { source: { check: string; version: string } } };
	type Probing = { probe: boolean; sightings: Sighting[] };

	it("holds the planner's report from reading and the prober's report resting on its probe", () => {
		const reports = lenses.flatMap((record) =>
			(record.payload as { sightings: { ruleId: string; message: { text: string } }[] }).sightings.map(
				({ ruleId, message }) => [ruleId, message.text],
			),
		);
		expect(new Set(reports.map((report) => report.join(": ")))).toEqual(
			new Set([
				"path-traversal: load reads a path it never checks",
				"secret-exposure: load returns a file outside the repository",
			]),
		);
	});

	it("reads each record, the lens records' sightings under the run's own source", () => {
		expect(recorded.commit).toBe("6b35bc527");
		for (const record of recorded.records) expect(() => SharedRecord.parse(record, reviewPayloads)).not.toThrow();
		const read = lenses.map((record) => SharedRecord.parse(record, reviewPayloads).payload as Probing);
		expect(read.map(({ probe }) => probe)).toEqual([true, true]);
		expect(read.flatMap(({ sightings }) => sightings.map(({ properties }) => properties.source))).toEqual([
			{ check: "lens.trust-boundary", version: "424df7275942@deep" },
			{ check: "lens.trust-boundary", version: "424df7275942@deep" },
			{ check: "lens.trust-boundary", version: "424df7275942@deep" },
			{ check: "lens.trust-boundary", version: "424df7275942@deep" },
		]);
	});

	it("stands the round those records make", () => {
		const round = SharedRecord.parseEnvelope(recorded.records.find(({ kind }) => kind === "round")!).id;
		expect(RecordedRound.of(recorded.records, round, () => true).refusal()).toBeUndefined();
	});

	// Issue #713: a probing run's planner reports under `<version>@<level>@planner`, beside the prober's run source.
	it("takes the planner's sighting beside the prober's in a record of that run, and refuses it once the run did not probe", () => {
		const [record] = lenses as [RecordEnvelope];
		const payload = record.payload as Probing;
		const [sighting] = payload.sightings as [Sighting];
		const planner = {
			...sighting,
			properties: {
				...sighting.properties,
				source: { check: "lens.trust-boundary", version: "424df7275942@deep@planner" },
			},
		};
		const holding = (probe: boolean) =>
			({
				...record,
				payload: { ...payload, probe, sightings: [sighting, planner] },
			}) as unknown as RecordEnvelope;
		expect(() => SharedRecord.parse(holding(true), reviewPayloads)).not.toThrow();
		expect(() => SharedRecord.parse(holding(false), reviewPayloads)).toThrow(
			"holds a sighting at /sightings/1 from another producer than the record's",
		);
	});
});

type LegacyCheck = { v: number; check: { unreached: unknown; lineage: unknown } | null };

describe("a verification record main's build wrote before an outcome named the claims its verifier was sent", () => {
	const recorded = JSON.parse(
		readFileSync(new URL("./fixtures/records-v4-main/recorded.json", import.meta.url), "utf8"),
	) as { commit: string; revision: Revision; status: string; records: RecordEnvelope[] };
	const [verification] = recorded.records.filter(({ kind }) => kind === "verification");
	const round = SharedRecord.parseEnvelope(recorded.records.find(({ kind }) => kind === "round")!).id;

	it("reads it under version 4, one outcome naming the speaker of a candidate that held two lenses' claims", () => {
		expect(recorded.commit).toBe("dcf0c3573");
		const { v, claims, outcomes } = SharedRecord.parse(verification!, reviewPayloads).payload as {
			v: number;
			claims: { id: string; source: { check: string } }[];
			outcomes: object[];
		};
		expect(v).toBe(4);
		expect(claims.map(({ source }) => source.check).sort()).toEqual(["lens.contracts", "lens.correctness"]);
		expect(outcomes).toEqual([
			{ candidate: claims.find(({ source }) => source.check === "lens.contracts")!.id, outcome: expect.anything() },
		]);
	});

	// The reader counts the speaker alone as asked. Its defect holds the other lens's report, so that report is owed too.
	it("stands its round, and the reader caps neither lens's report", async () => {
		expect(RecordedRound.of(recorded.records, round, () => true).refusal()).toBeUndefined();
		const dates = { GIT_AUTHOR_DATE: "2026-12-13T00:00:00Z", GIT_COMMITTER_DATE: "2026-12-13T00:00:00Z" };
		for (const [key, value] of Object.entries({ ...isolatedGitEnv, ...dates })) vi.stubEnv(key, value);
		const repo = baseAndHead(
			{ "src/a.ts": lines("export const a = 1;") },
			{ "src/a.ts": lines("export const a = 2;") },
		);
		try {
			const verdict = await RecordedRound.of(recorded.records, round, () => true).verdict({
				revision: recorded.revision,
				config: defaultConfig,
				repoRoot: repo,
				policy: { kind: "worktree" },
				// The fixture's review read the two-lens tier, which no file in this repository holds.
				tier: await reviewedTier({
					changeset: await Changeset.resolve(repo, "main...feature"),
					config: { ...defaultConfig, tiers: twoLensTiers },
					lenses: (await Lens.builtins()).filter(({ name }) => ["correctness", "contracts"].includes(name)),
				}),
			});
			// The host's static checks wrote no proven run here, so only the verifier and the findings read as the host's.
			expect(verdict.notRun.map(({ name }) => name)).not.toContain("verifier");
			// Neither lens's report is capped as one the verifier was never asked about.
			expect(verdict.findings.advisory).toEqual([]);
			expect(verdict.findings.acknowledge.map(({ properties }) => properties.id)).toEqual(["8f3f919a7c886b44"]);
		} finally {
			vi.unstubAllEnvs();
			rmSync(repo, { recursive: true, force: true });
		}
	});
});
