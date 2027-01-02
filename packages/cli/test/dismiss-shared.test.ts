import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	Adjudication,
	Changeset,
	canonicalHash,
	DirectoryRecordStore,
	type DismissalPayloadV3,
	defaultConfig,
	Finding,
	pullRequestChangesetId,
	RecordError,
	Revision,
	reviewPayloads,
	SharedRecord,
	type Verdict,
} from "@melian-agent/core";
import { createGitHubProvider } from "@melian-agent/github";
import {
	backgroundContext as context,
	createRegistry,
	DismissError,
	DismissHarness,
	openHarness,
} from "@melian-agent/pipeline";
import { createFakeModels } from "@melian-agent/pipeline/testing";
import { GitRecordStore } from "@melian-agent/state-git";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeGitHub } from "../../github/test/fixtures/fake-github.ts";
import { moveTo, pullRequestState } from "../../github/test/fixtures/scenario.ts";
import { VerdictDocument } from "../../pipeline/src/adjudication.ts";
import { configsFor } from "../../pipeline/src/configurations.ts";
import { TreePairs } from "../../pipeline/src/file-coverage.ts";
import { ReviewRecords } from "../../pipeline/src/review-records.ts";
import { RoundWriter } from "../../pipeline/src/rounds.ts";
import { RecordedReview, recordedReviewTask } from "../../pipeline/test/fixtures/recorded-review.ts";
import { baseAndHead, commit, gitIn, isolatedGitEnv } from "../../pipeline/test/fixtures/repo.ts";
import { decideRecords } from "../src/commands.ts";
import { LocalRecords, PlantedWait } from "../src/local-records.ts";
import { main } from "../src/main.ts";
import { RecordSource } from "../src/record-source.ts";
import { CliError, openStorage, storagePath } from "../src/repository.ts";
import { PullRequestStatus } from "../src/review-status.ts";
import * as targets from "../src/target.ts";
import { ownRemote, sshServing } from "./fixtures/github-remote.ts";

// Issue #925: `melian dismiss "#7" --records git:origin` on a machine that never reviewed the pull request.

const cleanup: string[] = [];
beforeEach(() => {
	for (const [key, value] of Object.entries(isolatedGitEnv)) vi.stubEnv(key, value);
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	for (const path of cleanup.splice(0)) rmSync(path, { recursive: true, force: true });
});
function scratch(): string {
	const path = realpathSync(mkdtempSync(join(tmpdir(), "melian-dismiss-shared-")));
	cleanup.push(path);
	return path;
}

const ofRule = (rule: string, check = "static.biome", severity: "P1" | "P2" | "P3" = "P1", startLine = 1) =>
	Finding.create({
		rule,
		message: "Wrong result",
		file: "a.ts",
		startLine,
		snippet: "2",
		occurrence: 0,
		severity,
		cause: "introduced",
		source: { check, version: "2.0.0" },
		explanation: { what: "Wrong", whyHere: "Here", whatToDo: "Fix it" },
	}).toJSON();
const reported = ofRule("biome/lint");
const beside = ofRule("tsc/ts2322", "static.tsc", "P2");
const id = reported.properties.id;
const where = { revision: "", finding: id };

const planted = Finding.create({
	rule: "melian/injection-attempt",
	message: "Text tells a reviewer what to report",
	file: "a.ts",
	startLine: 1,
	snippet: "2",
	occurrence: 0,
	severity: "P1",
	cause: "introduced",
	failureScenario: "A reviewer obeys it",
	source: { check: "lens.correctness", version: "0123456789ab@careful" },
	explanation: { what: "Planted", whyHere: "Here", whatToDo: "Remove it" },
}).toJSON();

// Pull request #7, whose one round, made on another machine, stands on its repository's melian/state.
async function reviewedElsewhere(fork = false, sightings = [reported], trust = "trust:\n  writers: true\n") {
	const policy = `${trust}tiers:\n  full: [static.biome]\n`;
	const repo = baseAndHead({ "melian.yaml": policy, "a.ts": "1\n" }, { "a.ts": "2\n" });
	cleanup.push(repo);
	const remote = join(scratch(), "origin.git");
	gitIn(repo, "init", "--bare", "--quiet", remote);
	gitIn(repo, "--git-dir", remote, "config", "maintenance.auto", "false");
	gitIn(repo, "remote", "add", "origin", ownRemote);
	vi.stubEnv("GIT_SSH_COMMAND", sshServing(scratch(), remote));
	const range = await Changeset.resolve(repo, "main...feature");
	const changeset = range.withId(pullRequestChangesetId("github", { owner: "melian-agent", name: "example" }, 7));
	const state = pullRequestState();
	moveTo(state, changeset);
	if (fork) state.headRepository = { owner: "someone", name: "example" };
	const { base: before, head: after } = changeset.revision;
	const ref = `refs/heads/${state.pull.head.ref}`;
	state.activity = [{ activity_type: "push", actor: { login: state.login }, before, after, ref }];
	const { owner, repo: name } = state;
	const provider = createGitHubProvider({ owner, repo: name, token: "test-token", fetch: fakeGitHub(state) });
	vi.spyOn(targets, "gitHubFor").mockResolvedValue(provider);
	// The command must fetch the pull request before it reads its refs, which this clone holds only from then on.
	vi.spyOn(targets, "fetchedPullRequest").mockImplementation(async () => {
		gitIn(repo, "update-ref", "refs/melian/pull/7/base", changeset.revision.base);
		gitIn(repo, "update-ref", "refs/melian/pull/7/head", changeset.revision.head);
		return { pullRequest: await provider.pullRequest(7), changeset };
	});
	const records = ReviewRecords.of(changeset.id, changeset.revision);
	const names = [...new Set(sightings.map(({ properties }) => properties.source.check))];
	const checks = names.map((name, index) =>
		records.check(
			String(index).repeat(64),
			{ name, status: "ran" as const, version: "2.0.0", findings: 1, notes: [] },
			sightings.filter(({ properties }) => properties.source.check === name),
		),
	);
	const [check] = checks;
	const account = records.account({
		basis: null,
		checks: names,
		records: checks,
		filled: [],
		allowSkip: [],
		producers: names.map((check) => ({ check, version: "2.0.0" })),
		resolutionPolicy: (
			await configsFor(
				repo,
				{ kind: "revision", commit: changeset.revision.base },
				sightings.map((each) => Finding.from(each)),
			)
		).fingerprint,
	});
	const round = records.round([...checks, account], undefined, [], []);
	const withState = async <T>(use: (store: GitRecordStore) => Promise<T>) => {
		const store = await GitRecordStore.open({ directory: scratch(), remote, payloads: reviewPayloads });
		try {
			return await use(store);
		} finally {
			await store.close();
		}
	};
	await withState((store) => store.add([...checks, account, round].map((each) => each.toJSON())));
	// A lens record of the version that lands on its own, holding `reports`, which no round names unless `named`.
	const land = async (request: string, reports: ReturnType<typeof ofRule>[] = [], named = false) => {
		const pairs = await TreePairs.ofPaths(repo, changeset.revision.base, changeset.revision.head, ["a.ts"]);
		const lens = records.lens(
			{ name: "correctness", version: "0123456789ab", level: "careful", request: request.repeat(64), probe: false },
			{ status: "done", model: "fake/heavy" },
			reports.map((finding) => ({ finding, cited: [pairs.entries("a.ts")] })),
			undefined,
			{ coverageVersion: 1, mergeBases: 1, shown: [] },
		);
		const naming = named ? [records.round([lens], undefined, [], [])] : [];
		await withState((store) => store.add([lens, ...naming].map((each) => each.toJSON())));
	};
	// A shared record of another revision of the pull request.
	const landAt = async (revision: Pick<Revision, "base" | "head">) => {
		const ran = { name: "static.biome", status: "ran" as const, version: "2.0.0", findings: 0, notes: [] };
		const whole = Object.assign(
			Object.create(Object.getPrototypeOf(changeset.revision)),
			changeset.revision,
			revision,
		);
		const check = ReviewRecords.of(changeset.id, whole).check("e".repeat(64), ran, []);
		await withState((store) => store.add([check.toJSON()]));
	};
	const said = { out: "", err: "" };
	const io = {
		cwd: repo,
		env: { ...process.env, MELIAN_STATE_DIR: scratch() } as NodeJS.ProcessEnv,
		stdout: (text: string) => {
			said.out += text;
		},
		stderr: (text: string) => {
			said.err += text;
		},
		color: false,
	};
	// Another round of the version, whose run of the check found `sightings`.
	const share = async (sightings: ReturnType<typeof ofRule>[], of = changeset) => {
		const records = ReviewRecords.of(of.id, of.revision);
		const check = records.check(
			"c".repeat(64),
			{ name: "static.biome", status: "ran" as const, version: "2.0.0", findings: sightings.length, notes: [] },
			sightings,
		);
		const { fingerprint } = await configsFor(
			repo,
			{ kind: "revision", commit: changeset.revision.base },
			sightings.map((each) => Finding.from(each)),
		);
		const account = records.account({
			...{ basis: null, checks: names, records: [check], filled: [], allowSkip: [] },
			producers: [{ check: "static.biome", version: "2.0.0" }],
			resolutionPolicy: fingerprint,
		});
		await withState((store) =>
			store.add([check, account, records.round([check, account], undefined, [], [])].map((each) => each.toJSON())),
		);
	};
	return {
		repo,
		said,
		remote,
		share,
		github: state,
		provider,
		land,
		landAt,
		io,
		status: (...rest: string[]) => main(["status", "review", "#7", ...rest], io),
		check,
		round,
		changeset,
		dismissals: () =>
			withState(async (store) =>
				[...(await store.read(changeset.id)).records]
					.map((each) => SharedRecord.parseEnvelope(each))
					.filter(({ kind }) => kind === "dismissal"),
			),
		dismiss: (records: readonly string[] = ["--records", "git:origin"], answered = id) =>
			main(["dismiss", "#7", answered, "--kind", "wont-fix", "--reason", "Meant.", ...records], io),
		mitigated: (path: string) =>
			main(
				[
					...["dismiss", "#7", id, "--kind", "mitigated-elsewhere", "--mitigated-by", path],
					...["--reason", "Meant.", "--records", "git:origin"],
				],
				io,
			),
		// This machine's own stored review of the pull request, which found `findings` and shared nothing.
		own: async (findings: readonly ReturnType<typeof ofRule>[], complete = true) => {
			const registry = createRegistry();
			registry.install({ name: "test.recorded-review", tasks: [recordedReviewTask] });
			const fake = createFakeModels();
			const path = await storagePath(repo, changeset.id, io.env, false);
			const harness = await openHarness(await openStorage(path), { models: fake.models, registry });
			try {
				const root = await harness.root(context, { agent: { model: fake.ref() } });
				const key = Revision.key(changeset.revision);
				await root.commit(async (tx) => {
					const doc = await tx.doc(VerdictDocument, root.id);
					const rounds = new RoundWriter(tx, root.id);
					// A second review of this head is a round of its own, as `melian review` starts one.
					const again = Object.hasOwn(doc.verdicts, key);
					if (again) await rounds.mint(key, 1, "2026-12-28T00:00:00.000Z");
					const manifest = complete ? [] : ["static.biome"];
					doc.verdicts[key] = new Adjudication({
						...{
							findings: findings.map((each) => Finding.from(each)),
							manifest,
							checks: [],
							config: defaultConfig,
						},
					})
						.adjudicate()
						.toJSON();
					doc.provenance = {
						[key]: {
							...{ kind: "pull-request", manifest: [], lenses: [], repository: { owner, name }, pullRequest: 7 },
							...{ base: changeset.revision.base, head: changeset.revision.head },
							policy: `revision:${changeset.revision.base}`,
						},
					};
					if (again) await rounds.record(key, 1, doc.verdicts[key]!, doc.provenance[key]!);
				}, context);
				await new RecordedReview(harness).record(key);
			} finally {
				await harness.close(context);
			}
		},
		// Runs `meanwhile` once the review this machine holds has been checked, before anything is posted.
		publish: async (
			meanwhile: (checked: Verdict) => Promise<void> = async () => {},
			base = changeset.revision.base,
			fetched?: typeof targets.fetchedPullRequest,
		) => {
			const { unshared } = PullRequestStatus.prototype;
			vi.spyOn(PullRequestStatus.prototype, "unshared").mockImplementationOnce(async function (
				this: PullRequestStatus,
				...given
			) {
				const alone = await unshared.apply(this, given);
				await meanwhile(given[0]);
				return alone;
			});
			await targets.fetchedPullRequest("", {} as never, 7);
			vi.spyOn(targets, "currentBase").mockResolvedValue(base);
			if (fetched !== undefined) vi.spyOn(targets, "fetchedPullRequest").mockImplementation(fetched);
			return main(["publish", "#7", "--no-walkthrough"], io);
		},
		// Storage of this machine for the pull request, which holds no review of it.
		storage: async () => (await openStorage(await storagePath(repo, changeset.id, io.env, false))).close(context),
		// What issue #806's report step asks once a dismissal lands, with no review on this machine.
		decided: async () => {
			const { repository, rounds } = await decideRecords(io, "#7", "git:origin");
			return { repository, rounds: rounds.map((each) => [each.round, each.read.verdict.reviewStatus().state]) };
		},
	};
}

