import { createHmac, timingSafeEqual } from "node:crypto";
import {
	type ClosedFinding,
	describeBudgetEnd,
	describeInheritance,
	describeKind,
	describeLineage,
	describeStoppedShort,
	dismissalVersion,
	type Finding,
	type Placement,
	Rendering,
	type ReviewDraft,
	type Verdict,
	type Verification,
	verifierMark,
	visibleText,
} from "@melian-agent/core";

/** Where a revision's posts link to: the repository's web address, such as `https://github.com/owner/repo`. */
export interface RepositoryLinks {
	readonly web: string;
}

/** What a marker carries: a finding's thread, a review's verdict, or a reply that resolves a finding. */
export type MarkerKind = "finding" | "verdict" | "resolved" | "ledger";

/** What a marker carries beyond its kind and ID. */
export interface MarkerDetail {
	/** On a review's body, the review's round at the revision. */
	readonly round?: number;
	/** On a reply giving a dismissal, the dismissal's version. */
	readonly dismissal?: string;
}

/** A marker parsed from a post: the revision it belongs to, what it carries, and its signature. */
export interface Marker extends MarkerDetail {
	readonly revision: string;
	readonly kind: MarkerKind;
	/** The finding's ID, or for `verdict` the verdict's fingerprint. */
	readonly id: string;
	readonly sig: string;
}

// What a marker says, as it is signed.
function claim(kind: MarkerKind, id: string, { round, dismissal }: MarkerDetail): string {
	return `${kind}=${id}${round === undefined ? "" : ` round=${round}`}${dismissal === undefined ? "" : ` dismissal=${dismissal}`}`;
}

function signature(secret: string, revision: string, carries: string): string {
	return createHmac("sha256", Buffer.from(secret, "hex")).update(`${revision}|${carries}`).digest("hex").slice(0, 32);
}

/**
 * The hidden marker that opens every post: `<!-- melian:revision=<sha> <kind>=<id> sig=<signature> -->`, where kind is
 * `finding` on a finding's comment, `verdict` on a review's body, and `resolved` on a reply. A review's marker also
 * carries its round, `verdict=<fingerprint> round=<n>`, since one verdict can recur at a head, and a reply giving a
 * dismissal carries the dismissal's version, `resolved=<id> dismissal=<version>`, since a reason can change. The signature is the
 * first 32 hex digits of HMAC-SHA256, keyed with the changeset's publisher secret, over `<sha>|` and everything between
 * the revision and `sig=`. A rerun reads markers back to find what it already posted, and trusts one only when its
 * signature verifies.
 */
export function marker(
	revision: string,
	kind: MarkerKind,
	id: string,
	secret: string,
	detail: MarkerDetail = {},
): string {
	const carries = claim(kind, id, detail);
	return `<!-- melian:revision=${revision} ${carries} sig=${signature(secret, revision, carries)} -->`;
}

const markerLine =
	/^<!-- melian:revision=([0-9a-f]{40,64}) (finding|verdict|resolved|ledger)=([0-9a-f]{16})(?: round=([1-9][0-9]{0,8}))?(?: dismissal=([0-9a-f]{16}))? sig=([0-9a-f]{32}) -->$/;

/**
 * The marker on a line of its own, or `undefined`. Untrusted text cannot start a line with one; see
 * {@link renderProse}. A parsed marker proves nothing until {@link verifyMarker} accepts it.
 */
export function parseMarker(line: string): Marker | undefined {
	const match = markerLine.exec(line.trim());
	if (match === null) return undefined;
	const round = match[4] === undefined ? {} : { round: Number(match[4]) };
	const dismissal = match[5] === undefined ? {} : { dismissal: match[5] };
	return { revision: match[1]!, kind: match[2] as MarkerKind, id: match[3]!, ...round, ...dismissal, sig: match[6]! };
}

/**
 * Whether `secret` signed `found`. Anyone who can read a post can copy its marker, but a copy names only what Melian
 * already posted, under the same kind and round, so it cannot hide anything Melian has yet to post.
 */
export function verifyMarker(found: Marker, secret: string): boolean {
	const expected = Buffer.from(signature(secret, found.revision, claim(found.kind, found.id, found)), "hex");
	return timingSafeEqual(expected, Buffer.from(found.sig, "hex"));
}

/** Every marker standing on a line of its own in `body`, in order. */
export function markersIn(body: string): Marker[] {
	return body.split(/\r?\n/).flatMap((line) => {
		const found = parseMarker(line);
		return found === undefined ? [] : [found];
	});
}

