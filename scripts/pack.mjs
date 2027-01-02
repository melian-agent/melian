// Packs the commit this checkout is at as the one package a release publishes, `melian`, into a directory it makes.
// docs/decisions/2027-01-02-one-published-package.md says why it is one, and how it is laid out. Everything happens in
// a fresh copy of the commit, so nothing else the checkout holds can reach the package: a change in no commit, the
// output of an older build, or a file in its node_modules. Usage: npm run pack -- <directory> [--version <version>]
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
	copyFileSync,
	cpSync,
	globSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { satisfies, valid, validRange } from "semver";

const runtime = "@anthropic-ai/sandbox-runtime";
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

const { positionals, values } = parseArgs({ allowPositionals: true, options: { version: { type: "string" } } });
if (positionals.length !== 1 || (values.version !== undefined && valid(values.version) !== values.version)) {
	console.error("Usage: npm run pack -- <directory> [--version <version>]");
	process.exit(64);
}
const checkout = fileURLToPath(new URL("..", import.meta.url));
const directory = resolve(process.env.INIT_CWD ?? process.cwd(), positionals[0]);

const scratch = mkdtempSync(join(tmpdir(), "melian-pack-"));
const root = join(scratch, "root");
// A caller such as a git hook names its own repository in GIT_*, which git would read instead of ours. Git reads none of
// the user's settings or the system's, or their attributes, since one could change a line ending as it writes the copy.
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
Object.assign(env, {
	GIT_CONFIG_GLOBAL: "/dev/null",
	GIT_CONFIG_NOSYSTEM: "1",
	GIT_ATTR_NOSYSTEM: "1",
	GIT_CONFIG_COUNT: "1",
	GIT_CONFIG_KEY_0: "core.attributesFile",
	GIT_CONFIG_VALUE_0: "/dev/null",
});
const run = (command, args, cwd = root) =>
	execFileSync(command, args, {
		cwd,
		env,
		encoding: "utf8",
		maxBuffer: 2 ** 28,
	});

// The copy, with what its lockfile gives it, where npm checks each package's hash as it installs it.
function checkOut() {
	mkdirSync(root);
	run("git", ["init", "--quiet"]);
	run("git", ["fetch", "--quiet", "--depth=1", "--no-tags", checkout, "HEAD"]);
	run("git", ["checkout", "--quiet", "--detach", "FETCH_HEAD"]);
	// Git quotes an odd name, so none reaches the terminal as it is.
	const link = run("git", ["ls-files", "--stage"])
		.split("\n")
		.find((entry) => entry.startsWith("120000"));
	if (link !== undefined)
		throw new Error(`the commit holds a link, whose target could be any file: ${link.split("\t")[1]}`);
	run("npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund"]);
	return run("git", ["rev-parse", "HEAD"]).trim();
}

// The command's package and every workspace package it needs, as npm packs each, with the command's first.
function build() {
	run("npm", ["run", "build"]);
	copyFileSync(join(root, "tools.yaml"), join(root, "packages/pipeline/tools.yaml"));
	copyFileSync(join(root, ".npmrc"), join(root, "packages/pipeline/release-policy.npmrc"));
	const packed = join(scratch, "packed");
	mkdirSync(packed);
	run("npm", ["pack", "--workspaces", "--ignore-scripts", "--pack-destination", packed]);
	const unpacked = new Map(
		globSync("*.tgz", { cwd: packed }).map((archive) => {
			const to = join(scratch, "unpacked", archive);
			mkdirSync(to, { recursive: true });
			run("tar", ["xzf", join(packed, archive), "-C", to]);
			const manifest = readJson(join(to, "package/package.json"));
			return [manifest.name, { manifest, path: join(to, "package") }];
		}),
	);
	const needed = new Set(["melian"]);
	for (const name of needed)
		for (const dependency of Object.keys(unpacked.get(name).manifest.dependencies ?? {}))
			if (unpacked.has(dependency)) needed.add(dependency);
	return [...needed].map((name) => unpacked.get(name));
}

