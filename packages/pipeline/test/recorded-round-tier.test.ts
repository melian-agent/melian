import { rmSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type AccountPayloadV4,
	Changeset,
	type CheckRecord,
	DirectoryRecordStore,
	defaultConfig,
	everyRecordCounts,
	LevelBand,
	type MelianConfig,
	type RepositorySource,
	Revision,
	reviewPayloads,
	type SharedRecord,
	TierAccount,
	type TierLenses,
	type Verdict,
} from "@melian-agent/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configsFor } from "../src/configurations.ts";
import { RelayBatch, RelayRefusal } from "../src/record-relay.ts";
import { RecordedRound, type RecordedRoundContext } from "../src/recorded-round.ts";
import { ReviewRecords } from "../src/review-records.ts";
import { verifierVersion } from "../src/verification-instructions.ts";
import { baseAndHead, isolatedGitEnv, lines } from "./fixtures/repo.ts";

// Issue #810: a reader that decides a round from its records allows only the skips its own tier account gives, and
// answers as the relay does.

const worktree: RepositorySource = { kind: "worktree" };
const request = "d".repeat(64);
const noLenses: TierLenses = { loaded: [], selected: [] };
let repo: string;
let changeset: Changeset;
let fingerprint: string;
const directories: string[] = [];

beforeEach(async () => {
	for (const [key, value] of Object.entries(isolatedGitEnv)) vi.stubEnv(key, value);
	repo = baseAndHead({ "src/a.ts": lines("export const a = 1;") }, { "src/a.ts": lines("export const a = 2;") });
	changeset = await Changeset.resolve(repo, "main...feature");
	fingerprint = (await configsFor(repo, worktree, [])).fingerprint;
});

afterEach(async () => {
	vi.unstubAllEnvs();
	rmSync(repo, { recursive: true, force: true });
	for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true });
});

const tierOf = (checks: string[], lenses = noLenses, config: Partial<MelianConfig> = {}, tier = "relay") =>
	TierAccount.of({ ...defaultConfig, tiers: { relay: checks }, ...config }, tier, lenses);

const records = () => ReviewRecords.of(changeset.id, changeset.revision);
const ran = (name: string) =>
	records().check(request, { name, status: "ran", version: "2.0.0", findings: 0, notes: [] }, []);
const mutation = (cause: "timeout" | "noProductionLines") =>
	records().check(request, { name: "static.mutation", status: "skipped", reason: "skipped", cause }, []);

type Claim = {
	checks?: string[];
	allowSkip?: string[];
	filled?: (CheckRecord & { status: "skipped" | "failed" })[];
	basis?: AccountPayloadV4["basis"];
};

// A round as a review writes it: the records its account counts, the account, and the round that reads them.
function accounted(counted: SharedRecord[], claim: Claim = {}): SharedRecord[] {
	const made = records().account({
		basis: claim.basis ?? null,
		checks: claim.checks ?? ["static.mutation"],
		records: counted,
		filled: claim.filled ?? [],
		allowSkip: claim.allowSkip ?? [],
		producers: [],
		resolutionPolicy: fingerprint,
	});
	return [...counted, made, records().round([...counted, made], undefined, [], [])];
}

const roundOf = (written: readonly SharedRecord[]) => written.find((record) => record.kind === "round")!.id;

function decide(
	written: readonly SharedRecord[],
	tier: TierAccount,
	policy: RepositorySource = worktree,
	envelopes = written.map((record) => record.toJSON()),
	covered?: RecordedRoundContext["covered"],
): Promise<Verdict> {
	return RecordedRound.of(envelopes, roundOf(written), everyRecordCounts).verdict({
		revision: changeset.revision,
		config: defaultConfig,
		repoRoot: repo,
		policy,
		tier,
		...(covered === undefined ? {} : { covered }),
	});
}

// The `records` check's reason, which a refusal of the round's records writes.
const recordsReason = (verdict: Verdict) =>
	[...(verdict.ran ?? []), ...verdict.notRun].find((check) => check.name === "records")?.reason;

const differs = (written: readonly SharedRecord[], code: string, under = "this checkout's policy") =>
	`round ${roundOf(written)} has an account that differs from what the tier of ${under} and the round's own records give (${code})`;

