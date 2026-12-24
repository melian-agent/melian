# A fix and its doubt share one finding key

Amends: [the fix-check decision](2026-12-20-a-lens-checks-a-fix-and-the-verifier-confirms-it.md), the doubt clause of "Whose judgement ends the debt"

Status: the maintainer's ruling of 2026-12-24, below. Not built; [issue #855](https://github.com/melian-agent/melian/issues/855) builds it.

## Ruling

The maintainer ruled on 2026-12-24, in the coordinator's session, [recorded on issue #855](https://github.com/melian-agent/melian/issues/855#issuecomment-8041209354): "868 doubt should be keyed to the same key as the fix, which should be keyed to the finding(s) it supposedly fixes. there should be one code for finding keys, so when we improve it, it improves it across the codebase."

## Problem

The fix-check decision names the report a "fixed" answer closes in one way and the report a doubt holds open in another. A "fixed" answer and its confirming claim name the fallen sighting `s` by its lens record and the hash of its finding as stored, the pair a claim's `from` already carries. The doubt clause matches a claim "with `checks` for `s`" and then compares the entries of the sighting's own paths, a rule written beside the first rather than from it.

Today the pair is computed in two places. `ReviewRecords.verification` in `pipeline/src/review-records.ts` hashes each finding a verifier was shown, with core's `canonicalHash`, to write a claim's `from`. `Sighting` in `pipeline/src/coverage-reader.ts` hashes each stored finding again to match it. Nothing makes the two agree but that both call `canonicalHash` on the same value. A third caller, a check's `checked` entry or a doubt, would be a third copy, and a change to how a finding is named would have to find all three.

## Decision

One function in core gives a finding's key: `FindingKey.of(record, stored)`, the lens record's ID and the `canonicalHash` of the finding as that record holds it. Its canonical JSON is the key's text.

- A lens's `checked` entry, a verifier's claim on that check, and a doubt all name the earlier report by this key, and match only by comparing keys. A "fixed" answer closes the one report its key names, and a doubt holds open the one report its key names, so the two can never name different reports.
- The key names the exact earlier report, never the finding's ID alone. Two reports can share an ID and describe different failures, and ["A probing finding"](2026-12-20-a-lens-checks-a-fix-and-the-verifier-confirms-it.md#a-probing-finding) says why one must not answer for the other.
- A rename leaves the key alone, because the record and its stored finding do not change. The debt's path follows the rename by [the rename decision](2026-12-20-a-fixed-findings-debt-follows-a-rename.md); the key does not need to.
- The doubt clause now reads: no claim on a check whose `checked` key is `s`'s key, in any round, may hold a confirmation or a plausible verdict while its `cited` gives the same entries as now for every path the fallen sighting cites. The comparison of the sighting's own paths stays. It says at which code a doubt holds, not which report it is about, so it is no part of the key.
- A claim's `from`, and a dismissal of a fallen sighting from [the dismissal decision](2026-12-21-a-dismissal-may-end-a-fallen-sighting.md), already name a sighting by the same pair. Every place issue #855 needs a finding's key calls `FindingKey.of`, the two existing hashes in `review-records.ts` and `coverage-reader.ts` included. Moving the rest of the codebase's finding keys, such as the finding ID and a dismissal's key, to it belongs to [issue #885](https://github.com/melian-agent/melian/issues/885), which designs what a finding's identity is anchored to.

[The identity guideline](../guidelines/identity.md)'s row for a claim's `from` gains the new function as its source, and a row for the `checked` key joins it.

## What this gives up

A doubt still compares paths beside the key, so the doubt has two parts where the ruling's words name one. Folding the entries into the key would make a doubt at old code and a doubt at new code different keys, which is what the comparison already decides; nothing gained.

If issue #885 changes how a report is named, every record already written keeps its old key text. A reader then needs both forms until the old records age out, as a payload version does.
