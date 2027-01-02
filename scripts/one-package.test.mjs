import { execFile, execFileSync, spawnSync } from "node:child_process";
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
import { promisify } from "node:util";
import { gunzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { onePackage } from "./one-package.mjs";

const runtime = "node_modules/@anthropic-ai/sandbox-runtime";
const helper = `${runtime}/vendor/apply-seccomp`;
const started = process.cwd();
let directory;
let root;
let packed;
let made;
let tarball;

const put = (path, content) => {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, typeof content === "string" ? content : JSON.stringify(content, null, 2));
};
const json = (path) => JSON.parse(readFileSync(path, "utf8"));
const unpacked = () => {
	const to = mkdtempSync(join(directory, "unpacked-"));
	execFileSync("tar", ["xzf", tarball, "-C", to]);
	return join(to, "package");
};
const carry = (release) => {
	const scratch = mkdtempSync(join(directory, "scratch-"));
	vi.stubEnv("TMPDIR", scratch);
	try {
		tarball = onePackage({ root, packed, directory: made, release });
	} finally {
		expect(readdirSync(scratch).filter((name) => name.startsWith("melian-pack-"))).toEqual([]);
	}
};

// Writes a workspace package's tarball, as our build would pack it.
const pack = (name, fields) => {
	const source = mkdtempSync(join(directory, "source-"));
	put(join(source, "package/package.json"), { name, version: "1.2.3", files: ["dist"], ...fields });
	put(join(source, "package/dist/index.js"), `// ${name}\n`);
	execFileSync("tar", [
		"czf",
		join(packed, `${name.replace("@", "").replace("/", "-")}.tgz`),
		"-C",
		source,
		"package",
	]);
};

// Writes the lockfile's entry for a package, whose tarball npm reads from this machine and not from a registry.
const lock = (manifest, files = {}, text = (written) => written) => {
	const source = mkdtempSync(join(directory, "source-"));
	put(join(source, "package/package.json"), text(`${JSON.stringify(manifest, null, 2)}\n`));
	for (const [path, mode] of Object.entries(files)) {
		put(join(source, "package", path), "#!/bin/sh\n");
		chmodSync(join(source, "package", path), mode);
	}
	const archive = join(source, "package.tgz");
	execFileSync("tar", ["czf", archive, "-C", source, "package"]);
	const integrity = `sha512-${createHash("sha512").update(readFileSync(archive)).digest("base64")}`;
	return { ...manifest, resolved: `file:${archive}`, integrity };
};

// A root whose lockfile gives sandbox-runtime a zod that its own range refuses, as our override does.
const create = ({ zod = "4.6.7", range = "^3.25.0", files = {}, extra = {}, fields = {}, other, manifest } = {}) => {
	const dependencies = { "@anthropic-ai/sandbox-runtime": "0.0.81", commander: "15.0.0" };
	const pipeline = { name: "@melian-agent/pipeline", version: "1.2.3", dependencies };
	const project = { name: "root", version: "1.0.0", workspaces: ["packages/*"] };
	put(join(root, "package.json"), {
		...project,
		overrides: { "@anthropic-ai/sandbox-runtime": other ? { zod, commander: { zod: other } } : { zod } },
	});
	put(join(root, "packages/pipeline/package.json"), pipeline);
	put(join(root, ".npmrc"), "");
	const carried = {
		name: "@anthropic-ai/sandbox-runtime",
		version: "0.0.81",
		license: "Apache-2.0",
		bin: { srt: "dist/cli.js" },
		dependencies: { commander: "^12.1.0", zod: range },
		devDependencies: { zod: "^3.25.0" },
		...fields,
	};
	const commander = {
		name: "commander",
		version: "12.1.0",
		license: "MIT",
		bin: { com: "com.js" },
		...(other && { dependencies: { zod: "^3.0.0" } }),
	};
	put(join(root, "package-lock.json"), {
		name: "root",
		version: "1.0.0",
		lockfileVersion: 3,
		requires: true,
		packages: {
			"": project,
			"node_modules/@melian-agent/pipeline": { resolved: "packages/pipeline", link: true },
			"packages/pipeline": pipeline,
			[runtime]: lock(carried, { "vendor/apply-seccomp": 0o755, "dist/cli.js": 0o644, ...files }, manifest),
			[`${runtime}/node_modules/commander`]: lock(commander, { "com.js": 0o644 }),
			...(other && {
				[`${runtime}/node_modules/commander/node_modules/zod`]: lock({
					name: "zod",
					version: other,
					license: "MIT",
				}),
			}),
			"node_modules/commander": lock({ name: "commander", version: "15.0.0", license: "MIT" }),
			"node_modules/zod": lock({ name: "zod", version: zod, license: "MIT", ...extra }),
		},
	});
};

