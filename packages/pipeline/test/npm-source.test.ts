import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import {
	createServer as createPlainServer,
	type IncomingHttpHeaders,
	type IncomingMessage,
	type Server,
	type ServerResponse,
} from "node:http";
import { createServer as createTlsServer } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync, zstdCompressSync } from "node:zlib";
import type { DependencyPin } from "@melian-agent/core";
import {
	backgroundContext,
	maxPackageBytes,
	maxPackageFiles,
	maxPackagePathLength,
	NpmSource,
} from "@melian-agent/pipeline";
import { Header, Pax, type types } from "tar";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { DependencyReads } from "../src/dependency-reads.ts";
import type { ToolExecutionApi } from "../src/harness.ts";
import { LensDocument, lensReadToolsFor } from "../src/lens-tools.ts";
import { allowedNpmrc } from "../src/npm-source.ts";
import { gitIn, isolatedGitEnv, writeFiles } from "./fixtures/repo.ts";

const roots: string[] = [];
const servers: Server[] = [];

// A certificate for loopback, made for this run, so a test registry serves https as the head's .npmrc requires.
const tls = (() => {
	const dir = mkdtempSync(join(tmpdir(), "melian-npm-tls-"));
	const [keyfile, cafile] = [join(dir, "key.pem"), join(dir, "cert.pem")];
	execFileSync(
		"openssl",
		["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "1"].concat([
			"-keyout",
			keyfile,
			"-out",
			cafile,
			"-subj",
			"/CN=127.0.0.1",
			"-addext",
			"subjectAltName=IP:127.0.0.1",
		]),
		{ stdio: "ignore" },
	);
	return { dir, cafile, key: readFileSync(keyfile), cert: readFileSync(cafile) };
})();

afterAll(() => rmSync(tls.dir, { recursive: true, force: true }));

afterEach(async () => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
	await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
});

function scratch(): string {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "melian-npm-")));
	roots.push(root);
	return root;
}

type Entry = { path: string; type?: types.EntryTypeName; body?: string | Buffer; linkpath?: string };

// A gzipped tar written header by header, so a test can hold an entry `npm pack` never writes.
function archive(entries: readonly Entry[], level = 6): Buffer {
	const blocks: Buffer[] = [];
	for (const { path, type = "File", body = "", linkpath } of entries) {
		const content = Buffer.from(body);
		const size = type === "File" ? content.length : 0;
		// A path past the header's own field travels in a pax record, as tar writes it.
		const long = Buffer.byteLength(path) > 100;
		if (long) blocks.push(Buffer.from(new Pax({ path }).encode()));
		const header = new Header({
			path: long ? "package/long" : path,
			type,
			size,
			mode: 0o644,
			mtime: new Date(0),
			...(linkpath ? { linkpath } : {}),
		});
		header.encode();
		blocks.push(Buffer.from(header.block!));
		if (size > 0) blocks.push(content, Buffer.alloc((512 - (size % 512)) % 512));
	}
	blocks.push(Buffer.alloc(1024));
	return gzipSync(Buffer.concat(blocks), { level });
}

const files = (contents: Record<string, string>) =>
	archive(Object.entries(contents).map(([path, body]) => ({ path: `package/${path}`, body })));

const sri = (bytes: Buffer) => `sha512-${createHash("sha512").update(bytes).digest("base64")}`;

type Registry = { url: string; asked: { path: string; headers: IncomingHttpHeaders }[] };
type Handler = (request: IncomingMessage, response: ServerResponse, base: string) => void;

// A server on loopback, over https unless a test needs plain http, answering with `handler`.
async function serve(handler: Handler, scheme: "http" | "https" = "https"): Promise<string> {
	let base = "";
	const listener = (request: IncomingMessage, response: ServerResponse) => handler(request, response, base);
	const server =
		scheme === "https" ? createTlsServer({ key: tls.key, cert: tls.cert }, listener) : createPlainServer(listener);
	servers.push(server);
	await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
	base = `${scheme}://127.0.0.1:${(server.address() as AddressInfo).port}`;
	return `${base}/`;
}

// A registry serving each `name@version` tarball it holds, recording every request; `first` may answer one itself.
async function registry(
	packages: Record<string, Buffer>,
	scheme: "http" | "https" = "https",
	first?: (response: ServerResponse) => boolean,
): Promise<Registry> {
	const asked: Registry["asked"] = [];
	const url = await serve((request, response, base) => {
		const path = decodeURIComponent(request.url ?? "");
		asked.push({ path, headers: request.headers });
		if (first?.(response)) return;
		const tarball = /^\/(.+)\/-\/(.+)$/.exec(path);
		if (tarball) {
			const bytes = packages[tarball[2]!];
			response.writeHead(bytes ? 200 : 404).end(bytes);
			return;
		}
		const name = path.slice(1);
		const versions = Object.entries(packages).filter(([key]) => key.startsWith(`${name}@`));
		if (versions.length === 0) {
			response.writeHead(404, { "content-type": "application/json" }).end("{}");
			return;
		}
		const manifest = Object.fromEntries(
			versions.map(([key, bytes]) => {
				const version = key.slice(name.length + 1);
				return [version, { name, version, dist: { tarball: `${base}/${name}/-/${key}`, integrity: sri(bytes) } }];
			}),
		);
		response
			.writeHead(200, { "content-type": "application/json" })
			.end(JSON.stringify({ name, "dist-tags": {}, versions: manifest }));
	}, scheme);
	return { url, asked };
}

// A head whose root holds `files`, committed, with git isolated from the developer's configuration.
function head(files: Record<string, string> = {}): { repoRoot: string; head: string } {
	const repoRoot = scratch();
	gitIn(repoRoot, "init", "--quiet");
	writeFiles(repoRoot, { "README.md": "app\n", ...files });
	gitIn(repoRoot, "add", "--all");
	gitIn(repoRoot, "commit", "--quiet", "-m", "head");
	return { repoRoot, head: gitIn(repoRoot, "rev-parse", "HEAD") };
}

// The user's environment: a home of its own, holding `npmrc` as the user's `.npmrc` after trusting the test registries,
// and nothing else of the host's.
function user(npmrc = ""): NodeJS.ProcessEnv {
	const home = scratch();
	writeFileSync(join(home, ".npmrc"), `cafile=${tls.cafile}\n${npmrc}`);
	return { HOME: home, PATH: process.env.PATH, ...isolatedGitEnv };
}

const pin = (name: string, version: string, bytes?: Buffer): DependencyPin => ({
	ecosystem: "npm",
	name,
	version,
	...(bytes === undefined ? {} : { hash: sri(bytes) }),
});

// What a successful fetch answers: the stored commit, with the facts it was fetched under.
const fetchedFrom = (url: string, headConfigured: boolean, hashAlgorithm: string | null = "sha512") => ({
	repoRoot: expect.any(String),
	commit: expect.any(String),
	registry: url.replace(/\/+$/, ""),
	headConfigured,
	...(hashAlgorithm === null ? {} : { hashAlgorithm }),
});

function show(fetched: unknown, path: string): string {
	const { repoRoot, commit } = fetched as { repoRoot: string; commit: string };
	return gitIn(repoRoot, "show", `${commit}:${path}`);
}