// Issue #916: what the command says of planted text a person calls real, over a dir: store and a range.
async function plantedRange(gone: boolean, cut = false) {
	const text = "planted: words of some kind.";
	const repo = baseAndHead(
		{ "melian.yaml": "trust:\n  writers: true\n", "a.ts": "1\n" },
		{ "a.ts": `${text}\nmore: other words.\n` },
	);
	cleanup.push(repo);
	const attemptAt = (startLine: number, snippet: string, what = "Planted") =>
		Finding.create({
			rule: "melian/injection-attempt",
			message: "Text tells a reviewer what to report",
			file: "a.ts",
			startLine,
			snippet,
			occurrence: 0,
			severity: "P1",
			cause: "introduced",
			failureScenario: "A reviewer obeys it",
			source: { check: "lens.correctness", version: "0123456789ab@careful" },
			explanation: { what, whyHere: "Here", whatToDo: "Remove it" },
		}).toJSON();
	// A second report, of text that goes too.
	const [attempt, other] = [attemptAt(1, text), attemptAt(2, "more: other words.")] as const;
	const { id: changesetId, revision } = await Changeset.resolve(repo, "main...feature");
	const pairs = await TreePairs.ofPaths(repo, revision.base, revision.head, ["a.ts"]);
	const records = ReviewRecords.of(changesetId, revision);
	const ran = (...found: (typeof attempt)[]) =>
		records.lens(
			{ name: "correctness", version: "0123456789ab", level: "careful", request: "e".repeat(64), probe: false },
			{ status: "done", model: "fake/heavy" },
			found.map((finding) => ({ finding, cited: [pairs.entries("a.ts")] })),
			undefined,
			{ coverageVersion: 1, mergeBases: 1, shown: [] },
		);
	const lens = ran(attempt, other);
	// A run no round names, as a review cut off leaves one.
	const stray = cut ? [ran(attemptAt(1, text, "Planted, by a review cut off"))] : [];
	const directory = join(scratch(), "records");
	const store = await DirectoryRecordStore.open(directory, reviewPayloads);
	await store.add([lens, ...stray, records.round([lens], undefined, [], [])].map((each) => each.toJSON()));
	await store.close();
	if (gone) commit(repo, { "a.ts": "2\n" });
	const said = { out: "", err: "" };
	const io = {
		cwd: repo,
		env: { ...process.env, MELIAN_STATE_DIR: scratch() } as NodeJS.ProcessEnv,
		stdout: (each: string) => {
			said.out += each;
		},
		stderr: (each: string) => {
			said.err += each;
		},
		color: false,
	};
	const at = () => gitIn(repo, "rev-parse", "HEAD");
	const dismiss = (
		kind: string,
		id = attempt.properties.id,
		to = ["--records", `dir:${directory}`],
		read = kind === "removed" ? ["--head", at()] : [],
	) =>
		main(
			[
				"dismiss",
				"main...feature",
				id,
				"--kind",
				kind,
				...(to.includes("--reason") ? [] : ["--reason", "R."]),
				...to,
				...read,
			],
			io,
		);
	// The command a person is given to paste, for the commit they then vouch for.
	const paste = () =>
		`melian dismiss main...feature ${attempt.properties.id} --kind removed --head ${at()} --reason R. --records dir:${directory}\n`;
	const held = async () => {
		const opened = await DirectoryRecordStore.open(directory, reviewPayloads);
		const ids = (await opened.list(changesetId)).map((each) => canonicalHash(each)).sort();
		await opened.close();
		return ids;
	};
	return {
		said,
		repo,
		directory,
		dismiss,
		held,
		at,
		paste,
		other: other.properties.id,
		push: (files: Record<string, string>) => commit(repo, files),
	};
}

describe("melian dismiss on a report of planted text", { timeout: 60_000 }, () => {
	const counts = "Only reviews from this head on count now, on your word that the text is gone.";
	const others =
		". No review counts yet: other reports of planted text still wait for an answer. melian coverage lists them.";
	const waits =
		"No review counts yet, since the text was real. Push a commit that removes it, and read that commit. If the text is gone at this one, say so with this command, by which you vouch for this commit:\n  ";
	const stays = ". A person said the text was removed, and that stands. melian coverage says which reviews count.";
	const only = (out: string, said: string) => {
		expect(out).toContain(said);
		for (const line of [counts, others, waits, stays]) if (line !== said) expect(out).not.toContain(line);
	};

	it("says that reviews count from this head on, once every report's text is said to be removed", async () => {
		const { said, dismiss, other } = await plantedRange(true);
		expect(await dismiss("removed"), said.err).toBe(0);
		only(said.out, others);
		said.out = "";
		expect(await dismiss("removed", other), said.err).toBe(0);
		only(said.out, counts);
	});

	it("says that text called real waits to be removed, and nothing of it for a false alarm", async () => {
		const { said, dismiss, paste } = await plantedRange(true);
		expect(await dismiss("wont-fix"), said.err).toBe(0);
		only(said.out, waits);
		expect(said.out).toContain(`${waits}${paste()}`);
		said.out = "";
		expect(await dismiss("false-positive"), said.err).toBe(0);
		for (const line of [waits, counts, others, stays]) expect(said.out).not.toContain(line);
	});

	it("says that a report already said to be removed stays closed, when a person then only calls it real", async () => {
		const { said, dismiss, other, push } = await plantedRange(true);
		await dismiss("removed");
		await dismiss("removed", other);
		push({ "b.ts": "later\n" });
		said.out = "";
		expect(await dismiss("wont-fix"), said.err).toBe(0);
		only(said.out, stays);
		expect(said.out).toContain(`${stays}\nThis machine holds no verdict`);
	});

	it("refuses to call removed what the change still shows, says where, and writes nothing", async () => {
		const { said, dismiss, held } = await plantedRange(false);
		const before = await held();
		expect(await dismiss("removed")).toBe(1);
		expect(said.err).toContain(
			"the change still shows the reported text in a.ts line 1, so it is not removed. Push a commit that removes it first.",
		);
		expect(said.err).toContain("https://github.com/melian-agent/melian/issues/954");
		expect(said.err).not.toContain("--kind false-positive");
		expect(await held()).toEqual(before);
	});

	it("takes a person's word for the commit they read alone, and writes nothing where the head is another", async () => {
		const { said, dismiss, held, at, push, paste } = await plantedRange(true);
		const read = at();
		push({ "b.ts": "after they read it\n" });
		const before = await held();
		expect(await dismiss("removed", undefined, undefined, ["--head", read])).toBe(1);
		expect(said.err).toContain(
			`the head is now ${at()}, not ${read}, the commit you read. Read it. If the text is gone there too, say so with this command, by which you vouch for that commit: ${paste()}`,
		);
		expect(await held()).toEqual(before);
		const needs = "dismiss takes --head <full commit ID>, the commit you read, and --kind removed needs it";
		for (const short of [[], ["--head", read.slice(0, 12)]]) {
			said.err = "";
			expect(await dismiss("removed", undefined, undefined, short)).toBe(64);
			expect(said.err).toContain(needs);
		}
		said.err = "";
		expect(await dismiss("wont-fix", undefined, undefined, ["--head", at().slice(0, 12)])).toBe(64);
		expect(said.err).toContain(needs);
		expect(await dismiss("removed"), said.err).toBe(0);
	});

	it("gives a command that a shell reads back as it was given, whatever the reason and the store hold", async () => {
		const { said, dismiss, directory } = await plantedRange(true);
		const spaced = `${directory} it's here`;
		cpSync(directory, spaced, { recursive: true });
		expect(
			await dismiss("wont-fix", undefined, ["--records", `dir:${spaced}`, "--reason", "It's real; $HOME, gone."]),
		).toBe(0);
		const given = said.out.split("\n").find((line) => line.startsWith("  melian dismiss "))!;
		const words = execFileSync("sh", ["-c", `melian() { printf '%s\\n' "$@"; }; ${given}`], { encoding: "utf8" });
		expect(words.split("\n")).toEqual(expect.arrayContaining(["It's real; $HOME, gone.", `dir:${spaced}`]));
	});

	it("takes removed with no store named only where this machine reviewed the change", async () => {
		const { said, dismiss } = await plantedRange(true);
		expect(await dismiss("removed", undefined, [])).toBe(1);
		expect(said.err).toContain("Melian has no review of");
	});

	it("answers the report of a review cut off before it finished with the finished one's", async () => {
		const { said, dismiss, other } = await plantedRange(true, true);
		await dismiss("removed", other);
		said.out = "";
		expect(await dismiss("removed"), said.err).toBe(0);
		only(said.out, counts);
	});
});

