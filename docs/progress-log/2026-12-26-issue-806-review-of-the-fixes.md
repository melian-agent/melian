# Issue 806: the review of the first fixes

For [issue #806](https://github.com/melian-agent/melian/issues/806). A Melian review of the first fix pass alone, `a159b02a3...931acfdaf`, 674 changed lines of code, on the branch's own build. It raised two policy notices, three findings to acknowledge and 11 advisory ones.

- **The named round was checked too late.** On the first review of a head, an old answer from GitHub holds no round at all, and Melian then set `error` without looking for the one it was told to hold. It now sets nothing. Three lenses found it.
- **`melian dismiss` could set a status, fail to read again, and say it had set none.** It now names the one it set.
- **A rerun of every job wrote no `error`** when its records were lost, though it had set `pending` itself. The pending job now hands on the attempt it ran in.
- **The text for a lost record still named the old way out.**
- **Nothing held which answer says a skipped lens is covered.** A test now does.

Two of its advisory findings are of [pull request #936](https://github.com/melian-agent/melian/pull/936), which this branch holds, and went to its builder.

## Mutants

[The inventory](2026-12-26-issue-806-review-of-the-fixes-mutants.json) covers `931acfdaf...f8a9ac13b`: nine mutants, all killed, each alone against its named test. The three named tests pass unmutated.
