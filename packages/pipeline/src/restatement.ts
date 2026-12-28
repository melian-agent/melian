import {
	canonicalHash,
	type Defect,
	injectionAttemptRuleId,
	LineMap,
	type LineSpan,
	type ProvingHunk,
	Revision,
	snippetHash,
	VerificationState,
} from "@melian-agent/core";
import type { NamingDismissal } from "./answered-reports.ts";
import type { DismissedFindings } from "./dismissed-code.ts";
import {
	type DismissedRoot,
	dismissedRoots,
	FindingsDocument,
	type FindingsState,
	overlapsSite,
	proofAt,
	type Restating,
	reopens,
} from "./findings.ts";
import type { Context, ConversationId, Harness } from "./harness.ts";
import { overlapping, provingHunk, type ReviewState } from "./lens-tools.ts";
import { ReviewRecords } from "./review-records.ts";
import type { DismissedPredecessor } from "./verification.ts";

/**
 * The dismissed findings a live lens defect at one revision may restate, by every condition Melian answers itself. A
 * root shares the defect's rule and file, and its dismissal stands at the revision. Git leaves its region unchanged
 * between the head it was dismissed at and this one, and its proof holds the defect's. The verifier then judges
 * sameness.
 */
export class Predecessors {
	readonly #roots: readonly DismissedRoot[];
	readonly #proof: (ids: readonly string[]) => ProvingHunk[];
	readonly #review: ReviewState;
	readonly #state: FindingsState;
	readonly #dismissed: DismissedFindings;
	readonly #maps = new Map<string, Promise<LineMap>>();

	private constructor(
		roots: readonly DismissedRoot[],
		proof: (ids: readonly string[]) => ProvingHunk[],
		review: ReviewState,
		state: FindingsState,
		dismissed: DismissedFindings,
	) {
		this.#roots = roots;
		this.#state = state;
		this.#dismissed = dismissed;
		this.#proof = proof;
		this.#review = review;
	}

	// Reads the roots the findings document holds now, for a review of `review`, stored under `revision`. `dismissed` is
	// the code each dismissed finding rests on, as the review read it.
	static async open(
		reader: Pick<Harness, "snapshot">,
		root: ConversationId,
		revision: string,
		review: ReviewState,
		dismissed: DismissedFindings,
		context: Context,
	): Promise<Predecessors> {
		const state = (await reader.snapshot(FindingsDocument, root, context)) ?? FindingsDocument.definition.initial();
		// A root dismissed at a revision whose review began after this one's would carry a later ruling backwards.
		const at = state.revisions.indexOf(revision);
		const roots = dismissedRoots(state).filter((each) => state.revisions.indexOf(each.revision) <= at);
		return new Predecessors(roots, (ids) => proofAt(state, ids, revision), review, state, dismissed);
	}

	/**
	 * The roots `defect` may restate, as the verifier is shown them, in ID order, with what `recordInheritances` reads of
	 * the defect; `undefined` when it has none.
	 */
	async of(defect: Defect): Promise<{ dismissed: DismissedPredecessor[]; restating: Restating } | undefined> {
		const found = await this.#find(defect);
		if (found.length === 0) return undefined;
		const { claims } = VerificationState.from(defect.speaker);
		return {
			dismissed: found.map((root) => structuredClone(root.claim)),
			restating: {
				members: Predecessors.#members(defect),
				claims: claims.map(({ id, source, ruleId }) => ({ id, source, ruleId })),
				dismissed: found.map(({ id, dismissal }) => ({ id, dismissal })),
			},
		};
	}

	/**
	 * What tells root `id`'s dismissal in `changeset` from any other: the ID of the record in `standing` that shares it, as
	 * `sharedDismissal` finds it, or, for one no record shares, a hash of the dismissal as this host holds it.
	 */
	recordOf(changeset: string, id: string, standing: readonly NamingDismissal[]): string {
		// Where the finding was seen, what proves its cause since and what it was once dismissed for say nothing of this
		// dismissal, and a run that only sees the finding again changes them.
		const {
			firstSeenRevision: _,
			lastSeenRevision: __,
			proof: ___,
			history: ____,
			...said
		} = this.#state.items[id]!.lifecycle;
		return (
			ReviewRecords.of(changeset, this.#review).sharedDismissal(this.#state, id, standing) ?? canonicalHash(said)
		);
	}

	static #members(defect: Defect): string[] {
		return [defect.speaker.id, ...defect.members.map((member) => member.id)];
	}

	async #find(defect: Defect): Promise<DismissedRoot[]> {
		const { speaker } = defect;
		if (!defect.lensOnly()) return [];
		const { claims } = VerificationState.from(speaker);
		const [first] = claims;
		if (first === undefined || claims.some((claim) => claim.ruleId !== first.ruleId)) return [];
		if (first.ruleId === injectionAttemptRuleId) return [];
		const members = Predecessors.#members(defect);
		const [line, endLine] = speaker.lines();
		const current = { startLine: line, endLine };
		const path = speaker.properties.path;
		// The merged speaker keeps its own span alone, so each report's own regions count too.
		const cited = defect.reports.flatMap((report) => report.regions());
		const proof = this.#proof(members);
		const found: DismissedRoot[] = [];
		for (const root of this.#roots) {
			if (members.includes(root.id) || root.ruleId !== first.ruleId || root.path !== path) continue;
			if (!proof.every((hunk) => root.proof.some((each) => each.file === hunk.file && each.hash === hunk.hash)))
				continue;
			const old = { startLine: root.line, endLine: root.endLine };
			const map = await this.#map(root);
			const mapped = map?.map(old);
			if (map === undefined || mapped === undefined || !map.untouched(old, current)) continue;
			if (!this.#stands(root, mapped)) continue;
			// A root passes its dismissal on only while the code it cites is untouched and holds every region the restatement cites.
			// Every root comes from this state's dismissed items.
			const { lifecycle } = this.#state.items[root.id]!;
			if (this.#dismissed.holds(root.id, lifecycle, cited, "overlapping") !== true) continue;
			const at = (span: LineSpan) => ({ path, ruleId: first.ruleId, line: span.startLine, endLine: span.endLine });
			if (!overlapsSite(at(mapped), at(current))) continue;
			found.push(root);
		}
		return found;
	}

	// Whether the root's dismissal stands here: the lifecycle's reopen rule, applied to the trigger and proof it was
	// dismissed with. An introduced root's trigger here is the hunk that introduces its mapped region.
	#stands(root: DismissedRoot, region: LineSpan): boolean {
		const { files } = this.#review;
		const introducing = overlapping(
			files.find((file) => file.path === root.path),
			region.startLine,
			region.endLine,
		);
		const trigger =
			root.cause !== "introduced" ? root.hash : introducing === undefined ? "" : snippetHash(introducing.added);
		const hunks = files.flatMap((file) => file.hunks.map(provingHunk));
		return !reopens(root.hash, root.proof, root.cause, trigger, hunks);
	}

	#map(root: DismissedRoot): Promise<LineMap> | undefined {
		const from = Revision.parseKey(root.revision)?.head;
		if (from === undefined) return undefined;
		const key = `${from}\0${root.path}`;
		let map = this.#maps.get(key);
		if (map === undefined) {
			map = LineMap.between(this.#review.repoRoot, {
				from,
				to: this.#review.head,
				path: root.path,
			});
			this.#maps.set(key, map);
		}
		return map;
	}
}
