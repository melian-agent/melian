# [Issue #841](https://github.com/melian-agent/melian/issues/841): the round on the cause-paths fix

[Pull request #847](https://github.com/melian-agent/melian/pull/847), for [issue #841](https://github.com/melian-agent/melian/issues/841).

Both rounds on 3c2d89529, the `melian round` workflow's run 50550865126 and the own-build round, found the same defect in the tests. Ten payoff cases cited their file only through `evidence`, which the test helper gives the role `context`. Under the cause-paths rule such a case stopped at the cause check and never reached the guard it names: the check that every changed path is back, the guard on a path the change added, and the injection block. 78ab7d359 cites those files as causes. All 192 cases still pass, and five mutants were run by hand at 78ab7d359, each against its named case alone after that case passed unmutated:

- `changed.every` turned to `changed.some`: killed by "one cited file put back to its base and the other still changed pays nothing off".
- `entry.base !== null` turned to `true`: killed by "a cited file the change added, since deleted, is no revert" and by "since renamed".
- `!this.citation.injection` turned to `true`: killed by T20.
- The revert comparing heads alone: not killed by "a cited file outside the change that a merge of main moves", whose base and head move together. An earlier pass proved it on the case where a cited file's base alone moves.

The own-build round also found that no case tells a mode from an object ID in the revert check. 20a107fc2 adds a file put back to its base object but left executable, which stays owed. Comparing object IDs alone fails it at 20a107fc2.

Both rounds also raised a question for the maintainer. A finding's own file that has not changed since the sighting is not among the changed paths, so it never blocks a revert. Putting back one other cause file then pays the finding off while the finding's own file is still in the change. It is with the coordinator.
