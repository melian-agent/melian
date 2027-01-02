# One round on GitHub follows each batch of fixes

Supersedes: [The coordinator's conditions are in one place](2026-12-26-the-coordinators-conditions-are-in-one-place.md)
Amends: [A round between fix passes reviews the fix alone](2026-12-20-a-round-between-fix-passes-reviews-the-fix-alone.md), the whole of it: nothing in it holds but what this file restates
Amends: [A pull request merges on one full review and a review of each fix](2026-12-24-a-pull-request-merges-on-one-full-review-and-its-fixes.md), the whole of it: nothing in it holds but what this file restates
Amends: [What the one-full-review rule also asks](2026-12-24-what-the-one-full-review-rule-also-asks.md), the whole of it: nothing in it holds but what this file restates
Amends: [Convergence rules for the review loop](2026-10-15-review-loop-convergence-rules.md), rule 6, that the last round before the queue is a full one
Amends: [The three reviews run first on one head](2026-11-27-three-reviews-on-one-first-head.md), what follows that head: one round for each batch of fixes, which reads what is owed
Amends: [The coordinator acts on what the maintainer already decided](2026-12-20-the-coordinator-acts-on-what-the-maintainer-already-decided.md), that a policy notice it reads is at acknowledge, but for the macOS test list, and never one that changes what the coordinator may do; and that a dismissal needs a host round
Amends: [The coordinator reads a finding the maintainer already ruled on](2026-12-12-the-coordinator-reads-a-finding-the-maintainer-ruled-on.md), condition 1: a round on GitHub raised the finding, and `melian/review` is `success` on the head, whichever round set it
Amends: [What the coordinator may do for the maintainer](2026-11-28-what-the-coordinator-may-do-for-the-maintainer.md), who answers a blocking policy notice, and that a change to these powers is always the maintainer's to read

Status: for [issue #1002](https://github.com/melian-agent/melian/issues/1002). The maintainer ruled the three parts quoted under "Choice" in the coordinator's session, on the dates given there. Taking out the rules that delta review replaced is the coordinator's brief, and this text waits for his read.

Four decisions end here. Three of them are amended in whole and not superseded, since later ones amended them, and the index refuses to retire a decision that any other amends, even one that is retired itself.

It changes how we review Melian's own pull requests, and nothing Melian does. It serves promises 7 and 24 of [what Melian promises](../promises.md).

## Problem

Since [pull request #944](https://github.com/melian-agent/melian/pull/944), a round on GitHub reads only what is still owed, and the status is decided from every review the pull request shares. `AGENTS.md` still held the rules made for the time before that. A builder reviewed each fix as a range on its own build. The coordinator checked by hand that the ranges joined up, and then set the status.

Both were still followed. In one week a pull request paid for three range reviews that GitHub could not count.

Those rules were to end once the owed round could do their work. The maintainer asked first for a check by hand. [It is done](https://github.com/melian-agent/melian/issues/806#issuecomment-8269223313): four merged pull requests, 581 pairs of a reviewer and a file, and no mismatch.

## Choice

1. **After the first reviewed head, each batch of fixes gets one round on GitHub,** and nothing else. It reads what is owed and decides the status. Nobody sets `melian/review` by hand.
2. **Nothing calls for another full review.** A file that a fix, a merge or a hand-resolved conflict changed is owed again, and so is one for which `melian.yaml` or a standard changed. An edited reviewer is the exception, under "What this gives up". An exception is the maintainer's, for one pull request.
3. **A round of the branch's own build is for the first reviewed head** of a change to Melian's review code.
4. **Fixes come in one batch.** The maintainer, 27 December 2026: "Batch and test". An advisory alone starts none.
5. **A fix stays with the pull request it was found on.** The maintainer, 28 December 2026: "with delta reviews, why not keep the fix with the PR it was found on?" It gets an issue of its own only when the problem was there before and is unrelated, or needs a design or a ruling.
6. **The maintainer's read of a blocking policy notice is recorded as a dismissal** that quotes his words, with the date, the place and the commit. The command answers for whatever head it finds, and names no commit. So the coordinator checks by hand, before and after, that the file is as he read it. Before this decision, a recorded read answered it only when the coordinator set the status.

## What still holds of the four decisions it ends

- `AGENTS.md` holds every condition once, and the other sections point there. Every change to it draws a notice for a person to read.
- Only the maintainer's own read answers a blocking policy notice, by his ruling of 26 December 2026, "927 blocking is mine", but for the macOS test list. Such a notice often covers a file that judges the very change that edits it.
- A change to what the coordinator may do is always his to read, even one that carries out his ruling.
- Every finding of Codex's review and the review of record is fixed or answered before the pull request is queued. One more severe than P3 left standing waits for his read. This was a condition on the coordinator's status, and is now one on queueing. It covers a round on the branch's own build too, whose findings no status counts.
- Every injection flag is his.
- `AGENTS.md` imports [the promises page](../promises.md).

## What goes

- The range review between fixes, its level check, and the rule on where a range starts and ends at a merge.
- The coordinator's power to set `melian/review`, and the conditions for it. With them goes its own read of each fix to source code.
- The cases that needed another full round: 1,000 changed lines, a change to Melian's settings, and a conflict resolved by hand.
- The limit that kept the coordinator from reading a fix round's finding as a gap already ruled on. There are no such rounds now. So that power reaches a finding that any round on GitHub raised, once the status is `success`, under all its other conditions. A finding of a round on the branch's own build stays outside it, since the status never counted that.

## What this gives up

- **No build of the branch reads a fix to Melian's own review code.** The round on GitHub runs `main`'s build. Tests and the mutation proof stand in for it, as does the next pull request's round, which runs the merged code.
- **An edited reviewer reads nothing again.** When `main` changes a `LENS.md`, files already read under the old one stay read. The rule this replaces asked for a full review there. The maintainer accepted it on 1 January 2027, his time: "1003 accept it".
- **No second agent reads each source fix.** The round does, with every reviewer that is due.
- **A fix that breaks a file nobody changed is found only if a reviewer goes looking,** as since 24 December.
- **A large batch costs as much as a full review.** On [pull request #945](https://github.com/melian-agent/melian/pull/945#issuecomment-8147189657), one that touched 22 files cost $22.46, where the first had cost $17.88. So a batch should touch few files.
