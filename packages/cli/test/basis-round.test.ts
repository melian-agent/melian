import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	Changeset,
	ChangesetError,
	type CheckRecord,
	DirectoryRecordStore,
	type DismissalKind,
	Lens,
	loadConfig,
	MemoryRecordStore,
	type RecordEnvelope,
	Revision,
	reviewPayloads,
	SharedRecord,
	Standards,
	type Verdict,
} from "@melian-agent/core";
import { createGitHubProvider } from "@melian-agent/github";
import type { ReasonedDismissal } from "@melian-agent/pipeline";
import * as pipeline from "@melian-agent/pipeline";
import {
	backgroundContext as context,
	createMemoryStorage,
	createReviewRegistry,
	DismissHarness,
	openHarness,
	openReviewHarness,
	publishExtension,
	publishReview,
	type ReviewHarness,
	readVerdict,
	recordDismissal,
	reviewChangeset,
	runChecks,
	TreePairs,
} from "@melian-agent/pipeline";
import {
	createFakeModels,
	fauxAssistantMessage,
	fauxToolCall,
	scriptConversations,
	type VerifierScript,
} from "@melian-agent/pipeline/testing";
import { GitRecordStore } from "@melian-agent/state-git";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { fakeGitHub } from "../../github/test/fixtures/fake-github.ts";
import { moveTo, pullRequestState } from "../../github/test/fixtures/scenario.ts";
import type { AdjudicationTaskInput } from "../../pipeline/src/adjudication.ts";
import { VerdictDocument } from "../../pipeline/src/adjudication.ts";
import { ReviewIndex } from "../../pipeline/src/review-index.ts";
import type { CountedSighting } from "../../pipeline/src/settled-round.ts";
import type * as instructions from "../../pipeline/src/verification-instructions.ts";
import { verifierMarker } from "../../pipeline/src/verification-instructions.ts";
import { commit, createRepository, gitIn, lines, removeRepository } from "../../pipeline/test/fixtures/repo.ts";
import type { Io } from "../src/commands.ts";
import { decideRecords, ReviewSource } from "../src/commands.ts";
import { main } from "../src/main.ts";
import { OwedAnswer } from "../src/owed-answer.ts";
import { RecordSource } from "../src/record-source.ts";
import { openStorage, pullRequestRefs, storagePath } from "../src/repository.ts";
import { pooled } from "../src/review-status.ts";
import { SharedDismissals } from "../src/shared-dismissal.ts";
import { pullRequestChangeset } from "../src/target.ts";

// The version of the verifier's instructions a review runs under, while it is not this checkout's own.
const build = vi.hoisted(() => ({ verifier: undefined as string | undefined }));
vi.mock("../../pipeline/src/verification-instructions.ts", async (original) => {
	const actual = await original<typeof instructions>();
	return {
		...actual,
		get verifierVersion() {
			return build.verifier ?? actual.verifierVersion;
		},
	};
});

// Issue #861: a review that acts on a store's answer decides what `melian findings` later decides from that store.

const policy =
	"tiers:\n  full: [lens.correctness]\nmodels:\n  medium: { model: fake/heavy }\n  heavy: { model: fake/heavy }\n  verifier: { model: fake/judge }\ntrust:\n  writers: true\n";
const thirty = (name: string, edits: Record<number, string> = {}) =>
	lines(...Array.from({ length: 30 }, (_, index) => edits[index + 1] ?? `${name} ${index + 1}`));
const report = {
	file: "a.ts",
	line: 5,
	rule: "wrong-result",
	severity: "P1",
	explanation: { what: "Line 5 is wrong.", why: "This change rewrote it.", fix: "Restore it." },
	failureScenario: "A caller that reads line 5 gets the wrong text.",
	evidence: [{ file: "a.ts", line: 5, role: "cause" }],
};
type Report = typeof report;

let repo: string;
// Beside the checkout, whose every file a push commits.
let outside: string;
let remote: string;
let env: NodeJS.ProcessEnv;
type Machine = { harness: Pick<ReviewHarness, "harness" | "close">; fake: ReturnType<typeof createFakeModels> };
const open: Machine["harness"][] = [];

beforeEach(() => {
	repo = createRepository();
	commit(repo, { "melian.yaml": policy, "a.ts": thirty("a"), "b.ts": thirty("b") });
	gitIn(repo, "checkout", "--quiet", "-b", "feature");
	commit(repo, { "a.ts": thirty("a", { 5: "a five" }), "b.ts": thirty("b", { 5: "b five" }) });
	outside = realpathSync(mkdtempSync(join(tmpdir(), "melian-basis-")));
	remote = join(outside, "remote.git");
	gitIn(repo, "init", "--quiet", "--bare", remote);
	// Newer git detaches automatic maintenance after a push, which can still be writing into the remote as it is removed.
	gitIn(repo, "--git-dir", remote, "config", "maintenance.auto", "false");
	gitIn(repo, "remote", "add", "shared", remote);
	gitIn(repo, "checkout", "--quiet", "--detach", "main");
	env = { XDG_CONFIG_HOME: join(outside, "config"), PI_CODING_AGENT_DIR: join(outside, "pi") };
});

afterEach(async () => {
	for (const each of open.splice(0)) await each.close(context);
	vi.restoreAllMocks();
	removeRepository(repo);
	rmSync(outside, { recursive: true, force: true });
});

// Pushes `files` to the feature branch, leaving the head checked out nowhere.
function push(files: Record<string, string>): void {
	gitIn(repo, "checkout", "--quiet", "feature");
	commit(repo, files);
	gitIn(repo, "checkout", "--quiet", "--detach", "main");
}

async function withRemote<T>(use: (store: GitRecordStore) => Promise<T>): Promise<T> {
	const store = await GitRecordStore.open({ directory: join(outside, "writer"), remote, payloads: reviewPayloads });
	try {
		return await use(store);
	} finally {
		await store.close();
	}
}

async function host(storage: Parameters<typeof openReviewHarness>[0] = createMemoryStorage()): Promise<Machine> {
	const fake = createFakeModels({ provider: "fake", models: [{ id: "heavy" }, { id: "judge" }] });
	const harness = await openReviewHarness(storage, fake.review, { retry: false, checkout: repo });
	open.push(harness);
	return { harness, fake };
}

type Round = {
	readonly reports?: readonly Report[];
	readonly verifier?: VerifierScript | false;
	readonly on?: Machine;
	// The store the answer is read from: melian/state by default, `null` for a full review.
	readonly owedFrom?: null;
	// What the store the review writes to holds already.
	readonly holding?: readonly RecordEnvelope[];
	// The records of static checks the caller hands in, which prove no run of their own, or `run` to run the tier's.
	readonly checks?: readonly CheckRecord[] | "run";
	// The files the lens reads: every changed one by default.
	readonly reads?: readonly string[];
	// Whether the branch is pull request #7, so its verdict may be published.
	readonly pull?: true;
	// The text that names the lens whose replies are scripted.
	readonly marker?: string;
	// What the tests lens reports, where the policy runs it beside the lens whose replies are scripted.
	readonly beside?: readonly Report[];
	// Whether the policy is main's as it is now, as a pull request's is, and not the merge base's.
	readonly now?: true;
	// Whether the review shares nothing, as one run without --records.
	readonly unshared?: true;
};

