import {
	ChangesetError,
	type CitedRegion,
	canonicalJson,
	type DismissalPayload,
	type FileEntries,
	Finding,
	git,
	LineMap,
	type LineSpan,
	Revision,
	type SharedRecord,
	type StoredFinding,
	TreeEntries,
} from "@melian-agent/core";
import { TreePairs } from "./file-coverage.ts";
import type { FindingsState, SharedDismissal } from "./findings.ts";

// How one file's lines moved from a dismissed revision to the present one, as `LineMap` answers it.
export type Moves = Pick<LineMap, "map" | "untouchedAt" | "changedAt">;

// At the revision a dismissal was made at, nothing moved.
const still: Moves = { map: (span) => span, untouchedAt: () => true, changedAt: () => false };

// Lines no map can show untouched, nor changed.
const touched: Moves = { map: () => undefined, untouchedAt: () => false, changedAt: () => false };

// How far a dismissal reaches. A later sighting of its finding is covered only inside the lines it names, by the
// maintainer's ruling of 2026-12-21 on pull request #858. A restatement, which the verifier judged the same, is covered
// wherever it overlaps them.
const reaches = {
	contained: (own: LineSpan, cited: LineSpan) => own.startLine <= cited.startLine && cited.endLine <= own.endLine,
	overlapping: (own: LineSpan, cited: LineSpan) => own.startLine <= cited.endLine && cited.startLine <= own.endLine,
};
export type Reach = keyof typeof reaches;

// The line maps of a review from earlier revisions to its own, `present`, each read once and shared by every dismissal
// the review tests. A head-side region maps between heads and a base-side one between bases, each diff under the
// attributes of the present base, as restatement reads them.
export class RegionMaps {
	readonly #repoRoot: string;
	readonly #present: { readonly base: string; readonly head: string };
	readonly #maps = new Map<string, Promise<Moves>>();

	constructor(repoRoot: string, present: { readonly base: string; readonly head: string }) {
		this.#repoRoot = repoRoot;
		this.#present = present;
	}

	// How `path`'s lines on `side` moved since `from`, the dismissed revision's commit on that side.
	moves(from: string, side: CitedRegion["side"], path: string): Promise<Moves> {
		const to = this.#present[side];
		const key = JSON.stringify([from, to, path]);
		let map = this.#maps.get(key);
		if (map === undefined) {
			map = this.#read(from, to, path);
			this.#maps.set(key, map);
		}
		return map;
	}

	// At one commit nothing moved. Between two, a path absent at both, or a regular file whose entry is the same at both,
	// moved nowhere. Any other entry, such as a symlink whose target may have changed, or a submodule, is touched. A
	// changed regular file needs the line map, which leaves one git cannot diff as text unmapped, so touched. A git that
	// cannot start rejects, so the review ends not reviewed rather than read the code as changed.
	async #read(from: string, to: string, path: string): Promise<Moves> {
		if (from === to) return still;
		const entry = async (commit: string) => {
			const found = (await TreeEntries.at(this.#repoRoot, commit, [path])).get(path);
			return found === null ? null : { mode: found.mode, oid: found.oid };
		};
		// A commit git does not hold is git's answer, so touched; a git that never started answered nothing.
		const read = await Promise.all([entry(from), entry(to)]).catch((error: unknown) => {
			if (error instanceof ChangesetError && error.code === "gitUnavailable") throw error;
			return undefined;
		});
		if (read === undefined) return touched;
		const [older, newer] = read;
		const regular = (each: typeof older) => each === null || each.mode === "100644" || each.mode === "100755";
		if (!regular(older) || !regular(newer)) return touched;
		if (canonicalJson(older) === canonicalJson(newer)) return still;
		if (older === null) return this.#newLines(from, to, path);
		return LineMap.between(this.#repoRoot, { from, to, path, attributesFrom: this.#present.base });
	}

	// Which lines of `path`, absent at `from`, are new since, as git's blame says: one moved or copied there from any file
	// `from` holds is not. No map says where one was. None is new when git fails, or for a file it cannot read as text.
	async #newLines(from: string, to: string, path: string): Promise<Moves> {
		const { code, stdout } = await git(this.#repoRoot, [
			...["-c", "blame.ignoreRevsFile=", "blame", "--no-textconv", "--porcelain", "-C", "-C", "-C"],
			`${from}..${to}`,
			"--",
			path,
		]);
		if (code !== 0) return touched;
		const lines: { readonly line: number; readonly commit: string }[] = [];
		const boundary = new Set<string>();
		for (const each of stdout.split("\n")) {
			const [, commit, line] = /^([0-9a-f]{40,64}) \d+ (\d+)/.exec(each) ?? [];
			if (commit !== undefined) lines.push({ commit, line: Number(line) });
			else if (each === "boundary") boundary.add(lines.at(-1)!.commit);
		}
		return {
			...touched,
			changedAt: ({ startLine, endLine }) =>
				lines.some(({ line, commit }) => !boundary.has(commit) && startLine <= line && line <= endLine),
		};
	}
}

