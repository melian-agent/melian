# A fix and its doubt share one finding key

Amends: [the fix-check decision](2026-12-20-a-lens-checks-a-fix-and-the-verifier-confirms-it.md), the doubt clause of "Whose judgement ends the debt"
Amends: [the fix-check decision](2026-12-20-a-lens-checks-a-fix-and-the-verifier-confirms-it.md), the shape of a `checked` entry in "What it stores"

Status: the maintainer's ruling of 2026-12-24, below, and the coordinator's choices of 2026-12-25 on how to carry out his ruling on doubts. [Issue #855](https://github.com/melian-agent/melian/issues/855) builds the key, the stored shapes and the reader's rule; nothing writes them yet.

## Ruling

The maintainer ruled on 2026-12-24, in the coordinator's session, [recorded on issue #855](https://github.com/melian-agent/melian/issues/855#issuecomment-8041209354): "868 doubt should be keyed to the same key as the fix, which should be keyed to the finding(s) it supposedly fixes. there should be one code for finding keys, so when we improve it, it improves it across the codebase."

## Problem

The fix-check decision names the report a "fixed" answer closes in one way and the report a doubt holds open in another. A "fixed" answer and its confirming claim name the fallen sighting `s` by its lens record and the hash of its finding as stored, the pair a claim's `from` already carries. The doubt clause matches a claim "with `checks` for `s`" and then compares the entries of the sighting's own paths, a rule written beside the first rather than from it.

Today the pair is computed in two places. `ReviewRecords.verification` in `pipeline/src/review-records.ts` hashes each finding a verifier was shown, with core's `canonicalHash`, to write a claim's `from`. `Sighting` in `pipeline/src/coverage-reader.ts` hashes each stored finding again to match it. Nothing makes the two agree but that both call `canonicalHash` on the same value. A third caller, a check's `checked` entry or a doubt, would be a third copy, and a change to how a finding is named would have to find all three.

## Decision

One function in core gives a finding's key: `FindingKey.of(record, stored)`, the lens record's ID and the `canonicalHash` of the finding as that record holds it. Its canonical JSON is the key's text.

- The key decides which report a check, its confirmation and a doubt are about, and nothing else. Every other condition of [the fix-check decision](2026-12-20-a-lens-checks-a-fix-and-the-verifier-confirms-it.md#whose-judgement-ends-the-debt) stands, and a confirmed check ends only its own lens variant's debt.
- The key names the exact earlier report, never the finding's ID alone. Two reports can share an ID and describe different failures, and ["A probing finding"](2026-12-20-a-lens-checks-a-fix-and-the-verifier-confirms-it.md#a-probing-finding) says why one must not answer for the other.
- A report is one record's copy of a finding. Two rounds can name two copies of one run's report, and each copy is then checked on its own. Only a copy a round names has a key that counts: a lens run's record streamed before adjudication, which no round names, closes nothing and is held open by nothing. The reader also builds the key of an injection flag in a record no round names, to find a dismissal that lifts it; that key closes nothing.
- A rename leaves the key alone, because the record and its stored finding do not change. The debt's path follows the rename by [the rename decision](2026-12-20-a-fixed-findings-debt-follows-a-rename.md).

A confirmation counts only when its `cited` names every path the fallen sighting cites, each at its present entry, as `#applies` in `coverage-reader.ts` already asks of an ordinary claim. A confirmation that leaves out one of those paths ends nothing.

The doubt clause now reads: a doubt is a claim with `checks` whose one `from` key is the fallen sighting's key, with a confirmation or a plausible verdict. It is found from the claim itself, never through the checking record's `checked` or `held` lists, so a record that also holds the sighting cannot hide it, and a doubt about one report cannot hold another open. A doubt of any verifier version, any route and any run counts, from any verification record of the changeset, whether or not a round names it or its round is complete. It holds unless its `cited` states, for any path it names, an entry other than the present one, by the maintainer's ruling of 2026-12-24, in the coordinator's session, [recorded on issue #855](https://github.com/melian-agent/melian/issues/855#issuecomment-8048913013): "855 doubt follows its files". So a change to a file only the doubt relied on ends it, "costs another check and clears nothing". A path the fallen sighting cites that the doubt leaves out does not end it. While a doubt holds, no check of that report ends its debt.

Once a doubt has ended, a confirmation counts only when it answers every doubt ever written about that report. It names each doubt by the ID of the verification record that holds it, in the claim's `doubts`. It also cites every file each doubt cites, at its present entry, absent files included. The coordinator chose this rule on 2026-12-25, [recorded on issue #855](https://github.com/melian-agent/melian/issues/855#issuecomment-8053689790).

Naming the files alone was not enough. A verifier doubts a fix for the code in `lib/x.ts`, and the author moves that code to `lib/y.ts`. An older confirmation that saw `lib/x.ts` deleted then matches again, though nobody has checked the code where it now is. [The attacking review](https://github.com/melian-agent/melian/issues/855#issuecomment-8053682499) found that case and three like it. A confirmation written before a doubt cannot name it, so it never comes back.

Verification payload version 6 gains `doubts`, an optional list of record IDs in order, allowed only beside `checks`. Nothing has written a claim with `checks` yet, so no stored record changes its meaning. Core also holds such a claim to "What a check rests on": its `cited` names every file its evidence does, and a refutation gives evidence.

Every place [issue #855](https://github.com/melian-agent/melian/issues/855) needs a finding's key calls `FindingKey.of`. Those built are the pairs the reader's answer and plan name a sighting by, the hash `ReviewRecords.verification` writes into a claim's `from`, the one `Sighting` computes, and the comparison in `#applies`. The entries of `handed`, `checked`, `held` and `restates`, and `probeClaimKey`, use it as each is built. A dismissal will name a report by the same pair once [issue #889](https://github.com/melian-agent/melian/issues/889) builds it. Moving the rest of the codebase's finding keys, such as the finding ID and a dismissal's key, to it belongs to [issue #885](https://github.com/melian-agent/melian/issues/885), which designs what a finding's identity is anchored to.

[The identity guideline](../guidelines/identity.md)'s row for a claim's `from` gains the new function as its source, and a row for the `checked` key joins it, each saying what a match decides.

## What a `checked` entry holds

Version 5's `checked` entry is `{ entry, finding, cited, probe }`, not the six fields the fix-check decision's table lists. The fixed report, `finding`, already carries its explanation and its evidence locations, so storing them again beside it would be a second form of one fact.

- `cited` states the entries of every file the check rests on that the lens record can know: each file the fixed report cites, and each file the fallen sighting cites, in path order, each once. Core requires every file the report cites and allows more, since it cannot see the sighting's record. The reader requires every path of the sighting the entry answers. In "What a check rests on"'s example, the report cites only the guard in `src/checkout.ts`, and `cited` holds `src/checkout.ts` and `src/price.ts`.
- `probe` is the ID `run_probe` returned, such as `p3`, for a probe of this record's own run, and `null` for an entry that is not probing. It takes the pattern `report_finding` takes for a probe.
- Core refuses an answer to an entry handed `cut`, an answer the run's planner wrote, and a `probe` in a record whose run did not probe.
- A fixed report is never a sighting, so it raises no finding. An injection attempt a fixed report flags still voids every read of its run, and `lensFindings` lists it after the record's sightings, so a stored round shows it. It lists an identical copy once. Two reports of one ID that differ in any word both stay, and a stored round holding them is refused. A dismissal of the report lifts the flag, judged by the files the report itself cites.

## What this gives up

A doubt compares paths beside the key, so the doubt has two parts where the ruling's words name one. That is a choice: the comparison says at which code a doubt holds, not which report it is about. Folding the entries into the key would make a doubt at old code and a doubt at new code different keys, which the comparison already decides.

A doubt from any verifier version, route or run counts, so an older or weaker verifier's doubt still keeps a debt. So does a doubt from a round that was cut off. It fails toward keeping the debt, at the cost of a file owed until a file the doubt cites changes and a fresh check answers the doubt.

A doubt and a confirmation written at the same time cannot name each other, so the finding costs one more check.

A doubt whose own record is lost is not seen, and an answered finding can then close. [Issue #905](https://github.com/melian-agent/melian/issues/905) is to refuse checks while a record a round names is missing.

A doubt follows its own files. An unrelated edit to a file the doubt cites ends it and costs another check, which clears nothing until a verifier confirms the fix. A doubt that cites none of the finding's files ends only when one of its own changes, so a fix made in a file the doubt never named stays doubted.

If [issue #885](https://github.com/melian-agent/melian/issues/885) changes how a report is named, every record already written keeps its old key text. A reader then needs both forms until the old records age out, as a payload version does.
