# The branch a range names judges it

For [issue #913](https://github.com/melian-agent/melian/issues/913), by [the decision](../decisions/2026-12-25-the-branch-a-range-names-judges-it.md).

- `Changeset.namedBase()` gives the commit the base a range names is at. `ReviewSource.ofRange` reads a range's policy there, and `trustsWriters`, the mutation check's settings and a checked-out range's coverage answer read it too. `mergeBases()` and `historyBase()` call it in place of their own lookups.
- The tests are in `packages/cli/test/range-policy.test.ts`. The first runs the real command on the issue's example. Before the fix it printed a passed verdict with no check in `ran`. Ten of the first 14 tests failed without the fix, each for its own reason.
- One existing test in `owed-review.test.ts` handed in the merge base as the policy commit. It now hands in the named base, as the command does.

[2026-12-25-issue-913-mutants.json](2026-12-25-issue-913-mutants.json) holds the 11 generated mutants of `commands.ts` and `changeset.ts`; Stryker makes none of the one line in `owed-answer.ts`. All are killed, each run alone against its named test. One survived at first and got a test. Stryker makes none for putting the merge base back, so I did that by hand in three places, and dropped the one read a range's policy and basis share. Each of the four fails a test.
