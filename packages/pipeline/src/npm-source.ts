import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import {
	type DependencyPin,
	type DependencyPins,
	type DependencyReason,
	type DependencySource,
	type FetchedDependency,
	git,
	npmEcosystem,
	RevisionError,
	readNpmLockfile,
	readRevisionFile,
	type TreeConfiguration,
} from "@melian-agent/core";
import NpmConfig from "@npmcli/config";
import npmDefinitions from "@npmcli/config/lib/definitions/index.js";
import envReplace from "@npmcli/config/lib/env-replace.js";
import ini from "ini";
import npa from "npm-package-arg";
import npmFetch, { type Body } from "npm-registry-fetch";
import ssri, { type Integrity } from "ssri";
import { Parser } from "tar/core";
import { CacheScratch } from "./cache-scratch.ts";
import { strongHashes } from "./dependency-reads.ts";

/** The most a package's files may hold, unpacked, and the most its archive may hold, packed. */
export const maxPackageBytes = 32 * 1024 * 1024;

/** The most files one package may hold, and the most folders. */
export const maxPackageFiles = 10_000;

/** The longest path inside a package, in UTF-16 code units, Linux's own bound on a path. */
export const maxPackagePathLength = 4096;

/**
 * The most Melian's store of fetched npm packages may hold, approximately: a package is charged its files and a fixed
 * overhead for each, and fetches that run at once can each pass the check.
 */
export const maxDependencyCacheBytes = 2 * 1024 * 1024 * 1024;

/** The longest one fetch of a package may take, its record and its archive together. */
export const maxFetchMilliseconds = 120_000;

/** The most of the head's `.npmrc` Melian reads. */
export const maxNpmrcBytes = 1024 * 1024;

// npm's abbreviated packument, which lists what an install needs of every version.
const packumentType = "application/vnd.npm.install-v1+json; q=1.0, application/json; q=0.8, */*";

const defaultRegistry = "https://registry.npmjs.org";

const storedFileOverhead = 128;

// A header and its padding per entry, with room for a long name's extended header.
const archiveOverhead = maxPackageFiles * 2048;

// By the maintainer's rulings of 2026-11-29 and 2026-11-30: from a sanitised `.npmrc`, only the lines that choose a
// registry, and the logins sent to one, apply. Each pattern is anchored on literal text.
const registryKeys = [/^registry$/, /^@[^:/${}]+:registry$/];
const loginKeys = [/^\/\/.+\/:(?:_authToken|_auth|username|_password)$/];

const unreachableCodes = new Set([
	"FETCH_ABORTED",
	"ECONNREFUSED",
	"ECONNRESET",
	"ENOTFOUND",
	"EAI_AGAIN",
	"ETIMEDOUT",
	"EHOSTUNREACH",
	"ENETUNREACH",
	"ECONNABORTED",
	"EPIPE",
]);

class Refused extends Error {
	readonly reason: DependencyReason;
	constructor(reason: DependencyReason) {
		super(reason);
		this.reason = reason;
	}
}

/**
 * The npm adapter. It reads pins from the head's `npm-shrinkwrap.json` or `package-lock.json`, as npm installs, fetches a registry tarball through npm's registry
 * client with the head's registry choice and the user's npm configuration, verifies it against the lockfile's hash,
 * checks every entry in memory, and stores the files as a commit of a bare repository under `root`. Nothing is
 * installed, unpacked to disk or run.
 */
export class NpmSource implements DependencySource {
	readonly ecosystem = npmEcosystem;
	readonly #root: string;
	readonly #state: string;
	#scratch?: Promise<CacheScratch>;
	readonly #environment: NodeJS.ProcessEnv;
	readonly #cacheBytes: number;
	readonly #deadline: number;

	/**
	 * `cacheBytes` bounds the store below {@link maxDependencyCacheBytes}, and `deadline` a fetch below
	 * {@link maxFetchMilliseconds}, as a test of each bound needs.
	 */
	constructor(
		root: string,
		environment: NodeJS.ProcessEnv = process.env,
		options: { readonly cacheBytes?: number; readonly deadline?: number } = {},
	) {
		this.#root = join(root, "dependencies");
		this.#state = root;
		this.#environment = environment;
		this.#cacheBytes = Math.min(options.cacheBytes ?? maxDependencyCacheBytes, maxDependencyCacheBytes);
		this.#deadline = Math.min(options.deadline ?? maxFetchMilliseconds, maxFetchMilliseconds);
	}

