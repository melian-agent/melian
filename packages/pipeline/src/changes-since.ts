import { canonicalJson, diffFlags, git, movedPaths } from "@melian-agent/core";
import type { CarriedClaim } from "./carried.ts";
import { TreePairs } from "./file-coverage.ts";

// The most bytes of diffs and file names one claim's verifier is shown. It can read every file, so a cut loses nothing.
export const changesSinceLimit = 24 * 1024;

// How far a commit this clone lacks counts as being.
const lost = Number.MAX_SAFE_INTEGER;
const unsaid = (head: string) => `Since ${head}: git cannot say what changed.`;
const cutNote = "[cut here; read the files at the head for the rest]";

// Tells a carried claim what became of its code: the changes since each earlier commit it was reported or judged at, and
// whether the code each earlier answer was about is no longer as it read it.
export async function withChangesSince(
	repoRoot: string,
	at: { readonly base: string; readonly head: string },
	claim: CarriedClaim,
	cited: { readonly paths: readonly string[]; readonly heads: readonly (string | undefined)[] },
): Promise<CarriedClaim> {
	const rested = claim.answers.flatMap(({ cited }) => cited.map(({ path }) => path));
	const entries = await TreePairs.ofPaths(repoRoot, at.base, at.head, [...new Set(rested)]);
	const lookups = new Map<string, ReturnType<typeof movedPaths>>();
	const movedSince = (head: string) => {
		const known = lookups.get(head) ?? movedPaths(repoRoot, at.base, head, at.head);
		lookups.set(head, known);
		return known;
	};
	const answers = await Promise.all(
		claim.answers.map(async (answer) => {
			const to = answer.head === undefined ? undefined : await movedSince(answer.head);
			// The coverage reader's rule: a file that only moved did not change. Where git cannot say, one still at its path
			// did, and one that is gone may have moved.
			const changed = answer.cited
				.filter((entry) => canonicalJson(entry) !== canonicalJson(entries.entries(entry.path)))
				.filter(({ path }) => (to === undefined ? entries.entries(path).head !== null : !to.has(path)))
				.map(({ path }) => path);
			// As the coverage reader asks of each report alone, or a verdict taken here would close only some of them.
			return { ...answer, moved: answer.about.every((paths) => paths.some((path) => changed.includes(path))) };
		}),
	);
	const heads = new Set([...cited.heads, ...answers.map(({ head }) => head)]);
	heads.delete(at.head);
	heads.delete(undefined);
	const changes = await changesSince(repoRoot, at, [...heads].sort() as string[], cited.paths);
	return { ...claim, answers, ...(changes === "" ? {} : { changes }) };
}

async function changesSince(
	repoRoot: string,
	at: { readonly base: string; readonly head: string },
	heads: readonly string[],
	paths: readonly string[],
): Promise<string> {
	const distances = await Promise.all(
		heads.map(async (head) => {
			const { code, stdout } = await git(repoRoot, ["rev-list", "--count", `${head}...${at.head}`]);
			return { head, distance: code === 0 ? Number(stdout) : lost };
		}),
	);
	// The nearest commit first, so a cut drops the oldest changes, and one this clone lacks last.
	distances.sort((a, b) => a.distance - b.distance);
	const parts: string[] = [];
	let left = changesSinceLimit;
	for (const { head, distance } of distances) {
		const part = distance === lost ? unsaid(head) : await since(repoRoot, at, head, paths, left);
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
				`--attr-source=${at.base}`,
				"diff",
				...diffFlags,
				...format,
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
	if ([cited, names].some(({ code, truncated }) => code !== 0 && truncated !== true)) return unsaid(head);
	const others = names.stdout.split("\0").filter((path) => path !== "" && !paths.includes(path));
	return [
		`Since ${head}, in the files the claim cites:\n${cited.stdout.trimEnd() || "no change"}`,
		`Other files changed since ${head}:\n${others.map((path) => JSON.stringify(path)).join("\n") || "none"}`,
	].join("\n");
}
