# PUBLISH-12. In an outage the maintainer overrides one commit; the ruleset stays on

`main` requires `check (26)` and `melian/review`. The second has its own ruleset, GitHub's name for a branch's merge rules, and nobody may bypass it.

When Melian cannot run, the maintainer posts `melian/review` `success` on the chosen head. The description is `Maintainer override: Melian could not run; base <base sha, 40 lowercase hex>`, with the pull request as `target_url`. The merge-group job copies it. First he checks that:

- there is exactly one ALLGREEN MERGE queue rule;
- no other open pull request shares the head.

Before he overrides a group commit, he reads the queue again, and posts only on the group commit it names now.

"Never disable the `melian-review` ruleset as an outage procedure."

Why: Disabling the ruleset let queued pull requests merge unreviewed on a scratch repository.

Decided: procedure not recorded; which rounds outrank an override maintainer 2026-11-13 (cs)

State: in use. Decided, not built: the gate knows an override by its form, unless a standing round holds a blocking finding; an unreachable store copies none

Serves: [promise 1, 12, 14](../promises.md).
