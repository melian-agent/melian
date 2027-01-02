// What release.yml publishes: docs/decisions/2027-01-02-releases-by-channel.md says why it is made this way.
//   next <folder>                 packs this commit for people who asked for the latest work, or says why it does not
//   promote <from> <to> <folder>  gives the published version <from> the number <to>, for everyone
// It names the version and its commit in GITHUB_OUTPUT, and nothing there when there is nothing to publish.
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gt, inc, prerelease, rsort, valid } from "semver";
import { repack } from "./repack.mjs";

const checkout = fileURLToPath(new URL("..", import.meta.url));
const run = (command, args, cwd = checkout) =>
	execFileSync(command, args, { cwd, encoding: "utf8", maxBuffer: 2 ** 28, stdio: ["ignore", "pipe", "inherit"] });

// npm keeps the time of a version it has taken down, whose number it never gives out again.
async function published() {
	const registry = process.env.npm_config_registry ?? "https://registry.npmjs.org/";
	const answer = await fetch(new URL("melian", registry));
	if (!answer.ok) throw new Error(`npm answered ${answer.status} when asked for melian`);
	const { time, versions, "dist-tags": tags } = await answer.json();
	const numbers = Object.keys(time).filter((number) => valid(number) !== null);
	const [released] = rsort(numbers.filter((number) => prerelease(number) === null));
	if (released === undefined) throw new Error("npm names no released version of melian");
	return { numbers, released, versions, next: versions[tags.next] };
}

function reasonToWait(commit, next) {
	if (next !== undefined) {
		// A run started again after a later one would otherwise give people older work.
		const { status } = spawnSync("git", ["merge-base", "--is-ancestor", commit, next.gitHead], { cwd: checkout });
		if (status === 0) return `melian@next, ${next.version}, already holds this commit`;
		if (status !== 1) throw new Error(`git cannot compare this commit with melian@next's, ${next.gitHead}`);
	}
	const runs = `repos/${process.env.GITHUB_REPOSITORY}/actions/workflows/check.yml/runs`;
	// A pull request's run tests a merge of its head, and not the head it names.
	const passed = JSON.parse(run("gh", ["api", `${runs}?head_sha=${commit}&status=success`])).workflow_runs.some(
		({ event }) => event === "push" || event === "merge_group",
	);
	return passed ? undefined : "its checks have not passed";
}

async function makeNext(folder) {
	const commit = run("git", ["rev-parse", "HEAD"]).trim();
	const { numbers, released, next } = await published();
	const reason = reasonToWait(commit, next);
	if (reason !== undefined) {
		const line = `Published nothing from commit ${commit}: ${reason}.\n`;
		process.stdout.write(line);
		appendFileSync(process.env.GITHUB_STEP_SUMMARY, line);
		return undefined;
	}
	const day = new Date().toISOString().slice(0, 10).replaceAll("-", "");
	const today = `${inc(released, "minor")}-next.${day}.`;
	const counts = numbers.filter((number) => number.startsWith(today)).map((number) => prerelease(number)[2]);
	const version = `${today}${Math.max(0, ...counts) + 1}`;
	run(process.execPath, [join(checkout, "scripts/pack.mjs"), folder, "--version", version]);
	return { version, commit };
}

async function promote(from, to, folder) {
	const { released, versions } = await published();
	const tried = versions[from];
	if (tried === undefined || prerelease(from)?.[0] !== "next")
		throw new Error("the first number is no version of melian@next");
	if (valid(to) !== to || prerelease(to) !== null)
		throw new Error("the second number is not one for everyone, such as 0.1.0");
	if (!gt(to, released)) throw new Error(`the second number is not above ${released}, which is released`);

	const scratch = mkdtempSync(join(tmpdir(), "melian-promote-"));
	try {
		// Away from the checkout, whose .npmrc refuses a version younger than two days. npm checks the file's hash.
		const [{ filename }] = JSON.parse(run("npm", ["pack", `melian@${from}`, "--json"], scratch));
		mkdirSync(join(scratch, "given"));
		run("tar", ["xzf", join(scratch, filename), "-C", join(scratch, "given")], scratch);
		const given = join(scratch, "given/package");
		const manifest = { ...JSON.parse(readFileSync(join(given, "package.json"), "utf8")), version: to };
		const renumbered = repack(given, manifest, scratch, run);
		mkdirSync(folder);
		copyFileSync(join(scratch, renumbered), join(folder, renumbered));
		return { version: to, commit: manifest.gitHead };
	} finally {
		rmSync(scratch, { recursive: true });
	}
}

const [kind, ...rest] = process.argv.slice(2);
const [count, command] = { next: [1, makeNext], promote: [3, promote] }[kind] ?? [];
if (rest.length !== count) {
	console.error("Usage: node scripts/release.mjs next <folder> | promote <from> <to> <folder>");
	process.exit(64);
}
const made = await command(...rest);
if (made !== undefined) appendFileSync(process.env.GITHUB_OUTPUT, `version=${made.version}\ncommit=${made.commit}\n`);
