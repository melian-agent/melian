import {
	type ClosedFinding,
	type LedgerDraft,
	LedgerRefusal,
	type PostedLedger,
	type PostedReview,
	type PublishedMarkers,
	type PullRequest,
	type RepositoryPermission,
	type ReviewDraft,
	type ReviewProvider,
	type ReviewStatus,
	replyKey,
} from "@melian-agent/core";
import { Octokit } from "@octokit/rest";
import { GitHubError } from "./errors.ts";
import { Ledger } from "./ledger.ts";
import {
	type Marker,
	type MarkerKind,
	marker,
	markersIn,
	maxBodyLength,
	parseMarker,
	type RepositoryLinks,
	ReviewComment,
	renderResolvedReply,
	renderReviewBody,
	verifyMarker,
} from "./publication.ts";

/** The commit status context Melian sets. A check run needs a GitHub App, which a user's token is not. */
export const statusContext = "melian/review";

// GitHub refuses a commit status description longer than this.
const maxDescription = 140;
const maxPages = 50;
// The activities that leave a branch at a commit, so their actor pushed it.
const pushes = new Set(["push", "force_push", "branch_creation"]);

/** How a {@link GitHubProvider} reaches a repository. */
export interface GitHubProviderOptions {
	readonly owner: string;
	readonly repo: string;
	/**
	 * A token with `pull_requests: write`, `statuses: write` and `contents: read`, or a classic token with `repo`.
	 * Never logged.
	 */
	readonly token: string;
	/** The REST API's address; GitHub's own by default. */
	readonly apiUrl?: string;
	/** The web address links point at; `https://github.com` by default. */
	readonly webUrl?: string;
	/** Replaces `fetch` for every request, so a test can answer them. */
	readonly fetch?: typeof fetch;
	/** Show emojis in the comments and review body it posts, as `publish.emoji: on` asks. On by default. */
	readonly emoji?: boolean;
}

function statusOf(error: unknown): number | undefined {
	if (typeof error !== "object" || error === null || !("status" in error)) return undefined;
	return typeof error.status === "number" ? error.status : undefined;
}

// Octokit's error carries the request, whose headers hold the token in redacted form; only the status and GitHub's
// message reach ours.
function failure(what: string, error: unknown): GitHubError {
	const status = statusOf(error);
	const message = error instanceof Error ? error.message : String(error);
	const code = status === 401 ? "unauthorized" : status === 403 ? "forbidden" : status === 404 ? "notFound" : "failed";
	return new GitHubError(code, `GitHub refused to ${what}: ${status ?? "no response"} ${message}`.trim(), {
		...(status === undefined ? {} : { status }),
	});
}

async function call<T>(what: string, request: () => Promise<T>): Promise<T> {
	try {
		return await request();
	} catch (error) {
		throw failure(what, error);
	}
}

// How GitHub writes a time. `Date` takes much else as one, such as "2000", or a time in no zone as this host's own.
const timestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

function firstLine(body: string | null | undefined): string {
	return (body ?? "").split(/\r?\n/, 1)[0]!;
}

function publicationId(value: unknown): boolean {
	return Number.isSafeInteger(value) && (value as number) > 0;
}

function publicationRecord(value: unknown, kind: "review" | "comment"): boolean {
	if (typeof value !== "object" || value === null) return false;
	const record = value as Record<string, unknown>;
	const author = record.user as { login?: unknown } | null | undefined;
	return (
		publicationId(record.id) &&
		typeof record.body === "string" &&
		(author === null ||
			(typeof author === "object" && typeof author.login === "string" && author.login.length > 0)) &&
		(kind === "review" ||
			((record.pull_request_review_id == null || publicationId(record.pull_request_review_id)) &&
				(record.in_reply_to_id == null || publicationId(record.in_reply_to_id))))
	);
}

// The marker opening `body`, when it is of `kind`, names `revision`, and `secret` signed it.
function signedMarker(
	body: string | null | undefined,
	kind: MarkerKind,
	revision: string,
	secret: string,
): Marker | undefined {
	const found = parseMarker(firstLine(body));
	if (found === undefined || found.kind !== kind || found.revision !== revision) return undefined;
	return verifyMarker(found, secret) ? found : undefined;
}

