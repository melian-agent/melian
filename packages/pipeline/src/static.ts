import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, posix } from "node:path";
import {
	CheckError,
	type EnolaSnapshot,
	gitEnvironment,
	isCommitId,
	type MutationSettings,
	type MutationSkipCause,
	mutationSkips,
	normaliseBiomeSarif,
	parseJsonc,
	parseTscDiagnostics,
	type Revision,
	type StaticTool,
	type StaticToolSettings,
	type ToolLog,
	type TscSettings,
	withoutAttributes,
} from "@melian-agent/core";
import { satisfies } from "semver";
import { EnolaRun } from "./enola-static.ts";
import { backgroundContext, type Context, createNodeExecutionEnv, type ExecutionEnv } from "./harness.ts";
import { linkDependencies } from "./link-dependencies.ts";
import type { HeadTrust } from "./mutation-cache.ts";
import type { MutationProcessHooks } from "./mutation-process.ts";
import { MutationRun, strykerNotInstalled } from "./mutation-static.ts";
import { ToolProvisioning } from "./tool-provisioning.ts";

/** The most a static tool may write, its report included. Past it the run fails with `outputTooLarge`. */
export const staticOutputLimit = 16 * 1024 * 1024;

/** What {@link runStaticTool} runs. */
export interface StaticRunInput {
	/** Where the tool runs. Everything the run executes goes through it, never through the Melian process. */
	readonly env: ExecutionEnv;
	/** The repository's checkout, whose git directory the worktree is added to. It is never written to otherwise. */
	readonly repoRoot: string;
	readonly commit: string;
	readonly base?: string;
	/** Trusted Enola policy commit, separate from the comparison base. Defaults to base, then commit. */
	readonly policyCommit?: string;
	readonly tools?: ToolProvisioning;
	/** The host's environment, whose GitHub token downloads pinned tools. Never the head's; without it, no token. */
	readonly environment?: NodeJS.ProcessEnv;
	readonly tool: StaticTool;
	readonly settings: StaticToolSettings | TscSettings | MutationSettings;
	/** The change under review. Mutation testing mutates the lines it adds or edits, so `mutation` needs it. */
	readonly revision?: Revision;
	/**
	 * The host's leave to run the head's own code, which mutation testing does through the head's tests: a writer pushed
	 * the head, or the reviewer vouched for it. Without it the mutation runner refuses before it touches the repository.
	 */
	readonly headCode?: HeadTrust;
	/**
	 * The review target whose heads share mutation results, such as a pull request's changeset ID. A head judged after
	 * another of the same target reruns only what changed since. Without it, results are kept for this head alone.
	 */
	readonly target?: string;
	/** Run the mutation check without any earlier head's results, as a run that may approve must. */
	readonly cold?: boolean;
	/**
	 * When the task that runs the mutation check was made, in milliseconds since the epoch. A run replaces another line's
	 * results only when they were published before it. Without it, the run never replaces them.
	 */
	readonly created?: number;
	/** Records and clears supervised process identities for durable recovery. */
	readonly mutationProcess?: MutationProcessHooks;
	/** Whether the run still answers to the latest review of its revision; absence means it does. */
	readonly holdsAuthority?: () => Promise<boolean>;
	/**
	 * The `LANG` the tools run with, as the check run's key read it, or null for none. Without it, the Melian process's,
	 * as for a task an earlier build stored.
	 */
	readonly lang?: string | null;
}

/** A tool's log for one revision, with anything the run set aside, or why the tool does not apply to it. */
export type StaticRun =
	| {
			readonly status: "ran";
			readonly log: ToolLog;
			/** Why a mutation run that reused an earlier head's results cannot let the review pass. */
			readonly provisional?: string | undefined;
			readonly notes: readonly string[];
			readonly baseLog?: ToolLog;
			readonly snapshots?: EnolaSnapshot[];
			/** The Packwerk files Enola read at the base or the head, whose change draws a policy notice. */
			readonly packwerk?: readonly string[];
	  }
	| {
			readonly status: "skipped";
			readonly reason: string;
			readonly cause?: MutationSkipCause;
			/** Findings a skip still raises, from a head-only log: the base is not run. */
			readonly log?: ToolLog;
	  };

