/** Why a changeset could not be resolved. */
export type ChangesetErrorCode =
	| "notARepository"
	| "invalidRange"
	| "unknownRef"
	| "ambiguousRef"
	| "noMergeBase"
	| "shallowHistory"
	| "baseMoved"
	| "dirtyWorktree"
	| "gitUnavailable"
	| "gitTooOld"
	| "gitFailed"
	| "gitOutputTooLarge"
	| "unknownScope"
	| "unsafePath"
	| "pathTooLong";

/** A changeset could not be resolved. `code` says why; `ref` and `paths` carry the offending input where there is one. */
export class ChangesetError extends Error {
	readonly code: ChangesetErrorCode;
	readonly ref: string | undefined;
	readonly paths: readonly string[];

	constructor(
		code: ChangesetErrorCode,
		message: string,
		options: { ref?: string; paths?: readonly string[]; cause?: unknown } = {},
	) {
		super(message, { cause: options.cause });
		this.name = "ChangesetError";
		this.code = code;
		this.ref = options.ref;
		this.paths = options.paths ?? [];
	}
}

/** Why configuration could not be loaded. */
export type ConfigErrorCode =
	| "missingRoot"
	| "notARepository"
	| "unknownCommit"
	| "symlink"
	| "tooLarge"
	| "unreadable"
	| "invalidYaml"
	| "unknownKey"
	| "reservedKey"
	| "invalidValue"
	| "tracked"
	| "cloneCommand"
	| "notUserOwned"
	| "userFileInRepository";

/**
 * A `melian.yaml`, a preference file, or a secrets file could not be loaded. `file` names it, repository-relative, or by
 * the path it was given when it lies outside the repository, or names the repository root or commit when the source
 * itself could not be opened. `key` is the dotted path of the offending key, where there is one. `tracked` is a secrets
 * file git tracks; `cloneCommand` is a command source in the per-clone secrets file, which may hold only literal and
 * environment sources; `notUserOwned` is a command source in a file someone other than the user could have written;
 * `userFileInRepository` is a command in a user-level file that leads into the repository under review.
 */
export class ConfigError extends Error {
	readonly code: ConfigErrorCode;
	readonly file: string;
	readonly key: string | undefined;

	constructor(code: ConfigErrorCode, file: string, message: string, options: { key?: string; cause?: unknown } = {}) {
		super(message, { cause: options.cause });
		this.name = "ConfigError";
		this.code = code;
		this.file = file;
		this.key = options.key;
	}
}

/** Why standards could not be collected. */
export type StandardsErrorCode =
	| "pathNotLoaded"
	| "missingRoot"
	| "notARepository"
	| "unknownCommit"
	| "tooLarge"
	| "totalTooLarge"
	| "unreadable";

/**
 * Standards could not be collected. `path` names the file, or the repository root for `missingRoot` and
 * `notARepository`, or the commit for `unknownCommit`. A file that does not exist is absence, and a symlink is
 * skipped; neither is an error.
 */
export class StandardsError extends Error {
	readonly code: StandardsErrorCode;
	readonly path: string;

	constructor(code: StandardsErrorCode, path: string, message: string, options: { cause?: unknown } = {}) {
		super(message, { cause: options.cause });
		this.name = "StandardsError";
		this.code = code;
		this.path = path;
	}
}

/** A path given to a loader lies outside the repository it was asked about. */
export class OutsideRepositoryError extends Error {
	readonly code = "outsideRepository";
	readonly path: string;
	readonly repoRoot: string;

	constructor(path: string, repoRoot: string) {
		super(
			`${JSON.stringify(path.slice(0, 200))}${path.length > 200 ? " [path truncated]" : ""} is outside the repository at ${repoRoot}`,
		);
		this.name = "OutsideRepositoryError";
		this.path = path;
		this.repoRoot = repoRoot;
	}
}

