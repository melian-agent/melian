import { join } from "node:path";
import { Changeset, Lens, Standards } from "@melian-agent/core";
import {
	CoverageWriter,
	backgroundContext as context,
	FilePolicies,
	openReviewHarness,
	openSqliteStorage,
	TreePairs,
} from "@melian-agent/pipeline";
import { createFakeModels } from "@melian-agent/pipeline/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commit, createRepository, gitIn, removeRepository } from "../../pipeline/test/fixtures/repo.ts";
import type { Io } from "../src/commands.ts";
import { main } from "../src/main.ts";
import * as repository from "../src/repository.ts";

let repo: string;
let path: string;
let io: Io & { stdout: ReturnType<typeof vi.fn<(text: string) => void>> };

beforeEach(() => {
	repo = createRepository();
	commit(repo, {
		"melian.yaml":
			"tiers:\n  full: [lens.correctness]\nmodels:\n  medium: { model: fake/medium }\n  heavy: { model: fake/heavy }\n",
		"a.ts": "a\n",
		"b.ts": "b\n",
	});
	gitIn(repo, "checkout", "--quiet", "-b", "feature");
	commit(repo, { "a.ts": "a2\n", "b.ts": "b2\n" });
	path = join(repo, "state.sqlite");
	io = {
		cwd: repo,
		env: { XDG_CONFIG_HOME: join(repo, "config"), PI_CODING_AGENT_DIR: join(repo, "pi") },
		color: false,
		stdout: vi.fn<(text: string) => void>(),
		stderr: vi.fn<(text: string) => void>(),
	};
	vi.spyOn(repository, "storagePath").mockResolvedValue(path);
});

afterEach(() => {
	vi.restoreAllMocks();
	removeRepository(repo);
});

const printed = () => io.stdout.mock.calls.map(([text]) => text).join("");

describe("melian coverage", { timeout: 60_000 }, () => {
	it("owes every file to every lens when nothing is stored", async () => {
		expect(await main(["coverage", "main...feature"], io)).toBe(0);

		expect(printed()).toBe("a.ts  correctness  owed: noRecord\nb.ts  correctness  owed: noRecord\n");
	});

	it("reads the rounds a store holds, and prints rows as JSON", async () => {
		const changeset = await Changeset.resolve(repo, "main...feature");
		const policy = { kind: "revision", commit: changeset.revision.base } as const;
		const policies = await FilePolicies.read({
			changeset,
			policy,
			lenses: await Lens.load(repo, policy, changeset.revision.paths()),
			tier: "full",
			standards: await Standards.load(repo, policy, changeset.revision.paths()),
			floor: "careful",
		});
		const fake = createFakeModels();
		const review = await openReviewHarness(await openSqliteStorage(path), fake.review);
		const root = await review.harness.root(context, { agent: { model: fake.ref() } });
		await root.commit(async (tx) => {
			const writer = new CoverageWriter(tx, root.id);
			await writer.begin("r1", {
				changeset: changeset.id,
				mergeBases: await changeset.mergeBases(),
				pairs: await TreePairs.ofChange(changeset),
			});
			await writer.stage("r1", "correctness", "a.ts", {
				level: "careful",
				digest: policies.digest("a.ts", "correctness")!.value,
				model: "fake/heavy",
			});
			await writer.promote("r1", [], undefined);
		}, context);
		await review.close(context);

		expect(await main(["coverage", "main...feature", "--json"], io)).toBe(0);

		expect(JSON.parse(printed())).toEqual([
			{ key: "a.ts", lens: "correctness", owed: false, reasons: [] },
			{ key: "b.ts", lens: "correctness", owed: true, reasons: ["noRecord"] },
		]);
	});

	it("takes one range or pull request", async () => {
		expect(await main(["coverage"], io)).toBe(64);
		expect(await main(["coverage", "main", "feature"], io)).toBe(64);
	});
});
