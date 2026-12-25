import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Changeset, GraphSnapshot, npmLockfiles, readNpmLockfile } from "@melian-agent/core";
import { backgroundContext as context, GraphCache } from "@melian-agent/pipeline";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DependencyReads } from "../src/dependency-reads.ts";
import { FindingsDocument } from "../src/findings.ts";
import type { StoredGiven } from "../src/given.ts";
import type { JsonObject, ToolExecutionApi } from "../src/harness.ts";
import { LensDocument, lensReadToolsFor, lensTools, reviewFiles } from "../src/lens-tools.ts";
import { baseAndHead, gitIn, lines, removeRepository, writeFiles } from "./fixtures/repo.ts";

// Every line of a file names the file and its side, so any text of it a tool shows says which content it came from.
const marker = (path: string, side: "base" | "head") => `MARK_${path.replace(/\W/g, "_")}_${side}`;
const body = (path: string, side: "base" | "head") =>
	lines(
		`export function ${marker(path, side)}(value: number) {`,
		`\treturn value > 1; // ${marker(path, side)}`,
		"}",
		`// ${marker(path, side)}`,
	);
const lockfile = (side: "base" | "head") =>
	`${JSON.stringify({ lockfileVersion: 3, packages: { "": { name: "app" }, [`node_modules/${marker("package-lock.json", side)}`]: { version: "1.0.0", resolved: "https://registry.npmjs.org/x/-/x-1.0.0.tgz", integrity: `sha512-${"A".repeat(86)}==` } } })}\n`;
const unchanged = "src/kept.ts";

let repo: string;
let base: string;
let head: string;
let cache: string;
let files: ReturnType<typeof reviewFiles>;
let parts = { tree: "", version: "0.4.27", binary: "b".repeat(64), config: "c".repeat(64) };

beforeAll(async () => {
	repo = baseAndHead(
		{
			"src/a.ts": body("src/a.ts", "base"),
			"src/b.ts": body("src/b.ts", "base"),
			"src/old.ts": body("src/old.ts", "base"),
			[unchanged]: body(unchanged, "head"),
			"package-lock.json": lockfile("base"),
		},
		{
			"src/a.ts": body("src/a.ts", "head"),
			"src/b.ts": body("src/b.ts", "head"),
			"src/new.ts": body("src/new.ts", "head"),
			"package-lock.json": lockfile("head"),
		},
	);
	// Renamed with one line changed, so git pairs the two names.
	gitIn(repo, "mv", "src/old.ts", "src/moved.ts");
	writeFiles(repo, { "src/moved.ts": `${body("src/old.ts", "base")}// ${marker("src/moved.ts", "head")}\n` });
	gitIn(repo, "add", "--all");
	gitIn(repo, "commit", "--quiet", "-m", "move");
	base = gitIn(repo, "rev-parse", "main");
	head = gitIn(repo, "rev-parse", "feature");
	parts = { ...parts, tree: gitIn(repo, "rev-parse", "feature^{tree}") };
	files = reviewFiles((await Changeset.resolve(repo, "main...feature")).revision.files);
	cache = mkdtempSync(join(tmpdir(), "melian-given-"));
	const fact = (path: string, id: string, relations: object[] = []) => ({
		id,
		name: marker(path, "head"),
		kind: "symbol",
		file: path,
		line: 1,
		relations,
	});
	const facts = [
		fact("src/a.ts", "a", [
			{ kind: "calls", target: marker("src/b.ts", "head"), target_id: "b" },
			{ kind: "calls", target: "somewhere.else" },
		]),
		fact("src/b.ts", "b"),
		fact(unchanged, "k", [{ kind: "calls", target: marker("src/b.ts", "head"), target_id: "b" }]),
	];
	await (await GraphCache.open(cache)).store(
		GraphSnapshot.create(parts, {
			"facts.jsonl": facts.map((each) => JSON.stringify(each)).join("\n"),
			"insights.json": "[]",
			"receipt.json": JSON.stringify({
				format_version: 1,
				enola_version: "0.4.27",
				snapshot_id: `sha256:${"d".repeat(64)}`,
			}),
		}),
	);
}, 60_000);
afterAll(() => {
	removeRepository(repo);
	rmSync(cache, { recursive: true, force: true });
});

