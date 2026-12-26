import { createHash } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
	type AccountPayloadV4,
	Changeset,
	canonicalHash,
	canonicalJson,
	Finding,
	Lens,
	loadConfig,
	type RecordEnvelope,
	RecordError,
	type RecordJson,
	Revision,
	reviewPayloads,
	SharedRecord,
	Standards,
	type StoredFinding,
	snippetHash,
} from "@melian-agent/core";
import { ChangeLenses, FilePolicies } from "@melian-agent/pipeline";
import { GitRecordStore } from "@melian-agent/state-git";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configsFor } from "../../pipeline/src/configurations.ts";
import { TreePairs } from "../../pipeline/src/file-coverage.ts";
import { diffRowsDigest, reviewFiles } from "../../pipeline/src/lens-tools.ts";
import { ReviewRecords } from "../../pipeline/src/review-records.ts";
import { verifierVersion } from "../../pipeline/src/verification-instructions.ts";
import { commit, createRepository, gitIn, removeRepository } from "../../pipeline/test/fixtures/repo.ts";
import type { Io } from "../src/commands.ts";
import { main } from "../src/main.ts";
import { stateDirectory } from "../src/repository.ts";

// Issue #877: `melian findings --records git:<remote>` reads a round whose account names a melian/state commit at it.

const policy =
	"tiers:\n  full: [lens.correctness]\nmodels:\n  medium: { model: fake/medium }\n  heavy: { model: fake/heavy }\ntrust:\n  writers: true\n";

let repo: string;
let remote: string;
let changeset: Changeset;
let io: Io & {
	stdout: ReturnType<typeof vi.fn<(text: string) => void>>;
	stderr: ReturnType<typeof vi.fn<(text: string) => void>>;
};

beforeEach(async () => {
	repo = createRepository();
	// The base branch was once at a commit whose policy runs no lens, and at one whose policy does not load.
	commit(repo, { "melian.yaml": policy.replace("[lens.correctness]", "[]"), "a.ts": "a\n", "b.ts": "b\n" });
	commit(repo, { "melian.yaml": "tiers: [\n" });
	commit(repo, { "melian.yaml": policy });
	gitIn(repo, "checkout", "--quiet", "-b", "feature");
	commit(repo, { "a.ts": "a2\n", "b.ts": "b2\n" });
	remote = join(repo, "remote.git");
	gitIn(repo, "init", "--quiet", "--bare", remote);
	// Newer git detaches automatic maintenance after a push, which can still be writing into the remote as it is removed.
	gitIn(repo, "--git-dir", remote, "config", "maintenance.auto", "false");
	gitIn(repo, "remote", "add", "shared", remote);
	changeset = await Changeset.resolve(repo, "main...feature");
	io = {
		cwd: repo,
		env: { XDG_CONFIG_HOME: join(repo, "config"), PI_CODING_AGENT_DIR: join(repo, "pi") },
		color: false,
		stdout: vi.fn<(text: string) => void>(),
		stderr: vi.fn<(text: string) => void>(),
	};
});

afterEach(() => {
	vi.restoreAllMocks();
	removeRepository(repo);
});

const records = () => ReviewRecords.of(changeset.id, changeset.revision);
const basePolicy = () => ({ kind: "revision", commit: changeset.revision.base }) as const;

// Adds `written` to the remote's melian/state, one batch each, as relays would, and returns the tip.
async function share(...batches: readonly SharedRecord[][]): Promise<string> {
	const store = await GitRecordStore.open({ directory: join(repo, "writer"), remote, payloads: reviewPayloads });
	try {
		for (const batch of batches) await store.add(batch.map((record) => record.toJSON()));
	} finally {
		await store.close();
	}
	return gitIn(repo, "--git-dir", remote, "rev-parse", "refs/heads/melian/state");
}

// Every record of the changeset the remote's melian/state holds now.
async function held(): Promise<RecordEnvelope[]> {
	const store = await GitRecordStore.open({ directory: join(repo, "reader"), remote, payloads: reviewPayloads });
	try {
		return [...(await store.read(changeset.id)).records];
	} finally {
		await store.close();
	}
}

// A P1 correctness finding on `file`, from the built-in lens the base's policy loads.
async function sighting(file: string): Promise<StoredFinding> {
	const lens = (await Lens.load(repo, basePolicy(), [file])).find(({ name }) => name === "correctness")!;
	return Finding.create({
		rule: "wrong-result",
		message: "Wrong result",
		file,
		startLine: 1,
		snippet: `${file[0]}2`,
		occurrence: 0,
		severity: "P1",
		cause: "introduced",
		source: { check: "lens.correctness", version: `${lens.version}@careful` },
		failureScenario: "It returns the wrong result.",
		explanation: { what: "Wrong", whyHere: "Here", whatToDo: "Fix it" },
	}).toJSON();
}

