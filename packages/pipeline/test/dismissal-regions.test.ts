import { Finding, Revision, type Severity, snippetHash, type Verification } from "@melian-agent/core";
import {
	backgroundContext as context,
	createMemoryStorage,
	createRegistry,
	dismissFinding,
	openHarness,
	readFindings,
	upsertFinding,
} from "@melian-agent/pipeline";
import { createFakeModels } from "@melian-agent/pipeline/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DismissedFindings } from "../src/dismissed-code.ts";
import { TreePairs } from "../src/file-coverage.ts";
import {
	type Dismissal,
	FindingsDocument,
	recordRevision,
	reopenDismissals,
	upsertVerification,
} from "../src/findings.ts";
import { commit, createRepository, lines, removeRepository } from "./fixtures/repo.ts";

const twenty = (name: string) => Array.from({ length: 20 }, (_, index) => `${name} ${index + 1}`);
const edited = (name: string, line: number) =>
	lines(...twenty(name).map((each, index) => (index === line - 1 ? `${each} changed` : each)));
const source = { check: "lens.security", version: "1" };

// A finding on `a.ts` line 5 that cites `lib/x.ts` 10 to 14, or the lines `cites` names, and, when asked, `c.ts` too.
function report(
	also: string[] = [],
	cites: [number, number] = [10, 14],
	severity: Severity = "P1",
	rule = "no-eval",
): Finding {
	const at = (file: string, startLine: number, endLine = startLine) => ({
		file,
		startLine,
		endLine,
		role: "context" as const,
		revision: "head" as const,
		snippet: `${file} ${startLine}`,
	});
	return Finding.create({
		rule,
		file: "a.ts",
		startLine: 5,
		snippet: "a 5",
		occurrence: 0,
		severity,
		cause: "introduced",
		message: "Unsafe input",
		source,
		explanation: { what: "Unsafe", whyHere: "New call", whatToDo: "Validate" },
		evidence: [at("lib/x.ts", ...cites), ...also.map((file) => at(file, 1))],
		trigger: { file: "a.ts", index: 0, snippet: "a 5", hash: snippetHash("a 5") },
	});
}

let repo: string;
let base: string;
let dismissedAt: string;

beforeEach(() => {
	repo = createRepository();
	base = commit(repo, {
		"a.ts": lines(...twenty("a")),
		"lib/x.ts": lines(...twenty("x")),
		"m.ts": lines(...twenty("m")),
		"c.ts": lines(...twenty("c")),
	});
	dismissedAt = Revision.key({ base, head: commit(repo, { "a.ts": edited("a", 5) }) });
});

afterEach(() => removeRepository(repo));

// Dismisses the finding at the first head, as `melian dismiss` does, then sights `sighted` at a second head holding
// `files`, reads what a review reads, and runs its reopen commit. Returns the finding's status there and the IDs the
// commit could not decide.
async function review(options: {
	dismissal?: Partial<Dismissal>;
	files: Record<string, string>;
	dismissed?: Finding;
	sighted?: Finding;
	producers?: { check: string; version?: string }[];
	between?: (harness: Awaited<ReturnType<typeof openHarness>>, id: string, present: string) => Promise<void>;
}): Promise<{ status: string; unread: string[] }> {
	const fake = createFakeModels();
	const harness = await openHarness(createMemoryStorage(), { models: fake.models, registry: createRegistry() });
	try {
		const root = await harness.root(context, { agent: { model: fake.ref() } });
		const finding = options.dismissed ?? report();
		const sides = Revision.parseKey(dismissedAt)!;
		const pairs = await TreePairs.ofPaths(repo, sides.base, sides.head, ["a.ts", "lib/x.ts", "m.ts", "c.ts"]);
		const answer: Dismissal = {
			by: "Maintainer",
			at: "2026-12-20T00:00:00Z",
			reason: "Constant input.",
			kind: "false-positive",
			...options.dismissal,
		};
		await root.commit(async (tx) => {
			await upsertFinding(tx, root.id, finding, dismissedAt);
			await dismissFinding(tx, root.id, finding.id, answer, dismissedAt, "P1", undefined, (path) =>
				pairs.entries(path),
			);
		}, context);
		const head = commit(repo, options.files);
		const present = Revision.key({ base, head });
		await root.commit((tx) => upsertFinding(tx, root.id, options.sighted ?? finding, present), context);
		const dismissed = await DismissedFindings.read(
			repo,
			{ base, head },
			(await harness.snapshot(FindingsDocument, root.id, context))!,
		);
		await options.between?.(harness, finding.id, present);
		const { unread, newer } = await root.commit(
			(tx) => reopenDismissals(tx, root.id, present, [], dismissed, options.producers ?? [source]),
			context,
		);
		expect(newer).toBeUndefined();
		const [read] = await readFindings(harness, root.id, present, context);
		return { status: read!.properties.status, unread };
	} finally {
		await harness.close(context);
	}
}

