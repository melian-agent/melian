import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const at = (path) => fileURLToPath(new URL(path, import.meta.url));
const day = () => new Date().toISOString().slice(0, 10).replaceAll("-", "");
let directory;
let root;
let registry;
let requests;
let packument;
let archive;
let gh;

const put = (path, content, mode) => {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, content);
	if (mode !== undefined) chmodSync(path, mode);
};
const git = (...args) =>
	execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], {
		cwd: root,
		encoding: "utf8",
		env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
	}).trim();
const commit = () => {
	git("commit", "-q", "--allow-empty", "-m", "more");
	return git("rev-parse", "HEAD");
};
// As npm answers: a version it took down has a time and nothing else.
const publish = (number, { gitHead = git("rev-parse", "HEAD"), tag, gone = false } = {}) => {
	packument.time[number] = "2027-01-02T00:00:00.000Z";
	if (!gone) packument.versions[number] = { name: "melian", version: number, gitHead };
	if (tag !== undefined) packument["dist-tags"][tag] = number;
};

beforeEach(async () => {
	directory = mkdtempSync(join(tmpdir(), "melian-release-test-"));
	root = join(directory, "root");
	for (const name of ["root", "elsewhere", "scratch", "bin"]) mkdirSync(join(directory, name));
	git("init", "-q");
	for (const script of ["release.mjs", "repack.mjs"]) put(join(root, "scripts", script), readFileSync(at(script)));
	put(
		join(root, "scripts/pack.mjs"),
		`import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(join(directory, "packed.json"))}, JSON.stringify(process.argv.slice(2)));\n`,
	);
	mkdirSync(join(root, "node_modules"));
	symlinkSync(at("../node_modules/semver"), join(root, "node_modules/semver"));
	// npm would refuse what was published today under this, as it would under the repository's own.
	put(join(root, ".npmrc"), "min-release-age=2\n");
	commit();

	packument = {
		name: "melian",
		"dist-tags": {},
		versions: {},
		time: { created: "2027-01-02T00:00:00.000Z", modified: "2027-01-02T00:00:00.000Z" },
	};
	publish("0.0.0-stage");
	publish("0.0.0", { tag: "latest" });
	requests = [];
	registry = createServer((request, response) => {
		requests.push(request.url);
		if (request.url === "/melian") response.end(JSON.stringify(packument));
		else if (request.url === "/melian.tgz") response.end(archive);
		else response.writeHead(404).end("{}");
	});
	await new Promise((resolve) => registry.listen(0, "127.0.0.1", resolve));

	// Each run GitHub holds of check.yml; the query's own filters are applied as GitHub applies them.
	gh = [{ head_sha: git("rev-parse", "HEAD"), event: "merge_group", conclusion: "success" }];
	put(
		join(directory, "bin/gh"),
		`#!${process.execPath}
const [command, path] = process.argv.slice(2);
const url = new URL(path, "https://api.github.com/");
if (command !== "api" || url.pathname !== "/repos/o/r/actions/workflows/check.yml/runs") process.exit(9);
const runs = JSON.parse(require("node:fs").readFileSync(${JSON.stringify(join(directory, "gh.json"))}, "utf8"));
const wanted = { head_sha: url.searchParams.get("head_sha"), conclusion: url.searchParams.get("status") };
console.log(JSON.stringify({ workflow_runs: runs.filter((run) => Object.entries(wanted).every(([name, value]) => value === null || run[name] === value)) }));
`,
		0o755,
	);
});
afterEach(async () => {
	registry.closeAllConnections();
	await new Promise((resolve) => registry.close(resolve));
	rmSync(directory, { recursive: true, force: true });
});

const out = () => join(directory, "out");
const release = async (...args) => {
	writeFileSync(join(directory, "gh.json"), JSON.stringify(gh));
	for (const name of ["output", "summary"]) writeFileSync(join(directory, name), "");
	const env = {
		...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^npm_/i.test(name))),
		TMPDIR: join(directory, "scratch"),
		PATH: `${join(directory, "bin")}:${process.env.PATH}`,
		GITHUB_REPOSITORY: "o/r",
		GITHUB_OUTPUT: join(directory, "output"),
		GITHUB_STEP_SUMMARY: join(directory, "summary"),
		npm_config_registry: `http://127.0.0.1:${registry.address().port}/`,
		npm_config_cache: join(directory, "cache"),
		npm_config_update_notifier: "false",
		npm_config_fetch_retries: "0",
	};
	const result = await new Promise((resolve) =>
		execFile(
			process.execPath,
			[join(root, "scripts/release.mjs"), ...args],
			{ cwd: join(directory, "elsewhere"), encoding: "utf8", env },
			(error, stdout, stderr) => resolve({ status: error?.code ?? 0, stdout, stderr }),
		),
	);
	expect(readdirSync(join(directory, "scratch")).filter((name) => name.startsWith("melian-promote-"))).toEqual([]);
	const [output, summary] = ["output", "summary"].map((name) => readFileSync(join(directory, name), "utf8"));
	return { ...result, output, summary };
};

