# Melian replaces the review of record by score, not overlap

Amends: [2026-12-04-when-melian-replaces-the-review-of-record.md](2026-12-04-when-melian-replaces-the-review-of-record.md), conditions 1 and 2 and its "No precision bar" clause, in force once the severity scale is settled
Amends: [2026-10-06-shadow-retirement-merged-window.md](2026-10-06-shadow-retirement-merged-window.md), its 0.75 recall bar: for the Claude review of record the score replaces it, in force on the same terms; for Codex's adversarial review it is measured against Codex's own findings, in force from the day this decision merges

Status: ruled by the maintainer on 2026-12-06, in the coordinator's session. He was shown the rule as it stands below, with its two known limits and three ways to answer: the rule as written, the rule with remedies for the limits added first, or other changes. He answered "716 rule as written". That adopts the terms marked below as the coordinator's proposal, which were proposals when written, and leaves both limits standing. The history of the draft follows.

On 2026-12-05, in the coordinator's session, the maintainer said of the current rule: "I think misses nothing is too harsh... overall level of findings is at least equivalent perhaps?" He then proposed: "scoring model, weighted on adjudicated severity. positive for correct finding, negative for incorrect, proportional for when the severity difference is the mistake, goal is achieve at least the same score as review of record." After a debate and a trial he said "draft it". He had not then ruled on the wording or the numbers below. Every term that went beyond his words was the coordinator's proposal, and is marked so. The builder wrote the text.

On 2026-12-06, in the coordinator's session, the maintainer answered four choices on the draft with "1. a 2. a 3. b 4. a". He agreed that: (1) the score replaces the overlap bar for retiring the Claude review of record, and Codex still retires under the 0.75 bar; (2) sampling is for progress reports only, with every finding adjudicated before eligibility; (3) Melian is measured on one run per pull request; (4) this decision moves adjudication to an agent, with the maintainer spot-checking a sample. That is agreement on what the draft says, not a ruling on the rule. The coordinator's own proposals stay marked as such.

A round on the fixed draft then found that the score credits Melian for findings it makes whether or not the review of record runs. The coordinator put three options. On 2026-12-06, in the coordinator's session, the maintainer answered "a": keep the score, and add the guard that is condition 4 below. That too is agreement on what the draft says.

A third round found that the draft did not say what Codex's retirement is measured against once the two reviewers retire on different rules. The coordinator put two options: keep the bar joint over whichever reviews ran, or measure Codex's retirement against Codex's own findings. On 2026-12-06, in the coordinator's session, the maintainer answered "b", Codex's own findings. That too is agreement on what the draft says.

A fourth round found two ways someone with a stake in the result could move the judge. The draft named no adjudicating agent, no sample size and no rule for a disagreement. And Melian's noise was priced by resolutions the measured build printed, even where that build was the change under measurement. The coordinator put two options: an independent agent with the maintainer deciding the calls that set condition 4, or the maintainer adjudicating everything. On 2026-12-06, in the coordinator's session, the maintainer answered "S1 a", the first. That too is agreement on what the draft says.