// Variables a git hook sets for its own repository; git would honour them over `-C`.
const gitVariables = [
	"GIT_ALTERNATE_OBJECT_DIRECTORIES",
	"GIT_CONFIG",
	"GIT_CONFIG_PARAMETERS",
	"GIT_CONFIG_COUNT",
	"GIT_OBJECT_DIRECTORY",
	"GIT_DIR",
	"GIT_WORK_TREE",
	"GIT_IMPLICIT_WORK_TREE",
	"GIT_GRAFT_FILE",
	"GIT_INDEX_FILE",
	"GIT_NO_REPLACE_OBJECTS",
	"GIT_REPLACE_REF_BASE",
	"GIT_PREFIX",
	"GIT_SHALLOW_FILE",
	"GIT_COMMON_DIR",
];

// Everything the runner executes may be the revision's code, so it gets these variables and nothing else: never a token
// or key from the Melian process, even on a maintainer's own machine.
const passedVariables = ["PATH", "HOME", "TMPDIR", "LANG"] as const;

// A resumed task passes the `LANG` its key read, so a crash and a shell with another locale cannot run it under that one.
function toolEnvironment(lang?: string | null): { env: Record<string, string>; inheritEnv: false } {
	const env: Record<string, string> = {};
	for (const name of passedVariables) {
		const value = name === "LANG" && lang !== undefined ? lang : process.env[name];
		if (value !== undefined && value !== null) env[name] = value;
	}
	return { env, inheritEnv: false };
}

export function toolLocale(): string | null {
	return toolEnvironment().env.LANG ?? null;
}

function quote(value: string): string {
	return `'${value.replaceAll("'", "'\\''")}'`;
}

// Hooks and fsmonitor would run the revision's own programs during checkout, outside any tool's timeout. A ref under
// refs/replace would check out another commit's tree under the ID, and git 2.40 and 2.41 let core.useReplaceRefs outrank
// the variable. A reviewer's core.autocrlf, or an attributes file of
// their own or their machine's, would give a checkout bytes git does not store.
function git(repoRoot: string, args: string): string {
	return `unset ${gitVariables.join(" ")}; GIT_NO_REPLACE_OBJECTS=1 GIT_ATTR_NOSYSTEM=1 git -C ${quote(repoRoot)} -c core.hooksPath=/dev/null -c core.fsmonitor=false -c core.useReplaceRefs=false -c core.autocrlf=false -c core.attributesFile=/dev/null ${args}`;
}

// Stryker has no Melian copy: it and its Vitest runner are 161 packages that the reviewed repository installs, as it does
// for the tests Stryker runs.
const toolBinaries: Readonly<
	Record<Exclude<StaticTool, "enola">, { readonly bin: string; readonly pkg: string; readonly melian?: () => string }>
> = {
	biome: { bin: "biome", pkg: "@biomejs/biome", melian: () => melianBinary("@biomejs/biome", "bin/biome") },
	tsc: { bin: "tsc", pkg: "typescript", melian: () => melianBinary("typescript", "bin/tsc") },
	mutation: { bin: "stryker", pkg: "@stryker-mutator/core" },
};

function melianBinary(packageName: string, bin: string): string {
	return posix.join(dirname(createRequire(import.meta.url).resolve(`${packageName}/package.json`)), bin);
}

interface Shell {
	readonly code: number;
	readonly output: string;
}

export class Run {
	readonly input: StaticRunInput;
	readonly context: Context;
	readonly check: string;

	constructor(input: StaticRunInput, context: Context) {
		this.input = input;
		this.context = context;
		this.check = `static.${input.tool}`;
	}

	git(args: string, root = this.input.repoRoot): string {
		return git(root, args);
	}

	fail(code: ConstructorParameters<typeof CheckError>[0], message: string, cause?: unknown): CheckError {
		return new CheckError(code, this.check, message, { cause });
	}

