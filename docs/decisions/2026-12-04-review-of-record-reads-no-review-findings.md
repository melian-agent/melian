# The review of record reads no other reviewer's findings

Amends: [2026-11-08-builders-run-the-review-of-record.md](2026-11-08-builders-run-the-review-of-record.md), the accepted residual that the reviewer reads the pull request's comments, Melian's and Codex's findings included

The maintainer ruled on 2026-12-04, in the coordinator's session, as change 4 of [pull request #692](https://github.com/melian-agent/melian/pull/692), that the review of record does not read other reviewers' findings on the pull request.

## Why

The decision of 2026-11-08 accepted that the reviewer reads the pull request's comments, and that a finding it repeats from Melian's round "counts as independent agreement in the comparison record, so recall measured against it can read high". A rule for when Melian replaces the review of record, set out in [the decision of 2026-12-04](2026-12-04-when-melian-replaces-the-review-of-record.md), measures Melian's recall against that review's findings. Recall measured against findings the reviewer copied from Melian reads high, and so the rule would judge Melian partly by itself.

## The rule

The brief in [docs/review-of-record.md](../review-of-record.md) tells the reviewer not to read the findings of a Melian round, of Codex's adversarial review or of another review of record on the pull request. That covers the `melian-status-bot` round comments, the inline Melian review, and any comment that quotes a review's findings. It still reads the description, the issue and the builder's own explanations.

This removes the first residual the 2026-11-08 decision accepted. Its other residuals and its rule stand.
