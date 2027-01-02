import {
	ChangedLines,
	type CitedRegion,
	diffFlags,
	type FileEntries,
	git,
	Revision,
	visibleText,
	withoutAttributes,
} from "@melian-agent/core";
import type { CarriedClaim } from "./carried.ts";
import { TreePairs } from "./file-coverage.ts";

// The most bytes of diffs and file names one claim's verifier is shown. It can read every file, so a cut loses nothing.
export const changesSinceLimit = 24 * 1024;

// How far a commit this clone lacks counts as being.
const lacking = Number.MAX_SAFE_INTEGER;
const cutNote = "[cut here; read the files at the head for the rest]";

type Compare = (from: string, to: string, deadlineMs?: number) => Promise<ChangedLines | undefined>;

// Compares commits of `repoRoot`, each two once.
export function comparing(repoRoot: string): Compare {
	const known = new Map<string, ReturnType<Compare>>();
	return (from, to, deadlineMs) => {
		const key = `${from} ${to}`;
		const read =
			known.get(key) ??
			ChangedLines.between(repoRoot, {
				from,
				to,
				...(deadlineMs === undefined ? {} : { deadlineMs }),
			});
		known.set(key, read);
		return read;
	};
}

// Whether a line one of `regions` cites, as the commit `reported` holds it, was still there at `answered` and is gone
// `now`, not moved. Where git cannot say, none is.
export async function lostSince(
	compare: Compare,
	{ reported, answered, now }: { readonly reported: string; readonly answered: string; readonly now: string },
	regions: readonly CitedRegion[],
): Promise<boolean> {
	const [then, since] = [await compare(reported, answered), await compare(reported, now)];
	if (then === undefined || since === undefined) return false;
	return regions.some(
		({ path, side, ...span }) =>
			side === "head" && since.lost(path, span).some((line) => !then.lost(path, span).includes(line)),
	);
}

// What a refutation must name to outweigh a probe that proved the report made at the revision `reported`: nothing new at
// that very revision, where its verifier weighs the probe itself, nor once a line the report cites was `lost`; otherwise a
// line new since. Where the clone `lacks` the commit no line can be compared: an edit of a file the report cites is then
// enough, and without one no refutation is; only the verifier's words tell those two apart from a compared commit's. The
// one answer `report_verdict`, those words and the coverage reader all go by.
export type Naming = "nothing" | "lost" | "edited" | "new" | "unknown";
export function refutationNames(
	reported: string | undefined,
	at: string,
	{ lacks, lost }: { readonly lacks?: boolean; readonly lost: boolean },
): Naming {
	if (reported === at) return "nothing";
	if (lacks) return lost ? "edited" : "unknown";
	return lost ? "lost" : "new";
}

// Whether a refutation that names no new line can outweigh it.
export const needsNoNewLine = (naming: Naming | undefined): boolean =>
	naming === "nothing" || naming === "lost" || naming === "edited";

// Whether this clone holds no such commit, as after a force push, so nothing can be compared with it. One git had no time
// to look for is not said to be lacking.
export async function lacksCommit(repoRoot: string, commit: string, deadlineMs?: number): Promise<boolean> {
	const found = await git(
		repoRoot,
		["cat-file", "-e", `${commit}^{commit}`],
		deadlineMs === undefined ? {} : { deadlineMs },
	);
	return found.code !== 0 && found.timedOut !== true;
}

// Whether the file `then` states is still at its path, with other content. Of a commit the clone lacks, this is all the
// records can say, so it stands in for lines that changed.
export const editedInPlace = (then: FileEntries, now: FileEntries | undefined): boolean =>
	then.head !== null && now?.head != null && then.head.oid !== now.head.oid;

