// Makes the one package a release publishes. It carries the workspace packages the command needs, so none of them is
// published, as docs/decisions/2027-01-02-one-published-package.md says. npm reads an `overrides` entry from the root
// project alone, so whoever installs Melian would get the zod 3 that sandbox-runtime asks for. The package therefore
// carries sandbox-runtime and what it needs too, with the zod this repository locks, as
// docs/decisions/2027-01-01-the-published-package-carries-sandbox-runtime.md says.
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, cpSync, globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { satisfies, validRange } from "semver";

const command = "melian";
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

// The command's package and every workspace package it needs, by name, from the tarballs in `directory`.
function unpackAll(directory, scratch) {
	const unpacked = new Map(
		globSync("*.tgz", { cwd: directory }).map((archive) => {
			const to = join(scratch, "packed", archive);
			mkdirSync(to, { recursive: true });
			execFileSync("tar", ["xzf", join(directory, archive), "-C", to]);
			const manifest = readJson(join(to, "package/package.json"));
			return [manifest.name, { manifest, path: join(to, "package") }];
		}),
	);
	const needed = new Set([command]);
	for (const name of needed)
		for (const dependency of Object.keys(unpacked.get(name).manifest.dependencies ?? {}))
			if (unpacked.has(dependency)) needed.add(dependency);
	return [...needed].map((name) => unpacked.get(name));
}

// Packs one package from the tarballs in `packed`, writes it to `directory`, and returns its path. `release` is the
// version and the commit a release names. It throws unless the package holds just what those tarballs and the install
// hold, but for a NOTICE, the command's own manifest, and zod's range in sandbox-runtime's.
export function onePackage({ root, packed, directory, release }) {
	const scratch = mkdtempSync(join(tmpdir(), "melian-pack-"));
	try {
		const [{ manifest: own, path: source }, ...inner] = unpackAll(packed, scratch);
		const { packages, zod } = install(root, join(scratch, "install"));
		const given = join(scratch, "given/package");
		cpSync(source, given, { recursive: true });
		copyFileSync(join(root, "LICENSE"), join(given, "LICENSE"));
		for (const { manifest, path } of inner)
			cpSync(path, join(given, "node_modules", manifest.name), { recursive: true });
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
		// pnpm gives a package only what its own manifest names, so this one names what the packages inside it need.
		for (const { manifest } of inner)
			for (const [name, version] of Object.entries(manifest.dependencies ?? {})) {
				own.dependencies[name] ??= version;
				if (own.dependencies[name] !== version)
					throw new Error(
						`${manifest.name} needs ${name} ${version}, and another package ${own.dependencies[name]}`,
					);
			}
		own.files.push("NOTICE");
		own.bundleDependencies = [...inner.map(({ manifest }) => manifest.name), runtime];
		// The repository's own packages are private, so that npm refuses to publish a folder. This one is for publishing.
		for (const field of ["private", "scripts", "devDependencies"]) delete own[field];
		if (release !== undefined) Object.assign(own, { version: release.version, gitHead: release.commit });
		writeFileSync(join(edited, "package.json"), `${JSON.stringify(own, null, "\t")}\n`);

		const output = execFileSync("npm", ["pack", "--ignore-scripts", "--json", "--pack-destination", scratch], {
			cwd: edited,
			encoding: "utf8",
		});
		const [{ filename }] = JSON.parse(output);
		mkdirSync(join(scratch, "shipped"));
		execFileSync("tar", ["xzf", join(scratch, filename), "-C", join(scratch, "shipped")]);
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
		for (const [name, expected] of [
			[path, manifest],
			["package.json", own],
		])
			if (!isDeepStrictEqual(readJson(join(scratch, "shipped/package", name)), expected))
				throw new Error(`npm changed ${name} as it packed it`);
		copyFileSync(join(scratch, filename), join(directory, filename));
		return join(directory, filename);
	} finally {
		rmSync(scratch, { recursive: true });
	}
}
