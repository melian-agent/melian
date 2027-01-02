// npm reads an `overrides` entry from the root project alone, so whoever installs Melian would get the zod 3 that
// sandbox-runtime asks for. Melian's pipeline package therefore carries sandbox-runtime and what it needs, with the zod
// this repository locks. docs/decisions/2027-01-01-the-published-package-carries-sandbox-runtime.md says why.
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, cpSync, globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { satisfies } from "semver";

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
	return JSON.parse(npm("query", `[name="${runtime}"], [name="${runtime}"] *`));
}

// Puts the copy inside `tarball`, the pipeline package's. The folder it packs holds what the old tarball and the install
// hold, but for zod's range in sandbox-runtime's manifest, two fields of ours, and the NOTICE that says so. It throws
// unless the new tarball holds just what that folder does.
export function carrySandboxRuntime({ root, tarball }) {
	const scratch = mkdtempSync(join(tmpdir(), "melian-pack-"));
	const unpack = (archive, name) => {
		mkdirSync(join(scratch, name));
		execFileSync("tar", ["xzf", archive, "-C", join(scratch, name)]);
		return join(scratch, name, "package");
	};
	try {
		const packages = install(root, join(scratch, "install"));
		const stage = unpack(tarball, "stage");
		for (const { location } of packages)
			cpSync(join(scratch, "install", location), join(stage, location), { recursive: true });

		const { version } = packages.find(({ name }) => name === "zod");
		const path = join(stage, "node_modules", runtime, "package.json");
		const text = readFileSync(path, "utf8");
		const manifest = JSON.parse(text);
		const range = manifest.dependencies.zod;
		if (satisfies(version, range))
			throw new Error(`${runtime} now accepts zod ${version}, so Melian need not carry it: remove the copy`);
		manifest.dependencies.zod = version;
		const edited = `${JSON.stringify(manifest, null, 2)}\n`;
		if (edited !== text.replace(`"zod": "${range}"`, `"zod": "${version}"`))
			throw new Error(`changing the zod that ${runtime}'s package.json asks for would change more than one line`);
		writeFileSync(path, edited);
		// The licences ask that a copy keep its notices, which lie in each package's folder, and that a change be named.
		const names = packages.map(({ name, version }) => `- ${name} ${version}`);
		writeFileSync(
			join(stage, "NOTICE"),
			`This package carries a copy of these, each with its licence in its folder under node_modules:\n\n${names.join("\n")}\n\nMelian changed one line: the version of zod that ${runtime}'s package.json asks for.\n`,
		);
		const own = readJson(join(stage, "package.json"));
		own.files.push("NOTICE");
		own.bundleDependencies = [runtime];
		writeFileSync(join(stage, "package.json"), `${JSON.stringify(own, null, "\t")}\n`);

		const packed = execFileSync("npm", ["pack", "--ignore-scripts", "--json", "--pack-destination", scratch], {
			cwd: stage,
			encoding: "utf8",
		});
		const result = join(scratch, JSON.parse(packed)[0].filename);
		unpack(result, "shipped");
		// git compares each file's bytes and whether it can be run, and quotes an odd name. A setting could hide a changed
		// line ending, so it reads none of the user's, the system's, or a repository's around the temporary folder.
		const compared = spawnSync("git", ["diff", "--no-index", "--name-status", "stage", "shipped"], {
			cwd: scratch,
			encoding: "utf8",
			env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_CEILING_DIRECTORIES: dirname(scratch) },
		});
		if (compared.status !== 0)
			throw new Error(`the packed copy differs from what npm installed:\n${compared.stdout}${compared.stderr}`);
		copyFileSync(result, tarball);
	} finally {
		rmSync(scratch, { recursive: true });
	}
}
