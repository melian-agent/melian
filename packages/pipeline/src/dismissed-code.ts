import { type CitedRegion, LineMap, type LineSpan, Revision } from "@melian-agent/core";

// How one file's lines moved from a dismissed revision to the present one, as `LineMap` answers it.
type Moves = Pick<LineMap, "map" | "untouchedAt">;

// At the revision a dismissal was made at, nothing moved.
const still: Moves = { map: (span) => span, untouchedAt: () => true };

const overlaps = (left: LineSpan, right: LineSpan) =>
	left.startLine <= right.endLine && right.startLine <= left.endLine;

/**
 * The line maps of a review from earlier revisions to its own, `present`, each read once and shared by every dismissal
 * the review tests. A head-side region maps between heads and a base-side one between bases, each diff under the
 * attributes of the present base, as restatement reads them.
 */
export class RegionMaps {
	readonly #repoRoot: string;
	readonly #present: { readonly base: string; readonly head: string };
	readonly #maps = new Map<string, Promise<LineMap>>();

	constructor(repoRoot: string, present: { readonly base: string; readonly head: string }) {
		this.#repoRoot = repoRoot;
		this.#present = present;
	}

	/** How `path`'s lines on `side` moved since `from`, the dismissed revision's commit on that side. */
	moves(from: string, side: CitedRegion["side"], path: string): Promise<LineMap> {
		const to = this.#present[side];
		const key = JSON.stringify([from, to, path]);
		let map = this.#maps.get(key);
		if (map === undefined) {
			map = LineMap.between(this.#repoRoot, { from, to, path, attributesFrom: this.#present.base });
			this.#maps.set(key, map);
		}
		return map;
	}
}

/**
 * The code a dismissal rests on, as the regions of the finding it dismissed, mapped to the present revision. It holds
 * only while every region is untouched, and covers a sighting only when each region the sighting cites overlaps one of
 * its mapped regions of the same path and side and is itself untouched since, by the decision that a dismissal holds
 * only while the code it cites is untouched.
 */
export class DismissedCode {
	readonly #regions: readonly { readonly region: CitedRegion; readonly moves: Moves }[];

	private constructor(regions: readonly { readonly region: CitedRegion; readonly moves: Moves }[]) {
		this.#regions = regions;
	}

	/** Maps `regions`, seen at `revision`, a {@link Revision.key}, to the present revision `maps` reads toward. */
	static async read(maps: RegionMaps, revision: string, regions: readonly CitedRegion[]): Promise<DismissedCode> {
		const sides = Revision.parseKey(revision);
		// A revision no reader can split has no commits to map from, so nothing it rests on can be shown untouched.
		if (sides === undefined) return new DismissedCode([]);
		return new DismissedCode(
			await Promise.all(
				regions.map(async (region) => ({
					region,
					moves: await maps.moves(sides[region.side], region.side, region.path),
				})),
			),
		);
	}

	/** `regions` at the revision they were seen at, which a reader with no clone tests a sighting of that revision against. */
	static atRevision(regions: readonly CitedRegion[]): DismissedCode {
		return new DismissedCode(regions.map((region) => ({ region, moves: still })));
	}

	/** Whether the dismissal rests on any region, and every one maps to the present untouched. */
	untouched(): boolean {
		return this.#regions.length > 0 && this.#regions.every(({ region, moves }) => moves.map(region) !== undefined);
	}

	/** Whether each of `cited`, a sighting's regions at the present revision, rests on untouched code this dismissal names. */
	covers(cited: readonly CitedRegion[]): boolean {
		return cited.every((region) =>
			this.#regions.some(({ region: own, moves }) => {
				if (own.path !== region.path || own.side !== region.side || !moves.untouchedAt(region)) return false;
				const mapped = moves.map(own);
				return mapped !== undefined && overlaps(mapped, region);
			}),
		);
	}
}
