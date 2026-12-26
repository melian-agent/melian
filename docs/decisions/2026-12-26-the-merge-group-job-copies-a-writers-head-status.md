# PUBLISH-11. The merge-group job copies a writer's head status

GitHub's merge queue tests a pull request in a merge group, a new commit that joins it to the base. That commit has no status of its own, so a job copies one.

`.github/workflows/melian-review-group.yml` runs on `merge_group`. It checks out `merge_group.base_sha` with full history, and runs that build's `melian status merge-group --head --base`. It may read contents and pull requests and write statuses, and has 5 minutes.

**It copies only for its own pull request.** All of these must hold:

- `base_ref` is `refs/heads/main`;
- the head ref matches `^(refs/heads/)?gh-readonly-queue/main/pr-([1-9][0-9]*)-([0-9a-f]{40})$`;
- the SHA in that ref and the first of exactly two parents are both the group's base, and the second is the pull request's head;
- there is exactly one `merge_queue` rule, ALLGREEN and MERGE.

**It posts `success` only when** the head's latest `melian/review` is `success`, and that status:

- was made by a `User` with write, maintain or admin permission now;
- has a `target_url` that names that pull request;
- has a description that ends in exactly one `; base <40 lowercase hex>`, whose base is an ancestor of the group's.

Anyone with `statuses: write` can forge a status until the GitHub App is the required source.

Why: Without a copy the queue timed out and ejected every pull request.

Decided: the design not recorded; the gate's acknowledge rule maintainer 2026-11-13 (cs)

State: built. Decided, not built: the check runs `melian gate "#N"` over the shared record, a head status is display only, and an unresolved acknowledge fails the gate, by the setting in [FINDING-3](2026-12-26-an-unresolved-acknowledgement-fails-melian-review.md) ([issue #918](https://github.com/melian-agent/melian/issues/918))

Serves: [promise 1, 15](../promises.md).