	// Runs a command, keeping the start of what it prints for error messages.
	async shell(command: string, timeout = this.input.settings.timeout): Promise<Shell> {
		let output = "";
		const result = await this.input.env.exec(
			command,
			{
				...toolEnvironment(this.input.lang),
				timeout,
				onOutput: (text) => {
					if (output.length < 8192) output += text;
				},
			},
			this.context,
		);
		if (!result.ok) {
			if (result.error.code === "timeout") {
				throw this.fail("timeout", `${this.input.tool} ran past its ${timeout}-second timeout`, result.error);
			}
			if (result.error.code === "aborted") {
				throw this.fail("aborted", `${this.input.tool} was cancelled before it finished`, result.error);
			}
			throw this.fail("toolFailed", `${this.input.tool} could not be run: ${result.error.message}`, result.error);
		}
		return { code: result.value.exitCode, output: output.trim() };
	}

	// git reads every registered worktree's commondir while adding or listing one, so another run that has made its
	// admin directory but not yet written that file fails this command. The runs on base and head add four at once.
	async worktreeCommand(command: string): Promise<Shell> {
		let result = await this.shell(command);
		for (let attempt = 1; result.code !== 0 && /commondir/.test(result.output) && attempt <= 5; attempt++) {
			await new Promise((resolve) => setTimeout(resolve, 50 * attempt));
			result = await this.shell(command);
		}
		return result;
	}

	async exists(path: string): Promise<boolean> {
		const result = await this.input.env.exists(path, this.context);
		return result.ok && result.value;
	}

	async inWorktree<T>(use: (root: string, scratch: string) => Promise<T>): Promise<T> {
		const { env, commit } = this.input;
		if (!isCommitId(commit)) throw this.fail("worktreeFailed", `${commit} is not a full commit hash`);
		const created = await env.createTempDir("melian-static-", this.context);
		if (!created.ok) throw this.fail("worktreeFailed", `no temporary directory: ${created.error.message}`);
		const canonical = await env.canonicalPath(created.value, this.context);
		const scratch = canonical.ok ? canonical.value : created.value;
		const root = posix.join(scratch, "tree");
		try {
			await removeStaleWorktrees(this, scratch);
			const added = await this.worktreeCommand(
				this.git(
					`${withoutAttributes(commit)} worktree add --detach --quiet --lock --reason ${quote(lockReason)} ${quote(root)} ${commit}`,
				),
			);
			if (added.code !== 0) throw this.fail("worktreeFailed", `git worktree add failed: ${added.output}`);
			return await use(root, scratch);
		} finally {
			await removeWorktree(this, scratch);
		}
	}

	// Reads a file the tool wrote, refusing one past the output limit rather than truncating it.
	// The tool can replace its output with a symlink or a FIFO, so the target is checked and the read is capped; only a
	// missing file means no output.
	async readOutput(path: string): Promise<string | undefined> {
		const { env, tool } = this.input;
		const unreadable = (detail: string) => this.fail("toolFailed", `${tool}'s output ${path} ${detail}`);
		const target = await env.canonicalPath(path, this.context);
		if (!target.ok) {
			if (target.error.code === "not_found") return undefined;
			throw unreadable(`could not be read: ${target.error.message}`);
		}
		const info = await env.fileInfo(target.value, this.context);
		if (!info.ok) throw unreadable(`could not be read: ${info.error.message}`);
		if (info.value.kind !== "file") throw unreadable(`is a ${info.value.kind}, not a file`);
		const tooLarge = (size: number) =>
			this.fail("outputTooLarge", `${tool} wrote ${size} bytes or more; the limit is ${staticOutputLimit}`);
		if (info.value.size >= staticOutputLimit) throw tooLarge(info.value.size);
		const reader = await env.openTextLineReader(target.value, this.context);
		if (!reader.ok) throw unreadable(`could not be read: ${reader.error.message}`);
		let text = "";
		let bytes = 0;
		try {
			for (;;) {
				const line = await reader.value.readLine(this.context);
				if (!line.ok) throw unreadable(`could not be read: ${line.error.message}`);
				if (line.value === undefined) return text;
				const read = line.value.terminated ? `${line.value.text}\n` : line.value.text;
				text += read;
				bytes += Buffer.byteLength(read);
				if (bytes >= staticOutputLimit) throw tooLarge(bytes);
			}
		} finally {
			await reader.value.close(this.context);
		}
	}
}

