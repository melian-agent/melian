import { createHash, randomUUID } from "node:crypto";
import { rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
	type ChangedFile,
	CoverageError,
	type CoverageIds,
	type EnolaImpact,
	EnolaPolicy,
	type GraphKeyParts,
	GraphSnapshot,
	graphKeySchema,
	ReviewCoverage,
	revisionTree,
	TestCoverage,
	visibleText,
} from "@melian-agent/core";
import Type from "typebox";
import Value from "typebox/value";
import { blindCallers } from "./caveats.ts";
import { CoverageCache } from "./coverage-cache.ts";
import { EnolaRun } from "./enola-static.ts";
import { GraphCache, readGraphFile } from "./graph-cache.ts";
import type { Context, ConversationId, Harness } from "./harness.ts";
import { ReviewTranscript } from "./review-coverage.ts";
import { PrepareSpans } from "./spans.ts";
import { Run, type StaticRunInput } from "./static.ts";
import type { StaticInput } from "./static-transfer.ts";
import { ToolProvisioning } from "./tool-provisioning.ts";
import { quoteUntrusted } from "./untrusted.ts";

/** One changed declaration and the upstream dependents supplied for it. */
export type CallerGroup = {
	file: string;
	symbol: string;
	callers: ReturnType<EnolaImpact["callers"]>;
	truncated: boolean;
};
/** Validated query data and the cache identity used for transcript coverage. */
export type CallerData = {
	groups: CallerGroup[];
	issues: { file: string; reason: string }[];
	notes: string[];
	paths: string[];
	parts?: GraphKeyParts;
};

const callerSchema = Type.Object(
	{
		parts: graphKeySchema,
		paths: Type.Array(Type.String()),
		notes: Type.Array(Type.String()),
		issues: Type.Array(Type.Object({ file: Type.String(), reason: Type.String() })),
		groups: Type.Array(
			Type.Object({
				file: Type.String(),
				symbol: Type.String(),
				truncated: Type.Boolean(),
				callers: Type.Array(
					Type.Object({
						name: Type.String(),
						kind: Type.String(),
						file: Type.String(),
						line: Type.Integer({ minimum: 1 }),
					}),
				),
			}),
			{ maxItems: 128 },
		),
	},
	{ additionalProperties: false },
);

/** What transcript coverage needs from a caller context, kept with the lens task that rendered its section. */
export type CoverageSource = { parts: GraphKeyParts; paths: string[]; root: string };

