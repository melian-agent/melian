import { ChangesetError, canonicalJson, diffFlags, git } from "@melian-agent/core";
import type { CarriedClaim } from "./carried.ts";
import { TreePairs } from "./file-coverage.ts";

// The most bytes of diffs and file names one claim's verifier is shown. It can read every file, so a cut loses nothing.
export const changesSinceLimit = 24 * 1024;

const cutNote = "[cut here; read the files at the head for the rest]";

// Tells a carried claim what became of its code: the changes since each earlier commit it was reported or judged at, and
// whether the code each earlier answer was about is no longer as it read it.
export async function withChangesSince(
	repoRoot: string,
	at: { readonly base: string; readonly head: string },
	claim: CarriedClaim,
	cited: { readonly paths: readonly string[]; readonly heads: readonly string[] },
): Promise<CarriedClaim> {
	const entries = await TreePairs.ofPaths(repoRoot, at.base, at.head, [
		...new Set((claim.answers ?? []).flatMap(({ cited }) => cited.map(({ path }) => path))),
	]);
	const answers = (claim.answers ?? []).map((answer) => ({
		...answer,
		// As the coverage reader asks of each report alone, or a verdict taken here would close only some of them.
		moved: (answer.about ?? []).every((paths) =>
			answer.cited.some(
				(entry) =>
					paths.includes(entry.path) && canonicalJson(entry) !== canonicalJson(entries.entries(entry.path)),
			),
		),
	}));
	const heads = [...new Set([...cited.heads, ...answers.flatMap(({ head }) => head ?? [])])].filter(
		(head) => head !== at.head,
	);
	const changes = await changesSince(repoRoot, at, heads, cited.paths);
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
			const { code, stdout } = await read(repoRoot, ["rev-list", "--count", `${head}...${at.head}`]);
			return { head, distance: code === 0 ? Number(stdout) : undefined };
		}),
	);
	// The nearest commit first, so a cut drops the oldest changes; a commit this clone lacks comes last.
	distances.sort(
		(a, b) =>
			(a.distance ?? Number.POSITIVE_INFINITY) - (b.distance ?? Number.POSITIVE_INFINITY) ||
			(a.head < b.head ? -1 : 1),
	);
	const parts: string[] = [];
	let left = changesSinceLimit;
	for (const { head, distance } of distances) {
		const part =
			distance === undefined
				? `Since ${head}: this clone does not hold that commit, so git cannot say what changed.`
				: await since(repoRoot, at, head, paths, left);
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
	const diff = (format: readonly string[], only: readonly string[]) =>
		read(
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
			// Past what is left, so the caller sees that it must cut.
			left + 1,
		);
	const cited = paths.length === 0 ? undefined : await diff(["--unified=3"], paths);
	const names = await diff(["--no-renames", "--name-only", "-z"], []);
	const others = names.stdout.split("\0").filter((path) => path !== "" && !paths.includes(path));
	const shown = (result: Read, none: string, text: string) =>
		result.code !== 0 && result.truncated !== true ? "git could not say" : text === "" ? none : text;
	return [
		`Since ${head}, in the files the claim cites:\n${cited === undefined ? "no change" : shown(cited, "no change", cited.stdout.trimEnd())}`,
		`Other files changed since ${head}:\n${shown(names, "none", others.map((path) => JSON.stringify(path)).join("\n"))}`,
	].join("\n");
}

// A git that never started answered nothing, so it ends the review; one that failed says what this clone cannot show.
type Read = { readonly code: number; readonly stdout: string; readonly truncated?: boolean };
async function read(repoRoot: string, args: readonly string[], maxBytes?: number): Promise<Read> {
	return git(repoRoot, args, maxBytes === undefined ? {} : { maxBytes }).catch((error: unknown) => {
		if (error instanceof ChangesetError && error.code !== "gitUnavailable") return { code: 1, stdout: "" };
		throw error;
	});
}
