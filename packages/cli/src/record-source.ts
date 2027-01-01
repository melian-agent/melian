import { existsSync } from "node:fs";
import { resolve } from "node:path";
import {
	type Changeset,
	canonicalJson,
	DirectoryRecordStore,
	type RecordEnvelope,
	RecordError,
	reviewPayloads,
	visibleText,
} from "@melian-agent/core";
import { GitHubError, parseGitHubRemote } from "@melian-agent/github";
import { GitRecordStore } from "@melian-agent/state-git";
import { CliError, fromCheckout, git, stateDirectory } from "./repository.ts";
import { gitHubFor, parseTarget } from "./target.ts";

// A `git:` store's commit was asked for after records of the changeset landed on the branch's tip, or left it, as a
// disposal removes them.
export class StaleRead extends Error {
	readonly commit: string;
	readonly landed: number;
	readonly left: number;

	constructor(commit: string, landed: number, left = 0) {
		const [count, moved] = landed > 0 ? [landed, "landed on"] : [left, "left"];
		super(`${count} ${count === 1 ? "record" : "records"} of the changeset ${moved} melian/state after ${commit}`);
		this.commit = commit;
		this.landed = landed;
		this.left = left;
	}
}

// A `git:` store's commit was asked for once it was no longer the branch's tip or an ancestor of it.
export class OffBranchRead extends CliError {}

/** A record store a command reads, as `--records` or `--owed-from` named it, and the records read from it. */
export interface StoreRead {
	/** The `melian/state` commit a `git:` store was read at, or `null` for a `dir:` store or a missing branch. */
	readonly commit: string | null;
	readonly records: RecordEnvelope[];
}

// The repository a pull request is in and the one its head is in, as the provider's answer names them.
interface PullRequestRepositories {
	readonly repository: { readonly owner: string; readonly name: string };
	readonly head?: { readonly owner: string; readonly name: string } | undefined;
}

// The GitHub repository records were read from, and the pull request of it they are of, when the target names one.
export type RecordsRead = { readonly repository: string; readonly pullRequest?: number };

