import { existsSync } from "node:fs";
import { realpath, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
	type Changeset,
	ChangesetError,
	canonicalJson,
	DirectoryRecordStore,
	everyRecordCounts,
	Lens,
	loadConfig,
	type RecordEnvelope,
	RecordError,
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
import { GitRecordStore } from "@melian-agent/state-git";
import { type Io, ReviewSource, StoredReview } from "./commands.ts";
import { CliError, fromCheckout, git, stateDirectory } from "./repository.ts";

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
	let listed: RecordEnvelope[] = [];
	let stateCommit: string | null = null;
	if (options.records !== undefined) {
		if (!(await reviewed.trustsWriters()))
			throw new CliError(
				"the base's melian.yaml does not set trust.writers: true, so no record in the store counts",
			);
		if (options.records.startsWith("git:"))
			({ commit: stateCommit, records: listed } = await fromGit(
				io,
				changeset,
				options.records.slice("git:".length),
			));
		else listed = await fromDirectory(resolve(io.cwd, options.records.slice("dir:".length)), changeset.id);
	}
	const records = RecordSet.of(listed, { counts: everyRecordCounts, payloads: reviewPayloads });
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
			records: { store: options.records ?? null, commit: stateCommit, read: records.records().map(({ id }) => id) },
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

async function fromDirectory(path: string, changeset: string): Promise<RecordEnvelope[]> {
	if (!existsSync(path)) throw new CliError(`no record store at ${path}`);
	const store = await DirectoryRecordStore.open(path, reviewPayloads);
	try {
		return await store.list(changeset);
	} finally {
		await store.close();
	}
}

// Reads `melian/state` from the clone's remote into the store's own repository. A missing branch is an empty store; any
// other failure fails the command, since an unread store would owe everything without saying why.
async function fromGit(
	io: Io,
	changeset: Changeset,
	remote: string,
): Promise<{ commit: string | null; records: RecordEnvelope[] }> {
	const { repoRoot } = changeset;
	// The name is the caller's text, so it follows `--` and git never reads it as an option.
	const url = await git(repoRoot, ["remote", "get-url", "--", remote]);
	let store: GitRecordStore | undefined;
	try {
		store = await GitRecordStore.open({
			directory: await stateDirectory(repoRoot, io.env),
			remote: fromCheckout(repoRoot, url),
			payloads: reviewPayloads,
		});
		return await store.read(changeset.id);
	} catch (error) {
		// A store's message can quote git's own words, which a public log must not carry.
		if (error instanceof RecordError)
			throw new CliError(`melian/state could not be read from ${remote} (${error.code})`);
		throw error;
	} finally {
		await store?.close();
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