describe("a review's read of the files that mitigate a dismissal", { timeout: 60_000 }, () => {
	afterEach(() => vi.restoreAllMocks());

	it("fails, and reopens nothing, when git cannot give a mitigating file's entries", async () => {
		const original = TreePairs.ofPaths.bind(TreePairs);
		vi.spyOn(TreePairs, "ofPaths").mockImplementation((root, from, to, paths) =>
			paths.length === 1 && paths[0] === "m.ts"
				? Promise.reject(new Error("git could not read m.ts"))
				: original(root, from, to, paths),
		);
		const dismissal = { kind: "mitigated-elsewhere" as const, mitigatedBy: ["m.ts"] };
		await expect(review({ dismissal, files: { "m.ts": edited("m", 19) } })).rejects.toThrow(
			"git could not read m.ts",
		);
	});
});

describe("a review's reopen commit, by the code a dismissal cites", { timeout: 60_000 }, () => {
	it("keeps a dismissal when a cited file changes outside the lines the finding cites", async () => {
		expect((await review({ files: { "lib/x.ts": edited("x", 2) } })).status).toBe("dismissed");
	});

	it("reopens a dismissal when a change touches the lines a finding cites in another file", async () => {
		expect((await review({ files: { "lib/x.ts": edited("x", 12) } })).status).toBe("new");
	});

	it("reopens a dismissal when a change touches the finding's own lines", async () => {
		expect((await review({ files: { "a.ts": edited("a", 4) } })).status).toBe("new");
	});

	it("reopens a dismissal when a file that mitigates it changes anywhere", async () => {
		const dismissal = { kind: "mitigated-elsewhere" as const, mitigatedBy: ["m.ts"] };
		expect((await review({ dismissal, files: { "m.ts": edited("m", 19) } })).status).toBe("new");
	});

	it("keeps a dismissal whose mitigating file is unchanged", async () => {
		const dismissal = { kind: "mitigated-elsewhere" as const, mitigatedBy: ["m.ts"] };
		expect((await review({ dismissal, files: { "c.ts": edited("c", 19) } })).status).toBe("dismissed");
	});

	it("reopens a dismissal when one of two files that mitigate it changes", async () => {
		const dismissal = { kind: "mitigated-elsewhere" as const, mitigatedBy: ["m.ts", "c.ts"] };
		expect((await review({ dismissal, files: { "c.ts": edited("c", 19) } })).status).toBe("new");
	});

	it("keeps a dismissal while neither of two files that mitigate it changes", async () => {
		const dismissal = { kind: "mitigated-elsewhere" as const, mitigatedBy: ["m.ts", "c.ts"] };
		expect((await review({ dismissal, files: { "lib/x.ts": edited("x", 2) } })).status).toBe("dismissed");
	});

	it("reopens a dismissal made with no kind, wherever its code stands", async () => {
		expect((await review({ dismissal: { kind: undefined }, files: {} })).status).toBe("new");
	});

	it("reopens a dismissal when a sighting cites code the dismissal never named", async () => {
		expect((await review({ files: {}, sighted: report(["c.ts"]) })).status).toBe("new");
	});

	it("reopens a dismissal of lines 10 to 12 when a sighting cites 5 to 20 of untouched code, and keeps it for 10 to 12", async () => {
		const dismissed = async (cites: [number, number]) =>
			(await review({ files: {}, dismissed: report([], [10, 12]), sighted: report([], cites) })).status;
		expect(await dismissed([5, 20])).toBe("new");
		expect(await dismissed([10, 12])).toBe("dismissed");
	});

	it("reopens a dismissal whose regions hold when a sighting stored before it carries another trigger, whatever produced it", async () => {
		// An attached lens task's sighting at the present revision was stored before the dismissal, so only the reopen
		// commit compares its trigger.
		const status = async (sighted: Finding, producers = [source]) => {
			const fake = createFakeModels();
			const harness = await openHarness(createMemoryStorage(), { models: fake.models, registry: createRegistry() });
			try {
				const root = await harness.root(context, { agent: { model: fake.ref() } });
				const finding = report();
				const head = commit(repo, { "c.ts": edited("c", 19) });
				const present = Revision.key({ base, head });
				const sides = Revision.parseKey(dismissedAt)!;
				const pairs = await TreePairs.ofPaths(repo, sides.base, sides.head, ["a.ts", "lib/x.ts"]);
				const answer: Dismissal = {
					by: "Maintainer",
					at: "2026-12-20T00:00:00Z",
					reason: "Constant.",
					kind: "wont-fix",
				};
				await root.commit(async (tx) => {
					await upsertFinding(tx, root.id, sighted, present);
					await upsertFinding(tx, root.id, finding, dismissedAt);
					await dismissFinding(tx, root.id, finding.id, answer, dismissedAt, "P1", undefined, (path) =>
						pairs.entries(path),
					);
					await recordRevision(tx, root.id, present);
				}, context);
				const state = (await harness.snapshot(FindingsDocument, root.id, context))!;
				const dismissed = await DismissedFindings.read(repo, { base, head }, state);
				await root.commit((tx) => reopenDismissals(tx, root.id, present, [], dismissed, producers), context);
				return (await readFindings(harness, root.id, present, context))[0]!.properties.status;
			} finally {
				await harness.close(context);
			}
		};
		const same = report();
		const trigger = { file: "a.ts", index: 0, snippet: "a 5 again", hash: snippetHash("a 5 again") };
		const retriggered = Finding.from({ ...same.toJSON(), properties: { ...same.properties, trigger } });
		expect(retriggered.id).toBe(same.id);
		expect(await status(retriggered)).toBe("new");
		expect(await status(same)).toBe("dismissed");
		// The host's lifecycle reopens on any producer's trigger, as the shared-record reader does; only the regions a
		// sighting cites are tested for the producers the review counts.
		expect(await status(retriggered, [{ check: "lens.other", version: "1" }])).toBe("new");
		expect(await status(same, [{ check: "lens.other", version: "1" }])).toBe("dismissed");
	});

	it("leaves a dismissal made after its read as it is, and names it, when only an uncounted producer sights it", async () => {
		const same = report();
		const trigger = { file: "a.ts", index: 0, snippet: "a 5 again", hash: snippetHash("a 5 again") };
		const retriggered = Finding.from({ ...same.toJSON(), properties: { ...same.properties, trigger } });
		const result = await review({
			files: {},
			sighted: retriggered,
			producers: [{ check: "lens.other", version: "1" }],
			between: async (harness, id) => {
				const root = await harness.root(context);
				const answer = {
					by: "Maintainer",
					at: "2026-12-20T01:00:00Z",
					reason: "Again.",
					kind: "wont-fix" as const,
				};
				await root.commit((tx) => dismissFinding(tx, root.id, id, answer).then(() => undefined), context);
			},
		});
		expect(result).toEqual({ status: "dismissed", unread: [same.id] });
	});

	it("keeps a dismissal an older Melian stored with no trigger when only an uncounted producer sights it", async () => {
		const fake = createFakeModels();
		const harness = await openHarness(createMemoryStorage(), { models: fake.models, registry: createRegistry() });
		try {
			const root = await harness.root(context, { agent: { model: fake.ref() } });
			const finding = report();
			const head = commit(repo, { "c.ts": edited("c", 19) });
			const present = Revision.key({ base, head });
			const sides = Revision.parseKey(dismissedAt)!;
			const pairs = await TreePairs.ofPaths(repo, sides.base, sides.head, ["a.ts", "lib/x.ts"]);
			const answer: Dismissal = { by: "Maintainer", at: "2026-12-20T00:00:00Z", reason: "Old.", kind: "wont-fix" };
			await root.commit(async (tx) => {
				await upsertFinding(tx, root.id, finding, present);
				await upsertFinding(tx, root.id, finding, dismissedAt);
				await dismissFinding(tx, root.id, finding.id, answer, dismissedAt, "P1", undefined, (path) =>
					pairs.entries(path),
				);
				const { dismissedTrigger: _, ...lifecycle } = (await tx.doc(FindingsDocument, root.id)).items[finding.id]!
					.lifecycle as Record<string, unknown>;
				(await tx.doc(FindingsDocument, root.id)).items[finding.id]!.lifecycle = lifecycle as never;
				await recordRevision(tx, root.id, present);
			}, context);
			const state = (await harness.snapshot(FindingsDocument, root.id, context))!;
			expect(state.items[finding.id]!.lifecycle).not.toHaveProperty("dismissedTrigger");
			const dismissed = await DismissedFindings.read(repo, { base, head }, state);
			const other = [{ check: "lens.other", version: "1" }];
			await root.commit((tx) => reopenDismissals(tx, root.id, present, [], dismissed, other), context);
			expect((await readFindings(harness, root.id, present, context))[0]!.properties.status).toBe("dismissed");
		} finally {
			await harness.close(context);
		}
	});

	it("reopens a dismissal when a selected producer reports it as more severe, and keeps it when as severe or less", async () => {
		const files = { "c.ts": edited("c", 19) };
		const again = async (severity: Severity, producers?: { check: string }[]) =>
			(
				await review({
					files: { ...files, "m.ts": lines(severity) },
					sighted: report([], [10, 14], severity),
					...(producers && { producers }),
				})
			).status;
		expect(await again("P0")).toBe("new");
		expect(await again("P1")).toBe("dismissed");
		expect(await again("P2")).toBe("dismissed");
		expect(await again("P0", [{ check: "lens.other" }])).toBe("dismissed");
	});

	describe("compares a later report with the ones that stood when the finding was dismissed", () => {
		const other = { check: "lens.other", version: "1" };
		// A lens whose refuted report still waits for a person.
		const floor = { check: "lens.trust-boundary", version: "1" };
		const by = (severity: Severity, producer = source) => {
			const { properties, ...rest } = report([], [10, 14], severity).toJSON();
			return Finding.from({
				...rest,
				properties: { ...properties, source: producer, failureScenario: "Unchecked input runs." },
			});
		};
		const verification = { executor: "llm" as const, version: "1", model: "faux/heavy" };
		const refuted: Verification = { ...verification, verdict: "refuted", reason: "Constant input." };
		const lowered: Verification = {
			...verification,
			verdict: "confirmed",
			reason: "It runs.",
			lowered: { from: "P1", to: "P3", reason: "Rarely reached." },
		};

		// Dismisses the finding `seen` reported at the first head, shown at `shown`, and reviews that head again, then a
		// second one where `later` reports it, judged `verdict` there. Returns its status at each.
		async function statuses(
			seen: [Finding, Verification?][],
			shown: Severity,
			later: Finding,
			verdict?: Verification,
		) {
			const fake = createFakeModels();
			const harness = await openHarness(createMemoryStorage(), { models: fake.models, registry: createRegistry() });
			try {
				const root = await harness.root(context, { agent: { model: fake.ref() } });
				const producers = [source, other, floor];
				const sides = Revision.parseKey(dismissedAt)!;
				const pairs = await TreePairs.ofPaths(repo, sides.base, sides.head, ["a.ts", "lib/x.ts"]);
				const answer: Dismissal = { by: "M", at: "2026-12-20T00:00:00Z", reason: "Fine.", kind: "false-positive" };
				const id = later.id;
				await root.commit(async (tx) => {
					for (const [each, judged] of seen) {
						await upsertFinding(tx, root.id, each, dismissedAt);
						if (judged) await upsertVerification(tx, root.id, dismissedAt, id, each.properties.source, judged);
					}
					await dismissFinding(tx, root.id, id, answer, dismissedAt, shown, producers, (path) =>
						pairs.entries(path),
					);
				}, context);
				const reviewed = async (revision: string) => {
					const state = (await harness.snapshot(FindingsDocument, root.id, context))!;
					const read = await DismissedFindings.read(repo, Revision.parseKey(revision)!, state);
					await root.commit((tx) => reopenDismissals(tx, root.id, revision, [], read, producers), context);
					return (await harness.snapshot(FindingsDocument, root.id, context))!.items[id]!.lifecycle.status;
				};
				const again = await reviewed(dismissedAt);
				const present = Revision.key({ base, head: commit(repo, { "c.ts": edited("c", 19) }) });
				await root.commit(async (tx) => {
					await upsertFinding(tx, root.id, later, present);
					if (verdict) await upsertVerification(tx, root.id, present, id, later.properties.source, verdict);
				}, context);
				return [again, await reviewed(present)];
			} finally {
				await harness.close(context);
			}
		}

		it("and so by the severity it was reported at, not the one a verifier lowered it to", async () => {
			expect(await statuses([[by("P1"), lowered]], "P3", by("P1"))).toEqual(["dismissed", "dismissed"]);
			expect(await statuses([[by("P1"), lowered]], "P3", by("P0"))).toEqual(["dismissed", "new"]);
		});

		it("and so not with one the verifier refuted, which the person was never asked about", async () => {
			const seen: [Finding, Verification?][] = [[by("P2")], [by("P0", other), refuted]];
			expect(await statuses(seen, "P2", by("P0", other))).toEqual(["dismissed", "new"]);
			expect(await statuses(seen, "P2", by("P2"))).toEqual(["dismissed", "dismissed"]);
		});

		it("and so with a refuted one the trust floor still puts to a person", async () => {
			const seen: [Finding, Verification?][] = [[by("P2")], [by("P0", floor), refuted]];
			expect(await statuses(seen, "P2", by("P0", floor))).toEqual(["dismissed", "dismissed"]);
			expect(await statuses([[by("P2")]], "P2", by("P0", floor), refuted)).toEqual(["dismissed", "new"]);
			expect(await statuses([[by("P2")]], "P2", by("P0", other), refuted)).toEqual(["dismissed", "dismissed"]);
		});

		it.each(["untested-behaviour", "melian/injection-attempt"])(
			"and so with a refuted %s report, which the trust floor protects from any lens",
			async (rule) => {
				const of = (severity: Severity) => {
					const { properties, ...rest } = report([], [10, 14], severity, rule).toJSON();
					return Finding.from({
						...rest,
						properties: { ...properties, failureScenario: "Unchecked input runs." },
					});
				};
				expect(await statuses([[of("P2")]], "P2", of("P0"), refuted)).toEqual(["dismissed", "new"]);
			},
		);

		it("and so with the worst of several that stood", async () => {
			const seen: [Finding, Verification?][] = [[by("P2")], [by("P1", other), lowered]];
			expect(await statuses(seen, "P2", by("P1", other))).toEqual(["dismissed", "dismissed"]);
		});

		it("and planted text as any other, since this machine can always dismiss the worse one", async () => {
			const planted = (severity: Severity) => report([], [10, 14], severity, "melian/injection-attempt");
			expect(await statuses([[planted("P1")]], "P1", planted("P1"))).toEqual(["dismissed", "dismissed"]);
			expect(await statuses([[planted("P1")]], "P1", planted("P0"))).toEqual(["dismissed", "new"]);
		});

		it("and with the refuted ones where none stood", async () => {
			expect(await statuses([[by("P0"), refuted]], "P0", by("P0"))).toEqual(["dismissed", "dismissed"]);
		});
	});

	it("tests only the sightings of the producers the review selected", async () => {
		const files = { "lib/x.ts": edited("x", 12) };
		expect((await review({ files, producers: [{ check: "lens.other" }] })).status).toBe("dismissed");
	});

	it("leaves a dismissal made again after its read, as it was but at another revision, as it is", async () => {
		const finding = report();
		const later = { ...finding.properties.evidence![0]!, startLine: 18, endLine: 19 };
		const moved = Finding.from({ ...finding.toJSON(), properties: { ...finding.properties, evidence: [later] } });
		expect(moved.id).toBe(finding.id);
		const result = await review({
			files: { "c.ts": edited("c", 19) },
			sighted: moved,
			between: async (harness, id, present) => {
				const root = await harness.root(context);
				const { head } = Revision.parseKey(present)!;
				const pairs = await TreePairs.ofPaths(repo, base, head, ["a.ts", "lib/x.ts"]);
				// Every field the first dismissal stored, so only the sighting it froze differs.
				const answer: Dismissal = {
					by: "Maintainer",
					at: "2026-12-20T00:00:00Z",
					reason: "Constant input.",
					kind: "false-positive",
				};
				await root.commit(
					(tx) =>
						dismissFinding(tx, root.id, id, answer, present, "P1", undefined, (path) => pairs.entries(path)).then(
							() => undefined,
						),
					context,
				);
			},
		});
		expect(result).toEqual({ status: "dismissed", unread: [finding.id] });
	});

	it("leaves a dismissal made after its read as it is, and names it", async () => {
		const result = await review({
			files: { "lib/x.ts": edited("x", 12) },
			between: async (harness, id) => {
				const root = await harness.root(context);
				const answer = {
					by: "Maintainer",
					at: "2026-12-20T01:00:00Z",
					reason: "Again.",
					kind: "wont-fix" as const,
				};
				await root.commit((tx) => dismissFinding(tx, root.id, id, answer).then(() => undefined), context);
			},
		});
		expect(result.status).toBe("dismissed");
		expect(result.unread).toHaveLength(1);
	});

	it("leaves a dismissal replaced after its read at the same time as it is, and names it", async () => {
		const result = await review({
			files: { "lib/x.ts": edited("x", 12) },
			between: async (harness, id) => {
				const root = await harness.root(context);
				// The helper's own time, so only what the dismissal says tells the two apart.
				const answer = {
					by: "Maintainer",
					at: "2026-12-20T00:00:00Z",
					reason: "Other.",
					kind: "wont-fix" as const,
				};
				await root.commit((tx) => dismissFinding(tx, root.id, id, answer).then(() => undefined), context);
			},
		});
		expect(result).toEqual({ status: "dismissed", unread: [expect.any(String)] });
	});

	it.each(["dismissedReason", "dismissedBy"] as const)(
		"leaves a dismissal whose %s alone changed after its read as it is, and names it",
		async (field) => {
			const result = await review({
				files: { "lib/x.ts": edited("x", 12) },
				between: async (harness, id) => {
					const root = await harness.root(context);
					await root.commit(async (tx) => {
						const { lifecycle } = (await tx.doc(FindingsDocument, root.id)).items[id]!;
						lifecycle[field] = "Other.";
					}, context);
				},
			});
			expect(result).toEqual({ status: "dismissed", unread: [report().id] });
		},
	);

	it("reopens nothing, and names the newer revision, when a review of another revision started after this one", async () => {
		const fake = createFakeModels();
		const harness = await openHarness(createMemoryStorage(), { models: fake.models, registry: createRegistry() });
		try {
			const root = await harness.root(context, { agent: { model: fake.ref() } });
			const finding = report();
			const sides = Revision.parseKey(dismissedAt)!;
			const pairs = await TreePairs.ofPaths(repo, sides.base, sides.head, ["a.ts", "lib/x.ts"]);
			const answer: Dismissal = {
				by: "Maintainer",
				at: "2026-12-20T00:00:00Z",
				reason: "Constant.",
				kind: "wont-fix",
			};
			// The present head touches a cited region, so only the newer start keeps the dismissal.
			const head = commit(repo, { "lib/x.ts": edited("x", 12) });
			const present = Revision.key({ base, head });
			await root.commit(async (tx) => {
				await upsertFinding(tx, root.id, finding, dismissedAt);
				await dismissFinding(tx, root.id, finding.id, answer, dismissedAt, "P1", undefined, (path) =>
					pairs.entries(path),
				);
				await upsertFinding(tx, root.id, finding, present);
				await recordRevision(tx, root.id, "base..newer");
			}, context);
			const state = (await harness.snapshot(FindingsDocument, root.id, context))!;
			const dismissed = await DismissedFindings.read(repo, { base, head }, state);
			const reopen = () =>
				root.commit((tx) => reopenDismissals(tx, root.id, present, [], dismissed, [source]), context);
			expect(await reopen()).toEqual({ unread: [], newer: "base..newer" });
			const after = (await harness.snapshot(FindingsDocument, root.id, context))!;
			expect(after.revisions).toEqual([dismissedAt, present, "base..newer"]);
			expect(after.items[finding.id]!.lifecycle.status).toBe("dismissed");
			await root.commit((tx) => recordRevision(tx, root.id, present), context);
			expect(await reopen()).toEqual({ unread: [] });
			expect((await harness.snapshot(FindingsDocument, root.id, context))!.items[finding.id]!.lifecycle.status).toBe(
				"new",
			);
		} finally {
			await harness.close(context);
		}
	});
});