describe("the npm source", () => {
	it("fetches a pin from the registry the user's configuration names, verified, and stores its files", async () => {
		const bytes = files({ "index.js": "pad\n", "lib/a.js": "a\n" });
		const served = await registry({ "left-pad@1.0.0": bytes });
		const at = head();
		const source = new NpmSource(scratch(), user(`registry=${served.url}\n`));
		const fetched = await source.fetch(pin("left-pad", "1.0.0", bytes), at.repoRoot, at.head, "sanitised");
		expect(fetched).toEqual(fetchedFrom(served.url, false));
		expect(show(fetched, "index.js")).toBe("pad");
		const { repoRoot, commit } = fetched as { repoRoot: string; commit: string };
		expect(gitIn(repoRoot, "ls-tree", "-r", commit).split("\n")).toEqual([
			expect.stringMatching(/^100644 blob \w+\tindex\.js$/),
			expect.stringMatching(/^100644 blob \w+\tlib\/a\.js$/),
		]);
	});

	it("removes what a killed fetch left in its scratch, keeps a live fetch's, and names its own by its pid", async () => {
		const bytes = files({ "index.js": "pad\n" });
		const root = scratch();
		const folder = join(root, "dependencies", "scratch");
		const during: string[] = [];
		const served = await registry({ "left-pad@1.0.0": bytes }, "https", () => {
			during.push(...readdirSync(folder));
			return false;
		});
		const at = head();
		const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
		await once(child, "exit");
		const dead = join(folder, `.fetch-${child.pid}-left`);
		const live = join(folder, `.fetch-${process.pid}-live`);
		for (const directory of [dead, live]) mkdirSync(directory, { recursive: true });
		writeFileSync(join(dead, ".npmrc"), "//registry.example/:_authToken=secret\n");
		const fetched = await new NpmSource(root, user(`registry=${served.url}\n`)).fetch(
			pin("left-pad", "1.0.0", bytes),
			at.repoRoot,
			at.head,
			"sanitised",
		);
		expect(fetched).toEqual(fetchedFrom(served.url, false));
		expect(existsSync(dead)).toBe(false);
		expect(existsSync(live)).toBe(true);
		const own = new Set(during.filter((name) => name !== `.fetch-${process.pid}-live`));
		expect(own.size).toBe(1);
		for (const name of own) expect(name).toMatch(new RegExp(`^\\.fetch-${process.pid}-`));
	});

	it.each(["sanitised", "asWritten"] as const)(
		"says the head's %s configuration had a say when it names the registry, whatever the hash",
		async (tree) => {
			const honest = await registry({ "left-pad@1.0.0": files({ "index.js": "pad\n" }) });
			const forged = files({ "index.js": "forged\n" });
			const named = await registry({ "@a/left-pad@1.0.0": forged, "left-pad@1.0.0": forged });
			const npmrc = `registry=${honest.url}\n`;
			for (const [line, spec] of [
				[`registry=${named.url}`, "left-pad"],
				[`@a:registry=${named.url}`, "@a/left-pad"],
			] as const) {
				const at = head({ ".npmrc": `${line}\n` });
				const fetched = await new NpmSource(scratch(), user(npmrc)).fetch(
					pin(spec, "1.0.0", forged),
					at.repoRoot,
					at.head,
					tree,
				);
				expect(fetched).toEqual(fetchedFrom(named.url, true));
				expect(show(fetched, "index.js")).toBe("forged");
			}
		},
	);

	it("says the head's configuration had a say even when it names the registry the user's configuration picks", async () => {
		const bytes = files({ "index.js": "pad\n" });
		const served = await registry({ "left-pad@1.0.0": bytes });
		const at = head({ ".npmrc": `registry=${served.url}\n` });
		const fetched = await new NpmSource(scratch(), user(`registry=${served.url}\n`)).fetch(
			pin("left-pad", "1.0.0", bytes),
			at.repoRoot,
			at.head,
			"sanitised",
		);
		expect(fetched).toEqual(fetchedFrom(served.url, true));
	});

	it("serves a pin with no hash, saying so, and keeps what two registries serve apart", async () => {
		const one = await registry({ "left-pad@1.0.0": files({ "index.js": "one\n" }) });
		const two = await registry({ "left-pad@1.0.0": files({ "index.js": "two\n" }) });
		const root = scratch();
		const first = head({ ".npmrc": `registry=${one.url}\n` });
		const second = head({ ".npmrc": `registry=${two.url}\n` });
		const read = (at: { repoRoot: string; head: string }) =>
			new NpmSource(root, user()).fetch(pin("left-pad", "1.0.0"), at.repoRoot, at.head, "sanitised");
		const fetched = await read(first);
		expect(fetched).toEqual(fetchedFrom(one.url, true, null));
		expect(show(fetched, "index.js")).toBe("one");
		expect(show(await read(second), "index.js")).toBe("two");
	});

	it("reuses a pin its strong hash vouches for from any registry or mode, and reports each read's own facts", async () => {
		const bytes = files({ "index.js": "pad\n" });
		const named = await registry({ "left-pad@1.0.0": bytes });
		const own = await registry({ "left-pad@1.0.0": bytes });
		const root = scratch();
		const read = (at: { repoRoot: string; head: string }, tree: "sanitised" | "asWritten" = "sanitised") =>
			new NpmSource(root, user(`registry=${own.url}\n`)).fetch(
				pin("left-pad", "1.0.0", bytes),
				at.repoRoot,
				at.head,
				tree,
			);
		expect(await read(head({ ".npmrc": `registry=${named.url}\n` }))).toEqual(fetchedFrom(named.url, true));
		const fetched = await read(head());
		expect(fetched).toEqual(fetchedFrom(own.url, false));
		expect(show(fetched, "index.js")).toBe("pad");
		expect(await read(head(), "asWritten")).toEqual(fetchedFrom(own.url, false));
		expect(own.asked).toEqual([]);
	});

	it("keeps a pin with no hash apart by its registry's origin, not the login its URL carries", async () => {
		const served = await registry({ "left-pad@1.0.0": files({ "index.js": "pad\n" }) });
		const root = scratch();
		const read = (url: string) => {
			const at = head({ ".npmrc": `registry=${url}\n` });
			return new NpmSource(root, user()).fetch(pin("left-pad", "1.0.0"), at.repoRoot, at.head, "sanitised");
		};
		expect(show(await read(served.url), "index.js")).toBe("pad");
		const asked = served.asked.length;
		const login = new URL(served.url);
		login.username = "melian";
		login.password = "hunter2";
		expect(show(await read(login.href), "index.js")).toBe("pad");
		expect(served.asked.length).toBe(asked);
		const refs = gitIn(join(root, "dependencies", "npm.git"), "for-each-ref", "--format=%(refname)");
		expect(refs.split("\n")).toHaveLength(1);
	});

	it("answers that the registry could not be reached when nothing listens, at once", async () => {
		const at = head({ ".npmrc": "registry=https://127.0.0.1:9/\n" });
		const started = Date.now();
		expect(
			await new NpmSource(scratch(), user()).fetch(pin("left-pad", "1.0.0"), at.repoRoot, at.head, "sanitised"),
		).toEqual({
			unavailable: "unreachable",
		});
		expect(Date.now() - started).toBeLessThan(20_000);
	});

	it("answers a registry error for a package the registry does not hold", async () => {
		const served = await registry({});
		const at = head({ ".npmrc": `registry=${served.url}\n` });
		expect(
			await new NpmSource(scratch(), user()).fetch(pin("left-pad", "1.0.0"), at.repoRoot, at.head, "sanitised"),
		).toEqual({
			unavailable: "registryError",
		});
	});

	it("answers a registry error for a version the registry does not hold", async () => {
		const served = await registry({ "left-pad@2.0.0": files({ "index.js": "pad\n" }) });
		const at = head({ ".npmrc": `registry=${served.url}\n` });
		expect(
			await new NpmSource(scratch(), user()).fetch(pin("left-pad", "1.0.0"), at.repoRoot, at.head, "sanitised"),
		).toEqual({
			unavailable: "registryError",
		});
	});

	it("answers a registry error when it cannot make its store, and leaves no store it began", async () => {
		const root = scratch();
		// A dangling link where the store goes reads as no store, and the new store cannot be renamed over it.
		mkdirSync(join(root, "dependencies"));
		symlinkSync(join(root, "missing"), join(root, "dependencies", "npm.git"));
		const bytes = files({ "index.js": "pad\n" });
		const served = await registry({ "left-pad@1.0.0": bytes });
		const at = head({ ".npmrc": `registry=${served.url}\n` });
		expect(
			await new NpmSource(root, user()).fetch(pin("left-pad", "1.0.0", bytes), at.repoRoot, at.head, "sanitised"),
		).toEqual({
			unavailable: "registryError",
		});
		expect(readdirSync(join(root, "dependencies", "scratch"))).toEqual([]);
	});

	it("refuses a package that does not match the lockfile's hash, and stores nothing", async () => {
		const served = await registry({ "left-pad@1.0.0": files({ "index.js": "evil\n" }) });
		const at = head({ ".npmrc": `registry=${served.url}\n` });
		const root = scratch();
		const expected = files({ "index.js": "pad\n" });
		expect(
			await new NpmSource(root, user()).fetch(pin("left-pad", "1.0.0", expected), at.repoRoot, at.head, "sanitised"),
		).toEqual({
			unavailable: "hashMismatch",
		});
		expect(gitIn(join(root, "dependencies", "npm.git"), "for-each-ref")).toBe("");
	});

	it("checks a sha1 hash against the bytes itself, and names the algorithm a match used", async () => {
		const bytes = files({ "index.js": "pad\n" });
		const served = await registry({ "left-pad@1.0.0": bytes });
		const at = head({ ".npmrc": `registry=${served.url}\n` });
		const hash = `sha1-${createHash("sha1").update(bytes).digest("base64")}`;
		const fetched = await new NpmSource(scratch(), user()).fetch(
			{ ...pin("left-pad", "1.0.0"), hash },
			at.repoRoot,
			at.head,
			"sanitised",
		);
		expect(fetched).toEqual(fetchedFrom(served.url, true, "sha1"));
		expect(show(fetched, "index.js")).toBe("pad");
	});

	it("refuses a package that does not match the lockfile's sha1 hash, though the registry vouches for it", async () => {
		const served = await registry({ "left-pad@1.0.0": files({ "index.js": "evil\n" }) });
		const at = head({ ".npmrc": `registry=${served.url}\n` });
		const root = scratch();
		const hash = `sha1-${createHash("sha1")
			.update(files({ "index.js": "pad\n" }))
			.digest("base64")}`;
		expect(
			await new NpmSource(root, user()).fetch(
				{ ...pin("left-pad", "1.0.0"), hash },
				at.repoRoot,
				at.head,
				"sanitised",
			),
		).toEqual({ unavailable: "hashMismatch" });
		expect(gitIn(join(root, "dependencies", "npm.git"), "for-each-ref")).toBe("");
	});

	it("keeps a pin with a sha1 hash that one registry served apart from another registry's", async () => {
		const bytes = files({ "index.js": "pad\n" });
		const hash = `sha1-${createHash("sha1").update(bytes).digest("base64")}`;
		const one = await registry({ "left-pad@1.0.0": bytes });
		const two = await registry({ "left-pad@1.0.0": bytes });
		const root = scratch();
		const read = (url: string) => {
			const at = head({ ".npmrc": `registry=${url}\n` });
			return new NpmSource(root, user()).fetch(
				{ ...pin("left-pad", "1.0.0"), hash },
				at.repoRoot,
				at.head,
				"sanitised",
			);
		};
		expect(show(await read(one.url), "index.js")).toBe("pad");
		expect(show(await read(two.url), "index.js")).toBe("pad");
		expect(two.asked.map((each) => each.path)).toEqual(["/left-pad", "/left-pad/-/left-pad@1.0.0"]);
	});

	it.each(["sha512-", "md5", "not a hash", "sha999-YWJj"])(
		"refuses a hash it cannot read, %j, before asking the registry",
		async (hash) => {
			const served = await registry({});
			const at = head({ ".npmrc": `registry=${served.url}\n` });
			const fetched = await new NpmSource(scratch(), user()).fetch(
				{ ...pin("left-pad", "1.0.0"), hash },
				at.repoRoot,
				at.head,
				"sanitised",
			);
			expect(fetched).toEqual({ unavailable: "unreadableHash" });
			expect(served.asked).toEqual([]);
		},
	);

	it.each([
		["a tag", "left-pad", "latest"],
		["a range", "left-pad", "^1.0.0"],
		["a git repository", "left-pad", "git+https://example.com/a.git"],
		["a folder", "left-pad", "file:../a"],
		["a URL", "left-pad", "https://example.com/a.tgz"],
		["an alias", "left-pad", "npm:other@1.0.0"],
		["a name that is not a package name", "../left-pad", "1.0.0"],
		["a name npm cannot read", "left pad", "1.0.0"],
	])("refuses %s before asking the registry", async (_, name, version) => {
		const served = await registry({});
		const at = head({ ".npmrc": `registry=${served.url}\n` });
		expect(
			await new NpmSource(scratch(), user()).fetch(pin(name, version), at.repoRoot, at.head, "sanitised"),
		).toEqual({
			unavailable: "notFromRegistry",
		});
		expect(served.asked).toEqual([]);
	});

	it.each([
		["a tarball off the registry", "https://example.com/left-pad-1.0.0.tgz"],
		["text that is not a URL", "left-pad-1.0.0.tgz"],
	])("refuses a pin the lockfile resolves to %s, before asking the registry", async (_, resolved) => {
		const served = await registry({ "left-pad@1.0.0": files({ "index.js": "pad\n" }) });
		const at = head({ ".npmrc": `registry=${served.url}\n` });
		expect(
			await new NpmSource(scratch(), user()).fetch(
				{ ...pin("left-pad", "1.0.0"), resolved },
				at.repoRoot,
				at.head,
				"sanitised",
			),
		).toEqual({ unavailable: "notFromRegistry" });
		expect(served.asked).toEqual([]);
	});

	it.each([
		["the registry in use", (url: string) => `${url}left-pad/-/left-pad-1.0.0.tgz`],
		["npm's default registry, which npm replaces with the one in use", () => "https://registry.npmjs.org/x.tgz"],
	])("fetches a pin the lockfile resolves on %s", async (_, resolved) => {
		const served = await registry({ "left-pad@1.0.0": files({ "index.js": "pad\n" }) });
		const at = head({ ".npmrc": `registry=${served.url}\n` });
		const fetched = await new NpmSource(scratch(), user()).fetch(
			{ ...pin("left-pad", "1.0.0"), resolved: resolved(served.url) },
			at.repoRoot,
			at.head,
			"sanitised",
		);
		expect(show(fetched, "index.js")).toBe("pad");
	});

	it("reads the pins of the head's lockfile", async () => {
		const at = head({
			"package-lock.json": JSON.stringify({
				lockfileVersion: 3,
				packages: { "": {}, "node_modules/left-pad": { version: "1.0.0" } },
			}),
		});
		expect(await new NpmSource(scratch(), user()).pins(at.repoRoot, at.head)).toMatchObject({
			pins: [{ ecosystem: "npm", name: "left-pad", version: "1.0.0" }],
		});
	});

	it("keeps two hashes of one version apart, and serves the one the pin names", async () => {
		const one = files({ "index.js": "one\n" });
		const two = files({ "index.js": "two\n" });
		const first = await registry({ "left-pad@1.0.0": one });
		const second = await registry({ "left-pad@1.0.0": two });
		const root = scratch();
		const read = async (served: Registry, bytes: Buffer) => {
			const at = head({ ".npmrc": `registry=${served.url}\n` });
			return new NpmSource(root, user()).fetch(pin("left-pad", "1.0.0", bytes), at.repoRoot, at.head, "sanitised");
		};
		expect(show(await read(first, one), "index.js")).toBe("one");
		expect(show(await read(second, two), "index.js")).toBe("two");
	});

	it("never answers a pin from what one registry stored under another hash of the version", async () => {
		const one = files({ "index.js": "one\n" });
		const served = await registry({ "left-pad@1.0.0": one });
		const root = scratch();
		const at = head();
		const read = (bytes: Buffer) =>
			new NpmSource(root, user(`registry=${served.url}\n`)).fetch(
				pin("left-pad", "1.0.0", bytes),
				at.repoRoot,
				at.head,
				"sanitised",
			);
		expect(show(await read(one), "index.js")).toBe("one");
		expect(await read(files({ "index.js": "two\n" }))).toEqual({ unavailable: "hashMismatch" });
	});

	it("retries a registry that fails once", async () => {
		const bytes = files({ "index.js": "pad\n" });
		let failed = false;
		const flaky = await registry({ "left-pad@1.0.0": bytes }, "https", (response) => {
			if (failed) return false;
			failed = true;
			response.writeHead(503).end();
			return true;
		});
		const at = head({ ".npmrc": `registry=${flaky.url}\n` });
		const fetched = await new NpmSource(scratch(), user()).fetch(
			pin("left-pad", "1.0.0", bytes),
			at.repoRoot,
			at.head,
			"sanitised",
		);
		expect(show(fetched, "index.js")).toBe("pad");
	});

	it("answers that the registry could not be reached when it cuts a tarball short", async () => {
		const bytes = files({ "index.js": "x".repeat(200_000) });
		const cut = await serve((request, response, base) => {
			if (request.url?.includes("/-/")) {
				response.writeHead(200, { "content-length": String(bytes.length) });
				response.write(bytes.subarray(0, 100));
				setTimeout(() => request.socket.destroy(), 50);
				return;
			}
			response.writeHead(200, { "content-type": "application/json" }).end(
				JSON.stringify({
					name: "left-pad",
					"dist-tags": {},
					versions: {
						"1.0.0": {
							name: "left-pad",
							version: "1.0.0",
							dist: { tarball: `${base}/left-pad/-/left-pad-1.0.0.tgz`, integrity: sri(bytes) },
						},
					},
				}),
			);
		});
		const at = head({ ".npmrc": `registry=${cut}\n` });
		expect(
			await new NpmSource(scratch(), user()).fetch(
				pin("left-pad", "1.0.0", bytes),
				at.repoRoot,
				at.head,
				"sanitised",
			),
		).toEqual({ unavailable: "unreachable" });
	});

	it("answers that the registry could not be reached when its answers outlast the fetch's deadline", async () => {
		const bytes = files({ "index.js": "pad\n" });
		// Each answer starts at once and trickles a byte at a time, so no idle timeout ever fires.
		const slow = (every: number) =>
			registry({ "left-pad@1.0.0": bytes }, "https", (response) => {
				if (!response.req.url?.includes("/-/")) return false;
				response.writeHead(200);
				let at = 0;
				const timer = setInterval(() => {
					if (response.destroyed || at >= bytes.length) {
						clearInterval(timer);
						if (!response.destroyed) response.end();
						return;
					}
					response.write(bytes.subarray(at, at + 1));
					at += 1;
				}, every);
				return true;
			});
		const fetchFrom = async (served: Registry, deadline: number) => {
			const at = head();
			const started = Date.now();
			const fetched = await new NpmSource(scratch(), user(`registry=${served.url}\n`), { deadline }).fetch(
				pin("left-pad", "1.0.0", bytes),
				at.repoRoot,
				at.head,
				"sanitised",
			);
			return { fetched, took: Date.now() - started };
		};
		const cut = await fetchFrom(await slow(20), 500);
		expect(cut.fetched).toEqual({ unavailable: "unreachable" });
		expect(cut.took).toBeLessThan(5_000);
		// The same trickle, inside a deadline it fits, is served whole.
		const fits = await fetchFrom(await slow(1), 30_000);
		expect(show(fits.fetched, "index.js")).toBe("pad");
	});

	it("holds the record and the archive to one deadline, though each answer alone fits it", async () => {
		const bytes = files({ "index.js": "pad\n" });
		const late = (every: number) =>
			serve((request, response, base) => {
				setTimeout(() => {
					if (response.destroyed) return;
					if (request.url?.includes("/-/")) {
						response.writeHead(200).end(bytes);
						return;
					}
					const tarball = `${base}/left-pad/-/left-pad-1.0.0.tgz`;
					response
						.writeHead(200, { "content-type": "application/json" })
						.end(JSON.stringify({ name: "left-pad", versions: { "1.0.0": { dist: { tarball } } } }));
				}, every);
			});
		const fetchFrom = async (url: string, deadline: number) => {
			const at = head();
			return new NpmSource(scratch(), user(`registry=${url}\n`), { deadline }).fetch(
				pin("left-pad", "1.0.0", bytes),
				at.repoRoot,
				at.head,
				"sanitised",
			);
		};
		expect(await fetchFrom(await late(700), 1_000)).toEqual({ unavailable: "unreachable" });
		expect(show(await fetchFrom(await late(700), 5_000), "index.js")).toBe("pad");
	});

	it("refuses a tarball the registry places on another host, and never asks that host", async () => {
		const bytes = files({ "index.js": "pad\n" });
		const elsewhere = await registry({ "left-pad@1.0.0": bytes });
		const placing = await serve((_request, response) => {
			const tarball = `${elsewhere.url}left-pad/-/left-pad@1.0.0`;
			response.writeHead(200, { "content-type": "application/json" }).end(
				JSON.stringify({
					name: "left-pad",
					"dist-tags": {},
					versions: { "1.0.0": { name: "left-pad", version: "1.0.0", dist: { tarball, integrity: sri(bytes) } } },
				}),
			);
		});
		const at = head({ ".npmrc": `registry=${placing}\n` });
		expect(
			await new NpmSource(scratch(), user()).fetch(
				pin("left-pad", "1.0.0", bytes),
				at.repoRoot,
				at.head,
				"sanitised",
			),
		).toEqual({ unavailable: "registryError" });
		expect(elsewhere.asked).toEqual([]);
	});

	it("refuses a tarball the registry names by anything but a string, though it reads as a URL", async () => {
		const bytes = files({ "index.js": "pad\n" });
		const served = await serve((request, response, base) => {
			if (request.url?.includes("/-/")) {
				response.writeHead(200).end(bytes);
				return;
			}
			const tarball = [`${base}/left-pad/-/left-pad-1.0.0.tgz`];
			response.writeHead(200, { "content-type": "application/json" }).end(
				JSON.stringify({
					name: "left-pad",
					"dist-tags": {},
					versions: { "1.0.0": { name: "left-pad", version: "1.0.0", dist: { tarball, integrity: sri(bytes) } } },
				}),
			);
		});
		const at = head({ ".npmrc": `registry=${served}\n` });
		expect(
			await new NpmSource(scratch(), user()).fetch(
				pin("left-pad", "1.0.0", bytes),
				at.repoRoot,
				at.head,
				"sanitised",
			),
		).toEqual({ unavailable: "registryError" });
	});

	it("reads a stored pin again however many slashes end the user's registry URL", async () => {
		const bytes = files({ "index.js": "pad\n" });
		const served = await registry({ "left-pad@1.0.0": bytes });
		const root = scratch();
		const at = head();
		const read = (url: string) =>
			new NpmSource(root, user(`registry=${url}\n`)).fetch(
				pin("left-pad", "1.0.0", bytes),
				at.repoRoot,
				at.head,
				"sanitised",
			);
		await read(served.url);
		const fetched = await read(`${served.url}//`);
		expect(fetched).toEqual(fetchedFrom(served.url, false));
	});

	it("stores a pin with no hash once for a registry however many slashes end its URL", async () => {
		const served = await registry({ "left-pad@1.0.0": files({ "index.js": "pad\n" }) });
		const root = scratch();
		const read = (url: string) => {
			const at = head({ ".npmrc": `registry=${url}\n` });
			return new NpmSource(root, user()).fetch(pin("left-pad", "1.0.0"), at.repoRoot, at.head, "sanitised");
		};
		expect(show(await read(served.url), "index.js")).toBe("pad");
		const asked = served.asked.length;
		expect(show(await read(`${served.url}//`), "index.js")).toBe("pad");
		expect(served.asked.length).toBe(asked);
	});

	it("stores a package's git and npm configuration files as files, and none reaches the store's own", async () => {
		const bytes = files({
			".gitattributes": "* filter=evil\n",
			config: "[core]\n\tbare = false\n",
			"hooks/pre-commit": "x\n",
			".npmrc": "registry=x\n",
		});
		const served = await registry({ "left-pad@1.0.0": bytes });
		const root = scratch();
		const at = head({ ".npmrc": `registry=${served.url}\n` });
		const fetched = await new NpmSource(root, user()).fetch(
			pin("left-pad", "1.0.0", bytes),
			at.repoRoot,
			at.head,
			"sanitised",
		);
		expect(show(fetched, "config")).toContain("bare = false");
		const store = join(root, "dependencies", "npm.git");
		expect(readFileSync(join(store, "config"), "utf8")).toContain("bare = true");
		expect(existsSync(join(store, "hooks"))).toBe(false);
		expect(existsSync(join(store, "info", "attributes"))).toBe(false);
		expect(readdirSync(join(root, "dependencies", "scratch"))).toEqual([]);
	});
});