// The paths git tracks in a working tree, read through a file because Shell.exec interleaves its streams.
async function trackedFiles(run: Run, tree: string, listing: string, pathspec = ""): Promise<string[]> {
	const listed = await run.shell(`${git(tree, `ls-files -z ${pathspec}`)} > ${quote(listing)}`);
	const files = listed.code === 0 ? await run.readOutput(listing) : undefined;
	if (files === undefined) throw run.fail("worktreeFailed", `git ls-files failed in ${tree}: ${listed.output}`);
	return files.split("\0").filter((file) => file !== "");
}

// Never a binary the revision's tree supplies: the head must not choose the tool that judges it, and running even its
// `--version` would run the head's code. `installed` is the checkout's node_modules, or undefined when there is none
// the runner may use; otherwise Melian's own tool runs.
async function binaryFor(run: Run, installed: string | undefined): Promise<string> {
	if (run.input.tool === "enola")
		return (await ToolProvisioning.open(run.input.repoRoot, { env: run.input.environment ?? {} })).binary("enola");
	const { bin, melian } = toolBinaries[run.input.tool];
	const own = installed === undefined ? undefined : posix.join(installed, ".bin", bin);
	if (own !== undefined && (await run.exists(own))) return own;
	try {
		// Absent for Stryker, which Melian carries no copy of: calling it fails into the catch as a missing tool does.
		return melian!();
	} catch (cause) {
		throw run.fail("toolMissing", `${bin} is in neither the checkout's node_modules nor Melian's`, cause);
	}
}

async function linkInstall(run: Run, root: string, scratch: string, notes: string[]): Promise<void> {
	const { env, repoRoot, commit, tool } = run.input;
	const canonical = await env.canonicalPath(repoRoot, run.context);
	const checkout = canonical.ok ? canonical.value : repoRoot;
	const linked = await linkDependencies(env, run.context, checkout, root, scratch, (command) => run.shell(command));
	if ("failed" in linked) throw run.fail("worktreeFailed", linked.failed);
	// A dependency bump in the checkout but not at this revision is accepted; the lockfile is policy, reviewed as such.
	const lockfile = "package-lock.json";
	if (!(await run.exists(posix.join(checkout, lockfile)))) return;
	const differs = await run.shell(
		`cmp -s ${quote(posix.join(checkout, lockfile))} ${quote(posix.join(root, lockfile))}`,
	);
	if (differs.code !== 0) {
		notes.push(
			`${tool} resolved dependencies from the checkout's install, whose ${lockfile} differs from ${commit.slice(0, 12)}'s.`,
		);
	}
}

// Each directory named node_modules that the revision tracks, outermost only.
function trackedModules(files: readonly string[]): string[] {
	const directories = files.flatMap((file) => {
		const segments = file.split("/");
		const at = segments.indexOf("node_modules");
		return at === -1 ? [] : [segments.slice(0, at + 1).join("/")];
	});
	return [...new Set(directories)].sort();
}

async function versionOf(run: Run, binary: string): Promise<string> {
	const { code, output } = await run.shell(`${quote(binary)} --version`);
	if (code !== 0) throw run.fail("toolMissing", `${binary} --version failed with exit code ${code}: ${output}`);
	return /\d+\.\d+\.\d+[\w.+-]*/.exec(output)?.[0] ?? "unknown";
}

// `ulimit -f` counts 1,024-byte blocks in bash, or 512-byte blocks in POSIX mode, which only halves the bound.
const fileLimit = `ulimit -f ${staticOutputLimit / 1024}`;

async function runBiome(run: Run, root: string, scratch: string, binary: string, version: string): Promise<ToolLog> {
	const report = posix.join(scratch, "biome.sarif");
	const { code } = await run.shell(
		`cd ${quote(root)} && ${fileLimit} && ${quote(binary)} lint --reporter=sarif --reporter-file=${quote(report)} --max-diagnostics=none --colors=off --no-errors-on-unmatched . > /dev/null 2>&1`,
	);
	const text = await run.readOutput(report);
	// Biome exits 1 when it reports an error-level diagnostic; anything else without a report is a failure. Its stderr
	// quotes whatever files it could not parse, so none of it is kept.
	if (text === undefined || (code !== 0 && code !== 1)) {
		throw run.fail(
			"toolFailed",
			`biome exited with code ${code} and ${text === undefined ? "no report" : "a report"}; run biome lint at ${run.input.commit.slice(0, 12)} to see why, since Melian keeps none of its stderr`,
		);
	}
	return normaliseBiomeSarif(text, { root, version });
}

