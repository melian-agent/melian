# When Melian replaces the review of record

Amends: [2026-10-06-shadow-retirement-merged-window.md](2026-10-06-shadow-retirement-merged-window.md), this adds conditions for retiring the Claude review of record; the shadow rule's window and recall bar stand

Status: ruled by the maintainer on 2026-12-04, in the coordinator's session. The coordinator asked whether to draft a retirement rule and whether Melian should replace the review of record in stages or in one switch. The maintainer answered "1. yes 2. one switch when met". The coordinator then put a draft with three choices marked as its own: the 0.75 bar, no precision bar, and the exception for Melian's own review code. The maintainer answered "agree". Of those three choices, the 0.75 bar is now the shadow rule's own, taken over both shadow reviewers; the lack of a precision bar and the exception stand, the exception now defined by behaviour. The builder's wording was then reviewed three ways on its first head, which found seven changes to make. The maintainer answered "agree with both fixes" on 2026-12-04, in the coordinator's session, to those seven changes. The wording below is the builder's.

## Problem

Every pull request gets a Claude review of record, as [Three reviews before ready](../../AGENTS.md#three-reviews-before-ready) says. Nothing says when Melian may do that job itself. Equal counts of findings do not settle it, because the two find largely different defects.

Example, from the coordinator's holdout measurement of 2026-12-04. It covered five merged pull requests with 25 known defects. It ran the build of [pull request #659](https://github.com/melian-agent/melian/pull/659) at `9333b5847` on the committed routes, two Melian runs each, scored by a Sonnet agent. These are not adjudicated records. The Opus review found 11 of 25. Each Melian run also found 11 of 25. Yet Melian found only 4 of the 11 the Opus review found. Three of ten Melian runs blocked on a P1 a reader judged should not block.

Codex's adversarial review found two further defects that both Melian runs missed. Over the two reviewers together the union is 13 and Melian found 4, about 0.31. None of these figures is adjudicated.

Melian's count matched the reviewer's, and it still missed most of what the two reviewers caught. A rule must measure overlap with them, and must count a block on noise against Melian.

## The rule

The rule is modelled on [the shadow retirement rule](2026-10-06-shadow-retirement-merged-window.md), which covers both shadow reviewers, Claude Code's review and Codex's adversarial review. This decision amends it: the shadow rule's window and recall bar stand, and this one adds conditions for retiring the Claude review of record.

**Window.** The ten most recent merged pull requests after [pull request #659](https://github.com/melian-agent/melian/pull/659), the lens rewrite, lands. Every merged pull request is eligible. A missing record or a pending adjudication in the window blocks the switch. Missing comparisons stay absent; never reconstruct them.

**Measurement.** Melian is measured as it would run: one round, on the committed routes, at the first reviewed head, beside the review of record on that head. A pull request that changes how Melian reviews is measured from the round its own build ran, since the default branch's build cannot exercise the change. It stays in the window, and its round counts under every condition.

**Independent sample.** During the window the review of record does not read Melian's or Codex's findings on the pull request, so its findings are an independent sample and not a repeat of what Melian already said. The brief in [docs/review-of-record.md](../review-of-record.md) says so, by a change in a pull request of its own ([pull request #694](https://github.com/melian-agent/melian/pull/694)).

**Conditions.** All five must hold:

1. Melian finds at least 0.75 of the distinct valid in-scope findings the review of record and Codex's adversarial review raised together, counted as the shadow rule counts them: each finding once across both reviewers, noise, duplicates and out-of-scope findings outside the denominator.
2. Melian misses no upheld finding the review of record rated P2 or worse, P0 included.
3. No Melian round at the first reviewed head blocks on a finding adjudicated as noise. A `policy-change-review` notice is outside this condition: it blocks by design, for the maintainer to read, and is never noise.
4. No Melian round at the first reviewed head reads not reviewed.
5. The window holds at least five valid review-of-record findings, so recall is not measured on nothing.

Count each distinct finding once, and each pull request once across rounds.

**No precision bar.** Condition 3 is the only limit on Melian's noise. Melian may raise many findings the review of record did not, and the rule does not count them. The maintainer may add a precision bar.

## One switch

When the rule is met, Melian becomes the review of record for every pull request it covers, all at once. There is no staging by kind of change.

## What does not switch

A pull request that changes how Melian reviews keeps an independent review of record. The build under review would otherwise be its own judge. That covers `packages/`, `.melian/`, the review workflows under `.github/workflows/`, the scripts they run, and `melian.yaml`. A change confined to one of the scripts, such as the one that decides whether a round may post `melian/review`, changes what Melian trusts and blocks, so it counts.

## Who decides

The maintainer makes the switch. Meeting the rule makes Melian eligible, and nothing retires by this decision. Until he does, the three reviews run as AGENTS.md says.

## What it costs

Until the rule is met, every pull request keeps its review of record, and the builder pays for it. The window needs ten merged pull requests, each with a review of record, a Melian round and an adjudication, so the switch cannot come sooner than that many merges.
