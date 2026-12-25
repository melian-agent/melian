import type { WriterTrust } from "./checks.ts";
import type { DockerAdapter, DockerRefusal } from "./docker-workspace.ts";
import type { SandboxAdapter } from "./sandbox-workspace.ts";
import { headRefusal, type WorkspaceRecipe } from "./workspace.ts";

/** What `--workspace` names on Linux. */
export type LinuxRoute = "docker" | "sandbox";

/** The adapter one open of a head's workspace uses, or why it uses none. */
export type WorkspaceChoice =
	| { readonly route: "docker"; readonly adapter: DockerAdapter }
	| {
			readonly route: "sandbox";
			readonly adapter: SandboxAdapter;
			/** Why Docker on gVisor was unavailable, when the head fell back rather than the caller naming this route. */
			readonly fallback?: DockerRefusal;
	  }
	| {
			readonly route: "none";
			/** Why Docker on gVisor is unavailable, when it was asked. */
			readonly docker?: DockerRefusal;
			/** Why the host does not trust the head, when that kept it from sandbox-runtime. */
			readonly untrusted?: string;
			/** Why sandbox-runtime could not be set up, as its error says it. */
			readonly sandbox?: string;
	  };

export interface LinuxAdapterOptions {
	readonly recipe: WorkspaceRecipe;
	readonly writer: WriterTrust;
	/** The base policy's `trust.writers`. */
	readonly trustWriters: boolean;
	/** Called unless sandbox-runtime is named. */
	readonly docker: () => Promise<DockerAdapter>;
	/** Called only when a trusted head opens under it, for an adapter of its own, since each serves one workspace. */
	readonly sandbox: () => Promise<SandboxAdapter>;
	/** Without one, a trusted head falls back from Docker to sandbox-runtime. */
	readonly named?: LinuxRoute;
}

/**
 * Asks a Linux host which adapter one open of a head's workspace uses, which runs Docker's kernel check. Docker on
 * gVisor opens for every head. sandbox-runtime opens for a trusted head alone, where Docker refuses or the caller named
 * it. Call it again for each open, so no open rests on an earlier answer. Rejects when the host fails before Docker
 * accepts or refuses, and nothing opens.
 */
export async function chooseLinuxAdapter(options: LinuxAdapterOptions): Promise<WorkspaceChoice> {
	const { recipe, named } = options;
	let refusal: DockerRefusal | undefined;
	if (named !== "sandbox") {
		const adapter = await options.docker();
		refusal = await adapter.refusal(recipe);
		if (refusal === undefined) return { route: "docker", adapter };
		if (named === "docker") return { route: "none", docker: refusal };
	}
	const docker = refusal === undefined ? {} : { docker: refusal };
	const untrusted = headRefusal(options.writer, options.trustWriters);
	if (untrusted !== undefined) return { route: "none", ...docker, untrusted };
	try {
		const adapter = await options.sandbox();
		return { route: "sandbox", adapter, ...(refusal === undefined ? {} : { fallback: refusal }) };
	} catch (error) {
		return { route: "none", ...docker, sandbox: error instanceof Error ? error.message : String(error) };
	}
}