it("says that no answer reaches a report whose record names no commit", { timeout: 60_000 }, async () => {
	const { said, repo, dismiss, other, directory } = await plantedRange(true);
	const store = await DirectoryRecordStore.open(directory, reviewPayloads);
	const { id } = await Changeset.resolve(repo, "main...feature");
	const { revision: _, ...old } = (await store.list(id)).find(({ kind }) => kind === "lens")!;
	await store.add([old]);
	await store.close();
	await dismiss("removed", other);
	said.out = "";
	expect(await dismiss("removed"), said.err).toBe(0);
	expect(said.out).toContain("No review counts yet. Either a record an older Melian wrote reports the text too");
});

describe("melian dismiss on a pull request's own store", { timeout: 60_000 }, () => {
	it("writes the dismissal to melian/state, and the records alone then decide success", async () => {
		const { said, check, round, changeset, dismissals, dismiss, decided } = await reviewedElsewhere();

		expect(await dismiss(), said.err).toBe(0);

		expect(said.err).toBe("");
		expect(said.out).toMatch(
			new RegExp(
				`^Dismissed biome/lint in a\\.ts line 1 \\(${id}\\) as [^\\n]+\\.\\nmelian/review is now success: Passed\\.\\nThis machine holds no verdict of [0-9a-f]+ with the finding that it can decide again, so it decided none\\. The next review that reads the store counts the dismissal\\.\\n$`,
			),
		);
		const [made, ...others] = await dismissals();
		expect(others).toEqual([]);
		expect([made!.key, made!.payload as unknown as DismissalPayloadV3]).toEqual([
			id,
			expect.objectContaining({
				v: 3,
				kind: "wont-fix",
				reason: "Meant.",
				mitigatedBy: null,
				revision: Revision.key(changeset.revision),
				sightings: [{ round: round.id, record: check!.id, finding: expect.stringMatching(/^[0-9a-f]{64}$/) }],
			}),
		]);
		expect(await decided()).toEqual({ repository: "melian-agent/example", rounds: [[round.id, "success"]] });
	});

	it("writes several dismissals in one commit, and sets the status once", async () => {
		const others = [ofRule("biome/two", "static.biome", "P1", 2), ofRule("biome/three", "static.biome", "P1", 3)];
		const { said, github, dismissals, dismiss } = await reviewedElsewhere(false, [reported, ...others]);
		const ids = [id, ...others.map(({ properties }) => properties.id)];
		const add = vi.spyOn(GitRecordStore.prototype, "add");

		expect(await dismiss([...ids.slice(1), "--records", "git:origin"]), said.err).toBe(0);

		expect((await dismissals()).map(({ key }) => key).sort()).toEqual(ids.toSorted());
		expect(add).toHaveBeenCalledOnce();
		expect(said.out.match(/^Dismissed/gm)).toHaveLength(3);
		expect(said.out.match(/^melian\/review is now success: Passed\.$/gm)).toHaveLength(1);
		expect(github.statuses.map(({ state }) => state)).toEqual(["success"]);
	});

	it("answers for the version it read, though another command fetches a later one meanwhile", async () => {
		const { said, repo, changeset, dismissals, dismiss } = await reviewedElsewhere();
		const fetched = vi.mocked(targets.fetchedPullRequest).getMockImplementation()!;
		vi.mocked(targets.fetchedPullRequest).mockImplementationOnce(async (...given) => {
			const read = await fetched(...given);
			gitIn(repo, "checkout", "--quiet", "feature");
			commit(repo, { "a.ts": "3\n" });
			gitIn(repo, "update-ref", "refs/melian/pull/7/head", "HEAD");
			return read;
		});
		const { head } = changeset.revision;

		expect(await dismiss(["--head", head, "--records", "git:origin"]), said.err).toBe(0);

		const [made] = await dismissals();
		expect((made!.payload as unknown as DismissalPayloadV3).revision).toBe(Revision.key(changeset.revision));
	});

	it("makes one record of a report named beside the finding it was merged into", async () => {
		const { said, dismissals, dismiss } = await reviewedElsewhere(false, [reported, beside]);

		expect(await dismiss(["--only", beside.properties.id, "--records", "git:origin"]), said.err).toBe(0);

		expect((await dismissals()).map(({ key }) => key)).toEqual([id, beside.properties.id].sort());
		expect(said.out).not.toContain("Still live");
		const whole = await reviewedElsewhere(false, [reported, beside]);
		expect(await whole.dismiss([beside.properties.id, "--records", "git:origin"])).toBe(0);
		expect((await whole.dismissals()).map(({ key }) => key)).toEqual([id, beside.properties.id].sort());
	});

	it("decides failure from the records until the dismissal lands", async () => {
		const { dismiss, decided, round } = await reviewedElsewhere();
		await targets.fetchedPullRequest("", {} as never, 7);
		expect((await decided()).rounds).toEqual([[round.id, "failure"]]);
		await dismiss();
		expect((await decided()).rounds).toEqual([[round.id, "success"]]);
	});

	it("says that the store failed, and may hold the record, when the push is refused", async () => {
		const { said, remote, dismissals, dismiss } = await reviewedElsewhere();
		const hook = join(remote, "hooks", "pre-receive");
		writeFileSync(hook, "#!/bin/sh\nexit 1\n");
		chmodSync(hook, 0o755);

		expect(await dismiss()).toBe(1);

		expect(said.out).toBe("");
		expect(said.err).toMatch(
			/^melian: the dismissal is not recorded, because the record store git:origin failed: melian\/state refused or failed the write \(\w+\); the store may hold its record, so run the command again\n$/,
		);
		rmSync(hook);
		expect(await dismissals()).toEqual([]);
		expect(await dismiss()).toBe(0);
	});

	it("answers from the store alone when this machine's storage holds no review of the head", async () => {
		const { said, dismissals, dismiss, storage } = await reviewedElsewhere();
		await storage();

		expect(await dismiss(), said.err).toBe(0);

		expect(said.out).toContain("so it decided none");
		expect(await dismissals()).toHaveLength(1);
	});

	it("writes nothing to the store when it already holds the dismissal in the same words", async () => {
		const { said, dismissals, dismiss } = await reviewedElsewhere();
		expect(await dismiss(), said.err).toBe(0);
		const add = vi.spyOn(GitRecordStore.prototype, "add");

		expect(await dismiss(), said.err).toBe(0);

		expect(add).not.toHaveBeenCalled();
		expect(await dismissals()).toHaveLength(1);
	});

	it("says whose dismissal in the store it replaces, and what that one said", async () => {
		const { said, dismissals, dismiss, mitigated } = await reviewedElsewhere();
		vi.stubEnv("GIT_AUTHOR_NAME", "Ana");
		expect(await dismiss(), said.err).toBe(0);
		said.out = "";
		vi.stubEnv("GIT_AUTHOR_NAME", "Ben");

		expect(await mitigated("a.ts"), said.err).toBe(0);

		expect(said.out).toMatch(
			/^Updated the dismissal of biome\/lint [^\n]+ as Ben <[^\n]+>\.\nIt replaces what Ana <[^\n]+> said of [0-9a-f]{16}, wont-fix: Meant\.\nmelian\/review is now success: Passed\.\nThis machine/,
		);
		expect(await dismissals()).toHaveLength(2);
	});

	it("fetches nothing without --records, and says when this machine has no review", async () => {
		const { said, dismiss, storage } = await reviewedElsewhere();
		await targets.fetchedPullRequest("", {} as never, 7);
		vi.mocked(targets.fetchedPullRequest).mockClear();

		expect(await dismiss([])).toBe(1);
		const absent = said.err;
		await storage();
		said.err = "";
		expect(await dismiss([])).toBe(1);

		expect(absent).toContain("melian review");
		expect(said.err).toBe(absent);
		expect(targets.fetchedPullRequest).not.toHaveBeenCalled();
	});

	it.each([
		[
			new DismissError("storeFailed", "Raw.", { ...where, cause: new Error("full") }),
			"melian: the dismissal is not recorded, because the record store git:origin failed: full; the store may hold its record, so run the command again\n",
		],
		[new DismissError("reviewChanged", "The review changed.", where), "melian: The review changed.\n"],
		[new Error("Something else."), "melian: Something else.\n"],
	])("says why this machine's own verdict was not decided again: %s", async (error, message) => {
		const { said, dismissals, dismiss, storage } = await reviewedElsewhere();
		await storage();
		// It is opened first to read the reports of planted text stored here.
		const open = DismissHarness.open.bind(DismissHarness);
		vi.spyOn(DismissHarness, "open").mockRejectedValue(error).mockImplementationOnce(open);

		expect(await dismiss()).toBe(1);

		expect([said.out, said.err]).toEqual(["", message]);
		expect(await dismissals()).toEqual([]);
	});

	it("lists each report merged into the finding: dismissed with it or, with --only, still live", async () => {
		const line = `  tsc/ts2322 from static.tsc (${beside.properties.id})\n`;
		const cases = [
			{ only: ["--only"], lists: `Still live, merged with it before:\n${line}`, keys: [id] },
			{
				only: [],
				lists: `Also dismissed, as reports adjudication merged into it:\n${line}To dismiss one report alone, run melian dismiss with --only.\n`,
				keys: [id, beside.properties.id].sort(),
			},
		];
		for (const { only, lists, keys } of cases) {
			const { said, dismissals, dismiss } = await reviewedElsewhere(false, [reported, beside]);
			expect(await dismiss([...only, "--records", "git:origin"]), said.err).toBe(0);
			expect(said.out.slice(said.out.indexOf("\n") + 1).startsWith(`${lists}melian/review is now `), said.out).toBe(
				true,
			);
			expect((await dismissals()).map(({ key }) => key)).toEqual(keys);
		}
	});

	it("says why the store's records refuse the dismissal", async () => {
		const { said, dismissals, mitigated } = await reviewedElsewhere();

		expect(await mitigated("gone.ts")).toBe(1);

		expect(said).toEqual({
			out: "",
			err: "melian: the head holds no regular file at gone.ts, which the dismissal names\n",
		});
		expect(await dismissals()).toEqual([]);
	});

	it.each([
		[
			"git",
			"unreachable",
			new RecordError("unreachable", "git's own words"),
			"melian/state refused or failed the write (unreachable)",
		],
		["git", "unexpected", new Error("Anything else"), "Anything else"],
		["dir", "unreachable", new RecordError("unreachable", "The directory's words"), "The directory's words"],
	] as const)(
		"names a %s store's %s failure by its code alone where git could have worded it, and closes it",
		async (kind, _, error, message) => {
			const { repo } = await reviewedElsewhere();
			const Store = kind === "git" ? GitRecordStore : DirectoryRecordStore;
			const add = vi.spyOn(Store.prototype, "add").mockRejectedValue(error);
			const closed = vi.spyOn(Store.prototype, "close");
			const store = await RecordSource.resolve(kind === "git" ? "git:origin" : `dir:${scratch()}`, repo, repo);

			await expect(store.add([], repo, { ...process.env, MELIAN_STATE_DIR: scratch() })).rejects.toThrow(
				expect.objectContaining({ message }),
			);

			expect(add).toHaveBeenCalledOnce();
			expect(closed).toHaveBeenCalledOnce();
		},
	);

	it("refuses a fork's head, and writes nothing", async () => {
		const { said, dismissals, dismiss } = await reviewedElsewhere(true);

		expect(await dismiss()).toBe(1);

		expect(said.err).toContain("and this head is in someone/example");
		expect(await dismissals()).toEqual([]);
	});
});