// The conversation's document behind the snapshot and commit a tool uses. `given` left out is an older Melian's.
function conversation(given: StoredGiven | undefined = { at: {} }) {
	const document: JsonObject & { given?: StoredGiven } = {
		lens: {
			name: "correctness",
			version: "1",
			review: 1,
			tools: lensTools.map(({ name }) => name),
			severities: ["P1", "P2", "P3"],
			rules: [{ id: "wrong-result", description: "Wrong", severity: "P2" }],
			budget: 8,
			coverage: { scope: "", paths: ["**"], nearer: [] },
			graph: { root: cache, parts },
			revision: { repoRoot: repo, nonce: "0123456789abcdef01234567", base, head, files, tree: "sanitised" },
		} as unknown as JsonObject,
		...(given === undefined ? {} : { given }),
	};
	const findings = { revisions: [], items: {}, versions: {} };
	const doc = (kind: unknown) =>
		kind === LensDocument ? document : kind === FindingsDocument ? findings : { reviews: {} };
	const api = {
		conversationId: 1,
		taskId: 1,
		snapshot: async (kind: unknown) => structuredClone(doc(kind)),
		commit: async (write: (tx: unknown) => Promise<unknown>) =>
			write({ doc: async (kind: unknown) => doc(kind), conversation: async () => undefined }),
	} as unknown as ToolExecutionApi;
	return { api, document };
}

// The read tools over a head's npm pins, which the default tools do not read yet.
const npmTools = lensReadToolsFor(
	new DependencyReads([
		{
			ecosystem: "npm",
			lockfiles: npmLockfiles,
			pins: readNpmLockfile,
			fetch: async () => ({ unavailable: "unreachable" }),
		},
	]),
);

async function call(name: string, args: JsonObject, api: ToolExecutionApi): Promise<string> {
	const tool = [...Object.values(npmTools), ...lensTools].find((each) => each.name === name)!;
	const result = (await tool.execute(args as never, api, context)) as {
		content?: { text: string }[];
		diagnostics?: { message: string }[];
	};
	return [
		...(result.content ?? []).map(({ text }) => text),
		...(result.diagnostics ?? []).map((each) => each.message),
	].join("\n");
}

// The contents whose markers `text` holds, as a stored list names them.
function shownIn(text: string): string[] {
	const paths = ["src/a.ts", "src/b.ts", "src/new.ts", "src/old.ts", "src/moved.ts", unchanged, "package-lock.json"];
	return paths.flatMap((path) =>
		(["base", "head"] as const).flatMap((side) => (text.includes(marker(path, side)) ? [`${side} ${path}`] : [])),
	);
}
// A renamed file's head keeps its old name's text.
const from: Record<string, string> = { "base src/old.ts": "head src/moved.ts" };
const listed = (given: StoredGiven | undefined) =>
	Object.entries(given?.at ?? {})
		.flatMap(([commit, paths]) => paths.map((path) => `${commit === base ? "base" : "head"} ${path}`))
		.sort();

const report = (evidence: JsonObject[]): JsonObject => ({
	file: "src/a.ts",
	line: 2,
	rule: "wrong-result",
	severity: "P2",
	explanation: { what: "Wrong", why: "Here", fix: "Fix it" },
	failureScenario: "Given one, it answers wrongly.",
	evidence,
});

