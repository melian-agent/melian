# An earlier round's report is judged with this round's own

Amends: [the decision that a round acts on the answer it rebuilt](2026-12-19-a-round-acts-on-the-answer-it-rebuilt.md), where the verification task holds a carried candidate and where its verdict waits for the round's record

Status: built for [issue #901](https://github.com/melian-agent/melian/issues/901), the first of two parts of [issue #861](https://github.com/melian-agent/melian/issues/861). It is an approach, not a ruling. No command passes the input yet; the second part does.

## Problem

An owed-only round reads some files again and leaves the rest. A finding an earlier round reported in a file this round does not read may still have no verdict, so this round's verifier must judge it. Three things stood in the way:

- Melian stores a verdict beside the report it judges, at the revision under review. This revision holds no report of the finding.
- An earlier round and this one can report one finding by one lens. That is one claim, and the shared record allows one claim for each finding and source. The two texts can differ, and so can their severities.
- Verdicts are reused by request. With every file covered, no lens runs, so nothing in the request said which answer the review acts on.

Example: round one reports that `managerName` reads a manager that may be missing, at P1, and its verifier fails. A push changes another file. The finding still stands, and nothing judged it.

## Decision

- **One claim, every text.** The earlier reports join this round's candidate for the same defect, under the claim of the same finding and source. The verifier sees this round's text as the claim, then each different earlier text, marked as an earlier round's. It gives one verdict for them all, and refutes the claim only when every text is wrong. The claim's `from` names every one.
- **`carried` sits on each candidate.** The earlier decision put it beside `candidates`. There, the task would have to join the two lists again for each verifier, by the rule that merged them. On the candidate it is also in the candidate's key.
- **The strictest severity counts.** The verifier is told the strictest severity any of the reports has. A lowering applies only to a report at that severity.
- **A verdict on a claim this revision counts no report of waits in a document of its own,** `melian.carried-verdicts`. It is working state: the review that asked reads it back into its record, and a verification that starts clears it. Writing the earlier report into the findings document instead would say this round's lens reported it. A quick run's report that the deeper run restated or refuted is not counted, so a verdict on the earlier report of that claim waits there too.
- **A verdict rests on the files of every report in its candidate,** for each claim of it, since one verifier read them all. A change to any of them reopens each.
- **The earlier reports travel inside the answer,** beside its hash and the basis the round's account names, so a caller passes one answer and not two. Nothing checks that the three belong together: the caller that computed the answer vouches for it, as it does for the hash alone.
- **The answer's hash is in the verification request,** so no verdict is reused under another answer.
- **An earlier report waits for the last verification step.** Verification starts as each lens ends. A defect an earlier round reported too is left for the final step, which holds every report of it, so the verifier is asked once.
- **This host's own dismissal hides no earlier report.** The answer already leaves out what a shared dismissal closes. A dismissal only this host holds closes nothing for another reader.

## What this gives up

- One verdict stands for several texts, so a finding whose old text is wrong and whose new text is right reads confirmed. The other order costs more: a refutation of a text the verifier never saw would close it.
- Every stored verification is asked once more after this upgrade, since the verifier has new words that every request holds.
- A build that knows verification task version 7 leaves a version 8 task alone.
