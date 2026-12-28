import { rmSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import {
	Changeset,
	everyRecordCounts,
	Lens,
	type LensPayload,
	loadConfig,
	MemoryRecordStore,
	RecordSet,
	reviewPayloads,
	Standards,
} from "@melian-agent/core";
import { createMemoryStorage } from "@melian-agent/pipeline";
import {
	createFakeModels,
	fauxAssistantMessage,
	fauxToolCall,
	scriptConversations,
} from "@melian-agent/pipeline/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ChangeLenses, triageFloor } from "../src/change-lenses.ts";
import { CoverageReader, PresentChange } from "../src/coverage-reader.ts";
import { FilePolicies } from "../src/policy-digest.ts";
import { ReviewHarness, reviewChangeset } from "../src/review.ts";
import { commit, createRepository, gitIn, lines, removeRepository } from "./fixtures/repo.ts";

// Issue #962: a folder's own melian.yaml sets how hard a lens looks at its files, and a file read that hard is read.

const root = "tiers:\n  full: [lens.correctness]\nmodels:\n  medium: { model: fake/a }\n  heavy: { model: fake/a }\n";
const level = (band: string) => `lenses:\n  correctness: { level: ${band} }\n`;
const thirty = (name: string, edits: Record<number, string> = {}) =>
	lines(...Array.from({ length: 30 }, (_, index) => edits[index + 1] ?? `${name} ${index + 1}`));
const edited = (name: string) => thirty(name, { 5: `${name} five` });

let repo: string;
let records: MemoryRecordStore;
beforeEach(() => {
	repo = createRepository();
	records = new MemoryRecordStore({ payloads: reviewPayloads });
});
afterEach(() => removeRepository(repo));

const on = <T>(branch: string, act: () => T): T => {
	gitIn(repo, "checkout", "--quiet", branch);
	return act();
};

// Main with `files` beside a root policy, a file in the root and one in `pay/`, and a branch `feature` that has none of
// the change yet.
function start(files: Record<string, string>): void {
	commit(repo, { "melian.yaml": root, "a.ts": thirty("a"), "pay/c.ts": thirty("c"), ...files });
	gitIn(repo, "checkout", "--quiet", "-b", "feature");
}
const change = () => commit(repo, { "a.ts": edited("a"), "pay/c.ts": edited("c") });

// What a review or a reader of the change takes from main as it is now, as a pull request's does.
async function policyNow() {
	const changeset = await Changeset.resolve(repo, "main...feature");
	const policy = { kind: "revision", commit: gitIn(repo, "rev-parse", "main") } as const;
	const paths = changeset.revision.paths();
	return {
		changeset,
		policy,
		config: (await loadConfig(repo, policy, ".")).config,
		lenses: await Lens.load(repo, policy, paths),
		standards: await Standards.load(repo, policy, paths),
	};
}

// One review in which the lens reads every file. Gives the level of each run, by the folder its lens belongs to.
async function review(): Promise<Record<string, string>> {
	const { changeset, ...given } = await policyNow();
	const fake = createFakeModels({ provider: "fake", models: [{ id: "a" }] });
	const reads = () => [
		fauxAssistantMessage(fauxToolCall("read_diff", { paths: [...changeset.revision.paths()] }), {
			stopReason: "toolUse",
		}),
		fauxAssistantMessage("Done."),
	];
	scriptConversations(
		fake,
		// A folder's own lens is told apart by what it adds, so it is looked for first.
		["Mind the money.", "Mind the dates.", "You are the correctness reviewer"].map((match) => ({
			match,
			replies: reads(),
		})),
	);
	const harness = await ReviewHarness.open(createMemoryStorage(), fake.review, { retry: false });
	const own = new MemoryRecordStore({ payloads: reviewPayloads });
	try {
		await reviewChangeset({ harness, changeset, ...given, checks: [], models: fake.review, records: own });
	} finally {
		await harness.close();
	}
	const made = await own.list(changeset.id);
	await records.add(made);
	const scopes = new Map(given.lenses.map((lens) => [lens.version, lens.scope]));
	return Object.fromEntries(
		made
			.filter(({ kind }) => kind === "lens")
			.map(({ payload }) => payload as LensPayload)
			.map((lens) => [scopes.get(lens.version)!, lens.level]),
	);
}

// What every review so far leaves each file owed, by the folder of the lens that owes it: nothing for a file it covers.
async function owes(): Promise<Record<string, readonly string[]>> {
	const { changeset, policy, config, lenses, standards } = await policyNow();
	const floor = triageFloor({ policy });
	const selection = await ChangeLenses.read({ changeset, lenses, config, tier: "full", policy, floor });
	const policies = await FilePolicies.read({ changeset, policy, lenses: selection, standards, floor, config });
	const set = RecordSet.of(await records.list(changeset.id), { counts: everyRecordCounts, payloads: reviewPayloads });
	const { rows } = CoverageReader.of(set, changeset.id).read(await PresentChange.read(changeset, set), policies);
	const scopes = new Map(lenses.map((lens) => [lens.version, lens.scope]));
	return Object.fromEntries(rows.map((row) => [`${scopes.get(row.version)}:${row.key}`, row.reasons]));
}

describe("a folder whose own melian.yaml sets a lens's level", { timeout: 60_000 }, () => {
	it.each([
		["a deeper least level", "{ floor: deep }", "deep"],
		["a shallower highest level", "{ ceiling: careful }", "careful"],
		["one level alone", "{ floor: quick, ceiling: quick }", "careful"],
	])("owes nothing once a review has read every file, with %s", async (_, band, ran) => {
		start({ "pay/melian.yaml": level(band) });
		change();

		expect(await owes()).toEqual({ ":a.ts": ["noRecord"], ":pay/c.ts": ["noRecord"] });
		expect(await review()).toEqual({ "": ran });
		expect(await owes()).toEqual({ ":a.ts": [], ":pay/c.ts": [] });
	});

	it("owes nothing where one folder asks for more than another's highest level", async () => {
		start({
			"pay/melian.yaml": level("{ ceiling: careful }"),
			"b/melian.yaml": level("{ floor: deep }"),
			"b/d.ts": thirty("d"),
		});
		commit(repo, { "b/d.ts": edited("d"), "pay/c.ts": edited("c") });

		expect(await review()).toEqual({ "": "deep" });
		expect(await owes()).toEqual({ ":b/d.ts": [], ":pay/c.ts": [] });
	});

	it.each<[string, string, Record<string, readonly string[]>]>([
		["which model that level tries first", "deep", { ":b/d.ts": ["digest"], ":pay/c.ts": ["digest"] }],
		["which model a level no run reached tries first", "careful", { ":b/d.ts": [], ":pay/c.ts": [] }],
	])(
		"holds a run above a folder's highest level to the route it took, when main changes %s",
		async (_, floor, owed) => {
			const routed = (model: string, fallback: string) =>
				`tiers:\n  full: [lens.correctness]\nmodels:\n  light: { model: fake/a }\n  heavy: { model: ${model}, fallbacks: [${fallback}] }\n`;
			start({
				"melian.yaml": routed("fake/a", "fake/b"),
				".melian/lenses/correctness/LENS.md":
					"---\nname: correctness\nextends: correctness\nlevels: { careful: { tier: light }, deep: { tier: heavy } }\n---\n",
				"pay/melian.yaml": level("{ ceiling: careful }"),
				"b/melian.yaml": level(`{ floor: ${floor}, ceiling: ${floor} }`),
				"b/d.ts": thirty("d"),
			});
			commit(repo, { "b/d.ts": edited("d"), "pay/c.ts": edited("c") });
			expect(await review()).toEqual({ "": floor });
			expect(await owes()).toEqual({ ":b/d.ts": [], ":pay/c.ts": [] });

			on("main", () => commit(repo, { "melian.yaml": routed("fake/b", "fake/a") }));
			expect(await owes()).toEqual(owed);
		},
	);

	it("runs a change to its files alone at the level it asks, and owes nothing after", async () => {
		start({ "pay/melian.yaml": level("{ floor: quick, ceiling: quick }") });
		commit(repo, { "pay/c.ts": edited("c") });

		expect(await review()).toEqual({ "": "quick" });
		expect(await owes()).toEqual({ ":pay/c.ts": [] });
	});

	it.each([
		["adds one that asks for less", {}, "{ floor: quick, ceiling: quick }", "careful"],
		["edits one to ask for less", { "pay/melian.yaml": level("{ floor: deep }") }, "{ ceiling: quick }", "deep"],
	])("judges a change that %s by main's, until main has it", async (_, before, band, ran) => {
		start(before);
		commit(repo, { "pay/c.ts": edited("c"), "pay/melian.yaml": level(band) });

		expect(await review()).toEqual({ "": ran });
		expect(await owes()).toEqual({ ":pay/c.ts": [], ":pay/melian.yaml": [] });
	});

	it.each([
		["into", "m.ts", "pay/m.ts"],
		["out of", "pay/m.ts", "m.ts"],
	])("holds a file moved %s it to its level", async (_, from, to) => {
		start({ "pay/melian.yaml": level("{ floor: deep }"), [from]: thirty("moved") });
		unlinkSync(join(repo, from));
		commit(repo, { [to]: thirty("moved", { 5: "moved five" }) });

		expect(await review()).toEqual({ "": "deep" });
		expect(await owes()).toEqual({ [`:${to}`]: [] });
	});

	it("owes a file reviewed before it moved in", async () => {
		start({ "pay/melian.yaml": level("{ floor: deep }"), "m.ts": thirty("moved") });
		commit(repo, { "m.ts": thirty("moved", { 5: "moved five" }) });
		expect(await review()).toEqual({ "": "careful" });
		expect(await owes()).toEqual({ ":m.ts": [] });

		rmSync(join(repo, "m.ts"));
		commit(repo, { "pay/m.ts": thirty("moved", { 5: "moved five" }) });
		expect(await owes()).toEqual({ ":pay/m.ts": ["noRecord"] });
		expect(await review()).toEqual({ "": "deep" });
		expect(await owes()).toEqual({ ":pay/m.ts": [] });
	});

	const own = (text: string) => `---\nname: correctness\nextends: correctness\n---\n${text}\n`;

	it("counts no read by another folder's lens of the same name", async () => {
		start({
			"pay/melian.yaml": level("{ floor: deep }"),
			"b/melian.yaml": level("{ floor: deep }"),
			"b/d.ts": thirty("d"),
		});
		change();
		commit(repo, { "b/d.ts": edited("d") });
		expect(await review()).toEqual({ "": "deep" });
		expect(await owes()).toEqual({ ":a.ts": [], ":b/d.ts": [], ":pay/c.ts": [] });

		const lens = "/.melian/lenses/correctness/LENS.md";
		on("main", () => commit(repo, { [`pay${lens}`]: own("Mind the money."), [`b${lens}`]: own("Mind the dates.") }));
		const owed = await owes();
		expect(owed[":a.ts"]).toEqual([]);
		expect(owed["pay:pay/c.ts"]).not.toEqual([]);
		expect(owed["b:b/d.ts"]).not.toEqual([]);

		gitIn(repo, "checkout", "--quiet", "feature");
		expect(await review()).toEqual({ "": "careful", pay: "deep", b: "deep" });
		expect(await owes()).toEqual({ ":a.ts": [], "b:b/d.ts": [], "pay:pay/c.ts": [] });
	});

	it("counts a file a lens the folder turns off read, as the review reads it", async () => {
		start({ "pay/melian.yaml": "lenses:\n  correctness: { enabled: false, level: { floor: deep } }\n" });
		change();

		expect(await review()).toEqual({ "": "deep" });
		expect(await owes()).toEqual({ ":a.ts": [], ":pay/c.ts": [] });
	});

	it.each([
		["the root asks for more", "melian.yaml", root + level("{ floor: deep }"), ["digest", "level"], []],
		["the root's highest level falls", "melian.yaml", root + level("{ ceiling: careful }"), ["digest"], []],
		["the folder asks for more", "pay/melian.yaml", level("{ floor: deep, ceiling: deep }"), [], ["digest", "level"]],
		["the folder asks for less", "pay/melian.yaml", level("{ floor: quick, ceiling: careful }"), [], ["digest"]],
	])("owes what a review read before %s", async (_, file, text, outside, inside) => {
		start({ "pay/melian.yaml": level("{ floor: careful, ceiling: careful }") });
		change();
		expect(await review()).toEqual({ "": "careful" });
		expect(await owes()).toEqual({ ":a.ts": [], ":pay/c.ts": [] });

		on("main", () => commit(repo, { [file]: text }));
		expect(await owes()).toEqual({ ":a.ts": outside, ":pay/c.ts": inside });
	});

	it("owes a folder's file when the root changes the end of the range the folder leaves to it", async () => {
		start({ "pay/melian.yaml": level("{ floor: careful }") });
		change();
		await review();

		on("main", () => commit(repo, { "melian.yaml": root + level("{ ceiling: careful }") }));
		expect(await owes()).toEqual({ ":a.ts": ["digest"], ":pay/c.ts": ["digest"] });
	});
});
