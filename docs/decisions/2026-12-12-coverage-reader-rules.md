# The coverage reader's rules

Amends: [the records decision](2026-12-11-delta-review-computed-from-records.md), how the reader answers from the records
Amends: [the budget-end decision](2026-11-29-a-budget-end-counts-with-a-note.md), a run its budget ended covers
Amends: [the coverage ledger decision](2026-10-23-coverage-ledger-and-delta-review.md), a run its budget ended covers

Status: two of these rules are the maintainer's, given on 2026-12-12 in the coordinator's session and recorded by the coordinator: M4 and M5 [on issue #762](https://github.com/melian-agent/melian/issues/762#issuecomment-7648402732), and the merge-base rule [on issue #775](https://github.com/melian-agent/melian/issues/775#issuecomment-7649734409). The rule that a lens owes a finding's file by its own sightings is the coordinator's tightening of the plan's rule 4, not a ruling. The rule that a verification applies only to the whole defect it judged answers a review finding on [pull request #785](https://github.com/melian-agent/melian/pull/785).

## The reader

`CoverageReader`, built for [issue #762](https://github.com/melian-agent/melian/issues/762), reads the records decision's rules from a record set and each file's present state. `melian coverage --records dir:<path>` prints its answer. It counts a lens record only when a round of the record's own revision names it in `read`. No round, verdict or status reads the answer yet.

## An injection voids for good

The maintainer ruled "void for good" (M4). A run that sighted an injection attempt covers nothing. So does every run shown the injected file at the entries the sighting cites, judged by each entry that run was shown, not by the file's state now. Whether the sighting still stands does not matter.

Only a dismissal the judgements apply to that sighting lifts the void: one whose `cited` equals the sighting's, whose mitigating files are at the entries it states, and which no dismissal of equal `cited` supersedes. The reader asks the judgements, so the rule has one copy.

Example: planted text in `docs/a.md` reaches a run, and a second run reads `docs/a.md` at the same entries for another lens. A later push deletes the text. Both runs still cover nothing until the sighting is dismissed.

## A run its budget ended counts

The maintainer ruled "count it" (M5). A run its budget ended covers the files whose whole diff it was returned, and the answer says how many covered reads came from such runs. The other choice would make most of Melian's own rounds read again.

Both older decisions say a record its budget ended or its findings cap stopped covers nothing. M5 changes that for a budget end alone. A run its findings budget capped still covers nothing: M5 named budget-ended runs, and leaving the cap out fails closed, since the file is owed again. That choice is the coordinator's, given on 2026-12-12, not a ruling.

## Merge bases: one, several or none

The maintainer ruled on [issue #775](https://github.com/melian-agent/melian/issues/775#issuecomment-7649734409): with several merge bases, a full review; with none, refuse. The reader reads three states from the clone now:

- One merge base, the revision's base: rows as the other rules give them. A two-dot range always reads as one, since its base side is its base commit.
- Several, or a single merge base that is not the revision's base: every file is owed, and the text says why.
- None, a head that shares no history with its base: no rows, and the text and JSON say so. `melian coverage` exits 2, and the text says to fetch the history or fix the base.

## A lens owes a finding's file by its own sightings

The coordinator tightened rule 4. A lens owes a finding's file while none of its own sightings of that finding stands. Another lens's standing sighting of the same finding covers nothing for it.

Example: `correctness` and `trust-boundary` each sighted one finding on `a.ts`. `correctness` cited `y.ts` too, and `y.ts` changed. `correctness` owes `a.ts` for `changedFinding`; `trust-boundary` still covers it.

## A verification judges the whole defect

A verification applies to a finding only when its claims name every standing sighting's finding and source, and their `cited` entries, taken together, equal the union of the standing sightings' entries. A finding that gained a sighting since, from another lens or citing another file, is a candidate again.

## A round counts only when every record it names is present

A round names its lens, verification and account records in `read`. When the set lacks any of them, the round names nothing: its lens records cover nothing and its verifications judge nothing, so its files are owed again. Verifications count only when a counted round names them, as lens records do.

Example: a round names a `correctness` record and a `trust-boundary` record, and the set holds only the first. `a.ts` is owed by `correctness` for `noRecord` until the second record arrives.

This is the coordinator's reading of the records decision's rule that a round missing a named record is not reviewed, given on 2026-12-12 as its fail-closed reading, not a ruling. The coordinator takes it to the maintainer.
