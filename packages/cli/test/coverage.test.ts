import { join } from "node:path";
import { Changeset } from "@melian-agent/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commit, createRepository, gitIn, removeRepository } from "../../pipeline/test/fixtures/repo.ts";
import type { Io } from "../src/commands.ts";
import { main } from "../src/main.ts";

const policy =
	"tiers:\n  full: [lens.correctness]\nmodels:\n  medium: { model: fake/medium }\n  heavy: { model: fake/heavy }\n";

let repo: string;
let io: Io & {
	stdout: ReturnType<typeof vi.fn<(text: string) => void>>;
	stderr: ReturnType<typeof vi.fn<(text: string) => void>>;
};

beforeEach(() => {
	repo = createRepository();
	commit(repo, { "melian.yaml": policy, "a.ts": "a\n", "b.ts": "b\n" });
	gitIn(repo, "checkout", "--quiet", "-b", "feature");
	commit(repo, { "a.ts": "a2\n", "b.ts": "b2\n" });
	io = {
		cwd: repo,
		env: { XDG_CONFIG_HOME: join(repo, "config"), PI_CODING_AGENT_DIR: join(repo, "pi") },
		color: false,
		stdout: vi.fn<(text: string) => void>(),
		stderr: vi.fn<(text: string) => void>(),
	};
});

afterEach(() => {
	vi.restoreAllMocks();
	removeRepository(repo);
});

const printed = () => io.stdout.mock.calls.map(([text]) => text).join("");
const errors = () => io.stderr.mock.calls.map(([text]) => text).join("");

describe("melian coverage", { timeout: 60_000 }, () => {
	it("owes every file to every lens when no record store is named", async () => {
		expect(await main(["coverage", "main...feature"], io)).toBe(0);

		expect(printed()).toBe(
			"a.ts  correctness  owed: noRecord\nb.ts  correctness  owed: noRecord\n0 covered reads came from runs their budget ended.\n",
		);
	});

	it("owes each file to the lenses of the tier the pull-request stage names", async () => {
		commit(repo, {
			"melian.yaml":
				"tiers:\n  full: [lens.correctness]\n  light: [lens.conventions]\nstages:\n  pull-request: light\nmodels:\n  medium: { model: fake/medium }\n  heavy: { model: fake/heavy }\n",
		});
		gitIn(repo, "checkout", "--quiet", "main");
		gitIn(repo, "merge", "--quiet", "--ff-only", "feature");
		gitIn(repo, "checkout", "--quiet", "-b", "next");
		commit(repo, { "a.ts": "a3\n" });

		expect(await main(["coverage", "main...next", "--json"], io)).toBe(0);

		expect(JSON.parse(printed()).rows).toEqual([
			{
				key: "a.ts",
				lens: "conventions",
				owed: true,
				reasons: ["noRecord"],
				records: { noRecord: [] },
				coveredBy: [],
			},
		]);
	});

	it("refuses a record store when the base does not trust writers, since no record in it counts", async () => {
		expect(await main(["coverage", "main...feature", "--records", `dir:${join(repo, "store")}`], io)).toBe(1);

		expect(printed()).toBe("");
		expect(errors()).toContain("does not set trust.writers: true");
	});

	it("refuses a record store that does not exist, rather than reading it as empty", async () => {
		gitIn(repo, "checkout", "--quiet", "main");
		commit(repo, { "melian.yaml": `${policy}trust:\n  writers: true\n` });
		gitIn(repo, "checkout", "--quiet", "feature");
		gitIn(repo, "merge", "--quiet", "--no-edit", "main");

		expect(await main(["coverage", "main...feature", "--records", "dir:missing"], io)).toBe(1);

		expect(printed()).toBe("");
		expect(errors()).toContain(`no record store at ${join(repo, "missing")}`);
	});

	it("refuses a change whose file names hold control or separator characters, naming each as git quotes it", async () => {
		const names = ["\u001b", "‮", "\u0085", " "].map((char) => `x${char}.ts`);
		commit(repo, Object.fromEntries(names.map((name) => [name, "x\n"])));

		expect(await main(["coverage", "main...feature", "--json"], io)).toBe(1);

		expect(printed()).toBe("");
		expect(/[\u001b\u202e\u0085\u2028]/.test(errors())).toBe(false);
		for (const quoted of ['"x\\033.ts"', '"x\\342\\200\\256.ts"', '"x\\302\\205.ts"', '"x\\342\\200\\250.ts"'])
			expect(errors()).toContain(quoted);
	});

	it("exits 2 with no rows when the head now shares no history with its base", async () => {
		vi.spyOn(Changeset.prototype, "mergeBases").mockResolvedValue([]);

		expect(await main(["coverage", "main...feature"], io)).toBe(2);

		expect(printed()).toBe(
			"No merge base: the head shares no history with its base. Fetch the history or fix the base.\n0 covered reads came from runs their budget ended.\n",
		);
	});

	it("takes one range or pull request", async () => {
		expect(await main(["coverage"], io)).toBe(64);
		expect(await main(["coverage", "main", "feature"], io)).toBe(64);
	});
});
