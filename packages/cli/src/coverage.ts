import { realpath, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
	type Changeset,
	ChangesetError,
	canonicalJson,
	everyRecordCounts,
	Lens,
	loadConfig,
	RecordSet,
	reviewPayloads,
	Standards,
	visibleText,
} from "@melian-agent/core";
import {
	ChangeLenses,
	CoverageAnswer,
	type CoveragePlan,
	CoverageReader,
	FilePolicies,
	PresentChange,
	triageFloor,
} from "@melian-agent/pipeline";
import { type Io, ReviewSource, StoredReview } from "./commands.ts";
import { RecordSource, type StoreRead } from "./record-source.ts";
import { CliError, git } from "./repository.ts";

/**
 * Prints, for each changed file of a range or pull request and each lens of the review's selection, whether the records
 * in `--records` cover it or the lens owes it a read, and why, then which findings stand and what judges them. It reads
 * the records and the committed policy alone, and runs nothing. With no store, nothing is recorded, so every file is owed.
 * It returns 2, with no rows, when the head shares no history with its base, by the maintainer's ruling on issue #775.
 */
export async function coverage(
	io: Io,
	argument: string,
	options: { readonly json: boolean; readonly records?: string; readonly plan?: string },
): Promise<number> {
	const stored = await StoredReview.open(io, argument).catch((error: unknown) => {
		if (error instanceof ChangesetError && error.code === "noMergeBase") return undefined;
		throw error;
	});
	// A range whose sides never shared history has no changeset to read, and gets the answer such a head gets.
	if (stored === undefined)
		return print(
			io,
			options.json,
			new CoverageAnswer({
				revision: argument,
				mergeBases: "none",
				rows: [],
				findings: [],
				candidates: [],
				stoppedShort: 0,
				legacyDismissals: 0,
			}),
		);
	const { changeset } = stored;
	const plan = options.plan === undefined ? undefined : await planPath(io.cwd, options.plan, changeset);
	const reviewed = await ReviewSource.ofStored(stored, io.env);
	// Coverage holds only under committed policy, so a range whose head is checked out reads its base, not the tree.
	const policy =
		reviewed.source.kind === "revision"
			? reviewed.source
			: ({ kind: "revision", commit: changeset.revision.base } as const);
	const paths = changeset.revision.paths();
	const { config } = await loadConfig(changeset.repoRoot, policy, ".");
	// The floor the review of this target takes. A pull request's policy is a revision, and no decider the CLI builds is
	// calibrated, so where its policy comes from decides it.
	const floor = triageFloor({ policy: reviewed.source });
	const tier = config.stages["pull-request"] ?? "full";
	const lenses = await ChangeLenses.read({
		changeset,
		lenses: await Lens.load(changeset.repoRoot, policy, paths),
		config,
		tier,
		policy,
		floor,
	});
	const policies = await FilePolicies.read({
		changeset,
		policy,
		lenses,
		config,
		standards: await Standards.load(changeset.repoRoot, policy, paths),
		floor,
	});
	let read: StoreRead = { commit: null, records: [] };
	let store: RecordSource | undefined;
	if (options.records !== undefined) {
		if (!(await reviewed.trustsWriters()))
			throw new CliError(
				"the base's melian.yaml does not set trust.writers: true, so no record in the store counts",
			);
		store = await RecordSource.resolve(options.records, changeset.repoRoot, io.cwd);
		if (plan !== undefined && store.name === undefined)
			throw new CliError(
				`--plan cannot name ${options.records}: its remote names no GitHub repository, and a plan names a git store by its repository`,
			);
		read = await store.read(changeset, io.env);
	}
	const records = RecordSet.of(read.records, { counts: everyRecordCounts, payloads: reviewPayloads });
	const present = await PresentChange.read(changeset, records);
	const answer = CoverageReader.of(records, changeset.id).read(present, policies);
	if (plan !== undefined && answer.mergeBases !== "none") {
		const written = answer.plan({
			changeset: changeset.id,
			base: changeset.revision.base,
			head: changeset.revision.head,
			mergeBases: present.bases,
			policy: {
				commit: await git(changeset.repoRoot, ["rev-parse", "--verify", `${policy.commit}^{commit}`]),
				tier,
				floor,
			},
			records: {
				store: store?.name ?? null,
				commit: read.commit,
				read: records.records().map(({ id }) => id),
			},
		});
		await writePlan(plan, written);
	}
	return print(io, options.json, answer);
}

// Where a plan for `changeset` goes, or a refusal. A two-dot range's merge base is its base, so a head that shares no
// history with it would still get a plan. The checkout holds the head's files, and so the head's links, so a path
// whose spelling lies inside it is refused whatever its links lead to. A path whose existing folder is the checkout's
// under another name, through the caller's own link, is refused too.
async function planPath(cwd: string, path: string, changeset: Changeset): Promise<string> {
	const { mode, base, head } = changeset.spec;
	if (mode === "twoDot")
		throw new CliError(
			`--plan takes a three-dot range, such as ${base}...${head}, since a two-dot range names no merge base to check`,
		);
	const root = await realpath(changeset.repoRoot);
	const resolved = resolve(await realpath(cwd), path);
	// A folder that does not exist yet leaves only the spelling to judge, and the write then fails.
	const folder = await realpath(dirname(resolved)).catch((error: NodeJS.ErrnoException) => {
		if (error.code === "ENOENT") return undefined;
		throw error;
	});
	const inside = (candidate: string) => {
		const within = relative(root, candidate);
		return !(within === ".." || within.startsWith(`..${sep}`) || isAbsolute(within));
	};
	if (inside(resolved) || (folder !== undefined && inside(join(folder, basename(resolved)))))
		throw new CliError(`--plan names ${resolved}, inside the checkout ${root}; write the plan outside it`);
	return resolved;
}

// A plan is written once: an existing file is refused, so a round never reads a plan this run did not write.
async function writePlan(path: string, plan: CoveragePlan): Promise<void> {
	try {
		await writeFile(path, canonicalJson(plan), { flag: "wx" });
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "EEXIST")
			throw new CliError(
				`a file already exists at ${path}; delete it, or name another path, and run the command again`,
			);
		throw error;
	}
}

function print(io: Io, json: boolean, answer: CoverageAnswer): number {
	// A path is the head's to choose, so it reaches the terminal only as escapes.
	io.stdout(
		json
			? `${JSON.stringify(answer, null, 2).split("\n").map(visibleText).join("\n")}\n`
			: answer.render(visibleText),
	);
	return answer.mergeBases === "none" ? 2 : 0;
}