// A full round: a careful correctness run that read `key` whole under the policy the reader reads, with `found` sighted
// and confirmed when given, and its round, as an earlier review writes them.
async function earlier(
	keys: readonly string[],
	found?: StoredFinding | readonly StoredFinding[],
	outcome: "confirmed" | "refuted" = "confirmed",
): Promise<SharedRecord[]> {
	const sighted = found === undefined ? [] : [found].flat();
	const source = basePolicy();
	const { revision } = changeset;
	const { config } = await loadConfig(repo, source, ".");
	const lenses = await Lens.load(repo, source, revision.paths());
	const policies = await FilePolicies.read({
		changeset,
		policy: source,
		lenses: await ChangeLenses.read({ changeset, lenses, config, tier: "full", policy: source, floor: "careful" }),
		config,
		standards: await Standards.load(repo, source, revision.paths()),
		floor: "careful",
	});
	const pairs = await TreePairs.ofChange(changeset);
	const lens = policies.lenses(keys[0]!).find(({ name }) => name === "correctness")!;
	const run = records().lens(
		{
			name: lens.name,
			version: lens.version,
			level: "careful",
			request: createHash("sha256").update(keys.join(" ")).digest("hex"),
			probe: false,
		},
		{ status: "done", model: "fake/heavy" },
		sighted.map((finding) => ({ finding, cited: [pairs.entries(finding.properties.path)] })),
		{
			name: "lens.correctness",
			status: "ran",
			version: lens.version,
			level: "careful",
			lineage: { model: "fake/heavy", by: "melian.yaml", outside: false },
		},
		{
			coverageVersion: 1,
			mergeBases: 1,
			shown: keys.map((key) => ({
				...pairs.entries(key),
				rows: diffRowsDigest(reviewFiles(revision.files).find(({ path }) => path === key)!),
				whole: true,
				policy: policies.digest(key, lens)!.value,
			})),
		},
	);
	const judged =
		sighted.length === 0
			? []
			: [
					records().verification("9".repeat(64), {
						shown: [run],
						claims: sighted.map((each) => ({
							id: each.properties.id,
							source: each.properties.source,
							verification: {
								verdict: outcome,
								reason: "Read it.",
								executor: "llm" as const,
								model: "fake/heavy",
								version: verifierVersion,
							},
							cited: [pairs.entries(each.properties.path)],
						})),
						dismissals: [],
						outcomes: [],
					}),
				];
	return [run, ...judged, records().round([run, ...judged], undefined, [], [])];
}

// A round that skips correctness as covered and names `basis`, decided under the base's policy over `resolves`.
async function skipping(basis: AccountPayloadV4["basis"], resolves: readonly StoredFinding[] = []) {
	const account = records().account({
		basis,
		checks: ["lens.correctness"],
		records: [],
		filled: [{ name: "lens.correctness", status: "skipped", reason: "owes nothing", cause: "covered" }],
		allowSkip: ["lens.correctness"],
		producers: [],
		resolutionPolicy: (
			await configsFor(
				repo,
				basePolicy(),
				resolves.map((each) => Finding.from(each)),
			)
		).fingerprint,
	});
	return [account, records().round([account], undefined, [], [])];
}

// The maintainer's dismissal of `found`, naming each report of it a round of melian/state holds.
async function dismissal(found: StoredFinding, fields: { at?: string; by?: string } = {}): Promise<SharedRecord> {
	const store = (await held()).map((each) => SharedRecord.parseEnvelope(each));
	const finding = canonicalHash(found);
	const sightings = store.flatMap((round) =>
		(round.manifest()?.read ?? []).flatMap(({ id }) => {
			const run = store.find((each) => each.id === id && each.kind === "lens");
			const reports = (run?.payload as { sightings: { finding: RecordJson }[] } | undefined)?.sightings ?? [];
			return reports.some((each) => canonicalHash(each.finding) === finding)
				? [{ round: round.id, record: id, finding }]
				: [];
		}),
	);
	return SharedRecord.parse(
		{
			v: 1,
			changeset: changeset.id,
			kind: "dismissal",
			key: found.properties.id,
			payload: {
				v: 3,
				by: fields.by ?? "maintainer",
				reason: "Handled.",
				at: fields.at ?? "2026-12-21T00:00:00.000Z",
				kind: "false-positive",
				mitigatedBy: null,
				revision: Revision.key(changeset.revision),
				sightings: sightings.sort((a, b) => (canonicalJson(a) < canonicalJson(b) ? -1 : 1)),
			},
		},
		reviewPayloads,
	);
}

