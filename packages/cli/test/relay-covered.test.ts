import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	Changeset,
	canonicalHash,
	DirectoryRecordStore,
	pullRequestChangesetId,
	RecordError,
	Revision,
	reviewPayloads,
	SharedRecord,
	type StoredFinding,
} from "@melian-agent/core";
import { createGitHubProvider } from "@melian-agent/github";
import { TreePairs } from "@melian-agent/pipeline";
import { GitRecordStore } from "@melian-agent/state-git";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeGitHub } from "../../github/test/fixtures/fake-github.ts";
import { moveTo, pullRequestState } from "../../github/test/fixtures/scenario.ts";
import { diffRowsDigest, reviewFiles } from "../../pipeline/src/lens-tools.ts";
import { ReviewRecords } from "../../pipeline/src/review-records.ts";
import { copiedDismissal } from "../../pipeline/test/fixtures/dismissal-records.ts";
import { finding } from "../../pipeline/test/fixtures/naming-dismissals.ts";
import { baseAndHead, gitIn, isolatedGitEnv } from "../../pipeline/test/fixtures/repo.ts";
import { RecordRepository } from "../../state-git/src/repository.ts";
import { ReviewSource } from "../src/commands.ts";
import { main } from "../src/main.ts";
import { sameRecords } from "../src/relay.ts";
import * as targets from "../src/target.ts";
import { ownRemote, sshServing } from "./fixtures/github-remote.ts";

// A base that trusts writers, with a tier of one lens, so a round that skips it as covered accounts for all of it.
const policy =
	"trust:\n  writers: true\ntiers:\n  full: [lens.correctness]\nmodels:\n  medium: { model: fake/medium }\n  heavy: { model: fake/heavy }\n";
const cleanup: string[] = [];
// The payload of a dismissal as version 1 or 2 wrote it, which its own check finds whole, so its version alone decides.
const copied = (kind?: "false-positive") =>
	copiedDismissal("gh-7", finding({ check: "static.biome" }), `${"1".repeat(40)}..${"2".repeat(40)}`, {
		...{ by: "Ana", reason: "Handled.", at: "2026-12-26T00:00:00.000Z", kind },
	}).payload as object;
// Each dismissal that counts against a round it landed under.
const refused: [string, (payload: object) => object][] = [
	["of version 1", () => copied()],
	["of version 2", () => copied("false-positive")],
	["with a field no dismissal has", (payload) => ({ ...payload, note: "x" })],
	["that names no report", (payload) => ({ ...payload, sightings: [] })],
	["whose time is none, in the right shape", (payload) => ({ ...payload, at: "not-a-time" })],
];

beforeEach(() => {
	for (const [key, value] of Object.entries(isolatedGitEnv)) vi.stubEnv(key, value);
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	for (const path of cleanup.splice(0)) rmSync(path, { recursive: true, force: true });
});

function scratch(): string {
	const path = realpathSync(mkdtempSync(join(tmpdir(), "melian-relay-covered-")));
	cleanup.push(path);
	return path;
}