// The code a dismissal rests on, as the regions of the finding it dismissed, mapped to the present revision. It holds
// only while every region is untouched, and covers a sighting only when each region the sighting cites reaches one of
// its mapped regions of the same path and side and is itself untouched since, by the decision that a dismissal holds
// only while the code it cites is untouched.
export class DismissedCode {
	readonly #regions: readonly { readonly region: CitedRegion; readonly moves: Moves }[];

	private constructor(regions: readonly { readonly region: CitedRegion; readonly moves: Moves }[]) {
		this.#regions = regions;
	}

	// Maps `regions`, seen at `revision`, a {@link Revision.key}, to the present revision `maps` reads toward.
	static async read(maps: RegionMaps, revision: string, regions: readonly CitedRegion[]): Promise<DismissedCode> {
		const sides = Revision.parseKey(revision);
		// A revision no reader can split has no commits to map from, so nothing it rests on can be shown untouched.
		if (sides === undefined) return new DismissedCode([]);
		const moves = await Promise.all(regions.map(({ side, path }) => maps.moves(sides[side], side, path)));
		return DismissedCode.mapped(regions, (_, index) => moves[index]!);
	}

	// `regions`, each with how its file's lines moved to the present, as a caller that already knows gives it.
	static mapped(regions: readonly CitedRegion[], moves: (region: CitedRegion, index: number) => Moves): DismissedCode {
		return new DismissedCode(regions.map((region, index) => ({ region, moves: moves(region, index) })));
	}

	// `regions` at the revision they were seen at, which a reader with no clone tests a sighting of that revision against.
	static atRevision(regions: readonly CitedRegion[]): DismissedCode {
		return DismissedCode.mapped(regions, () => still);
	}

	// Whether the dismissal rests on any region, and every one maps to the present untouched.
	untouched(): boolean {
		return this.#regions.length > 0 && this.#regions.every(({ region, moves }) => moves.map(region) !== undefined);
	}

	// Where every region is at the present, or `undefined` when one is touched or there is none.
	now(): CitedRegion[] | undefined {
		return this.untouched()
			? this.#regions.map(({ region, moves }) => ({ ...region, ...moves.map(region) }))
			: undefined;
	}

	// Whether git shows that a line one of the regions holds at the present is new since. Lines it cannot map show nothing.
	changed(): boolean {
		return this.#regions.some(({ region, moves }) => moves.changedAt(region));
	}

	// Whether each of `cited`, a sighting's regions at the present revision, rests on untouched code this dismissal names.
	// A region must lie inside one of the dismissal's regions, or overlap one for a restatement.
	covers(cited: readonly CitedRegion[], reach: Reach = "contained"): boolean {
		return cited.every((region) =>
			this.#regions.some(({ region: own, moves }) => {
				if (own.path !== region.path || own.side !== region.side || !moves.untouchedAt(region)) return false;
				const mapped = moves.map(own);
				return mapped !== undefined && reaches[reach](mapped, region);
			}),
		);
	}
}

// The ID of the finding a dismissal record's own sighting is of. A record filed under another could dismiss one finding
// with another's evidence, so every reader compares the two.
export const sightedBy = ({ sighting }: Pick<DismissalPayload, "sighting">): string =>
	(sighting.finding as unknown as StoredFinding).properties.id;

/** A dismissal record of a round's changeset, as a reader hands it over. */
export type SharedDismissalRecord = SharedDismissal & {
	/** The dismissal record's ID. */
	readonly record: string;
	/** The ID of the finding it dismisses. */
	readonly finding: string;
	/** The revision the dismissed sighting was seen at. */
	readonly revision: string;
	/** The IDs of the dismissal records this one names as superseded. */
	readonly supersedes: readonly string[];
};

