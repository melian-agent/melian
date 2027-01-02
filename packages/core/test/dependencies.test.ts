import {
	Dependencies,
	type DependencyPin,
	type DependencySource,
	dependencyReasons,
	maxLockfileBytes,
	npmLockfilePlaces,
	parseNpmLockfile,
	RevisionError,
	readNpmLockfile,
} from "@melian-agent/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { gitIn, removeDirectory, temporaryDirectory, writeFiles } from "./fixtures/repo.ts";

const roots: string[] = [];
afterEach(() => {
	vi.unstubAllEnvs();
	for (const root of roots.splice(0)) removeDirectory(root);
});

function commit(files: Record<string, string | Buffer>): { root: string; head: string } {
	const root = temporaryDirectory();
	roots.push(root);
	gitIn(root, "init", "--quiet");
	writeFiles(root, { "README.md": "repo\n", ...files });
	gitIn(root, "add", "--all");
	gitIn(root, "commit", "--quiet", "-m", "head");
	return { root, head: gitIn(root, "rev-parse", "HEAD") };
}

function lockfile(version: number, packages: Record<string, object | null>): string {
	return JSON.stringify({ name: "app", lockfileVersion: version, packages: { "": { name: "app" }, ...packages } });
}

const piAi = {
	version: "0.70.1",
	resolved: "https://registry.npmjs.org/@earendil-works/pi-ai/-/pi-ai-0.70.1.tgz",
	integrity: "sha512-abc",
};

