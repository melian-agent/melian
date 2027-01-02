# A dismissal may land while a review runs

Amends: [A round acts on the answer it rebuilt](2026-12-19-a-round-acts-on-the-answer-it-rebuilt.md), which records may land after a round's basis
Amends: [The status pools what every review recorded](2026-12-26-the-status-pools-what-every-review-recorded.md), that a dismissal that lands while a review runs makes the relay refuse that review's records

Status: for [issue #942](https://github.com/melian-agent/melian/issues/942). The coordinator settled the rule on 26 December 2026, as its own choice and not a ruling, after [an attack of 38 tests](https://github.com/melian-agent/melian/issues/942#issuecomment-8089507037).

## Problem

A review that reads only what is owed starts from the shared records at one commit of `melian/state`. Its own records were refused if any record of the pull request landed after that commit.

Example: a review starts. Ana dismisses an old finding while it runs, and her dismissal lands at once. The review ends, its records are refused, and the money it cost is lost. The next review starts from nothing it learnt.

## The rule

A review's records land although others landed since it started, when both hold at the commit they land on:

1. **Each record that landed since is a dismissal** of this same pull request that names the reports it answers. Its whole content must pass its check. A record that only calls itself a dismissal, or one of an earlier version, refuses the review.
2. **Nothing the review started from is gone or replaced.**

A lost race checks the new commit again. What the review skipped as covered is still judged by the records it started from, never by the dismissal.

## Why it is safe

A dismissal adds no finding, so the review cannot have missed one. Whoever decides later reads every dismissal, whenever it landed. In every case the attack compared, the answer was the one a dismissal landing just after the review gives.

A dismissal can still close a finding the running review reports, by [the rule for what a dismissal answers](2026-12-25-a-dismissal-names-the-reports-it-answers.md). It would close it had the review been refused and run again.

## What this gives up

- **A kept review may still not count.** Say that someone called a warning about planted text a false alarm, and someone else takes that back while the review runs. Then no earlier review of the change counts, by [the rule on planted text](2026-12-25-an-unanswered-report-of-planted-text-stops-every-review.md), this one included. Melian says that it saved the records, and the status then says that the review does not count. Refusing them would cost the same new review.
- **Two reviews still never both land** when they started from one commit. The second is refused, dismissal or not.
- **A review started from a plan file, or resumed after a crash, is as strict as before.** Each has a check of its own, which a dismissal still fails.

No stored shape changes, and no key.
