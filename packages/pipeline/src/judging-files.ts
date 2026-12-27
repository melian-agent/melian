import {
	BaseLine,
	type Changeset,
	configLookup,
	isPolicyFile,
	matchesGlobs,
	openSource,
	Standards,
	visibleText,
} from "@melian-agent/core";
import { DesignSections, decisionPathPattern } from "@melian-agent/decisions";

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
			`this change starts from ${base.slice(0, 12)}, a commit the base branch never was at, and the base branch never held these files, which say how a change is judged, as they are there: ${named.map(visibleText).join(", ")}. Merge the base branch into the change, then review it again: git fetch, then git merge ${commit}`,
		);
		this.name = "MergeBaseFirstError";
		this.commit = commit;
		this.files = files;
	}
}

// A folder of the name counts too: the lookup refuses one, and its files are all that git lists of it.
const policyFile = /\/melian\.yaml(?:\/|$)/;

/**
 * The files that say how a change is judged and that its merge base decides: those a review reads there, and those a
 * head takes over from it, whose edit the policy notice would report. Each is picked as the code that reads it picks it.
 */
export class JudgingFiles {
	readonly #changeset: Changeset;

	constructor(changeset: Changeset) {
		this.#changeset = changeset;
	}

	/**
	 * Throws {@link MergeBaseFirstError} when the merge base is no commit of the base branch's own and holds these files,
	 * all together, as the base branch had them at no moment since it parted from the branch that commit came from. Throws
	 * `ChangesetError` `shallowHistory` where the clone cannot tell, and `baseMoved` where the base branch has since left
	 * the merge base.
	 */
	async requireHeld(): Promise<void> {
		const line = await BaseLine.behind(this.#changeset);
		if (line === undefined) return;
		const { repoRoot, revision } = this.#changeset;
		// biome-ignore lint/plugin: this finds what is read there, to compare it with the base branch's own commits.
		const at = { kind: "revision", commit: revision.base } as const;
		const standards = await Standards.load(repoRoot, at, revision.paths());
		// The files design.md links to are looked for as the merge base names them: a commit that names others holds another
		// design.md, and so differs already.
		const design = new Set(await DesignSections.files(repoRoot, revision.base));
		const tip = { kind: "revision", commit: line.tip } as const;
		const policy = configLookup(repoRoot, tip);
		const found = await (await openSource(repoRoot, tip)).findPaths(policyFile);
		const folders = found
			.map((path) => `${path.split(policyFile)[0]}/`)
			.sort((left, right) => right.length - left.length);
		// The files a team adds to the policy notice, by the base branch's own word, since the change can write the merge base's.
		// Asked of the nearest folder with a policy file, which answers for those under it: the lookup starts git for each folder.
		const added = async (path: string) => {
			const folder = folders.find((each) => path.startsWith(each)) ?? "";
			return matchesGlobs((await policy(`${folder}any`)).guardrails["policy-change-review"].files, path);
		};
		const files = await line.neverHeld(
			(path) =>
				isPolicyFile(path) ||
				decisionPathPattern.test(path) ||
				design.has(path) ||
				standards.imports(path) ||
				added(path),
		);
		if (files.length > 0) throw new MergeBaseFirstError(revision.base, line.tip, files);
	}
}