beforeEach(() => {
	directory = mkdtempSync(join(tmpdir(), "melian-carry-"));
	// A fault in the script could run npm in the folder the tests run in, so that is never the checkout.
	process.chdir(directory);
	// npm finds a package in its cache by hash alone, so a test that shared one could pass on another's package.
	vi.stubEnv("npm_config_cache", join(directory, "cache"));
	// Once in a while npm asks for its newest version, and prints that there is one.
	vi.stubEnv("npm_config_update_notifier", "false");
	root = join(directory, "root");
	packed = join(directory, "packed");
	made = join(directory, "made");
	for (const path of [packed, made]) mkdirSync(path);
	put(join(root, "LICENSE"), "Our licence.\n");
	pack("melian", {
		private: true,
		scripts: { prepack: "false" },
		dependencies: { "@melian-agent/pipeline": "1.2.3" },
		devDependencies: { "@melian-agent/evals": "1.2.3" },
	});
	pack("@melian-agent/pipeline", {
		private: true,
		dependencies: { "@melian-agent/core": "1.2.3", "@anthropic-ai/sandbox-runtime": "0.0.81" },
	});
	pack("@melian-agent/core", { private: true });
	pack("@melian-agent/evals", { private: true });
	create();
});
afterEach(() => {
	vi.unstubAllEnvs();
	process.chdir(started);
	rmSync(directory, { recursive: true, force: true });
});

