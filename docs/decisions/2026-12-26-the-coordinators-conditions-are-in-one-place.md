# The coordinator's conditions are in one place

Amends: [an acknowledge fails the status, by the exact rule](2026-10-17-acknowledge-status-exact-rule.md), that a policy notice has no exemption: a recorded read answers a blocking one when the coordinator sets the status
Amends: [what the coordinator may do for the maintainer](2026-11-28-what-the-coordinator-may-do-for-the-maintainer.md), the same

Status: the conditions are the maintainer's, by the rulings each amended or linked decision names. Gathering them, and leaving out a notice that a check was switched off, are the coordinator's choices of 2026-12-26, not rulings. A change to these lines is the maintainer's to read.

Problem: what the coordinator may do in the maintainer's place was split between two sections of `AGENTS.md` and five decisions, and the copies disagreed. One section let a recorded read answer a blocking policy notice, by [the rule he approved on 2026-12-24](2026-12-24-a-pull-request-merges-on-one-full-review-and-its-fixes.md). Another said that a blocking finding always needs a fix or a dismissal. One read as if the coordinator could read a fix round's finding as a gap already ruled on, which [the decision that gave that power](2026-12-12-the-coordinator-reads-a-finding-the-maintainer-ruled-on.md) refuses.

Choice: `AGENTS.md` holds every condition once, in "Who does what" and "Three reviews before ready", and the other sections point there. It is the file whose every change draws a notice for a person to read, so a power cannot widen unseen. The decisions keep who decided, when and why.

What it changes:

- A read by the coordinator of a gap already ruled on never covers a finding from a fix round.
- A conflict in source code resolved by hand always owes a full round, whichever lines were kept.
- A recorded read, with its lines quoted, answers a blocking policy notice when the coordinator sets the status. It never answers one that says a check was switched off, since green CI then proves nothing.
- A change to what the coordinator may do is the maintainer's to read.