// Whether a normalised relative path leaves the directory it is relative to, by its segments: `..config` is a child.
function escapes(path: string): boolean {
	return path === ".." || path.startsWith("../") || posix.isAbsolute(path);
}

/** Whether tsc skips the project in this checkout. A path outside it fails instead. */
export async function missingTscProject(
	root: string,
	project: string,
	env: ExecutionEnv = createNodeExecutionEnv(root),
	context: Context = backgroundContext,
): Promise<boolean> {
	if (escapes(posix.normalize(project))) return false;
	const result = await env.exists(posix.join(root, project), context);
	return !(result.ok && result.value);
}

// One project tsc checks. `clash` is a composite project that turns `incremental` off, which tsc reports as TS6379.
type TscProject = { project: string; empty: boolean; clash: boolean };

// The projects a tsconfig asks tsc to check, from tsc's own effective configuration, so `extends` counts as tsc counts
// it. A project with no effective files is replaced by the projects its own `references` name; tsc inherits none through
// `extends`. With none, it is still run, marked empty, so tsc says whether it checks nothing or is in error. A project
// file, or an effective file, whose real path leaves the worktree is refused: Melian would act on configuration read
// from outside the checkout.
async function tscProjects(
	run: Run,
	root: string,
	scratch: string,
	binary: string,
	project: string,
	seen = new Set<string>(),
): Promise<TscProject[]> {
	if (seen.has(project)) return [];
	seen.add(project);
	const real = await run.input.env.canonicalPath(posix.join(root, project), run.context);
	if (real.ok && !real.value.startsWith(`${root}/`)) {
		throw run.fail("toolFailed", `${project} links outside the checkout, so Melian ran no tsc on it`);
	}
	const out = posix.join(scratch, `tsc-config-${seen.size}.json`);
	const { code } = await run.shell(
		`cd ${quote(root)} && ${fileLimit} && ${quote(binary)} --showConfig -p ${quote(project)} > ${quote(out)} 2>&1`,
	);
	const text = code === 0 ? await run.readOutput(out) : undefined;
	const config = text === undefined ? undefined : parseJsonc(text);
	if (typeof config !== "object" || config === null) {
		throw run.fail(
			"toolFailed",
			`tsc --showConfig exited with code ${code} on ${project}; run tsc --showConfig -p ${project} at ${run.input.commit.slice(0, 12)} to see why, since Melian keeps none of its output`,
		);
	}
	const { files, references, compilerOptions } = config as {
		files?: unknown;
		references?: unknown;
		compilerOptions?: { composite?: unknown; incremental?: unknown };
	};
	const clash = compilerOptions?.composite === true && compilerOptions.incremental === false;
	const own = Array.isArray(files) ? files.filter((file): file is string => typeof file === "string") : [];
	for (const file of own) {
		const path = posix.normalize(posix.join(posix.dirname(project), file));
		const resolved = escapes(path)
			? undefined
			: await run.input.env.canonicalPath(posix.join(root, path), run.context);
		if (resolved === undefined || (resolved.ok && !resolved.value.startsWith(`${root}/`))) {
			throw run.fail("toolFailed", `${project} resolves a file outside the checkout, so Melian ran no tsc on it`);
		}
	}
	if (own.length > 0) return [{ project, empty: false, clash }];
	const referenced = Array.isArray(references)
		? references.flatMap((reference: { path?: unknown }) =>
				typeof reference?.path === "string" ? [reference.path] : [],
			)
		: [];
	if (referenced.length === 0) return [{ project, empty: true, clash }];
	const projects: TscProject[] = [];
	for (const reference of referenced) {
		const resolved = posix.normalize(posix.join(posix.dirname(project), reference));
		if (escapes(resolved)) continue;
		const file = resolved.endsWith(".json") ? resolved : posix.join(resolved, "tsconfig.json");
		projects.push(...(await tscProjects(run, root, scratch, binary, file, seen)));
	}
	return projects;
}

// The first tsc that takes each option Melian keeps it from writing files with: --generateTrace came with 4.1.
const oldestTsc = "4.1.0";