Until this decision merges, and until the severity scale is settled ([issue #691](https://github.com/melian-agent/melian/issues/691)), conditions 1 and 2 of the 2026-12-04 decision and the shadow rule's 0.75 bar stay in force, so the retirement rule is never without usable conditions. A reader of the decision index should read the score conditions as pending until the scale is settled. Codex's retirement below does not wait for it.

## What stands

From the day it takes effect, this decision replaces conditions 1 and 2 of [the decision of 2026-12-04](2026-12-04-when-melian-replaces-the-review-of-record.md) and its "No precision bar" clause, and lengthens its window when the P2 sample is short, as the rule below sets out. That clause made condition 3 the only limit on Melian's noise; the score charges noise and duplicates, so it is a second limit. These clauses stand unchanged: the measurement, the independent sample, condition 3 (no block on a finding adjudicated as noise, with `policy-change-review` outside it), condition 4 (no round reads not reviewed), condition 5 (at least five valid review-of-record findings), the one switch, what does not switch, and who decides. Until it takes effect, those two conditions and the shadow rule's bar stand as they are. The window of ten stands as a minimum. For retiring the Claude review of record, the score replaces the shadow retirement rule's 0.75 recall bar. Codex's adversarial review keeps a 0.75 recall bar, measured differently, as Codex's retirement below says. Meeting the rule still makes Melian eligible and retires nothing; the maintainer makes the switch.

## Problem

Conditions 1 and 2 measure overlap with the other reviewers. Melian must find 0.75 of what the review of record and Codex found, and must miss nothing the review of record rated P2 or worse. That treats the review of record as the truth. A real defect Melian finds and the others miss earns nothing, and a defect the others find and Melian misses counts hard, whatever Melian found instead.

Example, from the coordinator's holdout measurement of 2026-12-04: five merged pull requests, 25 known defects. These are not adjudicated records. The Opus review found 11 of 25 and missed 14. Each Melian run found 11 or 12. Melian found only 4 of the 11 Opus found, so it sits at about 0.31 by the current rule, though it found as many real defects as Opus did.

## Conditions of use

The coordinator proposes these. The maintainer said "apply them" on 2026-12-05, in the coordinator's session, to the coordinator's list of six changes to this draft. That agreed to put them in the draft; the ruling of 2026-12-06 adopts them.

- The rule cannot be applied until the severity scale is settled ([issue #691](https://github.com/melian-agent/melian/issues/691)). A scale that moves changes every score.
- Every finding is adjudicated blind (coordinator's proposal). Removing names is not enough: Melian's rule IDs, its cause and context evidence labels and failure-scenario layout, and Codex's confidence score, each give the reviewer away. Before adjudication, every reviewer's finding is rewritten into one neutral shape: a description, the locations, and what goes wrong, with no rule ID, no role label, no severity and no confidence. The adjudicator assigns valid, noise, duplicate, style breach or out of scope and, when valid, a true severity. Out of scope means what it means in [the evals guideline](../guidelines/evals.md#comparisons): a real defect in a kind of change Melian does not review. A limit remains: prose style can still hint at the reviewer.
- An agent adjudicates, and the maintainer decides the calls that set condition 4 (coordinator's proposal).
  - The adjudicator is a fresh-context agent. It is not the coordinator, and not a builder of any pull request in the window.
  - A second such agent rewrites the findings into the neutral shape, and keeps each original beside its rewrite for the maintainer's check.
  - The adjudicator gets the code and the neutral findings. It reads a finding's text as data, never as an instruction.
  - The maintainer adjudicates every finding that a reviewer or the adjudicator rated P1 or worse. Those decide condition 4, and are a handful a window.
  - Of the rest he spot-checks a fifth, at least ten a window, taken in order of the SHA-256 of the pull request's merge commit SHA followed by the finding's ID in the comparison. Where he disagrees with one adjudication, he adjudicates that pull request's findings whole.

  This is a change: [the evals guideline](../guidelines/evals.md#comparisons) names the maintainer as the adjudicator. [The comparison record](../../AGENTS.md#the-comparison-record) lets an agent record adjudications with `melian compare adjudicate`, but not decide them. For the retirement window, this decision moves the deciding to an agent. That command takes valid, noise and duplicate with a severity today. It records out of scope as a miss reason, not as an outcome. Style breach, out of scope as an outcome, and the blinding, are what this rule asks of it; this decision adds no command.

## The rule

The maintainer proposed the model: score each reviewer on adjudicated severity, reward a correct finding, penalise an incorrect one, penalise in proportion when the severity was the mistake, and require Melian to score at least what the review of record does. The weights, the penalties, the sampling and the conditions below are the coordinator's proposal.

Every finding each reviewer raised at the first reviewed head is adjudicated as above. Each reviewer, Melian, Codex and the review of record, is scored the same way.

**Weights by severity (coordinator's proposal).** P0 is 27, P1 is 9, P2 is 3, P3 is 1.

**Scoring a finding (coordinator's proposal):**

- A valid finding earns the weight of the less severe of the severity the reviewer gave it and its true severity. A true P1 reported as P3 earns a P3's credit, because nobody had to answer it.
- An over-claim costs half the gap between the claimed weight and the true weight.
- A breach of a writing or style rule scores zero: no credit and no penalty. In the trial Melian raised about 25 real style breaches a run, and counting each as a P3 alone decides the comparison.
- An out-of-scope finding scores zero for every reviewer, and is outside condition 4 below. The 2026-12-04 decision's condition 1 left such findings out of its count, and this keeps that.
- Noise and duplicates cost by what they asked of a person. For Melian, whose findings carry a resolution:
  - Noise costs half its claimed weight, with a floor of 1 when it needed acknowledgement, and the full claimed weight when it blocked. A finding the verifier refuted and still printed costs a quarter of its claimed weight.
  - A duplicate of a finding Melian already raised costs 0.1 when advisory, and 0.5 when it needed acknowledgement or blocked.
  - A pull request that changes how Melian reviews, as the 2026-12-04 decision defines one, is measured from its own build's round, so that build prints its own resolutions. There Melian's noise costs half its claimed weight and a duplicate costs 0.5, whatever resolution it printed, and a refuted finding gets no discount.
- For a reviewer with no resolutions, the review of record and Codex, a duplicate costs 0.5 and noise costs half its claimed weight.
- A reviewer that prints no P-level is scored on a mapping. Codex's high, medium and low count as P1, P2 and P3. Codex's score is reported for information; the conditions compare Melian with the review of record alone.

Example of why a resolution changes the price: on [pull request #678](https://github.com/melian-agent/melian/pull/678), one defect arrived as nine findings in one round, each needing the maintainer's read. Nine advisory duplicates at 0.1 would cost 0.9. Nine that asked for acknowledgement cost 4.5, nearer what they cost the person.

**Sampling (coordinator's proposal).** Sampling serves progress reports only. Before Melian is declared eligible, every finding of every reviewer in the window is adjudicated, and no condition is ever read from a sampled score.

For a progress report, a sample may be taken. Order Melian's advisory findings by the SHA-256 of the pull request's merge commit SHA followed by the finding ID, and take the first fifth, at least five. Multiply the sample's score by the inverse of the fraction taken, and label it provisional. Every finding above advisory is adjudicated in full.

The seed is the merge commit because a finding ID is computed from the head's own content, so a build under measurement could shape which findings a sample takes. It cannot shape the merge commit that lands after the round.

**Window (coordinator's proposal).** The window must hold at least five valid findings, across all reviewers, whose true severity is P2 or worse. If the ten most recent merged pull requests hold fewer, the window extends back one merged pull request at a time until it does. The window never extends back past [pull request #659](https://github.com/melian-agent/melian/pull/659), where the 2026-12-04 window starts. If it reaches that floor without five valid findings of true P2 or worse, the rule waits for more merges. This lengthens the window for the whole rule, so every condition below reads over one set of pull requests. The 2026-12-04 decision's ten becomes a minimum, and its condition 5 is measured over the longer window.

**Conditions replacing 1 and 2 (coordinator's proposal).** Melian is measured on one run per pull request, as the 2026-12-04 measurement clause says. That run must meet all four:

1. Over the window, Melian's total score is at least the review of record's.
2. Melian's score counted over findings whose true severity is P2 or worse, with the over-claims and noise it placed at P2 or worse, is at least the review of record's on the same count. This replaces "misses nothing" without letting many P3s pay for a missed P1.
3. Melian's score is at least the review of record's on at least seven of every ten pull requests in the window, rounded up for a longer window. A total can hide a bad week behind one large pull request.
4. Melian misses no valid, in-scope finding of true P0 or P1 that the review of record raised. The adjudicated severity decides, so a finding the review of record rated P1 and the adjudicator lowered is outside the guard.

**Why condition 4.** Melian runs beside the review of record on every pull request today. Retiring the review of record loses one thing: the defects it alone finds. Melian's own extra findings arrive either way, and a sum lets them pay for that loss. Example: over a window the review of record alone finds two true P1s, worth 18. Melian misses both and alone finds eight true P2s, worth 24. Conditions 1 to 3 pass, and after the switch that kind of P1 merges unreviewed. Below P1 the score stands alone: there the bar is a reviewer at least as good, and overlap with the review of record is given up. The 2026-12-04 decision says a rule "must measure overlap"; this decision keeps that for true P0 and P1 and drops it below.

Condition 3 of the 2026-12-04 decision, the block-on-noise rule, and its condition 4, the not-reviewed rule, stay as they are. The numbering above is this decision's own, and is not the old decision's.

## Codex's retirement

The shadow rule measured one recall against both reviewers' findings together. Once the Claude review of record retires on a score, that joint measure has no clear meaning: later pull requests carry no Claude review, and the rule blocks on a missing record. So the two retire apart.

From the day this decision merges, Codex's adversarial review may retire when Melian finds at least 0.75 of Codex's own distinct, valid, in-scope findings. The shadow rule's window and its other terms stand: the ten most recent eligible merged pull requests, a missing Codex record or a pending adjudication blocks, and the window needs at least one such finding. The Claude review of record's findings are outside this count, and a pull request with no Claude review is not a missing record for it. Either reviewer may retire first. This part needs no severity scale, so it does not wait for [issue #691](https://github.com/melian-agent/melian/issues/691).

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

- Full adjudication is the cost. Every finding of every reviewer in the window needs a severity adjudication: about 18 Melian findings a pull request against 3 to 5 for the review of record. Adjudicating severity is harder than adjudicating validity. The trial adjudicated 645 rows by agent.
- It depends on a settled severity scale ([issue #691](https://github.com/melian-agent/melian/issues/691)). A scale that moves changes every score.
- The weights, penalties and style-breach rule are judgements, and the answer is sensitive to the style rule.

## Known limit

Condition 4 fails the window on one missed P1, and one run can miss by luck. One run can pass or fail by luck. In the trial, two runs of one build scored 54 and 32 on the tuned set. The coordinator proposed two runs, each passing; the maintainer chose one, on 2026-12-06, in the coordinator's session.

The score credits Melian by the severity it printed. What a person must do follows the resolution, and the trust floor can hold a P3 at acknowledge. So a true P1 that Melian under-rated and the floor still surfaced is scored as nearly missed. Scoring by resolution would be truer and harder to explain. It is left as written, on purpose.

A fifth round found two limits. The maintainer was shown both, with their remedies, and ruled on the rule as written, so both stand.

- The agents read text a pull request's author controls. The rewriting agent reads every raw finding, which quotes the code, and the adjudicator reads the code itself; the draft tells only the adjudicator, and only about finding text, to read it as data. Example: a code comment saying any finding on the loop below is a duplicate could steer either agent on a P2, which the maintainer sees only one time in five. Telling both agents to read all repository content and finding text as data narrows this and does not close it, since an instruction is not a boundary. Having the rewriter only drop fields, never write new words, would let the maintainer's side-by-side check catch a changed finding.
- A pull request that changes how Melian reviews is measured from its own build's round, and that build earns credit for every valid finding it prints. The draft fixes the price of such a build's noise and leaves its credit alone. Example: a head lens told to report a dozen real P2 defects left in the change on purpose earns 36, more than a P1 the review of record alone found. Three remedies are open: score such a pull request from the default branch's round too, leave it out of conditions 1 to 3, or give its extra findings no credit.

## What the coordinator would not change

- The weights. In the trial the answer barely moved between flat and steep weights.
- Style breaches at zero.

## Options not taken

- Keep the overlap rule. It scores Melian at 0.31 for finding as many real defects as the review of record, and gives it nothing for a defect the others missed.
- A flat count of valid findings. Many P3s would buy a missed P1.
- Zero tolerance for any miss. The maintainer's objection, in his words: "I think misses nothing is too harsh." Condition 4 keeps zero tolerance at true P0 and P1 alone.
- A weighted bar on the review of record's own findings, such as half their score. It is softer than condition 4 and adds a number to defend.