// Pull request #7, which changes a.ts and b.ts and was pushed by a writer, in a clone whose origin is a bare repository
// standing for GitHub's, and a store on that origin's melian/state.
async function pullRequest() {
	const repo = baseAndHead(
		{ "melian.yaml": policy, "a.ts": "a\n", "b.ts": "b\n" },
		{ "a.ts": "a2\n", "b.ts": "b2\n" },
	);
	cleanup.push(repo);
	const remote = join(scratch(), "origin.git");
	execFileSync("git", ["init", "--bare", "--quiet", remote], { env: { ...process.env, ...isolatedGitEnv } });
	// A push starts git's automatic maintenance, which can still be writing into the remote when the test removes it.
	for (const setting of ["receive.autogc", "maintenance.auto"])
		execFileSync("git", ["-C", remote, "config", setting, "false"], { env: { ...process.env, ...isolatedGitEnv } });
	gitIn(repo, "remote", "add", "origin", ownRemote);
	vi.stubEnv("GIT_SSH_COMMAND", sshServing(scratch(), remote));
	const range = await Changeset.resolve(repo, "main...feature");
	const changeset = range.withId(pullRequestChangesetId("github", { owner: "melian-agent", name: "example" }, 7));
	const state = pullRequestState();
	moveTo(state, changeset);
	state.author = "octocat";
	state.permissions = { octocat: "write" };
	state.activity = [
		{
			activity_type: "push",
			actor: { login: "octocat" },
			before: changeset.revision.base,
			after: changeset.revision.head,
			ref: `refs/heads/${state.pull.head.ref}`,
		},
	];
	const provider = createGitHubProvider({
		owner: state.owner,
		repo: state.repo,
		token: "t",
		fetch: fakeGitHub(state),
	});
	vi.spyOn(targets, "gitHubFor").mockResolvedValue(provider);
	vi.spyOn(targets, "fetchedPullRequest").mockResolvedValue({ pullRequest: await provider.pullRequest(7), changeset });
	const records = ReviewRecords.of(changeset.id, changeset.revision);
	const source = { kind: "revision", commit: changeset.revision.base } as const;
	// The careful floor is the one a pull request's review takes, so its digests are those the relay reads.
	const { policies } = await ReviewSource.of(changeset, source).filePolicies("careful", []);
	const pairs = await TreePairs.ofChange(changeset);
	const lens = policies.lenses("a.ts").find(({ name }) => name === "correctness")!;
	// A counted correctness run that read `keys` whole at careful, with its round, as an earlier round left them.
	const earlier = (keys: string[], request: string, found: StoredFinding[] = []) => {
		const run = records.lens(
			{ name: lens.name, version: lens.version, level: "careful", request, probe: false },
			{ status: "done", model: "fake/heavy" },
			found.map((each) => ({ finding: each, cited: [pairs.entries(each.properties.path)] })),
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
					rows: diffRowsDigest(reviewFiles(changeset.revision.files).find(({ path }) => path === key)!),
					whole: true,
					policy: policies.digest(key, policies.lenses(key).find(({ name }) => name === "correctness")!)!.value,
				})),
			},
		);
		return [run, records.round([run], undefined, [], [])];
	};
	const store = await GitRecordStore.open({ directory: scratch(), remote, payloads: reviewPayloads });
	// Lands `written` on melian/state and gives the tip that holds them.
	const land = async (written: SharedRecord[]) => {
		await store.add(written.map((record) => record.toJSON()));
		return (await store.read(changeset.id)).commit!;
	};
	// A round that skips correctness as covered, resting on `basis`.
	const skipping = (basis: string, policyCommit = changeset.revision.base) => {
		const account = records.account({
			basis: { policy: policyCommit, store: { git: basis } },
			checks: ["lens.correctness"],
			records: [],
			filled: [{ name: "lens.correctness", status: "skipped", reason: "owes nothing", cause: "covered" }],
			allowSkip: ["lens.correctness"],
			producers: [],
			resolutionPolicy: null,
		});
		return [account, records.round([account], undefined, [], [])];
	};
	// A round that ran correctness on `keys` and skips nothing.
	const running = (keys: string[], request: string) => {
		const [run] = earlier(keys, request);
		const account = records.account({
			basis: null,
			checks: ["lens.correctness"],
			records: [run!],
			filled: [],
			allowSkip: [],
			producers: [{ check: "lens.correctness", version: (run!.payload as { version: string }).version }],
			resolutionPolicy: null,
		});
		return [run!, account, records.round([run!, account], undefined, [], [])];
	};
	let stderr = "";
	const io = {
		cwd: repo,
		env: { ...process.env, MELIAN_STATE_DIR: scratch() } as NodeJS.ProcessEnv,
		stdout: () => {},
		stderr: (text: string) => {
			stderr += text;
		},
		color: false,
	};
	const relay = async (written: SharedRecord[], ...extra: string[]) => {
		const directory = scratch();
		const artefact = await DirectoryRecordStore.open(directory, reviewPayloads);
		await artefact.add(written.map((record) => record.toJSON()));
		await artefact.close();
		return relayFrom(directory, ...extra);
	};
	const relayFrom = async (directory: string, ...extra: string[]) => {
		const { base, head } = changeset.revision;
		return main(
			[
				"records",
				"relay",
				"#7",
				"--from",
				`dir:${directory}`,
				"--expect-base",
				base,
				"--expect-head",
				head,
				...extra,
			],
			io,
		);
	};
	const held = async () => (await store.read(changeset.id)).records.length;
	// A dismissal of a report the round `run` names, its payload as `change` leaves it, and written with no check of it.
	const dismissal = (
		run: SharedRecord[],
		change: (payload: object) => object = (payload) => payload,
		key = "a".repeat(16),
		report = "f".repeat(64),
	) =>
		SharedRecord.parseEnvelope({
			v: 1,
			changeset: changeset.id,
			kind: "dismissal",
			key,
			payload: change({
				...{ v: 3, by: "Ana", reason: "Handled.", at: "2026-12-26T00:00:00.000Z", kind: "false-positive" },
				...{ mitigatedBy: null, revision: Revision.key(changeset.revision) },
				sightings: [{ round: run.at(-1)!.id, record: run[0]!.id, finding: report }],
			}) as never,
		});
	const landUnchecked = async (written: SharedRecord[]) => {
		const payloads = { ...reviewPayloads, dismissal: () => undefined };
		const any = await GitRecordStore.open({ directory: scratch(), remote, payloads });
		await any.add(written.map((record) => record.toJSON()));
		await any.close();
	};
	return {
		...{
			earlier,
			running,
			land,
			landUnchecked,
			dismissal,
			skipping,
			relay,
			relayFrom,
			held,
			store,
			io,
			changeset,
			lens,
		},
		err: () => stderr,
	};
}

