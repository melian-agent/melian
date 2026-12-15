import {
	Changeset,
	ChangesetError,
	loadConfig,
	pullRequestChangesetId,
	type RecordEnvelope,
	Revision,
	SharedRecord,
	type Verdict,
	writesWriterTrust,
} from "@melian-agent/core";
import { GitHubError, parseGitHubRemote } from "@melian-agent/github";
import { RecordedRound, type RecordedRoundSides } from "@melian-agent/pipeline";
import { type Io, ReviewSource, short } from "./commands.ts";
import { readRecords } from "./record-stores.ts";
import { CliError, git } from "./repository.ts";
import { parseTarget } from "./target.ts";

/** A round read from a record store and decided from its records, with the commit its policy was read at. */
export type DecidedRound = {
	readonly round: RecordedRoundSides;
	readonly changeset: Changeset;
	readonly verdict: Verdict;
	/** The round's merge base, whose policy decided it, standing in for the base its review read, which no record names. */
	readonly policy: string;
};

/**
 * The rounds a record store holds of one changeset. Whose records count is read from the clone's default branch before
 * the store is opened, so nothing in the store decides it. A round is decided under the policy at its own merge base,
 * which must lie on that branch and below the round's head.
 */
export class StoreRounds {
	readonly store: string;
	readonly changeset: string;
	readonly repoRoot: string;
	readonly #tip: string;
	readonly #records: RecordEnvelope[];
	readonly #rounds: RecordedRoundSides[];
	readonly #named: string;

	private constructor(
		store: string,
		changeset: string,
		named: string,
		repoRoot: string,
		tip: string,
		records: RecordEnvelope[],
	) {
		this.store = store;
		this.changeset = changeset;
		this.#named = named;
		this.repoRoot = repoRoot;
		this.#tip = tip;
		this.#records = records;
		this.#rounds = records
			.map((each) => SharedRecord.parseEnvelope(each))
			.flatMap((record) => {
				const sides =
					record.kind === "round" && record.changeset === changeset && Revision.parseKey(record.revision ?? "");
				return sides ? [{ id: record.id, base: sides.base, head: sides.head }] : [];
			})
			.sort((left, right) => (left.id < right.id ? -1 : 1));
	}

	/**
	 * Reads the rounds `store` holds of the changeset `argument` names: a pull request, by `origin`'s owner and name
	 * and its number, as the review that exported it hashed them, or a range of the clone.
	 */
	static async read(io: Io, argument: string, store: string): Promise<StoreRounds> {
		const repoRoot = await git(io.cwd, ["rev-parse", "--show-toplevel"]);
		const { id, named } = await changesetOf(repoRoot, argument);
		const tip = await git(repoRoot, ["rev-parse", "--verify", "--quiet", "refs/remotes/origin/HEAD^{commit}"]).catch(
			() => "",
		);
		if (tip === "")
			throw new CliError(
				"the clone names no default branch as refs/remotes/origin/HEAD, so Melian cannot read whose records count; git remote set-head origin --auto sets it",
			);
		if (!(await writesWriterTrust(repoRoot, tip)))
			throw new CliError(
				`the default branch's melian.yaml at ${short(tip)} does not set trust.writers: true, so no record in the store counts`,
			);
		const { records } = await readRecords(io, repoRoot, id, store);
		return new StoreRounds(store, id, named, repoRoot, tip, records);
	}

