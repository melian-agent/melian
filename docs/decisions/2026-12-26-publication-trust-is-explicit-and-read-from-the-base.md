# PUBLISH-4. Publication trust is explicit and read from the base

The root policy at the pull request's base says whether writers are trusted. Every caller that publishes passes it. Leaving it out is refused before any write. Only migrations of old stored tasks and documents default to trusted writers.

With `trust.writers: false`, publication posts the review and ledger, sets `melian/review` to `error`, prints why and exits 0.

Each revision records the publisher's login, its permission on the repository, the author's permission and the trust setting. What is unknown stays unknown. A change in any of them ends an interrupted task as superseded before any write. For a login or a permission, that holds only when the old value was known. "An author without write permission does not block a maintainer publishing a full review."

Why: Any writer can set the same status, so a defaulted trust widens who is trusted without a word.

Decided: not recorded

Serves: [promise 8, 15](../promises.md).
