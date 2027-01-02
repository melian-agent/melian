// Packs a folder's files with a given package.json, and holds npm to it: what comes out is what went in, byte for byte.
import { createHash } from "node:crypto";
import { cpSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { isDeepStrictEqual } from "node:util";

// A file's name can hold characters that make a public log misread, and JSON leaves most of them as they are.
const plain = (value) =>
	JSON.stringify(value).replace(/[^ -~]/gu, (character) => `\\u{${character.codePointAt(0).toString(16)}}`);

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

// `run(command, args, cwd)` gives what the command printed. Returns the archive's name, in `scratch`.
export function repack(given, manifest, scratch, run) {
	const edited = join(scratch, "edited");
	cpSync(given, edited, { recursive: true });
	writeFileSync(join(edited, "package.json"), `${JSON.stringify(manifest, null, "\t")}\n`);

	const [{ filename }] = JSON.parse(
		run("npm", ["pack", "--ignore-scripts", "--json", "--pack-destination", scratch], edited),
	);
	mkdirSync(join(scratch, "shipped"));
	run("tar", ["xzf", join(scratch, filename), "-C", join(scratch, "shipped")], scratch);
	const shipped = join(scratch, "shipped/package");
	const [before, after] = [given, shipped].map(contents);
	const differs = [...new Set([...before.keys(), ...after.keys()])].filter(
		(name) => name !== "package.json" && before.get(name) !== after.get(name),
	);
	if (differs.length > 0) throw new Error(`the package differs from what went in: ${plain(differs.sort())}`);
	if (!isDeepStrictEqual(JSON.parse(readFileSync(join(shipped, "package.json"), "utf8")), manifest))
		throw new Error("npm changed package.json as it packed it");
	return filename;
}