/**
 * A {@link ReviewProvider} for one GitHub repository, through Octokit.
 *
 * It posts every review with the event `COMMENT`, never `APPROVE` or `REQUEST_CHANGES`: Melian never approves, and the
 * status, not the review, says whether a change may merge. Findings go on the right-hand side of the diff by line.
 * A marker counts only when the changeset's publisher secret signed it, whoever posted it. When the provider knows the
 * token's own user, a marker on anyone else's post does not count either.
 */
export class GitHubProvider implements ReviewProvider {
	readonly name = "github";
	readonly owner: string;
	readonly repo: string;
	private readonly octokit: Octokit;
	private readonly links: RepositoryLinks;
	private readonly emoji: boolean;
	// Who Melian posts as: from /user, or from the author of a review it posted. /user is asked once per provider, its
	// failure remembered too: an installation token always fails it, and asking again for every marker cost one request
	// each. A review posted later still teaches the viewer.
	private viewer: string | undefined;
	// A posted author may be an installation bot; /user establishes the user-account identity.
	private viewerIsUser = false;
	private asked: Promise<void> | undefined;
	private threads: Promise<Map<string, { id: string; isResolved: boolean }>> | undefined;

	constructor(options: GitHubProviderOptions) {
		this.owner = options.owner;
		this.repo = options.repo;
		this.octokit = new Octokit({
			auth: options.token,
			userAgent: "melian",
			...(options.apiUrl === undefined ? {} : { baseUrl: options.apiUrl }),
			...(options.fetch === undefined ? {} : { request: { fetch: options.fetch } }),
		});
		this.links = { web: `${options.webUrl ?? "https://github.com"}/${options.owner}/${options.repo}` };
		this.emoji = options.emoji !== false;
	}

	private async mergeGroupRead<T>(what: string, request: (client: Octokit) => Promise<T>): Promise<T> {
		try {
			return await call(what, () => request(this.octokit));
		} catch {
			return call(what, () => request(this.octokit));
		}
	}

	/** The effective branch rules, including inherited rulesets. */
	async mergeGroupRules(signal: AbortSignal) {
		return this.mergeGroupPages(
			this.octokit.rest.repos.getBranchRules,
			{
				owner: this.owner,
				repo: this.repo,
				branch: "main",
				per_page: 100,
			},
			signal,
			"read main's merge queue rule",
		);
	}

	/** Reads only the requested pull request's head, without push-event discovery. */
	async mergeGroupHead(number: number, signal: AbortSignal): Promise<string> {
		return this.mergeGroupRead(`read pull request #${number}`, async (client) => {
			const { data } = await client.rest.pulls.get({
				owner: this.owner,
				repo: this.repo,
				pull_number: number,
				request: { signal },
			});
			return data.head.sha;
		});
	}

	/** Reads the newest Melian status, including its creator and reviewed-base description. */
	async mergeGroupReview(head: string, signal: AbortSignal) {
		const statuses = await this.mergeGroupPages(
			this.octokit.rest.repos.listCommitStatusesForRef,
			{
				owner: this.owner,
				repo: this.repo,
				ref: head,
				per_page: 100,
			},
			signal,
			`read statuses of ${head}`,
		);
		return statuses.find((status) => status.context === statusContext);
	}

	private async mergeGroupPages<
		R extends Octokit["rest"]["repos"]["getBranchRules"] | Octokit["rest"]["repos"]["listCommitStatusesForRef"],
	>(
		endpoint: R,
		parameters: Parameters<R>[0],
		signal: AbortSignal,
		what: string,
	): Promise<Awaited<ReturnType<R>>["data"]> {
		const guarded = Object.assign(
			async (options: Parameters<R>[0]) => {
				try {
					return await this.mergeGroupRead(what, async () => {
						// The paginator forwards only method, URL and headers to each page request.
						const response = await endpoint({ ...options, request: { signal } } as Parameters<
							Octokit["rest"]["repos"]["getBranchRules"]
						>[0] &
							Parameters<Octokit["rest"]["repos"]["listCommitStatusesForRef"]>[0]);
						if (!Array.isArray(response.data)) throw new GitHubError("failed", "incomplete merge-group page");
						return response;
					});
				} catch (error) {
					// A raw HTTP 409 would become an empty synthetic page in Octokit's paginator.
					throw new GitHubError("failed", (error as Error).message);
				}
			},
			{ endpoint: endpoint.endpoint, defaults: endpoint.defaults },
		) as unknown as R;
		const all = [];
		for await (const page of this.octokit.paginate.iterator(guarded, parameters)) all.push(...page.data);
		return all as Awaited<ReturnType<R>>["data"];
	}

