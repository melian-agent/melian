# A pull request merges on one full review and a review of each fix

Status: ruled by the maintainer on 2026-12-24, in the coordinator's session. He asked for the least that would let Melian's own build use delta reviews, because waiting for them kept pushing fixes into later pull requests. The coordinator set out this rule, its cost and two alternatives, and he answered "delta merge now, and fast track the rule doc pr". The conditions under Choice that he was not shown are the coordinator's, and each only narrows the rule.

Amends: [A round between fix passes reviews the fix alone](2026-12-20-a-round-between-fix-passes-reviews-the-fix-alone.md), that the final head gets a full round
Amends: [Convergence rules for the review loop](2026-10-15-review-loop-convergence-rules.md), rule 6, that the last round before the queue is a full one
Amends: [What the coordinator may do for the maintainer](2026-11-28-what-the-coordinator-may-do-for-the-maintainer.md), what the coordinator may do: it may also set `melian/review` under the conditions here

## Problem

Only a full round set `melian/review`, so a fix of ten lines cost a full round, or two where the pull request changes Melian's own code. Small defects were then left for a later pull request, because fixing them cost more than they seemed worth.

Example: [pull request #892](https://github.com/melian-agent/melian/pull/892) had six full rounds, for $107, and four rounds on a fix's range, for $30. Its last round found one small gap. The coordinator advised merging with the gap and fixing it later, because the fix would have cost about $36 in full rounds.

The owed-only round, [issue #806](https://github.com/melian-agent/melian/issues/806), will do this by itself. Its code is not ready.

## Choice

1. **Full rounds run once**, on the first reviewed head, beside the other two reviews.
2. **Each later fix gets a round on its own range**, as the amended decision sets out. The final head gets no full round.
3. **The builder posts each round's result**: its exact range, its build, its verdict line, and every finding above advisory with what answered it.
4. **The coordinator checks the chain**, from the last full round's head to the final head, and records the check in a comment. It sets `melian/review` to `success` on the final head only when all of these hold:
   - The ranges join up with no gap. A range starts afresh only at a merge of `main`.
   - Each round reviewed what it was given. A round that reads `not reviewed` is no link.
   - Each merge of `main` holds exactly what git makes of its two parents: `git show --remerge-diff <merge>` prints nothing. Code written into a merge is in no range.
   - Every finding above advisory, from the full round and each range, is answered. An acknowledge finding is fixed, dismissed or recorded as read. A blocking one is fixed or dismissed; a recorded read answers it only when it is a policy notice. Who may do each does not change: every injection flag stays the maintainer's.
   - Where a fix changes source code under `packages/` or a script, the coordinator has read that change itself. The builder's rounds ran on the pull request's own build, so on Melian's own code the change helps judge itself.
   - CI is green on that head, and no round is queued or running on the pull request. A status set by hand during a round would hide that round's result.

A new full round is needed when the fixes since the last one pass 1,000 changed lines of code, tests included and documents, inventories and generated files left out. It is needed too when a fix changes Melian's own review settings, `melian.yaml` or anything under a `.melian/`, or when resolving a merge conflict wrote code that neither side had, beyond keeping both sides' lines or regenerating a generated file. No range covers that code, since a range starts at the merge.

A pull request the coordinator wrote never gets its status by the coordinator's hand. A `melian round` workflow run sets it.

The status names the pull request and ends with the base the last full round reviewed against. The merge-group check refuses a base that is not in `main`, so a stacked pull request cannot land on a review against its parent's branch while the parent is unmerged:

```bash
gh api repos/melian-agent/melian/statuses/<head sha> -f state=success -f context=melian/review \
  -f target_url=https://github.com/melian-agent/melian/pull/<n> \
  -f description="Coordinator: full round and fix rounds checked; base <the last full round's base, 40 lowercase hex>"
```

## Why

- It needs no new code. Melian already reviews any range, and the merge-group check already accepts a writer's status.
- Every changed line is still reviewed before the merge, once in a full round or once in a fix's range.
- A fix made now costs less than an issue, a branch and three reviews later.

## What this gives up

- **A fix that breaks unchanged code is easier to miss.** The final full round was the net for that. Tests remain, and a lens may still look outside its range.
- **Rounds sample.** Several full rounds each read a different part of the pull request, and late ones found defects early ones missed. One full round is a thinner net.
- **The status rests on agents.** It says that the builder reported its rounds truly and that the coordinator checked them, where a workflow run's status says a build of `main` reviewed the head. The posted results and the coordinator's comment let anyone check it afterwards.
- **No build of `main` reviews a fix.** On Melian's own code, a fix that made reviews find less could pass its own round. The coordinator's read of the source change is the guard, and the next pull request's rounds run on the merged code. A round of the fixes on `main`'s build would be a stronger guard, at about $7 and ten minutes a pull request.

The rule ends when the owed-only round sets the status from records.
