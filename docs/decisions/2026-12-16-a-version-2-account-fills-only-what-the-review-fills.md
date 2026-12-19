# A version-2 account fills only what the review fills

Amends: [2026-12-14 decision](2026-12-14-an-account-fills-only-what-the-review-fills.md), the versions the rule covers

Status: the coordinator's choice of approach, given on 2026-12-16 in the coordinator's session, for [issue #810](https://github.com/melian-agent/melian/issues/810). The maintainer has been told of it and may reverse it. It is not a ruling.

## Problem

Rule 2 of the amendment of 2026-12-14 refused a filled check other than `lens.*`, `decisions.*` and `verifier` only in an account of payload version 3. The relay does not check which version an account declares. So an account that declares version 2 and fills `static.tsc` passed both readers and stood in for the record it left out. A Melian round on [pull request #827](https://github.com/melian-agent/melian/pull/827) found it.

## Rule

The rule holds for an account of every payload version but 1. An account of version 2 or 3 that fills any other check is refused with "fills a check at /filled/N that only a record holds".

## Why version 1 stays exempt

- Main's build at `e6ed960bd` wrote version-1 accounts that honestly fill `static.enola`, as skipped and as failed. `packages/pipeline/test/fixtures/records-main/records.json` holds them. No fixture main's builds wrote fills such a check at version 2.
- No current code writes version 1: main writes version 2, and [pull request #808](https://github.com/melian-agent/melian/pull/808) writes version 3.
- A filled entry can never say `passed`, at any version: its status is `skipped` or `failed`. So a version-1 fill can help a review pass only through a skip the account allows, which the tier decides.

## Why no payload version changes

The rule narrows what version 2 accepts and changes no field, as rule 2 did for version 3.