// npm reads an `overrides` entry from the root project alone, so whoever installs Melian would get the zod 3 that
// sandbox-runtime asks for. It therefore travels inside, and what it needs is named by the package, with the zod this
// repository locks: docs/decisions/2027-01-01-the-published-package-carries-sandbox-runtime.md.
function sandboxRuntime() {
	const query = (selector) => JSON.parse(run("npm", ["query", selector]));
	const [{ location, dependencies = {} }] = query(`[name="${runtime}"]`);
	const needs = Object.fromEntries(query(`[name="${runtime}"] > *`).map(({ name, version }) => [name, version]));
	if (validRange(dependencies.zod) === null) throw new Error(`${runtime} names no range for zod in its dependencies`);
	if (satisfies(needs.zod, dependencies.zod))
		throw new Error(`${runtime} now accepts zod ${needs.zod}, so Melian need not carry it: name it as a dependency`);
	return { manifest: { name: runtime, dependencies: needs }, path: join(root, location) };
}

// Each file under `folder`, with its hash and whether it can be run. No tool's settings can hide a difference here.
function contents(folder) {
	return new Map(
		readdirSync(folder, { recursive: true, withFileTypes: true })
			.filter((entry) => !entry.isDirectory())
			.map((entry) => {
				const path = join(entry.parentPath, entry.name);
				const { mode } = lstatSync(path);
				const hash = createHash("sha256").update(readFileSync(path)).digest("hex");
				return [relative(folder, path), `${hash} ${Boolean(mode & 0o111)}`];
			}),
	);
}

// npm treats packages in a package's own node_modules as bundled. It then leaves every other package it nests there as
// an empty folder, which breaks a global install. Node looks in any node_modules above a file, so these lie in dist's.
function assemble([{ manifest: own, path }, ...inside], commit) {
	const given = join(scratch, "given/package");
	cpSync(path, given, { recursive: true });
	copyFileSync(join(root, "LICENSE"), join(given, "LICENSE"));
	for (const { manifest, path } of inside)
		cpSync(path, join(given, "dist/node_modules", manifest.name), {
			recursive: true,
			filter: (from) => from !== join(path, "node_modules"),
		});

	const edited = join(scratch, "edited");
	cpSync(given, edited, { recursive: true });
	const carried = new Set(inside.map(({ manifest }) => manifest.name));
	const dependencies = {};
	for (const { name: by, dependencies: needs = {} } of [own, ...inside.map(({ manifest }) => manifest)])
		for (const [name, version] of Object.entries(needs)) {
			if (carried.has(name)) continue;
			dependencies[name] ??= version;
			if (dependencies[name] !== version)
				throw new Error(`${by} needs ${name} ${version}, and another package ${dependencies[name]}`);
		}
	// The repository's own packages are private, so that npm refuses to publish a folder. This one is for publishing.
	const { private: _, scripts: __, devDependencies: ___, ...kept } = own;
	const manifest = { ...kept, version: values.version ?? own.version, gitHead: commit, dependencies };
	writeFileSync(join(edited, "package.json"), `${JSON.stringify(manifest, null, "\t")}\n`);

	const [{ filename }] = JSON.parse(
		run("npm", ["pack", "--ignore-scripts", "--json", "--pack-destination", scratch], edited),
	);
	mkdirSync(join(scratch, "shipped"));
	run("tar", ["xzf", join(scratch, filename), "-C", join(scratch, "shipped")]);
	const [before, after] = [given, join(scratch, "shipped/package")].map(contents);
	const differs = [...new Set([...before.keys(), ...after.keys()])].filter(
		(name) => name !== "package.json" && before.get(name) !== after.get(name),
	);
	if (differs.length > 0) throw new Error(`the package differs from what went in: ${JSON.stringify(differs.sort())}`);
	if (!isDeepStrictEqual(readJson(join(scratch, "shipped/package/package.json")), manifest))
		throw new Error("npm changed package.json as it packed it");
	return filename;
}

try {
	const commit = checkOut();
	console.log(`packing ${commit}; a change in no commit is left out`);
	const filename = assemble([...build(), sandboxRuntime()], commit);
	mkdirSync(dirname(directory), { recursive: true });
	// Renamed into place, which fails when the directory holds anything, so one release never joins another.
	const aside = `${directory}-${randomUUID()}`;
	mkdirSync(aside);
	try {
		copyFileSync(join(scratch, filename), join(aside, filename));
		renameSync(aside, directory);
	} catch (error) {
		rmSync(aside, { recursive: true });
		throw error;
	}
} finally {
	rmSync(scratch, { recursive: true });
}
