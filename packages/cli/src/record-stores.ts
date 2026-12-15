import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { DirectoryRecordStore, type RecordEnvelope, RecordError, reviewPayloads } from "@melian-agent/core";
import { GitRecordStore } from "@melian-agent/state-git";
import type { Io } from "./commands.ts";
import { CliError, fromCheckout, git, stateDirectory } from "./repository.ts";

/** What a record store holds of one changeset, and the `melian/state` commit it was read at, `null` for a directory. */
export type ReadRecords = { readonly commit: string | null; readonly records: RecordEnvelope[] };

/**
 * Reads one changeset's records from `store`: `dir:<path>`, resolved against the working directory, or
 * `git:<remote>`, which reads `melian/state` from that remote of the clone at `repoRoot` and never pushes.
 */
export async function readRecords(io: Io, repoRoot: string, changeset: string, store: string): Promise<ReadRecords> {
	if (store.startsWith("git:")) return fromGit(io, repoRoot, changeset, store.slice("git:".length));
	return { commit: null, records: await fromDirectory(resolve(io.cwd, store.slice("dir:".length)), changeset) };
}

async function fromDirectory(path: string, changeset: string): Promise<RecordEnvelope[]> {
	if (!existsSync(path)) throw new CliError(`no record store at ${path}`);
	const store = await DirectoryRecordStore.open(path, reviewPayloads);
	try {
		return await store.list(changeset);
	} finally {
		await store.close();
	}
}

// Reads `melian/state` from the clone's remote into the store's own repository. A missing branch is an empty store; any
// other failure fails the command, since an unread store would owe everything without saying why.
async function fromGit(io: Io, repoRoot: string, changeset: string, remote: string): Promise<ReadRecords> {
	// The name is the caller's text, so it follows `--` and git never reads it as an option.
	const url = await git(repoRoot, ["remote", "get-url", "--", remote]);
	let store: GitRecordStore | undefined;
	try {
		store = await GitRecordStore.open({
			directory: await stateDirectory(repoRoot, io.env),
			remote: fromCheckout(repoRoot, url),
			payloads: reviewPayloads,
		});
		return await store.read(changeset);
	} catch (error) {
		// A store's message can quote git's own words, which a public log must not carry.
		if (error instanceof RecordError)
			throw new CliError(`melian/state could not be read from ${remote} (${error.code})`);
		throw error;
	} finally {
		await store?.close();
	}
}
