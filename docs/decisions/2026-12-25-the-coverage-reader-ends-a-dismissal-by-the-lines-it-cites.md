# The coverage reader ends a dismissal by the lines it cites

Amends: [the coverage reader's rules](2026-12-12-coverage-reader-rules.md), when a dismissal applies to a sighting, and so when it lifts an injection's void
Amends: [the decision that a dismissal holds while the code it cites is untouched](2026-12-13-a-dismissal-holds-while-the-code-it-cites-is-untouched.md), the coverage reader now follows its rule

Status: the rule is the maintainer's, by the rulings of 2026-12-12, 2026-12-20 and 2026-12-21 that [the dismissal decision](2026-12-13-a-dismissal-holds-while-the-code-it-cites-is-untouched.md) records, "807 cited lines" and "807 contain not overlap" among them. That decision left the coverage reader to [issue #859](https://github.com/melian-agent/melian/issues/859). The builder chose how the reader applies it, below. [Issue #794](https://github.com/melian-agent/melian/issues/794) asked for the check on a record's key.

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

A dismissal superseded by another of equal `cited` entries still does not count.

- **Where the maps come from.** `PresentChange.read` reads them from the clone before the reader answers, as it reads each cited file's entries. A commit the clone lacks, or a file git cannot map, counts as touched.
- **A sighting that still stands** cites the lines it named, since every file it cites is at its entries.
- **An injection attempt** voids runs after its own file has changed. So does one a run flags in a report it answered as fixed, and any attempt that no dismissal lifts stops every fix check in the changeset. The reader follows all of them alike. So the reader follows the lines it cited from the revision that sighted it, and a dismissal lifts the void while those lines and the dismissal's own are untouched. An edit inside them ends the lift, even one that deletes the injected text: the runs that met the text are void again, and their files are read again.
- **A revert** brings the dismissal back in the reader, which derives its answer, and not on the host, which stores that it reopened the finding. [The dismissal decision](2026-12-13-a-dismissal-holds-while-the-code-it-cites-is-untouched.md) names this difference, and it stays.

## A dismissal filed under another finding

A dismissal record is filed under its finding's ID, and also holds the sighting it dismissed. Nothing checked that the two agree, so a hand-built record could dismiss one finding with another's evidence. The reader now skips such a record: it judges nothing and supersedes nothing. `RecordedRound` already refuses a set that holds one, and both ask the same function.

The reader skips the record rather than refuse the whole set, because its answer is then only stricter: the finding stays open.

## What does not change

No key and no stored shape. The lines come from the sighting each dismissal record already holds.
