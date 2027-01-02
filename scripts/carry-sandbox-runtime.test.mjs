import { execFile, execFileSync, spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { gunzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parse } from "yaml";
import { carrySandboxRuntime } from "./carry-sandbox-runtime.mjs";

const runtime = "node_modules/@anthropic-ai/sandbox-runtime";
const helper = `${runtime}/vendor/apply-seccomp`;
let directory;
let root;
let tarball;
let destination;

const put = (path, content) => {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, typeof content === "string" ? content : JSON.stringify(content, null, 2));
};
const json = (path) => JSON.parse(readFileSync(path, "utf8"));
const packed = () => join(destination, "melian-agent-pipeline-1.2.3.tgz");
const unpacked = () => {
	const to = mkdtempSync(join(directory, "unpacked-"));
	execFileSync("tar", ["xzf", packed(), "-C", to]);
	return join(to, "package");
};
const carry = () => {
	const scratch = mkdtempSync(join(directory, "scratch-"));
	vi.stubEnv("TMPDIR", scratch);
	try {
		carrySandboxRuntime({ root, tarball, destination });
	} finally {
		expect(readdirSync(scratch).filter((name) => name.startsWith("melian-pack-"))).toEqual([]);
	}
};

// A root as `npm ci` leaves it: each package, the lockfile, and npm's own record of what it installed.
const install = ({ zod = "4.6.7", range = "^3.25.0", at = "", zods = ["node_modules/zod"] } = {}) => {
	const packages = {
		[`${at}${runtime}`]: {
			name: "@anthropic-ai/sandbox-runtime",
			version: "0.0.81",
			dependencies: { commander: "^12.1.0", ...(zods.length > 0 && { zod: range }) },
		},
		[`${at}${runtime}/node_modules/commander`]: {
			name: "commander",
			version: "12.1.0",
			...(zods.length > 1 && { dependencies: { zod: range } }),
		},
		[`${at}node_modules/commander`]: { name: "commander", version: "15.0.0" },
	};
	for (const location of zods) packages[at + location] = { name: "zod", version: zod };
	for (const [location, manifest] of Object.entries(packages))
		put(join(root, location, "package.json"), { license: "MIT", ...manifest });
	put(join(root, at, helper), "#!/bin/sh\n");
	chmodSync(join(root, at, helper), 0o755);
	const entries = Object.fromEntries(
		Object.entries(packages).map(([location, { version, dependencies }]) => [
			location,
			{
				version,
				resolved: `https://registry.npmjs.org/${location}.tgz`,
				integrity: `sha512-${location}`,
				dependencies,
			},
		]),
	);
	put(join(root, "package.json"), { name: "root", version: "1.0.0", workspaces: ["packages/*"] });
	put(join(root, "package-lock.json"), { lockfileVersion: 3, packages: { "": { name: "root" }, ...entries } });
	put(join(root, "node_modules/.package-lock.json"), { lockfileVersion: 3, packages: entries });
};
const edit = (path, change) => {
	const value = json(join(root, path));
	change(value);
	put(join(root, path), value);
};

beforeEach(() => {
	directory = mkdtempSync(join(tmpdir(), "melian-carry-"));
	root = join(directory, "root");
	destination = join(directory, "release");
	mkdirSync(destination);
	const source = join(directory, "pipeline");
	put(join(source, "package.json"), {
		name: "@melian-agent/pipeline",
		version: "1.2.3",
		files: ["dist"],
		dependencies: { "@anthropic-ai/sandbox-runtime": "0.0.81" },
	});
	put(join(source, "dist/index.js"), "export {};\n");
	execFileSync("npm", ["pack", "--ignore-scripts", "--pack-destination", directory], { cwd: source, stdio: "ignore" });
	tarball = join(directory, "melian-agent-pipeline-1.2.3.tgz");
	install();
});
afterEach(() => {
	vi.unstubAllEnvs();
	rmSync(directory, { recursive: true, force: true });
});

