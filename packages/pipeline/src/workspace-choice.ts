import type { WriterTrust } from "./checks.ts";
import type { DockerAdapter, DockerRefusal } from "./docker-workspace.ts";
import type { SandboxAdapter } from "./sandbox-workspace.ts";
import { headRefusal, type WorkspaceRecipe } from "./workspace.ts";

/** What `--workspace` names on Linux. */
export type LinuxRoute = "docker" | "sandbox";

/** The adapter one head's workspace opens under, or why it opens under none. */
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
	  };

export interface LinuxAdaptersOptions {
	readonly recipe: WorkspaceRecipe;
	/** Called unless sandbox-runtime is named. */
	readonly docker: () => Promise<DockerAdapter>;
	/** Called only when a trusted head would open under it. */
	readonly sandbox: () => Promise<SandboxAdapter>;
	/** Without one, a trusted head falls back from Docker to sandbox-runtime. */
	readonly named?: LinuxRoute;
}

type Answer =
	| { readonly docker: DockerAdapter }
	| { readonly sandbox: SandboxAdapter; readonly refusal?: DockerRefusal }
	| { readonly refusal: DockerRefusal };

/**
 * What a Linux host answered about its workspace adapters for one recipe. Docker on gVisor opens for every head.
 * sandbox-runtime opens for a trusted head alone, where Docker is unavailable or the caller named it.
 */
export class LinuxAdapters {
	readonly #answer: Answer;

	private constructor(answer: Answer) {
		this.#answer = answer;
	}

	/** Asks the host, which runs Docker's kernel check. Rejects when the host cannot answer, so nothing opens. */
	static async ask({ recipe, docker, sandbox, named }: LinuxAdaptersOptions): Promise<LinuxAdapters> {
		if (named === "sandbox") return new LinuxAdapters({ sandbox: await sandbox() });
		const adapter = await docker();
		const refusal = await adapter.refusal(recipe);
		if (refusal === undefined) return new LinuxAdapters({ docker: adapter });
		return new LinuxAdapters(named === "docker" ? { refusal } : { sandbox: await sandbox(), refusal });
	}

	/** `trustWriters` is the base policy's `trust.writers`. */
	choose(head: { readonly writer: WriterTrust; readonly trustWriters: boolean }): WorkspaceChoice {
		const answer = this.#answer;
		if ("docker" in answer) return { route: "docker", adapter: answer.docker };
		const { refusal } = answer;
		const untrusted = headRefusal(head.writer, head.trustWriters);
		if ("sandbox" in answer && untrusted === undefined)
			return { route: "sandbox", adapter: answer.sandbox, ...(refusal === undefined ? {} : { fallback: refusal }) };
		return {
			route: "none",
			...(refusal === undefined ? {} : { docker: refusal }),
			...(untrusted === undefined ? {} : { untrusted }),
		};
	}
}
