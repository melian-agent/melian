# An account fills only what the review fills

Amends: [A plan names what it was computed from](2026-12-13-a-plan-names-what-it-was-computed-from.md), what an account may fill and how the readers judge it

Status: the coordinator's choice, given on 2026-12-14 in the coordinator's session, from [the independent review of the rule](https://github.com/melian-agent/melian/pull/808#issuecomment-7684733091). It is not a ruling; the maintainer has yet to read the review.

## Problem

Both readers refused an account that filled a check one of its records held. Three parties compared a filled entry with a record, each from its own form of the check: the exporter from the review's record, the relay from the stored check, and the shared-round reader from the stored check with the run's findings budget added. Each pass found another place where two of them disagreed.

The comparison also missed the case it was for. A forged account that left the `static.mutation` record out and filled the check in its place, as skipped with no production lines, passed both readers, since no record was there to compare with. And before these rules, a batch with two `static.mutation` records, one timed out and one with no production lines, took leave for the skip with no filled entry at all.

## Rule

1. **Leave by cause holds only when every record of the check grants it.** `TierAccount.allowSkip` gives `static.mutation` leave only when every record of it has a cause that grants leave, and gives a lens the covered leave only when every skipped record of it has the cause `covered`. A record an account adds can then only take leave away.
2. **An account of payload version 3 fills only `lens.*`, `decisions.*` and `verifier`.** These are all a review fills: the tier's lenses and questions, and the verifier. Any other check arrives as its own record, so an account that drops one leaves the tier's missing record. The core payload check refuses any other name, and both readers parse through it.

The readers no longer compare a filled entry with a record. The exporter still does, from the review's own records, so a review fills only what no record holds.

## Why no payload version changes

Rule 2 narrows what version 3 accepts and changes no field. No honest writer of version 3 wrote a filled static check: the exporter fills only lenses, questions and the verifier, and every fixture under `packages/*/test/fixtures` that `main`'s builds wrote fills a static check only at version 1, which keeps its own schema branch. A version bump would mark a shape change that did not happen.

## What this gives up

The shared-round reader still takes `allowSkip` on the account's word, so rule 1 does not reach a skip it allows. [Issue #810](https://github.com/melian-agent/melian/issues/810) holds that.