// One review of the branch as it stands, its records then relayed to the remote's melian/state.
async function review({
	reports = [],
	verifier = {},
	on,
	owedFrom,
	holding = [],
	checks = [],
	reads,
	pull,
	marker = "You are the correctness reviewer",
	beside,
	now,
	unshared,
}: Round = {}) {
	const machine = on ?? (await host());
	const { fake } = machine;
	const changeset = await Changeset.resolve(repo, "main...feature");
	const commit = now ? gitIn(repo, "rev-parse", "main") : changeset.revision.base;
	const source = { kind: "revision", commit } as const;
	const paths = changeset.revision.paths();
	const { config } = await loadConfig(repo, source, ".");
	const script = (match: string, made: readonly Report[]) => ({
		match,
		replies: [
			fauxAssistantMessage([fauxToolCall("read_diff", { paths: [...(reads ?? paths)] })], {
				stopReason: "toolUse",
			}),
			made.length === 0
				? fauxAssistantMessage("No findings.")
				: fauxAssistantMessage(
						made.map((each) => fauxToolCall("report_finding", each)),
						{ stopReason: "toolUse" },
					),
			fauxAssistantMessage("Done."),
		],
	});
	const requests = scriptConversations(
		fake,
		[
			script(marker, reports),
			...(beside === undefined ? [] : [script("You are the tests reviewer", beside)]),
			...(verifier === false ? [{ match: verifierMarker, replies: [] }] : []),
		],
		verifier === false ? {} : verifier,
	);
	const owed =
		owedFrom === null
			? undefined
			: (
					await OwedAnswer.read({
						changeset,
						source,
						store: await RecordSource.resolve("git:shared", repo, repo),
						env,
					})
				).owed();
	const store = new MemoryRecordStore({ payloads: reviewPayloads });
	await store.add([...holding]);
	const before = new Set(holding.map((each) => SharedRecord.parseEnvelope(each).id));
	const outcome = await reviewChangeset({
		harness: machine.harness.harness,
		changeset,
		config,
		lenses: await Lens.load(repo, source, paths),
		standards: await Standards.load(repo, source, paths),
		models: fake.review,
		policy: source,
		checks:
			checks !== "run"
				? checks
				: (
						await runChecks(
							machine.harness.harness,
							{
								rootConversationId: (await machine.harness.harness.root(context)).id,
								changeset,
								config,
								source,
								tier: "full",
							},
							context,
						)
					).records,
		...(unshared ? {} : { records: store }),
		...(pull === undefined
			? {}
			: {
					origin: {
						kind: "pull-request" as const,
						repository: { owner: "melian-agent", name: "example" },
						pullRequest: 7,
						base: changeset.revision.base,
						head: changeset.revision.head,
					},
				}),
		...(owed === undefined ? {} : { owed }),
	}).then(
		({ verdict }) => verdict,
		(error: { verdict?: Verdict }) => {
			if (error.verdict === undefined) throw error;
			return error.verdict;
		},
	);
	const written = await store.list(changeset.id);
	const id = written
		.map((each) => SharedRecord.parseEnvelope(each))
		.find((each) => each.kind === "round" && !before.has(each.id))?.id;
	return {
		machine,
		changeset,
		verdict: outcome,
		written,
		id,
		asked: (requests[verifierMarker] ?? []).length,
		input: async () => {
			const { harness: inner } = machine.harness;
			const index = await inner.snapshot(ReviewIndex, (await inner.root(context)).id, context);
			const { input } = index!.reviews[Revision.key(changeset.revision)]!.adjudication!;
			return JSON.parse(input) as AdjudicationTaskInput;
		},
		stored: async () => {
			const { harness: inner } = machine.harness;
			return (await readVerdict(inner, (await inner.root(context)).id, Revision.key(changeset.revision), context))!;
		},
		relay: () => withRemote((git) => git.add(written)),
	};
}

type Printed = {
	status: string;
	blocking: boolean;
	notRun: { name: string; reason?: string }[];
	findings: Record<string, unknown[]>;
	dismissed: unknown[];
	refuted?: unknown[];
};

// What a verdict decided, whole but for the checks' own records: the two name a gap in their own words.
const decided = (verdict: Verdict | Printed) => {
	const { status, blocking, findings, dismissed, refuted, notRun } = JSON.parse(JSON.stringify(verdict)) as Printed;
	return { status, blocking, findings, dismissed, refuted, notRun: notRun.map(({ name }) => name) };
};

// What `melian findings` decides for the round `id` from the remote as it stands.
async function later(id: string | undefined): Promise<Printed> {
	const io = {
		cwd: repo,
		env,
		color: false,
		stdout: vi.fn<(text: string) => void>(),
		stderr: vi.fn<(text: string) => void>(),
	} satisfies Io;
	expect(await main(["findings", "main...feature", "--records", "git:shared", "--json"], io)).toBe(0);
	const rounds = JSON.parse(io.stdout.mock.calls.map(([text]) => text).join("")) as {
		round: string;
		verdict: Printed;
	}[];
	return rounds.find(({ round }) => round === id)!.verdict;
}

type Reviewed = Awaited<ReturnType<typeof review>>;

// Relays the round and holds that a later reader decides what the review did. Gives what both decided, in short.
async function agreed(round: Reviewed) {
	await round.relay();
	expect(decided(await later(round.id))).toEqual(decided(round.verdict));
	return state(round.verdict);
}
const state = (verdict: Verdict) => verdict.reviewStatus().state;
const ids = (findings: readonly { id: string }[]) => findings.map(({ id }) => id);
const shown = (verdict: Verdict) => ids(Object.values(verdict.findings).flat());

// Dismisses `id` on the host that made `round`, writing to melian/state unless `local`.
async function dismiss(
	{ machine, changeset }: Reviewed,
	id: string,
	{ local = false, mitigatedBy, kind }: { local?: boolean; mitigatedBy?: string[]; kind?: DismissalKind } = {},
) {
	const said = {
		by: "Ana <ana@melian.invalid>",
		reason: "Handled.",
		at: new Date().toISOString(),
		...(mitigatedBy === undefined
			? { kind: kind ?? ("false-positive" as const) }
			: { kind: "mitigated-elsewhere" as const, mitigatedBy }),
	};
	const shared = local ? undefined : await sharedBy(changeset, id, said);
	return await recordDismissal({
		harness: machine.harness.harness,
		revision: changeset.revision,
		id,
		dismissal: said,
		repoRoot: repo,
		...(shared === undefined ? {} : { records: { findings: shared.each.get(id)!.answers, write: shared.write } }),
	});
}

// The dismissal of `id` as the store's records alone make it, on a machine that need hold no review.
async function sharedBy(changeset: Changeset, id: string, said: ReasonedDismissal): Promise<SharedDismissals> {
	const base = { kind: "revision", commit: changeset.revision.base } as const;
	const remote = await RecordSource.resolve("git:shared", repo, repo);
	const unknown = async () => "unknown";
	return SharedDismissals.in(remote, ReviewSource.of(changeset, base), env, [id], said, false, unknown);
}

const second: Report = {
	...report,
	file: "b.ts",
	rule: "null-dereference",
	evidence: [{ file: "b.ts", line: 5, role: "cause" }],
};