async function expectRefused(written: readonly SharedRecord[], tier: TierAccount, code: string) {
	const verdict = await decide(written, tier);
	expect([verdict.status, recordsReason(verdict)]).toEqual(["not-reviewed", differs(written, code)]);
}

// An honest account reads as its round's own checks decide, with no refusal of its records.
async function expectPassed(written: readonly SharedRecord[], tier: TierAccount, status = "passed") {
	const verdict = await decide(written, tier);
	expect([verdict.status, recordsReason(verdict)]).toEqual([status, undefined]);
}

// The relay's answer for the same records under the same tier: its refusal's code and the tier's, or none.
async function relayed(written: readonly SharedRecord[], tier: TierAccount): Promise<string[]> {
	const directory = await mkdtemp(join(tmpdir(), "melian-recorded-tier-"));
	directories.push(directory);
	const store = await DirectoryRecordStore.open(directory, reviewPayloads);
	await store.add(written.map((record) => record.toJSON()));
	await store.close();
	return RelayBatch.read(directory, {
		changeset: changeset.id,
		revision: Revision.key(changeset.revision),
		fork: false,
		tier,
		handedOver: [],
		base: changeset.revision.base,
	}).then(
		() => [],
		(error: unknown) => {
			if (!(error instanceof RelayRefusal)) throw error;
			return error.recordCode === undefined ? [error.code] : [error.code, error.recordCode];
		},
	);
}

// Correctness covers the change. Its band's floor decides whether triage may skip it.
const correctnessTier = (floor: "skip" | undefined) =>
	tierOf(["lens.correctness"], {
		loaded: ["correctness"],
		selected: [
			{ name: "correctness", covers: ["src/a.ts"], band: LevelBand.of(floor === undefined ? undefined : { floor }) },
		],
	});
const triaged = (chosen: string, key = request) =>
	records().triage(key, {
		decision: {
			questionSet: { name: "lenses", version: "1" },
			decider: "recorded",
			calibrated: false,
			answers: [{ question: "correctness", distribution: { [chosen]: 1 }, chosen }],
		},
		inputCut: false,
	});
const triageSkip = (written: SharedRecord[] = [triaged("skip")]) =>
	accounted(written, {
		checks: ["lens.correctness"],
		allowSkip: ["lens.correctness"],
		filled: [{ name: "lens.correctness", status: "skipped", reason: "triage chose skip", cause: "triage" }],
	});

// Each case: the forged round, its honest control that differs only in the account, the tier, and the refusal code.
const caseNames = [
	"allows a skip the tier does not give",
	"drops a skip the tier gives",
	"drops the skip of a decision question no provider asks",
	"names no check",
	"names the verifier's check with no record of it",
	"names a check it holds no record for",
];
const cases = (): [string, SharedRecord[], SharedRecord[], TierAccount, string, string?][] => {
	const timedOut = mutation("timeout");
	const leave = mutation("noProductionLines");
	const biome = ran("static.biome");
	const verified = records().verification("f".repeat(64), {
		shown: [],
		claims: [],
		dismissals: [],
		outcomes: [],
		check: { name: "verifier", status: "ran", version: verifierVersion },
	});
	return [
		// Case 1.
		[
			"allows a skip the tier does not give",
			accounted([timedOut], { allowSkip: ["static.mutation"] }),
			accounted([timedOut]),
			tierOf(["static.mutation"]),
			"otherSkips",
			// A timed-out mutation check is a skip no tier allows, so the honest round is not reviewed by its check.
			"not-reviewed",
		],
		// Case 2.
		[
			"drops a skip the tier gives",
			accounted([leave]),
			accounted([leave], { allowSkip: ["static.mutation"] }),
			tierOf(["static.mutation"]),
			"otherSkips",
		],
		[
			"drops the skip of a decision question no provider asks",
			accounted([], {
				checks: ["decisions.fast"],
				filled: [{ name: "decisions.fast", status: "skipped", reason: "no decision provider is configured" }],
			}),
			accounted([], {
				checks: ["decisions.fast"],
				allowSkip: ["decisions.fast"],
				filled: [{ name: "decisions.fast", status: "skipped", reason: "no decision provider is configured" }],
			}),
			tierOf(["decisions.fast"]),
			"otherSkips",
		],
		// Case 3.
		[
			"names no check",
			accounted([leave], { checks: [], allowSkip: ["static.mutation"] }),
			accounted([leave], { allowSkip: ["static.mutation"] }),
			tierOf(["static.mutation"]),
			"otherChecks",
		],
		[
			"names the verifier's check with no record of it",
			accounted([leave], { checks: ["static.mutation", "verifier"], allowSkip: ["static.mutation"] }),
			accounted([leave, verified], { checks: ["static.mutation", "verifier"], allowSkip: ["static.mutation"] }),
			tierOf(["static.mutation"]),
			"missingRecord",
		],
		// Case 4.
		[
			"names a check it holds no record for",
			accounted([biome], { checks: ["static.biome", "static.tsc"] }),
			accounted([biome, ran("static.tsc")], { checks: ["static.biome", "static.tsc"] }),
			tierOf(["static.biome", "static.tsc"]),
			"missingRecord",
		],
	];
};

