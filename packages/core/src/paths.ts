import { homedir } from "node:os";
import { isAbsolute, join, posix, relative, resolve, sep } from "node:path";
import { enolaPolicyDirectories, enolaPolicyFiles, enolaPolicyPattern } from "./enola-paths.ts";
import { OutsideRepositoryError } from "./errors.ts";

/**
 * The most bytes, as {@link pathBytes} counts them, the path of a file a change or a finding names may take. A finding
 * holds its path up to 25 times over, percent-encoding included, so a longer one could make a review's findings too large
 * to store.
 */
export const maxPathBytes = 512;

/** The bytes `path` takes in a stored record, quotes aside: JSON writes some characters in two bytes, and some in six. */
export function pathBytes(path: string): number {
	return Buffer.byteLength(JSON.stringify(path)) - 2;
}

/**
 * Where Melian's files live, relative to a directory in the repository. `melian.yaml` and `.melian/` may sit in any
 * directory; `standards` and `lenses` resolve nearest-first like `melian.yaml`. `knowledge` is read only at the root.
 * `localConfig` and `secrets`, beside the root `melian.yaml`, are a maintainer's own, read only from the working tree.
 */
export const melianPaths = {
	config: "melian.yaml",
	localConfig: "melian.local.yaml",
	secrets: "melian.secrets.yaml",
	home: ".melian",
	lenses: ".melian/lenses",
	standards: ".melian/standards",
	knowledge: ".melian/knowledge",
} as const;

// Case-insensitive filesystems open a committed case variant under the canonical policy name too.
const policyNames = new Set<string>([
	melianPaths.config,
	"agents.md",
	"claude.md",
	melianPaths.localConfig,
	melianPaths.secrets,
]);

/** The names of the files a package manager installs from: npm's, Yarn's, pnpm's and Bun's. */
export const lockfileNames: readonly string[] = [
	"package-lock.json",
	"npm-shrinkwrap.json",
	"yarn.lock",
	"pnpm-lock.yaml",
	"bun.lock",
	"bun.lockb",
];

/**
 * The names of the files that configure a static tool, in any directory. The head's copy drives the tool's run on the
 * head, so a change to one is a change to what judges the head.
 */
export const analyserConfigNames = [
	"biome.json",
	"biome.jsonc",
	"tsconfig*.json",
	"package.json",
	...lockfileNames,
	".eslintrc*",
	"eslint.config.*",
	"stryker.config.*",
	"vitest.stryker.config.*",
	"vitest.stryker.setup*",
	"vitest.config.*",
	"vitest.setup*",
	"stryker.setup*",
	"stryker-test-names.*",
	...enolaPolicyFiles,
	...enolaPolicyDirectories.map((directory) => `${directory}/**`),
];

const analyserConfig =
	/^(?:biome\.jsonc?|tsconfig.*\.json|package\.json|\.eslintrc.*|eslint\.config\..*|stryker\.config\..*|vitest\.stryker\.config\..*|vitest\.stryker\.setup.*|vitest\.config\..*|vitest\.setup.*|stryker\.setup.*|stryker-test-names\..*)$/;

// Whether a repository-relative path configures a static tool, by its name alone.
export function isAnalyserConfig(path: string): boolean {
	const lower = path.toLowerCase();
	const name = lower.split("/").at(-1)!;
	return analyserConfig.test(name) || lockfileNames.includes(name) || enolaPolicyPattern.test(lower);
}

/** Whether `path` is a lens's own file: `<scope>/.melian/lenses/<name>/LENS.md`, or the same under `.agents/`. */
export function isLensFile(path: string): boolean {
	const [file, , directory, owner] = path.toLowerCase().split("/").reverse();
	return file === "lens.md" && directory === "lenses" && (owner === ".melian" || owner === ".agents");
}

// Whether a repository-relative path steers Melian: a melian.yaml, a standards file, anything under a .melian/, or a
// static tool's configuration.
export function isPolicyFile(path: string): boolean {
	const segments = path.toLowerCase().split("/");
	return (
		policyNames.has(segments.at(-1)!) ||
		isLensFile(path) ||
		segments.slice(0, -1).includes(melianPaths.home) ||
		isAnalyserConfig(path)
	);
}

// A path given to a loader, absolute or relative to the root, as a repository-relative path with forward slashes.
export function repoPath(repoRoot: string, path: string): string {
	const root = resolve(repoRoot);
	const fromRoot = relative(root, resolve(root, path));
	if (fromRoot === ".." || fromRoot.startsWith(`..${sep}`) || isAbsolute(fromRoot))
		throw new OutsideRepositoryError(path, root);
	return fromRoot.split(sep).join("/");
}

// Nearest first, ending with "" for the root. Walking segments, never the filesystem, always ends.
export function directoriesUpToRoot(path: string, isDirectory: boolean): string[] {
	const segments = path === "" ? [] : path.split("/");
	if (!isDirectory) segments.pop();
	return segments.map((_, index) => segments.slice(0, segments.length - index).join("/")).concat("");
}

// A lens path glob written relative to `directory`, made repository-relative: `./src/**` from `services/pay` is
// `services/pay/src/**`, a leading `/` is relative to `directory` too, and a leading `!` is kept. Undefined when `..`
// climbs out of the repository, so each caller can name the file and field in its own error.
export function anchorGlob(directory: string, glob: string): string | undefined {
	const negated = glob.startsWith("!");
	const pattern = (negated ? glob.slice(1) : glob).replace(/^\/+/, "");
	const anchored = posix.normalize(posix.join(directory, pattern));
	if (anchored === ".." || anchored.startsWith("../")) return undefined;
	return `${negated ? "!" : ""}${anchored}`;
}

// What is wrong with a glob the engine would read literally, as the words that follow `"<key>" has <glob>` in an error;
// undefined when the glob is fine. Braces and character classes would match nothing, and so would a trailing `/`.
export function globShapeProblem(glob: string): string | undefined {
	if (/[{}[\]]/.test(glob)) return "; globs do not support braces or character classes, so list each glob";
	// A gitignore habit: `secrets/` reads as the directory, but a glob matches whole paths.
	if (glob.endsWith("/")) return `, which matches no file; write ${glob.replace(/\/+$/, "")}/**`;
	return undefined;
}

/**
 * The user's own Melian files, for every repository: the preference file, which takes `melian.yaml`'s schema, and the
 * secrets file. They live in `$XDG_CONFIG_HOME/melian/`, or `~/.config/melian/` when that is unset.
 */
export function userFiles(env: NodeJS.ProcessEnv = process.env): { readonly config: string; readonly secrets: string } {
	const base =
		env.XDG_CONFIG_HOME === undefined || env.XDG_CONFIG_HOME === ""
			? join(homedir(), ".config")
			: env.XDG_CONFIG_HOME;
	const directory = join(base, "melian");
	return { config: join(directory, "config.yaml"), secrets: join(directory, "secrets.yaml") };
}
