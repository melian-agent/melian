import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { DirectoryRecordStore, type RecordEnvelope, RecordError, reviewPayloads } from "@melian-agent/core";
import { parseGitHubRemote } from "@melian-agent/github";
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
	await sameRepository(repoRoot, remote, url);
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

// Refuses a remote whose URL names another GitHub repository than `origin`'s, such as a fork's or a mirror's: the
// policy that says whose records count is the clone's own, and another repository's writers are not the ones it
// trusts. A URL that names no GitHub repository, such as a path, says nothing either way.
async function sameRepository(repoRoot: string, remote: string, url: string): Promise<void> {
	const origin = await git(repoRoot, ["remote", "get-url", "--", "origin"]).catch(() => undefined);
	const named = (each: string) => {
		try {
			const { owner, repo } = parseGitHubRemote(each);
			return `${owner}/${repo}`;
		} catch {
			return undefined;
		}
	};
	const theirs = named(url);
	const ours = origin === undefined ? undefined : named(origin);
	if (theirs !== undefined && ours !== undefined && theirs.toLowerCase() !== ours.toLowerCase())
		throw new CliError(
			`the remote ${remote} names ${theirs}, and origin names ${ours}; Melian reads melian/state only from the repository whose policy decides whose records count`,
		);
}
