import type { Finding, Verdict } from "@melian-agent/core";
import type { Publication } from "./publish.ts";
import type { Vouched } from "./store-findings.ts";

/** Why Pi's credential store could not serve a credential. */
export type PiCredentialsErrorCode = "unreadable" | "invalid" | "readOnly";

/** Pi's `auth.json` could not be read, holds something other than credentials, or would need writing. `path` names it. */
export class PiCredentialsError extends Error {
	readonly code: PiCredentialsErrorCode;
	readonly path: string;

	constructor(code: PiCredentialsErrorCode, path: string, message: string, options: { cause?: unknown } = {}) {
		super(message, { cause: options.cause });
		this.name = "PiCredentialsError";
		this.code = code;
		this.path = path;
	}
}

/** Why a named credential could not be used: its command failed, its source gave nothing, its bearer expired, or its provider accepts no supported auth. */
export type CredentialErrorCode = "commandFailed" | "noValue" | "tokenExpired" | "unknownProvider" | "unsupportedAuth";

/**
 * A named credential from a secrets file could not be read: its command failed or timed out, or its source gave an
 * empty value or expired bearer. `credential` and `file` name it; the message never quotes what the command printed.
 */
export class CredentialError extends Error {
	readonly code: CredentialErrorCode;
	readonly credential: string;
	readonly file: string;

	constructor(code: CredentialErrorCode, message: string, options: { credential: string; file: string }) {
		super(message);
		this.name = "CredentialError";
		this.code = code;
		this.credential = options.credential;
		this.file = options.file;
	}
}

/** Why a review could not be published. */
export type PublishErrorCode =
	| "staleReview"
	| "staleTarget"
	| "notReviewed"
	| "notPublishable"
	| "notInstalled"
	| "publishFailed";

/**
 * A review could not be published. `pullRequest` names the pull request and `revision` the head commit involved. What
 * was posted before a `publishFailed` is recorded, so publishing again resumes rather than repeats.
 */
export class PublishError extends Error {
	readonly code: PublishErrorCode;
	readonly pullRequest: number;
	readonly revision: string;
	/** Dismissals attested by rounds posted before the failure. */
	readonly attestations: Publication["attestations"];

	constructor(
		code: PublishErrorCode,
		message: string,
		options: { pullRequest: number; revision: string; cause?: unknown; attestations?: Publication["attestations"] },
	) {
		super(message, { cause: options.cause });
		this.name = "PublishError";
		this.code = code;
		this.pullRequest = options.pullRequest;
		this.revision = options.revision;
		this.attestations = options.attestations ?? [];
	}
}

/** Why a review could not run or finish. */
export type ReviewErrorCode =
	| "missingPolicy"
	| "noAvailableModel"
	| "notInstalled"
	| "lensFailed"
	| "verifierFailed"
	| "allModelsFailed"
	| "adjudicationFailed"
	| "foreignCheckRun"
	| "superseded";

/**
 * A review could not run or finish. `lenses` names the lenses involved, `models` the models tried when every model of
 * a tier failed, and `findings` what was reported anyway. `verdict`, when adjudication ran, is the `not-reviewed`
 * verdict it recorded.
 */
export class ReviewError extends Error {
	readonly code: ReviewErrorCode;
	readonly lenses: readonly string[];
	readonly models: readonly string[];
	readonly findings: readonly Finding[];
	readonly verdict?: Verdict;
	/** The review's long-log warning for the decision index, for a review that failed after giving a reviewer the index. */
	readonly decisionIndexWarning?: string;
	/** Each dismissal the review's record export left out, for a review that failed after it exported its round. */
	readonly unshared: readonly { readonly finding: string; readonly code: UnsharedCode }[];

	constructor(
		code: ReviewErrorCode,
		message: string,
		options: {
			lenses: readonly string[];
			models?: readonly string[];
			findings?: readonly Finding[];
			verdict?: Verdict;
			decisionIndexWarning?: string;
			unshared?: readonly { readonly finding: string; readonly code: UnsharedCode }[];
			cause?: unknown;
		},
	) {
		super(message, { cause: options.cause });
		this.name = "ReviewError";
		this.code = code;
		this.lenses = options.lenses;
		this.models = options.models ?? [];
		this.findings = options.findings ?? [];
		if (options.verdict !== undefined) this.verdict = options.verdict;
		if (options.decisionIndexWarning !== undefined) this.decisionIndexWarning = options.decisionIndexWarning;
		this.unshared = options.unshared ?? [];
	}
}

/** Why a finding could not be dismissed, or why its verdict was not decided again afterwards. */
export type DismissErrorCode =
	| "notReviewed"
	| "unknownFinding"
	| "notOwn"
	| "refutedFinding"
	| "noSuchFile"
	| "notPlanted"
	| "stillThere"
	| "addsText"
	| "nowhereShown"
	| "tooManyPlaces"
	| "notInstalled"
	| "adjudicationFailed"
	| "madeWithoutStore"
	| "storeFailed"
	| "reviewChanged"
	| "notNewest"
	| "noneDismissed";

/** Why a dismissal has no shared record: one of the {@link DismissErrorCode} values an export reports and goes on. */
export type UnsharedCode = "madeWithoutStore";

/**
 * A dismissal could not be recorded: `notReviewed` when no verdict is stored for the revision, `unknownFinding` when the
 * verdict, or the store, holds no finding with the ID, `notOwn` when a round with a basis shows it from the shared records
 * alone, `refutedFinding` when a verifier refuted it, `noSuchFile` when the head holds no regular file at a mitigating
 * path, `notPlanted` when a finding other than planted text is called removed, `stillThere` when planted text called
 * removed is in the change as it was reported, `vouched` then being what a person who vouches for this version is shown,
 * `addsText` when a person vouches for text the change itself adds, `nowhereShown` for text it shows nowhere, `tooManyPlaces`
 * for text in more places than one dismissal lists, and `notInstalled` when the harness cannot adjudicate. `adjudicationFailed`
 * means the dismissal was recorded but the verdict was not decided again; the next review of the revision decides it.
 * `madeWithoutStore` means a dismissal was
 * made with no record store, so no record names the rounds its host held then, and none is shared; `melian dismiss
 * --records` shares it. `storeFailed` means the record store given failed, so nothing was recorded, on the host or in
 * the store. `reviewChanged` means a review of the revision changed the finding's sightings while the dismissal read the
 * files they cite, so nothing was recorded. `notNewest` means a dismissal is taken only at the newest revision, and Melian has
 * reviewed a newer one, or its store records no order for this one beside others.
 * `noneDismissed` means one dismissal named several findings and some cannot be dismissed, so none was: `refusals` says
 * why, one for each of those. `revision` is the revision's key and `finding` the ID.
 */
export class DismissError extends Error {
	readonly code: DismissErrorCode;
	readonly revision: string;
	readonly finding: string;
	/** Why each finding that cannot be dismissed cannot be, for `noneDismissed`, and empty for any other code. */
	readonly refusals: readonly DismissError[];
	/** What a person who vouches for this version is shown, for `stillThere` where they can. */
	readonly vouched?: Vouched;

	constructor(
		code: DismissErrorCode,
		message: string,
		options: {
			revision: string;
			finding: string;
			cause?: unknown;
			refusals?: readonly DismissError[];
			vouched?: Vouched;
		},
	) {
		super(message, "cause" in options ? { cause: options.cause } : undefined);
		this.name = "DismissError";
		this.code = code;
		this.revision = options.revision;
		this.finding = options.finding;
		this.refusals = options.refusals ?? [];
		if (options.vouched !== undefined) this.vouched = options.vouched;
	}
}
