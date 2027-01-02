// npm reads an `overrides` entry from the root project alone, so whoever installs Melian would get the zod 3 that
// sandbox-runtime asks for. Melian's pipeline package therefore carries sandbox-runtime and what it needs, with the zod
// this repository locks. docs/decisions/2027-01-01-the-published-package-carries-sandbox-runtime.md says why.
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, cpSync, globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { satisfies, validRange } from "semver";

const runtime = "@anthropic-ai/sandbox-runtime";
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

// What the lockfile under `root` gives sandbox-runtime, in `directory`, where npm checks each package's hash as it
// installs it. The checkout's own node_modules is never read, since a file there can have changed since its install.
function install(root, directory) {
	for (const path of [
		"package.json",
		"package-lock.json",
		".npmrc",
		...globSync("packages/*/package.json", { cwd: root }),
	])
		cpSync(join(root, path), join(directory, path));
	const npm = (...args) => execFileSync("npm", args, { cwd: directory, encoding: "utf8" });
	npm("ci", "--ignore-scripts", "--omit=dev", "--no-audit", "--no-bin-links", "--workspace=packages/pipeline");
	const query = (selector) => JSON.parse(npm("query", selector));
	const self = `[name="${runtime}"]`;
	return { packages: query(`${self}, ${self} *`), zod: query(`${self} > [name="zod"]`)[0].version };
}

// Puts the copy inside `tarball`, the pipeline package's. It throws unless the new tarball holds just what the old one and
// the install hold, but for a NOTICE, our own manifest, and zod's range in sandbox-runtime's.
export function carrySandboxRuntime({ root, tarball }) {
	const scratch = mkdtempSync(join(tmpdir(), "melian-pack-"));
	const unpack = (archive, name) => {
		mkdirSync(join(scratch, name));
		execFileSync("tar", ["xzf", archive, "-C", join(scratch, name)]);
		return join(scratch, name, "package");
	};
	try {
		const { packages, zod } = install(root, join(scratch, "install"));
		const given = unpack(tarball, "given");
		for (const { location } of packages)
			cpSync(join(scratch, "install", location), join(given, location), { recursive: true });

		const path = join("node_modules", runtime, "package.json");
		const manifest = readJson(join(given, path));
		const range = manifest.dependencies?.zod;
		if (validRange(range) === null) throw new Error(`${runtime} names no range for zod in its dependencies`);
		if (satisfies(zod, range))
			throw new Error(`${runtime} now accepts zod ${zod}, so Melian need not carry it: remove the copy`);
		manifest.dependencies.zod = zod;

		const edited = join(scratch, "edited");
		cpSync(given, edited, { recursive: true });
		writeFileSync(join(edited, path), `${JSON.stringify(manifest, null, 2)}\n`);
		// The licences ask that a copy keep its notices, which lie in each package's folder, and that a change be named.
		const names = packages.map(({ name, version }) => `- ${name} ${version}`);
		writeFileSync(
			join(edited, "NOTICE"),
			`This package carries a copy of these, each with its licence in its folder under node_modules:\n\n${names.join("\n")}\n\nMelian changed one thing: the version of zod that ${runtime}'s package.json asks for.\n`,
		);
		const own = readJson(join(edited, "package.json"));
		own.files.push("NOTICE");
		own.bundleDependencies = [runtime];
		writeFileSync(join(edited, "package.json"), `${JSON.stringify(own, null, "\t")}\n`);

		const packed = execFileSync("npm", ["pack", "--ignore-scripts", "--json", "--pack-destination", scratch], {
			cwd: edited,
			encoding: "utf8",
		});
		const result = join(scratch, JSON.parse(packed)[0].filename);
		const shipped = unpack(result, "shipped");
		// git compares each file's bytes and whether it can be run, and quotes an odd name. A setting could hide a changed
		// line ending, so it reads none of the user's, the system's, or a repository's around the temporary folder.
		const compared = spawnSync("git", ["diff", "--no-index", "--name-status", "given", "shipped"], {
			cwd: scratch,
			encoding: "utf8",
			env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_CEILING_DIRECTORIES: dirname(scratch) },
		});
		const allowed = `A\tshipped/package/NOTICE\nM\tgiven/package/${path}\nM\tgiven/package/package.json\n`;
		if (compared.status !== 1 || compared.stdout !== allowed)
			throw new Error(`the package differs from what npm installed:\n${compared.stdout}${compared.stderr}`);
		if (!isDeepStrictEqual(readJson(join(shipped, path)), manifest))
			throw new Error(`${runtime}'s package.json differs from what npm installed in more than zod's range`);
		copyFileSync(result, tarball);
	} finally {
		rmSync(scratch, { recursive: true });
	}
}
