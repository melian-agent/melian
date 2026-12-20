# Issue #870: a fixed finding's debt follows a rename

[Issue #870](https://github.com/melian-agent/melian/issues/870).

Builder agent: the coverage reader now gives a fallen sighting's debt to its file's present path. `movedPaths` in core asks `git diff -B -M` where each path of a sighting's head sits now. `PresentChange.read` runs it once per distinct head, under one 60-second deadline for the whole pass, and `PresentChange.follows` answers the keys a path may be. Where git cannot answer, the debt goes to the old path and every file the change adds or renames into. `Sighting.fallenAt` holds the condition, the seam where the maintainer's answer on a refuted re-report would go. [The decision](../decisions/2026-12-20-a-fixed-findings-debt-follows-a-rename.md) says why, and names git's 50% threshold as a limit.

Each new reader test failed on `main` for the reported reason before the fix: a rename alone, a rename with an edit, a chain across two revisions, a swap, and a missing head. A test pins the threshold's limit, and one the pass's deadline at its last millisecond and past it. `moved-paths.test.ts` covers a failure, git missing, a deadline, output it does not read, and a side that is not a commit ID.
