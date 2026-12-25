import { realpath, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { type Changeset, ChangesetError, canonicalJson, visibleText } from "@melian-agent/core";
import { CoverageAnswer, type CoveragePlan } from "@melian-agent/pipeline";
import { type Io, ReviewSource, StoredReview } from "./commands.ts";
import { OwedAnswer } from "./owed-answer.ts";
import { RecordSource } from "./record-source.ts";
import { CliError } from "./repository.ts";
import { gitHubFor, parseTarget } from "./target.ts";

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
				relied: [],
				revision: argument,
				mergeBases: "none",
				rows: [],
				findings: [],
				candidates: [],
				stoppedShort: 0,
				legacyDismissals: 0,
				checks: [],
				missing: [],
			}),
		);
	const { changeset } = stored;
	const plan = options.plan === undefined ? undefined : await planPath(io.cwd, options.plan, changeset);
	const reviewed = await ReviewSource.ofStored(stored, io.env);
	let store: RecordSource | undefined;
	// Whose records were read. The clone's origin decides which repository "#N" is in, so the answer names it and says no more.
	let read: { readonly repository: string; readonly pullRequest?: number } | undefined;
	if (options.records !== undefined) {
		if (!(await reviewed.trustsWriters()))
			throw new CliError(
				"the base's melian.yaml does not set trust.writers: true, so no record in the store counts",
			);
		const target = parseTarget(argument);
		if (target.kind === "pullRequest") {
			// The fetched refs do not say which repository the head came from, so the provider is asked.
			const { repository, head } = await (await gitHubFor(io.cwd, io.env)).pullRequest(target.number);
			store = await RecordSource.ofPullRequest(
				options.records,
				{ repository, head: head.repository },
				"--records",
				changeset.repoRoot,
				io.cwd,
			);
			read = {
				repository: `${repository.owner}/${repository.name}`.toLowerCase(),
				pullRequest: target.number,
			};
		} else {
			store = await RecordSource.resolve(options.records, changeset.repoRoot, io.cwd);
			// Over http:// or git:// anyone could have answered, so the remote's address says nothing of whose records these are.
			if (store.kind === "git" && store.name !== undefined && store.unauthenticated() === undefined)
				read = { repository: store.name.slice("github:".length) };
		}
		const scheme = store.unauthenticated();
		if (plan !== undefined && scheme !== undefined)
			throw new CliError(
				`--plan cannot name ${options.records}: it reads over ${scheme}://, which authenticates no server; name an https:// or ssh remote`,
			);
		if (plan !== undefined && store.name === undefined)
			throw new CliError(
				`--plan cannot name ${options.records}: its remote names no GitHub repository, and a plan names a git store by its repository`,
			);
	}
	const owed = await OwedAnswer.read({
		changeset,
		source: reviewed.source,
		...(store === undefined ? {} : { store }),
		env: io.env,
	});
	const { answer } = owed;
	if (plan !== undefined && answer.mergeBases !== "none") await writePlan(plan, owed.plan());
	return print(io, options.json, answer, read);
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

function print(
	io: Io,
	json: boolean,
	answer: CoverageAnswer,
	read?: { readonly repository: string; readonly pullRequest?: number },
): number {
	const whose =
		read === undefined
			? ""
			: `Records read ${read.pullRequest === undefined ? "from" : `for pull request #${read.pullRequest} of`} ${visibleText(read.repository)}.\n`;
	// A path is the head's to choose, so it reaches the terminal only as escapes.
	io.stdout(
		json
			? `${JSON.stringify({ ...answer, repository: read?.repository ?? null }, null, 2)
					.split("\n")
					.map(visibleText)
					.join("\n")}\n`
			: `${answer.render(visibleText)}${whose}`,
	);
	return answer.mergeBases === "none" ? 2 : 0;
}
