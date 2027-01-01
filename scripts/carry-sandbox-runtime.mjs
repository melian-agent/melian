// npm reads an `overrides` entry from the root project alone, so whoever installs Melian would get the zod 3 that
// sandbox-runtime asks for. Melian's pipeline package therefore carries sandbox-runtime and what it needs, with the zod
// this repository installs. docs/decisions/2027-01-01-the-published-package-carries-sandbox-runtime.md says why.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	copyFileSync,
	cpSync,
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
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const digest = (content) => createHash("sha256").update(content).digest("hex");

// Each file under `directory` by its path there, and what makes two alike: its bytes and whether it can be run.
function contents(directory, skip) {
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
			else throw new Error(`${path} is neither a file nor a directory`);
		}
	};
	walk(directory);
	return found;
}

// sandbox-runtime and every package it needs, as npm installed them under `root` from its lockfile.
function installed(root) {
	const packages = JSON.parse(
		execFileSync("npm", ["query", `[name="${runtime}"], [name="${runtime}"] *`], { cwd: root, encoding: "utf8" }),
	);
	const locked = readJson(join(root, "package-lock.json")).packages;
	const present = readJson(join(root, "node_modules/.package-lock.json")).packages;
	for (const { location } of packages) {
		if (!location.startsWith("node_modules/")) throw new Error(`${location} is not in the root's node_modules`);
		if (locked[location]?.integrity === undefined || !isDeepStrictEqual(present[location], locked[location]))
			throw new Error(`${location} is not what package-lock.json names; run npm ci`);
	}
	return packages;
}

// Puts the copy inside `tarball`, the pipeline package's. When it throws, no tarball is left, so a release cannot pick up
// one without the copy. It throws unless the new tarball holds just what the old one and npm's install under `root` hold,
// but for zod's range in sandbox-runtime's manifest and `bundleDependencies` in ours.
export function carrySandboxRuntime({ root, tarball }) {
	const scratch = mkdtempSync(join(tmpdir(), "melian-pack-"));
	const original = join(scratch, "original.tgz");
	copyFileSync(tarball, original);
	rmSync(tarball);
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
		const stage = unpack(original, "stage");
		const expected = contents(stage);
		const write = (path, text) => {
			writeFileSync(join(stage, path), text);
			expected.set(path, `false ${digest(text)}`);
		};
		for (const { location } of packages) {
			const from = join(root, location);
			const nested = join(from, "node_modules");
			for (const [path, content] of contents(from, nested)) expected.set(join(location, path), content);
			cpSync(from, join(stage, location), { recursive: true, filter: (source) => source !== nested });
		}

		const manifest = join("node_modules", runtime, "package.json");
		const text = readFileSync(join(stage, manifest), "utf8");
		const range = JSON.parse(text).dependencies.zod;
		if (satisfies(version, range))
			throw new Error(`${runtime} now accepts zod ${version}, so Melian need not carry it: remove the copy`);
		const parts = text.split(`"zod": "${range}"`);
		if (parts.length !== 2) throw new Error(`${runtime}'s package.json does not name zod's range on one line`);
		write(manifest, parts.join(`"zod": "${version}"`));
		// The licences ask that a copy keep its notices, which lie in each package's folder, and that a change be named.
		const names = packages.map(({ location }) => {
			const { name, version, license } = readJson(join(root, location, "package.json"));
			return `- ${name} ${version}, ${license}`;
		});
		write(
			"NOTICE",
			`This package carries a copy of these, each with its licence in its folder under node_modules:\n\n${names.sort().join("\n")}\n\nMelian changed one line: the version of zod that ${runtime}'s package.json asks for.\n`,
		);
		const own = { ...readJson(join(stage, "package.json")), bundleDependencies: [runtime] };
		write("package.json", `${JSON.stringify(own, null, "\t")}\n`);

		const packed = execFileSync("npm", ["pack", "--ignore-scripts", "--json", "--pack-destination", scratch], {
			cwd: stage,
			encoding: "utf8",
		});
		const result = join(scratch, JSON.parse(packed)[0].filename);
		const shipped = contents(unpack(result, "shipped"));
		const differs = [...new Set([...expected.keys(), ...shipped.keys()])].filter(
			(path) => expected.get(path) !== shipped.get(path),
		);
		if (differs.length > 0)
			throw new Error(`the packed copy differs from what npm installed: ${differs.sort().join(", ")}`);
		copyFileSync(result, tarball);
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
}