/** Advisory callers and coverage from a verified graph; absence never prevents a lens running. */
export class CallerContext {
	readonly #data: CallerData;
	readonly #root?: string;
	readonly #unavailable?: string;
	private constructor(data: CallerData, root?: string, unavailable?: string) {
		this.#data = structuredClone(data);
		this.#root = root;
		this.#unavailable = unavailable;
	}
	/** Queries only cached snapshots and verified executables, without downloading. */
	static async open(
		input: StaticRunInput,
		files: readonly ChangedFile[],
		context: Context,
		changedPaths: readonly string[] = files.map((file) => file.path),
		spans: PrepareSpans = PrepareSpans.start("callers", 0, () => 0),
	): Promise<CallerContext> {
		if (files.length === 0) return CallerContext.unavailable("No changed files selected by lenses");
		try {
			const { tools, readiness } = await spans.time("callers.provision", async () => {
				const tools =
					input.tools ?? (await ToolProvisioning.open(input.repoRoot, { env: input.environment ?? {} }));
				return { tools, readiness: await tools.cache.readiness(tools.tool("enola"), tools.platform) };
			});
			if (readiness !== "verified") return CallerContext.unavailable(`Enola executable ${readiness}`);
			const run = new Run({ ...input, tool: "enola", tools }, context);
			const data = await run.inWorktree(async (root, scratch) =>
				(await EnolaRun.open(run, root, scratch, tools)).callers(files, changedPaths, spans),
			);
			return new CallerContext(data, tools.cache.root);
		} catch (error) {
			return CallerContext.unavailable(error instanceof Error ? error.message : String(error));
		}
	}
	/** Accepts results whose facts and impact contracts the runner already validated. */
	static from(data: CallerData, root?: string): CallerContext {
		return new CallerContext(data, root);
	}
	/** Send the validated graph and query data alone, never a cache location or executable. */
	async writeTo(directory: string): Promise<void> {
		const source = this.coverageSource();
		const graph = source && (await GraphCache.openReadOnly(source.root).read(source.parts));
		if (!graph) return;
		await (await GraphCache.open(directory)).store(graph);
		// Query failures may quote tool output. Withhold those details outside the producer.
		const issues = this.#data.issues.map(({ file }) => ({ file, reason: "no caller result" }));
		const pending = join(directory, `.callers-${randomUUID()}.tmp`);
		await writeFile(pending, JSON.stringify({ ...this.#data, issues }), { flag: "wx" });
		await rename(pending, join(directory, "callers.json"));
	}
	/** Restore the graph under the consumer's tree, trusted policy and binary digest. */
	static async readFrom(
		source: StaticInput,
		input: { repoRoot: string; commit: string; policyCommit: string; tools: ToolProvisioning },
	): Promise<CallerContext> {
		const directory = await source.directory();
		const { repoRoot, commit, policyCommit, tools } = input;
		const data: unknown = JSON.parse(await readGraphFile(join(directory, "callers.json")));
		if (!Value.Check(callerSchema, data)) throw new Error("Invalid Enola caller data");
		const parts = {
			tree: await revisionTree(repoRoot, commit),
			version: tools.tool("enola").version,
			binary: (await tools.member("enola")).digest,
			config: (await EnolaPolicy.load(repoRoot, policyCommit)).hash,
		};
		if (GraphSnapshot.key(data.parts) !== GraphSnapshot.key(parts))
			throw new Error("Enola callers belong to another graph");
		const graph = await GraphCache.openReadOnly(directory).read(parts);
		if (!graph) throw new Error("Missing or damaged Enola graph from the static job");
		const root = tools.cache.root;
		await (await GraphCache.open(root)).store(graph);
		await (await CoverageCache.open(root)).store(parts, TestCoverage.unavailable(parts.tree, parts.version));
		return CallerContext.from(data, root);
	}
	/** Rebuilds the coverage side of the context a lens task stored; without a source it records no coverage. */
	static restore(source: CoverageSource | undefined): CallerContext {
		return new CallerContext(
			{ groups: [], issues: [], notes: [], paths: source?.paths ?? [], ...(source ? { parts: source.parts } : {}) },
			source?.root,
		);
	}
	/** Records a missing graph or failed tool as advisory context. */
	static unavailable(reason: string): CallerContext {
		return new CallerContext(
			{ groups: [], issues: [], paths: [], notes: [`Callers unavailable: ${reason}`] },
			undefined,
			reason,
		);
	}
	/** The caveat a review states once when no changed site got callers: none was queried, or every query failed. */
	caveat(): string | undefined {
		if (this.#unavailable !== undefined) return `${blindCallers}: ${this.#unavailable}`;
		const { groups, issues } = this.#data;
		return groups.length === 0 && issues.length > 0
			? `${blindCallers}: each changed site was a test file or its caller query failed`
			: undefined;
	}
	/** The graph identity and cache a later coverage record needs, absent when no verified graph was read. */
	coverageSource(): CoverageSource | undefined {
		const { parts, paths } = this.#data;
		return parts && this.#root ? { parts: structuredClone(parts), paths: [...paths], root: this.#root } : undefined;
	}
	/** Exposes candidates for a later verifier without wiring one into the review. */
	callers(paths: readonly string[]): CallerGroup[] {
		return structuredClone(this.#data.groups.filter((group) => paths.includes(group.file)));
	}
	/** Keeps omissions on the lens's record, including query failures in its own files. */
	notes(paths: readonly string[]): string[] {
		return [
			...this.#data.notes.map(visibleText),
			...this.#data.issues
				.filter((issue) => paths.includes(issue.file))
				.map((issue) => `Callers unavailable for ${visibleText(issue.file)}: ${visibleText(issue.reason)}`),
		];
	}
	/** Quotes every repository name and path inside this review's existing boundary. */
	render(paths: readonly string[], nonce: string): string {
		const sections: string[] = [];
		let sectionBytes = 0;
		let skipped = 0;
		for (const group of this.callers(paths)) {
			const heading = `${visibleText(group.symbol)} in ${visibleText(group.file)}`;
			if (Buffer.byteLength(heading) > 3072) {
				skipped++;
				continue;
			}
			const lines = [heading];
			let kept = 0;
			let lineBytes = Buffer.byteLength(heading);
			for (const caller of group.callers) {
				if (caller.file === undefined || caller.line === undefined) continue;
				const line = `${visibleText(caller.file)}:${caller.line} ${visibleText(caller.name)}`;
				const bytes = Buffer.byteLength(line) + 1;
				if (kept === 40 || lineBytes + bytes > 3968) break;
				lineBytes += bytes;
				lines.push(line);
				kept++;
			}
			lines.push(
				`${group.callers.length - kept} callers cut locally; upstream cap ${group.truncated ? "reached (additional count unknown)" : "not reached"}.`,
			);
			const section = lines.join("\n");
			const bytes = Buffer.byteLength(section) + (sections.length ? 2 : 0);
			if (sectionBytes + bytes > 64 * 1024) {
				skipped++;
				continue;
			}
			sectionBytes += bytes;
			sections.push(section);
		}
		if (sections.length === 0) return skipped ? `${skipped} caller symbol sections omitted at the prompt limit.` : "";
		return [
			"## Candidate callers outside the diff",
			"These are advisory candidates from an incomplete graph. Each line names the calling function's declaration, not its call site. Test callers are absent unless Enola's configuration widens its globs. Each symbol has at most 40 callers and 4 KiB; upstream queries cap all nodes at 50. Confirm a candidate with read_file before citing it as affected evidence. An absent caller proves nothing; search remains unrestricted.",
			quoteUntrusted("callers", sections.join("\n\n"), nonce),
			...(skipped ? [`${skipped} symbol sections omitted at the prompt limit.`] : []),
		].join("\n\n");
	}
	/** Stores delivered transcript coverage and returns its content identities for the check records. */
	async recordCoverage(input: {
		harness: Harness;
		children: Readonly<Record<string, ConversationId>>;
		// A copied run's conversation was rendered under the nonce of the task that asked it.
		lenses: readonly { key: string; name: string; nonce?: string }[];
		files: readonly ChangedFile[];
		nonce: string;
		context: Context;
	}): Promise<CoverageIds | undefined> {
		const { parts } = this.#data;
		if (!parts || !this.#root) return undefined;
		const paths = [...new Set([...this.#data.paths, ...input.files.map((file) => file.oldPath ?? file.path)])];
		const transcripts = [];
		for (const lens of input.lenses) {
			const child = input.children[lens.key];
			if (child === undefined) throw new CoverageError("Lens conversation unavailable for review coverage");
			const conversation = await input.harness.conversation(child, input.context);
			if (!conversation) throw new CoverageError("Lens conversation unavailable for review coverage");
			transcripts.push(
				await ReviewTranscript.read(conversation, input.context, lens.name, paths, lens.nonce ?? input.nonce),
			);
		}
		const files: ChangedFile[] = [...input.files];
		const changed = new Set(input.files.flatMap((file) => [file.path, ...(file.oldPath ? [file.oldPath] : [])]));
		for (const path of paths)
			if (!changed.has(path)) files.push({ path, status: "modified", binary: false, hunks: [] });
		const coverage = ReviewCoverage.compute(
			parts.tree,
			parts.version,
			[...new Set(input.lenses.map((lens) => lens.name))],
			files,
			transcripts.flatMap((transcript) => transcript.reads()),
		);
		const cache = await CoverageCache.open(this.#root);
		const identity = createHash("sha256")
			.update(JSON.stringify({ nonce: input.nonce, children: input.children }))
			.digest("hex");
		const review = await cache.store(parts, coverage, { review: identity });
		const graph = await cache.read(parts, "graph");
		const test = await cache.read(parts, "test");
		return { review, ...(graph ? { graph: graph.id } : {}), ...(test ? { test: test.id } : {}) };
	}
}
