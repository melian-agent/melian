# Publishing needs a shared review

Amends: [The status pools what every review recorded](2026-12-26-the-status-pools-what-every-review-recorded.md), that `melian publish` can put green over red, and that the status can go green over a red one published from findings nobody shared
Amends: [A review of advisories reads as one](2026-11-05-quiet-advisory-reviews.md), that the fold in a posted review shows the state and description of `melian/review`
Amends: [An unresolved acknowledgement fails the status, as built](2026-10-17-acknowledge-status-exact-rule.md), the status `melian publish` sets where the base writes `trust.writers: true` out
Amends: [An Actions round sets `melian/review`](2026-11-07-actions-round-sets-melian-review.md), that `melian publish` fails the status while a finding to acknowledge is open, in such a repository
Amends: [Repeating the first status after a crash](2026-10-06-first-status-replay.md), what sets the status of a publication where the base writes `trust.writers: true` out

The maintainer ruled "945 refuses" on 28 December 2026, his time, in the coordinator's session, [recorded on pull request #945](https://github.com/melian-agent/melian/pull/945#issuecomment-8142473940): where a repository shares its reviews, `melian publish` refuses a review that is not in the shared records, and says how to share it. It is for [issue #941](https://github.com/melian-agent/melian/issues/941), and serves promise 13 of [what Melian promises](../promises.md). A first form let a published review add a block of its own to the status, by [a plan](https://github.com/melian-agent/melian/issues/941#issuecomment-8087371583) of 26 December. This one replaced it before anything merged.

He answered three more questions on 1 January 2027, his time, in the coordinator's session:

- **"Publish follows shared"**, [recorded here](https://github.com/melian-agent/melian/pull/945#issuecomment-8261438681): the status `melian publish` sets passes with findings still to acknowledge, as GitHub's does, until [issue #918](https://github.com/melian-agent/melian/issues/918).
- **"Keep publishing there until 987"**, [recorded here](https://github.com/melian-agent/melian/pull/945#issuecomment-8261911850): a pull request into another branch than the default one keeps the older way, until [issue #987](https://github.com/melian-agent/melian/issues/987) saves reviews for every target branch and removes the exception. He was told the risk, which "What this gives up" names.
- **"Coordinator until 984"**, [recorded with the first](https://github.com/melian-agent/melian/pull/945#issuecomment-8261438681): it settles who closed two findings on this pull request that a probe had proved, and no rule of this decision. [Pull request #984](https://github.com/melian-agent/melian/pull/984) carries that rule.

## Problem

`melian publish` set the status from the one review its machine holds. That fails both ways:

- A review on GitHub finds a blocking problem, and the status turns red. Someone publishes a clean review of the same commit from a laptop, and it turns green.
- Someone's laptop finds a blocking problem, and publishing it turns the status red. The next review on GitHub knows nothing of it. It turns the status green again, under a comment that says the change must not merge.

## Choice

Where a repository shares its reviews, every shared review decides the status, and `melian publish` posts only what they hold too.

1. **The shared records decide the status,** by `PullRequestStatus`, whatever this machine's own review concluded. An error of the publication's own, that it could not post its review or write its ledger, is set as it is, since a person must act on it. The next publication decides the status again.

   So a finding to acknowledge no longer fails the status `melian publish` sets there, as it fails none that a round on GitHub sets. The status counts such findings. Failing them here alone would leave one commit green from GitHub and red from a laptop, by which came last. This holds until [issue #918](https://github.com/melian-agent/melian/issues/918): the maintainer ruled that an unanswered one then holds the merge by default, wherever the review ran.
2. **`melian publish` refuses a review the shared ones do not back.** Each finding it would post must be in them, and as strictly: one that blocks must block there, and one that asks for a person's read must do so there, or block. A finding that a shared dismissal closes is let through. Each report merged into it must be in the shared ones too, or dismissed there within the same merged finding, as one no milder. A report that the shared reviews hold only as part of another finding counts there as no more than it says itself. A merged report keeps no lines, so a dismissal of the same report elsewhere in the file proves nothing about it. The same holds for a review that an earlier publication planned and never posted, which the next one posts first. On a refusal nothing is posted and no status is set. The message names the findings and the two commands that share the review.

So no comment that blocks sits under a green status, now or after any later review, but for a pull request that merged into another branch meanwhile, as "What this gives up" says. Only a fix, a verifier's answer that every reader has, or a person's dismissal clears it.

Sharing a review later asks no model. `melian review "#N" --no-walkthrough --records dir:<folder>` finds the finished review in this machine's storage and writes its records.

**A repository shares its reviews when the pull request's base writes `trust.writers: true` out.** No record counts without that line, so it is the fact itself and not a sign of it. Without the line the machine's own review is all there is and sets the status as before. With `false` the status is `error`, as before.

The older way also holds for a fork's head, whose records never count, and for a pull request into another branch than the default one, which `melian records relay` refuses. Neither can have a shared review. Refusing would stop a team that shares its reviews from publishing any finding on a release branch or a stacked pull request. [Issue #987](https://github.com/melian-agent/melian/issues/987) ends the exception.

A head in the repository itself that no writer is known to have pushed, such as a bot's, cannot have one either. It is still refused, since "not known" can only mean that GitHub would not say. The message gives the reason, and says to have a writer push the head.

A missing `melian/state` never reads as "does not share". A review with something to post is then refused, and one with nothing sets `error`. So a lost branch turns nothing green.

The status is set before the comments, by [the decision that it comes first](2026-10-03-status-before-review.md). So a publication cut off by a crash leaves the right one.

A posted review names its own result "This review alone", since the status can say something else.

## Why it asks about the findings, and not whether this review was shared

A machine's storage does not say which shared record its review became. Keeping that would be a new stored shape, with a migration. And what matters is whether the status counts what is posted. A review that another one repeats in full needs no sharing.

## Why not in the publish task

The task stores which status it set. A flag beside it would be a new stored shape too. The provider that a publication posts through is handed to it each time and never stored. So the status is decided there, and a publication resumed after a crash follows it.

## What this gives up

- A review made without `--records` cannot be published from such a repository until it is shared, which takes two commands.
- A review with a finding cannot be published while someone without write permission is the one who pushed the head, since its records cannot be shared. The refusal says so, and the way out: someone with write permission pushes the head, and it is reviewed again.
- A pull request into another branch can be published red from one machine and then move to the default branch. The first shared review there reads everything, but if it misses the finding, the status turns green under a comment that blocks, and the finding was never shared. The other order is refused: where the repository already shares a review of the head, `melian publish` posts nothing for another branch, since a status stays with its commit and would still be green once the pull request moved back. Where the base writes `trust.writers: true` out, records that cannot be read refuse it too. Elsewhere they count as none.
- A publication that was cut off, before its review was posted or before Melian recorded that it was, blocks publishing at that head while it holds a finding the shared reviews lack. Only an older Melian, or a finding that left the shared reviews since, makes one. It lasts until a shared review finds it or the pull request has a new head.
- A review whose finding a later shared review refuted stays unpublished, though it was shared. The later one is the answer.
- A review that did not finish no longer makes the status `error`, where the shared ones pass. It says so of itself in its own comment.
- A clean review is published whether or not it was shared, since it posts no finding. The shared ones still decide the status.
- Two machines of a repository that shares nothing can still overwrite each other.
- An older Melian sets the status its own way.
