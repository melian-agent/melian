# The coordinator's conditions are in one place

Amends: [an acknowledge fails the status, by the exact rule](2026-10-17-acknowledge-status-exact-rule.md), that a policy notice has no exemption: a recorded read answers a blocking one when the coordinator sets the status
Amends: [a pull request merges on one full review and its fixes](2026-12-24-a-pull-request-merges-on-one-full-review-and-its-fixes.md), which blocking policy notices a recorded read answers
Amends: [what the coordinator may do for the maintainer](2026-11-28-what-the-coordinator-may-do-for-the-maintainer.md), the same

Status: each power is the maintainer's to give, by the ruling its linked decision names. Gathering the conditions here is the coordinator's choice of 2026-12-26, not a ruling. That a recorded read answers a blocking policy notice widens what the 2026-10-17 decision allowed. The merge rule of 2026-12-24 said it in passing, so the maintainer is asked for it by name on [pull request #927](https://github.com/melian-agent/melian/pull/927).

Problem: what the coordinator may do in the maintainer's place was split between two sections of `AGENTS.md` and five decisions, and the copies disagreed. One section let a recorded read answer a blocking policy notice, by [the rule he approved on 2026-12-24](2026-12-24-a-pull-request-merges-on-one-full-review-and-its-fixes.md). Another said that a blocking finding always needs a fix or a dismissal. One read as if the coordinator could read a fix round's finding as a gap already ruled on, which [the decision that gave that power](2026-12-12-the-coordinator-reads-a-finding-the-maintainer-ruled-on.md) refuses.

Choice: `AGENTS.md` holds every condition once, in "Who does what" and "Three reviews before ready", and the other sections point there. It is the file whose every change draws a notice for a person to read, so a power cannot widen unseen. The decisions keep who decided, when and why.

What it changes:

- A read by the coordinator of a gap already ruled on never covers a finding from a fix round.
- A conflict in source code resolved by hand always owes a full round, whichever lines were kept.
- A recorded read, with its lines quoted, answers a blocking policy notice when the coordinator sets the status. When the change removes, skips or weakens a check, only the maintainer's own read does, since green CI then proves nothing. The macOS test list is the exception, since he gave the coordinator that read by name. The change decides, not the notice: Melian's own test for a switched-off check is a best effort, and a review showed it silent on a workflow whose gate step had become `true`.
- A change to what the coordinator may do is always the maintainer's to read. The power to read a notice that carries out his ruling does not reach it, or a builder's wording a little wider than his could widen the power unseen.
- Findings of Codex's review and the review of record must be answered before the coordinator sets the status. The list left them out.
- A merge that holds a line neither side had owes a full round, clean merge or not.
