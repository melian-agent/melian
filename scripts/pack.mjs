// Builds every workspace package and packs each into the directory given, with lifecycle scripts off, so a release
// tarball depends neither on prepack running nor on the user's ignore-scripts setting. Usage: npm run pack -- <dir>
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { carrySandboxRuntime } from "./carry-sandbox-runtime.mjs";

const [destination] = process.argv.slice(2);
if (destination === undefined) {
	console.error("Usage: npm run pack -- <directory>");
	process.exit(64);
}
const directory = resolve(process.env.INIT_CWD ?? process.cwd(), destination);
mkdirSync(directory, { recursive: true });
if (readdirSync(directory).length > 0) {
	console.error(`${directory} is not empty`);
	process.exit(64);
}
const npm = (...args) => execFileSync("npm", args, { stdio: "inherit" });
npm("run", "build");
copyFileSync(new URL("../tools.yaml", import.meta.url), new URL("../packages/pipeline/tools.yaml", import.meta.url));
copyFileSync(
	new URL("../.npmrc", import.meta.url),
	new URL("../packages/pipeline/release-policy.npmrc", import.meta.url),
);
// Packed aside, so that a failure leaves no pipeline tarball without its copy of sandbox-runtime among the others.
const aside = mkdtempSync(join(tmpdir(), "melian-pack-aside-"));
try {
	npm("pack", "--workspaces", "--ignore-scripts", "--pack-destination", aside);
	const { version } = JSON.parse(readFileSync(new URL("../packages/pipeline/package.json", import.meta.url), "utf8"));
	const pipeline = `melian-agent-pipeline-${version}.tgz`;
	carrySandboxRuntime({
		root: fileURLToPath(new URL("..", import.meta.url)),
		tarball: join(aside, pipeline),
		destination: directory,
	});
	for (const name of readdirSync(aside)) if (name !== pipeline) copyFileSync(join(aside, name), join(directory, name));
} finally {
	rmSync(aside, { recursive: true });
}