// The dismissal of `found` as an earlier Melian shared one, a copy of what it dismissed.
async function copied(found: StoredFinding, reason = "Handled."): Promise<SharedRecord> {
	return records().made(
		{
			finding: found.properties.id,
			by: "maintainer",
			reason,
			at: "2026-12-21T00:00:00.000Z",
			severity: "P1",
			sighting: { revision: Revision.key(changeset.revision), finding: found },
			rounds: [],
			trigger: { hash: snippetHash(""), proof: [] },
		},
		await held(),
	);
}

type Decided = {
	round: string;
	read: { repository?: string | null; at: string | null; basis: string | null; dismissals: string[] };
	verdict: { status: string; blocking: boolean; notRun: { name: string; reason?: string }[] };
};

// What `melian findings` prints for `round` from the remote, with the head elsewhere, so policy is read from the base.
async function findingsOf(round: string, json = true): Promise<Decided> {
	gitIn(repo, "checkout", "--quiet", "--detach", "main");
	io.stdout.mockClear();
	expect(await main(["findings", "main...feature", "--records", "git:shared", ...(json ? ["--json"] : [])], io)).toBe(
		0,
	);
	const printed = io.stdout.mock.calls.map(([text]) => text).join("");
	return (JSON.parse(printed) as Decided[]).find((each) => each.round === round)!;
}

const roundId = (batch: readonly SharedRecord[]) => batch.find((record) => record.kind === "round")!.id;
const refusal = (decided: Decided) => decided.verdict.notRun.find(({ name }) => name === "records")?.reason;

