# The coverage reader ends a dismissal by the lines it cites

Amends: [STORAGE-27](2026-12-26-delta-review-is-coverage-by-file-content-computed-from-records.md), what it holds of [the coverage reader's rules](../decisions-archive/2026-12-12-coverage-reader-rules.md): when a dismissal applies to a sighting
Amends: [FINDING-20](2026-12-26-a-dismissal-holds-only-while-the-lines-it-cites-are-untouched.md), what it holds of [the decision that a dismissal holds while the code it cites is untouched](../decisions-archive/2026-12-13-a-dismissal-holds-while-the-code-it-cites-is-untouched.md): the coverage reader now follows its rule
Amends: [FINDING-9](2026-12-26-melian-dismiss-is-the-one-way-to-answer-a-finding.md), what it holds of [the decision that a dismissal holds while the code it cites is untouched](../decisions-archive/2026-12-13-a-dismissal-holds-while-the-code-it-cites-is-untouched.md): the coverage reader now follows its rule
Amends: [the decision that an unanswered report of planted text stops every review](2026-12-25-an-unanswered-report-of-planted-text-stops-every-review.md), when a dismissal answers a report whose file changed

Status: the rule is the maintainer's, by the rulings of 2026-12-12, 2026-12-20 and 2026-12-21 that [the dismissal decision](2026-12-26-a-dismissal-holds-only-while-the-lines-it-cites-are-untouched.md) records, "807 cited lines" and "807 contain not overlap" among them. That decision left the coverage reader to [issue #859](https://github.com/melian-agent/melian/issues/859). The builder chose how the reader applies it, below. [Issue #794](https://github.com/melian-agent/melian/issues/794) asked for the check on a record's key.

## Problem

The host and the coverage reader decided by different tests whether a dismissal still holds. The host compares lines; the reader compared whole files. So they disagreed both ways:
- **Too strict.** An edit anywhere in a cited file ended the dismissal in the reader, though the host kept it.
- **Too lax.** A finding on line 5 of `a.ts` is dismissed, citing lines 10 to 14 of `lib/x.ts`. Another lens then reports it citing line 30 of `lib/x.ts`, and nothing has changed. The host shows the finding again, since nobody answered line 30. The reader kept it dismissed.

## Decision

The reader applies a dismissal to a sighting only while all of these hold, through the code the host uses:

1. Every line the dismissal cites is untouched now, by git's line map from the revision it was made at.
2. Every file it names as mitigating is at the entries it stated.
3. Every line the sighting cites lies inside the lines the dismissal cites, where those are now.
4. The sighting's trigger is the one the dismissal accepted. So a policy notice's dismissal ends on any edit to its file.

A dismissal does not count once a later one names it as replaced, cites the same files at equal entries, and either answered every line the other did. Example: one dismissal answers lines 10 to 14 of `lib/x.ts`, and a later one line 30. Both count, since each answers a report the other does not. A later one on lines 12 to 14 alone would end the first: those lines were already answered, so whoever answers them again is changing the answer. The first form of this rule compared entries alone, so the later one ended the earlier, and no dismissal could then close the finding.

- **Where the maps come from.** `PresentChange.read` reads them from the clone before the reader answers, as it reads each cited file's entries. A commit the clone lacks, or a file git cannot map, counts as touched.
- **A sighting that still stands** cites the lines it named, since every file it cites is at its entries.
- **A report of planted text** stops every read counting until a dismissal as a false alarm answers it, by [the planted-text decision](2026-12-25-an-unanswered-report-of-planted-text-stops-every-review.md). It need not stand: its own file may have changed since. So the reader follows the lines it cited from the revision that reported it. A dismissal answers it while those lines and the dismissal's own are untouched, whatever else in the file changed. The coordinator [agreed that](https://github.com/melian-agent/melian/pull/909#issuecomment-8074503135) on 25 December 2026. So a later report of the same lines needs no answer of its own. An edit inside them ends the answer, even one that deletes the text.
- **A dismissal that says planted text was real** outweighs a false alarm wherever its own lines went. An edit ends it as an answer, like any other. If an edit also stopped it counting against the false alarm, the change's author could edit a line it cites and leave the false alarm alone.
- **The time it takes.** Following renames has 60 seconds, and no map starts once they are spent. The lines of each dismissal left then count as touched. A map that has started runs to its end.
- **A revert** brings the dismissal back in the reader, which derives its answer, and not on the host, which stores that it reopened the finding. [The dismissal decision](2026-12-26-a-dismissal-holds-only-while-the-lines-it-cites-are-untouched.md) names this difference, and it stays.

## A dismissal filed under another finding

A dismissal record is filed under its finding's ID, and also holds the sighting it dismissed. Nothing checked that the two agree, so a hand-built record could dismiss one finding with another's evidence. The reader now skips such a record: it judges nothing and supersedes nothing. `RecordedRound` already refuses a set that holds one, and both ask the same function.

The reader skips the record rather than refuse the whole set, so one bad record does not undo the others. A dismissal the skipped record names as replaced counts again: a record that is wrong about its own finding has no say over another's.

The check catches a misfiled record, not a dishonest writer. An ID cannot be computed again from a snippet that was cut at 2 KiB, so a writer could state a false one there. Whoever can write that record can as easily write a true dismissal of the finding, so it gains them nothing.

## What this leaves

- **An older attempt whose hunk changed.** A dismissal answers the trigger it accepted, which for an introduced finding is the added lines of its hunk. So a later dismissal does not answer a report of planted text made before a push edited its hunk, though the report's own lines did not change. Until something does, no read of that pull request counts. [Issue #889](https://github.com/melian-agent/melian/issues/889) lets a dismissal name an earlier report.
- **The host keeps one dismissal of a finding, and the reader every one that still counts.** Dismiss a finding on lines 10 to 14, then on line 30. A later report on lines 10 to 14 opens it again on the host, and stays dismissed here, where the first answer still stands.
- **A third dismissal can miss the first.** A record names as replaced only the dismissals no other names yet. Dismiss a finding on lines 10 to 14, then on line 30, then on lines 12 to 14. The third names the second alone, so the first still counts on lines 12 to 14. [Pull request #929](https://github.com/melian-agent/melian/pull/929) stops reading these records, and removes every comparison between two of them, so the coordinator [chose](https://github.com/melian-agent/melian/pull/909#issuecomment-8075078362) to name this rather than build a rule for it.
- **A second dismissal does not always end the first.** Dismiss a finding, let a push edit another part of a file it cites, and dismiss it again as handled in `src/guard.ts`. The two cite the file at different entries, so neither replaces the other. A later edit to `src/guard.ts` ends the second, and the first still holds here, while the host shows the finding again.

## What does not change

No key and no stored shape. The lines come from the sighting each dismissal record already holds.
