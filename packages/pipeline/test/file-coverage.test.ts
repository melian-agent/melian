import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	Changeset,
	diffFlags,
	Finding,
	Lens,
	LevelBand,
	loadConfig,
	Standards,
	StandardsReading,
} from "@melian-agent/core";
import {
	ChangeLenses,
	coverageVersion,
	FilePolicies,
	FindingCitation,
	PolicyDigest,
	TreePairs,
} from "@melian-agent/pipeline";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { gitIn, isolatedGitEnv, writeFiles } from "./fixtures/repo.ts";

const policy = [
	"tiers:",
	"  full: [lens.correctness, lens.conventions]",
	"models:",
	"  medium: { model: fake/medium, accept: [fake/medium, fake/spare] }",
	"  heavy: { model: fake/heavy, fallbacks: [fake/backup] }",
	"",
].join("\n");

let repo: string;

beforeEach(() => {
	for (const [key, value] of Object.entries(isolatedGitEnv)) vi.stubEnv(key, value);
	repo = realpathSync(mkdtempSync(join(tmpdir(), "melian-file-coverage-")));
	gitIn(repo, "init", "--quiet", "--initial-branch=main");
});

afterEach(() => {
	vi.unstubAllEnvs();
	rmSync(repo, { recursive: true, force: true });
});

function commit(files: Record<string, string>, message = "commit"): string {
	writeFiles(repo, files);
	gitIn(repo, "add", "--all");
	gitIn(repo, "commit", "--quiet", "--allow-empty", "-m", message);
	return gitIn(repo, "rev-parse", "HEAD");
}

// `main` holds the policy and `base`; `feature` writes `head` on top.
function branches(base: Record<string, string>, head: Record<string, string>): void {
	commit({ "melian.yaml": policy, ...base }, "base");
	gitIn(repo, "checkout", "--quiet", "-b", "feature");
	commit(head, "head");
}

async function policiesOf(changeset: Changeset): Promise<FilePolicies> {
	const source = { kind: "revision", commit: changeset.revision.base } as const;
	const paths = changeset.revision.paths();
	const { config } = await loadConfig(repo, source, ".");
	const lenses = await Lens.load(repo, source, paths);
	return FilePolicies.read({
		changeset,
		policy: source,
		lenses: await ChangeLenses.read({ changeset, lenses, config, tier: "full", policy: source, floor: "quick" }),
		standards: await Standards.load(repo, source, paths),
		floor: "quick",
		config,
	});
}

const resolve = () => Changeset.resolve(repo, "main...feature");

function finding(
	file: string,
	options: { rule?: string; cites?: string[]; causes?: string[]; check?: string } = {},
): Finding {
	return Finding.create({
		rule: options.rule ?? "wrong-result",
		message: "wrong",
		file,
		startLine: 1,
		snippet: "line",
		occurrence: 0,
		cause: "introduced",
		failureScenario: "it fails",
		evidence: [file, ...(options.cites ?? []), ...(options.causes ?? [])].map((cited, index) => ({
			file: cited,
			startLine: 1,
			role: cited === file || index > (options.cites ?? []).length ? ("cause" as const) : ("context" as const),
			revision: "head" as const,
			snippet: "line",
		})),
		severity: "P2",
		explanation: { what: "wrong", whyHere: "here", whatToDo: "fix" },
		source: { check: options.check ?? "lens.correctness", version: "1" },
	});
}

