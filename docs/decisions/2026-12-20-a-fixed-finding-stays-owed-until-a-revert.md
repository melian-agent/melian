# A fixed finding's file stays owed until a revert

Amends: [the variant decision](2026-12-16-a-sighting-belongs-to-one-lens-variant.md), its open question whether a fixed finding keeps its file owed at every later head

Choice: a fixed finding's file stays owed to its lens while the file is in the change. The debt lasts until a sighting of the finding by that lens variant stands again, or until [issue #855](https://github.com/melian-agent/melian/issues/855) gives a lens an explicit check that a finding is fixed. A dismissal does not end it: a dismissal applies only to a standing sighting, and a fixed finding's sighting has fallen. A true revert takes the file out of the change, so nothing is owed for it and no new review is needed. Nothing else pays the debt off: not a later read that finds nothing, and not a cited file put back while the finding's own file stays changed.

Why: the maintainer ruled on 2026-12-20, in the coordinator's session, "847 remove payoff", recorded by the coordinator in the newest coordinator comment on [pull request #847](https://github.com/melian-agent/melian/pull/847). The ruling ends a payoff that could never work.

## The problem the payoff meant to solve

A sighting falls once any path it cites changes, and the lens then owes the finding's file for `changedFinding`. For example, `correctness` sights finding F on `a.ts`, citing `lib/x.ts`. The author fixes `lib/x.ts`, and every later round owes `a.ts` to `correctness`, though a later read found nothing.

## What was tried, and why it was removed

Builder agent: [pull request #847](https://github.com/melian-agent/melian/pull/847) built a payoff in three forms, each narrower than the last.

1. A later read that covered the file and every changed cited path paid the finding off. The maintainer approved it on 2026-12-16, recorded [on issue #841](https://github.com/melian-agent/melian/issues/841#issuecomment-7759254352). The review rounds then found route after route by which a read that said nothing paid off a true finding: a reworded injection, a policy the read no longer held, an injected file renamed or read by tool. Each fix closed one route and left the class open.
2. The maintainer narrowed it to a revert on 2026-12-20, "847 narrow to revert": every changed cited path back at the base the sighting saw. He then ruled "847 cause paths only": at least one of those paths must be a cause, never only context.
3. The last form also required the finding's own file to be back at its base. But a file at its base on both sides is out of the change, so it has no row in the round's plan, and there is nothing left to pay off. The payoff could clear no row. The ruling removed it.

A revert of only a cited file, with the finding's own file still changed, is no revert: the finding's file still holds changed code the finding was about, so a lens should read it again.

## Costs

- **A fixed finding keeps its file owed.** That reviews too much, never too little, until issue #855's check. Dismissing the finding does not end the debt.
- **A merge of `main` keeps it owed too.** [Issue #846](https://github.com/melian-agent/melian/issues/846) is the way to end that debt.

The code of the removed payoff is at commit 8800616ba, and a draft of its last form on the branch `claude/issue-841-own-file-back`.