/** Why a value is not a valid finding. */
export type FindingErrorCode =
	| "invalidFinding"
	| "levelMismatch"
	| "invalidPath"
	| "invalidRegion"
	| "deletedFile"
	| "missingEvidence"
	| "missingDiscriminator"
	| "snippetNotFound"
	| "idMismatch"
	| "unknownFinding"
	| "invalidDismissal";

/**
 * A value is not a valid finding, or an ID names no finding. `path` is the JSON pointer of the offending field, empty
 * for the whole value.
 */
export class FindingError extends Error {
	readonly code: FindingErrorCode;
	readonly path: string;

	constructor(code: FindingErrorCode, message: string, options: { path: string }) {
		super(message);
		this.name = "FindingError";
		this.code = code;
		this.path = options.path;
	}
}

/** Why a check could not run. */
export type CheckErrorCode =
	| "unknownCheck"
	| "unknownTier"
	| "tierCycle"
	| "unknownConversation"
	| "notCompleted"
	| "noEnvironment"
	| "worktreeFailed"
	| "toolMissing"
	| "toolFailed"
	| "timeout"
	| "aborted"
	| "nothingToCheck"
	| "outputTooLarge"
	| "invalidOutput"
	| "unreadable"
	| "tooLarge";

/**
 * A check could not run, or a tool it runs failed. `check` names the check, such as `static.tsc`, or the tier for
 * `unknownTier` and `tierCycle`. A failed check says so with this error; it never reports an empty result instead.
 */
export class CheckError extends Error {
	readonly code: CheckErrorCode;
	readonly check: string;

	constructor(code: CheckErrorCode, check: string, message: string, options: { cause?: unknown } = {}) {
		super(message, { cause: options.cause });
		this.name = "CheckError";
		this.code = code;
		this.check = check;
	}
}

/** Why a revision could not be read. */
export type RevisionErrorCode =
	| "invalidRevision"
	| "notFound"
	| "notAFile"
	| "symlink"
	| "binary"
	| "invalidPattern"
	| "tooManyFiles"
	| "gitFailed";

/** A path could not be read at a revision. `path` names it, where there is one. */
export class RevisionError extends Error {
	readonly code: RevisionErrorCode;
	readonly path: string | undefined;

	constructor(code: RevisionErrorCode, message: string, options: { path?: string; cause?: unknown } = {}) {
		super(message, { cause: options.cause });
		this.name = "RevisionError";
		this.code = code;
		this.path = options.path;
	}
}

/** Why a lens could not be loaded. */
export type LensErrorCode =
	| "missingRoot"
	| "notARepository"
	| "unknownCommit"
	| "symlink"
	| "tooLarge"
	| "unreadable"
	| "missingFrontMatter"
	| "invalidYaml"
	| "unknownField"
	| "invalidValue"
	| "missingField"
	| "unknownLens"
	| "unknownLevel";

/**
 * A lens could not be loaded. `file` names its `LENS.md`, repository-relative, or `builtin:<name>` for a lens shipped
 * with Melian. `field` is the offending front matter field, where there is one. For a problem with one of its scrutiny
 * levels, `lens` names the lens and `level` the level.
 */
export class LensError extends Error {
	readonly code: LensErrorCode;
	readonly file: string;
	readonly field: string | undefined;
	readonly lens: string | undefined;
	readonly level: string | undefined;

	constructor(
		code: LensErrorCode,
		file: string,
		message: string,
		options: { field?: string; lens?: string; level?: string; cause?: unknown } = {},
	) {
		super(message, { cause: options.cause });
		this.name = "LensError";
		this.code = code;
		this.file = file;
		this.field = options.field;
		this.lens = options.lens;
		this.level = options.level;
	}
}

/** Why a tier could not be routed to a model. */
export type ModelRoutingErrorCode = "noModelForTier" | "invalidModel";

/** A model tier could not be routed. `tier` names it; `model` is the offending configured value, where there is one. */
export class ModelRoutingError extends Error {
	readonly code: ModelRoutingErrorCode;
	readonly tier: string;
	readonly model: string | undefined;

