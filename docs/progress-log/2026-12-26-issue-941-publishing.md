# Issue 941: publishing needs a shared review

For [issue #941](https://github.com/melian-agent/melian/issues/941), on [pull request #944](https://github.com/melian-agent/melian/pull/944). [The decision](../decisions/2026-12-28-publishing-needs-a-shared-review.md) holds the rule and why.

- **Built:** where the base writes `trust.writers: true` out, every shared review decides the status `melian publish` sets, by #944's code. `melian publish` refuses a review while a finding it would post, one that blocks or asks for a read, is not in the shared reviews as strictly.
- **Unchanged:** a repository that shares nothing, a fork's head, and `trust.writers: false`.
- **No stored shape changes.** The status is decided in the provider a publication is handed.

## The first form

It let the published review add a block of its own to the status. The next shared review then turned the status green again, and `melian publish` only warned of that. I had told the coordinator that this pull request ends that gap, and the maintainer accepted the gap in #944 on my word. Reading the decision again showed it did not, before anything had merged. This form does. It is also smaller: nothing weighs one machine's findings against the shared ones any more.

A fresh reader of the first draft had found that it left a status green under a blocking comment, and that its message for a lost branch would have reopened the hole. Neither can happen here: such a review is refused.

The test of the issue's own example failed on the old code first: `expected [ 'success', 'success' ] to deeply equal [ 'failure' ]`.