async function runTsc(
	run: Run,
	root: string,
	scratch: string,
	binary: string,
	version: string,
	tracked: ReadonlySet<string>,
	notes: string[],
): Promise<ToolLog> {
	const { project } = run.input.settings as TscSettings;
	const projects = await tscProjects(run, root, scratch, binary, project);
	const nothing = () =>
		run.fail(
			"nothingToCheck",
			`tsc's effective configuration of ${project} lists no files and no references, so tsc checks nothing`,
		);
	if (projects.some((each) => each.project !== project))
		notes.push(`tsc checked ${projects.map(({ project }) => project).join(", ")}, which ${project} references.`);
	const dropped: string[] = [];
	const results: ToolLog["runs"][0]["results"] = [];
	let checked = 0;
	// A head's configuration can have tsc write build information and a trace anywhere, even under --noEmit. The command
	// line wins over it: the first goes to a link to /dev/null, and the second nowhere. A tsc that refuses one of these
	// options checks no types, and says so at the base as at the head, which would read as clean.
	if (!satisfies(version, `>=${oldestTsc}`, { includePrerelease: true }))
		throw run.fail("toolFailed", `tsc ${version} cannot be kept from writing files; install ${oldestTsc} or later`);
	// By the system's own `ln`: a relative entry in PATH could find one of the head's.
	const linked = await run.shell(`cd ${quote(scratch)} && command -p ln -s /dev/null tsc.tsbuildinfo`);
	if (linked.code !== 0) throw run.fail("toolFailed", `tsc was not run, since no link to /dev/null could be made`);
	// With --incremental, since tsc before 5.6 refuses --tsBuildInfoFile in a project without it. Not turned off with
	// --composite false, which would hide TS6307, a file that a composite project does not list.
	const writesNothing = `--tsBuildInfoFile ${quote(posix.join(scratch, "tsc.tsbuildinfo"))} --generateTrace null`;
	for (const [index, { project: each, empty, clash }] of projects.entries()) {
		const out = posix.join(scratch, `tsc-${index}.out`);
		const { code } = await run.shell(
			`cd ${quote(root)} && ${fileLimit} && ${quote(binary)} --noEmit ${clash ? "" : "--incremental"} ${writesNothing} --pretty false -p ${quote(each)} > ${quote(out)} 2>&1`,
		);
		const text = (await run.readOutput(out)) ?? "";
		// A diagnostic names its file by a prefix of its line; the revision's own file list says which prefix is a file.
		const before = dropped.length;
		const log = parseTscDiagnostics(
			text,
			{ root, version, project: each, exists: (path) => tracked.has(path) },
			dropped,
		);
		// tsc exits 1 or 2 when it reports diagnostics; a non-zero exit with none at all is a crash.
		const none = log.runs[0].results.length === 0 && dropped.length === before;
		if (code !== 0 && (none || (code !== 1 && code !== 2))) {
			throw run.fail(
				"toolFailed",
				`tsc exited with code ${code} on ${each}; run tsc --noEmit -p ${each} at ${run.input.commit.slice(0, 12)} to see why, since Melian keeps none of its output`,
			);
		}
		results.push(...log.runs[0].results);
		// tsc reports an error for most empty projects; one it ran without a word checked nothing.
		if (!(empty && none)) checked += 1;
	}
	if (checked === 0) throw nothing();
	if (dropped.length > 0) {
		const dependencies = dropped.filter((path) => path.split(/[\\/]/).includes("node_modules")).length;
		const outside = dropped.length - dependencies;
		notes.push(
			`tsc reported ${dropped.length} diagnostic(s) Melian does not review: ${dependencies} in node_modules and ${outside} outside the repository.`,
		);
	}
	return { version: "2.1.0", runs: [{ tool: { driver: { name: "tsc", version } }, results }] };
}

/** Where {@link runStaticTool} would take a tool from: the checkout's install, Melian's own, or neither. */
export type StaticToolSource =
	| { readonly from: "checkout" | "melian"; readonly path: string }
	| { readonly from: "missing" };

/**
 * Where {@link runStaticTool} takes `tool` from for the checkout at `repoRoot`, by the rule it applies on every run:
 * the checkout's `node_modules/.bin/<tool>` when git does not track that `node_modules`, and otherwise Melian's own.
 * For a host that reports readiness, such as `melian doctor`. Runs git in the Melian process, so pass only a checkout
 * the user trusts, never a revision's tree.
 */
