# Issue 806: the full round on `main`

For [issue #806](https://github.com/melian-agent/melian/issues/806). [Pull request #944](https://github.com/melian-agent/melian/pull/944) stood on `main` for the first time at `7352f29ca`, and had [its full round](https://github.com/melian-agent/melian/pull/944#issuecomment-8136238048) there. The round blocked on one thing, the notice that a workflow file changed, which the maintainer had read. It raised four findings about the code:

| Finding | What was wrong | What it does now |
| --- | --- | --- |
| `ed7ca721fc8eff45` | A review was thrown out once `main`'s table of what blocks had changed. A finding of its checks that are not lenses went with it, and a second review that lacked it turned the status green | The status resolves every finding by the present table, and throws no review out for another one |
| `cb75890703e4116b` | The status could carry hidden control characters | They are spelt out. A file name cannot bring them, since Melian reviews no change that has one, but a reason can also quote a record |
| `a5cb2f6b70632b2c` | The count of files read held files outside the change | It counts changed files alone |
| `d16fdafd63e16521` | The status can go green over a red one a machine published from findings it never shared | Written down as a limit, which [issue #941](https://github.com/melian-agent/melian/issues/941) ends |

The first had a second door, which the round did not name. A review was also thrown out once `main` added a check. Now it no longer counts as complete, and still counts what it found.

Each fix began with a failing test. For the first, the status read `success` where one finding blocks. For the second door it read `error`, which one clean review would have turned to `success`.

## Attacked before its review

The coordinator asked for that, since the first fix decides what may merge. A P2 finding was made under each of block, acknowledge and advisory, and `main`'s table then changed to each of the three. In all nine cases the status at once says what a new review under the new table then says, and `basis-round.test.ts` keeps them. So it is for a table in a folder's own `melian.yaml`. A finding no verifier judged stays undecided under any table.

A rule made milder frees an older finding at once. The coordinator first asked that it should not, and withdrew that: it is what the maintainer's ruling "944 current rules" means.

## Mutation proof

[The inventory](2026-12-28-issue-806-full-round-mutants.json) covers `7352f29ca` to `bd57f1a78`: 25 mutants in the two source files, each killed by a named test that passes unmutated. One lived at first: which reason a round gives when it owes files and its account differs too. A test now holds that the owed files speak first.
