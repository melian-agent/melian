import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	Changeset,
	canonicalHash,
	DirectoryRecordStore,
	type DismissalPayloadV3,
	Finding,
	pullRequestChangesetId,
	RecordError,
	Revision,
	reviewPayloads,
	SharedRecord,
} from "@melian-agent/core";
import { createGitHubProvider } from "@melian-agent/github";
import { backgroundContext as context, DismissError, DismissHarness } from "@melian-agent/pipeline";
import { GitRecordStore } from "@melian-agent/state-git";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeGitHub } from "../../github/test/fixtures/fake-github.ts";
import { moveTo, pullRequestState } from "../../github/test/fixtures/scenario.ts";
import { configsFor } from "../../pipeline/src/configurations.ts";
import { TreePairs } from "../../pipeline/src/file-coverage.ts";
import { ReviewRecords } from "../../pipeline/src/review-records.ts";
import { baseAndHead, commit, gitIn, isolatedGitEnv } from "../../pipeline/test/fixtures/repo.ts";
import { decideRecords } from "../src/commands.ts";
import { main } from "../src/main.ts";
import { RecordSource } from "../src/record-source.ts";
import { openStorage, storagePath } from "../src/repository.ts";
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

const ofRule = (rule: string, check = "static.biome", severity: "P1" | "P2" = "P1") =>
	Finding.create({
		rule,
		message: "Wrong result",
		file: "a.ts",
		startLine: 1,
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

// Pull request #7, whose one round, made on another machine, stands on its repository's melian/state.
async function reviewedElsewhere(fork = false, sightings = [reported]) {
	const policy = "trust:\n  writers: true\ntiers:\n  full: [static.biome]\n";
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
	return {
		repo,
		said,
		remote,
		check,
		round,
		changeset,
		dismissals: () =>
			withState(async (store) =>
				[...(await store.read(changeset.id)).records]
					.map((each) => SharedRecord.parseEnvelope(each))
					.filter(({ kind }) => kind === "dismissal"),
			),
		dismiss: (records: readonly string[] = ["--records", "git:origin"]) =>
			main(["dismiss", "#7", id, "--kind", "wont-fix", "--reason", "Meant.", ...records], io),
		mitigated: (path: string) =>
			main(
				[
					...["dismiss", "#7", id, "--kind", "mitigated-elsewhere", "--mitigated-by", path],
					...["--reason", "Meant.", "--records", "git:origin"],
				],
				io,
			),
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
	// A run no round names, whose report no dismissal can name.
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
	const others = "This report is closed, and no review counts yet: other reports of planted text still wait";
	const waits =
		"No review counts yet, since the text was real. Push a commit that removes it, and read that commit. If the text is gone at this one, say so with this command, by which you vouch for this commit:\n  ";
	const stays = "This report stays closed: a person said the text was removed, and that still stands.";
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
		for (const line of [waits, counts, others]) expect(said.out).not.toContain(line);
	});

	it("says that a report already said to be removed stays closed, when a person then only calls it real", async () => {
		const { said, dismiss, other, push } = await plantedRange(true);
		await dismiss("removed");
		await dismiss("removed", other);
		push({ "b.ts": "later\n" });
		said.out = "";
		expect(await dismiss("wont-fix"), said.err).toBe(0);
		only(said.out, stays);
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
		const needs = "dismiss takes --kind removed with --head <full commit ID>, the commit you read, and only then";
		for (const short of [[], ["--head", read.slice(0, 12)]]) {
			said.err = "";
			expect(await dismiss("removed", undefined, undefined, short)).toBe(64);
			expect(said.err).toContain(needs);
		}
		said.err = "";
		expect(await dismiss("wont-fix", undefined, undefined, ["--head", at()])).toBe(64);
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

	it("takes removed with a store alone", async () => {
		const { said, dismiss } = await plantedRange(true);
		expect(await dismiss("removed", undefined, [])).toBe(64);
		expect(said.err).toContain("dismiss takes --kind removed with --records <store>, and only then");
	});

	it("says that a report of a review cut off before it finished cannot be answered", async () => {
		const { said, dismiss, other } = await plantedRange(true, true);
		await dismiss("removed", other);
		said.out = "";
		expect(await dismiss("removed"), said.err).toBe(0);
		expect(said.out).toContain(
			"No review counts yet. Either a review cut off before it finished reported the text too, or git could not say which reviews came after this commit.",
		);
	});
});

describe("melian dismiss on a pull request's own store", { timeout: 60_000 }, () => {
	it("writes the dismissal to melian/state, and the records alone then decide success", async () => {
		const { said, check, round, changeset, dismissals, dismiss, decided } = await reviewedElsewhere();

		expect(await dismiss(), said.err).toBe(0);

		expect(said.err).toBe("");
		expect(said.out).toMatch(
			new RegExp(
				`^Dismissed biome/lint in a\\.ts line 1 \\(${id}\\) as [^\\n]+\\.\\nThis machine holds no verdict of [0-9a-f]+ with the finding that it can decide again, so it decided none\\. The next review that reads the store counts the dismissal\\.\\n$`,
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
			/^Updated the dismissal of biome\/lint [^\n]+ as Ben <[^\n]+>\.\nIt replaces what Ana <[^\n]+> said of [0-9a-f]{16}, wont-fix: Meant\.\nThis machine/,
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
		vi.spyOn(DismissHarness, "open").mockRejectedValue(error);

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
			expect(said.out.slice(said.out.indexOf("\n") + 1).startsWith(`${lists}This machine`), said.out).toBe(true);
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