export function staticToolSource(repoRoot: string, tool: StaticTool): StaticToolSource {
	if (tool === "enola") return { from: "missing" };
	const { bin, melian } = toolBinaries[tool];
	const own = posix.join(repoRoot, "node_modules", ".bin", bin);
	const tracked = spawnSync("git", ["-C", repoRoot, "ls-files", "--", "node_modules"], {
		encoding: "utf8",
		env: gitEnvironment(),
	});
	if (tracked.status === 0 && tracked.stdout === "" && existsSync(own)) return { from: "checkout", path: own };
	try {
		// Absent for Stryker, which Melian carries no copy of: calling it fails into the catch, as a missing install does.
		return { from: "melian", path: melian!() };
	} catch {
		return { from: "missing" };
	}
}

/**
 * The version of the `tool` {@link staticToolSource} names for the checkout at `repoRoot`, read from its package's
 * `package.json` before any run, so a key can name it as an input: the checkout's install, or Melian's own. It is
 * `unavailable` when there is no tool, or its manifest names no version.
 */
export function staticToolVersion(repoRoot: string, tool: Exclude<StaticTool, "enola" | "mutation">): string {
	const source = staticToolSource(repoRoot, tool);
	const { pkg } = toolBinaries[tool];
	try {
		const manifest =
			source.from === "checkout"
				? posix.join(repoRoot, "node_modules", pkg, "package.json")
				: source.from === "melian"
					? createRequire(import.meta.url).resolve(`${pkg}/package.json`)
					: undefined;
		if (manifest === undefined) return "unavailable";
		const { version } = JSON.parse(readFileSync(manifest, "utf8")) as { version?: unknown };
		return typeof version === "string" ? version : "unavailable";
	} catch {
		return "unavailable";
	}
}

/**
 * Runs one static tool on one commit, entirely inside `env`. Checks the commit out into a temporary worktree with
 * `git worktree add --detach`, runs the tool there, and removes the
 * worktree, whatever happens. The user's checkout is only read: its `node_modules` is linked into the worktree, so the
 * tool resolves the repository's dependencies. A `node_modules` the revision tracks is removed from the worktree and
 * named in the run's notes.
 *
 * Biome and tsc read that revision's configuration. They use the checkout's `node_modules/.bin/<tool>`, installed from
 * the lockfile, when the checkout does not track it, and otherwise Melian's dependency. Enola uses Melian's
 * manifest-pinned, verified cache executable and judges both revisions with policy copied from `input.base`
 * (or `input.commit` when no base is supplied), with executable providers disabled. Runtime is
 * bounded by `settings.timeout` and output by {@link staticOutputLimit}. tsc is skipped when the revision has no
 * `settings.project`.
 *
 * Throws core's `CheckError`: `worktreeFailed`, `toolMissing`, `toolFailed` for a crash or an unexpected exit,
 * `aborted` when `context` is cancelled, `timeout`, `outputTooLarge`, or `invalidOutput`. A failure never returns an empty log.
 */
