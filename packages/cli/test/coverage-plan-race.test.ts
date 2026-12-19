import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import type * as files from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commit, createRepository, gitIn, removeRepository } from "../../pipeline/test/fixtures/repo.ts";
import type { Io } from "../src/commands.ts";
import { main } from "../src/main.ts";

// Another run's write lands at this path the moment this run starts its own, after any check the command made first.
const rival = vi.hoisted(() => ({ path: undefined as string | undefined }));

vi.mock("node:fs/promises", async (actual) => {
	const real = await actual<typeof files>();
	return {
		...real,
		writeFile: async (...args: Parameters<typeof real.writeFile>) => {
			if (args[0] === rival.path) {
				rival.path = undefined;
				await real.writeFile(args[0], "the other run's plan", { flag: "wx" });
			}
			return real.writeFile(...args);
		},
	};
});

const policy =
	"tiers:\n  full: [lens.correctness]\nmodels:\n  medium: { model: fake/medium }\n  heavy: { model: fake/heavy }\n";

let repo: string;
let outside: string;
let io: Io & {
	stdout: ReturnType<typeof vi.fn<(text: string) => void>>;
	stderr: ReturnType<typeof vi.fn<(text: string) => void>>;
};

beforeEach(() => {
	repo = createRepository();
	outside = realpathSync(mkdtempSync(join(tmpdir(), "melian-plan-")));
	commit(repo, { "melian.yaml": policy, "a.ts": "a\n" });
	gitIn(repo, "checkout", "--quiet", "-b", "feature");
	commit(repo, { "a.ts": "a2\n" });
	io = {
		cwd: repo,
		env: { XDG_CONFIG_HOME: join(repo, "config"), PI_CODING_AGENT_DIR: join(repo, "pi") },
		color: false,
		stdout: vi.fn<(text: string) => void>(),
		stderr: vi.fn<(text: string) => void>(),
	};
});

afterEach(() => {
	rival.path = undefined;
	removeRepository(repo);
	rmSync(outside, { recursive: true, force: true });
});

describe("two runs writing one plan", { timeout: 60_000 }, () => {
	it("refuses the run whose write comes second, and leaves the first run's plan as it wrote it", async () => {
		const planPath = join(outside, "plan.json");
		rival.path = planPath;

		expect(await main(["coverage", "main...feature", "--plan", planPath], io)).toBe(1);

		expect(rival.path).toBeUndefined();
		expect(readFileSync(planPath, "utf8")).toBe("the other run's plan");
		expect(io.stderr.mock.calls.map(([text]) => text).join("")).toContain(`a file already exists at ${planPath}`);
	});
});
