# TRUST-7. A head is a writer's only when its exact pusher, from the activity API, is a writer

A writer is a login with write, maintain or admin permission on the base repository. A head is a trusted writer's only when both hold:

- it lives in the base repository, never a fork;
- the login that pushed it is a writer.

The pusher is read from `GET /repos/{o}/{r}/activity`. It is the newest `push`, `force_push` or `branch_creation` entry for the exact branch whose `after` is the exact head. No entry, no actor or an unreadable activity list means no trust. Merges and deletions name no pusher. The commit's author is never used. When the pusher is known and has no write permission, nobody else's permission stands in. Anything unreadable fails closed: the check skips with its reason, and the review is not reviewed.

Why: A maintainer can open a pull request from someone else's fork, and GitHub's events feed lagged by over six hours.

Decided: maintainer 2026-11-07, a builder's session, [issue #301](https://github.com/melian-agent/melian/issues/301), "the author fallback is retired everywhere"; base rule not recorded; the round gate's reader coordinator ([PR #299](https://github.com/melian-agent/melian/pull/299))

Serves: [promise 17](../promises.md).
