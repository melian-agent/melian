import { execFileSync, spawn, spawnSync } from "node:child_process";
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
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const runtime = "@anthropic-ai/sandbox-runtime";
const inside = "dist/node_modules";
const helper = `${inside}/${runtime}/vendor/apply-seccomp`;
let directory;
let root;
let env;

const put = (path, content, mode) => {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, typeof content === "string" ? content : JSON.stringify(content, null, 2));
	if (mode !== undefined) chmodSync(path, mode);
};
const json = (path) => JSON.parse(readFileSync(path, "utf8"));
const git = (...args) =>
	execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], {
		cwd: root,
		encoding: "utf8",
		env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
	}).trim();
const commit = () => {
	git("add", "-A");
	git("commit", "-q", "--allow-empty", "-m", "more");
	return git("rev-parse", "HEAD");
};

// A lockfile's entry for a package, whose tarball npm reads from this machine and not from a registry.
const lock = (manifest, files = {}) => {
	const source = mkdtempSync(join(directory, "source-"));
	put(join(source, "package/package.json"), manifest);
	for (const [path, mode] of Object.entries(files)) put(join(source, "package", path), "#!/bin/sh\n", mode);
	const archive = join(source, "package.tgz");
	execFileSync("tar", ["czf", archive, "-C", source, "package"]);
	const integrity = `sha512-${createHash("sha512").update(readFileSync(archive)).digest("base64")}`;
	return { ...manifest, resolved: `file:${archive}`, integrity };
};

// What a workspace package names and ships. Its build writes dist, which git ignores as this repository's does.
const workspaces = () => ({
	cli: {
		name: "melian",
		dependencies: { "@melian-agent/pipeline": "0.0.0", zod: "4.6.7" },
		devDependencies: { "@melian-agent/evals": "0.0.0" },
	},
	pipeline: {
		name: "@melian-agent/pipeline",
		files: ["dist", "tools.yaml", "release-policy.npmrc"],
		dependencies: { "@melian-agent/core": "0.0.0", [runtime]: "0.0.81" },
	},
	core: { name: "@melian-agent/core", dependencies: {} },
	evals: { name: "@melian-agent/evals", dependencies: {} },
});

// A repository whose lockfile gives sandbox-runtime a zod that its own range refuses, as our override does.
const create = ({ change = () => {}, range = "^3.25.0", zod = {}, fields = {}, files = {} } = {}) => {
	const packages = workspaces();
	change(packages);
	const project = { name: "root", version: "1.0.0", type: "module", workspaces: ["packages/*"] };
	const entries = {};
	for (const [folder, fields] of Object.entries(packages)) {
		const ran = `node -e "fs.writeFileSync('${join(directory, "ran")}','')"`;
		const manifest = {
			version: "0.0.0",
			private: true,
			license: "MIT",
			files: ["dist"],
			scripts: { prepack: ran, prepare: ran },
			...fields,
		};
		put(join(root, "packages", folder, "package.json"), manifest);
		entries[`node_modules/${manifest.name}`] = { resolved: `packages/${folder}`, link: true };
		entries[`packages/${folder}`] = manifest;
	}
	put(join(root, "package.json"), {
		...project,
		scripts: { build: "node build.mjs" },
		overrides: { [runtime]: { zod: "4.6.7" } },
	});
	const carried = {
		name: runtime,
		version: "0.0.81",
		license: "Apache-2.0",
		dependencies: { commander: "^12.1.0", zod: range },
		...fields,
	};
	put(join(root, "package-lock.json"), {
		name: "root",
		version: "1.0.0",
		lockfileVersion: 3,
		requires: true,
		packages: {
			"": project,
			...entries,
			[`node_modules/${runtime}`]: lock(carried, { "vendor/apply-seccomp": 0o755, "dist/cli.js": 0o644, ...files }),
			[`node_modules/${runtime}/node_modules/commander`]: lock({ name: "commander", version: "12.1.0" }),
			"node_modules/zod": lock({ name: "zod", version: "4.6.7", ...zod }),
		},
	});
	commit();
};