describe("carrySandboxRuntime", { timeout: 60_000 }, () => {
	it("puts sandbox-runtime and what it needs in the package, and changes zod's range alone", () => {
		carry();
		const shipped = unpacked();
		expect(json(join(shipped, "package.json"))).toEqual({
			name: "@melian-agent/pipeline",
			version: "1.2.3",
			files: ["dist", "NOTICE"],
			dependencies: { "@anthropic-ai/sandbox-runtime": "0.0.81" },
			bundleDependencies: ["@anthropic-ai/sandbox-runtime"],
		});
		expect(readFileSync(join(shipped, "dist/index.js"), "utf8")).toBe("export {};\n");
		expect(readFileSync(join(shipped, runtime, "package.json"), "utf8")).toBe(
			readFileSync(join(root, runtime, "package.json"), "utf8").replace('"zod": "^3.25.0"', '"zod": "4.6.7"'),
		);
		expect(readFileSync(join(shipped, "NOTICE"), "utf8")).toBe(
			`This package carries a copy of these, each with its licence in its folder under node_modules:

- @anthropic-ai/sandbox-runtime 0.0.81, MIT
- commander 12.1.0, MIT
- zod 4.6.7, MIT

Melian changed one line: the version of zod that @anthropic-ai/sandbox-runtime's package.json asks for.
`,
		);
		expect(json(join(shipped, "node_modules/zod/package.json")).version).toBe("4.6.7");
		expect(json(join(shipped, runtime, "node_modules/commander/package.json")).version).toBe("12.1.0");
		expect(existsSync(join(shipped, "node_modules/commander"))).toBe(false);
		expect(statSync(join(shipped, helper)).mode & 0o111).not.toBe(0);
	});

	const refuses = (reason) => {
		expect(carry).toThrow(reason);
		expect(readdirSync(destination)).toEqual([]);
	};

	it("refuses a package npm did not install from the lockfile", () => {
		edit("node_modules/.package-lock.json", ({ packages }) => {
			packages["node_modules/zod"].integrity = "sha512-other";
		});
		refuses('"node_modules/zod" is not what package-lock.json names; run npm ci');
	});

	it.each(["version", "resolved"])("refuses a package whose recorded %s alone is not the lockfile's", (field) => {
		edit("node_modules/.package-lock.json", ({ packages }) => {
			packages["node_modules/zod"][field] = "4.6.6";
		});
		refuses('"node_modules/zod" is not what package-lock.json names; run npm ci');
	});

	it("refuses a package that is gone from node_modules", () => {
		rmSync(join(root, runtime, "node_modules"), { recursive: true });
		refuses(`"${runtime}/node_modules/commander" is not what package-lock.json names; run npm ci`);
	});

	it("refuses a package replaced by another version", () => {
		edit("node_modules/zod/package.json", (manifest) => {
			manifest.version = "4.6.6";
		});
		refuses('"node_modules/zod" is not what package-lock.json names; run npm ci');
	});

	it.each([undefined, null, ""])("refuses a package whose integrity in the lockfile is %j", (integrity) => {
		for (const path of ["package-lock.json", "node_modules/.package-lock.json"])
			edit(path, ({ packages }) => {
				packages["node_modules/zod"].integrity = integrity;
			});
		refuses('"node_modules/zod" is not what package-lock.json names; run npm ci');
	});

	it("refuses a copy npm installed for one workspace alone", () => {
		rmSync(root, { recursive: true });
		put(join(root, "packages/one/package.json"), {
			name: "one",
			version: "1.0.0",
			dependencies: { "@anthropic-ai/sandbox-runtime": "0.0.81" },
		});
		install({ at: "packages/one/" });
		mkdirSync(join(root, "node_modules"), { recursive: true });
		symlinkSync("../packages/one", join(root, "node_modules/one"));
		refuses(`"packages/one/${runtime}" is not in the root's node_modules`);
	});

	// npm leaves such a file out of every package it packs.
	it("refuses when npm leaves out a file of the copy", () => {
		put(join(root, runtime, "dist/rules.orig"), "rules");
		refuses(`the packed copy differs from what npm installed: "${runtime}/dist/rules.orig"`);
	});

	it("escapes a file's name when it refuses it", () => {
		const name = `a\u001b]0;x\u0007\u009b${String.fromCharCode(0x202e)}b`;
		const shown = String.raw`a\u001b]0;x\u0007\u009b\u202eb`;
		put(join(root, runtime, "dist", `${name}.orig`), "");
		refuses(`the packed copy differs from what npm installed: "${runtime}/dist/${shown}.orig"`);
		symlinkSync("package.json", join(root, runtime, name));
		refuses(`"${join(root, runtime)}/${shown}" is neither a file nor a directory`);
	});

	// An npm that runs `change` in the package it is about to pack.
	const npmThat = (change) => {
		const npm = execFileSync("bash", ["-c", "command -v npm"], { encoding: "utf8" }).trim();
		put(join(directory, "bin/npm"), `#!/bin/sh\nif [ "$1" = pack ]; then ${change}; fi\nexec '${npm}' "$@"\n`);
		chmodSync(join(directory, "bin/npm"), 0o755);
		vi.stubEnv("PATH", `${join(directory, "bin")}:${process.env.PATH}`);
	};

	it.each([
		["other bytes", `echo >> ${helper}`, helper],
		["a file that can no longer be run", `chmod a-x ${helper}`, helper],
		["a file more", `touch ${runtime}/extra.js`, `${runtime}/extra.js`],
		["another file of our own", "echo >> dist/index.js", "dist/index.js"],
	])("refuses a packed copy with %s", (_, change, path) => {
		npmThat(change);
		refuses(`the packed copy differs from what npm installed: "${path}"`);
	});

	it("leaves out a package that lies beside the copy's own and that nothing in it needs", () => {
		put(join(root, runtime, "node_modules/stray/package.json"), { name: "stray", version: "1.0.0" });
		carry();
		expect(readdirSync(join(unpacked(), runtime, "node_modules"))).toEqual(["commander"]);
	});

	it("refuses a link in the copy", () => {
		symlinkSync("package.json", join(root, runtime, "link"));
		refuses(`"${join(root, runtime, "link")}" is neither a file nor a directory`);
	});

	it("refuses an installed package that is a link", () => {
		const elsewhere = join(directory, "elsewhere");
		renameSync(join(root, "node_modules/zod"), elsewhere);
		symlinkSync(elsewhere, join(root, "node_modules/zod"));
		refuses(`"${join(root, "node_modules/zod")}" is not a directory`);
	});

	it("writes nothing through a tarball whose package is a link", () => {
		const elsewhere = join(directory, "elsewhere");
		mkdirSync(elsewhere);
		symlinkSync(elsewhere, join(directory, "package"));
		execFileSync("tar", ["czf", tarball, "-C", directory, "package"]);
		refuses("is not a directory");
		expect(readdirSync(elsewhere)).toEqual([]);
	});

	it("writes over nothing already in the release folder", () => {
		const other = join(directory, "other");
		put(other, "other");
		symlinkSync(other, packed());
		expect(carry).toThrow("EEXIST");
		expect(readFileSync(other, "utf8")).toBe("other");
	});

	it("quotes none of a manifest it cannot read", () => {
		put(join(root, "node_modules/zod/package.json"), "{\u001b]0;x\u0007");
		refuses(new Error(`"${join(root, "node_modules/zod/package.json")}" is not JSON`));
	});

	it("asks for the copy's removal once sandbox-runtime accepts the installed zod", () => {
		install({ range: "^3.25.0 || ^4.0.0" });
		refuses("@anthropic-ai/sandbox-runtime now accepts zod 4.6.7, so Melian need not carry it: remove the copy");
	});

	it("changes the range its dependencies name, and not a later one", () => {
		edit(`${runtime}/package.json`, (manifest) => {
			manifest.devDependencies = { zod: "^3.25.0" };
		});
		carry();
		const { dependencies, devDependencies } = json(join(unpacked(), runtime, "package.json"));
		expect([dependencies.zod, devDependencies.zod]).toEqual(["4.6.7", "^3.25.0"]);
	});

	it.each([
		["another range comes first", (text) => text.replace("{", '{ "devDependencies": { "zod": "^3.25.0" },')],
		[
			"only another range is spaced as npm spaces it",
			(text) => text.replace('"zod": ', '"zod":').replace(/\}$/, ', "devDependencies": { "zod": "^3.25.0" } }'),
		],
	])("refuses a manifest where %s", (_, change) => {
		const path = join(root, runtime, "package.json");
		put(path, change(readFileSync(path, "utf8")));
		refuses(
			"the first zod range in @anthropic-ai/sandbox-runtime's package.json is not the one its dependencies name",
		);
	});

	it("refuses when sandbox-runtime needs no zod, or two", () => {
		install({ zods: ["node_modules/zod", `${runtime}/node_modules/commander/node_modules/zod`] });
		refuses("@anthropic-ai/sandbox-runtime needs one zod, and 2 are installed");
		rmSync(root, { recursive: true });
		install({ zods: [] });
		refuses("@anthropic-ai/sandbox-runtime needs one zod, and 0 are installed");
	});
});

