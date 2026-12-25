# A quick run's report stays advice

Amends: [the decision that a plan carries its open findings](2026-12-21-a-plan-carries-open-findings.md), the plan's version
Amends: [the decision that a round acts on the answer it rebuilt](2026-12-19-a-round-acts-on-the-answer-it-rebuilt.md), which standing findings are candidates

Status: the maintainer ruled on 2026-12-24, in the coordinator's session: "901 quick stays advice", [recorded on issue #901](https://github.com/melian-agent/melian/issues/901#issuecomment-8051457888). A finding from a lens that ran at `quick` goes to no verifier. It needs no judgement, stays capped at advisory, and does not make a later review read not reviewed. The coordinator [reads the ruling](https://github.com/melian-agent/melian/issues/901#issuecomment-8051738960) as following a level's `verify` setting, whatever the level is called; that is not a second ruling. The other cases below are the builder's.

## Problem

A lens at `quick` looks fast, and Melian asks no verifier about what it reports, so the finding shows as an advisory. The coverage reader treated every standing report with no judgement as one a verifier must judge. A later round that read only the changed files would then have paid for a verifier, or read not reviewed, over a report the first round had already passed. Melian's own policy allows no `quick` run; another repository's may.

## Decision

The reader lists such a report in the finding's new field `advice`. It is not open and not a candidate. The plan carries the field, so it is version 3.

- **The level's `verify` setting decides, not its name.** `quick` has no verifier unless the lens sets `verify: true` there, and the other levels have one unless it sets `verify: false`.
- **The policy now decides, not the one the run had.** A record names the level it ran at and not the setting. So when a lens changes the setting, a later round follows the new one: a report that was advice needs a judgement once the level has a verifier, and one that needed a judgement becomes advice once it has none. The policy is read from the base, so a pull request cannot change it for itself. The reader looks at the lenses of every changed file and of the report's own file, changed or not. Where two variants of the lens differ, a verifier on either is enough.
- **A lens or level the policy no longer has goes by the level's name:** `quick` is advice, and any other level needs a judgement, as the review itself falls back.
- **A run that moved on to a deeper run is not advice.** Its verifier judges what the deeper run left standing. A quick run that its level's ceiling stopped has no deeper run and no verifier, so its reports stay advice.
- **A deeper report brings the advice along.** When a verifier must judge another report of the same finding, it sees this text too, as it does within one review.
- **Closing another text hides no advice.** A refutation or a dismissal of the other report leaves this text standing, so the finding reads neither refuted nor dismissed.
- **Advice pays no debt.** It never ends the debt another report left, since that would turn a blocking finding into advice. Whether it leaves one is [a decision of its own](2026-12-25-advice-leaves-no-debt.md).
- **Floors still apply.** `advice` says only that no judgement is owed. The part that puts carried findings in the verdict must resolve them with the trust floors, so an injection attempt nobody verified still needs acknowledgement. The attempt also voids the reads of its file until it is dismissed.