beforeEach(() => {
	directory = mkdtempSync(join(tmpdir(), "melian-pack-test-"));
	root = join(directory, "root");
	for (const name of ["root", "elsewhere", "scratch", "bin"]) mkdirSync(join(directory, name));
	git("init", "-q");
	// npm hands its own settings to what it starts, so a gate run through it could turn scripts off for the script.
	env = {
		...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^npm_/i.test(name))),
		INIT_CWD: directory,
		TMPDIR: join(directory, "scratch"),
		PATH: `${join(directory, "bin")}:${process.env.PATH}`,
		// npm finds a package in its cache by hash alone, so a test that shared one could pass on another's package.
		npm_config_cache: join(directory, "cache"),
		npm_config_update_notifier: "false",
	};
	for (const script of ["pack.mjs", "repack.mjs"])
		put(join(root, "scripts", script), readFileSync(new URL(script, import.meta.url), "utf8"));
	put(
		join(root, ".gitignore"),
		"node_modules\ndist\n/packages/pipeline/tools.yaml\n/packages/pipeline/release-policy.npmrc\n",
	);
	put(join(root, "LICENSE"), "Our licence.\n");
	put(join(root, "tools.yaml"), "tools\n");
	put(join(root, ".npmrc"), "audit=false\n");
	put(
		join(root, "build.mjs"),
		`import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
for (const name of readdirSync("packages")) {
	mkdirSync("packages/" + name + "/dist", { recursive: true });
	writeFileSync("packages/" + name + "/dist/index.js", "// " + name + "\\n");
}
`,
	);
	mkdirSync(join(root, "node_modules"));
	symlinkSync(fileURLToPath(new URL("../node_modules/semver", import.meta.url)), join(root, "node_modules/semver"));
	create();
});
afterEach(() => rmSync(directory, { recursive: true, force: true }));

const release = () => join(directory, "releases/one");
const command = (...more) => [process.execPath, [join(root, "scripts/pack.mjs"), "releases/one", ...more]];
// Neither the root nor the folder npm says it was called from, so that the script must name each.
const options = (more = {}) => ({ cwd: join(directory, "elsewhere"), encoding: "utf8", env: { ...env, ...more } });
const left = () => readdirSync(join(directory, "scratch")).filter((name) => name.startsWith("melian-pack-"));
const pack = (...more) => {
	const result = spawnSync(...command(...more), options());
	expect(left()).toEqual([]);
	return result;
};
const refuses = (reason) => {
	const { status, stderr } = pack();
	expect(stderr).toContain(reason);
	expect(status).toBe(1);
	expect(existsSync(join(directory, "releases"))).toBe(false);
};
const shipped = () => {
	const [name, ...others] = readdirSync(release());
	expect(others).toEqual([]);
	const to = mkdtempSync(join(directory, "shipped-"));
	execFileSync("tar", ["xzf", join(release(), name), "-C", to]);
	return join(to, "package");
};

