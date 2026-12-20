# Issue #870: a fixed finding's debt follows a rename

[Issue #870](https://github.com/melian-agent/melian/issues/870).

Builder agent: the coverage reader now gives a fallen sighting's debt to its file's present path. `movedPaths` in core asks `git diff -B -M` where each path of a sighting's head sits now. `PresentChange.read` runs it once per distinct head, under one 60-second deadline for the whole pass, and `PresentChange.reaches` answers whether a path may be a key now. Where git cannot answer, the debt goes to every changed file. `Sighting.fallenAt` holds the condition, the seam where the maintainer's answer on a refuted re-report would go. [The decision](../decisions/2026-12-20-a-fixed-findings-debt-follows-a-rename.md) says why, and names git's 50% threshold as a limit.

Each new reader test failed on `main` for the reported reason before the fix: a rename alone, a rename with an edit, a chain across two revisions, a swap, and a missing head. A test pins the threshold's limit, and one the pass's deadline at its last millisecond and past it. `moved-paths.test.ts` covers a failure, git missing, a deadline, output it does not read, and a side that is not a commit ID.

Mutation proof, at 6c3ee73f1: `melian mutants list origin/main...HEAD --claims-in packages/core/src/changeset.ts --claims-in packages/pipeline/src/coverage-reader.ts --json --all` lists 98 generated mutants in those two files. A scratch runner applied each one and ran its named test alone; that test passed unmutated and failed mutated, with exactly one test collected. Two mutants empty a parsing loop's body, and their named test hangs alone until the runner stops it; they are recorded as killed by the timeout. The first two runs found eight survivors, and each got a test: both anchors of the status pattern, git missing, decoding that is not fatal, a decode failure after a whole pair, a clock that starts away from zero, and a change given whole. Two survivors were equivalent, a filter on record kind and a lookup for a record with no revision, and the code that held them was removed. The claims are in [the inventory](2026-12-20-issue-870-mutants.json).

Builder agent: a fix pass answered the three reviews of the first reviewed head, `207efa4be`. Each fix started with a test that failed at that head for the reported reason.

- `36eedb1ef`: a path that begins with U+FEFF kept its mark. This was the round's P1.
- `e74eb6faa`: anything git prints on standard error counts as no answer. Past 1,000 candidates on a side, git skips its rename search and still exits 0. Tests pin 1,000 and 1,001.
- `08bfd1cf9`: when git cannot answer, every changed file is owed, not only the old path and the files added or renamed into. A file modified at its own path can hold the moved content.
- `58ea8ffff`: the lookup reads attributes from the change's base, so a head's `.gitattributes` cannot hide a rename.
- `2bc12c079`: a moved file's debt goes to the variant named by the digest under which the sighting's own path was shown.
- `d89c4802e`: the docstring says why a copy reads as no answer.

The pass's mutation proof is in [its inventory](2026-12-20-issue-870-fix-mutants.json), over `207efa4be...` the fix commits. Its 49 generated mutants in `changeset.ts` and `coverage-reader.ts` were each run alone against the named test. Each test passed unmutated and failed mutated, so all 49 were killed.

Builder agent: the round on `fb4387cd5` set `melian/review` to success and raised six acknowledge findings. A second pass answered five of them.

- `e2829ab59`: a moved file's debt now stays on its old path as well. Lenses are chosen by the base-to-head diff, so the debt could move to a file outside the paths of the lens that owes it. Its test failed first.
- Three commits add tests that the round found missing. `b6ededabb` tells the trusted attributes commit from a sighting's head. `863af07b3` pins what a skipped head owes and the time a late lookup gets. `315cd8a36` follows two heads whose rename maps disagree, looked up one at a time. Each mutation the round named was run by hand, and each failed its test.

The sixth finding is git's 50% rename threshold, which [the decision](../decisions/2026-12-20-a-fixed-findings-debt-follows-a-rename.md) names as a limit and a test pins. [This pass's inventory](2026-12-20-issue-870-fix2-mutants.json) covers `fb4387cd5...` this pass. Its 16 generated mutants in `coverage-reader.ts` were each run alone against the named test, and all 16 were killed.

Fix pass 3 makes `PresentChange.of` owe every key for a head it cannot place, as `read` already did, and replaces two timing assertions with spies on `movedPaths`. It names two more limits in the decision, each pinned by a test of today's behaviour. A re-sighting at a renamed path is another finding, so it cannot end the debt. Content copied into two additions owes the debt on one copy alone. Its 13 mutants, all in `packages/pipeline/src/coverage-reader.ts`, are killed. Each fell to one named test run alone, which passed unmutated and failed mutated. The inventory is [2026-12-20-issue-870-fix3-mutants.json](2026-12-20-issue-870-fix3-mutants.json).

Fix pass 4 has the rename lookup ask git for copies, `-C`, and read any copy as no answer, so every changed file is owed. That closes two cases. Content copied to a new file while its old path goes back to the base left the debt on no row. Content duplicated into two new files left it on one copy. Each has a real-git test that failed first for that reason. The pass also covers four test gaps the rounds on c660da5bd found: two heads with different maps given to `PresentChange.of`, a 63- and 65-digit commit ID, a clone's lower `diff.renameLimit`, and a caller's own deadline. Each new test was run against the mutant it guards, and failed. Its inventory, [2026-12-20-issue-870-fix4-mutants.json](2026-12-20-issue-870-fix4-mutants.json), lists no generated mutant, since the configuration leaves out Stryker's string-literal mutator. Deleting `--find-copies` and `-l1000`, and widening or narrowing the SHA-256 commit pattern, were each run by hand against the new test and killed.
