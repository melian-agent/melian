import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { gitIn } from "../../core/test/fixtures/repo.ts";
import { builtBy } from "../src/built-by.ts";
import type * as CodeVersion from "../src/code-version.ts";
import { type AdapterRequest, prepareRequest, Workspace, type WorkspaceAdapter } from "../src/workspace.ts";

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
	// Findings c3ff915d5e158206 and 313c696fa65cb95d: a result kept by an identified build must not be reused either.
	it("reuses no result already kept under its key", async () => {
		const requests: AdapterRequest[] = [];
		const adapter: WorkspaceAdapter = {
			outlives: false,
			unprepared: undefined,
			keeps: true,
			kind: "fake 1",
			reach: "internet",
			unavailable: async () => undefined,
			start: (request) => {
				requests.push(request);
				return { wait: async () => ({ exitCode: 0, signal: null }), end: async () => {} };
			},
			prepare: async () => ({ start: adapter.start, close: async () => {} }),
		};
		const keep = join(scratch, "keep");
		const recipe = { image, prepare: ["npm ci"] };
		const key = prepareRequest({
			...recipe,
			adapter: adapter.kind,
			reach: adapter.reach,
			tree: gitIn(checkout, "rev-parse", `${commit}^{tree}`),
			build: builtBy("workspace"),
		}).key;
		mkdirSync(join(keep, key), { recursive: true });
		writeFileSync(join(keep, key, "planted"), "x");
		const workspace = await Workspace.open({
			head: { checkout, commit },
			recipe,
			adapter,
			writer: { trusted: true, by: "reviewer" },
			trustWriters: true,
			keep,
			freeSpace: async () => 1024 ** 4,
		});
		expect(requests.filter((request) => request.reach !== "none")).toHaveLength(1);
		expect(readdirSync(workspace.path)).toEqual(["package.json"]);
		await workspace.close();
	});

	it("prepares every time, and keeps nothing", async () => {
		const requests: AdapterRequest[] = [];
		const adapter: WorkspaceAdapter = {
			outlives: false,
			unprepared: undefined,
			keeps: true,
			kind: "fake 1",
			reach: "internet",
			unavailable: async () => undefined,
			start: (request) => {
				requests.push(request);
				return { wait: async () => ({ exitCode: 0, signal: null }), end: async () => {} };
			},
			prepare: async () => ({ start: adapter.start, close: async () => {} }),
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
		expect(requests.filter((request) => request.reach !== "none")).toHaveLength(2);
		expect(readdirSync(scratch)).toEqual(["checkout"]);
	});
});
