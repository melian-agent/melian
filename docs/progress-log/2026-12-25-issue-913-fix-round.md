# Issue 913's fix round

For [issue #913](https://github.com/melian-agent/melian/issues/913). A round on [pull request #931](https://github.com/melian-agent/melian/pull/931)'s first fixes, 19670273c...7330ebdd4, did not block. It left twelve findings to acknowledge.

- Seven of them name one defect: 6fddab0a4aa9c778, e6b1ecfc1a59c936, 05285f1a55da7e59, 36bc6b045fc1a746, 6568a6d59d44f620, b6516690ab0cb3eb and dbd522c45523c014. `Changeset.withId`, which gives a pull request's changeset its ID, dropped the commit the first fixes had made the range keep. So a pull request's base was read again at each use. `withId` now carries it.
- 0b45e114ebb4a37e and e5a451bfc4afbe25: the name was checked for ambiguity after its commit was read, so a tag that went in between was missed. `sideOf` now checks the name first and reads the commit from the full name git gave.
- 6959d67ed7e118f1: the refusal told a person with a remote branch's name to write `refs/heads/origin/main`, which does not exist. It now gives both forms.
- 7e55671b77d552a2: `mergeBases()` reads the branch again. It does so on purpose, to notice that the branch moved, and the decision now says so.
- d7b7dc5b882bc6a0: a name that only a tag carries is read as that tag. The decision names this limit.

The tests of the first two failed before their fixes: a pull request's base followed the moved branch, and the deleted tag's commit was kept.

[2026-12-25-issue-913-fix-round-mutants.json](2026-12-25-issue-913-fix-round-mutants.json) covers the pass with claims in `changeset.ts`: 15 mutants, all killed, each run alone against its named test. One survived at first, in a condition that decided nothing, and the condition is gone. Stryker makes no mutant of the one line in `withId`; putting the old line back by hand fails its test.