// The script run in a root of its own, with an npm whose build does nothing and whose workspaces are two ready tarballs.
describe("pack.mjs", { timeout: 60_000 }, () => {
	const pack = () => {
		const npm = execFileSync("bash", ["-c", "command -v npm"], { encoding: "utf8" }).trim();
		const other = join(directory, "other-0.0.0.tgz");
		put(other, "other");
		put(
			join(directory, "bin/npm"),
			`#!/bin/sh\n[ "$1" = run ] && exit 0\n[ "$2" = --workspaces ] && exec cp '${tarball}' '${other}' "$5"\nexec '${npm}' "$@"\n`,
		);
		chmodSync(join(directory, "bin/npm"), 0o755);
		for (const name of ["pack.mjs", "carry-sandbox-runtime.mjs"])
			put(join(root, "scripts", name), readFileSync(new URL(name, import.meta.url), "utf8"));
		put(join(root, "tools.yaml"), "");
		put(join(root, ".npmrc"), "");
		put(join(root, "packages/pipeline/package.json"), { name: "@melian-agent/pipeline", version: "1.2.3" });
		symlinkSync(fileURLToPath(new URL("../node_modules/semver", import.meta.url)), join(root, "node_modules/semver"));
		const env = { ...process.env, PATH: `${join(directory, "bin")}:${process.env.PATH}`, INIT_CWD: directory };
		return spawnSync(process.execPath, [join(root, "scripts/pack.mjs"), "release"], { env, encoding: "utf8" });
	};

	it("writes every tarball, the pipeline's with its copy", () => {
		expect(pack()).toMatchObject({ status: 0, stderr: "" });
		expect(readdirSync(destination).sort()).toEqual(["melian-agent-pipeline-1.2.3.tgz", "other-0.0.0.tgz"]);
		expect(json(join(unpacked(), "package.json")).bundleDependencies).toEqual(["@anthropic-ai/sandbox-runtime"]);
	});

	it("refuses a release folder that holds something, such as an older release", () => {
		put(join(destination, "old.tgz"), "old");
		expect(pack()).toMatchObject({ status: 64, stderr: `${destination} is not empty\n` });
		expect(readdirSync(destination)).toEqual(["old.tgz"]);
	});

	it("writes no tarball when the copy is refused", () => {
		edit("node_modules/zod/package.json", (manifest) => {
			manifest.version = "4.6.6";
		});
		const { status, stderr } = pack();
		expect(status).toBe(1);
		expect(stderr).toContain("is not what package-lock.json names; run npm ci");
		expect(readdirSync(destination)).toEqual([]);
	});
});