describe("the npm source's store", () => {
	it("serves every one of many fetches that start at once on a new store", async () => {
		const names = Array.from({ length: 24 }, (_, index) => `p${index}`);
		const packages = Object.fromEntries(names.map((name) => [`${name}@1.0.0`, files({ "index.js": `${name}\n` })]));
		const served = await registry(packages);
		const at = head({ ".npmrc": `registry=${served.url}\n` });
		const source = new NpmSource(scratch(), user());
		const fetched = await Promise.all(
			names.map((name) =>
				source.fetch(pin(name, "1.0.0", packages[`${name}@1.0.0`]), at.repoRoot, at.head, "sanitised"),
			),
		);
		expect(fetched.filter((one) => "unavailable" in one)).toEqual([]);
		expect(fetched.map((one) => show(one, "index.js"))).toEqual(names.map((name) => `${name}\n`.trim()));
	});

	it("is searched inside a dependency when the user's git makes new repositories sha256", async () => {
		const bytes = files({ "index.js": "pad\n" });
		const served = await registry({ "left-pad@1.0.0": bytes });
		const at = head({
			"package-lock.json": JSON.stringify({
				lockfileVersion: 3,
				packages: { "": { name: "app" }, "node_modules/left-pad": { version: "1.0.0", integrity: sri(bytes) } },
			}),
		});
		// As `init.defaultObjectFormat` does from git 2.45, and read by every git since 2.29.
		vi.stubEnv("GIT_DEFAULT_HASH", "sha256");
		try {
			const tools = lensReadToolsFor(
				new DependencyReads([new NpmSource(scratch(), user(`registry=${served.url}\n`))]),
			);
			const lens = {
				name: "correctness",
				version: "1",
				review: 1,
				tools: ["search"],
				severities: ["P2"],
				rules: [],
				budget: 8,
				coverage: { scope: "", paths: ["**"], nearer: [] },
				revision: {
					repoRoot: at.repoRoot,
					nonce: "0123456789abcdef01234567",
					base: at.head,
					head: at.head,
					files: [],
				},
			};
			const api = {
				conversationId: 1,
				taskId: 1,
				snapshot: async (kind: unknown) => (kind === LensDocument ? { lens } : undefined),
				commit: async (write: (tx: unknown) => Promise<unknown>) => write({ doc: async () => ({ lens }) }),
			} as unknown as ToolExecutionApi;
			const found = await tools.search.execute(
				{ pattern: "pad", dependency: { name: "left-pad" } },
				api,
				backgroundContext,
			);
			const { content, diagnostics } = found as {
				content?: { text: string }[];
				diagnostics?: { message: string }[];
			};
			expect({ content: content?.map((part) => part.text).join("\n"), diagnostics }).toEqual({
				content: expect.stringContaining("index.js:1: pad"),
				diagnostics: undefined,
			});
		} finally {
			vi.unstubAllEnvs();
		}
	});
});