describe("pack.mjs", { timeout: 60_000 }, () => {
	// Puts a program of our own before the real one on the PATH.
	const program = (name, script) => {
		const real = execFileSync("bash", ["-c", `command -v ${name}`], { encoding: "utf8" }).trim();
		put(join(directory, "bin", name), `#!/bin/sh\n${script(real)}\n`, 0o755);
	};

	it("makes one package of the command, what it needs, and sandbox-runtime", () => {
		const { status, stdout } = pack();
		expect(status).toBe(0);
		const head = git("rev-parse", "HEAD");
		expect(stdout).toContain(`packing ${head}`);
		expect(readdirSync(release())).toEqual(["melian-0.0.0.tgz"]);
		mkdirSync(join(directory, "plain"));
		expect(statSync(release()).mode).toBe(statSync(join(directory, "plain")).mode);
		const path = shipped();
		expect(json(join(path, "package.json"))).toEqual({
			name: "melian",
			version: "0.0.0",
			license: "MIT",
			files: ["dist"],
			gitHead: head,
			dependencies: { zod: "4.6.7", commander: "12.1.0" },
		});
		expect(readdirSync(path).sort()).toEqual(["LICENSE", "dist", "package.json"]);
		expect(readFileSync(join(path, "LICENSE"), "utf8")).toBe("Our licence.\n");
		expect(readFileSync(join(path, "dist/index.js"), "utf8")).toBe("// cli\n");
		expect(readdirSync(join(path, inside, "@melian-agent")).sort()).toEqual(["core", "pipeline"]);
		const pipeline = join(path, inside, "@melian-agent/pipeline");
		expect(
			["dist/index.js", "tools.yaml", "release-policy.npmrc"].map((name) =>
				readFileSync(join(pipeline, name), "utf8"),
			),
		).toEqual(["// pipeline\n", "tools\n", "audit=false\n"]);
		const { resolved, integrity, ...manifest } = json(join(root, "package-lock.json")).packages[
			`node_modules/${runtime}`
		];
		expect(json(join(path, inside, runtime, "package.json"))).toEqual(manifest);
		// Named by the package, so that npm installs it and its audit sees it.
		expect(existsSync(join(path, inside, runtime, "node_modules"))).toBe(false);
		expect(statSync(join(path, helper)).mode & 0o111).not.toBe(0);
		// Neither a package's own scripts nor one it installs.
		expect(existsSync(join(directory, "ran"))).toBe(false);
	});

	it("takes the commit and nothing else the checkout holds", () => {
		put(join(root, "packages/core/dist/left.js"), "// an older build's");
		put(join(root, "packages/cli/dist/.env"), "token");
		put(join(root, "node_modules/zod/package.json"), { name: "zod", version: "3.25.76" });
		put(join(root, "node_modules", runtime, "stray.js"), "");
		put(join(root, "tools.yaml"), "changed\n");
		put(join(root, "packages/cli/new.js"), "");
		expect(pack().status).toBe(0);
		const path = shipped();
		expect(readdirSync(join(path, "dist")).sort()).toEqual(["index.js", "node_modules"]);
		expect(readdirSync(join(path, inside, "@melian-agent/core/dist"))).toEqual(["index.js"]);
		expect(readdirSync(join(path, inside, runtime)).sort()).toEqual(["dist", "package.json", "vendor"]);
		expect(readFileSync(join(path, inside, "@melian-agent/pipeline/tools.yaml"), "utf8")).toBe("tools\n");
		expect(json(join(path, "package.json")).dependencies.zod).toBe("4.6.7");
	});

	it("names a release's version, and the commit it was at when it began", async () => {
		const first = git("rev-parse", "HEAD");
		const npm = execFileSync("bash", ["-c", "command -v npm"], { encoding: "utf8" }).trim();
		put(
			join(directory, "bin/npm"),
			`#!/bin/sh\nif [ "$1" = ci ]; then git -C '${root}' -c user.name=t -c user.email=t@t commit -q --allow-empty -m moved; fi\nexec '${npm}' "$@"\n`,
			0o755,
		);
		expect(pack("--version", "0.1.0-next.20270103.1").status).toBe(0);
		expect(git("rev-parse", "HEAD")).not.toBe(first);
		expect(readdirSync(release())).toEqual(["melian-0.1.0-next.20270103.1.tgz"]);
		expect(json(join(shipped(), "package.json"))).toMatchObject({ version: "0.1.0-next.20270103.1", gitHead: first });
	});

	it("packs its own checkout, whatever repository its caller works in", () => {
		const other = join(directory, "other");
		mkdirSync(other);
		git("-C", other, "init", "-q");
		const caller = { GIT_DIR: join(other, ".git"), GIT_WORK_TREE: other, GIT_INDEX_FILE: join(other, "index") };
		expect(spawnSync(...command(), options(caller)).status).toBe(0);
		expect(json(join(shipped(), "package.json")).gitHead).toBe(git("rev-parse", "HEAD"));
	});

	it.each(["the user's settings", "the system's settings", "the user's attributes"])(
		"keeps a file's bytes whatever %s say",
		(place) => {
			const settings = "[core]\n\tautocrlf = true\n";
			if (place === "the user's settings") put(join(directory, ".gitconfig"), settings);
			else if (place === "the user's attributes")
				put(join(directory, ".config/git/attributes"), "* text eol=crlf\n");
			else {
				put(join(directory, "system"), settings);
				program("git", (real) => `GIT_CONFIG_SYSTEM='${directory}/system' exec '${real}' "$@"`);
			}
			const home = { HOME: directory, XDG_CONFIG_HOME: join(directory, ".config") };
			expect(spawnSync(...command(), options(home)).status).toBe(0);
			expect(readFileSync(join(shipped(), "LICENSE"), "utf8")).toBe("Our licence.\n");
		},
	);

	it("names what each package inside needs, once", () => {
		create({
			change: ({ cli, core }) => {
				cli.dependencies.semver = "7.8.5";
				Object.assign(core.dependencies, { semver: "7.8.5", zod: "4.6.7" });
			},
			// npm must find it in the lockfile.
			files: {},
		});
		const path = join(root, "package-lock.json");
		const value = json(path);
		value.packages["node_modules/semver"] = lock({ name: "semver", version: "7.8.5" });
		put(path, value);
		commit();
		expect(pack().status).toBe(0);
		expect(json(join(shipped(), "package.json")).dependencies).toEqual({
			zod: "4.6.7",
			semver: "7.8.5",
			commander: "12.1.0",
		});
	});

	it("refuses packages that need two versions of one package", () => {
		create({ change: ({ cli }) => Object.assign(cli.dependencies, { commander: "15.0.0" }) });
		const path = join(root, "package-lock.json");
		const value = json(path);
		value.packages["node_modules/commander"] = lock({ name: "commander", version: "15.0.0" });
		put(path, value);
		commit();
		refuses(`${runtime} needs commander 12.1.0, and another package 15.0.0`);
	});

	it("refuses a package whose hash is not the lockfile's", () => {
		const path = join(root, "package-lock.json");
		const value = json(path);
		value.packages["node_modules/zod"].integrity = `sha512-${createHash("sha512").update("other").digest("base64")}`;
		put(path, value);
		commit();
		refuses("EINTEGRITY");
	});

	it("runs no script of a package it installs", () => {
		const scripts = { install: `touch '${join(directory, "ran")}'` };
		create({ zod: { hasInstallScript: true, scripts } });
		expect(pack().status).toBe(0);
		expect(existsSync(join(directory, "ran"))).toBe(false);
	});

	it("installs under the repository's .npmrc", () => {
		put(join(root, ".npmrc"), "engine-strict=true\n");
		create({ zod: { engines: { node: "<1" } } });
		refuses("EBADENGINE");
	});

	it("quotes the name of a link", () => {
		symlinkSync("x", join(root, "a\u001b]0;x\u202e"));
		commit();
		refuses(`could be any file: "a\\033]0;x\\342\\200\\256"\n`);
	});

	it.each(["LICENSE", "tools.yaml", ".npmrc", "packages/core/link"])(
		"refuses a commit in which %s is a link, whose target could be any file",
		(name) => {
			put(join(directory, "secret"), "token=1");
			rmSync(join(root, name), { force: true });
			symlinkSync(join(directory, "secret"), join(root, name));
			commit();
			refuses(`the commit holds a link, whose target could be any file: ${name}`);
		},
	);

	it.each([
		["as a peer alone", { peerDependencies: { zod: "^3.25.0" }, dependencies: { commander: "^12.1.0" } }],
		["by a range semver cannot read", { dependencies: { commander: "^12.1.0", zod: "latest" } }],
		["with no dependencies", { dependencies: undefined }],
	])("refuses a sandbox-runtime that asks for zod %s", (_, fields) => {
		create({ fields });
		refuses(`${runtime} names no range for zod in its dependencies`);
	});

	it("says when sandbox-runtime need not travel inside any more", () => {
		create({ range: "^3.25.0 || ^4.0.0" });
		refuses(`${runtime} now accepts zod 4.6.7, so Melian need not carry it: name it as a dependency`);
	});

	// npm leaves such a file out of every package it packs.
	it("refuses when npm leaves out a file", () => {
		create({ files: { "dist/a\u001b]0;x.orig": 0o644 } });
		refuses(`the package differs from what went in: ["${inside}/${runtime}/dist/a\\u001b]0;x.orig"]\n`);
	});

	it("names such a file with each character a terminal could act on written out", () => {
		const odd = [0x7f, 0x9b, 0x202e, 0x2028, 0x1f600].map((code) => String.fromCodePoint(code)).join("");
		create({ files: { [`dist/~ ${odd}.orig`]: 0o644 } });
		refuses(`/dist/~ \\u{7f}\\u{9b}\\u{202e}\\u{2028}\\u{1f600}.orig"]\n`);
	});

	// npm packs a changed copy kept apart from the folders git compares, so git reports the change and nothing else.
	const packsChanged = (change) =>
		program(
			"npm",
			(real) =>
				`if [ "$3" = --json ]; then cp -a . '${directory}/changed' && cd '${directory}/changed' && ${change}; fi\nexec '${real}' "$@"`,
		);
	it.each([
		["other bytes", `echo >> ${helper}`, helper],
		["a file that can no longer be run", `chmod a-x ${helper}`, helper],
		["a changed line ending", `printf '#!/bin/sh\\r\\n' > ${helper}`, helper],
		["a file more", "touch dist/x.js", "dist/x.js"],
		["a file less", "rm LICENSE", "LICENSE"],
		["another file of our own", "echo >> dist/index.js", "dist/index.js"],
		["a file under another name", "mv dist/index.js dist/a.js", 'dist/a.js","dist/index.js'],
	])("refuses a packed copy with %s", (_, change, names) => {
		packsChanged(change);
		refuses(`the package differs from what went in: ["${names}"]\n`);
	});

	it("packs when npm's copy is the same", () => {
		packsChanged("true");
		expect(pack().status).toBe(0);
	});

	it("refuses a packed manifest that differs from the one it wrote", () => {
		packsChanged(`sed -i.bak 's/"MIT"/"ISC"/' package.json && rm package.json.bak`);
		refuses("npm changed package.json as it packed it");
	});

	it("leaves an older release as it was, and adds nothing to it", () => {
		put(join(release(), "old.tgz"), "old");
		const { status, stderr } = pack();
		expect(status).toBe(1);
		expect(stderr).toContain("ENOTEMPTY");
		expect(readdirSync(join(directory, "releases"))).toEqual(["one"]);
		expect(readdirSync(release())).toEqual(["old.tgz"]);
	});

	it("publishes one whole release when two are packed at once into one folder", async () => {
		program(
			"npm",
			(real) =>
				`[ -n "$HOLD" ] && [ "$1" = run ] && { : > "$HOLD-held"; while [ ! -e "$HOLD-go" ]; do sleep 0.05; done; }\nexec '${real}' "$@"`,
		);
		const hold = join(directory, "first");
		const first = spawn(...command("--version", "0.1.0"), {
			...options({ HOLD: hold }),
			stdio: ["ignore", "ignore", "pipe"],
		});
		let stderr = "";
		first.stderr.setEncoding("utf8").on("data", (text) => {
			stderr += text;
		});
		const ended = new Promise((resolve) => first.on("close", resolve));
		try {
			await expect.poll(() => existsSync(`${hold}-held`), { timeout: 30_000 }).toBe(true);
			expect(spawnSync(...command("--version", "0.2.0"), options()).status).toBe(0);
		} finally {
			put(`${hold}-go`, "");
		}
		expect(await ended).toBe(1);
		expect(stderr).toContain("ENOTEMPTY");
		expect(readdirSync(join(directory, "releases"))).toEqual(["one"]);
		expect(readdirSync(release())).toEqual(["melian-0.2.0.tgz"]);
		expect(left()).toEqual([]);
	});

	it.each([
		["a version that is not one", ["releases/one", "--version", "next"]],
		["a version npm would write another way", ["releases/one", "--version", "v0.1.0"]],
		["a second directory", ["releases/one", "releases/two"]],
		["no directory", []],
	])("refuses %s, and writes nothing", (_, given) => {
		const { status, stderr } = spawnSync(process.execPath, [join(root, "scripts/pack.mjs"), ...given], options());
		expect(left()).toEqual([]);
		expect(status).toBe(64);
		expect(stderr).toBe("Usage: npm run pack -- <directory> [--version <version>]\n");
		expect(existsSync(join(directory, "releases"))).toBe(false);
	});
});
