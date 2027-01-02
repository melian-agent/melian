import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const script = fileURLToPath(new URL("try-package.sh", import.meta.url));
let directory;
let server;
let flawed;

beforeEach(async () => {
	directory = mkdtempSync(join(tmpdir(), "melian-try-test-"));
	flawed = false;
	// npm's advisory service, and nothing else of its registry.
	server = createServer((request, response) => {
		request.resume().on("end", () => {
			if (request.url !== "/-/npm/v1/security/advisories/bulk") return response.writeHead(404).end("{}");
			const advisory = { id: 1, url: "https://example.invalid/1", title: "Flaw", severity: "high" };
			const found = flawed ? { melian: [{ ...advisory, vulnerable_versions: "*" }] } : {};
			response.setHeader("content-type", "application/json");
			response.end(JSON.stringify(found));
		});
	});
	await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
});
afterEach(async () => {
	await new Promise((closed) => server.close(closed));
	rmSync(directory, { recursive: true, force: true });
});

// A package whose command answers each of the script's calls as Melian does, but for what a case changes.
const answers = {
	"--help": "console.log('Usage: melian <command>');",
	tools: "console.log('enola@1.0.0 not yet fetched');",
	doctor: `console.log('tool enola 1.0.0; not yet fetched\\nok    probes  run under sandbox-runtime, git included');`,
	review: `const { MELIAN_STATE_DIR: state, MELIAN_TEST_SCRIPT: script } = process.env;
if (!fs.readFileSync(script, "utf8").includes("half divides by 3")) throw new Error("no stand-in");
const again = fs.existsSync(state) ? " (reused)" : "";
fs.writeFileSync(state, "");
console.error("static.tsc 12ms" + again);
console.log("half divides by 3.");
process.exitCode = 1;`,
	findings: "console.log(JSON.stringify([{ snippet: 'value / 3' }]));",
};
const attempt = async (changed = {}, files = {}, scratch = "scratch") => {
	mkdirSync(join(directory, scratch), { recursive: true });
	const source = mkdtempSync(join(directory, "source-"));
	const put = (path, text) => {
		mkdirSync(dirname(join(source, "package", path)), { recursive: true });
		writeFileSync(join(source, "package", path), text, { mode: 0o755 });
	};
	const cases = Object.entries({ ...answers, ...changed }).map(
		([name, body]) => `${JSON.stringify(name)}() {\n${body}\n}`,
	);
	put("package.json", JSON.stringify({ name: "melian", version: "1.2.3", bin: { melian: "bin/melian.js" } }));
	put("dist/bin.js", "");
	put(
		"bin/melian.js",
		`#!/usr/bin/env node\nconst fs = require("node:fs");\n({ ${cases.join(", ")} })[process.argv[2]]();\n`,
	);
	for (const [path, text] of Object.entries(files)) put(path, text);
	const tarball = join(directory, "melian-1.2.3.tgz");
	execFileSync("tar", ["czf", tarball, "-C", source, "package"]);
	const registry = `http://127.0.0.1:${server.address().port}/`;
	const env = {
		// npm hands its own settings to what it starts, so a gate run through it could turn scripts off for the script.
		...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^npm_/i.test(name))),
		TMPDIR: join(directory, scratch),
		npm_config_registry: registry,
		npm_config_cache: join(directory, "cache"),
		NO_PROXY: "127.0.0.1",
		no_proxy: "127.0.0.1",
	};
	const result = await new Promise((resolve) =>
		execFile(script, [tarball], { env, cwd: directory }, (error, stdout) =>
			resolve({ code: error?.code ?? 0, stdout }),
		),
	);
	// Node keeps a cache of compiled code in the same place.
	expect(readdirSync(join(directory, scratch)).filter((name) => name !== "node-compile-cache")).toEqual([]);
	return result;
};

