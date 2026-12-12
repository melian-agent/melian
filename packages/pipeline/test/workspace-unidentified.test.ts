import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { gitIn } from "../../core/test/fixtures/repo.ts";
import type * as CodeVersion from "../src/code-version.ts";
import { type AdapterRequest, Workspace, type WorkspaceAdapter } from "../src/workspace.ts";

// An install Melian cannot identify could be any build, so a prepare result it made must be neither kept nor reused.
// The install is read once a process, so this file stands in an unidentified one for the whole of it.
vi.mock("../src/code-version.ts", async (importOriginal) => {
	const actual = await importOriginal<typeof CodeVersion>();
	const real = actual.melianInstall();
	return { ...actual, melianInstall: () => ({ digest: real.digest, identified: false }) };
});

const image = `example.invalid/image@sha256:${"a".repeat(64)}`;
let scratch: string;
let checkout: string;
let commit: string;

beforeEach(() => {
	scratch = realpathSync(mkdtempSync(join(tmpdir(), "melian-workspace-unidentified-")));
	checkout = join(scratch, "checkout");
	mkdirSync(checkout);
	gitIn(checkout, "init", "--quiet");
	writeFileSync(join(checkout, "package.json"), "{}\n");
	gitIn(checkout, "add", "--all");
	gitIn(checkout, "commit", "--quiet", "-m", "head");
	commit = gitIn(checkout, "rev-parse", "HEAD");
});

afterEach(() => {
	rmSync(scratch, { recursive: true, force: true });
});

describe("a workspace under an install Melian cannot identify", () => {
	it("prepares every time, and keeps nothing", async () => {
		const requests: AdapterRequest[] = [];
		const adapter: WorkspaceAdapter = {
			kind: "fake 1",
			unavailable: async () => undefined,
			start: (request) => {
				requests.push(request);
				return { wait: async () => ({ exitCode: 0, signal: null }), end: async () => {} };
			},
		};
		const keep = join(scratch, "keep");
		for (let index = 0; index < 2; index++) {
			const workspace = await Workspace.open({
				head: { checkout, commit },
				recipe: { image, prepare: ["npm ci"] },
				adapter,
				writer: { trusted: true, by: "reviewer" },
				trustWriters: true,
				keep,
				freeSpace: async () => 1024 ** 4,
			});
			await workspace.close();
		}
		expect(requests.filter((request) => request.network)).toHaveLength(2);
		expect(readdirSync(scratch)).toEqual(["checkout"]);
	});
});