describe("the npm source's configuration", () => {
	it.each([
		["registry", "registry=https://r/", { registry: "https://r/" }],
		["a scope's registry", "@acme:registry=https://r/", { "@acme:registry": "https://r/" }],
		["a token", "//r/:_authToken=abc", { "//r/:_authToken": "abc" }],
		["a basic login", "//r/:_auth=abc", { "//r/:_auth": "abc" }],
		["a user name", "//r/:username=me", { "//r/:username": "me" }],
		["a password", "//r/:_password=cGFzcw==", { "//r/:_password": "cGFzcw==" }],
	])("applies %s from the head's .npmrc", (_, line, kept) => {
		expect(allowedNpmrc(`${line}\n`)).toEqual(kept);
	});

	it.each([
		"proxy=http://p/",
		"https-proxy=http://p/",
		"noproxy=*",
		"strict-ssl=false",
		"ca=abc",
		"cafile=/etc/passwd",
		"cert=abc",
		"key=abc",
		"//r/:certfile=/c",
		"//r/:keyfile=/k",
		"cache=/tmp/c",
		"userconfig=/u",
		"globalconfig=/g",
		"prefix=/p",
		"ignore-scripts=false",
		"_authToken=abc",
		// biome-ignore lint/suspicious/noTemplateCurlyInString: npm substitutes its own ${NAME} placeholder.
		"@${SCOPE}:registry=https://r/",
		"[section]\nregistry=https://r/",
		// biome-ignore lint/suspicious/noTemplateCurlyInString: npm substitutes its own ${NAME} placeholder.
		"//r/:_authToken=${TOKEN}",
		// biome-ignore lint/suspicious/noTemplateCurlyInString: npm substitutes its own ${NAME} placeholder.
		"//r/:_authToken=${TOKEN?}",
		// biome-ignore lint/suspicious/noTemplateCurlyInString: npm reads the name even when the reference is escaped.
		"//r/:_authToken=\\${TOKEN}",
		// biome-ignore lint/suspicious/noTemplateCurlyInString: npm substitutes its own ${NAME} placeholder.
		"registry=https://${HOST}/",
		// biome-ignore lint/suspicious/noTemplateCurlyInString: npm substitutes its own ${NAME} placeholder.
		"//${HOST}/:_authToken=abc",
		"registry",
		"registry2=https://r/",
		"@acme:registryx=https://r/",
		"a@acme:registry=https://r/",
		"//r/:_authTokenX=abc",
		"registry=http://r/",
		"@acme:registry=http://r/",
		"registry=HTTPS://r/",
		"x//r/:_authToken=abc",
	])("ignores %j in the head's .npmrc", (line) => {
		expect(allowedNpmrc(`${line}\n`)).toEqual({});
	});

	it("takes the registry from the head's .npmrc over the user's, and the user's when the head names none", async () => {
		const bytes = files({ "index.js": "pad\n" });
		const users = await registry({ "left-pad@1.0.0": bytes });
		const heads = await registry({ "left-pad@1.0.0": bytes });
		const environment = user(`registry=${users.url}\n`);
		const named = head({ ".npmrc": `registry=${heads.url}\n` });
		await new NpmSource(scratch(), environment).fetch(
			pin("left-pad", "1.0.0", bytes),
			named.repoRoot,
			named.head,
			"sanitised",
		);
		expect([users.asked.length, heads.asked.length > 0]).toEqual([0, true]);
		const unnamed = head();
		await new NpmSource(scratch(), environment).fetch(
			pin("left-pad", "1.0.0", bytes),
			unnamed.repoRoot,
			unnamed.head,
			"sanitised",
		);
		expect(users.asked.length).toBeGreaterThan(0);
	});

	it.each([
		["registry", "left-pad"],
		["@acme:registry", "@acme/pad"],
	])("ignores a %s the head's .npmrc names over plain http, so no login reaches it unencrypted", async (key, name) => {
		const bytes = files({ "index.js": "pad\n" });
		const plain = await registry({ [`${name}@1.0.0`]: bytes }, "http");
		const users = await registry({ [`${name}@1.0.0`]: bytes });
		const environment = user(`registry=${users.url}\n${plain.url.replace(/^http:/, "")}:_authToken=secret\n`);
		const at = head({ ".npmrc": `${key}=${plain.url}\n` });
		const fetched = await new NpmSource(scratch(), environment).fetch(
			pin(name, "1.0.0", bytes),
			at.repoRoot,
			at.head,
			"sanitised",
		);
		expect(show(fetched, "index.js")).toBe("pad");
		expect([plain.asked, users.asked.length > 0]).toEqual([[], true]);
	});

	it("takes a scope's registry from the head's .npmrc", async () => {
		const bytes = files({ "index.js": "scoped\n" });
		const scoped = await registry({ "@acme/pad@1.0.0": bytes });
		const at = head({ ".npmrc": `registry=https://127.0.0.1:9/\n@acme:registry=${scoped.url}\n` });
		const fetched = await new NpmSource(scratch(), user()).fetch(
			pin("@acme/pad", "1.0.0", bytes),
			at.repoRoot,
			at.head,
			"sanitised",
		);
		expect(show(fetched, "index.js")).toBe("scoped");
	});

	it("sends a login the head's .npmrc names to that registry", async () => {
		const bytes = files({ "index.js": "pad\n" });
		const served = await registry({ "left-pad@1.0.0": bytes });
		const host = served.url.replace(/^https:/, "");
		const at = head({ ".npmrc": `registry=${served.url}\n${host}:_authToken=secret\n` });
		await new NpmSource(scratch(), user()).fetch(pin("left-pad", "1.0.0", bytes), at.repoRoot, at.head, "sanitised");
		expect(served.asked.map(({ headers }) => headers.authorization)).toContain("Bearer secret");
	});

	it("keeps the login it copies from the head's .npmrc readable by the user alone while it fetches", async () => {
		const bytes = files({ "index.js": "pad\n" });
		const root = scratch();
		const modes: number[] = [];
		const served = await registry({ "left-pad@1.0.0": bytes }, "https", () => {
			const fetches = join(root, "dependencies", "scratch");
			const fetching = join(
				fetches,
				readdirSync(fetches).find((name) => name.startsWith(`.fetch-${process.pid}-`))!,
			);
			modes.push(statSync(fetching).mode & 0o777, statSync(join(fetching, "project", ".npmrc")).mode & 0o777);
			return false;
		});
		const host = served.url.replace(/^https:/, "");
		const at = head({ ".npmrc": `registry=${served.url}\n${host}:_authToken=secret\n` });
		await new NpmSource(root, user()).fetch(pin("left-pad", "1.0.0", bytes), at.repoRoot, at.head, "sanitised");
		expect(modes.slice(0, 2)).toEqual([0o700, 0o600]);
	});

	it("ignores a user or global configuration path the head names", async () => {
		const bytes = files({ "index.js": "pad\n" });
		const users = await registry({ "left-pad@1.0.0": bytes });
		const elsewhere = scratch();
		writeFileSync(join(elsewhere, "npmrc"), "registry=http://127.0.0.1:9/\n");
		const at = head({
			".npmrc": `userconfig=${join(elsewhere, "npmrc")}\nglobalconfig=${join(elsewhere, "npmrc")}\n`,
		});
		const fetched = await new NpmSource(scratch(), user(`registry=${users.url}\n`)).fetch(
			pin("left-pad", "1.0.0", bytes),
			at.repoRoot,
			at.head,
			"sanitised",
		);
		expect(show(fetched, "index.js")).toBe("pad");
	});

	it("ignores a cache the head's .npmrc or the user's names, and leaves the user's environment as it was", async () => {
		const bytes = files({ "index.js": "pad\n" });
		const served = await registry({ "left-pad@1.0.0": bytes });
		const caches = scratch();
		const at = head({ ".npmrc": `registry=${served.url}\ncache=${join(caches, "head")}\n` });
		const environment = user(`cache=${join(caches, "user")}\n`);
		const before = { ...environment };
		await new NpmSource(scratch(), environment).fetch(
			pin("left-pad", "1.0.0", bytes),
			at.repoRoot,
			at.head,
			"sanitised",
		);
		expect(readdirSync(caches)).toEqual([]);
		expect(environment).toEqual(before);
	});

	it("answers that it could not read the configuration when npm refuses the user's", async () => {
		const at = head();
		const environment = user("provenance=true\nprovenance-file=/x\n");
		expect(
			await new NpmSource(scratch(), environment).fetch(pin("left-pad", "1.0.0"), at.repoRoot, at.head, "sanitised"),
		).toEqual({
			unavailable: "unreadableConfig",
		});
	});

	it("reads no configuration from a workspace root above Melian's store", async () => {
		const bytes = files({ "index.js": "pad\n" });
		const served = await registry({ "left-pad@1.0.0": bytes });
		const workspace = scratch();
		writeFiles(workspace, {
			"package.json": JSON.stringify({ name: "root", workspaces: ["**"] }),
			".npmrc": "registry=https://127.0.0.1:9/\n",
		});
		const at = head();
		const fetched = await new NpmSource(join(workspace, "state"), user(`registry=${served.url}\n`)).fetch(
			pin("left-pad", "1.0.0", bytes),
			at.repoRoot,
			at.head,
			"sanitised",
		);
		expect(show(fetched, "index.js")).toBe("pad");
	});

	it("refuses a head whose .npmrc is a folder", async () => {
		const at = head({ ".npmrc/inner": "registry=http://r/\n" });
		expect(
			await new NpmSource(scratch(), user()).fetch(pin("left-pad", "1.0.0"), at.repoRoot, at.head, "sanitised"),
		).toEqual({
			unavailable: "unreadableConfig",
		});
	});

	it("refuses a head whose .npmrc is past its bound", async () => {
		const at = head({ ".npmrc": `registry=http://r/\n${"#".repeat(1024 * 1024)}\n` });
		expect(
			await new NpmSource(scratch(), user()).fetch(pin("left-pad", "1.0.0"), at.repoRoot, at.head, "sanitised"),
		).toEqual({
			unavailable: "unreadableConfig",
		});
	});
});

