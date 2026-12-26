import {
	describeStoppedShort,
	type Finding,
	type LensPayload,
	type ReviewProvider,
	type ReviewStatus,
	Revision,
	SharedRecord,
	type Verdict,
} from "@melian-agent/core";
import { type DecidedRounds, decideRecords, type Io, ReviewSource } from "./commands.ts";
import { RecordSource } from "./record-source.ts";
import { CliError } from "./repository.ts";
import { checkApproved, fetchedPullRequest, gitHubFor } from "./target.ts";

/** How many times a status is set again because records of the pull request landed while it was decided. */
const settling = 5;

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

/** What a pull request's status is, as every shared record of it decides together, and what it was decided from. */
export type DecidedStatus = ReviewStatus & {
	/** The repository whose records were read, `null` when none could be. */
	readonly repository: string | null;
	readonly base: string;
	readonly head: string;
	/** The files the change holds, and how many of them the reviews of this version were shown; none when unread. */
	readonly files?: { readonly changed: number; readonly read: number };
	/** The files still owed a read where that keeps the status from success, which one more review of them settles. */
	readonly owed?: readonly string[];
};

/**
 * The `melian/review` status of a pull request, decided from the records its repository shares and from nothing a
 * machine holds, by [the decision](../../../docs/decisions/2026-12-26-the-status-pools-what-every-review-recorded.md).
 * It asks no model.
 */
export class PullRequestStatus {
	readonly #io: Io;
	readonly #number: number;
	readonly #store: string;
	readonly #expect: { readonly base: string; readonly head: string } | undefined;

	constructor(io: Io, number: number, store: string, expect?: { readonly base: string; readonly head: string }) {
		if (!store.startsWith("git:"))
			throw new CliError(
				"a status is decided from the pull request's own repository, as git:<remote>; nothing says whose records a directory holds",
			);
		this.#io = io;
		this.#number = number;
		this.#store = store;
		this.#expect = expect;
	}

