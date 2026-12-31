import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
	type AccountPayloadV4,
	type AccountPayloadV5,
	type CheckRecord,
	DirectoryRecordStore,
	defaultConfig,
	everyRecordCounts,
	LevelBand,
	MemoryRecordStore,
	pullRequestChangesetId,
	recordLimit,
	reviewPayloads,
	SharedRecord,
	TierAccount,
} from "@melian-agent/core";
import { afterEach, describe, expect, it } from "vitest";
import { RelayBatch, RelayRefusal, relayLimits } from "../src/record-relay.ts";
import { RecordedRound } from "../src/recorded-round.ts";
import { accountKey, ReviewRecords } from "../src/review-records.ts";
import { verifierVersion } from "../src/verification-instructions.ts";

const base = "a".repeat(40);
const head = "b".repeat(40);
// A real changeset ID, as the relay works it out for a pull request.
const changeset = pullRequestChangesetId("github", { owner: "octo", name: "repo" }, 7);
const request = "d".repeat(64);
const revision = `${base}..${head}`;
// A tier of one check, as the base's policy gives it.
const tier = TierAccount.of({ ...defaultConfig, tiers: { relay: ["static.biome"] } }, "relay", {
	loaded: [],
	selected: [],
});
// A writer's batch is judged by its round, so the checks a fork's job may hand over decide nothing for it.
const writer = { changeset, revision, base, fork: false, tier, handedOver: [] };
// A tier that gives a second check, for batches whose refusal comes before the account's.
const wide = {
	...writer,
	tier: TierAccount.of({ ...defaultConfig, tiers: { relay: ["static.biome", "static.tsc"] } }, "relay", {
		loaded: [],
		selected: [],
	}),
};
// A fork's job hands over only what runs the head's code, so its tier gives a check it may not hand over beside one it may.
const fork = {
	changeset,
	revision,
	base,
	fork: true,
	tier: TierAccount.of({ ...defaultConfig, tiers: { relay: ["static.biome", "static.mutation"] } }, "relay", {
		loaded: [],
		selected: [],
	}),
	handedOver: ["static.mutation"],
};

const records = () => ReviewRecords.of(changeset, { base, head });
const check = (name = "static.biome") =>
	records().check(request, { name, status: "ran", version: "2.0.0", findings: 0, notes: [] }, []);
type Claim = {
	checks?: string[];
	allowSkip?: string[];
	filled?: { name: string; status: "skipped" | "failed"; reason: string; cause?: "noProductionLines" | "covered" }[];
	producers?: { check: string; version?: string }[];
	basis?: AccountPayloadV4["basis"];
};
const account = (counted: SharedRecord[], claim: Claim = {}) =>
	records().account({
		basis: claim.basis ?? null,
		checks: claim.checks ?? ["static.biome"],
		records: counted,
		filled: claim.filled ?? [],
		allowSkip: claim.allowSkip ?? [],
		producers: claim.producers ?? [],
		resolutionPolicy: null,
	});
// A round as a review writes it: the records its account counts, the account, and the round that reads them.
const accounted = (counted: SharedRecord[], claim: Parameters<typeof account>[1] = {}) => {
	const made = account(counted, claim);
	return [...counted, made, records().round([...counted, made], undefined, [], [])];
};

const directories: string[] = [];
afterEach(async () => {
	for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true });
});

async function scratch(): Promise<string> {
	const directory = await mkdtemp(join(tmpdir(), "melian-relay-"));
	directories.push(directory);
	return directory;
}

// A directory store as the round job's `melian review --records` leaves it.
async function artefact(...written: SharedRecord[]): Promise<string> {
	const directory = await scratch();
	const store = await DirectoryRecordStore.open(directory, reviewPayloads);
	await store.add(written.map((record) => record.toJSON()));
	await store.close();
	return directory;
}

async function plant(directory: string, path: string, bytes: string | Buffer): Promise<void> {
	await mkdir(dirname(join(directory, path)), { recursive: true });
	await writeFile(join(directory, path), bytes);
}

async function refusal(read: Promise<unknown>): Promise<RelayRefusal> {
	const error = await read.then(
		() => undefined,
		(caught: unknown) => caught,
	);
	expect(error).toBeInstanceOf(RelayRefusal);
	return error as RelayRefusal;
}

