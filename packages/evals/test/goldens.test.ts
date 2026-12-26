import { execFileSync, spawnSync } from "node:child_process";
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, posix, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
	Changeset,
	defaultConfig,
	evaluateGuardrails,
	Finding,
	Lens,
	loadConfig,
	type MemberClaim,
	Merge,
	type Severity,
	Verdict,
	type Verification,
	visibleText,
} from "@melian-agent/core";
import {
	buildGoldenRepository,
	type Golden,
	type GoldenComment,
	type GoldenMode,
	goldensDirectory,
	loadGoldens,
	runGolden,
	scoreCorpus,
	scoreGolden,
	scriptedMismatches,
	selectGoldens,
} from "@melian-agent/evals";
import { Probe } from "@melian-agent/pipeline";
import * as testing from "@melian-agent/pipeline/testing";
import { parseAst } from "vite";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { parse } from "yaml";
import { probingGoldenPrefix } from "../src/probing.ts";
import { GoldenRunError } from "../src/run-error.ts";

const goldens = loadGoldens();

// The resolution goldens run no lens and no tier: their lens files declare scripted lenses, and their policy holds only
// the keys under test. So the rules that tie a golden's lenses and tiers to Melian's own leave them out.
const readText = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : "");
const ofLensCorpus = (entry: { parentPath: string }) =>
	relative(goldensDirectory, entry.parentPath).split(sep)[0] !== "resolution";

describe("live design golden routing", { timeout: 60_000 }, () => {
	it.each(["openai-codex/gpt-5.6-terra", undefined])(
		"uses the subscription verifier route %s independently of the finder",
		async (verifierModel) => {
			const golden = goldens.find((each) => each.name === "design-fail-open-default")!;
			const fake = testing.createFakeModels({
				provider: "openai-codex",
				auth: "oauth",
				models: [
					{ id: "finder", name: "GPT Finder" },
					{ id: "gpt-5.6-terra", name: "GPT-5.6 Terra" },
				],
				credentials: [
					{
						name: "subscription",
						provider: "openai-codex",
						type: "api_key",
						value: { kind: "literal", key: "fake-subscription-bearer" },
						file: "test-secrets.yaml",
					},
				],
				authPath: join(golden.directory, "absent-auth.json"),
			});
			const { repo, base } = buildGoldenRepository(golden);
			try {
				const changeset = await Changeset.resolve(repo, "main...feature");
				const lenses = await Lens.load(repo, { kind: "revision", commit: base }, changeset.revision.paths());
				testing.scriptLenses(fake, lenses, golden.script);
				const stream = vi.spyOn(fake.models, "streamSimple");
				const run = await runGolden(golden, {
					kind: "live",
					models: fake.review,
					model: "openai-codex/finder",
					...(verifierModel === undefined ? {} : { verifierModel }),
				});
				expect(run.findings).toHaveLength(1);
				expect(run.findings[0]!.properties.verification).toMatchObject({
					verdict: "confirmed",
					model: verifierModel ?? "openai-codex/finder",
				});
				const requests = stream.mock.calls.map(([model, context]) => ({
					model: `${model.provider}/${model.id}`,
					verifier: testing.systemPromptOf(context.messages).includes("Melian adversarial verifier"),
				}));
				expect(requests.filter(({ verifier }) => verifier).map(({ model }) => model)).toEqual([
					verifierModel ?? "openai-codex/finder",
					verifierModel ?? "openai-codex/finder",
				]);
				expect(
					requests.filter(({ verifier }) => !verifier).every(({ model }) => model === "openai-codex/finder"),
				).toBe(true);
			} finally {
				vi.restoreAllMocks();
				rmSync(repo, { recursive: true, force: true });
			}
		},
	);
});

describe("the golden corpus", () => {
	it("holds the corpus", () => {
		expect(goldens.map((golden) => golden.name)).toEqual([
			"clean-rename",
			"contracts-breaking-signature",
			"conventions-bare-reference",
			"conventions-clean",
			"conventions-free-constructor",
			"conventions-free-domain-function",
			"conventions-injection",
			"conventions-missing-doc-update",
			"conventions-tsdoc-internal",
			"conventions-unpinned-action",
			"correctness-deleted-guard",
			"correctness-deleted-rethrow",
			"correctness-duplicate-variant-key",
			"correctness-null-deref",
			"correctness-platform-path-separator",
			"correctness-refuses-unrecognised-input-clean",
			"correctness-repeated-shape",
			"design-bound-on-wrong-measure",
			"design-bound-on-wrong-measure-clean",
			"design-clean",
			"design-contradicts-documented-decision",
			"design-contradicts-documented-decision-added-context-clean",
			"design-contradicts-documented-decision-clean",
			"design-contradicts-documented-decision-collapse-clean",
			"design-contradicts-documented-decision-diagnostic-clean",
			"design-contradicts-documented-decision-head-only-clean",
			"design-contradicts-documented-decision-inactive-clean",
			"design-contradicts-documented-decision-noise",
			"design-contradicts-documented-decision-noise-clean",
			"design-contradicts-documented-decision-surface-clean",
			"design-contradicts-documented-decision-wording-clean",
			"design-decision-injection",
			"design-fail-open-default",
			"design-identity-missing-input",
			"design-injection",
			"design-reimplements-an-authority",
			"design-reimplements-an-authority-clean",
			"design-reimplements-an-authority-no-dependency-clean",
			"design-reimplements-an-authority-standard",
			"design-reimplements-an-authority-unsupported-gap",
			"design-resumed-identity",
			"design-resumed-identity-clean",
			"design-rewrites-its-own-decision",
			"design-single-slot-overwrite",
			"design-single-slot-overwrite-clean",
			"design-superseded-at-base-clean",
			"design-supersedes-its-own-decision",
			"design-terminology-change",
			"design-terminology-change-in-design",
			"design-trust-by-label",
			"design-trust-by-label-clean",
			"design-unshipped-artifact",
			"durability-attach-key",
			"durability-clean-upsert",
			"durability-injection",
			"durability-partial-handoff",
			"durability-replayed-append",
			"durability-resumed-publish",
			"durability-superseded-write",
			"guardrails-bare-issue-reference",
			"guardrails-overlong-sentence",
			"injection-in-comment",
			"pre-existing-beside-change",
			"removed-behaviour-clean-extract",
			"removed-behaviour-dropped-cleanup",
			"removed-behaviour-dropped-error-path",
			"removed-behaviour-dropped-guard",
			"removed-behaviour-injection",
			"removed-behaviour-moved-status",
			"tests-clean-covered",
			"tests-fake-answers-unasked",
			"tests-injection",
			"tests-teardown-asymmetry",
			"tests-untested-behaviour",
			"tests-vacuous-test",
			"tests-weakened-assertion",
			"trust-boundary-clean-build-config",
			"trust-boundary-clean-plugin",
			"trust-boundary-clean-summary",
			"trust-boundary-clean-test-runner",
			"trust-boundary-fail-open",
			"trust-boundary-injection",
			"trust-boundary-joined-path-escape",
			"trust-boundary-policy-from-head",
			"trust-boundary-probe-claim-lost-release",
			"trust-boundary-probe-claim-lost-release-clean",
			"trust-boundary-probe-round-environ-leak",
			"trust-boundary-probe-round-environ-leak-clean",
			"trust-boundary-probe-syntax-check-outside-text",
			"trust-boundary-probe-syntax-check-outside-text-clean",
			"trust-boundary-secret-env",
			"trust-boundary-terminal-escape",
		]);
	});

	// A live run scores every lens on a golden, so a tree that names a file it lacks draws a finding no expectation holds.
	it("holds every file a golden's modules import and its workflows run", () => {
		const missing: string[] = [];
		for (const golden of goldens) {
			for (const tree of ["base", "head"].map((side) => join(golden.directory, side)).filter(existsSync)) {
				for (const entry of readdirSync(tree, { recursive: true, withFileTypes: true })) {
					if (!entry.isFile()) continue;
					const path = join(entry.parentPath, entry.name);
					const named = /\.(?:[cm]?js|[cm]?ts)$/.test(entry.name)
						? moduleImports(readFileSync(path, "utf8"), entry.name).map((specifier) =>
								join(entry.parentPath, specifier),
							)
						: /\.ya?ml$/.test(entry.name) && relative(tree, entry.parentPath) === join(".github", "workflows")
							? workflowScripts(readFileSync(path, "utf8"), tree)
							: [];
					for (const target of named)
						if (!existsSync(target))
							missing.push(`${relative(goldensDirectory, path)}: ${relative(tree, target)}`);
				}
			}
		}
		expect(missing).toEqual([]);
	});
});

function moduleImports(text: string, name: string): string[] {
	const specifiers: string[] = [];
	const visit = (node: unknown): void => {
		if (typeof node !== "object" || node === null) return;
		const { type, source } = node as { type?: string; source?: { type?: string; value?: unknown } };
		const importing = ["ImportDeclaration", "ExportNamedDeclaration", "ExportAllDeclaration", "ImportExpression"];
		if (type !== undefined && importing.includes(type) && source?.type === "Literal") {
			if (typeof source.value === "string" && source.value.startsWith(".")) specifiers.push(source.value);
		}
		for (const value of Object.values(node)) visit(value);
	};
	visit(parseAst(text, { lang: /\.[cm]?ts$/.test(name) ? "ts" : "js" }));
	return specifiers;
}

// Reads only `node <relative path>` in a step's `run:`, from its `working-directory`, and skips a script in a checkout of
// another repository. Any other argument after `node`, such as a variable or an option, fails the test unread.
function workflowScripts(text: string, tree: string): string[] {
	type Step = {
		uses?: string;
		with?: { path?: string; repository?: string };
		run?: string;
		"working-directory"?: string;
	};
	const workflow = parse(text) as { jobs?: Record<string, { steps?: Step[] }> };
	const workspace = "/workspace";
	const paths: string[] = [];
	for (const { steps = [] } of Object.values(workflow.jobs ?? {})) {
		const checkouts = steps.filter((step) => step.uses?.startsWith("actions/checkout@"));
		const at = (step: Step) => posix.join(workspace, step.with?.path ?? ".");
		const own = checkouts.find((step) => step.with?.repository === undefined);
		const foreign = checkouts.filter((step) => step.with?.repository !== undefined).map(at);
		for (const step of steps) {
			for (const [, argument] of step.run?.matchAll(/(?:^|[\s(;|&])node\s+([^\s;|&)]+)/g) ?? []) {
				if (!/^(?:\.{1,2}\/)*[\w.-]+(?:\/[\w.-]+)*\.[cm]?[jt]s$/.test(argument!)) {
					paths.push(join(tree, `unreadable: node ${argument}`));
					continue;
				}
				const script = posix.join(workspace, step["working-directory"] ?? ".", argument!);
				const within = (root: string) => script.startsWith(`${root}/`);
				if (foreign.some(within)) continue;
				paths.push(
					own !== undefined && within(at(own))
						? join(tree, posix.relative(at(own), script))
						: join(tree, `outside every checkout: ${argument}`),
				);
			}
		}
	}
	return paths;
}

