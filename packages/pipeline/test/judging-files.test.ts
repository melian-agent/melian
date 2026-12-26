import { Changeset, defaultConfig, Lens, type MelianConfig, type RepositorySource } from "@melian-agent/core";
import {
	backgroundContext as context,
	createMemoryStorage,
	createReviewRegistry,
	JudgingFiles,
	MergeBaseFirstError,
	openHarness,
	reviewChangeset,
} from "@melian-agent/pipeline";
import { createFakeModels } from "@melian-agent/pipeline/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MutationEnumeration } from "../src/mutation-enumeration.ts";
import { commit, createRepository, gitIn, removeRepository } from "./fixtures/repo.ts";

const worktree: RepositorySource = { kind: "worktree" };
const enola: MelianConfig = {
	...defaultConfig,
	static: { ...defaultConfig.static, enola: { ...defaultConfig.static.enola, enabled: true } },
};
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
let lenses: Lens[];

beforeEach(async () => {
	repo = createRepository();
	commit(repo, files);
	lenses = await Lens.builtins();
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
async function stopped(
	review: { config?: MelianConfig; policy?: RepositorySource | undefined; lenses?: readonly Lens[] } = {},
) {
	const judging = new JudgingFiles(await change(), {
		config: enola,
		policy: worktree,
		lenses,
		...review,
	});
	return await judging.requireHeld().then(
		() => "goes on",
		(error: unknown) => {
			expect(error).toBeInstanceOf(MergeBaseFirstError);
			return (error as MergeBaseFirstError).files;
		},
	);
}

describe("the files a review is judged by at its merge base", { timeout: 60_000 }, () => {
	it.each([
		...Object.keys(files).filter((path) => !["src/a.ts", "lib/AGENTS.md", "package.json"].includes(path)),
		"docs/decisions/two.md",
		"src/AGENTS.md",
		".melian/standards/more.md",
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

	it.each(["src/a.ts", "lib/AGENTS.md", "package.json", "docs/notes.md", "docs/design/unlinked.md"])(
		"leave out %s, which nothing reads there to judge this change",
		async (path) => {
			grown(path, "Another text.\n");
			expect(await stopped()).toBe("goes on");
		},
	);

	it("hold Stryker's configuration only for a review with a lens that lists mutants", async () => {
		grown("stryker.config.json", '{ "mutator": {} }\n');
		expect(await stopped({ lenses: lenses.filter(({ name }) => name === "tests") })).toEqual(["stryker.config.json"]);
		expect(await stopped({ lenses: lenses.filter(({ name }) => name !== "tests") })).toBe("goes on");
	});

	it("hold Enola's rules only where it is on and reads them there", async () => {
		const commit = grown("enola/constraints/layers.yaml", "rules: [{ id: core }]\n");
		const path = ["enola/constraints/layers.yaml"];
		expect(await stopped()).toEqual(path);
		expect(await stopped({ policy: undefined })).toEqual(path);
		expect(await stopped({ config: defaultConfig })).toBe("goes on");
		expect(await stopped({ policy: { kind: "revision", commit } })).toBe("goes on");
	});

	it("say what to merge, and five of the files at most", async () => {
		const commit = grown("docs/decisions/one.md", "Another text.\n");
		const { revision } = await change();
		await expect(
			new JudgingFiles(await change(), { config: defaultConfig, policy: worktree, lenses }).requireHeld(),
		).rejects.toMatchObject({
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
	});

	it("stop a review before it runs a check or asks a model, until the change merges its base", async () => {
		grown("docs/decisions/one.md", "Another text.\n");
		const fake = createFakeModels({ models: [{ id: "heavy" }] });
		const asked: unknown[] = [];
		fake.provider.setResponses([
			(...request) => {
				asked.push(request);
				throw new Error("no model is asked");
			},
		]);
		const harness = await openHarness(createMemoryStorage(), {
			models: fake.models,
			registry: createReviewRegistry(),
		});
		const review = async () =>
			reviewChangeset({
				harness,
				changeset: await change(),
				config: { ...defaultConfig, tiers: { full: [] } },
				lenses: [],
				standards: [],
				models: fake.review,
				checks: [],
			});
		try {
			await expect(review()).rejects.toMatchObject({ code: "mergeBaseFirst" });
			expect((await harness.inspect(context)).tasks).toEqual([]);
			expect(asked).toEqual([]);
			gitIn(repo, "merge", "--quiet", "--no-edit", "main");
			expect((await review()).verdict.status).toBe("passed");
		} finally {
			await harness.close(context);
		}
	});

	it("leave out Stryker's for a listing of a range's mutants, which reads the named base", async () => {
		grown("stryker.config.json", '{ "mutator": { "excludedMutations": ["EqualityOperator"] } }\n');
		const { mutants } = (await (await MutationEnumeration.open(repo, "main...feature")).list({ all: true })).toJSON();
		const statuses = mutants
			.filter(({ mutatorName }) => mutatorName === "EqualityOperator")
			.map(({ status }) => status);
		expect(new Set(statuses)).toEqual(new Set(["generated"]));
	});
});
