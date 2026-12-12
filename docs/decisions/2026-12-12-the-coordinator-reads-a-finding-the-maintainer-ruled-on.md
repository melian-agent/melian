# The coordinator reads a finding the maintainer already ruled on

Status: ruled by the maintainer on 2026-12-12, in the coordinator's session. He asked whether the read of a gap he had already reviewed could be delegated, was shown the conditions below and the history of the delegation he withdrew on 2026-11-29, and agreed to the delegation. The wording is the coordinator's.

Amends: [An Actions round sets `melian/review`](2026-11-07-actions-round-sets-melian-review.md), who reads an acknowledge finding before the builder queues: the maintainer, or the coordinator under the conditions here
Amends: [What the coordinator may do for the maintainer](2026-11-28-what-the-coordinator-may-do-for-the-maintainer.md), the clause that an acknowledge finding from a lens is the maintainer's: the coordinator may record the read of one under the conditions here

## Problem

A round that sets `melian/review` to `success` can still raise findings to acknowledge, and a pull request is queued only once each has a recorded read. The maintainer read every one. Some of those findings say nothing he has not already decided.

Example: on [pull request #764](https://github.com/melian-agent/melian/pull/764), Codex's review found that the refusal of unsafe file names looked only at changed files. The maintainer was shown three options and ruled "changed only". Both later rounds then raised that gap as a finding to acknowledge, and the pull request waited each time for him to say "read" to a choice he had made hours before. [Pull request #753](https://github.com/melian-agent/melian/pull/753) waited the same way.

## Choice

The coordinator may record the read of an acknowledge finding in the maintainer's place when every one of these holds:

1. The round set `melian/review` to `success` on the head. The finding is at acknowledge, never blocking. A recorded read dismisses nothing.
2. The finding is not a policy notice and not an injection flag. Those stay the maintainer's, as the amended decision says.
3. The maintainer ruled on the same gap in that same pull request or the issue it closes, and the ruling is recorded there with its date and where he gave it. A ruling on another pull request or issue does not count.
4. The finding names the same file and the same behaviour as the ruling, on lines that have not changed since the head the maintainer ruled on. A finding on lines changed after the ruling is new, whatever it says, and goes to him.
5. The pull request is not one the coordinator wrote.
6. The coordinator's comment begins "Coordinator:", quotes the ruling and the finding side by side, links both, and never says the maintainer read the finding.
7. The coordinator tells the maintainer the same day, in one line for each read it recorded. If he says a finding was not the gap he ruled on, the read is withdrawn in a comment, and the pull request, if merged, gets a follow-up issue.

When any condition fails, or the coordinator is unsure, the finding goes to the maintainer as before.

## Why this differs from the delegation withdrawn on 2026-11-29

That delegation let the coordinator dismiss a blocking finding it judged to restate a ruling, on any ruling. Reviews found that the judgement "this is not new" is the one a dismissal exists to ask of a person. This one is narrower in three ways. It records a read on a round that already passed, and clears nothing that blocks. The ruling must be on the same pull request or its issue, so it is recent and about this change. The lines the finding names must be unchanged since he ruled, which a diff decides and no judgement does. And the comment quotes both texts, so the match can be checked by anyone, and the maintainer sees each one the same day.

## What it costs

The coordinator can take a new defect for the gap already ruled on, and the pull request then merges without the maintainer's read of it. Conditions 3, 4, 6 and 7 make that visible and reversible, not impossible. This decision's own pull request records which reviews it had.