describe("try-package.sh", { timeout: 60_000 }, () => {
	it("passes a package that installs and reviews", async () => {
		const { code, stdout } = await attempt();
		expect(stdout).toContain("melian 1.2.3 installs, and reviews a change\n");
		expect(code).toBe(0);
	});

	it("names the version from a temporary folder with a quote in its name", async () => {
		expect((await attempt({}, {}, "it's")).stdout).toContain("melian 1.2.3 installs, and reviews a change\n");
	});

	it("installs under the repository's .npmrc, which refuses a package made for another Node", async () => {
		const manifest = { name: "melian", version: "1.2.3", bin: { melian: "bin/melian.js" }, engines: { node: "<1" } };
		const { code, stdout } = await attempt({}, { "package.json": JSON.stringify(manifest) });
		expect(stdout).not.toContain("installs, and reviews");
		expect(code).toBe(1);
	});

	it("fails a package with a high advisory", async () => {
		flawed = true;
		const { code, stdout } = await attempt();
		expect(stdout).toContain("https://example.invalid/1");
		expect(stdout).not.toContain("installs, and reviews");
		expect(code).toBe(1);
	});

	it.each(["src/bin.ts", "dist/node_modules/@melian-agent/core/src/index.ts"])(
		"fails a package that ships %s",
		async (path) => {
			const { code, stdout } = await attempt({}, { [path]: "" });
			expect(stdout).toBe("the package ships src/\n");
			expect(code).toBe(1);
		},
	);

	it.each(["in the project", "for the machine"])("runs no script of the package it installs %s", async (where) => {
		const ran = join(directory, "ran");
		const here = where === "in the project" ? "project" : "global";
		const postinstall = `node -e "if (process.cwd().includes('/${here}/')) fs.writeFileSync('${ran}', '')"`;
		const manifest = { name: "melian", version: "1.2.3", bin: { melian: "bin/melian.js" }, scripts: { postinstall } };
		expect((await attempt({}, { "package.json": JSON.stringify(manifest) })).code).toBe(0);
		expect(existsSync(ran)).toBe(false);
	});

	// npm once left every package nested in a global one as an empty folder, where an install in a project was whole.
	it("runs the command installed for the whole machine, and not the project's", async () => {
		const where = `if (!__filename.includes("/global/")) throw new Error("the project's");`;
		const changed = Object.fromEntries(Object.entries(answers).map(([name, body]) => [name, `${where} ${body}`]));
		expect(await attempt(changed)).toMatchObject({ code: 0 });
	});

	it.each([
		["prints no usage", { "--help": "console.log('melian');" }],
		["fetches a tool at once", { tools: "console.log('enola@1.0.0 fetched');" }],
		["has a doctor that finds no tool", { doctor: answers.doctor.replace("tool enola", "tool other") }],
		["cannot run a probe", { doctor: answers.doctor.replace("run under", "cannot run under") }],
		["fails to start", { doctor: `${answers.doctor} process.exitCode = 1;` }],
	])("fails a package that %s", async (_, changed) => {
		const { code, stdout } = await attempt(changed);
		expect(stdout).not.toContain("installs, and reviews");
		expect(code).toBe(1);
	});

	it.each([
		[
			"writes to stderr for its usage",
			{ "--help": `${answers["--help"]} console.error("warned");` },
			"melian --help wrote to stderr",
		],
		[
			"passes a change its stand-in blocks",
			{ review: `${answers.review} process.exitCode = 0;` },
			"the first review exited 0",
		],
		[
			"loses the finding",
			{ review: answers.review.replace('"half divides by 3."', '"none"') },
			"the first review exited 1",
		],
		[
			"reviews only once",
			{ review: `${answers.review} if (again) process.exitCode = 2;` },
			"the second review exited 2",
		],
		[
			"never read the code",
			{ findings: "console.log('[]');" },
			"the finding does not hold the line of code it is about",
		],
		[
			"reuses nothing",
			{ review: answers.review.replace('" (reused)"', '""') },
			"the second review reused nothing from the first",
		],
	])("fails a package that %s, and says so", async (_, changed, reason) => {
		const { code, stdout } = await attempt(changed);
		expect(stdout).toContain(reason);
		expect(code).toBe(1);
	});
});
