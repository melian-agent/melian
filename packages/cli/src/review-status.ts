import { isDeepStrictEqual } from "node:util";
import {
	type Changeset,
	ConfigError,
	describeStoppedShort,
	type Finding,
	LensError,
	type LensPayload,
	type ReviewProvider,
	type ReviewStatus,
	Revision,
	type Severity,
	SharedRecord,
	StandardsError,
	stricter,
	type Verdict,
	visibleText,
} from "@melian-agent/core";
import { type DecidedRounds, decideRecords, type Io, NoRoundError, ReviewSource } from "./commands.ts";
import { RecordSource } from "./record-source.ts";
import { CliError } from "./repository.ts";
import { checkApproved, fetchedPullRequest, gitHubFor } from "./target.ts";

// How many times a status is set again because what it is decided from moved while it was set.
const settling = 5;

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

// What a pull request's status is, as every shared record of it decides together, and what it was decided from.
export type DecidedStatus = ReviewStatus & {
	// The repository whose records were read, `null` when none could be.
	readonly repository: string | null;
	readonly base: string;
	readonly head: string;
	// The files the change holds, and how many of them the reviews of this version were shown; none when unread.
	// `news` is how many of those a reviewer that had read them before was shown only the new lines of, absent for none.
	readonly files?: { readonly changed: number; readonly read: number; readonly news?: number };
	// The files still owed a read where that keeps the status from success, which one more review of them settles.
	readonly owed?: readonly string[];
	// The findings that keep it from success whatever is read, until a person answers each or its code changes.
	readonly waits?: readonly string[];
};

type Expected = {
	// The base and head the pull request must still be at.
	readonly at?: { readonly base: string; readonly head: string } | undefined;
	// The round the records must hold, so a read that misses it decides nothing.
	readonly round?: string | undefined;
};

// The `melian/review` status of a pull request, decided from the records its repository shares and from nothing a
// machine holds, by docs/decisions/2026-12-26-the-status-pools-what-every-review-recorded.md. It asks no model.
export class PullRequestStatus {
	readonly #io: Io;
	readonly #number: number;
	readonly #store: string;
	readonly #expect: Expected;

	private constructor(io: Io, number: number, store: string, expect: Expected) {
		this.#io = io;
		this.#number = number;
		this.#store = store;
		this.#expect = expect;
	}

	static of(io: Io, number: number, store: string, expect: Expected = {}): PullRequestStatus {
		if (!store.startsWith("git:"))
			throw new CliError(
				"a status is decided from the pull request's own repository, as git:<remote>; nothing says whose records a directory holds",
			);
		return new PullRequestStatus(io, number, store, expect);
	}