describe("onePackage", { timeout: 60_000 }, () => {
	it("puts sandbox-runtime and what it needs in the package, and changes zod's range alone", () => {
		carry();
		const shipped = unpacked();
		expect(json(join(shipped, "package.json"))).toEqual({
			name: "melian",
			version: "1.2.3",
			files: ["dist", "NOTICE"],
			dependencies: {
				"@melian-agent/pipeline": "1.2.3",
				"@melian-agent/core": "1.2.3",
				"@anthropic-ai/sandbox-runtime": "0.0.81",
			},
			bundleDependencies: ["@melian-agent/pipeline", "@melian-agent/core", "@anthropic-ai/sandbox-runtime"],
		});
		expect(readdirSync(made)).toEqual(["melian-1.2.3.tgz"]);
		expect(readFileSync(join(shipped, "LICENSE"), "utf8")).toBe("Our licence.\n");
		expect(readFileSync(join(shipped, "dist/index.js"), "utf8")).toBe("// melian\n");
		expect(readdirSync(join(shipped, "node_modules/@melian-agent")).sort()).toEqual(["core", "pipeline"]);
		for (const name of ["core", "pipeline"])
			expect(readFileSync(join(shipped, "node_modules/@melian-agent", name, "dist/index.js"), "utf8")).toBe(
				`// @melian-agent/${name}\n`,
			);
		const { resolved, integrity, ...manifest } = json(join(root, "package-lock.json")).packages[runtime];
		const dependencies = { commander: "^12.1.0", zod: "4.6.7" };
		expect(readFileSync(join(shipped, runtime, "package.json"), "utf8")).toBe(
			`${JSON.stringify({ ...manifest, dependencies }, null, 2)}\n`,
		);
		expect(readFileSync(join(shipped, "NOTICE"), "utf8")).toBe(
			`This package carries a copy of these, each with its licence in its folder under node_modules:

- @anthropic-ai/sandbox-runtime 0.0.81
- commander 12.1.0
- zod 4.6.7

Melian changed one thing: the version of zod that @anthropic-ai/sandbox-runtime's package.json asks for.
`,
		);
		expect(json(join(shipped, "node_modules/zod/package.json")).version).toBe("4.6.7");
		expect(json(join(shipped, runtime, "node_modules/commander/package.json")).version).toBe("12.1.0");
		expect(existsSync(join(shipped, "node_modules/commander"))).toBe(false);
		expect(statSync(join(shipped, helper)).mode & 0o111).not.toBe(0);
	});

	// What git prints, in its own order: our three changes, and the one the case makes.
	const differs = (line) => {
		const ours = [
			"A\tshipped/package/NOTICE",
			`M\tgiven/package/${runtime}/package.json`,
			"M\tgiven/package/package.json",
		];
		const path = (entry) => entry.slice(entry.indexOf("package/"));
		const lines = [...ours, line].sort((a, b) => (path(a) < path(b) ? -1 : 1));
		return new Error(`the package differs from what npm installed:\n${lines.join("\n")}\n`);
	};

	const refuses = (reason) => {
		expect(carry).toThrow(reason);
		expect(readdirSync(made)).toEqual([]);
	};

	it("names a release's version and commit", () => {
		carry({ version: "0.1.0-next.20270103.1", commit: "c".repeat(40) });
		expect(readdirSync(made)).toEqual(["melian-0.1.0-next.20270103.1.tgz"]);
		expect(json(join(unpacked(), "package.json"))).toMatchObject({
			version: "0.1.0-next.20270103.1",
			gitHead: "c".repeat(40),
		});
	});

	it("names what the packages inside it need, since pnpm gives a package only what its own manifest names", () => {
		pack("@melian-agent/core", { dependencies: { semver: "7.8.5", yaml: "2.9.1" } });
		pack("melian", { dependencies: { "@melian-agent/pipeline": "1.2.3", semver: "7.8.5" } });
		carry();
		expect(json(join(unpacked(), "package.json")).dependencies).toEqual({
			"@melian-agent/pipeline": "1.2.3",
			semver: "7.8.5",
			"@melian-agent/core": "1.2.3",
			"@anthropic-ai/sandbox-runtime": "0.0.81",
			yaml: "2.9.1",
		});
	});

	it("refuses packages that need two versions of one package", () => {
		pack("@melian-agent/core", { dependencies: { semver: "7.8.4" } });
		pack("melian", { dependencies: { "@melian-agent/pipeline": "1.2.3", semver: "7.8.5" } });
		refuses("@melian-agent/core needs semver 7.8.4, and another package 7.8.5");
	});

	it("reads nothing from the checkout's own node_modules", () => {
		put(join(root, "node_modules/zod/package.json"), { name: "zod", version: "3.25.76" });
		put(join(root, runtime, "stray.js"), "");
		carry();
		const shipped = unpacked();
		expect(json(join(shipped, "node_modules/zod/package.json")).version).toBe("4.6.7");
		expect(existsSync(join(shipped, runtime, "stray.js"))).toBe(false);
	});

	it("refuses a package whose hash is not the lockfile's", () => {
		const path = join(root, "package-lock.json");
		const value = json(path);
		value.packages["node_modules/zod"].integrity = `sha512-${createHash("sha512").update("other").digest("base64")}`;
		put(path, value);
		refuses("EINTEGRITY");
	});

	it("runs no script of a package it installs", () => {
		const ran = join(directory, "ran");
		create({ extra: { hasInstallScript: true, scripts: { install: `touch ${ran}` } } });
		carry();
		expect(existsSync(ran)).toBe(false);
	});

	it("installs under the repository's .npmrc", () => {
		// npm hands its own settings to what it starts, so a gate run through it carries this one already.
		vi.stubEnv("npm_config_engine_strict", undefined);
		create({ extra: { engines: { node: "<1" } } });
		put(join(root, ".npmrc"), "engine-strict=true\n");
		refuses("EBADENGINE");
	});

	it("takes no notice of what is beside the packages", () => {
		put(join(root, "packages/.DS_Store"), "");
		mkdirSync(join(root, "packages/left"));
		carry();
		expect(json(join(unpacked(), "node_modules/zod/package.json")).version).toBe("4.6.7");
	});

	it("keeps a package's own .bin", () => {
		create({ files: { "dist/.bin/x.js": 0o644 } });
		carry();
		expect(existsSync(join(unpacked(), runtime, "dist/.bin/x.js"))).toBe(true);
	});

	// npm leaves such a file out of every package it packs.
	it("refuses when npm leaves out a file of the copy", () => {
		create({ files: { "dist/a\u001b]0;x.orig": 0o644 } });
		refuses(differs(`D\t"given/package/${runtime}/dist/a\\033]0;x.orig"`));
	});

	// Puts a program of our own before the real one on the PATH, and returns the real one's path.
	const program = (name, script) => {
		const real = execFileSync("bash", ["-c", `command -v ${name}`], { encoding: "utf8" }).trim();
		put(join(directory, "bin", name), `#!/bin/sh\n${script(real)}\n`);
		chmodSync(join(directory, "bin", name), 0o755);
		vi.stubEnv("PATH", `${join(directory, "bin")}:${process.env.PATH}`);
	};
	// An npm that runs `change` in the package it is about to pack.
	const npmThat = (change) => program("npm", (real) => `if [ "$1" = pack ]; then ${change}; fi\nexec '${real}' "$@"`);

	// npm packs a changed copy kept apart from the folders git compares, so git reports the change and nothing else.
	const packsChanged = (change) => npmThat(`cp -a . '${directory}/changed' && cd '${directory}/changed' && ${change}`);

	it.each([
		["other bytes", `echo >> ${helper}`, `M\tgiven/package/${helper}`],
		["a file that can no longer be run", `chmod a-x ${helper}`, `M\tgiven/package/${helper}`],
		["a file more", `touch ${runtime}/extra.js`, `A\tshipped/package/${runtime}/extra.js`],
		["another file of our own", "echo >> dist/index.js", "M\tgiven/package/dist/index.js"],
		[
			"another file of a package inside it",
			"echo >> node_modules/@melian-agent/core/dist/index.js",
			"M\tgiven/package/node_modules/@melian-agent/core/dist/index.js",
		],
	])("refuses a packed copy with %s", (_, change, line) => {
		packsChanged(change);
		refuses(differs(line));
	});

	it("packs when npm's copy is the same", () => {
		packsChanged("true");
		expect(carry).not.toThrow();
	});

	it.each(["the user's settings", "a repository around the temporary folder"])(
		"sees a changed line ending whatever git reads in %s",
		(place) => {
			const settings = "[core]\n\tautocrlf = true\n";
			if (place === "the user's settings") {
				put(join(directory, "gitconfig"), settings);
				vi.stubEnv("GIT_CONFIG_GLOBAL", join(directory, "gitconfig"));
			} else {
				execFileSync("git", ["init", "-q", directory]);
				put(join(directory, ".git/config"), settings);
			}
			packsChanged(`printf '#!/bin/sh\\r\\n' > ${helper}`);
			refuses(differs(`M\tgiven/package/${helper}`));
		},
	);

	it("carries a manifest laid out another way, changing zod's range alone", () => {
		create({ manifest: (text) => text.replaceAll("  ", "\t") });
		carry();
		expect(json(join(unpacked(), runtime, "package.json")).dependencies).toEqual({
			commander: "^12.1.0",
			zod: "4.6.7",
		});
	});

	it.each([
		["as a peer alone", { peerDependencies: { zod: "^3.25.0" }, dependencies: { commander: "^12.1.0" } }],
		["with no dependencies", { peerDependencies: { zod: "^3.25.0", commander: "^12.1.0" }, dependencies: undefined }],
		["by a range semver cannot read", { dependencies: { commander: "^12.1.0", zod: "latest" } }],
	])("refuses a manifest that asks for zod %s", (_, fields) => {
		create({ fields });
		refuses("@anthropic-ai/sandbox-runtime names no range for zod in its dependencies");
	});

	it("refuses a packed manifest that differs in more than zod's range", () => {
		packsChanged(`sed -i.bak 's/Apache-2.0/MIT/' ${runtime}/package.json && rm ${runtime}/package.json.bak`);
		refuses(`npm changed ${runtime}/package.json as it packed it`);
	});

	it("refuses a packed manifest of our own that differs from the one it wrote", () => {
		packsChanged(`sed -i.bak 's/"NOTICE"/"NOTICE", "x"/' package.json && rm package.json.bak`);
		refuses("npm changed package.json as it packed it");
	});

	it("sees a changed line ending whatever git reads in the system's settings", () => {
		put(join(directory, "system"), "[core]\n\tautocrlf = true\n");
		program("git", (real) => `GIT_CONFIG_SYSTEM='${directory}/system' exec '${real}' "$@"`);
		packsChanged(`printf '#!/bin/sh\\r\\n' > ${helper}`);
		refuses(differs(`M\tgiven/package/${helper}`));
	});

	it("refuses when git fails after printing what was expected", () => {
		program("git", (real) => `'${real}' "$@"; echo broken >&2; exit 2`);
		refuses("broken");
	});

	it("reads the zod that sandbox-runtime resolves, and not one another package brings", () => {
		create({ other: "3.25.76" });
		carry();
		const shipped = unpacked();
		expect(json(join(shipped, runtime, "package.json")).dependencies.zod).toBe("4.6.7");
		expect(json(join(shipped, runtime, "node_modules/commander/node_modules/zod/package.json")).version).toBe(
			"3.25.76",
		);
	});

	it("refuses when the git on the PATH cannot compare", () => {
		program("git", () => "echo no git here >&2; exit 2");
		refuses("the package differs from what npm installed:\nno git here\n");
	});

	it("asks for the copy's removal once sandbox-runtime accepts the locked zod", () => {
		create({ range: "^3.25.0 || ^4.0.0" });
		refuses("@anthropic-ai/sandbox-runtime now accepts zod 4.6.7, so Melian need not carry it: remove the copy");
	});
});