describe("RecordedRound.verdict checks the account against its tier", () => {
	it("reads a round whose account lets a timed-out mutation check skip as not reviewed", async () => {
		const verdict = await decide(
			accounted([mutation("timeout")], { allowSkip: ["static.mutation"] }),
			tierOf(["static.mutation"]),
		);
		expect(verdict.status).toBe("not-reviewed");
		expect(recordsReason(verdict)).toContain("otherSkips");
	});

	it("passes the same round when the record's cause gives the skip", async () => {
		const verdict = await decide(
			accounted([mutation("noProductionLines")], { allowSkip: ["static.mutation"] }),
			tierOf(["static.mutation"]),
		);
		expect(verdict.status).toBe("passed");
	});

	it.each(caseNames)("reads a round whose account %s as not reviewed", async (name) => {
		const [, forged, honest, tier, code, status] = cases().find(([each]) => each === name)!;
		await expectRefused(forged, tier, code);
		await expectPassed(honest, tier, status);
	});

	it("reads a round whose account names a check the tier does not as not reviewed", async () => {
		const tier = tierOf(["static.mutation"]);
		const leave = mutation("noProductionLines");
		const tsc = ran("static.tsc");
		await expectRefused(
			accounted([leave, tsc], { checks: ["static.mutation", "static.tsc"], allowSkip: ["static.mutation"] }),
			tier,
			"otherChecks",
		);
		await expectPassed(accounted([leave], { allowSkip: ["static.mutation"] }), tier);
	});

	// Case 7: triage may skip a lens only when its band's floor is skip.
	it("reads a round whose account allows triage a skip the lens's floor does not as not reviewed", async () => {
		await expectRefused(triageSkip(), correctnessTier(undefined), "otherSkips");
		await expectPassed(triageSkip(), correctnessTier("skip"));
	});

	// Case 9: the readers agree only under one policy commit, since no record names the writer's.
	it("decides the same records by the tier it reads", async () => {
		const honest = accounted([mutation("noProductionLines")], { allowSkip: ["static.mutation"] });
		await expectPassed(honest, tierOf(["static.mutation"]));
		await expectRefused(honest, tierOf(["static.mutation", "static.tsc"]), "otherChecks");
	});

	// Case 10.
	it("reads a round a review decided at another tier than the pull request's stage as not reviewed", async () => {
		const tiers = { quick: ["static.mutation"], full: ["static.mutation", "static.biome"] };
		const config = { ...defaultConfig, tiers };
		const quick = accounted([mutation("noProductionLines")], { allowSkip: ["static.mutation"] });
		const stage = config.stages["pull-request"] ?? "full";
		expect(stage).toBe("full");
		await expectRefused(quick, TierAccount.of(config, stage, noLenses), "otherChecks");
		await expectPassed(quick, TierAccount.of(config, "quick", noLenses));
	});

	it("names the policy commit it read when it refuses under a revision", async () => {
		const policy = { kind: "revision", commit: changeset.revision.base } as const;
		expect((await configsFor(repo, policy, [])).fingerprint).toBe(fingerprint);
		const forged = accounted([mutation("timeout")], { allowSkip: ["static.mutation"] });
		const verdict = await decide(forged, tierOf(["static.mutation"]), policy);
		expect([verdict.status, recordsReason(verdict)]).toEqual([
			"not-reviewed",
			differs(forged, "otherSkips", `the policy at ${changeset.revision.base}`),
		]);
	});

	// The refusal admits only an account whose skips equal the tier's as a set, so adjudication cannot tell whose list it reads.
	it("passes a round whose account's skips match its tier's, the configuration's included", async () => {
		const tier = tierOf(["static.mutation"], noLenses, { checks: { ...defaultConfig.checks, allowSkip: ["x"] } });
		const verdict = await decide(
			accounted([mutation("noProductionLines")], { allowSkip: ["x", "static.mutation"] }),
			tier,
		);
		expect(verdict.status).toBe("passed");
	});
});

