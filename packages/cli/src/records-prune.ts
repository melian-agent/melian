import { pullRequestChangesetId, RecordError, visibleText } from "@melian-agent/core";
import { createGitHubProvider } from "@melian-agent/github";
import type { GitRecordStore } from "@melian-agent/state-git";
import type { Io } from "./commands.ts";
import { RecordSource } from "./record-source.ts";
import { CliError, git } from "./repository.ts";
import { gitHubAccess } from "./target.ts";

// How many days melian/state keeps a pull request's records after it merged, or after the last write to them if later.
export const keptDays = 14;

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

// Removes from the clone's `melian/state` the records of each pull request that merged, and was last written to, more
// than `keptDays` ago, by docs/decisions/2026-11-21-shared-tip-retires-finished-pull-requests.md. GitHub says which merged,
// never a record. Without `apply` it names them and removes nothing. It fails, once it has removed what it may, where
// something it met needs a person, or the branch is still past half a limit.
export async function pruneRecords(io: Io, { apply }: { readonly apply: boolean }): Promise<number> {
	const provider = createGitHubProvider(await gitHubAccess(io.cwd, io.env));
	// What GitHub or a proxy answered can hold anything, which a public log must not carry.
	const { repository, number: newest } = await provider.newestPullRequest().catch(() => {
		throw new CliError("GitHub did not say which pull requests there are, so nothing was removed");
	});
	const repoRoot = await git(io.cwd, ["rev-parse", "--show-toplevel"]);
	const source = await RecordSource.ofRepository("git:origin", repository, "the clone's origin", repoRoot, io.cwd);
	const store = await source.open(repoRoot, io.env);
	try {
		return await prune(io, store, apply, {
			newest,
			changesetOf: (number) => pullRequestChangesetId(provider.name, repository, number),
			mergedAt: (number) => provider.mergedAt(number),
		});
	} catch (error) {
		// A store's message can quote git's own words, which a public log must not carry.
		if (error instanceof RecordError) throw new CliError(`melian/state could not be read or written (${error.code})`);
		throw error;
	} finally {
		await store.close();
	}
}

const uncounted = "more files than Melian counts";

type PullRequests = {
	readonly newest: number;
	readonly changesetOf: (number: number) => string;
	readonly mergedAt: (number: number) => Promise<Date | undefined>;
};

async function prune(io: Io, store: GitRecordStore, apply: boolean, pulls: PullRequests): Promise<number> {
	const now = new Date();
	const cutoff = new Date(now.getTime() - keptDays * 24 * 60 * 60 * 1000);
	const folders = await store.folders();
	const numbers = new Map(
		Array.from({ length: pulls.newest }, (_, index) => [pulls.changesetOf(index + 1), index + 1] as const),
	);
	const problems: string[] = [];
	const old: { readonly changeset: string; readonly number: number; readonly merged: Date }[] = [];
	for (const changeset of folders.keys()) {
		const number = numbers.get(changeset);
		if (number === undefined) {
			problems.push(`${visibleText(changeset)} is no pull request of this repository, so it stays`);
			continue;
		}
		let merged: Date | undefined;
		try {
			merged = await pulls.mergedAt(number);
		} catch {
			problems.push(`GitHub did not say whether #${number} merged, so its records stay`);
			continue;
		}
		if (merged !== undefined && merged <= cutoff) old.push({ changeset, number, merged });
	}
	const changed = await store.lastChanged(old.map(({ changeset }) => changeset));
	const due = old.filter(({ changeset }) => (changed.get(changeset) ?? now) <= cutoff);
	due.sort((a, b) => a.merged.getTime() - b.merged.getTime() || a.number - b.number);
	const before = await store.size();
	io.stdout(
		`melian/state holds the records of ${plural(folders.size, "pull request")}: ${before?.render() ?? uncounted}.\n`,
	);
	io.stdout(
		`${plural(due.length, "pull request")} merged, and last written to, more than ${keptDays} days ago${due.length === 0 ? "" : ":"}\n`,
	);
	for (const { number, merged } of due) io.stdout(`  #${number}, merged ${merged.toISOString().slice(0, 10)}\n`);
	if (!apply) io.stdout("Nothing is removed without --apply.\n");
	else if (due.length > 0) {
		const numbered = (changesets: readonly string[]) => changesets.map((each) => `#${numbers.get(each)}`).join(", ");
		const {
			removed,
			kept,
			changed: written,
			deferred,
		} = await store.retire(
			new Map(due.map(({ changeset }) => [changeset, folders.get(changeset)!])),
			new Set(due.map(({ changeset }) => changeset)),
			cutoff,
		);
		io.stdout(
			`Removed the records of ${plural(removed.length, "pull request")}. They stay in the branch's history.\n`,
		);
		if (written.length > 0) io.stdout(`Written to just now, so kept: ${numbered(written)}\n`);
		if (deferred.length > 0) io.stdout(`Left for the next run, which has room for them: ${numbered(deferred)}\n`);
		if (kept.length > 0) problems.push(`a lease or a disposal keeps the records of ${numbered(kept)}`);
	}
	if (apply) {
		const after = await store.size();
		io.stdout(`melian/state now holds ${after?.render() ?? uncounted}.\n`);
		const past = after?.pastHalf() ?? ["files"];
		if (past.length > 0)
			problems.push(
				`melian/state is still past half of what it may hold, in ${past.join(" and ")}; a full one stops every merge`,
			);
		// One past a limit cannot be read whole, and has a person called already.
		const strays = past.length > 0 ? [] : await store.strays();
		if (strays.length > 0)
			problems.push(
				`a writer must remove what Melian did not write, since it stops reads: ${strays.map((path) => visibleText(path)).join(", ")}`,
			);
	}
	for (const problem of problems) io.stderr(`melian: ${problem}\n`);
	return problems.length === 0 ? 0 : 1;
}