describe("melian findings --records git:<remote>, for a round with a basis", { timeout: 60_000 }, () => {
	it("decides a skip as covered that the records at its basis back, and names what it read", async () => {
		const first = await earlier(["a.ts", "b.ts"]);
		const basis = await share(first);
		const round = await skipping({ policy: changeset.revision.base, store: { git: basis } });
		const tip = await share(round);

		const decided = await findingsOf(roundId(round));

		expect([decided.verdict.status, refusal(decided)]).toEqual(["passed", undefined]);
		expect(decided.read).toEqual({ repository: null, at: tip, basis, dismissals: [] });
		// The earlier round names no basis, yet melian/state is still the commit its records were read at.
		expect((await findingsOf(roundId(first))).read).toEqual({
			repository: null,
			at: tip,
			basis: null,
			dismissals: [],
		});
	});

	it("prints what each round was read at above its verdict, its basis only when it names one", async () => {
		const first = await earlier(["a.ts", "b.ts"]);
		const basis = await share(first);
		const round = await skipping({ policy: changeset.revision.base, store: { git: basis } });
		const tip = await share(round);
		gitIn(repo, "checkout", "--quiet", "--detach", "main");

		expect(await main(["findings", "main...feature", "--records", "git:shared"], io)).toBe(0);

		const printed = io.stdout.mock.calls.map(([text]) => text).join("");
		expect(printed).toContain(
			`Round ${roundId(round)}\nread at melian/state ${tip}; basis ${basis}; dismissals applied: none\n`,
		);
		expect(printed).toContain(`Round ${roundId(first)}\nread at melian/state ${tip}; dismissals applied: none\n`);
	});

	it("names the repository it read beside each verdict, and nothing else of its URL", async () => {
		const round = await earlier(["a.ts", "b.ts"]);
		const tip = await share(round);
		// git reads the local remote under the URL of a GitHub one that holds a credential.
		const url = "https://user:canary-token@github.com/Acme/App.git";
		const open = GitRecordStore.open;
		vi.spyOn(GitRecordStore, "open").mockImplementation((options) =>
			open.call(GitRecordStore, { ...options, remote }),
		);
		gitIn(repo, "remote", "set-url", "shared", url);

		expect((await findingsOf(roundId(round))).read).toEqual({
			repository: "acme/app",
			at: tip,
			basis: null,
			dismissals: [],
		});
		io.stdout.mockClear();
		expect(await main(["findings", "main...feature", "--records", "git:shared"], io)).toBe(0);
		const printed = [...io.stdout.mock.calls, ...io.stderr.mock.calls].map(([text]) => text).join("");
		expect(printed).toContain(`Round ${roundId(round)}\nread acme/app at melian/state ${tip};`);
		expect(printed).not.toContain("canary");
	});

	it("reads a round whose basis still owes a file not reviewed", async () => {
		const basis = await share(await earlier(["a.ts"]));
		const round = await skipping({ policy: changeset.revision.base, store: { git: basis } });
		await share(round);

		const decided = await findingsOf(roundId(round));

		expect([decided.verdict.status, refusal(decided)]).toEqual([
			"not-reviewed",
			`round ${roundId(round)} at its basis ${basis} still owes b.ts to lens.correctness (noRecord)`,
		]);
	});

	it("reads a round whose basis is not on melian/state's history not reviewed", async () => {
		await share(await earlier(["a.ts", "b.ts"]));
		const round = await skipping({ policy: changeset.revision.base, store: { git: "e".repeat(40) } });
		const tip = await share(round);

		const decided = await findingsOf(roundId(round));

		expect([decided.verdict.status, refusal(decided), decided.read]).toEqual([
			"not-reviewed",
			`round ${roundId(round)} names melian/state ${"e".repeat(40)} as its basis, which is not the tip ${tip} or an ancestor of it`,
			{ repository: null, at: tip, basis: "e".repeat(40), dismissals: [] },
		]);
	});

	it("fails a round on an earlier confirmed P1 on a file it owed nothing, until a later dismissal clears it", async () => {
		const found = await sighting("b.ts");
		const basis = await share(await earlier(["a.ts", "b.ts"], found));
		const round = await skipping({ policy: changeset.revision.base, store: { git: basis } }, [found]);
		const before = await share(round);

		const blocked = await findingsOf(roundId(round));
		expect([blocked.verdict.status, blocked.verdict.blocking, blocked.read]).toEqual([
			"findings",
			true,
			{ repository: null, at: before, basis, dismissals: [] },
		]);

		const dismissed = await dismissal(found);
		const after = await share([dismissed]);

		const cleared = await findingsOf(roundId(round));
		expect([cleared.verdict.status, cleared.verdict.blocking, cleared.read]).toEqual([
			"passed",
			false,
			{ repository: null, at: after, basis, dismissals: [dismissed.id] },
		]);
	});

	// The round's own records hold no sighting of the finding, so only the read at its basis shows what the dismissal must
	// hold past.
	it("clears a carried finding by a dismissal made before the round, at its basis", async () => {
		const found = await sighting("b.ts");
		await share(await earlier(["a.ts", "b.ts"], found));
		const dismissed = await dismissal(found);
		const basis = await share([dismissed]);
		const round = await skipping({ policy: changeset.revision.base, store: { git: basis } }, [found]);
		await share(round);

		const decided = await findingsOf(roundId(round));

		expect([decided.verdict.status, decided.verdict.blocking, decided.read.dismissals]).toEqual([
			"passed",
			false,
			[dismissed.id],
		]);
	});

	it("gives the same answer rebuilt after the local copy of melian/state is deleted", async () => {
		const found = await sighting("b.ts");
		const basis = await share(await earlier(["a.ts", "b.ts"], found));
		const round = await skipping({ policy: changeset.revision.base, store: { git: basis } }, [found]);
		await share(round);
		const first = await findingsOf(roundId(round));

		rmSync(await stateDirectory(repo, io.env), { recursive: true, force: true });

		expect(await findingsOf(roundId(round))).toEqual(first);
	});

	it("gives the same verdict whatever order the earlier records arrived in", async () => {
		const found = await sighting("b.ts");
		const full = await earlier(["a.ts", "b.ts"], found);
		const verdicts = [];
		for (const order of [full, [...full].reverse()]) {
			rmSync(remote, { recursive: true, force: true });
			rmSync(join(repo, "writer"), { recursive: true, force: true });
			rmSync(await stateDirectory(repo, io.env), { recursive: true, force: true });
			gitIn(repo, "init", "--quiet", "--bare", remote);
			gitIn(repo, "--git-dir", remote, "config", "maintenance.auto", "false");
			const basis = await share(...order.map((record) => [record]));
			const round = await skipping({ policy: changeset.revision.base, store: { git: basis } }, [found]);
			await share(round);
			gitIn(repo, "checkout", "--quiet", "feature");
			const { verdict } = await findingsOf(roundId(round));
			verdicts.push({ ...verdict, notRun: verdict.notRun.map(({ name }) => name) });
		}
		expect(verdicts[1]).toEqual(verdicts[0]);
		expect(verdicts[0]!.blocking).toBe(true);
	});
	// What `melian findings` exits with, and what it prints on stderr, from the remote with the head elsewhere.
	async function refused(): Promise<[number, string]> {
		gitIn(repo, "checkout", "--quiet", "--detach", "main");
		const code = await main(["findings", "main...feature", "--records", "git:shared"], io);
		return [code, io.stderr.mock.calls.map(([text]) => text).join("")];
	}

	it("fails for a remote with no melian/state, which holds no round", async () => {
		expect(await refused()).toEqual([1, "melian: shared has no melian/state, so it holds no round\n"]);
	});

	it("names only the store's error code when it cannot read melian/state", async () => {
		gitIn(repo, "remote", "set-url", "shared", join(repo, "absent.git"));

		expect(await refused()).toEqual([1, "melian: melian/state could not be read from shared (unreachable)\n"]);
	});

	it("fails, rather than reading the basis as off the history, when the store cannot read at the basis", async () => {
		const basis = await share(await earlier(["a.ts", "b.ts"]));
		await share(await skipping({ policy: changeset.revision.base, store: { git: basis } }));
		vi.spyOn(GitRecordStore.prototype, "readAt").mockRejectedValue(new RecordError("unreachable", "secret-words"));

		expect(await refused()).toEqual([1, "melian: melian/state could not be read from shared (unreachable)\n"]);
	});
	it("counts an earlier finding a verification refuted as refuted, so it blocks nothing", async () => {
		const found = await sighting("b.ts");
		const basis = await share(await earlier(["a.ts", "b.ts"], found, "refuted"));
		const round = await skipping({ policy: changeset.revision.base, store: { git: basis } }, [found]);
		await share(round);

		const decided = await findingsOf(roundId(round));

		expect([decided.verdict.blocking, refusal(decided)]).toEqual([false, undefined]);
	});
	it("names each dismissal its findings carry, and no other of the changeset", async () => {
		const [first, second] = [await sighting("a.ts"), await sighting("b.ts")];
		await share(await earlier(["a.ts", "b.ts"], [first, second]));
		const early = "2026-12-20T00:00:00.000Z";
		const late = "2026-12-21T00:00:00.000Z";
		// The first finding carries its later dismissal, and its earlier one was made when the second's was.
		const kept = [await dismissal(first, { at: late }), await dismissal(second, { at: early })];
		const passed = await dismissal(first, { at: early });
		const basis = await share([...kept, passed]);
		const round = await skipping({ policy: changeset.revision.base, store: { git: basis } }, [first, second]);
		const tip = await share(round);

		const decided = await findingsOf(roundId(round));
		expect([decided.verdict.blocking, decided.read.dismissals]).toEqual([false, kept.map(({ id }) => id).sort()]);

		io.stdout.mockClear();
		expect(await main(["findings", "main...feature", "--records", "git:shared"], io)).toBe(0);
		expect(io.stdout.mock.calls.map(([text]) => text).join("")).toContain(
			`read at melian/state ${tip}; basis ${basis}; dismissals applied: ${kept
				.map(({ id }) => id)
				.sort()
				.join(", ")}\n`,
		);
	});

	it("decides a round under its basis policy, whatever the checkout's policy now is", async () => {
		const basis = await share(await earlier(["a.ts", "b.ts"]));
		const round = await skipping({ policy: changeset.revision.base, store: { git: basis } });
		await share(round);
		// The head is checked out, so a range reads the working tree's policy, which now adds a lens the round never ran.
		writeFileSync(
			join(repo, "melian.yaml"),
			policy.replace("[lens.correctness]", "[lens.correctness, lens.security]"),
		);

		expect(await main(["findings", "main...feature", "--records", "git:shared", "--json"], io)).toBe(0);

		const decided = (JSON.parse(io.stdout.mock.calls.map(([text]) => text).join("")) as Decided[]).find(
			(each) => each.round === roundId(round),
		)!;
		expect([decided.verdict.status, refusal(decided)]).toEqual(["passed", undefined]);
	});

	it("passes on an error that is not the store's own, rather than naming melian/state unread", async () => {
		vi.spyOn(GitRecordStore.prototype, "read").mockRejectedValue(new Error("the disk went away"));

		const [code, stderr] = await refused();

		expect([code, stderr.includes("the disk went away"), stderr.includes("could not be read")]).toEqual([
			1,
			true,
			false,
		]);
	});
	// The maintainer's ruling of 2026-12-24, "877 basis policy on base history", recorded on issue #877.
	it("reads a round whose basis names a branch commit that weakens the policy not reviewed", async () => {
		// The fixture's `commit` stages everything, the remote inside the repository included, so this commits one file.
		gitIn(repo, "checkout", "--quiet", "-b", "weak", "main");
		writeFileSync(join(repo, "melian.yaml"), policy.replace("[lens.correctness]", "[]"));
		gitIn(repo, "commit", "--quiet", "-m", "weaken", "--", "melian.yaml");
		const weak = gitIn(repo, "rev-parse", "HEAD");
		gitIn(repo, "checkout", "--quiet", "feature");
		const basis = await share(await earlier(["a.ts"]));
		// Under the weakened policy no lens owes anything, so without the rule this round would pass.
		const account = records().account({
			basis: { policy: weak, store: { git: basis } },
			checks: [],
			records: [],
			filled: [],
			allowSkip: [],
			producers: [],
			resolutionPolicy: (await configsFor(repo, { kind: "revision", commit: weak }, [])).fingerprint,
		});
		const round = [account, records().round([account], undefined, [], [])];
		await share(round);

		const decided = await findingsOf(roundId(round));

		expect([decided.verdict.status, refusal(decided)]).toEqual([
			"not-reviewed",
			`round ${roundId(round)} names policy commit ${weak} for its basis, which is no commit that the base ${changeset.revision.base} was ever at in this clone's history`,
		]);
	});

	it("decides a round whose basis names an older commit of the base branch, under that commit's policy", async () => {
		const older = gitIn(repo, "rev-parse", `${changeset.revision.base}~2`);
		// The base's own policy owes both files to correctness, and the older one runs no lens.
		const basis = await share(await earlier(["a.ts"]));
		const account = records().account({
			basis: { policy: older, store: { git: basis } },
			checks: [],
			records: [],
			filled: [],
			allowSkip: [],
			producers: [],
			resolutionPolicy: (await configsFor(repo, { kind: "revision", commit: older }, [])).fingerprint,
		});
		const round = [account, records().round([account], undefined, [], [])];
		await share(round);

		const decided = await findingsOf(roundId(round));

		expect([decided.verdict.status, refusal(decided)]).toEqual(["passed", undefined]);
	});

	it("counts an earlier confirmed P1 of a lens the basis policy no longer has as advice", async () => {
		const older = gitIn(repo, "rev-parse", `${changeset.revision.base}~2`);
		const found = await sighting("b.ts");
		const basis = await share(await earlier(["a.ts", "b.ts"], found));
		const account = records().account({
			basis: { policy: older, store: { git: basis } },
			checks: [],
			records: [],
			filled: [],
			allowSkip: [],
			producers: [],
			resolutionPolicy: (await configsFor(repo, { kind: "revision", commit: older }, [Finding.from(found)]))
				.fingerprint,
		});
		const round = [account, records().round([account], undefined, [], [])];
		await share(round);

		const { verdict } = await findingsOf(roundId(round));

		expect([verdict.status, verdict.blocking, verdict.notRun]).toEqual(["findings", false, []]);
	});

	it("reads a round whose basis policy does not load not reviewed, and still decides the others", async () => {
		const broken = gitIn(repo, "rev-parse", `${changeset.revision.base}~1`);
		const basis = await share(await earlier(["a.ts", "b.ts"]));
		const good = await skipping({ policy: changeset.revision.base, store: { git: basis } });
		const bad = await skipping({ policy: broken, store: { git: basis } });
		await share(good, bad);

		expect((await findingsOf(roundId(good))).verdict.status).toBe("passed");
		const decided = await findingsOf(roundId(bad));
		expect([decided.verdict.status, refusal(decided)]).toEqual([
			"not-reviewed",
			`round ${roundId(bad)} names policy commit ${broken} for its basis, whose policy does not load (invalidYaml)`,
		]);
	});

	// The policy's own lenses load for the changed files, and one in a folder the change leaves alone does not.
	it("reads a round whose basis policy holds a broken lens elsewhere not reviewed, and still decides the others", async () => {
		const found = await sighting("a.ts");
		gitIn(repo, "checkout", "--quiet", "main");
		const lens = join("docs", ".melian", "lenses", "style", "LENS.md");
		mkdirSync(join(repo, dirname(lens)), { recursive: true });
		writeFileSync(join(repo, lens), "no front matter\n");
		gitIn(repo, "add", "--", lens);
		gitIn(repo, "commit", "--quiet", "-m", "break", "--", lens);
		const broken = gitIn(repo, "rev-parse", "HEAD");
		gitIn(repo, "rm", "--quiet", "--", lens);
		gitIn(repo, "commit", "--quiet", "-m", "mend", "--", lens);
		const basis = await share(await earlier(["a.ts", "b.ts"], found));
		const good = await skipping({ policy: changeset.revision.base, store: { git: basis } }, [found]);
		const bad = await skipping({ policy: broken, store: { git: basis } }, [found]);
		await share(good, bad);

		expect((await findingsOf(roundId(good))).verdict.status).toBe("findings");
		const decided = await findingsOf(roundId(bad));
		expect([decided.verdict.status, refusal(decided), decided.read.basis]).toEqual([
			"not-reviewed",
			`round ${roundId(bad)} names policy commit ${broken} for its basis, whose policy does not load (missingFrontMatter)`,
			basis,
		]);
	});

	it.each([
		["http://", "http://"],
		["Git://", "git://"],
		["ftp://", "ftp://"],
		["HTTP::http://", "http::"],
		["https::http://", "https::"],
	])("refuses a range's store over %s, which anyone could have answered", async (transport, named) => {
		gitIn(repo, "remote", "set-url", "shared", `${transport}user:secret-token@127.0.0.1:9/acme/app.git`);

		expect(await refused()).toEqual([
			1,
			`melian: --records reads over ${named}, which authenticates no server; name an https:// or ssh remote\n`,
		]);
	});

	it.each([
		"https://example.com/app.git",
		"ssh://example.com/app.git",
		"git+ssh://example.com/app.git",
		"SSH+git://example.com/app.git",
		"file:///example/app.git",
		"git@example.com:app.git",
		"git@example.com:mirror/http://app.git",
	])("reads a range's store at %s", async (url) => {
		vi.spyOn(GitRecordStore, "open").mockRejectedValue(new RecordError("unreachable", "no network in a test"));
		gitIn(repo, "remote", "set-url", "shared", url);

		expect(await refused()).toEqual([1, "melian: melian/state could not be read from shared (unreachable)\n"]);
	});

	// The base branch has merged part of the head, so the merge base is one of the head's own commits.
	it("names the branch a range names in a refusal, not the merge base", async () => {
		const weak = gitIn(repo, "rev-parse", "feature");
		gitIn(repo, "checkout", "--quiet", "main");
		gitIn(repo, "merge", "--quiet", "--no-ff", "--no-edit", "feature");
		const tip = gitIn(repo, "rev-parse", "HEAD");
		gitIn(repo, "checkout", "--quiet", "feature");
		writeFileSync(join(repo, "a.ts"), "a3\n");
		gitIn(repo, "commit", "--quiet", "-m", "later", "--", "a.ts");
		changeset = await Changeset.resolve(repo, "main...feature");
		expect(changeset.revision.base).toBe(weak);
		const basis = await share(await earlier(["a.ts"]));
		const round = await skipping({ policy: weak, store: { git: basis } });
		await share(round);

		expect(refusal(await findingsOf(roundId(round)))).toBe(
			`round ${roundId(round)} names policy commit ${weak} for its basis, which is no commit that the base ${tip} was ever at in this clone's history`,
		);
	});

	it("reads a basis within the melian/state commit it read the round at, whatever the branch holds since", async () => {
		const basis = await share(await earlier(["a.ts", "b.ts"]));
		const round = await skipping({ policy: changeset.revision.base, store: { git: basis } });
		const tip = await share(round);
		const read = GitRecordStore.prototype.read;
		vi.spyOn(GitRecordStore.prototype, "read").mockImplementation(async function (this: GitRecordStore, id) {
			const held = await read.call(this, id);
			// A branch that no longer holds the basis, so a second look at it would refuse the round.
			const bare = ["--git-dir", remote];
			const tree = gitIn(repo, ...bare, "hash-object", "-t", "tree", "-w", "/dev/null");
			const elsewhere = gitIn(repo, ...bare, "commit-tree", tree, "-m", "elsewhere");
			gitIn(repo, ...bare, "update-ref", "refs/heads/melian/state", elsewhere);
			return held;
		});

		const decided = await findingsOf(roundId(round));

		expect([decided.verdict.status, refusal(decided), decided.read.at]).toEqual(["passed", undefined, tip]);
	});

	it("keeps a dismissal across a push that leaves the lines it answered untouched", async () => {
		const found = await sighting("b.ts");
		await share(await earlier(["a.ts", "b.ts"], found));
		const made = await dismissal(found);
		await share([made]);
		writeFileSync(join(repo, "a.ts"), "a3\n");
		gitIn(repo, "commit", "--quiet", "-m", "push", "--", "a.ts");
		changeset = await Changeset.resolve(repo, "main...feature");
		const pushed = await earlier(["a.ts", "b.ts"], await sighting("b.ts"));
		const round = await skipping({ policy: changeset.revision.base, store: { git: await share(pushed) } }, [found]);
		await share(round);

		const decided = await findingsOf(roundId(round));

		expect([decided.verdict.blocking, refusal(decided), decided.read.dismissals]).toEqual([
			false,
			undefined,
			[made.id],
		]);
		expect(io.stderr.mock.calls).toEqual([]);
	});

	it("applies a dismissal to a full round, which names no basis, by the lines it answered", async () => {
		const found = await sighting("b.ts");
		const [run] = (await earlier(["a.ts", "b.ts"], found)) as [SharedRecord];
		const account = records().account({
			basis: null,
			checks: ["lens.correctness"],
			records: [run],
			filled: [],
			allowSkip: [],
			producers: [{ check: "lens.correctness", version: found.properties.source.version! }],
			resolutionPolicy: (await configsFor(repo, basePolicy(), [Finding.from(found)])).fingerprint,
		});
		const round = [run, account, records().round([run, account], undefined, [], [])];
		await share(round);
		const live = await findingsOf(roundId(round));
		expect([live.read.basis, live.read.dismissals]).toEqual([null, []]);

		const made = await dismissal(found);
		await share([made]);
		expect((await findingsOf(roundId(round))).read.dismissals).toEqual([made.id]);
	});

	it("looks up a report a dismissal names in every record of the store, though the round's basis lacks it", async () => {
		const found = await sighting("b.ts");
		const basis = await share(await earlier(["a.ts", "b.ts"], found));
		const round = await skipping({ policy: changeset.revision.base, store: { git: basis } }, [found]);
		await share(round);
		// Another round of the same head lands after the basis, and a person dismisses its report.
		const other = Finding.from({
			...found,
			properties: { ...found.properties, explanation: { what: "Wrong", whyHere: "There", whatToDo: "Fix it" } },
		} as StoredFinding).toJSON();
		await share(await earlier(["b.ts"], other));
		const made = await dismissal(other);
		await share([made]);

		const decided = await findingsOf(roundId(round));

		expect([decided.verdict.blocking, decided.read.dismissals]).toEqual([false, [made.id]]);
	});

	it("names a dismissal that answers no report the store holds, and why", async () => {
		const found = await sighting("a.ts");
		const basis = await share(await earlier(["a.ts", "b.ts"], found));
		const round = await skipping({ policy: changeset.revision.base, store: { git: basis } }, [found]);
		const lost = SharedRecord.parseEnvelope({
			v: 1,
			changeset: changeset.id,
			kind: "dismissal",
			key: found.properties.id,
			payload: {
				v: 3,
				by: "maintainer",
				reason: "Handled",
				at: "2026-12-25T00:00:00.000Z",
				kind: "false-positive",
				mitigatedBy: null,
				revision: Revision.key(changeset.revision),
				sightings: [{ round: "0".repeat(64), record: "1".repeat(64), finding: "2".repeat(64) }],
			},
		});
		await share([...round, lost]);
		expect((await findingsOf(roundId(round))).verdict.status).toBe("findings");
		expect(io.stderr.mock.calls.map(([text]) => text).join("")).toContain(
			`melian: round ${roundId(round)} was read without the dismissal ${lost.id} of ${found.properties.id}, which applies to nothing: its round is not in the store\n`,
		);
	});

	it("says how many dismissals an earlier Melian shared close nothing, and applies none", async () => {
		const found = await sighting("b.ts");
		const round = await earlier(["a.ts", "b.ts"], found);
		await share(round);
		const told = async () => {
			io.stderr.mockClear();
			const { read } = await findingsOf(roundId(round));
			expect(read.dismissals).toEqual([]);
			return io.stderr.mock.calls.map(([text]) => text);
		};

		await share([await copied(found)]);
		expect(await told()).toEqual([
			`melian: round ${roundId(round)} was read without 1 dismissal in the older form, which closes nothing and must be made again\n`,
		]);
		await share([await copied(found, "Again.")]);
		expect(await told()).toEqual([
			`melian: round ${roundId(round)} was read without 2 dismissals in the older form, which close nothing and must be made again\n`,
		]);
	});

	it("names only the store's error code when the local copy cannot be opened", async () => {
		vi.spyOn(GitRecordStore, "open").mockRejectedValue(new RecordError("unreachable", "secret-words"));

		expect(await refused()).toEqual([1, "melian: melian/state could not be read from shared (unreachable)\n"]);
	});
	it("names the dismissal its finding carries, not another made at the same time by someone else", async () => {
		const found = await sighting("b.ts");
		await share(await earlier(["a.ts", "b.ts"], found));
		// Both hold, and the finding carries the one listed last.
		const made = [await dismissal(found), await dismissal(found, { by: "reviewer" })];
		const basis = await share(made);
		const round = await skipping({ policy: changeset.revision.base, store: { git: basis } }, [found]);
		await share(round);

		const decided = await findingsOf(roundId(round));

		expect(decided.verdict.blocking).toBe(false);
		expect(made.map(({ id }) => [id])).toContainEqual(decided.read.dismissals);
	});
});