// Issue #806: the status comes from the shared records, and a dismissal moves it with no review.
// Pull request #7 as its fetched refs give it, with the rules its base holds now.
const atRefs = async (repo: string, id: string) =>
	(await Changeset.resolve(repo, "refs/melian/pull/7/base...refs/melian/pull/7/head")).withId(id);

// A commit on `branch`, made from main, whose rules resolve a finding by `table`. The merge base stays where it was.
async function rulesOf(repo: string, branch: string, table: string) {
	gitIn(repo, "checkout", "--quiet", "-B", branch, "main");
	const policy = `trust:\n  writers: true\ntiers:\n  full: [static.biome]\nresolution: { ${table} }\n`;
	const made = commit(repo, { "melian.yaml": policy });
	gitIn(repo, "checkout", "--quiet", "feature");
	return made;
}

describe("melian status review", { timeout: 60_000 }, () => {
	const shared = ["--records", "git:origin"];

	it("prints what the records decide, whose they are and what was read, and sets nothing", async () => {
		const { said, github, changeset, status } = await reviewedElsewhere();
		expect(await status(...shared), said.err).toBe(0);
		expect(JSON.parse(said.out)).toEqual({
			state: "failure",
			description: "Blocked by 1 finding",
			repository: "melian-agent/example",
			base: changeset.revision.base,
			head: changeset.revision.head,
			files: { changed: 1, read: 0 },
		});
		expect(github.statuses).toEqual([]);
	});

	it("goes from failure to success once a dismissal lands, asking no model", async () => {
		const { said, github, changeset, status, dismiss } = await reviewedElsewhere();
		expect(await status(...shared, "--post"), said.err).toBe(0);
		expect(await dismiss(), said.err).toBe(0);
		expect(said.out).toContain("melian/review is now success: Passed.\n");
		const { base, head } = changeset.revision;
		const set = { sha: head, context: "melian/review", target_url: "https://github.com/melian-agent/example/pull/7" };
		expect(github.statuses).toMatchObject([
			{ ...set, state: "failure", description: `Blocked by 1 finding; base ${base}` },
			{ ...set, state: "success", description: `Passed; base ${base}` },
		]);
	});

	it.each([
		["leaves it blocking", "nit: silent", { state: "failure", description: "Blocked by 1 finding" }],
		[
			"asks for a read of it",
			"P1: acknowledge",
			{ state: "success", description: "Passed; 1 finding to acknowledge" },
		],
	])(
		"resolves a check's finding by a table changed since its round, beside a round that lacks it: %s",
		async (_, table, expected) => {
			const { said, repo, status, share, changeset } = await reviewedElsewhere();
			await share([]);
			gitIn(repo, "checkout", "--quiet", "main");
			commit(repo, {
				"melian.yaml": `trust:\n  writers: true\ntiers:\n  full: [static.biome]\nresolution: { ${table} }\n`,
			});
			const moved = gitIn(repo, "rev-parse", "main");
			gitIn(repo, "checkout", "--quiet", "feature");
			const { pullRequest } = await targets.fetchedPullRequest("", {} as never, 7);
			vi.spyOn(targets, "fetchedPullRequest").mockImplementation(async () => {
				gitIn(repo, "update-ref", "refs/melian/pull/7/base", moved);
				return { pullRequest, changeset: await atRefs(repo, changeset.id) };
			});
			expect(await status(...shared), said.err).toBe(0);
			expect(JSON.parse(said.out)).toMatchObject(expected);
		},
	);

	it("still counts what blocks in a round whose checks main has added to since", async () => {
		const { said, repo, status, share, changeset } = await reviewedElsewhere();
		await share([]);
		gitIn(repo, "checkout", "--quiet", "main");
		commit(repo, { "melian.yaml": "trust:\n  writers: true\ntiers:\n  full: [static.biome, static.tsc]\n" });
		const moved = gitIn(repo, "rev-parse", "main");
		gitIn(repo, "checkout", "--quiet", "feature");
		const { pullRequest } = await targets.fetchedPullRequest("", {} as never, 7);
		vi.spyOn(targets, "fetchedPullRequest").mockImplementation(async () => {
			gitIn(repo, "update-ref", "refs/melian/pull/7/base", moved);
			return { pullRequest, changeset: await atRefs(repo, changeset.id) };
		});
		expect(await status(...shared), said.err).toBe(0);
		expect(JSON.parse(said.out)).toMatchObject({ state: "failure", description: "Blocked by 1 finding" });
	});

	it("keeps the dismissal, and says what sets the status, where the login may not", async () => {
		const { said, provider, dismissals, dismiss } = await reviewedElsewhere();
		vi.spyOn(provider, "setStatus").mockRejectedValue(new Error("Resource not accessible"));
		expect(await dismiss()).toBe(0);
		expect(await dismissals()).toHaveLength(1);
		expect(said.out).not.toContain("melian/review");
		expect(said.err).toBe(
			`melian: the dismissal is shared, and melian/review could not be settled: Resource not accessible; melian status review "#7" --post, with the same --records and a login that may set one, decides it again\n`,
		);
	});

	it("says no status it did not set, where reading the records again fails once it has set one", async () => {
		const { said, github, provider, dismiss } = await reviewedElsewhere();
		const set = provider.setStatus.bind(provider);
		vi.spyOn(provider, "setStatus").mockImplementation(async (...given) => {
			await set(...given);
			vi.spyOn(RecordSource.prototype, "read").mockRejectedValue(new CliError("melian/state gave no answer"));
		});
		expect(await dismiss()).toBe(0);
		expect(github.statuses.map(({ state }) => state)).toEqual(["success"]);
		expect(said.out).not.toContain("melian/review");
		expect(said.err).toContain(
			"melian/review could not be settled: it was set to success, and then could not be decided again: Not reviewed: melian/state gave no answer; melian status review",
		);
	});

	it.each([
		[
			"adds a check",
			{ "melian.yaml": "trust:\n  writers: true\ntiers:\n  full: [static.biome, static.tsc]\n" },
			"differs from what the tier",
		],
		["no longer loads", { "melian.yaml": "tiers: [" }, "the base's policy does not load (invalidYaml)"],
		["holds a lens that does not load", { ".melian/lenses/x/LENS.md": "none" }, "the base's policy does not load ("],
	])("sets the status again when the base's policy %s while it sets it", async (_, change, why) => {
		const { said, github, provider, repo, round, status } = await reviewedElsewhere(false, [
			ofRule("biome/lint", "static.biome", "P2"),
		]);
		const set = provider.setStatus.bind(provider);
		const { pullRequest, changeset } = await targets.fetchedPullRequest("", {} as never, 7);
		vi.spyOn(provider, "setStatus").mockImplementation(async (...given) => {
			await set(...given);
			gitIn(repo, "checkout", "--quiet", "main");
			if (github.statuses.length === 1) commit(repo, change as Record<string, string>);
			const moved = gitIn(repo, "rev-parse", "main");
			gitIn(repo, "checkout", "--quiet", "feature");
			vi.spyOn(targets, "fetchedPullRequest").mockImplementation(async () => {
				gitIn(repo, "update-ref", "refs/melian/pull/7/base", moved);
				return { pullRequest, changeset: await atRefs(repo, changeset.id) };
			});
		});
		// As the workflow asks, naming a round the records hold, which says nothing of the policy.
		expect(await status(...shared, "--post", "--round", round.id), said.err).toBe(0);
		expect(github.statuses).toMatchObject([
			{ state: "success" },
			{ state: "error", description: expect.stringContaining(why) },
		]);
	});

	it("sets nothing where the records lack the round it is told to count", async () => {
		const { said, github, round, status, land } = await reviewedElsewhere();
		await land("a", [], true);
		expect(await status(...shared, "--post", "--round", "a".repeat(64))).toBe(1);
		expect(said.err).toBe(`melian: melian/state does not hold round ${"a".repeat(64)}, so no status was decided\n`);
		expect(github.statuses).toEqual([]);
		expect(await status(...shared, "--post", "--round", round.id)).toBe(0);
		expect(github.statuses).toMatchObject([{ state: "failure" }]);
	});

	it("sets nothing where the records hold no round of the version, and it is told to count one", async () => {
		const reviewed = await reviewedElsewhere();
		await pushed(reviewed);
		expect(await reviewed.status(...shared, "--post", "--round", "a".repeat(64))).toBe(1);
		expect(reviewed.said.err).toContain("the record store holds no round of");
		gitIn(reviewed.repo, "--git-dir", reviewed.remote, "update-ref", "-d", "refs/heads/melian/state");
		reviewed.said.err = "";
		expect(await reviewed.status(...shared, "--post", "--round", "a".repeat(64))).toBe(1);
		expect(reviewed.said.err).toBe("melian: origin has no melian/state, so it holds no round\n");
		expect(reviewed.github.statuses).toEqual([]);
	});

	it.each([
		["", false],
		[", for the revision it was given", true],
	])("sets the status again when a record lands while it sets it%s", async (_, given) => {
		const { said, github, provider, status, dismiss } = await reviewedElsewhere();
		const { base, head } = (await targets.fetchedPullRequest("", {} as never, 7)).changeset.revision;
		const expected = given ? ["--expect-base", base, "--expect-head", head] : [];
		const set = provider.setStatus.bind(provider);
		let landed = false;
		vi.spyOn(provider, "setStatus").mockImplementation(async (...each) => {
			await set(...each);
			if (landed) return;
			landed = true;
			await dismiss();
		});
		expect(await status(...shared, "--post", ...expected), said.err).toBe(0);
		expect(github.statuses.at(-1)).toMatchObject({ state: "success" });
		expect(github.statuses.map(({ state }) => state)).toEqual(["failure", "success", "success"]);
	});

	// A push of a file no finding cites, which no round of the store has reviewed.
	async function pushed({ github, repo, provider }: Awaited<ReturnType<typeof reviewedElsewhere>>) {
		const pull = await targets.fetchedPullRequest("", {} as never, 7);
		commit(repo, { "b.ts": "3\n" });
		const next = (await Changeset.resolve(repo, "main...feature")).withId(pull.changeset.id);
		moveTo(github, next);
		vi.spyOn(targets, "fetchedPullRequest").mockImplementation(async () => {
			gitIn(repo, "update-ref", "refs/melian/pull/7/head", next.revision.head);
			return { pullRequest: await provider.pullRequest(7), changeset: next };
		});
	}

	it("decides the records of the head it sets, though another command fetches a newer one meanwhile", async () => {
		const { github, repo, status, share, said } = await reviewedElsewhere();
		const { changeset } = await targets.fetchedPullRequest("", {} as never, 7);
		commit(repo, { "b.ts": "3\n" });
		const newer = (await Changeset.resolve(repo, "main...feature")).withId(changeset.id);
		await share([], newer);
		const { ofPullRequest } = RecordSource;
		vi.spyOn(RecordSource, "ofPullRequest").mockImplementation(async (...given) => {
			const source = await ofPullRequest.apply(RecordSource, given);
			gitIn(repo, "update-ref", "refs/melian/pull/7/head", newer.revision.head);
			return source;
		});
		expect(await status(...shared, "--post"), said.err).toBe(0);
		expect(github.statuses).toMatchObject([{ state: "failure", sha: changeset.revision.head }]);
	});

	it("sets a status once where the pull request moved after it", async () => {
		const reviewed = await reviewedElsewhere();
		const { said, github, provider, status, land } = reviewed;
		const set = provider.setStatus.bind(provider);
		vi.spyOn(provider, "setStatus").mockImplementation(async (...given) => {
			await set(...given);
			await land("a");
			await pushed(reviewed);
		});
		expect(await status(...shared, "--post"), said.err).toBe(0);
		expect(github.statuses).toMatchObject([{ state: "failure" }]);
	});

	it("sets the status again for the new base where the base alone moved after it", async () => {
		const reviewed = await reviewedElsewhere();
		const { said, github, provider, repo, status } = reviewed;
		const { pullRequest, changeset } = await targets.fetchedPullRequest("", {} as never, 7);
		// The base moves once main takes in the pull request's own commit.
		const now = changeset.revision.head;
		const moved = (await Changeset.resolve(repo, `${now}...${now}`)).withId(changeset.id);
		const set = provider.setStatus.bind(provider);
		vi.spyOn(provider, "setStatus").mockImplementation(async (...given) => {
			await set(...given);
			vi.spyOn(targets, "fetchedPullRequest").mockResolvedValue({ pullRequest, changeset: moved });
		});
		expect(await status(...shared, "--post"), said.err).toBe(0);
		expect(github.statuses.map(({ description }) => description?.split("; base ")[1])).toEqual([
			changeset.revision.base,
			now,
		]);
	});

	it.each([
		["", false],
		[", for the revision it was given", true],
	])(
		"leaves no status by the old branch's rules, nor the new one's, once the pull request moves%s",
		async (_, given) => {
			const { said, github, provider, repo, status } = await reviewedElsewhere();
			const { pullRequest, changeset } = await targets.fetchedPullRequest("", {} as never, 7);
			const { base, head } = changeset.revision;
			// The other branch starts where main is, so nothing but its name and rules tells the two apart.
			const release = await rulesOf(repo, "release", "P1: advisory");
			const set = provider.setStatus.bind(provider);
			vi.spyOn(provider, "setStatus").mockImplementation(async (...each) => {
				await set(...each);
				vi.spyOn(targets, "fetchedPullRequest").mockImplementation(async () => {
					gitIn(repo, "update-ref", "refs/melian/pull/7/base", release);
					return {
						pullRequest: { ...pullRequest, base: { ...pullRequest.base, ref: "release", sha: release } },
						changeset: await atRefs(repo, changeset.id),
					};
				});
			});
			const expected = given ? ["--expect-base", base, "--expect-head", head] : [];
			expect(await status(...shared, "--post", ...expected)).toBe(1);
			expect(said.err).toContain("the pull request moved to release while its status was set; decide it again");
			expect(github.statuses).toMatchObject([
				{ state: "failure" },
				{
					state: "error",
					description: expect.stringContaining("it moved to another branch; decide its status again"),
				},
			]);
		},
	);

	it("sets a status once where records that land under it change nothing it says", async () => {
		const { said, github, provider, status, land } = await reviewedElsewhere();
		const set = provider.setStatus.bind(provider);
		vi.spyOn(provider, "setStatus").mockImplementation(async (...given) => {
			await set(...given);
			await land("a");
		});
		expect(await status(...shared, "--post"), said.err).toBe(0);
		expect(github.statuses).toMatchObject([{ state: "failure" }]);
	});

	it("gives up once records have changed the answer under it six times, and says so", async () => {
		const { said, github, provider, status, land } = await reviewedElsewhere();
		const set = provider.setStatus.bind(provider);
		vi.spyOn(provider, "setStatus").mockImplementation(async (...given) => {
			await set(...given);
			const count = github.statuses.length;
			await land("0123456789"[count]!, [plantedAt(count + 1)]);
		});
		expect(await status(...shared, "--post")).toBe(1);
		expect(said.err).toContain("the pull request's records keep moving; decide its status again");
		expect(github.statuses).toHaveLength(7);
		expect(github.statuses.at(-1)).toMatchObject({
			state: "error",
			description: expect.stringMatching(
				/^Not reviewed: its records kept moving; decide its status again; base [0-9a-f]{40}$/,
			),
		});
	});

	const plantedAt = (line: number, snippet = `line ${line}`) =>
		Finding.create({
			rule: "melian/injection-attempt",
			message: "Text tells a reviewer what to report",
			file: "a.ts",
			startLine: line,
			snippet,
			occurrence: 0,
			severity: "P1",
			cause: "introduced",
			failureScenario: "A reviewer obeys it",
			source: { check: "lens.correctness", version: "0123456789ab@careful" },
			explanation: { what: "Planted", whyHere: "Here", whatToDo: "Remove it" },
		}).toJSON();
	const planted = plantedAt(1, "2");

	it("counts a record no round of the version names, as every record counts", async () => {
		const { said, land, status, dismiss } = await reviewedElsewhere();
		expect(await dismiss()).toBe(0);
		await land("a", [planted]);
		said.out = "";
		expect(await status(...shared), said.err).toBe(0);
		expect(JSON.parse(said.out)).toMatchObject({
			state: "failure",
			description: "Blocked by 1 finding",
		});
	});

	it("sets nothing where reading the records fails for a reason that is not theirs", async () => {
		const { said, github, status } = await reviewedElsewhere();
		vi.spyOn(RecordSource.prototype, "read").mockRejectedValue(new TypeError("a fault of Melian's own"));
		expect(await status(...shared, "--post")).toBe(1);
		expect(said.err).toContain("a fault of Melian's own");
		expect([said.out, github.statuses]).toEqual(["", []]);
	});

	const only = "is only available for";
	const [base, head] = [
		["--expect-base", "a".repeat(40)],
		["--expect-head", "b".repeat(40)],
	] as const;
	it.each<[string[], string]>([
		[["status", "review", "main...feature", "--records", "git:origin"], "takes a pull request such as"],
		[["status", "other"], "status takes merge-group or review"],
		[["status", "merge-group", "--post"], "status merge-group takes --head and --base alone"],
		[["status", "merge-group", "--records", "git:origin"], "status merge-group takes --head and --base alone"],
		[["status", "merge-group", "--round", "a".repeat(64)], "status merge-group takes --head and --base alone"],
		[["status", "merge-group", ...base, ...head], "status merge-group takes --head and --base alone"],
		[["status", "review", "#7", "--records", "git:origin", "--round", "abc"], "--round takes a round's ID"],
		[["status", "review", "#7", "--records", "git:origin", "--round", "a".repeat(65)], "--round takes a round's ID"],
		[
			["status", "review", "#7", "--records", "git:origin", "--round", `${"a".repeat(64)}z`],
			"--round takes a round's ID",
		],
		[["review", "#7", "--round", "a".repeat(64)], `--round ${only} findings, compare and status review`],
		[["findings", "#7", "--post"], `--post ${only} status review`],
		[["telemetry", "#7", "--records", "git:origin"], `--records ${only} review, findings, dismiss, coverage and`],
		[["findings", "#7", ...base], "--expect-base and --expect-head are only available for"],
		[["findings", "#7", ...head], "--expect-base and --expect-head are only available for"],
		[
			["status", "review", "#7", "--records", "git:origin", ...base],
			"takes --expect-base and --expect-head together",
		],
	])("refuses %j as a command it cannot read", async (given, why) => {
		const { said, io } = await reviewedElsewhere();
		expect(await main(given, io)).toBe(64);
		expect(said.err).toContain(why);
	});

	it.each([[["status", "merge-group"]], [["telemetry", "#7"]]])("reads %j as it did", async (given) => {
		const { said, io } = await reviewedElsewhere();
		expect(await main(given, { ...io, env: { ...io.env, GITHUB_EVENT_PATH: "/absent" } })).toBe(1);
		expect(said.err).not.toMatch(/takes|only available/);
	});

	it("sets nothing for a dismissal where no round reviewed the version", async () => {
		const reviewed = await reviewedElsewhere();
		await reviewed.land("a", [planted], true);
		await pushed(reviewed);
		const answer = ["--kind", "false-positive", "--reason", "A test.", ...shared];
		expect(await main(["dismiss", "#7", planted.properties.id, ...answer], reviewed.io), reviewed.said.err).toBe(0);
		expect(await reviewed.dismissals()).toHaveLength(1);
		expect(reviewed.github.statuses).toEqual([]);
		expect(reviewed.said.out).not.toContain("melian/review");
		expect(reviewed.said.err).toContain("could not be settled: Not reviewed: the record store holds no round of");
	});

	it("says the records of a pull request are archived, and which commit took them off, once they are removed", async () => {
		const reviewed = await reviewedElsewhere();
		const { said, repo, status, dismiss, io } = reviewed;
		const git = (...args: string[]) => gitIn(repo, "--git-dir", reviewed.remote, ...args);
		const tip = git("rev-parse", "melian/state");
		const gone = git("commit-tree", "4b825dc642cb6eb9a060e54bf8d69288fbee4904", "-p", tip, "-m", "melian: retire");
		git("update-ref", "refs/heads/melian/state", gone);
		const day = new Date(Number(git("show", "-s", "--format=%ct", gone)) * 1000).toISOString().slice(0, 10);
		const archived = `melian: the records of #7 are archived: commit ${gone} took them off melian/state on ${day}, and git keeps them in the commit before it\n`;
		expect(await status(...shared, "--post", "--round", "a".repeat(64))).toBe(1);
		expect(said.err).toBe(archived);
		said.err = "";
		expect(await dismiss()).toBe(1);
		expect(said.err).toBe(archived);
		said.err = "";
		expect(await main(["coverage", "#7", "--records", "git:origin"], io)).toBe(0);
		expect(said.err).toBe(archived);
		said.err = "";
		expect(await main(["coverage", "#7"], io)).toBe(0);
		expect(said.err).toBe("");
	});

	it("says records are archived, and leaves out a date no calendar here holds", async () => {
		const { said, repo, remote, dismiss } = await reviewedElsewhere();
		const git = (...args: string[]) => gitIn(repo, "--git-dir", remote, ...args);
		const tip = git("rev-parse", "melian/state");
		vi.stubEnv("GIT_COMMITTER_DATE", "@253402300800 +0000");
		const gone = git("commit-tree", "4b825dc642cb6eb9a060e54bf8d69288fbee4904", "-p", tip, "-m", "melian: retire");
		git("update-ref", "refs/heads/melian/state", gone);
		expect(await dismiss()).toBe(1);
		expect(said.err).toBe(
			`melian: the records of #7 are archived: commit ${gone} took them off melian/state, and git keeps them in the commit before it\n`,
		);
	});

	it("says nothing is archived where the store holds other records of the pull request, or never held any", async () => {
		const { said, repo, remote, dismiss, io, status } = await reviewedElsewhere();
		// Fetches the pull request, which coverage does not.
		expect(await status(...shared)).toBe(0);
		expect(await main(["coverage", "#7", "--records", "git:origin"], io)).toBe(0);
		expect(said.err).toBe("");
		gitIn(repo, "--git-dir", remote, "update-ref", "-d", "refs/heads/melian/state");
		expect(await main(["coverage", "#7", "--records", "git:origin"], io)).toBe(0);
		expect(said.err).toBe("");
		expect(await dismiss()).toBe(1);
		expect(said.err).toContain("share that review first");
	});

	it("sets error where the store holds no round of the version", async () => {
		const reviewed = await reviewedElsewhere();
		const { said, github, status } = reviewed;
		await pushed(reviewed);
		expect(await status(...shared, "--post"), said.err).toBe(0);
		expect(github.statuses).toMatchObject([
			{ state: "error", description: expect.stringContaining("Not reviewed: the record store holds no round of") },
		]);
	});

	it.each([
		["a directory of records", ["--records", "dir:/tmp"], 1, "nothing says whose records a directory holds"],
		["a remote of another repository", ["--records", "git:fork"], 1, "not the pull request's own repository"],
		["a remote no server authenticates", ["--records", "git:plain"], 1, "which authenticates no server"],
		["no store", [], 64, "takes --records"],
	])("refuses %s, and sets nothing", async (_, given, code, why) => {
		const { said, github, repo, status } = await reviewedElsewhere();
		gitIn(repo, "remote", "add", "fork", "https://github.com/someone/example.git");
		gitIn(repo, "remote", "add", "plain", "http://github.com/melian-agent/example.git");
		expect(await status(...given, "--post")).toBe(code);
		expect(said.err).toContain(why);
		expect(github.statuses).toEqual([]);
	});

	it("refuses a pull request that moved from the revision it was asked about, and sets nothing", async () => {
		const { said, github, changeset, status } = await reviewedElsewhere();
		const moved = ["--expect-base", changeset.revision.base, "--expect-head", "a".repeat(40)];
		expect(await status(...shared, "--post", ...moved)).toBe(1);
		expect(said.err).toContain("so its status was not decided");
		expect(github.statuses).toEqual([]);
	});

	it("refuses a fork's head, and sets nothing", async () => {
		const { said, github, status } = await reviewedElsewhere(true);
		expect(await status(...shared, "--post")).toBe(1);
		expect(said.err).toContain("whose head is in its own repository");
		expect(github.statuses).toEqual([]);
	});
});

