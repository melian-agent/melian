import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Changeset, defaultConfig, Lens, visibleText } from "@melian-agent/core";
import {
	backgroundContext as context,
	createMemoryStorage,
	JudgingFiles,
	MergeBaseFirstError,
	openReviewHarness,
	reviewChangeset,
} from "@melian-agent/pipeline";
import { createFakeModels, fauxAssistantMessage } from "@melian-agent/pipeline/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChecksDocument } from "../src/checks.ts";
import { MutationEnumeration } from "../src/mutation-enumeration.ts";
import { commit, createRepository, gitIn, removeRepository, writeFiles } from "./fixtures/repo.ts";

const files = {
	"src/a.ts": "export const a = (n: number) => n;\n",
	"docs/design.md": "# Design\n\n[Trust](design/trust.md)\n",
	"docs/design/trust.md": "# Trust\n",
	"docs/decisions/one.md": "# One\n",
	"AGENTS.md": "@docs/guidelines/core.md\n",
	"docs/guidelines/core.md": "Core.\n",
	"src/CLAUDE.md": "Source.\n",
	".melian/standards/style.md": "Style.\n",
	"stryker.config.json": "{}\n",
	"enola/constraints/layers.yaml": "rules: []\n",
	"lib/AGENTS.md": "Library.\n",
	"package.json": "{}\n",
};

let repo: string;

beforeEach(() => {
	repo = createRepository();
	commit(repo, files);
});

afterEach(() => removeRepository(repo));

// An earlier branch writes `text` to `path`, or deletes it, and puts it back; main merges it, and the change grows from between.
function grown(path: string, text: string | null): string {
	gitIn(repo, "checkout", "--quiet", "-b", "earlier");
	const between = text === null ? commit(repo, {}, [path]) : commit(repo, { [path]: text });
	const before = (files as Record<string, string>)[path];
	commit(repo, before === undefined ? {} : { [path]: before }, before === undefined ? [path] : []);
	gitIn(repo, "checkout", "--quiet", "main");
	gitIn(repo, "merge", "--quiet", "--no-ff", "--no-edit", "earlier");
	gitIn(repo, "checkout", "--quiet", "-b", "feature", between);
	commit(repo, { "src/a.ts": "export const a = (n: number) => n > 0;\n" });
	return gitIn(repo, "rev-parse", "main");
}
const change = () => Changeset.resolve(repo, "main...feature");
async function stopped() {
	return await new JudgingFiles(await change()).requireHeld().then(
		() => "goes on",
		(error: unknown) => {
			expect(error).toBeInstanceOf(MergeBaseFirstError);
			return (error as MergeBaseFirstError).files;
		},
	);
}

