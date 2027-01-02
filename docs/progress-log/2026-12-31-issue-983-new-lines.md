A later review shows a reviewer only what changed since it last read a file, for [issue #983](https://github.com/melian-agent/melian/issues/983), by [the decision](../decisions/2026-12-31-a-later-review-shows-only-what-is-new.md).

**One case, before and after.** A reviewer read `a.ts`, new in the change, at 30 lines. The next push edits line 20. Before, the reviewer was given all 30 lines again. Now it is given the one removed and the one added, told so, and may ask for the rest.

- `CoverageReader` lists in each owed row the versions of the file its lens has read, and counts a read of new lines only behind a chain that starts at a whole read.
- `NewLines` picks the version with the fewest new lines that git still holds.
- `read_diff` returns those lines, and the whole diff on `whole: true`.
- The lens record is payload version 5 for such a run, the plan version 5, and the `melian.lens` document version 4. `test/fixtures/lens-v3/` holds a store `main` wrote before.
- `melian review`, `melian coverage` and the round's comment say when only new lines were read, and how to have everything read.

**What went away:** the plan's limit on how many steps may follow a whole read. Someone who had read only the plan and the promises page found no case that needs it.

**Deferred:** `--full` on the command line, to [issue #914](https://github.com/melian-agent/melian/issues/914), and asking by a comment, to [issue #989](https://github.com/melian-agent/melian/issues/989).

## The mutation proof

[The inventory](2026-12-31-issue-983-new-lines-mutants.json) covers the ten files that guard trust or durability over `ea5b14edc...9f312b23d`: 425 mutants. 418 are each killed by one named test, run alone, which passed without the mutant. 5 of those loop for ever, and count as killed because their named test hung alone too. 7 cannot matter, and each says why.

Most ran at `d2c4d6702`. Merging [pull request #984](https://github.com/melian-agent/melian/pull/984) moved their lines and changed none of them: each was carried by git's line map, and only where its own text was the same. The last four ran alone at later commits, up to `9f312b23d`.