describe("a review that acts on the answer of melian/state", { timeout: 60_000 }, () => {
	it("shares a review that finished without --records once it is run again with it, asking no model", async () => {
		const machine = await host();
		const alone = await review({ reports: [report], owedFrom: null, on: machine, unshared: true });
		expect(alone.written).toEqual([]);
		// A model asked now would report nothing, and no verifier would answer.
		const again = await review({ verifier: false, owedFrom: null, on: machine });
		expect([again.asked, shown(again.verdict)]).toEqual([0, shown(alone.verdict)]);
		expect(await agreed(again)).toBe("failure");
	});

	it("carries an earlier round's confirmed finding, asking no verifier, and decides what a later reader does", async () => {
		await (await review({ reports: [report], owedFrom: null })).relay();

		const round = await review();

		expect(round.asked).toBe(0);
		expect(round.verdict.ran?.map(({ name }) => name) ?? []).not.toContain("lens.correctness");
		expect(await agreed(round)).toBe("failure");
		expect(shown(round.verdict)).toHaveLength(1);
	});

	it.each([
		["refuted", "success"],
		["confirmed", "failure"],
	] as const)("decides an earlier round's open finding by the verdict asked now: %s", async (verdict, expected) => {
		const first = await review({ reports: [report], verifier: false, owedFrom: null });
		await first.relay();
		const id = shown(first.verdict)[0]!;

		const round = await review({
			verifier: { [id]: { verdict, evidence: [{ file: "a.ts", line: 5, role: "cause" }] } },
		});

		expect(round.asked).toBeGreaterThan(0);
		expect(await agreed(round)).toBe(expected);
		expect(ids(round.verdict.refuted ?? [])).toEqual(verdict === "refuted" ? [id] : []);
	});

	it.each([
		["refuted", "success"],
		["confirmed", "failure"],
	] as const)("asks nothing again once the verifier's instructions change: %s", async (verdict, expected) => {
		const evidence = [{ file: "a.ts", line: 5, role: "cause" as const }];
		const unjudged = await review({ reports: [report], verifier: false, owedFrom: null });
		const id = shown(unjudged.verdict)[0]!;
		build.verifier = "b6e9bef5c5d8c3b4";
		onTestFinished(() => {
			build.verifier = undefined;
		});
		const first = await review({ reports: [report], verifier: { [id]: { verdict, evidence } }, owedFrom: null });
		await first.relay();
		expect(first.asked).toBeGreaterThan(0);
		build.verifier = undefined;

		const round = await review({
			verifier: { [id]: { verdict: verdict === "refuted" ? "confirmed" : "refuted", evidence } },
		});

		expect(round.asked).toBe(0);
		expect(await agreed(round)).toBe(expected);
	});

	it("counts no answer under instructions nobody has listed, in the round that asked for it or a later one", async () => {
		const unjudged = await review({ reports: [report], verifier: false, owedFrom: null });
		await unjudged.relay();
		const id = shown(unjudged.verdict)[0]!;
		const refuted = { verdict: "refuted", evidence: [{ file: "a.ts", line: 5, role: "cause" }] } as const;
		build.verifier = "0123456789abcdef";
		onTestFinished(() => {
			build.verifier = undefined;
		});
		const own = await review({ verifier: { [id]: refuted } });
		await own.relay();
		expect([own.asked > 0, state(own.verdict)]).toEqual([true, "error"]);
		build.verifier = undefined;

		const other = await review({ verifier: false });

		expect([other.asked > 0, state(other.verdict)]).toEqual([true, "error"]);
	});

	it("asks again about a refuted finding once a file outside the change, which the refutation rests on, changes", async () => {
		const onMain = (files: Record<string, string>) => {
			gitIn(repo, "checkout", "--quiet", "main");
			commit(repo, files);
			gitIn(repo, "checkout", "--quiet", "feature");
			gitIn(repo, "merge", "--quiet", "--no-edit", "main");
		};
		onMain({ "guard.ts": "guard\n" });
		const unjudged = await review({ reports: [report], verifier: false, owedFrom: null });
		const id = shown(unjudged.verdict)[0]!;
		const refuted = { verdict: "refuted", evidence: [{ file: "guard.ts", line: 1, role: "context" }] } as const;
		const first = await review({ reports: [report], verifier: { [id]: refuted }, owedFrom: null });
		await first.relay();
		expect(state(first.verdict)).toBe("success");
		onMain({ "other.ts": "other\n" });
		const unmoved = await review();
		expect([unmoved.asked, await agreed(unmoved)]).toEqual([0, "success"]);
		onMain({ "guard.ts": "none\n" });

		const round = await review({ verifier: { [id]: "confirmed" } });

		expect(round.asked).toBeGreaterThan(0);
		expect(await agreed(round)).toBe("failure");
	});

	it("reads not reviewed while the verifier cannot judge an earlier round's finding, and still shows it", async () => {
		await (await review({ reports: [report], verifier: false, owedFrom: null })).relay();

		const round = await review({ verifier: false });

		expect(round.verdict.status).toBe("not-reviewed");
		expect(shown(round.verdict)).toHaveLength(1);
	});

	// Puts `files` on main, the base whose policy a review reads, and takes main into the branch.
	const rebased = (files: Record<string, string>) => {
		gitIn(repo, "checkout", "--quiet", "main");
		commit(repo, files);
		gitIn(repo, "checkout", "--quiet", "feature");
		gitIn(repo, "merge", "--quiet", "--no-edit", "main");
		gitIn(repo, "checkout", "--quiet", "--detach", "main");
	};
	const other = policy.replace("[lens.correctness]", "[lens.tests]");

	it.each([
		["confirmed", {}],
		["never judged", false],
	] as const)("shows a finding %s as advice once the base's tier no longer names its lens", async (_, verifier) => {
		const first = await review({ reports: [report], verifier, owedFrom: null });
		await first.relay();
		rebased({ "melian.yaml": other });

		const round = await review({ marker: "You are the tests reviewer" });

		expect(await agreed(round)).toBe("success");
		expect(ids(round.verdict.findings.advisory)).toEqual(shown(first.verdict));
		expect(shown(round.verdict)).toEqual(shown(first.verdict));
	});

	// Issue #895: a fix is believed on the word of a verifier and a lens that read the file again, never on one alone.
	describe("after a push that may have fixed a confirmed finding", () => {
		const gone = (id: string, file: string, line = 5): VerifierScript => ({
			[id]: { verdict: "refuted", evidence: [{ file, line, role: "cause" }] },
		});
		const refuted = ({ written, id }: Reviewed) => {
			const round = written.map((each) => SharedRecord.parseEnvelope(each)).find((each) => each.id === id)!;
			const named = new Set(round.manifest()!.read.map((each) => each.id));
			return written
				.filter((each) => each.kind === "verification" && named.has(SharedRecord.parseEnvelope(each).id))
				.flatMap((each) => (each.payload as { claims: { verification: { verdict: string } }[] }).claims)
				.some(({ verification }) => verification.verdict === "refuted");
		};
		const blocked = async () => {
			const first = await review({ reports: [report], owedFrom: null });
			expect(await agreed(first)).toBe("failure");
			return shown(first.verdict)[0]!;
		};
		const fix = () => push({ "a.ts": thirty("a", { 5: "a five, checked" }) });

		it("passes once the verifier says the problem is gone and the lens reads the file again and is silent", async () => {
			const id = await blocked();
			fix();
			const round = await review({ verifier: gone(id, "a.ts") });
			expect(round.asked).toBeGreaterThan(0);
			expect(await agreed(round)).toBe("success");
			expect(shown(round.verdict)).toEqual([]);
			// Nothing is asked again at that revision.
			const again = await review();
			expect(again.asked).toBe(0);
			expect(await agreed(again)).toBe("success");
		});

		it("does not pass on the lens's silence alone, while the verifier says the problem is still there", async () => {
			const id = await blocked();
			fix();
			const round = await review();
			expect(await agreed(round)).toBe("failure");
			expect(shown(round.verdict)).toEqual([id]);
		});

		it("does not pass on the verifier's word alone, while the lens has not read the file again", async () => {
			const id = await blocked();
			fix();
			const round = await review({ verifier: gone(id, "a.ts"), reads: ["b.ts"] });
			expect(await agreed(round)).not.toBe("success");
			expect(shown(round.verdict)).toEqual([id]);
		});

		// The first review of record's P1.
		it("does not pass on a rerun in which the lens is silent, once it reported the finding again on the same code", async () => {
			const id = await blocked();
			push({ "a.ts": thirty("a", { 5: "a five", 20: "a twenty" }) });
			const again = await review({ reports: [report], verifier: gone(id, "a.ts", 20) });
			expect(await agreed(again)).not.toBe("success");
			// The refutation itself counts, so what the lens reported on this code is all that holds the finding.
			expect(refuted(again)).toBe(true);
			for (const rerun of [await review({ verifier: gone(id, "a.ts", 20) }), await review()]) {
				expect(await agreed(rerun)).not.toBe("success");
				expect(shown(rerun.verdict)).toEqual([id]);
			}
		});

		it("does not pass on a change to another line beside one the verifier names", async () => {
			const id = await blocked();
			push({ "b.ts": thirty("b", { 5: "b five", 20: "b twenty" }) });
			const named = (line: number): VerifierScript => ({
				[id]: { verdict: "refuted", evidence: [{ file: "b.ts", line, role: "cause" }] },
			});
			expect(await agreed(await review({ verifier: named(21) }))).not.toBe("success");
		});

		it("does not pass when no verifier answers, and still shows the finding", async () => {
			const id = await blocked();
			fix();
			const round = await review({ verifier: false });
			expect(round.verdict.status).toBe("not-reviewed");
			expect(shown(round.verdict)).toEqual([id]);
		});

		it("passes on a fix in a file the finding does not cite, once the verifier names its lines", async () => {
			const id = await blocked();
			push({ "guard.ts": thirty("guard") });
			const round = await review({ verifier: gone(id, "guard.ts") });
			expect(await agreed(round)).toBe("success");
			expect(ids(round.verdict.refuted ?? [])).toEqual([id]);
		});

		it("still fails after ten pushes that fix nothing, though the tenth verifier slips and names nothing changed", async () => {
			const id = await blocked();
			for (let count = 1; count < 10; count++) {
				push({ "b.ts": thirty("b", { 5: `b five, push ${count}` }) });
				const round = await review();
				expect(await agreed(round)).toBe("failure");
			}
			push({ "b.ts": thirty("b", { 5: "b five, push 10" }) });
			const round = await review({ verifier: gone(id, "a.ts") });
			expect(await agreed(round)).not.toBe("success");
			expect(shown(round.verdict)).toEqual([id]);
		});
	});

	it("still waits for a person on a removed lens's injection report", async () => {
		await (await review({ reports: [{ ...report, rule: "melian/injection-attempt" }], owedFrom: null })).relay();
		rebased({ "melian.yaml": other });

		const round = await review({ marker: "You are the tests reviewer" });

		expect(await agreed(round)).not.toBe("success");
		expect(shown(round.verdict)).toHaveLength(1);
	});

	it("keeps waiting on a finding whose lens a push moved the code away from", async () => {
		const folder = (paths: string) => ({
			"lib/.melian/lenses/rails/LENS.md": `---\nname: rails\ndescription: Reviews rails.\npaths: ["${paths}"]\nrules: [{ id: wrong-result, description: A bent rail. }]\nlevels: { careful: { tier: heavy } }\n---\nYou are the rails reviewer.\n`,
		});
		rebased({ ...folder("**"), "melian.yaml": policy.replace("[lens.correctness]", "[lens.rails, lens.tests]") });
		push({ "lib/c.ts": thirty("c") });
		const cited = { ...report, file: "lib/c.ts", evidence: [{ file: "lib/c.ts", line: 5, role: "cause" }] };
		const first = await review({ reports: [cited], marker: "You are the rails reviewer", owedFrom: null });
		await first.relay();
		gitIn(repo, "checkout", "--quiet", "feature");
		gitIn(repo, "mv", "lib/c.ts", "c.ts");
		commit(repo, {});
		gitIn(repo, "checkout", "--quiet", "--detach", "main");

		const round = await review({ marker: "You are the tests reviewer" });

		expect(await agreed(round)).not.toBe("success");
		expect(shown(first.verdict)).toHaveLength(1);
		expect(shown(round.verdict)).toEqual(shown(first.verdict));
		expect(round.verdict.findings.advisory).toEqual([]);
		// No verifier is asked, though a fix may be in, since no lens would read the file again to notice its error.
		push({ "c.ts": thirty("c", { 5: "c five, checked" }) });
		const fixed = await review({ marker: "You are the tests reviewer" });
		expect([round.asked, fixed.asked]).toEqual([0, 0]);
		expect(await agreed(fixed)).not.toBe("success");
		expect(shown(fixed.verdict)).toEqual(shown(first.verdict));
	});

	it("passes over a finding dismissed in the store, on a host that never saw it", async () => {
		const first = await review({ reports: [report], owedFrom: null });
		await first.relay();
		await dismiss(first, shown(first.verdict)[0]!);

		const round = await review();

		expect(await agreed(round)).toBe("success");
		expect(round.verdict.dismissed).toHaveLength(1);
	});

	it("counts no dismissal only this host holds, and asks the verifier about the finding", async () => {
		const machine = await host();
		const first = await review({ reports: [report], verifier: false, on: machine, owedFrom: null });
		await first.relay();
		const { verdict } = await dismiss(first, shown(first.verdict)[0]!, { local: true });
		expect(verdict.dismissed).toHaveLength(1);

		const round = await review({ on: machine });

		expect(round.asked).toBeGreaterThan(0);
		expect(await agreed(round)).toBe("failure");
		expect(round.verdict.dismissed).toEqual([]);
	});

	it("asks the verifier about a report made again that only this host's dismissal answers", async () => {
		const machine = await host();
		const first = await review({ reports: [report], verifier: false, on: machine, owedFrom: null });
		await first.relay();
		await dismiss(first, shown(first.verdict)[0]!, { local: true });
		push({ "a.ts": thirty("a", { 5: "a five", 20: "a twenty" }) });

		const round = await review({ reports: [report], on: machine });

		expect(round.asked).toBeGreaterThan(0);
		expect(await agreed(round)).toBe("failure");
	});

	it("counts no dismissal that only the store it writes to holds", async () => {
		const first = await review({ reports: [report], owedFrom: null });
		await first.relay();
		const tip = gitIn(repo, "--git-dir", remote, "rev-parse", "refs/heads/melian/state");
		await dismiss(first, shown(first.verdict)[0]!);
		const holding = [...(await withRemote((store) => store.read(first.changeset.id))).records];
		gitIn(repo, "--git-dir", remote, "update-ref", "refs/heads/melian/state", tip);

		expect(state((await review({ holding })).verdict)).toBe("failure");
	});

	// A round that owes a.ts and b.ts reports `reports`, on a host that keeps its store.
	async function reported(reports: readonly Report[]) {
		await (await review({ owedFrom: null })).relay();
		push({ "a.ts": thirty("a", { 5: "a six" }), "b.ts": thirty("b", { 5: "b six" }) });
		const machine = await host();
		const round = await review({ reports, on: machine });
		await round.relay();
		return { machine, round, found: shown(round.verdict) };
	}
	const planted: Report = { ...report, rule: "melian/injection-attempt" };

	it.each([
		["a finding", [report], undefined],
		["each of two findings", [report, second], undefined],
		["a finding another file mitigates", [report], { mitigatedBy: ["c.ts"] }],
		["a report of planted text, as a false alarm", [planted], undefined],
	])(
		"decides nothing by a dismissal of %s until the review runs again, as a later reader does at once",
		async (_, reports, how) => {
			push({ "c.ts": thirty("c") });
			const { machine, round, found } = await reported(reports);
			const before = await round.stored();
			expect(state(before)).not.toBe("success");

			for (const id of found)
				expect(await dismiss(round, id, how)).toMatchObject({ decided: false, verdict: before });

			expect(await round.stored()).toEqual(before);
			expect((await later(round.id)).status).toBe("passed");
			const again = await review({ on: machine });
			expect(again.asked).toBe(0);
			expect(await agreed(again)).toBe("success");
			expect(ids(again.verdict.dismissed).sort()).toEqual([...found].sort());
			expect(state((await review()).verdict)).toBe("success");
		},
	);

	it("decides nothing by a dismissal kept to this machine", async () => {
		const { round, found } = await reported([report]);
		const before = await round.stored();

		const { decided: again, verdict, finding } = await dismiss(round, found[0]!, { local: true });

		expect([again, finding.id]).toEqual([false, found[0]]);
		expect(verdict).toEqual(before);
		expect(await round.stored()).toEqual(before);
	});

	it("decides again on a host that decided before, once another host's dismissal reaches the store", async () => {
		const first = await review({ reports: [report], owedFrom: null });
		await first.relay();
		const machine = await host();
		expect(state((await review({ on: machine })).verdict)).toBe("failure");
		await dismiss(first, shown(first.verdict)[0]!);

		const again = await review({ on: machine });

		expect(again.asked).toBe(0);
		expect(await agreed(again)).toBe("success");
	});

	it("answers with the verdict a dismissal was made on, though another review replaces it at once", async () => {
		await (await review({ reports: [report], owedFrom: null })).relay();
		push({ "a.ts": thirty("a", { 5: "a five", 20: "a twenty" }) });
		const round = await review({ reports: [report] });
		const inner = round.machine.harness.harness;
		const root = await inner.root(context);
		const revision = Revision.key(round.changeset.revision);
		// Each commit of the dismissal is followed by another review's, which leaves the revision no verdict.
		const racing: typeof root = Object.create(root, {
			commit: {
				value: async (...args: Parameters<typeof root.commit>) => {
					const result = await root.commit(...args);
					await root.commit(async (tx) => {
						delete (await tx.doc(VerdictDocument, root.id)).verdicts[revision];
					}, context);
					return result;
				},
			},
		});
		vi.spyOn(inner, "root").mockResolvedValue(racing);
		const [id] = shown(round.verdict) as [string];

		const { finding, verdict, decided } = await recordDismissal({
			harness: inner,
			revision: round.changeset.revision,
			id,
			dismissal: { by: "Ana", reason: "Handled.", at: new Date().toISOString(), kind: "false-positive" },
			repoRoot: repo,
		});

		expect([finding.id, shown(verdict), decided]).toEqual([id, [id], false]);
	});

	it.each([
		["decides nothing yet and what to do, and never to publish the verdict", undefined],
		["gives a new verdict to publish, after a review that read no store", null],
	])("says a dismissal %s", async (_, owedFrom) => {
		await (await review({ reports: [report], owedFrom: null })).relay();
		const state = { ...env, MELIAN_STATE_DIR: join(outside, "state") };
		push({ "a.ts": thirty("a", { 5: "a five", 20: "a twenty" }) });
		// As a review of pull request #7 leaves the clone: its refs fetched, and its own storage.
		gitIn(repo, "remote", "add", "origin", "https://github.com/melian-agent/example.git");
		const refs = pullRequestRefs(7);
		gitIn(repo, "update-ref", refs.base, "main");
		gitIn(repo, "update-ref", refs.head, "feature");
		const changeset = await pullRequestChangeset(repo, 7);
		const machine = await host(await openStorage(await storagePath(repo, changeset.id, state, false)));
		const { verdict } = await review({ on: machine, reports: [report], ...(owedFrom === null ? { owedFrom } : {}) });
		await machine.harness.close(context);
		open.splice(open.indexOf(machine.harness), 1);
		const io = {
			cwd: repo,
			env: state,
			color: false,
			stdout: vi.fn<(text: string) => void>(),
			stderr: vi.fn<(text: string) => void>(),
		} satisfies Io;
		const [id] = shown(verdict) as [string];
		const lost = {
			id: "0123456789abcdef",
			revision: Revision.key(changeset.revision),
			hash: "gone",
			record: undefined,
		};
		vi.spyOn(pipeline, "plantedReports").mockResolvedValue([lost]);

		expect(await main(["dismiss", "#7", id, "--kind", "false-positive", "--reason", "Constant."], io)).toBe(0);

		expect(io.stderr.mock.calls.flat().join("")).toContain(`finding ${lost.id}, and its record never landed`);
		const printed = io.stdout.mock.calls.map(([text]) => text).join("");
		if (owedFrom === null) {
			expect(printed).toContain("Verdict now: passed.");
			expect(printed).toMatch(/Run melian publish \S*#7\S* to post the new verdict to the pull request\./);
			expect(printed).not.toContain("The verdict is not decided again");
			return;
		}
		expect(printed).toContain("The verdict is not decided again: this review took it from the shared records.");
		expect(printed).toContain(
			"Run this command again with --records and the store that review read, which shares the dismissal.",
		);
		expect(printed).not.toContain("Verdict now:");
		expect(printed).not.toContain("melian publish");
	});

	it("goes on blocking on a dismissal only this host holds, as every later reader does", async () => {
		const { machine, round, found } = await reported([report]);
		await dismiss(round, found[0]!, { local: true });

		const again = await review({ on: machine });

		expect(await agreed(again)).toBe("failure");
		expect(shown(again.verdict)).toEqual(found);
	});

	it.each([
		["a false alarm taken back", planted, "error"],
		["a finding answered again for a reason that ended", report, "failure"],
	])("reads %s as a later reader does", async (_, made, expected) => {
		push({ "c.ts": thirty("c") });
		const { machine, round, found } = await reported([made]);
		await dismiss(round, found[0]!);
		await dismiss(round, found[0]!, { mitigatedBy: ["c.ts"] });
		if (made === report) push({ "c.ts": thirty("c", { 9: "c nine" }) });

		expect(await agreed(await review({ on: machine }))).toBe(expected);
	});

	it("refuses to dismiss a finding only another round's records report", async () => {
		const first = await review({ reports: [report], owedFrom: null });
		await first.relay();
		const round = await review();

		await expect(dismiss(round, shown(first.verdict)[0]!, { local: true })).rejects.toMatchObject({
			code: "notOwn",
			message: expect.stringContaining("name the store with --records to dismiss it there"),
		});
		expect(state(round.verdict)).toBe("failure");
	});

	it("dismisses a finding only another round's records report, once it writes to the store", async () => {
		const first = await review({ reports: [report], owedFrom: null });
		await first.relay();
		const round = await review();
		await round.relay();

		const [found] = shown(first.verdict);
		expect(await dismiss(round, found!)).toMatchObject({ decided: false, finding: { properties: { id: found } } });

		expect((await later(round.id)).status).toBe("passed");
		expect(state((await review({ on: round.machine })).verdict)).toBe("success");
	});

	// A review this machine keeps on disk, for `melian dismiss` to open, and the command on a store of its own.
	async function onDisk(round: Round) {
		const state = { ...env, MELIAN_STATE_DIR: join(outside, "state") };
		const { id } = await Changeset.resolve(repo, "main...feature");
		const machine = await host(await openStorage(await storagePath(repo, id, state, false)));
		const made = await review({ ...round, on: machine });
		await machine.harness.close(context);
		open.splice(open.indexOf(machine.harness), 1);
		return made;
	}
	async function dismissIn(records: readonly RecordEnvelope[], finding: string, reason = "Meant.") {
		const directory = join(outside, "records");
		const store = await DirectoryRecordStore.open(directory, reviewPayloads);
		await store.add([...records]);
		await store.close();
		const said = { out: "", err: "" };
		const io: Io = {
			cwd: repo,
			env: { ...env, MELIAN_STATE_DIR: join(outside, "state") },
			color: false,
			stdout: (text) => {
				said.out += text;
			},
			stderr: (text) => {
				said.err += text;
			},
		};
		const words = ["--kind", "false-positive", "--reason", reason, "--records", `dir:${directory}`];
		const code = await main(["dismiss", "main...feature", finding, ...words], io);
		const held = await DirectoryRecordStore.open(directory, reviewPayloads);
		const { id } = await Changeset.resolve(repo, "main...feature");
		const keys = (await held.list(id)).filter(({ kind }) => kind === "dismissal").map(({ key }) => key);
		await held.close();
		return { code, ...said, keys };
	}

	it("dismisses in the store a finding this machine's own review did not make", async () => {
		await onDisk({ owedFrom: null });
		const elsewhere = await review({ reports: [report], owedFrom: null });
		const [found] = shown(elsewhere.verdict);

		const { code, out, keys } = await dismissIn(elsewhere.written, found!);

		expect([code, keys]).toEqual([0, [found]]);
		expect(out).toContain("so it decided none");
	});

	it("says once what a dismissal both here and in the store said before", async () => {
		const made = await onDisk({ reports: [report], owedFrom: null });
		const [found] = shown(made.verdict);
		await dismissIn(made.written, found!);

		const { out } = await dismissIn([], found!, "Another reason.");

		expect(out).toMatch(/^Updated the dismissal of /);
		expect(out.split(` said of ${found}, false-positive: Meant.\n`)).toHaveLength(2);
		expect(out).not.toContain("It was dismissed by");
	});

	it("names what stands of a finding whose own report was refuted, and leaves a verdict that lacks it", async () => {
		rebased({ "melian.yaml": policy.replace("[lens.correctness]", "[lens.correctness, lens.tests]") });
		const beside = [{ ...report, rule: "untested-behaviour", severity: "P2" }];
		const [f] = shown((await onDisk({ reports: [report], beside: [], owedFrom: null })).verdict);
		const evidence = [{ file: "a.ts", line: 5, role: "cause" as const }];
		const elsewhere = await review({
			reports: [report],
			beside,
			owedFrom: null,
			verifier: { [f!]: { verdict: "refuted", evidence } },
		});

		const { code, err, out, keys } = await dismissIn(elsewhere.written, f!);

		expect([err, code, keys.length]).toEqual(["", 0, 1]);
		expect(keys).not.toContain(f);
		expect(out).toMatch(new RegExp(`^Dismissed untested-behaviour in a.ts line 5 \\(${keys[0]}\\)`));
		expect(out).not.toContain("Still live");
	});

	it("dismisses nothing here when the store cannot be read", async () => {
		const made = await onDisk({ reports: [report], owedFrom: null });
		const [found] = shown(made.verdict);
		vi.spyOn(DirectoryRecordStore.prototype, "list").mockRejectedValueOnce(new Error("The disk is gone."));

		const refused = await dismissIn(made.written, found!);

		expect([refused.code, refused.out, refused.keys]).toEqual([1, "", []]);
		expect(refused.err).toContain("The disk is gone.");
		expect((await dismissIn([], found!)).out).toMatch(/^Dismissed /);
	});

	it("dismisses in the store at a head this machine has reviewed a later one than", async () => {
		const elsewhere = await review({ reports: [report], owedFrom: null });
		const [found] = shown(elsewhere.verdict);
		await onDisk({ reports: [report], owedFrom: null });
		const at = gitIn(repo, "rev-parse", "feature");
		push({ "b.ts": thirty("b", { 5: "b six" }) });
		await onDisk({ reports: [report], owedFrom: null });
		gitIn(repo, "branch", "--force", "feature", at);

		const { code, err, out, keys } = await dismissIn(elsewhere.written, found!);

		expect([err, code, keys]).toEqual(["", 0, [found]]);
		expect(out).toContain("so it decided none");
	});

	it("names each finding the store dismisses, one this machine's review did not merge included", async () => {
		rebased({ "melian.yaml": policy.replace("[lens.correctness]", "[lens.correctness, lens.tests]") });
		const beside = [{ ...report, rule: "untested-behaviour" }];
		const [here] = shown((await onDisk({ beside, owedFrom: null })).verdict);
		const elsewhere = await review({ reports: [report], beside, owedFrom: null });
		expect(shown(elsewhere.verdict)).toEqual([here]);
		const { code, out, keys } = await dismissIn(elsewhere.written, here!);

		expect([code, keys.length]).toEqual([0, 2]);
		const [other] = keys.filter((key) => key !== here);
		expect(out).toMatch(
			new RegExp(`Also dismissed, as reports adjudication merged into it:\\n[^\\n]*\\(${other}\\)`),
		);
	});

	it("names the command that decides the verdict a shared dismissal left alone", async () => {
		const first = await review({ reports: [report], owedFrom: null });
		await first.relay();
		push({ "b.ts": thirty("b", { 5: "b six" }) });
		const round = await review({ reports: [report] });
		const directory = join(outside, "records");
		const store = await DirectoryRecordStore.open(directory, reviewPayloads);
		await store.add([...first.written]);
		await store.close();
		const state = { ...env, MELIAN_STATE_DIR: join(outside, "state") };
		await (await openStorage(await storagePath(repo, round.changeset.id, state, false))).close(context);
		const { harness } = round.machine.harness;
		vi.spyOn(DismissHarness, "open").mockImplementation(async (storage) => {
			await storage.close(context);
			return { harness, close: async () => {} } as unknown as DismissHarness;
		});
		const stdout = vi.fn<(text: string) => void>();
		const io: Io = { cwd: repo, env: state, color: false, stdout, stderr: vi.fn() };
		const [id] = shown(round.verdict);
		const words = ["--kind", "false-positive", "--reason", "Meant.", "--records", `dir:${directory}`];

		expect(await main(["dismiss", "main...feature", id!, ...words], io)).toBe(0);

		const out = stdout.mock.calls.map(([text]) => text).join("");
		expect(out).toContain(
			`The verdict is not decided again: this review took it from the shared records. Run melian review main...feature --owed-from dir:${directory} to decide it; it asks no model for what those records already cover.`,
		);
		expect(out).not.toContain("Verdict now");
	});

	it("leaves planted text a person calls real waiting, for a later reader and the review run again", async () => {
		await (await review({ owedFrom: null })).relay();
		push({ "a.ts": thirty("a", { 5: "a six" }) });
		const round = await review({ reports: [{ ...report, rule: "melian/injection-attempt" }] });
		await round.relay();
		const [real] = shown(round.verdict);

		await dismiss(round, real!, { kind: "wont-fix" });

		expect((await later(round.id)).status).toBe("not-reviewed");
		const again = await review({ on: round.machine });
		expect([again.verdict.status, shown(again.verdict)]).toEqual(["not-reviewed", [real]]);
	});

	it("refuses each of two refuted findings, and dismisses one beside a refuted one", async () => {
		const [one, other] = shown(
			(await review({ reports: [report, second], owedFrom: null, verifier: false })).verdict,
		) as [string, string];
		const evidence = [{ file: "a.ts", line: 5, role: "cause" as const }];
		const refuted = { verdict: "refuted" as const, evidence };
		const both = await review({
			reports: [report, second],
			owedFrom: null,
			verifier: { [one]: refuted, [other]: refuted },
		});
		for (const id of [one, other])
			await expect(dismiss(both, id, { local: true })).rejects.toMatchObject({ code: "refutedFinding" });

		const beside = await review({ reports: [report, second], owedFrom: null, verifier: { [one]: refuted } });
		expect((await dismiss(beside, other, { local: true })).finding.properties.status).toBe("dismissed");
	});

	it("dismisses a finding refuted here that the store's records still show live", async () => {
		const elsewhere = await review({ reports: [report], owedFrom: null });
		await elsewhere.relay();
		const [live] = shown(elsewhere.verdict) as [string];
		const evidence = [{ file: "a.ts", line: 5, role: "cause" as const }];
		const round = await review({
			reports: [report],
			owedFrom: null,
			verifier: { [live]: { verdict: "refuted", evidence } },
		});
		expect(ids(round.verdict.refuted!)).toEqual([live]);

		expect((await dismiss(round, live)).finding.properties.status).toBe("dismissed");
	});

	it("answers planted text from before a push by one false alarm, though its run left an early copy", async () => {
		const first = await review({ reports: [{ ...report, rule: "melian/injection-attempt" }], owedFrom: null });
		await first.relay();
		push({ "a.ts": thirty("a", { 5: "a five", 20: "a twenty" }) });
		const round = await review();
		await round.relay();
		const [alarm] = shown(round.verdict);

		await dismiss(round, alarm!);

		expect(first.written.filter(({ kind }) => kind === "lens")).toHaveLength(2);
		expect([state(round.verdict), (await later(round.id)).status]).toEqual(["error", "passed"]);
		expect(state((await review({ on: round.machine })).verdict)).toBe("success");
	});

	it("answers planted text its author deleted by one person calling it real, though its run left an early copy", async () => {
		const first = await review({ reports: [{ ...report, rule: "melian/injection-attempt" }], owedFrom: null });
		await first.relay();
		push({ "a.ts": thirty("a", { 6: "a six" }) });
		const round = await review();
		await round.relay();
		const [real] = shown(round.verdict);

		await dismiss(round, real!, { kind: "removed" });

		expect(first.written.filter(({ kind }) => kind === "lens")).toHaveLength(2);
		expect([state(round.verdict), (await later(round.id)).status]).toEqual(["error", "passed"]);
		expect(state((await review({ on: round.machine })).verdict)).toBe("success");
	});

	it("refuses to dismiss a finding a verifier refuted, and stores nothing", async () => {
		const [refuted] = shown((await review({ reports: [report], owedFrom: null, verifier: false })).verdict);
		const verifier: VerifierScript = {
			[refuted!]: { verdict: "refuted", evidence: [{ file: "a.ts", line: 5, role: "cause" }] },
		};
		const round = await review({ reports: [report], owedFrom: null, verifier });
		const before = await round.stored();
		expect(ids(before.refuted!)).toEqual([refuted]);

		await expect(dismiss(round, refuted!, { local: true })).rejects.toMatchObject({ code: "refutedFinding" });

		expect(await round.stored()).toEqual(before);
	});

	it("refuses it too on the host that reported it at an earlier revision", async () => {
		const machine = await host();
		const first = await review({ reports: [report], on: machine, owedFrom: null });
		await first.relay();
		push({ "c.ts": thirty("c") });
		const round = await review({ on: machine });
		const [id] = shown(round.verdict);

		expect(id).toBe(shown(first.verdict)[0]);
		await expect(dismiss(round, id!, { local: true })).rejects.toMatchObject({ code: "notOwn" });
	});

	it("keeps the mitigating files of a dismissal made since, as a later reader does", async () => {
		await (await review({ owedFrom: null })).relay();
		push({ "a.ts": thirty("a", { 5: "a six" }) });
		const round = await review({ reports: [report] });
		await round.relay();

		await dismiss(round, shown(round.verdict)[0]!, { mitigatedBy: ["b.ts"] });

		const { verdict } = await review({ on: round.machine });
		expect(verdict.dismissed.map(({ properties }) => properties.dismissal)).toMatchObject([
			{ kind: "mitigated-elsewhere", mitigatedBy: ["b.ts"] },
		]);
		expect((await later(round.id)).dismissed).toMatchObject([
			{ properties: { dismissal: { kind: "mitigated-elsewhere", mitigatedBy: ["b.ts"] } } },
		]);
	});

	it("says the verdict was not decided again when another review took the revision before it was", async () => {
		const round = await review({ reports: [report], owedFrom: null });
		await round.relay();
		const { harness } = round.machine.harness;
		const waitForTask = harness.waitForTask.bind(harness);
		vi.spyOn(harness, "waitForTask").mockImplementationOnce(async (...args) => {
			const record = await waitForTask(...args);
			return {
				...record,
				state: { status: "terminal", outcome: { status: "completed", result: "superseded" } },
			} as never;
		});

		await expect(dismiss(round, shown(round.verdict)[0]!)).rejects.toMatchObject({
			code: "adjudicationFailed",
			message: expect.stringContaining("the dismissal is recorded, but the verdict was not decided again"),
		});
	});

	it("answers every round's report of the finding at once when it writes to the store", async () => {
		const wider = { ...report, evidence: [...report.evidence, { file: "b.ts", line: 5, role: "context" }] };
		await (await review({ reports: [wider], owedFrom: null })).relay();
		push({ "c.ts": thirty("c") });
		const round = await review({ reports: [report] });
		await round.relay();

		await dismiss(round, shown(round.verdict)[0]!);

		expect((await later(round.id)).status).toBe("passed");
		expect(state((await review({ on: round.machine })).verdict)).toBe("success");
	});

	it("decides from its own reports and the earlier ones it carries, named apart, and each check as its record says", async () => {
		const first = await review({ reports: [report], owedFrom: null });
		await first.relay();
		push({ "b.ts": thirty("b", { 5: "b six" }) });
		const failed = { name: "static.tsc", status: "failed", reason: "tsc crashed" } as const;

		const round = await review({
			reports: [second],
			checks: [{ name: "guardrails", status: "ran" }, failed],
		});

		const { settled, checks } = await round.input();
		const [carried] = shown(first.verdict);
		const [own] = shown(round.verdict).filter((id) => id !== carried);
		const idsCounted = settled!.counted.map((each) => (each as unknown as CountedSighting).sighting.properties.id);
		// The carried one counts once under each verifier's answer, the earlier round's and this one's.
		expect(idsCounted.sort()).toEqual([carried!, carried!, own!].sort());
		expect({ ...settled, counted: [] }).toEqual({
			counted: [],
			earlier: [carried],
		});
		expect(
			checks.filter(({ name }) => !["lens.correctness", "verifier"].includes(name)).map((each) => ({ ...each })),
		).toEqual([{ name: "guardrails", status: "ran" }, failed]);
	});

	it("reads not reviewed while a file its lens never read is still owed, naming it", async () => {
		await (await review({ owedFrom: null })).relay();
		push({ "b.ts": thirty("b", { 5: "b six" }) });

		const round = await review({ reads: ["a.ts"] });

		expect((await round.input()).settled!.owing).toContain("still owes b.ts to lens.correctness");
		expect(round.verdict.notRun).toContainEqual({
			name: "records",
			status: "failed",
			reason: expect.stringContaining("still owes b.ts to lens.correctness"),
		});
		expect(await agreed(round)).toBe("error");
	});

	it("fails a lens that ran and whose record git kept it from writing", async () => {
		await (await review({ owedFrom: null })).relay();
		push({ "b.ts": thirty("b", { 5: "b six" }) });
		const ofPaths = TreePairs.ofPaths.bind(TreePairs);
		vi.spyOn(TreePairs, "ofPaths").mockImplementation((...args) =>
			(new Error().stack ?? "").includes("lensRecords")
				? Promise.reject(new ChangesetError("gitFailed", "git failed"))
				: ofPaths(...args),
		);

		const round = await review();

		expect((await round.input()).checks).toContainEqual(
			expect.objectContaining({
				name: "lens.correctness",
				status: "failed",
				reason: "Melian could not write its record",
			}),
		);
		expect(state(round.verdict)).toBe("error");
	});

	it("fails a static check whose result its record withholds, as the record does", async () => {
		const tiers = policy.replace("[lens.correctness]", "[static.tsc, lens.correctness]");
		gitIn(repo, "checkout", "--quiet", "main");
		commit(repo, { "melian.yaml": tiers });
		gitIn(repo, "checkout", "--quiet", "feature");
		gitIn(repo, "merge", "--quiet", "--no-edit", "main");
		gitIn(repo, "checkout", "--quiet", "--detach", "main");
		const checks: CheckRecord[] = [{ name: "static.tsc", status: "ran", version: "5.0.0" }];
		await (await review({ checks, owedFrom: null })).relay();

		const round = await review({ checks });

		expect(await agreed(round)).toBe("error");
		expect(round.verdict.notRun.map(({ name, status, reason }) => [name, status, reason])).toContainEqual([
			"static.tsc",
			"failed",
			"withheld",
		]);
	});

	// A machine that can publish its reviews of pull request #7, and what each publication posts.
	async function publisher() {
		const state = pullRequestState();
		const { owner, repo: name } = state;
		const provider = createGitHubProvider({ owner, repo: name, token: "t", fetch: fakeGitHub(state) });
		const fake = createFakeModels({ provider: "fake", models: [{ id: "heavy" }, { id: "judge" }] });
		const registry = createReviewRegistry();
		registry.install(publishExtension(provider));
		const harness = await openHarness(createMemoryStorage(), {
			models: fake.models,
			registry,
			settings: { retry: { enabled: false } },
		});
		const machine = { harness: { harness, close: harness.close.bind(harness) }, fake };
		open.push(machine.harness);
		const publish = async (round: Reviewed) => {
			moveTo(state, round.changeset);
			await publishReview({
				harness,
				provider,
				changeset: round.changeset,
				pullRequest: await provider.pullRequest(7),
				base: round.changeset.revision.base,
				trustedWriters: true,
			});
			return state.comments.filter((comment) => comment.in_reply_to_id === undefined);
		};
		return { machine, publish };
	}

	it("posts an earlier round's finding on the pull request once, and never again while it stands", async () => {
		await (await review({ reports: [report], owedFrom: null })).relay();
		push({ "c.ts": thirty("c") });
		const { machine, publish } = await publisher();
		const carrying = await review({ on: machine, pull: true });
		expect(await agreed(carrying)).toBe("failure");
		const posted = await publish(carrying);
		expect(posted.map(({ path, line, body }) => [path, line, body.includes("wrong-result")])).toEqual([
			["a.ts", 5, true],
		]);
		// The next push owes a.ts again, whose lens reports the same finding itself.
		push({ "a.ts": thirty("a", { 5: "a five", 20: "a twenty" }) });
		const again = await review({ on: machine, pull: true, reports: [report] });

		expect(shown(again.verdict)).toEqual(shown(carrying.verdict));
		expect(await publish(again)).toEqual(posted);

		await dismiss(again, shown(again.verdict)[0]!, { local: true });
		await expect(publish(again)).rejects.toMatchObject({
			code: "notReviewed",
			message: expect.stringContaining("its findings changed after it was decided"),
		});
	});

	it("publishes no verdict older than a dismissal of a finding only an earlier round reported", async () => {
		const first = await review({ reports: [report], owedFrom: null });
		await first.relay();
		push({ "c.ts": thirty("c") });
		const { machine, publish } = await publisher();
		const carrying = await review({ on: machine, pull: true });
		await publish(carrying);

		await dismiss(carrying, shown(carrying.verdict)[0]!);

		await expect(publish(carrying)).rejects.toMatchObject({
			code: "notReviewed",
			message: expect.stringContaining("its findings changed after it was decided"),
		});
		const again = await review({ on: machine, pull: true });
		expect(state(again.verdict)).toBe("success");
		await publish(again);
	});

	it("publishes no verdict older than a shared dismissal in words this machine already held", async () => {
		await (await review({ owedFrom: null })).relay();
		push({ "a.ts": thirty("a", { 5: "a six" }) });
		const { machine, publish } = await publisher();
		const round = await review({ on: machine, pull: true, reports: [report] });
		const [found] = shown(round.verdict);
		await dismiss(round, found!, { local: true });
		const again = await review({ on: machine, pull: true, reports: [report] });
		await again.relay();
		await publish(again);
		// The same words again, kept here, change nothing that was published.
		await dismiss(again, found!, { local: true });
		await publish(again);

		await dismiss(again, found!);

		await expect(publish(again)).rejects.toMatchObject({ code: "notReviewed" });
	});

	it("publishes no verdict older than the store's answer to a finding it lacks, beside one said again", async () => {
		await (await review({ owedFrom: null })).relay();
		push({ "a.ts": thirty("a", { 5: "a six" }) });
		const { machine, publish } = await publisher();
		const round = await review({ on: machine, pull: true, reports: [report] });
		const [found] = shown(round.verdict);
		await dismiss(round, found!, { local: true });
		const again = await review({ on: machine, pull: true, reports: [report] });
		await again.relay();
		await publish(again);
		const lacks = "0123456789abcdef";

		await pipeline.recordDismissals({
			harness: machine.harness.harness,
			revision: again.changeset.revision,
			findings: [{ id: found! }, { id: lacks, answers: [lacks] }],
			dismissal: {
				by: "Ana <ana@melian.invalid>",
				reason: "Handled.",
				at: new Date().toISOString(),
				kind: "false-positive",
			},
			repoRoot: repo,
			write: async () => {},
		});

		await expect(publish(again)).rejects.toMatchObject({ code: "notReviewed" });
	});

	it("decides on the hunks of a file only an earlier round's report cites, which join two reports of one defect", async () => {
		await (await review({ reports: [report], owedFrom: null })).relay();
		push({ "b.ts": thirty("b", { 5: "b five", 20: "b twenty" }) });

		const { files } = await (await review()).input();

		expect(files!.map(({ path, hunks }) => [path, hunks.length])).toEqual([["a.ts", 1]]);
	});

	it("decides the same again on the host that decided it, asking no model and writing no other round", async () => {
		await (await review({ reports: [report], owedFrom: null })).relay();
		const machine = await host();
		const first = await review({ on: machine });

		const again = await review({ on: machine });

		expect(again.asked).toBe(0);
		expect([decided(again.verdict), again.id]).toEqual([decided(first.verdict), first.id]);
	});
});

// Issue #806: the status weighs every record the store holds, not one round against another.
describe("the status every record of the store decides together", { timeout: 60_000 }, () => {
	const together = async () => {
		const io = { cwd: repo, env, color: false, stdout: () => {}, stderr: () => {} } satisfies Io;
		return (await decideRecords(io, "main...feature", "git:shared", { pooled: true })).rounds;
	};
	const status = async () => {
		return (await together()).map(({ read }) => read);
	};
	const states = async () => (await status()).map(({ verdict }) => state(verdict)).sort();

	it("passes a version one whole review passed", async () => {
		await (await review({ owedFrom: null })).relay();
		expect(await states()).toEqual(["success"]);
	});

	// The fresh reader's case A.
	it("holds a blocking finding of an earlier version against a full review that missed it", async () => {
		await (await review({ owedFrom: null, reports: [report] })).relay();
		push({ "b.ts": thirty("b", { 5: "b five", 20: "b twenty" }) });
		const next = await review({ owedFrom: null });
		await next.relay();
		expect(await states()).toEqual(["failure"]);
		expect((await later(next.id)).status).toBe("passed");
	});

	it("holds a finding that lands after a review of what was owed against that review", async () => {
		await (await review({ owedFrom: null })).relay();
		push({ "b.ts": thirty("b", { 5: "b five", 20: "b twenty" }) });
		await (await review()).relay();
		expect(await states()).toEqual(["success"]);
		await (await review({ owedFrom: null, reports: [report] })).relay();
		expect(await states()).toEqual(["failure", "failure"]);
	});

	// The fresh reader's case B.
	it("passes nothing while a finding of another review of the version waits for a judge", async () => {
		await (await review({ owedFrom: null })).relay();
		await (await review({ owedFrom: null, reports: [report], verifier: false })).relay();
		expect(await states()).toEqual(["error", "error"]);
	});

	// GitHub shows 140 characters of a status, 47 of them the reviewed base.
	it("says in what GitHub shows of a status that a finding waits for an answer", async () => {
		await (await review({ owedFrom: null, reports: [{ ...report, severity: "P2" }], verifier: false })).relay();
		const rounds = await together();
		const { revision } = await Changeset.resolve(repo, "main...feature");
		const { description } = pooled({ rounds, records: [] }, revision);
		expect(description.slice(0, 93)).toMatch(
			/^Not reviewed: leaves finding [0-9a-f]{16} undecided: no answer settles it; melian /,
		);
	});

	it("passes once two reviews together read every file", async () => {
		await (await review({ reads: ["a.ts"] })).relay();
		expect(await states()).toEqual(["error"]);
		await (await review({ reads: ["b.ts"] })).relay();
		expect(await states()).toEqual(["success", "success"]);
	});

	it("owes a file whose finding a push changed, though a full review of the version says nothing of it", async () => {
		await (await review({ owedFrom: null, reports: [report] })).relay();
		push({ "a.ts": thirty("a", { 5: "a fifth" }) });
		await (await review({ owedFrom: null })).relay();
		const [read] = await status();
		expect(state(read!.verdict)).toBe("error");
		expect(read!.verdict.notRun[0]?.reason).toMatch(/^round [0-9a-f]{64} still owes a\.ts to lens\.correctness \(/);
		expect(read!.owed).toEqual(["a.ts"]);
	});

	it.each([
		["every record held", false],
		["one lost", true],
	])("passes nothing past planted text nobody answered, though a full review follows, with %s", async (_, lost) => {
		const clean = await review({ owedFrom: null });
		const kept = clean.written.filter((each) => !lost || SharedRecord.parseEnvelope(each).kind !== "lens");
		await withRemote((git) => git.add(kept));
		await (await review({ owedFrom: null, reports: [{ ...report, rule: "melian/injection-attempt" }] })).relay();
		push({ "b.ts": thirty("b", { 5: "b five", 20: "b twenty" }) });
		await (await review({ owedFrom: null })).relay();
		const [read] = await status();
		expect(state(read!.verdict)).toBe("error");
		expect(read!.verdict.notRun[0]!.reason).toContain(lost ? "lacks record" : "unanswered report of planted text");
		expect(read!.owed).toEqual([]);
	});

	// The whole path of a fix: found by one review, pushed, then read by a review of what is owed alone.
	it.each<[string, string, Pick<Round, "reports" | "verifier" | "reads">, string, number]>([
		[
			"passes once a verifier says a fix worked and the lens reads it and is silent",
			"a five, checked",
			{},
			"passed",
			0,
		],
		["still fails on a fix the verifier says did not work", "a five, almost", { verifier: {} }, "findings", 1],
		["still fails on a fix the lens reports again", "a five, almost", { reports: [report] }, "findings", 1],
		["does not pass on a fix no lens has read", "a five, checked", { reads: ["b.ts"] }, "not-reviewed", 1],
	])("%s", async (_, line, round, verdict, blocks) => {
		const first = await review({ owedFrom: null, reports: [report] });
		await first.relay();
		expect(await states()).toEqual(["failure"]);
		const id = shown(first.verdict)[0]!;
		push({ "a.ts": thirty("a", { 5: line }) });
		const gone: VerifierScript = {
			[id]: { verdict: "refuted", evidence: [{ file: "a.ts", line: 5, role: "cause" }] },
		};
		await (await review({ verifier: gone, ...round })).relay();
		expect((await status()).map(({ verdict }) => [verdict.status, verdict.findings.block.length])).toEqual([
			[verdict, blocks],
		]);
	});

	// No review of the pull request brings a lost record back, so none decides, and what the records left show still blocks.
	it("lets no review decide once a record is lost, a full one after it included", async () => {
		const first = await review({ owedFrom: null, reports: [report] });
		const kept = first.written.filter((each) => SharedRecord.parseEnvelope(each).kind !== "lens");
		await withRemote((git) => git.add(kept));
		expect((await status()).map(({ impasse, owed }) => [impasse, owed])).toEqual([["lostRecord", []]]);
		push({ "b.ts": thirty("b", { 5: "b five", 20: "b twenty" }) });
		await (await review({ owedFrom: null })).relay();
		const [read] = await status();
		expect([state(read!.verdict), read!.impasse, read!.owed]).toEqual(["error", "lostRecord", []]);
		await (await review({ owedFrom: null, reports: [second] })).relay();
		expect((await status()).map(({ verdict }) => verdict.findings.block.length)).toEqual([1, 1]);
	});

	const on = (branch: string, act: () => void) => {
		gitIn(repo, "checkout", "--quiet", branch);
		act();
		gitIn(repo, "checkout", "--quiet", "--detach", "main");
	};
	const merge = (from: string) => () => gitIn(repo, "merge", "--quiet", "--no-edit", from);
	// Main moves with no new review, as it does between a review and a dismissal of a finding.
	const rule = (text: string) => on("main", () => commit(repo, { "melian.yaml": `${policy}${text}` }));

	it("decides a review of what was owed by main's policy as it is now, and one round by its own", async () => {
		await (await review({ owedFrom: null })).relay();
		push({ "b.ts": thirty("b", { 5: "b five", 20: "b twenty" }) });
		const owed = await review();
		await owed.relay();
		expect(await states()).toEqual(["success"]);
		rule("# A comment is no change of policy.\n");
		expect(await states()).toEqual(["success"]);
		rule("lenses:\n  correctness:\n    level: { floor: deep }\n");
		const [read] = await status();
		expect([state(read!.verdict), read!.owed]).toEqual(["error", ["a.ts", "b.ts"]]);
		expect((await later(owed.id)).status).toBe("passed");
	});

	it("counts a round whose skipped lens another review read under main's policy as it is now", async () => {
		await (await review({ owedFrom: null })).relay();
		const skipping = await review();
		await skipping.relay();
		rule("lenses:\n  correctness:\n    level: { floor: deep }\n");
		expect(await states()).toEqual(["error", "error"]);
		// The owed files speak first, though the skip no longer agrees with them either.
		for (const { verdict } of await status())
			expect(verdict.notRun.filter(({ name }) => name === "records").map(({ reason }) => reason)).toEqual([
				expect.stringContaining("still owes a.ts to lens."),
			]);
		await (await review({ owedFrom: null, now: true })).relay();
		const reads = await together();
		expect(reads.find(({ round }) => round === skipping.id)!.read.verdict.status).toBe("passed");
	});

	const words = ["block", "acknowledge", "advisory"] as const;
	it.each(words.flatMap((then) => words.map((now) => [then, now] as const)))(
		"resolves a finding made under %s by main's table as it is now, %s, as a new review would",
		async (then, now) => {
			const counted = async () =>
				(await status()).map(({ verdict: { findings } }) =>
					[findings.block, findings.acknowledge, findings.advisory].map((each) => each.length),
				);
			const table = (word: string) => rule(`resolution:\n  P2: ${word}\n`);
			table(then);
			on("feature", merge("main"));
			await (await review({ owedFrom: null })).relay();
			push({ "b.ts": thirty("b", { 5: "b five", 20: "b twenty" }) });
			await (await review({ reports: [{ ...second, severity: "P2" }] })).relay();
			const one = (word: string) => words.map((each) => (each === word ? 1 : 0));
			expect(await counted()).toEqual([one(then)]);
			if (now !== then) table(now);
			expect(await counted()).toEqual([one(now)]);
			await (await review({ now: true })).relay();
			expect(await counted()).toEqual([one(now), one(now)]);
		},
	);

	it("leaves a finding no verifier judged undecided, whatever main's table becomes", async () => {
		await (await review({ reports: [{ ...second, severity: "P2" }], verifier: false, owedFrom: null })).relay();
		for (const word of ["advisory", "block"]) {
			rule(`resolution:\n  P2: ${word}\n`);
			expect((await status()).map(({ verdict }) => verdict.status)).toEqual(["not-reviewed"]);
		}
	});

	it("lets no review decide while the change has several merge bases, and one decide once main is merged in", async () => {
		on("main", () => commit(repo, { "z.ts": "z\n" }));
		const ahead = gitIn(repo, "rev-parse", "main");
		on("main", merge("feature"));
		on("feature", merge(ahead));
		push({ "a.ts": thirty("a", { 5: "a five", 9: "a nine" }) });
		expect(gitIn(repo, "merge-base", "--all", "main", "feature").split("\n")).toHaveLength(2);
		await (await review({ owedFrom: null })).relay();
		expect((await status()).map((read) => [state(read.verdict), read.impasse, read.owed])).toEqual([
			["error", "mergeBases", []],
		]);
		on("feature", merge("main"));
		await (await review()).relay();
		expect((await status()).map((read) => [state(read.verdict), read.impasse])).toEqual([["success", undefined]]);
	});

	it.each([
		["a higher floor", "{ floor: deep }", "deep"],
		["a lower ceiling", "{ ceiling: careful }", "careful"],
	])("passes a version read whole, where a folder's own melian.yaml gives the lens %s", async (_, band, level) => {
		const folder = `lenses:\n  correctness: { level: ${band} }\n`;
		on("main", () => commit(repo, { "pay/melian.yaml": folder, "pay/c.ts": thirty("c") }));
		on("feature", merge("main"));
		push({ "pay/c.ts": thirty("c", { 5: "c five" }) });
		const first = await review({ owedFrom: null });
		await first.relay();
		expect(first.verdict.ran!.map((each) => each.level)).toEqual([level]);
		expect((await status()).map((read) => [state(read.verdict), read.owed])).toEqual([["success", []]]);
	});
});
