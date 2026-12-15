import { readdir } from "node:fs/promises";
import { join } from "node:path";
import {
	type ComparisonEntry,
	isChangesetId,
	type MembershipCandidate,
	pullRequestChangesetId,
} from "@melian-agent/core";
import {
	ComparisonCauses,
	ComparisonReader,
	backgroundContext as context,
	MembershipReader,
	type PullRequestRoundHistory,
	RecordComparisons,
} from "@melian-agent/pipeline";
import type { Io } from "./commands.ts";
import { isScripted } from "./models.ts";
import { CliError, git, openStorage, stateDirectory } from "./repository.ts";

export class ComparisonStores {
	readonly entries: ComparisonEntry[] = [];
	readonly candidates: MembershipCandidate[] = [];
	readonly histories = new Map<string, PullRequestRoundHistory>();
	/** How many rounds read from shared records each changeset's storage compares, which these entries leave out. */
	readonly recorded = new Map<string, number>();
	readonly directory: string;
	readonly repoRoot: string;
	private constructor(repoRoot: string, directory: string) {
		this.repoRoot = repoRoot;
		this.directory = directory;
	}
	static async read(
		io: Io,
		ownership?: MembershipCandidate["publication"],
		histories = ownership !== undefined,
		exporting = false,
		causes = false,
	): Promise<ComparisonStores> {
		const repoRoot = await git(io.cwd, ["rev-parse", "--show-toplevel"]);
		const directory = join(await stateDirectory(repoRoot, io.env), ...(isScripted(io.env) ? ["scripted"] : []));
		const result = new ComparisonStores(repoRoot, directory);
		const historyChangeset =
			ownership === undefined
				? undefined
				: pullRequestChangesetId("github", ownership.repository, ownership.pullRequest);
		const names = await readdir(directory).catch((error: NodeJS.ErrnoException) => {
			if (error.code === "ENOENT") return [];
			throw new CliError(`cannot read comparisons at ${directory}: ${error.message}`);
		});
		const files = names
			.filter((name) => name.endsWith(".sqlite") && isChangesetId(name.slice(0, -".sqlite".length)))
			.sort();
		if (exporting) {
			const own = files.indexOf(`${historyChangeset}.sqlite`);
			if (own < 0) return result;
			files.unshift(...files.splice(own, 1));
		}
		for (const name of files) {
			const changeset = name.slice(0, -".sqlite".length);
			const storage = await openStorage(join(directory, name));
			try {
				const entries = await ComparisonReader.open(storage).read(changeset);
				result.recorded.set(changeset, Object.keys(await RecordComparisons.read(storage)).length);
				result.entries.push(
					...(causes ? await ComparisonCauses.open(storage, repoRoot).read(entries, changeset) : entries),
				);
				const reader = MembershipReader.open(storage);
				if (ownership !== undefined) result.candidates.push(...(await reader.candidates(changeset, ownership)));
				if (histories && (historyChangeset === undefined || changeset === historyChangeset))
					result.histories.set(changeset, await reader.history());
			} finally {
				await storage.close(context);
			}
			if (exporting && result.histories.get(historyChangeset!)?.current() === undefined) break;
		}
		return result;
	}
}