describe("RelayBatch", () => {
	it("adds a writer's check, lens and round records to the store whole", async () => {
		const batch = await RelayBatch.read(await artefact(...accounted([check()])), writer);
		const store = new MemoryRecordStore({ payloads: reviewPayloads });
		await batch.into(store);
		expect((await store.list(changeset)).map((each) => each.kind).sort()).toEqual(["account", "check", "round"]);
	});

	it("refuses an account whose rules came from another commit than the approved base", async () => {
		const relayed = async (policy: string | null) => {
			const made = account([check()]);
			const payload = { ...(made.payload as AccountPayloadV5), policy };
			const key = accountKey(made.revision ?? null, payload);
			const own = SharedRecord.parse({ ...made.toJSON(), key, payload }, reviewPayloads);
			const round = records().round([check(), own], undefined, [], []);
			return RelayBatch.read(await artefact(check(), own, round), writer);
		};
		expect((await refusal(relayed("9".repeat(40)))).code).toBe("otherPolicy");
		for (const policy of [writer.base, null]) expect((await relayed(policy)).records).toHaveLength(3);
	});

	// The round job holds no store to resolve them against, so a round's relied records need only be record IDs.
	describe("a round that relied on earlier records", () => {
		const relying = (relied: unknown[]) => {
			const [biome, made, round] = accounted([check()]) as [SharedRecord, SharedRecord, SharedRecord];
			const json = round.toJSON();
			return [biome, made, { ...json, payload: { ...(json.payload as object), relied } }] as const;
		};
		const written = async (relied: unknown[]) => {
			const [biome, made, round] = relying(relied);
			const directory = await artefact(biome, made);
			const record = SharedRecord.parseEnvelope(round as never);
			await plant(directory, record.path, record.bytes);
			return directory;
		};

		it("takes the round whatever records its relied names, the batch holding none of them", async () => {
			const batch = await RelayBatch.read(await written(["1".repeat(64), "2".repeat(64)]), writer);
			expect(batch.records.map((record) => record.kind).sort()).toEqual(["account", "check", "round"]);
		});

		it("refuses a round whose relied holds something other than a record ID", async () => {
			expect((await refusal(RelayBatch.read(await written(["r1"]), writer))).code).toBe("invalidRecord");
		});
	});

	it("takes a fork's record of a check that runs the head's code", async () => {
		const store = new MemoryRecordStore({ payloads: reviewPayloads });
		await (await RelayBatch.read(await artefact(check("static.mutation")), fork)).into(store);
		expect(await store.list(changeset)).toHaveLength(1);
	});

	// The key-holding job runs every other check itself, so a fork's record of one would stand in for its own run.
	it("refuses a fork's record of a check the key-holding job runs itself", async () => {
		expect((await refusal(RelayBatch.read(await artefact(check()), fork))).code).toBe("notHeadCode");
	});

	it("refuses a round from a fork's head, so a made-up round is never added", async () => {
		const biome = check("static.mutation");
		const found = await refusal(
			RelayBatch.read(await artefact(biome, records().round([biome], undefined, [], [])), fork),
		);
		expect(found.code).toBe("refusedKind");
	});

	it("refuses a dismissal, which no head's job hands over, before it reads the payload", async () => {
		const dismissal = SharedRecord.parseEnvelope({
			v: 1,
			changeset,
			kind: "dismissal",
			key: "0123456789abcdef",
			payload: {},
		});
		const directory = await artefact();
		await plant(directory, dismissal.path, dismissal.bytes);
		expect((await refusal(RelayBatch.read(directory, writer))).code).toBe("refusedKind");
	});

	it("refuses a record of another revision", async () => {
		const other = ReviewRecords.of(changeset, { base, head: "e".repeat(40) }).check(
			request,
			{ name: "static.biome", status: "ran", version: "2.0.0", findings: 0, notes: [] },
			[],
		);
		expect((await refusal(RelayBatch.read(await artefact(other), writer))).code).toBe("otherRevision");
	});

	it("refuses a record of another changeset, by its folder", async () => {
		const other = ReviewRecords.of(pullRequestChangesetId("github", { owner: "octo", name: "repo" }, 8), {
			base,
			head,
		}).check(request, { name: "static.biome", status: "ran", version: "2.0.0", findings: 0, notes: [] }, []);
		expect((await refusal(RelayBatch.read(await artefact(other), writer))).code).toBe("otherChangeset");
	});

	it("refuses a signed record", async () => {
		const unsigned = check().toJSON();
		const signed = { ...unsigned, signer: "someone", signature: Buffer.alloc(64).toString("base64") };
		const directory = await scratch();
		const store = await DirectoryRecordStore.open(directory, reviewPayloads);
		await store.add([signed]);
		await store.close();
		expect((await refusal(RelayBatch.read(directory, writer))).code).toBe("signed");
	});

	it("refuses a file whose bytes are no record, naming the file and nothing it holds", async () => {
		const directory = await artefact(check());
		const path = `changesets/${changeset}/check/${"0".repeat(64)}/${"1".repeat(64)}.json`;
		await plant(directory, path, '{"secret":"ghp_token"}');
		const found = await refusal(RelayBatch.read(directory, writer));
		expect(found.code).toBe("invalidRecord");
		expect(found.file).toBe(`${"1".repeat(64)}.json`);
		expect(found.message).not.toContain("ghp_token");
		expect(found.message).not.toContain("secret");
	});

	it("refuses a record filed at a path its bytes do not give", async () => {
		const record = check();
		const directory = await artefact();
		await plant(directory, `changesets/${changeset}/check/${"0".repeat(64)}/${record.id}.json`, record.bytes);
		expect((await refusal(RelayBatch.read(directory, writer))).code).toBe("misplaced");
	});

	it("refuses a link, a cell and a file the store never writes", async () => {
		const record = check();
		const linked = await artefact();
		await mkdir(dirname(join(linked, record.path)), { recursive: true });
		await symlink("/etc/hostname", join(linked, record.path));
		expect((await refusal(RelayBatch.read(linked, writer))).code).toBe("strayEntry");

		const cell = await artefact(record);
		await plant(cell, `changesets/${changeset}/.cell/1`, "value");
		expect((await refusal(RelayBatch.read(cell, writer))).code).toBe("strayEntry");

		const loose = await artefact(record);
		await plant(loose, "notes.txt", "hello");
		expect((await refusal(RelayBatch.read(loose, writer))).code).toBe("strayEntry");
	});

	it.each([
		["kind", () => `changesets/${changeset}/zzkind`],
		["slot", (record: SharedRecord) => `changesets/${changeset}/${record.kind}/${"f".repeat(64)}`],
	])("refuses an empty %s directory, which holds no record to count against the bound", async (_, path) => {
		const written = accounted([check()]);
		const directory = await artefact(...written);
		await mkdir(join(directory, path(written[0]!)), { recursive: true });
		expect((await refusal(RelayBatch.read(directory, writer))).code).toBe("strayEntry");
	});

	it("refuses a round that reads a record the batch does not hold, even one the store holds", async () => {
		const biome = check();
		const round = records().round([biome], undefined, [], []);
		expect((await refusal(RelayBatch.read(await artefact(round), writer))).code).toBe("unresolvedRead");
	});

	it.each([
		["kind", { kind: "lens" }],
		["key", { key: "0".repeat(64) }],
	])("refuses a round that names a held record's ID under another %s", async (_, wrong) => {
		const biome = check();
		const round = records().round([biome], undefined, [], []).toJSON();
		const named = { kind: biome.kind, key: biome.key, id: biome.id, ...wrong };
		const forged = SharedRecord.parseEnvelope({
			...round,
			payload: { ...(round.payload as object), read: [named] },
		} as never);
		const directory = await artefact(biome);
		await plant(directory, forged.path, forged.bytes);
		expect((await refusal(RelayBatch.read(directory, writer))).code).toBe("unresolvedRead");
	});

	it("refuses a writer's batch with no round, or with two", async () => {
		expect((await refusal(RelayBatch.read(await artefact(check()), writer))).code).toBe("roundCount");
		const biome = check();
		const tsc = check("static.tsc");
		const both = await artefact(
			biome,
			tsc,
			records().round([biome], undefined, [], []),
			records().round([biome, tsc], undefined, [], []),
		);
		expect((await refusal(RelayBatch.read(both, wide))).code).toBe("roundCount");
	});

	it.each([
		["a walkthrough", (biome: SharedRecord) => records().round([biome], biome, [], [])],
		["a round it replaces", (biome: SharedRecord) => records().round([biome], undefined, ["e".repeat(64)], [])],
		["a round it follows", (biome: SharedRecord) => records().round([biome], undefined, [], ["e".repeat(64)])],
	])("refuses a round that names %s", async (_, made) => {
		const biome = check();
		expect((await refusal(RelayBatch.read(await artefact(biome, made(biome)), writer))).code).toBe("roundShape");
	});

	it("refuses a record the round does not name, and takes its triage and telemetry", async () => {
		const biome = check();
		const written = accounted([biome]);
		const round = written[2]!;
		const telemetry = records().telemetry(round, { durationMs: 5, stages: [] });
		const triage = records().triage(request, { inputCut: false });
		const batch = await RelayBatch.read(await artefact(...written, telemetry, triage), writer);
		expect(batch.records).toHaveLength(5);
		expect((await refusal(RelayBatch.read(await artefact(...written, check("static.tsc")), wide))).code).toBe(
			"unnamedRecord",
		);
		const otherRound = records().round([biome, check("static.tsc")], undefined, [], []);
		const stray = records().telemetry(otherRound, { durationMs: 5, stages: [] });
		expect((await refusal(RelayBatch.read(await artefact(...written, stray), wide))).code).toBe("unnamedRecord");
	});

	it("takes the most triage and telemetry records it allows, and refuses one more", async () => {
		const written = accounted([check()]);
		const triage = (index: number) => records().triage(index.toString(16).padStart(64, "0"), { inputCut: false });
		const at = Array.from({ length: relayLimits.extras }, (_, index) => triage(index));
		expect((await RelayBatch.read(await artefact(...written, ...at), writer)).records).toHaveLength(at.length + 3);
		const past = [...at, triage(relayLimits.extras)];
		expect((await refusal(RelayBatch.read(await artefact(...written, ...past), writer))).code).toBe("tooManyExtras");
	});

	it("refuses another round's telemetry the round names, which would pass the bound uncounted", async () => {
		const biome = check();
		const made = account([biome]);
		const otherRound = records().round([biome, check("static.tsc")], undefined, [], []);
		const other = records().telemetry(otherRound, { durationMs: 5, stages: [] });
		const round = records().round([biome, made, other], undefined, [], []);
		const found = await refusal(RelayBatch.read(await artefact(biome, made, other, round), writer));
		expect([found.code, found.file]).toEqual(["otherTelemetry", `${other.id}.json`]);
	});

	it("counts triage records the round names against the same bound", async () => {
		const biome = check();
		const made = account([biome]);
		const triage = (index: number) => records().triage(index.toString(16).padStart(64, "0"), { inputCut: false });
		const named = (triages: SharedRecord[]) => [
			biome,
			made,
			...triages,
			records().round([biome, made, ...triages], undefined, [], []),
		];
		const at = Array.from({ length: relayLimits.extras }, (_, index) => triage(index));
		expect((await RelayBatch.read(await artefact(...named(at)), writer)).records).toHaveLength(at.length + 3);
		const past = [...at, triage(relayLimits.extras)];
		expect((await refusal(RelayBatch.read(await artefact(...named(past)), writer))).code).toBe("tooManyExtras");
	});

	it("refuses a writer's round that names no account, or two", async () => {
		const biome = check();
		const bare = records().round([biome], undefined, [], []);
		expect((await refusal(RelayBatch.read(await artefact(biome, bare), writer))).code).toBe("accountCount");
		const first = account([biome]);
		const second = account([biome], { allowSkip: ["static.tsc"] });
		const both = records().round([biome, first, second], undefined, [], []);
		const found = await refusal(RelayBatch.read(await artefact(biome, first, second, both), writer));
		expect(found.code).toBe("accountCount");
	});

	it.each([
		["names checks its tier does not", { checks: ["static.biome", "static.tsc"] }, [check()], "otherChecks"],
		["names a check it holds no record for", {}, [], "missingRecord"],
		["allows a skip its tier does not", { allowSkip: ["static.biome"] }, [check()], "otherSkips"],
	])("refuses a round whose account %s, by the tier's own refusal", async (_, claim, counted, code) => {
		const found = await refusal(RelayBatch.read(await artefact(...accounted(counted, claim)), writer));
		expect([found.code, found.recordCode]).toEqual(["tierAccount", code]);
	});

	describe("with a tier of lenses", () => {
		// Both lenses cover the change, and contracts may skip, as triage chose.
		const lensTier = TierAccount.of(
			{ ...defaultConfig, tiers: { relay: ["static.biome", "lens.correctness", "lens.contracts"] } },
			"relay",
			{
				loaded: ["correctness", "contracts"],
				selected: [
					{ name: "correctness", covers: ["a.ts"], band: LevelBand.of(undefined) },
					{ name: "contracts", covers: ["a.ts"], band: LevelBand.of({ floor: "skip" }) },
				],
			},
		);
		const run = { ...writer, tier: lensTier };
		const lens = () =>
			records().lens(
				{ name: "correctness", version: "0123456789ab", level: "careful", request: "e".repeat(64), probe: false },
				{ status: "unanswered", reason: "no reply" },
				[],
				{ name: "lens.correctness", status: "ran", version: "0123456789ab", level: "careful" },
			);
		const triaged = (inputCut: boolean, key = request) =>
			records().triage(key, {
				decision: {
					questionSet: { name: "lenses", version: "1" },
					decider: "recorded",
					calibrated: false,
					answers: [{ question: "contracts", distribution: { skip: 1 }, chosen: "skip" }],
				},
				inputCut,
			});
		const claim: Claim = {
			checks: ["static.biome", "lens.correctness", "lens.contracts"],
			allowSkip: ["lens.contracts"],
			filled: [{ name: "lens.contracts", status: "skipped", reason: "triage chose skip" }],
		};

		it("takes a round whose lens, triage and filled records give its account", async () => {
			const batch = await RelayBatch.read(
				await artefact(...accounted([check(), lens(), triaged(false)], claim)),
				run,
			);
			expect(batch.records).toHaveLength(5);
		});

		// A round that owed no lens a reading still relays its checks, its account and itself.
		it("takes a round that names no lens record, only check records, triage and its account", async () => {
			const skipOnly = TierAccount.of(
				{ ...defaultConfig, tiers: { relay: ["static.biome", "lens.contracts"] } },
				"relay",
				{
					loaded: ["contracts"],
					selected: [{ name: "contracts", covers: ["a.ts"], band: LevelBand.of({ floor: "skip" }) }],
				},
			);
			const written = accounted([check(), triaged(false)], {
				checks: ["static.biome", "lens.contracts"],
				allowSkip: ["lens.contracts"],
				filled: [{ name: "lens.contracts", status: "skipped", reason: "triage chose skip" }],
			});
			const batch = await RelayBatch.read(await artefact(...written), { ...writer, tier: skipOnly });
			expect(batch.records.map((record) => record.kind).sort()).toEqual(["account", "check", "round", "triage"]);
		});

		describe("with a lens skipped as covered", () => {
			const policy = "c".repeat(40);
			const state = "e".repeat(40);
			const coveredClaim = (basis: AccountPayloadV4["basis"]): Claim => ({
				...claim,
				allowSkip: ["lens.contracts", "lens.correctness"],
				filled: [
					...(claim.filled ?? []),
					{ name: "lens.correctness", status: "skipped", reason: "owes nothing", cause: "covered" },
				],
				basis,
			});
			const backed = coveredClaim({ policy: base, store: { git: state } });
			// The store's answer at the basis, as the CLI gives it, and every basis it was asked about.
			const asked: unknown[] = [];
			const answering = (covered: readonly string[] | undefined) => ({
				...run,
				covered: async (basis: unknown) => {
					asked.push(basis);
					return covered;
				},
			});
			afterEach(() => {
				asked.length = 0;
			});

			it("takes a skip the store's state at its basis backs, asking about the basis and the batch's own records", async () => {
				const written = accounted([check(), triaged(false)], backed);
				const batch = await RelayBatch.read(await artefact(...written), answering(["correctness"]));
				expect(batch.records).toHaveLength(4);
				expect(asked).toEqual([{ policy: base, commit: state, batch: written.map((record) => record.id).sort() }]);
			});

			it("refuses a skip the store's state at its basis does not back", async () => {
				const written = accounted([check(), triaged(false)], backed);
				const found = await refusal(RelayBatch.read(await artefact(...written), answering(["contracts"])));
				expect([found.code, found.recordCode]).toEqual(["tierAccount", "otherSkips"]);
			});

			it("refuses a skip whose basis the store's state does not match", async () => {
				const written = accounted([check(), triaged(false)], backed);
				const found = await refusal(RelayBatch.read(await artefact(...written), answering(undefined)));
				expect(found.code).toBe("basisState");
			});

			it.each([["names no basis", null]])(
				"refuses a skip whose account %s, and asks the store nothing",
				async (_, basis) => {
					const written = accounted([check(), triaged(false)], coveredClaim(basis));
					const found = await refusal(RelayBatch.read(await artefact(...written), answering(["correctness"])));
					expect([found.code, asked]).toEqual(["unbackedSkip", []]);
				},
			);

			it("refuses a version 3 account's skip, which names no basis", async () => {
				const made = account([check(), triaged(false)], backed);
				const { basis: _, policy: __, ...stored } = made.payload as AccountPayloadV5;
				const key = accountKey(made.revision ?? null, stored);
				const v3 = SharedRecord.parse({ ...made.toJSON(), key, payload: { ...stored, v: 3 } }, reviewPayloads);
				const counted = [check(), triaged(false)];
				const written = [...counted, v3, records().round([...counted, v3], undefined, [], [])];
				const found = await refusal(RelayBatch.read(await artefact(...written), answering(["correctness"])));
				expect([found.code, asked]).toEqual(["unbackedSkip", []]);
			});

			it("refuses a skip when the run can ask no store", async () => {
				const written = accounted([check(), triaged(false)], backed);
				const found = await refusal(RelayBatch.read(await artefact(...written), run));
				expect(found.code).toBe("basisState");
			});

			it("refuses a skip whose basis lists a directory store's records, and asks the store nothing", async () => {
				const written = accounted([check(), triaged(false)], coveredClaim({ policy: base, store: { dir: [] } }));
				const found = await refusal(RelayBatch.read(await artefact(...written), answering(["correctness"])));
				expect([found.code, asked]).toEqual(["directoryBasis", []]);
			});

			it("refuses a skip whose basis names another policy commit than the approved base", async () => {
				const written = accounted([check(), triaged(false)], coveredClaim({ policy, store: { git: state } }));
				const found = await refusal(RelayBatch.read(await artefact(...written), answering(["correctness"])));
				expect([found.code, asked]).toEqual(["otherPolicy", []]);
			});

			it("refuses a batch holding a lens record of a lens its round skips as covered", async () => {
				const written = accounted([check(), lens(), triaged(false)], backed);
				const found = await refusal(RelayBatch.read(await artefact(...written), answering(["correctness"])));
				expect([found.code, asked]).toEqual(["coveredLensRan", []]);
			});

			it("takes a lens record of a lens that ran beside another lens skipped as covered", async () => {
				const written = accounted([check(), lens(), triaged(false)], {
					...claim,
					filled: [{ name: "lens.contracts", status: "skipped", reason: "owes nothing", cause: "covered" }],
					basis: { policy: base, store: { git: state } },
				});
				const batch = await RelayBatch.read(await artefact(...written), answering(["contracts"]));
				expect(batch.records).toHaveLength(5);
			});

			// A round that read an answer leans on its basis whether or not it skips a lens, so the relay reads every basis.
			const unskipped = (basis: AccountPayloadV4["basis"]) =>
				accounted([check(), lens(), triaged(false)], { ...claim, basis });

			it("reads a round with no skip as covered at its basis, asking about the basis and the batch", async () => {
				const written = unskipped({ policy: base, store: { git: state } });
				const batch = await RelayBatch.read(await artefact(...written), answering([]));
				expect([batch.records.length, asked]).toEqual([
					5,
					[{ policy: base, commit: state, batch: written.map((record) => record.id).sort() }],
				]);
			});

			it("asks the same question of the basis whichever order the batch's records arrived in, and again on a second read", async () => {
				const written = unskipped({ policy: base, store: { git: state } });
				const questions: { records: string[]; asked: unknown[] }[] = [];
				for (const order of [written, [...written].reverse()]) {
					const directory = await artefact(...order);
					for (const _ of [1, 2]) {
						asked.length = 0;
						const batch = await RelayBatch.read(directory, answering([]));
						questions.push({ records: batch.records.map(({ id }) => id).sort(), asked: [...asked] });
					}
				}
				expect(questions).toEqual(questions.map(() => questions[0]));
				expect(questions[0]?.asked).toHaveLength(1);
			});

			it("refuses a round with no skip as covered whose basis lists a directory store's records", async () => {
				const found = await refusal(
					RelayBatch.read(await artefact(...unskipped({ policy: base, store: { dir: [] } })), answering([])),
				);
				expect([found.code, asked]).toEqual(["directoryBasis", []]);
			});

			it("refuses a round with no skip as covered whose basis names another policy commit", async () => {
				const found = await refusal(
					RelayBatch.read(await artefact(...unskipped({ policy, store: { git: state } })), answering([])),
				);
				expect([found.code, asked]).toEqual(["otherPolicy", []]);
			});

			it("refuses a round with no skip as covered whose basis the store's state does not match", async () => {
				const found = await refusal(
					RelayBatch.read(
						await artefact(...unskipped({ policy: base, store: { git: state } })),
						answering(undefined),
					),
				);
				expect(found.code).toBe("basisState");
			});

			it("refuses a round with a basis when the run can ask no store", async () => {
				const found = await refusal(
					RelayBatch.read(await artefact(...unskipped({ policy: base, store: { git: state } })), run),
				);
				expect(found.code).toBe("basisState");
			});

			// The basis is part of an account's key, so an account keyed without it, or under another, takes another's slot.
			it.each<[string, AccountPayloadV4["basis"]]>([
				["no basis", null],
				["another basis", { policy: base, store: { git: "d".repeat(40) } }],
			])("refuses an account keyed under %s than its payload names", async (_, keyed) => {
				const counted = [check(), lens(), triaged(false)];
				const made = account(counted, { ...claim, basis: { policy: base, store: { git: state } } });
				const payload = made.payload as AccountPayloadV4;
				const key = accountKey(made.revision ?? null, { ...payload, basis: keyed });
				const forged = SharedRecord.parse({ ...made.toJSON(), key }, reviewPayloads);
				const written = [...counted, forged, records().round([...counted, forged], undefined, [], [])];
				const found = await refusal(RelayBatch.read(await artefact(...written), answering([])));
				expect([found.code, asked]).toEqual(["accountKey", []]);
			});

			it("takes a round with no basis and no skip as covered, and asks the store nothing", async () => {
				const batch = await RelayBatch.read(await artefact(...unskipped(null)), answering(undefined));
				expect([batch.records.length, asked]).toEqual([5, []]);
			});
		});

		it.each([
			["disagree, one cut and one not", [triaged(true), triaged(false)]],
			["agree", [triaged(false), triaged(false, "f".repeat(64))]],
		])("refuses two decided triage records that %s", async (_, decided) => {
			const found = await refusal(
				RelayBatch.read(await artefact(...accounted([check(), lens(), ...decided], claim)), run),
			);
			expect(found.code).toBe("triageCount");
		});

		it("refuses a second decided triage record the account does not count", async () => {
			const written = accounted([check(), lens(), triaged(false)], claim);
			const found = await refusal(RelayBatch.read(await artefact(...written, triaged(true)), run));
			expect(found.code).toBe("triageCount");
		});

		it("refuses triage's skip when triage's input was cut", async () => {
			const found = await refusal(
				RelayBatch.read(await artefact(...accounted([check(), lens(), triaged(true)], claim)), run),
			);
			expect([found.code, found.recordCode]).toEqual(["tierAccount", "otherSkips"]);
		});

		// A review exports each lens run as its lens ends, with no check, and again with its check once adjudication decides.
		const early = (key: string) =>
			records().lens(
				{ name: "correctness", version: "0123456789ab", level: "careful", request: key, probe: false },
				{ status: "unanswered", reason: "no reply" },
				[],
			);

		it("takes a lens run's early copy under the key of a run the round reads", async () => {
			const written = accounted([check(), lens(), triaged(false)], claim);
			const batch = await RelayBatch.read(await artefact(...written, early("e".repeat(64))), run);
			expect(batch.records).toHaveLength(6);
		});

		it("counts early lens copies the round names against the same bound, with the round's triage", async () => {
			const counted = [check(), lens(), triaged(false)];
			const made = account(counted, claim);
			const named = (copies: SharedRecord[]) => [
				...counted,
				made,
				...copies,
				records().round([...counted, made, ...copies], undefined, [], []),
			];
			const copy = (index: number) => early(index.toString(16).padStart(64, "0"));
			const at = Array.from({ length: relayLimits.extras - 1 }, (_, index) => copy(index));
			expect((await RelayBatch.read(await artefact(...named(at)), run)).records).toHaveLength(at.length + 5);
			const past = [...at, copy(relayLimits.extras)];
			expect((await refusal(RelayBatch.read(await artefact(...named(past)), run))).code).toBe("tooManyExtras");
		});

		it("refuses an early copy under a key the round reads no run of", async () => {
			const written = accounted([check(), lens(), triaged(false)], claim);
			const stray = early("f".repeat(64));
			const found = await refusal(RelayBatch.read(await artefact(...written, stray), run));
			expect([found.code, found.file]).toEqual(["unnamedRecord", `${stray.id}.json`]);
		});

		it("refuses a second decided copy under the key of a run the round reads", async () => {
			const written = accounted([check(), lens(), triaged(false)], claim);
			const other = records().lens(
				{ name: "correctness", version: "0123456789ab", level: "careful", request: "e".repeat(64), probe: true },
				{ status: "unanswered", reason: "no reply" },
				[],
				{ name: "lens.correctness", status: "ran", version: "0123456789ab", level: "careful" },
			);
			const found = await refusal(RelayBatch.read(await artefact(...written, other), run));
			expect([found.code, found.file]).toEqual(["unnamedRecord", `${other.id}.json`]);
		});

		it("refuses an early copy under the key of a check the round reads, which is no lens run", async () => {
			const written = accounted([check(), lens(), triaged(false)], claim);
			const stray = early(written[0]!.key);
			const found = await refusal(RelayBatch.read(await artefact(...written, stray), run));
			expect([found.code, found.file]).toEqual(["unnamedRecord", `${stray.id}.json`]);
		});

		it("refuses a verification with no check under the key of a lens run the round reads", async () => {
			const written = accounted([check(), lens(), triaged(false)], claim);
			const stray = records().verification("e".repeat(64), { shown: [], claims: [], dismissals: [], outcomes: [] });
			const found = await refusal(RelayBatch.read(await artefact(...written, stray), run));
			expect([found.code, found.file]).toEqual(["unnamedRecord", `${stray.id}.json`]);
		});
	});

	describe("with the verifier's check in the account", () => {
		const verified = (ran: boolean) =>
			records().verification("f".repeat(64), {
				shown: [],
				claims: [],
				dismissals: [],
				outcomes: [],
				...(ran ? { check: { name: "verifier", status: "ran", version: verifierVersion } as const } : {}),
			});
		const claim = { checks: ["static.biome", "verifier"] };

		it("takes the verification record's check as the verifier's", async () => {
			const batch = await RelayBatch.read(await artefact(...accounted([check(), verified(true)], claim)), writer);
			expect(batch.records).toHaveLength(4);
		});

		it("refuses the verifier's place in the account when the verification decided no check", async () => {
			const found = await refusal(
				RelayBatch.read(await artefact(...accounted([check(), verified(false)], claim)), writer),
			);
			expect([found.code, found.recordCode]).toEqual(["tierAccount", "missingRecord"]);
		});
	});

	it("takes a mutation skip with leave, which its record's cause gives", async () => {
		const mutationTier = TierAccount.of({ ...defaultConfig, tiers: { relay: ["static.mutation"] } }, "relay", {
			loaded: [],
			selected: [],
		});
		const skipped = records().check(
			request,
			{ name: "static.mutation", status: "skipped", reason: "no production lines", cause: "noProductionLines" },
			[],
		);
		const claim = { checks: ["static.mutation"], allowSkip: ["static.mutation"] };
		const batch = await RelayBatch.read(await artefact(...accounted([skipped], claim)), {
			...writer,
			tier: mutationTier,
		});
		expect(batch.records).toHaveLength(3);
	});

	// An account that drops the mutation check's record and fills the check with leave in its place, which no review
	// writes: the writer refuses it, so the forger writes the file.
	it("refuses an account that fills a static check in place of its record", async () => {
		const mutationTier = TierAccount.of({ ...defaultConfig, tiers: { relay: ["static.mutation"] } }, "relay", {
			loaded: [],
			selected: [],
		});
		const leave = {
			name: "lens.mutation",
			status: "skipped",
			reason: "no production lines",
			cause: "noProductionLines",
		} as const;
		const made = account([], {
			checks: ["static.mutation"],
			allowSkip: ["static.mutation"],
			filled: [leave],
		}).toJSON();
		const payload = made.payload as { filled: { name: string }[] };
		const forged = SharedRecord.parseEnvelope({
			...made,
			payload: { ...payload, filled: [{ ...payload.filled[0]!, name: "static.mutation" }] },
		} as never);
		const directory = await artefact(records().round([forged], undefined, [], []));
		await plant(directory, forged.path, forged.bytes);
		const found = await refusal(RelayBatch.read(directory, { ...writer, tier: mutationTier }));
		expect([found.code, found.file]).toEqual(["invalidRecord", `${forged.id}.json`]);
	});

	it.each([
		["the timeout first", ["timeout", "noProductionLines"]],
		["the leave first", ["noProductionLines", "timeout"]],
	] as const)(
		"refuses leave for a mutation skip that one of two records of the check grants, %s",
		async (_, causes) => {
			const mutationTier = TierAccount.of({ ...defaultConfig, tiers: { relay: ["static.mutation"] } }, "relay", {
				loaded: [],
				selected: [],
			});
			const skipped = causes.map((cause, index) =>
				records().check(
					index === 0 ? request : "e".repeat(64),
					{ name: "static.mutation", status: "skipped", reason: "skipped", cause },
					[],
				),
			);
			const claim = { checks: ["static.mutation"], allowSkip: ["static.mutation"] };
			const found = await refusal(
				RelayBatch.read(await artefact(...accounted(skipped, claim)), { ...writer, tier: mutationTier }),
			);
			expect([found.code, found.recordCode]).toEqual(["tierAccount", "otherSkips"]);
		},
	);

	// A review fills only the checks no record of the round holds, so a filled entry beside a record of its check could
	// only choose which of the two the tier's skips read.
	describe("an account that fills a check the round already records", () => {
		const lensTier = TierAccount.of(
			{ ...defaultConfig, tiers: { relay: ["static.biome", "lens.correctness", "lens.contracts"] } },
			"relay",
			{
				loaded: ["correctness", "contracts"],
				selected: [
					{ name: "correctness", covers: ["a.ts"], band: LevelBand.of(undefined) },
					{ name: "contracts", covers: ["a.ts"], band: LevelBand.of({ floor: "skip" }) },
				],
			},
		);
		const failedCorrectness = {
			name: "lens.correctness",
			status: "failed",
			version: "0123456789ab",
			level: "careful",
			reason: "no route",
		} as const;
		const lens = (
			decided: CheckRecord = { name: "lens.correctness", status: "ran", version: "0123456789ab", level: "careful" },
		) =>
			records().lens(
				{ name: "correctness", version: "0123456789ab", level: "careful", request: "e".repeat(64), probe: false },
				{ status: "unanswered", reason: "no reply" },
				[],
				decided,
			);
		const triaged = () =>
			records().triage(request, {
				decision: {
					questionSet: { name: "lenses", version: "1" },
					decider: "recorded",
					calibrated: false,
					answers: [{ question: "contracts", distribution: { skip: 1 }, chosen: "skip" }],
				},
				inputCut: false,
			});
		const contracts = { name: "lens.contracts", status: "skipped", reason: "triage chose skip" } as const;
		const lensClaim = (filled: Claim["filled"], verifier = false): Claim => ({
			checks: ["static.biome", "lens.correctness", "lens.contracts", ...(verifier ? ["verifier"] : [])],
			allowSkip: ["lens.contracts"],
			filled,
		});
		const noVerifier = { name: "verifier", status: "failed", reason: "no route" } as const;
		const verified = () =>
			records().verification("f".repeat(64), {
				shown: [],
				claims: [],
				dismissals: [],
				outcomes: [],
				check: { name: "verifier", status: "ran", version: verifierVersion },
			});
		const cases: [string, typeof writer, () => SharedRecord[], () => SharedRecord[]][] = [
			[
				"a lens record's check, field for field,",
				{ ...writer, tier: lensTier },
				() => accounted([check(), lens(failedCorrectness), triaged()], lensClaim([contracts])),
				() => accounted([check(), lens(failedCorrectness), triaged()], lensClaim([contracts, failedCorrectness])),
			],
			[
				"a verification record's check",
				writer,
				() => accounted([check(), verified()], { checks: ["static.biome", "verifier"] }),
				() =>
					accounted([check(), verified()], {
						checks: ["static.biome", "verifier"],
						filled: [{ name: "verifier", status: "failed", reason: "no route" }],
					}),
			],
			[
				"another filled entry",
				{ ...writer, tier: lensTier },
				// Two filled entries of different checks, so a search that met an entry itself would refuse the valid batch.
				() => accounted([check(), lens(), triaged()], lensClaim([contracts, noVerifier], true)),
				// A check other than a lens is one check by its name, so two entries that differ in their status still fill it twice.
				() =>
					accounted(
						[check(), lens(), triaged()],
						lensClaim([contracts, noVerifier, { ...noVerifier, status: "skipped" }], true),
					),
			],
		];

		// Each filled entry repeats a check a record holds, or another entry. A repeat changes no skip the tier allows, since a
		// skip's leave holds only when every record of its check grants it, so the relay takes the batch as written.
		it.each(cases)("takes a filled entry for a check %s holds", async (_, run, valid, filled) => {
			expect((await RelayBatch.read(await artefact(...valid()), run)).records.length).toBeGreaterThan(0);
			const written = filled();
			expect((await RelayBatch.read(await artefact(...written), run)).records).toHaveLength(written.length);
		});

		// Finding 3 of the review of the rule: the shared-round reader puts the run's findings budget on the lens's check, and
		// the relay reads the stored check without it, so a reader that keyed the two would answer apart.
		it.each([
			["as written", (written: SharedRecord[]) => written],
			["in reverse", (written: SharedRecord[]) => [...written].reverse()],
		])("gives one answer in both readers for a capped lens's exact copy, read %s", async (_, order) => {
			const capped = records().lens(
				{ name: "correctness", version: "0123456789ab", level: "careful", request: "e".repeat(64), probe: false },
				{ status: "done", capped: 5 },
				[],
				failedCorrectness,
			);
			const written = order(accounted([check(), capped, triaged()], lensClaim([contracts, failedCorrectness])));
			const round = written.find((record) => record.kind === "round")!;
			expect(
				(await RelayBatch.read(await artefact(...written), { ...writer, tier: lensTier })).records,
			).toHaveLength(written.length);
			expect(
				RecordedRound.of(
					written.map((record) => record.toJSON()),
					round.id,
					everyRecordCounts,
				).refusal(),
			).toBeUndefined();
		});

		// A lens's two folder variants can fail alike and differ in one field, so each field keeps them two checks.
		it.each([
			["version", { ...failedCorrectness, version: "fedcba987654" }],
			["level", { ...failedCorrectness, level: "deep" }],
		] as const)(
			"takes a filled lens variant that differs from the record's check only in its %s",
			async (_, filled) => {
				const written = accounted([check(), lens(failedCorrectness), triaged()], lensClaim([contracts, filled]));
				expect(
					(await RelayBatch.read(await artefact(...written), { ...writer, tier: lensTier })).records,
				).toHaveLength(written.length);
			},
		);
	});

	it("refuses an account that counts a record its round does not read", async () => {
		const biome = check();
		const triage = records().triage(request, { inputCut: false });
		const made = account([biome, triage]);
		const round = records().round([biome, made], undefined, [], []);
		expect((await refusal(RelayBatch.read(await artefact(biome, triage, made, round), writer))).code).toBe(
			"unresolvedRead",
		);
	});

	it("refuses an account that counts a record the batch does not hold", async () => {
		const biome = check();
		const made = account([biome]);
		const round = records().round([made], undefined, [], []);
		expect((await refusal(RelayBatch.read(await artefact(made, round), writer))).code).toBe("unresolvedRead");
	});

	it("names a stray entry without its name, which the head's code chose", async () => {
		const directory = await artefact(check());
		await plant(directory, "ghp_token.txt", "x");
		const found = await refusal(RelayBatch.read(directory, writer));
		expect(found.code).toBe("strayEntry");
		expect(found.file).toBe("an entry not named for a record ID");
		expect(found.message).toBe(
			"melian records relay refused the batch: an entry not named for a record ID is no record file a review's directory store writes",
		);
	});

	it("takes the most files it allows, and refuses one more", async () => {
		const at = await artefact();
		for (let index = 0; index < relayLimits.files; index++)
			await plant(
				at,
				`changesets/${changeset}/check/${"0".repeat(64)}/${index.toString(16).padStart(64, "0")}.json`,
				"{}",
			);
		expect((await refusal(RelayBatch.read(at, writer))).code).toBe("invalidRecord");
		await plant(at, `changesets/${changeset}/check/${"1".repeat(64)}/${"f".repeat(64)}.json`, "{}");
		expect((await refusal(RelayBatch.read(at, writer))).code).toBe("tooManyFiles");
	}, 120_000);

	it("walks the most entries it allows, and refuses one more before it keeps any", async () => {
		const at = await artefact();
		const kind = `changesets/${changeset}/check`;
		await mkdir(join(at, kind), { recursive: true });
		const listed = (await readdir(at, { recursive: true })).length;
		// Empty slots: each costs the walk an entry, and the first one it opens refuses the batch for being empty.
		for (let index = 0; index < relayLimits.entries - listed; index++)
			await mkdir(join(at, kind, index.toString(16).padStart(64, "0")));
		expect((await readdir(at, { recursive: true })).length).toBe(relayLimits.entries);
		expect((await refusal(RelayBatch.read(at, writer))).code).toBe("strayEntry");
		await mkdir(join(at, kind, "f".repeat(64)));
		const past = await refusal(RelayBatch.read(at, writer));
		expect([past.code, past.message]).toEqual([
			"tooManyEntries",
			`melian records relay refused the batch: ${past.file} passes the relay's bound of ${relayLimits.entries} entries`,
		]);
	}, 120_000);

	it("bounds a file at the store's record limit, so it hands over any record a store keeps", () => {
		expect(relayLimits.fileBytes).toBe(recordLimit);
	});

	it("takes a file at its byte bound, and refuses one byte more", async () => {
		const path = `changesets/${changeset}/check/${"0".repeat(64)}/${"1".repeat(64)}.json`;
		const at = await artefact();
		await plant(at, path, Buffer.alloc(relayLimits.fileBytes, 0x20));
		expect((await refusal(RelayBatch.read(at, writer))).code).toBe("invalidRecord");
		await plant(at, path, Buffer.alloc(relayLimits.fileBytes + 1, 0x20));
		expect((await refusal(RelayBatch.read(at, writer))).code).toBe("fileTooLarge");
	});

	it("bounds a batch at two of the store's records: one full record and as much again for the rest", () => {
		expect(relayLimits.bytes).toBe(2 * recordLimit);
	});

	it("takes a batch at its byte bound, and refuses one byte more", async () => {
		const at = await artefact();
		const files = relayLimits.bytes / relayLimits.fileBytes;
		for (let index = 0; index < files; index++)
			await plant(
				at,
				`changesets/${changeset}/check/${"0".repeat(64)}/${index.toString(16).padStart(64, "0")}.json`,
				Buffer.alloc(relayLimits.fileBytes, 0x20),
			);
		expect((await refusal(RelayBatch.read(at, writer))).code).toBe("invalidRecord");
		await plant(at, `changesets/${changeset}/check/${"1".repeat(64)}/${"f".repeat(64)}.json`, " ");
		expect((await refusal(RelayBatch.read(at, writer))).code).toBe("batchTooLarge");
	}, 120_000);

	describe("closes check names to the base's tier", () => {
		const claim = (source: string) => ({
			id: "0123456789abcdef",
			source: { check: source, version: "2.0.0" },
			verification: {
				verdict: "confirmed",
				reason: "It runs",
				executor: "llm",
				model: "a/m",
				version: verifierVersion,
			} as const,
			cited: [{ path: "src/review.ts", base: null, head: { mode: "100644", oid: "c".repeat(40) } }],
		});
		const verification = (source: string) =>
			records().verification("f".repeat(64), {
				shown: [],
				claims: [claim(source)],
				dismissals: [],
				outcomes: [],
				check: { name: "verifier", status: "ran", version: verifierVersion },
			});
		const lensRun = { version: "0123456789ab", level: "careful", request: "e".repeat(64), probe: false } as const;
		const unanswered = { status: "unanswered", reason: "no reply" } as const;
		const lensTier = TierAccount.of(
			{ ...defaultConfig, tiers: { relay: ["static.biome", "lens.correctness"] } },
			"relay",
			{
				loaded: ["correctness"],
				selected: [{ name: "correctness", covers: ["a.ts"], band: LevelBand.of(undefined) }],
			},
		);

		it.each([
			["a check record's", () => check("static.planted")],
			["a lens record's own", () => records().lens({ name: "planted", ...lensRun }, unanswered, [])],
			["a verification claim's source", () => verification("static.planted")],
			[
				"an account's filled record",
				() => account([], { filled: [{ name: "lens.planted", status: "skipped", reason: "planted" }] }),
			],
			["an account's producer", () => account([], { producers: [{ check: "static.planted", version: "2.0.0" }] })],
		])("refuses %s name the tier does not give", async (_, made) => {
			const found = await refusal(RelayBatch.read(await artefact(made()), { ...writer, tier: lensTier }));
			expect([found.code, found.file]).toEqual(["otherCheck", `${made().id}.json`]);
		});

		it("refuses a fork's check record named outside the tier", async () => {
			expect((await refusal(RelayBatch.read(await artefact(check("static.planted")), fork))).code).toBe(
				"otherCheck",
			);
		});

		it("takes an account that filled the verifier's failed check", async () => {
			const biome = check();
			const failed = { name: "verifier", status: "failed", reason: "no route" } as const;
			const batch = await RelayBatch.read(
				await artefact(...accounted([biome], { checks: ["static.biome", "verifier"], filled: [failed] })),
				writer,
			);
			expect(batch.records).toHaveLength(3);
		});

		it("takes a verification's claims of a check the tier gives", async () => {
			const biome = check();
			const batch = await RelayBatch.read(
				await artefact(...accounted([biome, verification("static.biome")])),
				writer,
			);
			expect(batch.records).toHaveLength(4);
		});
	});

	describe("refuses an entry the store's tree never holds", () => {
		const slot = "0".repeat(64);
		const id = "1".repeat(64);
		const at = `changesets/${changeset}`;
		it.each([
			["a slot whose name has a prefix", `${at}/check/x${slot}/${id}.json`],
			["a slot whose name has a suffix", `${at}/check/${slot}x/${id}.json`],
			["a file whose name has a prefix", `${at}/check/${slot}/x${id}.json`],
			["a file whose name has a suffix", `${at}/check/${slot}/${id}.jsonx`],
			["a file in a kind folder named with a dot", `${at}/.check/${slot}/${id}.json`],
			["a file where a kind folder goes", `${at}/check`],
			["a file named for a slot where a slot folder goes", `${at}/check/${slot}`],
			["a file where the changeset's folder goes", at],
			["a file in tmp", `tmp/${id}.json`],
			["a folder beside changesets", `other/${id}.json`],
		])("%s", async (_, path) => {
			const directory = await artefact();
			await plant(directory, path, "x");
			const found = await refusal(RelayBatch.read(directory, fork));
			expect(found.code).toBe("strayEntry");
		});
	});

	it("refuses a root it cannot list as unreadable", async () => {
		const found = await refusal(RelayBatch.read(join(await scratch(), "missing"), fork));
		expect(found.code).toBe("unreadable");
	});

	it("refuses a writer's empty batch as holding no round", async () => {
		const found = await refusal(RelayBatch.read(await artefact(), writer));
		expect([found.code, found.file]).toEqual(["roundCount", "an entry not named for a record ID"]);
	});

	it("names the first record of a batch with no round", async () => {
		const biome = check();
		const found = await refusal(RelayBatch.read(await artefact(biome), writer));
		expect([found.code, found.file]).toEqual(["roundCount", `${biome.id}.json`]);
	});

	it("names one of a batch's two rounds", async () => {
		const biome = check();
		const tsc = check("static.tsc");
		const rounds = [records().round([biome], undefined, [], []), records().round([biome, tsc], undefined, [], [])];
		const found = await refusal(RelayBatch.read(await artefact(biome, tsc, ...rounds), wide));
		expect(found.code).toBe("roundCount");
		expect(rounds.map((round) => `${round.id}.json`)).toContain(found.file);
	});

	it("refuses a record keyed by its round's ID that is not the round's telemetry", async () => {
		const written = accounted([check()]);
		const round = written[2]!;
		const stray = records().verification(round.id, { shown: [], claims: [], dismissals: [], outcomes: [] });
		const found = await refusal(RelayBatch.read(await artefact(...written, stray), writer));
		expect([found.code, found.file]).toEqual(["unnamedRecord", `${stray.id}.json`]);
	});

	it.each([
		[
			"bytes that are not UTF-8, before it reads them as a record",
			(bytes: string) => Buffer.concat([Buffer.from(bytes), Buffer.from([0xff])]),
			undefined,
		],
		["a byte order mark, which no record holds", (bytes: string) => `\uFEFF${bytes}`, "invalidRecord"],
	])("refuses a record file that starts or ends with %s", async (_, change, recordCode) => {
		const biome = check();
		const directory = await artefact();
		await plant(directory, biome.path, change(biome.bytes));
		const found = await refusal(RelayBatch.read(directory, fork));
		expect([found.code, found.recordCode]).toEqual(["invalidRecord", recordCode]);
	});
});
