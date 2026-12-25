# Issue 905: a missing record stops every fix check

[Issue #905](https://github.com/melian-agent/melian/issues/905) asks that a lost record never hide a doubt about a fix. [The decision](../decisions/2026-12-25-a-missing-record-stops-every-review.md) sets out the rule as it ended, which is wider than the first one described here.

## What changed

- `CountedRecords` lists each record a round names, in any of its lists, that the changeset does not hold. While there is one, `FixChecks` closes nothing.
- `melian coverage` names each missing record and its round, and says what to do. Its JSON holds them under `missing`. The plan is unchanged.
- The line that corrects the last entry for [issue #855](https://github.com/melian-agent/melian/issues/855): [that entry](2026-12-25-issue-855-full-round-fixes.md) says the maintainer had already read the finding that a fixed report may carry another finding ID. He had read a milder form of it. The one in the full round added a planted answer, and he [read that one](https://github.com/melian-agent/melian/pull/902#issuecomment-8072489255) later the same day.

## Failing tests first

Eleven of the 12 new reader tests failed on 279304976, before the change. The two the issue describes failed for its reason: the finding read `covered` where it should stay owed. The twelfth, that an unreadable record refuses the whole answer, passed before and after, since the issue asks only for a test. Two test helpers for doubts moved up one level so the new tests can use them.

## Mutation proof

`coverage-reader.ts` guards trust, and its changed lines own 36 mutants. Each fell to a named test run alone, which passed unmutated first, at a4a3b0053. [The inventory](2026-12-25-issue-905-missing-record-mutants.json) lists them over `origin/main...a4a3b0053`.