describe("the daily release", { timeout: 60_000 }, () => {
	const packed = () =>
		existsSync(join(directory, "packed.json"))
			? JSON.parse(readFileSync(join(directory, "packed.json"), "utf8"))
			: undefined;
	const publishes = async (version) => {
		const result = await release("next", out());
		const head = git("rev-parse", "HEAD");
		expect(result).toMatchObject({ status: 0, output: `version=${version}\ncommit=${head}\n`, summary: "" });
		expect(packed()).toEqual([out(), "--version", version]);
	};
	const waits = async (reason) => {
		const result = await release("next", out());
		const line = `Published nothing from commit ${git("rev-parse", "HEAD")}: ${reason}.\n`;
		expect(result).toMatchObject({ status: 0, output: "", summary: line, stdout: line });
		expect(packed()).toBeUndefined();
	};

	it("leads to the next minor version, and is the day's first", () => publishes(`0.1.0-next.${day()}.1`));

	it("counts past the day's highest, a version npm took down included", async () => {
		publish(`0.1.0-next.${day()}.9`);
		publish(`0.1.0-next.${day()}.10`, { gone: true });
		publish("0.1.0-next.20260101.40");
		await publishes(`0.1.0-next.${day()}.11`);
	});

	it("leads on from the highest version released, whatever latest names now", async () => {
		publish("0.3.1");
		publish("0.10.0", { gone: true });
		await publishes(`0.11.0-next.${day()}.1`);
	});

	it("publishes a commit after the one melian@next holds", async () => {
		publish("0.1.0-next.20260101.1", { tag: "next" });
		gh[0].head_sha = commit();
		await publishes(`0.1.0-next.${day()}.1`);
	});

	it("waits when melian@next holds this commit, or a later one", async () => {
		publish("0.1.0-next.20260101.1", { tag: "next" });
		await waits("melian@next, 0.1.0-next.20260101.1, already holds this commit");
		const first = git("rev-parse", "HEAD");
		publish("0.1.0-next.20260101.2", { tag: "next", gitHead: commit() });
		git("checkout", "-q", first);
		await waits("melian@next, 0.1.0-next.20260101.2, already holds this commit");
	});

	it("fails when git does not know the commit melian@next holds", async () => {
		publish("0.1.0-next.20260101.1", { tag: "next", gitHead: "1".repeat(40) });
		const { status, stderr, output } = await release("next", out());
		expect(stderr).toContain("git cannot compare this commit with melian@next's");
		expect([status, output, packed()]).toEqual([1, "", undefined]);
	});

	it("takes a pass from main or the merge queue on this very commit, and from nothing else", async () => {
		const [passed] = gh;
		gh = [{ ...passed, event: "pull_request" }];
		await waits("its checks have not passed");
		gh = [{ ...passed, conclusion: "failure" }];
		await waits("its checks have not passed");
		gh = [{ ...passed, head_sha: "1".repeat(40) }];
		await waits("its checks have not passed");
		gh = [
			{ ...passed, event: "pull_request" },
			{ ...passed, event: "push" },
		];
		await publishes(`0.1.0-next.${day()}.1`);
	});

	it("fails when npm does not answer, or names no released version", async () => {
		packument = { ...packument, time: { "0.0.0-stage": "2027-01-02T00:00:00.000Z" } };
		expect(await release("next", out())).toMatchObject({
			status: 1,
			stderr: expect.stringContaining("npm names no released version of melian"),
		});
		registry.removeAllListeners("request");
		registry.on("request", (_, response) => response.writeHead(503).end("{}"));
		expect(await release("next", out())).toMatchObject({
			status: 1,
			stderr: expect.stringContaining("npm answered 503 when asked for melian"),
		});
		expect(packed()).toBeUndefined();
	});
});