	/** Reads current collaborator permission without hiding a refused lookup. */
	async mergeGroupPermission(login: string, signal: AbortSignal): Promise<string> {
		return this.mergeGroupRead(`read permission for ${login}`, async (client) => {
			const { data } = await client.rest.repos.getCollaboratorPermissionLevel({
				owner: this.owner,
				repo: this.repo,
				username: login,
				request: { signal },
			});
			return data.permission;
		});
	}

	/** The newest pull request's number, or 0 where there is none, and the repository GitHub says they are in. */
	async newestPullRequest(): Promise<{
		readonly repository: { owner: string; name: string };
		readonly number: number;
	}> {
		const { owner, repo } = this;
		const { data: found } = await call("read the repository", () => this.octokit.rest.repos.get({ owner, repo }));
		const { data } = await call("read the newest pull request", () =>
			this.octokit.rest.pulls.list({ owner, repo, state: "all", sort: "created", direction: "desc", per_page: 1 }),
		);
		return { repository: { owner: found.owner.login, name: found.name }, number: data[0]?.number ?? 0 };
	}

	/** When pull request `number` merged, or `undefined` for one that has not. Throws where GitHub does not say. */
	async mergedAt(number: number): Promise<Date | undefined> {
		const what = `read pull request #${number}`;
		const { data } = await call(what, () =>
			this.octokit.rest.pulls.get({ owner: this.owner, repo: this.repo, pull_number: number }),
		);
		if (data.number === number && data.merged === false && data.merged_at === null) return undefined;
		const given: unknown = data.merged_at;
		const at = new Date(typeof given === "string" && timestamp.test(given) ? given : Number.NaN);
		// `Date` moves a day no month has into the next.
		const dated = !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 19) === (given as string).slice(0, 19);
		if (data.number !== number || data.merged !== true || !dated)
			throw new GitHubError("failed", `${what}: GitHub does not say whether it merged`);
		return at;
	}

	beginPublish(): void {
		this.threads = undefined;
	}

	async pullRequest(number: number): Promise<PullRequest> {
		const { data } = await call(`read pull request #${number}`, () =>
			this.octokit.rest.pulls.get({ owner: this.owner, repo: this.repo, pull_number: number }),
		);
		return {
			repository: { owner: data.base.repo.owner.login, name: data.base.repo.name },
			number: data.number,
			title: data.title,
			...(data.user == null ? {} : { author: data.user.login }),
			url: data.html_url,
			state: data.state === "open" ? "open" : "closed",
			base: { ref: data.base.ref, sha: data.base.sha, defaultBranch: data.base.repo.default_branch },
			head: {
				ref: data.head.ref,
				sha: data.head.sha,
				...(data.head.repo == null
					? {}
					: { repository: { owner: data.head.repo.owner.login, name: data.head.repo.name } }),
				...(await this.#headWriter(data.head.ref, data.head.sha)),
			},
			fetch: { url: data.base.repo.clone_url, headRef: `refs/pull/${data.number}/head` },
		};
	}

	async #headWriter(ref: string, sha: string): Promise<Pick<PullRequest["head"], "pusher" | "writerError">> {
		const branch = `refs/heads/${ref}`;
		try {
			const pages = this.octokit.paginate.iterator(this.octokit.rest.repos.listActivities, {
				owner: this.owner,
				repo: this.repo,
				ref: branch,
				per_page: 100,
			});
			for await (const { data } of pages) {
				const push = data.find(
					(entry) => pushes.has(entry.activity_type) && entry.after === sha && entry.ref === branch,
				);
				if (push === undefined) continue;
				if (!push.actor?.login) return { writerError: "the head's push names no pushing identity" };
				return { pusher: push.actor.login };
			}
		} catch {
			return {
				writerError:
					"the head's pushing identity could not be read from GitHub's activity, which needs a token with contents: read",
			};
		}
		return { writerError: "no push, force push or branch creation in GitHub's activity names this head" };
	}

	async permission(login: string): Promise<RepositoryPermission | undefined> {
		let body: unknown;
		try {
			({ data: body } = await this.octokit.rest.repos.getCollaboratorPermissionLevel({
				owner: this.owner,
				repo: this.repo,
				username: login,
			}));
		} catch {
			return await this.ownPermission(login);
		}
		// Only a failed request falls back; a 200, whatever its body, is the collaborator endpoint's answer.
		const permission = (body as { permission?: unknown } | null)?.permission;
		return permission === "admin" ||
			permission === "maintain" ||
			permission === "write" ||
			permission === "triage" ||
			permission === "read" ||
			permission === "none"
			? permission
			: undefined;
	}

	// A cloud session's proxy refuses the collaborator endpoint. The repository's `permissions` speak for the token's
	// own user alone, so they answer only for that login, read afresh from /user and never from the cached viewer.
	private async ownPermission(login: string): Promise<RepositoryPermission | undefined> {
		try {
			const { data: viewer } = await this.octokit.rest.users.getAuthenticated();
			if (viewer.login !== login) return undefined;
			const { data } = await this.octokit.rest.repos.get({ owner: this.owner, repo: this.repo });
			if (data.full_name.toLowerCase() !== `${this.owner}/${this.repo}`.toLowerCase()) return undefined;
			const roles: unknown = data.permissions;
			if (typeof roles !== "object" || roles === null || Array.isArray(roles)) return undefined;
			const on = (role: string) => (roles as Record<string, unknown>)[role] === true;
			if (on("admin")) return "admin";
			if (on("maintain")) return "maintain";
			if (on("push")) return "write";
			if (on("triage")) return "triage";
			return on("pull") ? "read" : "none";
		} catch {
			return undefined;
		}
	}

	async postReview(draft: ReviewDraft): Promise<PostedReview> {
		const comments = draft.findings.flatMap((placed) => {
			const { placement, finding } = placed;
			if (placement.kind === "body" || finding.properties.resolution === "advisory") return [];
			const range =
				placement.kind === "lines" && placement.startLine < placement.line
					? { start_line: placement.startLine, start_side: "RIGHT" as const }
					: {};
			return [
				{
					path: finding.properties.path,
					line: placement.line,
					side: "RIGHT" as const,
					...range,
					body: ReviewComment.from(
						placed.finding,
						placed.placement,
						draft.verdict.importance(placed.finding.properties.id),
					).render({
						revision: draft.revision,
						base: draft.base,
						links: this.links,
						secret: draft.secret,
						emoji: this.emoji,
						pullRequest: draft.pullRequest,
					}),
				},
			];
		});
		const create = (body: string, inline: typeof comments) =>
			call(`post a review on pull request #${draft.pullRequest}`, () =>
				this.octokit.rest.pulls.createReview({
					owner: this.owner,
					repo: this.repo,
					pull_number: draft.pullRequest,
					commit_id: draft.revision,
					event: "COMMENT",
					body,
					comments: inline,
				}),
			);
		let created: Awaited<ReturnType<typeof create>>;
		try {
			created = await create(renderReviewBody(draft, this.links, { emoji: this.emoji }), comments);
		} catch (error) {
			// GitHub refuses the whole review with a 422 when it cannot place one comment, such as on a line an
			// outdated diff no longer has. Every finding then goes in the body, which has no line to refuse.
			if (!(error instanceof GitHubError && error.status === 422 && comments.length > 0)) throw error;
			const findings = draft.findings.map((placed) => ({ ...placed, placement: { kind: "body" as const } }));
			created = await create(
				renderReviewBody({ ...draft, findings }, this.links, { inlineRefused: true, emoji: this.emoji }),
				[],
			);
		}
		const review = created.data;
		this.viewer ??= review.user?.login;
		const posted = await call(`read review ${review.id}`, () =>
			this.octokit.paginate(this.octokit.rest.pulls.listCommentsForReview, {
				owner: this.owner,
				repo: this.repo,
				pull_number: draft.pullRequest,
				review_id: review.id,
				per_page: 100,
			}),
		);
		const threads: Record<string, string> = {};
		for (const comment of posted) {
			const found = signedMarker(comment.body, "finding", draft.revision, draft.secret);
			if (found !== undefined) threads[found.id] = String(comment.id);
		}
		return { id: String(review.id), threads };
	}

	async replyResolved(
		pullRequest: number,
		finding: ClosedFinding & { thread: string },
		revision: string,
		secret: string,
	): Promise<string | undefined> {
		await this.isThreadOpen(pullRequest, finding.thread);
		try {
			if (finding.dismissal === undefined) return await this.address(pullRequest, finding, revision, secret);
			const { data } = await call(`reply on pull request #${pullRequest}`, () =>
				this.octokit.rest.pulls.createReplyForReviewComment({
					owner: this.owner,
					repo: this.repo,
					pull_number: pullRequest,
					comment_id: Number(finding.thread),
					body: renderResolvedReply(finding, revision, secret),
				}),
			);
			return String(data.id);
		} catch (error) {
			// A deleted comment answers 404, and one on an outdated line can answer 422; either way no thread is left.
			if (error instanceof GitHubError && (error.status === 404 || error.status === 422)) return undefined;
			throw error;
		}
	}

	async findLedger(
		pullRequest: number,
		secret: string,
		recorded?: PostedLedger,
		review?: string,
	): Promise<PostedLedger | undefined> {
		const login = await this.login();
		if (recorded !== undefined) {
			const comment = await this.recordedLedger(recorded);
			// A 404 means the recorded comment is gone; a ledger created since may not be recorded yet, so scan for it.
			if (comment !== undefined) {
				const author = login ?? recorded.author;
				if (
					author === undefined ||
					comment.user?.login !== author ||
					(recorded.author !== undefined && comment.user?.login !== recorded.author)
				)
					throw new LedgerRefusal(
						"foreignPublisher",
						"the recorded ledger belongs to another publisher or its author is unknown; restore the publisher before editing it",
					);
				return this.readLedger(comment, secret);
			}
		}
		let author = login ?? recorded?.author;
		if (author === undefined && review !== undefined) {
			const { data } = await call("read the publisher's review", () =>
				this.octokit.rest.pulls.getReview({
					owner: this.owner,
					repo: this.repo,
					pull_number: pullRequest,
					review_id: Number(review),
				}),
			);
			author = data.user?.login;
		}
		if (author === undefined) return undefined;
		const comments = await call(`list ledger comments on pull request #${pullRequest}`, () =>
			this.octokit.paginate(this.octokit.rest.issues.listComments, {
				owner: this.owner,
				repo: this.repo,
				issue_number: pullRequest,
				per_page: 100,
			}),
		);
		const candidates = comments
			.filter(
				(comment) =>
					/^<!-- melian:revision=.* ledger=/.test(firstLine(comment.body)) && comment.user?.login === author,
			)
			.sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
		const signed = candidates.find((comment) => {
			const found = parseMarker(firstLine(comment.body));
			return found?.kind === "ledger" && verifyMarker(found, secret);
		});
		const chosen = signed ?? candidates[0];
		if (chosen !== undefined) return this.readLedger(chosen, secret);
		return undefined;
	}

	private async recordedLedger(recorded: PostedLedger) {
		try {
			return (
				await call("read the recorded ledger comment", () =>
					this.octokit.rest.issues.getComment({
						owner: this.owner,
						repo: this.repo,
						comment_id: Number(recorded.id),
					}),
				)
			).data;
		} catch (error) {
			if (error instanceof GitHubError && error.status === 404) return undefined;
			throw error;
		}
	}

	private readLedger(
		comment: { id: number; html_url: string; body?: string; user: { login: string } | null },
		secret: string,
	): PostedLedger {
		const body = comment.body ?? "";
		const found = parseMarker(firstLine(body));
		if (found?.kind !== "ledger" || !verifyMarker(found, secret))
			throw new LedgerRefusal(
				"unverifiable",
				"the pull request has a ledger Melian cannot verify; restore the changeset's storage, or delete the orphaned ledger comment by hand before publishing again",
			);
		const stamp = Ledger.readStamp(body);
		if (stamp === undefined)
			throw new LedgerRefusal(
				"damaged",
				"the signed ledger's stamp or visible body is missing or damaged; delete the ledger comment by hand before publishing again",
			);
		return { id: String(comment.id), url: comment.html_url, stamp, author: comment.user!.login };
	}

	async writeLedger(draft: LedgerDraft): Promise<PostedLedger> {
		const ledger = Ledger.from(draft.verdict, draft.publication, draft);
		const body = ledger.render(this.links);
		const existing = await this.findLedger(draft.pullRequest, draft.secret, draft.recorded, draft.review);
		if (existing !== undefined && !ledger.diff(existing.stamp)) return existing;
		const { data } =
			existing === undefined
				? await call("create the review ledger", () =>
						this.octokit.rest.issues.createComment({
							owner: this.owner,
							repo: this.repo,
							issue_number: draft.pullRequest,
							body,
						}),
					)
				: await call("edit the review ledger", () =>
						this.octokit.rest.issues.updateComment({
							owner: this.owner,
							repo: this.repo,
							comment_id: Number(existing.id),
							body,
						}),
					);
		return {
			id: String(data.id),
			url: data.html_url,
			stamp: ledger.stamp,
			...(data.user?.login === undefined ? {} : { author: data.user.login }),
		};
	}

	private async address(
		pullRequest: number,
		finding: ClosedFinding & { thread: string },
		revision: string,
		secret: string,
	): Promise<string | undefined> {
		const { data } = await call("read the finding to address", () =>
			this.octokit.rest.pulls.getReviewComment({
				owner: this.owner,
				repo: this.repo,
				comment_id: Number(finding.thread),
			}),
		);
		const opening = signedMarker(data.body, "finding", finding.revision, secret);
		const editable = opening?.id === finding.id && (await this.ours(data.user));
		const closed = marker(finding.addressedIn ?? revision, "resolved", finding.id, secret);
		if (editable && !data.body.split(/\r?\n/).includes(closed)) {
			const suffix = `\n\nAddressed in commit ${(finding.addressedIn ?? revision).slice(0, 12)}.\n${closed}`;
			await call("edit the addressed finding", () =>
				this.octokit.rest.pulls.updateReviewComment({
					owner: this.owner,
					repo: this.repo,
					comment_id: Number(finding.thread),
					body: data.body.slice(0, maxBodyLength - suffix.length) + suffix,
				}),
			);
		}
		const resolved = await this.resolveThread(pullRequest, finding.thread);
		return editable && resolved ? finding.thread : undefined;
	}

	async isThreadOpen(pullRequest: number, comment: string): Promise<boolean> {
		this.threads ??= this.readThreads(pullRequest);
		const thread = (await this.threads).get(comment);
		if (thread !== undefined) return !thread.isResolved;
		try {
			await call("check a finding absent from the thread listing", () =>
				this.octokit.rest.pulls.getReviewComment({
					owner: this.owner,
					repo: this.repo,
					comment_id: Number(comment),
				}),
			);
		} catch (error) {
			if (error instanceof GitHubError && error.status === 404) return false;
			throw error;
		}
		throw new GitHubError(
			"failed",
			"GitHub has the finding comment but has not listed its thread; publish again later",
		);
	}

	async resolveThread(pullRequest: number, comment: string): Promise<boolean> {
		this.threads ??= this.readThreads(pullRequest);
		const thread = (await this.threads).get(comment);
		if (thread === undefined) return this.isThreadOpen(pullRequest, comment);
		if (!thread.isResolved) {
			await call("resolve the addressed finding's thread", () =>
				this.octokit.graphql(
					`mutation($id: ID!) { resolveReviewThread(input: { threadId: $id }) { thread { id isResolved } } }`,
					{ id: thread.id },
				),
			);
			thread.isResolved = true;
		}
		return true;
	}

	private async readThreads(pullRequest: number): Promise<Map<string, { id: string; isResolved: boolean }>> {
		const threads = new Map<string, { id: string; isResolved: boolean }>();
		let cursor: string | null = null;
		const seen = new Set<string>();
		for (let pageNumber = 0; pageNumber < maxPages; pageNumber++) {
			const response: {
				repository: {
					pullRequest: {
						reviewThreads: {
							nodes: { id: string; isResolved: boolean; comments: { nodes: { databaseId: number }[] } }[];
							pageInfo: { hasNextPage: boolean; endCursor: string | null };
						};
					};
				};
			} = await call("read finding threads", () =>
				this.octokit.graphql(
					`query($owner: String!, $repo: String!, $number: Int!, $cursor: String) {
    repository(owner: $owner, name: $repo) { pullRequest(number: $number) { reviewThreads(first: 100, after: $cursor) {
     nodes { id isResolved comments(first: 1) { nodes { databaseId } } } pageInfo { hasNextPage endCursor }
    } } }
   }`,
					{ owner: this.owner, repo: this.repo, number: pullRequest, cursor },
				),
			);
			const page = response.repository?.pullRequest?.reviewThreads;
			if (!Array.isArray(page?.nodes) || typeof page.pageInfo?.hasNextPage !== "boolean")
				throw new GitHubError("failed", "GitHub returned an incomplete finding-thread page");
			for (const node of page.nodes) {
				if (
					node === null ||
					typeof node.id !== "string" ||
					typeof node.isResolved !== "boolean" ||
					!Array.isArray(node.comments?.nodes) ||
					node.comments.nodes.length !== 1 ||
					typeof node.comments.nodes[0]?.databaseId !== "number"
				)
					throw new GitHubError("failed", "GitHub returned an incomplete finding thread");
				threads.set(String(node.comments.nodes[0].databaseId), { id: node.id, isResolved: node.isResolved });
			}
			if (!page.pageInfo.hasNextPage) return threads;
			const next = page.pageInfo.endCursor;
			if (typeof next !== "string" || next.length === 0 || seen.has(next))
				throw new GitHubError("failed", "GitHub returned an invalid finding-thread cursor");
			seen.add(next);
			cursor = next;
		}
		throw new GitHubError("failed", `GitHub finding threads exceed ${maxPages} pages`);
	}

	async getStatus(
		revision: string,
		reviewedBase?: string,
	): Promise<{ readonly state: string; readonly targetUrl?: string } | undefined> {
		const statuses = await call(`read the status of ${revision}`, () =>
			this.octokit.paginate(this.octokit.rest.repos.listCommitStatusesForRef, {
				owner: this.owner,
				repo: this.repo,
				ref: revision,
				per_page: 100,
			}),
		);
		const status = statuses.find((each) => each.context === statusContext);
		const viewer = reviewedBase === undefined ? undefined : await this.login();
		return status === undefined ||
			(reviewedBase !== undefined && !status.description?.endsWith(`; base ${reviewedBase}`)) ||
			(viewer !== undefined &&
				this.viewerIsUser &&
				(status.creator?.type !== "User" || status.creator.login !== viewer))
			? undefined
			: { state: status.state, ...(status.target_url === null ? {} : { targetUrl: status.target_url }) };
	}

	async setStatus(revision: string, status: ReviewStatus, ledgerUrl?: string, reviewedBase?: string): Promise<void> {
		// Only the prose is cut: a cut suffix could leave a prefix git still accepts as the reviewed base.
		const suffix = reviewedBase === undefined ? "" : `; base ${reviewedBase}`;
		const room = maxDescription - suffix.length;
		const text = status.description.toWellFormed();
		const prose = text.length <= room ? text : `${text.slice(0, room - 1).replace(/[\ud800-\udbff]$/, "")}…`;
		const description = `${prose}${suffix}`;
		await call(`set the status of ${revision}`, () =>
			this.octokit.rest.repos.createCommitStatus({
				owner: this.owner,
				repo: this.repo,
				sha: revision,
				state: status.state,
				description,
				context: statusContext,
				...(ledgerUrl === undefined ? {} : { target_url: ledgerUrl }),
			}),
		);
	}

	async findPublished(
		pullRequest: number,
		revision: string,
		wanted: { readonly fingerprint: string; readonly round: number },
		secret: string,
	): Promise<PublishedMarkers> {
		const page = { owner: this.owner, repo: this.repo, pull_number: pullRequest, per_page: 100 };
		const [reviews, comments] = await Promise.all([
			call(`list reviews on pull request #${pullRequest}`, () =>
				this.publicationPages(this.octokit.rest.pulls.listReviews, page, "review"),
			),
			call(`list review comments on pull request #${pullRequest}`, () =>
				this.publicationPages(this.octokit.rest.pulls.listReviewComments, page, "comment"),
			),
		]);
		// The first post carrying a marker is Melian's: anyone can copy a signed marker, but only after Melian posted it.
		let review: string | undefined;
		for (const each of reviews) {
			const opening = signedMarker(each.body, "verdict", revision, secret);
			// The round as well as the verdict: a verdict that recurs at a head must not find its earlier review.
			if (opening?.id === wanted.fingerprint && opening.round === wanted.round && (await this.ours(each.user))) {
				review = String(each.id);
				break;
			}
		}
		// A finding counts as listed when a review by the publisher's own login holds its signed marker, whatever that
		// review's revision or body. That login is the trust root and can post anything, so a marker it forges gains
		// nothing; a finding the size limit cut is in no body. With no known publisher nothing counts.
		const listed = new Set<string>();
		for (const each of reviews) {
			const me = await this.login();
			if (me === undefined || each.user?.login !== me) continue;
			for (const found of markersIn(each.body))
				if (found.kind === "finding" && verifyMarker(found, secret)) listed.add(found.id);
		}
		const threads: Record<string, string> = {};
		const replies: Record<string, string> = {};
		const roots = new Map<number, { id: string; author: string }>();
		for (const comment of comments) {
			if (typeof comment.in_reply_to_id === "number") continue;
			const opening = parseMarker(firstLine(comment.body));
			if (
				opening?.kind !== "finding" ||
				!verifyMarker(opening, secret) ||
				!(await this.ours(comment.user)) ||
				!comment.user
			)
				continue;
			roots.set(comment.id, { id: opening.id, author: comment.user.login });
			// A finding can have roots in several reviews at one head; only the recovered review's own count.
			if (opening.revision === revision && String(comment.pull_request_review_id) === review)
				threads[opening.id] ??= String(comment.id);
		}
		for (const comment of comments) {
			const root = roots.get(comment.in_reply_to_id ?? comment.id);
			if (root === undefined || comment.user?.login !== root.author) continue;
			for (const resolved of markersIn(comment.body)) {
				if (resolved.kind !== "resolved" || resolved.id !== root.id || !verifyMarker(resolved, secret)) continue;
				if (comment.in_reply_to_id == null && resolved.dismissal !== undefined) continue;
				replies[replyKey(resolved.id, String(comment.in_reply_to_id ?? comment.id), resolved.dismissal)] ??= String(
					comment.id,
				);
			}
		}
		return { ...(review === undefined ? {} : { review }), threads, replies, listed: [...listed] };
	}

	private async publicationPages<
		R extends Octokit["rest"]["pulls"]["listReviews"] | Octokit["rest"]["pulls"]["listReviewComments"],
	>(
		endpoint: R,
		parameters: { owner: string; repo: string; pull_number: number; per_page: number },
		kind: "review" | "comment",
	): Promise<Awaited<ReturnType<R>>["data"]> {
		const guarded = Object.assign(
			async (options: Parameters<R>[0]) => {
				const response = await endpoint(options);
				if (!Array.isArray(response.data) || !response.data.every((record) => publicationRecord(record, kind)))
					throw new GitHubError("failed", "GitHub returned an incomplete publication page");
				return response;
			},
			{ endpoint: endpoint.endpoint, defaults: endpoint.defaults },
		);
		const all = [];
		let count = 0;
		for await (const page of this.octokit.paginate.iterator(guarded, parameters)) {
			count++;
			if (typeof page.url !== "string" || (count > 1 && page.data.length === 0))
				throw new GitHubError("failed", "GitHub returned an incomplete publication page");
			if (count >= maxPages && page.headers.link?.includes('rel="next"'))
				throw new GitHubError("failed", `GitHub publication exceeds ${maxPages} pages`);
			all.push(...page.data);
		}
		return all as Awaited<ReturnType<R>>["data"];
	}

	async login(): Promise<string | undefined> {
		this.asked ??= this.octokit.rest.users.getAuthenticated().then(
			({ data }) => {
				this.viewer ??= data.login;
				this.viewerIsUser = data.type === "User";
			},
			() => {},
		);
		await this.asked;
		return this.viewer;
	}

	// A filter, never the proof: the signature is. An installation token cannot read /user, and a crash between a post
	// and its record must still find the post.
	private async ours(author: { login: string } | null | undefined): Promise<boolean> {
		const me = await this.login();
		return me === undefined || author?.login === me;
	}
}

/** Creates a {@link GitHubProvider}, as `new GitHubProvider(options)` does. */
export function createGitHubProvider(options: GitHubProviderOptions): GitHubProvider {
	return new GitHubProvider(options);
}
