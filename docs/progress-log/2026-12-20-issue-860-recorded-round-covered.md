# [Issue #860](https://github.com/melian-agent/melian/issues/860): a recorded round decides a skip as covered from its basis

[Issue #860](https://github.com/melian-agent/melian/issues/860), part (a1) of [the owed-only round decision](../decisions-archive/2026-12-19-a-round-acts-on-the-answer-it-rebuilt.md), on [pull request #871](https://github.com/melian-agent/melian/pull/871).

`RecordedRound` now decides a round that skips a lens as covered only from the answer its reader's own store gives at the account's basis, passed in as `RecordedRoundContext.covered`. A round with no such skip reads as before. It reads the round not reviewed when the account names no basis, when the reader can read no store, when the round holds a lens record of a lens it skips as covered, or when the reader cannot read the basis's state.

`melian findings --records dir:<path>` reads one directory store. So it honours a `dir:` basis whose every listed record that store holds. It reads a `git:` basis, or a list naming a record it lacks, as a state it cannot read. It computes the answer from the listed records alone under the basis's policy, through `ReviewSource.covered`, which the relay now calls too.

Hand mutants, run at this commit against their named tests: eight in `packages/pipeline/src/recorded-round.ts` and three in `packages/cli/src/commands.ts`, all killed.

The fix pass removed all of this before merge, as [its entry](2026-12-20-issue-860-fix-pass.md) says: a recorded round with a basis now reads not reviewed until [issue #877](https://github.com/melian-agent/melian/issues/877).