describe("melian records relay, with a lens skipped as covered", { timeout: 60_000 }, () => {
	it("relays a skip the store's state at its basis backs, and relays it again once it has landed", async () => {
		const { earlier, land, skipping, relay, held, store, err } = await pullRequest();
		try {
			const basis = await land(earlier(["a.ts", "b.ts"], "e".repeat(64)));
			const batch = skipping(basis);
			expect([await relay(batch, "--check"), await held(), err()]).toEqual([0, 2, ""]);
			expect([await relay(batch), await held(), err()]).toEqual([0, 4, ""]);
			// A relay that landed the batch is repeated against a tip that now holds it.
			expect([await relay(batch), await held(), err()]).toEqual([0, 4, ""]);
		} finally {
			await store.close();
		}
	});

	it("refuses a skip the store's state at its basis does not back", async () => {
		const { earlier, land, skipping, relay, held, store, err } = await pullRequest();
		try {
			const basis = await land(earlier(["a.ts"], "e".repeat(64)));
			expect([await relay(skipping(basis)), await held()]).toEqual([1, 2]);
			expect(err()).toContain("(otherSkips)");
		} finally {
			await store.close();
		}
	});

	it("refuses a skip whose basis a record of the changeset landed after", async () => {
		const { earlier, land, skipping, relay, held, store, err } = await pullRequest();
		try {
			const basis = await land(earlier(["a.ts", "b.ts"], "e".repeat(64)));
			await land(earlier(["a.ts"], "f".repeat(64)));
			expect([await relay(skipping(basis)), await held()]).toEqual([1, 4]);
			expect(err()).toContain("whose records of the changeset differ from the tip's");
		} finally {
			await store.close();
		}
	});

	it("refuses a skip when a record of the changeset lands between the relay's read and its add, and lands nothing", async () => {
		const { earlier, land, skipping, relay, held, store, err } = await pullRequest();
		try {
			const basis = await land(earlier(["a.ts", "b.ts"], "e".repeat(64)));
			const add = GitRecordStore.prototype.add;
			const late = earlier(["a.ts"], "f".repeat(64));
			vi.spyOn(GitRecordStore.prototype, "add").mockImplementationOnce(async function (
				this: GitRecordStore,
				...args
			) {
				await store.add(late.map((record) => record.toJSON()));
				return add.apply(this, args);
			});
			expect([await relay(skipping(basis)), await held()]).toEqual([1, 4]);
			expect(err()).toContain("the changeset's records on melian/state changed since the round's basis");
		} finally {
			await store.close();
		}
	});

	// Issue #942: a dismissal made while a round ran threw the whole round away.
	it("relays a skip under dismissals in its basis, landed after it, and landed while its push is lost to one", async () => {
		const { earlier, land, landUnchecked, dismissal, skipping, relay, held, store, err } = await pullRequest();
		try {
			const run = earlier(["a.ts", "b.ts"], "e".repeat(64));
			const basis = await land([...run, dismissal(run)]);
			const of = (kind: string, key: string, mitigatedBy: string[] | null = null) =>
				dismissal(run, (payload) => ({ ...payload, kind, mitigatedBy }), key.repeat(16));
			await land([of("wont-fix", "b"), of("removed", "c")]);
			const late = of("mitigated-elsewhere", "d", ["a.ts"]);
			const push = RecordRepository.prototype.push;
			const pushes = vi.spyOn(RecordRepository.prototype, "push").mockImplementationOnce(async function (
				this: RecordRepository,
				...args
			) {
				await landUnchecked([late]);
				return push.apply(this, args);
			});
			expect([await relay(skipping(basis)), await held(), err()]).toEqual([0, 8, ""]);
			// The relay's own, lost; the dismissal's; and the relay's again.
			expect(pushes).toHaveBeenCalledTimes(3);
		} finally {
			await store.close();
		}
	});

	it.each(refused)("refuses a skip when a dismissal %s lands as the relay adds its records", async (_, change) => {
		const { earlier, land, landUnchecked, dismissal, skipping, relay, held, store, err } = await pullRequest();
		try {
			const run = earlier(["a.ts", "b.ts"], "e".repeat(64));
			const basis = await land(run);
			const add = GitRecordStore.prototype.add;
			vi.spyOn(GitRecordStore.prototype, "add").mockImplementationOnce(async function (
				this: GitRecordStore,
				...args
			) {
				await landUnchecked([dismissal(run, change)]);
				return add.apply(this, args);
			});
			expect([await relay(skipping(basis)), await held()]).toEqual([1, 3]);
			expect(err()).toContain("the changeset's records on melian/state changed since the round's basis");
		} finally {
			await store.close();
		}
	});

	it("judges a skip by the records at its basis, and not by what a dismissal answered since", async () => {
		const { earlier, land, dismissal, skipping, relay, store, err, lens } = await pullRequest();
		try {
			const planted = finding({ rule: "melian/injection-attempt", version: lens.version, at: 1, snippet: "a2" });
			const run = earlier(["a.ts", "b.ts"], "e".repeat(64), [planted]);
			const basis = await land(run);
			const answered = await land([dismissal(run, undefined, planted.properties.id, canonicalHash(planted))]);
			expect(await relay(skipping(basis))).toBe(1);
			expect(err()).toContain("(otherSkips)");
			expect(await relay(skipping(answered))).toBe(0);
		} finally {
			await store.close();
		}
	});

	it.each(refused)("refuses a skip under a dismissal %s that landed after its basis", async (_, change) => {
		const { earlier, land, landUnchecked, dismissal, skipping, relay, store, err } = await pullRequest();
		try {
			const run = earlier(["a.ts", "b.ts"], "e".repeat(64));
			const basis = await land(run);
			await landUnchecked([dismissal(run, change)]);
			expect(await relay(skipping(basis))).toBe(1);
			expect(err()).toContain("whose records of the changeset differ from the tip's");
		} finally {
			await store.close();
		}
	});

	it("refuses a skip under a lens run of version 3 that landed after its basis", async () => {
		const { earlier, land, skipping, relay, store, err } = await pullRequest();
		try {
			const basis = await land(earlier(["a.ts", "b.ts"], "e".repeat(64)));
			const run = earlier(["a.ts"], "f".repeat(64))[0]!.toJSON();
			const payload = { ...(run.payload as object), v: 3, delivery: null } as never;
			await land([SharedRecord.parse({ ...run, payload }, reviewPayloads)]);
			expect(await relay(skipping(basis))).toBe(1);
			expect(err()).toContain("whose records of the changeset differ from the tip's");
		} finally {
			await store.close();
		}
	});

	it("refuses a skip where another round landed beside a dismissal", async () => {
		const { earlier, land, dismissal, skipping, relay, held, store, err } = await pullRequest();
		try {
			const run = earlier(["a.ts", "b.ts"], "e".repeat(64));
			const basis = await land(run);
			await land([dismissal(run), ...earlier(["a.ts"], "f".repeat(64))]);
			expect([await relay(skipping(basis)), await held()]).toEqual([1, 5]);
			expect(err()).toContain("whose records of the changeset differ from the tip's");
		} finally {
			await store.close();
		}
	});

	it("adds a batch with no skip as covered with no check of the tip", async () => {
		const { earlier, running, land, relay, held, store, err } = await pullRequest();
		try {
			await land(earlier(["a.ts", "b.ts"], "e".repeat(64)));
			const adds = vi.spyOn(GitRecordStore.prototype, "add");
			const reads = vi.spyOn(GitRecordStore.prototype, "readAt");
			expect([await relay(running(["a.ts", "b.ts"], "c".repeat(64))), await held(), err()]).toEqual([0, 5, ""]);
			expect([adds.mock.calls.map((call) => call.length), reads.mock.calls.length]).toEqual([[1], 0]);
		} finally {
			await store.close();
		}
	});

	it("fails with the store's own error when it cannot read the basis, and never reads it as off the history", async () => {
		const { earlier, land, skipping, relay, held, store, err } = await pullRequest();
		try {
			const basis = await land(earlier(["a.ts", "b.ts"], "e".repeat(64)));
			vi.spyOn(GitRecordStore.prototype, "readAt").mockRejectedValueOnce(
				new RecordError("unreachable", "the remote gave no answer"),
			);
			expect([await relay(skipping(basis)), await held()]).toEqual([1, 2]);
			expect(err()).toContain("refused or failed the relay (unreachable)");
		} finally {
			await store.close();
		}
	});

	it("refuses a skip whose basis is off melian/state's history", async () => {
		const { earlier, land, skipping, relay, held, store, err } = await pullRequest();
		try {
			await land(earlier(["a.ts", "b.ts"], "e".repeat(64)));
			expect([await relay(skipping("c".repeat(40))), await held()]).toEqual([1, 2]);
			expect(err()).toContain("off the branch's history");
		} finally {
			await store.close();
		}
	});
});

