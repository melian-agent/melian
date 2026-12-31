# Issue 941: publishing needs a shared review

For [issue #941](https://github.com/melian-agent/melian/issues/941), on [pull request #945](https://github.com/melian-agent/melian/pull/945). [The decision](../decisions/2026-12-28-publishing-needs-a-shared-review.md) holds the rule and why.

- **Built:** where the base writes `trust.writers: true` out, every shared review decides the status `melian publish` sets, by [#944](https://github.com/melian-agent/melian/pull/944)'s code. `melian publish` refuses a review while a finding it would post is not in the shared reviews as strictly.
- **Unchanged:** a repository that shares nothing, a fork's head, and `trust.writers: false`.
- **No stored shape changes.** The status is decided in the provider a publication is handed.

## The first form

It let the published review add a block of its own to the status. The next shared review then turned the status green again, and `melian publish` only warned of that. I had told the coordinator that this pull request ends that gap, and the maintainer accepted the gap in [#944](https://github.com/melian-agent/melian/pull/944) on my word. Reading the decision again showed it did not, before anything had merged. This form does. It is also smaller: nothing weighs one machine's findings against the shared ones any more.

A fresh reader of the first draft had found that it left a status green under a blocking comment, and that its message for a lost branch would have reopened the hole. Neither can happen here: such a review is refused.

The test of the issue's own example failed on the old code first: `expected [ 'success', 'success' ] to deeply equal [ 'failure' ]`.

## Mutation proof

[The inventory](2026-12-28-issue-941-shared-review-mutants.json) covers `d232d08c8` to `ba2b20921`: 88 mutants, 86 killed and 2 equivalent. A first run left 15. Two were the equivalent ones, five needed the test file of the line they sit on, and eight showed gaps. No test had a machine with no review, two findings refused at once, a merged finding of which the shared reviews hold one report, a finding that only a record no round names holds, or a clean review where the shared records cannot be read. Each has one now.

The maintainer then ruled that every published finding must be in the shared records, and this form had let an advisory one through. The test failed first, with exit code 0 where 1 was due. That change has [an inventory of its own](2026-12-28-issue-941-every-finding-mutants.json), `a45236e7b` to `cbd3f5365`: 25 mutants, all killed.

## The fixes after the first reviews

The four first reviews read `d12e0d62f`. None found a block on GitHub's side; the review of record would have blocked. Each problem below had a test that failed on that head first, but for the documents.

- **A dismissal elsewhere in the file let a blocking comment through under green.** A merged report now counts as dismissed only within the same merged finding, and as no milder. My first fix compared the severity alone, and its own test took the wrong outcome as right. The review of record's probe showed it, before anything was pushed.
- **An abandoned publication, or a refused ledger, left green and said it had set an error.** The provider now replaces the review's own status alone.
- **An earlier publication that was cut off could still post a finding nobody shared.** It is checked as the current one is.
- **A pull request into another branch could publish no finding, and the way out always failed.** It keeps the older way. The coordinator asked what a move to `main` then does. A test showed a red status turning green there, with the finding never shared, so the decision names that gap. A head no writer is known to have pushed is still refused, and told why.
- **The status no longer linked to the ledger.** It does again.
- **The comment of a `melian round` said that earlier reviews cover files no review reads.** It now says that such a file may be kept from every reviewer.
- **That comment also told people to start a round that could not help.** A finding can stay open whatever is read, until a person answers it or its code changes. On [pull request #968](https://github.com/melian-agent/melian/pull/968) the comment asked for another round all the same, which cost $10.21. `melian status review` now lists such findings as `waits`, apart from the files a review can still read, and the comment gives the command that answers them. Read on that pull request's records, it lists three findings and no file.
- **A finding a later shared review refuted is refused with advice that did not help.** The message says that the later review answered it.

The second round read the fixes at `88d1ede5f`, and nothing blocked. It found three things more:

- **A review that changed while `melian publish` ran could be posted unchecked,** and set its own status. Publication is now handed the verdict that was checked, and refuses another.
- **A push during a publication could put the status on the new commit.** The status is now decided for the commit being published alone.
- **Two older decisions fail the status `melian publish` sets while a finding to acknowledge is open.** The decision now names both.

The third round read `d939ab5d1`. Four of its reviewers and its verifier failed, for a reason its shared records do not hold, so older findings that were fixed by then stood again. Its new ones that were real:

- **A file still to read could go unnamed** when another round waited for a person. Each is now taken from the round that has it.
- **A review that was out of date was told to be shared,** which could not work. It is told to be made again, as before this change.
- **`docs/design.md` stated the old status in one more place.**
- **A pull request moved to another branch and back turns the shared decision off on purpose.** The decision names it, beside the gap it already named.

[A trial of independent judges](https://github.com/melian-agent/melian/issues/983) found two more in that round's reading, before the next round:

- **A push just after the last status was set made a finished publication report a failure.** The second read, made once the status is set, now only looks for a change.
- **A dismissal on the same machine while `melian publish` waits could change the verdict it posts, and that verdict's own pass was then set.** Now no pass or failure is set but the one the shared reviews decide. Such a dismissal can only take findings away, and a new review starts a new round, which the publication refuses.

The fourth round read `75723a26a`, and nothing blocked. Four of its findings were real, each with a test that failed there first:

- **Once a status was set, the second read no longer checked which branch the pull request merges into.** The fix for the push above had brought that in. A move to another branch could then set a status by that branch's rules.
- **`melian publish` compared findings with the shared reviews by the rules this clone last fetched,** while the status used those `main` has now. Both use those of `main` now.
- **Records that kept changing left the last status standing,** which could be green over a newer block. It is an error now.
- **Moving a pull request away and back** could put one machine's green over a shared block. `melian publish` now refuses for another branch where the repository shares a review of the head.

The fifth round read `453da0acf`, and nothing blocked. Two of its findings came from the fixes above:

- **A pull request that moved to another branch kept the status just set,** decided by the rules of the branch it left. It is an error now.
- **The check for another branch also ran where a team shares nothing,** and a store that could not be read stopped its publishing. It counts as no shared review there.
- **A mild report merged into a blocking finding counted as shared at the blocking strength.** It counts as what it says itself.
- **The records were decided for whatever the clone's refs said by then.** A second command in the clone can move them, so a status could say what the records of another head decide. The pull request that was fetched is now handed on, as [issue #977](https://github.com/melian-agent/melian/issues/977) proposes.

One stays as it is. A review that GitHub took, just before a crash kept Melian from recording it, stops publishing at that head while it holds a finding the shared reviews lack. This build checks every finding before it posts, so only two things make one now: an older Melian, or a shared review that has since refuted the finding. It ends with the next head.

## One case, before and after

The shared reviews hold a blocking finding, and this machine's review of the same commit is clean. Before, `melian publish` set `success`. Now it sets `failure`, as `melian status review` and `melian dismiss` do, since all three ask `PullRequestStatus`. One distinction stays: for a pull request into another branch the same input still sets `success`, because no shared review can exist there. [Issue #987](https://github.com/melian-agent/melian/issues/987) removes it.

## Mutation proof of the fixes

[The inventory](2026-12-28-issue-941-first-reviews-mutants.json) covers `d12e0d62f` to `d090d2292`: 141 mutants, all killed. A first run at `0a20278c7` left 10. Four fell with simpler code, and the others showed gaps: no test had a report merged in without a severity, a dismissed report that a finding only lists, or a machine that had published nothing. The last run left one, a finding with two open reports of which one holds the file. That test came after it, and the mutant then failed three tests.

[The inventory of the second round's fixes](2026-12-28-issue-941-second-round-mutants.json) covers `88d1ede5f` to `f87698a28`: 16 mutants, all killed.

[The inventory of the third round's fixes](2026-12-31-issue-941-third-round-mutants.json) covers `18e91a4a8` to `f1f9669fb`: 29 mutants, all killed. One had survived, and showed that no test put a refused round before one that waits for a person. That test came after it, and fails with the mutant.

[The inventory of the trial's two findings](2026-12-31-issue-941-trial-findings-mutants.json) covers `05bb84e48` to `23318ba7f`: 28 mutants, all killed. Three had survived. They showed that no test moved the base alone after a status was set, or let a record land under a status asked for one revision. Both tests came after, and each mutant fails one of them.

[The inventory of the fourth round's fixes](2026-12-31-issue-941-fourth-round-mutants.json) covers `75723a26a` to `83d9a11b9`: 58 mutants, all killed. A first run left six. Five sat on one line, which is simpler and stricter now: any shared record of a head counts there, not only a finished review. Three tests followed, each failing with its mutant.

[The inventory of the fifth round's fixes](2026-12-31-issue-941-fifth-round-mutants.json) covers `453da0acf` to `6e934389d`: 72 mutants, 71 killed and 1 equivalent. A first run left seven. Four needed the test of the command they serve, one showed a missing case, one fell with simpler code, and one is the equivalent.