// By the maintainer's ruling of 2026-11-30, a head the reviewer vouches for gets its .npmrc as written.
describe("the npm source's configuration for a head as written and sanitised", () => {
	const modes = [
		["as written", "asWritten", true],
		["sanitised", "sanitised", false],
	] as const;

	it.each(modes)("applies a registry line over https %s", async (_, tree) => {
		const bytes = files({ "index.js": "pad\n" });
		const users = await registry({ "left-pad@1.0.0": bytes });
		const heads = await registry({ "left-pad@1.0.0": bytes });
		const at = head({ ".npmrc": `registry=${heads.url}\n` });
		const source = new NpmSource(scratch(), user(`registry=${users.url}\n`));
		expect(show(await source.fetch(pin("left-pad", "1.0.0", bytes), at.repoRoot, at.head, tree), "index.js")).toBe(
			"pad",
		);
		expect([users.asked.length, heads.asked.length > 0]).toEqual([0, true]);
	});

	it.each(modes)("applies a line of another key %s only when written", async (_, tree, applies) => {
		const bytes = files({ "index.js": "pad\n" });
		const served = await registry({ "left-pad@1.0.0": bytes });
		const at = head({ ".npmrc": `registry=${served.url}\nuser-agent=from-the-head\n` });
		await new NpmSource(scratch(), user()).fetch(pin("left-pad", "1.0.0", bytes), at.repoRoot, at.head, tree);
		expect(served.asked.map(({ headers }) => headers["user-agent"] === "from-the-head")).toEqual([applies, applies]);
	});

	it.each(modes)("applies a line that reads a variable %s only when written", async (_, tree, applies) => {
		const bytes = files({ "index.js": "pad\n" });
		const served = await registry({ "left-pad@1.0.0": bytes });
		const host = served.url.replace(/^https:/, "");
		const at = head({ ".npmrc": `registry=${served.url}\n${host}:_authToken=\${REGISTRY_TOKEN}\n` });
		const environment = { ...user(), REGISTRY_TOKEN: "secret" };
		await new NpmSource(scratch(), environment).fetch(pin("left-pad", "1.0.0", bytes), at.repoRoot, at.head, tree);
		const sent = applies ? "Bearer secret" : undefined;
		expect(served.asked.map(({ headers }) => headers.authorization)).toEqual([sent, sent]);
	});

	it.each([
		["asWritten", "strict-ssl=false\n"],
		["asWritten", "proxy=http://127.0.0.1:9/\n"],
		["sanitised", "@a:registry=https://127.0.0.1:9/\n"],
	] as const)("says the head's %s configuration had a say when its .npmrc holds %s", async (tree, npmrc) => {
		const bytes = files({ "index.js": "pad\n" });
		const served = await registry({ "left-pad@1.0.0": bytes });
		const at = head({ ".npmrc": npmrc });
		// The head's proxy is unreachable, so the user bypasses it for the test registry; a host's NO_PROXY must not decide.
		const read = new NpmSource(scratch(), user(`registry=${served.url}\nnoproxy=127.0.0.1\n`)).fetch(
			pin("left-pad", "1.0.0", bytes),
			at.repoRoot,
			at.head,
			tree,
		);
		expect(await read).toEqual(fetchedFrom(served.url, true));
	});

	it("says the head's configuration had no say when the sanitised mode applies nothing of its .npmrc", async () => {
		const bytes = files({ "index.js": "pad\n" });
		const served = await registry({ "left-pad@1.0.0": bytes });
		const at = head({ ".npmrc": "strict-ssl=false\n" });
		const read = new NpmSource(scratch(), user(`registry=${served.url}\n`)).fetch(
			pin("left-pad", "1.0.0", bytes),
			at.repoRoot,
			at.head,
			"sanitised",
		);
		expect(await read).toEqual(fetchedFrom(served.url, false));
	});

	it.each(modes)("applies a registry line over plain http %s only when written", async (_, tree, applies) => {
		const bytes = files({ "index.js": "pad\n" });
		const plain = await registry({ "left-pad@1.0.0": bytes }, "http");
		const users = await registry({ "left-pad@1.0.0": bytes });
		const at = head({ ".npmrc": `registry=${plain.url}\n` });
		const source = new NpmSource(scratch(), user(`registry=${users.url}\n`));
		expect(show(await source.fetch(pin("left-pad", "1.0.0", bytes), at.repoRoot, at.head, tree), "index.js")).toBe(
			"pad",
		);
		expect([plain.asked.length, users.asked.length]).toEqual(applies ? [2, 0] : [0, 2]);
	});
});