// The audit step of check.yml, run over an install of the tarball with a stand-in for npm's advisory service.
describe("the published audit", { timeout: 60_000 }, () => {
	const { run } = parse(
		readFileSync(new URL("../.github/workflows/check.yml", import.meta.url), "utf8"),
	).jobs.check.steps.find(({ name }) => name === "Pack, install, and run the published CLI");
	const lines = run.split("\n");
	const audit = lines.findIndex((line) => line.startsWith("npm audit"));
	let server;
	let asked;

	beforeEach(async () => {
		asked = [];
		server = createServer((request, response) => {
			const chunks = [];
			request.on("data", (chunk) => chunks.push(chunk));
			request.on("end", () => {
				if (request.url !== "/-/npm/v1/security/advisories/bulk") return response.writeHead(404).end("{}");
				const body = Buffer.concat(chunks);
				const query = JSON.parse(request.headers["content-encoding"] === "gzip" ? gunzipSync(body) : body);
				asked.push(query.zod);
				const flawed = (query.zod ?? []).some((version) => version.startsWith("3."));
				const advisory = {
					id: 1,
					url: "https://github.com/advisories/GHSA-mrhx-c7xc-m3w5",
					title: "Zod can exhaust memory",
					severity: "high",
					vulnerable_versions: "<4.6.6",
				};
				response.setHeader("content-type", "application/json");
				response.end(JSON.stringify(flawed ? { zod: [advisory] } : {}));
			});
		});
		await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
	});
	afterEach(() => new Promise((closed) => server.close(closed)));

	const auditOf = async () => {
		carry();
		const project = join(directory, "project");
		put(join(project, "package.json"), { name: "project", version: "1.0.0" });
		const registry = `http://127.0.0.1:${server.address().port}/`;
		put(join(project, ".npmrc"), `registry=${registry}\nnoproxy=127.0.0.1\n`);
		const env = { ...process.env, npm_config_registry: registry, NO_PROXY: "127.0.0.1", no_proxy: "127.0.0.1" };
		const exec = promisify(execFile);
		await exec("npm", ["install", "--ignore-scripts", "--no-audit", packed()], { cwd: project, env });
		return exec("bash", ["-eo", "pipefail", "-c", lines[audit]], { cwd: project, env }).then(
			() => ({ code: 0 }),
			({ code, stdout }) => ({ code, stdout }),
		);
	};

	it("follows the install", () => {
		const installs = lines.findIndex((line) => line.startsWith("npm install "));
		expect(installs).toBeGreaterThan(-1);
		expect(audit).toBeGreaterThan(installs);
	});

	it("passes when the copy carries zod 4", async () => {
		expect(await auditOf()).toEqual({ code: 0 });
		expect(asked).toEqual([["4.6.7"]]);
	});

	it("fails when the copy carries zod 3", async () => {
		install({ zod: "3.25.76", range: "^2.0.0" });
		expect(await auditOf()).toEqual({ code: 1, stdout: expect.stringContaining("GHSA-mrhx-c7xc-m3w5") });
		expect(asked).toEqual([["3.25.76"]]);
	});
});
