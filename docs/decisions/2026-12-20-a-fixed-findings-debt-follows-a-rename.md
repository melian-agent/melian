# A fixed finding's debt follows its file through a rename

Amends: [a fixed finding stays owed until a revert](2026-12-20-a-fixed-finding-stays-owed-until-a-revert.md), where the debt lands when the finding's file is renamed

Choice: when a lens variant owes a finding's file because the finding's sighting fell, the debt goes to the row of the file's present path, and stays on the row of its old path. Melian follows the file from the head the sighting's run read to the present head, with git's rename detection and rewrites broken, `git diff -B -M`. Where git cannot say, because that head is gone from the clone, git failed, it passed its deadline or its output did not read, the debt goes to every changed file.

Why: the review of [pull request #868](https://github.com/melian-agent/melian/pull/868#issuecomment-7882681259), its finding 3, showed a rename ends the debt [the decision of 2026-12-20](2026-12-20-a-fixed-finding-stays-owed-until-a-revert.md) keeps. The coordinator filed [issue #870](https://github.com/melian-agent/melian/issues/870) to close it, and agreed this approach on 2026-12-20, in a message to the builder's session; that is not a ruling.

## The problem

The reader gave `changedFinding` only where the sighting's path equalled a changed file's path at the present head. Example: `correctness` sights F on `src/cart.ts`, citing `src/price.ts`. The author fixes `src/price.ts` and renames `src/cart.ts` to `src/basket.ts`. The sighting falls, but no row is `src/cart.ts`, so the debt went nowhere. `src/basket.ts` was owed once, as a file with no record, and one silent read covered it. An author could end a fixed finding's debt by renaming its file, with no check of the fix.

## Why not the change's own renames

The reader already holds each changed file's old path, from the base to the head. That diff cannot follow the file in two cases:

- **A swap.** `src/cart.ts` is renamed to `src/basket.ts`, and `src/other.ts` to `src/cart.ts`. Core's pinned flags detect renames but do not break rewrites, so git reports `src/cart.ts` modified, `src/basket.ts` added and `src/other.ts` deleted. The debt would land on the newcomer. With `-B`, git reports both renames.
- **A chain.** The base holds `src/a.ts`. The head the sighting's run read renamed it to `src/b.ts`, where the finding sits, and a later head renamed that to `src/c.ts`. The base-to-head diff shows `src/a.ts` to `src/c.ts` and never names `src/b.ts`.

So the lookup starts at each sighting's own head. Its flags are its own and never core's `diffFlags`, which key coverage, so the coverage version stays as it is. It reads attributes from the change's base, as core's diff does, so a head's `.gitattributes` cannot mark a file binary and so hide a rename. Git warns, and still exits 0, when it skips its rename search past 1,000 candidates on a side; anything git prints on standard error therefore counts as no answer. The reader runs one diff per distinct head, in turn, under one deadline of 60 seconds for the whole pass; a head past it is looked up nowhere and owes the superset below. On 2026-12-20 the six changesets on `melian/state` with the most lens records had 288 records over 17 distinct heads, 252 over 14, 216 over 11, 192 over 11, 144 over 8 and 126 over 7, so the largest needs 17 diffs.

The old path keeps the debt as well. Lenses are chosen by the base-to-head diff, which does not break rewrites, so the file's present path can lie outside the paths of the lens that owes the debt. Example: a lens limited to `a/**` sights F on `a/cart.ts`, and the author swaps that file's content with `b/other.ts`. The destination has no row for that lens, so a debt moved there alone would be lost. A swap therefore owes its old path to a file it did not sight, which costs one read.

## When git cannot say

A sighting's head can be missing from the clone, as after a force push. The debt then goes to every changed file, the one set sure to hold wherever the file is now. A narrower set, the old path and the files the change adds or renames into, misses a file modified at its own path that a rewrite moved the content into, as the swap above shows: the base-to-head diff calls the destination modified. A failure, a passed deadline, a head the pass had no time left for, and output that does not read count the same. The plain path match would fail open, so it is never the fallback.

## What this gives up

- **A rewrite past git's threshold.** Rename detection is a similarity heuristic, and git counts a rename only at 50% similarity or more, its default for `-M`. A file renamed and rewritten past that reads as a deletion and an addition. The debt stays on the deleted path, and the new file is owed one first read, which a silent read covers. Owing every added file when a fallen sighting's file is deleted would close it; that is a different rule and its own issue, if the maintainer wants it.
- **A missing head owes more.** Every changed file is owed for each such sighting until the variant sights the finding again or a check ends it.
- **The old path is owed too.** After a rename, the old path is usually gone from the change and has no row, so this costs nothing. After a swap, the old path holds other content and is owed for each fallen sighting, as its destination is, until the variant sights the finding again or a check ends it. That is one more read of a file the finding never sat in. The coordinator agreed this approach on 2026-12-20, in a message to the builder's session; that is not a ruling.
- **A chain that leaves the lens's paths.** Lenses are chosen by the base-to-head paths, and no review runs a lens on a file outside them. Example: the base holds `outside/a.ts`. A head moves it to `inside/b.ts`, where a lens limited to `inside/**` sights F. A later head moves it to `outside/c.ts` and changes a file F cites. The base-to-head diff names only `outside/a.ts` and `outside/c.ts`, so that lens has no row anywhere, and the debt is lost. Keeping the old path does not help, since `inside/b.ts` is in no diff. A row the debt made for the lens would stay owed for good, since nothing would run the lens there. The limit also stands on `main`. [Issue #875](https://github.com/melian-agent/melian/issues/875) holds what a fix needs: selection would add each file a fallen sighting reaches to that lens's files. The test "loses the debt when a chain of renames leaves the lens's paths" pins today's behaviour.