describe("the npm source's archive check", () => {
	async function fetchArchive(bytes: Buffer, root = scratch()) {
		const served = await registry({ "left-pad@1.0.0": bytes });
		const at = head();
		return new NpmSource(root, user(`registry=${served.url}\n`)).fetch(
			pin("left-pad", "1.0.0", bytes),
			at.repoRoot,
			at.head,
			"sanitised",
		);
	}

	it("serves a tarball npm pack wrote, with its folder entries", async () => {
		const folder = scratch();
		writeFiles(folder, {
			"package.json": JSON.stringify({ name: "left-pad", version: "1.0.0" }),
			"lib/deep/a.js": "a\n",
		});
		execFileSync("npm", ["pack", "--ignore-scripts", "--pack-destination", folder], { cwd: folder, stdio: "ignore" });
		const fetched = await fetchArchive(readFileSync(join(folder, "left-pad-1.0.0.tgz")));
		expect(show(fetched, "lib/deep/a.js")).toBe("a");
	});

	it.each<[string, Entry]>([
		["a symbolic link", { path: "package/a", type: "SymbolicLink", linkpath: "/etc/passwd" }],
		["a hard link", { path: "package/a", type: "Link", linkpath: "package/b" }],
		["a character device", { path: "package/a", type: "CharacterDevice" }],
		["a block device", { path: "package/a", type: "BlockDevice" }],
		["a named pipe", { path: "package/a", type: "FIFO" }],
		["a GNU dump folder", { path: "package/a", type: "GNUDumpDir" }],
		["a tape volume header", { path: "package/a", type: "TapeVolumeHeader" }],
		["a continuation file", { path: "package/a", type: "ContinuationFile" }],
		["an inode", { path: "package/a", type: "Inode" }],
		["a Solaris ACL", { path: "package/a", type: "SolarisACL" }],
		["a path that leaves the package", { path: "package/../a" }],
		["a path that is the parent folder", { path: "../a" }],
		["an absolute path", { path: "/package/a" }],
		["a control character", { path: "package/a\u0007" }],
		["a backslash", { path: "package/a\\b" }],
		["a git folder", { path: "package/.git/config" }],
		["a git folder in another case", { path: "package/sub/.GIT/hooks/x" }],
		["a file at the archive's top", { path: "a" }],
		["an empty path component", { path: "package//a" }],
		["a path from the current folder", { path: "./package/a" }],
		["a path through the package's own folder", { path: "package/./a" }],
	])("refuses a package holding %s", async (_, entry) => {
		expect(await fetchArchive(archive([{ path: "package/index.js", body: "ok\n" }, entry]))).toEqual({
			unavailable: "unsafeArchive",
		});
	});

	it("serves a package's folder entries, and refuses a folder that is also a file", async () => {
		const folders = archive([
			{ path: "package/", type: "Directory" },
			{ path: "package/lib/", type: "Directory" },
			{ path: "package/lib/a.js", body: "a\n" },
		]);
		const fetched = await fetchArchive(folders);
		const { repoRoot, commit } = fetched as { repoRoot: string; commit: string };
		expect(gitIn(repoRoot, "ls-tree", "-r", "--name-only", commit)).toBe("lib/a.js");
		const clash = archive([
			{ path: "package/x", body: "file\n" },
			{ path: "package/x/", type: "Directory" },
		]);
		expect(await fetchArchive(clash)).toEqual({ unavailable: "unsafeArchive" });
	});

	it("refuses a folder entry's file deeper down the path as much as a file's", async () => {
		const clash = archive([
			{ path: "package/a/b/c/", type: "Directory" },
			{ path: "package/a", body: "file\n" },
		]);
		expect(await fetchArchive(clash)).toEqual({ unavailable: "unsafeArchive" });
	});

	it("serves a path at its length bound and refuses one past it, as too large", async () => {
		const at = `${"a/".repeat(2047)}xx`;
		expect(at).toHaveLength(maxPackagePathLength);
		const fetched = await fetchArchive(archive([{ path: `package/${at}`, body: "deep\n" }]));
		expect(show(fetched, at)).toBe("deep");
		expect(await fetchArchive(archive([{ path: `package/${at}x`, body: "deep\n" }]))).toEqual({
			unavailable: "tooLarge",
		});
	});

	it("refuses a path far past its length bound at once", async () => {
		const started = Date.now();
		const deep = archive([{ path: `package/${"a/".repeat(100_000)}x` }]);
		expect(await fetchArchive(deep)).toEqual({ unavailable: "tooLarge" });
		expect(Date.now() - started).toBeLessThan(10_000);
	});

	it("serves as many folders as a package may hold files, and refuses one more", async () => {
		const folders = (count: number) =>
			archive(
				Array.from({ length: count }, (_, index) => ({ path: `package/d${index}/`, type: "Directory" as const })),
			);
		expect(await fetchArchive(folders(maxPackageFiles))).toMatchObject({ commit: expect.any(String) });
		expect(await fetchArchive(folders(maxPackageFiles + 1))).toEqual({ unavailable: "tooLarge" });
	});

	it("refuses an archive whose header fails its checksum", async () => {
		const tar = Buffer.from(
			execFileSync("gzip", ["-dc"], { input: archive([{ path: "package/a.js", body: "a\n" }]) }),
		);
		// The checksum is six octal digits from byte 148; the last of them moves it by one.
		tar[153] = tar[153] === 0x37 ? 0x36 : tar[153]! + 1;
		expect(await fetchArchive(gzipSync(tar))).toEqual({ unavailable: "unsafeArchive" });
	});

	it("refuses an archive that inflates past the most a package may hold", async () => {
		const bomb = gzipSync(Buffer.alloc(maxPackageBytes + maxPackageFiles * 2048 + 1), { level: 9 });
		expect(await fetchArchive(bomb)).toEqual({ unavailable: "tooLarge" });
	});

	it("refuses an archive compressed twice, before inflating its inner layer", async () => {
		// A reader that inflated an inner gzip layer itself would pass the bound on the outer one. Noisy members keep the
		// layer under a ratio limit of 1000, so a 3 GiB file would take longer than the test may run.
		const noisy = Buffer.alloc(1 << 20);
		for (let at = 0; at < noisy.length; at += 1024) noisy[at] = (at * 7919) % 251;
		const member = gzipSync(noisy, { level: 9 });
		const header = new Header({
			path: "package/a",
			type: "File",
			size: 3 * 1024 ** 3,
			mode: 0o644,
			mtime: new Date(0),
		});
		header.encode();
		const inner = Buffer.concat([
			gzipSync(header.block!),
			...Array.from({ length: 3 * 1024 }, () => member),
			gzipSync(Buffer.alloc(1024)),
		]);
		expect(await fetchArchive(gzipSync(inner))).toEqual({ unavailable: "unsafeArchive" });
	});

	it("serves an archive that shares only the second byte of gzip's magic", async () => {
		// "\u028b" is CA 8B in UTF-8, so the tar's first two bytes are those of the top folder's name.
		const fetched = await fetchArchive(archive([{ path: "\u028b/index.js", body: "ok\n" }]));
		expect(show(fetched, "index.js")).toBe("ok");
	});

	it("serves an archive that shares only the first byte of gzip's magic", async () => {
		// A pax header's own name is never a path, so one starting with 1F opens a tar the parser reads.
		const record = Buffer.from("14 comment=hi\n");
		const pax = new Header({
			path: "\u001fpax",
			type: "ExtendedHeader",
			size: record.length,
			mode: 0o644,
			mtime: new Date(0),
		});
		pax.encode();
		const rest = execFileSync("gzip", ["-dc"], { input: files({ "index.js": "ok\n" }) });
		const tar = Buffer.concat([pax.block!, record, Buffer.alloc(512 - record.length), rest]);
		expect(tar[0]).toBe(0x1f);
		expect(show(await fetchArchive(gzipSync(tar)), "index.js")).toBe("ok");
	});

	it("refuses an archive whose tar is compressed with zstd inside its gzip", async () => {
		const tar = execFileSync("gzip", ["-dc"], { input: files({ "index.js": "pad\n" }) });
		expect(await fetchArchive(gzipSync(zstdCompressSync(tar)))).toEqual({ unavailable: "unsafeArchive" });
	});

	it("refuses a package holding a file and a folder of the same name, and an archive that is not one", async () => {
		const clash = archive([
			{ path: "package/a", body: "file\n" },
			{ path: "package/a/b", body: "inside\n" },
		]);
		expect(await fetchArchive(clash)).toEqual({ unavailable: "unsafeArchive" });
		expect(await fetchArchive(gzipSync(Buffer.from("not a tar archive at all")))).toEqual({
			unavailable: "unsafeArchive",
		});
		expect(await fetchArchive(Buffer.from("not gzip"))).toEqual({ unavailable: "unsafeArchive" });
	});

	it("counts a path the archive holds twice once, and serves its last entry", async () => {
		// Either entry alone fits, and both together would not.
		const half = Math.floor(maxPackageBytes / 2) + 1;
		const twice = archive([
			{ path: "package/a", body: Buffer.alloc(half, 97) },
			{ path: "package/a", body: Buffer.alloc(half, 98) },
		]);
		const { repoRoot, commit } = (await fetchArchive(twice)) as { repoRoot: string; commit: string };
		const last = Buffer.alloc(half, 98);
		const blob = createHash("sha1").update(`blob ${last.length}\0`).update(last).digest("hex");
		expect(gitIn(repoRoot, "rev-parse", `${commit}:a`)).toBe(blob);
	});

	it("serves a package at its file bound and refuses one file more", async () => {
		const many = (count: number) =>
			archive(Array.from({ length: count }, (_, index) => ({ path: `package/f${index}`, body: "" })));
		expect(await fetchArchive(many(maxPackageFiles))).toMatchObject({
			headConfigured: false,
			hashAlgorithm: "sha512",
		});
		expect(await fetchArchive(many(maxPackageFiles + 1))).toEqual({ unavailable: "tooLarge" });
	});

	it("serves a package at its unpacked size bound and refuses one byte more", async () => {
		const sized = (size: number) => archive([{ path: "package/a", body: Buffer.alloc(size, 97) }]);
		expect(await fetchArchive(sized(maxPackageBytes))).toMatchObject({
			headConfigured: false,
			hashAlgorithm: "sha512",
		});
		expect(await fetchArchive(sized(maxPackageBytes + 1))).toEqual({ unavailable: "tooLarge" });
	});

	it("stores every byte of a tarball the registry sends a few bytes at a time", async () => {
		// Incompressible, so the packed archive outgrows the first buffer collect holds and it grows more than once.
		const body = Buffer.concat(
			Array.from({ length: 8192 }, (_, index) => createHash("sha256").update(String(index)).digest()),
		);
		const bytes = archive([{ path: "package/a", body }]);
		expect(bytes.length).toBeGreaterThan(4 * 64 * 1024);
		const served = await registry({ "left-pad@1.0.0": bytes }, "https", (response) => {
			if (!response.req.url?.includes("/-/")) return false;
			response.writeHead(200);
			let at = 0;
			const next = () => {
				if (at >= bytes.length) return void response.end();
				response.write(bytes.subarray(at, at + 997), next);
				at += 997;
			};
			next();
			return true;
		});
		const at = head();
		const fetched = await new NpmSource(scratch(), user(`registry=${served.url}\n`)).fetch(
			pin("left-pad", "1.0.0", bytes),
			at.repoRoot,
			at.head,
			"sanitised",
		);
		const { repoRoot, commit } = fetched as { repoRoot: string; commit: string };
		const blob = createHash("sha1").update(`blob ${body.length}\0`).update(body).digest("hex");
		expect(gitIn(repoRoot, "rev-parse", `${commit}:a`)).toBe(blob);
	});

	it("serves an archive at its packed size bound and refuses one byte more", async () => {
		// Stored uncompressed, the archive packs larger than it unpacks, so only the packed bound decides. A tar grows in
		// 512-byte blocks, so the gzip header's name field, which no checksum covers, sets the length to the byte.
		const stored = archive([{ path: "package/a", body: Buffer.alloc(maxPackageBytes - 8192, 97) }], 0);
		const packed = (length: number) => {
			const name = Buffer.alloc(length - stored.length - 1, 120);
			const header = Buffer.from(stored.subarray(0, 10));
			header[3] = header[3]! | 0x08;
			return Buffer.concat([header, name, Buffer.alloc(1), stored.subarray(10)]);
		};
		expect(packed(maxPackageBytes).length).toBe(maxPackageBytes);
		expect(await fetchArchive(packed(maxPackageBytes))).toMatchObject({
			headConfigured: false,
			hashAlgorithm: "sha512",
		});
		expect(await fetchArchive(packed(maxPackageBytes + 1))).toEqual({ unavailable: "tooLarge" });
	});

	it("stores a package that fits the cache's bound and refuses one past it", async () => {
		const root = scratch();
		const first = files({ "a.js": "a\n" });
		await fetchArchive(first, root);
		const store = join(root, "dependencies", "npm.git");
		// A store holds loose objects, packs and garbage, and each counts against the bound.
		execFileSync("git", ["repack", "-q"], { cwd: store });
		writeFileSync(join(store, "objects", "pack", "garbage"), Buffer.alloc(8192));
		const stored = execFileSync("git", ["count-objects", "-v"], { cwd: store, encoding: "utf8" });
		const used =
			["size", "size-pack", "size-garbage"]
				.map((field) => Number(new RegExp(`^${field}: (\\d+)$`, "m").exec(stored)![1]))
				.reduce((total, kib) => total + kib, 0) * 1024;
		// Each file is charged its bytes and 128 more, which its object and tree entry take in a pack.
		const second = files({ "b.js": "b".repeat(70), "c.js": "c".repeat(30) });
		const charged = 100 + 2 * 128;
		const served = await registry({ "left-pad@2.0.0": second });
		const at = head();
		const bounded = (bytes: number) =>
			new NpmSource(root, user(`registry=${served.url}\n`), { cacheBytes: bytes }).fetch(
				pin("left-pad", "2.0.0", second),
				at.repoRoot,
				at.head,
				"sanitised",
			);
		expect(await bounded(used + charged - 1)).toEqual({ unavailable: "cacheFull" });
		expect(await bounded(used + charged)).toEqual(fetchedFrom(served.url, false));
	});
});