// Git reads the two joined spellings as ssh. A file on this host is the caller's own.
const authenticatedStarts = ["https://", "ssh://", "git+ssh://", "ssh+git://", "file://"];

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

	// The store `text` names, as a review reads its owed files from it. A range reads a `dir:` store alone, and a pull
	// request the store `RecordSource.ofPullRequest` gives.
	static async owedBy(
		text: string,
		review: { readonly kind: "range" } | ({ readonly kind: "pullRequest" } & PullRequestRepositories),
		repoRoot: string,
		cwd: string,
	): Promise<RecordSource> {
		if (review.kind === "pullRequest") return RecordSource.ofPullRequest(text, review, "--owed-from", repoRoot, cwd);
		if (text.startsWith("git:"))
			throw new CliError(
				"a range reads its owed files from a dir: store alone; a git store holds a pull request's records",
			);
		return RecordSource.resolve(text, repoRoot, cwd);
	}

	// The store `--records` names, for a command that reads the records of `argument`, a pull request or a range, and whose
	// records they are. The clone's `origin` decides which repository "#N" is in, so an answer names it and says no more.
	static async ofTarget(
		text: string,
		argument: string,
		io: { readonly cwd: string; readonly env: NodeJS.ProcessEnv },
		repoRoot: string,
	): Promise<{ readonly store: RecordSource; readonly read?: RecordsRead }> {
		const target = parseTarget(argument);
		if (target.kind === "pullRequest") {
			// The fetched refs do not say which repository the head came from, so the provider is asked.
			const { repository, head } = await (await gitHubFor(io.cwd, io.env)).pullRequest(target.number);
			const repositories = { repository, head: head.repository };
			return {
				store: await RecordSource.ofPullRequest(text, repositories, "--records", repoRoot, io.cwd),
				read: {
					repository: `${repository.owner}/${repository.name}`.toLowerCase(),
					pullRequest: target.number,
				},
			};
		}
		const store = await RecordSource.resolve(text, repoRoot, io.cwd);
		// Over a transport such as http:// anyone could have answered, so the remote's address says nothing of whose records these are.
		if (store.kind !== "git" || store.name === undefined || store.unauthenticated() !== undefined) return { store };
		return { store, read: { repository: store.name.slice("github:".length) } };
	}

	// The store `text` names, given by the option `flag`, for reading a pull request's records. Its head must sit in the
	// pull request's own repository, since a fork's records count only when a trusted host signed them and Melian checks no
	// signature yet, and a `git:` store must be that repository's, by `RecordSource.ofRepository`.
	static async ofPullRequest(
		text: string,
		{ repository, head }: PullRequestRepositories,
		flag: string,
		repoRoot: string,
		cwd: string,
	): Promise<RecordSource> {
		const reads = `${flag} reads a pull request whose head is in its own repository`;
		if (head === undefined) throw new CliError(`${reads}, and the provider names no repository for this head`);
		if (`${head.owner}/${head.name}`.toLowerCase() !== `${repository.owner}/${repository.name}`.toLowerCase())
			throw new CliError(`${reads}, and this head is in ${head.owner}/${head.name}`);
		return RecordSource.ofRepository(text, repository, `${flag} ${text}`, repoRoot, cwd);
	}

	// The store `text` names, refused unless it is a `dir:` store or `repository`'s own, by the URL git resolves, over a
	// transport that authenticates its server. `repository` is what the provider answers for the repository the clone's
	// `origin` names, so a store named by `origin` differs from it only once that repository was renamed or moved. A
	// refusal calls the store `label`.
	static async ofRepository(
		text: string,
		repository: { readonly owner: string; readonly name: string },
		label: string,
		repoRoot: string,
		cwd: string,
	): Promise<RecordSource> {
		const own = `github:${repository.owner}/${repository.name}`.toLowerCase();
		const store = await RecordSource.authenticated(text, label, repoRoot, cwd);
		if (store.kind === "git" && store.name === undefined)
			throw new CliError(
				`${label} names no GitHub repository, so it cannot be the pull request's own repository ${own}`,
			);
		if (store.kind === "git" && store.name !== own)
			throw new CliError(`${label} names ${store.name}, not the pull request's own repository ${own}`);
		return store;
	}

	// The store `text` names, refused when it is a `git:` one whose transport authenticates no server.
	static async authenticated(text: string, label: string, repoRoot: string, cwd: string): Promise<RecordSource> {
		const store = await RecordSource.resolve(text, repoRoot, cwd);
		const scheme = store.unauthenticated();
		if (scheme !== undefined)
			throw new CliError(
				`${label} reads over ${scheme}, which authenticates no server; name an https:// or ssh remote`,
			);
		return store;
	}

	// The `git:` store itself, for a caller that writes to it or reads it more than once, and closes it.
	async open(repoRoot: string, env: NodeJS.ProcessEnv): Promise<GitRecordStore> {
		if (this.#location.kind !== "git") throw new RangeError(`${this.#text} is no git store`);
		return GitRecordStore.open({
			directory: await stateDirectory(repoRoot, env),
			remote: this.#location.url,
			payloads: reviewPayloads,
		});
	}

	// How the URL of a `git:` store's remote starts, such as `http://`, unless it is https or ssh, or a file on this host. Git
	// also fetches over ftp, and through any helper that a URL such as `http::<address>` names, so only those pass.
	unauthenticated(): string | undefined {
		if (this.#location.kind !== "git") return undefined;
		const start = /^[a-z][a-z\d+.-]*:(?:\/\/|:)/i.exec(this.#location.url)?.[0].toLowerCase();
		return start === undefined || authenticatedStarts.includes(start) ? undefined : start;
	}

	get kind(): "git" | "dir" {
		return this.#location.kind;
	}

	// The records of `changeset`: a `git:` store's at its tip, or at `at`, which must be the tip or an ancestor of it;
	// a `dir:` store's as it holds them now. A missing `git:` branch is an empty store; any other failure fails the
	// command, since an unread store would owe everything without saying why.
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
		return this.#withStore(changeset, env, async (store) => {
			if (at === undefined) return await store.read(changeset.id);
			const { tip, ...pinned } = await store.readAtAndTip(changeset.id, at);
			// Step 5 of the rebuild decision: a commit is read only while the tip holds no record of the changeset it lacks,
			// and, since records only leave a branch by disposal or retirement, every record it holds.
			const held = new Set(pinned.records.map((record) => canonicalJson(record)));
			const atTip = new Set(tip.records.map((record) => canonicalJson(record)));
			const landed = [...atTip].filter((record) => !held.has(record)).length;
			const left = [...held].filter((record) => !atTip.has(record)).length;
			if (landed > 0 || left > 0) throw new StaleRead(at, landed, left);
			return pinned;
		});
	}

	// That the records of `argument`, whose changeset is `changeset`, left a `git:` store, and which commit took them off,
	// or `undefined` where none did.
	async archived(argument: string, changeset: Changeset, env: NodeJS.ProcessEnv): Promise<string | undefined> {
		if (this.kind !== "git") return undefined;
		const left = await this.#withStore(changeset, env, (store) => store.left(changeset.id));
		if (left === undefined) return undefined;
		// Git takes a date past year 9999, which `Date` cannot read.
		const on = Number.isNaN(left.at.getTime()) ? "" : ` on ${left.at.toISOString().slice(0, 10)}`;
		return `the records of ${visibleText(argument)} are archived: commit ${left.commit} took them off melian/state${on}, and git keeps them in the commit before it`;
	}

	// The records of `changeset` as a `git:` store's `commit` held them, within the history of `tip`, a commit an earlier
	// read gave, or `undefined` when `commit` is not `tip` or an ancestor of it.
	async readWithin(
		changeset: Changeset,
		env: NodeJS.ProcessEnv,
		commit: string,
		tip: string,
	): Promise<readonly RecordEnvelope[] | undefined> {
		return this.#withStore(changeset, env, async (store) => {
			const { records } = await store.readAt(changeset.id, commit, tip);
			return records;
		}).catch((error: unknown) => {
			if (error instanceof OffBranchRead) return undefined;
			throw error;
		});
	}

	// Adds `records` in one write, which a `git:` store repeats on the new tip when another writer wins the push.
	async add(records: readonly RecordEnvelope[], repoRoot: string, env: NodeJS.ProcessEnv): Promise<void> {
		const location = this.#location;
		const store =
			location.kind === "git"
				? await this.open(repoRoot, env)
				: await DirectoryRecordStore.open(location.path, reviewPayloads);
		try {
			await store.add([...records]);
		} catch (error) {
			// A store's message can quote git's own words, which a public log must not carry.
			if (error instanceof RecordError && location.kind === "git")
				throw new CliError(`melian/state refused or failed the write (${error.code})`);
			throw error;
		} finally {
			await store.close();
		}
	}

	async #withStore<T>(
		changeset: Changeset,
		env: NodeJS.ProcessEnv,
		read: (store: GitRecordStore) => Promise<T>,
	): Promise<T> {
		let store: GitRecordStore | undefined;
		try {
			store = await this.open(changeset.repoRoot, env);
			return await read(store);
		} catch (error) {
			// A store's message can quote git's own words, which a public log must not carry.
			if (error instanceof RecordError) {
				const message = `melian/state could not be read from ${this.#text.slice("git:".length)} (${error.code})`;
				// Only a read at a commit refuses one as off the branch.
				throw error.code === "offBranch" ? new OffBranchRead(message) : new CliError(message);
			}
			throw error;
		} finally {
			await store?.close();
		}
	}
}