	// Decides the status from the records as they stand. Throws where the pull request itself cannot be read.
	async decide(): Promise<DecidedStatus> {
		return (await this.#read()).status;
	}

	// Decides the status and sets it on the head, then decides again and sets it again while the answer moved, with the
	// records or with the base's policy. So of two writers, the last to write says what both say. With `decided` it throws
	// where the records give no status and sets none for it, naming the one it had set, if any.
	async post({
		decided = false,
		url,
	}: {
		readonly decided?: boolean;
		readonly url?: string | undefined;
	} = {}): Promise<DecidedStatus> {
		let { status, set, branch } = await this.#read(url);
		let was = "";
		for (let turn = 0; ; turn += 1) {
			if (decided && status.repository === null) throw new CliError(`${was}${status.description}`);
			await set();
			const after = await this.#read(url, true);
			// The status stays with the commit it was set for, so a pull request at another head or approved base since leaves
			// nothing to set again.
			const rebased = this.#expect.at !== undefined && after.status.base !== status.base;
			if (after.status.head !== status.head) return status;
			// What was set last is known to be of old rules or records here, so it must not stay green.
			if (after.branch !== branch) {
				await after.set(unread("it moved to another branch; decide its status again"));
				throw new CliError(`the pull request moved to ${after.branch} while its status was set; decide it again`);
			}
			if (rebased || isDeepStrictEqual(after.status, status)) return status;
			if (turn === settling) {
				await after.set(unread("its records kept moving; decide its status again"));
				throw new CliError("the pull request's records keep moving; decide its status again");
			}
			was = `it was set to ${status.state}, and then could not be decided again: `;
			({ status, set } = after);
		}
	}

	// `provider` for publishing a review whose own status is `own`. Every review the repository shares decides that one
	// instead, linked where the publication links it, and so it does any pass or failure, in case that review changed since.
	// An error of the publication's own, such as that it could not post, is set as it is. `told` is handed each status the
	// shared reviews decided.
	over(provider: ReviewProvider, own: () => ReviewStatus, told: (status: DecidedStatus) => void) {
		const instead: Partial<ReviewProvider> = {
			setStatus: async (revision, given, url, ...rest) => {
				if (given.state === "error" && !isDeepStrictEqual(given, own()))
					return provider.setStatus(revision, given, url, ...rest);
				told(await this.post({ url }));
			},
			// The status that stands may have been decided before a record landed, so none is taken as set already.
			getStatus: async () => undefined,
		};
		// Each other method is called on the provider itself, whose private fields no other object holds.
		return new Proxy(provider, {
			get: (target, name) => {
				const from = name in instead ? instead : target;
				const value: unknown = Reflect.get(from, name, from);
				return typeof value === "function" ? value.bind(target) : value;
			},
		});
	}

	// Whether the repository shares a review of the pull request at `head`, whichever branch it merged into then.
	static async shares(io: Io, number: number, changeset: Changeset, head: string): Promise<boolean> {
		const { store } = await RecordSource.ofTarget("git:origin", `#${number}`, io, changeset.repoRoot);
		const { records } = await store.read(changeset, io.env);
		return records.some((each) => `${SharedRecord.parseEnvelope(each).revision}`.endsWith(`..${head}`));
	}

	// The findings `own`, a review this machine holds, would post and that the shared reviews do not hold as strictly, nor a
	// shared dismissal that applies closes. The status could turn green over one that blocks. Both are read by the rules the
	// pull request's branch has now, as the status is, not by those this clone last fetched.
	async unshared(own: Verdict): Promise<readonly Finding[]> {
		const strictest = ["block", "acknowledge", "advisory"] as const;
		if (strictest.every((resolution) => own.findings[resolution].length === 0)) return [];
		const { changeset } = await this.#fetched(await gitHubFor(this.#io.cwd, this.#io.env));
		const decided = await this.#decide(changeset).catch((error) => {
			if (error instanceof NoRoundError) return { rounds: [], records: [] };
			throw error;
		});
		const source = { kind: "revision", commit: await changeset.namedBase() } as const;
		const closing = await ReviewSource.of(changeset, source).naming(decided.records);
		const verdicts = decided.rounds.map(({ read }) => read.verdict);
		const dismissed = verdicts.flatMap((verdict) => verdict.dismissed);
		// The findings the shared reviews hold at each resolution so far, or at a stricter one, and the reports merged into them.
		const held = new Set<string>();
		const merged: Report[] = [];
		return strictest.flatMap((resolution) => {
			for (const finding of verdicts.flatMap(({ findings }) => findings[resolution])) {
				held.add(finding.id);
				merged.push(...reportsOf(finding));
			}
			// A dismissal is compared with the finding by the lines each cites. A report merged into it keeps none, so that one
			// must be dismissed in the same merged finding. A report merged into another is there as no more than it says itself.
			return own.findings[resolution].filter(
				(finding) =>
					!reportsOf(finding).every((report) => {
						if (held.has(report.id) || merged.some((each) => backs(each, report))) return true;
						if (report.id === finding.id) return closing(finding).length > 0;
						return dismissed
							.filter((each) => each.reportIds().includes(finding.id))
							.flatMap(reportsOf)
							.some((each) => backs(each, report));
					}),
			);
		});
	}

	// The pull request as it is now, with the rules of the branch it merges into. Throws where it left the approved base and
	// head, unless it is read `again` only to see whether it moved.
	async #fetched(provider: ReviewProvider, again = false) {
		const fetched = await fetchedPullRequest(this.#io.cwd, provider, this.#number);
		const { at } = this.#expect;
		if (at !== undefined && !again)
			await checkApproved(fetched.pullRequest, fetched.changeset, at, "its status was not decided");
		return fetched;
	}

	// Every shared round of the revision `fetched` holds, by the rules of its base, whatever the clone's refs say by now.
	#decide(fetched: Changeset): Promise<DecidedRounds> {
		return decideRecords(this.#io, `#${this.#number}`, this.#store, { pooled: true, fetched });
	}

	// The status the records give now, and what sets it and for which branch.
	async #read(
		link?: string,
		again = false,
	): Promise<{
		readonly status: DecidedStatus;
		readonly set: (instead?: ReviewStatus) => Promise<void>;
		readonly branch: string;
	}> {
		const provider = await gitHubFor(this.#io.cwd, this.#io.env);
		const { pullRequest, changeset } = await this.#fetched(provider, again);
		const { round } = this.#expect;
		const at = { base: changeset.revision.base, head: changeset.revision.head };
		// Naming the store is no read of it, so a fork's or another repository's fails the command and sets nothing.
		const { repository, head } = pullRequest;
		const repositories = { repository, head: head.repository };
		await RecordSource.ofPullRequest(this.#store, repositories, "--records", changeset.repoRoot, this.#io.cwd);
		const url = link ?? `https://github.com/${repository.owner}/${repository.name}/pull/${this.#number}`;
		const given = (status: DecidedStatus) => ({
			status,
			branch: pullRequest.base.ref,
			set: ({ state, description }: ReviewStatus = status) =>
				provider.setStatus(at.head, { state, description }, url, at.base),
		});
		let decided: DecidedRounds;
		try {
			decided = await this.#decide(changeset);
		} catch (error) {
			// An answer that lacks the round it must hold is too old to say anything. Any other failure is of the present.
			if (round !== undefined && error instanceof NoRoundError) throw error;
			return given({ ...unread(unreadable(error)), repository: null, ...at });
		}
		if (round !== undefined && !decided.rounds.some((each) => each.round === round))
			throw new CliError(`melian/state does not hold round ${round}, so no status was decided`);
		return given({ ...pooled(decided, changeset.revision), repository: decided.repository, ...at });
	}
}

type Report = { readonly id: string; readonly severity?: Severity | undefined };

// Each live report `finding` holds, its own first. It also lists, for context, dismissed reports it never absorbed.
const reportsOf = (finding: Finding): Report[] => [
	{ id: finding.id, severity: finding.original() },
	...(finding.properties.alsoReportedAs ?? []).filter((other) => other.dismissed !== true),
];

// Whether `shared` is the same report as `own`, and as no milder one. One of an unknown severity could have been the
// mildest there and the worst here.
export function backs({ id, severity = "nit" }: Report, own: Report): boolean {
	return id === own.id && stricter(severity, own.severity ?? "P0") === severity;
}

// Why the records decide nothing, from what reading them threw. A policy that does not load is named by its code alone,
// since the message quotes the file, and a status is public. Any other error is Melian's own fault, and decides nothing.
function unreadable(error: unknown): string {
	if (error instanceof CliError) return error.message;
	if (error instanceof ConfigError || error instanceof LensError || error instanceof StandardsError)
		return `the base's policy does not load (${error.code})`;
	throw error;
}

// The reason can quote a file's name or a record, which whoever wrote it picked.
const unread = (why: string): ReviewStatus => ({ state: "error", description: `Not reviewed: ${visibleText(why)}` });

// What a person does where no further review of the pull request can count. GitHub shows 140 characters, base included.
const waysOut = {
	lostRecord: "a stored record is lost; open a new pull request from this branch",
	mergeBases: "the change has several merge bases; merge the target branch in",
};

// The status the rounds of `revision` give. Each was decided on every record there is, so one that reviewed everything is
// enough. They differ only in the checks each ran that are not lenses, so a blocking finding of any of them blocks.
export function pooled(
	{ rounds, records }: Pick<DecidedRounds, "rounds" | "records">,
	revision: Revision,
): ReviewStatus & Pick<DecidedStatus, "files" | "owed" | "waits"> {
	const shown = records
		.map((each) => SharedRecord.parseEnvelope(each))
		.filter((record) => record.revision === Revision.key(revision))
		// Only a lens record states a delivery.
		.flatMap(({ payload }) => (payload as Partial<LensPayload>).delivery?.shown ?? []);
	const read = new Set(shown.map(({ path }) => path));
	const news = new Set(shown.filter(({ since }) => since !== undefined).map(({ path }) => path)).size;
	const files = {
		changed: revision.files.length,
		read: revision.files.filter(({ path }) => read.has(path)).length,
		...(news === 0 ? {} : { news }),
	};
	const verdicts = rounds.map((round) => round.read.verdict);
	// A check that is not a lens reports in its own round alone, so each count is of every round's, once.
	const distinct = (each: (verdict: Verdict) => readonly string[]) => new Set(verdicts.flatMap(each)).size;
	const blocks = distinct(({ findings }) => findings.block.map(({ id }) => id));
	if (blocks > 0) return { state: "failure", description: `Blocked by ${plural(blocks, "finding")}`, files };
	if (verdicts.some(({ status }) => status !== "not-reviewed")) {
		const acknowledge = distinct(({ findings }) => findings.acknowledge.map(({ id }) => id));
		// A lens a budget stopped short counts, and the status says so, though it decides nothing.
		const short = distinct(({ ran = [] }) =>
			ran.filter((check) => describeStoppedShort(check).length > 0).map(({ name }) => name),
		);
		return {
			state: "success",
			description: [
				"Passed",
				...(acknowledge > 0 ? [`${plural(acknowledge, "finding")} to acknowledge`] : []),
				...(short > 0 ? [`${short === 1 ? "1 lens" : `${short} lenses`} stopped short`] : []),
			].join("; "),
			files,
		};
	}
	// A status is public. Only the reason Melian wrote of the records themselves is quoted: a check's own can hold what a
	// tool printed. The round's ID and basis would fill the 140 characters GitHub shows. A round its own records refuse
	// says nothing of the files owed, so one that owes some speaks first.
	const impasse = rounds.find(({ read }) => read.impasse !== undefined)?.read.impasse;
	if (impasse !== undefined) return { ...unread(waysOut[impasse]), files };
	const waiting = rounds.find(({ read }) => read.waits !== undefined);
	const first = rounds.find(({ read }) => read.owed.length > 0) ?? waiting ?? rounds[0]!;
	const { owed } = first.read;
	const waits = waiting?.read.waits;
	const gaps = [first, ...rounds].flatMap(({ read }) => read.verdict.notRun);
	const why = gaps.find(({ name }) => name === "records")?.reason ?? `${gaps[0]!.name} did not run`;
	return {
		...unread(why.replace(/^round [0-9a-f]{64} (at its basis [0-9a-f]{40} )?/, "")),
		files,
		...(owed.length === 0 ? {} : { owed }),
		...(waits === undefined ? {} : { waits }),
	};
}
