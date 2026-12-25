# A quick run's report stays advice

Amends: [the decision that a plan carries its open findings](2026-12-21-a-plan-carries-open-findings.md), the plan's version
Amends: [the decision that a round acts on the answer it rebuilt](2026-12-19-a-round-acts-on-the-answer-it-rebuilt.md), which standing findings are candidates

Status: the maintainer ruled on 2026-12-24, in the coordinator's session: "901 quick stays advice", [recorded on issue #901](https://github.com/melian-agent/melian/issues/901#issuecomment-8051457888). A finding from a lens that ran at `quick` goes to no verifier. It needs no judgement, stays capped at advisory, and does not make a later review read not reviewed. The cases below are the builder's reading of it.

## Problem

A lens at `quick` looks fast, and Melian asks no verifier about what it reports, so the finding shows as an advisory. The coverage reader treated every standing report with no judgement as one a verifier must judge. A later round that read only the changed files would then have paid for a verifier, or read not reviewed, over a report the first round had already passed. Melian's own policy allows no `quick` run; another repository's may.

## Decision

The reader lists such a report in the finding's new field `advice`. It is not open and not a candidate. The plan carries the field, so it is version 3.

- **A repository can still ask for a judgement.** A lens may set `verify: true` on its `quick` level. A review asks a verifier there, so the reader does too. It reads the setting from the policy's lens of the same name and version, and takes a lens the policy no longer has as not verifying, as the review does.
- **A run that escalated is not advice.** Its verifier judges what the deeper run left standing.
- **A deeper report brings the quick one along.** When a verifier must judge a deeper report of the same finding, it sees the quick text too, as it does within one review.
- **Closing another text hides no advice.** A refutation or a dismissal of the deeper report leaves the quick text standing, so the finding reads neither refuted nor dismissed.
- **Advice leaves no debt, and pays none.** Once a file it cites changes, nothing asks the lens to check it again. And a quick report never ends the debt a deeper report left, since that would turn a blocking finding into advice.

An injection a quick run met still voids the reads of that file until it is dismissed.

A lens that sets `verify: false` on a deeper level is not covered by the ruling. Its reports still ask for a verifier in a later round.