describe("the pairs of a change", () => {
	it("keys a renamed file by its head path, its base entry from the old path, and a deleted one by its base path", async () => {
		branches({ "old.ts": "a\nb\nc\nd\n", "gone.ts": "gone\n" }, {});
		gitIn(repo, "mv", "old.ts", "new.ts");
		gitIn(repo, "rm", "--quiet", "gone.ts");
		commit({}, "move");
		const changeset = await resolve();

		const pairs = await TreePairs.ofChange(changeset);

		expect([pairs.get("gone.ts"), pairs.get("new.ts"), pairs.get("old.ts")]).toEqual([
			{
				base: { path: "gone.ts", mode: "100644", oid: gitIn(repo, "rev-parse", "main:gone.ts") },
				head: null,
			},
			{
				base: { path: "old.ts", mode: "100644", oid: gitIn(repo, "rev-parse", "main:old.ts") },
				head: { path: "new.ts", mode: "100644", oid: gitIn(repo, "rev-parse", "feature:new.ts") },
			},
			undefined,
		]);
	});

	it("states a file's entries as a record does, null on the side without it, and refuses a path it never read", async () => {
		branches({ "gone.ts": "gone\n" }, { "added.ts": "new\n" });
		gitIn(repo, "rm", "--quiet", "gone.ts");
		commit({}, "remove");
		const pairs = await TreePairs.ofChange(await resolve());
		const entry = (side: string) => ({ mode: "100644", oid: gitIn(repo, "rev-parse", side) });

		expect([pairs.entries("added.ts"), pairs.entries("gone.ts")]).toEqual([
			{ path: "added.ts", base: null, head: entry("feature:added.ts") },
			{ path: "gone.ts", base: entry("main:gone.ts"), head: null },
		]);
		expect(() => pairs.entries("unread.ts")).toThrow(new RangeError("no entries were read for unread.ts"));
	});
});

describe("what a finding cites", () => {
	it("cites only its own file when it has no evidence", () => {
		const reported = Finding.create({
			rule: "type-error",
			message: "wrong",
			file: "a.ts",
			startLine: 1,
			discriminator: "TS2322",
			cause: "introduced",
			severity: "P2",
			explanation: { what: "wrong", whyHere: "here", whatToDo: "fix" },
			source: { check: "static.tsc", version: "1" },
		});

		expect(FindingCitation.from(reported)).toEqual({
			id: reported.id,
			path: "a.ts",
			cited: ["a.ts"],
			causes: ["a.ts"],
			injection: false,
		});
	});

	it("cites every merged claim's evidence, sorted", () => {
		const base = finding("z.ts", { cites: ["m.ts"] }).toJSON();
		const claimed = finding("z.ts", { cites: ["b.ts"], check: "lens.conventions" }).claimAs();
		const bare = Finding.create({
			rule: "type-error",
			message: "wrong",
			file: "z.ts",
			startLine: 1,
			discriminator: "TS2322",
			cause: "introduced",
			severity: "P2",
			explanation: { what: "wrong", whyHere: "here", whatToDo: "fix" },
			source: { check: "static.tsc", version: "1" },
		}).claimAs();
		const merged = Finding.from({
			...base,
			properties: {
				...base.properties,
				reportedBy: [
					{ check: "lens.security", version: "1" },
					{ check: "static.biome", version: "1" },
				],
				otherClaims: [claimed, bare],
			},
		});

		expect(FindingCitation.from(merged)).toEqual({
			id: merged.id,
			path: "z.ts",
			cited: ["b.ts", "m.ts", "z.ts"],
			causes: ["z.ts"],
			injection: false,
		});
	});

	// The maintainer's ruling of 2026-12-20, "847 cause paths only": a file counts as a cause unless every location naming it is context.
	it("counts a file as a cause when any location of the finding or a merged claim names it as one", () => {
		const base = finding("z.ts", { cites: ["m.ts", "b.ts"] }).toJSON();
		const claimed = finding("y.ts", { cites: ["m.ts"], causes: ["b.ts"], check: "lens.conventions" }).claimAs();
		const merged = Finding.from({
			...base,
			properties: {
				...base.properties,
				reportedBy: [{ check: "lens.security", version: "1" }],
				otherClaims: [claimed],
			},
		});

		expect(FindingCitation.from(merged)).toEqual({
			id: merged.id,
			path: "z.ts",
			cited: ["b.ts", "m.ts", "y.ts", "z.ts"],
			causes: ["b.ts", "y.ts", "z.ts"],
			injection: false,
		});
	});
});

