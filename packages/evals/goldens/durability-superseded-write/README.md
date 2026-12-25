# durability-superseded-write

Seeded from finding A3 of the [comparison record](../../comparisons/2026-10-03-pr-16.md) for [pull request #16](https://github.com/melian-agent/melian/pull/16): a superseded adjudication still wrote its verdict after a process kill. Recast on a new walkthrough task: the change names each walkthrough task in the review index, as adjudication does, but the task's final commit never checks that the index still names it, so a task a crash left behind writes the walkthrough of an old verdict over a newer one.

As first written, `writeWalkthrough` ignored how its task ended, so a task that was aborted or failed returned the walkthrough an earlier task stored, or `""`. A live lens rightly reported it, so [issue #666](https://github.com/melian-agent/melian/issues/666) makes it throw unless the task completed, leaving the stale write the golden's one defect.