/**
 * Finding text as inert text: never live markdown or HTML. Finding text comes from a lens that read a change its author
 * controls, and Melian posts it from the maintainer's account, so a link, an image, a heading, a fence, a mention, or
 * an issue reference in it would render as the maintainer's own. HTML is escaped, so no marker can be forged; every
 * markdown control character is backslash-escaped, after runs of three or more backticks or tildes collapse to one; and
 * a word joiner (U+2060) follows `@` and precedes the digits of `#123` and `owner/repo#123`, so nobody is notified and
 * nothing is cross-referenced. Line breaks stay, since an explanation may run over several lines.
 */
export function renderProse(text: string): string {
	return text
		.replace(/(`{3,}|~{3,})/g, (run) => run[0]!)
		.replace(/\\/g, "\\\\")
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/[*_[\]()#!|~`]/g, "\\$&")
		.replace(/@(?=[\p{L}\p{N}_-])/gu, "@\u2060")
		.replace(/\\#(?=\d)/g, "\\#\u2060")
		.replace(/:(?=\/\/)/g, ":\u2060")
		.replace(/www\./gi, (match) => `${match.slice(0, -1)}\u2060.`)
		.replace(/\bGH-(?=\d)/gi, (match) => `${match}\u2060`);
}

const controls = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;

// A code span, for paths and rule IDs. Control characters are shown as \uXXXX, so a path holding a line break cannot
// start a line of its own, and the fence is longer than any run of backticks inside.
export function code(text: string): string {
	const visible = text.replace(controls, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
	const longest = Math.max(0, ...(visible.match(/`+/g) ?? []).map((run) => run.length));
	const fence = "`".repeat(longest + 1);
	const pad = visible.startsWith("`") || visible.endsWith("`") ? " " : "";
	return `${fence}${pad}${visible}${pad}${fence}`;
}

function short(revision: string): string {
	return revision.slice(0, 12);
}

function plural(count: number, noun: string): string {
	return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function lineSpan(start: number, end: number): string {
	return end === start ? `line ${start}` : `lines ${start}-${end}`;
}

/** A link to `path` at `revision`, on lines `start` to `end`. */
export function blobUrl(links: RepositoryLinks, revision: string, path: string, start: number, end = start): string {
	// encodeURIComponent leaves `!'()*`, and a `)` ends a markdown link's destination; only unreserved characters stay.
	const segment = (part: string) =>
		encodeURIComponent(part).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
	const encoded = path.split("/").map(segment).join("/");
	return `${links.web}/blob/${revision}/${encoded}#L${start}${end === start ? "" : `-L${end}`}`;
}

/** What a finding's comment needs to render: the head reviewed, the base its deleted lines are read from, where its links point, and the changeset's publisher secret, which signs its marker. */
export interface CommentContext {
	readonly revision: string;
	readonly base: string;
	readonly links: RepositoryLinks;
	readonly secret: string;
	/** Show each mark's emoji beside its word, as `publish.emoji: on` asks. On by default. */
	readonly emoji?: boolean;
	/** The pull request the comment posts on, which its `melian dismiss` commands name. */
	readonly pullRequest?: number;
}

/**
 * A finding as a pull request shows it: an inline comment on the line its placement names, or, for a finding in a file
 * the change does not touch, a section of the review's body. Advisories render as short body entries.
 * Each opens with the finding's marker.
 */
export class ReviewComment {
	readonly finding: Finding;
	readonly placement: Placement;
	/** Set for a member of "Pre-existing, important": whether this revision raises it or an earlier one did. */
	readonly important: "new" | "carried" | undefined;

	private constructor(finding: Finding, placement: Placement, important: "new" | "carried" | undefined) {
		this.finding = finding;
		this.placement = placement;
		this.important = important;
	}

	/**
	 * The comment for `finding` at `placement`; in the review's body unless placed. `important` is the finding's state
	 * under "Pre-existing, important", when it is a member, which the comment then names.
	 */
	static from(
		finding: Finding,
		placement: Placement = { kind: "body" },
		important?: "new" | "carried",
	): ReviewComment {
		return new ReviewComment(finding, placement, important);
	}

	/**
	 * The comment's markdown. A finding anchored to the nearest changed line links to where it is; one in the body
	 * links to its lines. Evidence links to its lines at the commit it was read from.
	 */
	render(context: CommentContext): string {
		const { finding, placement } = this;
		const { revision, links } = context;
		const { path, id } = finding.properties;
		const target = context.pullRequest === undefined ? undefined : `#${context.pullRequest}`;
		const [start, end] = finding.lines();
		const link = `[${code(path)} ${lineSpan(start, end)}](${blobUrl(links, revision, path, start, end)})`;
		const where =
			placement.kind === "body"
				? [link, ""]
				: placement.kind === "nearest"
					? [`This finding is at ${link}, outside the diff, so it is anchored to the nearest changed line.`, ""]
					: [];
		const lowered = finding.lowered({ includeTrustFloor: false });
		const moved = lowered === undefined ? [] : [`**Lowered from ${lowered.from}:** ${inline(lowered.reason)}`];
		const heading =
			this.important === undefined
				? []
				: [
						`**Pre-existing, important**, ${this.important === "new" ? "new on this revision" : "carried from an earlier revision"}. It predates this change and does not block it.`,
						"",
					];
		const rendering = new Rendering({ emoji: context.emoji !== false });
		// Check names come from the change's own lenses, so the status line is inert text like the rest.
		const status = finding
			.statusSegments(rendering)
			.map((segment) => renderProse(segment))
			.join(" | ");
		if (finding.properties.resolution === "advisory") {
			// A protected refutation held at an advisory floor keeps the verifier's reason and its floor note, so the
			// entry says why a refuted finding still posts.
			const notes = finding.trustFloorNotes();
			const verification = finding.properties.verification;
			const held = [
				...(notes.length === 0
					? []
					: [
							...(verification === undefined ? [] : [this.#verifier(verification, rendering)]),
							...notes.map(inline),
						]),
				...finding.likelyDismissalNotes(target, code),
			].map((line) => `  ${line}`);
			return [
				marker(revision, "finding", id, context.secret),
				...heading,
				`- ${status}: [${code(`${path}:${start}`)}](${blobUrl(links, revision, path, start, end)}) ${code(finding.ruleId)}: ${inline(finding.message.text)} | Finding ${code(id)}`,
				...held,
			].join("\n");
		}
		const verification = finding.properties.verification;
		const judged =
			verification === undefined
				? []
				: [
						this.#verifier(verification, rendering),
						"",
						...(verification.correction === undefined
							? []
							: [`**Correction:** ${inline(verification.correction)}`, ""]),
					];
		return [
			marker(revision, "finding", id, context.secret),
			...where,
			...heading,
			status,
			"",
			...judged,
			...moved.flatMap((line) => [line, ""]),
			...[...finding.trustFloorNotes().map(inline), ...finding.likelyDismissalNotes(target, code)].flatMap(
				(line) => [line, ""],
			),
			...this.#text(context),
			"",
			`Rule ${code(finding.ruleId)} | Finding ${code(id)}`,
		].join("\n");
	}

	// The headline once, then the parts the finding has, leaving out one it does not: a deterministic finding has no
	// failure scenario or evidence.
	#text(context: CommentContext): string[] {
		const { finding } = this;
		const { explanation, failureScenario } = finding.properties;
		const { headline, what } = finding.headline();
		return [
			`**${renderProse(headline)}**`,
			"",
			...(what === undefined ? [] : [`**What:** ${renderProse(what)}`, ""]),
			`**Why here:** ${renderProse(explanation.whyHere)}`,
			...(failureScenario === undefined ? [] : ["", `**Failure scenario:** ${renderProse(failureScenario)}`]),
			...this.#evidence(context),
			"",
			`**What to do:** ${renderProse(explanation.whatToDo)}`,
		];
	}

	// The verifier writes its reasons from code the author controls, so each is one inert line, as in the ledger.
	#verifier(verification: Verification, rendering: Rendering): string {
		return `${rendering.emoji ? `${verifierMark.emoji} ` : ""}**Verified:** ${code(verification.model)}: ${inline(verification.reason)}`;
	}

	// Each evidence location links to its lines at the commit it was read from, rather than quoting the code. A base
	// location says the change deleted its lines only when Melian found so when it read them.
	#evidence({ revision, base, links }: CommentContext): string[] {
		const { evidence } = this.finding.properties;
		if (evidence === undefined) return [];
		const items = evidence.map(({ file, startLine, endLine = startLine, role, revision: side, deleted }) => {
			const at = side === "base" ? base : revision;
			const link = `[${code(file)} ${lineSpan(startLine, endLine)}](${blobUrl(links, at, file, startLine, endLine)})`;
			const where = side === "base" ? (deleted === true ? ", deleted by this change" : ", at the base") : "";
			return `- ${role}: ${link}${where}`;
		});
		return ["", "**Evidence:**", "", ...items];
	}
}

const statusWords: Readonly<Record<Verdict["status"], string>> = {
	passed: "passed",
	findings: "findings",
	"not-reviewed": "not reviewed",
};

/**
 * The body of a revision's review: the verdict, the checks that left the committed routes and what put them there, the
 * checks that did not run, a lens its budget ended among them, any
 * lens its budget ended that its level counts as run, advisories and findings in files the change does not touch,
 * each under its own marker, and resolved and dismissed findings that had no thread to reply in, each dismissed one
 * with its reason.
 */
export function renderReviewBody(draft: ReviewDraft, links: RepositoryLinks, options: ReviewBodyOptions = {}): string {
	const { verdict, revision, secret } = draft;
	const limit = options.limit ?? maxBodyLength;
	const status = `**${statusWords[verdict.status]}${verdict.blocking ? ", blocking" : ""}**`;
	const parts = [
		`${marker(revision, "verdict", draft.fingerprint, secret, { round: draft.round })}\nMelian reviewed ${code(short(revision))}: ${status}.`,
	];
	// A member of "Pre-existing, important" that only its floor lifted is listed and counted nowhere, so the summary
	// reads as it did before the heading existed.
	const tallied = verdict.counted();
	const counts = (["block", "acknowledge", "advisory"] as const).flatMap((resolution) => {
		const count = tallied.filter((finding) => finding.properties.resolution === resolution).length;
		return count === 0 ? [] : [`${count} ${resolution}`];
	});
	const shown = tallied.length;
	const posted = new Set(draft.findings.flatMap(({ finding }) => finding.reportIds()));
	const earlier = new Set(draft.listed);
	// An earlier body listed it, so this one counts it; one a size limit cut was never seen and is listed again.
	const seen = (finding: Finding) => !posted.has(finding.id) && earlier.has(finding.id);
	// An advisory asks for no action, so a review of advisories alone says nothing needs attention. A review that is not
	// complete has not shown that, so it keeps the plain count.
	const quiet =
		verdict.status === "findings" && tallied.every((finding) => finding.properties.resolution === "advisory");
	const carriedOver = tallied.filter(seen).length;
	const summary =
		shown === 0
			? ["No findings need attention."]
			: quiet
				? [
						`No blocking findings, ${advisories(shown)}${carriedOver > 0 ? `, ${carriedOver} carried from earlier` : ""}.`,
					]
				: [
						`${plural(shown, "finding")} ${shown === 1 ? "needs" : "need"} attention: ${counts.join(", ")}.`,
						...(draft.stillOpen > 0
							? [
									`${draft.stillOpen} of them ${draft.stillOpen === 1 ? "was" : "were"} posted on an earlier revision.`,
								]
							: []),
					];
	parts.push(summary.join(" "));
	// The status check can rest on other reviews too, so this line is this review's own. Both fold for a reader who wants to
	// dig in. Everything above the fold is bounded and everything after it is not, and a cut to GitHub's limit trims from
	// the end, so it never reaches them.
	const reviewStatus = verdict.reviewStatus();
	const verified =
		verdict.all().some((finding) => finding.properties.verification !== undefined) ||
		[...(verdict.ran ?? []), ...verdict.notRun].some((check) => check.name === "verifier");
	parts.push(
		folded(
			"Verification and status",
			[
				...(verified
					? [
							`Verification: ${verdict.verificationSummary()}; ${plural(verdict.refuted?.length ?? 0, "refuted finding")} not posted.`,
						]
					: []),
				`This review alone: ${reviewStatus.state} (${inline(capped(reviewStatus.description))}${[...reviewStatus.description].length > statusLength ? `; ${code(`melian findings "#${draft.pullRequest}"`)} shows it whole` : ""}).`,
			].join("\n\n"),
		),
	);
	parts.push(...new Set(tallied.flatMap((finding) => finding.trustFloorNotes().slice(0, 1)).map(inline)));
	// A lens's other notes are for tuning Melian and stay in the ledger's run details; a caveat narrows the whole review.
	const caveats = new Set([...(verdict.ran ?? []), ...verdict.notRun].flatMap((check) => check.caveats ?? []));
	parts.push(...[...caveats].map((caveat) => `Reach: ${inline(caveat)}.`));
	if (verdict.counted().some((finding) => finding.properties.resolution === "acknowledge")) {
		parts.push(
			`Dismiss unresolved acknowledgements with a reason, then publish. Use ${code(`melian dismiss "#${draft.pullRequest}" <id> --kind <kind> --reason <text>`)} for this pull request.`,
		);
	}
	if (verdict.dismissed.length > 0) {
		// Dismissals that share a reason are one decision, so the reason is said once, above the findings it covers.
		const dismissals = verdict.dismissals();
		const reasons = new Map<string, typeof dismissals>();
		for (const each of dismissals) {
			const reason = each.dismissal?.reason ?? "No reason stored.";
			reasons.set(reason, [...(reasons.get(reason) ?? []), each]);
		}
		const lines = [...reasons].flatMap(([reason, covered]) => {
			const named = ({ id, ruleId, path, dismissal }: (typeof covered)[number]) =>
				`${code(id)} ${code(ruleId)} in ${code(path)}${describeInheritance(dismissal ?? {}, code)}${describeKind(dismissal ?? {}, code)}`;
			if (covered.length === 1) return [`- ${named(covered[0]!)}: ${inline(reason)}`];
			return [`- ${inline(reason)}`, ...covered.map((finding) => `  - ${named(finding)}`)];
		});
		parts.push(
			folded(
				`${dismissals.length} dismissed, ${plural(reasons.size, "reason")}`,
				["Dismissals attested by this publication:", "", ...lines].join("\n"),
			),
		);
	}
	// A check off the committed routes ran under a maintainer's own choice, so it leads, before anything else said.
	const routed = [...(verdict.ran ?? []), ...verdict.notRun].flatMap(({ name, lineage }) =>
		lineage === undefined ? [] : [`- ${code(name)} ${inline(describeLineage(lineage))}`],
	);
	if (routed.length > 0) parts.push(["Checks that left the committed routes:", "", ...routed].join("\n"));
	const provisional = verdict.notRun.filter((check) => check.status === "provisional");
	if (provisional.length > 0) {
		const checks = provisional.map(({ name, reason }) => `- ${code(name)}: ${inline(reason ?? "")}`);
		parts.push(["Provisional, not yet approving:", "", ...checks].join("\n"));
	}
	const notRun = verdict.notRun.filter((check) => check.status !== "provisional");
	if (notRun.length > 0) {
		const checks = notRun.map(({ name, status: ran, reason, budgetEnded }) => {
			const ended = budgetEnded === undefined ? [] : [describeBudgetEnd(budgetEnded)];
			const why = [...ended, ...(reason === undefined ? [] : [reason])].join("; ") || undefined;
			return `- ${code(name)} ${ran}${why === undefined ? "" : `: ${inline(why)}`}`;
		});
		parts.push(["Checks that did not run:", "", ...checks].join("\n"));
	}
	const counted = (verdict.ran ?? []).flatMap((check) => {
		const short = describeStoppedShort(check);
		return short.length === 0 ? [] : [`- ${code(check.name)}: ${inline(short.join("; "))}`];
	});
	if (counted.length > 0) {
		parts.push(["Lenses that stopped short, counted with the findings they reported:", "", ...counted].join("\n"));
	}
	const named = (finding: ClosedFinding) => `- ${code(finding.ruleId)} in ${code(finding.path)} line ${finding.line}`;
	const resolved = draft.resolved.filter((finding) => finding.dismissal === undefined).map(named);
	if (resolved.length > 0) parts.push(["Resolved since the last review:", "", ...resolved].join("\n"));
	const dismissed = draft.resolved.flatMap((finding) =>
		finding.dismissal === undefined
			? []
			: [
					`${named(finding)}${describeInheritance(finding.dismissal, code)}${describeKind(finding.dismissal, code)}: ${inline(finding.dismissal.reason)}`,
				],
	);
	if (dismissed.length > 0) parts.push(["Dismissed since the last review:", "", ...dismissed].join("\n"));
	const carried = new Set(draft.carried);
	const inBody = [
		...draft.findings.filter(
			({ finding, placement }) => placement.kind === "body" || finding.properties.resolution === "advisory",
		),
		...verdict.findings.advisory
			.filter((finding) => !posted.has(finding.id) && !earlier.has(finding.id))
			.map((finding) => ({ finding })),
		...verdict
			.attention()
			.filter(
				(finding) =>
					carried.has(finding.id) && !posted.has(finding.id) && finding.properties.resolution !== "advisory",
			)
			.map((finding) => ({ finding })),
	];
	const render = ({ finding }: { readonly finding: Finding }) =>
		ReviewComment.from(finding, { kind: "body" }, verdict.importance(finding.id)).render({
			revision,
			base: draft.base,
			links,
			secret,
			emoji: options.emoji,
			pullRequest: draft.pullRequest,
		});
	// A finding that asks for action stays open; an advisory asks for none, so it folds under its count.
	const open = inBody.filter(({ finding }) => finding.properties.resolution !== "advisory").map(render);
	const listed = inBody.filter(({ finding }) => finding.properties.resolution === "advisory").map(render);
	const sections = [...open, ...listed];
	const heading = options.inlineRefused
		? "### Findings\n\nGitHub refused this review's inline comments, so every finding is listed here."
		: "### Advisories and findings carried or outside the diff";
	const assemble = (kept: number, note?: string) => {
		const shown = open.slice(0, kept);
		const fits = listed.slice(0, Math.max(0, kept - open.length));
		return [
			...parts,
			...(shown.length > 0 ? [heading, ...shown] : []),
			...(fits.length > 0 ? [folded(advisories(fits.length), fits.join("\n\n"))] : []),
			...(note === undefined ? [] : [note]),
		].join("\n\n");
	};
	const whole = assemble(sections.length);
	if (whole.length <= limit) return whole;
	// GitHub refuses a body over its limit, and the summary and the marker matter more than the last findings.
	const all = `\`melian findings "#${draft.pullRequest}"\` lists them all.`;
	for (let kept = sections.length - 1; kept >= 0; kept--) {
		const cut = sections.length - kept;
		const body = assemble(kept, `${plural(cut, "finding")} did not fit in this review; ${all}`);
		if (body.length <= limit) return body;
	}
	// A cut inside a fold closes it, so the note stays outside every fold; room for the close is kept either way.
	const note = `This review was cut to fit GitHub's limit; ${all}`;
	const close = "\n\n</details>";
	const room = assemble(0).slice(0, limit - note.length - close.length - 2);
	const kept = room.slice(0, Math.max(room.lastIndexOf("\n"), 0));
	const unclosed = kept.lastIndexOf("<details>") > kept.lastIndexOf("</details>");
	return `${kept}${unclosed ? close : ""}\n\n${note}`;
}

/** GitHub refuses a review body, or a comment, longer than this many characters. */
export const maxBodyLength = 65_536;

/** How {@link renderReviewBody} renders. */
export interface ReviewBodyOptions {
	/** GitHub refused the review's inline comments, so every finding is in the body. */
	readonly inlineRefused?: boolean;
	/** The longest body to render; GitHub's {@link maxBodyLength} by default. */
	readonly limit?: number;
	/** Show each finding's emojis, as `publish.emoji: on` asks. On by default. */
	readonly emoji?: boolean;
}

/**
 * The reply in a resolved finding's thread: that the revision no longer reports it, or, for a dismissed finding, that it
 * was dismissed and why. The reason goes through {@link renderProse}, and the dismisser is left out: the reply is posted
 * from the publisher's account, and the dismisser Melian records is a git identity, whose email does not belong on a
 * pull request.
 */
export function renderResolvedReply(finding: ClosedFinding, revision: string, secret: string): string {
	const version = finding.dismissal === undefined ? {} : { dismissal: dismissalVersion(finding.dismissal) };
	const head = marker(revision, "resolved", finding.id, secret, version);
	if (finding.dismissal !== undefined) {
		return `${head}\nDismissed at ${code(short(revision))}${describeInheritance(finding.dismissal, code)}${describeKind(finding.dismissal, code)}: ${inline(finding.dismissal.reason)}`;
	}
	return `${head}\nResolved at ${code(short(revision))}: this revision no longer reports ${code(finding.ruleId)} here.`;
}

// The most of a status description the fold shows: a check's reason can run to any length.
const statusLength = 200;

function capped(text: string): string {
	const characters = [...text];
	return characters.length <= statusLength ? text : `${characters.slice(0, statusLength).join("")}…`;
}

function advisories(count: number): string {
	return `${count} ${count === 1 ? "advisory" : "advisories"}`;
}

// A section the reader opens only to dig in, under a summary that is a count and a noun.
function folded(summary: string, body: string): string {
	return `<details>\n<summary>${summary}</summary>\n\n${body}\n\n</details>`;
}

// Prose on one line, for a list item or a reply's single line.
export function inline(text: string): string {
	return renderProse(visibleText(text.replace(/\r\n?|\n/g, " ")));
}