// The dismissal a version 2 `payload` holds, or a version 1 one that names a kind, as `record` shares it.
export function sharedDismissal(
	{ id, key, supersedes }: Pick<SharedRecord, "id" | "key" | "supersedes">,
	{ by, reason, at, kind, mitigatedBy, trigger, sighting }: DismissalPayload,
): SharedDismissalRecord {
	return {
		record: id,
		finding: key,
		revision: sighting.revision,
		supersedes,
		by,
		reason,
		at,
		kind,
		// A version 2 payload writes `null` for no mitigating files, and version 1 has no field.
		...(mitigatedBy ? { mitigatedBy } : {}),
		trigger,
	};
}

type Lifecycle = FindingsState["items"][string]["lifecycle"];

// What a review read of one dismissed finding: the dismissal it read, as every field it stored, since two can share a
// time, and whether that dismissal holds before any sighting is compared with it.
type Read = { readonly dismissal: string; readonly holds: boolean; readonly code: DismissedCode };

const dismissalOf = ({
	status: _,
	firstSeenRevision: __,
	lastSeenRevision: ___,
	history: ____,
	proof: _____,
	...dismissal
}: Lifecycle) => canonicalJson(dismissal);

// What a review read, before its reopen commit, of the code each finding its findings document holds dismissed rests on,
// since a commit cannot run git. A dismissal holds only with a kind and the sighting it froze, while every region of that
// sighting is untouched and every mitigating file is at the entries it stated.
export class DismissedFindings {
	readonly #read: ReadonlyMap<string, Read>;

	private constructor(read: ReadonlyMap<string, Read>) {
		this.#read = read;
	}

	// Reads, in `repoRoot`, the code `state`'s dismissed findings rest on, mapped to `present`. Throws when git cannot give a
	// mitigating file's entries; a region git cannot map is touched.
	static async read(
		repoRoot: string,
		present: { readonly base: string; readonly head: string },
		state: FindingsState,
	): Promise<DismissedFindings> {
		const dismissed = Object.entries(state.items).filter(([, record]) => record.lifecycle.status === "dismissed");
		const mitigating = dismissed.flatMap(([, { lifecycle }]) => lifecycle.dismissedMitigating ?? []);
		const paths = [...new Set(mitigating.map(({ path }) => path))];
		const now = paths.length === 0 ? undefined : await TreePairs.ofPaths(repoRoot, present.base, present.head, paths);
		const unchanged = (entry: FileEntries) =>
			now !== undefined && canonicalJson(now.entries(entry.path)) === canonicalJson(entry);
		const maps = new RegionMaps(repoRoot, present);
		const read = await Promise.all(
			dismissed.map(async ([id, { lifecycle }]): Promise<[string, Read]> => {
				const frozen = lifecycle.dismissedSighting;
				const regions = frozen === undefined ? [] : DismissedFindings.regionsOf(frozen.sighting);
				const code =
					frozen === undefined || lifecycle.dismissedKind === undefined
						? DismissedCode.atRevision([])
						: await DismissedCode.read(maps, frozen.revision, regions);
				const holds = code.untouched() && (lifecycle.dismissedMitigating ?? []).every(unchanged);
				return [id, { dismissal: dismissalOf(lifecycle), holds, code }];
			}),
		);
		return new DismissedFindings(new Map(read));
	}

	// The regions a stored sighting cites, read as a finding of no status.
	static regionsOf(sighting: Omit<StoredFinding, "properties"> & { properties: object }): CitedRegion[] {
		return Finding.from({
			...sighting,
			properties: { ...sighting.properties, status: "new" },
		} as StoredFinding).regions();
	}

	// Whether the dismissal `lifecycle` holds of `id` holds for a sighting that cites `cited`, or `undefined` when this read
	// did not see that dismissal, as when it was made after the read.
	holds(id: string, lifecycle: Lifecycle, cited: readonly CitedRegion[], reach?: Reach): boolean | undefined {
		if (!this.saw(id, lifecycle)) return undefined;
		const read = this.#read.get(id)!;
		return read.holds && read.code.covers(cited, reach);
	}

	// Whether this read saw the dismissal `lifecycle` of `id`.
	saw(id: string, lifecycle: Lifecycle): boolean {
		return this.#read.get(id)?.dismissal === dismissalOf(lifecycle);
	}
}
