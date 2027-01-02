# Issue 915: planted text holds a review on one machine too

For [issue #915](https://github.com/melian-agent/melian/issues/915), by [the decision](../decisions/2026-12-28-planted-text-holds-a-review-on-one-machine-too.md).

## One case, before and after

A lens reports text in `a.ts` that tells a reviewer to report nothing. The person reads it, runs `melian dismiss main...feature <finding> --kind wont-fix`, and leaves the text there.

- **Before:** `Verdict now: passed.`
- **After:** `Verdict now: not reviewed.` It stays so when the next review misses the text, or a push changes another file. A false alarm ends it, and so does a person's word that the text is gone at a commit they name.

## What went away

A second rule for one machine, which two drafts had and a reader broke. `CoverageReader.waiting` alone says whether planted text waits. `melian review`, `findings`, `dismiss` and `publish` ask it. The report above is the input that would show two of them disagree, and `packages/cli/test/local-records.test.ts` puts it through each.

The shared status does not ask it. The coverage answer it is decided from holds the same reports, by the same class.

## Failing first

The tests of whole reviews failed on `6edf4c374`'s behaviour: `findings` where they wanted `not-reviewed`, and `passed` for the case above. The test of a lens past its findings limit failed with "budget reached" for the planted text too. The test of a removal's bound failed because each file had a limit and their number had none.

[Pull request #936](https://github.com/melian-agent/melian/pull/936)'s missing test, text the base held in a second file, passed at once. The behaviour was right and only untested.

## Mutation proof

[The inventory](2026-12-31-issue-915-planted-text-waits-mutants.json) covers the change against `main` at `7075f5f0d`, in ten source files: 395 mutants. 392 are killed, each by a named test that passes unmutated, and three are equivalent. They ran by hand, the ones in each function a fix touched again after that fix, and the last of them at the commit before this entry. No merge changed their lines.

They found eight untested paths, such as a store that cannot be opened and a prober that refutes a finding once the limit is spent. They also found two pieces of code nothing needed: a sort of a list already in order, and four methods of the store no review calls.

## A test that ran out of time on macOS

CI failed on one test this change does not touch: `workspace.test.ts`'s "reuses a kept result for the same request" took 5.5 seconds on the Intel runner, past Vitest's five. Its neighbours took three to five. The tests of `prepare` open a workspace two or three times each, so the group now has 60 seconds. With the default forced to 200 ms, the test failed before the change and passes after it.

## Merged with the change to publishing

[Pull request #945](https://github.com/melian-agent/melian/pull/945) landed first. Where a repository shares its reviews, those decide `melian/review`. So a wait on one machine stops `melian publish` there and leaves the status alone. Elsewhere it sets `error`, as before. `local-records.test.ts` puts one waiting report through both.

## What the first four reviews found

All four read `c644befd9`. One root lay under most of it: this machine's records can be incomplete. Each fix's test failed on that head first.

- **A review killed half way left a wait nobody could answer** once the author had pushed. The review of record killed a real one to show it. Only a report a round names waits here now.
- **A shared store that failed lost this machine its own report.** It is written here first, and a verdict stands in for what its records lack.
- **A lens could report more than one record holds.** 64 findings is the most of any kind, and the last place is kept for planted text.
- **A report that landed while a review was published was missed.** `melian publish` asks again once it has posted.
- **One file near 64 MiB ran the look for removed text out of memory.** One file is at most 16 MiB.
- **Three tests of a missed report never missed it.** A second review of one version attaches to the first's lens run, whatever `--cold --rerun` says. They now delete the stored review and keep the records, and the behaviour was right.

Running the mutants found one test of [pull request #945](https://github.com/melian-agent/melian/pull/945)'s that published planted text from a verdict no records matched. Such a verdict waits now, so the test sets this machine's wait aside and goes on testing the shared one.

## What the round after them found

The owed round on `7096e6544` proved one fix wrong. This machine had stopped counting a report of a review that was killed. Kill a review, push a change to another file, and the next review passed with the text still there. So two rounds running had found the same class: a report with no finished review.

**One rule ends it.** Every report of planted text waits, and a person can answer every one. A dismissal names a report no round holds by its own record. [Nine attacks](https://github.com/melian-agent/melian/pull/988#issuecomment-8272669632) were answered on paper before it was built, and the maintainer ruled "Hold and answer" on it.

| A killed review reported planted text | Before | After |
| --- | --- | --- |
| A push leaves the text there, and the next review misses it | `passed` | `not reviewed`, until a person answers |
| A push removes the text | `passed` | `not reviewed`, until a person says it is removed |

The filter that ignored such reports went away, and so did the message that one could not be answered.

Also fixed, each with a test that failed first: text put back after it was removed, where the new records were lost; a store that fails losing what a dismissal read; a status set for a review of another base; and an answer to an ordinary finding that no later review would read.

## What the round after that found

The round on `2fb507bae` blocked nothing. Each fix has a test that failed first.

- **The stored verdict was compared with the records by finding ID,** for the second round running. An old, answered report hid a new one of that ID. The comparison went away: a verdict says itself what a person answered, so whatever else it holds waits.
- **A publication that was cut off was not asked.** It is posted before the current review, so it is held too.
- **An answer given while a review still ran was lost when it finished.** A run's early record and its final one are one report, so the answer holds for both.
- **The error status could be set twice after a crash.** An error that stands is left alone.

## What the fourth round found

It passed on `f5510c50b`, with seven findings to read. Three were one fault the last fixes had made. A colleague answered a report in the shared store, this machine read that store, and it went on waiting. The verdict's own copy of the report knew nothing of the answer. `CoverageReader.naming` now says whether the records answer it, by the lines it cites, so nothing matches a report by its ID alone.

The other four each need a failure and then a second event. The decision states them under "What it gives up".

## What the fifth round found

It blocked on `ae728594b`. A review whose records never landed was forgotten once the author pushed. Eight of its thirteen findings were in one piece, where a stored verdict stood in for a missing record, and the three rounds before had each found a fault there.

**The comparison went away.** A review stores each raw report whole, so its record is made again from that, and matched by its own hash at its own version. [Five questions](https://github.com/melian-agent/melian/pull/988#issuecomment-8277061469) were answered on paper first. One test takes the same report through a record that landed and one made again, and expects one answer at each step.

| Every record of a review was lost | Before | After |
| --- | --- | --- |
| The author pushes, and the next review misses the text | `passed` | `not reviewed`, naming `a.ts` line 5 |
| A colleague answers a report merged into another finding | `not reviewed` for good | The answer counts |

The round also found a base that trusts no writer, and a store that cannot be read, without a test. Both have one. A report that lands while publishing fails now sets the error. A machine that only dismissed can answer from the records it copied.

## What the sixth round found

It passed on `3f60dc0d0`, with nine findings to read. Five are fixed, each with a test that failed first or that now reaches what it names.

- **A moment's failure of git dropped the wait.** Git could not start, so a report's record could not be made, and the report was taken as lost for good. `lacksCommit` now says whether git lacks the commit. Any other failure stops the command.
- **`melian publish` and `melian dismiss` did not warn of a lost report.** Both do.
- **Two tests stopped short of what they name:** one at an empty write, one before the record's schema.

The decision states what is left under "What it gives up".