describe("every record reader's two answers", () => {
	// Case 5.
	it.each([
		["forged", () => accounted([mutation("timeout")], { allowSkip: ["static.mutation"] })],
		["honest", () => accounted([mutation("noProductionLines")], { allowSkip: ["static.mutation"] })],
	])("gives one answer for a %s round in both arrival orders", async (_, written) => {
		const records = written();
		const tier = tierOf(["static.mutation"]);
		const envelopes = records.map((record) => record.toJSON());
		const forward = await decide(records, tier, worktree, envelopes);
		const backward = await decide(records, tier, worktree, [...envelopes].reverse());
		expect(backward.renderJson()).toBe(forward.renderJson());
	});

	it("refuses a round that counts two triage decisions, in both orders, as the relay does", async () => {
		const written = triageSkip([triaged("skip"), triaged("careful", "e".repeat(64))]);
		const tier = correctnessTier("skip");
		const envelopes = written.map((record) => record.toJSON());
		const reason = `round ${roundOf(written)} counts two triage decisions, and a review decides triage once a round`;
		for (const order of [envelopes, [...envelopes].reverse()]) {
			const verdict = await decide(written, tier, worktree, order);
			expect([verdict.status, recordsReason(verdict)]).toEqual(["not-reviewed", reason]);
		}
		expect(await relayed(written, tier)).toEqual(["triageCount"]);
		// The control: one decision, and both readers take it.
		expect(await relayed(triageSkip(), tier)).toEqual([]);
		await expectPassed(triageSkip(), tier);
	});

	// A store holds many rounds, each with its own triage decision; a round counts only the decision its account names.
	it("decides each round in a set of two by its own triage decision, in both orders", async () => {
		const skipped = triageSkip();
		const careful = accounted([triaged("careful", "e".repeat(64))], {
			checks: ["lens.correctness"],
			filled: [{ name: "lens.correctness", status: "failed", reason: "the model failed" }],
		});
		const tier = correctnessTier("skip");
		const both = [...skipped, ...careful].map((record) => record.toJSON());
		for (const round of [skipped, careful]) {
			const alone = await decide(round, tier);
			expect(recordsReason(alone)).toBeUndefined();
			for (const order of [both, [...both].reverse()])
				expect((await decide(round, tier, worktree, order)).renderJson()).toBe(alone.renderJson());
		}
		expect((await decide(skipped, tier)).status).toBe("passed");
	});

	// Case 6: nothing is cached today; this holds a later cache to the answer the records give.
	it("gives the same answer rebuilt after derived state is deleted", async () => {
		const written = accounted([mutation("noProductionLines")], { allowSkip: ["static.mutation"] });
		const envelopes = written.map((record) => record.toJSON());
		const first = await decide(written, tierOf(["static.mutation"]), worktree, envelopes);
		const again = await decide(written, tierOf(["static.mutation"]), worktree, structuredClone(envelopes));
		expect(first.status).toBe("passed");
		expect(again.renderJson()).toBe(first.renderJson());
	});
});

// Case 8.
describe("both readers of a round", () => {
	it.each(caseNames)("give one answer when its account %s", async (name) => {
		const [, forged, honest, tier, code, status] = cases().find(([each]) => each === name)!;
		expect(await relayed(forged, tier)).toEqual(["tierAccount", code]);
		await expectRefused(forged, tier, code);
		expect(await relayed(honest, tier)).toEqual([]);
		await expectPassed(honest, tier, status);
	});

	it("give one answer when triage's skip has no leave", async () => {
		expect(await relayed(triageSkip(), correctnessTier(undefined))).toEqual(["tierAccount", "otherSkips"]);
		expect(await relayed(triageSkip(), correctnessTier("skip"))).toEqual([]);
	});

	// The relay closes every check name a record gives to the tier; the reader's account check reaches the same place.
	it("refuse a check outside the tier, the relay by the record and the reader by the account", async () => {
		const tier = tierOf(["static.mutation"]);
		const written = accounted([mutation("noProductionLines"), ran("static.tsc")], {
			checks: ["static.mutation", "static.tsc"],
			allowSkip: ["static.mutation"],
		});
		expect(await relayed(written, tier)).toEqual(["otherCheck"]);
		await expectRefused(written, tier, "otherChecks");
	});
});