describe("a file renamed under a nearer variant", () => {
	it("gives each variant its own digest when a rename moves a file under a nearer variant of the lens", async () => {
		branches(
			{
				"old.ts": "one\ntwo\nthree\n",
				"services/pay/.melian/lenses/correctness/LENS.md": "---\nname: correctness\nextends: correctness\n---\n",
			},
			{ "services/pay/old.ts": "one\ntwo\nthree\n" },
		);
		gitIn(repo, "rm", "--quiet", "old.ts");
		commit({}, "move");
		const changeset = await resolve();
		const policies = await policiesOf(changeset);
		const variants = policies.lenses("services/pay/old.ts").filter(({ name }) => name === "correctness");

		expect(variants.map(({ scope }) => scope).sort()).toEqual(["", "services/pay"]);
		const digests = variants.map((lens) => policies.digest("services/pay/old.ts", lens)?.value);
		expect(digests).toEqual([expect.stringMatching(/^[0-9a-f]{64}$/), expect.stringMatching(/^[0-9a-f]{64}$/)]);
		expect(new Set(digests).size).toBe(2);
		expect(policies.digest("services/pay/old.ts", { name: "correctness", version: "0".repeat(12) })).toBeUndefined();
	});
});

describe("what the digest holds", () => {
	beforeEach(() => {
		branches({ "a.ts": "a\n1\n2\n3\n" }, { "a.ts": "A\n1\n2\n3\n" });
	});

	it("stamps a file under a review whose tier names a check that ends in a lens's name, since only lenses count", async () => {
		const changeset = await resolve();
		const source = { kind: "revision", commit: changeset.revision.base } as const;
		const paths = changeset.revision.paths();
		const loaded = await Lens.load(repo, source, paths);
		const { config } = await loadConfig(repo, source, ".");
		const tiered = { ...config, tiers: { ...config.tiers, full: ["guardrails", ...config.tiers.full!] } };
		const lenses = [
			...loaded,
			Lens.from({
				...loaded.find(({ name }) => name === "correctness")!.toJSON(),
				name: "rails",
				version: "c".repeat(12),
			}),
		];
		const policies = await FilePolicies.read({
			changeset,
			policy: source,
			lenses: await ChangeLenses.read({
				changeset,
				lenses,
				config: tiered,
				tier: "full",
				policy: source,
				floor: "quick",
			}),
			standards: await Standards.load(repo, source, paths),
			floor: "quick",
			config: tiered,
		});

		const correctness = policies.lenses("a.ts").find(({ name }) => name === "correctness")!;
		expect(policies.stamp("a.ts", correctness)?.value).toBe(policies.digest("a.ts", correctness)?.value);
		expect(policies.stamp("a.ts", correctness)?.value).toMatch(/^[0-9a-f]{64}$/);
	});

	it("stamps a file only by one digest for its own policy and the review's, so a field the digest gains changes both", async () => {
		const of = PolicyDigest.of.bind(PolicyDigest);
		const plain = await policiesOf(await resolve());
		const lens = plain.lenses("a.ts")[0]!;
		const spy = vi
			.spyOn(PolicyDigest, "of")
			.mockImplementation((input) => of({ ...input, applying: [...input.applying, "gained"] }));
		try {
			const gained = await policiesOf(await resolve());

			expect(plain.stamp("a.ts", lens)?.value).toMatch(/^[0-9a-f]{64}$/);
			expect(gained.stamp("a.ts", lens)?.value).toBe(gained.digest("a.ts", lens)?.value);
			expect(gained.stamp("a.ts", lens)?.value).not.toBe(plain.stamp("a.ts", lens)?.value);
		} finally {
			spy.mockRestore();
		}
	});

	it("differs for a lens of another name or scope, and nothing else alike", async () => {
		const [lens] = await Lens.load(repo, { kind: "revision", commit: "main" }, ["a.ts"]);
		const digest = (fields: { name?: string; scope?: string }) =>
			PolicyDigest.of({
				lens: Lens.from({ ...lens!.toJSON(), ...fields }),
				band: LevelBand.of(undefined, "careful"),
				applying: ["correctness"],
				standards: StandardsReading.from([]),
				lensRoute: undefined,
				models: {},
			}).value;

		expect(new Set([digest({}), digest({ name: "other" }), digest({ scope: "pay" })]).size).toBe(3);
		expect(digest({})).toBe(digest({}));
	});
});

describe("the coverage version", () => {
	it("is pinned beside the rename settings of the diffs a pair comes from", () => {
		// A change to how git pairs a renamed file changes every pair a record holds, so it moves `coverageVersion`.
		expect({
			coverageVersion,
			renames: diffFlags.filter((flag) => /rename|copies|^-[lMC]/.test(flag)),
		}).toEqual({ coverageVersion: 1, renames: ["--find-renames", "-l1000"] });
	});
});
