// npm reads an `overrides` entry from the root project alone, so whoever installs Melian would get the zod 3 that
// sandbox-runtime asks for. Melian's pipeline package therefore carries sandbox-runtime and what it needs, with the zod
// this repository installs. docs/decisions/2027-01-01-the-published-package-carries-sandbox-runtime.md says why.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	constants,
	copyFileSync,
	cpSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { satisfies } from "semver";

const runtime = "@anthropic-ai/sandbox-runtime";
// A package's author names its files, so a refusal shows every character but printable ASCII as its code.
const shown = (path) =>
	JSON.stringify(path).replace(
		/[^ -~]/g,
		(character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
	);
// JSON.parse would quote the file, whose text its author chose too.
function readJson(path) {
	const text = readFileSync(path, "utf8");
	try {
		return JSON.parse(text);
	} catch {
		throw new Error(`${shown(path)} is not JSON`);
	}
}
const digest = (content) => createHash("sha256").update(content).digest("hex");

// Each file under `directory` by its path there, and what makes two alike: its bytes and whether it can be run.
function contents(directory, skip) {
	if (!lstatSync(directory).isDirectory()) throw new Error(`${shown(directory)} is not a directory`);
	const found = new Map();
	const walk = (folder) => {
		for (const entry of readdirSync(folder, { withFileTypes: true })) {
			const path = join(folder, entry.name);
			if (path === skip) continue;
			if (entry.isDirectory()) walk(path);
			else if (entry.isFile())
				found.set(
					relative(directory, path),
					`${(statSync(path).mode & 0o111) !== 0} ${digest(readFileSync(path))}`,
				);
			else throw new Error(`${shown(path)} is neither a file nor a directory`);
		}
	};
	walk(directory);
	return found;
}

// sandbox-runtime and every package the lockfile gives it, each as npm installed it under `root`.
function installed(root) {
	const packages = JSON.parse(
		execFileSync("npm", ["query", "--package-lock-only", `[name="${runtime}"], [name="${runtime}"] *`], {
			cwd: root,
			encoding: "utf8",
		}),
	);
	const locked = readJson(join(root, "package-lock.json")).packages;
	const present = readJson(join(root, "node_modules/.package-lock.json")).packages;
	return packages.map(({ location }) => {
		if (!location.startsWith("node_modules/"))
			throw new Error(`${shown(location)} is not in the root's node_modules`);
		const path = join(root, location, "package.json");
		const manifest = existsSync(path) ? readJson(path) : undefined;
		if (
			!locked[location].integrity ||
			!isDeepStrictEqual(present[location], locked[location]) ||
			manifest?.version !== locked[location].version
		)
			throw new Error(`${shown(location)} is not what package-lock.json names; run npm ci`);
		return { location, name: manifest.name, version: manifest.version, license: manifest.license };
	});
}

// Writes `tarball`, the pipeline package's, into `destination` with the copy inside. It throws, and writes nothing there,
// unless the new tarball holds just what the old one and npm's install under `root` hold, but for zod's range in
// sandbox-runtime's manifest, two fields of ours, and the NOTICE that says so.
export function carrySandboxRuntime({ root, tarball, destination }) {
	const scratch = mkdtempSync(join(tmpdir(), "melian-pack-"));
	const unpack = (archive, name) => {
		mkdirSync(join(scratch, name));
		execFileSync("tar", ["xzf", archive, "-C", join(scratch, name)]);
		return join(scratch, name, "package");
	};
	try {
		const packages = installed(root);
		const zods = packages.filter(({ name }) => name === "zod");
		if (zods.length !== 1) throw new Error(`${runtime} needs one zod, and ${zods.length} are installed`);
		const [{ version }] = zods;
		const stage = unpack(tarball, "stage");
		const expected = contents(stage);
		const write = (path, text) => {
			writeFileSync(join(stage, path), text);
			expected.set(path, `false ${digest(text)}`);
		};
		for (const { location } of packages) {
			const from = join(root, location);
			for (const [path, content] of contents(from, join(from, "node_modules")))
				expected.set(join(location, path), content);
			cpSync(from, join(stage, location), { recursive: true });
		}

		const manifest = join("node_modules", runtime, "package.json");
		const text = readFileSync(join(stage, manifest), "utf8");
		const wanted = JSON.parse(text);
		const range = wanted.dependencies.zod;
		if (satisfies(version, range))
			throw new Error(`${runtime} now accepts zod ${version}, so Melian need not carry it: remove the copy`);
		wanted.dependencies.zod = version;
		const edited = text.replace(`"zod": "${range}"`, `"zod": "${version}"`);
		if (!isDeepStrictEqual(JSON.parse(edited), wanted))
			throw new Error(`the first zod range in ${runtime}'s package.json is not the one its dependencies name`);
		write(manifest, edited);
		// The licences ask that a copy keep its notices, which lie in each package's folder, and that a change be named.
		const names = packages.map(({ name, version, license }) => `- ${name} ${version}, ${license}`);
		write(
			"NOTICE",
			`This package carries a copy of these, each with its licence in its folder under node_modules:\n\n${names.join("\n")}\n\nMelian changed one line: the version of zod that ${runtime}'s package.json asks for.\n`,
		);
		const own = readJson(join(stage, "package.json"));
		own.files.push("NOTICE");
		own.bundleDependencies = [runtime];
		write("package.json", `${JSON.stringify(own, null, "\t")}\n`);

		const packed = execFileSync("npm", ["pack", "--ignore-scripts", "--json", "--pack-destination", scratch], {
			cwd: stage,
			encoding: "utf8",
		});
		const { filename } = JSON.parse(packed)[0];
		const result = join(scratch, filename);
		const shipped = contents(unpack(result, "shipped"));
		const differs = [...new Set([...expected.keys(), ...shipped.keys()])].filter(
			(path) => expected.get(path) !== shipped.get(path),
		);
		if (differs.length > 0)
			throw new Error(`the packed copy differs from what npm installed: ${differs.map(shown).join(", ")}`);
		copyFileSync(result, join(destination, filename), constants.COPYFILE_EXCL);
	} finally {
		rmSync(scratch, { recursive: true });
	}
}
