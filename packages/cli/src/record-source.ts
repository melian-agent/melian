import { existsSync } from "node:fs";
import { resolve } from "node:path";
import {
	type Changeset,
	DirectoryRecordStore,
	type RecordEnvelope,
	RecordError,
	reviewPayloads,
} from "@melian-agent/core";
import { GitHubError, parseGitHubRemote } from "@melian-agent/github";
import { GitRecordStore } from "@melian-agent/state-git";
import { CliError, fromCheckout, git, stateDirectory } from "./repository.ts";

/** A record store a command reads, as `--records` or `--owed-from` named it, and the records read from it. */
export interface StoreRead {
	/** The `melian/state` commit a `git:` store was read at, or `null` for a `dir:` store or a missing branch. */
	readonly commit: string | null;
	readonly records: RecordEnvelope[];
}

/**
 * A record store named `git:<remote>` or `dir:<path>`, opened to be read. Its `name` is how a plan names it: a `git:`
 * store by the GitHub repository its remote resolves to, `github:<owner>/<name>` lower-cased, so two spellings of one
 * remote name one store and no credential in a URL reaches the plan; a `dir:` store by its path, resolved against the
 * working directory. `name` is `undefined` for a `git:` remote that names no GitHub repository, which no plan can name.
 */
export class RecordSource {
	readonly name: string | undefined;
	readonly #text: string;
	readonly #location: { readonly kind: "git"; readonly url: string } | { readonly kind: "dir"; readonly path: string };

	private constructor(
		text: string,
		name: string | undefined,
		location: { readonly kind: "git"; readonly url: string } | { readonly kind: "dir"; readonly path: string },
	) {
		this.#text = text;
		this.name = name;
		this.#location = location;
	}

	/** The store `text` names, `git:<remote>` of the clone at `repoRoot` or `dir:<path>` against `cwd`. */
	static async resolve(text: string, repoRoot: string, cwd: string): Promise<RecordSource> {
		if (!text.startsWith("git:")) {
			const path = resolve(cwd, text.slice("dir:".length));
			return new RecordSource(text, `dir:${path}`, { kind: "dir", path });
		}
		// The name is the caller's text, so it follows `--` and git never reads it as an option.
		const url = await git(repoRoot, ["remote", "get-url", "--", text.slice("git:".length)]);
		let name: string | undefined;
		try {
			const { owner, repo } = parseGitHubRemote(url);
			name = `github:${owner}/${repo}`.toLowerCase();
		} catch (error) {
			if (!(error instanceof GitHubError)) throw error;
		}
		return new RecordSource(text, name, { kind: "git", url: fromCheckout(repoRoot, url) });
	}

	get kind(): "git" | "dir" {
		return this.#location.kind;
	}

	/**
	 * The records of `changeset`: a `git:` store's at its tip, or at `at`, which must be the tip or an ancestor of it;
	 * a `dir:` store's as it holds them now. A missing `git:` branch is an empty store; any other failure fails the
	 * command, since an unread store would owe everything without saying why.
	 */
	async read(changeset: Changeset, env: NodeJS.ProcessEnv, at?: string): Promise<StoreRead> {
		const location = this.#location;
		if (location.kind === "dir") {
			if (!existsSync(location.path)) throw new CliError(`no record store at ${location.path}`);
			const store = await DirectoryRecordStore.open(location.path, reviewPayloads);
			try {
				return { commit: null, records: await store.list(changeset.id) };
			} finally {
				await store.close();
			}
		}
		let store: GitRecordStore | undefined;
		try {
			store = await GitRecordStore.open({
				directory: await stateDirectory(changeset.repoRoot, env),
				remote: location.url,
				payloads: reviewPayloads,
			});
			return at === undefined ? await store.read(changeset.id) : await store.readAt(changeset.id, at);
		} catch (error) {
			// A store's message can quote git's own words, which a public log must not carry.
			if (error instanceof RecordError)
				throw new CliError(
					`melian/state could not be read from ${this.#text.slice("git:".length)} (${error.code})`,
				);
			throw error;
		} finally {
			await store?.close();
		}
	}
}