// The owed-only round decision's policy commit section: a reader decides a skip as covered only from the answer the
// store's state at the account's basis gives, read by the reader's own store.
describe("a lens skipped as covered", () => {
	const basis = { policy: "c".repeat(40), store: { git: "e".repeat(40) } } as const;
	const skipping = (stated: AccountPayloadV4["basis"], counted: SharedRecord[] = []) =>
		accounted(counted, {
			checks: ["lens.correctness"],
			allowSkip: ["lens.correctness"],
			filled: [{ name: "lens.correctness", status: "skipped", reason: "owes nothing", cause: "covered" }],
			basis: stated,
		});
	const asked: unknown[] = [];
	const answering =
		(covered: readonly string[] | undefined): RecordedRoundContext["covered"] =>
		async (stated) => {
			asked.push(stated);
			return covered;
		};
	afterEach(() => {
		asked.length = 0;
	});
	const reason = (written: readonly SharedRecord[], why: string) => `round ${roundOf(written)} ${why}`;
	const decideWith = (written: readonly SharedRecord[], covered?: RecordedRoundContext["covered"]) =>
		decide(written, correctnessTier(undefined), worktree, undefined, covered);

	it("passes a skip the store's answer at its basis backs, asking about that basis", async () => {
		const written = skipping(basis);
		const verdict = await decideWith(written, answering(["correctness"]));
		expect([verdict.status, recordsReason(verdict), asked]).toEqual(["passed", undefined, [basis]]);
	});

	it("reads a skip the store's answer does not back as its account differing", async () => {
		const written = skipping(basis);
		const verdict = await decideWith(written, answering([]));
		expect([verdict.status, recordsReason(verdict)]).toEqual(["not-reviewed", differs(written, "otherSkips")]);
	});

	it("reads a skip whose basis its store cannot read not reviewed", async () => {
		const written = skipping(basis);
		const verdict = await decideWith(written, answering(undefined));
		expect([verdict.status, recordsReason(verdict)]).toEqual([
			"not-reviewed",
			reason(written, "skips a lens as covered on a store state this reader cannot read"),
		]);
	});

	it.each([
		["names no basis", null, answering(["correctness"])],
		["is read by a reader with no store", basis, undefined],
	])("reads a skip whose account %s not reviewed, asking nothing", async (_, stated, covered) => {
		const written = skipping(stated);
		const verdict = await decideWith(written, covered);
		expect([verdict.status, recordsReason(verdict), asked]).toEqual([
			"not-reviewed",
			reason(written, "skips a lens as covered with no store state behind the skip"),
			[],
		]);
	});

	it("reads a round holding a lens record of a lens it skips as covered not reviewed, asking nothing", async () => {
		const lens = records().lens(
			{ name: "correctness", version: "0123456789ab", level: "careful", request, probe: false },
			{ status: "unanswered", reason: "no reply" },
			[],
			{ name: "lens.correctness", status: "ran", version: "0123456789ab", level: "careful" },
		);
		const written = skipping(basis, [lens]);
		const verdict = await decideWith(written, answering(["correctness"]));
		expect([verdict.status, recordsReason(verdict), asked]).toEqual([
			"not-reviewed",
			reason(written, "holds a lens record of lens.correctness, which it skips as covered"),
			[],
		]);
	});

	it("reads a round with no skip as covered as before, whatever its basis, asking nothing", async () => {
		const written = accounted([triaged("skip")], {
			checks: ["lens.correctness"],
			allowSkip: ["lens.correctness"],
			filled: [{ name: "lens.correctness", status: "skipped", reason: "triage chose skip", cause: "triage" }],
			basis: { policy: basis.policy, store: { dir: [] } },
		});
		const verdict = await decide(written, correctnessTier("skip"), worktree, undefined, answering(undefined));
		expect([verdict.status, recordsReason(verdict), asked]).toEqual(["passed", undefined, []]);
	});
});
