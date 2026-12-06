import { createHash } from "node:crypto";
import { chmod, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ProbeError } from "./probe.ts";

/** Where a probe's pinned tools come from: Melian's verified tool cache, or a test's own. */
export interface ProbeToolSource {
	/** Whether the source pins a tool by this name, as Melian's manifest decides. */
	has(name: string): boolean;
	/** The pinned executable's bytes and digest, read from what the cache verified; see `ToolCache.member`. */
	member(name: string): Promise<{ bytes: Buffer; digest: string }>;
}

/** A pinned tool a probe may run, by its manifest name and the SHA-256 of the executable the review provisioned. */
export type ProbeTool = {
	name: string;
	digest: string;
};

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/**
 * The pinned tools a review lets its probes run, each with the digest it had when the review provisioned it. A probe
 * copies each one into its scratch with {@link ProbeTools.copy}, which reads it again and refuses one that changed.
 */
export class ProbeTools {
	/** Sorted by name, one entry per name. */
	readonly tools: readonly ProbeTool[];
	readonly #source: ProbeToolSource;

	private constructor(tools: readonly ProbeTool[], source: ProbeToolSource) {
		this.tools = tools;
		this.#source = source;
	}

	/** Reads each named tool once from `source` and records its digest. Throws whatever the source throws. */
	static async provision(names: readonly string[], source: ProbeToolSource): Promise<ProbeTools> {
		const tools: ProbeTool[] = [];
		for (const name of [...new Set(names)].sort())
			tools.push({ name, digest: sha256((await source.member(name)).bytes) });
		return new ProbeTools(tools, source);
	}

	/** The tools a review already provisioned, such as those a stored probing environment records, read from `source`. */
	static of(tools: readonly ProbeTool[], source: ProbeToolSource): ProbeTools {
		return new ProbeTools(
			[...tools].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
			source,
		);
	}

	/**
	 * Writes each tool into `directory`, read-only, from a fresh read of its source. Throws {@link ProbeError}
	 * `toolUnverified` when a tool cannot be read, or its bytes no longer hash to the digest the review recorded.
	 */
	async copy(directory: string): Promise<void> {
		for (const tool of this.tools) {
			let bytes: Buffer;
			try {
				({ bytes } = await this.#source.member(tool.name));
			} catch (cause) {
				throw new ProbeError(
					"toolUnverified",
					`the pinned tool ${tool.name} could not be read again: ${cause instanceof Error ? cause.message : String(cause)}`,
					{ cause },
				);
			}
			if (sha256(bytes) !== tool.digest)
				throw new ProbeError(
					"toolUnverified",
					`the pinned tool ${tool.name} no longer matches the digest the review recorded when it provisioned it`,
				);
			const target = join(directory, tool.name);
			await writeFile(target, bytes, { mode: 0o555, flag: "wx" });
			await chmod(target, 0o555);
		}
	}
}
