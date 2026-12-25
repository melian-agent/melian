import { Adjudication, Finding, type FindingInput, Lens, loadConfig } from "@melian-agent/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configsFor } from "../src/configurations.ts";
import { commit, createRepository, lines, removeRepository, writeFiles } from "./fixtures/repo.ts";

const lensFile = (name: string, ...frontMatter: string[]) =>
	lines(
		"---",
		`name: ${name}`,
		"description: Reuse and simplification.",
		"tier: medium",
		"rules:",
		"  - id: reuse",
		"    description: Code that repeats a helper the repository already has.",
		...frontMatter,
		"---",
		"Find what repeats.",
	);

const finding = (input: Partial<FindingInput> = {}) =>
	Finding.create({
		rule: "reuse",
		message: "formatPrice repeats format().",
		file: "services/payments/src/ledger.ts",
		startLine: 3,
		snippet: "return amount.toFixed(2);",
		occurrence: 0,
		cause: "introduced",
		severity: "P2",
		explanation: { what: "It repeats format().", whyHere: "This change adds it.", whatToDo: "Call format()." },
		source: { check: "lens.cleanup", version: "1" },
		...input,
	});

let repo: string;
beforeEach(() => {
	repo = createRepository();
});
afterEach(() => {
	vi.restoreAllMocks();
	removeRepository(repo);
});

