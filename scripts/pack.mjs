// Builds every workspace package and packs each into a directory it makes, with lifecycle scripts off, so a release
// tarball depends neither on prepack running nor on the user's ignore-scripts setting. Usage: npm run pack -- <dir>
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { carrySandboxRuntime } from "./carry-sandbox-runtime.mjs";

const [destination] = process.argv.slice(2);
if (destination === undefined) {
	console.error("Usage: npm run pack -- <directory>");
	process.exit(64);
}
const directory = resolve(process.env.INIT_CWD ?? process.cwd(), destination);
mkdirSync(dirname(directory), { recursive: true });
// Renamed into place once every tarball is ready, which fails when the directory holds anything. So a failed pack leaves
// no tarball, and one release never joins another.
const aside = mkdtempSync(`${directory}-`);
const npm = (...args) => execFileSync("npm", args, { stdio: "inherit" });
try {
	npm("run", "build");
	copyFileSync(new URL("../tools.yaml", import.meta.url), new URL("../packages/pipeline/tools.yaml", import.meta.url));
	copyFileSync(
		new URL("../.npmrc", import.meta.url),
		new URL("../packages/pipeline/release-policy.npmrc", import.meta.url),
	);
	npm("pack", "--workspaces", "--ignore-scripts", "--pack-destination", aside);
	const { version } = JSON.parse(readFileSync(new URL("../packages/pipeline/package.json", import.meta.url), "utf8"));
	carrySandboxRuntime({
		root: fileURLToPath(new URL("..", import.meta.url)),
		tarball: join(aside, `melian-agent-pipeline-${version}.tgz`),
	});
	renameSync(aside, directory);
} catch (error) {
	rmSync(aside, { recursive: true });
	throw error;
}