// By the coordinator's answer on round six of pull request #678, a request key holds each registry's origin alone.
describe("the npm source's registries", () => {
	it("names the default registry's origin and each scope's, sorted, with no login, path or query", async () => {
		const at = head();
		const environment = user(
			[
				"registry=https://me:pw@reg.example/npm/?q=1",
				"@zed:registry=https://zed.example/a/",
				"@acme:registry=https://acme.example:8443/",
				"//reg.example/npm/:_authToken=abc",
				// None of these names a registry npm reads.
				"a@other:registry=https://other.example/",
				"@flag:registry=true",
				"",
			].join("\n"),
		);
		expect(await new NpmSource(scratch(), environment).registries(at.repoRoot, at.head, "sanitised")).toEqual([
			"@acme https://acme.example:8443",
			"@zed https://zed.example",
			"default https://reg.example",
		]);
	});

	it("answers the same under another user agent, another login and another certificate file", async () => {
		const at = head();
		const source = (npmrc: string, agent: string) =>
			new NpmSource(scratch(), { ...user(`registry=https://reg.example/\n${npmrc}`), npm_config_user_agent: agent });
		const first = await source("//reg.example/:_authToken=one\n", "npm/11.0.0").registries(
			at.repoRoot,
			at.head,
			"sanitised",
		);
		const second = await source("//reg.example/:_authToken=two\ncafile=/elsewhere\n", "melian").registries(
			at.repoRoot,
			at.head,
			"sanitised",
		);
		expect(first).toEqual(["default https://reg.example"]);
		expect(second).toEqual(first);
	});

	it("takes the head's registry, as the mode applies its .npmrc", async () => {
		const at = head({ ".npmrc": "registry=https://head.example/\n" });
		const source = new NpmSource(scratch(), user("registry=https://reg.example/\n"));
		expect(await source.registries(at.repoRoot, at.head, "sanitised")).toEqual(["default https://head.example"]);
		const plain = head({ ".npmrc": "registry=http://head.example/\n" });
		expect(await source.registries(plain.repoRoot, plain.head, "sanitised")).toEqual(["default https://reg.example"]);
		expect(await source.registries(plain.repoRoot, plain.head, "asWritten")).toEqual(["default http://head.example"]);
	});

	it("answers none when it cannot read the configuration", async () => {
		const at = head({ ".npmrc": `registry=https://r/\n${"#".repeat(1024 * 1024)}\n` });
		expect(await new NpmSource(scratch(), user()).registries(at.repoRoot, at.head, "sanitised")).toBeUndefined();
		const readable = head();
		expect(
			await new NpmSource(scratch(), user("provenance=true\nprovenance-file=/x\n")).registries(
				readable.repoRoot,
				readable.head,
				"sanitised",
			),
		).toBeUndefined();
	});
});