// Tells a carried claim what became of its code: the changes since each earlier commit it was reported or judged at, and
// whether git alone shows that each earlier answer no longer holds.
export async function withChangesSince(
	repoRoot: string,
	at: { readonly base: string; readonly head: string },
	claim: CarriedClaim,
	cited: { readonly paths: readonly string[]; readonly heads: readonly (string | undefined)[] },
): Promise<CarriedClaim> {
	const rested = [...claim.answers, ...(claim.proofs ?? [])].flatMap(({ cited }) => cited.map(({ path }) => path));
	const entries = await TreePairs.ofPaths(repoRoot, at.base, at.head, [...new Set(rested)]);
	const compare = comparing(repoRoot);
	// As the coverage reader asks of each report alone, or a verdict taken here would close only some of them.
	const lapses = async (
		head: string | undefined,
		rested: readonly FileEntries[],
		about: readonly { head?: string; regions: readonly CitedRegion[] }[],
	) => {
		const edited = rested.filter((entry) => editedInPlace(entry, entries.entries(entry.path)));
		const lapsed =
			head === undefined || (await lacksCommit(repoRoot, head))
				? about.map(({ regions }) => regions.some(({ path }) => edited.some((entry) => entry.path === path)))
				: await Promise.all(
						about.map(
							async ({ head: reported, regions }) =>
								reported !== undefined &&
								(await lostSince(compare, { reported, answered: head, now: at.head }, regions)),
						),
					);
		return !lapsed.includes(false);
	};
	const answers = await Promise.all(
		claim.answers.map(async (each) => ({ ...each, lapsed: await lapses(each.head, each.cited, each.about) })),
	);
	const proofs = await Promise.all(
		(claim.proofs ?? []).map(async (each) => ({
			...each,
			naming: refutationNames(each.revision, Revision.key(at), {
				lacks: each.head === undefined || (await lacksCommit(repoRoot, each.head)),
				lost: await lapses(each.head, each.cited, [each]),
			}),
		})),
	);
	const heads = new Set([...cited.heads, ...answers.map(({ head }) => head)]);
	heads.delete(at.head);
	heads.delete(undefined);
	const changes = await changesSince(repoRoot, at, [...heads].sort() as string[], cited.paths);
	return { ...claim, answers, ...(proofs.length === 0 ? {} : { proofs }), ...(changes === "" ? {} : { changes }) };
}

async function changesSince(
	repoRoot: string,
	at: { readonly base: string; readonly head: string },
	heads: readonly string[],
	paths: readonly string[],
): Promise<string> {
	const distances = await Promise.all(
		heads.map(async (head) => {
			const { code, stdout } = await git(repoRoot, [
				"rev-list",
				"--count",
				"--end-of-options",
				`${head}...${at.head}`,
			]);
			return { head, distance: code === 0 ? Number(stdout) : lacking };
		}),
	);
	// The nearest commit first, so a cut drops the oldest changes, and one this clone lacks last.
	distances.sort((a, b) => a.distance - b.distance);
	const parts: string[] = [];
	let left = changesSinceLimit;
	for (const { head } of distances) {
		const part = await since(repoRoot, at, head, paths, left);
		const bytes = Buffer.from(part);
		if (bytes.length > left) {
			parts.push(`${new TextDecoder().decode(bytes.subarray(0, left), { stream: true })}\n${cutNote}`);
			break;
		}
		parts.push(part);
		left -= bytes.length;
	}
	return parts.join("\n\n");
}

async function since(
	repoRoot: string,
	at: { readonly base: string; readonly head: string },
	head: string,
	paths: readonly string[],
	left: number,
): Promise<string> {
	// Cut at what is left: with the words around it, a diff that long is past it, so the caller cuts.
	const diff = (format: readonly string[], only: readonly string[]) =>
		git(
			repoRoot,
			[
				"--literal-pathspecs",
				withoutAttributes(at.head),
				"diff",
				...diffFlags,
				...format,
				"--end-of-options",
				head,
				at.head,
				"--",
				...only,
			],
			{ maxBytes: left },
		);
	const cited = await diff(["--unified=3"], paths);
	const names = await diff(["--no-renames", "--name-only", "-z"], []);
	// Git says nothing of a commit whose files the clone lacks, which is not that nothing changed.
	if ([cited, names].some(({ code, truncated }) => code !== 0 && truncated !== true))
		return `Since ${head}: git cannot say what changed.`;
	const others = names.stdout.split("\0").filter((path) => path !== "" && !paths.includes(path));
	// Git sees the cited paths alone, so a file that only moved reads as deleted. Where it went is the verifier's to find:
	// each way of asking git misses some moves.
	const gone = cited.stdout.includes("\ndeleted file mode ")
		? " (a file shown as deleted may only have moved: look for its code among the other files before you call it gone)"
		: "";
	return [
		`Since ${head}, in the files the claim cites${gone}:\n${cited.stdout.trimEnd() || "no change"}`,
		`Other files changed since ${head}:\n${others.map((path) => visibleText(JSON.stringify(path))).join("\n") || "none"}`,
	].join("\n");
}