describe("the files a review is judged by at its merge base", { timeout: 60_000 }, () => {
	it.each([
		...Object.keys(files).filter((path) => path !== "src/a.ts"),
		"docs/decisions/two.md",
		"src/AGENTS.md",
		".melian/standards/more.md",
		".melian/lenses/own/LENS.md",
		"melian.yaml",
		"biome.json",
		"tsconfig.json",
		"lib/tsconfig.test.json",
	])("hold %s, by the reader that reads it", async (path) => {
		grown(path, "Another text.\n");
		expect(await stopped()).toEqual([path]);
	});

	it.each([
		"docs/design.md",
		"docs/decisions/one.md",
		"AGENTS.md",
		"docs/guidelines/core.md",
		".melian/standards/style.md",
		"stryker.config.json",
		"enola/constraints/layers.yaml",
	])("hold %s where the merge base lacks it", async (path) => {
		grown(path, null);
		expect(await stopped()).toContain(path);
	});

	it.each(["src/a.ts", "docs/notes.md", "docs/design/unlinked.md", ".gitignore"])(
		"leave out %s, which says nothing of how a change is judged",
		async (path) => {
			grown(path, "Another text.\n");
			expect(await stopped()).toBe("goes on");
		},
	);

	it("hold an import that .gitignore has refused, and the .gitignore", async () => {
		const ignoring = "docs/guidelines/core.md\n";
		grown(".gitignore", ignoring);
		expect(await stopped()).toEqual([".gitignore"]);
		gitIn(repo, "checkout", "--quiet", "main");
		gitIn(repo, "checkout", "--quiet", "-b", "second");
		writeFiles(repo, {
			".gitignore": ignoring,
			"docs/guidelines/core.md": "Another text.\n",
			"docs/notes.md": "Notes.\n",
		});
		gitIn(repo, "add", "--all", "--force");
		gitIn(repo, "commit", "--quiet", "-m", "both");
		const both = gitIn(repo, "rev-parse", "HEAD");
		commit(repo, { "docs/guidelines/core.md": files["docs/guidelines/core.md"] }, [".gitignore", "docs/notes.md"]);
		gitIn(repo, "checkout", "--quiet", "main");
		gitIn(repo, "merge", "--quiet", "--no-ff", "--no-edit", "second");
		gitIn(repo, "checkout", "--quiet", "-B", "feature", both);
		commit(repo, { "src/a.ts": "changed\n" });
		expect(await stopped()).toEqual([".gitignore", "docs/guidelines/core.md"]);
	});

	it("hold a .gitignore in a folder that has refused an import, and none for an import refused by its name", async () => {
		grown("docs/.gitignore", "guidelines/core.md\n");
		expect(await stopped()).toEqual(["docs/.gitignore"]);
		gitIn(repo, "checkout", "--quiet", "main");
		commit(repo, { "AGENTS.md": "@melian.secrets.yaml\n" });
		gitIn(repo, "branch", "--quiet", "--delete", "--force", "earlier", "feature");
		grown("docs/.gitignore", "other.md\n");
		expect(await stopped()).toBe("goes on");
	});

	describe("that a team adds to the policy notice", () => {
		const adds = (...globs: string[]) =>
			`guardrails:\n  policy-change-review:\n    files: ${JSON.stringify(globs)}\n`;
		const tools = (text: string) => ({
			"tools/strict.json": text,
			"tools/free.json": text,
			"other/strict.json": text,
			"tools/deep/strict.json": text,
			"tools/nest/strict.json": text,
			"tools/none/strict.json": text,
			"toolshed/strict.json": text,
		});
		// The base branch comes to `now` while the earlier branch, which changes each tool file and puts it back, is open.
		async function under(before: Record<string, string>, now: Record<string, string>) {
			commit(repo, { ...tools("{}\n"), ...before });
			gitIn(repo, "checkout", "--quiet", "-b", "earlier");
			const between = commit(repo, tools("1\n"));
			commit(repo, tools("{}\n"));
			gitIn(repo, "checkout", "--quiet", "main");
			commit(repo, now);
			gitIn(repo, "merge", "--quiet", "--no-ff", "--no-edit", "earlier");
			gitIn(repo, "checkout", "--quiet", "-b", "feature", between);
			commit(repo, { "src/a.ts": "changed\n" });
			return await stopped();
		}

		it("are held by its globs", async () => {
			expect(await under({ "melian.yaml": adds("tools/*", "!tools/free.json") }, {})).toEqual(["tools/strict.json"]);
		});

		it("are held by the policy of their nearest folder", async () => {
			const none = adds("none");
			const strict = adds("strict.json");
			expect(await under({ "melian.yaml": none, "tools/melian.yaml": strict }, {})).toEqual(["tools/strict.json"]);
			gitIn(repo, "checkout", "--quiet", "main");
			gitIn(repo, "branch", "--quiet", "--delete", "--force", "earlier", "feature");
			// Git lists one of these folders before the policy above it, and the other after.
			const deep = { "tools/melian.yaml": none, "tools/deep/melian.yaml": strict, "tools/nest/melian.yaml": strict };
			expect(await under(deep, {})).toEqual(["tools/deep/strict.json", "tools/nest/strict.json"]);
		});

		it("are held by the policy of a folder above theirs, and not of one with a longer name", async () => {
			const policy = { "tools/melian.yaml": adds("**/strict.json") };
			expect(await under(policy, {})).toEqual(
				["deep", "nest", "none"].map((each) => `tools/${each}/strict.json`).concat("tools/strict.json"),
			);
		});

		it("stop the review where a policy cannot be read", async () => {
			commit(repo, { "tools/melian.yaml/README.md": "A folder.\n" });
			gitIn(repo, "checkout", "--quiet", "-b", "earlier");
			const between = commit(repo, tools("1\n"));
			commit(repo, tools("2\n"));
			gitIn(repo, "checkout", "--quiet", "main");
			gitIn(repo, "merge", "--quiet", "--no-ff", "--no-edit", "earlier");
			gitIn(repo, "checkout", "--quiet", "-b", "feature", between);
			commit(repo, { "src/a.ts": "changed\n" });
			await expect(new JudgingFiles(await change()).requireHeld()).rejects.toMatchObject({
				name: "ConfigError",
				code: "unreadable",
			});
		});

		it("are held by the base branch's policy now, not the merge base's", async () => {
			const before = { "melian.yaml": adds("tools/free.json") };
			expect(await under(before, { "melian.yaml": adds("tools/strict.json") })).toEqual([
				"melian.yaml",
				"tools/strict.json",
			]);
		});

		it("read each policy file once, however many folders changed", async () => {
			commit(repo, { "melian.yaml": adds("tools/strict.json"), "tools/melian.yaml": adds("none") });
			const deep = (text: string) =>
				Object.fromEntries(Array.from({ length: 40 }, (_, n) => [`src/f${n}/x.ts`, text]));
			gitIn(repo, "checkout", "--quiet", "-b", "earlier");
			const between = commit(repo, deep("1\n"));
			commit(repo, deep("2\n"));
			gitIn(repo, "checkout", "--quiet", "main");
			gitIn(repo, "merge", "--quiet", "--no-ff", "--no-edit", "earlier");
			gitIn(repo, "checkout", "--quiet", "-b", "feature", between);
			commit(repo, { "src/a.ts": "changed\n" });
			const bin = join(repo, ".git", "bin");
			const log = join(repo, ".git", "asked");
			mkdirSync(bin);
			const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
			writeFileSync(join(bin, "git"), `#!/bin/sh\necho x >> '${log}'\nexec '${real}' "$@"\n`, { mode: 0o755 });
			const judging = new JudgingFiles(await change());
			vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
			await judging.requireHeld();
			expect(readFileSync(log, "utf8").split("\n").length).toBeLessThan(60);
		});
	});

	it.each([
		["too large to read", "# Design\n".repeat(40_000)],
		["too long to read", "\n".repeat(20_001)],
	])("hold docs/design.md alone where the merge base's is %s, and say to merge", async (_, text) => {
		grown("docs/design.md", text);
		expect(await stopped()).toEqual(["docs/design.md"]);
	});

	it("say what to merge, and five of the files at most", async () => {
		const commit = grown("docs/decisions/one.md", "Another text.\n");
		const { revision } = await change();
		await expect(new JudgingFiles(await change()).requireHeld()).rejects.toMatchObject({
			code: "mergeBaseFirst",
			commit,
			message: `this change starts from ${revision.base.slice(0, 12)}, a commit the base branch never was at, and the base branch never held these files, which say how a change is judged, as they are there: docs/decisions/one.md. Merge the base branch into the change, then review it again: git fetch, then git merge ${commit}`,
		});
		const named = (count: number) =>
			new MergeBaseFirstError(
				"b".repeat(40),
				commit,
				Array.from({ length: count }, (_, index) => `f${index}`),
			).message;
		expect(named(5)).toContain(": f0, f1, f2, f3, f4. Merge");
		expect(named(6)).toContain(": f0, f1, f2, f3, f4, 1 more. Merge");
		const hostile = new MergeBaseFirstError("b".repeat(40), commit, ["docs/\u009b\u202ex.md"]);
		expect(hostile.message).toContain(visibleText("docs/\u009b\u202ex.md"));
		expect(hostile.message).not.toMatch(/[\u009b\u202e]/u);
		expect(hostile.files).toEqual(["docs/\u009b\u202ex.md"]);
	});

	it("stop a review before it runs a check or asks a model, until the change merges its base", async () => {
		grown("docs/decisions/one.md", "Another text.\n");
		const fake = createFakeModels({ models: [{ id: "heavy" }] });
		const asked = vi.fn(() => fauxAssistantMessage("No findings."));
		fake.provider.setResponses([asked, asked, asked]);
		const { provider, modelId } = fake.ref("heavy");
		const own = await openReviewHarness(createMemoryStorage(), fake.review, { checkout: repo, environment: {} });
		const review = async () =>
			reviewChangeset({
				harness: own,
				changeset: await change(),
				config: {
					...defaultConfig,
					tiers: { full: ["guardrails", "lens.correctness"] },
					models: { heavy: { model: `${provider}/${modelId}` } },
				},
				lenses: (await Lens.builtins()).filter(({ name }) => name === "correctness"),
				standards: [],
				models: fake.review,
				policy: { kind: "worktree" },
			});
		// A finished task leaves the harness's own list, so this reads what each run of the checks stored.
		const checksRun = async () => {
			const root = await own.harness.root(context);
			return Object.keys((await own.harness.snapshot(ChecksDocument, root.id, context))?.runs ?? {});
		};
		try {
			await expect(review()).rejects.toMatchObject({ code: "mergeBaseFirst" });
			expect(await checksRun()).toEqual([]);
			expect(asked).not.toHaveBeenCalled();
			gitIn(repo, "merge", "--quiet", "--no-edit", "main");
			const { verdict } = await review();
			expect(await checksRun()).toHaveLength(1);
			expect(verdict.ran!.map(({ name }) => name)).toEqual(["guardrails", "lens.correctness"]);
			expect(asked).toHaveBeenCalled();
		} finally {
			await own.close(context);
		}
	});

	it("leave out Stryker's for a listing of a range's mutants, which reads the named base", {
		tags: ["needs-own-packages"],
	}, async () => {
		grown("stryker.config.json", '{ "mutator": { "excludedMutations": ["EqualityOperator"] } }\n');
		const { mutants } = (await (await MutationEnumeration.open(repo, "main...feature")).list({ all: true })).toJSON();
		const statuses = mutants
			.filter(({ mutatorName }) => mutatorName === "EqualityOperator")
			.map(({ status }) => status);
		expect(new Set(statuses)).toEqual(new Set(["generated"]));
	});
});