describe("the npm lockfile", () => {
	it.each([2, 3])("reads the exact version and hash of each pin from lockfile version %i", (version) => {
		expect(
			parseNpmLockfile(
				lockfile(version, {
					"node_modules/@earendil-works/pi-ai": piAi,
					"node_modules/a/node_modules/semver": { version: "6.3.1", integrity: "sha512-old" },
					"node_modules/nohash": { version: "1.0.0" },
				}),
			),
		).toEqual({
			pins: [
				{
					ecosystem: "npm",
					name: "@earendil-works/pi-ai",
					version: "0.70.1",
					hash: "sha512-abc",
					resolved: piAi.resolved,
				},
				{ ecosystem: "npm", name: "semver", version: "6.3.1", hash: "sha512-old" },
				{ ecosystem: "npm", name: "nohash", version: "1.0.0" },
			],
		});
	});

	it.each([1, 4, "3"])("refuses lockfile version %j as a kind it cannot read", (version) => {
		expect(parseNpmLockfile(JSON.stringify({ lockfileVersion: version, packages: {} }))).toEqual({
			unavailable: "unsupportedLockfile",
		});
	});

	it("reads text that is not JSON, or has no packages, as unreadable", () => {
		expect(parseNpmLockfile("{")).toEqual({ unavailable: "unreadableLockfile" });
		expect(parseNpmLockfile(JSON.stringify({ lockfileVersion: 3 }))).toEqual({ unavailable: "unreadableLockfile" });
		expect(parseNpmLockfile(JSON.stringify({ lockfileVersion: 3, packages: null }))).toEqual({
			unavailable: "unreadableLockfile",
		});
	});

	it("refuses a pin from git, a folder, a file, or another package's bundle, and keeps the rest", () => {
		expect(
			parseNpmLockfile(
				lockfile(3, {
					"node_modules/from-git": { version: "1.0.0", resolved: "git+ssh://git@github.com/a/b.git#abc" },
					"node_modules/from-file": { version: "1.0.0", resolved: "file:../vendor/x.tgz" },
					"node_modules/not-text": { version: "1.0.0", resolved: 7 },
					"node_modules/local": { resolved: "packages/local", link: true },
					"node_modules/host/node_modules/inner": { version: "2.0.0", inBundle: true },
					"node_modules/plain": { version: "1.0.0", resolved: "HTTPS://registry.example/plain-1.0.0.tgz" },
				}),
			),
		).toEqual({
			pins: [
				{ ecosystem: "npm", name: "from-git", version: "1.0.0", refused: "notFromRegistry" },
				{ ecosystem: "npm", name: "from-file", version: "1.0.0", refused: "notFromRegistry" },
				{ ecosystem: "npm", name: "not-text", version: "1.0.0", refused: "notFromRegistry" },
				{ ecosystem: "npm", name: "local", version: "", refused: "inRepository" },
				{ ecosystem: "npm", name: "inner", version: "2.0.0", refused: "bundled" },
				{
					ecosystem: "npm",
					name: "plain",
					version: "1.0.0",
					resolved: "HTTPS://registry.example/plain-1.0.0.tgz",
				},
			],
		});
	});

	it("skips the root, a workspace folder, a non-object entry and a version that is not exact", () => {
		expect(
			parseNpmLockfile(
				lockfile(3, {
					"packages/local": { version: "1.0.0" },
					"node_modules/null": null,
					"node_modules/range": { version: "^1.0.0" },
					"node_modules/empty": {},
				}),
			),
		).toEqual({ pins: [] });
	});

	it("pins an alias by the package it installs, which the entry names, not the folder it is installed in", () => {
		expect(
			parseNpmLockfile(
				lockfile(3, {
					"node_modules/foo": { name: "bar", version: "1.2.3", integrity: "sha512-bar" },
					"node_modules/plain": { name: 5, version: "1.0.0" },
				}),
			),
		).toEqual({
			pins: [
				{ ecosystem: "npm", name: "bar", version: "1.2.3", hash: "sha512-bar" },
				{ ecosystem: "npm", name: "plain", version: "1.0.0" },
			],
		});
	});

	it("keeps a hash only when it is text, and marks no refusal on a pin it serves", () => {
		expect(parseNpmLockfile(lockfile(3, { "node_modules/a": { version: "1.0.0", integrity: 5 } }))).toStrictEqual({
			pins: [{ ecosystem: "npm", name: "a", version: "1.0.0" }],
		});
	});

	it("serves only a resolved URL that starts with http or https", () => {
		expect(
			parseNpmLockfile(
				lockfile(3, {
					"node_modules/listed": { version: "1.0.0", resolved: ["https://registry.example/listed-1.0.0.tgz"] },
					"node_modules/git-https": { version: "1.0.0", resolved: "git+https://github.com/a/b.git#abc" },
					"node_modules/plain-http": {
						version: "1.0.0",
						resolved: "http://registry.example/plain-http-1.0.0.tgz",
					},
				}),
			),
		).toEqual({
			pins: [
				{ ecosystem: "npm", name: "listed", version: "1.0.0", refused: "notFromRegistry" },
				{ ecosystem: "npm", name: "git-https", version: "1.0.0", refused: "notFromRegistry" },
				{
					ecosystem: "npm",
					name: "plain-http",
					version: "1.0.0",
					resolved: "http://registry.example/plain-http-1.0.0.tgz",
				},
			],
		});
	});

	it("fails on a lockfile git cannot read as a file, rather than read it as absent", async () => {
		const { root, head } = commit({ "package-lock.json/inner": "x\n" });
		await expect(readNpmLockfile(root, head)).rejects.toMatchObject({ code: "notAFile" });
	});

	it("reads the head's root lockfile from git, not the working tree", async () => {
		const { root, head } = commit({ "package-lock.json": lockfile(3, { "node_modules/a": { version: "1.0.0" } }) });
		writeFiles(root, { "package-lock.json": lockfile(3, { "node_modules/a": { version: "2.0.0" } }) });
		expect(await readNpmLockfile(root, head)).toEqual({ pins: [{ ecosystem: "npm", name: "a", version: "1.0.0" }] });
	});

	it("answers nothing for a head with no npm-family lockfile, and a nested one does not count", async () => {
		const { root, head } = commit({ "sub/package-lock.json": lockfile(3, {}) });
		expect(await readNpmLockfile(root, head)).toBeUndefined();
	});

	it("reads npm-shrinkwrap.json alone, and over package-lock.json when both are present, as npm installs from it", async () => {
		const alone = commit({ "npm-shrinkwrap.json": lockfile(3, { "node_modules/a": { version: "1.0.0" } }) });
		expect(await readNpmLockfile(alone.root, alone.head)).toEqual({
			pins: [{ ecosystem: "npm", name: "a", version: "1.0.0" }],
		});
		const both = commit({
			"npm-shrinkwrap.json": lockfile(3, { "node_modules/a": { version: "1.0.0" } }),
			"package-lock.json": lockfile(3, { "node_modules/a": { version: "2.0.0" } }),
		});
		expect(await readNpmLockfile(both.root, both.head)).toEqual({
			pins: [{ ecosystem: "npm", name: "a", version: "1.0.0" }],
		});
		const truncated = commit({
			"npm-shrinkwrap.json": " ".repeat(maxLockfileBytes + 1),
			"package-lock.json": lockfile(3, { "node_modules/a": { version: "2.0.0" } }),
		});
		expect(await readNpmLockfile(truncated.root, truncated.head)).toEqual({ unavailable: "unreadableLockfile" });
	});

	it.each(["yarn.lock", "pnpm-lock.yaml", "bun.lock", "bun.lockb"])(
		"says %s is a lockfile it cannot read",
		async (name) => {
			const { root, head } = commit({ [name]: "x\n" });
			expect(await readNpmLockfile(root, head)).toEqual({ unavailable: "unsupportedLockfile" });
		},
	);

	it("reads a lockfile at its size bound and refuses one past it", async () => {
		const body = lockfile(3, { "node_modules/a": { version: "1.0.0" } });
		const at = `${body}${" ".repeat(maxLockfileBytes - body.length)}`;
		const bounded = commit({ "package-lock.json": at });
		expect(await readNpmLockfile(bounded.root, bounded.head)).toEqual({
			pins: [{ ecosystem: "npm", name: "a", version: "1.0.0" }],
		});
		const past = commit({ "package-lock.json": `${at} ` });
		expect(await readNpmLockfile(past.root, past.head)).toEqual({ unavailable: "unreadableLockfile" });
	});
});

