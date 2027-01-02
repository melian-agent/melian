// Builds every workspace package and makes the one package a release publishes, in a directory it makes, with lifecycle
// scripts off, so a release depends neither on prepack running nor on the user's ignore-scripts setting. A release names
// its version, and is packed from a commit alone. Usage: npm run pack -- <dir> [--version <version>]
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { valid } from "semver";
import { onePackage } from "./one-package.mjs";

const { positionals, values } = parseArgs({ allowPositionals: true, options: { version: { type: "string" } } });
const { version } = values;
if (positionals.length !== 1 || (version !== undefined && valid(version) !== version)) {
	console.error("Usage: npm run pack -- <directory> [--version <version>]");
	process.exit(64);
}
const root = fileURLToPath(new URL("..", import.meta.url));
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
const directory = resolve(process.env.INIT_CWD ?? process.cwd(), positionals[0]);
mkdirSync(dirname(directory), { recursive: true });
// Renamed into place once the package is ready, which fails when the directory holds anything. So a failed pack leaves
// no tarball, and one release never joins another.
const aside = mkdtempSync(`${directory}-`);
const npm = (...args) => execFileSync("npm", args, { cwd: root, stdio: "inherit" });
try {
	const commit = version && git("rev-parse", "HEAD");
	npm("run", "build");
	copyFileSync(join(root, "tools.yaml"), join(root, "packages/pipeline/tools.yaml"));
	copyFileSync(join(root, ".npmrc"), join(root, "packages/pipeline/release-policy.npmrc"));
	const packed = join(aside, "packed");
	mkdirSync(packed);
	npm("pack", "--workspaces", "--ignore-scripts", "--pack-destination", packed);
	// Asked once everything is packed, so that a file changed during the build is seen too.
	if (version && git("status", "--porcelain", "--untracked-files=all") !== "")
		throw new Error("a release is packed from a commit, and this checkout has changes that are not in one");
	onePackage({ root, packed, directory: aside, release: version && { version, commit } });
	rmSync(packed, { recursive: true });
	renameSync(aside, directory);
} catch (error) {
	rmSync(aside, { recursive: true });
	throw error;
}
