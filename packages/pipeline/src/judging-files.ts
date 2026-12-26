import {
	BaseLine,
	type Changeset,
	enolaPolicyPattern,
	type Lens,
	type MelianConfig,
	type RepositorySource,
	Standards,
} from "@melian-agent/core";
import { DesignSections, decisionPathPattern } from "@melian-agent/decisions";
import { mutationPolicyPath } from "./mutation-enumeration.ts";

/**
 * A review stopped because the commit its change starts from holds files that say how the change is judged as the base
 * branch never did. `commit` is what to merge into the change before reviewing it again.
 */
export class MergeBaseFirstError extends Error {
	readonly code = "mergeBaseFirst";
	readonly commit: string;
	readonly files: readonly string[];

	constructor(base: string, commit: string, files: readonly string[]) {
		const named = files.length > 5 ? [...files.slice(0, 5), `${files.length - 5} more`] : files;
		super(
			`this change starts from ${base.slice(0, 12)}, a commit the base branch never was at, and the base branch never held these files, which say how a change is judged, as they are there: ${named.join(", ")}. Merge the base branch into the change, then review it again: git fetch, then git merge ${commit}`,
		);
		this.name = "MergeBaseFirstError";
		this.commit = commit;
		this.files = files;
	}
}

/** The files a review of a change reads at its merge base to judge it, each picked by what the code that reads it reads. */
export class JudgingFiles {
	readonly #changeset: Changeset;
	readonly #mutants: boolean;
	readonly #enola: boolean;

	constructor(
		changeset: Changeset,
		review: {
			readonly config: MelianConfig;
			readonly lenses: readonly Lens[];
			readonly policy?: RepositorySource | undefined;
		},
	) {
		this.#changeset = changeset;
		this.#mutants = review.lenses.some(({ tools }) => tools.includes("list_mutants"));
		// Enola reads its rules at the policy's commit where the policy comes from one.
		this.#enola = review.config.static.enola.enabled && review.policy?.kind !== "revision";
	}

	/**
	 * Throws {@link MergeBaseFirstError} when the merge base is no commit of the base branch's own and holds these files,
	 * all together, as the base branch had them at no moment since it parted from the branch that commit came from. Throws
	 * `ChangesetError` `shallowHistory` where the clone cannot tell.
	 */
	async requireHeld(): Promise<void> {
		const line = await BaseLine.behind(this.#changeset);
		if (line === undefined) return;
		const { repoRoot, revision } = this.#changeset;
		// biome-ignore lint/plugin: this finds what is read there, to compare it with the base branch's own commits.
		const at = { kind: "revision", commit: revision.base } as const;
		const standards = await Standards.load(repoRoot, at, revision.paths());
		// A file each commit names, such as one design.md links to, is looked for as the merge base names it: a commit that
		// names others holds another design.md, and so differs already.
		const design = new Set(await DesignSections.files(repoRoot, revision.base));
		const files = await line.neverHeld(
			(path) =>
				decisionPathPattern.test(path) ||
				design.has(path) ||
				standards.asksFor(path) ||
				(this.#mutants && path === mutationPolicyPath) ||
				(this.#enola && enolaPolicyPattern.test(path)),
		);
		if (files.length > 0) throw new MergeBaseFirstError(revision.base, line.tip, files);
	}
}