describe("npmLockfilePlaces", () => {
	const places = { "": {}, "node_modules/a": { version: "1.0.0" }, "node_modules/b": { link: true } };
	const listed = new Map([
		["", false],
		["node_modules/a", true],
		["node_modules/b", true],
	]);

	it("lists each place of the commit's own package-lock.json, a workspace's link included", async () => {
		const { root, head } = commit({ "package-lock.json": lockfile(3, places) });
		writeFiles(root, { "package-lock.json": lockfile(3, {}) });
		expect(await npmLockfilePlaces(root, head)).toEqual(listed);
	});

	it.each([
		["there is none", {}],
		["it is not JSON", { "package-lock.json": "{" }],
		["it is the JSON null", { "package-lock.json": "null" }],
		["its version is one Melian does not read", { "package-lock.json": lockfile(1, places) }],
		["it is a folder", { "package-lock.json/inner": "x\n" }],
	])("answers nothing where %s", async (_, files) => {
		const { root, head } = commit({ "other.txt": "x\n", ...files });
		expect(await npmLockfilePlaces(root, head)).toBeUndefined();
	});

	it("says an entry that describes no package is none", async () => {
		const entries = { a: null, b: 7, c: "1.0.0", d: {}, e: { version: "x" }, f: { version: 1 }, g: { link: "true" } };
		const { root, head } = commit({ "package-lock.json": JSON.stringify({ lockfileVersion: 3, packages: entries }) });
		expect(await npmLockfilePlaces(root, head)).toEqual(new Map(Object.keys(entries).map((name) => [name, false])));
	});

	it("reads one at its size bound and none past it", async () => {
		const body = lockfile(3, places);
		const at = `${body}${" ".repeat(maxLockfileBytes - body.length)}`;
		const bounded = commit({ "package-lock.json": at });
		expect(await npmLockfilePlaces(bounded.root, bounded.head)).toEqual(listed);
		const past = commit({ "package-lock.json": `${at} ` });
		expect(await npmLockfilePlaces(past.root, past.head)).toBeUndefined();
	});

	it("fails where git itself cannot run, rather than read no lockfile", async () => {
		const { root, head } = commit({ "package-lock.json": lockfile(3, places) });
		vi.stubEnv("PATH", "/nowhere");
		await expect(npmLockfilePlaces(root, head)).rejects.toMatchObject({ code: "gitUnavailable" });
	});
});

