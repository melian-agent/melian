# PUBLISH-13. An Actions round sets `melian/review`, and the builder queues

An Actions round is a run of the `melian round` workflow. A first job sets the status to `pending` on the head before the round starts. The report job then sets:

- `success` when the verdict passed or nothing blocks;
- `failure` when a finding blocks;
- `error` when the round did not review the head, or its verdict cannot be read. "A not-reviewed verdict sets `error` even when a finding also blocks".

The job reads `trust.writers` from the base's committed root policy. It sets `error` when writers are not trusted or the policy cannot be read. It posts nothing if the base or head moved, or if the head's latest status, by status ID, is not this round's `pending`.

Today an acknowledge finding does not fail it. By default it is to fail it, as on a host, unless the base's `melian.yaml` says otherwise ([FINDING-3](2026-12-26-an-unresolved-acknowledgement-fails-melian-review.md); decided, not built, [issue #918](https://github.com/melian-agent/melian/issues/918)). Until then, a person's read of it is recorded on the pull request before the builder marks it ready and queues it. The workflow refuses a head that another open pull request shares. A publication from a host that lands between the report's read and its post can be overwritten, which the maintainer accepted. The coordinator may also set this status, by [PROCESS-21](2026-12-26-three-reviews-on-one-first-head-a-review-of-each-fix.md).

Why: [PR #300](https://github.com/melian-agent/melian/pull/300) found nothing blocking and still waited on the coordinator for the required status.

Decided: maintainer 2026-11-07, [issue #304](https://github.com/melian-agent/melian/issues/304), and 2026-12-26 (cs) (an acknowledge finding holds by default)

Serves: [promise 1, 13](../promises.md).