	/** Decides the status from the records as they stand. Throws where the pull request itself cannot be read. */
	async decide(): Promise<DecidedStatus> {
		return (await this.#read()).status;
	}

	/**
	 * Decides the status and sets it on the head, then reads the records again and sets it again while they moved, so of
	 * two writers the last to write says what the records say. With `decided` it sets none where the records gave none.
	 */
	async post({ decided = false }: { readonly decided?: boolean } = {}): Promise<DecidedStatus> {
		let { status, held, set } = await this.#read();
		for (let turn = 0; ; turn += 1) {
			if (decided && status.repository === null) return status;
			await set();
			const after = await this.#read();
			if (after.status.head !== status.head || after.held === held) return status;
			if (turn === settling) throw new CliError("the pull request's records keep moving; decide its status again");
			({ status, held, set } = after);
		}
	}

	/**
	 * `provider` for publishing this machine's own review of the pull request, `own`. Every review the repository shares
	 * decides the status, and this one can only make it stricter: where it did not finish, or blocks on a finding no shared
	 * dismissal closes. `told` is handed each status set, and each finding that blocks and that no shared record holds.
	 */
	over(
		provider: ReviewProvider,
		own: () => Promise<Verdict | undefined>,
		told: (status: DecidedStatus | ReviewStatus, alone: readonly Finding[]) => void,
	): ReviewProvider {
		const setStatus: ReviewProvider["setStatus"] = async (revision, given, ...rest) => {
			const { open, alone } = await this.#unanswered((await own())?.findings.block ?? []);
			if (given.state !== "error" && open === 0) return told(await this.post(), []);
			await provider.setStatus(revision, given, ...rest);
			told(given, alone);
		};
		// The status that stands may have been decided before a record landed, so none is taken as set already.
		const instead: Partial<ReviewProvider> = { setStatus, getStatus: async () => undefined };
		// Each other method is called on the provider itself, whose private fields no other object holds.
		return new Proxy(provider, {
			get: (target, name) => {
				const value: unknown = Reflect.get(
					name in instead ? instead : target,
					name,
					name in instead ? instead : target,
				);
				return typeof value === "function" ? value.bind(target) : value;
			},
		});
	}

	// How many of `blocks` no dismissal the repository shares closes, each report merged into one included, and which of
	// those no shared record holds. Records that cannot be read close none.
	async #unanswered(
		blocks: readonly Finding[],
	): Promise<{ readonly open: number; readonly alone: readonly Finding[] }> {
		if (blocks.length === 0) return { open: 0, alone: [] };
		const { cwd, env } = this.#io;
		const { changeset } = await fetchedPullRequest(cwd, await gitHubFor(cwd, env), this.#number);
		const store = await RecordSource.authenticated(this.#store, "--records", changeset.repoRoot, cwd);
		const { records } = await store.read(changeset, env).catch((error: unknown) => {
			if (!(error instanceof CliError)) throw error;
			return { records: [] };
		});
		const closing = await ReviewSource.of(changeset, { kind: "revision", commit: changeset.revision.base }).naming(
			records,
		);
		const parsed = records.map((each) => SharedRecord.parseEnvelope(each));
		const dismissed = new Set(parsed.filter(({ kind }) => kind === "dismissal").map(({ key }) => key));
		const open = blocks.filter(
			(finding) => closing(finding).length === 0 || !finding.reportIds().every((id) => dismissed.has(id)),
		);
		const held = JSON.stringify(records);
		return { open: open.length, alone: open.filter(({ id }) => !held.includes(id)) };
	}

	// The status the records give now, how many there were, since records are only ever added, and what sets it.
	async #read(): Promise<{
		readonly status: DecidedStatus;
		readonly held: number;
		readonly set: () => Promise<void>;
	}> {
		const provider = await gitHubFor(this.#io.cwd, this.#io.env);
		const { pullRequest, changeset } = await fetchedPullRequest(this.#io.cwd, provider, this.#number);
		if (this.#expect !== undefined)
			await checkApproved(pullRequest, changeset, this.#expect, "its status was not decided");
		const at = { base: changeset.revision.base, head: changeset.revision.head };
		// Naming the store is no read of it, so a fork's or another repository's fails the command and sets nothing.
		const { repository, head } = pullRequest;
		const repositories = { repository, head: head.repository };
		await RecordSource.ofPullRequest(this.#store, repositories, "--records", changeset.repoRoot, this.#io.cwd);
		const url = `https://github.com/${repository.owner}/${repository.name}/pull/${this.#number}`;
		const given = (status: DecidedStatus, held: number) => ({
			status,
			held,
			set: () => provider.setStatus(at.head, { state: status.state, description: status.description }, url, at.base),
		});
		let decided: DecidedRounds;
		try {
			decided = await decideRecords(this.#io, `#${this.#number}`, this.#store, { pooled: true });
		} catch (error) {
			if (!(error instanceof CliError)) throw error;
			return given({ ...unread(error.message), repository: null, ...at }, 0);
		}
		return given(
			{ ...pooled(decided, changeset.revision), repository: decided.repository, ...at },
			decided.records.length,
		);
	}
}

const unread = (why: string): ReviewStatus => ({ state: "error", description: `Not reviewed: ${why}` });

/**
 * The status the rounds of `revision` give. Each was decided on every record there is, so one that reviewed everything is
 * enough. They differ only in the checks each ran that are not lenses, so a blocking finding of any of them blocks.
 */
export function pooled(
	{ rounds, records }: Pick<DecidedRounds, "rounds" | "records">,
	revision: Revision,
): ReviewStatus & Pick<DecidedStatus, "files" | "owed"> {
	const read = new Set(
		records
			.map((each) => SharedRecord.parseEnvelope(each))
			.filter((record) => record.revision === Revision.key(revision))
			// Only a lens record states a delivery.
			.flatMap(({ payload }) => (payload as Partial<LensPayload>).delivery?.shown.map(({ path }) => path) ?? []),
	);
	const files = { changed: revision.paths().length, read: read.size };
	const verdicts = rounds.map((round) => round.read.verdict);
	const blocks = Math.max(...verdicts.map(({ findings }) => findings.block.length));
	const reviewed = verdicts.find(({ status }) => status !== "not-reviewed");
	if (blocks > 0) return { state: "failure", description: `Blocked by ${plural(blocks, "finding")}`, files };
	if (reviewed !== undefined) {
		const acknowledge = reviewed.findings.acknowledge.length;
		// A lens a budget stopped short counts, and the status says so, though it decides nothing.
		const short = reviewed.ran?.filter((check) => describeStoppedShort(check).length > 0).length;
		return {
			state: "success",
			description: [
				"Passed",
				...(acknowledge > 0 ? [`${plural(acknowledge, "finding")} to acknowledge`] : []),
				...(short ? [`${short === 1 ? "1 lens" : `${short} lenses`} stopped short`] : []),
			].join("; "),
			files,
		};
	}
	// A status is public. Only the reason Melian wrote of the records themselves is quoted: a check's own can hold what a
	// tool printed. The round's ID and basis would fill the 140 characters GitHub shows.
	const gaps = verdicts.flatMap(({ notRun }) => notRun);
	const why = gaps.find(({ name }) => name === "records")?.reason ?? `${gaps[0]!.name} did not run`;
	const { owed } = rounds[0]!.read;
	return {
		...unread(why.replace(/^round [0-9a-f]{64} (at its basis [0-9a-f]{40} )?/, "")),
		files,
		...(owed.length === 0 ? {} : { owed }),
	};
}