// The cases are the decision's: every record of the changeset at the tip and not at the basis is a record of the batch,
// and a batch carrying a copy of a record another round landed after the basis is refused.
describe("an owed-only round's records", { timeout: 60_000 }, () => {
	// Reviews #7 reading what it owes from origin's melian/state, and writes its records to a directory of its own.
	async function owedRound(fixture: Awaited<ReturnType<typeof pullRequest>>) {
		const script = join(scratch(), "script.json");
		writeFileSync(script, "{}");
		fixture.io.env.MELIAN_TEST_SCRIPT = script;
		const out = scratch();
		const code = await main(["review", "#7", "--owed-from", "git:origin", "--records", `dir:${out}`], fixture.io);
		const written = await DirectoryRecordStore.open(out, reviewPayloads);
		const records = await written.list(fixture.changeset.id);
		await written.close();
		const account = records.find(({ kind }) => kind === "account");
		return { code, out, basis: (account?.payload as { basis: unknown } | undefined)?.basis };
	}

	it("names the basis its answer read, and relays", async () => {
		const fixture = await pullRequest();
		try {
			const basis = await fixture.land(fixture.earlier(["a.ts", "b.ts"], "e".repeat(64)));
			const round = await owedRound(fixture);
			expect([round.code, round.basis]).toEqual([
				0,
				{ policy: fixture.changeset.revision.base, store: { git: basis } },
			]);
			const said = fixture.err().length;
			expect([await fixture.relayFrom(round.out), fixture.err().slice(said)]).toEqual([0, ""]);
			// A real review of #7 leaves these refs, which the mocked fetch of the pull request does not.
			gitIn(fixture.io.cwd, "update-ref", "refs/melian/pull/7/base", fixture.changeset.revision.base);
			gitIn(fixture.io.cwd, "update-ref", "refs/melian/pull/7/head", fixture.changeset.revision.head);
			vi.spyOn(targets, "pullRequestChangeset").mockResolvedValue(fixture.changeset);
			let out = "";
			const read = {
				...fixture.io,
				stdout: (text: string) => {
					out += text;
				},
			};
			const { git: gitCommit } = (round.basis as { store: { git: string } }).store;
			// A directory store holds no history, so the stored round reads not reviewed from one, saying why.
			const asked = vi.mocked(targets.gitHubFor).mockClear();
			expect(await main(["findings", "#7", "--records", `dir:${round.out}`], read)).toBe(0);
			expect(asked).not.toHaveBeenCalled();
			expect(out).toContain(`names melian/state ${gitCommit} as its basis, and was read from no melian/state`);

			// From the pull request's own melian/state, where the relay put it, the round reads as its review decided it.
			out = "";
			expect(await main(["findings", "#7", "--records", "git:origin"], read)).toBe(0);
			expect(out).toContain(`read melian-agent/example at melian/state `);
			expect(out).toContain(`; basis ${gitCommit}; dismissals applied: none\nVerdict: passed\n`);
			gitIn(fixture.io.cwd, "remote", "add", "fork", "https://github.com/someone/example.git");
			expect(await main(["findings", "#7", "--records", "git:fork"], read)).toBe(1);
			expect(fixture.err()).toContain("names github:someone/example, not the pull request's own repository");
		} finally {
			await fixture.store.close();
		}
	});

	it("names no basis when melian/state has no branch, and relays as a full round", async () => {
		const fixture = await pullRequest();
		try {
			const round = await owedRound(fixture);
			// The fake model answers no conversation, so the lens that every file owes fails and the round is not reviewed.
			expect([round.code, round.basis]).toEqual([2, null]);
			const said = fixture.err().length;
			expect([await fixture.relayFrom(round.out), fixture.err().slice(said)]).toEqual([0, ""]);
			expect(await fixture.held()).toBeGreaterThan(0);
		} finally {
			await fixture.store.close();
		}
	});
});

describe("sameRecords", () => {
	it("takes a tip with nothing since the basis, in any order", () => {
		expect(sameRecords(["b", "a"], ["a", "b"], ["x", "round-a"])).toBe(true);
	});

	it("takes a batch that reuses a record the basis already held", () => {
		expect(sameRecords(["a", "round-1"], ["round-1", "a"], ["a", "x", "round-a"])).toBe(true);
	});

	it("takes a repeat that finds part of its own batch landed since the basis", () => {
		expect(sameRecords(["x", "a"], ["a"], ["x", "round-a"])).toBe(true);
	});

	it("refuses another round's record on the tip since the basis", () => {
		expect(sameRecords(["a", "y", "round-b"], ["a"], ["x", "round-a"])).toBe(false);
	});

	it("refuses a batch carrying a copy of a record another round landed after the basis", () => {
		expect(sameRecords(["a", "x", "round-b"], ["a"], ["x", "round-a"])).toBe(false);
	});

	it("refuses a tip that no longer holds a record the basis held", () => {
		expect(sameRecords(["a", "x"], ["a", "b"], ["x", "round-a"])).toBe(false);
	});
});