// What each tool a lens may be offered is asked, and exactly the contents its answer gives. Its keys must be the
// tools' names, so a new tool needs a row here, and a row that shows a file's text needs that file listed.
const calls: Record<string, { readonly args: JsonObject; readonly given: readonly string[] }[]> = {
	read_file: [
		{ args: { path: "src/a.ts" }, given: ["head src/a.ts"] },
		{ args: { path: "src/a.ts", revision: "base" }, given: ["base src/a.ts"] },
		{ args: { path: "./src//a.ts" }, given: ["head src/a.ts"] },
		{ args: { path: "src/missing.ts" }, given: [] },
		{ args: { path: "x", dependency: { name: "absent" } }, given: ["head package-lock.json"] },
	],
	search: [
		{
			args: { pattern: "return value" },
			given: ["head src/a.ts", "head src/b.ts", `head ${unchanged}`, "head src/moved.ts", "head src/new.ts"],
		},
		{ args: { pattern: "return value", revision: "base", path: "src/b.ts" }, given: ["base src/b.ts"] },
		{ args: { pattern: "return value", paths: ["src/a.ts", "src/missing.ts"] }, given: ["head src/a.ts"] },
		{ args: { pattern: "nothing holds this" }, given: [] },
		{ args: { pattern: "nothing holds this", paths: ["src/a.ts"] }, given: [] },
	],
	list_files: [
		{ args: { path: "src" }, given: [] },
		{ args: { dependencies: true }, given: ["head package-lock.json"] },
	],
	graph_definitions: [{ args: { name: marker("src/b.ts", "head") }, given: ["head src/b.ts"] }],
	graph_references: [{ args: { symbol: marker("src/b.ts", "head") }, given: ["head src/a.ts", `head ${unchanged}`] }],
	graph_impact: [{ args: { symbol: marker("src/b.ts", "head") }, given: ["head src/a.ts", `head ${unchanged}`] }],
	graph_callees: [{ args: { symbol: marker("src/a.ts", "head") }, given: ["head src/a.ts", "head src/b.ts"] }],
	list_mutants: [
		{ args: { path: "src/a.ts" }, given: ["head src/a.ts"] },
		{ args: { path: unchanged }, given: [] },
	],
	read_diff: [
		{ args: { paths: ["src/a.ts", "src/new.ts"] }, given: ["base src/a.ts", "head src/a.ts", "head src/new.ts"] },
		{ args: { paths: ["src/moved.ts"] }, given: ["base src/old.ts", "head src/moved.ts"] },
		{ args: { paths: ["src/a.ts"], startLine: 99 }, given: [] },
		{ args: { paths: ["src/a.ts", "src/b.ts"], startLine: 1 }, given: [] },
	],
	report_finding: [
		{
			args: report([
				{ file: unchanged, line: 4, role: "context" },
				{ file: "src/b.ts", line: 4, role: "cause", revision: "base" },
			]),
			given: ["base src/b.ts", `head ${unchanged}`],
		},
		{ args: report([{ file: "src/missing.ts", line: 4, role: "context" }]), given: [] },
	],
	record_plan: [{ args: { attacks: [] }, given: [] }],
	// Neither reaches a file: a prober's own plan is empty here, so both refuse.
	run_probe: [{ args: { attack: 1, script: "" }, given: [] }],
	skip_attack: [{ args: { attack: 1, reason: "None" }, given: [] }],
	// The verifier's, whose text no lens run reads.
	report_verdict: [],
};

describe("the files whose text reached a lens", { timeout: 60_000 }, () => {
	it("has a call for every tool a lens may be offered, and no other", () => {
		expect(Object.keys(calls).sort()).toEqual(lensTools.map(({ name }) => name).sort());
	});

	const each = Object.entries(calls).flatMap(([name, rows]) => rows.map((row) => ({ name, ...row })));
	it.each(each)("records exactly what $name $args gives", async ({ name, args, given }) => {
		const { api, document } = conversation();
		const text = await call(name, args, api);
		expect(listed(document.given)).toEqual([...given].sort());
		expect(
			shownIn(text).filter((content) => !given.includes(content) && !given.includes(from[content] ?? "")),
		).toEqual([]);
	});

	it("records no file whose rows the size limit cut from the answer", async () => {
		const { api, document } = conversation();
		const wide = "x".repeat(1500);
		const many = Array.from({ length: 190 }, (_, index) => `src/w${String(index).padStart(3, "0")}.ts`);
		const large = baseAndHead({ "a.ts": "1\n" }, Object.fromEntries(many.map((path) => [path, `needle ${wide}\n`])));
		try {
			const lens = document.lens as unknown as { revision: { repoRoot: string; base: string; head: string } };
			lens.revision.repoRoot = large;
			lens.revision.head = gitIn(large, "rev-parse", "feature");
			const text = await call("search", { pattern: "needle" }, api);
			const inText = many.filter((path) => text.includes(`${path}:1:`));
			expect(inText.length).toBeGreaterThan(0);
			expect(document.given!.at[lens.revision.head]).toEqual(inText);
			expect(text).toContain("[more matches not shown; narrow the search]");
			expect(inText.length).toBeLessThan(many.length);
		} finally {
			rmSync(large, { recursive: true, force: true });
		}
	});

	it("starts no list in a conversation an older Melian created, whose earlier reads nothing recorded", async () => {
		const { api, document } = conversation();
		delete document.given;
		await call("read_file", { path: "src/a.ts" }, api);
		await call("report_finding", report([{ file: unchanged, line: 4, role: "context" }]), api);
		expect(document).not.toHaveProperty("given");
	});
});