// The script run in a root of its own, with an npm whose build does nothing and whose workspaces are ready tarballs.
describe("pack.mjs", { timeout: 60_000 }, () => {
	let release;
	const run = () => {
		const npm = execFileSync("bash", ["-c", "command -v npm"], { encoding: "utf8" }).trim();
		const log = join(directory, "ran");
		put(
			join(directory, "bin/npm"),
			`#!/bin/sh\n[ "$1" = run ] && { echo "$2" >> '${log}'; exit; }\n[ "$2" = --workspaces ] && exec cp '${packed}'/* "$5"\nexec '${npm}' "$@"\n`,
		);
		chmodSync(join(directory, "bin/npm"), 0o755);
		for (const name of ["pack.mjs", "one-package.mjs"])
			put(join(root, "scripts", name), readFileSync(new URL(name, import.meta.url), "utf8"));
		put(join(root, "tools.yaml"), "tools");
		mkdirSync(join(root, "node_modules"));
		symlinkSync(fileURLToPath(new URL("../node_modules/semver", import.meta.url)), join(root, "node_modules/semver"));
		release = join(directory, "releases/one");
		const env = { ...process.env, PATH: `${join(directory, "bin")}:${process.env.PATH}`, INIT_CWD: directory };
		return spawnSync(process.execPath, [join(root, "scripts/pack.mjs"), "releases/one"], {
			cwd: directory,
			env,
			encoding: "utf8",
		});
	};

	it("writes one package, once it has built", () => {
		expect(run()).toMatchObject({ status: 0, stderr: "" });
		expect(readdirSync(dirname(release))).toEqual(["one"]);
		expect(readdirSync(release)).toEqual(["melian-1.2.3.tgz"]);
		tarball = join(release, "melian-1.2.3.tgz");
		expect(json(join(unpacked(), "package.json"))).not.toHaveProperty("gitHead");
		expect(readFileSync(join(directory, "ran"), "utf8")).toBe("build\n");
		const copied = ["tools.yaml", "release-policy.npmrc"].map((name) => join(root, "packages/pipeline", name));
		expect(copied.map((path) => readFileSync(path, "utf8"))).toEqual(["tools", ""]);
	});

	it("writes nothing when the package is refused", () => {
		create({ range: "^4.0.0" });
		const { status, stderr } = run();
		expect(status).toBe(1);
		expect(stderr).toContain("now accepts zod 4.6.7");
		expect(readdirSync(dirname(release))).toEqual([]);
	});

	it("leaves an older release as it was, and adds nothing to it", () => {
		put(join(directory, "releases/one/old.tgz"), "old");
		const { status, stderr } = run();
		expect(status).toBe(1);
		expect(stderr).toContain("ENOTEMPTY");
		expect(readdirSync(dirname(release))).toEqual(["one"]);
		expect(readdirSync(release)).toEqual(["old.tgz"]);
	});
});

// The audit in try-package.sh, run over an install of the package with a stand-in for npm's advisory service.
describe("the published audit", { timeout: 60_000 }, () => {
	const lines = readFileSync(new URL("try-package.sh", import.meta.url), "utf8").split("\n");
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
		await exec("npm", ["install", "--ignore-scripts", "--no-audit", tarball], { cwd: project, env });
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
		create({ zod: "3.25.76", range: "^2.0.0" });
		expect(await auditOf()).toEqual({ code: 1, stdout: expect.stringContaining("GHSA-mrhx-c7xc-m3w5") });
		expect(asked).toEqual([["3.25.76"]]);
	});
});
