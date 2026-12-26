# The coordinator's conditions are in one place

Amends: [an acknowledge fails the status, by the exact rule](2026-10-17-acknowledge-status-exact-rule.md), that a policy notice has no exemption: a recorded read answers a blocking one when the coordinator sets the status
Amends: [a pull request merges on one full review and its fixes](2026-12-24-a-pull-request-merges-on-one-full-review-and-its-fixes.md), which blocking policy notices a recorded read answers
Amends: [the coordinator acts on what the maintainer already decided](2026-12-20-the-coordinator-acts-on-what-the-maintainer-already-decided.md), a policy notice it reads is at acknowledge, but for the macOS test list, and never one that changes what the coordinator may do
Amends: [what the one-full-review rule also asks](2026-12-24-what-the-one-full-review-rule-also-asks.md), the merge test, which merges owe a full round, what the coordinator reads itself, and that the findings of Codex's review and the review of record are answered
Amends: [what the coordinator may do for the maintainer](2026-11-28-what-the-coordinator-may-do-for-the-maintainer.md), who answers a blocking policy notice, and that a change to these powers is always the maintainer's to read

Status: each power is the maintainer's to give, by the ruling its linked decision names. Gathering the conditions here is the coordinator's choice of 2026-12-26, not a ruling. That a recorded read answers a blocking policy notice widens what the 2026-10-17 decision allowed. The maintainer ruled it by name on 2026-12-26, in the coordinator's session, by "all as recommended" to a list that held "927 blocking is mine": only his own read answers a blocking policy notice, but for the macOS test list.

Problem: what the coordinator may do in the maintainer's place was split between two sections of `AGENTS.md` and five decisions, and the copies disagreed. One section let a recorded read answer a blocking policy notice, by [the rule he approved on 2026-12-24](2026-12-24-a-pull-request-merges-on-one-full-review-and-its-fixes.md). Another said that a blocking finding always needs a fix or a dismissal. One read as if the coordinator could read a fix round's finding as a gap already ruled on, which [the decision that gave that power](2026-12-12-the-coordinator-reads-a-finding-the-maintainer-ruled-on.md) refuses.

Choice: `AGENTS.md` holds every condition once, in "Who does what" and "Three reviews before ready", and the other sections point there. It is the file whose every change draws a notice for a person to read, so a power cannot widen unseen. The decisions keep who decided, when and why.

What it changes:

- A read by the coordinator of a gap already ruled on never covers a finding from a fix round.
- A conflict in source code resolved by hand always owes a full round, whichever lines were kept.
- The maintainer's own read, recorded with its lines quoted, answers a blocking policy notice when the coordinator sets the status. The coordinator's never does, but for the macOS test list, which he gave it by name. Such a notice often covers a file that judges the very change that edits it, and Melian's test for a switched-off check is a best effort: a review showed it silent on a workflow whose gate step had become `true`. So nobody has to judge whether a check was weakened. This narrows his instruction of 2026-12-20 to notices at acknowledge.
- A change to what the coordinator may do is always the maintainer's to read. The power to read a notice that carries out his ruling does not reach it, or a builder's wording a little wider than his could widen the power unseen.
- Findings of Codex's review and the review of record must be answered before the coordinator sets the status. The list left them out.
- A merge that holds a line neither side had owes a full round, clean merge or not. A file a command regenerates is the exception, and only when the coordinator runs the command itself and gets the same file.
- The coordinator reads every change a fix makes but to documents and tests. A lockfile or a build setting decides what the builder's own round ran on.

`AGENTS.md` also imports [the promises page](../promises.md) now, as each package's `AGENTS.md` imports its guideline. A pointer relied on each agent choosing to open the page, and on remembering it once its context was compacted. An import is loaded with `AGENTS.md` each time that file is.
