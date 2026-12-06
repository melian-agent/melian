import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { chmod, lstat, mkdir, open, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import { type ToolArtifact, ToolManifest, type ToolPin } from "@melian-agent/core";
import { CacheScratch } from "./cache-scratch.ts";

const archiveLimit = 128 * 1024 * 1024;
const slabSize = 1024 * 1024;
const expandedLimit = 256 * 1024 * 1024;
const binaryLimit = 96 * 1024 * 1024;
const metadataLimit = 4 * 1024 * 1024;

/** A pin could not be downloaded, verified, or safely extracted. */
export class ToolCacheError extends Error {
	readonly code: "toolMissing" | "toolFailed" | "invalidOutput" | "outputTooLarge";
	constructor(code: ToolCacheError["code"], message: string, options?: ErrorOptions) {
		super(message, options);
		this.name = "ToolCacheError";
		this.code = code;
	}
}

/** The binary and archive hashes recorded beside a materialised tool. */
export type ToolBinaryReceipt = { format_version: 1; archive: string; binary: string };

/** A download seam. Tests return a local archive without contacting a release host. */
export type ToolFetch = (
	url: string,
	options: { signal: AbortSignal; headers?: Record<string, string>; redirect?: "manual" },
) => Promise<Response>;

/** A cache of verified binaries, shared with the graph cache's root. */
export class ToolCache {
	readonly root: string;
	readonly #fetch: ToolFetch;
	readonly #windowDays: number;
	readonly #scratch: CacheScratch;
	readonly #token: string | undefined;
	private constructor(
		root: string,
		download: ToolFetch,
		windowDays: number,
		scratch: CacheScratch,
		token: string | undefined,
	) {
		this.root = root;
		this.#fetch = download;
		this.#windowDays = windowDays;
		this.#scratch = scratch;
		this.#token = token;
	}

	/** Opens a cache without fetching anything. A GitHub token routes downloads through the release API. */
	static async open(
		root: string,
		options: { fetch?: ToolFetch; npmrc?: string; token?: string } = {},
	): Promise<ToolCache> {
		root = resolve(root);
		const path = import.meta.url.endsWith(".ts") ? "../../../.npmrc" : "../release-policy.npmrc";
		const npmrc = options.npmrc ?? (await readFile(new URL(path, import.meta.url), "utf8"));
		const match = /^\s*min-release-age\s*=\s*(\d+(?:\.\d+)?)\s*$/m.exec(npmrc);
		const windowDays = match ? Number(match[1]) : 2;
		return new ToolCache(root, options.fetch ?? fetch, windowDays, await CacheScratch.open(root), options.token);
	}

	#pin(tool: ToolPin, platform: string): ToolArtifact & { directory: string; repository: string; tag: string } {
		const { name, ...fields } = tool;
		const manifest = ToolManifest.parse(JSON.stringify({ format_version: 1, tools: { [name]: fields }, misses: [] }));
		const problems = manifest.check(Date.now(), this.#windowDays);
		if (problems.length) throw new ToolCacheError("toolFailed", problems.join("; "));
		const artifact = manifest.artifact(name, platform);
		const directory = join(this.root, "tools", name, tool.version, platform, artifact.sha256);
		return { ...artifact, ...tool.source, directory };
	}

	/** Checks readiness without downloading or running the binary. */
	async readiness(tool: ToolPin, platform: string): Promise<"verified" | "not-fetched" | "mismatch"> {
		const pin = this.#pin(tool, platform);
		if (await this.#cached(pin.directory, pin.sha256, pin.binary)) return "verified";
		try {
			await lstat(pin.directory);
			return "mismatch";
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return "not-fetched";
			throw error;
		}
	}

	/** Returns the extracted executable's digest after re-verifying the cached pin. */
	async digest(tool: ToolPin, platform: string): Promise<string> {
		const binary = await this.#read(await this.materialise(tool, platform), binaryLimit);
		if (binary === undefined)
			throw new ToolCacheError("invalidOutput", `The cached ${tool.name} changed after its check`);
		return createHash("sha256").update(binary.bytes).digest("hex");
	}

	/**
	 * The pinned executable's bytes and digest, extracted from one read of the cached archive checked against the pin,
	 * so a cached file changed after the cache's own check never reaches the caller.
	 */
	async member(tool: ToolPin, platform: string): Promise<{ bytes: Buffer; digest: string }> {
		const pin = this.#pin(tool, platform);
		const entry = dirname(await this.materialise(tool, platform));
		let archive: Buffer | undefined;
		try {
			archive = (await this.#read(join(entry, "archive"), archiveLimit))?.bytes;
		} catch (cause) {
			throw new ToolCacheError("toolFailed", `Could not read the cached archive of ${tool.name}`, { cause });
		}
		if (archive === undefined)
			throw new ToolCacheError("invalidOutput", `The cached archive of ${tool.name} changed after its check`);
		if (createHash("sha256").update(archive).digest("hex") !== pin.sha256)
			throw new ToolCacheError("invalidOutput", `The cached archive of ${tool.name} changed after its check`);
		const bytes = pin.binary === undefined ? archive : this.#extract(archive, pin.binary);
		if (bytes.length > binaryLimit) throw new ToolCacheError("outputTooLarge", "Tool binary exceeds 96 MiB");
		return { bytes, digest: createHash("sha256").update(bytes).digest("hex") };
	}

	/** Returns a verified executable, repairing a missing or swapped entry from the pinned download. */
	async materialise(tool: ToolPin, platform: string): Promise<string> {
		const pin = this.#pin(tool, platform);
		const cached = await this.#cached(pin.directory, pin.sha256, pin.binary);
		if (cached) return cached;
		await mkdir(dirname(pin.directory), { recursive: true });
		const temporary = await this.#scratch.directory(dirname(pin.directory), "fetch");
		try {
			const name = `entry-${crypto.randomUUID()}`;
			const staged = join(temporary, name);
			await mkdir(staged);
			const archive = join(staged, "archive");
			await this.#fetchPin(pin, archive);
			const bytes = (await this.#read(archive, archiveLimit))?.bytes;
			if (bytes === undefined)
				throw new ToolCacheError("invalidOutput", "Downloaded tool is not a regular file within 128 MiB");
			const binary = pin.binary === undefined ? bytes : this.#extract(bytes, pin.binary);
			if (binary.length > binaryLimit) throw new ToolCacheError("outputTooLarge", "Tool binary exceeds 96 MiB");
			await writeFile(join(staged, "binary"), binary, { mode: 0o755, flag: "wx" });
			await chmod(join(staged, "binary"), 0o755);
			const receipt: ToolBinaryReceipt = {
				format_version: 1,
				archive: pin.sha256,
				binary: createHash("sha256").update(binary).digest("hex"),
			};
			await writeFile(join(staged, "receipt.json"), JSON.stringify(receipt), { flag: "wx" });
			const winner = await this.#cached(pin.directory, pin.sha256, pin.binary);
			if (winner) return winner;
			const entry = join(pin.directory, name);
			await this.#publish(temporary, staged, pin.directory, entry);
			if (!(await this.#verified(entry, pin.sha256, pin.binary)))
				throw new ToolCacheError("invalidOutput", "Materialised tool failed verification");
			return join(entry, "binary");
		} catch (cause) {
			if (cause instanceof ToolCacheError) throw cause;
			throw new ToolCacheError(
				"toolFailed",
				`Could not materialise ${tool.name}: ${cause instanceof Error ? cause.message : String(cause)}`,
				{ cause },
			);
		} finally {
			await rm(temporary, { recursive: true, force: true });
		}
	}

	// The pin directory first appears already holding its entry, so no reader sees it empty.
	async #publish(temporary: string, staged: string, directory: string, entry: string): Promise<void> {
		try {
			await lstat(directory);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
			try {
				await rename(temporary, directory);
				return;
			} catch (cause) {
				if (!["ENOTEMPTY", "EEXIST"].includes((cause as NodeJS.ErrnoException).code ?? "")) throw cause;
			}
		}
		await rename(staged, entry);
	}

	async #cached(directory: string, archive: string, wanted?: string): Promise<string | undefined> {
		if (await this.#verified(directory, archive, wanted)) return join(directory, "binary");
		try {
			if (!(await lstat(directory)).isDirectory()) return undefined;
			for (const entry of await readdir(directory, { withFileTypes: true })) {
				if (!entry.isDirectory() || !entry.name.startsWith("entry-")) continue;
				const path = join(directory, entry.name);
				if (await this.#verified(path, archive, wanted)) return join(path, "binary");
			}
		} catch {
			return undefined;
		}
		return undefined;
	}

	async #verified(directory: string, archive: string, wanted?: string): Promise<boolean> {
		try {
			if (!(await lstat(directory)).isDirectory()) return false;
			const read = await this.#read(join(directory, "receipt.json"), 4096);
			if (read === undefined) return false;
			const receipt: unknown = JSON.parse(read.bytes.toString("utf8"));
			if (typeof receipt !== "object" || receipt === null) return false;
			const stored = receipt as Partial<ToolBinaryReceipt>;
			if (stored.format_version !== 1 || stored.archive !== archive || !/^[a-f0-9]{64}$/.test(stored.binary ?? ""))
				return false;
			const bytes = (await this.#read(join(directory, "archive"), archiveLimit))?.bytes;
			if (bytes === undefined) return false;
			if (createHash("sha256").update(bytes).digest("hex") !== archive) return false;
			const extracted = wanted === undefined ? bytes : this.#extract(bytes, wanted);
			if (extracted.length > binaryLimit) return false;
			const expected = createHash("sha256").update(extracted).digest("hex");
			if (stored.binary !== expected) return false;
			const binary = await this.#read(join(directory, "binary"), binaryLimit);
			if (binary === undefined || !(binary.mode & 0o111)) return false;
			return createHash("sha256").update(binary.bytes).digest("hex") === expected;
		} catch {
			return false;
		}
	}

	// Every read of a cache entry's file: its bytes and mode, or nothing when it is not a regular file within `limit`, or
	// its size changed while it was read. The open never blocks, as one on a FIFO would, and the read runs to the size
	// checked on the descriptor, so a short read is completed and a file that grows after the check is refused.
	async #read(path: string, limit: number): Promise<{ bytes: Buffer; mode: number } | undefined> {
		const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
		try {
			const stat = await file.stat();
			if (!stat.isFile() || stat.size > limit) return undefined;
			const bytes = Buffer.alloc(stat.size);
			for (let read = 0; read < stat.size; ) {
				const { bytesRead } = await file.read(bytes, read, stat.size - read, read);
				if (bytesRead === 0) return undefined;
				read += bytesRead;
			}
			if ((await file.read(Buffer.alloc(1), 0, 1, stat.size)).bytesRead !== 0) return undefined;
			return { bytes, mode: stat.mode };
		} finally {
			await file.close();
		}
	}

	// GitHub's public release URLs can fail while its API serves the same asset. The token goes to api.github.com
	// alone, and the pinned SHA-256 decides either way, so a mismatch or an oversized body is refused, not retried.
	async #fetchPin(pin: ToolArtifact & { repository: string; tag: string }, target: string): Promise<void> {
		if (this.#token !== undefined) {
			try {
				return await this.#download(await this.#releaseAsset(pin, this.#token), target, pin.sha256);
			} catch (cause) {
				if (cause instanceof ToolCacheError && cause.code !== "toolFailed") throw cause;
				await rm(target, { force: true });
			}
		}
		await this.#download(await this.#fetch(pin.url, { signal: AbortSignal.timeout(120_000) }), target, pin.sha256);
	}

	async #releaseAsset(pin: { url: string; repository: string; tag: string }, token?: string): Promise<Response> {
		const signal = AbortSignal.timeout(120_000);
		const headers: Record<string, string> = {
			"user-agent": "melian-tool-cache",
			"x-github-api-version": "2022-11-28",
		};
		if (token !== undefined) headers.authorization = `Bearer ${token}`;
		const releases = `https://api.github.com/repos/${pin.repository}/releases`;
		const release = await this.#fetch(`${releases}/tags/${encodeURIComponent(pin.tag)}`, {
			signal,
			headers: { ...headers, accept: "application/vnd.github+json" },
		});
		// GitHub can refuse a cloud session's token while it still serves a public release anonymously.
		if (release.status === 401 && token !== undefined) return this.#releaseAsset(pin);
		if (!release.ok || !release.body)
			throw new ToolCacheError("toolFailed", `Release API failed: HTTP ${release.status}`);
		const chunks: Uint8Array[] = [];
		let size = 0;
		for await (const chunk of release.body) {
			size += chunk.byteLength;
			if (size > metadataLimit) throw new ToolCacheError("toolFailed", "Release metadata exceeds 4 MiB");
			chunks.push(chunk);
		}
		const { assets } = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
			assets: { id?: unknown; browser_download_url?: unknown }[];
		};
		const id = assets.find((asset) => asset.browser_download_url === pin.url)?.id;
		if (!Number.isSafeInteger(id) || (id as number) < 1)
			throw new ToolCacheError("toolFailed", "Release lists no asset at the pinned URL");
		const asset = await this.#fetch(`${releases}/assets/${id}`, {
			signal,
			headers: { ...headers, accept: "application/octet-stream" },
			redirect: "manual",
		});
		const location = asset.headers.get("location");
		return location === null ? asset : this.#fetch(location, { signal });
	}

	async #download(response: Response, target: string, expected: string): Promise<void> {
		if (!response.ok || !response.body)
			throw new ToolCacheError("toolFailed", `Download failed: HTTP ${response.status}`);
		// Nothing is awaited between chunks: Node 22's and 24's undici crashes when a connection closes on a paused body.
		// Chunks are copied into slabs because a body of one-byte chunks costs hundreds of bytes for each one kept.
		const slabs: Buffer[] = [];
		let slab = Buffer.allocUnsafe(slabSize);
		let used = 0;
		const hash = createHash("sha256");
		let size = 0;
		for await (const chunk of response.body) {
			size += chunk.byteLength;
			if (size > archiveLimit) throw new ToolCacheError("outputTooLarge", "Tool archive exceeds 128 MiB");
			hash.update(chunk);
			const view = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
			for (let offset = 0; offset < view.length; ) {
				const copied = view.copy(slab, used, offset);
				offset += copied;
				used += copied;
				if (used === slabSize) {
					slabs.push(slab);
					slab = Buffer.allocUnsafe(slabSize);
					used = 0;
				}
			}
		}
		if (used > 0) slabs.push(slab.subarray(0, used));
		if (hash.digest("hex") !== expected)
			throw new ToolCacheError("invalidOutput", "Tool archive SHA-256 mismatch; nothing extracted");
		await writeFile(target, slabs, { flag: "wx", mode: 0o600 });
	}

	#extract(compressed: Buffer, wanted: string): Buffer {
		const tar = gunzipSync(compressed, { maxOutputLength: expandedLimit });
		let found: Buffer | undefined;
		let ended = false;
		for (let offset = 0; offset + 512 <= tar.length; ) {
			const header = tar.subarray(offset, offset + 512);
			if (header.every((byte) => byte === 0)) {
				ended = true;
				break;
			}
			const string = (start: number, length: number) =>
				header
					.subarray(start, start + length)
					.toString("utf8")
					.split("\0")[0]!;
			for (const [start, length] of [
				[0, 100],
				[345, 155],
			]) {
				const field = header.subarray(start, start + length);
				const end = field.indexOf(0);
				if (end >= 0 && field.subarray(end).some((byte) => byte !== 0))
					throw new ToolCacheError("invalidOutput", "Embedded NUL in tar name");
			}
			const name = [string(345, 155), string(0, 100)].filter(Boolean).join("/");
			const kind = string(156, 1);
			const sizeText = string(124, 12).trim();
			const checksum = Number.parseInt(string(148, 8).trim(), 8);
			const sum = header.reduce((total, byte, index) => total + (index >= 148 && index < 156 ? 32 : byte), 0);
			if (checksum !== sum || !/^[0-7]+$/.test(sizeText))
				throw new ToolCacheError("invalidOutput", "Invalid tar header");
			const size = Number.parseInt(sizeText, 8);
			if (
				/^[\\/]/.test(name) ||
				name.includes("\\") ||
				name.split("/").includes("..") ||
				!["", "0", "5"].includes(kind)
			)
				throw new ToolCacheError("invalidOutput", `Unsafe tar entry: ${name}`);
			if (!Number.isSafeInteger(size) || size > expandedLimit || offset + 512 + size > tar.length)
				throw new ToolCacheError("invalidOutput", "Truncated tar entry");
			if (name === wanted) {
				if (found || kind === "5" || size > binaryLimit)
					throw new ToolCacheError("invalidOutput", "Invalid or duplicate binary entry");
				found = tar.subarray(offset + 512, offset + 512 + size);
			}
			offset += 512 + Math.ceil(size / 512) * 512;
		}
		if (!found || !ended) throw new ToolCacheError("invalidOutput", "Pinned binary absent or tar archive incomplete");
		return found;
	}
}