// Each test builds a repository and loads its lenses from git several times.
describe("configsFor", { timeout: 60_000 }, () => {
	it("gives each finding its path's own layers, nearest first, and the merged cap", async () => {
		const base = commit(repo, {
			"melian.yaml": lines(
				"resolution:",
				"  P2: acknowledge",
				"  preExisting: { P0: acknowledge }",
				"  checks:",
				"    lens.cleanup: { ceiling: advisory }",
			),
			"services/payments/melian.yaml": lines("resolution:", "  P1: block"),
		});
		const findings = [finding(), finding({ severity: "P1" }), finding({ file: "docs/guide.md" })];
		const configFor = await configsFor(repo, { kind: "revision", commit: base }, findings);
		const at = configFor("services/payments/src/ledger.ts", "reuse");
		expect(at.layers?.map((layer) => layer.file)).toEqual(["services/payments/melian.yaml", "melian.yaml"]);
		expect(at.resolution.preExisting?.P0).toBe("acknowledge");
		expect(configFor("docs/guide.md", "reuse").layers?.map((layer) => layer.file)).toEqual(["melian.yaml"]);
		const verdict = new Adjudication({ findings, manifest: [], checks: [], config: configFor }).adjudicate();
		expect(
			verdict.all().map(({ properties }) => [properties.path, properties.severity, properties.resolution]),
		).toEqual([
			["services/payments/src/ledger.ts", "P1", "block"],
			["docs/guide.md", "P2", "advisory"],
			["services/payments/src/ledger.ts", "P2", "advisory"],
		]);
	});

	it("reads a lens's declared default as the lens applies at the finding's path, from the policy source", async () => {
		const base = commit(repo, {
			".melian/lenses/cleanup/LENS.md": lensFile("cleanup", "resolution: { ceiling: advisory }"),
			".melian/lenses/plain/LENS.md": lensFile("plain"),
			"services/.melian/lenses/cleanup/LENS.md": lensFile("cleanup", "resolution: { ceiling: silent }"),
		});
		commit(repo, { ".melian/lenses/cleanup/LENS.md": lensFile("cleanup", "resolution: { ceiling: block }") });
		const findings = [finding(), finding({ file: "docs/guide.md" })];
		const configFor = await configsFor(repo, { kind: "revision", commit: base }, findings);
		expect(configFor("docs/guide.md", "reuse").lensDefaults).toStrictEqual(
			Object.assign(Object.create(null), { cleanup: { ceiling: "advisory" } }),
		);
		expect(configFor("services/payments/src/ledger.ts", "reuse").lensDefaults?.cleanup).toEqual({
			ceiling: "silent",
		});
		const verdict = new Adjudication({ findings, manifest: [], checks: [], config: configFor }).adjudicate();
		expect(verdict.findings.advisory.map(({ properties }) => properties.decidedBy)).toEqual([
			{
				lens: "cleanup",
				check: "lens.cleanup",
				rule: "reuse",
				requirement: { entry: "built-in" },
				ceiling: { entry: "lens-default", key: "resolution.ceiling" },
			},
		]);
		expect(verdict.findings.silent.map(({ properties }) => properties.path)).toEqual([
			"services/payments/src/ledger.ts",
		]);
	});

	it("resolves a report under the variant that made it, for a file a nearer variant also covers", async () => {
		// A moved file is reviewed by the lens of the folder it left, so the root's cleanup can report under services.
		const base = commit(repo, {
			"melian.yaml": lines("lenses:", "  tuned: { tier: heavy }"),
			".melian/lenses/cleanup/LENS.md": lensFile("cleanup", "resolution: { P1: block }"),
			".melian/lenses/tuned/LENS.md": lensFile("tuned", "resolution: { P1: block }"),
			".melian/lenses/bare/LENS.md": lensFile("bare"),
			"services/.melian/lenses/cleanup/LENS.md": lensFile("cleanup", "resolution: { P1: silent }"),
			"services/.melian/lenses/tuned/LENS.md": lensFile("tuned", "resolution: { P1: silent }"),
			"services/.melian/lenses/bare/LENS.md": lensFile("bare", "resolution: { P1: silent }"),
			".melian/lenses/plain/LENS.md": lensFile("plain", "resolution: { P1: silent }"),
			// A sibling folder's variant, which reviews a file moved out of that folder into services.
			"docs/.melian/lenses/cleanup/LENS.md": lensFile("cleanup", "resolution: { P1: acknowledge }"),
			"services/.melian/lenses/plain/LENS.md": lensFile("plain"),
		});
		const policy = { kind: "revision", commit: base } as const;
		const { config } = await loadConfig(repo, policy, ".");
		const versionOf = async (name: string, at: string, tuned = false) => {
			const lens = (await Lens.load(repo, policy, [at])).find((each) => each.name === name)!;
			return (tuned ? lens.configured(config.lenses[name]) : lens).version;
		};
		const path = "services/payments/src/ledger.ts";
		const reported = (name: string, version?: string) =>
			finding({
				severity: "P1",
				rule: `${name}-rule`,
				source: { check: `lens.${name}`, ...(version ? { version } : {}) },
			});
		const findings = [
			reported("cleanup", `${await versionOf("cleanup", ".")}@careful`),
			reported("cleanup", `${await versionOf("cleanup", "services")}@deep`),
			reported("tuned", `${await versionOf("tuned", ".", true)}@quick`),
			reported("tuned", await versionOf("tuned", "services", true)),
			reported("bare", `${await versionOf("bare", ".")}@careful`),
			reported("cleanup", "0123456789ab@careful"),
			reported("cleanup"),
			reported("plain"),
			reported("tuned", await versionOf("tuned", ".")),
			reported("cleanup", `${await versionOf("cleanup", "docs")}@careful`),
		];
		expect(await versionOf("tuned", ".", true)).not.toBe(await versionOf("tuned", "."));
		const configFor = await configsFor(repo, policy, findings);
		const at = configFor(path, "cleanup-rule");
		expect(findings.map((each) => each.resolve(at))).toEqual([
			"block",
			"silent",
			"block",
			"silent",
			// The root's bare lens declares nothing, so the built-in table decides, not the nearer variant's default.
			"block",
			// A version no variant along the path has, or none at all, takes the nearest lens's default.
			"silent",
			"silent",
			// The nearest plain lens declares nothing, so the root's default does not reach an unknown variant.
			"block",
			// The root's version as it loaded, with no level.
			"block",
			"acknowledge",
		]);
		const listed = Object.keys(at.lensVariants ?? {}).filter((key) => /^(cleanup|tuned|bare)@/.test(key));
		expect(listed.every((key) => /@[0-9a-f]{12}(@(quick|careful|deep)(@planner)?)?$/.test(key))).toBe(true);
	});

	describe("the fingerprint's lens entries", () => {
		// A cleanup lens defined under docs/ only: findings elsewhere resolve through its variant, never a path default.
		const docsLens = (resolution: string) => ({
			".melian/lenses/cleanup/LENS.md": lensFile("cleanup", resolution),
		});
		const variantVersion = async (commitSha: string) =>
			(await Lens.everywhere(repo, { kind: "revision", commit: commitSha })).find((lens) => lens.name === "cleanup")!
				.version;
		const fingerprintOf = async (sha: string, findings: Finding[]) =>
			(await configsFor(repo, { kind: "revision", commit: sha }, findings)).fingerprint;

		it("changes with the declared resolution of the variant a report carries, whatever the path defaults say", async () => {
			const silent = commit(repo, {
				"docs/.melian/lenses/cleanup/LENS.md":
					docsLens("resolution: { P3: silent }")[".melian/lenses/cleanup/LENS.md"],
			});
			const version = await variantVersion(silent);
			const carried = finding({ source: { check: "lens.cleanup", version } });
			const before = await fingerprintOf(silent, [carried]);
			const blocking = commit(repo, {
				"docs/.melian/lenses/cleanup/LENS.md":
					docsLens("resolution: { P3: block }")[".melian/lenses/cleanup/LENS.md"],
			});
			expect(await variantVersion(blocking)).toBe(version);
			expect(await fingerprintOf(blocking, [carried])).not.toBe(before);
		});

		it("falls back to the path's nearest lens default when the report's variant is no longer defined", async () => {
			const withVariant = commit(repo, {
				"melian.yaml": lines("resolution:", "  P2: acknowledge"),
				".melian/lenses/cleanup/LENS.md": lensFile("cleanup", "resolution: { P3: silent }"),
			});
			const carried = finding({ source: { check: "lens.cleanup", version: await variantVersion(withVariant) } });
			const unknown = finding({ source: { check: "lens.cleanup", version: "no-such-version" } });
			const known = await fingerprintOf(withVariant, [carried]);
			const fallback = await fingerprintOf(withVariant, [unknown]);
			// Both resolve through the same root lens, so only the version a report names differs, which the entry hides.
			expect(fallback).toBe(known);
			commit(repo, { ".melian/lenses/cleanup/LENS.md": lensFile("cleanup", "resolution: { P3: block }") });
			const edited = (await configsFor(repo, { kind: "worktree" }, [unknown])).fingerprint;
			expect(edited).not.toBe(fallback);
		});

		it("ignores a report by a check that is no lens, and reads a finding with no reportedBy from its source", async () => {
			const sha = commit(repo, {
				"docs/.melian/lenses/cleanup/LENS.md":
					docsLens("resolution: { P3: silent }")[".melian/lenses/cleanup/LENS.md"],
			});
			const version = await variantVersion(sha);
			const lens = finding({ source: { check: "lens.cleanup", version } });
			const alone = await fingerprintOf(sha, [lens]);
			const withTool = Finding.from({
				...lens.toJSON(),
				properties: { ...lens.properties, reportedBy: [{ check: "static.biome" }, lens.properties.source] },
			});
			expect(await fingerprintOf(sha, [withTool])).toBe(alone);
			const noLens = finding({ rule: "biome/x", source: { check: "static.biome" } });
			expect(await fingerprintOf(sha, [noLens])).not.toBe(alone);
		});

		it("changes when two lenses of the folder a file left swap their declared resolutions", async () => {
			// A file moved out of services/payments/ keeps that folder's lenses, which no path default above it names.
			const lenses = (cleanup: string, tidy: string) => ({
				"services/payments/.melian/lenses/cleanup/LENS.md": lensFile("cleanup", `resolution: { P2: ${cleanup} }`),
				"services/payments/.melian/lenses/tidy/LENS.md": lensFile("tidy", `resolution: { P2: ${tidy} }`),
			});
			const reports = async (sha: string) => {
				const loaded = await Lens.everywhere(repo, { kind: "revision", commit: sha });
				const version = (name: string) => loaded.find((lens) => lens.name === name)!.version;
				return [
					finding({ file: "src/ledger.ts", source: { check: "lens.cleanup", version: version("cleanup") } }),
					finding({
						file: "src/ledger.ts",
						snippet: "return 1;",
						source: { check: "lens.tidy", version: version("tidy") },
					}),
				];
			};
			const before = commit(repo, lenses("block", "advisory"));
			const swapped = commit(repo, lenses("advisory", "block"));
			expect(await fingerprintOf(swapped, await reports(swapped))).not.toBe(
				await fingerprintOf(before, await reports(before)),
			);
		});

		it("is the same for a probing planner's report of a moved file as for its run's, and resolves alike", async () => {
			// A file moved out of services/payments/ keeps that folder's lens, which no path default above it names.
			const sha = commit(repo, {
				"services/payments/.melian/lenses/cleanup/LENS.md": lensFile("cleanup", "resolution: { P2: block }"),
			});
			const policy = { kind: "revision", commit: sha } as const;
			const loaded = (await Lens.everywhere(repo, policy)).find((lens) => lens.name === "cleanup")!;
			const at = (version: string) => finding({ file: "src/ledger.ts", source: { check: "lens.cleanup", version } });
			const run = at(`${loaded.version}@careful`);
			const planner = at(`${loaded.version}@careful@planner`);
			const forRun = await configsFor(repo, policy, [run]);
			const forPlanner = await configsFor(repo, policy, [planner]);
			expect(forPlanner.fingerprint).toBe(forRun.fingerprint);
			expect(planner.resolve(forPlanner("src/ledger.ts", "reuse"))).toBe("block");
			expect(run.resolve(forRun("src/ledger.ts", "reuse"))).toBe("block");
		});

		it("changes when two folder variants of one lens swap their declared resolutions, neither above the path", async () => {
			const variants = (payments: string, billing: string) => ({
				"services/payments/.melian/lenses/cleanup/LENS.md": lensFile("cleanup", `resolution: { P2: ${payments} }`),
				"services/billing/.melian/lenses/cleanup/LENS.md": lensFile("cleanup", `resolution: { P2: ${billing} }`),
			});
			const reports = async (sha: string) =>
				(await Lens.everywhere(repo, { kind: "revision", commit: sha }))
					.filter((lens) => lens.name === "cleanup")
					.map(({ version }, index) =>
						finding({
							file: "src/ledger.ts",
							snippet: `return ${index};`,
							source: { check: "lens.cleanup", version },
						}),
					);
			const before = commit(repo, variants("block", "advisory"));
			const swapped = commit(repo, variants("advisory", "block"));
			expect(await reports(swapped)).toHaveLength(2);
			expect(await fingerprintOf(swapped, await reports(swapped))).not.toBe(
				await fingerprintOf(before, await reports(before)),
			);
		});

		it("does not depend on the order of the keys a policy file writes", async () => {
			const policy = (resolution: string, aliases: string, lens: string) => ({
				"melian.yaml": lines("resolution:", resolution, "ruleAliases:", aliases),
				".melian/lenses/cleanup/LENS.md": lensFile("cleanup", lens),
			});
			const reports = async (sha: string) => {
				const loaded = await Lens.everywhere(repo, { kind: "revision", commit: sha });
				const version = loaded.find((lens) => lens.name === "cleanup")!.version;
				return [finding({ source: { check: "lens.cleanup", version } })];
			};
			const written = commit(
				repo,
				policy(
					"  { P2: acknowledge, P3: advisory }",
					"  { reuse: [repeat], other: [again] }",
					"resolution: { P2: block, ceiling: acknowledge }",
				),
			);
			const reordered = commit(
				repo,
				policy(
					"  { P3: advisory, P2: acknowledge }",
					"  { other: [again], reuse: [repeat] }",
					"resolution: { ceiling: acknowledge, P2: block }",
				),
			);
			expect(await fingerprintOf(reordered, await reports(reordered))).toBe(
				await fingerprintOf(written, await reports(written)),
			);
		});

		it("does not depend on how a rule alias lists its rules, which adjudication reads as a set", async () => {
			const aliased = (aliases: string) => commit(repo, { "melian.yaml": lines("ruleAliases:", aliases) });
			const written = await fingerprintOf(aliased("  { reuse: [repeat, again] }"), [finding()]);

			for (const same of [
				"  { reuse: [again, repeat] }",
				"  { reuse: [repeat, again, repeat] }",
				"  { reuse: { rules: [repeat, again] } }",
				"  { reuse: { rules: [again, repeat], distinct: false } }",
			]) {
				expect(await fingerprintOf(aliased(same), [finding()]), same).toBe(written);
			}
			for (const other of [
				"  { reuse: { rules: [repeat, again], distinct: true } }",
				"  { reuse: [repeat] }",
				"  { reuse: [repeat, again, other] }",
				"  { repeat: [reuse, again] }",
			]) {
				expect(await fingerprintOf(aliased(other), [finding()]), other).not.toBe(written);
			}
		});

		it("does not depend on the order of the findings, though their entries differ by path", async () => {
			const sha = commit(repo, {
				"docs/.melian/lenses/cleanup/LENS.md":
					docsLens("resolution: { P3: silent }")[".melian/lenses/cleanup/LENS.md"],
			});
			const version = await variantVersion(sha);
			const source = { check: "lens.cleanup", version };
			const first = finding({ source });
			const second = finding({ source, file: "services/payments/src/other.ts" });
			const third = finding({ source: { check: "lens.cleanup", version: "other" }, file: "docs/guide.md" });
			const forward = await fingerprintOf(sha, [first, second, third]);
			expect(await fingerprintOf(sha, [third, second, first])).toBe(forward);
			expect(await fingerprintOf(sha, [second, first, third])).toBe(forward);
		});

		it("keeps version 2's recipe independent of the order of the findings, as main's build wrote it", async () => {
			const sha = commit(repo, {
				"docs/.melian/lenses/cleanup/LENS.md":
					docsLens("resolution: { P3: silent }")[".melian/lenses/cleanup/LENS.md"],
			});
			const source = { check: "lens.cleanup", version: await variantVersion(sha) };
			const first = finding({ source });
			const second = finding({ source, file: "services/payments/src/other.ts" });
			const third = finding({ source: { check: "lens.cleanup", version: "other" }, file: "docs/guide.md" });
			const versionTwo = async (findings: Finding[]) =>
				(await configsFor(repo, { kind: "revision", commit: sha }, findings)).versionTwo;
			const forward = await versionTwo([first, second, third]);
			expect(forward).toMatch(/^2:[0-9a-f]{16}$/);
			expect(await versionTwo([third, second, first])).toBe(forward);
			expect(await versionTwo([second, first, third])).toBe(forward);
		});

		it("changes when two reports swap the variants they carry between paths", async () => {
			const sha = commit(repo, {
				"docs/.melian/lenses/cleanup/LENS.md": lensFile(
					"cleanup",
					"resolution: { P3: silent }",
					'paths: ["docs/**"]',
				),
				"other/.melian/lenses/cleanup/LENS.md": lensFile(
					"cleanup",
					"resolution: { P3: block }",
					'paths: ["other/**"]',
				),
			});
			const versions = (await Lens.everywhere(repo, { kind: "revision", commit: sha }))
				.filter((lens) => lens.name === "cleanup")
				.map((lens) => lens.version);
			expect(new Set(versions).size).toBe(2);
			const at = (file: string, version: string) => finding({ file, source: { check: "lens.cleanup", version } });
			const straight = await fingerprintOf(sha, [at("a/one.ts", versions[0]!), at("b/two.ts", versions[1]!)]);
			const swapped = await fingerprintOf(sha, [at("a/one.ts", versions[1]!), at("b/two.ts", versions[0]!)]);
			expect(swapped).not.toBe(straight);
		});

		it("is a fixed value for a repository with no findings", async () => {
			const sha = commit(repo, { "melian.yaml": lines("resolution:", "  P2: acknowledge") });
			const none = await fingerprintOf(sha, []);
			expect(none).toMatch(/^3:[0-9a-f]{16}$/);
			expect(await fingerprintOf(sha, [])).toBe(none);
		});
	});

	it("loads no lens for findings no lens reported", async () => {
		const base = commit(repo, {
			".melian/lenses/cleanup/LENS.md": lensFile("cleanup", "resolution: { ceiling: silent }"),
		});
		const load = vi.spyOn(Lens, "load");
		const tool = finding({ rule: "biome/x", source: { check: "static.biome" } });
		const configFor = await configsFor(repo, { kind: "revision", commit: base }, [tool]);
		expect(load).not.toHaveBeenCalled();
		expect(configFor(tool.properties.path, tool.ruleId).lensDefaults).toEqual({});
		const twice = Finding.from({
			...tool.toJSON(),
			properties: { ...tool.properties, reportedBy: [{ check: "static.biome" }, { check: "lens.cleanup" }] },
		});
		await configsFor(repo, { kind: "revision", commit: base }, [twice]);
		expect(load).toHaveBeenCalledTimes(1);
	});

	it("fingerprints the layers and lens defaults the findings resolve under, whatever their order", async () => {
		const policy = { kind: "worktree" } as const;
		const root = (ceiling: string) =>
			lines("resolution:", "  P2: acknowledge", "  checks:", `    lens.cleanup: { ceiling: ${ceiling} }`);
		commit(repo, {
			"melian.yaml": root("advisory"),
			".melian/lenses/cleanup/LENS.md": lensFile("cleanup", "resolution: { P3: silent }"),
		});
		const findings = [finding(), finding({ file: "docs/guide.md" })];
		const read = async (order = findings) => (await configsFor(repo, policy, order)).fingerprint;
		const first = await read();
		expect(first).toMatch(/^3:[0-9a-f]{16}$/);
		expect(await read()).toBe(first);
		expect(await read([...findings].reverse())).toBe(first);
		// Only a check entry changes: the merged table, which holds no checks, reads the same.
		writeFiles(repo, { "melian.yaml": root("block") });
		const edited = await read();
		expect(edited).not.toBe(first);
		// Only a lens's declared default changes.
		writeFiles(repo, { ".melian/lenses/cleanup/LENS.md": lensFile("cleanup", "resolution: { P3: block }") });
		const declared = await read();
		expect(declared).not.toBe(edited);
		// Only a nested folder's ruleAliases change, which decide what merges as one defect.
		writeFiles(repo, { "docs/melian.yaml": lines("ruleAliases:", "  reuse: { rules: [altitude], distinct: true }") });
		expect(await read()).not.toBe(declared);
	});

	it("judges a policy-change notice on a nested melian.yaml under the layers of the directory above", async () => {
		const base = commit(repo, {
			"melian.yaml": lines("resolution:", "  P2: block"),
			"services/melian.yaml": lines("resolution:", "  P2: silent"),
		});
		const notice = finding({
			rule: "guardrail/policy-change-review",
			file: "services/melian.yaml",
			snippet: undefined,
			occurrence: undefined,
			discriminator: "policy",
			source: { check: "guardrails" },
		});
		const configFor = await configsFor(repo, { kind: "revision", commit: base }, [notice]);
		expect(configFor("services/melian.yaml", notice.ruleId).layers?.map((layer) => layer.file)).toEqual([
			"melian.yaml",
		]);
		expect(configFor("services/melian.yaml").layers?.map((layer) => layer.file)).toEqual([
			"services/melian.yaml",
			"melian.yaml",
		]);
		expect(notice.resolve(configFor("services/melian.yaml", notice.ruleId))).toBe("block");
	});
});