	/** Every round of the changeset in the store, by ID, one per line with its base and head. */
	listing(): string {
		if (this.#rounds.length === 0) return `${this.empty()}\n`;
		return this.#rounds.map(({ id, base, head }) => `${id}  ${short(base)}..${short(head)}\n`).join("");
	}

	/**
	 * The round `round` names by its record's ID, or the one round that reviewed `head`. Throws a `CliError` that lists
	 * the rounds when neither picks exactly one.
	 */
	async select(choice: { readonly round?: string; readonly head?: string }): Promise<RecordedRoundSides> {
		if (choice.round !== undefined) {
			const found = this.#rounds.find(({ id }) => id === choice.round);
			if (found === undefined)
				throw new CliError(`the record store holds no round ${choice.round} of ${this.#named}; ${this.listed()}`);
			return found;
		}
		if (choice.head === undefined)
			throw new CliError(`name the round to compare with --round <id> or --head <sha>; ${this.listed()}`);
		const head = await git(this.repoRoot, ["rev-parse", "--verify", "--quiet", `${choice.head}^{commit}`]).catch(
			() => "",
		);
		if (head === "") throw new CliError(`the clone has no commit ${choice.head}`);
		const found = this.#rounds.filter((each) => each.head === head);
		if (found.length === 0)
			throw new CliError(`no round of ${this.#named} reviewed ${short(head)}; ${this.listed()}`);
		if (found.length > 1)
			throw new CliError(
				`${found.length} rounds of ${this.#named} reviewed ${short(head)}; name one with --round <id>; ${this.listed(found)}`,
			);
		return found[0]!;
	}

	// The rounds, on one line, as an error message holds them.
	private listed(rounds: readonly RecordedRoundSides[] = this.#rounds): string {
		if (rounds.length === 0) return this.empty();
		return `the store's rounds are ${rounds.map(({ id, base, head }) => `${id} at ${short(base)}..${short(head)}`).join(", ")}`;
	}

	/**
	 * Decides `round` from the store's records under the policy at its merge base. Throws a `CliError` when the clone
	 * lacks its commits, when its base is not an ancestor of the default branch's tip and of its head, or when its
	 * records cannot stand for it.
	 */
	async decide(round: RecordedRoundSides): Promise<DecidedRound> {
		const repoRoot = this.repoRoot;
		for (const commit of [round.base, round.head])
			await git(repoRoot, ["cat-file", "-e", `${commit}^{commit}`]).catch(() => {
				throw new CliError(`the clone lacks commit ${commit} of round ${round.id}; fetch it first`);
			});
		for (const [place, commit] of [
			["the default branch's tip", this.#tip],
			["the round's head", round.head],
		] as const)
			await git(repoRoot, ["merge-base", "--is-ancestor", round.base, commit]).catch(() => {
				throw new CliError(
					`round ${round.id}'s base ${short(round.base)} is not an ancestor of ${place}, ${short(commit)}, so no policy on the default branch decides it`,
				);
			});
		const changeset = (
			await Changeset.resolve(repoRoot, { base: round.base, head: round.head, mode: "twoDot" })
		).withId(this.changeset);
		const policy = { kind: "revision", commit: round.base } as const;
		const { config } = await loadConfig(repoRoot, policy, ".");
		const verdict = await RecordedRound.of(this.#records, round.id, () => true).verdict({
			revision: changeset.revision,
			config,
			repoRoot,
			policy,
			tier: await ReviewSource.of(changeset, policy).tierAccount(),
		});
		const refused = verdict.notRun.find((check) => check.name === "records");
		if (refused !== undefined)
			throw new CliError(
				`the records cannot stand for the round, under the policy at ${short(round.base)}: ${refused.reason}`,
			);
		return { round, changeset, verdict, policy: round.base };
	}

	private empty(): string {
		return `the record store holds no round of ${this.#named}`;
	}
}

// The changeset ID `argument` names, and how a refusal names it. A pull request's ID hashes `origin`'s owner and name,
// so a fork or a renamed repository as `origin` names another changeset, and the refusal says so.
async function changesetOf(repoRoot: string, argument: string): Promise<{ id: string; named: string }> {
	const target = parseTarget(argument);
	if (target.kind === "pullRequest") {
		const url = await git(repoRoot, ["remote", "get-url", "--", "origin"]);
		let repository: { owner: string; repo: string };
		try {
			repository = parseGitHubRemote(url);
		} catch (error) {
			if (error instanceof GitHubError)
				throw new CliError(`origin is not a GitHub repository, so ${argument} names no changeset`);
			throw error;
		}
		const id = pullRequestChangesetId("github", { owner: repository.owner, name: repository.repo }, target.number);
		return {
			id,
			named: `${argument}, changeset ${id}, which Melian derives from origin's ${repository.owner}/${repository.repo}; a fork or a renamed repository as origin derives another`,
		};
	}
	try {
		const { id } = await Changeset.resolve(repoRoot, target.spec);
		return { id, named: `${argument}, changeset ${id}` };
	} catch (error) {
		if (error instanceof ChangesetError) throw new CliError(error.message);
		throw error;
	}
}
