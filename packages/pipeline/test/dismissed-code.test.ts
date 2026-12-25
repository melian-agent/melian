import { chmodSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { type CitedRegion, LineMap, Revision } from "@melian-agent/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DismissedCode, DismissedFindings, RegionMaps } from "../src/dismissed-code.ts";
import type { FindingsState } from "../src/findings.ts";
import { commit, createRepository, gitIn, lines, removeRepository } from "./fixtures/repo.ts";

const twenty = (name: string) => Array.from({ length: 20 }, (_, index) => `${name} ${index + 1}`);
const edited = (name: string, line: number, text: string) =>
	twenty(name).map((each, index) => (index === line - 1 ? text : each));
const head = (path: string, startLine: number, endLine = startLine): CitedRegion => ({
	path,
	side: "head",
	startLine,
	endLine,
});

// A finding on `a.ts` 5 to 6 that cites `lib/x.ts` 10 to 14.
const dismissed = [head("a.ts", 5, 6), head("lib/x.ts", 10, 14)];

let repo: string;
let base: string;
let at: string;

beforeEach(() => {
	repo = createRepository();
	base = commit(repo, { "a.ts": lines(...twenty("a")), "lib/x.ts": lines(...twenty("x")) });
	at = commit(repo, { "a.ts": lines(...edited("a", 5, "a five")) });
});

afterEach(() => removeRepository(repo));

async function now(files: Record<string, string>, remove: string[] = [], presentBase = base): Promise<DismissedCode> {
	const present = commit(repo, files, remove);
	return DismissedCode.read(
		new RegionMaps(repo, { base: presentBase, head: present }),
		Revision.key({ base, head: at }),
		dismissed,
	);
}

describe("DismissedCode", () => {
	it("holds, and covers a sighting inside its moved regions, past an edit above them", async () => {
		const code = await now({ "a.ts": lines("a 0", ...edited("a", 5, "a five")) });
		expect(code.untouched()).toBe(true);
		expect(code.covers([head("a.ts", 6, 7)])).toBe(true);
		expect(code.covers([head("a.ts", 6, 8)], "overlapping")).toBe(true);
		expect(code.covers([head("a.ts", 6, 7), head("lib/x.ts", 11, 12)])).toBe(true);
		expect(code.covers([head("lib/x.ts", 10, 14)])).toBe(true);
	});

	it("ends when an edit touches a region", async () => {
		expect((await now({ "lib/x.ts": lines(...edited("x", 12, "x changed")) })).untouched()).toBe(false);
	});

	it("says where its regions are now, and nothing once an edit touches one of them", async () => {
		const above = await now({ "a.ts": lines("a 0", ...edited("a", 5, "a five")) });
		expect(above.now()).toEqual([head("a.ts", 6, 7), head("lib/x.ts", 10, 14)]);
		expect((await now({ "lib/x.ts": lines(...edited("x", 12, "x changed")) })).now()).toBeUndefined();
	});

	it("ends when an edit sits on the line beside a region", async () => {
		expect((await now({ "lib/x.ts": lines(...edited("x", 9, "x changed")) })).untouched()).toBe(false);
	});

	it("holds past an edit two lines from a region", async () => {
		expect((await now({ "lib/x.ts": lines(...edited("x", 8, "x changed")) })).untouched()).toBe(true);
	});

	it("ends when the file a region names is renamed", async () => {
		expect((await now({ "lib/y.ts": lines(...twenty("x")) }, ["lib/x.ts"])).untouched()).toBe(false);
	});

	it("does not cover a sighting region that widens into a changed line, though the dismissal's own regions hold", async () => {
		const code = await now({ "lib/x.ts": lines(...edited("x", 2, "x changed")) });
		expect(code.untouched()).toBe(true);
		expect(code.covers([head("lib/x.ts", 10, 14)])).toBe(true);
		expect(code.covers([head("lib/x.ts", 1, 10)])).toBe(false);
		// A restatement overlaps the region, so only the changed line it reaches refuses it.
		expect(code.covers([head("lib/x.ts", 4, 10)], "overlapping")).toBe(true);
		expect(code.covers([head("lib/x.ts", 1, 10)], "overlapping")).toBe(false);
	});

	it("does not cover a region in a file or on a side the dismissal never named, or one on lines it does not overlap", async () => {
		const code = await now({});
		expect(code.covers([head("c.ts", 1)])).toBe(false);
		expect(code.covers([{ ...head("a.ts", 5, 6), side: "base" }])).toBe(false);
		expect(code.covers([head("a.ts", 15, 16)])).toBe(false);
		expect(code.covers([head("a.ts", 6, 9)], "overlapping")).toBe(true);
		expect(code.covers([head("a.ts", 7, 9)], "overlapping")).toBe(false);
		expect(code.covers([head("a.ts", 5, 6), head("a.ts", 15, 16)], "overlapping")).toBe(false);
	});

	it("maps a base-side region from the dismissed base to the present one, so a merge of main that edits it ends the dismissal", async () => {
		const onBase = (startLine: number, endLine = startLine) => [
			{ ...head("a.ts", startLine, endLine), side: "base" as const },
		];
		// The dismissed head edits the lines the base-side region names, so only a map from the base keeps it.
		const edits = commit(repo, { "a.ts": lines(...edited("a", 10, "a ten on the branch")) });
		const read = (presentBase: string) =>
			DismissedCode.read(
				new RegionMaps(repo, { base: presentBase, head: edits }),
				Revision.key({ base, head: edits }),
				onBase(10, 11),
			);
		expect((await read(base)).untouched()).toBe(true);
		const shifted = commit(repo, { "a.ts": lines("a 0", ...twenty("a")) });
		const moved = await read(shifted);
		expect(moved.untouched()).toBe(true);
		expect(moved.covers(onBase(12))).toBe(true);
		expect(moved.covers(onBase(10))).toBe(false);
		const merged = commit(repo, { "a.ts": lines(...edited("a", 10, "a ten on main")) });
		expect((await read(merged)).untouched()).toBe(false);
	});

	it("does not cover a sighting that widens across a deletion beside its untouched region", async () => {
		const code = await now({ "lib/x.ts": lines(...twenty("x").filter((_, index) => index !== 2)) });
		// Deleting line 3 moves the region to 9 to 13; the deletion sits between new lines 2 and 3.
		expect(code.untouched()).toBe(true);
		expect(code.covers([head("lib/x.ts", 9, 13)])).toBe(true);
		expect(code.covers([head("lib/x.ts", 2, 12)])).toBe(false);
		expect(code.covers([head("lib/x.ts", 4, 12)], "overlapping")).toBe(true);
		expect(code.covers([head("lib/x.ts", 2, 12)], "overlapping")).toBe(false);
	});

	describe("a path git cannot diff as text", () => {
		// The dismissal was made at `from`; `regions` are read at a present head of `to` over the same base.
		const read = (from: string, to: string, regions: CitedRegion[], presentBase = base) =>
			DismissedCode.read(
				new RegionMaps(repo, { base: presentBase, head: to }),
				Revision.key({ base, head: from }),
				regions,
			);
		const link = (target: string) => {
			rmSync(join(repo, "link.ts"), { force: true });
			symlinkSync(target, join(repo, "link.ts"));
			return commit(repo, {});
		};

		it("holds while a path absent at the dismissed head stays absent, and ends once it appears", async () => {
			const later = commit(repo, { "c.ts": "c\n" });
			expect((await read(at, later, [head("gone.ts", 1, 2)])).untouched()).toBe(true);
			const appeared = commit(repo, { "gone.ts": lines(...twenty("g")) });
			expect((await read(at, appeared, [head("gone.ts", 1, 2)])).untouched()).toBe(false);
		});

		// A link's own entry says nothing of the file it points to, so it rests on code no map can show untouched.
		it("never holds on a symlink, whether or not its target changes", async () => {
			const from = link("a.ts");
			const same = commit(repo, { "c.ts": "c\n" });
			expect((await read(from, same, [head("link.ts", 1)])).untouched()).toBe(false);
			const moved = link("lib/x.ts");
			expect((await read(from, moved, [head("link.ts", 1)])).untouched()).toBe(false);
		});

		it("reads whether a path is text from the present base's attributes, not the dismissed head's", async () => {
			const marked = commit(repo, { ".gitattributes": "lib/x.ts -diff\n" });
			const changed = commit(repo, { "lib/x.ts": lines(...edited("x", 2, "x changed")) });
			expect((await read(at, changed, [head("lib/x.ts", 10, 14)])).untouched()).toBe(true);
			expect((await read(at, changed, [head("lib/x.ts", 10, 14)], marked)).untouched()).toBe(false);
		});

		it("holds while a file marked -diff is unchanged, and ends once it changes", async () => {
			const marked = commit(repo, { ".gitattributes": "lib/x.ts -diff\n" });
			const same = commit(repo, { "c.ts": "c\n" });
			expect((await read(marked, same, [head("lib/x.ts", 10, 14)], marked)).untouched()).toBe(true);
			const changed = commit(repo, { "lib/x.ts": lines(...edited("x", 2, "x changed")) });
			expect((await read(marked, changed, [head("lib/x.ts", 10, 14)], marked)).untouched()).toBe(false);
		});
	});

	it("holds nowhere when its revision cannot be read, or names commits git does not hold", async () => {
		const present = gitIn(repo, "rev-parse", "HEAD");
		const maps = new RegionMaps(repo, { base, head: present });
		expect((await DismissedCode.read(maps, "not a revision", dismissed)).untouched()).toBe(false);
		const gone = Revision.key({ base: "0".repeat(40), head: "1".repeat(40) });
		expect((await DismissedCode.read(maps, gone, dismissed)).untouched()).toBe(false);
	});

	it("fails, rather than read the code as changed, when git cannot be started", async () => {
		// Git starts in the repository's folder, so one that is gone fails to start, as a process limit can make it.
		const later = commit(repo, { "other.ts": "o\n" });
		const maps = new RegionMaps(join(repo, "gone"), { base, head: later });
		await expect(DismissedCode.read(maps, Revision.key({ base, head: at }), dismissed)).rejects.toMatchObject({
			name: "ChangesetError",
			code: "gitUnavailable",
		});
	});

	it("holds nowhere for a dismissal stored with a kind and no frozen sighting", async () => {
		const lifecycle = {
			status: "dismissed",
			history: [],
			proof: [],
			dismissedKind: "false-positive",
			dismissedBy: "Maintainer",
			dismissedReason: "Constant input.",
			dismissedAt: "2026-12-20T00:00:00Z",
		};
		const state = {
			revisions: [],
			items: { f: { lifecycle, sightings: {} } },
			versions: {},
		} as unknown as FindingsState;
		const read = await DismissedFindings.read(repo, { base, head: at }, state);
		expect(read.holds("f", lifecycle as never, [head("a.ts", 5)])).toBe(false);
	});

	it("holds nowhere with no regions to rest on", async () => {
		expect((await now({})).untouched()).toBe(true);
		const maps = new RegionMaps(repo, { base, head: at });
		expect((await DismissedCode.read(maps, Revision.key({ base, head: at }), [])).untouched()).toBe(false);
	});

	it("does not cover an untouched line of a file whose dismissed region an edit touched", async () => {
		const code = await now({ "lib/x.ts": lines(...edited("x", 12, "x changed")) });
		// Line 10 is untouched and inside the region as it was dismissed, so only the region's own touch refuses it.
		expect(code.covers([head("lib/x.ts", 10)])).toBe(false);
		expect(code.covers([head("a.ts", 6)])).toBe(true);
	});

	it("reads each file's line map once, however many regions name it", async () => {
		const between = vi.spyOn(LineMap, "between");
		try {
			// Both files change, away from every region, so each needs its line map.
			const present = commit(repo, {
				"a.ts": lines(...edited("a", 5, "a five").slice(0, 19), "a changed"),
				"lib/x.ts": lines(...edited("x", 1, "x changed")),
			});
			const twice = [head("a.ts", 5, 6), head("a.ts", 8), head("lib/x.ts", 10, 14), head("lib/x.ts", 16)];
			await DismissedCode.read(
				new RegionMaps(repo, { base, head: present }),
				Revision.key({ base, head: at }),
				twice,
			);
			expect(between.mock.calls.map(([, { path }]) => path).sort()).toEqual(["a.ts", "lib/x.ts"]);
		} finally {
			between.mockRestore();
		}
	});

	it("covers, for a restatement, a region that ends on the dismissal's first line, and none that ends before it", () => {
		const code = DismissedCode.atRevision(dismissed);
		expect(code.covers([head("a.ts", 3, 5)], "overlapping")).toBe(true);
		expect(code.covers([head("a.ts", 1, 3)], "overlapping")).toBe(false);
	});

	it("covers a sighting only when each region it cites lies inside one of the dismissal's regions", async () => {
		const code = DismissedCode.atRevision([head("lib/x.ts", 10, 12), head("lib/x.ts", 15, 16)]);
		expect(code.covers([head("lib/x.ts", 10, 12)])).toBe(true);
		expect(code.covers([head("lib/x.ts", 11)])).toBe(true);
		expect(code.covers([head("lib/x.ts", 9, 13)])).toBe(false);
		expect(code.covers([head("lib/x.ts", 9, 12)])).toBe(false);
		expect(code.covers([head("lib/x.ts", 10, 13)])).toBe(false);
		expect(code.covers([head("lib/x.ts", 5, 20)])).toBe(false);
		// Lines 10 to 16 span both regions and the gap between them, which the dismissal never named.
		expect(code.covers([head("lib/x.ts", 10, 16)])).toBe(false);
		expect(code.covers([head("lib/x.ts", 10, 12), head("lib/x.ts", 15, 16)])).toBe(true);
	});

	it("covers, once its regions moved, only a sighting inside where they moved to", async () => {
		// A line added above moves `a.ts` 5 to 6 to 6 to 7.
		const code = await now({ "a.ts": lines("a 0", ...edited("a", 5, "a five")) });
		expect(code.covers([head("a.ts", 6, 7)])).toBe(true);
		expect(code.covers([head("a.ts", 5, 7)])).toBe(false);
		expect(code.covers([head("a.ts", 6, 8)])).toBe(false);
	});

	it("at its own revision, maps every region to itself and covers by its lines alone", () => {
		const code = DismissedCode.atRevision(dismissed);
		expect(code.untouched()).toBe(true);
		expect(code.covers([head("a.ts", 5, 6), head("lib/x.ts", 14)])).toBe(true);
		expect(code.covers([head("a.ts", 6, 9), head("lib/x.ts", 14)], "overlapping")).toBe(true);
		expect(code.covers([head("a.ts", 7, 9)], "overlapping")).toBe(false);
		expect(code.covers([head("lib/y.ts", 10)])).toBe(false);
		expect(DismissedCode.atRevision([]).untouched()).toBe(false);
		// No regions are not lines that every dismissal covers.
		expect(DismissedCode.atRevision([]).now()).toBeUndefined();
	});
});

describe("DismissedFindings", () => {
	it("reads only the findings its state holds dismissed, so it answers nothing of a live one", async () => {
		// A finding the state holds live, with none of a dismissal's fields.
		const state = {
			revisions: [],
			items: { live: { lifecycle: { status: "new" }, sightings: {} } },
			versions: {},
		} as unknown as FindingsState;
		const read = await DismissedFindings.read(repo, { base, head: at }, state);
		expect(read.holds("live", state.items.live!.lifecycle, [head("a.ts", 5)])).toBeUndefined();
	});
});

describe("DismissedFindings, by the entries and modes it compares", () => {
	// A finding on `a.ts` line 5, dismissed at `base`...`at` as handled by `lib/x.ts`, at the entries it had there.
	const state = (mitigating: ReturnType<typeof entriesOf>) =>
		({
			revisions: [],
			items: {
				f: {
					lifecycle: {
						status: "dismissed",
						history: [],
						proof: [],
						dismissedKind: "mitigated-elsewhere",
						dismissedMitigating: [mitigating],
						dismissedSighting: {
							revision: Revision.key({ base, head: at }),
							sighting: {
								ruleId: "r",
								level: "warning",
								message: { text: "m" },
								partialFingerprints: {},
								locations: [
									{ physicalLocation: { artifactLocation: { uri: "a.ts" }, region: { startLine: 5 } } },
								],
								properties: { id: "f", path: "a.ts", occurrence: 0, severity: "P2" },
							},
						},
					},
					sightings: {},
				},
			},
			versions: {},
		}) as unknown as FindingsState;
	const entriesOf = (path: string, at: { base: string; head: string }) => {
		const read = (commit: string) => {
			const [mode, , oid] = gitIn(repo, "ls-tree", commit, "--", path).split(/\s+/);
			return { mode: mode!, oid: oid! };
		};
		return { path, base: read(at.base), head: read(at.head) };
	};

	it("ends a dismissal when only the present base's entry of a mitigating file changes", async () => {
		const dismissal = state(entriesOf("lib/x.ts", { base, head: at }));
		const lifecycle = dismissal.items.f!.lifecycle;
		const same = await DismissedFindings.read(repo, { base, head: at }, dismissal);
		expect(same.holds("f", lifecycle, [head("a.ts", 5)])).toBe(true);
		// A merge of main changes the mitigating file on the base side alone; the head keeps the entry it was dismissed at.
		gitIn(repo, "checkout", "--quiet", base);
		const moved = commit(repo, { "lib/x.ts": lines(...edited("x", 2, "x on main")) });
		const read = await DismissedFindings.read(repo, { base: moved, head: at }, dismissal);
		expect(read.holds("f", lifecycle, [head("a.ts", 5)])).toBe(false);
	});

	it("ends a dismissal whose cited file becomes a symlink to the text it held, though its blob stays the same", async () => {
		// The file's whole text is a path, so a symlink to that path stores the very same blob under another mode.
		const file = commit(repo, { "t.ts": "a.ts" });
		const cited = [head("t.ts", 1)];
		const read = (to: string) =>
			DismissedCode.read(new RegionMaps(repo, { base, head: to }), Revision.key({ base, head: file }), cited);
		chmodSync(join(repo, "t.ts"), 0o755);
		const executable = commit(repo, {});
		// A mode change that keeps the file text keeps its lines, by the decision's rule that only a text change touches.
		expect((await read(executable)).untouched()).toBe(true);
		rmSync(join(repo, "t.ts"));
		symlinkSync("a.ts", join(repo, "t.ts"));
		const linked = commit(repo, {});
		expect(gitIn(repo, "rev-parse", `${linked}:t.ts`)).toBe(gitIn(repo, "rev-parse", `${file}:t.ts`));
		expect((await read(linked)).untouched()).toBe(false);
	});

	it("ends a dismissal citing a symlink whose target file changed, though the link itself did not, and holds it at its own revision", async () => {
		commit(repo, { "target.ts": lines(...twenty("t")) });
		symlinkSync("target.ts", join(repo, "link.ts"));
		const dismissedAt = commit(repo, {});
		const edited_ = commit(repo, { "target.ts": lines(...edited("t", 3, "t changed")) });
		expect(gitIn(repo, "rev-parse", `${edited_}:link.ts`)).toBe(gitIn(repo, "rev-parse", `${dismissedAt}:link.ts`));
		const read = (to: string) =>
			DismissedCode.read(new RegionMaps(repo, { base, head: to }), Revision.key({ base, head: dismissedAt }), [
				head("link.ts", 1),
			]);
		expect((await read(edited_)).untouched()).toBe(false);
		// At the revision it was made at nothing can have moved, a link's target included, as the shared reader holds it.
		expect((await read(dismissedAt)).untouched()).toBe(true);
	});

	it("keeps a dismissal citing a path absent at both commits", async () => {
		const later = commit(repo, { "other.ts": "o\n" });
		const code = await DismissedCode.read(
			new RegionMaps(repo, { base, head: later }),
			Revision.key({ base, head: at }),
			[head("gone.ts", 1)],
		);
		expect(code.untouched()).toBe(true);
	});
});
