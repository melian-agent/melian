# Melian replaces the review of record by score, not overlap

Amends: [2026-12-04-when-melian-replaces-the-review-of-record.md](2026-12-04-when-melian-replaces-the-review-of-record.md), conditions 1 and 2

Status: draft, for the maintainer's ruling. On 2026-12-05, in the coordinator's session, the maintainer said of the current rule: "I think misses nothing is too harsh... overall level of findings is at least equivalent perhaps?" He then proposed: "scoring model, weighted on adjudicated severity. positive for correct finding, negative for incorrect, proportional for when the severity difference is the mistake, goal is achieve at least the same score as review of record." After a debate and a trial he said "draft it". He has not ruled on the wording or the numbers below. Every term that goes beyond his words is the coordinator's proposal, and is marked so. The builder wrote the text.

## What stands

This decision replaces conditions 1 and 2 of [the decision of 2026-12-04](2026-12-04-when-melian-replaces-the-review-of-record.md) and nothing else. These clauses of that decision stand unchanged: the window, the measurement, the independent sample, condition 3 (no block on a finding adjudicated as noise, with `policy-change-review` outside it), condition 4 (no round reads not reviewed), condition 5 (at least five valid review-of-record findings), the one switch, what does not switch, and who decides. Meeting the rule still makes Melian eligible and retires nothing; the maintainer makes the switch.

## Problem

Conditions 1 and 2 measure overlap with the other reviewers. Melian must find 0.75 of what the review of record and Codex found, and must miss nothing the review of record rated P2 or worse. That treats the review of record as the truth. A real defect Melian finds and the others miss earns nothing, and a defect the others find and Melian misses counts hard, whatever Melian found instead.

Example, from the coordinator's holdout measurement of 2026-12-04: five merged pull requests, 25 known defects. These are not adjudicated records. The Opus review found 11 of 25 and missed 14. Each Melian run found 11 or 12. Melian found only 4 of the 11 Opus found, so it sits at about 0.31 by the current rule, though it found as many real defects as Opus did.

## The rule

The maintainer proposed the model: score each reviewer on adjudicated severity, reward a correct finding, penalise an incorrect one, penalise in proportion when the severity was the mistake, and require Melian to score at least what the review of record does. The weights, the penalties and the three conditions below are the coordinator's proposal.

Every finding each reviewer raised at the first reviewed head is adjudicated: valid, noise, duplicate or style breach and, when valid, its true severity on Melian's scale ([the severity definitions in the design](../design.md); the scale is still unsettled, see [issue #691](https://github.com/melian-agent/melian/issues/691)). Each reviewer, Melian, Codex and the review of record, is scored the same way.

**Weights by severity (coordinator's proposal).** P0 is 27, P1 is 9, P2 is 3, P3 is 1.

**Scoring a finding (coordinator's proposal):**

- A valid finding earns the weight of the less severe of the severity the reviewer gave it and its true severity. A true P1 reported as P3 earns a P3's credit, because nobody had to answer it.
- An over-claim costs half the gap between the claimed weight and the true weight.
- Noise costs half the weight it claimed. A finding the verifier refuted and still printed costs a quarter.
- A duplicate of a finding the same reviewer already raised costs 0.1.
- A breach of a writing or style rule scores zero: no credit and no penalty. In the trial Melian raised about 25 real style breaches a run, and counting each as a P3 alone decides the comparison.
- A reviewer that gives no severity is scored at the true severity for a valid finding, and at P3 for noise.

**Conditions replacing 1 and 2 (coordinator's proposal):**

1. Over the window, Melian's total score is at least the review of record's.
2. Melian's score counted over findings whose true severity is P2 or worse, with the over-claims and noise it placed at P2 or worse, is at least the review of record's on the same count. This replaces "misses nothing" without letting many P3s pay for a missed P1.
3. Melian is measured on two runs per pull request, and each run's window total must meet both conditions. In the trial, two runs of one build scored 54 and 32.

Condition 3 of the 2026-12-04 decision, the block-on-noise rule, and its condition 4, the not-reviewed rule, stay as they are. The numbering above is this decision's own, and is not the old decision's.

## Evidence

The trial of 2026-12-05. None of it is adjudicated: agents scored it from earlier score files.

**Holdout** (five pull requests; the key's severities are nearly all P3, a few P2):

- Every valid finding counted: Opus 13.5, Codex 5.0, Melian before the verifier fix ([pull request #693](https://github.com/melian-agent/melian/pull/693)) -2.2 and -6.7, after it 35.5 and 33.4.
- Style breaches at zero: Opus 13.5, Melian after the fix 8.5 and 11.4.
- True P2 or worse alone: Opus 6.5, Melian after the fix -17.0 and -14.8. Melian claimed P2 for 115 findings, of which 16 were.

**Tuned set** (three pull requests; an agent judged its key's severities, and Opus's rows are its hits only, which favours Opus):

- Every valid finding counted: Opus 67, Codex 30, Melian after the fix 37.5 and 37.9.
- True P2 or worse: Opus 60, Melian 14.2 and 19.2.

What it shows. The score sees the verifier fix, which the overlap rule did not. The answer turns on whether a style breach counts more than on the weights. Melian fails the P2 tier today on both sets.

## What it costs

- Every finding of every reviewer needs a severity adjudication: about 18 Melian findings a pull request against 3 to 5 for the review of record. Adjudicating severity is harder than adjudicating validity.
- It depends on a settled severity scale ([issue #691](https://github.com/melian-agent/melian/issues/691)). A scale that moves changes every score.
- The weights, penalties and style-breach rule are judgements, and the answer is sensitive to the style rule.

## Options not taken

- Keep the overlap rule. It scores Melian at 0.31 for finding as many real defects as the review of record, and gives it nothing for a defect the others missed.
- A flat count of valid findings. Many P3s would buy a missed P1.
- Zero tolerance for any miss. The maintainer's objection, in his words: "I think misses nothing is too harsh."