export async function runStaticTool(input: StaticRunInput, context: Context): Promise<StaticRun> {
	const run = new Run(input, context);
	const { repoRoot, commit, tool } = input;
	if (tool === "mutation" && input.headCode === undefined)
		return {
			status: "skipped",
			reason: mutationSkips.headNotAllowed("the caller did not say this head's code may run here"),
			cause: "headNotAllowed",
		};
	// Before the worktree and the check for Stryker: a change with nothing to judge needs neither.
	if (tool === "mutation" && input.revision !== undefined && !MutationRun.judges(input.revision))
		return { status: "skipped", reason: mutationSkips.noProductionLines, cause: "noProductionLines" };
	return run.inWorktree(async (root, scratch) => {
		if (tool === "tsc") {
			const { project } = input.settings as TscSettings;
			if (escapes(posix.normalize(project))) {
				throw run.fail("toolFailed", `static.tsc.project ${project} is outside the repository`);
			}
			if (await missingTscProject(root, project, input.env, context)) {
				return { status: "skipped", reason: `${commit} has no ${project}` };
			}
		}
		if (tool === "enola") {
			const tools = input.tools ?? (await ToolProvisioning.open(repoRoot, { env: input.environment ?? {} }));
			return await (await EnolaRun.open(run, root, scratch, tools)).check();
		}
		const files = await trackedFiles(run, root, posix.join(scratch, "files"));
		const notes: string[] = [];
		// A tracked node_modules would let the head supply the dependencies, plugins, and type libraries the tool loads.
		for (const directory of trackedModules(files)) {
			notes.push(`${tool} ignored ${directory}, which ${commit.slice(0, 12)} tracks.`);
			await run.shell(`rm -rf ${quote(posix.join(root, directory))}`);
		}
		// The checkout's node_modules is an install from its lockfile, unless the checkout tracks it, as it does when the
		// head under review is what is checked out.
		const checkoutModules = posix.join(repoRoot, "node_modules");
		const checkoutTracked = await trackedFiles(run, repoRoot, posix.join(scratch, "checkout"), "-- node_modules");
		if (checkoutTracked.length > 0) notes.push(`${tool} ignored the checkout's node_modules, which git tracks.`);
		const installed =
			checkoutTracked.length === 0 && (await run.exists(checkoutModules)) ? checkoutModules : undefined;
		if (installed !== undefined) await linkInstall(run, root, scratch, notes);
		if (
			tool === "mutation" &&
			!(installed !== undefined && (await run.exists(posix.join(installed, ".bin", "stryker"))))
		) {
			return { status: "skipped", reason: strykerNotInstalled };
		}
		const binary = await binaryFor(run, installed);
		const version = await versionOf(run, binary);
		if (tool === "mutation") return new MutationRun(run, root, scratch, binary, version, notes).check();
		const log =
			tool === "biome"
				? await runBiome(run, root, scratch, binary, version)
				: await runTsc(run, root, scratch, binary, version, new Set(files), notes);
		return { status: "ran", log, notes };
	});
}

// Each worktree is locked with the adding process's ID, so a later run can tell a crashed run's worktree from a live one.
const lockReason = `melian-static pid ${process.pid}`;

// Cleanup runs even when the caller cancelled, so it never takes the caller's context: a cancelled context makes every
// command return at once, and the worktree would stay registered.
async function removeWorktree(run: Run, scratch: string): Promise<void> {
	const cleanup = new Run({ ...run.input, settings: { ...run.input.settings, timeout: 60 } }, backgroundContext);
	for (const root of [posix.join(scratch, "base", "tree"), posix.join(scratch, "tree")]) {
		try {
			await cleanup.worktreeCommand(cleanup.git(`worktree remove --force --force ${quote(root)}`));
		} catch {
			// Best effort: a cleanup failure must not replace the run's result or error.
		}
	}
	await run.input.env.remove(scratch, { recursive: true, force: true }, backgroundContext);
}

// A run killed with SIGKILL leaves its worktree registered and its directory in place, which `git worktree prune`
// cannot remove. Any Melian worktree whose locking process is gone is removed before a new one is added.
async function removeStaleWorktrees(run: Run, scratch: string): Promise<void> {
	const listing = posix.join(scratch, "worktrees");
	const listed = await run.worktreeCommand(
		`${git(run.input.repoRoot, "worktree list --porcelain -z")} > ${quote(listing)}`,
	);
	if (listed.code !== 0) throw run.fail("worktreeFailed", `git worktree list failed: ${listed.output}`);
	for (const record of ((await run.readOutput(listing)) ?? "").split("\0\0")) {
		const fields = record.split("\0");
		const path = fields.find((field) => field.startsWith("worktree "))?.slice("worktree ".length);
		if (path === undefined || posix.basename(path) !== "tree") continue;
		const parent = posix.dirname(path);
		const owner = posix.basename(parent) === "base" ? posix.dirname(parent) : parent;
		if (!posix.basename(owner).startsWith("melian-static-") || owner === scratch) continue;
		const lock = fields.find((field) => field.startsWith("locked "))?.slice("locked ".length) ?? "";
		const pid = /^melian-static pid (\d+)$/.exec(lock)?.[1];
		// Never pid 0 or 1: `kill -0 0` asks about this process's own group, and a lock naming either is no run's.
		if (pid !== undefined && Number(pid) > 1 && (await run.shell(`kill -0 ${pid} 2> /dev/null`)).code === 0) continue;
		await removeWorktree(run, owner);
	}
}
