import { execFile } from "node:child_process";
import { posix } from "node:path";
import { ProcessTable, stopTree } from "@melian-agent/core";
import type { ToolResult } from "./container-workspace.ts";

/**
 * Why Docker's daemon offers no `runsc` that Melian can run, one closed code each: no `runsc` runtime, an entry that
 * names no binary, such as a containerd shim, an entry whose path is not absolute, and a binary that printed no
 * release. The codes are the ones the Docker decision names for the fourth availability condition.
 */
export const runscCauses = ["runsc-missing", "runsc-no-path", "runsc-relative-path", "runsc-no-release"] as const;

export type RunscCause = (typeof runscCauses)[number];

/** Why no {@link RunscRuntime} was found. */
export interface RunscUnavailable {
	readonly cause: RunscCause;
	readonly reason: string;
}

export interface RunscOptions {
	/** Runs the binary with `args` to completion, with no variable of the reviewer's. */
	readonly call?: (tool: string, args: readonly string[], timeout: number) => Promise<ToolResult>;
	readonly timeout?: number;
}

const callTimeout = 30_000;

// TypeScript's `private` does not survive compilation, so the constructor also asks for this module's own token.
const minted = Symbol("RunscRuntime.find");

// `execFile` looks a name with no slash up on PATH, so only an absolute path reaches it, and with an empty environment.
// A NUL in the path makes `execFile` throw before it starts anything, which reads as a binary that answered nothing.
// At the deadline the binary and every program below it are stopped by recorded pid, and a run past it names no release.
function called(tool: string, args: readonly string[], timeout: number): Promise<ToolResult> {
	return new Promise((resolve) => {
		let expired = false;
		const settle = (result: ToolResult) => {
			clearTimeout(deadline);
			resolve(result);
		};
		let deadline: ReturnType<typeof setTimeout> | undefined;
		try {
			const child = execFile(tool, args, { env: {}, maxBuffer: 65_536 }, (error, stdout, stderr) => {
				// Destroying the pipes closes the child as if it ended, so a callback after the deadline is no answer.
				if (!expired) settle({ code: error === null ? 0 : 1, stdout, stderr });
			});
			deadline = setTimeout(() => {
				expired = true;
				// Until Node reaps the binary, which sets exitCode or signalCode, its pid can be no other process's.
				const stopping =
					child.pid === undefined || child.exitCode !== null || child.signalCode !== null
						? undefined
						: stopTree(child.pid, new ProcessTable());
				child.kill();
				child.stdout?.destroy();
				child.stderr?.destroy();
				const late = { code: 1, stdout: "", stderr: `no answer within ${timeout} ms` };
				void (stopping ?? Promise.resolve()).then(
					() => settle(late),
					() => settle(late),
				);
			}, timeout);
		} catch (error) {
			settle({ code: 1, stdout: "", stderr: error instanceof Error ? error.message : String(error) });
		}
	});
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The `runsc` binary Docker's daemon names for its `runsc` runtime, and the release it printed. The path and the release
 * come out of this one object, which only {@link RunscRuntime.find} builds, so no caller can take the path without the
 * check. Nothing calls it yet: the Docker adapter of issue #836 will.
 */
export class RunscRuntime {
	/** The entry's path, byte for byte as the daemon reported it. */
	readonly path: string;
	/** What `runsc --version` printed after `runsc version `. */
	readonly release: string;

	private constructor(token: symbol, path: string, release: string) {
		if (token !== minted) throw new TypeError("a RunscRuntime comes only from RunscRuntime.find");
		this.path = path;
		this.release = release;
	}

	/**
	 * Reads the `runsc` entry from `docker info`'s JSON and runs `<path> --version` with an empty environment. The path
	 * must be absolute, as `path.posix.isAbsolute` decides: a bare name is one the daemon looks up on its own PATH, and
	 * running it here would look it up on the reviewer's. The path runs as given, so the kernel resolves `..` and links
	 * as it does when the daemon runs it.
	 */
	static async find(info: unknown, options: RunscOptions = {}): Promise<RunscRuntime | RunscUnavailable> {
		const runtimes = isRecord(info) ? info.Runtimes : undefined;
		const entry = isRecord(runtimes) ? runtimes.runsc : undefined;
		if (!isRecord(entry)) return { cause: "runsc-missing", reason: "Docker's daemon lists no runsc runtime" };
		const path = entry.path;
		if (typeof path !== "string") {
			const shim =
				typeof entry.runtimeType === "string" ? `, only the runtimeType ${JSON.stringify(entry.runtimeType)}` : "";
			return { cause: "runsc-no-path", reason: `Docker's runsc runtime names no path${shim}` };
		}
		if (!posix.isAbsolute(path))
			return {
				cause: "runsc-relative-path",
				reason: `Docker's runsc runtime names ${JSON.stringify(path)}, not an absolute path`,
			};
		const result = await (options.call ?? called)(path, ["--version"], options.timeout ?? callTimeout);
		const release = /^runsc version ([\x21-\x7e]{1,128})$/.exec(result.stdout.split("\n")[0] ?? "")?.[1];
		if (result.code !== 0 || release === undefined)
			return { cause: "runsc-no-release", reason: `${JSON.stringify(path)} --version did not name a release` };
		return new RunscRuntime(minted, path, release);
	}
}
