A later review shows a reviewer only what changed since it last read a file, for [issue #983](https://github.com/melian-agent/melian/issues/983), by [the decision](../decisions/2026-12-31-a-later-review-shows-only-what-is-new.md).

**One case, before and after.** A reviewer read `a.ts`, new in the change, at 30 lines. The next push edits line 20. Before, the reviewer was given all 30 lines again. Now it is given the one removed and the one added, told so, and may ask for the rest.

- `CoverageReader` lists in each owed row the versions of the file its lens has read, and counts a read of new lines only behind a chain that starts at a whole read.
- `NewLines` picks the version with the fewest new lines that git still holds.
- `read_diff` returns those lines, and the whole diff on `whole: true`.
- The lens record is payload version 5 for such a run, the plan version 5, and the `melian.lens` document version 4. `test/fixtures/lens-v3/` holds a store `main` wrote before.
- `melian review`, `melian coverage` and the round's comment say when only new lines were read, and how to have everything read.

**What went away:** the plan's limit on how many steps may follow a whole read. Someone who had read only the plan and the promises page found no case that needs it.

**Deferred:** `--full` on the command line, to [issue #914](https://github.com/melian-agent/melian/issues/914), and asking by a comment, to [issue #989](https://github.com/melian-agent/melian/issues/989).