	constructor(code: ModelRoutingErrorCode, message: string, options: { tier: string; model?: string }) {
		super(message);
		this.name = "ModelRoutingError";
		this.code = code;
		this.tier = options.tier;
		this.model = options.model;
	}
}

/** Why comparison input, matching, adjudication, or export was refused. */
export type ComparisonErrorCode =
	| "invalidFinding"
	| "invalidFile"
	| "unknownExternal"
	| "unknownMelian"
	| "unknownFinding"
	| "invalidAdjudication"
	| "unattributedCollision";

/** Comparison input, matching, adjudication, or export was refused. `path` names the file or JSON pointer at fault. */
export class ComparisonError extends Error {
	readonly code: ComparisonErrorCode;
	readonly path: string | undefined;

	constructor(code: ComparisonErrorCode, message: string, options: { path?: string; cause?: unknown } = {}) {
		super(message, { cause: options.cause });
		this.name = "ComparisonError";
		this.code = code;
		this.path = options.path;
	}
}

/** Why a decision could not be made. */
export type DecisionErrorCode = "unanswered" | "invalidAnswer" | "unrecorded" | "staleRecording";

/**
 * A decider gave no usable answer: it left a question unanswered, answered one it was not asked or with an option or
 * probability the question does not allow, or, for the recorded adapter, has no recording for it or one made for
 * another version of its question set or another form of the question. `question` names
 * the question, where one is at fault.
 */
export class DecisionError extends Error {
	readonly code: DecisionErrorCode;
	readonly question: string | undefined;

	constructor(code: DecisionErrorCode, message: string, options: { question?: string; cause?: unknown } = {}) {
		super(message, { cause: options.cause });
		this.name = "DecisionError";
		this.code = code;
		this.question = options.question;
	}
}

/** Why a provider refused to read or edit the review ledger. */
export type LedgerRefusalCode = "unverifiable" | "damaged" | "foreignPublisher" | "unknownPublisher";

/**
 * A provider refused the ledger on purpose: it is orphaned, damaged, or belongs to another publisher, and writing
 * would overwrite or duplicate something Melian cannot vouch for. Any other error from a ledger write is a failed call.
 */
export class LedgerRefusal extends Error {
	readonly code: LedgerRefusalCode;

	constructor(code: LedgerRefusalCode, message: string) {
		super(message);
		this.name = "LedgerRefusal";
		this.code = code;
	}
}

/** Why a shared record or a record store refused. */
export type RecordErrorCode =
	| "invalidRecord"
	| "unknownKind"
	| "supersedesNotAllowed"
	| "notCanonical"
	| "idMismatch"
	| "invalidChangeset"
	| "unvalidatedKind"
	| "invalidCell"
	| "disposed"
	| "unreachable"
	| "unknownFile"
	| "closed"
	| "trustUnstated"
	| "recordTooLarge"
	| "offBranch"
	| "ontoRefused";

/**
 * A shared record was refused, or a record store could not answer. `invalidRecord`, `unknownKind` and
 * `supersedesNotAllowed` refuse an envelope; `notCanonical` and `idMismatch` refuse stored bytes that are not the
 * canonical bytes of the ID they are stored under. `disposed` refuses a write to a disposed changeset. `unreachable`
 * means the store cannot answer fresh, and `unknownFile` that it holds something no record or cell explains.
 * `trustUnstated` refuses a record set whose caller named no trust. `ontoRefused` refuses a write onto a tip the caller's check of it failed. `recordTooLarge` refuses findings that cannot fit a
 * record even with their detail left out. `path`
 * names the offending file or field, where there is one.
 */
export class RecordError extends Error {
	readonly code: RecordErrorCode;
	readonly path: string | undefined;

	constructor(code: RecordErrorCode, message: string, options: { path?: string; cause?: unknown } = {}) {
		super(message, { cause: options.cause });
		this.name = "RecordError";
		this.code = code;
		this.path = options.path;
	}
}
