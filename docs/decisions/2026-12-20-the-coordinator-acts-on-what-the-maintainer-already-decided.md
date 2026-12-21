# The coordinator acts on what the maintainer already decided

Status: ruled by the maintainer on 2026-12-20, in the coordinator's session, in two answers. On [pull request #867](https://github.com/melian-agent/melian/pull/867), which wrote his ruling on fix-range rounds into AGENTS.md, he said: "if a policy change is due to my instructions, you can assume it is read. queue it as soon as it is ready." Minutes later he added: "dismissals that restate my ruling, also delegated." On 2026-12-21, in the same session, he asked for this record. The conditions and the wording are the coordinator's.

Amends: [What the coordinator may do for the maintainer](2026-11-28-what-the-coordinator-may-do-for-the-maintainer.md), the clauses that every policy notice is his to read and that a finding that restates a ruling is his to dismiss: the coordinator may do each under the conditions here

## Problem

The maintainer rules on a change, a builder writes the ruling down, and the round then asks him to read what he just said.

Example: he ruled "delta interim now", that a round between fix passes reviews the fix alone. [Pull request #867](https://github.com/melian-agent/melian/pull/867) put that rule into AGENTS.md. The round raised a policy notice on those lines, and the pull request would have waited for him to read his own ruling back.

A second example: on [pull request #857](https://github.com/melian-agent/melian/pull/857) he ruled "805 name host limit", that a design names one limit and does not fix it. Each later round raised that limit as a blocking finding. Only he could dismiss it, though the finding said nothing he had not decided.

## Choice

The coordinator may do two more things in the maintainer's place.

**Record a policy notice as read**, when the changed lines carry out an instruction or ruling he gave. A notice on any other line of the same pull request stays his.

**Dismiss a finding that restates a ruling of his**, blocking or not, through a host round.

Each needs every one of these:

1. His instruction or ruling is recorded on the pull request or the issue it closes, with its date and where he gave it. A ruling on another pull request or issue does not count.
2. The lines, or the finding, say nothing beyond that ruling. A finding that names the same file and behaviour and adds a new consequence is new, and goes to him.
3. It is not an injection flag. Every injection flag stays his.
4. The pull request is not one the coordinator wrote.
5. The coordinator's comment, and a dismissal's reason, begin "Coordinator:", quote the ruling beside the changed lines or the finding, link both, and never say the maintainer read or dismissed it.
6. The coordinator tells the maintainer the same day, in one line for each. If he says it was not what he ruled, the read or dismissal is withdrawn in a comment, and a merged pull request gets a follow-up issue.

When any condition fails, or the coordinator is unsure, it goes to the maintainer as before. The override status of the outage procedure stays his to post.

## Why, and how it differs from 2026-11-29

He withdrew a wider form of both on 2026-11-29. That form let the coordinator read any policy notice it judged harmless, and dismiss a finding that restated any ruling. Reviews found that each rested on an agent's judgement on the files where a wrong judgement removes the check on every later change.

This form is narrower. The ruling must be on the same pull request or its issue, so it is recent and about this change. The comment quotes both texts, so anyone can check the match. He hears of each the same day and can withdraw it. What remains is the judgement in condition 2, that the lines or the finding say nothing beyond the ruling. He accepted that: without it, a pull request that only writes his ruling down waits for him to read his own words back.

## What it costs

The coordinator can take a new defect for a restated ruling, or lines that go past an instruction for lines that carry it out. A blocking finding is then cleared, or a rule changed, without his read. Conditions 1, 5 and 6 make that visible and reversible, not impossible. It is wider than [the read of an acknowledge finding](2026-12-12-the-coordinator-reads-a-finding-the-maintainer-ruled-on.md) in one way: that decision requires the finding's lines to be unchanged since he ruled, which a diff decides, and this one does not, because a design's text is revised after each ruling.

This decision's own pull request is the coordinator's, so none of this applies to it. The maintainer asked for it on the fast track, as a documentation change, on 2026-12-21.
