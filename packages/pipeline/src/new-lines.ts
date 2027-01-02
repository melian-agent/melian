import { Changeset, ChangesetError, type FileEntries } from "@melian-agent/core";
import type { OwedRow } from "./change-lenses.ts";
import { EnclosingFunctions } from "./enclosing-functions.ts";
import { diffRowCount, type ReviewFile, reviewFiles } from "./lens-tools.ts";

// A file as a lens that has read it before is shown it: its diff from the version it read, whose head entry is `since`.
export type NewLinesFile = { readonly file: ReviewFile; readonly since: NonNullable<FileEntries["head"]> };

type Step = NewLinesFile & { readonly changes: Changeset };

const rowKey = (lens: { readonly name: string; readonly version: string }, key: string) =>
	JSON.stringify([lens.name, lens.version, key]);

// For each owed file its lens has read before, the fewest lines that bring it up to date. The coverage reader says which
// versions will do; this only compares them. It leaves a file out, whose whole diff is then shown, when git no longer
// holds any of them, when the change has no lines to show, or when the whole diff is as short.
export class NewLines {
	readonly #steps: ReadonlyMap<string, Step>;

	private constructor(steps: ReadonlyMap<string, Step>) {
		this.#steps = steps;
	}

	static async read(changeset: Changeset, rows: readonly OwedRow[]): Promise<NewLines> {
		const { repoRoot, revision } = changeset;
		const whole = new Map(reviewFiles(revision.files).map((file) => [file.path, diffRowCount(file)]));
		const since = new Map<string, Changeset | undefined>();
		// In turn, so a change of many reviews starts no flood of git processes.
		for (const commit of new Set(rows.flatMap(({ read = [] }) => read.map((each) => each.commit)))) {
			since.set(commit, await changesSince(repoRoot, commit, revision.head));
		}
		const steps = new Map<string, Step>();
		for (const { lens, version, key, read = [] } of rows) {
			let best: { step: Step; count: number } | undefined;
			for (const { commit, head } of read) {
				const changes = since.get(commit);
				const changed = changes?.revision.files.find(({ path }) => path === key);
				if (changed?.status !== "modified" || changed.oldMode !== changed.newMode || changed.binary) continue;
				const file = reviewFiles([changed])[0]!;
				const count = diffRowCount(file);
				if (count >= (best?.count ?? whole.get(key)!)) continue;
				best = { step: { file, since: head, changes: changes! }, count };
			}
			if (best !== undefined) steps.set(rowKey({ name: lens, version }, key), best.step);
		}
		return new NewLines(steps);
	}

	// What `lens` is shown of those of `paths` it needs only the new lines of.
	of(lens: { readonly name: string; readonly version: string }, paths: readonly string[]): NewLinesFile[] {
		return this.#of(lens, paths).map(({ file, since }) => ({ file, since }));
	}

	// The head's functions around those lines alone, each commit's changes parsed once.
	async functions(
		lens: { readonly name: string; readonly version: string },
		paths: readonly string[],
	): Promise<{ readonly functions: EnclosingFunctions; readonly paths: readonly string[] }[]> {
		const byChange = Map.groupBy(this.#of(lens, paths), ({ changes }) => changes);
		return Promise.all(
			[...byChange].map(async ([changes, steps]) => ({
				functions: await this.#functionsOf(changes),
				paths: steps.map(({ file }) => file.path),
			})),
		);
	}

	readonly #read = new Map<Changeset, Promise<EnclosingFunctions>>();

	#functionsOf(changes: Changeset): Promise<EnclosingFunctions> {
		// The diff since a version holds every file that came in, such as by a merge of the base, and most are no lens's here.
		const paths = [...this.#steps.values()].filter((step) => step.changes === changes).map(({ file }) => file.path);
		const reading = this.#read.get(changes) ?? EnclosingFunctions.read(changes, new Set(paths));
		this.#read.set(changes, reading);
		return reading;
	}

	#of(lens: { readonly name: string; readonly version: string }, paths: readonly string[]): Step[] {
		return [...new Set(paths)].flatMap((path) => this.#steps.get(rowKey(lens, path)) ?? []);
	}
}

async function changesSince(repoRoot: string, commit: string, head: string): Promise<Changeset | undefined> {
	try {
		return await Changeset.resolve(repoRoot, { base: commit, head, mode: "twoDot" });
	} catch (error) {
		if (error instanceof ChangesetError) return undefined;
		throw error;
	}
}