describe("a promotion", { timeout: 60_000 }, () => {
	const from = `0.1.0-next.${day()}.1`;
	const gitHead = "a".repeat(40);
	const manifest = { name: "melian", version: from, license: "MIT", gitHead, dependencies: { zod: "4.6.7" } };
	const pack = (files = {}) => {
		const source = mkdtempSync(join(directory, "source-"));
		put(join(source, "package/package.json"), `${JSON.stringify(manifest, null, "\t")}\n`);
		put(join(source, "package/bin/melian.js"), "#!/usr/bin/env node\n", 0o755);
		put(join(source, "package/dist/node_modules/@melian-agent/core/index.js"), "// core\n");
		for (const [path, content] of Object.entries(files)) put(join(source, "package", path), content);
		execFileSync("tar", ["czf", join(source, "melian.tgz"), "-C", source, "package"]);
		archive = readFileSync(join(source, "melian.tgz"));
		// Published this minute, as a promotion soon after a daily release would find it.
		packument.time[from] = new Date().toISOString();
		packument.versions[from] = {
			...manifest,
			dist: {
				tarball: `http://127.0.0.1:${registry.address().port}/melian.tgz`,
				integrity: `sha512-${createHash("sha512").update(archive).digest("base64")}`,
			},
		};
		packument["dist-tags"].next = from;
	};
	const refuses = async (reason, ...args) => {
		const { status, stderr, output } = await release("promote", ...args, out());
		expect(stderr).toContain(reason);
		expect([status, output, existsSync(out())]).toEqual([1, "", false]);
	};

	it("gives the published file a new number, and changes nothing else in it", async () => {
		pack();
		expect(await release("promote", from, "0.1.0", out())).toMatchObject({
			status: 0,
			output: `version=0.1.0\ncommit=${gitHead}\n`,
			summary: "",
		});
		expect(readdirSync(out())).toEqual(["melian-0.1.0.tgz"]);
		execFileSync("tar", ["xzf", join(out(), "melian-0.1.0.tgz"), "-C", directory]);
		const made = (path) => join(directory, "package", path);
		expect(readFileSync(made("package.json"), "utf8")).toBe(
			`${JSON.stringify({ ...manifest, version: "0.1.0" }, null, "\t")}\n`,
		);
		expect(statSync(made("bin/melian.js")).mode & 0o777).toBe(0o755);
		expect(readFileSync(made("dist/node_modules/@melian-agent/core/index.js"), "utf8")).toBe("// core\n");
	});

	it("refuses a file whose hash is not the one npm names", async () => {
		pack();
		archive = Buffer.concat([archive, Buffer.from("more")]);
		await refuses("EINTEGRITY", from, "0.1.0");
	});

	it("refuses a package npm would pack otherwise", async () => {
		pack({ ".npmrc": "a=b\n" });
		await refuses('the package differs from what went in: [".npmrc"]', from, "0.1.0");
	});

	it("promotes only a version of melian@next", async () => {
		pack();
		publish("0.1.0-beta.1");
		for (const other of ["0.1.0-next.20260101.7", "0.1.0-beta.1", "0.0.0", "next", ""])
			await refuses("the first number is no version of melian@next", other, "0.1.0");
	});

	it("gives everyone only a plain number", async () => {
		pack();
		for (const number of ["0.1.0-next.1", "v0.1.0", "0.1.0+1", "0.1", "", "0.1.0\nx=y"])
			await refuses("the second number is not one for everyone", from, number);
	});

	it("gives only a number above every one released, a version npm took down included", async () => {
		pack();
		await refuses("the second number is not above 0.0.0, which is released", from, "0.0.0");
		publish("0.2.0", { gone: true });
		await refuses("the second number is not above 0.2.0, which is released", from, "0.1.9");
		await refuses("the second number is not above 0.2.0, which is released", from, "0.2.0");
		expect(await release("promote", from, "0.2.1", out())).toMatchObject({ status: 0 });
	});
});

describe("its command line", { timeout: 60_000 }, () => {
	it("refuses any other shape before it asks npm anything", async () => {
		for (const args of [
			[],
			["next"],
			["next", "a", "b"],
			["promote", "a", "b"],
			["promote", "a", "b", "c", "d"],
			["x", "a"],
		])
			expect(await release(...args)).toMatchObject({
				status: 64,
				stderr: "Usage: node scripts/release.mjs next <folder> | promote <from> <to> <folder>\n",
			});
		expect(requests).toEqual([]);
	});
});