	pins(repoRoot: string, head: string): Promise<DependencyPins | undefined> {
		return readNpmLockfile(repoRoot, head);
	}

	async fetch(
		pin: DependencyPin,
		repoRoot: string,
		head: string,
		tree: TreeConfiguration,
	): Promise<FetchedDependency> {
		try {
			return await this.#fetch(pin, repoRoot, head, tree);
		} catch (error) {
			return { unavailable: reasonFor(error) };
		}
	}

	async #fetch(
		pin: DependencyPin,
		repoRoot: string,
		head: string,
		tree: TreeConfiguration,
	): Promise<FetchedDependency> {
		const spec = registrySpec(pin);
		const integrity = pin.hash === undefined ? undefined : readableHash(pin.hash);
		const store = join(this.#root, "npm.git");
		await createStore(this.#root, store, await this.#scratches());
		return this.#inScratch(async (scratch) => {
			const { written, flat } = await this.#configuration(repoRoot, head, tree, scratch);
			const options = {
				...flat,
				// Set after the loaded configuration, so neither the user's nor the head's can change them.
				cache: join(scratch, "cache"),
				ignoreScripts: true,
				offline: false,
				preferOffline: false,
				timeout: 30_000,
				// The timeout ends a request only while it waits, so a registry trickling bytes would hold the fetch for good.
				signal: AbortSignal.timeout(this.#deadline),
				retry: { retries: 1, factor: 2, minTimeout: 1_000, maxTimeout: 5_000 },
				spec,
			};
			const registry = npmFetch.pickRegistry(spec, options).replace(/\/+$/, "");
			// Any setting the head's configuration applies, a proxy or certificate as much as a registry, can choose the bytes.
			const headConfigured = written !== undefined && Object.keys(ini.parse(written)).length > 0;
			const facts = {
				registry,
				headConfigured,
				...(integrity === undefined ? {} : { hashAlgorithm: integrity.pickAlgorithm() }),
			};
			// npm writes a tarball URL dependency's entry as it writes a registry one, so only its origin tells them apart.
			// npm swaps its own default registry for the one in use, so a lockfile written against it reads from this one.
			const origins = [new URL(registry).origin, defaultRegistry];
			if (pin.resolved !== undefined && !origins.includes(URL.parse(pin.resolved)?.origin ?? ""))
				throw new Refused("notFromRegistry");
			// A strong hash fixes the bytes whatever served them. Without one, a sha1 or md5 hash included, the registry decides
			// them too, by its origin: a login, proxy or certificate setting chooses no other bytes. The facts are each read's own.
			const vouched = integrity !== undefined && strongHashes.has(integrity.pickAlgorithm());
			const key = [
				pin.name,
				pin.version,
				integrity?.toString() ?? "",
				...(vouched ? [] : [new URL(registry).origin]),
			];
			const ref = `refs/melian/npm/${createHash("sha256").update(JSON.stringify(key)).digest("hex")}`;
			const cached = await git(store, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
			if (cached.code === 0) return { repoRoot: store, commit: cached.stdout.trim(), ...facts };
			const packed = await collect((await npmFetch(await tarballUrl(pin, registry, options), options)).body);
			if (integrity !== undefined && ssri.checkData(packed, integrity) === false) throw new Refused("hashMismatch");
			const files = entries(packed);
			// A file's object and tree entry take about 70 bytes in a pack, so 128 a file keeps many small files in the bound.
			const size = files.reduce((total, file) => total + file.content.length + storedFileOverhead, 0);
			if ((await storeBytes(store)) + size > this.#cacheBytes) throw new Refused("cacheFull");
			return { repoRoot: store, commit: await importFiles(store, ref, files), ...facts };
		});
	}

	async registries(repoRoot: string, head: string, tree: TreeConfiguration): Promise<readonly string[] | undefined> {
		try {
			return await this.#inScratch(async (scratch) => {
				const { flat } = await this.#configuration(repoRoot, head, tree, scratch);
				// A scope's registry is keyed `@scope:registry`, the default one `registry`.
				return Object.entries(flat)
					.flatMap(([key, value]) => {
						const scope = key === "registry" ? "default" : /^(@[^:]+):registry$/.exec(key)?.[1];
						return scope === undefined || typeof value !== "string" ? [] : [`${scope} ${new URL(value).origin}`];
					})
					.sort();
			});
		} catch {
			return undefined;
		}
	}

	async #scratches(): Promise<CacheScratch> {
		await mkdir(join(this.#root, "scratch"), { recursive: true });
		this.#scratch ??= CacheScratch.open(this.#state);
		return this.#scratch;
	}

	async #inScratch<T>(use: (scratch: string) => Promise<T>): Promise<T> {
		const scratch = await (await this.#scratches()).directory(join(this.#root, "scratch"), "fetch");
		try {
			return await use(scratch);
		} finally {
			// The client can still be writing its cache when a refusal ends the fetch.
			await rm(scratch, { recursive: true, force: true, maxRetries: 5 });
		}
	}

	// The configuration npm loads for `head`, with the head's `.npmrc` as `tree` applies it.
	async #configuration(repoRoot: string, head: string, tree: TreeConfiguration, scratch: string) {
		const text = await treeNpmrc(repoRoot, head);
		const written = text === undefined || tree === "asWritten" ? text : ini.stringify(allowedNpmrc(text));
		return { written, flat: await npmOptions(join(scratch, "project"), written, scratch, this.#environment) };
	}
}

function registrySpec(pin: DependencyPin): string {
	const spec = `${pin.name}@${pin.version}`;
	let parsed: ReturnType<typeof npa>;
	try {
		parsed = npa(spec);
	} catch {
		throw new Refused("notFromRegistry");
	}
	if (parsed.type !== "version" || parsed.registry !== true || parsed.name !== pin.name)
		throw new Refused("notFromRegistry");
	return spec;
}

// The registry's own record of the version names the tarball. One on another host is refused, since the user's login
// for the registry would not go there and nothing else vouches for the host.
async function tarballUrl(pin: DependencyPin, registry: string, options: Record<string, unknown>): Promise<string> {
	const path = `/${npa(`${pin.name}@${pin.version}`).escapedName}`;
	const packument = JSON.parse(
		(await collect((await npmFetch(path, { ...options, headers: { accept: packumentType } })).body)).toString(),
	) as { versions?: Record<string, { dist?: { tarball?: unknown } }> };
	const tarball = packument.versions?.[pin.version]?.dist?.tarball;
	// A string `URL` cannot parse throws, which reads as a registry error too.
	if (typeof tarball !== "string") throw new Refused("registryError");
	if (new URL(tarball).origin !== new URL(registry).origin) throw new Refused("registryError");
	return tarball;
}

function readableHash(hash: string): Integrity {
	const parsed = ssri.parse(hash);
	// ssri answers null for a hash in an algorithm Node cannot compute.
	if (parsed === null) throw new Refused("unreadableHash");
	return parsed;
}

// npm's own loader reads the configuration, from a folder `project` Melian writes that holds `written` as its `.npmrc`.
async function npmOptions(
	project: string,
	written: string | undefined,
	scratch: string,
	environment: NodeJS.ProcessEnv,
): Promise<Record<string, unknown>> {
	await mkdir(project);
	await writeFile(join(project, "package.json"), "{}\n");
	// It may hold a login, so only the user may read it.
	if (written !== undefined) await writeFile(join(project, ".npmrc"), written, { mode: 0o600 });
	try {
		const config = new NpmConfig({
			...npmDefinitions,
			// The loader reads its built-in configuration here, and stops looking for a project at this folder.
			npmPath: scratch,
			excludeNpmCwd: true,
			// A copy, since the loader writes `npm_config_*` variables into the environment it is given.
			env: { ...environment },
			argv: [process.execPath, "melian"],
			cwd: project,
			warn: false,
		});
		await config.load();
		return config.flat;
	} catch {
		throw new Refused("unreadableConfig");
	}
}

async function treeNpmrc(repoRoot: string, head: string): Promise<string | undefined> {
	try {
		const file = await readRevisionFile(repoRoot, head, ".npmrc", maxNpmrcBytes);
		if (file.truncated) throw new Refused("unreadableConfig");
		return file.content;
	} catch (error) {
		if (error instanceof RevisionError && error.code === "notFound") return undefined;
		if (error instanceof Refused) throw error;
		throw new Refused("unreadableConfig");
	}
}

/**
 * The settings of a sanitised `.npmrc` that Melian applies: the registries it chooses over https, and the logins sent to
 * them, when neither reads the environment. npm picks a login by host alone, so a registry over plain http would get the
 * user's login for that host, and a variable would send the host's own value to a host the head chose.
 */
export function allowedNpmrc(text: string): Record<string, unknown> {
	return Object.fromEntries(
		Object.entries(ini.parse(text)).filter(
			([key, value]) =>
				typeof value === "string" &&
				!readsEnvironment(key) &&
				!readsEnvironment(value) &&
				(registryKeys.some((pattern) => pattern.test(key))
					? value.startsWith("https://")
					: loginKeys.some((pattern) => pattern.test(key))),
		),
	);
}

// Asks npm's own expansion, with an environment that records each name it is asked for, escaped references included.
function readsEnvironment(text: string): boolean {
	let read = false;
	envReplace(
		text,
		new Proxy({} as NodeJS.ProcessEnv, {
			get: () => {
				read = true;
				return undefined;
			},
		}),
	);
	return read;
}

// A response body, read whole up to the most a package may hold. Each chunk is copied into one buffer that doubles as it
// fills, since a server sending a byte a chunk would otherwise make a held chunk's own overhead the bound.
function collect(stream: Body): Promise<Buffer> {
	return new Promise((resolve, reject) => {
		let held = Buffer.alloc(64 * 1024);
		let size = 0;
		stream.on("data", (chunk: Buffer) => {
			if (size + chunk.length > maxPackageBytes) {
				reject(new Refused("tooLarge"));
				stream.destroy();
				return;
			}
			if (size + chunk.length > held.length) {
				const grown = Buffer.alloc(Math.min(maxPackageBytes, Math.max(held.length * 2, size + chunk.length)));
				held.copy(grown, 0, 0, size);
				held = grown;
			}
			chunk.copy(held, size);
			size += chunk.length;
		});
		stream.on("error", reject);
		stream.on("end", () => resolve(held.subarray(0, size)));
	});
}

type PackageFile = { readonly path: string; readonly content: Buffer };

// The files of a package archive, each path inside the package, refused whole on an entry Melian does not serve.
function entries(packed: Buffer): PackageFile[] {
	let archive: Buffer;
	try {
		archive = gunzipSync(packed, { maxOutputLength: maxPackageBytes + archiveOverhead });
	} catch (error) {
		throw new Refused(error instanceof RangeError ? "tooLarge" : "unsafeArchive");
	}
	const files = new Map<string, Buffer>();
	const folders = new Set<string>();
	let size = 0;
	let refused: DependencyReason | undefined;
	const refuse = (reason: DependencyReason) => {
		refused ??= reason;
	};
	// Holds `folder` and each folder above it, deepest first, and stops at one already held, whose own are held with it,
	// so the work is bounded by the folders a package holds rather than its paths' depth.
	const hold = (folder: string) => {
		for (let at = folder.length; at > 0 && !folders.has(folder.slice(0, at)); at = folder.lastIndexOf("/", at - 1)) {
			if (folders.size >= maxPackageFiles) return refuse("tooLarge");
			folders.add(folder.slice(0, at));
		}
	};
	// The parser, not a reader: a reader inflates an inner layer itself, and skips an entry type tar ignores, which npm
	// may read otherwise. Under `strict` every warning throws, so an archive tar programs read differently is refused.
	const parser = new Parser({ strict: true });
	let reading: { path: string; chunks: Uint8Array[] } | undefined;
	try {
		parser.push(archive);
		parser.end();
		for (let event = parser.next(); event !== undefined && event.type !== "end"; event = parser.next()) {
			if (event.type === "body") {
				reading?.chunks.push(event.data);
				continue;
			}
			if (event.type === "entryEnd") {
				if (reading === undefined) continue;
				const content = Buffer.concat(reading.chunks);
				size += content.length - (files.get(reading.path)?.length ?? 0);
				files.set(reading.path, content);
				if (size > maxPackageBytes) refuse("tooLarge");
				if (files.size > maxPackageFiles) refuse("tooLarge");
				reading = undefined;
				continue;
			}
			const { entry } = event;
			const path = packagePath(entry.path);
			const kind = entry.type;
			const file = ["File", "OldFile", "ContiguousFile"].includes(kind);
			reading = undefined;
			if (path === undefined || (file ? path === "" : kind !== "Directory")) refuse("unsafeArchive");
			else if (path.length > maxPackagePathLength) refuse("tooLarge");
			else if (kind === "Directory") hold(path);
			else {
				hold(path.slice(0, Math.max(path.lastIndexOf("/"), 0)));
				reading = { path, chunks: [] };
			}
		}
	} catch {
		refuse("unsafeArchive");
	}
	if ([...files.keys()].some((path) => folders.has(path))) refuse("unsafeArchive");
	if (refused !== undefined) throw new Refused(refused);
	return [...files].map(([path, content]) => ({ path, content }));
}

// npm unpacks an archive below its first folder, `package/` in every published tarball. A path is refused when it is
// absolute, leaves that folder, names a git directory, or holds a control character. `""` is the first folder itself.
function packagePath(raw: string): string | undefined {
	if (raw.startsWith("/") || /[\u0000-\u001f\u007f\\]/.test(raw)) return undefined;
	const parts = raw.replace(/\/$/, "").split("/");
	if (parts.length === 0 || parts[0] === "" || parts[0] === "." || parts[0] === "..") return undefined;
	const inside = parts.slice(1);
	if (inside.some((part) => part === "" || part === "." || part === ".." || part.toLowerCase() === ".git"))
		return undefined;
	return inside.join("/");
}

async function storeBytes(store: string): Promise<number> {
	const counted = await git(store, ["count-objects", "-v"]);
	if (counted.code !== 0) throw new Refused("cacheFull");
	const kib = (field: string) => Number(new RegExp(`^${field}: (\\d+)$`, "m").exec(counted.stdout)?.[1] ?? Number.NaN);
	const total = (kib("size") + kib("size-pack") + kib("size-garbage")) * 1024;
	if (!Number.isFinite(total)) throw new Refused("cacheFull");
	return total;
}

// Writes the files as one commit, with a fixed author and date so the same files make the same commit, through git's
// fast-import, which writes objects and a ref and nothing else: no working tree, hook or attribute is involved.
async function importFiles(store: string, ref: string, files: readonly PackageFile[]): Promise<string> {
	const parts: Buffer[] = [];
	files.forEach((file, index) => {
		parts.push(
			Buffer.from(`blob\nmark :${index + 1}\ndata ${file.content.length}\n`),
			file.content,
			Buffer.from("\n"),
		);
	});
	parts.push(Buffer.from(`commit ${ref}\ncommitter Melian <melian@localhost> 0 +0000\ndata 0\n`));
	files.forEach((file, index) => {
		parts.push(Buffer.from(`M 100644 :${index + 1} "${file.path.replace(/["\\]/g, "\\$&")}"\n`));
	});
	parts.push(Buffer.from("\ndone\n"));
	const imported = await git(store, ["fast-import", "--quiet", "--done", "--force", "--date-format=raw"], {
		input: Buffer.concat(parts),
	});
	if (imported.code !== 0) throw new Error(`git fast-import failed: ${imported.stderr}`);
	const commit = await git(store, ["rev-parse", "--verify", `${ref}^{commit}`]);
	if (commit.code !== 0) throw new Error(`git rev-parse failed: ${commit.stderr}`);
	return commit.stdout.trim();
}

// `git init` on an existing store rewrites its config under a lock a concurrent fetch can hold, so a new store is made
// aside and renamed into place, which fails onto a store another fetch has made.
async function createStore(root: string, store: string, scratches: CacheScratch): Promise<void> {
	if (existsSync(store)) return;
	const fresh = await scratches.directory(join(root, "scratch"), "fetch");
	try {
		// Search names git's SHA-1 empty tree, so a user's sha256 default would leave the store unsearchable.
		await gitIn(root, ["init", "--quiet", "--bare", "--object-format=sha1", "--template=", fresh]);
		await rename(fresh, store).catch((error: unknown) => {
			if (!existsSync(store)) throw error;
		});
	} finally {
		await rm(fresh, { recursive: true, force: true });
	}
}

async function gitIn(cwd: string, args: readonly string[]): Promise<void> {
	const result = await git(cwd, args);
	if (result.code !== 0) throw new Error(`git ${args[0]} failed: ${result.stderr}`);
}

function reasonFor(error: unknown): DependencyReason {
	if (error instanceof Refused) return error.reason;
	const { code, statusCode } = (error ?? {}) as { code?: unknown; statusCode?: unknown };
	if (code === "EINTEGRITY") return "hashMismatch";
	if (typeof statusCode === "number") return "registryError";
	if (typeof code === "string" && unreachableCodes.has(code)) return "unreachable";
	return "registryError";
}
