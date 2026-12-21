import type { Readable } from "node:stream";
import { visibleText } from "@melian-agent/core";
import { type AdapterCommand, type AdapterExit, WorkspaceError, workspaceLimits } from "./workspace.ts";

/** What one call to a container tool returned. */
export interface ToolResult {
	readonly code: number;
	readonly stdout: string;
	readonly stderr: string;
}

/** A started client of a container tool, as much of a child process as an adapter reads. */
export interface ToolProcess {
	readonly stdout: Readable | null;
	readonly stderr: Readable | null;
	once(event: "close", listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
	once(event: "error", listener: (error: Error) => void): unknown;
}

/** How one adapter ends what a command runs in, by name, with its own tool's words. */
export interface ContainerEnding {
	/** What the command runs in, as messages name it: `machine` or `container`. */
	readonly noun: string;
	/** Sends one kill, or removes what is left once the client has exited. */
	readonly kill: (what: "kill" | "delete") => Promise<ToolResult>;
	/** Whether a call found nothing left to end, which is what ending wants. */
	readonly gone: (result: ToolResult) => boolean;
	/** How long the client may take to exit after a kill before the next one. */
	readonly grace: number;
	/** How many kills are sent before the ending says the command did not stop. */
	readonly kills: number;
	/** The most bytes of the tool's own text kept from a command that never started. */
	readonly launchText: number;
	/** The tool's name in the message of a client that did not start. */
	readonly tool: string;
}

// One command's container. Output before the marker's line is the tool's own; after it, the command's.
export class ContainerCommand implements AdapterCommand {
	readonly #name: string;
	readonly #exit: Promise<AdapterExit>;
	readonly #closed: Promise<boolean>;
	readonly #ending: ContainerEnding;
	readonly #process: ToolProcess;
	#ended: Promise<void> | undefined;

	constructor(
		process: ToolProcess,
		options: { name: string; marker: string; output: (chunk: Buffer) => void; ending: ContainerEnding },
	) {
		this.#name = options.name;
		this.#ending = options.ending;
		this.#process = process;
		const { launchText } = options.ending;
		const expected = Buffer.from(`${options.marker}\n`);
		let head = Buffer.alloc(0);
		let started = false;
		let early: Buffer[] = [];
		let launch = Buffer.alloc(0);
		const keep = (chunk: Buffer) => {
			launch = Buffer.concat([launch, chunk]).subarray(0, launchText);
		};
		process.stdout?.on("data", (chunk: Buffer) => {
			if (started) return options.output(chunk);
			head = Buffer.concat([head, chunk]);
			if (head.length < expected.length && expected.subarray(0, head.length).equals(head)) return;
			if (head.subarray(0, expected.length).equals(expected)) {
				started = true;
				for (const each of early) options.output(each);
				early = [];
				const rest = head.subarray(expected.length);
				if (rest.length > 0) options.output(rest);
				return;
			}
			keep(head);
			head = Buffer.alloc(0);
		});
		// The command's standard error can arrive before its standard output's marker, so it waits for the marker.
		process.stderr?.on("data", (chunk: Buffer) => {
			if (started) return options.output(chunk);
			// Past the largest output limit a workspace takes, the workspace cuts the output anyway.
			if (early.reduce((sum, each) => sum + each.length, 0) <= workspaceLimits.output.max) early.push(chunk);
		});
		this.#exit = new Promise<AdapterExit>((resolve, reject) => {
			process.once("error", (error) =>
				reject(
					new WorkspaceError(
						"unavailable",
						`the ${options.ending.tool} did not start: ${visibleText(error.message)}`,
					),
				),
			);
			process.once("close", (code, signal) => {
				if (started) return resolve({ exitCode: code, signal });
				// The tool, its daemon or the image's shell wrote this, and a terminal or a log prints the error.
				const text = visibleText(
					Buffer.concat([launch, head, ...early])
						.subarray(0, launchText)
						.toString("utf8")
						.trim(),
				);
				reject(new WorkspaceError("unavailable", `the command never started${text === "" ? "" : `: ${text}`}`));
			});
		});
		this.#closed = this.#exit.then(
			() => true,
			() => true,
		);
	}

	wait(): Promise<AdapterExit> {
		return this.#exit;
	}

	end(): Promise<void> {
		this.#ended ??= this.#end();
		return this.#ended;
	}

	// A kill sent before the tool has made the container finds nothing, and the container then starts, so Melian kills
	// again until the client exits, which it does once its container is gone.
	async #end(): Promise<void> {
		const { noun, kill, gone, grace, kills } = this.#ending;
		let failure = "";
		for (let attempt = 0; attempt < kills; attempt++) {
			const killed = await kill("kill");
			if (!gone(killed)) failure = visibleText(killed.stderr.trim());
			const exited = await Promise.race([
				this.#closed,
				new Promise<false>((resolve) => setTimeout(() => resolve(false), grace).unref()),
			]);
			if (exited) {
				const deleted = await kill("delete");
				if (!gone(deleted))
					throw new Error(`the ${noun} ${this.#name} could not be deleted: ${visibleText(deleted.stderr.trim())}`);
				return;
			}
		}
		this.#process.stdout?.destroy();
		this.#process.stderr?.destroy();
		throw new Error(
			`the ${noun} ${this.#name} did not stop after ${kills} kills${failure === "" ? "" : `: ${failure}`}`,
		);
	}
}