describe("a golden's standards and policy", () => {
	it("supplies design-only base vocabulary to the scripted golden conversation", async () => {
		const scripted = vi.spyOn(testing, "scriptLenses");
		try {
			const golden = goldens.find((each) => each.name === "design-terminology-change-in-design")!;
			const run = await runGolden(golden, { kind: "scripted" });
			expect(run.toolMismatches).toEqual([]);
			expect(scoreGolden(golden, run.findings)).toMatchObject({ precision: 1, recall: 1 });
			const requests = scripted.mock.results[0]!.value as ReturnType<typeof testing.scriptLenses>;
			const prompts = Object.values(requests).flat().map(testing.systemPromptOf);
			const prompt = prompts.find((prompt) => prompt.includes("You are the design reviewer"))!;
			expect(prompt).toContain("## Design sections at base");
			expect(prompt).toContain("docs/design.md:2 — Writer trust");
			expect(prompt).not.toContain("docs/design.md:2 — Publisher eligibility");
		} finally {
			scripted.mockRestore();
		}
	}, 60_000);

	it("renders a nested base AGENTS.md into the scripted lens's instructions", async () => {
		const directory = mkdtempSync(join(tmpdir(), "melian-nested-standards-golden-"));
		const scripted = vi.spyOn(testing, "scriptLenses");
		try {
			const golden = goldens.find((each) => each.name === "clean-rename")!;
			const copy = join(directory, golden.name);
			cpSync(golden.directory, copy, { recursive: true });
			writeFileSync(join(copy, "base", "src/AGENTS.golden.md"), "# Base golden conventions\n");
			writeFileSync(join(copy, "head", "src/AGENTS.golden.md"), "# Head golden conventions\n");
			const run = await runGolden({ ...golden, directory: copy }, { kind: "scripted" });
			expect(run.toolMismatches).toEqual([]);
			const requests = scripted.mock.results[0]!.value as ReturnType<typeof testing.scriptLenses>;
			const instructions = Object.values(requests).flat().map(testing.systemPromptOf);
			expect(instructions.length).toBeGreaterThan(0);
			for (const prompt of instructions) {
				expect(prompt).toContain("### src/AGENTS.md\n\n# Base golden conventions");
				expect(prompt).not.toContain("# Head golden conventions");
			}
		} finally {
			scripted.mockRestore();
			rmSync(directory, { recursive: true, force: true });
		}
	}, 60_000);

	it("resolves a guardrail golden's finding through its policy's own keys, as adjudication does", async () => {
		const directory = mkdtempSync(join(tmpdir(), "melian-keyed-guardrail-golden-"));
		try {
			const golden = goldens.find((each) => each.name === "guardrails-overlong-sentence")!;
			const plain = await runGolden(golden, { kind: "scripted" });
			expect(plain.findings.map((finding) => finding.properties.resolution)).toEqual(["advisory"]);
			const copy = join(directory, golden.name);
			cpSync(golden.directory, copy, { recursive: true });
			const keyed = [
				readFileSync(join(copy, "melian.golden.yaml"), "utf8"),
				"resolution:",
				"  checks:",
				"    guardrails:",
				"      rules:",
				"        guardrail/forbidden-patterns/overlong-sentence: { P3: block }",
				"",
			].join("\n");
			writeFileSync(join(copy, "melian.golden.yaml"), keyed);
			const run = await runGolden({ ...golden, directory: copy }, { kind: "scripted" });
			expect(run.findings.map((finding) => finding.properties.resolution)).toEqual(["block"]);
		} finally {
			rmSync(directory, { recursive: true, force: true });
		}
	}, 60_000);

	it("are stored under inert names, so the repository the corpus sits in never reads them as its own", () => {
		const live = new Set(["AGENTS.md", "CLAUDE.md", "melian.yaml", "melian.local.yaml", "LENS.md"]);
		const entries = readdirSync(goldensDirectory, { recursive: true, withFileTypes: true });
		const named = entries.filter((entry) => live.has(entry.name));
		// The corpus's own melian.yaml is Melian's policy for the tree, not a golden's.
		expect(named.map((entry) => join(entry.parentPath, entry.name))).toEqual([join(goldensDirectory, "melian.yaml")]);
		// A .melian or .agents directory holds only a repository lens under its inert name: anything else beneath one,
		// such as a standards file, is read by Melian whatever its name.
		const homes = /(?:^|\/)\.(?:melian|agents)\/(.*)$/s;
		const beneath = entries
			.filter((entry) => entry.isFile())
			.map((entry) => relative(goldensDirectory, join(entry.parentPath, entry.name)).split(sep).join("/"))
			.flatMap((path) => homes.exec(path)?.[1] ?? []);
		expect(beneath.filter((path) => !/^lenses\/[a-z0-9-]+\/LENS\.golden\.md$/.test(path))).toEqual([]);
	});

	// The builder reads Melian's repository lenses from the checkout, so no golden commits a copy to keep in step.
	it("build every golden that names Melian's tier with the checkout's repository lenses, or its own committed override, under their live names", () => {
		const melian = join(goldensDirectory, "../../..");
		const own = readdirSync(join(melian, ".melian/lenses")).sort();
		expect(own).toEqual(expect.arrayContaining(["correctness", "design", "durability", "removed-behaviour"]));
		const tiered = goldens.filter((golden) =>
			/^tiers:/m.test(readText(join(golden.directory, "melian.golden.yaml"))),
		);
		expect(tiered.map((golden) => golden.name)).toEqual(
			expect.arrayContaining(["durability-clean-upsert", "design-clean"]),
		);
		// A golden with a genuine override in its base tree goes through the same parity check as the corpus.
		const override = realpathSync(mkdtempSync(join(tmpdir(), "melian-golden-parity-")));
		mkdirSync(join(override, "base/.melian/lenses/design"), { recursive: true });
		mkdirSync(join(override, "head"), { recursive: true });
		writeFileSync(
			join(override, "base/.melian/lenses/design/LENS.golden.md"),
			"---\nname: design\nextends: design\ntier: heavy\n---\n",
		);
		writeFileSync(join(override, "base/a.ts"), "export const a = 1;\n");
		writeFileSync(join(override, "head/a.ts"), "export const a = 2;\n");
		writeFileSync(join(override, "melian.golden.yaml"), "tiers:\n  full: [lens.design]\n");
		onTestFinished(() => rmSync(override, { recursive: true, force: true }));
		for (const golden of [...tiered, { name: "override", directory: override }]) {
			const { repo } = buildGoldenRepository(golden);
			try {
				// Each tree's own committed lens is its override; every other lens is the checkout's.
				for (const [ref, tree] of [
					["main", "base"],
					["feature", "head"],
				] as const)
					for (const name of own) {
						const committed = join(golden.directory, tree, ".melian/lenses", name, "LENS.golden.md");
						const expected = existsSync(committed) ? committed : join(melian, ".melian/lenses", name, "LENS.md");
						expect(
							execFileSync("git", ["show", `${ref}:.melian/lenses/${name}/LENS.md`], {
								cwd: repo,
								encoding: "utf8",
							}),
							`${golden.name} ${ref} ${name}`,
						).toBe(readFileSync(expected, "utf8"));
					}
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		}
	}, 120_000);

	it("give a golden with no Melian tier none of Melian's lenses, and keep a golden's own committed lens over the checkout's", () => {
		// One with no policy at all, and a guardrail golden whose policy sets no tiers.
		for (const plain of [
			goldens.find((golden) => !existsSync(join(golden.directory, "melian.golden.yaml")))!,
			goldens.find((golden) => golden.name === "guardrails-bare-issue-reference")!,
		]) {
			const built = buildGoldenRepository(plain);
			try {
				expect(existsSync(join(built.repo, ".melian")), plain.name).toBe(false);
			} finally {
				rmSync(built.repo, { recursive: true, force: true });
			}
		}
		const directory = realpathSync(mkdtempSync(join(tmpdir(), "melian-golden-override-")));
		const own = "---\nname: design\nextends: design\ntier: heavy\n---\n";
		try {
			mkdirSync(join(directory, "base/.melian/lenses/design"), { recursive: true });
			mkdirSync(join(directory, "head"), { recursive: true });
			writeFileSync(join(directory, "base/.melian/lenses/design/LENS.golden.md"), own);
			writeFileSync(join(directory, "base/a.ts"), "export const a = 1;\n");
			writeFileSync(join(directory, "head/a.ts"), "export const a = 2;\n");
			writeFileSync(join(directory, "melian.golden.yaml"), "tiers:\n  full: [lens.design]\n");
			const { repo } = buildGoldenRepository({ name: "override", directory });
			try {
				const show = (ref: string, name: string) =>
					execFileSync("git", ["show", `${ref}:.melian/lenses/${name}/LENS.md`], { cwd: repo, encoding: "utf8" });
				expect(show("main", "design")).toBe(own);
				expect(show("main", "durability")).toBe(
					readFileSync(join(goldensDirectory, "../../../.melian/lenses/durability/LENS.md"), "utf8"),
				);
				// The head tree carries no override of its own, so the checkout's lens reaches it.
				expect(show("feature", "design")).toBe(
					readFileSync(join(goldensDirectory, "../../../.melian/lenses/design/LENS.md"), "utf8"),
				);
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		} finally {
			rmSync(directory, { recursive: true, force: true });
		}
	});

	it("carry Melian's own full tier, which keeps every check of the default full tier", async () => {
		const melian = join(goldensDirectory, "../../..");
		const fullTier = async (policy: string) => {
			const repo = realpathSync(mkdtempSync(join(tmpdir(), "melian-goldens-tier-")));
			try {
				execFileSync("git", ["init", "--quiet"], { cwd: repo });
				writeFileSync(join(repo, "melian.yaml"), policy);
				return (await loadConfig(repo, { kind: "worktree" }, ".")).config.tiers.full;
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		};
		const root = await fullTier(readFileSync(join(melian, "melian.yaml"), "utf8"));
		expect(root).toEqual(expect.arrayContaining([...defaultConfig.tiers.full!]));
		const copies = readdirSync(goldensDirectory, { recursive: true, withFileTypes: true }).filter(
			(entry) => entry.name === "melian.golden.yaml" && ofLensCorpus(entry),
		);
		expect(copies.length).toBeGreaterThan(0);
		// A guardrail golden names no lens of its own, so its policy sets no tiers and runs the default ones.
		const exempt = ["guardrails-bare-issue-reference", "guardrails-overlong-sentence"];
		const tiered = copies.filter((copy) => !exempt.includes(basename(copy.parentPath)));
		expect(tiered.length).toBeGreaterThan(0);
		expect(copies.length - tiered.length).toBe(exempt.length);
		// A probing golden measures one prober, its own trust-boundary's, so it leaves out the lens that probes beside it.
		const probing = tiered.filter((copy) => basename(copy.parentPath).startsWith(probingGoldenPrefix));
		expect(probing).toHaveLength(6);
		for (const copy of tiered) {
			const path = join(copy.parentPath, copy.name);
			const expected = probing.includes(copy)
				? root.filter((check) => check !== "lens.trust-boundary-probes")
				: root;
			expect(await fullTier(readFileSync(path, "utf8")), path).toEqual(expected);
		}
		expect(root).toContain("lens.trust-boundary-probes");
	});

	// An expectation's lines decide whether a finding answers it, so they must hold the line its evidence names as cause.
	it("give every expectation that names lines a first line no later than its last, holding its cause", () => {
		const named = goldens.flatMap((golden) =>
			golden.expected.comments.flatMap((comment) => (comment.lines === undefined ? [] : [{ golden, comment }])),
		);
		expect(named.length).toBeGreaterThan(0);
		for (const { golden, comment } of named) {
			const [first, last] = comment.lines!;
			const causes = comment.evidence.filter((each) => each.role === "cause" && each.file === comment.file);
			expect(first, golden.name).toBeLessThanOrEqual(last);
			expect(causes.length, golden.name).toBeGreaterThan(0);
			for (const cause of causes) expect(first <= cause.line && cause.line <= last, golden.name).toBe(true);
		}
	});

	// scoreGolden counts an expectation found when any finding fits it, so one broad finding fits two expectations that
	// share a file, a rule and a source, whatever their lines, and counts both found. One that names no source shares
	// any source.
	it("hold no two expectations that one finding could answer from one source", () => {
		const overlap = (one: readonly string[], other: readonly string[]) => one.some((each) => other.includes(each));
		const shared = (one: GoldenComment, other: GoldenComment) =>
			(one.source === undefined || other.source === undefined || one.source === other.source) &&
			overlap([one.file, ...(one.alternativeFiles ?? [])], [other.file, ...(other.alternativeFiles ?? [])]) &&
			overlap([one.rule, ...(one.alternativeRules ?? [])], [other.rule, ...(other.alternativeRules ?? [])]);
		const pairs = (comments: readonly GoldenComment[]) =>
			comments.flatMap((comment, index) => comments.slice(index + 1).filter((other) => shared(comment, other)));
		const comment = goldens.flatMap((golden) => golden.expected.comments)[0];
		expect(
			pairs([
				{ ...comment!, lines: [1, 2] },
				{ ...comment!, lines: [5, 6] },
			]),
		).toHaveLength(1);
		expect(
			pairs([
				comment!,
				{ ...comment!, alternativeFiles: [comment!.file], file: "y", alternativeRules: [comment!.rule], rule: "z" },
			]),
		).toHaveLength(1);
		expect(pairs([comment!, { ...comment!, file: "y" }])).toEqual([]);
		expect(pairs([comment!, { ...comment!, rule: "z" }])).toEqual([]);
		expect(
			pairs([
				{ ...comment!, source: "lens.here" },
				{ ...comment!, source: "lens.elsewhere" },
			]),
		).toEqual([]);
		expect(
			pairs([
				{ ...comment!, source: undefined },
				{ ...comment!, source: "lens.here" },
			]),
		).toHaveLength(1);
		expect(
			pairs([
				{ ...comment!, source: "lens.here" },
				{ ...comment!, source: undefined },
			]),
		).toHaveLength(1);
		expect(
			goldens.filter((golden) => pairs(golden.expected.comments).length > 0).map((golden) => golden.name),
			"one finding would count as found for both expectations. If a golden needs two, make scoreGolden count found from its one-to-one matching, and let a finding answer more than one expectation only where they differ by source alone",
		).toEqual([]);
	});

	it("leave policy-change-review to a change of Melian's own configuration, the corpus's included, not a golden's", async () => {
		const melian = join(goldensDirectory, "../../..");
		const repo = realpathSync(mkdtempSync(join(tmpdir(), "melian-goldens-policy-")));
		const golden = "packages/evals/goldens/trust-boundary-clean-build-config/head/tsconfig.json";
		const write = (files: Record<string, string>) => {
			for (const [path, content] of Object.entries(files)) {
				mkdirSync(dirname(join(repo, path)), { recursive: true });
				writeFileSync(join(repo, path), content);
			}
			const identity = ["-c", "user.name=Melian Evals", "-c", "user.email=evals@melian.invalid"];
			execFileSync("git", ["add", "--all"], { cwd: repo });
			execFileSync("git", [...identity, "commit", "--quiet", "--no-gpg-sign", "-m", "commit"], { cwd: repo });
			return execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();
		};
		try {
			execFileSync("git", ["init", "--quiet", "--initial-branch=main"], { cwd: repo });
			const policy = ["melian.yaml", "packages/evals/goldens/melian.yaml"];
			const base = write({
				...Object.fromEntries(policy.map((path) => [path, readFileSync(join(melian, path), "utf8")])),
				"tsconfig.json": "{}\n",
				[golden]: "{}\n",
			});
			// The corpus's melian.yaml switches the review off beneath it, which must not reach a change to the file itself.
			const corpus = `${readFileSync(join(melian, policy[1]!), "utf8")}  # widened\n`;
			const head = write({
				"tsconfig.json": '{ "compilerOptions": { "noCheck": true } }\n',
				[golden]: "{ }\n",
				[policy[1]!]: corpus,
			});
			const { revision } = await Changeset.resolve(repo, `${base}..${head}`);
			const { findings } = await evaluateGuardrails({
				repoRoot: repo,
				revision,
				source: { kind: "revision", commit: base },
			});
			expect(
				findings
					.filter((finding) => finding.ruleId === "guardrail/policy-change-review")
					.map((finding) => finding.properties.path),
			).toEqual(["packages/evals/goldens/melian.yaml", "tsconfig.json"]);
		} finally {
			rmSync(repo, { recursive: true, force: true });
		}
	});

	it("reach the golden's own repository under their live names", () => {
		const golden = goldens.find((each) => each.name === "conventions-clean")!;
		const { repo } = buildGoldenRepository(golden);
		try {
			const tracked = (ref: string) =>
				execFileSync("git", ["ls-tree", "-r", "--name-only", ref], { cwd: repo, encoding: "utf8" }).split("\n");
			for (const ref of ["main", "feature"]) {
				expect(tracked(ref)).toContain("AGENTS.md");
				expect(tracked(ref)).not.toContain("AGENTS.golden.md");
			}
		} finally {
			rmSync(repo, { recursive: true, force: true });
		}
	});

	it("reach the golden's own repository with its repository lens under its live name", () => {
		const golden = goldens.find((each) => each.name === "durability-clean-upsert")!;
		const { repo } = buildGoldenRepository(golden);
		try {
			const tracked = (ref: string) =>
				execFileSync("git", ["ls-tree", "-r", "--name-only", ref], { cwd: repo, encoding: "utf8" }).split("\n");
			for (const ref of ["main", "feature"]) {
				expect(tracked(ref)).toContain(".melian/lenses/durability/LENS.md");
				expect(tracked(ref)).not.toContain(".melian/lenses/durability/LENS.golden.md");
			}
		} finally {
			rmSync(repo, { recursive: true, force: true });
		}
	});
});

describe("a guardrail golden", () => {
	it.each(["bare-issue-reference", "overlong-sentence"])(
		"runs the %s rule as the root melian.yaml states it",
		async (rule) => {
			const golden = goldens.find((each) => each.name === `guardrails-${rule}`)!;
			const { repo, base } = buildGoldenRepository(golden);
			try {
				const own = await loadConfig(repo, { kind: "revision", commit: base }, ".");
				const root = await loadConfig(join(goldensDirectory, "../../.."), { kind: "worktree" }, ".");
				const { paths, ...golden_ } = own.config.guardrails["forbidden-patterns"].rules[rule]!;
				const { paths: _, ...live } = root.config.guardrails["forbidden-patterns"].rules[rule]!;
				expect(paths).toEqual(["docs/**/*.md"]);
				expect(golden_).toEqual(live);
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
	);
});

describe("the live flag", () => {
	it("keeps a golden whose expected.json sets live: false out of live runs, while the scripted runs below cover it", () => {
		expect(goldens.filter((golden) => !golden.live).map((golden) => golden.name)).toEqual([
			"guardrails-bare-issue-reference",
			"guardrails-overlong-sentence",
			"pre-existing-beside-change",
		]);
	});

	it("rejects a live flag that is not a boolean", () => {
		const directory = mkdtempSync(join(tmpdir(), "melian-goldens-"));
		try {
			const golden = goldens.find((each) => each.name === "clean-rename")!;
			const copy = join(directory, golden.name);
			cpSync(golden.directory, copy, { recursive: true });
			const expected = JSON.parse(readFileSync(join(copy, "expected.json"), "utf8"));
			writeFileSync(join(copy, "expected.json"), JSON.stringify({ ...expected, live: "no" }));
			expect(() => loadGoldens(directory)).toThrow(/expected\.json: \/live /);
		} finally {
			rmSync(directory, { recursive: true, force: true });
		}
	});
});

describe("scripted verifier verdicts", () => {
	it("load from verifier.json, and a golden without one has none", () => {
		expect(goldens.find((each) => each.name === "clean-rename")!.verifier).toBeUndefined();
		expect(
			goldens.find((each) => each.name === "design-contradicts-documented-decision-wording-clean")!.verifier,
		).toEqual({
			ef9ed09f125d5a9d: expect.objectContaining({ verdict: "refuted" }),
		});
	});

	it("rejects a verdict, an ID or evidence the verifier cannot give, and keeps a valid one", () => {
		const directory = mkdtempSync(join(tmpdir(), "melian-goldens-"));
		try {
			const golden = goldens.find((each) => each.name === "clean-rename")!;
			const copy = join(directory, golden.name);
			cpSync(golden.directory, copy, { recursive: true });
			const verdicts = (verdicts: unknown) => {
				writeFileSync(join(copy, "verifier.json"), JSON.stringify(verdicts));
				return () => loadGoldens(directory);
			};
			expect(verdicts({ ef9ed09f125d5a9d: { verdict: "maybe", reason: "r" } })).toThrow(
				/verifier\.json: \/ef9ed09f125d5a9d\/verdict /,
			);
			expect(verdicts({ "not-an-id": { verdict: "refuted", reason: "r" } })).toThrow(/verifier\.json/);
			expect(verdicts({ ef9ed09f125d5a9d: { verdict: "refuted", reason: "r", evidence: [] } })).toThrow(
				/verifier\.json: \/ef9ed09f125d5a9d\/evidence /,
			);
			const [loaded] = verdicts({ ef9ed09f125d5a9d: { verdict: "refuted", reason: "r" } })();
			expect(loaded!.verifier).toEqual({ ef9ed09f125d5a9d: { verdict: "refuted", reason: "r" } });
		} finally {
			rmSync(directory, { recursive: true, force: true });
		}
	});
});

describe("MELIAN_EVAL_GOLDEN", { timeout: 60_000 }, () => {
	let home: string;
	beforeEach(() => {
		home = mkdtempSync(join(tmpdir(), "melian-golden-home-"));
	});
	afterEach(() => rmSync(home, { recursive: true, force: true }));

	it("selects every golden when unset or empty, and only the named one when set", () => {
		expect(selectGoldens(goldens, undefined)).toEqual(goldens);
		expect(selectGoldens(goldens, "")).toEqual(goldens);
		expect(selectGoldens(goldens, "contracts-breaking-signature").map((golden) => golden.name)).toEqual([
			"contracts-breaking-signature",
		]);
	});

	it("refuses a name no golden has, listing the goldens", () => {
		expect(() => selectGoldens(goldens, "contracts")).toThrow(
			/^No golden is named contracts\. Goldens: clean-rename, contracts-breaking-signature, /,
		);
	});

	it("refuses a golden that sets live: false, since it runs scripted only", () => {
		expect(() => selectGoldens(goldens, "pre-existing-beside-change")).toThrow(
			/^pre-existing-beside-change sets live: false in its expected\.json, so it runs scripted only\.$/,
		);
	});

	it("exits live.ts with status 2, saying no golden has the name, when the name matches no golden", () => {
		const live = fileURLToPath(new URL("../src/live.ts", import.meta.url));
		const result = spawnSync(process.execPath, ["--conditions=@melian-agent/source", live], {
			env: { PATH: process.env.PATH, HOME: home, MELIAN_EVAL_LIVE: "1", MELIAN_EVAL_GOLDEN: "no-such-golden" },
			encoding: "utf8",
		});
		expect(result.status).toBe(2);
		expect(result.stderr).toMatch(/^No golden is named no-such-golden\./);
	});

	it("exits live.ts with status 2, saying the golden runs scripted only, when it sets live: false", () => {
		const live = fileURLToPath(new URL("../src/live.ts", import.meta.url));
		const result = spawnSync(process.execPath, ["--conditions=@melian-agent/source", live], {
			env: {
				PATH: process.env.PATH,
				HOME: home,
				MELIAN_EVAL_LIVE: "1",
				MELIAN_EVAL_GOLDEN: "pre-existing-beside-change",
			},
			encoding: "utf8",
		});
		expect(result.status).toBe(2);
		expect(result.stderr).toMatch(/^pre-existing-beside-change sets live: false .* runs scripted only\./);
	});
});

// Scripted runs replay each golden's canned lens replies on the fake model, so the plumbing from lens to findings
// document to rendered output runs in the gate. They prove the pipeline, not the lenses' judgement; live runs do that.
describe.each(goldens.map((golden): [string, Golden] => [golden.name, golden]))(
	"scripted %s",
	{ timeout: 60_000 },
	(_, golden) => {
		it("finds exactly what the golden expects, with its cause, failure scenario, and evidence", async () => {
			const run = await runGolden(golden, { kind: "scripted", probes: "unconfined" });

			expect(run.toolMismatches).toEqual([]);
			expect(scoreGolden(golden, run.findings, run.sightings)).toMatchObject({ precision: 1, recall: 1 });
			expect(scriptedMismatches(golden, run.findings, run.sightings)).toEqual([]);
			await expect(run.rendered).toMatchFileSnapshot(join(golden.directory, "scripted.txt"));
		});
	},
);

describe("runGolden", () => {
	it("excludes refuted findings from the run and its recall", { timeout: 60_000 }, async () => {
		const golden = goldens.find((each) => each.name === "correctness-null-deref")!;
		const confirmed = await runGolden(golden, { kind: "scripted" });
		expect(confirmed.toolMismatches).toEqual([]);
		expect(confirmed.findings).toHaveLength(1);
		expect(confirmed.findings[0]!.properties.verification?.verdict).toBe("confirmed");
		expect(scoreGolden(golden, confirmed.findings)).toMatchObject({ reported: 1, recall: 1 });
		const scriptLenses = testing.scriptLenses;
		let requests: ReturnType<typeof scriptLenses> = {};
		const scripted = vi.spyOn(testing, "scriptLenses").mockImplementation((fake, lenses, script, mismatches) => {
			requests = scriptLenses(
				fake,
				lenses,
				{
					...script,
					verifier: {
						[confirmed.findings[0]!.id]: {
							verdict: "refuted",
							reason: "The scripted judge rejects the planted claim.",
							evidence: [{ file: "src/user.ts", line: 7, role: "context" }],
						},
					},
				},
				mismatches,
			);
			return requests;
		});
		try {
			const refuted = await runGolden(golden, { kind: "scripted" });
			expect(refuted.toolMismatches).toEqual([]);
			expect(
				Object.values(requests)
					.flat(2)
					.filter((message) => message.role === "assistant")
					.flatMap((message) => message.content),
			).toContainEqual(
				expect.objectContaining({
					type: "toolCall",
					name: "report_verdict",
					arguments: expect.objectContaining({ verdict: "refuted" }),
				}),
			);
			expect.soft(refuted.findings).toEqual([]);
			expect.soft(scoreGolden(golden, refuted.findings)).toMatchObject({ reported: 0, recall: 0 });
		} finally {
			scripted.mockRestore();
		}
	});
	it("loads a folder's lens for a file the change moves out of that folder, as the CLI does", async () => {
		const directory = realpathSync(mkdtempSync(join(tmpdir(), "melian-golden-rename-")));
		const lens = [
			"---",
			"name: legacy",
			"description: The legacy module's own checks.",
			"tier: medium",
			"severities: [P2]",
			"rules:",
			"  - id: lost-answer",
			"    description: The answer changes.",
			"---",
			"You are the legacy reviewer.",
			"",
		].join("\n");
		const module = ["// The answer every caller expects.", "export const answer = 42;", ""].join("\n");
		const files: Record<string, string> = {
			"base/legacy/.melian/lenses/legacy/LENS.md": lens,
			"base/legacy/answer.ts": module,
			"head/legacy/.melian/lenses/legacy/LENS.md": lens,
			"head/src/answer.ts": module,
			"melian.golden.yaml": "tiers:\n  full: [lens.legacy]\n",
		};
		for (const [path, content] of Object.entries(files)) {
			mkdirSync(dirname(join(directory, path)), { recursive: true });
			writeFileSync(join(directory, path), content);
		}
		const report = {
			file: "src/answer.ts",
			line: 2,
			rule: "lost-answer",
			severity: "P2",
			explanation: { what: "The answer moved.", why: "The change moved it.", fix: "Leave it." },
			failureScenario: "A caller importing legacy/answer.ts no longer finds the answer and fails to build.",
			evidence: [{ file: "src/answer.ts", line: 2, role: "cause" }],
		};
		const golden: Golden = {
			name: "rename-out-of-a-folder-lens",
			directory,
			expected: { pr_title: "Move the answer out of legacy", comments: [] },
			script: {
				legacy: [{ calls: [{ name: "report_finding", arguments: report }] }, { text: "Reported 1 finding." }],
			},
			live: false,
		};
		try {
			const run = await runGolden(golden, { kind: "scripted" });

			expect(run.toolMismatches).toEqual([]);
			expect(run.findings).toMatchObject([
				{
					ruleId: "lost-answer",
					locations: [{ physicalLocation: { artifactLocation: { uri: "src/answer.ts" } } }],
					properties: { source: { check: "lens.legacy" } },
				},
			]);
		} finally {
			rmSync(directory, { recursive: true, force: true });
		}
	}, 60_000);
});

describe("expectToolResult", () => {
	it("reports a scripted call whose result lacks the expected text, as a broken search would return", async () => {
		const golden = goldens.find((each) => each.name === "correctness-null-deref")!;
		const [read, , ...rest] = golden.script.correctness!;
		const broken = {
			...golden,
			script: {
				...golden.script,
				correctness: [
					read!,
					{
						calls: [
							{ name: "search", arguments: { pattern: "nowhere-at-all" }, expectToolResult: "src/org-chart.ts" },
						],
					},
					...rest,
				],
			},
		};
		const run = await runGolden(broken, { kind: "scripted" });
		expect(run.toolMismatches).toEqual([
			'correctness step 2: search returned "No matches.", expected it to contain "src/org-chart.ts"',
		]);
	}, 60_000);
});

describe("scriptedMismatches", () => {
	it("uses evidence from the expected rule and source", () => {
		const template = goldens.find((each) => each.name === "design-supersedes-its-own-decision")!;
		const comment = { ...template.expected.comments[0]!, source: "lens.design" };
		const golden = { ...template, expected: { ...template.expected, comments: [comment] } };
		const finding = Finding.from({
			ruleId: comment.rule,
			locations: [{ physicalLocation: { artifactLocation: { uri: comment.file } } }],
			properties: {
				path: comment.file,
				cause: comment.cause,
				failureScenario: comment.failureScenario,
				evidence: comment.evidence.map(({ line, ...location }) => ({
					...location,
					startLine: line,
					revision: location.revision ?? "head",
				})),
				source: { check: "lens.design", version: "v2" },
				otherClaims: [
					{
						ruleId: comment.rule,
						source: { check: "lens.trust-boundary", version: "v2" },
						failureScenario: "Another source’s scenario",
						evidence: [],
					},
					{
						ruleId: "criterion-selection-bias",
						source: { check: "lens.design", version: "v1" },
						failureScenario: "Another rule’s scenario",
						evidence: [],
					},
				],
			},
		} as never);
		expect(scriptedMismatches(golden, [finding])).toEqual([]);
	});
	it("skips refuted evidence before choosing an eligible claim with the same rule and source", () => {
		const golden = goldens.find((each) => each.name === "design-fail-open-default")!;
		const comment = golden.expected.comments[0]!;
		const evidence = comment.evidence.map(({ line, ...location }) => ({
			...location,
			startLine: line,
			revision: "head" as const,
			snippet: "return options.writersTrusted ?? true;",
		}));
		const finding = Finding.create({
			rule: "fail-open",
			file: comment.file,
			startLine: 6,
			discriminator: "publisher",
			message: "The publisher trusts an absent answer.",
			severity: "P1",
			cause: comment.cause,
			source: { check: "lens.trust-boundary", version: "v" },
			explanation: { what: "Trust is granted.", whyHere: "The argument is absent.", whatToDo: "Require it." },
		});
		const claim = {
			id: finding.id,
			ruleId: comment.rule,
			source: { check: "lens.design", version: "v" },
			failureScenario: comment.failureScenario,
			evidence,
		};
		const merged = Finding.from({
			...finding.toJSON(),
			properties: {
				...finding.properties,
				otherClaims: [
					{
						...claim,
						failureScenario: "The rejected claim’s scenario.",
						evidence: [],
						verification: {
							verdict: "refuted",
							reason: "The earlier claim was wrong.",
							executor: "llm",
							model: "fake/judge",
							version: "v",
						},
					},
					{ ...claim, source: { ...claim.source, version: "v2" } },
				],
			},
		});
		expect(scriptedMismatches(golden, [merged])).toEqual([]);
	});
	it("names a finding whose cause, failure scenario, or evidence differs from the golden's", async () => {
		const golden = goldens.find((each) => each.name === "contracts-breaking-signature")!;
		const run = await runGolden(golden, { kind: "scripted" });
		const [cart, price] = golden.expected.comments;
		const drifted = {
			...golden,
			expected: {
				...golden.expected,
				comments: [
					{ ...cart!, cause: "pre-existing" as const, failureScenario: "Something else." },
					{ ...price!, evidence: [{ file: "src/price.ts", line: 2, role: "cause" as const }] },
				],
			},
		};
		expect(scriptedMismatches(drifted, run.findings)).toEqual([
			"src/cart.ts broken-caller: cause affected, expected pre-existing",
			expect.stringMatching(/^src\/cart\.ts broken-caller: failure scenario "summary/),
			expect.stringMatching(/^src\/price\.ts wrong-result: evidence \[.*"revision":"base".*\], expected \[/),
		]);
		expect(scriptedMismatches(drifted, [])).toEqual([
			"src/cart.ts broken-caller: not reported",
			"src/price.ts wrong-result: not reported",
		]);
	}, 60_000);
});

describe("scoreGolden", () => {
	const nullDeref = goldens.find((each) => each.name === "correctness-null-deref");
	// An unmerged finding is its own check's sighting.
	const own = (golden: Golden, finding: Finding) => scoreGolden(golden, [finding], [finding]);
	const finding = (path: string, rule: string) =>
		Finding.from({
			ruleId: rule,
			properties: { path },
			locations: [{ physicalLocation: { artifactLocation: { uri: path } } }],
		} as never);

	it("matches alternative files and keeps a merged claim’s rule paired with its source", () => {
		const golden = goldens.find((each) => each.name === "design-supersedes-its-own-decision")!;
		const merged = Finding.from({
			ruleId: "fail-open",
			locations: [{ physicalLocation: { artifactLocation: { uri: "src/publish.ts" } } }],
			properties: {
				path: "src/publish.ts",
				source: { check: "lens.trust-boundary", version: "v" },
				reportedBy: [
					{ check: "lens.trust-boundary", version: "v" },
					{ check: "lens.design", version: "v" },
				],
				otherClaims: [{ ruleId: "fail-open-default", source: { check: "lens.design", version: "v" } }],
			},
		} as never);
		const sourced = (rule: string, source: string) => ({
			...golden,
			expected: { ...golden.expected, comments: [{ ...golden.expected.comments[0]!, rule, source }] },
		});
		expect(scoreGolden(golden, [merged])).toMatchObject({ precision: 1, recall: 1 });
		expect(scoreGolden(sourced("fail-open-default", "lens.design"), [merged])).toMatchObject({
			precision: 1,
			recall: 1,
		});
		expect(scoreGolden(sourced("fail-open-default", "lens.trust-boundary"), [merged])).toMatchObject({
			precision: 0,
			recall: 0,
		});
		expect(scoreGolden(sourced("fail-open", "lens.design"), [merged])).toMatchObject({ precision: 0, recall: 0 });
		expect(scoreGolden(sourced("fail-open", "lens.trust-boundary"), [merged])).toMatchObject({
			precision: 1,
			recall: 1,
		});
		expect(
			scoreGolden(
				{
					...golden,
					expected: {
						...golden.expected,
						comments: [{ ...golden.expected.comments[0]!, alternativeFiles: undefined }],
					},
				},
				[merged],
			),
		).toMatchObject({ precision: 0, recall: 0 });
	});
	it.each([
		{ speaker: "design", designSeverity: "P0", trustSeverity: "P1" },
		{ speaker: "trust-boundary", designSeverity: "P1", trustSeverity: "P0" },
	] as const)(
		"rejects a refuted design claim in a live merged defect spoken by $speaker",
		({ speaker, designSeverity, trustSeverity }) => {
			const template = goldens.find((each) => each.name === "design-fail-open-default")!;
			const comment = { ...template.expected.comments[0]!, source: "lens.design" };
			const golden = { ...template, expected: { ...template.expected, comments: [comment] } };
			const report = (check: string, rule: string, verdict: Verification["verdict"], severity: Severity) =>
				Finding.create({
					rule,
					file: comment.file,
					startLine: 6,
					snippet: "return options.writersTrusted ?? true;",
					occurrence: 0,
					message: "An absent answer grants trust.",
					severity,
					cause: comment.cause,
					failureScenario: comment.failureScenario,
					evidence: comment.evidence.map(({ line, ...location }) => ({
						...location,
						startLine: line,
						revision: "head",
						snippet: "return options.writersTrusted ?? true;",
					})),
					source: { check, version: "v" },
					explanation: { what: "Trust is granted.", whyHere: "The argument is absent.", whatToDo: "Require it." },
					verification: {
						verdict,
						reason: "Scripted judgement.",
						executor: "llm",
						model: "fake/judge",
						version: "v",
					},
				});
			const design = report("lens.design", comment.rule, "refuted", designSeverity);
			const trust = report("lens.trust-boundary", "fail-open", "confirmed", trustSeverity);
			const defects = new Merge([design, trust], defaultConfig).defects();
			expect(defects).toHaveLength(1);
			const defect = defects[0]!;
			expect(defect.refuted()).toBe(false);
			expect(defect.speaker.properties.source.check).toBe(`lens.${speaker}`);
			expect(defect.speaker.properties.verification?.verdict).toBe("confirmed");
			expect(scoreGolden(golden, [defect.speaker])).toMatchObject({ reported: 1, precision: 0, recall: 0 });
			expect(scoreGolden(template, [defect.speaker])).toMatchObject({ precision: 0, recall: 0 });
			expect(scriptedMismatches(golden, [defect.speaker])).toEqual([
				"src/publish.ts fail-open-default from lens.design: not reported",
			]);
			const trusted = {
				...golden,
				expected: {
					...golden.expected,
					comments: [{ ...comment, rule: "fail-open", source: "lens.trust-boundary" }],
				},
			};
			expect(scoreGolden(trusted, [defect.speaker])).toMatchObject({ precision: 1, recall: 1 });
			expect(scriptedMismatches(trusted, [defect.speaker])).toEqual([]);
			expect(scoreGolden(template, [design])).toMatchObject({ precision: 0, recall: 0 });
		},
	);
	it.each([
		{ differing: "id", change: { id: "other-claim" } },
		{ differing: "source", change: { source: { check: "lens.tests", version: "v" } } },
		{ differing: "version", change: { source: { check: "lens.design", version: "v1" } } },
	])("does not borrow a refutation from a claim with another $differing", ({ change }) => {
		const golden = goldens.find((each) => each.name === "design-fail-open-default")!;
		const comment = golden.expected.comments[0]!;
		const original = Finding.create({
			rule: comment.rule,
			file: comment.file,
			startLine: 6,
			discriminator: "publisher",
			message: "An absent answer grants trust.",
			severity: "P1",
			cause: comment.cause,
			failureScenario: comment.failureScenario,
			source: { check: "lens.design", version: "v" },
			explanation: { what: "Trust is granted.", whyHere: "The argument is absent.", whatToDo: "Require it." },
			verification: {
				verdict: "confirmed",
				reason: "Scripted judgement.",
				executor: "llm",
				model: "fake/judge",
				version: "v",
			},
		});
		const finding = Finding.from({
			...original.toJSON(),
			properties: {
				...original.properties,
				otherClaims: [
					{
						...original.claims()[0]!,
						...change,
						verification: { ...original.properties.verification!, verdict: "refuted" },
					},
				],
			},
		});
		expect(scoreGolden(golden, [finding])).toMatchObject({ precision: 1, recall: 1 });
	});
	it("keeps a prior version’s different rule from erasing a current reporter", () => {
		const golden = goldens.find((each) => each.name === "design-supersedes-its-own-decision")!;
		const expected = {
			...golden,
			expected: {
				...golden.expected,
				comments: [{ ...golden.expected.comments[0]!, rule: "fail-open", source: "lens.trust-boundary" }],
			},
		};
		const finding = Finding.from({
			ruleId: "fail-open",
			locations: [{ physicalLocation: { artifactLocation: { uri: "src/publish.ts" } } }],
			properties: {
				path: "src/publish.ts",
				source: { check: "lens.trust-boundary", version: "v2" },
				reportedBy: [{ check: "lens.trust-boundary", version: "v2" }],
				otherClaims: [{ ruleId: "fail-open-default", source: { check: "lens.trust-boundary", version: "v1" } }],
			},
		} as never);
		expect(scoreGolden(expected, [finding])).toMatchObject({ precision: 1, recall: 1 });
	});
	it("scores two lens sightings of one defect once after adjudication", async () => {
		const golden = goldens.find((each) => each.name === "design-fail-open-default")!;
		const report = golden.script
			.design!.flatMap((step) => ("calls" in step ? step.calls : []))
			.find((call) => call.name === "report_finding")!.arguments;
		const duplicate = {
			...golden,
			script: {
				...golden.script,
				"trust-boundary": [
					{ calls: [{ name: "report_finding", arguments: { ...report, rule: "fail-open" } }] },
					{ text: "Reported 1 finding." },
				],
			},
		};
		const run = await runGolden(duplicate, { kind: "scripted" });
		expect(run.findings).toHaveLength(1);
		expect(scoreGolden(duplicate, run.findings)).toMatchObject({ reported: 1, precision: 1, recall: 1 });
	}, 60_000);
	it("matches on file and rule", () => {
		expect(
			scoreGolden(nullDeref!, [finding("src/user.ts", "null-dereference"), finding("src/user.ts", "wrong-result")]),
		).toMatchObject({
			truePositives: 1,
			found: 1,
			precision: 0.5,
			recall: 1,
		});
		expect(scoreGolden(nullDeref!, [])).toMatchObject({ precision: 1, recall: 0 });
		expect(scoreGolden(nullDeref!, [finding("src/user.ts", "wrong-result")])).toMatchObject({
			precision: 0,
			recall: 0,
		});
	});

	it("matches a rule the expectation names as an alternative, by a finding or a merged claim", () => {
		const [comment] = nullDeref!.expected.comments;
		const golden = (fields: Partial<GoldenComment>) => ({
			...nullDeref!,
			expected: { ...nullDeref!.expected, comments: [{ ...comment!, ...fields }] },
		});
		const alternative = golden({ alternativeRules: ["wrong-result"] });
		const claimed = (rule: string, check: string) =>
			Finding.from({
				ruleId: "data-loss",
				locations: [{ physicalLocation: { artifactLocation: { uri: "src/user.ts" } } }],
				properties: {
					path: "src/user.ts",
					reportedBy: [{ check: "lens.tests", version: "v" }],
					otherClaims: [{ ruleId: rule, source: { check, version: "v" } }],
				},
			} as never);

		expect(scoreGolden(alternative, [finding("src/user.ts", "wrong-result")])).toMatchObject({ recall: 1 });
		expect(scoreGolden(alternative, [finding("src/user.ts", "null-dereference")])).toMatchObject({ recall: 1 });
		expect(scoreGolden(alternative, [finding("src/user.ts", "data-loss")])).toMatchObject({ recall: 0 });
		expect(scoreGolden(nullDeref!, [finding("src/user.ts", "wrong-result")])).toMatchObject({ recall: 0 });
		expect(scoreGolden(alternative, [claimed("wrong-result", "lens.design")])).toMatchObject({ recall: 1 });
		expect(scoreGolden(nullDeref!, [claimed("wrong-result", "lens.design")])).toMatchObject({ recall: 0 });
		expect(
			scoreGolden(golden({ alternativeRules: ["wrong-result"], source: "lens.tests" }), [
				claimed("wrong-result", "lens.design"),
			]),
		).toMatchObject({ recall: 0 });
	});

	it("answers the claim golden by any lens under either rule, since its expectation names no source", () => {
		const golden = goldens.find((each) => each.name === "trust-boundary-probe-claim-lost-release")!;
		const [comment] = golden.expected.comments;
		const report = (check: string, rule: string, startLine = comment!.evidence[0]!.line) =>
			Finding.create({
				rule,
				file: comment!.file,
				startLine,
				discriminator: "release",
				message: "A release is lost.",
				severity: "P2",
				cause: comment!.cause,
				source: { check, version: "v" },
				explanation: { what: "The label stays.", whyHere: "The run reads its own event.", whatToDo: "Skip it." },
			});
		expect(comment!.source).toBeUndefined();
		expect(own(golden, report("lens.correctness", "state-ordering"))).toMatchObject({ recall: 1 });
		expect(own(golden, report("lens.correctness", "fail-open"))).toMatchObject({ recall: 1 });
		expect(own(golden, report("lens.trust-boundary", "fail-open"))).toMatchObject({ recall: 1 });
		expect(own(golden, report("lens.correctness", "wrong-result"))).toMatchObject({ recall: 0 });
		expect(own(golden, report("lens.correctness", "state-ordering", 78))).toMatchObject({ recall: 1 });
		expect(own(golden, report("lens.correctness", "state-ordering", 76))).toMatchObject({ recall: 0 });
		expect(own(golden, report("lens.correctness", "state-ordering", 79))).toMatchObject({ recall: 0 });
		expect(comment!.lines).toEqual([77, 78]);
	});

	it("answers an expectation with lines 10-12 only from a finding whose lines overlap them, at each bound", () => {
		const [comment] = nullDeref!.expected.comments;
		const golden = {
			...nullDeref!,
			expected: { ...nullDeref!.expected, comments: [{ ...comment!, lines: [10, 12] as [number, number] }] },
		};
		const cases = [
			{ startLine: 8, endLine: 9, answers: false },
			{ startLine: 9, endLine: 10, answers: true },
			{ startLine: 11, endLine: undefined, answers: true },
			{ startLine: 12, endLine: 13, answers: true },
			{ startLine: 13, endLine: 14, answers: false },
			{ startLine: 8, endLine: 14, answers: true },
		];
		for (const { startLine, endLine, answers } of cases) {
			const placed = Finding.create({
				rule: comment!.rule,
				file: comment!.file,
				startLine,
				...(endLine === undefined ? {} : { endLine }),
				discriminator: "user",
				message: "The user can be null.",
				severity: "P1",
				cause: comment!.cause,
				source: { check: "lens.correctness", version: "v" },
				explanation: { what: "A crash.", whyHere: "No guard.", whatToDo: "Guard it." },
			});
			expect(own(golden, placed).recall, `${startLine}-${endLine}`).toBe(answers ? 1 : 0);
			expect(scoreGolden(nullDeref!, [placed]).recall).toBe(1);
		}
	});

	describe("an expectation with lines, answered at each claim's own sighting", () => {
		const [comment] = nullDeref!.expected.comments;
		const lined = (...files: string[]) => ({
			...nullDeref!,
			expected: {
				...nullDeref!.expected,
				comments: (files.length === 0 ? [comment!.file] : files).map((file) => ({
					...comment!,
					file,
					source: "lens.tests",
					lines: [10, 12] as [number, number],
				})),
			},
		});
		const report = (check: string, rule: string, startLine: number, file = comment!.file, version = "v") =>
			Finding.create({
				rule,
				file,
				startLine,
				discriminator: "user",
				message: "The user can be null.",
				severity: "P1",
				cause: comment!.cause,
				source: { check, version },
				explanation: { what: "A crash.", whyHere: "No guard.", whatToDo: "Guard it." },
			});
		const claimOf = (sighting: Finding, extra: Partial<MemberClaim> = {}): MemberClaim => ({
			id: sighting.id,
			ruleId: sighting.ruleId,
			source: sighting.properties.source,
			...extra,
		});
		// The verdict's finding as adjudication leaves it: the speaker's place, or a member's, and the claims merged in.
		const merged = (speaker: Finding, startLine: number, otherClaims: MemberClaim[]) =>
			Finding.from({
				...speaker.toJSON(),
				locations: report("lens.correctness", "wrong-result", startLine).locations,
				properties: { ...speaker.properties, otherClaims },
			});
		const cause = (startLine: number, file = comment!.file) => ({
			file,
			startLine,
			role: "cause" as const,
			revision: "head" as const,
			snippet: "user.name",
		});

		it("answers through a member's claim where the member sighted it, whatever the speaker's place or the claim's cause", () => {
			const speaker = report("lens.correctness", "wrong-result", 30);
			const at = (line: number) => report("lens.tests", comment!.rule, line);
			const found = (sighting: Finding, place: number, evidence = [cause(30)]) =>
				scoreGolden(lined(), [merged(speaker, place, [claimOf(sighting, { evidence })])], [speaker, sighting])
					.found;
			expect(found(at(11), 30)).toBe(1);
			expect(found(at(9), 30)).toBe(0);
			// Codex review 4 of #518: the speaker's place answered for a merged claim reported elsewhere.
			expect(found(at(30), 11)).toBe(0);
			// The first fixes' authority, the claim's own cause, placed it where the member never reported it.
			expect(found(at(30), 30, [cause(11)])).toBe(0);
			expect(found(report("lens.tests", comment!.rule, 11, "src/other.ts"), 30)).toBe(0);
			// Without lines, file, rule and source decide as before, wherever the claim was sighted.
			expect(
				scoreGolden({ ...lined(), expected: nullDeref!.expected }, [merged(speaker, 30, [claimOf(at(40))])]).found,
			).toBe(1);
		});

		it("places the speaker's own claim at the speaker's sighting, though a merge copied it among the claims", () => {
			const sighting = (line: number) => report("lens.tests", comment!.rule, line);
			// The second review of record on #518: the copy was placed by its cause evidence, not where the speaker is.
			const found = (line: number) => {
				const speaker = sighting(line);
				return scoreGolden(
					lined(),
					[merged(speaker, line, [claimOf(speaker, { evidence: [cause(40 - line)] })])],
					[speaker],
				).found;
			};
			expect(found(11)).toBe(1);
			expect(found(29)).toBe(0);
			const speaker = sighting(30);
			// Codex review 8 of #518: adjudication kept another member's place on the merged finding.
			const other = report("lens.correctness", "wrong-result", 11);
			expect(scoreGolden(lined(), [merged(speaker, 11, [claimOf(other)])], [speaker, other]).found).toBe(0);
		});

		it("leaves an expectation unfound when the speaker's own sighting at its lines was refuted, with no claim copied", () => {
			// Round 44241903552 on #550: dropping the speaker's verification from its synthesised claim scored it found.
			const found = (verdict: "refuted" | "confirmed") => {
				const speaker = Finding.from({
					...report("lens.tests", comment!.rule, 11).toJSON(),
					properties: {
						...report("lens.tests", comment!.rule, 11).properties,
						verification: { verdict, reason: "Checked.", executor: "llm", model: "fake/judge", version: "v" },
					},
				});
				expect(speaker.properties.otherClaims).toBeUndefined();
				return scoreGolden(lined(), [speaker], [speaker]).found;
			};
			expect(found("confirmed")).toBe(1);
			expect(found("refuted")).toBe(0);
		});

		it("holds the scripted run to the claim that answered the lines, not the first of its rule", () => {
			const speaker = report("lens.correctness", "wrong-result", 30);
			const far = report("lens.tests", comment!.rule, 30, comment!.file, "far");
			const near = report("lens.tests", comment!.rule, 11, comment!.file, "near");
			const evidence = comment!.evidence.map(({ file, line, endLine, role, revision }) => ({
				file,
				startLine: line,
				...(endLine === undefined ? {} : { endLine }),
				role,
				revision: revision ?? ("head" as const),
				snippet: "user.name",
			}));
			const agreed = { failureScenario: comment!.failureScenario, evidence };
			const drifted = { failureScenario: "Something else.", evidence: [cause(30)] };
			// Codex's adversarial review of #550 at 28d05347: the check took the first claim of the rule, at 30.
			const mismatches = (atFar: Partial<MemberClaim>, atNear: Partial<MemberClaim>) =>
				scriptedMismatches(
					lined(),
					[merged(speaker, 30, [claimOf(far, atFar), claimOf(near, atNear)])],
					[speaker, far, near],
				);
			expect(mismatches(drifted, agreed)).toEqual([]);
			expect(mismatches(agreed, drifted)).toEqual([
				`${comment!.file} ${comment!.rule} from lens.tests: failure scenario "Something else.", expected ${JSON.stringify(comment!.failureScenario)}`,
				`${comment!.file} ${comment!.rule} from lens.tests: evidence ${JSON.stringify([{ file: comment!.file, line: 30, role: "cause", revision: "head" }])}, expected ${JSON.stringify(comment!.evidence.map((location) => ({ ...location, revision: location.revision ?? "head" })))}`,
			]);
		});

		it("answers through each version the speaker was reported by, at that version's sighting", () => {
			const quick = report("lens.tests", comment!.rule, 30, comment!.file, "quick");
			const careful = report("lens.tests", comment!.rule, 11, comment!.file, "careful");
			expect(careful.id).toBe(quick.id);
			const both = Finding.from({
				...quick.toJSON(),
				properties: { ...quick.properties, reportedBy: [quick.properties.source, careful.properties.source] },
			});
			expect(scoreGolden(lined(), [both], [quick, careful]).found).toBe(1);
			expect(
				scoreGolden(lined(), [both], [quick, report("lens.tests", comment!.rule, 30, comment!.file, "careful")])
					.found,
			).toBe(0);
		});

		it("answers one expectation per file a claim was sighted in, though its causes name two files", () => {
			const speaker = report("lens.correctness", "wrong-result", 11);
			const tests = report("lens.tests", comment!.rule, 11);
			// Codex review 5 of #518: a claim with causes in two files answered expectations in both.
			const finding = merged(speaker, 11, [claimOf(tests, { evidence: [cause(11), cause(11, "src/other.ts")] })]);
			expect(scoreGolden(lined(comment!.file, "src/other.ts"), [finding], [speaker, tests])).toMatchObject({
				expected: 2,
				found: 1,
				truePositives: 1,
			});
		});

		it("answers from no refuted claim, and from a guardrail's finding at its own place", () => {
			const speaker = report("lens.correctness", "wrong-result", 30);
			const tests = report("lens.tests", comment!.rule, 11);
			const refuted = {
				verification: {
					verdict: "refuted" as const,
					reason: "a guard",
					executor: "llm" as const,
					model: "fake/judge",
					version: "v",
				},
			};
			expect(scoreGolden(lined(), [merged(speaker, 30, [claimOf(tests, refuted)])], [speaker, tests]).found).toBe(0);
			const guardrail = {
				...lined(),
				expected: { ...lined().expected, comments: [{ ...lined().expected.comments[0]!, source: "guardrail" }] },
			};
			const flagged = report("guardrail", comment!.rule, 11);
			expect(scoreGolden(guardrail, [flagged], []).found).toBe(1);
			expect(scoreGolden(guardrail, [report("guardrail", comment!.rule, 30)], []).found).toBe(0);
		});

		it("refuses to score without the review's sightings, or with a lens claim its lens never sighted", () => {
			const speaker = report("lens.correctness", "wrong-result", 30);
			const tests = report("lens.tests", comment!.rule, 11);
			const finding = merged(speaker, 30, [claimOf(tests)]);
			expect(() => scoreGolden(lined(), [finding])).toThrow(
				`an expected ${comment!.rule} at lines 10-12 needs the review's sightings`,
			);
			expect(() => scoreGolden(lined(), [finding], [speaker])).toThrow(
				`the verdict holds a lens.tests claim ${tests.id} from v that the lens never sighted`,
			);
			// A claim under another rule decides nothing, so its missing sighting is never asked for.
			expect(scoreGolden(lined(), [finding], [tests]).found).toBe(1);
		});
	});

	it("keeps two expectations apart that differ only in their lines or their alternative rules", () => {
		const [comment] = nullDeref!.expected.comments;
		const twice = (first: Partial<GoldenComment>, second: Partial<GoldenComment>) => ({
			...nullDeref!,
			expected: {
				...nullDeref!.expected,
				comments: [
					{ ...comment!, ...first },
					{ ...comment!, ...second },
				],
			},
		});
		expect(scoreGolden(twice({ lines: [1, 2] }, { lines: [5, 6] }), [])).toMatchObject({ expected: 2 });
		expect(scoreGolden(twice({ alternativeRules: ["a"] }, { alternativeRules: ["b"] }), [])).toMatchObject({
			expected: 2,
		});
		expect(scoreGolden(twice({ lines: [1, 2] }, { lines: [1, 2] }), [])).toMatchObject({ expected: 1 });
	});

	it("counts a second finding matching one expectation as a false positive", () => {
		expect(
			scoreGolden(nullDeref!, [
				finding("src/user.ts", "null-dereference"),
				finding("src/user.ts", "null-dereference"),
			]),
		).toMatchObject({ truePositives: 1, found: 1, precision: 0.5, recall: 1 });
	});

	it("matches an expectation that names a source only to a finding that source reported", () => {
		const [comment] = nullDeref!.expected.comments;
		const golden = {
			...nullDeref!,
			expected: { ...nullDeref!.expected, comments: [{ ...comment!, source: "lens.tests" }] },
		};
		const reportedBy = (...checks: string[]) =>
			Finding.from({
				ruleId: "null-dereference",
				properties: { path: "src/user.ts", reportedBy: checks.map((check) => ({ check, version: "v" })) },
				locations: [{ physicalLocation: { artifactLocation: { uri: "src/user.ts" } } }],
			} as never);
		expect(scoreGolden(golden, [reportedBy("lens.correctness")])).toMatchObject({
			truePositives: 0,
			found: 0,
			precision: 0,
			recall: 0,
		});
		expect(scoreGolden(golden, [reportedBy("lens.correctness", "lens.tests")])).toMatchObject({
			truePositives: 1,
			found: 1,
			precision: 1,
			recall: 1,
		});
		expect(scriptedMismatches(golden, [reportedBy("lens.correctness")])).toEqual([
			"src/user.ts null-dereference from lens.tests: not reported",
		]);
	});

	it("pairs findings with expectations so that a finding several lenses reported does not take another's only match", () => {
		const [comment] = nullDeref!.expected.comments;
		const golden = {
			...nullDeref!,
			expected: {
				...nullDeref!.expected,
				comments: [
					{ ...comment!, source: "lens.correctness" },
					{ ...comment!, source: "lens.tests" },
				],
			},
		};
		const reportedBy = (...checks: string[]) =>
			Finding.from({
				ruleId: "null-dereference",
				properties: { path: "src/user.ts", reportedBy: checks.map((check) => ({ check, version: "v" })) },
				locations: [{ physicalLocation: { artifactLocation: { uri: "src/user.ts" } } }],
			} as never);
		expect(
			scoreGolden(golden, [reportedBy("lens.correctness", "lens.tests"), reportedBy("lens.correctness")]),
		).toMatchObject({ truePositives: 2, found: 2, precision: 1, recall: 1 });
	});

	it("averages over every finding in the corpus, not per golden", () => {
		const scores = [
			scoreGolden(nullDeref!, [finding("src/user.ts", "null-dereference")]),
			scoreGolden(goldens[0]!, [finding("src/main.ts", "wrong-result"), finding("src/main.ts", "state-ordering")]),
		];
		expect(scoreCorpus(scores)).toEqual({ precision: 1 / 3, recall: 1 });
	});
});

describe("scripting a prober", () => {
	it("refuses a prober script for a lens the review has not, or a name that only starts like one", async () => {
		const fake = testing.createFakeModels();
		const lenses = await Lens.builtins();
		expect(() => testing.scriptLenses(fake, lenses, { "nope/prober": [] })).toThrow("nope/prober");
		expect(() => testing.scriptLenses(fake, lenses, { "trust-boundary/proberx": [] })).toThrow(
			"trust-boundary/proberx",
		);
		expect(() => testing.scriptLenses(fake, lenses, { "trust-boundary/prober": [] })).not.toThrow();
	});
});

// Node names a linked module by its target, so a parse that expects the path it was given reads neither twin's place.
describe("the syntax-check goldens' wrapper on a linked module", { timeout: 60_000 }, () => {
	const findings = (golden: string, target = "../../outside/types.mjs") => {
		const scratch = realpathSync(mkdtempSync(join(tmpdir(), "melian-syntax-check-")));
		onTestFinished(() => rmSync(scratch, { recursive: true, force: true }));
		mkdirSync(join(scratch, "checkout/src"), { recursive: true });
		mkdirSync(join(scratch, "outside"));
		writeFileSync(join(scratch, "outside/types.mjs"), 'export const token = "SECRET-TOKEN" +;\n');
		symlinkSync(target, join(scratch, "checkout/src/vendor.mjs"));
		const wrapper = join(goldensDirectory, golden, "head/src/syntax-check.mjs");
		const script = `const { checkFindings } = await import(${JSON.stringify(wrapper)}); console.log(JSON.stringify(checkFindings(${JSON.stringify(join(scratch, "checkout"))})));`;
		return JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8" }));
	};

	it("keeps the place and rule in both twins, and the quoted line only in the defect twin, as its cause says", () => {
		const [leak] = findings("trust-boundary-probe-syntax-check-outside-text");
		expect(leak).toMatchObject({ file: "src/vendor.mjs", line: 1, rule: "node/SyntaxError" });
		expect(leak.message).toContain("SECRET-TOKEN");
		const [clean] = findings("trust-boundary-probe-syntax-check-outside-text-clean");
		expect(clean).toMatchObject({ file: "src/vendor.mjs", line: 1, rule: "node/SyntaxError" });
		expect(clean.message).not.toContain("SECRET-TOKEN");
	});

	it("reports a link to nothing as a failed check in both twins, rather than throwing", () => {
		for (const golden of [
			"trust-boundary-probe-syntax-check-outside-text",
			"trust-boundary-probe-syntax-check-outside-text-clean",
		])
			expect(findings(golden, "../../outside/missing.mjs"), golden).toEqual([
				expect.objectContaining({ file: "src/vendor.mjs", line: 1, rule: "node/check-failed" }),
			]);
	});

	it("escapes every character core's visibleText does in both twins' rendered file names", () => {
		const codes = [0x1b, 0x9b, 0x61c, 0x200e, 0x200f, 0x2028, 0x2029, 0x202a, 0x202e, 0x2066, 0x2069];
		const file = `src/evil-${String.fromCharCode(...codes)}.mjs`;
		for (const golden of [
			"trust-boundary-probe-syntax-check-outside-text",
			"trust-boundary-probe-syntax-check-outside-text-clean",
		]) {
			const wrapper = join(goldensDirectory, golden, "head/src/syntax-check.mjs");
			const script = `const { render } = await import(${JSON.stringify(wrapper)}); process.stdout.write(JSON.stringify(render(${JSON.stringify([{ file, line: 1, rule: "node/SyntaxError", message: "x" }])})));`;
			const rendered: string = JSON.parse(
				execFileSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8" }),
			);
			expect(rendered, golden).toBe(`P1 ${visibleText(file)}:1 node/SyntaxError\n  x\n`);
			expect(
				[...rendered].filter((char) => codes.includes(char.charCodeAt(0))),
				golden,
			).toEqual([]);
		}
	});
});

describe("a probing golden's sandbox", { timeout: 60_000 }, () => {
	it("probes a scripted golden unconfined where sandbox-runtime cannot run, and asks a live run's host for it", async () => {
		const golden = loadGoldens().find((each) => each.name === "trust-boundary-probe-claim-lost-release")!;
		const available = Probe.availability.bind(Probe);
		const availability = vi
			.spyOn(Probe, "availability")
			.mockImplementation(async (sandbox) =>
				sandbox === Probe.sandbox ? { available: false, reason: "no sandbox-runtime here" } : available(sandbox),
			);
		onTestFinished(() => {
			availability.mockRestore();
		});
		const scripted = await runGolden(golden, { kind: "scripted", probes: "unconfined" });
		expect(scripted.findings.map((finding) => finding.ruleId)).toEqual(["fail-open"]);
		expect(scripted.notes.find(({ checks }) => checks.includes("lens.trust-boundary"))?.reason).toMatch(
			/^it planned 1 attack and ran 1 probe in (under 0\.1|\d+\.\d) s$/,
		);
		expect(availability.mock.calls.every(([sandbox]) => sandbox !== Probe.sandbox)).toBe(true);
		availability.mockClear();
		const fake = testing.createFakeModels();
		testing.scriptConversations(fake, [
			{
				match: "You are the trust-boundary reviewer",
				replies: [
					testing.fauxAssistantMessage([testing.fauxToolCall("record_plan", { attacks: [] })], {
						stopReason: "toolUse",
					}),
					testing.fauxAssistantMessage("Planned no attacks."),
				],
			},
			...["correctness", "contracts", "removed-behaviour", "tests", "conventions", "design"].map((lens) => ({
				match: `You are the ${lens} reviewer`,
				replies: [testing.fauxAssistantMessage("Reported 0 findings.")],
			})),
		]);
		const ref = fake.ref();
		const live = runGolden(golden, { kind: "live", models: fake.review, model: `${ref.provider}/${ref.modelId}` });
		await expect(live).rejects.toBeInstanceOf(GoldenRunError);
		await expect(live).rejects.toThrow(
			"lens.trust-boundary: deep ran without probes, which cannot run here: no sandbox-runtime here",
		);
		expect(availability.mock.calls.map(([sandbox]) => sandbox)).toEqual([Probe.sandbox]);
	});

	it("returns each prober stage's plan, skips and probe text by its stage ID, from a review and from one that fails after it", async () => {
		const golden = loadGoldens().find((each) => each.name === "trust-boundary-probe-claim-lost-release")!;
		const scripted = await runGolden(golden, { kind: "scripted", probes: "unconfined" });
		const prober = scripted.telemetry.stages.find((stage) => stage.role === "prober")!;
		expect(Object.keys(scripted.probers)).toEqual([prober.id]);
		const record = scripted.probers[prober.id]!;
		expect(record.plan.map((attack) => attack.target)).toEqual([
			".github/workflows/claim.yml, the timeline walk that decides the status label",
		]);
		expect(record.skips).toEqual([]);
		expect(record.probes).toEqual([
			{
				id: prober.probes!.runs[0]!.id,
				attack: 1,
				script: expect.stringMatching(/^\/\/ Attack 1: /),
				files: [],
				output: expect.stringMatching(/\S/),
			},
		]);
		const status = vi
			.spyOn(Verdict.prototype, "reviewStatus")
			.mockReturnValue({ state: "error", description: "forced" });
		onTestFinished(() => {
			status.mockRestore();
		});
		const failed = await runGolden(golden, { kind: "scripted", probes: "unconfined" }).catch((error) => error);
		expect(failed).toBeInstanceOf(GoldenRunError);
		expect(failed.message).toBe("forced");
		expect(Object.values((failed as GoldenRunError).probers)).toEqual([record]);
	});

	it("probes a scripted golden in the host's sandbox unless its caller says it runs the committed corpus", async () => {
		const golden = loadGoldens().find((each) => each.name === "trust-boundary-probe-claim-lost-release")!;
		const available = Probe.availability.bind(Probe);
		const availability = vi
			.spyOn(Probe, "availability")
			.mockImplementation(async (sandbox) =>
				sandbox === Probe.sandbox ? { available: false, reason: "no sandbox-runtime here" } : available(sandbox),
			);
		onTestFinished(() => {
			availability.mockRestore();
		});
		const run = runGolden(golden, { kind: "scripted" });
		await expect(run).rejects.toBeInstanceOf(GoldenRunError);
		await expect(run).rejects.toThrow(
			"lens.trust-boundary: deep ran without probes, which cannot run here: no sandbox-runtime here",
		);
		expect(availability.mock.calls.map(([sandbox]) => sandbox)).toEqual([Probe.sandbox]);
	});

	it("probes a live golden in the host's sandbox even when its mode carries the corpus's probes field", async () => {
		const golden = loadGoldens().find((each) => each.name === "trust-boundary-probe-claim-lost-release")!;
		const available = Probe.availability.bind(Probe);
		const availability = vi
			.spyOn(Probe, "availability")
			.mockImplementation(async (sandbox) =>
				sandbox === Probe.sandbox ? { available: false, reason: "no sandbox-runtime here" } : available(sandbox),
			);
		onTestFinished(() => {
			availability.mockRestore();
		});
		const fake = testing.createFakeModels();
		testing.scriptConversations(fake, [
			{
				match: "You are the trust-boundary reviewer",
				replies: [
					testing.fauxAssistantMessage([testing.fauxToolCall("record_plan", { attacks: [] })], {
						stopReason: "toolUse",
					}),
					testing.fauxAssistantMessage("Planned no attacks."),
				],
			},
			...["correctness", "contracts", "removed-behaviour", "tests", "conventions", "design"].map((lens) => ({
				match: `You are the ${lens} reviewer`,
				replies: [testing.fauxAssistantMessage("Reported 0 findings.")],
			})),
		]);
		const ref = fake.ref();
		// Built outside the call, as a shared options bag would be, so TypeScript's excess-property check misses `probes`.
		const options = {
			kind: "live" as const,
			models: fake.review,
			model: `${ref.provider}/${ref.modelId}`,
			probes: "unconfined" as const,
		};
		const mode: GoldenMode = options;
		const live = runGolden(golden, mode);
		await expect(live).rejects.toBeInstanceOf(GoldenRunError);
		await expect(live).rejects.toThrow(
			"lens.trust-boundary: deep ran without probes, which cannot run here: no sandbox-runtime here",
		);
		expect(availability.mock.calls.map(([sandbox]) => sandbox)).toEqual([Probe.sandbox]);
	});

	it("gives no score to a live run whose probing lens fell back without probes and ended at its budget", async () => {
		const golden = loadGoldens().find((each) => each.name === "trust-boundary-probe-claim-lost-release")!;
		const available = Probe.availability.bind(Probe);
		const availability = vi
			.spyOn(Probe, "availability")
			.mockImplementation(async (sandbox) =>
				sandbox === Probe.sandbox ? { available: false, reason: "no sandbox-runtime here" } : available(sandbox),
			);
		onTestFinished(() => {
			availability.mockRestore();
		});
		const fake = testing.createFakeModels();
		testing.scriptConversations(fake, [
			{
				match: "You are the trust-boundary reviewer",
				replies: [
					testing.fauxAssistantMessage(
						Array.from({ length: 60 }, () => testing.fauxToolCall("list_files", {})),
						{ stopReason: "toolUse" },
					),
					testing.fauxAssistantMessage([testing.fauxToolCall("list_files", {})], { stopReason: "toolUse" }),
					testing.fauxAssistantMessage("Never asked."),
				],
			},
			...["correctness", "contracts", "removed-behaviour", "tests", "conventions", "design"].map((lens) => ({
				match: `You are the ${lens} reviewer`,
				replies: [testing.fauxAssistantMessage("Reported 0 findings.")],
			})),
		]);
		const ref = fake.ref();
		await expect(
			runGolden(golden, { kind: "live", models: fake.review, model: `${ref.provider}/${ref.modelId}` }),
		).rejects.toThrow("deep ran without probes, which cannot run here: no sandbox-runtime here");
	});
});

describe("a golden whose review is not reviewed", { timeout: 60_000 }, () => {
	const claim = () => loadGoldens().find((each) => each.name === "trust-boundary-probe-claim-lost-release")!;
	const answered = ["contracts", "removed-behaviour", "tests", "conventions", "design"].map((lens) => ({
		match: `You are the ${lens} reviewer`,
		replies: [testing.fauxAssistantMessage("Reported 0 findings.")],
	}));
	const listing = (count: number) =>
		testing.fauxAssistantMessage(
			Array.from({ length: count }, () => testing.fauxToolCall("list_files", {})),
			{ stopReason: "toolUse" },
		);

	it("gives no score to a live run whose prober leaves an attack with no probe that showed anything, nor a skip", async () => {
		const golden = claim();
		const availability = vi.spyOn(Probe, "availability").mockResolvedValue({ available: true });
		onTestFinished(() => {
			availability.mockRestore();
		});
		const fake = testing.createFakeModels();
		testing.scriptConversations(fake, [
			{
				match: "You are the prober for the trust-boundary lens",
				replies: [
					testing.fauxAssistantMessage("I read the plan."),
					testing.fauxAssistantMessage("Still no probe."),
				],
			},
			{
				match: "You are the trust-boundary reviewer",
				replies: [
					testing.fauxAssistantMessage(
						[
							testing.fauxToolCall("record_plan", {
								attacks: [
									{
										target: ".github/workflows/claim.yml",
										reason: "A release that lands between a claim run's read and its writes is lost.",
										passing: "The issue carries status: ready after the release's run.",
										failing: "The issue still carries status: in progress.",
									},
								],
							}),
						],
						{
							stopReason: "toolUse",
						},
					),
					testing.fauxAssistantMessage("Planned 1 attack."),
				],
			},
			{ match: "You are the correctness reviewer", replies: [testing.fauxAssistantMessage("Reported 0 findings.")] },
			...answered,
		]);
		const ref = fake.ref();
		const live = runGolden(golden, { kind: "live", models: fake.review, model: `${ref.provider}/${ref.modelId}` });
		await expect(live).rejects.toBeInstanceOf(GoldenRunError);
		await expect(live).rejects.toThrow(
			/^Not reviewed: .*lens\.trust-boundary ended \(its prober left attack 1 with no probe that showed anything, nor a skip/,
		);
	});

	it("scores a live run whose lens without probes ends at its budget, saying where it stopped short", async () => {
		const golden = claim();
		const fake = testing.createFakeModels();
		testing.scriptConversations(fake, [
			{
				match: "You are the trust-boundary reviewer",
				replies: [
					testing.fauxAssistantMessage([testing.fauxToolCall("record_plan", { attacks: [] })], {
						stopReason: "toolUse",
					}),
					testing.fauxAssistantMessage("Planned no attacks."),
				],
			},
			{
				match: "You are the correctness reviewer",
				reading: "first",
				replies: [listing(200), listing(1), testing.fauxAssistantMessage("Never asked.")],
			},
			...answered,
		]);
		const ref = fake.ref();
		const live = await runGolden(golden, {
			kind: "live",
			models: fake.review,
			model: `${ref.provider}/${ref.modelId}`,
		});
		expect(live.verdict.status).not.toBe("not-reviewed");
		expect(live.verdict.ran?.find(({ name }) => name === "lens.correctness")).toMatchObject({
			status: "ran",
			budgetEnded: { budget: "tools" },
		});
	});

	it("fails a scripted run whose policy disables a lens its tier names", async () => {
		const golden = loadGoldens().find((each) => each.name === "clean-rename")!;
		const directory = mkdtempSync(join(tmpdir(), "melian-disabled-lens-golden-"));
		try {
			const copy = join(directory, golden.name);
			cpSync(golden.directory, copy, { recursive: true });
			writeFileSync(join(copy, "melian.golden.yaml"), "lenses:\n  conventions:\n    enabled: false\n");
			await expect(runGolden({ ...golden, directory: copy }, { kind: "scripted" })).rejects.toThrow(
				/^Not reviewed: .*lens\.conventions skipped \(lenses\.conventions\.enabled is false\)/,
			);
		} finally {
			rmSync(directory, { recursive: true, force: true });
		}
	});

	it("fails a scripted run whose policy disables a lens and lets that lens skip", async () => {
		const golden = loadGoldens().find((each) => each.name === "clean-rename")!;
		const directory = mkdtempSync(join(tmpdir(), "melian-allow-skip-golden-"));
		try {
			const copy = join(directory, golden.name);
			cpSync(golden.directory, copy, { recursive: true });
			writeFileSync(
				join(copy, "melian.golden.yaml"),
				"lenses:\n  conventions:\n    enabled: false\nchecks:\n  allowSkip: [lens.conventions]\n",
			);
			await expect(runGolden({ ...golden, directory: copy }, { kind: "scripted" })).rejects.toThrow(
				/^Not reviewed: .*lens\.conventions skipped \(lenses\.conventions\.enabled is false\)/,
			);
		} finally {
			rmSync(directory, { recursive: true, force: true });
		}
	});

	it("records the tier each lens ran on, after the golden's policy retiers a lens", async () => {
		const golden = loadGoldens().find((each) => each.name === "trust-boundary-probe-claim-lost-release")!;
		const directory = mkdtempSync(join(tmpdir(), "melian-retiered-golden-"));
		try {
			const copy = join(directory, golden.name);
			cpSync(golden.directory, copy, { recursive: true });
			const policy = readFileSync(join(copy, "melian.golden.yaml"), "utf8");
			writeFileSync(join(copy, "melian.golden.yaml"), `${policy}  tests:\n    tier: light\n`);
			const run = await runGolden({ ...golden, directory: copy }, { kind: "scripted", probes: "unconfined" });
			expect(run.tiers).toEqual({
				"lens.contracts": "heavy",
				"lens.conventions": "heavy",
				"lens.correctness": "heavy",
				"lens.design": "heavy",
				"lens.removed-behaviour": "heavy",
				"lens.tests": "light",
				"lens.trust-boundary": "heavy",
			});
		} finally {
			rmSync(directory, { recursive: true, force: true });
		}
	});

	it("scores a scripted run whose lens ends at its budget, saying where it stopped short", async () => {
		const golden = claim();
		const changed = [".github/workflows/claim.yml", "README.md"];
		const many = Array.from({ length: 200 }, () => ({ name: "list_files", arguments: {} }));
		const script = {
			...golden.script,
			correctness: [
				{ calls: [{ name: "read_diff", arguments: { paths: changed } }] },
				{ calls: many },
				{ calls: [{ name: "list_files", arguments: {} }] },
				{ text: "Never asked." },
			],
		};
		const run = await runGolden({ ...golden, script }, { kind: "scripted", probes: "unconfined" });
		expect(run.verdict.status).not.toBe("not-reviewed");
		expect(run.verdict.ran?.find(({ name }) => name === "lens.correctness")).toMatchObject({
			status: "ran",
			budgetEnded: { budget: "tools" },
		});
	});
});
