import { resolve } from "node:path";
import {
	type Changeset,
	everyRecordCounts,
	type RecordEnvelope,
	RecordError,
	RecordSet,
	Revision,
	reviewPayloads,
	SharedRecord,
} from "@melian-agent/core";
import {
	CoverageReader,
	type CoveredBasis,
	headCodeChecks,
	PresentChange,
	RelayBatch,
	triageFloor,
} from "@melian-agent/pipeline";
import { GitRecordStore } from "@melian-agent/state-git";
import { type Io, ReviewSource, writerTrust } from "./commands.ts";
import { CliError, fromCheckout, git, stateDirectory } from "./repository.ts";
import { checkApproved, fetchedPullRequest, gitHubFor, parseTarget } from "./target.ts";

/**
 * Adds the records a pull request's round left in a directory store to the clone's `melian/state`, checked whole by
 * `RelayBatch`. The changeset, revision and whether the head is a fork come from GitHub's answer for the pull request,
 * never from the batch, and the tier its round must account for from the approved base's policy, which the round's review read.
 * With `check`, it checks the batch the same way and writes nothing.
 */
export async function relayRecords(
	io: Io,
	argument: string,
	options: {
		readonly from: string;
		readonly expect: { readonly base: string; readonly head: string };
		readonly check?: boolean;
	},
): Promise<number> {
	const target = parseTarget(argument);
	if (target.kind !== "pullRequest") throw new CliError(`records relay takes a pull request such as "#12"`);
	const provider = await gitHubFor(io.cwd, io.env);
	const { pullRequest, changeset } = await fetchedPullRequest(io.cwd, provider, target.number);
	await checkApproved(pullRequest, changeset, options.expect, "nothing was relayed");
	const { repoRoot } = changeset;
	// The records are judged under the policy that produced them: the approved base, which the round's review read.
	const source = { kind: "revision", commit: options.expect.base } as const;
	const reviewed = ReviewSource.of(changeset, source);
	if (!(await reviewed.trustsWriters()))
		throw new CliError("the base's melian.yaml does not set trust.writers: true, so nothing was relayed");
	// A head whose writer Melian cannot establish hands over what a fork's may, which is less.
	const fork = !(await writerTrust(provider, pullRequest)).trusted;
	let store: GitRecordStore | undefined;
	// A batch with no skip as covered reads no store until it is added, so `--check` reads none for it.
	const open = async () => {
		store ??= await GitRecordStore.open({
			directory: await stateDirectory(repoRoot, io.env),
			remote: fromCheckout(repoRoot, await git(repoRoot, ["remote", "get-url", "origin"])),
			payloads: reviewPayloads,
		});
		return store;
	};
	let relayed: number;
	try {
		const tier = await reviewed.tierAccount();
		const lenses = tier.checks.filter((name) => name.startsWith("lens.")).map((name) => name.slice("lens.".length));
		const batch = await RelayBatch.read(resolve(io.cwd, options.from.slice("dir:".length)), {
			changeset: changeset.id,
			revision: Revision.key(changeset.revision),
			fork,
			tier,
			handedOver: headCodeChecks,
			base: options.expect.base,
			covered: async (basis) => coveredAt(await open(), changeset, basis, lenses),
		});
		if (options.check === true) {
			io.stdout(
				`melian: the relay would add ${batch.records.length} records of pull request #${target.number} to melian/state\n`,
			);
			return 0;
		}
		await batch.into(await open());
		relayed = batch.records.length;
	} catch (error) {
		// A store's message can quote git's own words, which a public log must not carry.
		if (error instanceof RecordError)
			throw new CliError(
				`melian/state refused or failed the relay (${error.code}); repeat the relay, which completes a batch that landed in part`,
			);
		throw error;
	} finally {
		await (store as GitRecordStore | undefined)?.close();
	}
	io.stdout(`melian: relayed ${relayed} records of pull request #${target.number} to melian/state\n`);
	return 0;
}

/**
 * The lenses of `lenses` that owe nothing by the answer `store` gives for `changeset` at the basis's commit, under the
 * policy at its policy commit, read from the changeset's records there alone. `undefined` when the commit is off the
 * branch's history, or the changeset's records there are not the tip's leaving out the batch's own, so a record that
 * landed since the round began, or one the round never read, backs no skip.
 */
async function coveredAt(
	store: GitRecordStore,
	changeset: Changeset,
	basis: CoveredBasis,
	lenses: readonly string[],
): Promise<readonly string[] | undefined> {
	let held: Awaited<ReturnType<GitRecordStore["readAt"]>>;
	try {
		held = await store.readAt(changeset.id, basis.commit);
	} catch (error) {
		if (error instanceof RecordError && error.code === "offBranch") return undefined;
		throw error;
	}
	const own = new Set(basis.batch);
	const ids = (records: readonly RecordEnvelope[]) => records.map((each) => SharedRecord.parseEnvelope(each).id);
	const tip = ids((await store.read(changeset.id)).records).filter((id) => !own.has(id));
	if (tip.sort().join("\n") !== ids(held.records).sort().join("\n")) return undefined;
	const policy = { kind: "revision", commit: basis.policy } as const;
	const { policies } = await ReviewSource.of(changeset, policy).filePolicies(triageFloor({ policy }));
	const records = RecordSet.of(held.records, { counts: everyRecordCounts, payloads: reviewPayloads });
	const answer = CoverageReader.of(records, changeset.id).read(await PresentChange.read(changeset, records), policies);
	return answer.covered(lenses);
}