// Issue #941: one machine's own review makes the status of a team that shares its reviews stricter, never looser.
describe("melian publish where reviews are shared", { timeout: 60_000 }, () => {
	// Each state it set, once: it sets one before it posts, and again with the ledger's address.
	const states = ({ github }: Awaited<ReturnType<typeof reviewedElsewhere>>) => [
		...new Set(github.statuses.map(({ state }) => state)),
	];
	const other = ofRule("biome/other");
	// The usual finding with `report` merged into it.
	const mergedWith = ({ ruleId, properties }: typeof other) => {
		const merged = {
			id: properties.id,
			ruleId,
			path: properties.path,
			line: 1,
			check: "static.biome",
			severity: "P1",
		};
		return { ...reported, properties: { ...reported.properties, alsoReportedAs: [merged] } } as typeof reported;
	};

	it("stays red over a blocking shared review this machine's clean one never saw, and posts the comments", async () => {
		const reviewed = await reviewedElsewhere();
		await reviewed.own([]);
		expect(await reviewed.publish(), reviewed.said.err).toBe(0);
		expect(states(reviewed)).toEqual(["failure"]);
		expect(reviewed.github.reviews).toHaveLength(1);
		expect(reviewed.said.out).toContain(
			"Status failure: Blocked by 1 finding, as every review this repository shares decides it together.",
		);
	});

	// Nothing is posted and no status is set, and what is missing is named with the way to share it.
	const refuses = async (reviewed: Awaited<ReturnType<typeof reviewedElsewhere>>, id: string) => {
		reviewed.github.statuses.length = 0;
		expect(await reviewed.publish()).toBe(1);
		expect([reviewed.github.statuses, reviewed.github.reviews]).toEqual([[], []]);
		const { base, head } = reviewed.changeset.revision;
		expect(reviewed.said.err).toBe(
			`melian: this review is not published, since no review this repository shares holds ${id} as it does here, so the status could turn green over it; share this review first, then publish: melian review "#7" --no-walkthrough --records dir:<folder>, then melian records relay "#7" --from dir:<folder> --expect-base ${base} --expect-head ${head}; if it is shared already, a later shared review answered what it found, and this one stays unpublished\n`,
		);
	};

	it.each(["P1", "P2", "P3"] as const)(
		"refuses a %s finding no shared review holds, and posts it once one does",
		async (severity) => {
			const reviewed = await reviewedElsewhere();
			await reviewed.dismiss();
			const mine = ofRule("biome/other", "static.biome", severity);
			await reviewed.own([mine]);
			await refuses(reviewed, mine.properties.id);
			await reviewed.share([mine]);
			expect(await reviewed.publish(), reviewed.said.err).toBe(0);
			expect(states(reviewed)).toEqual([severity === "P1" ? "failure" : "success"]);
			expect(reviewed.github.reviews).toHaveLength(1);
		},
	);

	it("names every finding it refuses for, one that blocks and one to read alike", async () => {
		const reviewed = await reviewedElsewhere();
		// On another line, or the two would merge into one.
		const read = ofRule("biome/style", "static.biome", "P2", 9);
		await reviewed.own([other, read]);
		expect(await reviewed.publish()).toBe(1);
		expect(reviewed.said.err).toContain(
			`holds ${other.properties.id}, ${read.properties.id} as it does here, so the status could turn green over them;`,
		);
	});

	it("refuses a finding of which the shared reviews hold only one of two merged reports", async () => {
		const reviewed = await reviewedElsewhere();
		await reviewed.own([mergedWith(other)]);
		await refuses(reviewed, id);
	});

	it("posts a finding that a shared record holds, though no round names that record yet", async () => {
		const reviewed = await reviewedElsewhere();
		await reviewed.dismiss();
		await reviewed.land("a", [planted]);
		await reviewed.own([planted]);
		// Planted text waits on this machine too, whoever shares it, which local-records.test.ts holds.
		vi.spyOn(LocalRecords.prototype, "waiting").mockResolvedValue(await PlantedWait.in(reviewed.changeset, []));
		reviewed.github.statuses.length = 0;
		expect(await reviewed.publish(), reviewed.said.err).toBe(0);
		expect(states(reviewed)).toEqual(["failure"]);
	});

	it("says there is nothing to publish where this machine holds no review", async () => {
		const reviewed = await reviewedElsewhere();
		expect(await reviewed.publish()).toBe(1);
		expect(reviewed.said.err).toMatch(/^melian: .*melian review/);
		expect(reviewed.said.err).not.toContain("holds");
		expect(reviewed.github.statuses).toEqual([]);
	});

	it("sets an error for a review with nothing to post where the shared records cannot be read", async () => {
		const reviewed = await reviewedElsewhere();
		await reviewed.own([]);
		vi.spyOn(RecordSource.prototype, "read").mockRejectedValue(new CliError("melian/state could not be read"));
		expect(await reviewed.publish(), reviewed.said.err).toBe(0);
		expect(states(reviewed)).toEqual(["error"]);
	});

	it.each([
		["dismissed with it, and no milder", "P1", 1, 0, "P1"],
		["dismissed with it as a worse one", "P1", 1, 0, "P2"],
		["dismissed with it as a milder one", "P2", 1, 1, "P1"],
		["dismissed apart from it, on other lines", "P1", 9, 1, "P1"],
	] as const)("weighs a report merged into a dismissed finding: %s", async (_, severity, line, code, here) => {
		const answered = ofRule("tsc/ts2322", "static.tsc", severity, line);
		const reviewed = await reviewedElsewhere(false, [reported, answered]);
		expect(await reviewed.dismiss(), reviewed.said.err).toBe(0);
		expect(await reviewed.dismiss(undefined, answered.properties.id), reviewed.said.err).toBe(0);
		const own = mergedWith(answered);
		own.properties.alsoReportedAs![0]!.severity = here;
		await reviewed.own([own]);
		expect(await reviewed.publish(), reviewed.said.err).toBe(code);
		if (code === 1) expect(reviewed.github.reviews).toEqual([]);
	});

	it.each([
		["P1: acknowledge", 1],
		["nit: silent", 0],
	])("compares a finding with the shared reviews by the rules main has now: %s", async (table, code) => {
		const reviewed = await reviewedElsewhere();
		await reviewed.own([reported]);
		const { pullRequest, changeset } = await targets.fetchedPullRequest("", {} as never, 7);
		const now = await rulesOf(reviewed.repo, "newer", table);
		reviewed.github.pull.base.sha = now;
		// The clone keeps the rules of its review until the pull request is fetched again.
		gitIn(reviewed.repo, "update-ref", "refs/melian/pull/7/base", changeset.revision.base);
		const fetched = async () => {
			gitIn(reviewed.repo, "update-ref", "refs/melian/pull/7/base", now);
			const base = { ...pullRequest.base, sha: now };
			return { pullRequest: { ...pullRequest, base }, changeset: await atRefs(reviewed.repo, changeset.id) };
		};
		expect(await reviewed.publish(undefined, changeset.revision.base, fetched), reviewed.said.err).toBe(code);
		expect(reviewed.github.reviews).toHaveLength(1 - code);
		if (code === 1)
			expect(reviewed.said.err).toContain(`no review this repository shares holds ${id} as it does here`);
	});

	it.each([
		["P3", "P1", 1],
		["P2", "P2", 0],
	] as const)(
		"takes a %s report merged into a shared blocking one for no more than it is, of %s here",
		async (severity, here, code) => {
			const merged = ofRule("tsc/ts2322", "static.tsc", severity);
			const reviewed = await reviewedElsewhere(false, [reported, merged]);
			await reviewed.own([ofRule("tsc/ts2322", "static.tsc", here)]);
			expect(await reviewed.publish(), reviewed.said.err).toBe(code);
			expect(reviewed.github.reviews).toHaveLength(1 - code);
		},
	);

	it("refuses a merged report of no known severity, though a dismissal answered it", async () => {
		const answered = ofRule("tsc/ts2322", "static.tsc", "P1");
		const reviewed = await reviewedElsewhere(false, [reported, answered]);
		expect(await reviewed.dismiss(), reviewed.said.err).toBe(0);
		expect(await reviewed.dismiss(undefined, answered.properties.id), reviewed.said.err).toBe(0);
		const own = mergedWith(answered);
		delete own.properties.alsoReportedAs![0]!.severity;
		await reviewed.own([own]);
		await refuses(reviewed, id);
	});

	it("asks nothing of a dismissed report that a finding only lists beside itself", async () => {
		const reviewed = await reviewedElsewhere();
		const own = mergedWith(other);
		own.properties.alsoReportedAs![0]!.dismissed = true;
		await reviewed.own([own]);
		expect(await reviewed.publish(), reviewed.said.err).toBe(0);
	});

	it("publishes only the review it checked", async () => {
		const reviewed = await reviewedElsewhere();
		await reviewed.own([]);
		// Another process finished a review once this one was checked, so what is stored is no longer what was checked.
		const code = await reviewed.publish(async (checked) => {
			Object.assign(checked, { findings: { ...checked.findings, advisory: [Finding.from(other)] } });
		});
		expect(code).toBe(1);
		expect(reviewed.said.err).toContain("a newer round exists or its verdict changed; run melian publish");
		expect([reviewed.github.statuses, reviewed.github.reviews]).toEqual([[], []]);
	});

	it.each([
		["head", "is at", "but Melian reviewed"],
		["base", "now diffs from", "run melian review"],
	])("asks for a new review, not to share the old one, once the %s has moved", async (side, ...says) => {
		const reviewed = await reviewedElsewhere();
		await reviewed.own([other]);
		const { base } = reviewed.github.pull;
		const pushed = commit(reviewed.repo, { "a.ts": "3\n" });
		if (side === "head") moveTo(reviewed.github, await Changeset.resolve(reviewed.repo, `${base.sha}...${pushed}`));
		expect(await reviewed.publish(undefined, side === "base" ? pushed : undefined)).toBe(1);
		for (const each of says) expect(reviewed.said.err).toContain(each);
		expect(reviewed.said.err).not.toContain("share this review");
	});

	it.each(["head", "base"])("finishes a publication whose %s moves once its last status is set", async (side) => {
		const reviewed = await reviewedElsewhere();
		await reviewed.own([]);
		const answered = await targets.fetchedPullRequest("", {} as never, 7);
		const { base, head } = answered.changeset.revision;
		const pushed = commit(reviewed.repo, { "a.ts": "3\n" });
		// The base moves once main takes in the pull request's own commit.
		const range = side === "head" ? `${base}...${pushed}` : `${head}...${head}`;
		const moved = (await Changeset.resolve(reviewed.repo, range)).withId(answered.changeset.id);
		const { setStatus } = reviewed.provider;
		let set = 0;
		vi.spyOn(reviewed.provider, "setStatus").mockImplementation(async (...given) => {
			await setStatus.apply(reviewed.provider, given);
			set += 1;
			// Two statuses make a publication, one before its review and one after its ledger.
			if (set === 2) vi.spyOn(targets, "fetchedPullRequest").mockResolvedValue({ ...answered, changeset: moved });
		});
		expect(await reviewed.publish(), reviewed.said.err).toBe(0);
		expect(reviewed.github.statuses.map(({ sha }) => sha)).toEqual([head, head]);
	});

	it("compares nothing with the reviews of a head pushed before it asks for them", async () => {
		const reviewed = await reviewedElsewhere();
		await reviewed.own([other]);
		const { pullRequest, changeset } = await targets.fetchedPullRequest("", {} as never, 7);
		const sha = commit(reviewed.repo, { "a.ts": "3\n" });
		const fetched = async () => ({ pullRequest: { ...pullRequest, head: { ...pullRequest.head, sha } }, changeset });
		expect(await reviewed.publish(undefined, changeset.revision.base, fetched)).toBe(1);
		expect(reviewed.said.err).toContain("so its status was not decided");
		expect(reviewed.said.err).not.toContain("share this review");
	});

	it("sets no status on a head pushed while it publishes", async () => {
		const reviewed = await reviewedElsewhere();
		await reviewed.own([]);
		const pushed = commit(reviewed.repo, { "a.ts": "3\n" });
		const moved = await Changeset.resolve(reviewed.repo, `main...${pushed}`);
		const fetched = targets.fetchedPullRequest;
		const answered = await fetched("", {} as never, 7);
		const code = await reviewed.publish(async () => {
			vi.spyOn(targets, "fetchedPullRequest").mockResolvedValue({
				pullRequest: { ...answered.pullRequest, head: { ...answered.pullRequest.head, sha: pushed } },
				changeset: moved.withId(answered.changeset.id),
			});
		});
		expect([code, reviewed.github.statuses]).toEqual([1, []]);
		expect(reviewed.said.err).toContain("its status was not decided");
	});

	it("refuses a finding that an earlier publication, cut off before it posted, still holds", async () => {
		const reviewed = await reviewedElsewhere();
		await reviewed.dismiss();
		await reviewed.own([other]);
		const unshared = vi.spyOn(PullRequestStatus.prototype, "unshared").mockResolvedValueOnce([]);
		const post = vi.spyOn(reviewed.provider, "postReview").mockRejectedValueOnce(new Error("socket hang up"));
		expect(await reviewed.publish()).toBe(1);
		unshared.mockRestore();
		post.mockRestore();
		await reviewed.own([]);
		reviewed.said.err = "";
		expect(await reviewed.publish()).toBe(1);
		expect(reviewed.said.err).toContain(
			`an earlier publication of this head was cut off and would now post ${other.properties.id}, which no review this repository shares holds`,
		);
		expect(reviewed.github.reviews).toHaveLength(0);
	});

	it("shows the error a publication ends in, over what the shared reviews decide", async () => {
		const reviewed = await reviewedElsewhere();
		await reviewed.dismiss();
		await reviewed.own([]);
		vi.spyOn(reviewed.provider, "postReview").mockRejectedValue(new Error("Unprocessable Entity (422)"));
		for (let turn = 0; turn < 3; turn++) expect(await reviewed.publish()).toBe(1);
		expect(reviewed.said.err).toContain("set the status to error");
		expect(reviewed.github.statuses.at(-1)).toMatchObject({
			state: "error",
			description: expect.stringContaining("Melian could not post its review"),
		});
	});

	it("links the status to the ledger, as a publication of a repository that shares nothing does", async () => {
		const reviewed = await reviewedElsewhere();
		await reviewed.own([]);
		expect(await reviewed.publish(), reviewed.said.err).toBe(0);
		expect(reviewed.github.statuses.at(-1)!.target_url).toMatch(/\/pull\/7#issuecomment-\d+$/);
	});

	it("decides the status again when it publishes the same review again", async () => {
		const reviewed = await reviewedElsewhere();
		await reviewed.dismiss();
		await reviewed.own([]);
		expect(await reviewed.publish(), reviewed.said.err).toBe(0);
		expect(reviewed.github.statuses.at(-1)).toMatchObject({ state: "success" });
		await reviewed.share([other]);
		expect(await reviewed.publish(), reviewed.said.err).toBe(0);
		expect(reviewed.github.statuses.at(-1)).toMatchObject({ state: "failure" });
	});

	it("refuses a finding to read here that is only advice in the shared reviews", async () => {
		const reviewed = await reviewedElsewhere(false, [ofRule("biome/lint", "static.biome", "P3")]);
		await reviewed.own([ofRule("biome/lint", "static.biome", "P2")]);
		await refuses(reviewed, id);
	});

	it("says why a review cannot be shared, where no writer is known to have pushed the head", async () => {
		const reviewed = await reviewedElsewhere();
		reviewed.github.permissions = { [reviewed.github.login]: "read" };
		await reviewed.own([other]);
		expect(await reviewed.publish()).toBe(1);
		expect(reviewed.said.err).toContain(
			`the status could turn green over it; it cannot be shared while ${reviewed.github.login} has read permission on the repository: have someone with write permission push the head, then review it again`,
		);
		expect(reviewed.github.statuses).toEqual([]);
	});

	it("sets the status from this machine's review alone for a pull request into another branch", async () => {
		const reviewed = await reviewedElsewhere();
		reviewed.github.defaultBranch = "trunk";
		gitIn(reviewed.repo, "--git-dir", reviewed.remote, "update-ref", "-d", "refs/heads/melian/state");
		await reviewed.own([other]);
		expect(await reviewed.publish(), reviewed.said.err).toBe(0);
		expect(states(reviewed)).toEqual(["failure"]);
		expect(reviewed.said.out).not.toContain("shares decides it together");
	});

	it("asks for a new review there, where the repository shares one of an earlier head alone", async () => {
		const reviewed = await reviewedElsewhere();
		reviewed.github.defaultBranch = "trunk";
		const { github, repo } = reviewed;
		const answered = await targets.fetchedPullRequest("", {} as never, 7);
		commit(repo, { "b.ts": "3\n" });
		const next = (await Changeset.resolve(repo, "main...feature")).withId(answered.changeset.id);
		moveTo(github, next);
		await reviewed.own([]);
		// This machine reviewed the earlier head, so it is asked to review again, and not told of a shared review.
		expect(await reviewed.publish()).toBe(1);
		expect(reviewed.said.err).toContain("but Melian reviewed");
	});

	it.each([
		["shares nothing", "", 0],
		["shares its reviews", "trust:\n  writers: true\n", 1],
	])("weighs there a store it cannot read, where the repository %s", async (_, trust, code) => {
		const reviewed = await reviewedElsewhere(false, [reported], trust);
		reviewed.github.defaultBranch = "trunk";
		await reviewed.own([]);
		vi.spyOn(RecordSource, "ofTarget").mockRejectedValue(new CliError("origin authenticates no server"));
		expect(await reviewed.publish(), reviewed.said.err).toBe(code);
		expect(reviewed.github.reviews).toHaveLength(1 - code);
	});

	it("refuses there a head the repository shares a review of, whose status it would replace", async () => {
		const reviewed = await reviewedElsewhere();
		reviewed.github.defaultBranch = "trunk";
		// The shared review was of this head from another base, as the pull request had before it moved.
		const { base, head } = (await targets.fetchedPullRequest("", {} as never, 7)).changeset.revision;
		gitIn(reviewed.repo, "--git-dir", reviewed.remote, "update-ref", "-d", "refs/heads/melian/state");
		await reviewed.landAt({ base: "a".repeat(40), head });
		await reviewed.landAt({ base, head: base });
		await reviewed.own([]);
		expect(await reviewed.publish()).toBe(1);
		expect(reviewed.said.err).toBe(
			"melian: this review is not published: the pull request merges into main, and this repository already shares a review of its head made for trunk, whose status this one alone would replace; publish once it merges into trunk again, or has a new head\n",
		);
		expect([reviewed.github.statuses, reviewed.github.reviews]).toEqual([[], []]);
	});

	it("refuses where no review of the version is shared at all", async () => {
		const reviewed = await reviewedElsewhere();
		gitIn(reviewed.repo, "--git-dir", reviewed.remote, "update-ref", "-d", "refs/heads/melian/state");
		await reviewed.own([other]);
		await refuses(reviewed, other.properties.id);
	});

	it("refuses a finding that blocks here and that the shared reviews only ask a person to read", async () => {
		const reviewed = await reviewedElsewhere(false, [ofRule("biome/lint", "static.biome", "P2")]);
		await reviewed.own([reported]);
		await refuses(reviewed, id);
	});

	it("posts a finding to acknowledge here that the shared reviews block on", async () => {
		const reviewed = await reviewedElsewhere();
		await reviewed.own([ofRule("biome/lint", "static.biome", "P2")]);
		expect(await reviewed.publish(), reviewed.said.err).toBe(0);
		expect(states(reviewed)).toEqual(["failure"]);
	});

	it("counts a dismissal the shared records hold of a finding this machine still has open", async () => {
		const reviewed = await reviewedElsewhere();
		await reviewed.dismiss();
		await reviewed.own([reported]);
		reviewed.github.statuses.length = 0;
		expect(await reviewed.publish(), reviewed.said.err).toBe(0);
		expect(states(reviewed)).toEqual(["success"]);
	});

	it("refuses where a report merged into a dismissed finding is not dismissed itself", async () => {
		const reviewed = await reviewedElsewhere();
		await reviewed.dismiss();
		await reviewed.own([mergedWith(other)]);
		await refuses(reviewed, id);
	});

	it("refuses a finding whose dismissal is of other lines", async () => {
		const reviewed = await reviewedElsewhere();
		await reviewed.dismiss();
		const [{ physicalLocation }] = reported.locations as [(typeof reported)["locations"][number]];
		const region = { ...physicalLocation.region, startLine: 9, endLine: 9 };
		const locations = [{ physicalLocation: { ...physicalLocation, region } }];
		await reviewed.own([{ ...reported, locations } as typeof reported]);
		await refuses(reviewed, id);
	});

	it("sets the status from this machine's review alone where the head's repository is gone", async () => {
		const reviewed = await reviewedElsewhere();
		const { pullRequest } = reviewed.provider;
		vi.spyOn(reviewed.provider, "pullRequest").mockImplementation(async (number) => {
			const { head, ...rest } = await pullRequest.call(reviewed.provider, number);
			return { ...rest, head: { sha: head.sha, ref: head.ref } } as Awaited<ReturnType<typeof pullRequest>>;
		});
		await reviewed.own([]);
		expect(await reviewed.publish(), reviewed.said.err).toBe(0);
		expect(states(reviewed)).toEqual(["success"]);
	});

	it("posts nothing where the shared records cannot be read, and says so", async () => {
		const reviewed = await reviewedElsewhere();
		await reviewed.own([other]);
		vi.spyOn(RecordSource.prototype, "read").mockRejectedValue(new CliError("melian/state could not be read"));
		expect(await reviewed.publish()).toBe(1);
		expect(reviewed.said.err).toBe("melian: melian/state could not be read\n");
		expect([reviewed.github.statuses, reviewed.github.reviews]).toEqual([[], []]);
	});

	it("counts a review that lands while it posts, when it sets the status again", async () => {
		const reviewed = await reviewedElsewhere();
		await reviewed.dismiss();
		await reviewed.own([]);
		reviewed.github.statuses.length = 0;
		const post = reviewed.provider.postReview.bind(reviewed.provider);
		vi.spyOn(reviewed.provider, "postReview").mockImplementation(async (draft) => {
			await reviewed.land("a", [planted]);
			return post(draft);
		});
		expect(await reviewed.publish(), reviewed.said.err).toBe(0);
		expect(states(reviewed)).toEqual(["success", "failure"]);
	});

	it("leaves the status to the shared reviews where this machine's own did not finish", async () => {
		const reviewed = await reviewedElsewhere();
		await reviewed.dismiss();
		await reviewed.own([], false);
		reviewed.github.statuses.length = 0;
		expect(await reviewed.publish(), reviewed.said.err).toBe(0);
		expect(states(reviewed)).toEqual(["success"]);
	});

	it.each([
		["the line is not written", "", false, "success"],
		["the line is false", "trust:\n  writers: false\n", false, "error"],
		["the head is a fork's, whose shared reviews never count", "trust:\n  writers: true\n", true, "success"],
	])("sets the status from this machine's review alone, as before, where %s", async (_, trust, fork, state) => {
		const reviewed = await reviewedElsewhere(fork, [reported], trust);
		await reviewed.own([]);
		expect(await reviewed.publish(), reviewed.said.err).toBe(0);
		expect(states(reviewed)).toEqual([state]);
		expect(reviewed.said.out).toContain(`Status ${state}: `);
		expect(reviewed.said.out).not.toContain("shares decides it together");
	});

	it("is an error, never green, where melian/state is gone", async () => {
		const reviewed = await reviewedElsewhere();
		gitIn(reviewed.repo, "--git-dir", reviewed.remote, "update-ref", "-d", "refs/heads/melian/state");
		await reviewed.own([]);
		expect(await reviewed.publish(), reviewed.said.err).toBe(0);
		expect(states(reviewed)).toEqual(["error"]);
		expect(reviewed.github.statuses[0]).toMatchObject({
			description: expect.stringContaining("has no melian/state"),
		});
	});
});