function source(ecosystem: string, pins: DependencyPin[] | "throws" | undefined): DependencySource {
	return {
		ecosystem,
		pins: async () => {
			if (pins === "throws") throw new Error("broken");
			return pins === undefined ? undefined : { pins };
		},
		fetch: async () => ({ unavailable: "unreachable" }),
	};
}

describe("Dependencies", () => {
	const npmYaml: DependencyPin = { ecosystem: "npm", name: "yaml", version: "2.8.1", hash: "sha512-y" };
	const pyYaml: DependencyPin = { ecosystem: "pypi", name: "yaml", version: "6.0.2" };

	it("tells apart a name two ecosystems both pin, by ecosystem", async () => {
		const dependencies = await Dependencies.read("/r", "h", [source("npm", [npmYaml]), source("pypi", [pyYaml])]);
		expect(dependencies.find({ name: "yaml" })).toEqual({
			problem: `the head's lockfiles pin "yaml" more than once, as npm "2.8.1", pypi "6.0.2"; name the ecosystem and version`,
		});
		expect(dependencies.find({ name: "yaml", ecosystem: "pypi" })).toEqual({ pin: pyYaml });
		expect(dependencies.find({ name: "yaml", ecosystem: "npm" })).toEqual({ pin: npmYaml });
	});

	it("tells apart two versions of one name by version, and counts one pin held at two places once", async () => {
		const old = { ...npmYaml, version: "1.10.2" };
		const dependencies = await Dependencies.read("/r", "h", [source("npm", [npmYaml, old, npmYaml])]);
		expect(dependencies.find({ name: "yaml" })).toEqual({
			problem: `the head's lockfiles pin "yaml" more than once, as npm "1.10.2", npm "2.8.1"; name the ecosystem and version`,
		});
		expect(dependencies.find({ name: "yaml", version: "1.10.2" })).toEqual({ pin: old });
		const once = await Dependencies.read("/r", "h", [source("npm", [npmYaml, npmYaml])]);
		expect(once.find({ name: "yaml" })).toEqual({ pin: npmYaml });
	});

	// A head's lockfile under its bound can pin one name at 100,000 versions; comparing each pair took minutes.
	it("answers a name pinned at 100,000 versions within the test's timeout", { timeout: 5_000 }, async () => {
		const pins = Array.from({ length: 100_000 }, (_, index) => ({ ...npmYaml, version: `0.0.${index}` }));
		const dependencies = await Dependencies.read("/r", "h", [source("npm", pins)]);
		const answer = dependencies.find({ name: "yaml" });
		expect("problem" in answer && answer.problem).toMatch(
			/^the head's lockfiles pin "yaml" more than once, as npm "0\.0\.0", npm "0\.0\.1", .*npm "0\.0\.99999"; name the ecosystem and version$/,
		);
		expect(dependencies.find({ name: "yaml", version: "0.0.99999" })).toEqual({ pin: pins[99_999] });
	});

	it("reads two versions of one name as ambiguous however many copies of the first the head holds", async () => {
		const copies = Array.from({ length: 99_999 }, () => npmYaml);
		const old = { ...npmYaml, version: "1.10.2" };
		const dependencies = await Dependencies.read("/r", "h", [source("npm", [...copies, old])]);
		expect(dependencies.find({ name: "yaml" })).toEqual({
			problem: `the head's lockfiles pin "yaml" more than once, as npm "1.10.2", npm "2.8.1"; name the ecosystem and version`,
		});
		const same = await Dependencies.read("/r", "h", [source("npm", [...copies, npmYaml])]);
		expect(same.find({ name: "yaml" })).toEqual({ pin: npmYaml });
	});

	it("answers the fetchable copy of a version the head also pins inside a bundle, in either order", async () => {
		const bundled: DependencyPin = { ...npmYaml, refused: "bundled" };
		for (const order of [
			[bundled, npmYaml],
			[npmYaml, bundled],
		]) {
			const dependencies = await Dependencies.read("/r", "h", [source("npm", order)]);
			expect(dependencies.find({ name: "yaml" })).toEqual({ pin: npmYaml });
		}
		const only = await Dependencies.read("/r", "h", [source("npm", [bundled, bundled])]);
		expect(only.find({ name: "yaml" })).toEqual({ pin: bundled });
	});

	it("refuses a version the head pins twice with different hashes, or with a hash and none, but not beside a bundle", async () => {
		const problem = `the head's lockfiles pin "yaml" npm "2.8.1" more than once with different hashes, so a read cannot tell which copy it means`;
		for (const other of [
			{ ...npmYaml, hash: "sha512-z" },
			{ ecosystem: "npm", name: "yaml", version: "2.8.1" },
		]) {
			for (const order of [
				[npmYaml, other],
				[other, npmYaml],
			]) {
				const dependencies = await Dependencies.read("/r", "h", [source("npm", order)]);
				expect(dependencies.find({ name: "yaml" })).toEqual({ problem });
				expect(dependencies.find({ name: "yaml", ecosystem: "npm", version: "2.8.1" })).toEqual({ problem });
			}
		}
		const bundled: DependencyPin = { ...npmYaml, hash: "sha512-z", refused: "bundled" };
		const beside = await Dependencies.read("/r", "h", [source("npm", [bundled, npmYaml])]);
		expect(beside.find({ name: "yaml" })).toEqual({ pin: npmYaml });
	});

	it("names a dependency the head does not pin", async () => {
		const dependencies = await Dependencies.read("/r", "h", [source("npm", [npmYaml])]);
		expect(dependencies.find({ name: "left-pad" })).toEqual({
			problem: `"left-pad": ${dependencyReasons.notPinned}`,
		});
		expect(dependencies.find({ name: "yaml", ecosystem: "pypi" })).toEqual({
			problem: `"yaml": ${dependencyReasons.notPinned}`,
		});
	});

	it("lists pins in order, and drops a pin a source claims for another ecosystem", async () => {
		const dependencies = await Dependencies.read("/r", "h", [
			source("pypi", [pyYaml, npmYaml]),
			source("npm", [npmYaml]),
		]);
		expect(dependencies.pins()).toEqual([npmYaml, pyYaml]);
	});

	it("orders pins by ecosystem before name", async () => {
		const zod: DependencyPin = { ecosystem: "npm", name: "zod", version: "4.0.0" };
		const attrs: DependencyPin = { ecosystem: "pypi", name: "attrs", version: "25.1.0" };
		const dependencies = await Dependencies.read("/r", "h", [source("npm", [zod]), source("pypi", [attrs])]);
		expect(dependencies.pins()).toEqual([zod, attrs]);
	});

	it("tells apart two ecosystems that pin one name at one version", async () => {
		const pinned = { ...pyYaml, version: npmYaml.version };
		const dependencies = await Dependencies.read("/r", "h", [source("npm", [npmYaml]), source("pypi", [pinned])]);
		expect(dependencies.find({ name: "yaml" })).toEqual({
			problem: `the head's lockfiles pin "yaml" more than once, as npm "2.8.1", pypi "2.8.1"; name the ecosystem and version`,
		});
	});

	it("says why nothing can be read, for no lockfile, or each source's reason", async () => {
		const none = await Dependencies.read("/r", "h", [source("npm", undefined)]);
		expect(none.unreadable()).toBe(dependencyReasons.noLockfile);
		expect(none.find({ name: "yaml" })).toEqual({
			problem: `dependencies cannot be read here: ${dependencyReasons.noLockfile}`,
		});
		const broken = await Dependencies.read("/r", "h", [
			source("npm", "throws"),
			{ ...source("pypi", undefined), pins: async () => ({ unavailable: "unsupportedLockfile" }) },
		]);
		expect(broken.unreadable()).toBe(
			`npm: ${dependencyReasons.unreadableLockfile}; pypi: ${dependencyReasons.unsupportedLockfile}`,
		);
	});

	it("answers a reason a later review may not meet when git could not read a lockfile, and none for a lockfile at fault", async () => {
		const failing = (error: Error) => [{ ...source("npm", undefined), pins: async () => Promise.reject(error) }];
		const git = await Dependencies.read("/r", "h", failing(new RevisionError("gitFailed", "git cat-file failed")));
		expect(git.find({ name: "yaml" })).toEqual({
			problem: `dependencies cannot be read here: npm: ${dependencyReasons.lockfileUnreadByGit}`,
			reason: "lockfileUnreadByGit",
		});
		for (const error of [new RevisionError("binary", "a binary file"), new Error("broken")])
			expect((await Dependencies.read("/r", "h", failing(error))).find({ name: "yaml" })).toStrictEqual({
				problem: `dependencies cannot be read here: npm: ${dependencyReasons.unreadableLockfile}`,
			});
	});

	it("answers the host's reason when git could not read one lockfile, even beside another that gives pins", async () => {
		const gitFailed = async () => Promise.reject(new RevisionError("gitFailed", "git cat-file failed"));
		const alone = await Dependencies.read("/r", "h", [{ ...source("npm", undefined), pins: gitFailed }]);
		expect(alone.transient()).toBe("lockfileUnreadByGit");
		const beside = await Dependencies.read("/r", "h", [
			{ ...source("npm", undefined), pins: gitFailed },
			source("pypi", [pyYaml]),
		]);
		expect(beside.transient()).toBe("lockfileUnreadByGit");
		const faulty = await Dependencies.read("/r", "h", [source("npm", "throws"), source("pypi", [pyYaml])]);
		expect(faulty.transient()).toBeUndefined();
	});

	it("says a name may be pinned in an ecosystem whose lockfile it could not read, with the host's reason", async () => {
		const gitFailed = async () => Promise.reject(new RevisionError("gitFailed", "git cat-file failed"));
		const beside = await Dependencies.read("/r", "h", [
			{ ...source("npm", undefined), pins: gitFailed },
			source("pypi", [pyYaml]),
		]);
		const problem = `"left-pad": the head's npm lockfile could not be read: ${dependencyReasons.lockfileUnreadByGit}`;
		expect(beside.find({ name: "left-pad", ecosystem: "npm" })).toEqual({ problem, reason: "lockfileUnreadByGit" });
		expect(beside.find({ name: "left-pad" })).toEqual({ problem, reason: "lockfileUnreadByGit" });
		expect(beside.find({ name: "left-pad", ecosystem: "pypi" })).toEqual({
			problem: `"left-pad": ${dependencyReasons.notPinned}`,
		});
		expect(beside.find({ name: "yaml", ecosystem: "pypi" })).toEqual({ pin: pyYaml });
		const faulty = await Dependencies.read("/r", "h", [source("npm", "throws"), source("pypi", [pyYaml])]);
		expect(faulty.find({ name: "left-pad" })).toStrictEqual({
			problem: `"left-pad": the head's npm lockfile could not be read: ${dependencyReasons.unreadableLockfile}`,
		});
	});

	it("reads pins when one ecosystem's lockfile is unreadable and another's gives some", async () => {
		const dependencies = await Dependencies.read("/r", "h", [source("npm", "throws"), source("pypi", [pyYaml])]);
		expect(dependencies.unreadable()).toBeUndefined();
		expect(dependencies.find({ name: "yaml" })).toEqual({ pin: pyYaml });
	});

	it("passes the repository and head to each source", async () => {
		const asked: string[] = [];
		await Dependencies.read("/repo", "abc", [
			{
				...source("npm", []),
				pins: async (root, head) => {
					asked.push(`${root} ${head}`);
					return { pins: [] };
				},
			},
		]);
		expect(asked).toEqual(["/repo abc"]);
	});
});
