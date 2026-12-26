# Publishing only makes a shared status stricter

Amends: [The status pools what every review recorded](2026-12-26-the-status-pools-what-every-review-recorded.md), that `melian publish` can put green over red
Amends: [Repeating the first status after a crash](2026-10-06-first-status-replay.md), what sets the status of a publication where the base writes `trust.writers: true` out

Status: active, for [issue #941](https://github.com/melian-agent/melian/issues/941). It serves promise 13 of [what Melian promises](../promises.md). [The plan](https://github.com/melian-agent/melian/issues/941#issuecomment-8087371583) is the builder's, which the coordinator agreed on 26 December 2026. It is not a ruling.

## Problem

`melian publish` set the status from the one review its machine holds. A review on GitHub finds a blocking problem, and the status turns red. Someone publishes a clean review of the same commit from a laptop, and it turns green.

## Choice

Where the repository shares its reviews, every shared review decides the status, and the published one can only make it stricter.

1. The shared records decide, by `PullRequestStatus`, which also reads again once it has set a status.
2. Where this machine's review did not finish, or blocks on a finding of its own, that is the status. A blocking comment never sits under a green status.
3. A finding that a shared dismissal closes does not count in step 2, though this machine has not heard of the dismissal. Each report merged into the finding must be dismissed too. Records that cannot be read close nothing.

The status is set before the comments, by [the decision that it comes first](2026-10-03-status-before-review.md). So a publication cut off by a crash leaves the right one.

**A repository shares its reviews when the pull request's base writes `trust.writers: true` out.** No record counts without that line, so it is the fact itself and not a sign of it. Without the line, and for a fork's head, whose records never count, the machine's own review is all there is and sets the status as before. With `false` the status is `error`, as before.

A missing `melian/state` never reads as "does not share". It gives `error`, so a lost branch turns nothing green. The next review on GitHub makes the branch again.

A posted review names its own result "This review alone", since the status can now say something else.

## Why not in the publish task

The task stores which status it set. A flag beside it would be a new stored shape, with a migration and a reopen test. The provider that a publication posts through is handed to it each time and never stored. So the rule sits there, in one place, and a publication resumed after a crash follows it too.

## What this gives up

- A blocking finding that one machine alone holds stops counting at the next shared decision. `melian publish` says so and names the finding. [Issue #737](https://github.com/melian-agent/melian/issues/737), on a local review that counts on GitHub, is where that ends.
- Two machines of a repository that shares nothing can still overwrite each other.
- An older Melian sets the status its own way.
