import { resolve } from "node:path";
import {
	type Changeset,
	type DismissalPayloadV3,
	type RecordEnvelope,
	RecordError,
	Revision,
	reviewPayloads,
	SharedRecord,
} from "@melian-agent/core";
import { type CoveredBasis, headCodeChecks, RelayBatch } from "@melian-agent/pipeline";
import type { GitRecordStore } from "@melian-agent/state-git";
import { type Io, ReviewSource, writerTrust } from "./commands.ts";
import { RecordSource } from "./record-source.ts";
import { CliError } from "./repository.ts";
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
	const [origin, label] = ["git:origin", "the clone's origin"] as const;
	// The pull request's refs come from origin too, so its transport is judged before anything is asked or fetched.
	await RecordSource.authenticated(origin, label, io.cwd, io.cwd);
	const { pullRequest, changeset } = await fetchedPullRequest(io.cwd, provider, target.number);
	await checkApproved(pullRequest, changeset, options.expect, "nothing was relayed");
	const { repoRoot } = changeset;
	// The records are judged under the policy that produced them: the approved base, which the round's review read.
	const reviewed = ReviewSource.of(changeset, { kind: "revision", commit: options.expect.base });
	if (!(await reviewed.trustsWriters()))
		throw new CliError("the base's melian.yaml does not set trust.writers: true, so nothing was relayed");
	// A head whose writer Melian cannot establish hands over what a fork's may, which is less.
	const fork = !(await writerTrust(provider, pullRequest)).trusted;
	// Whether a covered skip may land rests on what this store holds, so it is judged before anything reads or writes it.
	const source = await RecordSource.ofRepository(origin, pullRequest.repository, label, repoRoot, io.cwd);
	let store: GitRecordStore | undefined;
	// A batch with no skip as covered reads no store until it is added, so `--check` reads none for it.
	const open = async () => {
		store ??= await source.open(repoRoot, io.env);
		return store;
	};
	let relayed: number;
	// The check of the tip the batch lands on, set when its round skips a lens as covered.
	let onto: Parameters<GitRecordStore["add"]>[1];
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
			covered: async (basis) => {
				const answer = await coveredAt(await open(), changeset, basis, lenses);
				if (answer === undefined) return undefined;
				onto = { changeset: changeset.id, holds: (records) => stillStands(records, answer.held, basis.batch) };
				return answer.covered;
			},
		});
		if (options.check === true) {
			io.stdout(
				`melian: the relay would add ${batch.records.length} records of pull request #${target.number} to melian/state\n`,
			);
			return 0;
		}
		if (onto === undefined) await batch.into(await open());
		else
			await (await open()).add(
				batch.records.map((record) => record.toJSON()),
				onto,
			);
		relayed = batch.records.length;
	} catch (error) {
		if (error instanceof RecordError && error.code === "ontoRefused")
			throw new CliError(
				"the changeset's records on melian/state changed since the round's basis, so its skip as covered backs nothing and nothing was relayed; a new round relays",
			);
		// A store's message can quote git's own words, which a public log must not carry.
		if (error instanceof RecordError)
			throw new CliError(
				`melian/state refused or failed the relay (${error.code}); repeat the relay, which completes a batch that landed in part${error.code === "unreachable" ? ". If its push failed: it goes to origin's own address, whatever a pushInsteadOf rule says, so an https origin needs an https login" : ""}`,
			);
		throw error;
	} finally {
		await (store as GitRecordStore | undefined)?.close();
	}
	io.stdout(`melian: relayed ${relayed} records of pull request #${target.number} to melian/state\n`);
	return 0;
}

// The lenses that owe nothing at the basis, and the records it held; `undefined` when the basis is off the branch or a
// record not the batch's own landed since, by `sameRecords`.
async function coveredAt(
	store: GitRecordStore,
	changeset: Changeset,
	basis: CoveredBasis,
	lenses: readonly string[],
): Promise<{ readonly covered: readonly string[]; readonly held: readonly string[] } | undefined> {
	let at: Awaited<ReturnType<GitRecordStore["readAt"]>>;
	try {
		at = await store.readAt(changeset.id, basis.commit);
	} catch (error) {
		if (error instanceof RecordError && error.code === "offBranch") return undefined;
		throw error;
	}
	const ids = (records: readonly RecordEnvelope[]) => records.map((each) => SharedRecord.parseEnvelope(each).id);
	const held = ids(at.records);
	if (!stillStands((await store.read(changeset.id)).records, held, basis.batch)) return undefined;
	const covered = await ReviewSource.of(changeset, { kind: "revision", commit: basis.policy }).covered(
		at.records,
		lenses,
	);
	return { covered, held };
}

// Whether a round that read `held` may land its `batch` on `tip`, the changeset's records there: `sameRecords` holds once
// each dismissal that landed since is set aside. A dismissal adds no finding the round could have missed, and whoever
// decides later reads it whenever it landed. Its whole payload must pass its check: a record that only calls itself one,
// and one of an earlier version, are held against the round.
function stillStands(tip: readonly RecordEnvelope[], held: readonly string[], batch: readonly string[]): boolean {
	const atBasis = new Set(held);
	const since = tip.filter((each) => {
		const { id } = SharedRecord.parseEnvelope(each);
		return atBasis.has(id) || !namesReports(each);
	});
	return sameRecords(
		since.map((each) => SharedRecord.parseEnvelope(each).id),
		held,
		batch,
	);
}

// Whether `envelope` is a dismissal that names the reports it answers, by its whole content.
function namesReports(envelope: RecordEnvelope): boolean {
	try {
		const { kind, payload } = SharedRecord.parse(envelope, reviewPayloads);
		return kind === "dismissal" && (payload as DismissalPayloadV3).v === 3;
	} catch (error) {
		if (error instanceof RecordError) return false;
		throw error;
	}
}

// Whether the tip still holds every record of the changeset the basis held, and every record it holds that the basis did
// not is the batch's own, so no other round's record landed since the round began. A batch holds one round record, its own,
// so a copy of another round's records leaves that round's round record on the tip and out of the batch.
export function sameRecords(tip: readonly string[], held: readonly string[], batch: readonly string[]): boolean {
	const onTip = new Set(tip);
	const atBasis = new Set(held);
	const own = new Set(batch);
	return held.every((id) => onTip.has(id)) && tip.every((id) => atBasis.has(id) || own.has(id));
}
